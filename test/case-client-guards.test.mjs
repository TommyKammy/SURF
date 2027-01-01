import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { caseClientsFor, draftPolicies } from '../local/case-client.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const SUMMARY_TRANSFER = join(root, 'local/summary-transfer.mjs');
const CLIENTS_ERROR = 'Invalid SURF_CASE_CLIENTS';
const DRAFTS_ERROR = 'Invalid SURF_REQUEST_DRAFTS';
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const DIGEST_C = 'c'.repeat(64);
const EXPIRES = 1_700_000_000_000;

function expectError(run, message, label) {
  assert.throws(run, (error) => {
    assert.equal(error.name, 'Error', label);
    assert.equal(error.message, message, label);
    return true;
  }, label);
}

const grant = (overrides = {}) => ({
  company: 'alpha',
  client: 'desk',
  source: 'monitor',
  purpose: 'monitoring',
  enabled: true,
  mode: 'machine',
  coverage: 'group',
  groups: ['helpdesk'],
  scopes: ['incident.read'],
  expiresAt: EXPIRES,
  ...overrides,
});

const key = (overrides = {}) => ({
  digest: DIGEST_A,
  expiresAt: EXPIRES,
  ...overrides,
});

const client = ({ grant: grantValue = grant(), perMinute = 5, keys = [key()] } = {}) => ({
  grant: grantValue,
  perMinute,
  keys,
});

function validClients(count) {
  return Array.from({ length: count }, (_, index) => {
    const suffix = String(index).padStart(2, '0');
    return client({
      grant: grant({ client: 'c' + suffix }),
      keys: [key({ digest: index.toString(16).padStart(64, '0') })],
    });
  });
}

const groupList = (count) => Array.from(
  { length: count },
  (_, index) => 'g-' + String(index).padStart(3, '0'),
);

const chainClients = [{ grant: { client: 'desk', mode: 'machine' } }];

const recipient = (overrides = {}) => ({
  ref: 'r1',
  userId: 'user-1',
  department: 'Sales',
  ...overrides,
});

const draft = (overrides = {}) => ({
  client: 'desk',
  itemId: 'trial-laptop',
  mode: 'open',
  fields: ['device'],
  recipients: [recipient()],
  ...overrides,
});

test('case client lists enforce array shape and the client count limit', () => {
  const nonArrays = [
    ['null clients', null],
    ['object clients', {}],
  ];
  for (const [name, value] of nonArrays) {
    expectError(() => caseClientsFor('alpha', value), CLIENTS_ERROR, name);
  }
  const accepted = validClients(32);
  assert.equal(caseClientsFor('alpha', accepted), accepted);
  expectError(
    () => caseClientsFor('alpha', validClients(33)),
    CLIENTS_ERROR,
    '33 clients',
  );
});

test('case client grants enforce object shape and purpose-bearing objects', () => {
  const rows = [
    ['null grant', client({ grant: null })],
    ['string grant', client({ grant: 'desk' })],
    ['array grant', client({ grant: [] })],
  ];
  for (const [name, entry] of rows) {
    expectError(() => caseClientsFor('alpha', [entry]), CLIENTS_ERROR, name);
  }
});

test('case client grants enforce identifier formats, uniqueness and machine mode', () => {
  const identifierRows = [
    ['invalid company id', 'Bad', grant({ company: 'Bad' })],
    ['invalid client id', 'alpha', grant({ client: 'Bad' })],
    ['invalid source id', 'alpha', grant({ source: 'Bad' })],
  ];
  for (const [name, company, grantValue] of identifierRows) {
    expectError(
      () => caseClientsFor(company, [client({ grant: grantValue })]),
      CLIENTS_ERROR,
      name,
    );
  }
  const duplicate = [
    client({ grant: grant({ client: 'desk' }), keys: [key({ digest: DIGEST_A })] }),
    client({ grant: grant({ client: 'desk' }), keys: [key({ digest: DIGEST_B })] }),
  ];
  expectError(() => caseClientsFor('alpha', duplicate), CLIENTS_ERROR, 'duplicate client');
  expectError(
    () => caseClientsFor('alpha', [client({ grant: grant({ mode: 'other' }) })]),
    CLIENTS_ERROR,
    'unknown mode',
  );
  assert.equal(
    caseClientsFor('alpha', [client({ grant: grant({ mode: 'machine' }) })]).length,
    1,
  );
});

