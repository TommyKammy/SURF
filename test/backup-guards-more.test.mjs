import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import {
  lstat, mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  BACKUP_DATA_DIR, BACKUP_FORMAT, BACKUP_FORMAT_VERSION, BACKUP_MANIFEST_FILE,
  BackupError, digestJson, filesDigest, scanTree, sha256Hex,
} from '../local/backup-common.mjs';
import { verifyBackup } from '../local/backup.mjs';
import { startAccessLedgerExports } from '../local/access-ledger-export.mjs';
import { splitSqlStatements } from '../local/sql-statements.mjs';

const backupScript = fileURLToPath(new URL('../local/backup.mjs', import.meta.url));

async function temporary(t, prefix = 'surf-backup-more-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

async function expectBackupError(action, code, message) {
  await assert.rejects(action, (error) => {
    assert.ok(error instanceof BackupError, String(error));
    assert.equal(error.code, code);
    if (message !== undefined) assert.equal(error.message, message);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Restore-pending tree scan

test('scanTree rejects a symbolic link in the source tree', async (t) => {
  const base = await temporary(t);
  const root = join(base, 'root');
  await mkdir(root);
  await writeFile(join(root, 'a.txt'), 'content');
  await symlink('a.txt', join(root, 'link'));
  await expectBackupError(
    () => scanTree(root),
    'SYMLINK_UNSUPPORTED',
    'シンボリックリンクは扱いません: link',
  );
  assert.equal(await readFile(join(root, 'link'), 'utf8'), 'content');
  assert.deepEqual((await readdir(root)).sort(), ['a.txt', 'link']);
});

test('scanTree rejects a special file in the source tree', async (t) => {
  const base = fs.mkdtempSync('/tmp/surf-backup-more-sock-');
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const root = join(base, 'r');
  await mkdir(root);
  const socketPath = join(root, 'sock');
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  try {
    await expectBackupError(
      () => scanTree(root),
      'SPECIAL_FILE_UNSUPPORTED',
      '通常ファイル以外は扱いません: sock',
    );
    assert.equal((await lstat(socketPath)).isSocket(), true);
    assert.deepEqual(await readdir(root), ['sock']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ---------------------------------------------------------------------------
// Backup manifest validation

const emptyDigest = filesDigest([]);

function baseManifest() {
  return {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    backup_id: 'backup-1',
    created_at: '2026-01-01T00:00:00.000Z',
    payload: { root: BACKUP_DATA_DIR, files: [] },
    integrity: {
      source_tree_sha256: emptyDigest,
      payload_tree_sha256: emptyDigest,
      logical_sha256: digestJson({}),
    },
    logical: {},
  };
}

function fileManifest(file) {
  const manifest = baseManifest();
  manifest.payload.files = [file];
  const digest = filesDigest([file]);
  manifest.integrity.source_tree_sha256 = digest;
  manifest.integrity.payload_tree_sha256 = digest;
  return manifest;
}

async function expectManifestRejected(t, value, message) {
  const base = await temporary(t);
  const dir = join(base, 'backup');
  await mkdir(dir);
  const manifestPath = join(dir, BACKUP_MANIFEST_FILE);
  const text = JSON.stringify(value, null, 2) + '\n';
  await writeFile(manifestPath, text);
  await expectBackupError(
    () => verifyBackup({ backupDir: dir, deep: false }),
    'MANIFEST_INVALID',
    message,
  );
  assert.equal(await readFile(manifestPath, 'utf8'), text);
  assert.deepEqual(await readdir(dir), [BACKUP_MANIFEST_FILE]);
  assert.equal(await lstat(join(dir, BACKUP_DATA_DIR)).then(() => true, () => false), false);
}

const manifestCases = [
  {
    name: 'a null manifest',
    value: () => null,
    message: 'マニフェストがありません。',
  },
  {
    name: 'a non-object manifest',
    value: () => 'not-an-object',
    message: 'マニフェストがありません。',
  },
  {
    name: 'a different backup format',
    value: () => ({ ...baseManifest(), format: 'other-format' }),
    message: 'バックアップ形式が一致しません。',
  },
  {
    name: 'a different backup format version',
    value: () => ({ ...baseManifest(), format_version: BACKUP_FORMAT_VERSION + 1 }),
    message: 'バックアップ形式の版が未対応です。',
  },
  {
    name: 'a non-string backup id',
    value: () => ({ ...baseManifest(), backup_id: 123 }),
    message: 'backup_id がありません。',
  },
  {
    name: 'an empty backup id',
    value: () => ({ ...baseManifest(), backup_id: '' }),
    message: 'backup_id がありません。',
  },
  {
    name: 'a missing created_at',
    value: () => ({ ...baseManifest(), created_at: null }),
    message: '必須項目がありません。',
  },
  {
    name: 'a missing payload',
    value: () => ({ ...baseManifest(), payload: null }),
    message: '必須項目がありません。',
  },
  {
    name: 'a missing integrity block',
    value: () => ({ ...baseManifest(), integrity: null }),
    message: '必須項目がありません。',
  },
  {
    name: 'a wrong payload root',
    value: () => {
      const manifest = baseManifest();
      manifest.payload.root = 'other';
      return manifest;
    },
    message: 'payload.root が不正です。',
  },
  {
    name: 'a non-array payload file list',
    value: () => {
      const manifest = baseManifest();
      manifest.payload.files = {};
      return manifest;
    },
    message: 'payload.files が不正です。',
  },
  {
    name: 'a non-integer file size',
    value: () => fileManifest({ path: 'a.txt', size: 1.5, sha256: 'a'.repeat(64) }),
    message: 'サイズが不正です: a.txt',
  },
  {
    name: 'a negative file size',
    value: () => fileManifest({ path: 'a.txt', size: -1, sha256: 'a'.repeat(64) }),
    message: 'サイズが不正です: a.txt',
  },
  {
    name: 'a non-string file digest',
    value: () => fileManifest({ path: 'a.txt', size: 1, sha256: ['a'.repeat(64)] }),
    message: 'SHA-256 が不正です: a.txt',
  },
  {
    name: 'a malformed file digest',
    value: () => fileManifest({ path: 'a.txt', size: 1, sha256: 'g'.repeat(64) }),
    message: 'SHA-256 が不正です: a.txt',
  },
  {
    name: 'a missing logical block',
    value: () => ({ ...baseManifest(), logical: null }),
    message: 'logical がありません。',
  },
  {
    name: 'a non-object logical block',
    value: () => ({ ...baseManifest(), logical: 'not-an-object' }),
    message: 'logical がありません。',
  },
];

const integrityKeys = ['source_tree_sha256', 'payload_tree_sha256', 'logical_sha256'];

for (const key of integrityKeys) {
  manifestCases.push({
    name: `a non-string integrity.${key}`,
    value: () => {
      const manifest = baseManifest();
      manifest.integrity[key] = [manifest.integrity[key]];
      return manifest;
    },
    message: `integrity.${key} が不正です。`,
  });
  manifestCases.push({
    name: `a malformed integrity.${key}`,
    value: () => {
      const manifest = baseManifest();
      manifest.integrity[key] = 'g'.repeat(64);
      return manifest;
    },
    message: `integrity.${key} が不正です。`,
  });
}

for (const item of manifestCases) {
  test(`verifyBackup rejects a manifest with ${item.name}`, async (t) => {
    await expectManifestRejected(t, item.value(), item.message);
  });
}

test('backup CLI verify exits with status one when verification reports errors', async (t) => {
  const base = await temporary(t);
  const dir = join(base, 'backup');
  await mkdir(dir);
  const file = { path: 'a.txt', size: 3, sha256: sha256Hex('abc') };
  const manifest = fileManifest(file);
  const manifestPath = join(dir, BACKUP_MANIFEST_FILE);
  const text = JSON.stringify(manifest, null, 2) + '\n';
  await writeFile(manifestPath, text);
  const result = spawnSync(process.execPath, [backupScript, 'verify', '--backup', dir, '--no-deep'], {
    cwd: base,
    env: { ...process.env, NO_COLOR: '1' },
    encoding: 'utf8',
    timeout: 15000,
    killSignal: 'SIGKILL',
  });
  assert.equal(result.status, 1, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, false);
  assert.equal(payload.errors.some((entry) => entry.scope === 'payload'
    && entry.code === 'MISSING' && entry.path === 'a.txt'), true);
  assert.equal(result.stderr, '');
  assert.equal(await readFile(manifestPath, 'utf8'), text);
  assert.deepEqual(await readdir(dir), [BACKUP_MANIFEST_FILE]);
  assert.equal(await lstat(join(dir, BACKUP_DATA_DIR)).then(() => true, () => false), false);
});

// ---------------------------------------------------------------------------
// Automatic ledger scheduling

function emptyLedgerDb() {
  return {
    prepare(sql) {
      return {
        sql,
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          return null;
        },
        async all() {
          return { results: [] };
        },
        async run() {
          return { meta: { changes: 1 } };
        },
      };
    },
    async batch(statements) {
      return statements.map(() => ({ results: [] }));
    },
  };
}

const fixedLedgerTime = Date.parse('2026-01-02T03:04:05.000Z');
const fixedLedgerName = 'auto-20260102T030405000Z.json';

async function ledgerDirectories(t) {
  const base = await temporary(t, 'surf-ledger-more-');
  const source = join(base, 'data');
  const dir = join(base, 'ledgers');
  await mkdir(source, { mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
  return { base, source, dir };
}

test('automatic export does not start another attempt while an attempt is running', async (t) => {
  const { source, dir } = await ledgerDirectories(t);
  const logs = [];
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const originalRealpath = fs.promises.realpath;
  const state = { calls: 0, before: null, after: null, invoke: true };
  fs.promises.realpath = async (...args) => {
    state.calls += 1;
    return originalRealpath.call(fs.promises, ...args);
  };
  syncBuiltinESMExports();
  globalThis.setTimeout = (fn, delay) => {
    const handle = { fn, delay, unref() {}, canceled: false };
    if (state.invoke) {
      state.invoke = false;
      state.before = state.calls;
      fn();
      state.after = state.calls;
    }
    return handle;
  };
  globalThis.clearTimeout = (handle) => {
    if (handle && typeof handle === 'object') handle.canceled = true;
    else originalClearTimeout(handle);
  };
  let handle = null;
  try {
    handle = startAccessLedgerExports({
      db: emptyLedgerDb(), dir, source, company: null,
      intervalMs: 600_000, retryMs: 600_000,
      now: () => fixedLedgerTime, log: (line) => logs.push(line),
    });
    await handle.firstAttempt;
  } finally {
    await handle?.stop();
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    fs.promises.realpath = originalRealpath;
    syncBuiltinESMExports();
  }
  assert.notEqual(state.before, null);
  assert.equal(state.after, state.before);
  assert.deepEqual(logs, []);
  assert.deepEqual(await readdir(dir), [fixedLedgerName]);
});

test('automatic export ignores a scheduled callback that fires after stop', async (t) => {
  const { source, dir } = await ledgerDirectories(t);
  const logs = [];
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const originalRealpath = fs.promises.realpath;
  const state = { calls: 0, timers: [] };
  fs.promises.realpath = async (...args) => {
    state.calls += 1;
    return originalRealpath.call(fs.promises, ...args);
  };
  syncBuiltinESMExports();
  globalThis.setTimeout = (fn, delay) => {
    const handle = { fn, delay, unref() {}, canceled: false };
    state.timers.push(handle);
    return handle;
  };
  globalThis.clearTimeout = (handle) => {
    if (handle && typeof handle === 'object') handle.canceled = true;
    else originalClearTimeout(handle);
  };
  let handle = null;
  try {
    handle = startAccessLedgerExports({
      db: emptyLedgerDb(), dir, source, company: null,
      intervalMs: 600_000, retryMs: 600_000,
      now: () => fixedLedgerTime, log: (line) => logs.push(line),
    });
    await handle.firstAttempt;
    assert.equal(state.timers.length, 1);
    await handle.stop();
    const before = state.calls;
    state.timers[0].fn();
    const after = state.calls;
    await handle.stop();
    assert.equal(after, before);
  } finally {
    await handle?.stop();
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    fs.promises.realpath = originalRealpath;
    syncBuiltinESMExports();
  }
  assert.deepEqual(logs, []);
  assert.deepEqual(await readdir(dir), [fixedLedgerName]);
});

test('automatic export schedules nothing when stopped during an attempt', async (t) => {
  const { source, dir } = await ledgerDirectories(t);
  const logs = [];
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const state = { timers: [], release: null };
  const gate = new Promise((resolve) => { state.release = resolve; });
  let enteredResolve;
  const entered = new Promise((resolve) => { enteredResolve = resolve; });
  globalThis.setTimeout = (fn, delay) => {
    const handle = { fn, delay, unref() {}, canceled: false };
    state.timers.push(handle);
    return handle;
  };
  globalThis.clearTimeout = (handle) => {
    if (handle && typeof handle === 'object') handle.canceled = true;
    else originalClearTimeout(handle);
  };
  const openFile = async (path, flags, mode) => {
    const real = await open(path, flags, mode);
    enteredResolve();
    return {
      async writeFile(data, encoding) {
        await gate;
        return real.writeFile(data, encoding);
      },
      sync: () => real.sync(),
      close: () => real.close(),
    };
  };
  let handle = null;
  try {
    handle = startAccessLedgerExports({
      db: emptyLedgerDb(), dir, source, company: null,
      intervalMs: 600_000, retryMs: 600_000,
      now: () => fixedLedgerTime, log: (line) => logs.push(line),
      openFile,
    });
    await entered;
    const stopping = handle.stop();
    state.release();
    await stopping;
    assert.deepEqual(state.timers, []);
  } finally {
    state.release();
    await handle?.stop();
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
  assert.deepEqual(logs, []);
  assert.deepEqual(await readdir(dir), [fixedLedgerName]);
});

// ---------------------------------------------------------------------------
// SQL statement splitting

test('splitSqlStatements rejects a trigger header without a BEGIN body', () => {
  assert.throws(
    () => splitSqlStatements('CREATE TRIGGER tr AFTER INSERT ON t', 'input.sql'),
    (error) => {
      assert.equal(error.message, 'input.sql:1: incomplete CREATE TRIGGER: missing BEGIN ... END');
      return true;
    },
  );
});
