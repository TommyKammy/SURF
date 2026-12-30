import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { start } from '../local/runtime.mjs';
import {
  companyConfigFor, requestViaHttp, snapshotTables, snapshotR2, EXCLUDED_TABLES,
} from './entrypoint-roles.support.mjs';

let app;
let intakeApp;

async function makeContext(instance) {
  const origin = instance.url.origin;
  const cookies = {};
  for (const [who, persona] of Object.entries({
    agent: 'agent',
    admin: 'admin',
    requester: 'requester',
    outsider: 'platform-agent',
  })) {
    const response = await requestViaHttp(origin, 'POST', '/api/v1/local/login', {
      origin, 'content-type': 'application/json',
    }, JSON.stringify({ persona }));
    assert.equal(response.status, 200, `login ${persona}: ${response.text}`);
    cookies[who] = response.headers['set-cookie'][0].split(';')[0];
  }
  async function send(who, method, path, body) {
    const headers = { origin, cookie: cookies[who] };
    let payload;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      headers['idempotency-key'] = randomUUID();
      payload = JSON.stringify(body);
    }
    return requestViaHttp(origin, method, path, headers, payload);
  }
  return { app: instance, origin, cookies, send };
}

before(async () => {
  app = await makeContext(await start());
  intakeApp = await makeContext(await start({
    company: companyConfigFor('http://127.0.0.1:1/oidc'),
  }));
});

after(async () => {
  if (app) await app.app.mf.dispose();
  if (intakeApp) await intakeApp.app.mf.dispose();
});

function normalized(response, label) {
  let parsed = null;
  try { parsed = JSON.parse(response.text); } catch { /* non-JSON */ }
  assert.ok(parsed && typeof parsed === 'object' && !Array.isArray(parsed),
    `${label}: response must be JSON: ${response.status} ${response.text.slice(0, 140)}`);
  if (response.status >= 400) {
    assert.ok(typeof parsed.correlationId === 'string' && parsed.correlationId.length > 0,
      `${label}: refusal correlationId missing`);
  }
  const copy = { ...parsed };
  delete copy.correlationId;
  return copy;
}

function assertSameResponse(hidden, missing, label) {
  assert.equal(hidden.status, missing.status, `${label}: status ${hidden.status} != ${missing.status}`);
  assert.deepEqual(normalized(missing, label), normalized(hidden, label), `${label}: body differs`);
}

async function refusedClean(ctx, person, method, path, body, expected, label) {
  const beforeTables = await snapshotTables(ctx.app, EXCLUDED_TABLES);
  const beforeR2 = await snapshotR2(ctx.app);
  const beforeAccess = (await ctx.app.db.prepare('SELECT count(*) AS n FROM access_events').first()).n;
  const response = await ctx.send(person, method, path, body);
  const afterTables = await snapshotTables(ctx.app, EXCLUDED_TABLES);
  const afterR2 = await snapshotR2(ctx.app);
  const afterAccess = (await ctx.app.db.prepare('SELECT count(*) AS n FROM access_events').first()).n;
  assert.equal(response.status, expected.status,
    `${label}: status ${response.status} != ${expected.status}: ${response.text.slice(0, 160)}`);
  const data = normalized(response, label);
  assert.equal(data.code, expected.code, `${label}: code ${data.code} != ${expected.code}`);
  assert.equal(afterAccess - beforeAccess, 1, `${label}: access_events delta`);
  const auditRows = (await ctx.app.db.prepare(
    'SELECT actor_id, correlation_id FROM access_events WHERE correlation_id = ?',
  ).bind(JSON.parse(response.text).correlationId).all()).results;
  assert.equal(auditRows.length, 1, `${label}: access_events row count`);
  assert.equal(auditRows[0].actor_id, 'agent', `${label}: access_events actor`);
  assert.deepEqual(afterR2, beforeR2, `${label}: R2 changed`);
  assert.deepEqual(afterTables, beforeTables, `${label}: business tables changed`);
  return response;
}

