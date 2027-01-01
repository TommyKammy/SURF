import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createWorld, KEYS, requestViaHttp } from './entrypoint-roles.support.mjs';
import { chatMessage, signChatEvent } from '../local/chat-signature.mjs';

let world;

before(async () => {
  world = await createWorld();
});

after(async () => {
  if (world) await world.close();
});

async function operationsMark(app) {
  return (await app.db.prepare('SELECT coalesce(max(rowid),0) AS m FROM operations').first()).m;
}

async function addedOperations(app, mark) {
  return (await app.db.prepare(
    'SELECT action,actor_id,target_id FROM operations WHERE rowid > ? ORDER BY rowid',
  ).bind(mark).all()).results;
}

function assertOperationRows(actual, expected, label) {
  const left = [...actual];
  const missing = [];
  for (const expectedRow of expected) {
    const index = left.findIndex((row) => (
      row.action === expectedRow.action
      && row.actor_id === expectedRow.actor
      && row.target_id === expectedRow.target
    ));
    if (index < 0) missing.push(expectedRow);
    else left.splice(index, 1);
  }
  assert.deepEqual(missing, [], `${label}: missing operations ${JSON.stringify(missing)} actual=${JSON.stringify(actual)}`);
  assert.deepEqual(left, [], `${label}: unexpected operations ${JSON.stringify(left)}`);
}

test('returned request without an available manager is queued by the routing step and audited', async () => {
  const app = world.companyApp;
  const created = await world.api('owner', 'POST', '/api/v1/requests', {
    body: {
      itemId: 'trial-laptop', revision: 1,
      answers: {
        subject: '監査 太郎', phone: '000-0000', device: 'Model A',
        start: '2030-01-01', delivery: '発送', address: '東京本社',
      },
    },
  });
  assert.equal(created.status, 201, `request create: ${created.status} ${created.text.slice(0, 200)}`);
  const id = JSON.parse(created.text).targetId;
  const returned = await world.api('approver', 'POST', `/api/v1/requests/${id}/decision`, {
    body: { version: 1, decision: 'return', reason: 'audit return' },
  });
  assert.equal(returned.status, 200, `request return: ${returned.status} ${returned.text.slice(0, 200)}`);
  const previousManager = (await app.db.prepare("SELECT manager_id FROM users WHERE id='requester'").first())?.manager_id;
  await app.db.prepare("UPDATE users SET manager_id=NULL WHERE id='requester'").run();
  try {
    const mark = await operationsMark(app);
    const resubmitted = await world.api('owner', 'POST', `/api/v1/requests/${id}/resubmit`, {
      body: {
        version: 2,
        answers: {
          subject: '監査 太郎', phone: '000-0000', device: 'Model A',
          start: '2030-01-01', delivery: '発送', address: '東京本社',
        },
      },
    });
    assert.equal(resubmitted.status, 200, `resubmit: ${resubmitted.status} ${resubmitted.text.slice(0, 200)}`);
    const rows = await addedOperations(app, mark);
    assertOperationRows(rows, [{ action: 'catalog.resubmit', actor: 'requester', target: id }],
      'manager unavailable resubmit');
    const queue = await app.db.prepare('SELECT state,requester_id FROM surf_manager_queue WHERE id=?').bind(id).first();
    assert.equal(queue?.state, 'routing');
  } finally {
    await app.db.prepare("UPDATE users SET manager_id=? WHERE id='requester'").bind(previousManager).run();
  }
});

