import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  createWorld, loadEntrypoints, mapPool, requestViaHttp, resetAuthFailures,
  snapshotTables, snapshotR2, EXCLUDED_TABLES, WATCH_EXCLUSIONS, KEYS,
} from './entrypoint-roles.support.mjs';
import {
  EXPECTED, FIXTURE_DENIED_CELLS, FIXTURE_SUCCESS_ENTRIES, HIDDEN_AS_CONFLICT, PEOPLE,
} from './entrypoint-roles.expected.mjs';
import { planFor, sendAs } from './entrypoint-roles.plans.mjs';
import { chatMessage, signChatEvent } from '../local/chat-signature.mjs';

const { ENTRYPOINTS } = await loadEntrypoints();
const KEY_AUTHS = new Set(['scim-key', 'scheduler-key', 'monitor-key', 'report-key', 'external-key']);

// Source-based refusal audit table per auth method: where a 401 is stored,
// which response field carries the correlation ID, and the fixed refusal code
// or SCIM envelope. External clients record receipts instead of access_events.
const AUTH_AUDIT = Object.freeze({
  session: Object.freeze({
    store: 'access_events', response: 'json', code401: 'AUTH_REQUIRED', reason401: 'AUTH_REQUIRED',
  }),
  oidc: Object.freeze({
    store: 'access_events', response: 'json', action: 'oidc.login',
    code401: 'OIDC_STATE_INVALID', reason401: 'OIDC_STATE_INVALID',
  }),
  'chat-signature': Object.freeze({
    store: 'access_events', response: 'json', action: 'integrations',
    code401: 'CHAT_SIGNATURE_INVALID', reason401: 'CHAT_SIGNATURE_INVALID',
  }),
  'mock-idp-assertion': Object.freeze({
    store: 'access_events', response: 'json', action: 'integrations',
    code401: 'IDP_ASSERTION_INVALID', reason401: 'IDP_ASSERTION_INVALID',
  }),
  'mock-idp-session': Object.freeze({
    store: 'access_events', response: 'json', action: 'integrations',
    code401: 'AUTH_REQUIRED', reason401: 'AUTH_REQUIRED',
  }),
  'scim-key': Object.freeze({
    store: 'access_events', response: 'scim', action: 'scim.auth', reason401: 'SCIM_AUTH_INVALID',
  }),
  'scheduler-key': Object.freeze({
    store: 'access_events', response: 'json', action: 'scheduler.auth',
    code401: 'SCHEDULER_AUTH_INVALID', reason401: 'SCHEDULER_AUTH_INVALID',
  }),
  'monitor-key': Object.freeze({
    store: 'access_events', response: 'json', action: 'monitor.auth',
    code401: 'MONITOR_AUTH_INVALID', reason401: 'MONITOR_AUTH_INVALID',
  }),
  'report-key': Object.freeze({
    store: 'access_events', response: 'json', action: 'external',
    code401: 'CLIENT_INVALID', reason401: 'CLIENT_INVALID',
  }),
  'external-key': Object.freeze({
    store: 'receipts', response: 'json', code401: 'CLIENT_INVALID',
  }),
});

function receiptTableFor(path) {
  if (path.startsWith('/api/v1/external/incident-proposals')) return 'surf_proposal_access';
  if (path.startsWith('/api/v1/external/request-drafts')
    || path.startsWith('/api/v1/external/catalog-items')) return 'surf_draft_access';
  return 'surf_case_reads';
}

// Verify one recorded refusal: response correlation, audit row or receipt,
// fixed action/reason, and null actor for unauthenticated callers.
async function verifyAudit(app, label, response, expected, failures, beforeAccess = null) {
  let parsed = null;
  try { parsed = JSON.parse(response.text); } catch { /* fixed or SCIM body */ }
  const fail = (message) => failures.push(`${label} | audit ${message}`);
  if (expected.scim) {
    const count = (await app.db.prepare('SELECT count(*) AS n FROM access_events').first()).n;
    if (count - beforeAccess !== 1) fail(`access_events delta ${count - beforeAccess}`);
    const row = await app.db.prepare(
      'SELECT actor_id,action,reason_code,correlation_id FROM access_events ORDER BY rowid DESC LIMIT 1',
    ).first();
    if (row.actor_id !== null) fail(`SCIM actor ${row.actor_id}`);
    if (row.action !== 'scim.auth') fail(`SCIM action ${row.action}`);
    if (row.reason_code !== 'SCIM_AUTH_INVALID') fail(`SCIM reason ${row.reason_code}`);
    if (parsed?.status !== '401' || parsed?.detail !== 'Invalid SCIM bearer token'
      || Object.hasOwn(parsed ?? {}, 'correlationId')) {
      fail(`SCIM envelope ${response.text.slice(0, 100)}`);
    }
    return;
  }
  if (!parsed?.correlationId) {
    fail(`response correlationId missing (${response.text.slice(0, 100)})`);
    return;
  }
  if (expected.code && parsed.code !== expected.code) {
    fail(`code ${parsed.code} != ${expected.code}`);
  }
  if (expected.table) {
    const receipts = (await app.db.prepare(
      `SELECT result,client_id,correlation_id FROM ${expected.table} WHERE correlation_id = ?`,
    ).bind(parsed.correlationId).all()).results;
    if (receipts.length !== 1) {
      fail(`receipt count ${receipts.length} in ${expected.table}`);
    } else {
      if (receipts[0].result !== expected.result) {
        fail(`receipt result ${receipts[0].result} != ${expected.result}`);
      }
      if (expected.failedAuth && receipts[0].client_id !== null) {
        fail(`receipt client ${receipts[0].client_id} != null`);
      }
      if (receipts[0].correlation_id !== parsed.correlationId) {
        fail('receipt correlation mismatch');
      }
    }
  }
  const recordsAccess = expected.accessEvents ?? (expected.table ? false : true);
  const access = (await app.db.prepare(
    'SELECT actor_id,action,reason_code,correlation_id FROM access_events WHERE correlation_id = ?',
  ).bind(parsed.correlationId).all()).results;
  if (!recordsAccess) {
    if (access.length !== 0) fail(`unexpected access_events ${access.length}`);
    return;
  }
  if (access.length !== 1) {
    fail(`access_events count ${access.length}`);
    return;
  }
  const row = access[0];
  const actor = expected.actorId ?? null;
  if (row.actor_id !== actor) fail(`actor ${row.actor_id} != ${actor}`);
  if (expected.action && row.action !== expected.action) fail(`action ${row.action} != ${expected.action}`);
  if (expected.reason && row.reason_code !== expected.reason) {
    fail(`reason ${row.reason_code} != ${expected.reason}`);
  }
  if (row.correlation_id !== parsed.correlationId) fail('access_events correlation mismatch');
}
const PROBE_MUTATIONS = '__role_probe_mutations';
const PROBE_ACCESS = '__role_probe_access';

