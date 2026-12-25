#!/usr/bin/env node
// Stage 5 local restore into a brand-new persistence directory.
//
// Usage:
//   node local/restore.mjs --backup <backup-dir> --target <new-dir>
//
// The tool first verifies every payload file against the backup manifest. It
// refuses non-empty targets, resumes an interrupted copy only when the target
// carries the matching in-progress marker, verifies D1/R2 with real Miniflare,
// then appends one immutable restore_reports row to the restored D1.
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  BACKUP_DATA_DIR, BACKUP_MANIFEST_FILE, BackupError, RESTORE_FORMAT,
  RESTORE_FORMAT_VERSION, RESTORE_PENDING_TABLE, RESTORE_REPORT_FILE, RESTORE_STATE_FILE,
  copyExpectedFiles, ensureHomePath, isDirectory, pathExists, readJson, sha256Hex,
  verifyExpectedFiles, writeJsonAtomic, writeRestorePendingMarker,
} from './backup-common.mjs';
import {
  DEFAULT_D1_NAME, DEFAULT_R2_BUCKET, buildRestoreReport,
  compareSnapshots, inspectDataDirectory, withPersistence,
} from './backup-snapshot.mjs';
import { splitSqlStatements } from './sql-statements.mjs';
import { verifyBackup } from './backup.mjs';

const migrationRoot = fileURLToPath(new URL('../migrations/', import.meta.url));

function iso(now) {
  return new Date(now).toISOString();
}

function initialState({ manifest, manifestSha256, targetPath, now }) {
  return {
    format: RESTORE_FORMAT,
    format_version: RESTORE_FORMAT_VERSION,
    backup_id: manifest.backup_id,
    backup_manifest_sha256: manifestSha256,
    target_path: targetPath,
    report_id: crypto.randomUUID(),
    started_at: iso(now),
    status: 'in_progress',
    phase: 'copy',
    files: {},
  };
}

async function ensureReportSchema(db, migrationsDir = migrationRoot) {
  const found = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'restore_reports'").first();
  if (found) return false;
  const file = join(migrationsDir, '0014_restore_reports.sql');
  const sql = await readFile(file, 'utf8');
  const parts = splitSqlStatements(sql, '0014_restore_reports.sql');
  await db.prepare('CREATE TABLE IF NOT EXISTS local_migrations (version TEXT PRIMARY KEY NOT NULL)').run();
  await db.batch([
    ...parts.map((part) => db.prepare(part)),
    db.prepare('INSERT OR IGNORE INTO local_migrations(version) VALUES (?)')
      .bind('0014_restore_reports.sql'),
  ]);
  return true;
}

function storedReport(report) {
  const { report_json: _ignored, ...rest } = report;
  return rest;
}

export async function markRestorePending(db, { backupId, backupCreatedAt, manifestSha256 }) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS ${RESTORE_PENDING_TABLE} (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    backup_id TEXT NOT NULL,
    backup_created_at TEXT NOT NULL,
    manifest_sha256 TEXT NOT NULL
  )`).run();
  await db.prepare(`INSERT INTO ${RESTORE_PENDING_TABLE}
    (singleton,backup_id,backup_created_at,manifest_sha256) VALUES (1,?,?,?)
    ON CONFLICT(singleton) DO UPDATE SET
      backup_id=excluded.backup_id,
      backup_created_at=excluded.backup_created_at,
      manifest_sha256=excluded.manifest_sha256`)
    .bind(backupId, backupCreatedAt, manifestSha256).run();
}

export async function insertRestoreReport(db, report) {
  await db.prepare(`INSERT OR IGNORE INTO restore_reports
    (id, backup_id, label, status, generated_at, restored_at, source_created_at,
     format_version, schema_version, target_path, manifest_sha256, payload_sha256,
     source_tree_sha256, summary_json, counts_json, attachments_json, acl_json,
     search_json, history_json, checks_json, report_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(
      report.id,
      report.backup_id,
      report.label ?? null,
      report.status,
      report.generated_at,
      report.restored_at,
      report.source_created_at,
      report.format_version,
      report.schema_version,
      report.target_path,
      report.manifest_sha256,
      report.payload_sha256,
      report.source_tree_sha256,
      JSON.stringify(report.summary),
      JSON.stringify(report.counts),
      JSON.stringify(report.attachments),
      JSON.stringify(report.acl),
      JSON.stringify(report.search),
      JSON.stringify(report.history),
      JSON.stringify(report.checks),
      JSON.stringify(storedReport(report)),
      report.generated_at,
    ).run();
  const stored = await db.prepare(
    'SELECT id, status FROM restore_reports WHERE id = ?').bind(report.id).first();
  if (!stored || stored.status !== report.status) {
    throw new BackupError('RESTORE_REPORT_WRITE_FAILED', '復元照合レポートを D1 に保存できませんでした。');
  }
  return stored;
}

export async function readRestoreReport(db, id) {
  const row = await db.prepare('SELECT report_json FROM restore_reports WHERE id = ?').bind(id).first();
  return row ? JSON.parse(row.report_json) : null;
}