test('case client grants enforce group count, group syntax and expiration', () => {
  expectError(
    () => caseClientsFor('alpha', [client({ grant: grant({ groups: groupList(101) }) })]),
    CLIENTS_ERROR,
    'too many groups',
  );
  const groupRows = [
    ['non-string group', ['helpdesk', 7]],
    ['uppercase group', ['Bad']],
    ['empty group', ['']],
    ['long group', ['a'.repeat(81)]],
  ];
  for (const [name, groups] of groupRows) {
    expectError(
      () => caseClientsFor('alpha', [client({ grant: grant({ groups }) })]),
      CLIENTS_ERROR,
      name,
    );
  }
  const expiryRows = [
    ['zero grant expiry', 0],
    ['negative grant expiry', -1],
    ['fractional grant expiry', 1.5],
    ['string grant expiry', '100'],
    ['unsafe grant expiry', Number.MAX_SAFE_INTEGER + 1],
    ['NaN grant expiry', NaN],
  ];
  for (const [name, expiresAt] of expiryRows) {
    expectError(
      () => caseClientsFor('alpha', [client({ grant: grant({ expiresAt }) })]),
      CLIENTS_ERROR,
      name,
    );
  }
  assert.equal(
    caseClientsFor('alpha', [client({ grant: grant({ groups: groupList(100) }) })]).length,
    1,
  );
});

test('case client entries enforce quotas and the key array shape', () => {
  const quotaRows = [
    ['fractional quota', 1.5],
    ['string quota', '5'],
  ];
  for (const [name, perMinute] of quotaRows) {
    expectError(
      () => caseClientsFor('alpha', [client({ perMinute })]),
      CLIENTS_ERROR,
      name,
    );
  }
  for (const [name, perMinute] of [['zero quota', 0], ['negative quota', -5]]) {
    expectError(
      () => caseClientsFor('alpha', [client({ perMinute })]),
      CLIENTS_ERROR,
      name,
    );
  }
  for (const [name, keys] of [['object keys', {}], ['null keys', null]]) {
    expectError(
      () => caseClientsFor('alpha', [client({ keys })]),
      CLIENTS_ERROR,
      name,
    );
  }
  const threeKeys = client({
    keys: [
      key({ digest: DIGEST_A, expiresAt: 300 }),
      key({ digest: DIGEST_B, expiresAt: 200 }),
      key({ digest: DIGEST_C, expiresAt: 100 }),
    ],
  });
  expectError(() => caseClientsFor('alpha', [threeKeys]), CLIENTS_ERROR, 'three keys');
  assert.equal(caseClientsFor('alpha', [client({ perMinute: 600 })]).length, 1);
});

