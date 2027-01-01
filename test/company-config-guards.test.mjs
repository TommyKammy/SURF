import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCompany, companyOptions } from '../local/company.mjs';

const REPORT_ERROR = 'Invalid SURF report client';
const SCHEDULER_ERROR = 'Invalid SURF scheduler settings';
const RETENTION_ERROR = 'Invalid SURF retention settings';
const SCIM_ERROR = 'Invalid SURF SCIM settings';
const OIDC_ERROR = 'Invalid SURF OIDC settings';
const OKTA_ERROR = 'Invalid SURF Okta provisioning settings';
const COMPANY_MISMATCH = 'SURF company binding mismatch (D1 / R2)';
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

function expectOptionsError(options, message, label) {
  expectError(() => companyOptions(options), message, label);
}

const reportEntry = (overrides = {}) => ({
  company: 'alpha',
  id: 'metrics',
  perMinute: 5,
  digest: DIGEST_A,
  expiresAt: 1000,
  ...overrides,
});

const schedulerKeys = (entry = { digest: DIGEST_A, expiresAt: 1000 }) => [entry];

test('company options reject simultaneous single and list report clients and list shape errors', () => {
  expectOptionsError({
    id: 'alpha',
    mode: 'demo',
    reportClient: reportEntry({ digest: DIGEST_A }),
    reportClients: [reportEntry({ digest: DIGEST_B })],
  }, REPORT_ERROR, 'both report client forms');

  const listLike = { length: 0, map: () => [] };
  expectOptionsError({
    id: 'alpha',
    mode: 'demo',
    reportClients: listLike,
  }, REPORT_ERROR, 'non-array report clients');

  const entries = Array.from({ length: 33 }, (_, index) => reportEntry({
    id: 'c' + String(index).padStart(2, '0'),
    digest: index.toString(16).padStart(64, '0'),
  }));
  expectOptionsError({
    id: 'alpha',
    mode: 'demo',
    reportClients: entries,
  }, REPORT_ERROR, '33 report clients');
  assert.equal(companyOptions({
    id: 'alpha',
    mode: 'demo',
    reportClients: entries.slice(0, 32),
  }).clients.length, 32);
});

test('company options validate report client digests and expiration values', () => {
  const digestRows = [
    ['boxed digest', new String(DIGEST_A)],
    ['uppercase digest', 'A'.repeat(64)],
    ['short digest', 'abc'],
    ['non-hex digest', 'g'.repeat(64)],
  ];
  for (const [name, digest] of digestRows) {
    expectOptionsError({
      id: 'alpha',
      mode: 'demo',
      reportClients: [reportEntry({ digest })],
    }, REPORT_ERROR, name);
  }
  const unsafeRows = [
    ['fractional report expiration', 1.5],
    ['string report expiration', '100'],
    ['unsafe report expiration', Number.MAX_SAFE_INTEGER + 1],
  ];
  for (const [name, expiresAt] of unsafeRows) {
    expectOptionsError({
      id: 'alpha',
      mode: 'demo',
      reportClients: [reportEntry({ expiresAt })],
    }, REPORT_ERROR, name);
  }
  for (const [name, expiresAt] of [
    ['zero report expiration', 0],
    ['negative report expiration', -1],
  ]) {
    expectOptionsError({
      id: 'alpha',
      mode: 'demo',
      reportClients: [reportEntry({ expiresAt })],
    }, REPORT_ERROR, name);
  }
});

test('company options validate report client identifiers, quotas and key rotation order', () => {
  const clientIdRows = [
    ['boxed report client id', new String('metrics')],
    ['uppercase report client id', 'Metrics'],
    ['short report client id', 'a'],
    ['symbol report client id', 'bad_id'],
  ];
  for (const [name, id] of clientIdRows) {
    expectOptionsError({
      id: 'alpha',
      mode: 'demo',
      reportClients: [reportEntry({ id })],
    }, REPORT_ERROR, name);
  }
  expectOptionsError({
    id: 'alpha',
    mode: 'demo',
    reportClients: [
      reportEntry({ id: 'metrics', digest: DIGEST_A }),
      reportEntry({ id: 'metrics', digest: DIGEST_B }),
    ],
  }, REPORT_ERROR, 'duplicate report client id');

  const quotaRows = [
    ['fractional report quota', 1.5],
    ['string report quota', '5'],
    ['zero report quota', 0],
    ['negative report quota', -2],
    ['large report quota', 601],
  ];
  for (const [name, perMinute] of quotaRows) {
    expectOptionsError({
      id: 'alpha',
      mode: 'demo',
      reportClients: [reportEntry({ perMinute })],
    }, REPORT_ERROR, name);
  }

  const rotationRows = [
    ['equal previous expiration', 200],
    ['later previous expiration', 300],
  ];
  for (const [name, previousExpiry] of rotationRows) {
    expectOptionsError({
      id: 'alpha',
      mode: 'demo',
      reportClients: [reportEntry({
        expiresAt: 200,
        previous: { digest: DIGEST_B, expiresAt: previousExpiry },
      })],
    }, REPORT_ERROR, name);
  }
  assert.equal(companyOptions({
    id: 'alpha',
    mode: 'demo',
    reportClients: [reportEntry({
      expiresAt: 300,
      previous: { digest: DIGEST_B, expiresAt: 200 },
    })],
  }).clients[0].keys.length, 2);
});

