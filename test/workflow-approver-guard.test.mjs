import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
let app;
let dir;
let origin;
let requester;
let manager;
let owner;
let admin;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-workflow-approver-guard-'));
  await build({
    entryPoints: [join(root, 'src/index.ts')], bundle: true, platform: 'browser', format: 'esm',
    target: 'es2023', outfile: join(dir, 'worker.mjs'), absWorkingDir: root, logLevel: 'silent',
  });
  app = await start({
    persist: join(dir, 'db'),
    modules: [{ type: 'ESModule', path: join(dir, 'worker.mjs') }],
    modulesRoot: dir,
  });
  origin = app.url.origin;
  [requester, manager, owner, admin] = await Promise.all(
    ['requester', 'manager', 'service-owner', 'admin'].map(login),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function call(path, cookie, payload, { method, key, originHeader = origin } = {}) {
  const headers = {};
  const verb = method ?? (payload === undefined ? 'GET' : 'POST');
  if (cookie) headers.cookie = cookie;
  if (verb !== 'GET') {
    if (originHeader !== null) headers.origin = originHeader;
    headers['idempotency-key'] = key ?? crypto.randomUUID();
    if (payload !== undefined) headers['content-type'] = 'application/json';
  }
  return fetch(origin + '/api/v1/' + path, {
    method: verb,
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
  assert.ok(response.ok, `${response.status} ${response.url} ${JSON.stringify(body)}`);
  return body;
}

function first(sql, ...args) {
  return app.db.prepare(sql).bind(...args).first();
}

async function all(sql, ...args) {
  return (await app.db.prepare(sql).bind(...args).all()).results;
}

async function count(sql, ...args) {
  return (await first(sql, ...args)).n;
}

function fixedWorkflow(approverId = 'service-owner') {
  return {
    schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
    steps: [{ key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: approverId }],
  };
}

function multiWorkflow() {
  return {
    schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'multi',
    steps: [
      { key: 'manager', title: '上長', kind: 'manager' },
      { key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: 'service-owner' },
    ],
  };
}

function baseFields() {
  return [
    { key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 },
    { key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 600, approvalOnly: true },
  ];
}

async function publishItem(itemId, { title, workflow = fixedWorkflow() }) {
  const config = {
    itemId,
    title,
    summary: '承認者確認の試験です。',
    category: 'other',
    fulfillmentGroupId: 'helpdesk',
    fields: baseFields(),
    workflow,
  };
  const draft = await json(await call('catalog-designer', admin, config));
  await json(await call(`catalog-designer/${itemId}/publish`, admin, {
    draftVersion: draft.draft.version, expectedRevision: 0,
  }));
}

async function createRequest(itemId, { note, reason } = {}) {
  const response = await call('requests', requester, {
    itemId,
    revision: 1,
    answers: { note: note ?? '権限確認の内容', reason: reason ?? '権限確認' },
  }, { key: crypto.randomUUID() });
  const body = await response.json();
  assert.ok(response.ok, `${response.status} ${response.url} ${JSON.stringify(body)}`);
  return body.targetId;
}

async function detail(id, cookie = admin) {
  return json(await call(`requests/${id}`, cookie));
}

function act(id, cookie, version, decision, reason) {
  return call(`requests/${id}/decision`, cookie, { version, decision, reason }, {
    key: crypto.randomUUID(),
  });
}

async function expectForbidden(response, label) {
  const text = await response.text();
  assert.equal(response.status, 403, `${label}: ${response.status} ${text}`);
}

async function assertNotApproverOrDelegate(route, stepIndex) {
  assert.notEqual(route.steps[stepIndex].approver_id, 'admin');
  assert.equal(await count(`SELECT count(*) AS n FROM catalog_approval_delegations
    WHERE delegate_id = ? AND state = 'active'`, 'admin'), 0);
}

async function snapshotRequest(id) {
  const [request, steps, ticketCount, linkedTicket, operationCount] = await Promise.all([
    first('SELECT * FROM catalog_requests WHERE id = ?', id),
    all(`SELECT * FROM catalog_request_steps WHERE request_id = ?
      ORDER BY content_version, step_index`, id),
    count('SELECT count(*) AS n FROM tickets'),
    first(`SELECT t.* FROM tickets t
      JOIN catalog_requests r ON r.ticket_id = t.id
      WHERE r.id = ?`, id),
    count('SELECT count(*) AS n FROM operations WHERE target_id = ?', id),
  ]);
  return {
    request: request ?? null,
    steps,
    ticketCount,
    linkedTicket: linkedTicket ?? null,
    operationCount,
  };
}

test('admin who is neither approver nor delegate cannot approve a runtime request', async () => {
  await publishItem('guard-approve', { title: '承認権限の確認' });
  const id = await createRequest('guard-approve', { note: '承認の確認', reason: '承認確認' });
  const initial = await detail(id);
  assert.equal(initial.request.version, 1);
  assert.equal(initial.request.workflow_state, 'step-0');
  assert.equal(initial.request.can_decide, false);
  await assertNotApproverOrDelegate(initial.request.route, 0);

  const before = await snapshotRequest(id);
  const denied = await act(id, admin, 1, 'approve', '管理者の承認');
  await expectForbidden(denied, 'admin approve');
  assert.deepEqual(await snapshotRequest(id), before);

  const accepted = await act(id, owner, 1, 'approve', '管理者の承認');
  const acceptedText = await accepted.text();
  assert.equal(accepted.status, 200, acceptedText);
  const completed = await detail(id);
  assert.equal(completed.request.state, 'approved');
  assert.equal(completed.request.workflow_state, 'approved');
  assert.equal(completed.history.length, 1);
  assert.equal(completed.history[0].decision, 'approve');
  assert.equal(completed.history[0].actor_id, 'service-owner');
});

test('admin who is neither approver nor delegate cannot return a runtime request', async () => {
  await publishItem('guard-return', { title: '差し戻し権限の確認' });
  const id = await createRequest('guard-return', { note: '差し戻しの確認', reason: '差し戻し確認' });
  const initial = await detail(id);
  assert.equal(initial.request.version, 1);
  assert.equal(initial.request.workflow_state, 'step-0');
  assert.equal(initial.request.can_decide, false);
  await assertNotApproverOrDelegate(initial.request.route, 0);

  const before = await snapshotRequest(id);
  const denied = await act(id, admin, 1, 'return', '内容を修正してください');
  await expectForbidden(denied, 'admin return');
  assert.deepEqual(await snapshotRequest(id), before);

  const accepted = await act(id, owner, 1, 'return', '内容を修正してください');
  const acceptedText = await accepted.text();
  assert.equal(accepted.status, 200, acceptedText);
  const returned = await detail(id);
  assert.equal(returned.request.state, 'returned');
  assert.equal(returned.request.workflow_state, 'returned');
  assert.equal(returned.history.length, 1);
  assert.equal(returned.history[0].decision, 'return');
  assert.equal(returned.history[0].reason, '内容を修正してください');
});

test('admin who is neither approver nor delegate cannot reject a runtime request', async () => {
  await publishItem('guard-reject', { title: '却下権限の確認' });
  const id = await createRequest('guard-reject', { note: '却下の確認', reason: '却下確認' });
  const initial = await detail(id);
  assert.equal(initial.request.version, 1);
  assert.equal(initial.request.workflow_state, 'step-0');
  assert.equal(initial.request.can_decide, false);
  await assertNotApproverOrDelegate(initial.request.route, 0);

  const before = await snapshotRequest(id);
  const denied = await act(id, admin, 1, 'reject', '申請の要件を満たしません');
  await expectForbidden(denied, 'admin reject');
  assert.deepEqual(await snapshotRequest(id), before);

  const accepted = await act(id, owner, 1, 'reject', '申請の要件を満たしません');
  const acceptedText = await accepted.text();
  assert.equal(accepted.status, 200, acceptedText);
  const rejected = await detail(id);
  assert.equal(rejected.request.state, 'rejected');
  assert.equal(rejected.request.workflow_state, 'rejected');
  assert.equal(rejected.history.length, 1);
  assert.equal(rejected.history[0].decision, 'reject');
  assert.equal(rejected.history[0].reason, '申請の要件を満たしません');
});

test('admin who is neither approver nor delegate cannot approve the second stage', async () => {
  await publishItem('guard-multi', { title: '第二段階の権限確認', workflow: multiWorkflow() });
  const id = await createRequest('guard-multi', { note: '第二段階の確認', reason: '多段確認' });
  const initial = await detail(id);
  assert.equal(initial.request.version, 1);
  assert.equal(initial.request.workflow_state, 'step-0');
  await assertNotApproverOrDelegate(initial.request.route, 0);

  const first = await act(id, manager, 1, 'approve', '上長の承認');
  const firstText = await first.text();
  assert.equal(first.status, 200, firstText);
  const middle = await detail(id);
  assert.equal(middle.request.version, 2);
  assert.equal(middle.request.step_index, 1);
  assert.equal(middle.request.workflow_state, 'step-1');
  assert.equal(middle.request.can_decide, false);
  await assertNotApproverOrDelegate(middle.request.route, 1);

  const before = await snapshotRequest(id);
  const denied = await act(id, admin, 2, 'approve', '第二段階の管理者承認');
  await expectForbidden(denied, 'admin second-stage approve');
  assert.deepEqual(await snapshotRequest(id), before);

  const accepted = await act(id, owner, 2, 'approve', '第二段階の管理者承認');
  const acceptedText = await accepted.text();
  assert.equal(accepted.status, 200, acceptedText);
  const completed = await detail(id);
  assert.equal(completed.request.state, 'approved');
  assert.equal(completed.request.workflow_state, 'approved');
  assert.equal(completed.history.length, 2);
  assert.deepEqual(completed.history.map((entry) => entry.step_index).sort(), [0, 1]);
  assert.ok(completed.request.ticket?.id);
});
