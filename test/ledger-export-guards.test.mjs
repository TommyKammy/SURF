import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import {
  chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackupError, digestJson } from '../local/backup-common.mjs';
import {
  pruneAutoAccessLedgers, startAccessLedgerExports, validateAccessLedgerDirectory,
} from '../local/access-ledger-export.mjs';

async function temporary(t, prefix = 'surf-ledger-guards-') {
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

async function expectBackupError(action, code, message) {
  await assert.rejects(action, (error) => {
    assert.ok(error instanceof BackupError, String(error));
    assert.equal(error.code, code);
    if (message !== undefined) assert.equal(error.message, message);
    return true;
  });
}

test('validateAccessLedgerDirectory requires an output directory and writes nothing', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'data');
  const cwd = join(base, 'cwd');
  await mkdir(source, { mode: 0o700 });
  await mkdir(cwd, { mode: 0o700 });
  await withCwd(cwd, async () => {
    await expectBackupError(
      () => validateAccessLedgerDirectory({ source }),
      'LEDGER_DIR_REQUIRED',
      '権限の控えの書き出し先を指定してください。',
    );
    assert.deepEqual(await readdir(cwd), []);
  });
  assert.deepEqual(await readdir(source), []);
});

test('validateAccessLedgerDirectory rethrows a non-ENOENT stat error', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'data');
  const blocker = join(base, 'blocker');
  await mkdir(source, { mode: 0o700 });
  await writeFile(blocker, 'plain file', { mode: 0o600 });
  const dir = join(blocker, 'nested');

  await assert.rejects(
    () => validateAccessLedgerDirectory({ source, dir }),
    (error) => {
      assert.equal(error instanceof BackupError, false);
      assert.equal(error.code, 'ENOTDIR');
      return true;
    },
  );
  assert.equal(await readFile(blocker, 'utf8'), 'plain file');
  assert.deepEqual((await readdir(base)).sort(), ['blocker', 'data']);
});

test('pruneAutoAccessLedgers treats an absent directory as empty', async (t) => {
  const base = await temporary(t);
  const dir = join(base, 'missing');
  const result = await pruneAutoAccessLedgers({ dir, company: null, now: 1_000 });
  assert.deepEqual(result, { removed: [], failures: [] });
  await assert.rejects(() => lstat(dir), (error) => error.code === 'ENOENT');
  assert.deepEqual(await readdir(base), []);
});

test('automatic export keeps a read failure distinct from invalid JSON and leaves no ledger', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'data');
  const dir = join(base, 'ledgers');
  const cwd = join(base, 'cwd');
  await mkdir(source, { mode: 0o700 });
  await mkdir(cwd, { mode: 0o700 });
  const logs = [];
  const fixed = Date.parse('2026-01-02T03:04:05.000Z');
  await withCwd(cwd, async () => {
    const fakeHandle = {
      async writeFile() {},
      async sync() {},
      async close() {},
    };
    const handle = startAccessLedgerExports({
      db: emptyLedgerDb(), dir, source, company: null, intervalMs: 600_000, retryMs: 600_000,
      now: () => fixed, log: (line) => logs.push(line),
      openFile: async () => fakeHandle,
    });
    try {
      await handle.firstAttempt;
    } finally {
      await handle.stop();
    }
  });
  assert.equal(logs.length, 1);
  assert.deepEqual(JSON.parse(logs[0]), { ok: false, code: 'ENOENT' });
  assert.deepEqual(await readdir(dir), []);
  assert.deepEqual(await readdir(cwd), []);
});

test('automatic export rejects read-back content whose digest differs from the built ledger', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'data');
  const dir = join(base, 'ledgers');
  const cwd = join(base, 'cwd');
  await mkdir(source, { mode: 0o700 });
  await mkdir(cwd, { mode: 0o700 });
  const logs = [];
  const fixed = Date.parse('2026-01-02T03:04:05.000Z');
  const openFile = async (path, flags, mode) => {
    const real = await open(path, flags, mode);
    return {
      async writeFile(data, encoding) {
        const raw = JSON.parse(String(data));
        delete raw.sha256;
        raw.created_at = new Date(Date.parse(raw.created_at) + 1000).toISOString();
        const altered = { ...raw, sha256: digestJson(raw) };
        return real.writeFile(JSON.stringify(altered, null, 2) + '\n', encoding);
      },
      sync: () => real.sync(),
      close: () => real.close(),
      readFile: () => real.readFile(),
    };
  };
  await withCwd(cwd, async () => {
    const handle = startAccessLedgerExports({
      db: emptyLedgerDb(), dir, source, company: null, intervalMs: 600_000, retryMs: 600_000,
      now: () => fixed, log: (line) => logs.push(line), openFile,
    });
    try {
      await handle.firstAttempt;
    } finally {
      await handle.stop();
    }
  });
  assert.equal(logs.length, 1);
  assert.deepEqual(JSON.parse(logs[0]), { ok: false, code: 'LEDGER_SHA256' });
  assert.deepEqual(await readdir(dir), []);
  assert.deepEqual(await readdir(cwd), []);
});

