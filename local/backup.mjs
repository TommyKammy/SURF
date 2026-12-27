#!/usr/bin/env node
// Stage 5 local backup for the synthetic SURF persistence directory.
//
// Usage:
//   node local/backup.mjs create --source .local/data --out /tmp/surf-backup-1
//   node local/backup.mjs verify --backup /tmp/surf-backup-1
//
// Stop the local service before taking a backup. The tool scans the source
// before and after copying and aborts if any byte changed, so a running writer
// cannot silently produce a torn D1/R2 pair. It never writes inside .local.
import { lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { runPrune } from './prune-common.mjs';
import { pathToFileURL } from 'node:url';
import {
  BACKUP_DATA_DIR, BACKUP_FORMAT, BACKUP_FORMAT_VERSION, BACKUP_MANIFEST_FILE,
  BACKUP_STATE_FILE, BackupError, RESTORE_PENDING_FILE, RESTORE_PENDING_TABLE,
  copyExpectedFiles, digestJson, ensureHomePath, filesDigest, isDirectory, pathExists,
  readJson, readJsonWithHash, safeRelative, scanTree, verifyExpectedFiles, writeJsonAtomic,
} from './backup-common.mjs';
import {
  DEFAULT_D1_NAME, DEFAULT_R2_BUCKET, compareSnapshots, inspectDataDirectory, withDataCopy,
} from './backup-snapshot.mjs';

function inside(parent, child) {
  const p = resolve(parent);
  const c = resolve(child);
  return c === p || c.startsWith(p + sep);
}

function assertSourceAndDestination(source, destination) {
  if (inside(source, destination) || inside(destination, source)) {
    throw new BackupError('BACKUP_PATH_OVERLAP',
      'バックアップ元と保存先は互いの内側に置けません。');
  }
}

function validateManifest(manifest) {
  const fail = (message) => {
    throw new BackupError('MANIFEST_INVALID', message);
  };
  if (!manifest || typeof manifest !== 'object') fail('マニフェストがありません。');
  if (manifest.format !== BACKUP_FORMAT) fail('バックアップ形式が一致しません。');
  if (manifest.format_version !== BACKUP_FORMAT_VERSION) fail('バックアップ形式の版が未対応です。');
  if (typeof manifest.backup_id !== 'string' || !manifest.backup_id) fail('backup_id がありません。');
  if (!manifest.created_at || !manifest.payload || !manifest.integrity) fail('必須項目がありません。');
  if (manifest.payload.root !== BACKUP_DATA_DIR) fail('payload.root が不正です。');
  if (!Array.isArray(manifest.payload.files)) fail('payload.files が不正です。');
  for (const file of manifest.payload.files) {
    safeRelative(file.path);
    if (!Number.isSafeInteger(file.size) || file.size < 0) fail(`サイズが不正です: ${file.path}`);
    if (typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) {
      fail(`SHA-256 が不正です: ${file.path}`);
    }
  }
  if (!manifest.logical || typeof manifest.logical !== 'object') fail('logical がありません。');
  for (const key of ['source_tree_sha256', 'payload_tree_sha256', 'logical_sha256']) {
    if (typeof manifest.integrity[key] !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.integrity[key])) {
      fail(`integrity.${key} が不正です。`);
    }
  }
  return manifest;
}

function emptyState({ backupId, sourceRoot, createdAt, filesDigestValue }) {
  return {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    backup_id: backupId,
    source_root: sourceRoot,
    source_tree_sha256: filesDigestValue,
    created_at: createdAt,
    status: 'in_progress',
    files: {},
  };
}

