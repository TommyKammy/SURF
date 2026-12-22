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

// The deadline lists and the home queue evaluate only the rows a page needs,
// in the order of their stored deadlines. Over more than one page and one
// evaluation batch, with pauses and answered first responses mixed in, every
// list must hold exactly the rows and order the per-ticket evaluation gives.
test('deadline lists and the home queue match the per-ticket evaluation', async () => {
  const minutes = (value) => new Date(Date.now() + value * 60_000).toISOString();
  const statements = [];
  const ids = [];
  for (let n = 0; n < 130; n += 1) {
    const index = 100 + n;
    const at = n % 3 === 0 ? `2026-11-${String(3 + (n % 20)).padStart(2, '0')}T0${n % 10}:00:00.000Z`
      : minutes(-(n * 7) % 600 - 1);
    statements.push(app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      ticketId(index), 'requester', `期限順 ${index}`, '期限順の一覧の試験です。', 'other',
      1 + (n % 3), 1 + ((n >> 1) % 3), 'open', 'helpdesk', n % 4 === 3 ? null : 'agent', '', at, at, null, 'incident'));
    ids.push({ id: ticketId(index), n, at });
  }
  await app.db.batch(statements);
  for (const { id, n, at } of ids) {
    if (n % 5 === 1) {
      await app.db.prepare('UPDATE ticket_sla SET first_response_at = ? WHERE ticket_id = ?').bind(at, id).run();
    }
    if (n % 7 === 2) {
      await app.db.prepare("UPDATE tickets SET status = 'pending', updated_at = ? WHERE id = ?").bind(minutes(-1), id).run();
    }
  }

  const evaluated = async (cookie) => {
    const rows = [];
    for (const ticket of await listPages('', cookie)) {
      if (!['open', 'pending'].includes(ticket.status)) continue;
      const { sla } = await body(await call('tickets/' + ticket.id + '/sla', { cookie }));
      const open = [sla.firstResponse, sla.resolution].filter((target) => target.completedAt === null);
      if (!open.length) continue;
      const due = open.reduce((best, target) => (target.dueAt < best.dueAt ? target : best));
      rows.push({ id: ticket.id, number: ticket.number, assignee: sla.assigneeId, group: sla.groupId,
        status: ticket.status, sla, due });
    }
    return rows.sort((left, right) => (left.due.dueAt !== right.due.dueAt
      ? (left.due.dueAt < right.due.dueAt ? -1 : 1) : left.number - right.number));
  };
  const rows = await evaluated(agent);
  const lists = {
    'due=any': () => true,
    'due=any&dueState=overdue': (row) => row.due.status === 'overdue',
    'due=any&dueState=paused': (row) => row.sla.paused,
    'due=any&dueState=running': (row) => row.due.status === 'running',
    'due=any&dueState=due_soon': (row) => !row.sla.paused && row.due.status === 'running' &&
      row.due.remainingMinutes <= row.sla.alertLeadMinutes,
    'due=any&dueWithin=600': (row) => row.due.remainingMinutes <= 600,
    'queue=mine&due=any': (row) => row.assignee === 'agent',
  };
  assert.ok(rows.length > 120);
  assert.ok(rows.some((row) => row.sla.paused));
  for (const [search, keep] of Object.entries(lists)) {
    const listed = (await listPages(search, agent)).map((ticket) => ticket.id);
    assert.deepEqual(listed, rows.filter(keep).map((row) => row.id), search);
  }
  const first = await body(await call('tickets?due=any', { cookie: agent }));
  assert.equal(first.tickets.length, 100);
  assert.ok(first.nextCursor);

  const queue = rows.filter((row) => row.assignee === 'agent' ||
    (row.group === 'helpdesk' && row.assignee === null && ['open', 'pending'].includes(row.status)));
  const today = (await body(await call('home/today', { cookie: agent }))).queue;
  assert.ok(queue.length > 100);
  assert.deepEqual(today.tickets.map((ticket) => ticket.id), queue.slice(0, 10).map((row) => row.id));
  assert.equal(today.total, queue.length);
  assert.equal(today.overdue, queue.filter((row) => row.due.status === 'overdue').length);
  assert.equal(today.dueSoon, queue.filter((row) => !row.sla.paused && row.due.status === 'running' &&
    row.due.remainingMinutes <= 240).length);
  assert.equal(today.nextUnassigned?.id, queue.find((row) => row.assignee === null)?.id);
});

