import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { inboxPage, inboxPanel, inboxUiRoutes } from '../public/routes/inbox.js';

const vpn = 'c0000000-0000-4000-8000-000000000001';
const pending = 'c0000000-0000-4000-8000-000000000002';
const unassigned = 'c0000000-0000-4000-8000-000000000003';
let app;
let dir;
let origin;
let requester;
let agent;
let platformAgent;
let manager;
let serviceOwner;
let admin;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-inbox-test-'));
  app = await start({ persist: dir });
  origin = app.url.origin;
  [requester, agent, platformAgent, manager, serviceOwner, admin] = await Promise.all([
    'requester', 'agent', 'platform-agent', 'manager', 'service-owner', 'admin',
  ].map(login));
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
    headers.origin = originHeader;
    headers['idempotency-key'] = key ?? crypto.randomUUID();
    if (payload !== undefined) headers['content-type'] = 'application/json';
  }
  return fetch(origin + '/api/v1/' + path, {
    method: verb,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

function patch(path, cookie, payload) {
  return call(path, cookie, payload, { method: 'PATCH' });
}

function mutate(path, cookie, payload) {
  return call(path, cookie, payload, { method: 'POST' });
}

async function login(persona) {
  const response = await call('local/login', null, { persona });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function json(response) {
  const body = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(body)}`);
  return body;
}

async function inbox(cookie) {
  return json(await call('inbox', cookie));
}

function find(data, targetId, type) {
  return data.items.find((item) => item.targetId === targetId && (!type || item.type === type));
}

async function markRead(cookie, item) {
  return json(await mutate('inbox/read', cookie, {
    targetType: item.type, targetId: item.targetId, targetVersion: item.version,
  }));
}

async function seedChange({ state = 'review', owner = 'agent', approver = 'admin', reviewer = 'platform-agent' } = {}) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const end = new Date(Date.now() + 86_400_000).toISOString();
  const createdEvent = crypto.randomUUID();
  const revisionEvent = crypto.randomUUID();
  const approvalEvent = crypto.randomUUID();
  const approvalId = state === 'review' ? crypto.randomUUID() : null;
  const hash = 'a'.repeat(64);
  const operations = [
    ['change.create', createdEvent, 'b'.repeat(64)],
    ['change.edit', revisionEvent, 'c'.repeat(64)],
  ];
  if (approvalId) operations.push(['change.submit', approvalEvent, 'd'.repeat(64)]);
  const statements = operations.map(([action, event, digest]) => app.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(event, owner, crypto.randomUUID(), action, id, digest, crypto.randomUUID(), now, '{}'));
  statements.push(app.db.prepare(`INSERT INTO changes
    (id,ticket_id,owner_id,approver_id,reviewer_id,created_by,created_event_id,state,version,revision,
     current_approval_id,title,purpose,impact,risk,implementation_plan,test_plan,backout_plan,
     planned_start,planned_end,snapshot_hash,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, vpn, owner, approver, reviewer, owner, createdEvent, state, state === 'review' ? 2 : 1, 1,
      approvalId, 'VPN 認証設定の変更', '認証タイムアウトを調整する', 'VPN 接続', 'low',
      '段階適用', '接続確認', '設定を戻す', now, end, hash, now, now));
  statements.push(app.db.prepare(`INSERT INTO change_revisions
    (change_id,revision,snapshot,snapshot_hash,reason,actor_id,event_id,created_at)
    VALUES (?,?,?,?,?,?,?,?)`)
    .bind(id, 1, JSON.stringify({ type: 'normal' }), hash, '作成', owner, revisionEvent, now));
  if (approvalId) {
    statements.push(app.db.prepare(`INSERT INTO change_approvals
      (id,change_id,revision,snapshot_hash,approver_id,requested_by,requested_event_id,expires_at,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(approvalId, id, 1, hash, approver, owner, approvalEvent, end, now));
  }
  await app.db.batch(statements);
  return { id, approvalId, end };
}

test('applies the inbox receipt migration and mounts the normal authenticated route', async () => {
  const table = await app.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='inbox_reads'").first();
  assert.equal(table?.name, 'inbox_reads');
  assert.equal(await app.db.prepare('PRAGMA quick_check').first('quick_check'), 'ok');

  assert.equal((await call('inbox', null)).status, 401);
  const agentInbox = await inbox(agent);
  assert.equal(agentInbox.viewer.id, 'agent');
  assert.ok(agentInbox.items.some((item) => item.targetId === unassigned && item.work === 'group_work'));
  assert.ok(agentInbox.items.some((item) => item.targetId === vpn && item.work === 'assigned_work'));
  assert.equal((await inbox(requester)).items.length, 0);
  assert.equal((await inbox(platformAgent)).items.some((item) => item.targetId === vpn), false);
  const due = find(agentInbox, vpn, 'ticket');
  assert.ok(due.dueAt, 'SLA deadline is projected separately from unread');
  assert.equal(due.unread, true);
  assert.equal(due.actionRequired, true);
});

test('read receipts are per user and per version, and terminal work leaves my inbox', async () => {
  let before = await inbox(agent);
  const item = find(before, vpn, 'ticket');
  const read = await markRead(agent, item);
  assert.equal(read.ok, true);
  assert.equal(read.targetVersion, item.version);
  assert.equal(read.item.unread, false);

  let after = await inbox(agent);
  assert.equal(find(after, vpn, 'ticket').unread, false);
  assert.equal(find(after, vpn, 'ticket').actionRequired, true, 'read does not hide undecided work');
  assert.equal(after.counts.total, before.counts.total);
  assert.equal(after.counts.unread, before.counts.unread - 1);
  assert.equal(find(after, vpn, 'ticket').dueAt, item.dueAt, 'deadline is independent of read state');
  assert.equal(find(await inbox(platformAgent), vpn), undefined);
  assert.equal(find(await inbox(requester), vpn), undefined);

  const detail = (await json(await call('tickets/' + vpn, agent))).ticket;
  await json(await patch('tickets/' + vpn, agent, {
    version: detail.version, status: detail.status, category: detail.category,
    impact: detail.impact, urgency: detail.urgency, groupId: detail.group_id,
    assigneeId: detail.assignee_id, tags: detail.tags,
  }));
  const bumped = find(await inbox(agent), vpn, 'ticket');
  assert.equal(bumped.unread, true, 'a new version is new again');
  assert.notEqual(bumped.version, item.version);
  assert.notEqual(bumped.readKey, item.readKey);

  const stale = await mutate('inbox/read', agent, {
    targetType: 'ticket', targetId: vpn, targetVersion: item.version,
  });
  assert.equal(stale.status, 409);

  await json(await patch('tickets/' + vpn, agent, {
    version: bumped.version, status: 'resolved', category: detail.category,
    impact: detail.impact, urgency: detail.urgency, groupId: detail.group_id,
    assigneeId: detail.assignee_id, tags: detail.tags,
  }));
  assert.equal(find(await inbox(agent), vpn), undefined, 'resolved work disappears');
});

test('catalog roles keep their own unread state and a read approval stays undecided', async () => {
  const catalog = (await json(await call('catalog/pc-loan', requester))).item;
  const created = await json(await mutate('requests', requester, {
    itemId: catalog.item_id, revision: catalog.revision,
    answers: { model: 'Windows ノート', startDate: '2026-12-15', pickup: '東京本社', reason: '受信箱の受入' },
  }));
  const id = created.targetId;

  const own = find(await inbox(requester), id, 'catalog_request');
  assert.equal(own.work, 'own_request');
  assert.equal(own.unread, true);
  assert.equal(own.actionRequired, false);
  const approval = find(await inbox(manager), id, 'catalog_request');
  assert.equal(approval.work, 'approval');
  assert.equal(approval.actionRequired, true);
  assert.equal(find(await inbox(serviceOwner), id), undefined);

  const read = await markRead(manager, approval);
  assert.equal(read.counts.unread, 0);
  const still = find(await inbox(manager), id, 'catalog_request');
  assert.equal(still.unread, false);
  assert.equal(still.actionRequired, true, 'manager still has to decide');
  assert.equal(find(await inbox(requester), id).unread, true, 'reader isolation');

  await json(await mutate('requests/' + id + '/decision', manager, {
    version: still.version, decision: 'approve', reason: '',
  }));
  assert.equal(find(await inbox(manager), id), undefined);
  const ownerItem = find(await inbox(serviceOwner), id, 'catalog_request');
  assert.equal(ownerItem.unread, true, 'the next approver gets a new item');
  assert.equal(ownerItem.actionRequired, true);
  assert.equal(find(await inbox(requester), id, 'catalog_request').unread, true);

  await markRead(serviceOwner, ownerItem);
  await json(await mutate('requests/' + id + '/decision', serviceOwner, {
    version: ownerItem.version, decision: 'approve', reason: '',
  }));
  for (const cookie of [requester, manager, serviceOwner]) {
    assert.equal(find(await inbox(cookie), id), undefined, 'approved request is no longer current work');
  }
});

test('current membership gates assigned and queued tickets, and hidden targets cannot be marked read', async () => {
  const before = await inbox(agent);
  assert.ok(find(before, pending, 'ticket'));
  assert.ok(find(before, unassigned, 'ticket'));

  await app.db.prepare("DELETE FROM memberships WHERE user_id = 'agent' AND group_id = 'helpdesk'").run();
  const hidden = await inbox(agent);
  assert.equal(find(hidden, pending, 'ticket'), undefined);
  assert.equal(find(hidden, unassigned, 'ticket'), undefined);
  assert.equal(hidden.counts.total, 0);
  assert.equal(JSON.stringify(hidden).includes('新入社員のアカウント発行'), false);
  assert.equal(JSON.stringify(hidden).includes('会議室のディスプレイ'), false);
  const denied = await mutate('inbox/read', agent, {
    targetType: 'ticket', targetId: unassigned,
  });
  assert.equal(denied.status, 404);

  await app.db.prepare("INSERT INTO memberships(user_id,group_id) VALUES('agent','helpdesk')").run();
  const restored = await inbox(agent);
  assert.ok(find(restored, pending, 'ticket'));
  assert.ok(find(restored, unassigned, 'ticket'));
});

test('change plans appear only for assigned roles with a separate approval deadline', async () => {
  const change = await seedChange();
  const adminBefore = await inbox(admin);
  const approval = find(adminBefore, change.id, 'change');
  assert.equal(approval.work, 'change_approval');
  assert.equal(approval.actionRequired, true);
  assert.equal(approval.unread, true);
  assert.equal(approval.dueKind, 'approval_expiry');
  assert.ok(approval.dueAt);

  const ownerItem = find(await inbox(agent), change.id, 'change');
  assert.equal(ownerItem.work, 'change_plan');
  assert.equal(ownerItem.actionRequired, false);
  assert.equal(find(await inbox(platformAgent), change.id, 'change').work, 'change_plan');
  assert.equal(find(await inbox(requester), change.id, 'change'), undefined);

  const read = await markRead(admin, approval);
  assert.equal(read.item.unread, false);
  assert.equal(read.item.actionRequired, true);
  const after = find(await inbox(admin), change.id, 'change');
  assert.equal(after.unread, false);
  assert.equal(after.dueAt, approval.dueAt, 'approval deadline survives read');
  assert.equal(find(await inbox(agent), change.id, 'change').unread, true, 'another user keeps their own unread state');

  const moved = await mutate('inbox/read', admin, {
    targetType: 'change', targetId: change.id, targetVersion: approval.version + 1,
  });
  assert.equal(moved.status, 409);

  await app.db.prepare("UPDATE changes SET state='reviewed',version=version+1,updated_at=? WHERE id=?")
    .bind(new Date().toISOString(), change.id).run();
  assert.equal(find(await inbox(admin), change.id, 'change'), undefined);
});

test('extended workflow uses the effective approver and an active delegate, not legacy columns', async () => {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const event = crypto.randomUUID();
  const delegationEvent = crypto.randomUUID();
  const delegationId = crypto.randomUUID();
  const route = {
    schema: 'surf.catalog.route', schemaVersion: 1, workflow_revision: 1,
    workflow_digest: 'workflow-digest', content_digest: null, requester_id: 'requester',
    resolved_at: now,
    steps: [{
      key: 'approve', title: '上長承認', kind: 'fixed',
      approver_id: 'manager', approver_name: '井上 彩', candidates: [],
    }],
  };
  await app.db.batch([
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(event, 'requester', crypto.randomUUID(), 'catalog.submit', id,
        'e'.repeat(64), crypto.randomUUID(), now, '{}'),
    app.db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,
       created_at,updated_at,route_json,route_digest,step_index,workflow_state)
      VALUES (?,?,?,?,?,?,1,1,'manager',?,?,?,?,0,'step-0')`)
      .bind(id, 'pc-loan', 1, 'requester', 'manager', 'service-owner', now, now,
        JSON.stringify(route), 'f'.repeat(64)),
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(delegationEvent, 'manager', crypto.randomUUID(), 'catalog.delegation.create',
        delegationId, '1'.repeat(64), crypto.randomUUID(), now, '{}'),
    app.db.prepare(`INSERT INTO catalog_approval_delegations
      (id,delegator_id,delegate_id,starts_at,ends_at,reason,state,version,created_at,updated_at,event_id)
      VALUES (?,?,?,?,?,?,'active',1,?,?,?)`)
      .bind(delegationId, 'manager', 'agent',
        new Date(Date.now() - 3_600_000).toISOString(),
        new Date(Date.now() + 3_600_000).toISOString(), '受信箱の代理受入', now, now, delegationEvent),
  ]);

  const own = find(await inbox(requester), id, 'catalog_request');
  assert.equal(own.work, 'own_request');
  assert.equal(own.stepTitle, '上長承認');
  const direct = find(await inbox(manager), id, 'catalog_request');
  assert.equal(direct.work, 'approval');
  assert.equal(direct.actionRequired, true);
  assert.equal(direct.delegatedFrom, null);
  const delegated = find(await inbox(agent), id, 'catalog_request');
  assert.equal(delegated.work, 'approval');
  assert.equal(delegated.delegatedFrom.id, 'manager');
  assert.equal(find(await inbox(platformAgent), id, 'catalog_request'), undefined);

  await markRead(agent, delegated);
  assert.equal(find(await inbox(agent), id, 'catalog_request').unread, false);
  assert.equal(find(await inbox(manager), id, 'catalog_request').unread, true,
    'delegate read does not read for the delegator');

  await app.db.prepare('UPDATE catalog_approval_delegations SET ends_at=? WHERE id=?')
    .bind(new Date(Date.now() - 60_000).toISOString(), delegationId).run();
  assert.equal(find(await inbox(agent), id, 'catalog_request'), undefined,
    'an expired delegation is re-evaluated on every projection');
  assert.ok(find(await inbox(manager), id, 'catalog_request'));

  await app.db.prepare(`INSERT INTO catalog_approver_handovers
    (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
    VALUES (?,?,?,?,?,?)`)
    .bind(id, 1, 0, 'manager', 'platform-agent', new Date().toISOString()).run();
  assert.equal(find(await inbox(manager), id, 'catalog_request'), undefined,
    'a handed-over route follows the current effective approver');
  const handedOver = find(await inbox(platformAgent), id, 'catalog_request');
  assert.equal(handedOver.work, 'approval');
  assert.equal(handedOver.approver.id, 'platform-agent');

  await app.db.prepare("UPDATE catalog_requests SET state='returned',workflow_state='returned',version=version+1,updated_at=? WHERE id=?")
    .bind(new Date().toISOString(), id).run();
  const returned = find(await inbox(requester), id, 'catalog_request');
  assert.equal(returned.state, 'returned');
  assert.equal(returned.actionRequired, true, 'a returned extended request stays actionable for the requester');
  assert.equal(find(await inbox(platformAgent), id, 'catalog_request'), undefined);
});

