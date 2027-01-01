import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import {
  chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import {
  pruneAutoAccessLedgers, startAccessLedgerExports, validateAccessLedgerDirectory,
} from '../local/access-ledger-export.mjs';
import {
  BackupError, canonicalJson, canonicalize, copyExpectedFiles, pathExists,
  RESTORE_PENDING_FILE, sha256Hex, writeRestorePendingMarker,
} from '../local/backup-common.mjs';
import { compareSnapshots, snapshotPersistence, withPersistence } from '../local/backup-snapshot.mjs';
import { createBackup } from '../local/backup.mjs';
import { caseClientsFor } from '../local/case-client.mjs';
import { companyEntry } from '../local/company-entry.mjs';
import { checkCompany, companyOptions } from '../local/company.mjs';
import { unseal } from '../local/company-vault.mjs';
import { applyFirstAdmin, planFirstAdmin } from '../local/first-admin.mjs';
import { applyMigration, backfillPolicyClauses } from '../local/runtime.mjs';
import { buildAccessLedger } from '../local/restore-access.mjs';
import { splitSqlStatements } from '../local/sql-statements.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const runnerScript = join(root, 'local/delivery-runner.mjs');
const startScript = join(root, 'local/start.mjs');
const DAY = 86_400_000;

let baseDir;
let baselineDir;
let runnerServer;
let runnerBase;
let runnerHandler;
let runnerRequests = [];

const companyConfig = {
  id: 'alpha',
  mode: 'locked',
  oidc: {
    provider: 'okta',
    issuer: 'https://idp.example.test/oidc',
    clientId: 'command-guards-client',
    clientSecret: randomBytes(32).toString('hex'),
  },
};

function cleanEnv(extra = {}) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? '',
    LANG: 'en_US.UTF-8',
    SURF_ENVIRONMENT: 'development',
    ...extra,
  };
}

async function temporary(t, prefix = 'surf-command-guards-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

async function copyBaseline(t) {
  const dir = await temporary(t, 'surf-command-case-');
  const data = join(dir, 'data');
  await cp(baselineDir, data, { recursive: true });
  return { dir, data };
}

async function sqlitePath(data) {
  const dir = join(data, 'd1', 'miniflare-D1DatabaseObject');
  const name = (await readdir(dir)).find((entry) => entry.endsWith('.sqlite') && entry !== 'metadata.sqlite');
  assert.ok(name, 'sqlite file exists');
  return join(dir, name);
}

async function rawDb(data, callback) {
  const db = new DatabaseSync(await sqlitePath(data), { timeout: 5000 });
  try {
    return callback(db);
  } finally {
    db.close();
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

async function expectBackupReject(action, expected) {
  await assert.rejects(action, (error) => {
    assert.ok(error instanceof BackupError, String(error));
    assert.equal(error.code, expected.code);
    if (expected.message !== undefined) assert.equal(error.message, expected.message);
    if (expected.details !== undefined) assert.deepEqual(error.details, expected.details);
    return true;
  });
}

function snapshotDb({ tables = [], columns = {}, rows = {} } = {}) {
  const statementFor = (value) => ({
    bind() { return this; },
    async all() { return value; },
    async first() { return (value.results ?? [])[0] ?? null; },
    async run() { return { meta: { changes: 1 } }; },
  });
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

function resetRunner(handler) {
  runnerRequests = [];
  runnerHandler = handler;
}

function successRunnerResponse(path) {
  return path === '/api/v1/local/login'
    ? { status: 200, headers: { 'set-cookie': 'surf_session_alpha=demo; Path=/' }, body: {} }
    : { status: 200, body: {} };
}

async function runRunner(args, env = {}) {
  const child = spawn(process.execPath, [runnerScript, ...args], {
    cwd: root,
    env: cleanEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  let timer;
  const guard = new Promise((resolveGuard) => {
    timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      resolveGuard({ code: null, signal: 'SIGKILL' });
    }, 5_000);
    timer.unref?.();
  });
  const { code, signal } = await Promise.race([
    new Promise((resolveExit) => {
      child.once('close', (codeValue, signalValue) => {
        resolveExit({ code: codeValue, signal: signalValue });
      });
    }),
    guard,
  ]);
  clearTimeout(timer);
  return { status: code, signal, stdout, stderr };
}

before(async () => {
  baseDir = await mkdtemp(join(tmpdir(), 'surf-command-baseline-'));
  baselineDir = join(baseDir, 'baseline');
  await mkdir(baselineDir, { recursive: true });
  await withPersistence(baselineDir, {}, async ({ db, r2 }) => {
    await checkCompany(db, r2, { id: companyConfig.id }, { initialize: true });
    await db.prepare(
      'CREATE TABLE IF NOT EXISTS local_migrations (version TEXT PRIMARY KEY NOT NULL)',
    ).run();
    const migrationsDir = join(root, 'migrations');
    for (const name of (await readdir(migrationsDir)).sort()) {
      if (!/^\d+_.+\.sql$/.test(name)) continue;
      const sql = await readFile(join(migrationsDir, name), 'utf8');
      await applyMigration(db, name, sql, name);
    }
    await db.prepare(
      "INSERT OR IGNORE INTO local_migrations(version) VALUES ('local-production-v1')",
    ).run();
  });

  runnerHandler = async (entry) => successRunnerResponse(entry.path);
  runnerServer = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const entry = { path: request.url, method: request.method, headers: request.headers, body };
    runnerRequests.push(entry);
    try {
      const result = await runnerHandler(entry);
      response.writeHead(result.status ?? 200, {
        'content-type': 'application/json', ...(result.headers ?? {}),
      });
      response.end(JSON.stringify(result.body ?? {}));
    } catch {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ code: 'TEST_ERROR' }));
    }
  });
  await new Promise((resolveListen, reject) => {
    runnerServer.once('error', reject);
    runnerServer.listen(0, '127.0.0.1', resolveListen);
  });
  runnerBase = `http://127.0.0.1:${runnerServer.address().port}`;
});

