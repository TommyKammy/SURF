import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  createWorld, loadEntrypoints, mapPool, requestViaHttp, resetAuthFailures,
  snapshotTables, EXCLUDED_TABLES, KEYS,
} from './entrypoint-roles.support.mjs';
import { EXPECTED, HIDDEN_AS_CONFLICT, PEOPLE, UNPROVEN_REASONS } from './entrypoint-roles.expected.mjs';
import { planFor, sendAs } from './entrypoint-roles.plans.mjs';
import { chatMessage, signChatEvent } from '../local/chat-signature.mjs';

const { ENTRYPOINTS } = await loadEntrypoints();
const KEY_AUTHS = new Set(['scim-key', 'scheduler-key', 'monitor-key', 'report-key', 'external-key']);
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
      `SELECT actor_id,action,reason_code FROM ${PROBE_ACCESS} ORDER BY seq`).all()).results)),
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

  let unprovenCells = 0;
  const unprovenKeys = new Set();
  for (const [key, row] of Object.entries(EXPECTED)) {
    for (const person of PEOPLE) {
      assert.ok(Object.hasOwn(row, person), `${key} missing person ${person}`);
      const value = row[person];
      if (value === 'UNPROVEN') {
        unprovenCells += 1;
        unprovenKeys.add(key);
        assert.equal(row.none === 'UNPROVEN', false, `${key} cannot mark none as UNPROVEN`);
        assert.ok(UNPROVEN_REASONS[key]?.length >= 20, `${key} needs a concrete UNPROVEN reason`);
      } else {
        assert.equal(typeof value, 'number', `${key} ${person} must be a number or UNPROVEN`);
        assert.ok(value >= 100 && value <= 599, `${key} ${person} invalid status ${value}`);
      }
    }
    const extra = Object.keys(row).filter((name) => !PEOPLE.includes(name) && name !== 'scope');
    assert.deepEqual(extra, [], `${key} has unexpected keys`);
    if ('scope' in row) assert.equal(typeof row.scope, 'boolean', `${key} scope must be boolean`);
  }
  assert.ok(unprovenCells < 20, `UNPROVEN cells must stay below 20 (found ${unprovenCells})`);
  assert.deepEqual(
    [...unprovenKeys].sort(),
    Object.keys(UNPROVEN_REASONS).sort(),
    'UNPROVEN_REASONS must match entries containing UNPROVEN',
  );
  assert.ok(unprovenCells > 0, 'sanity: UNPROVEN entries are explicit');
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
        return typeof value === 'number' && value >= 400;
      });
      if (!deniedPeople.length) continue;
      if (KEY_AUTHS.has(entry.auth)) await resetAuthFailures(world, entry.auth);
      for (const person of deniedPeople) {
        const expected = row[person];
        let plan;
        try {
          plan = await planFor(world, entry, person, { prepare: false });
        } catch (error) {
          failures.push(`${key} | ${person} | exp ${expected} | plan error ${error.message}`);
          continue;
        }
        await clearProbes(apps);
        const response = await sendPlan(plan);
        deniedStatuses.set(`${key}|${person}`, response.status);
        const probe = await readProbes(apps);
        const detail = response.text.slice(0, 140).replace(/\s+/g, ' ');
        if (response.status !== expected) {
          failures.push(`${key} | ${person} | exp ${expected} | act ${response.status} | ${detail}`);
        } else if (![401, 403, 404].includes(expected) && !(expected === 409 && HIDDEN_AS_CONFLICT.includes(key))) {
          failures.push(`${key} | ${person} | exp ${expected} is not a listed refusal`);
        }
        if (probe.mutations.length) {
          failures.push(`${key} | ${person} | business tables changed: ${JSON.stringify(probe.mutations)}`);
        }
        if (entry.auth !== 'none' && person !== 'none' && [403, 404, 409].includes(response.status)) {
          if (probe.access.length !== 1) {
            failures.push(`${key} | ${person} | expected 1 access_events row, got ${probe.access.length}`);
          } else if (probe.access[0].actor_id !== identityOf(person)) {
            failures.push(`${key} | ${person} | access_events actor ${probe.access[0].actor_id} != ${identityOf(person)}`);
          }
        }
        if ([403, 404, 409].includes(response.status)) {
          if (probe.mutations.some((item) => item.tbl === 'operations')) {
            failures.push(`${key} | ${person} | new operations row on denial`);
          }
        }
      }
    }
  } finally {
    await dropProbes(world.companyApp);
    await dropProbes(world.devApp);
  }
  printFailures('denied roles', failures);
});

