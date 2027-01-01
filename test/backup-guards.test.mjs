import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BACKUP_DATA_DIR, BACKUP_FORMAT, BACKUP_FORMAT_VERSION, BACKUP_MANIFEST_FILE,
  BACKUP_STATE_FILE, BackupError, RESTORE_PENDING_FILE, RESTORE_PENDING_FORMAT,
  copyExpectedFiles, copyFileHashed, digestJson, filesDigest, readRestorePendingMarker,
  safeRelative, scanTree, sha256Hex,
} from '../local/backup-common.mjs';
import { createBackup, pruneBackups, verifyBackup } from '../local/backup.mjs';
import {
  hiddenPruneReason, runPrune, validatePruneRoot,
} from '../local/prune-common.mjs';
import { snapshotPersistence, withPersistence } from '../local/backup-snapshot.mjs';

const backupScript = fileURLToPath(new URL('../local/backup.mjs', import.meta.url));

async function temporary(t, prefix = 'surf-backup-guards-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

async function withCwd(dir, callback) {
  const previous = process.cwd();
  process.chdir(dir);
  try {
    return await callback();
  } finally {
    process.chdir(previous);
  }
}

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

async function expectBackupError(action, code, message) {
  await assert.rejects(action, (error) => {
    assert.ok(error instanceof BackupError, String(error));
    assert.equal(error.code, code);
    if (message !== undefined) assert.equal(error.message, message);
    return true;
  });
}

function runCli(args, cwd) {
  const result = spawnSync(process.execPath, [backupScript, ...args], {
    cwd, env: { ...process.env, NO_COLOR: '1' }, encoding: 'utf8',
  });
  let payload = null;
  try {
    payload = JSON.parse(result.stderr);
  } catch {
    try {
      payload = JSON.parse(result.stdout);
    } catch {
      payload = null;
    }
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, payload };
}

function fileEntry(path, content) {
  const bytes = Buffer.from(content);
  return { path, size: bytes.length, sha256: sha256Hex(bytes) };
}

// ---------------------------------------------------------------------------
// Restore-pending marker

const markerBase = {
  format: RESTORE_PENDING_FORMAT,
  backup_id: 'backup-1',
  backup_created_at: '2026-01-01T00:00:00.000Z',
  manifest_sha256: 'a'.repeat(64),
};

const markerCases = [
  { name: 'null body', value: null },
  { name: 'wrong format', value: { ...markerBase, format: 'other-pending' } },
  { name: 'numeric backup id', value: { ...markerBase, backup_id: 123 } },
  { name: 'empty backup id', value: { ...markerBase, backup_id: '' } },
  { name: 'numeric backup time', value: { ...markerBase, backup_created_at: 123 } },
  { name: 'empty backup time', value: { ...markerBase, backup_created_at: '' } },
  { name: 'array manifest digest', value: { ...markerBase, manifest_sha256: ['a'.repeat(64)] } },
  { name: 'non-hex manifest digest', value: { ...markerBase, manifest_sha256: 'g'.repeat(64) } },
];

for (const item of markerCases) {
  test(`readRestorePendingMarker rejects a marker with ${item.name}`, async (t) => {
    const dir = await temporary(t);
    const file = join(dir, RESTORE_PENDING_FILE);
    const text = JSON.stringify(item.value);
    await writeFile(file, text);
    await expectBackupError(
      () => readRestorePendingMarker(dir),
      'RESTORE_PENDING_INVALID',
      '保留の印ファイルの形式が不正です。',
    );
    assert.equal(await readFile(file, 'utf8'), text);
  });
}

// ---------------------------------------------------------------------------
// safeRelative

const relativeCases = [
  { name: 'non-string path', input: 123, message: 'バックアップ内のファイル名が不正です。' },
  { name: 'empty path', input: '', message: 'バックアップ内のファイル名が不正です。' },
  { name: 'NUL byte', input: 'a\0b', message: 'バックアップ内のファイル名が不正です。' },
  {
    name: 'drive-letter path',
    input: 'C:/windows/path',
    message: '絶対パスは使用できません: C:/windows/path',
  },
  {
    name: 'leading backslash path',
    input: '\\server\\share',
    message: '絶対パスは使用できません: \\server\\share',
  },
  { name: 'rooted path', input: '/etc/hosts', message: '絶対パスは使用できません: /etc/hosts' },
  { name: 'parent component', input: 'a/../b', message: '安全でないパスです: a/../b' },
  { name: 'dot component', input: './a', message: '安全でないパスです: ./a' },
  { name: 'empty component', input: 'a//b', message: '安全でないパスです: a//b' },
];

for (const item of relativeCases) {
  test(`safeRelative rejects ${item.name}`, () => {
    assert.throws(
      () => safeRelative(item.input),
      (error) => {
        assert.ok(error instanceof BackupError, String(error));
        assert.equal(error.code, 'PATH_INVALID');
        assert.equal(error.message, item.message);
        return true;
      },
    );
  });
}

// ---------------------------------------------------------------------------
// scanTree, copyFileHashed, copyExpectedFiles

test('scanTree reports a missing root and leaves it absent', async (t) => {
  const base = await temporary(t);
  const root = join(base, 'missing');
  await expectBackupError(
    () => scanTree(root),
    'SOURCE_MISSING',
    `ディレクトリが見つかりません: ${root}`,
  );
  assert.equal(await exists(root), false);
  assert.deepEqual(await readdir(base), []);
});

test('scanTree returns an empty list for an absent optional root', async (t) => {
  const base = await temporary(t);
  const root = join(base, 'missing');
  assert.deepEqual(await scanTree(root, { requireRoot: false }), []);
  assert.equal(await exists(root), false);
});

test('scanTree rejects a root that is a regular file', async (t) => {
  const base = await temporary(t);
  const root = join(base, 'file.txt');
  await writeFile(root, 'plain');
  await expectBackupError(
    () => scanTree(root),
    'SOURCE_INVALID',
    `ディレクトリではありません: ${root}`,
  );
  assert.equal(await readFile(root, 'utf8'), 'plain');
});

const copyHashCases = [
  { name: 'wrong digest', expected: { path: 'a.txt', size: 3, sha256: '0'.repeat(64) } },
  { name: 'wrong size', expected: { path: 'a.txt', size: 4, sha256: sha256Hex('abc') } },
];

for (const item of copyHashCases) {
  test(`copyFileHashed rejects ${item.name} and reports actual bytes`, async (t) => {
    const base = await temporary(t);
    const source = join(base, 'source.bin');
    const targetDir = join(base, 'out');
    const target = join(targetDir, 'a.txt');
    await mkdir(targetDir);
    await writeFile(source, 'abc');
    await writeFile(join(targetDir, 'other.txt'), 'keep');
    await expectBackupError(
      () => copyFileHashed(source, target, item.expected),
      'BACKUP_INTEGRITY_FAILED',
      'コピー中のファイルがマニフェストと一致しません: a.txt',
    );
    const error = await copyFileHashed(source, target, item.expected).catch((caught) => caught);
    assert.ok(error instanceof BackupError);
    assert.equal(error.details.path, 'a.txt');
    assert.deepEqual(error.details.expected, item.expected);
    assert.deepEqual(error.details.actual, { size: 3, sha256: sha256Hex('abc') });
    assert.equal(await readFile(join(targetDir, 'other.txt'), 'utf8'), 'keep');
    assert.deepEqual((await readdir(targetDir)).sort(), ['a.txt', 'other.txt']);
  });
}

test('copyExpectedFiles rejects a special entry in the target directory', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const target = join(base, 'target');
  const stateFile = join(base, 'state.json');
  await mkdir(source);
  await mkdir(target);
  await symlink(source, join(target, 'link'));
  const state = {};
  await expectBackupError(
    () => copyExpectedFiles({
      sourceRoot: source, targetRoot: target, files: [], state, stateFile, label: 'コピー',
    }),
    'TARGET_NOT_EMPTY',
    'コピー先に通常ファイル以外があります: link',
  );
  assert.equal((await lstat(join(target, 'link'))).isSymbolicLink(), true);
  assert.equal(await exists(stateFile), false);
  assert.deepEqual(await readdir(target), ['link']);
});

