// Slack / Teams intake, thread replies and approval buttons (SMB operations
// automation, item 3).
//
// Events are signed local mock events. The sender is resolved from an active
// chat delivery address and acts through the same handlers as the screen.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chatButton, chatMessage, postChatEvent, signChatEvent } from '../local/chat-signature.mjs';
import { publishDrillItem, runChatDrill } from '../local/chat-drill.mjs';
import { start } from '../local/runtime.mjs';

const secret = randomUUID();
let app;
let origin;
const cookies = {};
const personas = ['requester', 'agent', 'platform-agent', 'manager', 'service-owner', 'admin'];

before(async () => {
  app = await start({ chatSigningSecret: secret });
  origin = app.url.origin;
  for (const persona of personas) cookies[persona] = await login(persona);
});

after(async () => app?.mf.dispose());

async function login(persona) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200, persona);
  return response.headers.get('set-cookie').split(';')[0];
}

async function call(persona, path, { method, body } = {}) {
  const verb = method ?? (body === undefined ? 'GET' : 'POST');
  const headers = { origin, cookie: cookies[persona] };
  if (verb !== 'GET') headers['idempotency-key'] = randomUUID();
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(origin + '/api/v1/' + path, {
    method: verb, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json();
  assert.ok(response.ok, `${verb} ${path}: ${response.status} ${JSON.stringify(value)}`);
  return value;
}

const first = (sql, ...args) => app.db.prepare(sql).bind(...args).first();
const all = async (sql, ...args) => (await app.db.prepare(sql).bind(...args).all()).results;
const count = async (sql, ...args) => (await first(sql, ...args)).n;
const address = (persona, source = 'slack') => `@${persona}.${source}.mock`;
const eventId = (source = 'slack') => `${source}-${randomUUID()}`;
const process = () => call('admin', 'deliveries/process', { body: { limit: 100 } });
const send = (event, source = 'slack', options) => postChatEvent(origin, secret, source, event, options);

async function threadsOf(persona, source = 'slack') {
  return (await call('admin', `integrations/chat/threads?source=${source}&user=${persona}`)).threads;
}

async function noticeFor(persona, requestId, source = 'slack') {
  const thread = (await threadsOf(persona, source)).find((entry) => entry.target?.id === requestId);
  const notice = thread?.entries.findLast((entry) => entry.direction === 'out' && entry.actions?.length);
  assert.ok(notice, `${persona} has a notice for ${requestId}`);
  return { messageId: notice.messageId, threadKey: thread.threadKey };
}

function press(persona, action, notice, reason, source = 'slack') {
  return send(chatButton(source, {
    id: eventId(source), user: address(persona, source), action, ref: notice.messageId,
    thread: notice.threadKey, reason,
  }), source);
}

test('only signed events within five minutes are read, and refusals leave no record', async () => {
  const inbound = () => count('SELECT count(*) AS n FROM integration_inbound_messages');
  const before = await inbound();
  const event = chatMessage('slack', { id: eventId(), user: address('requester'), text: '署名の確認' });
  const raw = JSON.stringify(event);
  const post = (headers, source = 'slack', body = raw) => fetch(`${origin}/api/v1/integrations/${source}/events`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body,
  });

  const unsigned = await post({});
  assert.equal(unsigned.status, 401);
  assert.equal((await unsigned.json()).code, 'CHAT_SIGNATURE_INVALID');
  const wrongSecret = await post(signChatEvent('another-secret', 'slack', raw));
  assert.equal((await wrongSecret.json()).code, 'CHAT_SIGNATURE_INVALID');
  // A Slack signature never verifies as a Teams event, and the body is signed.
  const teamsEvent = JSON.stringify(chatMessage('teams', { id: eventId('teams'), user: address('requester', 'teams'), text: 'x' }));
  const crossed = await post({
    'x-teams-signature': signChatEvent(secret, 'slack', teamsEvent)['x-slack-signature'],
    'x-teams-request-timestamp': signChatEvent(secret, 'slack', teamsEvent)['x-slack-request-timestamp'],
  }, 'teams', teamsEvent);
  assert.equal((await crossed.json()).code, 'CHAT_SIGNATURE_INVALID');
  const tampered = await post(signChatEvent(secret, 'slack', raw), 'slack', raw.replace('署名の確認', '改ざん'));
  assert.equal((await tampered.json()).code, 'CHAT_SIGNATURE_INVALID');

  const now = Math.floor(Date.now() / 1000);
  // The future stamp leaves room for the clock to move on before it is checked.
  // The exact limits are checked with a fixed clock in the next test.
  for (const stamp of [now - 301, now + 360]) {
    const stale = await post(signChatEvent(secret, 'slack', raw, stamp));
    assert.equal(stale.status, 401);
    assert.equal((await stale.json()).code, 'CHAT_TIMESTAMP_EXPIRED');
  }
  assert.equal(await inbound(), before, 'nothing is recorded and no event ID is claimed');
  assert.ok(await count(`SELECT count(*) AS n FROM access_events
    WHERE reason_code IN ('CHAT_SIGNATURE_INVALID','CHAT_TIMESTAMP_EXPIRED')`) >= 6);

  // Signed now, the same event is accepted, and the handshake answers.
  const fresh = await post(signChatEvent(secret, 'slack', raw));
  assert.ok(fresh.status < 300);
  const handshake = await send({ type: 'url_verification', challenge: 'challenge-value' });
  assert.deepEqual(handshake.body, { challenge: 'challenge-value' });
});

test('the signed time is accepted up to 300 seconds either way and refused from 301', async (t) => {
  // The check is not exported: the bundle adds an export to the real source, and
  // loads the app's entry first because the modules refer to each other.
  const bundle = await build({
    stdin: {
      contents: "import './index'; export { verifySignature } from './integrations/chat';",
      loader: 'ts', resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
    },
    bundle: true, write: false, format: 'esm', target: 'es2024', external: ['cloudflare:*'],
    plugins: [{
      name: 'export-signature-check',
      setup: ({ onLoad }) => onLoad({ filter: /[\\/]integrations[\\/]chat\.ts$/ }, async ({ path }) => ({
        contents: `${await readFile(path, 'utf8')}\nexport { verifySignature };\n`, loader: 'ts',
      })),
    }],
  });
  const { verifySignature } = await import('data:text/javascript;base64,'
    + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
  const now = 1_800_000_000;
  t.mock.timers.enable({ apis: ['Date'], now: now * 1000 });
  const raw = JSON.stringify({ type: 'event_callback' });
  for (const source of ['slack', 'teams']) {
    const verify = (offset) => verifySignature(new Request('http://surf.test/', {
      method: 'POST', headers: signChatEvent(secret, source, raw, now + offset),
    }), source, raw, secret);
    for (const offset of [-300, 0, 300]) await verify(offset);
    for (const offset of [-301, 301]) {
      await assert.rejects(verify(offset),
        (error) => error.status === 401 && error.code === 'CHAT_TIMESTAMP_EXPIRED', `${source} ${offset}`);
    }
  }
});

test('unknown and disabled senders are refused and recorded; nothing is created', async () => {
  const tickets = () => count('SELECT count(*) AS n FROM tickets');
  const ticketsBefore = await tickets();
  const unknown = await send(chatMessage('slack', { id: eventId(), user: '@nobody.slack.mock', text: 'パスワードを再設定したい' }));
  assert.equal(unknown.status, 202);
  assert.equal(unknown.body.status, 'rejected');
  assert.equal(unknown.body.reason, 'SENDER_NOT_AUTHORIZED');
  assert.deepEqual(unknown.body.replies, []);

  // A disabled destination and a disabled person are refused the same way,
  // and the record names the person.
  await app.db.prepare("UPDATE delivery_destinations SET active = 0 WHERE user_id = 'agent' AND channel = 'slack'").run();
  const disabled = await send(chatMessage('slack', { id: eventId(), user: address('agent'), text: 'VPN が切れます' }));
  assert.equal(disabled.body.reason, 'SENDER_NOT_AUTHORIZED');
  await app.db.prepare("UPDATE delivery_destinations SET active = 1 WHERE user_id = 'agent' AND channel = 'slack'").run();
  const row = await first('SELECT sender_user_id,status FROM integration_inbound_messages WHERE external_message_id = ?',
    disabled.body.eventId);
  assert.deepEqual({ ...row }, { sender_user_id: 'agent', status: 'rejected' });
  // An address of the other source is not a sender here.
  const crossed = await send(chatMessage('slack', { id: eventId(), user: address('requester', 'teams'), text: 'x' }));
  assert.equal(crossed.body.reason, 'SENDER_NOT_AUTHORIZED');
  assert.equal(await tickets(), ticketsBefore);

  // A disabled connection takes no events at all.
  await call('admin', 'integrations/connections/slack', { method: 'PATCH', body: { status: 'disabled' } });
  const closed = await send(chatMessage('slack', { id: eventId(), user: address('requester'), text: 'VPN' }));
  assert.equal(closed.status, 409);
  assert.equal(closed.body.code, 'LOCAL_CONNECTION_DISABLED');
  await call('admin', 'integrations/connections/slack', { method: 'PATCH', body: { status: 'available' } });
});

test('resending an event repeats no ticket, reply or answer; a changed event is a conflict', async () => {
  const text = 'プリンターが印刷できません';
  const id = eventId();
  const event = chatMessage('slack', { id, user: address('requester'), text });
  const firstTry = await send(event);
  assert.equal(firstTry.status, 200);
  const ticketId = firstTry.body.ticket?.id ?? null;
  let threadRoot = id;
  if (firstTry.body.status === 'suggested') {
    const button = firstTry.body.replies[0].actions.find((entry) => entry.id === 'create_ticket');
    const pressEvent = chatButton('slack', {
      id: eventId(), user: address('requester'), action: 'create_ticket', ref: button.value, thread: id,
    });
    const created = await send(pressEvent);
    // A second press with a new event ID still gives the same one ticket.
    const again = await send(chatButton('slack', {
      id: eventId(), user: address('requester'), action: 'create_ticket', ref: button.value, thread: id,
    }));
    assert.equal(again.body.reason, 'ALREADY_HANDLED');
    assert.equal(again.body.ticket.id, created.body.ticket.id);
    threadRoot = id;
    firstTry.body.ticket = created.body.ticket;
  }
  const ticket = firstTry.body.ticket ?? { id: ticketId };
  assert.ok(ticket.id);
  const resent = await send(event);
  assert.equal(resent.body.replay, true);
  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE title = ?', text), 1);
  assert.equal(await count('SELECT count(*) AS n FROM integration_inbound_messages WHERE external_message_id = ?', id), 1);
  const changed = await send(chatMessage('slack', { id, user: address('requester'), text: '別の内容' }));
  assert.equal(changed.status, 409);

  const reply = chatMessage('slack', { id: eventId(), user: address('requester'), text: '再起動しても同じです', thread: threadRoot });
  const replied = await send(reply);
  assert.equal(replied.body.status, 'reply_created');
  const replayed = await send(reply);
  assert.equal(replayed.body.replay, true);
  assert.equal(await count(`SELECT count(*) AS n FROM replies WHERE ticket_id = ? AND body = ?`,
    ticket.id, '再起動しても同じです'), 1);
  const record = await first(`SELECT reply_id,operation_id FROM integration_inbound_messages
    WHERE external_message_id = ?`, replied.body.eventId);
  assert.ok(record.reply_id && record.operation_id);
  assert.equal(await count(`SELECT count(*) AS n FROM operations WHERE actor_id = 'requester'
    AND operation_id = ? AND action = 'ticket.reply'`, record.operation_id), 1);

  // Someone else writing in the requester's thread is refused.
  const foreign = await send(chatMessage('slack', { id: eventId(), user: address('agent'), text: '割り込み', thread: threadRoot }));
  assert.equal(foreign.body.reason, 'THREAD_NOT_OWNED');
});

test('"solved" closes a suggestion without a ticket', async () => {
  const id = eventId();
  const asked = await send(chatMessage('slack', { id, user: address('requester'), text: 'パスワードを忘れました' }));
  assert.equal(asked.body.status, 'suggested');
  assert.ok(asked.body.replies[0].articles.length <= 3);
  const ref = asked.body.replies[0].actions[0].value;
  // A button of someone else's suggestion is not theirs to press.
  const stranger = await send(chatButton('slack', { id: eventId(), user: address('agent'), action: 'dismiss', ref }));
  assert.equal(stranger.body.reason, 'NOTICE_NOT_FOUND');
  const pending = await send(chatMessage('slack', { id: eventId(), user: address('requester'), text: '追記', thread: id }));
  assert.equal(pending.body.reason, 'INTAKE_PENDING');
  const solved = await send(chatButton('slack', { id: eventId(), user: address('requester'), action: 'dismiss', ref, thread: id }));
  assert.equal(solved.body.status, 'deflected');
  const late = await send(chatButton('slack', { id: eventId(), user: address('requester'), action: 'create_ticket', ref, thread: id }));
  assert.equal(late.body.reason, 'ALREADY_HANDLED');
  assert.equal(await count("SELECT count(*) AS n FROM tickets WHERE title = 'パスワードを忘れました'"), 0);
});

test('intake to resolution and a two-step approval match the screen on Slack and Teams', async () => {
  const report = await runChatDrill({ origin, secret });
  for (const source of ['slack', 'teams']) {
    const run = report[source];
    // The same operations, in the same order, as the screen's ticket.
    const actions = async (id) => (await all(`SELECT action FROM operations WHERE target_id = ?
      ORDER BY occurred_at,rowid`, id)).map((row) => row.action);
    assert.deepEqual(await actions(run.chatTicket), await actions(run.screenTicket));
    assert.deepEqual(await actions(run.chatRequest), await actions(run.screenRequest));
    // The chat operations were made by the people themselves.
    assert.deepEqual((await all(`SELECT DISTINCT actor_id FROM operations WHERE target_id = ?
      AND action = 'catalog.decision' ORDER BY actor_id`, run.chatRequest)).map((row) => row.actor_id),
    ['manager', 'service-owner']);
    // Nothing from the group's own work reached the requester's chat.
    const requesterChat = await all(`SELECT m.body,e.event_type FROM delivery_messages m
      JOIN delivery_events e ON e.id = m.event_id
      WHERE m.channel = ? AND m.recipient_user_id = 'requester' AND m.target_id = ?`, source, run.chatTicket);
    assert.ok(requesterChat.length >= 2);
    assert.ok(requesterChat.every((row) => ['ticket.reply.public', 'ticket.status.changed'].includes(row.event_type)));
    assert.ok(requesterChat.every((row) => !row.body.includes('内部メモ')));
    assert.ok(requesterChat.every((row) => !row.body.includes('担当グループ')));
    // E-mail is unchanged: the requester still gets the assignment notice there.
    assert.ok(await count(`SELECT count(*) AS n FROM delivery_messages m JOIN delivery_events e ON e.id = m.event_id
      WHERE m.channel = 'email' AND m.recipient_user_id = 'requester' AND m.target_id = ?
        AND e.event_type = 'ticket.assignment.changed'`, run.chatTicket) >= 1);
    // The staff member's notices sit in their own thread, not the requester's.
    const staffThreads = await threadsOf(run.agent, source);
    assert.ok(staffThreads.every((thread) => thread.threadKey !== run.intakeThread));
  }
});

test('a notice cannot decide after a withdrawal, a decision, a revoked delegation or an approver change', async () => {
  const itemId = 'chat-guard-two-step';
  await publishDrillItem((persona, path, options) => call(persona, path, options), itemId);
  const submit = async () => (await call('requester', 'requests', {
    body: { itemId, revision: 1, answers: { note: '判断の検証', reason: '通知からの判断を確かめます' } },
  })).targetId;

  // Withdrawn after the notice.
  const withdrawn = await submit();
  await process();
  const withdrawnNotice = await noticeFor('manager', withdrawn);
  await call('requester', `requests/${withdrawn}/cancel`, { body: { version: 1 } });
  assert.equal((await press('manager', 'approve', withdrawnNotice)).body.reason, 'REQUEST_WITHDRAWN');

  // Decided on the screen after the notice; a press of someone else's notice.
  const decided = await submit();
  await process();
  const decidedNotice = await noticeFor('manager', decided);
  assert.equal((await press('platform-agent', 'approve', decidedNotice)).body.reason, 'NOTICE_NOT_FOUND');
  await call('manager', `requests/${decided}/decision`, { body: { version: 1, decision: 'approve', reason: '' } });
  assert.equal((await press('manager', 'approve', decidedNotice)).body.reason, 'STAGE_CHANGED');

  // "Return" needs a reason, like the screen, and then returns the request.
  const returned = await submit();
  await process();
  const returnNotice = await noticeFor('manager', returned);
  const noReason = await press('manager', 'return', returnNotice);
  assert.equal(noReason.body.status, 'rejected');
  assert.equal(noReason.body.reason, 'INVALID_INPUT');
  const sentBack = await press('manager', 'return', returnNotice, '利用目的を追記してください');
  assert.equal(sentBack.body.status, 'decision_recorded');
  assert.equal(sentBack.body.request.state, 'returned');

  // A delegate's notice stops working once the delegation is revoked.
  const now = Date.now();
  const delegation = await call('manager', 'approval-delegations', {
    body: {
      delegateId: 'platform-agent', startsAt: new Date(now - 3600_000).toISOString(),
      endsAt: new Date(now + 3600_000).toISOString(), reason: '不在中の代理',
    },
  });
  const delegated = await submit();
  await process();
  const delegateNotice = await noticeFor('platform-agent', delegated);
  await call('manager', `approval-delegations/${delegation.targetId}/cancel`, {
    body: { version: delegation.delegation.version, reason: '帰任' },
  });
  assert.equal((await press('platform-agent', 'approve', delegateNotice)).body.reason, 'DELEGATION_REVOKED');
  const before = await call('requester', `requests/${delegated}`);
  assert.equal(before.request.state, 'manager');

  // The approver is handed over after the notice: the old approver's
  // delegate cannot decide from it, and the successor can from their own.
  const created = await call('admin', 'users', {
    body: { name: 'チャット 承認者', email: `chat-approver-${now}@example.test`, role: 'agent', group_ids: ['helpdesk'], active: true },
  });
  const approver = created.targetId;
  cookies[approver] = await login(approver);
  const handoverItem = 'chat-guard-handover';
  const draft = await call('admin', 'catalog-designer', {
    body: {
      itemId: handoverItem, title: '承認者交代の確認', summary: '通知後の承認者交代を確認します。',
      category: 'other', fulfillmentGroupId: 'helpdesk',
      fields: [{ key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 }],
      workflow: {
        schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
        steps: [{ key: 'owner', title: '責任者', kind: 'fixed', approver_id: approver }],
      },
    },
  });
  await call('admin', `catalog-designer/${handoverItem}/publish`, { body: { draftVersion: draft.draft.version, expectedRevision: 0 } });
  const handoverDelegation = await call(approver, 'approval-delegations', {
    body: {
      delegateId: 'agent', startsAt: new Date(now - 3600_000).toISOString(),
      endsAt: new Date(now + 3600_000).toISOString(), reason: '代理',
    },
  });
  assert.ok(handoverDelegation.targetId);
  const handed = (await call('requester', 'requests', {
    body: { itemId: handoverItem, revision: 1, answers: { note: '交代の検証' } },
  })).targetId;
  await process();
  const ownNotice = await noticeFor(approver, handed);
  const agentNotice = await noticeFor('agent', handed);
  const user = await call('admin', `users/${approver}`);
  await call('admin', `users/${approver}`, {
    method: 'PATCH', body: { version: user.user.version, active: false, successor_id: 'service-owner' },
  });
  assert.equal((await press('agent', 'approve', agentNotice)).body.reason, 'APPROVER_CHANGED');
  assert.equal((await press(approver, 'approve', ownNotice)).body.reason, 'SENDER_NOT_AUTHORIZED');
  await process();
  const successorNotice = await noticeFor('service-owner', handed);
  const approved = await press('service-owner', 'approve', successorNotice);
  assert.equal(approved.body.status, 'decision_recorded');
  assert.equal(approved.body.request.state, 'approved');
  // Every refused press is recorded with its reason and changed nothing.
  const refusals = await all(`SELECT reason FROM integration_inbound_messages
    WHERE source = 'slack' AND kind = 'action' AND status = 'rejected' AND catalog_request_id IN (?,?,?,?)`,
  withdrawn, decided, delegated, handed);
  assert.deepEqual(refusals.map((row) => row.reason).sort(),
    ['APPROVER_CHANGED', 'DELEGATION_REVOKED', 'REQUEST_WITHDRAWN', 'STAGE_CHANGED']);
});

test('a resent decision event is one decision', async () => {
  const itemId = 'chat-guard-resend';
  await publishDrillItem((persona, path, options) => call(persona, path, options), itemId);
  const id = (await call('requester', 'requests', {
    body: { itemId, revision: 1, answers: { note: '再送の検証', reason: '再送' } },
  })).targetId;
  await process();
  const notice = await noticeFor('manager', id);
  const event = chatButton('slack', {
    id: eventId(), user: address('manager'), action: 'approve', ref: notice.messageId, thread: notice.threadKey,
  });
  const [one, two] = await Promise.all([send(event), send(event)]);
  assert.deepEqual([one.body.status, two.body.status].sort(), ['decision_recorded', 'decision_recorded']);
  const again = await send(event);
  assert.equal(again.body.replay, true);
  assert.equal(await count(`SELECT count(*) AS n FROM operations WHERE target_id = ?
    AND action = 'catalog.decision'`, id), 1);
  assert.equal((await call('requester', `requests/${id}`)).request.state, 'owner');
});
