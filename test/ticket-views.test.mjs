// Saved views above the ticket list (UI refinement C).
//
// GET /tickets/views counts each tab with the same rule as the list the tab
// opens, so a count can never disagree with what the user sees after a click.
// Tickets outside the viewer's groups are absent from both, and the plain
// updated-order list now carries each row's nearest deadline for staff.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

let app;
let origin;
let agent;
let admin;
let requester;

before(async () => {
  app = await start();
  origin = app.url.origin;
  [agent, admin, requester] = await Promise.all(
    ['agent', 'admin', 'requester'].map((persona) => login(persona)),
  );
});

after(async () => app?.mf.dispose());

function ticketId(index) {
  return `c5000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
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

async function listPages(search, cookie) {
  const tickets = [];
  let cursor = null;
  for (let page = 0; page < 20; page += 1) {
    const query = new URLSearchParams(search);
    if (cursor) query.set('cursor', cursor);
    const data = await body(await call('tickets' + (query.size ? '?' + query : ''), { cookie }));
    tickets.push(...data.tickets);
    if (!data.nextCursor) return tickets;
    cursor = data.nextCursor;
  }
  assert.fail('ticket list did not reach its end');
}

async function insertTicket({ index, status = 'open', group = 'helpdesk', assignee = null, at, resolvedAt = null }) {
  await app.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    ticketId(index), 'requester', `ビュー件数 ${index}`, '保存済みビューの件数試験です。', 'other',
    2, 2, status, group, assignee, '', at, at, resolvedAt, 'incident',
  ).run();
  return ticketId(index);
}

const old = '2026-11-02T00:00:00.000Z';
let overdueId;
let platformId;

const views = {
  mine: 'queue=mine&due=any',
  unassigned: 'queue=unassigned&due=any&groupId=helpdesk',
  group: 'queue=group&due=any&groupId=helpdesk',
  overdue: 'due=any&dueState=overdue',
  all: '',
};

test('each view count equals the list its tab opens and skips other groups', async () => {
  const now = new Date().toISOString();
  overdueId = await insertTicket({ index: 1, at: old });
  await insertTicket({ index: 2, assignee: 'agent', at: now });
  await insertTicket({ index: 3, status: 'pending', at: now });
  platformId = await insertTicket({ index: 4, group: 'platform', at: old });
  await insertTicket({ index: 5, status: 'resolved', at: old, resolvedAt: now });

  const counts = (await body(await call('tickets/views?groupId=helpdesk', { cookie: agent }))).views;
  for (const [key, search] of Object.entries(views)) {
    assert.equal(counts[key], (await listPages(search, agent)).length, key);
  }
  assert.ok(counts.mine >= 1);
  assert.ok(counts.unassigned >= 2);
  const overdue = await listPages(views.overdue, agent);
  assert.ok(overdue.some((ticket) => ticket.id === overdueId));
  assert.equal(overdue.some((ticket) => ticket.id === platformId), false);
  assert.ok(overdue.every((ticket) => ticket.due?.status === 'overdue'));

  // An admin sees the other group's ticket in both the count and the list.
  const adminCounts = (await body(await call('tickets/views?groupId=helpdesk', { cookie: admin }))).views;
  const adminOverdue = await listPages(views.overdue, admin);
  assert.equal(adminCounts.overdue, adminOverdue.length);
  assert.ok(adminOverdue.some((ticket) => ticket.id === platformId));
  assert.ok(adminCounts.overdue > counts.overdue);

  // A group outside the agent's memberships is refused, and no group means
  // the group views have no count rather than a misleading zero.
  assert.equal((await call('tickets/views?groupId=platform', { cookie: agent })).status, 403);
  const ungrouped = (await body(await call('tickets/views', { cookie: agent }))).views;
  assert.equal(ungrouped.group, null);
  assert.equal(ungrouped.unassigned, null);
  assert.equal(ungrouped.overdue, counts.overdue);
});

test('requesters get their own two views without deadlines', async () => {
  const counts = (await body(await call('tickets/views', { cookie: requester }))).views;
  assert.deepEqual(Object.keys(counts).sort(), ['all', 'mine']);
  assert.equal(counts.mine, (await listPages('queue=mine', requester)).length);
  assert.equal(counts.all, (await listPages('', requester)).length);
  const list = await body(await call('tickets', { cookie: requester }));
  assert.ok(list.tickets.length > 0);
  assert.ok(list.tickets.every((ticket) => ticket.due === undefined));
});

test('the updated list carries the nearest open deadline for staff', async () => {
  const list = await listPages('', agent);
  const row = list.find((ticket) => ticket.id === overdueId);
  assert.equal(row.due.status, 'overdue');
  assert.ok(row.due.targetMinutes > 0);
  assert.ok(row.due.usedMinutes >= row.due.targetMinutes);
  const { sla } = await body(await call('tickets/' + overdueId + '/sla', { cookie: agent }));
  const nearest = [sla.firstResponse, sla.resolution]
    .filter((target) => target.completedAt === null)
    .sort((left, right) => (left.dueAt < right.dueAt ? -1 : 1))[0];
  assert.equal(row.due.dueAt, nearest.dueAt);
  assert.equal(row.due.targetMinutes, nearest.targetMinutes);

  // The deadline is advisory data; it must not change the list revision.
  const first = await body(await call('tickets', { cookie: agent }));
  const revision = await body(await call('tickets/revision', { cookie: agent }));
  assert.equal(first.revision, revision.revision);
});

// The counts read stored deadlines (migration 0033) instead of evaluating every
// open ticket, so they must still equal the fully evaluated lists through
// pauses, resumes and stale or missing stored rows.
test('stored deadlines count the same overdue tickets as the evaluated list', async () => {
  const minutes = (value) => new Date(Date.now() + value * 60_000).toISOString();
  const pause = async (id, startedAt, endedAt = null) => {
    if (endedAt) {
      await app.db.prepare('INSERT INTO ticket_sla_pauses (ticket_id,started_at,ended_at) VALUES (?,?,?)')
        .bind(id, startedAt, endedAt).run();
    } else {
      await app.db.prepare("UPDATE tickets SET status = 'pending', updated_at = ? WHERE id = ?").bind(startedAt, id).run();
    }
  };
  const agree = async (label) => {
    const counts = (await body(await call('tickets/views?groupId=helpdesk', { cookie: agent }))).views;
    for (const [key, search] of Object.entries(views)) {
      assert.equal(counts[key], (await listPages(search, agent)).length, `${label}: ${key}`);
    }
    const adminCounts = (await body(await call('tickets/views?groupId=helpdesk', { cookie: admin }))).views;
    assert.equal(adminCounts.overdue, (await listPages(views.overdue, admin)).length, `${label}: admin overdue`);
    return listPages(views.overdue, agent);
  };

  // Paused after its deadline: still overdue while pending.
  const pausedLate = await insertTicket({ index: 11, at: old });
  await pause(pausedLate, '2026-11-20T00:00:00.000Z');
  // Paused before its deadline: not overdue while pending.
  const pausedEarly = await insertTicket({ index: 12, at: minutes(-20) });
  await pause(pausedEarly, minutes(-10));
  // A long closed pause pushed the deadline past now: running, not overdue.
  const resumed = await insertTicket({ index: 13, assignee: 'agent', at: old });
  await pause(resumed, '2026-11-02T00:01:00.000Z', minutes(-1));

  let overdue = (await agree('first read')).map((ticket) => ticket.id);
  assert.ok(overdue.includes(pausedLate));
  assert.equal(overdue.includes(pausedEarly), false);
  assert.equal(overdue.includes(resumed), false);
  const stored = await app.db.prepare('SELECT ticket_id FROM ticket_sla_due WHERE ticket_id IN (?,?,?)')
    .bind(pausedLate, pausedEarly, resumed).all();
  assert.deepEqual(stored.results.map((row) => row.ticket_id).sort(), [pausedLate, pausedEarly, resumed].sort());

  // Resuming closes the pause through a trigger; the stored row goes stale and
  // the next count recomputes it.
  await app.db.prepare("UPDATE tickets SET status = 'open', updated_at = ? WHERE id = ?").bind(minutes(0), pausedLate).run();
  overdue = (await agree('after resume')).map((ticket) => ticket.id);
  assert.ok(overdue.includes(pausedLate));

  // The table is a cache: emptying it changes no count.
  await app.db.prepare('DELETE FROM ticket_sla_due').run();
  await agree('after clearing');
  assert.ok((await app.db.prepare('SELECT COUNT(*) AS n FROM ticket_sla_due').first()).n > 0);
});
