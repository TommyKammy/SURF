// Automatic authority-ledger exports to files outside the database.
import { randomBytes } from 'node:crypto';
import {
  chmod, lstat, mkdir, open, readFile, readdir, rename, rm,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  BackupError, ensureHomePath, pathExists,
} from './backup-common.mjs';
import {
  ACCESS_LEDGER_FORMAT, AUTO_LEDGER_PATTERN, AUTO_LEDGER_TEMP_PATTERN, assertLedgerLocation, assertNoBackupChildren, buildAccessLedger, validateLedger,
} from './restore-access.mjs';

export const DEFAULT_LEDGER_INTERVAL_MS = 5 * 60 * 1000;
export const MIN_LEDGER_INTERVAL_MS = 1000;
export const MAX_LEDGER_INTERVAL_MS = 10 * 60 * 1000;
export const DEFAULT_LEDGER_RETRY_MS = 60 * 1000;

export { AUTO_LEDGER_PATTERN };

const DAY_MS = 86_400_000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

function errorCode(error) {
  if (error instanceof BackupError && error.code) return String(error.code);
  if (error && typeof error.code === 'string' && error.code) return error.code;
  return 'ERROR';
}

function normalizedCompany(company) {
  return company === undefined || company === null || company === ''
    ? null : String(company);
}

// Every automatic ledger in the folder has to belong to this company, not only the newest one.
async function assertCompanyMatches(dirPath, company) {
  for (const entry of await readdir(dirPath, { withFileTypes: true })) {
    if (!entry.isFile() || !AUTO_LEDGER_PATTERN.test(entry.name)) continue;
    const text = await readFile(join(dirPath, entry.name), 'utf8');
    let raw;
    try {
      raw = JSON.parse(text);
    } catch {
      continue; // A broken file says nothing about its company.
    }
    if (raw?.format === ACCESS_LEDGER_FORMAT && raw.company !== company) {
      throw new BackupError('LEDGER_COMPANY_MISMATCH',
        '別の会社の権限の控えが同じフォルダにあります。');
    }
  }
}

export async function validateAccessLedgerDirectory({ source, dir, company } = {}) {
  if (!source) throw new BackupError('SOURCE_REQUIRED', '控えの取得元を指定してください。');
  if (!dir) throw new BackupError('LEDGER_DIR_REQUIRED', '権限の控えの書き出し先を指定してください。');
  const dirPath = resolve(ensureHomePath(dir));
  await assertLedgerLocation({ source, path: dirPath, directory: true });
  let info = null;
  try {
    info = await lstat(dirPath);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (info) {
    if (info.isSymbolicLink()) {
      throw new BackupError('LEDGER_DIR_SYMLINK',
        '権限の控えの書き出し先にシンボリックリンクは使えません。');
    }
    if (!info.isDirectory()) {
      throw new BackupError('LEDGER_DIR_INVALID',
        '権限の控えの書き出し先がフォルダではありません。');
    }
    if ((info.mode & 0o077) !== 0) {
      throw new BackupError('LEDGER_DIR_PERMISSIONS',
        '権限の控えの書き出し先はグループとその他に権限がないフォルダ（0700 など）にしてください。');
    }
    await assertNoBackupChildren(dirPath);
    if (company !== undefined) await assertCompanyMatches(dirPath, normalizedCompany(company));
  }
  return dirPath;
}

async function ensureDirectory(dirPath) {
  let info = null;
  try {
    info = await lstat(dirPath);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (!info) {
    await mkdir(dirPath, { recursive: true, mode: 0o700 });
    await chmod(dirPath, 0o700);
    info = await lstat(dirPath);
  }
  if (info.isSymbolicLink()) {
    throw new BackupError('LEDGER_DIR_SYMLINK',
      '権限の控えの書き出し先にシンボリックリンクは使えません。');
  }
  if (!info.isDirectory()) {
    throw new BackupError('LEDGER_DIR_INVALID',
      '権限の控えの書き出し先がフォルダではありません。');
  }
  if ((info.mode & 0o077) !== 0) {
    throw new BackupError('LEDGER_DIR_PERMISSIONS',
      '権限の控えの書き出し先はグループとその他に権限がないフォルダ（0700 など）にしてください。');
  }
}

async function cleanupTemporaryFiles(dirPath) {
  const entries = await readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !AUTO_LEDGER_TEMP_PATTERN.test(entry.name)) continue;
    await rm(join(dirPath, entry.name), { force: true });
  }
}