let world;
const deniedStatuses = new Map();

before(async () => {
  world = await createWorld();
});

after(async () => {
  if (world) await world.close();
});

function keyOf(entry) {
  return `${entry.method} ${entry.path}`;
}

function identityOf(who) {
  return world.userIds[who];
}

function printFailures(label, failures) {
  if (failures.length) {
    console.log(`\n${label}: ${failures.length} failure(s)`);
    for (const line of failures) console.log(`FAIL ${line}`);
  }
  assert.equal(failures.length, 0, `${label}: ${failures.length} failure(s)`);
}

async function installProbes(app) {
  await app.db.batch([
    app.db.prepare(`CREATE TABLE IF NOT EXISTS ${PROBE_MUTATIONS}
      (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, op TEXT NOT NULL)`),
    app.db.prepare(`CREATE TABLE IF NOT EXISTS ${PROBE_ACCESS}
      (seq INTEGER PRIMARY KEY AUTOINCREMENT, actor_id TEXT, action TEXT, reason_code TEXT, correlation_id TEXT)`),
  ]);
  const tables = (await app.db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
  ).all()).results.map((row) => row.name).filter((name) => !EXCLUDED_TABLES.has(name)
    && name !== PROBE_MUTATIONS && name !== PROBE_ACCESS);
  const statements = [];
  tables.forEach((name, index) => {
    const quoted = `"${name.replaceAll('"', '""')}"`;
    const literal = name.replaceAll("'", "''");
    for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
      statements.push(app.db.prepare(`CREATE TRIGGER IF NOT EXISTS "role_probe_${index}_${op.toLowerCase()}"
        AFTER ${op} ON ${quoted} BEGIN INSERT INTO ${PROBE_MUTATIONS}(tbl,op) VALUES ('${literal}','${op}'); END`));
    }
  });
  statements.push(app.db.prepare(`CREATE TRIGGER IF NOT EXISTS "role_probe_access_insert"
    AFTER INSERT ON access_events BEGIN
      INSERT INTO ${PROBE_ACCESS}(actor_id,action,reason_code,correlation_id)
      VALUES (NEW.actor_id,NEW.action,NEW.reason_code,NEW.correlation_id);
    END`));
  await app.db.batch(statements);
}

async function dropProbes(app) {
  const triggers = (await app.db.prepare(
    "SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'role_probe_%' ORDER BY name",
  ).all()).results;
  if (triggers.length) {
    await app.db.batch(triggers.map((row) => app.db.prepare(
      `DROP TRIGGER IF EXISTS "${row.name.replaceAll('"', '""')}"`)));
  }
  await app.db.batch([
    app.db.prepare(`DROP TABLE IF EXISTS ${PROBE_MUTATIONS}`),
    app.db.prepare(`DROP TABLE IF EXISTS ${PROBE_ACCESS}`),
  ]);
}

async function clearProbes(apps) {
  await Promise.all(apps.map((app) => app.db.batch([
    app.db.prepare(`DELETE FROM ${PROBE_MUTATIONS}`),
    app.db.prepare(`DELETE FROM ${PROBE_ACCESS}`),
  ])));
}

async function readProbes(apps) {
  const [mutations, access] = await Promise.all([
    Promise.all(apps.map(async (app) => (await app.db.prepare(
      `SELECT tbl,op,count(*) AS n FROM ${PROBE_MUTATIONS} GROUP BY tbl,op ORDER BY tbl,op`).all()).results)),
    Promise.all(apps.map(async (app) => (await app.db.prepare(
      `SELECT actor_id,action,reason_code,correlation_id FROM ${PROBE_ACCESS} ORDER BY seq`).all()).results)),
  ]);
  return { mutations: mutations.flat(), access: access.flat() };
}

async function sendPlan(plan) {
  const headers = { ...plan.headers };
  for (const key of Object.keys(headers)) if (headers[key] === undefined) delete headers[key];
  return requestViaHttp(plan.origin, plan.method, plan.path, headers, plan.body, world.keepAlive);
}

