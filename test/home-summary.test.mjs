import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

let app;
let origin;
const cookies = {};

before(async () => {
  app = await start();
  origin = app.url.origin;
  for (const persona of ['requester', 'agent', 'admin']) cookies[persona] = await login(persona);
});

after(async () => app?.mf.dispose());

async function login(persona) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

function call(path, cookie, payload, options = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (payload !== undefined) Object.assign(headers, {
    origin, 'content-type': 'application/json', 'idempotency-key': options.key ?? crypto.randomUUID(),
  });
  return fetch(origin + '/api/v1/' + path, {
    method: options.method ?? (payload === undefined ? 'GET' : 'POST'),
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

async function body(response) {
  const value = await response.json();
  assert.ok(response.ok, JSON.stringify(value));
  return value;
}

test('home counts match the report while recent data is limited to 6 tickets and 4 articles', async () => {
  for (const persona of ['requester', 'agent', 'admin']) {
    const report = await body(await call('reports', cookies[persona]));
    const metrics = await body(await call('home/metrics', cookies[persona]));
    assert.deepEqual(metrics.counts, report.counts, `${persona}: home counts differ from report`);
  }

  const combined = await body(await call('home', cookies.admin));
  const recent = await body(await call('home/recent', cookies.admin));
  const tickets = await body(await call('tickets', cookies.admin));
  const articles = await body(await call('articles', cookies.admin));
  const metrics = await body(await call('home/metrics', cookies.admin));
  assert.deepEqual(combined.counts, metrics.counts);
  // The staff list adds each row's deadline for its deadline column; the home
  // summary has no such column, so the rows are compared without it.
  const withoutDue = tickets.tickets.slice(0, 6).map(({ due: _due, ...row }) => row);
  assert.deepEqual(combined.tickets, withoutDue);
  assert.deepEqual(combined.articles, articles.articles.slice(0, 4));
  assert.deepEqual(recent, { tickets: combined.tickets, articles: combined.articles });
  assert.ok(combined.tickets.length <= 6);
  assert.ok(combined.articles.length <= 4);
});

test('business-hour MTTR excludes pending time and invalid snapshots stay outside both counts', async () => {
  const db = app.db;
  const add = async (title, created, resolved = null, status = 'open') => {
    const id = crypto.randomUUID();
    await db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,created_at,updated_at,resolved_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'requester', title, 'home summary regression', 'other', 2, 2, status,
      'helpdesk', null, '', created, resolved ?? created, resolved,
    ).run();
    return id;
  };

  const paused = await add(
    'pending pause excluded from MTTR',
    '2026-12-07T00:00:00.000Z',
    '2026-12-07T02:00:00.000Z',
    'resolved',
  );
  await db.prepare('INSERT INTO ticket_sla_pauses(ticket_id,started_at,ended_at) VALUES (?,?,?)')
    .bind(paused, '2026-12-07T00:30:00.000Z', '2026-12-07T01:00:00.000Z').run();

  const future = await add('future snapshot', new Date(Date.now() + 86_400_000).toISOString());
  await db.prepare('UPDATE ticket_sla SET created_at = ? WHERE ticket_id = ?')
    .bind(new Date(Date.now() + 86_400_000).toISOString(), future).run();
  await add('resolved before creation', new Date(Date.now() - 7_200_000).toISOString(),
    new Date(Date.now() - 10_800_000).toISOString(), 'resolved');
  const badPause = await add('pause before creation', new Date(Date.now() - 7_200_000).toISOString());
  await db.prepare('INSERT INTO ticket_sla_pauses(ticket_id,started_at) VALUES (?,?)')
    .bind(badPause, new Date(Date.now() - 10_800_000).toISOString()).run();
  const futurePause = await add('pause after now', new Date(Date.now() - 7_200_000).toISOString());
  await db.prepare('INSERT INTO ticket_sla_pauses(ticket_id,started_at,ended_at) VALUES (?,?,?)')
    .bind(futurePause, new Date(Date.now() - 3_600_000).toISOString(),
      new Date(Date.now() + 3_600_000).toISOString()).run();
  const missing = await add('missing SLA snapshot', new Date(Date.now() - 7_200_000).toISOString());
  await db.prepare('DELETE FROM ticket_sla WHERE ticket_id = ?').bind(missing).run();

  const report = await body(await call('reports', cookies.admin));
  const metrics = await body(await call('home/metrics', cookies.admin));
  assert.deepEqual(metrics.counts, report.counts);
  assert.equal(metrics.counts.total, 7);

  const sla = await body(await call('tickets/' + paused + '/sla', cookies.admin));
  assert.equal(sla.sla.resolution.usedMinutes, 90);
});

test('an auditor log window bounds home counts exactly like the report', async () => {
  const now = Date.now();
  const granted = await call('governance/auditors', cookies.admin, {
    userId: 'agent',
    reason: 'home summary auditor window regression',
    logFrom: new Date(now - 2 * 3_600_000).toISOString(),
    logTo: new Date(now).toISOString(),
  });
  assert.equal(granted.status, 201, await granted.clone().text());

  const report = await body(await call('reports', cookies.agent));
  const metrics = await body(await call('home/metrics', cookies.agent));
  assert.deepEqual(metrics.counts, report.counts);
  assert.equal(metrics.counts.total, report.counts.total);
});
