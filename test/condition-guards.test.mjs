import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import {
  cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { build } from 'esbuild';
import { BACKUP_FORMAT, BackupError } from '../local/backup-common.mjs';
import { AUTO_LEDGER_PATTERN, pruneAutoAccessLedgers } from '../local/access-ledger-export.mjs';
import { withPersistence } from '../local/backup-snapshot.mjs';
import { companyFromEnv } from '../local/company-env.mjs';
import { runPrune } from '../local/prune-common.mjs';
import {
  assertLedgerLocation, buildAccessLedger, exportAccessLedger,
} from '../local/restore-access.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

if (typeof crypto.subtle.timingSafeEqual !== 'function') {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', {
    value(left, right) {
      const a = new Uint8Array(left);
      const b = new Uint8Array(right);
      if (a.length !== b.length) return false;
      let difference = 0;
      for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
      return difference === 0;
    },
  });
}

const modules = await (async () => {
  const entry = [
    'export * as assistMonitor from "./src/assist-monitor.ts";',
    'export * as attachments from "./src/attachments.ts";',
    'export * as credentialAuth from "./src/credential-auth.ts";',
    'export * as draflow from "./src/draflow.ts";',
  ].join('\n');
  const result = await build({
    stdin: { contents: entry, resolveDir: root, sourcefile: 'condition-guard-modules.ts', loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'es2023',
    write: false,
  });
  const url = 'data:text/javascript;base64,'
    + Buffer.from(result.outputFiles[0].text).toString('base64');
  return import(url);
})();

const MISSING = { status: 404, code: 'NOT_FOUND', message: '対象を表示できません。' };
const FORBIDDEN = { status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。' };
const INVALID_TOKEN = { status: 403, code: 'DOWNLOAD_TOKEN_INVALID', message: 'ダウンロードリンクが無効です。' };
const VALID_TARGET = 'c0000000-0000-4000-8000-000000000001';
const VALID_ATTACHMENT = 'a0000000-0000-4000-8000-000000000001';
const malformedIds = [
  ['plain word', 'not-a-uuid'],
  ['empty value', ''],
  ['uppercase hex', 'C0000000-0000-4000-8000-000000000001'],
  ['short final group', 'c0000000-0000-4000-8000-00000000001'],
  ['extra final digit', 'c0000000-0000-4000-8000-0000000000010'],
  ['surrounding space', ' c0000000-0000-4000-8000-000000000001'],
];

async function temporary(t, prefix = 'surf-condition-guards-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

async function expectHttpError(action, expected, label = '') {
  let caught;
  try {
    await action();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught, `${label}: expected refusal ${expected.status} ${expected.code}`);
  assert.equal(caught.status, expected.status, `${label}: status (${caught.message})`);
  assert.equal(caught.code, expected.code, `${label}: code`);
  if (expected.message !== undefined) assert.equal(caught.message, expected.message, `${label}: message`);
  return caught;
}

async function expectBackupError(action, code, message, label = '') {
  let caught;
  try {
    await action();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof BackupError, `${label}: expected BackupError ${code}`);
  assert.equal(caught.code, code, `${label}: code`);
  if (message !== undefined) assert.equal(caught.message, message, `${label}: message`);
  return caught;
}

function createFakeDb({ first = null, all = null, batch = null } = {}) {
  const state = { prepareCalls: 0, batchCalls: 0 };
  const resolveFirst = (sql, args) => (typeof first === 'function' ? first(sql, args) : first);
  const resolveAll = (sql, args) => (
    typeof all === 'function' ? all(sql, args) : { results: all ?? [] }
  );
  const db = {
    get prepareCalls() { return state.prepareCalls; },
    get batchCalls() { return state.batchCalls; },
    prepare(sql) {
      state.prepareCalls += 1;
      const prepared = {
        sql,
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          return resolveFirst(sql, this.args);
        },
        async all() {
          return resolveAll(sql, this.args);
        },
        async run() {
          return { meta: { changes: 0 } };
        },
      };
      return prepared;
    },
    async batch(statements) {
      state.batchCalls += 1;
      if (batch) return batch(statements);
      return statements.map(() => ({ results: [] }));
    },
  };
  return { db, state };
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
        async first() { return null; },
        async all() { return { results: [] }; },
        async run() { return { meta: { changes: 1 } }; },
      };
    },
    async batch(statements) {
      return statements.map(() => ({ results: [] }));
    },
  };
}