test('allowed roles succeed or stay non-denied UNPROVEN cells', async () => {
  const failures = [];
  for (const entry of ENTRYPOINTS) {
    if (['none', 'local-login', 'oidc'].includes(entry.auth)) continue;
    const key = keyOf(entry);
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
        if (!(response.status >= 200 && response.status < 400)) {
          const detail = response.text.slice(0, 140).replace(/\s+/g, ' ');
          failures.push(`${key} | ${person} | exp 2xx/3xx (${expected}) | act ${response.status} | ${detail}`);
        }
      } else if (expected === 'UNPROVEN') {
        if (!UNPROVEN_REASONS[key]) {
          failures.push(`${key} | ${person} | UNPROVEN reason missing`);
          continue;
        }
        let response;
        try {
          response = await sendAs(world, entry, person, { prepare: true });
        } catch (error) {
          failures.push(`${key} | ${person} | UNPROVEN | error ${error.message}`);
          continue;
        }
        if ([401, 403, 404].includes(response.status)) {
          const detail = response.text.slice(0, 140).replace(/\s+/g, ' ');
          failures.push(`${key} | ${person} | UNPROVEN must not be denied | act ${response.status} | ${detail}`);
        }
      }
    }
  }
  printFailures('allowed roles', failures);
});

test('a hidden target and a missing target get the same refusal', async () => {
  const failures = [];
  const shape = ({ status, text }) => {
    const { correlationId, ...rest } = JSON.parse(text);
    assert.ok(correlationId);
    return JSON.stringify({ status, ...rest });
  };
  for (const key of HIDDEN_AS_CONFLICT) {
    const entry = ENTRYPOINTS.find((item) => keyOf(item) === key);
    for (const person of PEOPLE.filter((who) => EXPECTED[key][who] === 409)) {
      const hidden = await planFor(world, entry, person, { prepare: false });
      const missing = await planFor(world, entry, person, { prepare: false });
      if (key.includes('{uuid}')) {
        assert.ok(missing.path.includes(world.ids.ticket), `${key} must aim at an existing ticket`);
        missing.path = missing.path.replace(world.ids.ticket, randomUUID());
      } else missing.body = JSON.stringify({ ...JSON.parse(missing.body), id: randomUUID() });
      const [left, right] = [shape(await sendPlan(hidden)), shape(await sendPlan(missing))];
      if (left !== right) failures.push(`${key} | ${person} | hidden ${left} | missing ${right}`);
    }
  }
  printFailures('hidden targets', failures);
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
      if (value === 'UNPROVEN' || typeof value !== 'number' || value < 400) continue;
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

test('scope lists do not include other people’s target IDs', async () => {
  const failures = [];
  const sentinelTitle = 'SENTINEL-OTHER-' + randomUUID();
  const createdRequest = await world.api('other', 'POST', '/api/v1/requests', {
    body: {
      itemId: 'pc-loan', revision: 1,
      answers: { model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: 'sentinel' },
    },
  });
  assert.equal(createdRequest.status, 201, `scope sentinel request: ${createdRequest.text}`);
  const otherRequestId = JSON.parse(createdRequest.text).targetId;
  const createdTicket = await world.api('other', 'POST', '/api/v1/tickets', {
    body: {
      title: sentinelTitle, description: 'sentinel other ticket', topic: 'network',
      impact: 2, urgency: 2, intakeVersion: '1',
    },
  });
  assert.equal(createdTicket.status, 201, `scope sentinel ticket: ${createdTicket.text}`);
  const otherTicketId = JSON.parse(createdTicket.text).targetId;
  const owner = {
    ids: [world.ids.request, world.ids.ticket],
    title: '社内 VPN に接続できない',
  };
  const other = { ids: [otherRequestId, otherTicketId], title: sentinelTitle };
  const platform = { ids: [world.ids.platformTicket], title: '社内 DNS の設定を確認' };
  const helpdesk = { ids: [world.ids.ticket], title: '社内 VPN に接続できない' };

  for (const entry of ENTRYPOINTS) {
    const key = keyOf(entry);
    const row = EXPECTED[key];
    if (!row.scope) continue;
    assert.equal(entry.method, 'GET', `${key} scope must be a read list`);
    for (const person of PEOPLE) {
      const expected = row[person];
      if (typeof expected !== 'number' || expected >= 400) continue;
      let response;
      try {
        response = await sendAs(world, entry, person, { prepare: true });
      } catch (error) {
        failures.push(`${key} | ${person} | scope error ${error.message}`);
        continue;
      }
      if (!(response.status >= 200 && response.status < 400)) {
        failures.push(`${key} | ${person} | scope status ${response.status}`);
        continue;
      }
      const forbidden = person === 'owner' ? other
        : person === 'other' ? owner
          : person === 'agent' ? platform
            : person === 'outsider' ? helpdesk
              : null;
      if (!forbidden) continue;
      for (const visible of [forbidden.title, ...forbidden.ids]) {
        if (visible && response.text.includes(visible)) {
          failures.push(`${key} | ${person} | scope leaked ${visible}`);
        }
      }
    }
  }
  printFailures('scope lists', failures);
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
  for (const item of keyCases) {
    const baseHeaders = { ...item.headers };
    const attempt = async (label, headers, expected, body = item.body) => {
      await resetAuthFailures(world, item.auth);
      const clean = { ...headers };
      for (const key of Object.keys(clean)) if (clean[key] === undefined) delete clean[key];
      const response = await requestViaHttp(origin, item.method, item.path, clean, body, world.keepAlive);
      if (response.status !== expected) {
        failures.push(`${item.auth} ${label} | exp ${expected} | act ${response.status} | ${response.text.slice(0, 90)}`);
      }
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
      if (response.status !== expected) {
        failures.push(`${item.auth} screen ${method} ${path} | exp ${expected} | act ${response.status}`);
      }
    }
  }
  // Cross-purpose keys and scopes outside the client grant.
  const cross = async (label, method, path, headers, expected, body = undefined, auth = null) => {
    if (auth) await resetAuthFailures(world, auth);
    const clean = { ...headers };
    for (const key of Object.keys(clean)) if (clean[key] === undefined) delete clean[key];
    const response = await requestViaHttp(origin, method, path, clean, body, world.keepAlive);
    if (response.status !== expected) {
      failures.push(`${label} | exp ${expected} | act ${response.status} | ${response.text.slice(0, 90)}`);
    }
  };
  await cross('scheduler key on monitor path', 'GET', '/api/v1/monitoring/status',
    { authorization: 'Bearer ' + KEYS.scheduler }, 403);
  await cross('monitor key on scheduled path', 'POST', '/api/v1/scheduled/draflow',
    { authorization: 'Bearer ' + KEYS.monitor, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
    403, '{}');
  await cross('scim key on external path', 'GET', '/api/v1/external/incidents',
    { authorization: 'Bearer ' + KEYS.scim }, 401, undefined, 'external-key');
  await cross('report key on monitor path', 'GET', '/api/v1/monitoring/status',
    { authorization: 'Bearer ' + KEYS.report }, 401, undefined, 'monitor-key');
  await cross('monitor key on report path', 'GET', '/api/v1/external/summary',
    { authorization: 'Bearer ' + KEYS.monitor }, 403, undefined, 'report-key');
  await cross('external narrow key on requests', 'GET', '/api/v1/external/requests',
    { authorization: 'Bearer ' + KEYS.externalNarrow }, 403, undefined, 'external-key');
  await cross('external key outside group', 'GET', `/api/v1/external/incidents/${world.ids.platformTicket}`,
    { authorization: 'Bearer ' + KEYS.external }, 404, undefined, 'external-key');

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

  // Mock IdP assertions and integration sessions: missing, wrong, expired,
  // replayed, revoked, and screen-session-only attempts are rejected.
  const exchange = async (label, body, expected) => {
    const response = await requestViaHttp(devOrigin, 'POST', '/api/v1/integrations/idp/exchange', {
      origin: devOrigin, 'content-type': 'application/json',
    }, JSON.stringify(body), world.keepAlive);
    if (response.status !== expected) {
      failures.push(`mock-idp ${label} | exp ${expected} | act ${response.status} | ${response.text.slice(0, 80)}`);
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
  const bogusIdp = await requestViaHttp(devOrigin, 'GET', '/api/v1/integrations/idp/session', {
    cookie: 'surf_integration_session=' + 'a'.repeat(48),
  }, undefined, world.keepAlive);
  if (bogusIdp.status !== 401) failures.push(`mock-idp bogus session | exp 401 | act ${bogusIdp.status}`);
  const revokeNoToken = await requestViaHttp(devOrigin, 'POST', '/api/v1/integrations/idp/revoke', {
    origin: devOrigin, cookie: devAdminCookie,
  }, undefined, world.keepAlive);
  if (revokeNoToken.status !== 401) failures.push(`mock-idp revoke screen cookie only | exp 401 | act ${revokeNoToken.status}`);
  if (integrationCookie) {
    const validSession = await requestViaHttp(devOrigin, 'GET', '/api/v1/integrations/idp/session', {
      cookie: integrationCookie,
    }, undefined, world.keepAlive);
    if (validSession.status !== 200) failures.push(`mock-idp issued session | exp 200 | act ${validSession.status}`);
    const onScreen = await requestViaHttp(devOrigin, 'GET', '/api/v1/me', {
      cookie: integrationCookie,
    }, undefined, world.keepAlive);
    if (onScreen.status !== 401) failures.push(`mock-idp session on screen | exp 401 | act ${onScreen.status}`);
    const revoked = await requestViaHttp(devOrigin, 'POST', '/api/v1/integrations/idp/revoke', {
      origin: devOrigin, cookie: integrationCookie,
    }, undefined, world.keepAlive);
    if (revoked.status !== 200) failures.push(`mock-idp revoke | exp 200 | act ${revoked.status}`);
    const afterRevoke = await requestViaHttp(devOrigin, 'GET', '/api/v1/integrations/idp/session', {
      cookie: integrationCookie,
    }, undefined, world.keepAlive);
    if (afterRevoke.status !== 401) failures.push(`mock-idp revoked session | exp 401 | act ${afterRevoke.status}`);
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
      const response = await sendAs(world, entry, person, {
        prepare: true,
        override: { headers: { cookie: undefined } },
      });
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
    if (item.expected === 'UNPROVEN') {
      if ([401, 403, 404].includes(item.status)) failures.push(`${id} | UNPROVEN denied ${item.status}`);
    } else if (item.expected < 400) {
      if (!(item.status >= 200 && item.status < 400)) failures.push(`${id} | exp 2xx/3xx | act ${item.status}`);
    } else if (item.status !== item.expected) {
      failures.push(`${id} | exp ${item.expected} | act ${item.status}`);
    }
    if (!other || other.status !== item.status) {
      failures.push(`${id} | order changed ${item.status} -> ${other?.status}`);
    }
  }
  printFailures('parallel order', failures);
});
