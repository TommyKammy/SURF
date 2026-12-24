// Ticket detail action row and reply composer (UI refinement D).
//
// The composer switches between a public reply and an internal memo, and can
// change the status after sending. These tests pin the server rules the
// screen relies on: a memo is not a first response and never reaches the
// requester, a retried send is stored once, and the status change after a
// reply uses the version the reply returned.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { ticketDeadlines, ticketPanel } from '../public/views/tickets.js';

let app;
let origin;
let agent;
let requester;
const ticketId = 'c6000000-0000-4000-8000-000000000001';

before(async () => {
  app = await start();
  origin = app.url.origin;
  [agent, requester] = await Promise.all(['agent', 'requester'].map((persona) => login(persona)));
  const now = new Date().toISOString();
  await app.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    ticketId, 'requester', '返信欄の試験', '内部メモと公開返信の試験です。', 'other',
    2, 2, 'open', 'helpdesk', 'agent', '', now, now, null, 'incident',
  ).run();
});

after(async () => app?.mf.dispose());

async function login(persona) {
  const response = await call('local/login', { method: 'POST', body: { persona } });
  assert.equal(response.status, 200);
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

test('an internal memo is not a first response and stays hidden from the requester', async () => {
  const key = crypto.randomUUID();
  const memo = { body: '社内メモ: 回線業者に確認中', visibility: 'private' };
  const first = await call(`tickets/${ticketId}/replies`, { method: 'POST', cookie: agent, body: memo, key });
  assert.equal(first.status, 201);
  // A retried send with the same key is answered from the first result.
  const retry = await call(`tickets/${ticketId}/replies`, { method: 'POST', cookie: agent, body: memo, key });
  assert.equal(retry.status, 200);
  const staffView = await json(await call(`tickets/${ticketId}`, { cookie: agent }));
  assert.equal(staffView.replies.filter((reply) => reply.body === memo.body).length, 1);

  const { sla } = await json(await call(`tickets/${ticketId}/sla`, { cookie: agent }));
  assert.equal(sla.firstResponse.completedAt, null);
  const requesterView = await json(await call(`tickets/${ticketId}`, { cookie: requester }));
  assert.equal(requesterView.replies.some((reply) => reply.visibility === 'private'), false);
  assert.equal(JSON.stringify(requesterView).includes('回線業者'), false);
  const denied = await call(`tickets/${ticketId}/replies`, {
    method: 'POST', cookie: requester, body: { body: '私もメモ', visibility: 'private' }, key: crypto.randomUUID(),
  });
  assert.equal(denied.status, 403);
});

test('a public reply then a status change uses the version the reply returned', async () => {
  const before = await json(await call(`tickets/${ticketId}`, { cookie: agent }));
  const posted = await json(await call(`tickets/${ticketId}/replies`, {
    method: 'POST', cookie: agent, body: { body: '確認しました。', visibility: 'public' }, key: crypto.randomUUID(),
  }));
  assert.ok(posted.ticket.version > before.ticket.version);
  const { ticket } = posted;
  const changed = await json(await call(`tickets/${ticketId}`, {
    method: 'PATCH', cookie: agent, key: crypto.randomUUID(),
    body: {
      version: ticket.version, status: 'pending', category: ticket.category, impact: Number(ticket.impact),
      urgency: Number(ticket.urgency), groupId: ticket.group_id, assigneeId: ticket.assignee_id, tags: ticket.tags,
    },
  }));
  assert.ok(changed);
  const after = await json(await call(`tickets/${ticketId}`, { cookie: agent }));
  assert.equal(after.ticket.status, 'pending');
  const { sla } = await json(await call(`tickets/${ticketId}/sla`, { cookie: agent }));
  assert.ok(sla.firstResponse.completedAt);

  // The stale version from before the reply is refused rather than applied.
  const stale = await call(`tickets/${ticketId}`, {
    method: 'PATCH', cookie: agent, key: crypto.randomUUID(),
    body: {
      version: before.ticket.version, status: 'open', category: ticket.category, impact: Number(ticket.impact),
      urgency: Number(ticket.urgency), groupId: ticket.group_id, assigneeId: ticket.assignee_id, tags: ticket.tags,
    },
  });
  assert.equal(stale.status, 409);
});

const agentUser = { id: 'agent', role: 'agent' };
const base = {
  id: ticketId, number: 9, kind: 'incident', title: '返信欄', status: 'open', priority: 2, category: 'other',
  group_name: 'IT ヘルプデスク', requester: '佐藤 美咲', requester_id: 'requester', assignee: null,
  description: '本文', created_at: '2026-12-11T00:00:00.000Z', labels: [], can_manage: true, can_accept: true,
};

test('the action row puts state, owner, deadlines and next steps under the title', () => {
  const html = ticketPanel(base, [], false, agentUser, { articles: [] });
  const bar = html.slice(html.indexOf('ticket-actionbar'), html.indexOf('detail-meta'));
  assert.match(bar, /role="group" aria-label="状態"/);
  assert.match(bar, /data-ticket-status="open" aria-current="true" disabled/);
  assert.doesNotMatch(bar, /class="badge open"/);
  assert.match(bar, /P2/);
  assert.match(bar, /未割当/);
  assert.match(bar, /data-action="accept-ticket"/);
  assert.match(bar, /data-action="resolve-ticket"/);
  assert.match(bar, /data-action="manage-ticket"/);
  assert.match(bar, /data-ticket-deadlines/);
  // Staff see the current state in the button group, not a duplicate badge.
  assert.equal(html.match(/class="badge /g), null);
  const resolvedStaff = ticketPanel({ ...base, status: 'resolved' }, [], false, agentUser, { articles: [] });
  assert.doesNotMatch(resolvedStaff, /data-action="resolve-ticket"/);

  // Staff who may only read see the state and the facts as text.
  const readOnly = ticketPanel({ ...base, can_manage: false, can_accept: false }, [], false, agentUser, { articles: [] });
  assert.doesNotMatch(readOnly, /data-ticket-status-group|quick-manage-ticket|data-action="manage-ticket"/);
  assert.match(readOnly, /class="badge open"/);
  for (const label of ['担当グループ', '担当者', '依頼者', '優先度']) assert.match(readOnly, new RegExp(`<dt>${label}</dt>`));

  const requesterHtml = ticketPanel({ ...base, status: 'resolved', can_manage: false, can_accept: false },
    [], false, { id: 'requester', role: 'requester' }, {});
  assert.doesNotMatch(requesterHtml, /data-ticket-deadlines|data-action="manage-ticket"|data-ticket-status-group|name="visibility"|name="nextStatus"/);
  assert.match(requesterHtml, /data-action="confirm-ticket"/);
  assert.equal(requesterHtml.match(/class="badge /g).length, 1);
});

test('the composer switches public reply and memo, and restores a draft', () => {
  const html = ticketPanel(base, [], false, agentUser, { articles: [] });
  assert.match(html, /<input type="radio" name="visibility" value="public" checked>/);
  assert.match(html, /担当者と管理者だけに表示/);
  assert.match(html, /<select name="nextStatus">/);
  assert.match(html, /<option value="pending" >保留にする/);
  assert.match(html, /data-submit-shortcut/);

  const draft = ticketPanel({ ...base, status: 'pending' }, [], false, agentUser, {
    articles: [], draft: { body: '途中の<文>', visibility: 'private', nextStatus: 'open' },
  });
  assert.match(draft, /data-submit-shortcut>途中の&lt;文&gt;<\/textarea>/);
  assert.match(draft, /value="private" checked/);
  assert.match(draft, /<option value="open" selected>未対応に戻す/);
});

test('deadlines read the same as the list column', () => {
  const html = ticketDeadlines({
    paused: false, alertLeadMinutes: 60,
    firstResponse: { dueAt: '2026-12-11T01:00:00.000Z', status: 'met', completedAt: '2026-12-11T00:20:00.000Z', remainingMinutes: 0, overdueMinutes: 0 },
    resolution: { dueAt: '2026-12-11T09:00:00.000Z', status: 'running', completedAt: null, remainingMinutes: 45, overdueMinutes: 0 },
  });
  assert.match(html, /data-due="done"><small>初回応答<\/small><strong>期限内に完了/);
  assert.match(html, /data-due="soon"><small>解決<\/small><strong>残り 0:45/);
  assert.equal(ticketDeadlines(null), '');
});