async function writeFailedReport({ targetPath, reportPath, report, state, statePath, options }) {
  await writeJsonAtomic(reportPath, report);
  const bytes = await readFile(reportPath);
  state.status = 'failed';
  state.failed_at = report.generated_at;
  state.report_id = report.id;
  state.report_sha256 = sha256Hex(bytes);
  state.phase = 'failed';
  await writeJsonAtomic(statePath, state);
  try {
    await withPersistence(join(targetPath, BACKUP_DATA_DIR), options, async ({ db }) => {
      await ensureReportSchema(db, options.migrationsDir);
      await insertRestoreReport(db, report);
    });
  } catch {
    // The JSON report beside the restored directory remains authoritative if
    // the D1 schema itself is too damaged to accept the receipt.
  }
}

export async function restoreBackup({
  backup, target, now = Date.now(), d1Name, r2Bucket,
  migrationsDir = migrationRoot, hooks = {}, log = () => {},
} = {}) {
  if (!backup) throw new BackupError('BACKUP_REQUIRED', 'バックアップを指定してください。');
  if (!target) throw new BackupError('TARGET_REQUIRED', '復元先を指定してください。');
  const backupRoot = resolve(ensureHomePath(backup));
  const targetRoot = resolve(ensureHomePath(target));
  if (targetRoot === backupRoot || targetRoot.startsWith(backupRoot + '/') ||
    backupRoot.startsWith(targetRoot + '/')) {
    throw new BackupError('RESTORE_PATH_OVERLAP',
      'バックアップと復元先は互いの内側に置けません。');
  }
  const manifestPath = join(backupRoot, BACKUP_MANIFEST_FILE);
  if (!await pathExists(manifestPath)) {
    throw new BackupError('MANIFEST_MISSING', `マニフェストが見つかりません: ${manifestPath}`);
  }
  log('バックアップの改変・欠損を照合します');
  const backupCheck = await verifyBackup({ backupDir: backupRoot, deep: false });
  if (!backupCheck.ok) {
    throw new BackupError('RESTORE_BACKUP_INVALID',
      'バックアップが改変または欠損しています。復元先を作成しません。', {
        errors: backupCheck.errors,
      });
  }
  const manifest = backupCheck.manifest;
  const manifestSha256 = backupCheck.manifestSha256;
  const options = {
    d1Name: d1Name ?? manifest.source?.d1_name ?? DEFAULT_D1_NAME,
    r2Bucket: r2Bucket ?? manifest.source?.r2_bucket ?? DEFAULT_R2_BUCKET,
    migrationsDir,
  };

  const statePath = join(targetRoot, RESTORE_STATE_FILE);
  const reportPath = join(targetRoot, RESTORE_REPORT_FILE);
  let state;
  let resumed = false;
  if (await pathExists(targetRoot)) {
    if (!await isDirectory(targetRoot)) {
      throw new BackupError('TARGET_NOT_EMPTY', '復元先がディレクトリではありません。');
    }
    if (await pathExists(statePath)) {
      state = await readJson(statePath);
      if (state.format !== RESTORE_FORMAT || state.format_version !== RESTORE_FORMAT_VERSION) {
        throw new BackupError('RESTORE_STATE_INVALID', '復元先の状態ファイルが不正です。');
      }
      if (state.status === 'complete') {
        throw new BackupError('RESTORE_EXISTS',
          'この復元先には完了済みのデータがあります。上書きしません。');
      }
      if (state.status === 'failed') {
        throw new BackupError('RESTORE_FAILED',
          'この復元先は照合に失敗しています。既存データは上書きしません。', {
            report: reportPath,
          });
      }
      if (state.backup_id !== manifest.backup_id ||
        state.backup_manifest_sha256 !== manifestSha256) {
        throw new BackupError('RESTORE_STATE_MISMATCH',
          '復元先の状態とバックアップが一致しません。上書きしません。');
      }
      resumed = true;
      log(`中断した復元を再開します (${state.phase}): ${targetRoot}`);
    } else {
      const entries = await readdir(targetRoot);
      if (entries.length) {
        throw new BackupError('TARGET_NOT_EMPTY',
          '復元先に既存データがあります。空の新しいディレクトリを指定してください。');
      }
      state = initialState({ manifest, manifestSha256, targetPath: targetRoot, now });
      await writeJsonAtomic(statePath, state);
    }
  } else {
    await mkdir(targetRoot, { recursive: true });
    state = initialState({ manifest, manifestSha256, targetPath: targetRoot, now });
    await writeJsonAtomic(statePath, state);
  }

  const dataTarget = join(targetRoot, BACKUP_DATA_DIR);
  const dataSource = join(backupRoot, BACKUP_DATA_DIR);
  const pendingDetails = {
    backup_id: manifest.backup_id,
    backup_created_at: manifest.created_at,
    manifest_sha256: manifestSha256,
  };
  await mkdir(dataTarget, { recursive: true });
  await writeRestorePendingMarker(dataTarget, pendingDetails);

  if (state.phase === 'copy') {
    log('D1/R2 を新しいディレクトリへコピーします');
    await copyExpectedFiles({
      sourceRoot: dataSource,
      targetRoot: dataTarget,
      files: manifest.payload.files,
      state,
      stateFile: statePath,
      label: '復元',
      onFile: async (path, progress) => {
        if (hooks.afterCopyFile) await hooks.afterCopyFile(path, progress);
        if (progress.copied % 25 === 0) log(`  ${path} (${progress.copied} 件コピー)`);
      },
    });
    state.phase = 'verify';
    await writeJsonAtomic(statePath, state);
  }

  if (state.phase === 'verify') {
    const tree = await verifyExpectedFiles(dataTarget, manifest.payload.files, { label: '復元' });
    if (!tree.ok) {
      throw new BackupError('RESTORE_TARGET_MODIFIED',
        'コピー後の復元先がマニフェストと一致しません。上書きしません。', tree);
    }
    log('復元先の実 D1/R2 を開いて件数・ACL・検索・履歴・添付ハッシュを照合します');
    const actual = await inspectDataDirectory(dataTarget, options);
    const comparison = compareSnapshots(manifest.logical, actual);
    state.verified_at = iso(now);
    const report = buildRestoreReport({
      manifest,
      manifestSha256,
      targetPath: targetRoot,
      reportId: state.report_id,
      generatedAt: state.verified_at,
      comparison,
    });
    if (comparison.status !== 'verified') {
      log('復元照合に失敗しました。レポートを保存します');
      await writeFailedReport({ targetPath: targetRoot, reportPath, report, state, statePath, options });
      throw new BackupError('RESTORE_VERIFICATION_FAILED',
        '復元データがバックアップの照合結果と一致しません。', {
          report: reportPath,
          checks: comparison.checks.filter((check) => check.status !== 'pass'),
        });
    }
    await writeJsonAtomic(reportPath, report);
    const reportBytes = await readFile(reportPath);
    state.report_sha256 = sha256Hex(reportBytes);
    state.phase = 'write-report';
    await writeJsonAtomic(statePath, state);
  }

  if (state.phase === 'write-report') {
    let report;
    if (await pathExists(reportPath)) {
      report = await readJson(reportPath);
    } else {
      // The process may have stopped between the verification state write and
      // the JSON report write. Re-run the deterministic verification.
      state.phase = 'verify';
      await writeJsonAtomic(statePath, state);
      return restoreBackup({ backup: backupRoot, target: targetRoot, now, d1Name, r2Bucket,
        migrationsDir, hooks, log });
    }
    const result = await withPersistence(dataTarget, options, async ({ db }) => {
      const schemaApplied = await ensureReportSchema(db, migrationsDir);
      if (schemaApplied) {
        report.summary = { ...report.summary, schema_applied: true };
        await writeJsonAtomic(reportPath, report);
      }
      await insertRestoreReport(db, report);
      await markRestorePending(db, {
        backupId: manifest.backup_id,
        backupCreatedAt: manifest.created_at,
        manifestSha256,
      });
      const stored = await db.prepare(
        'SELECT id,status,generated_at FROM restore_reports WHERE id = ?')
        .bind(report.id).first();
      return { schemaApplied, stored };
    });
    const reportBytes = await readFile(reportPath);
    state.status = 'complete';
    state.phase = 'complete';
    state.completed_at = iso(now);
    state.report_sha256 = sha256Hex(reportBytes);
    state.schema_applied = Boolean(result.schemaApplied);
    await writeJsonAtomic(statePath, state);
    log(`復元と照合が完了しました: ${reportPath}`);
    return {
      ok: true,
      report,
      reportPath,
      target: targetRoot,
      data: dataTarget,
      state,
      resumed,
      database: result.stored,
    };
  }

  throw new BackupError('RESTORE_STATE_INVALID', `再開できない状態です: ${state.phase}`);
}