export async function createBackup({
  source, destination, label = null, d1Name = DEFAULT_D1_NAME,
  r2Bucket = DEFAULT_R2_BUCKET, now = Date.now(), log = () => {}, hooks = {},
} = {}) {
  if (!source) throw new BackupError('SOURCE_REQUIRED', 'バックアップ元を指定してください。');
  if (!destination) throw new BackupError('DESTINATION_REQUIRED', '保存先を指定してください。');
  const sourceRoot = resolve(ensureHomePath(source));
  const destinationRoot = resolve(ensureHomePath(destination));
  assertSourceAndDestination(sourceRoot, destinationRoot);
  if (!await isDirectory(sourceRoot)) {
    throw new BackupError('SOURCE_MISSING', `バックアップ元が見つかりません: ${sourceRoot}`);
  }
  if (await pathExists(join(sourceRoot, RESTORE_PENDING_FILE))) {
    throw new BackupError('SOURCE_PENDING',
      '保留中のデータからはバックアップも権限の控えも作れません。');
  }
  await withDataCopy(sourceRoot, { d1Name, r2Bucket }, async ({ db }) => {
    if (await db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
    ).bind(RESTORE_PENDING_TABLE).first()) {
      throw new BackupError('SOURCE_PENDING',
        '保留中のデータからはバックアップも権限の控えも作れません。');
    }
  });

  const sourceFiles = await scanTree(sourceRoot);
  const sourceTreeSha256 = filesDigest(sourceFiles);
  const statePath = join(destinationRoot, BACKUP_STATE_FILE);
  const manifestPath = join(destinationRoot, BACKUP_MANIFEST_FILE);
  let state = null;
  let resumed = false;

  if (await pathExists(destinationRoot)) {
    if (!await isDirectory(destinationRoot)) {
      throw new BackupError('BACKUP_DESTINATION_NOT_EMPTY', '保存先がディレクトリではありません。');
    }
    if (await pathExists(statePath)) {
      state = await readJson(statePath);
      if (state.format !== BACKUP_FORMAT || state.format_version !== BACKUP_FORMAT_VERSION) {
        throw new BackupError('BACKUP_STATE_INVALID', '保存先のバックアップ状態が不正です。');
      }
      if (state.source_tree_sha256 !== sourceTreeSha256) {
        if (state.status === 'in_progress') {
          state.status = 'source_changed';
          await writeJsonAtomic(statePath, state);
        }
        throw new BackupError('BACKUP_SOURCE_CHANGED',
          '中断したバックアップの取得元が変化しています。新しい保存先で取り直してください。');
      }
      if (state.status === 'complete') {
        throw new BackupError('BACKUP_EXISTS',
          'この保存先には完了済みのバックアップがあります。上書きしません。');
      }
      if (state.status === 'source_changed') {
        throw new BackupError('BACKUP_SOURCE_CHANGED',
          '取得元が変化したバックアップは再開できません。新しい保存先で取り直してください。');
      }
      if (state.status !== 'in_progress') {
        throw new BackupError('BACKUP_STATE_INVALID', `再開できない状態です: ${state.status}`);
      }
      if (await pathExists(manifestPath)) {
        const existing = await verifyBackup({ backupDir: destinationRoot, deep: true, d1Name, r2Bucket });
        if (!existing.ok) {
          throw new BackupError('BACKUP_INTEGRITY_FAILED',
            '完了済みマニフェストの検証に失敗しました。', { errors: existing.errors });
        }
        state.status = 'complete';
        state.completed_at = existing.manifest.completed_at;
        state.manifest_sha256 = existing.manifestSha256;
        await writeJsonAtomic(statePath, state);
        return { ...existing, state, resumed: true };
      }
      resumed = true;
      log(`中断したバックアップを再開します: ${destinationRoot}`);
    } else {
      const entries = await readdir(destinationRoot);
      if (entries.length) {
        throw new BackupError('BACKUP_DESTINATION_NOT_EMPTY',
          '保存先に既存データがあります。空の新しいディレクトリを指定してください。');
      }
    }
  } else {
    await mkdir(destinationRoot, { recursive: true });
  }

  const createdAt = state?.created_at ?? new Date(now).toISOString();
  if (!state) {
    state = emptyState({
      backupId: crypto.randomUUID(),
      sourceRoot,
      createdAt,
      filesDigestValue: sourceTreeSha256,
    });
    await writeJsonAtomic(statePath, state);
  }

  const dataTarget = join(destinationRoot, BACKUP_DATA_DIR);
  log(`D1/R2 のペイロードをコピーします (${sourceFiles.length} files, ${sourceFiles.reduce((sum, file) => sum + file.size, 0)} bytes)`);
  const copied = await copyExpectedFiles({
    sourceRoot, targetRoot: dataTarget, files: sourceFiles, state, stateFile: statePath,
    label: 'バックアップ', onFile: async (path, progress) => {
      if (hooks.afterCopyFile) await hooks.afterCopyFile(path, progress);
      if (progress.copied % 25 === 0) log(`  ${path} (${progress.copied} 件コピー)`);
    },
  });

  const afterFiles = await scanTree(sourceRoot);
  if (filesDigest(afterFiles) !== sourceTreeSha256) {
    state.status = 'source_changed';
    await writeJsonAtomic(statePath, state);
    throw new BackupError('BACKUP_SOURCE_CHANGED',
      'バックアップ中に取得元が変化しました。サービスを停止して取り直してください。');
  }

  const payloadFiles = sourceFiles.map((file) => ({
    path: file.path, size: file.size, sha256: file.sha256,
  }));
  const payloadTreeSha256 = filesDigest(payloadFiles);
  log('D1/R2 の論理スナップショットと添付ハッシュを照合します');
  const logical = await inspectDataDirectory(dataTarget, { d1Name, r2Bucket });
  const capturedAt = new Date(now).toISOString();
  logical.captured_at = capturedAt;

  const manifest = {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    backup_id: state.backup_id,
    label: label === null ? null : String(label).slice(0, 160),
    created_at: createdAt,
    completed_at: new Date(now).toISOString(),
    source: {
      root: await realpath(sourceRoot),
      d1_name: d1Name,
      r2_bucket: r2Bucket,
    },
    payload: {
      root: BACKUP_DATA_DIR,
      files: payloadFiles,
      file_count: payloadFiles.length,
      byte_size: payloadFiles.reduce((sum, file) => sum + file.size, 0),
      tree_sha256: payloadTreeSha256,
    },
    integrity: {
      source_tree_sha256: sourceTreeSha256,
      payload_tree_sha256: payloadTreeSha256,
      logical_sha256: digestJson(logical),
    },
    logical,
    checks: {
      source_stable: true,
      files_verified: copied.ok,
      logical_verified: logical.attachments?.ok === true && logical.database?.quick_check?.ok === true,
    },
  };
  await writeJsonAtomic(manifestPath, manifest);
  const stored = await readJsonWithHash(manifestPath);
  state.status = 'complete';
  state.completed_at = manifest.completed_at;
  state.manifest_sha256 = stored.sha256;
  await writeJsonAtomic(statePath, state);
  log(`バックアップ完了: ${manifestPath}`);
  return {
    ok: true,
    manifest,
    manifestPath,
    manifestSha256: stored.sha256,
    state,
    resumed,
  };
}

