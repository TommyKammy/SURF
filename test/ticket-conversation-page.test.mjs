// Conversation pagination contract: the existing ticket detail keeps its
// latest-100 replies/truncated fields and adds a cursor for the 20-row UI page.
// The page endpoint re-checks the ticket/private visibility on every request,
// pages (created_at,id) keysets, and binds the encrypted cursor to the ticket,
// viewer, authz version and session.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

let app;
let origin;
let requester;
let agent;
let platformAgent;
let admin;

before(async () => {
  app = await start();
  origin = app.url.origin;
  [requester, agent, platformAgent, admin] = await Promise.all(
    ['requester', 'agent', 'platform-agent', 'admin'].map((persona) => login(persona)),
  );
});

after(async () => app?.mf.dispose());

function call(path, { cookie, body, method = 'GET', operation, headers: extra = {} } = {}) {
  const headers = { origin, ...extra };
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

async function body(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function createTicket(cookie, title) {
  return body(await call('tickets', {
    cookie,
    method: 'POST',
    operation: crypto.randomUUID(),
    body: {
      title, description: '会話ページングの回帰試験です。', category: 'other',
      kind: 'incident', impact: 3, urgency: 3,
    },
  }));
}

const baseTime = Date.parse('2026-12-01T00:00:00.000Z');

function at(seconds) {
  return new Date(baseTime + seconds * 1000).toISOString();
}

async function addReply(ticketId, { id = crypto.randomUUID(), visibility, author, createdAt }) {
  await app.db.prepare(`INSERT INTO replies
    (id,ticket_id,author_id,visibility,body,created_at) VALUES (?,?,?,?,?,?)`)
    .bind(id, ticketId, author, visibility, `${visibility}-${id}`, createdAt).run();
  return id;
}

async function page(ticketId, cookie, cursor) {
  const query = cursor === undefined ? '' : '?cursor=' + encodeURIComponent(cursor);
  return call(`tickets/${ticketId}/replies${query}`, { cookie });
}

test('conversation pages are authorized, keyset ordered and bound to the viewer', async () => {
  const created = await createTicket(requester, '会話ページング境界');
  const ticketId = created.targetId;
  const rows = [];
  for (let index = 0; index < 45; index += 1) {
    const visibility = index % 4 === 0 ? 'private' : 'public';
    rows.push({
      id: await addReply(ticketId, {
        visibility,
        author: visibility === 'private' ? 'agent' : 'requester',
        createdAt: at(index),
      }),
      visibility,
    });
  }
  const visibleToRequester = rows.filter((row) => row.visibility === 'public')
    .map((row) => row.id).reverse();
  const visibleToAgent = rows.map((row) => row.id).reverse();

  const requesterDetail = await body(await call('tickets/' + ticketId, { cookie: requester }));
  assert.equal(requesterDetail.truncated, false);
  assert.deepEqual(requesterDetail.replies.map((reply) => reply.id), visibleToRequester);
  assert.equal(requesterDetail.replies.length, 33);
  assert.equal(typeof requesterDetail.conversationPage.nextCursor, 'string');
  assert.ok(!requesterDetail.replies.some((reply) => reply.visibility === 'private'));

  const firstPage = await body(await page(ticketId, requester, requesterDetail.conversationPage.nextCursor));
  assert.deepEqual(firstPage.replies.map((reply) => reply.id), visibleToRequester.slice(20));
  assert.equal(firstPage.nextCursor, null);
  assert.ok(firstPage.replies.every((reply) => reply.visibility === 'public'));
  const requesterIds = [
    ...requesterDetail.replies.slice(0, 20).map((reply) => reply.id),
    ...firstPage.replies.map((reply) => reply.id),
  ];
  assert.deepEqual(requesterIds, visibleToRequester);
  assert.equal(new Set(requesterIds).size, requesterIds.length);

  const agentDetail = await body(await call('tickets/' + ticketId, { cookie: agent }));
  assert.equal(agentDetail.replies.length, 45);
  assert.equal(typeof agentDetail.conversationPage.nextCursor, 'string');
  const agentSecond = await body(await page(ticketId, agent, agentDetail.conversationPage.nextCursor));
  assert.equal(agentSecond.replies.length, 20);
  assert.equal(typeof agentSecond.nextCursor, 'string');
  const agentThird = await body(await page(ticketId, agent, agentSecond.nextCursor));
  assert.equal(agentThird.replies.length, 5);
  assert.equal(agentThird.nextCursor, null);
  const agentIds = [
    ...agentDetail.replies.slice(0, 20).map((reply) => reply.id),
    ...agentSecond.replies.map((reply) => reply.id),
    ...agentThird.replies.map((reply) => reply.id),
  ];
  assert.deepEqual(agentIds, visibleToAgent);
  assert.equal(new Set(agentIds).size, agentIds.length);

  // Replies added above, inside or below the first page stay outside the
  // snapshot that the cursor was issued with.
  const added = [
    await addReply(ticketId, { visibility: 'public', author: 'agent', createdAt: at(100) }),
    await addReply(ticketId, { visibility: 'public', author: 'agent', createdAt: at(30.5) }),
    await addReply(ticketId, { visibility: 'public', author: 'agent', createdAt: at(-100) }),
  ];
  const stable = await body(await page(ticketId, requester, requesterDetail.conversationPage.nextCursor));
  assert.deepEqual(stable.replies.map((reply) => reply.id), visibleToRequester.slice(20));
  assert.ok(stable.replies.every((reply) => !added.includes(reply.id)));

  assert.equal((await page(ticketId, agent, requesterDetail.conversationPage.nextCursor)).status, 400);
  assert.equal((await page(ticketId, platformAgent)).status, 404);
  assert.equal((await call('tickets/' + ticketId, { cookie: platformAgent })).status, 404);

  const originalCursor = requesterDetail.conversationPage.nextCursor;
  const tampered = originalCursor.slice(0, 8) +
    (originalCursor[8] === 'A' ? 'B' : 'A') + originalCursor.slice(9);
  assert.equal((await page(ticketId, requester, tampered)).status, 400);
  assert.equal((await page(ticketId, requester, 'not-a-cursor')).status, 400);

  const other = await createTicket(requester, '別チケットのカーソル');
  assert.equal((await page(other.targetId, requester, requesterDetail.conversationPage.nextCursor)).status, 400);

  const replacement = await login('requester');
  assert.equal((await page(ticketId, replacement, requesterDetail.conversationPage.nextCursor)).status, 400);
  await app.db.prepare('UPDATE users SET authz_version = authz_version + 1 WHERE id = ?').bind('requester').run();
  assert.equal((await page(ticketId, requester, requesterDetail.conversationPage.nextCursor)).status, 400);
});

test('a private suffix does not produce a page cursor', async () => {
  const created = await createTicket(requester, '非公開のみ残る会話');
  const ticketId = created.targetId;
  for (let index = 0; index < 20; index += 1) {
    await addReply(ticketId, {
      visibility: 'public', author: 'requester', createdAt: at(1000 + index),
    });
  }
  for (let index = 0; index < 10; index += 1) {
    await addReply(ticketId, {
      visibility: 'private', author: 'agent', createdAt: at(900 - index),
    });
  }

  const detail = await body(await call('tickets/' + ticketId, { cookie: requester }));
  assert.equal(detail.replies.length, 20);
  assert.equal(detail.truncated, false);
  assert.equal(detail.conversationPage.nextCursor, null);
  const first = await body(await page(ticketId, requester));
  assert.equal(first.replies.length, 20);
  assert.equal(first.nextCursor, null);
  assert.ok(first.replies.every((reply) => reply.visibility === 'public'));

  const agentDetail = await body(await call('tickets/' + ticketId, { cookie: agent }));
  assert.equal(agentDetail.replies.length, 30);
  assert.equal(typeof agentDetail.conversationPage.nextCursor, 'string');
  const agentSecond = await body(await page(ticketId, agent, agentDetail.conversationPage.nextCursor));
  assert.equal(agentSecond.replies.length, 10);
  assert.equal(agentSecond.nextCursor, null);
  assert.ok(agentSecond.replies.every((reply) => reply.visibility === 'private'));
  assert.equal((await page(ticketId, admin)).status, 200);
});

test('reply page index covers ticket order and visibility', async () => {
  const index = await app.db.prepare(`SELECT name FROM sqlite_master
    WHERE type = 'index' AND name = 'reply_ticket_visibility'`).first();
  assert.equal(index?.name, 'reply_ticket_visibility');
});