test('case client keys enforce entry shape, digest form, expiration and order', () => {
  const exactRow = client({
    keys: [{ digest: DIGEST_A, expiresAt: EXPIRES, extra: true }],
  });
  expectError(() => caseClientsFor('alpha', [exactRow]), CLIENTS_ERROR, 'extra key field');

  const boxedDigest = client({
    keys: [{ digest: new String(DIGEST_A), expiresAt: EXPIRES }],
  });
  expectError(() => caseClientsFor('alpha', [boxedDigest]), CLIENTS_ERROR, 'boxed digest');

  const digestRows = [
    ['uppercase digest', 'A'.repeat(64)],
    ['short digest', 'abc'],
    ['non-hex digest', 'g'.repeat(64)],
  ];
  for (const [name, digest] of digestRows) {
    expectError(
      () => caseClientsFor('alpha', [client({ keys: [key({ digest })] })]),
      CLIENTS_ERROR,
      name,
    );
  }

  const keyExpiryRows = [
    ['zero key expiry', 0],
    ['negative key expiry', -1],
    ['fractional key expiry', 1.5],
    ['string key expiry', '100'],
    ['unsafe key expiry', Number.MAX_SAFE_INTEGER + 1],
    ['NaN key expiry', NaN],
  ];
  for (const [name, expiresAt] of keyExpiryRows) {
    expectError(
      () => caseClientsFor('alpha', [client({ keys: [key({ expiresAt })] })]),
      CLIENTS_ERROR,
      name,
    );
  }

  const orderRows = [
    ['equal key expiry', 200],
    ['later second key expiry', 300],
  ];
  for (const [name, secondExpiry] of orderRows) {
    const keys = [
      key({ digest: DIGEST_A, expiresAt: 200 }),
      key({ digest: DIGEST_B, expiresAt: secondExpiry }),
    ];
    expectError(
      () => caseClientsFor('alpha', [client({ keys })]),
      CLIENTS_ERROR,
      name,
    );
  }
  const ordered = [
    key({ digest: DIGEST_A, expiresAt: 300 }),
    key({ digest: DIGEST_B, expiresAt: 200 }),
  ];
  assert.equal(caseClientsFor('alpha', [client({ keys: ordered })]).length, 1);
});

test('draft policies enforce array shape and the policy count limit', () => {
  for (const [name, value] of [['null policies', null], ['object policies', {}]]) {
    expectError(() => draftPolicies(chainClients, value), DRAFTS_ERROR, name);
  }
  const clients = Array.from(
    { length: 33 },
    (_, index) => ({ grant: { client: 'c' + String(index).padStart(2, '0'), mode: 'machine' } }),
  );
  const policies = clients.map((entry) => draft({ client: entry.grant.client }));
  expectError(() => draftPolicies(clients, policies), DRAFTS_ERROR, '33 policies');
  assert.equal(draftPolicies(clients.slice(0, 32), policies.slice(0, 32)).length, 32);
});

test('draft policies enforce exact fields and unique machine clients', () => {
  expectError(
    () => draftPolicies(chainClients, [draft({ extra: true })]),
    DRAFTS_ERROR,
    'extra policy field',
  );
  expectError(
    () => draftPolicies(chainClients, [null]),
    DRAFTS_ERROR,
    'null policy',
  );
  expectError(
    () => draftPolicies(chainClients, [draft(), draft()]),
    DRAFTS_ERROR,
    'duplicate client policy',
  );
});

test('draft policies enforce unique allowed field names', () => {
  const fieldRows = [
    ['duplicate field', ['device', 'device']],
    ['empty field list', []],
    ['non-array fields', 'device'],
  ];
  for (const [name, fields] of fieldRows) {
    expectError(
      () => draftPolicies(chainClients, [draft({ fields })]),
      DRAFTS_ERROR,
      name,
    );
  }
  assert.equal(draftPolicies(chainClients, [draft()]).length, 1);
});

test('draft policies enforce recipient array shape and count', () => {
  const validRecipient = recipient();
  const iterableRecipients = {
    length: 1,
    [Symbol.iterator]: function* iterateRecipients() {
      yield validRecipient;
    },
  };
  const shapeRows = [
    ['object recipients', iterableRecipients],
    ['null recipients', null],
  ];
  for (const [name, recipients] of shapeRows) {
    expectError(
      () => draftPolicies(chainClients, [draft({ recipients })]),
      DRAFTS_ERROR,
      name,
    );
  }
  const many = Array.from({ length: 101 }, (_, index) => recipient({ ref: 'r' + index }));
  expectError(
    () => draftPolicies(chainClients, [draft({ recipients: many })]),
    DRAFTS_ERROR,
    '101 recipients',
  );
});