async function fsyncDirectory(dirPath) {
  const handle = await open(dirPath, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function ledgerFileName(createdAt) {
  const stamp = new Date(createdAt).toISOString().replace(/[-:.]/g, '');
  return `auto-${stamp}.json`;
}

export async function pruneAutoAccessLedgers({
  dir, company, currentName = null, onlyNames = null, now = Date.now(),
} = {}) {
  const dirPath = resolve(ensureHomePath(dir));
  const expectedCompany = normalizedCompany(company);
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return { removed: [], failures: [] };
    throw error;
  }
  const nowMs = Number(now);
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isFile() || !AUTO_LEDGER_PATTERN.test(entry.name)) continue;
    const path = join(dirPath, entry.name);
    try {
      const raw = JSON.parse(await readFile(path, 'utf8'));
      validateLedger(raw);
      const createdAt = Date.parse(raw.created_at);
      if (!Number.isFinite(createdAt)) continue;
      if (raw.company !== expectedCompany || entry.name !== ledgerFileName(createdAt)) continue;
      // Written while the clock was ahead: neither counted nor removed until that time comes.
      if (createdAt > nowMs) continue;
      candidates.push({ name: entry.name, path, createdAt });
    } catch {
      // Manual, broken and foreign ledgers are never touched.
    }
  }
  candidates.sort((a, b) => b.createdAt - a.createdAt || b.name.localeCompare(a.name, 'en'));
  const keep = new Set();
  if (currentName) keep.add(currentName);
  for (const item of candidates.slice(0, 12)) keep.add(item.name);
  const today = Math.floor((nowMs + JST_OFFSET_MS) / DAY_MS);
  const keptDays = new Set();
  for (const item of candidates) { // newest first, so the first of a day is its last ledger
    const day = Math.floor((item.createdAt + JST_OFFSET_MS) / DAY_MS);
    if (day < today - 29 || keptDays.has(day)) continue;
    keptDays.add(day);
    keep.add(item.name);
  }
  const removed = [];
  const failures = [];
  for (const item of candidates) {
    if (keep.has(item.name) || (onlyNames && !onlyNames.has(item.name))) continue;
    try {
      await rm(item.path, { force: true });
      removed.push(item.name);
    } catch (error) {
      failures.push({ name: item.name, error });
    }
  }
  return { removed, failures };
}