// ---------------------------------------------------------------------------
// Monitoring report and Draflow read
// ---------------------------------------------------------------------------

test('monitor report refuses when the review overview row is missing', async () => {
  assert.equal(typeof modules.assistMonitor.monitorReport, 'function');
  const { db, state } = createFakeDb({
    batch(statements) {
      assert.equal(statements.length, 8);
      const results = statements.map(() => ({ results: [] }));
      results[0] = {
        results: [{
          version: 1, needsApproval: 0, mode: 'normal', minimum: 1, percent: 1, reserved: 0,
        }],
      };
      results[7] = { results: [] };
      return results;
    },
  });
  const url = new URL('http://127.0.0.1/api/v1/reports/monitor');
  const ctx = {
    db,
    actor: { id: 'admin-1', role: 'admin' },
    request: new Request(url),
    correlation: 'correlation-1',
    session: 'session-1',
  };
  await expectHttpError(
    () => modules.assistMonitor.monitorReport(ctx, url, false),
    MISSING,
    'overview row absent',
  );
  assert.equal(state.batchCalls, 1);
});

test('draflow read refuses when the administrator row disappears after entry checks', async () => {
  assert.equal(typeof modules.draflow.draflowRoute, 'function');
  const { db } = createFakeDb();
  const url = 'http://127.0.0.1/api/v1/automation/draflow';
  const ctx = {
    db,
    actor: { id: 'admin-1', role: 'admin', authz_version: 1 },
    company: { id: 'alpha', intake: true, approvers: [] },
    request: new Request(url, { method: 'GET' }),
    correlation: 'correlation-1',
    session: 'session-1',
  };
  await expectHttpError(
    () => modules.draflow.draflowRoute(ctx, ['automation', 'draflow']),
    FORBIDDEN,
    'final admin row absent',
  );
});

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

function attachmentContext(db) {
  return {
    db,
    actor: { id: 'agent', role: 'agent' },
    company: { approvers: [] },
    session: 'session-token',
    request: new Request('http://127.0.0.1/api/v1/tickets/x/attachments', { method: 'POST' }),
    correlation: 'correlation-1',
  };
}

test('attachment target lookup rejects malformed identifiers before querying the database', async () => {
  assert.equal(typeof modules.attachments.attachmentList, 'function');
  for (const [name, id] of malformedIds) {
    const { db, state } = createFakeDb();
    const ctx = attachmentContext(db);
    await expectHttpError(
      () => modules.attachments.attachmentList(ctx, 'ticket', id),
      MISSING,
      name,
    );
    assert.equal(state.prepareCalls, 0, name);
  }
  const { db, state } = createFakeDb();
  const ctx = attachmentContext(db);
  await expectHttpError(
    () => modules.attachments.attachmentList(ctx, 'ticket', VALID_TARGET),
    MISSING,
    'well-formed identifier still queries',
  );
  assert.equal(state.prepareCalls, 1);
});

test('attachment inspect rejects malformed attachment identifiers before querying the database', async () => {
  assert.equal(typeof modules.attachments.attachmentInspect, 'function');
  for (const [name, id] of malformedIds) {
    const { db, state } = createFakeDb();
    const ctx = attachmentContext(db);
    const env = {
      ATTACHMENTS: { async get() { throw new Error('storage should not be read'); } },
      ATTACHMENT_SIGNING_KEY: '',
    };
    await expectHttpError(
      () => modules.attachments.attachmentInspect(ctx, env, 'ticket', VALID_TARGET, id),
      MISSING,
      name,
    );
    assert.equal(state.prepareCalls, 0, name);
  }
});

test('attachment sign rejects malformed attachment identifiers before querying the database', async () => {
  assert.equal(typeof modules.attachments.attachmentSign, 'function');
  for (const [name, id] of malformedIds) {
    const { db, state } = createFakeDb();
    const ctx = attachmentContext(db);
    const env = {
      ATTACHMENTS: { async get() { throw new Error('storage should not be read'); } },
      ATTACHMENT_SIGNING_KEY: '',
    };
    await expectHttpError(
      () => modules.attachments.attachmentSign(ctx, env, 'ticket', VALID_TARGET, id),
      MISSING,
      name,
    );
    assert.equal(state.prepareCalls, 0, name);
  }
});

