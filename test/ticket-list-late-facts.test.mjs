// Deadline lists evaluate every page at the first page's instant. Rows that
// change after it, and rows whose facts cannot be evaluated at all, must not
// fail the list, disappear from it or appear twice.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { start } from '../local/runtime.mjs';
import { ok } from './company-helpers.mjs';

const created = '2026-12-01T00:00:00.000Z';
const targets = ['any', 'resolution', 'first_response'];
const rowId = (index) => `c5000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
// Revisions are append-only, so a changed calendar is a new one.
const calendarRevision = `INSERT INTO sla_calendar_revisions (revision,business_days,start_time,end_time,holidays,
  year_end_closure,alert_lead_minutes,escalation_after_minutes,escalation_group_id,created_at,created_by)
  SELECT 99,?,'00:00','24:00','[]',0,alert_lead_minutes,escalation_after_minutes,escalation_group_id,created_at,created_by
  FROM sla_calendar_revisions ORDER BY revision LIMIT 1`;

async function setup(t, count = 0) {
  const app = await start();
  t.after(() => app.mf.dispose());
  const { origin } = app.url;
  const call = (path, cookie, body, method = body ? 'POST' : 'GET') => fetch(origin + '/api/v1/' + path, {
    method,
    headers: { origin, ...(cookie && { cookie }), ...(body && {
      'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
    }) },
    body: body && JSON.stringify(body),
  });
  const login = async (persona) => {
    const response = await call('local/login', null, { persona });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const [agent, requester] = await Promise.all(['agent', 'requester'].map(login));
  const get = async (path) => ok(await call(path, agent));
  const insert = (index, { status = 'open', resolved = null, assignee = 'agent', at = created } = {}) =>
    app.db.prepare(`INSERT INTO tickets (id,requester_id,title,description,category,impact,urgency,status,
      group_id,assignee_id,tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,'requester',?,'late facts','other',1,1,?,'helpdesk',?,'',?,?,?,'incident')`)
      .bind(rowId(index), `late ${index}`, status, assignee, at, at, resolved);
  if (count) await app.db.batch(Array.from({ length: count }, (_, index) => insert(index + 1)));
  const aroundTheClock = () => app.db.batch([
    app.db.prepare(calendarRevision).bind('[0,1,2,3,4,5,6]'),
    app.db.prepare('UPDATE sla_calendar_state SET current_revision = 99'),
  ]);
  const page = (query, cursor) => get('tickets?' + new URLSearchParams({ ...query, ...(cursor && { cursor }) }));
  // Every page in order; `between` runs once, after the first page.
  const pages = async (query, between) => {
    const first = await page(query);
    const tickets = [...first.tickets];
    if (between) {
      assert.equal(typeof first.nextCursor, 'string');
      await sleep(5); // The writes must be later than the pinned instant.
      await between();
    }
    for (let cursor = first.nextCursor; cursor;) {
      const next = await page(query, cursor);
      tickets.push(...next.tickets);
      cursor = next.nextCursor;
    }
    return tickets;
  };
  const create = async () => ok(await call('tickets', requester, {
    title: 'created while paging', description: 'late facts', category: 'other', impact: 1, urgency: 1,
  }));
  const reply = async (id) => ok(await call(`tickets/${id}/replies`, agent, { body: 'answer', visibility: 'public' }));
  const setStatus = async (id, status) => {
    const { ticket } = await get('tickets/' + id);
    return ok(await call('tickets/' + id, agent, {
      version: ticket.version, status, category: ticket.category, impact: ticket.impact, urgency: ticket.urgency,
      groupId: ticket.group_id, assigneeId: ticket.assignee_id, tags: '',
    }, 'PATCH'));
  };
  return { ...app, call, agent, get, insert, page, pages, create, reply, setStatus, aroundTheClock };
}

const times = (tickets, id) => tickets.filter((ticket) => ticket.id === id).length;

test('later pages survive writes made after the first page and keep every unchanged ticket once', async (t) => {
  const s = await setup(t, 180);
  const unchanged = Array.from({ length: 140 }, (_, index) => rowId(index + 1));
  let next = 141;
  for (const due of targets) {
    const [replied, paused, resumed, resolved] = [next, next + 1, next + 2, next + 3].map(rowId);
    next += 4;
    await s.setStatus(resumed, 'pending');
    for (const [name, write] of [
      ['create', () => s.create()], ['reply', () => s.reply(replied)], ['pause', () => s.setStatus(paused, 'pending')],
      ['resume', () => s.setStatus(resumed, 'open')], ['resolve', () => s.setStatus(resolved, 'resolved')],
    ]) {
      const tickets = await s.pages({ due }, write);
      for (const id of unchanged) assert.equal(times(tickets, id), 1, `${due} ${name} ${id}`);
      if (name === 'resolve') assert.equal(times(tickets, resolved), 0);
      if (name === 'reply') {
        // Judged with the reply, not as an unanswered ticket at the older instant.
        const row = tickets.find((ticket) => ticket.id === replied);
        if (due === 'first_response') assert.equal(row, undefined);
        else assert.equal(row.due.target, 'resolution');
      }
      if (name === 'pause') assert.equal(tickets.find((ticket) => ticket.id === paused).due.paused, true);
      if (name === 'resume') assert.equal(tickets.find((ticket) => ticket.id === resumed).due.paused, false);
    }
  }
});

test('a deadline that moves while paused stays at the first page instant on later pages', async (t) => {
  const s = await setup(t);
  // Around the clock, so the paused deadline really moves with every millisecond.
  await s.aroundTheClock();
  const recent = new Date(Date.now() - 60_000).toISOString();
  await s.db.batch(Array.from({ length: 101 }, (_, index) => s.insert(index + 1)));
  await s.db.batch([s.insert(102, { status: 'pending', at: recent })]);
  const { nextCursor } = await s.page({ due: 'any' });
  const read = async () => (await s.page({ due: 'any' }, nextCursor)).tickets.find((ticket) => ticket.id === rowId(102)).due.dueAt;
  const before = await read();
  await sleep(20);
  assert.equal(await read(), before);
  const fresh = (await s.pages({ due: 'any' })).find((ticket) => ticket.id === rowId(102)).due.dueAt;
  assert.ok(fresh > before);
});

test('rows that cannot be evaluated are listed last without a deadline and never fail a list', async (t) => {
  const s = await setup(t);
  const earlier = '2026-11-30T23:59:59.999Z';
  const statements = [];
  // One of each kind before and after the first hundred rows.
  const answered = [rowId(2), rowId(152)], paused = [rowId(3), rowId(153)], resolved = [rowId(4), rowId(154)];
  for (let index = 1; index <= 160; index += 1) {
    const id = rowId(index);
    statements.push(s.insert(index, {
      assignee: index % 2 ? 'agent' : null,
      ...(resolved.includes(id) && { status: 'resolved', resolved: earlier }),
    }));
  }
  for (const id of answered) statements.push(s.db.prepare('UPDATE ticket_sla SET first_response_at = ? WHERE ticket_id = ?').bind(earlier, id));
  for (const id of paused) statements.push(s.db.prepare('INSERT INTO ticket_sla_pauses (ticket_id,started_at,ended_at) VALUES (?,?,?)').bind(id, earlier, created));
  // Only JavaScript, or only SQLite, reads these: counts must follow what the list shows.
  const foreign = rowId(8);
  for (const [id, at] of [[rowId(6), '2026-12-01T12:00:00+0900'], [foreign, '2026-12-01TT12:00:00Z']]) {
    statements.push(s.db.prepare('UPDATE ticket_sla SET first_response_at = ? WHERE ticket_id = ?').bind(at, id));
  }
  // Before its reply for SQLite (a Julian day), after it for JavaScript.
  const julian = rowId(10);
  statements.push(s.db.prepare(`UPDATE tickets SET created_at = '2026' WHERE id = ?`).bind(julian));
  statements.push(s.db.prepare('UPDATE ticket_sla SET first_response_at = ? WHERE ticket_id = ?')
    .bind('2025-12-31T23:59:59.000Z', julian));
  await s.db.batch(statements);
  const live = [answered[0], paused[0], foreign, julian, answered[1], paused[1]].sort();
  const bad = new Set([...live, ...resolved]);

  // The first round stores the deadlines; the second reads the stored ones.
  for (let round = 0; round < 2; round += 1) {
    const { views: counts } = await s.get('tickets/views?groupId=helpdesk');
    for (const due of ['any', 'resolution']) {
      const tickets = await s.pages({ due });
      assert.equal(new Set(tickets.map((ticket) => ticket.id)).size, tickets.length);
      const tail = tickets.slice(-live.length);
      if (due === 'any') assert.deepEqual(tail.map((ticket) => ticket.id), live);
      assert.deepEqual(tickets.filter((ticket) => !ticket.due).map((ticket) => ticket.id), live);
    }
    const overdue = await s.pages({ due: 'any', dueState: 'overdue' });
    assert.equal(overdue.some((ticket) => bad.has(ticket.id)), false);
    assert.equal(counts.overdue, overdue.length);
    for (const queue of ['mine', 'unassigned']) {
      assert.equal(counts[queue], (await s.pages({ due: 'any', queue, groupId: 'helpdesk' })).length, queue);
    }
    assert.equal((await s.pages({ due: 'any', dueWithin: '525600' })).some((ticket) => bad.has(ticket.id)), false);
    const updated = await s.pages({});
    for (const id of bad) assert.equal(updated.find((ticket) => ticket.id === id).due, undefined);
    const { queue } = await s.get('home/today?groupId=helpdesk');
    assert.equal(queue.total, counts.mine + counts.unassigned);
    assert.equal(queue.tickets.some((ticket) => bad.has(ticket.id)), false);
  }
  // Close all but 98 others, so the rows without a deadline straddle two pages.
  const others = (await s.pages({ due: 'any' })).filter((ticket) => ticket.due).map((ticket) => ticket.id);
  await s.db.prepare(`UPDATE tickets SET status = 'closed' WHERE id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(others.slice(98))).run();
  const straddling = (await s.pages({ due: 'any' })).map((ticket) => ticket.id);
  assert.deepEqual(straddling, [...others.slice(0, 98), ...live]);
  // With nothing else to do, home still offers them.
  await s.db.prepare(`UPDATE tickets SET status = 'closed' WHERE id NOT IN (?,?,?,?,?,?)`).bind(...live).run();
  const { queue } = await s.get('home/today?groupId=helpdesk');
  assert.deepEqual(queue.tickets.map((ticket) => [ticket.id, ticket.due]), live.map((id) => [id, undefined]));
  assert.equal(queue.overdue, 0);
});