test('resolved and closed tickets without a first response never enter active deadline views', async () => {
  const now = new Date().toISOString();
  const resolved = await insertTicket({ index: 21, status: 'resolved', assignee: 'agent', at: old, resolvedAt: now });
  const closed = await insertTicket({ index: 22, status: 'closed', assignee: 'agent', at: old, resolvedAt: now });
  const sla = await app.db.prepare('SELECT ticket_id, first_response_at FROM ticket_sla WHERE ticket_id IN (?,?)')
    .bind(resolved, closed).all();
  assert.equal(sla.results.length, 2);
  assert.ok(sla.results.every((row) => row.first_response_at === null));

  const searchLists = {
    mine: 'queue=mine&due=any',
    group: 'queue=group&due=any&groupId=helpdesk',
    overdue: 'due=any&dueState=overdue',
  };
  for (const [name, search] of Object.entries(searchLists)) {
    const listed = await listPages(search, agent);
    assert.equal(listed.some((ticket) => ticket.id === resolved || ticket.id === closed), false, name);
  }
  const counts = (await body(await call('tickets/views?groupId=helpdesk', { cookie: agent }))).views;
  for (const [name, search] of Object.entries(searchLists)) {
    assert.equal(counts[name], (await listPages(search, agent)).length, name);
  }
  const today = (await body(await call('home/today', { cookie: agent }))).queue;
  assert.equal(today.tickets.some((ticket) => ticket.id === resolved || ticket.id === closed), false);
  assert.equal(today.total, counts.mine + counts.unassigned);

  // The default updated list still shows the terminal tickets, with their
  // resolution result instead of an active overdue response target.
  const all = await listPages('', agent);
  for (const id of [resolved, closed]) {
    const row = all.find((ticket) => ticket.id === id);
    assert.ok(row, 'terminal ticket remains in the updated list');
    assert.notEqual(row.due?.status, 'overdue');
    assert.ok(row.due?.completedAt);
  }
});

test('mixed dueState queries evaluate terminal tickets by resolution, not an overdue first response', async () => {
  const now = new Date().toISOString();
  const terminal = await insertTicket({ index: 23, status: 'resolved', assignee: 'agent', at: old, resolvedAt: now });
  // Old ticket with no public first response (overdue) but a completed
  // resolution target (met): the active queue bug used to classify it overdue.
  await app.db.batch([
    app.db.prepare(`UPDATE ticket_sla SET first_response_minutes = 15, resolution_minutes = 100000,
      created_at = ?, updated_at = ? WHERE ticket_id = ?`).bind(old, now, terminal),
    app.db.prepare('DELETE FROM ticket_sla_due WHERE ticket_id = ?').bind(terminal),
  ]);
  const { sla } = await body(await call('tickets/' + terminal + '/sla', { cookie: agent }));
  assert.equal(sla.firstResponse.completedAt, null);
  assert.equal(sla.firstResponse.status, 'overdue');
  assert.equal(sla.resolution.status, 'met');

  const mixed = await listPages('due=any&dueState=overdue,met', agent);
  const row = mixed.find((ticket) => ticket.id === terminal);
  assert.ok(row, 'terminal ticket uses its completed resolution target');
  assert.equal(row.due.target, 'resolution');
  assert.equal(row.due.status, 'met');
  assert.equal(mixed.some((ticket) => ticket.id === terminal && ticket.due.target === 'first_response'), false);
  assert.equal((await listPages('due=any&dueState=overdue', agent))
    .some((ticket) => ticket.id === terminal), false);
  const met = await listPages('due=any&dueState=met', agent);
  assert.equal(met.find((ticket) => ticket.id === terminal)?.due.target, 'resolution');
});