test('copyExpectedFiles rejects an extra file in the target directory', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const target = join(base, 'target');
  const stateFile = join(base, 'state.json');
  await mkdir(source);
  await mkdir(target);
  await writeFile(join(target, 'extra.txt'), 'keep');
  const state = {};
  await expectBackupError(
    () => copyExpectedFiles({
      sourceRoot: source, targetRoot: target, files: [], state, stateFile, label: 'コピー',
    }),
    'TARGET_NOT_EMPTY',
    'コピー先にマニフェスト外のファイルがあります: extra.txt',
  );
  assert.equal(await readFile(join(target, 'extra.txt'), 'utf8'), 'keep');
  assert.equal(await exists(stateFile), false);
});

test('copyExpectedFiles refuses to overwrite an unexplained mismatched file', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const target = join(base, 'target');
  const stateFile = join(base, 'state.json');
  await mkdir(source);
  await mkdir(target);
  await writeFile(join(source, 'a.txt'), 'good');
  await writeFile(join(target, 'a.txt'), 'evil');
  const state = {};
  await expectBackupError(
    () => copyExpectedFiles({
      sourceRoot: source, targetRoot: target, files: [fileEntry('a.txt', 'good')],
      state, stateFile, label: 'コピー',
    }),
    'TARGET_FILE_MISMATCH',
    'コピー先の既存ファイルは上書きしません: a.txt',
  );
  assert.equal(await readFile(join(target, 'a.txt'), 'utf8'), 'evil');
  assert.equal(await exists(stateFile), false);
});