test('expected table matches every entrypoint and every person', () => {
  const keys = Object.keys(EXPECTED).sort();
  const entrypointKeys = ENTRYPOINTS.map(keyOf).sort();
  assert.equal(new Set(entrypointKeys).size, ENTRYPOINTS.length, 'duplicate entrypoint key in src');
  assert.deepEqual(keys, entrypointKeys, 'EXPECTED must cover every entrypoint in both directions');
  assert.ok(EXPECTED['GET /api/v1/health'], 'sanity: expected table loaded');

  for (const [key, row] of Object.entries(EXPECTED)) {
    for (const person of PEOPLE) {
      assert.ok(Object.hasOwn(row, person), `${key} missing person ${person}`);
      const value = row[person];
      assert.equal(typeof value, 'number', `${key} ${person} must be a number`);
      assert.ok(Number.isInteger(value) && value >= 100 && value <= 599,
        `${key} ${person} invalid status ${value}`);
    }
    const extra = Object.keys(row).filter((name) => !PEOPLE.includes(name) && name !== 'scope');
    assert.deepEqual(extra, [], `${key} has unexpected keys`);
    if ('scope' in row) assert.equal(typeof row.scope, 'boolean', `${key} scope must be boolean`);
  }
  assert.ok(FIXTURE_SUCCESS_ENTRIES.every((key) => Object.hasOwn(EXPECTED, key)),
    'fixture success entries must exist in EXPECTED');
  assert.ok(FIXTURE_DENIED_CELLS.every((cell) => {
    const [key, person] = cell.split('|');
    return Object.hasOwn(EXPECTED, key) && PEOPLE.includes(person);
  }), 'fixture denied cells must name an entry and person');
  const requiredAuths = new Set(ENTRYPOINTS
    .map((entry) => entry.auth)
    .filter((auth) => !['none', 'local-login'].includes(auth)));
  assert.deepEqual(
    Object.keys(AUTH_AUDIT).sort(),
    [...requiredAuths].sort(),
    'AUTH_AUDIT must document every auth method that can refuse a login',
  );
  for (const [auth, rule] of Object.entries(AUTH_AUDIT)) {
    assert.ok(rule.store === 'access_events' || rule.store === 'receipts', `${auth} audit store`);
    if (rule.store === 'access_events') assert.ok(rule.reason401?.length > 0, `${auth} reason401`);
    else assert.equal(rule.code401, 'CLIENT_INVALID', `${auth} receipt code`);
  }
  for (const category of ['audit', 'auth', 'business']) {
    assert.ok(WATCH_EXCLUSIONS[category].reason.length >= 20, `${category} exclusion reason`);
  }
  const excluded = new Set([
    ...WATCH_EXCLUSIONS.audit.tables,
    ...WATCH_EXCLUSIONS.auth.tables,
  ]);
  assert.deepEqual([...excluded].sort(), [...EXCLUDED_TABLES].sort(),
    'EXCLUDED_TABLES must match audit and auth categories only');
  for (const table of WATCH_EXCLUSIONS.business.watched) {
    assert.equal(EXCLUDED_TABLES.has(table), false, `${table} must stay watched`);
  }
});

