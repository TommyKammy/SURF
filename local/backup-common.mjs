// Shared, dependency-free file and digest helpers for the local stage-5
// backup/restore tools. Everything here is local-only; no cloud API is used.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';

export const BACKUP_FORMAT = 'surf-local-backup';
export const BACKUP_FORMAT_VERSION = 1;
export const RESTORE_FORMAT = 'surf-local-restore';
export const RESTORE_FORMAT_VERSION = 1;
export const REPORT_SCHEMA_VERSION = 1;
export const BACKUP_MANIFEST_FILE = 'manifest.json';
export const BACKUP_STATE_FILE = 'backup-state.json';
export const BACKUP_DATA_DIR = 'data';
export const RESTORE_STATE_FILE = 'restore-state.json';
export const RESTORE_REPORT_FILE = 'restore-report.json';
export const RESTORE_PENDING_FILE = 'surf-restore-pending.json';
export const RESTORE_PENDING_FORMAT = 'surf-local-restore-pending';
export const RESTORE_PENDING_TABLE = 'surf_restore_pending';
export const TEMP_SUFFIX = '.surf-part';

export class BackupError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'BackupError';
    this.code = code;
    this.details = details;
  }
}

export function sha256Hex(value) {
  const hash = createHash('sha256');
  if (typeof value === 'string') hash.update(value, 'utf8');
  else hash.update(Buffer.from(value));
  return hash.digest('hex');
}

export async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalize(value[key])]));
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

export function digestJson(value) {
  return sha256Hex(canonicalJson(value));
}

export async function pathExists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

export async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

export async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function readJsonWithHash(path) {
  const bytes = await readFile(path);
  const sha256 = sha256Hex(bytes);
  let value;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new BackupError('MANIFEST_INVALID', `${path} は有効な JSON ではありません。`, {
      cause: error instanceof Error ? error.message : String(error),
    });
  }
  return { value, bytes, sha256 };
}