async function createTicket(ctx, group) {
  const id = randomUUID();
  const now = new Date().toISOString();
  await ctx.app.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,created_at,updated_at,kind)
    VALUES (?,?,?,?,'other',2,2,'open',?,?,'',?,?,'incident')`).bind(
    id, 'requester', 'two-target fixture', 'two-target fixture',
    group, group === 'platform' ? 'platform-agent' : 'agent', now, now).run();
  return id;
}

async function createAsset(ctx, group) {
  const response = await ctx.send('admin', 'POST', '/api/v1/assets', {
    assetTag: 'TWO-' + randomUUID().slice(0, 8), name: 'two-target asset',
    category: 'device', status: 'in_stock', groupId: group,
  });
  assert.equal(response.status, 201, `asset create ${group}: ${response.status} ${response.text}`);
  const data = JSON.parse(response.text);
  return data.targetId ?? data.id;
}

async function createAssetRelation(ctx, source, target) {
  const response = await ctx.send('admin', 'POST', `/api/v1/assets/${source}/relations`, {
    targetId: target, type: 'depends_on',
  });
  assert.equal(response.status, 201, `relation fixture: ${response.status} ${response.text}`);
}

function replaceSource(path, source) {
  return path.split(source).join(randomUUID());
}

function replaceTarget(path, body, target) {
  const replacement = randomUUID();
  return {
    path: path.split(target).join(replacement),
    body: body === undefined ? undefined : JSON.parse(JSON.stringify(body).split(target).join(replacement)),
  };
}

async function runMatrix(ctx, name, config) {
  const combinations = [
    { sourceVisible: true, targetVisible: true, expectSuccess: true },
    { sourceVisible: true, targetVisible: false, expectSuccess: false },
    { sourceVisible: false, targetVisible: true, expectSuccess: false },
    { sourceVisible: false, targetVisible: false, expectSuccess: false },
  ];
  for (const combo of combinations) {
    const source = await config.visibleId(ctx, 'source', combo.sourceVisible);
    const target = await config.visibleId(ctx, 'target', combo.targetVisible);
    const plan = await config.plan(source, target);
    if (config.setup) await config.setup(ctx, source, target);
    const label = `${name} source=${combo.sourceVisible} target=${combo.targetVisible}`;
    if (combo.expectSuccess) {
      const hidden = await ctx.send('agent', plan.method, plan.path, plan.body);
      assert.equal(hidden.status, config.successStatus, `${label}: control status ${hidden.status} ${hidden.text.slice(0, 160)}`);
      continue;
    }
    const hidden = await refusedClean(ctx, 'agent', plan.method, plan.path, plan.body,
      config.failure, `${label} hidden`);
    if (!combo.sourceVisible) {
      const missing = await refusedClean(ctx, 'agent', plan.method,
        replaceSource(plan.path, source), plan.body, config.failure, `${label} missing source`);
      assertSameResponse(hidden, missing, `${label} missing source`);
    }
    if (!combo.targetVisible) {
      const replaced = replaceTarget(plan.path, plan.body, target);
      const missing = await refusedClean(ctx, 'agent', plan.method,
        replaced.path, replaced.body, config.failure, `${label} missing target`);
      assertSameResponse(hidden, missing, `${label} missing target`);
    }
    if (config.afterFailure) await config.afterFailure(ctx, source, target, label);
  }
}

test('ticket related evaluates source and target visibility independently', async () => {
  await runMatrix(intakeApp, 'ticket related', {
    async visibleId(ctx, side, visible) {
      return createTicket(ctx, visible ? 'helpdesk' : 'platform');
    },
    async plan(source, target) {
      return {
        method: 'POST', path: `/api/v1/tickets/${source}/related`,
        body: { ticketId: target, version: 1, relatedVersion: 1 },
      };
    },
    successStatus: 200,
    failure: { status: 409, code: 'CONFLICT' },
    async afterFailure(ctx, source, target, label) {
      const row = await ctx.app.db.prepare(`SELECT 1 AS found FROM surf_ticket_links
        WHERE (first_id=min(?,?) AND second_id=max(?,?))`).bind(source, target, source, target).first();
      assert.equal(row, null, `${label}: failed related request created a link`);
    },
  });
});

test('ticket merge preview evaluates source and target visibility independently', async () => {
  await runMatrix(app, 'ticket merge preview', {
    async visibleId(ctx, side, visible) {
      return createTicket(ctx, visible ? 'helpdesk' : 'platform');
    },
    async plan(source, target) {
      return {
        method: 'GET',
        path: `/api/v1/tickets/${source}/merge?targetId=${encodeURIComponent(target)}`,
        body: undefined,
      };
    },
    successStatus: 200,
    failure: { status: 404, code: 'NOT_FOUND' },
  });
});

test('ticket merge confirm evaluates source and target visibility independently', async () => {
  await runMatrix(app, 'ticket merge confirm', {
    async visibleId(ctx, side, visible) {
      return createTicket(ctx, visible ? 'helpdesk' : 'platform');
    },
    async plan(source, target) {
      return {
        method: 'POST', path: `/api/v1/tickets/${source}/merge`,
        body: { targetId: target, sourceVersion: 1, targetVersion: 1, reason: 'fixture' },
      };
    },
    successStatus: 200,
    failure: { status: 404, code: 'NOT_FOUND' },
    async afterFailure(ctx, source, target, label) {
      const row = await ctx.app.db.prepare(`SELECT 1 AS found FROM ticket_merges
        WHERE source_ticket_id = ? OR target_ticket_id = ?`).bind(source, target).first();
      assert.equal(row, null, `${label}: failed merge created a merge row`);
    },
  });
});

test('asset relation create evaluates source and target visibility independently', async () => {
  await runMatrix(app, 'asset relation create', {
    async visibleId(ctx, side, visible) {
      return createAsset(ctx, visible ? 'helpdesk' : 'platform');
    },
    async plan(source, target) {
      return {
        method: 'POST', path: `/api/v1/assets/${source}/relations`,
        body: { targetId: target, type: 'depends_on' },
      };
    },
    successStatus: 201,
    failure: { status: 404, code: 'NOT_FOUND' },
    async afterFailure(ctx, source, target, label) {
      const row = await ctx.app.db.prepare(`SELECT 1 AS found FROM asset_relations
        WHERE source_id = ? OR target_id = ?`).bind(source, target).first();
      assert.equal(row, null, `${label}: failed relation create wrote an edge`);
    },
  });
});

test('asset relation delete evaluates source and target visibility independently', async () => {
  await runMatrix(app, 'asset relation delete', {
    async visibleId(ctx, side, visible) {
      return createAsset(ctx, visible ? 'helpdesk' : 'platform');
    },
    async plan(source, target) {
      return {
        method: 'DELETE', path: `/api/v1/assets/${source}/relations`,
        body: { targetId: target, type: 'depends_on' },
      };
    },
    setup: createAssetRelation,
    successStatus: 200,
    failure: { status: 404, code: 'NOT_FOUND' },
    async afterFailure(ctx, source, target, label) {
      const row = await ctx.app.db.prepare(`SELECT 1 AS found FROM asset_relations
        WHERE source_id = ? AND target_id = ? AND type = 'depends_on'`).bind(source, target).first();
      assert.ok(row, `${label}: failed delete removed an existing edge`);
    },
  });
});

test('asset relation unlink evaluates source and target visibility independently', async () => {
  await runMatrix(app, 'asset relation unlink', {
    async visibleId(ctx, side, visible) {
      return createAsset(ctx, visible ? 'helpdesk' : 'platform');
    },
    async plan(source, target) {
      return {
        method: 'POST', path: `/api/v1/assets/${source}/relations/unlink`,
        body: { targetId: target, type: 'depends_on' },
      };
    },
    setup: createAssetRelation,
    successStatus: 200,
    failure: { status: 404, code: 'NOT_FOUND' },
    async afterFailure(ctx, source, target, label) {
      const row = await ctx.app.db.prepare(`SELECT 1 AS found FROM asset_relations
        WHERE source_id = ? AND target_id = ? AND type = 'depends_on'`).bind(source, target).first();
      assert.ok(row, `${label}: failed unlink removed an existing edge`);
    },
  });
});
