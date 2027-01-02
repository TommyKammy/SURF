// Absences and on-call rotations (SMB operations, item 8): while an agent is
// away their tickets' notices also reach the stand-in, automatic assignment
// skips them, and with handover their open tickets move to the stand-in and
// come back at the end. A group's on-call person takes unassigned tickets.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

let app;
let origin;
const cookies = {};
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

before(async () => {
  app = await start();
  origin = app.url.origin;
  // A group of its own, so seeded tickets and rules stay out of the counts.
  const people = [['field-a', '現場 一郎'], ['field-b', '現場 二郎'], ['field-c', '現場 三郎']];
  await app.db.batch([
    app.db.prepare(`INSERT INTO support_groups (id,name) VALUES ('fieldops','現場サポート')`),
    ...people.flatMap(([id, name]) => [
      app.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department) VALUES (?,'urn:surf:local',?,?,'agent','IT')`).bind(id, id, name),
      app.db.prepare(`INSERT INTO memberships (user_id,group_id) VALUES (?,'fieldops')`).bind(id),
    ]),
    // field-a also works helpdesk tickets, where field-b is not a member.
    app.db.prepare(`INSERT INTO memberships (user_id,group_id) VALUES ('field-a','helpdesk')`),
  ]);
  for (const persona of ['requester', 'agent', 'platform-agent', 'admin', 'field-a', 'field-b', 'field-c']) {
    cookies[persona] = await login(persona);
  }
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
  const response = await fetch(origin + '/api/v1/' + path, { method: verb, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

async function call(persona, path, options) {
  const result = await raw(persona, path, options);
  assert.ok(result.status < 300, `${path}: ${result.status} ${JSON.stringify(result.body)}`);
  return result.body;
}

const first = (sql, ...args) => app.db.prepare(sql).bind(...args).first();
const all = async (sql, ...args) => (await app.db.prepare(sql).bind(...args).all()).results;
const iso = (offset) => new Date(Date.now() + offset).toISOString();
const scan = () => call('admin', 'absences/scan', { body: { automatic: true } });
const assignee = async (id) => (await first('SELECT assignee_id FROM tickets WHERE id = ?', id)).assignee_id;

/** A requester's ticket moved to the group and assignee (and status) given. */
async function ticket(group, assigneeId, status = 'open') {
  const { targetId } = await call('requester', 'tickets', {
    body: { title: `不在の試験 ${randomUUID().slice(0, 8)}`, description: '不在の試験です。', category: 'other', impact: 3, urgency: 3 },
  });
  await app.db.prepare(`UPDATE tickets SET group_id = ?, assignee_id = ?, status = ?,
      resolved_at = CASE WHEN ? = 'resolved' THEN ? ELSE NULL END, version = version + 1 WHERE id = ?`)
    .bind(group, assigneeId, status, status, iso(0), targetId).run();
  return targetId;
}

async function noticesTo(ticketId, eventType) {
  await call('admin', 'deliveries/process', { body: { limit: 100 } });
  const found = await all(`SELECT DISTINCT m.recipient_user_id FROM delivery_messages m JOIN delivery_events e ON e.id = m.event_id
    WHERE e.event_type = ? AND m.target_id = ?`, eventType, ticketId);
  return found.map((row) => row.recipient_user_id).sort();
}

test('an absence with handover moves open tickets to the stand-in and returns them at the end', async () => {
  const open = await ticket('fieldops', 'field-a');
  const pending = await ticket('fieldops', 'field-a', 'pending');
  const resolved = await ticket('fieldops', 'field-a', 'resolved');
  const otherGroup = await ticket('helpdesk', 'field-a');
  const created = await raw('field-a', 'absences', {
    body: { standInId: 'field-b', startsAt: iso(-HOUR), endsAt: iso(2 * DAY), reason: '夏季休暇', handover: true },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const absenceId = created.body.targetId;
  assert.deepEqual([created.body.absence.status, created.body.absence.moved], ['current', 2]);
  assert.deepEqual(await Promise.all([open, pending, resolved, otherGroup].map(assignee)), ['field-b', 'field-b', 'field-a', 'field-a']);
  const detail = await call('field-c', `absences/${absenceId}`);
  assert.deepEqual(detail.tickets.map((item) => item.id).sort(), [open, pending].sort());
  assert.equal(detail.uncovered, 1, 'the helpdesk ticket cannot go to a stand-in outside helpdesk');
  const audit = await first(`SELECT detail FROM operations WHERE action = 'absence.create' AND target_id = ?`, absenceId);
  assert.equal(JSON.parse(audit.detail).standInId, 'field-b');

  // The ticket that stayed with field-a shows the absence to staff only. Its
  // notices do not reach the stand-in, who is not in its group.
  const staffView = await call('admin', `tickets/${otherGroup}`);
  assert.equal(staffView.ticket.assignee_absence.standIn, '現場 二郎');
  assert.equal((await call('requester', `tickets/${otherGroup}`)).ticket.assignee_absence, null);
  const options = await call('admin', 'assignment-options');
  assert.ok(options.agents.find((agent) => agent.id === 'field-a').absent_until);
  assert.equal(options.agents.find((agent) => agent.id === 'field-b').absent_until, null);
  await call('requester', `tickets/${otherGroup}/replies`, { body: { body: '状況を教えてください。', visibility: 'public' } });
  assert.deepEqual(await noticesTo(otherGroup, 'ticket.reply.public'), ['field-a']);

  // Overlaps and who may register.
  const overlap = await raw('field-a', 'absences', { body: { standInId: 'field-c', startsAt: iso(DAY), endsAt: iso(3 * DAY) } });
  assert.equal(overlap.body.code, 'ABSENCE_OVERLAP');
  const covering = await raw('field-b', 'absences', { body: { standInId: 'field-c', startsAt: iso(DAY), endsAt: iso(3 * DAY) } });
  assert.equal(covering.body.code, 'COVERING_ABSENCE');
  const awayStandIn = await raw('field-c', 'absences', { body: { standInId: 'field-a', startsAt: iso(DAY), endsAt: iso(3 * DAY) } });
  assert.equal(awayStandIn.body.code, 'STAND_IN_ABSENT');
  assert.equal((await raw('field-c', 'absences', { body: { userId: 'field-b', standInId: 'field-c', startsAt: iso(4 * DAY), endsAt: iso(5 * DAY) } })).status, 403);
  assert.equal((await raw('requester', 'absences')).status, 403);
  assert.equal((await raw('field-c', 'absences', { body: { standInId: 'field-c', startsAt: iso(4 * DAY), endsAt: iso(5 * DAY) } })).body.code, 'STAND_IN_INVALID');
  assert.equal((await raw('field-c', 'absences', { body: { standInId: 'field-b', startsAt: iso(-3 * DAY), endsAt: iso(-DAY) } })).status, 400);
  assert.equal((await raw('field-c', 'absences', { body: { standInId: 'field-b', startsAt: '2027-02-30T09:00', endsAt: '2027-03-02T09:00' } })).status, 400);

  // Nothing is due yet; the pending ticket is resolved meanwhile.
  assert.equal((await scan()).operationId, null);
  await app.db.prepare(`UPDATE tickets SET status = 'resolved', resolved_at = ?, version = version + 1 WHERE id = ?`).bind(iso(0), pending).run();

  // The absence ends: the open ticket still with the stand-in comes back, once.
  await app.db.prepare('UPDATE agent_absences SET starts_at = ?, ends_at = ? WHERE id = ?').bind(iso(-3 * HOUR), iso(-2 * HOUR), absenceId).run();
  const ended = await scan();
  assert.deepEqual(ended.absences.map((item) => [item.id, item.ended, item.returned]), [[absenceId, true, 1]]);
  assert.deepEqual([await assignee(open), await assignee(pending)], ['field-a', 'field-b']);
  assert.equal((await scan()).operationId, null);
  const rows = await all('SELECT ticket_id,returned_at FROM absence_handovers WHERE absence_id = ?', absenceId);
  assert.deepEqual(rows.filter((row) => row.returned_at).map((row) => row.ticket_id), [open]);
  assert.equal((await call('field-a', 'absences?view=past')).absences.find((item) => item.id === absenceId).status, 'ended');

  await assert.rejects(app.db.prepare('DELETE FROM agent_absences WHERE id = ?').bind(absenceId).run(), /cancelled, not deleted/);
  await assert.rejects(app.db.prepare('DELETE FROM absence_handovers').run(), /Append-only/);
  await assert.rejects(app.db.prepare('UPDATE absence_handovers SET returned_at = NULL, returned_event_id = NULL WHERE ticket_id = ?').bind(open).run(), /Append-only/);
});

test('a later absence hands over once at its start, even with concurrent scans, and ending it returns the tickets', async () => {
  const tickets = await Promise.all([ticket('fieldops', 'field-b'), ticket('fieldops', 'field-b'), ticket('fieldops', 'field-b')]);
  const { targetId: absenceId, absence } = await call('admin', 'absences', {
    body: { userId: 'field-b', standInId: 'field-c', startsAt: iso(HOUR), endsAt: iso(3 * DAY), handover: true },
  });
  assert.deepEqual([absence.status, absence.moved, absence.createdBy], ['scheduled', 0, 'admin']);
  assert.deepEqual(await Promise.all(tickets.map(assignee)), ['field-b', 'field-b', 'field-b']);
  await app.db.prepare('UPDATE agent_absences SET starts_at = ? WHERE id = ?').bind(iso(-1000), absenceId).run();
  const [one, two] = await Promise.all([scan(), scan()]);
  const moved = [...one.absences, ...two.absences].filter((item) => item.id === absenceId && item.started);
  assert.ok(moved.length >= 1);
  assert.equal((await all('SELECT 1 FROM absence_handovers WHERE absence_id = ?', absenceId)).length, 3);
  assert.equal((await first('SELECT moved FROM agent_absences WHERE id = ?', absenceId)).moved, 3);
  assert.deepEqual(await Promise.all(tickets.map(assignee)), ['field-c', 'field-c', 'field-c']);
  // One ticket is taken by someone else meanwhile, so it stays.
  await app.db.prepare(`UPDATE tickets SET assignee_id = 'field-a', version = version + 1 WHERE id = ?`).bind(tickets[0]).run();

  // Ending early: only the person, the one who registered it, or an admin.
  const current = await call('field-b', `absences/${absenceId}`);
  assert.equal((await raw('field-c', `absences/${absenceId}/cancel`, { body: { version: current.absence.version } })).status, 403);
  assert.equal((await raw('field-b', `absences/${absenceId}/cancel`, { body: { version: 1 } })).status, 409);
  const key = randomUUID();
  const endedNow = await raw('field-b', `absences/${absenceId}/cancel`, { body: { version: current.absence.version }, key });
  assert.equal(endedNow.status, 200, JSON.stringify(endedNow.body));
  assert.deepEqual([endedNow.body.absence.status, endedNow.body.absence.returned], ['cancelled', 2]);
  assert.equal((await raw('field-b', `absences/${absenceId}/cancel`, { body: { version: current.absence.version }, key })).body.replay, true);
  assert.equal((await raw('field-b', `absences/${absenceId}/cancel`, { body: {} })).body.code, 'ABSENCE_ENDED');
  assert.deepEqual(await Promise.all(tickets.map(assignee)), ['field-a', 'field-b', 'field-b']);

  // A restore cancels an absence by its state alone. The scan still returns the
  // tickets at once, without waiting for the planned end.
  const waiting = await ticket('fieldops', 'field-b');
  const restored = await call('admin', 'absences', {
    body: { userId: 'field-b', standInId: 'field-c', startsAt: iso(-HOUR), endsAt: iso(3 * DAY), handover: true },
  });
  assert.equal(await assignee(waiting), 'field-c');
  await app.db.prepare(`UPDATE agent_absences SET state='cancelled',cancelled_at=?,cancelled_by='admin',
    cancel_event_id=event_id WHERE id=?`).bind(iso(0), restored.targetId).run();
  await scan();
  assert.equal(await assignee(waiting), 'field-b');

  // Without handover nothing moves, but notices still reach the stand-in.
  const kept = await ticket('fieldops', 'field-c');
  const plain = await call('field-c', 'absences', { body: { standInId: 'field-a', startsAt: iso(-HOUR), endsAt: iso(DAY) } });
  assert.equal(plain.absence.handover, false);
  assert.equal(await assignee(kept), 'field-c');
  await call('requester', `tickets/${kept}/replies`, { body: { body: '確認をお願いします。', visibility: 'public' } });
  assert.deepEqual(await noticesTo(kept, 'ticket.reply.public'), ['field-a', 'field-c']);
  await call('field-c', `absences/${plain.targetId}/cancel`, { body: {} });
});

test('the on-call person takes unassigned notices and automation assignments, skipping absent members', async () => {
  const startsAt = iso(-8 * DAY);
  // Rotation of a (k=0), b (k=1), c (k=2) weekly: eight days in, b is on call.
  assert.equal((await raw('platform-agent', 'oncall/fieldops', { method: 'PUT', body: { memberIds: ['field-a'], shiftDays: 7, startsAt } })).status, 403);
  const outsider = await raw('field-a', 'oncall/fieldops', { method: 'PUT', body: { memberIds: ['field-a', 'agent'], shiftDays: 7, startsAt } });
  assert.equal(outsider.body.code, 'MEMBER_NOT_IN_GROUP');
  assert.equal((await raw('field-a', 'oncall/fieldops', { method: 'PUT', body: { memberIds: ['field-a', 'field-a'], shiftDays: 7, startsAt } })).status, 400);
  const saved = await raw('field-a', 'oncall/fieldops', { method: 'PUT', body: { memberIds: ['field-a', 'field-b', 'field-c'], shiftDays: 7, startsAt } });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.equal((await raw('field-a', 'oncall/fieldops', { method: 'PUT', body: { memberIds: ['field-a'], shiftDays: 7, startsAt, version: 9 } })).status, 409);
  const group = (await call('platform-agent', 'oncall')).groups.find((item) => item.id === 'fieldops');
  assert.equal(group.canManage, false);
  assert.equal(group.current.id, 'field-b');
  assert.deepEqual(group.shifts.slice(0, 4).map((shift) => shift.userId), ['field-b', 'field-c', 'field-a', 'field-b']);
  assert.equal(group.shifts[0].startsAt, new Date(Date.parse(startsAt) + 7 * DAY).toISOString());

  // Unassigned ticket notices go to the on-call person, not the whole group.
  const unassigned = await ticket('fieldops', null);
  await call('requester', `tickets/${unassigned}/replies`, { body: { body: 'まだですか。', visibility: 'public' } });
  assert.deepEqual(await noticesTo(unassigned, 'ticket.reply.public'), ['field-b']);

  // The on-call person is away: the next member in order takes the shift.
  const away = await call('field-b', 'absences', { body: { standInId: 'field-a', startsAt: iso(-HOUR), endsAt: iso(DAY) } });
  assert.equal((await call('field-a', 'oncall')).groups.find((item) => item.id === 'fieldops').current.id, 'field-c');

  // Automation: "on-call" and a fixed assignee who is away (to their stand-in).
  const current = await call('admin', 'automation');
  const draft = await call('admin', 'automation/draft', {
    method: 'PUT', body: {
      version: current.draft.version, rules: [
        { id: randomUUID(), name: '現場は当番へ', enabled: true, trigger: 'ticket.created', stop: true,
          conditions: { keywords: ['現場当番'] }, actions: { groupId: 'fieldops', assign: 'oncall' } },
        { id: randomUUID(), name: '現場は二郎へ', enabled: true, trigger: 'ticket.created', stop: true,
          conditions: { keywords: ['現場指名'] }, actions: { groupId: 'fieldops', assign: 'fixed', assigneeId: 'field-b' } },
        { id: randomUUID(), name: '現場は順番に', enabled: true, trigger: 'ticket.created', stop: true,
          conditions: { keywords: ['現場順番'] }, actions: { groupId: 'fieldops', assign: 'round_robin' } },
      ],
    },
  });
  await call('admin', 'automation/publish', { body: { draftVersion: draft.draft.version } });
  const make = async (title) => (await call('requester', 'tickets', {
    body: { title, description: '自動割り当ての試験です。', category: 'other', impact: 3, urgency: 3 },
  })).targetId;
  assert.equal(await assignee(await make('現場当番の確認')), 'field-c');
  assert.equal(await assignee(await make('現場指名の確認')), 'field-a');
  const rotated = await Promise.all([make('現場順番の確認1'), make('現場順番の確認2'), make('現場順番の確認3'), make('現場順番の確認4')]);
  assert.ok(!(await Promise.all(rotated.map(assignee))).includes('field-b'), 'round robin skips the absent member');

  await call('field-b', `absences/${away.targetId}/cancel`, { body: {} });
  assert.equal(await assignee(await make('現場当番の再確認')), 'field-b');
  // A rotation can be turned off; then notices go to the whole group again.
  await call('field-a', 'oncall/fieldops', { method: 'PUT', body: { memberIds: ['field-a', 'field-b', 'field-c'], shiftDays: 7, startsAt, active: false, version: 1 } });
  const off = (await call('field-a', 'oncall')).groups.find((item) => item.id === 'fieldops');
  assert.deepEqual([off.rotation.active, off.current, off.shifts.length], [false, null, 0]);
  const loose = await ticket('fieldops', null);
  await call('requester', `tickets/${loose}/replies`, { body: { body: '至急です。', visibility: 'public' } });
  assert.deepEqual(await noticesTo(loose, 'ticket.reply.public'), ['field-a', 'field-b', 'field-c']);
  await assert.rejects(app.db.prepare(`DELETE FROM oncall_rotations`).run(), /turned off/);
  await call('admin', 'automation/draft', { method: 'PUT', body: { version: draft.draft.version, rules: [] } }).catch(() => null);
});