test('denied roles keep business data unchanged and record refusals', async () => {
  const apps = [world.companyApp, world.devApp];
  const failures = [];
  await installProbes(world.companyApp);
  await installProbes(world.devApp);
  try {
    for (const entry of ENTRYPOINTS) {
      const key = keyOf(entry);
      const row = EXPECTED[key];
      const deniedPeople = PEOPLE.filter((person) => {
        const value = row[person];
        return typeof value === 'number' && value >= 400
          && !FIXTURE_DENIED_CELLS.includes(`${key}|${person}`);
      });
      if (!deniedPeople.length) continue;
      if (KEY_AUTHS.has(entry.auth)) await resetAuthFailures(world, entry.auth);
      const plans = [];
      for (const person of deniedPeople) {
        const expected = row[person];
        try {
          const plan = await planFor(world, entry, person, { prepare: false });
          plans.push({ person, expected, plan });
        } catch (error) {
          failures.push(`${key} | ${person} | exp ${expected} | plan error ${error.message}`);
        }
      }
      const lastR2 = new Map();
      for (const { plan } of plans) {
        const r2App = plan.app === 'dev' ? world.devApp : world.companyApp;
        if (!lastR2.has(r2App)) lastR2.set(r2App, await snapshotR2(r2App));
      }
      for (const { person, expected, plan } of plans) {
        await clearProbes(apps);
        const r2App = plan.app === 'dev' ? world.devApp : world.companyApp;
        const beforeR2 = lastR2.get(r2App);
        const response = await sendPlan(plan);
        deniedStatuses.set(`${key}|${person}`, response.status);
        const probe = await readProbes(apps);
        const detail = response.text.slice(0, 140).replace(/\s+/g, ' ');
        let parsed = null;
        try { parsed = JSON.parse(response.text); } catch { /* non-JSON */ }
        if (response.status !== expected) {
          failures.push(`${key} | ${person} | exp ${expected} | act ${response.status} | ${detail}`);
        } else if (![401, 403, 404].includes(expected) && !(expected === 409 && HIDDEN_AS_CONFLICT.includes(key))) {
          failures.push(`${key} | ${person} | exp ${expected} is not a listed refusal`);
        }
        if (probe.mutations.length) {
          failures.push(`${key} | ${person} | business tables changed: ${JSON.stringify(probe.mutations)}`);
        }
        const auditDef = AUTH_AUDIT[entry.auth];
        if (auditDef && response.status === 401) {
          if (auditDef.store === 'access_events') {
            if (probe.access.length !== 1) {
              failures.push(`${key} | ${person} | expected 1 access_events row for 401, got ${probe.access.length}`);
            } else {
              const row = probe.access[0];
              if (row.actor_id !== null) {
                failures.push(`${key} | ${person} | 401 access_events actor ${row.actor_id} != null`);
              }
              if (row.reason_code !== auditDef.reason401) {
                failures.push(`${key} | ${person} | 401 reason ${row.reason_code} != ${auditDef.reason401}`);
              }
              if (auditDef.action && row.action !== auditDef.action) {
                failures.push(`${key} | ${person} | 401 action ${row.action} != ${auditDef.action}`);
              }
              if (auditDef.response === 'json') {
                if (parsed?.code !== auditDef.code401) {
                  failures.push(`${key} | ${person} | 401 code ${parsed?.code} != ${auditDef.code401}`);
                }
                if (!parsed?.correlationId || row.correlation_id !== parsed.correlationId) {
                  failures.push(`${key} | ${person} | 401 correlationId mismatch`);
                }
              } else if (parsed?.status !== '401' || parsed?.detail !== 'Invalid SCIM bearer token'
                || Object.hasOwn(parsed ?? {}, 'correlationId')) {
                failures.push(`${key} | ${person} | SCIM 401 envelope mismatch: ${detail}`);
              }
            }
          } else if (auditDef.store === 'receipts') {
            if (probe.access.length !== 0) {
              failures.push(`${key} | ${person} | external 401 wrote access_events`);
            }
            if (parsed?.code !== auditDef.code401) {
              failures.push(`${key} | ${person} | external 401 code ${parsed?.code} != ${auditDef.code401}`);
            }
            if (!parsed?.correlationId) {
              failures.push(`${key} | ${person} | external 401 correlationId missing`);
            } else {
              const auditApp = plan.app === 'dev' ? world.devApp : world.companyApp;
              const table = receiptTableFor(entry.path);
              const rows = (await auditApp.db.prepare(
                `SELECT client_id, result, correlation_id FROM ${table} WHERE correlation_id = ?`,
              ).bind(parsed.correlationId).all()).results;
              if (rows.length !== 1) {
                failures.push(`${key} | ${person} | external 401 receipt count ${rows.length} in ${table}`);
              } else {
                if (rows[0].result !== 'CLIENT_INVALID') {
                  failures.push(`${key} | ${person} | external 401 receipt result ${rows[0].result}`);
                }
                if (rows[0].client_id !== null) {
                  failures.push(`${key} | ${person} | external 401 receipt client ${rows[0].client_id} != null`);
                }
                if (rows[0].correlation_id !== parsed.correlationId) {
                  failures.push(`${key} | ${person} | external 401 receipt correlation mismatch`);
                }
              }
            }
          }
        }
        if (entry.auth === 'session' && person !== 'none' && [403, 404, 409].includes(response.status)) {
          if (probe.access.length !== 1) {
            failures.push(`${key} | ${person} | expected 1 access_events row, got ${probe.access.length}`);
          } else {
            if (probe.access[0].actor_id !== identityOf(person)) {
              failures.push(`${key} | ${person} | access_events actor ${probe.access[0].actor_id} != ${identityOf(person)}`);
            }
            if (!parsed?.correlationId || probe.access[0].correlation_id !== parsed.correlationId) {
              failures.push(`${key} | ${person} | correlationId mismatch`);
            }
          }
        } else if (entry.auth !== 'none' && [403, 404, 409].includes(response.status)) {
          if (!parsed?.correlationId) {
            failures.push(`${key} | ${person} | refusal correlationId missing`);
          }
        }
        if ([403, 404, 409].includes(response.status)) {
          if (probe.mutations.some((item) => item.tbl === 'operations')) {
            failures.push(`${key} | ${person} | new operations row on denial`);
          }
        }
        const afterR2 = await snapshotR2(r2App);
        if (JSON.stringify(beforeR2) !== JSON.stringify(afterR2)) {
          failures.push(`${key} | ${person} | request changed R2 objects (${plan.app} app): ${JSON.stringify(beforeR2)} -> ${JSON.stringify(afterR2)}`);
        }
        lastR2.set(r2App, afterR2);
      }
    }
  } finally {
    await dropProbes(world.companyApp);
    await dropProbes(world.devApp);
  }
  printFailures('denied roles', failures);
});

test('allowed roles succeed at the expected status', async () => {
  const failures = [];
  for (const entry of ENTRYPOINTS) {
    if (['none', 'local-login', 'oidc'].includes(entry.auth)) continue;
    const key = keyOf(entry);
    if (FIXTURE_SUCCESS_ENTRIES.includes(key)) continue;
    const row = EXPECTED[key];
    for (const person of PEOPLE) {
      const expected = row[person];
      if (typeof expected === 'number' && expected < 400) {
        let response;
        try {
          response = await sendAs(world, entry, person, { prepare: true });
        } catch (error) {
          failures.push(`${key} | ${person} | exp ${expected} | error ${error.message}`);
          continue;
        }
        if (response.status !== expected) {
          const detail = response.text.slice(0, 140).replace(/\s+/g, ' ');
          failures.push(`${key} | ${person} | exp ${expected} | act ${response.status} | ${detail}`);
        }
      }
    }
  }
  printFailures('allowed roles', failures);
});

test('forged identity headers do not change denied responses', async () => {
  const failures = [];
  const cases = [];
  for (const entry of ENTRYPOINTS) {
    if (entry.auth !== 'session') continue;
    const key = keyOf(entry);
    const row = EXPECTED[key];
    for (const person of PEOPLE) {
      const value = row[person];
      if (typeof value !== 'number' || value < 400) continue;
      cases.push({ entry, key, person, expected: value });
    }
  }
  for (const item of cases) {
    const { entry, key, person, expected } = item;
    const baselineKey = `${key}|${person}`;
    let baseline = deniedStatuses.get(baselineKey);
    if (baseline === undefined) {
      const normal = await sendAs(world, entry, person, { prepare: false });
      baseline = normal.status;
    }
    let response;
    try {
      response = await sendAs(world, entry, person, { prepare: false, claims: true });
    } catch (error) {
      failures.push(`${key} | ${person} | forged headers error ${error.message}`);
      continue;
    }
    if (response.status !== baseline) {
      failures.push(`${key} | ${person} | forged headers changed ${baseline} -> ${response.status} (exp ${expected})`);
    }
  }
  printFailures('forged identity headers', failures);
});