test('the first page includes tickets written after its own instant', async (t) => {
  const s = await setup(t, 120);
  // A write that lands between reading the clock and reading the rows.
  const later = new Date(Date.now() + 60_000).toISOString();
  await s.insert(121, { at: later }).run();
  await s.db.prepare('UPDATE ticket_sla SET first_response_at = ? WHERE ticket_id = ?').bind(later, rowId(1)).run();
  for (const due of targets) assert.equal(times(await s.pages({ due }), rowId(121)), 1, due);
  // Its reply came after its resolution deadline, which came after the list's instant.
  await s.aroundTheClock();
  const resolution = 960 * 60_000, hour = 3_600_000; // Priority 4, the default policy.
  const base = Date.now();
  await s.insert(122, { at: new Date(base + hour - resolution).toISOString() }).run();
  await s.db.prepare('UPDATE ticket_sla SET first_response_at = ? WHERE ticket_id = ?')
    .bind(new Date(base + 2 * hour).toISOString(), rowId(122)).run();
  const overdue = await s.pages({ due: 'any', dueState: 'overdue' });
  assert.equal(times(overdue, rowId(122)), 1);
  assert.equal((await s.get('tickets/views?groupId=helpdesk')).views.overdue, overdue.length);
});

test('the first page stays readable while tickets are being created', async (t) => {
  const s = await setup(t, 120);
  let writing = true;
  const writers = Promise.all([1, 2, 3].map(async () => {
    for (let write = 0; write < 40; write += 1) await s.create();
  })).finally(() => { writing = false; });
  while (writing) {
    const { tickets } = await s.page({ due: 'any' });
    assert.equal(new Set(tickets.map((ticket) => ticket.id)).size, 100);
  }
  await writers;
  const all = await s.pages({ due: 'any' });
  assert.equal(new Set(all.map((ticket) => ticket.id)).size, all.length);
  assert.equal(all.filter((ticket) => ticket.title === 'created while paging').length, 120);
});

test('a broken SLA calendar is still an error', async (t) => {
  const s = await setup(t, 1);
  await s.db.prepare(calendarRevision).bind('[9]').run();
  for (const path of ['tickets', 'tickets?due=any']) {
    const response = await s.call(path, s.agent);
    assert.equal(response.status, 500, path);
    assert.equal((await response.json()).code, 'SLA_CONFIG_INVALID', path);
  }
});