test('copyExpectedFiles rejects a final verification mismatch', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const target = join(base, 'target');
  const stateFile = join(base, 'state.json');
  await mkdir(source);
  await mkdir(target);
  await writeFile(join(source, 'a.txt'), 'good');
  const state = {};
  await assert.rejects(
    () => copyExpectedFiles({
      sourceRoot: source,
      targetRoot: target,
      files: [fileEntry('a.txt', 'good')],
      state,
      stateFile,
      label: 'コピー',
      onFile: async () => {
        await writeFile(join(target, 'extra.txt'), 'extra');
      },
    }),
    (error) => {
      assert.ok(error instanceof BackupError, String(error));
      assert.equal(error.code, 'TARGET_INTEGRITY_FAILED');
      assert.equal(error.message, 'コピー後のファイル照合に失敗しました。');
      assert.equal(error.details.ok, false);
      assert.ok(error.details.errors.some((entry) => entry.code === 'EXTRA'
        && entry.path === 'extra.txt'));
      return true;
    },
  );
  assert.equal(await readFile(join(target, 'a.txt'), 'utf8'), 'good');
  assert.equal(await readFile(join(target, 'extra.txt'), 'utf8'), 'extra');
});

// ---------------------------------------------------------------------------
// Snapshot inspection

function statementFor(result, overrides = {}) {
  return {
    async all() {
      return result;
    },
    async first() {
      return result.results?.[0] ?? null;
    },
    bind() {
      return this;
    },
    ...overrides,
  };
}

function snapshotDb({ tables = [], columns = {}, rows = {} } = {}) {
  return {
    prepare(sql) {
      if (/SELECT name FROM sqlite_master/.test(sql)) {
        return statementFor({ results: tables.map((name) => ({ name })) });
      }
      if (/PRAGMA quick_check/.test(sql)) {
        return statementFor({ results: [{ quick_check: 'ok' }] });
      }
      const pragma = /PRAGMA table_info\("?([^")]+)"?\)/.exec(sql);
      if (pragma) {
        return statementFor({ results: columns[pragma[1]] ?? [] });
      }
      const digest = /^SELECT \* FROM "([^"]+)" ORDER BY .* LIMIT \? OFFSET \?/.exec(sql);
      if (digest) return statementFor({ results: rows[digest[1]] ?? [] });
      if (/^SELECT \* FROM attachments ORDER BY id$/.test(sql)) {
        return statementFor({ results: rows.attachments ?? [] });
      }
      if (/^SELECT id FROM tickets$/.test(sql)) {
        return statementFor({ results: rows.tickets ?? [] });
      }
      throw new Error(`unexpected SQL: ${sql}`);
    },
  };
}

test('snapshot inspection handles a table without any requested ACL columns', async () => {
  const db = snapshotDb({
    tables: ['departments'],
    columns: { departments: [{ name: 'x', pk: 0 }] },
    rows: { departments: [] },
  });
  const result = await snapshotPersistence(db, {});
  assert.deepEqual(result.acl.departments, []);
  assert.deepEqual(result.acl.schema.missing_columns.departments,
    ['id', 'title', 'parent_id', 'head_user_id']);
  assert.equal(result.database.quick_check.ok, true);
});

test('snapshot inspection stops page iteration when a truncated page has no cursor', async () => {
  let listCalls = 0;
  const r2 = {
    async list() {
      listCalls += 1;
      if (listCalls === 1) return { objects: [], truncated: true };
      return { objects: [], truncated: false };
    },
    async get() {
      throw new Error('no object expected');
    },
  };
  const db = snapshotDb({
    tables: ['attachments'],
    columns: { attachments: [{ name: 'id', pk: 1 }] },
    rows: { attachments: [], tickets: [] },
  });
  const result = await snapshotPersistence(db, r2);
  assert.equal(listCalls, 1);
  assert.equal(result.attachments.present, true);
  assert.deepEqual(result.attachments.extra_objects, []);
});