test('dedicated keys reject invalid variants and cannot enter screen routes', async () => {
  const failures = [];
  const apps = [world.companyApp, world.devApp];
  const origin = world.companyOrigin;
  const userCookie = world.cookies.company.admin;
  const devOrigin = world.devOrigin;
  const devAdminCookie = world.cookies.dev.admin;
  const adminEmail = (await world.devApp.db.prepare(
    "SELECT email FROM users WHERE id='admin'").first()).email;
  const issueAssertion = async (nonce, extra = {}) => {
    const response = await requestViaHttp(devOrigin, 'POST', '/api/v1/integrations/idp/assertions', {
      origin: devOrigin, cookie: devAdminCookie, 'content-type': 'application/json',
      'idempotency-key': randomUUID(),
    }, JSON.stringify({
      subject: 'role-fixture', email: adminEmail, displayName: 'Role Fixture',
      audience: 'surf-local', nonce, redirectUri: 'http://localhost:8794/callback', ttlSeconds: 300, ...extra,
    }), world.keepAlive);
    if (response.status !== 201) throw new Error(`issue assertion: ${response.status} ${response.text}`);
    return JSON.parse(response.text).assertion;
  };
  const expiredNonce = 'expired-' + randomUUID();
  const expiredAssertion = await issueAssertion(expiredNonce);
  await world.devApp.db.prepare(`UPDATE integration_idp_assertions SET expires_at=unixepoch()-10
    WHERE id=(SELECT id FROM integration_idp_assertions ORDER BY created_at DESC LIMIT 1)`).run();
  const wrongNonce = 'wrong-nonce-' + randomUUID();
  const wrongNonceAssertion = await issueAssertion(wrongNonce, { nonce: wrongNonce });
  const replayNonce = 'replay-' + randomUUID();
  const replayAssertion = await issueAssertion(replayNonce);
  const beforeSnapshots = await Promise.all(apps.map((app) => snapshotTables(app, EXCLUDED_TABLES)));
  const keyCases = [
    {
      auth: 'scim-key', method: 'GET', path: '/api/v1/scim/v2/ServiceProviderConfig',
      valid: KEYS.scim, wrong: 'x'.repeat(32), expired: KEYS.scimExpired,
      headers: {}, body: undefined,
      screen: [['GET', '/api/v1/me', 401], ['GET', '/api/v1/tickets', 401], ['POST', '/api/v1/tickets', 401]],
    },
    {
      auth: 'scheduler-key', method: 'POST', path: '/api/v1/scheduled/draflow',
      valid: KEYS.scheduler, wrong: 'surf_job_v1_' + 'f'.repeat(64), expired: KEYS.schedulerExpired,
      headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-surf-runner-company': 'alpha' },
      body: '{}',
      screen: [['GET', '/api/v1/me', 403], ['GET', '/api/v1/tickets', 403], ['POST', '/api/v1/tickets', 403]],
    },
    {
      auth: 'monitor-key', method: 'GET', path: '/api/v1/monitoring/status',
      valid: KEYS.monitor, wrong: 'surf_mon_v1_' + 'f'.repeat(64), expired: KEYS.monitorExpired,
      headers: { 'x-surf-runner-company': 'alpha' }, body: undefined,
      screen: [['GET', '/api/v1/me', 403], ['GET', '/api/v1/tickets', 403], ['POST', '/api/v1/tickets', 403]],
    },
    {
      auth: 'report-key', method: 'GET', path: '/api/v1/external/summary',
      valid: KEYS.report, wrong: 'f'.repeat(64), expired: KEYS.reportExpired,
      headers: {}, body: undefined,
      screen: [['GET', '/api/v1/me', 401], ['GET', '/api/v1/tickets', 401], ['POST', '/api/v1/tickets', 401]],
    },
    {
      auth: 'external-key', method: 'GET', path: '/api/v1/external/incidents',
      valid: KEYS.external, wrong: 'surf_ext_v1_' + 'f'.repeat(64), expired: KEYS.externalExpired,
      headers: {}, body: undefined,
      screen: [['GET', '/api/v1/me', 403], ['GET', '/api/v1/tickets', 403], ['POST', '/api/v1/tickets', 403]],
    },
  ];
  const attemptAudit = {
    'scim-key': { scim: true },
    'scheduler-key': { code: 'SCHEDULER_AUTH_INVALID', action: 'scheduler.auth', reason: 'SCHEDULER_AUTH_INVALID' },
    'monitor-key': { code: 'MONITOR_AUTH_INVALID', action: 'monitor.auth', reason: 'MONITOR_AUTH_INVALID' },
    'report-key': { code: 'CLIENT_INVALID', action: 'external', reason: 'CLIENT_INVALID' },
    'external-key': {
      code: 'CLIENT_INVALID', table: 'surf_case_reads', result: 'CLIENT_INVALID',
      failedAuth: true, accessEvents: false,
    },
  };
  const screenAudit = {
    'scim-key': { code: 'AUTH_REQUIRED', reason: 'AUTH_REQUIRED' },
    'scheduler-key': { code: 'FORBIDDEN', reason: 'FORBIDDEN' },
    'monitor-key': { code: 'FORBIDDEN', reason: 'FORBIDDEN' },
    'report-key': { code: 'AUTH_REQUIRED', reason: 'AUTH_REQUIRED' },
    'external-key': { code: 'FORBIDDEN', reason: 'FORBIDDEN' },
  };
  for (const item of keyCases) {
    const baseHeaders = { ...item.headers };
    const attempt = async (label, headers, expected, body = item.body) => {
      await resetAuthFailures(world, item.auth);
      const clean = { ...headers };
      for (const key of Object.keys(clean)) if (clean[key] === undefined) delete clean[key];
      const beforeAccess = item.auth === 'scim-key'
        ? (await world.companyApp.db.prepare('SELECT count(*) AS n FROM access_events').first()).n : null;
      const response = await requestViaHttp(origin, item.method, item.path, clean, body, world.keepAlive);
      const fullLabel = `${item.auth} ${label}`;
      if (response.status !== expected) {
        failures.push(`${fullLabel} | exp ${expected} | act ${response.status} | ${response.text.slice(0, 90)}`);
      }
      await verifyAudit(world.companyApp, fullLabel, response, attemptAudit[item.auth], failures, beforeAccess);
    };
    await attempt('missing key', baseHeaders, 401);
    await attempt('wrong key', { ...baseHeaders, authorization: 'Bearer ' + item.wrong }, 401);
    await attempt('expired key', { ...baseHeaders, authorization: 'Bearer ' + item.expired }, 401);
    await attempt('valid key with cookie', {
      ...baseHeaders, authorization: 'Bearer ' + item.valid, cookie: userCookie,
    }, 401);
    if (item.auth === 'scheduler-key' || item.auth === 'monitor-key') {
      await attempt('valid key without runner company', {
        ...item.headers, 'x-surf-runner-company': undefined, authorization: 'Bearer ' + item.valid,
      }, 401);
      await attempt('valid key with wrong runner company', {
        ...item.headers, 'x-surf-runner-company': 'beta', authorization: 'Bearer ' + item.valid,
      }, 401);
    }
    for (const [method, path, expected] of item.screen) {
      const headers = {
        authorization: 'Bearer ' + item.valid,
        ...(item.auth === 'scheduler-key' || item.auth === 'monitor-key'
          ? { 'x-surf-runner-company': 'alpha' } : {}),
        ...(method === 'POST'
          ? { origin, 'content-type': 'application/json', 'idempotency-key': randomUUID() } : {}),
      };
      const body = method === 'POST'
        ? JSON.stringify({ title: 'key screen probe', description: 'key screen probe', category: 'other', impact: 2, urgency: 2 })
        : undefined;
      const response = await requestViaHttp(origin, method, path, headers, body, world.keepAlive);
      const label = `${item.auth} screen ${method} ${path}`;
      if (response.status !== expected) {
        failures.push(`${label} | exp ${expected} | act ${response.status}`);
      }
      await verifyAudit(world.companyApp, label, response, screenAudit[item.auth], failures);
    }
  }
  // Cross-purpose keys and scopes outside the client grant.
  const cross = async (label, method, path, headers, expected, body = undefined, auth = null, audit = null) => {
    if (auth) await resetAuthFailures(world, auth);
    const clean = { ...headers };
    for (const key of Object.keys(clean)) if (clean[key] === undefined) delete clean[key];
    const response = await requestViaHttp(origin, method, path, clean, body, world.keepAlive);
    if (response.status !== expected) {
      failures.push(`${label} | exp ${expected} | act ${response.status} | ${response.text.slice(0, 90)}`);
    }
    if (audit) await verifyAudit(world.companyApp, label, response, audit, failures);
  };
  await cross('scheduler key on monitor path', 'GET', '/api/v1/monitoring/status',
    { authorization: 'Bearer ' + KEYS.scheduler }, 403, undefined, null,
    { code: 'FORBIDDEN', action: 'monitoring', reason: 'FORBIDDEN' });
  await cross('monitor key on scheduled path', 'POST', '/api/v1/scheduled/draflow',
    { authorization: 'Bearer ' + KEYS.monitor, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
    403, '{}', null, { code: 'FORBIDDEN', action: 'scheduled', reason: 'FORBIDDEN' });
  await cross('scim key on external path', 'GET', '/api/v1/external/incidents',
    { authorization: 'Bearer ' + KEYS.scim }, 401, undefined, 'external-key',
    { code: 'CLIENT_INVALID', table: 'surf_case_reads', result: 'CLIENT_INVALID', failedAuth: true, accessEvents: false });
  await cross('report key on monitor path', 'GET', '/api/v1/monitoring/status',
    { authorization: 'Bearer ' + KEYS.report }, 401, undefined, 'monitor-key',
    { code: 'MONITOR_AUTH_INVALID', action: 'monitor.auth', reason: 'MONITOR_AUTH_INVALID' });
  await cross('monitor key on report path', 'GET', '/api/v1/external/summary',
    { authorization: 'Bearer ' + KEYS.monitor }, 403, undefined, 'report-key',
    { code: 'FORBIDDEN', action: 'external', reason: 'FORBIDDEN' });
  await cross('external narrow key on requests', 'GET', '/api/v1/external/requests',
    { authorization: 'Bearer ' + KEYS.externalNarrow }, 403, undefined, 'external-key',
    { code: 'FORBIDDEN', table: 'surf_case_reads', result: 'FORBIDDEN', accessEvents: true, action: 'external', reason: 'FORBIDDEN' });
  await cross('external key outside group', 'GET', `/api/v1/external/incidents/${world.ids.platformTicket}`,
    { authorization: 'Bearer ' + KEYS.external }, 404, undefined, 'external-key',
    { code: 'NOT_FOUND', table: 'surf_case_reads', result: 'NOT_FOUND', accessEvents: true, action: 'external', reason: 'NOT_FOUND' });

  // Signed chat events: missing, wrong secret, wrong source, tampered, expired, screen cookie.
  const chatEvent = chatMessage('slack', { id: 'evt-' + randomUUID(), user: 'U1', text: 'x' });
  const chatRaw = JSON.stringify(chatEvent);
  const postChat = async (label, headers, body, expected, code = undefined) => {
    const response = await requestViaHttp(devOrigin, 'POST', '/api/v1/integrations/slack/events',
      { 'content-type': 'application/json', ...headers }, body, world.keepAlive);
    let parsed = null;
    try { parsed = JSON.parse(response.text); } catch { /* fixed error */ }
    if (response.status !== expected || (code && parsed?.code !== code)) {
      failures.push(`chat-signature ${label} | exp ${expected}${code ? ' ' + code : ''} | act ${response.status} ${parsed?.code ?? ''}`);
    }
    if (expected === 401 && code) {
      await verifyAudit(world.devApp, `chat-signature ${label}`, response,
        { code, action: 'integrations', reason: code }, failures);
    }
  };
  await postChat('missing signature', {}, chatRaw, 401, 'CHAT_SIGNATURE_INVALID');
  await postChat('wrong secret', signChatEvent('wrong-secret', 'slack', chatRaw), chatRaw, 401, 'CHAT_SIGNATURE_INVALID');
  const teamsEvent = chatMessage('teams', { id: 'evt-' + randomUUID(), user: 'U1', text: 'x' });
  const teamsRaw = JSON.stringify(teamsEvent);
  const slackSig = signChatEvent(KEYS.chat, 'slack', teamsRaw);
  const crossResponse = await requestViaHttp(devOrigin, 'POST', '/api/v1/integrations/teams/events', {
    'content-type': 'application/json',
    'x-teams-signature': slackSig['x-slack-signature'],
    'x-teams-request-timestamp': slackSig['x-slack-request-timestamp'],
  }, teamsRaw, world.keepAlive);
  if (crossResponse.status !== 401) failures.push(`chat-signature wrong source | exp 401 | act ${crossResponse.status}`);
  await verifyAudit(world.devApp, 'chat-signature wrong source', crossResponse,
    { code: 'CHAT_SIGNATURE_INVALID', action: 'integrations', reason: 'CHAT_SIGNATURE_INVALID' }, failures);
  await postChat('tampered body', signChatEvent(KEYS.chat, 'slack', chatRaw),
    chatRaw.replace('"x"', '"y"'), 401, 'CHAT_SIGNATURE_INVALID');
  const staleStamp = Math.floor(Date.now() / 1000) - 301;
  await postChat('expired timestamp', signChatEvent(KEYS.chat, 'slack', chatRaw, staleStamp),
    chatRaw, 401, 'CHAT_TIMESTAMP_EXPIRED');
  await postChat('screen cookie only', { cookie: devAdminCookie }, chatRaw, 401, 'CHAT_SIGNATURE_INVALID');
  const chatOnScreen = await requestViaHttp(devOrigin, 'GET', '/api/v1/me',
    signChatEvent(KEYS.chat, 'slack', chatRaw), undefined, world.keepAlive);
  if (chatOnScreen.status !== 401) {
    failures.push(`chat-signature on screen | exp 401 | act ${chatOnScreen.status}`);
  }
  await verifyAudit(world.devApp, 'chat-signature on screen', chatOnScreen,
    { code: 'AUTH_REQUIRED', action: 'me', reason: 'AUTH_REQUIRED' }, failures);

  // Mock IdP assertions and integration sessions: missing, wrong, expired,
  // replayed, revoked, and screen-session-only attempts are rejected.
  const exchange = async (label, body, expected) => {
    const response = await requestViaHttp(devOrigin, 'POST', '/api/v1/integrations/idp/exchange', {
      origin: devOrigin, 'content-type': 'application/json',
    }, JSON.stringify(body), world.keepAlive);
    if (response.status !== expected) {
      failures.push(`mock-idp ${label} | exp ${expected} | act ${response.status} | ${response.text.slice(0, 80)}`);
    }
    if (expected === 401) {
      await verifyAudit(world.devApp, `mock-idp ${label}`, response,
        { code: 'IDP_ASSERTION_INVALID', action: 'integrations', reason: 'IDP_ASSERTION_INVALID' }, failures);
    }
    return response;
  };
  const exchangeBody = (assertion, nonce) => ({
    assertion, nonce, redirectUri: 'http://localhost:8794/callback', audience: 'surf-local',
  });
  await exchange('invalid assertion', exchangeBody('invalid.assertion', 'nonce-12345678'), 401);
  await exchange('expired assertion', exchangeBody(expiredAssertion, expiredNonce), 401);
  await exchange('wrong nonce', exchangeBody(wrongNonceAssertion, 'different-nonce'), 401);
  const firstExchange = await exchange('first exchange', exchangeBody(replayAssertion, replayNonce), 200);
  await exchange('replayed assertion', exchangeBody(replayAssertion, replayNonce), 401);
  const setCookie = firstExchange.headers['set-cookie'];
  const sessionCookieValue = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  const integrationCookie = typeof sessionCookieValue === 'string' ? sessionCookieValue.split(';')[0] : '';
  const devSession = await requestViaHttp(devOrigin, 'GET', '/api/v1/integrations/idp/session', {
    cookie: devAdminCookie,
  }, undefined, world.keepAlive);
  if (devSession.status !== 401) failures.push(`mock-idp screen cookie only session | exp 401 | act ${devSession.status}`);
  await verifyAudit(world.devApp, 'mock-idp screen cookie only session', devSession,
    { code: 'AUTH_REQUIRED', action: 'integrations', reason: 'AUTH_REQUIRED' }, failures);
  const bogusIdp = await requestViaHttp(devOrigin, 'GET', '/api/v1/integrations/idp/session', {
    cookie: 'surf_integration_session=' + 'a'.repeat(48),
  }, undefined, world.keepAlive);
  if (bogusIdp.status !== 401) failures.push(`mock-idp bogus session | exp 401 | act ${bogusIdp.status}`);
  await verifyAudit(world.devApp, 'mock-idp bogus session', bogusIdp,
    { code: 'AUTH_REQUIRED', action: 'integrations', reason: 'AUTH_REQUIRED' }, failures);
  const revokeNoToken = await requestViaHttp(devOrigin, 'POST', '/api/v1/integrations/idp/revoke', {
    origin: devOrigin, cookie: devAdminCookie,
  }, undefined, world.keepAlive);
  if (revokeNoToken.status !== 401) failures.push(`mock-idp revoke screen cookie only | exp 401 | act ${revokeNoToken.status}`);
  await verifyAudit(world.devApp, 'mock-idp revoke screen cookie only', revokeNoToken,
    { code: 'AUTH_REQUIRED', action: 'integrations', reason: 'AUTH_REQUIRED' }, failures);
  if (integrationCookie) {
    const validSession = await requestViaHttp(devOrigin, 'GET', '/api/v1/integrations/idp/session', {
      cookie: integrationCookie,
    }, undefined, world.keepAlive);
    if (validSession.status !== 200) failures.push(`mock-idp issued session | exp 200 | act ${validSession.status}`);
    const onScreen = await requestViaHttp(devOrigin, 'GET', '/api/v1/me', {
      cookie: integrationCookie,
    }, undefined, world.keepAlive);
    if (onScreen.status !== 401) failures.push(`mock-idp session on screen | exp 401 | act ${onScreen.status}`);
    await verifyAudit(world.devApp, 'mock-idp session on screen', onScreen,
      { code: 'AUTH_REQUIRED', action: 'me', reason: 'AUTH_REQUIRED' }, failures);
    const revoked = await requestViaHttp(devOrigin, 'POST', '/api/v1/integrations/idp/revoke', {
      origin: devOrigin, cookie: integrationCookie,
    }, undefined, world.keepAlive);
    if (revoked.status !== 200) failures.push(`mock-idp revoke | exp 200 | act ${revoked.status}`);
    const afterRevoke = await requestViaHttp(devOrigin, 'GET', '/api/v1/integrations/idp/session', {
      cookie: integrationCookie,
    }, undefined, world.keepAlive);
    if (afterRevoke.status !== 401) failures.push(`mock-idp revoked session | exp 401 | act ${afterRevoke.status}`);
    await verifyAudit(world.devApp, 'mock-idp revoked session', afterRevoke,
      { code: 'AUTH_REQUIRED', action: 'integrations', reason: 'AUTH_REQUIRED' }, failures);
  } else {
    failures.push('mock-idp first exchange did not issue a session cookie');
  }

  const afterSnapshots = await Promise.all(apps.map((app) => snapshotTables(app, EXCLUDED_TABLES)));
  if (JSON.stringify(beforeSnapshots) !== JSON.stringify(afterSnapshots)) {
    failures.push('dedicated key rejection tests changed business tables');
  }
  printFailures('dedicated keys', failures);
});

test('none, local-login and oidc entries are reachable without business data', async () => {
  const failures = [];
  const entries = ENTRYPOINTS.filter((entry) => ['none', 'local-login', 'oidc'].includes(entry.auth));
  const before = await snapshotTables(world.companyApp, EXCLUDED_TABLES);
  for (const entry of entries) {
    const key = keyOf(entry);
    for (const person of PEOPLE) {
      const expected = EXPECTED[key][person];
      let response;
      if (person === 'none') {
        response = await sendAs(world, entry, person, {
          prepare: true,
          override: { headers: { cookie: undefined } },
        });
      } else if (key === 'POST /api/v1/local/login') {
        const fresh = await world.login(person, 'company');
        response = await sendAs(world, entry, person, {
          prepare: true,
          override: { headers: { cookie: fresh } },
        });
        // Logging in replaces the session token; restore the cached cookie.
        world.cookies.company[person] = await world.login(person, 'company');
      } else {
        response = await sendAs(world, entry, person, { prepare: true });
      }
      if (response.status !== expected) {
        failures.push(`${key} | ${person} | exp ${expected} | act ${response.status} | ${response.text.slice(0, 90)}`);
      }
      for (const leaked of [
        world.ids.ticket, world.ids.request, world.ids.policy, world.ids.asset,
        '社内 VPN に接続できない',
      ]) {
        if (response.text.includes(leaked)) failures.push(`${key} | ${person} | leaked business data ${leaked}`);
      }
    }
  }
  const after = await snapshotTables(world.companyApp, EXCLUDED_TABLES);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    failures.push('none/local-login/oidc requests changed business tables');
  }
  printFailures('public auth entries', failures);
});

