// Outage announcements and ticket links (SMB operations automation, item 6).
//
// One update replies to every linked open ticket and can resolve them in the
// same batch. Requesters see published outages on the portal and report that
// they are affected with one linked ticket each.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

let app;
let origin;
const cookies = {};

before(async () => {
  app = await start();
  origin = app.url.origin;
  for (const persona of ['requester', 'agent', 'platform-agent', 'admin']) cookies[persona] = await login(persona);
});

after(async () => app?.mf.dispose());

async function login(persona) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200, persona);
  return response.headers.get('set-cookie').split(';')[0];
}

async function raw(persona, path, { method, body, key } = {}) {
  const verb = method ?? (body === undefined ? 'GET' : 'POST');
  const headers = { origin, cookie: cookies[persona] };
  if (verb !== 'GET') headers['idempotency-key'] = key ?? randomUUID();
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(origin + '/api/v1/' + path, {
    method: verb, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

async function call(persona, path, options) {
  const result = await raw(persona, path, options);
  assert.ok(result.status < 300, `${path}: ${result.status} ${JSON.stringify(result.body)}`);
  return result.body;
}

const first = (sql, ...args) => app.db.prepare(sql).bind(...args).first();
const all = async (sql, ...args) => (await app.db.prepare(sql).bind(...args).all()).results;

let people = 0;
async function addRequester() {
  people += 1;
  const id = `affected-${people}`;
  await app.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department,email)
    VALUES (?,'urn:surf:local',?,?,'requester','営業',?)`).bind(id, id, `影響 ${people}`, `${id}@example.test`).run();
  cookies[id] = await login(id);
  return id;
}

async function report(persona, title) {
  const created = await call(persona, 'tickets', { body: {
    title, description: 'メールが送受信できません。', category: 'software', impact: 2, urgency: 2,
  } });
  return created.targetId;
}

async function createOutage(persona, extra = {}) {
  const created = await call(persona, 'outages', { body: {
    title: 'メールの送受信ができない', symptoms: 'Outlook でメールの送受信ができません。',
    workaround: 'ブラウザ版の Outlook を使ってください。', published: true, groupId: 'helpdesk', category: 'software', ...extra,
  } });
  return created.targetId;
}

async function post(persona, id, body, key) {
  const { outage } = await call(persona, `outages/${id}`);
  return raw(persona, `outages/${id}/updates`, { body: { version: outage.version, ...body }, key });
}

test('one update replies to every linked open ticket and resolves them in the same batch', async () => {
  const others = [await addRequester(), await addRequester()];
  const source = await report('requester', 'メールが届かない');
  const outageId = await createOutage('agent', { sourceTicketId: source });
  const linkedTickets = [source];
  for (const person of others) {
    const ticket = await report(person, 'Outlook が使えない');
    await call('agent', `outages/${outageId}/tickets`, { body: { ticketId: ticket } });
    linkedTickets.push(ticket);
  }
  // A merged ticket and a resolved ticket are linked but not touched.
  const resolvedTicket = await report('requester', 'メール（別件・解決済み）');
  await call('agent', `outages/${outageId}/tickets`, { body: { ticketId: resolvedTicket } });
  const { ticket: done } = await call('agent', `tickets/${resolvedTicket}`);
  await call('agent', `tickets/${resolvedTicket}`, { method: 'PATCH', body: {
    version: done.version, status: 'resolved', category: done.category, impact: done.impact, urgency: done.urgency,
    groupId: done.group_id, assigneeId: null, tags: '',
  } });

  const detail = await call('agent', `outages/${outageId}`);
  assert.equal(detail.outage.linked, 4);
  assert.equal(detail.outage.openLinked, 3);
  assert.equal(detail.outage.status, 'investigating');
  assert.equal(detail.tickets[0].source, 'staff');

  // Internal note: no reply, no ticket change.
  const before = await all('SELECT id,version FROM tickets WHERE id IN (?,?,?) ORDER BY id', ...linkedTickets);
  const note = await post('agent', outageId, { status: 'identified', body: 'メールサーバーの証明書の期限切れ。', public: false });
  assert.equal(note.status, 201, JSON.stringify(note.body));
  assert.equal(note.body.replied, 0);
  assert.deepEqual(await all('SELECT id,version FROM tickets WHERE id IN (?,?,?) ORDER BY id', ...linkedTickets), before);

  // Public update with replies: one public reply per open linked ticket.
  const key = randomUUID();
  const sent = await post('agent', outageId, { status: 'identified', body: '原因を特定しました。復旧作業中です。', public: true, replyToTickets: true }, key);
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.equal(sent.body.replied, 3);
  const replies = await all(`SELECT ticket_id,author_id,visibility,body FROM replies WHERE ticket_id IN (?,?,?,?)
    AND body LIKE '【障害のお知らせ】%'`, ...linkedTickets, resolvedTicket);
  assert.equal(replies.length, 3);
  assert.ok(replies.every((reply) => reply.author_id === 'agent' && reply.visibility === 'public'));
  assert.match(replies[0].body, /状態：原因特定\n\n原因を特定しました/);
  // The same key replays without a second set of replies.
  const { outage: afterSend } = await call('agent', `outages/${outageId}`);
  const again = await raw('agent', `outages/${outageId}/updates`, { key, body: {
    version: afterSend.version - 1, status: 'identified', body: '原因を特定しました。復旧作業中です。', public: true, replyToTickets: true,
  } });
  assert.equal(again.status, 200);
  assert.equal(again.body.replay, true);
  assert.equal((await all(`SELECT 1 FROM replies WHERE body LIKE '【障害のお知らせ】%'`)).length, 3);
  // Requesters are notified of the reply as of any public reply.
  await call('admin', 'deliveries/process', { body: { limit: 100 } });
  const notices = await all(`SELECT DISTINCT recipient_user_id FROM delivery_messages m JOIN delivery_events e ON e.id = m.event_id
    WHERE e.event_type = 'ticket.reply.public' AND m.target_id IN (?,?,?)`, ...linkedTickets);
  assert.deepEqual(notices.map((row) => row.recipient_user_id).sort(), ['requester', ...others].sort());

  // Resolve: the outage and its open linked tickets in one operation.
  const closed = await post('agent', outageId, { status: 'resolved', body: '証明書を更新し、復旧しました。', public: true, replyToTickets: true, resolveTickets: true });
  assert.equal(closed.status, 201, JSON.stringify(closed.body));
  assert.equal(closed.body.resolved, 3);
  const statuses = await all('SELECT status,resolved_at FROM tickets WHERE id IN (?,?,?)', ...linkedTickets);
  assert.ok(statuses.every((row) => row.status === 'resolved' && row.resolved_at));
  const outage = await first('SELECT status,resolved_at FROM outages WHERE id = ?', outageId);
  assert.equal(outage.status, 'resolved');
  assert.ok(outage.resolved_at);
  const audit = await first(`SELECT detail FROM operations WHERE action = 'outage.post' AND json_extract(detail,'$.status') = 'resolved'`);
  assert.deepEqual([JSON.parse(audit.detail).replied, JSON.parse(audit.detail).resolved], [3, 3]);
  const updates = await call('agent', `outages/${outageId}`);
  assert.deepEqual(updates.updates.map((update) => [update.status, update.public, update.replied, update.resolved]), [
    ['resolved', true, 3, 3], ['identified', true, 3, 0], ['identified', false, 0, 0],
  ]);
  await assert.rejects(app.db.prepare('DELETE FROM outage_updates').run(), /Append-only/);
});

test('updates touch only tickets the poster can work on, and keep the task guards', async () => {
  const outageId = await createOutage('admin', { groupId: 'platform', title: 'VPN の障害' });
  const helpdesk = await report('requester', 'VPN（ヘルプデスク）');
  const platform = await report('requester', 'VPN（基盤）');
  const { ticket } = await call('admin', `tickets/${platform}`);
  await call('admin', `tickets/${platform}`, { method: 'PATCH', body: {
    version: ticket.version, status: 'open', category: ticket.category, impact: ticket.impact, urgency: ticket.urgency,
    groupId: 'platform', assigneeId: null, tags: '',
  } });
  for (const id of [helpdesk, platform]) await call('admin', `outages/${outageId}/tickets`, { body: { ticketId: id } });
  // The platform agent manages the outage but cannot work on the helpdesk ticket.
  const sent = await post('platform-agent', outageId, { status: 'resolved', body: '復旧しました。', public: true, replyToTickets: true, resolveTickets: true });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.deepEqual([sent.body.replied, sent.body.resolved], [1, 1]);
  assert.equal((await first('SELECT status FROM tickets WHERE id = ?', helpdesk)).status, 'open');
  assert.equal((await first('SELECT status FROM tickets WHERE id = ?', platform)).status, 'resolved');
  // A parent with an open task keeps the resolution guard of fulfillment tasks.
  const guarded = await createOutage('admin', { title: '作業の確認' });
  const parent = await report('requester', '作業のある依頼');
  const plain = await report('requester', '作業のない依頼');
  const now = new Date().toISOString();
  await app.db.prepare(`INSERT INTO tickets (id,requester_id,title,description,category,impact,urgency,group_id,parent_ticket_id,created_at,updated_at)
    VALUES (?,'requester','子タスク','子タスク','account',1,1,'helpdesk',?,?,?)`).bind(randomUUID(), parent, now, now).run();
  for (const id of [parent, plain]) await call('admin', `outages/${guarded}/tickets`, { body: { ticketId: id } });
  const guardedPost = await post('admin', guarded, { status: 'resolved', body: '復旧しました。', public: true, replyToTickets: true, resolveTickets: true });
  assert.deepEqual([guardedPost.body.replied, guardedPost.body.resolved], [2, 1]);
  assert.equal((await first('SELECT status FROM tickets WHERE id = ?', parent)).status, 'open');
  assert.equal((await first('SELECT status FROM tickets WHERE id = ?', plain)).status, 'resolved');
  // The helpdesk agent cannot manage a platform outage, but sees it.
  const view = await call('agent', `outages/${outageId}`);
  assert.equal(view.outage.canManage, false);
  assert.equal(view.tickets.find((row) => row.id === platform).title, null);
  assert.equal((await post('agent', outageId, { status: 'monitoring', body: '経過観察', public: false })).status, 403);
  // Input rules.
  assert.equal((await post('admin', outageId, { status: 'monitoring', body: 'x', public: false, replyToTickets: true })).status, 400);
  assert.equal((await post('admin', outageId, { status: 'monitoring', body: 'x', public: true, resolveTickets: true })).status, 400);
  const stale = await raw('admin', `outages/${outageId}/updates`, { body: { version: 1, status: 'monitoring', body: '古い版' } });
  assert.equal(stale.status, 409);
});

test('a ticket links to one outage, linking needs access, and an outage holds up to its limit', async () => {
  const outageId = await createOutage('agent');
  const other = await createOutage('agent', { title: '別の障害' });
  const ticket = await report('requester', 'メールが遅い');
  await call('agent', `outages/${outageId}/tickets`, { body: { ticketId: ticket } });
  const twice = await raw('agent', `outages/${other}/tickets`, { body: { ticketId: ticket } });
  assert.equal(twice.body.code, 'ALREADY_LINKED');
  assert.equal((await raw('requester', `outages/${outageId}/tickets`, { body: { ticketId: ticket } })).status, 403);
  // The platform agent cannot link a helpdesk ticket.
  const platformOutage = await createOutage('platform-agent', { groupId: 'platform', title: '基盤の障害' });
  const helpdeskTicket = await report('requester', '基盤の問い合わせ');
  assert.equal((await raw('platform-agent', `outages/${platformOutage}/tickets`, { body: { ticketId: helpdeskTicket } })).status, 404);
  // Unlink, then link elsewhere.
  await call('agent', `outages/${outageId}/tickets/${ticket}/unlink`, { body: {} });
  await call('agent', `outages/${other}/tickets`, { body: { ticketId: ticket } });
  assert.equal((await first('SELECT outage_id FROM outage_tickets WHERE ticket_id = ?', ticket)).outage_id, other);
  // The ticket detail names its outage for staff.
  const detail = await call('agent', `tickets/${ticket}`);
  assert.equal(detail.outage.id, other);
  assert.equal(detail.outage.canManage, true);

  // The limit counts in the link batch.
  const full = await createOutage('admin', { title: '上限の確認' });
  const now = new Date().toISOString();
  const statements = [];
  for (let index = 0; index < 200; index += 1) {
    const id = randomUUID();
    statements.push(app.db.prepare(`INSERT INTO tickets (id,requester_id,title,description,category,impact,urgency,group_id,created_at,updated_at)
      VALUES (?,'requester','上限','上限','software',1,1,'helpdesk',?,?)`).bind(id, now, now));
    statements.push(app.db.prepare(`INSERT INTO outage_tickets (ticket_id,outage_id,source,linked_by,linked_at) VALUES (?,?,'staff','admin',?)`).bind(id, full, now));
  }
  for (let index = 0; index < statements.length; index += 100) await app.db.batch(statements.slice(index, index + 100));
  const extra = await report('requester', '201件目');
  assert.equal((await raw('admin', `outages/${full}/tickets`, { body: { ticketId: extra } })).body.code, 'TOO_MANY_TICKETS');

  // Creating: active groups the agent belongs to; titles required.
  assert.equal((await raw('agent', 'outages', { body: { title: 'x', groupId: 'platform', category: 'software' } })).status, 400);
  assert.equal((await raw('agent', 'outages', { body: { title: '', groupId: 'helpdesk', category: 'software' } })).status, 400);
  assert.equal((await raw('requester', 'outages', { body: { title: 'x', groupId: 'helpdesk', category: 'software' } })).status, 403);
});

test('requesters see published outages on the portal and report once', async () => {
  const hidden = await createOutage('agent', { title: '未掲載の障害', published: false });
  const outageId = await createOutage('agent', { title: 'ファイルサーバーに接続できない' });
  await post('agent', outageId, { status: 'identified', body: '内部メモ：スイッチの故障', public: false });
  await post('agent', outageId, { status: 'identified', body: 'ネットワーク機器を交換しています。', public: true });

  const portal = await call('requester', 'home/portal');
  const shown = portal.outages.find((row) => row.id === outageId);
  assert.ok(shown);
  assert.equal(portal.outages.some((row) => row.id === hidden), false);
  assert.equal(shown.latest.body, 'ネットワーク機器を交換しています。');
  assert.equal(shown.workaround, 'ブラウザ版の Outlook を使ってください。');
  assert.equal(shown.reportedTicketId, null);
  assert.deepEqual(Object.keys(shown).sort(), ['id', 'latest', 'reportedTicketId', 'resolvedAt', 'startedAt', 'status', 'symptoms', 'title', 'updatedAt', 'workaround']);
  assert.equal((await raw('requester', `outages/${hidden}`)).status, 404);
  const read = await call('requester', `outages/${outageId}`);
  assert.equal(read.reportedTicketId, null);
  assert.deepEqual(read.updates.map((update) => update.body), ['ネットワーク機器を交換しています。']);
  assert.equal(read.outage.groupId, undefined);

  // "I am affected": one linked ticket per requester and outage.
  const key = randomUUID();
  const reported = await raw('requester', `outages/${outageId}/report`, { body: { note: '3階の PC です。' }, key });
  assert.equal(reported.status, 201, JSON.stringify(reported.body));
  assert.equal((await raw('requester', `outages/${outageId}/report`, { body: { note: '3階の PC です。' }, key })).body.replay, true);
  assert.equal((await raw('requester', `outages/${outageId}/report`, { body: { note: '' } })).body.code, 'ALREADY_REPORTED');
  const ticket = await first(`SELECT t.*,ot.source FROM tickets t JOIN outage_tickets ot ON ot.ticket_id = t.id WHERE t.id = ?`, reported.body.targetId);
  assert.equal(ticket.requester_id, 'requester');
  assert.equal(ticket.group_id, 'helpdesk');
  assert.equal(ticket.source, 'requester');
  assert.match(ticket.title, /^障害の影響：ファイルサーバーに接続できない$/);
  assert.match(ticket.description, /3階の PC です。/);
  assert.equal((await call('requester', 'home/portal')).outages.find((row) => row.id === outageId).reportedTicketId, ticket.id);
  assert.equal((await call('requester', `outages/${outageId}`)).reportedTicketId, ticket.id);
  // The requester's ticket shows the published outage with public updates only.
  const mine = await call('requester', `tickets/${ticket.id}`);
  assert.equal(mine.outage.title, 'ファイルサーバーに接続できない');
  assert.deepEqual(mine.outage.updates.map((update) => update.body), ['ネットワーク機器を交換しています。']);
  assert.equal(mine.outage.groupId, undefined);
  // Unpublished outages and resolved ones refuse reports; unpublished links are not shown.
  assert.equal((await raw('requester', `outages/${hidden}/report`, { body: {} })).status, 404);
  const hiddenTicket = await report('requester', '未掲載の障害の問い合わせ');
  await call('agent', `outages/${hidden}/tickets`, { body: { ticketId: hiddenTicket } });
  const hiddenView = await call('requester', `tickets/${hiddenTicket}`);
  assert.equal(hiddenView.outage, undefined);
  assert.equal(hiddenView.ticket.outage_id, null);
  await post('agent', outageId, { status: 'resolved', body: '復旧しました。', public: true });
  const late = await addRequester();
  assert.equal((await raw(late, `outages/${outageId}/report`, { body: {} })).body.code, 'OUTAGE_RESOLVED');
  // Resolved outages stay on the portal for a few days.
  const latePortal = await call(late, 'home/portal');
  assert.equal(latePortal.outages.find((row) => row.id === outageId)?.status, 'resolved', JSON.stringify(latePortal.outages.map((row) => [row.title, row.status, row.startedAt])));
});
