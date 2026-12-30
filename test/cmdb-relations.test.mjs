import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

let app;
let dir;
let origin;
let admin;
let agent;
let platformAgent;
let requester;
const ids = {};

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-cmdb-test-'));
  app = await start({ persist: join(dir, 'db') });
  origin = app.url.origin;
  [admin, agent, platformAgent, requester] = await Promise.all(
    ['admin', 'agent', 'platform-agent', 'requester'].map(login),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function call(path, cookie, payload, { method, key } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (payload !== undefined) headers['content-type'] = 'application/json';
  if (key) headers['idempotency-key'] = key;
  return fetch(origin + '/api/v1/' + path, {
    method: method ?? (payload === undefined ? 'GET' : 'POST'),
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

function mutate(path, cookie, payload, options = {}) {
  return call(path, cookie, payload, { key: crypto.randomUUID(), ...options });
}

async function body(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function login(persona) {
  const response = await call('local/login', null, { persona }, { method: 'POST' });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function count(sql, ...args) {
  return Number((await app.db.prepare(sql).bind(...args).first())?.n ?? 0);
}

async function createAsset(tag, name, category, groupId, assignedUserId = null) {
  const created = await body(await mutate('assets', admin, {
    assetTag: tag, name, category, status: 'in_use', groupId, assignedUserId,
  }));
  return created.targetId;
}

async function createRelation(sourceId, targetId, type) {
  return mutate(`assets/${sourceId}/relations`, admin, { targetId, type });
}

async function createChange(assetIds) {
  const startAt = Date.now() + 3600_000;
  return body(await mutate('changes', admin, {
    title: 'CMDB regression change', purpose: 'CMDB relation and impact regression',
    impact: 'Direct dependent services only', risk: 'low',
    implementationPlan: 'Apply and verify the change.', testPlan: 'Check direct dependencies.',
    backoutPlan: 'Restore the previous configuration.',
    plannedStart: new Date(startAt).toISOString(),
    plannedEnd: new Date(startAt + 3600_000).toISOString(),
    ticketId: 'c0000000-0000-4000-8000-000000000001',
    assetIds, ownerId: 'agent', approverId: 'manager', reviewerId: 'service-owner',
    reason: 'CMDB regression test',
  }));
}

test('CMDB relations, impacts and change asset redaction', async (t) => {
  await t.test('prepares readable and hidden configuration items', async () => {
    ids.base = await createAsset('CMDB-BASE', 'CMDB base server', 'network', 'helpdesk');
    ids.hiddenBase = await createAsset('CMDB-HIDDEN-BASE', 'CMDB hidden server', 'device', 'platform');
    ids.service = await createAsset('CMDB-SERVICE', 'CMDB payroll service', 'service', 'helpdesk');
    ids.other = await createAsset('CMDB-OTHER', 'CMDB other service', 'service', 'helpdesk');
    ids.twoHop = await createAsset('CMDB-TWOHOP', 'CMDB upstream service', 'service', 'helpdesk');
    ids.hiddenService = await createAsset('CMDB-HIDDEN-SERVICE', 'CMDB hidden service', 'service', 'platform');
    ids.unrelated = await createAsset('CMDB-UNRELATED', 'CMDB unrelated service', 'service', 'platform');
    ids.change = (await createChange([ids.base, ids.hiddenBase])).targetId;

    assert.equal((await createRelation(ids.service, ids.base, 'depends_on')).status, 201);
    assert.equal((await createRelation(ids.hiddenService, ids.base, 'runs_on')).status, 201);
    assert.equal((await createRelation(ids.unrelated, ids.base, 'contains')).status, 201);
    assert.equal((await createRelation(ids.twoHop, ids.service, 'runs_on')).status, 201);
  });

  await t.test('creates idempotently, rejects invalid edges and hides the far endpoint', async () => {
    const key = crypto.randomUUID();
    const first = await mutate(`assets/${ids.other}/relations`, admin,
      { targetId: ids.base, type: 'contains' }, { key });
    assert.equal(first.status, 201);
    const replay = await body(await mutate(`assets/${ids.other}/relations`, admin,
      { targetId: ids.base, type: 'contains' }, { key }));
    assert.equal(replay.replay, true);
    const repeated = await mutate(`assets/${ids.other}/relations`, admin,
      { targetId: ids.base, type: 'contains' });
    assert.equal(repeated.status, 200);
    assert.equal(await count(`SELECT count(*) AS n FROM asset_relations
      WHERE source_id = ? AND target_id = ? AND type = 'contains'`, ids.other, ids.base), 1);

    assert.equal((await mutate(`assets/${ids.other}/relations`, admin,
      { targetId: ids.other, type: 'depends_on' })).status, 400);
    assert.equal((await mutate(`assets/${ids.other}/relations`, admin,
      { targetId: ids.base, type: 'unsupported' })).status, 400);
    assert.equal((await mutate(`assets/${ids.base}/relations`, agent,
      { targetId: ids.hiddenService, type: 'depends_on' })).status, 404);
    assert.equal((await mutate(`assets/${ids.hiddenService}/relations`, agent,
      { targetId: ids.base, type: 'depends_on' })).status, 404);
    assert.equal((await mutate(`assets/${ids.base}/relations/unlink`, agent,
      { targetId: ids.hiddenService, type: 'runs_on' })).status, 404);

    // Without a company configuration, staff in the asset group can unlink too.
    const agentCreated = await mutate(`assets/${ids.base}/relations`, agent,
      { targetId: ids.other, type: 'contains' });
    assert.equal(agentCreated.status, 201);
    const agentUnlinked = await body(await mutate(`assets/${ids.base}/relations/unlink`, agent,
      { targetId: ids.other, type: 'contains' }));
    assert.equal(agentUnlinked.linked, false);
    const agentCreatedAgain = await mutate(`assets/${ids.base}/relations`, agent,
      { targetId: ids.other, type: 'depends_on' });
    assert.equal(agentCreatedAgain.status, 201);
    const agentDeleted = await body(await mutate(`assets/${ids.base}/relations`, agent,
      { targetId: ids.other, type: 'depends_on' }, { method: 'DELETE' }));
    assert.equal(agentDeleted.linked, false);

    const unlinked = await body(await mutate(`assets/${ids.other}/relations/unlink`, admin,
      { targetId: ids.base, type: 'contains' }));
    assert.equal(unlinked.linked, false);
    assert.equal((await mutate(`assets/${ids.other}/relations/unlink`, admin,
      { targetId: ids.base, type: 'contains' })).status, 404);
  });

  await t.test('filters relation reads on both endpoints and paginates by keyset', async () => {
    const serviceRelations = await body(await call(`assets/${ids.base}/relations`, agent));
    const names = serviceRelations.relations.map((row) => row.source.name);
    assert.ok(names.includes('CMDB payroll service'));
    assert.equal(names.includes('CMDB hidden service'), false);
    assert.equal(names.includes('CMDB unrelated service'), false);

    const hidden = await call(`assets/${ids.hiddenBase}/relations`, agent);
    assert.equal(hidden.status, 404);
    assert.equal((await call(`assets/${ids.hiddenBase}/relations`, platformAgent)).status, 200);

    const many = [];
    for (let index = 0; index < 22; index += 1) {
      const id = await createAsset(`CMDB-PAGE-${index}`, `CMDB page service ${index}`, 'service', 'helpdesk');
      many.push(id);
      assert.equal((await createRelation(id, ids.base, 'depends_on')).status, 201);
    }
    const first = await body(await call(`assets/${ids.base}/relations`, admin));
    assert.equal(first.relations.length, 20);
    assert.ok(first.nextCursor);
    const second = await body(await call(
      `assets/${ids.base}/relations?cursor=${encodeURIComponent(first.nextCursor)}`, admin));
    assert.ok(second.relations.length > 0);
    assert.equal(first.relations.some((row) => second.relations.some(
      (other) => other.source.id === row.source.id && other.target.id === row.target.id
      && other.type === row.type)), false);
    assert.equal((await call(`assets/${ids.hiddenBase}/relations?cursor=${
      encodeURIComponent(first.nextCursor)}`, admin)).status, 400);
    assert.equal((await call(`assets/${ids.base}/relations?cursor=not-a-cursor`, admin)).status, 400);

    const visibleIds = new Set(serviceRelations.relations.flatMap((row) => [row.source.id, row.target.id]));
    assert.equal(visibleIds.has(ids.hiddenService), false);
    assert.equal(visibleIds.has(ids.unrelated), false);
  });

  await t.test('returns only direct, readable service impacts for a draft change', async () => {
    const result = await body(await call(`changes/${ids.change}/impacts`, admin));
    assert.equal(result.impacts.length, 20);
    assert.ok(result.nextCursor);
    const pages = [result];
    let cursor = result.nextCursor;
    while (cursor) {
      const page = await body(await call(
        `changes/${ids.change}/impacts?cursor=${encodeURIComponent(cursor)}`, admin));
      pages.push(page);
      cursor = page.nextCursor;
    }
    const impacts = pages.flatMap((page) => page.impacts);
    assert.equal(new Set(impacts.map((row) => `${row.service.id}/${row.affectedBy.id}/${row.type}`)).size,
      impacts.length);
    assert.ok(impacts.some((row) => row.service.id === ids.service && row.affectedBy.id === ids.base));
    assert.ok(impacts.some((row) => row.service.id === ids.hiddenService));
    assert.equal(impacts.some((row) => row.service.id === ids.twoHop), false, 'no recursive impact');
    assert.ok(impacts.every((row) => row.affectedBy.id === ids.base));

    const agentImpacts = await body(await call(`changes/${ids.change}/impacts`, agent));
    assert.equal(agentImpacts.impacts.some((row) => row.service.id === ids.hiddenService), false);
    assert.equal(agentImpacts.impacts.some((row) => row.service.id === ids.unrelated), false);
    assert.equal(agentImpacts.impacts.some((row) => row.service.id === ids.twoHop), false);
    assert.equal(agentImpacts.impacts.every((row) => row.service.groupName === 'IT ヘルプデスク'), true);
    assert.equal((await call(`changes/${ids.change}/impacts`, requester)).status, 404);
    assert.equal((await call(`changes/${ids.change}/impacts?cursor=${
      encodeURIComponent(result.nextCursor)}`, agent)).status, 400);
  });

  await t.test('redacts hidden change assets from list, detail, snapshot, revisions and audit', async () => {
    const hiddenValues = [
      ids.hiddenBase,
      'CMDB-HIDDEN-BASE',
      'CMDB hidden server',
      '基盤・アクセス',
    ];
    const check = (value) => {
      const raw = JSON.stringify(value);
      for (const hidden of hiddenValues) assert.equal(raw.includes(hidden), false, `leaked ${hidden}`);
      assert.ok(raw.includes(ids.base));
    };
    check(await body(await call('changes', agent)));
    const detail = await body(await call(`changes/${ids.change}`, agent));
    check(detail);
    assert.equal(detail.change.assets.some((asset) => asset.id === ids.hiddenBase), false);
    assert.equal(detail.change.snapshot.assets.some((asset) => asset.id === ids.hiddenBase), false);
    assert.equal(detail.revisions.some((revision) => revision.snapshot.assets.some(
      (asset) => asset.id === ids.hiddenBase)), false);
    check(await body(await call(`changes/${ids.change}/audit`, agent)));

    const platformDetail = await body(await call(`changes/${ids.change}`, platformAgent));
    const platformRaw = JSON.stringify(platformDetail);
    assert.ok(platformRaw.includes(ids.hiddenBase));
    assert.equal(platformRaw.includes('IT ヘルプデスク'), false);
  });
});