test('snapshot inspection records a listed object that cannot be fetched as missing', async () => {
  const r2 = {
    async list() {
      return { objects: [{ key: 'orphan.bin', size: 5 }], truncated: false };
    },
    async get() {
      return null;
    },
  };
  const db = snapshotDb({
    tables: ['attachments'],
    columns: { attachments: [{ name: 'id', pk: 1 }] },
    rows: { attachments: [], tickets: [] },
  });
  const result = await snapshotPersistence(db, r2);
  assert.deepEqual(result.attachments.extra_objects,
    [{ key: 'orphan.bin', size: 5, missing: true }]);
});

test('snapshot inspection returns an empty search section without a tickets table', async () => {
  const db = snapshotDb({ tables: [], columns: {}, rows: {} });
  const result = await snapshotPersistence(db, {});
  assert.deepEqual(result.search, {
    terms: [],
    queries: [],
    schema: { missing_tables: ['tickets', 'users', 'articles', 'article_versions'] },
    digest: digestJson({ terms: [], queries: [] }),
  });
});

// ---------------------------------------------------------------------------
// Backup creation and verification

let fixtureRoot;
let sharedSource;
let baseBackup;
let baseBackupResult;
let baseNow;
let sourceTree;

before(async () => {
  fixtureRoot = await mkdtemp(join(tmpdir(), 'surf-backup-fixture-'));
  sharedSource = join(fixtureRoot, 'source');
  await mkdir(sharedSource);
  await withPersistence(sharedSource, {}, async ({ db }) => {
    await db.prepare(`CREATE TABLE tickets (
      id TEXT PRIMARY KEY, number INTEGER, title TEXT, description TEXT, tags TEXT,
      status TEXT, category TEXT, group_id TEXT, requester_id TEXT, kind TEXT
    )`).run();
  });
  baseBackup = join(fixtureRoot, 'base-backup');
  baseNow = Date.parse('2026-01-01T00:00:00.000Z');
  baseBackupResult = await createBackup({
    source: sharedSource, destination: baseBackup, now: baseNow,
  });
  sourceTree = baseBackupResult.manifest.integrity.source_tree_sha256;
});

after(() => rm(fixtureRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

function validState(overrides = {}) {
  return {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    backup_id: 'state-guard',
    source_root: sharedSource,
    source_tree_sha256: sourceTree,
    created_at: new Date(baseNow).toISOString(),
    status: 'in_progress',
    files: {},
    ...overrides,
  };
}

test('createBackup rejects a destination inside the source directory', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const destination = join(source, 'out');
  await mkdir(source);
  await writeFile(join(source, RESTORE_PENDING_FILE), '{}');
  await expectBackupError(
    () => createBackup({ source, destination }),
    'BACKUP_PATH_OVERLAP',
    'バックアップ元と保存先は互いの内側に置けません。',
  );
  assert.equal(await exists(destination), false);
  assert.deepEqual(await readdir(source), [RESTORE_PENDING_FILE]);
});

test('createBackup rejects a source inside the destination directory', async (t) => {
  const base = await temporary(t);
  const destination = join(base, 'root');
  const source = join(destination, 'source');
  await mkdir(source, { recursive: true });
  await writeFile(join(source, RESTORE_PENDING_FILE), '{}');
  await expectBackupError(
    () => createBackup({ source, destination }),
    'BACKUP_PATH_OVERLAP',
    'バックアップ元と保存先は互いの内側に置けません。',
  );
  assert.deepEqual(await readdir(destination), ['source']);
  assert.equal(await readFile(join(source, RESTORE_PENDING_FILE), 'utf8'), '{}');
});

test('createBackup requires a source path', async (t) => {
  const base = await temporary(t);
  const destination = join(base, 'dest');
  await withCwd(base, async () => {
    await expectBackupError(
      () => createBackup({ destination }),
      'SOURCE_REQUIRED',
      'バックアップ元を指定してください。',
    );
    assert.deepEqual(await readdir(base), []);
  });
  assert.equal(await exists(destination), false);
});

test('createBackup requires a destination path', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  await mkdir(source);
  await writeFile(join(source, RESTORE_PENDING_FILE), '{}');
  await withCwd(base, async () => {
    await expectBackupError(
      () => createBackup({ source }),
      'DESTINATION_REQUIRED',
      '保存先を指定してください。',
    );
    assert.deepEqual(await readdir(base), ['source']);
  });
});