test('download token rejects empty segments before reading an unusable signing key', async () => {
  assert.equal(typeof modules.attachments.attachmentDownload, 'function');
  const rows = [
    ['empty payload segment', '.c2lnbmF0dXJl'],
    ['empty signature segment', 'cGF5bG9hZA.'],
  ];
  for (const [name, token] of rows) {
    let keyReads = 0;
    const env = {
      ATTACHMENTS: {
        async get() {
          throw new Error('storage should not be read');
        },
      },
      get ATTACHMENT_SIGNING_KEY() {
        keyReads += 1;
        return 'short';
      },
    };
    const url = new URL(
      `http://127.0.0.1/api/v1/tickets/${VALID_TARGET}/attachments/${VALID_ATTACHMENT}/download`,
    );
    url.searchParams.set('token', token);
    const ctx = {
      actor: { id: 'agent' },
      session: 'session-token',
      request: new Request(url),
    };
    await expectHttpError(
      () => modules.attachments.attachmentDownload(
        ctx, env, 'ticket', VALID_TARGET, VALID_ATTACHMENT, url,
      ),
      INVALID_TOKEN,
      name,
    );
    assert.equal(keyReads, 0, name);
  }
});

// ---------------------------------------------------------------------------
// Credential authentication
// ---------------------------------------------------------------------------

test('credential authentication rejects an absent or invalid bearer token before hashing', async () => {
  assert.equal(typeof modules.credentialAuth.authenticateCredential, 'function');
  const company = { id: 'alpha' };
  const emptyTokenDigest = createHash('sha256').update(`${company.id}:`).digest('hex');
  const wrongTokenDigest = createHash('sha256').update(`${company.id}:wrong`).digest('hex');
  const settings = {
    keys: [
      { digest: emptyTokenDigest, expiresAt: Date.now() + 600_000 },
      { digest: wrongTokenDigest, expiresAt: Date.now() + 600_000 },
    ],
    tokenPattern: /^good$/,
    action: 'reports.credential',
    invalidCode: 'CREDENTIAL_INVALID',
    limitCode: 'CREDENTIAL_LIMIT',
    invalidMessage: 'Invalid credential',
    limitMessage: 'Too many invalid credentials',
  };
  const rows = [
    ['missing authorization header', undefined],
    ['non-bearer authorization scheme', 'Basic abc'],
    ['bearer without token text', 'Bearer'],
    ['token outside allowed pattern', 'Bearer wrong'],
  ];
  for (const [name, authorization] of rows) {
    const headers = { 'x-surf-runner-company': company.id };
    if (authorization !== undefined) headers.authorization = authorization;
    const request = new Request('http://127.0.0.1/api/v1/reports/metrics', { headers });
    const { db } = createFakeDb({
      first: () => ({ reason_code: settings.invalidCode }),
    });
    const result = await modules.credentialAuth.authenticateCredential(
      db, company, request, 'correlation-1', settings,
    );
    assert.equal(result.ok, false, name);
    assert.ok(result.response instanceof Response, name);
    assert.equal(result.response.status, 401, name);
    const body = await result.response.json();
    assert.equal(body.code, settings.invalidCode, name);
    assert.equal(body.message, settings.invalidMessage, name);
  }
});

// ---------------------------------------------------------------------------
// Local environment and configuration checks
// ---------------------------------------------------------------------------

test('assist configuration reports a weak OpenCode Go key outside development', async (t) => {
  const dir = await temporary(t);
  await mkdir(join(dir, 'local'));
  await mkdir(join(dir, 'src'));
  await cp(join(root, 'local/assist-config.mjs'), join(dir, 'local/assist-config.mjs'));
  await cp(join(root, 'src/secrets.ts'), join(dir, 'src/secrets.ts'));
  const { assistConfig } = await import(
    pathToFileURL(join(dir, 'local/assist-config.mjs')).href
  );
  const names = ['SURF_ENVIRONMENT', 'OPENAI_API_KEY', 'OPENCODE_GO_API_KEY'];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    process.env.SURF_ENVIRONMENT = 'production';
    delete process.env.OPENAI_API_KEY;
    process.env.OPENCODE_GO_API_KEY = 'short-key';
    assert.throws(() => assistConfig(), (error) => {
      assert.equal(error.name, 'WeakSecretError');
      assert.deepEqual(error.names, ['OPENCODE_GO_API_KEY']);
      assert.match(error.message, /OPENCODE_GO_API_KEY/);
      assert.doesNotMatch(error.message, /OPENAI_API_KEY/);
      return true;
    });
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
});

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