async function exportAfterDirectoryChange(t, change) {
  const base = await temporary(t);
  const source = join(base, 'data');
  const dir = join(base, 'ledgers');
  const outside = join(base, 'outside');
  await mkdir(source, { mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
  await mkdir(outside, { mode: 0o700 });
  const logs = [];
  const fixed = Date.parse('2026-01-02T03:04:05.000Z');
  const original = fs.promises.lstat;
  let calls = 0;
  fs.promises.lstat = async (path, options) => {
    if (String(path) === dir) {
      calls += 1;
      if (calls === 3) return change({
        lstat: () => original.call(fs.promises, path, options),
        dir,
        outside,
      });
    }
    return original.call(fs.promises, path, options);
  };
  syncBuiltinESMExports();
  let handle = null;
  try {
    handle = startAccessLedgerExports({
      db: emptyLedgerDb(), dir, source, company: null, intervalMs: 600_000, retryMs: 600_000,
      now: () => fixed, log: (line) => logs.push(JSON.parse(line)),
    });
    await handle.firstAttempt;
  } finally {
    await handle?.stop();
    fs.promises.lstat = original;
    syncBuiltinESMExports();
  }
  assert.equal(calls >= 3, true);
  return { dir, outside, logs };
}

test('automatic export rejects a directory replaced by a symbolic link after the first check', async (t) => {
  const { dir, outside, logs } = await exportAfterDirectoryChange(t, async ({ lstat, dir, outside }) => {
    await rm(dir, { recursive: true, force: true });
    await symlink(outside, dir);
    return lstat();
  });
  assert.deepEqual(logs, [{ ok: false, code: 'LEDGER_DIR_SYMLINK' }]);
  assert.equal((await lstat(dir)).isSymbolicLink(), true);
});

test('automatic export rejects a directory replaced by a file after the first check', async (t) => {
  const { logs } = await exportAfterDirectoryChange(t, async ({ lstat, dir }) => {
    await rm(dir, { recursive: true, force: true });
    await writeFile(dir, 'not a directory', { mode: 0o600 });
    return lstat();
  });
  assert.deepEqual(logs, [{ ok: false, code: 'LEDGER_DIR_INVALID' }]);
});

test('automatic export rejects directory permissions widened after the first check', async (t) => {
  const { dir, logs } = await exportAfterDirectoryChange(t, async ({ lstat, dir }) => {
    await chmod(dir, 0o755);
    return lstat();
  });
  assert.deepEqual(logs, [{ ok: false, code: 'LEDGER_DIR_PERMISSIONS' }]);
  assert.deepEqual(await readdir(dir), []);
});

test('automatic export reports a stat failure after the first check instead of continuing', async (t) => {
  const { dir, logs } = await exportAfterDirectoryChange(t, async () => {
    const error = new Error('simulated stat failure');
    error.code = 'EIO';
    throw error;
  });
  assert.deepEqual(logs, [{ ok: false, code: 'EIO' }]);
  assert.deepEqual(await readdir(dir), []);
});

const validationCases = [
  {
    name: 'database',
    code: 'DB_REQUIRED',
    message: '権限の控えのデータベースがありません。',
    options: ({ source, dir }) => ({ source, dir }),
  },
  {
    name: 'source',
    code: 'SOURCE_REQUIRED',
    message: '控えの取得元を指定してください。',
    options: ({ db, dir }) => ({ db, dir }),
  },
  {
    name: 'directory',
    code: 'LEDGER_DIR_REQUIRED',
    message: '権限の控えの書き出し先を指定してください。',
    options: ({ db, source }) => ({ db, source }),
  },
  {
    name: 'non-integer interval',
    code: 'LEDGER_INTERVAL_INVALID',
    message: '権限の控えの書き出し間隔が不正です。',
    options: ({ db, source, dir }) => ({ db, source, dir, intervalMs: 1.5 }),
  },
  {
    name: 'interval below one',
    code: 'LEDGER_INTERVAL_INVALID',
    message: '権限の控えの書き出し間隔が不正です。',
    options: ({ db, source, dir }) => ({ db, source, dir, intervalMs: 0 }),
  },
  {
    name: 'non-integer retry',
    code: 'LEDGER_RETRY_INVALID',
    message: '権限の控えの再試行間隔が不正です。',
    options: ({ db, source, dir }) => ({
      db, source, dir, intervalMs: 600_000, retryMs: 1.5,
    }),
  },
  {
    name: 'retry below one',
    code: 'LEDGER_RETRY_INVALID',
    message: '権限の控えの再試行間隔が不正です。',
    options: ({ db, source, dir }) => ({
      db, source, dir, intervalMs: 600_000, retryMs: 0,
    }),
  },
];

for (const item of validationCases) {
  test(`startAccessLedgerExports rejects a bad ${item.name} before creating anything`, async (t) => {
    const base = await temporary(t);
    const source = join(base, 'data');
    const dir = join(base, 'ledgers');
    const cwd = join(base, 'cwd');
    await mkdir(source, { mode: 0o700 });
    await mkdir(cwd, { mode: 0o700 });
    const logs = [];
    await withCwd(cwd, async () => {
      let handle = null;
      let caught = null;
      try {
        handle = startAccessLedgerExports({
          ...item.options({ db: emptyLedgerDb(), source, dir }),
          log: (line) => logs.push(line),
        });
      } catch (error) {
        caught = error;
      }
      if (handle) await handle.stop();
      assert.ok(caught instanceof BackupError, `expected ${item.code}`);
      assert.equal(caught.code, item.code);
      assert.equal(caught.message, item.message);
    });
    assert.deepEqual(logs, []);
    assert.deepEqual(await readdir(cwd), []);
    await assert.rejects(() => lstat(dir), (error) => error.code === 'ENOENT');
    await assert.rejects(() => lstat(join(cwd, 'undefined')), (error) => error.code === 'ENOENT');
  });
}