test('company options validate scheduler key set input and key entry shapes', () => {
  const functionInput = Object.assign(function schedulerInput() {}, {
    keys: schedulerKeys(),
  });
  const arrayInput = Object.assign([], { keys: schedulerKeys() });
  const iterableKeys = {
    length: 1,
    map: (callback) => [callback({ digest: DIGEST_A, expiresAt: 1000 })],
  };
  const functionEntry = Object.assign(function keyEntry() {}, {
    digest: DIGEST_A,
    expiresAt: 1000,
  });
  const arrayEntry = Object.assign([], { digest: DIGEST_A, expiresAt: 1000 });
  const rows = [
    ['null scheduler settings', null],
    ['function scheduler settings', functionInput],
    ['array scheduler settings', arrayInput],
    ['non-array scheduler keys', { keys: iterableKeys }],
    ['null scheduler key entry', { keys: [null] }],
    ['function scheduler key entry', { keys: [functionEntry] }],
    ['array scheduler key entry', { keys: [arrayEntry] }],
    ['boxed scheduler key digest', {
      keys: [{ digest: new String(DIGEST_A), expiresAt: 1000 }],
    }],
  ];
  for (const [name, scheduler] of rows) {
    expectOptionsError({
      id: 'alpha',
      mode: 'demo',
      scheduler,
    }, SCHEDULER_ERROR, name);
  }
});

test('company options validate retention settings input and days container shapes', () => {
  const functionInput = Object.assign(function retentionInput() {}, {
    days: { ticket: 100 },
  });
  const arrayInput = Object.assign([], { days: { ticket: 100 } });
  const functionDays = Object.assign(function daysInput() {}, { ticket: 100 });
  const arrayDays = Object.assign([], { ticket: 100 });
  const rows = [
    ['function retention settings', functionInput],
    ['array retention settings', arrayInput],
    ['null retention days', { days: null }],
    ['function retention days', { days: functionDays }],
    ['array retention days', { days: arrayDays }],
  ];
  for (const [name, retention] of rows) {
    expectOptionsError({
      id: 'alpha',
      mode: 'demo',
      retention,
    }, RETENTION_ERROR, name);
  }
  assert.deepEqual(companyOptions({
    id: 'alpha',
    mode: 'demo',
    retention: { days: { ticket: 100 } },
  }).retention, { days: { ticket: 100 } });
});

test('company options validate SCIM settings input, key arrays and linkOidc type', () => {
  const functionInput = Object.assign(function scimInput() {}, {
    keys: schedulerKeys(),
  });
  const arrayInput = Object.assign([], { keys: schedulerKeys() });
  const iterableKeys = {
    length: 1,
    map: (callback) => [callback({ digest: DIGEST_A, expiresAt: 1000 })],
  };
  const functionEntry = Object.assign(function keyEntry() {}, {
    digest: DIGEST_A,
    expiresAt: 1000,
  });
  const arrayEntry = Object.assign([], { digest: DIGEST_A, expiresAt: 1000 });
  const rows = [
    ['function SCIM settings', functionInput],
    ['array SCIM settings', arrayInput],
    ['non-array SCIM keys', { keys: iterableKeys }],
    ['null SCIM key entry', { keys: [null] }],
    ['function SCIM key entry', { keys: [functionEntry] }],
    ['array SCIM key entry', { keys: [arrayEntry] }],
    ['boxed SCIM key digest', {
      keys: [{ digest: new String(DIGEST_A), expiresAt: 1000 }],
    }],
    ['zero linkOidc value', { keys: schedulerKeys(), linkOidc: 0 }],
    ['null linkOidc value', { keys: schedulerKeys(), linkOidc: null }],
  ];
  for (const [name, scim] of rows) {
    expectOptionsError({
      id: 'alpha',
      mode: 'demo',
      scim,
    }, SCIM_ERROR, name);
  }
  assert.equal(companyOptions({
    id: 'alpha',
    mode: 'demo',
    scim: { keys: schedulerKeys(), linkOidc: false },
  }).scim.linkOidc, false);
});

test('company options validate OIDC settings input, client identifiers and scope count', () => {
  const base = {
    provider: 'okta',
    issuer: 'https://idp.example.test',
    clientId: 'client',
  };
  const functionInput = Object.assign(function oidcInput() {}, { ...base });
  const arrayInput = Object.assign([], { ...base });
  const scopes = ['openid', ...Array.from({ length: 20 }, (_, index) => 'scope' + index)];
  const rows = [
    ['function OIDC settings', functionInput],
    ['array OIDC settings', arrayInput],
    ['boxed OIDC client id', { ...base, clientId: new String('client') }],
    ['newline OIDC client id', { ...base, clientId: 'client\n' }],
    ['NUL OIDC client id', { ...base, clientId: 'client\x00' }],
    ['DEL-prefixed OIDC client id', { ...base, clientId: '\x7fclient' }],
    ['too many OIDC scopes', { ...base, scopes }],
  ];
  for (const [name, oidc] of rows) {
    expectOptionsError({
      id: 'alpha',
      mode: 'demo',
      oidc,
    }, OIDC_ERROR, name);
  }
  const normalized = companyOptions({
    id: 'alpha',
    mode: 'demo',
    oidc: base,
  });
  assert.equal(normalized.oidc.clientId, 'client');
});

