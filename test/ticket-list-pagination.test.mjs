// Stage 6 pre-C ticket list paging and deadline filters.
//
// The normal list pages on (updated_at, number) so equal timestamps are still
// ordered and never repeated. Deadline lists scan the whole authorized,
// filtered set in bounded batches and sort by the same SLA evaluation used by
// GET /tickets/:id/sla. The test deliberately places a P1 outside the first
// 100 updated rows, plus responded, resolved and pending tickets.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

const baseCreated = '2026-12-07T00:00:00.000Z';
const sameUpdated = '2026-12-05T00:00:00.000Z';

let app;
let origin;
let agent;
let admin;
let requester;
let pager;
let dueTargetId;
let respondedId;
let resolvedId;
let pendingId;
let platformId;

before(async () => {
  app = await start();
  origin = app.url.origin;
  [agent, admin, requester] = await Promise.all(
    ['agent', 'admin', 'requester'].map((persona) => login(persona)),
  );
});

after(async () => app?.mf.dispose());

function ticketId(prefix, index) {
  return `${prefix}-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

async function login(persona) {
  const response = await call('local/login', { method: 'POST', body: { persona } });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

function call(path, { cookie, body, method = 'GET' } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  return fetch(origin + '/api/v1/' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function body(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function insertTicket({
  id, index, status = 'open', group = 'helpdesk', assignee = null,
  impact = 3, urgency = 3, createdAt = baseCreated, updatedAt = sameUpdated,
  requesterId = 'requester', resolvedAt = null,
}) {
  await app.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, requesterId, `一覧ページング ${index}`, '期限順とキーセットの試験です。', 'other',
    impact, urgency, status, group, assignee, '', createdAt, updatedAt, resolvedAt, 'incident',
  ).run();
  return id;
}

async function listPages(search, cookie, limit = 20) {
  const tickets = [];
  let cursor = null;
  for (let page = 0; page < limit; page += 1) {
    const query = new URLSearchParams(search);
    if (cursor) query.set('cursor', cursor);
    const data = await body(await call('tickets' + (query.size ? '?' + query : ''), { cookie }));
    tickets.push(...data.tickets);
    if (!data.nextCursor) return { tickets, pages: page + 1, last: data };
    cursor = data.nextCursor;
  }
  assert.fail('ticket list did not reach its end');
}

test('keyset pages include every row exactly once when updated_at is equal', async () => {
  const statements = [];
  for (let index = 1; index <= 205; index += 1) {
    statements.push(app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      ticketId('c2000000', index), 'requester', `同時刻 ${index}`, '同一更新時刻のページ試験。',
      'other', 1, 2, 'open', 'helpdesk', 'agent', '', baseCreated, sameUpdated, null, 'incident',
    ));
  }
  await app.db.batch(statements);

  const { tickets, pages, last } = await listPages('status=open', admin);
  assert.ok(pages >= 3);
  assert.equal(last.nextCursor, null);
  assert.equal(new Set(tickets.map((ticket) => ticket.id)).size, tickets.length);
  const seeded = tickets.filter((ticket) => ticket.id.startsWith('c2000000-'));
  assert.equal(seeded.length, 205);
  assert.equal(new Set(seeded.map((ticket) => ticket.number)).size, 205);
  assert.ok(seeded.every((ticket) => ticket.updated_at === sameUpdated));
});

test('deadline filter finds P1 outside the first 100 updated rows and pages without gaps', async () => {
  const statements = [];
  for (let index = 1; index <= 130; index += 1) {
    const id = ticketId('c3000000', index);
    if (index === 1) dueTargetId = id;
    statements.push(app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'requester', `期限対象 ${index}`, 'P1 未割当の期限試験。', 'other',
      3, 3, 'open', 'helpdesk', null, '', baseCreated, '2026-12-04T00:00:00.000Z', null, 'incident',
    ));
  }
  respondedId = ticketId('c3000000', 130);
  resolvedId = await insertTicket({
    id: ticketId('c3000000', 131), index: 131, status: 'resolved',
    resolvedAt: '2026-12-07T10:00:00.000Z',
  });
  platformId = await insertTicket({
    id: ticketId('c3000000', 132), index: 132, group: 'platform',
  });
  pendingId = await insertTicket({
    id: ticketId('c3000000', 133), index: 133, status: 'pending',
    updatedAt: '2026-12-07T09:02:00.000Z',
  });
  await app.db.batch(statements);
  await app.db.prepare(`INSERT INTO replies (id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,?,?,?)`).bind(
    crypto.randomUUID(), respondedId, 'agent', 'public', '初回応答済みです。',
    '2026-12-07T09:10:00.000Z',
  ).run();

  // The updating order puts these 130 P1s at the tail; the target has the
  // lowest number and is therefore outside the first 100 updated rows.
  const firstUpdated = await body(await call(
    'tickets?queue=unassigned&groupId=helpdesk&priority=1&status=open', { cookie: agent }));
  assert.equal(firstUpdated.tickets.some((ticket) => ticket.id === dueTargetId), false);

  const search = new URLSearchParams({
    queue: 'unassigned', groupId: 'helpdesk', priority: '1', status: 'open',
    due: 'first_response',
  });
  const { tickets, pages } = await listPages(search, agent);
  assert.ok(pages >= 2);
  assert.equal(tickets[0].id, dueTargetId);
  assert.equal(new Set(tickets.map((ticket) => ticket.id)).size, tickets.length);
  assert.ok(tickets.every((ticket) => ticket.priority === 1));
  assert.ok(tickets.every((ticket) => ticket.assignee === null));
  assert.ok(tickets.every((ticket) => ticket.group_name === 'IT ヘルプデスク'));
  assert.ok(tickets.every((ticket) => ticket.due?.target === 'first_response'));
  assert.equal(tickets.some((ticket) => ticket.id === respondedId), false);
  assert.equal(tickets.some((ticket) => ticket.id === resolvedId), false);
  assert.equal(tickets.some((ticket) => ticket.id === platformId), false);
  assert.equal(tickets.length, 129);

  const target = tickets.find((ticket) => ticket.id === dueTargetId);
  const sla = await body(await call('tickets/' + dueTargetId + '/sla', { cookie: agent }));
  assert.equal(target.due.dueAt, sla.sla.firstResponse.dueAt);
  assert.equal(target.due.status, sla.sla.firstResponse.status);
  assert.equal(target.due.target, 'first_response');

  const paused = await listPages(new URLSearchParams({
    queue: 'unassigned', groupId: 'helpdesk', priority: '1', due: 'first_response',
    dueState: 'paused',
  }), agent);
  assert.ok(paused.tickets.some((ticket) => ticket.id === pendingId));
  assert.ok(paused.tickets.every((ticket) => ticket.due?.paused === true));
  const pendingSla = await body(await call('tickets/' + pendingId + '/sla', { cookie: agent }));
  const pendingRow = paused.tickets.find((ticket) => ticket.id === pendingId);
  assert.equal(pendingRow.due.status, pendingSla.sla.firstResponse.status);
  assert.ok(Math.abs(Date.parse(pendingRow.due.dueAt) - Date.parse(pendingSla.sla.firstResponse.dueAt)) < 5000);

  const completedFirst = await listPages(new URLSearchParams({
    queue: 'all', groupId: 'helpdesk', priority: '1', due: 'first_response',
    dueState: 'completed',
  }), agent);
  assert.ok(completedFirst.tickets.some((ticket) => ticket.id === respondedId));

  const openResolution = await listPages(new URLSearchParams({
    queue: 'all', groupId: 'helpdesk', priority: '1', due: 'resolution',
  }), agent);
  assert.equal(openResolution.tickets.some((ticket) => ticket.id === resolvedId), false);
  const completedResolution = await listPages(new URLSearchParams({
    queue: 'all', groupId: 'helpdesk', priority: '1', due: 'resolution',
    dueState: 'completed',
  }), agent);
  assert.ok(completedResolution.tickets.some((ticket) => ticket.id === resolvedId));
});

test('pagination cursors stay bound to the viewer, filters and authorization version', async () => {
  const first = await body(await call(
    'tickets?queue=unassigned&groupId=helpdesk&priority=1&due=first_response', { cookie: agent }));
  assert.equal(typeof first.nextCursor, 'string');

  const otherViewer = await call(
    'tickets?queue=unassigned&groupId=helpdesk&priority=1&due=first_response&cursor=' +
      encodeURIComponent(first.nextCursor), { cookie: requester });
  assert.ok([400, 403].includes(otherViewer.status), await otherViewer.clone().text());

  const changedFilters = await call(
    'tickets?queue=unassigned&groupId=helpdesk&priority=2&due=first_response&cursor=' +
      encodeURIComponent(first.nextCursor), { cookie: agent });
  assert.equal(changedFilters.status, 400, await changedFilters.clone().text());

  await app.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department)
    VALUES ('pager','urn:surf:local','pager','ページ試験担当','agent','IT')`).run();
  await app.db.prepare(`INSERT INTO memberships (user_id,group_id) VALUES ('pager','helpdesk')`).run();
  pager = await login('pager');
  const pagerFirst = await body(await call(
    'tickets?queue=unassigned&groupId=helpdesk&priority=1&due=first_response', { cookie: pager }));
  assert.equal(typeof pagerFirst.nextCursor, 'string');

  await app.db.prepare(`DELETE FROM memberships WHERE user_id = 'pager'`).run();
  const revoked = await call(
    'tickets?queue=unassigned&groupId=helpdesk&priority=1&due=first_response&cursor=' +
      encodeURIComponent(pagerFirst.nextCursor), { cookie: pager });
  assert.ok([400, 403].includes(revoked.status), await revoked.clone().text());
});
