// Shared retention prune logic for local backups and restore-access ledgers.
// Only direct children of the named directory are inspected. The newest intact
// item is always kept, even when it is older than the requested days. A dry run
// reports the plan as JSON and changes nothing.
import { randomBytes } from 'node:crypto';
import { lstat, readdir, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  BACKUP_FORMAT, BACKUP_MANIFEST_FILE, BackupError, ensureHomePath, isDirectory,
  pathExists,
} from './backup-common.mjs';

export const PRUNE_RESIDUE_MARKER = '.surf-prune-';
export const PRUNE_RESIDUE_PATTERN = /\.surf-prune-[0-9a-f]{8}$/;
export const DAY_MS = 86_400_000;

export async function hiddenPruneReason(root) {
  if (await pathExists(join(root, BACKUP_MANIFEST_FILE))) {
    try {
      const { readJson } = await import('./backup-common.mjs');
      const manifest = await readJson(join(root, BACKUP_MANIFEST_FILE));
      if (manifest?.format === BACKUP_FORMAT) return 'バックアップそのものは --dir に指定できません。';
    } catch {
      // An unrelated manifest.json is not proof this is a backup directory.
    }
  }
  if (await pathExists(join(root, 'd1')) || await pathExists(join(root, 'r2'))) {
    return '実行中のデータ保存先は --dir に指定できません。';
  }
  if (await pathExists(join(root, 'restore-state.json'))
    || await pathExists(join(root, 'restore-report.json'))
    || await pathExists(join(root, 'surf-restore-pending.json'))) {
    return '復元先のデータは --dir に指定できません。';
  }
  return null;
}

export async function validatePruneRoot(rawDir) {
  if (!rawDir || rawDir === true) {
    throw new BackupError('PRUNE_DIR_REQUIRED', '--dir を指定してください。');
  }
  const root = resolve(ensureHomePath(rawDir));
  let info;
  try {
    info = await lstat(root);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new BackupError('PRUNE_DIR_MISSING', `対象のフォルダが見つかりません: ${root}`);
    }
    throw error;
  }
  if (info.isSymbolicLink()) {
    throw new BackupError('PRUNE_DIR_SYMLINK', '--dir にシンボリックリンクは指定できません。');
  }
  if (!info.isDirectory()) {
    throw new BackupError('PRUNE_DIR_INVALID', `--dir がフォルダではありません: ${root}`);
  }
  const hidden = await hiddenPruneReason(root);
  if (hidden) throw new BackupError('PRUNE_DIR_PROTECTED', hidden);
  return root;
}

export function validatePruneDays(value, fallback = 30) {
  const days = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(days) || days < 1 || days > 36500) {
    throw new BackupError('PRUNE_DAYS_INVALID', '--days は 1〜36500 の整数で指定してください。');
  }
  return days;
}

export async function runPrune({
  dir, days: rawDays = 30, apply = false, now = Date.now(),
  inspect, hooks = {},
}) {
  const root = await validatePruneRoot(dir);
  const days = validatePruneDays(rawDays);
  if (!Number.isSafeInteger(now) || now <= 0) {
    throw new BackupError('PRUNE_CLOCK_INVALID', '現在時刻を確認できません。');
  }
  const entries = (await readdir(root, { withFileTypes: true }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const candidates = [];
  const excluded = [];
  const residue = [];
  for (const entry of entries) {
    const full = join(root, entry.name);
    const info = await lstat(full);
    if (info.isSymbolicLink()) {
      excluded.push({ name: entry.name, path: full, reason: 'symlink' });
      continue;
    }
    if (PRUNE_RESIDUE_PATTERN.test(entry.name)) {
      residue.push({ name: entry.name, path: full });
      continue;
    }
    let inspected;
    try {
      inspected = await inspect(full, entry, root);
    } catch (error) {
      excluded.push({ name: entry.name, path: full,
        reason: error instanceof BackupError ? error.code.toLowerCase() : 'invalid' });
      continue;
    }
    if (!inspected || inspected.excluded) {
      excluded.push({ name: entry.name, path: full, reason: inspected?.reason ?? 'excluded' });
      continue;
    }
    const createdAt = Number(inspected.createdAt);
    if (!Number.isFinite(createdAt)) {
      excluded.push({ name: entry.name, path: full, reason: 'invalid-date' });
      continue;
    }
    if (createdAt > now) {
      excluded.push({ name: entry.name, path: full, reason: 'future', created_at: new Date(createdAt).toISOString() });
      continue;
    }
    candidates.push({
      name: entry.name,
      path: full,
      createdAt,
      created_at: new Date(createdAt).toISOString(),
      id: inspected.id ?? null,
    });
  }
  if (!candidates.length) {
    throw new BackupError('PRUNE_NO_VALID_BACKUP',
      '壊れていない対象が1つもないため、何も消さずに終了します。', { excluded });
  }
  candidates.sort((a, b) => b.createdAt - a.createdAt || a.name.localeCompare(b.name, 'en'));
  const newest = candidates[0];
  const cutoff = now - days * DAY_MS;
  const keep = [];
  const planDelete = [];
  for (const item of candidates) {
    if (item === newest) {
      keep.push({ ...item, reason: 'newest' });
    } else if (item.createdAt > cutoff) {
      keep.push({ ...item, reason: 'not_expired' });
    } else {
      planDelete.push(item);
    }
  }
  for (const item of residue) {
    excluded.push({ ...item, reason: 'interrupted-prune' });
  }
  const removed = [];
  const failures = [];
  if (apply) {
    for (const item of planDelete) {
      const tempName = `${item.name}${PRUNE_RESIDUE_MARKER}${randomBytes(4).toString('hex')}`;
      const tempPath = join(root, tempName);
      try {
        await rename(item.path, tempPath);
        if (hooks.afterRename) await hooks.afterRename({ item, tempName, tempPath });
        await rm(tempPath, { recursive: true, force: true });
        removed.push(item.name);
      } catch (error) {
        failures.push({ name: item.name, message: error instanceof Error ? error.message : String(error) });
      }
    }
    for (const item of residue) {
      try {
        await rm(item.path, { recursive: true, force: true });
        removed.push(item.name);
      } catch (error) {
        failures.push({ name: item.name, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  const result = {
    ok: failures.length === 0,
    apply: Boolean(apply),
    directory: root,
    days,
    keep: keep.map((item) => ({
      name: item.name, path: item.path, created_at: item.created_at, id: item.id, reason: item.reason,
    })),
    delete: planDelete.map((item) => ({
      name: item.name, path: item.path, created_at: item.created_at, id: item.id,
    })),
    excluded: excluded.map((item) => ({
      name: item.name, path: item.path, reason: item.reason,
      ...(item.created_at ? { created_at: item.created_at } : {}),
    })),
    removed,
  };
  if (failures.length) {
    throw new BackupError('PRUNE_REMOVE_FAILED',
      '削除の途中で失敗しました。再実行すると残りを続けられます。', { ...result, failures });
  }
  return result;
}