const companyEnvCases = [
  {
    envName: 'SURF_SCIM',
    extraEnv: {},
    value: {
      provider: 'entra',
      keys: [{ digest: DIGEST_A, expiresAt: 1000 }],
      linkOidc: false,
    },
    expected(company) {
      assert.equal(company.scim.provider, 'entra');
      assert.equal(company.scim.linkOidc, false);
      assert.equal(company.scim.keys.length, 1);
      assert.equal(company.scim.keys[0].digest, DIGEST_A);
    },
    invalidValue: { keys: [] },
    invalidMessage: 'Invalid SURF SCIM settings',
  },
  {
    envName: 'SURF_NOTICE_TEMPLATES',
    extraEnv: { SURF_COMPANY_MODE: 'demo', SURF_INTAKE: '1', SURF_CHANNEL_DEMO: '1' },
    value: {
      'ticket.created': { subject: 'Ticket {number}', body: 'Please check {link}' },
    },
    expected(company) {
      assert.equal(company.noticeTemplates['ticket.created'].subject, 'Ticket {number}');
      assert.equal(company.noticeTemplates['ticket.created'].body, 'Please check {link}');
    },
    invalidValue: { 'ticket.created': { subject: 'Ticket', body: 'Missing placeholder' } },
    invalidMessage: 'Invalid SURF notification template',
  },
  {
    envName: 'SURF_INTAKE_CONTACTS',
    extraEnv: { SURF_INTAKE: '1' },
    value: {
      '法務': { email: 'legal@example.test', owner: 'owner01' },
    },
    expected(company) {
      assert.equal(company.contacts['法務'].email, 'legal@example.test');
      assert.equal(company.contacts['法務'].owner, 'owner01');
    },
    invalidValue: {
      '法務': { email: 'legal@invalid.example', owner: 'owner01' },
    },
    invalidMessage: 'Invalid SURF intake contacts',
  },
  {
    envName: 'SURF_INTAKE_TREE',
    extraEnv: { SURF_INTAKE: '1' },
    value: { 'Top': { 'Branch': ['Leaf'] } },
    expected(company) {
      assert.deepEqual(company.classificationTree, { 'Top': { 'Branch': ['Leaf'] } });
      assert.equal(typeof company.classificationVersion, 'string');
      assert.match(company.classificationVersion, /^1-[a-f0-9]{64}$/);
    },
    invalidValue: [],
    invalidMessage: 'Invalid SURF intake classification tree',
  },
  {
    envName: 'SURF_INTAKE_PRIORITIES',
    extraEnv: { SURF_INTAKE: '1' },
    value: [
      [4, 4, 4, 4],
      [3, 3, 3, 3],
      [2, 2, 2, 2],
      [1, 1, 1, 1],
    ],
    expected(company) {
      assert.deepEqual(company.priorities, [
        [4, 4, 4, 4],
        [3, 3, 3, 3],
        [2, 2, 2, 2],
        [1, 1, 1, 1],
      ]);
    },
    invalidValue: [[1, 2, 3, 4]],
    invalidMessage: 'Invalid SURF intake priorities',
  },
  {
    envName: 'SURF_CATALOG_PROXIES',
    extraEnv: {},
    value: { alpha: ['bravo01'] },
    expected(company) {
      assert.deepEqual(company.catalogProxies, { alpha: ['bravo01'] });
    },
    invalidValue: { alpha: ['alpha'] },
    invalidMessage: 'Invalid SURF catalog proxies',
  },
  {
    envName: 'SURF_INTAKE_PROXIES',
    extraEnv: { SURF_INTAKE: '1' },
    value: { alpha: ['bravo01'] },
    expected(company) {
      assert.deepEqual(company.proxies, { alpha: ['bravo01'] });
    },
    invalidValue: { alpha: ['alpha'] },
    invalidMessage: 'Invalid SURF intake settings',
  },
  {
    envName: 'SURF_ENTRA_LINKS',
    extraEnv: {},
    value: { dept01: 'alpha' },
    expected(company) {
      assert.deepEqual(company.entraLinks, { dept01: 'alpha' });
    },
    invalidValue: { Bad: 'alpha' },
    invalidMessage: 'Invalid SURF Entra ID mapping',
  },
  {
    envName: 'SURF_REPORT_CLIENT',
    extraEnv: {},
    value: {
      company: 'alpha',
      perMinute: 5,
      digest: DIGEST_A,
      expiresAt: 1000,
    },
    expected(company) {
      assert.equal(company.clients.length, 1);
      assert.equal(company.clients[0].id, 'default');
      assert.equal(company.clients[0].perMinute, 5);
      assert.equal(company.clients[0].keys[0].digest, DIGEST_A);
    },
    invalidValue: {
      company: 'alpha',
      perMinute: 5,
      digest: 'bad',
      expiresAt: 1000,
    },
    invalidMessage: 'Invalid SURF report client',
  },
  {
    envName: 'SURF_REPORT_CLIENTS',
    extraEnv: {},
    value: [{
      company: 'alpha',
      id: 'metrics',
      perMinute: 5,
      digest: DIGEST_B,
      expiresAt: 1000,
    }],
    expected(company) {
      assert.equal(company.clients.length, 1);
      assert.equal(company.clients[0].id, 'metrics');
      assert.equal(company.clients[0].keys[0].digest, DIGEST_B);
    },
    invalidValue: [{
      company: 'alpha',
      id: 'metrics',
      perMinute: 5,
      digest: 'bad',
      expiresAt: 1000,
    }],
    invalidMessage: 'Invalid SURF report client',
  },
];