after(async () => {
  if (runnerServer) {
    runnerServer.closeAllConnections?.();
    await new Promise((resolveClose) => runnerServer.close(resolveClose));
  }
  if (baseDir) await rm(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// ---------------------------------------------------------------------------
// Automatic authority-ledger export

test('automatic ledger export stringifies the code of a BackupError', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const dir = join(base, 'ledgers');
  await mkdir(source, { mode: 0o700 });
  const logs = [];
  const fixed = Date.parse('2026-01-02T03:04:05.000Z');
  const handle = startAccessLedgerExports({
    db: emptyLedgerDb(),
    dir,
    source,
    company: null,
    intervalMs: 600_000,
    retryMs: 600_000,
    now: () => fixed,
    log: (line) => logs.push(line),
    openFile: async () => { throw new BackupError(42, 'probe'); },
  });
  try {
    await handle.firstAttempt;
  } finally {
    await handle.stop();
  }
  assert.equal(logs.length, 1);
  assert.deepEqual(JSON.parse(logs[0]), { ok: false, code: '42' });
  assert.deepEqual(await readdir(dir), []);
});

test('automatic ledger directory inspection ignores directories with automatic ledger names', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const dir = join(base, 'ledgers');
  await mkdir(source, { mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
  const nested = join(dir, 'auto-20260101T000000000Z.json');
  await mkdir(nested, { mode: 0o700 });
  assert.equal(
    await validateAccessLedgerDirectory({ source, dir, company: null }),
    resolve(dir),
  );
  assert.equal((await lstat(nested)).isDirectory(), true);
});

test('automatic ledger directory inspection ignores manual files from another company', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const dir = join(base, 'ledgers');
  await mkdir(source, { mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
  const manual = join(dir, 'manual.json');
  const text = JSON.stringify({ format: 'surf-restore-access', company: 'beta' });
  await writeFile(manual, text, { mode: 0o600 });
  assert.equal(
    await validateAccessLedgerDirectory({ source, dir, company: 'alpha' }),
    resolve(dir),
  );
  assert.equal(await readFile(manual, 'utf8'), text);
});

test('automatic ledger export leaves non-file entries during temporary cleanup', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const dir = join(base, 'ledgers');
  await mkdir(source, { mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
  const fixed = Date.parse('2026-01-02T03:04:05.000Z');
  const tempName = `.auto-20260102T030405000Z.json.tmp-${'a'.repeat(16)}`;
  const nested = join(dir, tempName);
  await mkdir(nested, { mode: 0o700 });
  const logs = [];
  const handle = startAccessLedgerExports({
    db: emptyLedgerDb(),
    dir,
    source,
    company: null,
    intervalMs: 600_000,
    retryMs: 600_000,
    now: () => fixed,
    log: (line) => logs.push(line),
  });
  try {
    await handle.firstAttempt;
  } finally {
    await handle.stop();
  }
  assert.deepEqual(logs, []);
  assert.equal((await lstat(nested)).isDirectory(), true);
  assert.deepEqual(
    (await readdir(dir)).sort(),
    ['auto-20260102T030405000Z.json', tempName].sort(),
  );
  assert.deepEqual(await readdir(source), []);
});

test('pruning automatic ledgers leaves symbolic links untouched', async (t) => {
  const base = await temporary(t);
  const dir = join(base, 'ledgers');
  await mkdir(dir, { mode: 0o700 });
  const target = join(base, 'target-ledger.json');
  const now = Date.parse('2026-05-01T00:00:00.000Z');
  const oldLedger = await buildAccessLedger(emptyLedgerDb(), {
    company: null, now: Date.parse('2026-02-01T00:00:00.000Z'),
  });
  await writeFile(target, `${JSON.stringify(oldLedger, null, 2)}\n`);
  for (let day = 1; day <= 12; day += 1) {
    const createdAt = Date.parse(`2026-03-${String(day).padStart(2, '0')}T00:00:00.000Z`);
    const ledger = await buildAccessLedger(emptyLedgerDb(), { company: null, now: createdAt });
    const name = `auto-${new Date(createdAt).toISOString().replace(/[-:.]/g, '')}.json`;
    await writeFile(join(dir, name), `${JSON.stringify(ledger, null, 2)}\n`);
  }
  const linkName = `auto-${new Date(Date.parse('2026-02-01T00:00:00.000Z')).toISOString().replace(/[-:.]/g, '')}.json`;
  const link = join(dir, linkName);
  await symlink(target, link);
  const result = await pruneAutoAccessLedgers({ dir, company: null, now });
  assert.deepEqual(result, { removed: [], failures: [] });
  assert.equal((await lstat(link)).isSymbolicLink(), true);
  assert.deepEqual(await readdir(dir), [...Array.from({ length: 12 }, (_, index) => (
    `auto-202603${String(index + 1).padStart(2, '0')}T000000000Z.json`
  )), linkName].sort());
});

test('automatic ledger export refuses an existing ledger at the same time', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const dir = join(base, 'ledgers');
  await mkdir(source, { mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
  const fixed = Date.parse('2026-01-02T03:04:05.000Z');
  const finalName = 'auto-20260102T030405000Z.json';
  const existing = join(dir, finalName);
  const sentinel = 'existing ledger\n';
  await writeFile(existing, sentinel, { mode: 0o600 });
  const logs = [];
  const handle = startAccessLedgerExports({
    db: emptyLedgerDb(),
    dir,
    source,
    company: null,
    intervalMs: 600_000,
    retryMs: 600_000,
    now: () => fixed,
    log: (line) => logs.push(line),
  });
  try {
    await handle.firstAttempt;
  } finally {
    await handle.stop();
  }
  assert.equal(logs.length, 1);
  assert.deepEqual(JSON.parse(logs[0]), { ok: false, code: 'LEDGER_EXISTS' });
  assert.equal(await readFile(existing, 'utf8'), sentinel);
  assert.deepEqual(await readdir(dir), [finalName]);
});

// ---------------------------------------------------------------------------
// Backup helpers and snapshot listing

test('canonicalization keeps arrays as arrays', () => {
  assert.deepEqual(canonicalize({ b: [{ y: 1, x: 2 }], a: [1] }), {
    a: [1], b: [{ x: 2, y: 1 }],
  });
  assert.equal(canonicalJson([1, { b: 2, a: 1 }]), '[1,{"a":1,"b":2}]');
});

test('canonicalization sorts object keys recursively', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 1, c: 2 } }), '{"a":{"c":2,"d":1},"b":1}');
  assert.deepEqual(Object.keys(canonicalize({ z: 1, a: 2 })), ['a', 'z']);
});

test('copyExpectedFiles adopts an existing verified file without rewriting it', async (t) => {
  const base = await temporary(t);
  const sourceRoot = join(base, 'source');
  const targetRoot = join(base, 'target');
  await mkdir(sourceRoot);
  await mkdir(targetRoot);
  const content = 'abc';
  const bytes = Buffer.from(content);
  await writeFile(join(sourceRoot, 'a.txt'), bytes);
  await writeFile(join(targetRoot, 'a.txt'), bytes);
  const state = {};
  const stateFile = join(base, 'state.json');
  const files = [{ path: 'a.txt', size: bytes.length, sha256: sha256Hex(bytes) }];
  const result = await copyExpectedFiles({
    sourceRoot, targetRoot, files, state, stateFile, label: 'probe',
  });
  assert.equal(result.ok, true);
  assert.equal(result.copied, 0);
  assert.equal(result.skipped, 1);
  assert.equal(await readFile(join(targetRoot, 'a.txt'), 'utf8'), content);
  assert.deepEqual(state.files['a.txt'], {
    size: bytes.length, sha256: sha256Hex(bytes), committed: true,
  });
});

test('snapshot listing stops at the first page that is not truncated', async () => {
  let listCalls = 0;
  const cursors = [];
  const getKeys = [];
  const r2 = {
    async list(options) {
      listCalls += 1;
      cursors.push(options.cursor);
      if (listCalls === 1) {
        return {
          objects: [{ key: 'a.bin', size: 1 }],
          truncated: false,
          cursor: 'stale-cursor',
        };
      }
      return {
        objects: [{ key: 'b.bin', size: 1 }],
        truncated: false,
      };
    },
    async get(key) {
      getKeys.push(key);
      return { async arrayBuffer() { return new Uint8Array([1]); } };
    },
  };
  const db = snapshotDb({
    tables: ['attachments'],
    columns: { attachments: [{ name: 'id', pk: 1 }] },
    rows: { attachments: [], tickets: [] },
  });
  const result = await snapshotPersistence(db, r2);
  assert.equal(listCalls, 1);
  assert.deepEqual(cursors, [undefined]);
  assert.deepEqual(getKeys, ['a.bin']);
  assert.deepEqual(result.attachments.extra_objects.map((object) => object.key), ['a.bin']);
});

test('snapshot comparison treats records without an attachment presence flag as equal', () => {
  const baseSnapshot = {
    database: { quick_check: { ok: true }, tables: {}, table_digests: {}, migrations: [] },
    attachments: {
      present: false, ok: true, rows: [], missing_objects: [], mismatched_objects: [],
      orphan_targets: [], extra_objects: [], approved_sha256_digest: null,
    },
    acl: { digest: 'acl', users: [], memberships: [], groups: [], ticket_access: [] },
    search: { digest: 'search', terms: [] },
    history: {
      digest: 'history',
      tickets: { count: 0, number_range: null },
      approvals: { count: 0, rows_sha256: null },
    },
  };
  const expected = structuredClone(baseSnapshot);
  expected.attachments.rows = [{ id: 'ledger-only-row' }];
  const actual = structuredClone(baseSnapshot);
  const comparison = compareSnapshots(expected, actual);
  assert.equal(comparison.status, 'verified', JSON.stringify(comparison.checks));
  const inventory = comparison.checks.find((check) => check.id === 'attachments.inventory');
  assert.equal(inventory.status, 'pass');
});

test('createBackup refuses a source with a pending restore marker without creating a destination', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const destination = join(base, 'backup');
  await mkdir(source, { mode: 0o700 });
  await withPersistence(source, {}, async ({ db }) => {
    await db.prepare('CREATE TABLE probe (id INTEGER)').run();
  });
  const marker = await writeRestorePendingMarker(source, {
    backup_id: 'backup-1',
    backup_created_at: '2026-01-01T00:00:00.000Z',
    manifest_sha256: 'a'.repeat(64),
  });
  await expectBackupReject(
    () => createBackup({ source, destination, label: 'probe' }),
    {
      code: 'SOURCE_PENDING',
      message: '保留中のデータからはバックアップも権限の控えも作れません。',
    },
  );
  assert.equal(await pathExists(destination), false);
  assert.deepEqual(JSON.parse(await readFile(join(source, RESTORE_PENDING_FILE), 'utf8')), marker);
});