test('the body ES module exposes the shared route contract and aligned state list markup', () => {
  assert.equal(typeof inboxPage, 'function');
  assert.equal(typeof inboxPanel, 'function');
  assert.ok(inboxUiRoutes.includes('#inbox'));
  const page = inboxPage({
    counts: { total: 1, unread: 1, action: 1, due: 1, overdue: 0 },
    items: [{
      id: 'ticket:c0000000-0000-4000-8000-000000000001', type: 'ticket',
      targetId: vpn, number: 'INC-0001', title: '社内 VPN に接続できない', state: 'open',
      work: 'assigned_work', actionRequired: true, unread: true, readKey: '1', version: 1,
      updatedAt: new Date().toISOString(), dueAt: new Date(Date.now() + 60_000).toISOString(),
      dueKind: 'first_response', overdue: false, link: '#ticket/' + vpn, canOpen: true,
      requester: { id: 'requester', name: '佐藤 美咲' }, assignee: { id: 'agent', name: '青木 直樹' },
      group: { id: 'helpdesk', name: 'IT ヘルプデスク' }, owner: null, approver: null, reviewer: null,
    }],
    truncated: false,
  }, 'all', '', '');
  assert.match(page, /approval-list/);
  assert.match(page, /operation-state/);
  assert.match(page, /新着/);
  assert.match(page, /期限/);
  const panel = inboxPanel({
    id: 'ticket:' + vpn, type: 'ticket', targetId: vpn, number: 'INC-0001',
    title: '社内 VPN に接続できない', state: 'open', work: 'assigned_work',
    actionRequired: true, unread: true, readKey: '1', version: 1,
    updatedAt: new Date().toISOString(), dueAt: null, dueKind: null, overdue: false,
    link: '#ticket/' + vpn, canOpen: true, requester: null, assignee: null,
    group: null, owner: null, approver: null, reviewer: null,
  });
  assert.match(panel, /inbox-read/);
  assert.match(panel, /対象を開く/);
});
