// Supervisory review regression: ticket list cursors must be signed with the
// current session, must not expose the session, and must reject another viewer,
// session or filter set. Due cursors additionally carry the first page's SLA
// evaluation instant so a pending deadline does not move while paging.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

const baseCreated = '2026-12-01T00:00:00.000Z';
const sameUpdated = '2026-12-05T00:00:00.000Z';

let app;
let origin;
let agent;
let agentSession;
let admin;

before(async () => {
  app = await start();
  origin = app.url.origin;
  agent = await login('agent');
  agentSession = agent.split(';')[0].split('=')[1];
  admin = await login('admin');

  const statements = [];
  for (let index = 1; index <= 200; index += 1) {
    statements.push(app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      ticketId('c4000000', index), 'requester', `一覧カーソル ${index}`, 'カーソル署名の回帰試験です。',
      'other', 1, 1, 'open', 'helpdesk', 'agent', '', baseCreated, sameUpdated, null, 'incident',
    ));
  }
  await app.db.batch(statements);
});

after(async () => app?.mf.dispose());

function ticketId(prefix, index) {
  return `${prefix}-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function call(path, { cookie, body, method = 'GET' } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  return fetch(origin + '/api/v1/' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function login(persona) {
  const response = await call('local/login', { method: 'POST', body: { persona } });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function body(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

function cursorPayload(cursor) {
  return JSON.parse(Buffer.from(cursor.split('.')[0], 'base64url').toString('utf8'));
}

function tamper(cursor) {
  const index = Math.floor(cursor.length / 2);
  return cursor.slice(0, index) + (cursor[index] === 'A' ? 'B' : 'A') + cursor.slice(index + 1);
}

function withCursor(path, cursor) {
  const [base, search = ''] = path.includes('?') ? path.split('?', 2) : ['tickets', path];
  const query = new URLSearchParams(search);
  query.set('cursor', cursor);
  return base + '?' + query;
}

function assertNoSession(cursor) {
  const payload = cursorPayload(cursor);
  assert.equal(payload.session, undefined);
  const text = JSON.stringify(payload);
  assert.equal(text.includes(agentSession), false);
  const digest = createHash('sha256').update(agentSession).digest('hex');
  assert.equal(text.includes(digest), false);
  assert.equal(cursor.includes(digest), false);
}

async function assertRejected(path, cursor, cookie = agent) {
  assert.equal((await call(withCursor(path, tamper(cursor)), { cookie })).status, 400);
  assert.equal((await call(withCursor(path, cursor), { cookie: admin })).status, 400);
  const replacement = await login('agent');
  assert.equal((await call(withCursor(path, cursor), { cookie: replacement })).status, 400);
  const changed = new URLSearchParams(path.split('?')[1] ?? '');
  changed.set('priority', changed.get('priority') === '1' ? '2' : '1');
  assert.equal((await call(withCursor(changed.toString(), cursor), { cookie })).status, 400);
}

test('updated list cursors are random, signed and bind viewer, session and filters', async () => {
  const path = 'tickets?status=open&queue=all&groupId=helpdesk';
  const first = await body(await call(path, { cookie: agent }));
  const repeat = await body(await call(path, { cookie: agent }));
  assert.equal(typeof first.nextCursor, 'string');
  assert.notEqual(first.nextCursor, repeat.nextCursor);
  assert.equal(first.revision, repeat.revision);
  const check = await body(await call('tickets/revision?' + path.split('?')[1], { cookie: agent }));
  assert.equal(check.revision, first.revision);
  assertNoSession(first.nextCursor);
  // A valid UI session and continuation cannot activate company-only case reads.
  const external = withCursor('external/incidents?limit=10', first.nextCursor);
  assert.equal((await call(external, { cookie: agent })).status, 404);

  const second = await body(await call(withCursor(path, first.nextCursor), { cookie: agent }));
  assert.equal(second.tickets.length, 100);
  assert.equal(new Set([...first.tickets, ...second.tickets].map((ticket) => ticket.id)).size, 200);

  await assertRejected(path, first.nextCursor);
});

test('due list cursors pin asOf across pages and reject cross-scope reuse', async () => {
  const path = 'tickets?status=open&queue=all&groupId=helpdesk&due=first_response';
  const first = await body(await call(path, { cookie: agent }));
  assert.equal(typeof first.nextCursor, 'string');
  const firstPayload = cursorPayload(first.nextCursor);
  assert.equal(typeof firstPayload.asOf, 'string');
  assertNoSession(first.nextCursor);

  const second = await body(await call(withCursor(path, first.nextCursor), { cookie: agent }));
  assert.equal(second.tickets.length, 100);
  assert.equal(typeof second.nextCursor, 'string');
  const secondPayload = cursorPayload(second.nextCursor);
  assert.equal(secondPayload.asOf, firstPayload.asOf);
  assert.notEqual(secondPayload.nonce, firstPayload.nonce);

  const third = await body(await call(withCursor(path, second.nextCursor), { cookie: agent }));
  assert.equal(third.nextCursor, null);
  assert.equal(new Set([
    ...first.tickets, ...second.tickets, ...third.tickets,
  ].map((ticket) => ticket.id)).size, 200 + 1);

  await assertRejected(path, first.nextCursor);
});