// ---------------------------------------------------------------------------
// Operator command validation helpers

test('case client configuration rejects a purpose inherited from the prototype', () => {
  const grant = Object.assign(Object.create({ purpose: 'monitoring' }), {
    company: 'alpha',
    client: 'desk',
    source: 'monitor',
    enabled: true,
    mode: 'machine',
    coverage: 'group',
    groups: ['helpdesk'],
    scopes: ['incident.read'],
    expiresAt: Date.now() + 3_600_000,
  });
  assert.throws(() => caseClientsFor('alpha', [{
    grant, perMinute: 5, keys: [],
  }]), (error) => {
    assert.match(
      error.message,
      /^SURF_CASE_CLIENTS のクライアント「desk」に目的（purpose）がありません。/,
    );
    return true;
  });
});

test('company entry rejects duplicate company ids with distinct ports', () => {
  assert.throws(
    () => companyEntry([
      { id: 'alpha', port: 3001 },
      { id: 'alpha', port: 3002 },
    ]),
    (error) => {
      assert.equal(error.message, 'Invalid or duplicate company or port');
      return true;
    },
  );
});

test('unseal rejects archives shorter than the header and authentication tag', async (t) => {
  const base = await temporary(t);
  const input = join(base, 'short.enc');
  const bytes = Buffer.alloc(28, 0x5a);
  await writeFile(input, bytes);
  await assert.rejects(
    () => unseal({ company: 'alpha', kind: 'audit', key: 'a'.repeat(64), input }),
    (error) => {
      assert.equal(error.message, 'Invalid archive size');
      return true;
    },
  );
  assert.deepEqual(await readFile(input), bytes);
});

