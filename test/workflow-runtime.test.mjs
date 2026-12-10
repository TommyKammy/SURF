import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';
import {
  renderDecisionForm,
  renderDelegationPanel,
  renderHistory,
  renderRuntimeFields,
} from '../public/workflow-runtime-ui.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const created = new Map();
let app;
let dir;
let origin;
let requester;
let manager;
let owner;
let agent;
let platformAgent;
let admin;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-workflow-runtime-'));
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
  [requester, manager, owner, agent, platformAgent, admin] = await Promise.all(
    ['requester', 'manager', 'service-owner', 'agent', 'platform-agent', 'admin'].map(login),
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

function baseFields(reason = true) {
  return [
    { key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 },
    ...(reason ? [{ key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 600, approvalOnly: true }] : []),
  ];
}

function payload(itemId, options = {}) {
  return {
    itemId,
    title: options.title ?? '実行系の確認',
    summary: options.summary ?? '段階1bの実行を確認します。',
    category: options.category ?? 'other',
    fulfillmentGroupId: options.fulfillmentGroupId ?? 'helpdesk',
    fields: options.fields ?? baseFields(),
    workflow: options.workflow ?? fixedWorkflow(),
  };
}

async function createDraft(config, baseRevision = null) {
  if (baseRevision === null) {
    const response = await call('catalog-designer', admin, config);
    return json(response);
  }
  const { itemId, ...content } = config;
  const response = await call(`catalog-designer/${itemId}/draft`, admin, {
    ...content, version: 0, baseRevision,
  }, { method: 'PUT' });
  return json(response);
}

async function publishItem(config, { baseRevision = null, draftVersion = null } = {}) {
  if (!created.has(config.itemId) || baseRevision !== null) {
    const draft = await createDraft(config, baseRevision);
    draftVersion = draft.draft.version;
    if (baseRevision === null) created.set(config.itemId, { config, draftVersion });
  }
  const expectedRevision = baseRevision ?? 0;
  const response = await call(`catalog-designer/${config.itemId}/publish`, admin, {
    draftVersion, expectedRevision,
  });
  return json(response);
}

async function ensurePublished(itemId, options = {}) {
  if (created.has(itemId)) return created.get(itemId).published;
  const published = await publishItem(payload(itemId, options));
  created.set(itemId, { ...created.get(itemId), published });
  return published;
}

async function submit(itemId, answers, { cookie = requester, revision = 1, key } = {}) {
  const response = await call('requests', cookie, { itemId, revision, answers }, { key });
  return response;
}

async function submitId(itemId, answers, options) {
  const response = await submit(itemId, answers, options);
  const body = await response.json();
  assert.ok(response.ok, `${response.status} ${response.url} ${JSON.stringify(body)}`);
  return body.targetId;
}

async function detail(id, cookie = requester) {
  return json(await call(`requests/${id}`, cookie));
}

function act(id, cookie, version, decision = 'approve', reason = '', key) {
  return call(`requests/${id}/decision`, cookie, { version, decision, reason }, { key });
}

const conditionalFields = [
  { key: 'scope', label: '利用場所', type: 'select', required: true, options: ['社内', '社外'] },
  {
    key: 'location', label: '社外の利用場所', type: 'text', required: true, maxLength: 80,
    visibleWhen: { field: 'scope', operator: 'equals', value: '社外' },
  },
  { key: 'count', label: '台数', type: 'number', required: true, min: 1, max: 20 },
  { key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 600, approvalOnly: true },
];

test('single-stage conditional form pins answers and creates one work ticket', async () => {
  await ensurePublished('runtime-single', { fields: conditionalFields, title: '端末の追加貸与' });
  const external = { scope: '社外', location: '大阪支社', count: '2', reason: '検証' };
  const id = await submitId('runtime-single', external);
  const read = await detail(id);
  assert.equal(read.request.state, 'owner');
  assert.equal(read.request.workflow_state, 'step-0');
  assert.equal(read.request.route.steps.length, 1);
  assert.equal(read.request.route.steps[0].approver_id, 'service-owner');
  assert.deepEqual(read.request.form_fields.map((entry) => entry.key), ['scope', 'location', 'count', 'reason']);
  assert.equal(read.request.answers.location, '大阪支社');
  assert.equal(read.request.can_decide, false);

  const internalId = await submitId('runtime-single', { scope: '社内', location: '無視される', count: '1', reason: '社内' });
  const internal = await detail(internalId);
  assert.equal(internal.request.answers.location ?? '', '');
  const stored = JSON.parse((await first('SELECT answers_json FROM catalog_submissions WHERE request_id = ?', internalId)).answers_json);
  assert.equal(Object.hasOwn(stored, 'location'), false);
  assert.equal((await submit('runtime-single', { scope: '社外', count: '1', reason: '欠落' })).status, 400);
  assert.equal((await submit('runtime-single', { ...external, count: '0' })).status, 400);

  const approved = await json(await act(id, owner, 1, 'approve', '確認しました'));
  assert.equal(approved.replay, false);
  const completed = await detail(id);
  assert.equal(completed.request.state, 'approved');
  assert.equal(completed.request.workflow_state, 'approved');
  assert.ok(completed.request.ticket?.id);
  assert.equal(completed.history.length, 1);
  assert.equal(completed.history[0].actor, '森 健太');
  assert.equal(completed.history[0].authority, 'direct');
  const ticket = await first('SELECT id,group_id,kind,title,description FROM tickets WHERE id = ?', completed.request.ticket.id);
  assert.equal(ticket.group_id, 'helpdesk');
  assert.equal(ticket.kind, 'request');
  assert.match(ticket.description, /大阪支社/);
  assert.match(ticket.description, /台数：2/);
  assert.doesNotMatch(ticket.description, /検証/);
  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE title = ?', '端末の追加貸与'), 1);
  const audit = JSON.parse((await first(`SELECT detail FROM operations
    WHERE target_id = ? AND action = 'catalog.decision'`, id)).detail);
  assert.equal(audit.authority, 'direct');
  assert.equal(audit.approverId, 'service-owner');
  assert.equal(audit.workTicketId, completed.request.ticket.id);
  assert.match(audit.routeDigest, /^[a-f0-9]{64}$/);
});

test('multi-stage routing keeps future approvers out of the inbox and rejects self approval', async () => {
  await ensurePublished('runtime-multi', { workflow: multiWorkflow(), title: '多段確認' });
  const id = await submitId('runtime-multi', { note: '多段の内容', reason: '多段' });
  const initial = await detail(id);
  assert.equal(initial.request.route.steps.length, 2);
  assert.equal(initial.request.route.steps[0].kind, 'manager');
  assert.equal(initial.request.route.steps[1].approver_id, 'service-owner');

  const ownerInbox = await json(await call('requests?mode=approval', owner));
  assert.equal(ownerInbox.requests.some((entry) => entry.id === id), false);
  const managerInbox = await json(await call('requests?mode=approval', manager));
  assert.equal(managerInbox.requests.some((entry) => entry.id === id), true);
  assert.equal(managerInbox.requests.find((entry) => entry.id === id).can_decide, 1);

  assert.equal((await act(id, owner, 1)).status, 404);
  assert.equal((await act(id, manager, 1, 'return', '')).status, 400);
  assert.equal((await act(id, requester, 1)).status, 403);
  await json(await act(id, manager, 1, 'approve', '上長確認'));
  const middle = await detail(id);
  assert.equal(middle.request.state, 'owner');
  assert.equal(middle.request.step_index, 1);
  assert.equal(middle.request.workflow_state, 'step-1');
  assert.equal((await act(id, manager, 2)).status, 403);
  const ownerInbox2 = await json(await call('requests?mode=approval', owner));
  assert.equal(ownerInbox2.requests.some((entry) => entry.id === id), true);
  await json(await act(id, owner, 2, 'approve', '最終確認'));
  const completed = await detail(id);
  assert.equal(completed.request.state, 'approved');
  assert.equal(completed.history.length, 2);
  assert.deepEqual(completed.history.map((entry) => entry.step_index).sort(), [0, 1]);
  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE title = ?', '多段確認'), 1);

  await ensurePublished('runtime-self', { workflow: fixedWorkflow('agent'), title: '自己承認拒否' });
  const self = await submit('runtime-self', { note: '本人', reason: '本人' }, { cookie: agent });
  assert.equal(self.status, 409);
  assert.equal((await self.json()).code, 'SELF_APPROVAL');
});

test('pins submitted revisions and makes restored versions executable', async () => {
  const config = payload('runtime-version', { title: '版固定 v1' });
  await publishItem(config);
  created.set('runtime-version', { config, published: { revision: 1 } });
  const firstId = await submitId('runtime-version', { note: 'v1 申請', reason: 'v1' });
  const before = await detail(firstId);
  assert.equal(before.request.revision, 1);
  assert.equal(before.request.title, '版固定 v1');
  assert.equal(before.request.route.steps[0].approver_id, 'service-owner');

  const secondConfig = { ...config, title: '版固定 v2', workflow: fixedWorkflow('agent') };
  await publishItem(secondConfig, { baseRevision: 1 });
  const secondId = await submitId('runtime-version', { note: 'v2 申請', reason: 'v2' }, { revision: 2 });
  const second = await detail(secondId);
  assert.equal(second.request.revision, 2);
  assert.equal(second.request.title, '版固定 v2');
  assert.equal(second.request.route.steps[0].approver_id, 'agent');
  const pinned = await detail(firstId);
  assert.equal(pinned.request.revision, 1);
  assert.equal(pinned.request.route.steps[0].approver_id, 'service-owner');
  assert.equal((await act(firstId, agent, 1)).status, 404);
  await json(await act(firstId, owner, 1, 'approve', '旧版の責任者'));
  await json(await act(secondId, agent, 1, 'approve', '新版の責任者'));
  assert.equal((await first('SELECT title FROM tickets WHERE id = ?',
    (await detail(firstId)).request.ticket.id)).title, '版固定 v1');

  const restore = await json(await call('catalog-designer/runtime-version/restore', admin, {
    revision: 1, mode: 'publish', expectedRevision: 2,
  }));
  assert.equal(restore.revision, 3);
  const restoredRevision = await first('SELECT restored_from FROM catalog_revisions WHERE item_id = ? AND revision = 3', 'runtime-version');
  assert.equal(restoredRevision.restored_from, 1);
  const restoredId = await submitId('runtime-version', { note: '復元版', reason: '復元' }, { revision: 3 });
  const restored = await detail(restoredId);
  assert.equal(restored.request.revision, 3);
  assert.equal(restored.request.title, '版固定 v1');
  assert.equal(restored.request.route.steps[0].approver_id, 'service-owner');
  assert.equal((await submit('runtime-version', { note: '固定されない', reason: 'x' }, { revision: 99 })).status, 404);
});

test('returns with a reason and resubmits the same reception number', async () => {
  await ensurePublished('runtime-resubmit');
  const id = await submitId('runtime-resubmit', { note: '最初の内容', reason: '最初' });
  await json(await act(id, owner, 1, 'return', '内容を修正してください'));
  const returned = await detail(id);
  assert.equal(returned.request.state, 'returned');
  assert.equal(returned.request.workflow_state, 'returned');
  assert.equal(returned.request.can_resubmit, true);
  assert.equal(returned.history[0].decision, 'return');
  assert.equal(returned.history[0].reason, '内容を修正してください');
  assert.equal((await call(`requests/${id}/resubmit`, requester, {
    version: 2, answers: { note: '', reason: '' },
  })).status, 400);
  assert.equal((await detail(id)).request.state, 'returned');

  const key = crypto.randomUUID();
  const resubmit = () => call(`requests/${id}/resubmit`, requester, {
    version: 2, answers: { note: '修正した内容', reason: '修正版' },
  }, { key });
  const [firstTry, secondTry] = await Promise.all([resubmit(), resubmit()]);
  assert.deepEqual([firstTry.status, secondTry.status].sort(), [200, 200]);
  assert.deepEqual((await Promise.all([firstTry.json(), secondTry.json()]))
    .map((entry) => entry.replay).sort(), [false, true]);
  assert.equal((await first('SELECT count(*) AS n FROM catalog_submissions WHERE request_id = ?', id)).n, 2);
  const resent = await detail(id);
  assert.equal(resent.request.id, id);
  assert.equal(resent.request.content_version, 2);
  assert.equal(resent.request.version, 3);
  assert.equal(resent.request.state, 'owner');
  assert.equal(resent.request.answers.note, '修正した内容');
  assert.equal(resent.history.length, 1);
  assert.equal(resent.history[0].content_version, 1);
  assert.equal((await call(`requests/${id}/resubmit`, requester, {
    version: 3, answers: { note: '', reason: '' },
  })).status, 409);
  await json(await act(id, owner, 3, 'approve', '再申請を承認'));
  const final = await detail(id);
  assert.equal(final.request.state, 'approved');
  assert.equal(final.history.length, 2);
  assert.equal(final.history[0].content_version, 2);
});

test('delegated approval honors period, cancellation, reason, qualification and inbox scope', async () => {
  await ensurePublished('runtime-delegate', { title: '代理承認の確認' });
  const now = Date.now();
  const startsAt = new Date(now - 60 * 60 * 1000).toISOString();
  const endsAt = new Date(now + 60 * 60 * 1000).toISOString();

  assert.equal((await call('approval-delegations', requester, {
    delegateId: 'agent', startsAt, endsAt, reason: '資格なし',
  })).status, 403);
  assert.equal((await call('approval-delegations', owner, {
    delegateId: 'service-owner', startsAt, endsAt, reason: '本人',
  })).status, 409);
  assert.equal((await call('approval-delegations', owner, {
    delegateId: 'requester', startsAt, endsAt, reason: 'ロール不正',
  })).status, 409);
  assert.equal((await call('approval-delegations', owner, {
    delegateId: 'agent', startsAt: endsAt, endsAt: startsAt, reason: '期間不正',
  })).status, 400);
  assert.equal((await call('approval-delegations', owner, {
    delegateId: 'agent', startsAt: '2026-02-30', endsAt, reason: '日付不正',
  })).status, 400);
  assert.equal((await call('approval-delegations', owner, {
    delegateId: 'agent', startsAt, endsAt, reason: '',
  })).status, 400);

  const createdDelegation = await json(await call('approval-delegations', owner, {
    delegateId: 'agent', startsAt, endsAt, reason: '出張中の代理',
  }));
  assert.equal(createdDelegation.delegation.effective_state, 'active');
  assert.equal(createdDelegation.delegation.reason, '出張中の代理');
  assert.equal((await call('approval-delegations', owner, {
    delegateId: 'platform-agent', startsAt, endsAt, reason: '重複',
  })).status, 409);
  const ownerOptions = await json(await call('approval-delegations/options', owner));
  assert.ok(ownerOptions.candidates.some((entry) => entry.id === 'agent'));
  assert.equal(ownerOptions.delegations[0].can_cancel, true);

  const delegatedRequest = await submitId('runtime-delegate', { note: '代理で判断', reason: '代理' });
  const agentInbox = await json(await call('requests?mode=approval', agent));
  assert.equal(agentInbox.requests.some((entry) => entry.id === delegatedRequest), true);
  const ownerInbox = await json(await call('requests?mode=approval', owner));
  assert.equal(ownerInbox.requests.some((entry) => entry.id === delegatedRequest), true);
  assert.equal((await act(delegatedRequest, platformAgent, 1)).status, 404);
  await json(await act(delegatedRequest, agent, 1, 'approve', '代理で確認しました'));
  const delegatedDetail = await detail(delegatedRequest);
  assert.equal(delegatedDetail.request.state, 'approved');
  assert.equal(delegatedDetail.history[0].actor_id, 'agent');
  assert.equal(delegatedDetail.history[0].approver_id, 'service-owner');
  assert.equal(delegatedDetail.history[0].delegated_from, 'service-owner');
  assert.equal(delegatedDetail.history[0].delegated, true);
  assert.equal(delegatedDetail.history[0].reason, '代理で確認しました');
  const delegatedAudit = JSON.parse((await first(`SELECT detail FROM operations
    WHERE target_id = ? AND action = 'catalog.decision'`, delegatedRequest)).detail);
  assert.equal(delegatedAudit.authority, 'delegate');
  assert.equal(delegatedAudit.delegatedFrom, 'service-owner');
  assert.equal(delegatedAudit.actorId, 'agent');

  const cancelledDelegation = await json(await call(`approval-delegations/${createdDelegation.targetId}/cancel`, owner, {
    version: createdDelegation.delegation.version, reason: '帰任',
  }));
  assert.equal(cancelledDelegation.delegation.effective_state, 'cancelled');
  assert.equal(cancelledDelegation.delegation.cancel_reason, '帰任');
  const cancelledRequest = await submitId('runtime-delegate', { note: '取消後', reason: '取消' });
  const cancelledInbox = await json(await call('requests?mode=approval', agent));
  assert.equal(cancelledInbox.requests.some((entry) => entry.id === cancelledRequest), false);
  assert.equal((await act(cancelledRequest, agent, 1)).status, 404);
  assert.equal((await call(`approval-delegations/${createdDelegation.targetId}/cancel`, owner, {
    version: cancelledDelegation.delegation.version, reason: '再取消',
  })).status, 409);

  const expired = await json(await call('approval-delegations', owner, {
    delegateId: 'platform-agent',
    startsAt: '2020-01-01T00:00:00.000Z',
    endsAt: '2020-01-02T00:00:00.000Z',
    reason: '期限切れの確認',
  }));
  assert.equal(expired.delegation.effective_state, 'expired');
  const expiredRequest = await submitId('runtime-delegate', { note: '期限切れ', reason: '期限' });
  const expiredInbox = await json(await call('requests?mode=approval', platformAgent));
  assert.equal(expiredInbox.requests.some((entry) => entry.id === expiredRequest), false);
  assert.equal((await act(expiredRequest, platformAgent, 1)).status, 404);
});

test('serializes concurrent create, replay, approval and cancellation with one work ticket', async () => {
  await ensurePublished('runtime-race', { title: '同時実行の確認' });
  const createKey = crypto.randomUUID();
  const [createA, createB] = await Promise.all([
    submit('runtime-race', { note: '同時作成', reason: '同時' }, { key: createKey }),
    submit('runtime-race', { note: '同時作成', reason: '同時' }, { key: createKey }),
  ]);
  assert.deepEqual([createA.status, createB.status].sort(), [200, 201]);
  const [createdA, createdB] = await Promise.all([createA.json(), createB.json()]);
  assert.equal(createdA.targetId, createdB.targetId);
  assert.deepEqual([createdA.replay, createdB.replay].sort(), [false, true]);
  const id = createdA.targetId;
  assert.equal(await count('SELECT count(*) AS n FROM catalog_requests WHERE id = ?', id), 1);

  const [raceA, raceB] = await Promise.all([
    act(id, owner, 1, 'approve', 'A'),
    act(id, owner, 1, 'approve', 'B'),
  ]);
  assert.deepEqual([raceA.status, raceB.status].sort(), [200, 409]);
  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE title = ?', '同時実行の確認'), 1);

  const replayId = await submitId('runtime-race', { note: '再送承認', reason: '再送' });
  const replayKey = crypto.randomUUID();
  const [replayA, replayB] = await Promise.all([
    act(replayId, owner, 1, 'approve', '再送', replayKey),
    act(replayId, owner, 1, 'approve', '再送', replayKey),
  ]);
  assert.deepEqual([replayA.status, replayB.status], [200, 200]);
  assert.deepEqual((await Promise.all([replayA.json(), replayB.json()]))
    .map((entry) => entry.replay).sort(), [false, true]);
  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE title = ?', '同時実行の確認'), 2);

  const cancelId = await submitId('runtime-race', { note: '取消競合', reason: '競合' });
  const [approve, cancel] = await Promise.all([
    act(cancelId, owner, 1, 'approve', '競合承認'),
    call(`requests/${cancelId}/cancel`, requester, { version: 1 }),
  ]);
  assert.equal([approve.status, cancel.status].filter((status) => status === 200).length, 1);
  const settled = await detail(cancelId);
  assert.ok(['approved', 'cancelled'].includes(settled.request.state));
  assert.equal(Boolean(settled.request.ticket), settled.request.state === 'approved');
  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE id = ?', settled.request.ticket?.id ?? 'none'), settled.request.ticket ? 1 : 0);
});

test('1a handover transfers a pinned approver and inactive groups inherit their successor', async () => {
  const createdUser = await json(await call('users', admin, {
    name: '実行 引継', email: `runtime-handover-${Date.now()}@example.test`, role: 'agent',
    group_ids: ['helpdesk'], active: true,
  }));
  const handoverOwner = createdUser.targetId;
  await ensurePublished('runtime-handover', {
    title: '引継ぎ確認', workflow: fixedWorkflow(handoverOwner),
  });
  const id = await submitId('runtime-handover', { note: '引継ぎ対象', reason: '引継ぎ' });
  const before = await json(await call(`users/${handoverOwner}`, admin));
  await json(await call(`users/${handoverOwner}`, admin, {
    version: before.user.version, active: false, successor_id: 'platform-agent',
  }, { method: 'PATCH' }));
  const handover = await first(`SELECT old_user_id,successor_id,step_index FROM catalog_approver_handovers
    WHERE request_id = ?`, id);
  assert.equal(handover.old_user_id, handoverOwner);
  assert.equal(handover.successor_id, 'platform-agent');
  assert.equal(handover.step_index, 0);
  const platformInbox = await json(await call('requests?mode=approval', platformAgent));
  assert.equal(platformInbox.requests.some((entry) => entry.id === id), true);
  const handedVersion = (await detail(id)).request.version;
  await json(await act(id, platformAgent, handedVersion, 'approve', '引継ぎ後に承認'));
  const handed = await detail(id);
  assert.equal(handed.request.state, 'approved');
  assert.equal(handed.history[0].authority, 'handover');
  assert.equal(handed.history[0].actor_id, 'platform-agent');
  assert.equal(handed.history[0].approver_id, handoverOwner);
  const futureId = await submitId('runtime-handover', { note: '引継ぎ後の新規申請', reason: '新規' });
  const future = await detail(futureId);
  assert.equal(future.request.route.steps[0].approver_id, 'platform-agent');
  await json(await act(futureId, platformAgent, 1, 'approve', '引継ぎ後の新規'));
  assert.equal((await detail(futureId)).request.state, 'approved');

  const groupName = `実行引継先 ${Date.now()}`;
  const group = await json(await call('groups', admin, {
    name: groupName, active: true, member_ids: ['agent'],
  }));
  const groupId = group.targetId;
  await ensurePublished('runtime-group', {
    title: '無効グループの承継', fulfillmentGroupId: groupId,
  });
  const groupRequest = await submitId('runtime-group', { note: 'グループ承継', reason: '承継' });
  const groupBefore = await json(await call(`groups/${groupId}`, admin));
  await json(await call(`groups/${groupId}`, admin, {
    version: groupBefore.group.version, active: false, successor_id: 'helpdesk',
  }, { method: 'PATCH' }));
  await json(await act(groupRequest, owner, 1, 'approve', 'グループ承継後'));
  const groupDetail = await detail(groupRequest);
  const fulfilled = await first('SELECT group_id FROM tickets WHERE id = ?', groupDetail.request.ticket.id);
  assert.equal(fulfilled.group_id, 'helpdesk');
});

test('legacy workflow administration carries extended forms and routes safely', async () => {
  await ensurePublished('runtime-admin', { title: '管理画面の引継ぎ' });
  const listed = await json(await call('workflows', admin));
  const item = listed.items.find((entry) => entry.item_id === 'runtime-admin');
  assert.equal(item.runtime, 1);
  assert.equal(item.owner ?? item.approver_id, 'service-owner');
  const configured = await json(await call('workflows', admin, {
    item: 'runtime-admin', version: item.revision, owner: 'agent', group: 'platform',
  }));
  assert.equal(configured.replay, false);
  const carried = await first(`SELECT revision,fulfillment_group_id,workflow_json,form_json,workflow_digest
    FROM catalog_revisions WHERE item_id = ? AND revision = 2`, 'runtime-admin');
  assert.equal(carried.fulfillment_group_id, 'platform');
  assert.equal(JSON.parse(carried.workflow_json).steps[0].approver_id, 'agent');
  assert.ok(JSON.parse(carried.form_json).length >= 2);
  assert.match(carried.workflow_digest, /^[a-f0-9]{64}$/);
  const id = await submitId('runtime-admin', { note: '管理画面から更新', reason: '更新' }, { revision: 2 });
  const request = await detail(id);
  assert.equal(request.request.route.steps[0].approver_id, 'agent');
  await json(await act(id, agent, 1, 'approve', '新しい経路'));
  const ticket = await first('SELECT group_id FROM tickets WHERE id = ?', (await detail(id)).request.ticket.id);
  assert.equal(ticket.group_id, 'platform');

  const groupWorkflow = {
    schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
    steps: [{ key: 'support', title: '担当グループ', kind: 'group', group_id: 'helpdesk' }],
  };
  await ensurePublished('runtime-admin-group', { workflow: groupWorkflow, title: 'グループ経路' });
  const groupListed = await json(await call('workflows', admin));
  const groupItem = groupListed.items.find((entry) => entry.item_id === 'runtime-admin-group');
  assert.ok(groupItem);
  const rejected = await call('workflows', admin, {
    item: 'runtime-admin-group', version: groupItem.revision, owner: 'agent', group: 'platform',
  });
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).code, 'WORKFLOW_OWNER_NOT_APPLICABLE');
});