test('parallel and reordered requests stay independent', async () => {
  const failures = [];
  const selected = new Map(ENTRYPOINTS.map((entry) => [keyOf(entry), entry]));
  const keys = [
    'GET /api/v1/me', 'GET /api/v1/tickets', 'GET /api/v1/requests',
    'GET /api/v1/tickets/{uuid}', 'GET /api/v1/policies/options',
    'GET /api/v1/reports/monitor', 'GET /api/v1/assets', 'GET /api/v1/health',
  ];
  const cases = [];
  for (const key of keys) {
    const entry = selected.get(key);
    assert.ok(entry, `missing parallel fixture entry ${key}`);
    for (const person of PEOPLE) cases.push({ key, entry, person });
  }
  const run = (ordered) => mapPool(ordered, 3, async ({ key, entry, person }) => {
    const expected = EXPECTED[key][person];
    const response = await sendAs(world, entry, person, { prepare: true });
    return { key, person, expected, status: response.status };
  });
  const first = await run(cases);
  const second = await run([...cases].reverse());
  const map = (items) => new Map(items.map((item) => [`${item.key}|${item.person}`, item]));
  const left = map(first);
  const right = map(second);
  for (const [id, item] of left) {
    const other = right.get(id);
    if (item.status !== item.expected) {
      failures.push(`${id} | exp ${item.expected} | act ${item.status}`);
    }
    if (!other || other.status !== item.status) {
      failures.push(`${id} | order changed ${item.status} -> ${other?.status}`);
    }
  }
  printFailures('parallel order', failures);
});
