// Staff home "today" (UI refinement E).
//
// The home's counts band is GET /tickets/views itself, read after the page is
// drawn (it evaluates every open deadline), and approvals and changes come
// from the inbox snapshot, so the home can never show a number the ticket
// list or inbox would not. The queue is the union of the "mine" and
// "unassigned" views in their deadline order.
// The staff home also has its own JS budget; it loads neither the requester
// home nor the shared business dictionary.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { start } from '../local/runtime.mjs';
import { today } from '../public/views/today.js';

let app;
let origin;
const cookies = {};

before(async () => {
  app = await start();
  origin = app.url.origin;
  for (const persona of ['agent', 'admin', 'requester', 'platform-agent']) cookies[persona] = await login(persona);
});

after(async () => app?.mf.dispose());

async function login(persona) {
  const response = await call('local/login', { method: 'POST', body: { persona } });
  assert.equal(response.status, 200, persona);
  return response.headers.get('set-cookie').split(';')[0];
}

function call(path, { cookie, body, method = 'GET', key } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (key) headers['idempotency-key'] = key;
  if (body !== undefined) headers['content-type'] = 'application/json';
  return fetch(origin + '/api/v1/' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function listAll(search, cookie) {
  const tickets = [];
  let cursor = null;
  for (let page = 0; page < 20; page += 1) {
    const query = new URLSearchParams(search);
    if (cursor) query.set('cursor', cursor);
    const data = await json(await call('tickets?' + query, { cookie }));
    tickets.push(...data.tickets);
    if (!data.nextCursor) return tickets;
    cursor = data.nextCursor;
  }
  assert.fail('list did not end');
}

async function insert(index, { assignee = null, group = 'helpdesk', at }) {
  const id = `c7000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  await app.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, 'requester', `今日の対応 ${index}`, 'ホームの対応順の試験です。', 'other',
    2, 2, 'open', group, assignee, '', at, at, null, 'incident',
  ).run();
  return id;
}

test('the home queue is the mine and unassigned views in their deadline order', async () => {
  const now = new Date().toISOString();
  await insert(1, { at: '2026-11-03T00:00:00.000Z' });
  await insert(2, { assignee: 'agent', at: now });
  await insert(3, { group: 'platform', at: '2026-11-03T00:00:00.000Z' });

  const data = await json(await call('home/today', { cookie: cookies.agent }));
  const groupId = data.group.id;
  const views = (await json(await call('tickets/views?groupId=' + groupId, { cookie: cookies.agent }))).views;
  assert.equal('counts' in data, false, 'the slow view counts load after the page');

  const mine = await listAll({ queue: 'mine', due: 'any' }, cookies.agent);
  const unassigned = await listAll({ queue: 'unassigned', due: 'any', groupId }, cookies.agent);
  const merged = [...mine, ...unassigned].sort((left, right) =>
    left.due.dueAt === right.due.dueAt ? left.number - right.number : left.due.dueAt < right.due.dueAt ? -1 : 1);
  assert.equal(data.queue.total, views.mine + views.unassigned);
  assert.equal(data.queue.total, merged.length);
  assert.deepEqual(data.queue.tickets.map((ticket) => ticket.id), merged.slice(0, 10).map((ticket) => ticket.id));
  assert.equal(data.queue.nextUnassigned?.id, merged.find((ticket) => !ticket.assignee)?.id);
  assert.equal(data.queue.overdue, merged.filter((ticket) => ticket.due.status === 'overdue').length);
  assert.ok(data.queue.tickets.every((ticket) => ticket.group_name !== 'プラットフォーム' || ticket.assignee));
  assert.equal(data.queue.tickets.some((ticket) => ticket.title === '今日の対応 3'), false);
});

test('approvals and changes are the inbox items of the same viewer', async () => {
  for (const persona of ['agent', 'admin', 'platform-agent']) {
    const data = await json(await call('home/today', { cookie: cookies[persona] }));
    const inbox = await json(await call('inbox?limit=200', { cookie: cookies[persona] }));
    const approvals = inbox.items.filter((item) =>
      item.actionRequired && (item.work === 'approval' || item.work === 'change_approval'));
    assert.equal(data.approvals.total, approvals.length, persona);
    const inboxIds = new Set(inbox.items.map((item) => item.targetId));
    for (const item of [...data.approvals.items, ...data.changes.items]) assert.ok(inboxIds.has(item.id), persona);
  }
  assert.equal((await call('home/today', { cookie: cookies.requester })).status, 403);
  assert.equal((await call('home/today?from=2026-12-11T10:00:00Z&to=2026-12-11T09:00:00Z',
    { cookie: cookies.agent })).status, 400);
});

test('accepting from home is limited to the group and a second accept conflicts', async () => {
  const id = await insert(4, { at: new Date().toISOString() });
  const denied = await call(`tickets/${id}/accept`, { method: 'POST', cookie: cookies['platform-agent'], key: crypto.randomUUID() });
  assert.ok([403, 404].includes(denied.status), String(denied.status));
  const first = await call(`tickets/${id}/accept`, { method: 'POST', cookie: cookies.agent, key: crypto.randomUUID() });
  assert.equal(first.status, 200);
  const second = await call(`tickets/${id}/accept`, { method: 'POST', cookie: cookies.admin, key: crypto.randomUUID() });
  assert.equal(second.status, 409);
  const latest = await json(await call(`tickets/${id}`, { cookie: cookies.admin }));
  assert.equal(latest.ticket.assignee_id, 'agent');
});

test('resolved and closed tickets without a first response are excluded from home and active queues', async () => {
  const now = new Date().toISOString();
  const ids = [];
  for (const [index, status] of [[10, 'resolved'], [11, 'closed']]) {
    const id = `c7000000-0000-4000-8000-0000000000${index}`;
    await app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'requester', `完了済み ${index}`, '完了済みチケットの試験です。', 'other',
      2, 2, status, 'helpdesk', 'agent', '', '2026-11-01T00:00:00.000Z', now, now, 'incident',
    ).run();
    ids.push(id);
  }
  const sla = await app.db.prepare('SELECT ticket_id, first_response_at FROM ticket_sla WHERE ticket_id IN (?,?)')
    .bind(...ids).all();
  assert.equal(sla.results.length, 2);
  assert.ok(sla.results.every((row) => row.first_response_at === null));

  const home = await json(await call('home/today', { cookie: cookies.agent }));
  assert.equal(home.queue.tickets.some((ticket) => ids.includes(ticket.id)), false);
  const views = (await json(await call('tickets/views?groupId=' + home.group.id, { cookie: cookies.agent }))).views;
  assert.equal(home.queue.total, views.mine + views.unassigned);
  for (const search of [
    { queue: 'mine', due: 'any' },
    { queue: 'group', due: 'any', groupId: home.group.id },
    { due: 'any', dueState: 'overdue' },
  ]) {
    const listed = await listAll(search, cookies.agent);
    assert.equal(listed.some((ticket) => ids.includes(ticket.id)), false, JSON.stringify(search));
  }
});

test('the today view links each count to its view and offers accept only when unassigned', () => {
  const due = { target: 'first_response', dueAt: '2026-12-11T01:00:00.000Z', status: 'overdue', remainingMinutes: 0,
    overdueMinutes: 75, completedAt: null, paused: false, soon: false, targetMinutes: 240, usedMinutes: 315 };
  const ticket = (id, assignee) => ({ id, number: 3, kind: 'incident', title: 'T' + id, status: 'open', priority: 2, assignee, due });
  const html = today({
    group: { id: 'helpdesk', name: 'IT ヘルプデスク' },
    queue: { total: 2, overdue: 2, dueSoon: 0, tickets: [ticket('a', null), ticket('b', '青木 直樹')], nextUnassigned: ticket('a', null) },
    approvals: { total: 0, items: [] },
    changes: { total: 1, items: [{ id: 'c1', number: 'CHG-0001', title: '切替', link: '#changes?id=c1',
      plannedStart: '2026-12-11T05:00:00.000Z', plannedEnd: '2026-12-11T06:00:00.000Z',
      ticket: { id: 'a', number: 3, kind: 'incident' } }] },
  });
  assert.match(html, /<nav class="today-band"[^>]*data-group="helpdesk">/);
  assert.match(html, /<a href="#tickets\?queue=unassigned&amp;due=any&amp;groupId=helpdesk"><strong data-view-count="unassigned">—<\/strong>/);
  assert.match(html, /<a href="#tickets\?due=any&amp;dueState=overdue"><strong data-view-count="overdue">—<\/strong>/);
  assert.match(html, /<a href="#changes"><strong>1<\/strong>/);
  assert.match(html, /最も急ぐ未割当: <a href="#tickets\?id=a">INC-0003<\/a>（超過 1:15）/);
  assert.equal(html.match(/data-action="home-accept"/g).length, 1);
  assert.match(html, /data-action="home-accept" data-id="a"/);
  assert.match(html, /関連チケット <a href="#tickets\?id=a">INC-0003<\/a>/);
  assert.doesNotMatch(html, /class="hero"/);
});

// Static import closure of the files a cold home load fetches, in bytes.
const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
function closure(entries) {
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(join(publicDir, file), 'utf8');
    for (const [, spec] of source.matchAll(/^(?:import|export)\s[^;]*?from\s+'(\.[^']+)'/gms)) {
      visit(normalize(join(dirname(file), spec)));
    }
  };
  entries.forEach(visit);
  return [...seen].reduce((sum, file) => sum + statSync(join(publicDir, file)).size, 0);
}

test('the staff and requester homes stay inside the 64 KiB first-load JS budget in English', () => {
  const shell = ['theme.js', 'app.js', 'routes/home.js', 'locales/en.js'];
  const staff = closure([...shell, 'views/today.js', 'locales/en-today.js']);
  const requester = closure([...shell, 'views/portal.js', 'locales/en-portal.js']);
  assert.ok(staff < 64 * 1024, `staff home ${staff} B`);
  assert.ok(requester < 64 * 1024, `requester home ${requester} B`);
});