for (const item of companyEnvCases) {
  test(`${item.envName} is parsed, normalized, and validated when present`, () => {
    const baseEnv = { SURF_COMPANY_ID: 'alpha', ...item.extraEnv };
    const parsed = companyFromEnv({
      ...baseEnv,
      [item.envName]: JSON.stringify(item.value),
    });
    assert.ok(parsed.normalizedCompany);
    item.expected(parsed.normalizedCompany);

    assert.throws(
      () => companyFromEnv({ ...baseEnv, [item.envName]: '{' }),
      (error) => {
        assert.equal(error.name, 'Error');
        assert.equal(error.message, `Invalid ${item.envName} JSON`);
        return true;
      },
      'malformed JSON',
    );
    assert.throws(
      () => companyFromEnv({
        ...baseEnv,
        [item.envName]: JSON.stringify(item.invalidValue),
      }),
      (error) => {
        assert.equal(error.name, 'Error');
        assert.equal(error.message, item.invalidMessage);
        return true;
      },
      'invalid shape',
    );
  });
}

// ---------------------------------------------------------------------------
// Automatic ledger pruning
// ---------------------------------------------------------------------------

test('automatic ledger pruning ignores a valid ledger whose creation year has more than four digits', async (t) => {
  const dir = await temporary(t);
  const oldCreatedAt = Date.parse('-000001-01-01T00:00:00.000Z');
  const oldLedger = await buildAccessLedger(emptyLedgerDb(), {
    company: null, now: oldCreatedAt,
  });
  const oldName = `auto-${new Date(oldCreatedAt).toISOString().replace(/[-:.]/g, '')}.json`;
  assert.equal(AUTO_LEDGER_PATTERN.test(oldName), false);
  const oldBody = `${JSON.stringify(oldLedger, null, 2)}\n`;
  await writeFile(join(dir, oldName), oldBody);

  const newerNames = [];
  for (let day = 1; day <= 12; day += 1) {
    const createdAt = Date.parse(`2026-03-${String(day).padStart(2, '0')}T00:00:00.000Z`);
    const ledger = await buildAccessLedger(emptyLedgerDb(), { company: null, now: createdAt });
    const name = `auto-${new Date(createdAt).toISOString().replace(/[-:.]/g, '')}.json`;
    newerNames.push(name);
    await writeFile(join(dir, name), `${JSON.stringify(ledger, null, 2)}\n`);
  }

  const result = await pruneAutoAccessLedgers({
    dir, company: null, now: Date.parse('2026-05-01T00:00:00.000Z'),
  });
  assert.deepEqual(result, { removed: [], failures: [] });
  const names = await readdir(dir);
  assert.ok(names.includes(oldName));
  assert.equal(await readFile(join(dir, oldName), 'utf8'), oldBody);
  for (const name of newerNames) assert.ok(names.includes(name), name);
});