export async function verifyBackup({
  backupDir, deep = true, d1Name, r2Bucket, log = () => {},
} = {}) {
  if (!backupDir) throw new BackupError('BACKUP_REQUIRED', 'バックアップを指定してください。');
  const root = resolve(ensureHomePath(backupDir));
  const manifestPath = join(root, BACKUP_MANIFEST_FILE);
  if (!await pathExists(manifestPath)) {
    throw new BackupError('MANIFEST_MISSING', `マニフェストが見つかりません: ${manifestPath}`);
  }
  const loaded = await readJsonWithHash(manifestPath);
  const manifest = validateManifest(loaded.value);
  const errors = [];
  const statePath = join(root, BACKUP_STATE_FILE);
  if (await pathExists(statePath)) {
    try {
      const state = await readJson(statePath);
      if (state.format === BACKUP_FORMAT && state.format_version === BACKUP_FORMAT_VERSION) {
        if (state.backup_id !== manifest.backup_id) {
          errors.push({ scope: 'state', code: 'BACKUP_ID_MISMATCH' });
        }
        if (state.manifest_sha256 && state.manifest_sha256 !== loaded.sha256) {
          errors.push({ scope: 'state', code: 'MANIFEST_HASH_MISMATCH' });
        }
        if (state.source_tree_sha256 && state.source_tree_sha256 !== manifest.integrity.source_tree_sha256) {
          errors.push({ scope: 'state', code: 'SOURCE_TREE_MISMATCH' });
        }
      }
    } catch {
      errors.push({ scope: 'state', code: 'BACKUP_STATE_UNREADABLE' });
    }
  }
  if (manifest.integrity.source_tree_sha256 !== manifest.payload.tree_sha256) {
    errors.push({ scope: 'manifest', code: 'SOURCE_PAYLOAD_TREE_MISMATCH' });
  }
  const dataRoot = join(root, BACKUP_DATA_DIR);
  const payload = await verifyExpectedFiles(dataRoot, manifest.payload.files, { label: 'バックアップ' });
  if (!payload.ok) errors.push(...payload.errors.map((error) => ({ scope: 'payload', ...error })));
  const actualPayloadDigest = filesDigest(manifest.payload.files);
  if (actualPayloadDigest !== manifest.payload.tree_sha256 ||
    manifest.integrity.payload_tree_sha256 !== actualPayloadDigest) {
    errors.push({ scope: 'manifest', code: 'PAYLOAD_TREE_MISMATCH' });
  }
  if (digestJson(manifest.logical) !== manifest.integrity.logical_sha256) {
    errors.push({ scope: 'manifest', code: 'LOGICAL_DIGEST_MISMATCH' });
  }
  let comparison = null;
  if (deep && errors.length === 0) {
    log('バックアップの D1/R2 を実 Miniflare で開いて論理照合します');
    const actual = await inspectDataDirectory(dataRoot, {
      d1Name: d1Name ?? manifest.source?.d1_name ?? DEFAULT_D1_NAME,
      r2Bucket: r2Bucket ?? manifest.source?.r2_bucket ?? DEFAULT_R2_BUCKET,
    });
    comparison = compareSnapshots(manifest.logical, actual);
    if (comparison.status !== 'verified') {
      errors.push({ scope: 'logical', code: 'LOGICAL_VERIFICATION_FAILED',
        checks: comparison.checks.filter((check) => check.status !== 'pass') });
    }
  }
  return {
    ok: errors.length === 0,
    manifest,
    manifestPath,
    manifestSha256: loaded.sha256,
    payload,
    comparison,
    errors,
  };
}