test('scheduled automation scan records the system-scheduler actor and idle target', async () => {
  const app = world.companyApp;
  const current = await world.api('admin', 'GET', '/api/v1/automation');
  assert.equal(current.status, 200, `automation read: ${current.status} ${current.text.slice(0, 200)}`);
  const draft = JSON.parse(current.text).draft;
  const rule = {
    id: randomUUID(), name: 'audit idle rule', enabled: true, trigger: 'ticket.idle', stop: false,
    conditions: { kinds: ['incident'], statuses: ['open'], assigned: 'unassigned', idleMinutes: 30 },
    actions: { priority: 4 },
  };
  const saved = await world.api('admin', 'PUT', '/api/v1/automation/draft', {
    body: { version: draft.version, rules: [rule] },
  });
  assert.equal(saved.status, 200, `automation draft: ${saved.status} ${saved.text.slice(0, 200)}`);
  const published = await world.api('admin', 'POST', '/api/v1/automation/publish', {
    body: { draftVersion: JSON.parse(saved.text).draft.version },
  });
  assert.equal(published.status, 201, `automation publish: ${published.status} ${published.text.slice(0, 200)}`);
  const ticket = await world.api('owner', 'POST', '/api/v1/tickets', {
    body: {
      title: '定時監査の対象', description: '放置された問い合わせです。',
      topic: 'network', impact: 1, urgency: 1, intakeVersion: '1',
    },
  });
  assert.equal(ticket.status, 201, `ticket create: ${ticket.status} ${ticket.text.slice(0, 200)}`);
  const ticketId = JSON.parse(ticket.text).targetId;
  const old = new Date(Date.now() - 2 * 3_600_000).toISOString();
  await app.db.prepare('UPDATE tickets SET updated_at=?, assignee_id=NULL, status=? WHERE id=?')
    .bind(old, 'open', ticketId).run();
  const mark = await operationsMark(app);
  const response = await requestViaHttp(world.companyOrigin, 'POST', '/api/v1/scheduled/automation', {
    authorization: 'Bearer ' + KEYS.scheduler,
    'x-surf-runner-company': 'alpha',
    'content-type': 'application/json',
    'idempotency-key': randomUUID(),
  }, '{}', world.keepAlive);
  assert.equal(response.status, 200, `scheduled automation: ${response.status} ${response.text.slice(0, 200)}`);
  const body = JSON.parse(response.text);
  assert.ok(body.applied >= 1, `scheduled automation applied: ${response.text.slice(0, 200)}`);
  const rows = await addedOperations(app, mark);
  assertOperationRows(rows, [{ action: 'automation.scan', actor: 'system-scheduler', target: 'automation:idle' }],
    'scheduled automation scan');
});

test('signed mock chat event writes the resolved sender operation with its target', async () => {
  const app = world.devApp;
  const sendChat = async (event) => {
    const raw = JSON.stringify(event);
    const response = await requestViaHttp(world.devOrigin, 'POST', '/api/v1/integrations/slack/events', {
      'content-type': 'application/json',
      ...signChatEvent(KEYS.chat, 'slack', raw),
    }, raw, world.keepAlive);
    let parsed = null;
    try { parsed = JSON.parse(response.text); } catch { /* non-JSON */ }
    return { response, parsed };
  };
  const eventId = 'audit-chat-' + randomUUID();
  const text = '監査用チャット相談 ' + randomUUID().slice(0, 8);
  const mark = await operationsMark(app);
  const first = await sendChat(chatMessage('slack', {
    id: eventId, user: '@requester.slack.mock', text,
  }));
  assert.equal(first.response.status, 200, `chat ticket event: ${first.response.status} ${first.response.text.slice(0, 200)}`);
  const ticketId = first.parsed?.ticket?.id;
  assert.ok(ticketId, `chat ticket id: ${first.response.text.slice(0, 200)}`);
  const ticketRows = await addedOperations(app, mark);
  assertOperationRows(ticketRows, [{ action: 'ticket.create', actor: 'requester', target: ticketId }],
    'chat ticket creation');
  const markReply = await operationsMark(app);
  const reply = await sendChat(chatMessage('slack', {
    id: 'audit-chat-reply-' + randomUUID(),
    user: '@requester.slack.mock',
    text: '追加の連絡です。',
    thread: eventId,
  }));
  assert.ok(reply.response.status >= 200 && reply.response.status < 300,
    `chat reply event: ${reply.response.status} ${reply.response.text.slice(0, 200)}`);
  const replyRows = await addedOperations(app, markReply);
  assertOperationRows(replyRows, [{ action: 'ticket.reply', actor: 'requester', target: ticketId }],
    'chat reply');
});
