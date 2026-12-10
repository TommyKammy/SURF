import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

const ticket2 = 'c0000000-0000-4000-8000-000000000002';
const ticket3 = 'c0000000-0000-4000-8000-000000000003';
const platformTicket = 'c0000000-0000-4000-8000-000000000006';

let app;
let origin;
let agent;
let admin;

before(async () => {
  app = await start();
  origin = app.url.origin;
  [agent, admin] = await Promise.all(['agent', 'admin'].map(login));
});

after(async () => app?.mf.dispose());

function call(path, { cookie, body, method = 'GET', operation } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (operation) headers['idempotency-key'] = operation;
  return fetch(origin + '/api/v1/' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function login(persona) {
  const response = await call('local/login', { method: 'POST', body: { persona } });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function json(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

function mutate(path, cookie, body, method = 'PATCH') {
  return call(path, { cookie, body, method, operation: crypto.randomUUID() });
}

async function moveTicket(ticketId, groupId) {
  const { ticket } = await json(await call('tickets/' + ticketId, { cookie: admin }));
  return json(await mutate('tickets/' + ticketId, admin, {
    version: ticket.version,
    status: ticket.status,
    category: ticket.category,
    impact: ticket.impact,
    urgency: ticket.urgency,
    groupId,
    assigneeId: groupId === 'platform' ? null : ticket.assignee_id,
    tags: ticket.tags,
  }));
}

test('ticket detail returns the authorized viewer without a second me read', async () => {
  const me = (await json(await call('me', { cookie: agent }))).user;
  const detail = await json(await call('tickets/' + ticket2, { cookie: agent }));
  assert.deepEqual(detail.viewer, {
    id: me.id,
    role: me.role,
    name: me.name,
    department: me.department,
    authz_version: me.authz_version,
  });
  assert.equal(detail.ticket.has_merge_history, false);
});

test('ticket list revisions follow only rows the viewer can see', async () => {
  const list = await json(await call('tickets', { cookie: agent }));
  assert.match(list.revision, /^[a-f0-9]{64}$/);
  const check = await json(await call('tickets/revision', { cookie: agent }));
  assert.deepEqual(Object.keys(check), ['revision']);
  assert.equal(check.revision, list.revision);

  // A change on a platform ticket is invisible to a helpdesk agent.
  await moveTicket(platformTicket, 'platform');
  const hiddenChange = await json(await call('tickets/revision', { cookie: agent }));
  assert.equal(hiddenChange.revision, list.revision);
});

test('moving a visible ticket to another group changes the revision', async () => {
  const before = await json(await call('tickets', { cookie: agent }));
  assert.ok(before.tickets.some((ticket) => ticket.id === ticket3));

  await moveTicket(ticket3, 'platform');
  const changed = await json(await call('tickets/revision', { cookie: agent }));
  assert.notEqual(changed.revision, before.revision);

  const after = await json(await call('tickets', { cookie: agent }));
  assert.equal(after.tickets.some((ticket) => ticket.id === ticket3), false);
  assert.ok(after.tickets.some((ticket) => ticket.id === ticket2));
});