test('createBackup rejects a missing source directory', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'missing-source');
  const destination = join(base, 'dest');
  await expectBackupError(
    () => createBackup({ source, destination }),
    'SOURCE_MISSING',
    `バックアップ元が見つかりません: ${source}`,
  );
  assert.deepEqual(await readdir(base), []);
});

test('createBackup rejects a destination that is a regular file', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'empty-source');
  const destination = join(base, 'dest-file');
  await mkdir(source);
  await writeFile(destination, 'keep');
  await expectBackupError(
    () => createBackup({ source, destination }),
    'BACKUP_DESTINATION_NOT_EMPTY',
    '保存先がディレクトリではありません。',
  );
  assert.equal(await readFile(destination, 'utf8'), 'keep');
  assert.deepEqual((await readdir(base)).sort(), ['dest-file', 'empty-source']);
});

const stateFailureCases = [
  {
    name: 'format',
    overrides: { format: 'other-format', source_tree_sha256: '0'.repeat(64) },
    code: 'BACKUP_STATE_INVALID',
    message: '保存先のバックアップ状態が不正です。',
  },
  {
    name: 'format version',
    overrides: { format_version: BACKUP_FORMAT_VERSION + 1, source_tree_sha256: '0'.repeat(64) },
    code: 'BACKUP_STATE_INVALID',
    message: '保存先のバックアップ状態が不正です。',
  },
  {
    name: 'complete status',
    overrides: { status: 'complete' },
    code: 'BACKUP_EXISTS',
    message: 'この保存先には完了済みのバックアップがあります。上書きしません。',
  },
  {
    name: 'source_changed status',
    overrides: { status: 'source_changed' },
    code: 'BACKUP_SOURCE_CHANGED',
    message: '取得元が変化したバックアップは再開できません。新しい保存先で取り直してください。',
  },
  {
    name: 'unknown status',
    overrides: { status: 'paused' },
    code: 'BACKUP_STATE_INVALID',
    message: '再開できない状態です: paused',
  },
];

for (const item of stateFailureCases) {
  test(`createBackup rejects a saved state with wrong ${item.name}`, async (t) => {
    const base = await temporary(t);
    const destination = join(base, 'dest');
    await mkdir(destination);
    const state = validState(item.overrides);
    const stateText = JSON.stringify(state, null, 2) + '\n';
    await writeFile(join(destination, BACKUP_STATE_FILE), stateText);
    let manifestBefore = null;
    if (item.name === 'unknown status') {
      manifestBefore = '{"not":"a valid manifest"}';
      await writeFile(join(destination, BACKUP_MANIFEST_FILE), manifestBefore);
    }
    await expectBackupError(
      () => createBackup({ source: sharedSource, destination }),
      item.code,
      item.message,
    );
    assert.equal(await readFile(join(destination, BACKUP_STATE_FILE), 'utf8'), stateText);
    if (manifestBefore !== null) {
      assert.equal(await readFile(join(destination, BACKUP_MANIFEST_FILE), 'utf8'), manifestBefore);
    }
    const expectedEntries = manifestBefore === null
      ? [BACKUP_STATE_FILE] : [BACKUP_MANIFEST_FILE, BACKUP_STATE_FILE].sort();
    assert.deepEqual((await readdir(destination)).sort(), expectedEntries);
  });
}

test('createBackup rejects a saved state whose source tree digest changed', async (t) => {
  const base = await temporary(t);
  const destination = join(base, 'dest');
  await mkdir(destination);
  const state = validState({ source_tree_sha256: '0'.repeat(64), status: 'in_progress' });
  await writeFile(join(destination, BACKUP_STATE_FILE), JSON.stringify(state, null, 2) + '\n');
  await expectBackupError(
    () => createBackup({ source: sharedSource, destination }),
    'BACKUP_SOURCE_CHANGED',
    '中断したバックアップの取得元が変化しています。新しい保存先で取り直してください。',
  );
  const saved = JSON.parse(await readFile(join(destination, BACKUP_STATE_FILE), 'utf8'));
  assert.equal(saved.status, 'source_changed');
  assert.equal(saved.source_tree_sha256, '0'.repeat(64));
  assert.deepEqual(await readdir(destination), [BACKUP_STATE_FILE]);
});

test('createBackup rejects a destination directory with existing data', async (t) => {
  const base = await temporary(t);
  const destination = join(base, 'dest');
  await mkdir(destination);
  await writeFile(join(destination, 'data'), 'keep');
  await expectBackupError(
    () => createBackup({ source: sharedSource, destination }),
    'BACKUP_DESTINATION_NOT_EMPTY',
    '保存先に既存データがあります。空の新しいディレクトリを指定してください。',
  );
  assert.deepEqual(await readdir(destination), ['data']);
  assert.equal(await readFile(join(destination, 'data'), 'utf8'), 'keep');
});