function parseCli(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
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
  return options;
}

function isMain(importMetaUrl) {
  const entry = process.argv[1];
  return Boolean(entry) && importMetaUrl === pathToFileURL(resolve(entry)).href;
}

async function main() {
  const options = parseCli(process.argv.slice(2));
  if (!options.backup) throw new BackupError('BACKUP_REQUIRED', '--backup を指定してください。');
  if (!options.target) throw new BackupError('TARGET_REQUIRED', '--target を指定してください。');
  const result = await restoreBackup({
    backup: options.backup,
    target: options.target,
    d1Name: typeof options['d1-name'] === 'string' ? options['d1-name'] : undefined,
    r2Bucket: typeof options['r2-bucket'] === 'string' ? options['r2-bucket'] : undefined,
    log: (message) => console.log(message),
  });
  console.log(JSON.stringify({
    ok: true,
    target: result.target,
    data: result.data,
    report: result.reportPath,
    report_id: result.report.id,
    status: result.report.status,
    summary: result.report.summary,
    checks: result.report.checks,
  }, null, 2));
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    const code = error instanceof BackupError ? error.code : 'INTERNAL_ERROR';
    console.error(JSON.stringify({
      ok: false, code, message: error.message, details: error.details ?? null,
    }, null, 2));
    process.exitCode = 1;
  });
}