export async function pruneBackups({
  dir, days = 30, apply = false, now = Date.now(), hooks = {},
} = {}) {
  return runPrune({
    dir, days, apply, now, hooks,
    inspect: async (full, entry) => {
      if (!entry.isDirectory()) return { excluded: true, reason: 'not-directory' };
      const manifestPath = join(full, BACKUP_MANIFEST_FILE);
      let info = null;
      try {
        info = await lstat(manifestPath);
      } catch (error) {
        if (error?.code === 'ENOENT') return { excluded: true, reason: 'manifest-missing' };
        throw error;
      }
      if (info.isSymbolicLink()) return { excluded: true, reason: 'symlink' };
      if (!info.isFile()) return { excluded: true, reason: 'manifest-invalid' };
      let verified;
      try {
        verified = await verifyBackup({ backupDir: full, deep: false });
      } catch (error) {
        return {
          excluded: true,
          reason: error instanceof BackupError ? error.code.toLowerCase() : 'manifest-invalid',
        };
      }
      if (!verified.ok) return { excluded: true, reason: 'integrity' };
      const createdAt = Date.parse(verified.manifest.created_at);
      if (!Number.isFinite(createdAt)) return { excluded: true, reason: 'manifest-invalid' };
      return { createdAt, id: verified.manifest.backup_id };
    },
  });
}

function parseCli(argv) {
  const command = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'create';
  const start = command === argv[0] ? 1 : 0;
  const options = {};
  for (let index = start; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith('--')) throw new BackupError('ARGUMENT_INVALID', `不明な引数: ${argument}`);
    const key = argument.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) options[key] = true;
    else {
      options[key] = next;
      index += 1;
    }
  }
  return { command, options };
}

function isMain(importMetaUrl) {
  const entry = process.argv[1];
  return Boolean(entry) && importMetaUrl === pathToFileURL(resolve(entry)).href;
}

async function main() {
  const { command, options } = parseCli(process.argv.slice(2));
  if (command === 'create') {
    if (!options.source) throw new BackupError('SOURCE_REQUIRED', '--source を指定してください。');
    if (!options.out) throw new BackupError('DESTINATION_REQUIRED', '--out を指定してください。');
    const result = await createBackup({
      source: options.source,
      destination: options.out,
      label: typeof options.label === 'string' ? options.label : null,
      d1Name: typeof options['d1-name'] === 'string' ? options['d1-name'] : DEFAULT_D1_NAME,
      r2Bucket: typeof options['r2-bucket'] === 'string' ? options['r2-bucket'] : DEFAULT_R2_BUCKET,
      log: (message) => console.log(message),
    });
    console.log(JSON.stringify({
      ok: true,
      backup_id: result.manifest.backup_id,
      manifest: result.manifestPath,
      payload: result.manifest.payload,
      attachments: result.manifest.logical.attachments?.counts,
      tables: result.manifest.logical.database?.tables,
    }, null, 2));
    return;
  }
  if (command === 'verify') {
    if (!options.backup) throw new BackupError('BACKUP_REQUIRED', '--backup を指定してください。');
    const result = await verifyBackup({
      backupDir: options.backup,
      deep: options['no-deep'] ? false : true,
      log: (message) => console.log(message),
    });
    console.log(JSON.stringify({
      ok: result.ok,
      manifest: result.manifestPath,
      payload: result.payload,
      summary: result.comparison?.summary ?? null,
      errors: result.errors,
    }, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (command === 'prune') {
    if (!options.dir) throw new BackupError('PRUNE_DIR_REQUIRED', '--dir を指定してください。');
    const result = await pruneBackups({
      dir: options.dir,
      days: options.days === undefined ? 30 : options.days,
      apply: options.apply === true,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  throw new BackupError('COMMAND_INVALID',
    '使い方: node local/backup.mjs create --source <dir> --out <new-dir> | verify --backup <dir> | prune --dir <dir> [--days 30] [--apply]');
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    const code = error instanceof BackupError ? error.code : 'INTERNAL_ERROR';
    console.error(JSON.stringify({ ok: false, code, message: error.message,
      details: error.details ?? null }, null, 2));
    process.exitCode = 1;
  });
}