const oktaBase = {
  baseUrl: 'https://okta.example.test',
  apiToken: 'a'.repeat(32),
  contractorGroupId: 'contractors',
  loginDomain: 'login.example.test',
};

const oktaBaseUrlCases = [
  {
    name: 'non-string value',
    baseUrl: new String('https://okta.example.test'),
    expected: 'invalid',
  },
  {
    name: 'trailing whitespace',
    baseUrl: 'https://okta.example.test ',
    expected: 'invalid',
  },
  {
    name: 'username component',
    baseUrl: 'https://user@okta.example.test',
    expected: 'invalid',
  },
  {
    name: 'remote http host',
    baseUrl: 'http://example.test:8080',
    expected: 'invalid',
  },
  {
    name: 'non-http protocol',
    baseUrl: 'ftp://127.0.0.1:8080',
    expected: 'invalid',
  },
  {
    name: 'loopback http host',
    baseUrl: 'http://127.0.0.1:8080',
    expected: 'valid',
    normalized: 'http://127.0.0.1:8080',
  },
  {
    name: 'localhost http host',
    baseUrl: 'http://localhost:8080',
    expected: 'valid',
    normalized: 'http://localhost:8080',
  },
];

for (const item of oktaBaseUrlCases) {
  test(`Okta provisioning validates a base URL with ${item.name}`, () => {
    const options = {
      id: 'alpha',
      oktaProvisioning: { ...oktaBase, baseUrl: item.baseUrl },
    };
    if (item.expected === 'invalid') {
      assert.throws(() => companyOptions(options), (error) => {
        assert.equal(error.message, 'Invalid SURF Okta provisioning settings');
        return true;
      });
    } else {
      const normalized = companyOptions(options);
      assert.equal(normalized.oktaProvisioning.baseUrl, item.normalized);
    }
  });
}