export async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const body = JSON.stringify(value, null, 2) + '\n';
  const temporary = `${path}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  const handle = await open(temporary, 'w');
  try {
    await handle.writeFile(body, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporary, path);
}

export function normalizeRelative(path) {
  return String(path).split(sep).join('/');
}

export function isRestorePendingPath(path) {
  return normalizeRelative(path) === RESTORE_PENDING_FILE;
}

export function restorePendingMarkerPath(dataDir) {
  return join(dataDir, RESTORE_PENDING_FILE);
}

export function restorePendingDetails({ backupId, backupCreatedAt, manifestSha256 }) {
  return {
    format: RESTORE_PENDING_FORMAT,
    backup_id: backupId,
    backup_created_at: backupCreatedAt,
    manifest_sha256: manifestSha256,
  };
}

export async function writeRestorePendingMarker(dataDir, details) {
  const normalized = restorePendingDetails({
    backupId: details.backup_id,
    backupCreatedAt: details.backup_created_at,
    manifestSha256: details.manifest_sha256,
  });
  await writeJsonAtomic(restorePendingMarkerPath(dataDir), normalized);
  return normalized;
}

export async function readRestorePendingMarker(dataDir) {
  const path = restorePendingMarkerPath(dataDir);
  if (!await pathExists(path)) return null;
  let value;
  try {
    value = await readJson(path);
  } catch (error) {
    throw new BackupError('RESTORE_PENDING_INVALID', '保留の印ファイルを読み取れません。', {
      cause: error instanceof Error ? error.message : String(error),
    });
  }
  if (!value || typeof value !== 'object' || value.format !== RESTORE_PENDING_FORMAT ||
      typeof value.backup_id !== 'string' || !value.backup_id ||
      typeof value.backup_created_at !== 'string' || !value.backup_created_at ||
      typeof value.manifest_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.manifest_sha256)) {
    throw new BackupError('RESTORE_PENDING_INVALID', '保留の印ファイルの形式が不正です。');
  }
  return value;
}

export function safeRelative(path) {
  if (typeof path !== 'string' || path.length === 0 || path.includes('\0')) {
    throw new BackupError('PATH_INVALID', 'バックアップ内のファイル名が不正です。');
  }
  if (isAbsolute(path) || /^[A-Za-z]:/.test(path) || path.startsWith('/') || path.startsWith('\\')) {
    throw new BackupError('PATH_INVALID', `絶対パスは使用できません: ${path}`);
  }
  const parts = path.split(/[\\/]/);
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new BackupError('PATH_INVALID', `安全でないパスです: ${path}`);
  }
  return parts.join('/');
}

export function safeJoin(root, path) {
  const normalized = safeRelative(path);
  const resolved = resolve(root, ...normalized.split('/'));
  const base = resolve(root);
  if (resolved !== base && !resolved.startsWith(base + sep)) {
    throw new BackupError('PATH_INVALID', `保存先の外を指すパスです: ${path}`);
  }
  return resolved;
}

/**
 * List every regular file below root with its size and SHA-256. Symbolic
 * links and special files are rejected so a backup cannot follow an unexpected
 * mount or escape the persistence directory.
 */
export async function scanTree(root, { requireRoot = true } = {}) {
  if (!await pathExists(root)) {
    if (!requireRoot) return [];
    throw new BackupError('SOURCE_MISSING', `ディレクトリが見つかりません: ${root}`);
  }
  if (!await isDirectory(root)) {
    throw new BackupError('SOURCE_INVALID', `ディレクトリではありません: ${root}`);
  }
  const files = [];
  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
      const absolute = join(directory, entry.name);
      const path = normalizeRelative(relative(root, absolute));
      if (entry.isSymbolicLink()) {
        throw new BackupError('SYMLINK_UNSUPPORTED', `シンボリックリンクは扱いません: ${path}`);
      }
      if (entry.isDirectory()) {
        await walk(absolute);
        continue;
      }
      if (!entry.isFile()) {
        throw new BackupError('SPECIAL_FILE_UNSUPPORTED', `通常ファイル以外は扱いません: ${path}`);
      }
      const info = await stat(absolute);
      files.push({ path, size: info.size, sha256: await hashFile(absolute) });
    }
  }
  await walk(root);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return files;
}

export function filesDigest(files) {
  return digestJson(files.map((file) => ({
    path: file.path,
    size: file.size,
    sha256: file.sha256,
  })));
}

export async function copyFileHashed(source, target, expected) {
  const hash = createHash('sha256');
  let size = 0;
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      size += chunk.length;
      callback(null, chunk);
    },
  });
  await pipeline(createReadStream(source), meter, createWriteStream(target, { flags: 'w' }));
  const sha256 = hash.digest('hex');
  if (expected && (sha256 !== expected.sha256 || size !== expected.size)) {
    throw new BackupError('BACKUP_INTEGRITY_FAILED',
      `コピー中のファイルがマニフェストと一致しません: ${expected.path}`, {
        path: expected.path, expected, actual: { size, sha256 },
      });
  }
  return { size, sha256 };
}

async function cleanupTemporaryFiles(root, expected) {
  for (const file of expected) {
    await rm(safeJoin(root, file.path) + TEMP_SUFFIX, { force: true });
  }
}

export async function verifyExpectedFiles(root, files, { label = 'データ' } = {}) {
  const expected = new Map(files
    .map((file) => [safeRelative(file.path), file])
    .filter(([path]) => !isRestorePendingPath(path)));
  const actual = (await scanTree(root, { requireRoot: false }))
    .filter((file) => !isRestorePendingPath(file.path));
  const errors = [];
  const actualMap = new Map(actual.map((file) => [file.path, file]));
  for (const [path, file] of expected) {
    const found = actualMap.get(path);
    if (!found) {
      errors.push({ code: 'MISSING', path, expected: file });
      continue;
    }
    if (found.size !== file.size || found.sha256 !== file.sha256) {
      errors.push({ code: 'MODIFIED', path, expected: file, actual: found });
    }
  }
  for (const path of actualMap.keys()) {
    if (!expected.has(path)) errors.push({ code: 'EXTRA', path, actual: actualMap.get(path) });
  }
  return {
    ok: errors.length === 0,
    label,
    file_count: actual.length,
    byte_size: actual.reduce((sum, file) => sum + file.size, 0),
    errors,
  };
}

/**
 * Copy a prepared manifest of files into a new data directory. A retry can
 * adopt already-copied files only when their bytes match the manifest. Files
 * that are not ours are never overwritten.
 */
export async function copyExpectedFiles({
  sourceRoot, targetRoot, files, state, stateFile, label = 'コピー', onFile,
}) {
  const expected = files
    .map((file) => ({ ...file, path: safeRelative(file.path) }))
    .filter((file) => !isRestorePendingPath(file.path));
  const expectedMap = new Map(expected.map((file) => [file.path, file]));
  await mkdir(targetRoot, { recursive: true });
  for (const entry of await readdir(targetRoot, { withFileTypes: true })) {
    if (!entry.isFile() && !entry.isDirectory()) {
      throw new BackupError('TARGET_NOT_EMPTY', `${label}先に通常ファイル以外があります: ${entry.name}`);
    }
  }

  state.files ??= {};
  const existing = await scanTree(targetRoot, { requireRoot: false });
  for (const file of existing) {
    if (isRestorePendingPath(file.path)) continue;
    if (file.path.endsWith(TEMP_SUFFIX)) {
      const base = file.path.slice(0, -TEMP_SUFFIX.length);
      if (expectedMap.has(base)) {
        await rm(safeJoin(targetRoot, file.path), { force: true });
        continue;
      }
    }
    if (!expectedMap.has(file.path)) {
      throw new BackupError('TARGET_NOT_EMPTY',
        `${label}先にマニフェスト外のファイルがあります: ${file.path}`);
    }
  }

  let copied = 0;
  let skipped = 0;
  for (const file of expected) {
    const target = safeJoin(targetRoot, file.path);
    const part = target + TEMP_SUFFIX;
    const known = state.files[file.path];
    if (await pathExists(target)) {
      const info = await stat(target);
      if (info.isFile() && info.size === file.size && await hashFile(target) === file.sha256) {
        state.files[file.path] = { size: file.size, sha256: file.sha256, committed: true };
        await writeJsonAtomic(stateFile, state);
        skipped += 1;
        continue;
      }
      if (!known) {
        throw new BackupError('TARGET_FILE_MISMATCH',
          `${label}先の既存ファイルは上書きしません: ${file.path}`, { path: file.path });
      }
      await rm(target, { force: true });
    }
    await rm(part, { force: true });
    await mkdir(dirname(target), { recursive: true });
    const copiedFile = await copyFileHashed(safeJoin(sourceRoot, file.path), part, file);
    state.files[file.path] = { ...copiedFile, committed: false };
    await writeJsonAtomic(stateFile, state);
    await rename(part, target);
    state.files[file.path] = { ...copiedFile, committed: true };
    await writeJsonAtomic(stateFile, state);
    copied += 1;
    if (onFile) await onFile(file.path, { copied, skipped });
  }

  await cleanupTemporaryFiles(targetRoot, expected);
  const verified = await verifyExpectedFiles(targetRoot, expected, { label });
  if (!verified.ok) {
    throw new BackupError('TARGET_INTEGRITY_FAILED',
      `${label}後のファイル照合に失敗しました。`, verified);
  }
  return { ...verified, copied, skipped };
}

export function ensureHomePath(path) {
  return resolve(String(path).replace(/^~(?=$|[\\/])/, process.env.HOME ?? ''));
}