test('company options validate Okta provisioning settings input, group id and login domain', () => {
  const base = {
    baseUrl: 'https://dev.example.test',
    apiToken: 'a'.repeat(16),
    contractorGroupId: 'contractors',
    loginDomain: 'contractors.example.test',
  };
  const functionInput = Object.assign(function oktaInput() {}, { ...base });
  const arrayInput = Object.assign([], { ...base });
  const longDomain = Array.from({ length: 5 }, () => 'a'.repeat(60)).join('.');
  assert.ok(longDomain.length > 253);
  const rows = [
    ['function Okta settings', functionInput],
    ['array Okta settings', arrayInput],
    ['boxed Okta group id', { ...base, contractorGroupId: new String('contractors') }],
    ['boxed Okta login domain', { ...base, loginDomain: new String('contractors.example.test') }],
    ['long Okta login domain', { ...base, loginDomain: longDomain }],
  ];
  for (const [name, oktaProvisioning] of rows) {
    expectOptionsError({
      id: 'alpha',
      mode: 'demo',
      oktaProvisioning,
    }, OKTA_ERROR, name);
  }
  assert.equal(companyOptions({
    id: 'alpha',
    mode: 'demo',
    oktaProvisioning: base,
  }).oktaProvisioning.loginDomain, 'contractors.example.test');
});

function fakeDb({ exists = false, row = null, otherTable = null } = {}) {
  const statements = [];
  let batchCalls = 0;
  return {
    statements,
    get batchCalls() { return batchCalls; },
    prepare(sql) {
      const record = { sql, bindings: [] };
      statements.push(record);
      const statement = {
        bind(...args) {
          record.bindings = args;
          return statement;
        },
        async first() {
          if (sql.includes("type='table' AND name='surf_company'")) {
            return exists ? { name: 'surf_company' } : null;
          }
          if (sql.includes('SELECT company,pair FROM surf_company')) return row;
          if (sql.includes("name NOT LIKE 'sqlite_%'")) return otherTable;
          return null;
        },
      };
      return statement;
    },
    async batch(items) {
      batchCalls += 1;
      return items.map(() => ({ results: [], success: true }));
    },
  };
}

function fakeBucket({ object = null, objects = [] } = {}) {
  const calls = { get: 0, list: 0, put: [] };
  return {
    calls,
    async get(key) {
      calls.get += 1;
      calls.getKey = key;
      return object;
    },
    async list(options) {
      calls.list += 1;
      calls.listOptions = options;
      return { objects };
    },
    async put(key, value) {
      calls.put.push([key, value]);
    },
  };
}

async function expectMismatch(promise, label, { db, bucket } = {}) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, 'Error', label);
    assert.equal(error.message, COMPANY_MISMATCH, label);
    return true;
  }, label);
  if (db) assert.equal(db.batchCalls, 0, `${label}: refused request must not write a DB batch`);
  if (bucket) assert.deepEqual(bucket.calls.put, [], `${label}: refused request must not write an object`);
}

test('company pairing rejects an absent company when the database or bucket is bound', async () => {
  const marker = { async text() { return 'pair'; } };
  const rows = [
    [
      'database binding without company',
      fakeDb({ exists: true }),
      fakeBucket(),
    ],
    [
      'bucket marker without company',
      fakeDb({ exists: false }),
      fakeBucket({ object: marker }),
    ],
  ];
  for (const [name, db, bucket] of rows) {
    await expectMismatch(checkCompany(db, bucket, undefined), name, { db, bucket });
  }
});

test('company pairing requires an empty database and bucket when initializing', async () => {
  const marker = { async text() { return 'pair'; } };
  const rows = [
    [
      'initialization disabled',
      fakeDb({ exists: false }),
      fakeBucket(),
      { initialize: false },
    ],
    [
      'bucket marker present',
      fakeDb({ exists: false }),
      fakeBucket({ object: marker }),
      { initialize: true },
    ],
    [
      'bucket object present',
      fakeDb({ exists: false }),
      fakeBucket({ objects: [{ key: 'existing' }] }),
      { initialize: true },
    ],
  ];
  for (const [name, db, bucket, options] of rows) {
    await expectMismatch(checkCompany(db, bucket, { id: 'alpha' }, options), name, { db, bucket });
  }
});

test('company pairing rejects an existing company table without a matching binding row', async () => {
  const marker = { async text() { return 'pair'; } };
  const db = fakeDb({ exists: true, row: null });
  const bucket = fakeBucket({ object: marker });
  await expectMismatch(
    checkCompany(db, bucket, { id: 'alpha' }),
    'missing binding row',
    { db, bucket },
  );
});
