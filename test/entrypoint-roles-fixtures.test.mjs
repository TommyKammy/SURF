import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { start } from '../local/runtime.mjs';
import { seedImpact } from '../local/policy-impact-fixture.mjs';
import { setupReplySafety, repair } from '../local/policy-reply-fixture.mjs';
import { seed as seedReplyEffect } from '../local/reply-effect-fixture.mjs';
import { seed as seedReplyQuality, input as reviewInput } from '../local/reply-quality-fixture.mjs';
import { seedMonitor } from '../local/assist-monitor-fixture.mjs';
import { simulated } from '../local/assist-monitor-fixture.mjs';
import { seedAssistShadow, client as shadowClient } from '../local/assist-shadow-fixture.mjs';
import { seedAssistKnowledge } from '../local/assist-knowledge-fixture.mjs';
import { setupDialogue } from '../local/assist-dialog-fixture.mjs';
import { publishPolicy, publishSteps, openCase, quote } from '../local/assist-regulations-fixture.mjs';
import { snapshotTables, snapshotR2, EXCLUDED_TABLES } from './entrypoint-roles.support.mjs';
import {
  EXPECTED, FIXTURE_DENIED_CELLS, FIXTURE_SUCCESS_ENTRIES, PEOPLE,
} from './entrypoint-roles.expected.mjs';

const off = () => new Response(null, { status: 403 });
const personas = {
  owner: 'requester', other: 'other', agent: 'agent', outsider: 'platform-agent',
  approver: 'manager', admin: 'admin',
};

const DECLARED_SUCCESS_CELLS = Object.freeze([
  'POST /api/v1/policies/impact|agent',
  'POST /api/v1/policies/impact|outsider',
  'POST /api/v1/policies/impact|admin',
  'POST /api/v1/policies/corrections|agent',
  'POST /api/v1/policies/corrections|admin',
  'GET /api/v1/reports/reply-effect|admin',
  'PUT /api/v1/assist/reply-evaluation|admin',
  'PUT /api/v1/assist/reply-review|admin',
  'PUT /api/v1/assist/review-stop|admin',
  'PUT /api/v1/assist/wrong-route|admin',
  'PUT /api/v1/assist/scope|admin',
  'POST /api/v1/tickets/{uuid}/assist/knowledge|agent',
  'POST /api/v1/tickets/{uuid}/assist/knowledge|admin',
  'POST /api/v1/tickets/{uuid}/assist/outcome|owner',
  'POST /api/v1/tickets/{uuid}/assist/dialog|owner',
  'POST /api/v1/tickets/{uuid}/assist|agent',
  'POST /api/v1/tickets/{uuid}/assist|admin',
]);
const DECLARED_DENIED_CELLS = Object.freeze([
  'POST /api/v1/tickets/{uuid}/assist/knowledge|outsider',
  'POST /api/v1/tickets/{uuid}/assist/outcome|other',
  'POST /api/v1/tickets/{uuid}/assist/dialog|other',
  'POST /api/v1/tickets/{uuid}/assist|outsider',
]);
const SUCCESS_CELLS = new Set(DECLARED_SUCCESS_CELLS);
const DENIED_CELLS = new Set(DECLARED_DENIED_CELLS);
const ALL_DECLARED_CELLS = new Set([...SUCCESS_CELLS, ...DENIED_CELLS]);

function expectedFor(key, who) {
  const value = EXPECTED[key]?.[who];
  assert.equal(typeof value, 'number', `missing numeric EXPECTED cell: ${key}|${who}`);
  return value;
}

function successPeople(key) {
  return PEOPLE.filter((person) => {
    const value = expectedFor(key, person);
    return value >= 200 && value < 400;
  });
}

function fixtureTracker(declaredCells) {
  const declared = new Set(declaredCells);
  for (const cell of declared) {
    assert.ok(ALL_DECLARED_CELLS.has(cell), `${cell} is not globally declared`);
  }
  const called = new Set();
  return {
    record(cell, expected) {
      assert.ok(declared.has(cell), `${cell} was not declared for this test`);
      assert.ok(ALL_DECLARED_CELLS.has(cell), `${cell} is not globally declared`);
      assert.equal(expected < 400, SUCCESS_CELLS.has(cell),
        `${cell} expected ${expected} does not match its declared kind`);
      called.add(cell);
    },
    assertComplete() {
      assert.deepEqual([...called].sort(), [...declared].sort(),
        'declared fixture combinations were not all called in this test');
    },
  };
}