test('OIDC issuer rejects a URL with a username and no password', () => {
  assert.throws(() => companyOptions({
    id: 'alpha',
    oidc: {
      provider: 'okta',
      issuer: 'https://user@idp.example.test',
      clientId: 'client',
    },
  }), (error) => {
    assert.equal(error.message, 'Invalid SURF OIDC settings');
    return true;
  });
});

// ---------------------------------------------------------------------------
// Delivery runner

test('delivery runner omits summaries when responses lack an operation id', async (t) => {
  const dir = await temporary(t);
  const keyFile = join(dir, 'scheduler.key');
  await writeFile(keyFile, 'runner-key', { mode: 0o600 });
  await chmod(keyFile, 0o600);
  const rows = [
    {
      name: 'session',
      env: {},
      paths: {
        schedules: '/api/v1/schedules/scan',
        absences: '/api/v1/absences/scan',
        retention: '/api/v1/retention/scan',
      },
    },
    {
      name: 'scheduled key',
      env: { SURF_SCHEDULER_KEY_FILE: keyFile },
      paths: {
        schedules: '/api/v1/scheduled/schedules',
        absences: '/api/v1/scheduled/absences',
        retention: '/api/v1/scheduled/retention',
      },
    },
  ];
  for (const row of rows) {
    resetRunner((entry) => {
      if (entry.path === row.paths.schedules) {
        return {
          status: 200,
          body: { runs: [{ outcome: 'created' }, { outcome: 'skipped' }] },
        };
      }
      if (entry.path === row.paths.absences) {
        return {
          status: 200,
          body: { absences: [
            { started: true, moved: 2 },
            { ended: true, returned: 1 },
          ] },
        };
      }
      if (entry.path === row.paths.retention) {
        return {
          status: 200,
          body: { counts: { audit: null, ticket: { counted: 2, deleted: 1 } } },
        };
      }
      return successRunnerResponse(entry.path);
    });
    const result = await runRunner(['--url', runnerBase, '--once'], row.env);
    assert.equal(result.status, 0, `${row.name}: ${result.stderr}`);
    const summaries = result.stdout.trim().split('\n').filter(Boolean)
      .map((line) => JSON.parse(line));
    for (const summary of summaries) {
      assert.equal(Object.hasOwn(summary, 'schedules'), false, `${row.name}: schedules`);
      assert.equal(Object.hasOwn(summary, 'absences'), false, `${row.name}: absences`);
      assert.equal(Object.hasOwn(summary, 'retention'), false, `${row.name}: retention`);
    }
    for (const path of Object.values(row.paths)) {
      assert.ok(runnerRequests.some((entry) => entry.path === path), `${row.name}: ${path}`);
    }
  }
});