test('workflow UI renders conditional fields, reasoned decisions and delegation periods', () => {
  const internal = renderRuntimeFields(conditionalFields, { scope: '社内' });
  assert.match(internal, /data-visible-when=/);
  assert.match(internal, /社外の利用場所/);
  assert.match(internal, /disabled/);
  const external = renderRuntimeFields(conditionalFields, { scope: '社外', location: '大阪' });
  assert.doesNotMatch(external.match(/data-field-key="location"[\s\S]*?<\/div>/)?.[0] ?? '', /disabled/);

  const decision = renderDecisionForm({
    id: 'request-1', version: 3, can_decide: true, delegated_from: 'service-owner',
    route: { current: { title: 'システム責任者', approver_name: '森 健太' } },
  });
  assert.match(decision, /value="reject"/);
  assert.match(decision, /却下・差し戻しでは理由を入力してください/);
  assert.match(decision, /代理承認/);

  const delegation = renderDelegationPanel({
    user: { id: 'service-owner' },
    candidates: [{ id: 'agent', name: '青木 直樹', role: 'agent' }],
    delegations: [{
      id: 'delegation-1', delegator_id: 'service-owner', delegator_name: '森 健太',
      delegate_id: 'agent', delegate_name: '青木 直樹',
      starts_at: '2026-12-09T00:00:00.000Z', ends_at: '2026-12-10T00:00:00.000Z',
      reason: '出張', state: 'active', effective_state: 'active', version: 2, can_cancel: true,
    }],
  });
  assert.match(delegation, /承認の委任/);
  assert.match(delegation, /青木 直樹/);
  assert.match(delegation, /data-cancel-delegation="delegation-1"/);
  assert.match(delegation, /name="startsAt"/);
  assert.match(renderHistory([{
    step_title: '上長', decision: 'return', actor: '井上 彩', content_version: 1,
    decided_at: '2026-12-09T00:00:00.000Z', reason: '修正してください',
  }]), /差し戻し/);
});