async function roleCall(call, tracker, key, who, path, body, method = body === undefined ? 'GET' : 'POST') {
  const expected = expectedFor(key, who);
  const cell = `${key}|${who}`;
  assert.ok(SUCCESS_CELLS.has(cell), `${cell} is not a declared fixture success cell`);
  tracker.record(cell, expected);
  const result = await call(who, path, body, method);
  assertStatus(result, expected, `${key} ${who}`);
  return result;
}

async function setupCall(call, key, who, path, body, method = body === undefined ? 'GET' : 'POST') {
  const result = await call(who, path, body, method);
  assertStatus(result, expectedFor(key, who), `${key} ${who}`);
  return result;
}

async function sessions(app) {
  const origin = app.url.origin;
  await app.db.prepare(`INSERT OR IGNORE INTO users(id,issuer,subject,name,role,department)
    VALUES ('other','urn:surf:local','other','別の依頼者','requester','総務')`).run();
  const cookies = {};
  for (const [who, persona] of Object.entries(personas)) {
    const response = await fetch(origin + '/api/v1/local/login', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ persona }), redirect: 'manual',
    });
    if (response.status === 200) cookies[who] = response.headers.get('set-cookie').split(';')[0];
  }
  async function call(who, path, body, method = body ? 'POST' : 'GET', key = randomUUID()) {
    const response = await fetch(origin + '/api/v1/' + path, {
      method,
      headers: {
        origin, cookie: cookies[who] ?? '', 'content-type': 'application/json', 'idempotency-key': key,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* non-JSON */ }
    return { status: response.status, data, text };
  }
  return { origin, cookies, call };
}

function assertStatus(result, expected, label) {
  assert.equal(result.status, expected, `${label}: ${result.status} ${result.text.slice(0, 240)}`);
}

async function withApp(t, options, fn) {
  const app = await start(options);
  t.after(() => app.mf.dispose());
  return fn(app);
}

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function comparable(data) {
  assert.ok(data && typeof data === 'object' && !Array.isArray(data), 'error response must be a JSON object');
  const copy = { ...data };
  delete copy.correlationId;
  return copy;
}

async function refusedClean(app, call, who, path, body, method, expectedStatus, actorId) {
  const beforeTables = await snapshotTables(app, EXCLUDED_TABLES);
  const beforeR2 = await snapshotR2(app);
  const recorded = async () => (await app.db.prepare('SELECT count(*) AS n FROM access_events').first()).n;
  const beforeRecords = await recorded();
  const result = await call(who, path, body, method);
  assert.equal(await recorded(), beforeRecords + 1, `${method} ${path} ${who}: exactly one refusal record`);
  const afterTables = await snapshotTables(app, EXCLUDED_TABLES);
  const afterR2 = await snapshotR2(app);
  assertStatus(result, expectedStatus, `${method} ${path} ${who}`);
  assert.deepEqual(afterR2, beforeR2, `${method} ${path} ${who}: R2 changed`);
  assert.deepEqual(afterTables, beforeTables, `${method} ${path} ${who}: business tables changed`);
  assert.equal(typeof result.data?.code, 'string', `${method} ${path} ${who}: JSON code missing`);
  assert.equal(typeof result.data?.message, 'string', `${method} ${path} ${who}: JSON message missing`);
  assert.ok(typeof result.data?.correlationId === 'string' && result.data.correlationId.length > 0,
    `${method} ${path} ${who}: correlationId missing`);
  const rows = (await app.db.prepare(
    'SELECT actor_id, correlation_id FROM access_events WHERE correlation_id = ?',
  ).bind(result.data.correlationId).all()).results;
  assert.equal(rows.length, 1, `${method} ${path} ${who}: access_events count`);
  assert.equal(rows[0].actor_id, actorId ?? personas[who], `${method} ${path} ${who}: audit actor`);
  return result;
}

async function hiddenLikeMissing(app, call, tracker, who, key, path, body, method) {
  const expectedStatus = expectedFor(key, who);
  const cell = `${key}|${who}`;
  assert.ok(DENIED_CELLS.has(cell), `${cell} is not a declared fixture denied cell`);
  tracker.record(cell, expectedStatus);
  const hidden = await refusedClean(app, call, who, path, body, method, expectedStatus);
  const ids = [...new Set(((path ?? '') + '\n' + JSON.stringify(body ?? '')).match(UUID_PATTERN) ?? [])];
  assert.ok(ids.length > 0, `${method} ${path}: no target ID in denied request`);
  for (const id of ids) {
    const replacement = randomUUID();
    const nextPath = path.split(id).join(replacement);
    const nextBody = body === undefined
      ? undefined
      : JSON.parse(JSON.stringify(body).split(id).join(replacement));
    const missing = await refusedClean(app, call, who, nextPath, nextBody, method, expectedStatus);
    assert.deepEqual(comparable(missing.data), comparable(hidden.data),
      `${method} ${path} ${who}: missing ${id} body differs`);
  }
  return hidden;
}

test('declared fixture combinations match expected table', () => {
  const tableSuccess = FIXTURE_SUCCESS_ENTRIES.flatMap((key) => {
    const row = EXPECTED[key];
    assert.ok(row, `fixture success entry missing in EXPECTED: ${key}`);
    return PEOPLE
      .filter((person) => typeof row[person] === 'number' && row[person] < 400)
      .map((person) => `${key}|${person}`);
  });
  assert.deepEqual([...DECLARED_SUCCESS_CELLS].sort(), tableSuccess.sort(),
    'declared fixture success cells must match EXPECTED/FIXTURE_SUCCESS_ENTRIES');
  assert.deepEqual([...DECLARED_DENIED_CELLS].sort(), [...FIXTURE_DENIED_CELLS].sort(),
    'declared fixture denied cells must match FIXTURE_DENIED_CELLS');
  for (const cell of ALL_DECLARED_CELLS) {
    const [key, person] = cell.split('|');
    assert.ok(PEOPLE.includes(person), `declared person missing: ${cell}`);
    const expected = expectedFor(key, person);
    assert.equal(expected < 400, SUCCESS_CELLS.has(cell), `declared kind mismatch: ${cell}`);
  }
});

test('policies/impact succeeds for every allowed staff role', async (t) => {
  const key = 'POST /api/v1/policies/impact';
  const declared = [
    `${key}|agent`,
    `${key}|outsider`,
    `${key}|admin`,
  ];
  const tracker = fixtureTracker(declared);
  await withApp(t, { outboundService: off }, async (app) => {
    const seeded = await seedImpact(app, false);
    const { call } = await sessions(app);
    for (const who of successPeople(key)) {
      const list = await setupCall(call, 'GET /api/v1/policies/impact', who, 'policies/impact');
      const item = list.data.items.find((entry) => entry.id === seeded.article);
      assert.ok(item, `impact item for ${who}`);
      const saved = await roleCall(call, tracker, key, who, 'policies/impact', { id: item.id, token: item.token });
      assert.ok(saved.data.targetId, `impact target ${who}`);
    }
  });
  tracker.assertComplete();
});

test('policies/corrections succeeds for every allowed staff role', async (t) => {
  const key = 'POST /api/v1/policies/corrections';
  const declared = [`${key}|agent`, `${key}|admin`];
  const tracker = fixtureTracker(declared);
  await withApp(t, { outboundService: off }, async (app) => {
    const tools = await setupReplySafety(app);
    const originals = [await tools.open(), await tools.open(), await tools.open()];
    await tools.change();
    await repair(tools.api, tools.id);
    const { call } = await sessions(app);
    const listed = await setupCall(call, 'GET /api/v1/policies/corrections', 'agent', 'policies/corrections');
    assert.equal(listed.data.total, originals.length, 'correction pending total');
    const items = listed.data.items;
    const skip = (item, text = 'fixture skip') => ({
      id: item.id, token: item.token, decision: 'skip', text, approved: true,
    });
    const people = successPeople(key);
    assert.deepEqual(people, ['agent', 'admin']);
    await roleCall(call, tracker, key, 'agent', 'policies/corrections', skip(items[0]));
    await roleCall(call, tracker, key, 'admin', 'policies/corrections', skip(items[1]));
  });
  tracker.assertComplete();
});

test('reply effect and reply evaluation succeed for administrators', async (t) => {
  const effectKey = 'GET /api/v1/reports/reply-effect';
  const evaluationKey = 'PUT /api/v1/assist/reply-evaluation';
  const declared = [`${effectKey}|admin`, `${evaluationKey}|admin`];
  const tracker = fixtureTracker(declared);
  await withApp(t, { outboundService: off }, async (app) => {
    const seeded = await seedReplyEffect(app);
    const { call } = await sessions(app);
    const view = await roleCall(call, tracker, effectKey, 'admin',
      'reports/reply-effect?replyId=' + seeded.article.replyId, undefined, 'GET');
    assert.ok(view.data.ticketId, 'reply effect view');
    assert.ok(view.data.preview, 'reply effect preview');
    const evaluated = await roleCall(call, tracker, evaluationKey, 'admin',
      'assist/reply-evaluation', {
        replyId: view.data.replyId, preview: view.data.preview, verdict: 'better',
      }, 'PUT');
    assert.ok(evaluated.data, 'reply evaluation body');
  });
  tracker.assertComplete();
});

test('reply review succeeds for administrators', async (t) => {
  const key = 'PUT /api/v1/assist/reply-review';
  const tracker = fixtureTracker([`${key}|admin`]);
  await withApp(t, { outboundService: off }, async (app) => {
    const seeded = await seedReplyQuality(app);
    const { call } = await sessions(app);
    const list = await seeded.read();
    assert.ok(list.entries.length, 'reply review entries');
    await roleCall(call, tracker, key, 'admin',
      'assist/reply-review', reviewInput(list.entries[0]), 'PUT');
  });
  tracker.assertComplete();
});

test('assist review stop and wrong route succeed for administrators', async (t) => {
  const stopKey = 'PUT /api/v1/assist/review-stop';
  const wrongKey = 'PUT /api/v1/assist/wrong-route';
  const tracker = fixtureTracker([`${stopKey}|admin`, `${wrongKey}|admin`]);
  await withApp(t, simulated, async (app) => {
    const setup = await seedMonitor(app);
    const { call } = await sessions(app);
    const report = await setup.report();
    const stop = report.stops[0];
    assert.ok(stop, 'monitor stop exists');
    await roleCall(call, tracker, stopKey, 'admin', 'assist/review-stop', {
      version: stop.version, cause: 'knowledge',
    }, 'PUT');
    const transfer = report.entries.find((entry) => entry.action === 'transfer' && !entry.wrong && !entry.rerouted);
    assert.ok(transfer, 'monitor transfer entry exists');
    await roleCall(call, tracker, wrongKey, 'admin', 'assist/wrong-route', {
      version: report.version, ticketId: transfer.id,
    }, 'PUT');
  });
  tracker.assertComplete();
});

test('assist scope succeeds for administrators', async (t) => {
  const key = 'PUT /api/v1/assist/scope';
  const tracker = fixtureTracker([`${key}|admin`]);
  await withApp(t, {}, async (app) => {
    await seedAssistShadow(app);
    const { call } = await sessions(app);
    const report = await setupCall(call, 'GET /api/v1/reports/improvement', 'admin', 'reports/improvement');
    const candidate = report.data.candidates[0];
    assert.ok(candidate, 'scope candidate exists');
    await roleCall(call, tracker, key, 'admin', 'assist/scope', {
      version: report.data.version, operation: 'approve', caseId: candidate.id,
    }, 'PUT');
  });
  tracker.assertComplete();
});

test('knowledge assist succeeds for agents and administrators', async (t) => {
  const key = 'POST /api/v1/tickets/{uuid}/assist/knowledge';
  const tracker = fixtureTracker([
    `${key}|agent`, `${key}|admin`, `${key}|outsider`,
  ]);
  await withApp(t, { assist: { enabled: false } }, async (app) => {
    const cases = await seedAssistKnowledge(app.url.origin);
    const { call } = await sessions(app);
    assert.deepEqual(successPeople(key), ['agent', 'admin']);
    assert.ok(DENIED_CELLS.has(`${key}|outsider`), 'knowledge outsider denied cell declared');

    const adminPath = `tickets/${cases.helpdeskId}/assist/knowledge`;
    const adminCandidate = await setupCall(call, 'GET /api/v1/tickets/{uuid}/assist/knowledge', 'admin', adminPath);
    assert.ok(adminCandidate.data.candidate, 'knowledge candidate present admin');
    const adminItem = adminCandidate.data.candidate;
    const payload = {
      version: adminItem.version, replyId: adminItem.replyId, preview: adminItem.preview,
      mode: 'new', provider: 'local',
    };
    await hiddenLikeMissing(app, call, tracker, 'outsider', key, adminPath, payload, 'POST');
    const created = await roleCall(call, tracker, key, 'admin', adminPath, payload, 'POST');
    assert.ok(created.data.draftId, 'knowledge draft id admin');

    const agentPath = `tickets/${cases.reopenedId}/assist/knowledge`;
    const agentCandidate = await setupCall(call, 'GET /api/v1/tickets/{uuid}/assist/knowledge', 'agent', agentPath);
    assert.ok(agentCandidate.data.candidate, 'knowledge candidate present agent');
    const agentItem = agentCandidate.data.candidate;
    const agentCreated = await roleCall(call, tracker, key, 'agent', agentPath, {
      version: agentItem.version, replyId: agentItem.replyId, preview: agentItem.preview,
      mode: 'new', provider: 'local',
    }, 'POST');
    assert.ok(agentCreated.data.draftId, 'knowledge draft id agent');
  });
  tracker.assertComplete();
});

test('assist outcome succeeds for the ticket requester', async (t) => {
  const key = 'POST /api/v1/tickets/{uuid}/assist/outcome';
  const tracker = fixtureTracker([`${key}|owner`, `${key}|other`]);
  await withApp(t, { outboundService: off }, async (app) => {
    const tools = await setupReplySafety(app);
    const row = await tools.open();
    const { call } = await sessions(app);
    const result = await roleCall(call, tracker, key, 'owner', row.path + '/assist/outcome', {
      version: row.ticket.version, replyId: row.replies[0].id, outcome: 'unresolved',
    }, 'POST');
    assert.equal(result.data.ticket.assist_followup.outcome, 'unresolved');
    const denied = await tools.open();
    await hiddenLikeMissing(app, call, tracker, 'other', key, denied.path + '/assist/outcome', {
      version: denied.ticket.version, replyId: denied.replies[0].id, outcome: 'unresolved',
    }, 'POST');
  });
  tracker.assertComplete();
});

test('assist dialog succeeds for the ticket requester', async (t) => {
  const key = 'POST /api/v1/tickets/{uuid}/assist/dialog';
  const tracker = fixtureTracker([`${key}|owner`, `${key}|other`]);
  await withApp(t, {}, async (app) => {
    const setup = await setupDialogue(app);
    const path = await setup.open();
    const { call } = await sessions(app);
    const result = await roleCall(call, tracker, key, 'owner', path + '/assist/dialog', {
      version: 1, step: 1, action: 'answer', answer: 'TypeScript',
    }, 'POST');
    assert.equal(result.data.ticket.assist_dialog.question, 'symptom');
    const denied = await setup.open();
    await hiddenLikeMissing(app, call, tracker, 'other', key, denied + '/assist/dialog', {
      version: 1, step: 1, action: 'answer', answer: 'TypeScript',
    }, 'POST');
  });
  tracker.assertComplete();
});

test('assist request regeneration succeeds for agents and administrators', async (t) => {
  const key = 'POST /api/v1/tickets/{uuid}/assist';
  const tracker = fixtureTracker([`${key}|agent`, `${key}|admin`, `${key}|outsider`]);
  await withApp(t, {}, async (app) => {
    const tools = await shadowClient(app);
    const policyId = await publishPolicy(tools.api);
    await publishSteps(tools.api);
    const first = await openCase(tools.api);
    const second = await openCase(tools.api);
    const denied = await openCase(tools.api);
    await publishPolicy(tools.api, { previousId: policyId, edition: '3.0' }, quote.replace('7日間', '8日間'));
    const { call } = await sessions(app);
    assert.deepEqual(successPeople(key), ['agent', 'admin']);
    const agent = await roleCall(call, tracker, key, 'agent', first.path + '/assist', { provider: 'local' }, 'POST');
    const admin = await roleCall(call, tracker, key, 'admin', second.path + '/assist', { provider: 'local' }, 'POST');
    assert.ok(agent.data.suggestion, 'agent suggestion regenerated');
    assert.ok(admin.data.suggestion, 'admin suggestion regenerated');
    await hiddenLikeMissing(app, call, tracker, 'outsider', key, denied.path + '/assist', { provider: 'local' }, 'POST');
  });
  tracker.assertComplete();
});
