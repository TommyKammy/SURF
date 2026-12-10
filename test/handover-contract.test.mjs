import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const snapshotItem = 'handover-snapshot';
let app;
let dir;
let origin;
let admin;
let requester;
let manager;
let owner;
let agent;

function call(path, cookie, payload, options = {}) {
  const headers = {};
  const method = options.method ?? (payload === undefined ? 'GET' : 'POST');
  if (cookie) headers.cookie = cookie;
  if (method !== 'GET') {
    headers.origin = origin;
    headers['idempotency-key'] = options.key ?? crypto.randomUUID();
    if (payload !== undefined) headers['content-type'] = 'application/json';
  }
  return fetch(origin + '/api/v1/' + path, {
    method,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

async function login(persona) {
  const response = await call('local/login', null, { persona });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

async function json(response) {
  const body = await response.json();
  assert.ok(response.ok, `${response.status} ${JSON.stringify(body)}`);
  return body;
}

function canonicalJson(value) {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((entry) => canonicalJson(entry)).join(',') + ']';
  return '{' + Object.keys(value).sort().map((key) =>
    JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function first(sql, ...args) {
  return app.db.prepare(sql).bind(...args).first();
}

function snapshotFields() {
  return [
    { key: 'scope', label: '利用場所', type: 'select', required: true, options: ['社内', '社外'] },
    {
      key: 'location', label: '社外の利用場所', type: 'text', required: true, maxLength: 80,
      visibleWhen: { field: 'scope', operator: 'equals', value: '社外' },
    },
    { key: 'options', label: '追加オプション', type: 'multiselect', required: false, options: ['A', 'B'], maxSelections: 1 },
    { key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 600, approvalOnly: true },
  ];
}

function snapshotWorkflow() {
  return {
    schema: 'surf.catalog.workflow',
    schemaVersion: 1,
    template: 'multi',
    steps: [
      { key: 'manager', title: '上長', kind: 'manager' },
      { key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: 'service-owner' },
    ],
  };
}

function saasRequest(revision) {
  return {
    itemId: 'saas-account',
    revision,
    answers: { service: 'Slack', displayName: '引継ぎ確認', team: 'IT', reason: '通常経路の確認' },
  };
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-handover-contract-'));
  const outfile = join(dir, 'worker.mjs');
  await build({
    entryPoints: [join(root, 'src/index.ts')],
    outfile,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2023',
    absWorkingDir: root,
    logLevel: 'silent',
  });
  app = await start({ persist: dir, modules: [{ type: 'ESModule', path: outfile }], modulesRoot: dir });
  origin = app.url.origin;
  [admin, requester, manager, owner, agent] = await Promise.all(
    ['admin', 'requester', 'manager', 'service-owner', 'agent'].map(login),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('carries extended snapshots and keeps pending legacy requests across group handover', async () => {
  const successor = await json(await call('groups', admin, {
    name: '引継ぎ先サポート', member_ids: ['agent'],
  }));
  const successorId = successor.targetId;

  const create = await call('catalog-designer', admin, {
    itemId: snapshotItem,
    title: '引継ぎ対象サービス',
    summary: '公開スナップショットの引継ぎを確認します。',
    category: 'device',
    fulfillmentGroupId: 'platform',
    fields: snapshotFields(),
    workflow: snapshotWorkflow(),
  });
  assert.equal(create.status, 201, await create.clone().text());

  const publish = await call(`catalog-designer/${snapshotItem}/publish`, admin, {
    draftVersion: 1,
    expectedRevision: 0,
  });
  assert.equal(publish.status, 200, await publish.clone().text());
  assert.equal((await publish.json()).revision, 1);
  const before = await first(`SELECT * FROM catalog_revisions WHERE item_id=? AND revision=1`, snapshotItem);
  assert.equal(before.workflow_revision, 2);
  assert.ok(before.form_json);
  assert.ok(before.workflow_json);
  assert.ok(before.state_definition_json);

  const pending = await json(await call('requests', requester, saasRequest(1)));
  assert.equal((await call(`requests/${pending.targetId}/decision`, manager, {
    version: 1, decision: 'approve', reason: '',
  })).status, 200);

  const platform = await json(await call('groups/platform', admin));
  const moved = await json(await call('groups/platform', admin, {
    version: platform.group.version, active: false, successor_id: successorId,
  }, { method: 'PATCH' }));
  assert.equal(moved.group.active, false);
  assert.equal(moved.group.successor_id, successorId);

  const unchanged = await first(`SELECT * FROM catalog_revisions WHERE item_id=? AND revision=1`, snapshotItem);
  for (const key of ['form_json', 'workflow_json', 'state_definition_json', 'workflow_digest', 'content_digest']) {
    assert.equal(unchanged[key], before[key], key);
  }

  const legacyRevision = await first(`SELECT * FROM catalog_revisions
    WHERE item_id='saas-account' AND revision=2`);
  assert.equal(legacyRevision.fulfillment_group_id, successorId);
  assert.equal(legacyRevision.workflow_revision, 1);
  for (const key of ['form_json', 'workflow_json', 'state_definition_json', 'workflow_digest', 'content_digest']) {
    assert.equal(legacyRevision[key], null, key);
  }

  const carried = await first(`SELECT * FROM catalog_revisions
    WHERE item_id=? AND revision=2`, snapshotItem);
  assert.equal(carried.fulfillment_group_id, successorId);
  assert.equal(carried.workflow_revision, 3);
  assert.equal(carried.created_by, 'admin');
  assert.ok(carried.created_at);
  assert.equal(carried.form_json, before.form_json);
  const sourceWorkflow = JSON.parse(before.workflow_json);
  const carriedWorkflow = JSON.parse(carried.workflow_json);
  assert.deepEqual(carriedWorkflow.steps, sourceWorkflow.steps);
  assert.equal(carriedWorkflow.revision, 3);
  const carriedState = JSON.parse(carried.state_definition_json);
  assert.equal(carriedState.revision, 3);
  assert.equal(carriedState.id, `surf-catalog-${snapshotItem}-3`);
  assert.equal(carriedState.transitions.filter((entry) => entry.event === 'approve').length, 2);
  assert.equal(carried.workflow_digest, sha256(canonicalJson(carriedState)));
  assert.equal(carried.content_digest, sha256(canonicalJson({
    title: carried.title,
    summary: carried.summary,
    category: carried.ticket_category,
    fulfillment_group_id: successorId,
    fields: JSON.parse(carried.form_json),
    workflow: sourceWorkflow,
  })));

  const detail = (await json(await call(`catalog-designer/${snapshotItem}`, admin))).item;
  assert.equal(detail.published.revision, 2);
  assert.equal(detail.published.legacy, false);
  assert.deepEqual(detail.published.fields, JSON.parse(carried.form_json));
  assert.equal(detail.published.workflow.revision, 3);
  assert.equal(detail.published.state_definition.revision, 3);
  assert.equal(detail.published.workflow_digest, carried.workflow_digest);
  assert.equal(detail.published.content_digest, carried.content_digest);
  assert.equal((await json(await call(`catalog/${snapshotItem}`, requester))).item.revision, 2);

  const pendingDetail = await json(await call(`requests/${pending.targetId}`, admin));
  assert.equal(pendingDetail.request.revision, 1);
  assert.equal(pendingDetail.history.length, 1);
  assert.equal(pendingDetail.history[0].step, 'manager');
  assert.equal(pendingDetail.history[0].actor, '井上 彩');

  assert.equal((await call(`requests/${pending.targetId}/decision`, owner, {
    version: 2, decision: 'approve', reason: '',
  })).status, 200);
  const completed = await json(await call(`requests/${pending.targetId}`, admin));
  assert.equal(completed.request.state, 'approved');
  assert.equal(completed.request.revision, 1);
  assert.equal(completed.history.length, 2);
  assert.equal((await json(await call(`tickets/${completed.request.ticket.id}`, agent))).ticket.group_id, successorId);

  const after = await json(await call('requests', requester, saasRequest(2)));
  assert.equal((await call(`requests/${after.targetId}/decision`, manager, {
    version: 1, decision: 'approve', reason: '',
  })).status, 200);
  assert.equal((await call(`requests/${after.targetId}/decision`, owner, {
    version: 2, decision: 'approve', reason: '',
  })).status, 200);
  const afterDetail = await json(await call(`requests/${after.targetId}`, admin));
  assert.equal(afterDetail.request.state, 'approved');
  assert.equal(afterDetail.request.revision, 2);
  assert.equal(afterDetail.history.length, 2);
  assert.equal((await json(await call(`tickets/${afterDetail.request.ticket.id}`, agent))).ticket.group_id, successorId);
});

test('keeps the published workflow when the legacy admin API republishes a revision', async () => {
  const before = await first(`SELECT * FROM catalog_revisions
    WHERE item_id=? AND revision=2`, snapshotItem);
  const stale = await call('workflows', admin, {
    item: snapshotItem, version: 1, owner: 'service-owner', group: 'helpdesk',
  });
  assert.equal(stale.status, 409);
  assert.equal((await first('SELECT count(*) AS n FROM catalog_revisions WHERE item_id=?', snapshotItem)).n, 2);

  const updated = await call('workflows', admin, {
    item: snapshotItem, version: 2, owner: 'service-owner', group: 'helpdesk',
  });
  assert.equal(updated.status, 200, await updated.clone().text());

  const unchanged = await first(`SELECT * FROM catalog_revisions
    WHERE item_id=? AND revision=2`, snapshotItem);
  for (const key of ['form_json', 'workflow_json', 'state_definition_json', 'workflow_digest', 'content_digest']) {
    assert.equal(unchanged[key], before[key], key);
  }

  const carried = await first(`SELECT * FROM catalog_revisions
    WHERE item_id=? AND revision=3`, snapshotItem);
  assert.equal(carried.fulfillment_group_id, 'helpdesk');
  assert.equal(carried.workflow_revision, 4);
  assert.equal(carried.form_json, before.form_json);
  const sourceWorkflow = JSON.parse(before.workflow_json);
  const carriedWorkflow = JSON.parse(carried.workflow_json);
  assert.deepEqual(carriedWorkflow.steps, sourceWorkflow.steps);
  assert.equal(carriedWorkflow.revision, 4);
  const carriedState = JSON.parse(carried.state_definition_json);
  assert.equal(carriedState.revision, 4);
  assert.equal(carriedState.id, `surf-catalog-${snapshotItem}-4`);
  assert.equal(carriedState.transitions.filter((entry) => entry.event === 'approve').length, 2);
  assert.equal(carried.workflow_digest, sha256(canonicalJson(carriedState)));
  assert.equal(carried.content_digest, sha256(canonicalJson({
    title: carried.title,
    summary: carried.summary,
    category: carried.ticket_category,
    fulfillment_group_id: 'helpdesk',
    fields: JSON.parse(carried.form_json),
    workflow: sourceWorkflow,
  })));

  const detail = (await json(await call(`catalog-designer/${snapshotItem}`, admin))).item;
  assert.equal(detail.published.revision, 3);
  assert.equal(detail.published.legacy, false);
  assert.equal(detail.published.workflow.revision, 4);
  assert.equal(detail.published.workflow.steps.length, 2);
  assert.equal(detail.published.state_definition.revision, 4);
  assert.equal(detail.published.workflow_digest, carried.workflow_digest);

  // The same legacy endpoint must not move pre-0005 rows off their two-step flow.
  const legacy = await first(`SELECT * FROM catalog_revisions
    WHERE item_id='access-grant' AND revision=2`);
  assert.equal(legacy.workflow_revision, 1);
  const legacyUpdate = await call('workflows', admin, {
    item: 'access-grant', version: 2, owner: 'service-owner', group: 'helpdesk',
  });
  assert.equal(legacyUpdate.status, 200, await legacyUpdate.clone().text());
  const legacyNext = await first(`SELECT * FROM catalog_revisions
    WHERE item_id='access-grant' AND revision=3`);
  assert.equal(legacyNext.workflow_revision, 1);
  for (const key of ['form_json', 'workflow_json', 'state_definition_json', 'workflow_digest', 'content_digest']) {
    assert.equal(legacyNext[key], null, key);
  }

  const request = await json(await call('requests', requester, {
    itemId: 'access-grant',
    revision: 3,
    answers: { system: '社内ポータル', access: '閲覧', reason: '旧形式の再公開確認' },
  }));
  assert.equal((await call(`requests/${request.targetId}/decision`, manager, {
    version: 1, decision: 'approve', reason: '',
  })).status, 200);
  assert.equal((await call(`requests/${request.targetId}/decision`, owner, {
    version: 2, decision: 'approve', reason: '',
  })).status, 200);
  const completed = await json(await call(`requests/${request.targetId}`, admin));
  assert.equal(completed.request.state, 'approved');
  assert.equal(completed.request.revision, 3);
  assert.equal(completed.history.length, 2);
  assert.equal((await json(await call(`tickets/${completed.request.ticket.id}`, agent))).ticket.group_id, 'helpdesk');
});