async function exportOnce({
  db, dirPath, source, company, now, log, unsynced, syncDirectory, openFile,
}) {
  await validateAccessLedgerDirectory({ source, dir: dirPath, company });
  await ensureDirectory(dirPath);
  await cleanupTemporaryFiles(dirPath);

  let explicitNow;
  if (typeof now === 'function') explicitNow = now();
  else if (now !== undefined) explicitNow = now;
  const ledger = await buildAccessLedger(db, {
    company, ...(explicitNow === undefined ? {} : { now: explicitNow }),
  });
  const createdAt = Date.parse(ledger.created_at);
  if (!Number.isFinite(createdAt)) {
    throw new BackupError('LEDGER_FORMAT', '控えの作成時刻が不正です。');
  }
  const name = ledgerFileName(createdAt);
  const finalPath = join(dirPath, name);
  if (await pathExists(finalPath)) {
    throw new BackupError('LEDGER_EXISTS', '同じ時刻の権限の控えが既にあります。');
  }
  const temporaryPath = join(dirPath,
    `.auto-${new Date(createdAt).toISOString().replace(/[-:.]/g, '')}.json.tmp-${randomBytes(8).toString('hex')}`);
  const body = JSON.stringify(ledger, null, 2) + '\n';
  let handle = null;
  try {
    handle = await openFile(temporaryPath, 'wx', 0o600);
    await handle.writeFile(body, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    // Read it back before it gets its real name: a file with that name is always complete.
    let raw;
    try {
      raw = JSON.parse(await readFile(temporaryPath, 'utf8'));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new BackupError('LEDGER_FORMAT', '権限の控えが有効な JSON ではありません。');
    }
    validateLedger(raw);
    if (raw.sha256 !== ledger.sha256) {
      throw new BackupError('LEDGER_SHA256', '権限の控えの内容が一致しません。');
    }
    await rename(temporaryPath, finalPath);
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await rm(temporaryPath, { force: true }).catch(() => {});
    if (['ENOSPC', 'EDQUOT'].includes(error?.code)) {
      // Files kept while the folder could not be synced may be what fills the disk.
      // Tidy up now, so that the next try has room.
      await syncDirectory(dirPath);
      unsynced.clear();
      await pruneAndLog({ dirPath, company, name: null, onlyNames: null, createdAt, log });
    }
    throw error;
  }
  unsynced.add(name);
  try {
    await syncDirectory(dirPath);
    unsynced.clear();
    if (company) {
      await db.prepare(`INSERT INTO surf_ledger_exports(singleton,exported_at) VALUES (1,?)
        ON CONFLICT(singleton) DO UPDATE SET exported_at=excluded.exported_at`)
        .bind(ledger.created_at).run();
    }
  } finally {
    // The new ledger is complete here. Tidy up even when recording it failed:
    // otherwise every retry would leave one more file until the disk is full.
    // While the folder cannot be synced, only files written since the last sync may go:
    // everything older, also from before a restart, may be the last one really on the disk.
    const removed = await pruneAndLog({
      dirPath, company, name, onlyNames: unsynced.size ? unsynced : null, createdAt, log,
    });
    for (const old of removed) unsynced.delete(old);
  }
}

async function pruneAndLog({ dirPath, company, name, onlyNames, createdAt, log }) {
  try {
    const pruned = await pruneAutoAccessLedgers({
      dir: dirPath, company, currentName: name, onlyNames, now: createdAt,
    });
    for (const failure of pruned.failures) {
      log(JSON.stringify({ ok: false, code: errorCode(failure.error) }));
    }
    return pruned.removed;
  } catch (error) {
    log(JSON.stringify({ ok: false, code: errorCode(error) }));
    return [];
  }
}

export function startAccessLedgerExports({
  db, dir, source, company, intervalMs, retryMs, now,
  log = (line) => console.error(line), syncDirectory = fsyncDirectory,
  openFile = open,
} = {}) {
  if (!db) throw new BackupError('DB_REQUIRED', '権限の控えのデータベースがありません。');
  if (!source) throw new BackupError('SOURCE_REQUIRED', '控えの取得元を指定してください。');
  if (!dir) throw new BackupError('LEDGER_DIR_REQUIRED', '権限の控えの書き出し先を指定してください。');
  const interval = intervalMs === undefined ? DEFAULT_LEDGER_INTERVAL_MS : Number(intervalMs);
  if (!Number.isInteger(interval) || interval < 1) {
    throw new BackupError('LEDGER_INTERVAL_INVALID', '権限の控えの書き出し間隔が不正です。');
  }
  const retry = retryMs === undefined ? DEFAULT_LEDGER_RETRY_MS : Number(retryMs);
  if (!Number.isInteger(retry) || retry < 1) {
    throw new BackupError('LEDGER_RETRY_INVALID', '権限の控えの再試行間隔が不正です。');
  }
  const retryDelay = Math.min(retry, interval);
  const dirPath = resolve(ensureHomePath(dir));
  const expectedCompany = normalizedCompany(company);

  let stopped = false;
  let timer = null;
  let running = null;
  let hadFailure = false;
  const unsynced = new Set(); // names written since the last successful folder sync

  async function attempt() {
    try {
      await exportOnce({
        db, dirPath, source, company: expectedCompany, now, log, unsynced, syncDirectory, openFile,
      });
      if (hadFailure) {
        log(JSON.stringify({ ok: true }));
        hadFailure = false;
      }
      return true;
    } catch (error) {
      hadFailure = true;
      log(JSON.stringify({ ok: false, code: errorCode(error) }));
      return false;
    }
  }

  function schedule(delay) {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      run();
    }, delay);
    timer.unref?.();
  }

  function run() {
    if (stopped || running) return running;
    running = (async () => {
      const ok = await attempt();
      if (!stopped) schedule(ok ? interval : retryDelay);
    })().finally(() => {
      running = null;
    });
    return running;
  }

  const firstAttempt = run();

  return {
    // Settles when the first export has finished, whether it worked or not.
    firstAttempt,
    async stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (running) await running;
    },
  };
}