test('draft policies enforce recipient shape and identifier formats', () => {
  expectError(
    () => draftPolicies(chainClients, [draft({ recipients: [recipient({ extra: true })] })]),
    DRAFTS_ERROR,
    'extra recipient field',
  );
  const boxedRef = recipient({ ref: new String('r1') });
  expectError(
    () => draftPolicies(chainClients, [draft({ recipients: [boxedRef] })]),
    DRAFTS_ERROR,
    'boxed ref',
  );
  const refRows = [
    ['empty ref', ''],
    ['space in ref', 'bad ref'],
    ['long ref', 'a'.repeat(129)],
  ];
  for (const [name, ref] of refRows) {
    expectError(
      () => draftPolicies(chainClients, [draft({ recipients: [recipient({ ref })] })]),
      DRAFTS_ERROR,
      name,
    );
  }
  const boxedUserId = recipient({ userId: new String('user-1') });
  const numericUserId = recipient({ userId: 123 });
  for (const [name, entry] of [
    ['boxed user id', boxedUserId],
    ['numeric user id', numericUserId],
  ]) {
    expectError(
      () => draftPolicies(chainClients, [draft({ recipients: [entry] })]),
      DRAFTS_ERROR,
      name,
    );
  }
  const userIdRows = [
    ['uppercase user id', 'User-1'],
    ['underscore user id', 'user_1'],
    ['empty user id', ''],
    ['long user id', 'u'.repeat(81)],
  ];
  for (const [name, userId] of userIdRows) {
    expectError(
      () => draftPolicies(chainClients, [draft({ recipients: [recipient({ userId })] })]),
      DRAFTS_ERROR,
      name,
    );
  }
});

test('draft policies enforce recipient department type, content and length', () => {
  const boxedDepartment = recipient({ department: new String('Sales') });
  expectError(
    () => draftPolicies(chainClients, [draft({ recipients: [boxedDepartment] })]),
    DRAFTS_ERROR,
    'boxed department',
  );
  for (const [name, department] of [
    ['empty department', ''],
    ['blank department', '   '],
  ]) {
    expectError(
      () => draftPolicies(chainClients, [draft({ recipients: [recipient({ department })] })]),
      DRAFTS_ERROR,
      name,
    );
  }
  expectError(
    () => draftPolicies(chainClients, [draft({
      recipients: [recipient({ department: 'd'.repeat(81) })],
    })]),
    DRAFTS_ERROR,
    'long department',
  );
  assert.equal(
    draftPolicies(chainClients, [draft({
      recipients: [recipient({ department: 'd'.repeat(80) })],
    })]).length,
    1,
  );
});

test('summary transfer CLI reports a deferred send as a retryable exit status', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-transfer-guards-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  await chmod(dir, 0o700);
  await writeFile(join(dir, 'transfer.json'), JSON.stringify({
    role: 'send',
    company: 'alpha',
    client: 'desk',
    address: '127.0.0.1',
    port: 18443,
    peerSha256: 'a'.repeat(64),
    surfPort: 8787,
  }));
  const db = new DatabaseSync(join(dir, 'history.sqlite'));
  try {
    db.exec(`
      CREATE TABLE binding (id INTEGER PRIMARY KEY CHECK(id=1), scope TEXT NOT NULL);
      CREATE TABLE attempts (
        id TEXT PRIMARY KEY, started INTEGER NOT NULL, observed INTEGER,
        correlation TEXT UNIQUE, result TEXT NOT NULL, counts TEXT, next INTEGER NOT NULL
      );
      INSERT INTO binding VALUES (1, 'send/alpha/desk');
      INSERT INTO attempts (id, started, result, next)
        VALUES ('seed', 1, 'OK', 9999999999999);
    `);
  } finally {
    db.close();
  }
  const result = spawnSync(process.execPath, [SUMMARY_TRANSFER, 'send', dir], {
    cwd: root,
    env: { ...process.env, SURF_ENVIRONMENT: 'development', NO_COLOR: '1' },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 2, `${result.stdout}\n${result.stderr}`);
  assert.equal(result.stderr, '');
  const lines = result.stdout.trim().split('\n');
  assert.equal(lines[0], 'WAIT');
  const status = JSON.parse(lines[1]);
  assert.equal(status.company, 'alpha');
  assert.equal(status.client, 'desk');
  assert.equal(status.latestAttempt.id, 'seed');
});
