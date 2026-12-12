// Onboarding/offboarding task templates (SMB operations automation, item 4).
//
// A final approval creates the work ticket and, in the same batch, one child
// task per template task. Tasks are hidden from the requester, carry a due
// date in business days and guard their own resolution.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { publishDrillItem } from '../local/chat-drill.mjs';
import { start } from '../local/runtime.mjs';

let app;
let origin;
const cookies = {};
const personas = ['requester', 'agent', 'platform-agent', 'manager', 'service-owner', 'admin'];

before(async () => {
  app = await start();
  origin = app.url.origin;
  for (const persona of personas) cookies[persona] = await login(persona);
});

after(async () => app?.mf.dispose());

async function login(persona) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200, persona);
  return response.headers.get('set-cookie').split(';')[0];
}

async function raw(persona, path, { method, body, key } = {}) {
  const verb = method ?? (body === undefined ? 'GET' : 'POST');
  const headers = { origin, cookie: cookies[persona] };
  if (verb !== 'GET') headers['idempotency-key'] = key ?? randomUUID();
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(origin + '/api/v1/' + path, {
    method: verb, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function call(persona, path, options) {
  const result = await raw(persona, path, options);
  assert.ok(result.status < 300, `${path}: ${result.status} ${JSON.stringify(result.body)}`);
  return result.body;
}

const first = (sql, ...args) => app.db.prepare(sql).bind(...args).first();
const all = async (sql, ...args) => (await app.db.prepare(sql).bind(...args).all()).results;

let users = 0;
async function addUser(name) {
  users += 1;
  const id = `leaver-${users}`;
  await app.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department,email)
    VALUES (?,'urn:surf:local',?,?,'requester','総務',?)`).bind(id, id, name, `${id}@example.test`).run();
  return { id, email: `${id}@example.test` };
}

async function addAsset(userId, tag) {
  const created = await call('admin', 'assets', { body: {
    assetTag: tag, name: `ノート PC ${tag}`, category: 'device', status: 'in_use', groupId: 'helpdesk',
    assignedUserId: userId,
  } });
  return created.targetId;
}

async function submit(itemId, answers, revision = 1) {
  const created = await call('requester', 'requests', { body: { itemId, revision, answers } });
  return created.targetId;
}

async function approve(requestId, persona, key) {
  const { request } = await call(persona, `requests/${requestId}`);
  return raw(persona, `requests/${requestId}/decision`, {
    body: { version: request.version, decision: 'approve', reason: '' }, key,
  });
}

async function approveAll(requestId) {
  const manager = await approve(requestId, 'manager');
  assert.equal(manager.status, 200, JSON.stringify(manager.body));
  const owner = await approve(requestId, 'service-owner');
  assert.equal(owner.status, 200, JSON.stringify(owner.body));
  const { request } = await call('requester', `requests/${requestId}`);
  assert.equal(request.state, 'approved');
  return request.ticket.id;
}

const tasksOf = (parentId) => all(`SELECT k.*,t.group_id,t.status,t.requester_id,t.title AS ticket_title
  FROM ticket_tasks k JOIN tickets t ON t.id = k.ticket_id WHERE k.parent_ticket_id = ? ORDER BY k.position`, parentId);

async function setStatus(persona, id, status) {
  const { ticket } = await call(persona, `tickets/${id}`);
  return raw(persona, `tickets/${id}`, { method: 'PATCH', body: {
    version: ticket.version, status, category: ticket.category, impact: ticket.impact, urgency: ticket.urgency,
    groupId: ticket.group_id, assigneeId: ticket.assignee_id ?? null, tags: ticket.tags ?? '',
  } });
}

test('offboarding: one approval creates the tasks, hides them from the requester and guards resolution', async () => {
  const leaver = await addUser('退職 予定');
  const assets = [await addAsset(leaver.id, 'OFF-001'), await addAsset(leaver.id, 'OFF-002')];
  const requestId = await submit('offboarding', {
    email: leaver.email.toUpperCase(), lastDay: '2027-01-08', handover: '上長の共有ドライブへ移管', reason: '退職のため',
  });
  const parentId = await approveAll(requestId);

  // One batch: parent, four tasks from the starter template (v2 since the license
  // ledger added the license recall check), due dates in business days.
  const tasks = await tasksOf(parentId);
  assert.deepEqual(tasks.map((task) => [task.task_key, task.group_id, task.due_on, task.check_kind]), [
    ['handover', 'helpdesk', '2027-01-06', 'none'],
    ['account', 'platform', '2027-01-08', 'account_disabled'],
    ['assets', 'helpdesk', '2027-01-08', 'asset_recall'],
    ['licenses', 'platform', '2027-01-11', 'license_recall'],
  ]);
  for (const task of tasks) {
    assert.equal(task.template_revision, 2);
    assert.equal(task.request_id, requestId);
    assert.equal(task.requester_id, 'requester');
    assert.equal(task.status, 'open');
    assert.equal(task.subject_user_id, task.check_kind === 'none' ? null : leaver.id);
  }
  assert.match(tasks[2].ticket_title, /^退職手続き：資産の回収$/);
  const operation = await first(`SELECT detail FROM operations WHERE action = 'catalog.decision'
    AND json_extract(detail,'$.workTicketId') = ?`, parentId);
  const detail = JSON.parse(operation.detail);
  assert.equal(detail.fulfillment.revision, 2);
  assert.deepEqual(detail.fulfillment.tasks, tasks.map((task) => task.ticket_id));
  const recall = tasks[2].ticket_id;
  const linked = await all('SELECT asset_id FROM asset_tickets WHERE ticket_id = ? ORDER BY asset_id', recall);
  assert.deepEqual(linked.map((row) => row.asset_id), [...assets].sort());
  const history = await all(`SELECT kind,json_extract(detail,'$.source') AS source FROM asset_history
    WHERE asset_id = ? AND kind = 'ticket_link'`, assets[0]);
  assert.deepEqual(history.map((row) => row.source), ['fulfillment']);
  const recallTicket = await call('agent', `tickets/${recall}`);
  assert.match(recallTicket.ticket.description, /OFF-001/);
  assert.equal(recallTicket.task.parent.id, parentId);
  assert.equal(recallTicket.task.subject.held_assets, 2);
  assert.equal(recallTicket.resolution_block.code, 'ASSETS_OUTSTANDING');

  // The requester sees the parent with each task's title, state and due date only.
  const list = await call('requester', 'tickets?limit=100');
  const listed = new Set(list.tickets.map((ticket) => ticket.id));
  assert.ok(listed.has(parentId));
  for (const task of tasks) assert.ok(!listed.has(task.ticket_id));
  const hidden = await raw('requester', `tickets/${tasks[0].ticket_id}`);
  assert.equal(hidden.status, 404);
  const parentView = await call('requester', `tickets/${parentId}`);
  assert.deepEqual(parentView.tasks.map((task) => Object.keys(task).sort()), tasks.map(() => ['due_on', 'status', 'title']));
  assert.deepEqual(parentView.task_summary, { total: 4, open: 4 });
  assert.equal(parentView.resolution_block, undefined);
  const staffView = await call('agent', `tickets/${parentId}`);
  assert.equal(staffView.tasks[0].group, 'IT ヘルプデスク');
  assert.equal(staffView.tasks[1].id, null, 'a helpdesk agent cannot open the platform task');
  assert.equal(staffView.resolution_block.code, 'TASKS_OPEN');

  // Notices: the groups hear about their tasks; the requester never does.
  for (let round = 0; round < 3; round += 1) await call('admin', 'deliveries/process', { body: { limit: 100 } });
  const taskIds = tasks.map((task) => task.ticket_id);
  const notices = await all(`SELECT e.aggregate_id,m.recipient_user_id AS user_id FROM delivery_messages m
    JOIN delivery_events e ON e.id = m.event_id
    WHERE e.aggregate_id IN (SELECT value FROM json_each(?))`, JSON.stringify(taskIds));
  assert.ok(notices.length > 0);
  assert.ok(notices.every((row) => row.user_id !== 'requester'), JSON.stringify(notices));
  assert.ok(notices.some((row) => row.user_id === 'platform-agent' && row.aggregate_id === tasks[1].ticket_id));

  // Guards: parent with open tasks, recall with assets held, account still active.
  const early = await setStatus('agent', parentId, 'resolved');
  assert.equal(early.status, 409);
  assert.equal(early.body.code, 'TASKS_OPEN');
  const held = await setStatus('agent', recall, 'resolved');
  assert.equal(held.status, 409);
  assert.equal(held.body.code, 'ASSETS_OUTSTANDING');
  for (const asset of assets) {
    const { asset: current } = await call('agent', `assets/${asset}`);
    await call('agent', `assets/${asset}`, { method: 'PATCH', body: {
      version: current.version, status: 'in_stock', assignedUserId: null,
    } });
  }
  assert.equal((await setStatus('agent', recall, 'resolved')).status, 200);
  const active = await setStatus('platform-agent', tasks[1].ticket_id, 'closed');
  assert.equal(active.status, 409);
  assert.equal(active.body.code, 'ACCOUNT_ACTIVE');
  const user = await call('admin', `users/${leaver.id}`);
  await call('admin', `users/${leaver.id}`, { method: 'PATCH', body: { version: user.user.version, active: false } });
  assert.equal((await setStatus('platform-agent', tasks[1].ticket_id, 'resolved')).status, 200);
  assert.equal((await setStatus('agent', tasks[0].ticket_id, 'resolved')).status, 200);
  assert.equal((await setStatus('agent', parentId, 'resolved')).body.code, 'TASKS_OPEN');
  assert.equal((await setStatus('platform-agent', tasks[3].ticket_id, 'resolved')).status, 200);
  assert.equal((await setStatus('agent', parentId, 'resolved')).status, 200);
  const done = await call('requester', `tickets/${parentId}`);
  assert.deepEqual(done.task_summary, { total: 4, open: 0 });
  assert.equal(done.ticket.status, 'resolved');
});

test('a resent final approval creates no second set of tasks', async () => {
  const leaver = await addUser('再送 確認');
  const requestId = await submit('offboarding', { email: leaver.email, lastDay: '2027-02-05', handover: '不要' });
  assert.equal((await approve(requestId, 'manager')).status, 200);
  const { request } = await call('service-owner', `requests/${requestId}`);
  const key = randomUUID();
  const body = { version: request.version, decision: 'approve', reason: '' };
  const firstTry = await raw('service-owner', `requests/${requestId}/decision`, { body, key });
  const again = await raw('service-owner', `requests/${requestId}/decision`, { body, key });
  assert.equal(firstTry.status, 200);
  assert.equal(again.status, 200);
  assert.equal(again.body.replay, true);
  const parent = (await call('requester', `requests/${requestId}`)).request.ticket.id;
  assert.equal((await tasksOf(parent)).length, 4);
  assert.equal((await first(`SELECT count(*) AS n FROM tickets WHERE parent_ticket_id = ?`, parent)).n, 4);
});

test('an offboarding request whose subject cannot be resolved is not approved', async () => {
  const before = (await first('SELECT count(*) AS n FROM tickets')).n;
  const requestId = await submit('offboarding', { email: 'nobody@example.test', lastDay: '2027-02-05', handover: '不要' });
  assert.equal((await approve(requestId, 'manager')).status, 200);
  const refused = await approve(requestId, 'service-owner');
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, 'SUBJECT_NOT_FOUND');
  assert.match(refused.body.message, /nobody@example\.test/);
  const { request } = await call('service-owner', `requests/${requestId}`);
  assert.equal(request.state, 'owner');
  assert.equal((await first('SELECT count(*) AS n FROM tickets')).n, before);
});

test('templates are saved as revisions by administrators only, and an item without one is unchanged', async () => {
  const listed = await call('admin', 'fulfillment-templates');
  const offItem = listed.items.find((item) => item.item_id === 'offboarding');
  assert.equal(offItem.revision, 2);
  assert.equal(offItem.task_count, 4);
  assert.deepEqual(offItem.checks.sort(), ['account_disabled', 'asset_recall', 'license_recall']);
  assert.equal((await raw('agent', 'fulfillment-templates')).status, 403);

  const read = await call('admin', 'fulfillment-templates/onboarding');
  assert.equal(read.revision, 1);
  assert.deepEqual(read.item.fields.filter((entry) => entry.type === 'date').map((entry) => entry.key), ['startDate']);
  const task = { key: 'account', title: 'アカウントの作成', groupId: 'platform', dueField: 'startDate', dueOffset: -3, check: 'none', note: '' };
  const save = (persona, body) => raw(persona, 'fulfillment-templates/onboarding', { method: 'PUT', body });
  assert.equal((await save('agent', { revision: 1, subjectField: null, tasks: [task] })).status, 403);
  const refusals = [
    [{ ...task, groupId: 'no-such-group' }, /担当グループ/],
    [{ ...task, dueField: 'team' }, /日付項目/],
    [{ ...task, check: 'asset_recall' }, /対象者の項目/],
    [{ ...task, dueOffset: 61 }, /-60〜60/],
  ];
  for (const [bad, message] of refusals) {
    const refused = await save('admin', { revision: 1, subjectField: null, tasks: [bad] });
    assert.equal(refused.status, 400, JSON.stringify(bad));
    assert.match(refused.body.message, message);
  }
  const duplicate = await save('admin', { revision: 1, subjectField: null, tasks: [task, task] });
  assert.match(duplicate.body.message, /重複/);
  const notText = await save('admin', { revision: 1, subjectField: 'startDate', tasks: [task] });
  assert.match(notText.body.message, /1行テキスト/);

  const saved = await save('admin', { revision: 1, subjectField: null, tasks: [task, { ...task, key: 'device', title: '端末の準備', groupId: 'helpdesk', dueOffset: -2 }] });
  assert.equal(saved.status, 201);
  assert.equal(saved.body.revision, 2);
  const stale = await save('admin', { revision: 1, subjectField: null, tasks: [task] });
  assert.equal(stale.status, 409);
  const history = (await call('admin', 'fulfillment-templates/onboarding')).history;
  assert.deepEqual(history.map((row) => [row.revision, row.task_count]), [[2, 2], [1, 3]]);
  await assert.rejects(app.db.prepare(`UPDATE fulfillment_templates SET created_by = 'admin' WHERE item_id = 'onboarding'`).run());

  // Business days follow the current SLA calendar, here with a holiday and the year-end closure.
  await app.db.prepare(`INSERT INTO sla_calendar_revisions
    (revision,business_days,start_time,end_time,holidays,alert_lead_minutes,escalation_after_minutes,
     escalation_group_id,created_at,created_by,year_end_closure)
    SELECT max(revision)+1,'[1,2,3,4,5]','09:00','17:30','["2027-01-11"]',30,0,NULL,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL,1 FROM sla_calendar_revisions`).run();
  await app.db.prepare(`UPDATE sla_calendar_state SET current_revision = (SELECT max(revision) FROM sla_calendar_revisions)`).run();
  const onboarding = await submit('onboarding', {
    name: '入社 予定', email: 'new.hire@example.test', startDate: '2027-01-05', team: '総務', device: 'MacBook',
  });
  const parent = await approveAll(onboarding);
  const tasks = await tasksOf(parent);
  assert.deepEqual(tasks.map((row) => [row.task_key, row.due_on, row.template_revision, row.subject_user_id]), [
    ['account', '2026-12-25', 2, null],
    ['device', '2026-12-28', 2, null],
  ]);
  const leaver = await addUser('祝日 確認');
  const offboarding = await submit('offboarding', { email: leaver.email, lastDay: '2027-01-08', handover: '不要' });
  const off = await tasksOf(await approveAll(offboarding));
  assert.equal(off.find((row) => row.task_key === 'licenses').due_on, '2027-01-12');

  // An item without a template still creates exactly one work ticket.
  const loan = await submit('pc-loan', { model: 'MacBook', startDate: '2027-01-12', pickup: '3F', reason: '貸与' });
  const loanTicket = await approveAll(loan);
  assert.equal((await tasksOf(loanTicket)).length, 0);
  assert.equal((await call('requester', `tickets/${loanTicket}`)).tasks, undefined);
});

test('published designer items take a template too, and task tickets cannot be merged', async () => {
  const itemId = 'fulfil-runtime-check';
  await publishDrillItem((persona, path, options) => call(persona, path, options), itemId);
  const read = await call('admin', `fulfillment-templates/${itemId}`);
  assert.equal(read.template, null);
  await call('admin', `fulfillment-templates/${itemId}`, { method: 'PUT', body: {
    revision: 0, subjectField: null, tasks: [
      { key: 'prepare', title: '準備', groupId: 'helpdesk', dueField: 'approval', dueOffset: 2, check: 'none', note: '準備する' },
      { key: 'grant', title: '権限付与', groupId: 'platform', dueField: 'approval', dueOffset: 0, check: 'none', note: '' },
    ],
  } });
  const { item } = await call('requester', `catalog/${itemId}`);
  const requestId = await submit(itemId, { note: '確認です', reason: '試験' }, item.revision);
  const parent = await approveAll(requestId);
  const tasks = await tasksOf(parent);
  assert.deepEqual(tasks.map((row) => [row.task_key, row.group_id, row.template_revision]),
    [['prepare', 'helpdesk', 1], ['grant', 'platform', 1]]);
  const operation = await first(`SELECT detail FROM operations WHERE action = 'catalog.decision'
    AND json_extract(detail,'$.workTicketId') = ?`, parent);
  assert.equal(JSON.parse(operation.detail).fulfillment.revision, 1);

  const other = await call('requester', 'tickets', { body: {
    title: '統合の確認', description: '統合できないことの確認です。', category: 'other', impact: 1, urgency: 1,
  } });
  const preview = await call('agent', `tickets/${tasks[0].ticket_id}/merge?targetId=${other.targetId}`);
  assert.equal(preview.blocked, true);
  assert.ok(preview.warnings.some((warning) => warning.code === 'TASK_LINKED'));
  const { ticket: source } = await call('agent', `tickets/${tasks[0].ticket_id}`);
  const { ticket: target } = await call('agent', `tickets/${other.targetId}`);
  const merged = await raw('agent', `tickets/${tasks[0].ticket_id}/merge`, { body: {
    targetId: other.targetId, sourceVersion: source.version, targetVersion: target.version,
  } });
  assert.equal(merged.status, 409);
  assert.equal(merged.body.code, 'TASK_LINKED');
  const intoParent = await raw('agent', `tickets/${other.targetId}/merge`, { body: {
    targetId: parent, sourceVersion: target.version, targetVersion: (await call('agent', `tickets/${parent}`)).ticket.version,
  } });
  assert.equal(intoParent.status, 409);
});