test('delivery runner prints usage for --help before validating the URL', async () => {
  resetRunner((entry) => successRunnerResponse(entry.path));
  const result = await runRunner(['--help', '--url', 'bad']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /SURF delivery runner/);
  assert.match(result.stdout, /--once/);
  assert.equal(runnerRequests.length, 0);
});

test('delivery runner exits after one cycle with --once', async (t) => {
  let slaCount = 0;
  let signalSecond;
  const second = new Promise((resolveSecond) => { signalSecond = resolveSecond; });
  resetRunner((entry) => {
    if (entry.path === '/api/v1/sla/alerts/scan') {
      slaCount += 1;
      if (slaCount === 2) signalSecond();
    }
    return successRunnerResponse(entry.path);
  });
  const child = spawn(
    process.execPath,
    [runnerScript, '--url', runnerBase, '--once', '--interval', '1000'],
    { cwd: root, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exited = new Promise((resolveExit) => {
    child.once('close', (code, signal) => resolveExit({ code, signal }));
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  let timer;
  const timeout = new Promise((resolveTimeout) => {
    timer = setTimeout(() => resolveTimeout({ kind: 'timeout' }), 15_000);
    timer.unref?.();
  });
  const outcome = await Promise.race([
    exited.then((value) => ({ kind: 'exit', ...value })),
    second.then(() => ({ kind: 'second' })),
    timeout,
  ]);
  clearTimeout(timer);
  if (outcome.kind !== 'exit' && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await exited;
  }
  assert.equal(outcome.kind, 'exit', `${outcome.kind}: ${stderr}`);
  assert.equal(outcome.code, 0, stderr);
  assert.equal(slaCount, 1);
  assert.ok(stdout.length > 0);
});

// ---------------------------------------------------------------------------
// First administrator command guards

test('first admin apply does not replay a recorded operation for a non-admin target', async (t) => {
  const { data } = await copyBaseline(t);
  const now = new Date().toISOString();
  await rawDb(data, (db) => {
    db.prepare(`INSERT INTO users
      (id,issuer,subject,name,role,department,active,email,job_title,manager_id,
       language,version,updated_at)
      VALUES (?,?,?,?,?,NULL,?,?,NULL,NULL,'ja',1,?)`).run(
      'replay-target', companyConfig.oidc.issuer, 'replay-sub', '対象 利用者',
      'agent', 1, 'replay@example.test', now,
    );
  });
  const args = {
    company: companyConfig,
    data,
    subject: 'replay-sub',
    name: '対象 利用者',
    email: 'replay@example.test',
    executor: '実行 太郎',
    approver: '承認 花子',
    reason: '最初の管理者を登録する理由',
  };
  const plan = await planFirstAdmin(args);
  assert.equal(plan.mode, 'promote');
  await rawDb(data, (db) => {
    db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(
      'event-forged', 'replay-target', 'op-forged', 'user.first_admin', 'replay-target',
      'hash', JSON.stringify({ mode: 'promote' }), plan.plan_sha256,
      '2026-01-01T00:00:00.000Z',
    );
  });
  const result = await applyFirstAdmin({ ...args, confirm: plan.plan_sha256 });
  assert.equal(result.replay, false);
  assert.equal(result.mode, 'promote');
  assert.notEqual(result.event_id, 'event-forged');
  const state = await rawDb(data, (db) => ({
    user: db.prepare('SELECT role,active,version FROM users WHERE id=?').get('replay-target'),
    events: db.prepare(
      "SELECT event_id FROM operations WHERE action='user.first_admin' ORDER BY event_id",
    ).all().map((row) => row.event_id),
  }));
  assert.equal(state.user.role, 'admin');
  assert.equal(state.user.active, 1);
  assert.equal(state.user.version, 2);
  assert.deepEqual(state.events, ['event-forged', result.event_id].sort());
});

test('first admin replay returns before invoking the beforeWrite hook', async (t) => {
  const { data } = await copyBaseline(t);
  const args = {
    company: companyConfig,
    data,
    subject: 'first-admin-sub',
    name: '新規 管理者',
    email: 'first-admin@example.test',
    executor: '実行 太郎',
    approver: '承認 花子',
    reason: '最初の管理者を登録する理由',
  };
  const plan = await planFirstAdmin(args);
  const first = await applyFirstAdmin({ ...args, confirm: plan.plan_sha256 });
  const snapshot = async () => await rawDb(data, (db) => ({
    users: db.prepare(
      'SELECT id,role,active,version,updated_at FROM users ORDER BY id',
    ).all(),
    events: db.prepare('SELECT event_id FROM operations ORDER BY event_id').all(),
    notes: db.prepare('SELECT event_id,note FROM operation_notes ORDER BY event_id').all(),
  }));
  const beforeReplay = await snapshot();
  let hookCalls = 0;
  const replay = await applyFirstAdmin({
    ...args,
    confirm: plan.plan_sha256,
    hooks: {
      beforeWrite: async () => { hookCalls += 1; },
    },
  });
  assert.equal(replay.replay, true);
  assert.equal(replay.event_id, first.event_id);
  assert.equal(hookCalls, 0);
  assert.deepEqual(await snapshot(), beforeReplay);
});

// ---------------------------------------------------------------------------
// Runtime and SQL statement helpers

test('policy clause backfill stops after a partial batch', async () => {
  let calls = 0;
  const db = {
    prepare(sql) {
      assert.match(sql, /SELECT v\.id/);
      return {
        bind(after) {
          assert.equal(after, '');
          return {
            async all() {
              calls += 1;
              if (calls > 1) throw new Error('repeated query');
              return { results: [] };
            },
          };
        },
      };
    },
  };
  assert.equal(await backfillPolicyClauses(db), undefined);
  assert.equal(calls, 1);
});

test('SQL splitting reports an unterminated quoted value at its opening line', () => {
  assert.throws(
    () => splitSqlStatements("SELECT 'a\nb''c;", 'input.sql'),
    (error) => {
      assert.equal(error.message, "input.sql:1: unterminated ' quoted value");
      return true;
    },
  );
});

test('SQL splitting does not treat TEMP TRIGGER without CREATE as a trigger', () => {
  const sql = 'TEMP TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END; SELECT 2;';
  assert.deepEqual(splitSqlStatements(sql, 'input.sql'), [
    'TEMP TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1',
    'END',
    'SELECT 2',
  ]);
});

test('start rejects a configured scheduler without a key file', async (t) => {
  const dir = await temporary(t);
  const persist = join(dir, 'data');
  const result = spawnSync(process.execPath, [startScript], {
    cwd: root,
    env: cleanEnv({
      SURF_COMPANY_ID: 'alpha',
      SURF_COMPANY_MODE: 'locked',
      SURF_PORT: '0',
      SURF_PERSIST: persist,
      SURF_SCHEDULER: JSON.stringify({
        keys: [{ digest: 'a'.repeat(64), expiresAt: Date.now() + DAY }],
      }),
    }),
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(
    result.stderr,
    /SURF_SCHEDULER を使うには SURF_SCHEDULER_KEY_FILE で鍵ファイルを指定してください。/,
  );
  assert.equal(await pathExists(persist), false);
  assert.deepEqual(await readdir(dir), []);
});