test('createBackup resumes from an existing complete manifest without rewriting it', async (t) => {
  const base = await temporary(t);
  const destination = join(base, 'dest');
  await cp(baseBackup, destination, { recursive: true });
  const statePath = join(destination, BACKUP_STATE_FILE);
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  state.status = 'in_progress';
  delete state.completed_at;
  await writeFile(statePath, JSON.stringify(state, null, 2) + '\n');
  const manifestBefore = await readFile(join(destination, BACKUP_MANIFEST_FILE), 'utf8');

  const result = await createBackup({
    source: sharedSource, destination, now: baseNow + 86_400_000,
  });
  assert.equal(result.ok, true);
  assert.equal(result.resumed, true);
  assert.equal(result.manifest.completed_at, baseBackupResult.manifest.completed_at);
  assert.equal(result.state.status, 'complete');
  assert.equal(await readFile(join(destination, BACKUP_MANIFEST_FILE), 'utf8'), manifestBefore);
  const saved = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(saved.status, 'complete');
  assert.equal(saved.completed_at, baseBackupResult.manifest.completed_at);
});

test('createBackup rejects an existing manifest that fails verification', async (t) => {
  const base = await temporary(t);
  const destination = join(base, 'dest');
  await cp(baseBackup, destination, { recursive: true });
  const manifestPath = join(destination, BACKUP_MANIFEST_FILE);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.label = 'tampered metadatum';
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  await writeFile(manifestPath, manifestText);
  const statePath = join(destination, BACKUP_STATE_FILE);
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  state.status = 'in_progress';
  delete state.completed_at;
  const stateText = JSON.stringify(state, null, 2) + '\n';
  await writeFile(statePath, stateText);

  await assert.rejects(
    () => createBackup({ source: sharedSource, destination }),
    (error) => {
      assert.ok(error instanceof BackupError, String(error));
      assert.equal(error.code, 'BACKUP_INTEGRITY_FAILED');
      assert.equal(error.message, '完了済みマニフェストの検証に失敗しました。');
      assert.ok(Array.isArray(error.details.errors) && error.details.errors.length > 0);
      return true;
    },
  );
  assert.equal(await readFile(manifestPath, 'utf8'), manifestText);
  assert.equal(await readFile(statePath, 'utf8'), stateText);
});

test('createBackup aborts when the source changes during copying', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const destination = join(base, 'dest');
  await mkdir(source);
  await writeFile(join(source, 'a.txt'), 'original');
  await expectBackupError(
    () => createBackup({
      source,
      destination,
      now: baseNow,
      hooks: {
        afterCopyFile: async (path) => {
          assert.equal(path, 'a.txt');
          await writeFile(join(source, 'a.txt'), 'changed');
        },
      },
    }),
    'BACKUP_SOURCE_CHANGED',
    'バックアップ中に取得元が変化しました。サービスを停止して取り直してください。',
  );
  assert.equal(await readFile(join(source, 'a.txt'), 'utf8'), 'changed');
  assert.equal(await readFile(join(destination, BACKUP_DATA_DIR, 'a.txt'), 'utf8'), 'original');
  assert.equal(await exists(join(destination, BACKUP_MANIFEST_FILE)), false);
  const saved = JSON.parse(await readFile(join(destination, BACKUP_STATE_FILE), 'utf8'));
  assert.equal(saved.status, 'source_changed');
});

test('verifyBackup requires a backup directory', async (t) => {
  const base = await temporary(t);
  await withCwd(base, async () => {
    await expectBackupError(
      () => verifyBackup({}),
      'BACKUP_REQUIRED',
      'バックアップを指定してください。',
    );
    assert.deepEqual(await readdir(base), []);
  });
});

test('verifyBackup reports a missing manifest', async (t) => {
  const base = await temporary(t);
  const dir = join(base, 'backup');
  await mkdir(dir);
  await expectBackupError(
    () => verifyBackup({ backupDir: dir }),
    'MANIFEST_MISSING',
    `マニフェストが見つかりません: ${join(dir, BACKUP_MANIFEST_FILE)}`,
  );
  assert.deepEqual(await readdir(dir), []);
});