test('automatic ledger pruning ignores a ledger whose name and creation time differ', async (t) => {
  const dir = await temporary(t);
  const nameOf = createdAt => `auto-${new Date(createdAt).toISOString().replace(/[-:.]/g, '')}.json`;
  const write = async (name, createdAt) => {
    const ledger = await buildAccessLedger(emptyLedgerDb(), { company: null, now: createdAt });
    await writeFile(join(dir, name), `${JSON.stringify(ledger, null, 2)}\n`);
  };
  const old = Date.parse('2026-01-01T00:00:00.000Z');
  const renamed = nameOf(old + 1000);
  assert.equal(AUTO_LEDGER_PATTERN.test(renamed), true);
  await write(renamed, old);
  await write(nameOf(old), old);
  for (let day = 1; day <= 12; day += 1) {
    const createdAt = Date.parse(`2026-03-${String(day).padStart(2, '0')}T00:00:00.000Z`);
    await write(nameOf(createdAt), createdAt);
  }
  const result = await pruneAutoAccessLedgers({
    dir, company: null, now: Date.parse('2026-05-01T00:00:00.000Z'),
  });
  assert.deepEqual(result, { removed: [nameOf(old)], failures: [] });
  assert.ok((await readdir(dir)).includes(renamed));
});

// ---------------------------------------------------------------------------
// Shared prune failure reporting
// ---------------------------------------------------------------------------

test('runPrune records a failure while removing an interrupted-prune residue', async (t) => {
  const dir = await temporary(t);
  const residueName = `old.surf-prune-${'a'.repeat(8)}`;
  await writeFile(join(dir, residueName), 'partial');
  await mkdir(join(dir, 'keep'));
  const now = Date.parse('2026-02-01T00:00:00.000Z');
  const originalRm = fs.promises.rm;
  fs.promises.rm = async (target, options) => {
    if (String(target).endsWith(residueName)) throw new Error('residue remove failed');
    return originalRm.call(fs.promises, target, options);
  };
  syncBuiltinESMExports();
  try {
    await expectBackupError(
      () => runPrune({
        dir,
        days: 30,
        apply: true,
        now,
        inspect: async () => ({ createdAt: now - 60_000, id: 'candidate' }),
      }),
      'PRUNE_REMOVE_FAILED',
      '削除の途中で失敗しました。再実行すると残りを続けられます。',
    ).then((error) => {
      assert.deepEqual(error.details.failures, [
        { name: residueName, message: 'residue remove failed' },
      ]);
      assert.deepEqual(error.details.removed, []);
    });
    assert.equal(await readFile(join(dir, residueName), 'utf8'), 'partial');
    assert.equal((await lstat(join(dir, 'keep'))).isDirectory(), true);
  } finally {
    fs.promises.rm = originalRm;
    syncBuiltinESMExports();
  }
});

// ---------------------------------------------------------------------------
// Ledger location and company binding
// ---------------------------------------------------------------------------

test('ledger location check rejects a symlink whose real target is inside a backup directory', async (t) => {
  const base = await realpath(await temporary(t));
  const source = join(base, 'source');
  const backup = join(base, 'backup');
  const nested = join(backup, 'nested');
  const outside = join(base, 'outside');
  await mkdir(source);
  await mkdir(backup);
  await mkdir(nested);
  await mkdir(outside);
  await writeFile(
    join(backup, 'manifest.json'),
    `${JSON.stringify({ format: BACKUP_FORMAT })}\n`,
  );
  await symlink(nested, join(outside, 'link'));
  const target = join(outside, 'link', 'ledger.json');
  await expectBackupError(
    () => assertLedgerLocation({ source, path: target }),
    'OUTPUT_IN_BACKUP',
    '権限の控えはバックアップのディレクトリの中に書けません。',
  );
  await assert.rejects(() => lstat(target), (error) => error.code === 'ENOENT');
  assert.equal((await readdir(backup)).sort().join(','), 'manifest.json,nested');
});

test('ledger export checks company binding when the source has no company table', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const output = join(base, 'ledger.json');
  await mkdir(source);
  await withPersistence(source, {}, async ({ db }) => {
    await db.prepare('CREATE TABLE probe (id INTEGER)').run();
  });
  await assert.rejects(
    () => exportAccessLedger({ source, out: output, company: 'alpha' }),
    (error) => {
      assert.equal(error.name, 'Error');
      assert.equal(error.message, 'SURF company binding mismatch (D1 / R2)');
      return true;
    },
  );
  await assert.rejects(() => lstat(output), (error) => error.code === 'ENOENT');
});