test('backup prune excludes a backup with a symlinked manifest', async (t) => {
  const base = await temporary(t);
  const root = join(base, 'prunes');
  const candidate = join(root, 'candidate');
  const target = join(base, 'manifest.json');
  await mkdir(candidate, { recursive: true });
  await writeFile(target, '{}');
  await symlink(target, join(candidate, BACKUP_MANIFEST_FILE));
  await assert.rejects(
    () => pruneBackups({ dir: root, now: baseNow, days: 30 }),
    (error) => {
      assert.ok(error instanceof BackupError, String(error));
      assert.equal(error.code, 'PRUNE_NO_VALID_BACKUP');
      const item = error.details.excluded.find((entry) => entry.name === 'candidate');
      assert.equal(item?.reason, 'symlink');
      return true;
    },
  );
  assert.equal((await lstat(join(candidate, BACKUP_MANIFEST_FILE))).isSymbolicLink(), true);
  assert.equal(await readFile(target, 'utf8'), '{}');
});

test('backup prune excludes a FIFO manifest without waiting to read it', async (t) => {
  const base = await temporary(t);
  const root = join(base, 'prunes');
  const candidate = join(root, 'candidate');
  await mkdir(candidate, { recursive: true });
  const fifo = join(candidate, BACKUP_MANIFEST_FILE);
  const made = spawnSync('mkfifo', [fifo], { encoding: 'utf8', timeout: 5000 });
  if (made.error?.code === 'ENOENT') {
    t.skip('mkfifo is unavailable in this environment');
    return;
  }
  assert.equal(made.status, 0, made.stderr);
  const script = `
    import { pruneBackups } from ${JSON.stringify(new URL('../local/backup.mjs', import.meta.url).href)};
    try {
      await pruneBackups({ dir: ${JSON.stringify(root)}, now: ${baseNow}, days: 30 });
      console.log(JSON.stringify({ ok: true }));
    } catch (error) {
      console.log(JSON.stringify({
        ok: false, code: error?.code ?? null,
        excluded: error?.details?.excluded ?? null,
      }));
    }
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: { ...process.env, SURF_ENVIRONMENT: 'development', NO_COLOR: '1' },
    encoding: 'utf8',
    timeout: 8000,
    killSignal: 'SIGKILL',
  });
  assert.equal(result.error, undefined, result.error?.message ?? result.stderr);
  assert.equal(result.status, 0, `status=${result.status} stderr=${result.stderr.slice(-500)}`);
  const payload = JSON.parse(result.stdout.trim().split('\n').at(-1));
  assert.equal(payload.ok, false);
  assert.equal(payload.code, 'PRUNE_NO_VALID_BACKUP');
  const item = payload.excluded?.find((entry) => entry.name === 'candidate');
  assert.equal(item?.reason, 'manifest-invalid');
  assert.equal((await lstat(fifo)).isFIFO(), true);
});

test('backup prune excludes a verified backup whose created_at is unreadable', async (t) => {
  const base = await temporary(t);
  const root = join(base, 'prunes');
  const candidate = join(root, 'candidate');
  await mkdir(root, { recursive: true });
  await cp(baseBackup, candidate, { recursive: true });
  await rm(join(candidate, BACKUP_STATE_FILE));
  const manifestPath = join(candidate, BACKUP_MANIFEST_FILE);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.created_at = 'not-a-date';
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  await assert.rejects(
    () => pruneBackups({ dir: root, now: baseNow, days: 30 }),
    (error) => {
      assert.ok(error instanceof BackupError, String(error));
      assert.equal(error.code, 'PRUNE_NO_VALID_BACKUP');
      const item = error.details.excluded.find((entry) => entry.name === 'candidate');
      assert.equal(item?.reason, 'manifest-invalid');
      return true;
    },
  );
  assert.equal(await exists(candidate), true);
});

test('backup CLI rejects a positional argument', async (t) => {
  const cwd = await temporary(t);
  const result = runCli(['create', 'bad'], cwd);
  assert.equal(result.status, 1);
  assert.ok(result.payload, result.stderr);
  assert.equal(result.payload.code, 'ARGUMENT_INVALID');
  assert.equal(result.payload.message, '不明な引数: bad');
  assert.deepEqual(await readdir(cwd), []);
});

test('backup CLI requires --source for create', async (t) => {
  const base = await temporary(t);
  const cwd = join(base, 'cwd');
  await mkdir(cwd);
  const out = join(base, 'out');
  const result = runCli(['create', '--out', out], cwd);
  assert.equal(result.status, 1);
  assert.ok(result.payload, result.stderr);
  assert.equal(result.payload.code, 'SOURCE_REQUIRED');
  assert.equal(result.payload.message, '--source を指定してください。');
  assert.deepEqual(await readdir(cwd), []);
  assert.equal(await exists(out), false);
});

test('backup CLI requires --out for create', async (t) => {
  const base = await temporary(t);
  const cwd = join(base, 'cwd');
  const source = join(base, 'source');
  await mkdir(cwd);
  await mkdir(source);
  await writeFile(join(source, RESTORE_PENDING_FILE), '{}');
  const result = runCli(['create', '--source', source], cwd);
  assert.equal(result.status, 1);
  assert.ok(result.payload, result.stderr);
  assert.equal(result.payload.code, 'DESTINATION_REQUIRED');
  assert.equal(result.payload.message, '--out を指定してください。');
  assert.deepEqual(await readdir(cwd), []);
});

test('backup CLI verify requires --backup', async (t) => {
  const cwd = await temporary(t);
  const result = runCli(['verify'], cwd);
  assert.equal(result.status, 1);
  assert.ok(result.payload, result.stderr);
  assert.equal(result.payload.code, 'BACKUP_REQUIRED');
  assert.equal(result.payload.message, '--backup を指定してください。');
  assert.deepEqual(await readdir(cwd), []);
});

// ---------------------------------------------------------------------------
// Prune validation

test('hiddenPruneReason protects a directory holding the r2 store', async (t) => {
  const base = await temporary(t);
  const root = join(base, 'root');
  await mkdir(join(root, 'r2'), { recursive: true });
  assert.equal(await hiddenPruneReason(root),
    '実行中のデータ保存先は --dir に指定できません。');
  assert.deepEqual(await readdir(root), ['r2']);
});

test('validatePruneRoot requires a directory operand', async (t) => {
  const base = await temporary(t);
  await withCwd(base, async () => {
    await expectBackupError(
      () => validatePruneRoot(undefined),
      'PRUNE_DIR_REQUIRED',
      '--dir を指定してください。',
    );
    assert.deepEqual(await readdir(base), []);
  });
});

test('validatePruneRoot rejects a boolean true directory operand', async (t) => {
  const base = await temporary(t);
  await withCwd(base, async () => {
    await expectBackupError(
      () => validatePruneRoot(true),
      'PRUNE_DIR_REQUIRED',
      '--dir を指定してください。',
    );
    assert.deepEqual(await readdir(base), []);
  });
});

test('runPrune rejects a non-integer clock without touching the directory', async (t) => {
  const base = await temporary(t);
  const root = join(base, 'root');
  await mkdir(root);
  await expectBackupError(
    () => runPrune({ dir: root, now: 1.5 }),
    'PRUNE_CLOCK_INVALID',
    '現在時刻を確認できません。',
  );
  assert.deepEqual(await readdir(root), []);
});

for (const now of [0, -5]) {
  test(`runPrune rejects a non-positive clock (${now})`, async (t) => {
    const base = await temporary(t);
    const root = join(base, 'root');
    await mkdir(root);
    await expectBackupError(
      () => runPrune({ dir: root, now }),
      'PRUNE_CLOCK_INVALID',
      '現在時刻を確認できません。',
    );
    assert.deepEqual(await readdir(root), []);
  });
}

test('runPrune excludes an inspection result that is absent', async (t) => {
  const base = await temporary(t);
  const root = join(base, 'root');
  await mkdir(root);
  await writeFile(join(root, 'item'), 'keep');
  await assert.rejects(
    () => runPrune({ dir: root, now: baseNow, inspect: async () => null }),
    (error) => {
      assert.ok(error instanceof BackupError, String(error));
      assert.equal(error.code, 'PRUNE_NO_VALID_BACKUP');
      const item = error.details.excluded.find((entry) => entry.name === 'item');
      assert.equal(item?.reason, 'excluded');
      return true;
    },
  );
  assert.equal(await readFile(join(root, 'item'), 'utf8'), 'keep');
});

test('runPrune excludes an inspection result with an invalid date', async (t) => {
  const base = await temporary(t);
  const root = join(base, 'root');
  await mkdir(root);
  await writeFile(join(root, 'item'), 'keep');
  await assert.rejects(
    () => runPrune({
      dir: root, now: baseNow, inspect: async () => ({ createdAt: 'not-a-time' }),
    }),
    (error) => {
      assert.ok(error instanceof BackupError, String(error));
      assert.equal(error.code, 'PRUNE_NO_VALID_BACKUP');
      const item = error.details.excluded.find((entry) => entry.name === 'item');
      assert.equal(item?.reason, 'invalid-date');
      return true;
    },
  );
  assert.equal(await readFile(join(root, 'item'), 'utf8'), 'keep');
});
