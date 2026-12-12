// Scheduled tickets (SMB operations automation, item 7): recurring schedules
// and renewal schedules create one ticket per occurrence from the periodic
// scan, with the run, the ticket and the next occurrence in one batch.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

let app;
let origin;
const cookies = {};
const DAY = 86_400_000;
const JST = 9 * 3_600_000;

before(async () => {
  app = await start();
  origin = app.url.origin;
  // A group of its own keeps seeded contracts and licenses out of the counts.
  await app.db.batch([
    app.db.prepare(`INSERT INTO support_groups (id,name) VALUES ('facilities','総務・設備')`),
    app.db.prepare(`INSERT INTO memberships (user_id,group_id) VALUES ('agent','facilities')`),
  ]);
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
const todayJst = () => new Date(Date.now() + JST).toISOString().slice(0, 10);
const jstMidnight = (offsetDays = 0) => Math.floor((Date.now() + JST) / DAY) * DAY - JST + offsetDays * DAY;
const dateIn = (days) => new Date(Date.now() + JST + days * DAY).toISOString().slice(0, 10);

const recurring = (extra = {}) => ({
  name: '毎日のバックアップ確認', kind: 'recurring', title: '{date} バックアップの確認', description: '{month}のバックアップ結果を確認する。',
  category: 'software', ticketKind: 'request', impact: 3, urgency: 2, groupId: 'helpdesk', assigneeId: 'agent',
  frequency: 'daily', every: 1, time: '00:00', startsOn: dateIn(-10), skipIfOpen: true, ...extra,
});

async function create(persona, body) {
  return (await call(persona, 'schedules', { body })).targetId;
}

/** Makes a schedule due: its next run becomes `days` days ago at JST midnight. */
async function makeDue(id, days) {
  await app.db.prepare('UPDATE ticket_schedules SET next_run_at = ? WHERE id = ?').bind(new Date(jstMidnight(-days)).toISOString(), id).run();
}

const scan = () => call('admin', 'schedules/scan', { body: { automatic: true } });

test('a due recurring schedule creates one ticket for the latest missed occurrence, once', async () => {
  const id = await create('agent', recurring());
  const stored = await first('SELECT next_run_at,requester_id FROM ticket_schedules WHERE id = ?', id);
  assert.equal(stored.next_run_at, new Date(jstMidnight(1)).toISOString());
  assert.equal(stored.requester_id, 'agent');
  const detail = await call('agent', `schedules/${id}`);
  assert.deepEqual(detail.upcoming, [1, 2, 3].map((days) => new Date(jstMidnight(days)).toISOString()));
  assert.equal(detail.schedule.canManage, true);

  // Nothing due: an automatic scan writes nothing.
  const idle = await scan();
  assert.equal(idle.operationId, null);

  await makeDue(id, 3);
  const result = await scan();
  const runs = result.runs.filter((run) => run.scheduleId === id);
  assert.equal(runs.length, 1);
  assert.deepEqual([runs[0].outcome, runs[0].missed, runs[0].occurrence], ['created', 3, new Date(jstMidnight(0)).toISOString()]);
  const ticket = await first('SELECT * FROM tickets WHERE id = ?', runs[0].ticketId);
  assert.equal(ticket.title, `${todayJst()} バックアップの確認`);
  assert.match(ticket.description, /^\d{4}年\d{1,2}月のバックアップ結果を確認する。$/);
  assert.deepEqual([ticket.requester_id, ticket.group_id, ticket.assignee_id, ticket.kind, ticket.impact, ticket.urgency, ticket.routing_source],
    ['agent', 'helpdesk', 'agent', 'request', 3, 2, 'manual']);
  assert.equal((await first('SELECT next_run_at FROM ticket_schedules WHERE id = ?', id)).next_run_at, new Date(jstMidnight(1)).toISOString());
  const audit = await first(`SELECT detail FROM operations WHERE action = 'schedule.scan' ORDER BY occurred_at DESC LIMIT 1`);
  assert.deepEqual(JSON.parse(audit.detail).runs.find((run) => run.schedule === id), { schedule: id, occurrence: runs[0].occurrence, missed: 3 });
  assert.equal((await scan()).operationId, null);

  // Staff see where the ticket came from.
  const view = await call('agent', `tickets/${ticket.id}`);
  assert.deepEqual([view.ticket.schedule_id, view.ticket.schedule_name], [id, '毎日のバックアップ確認']);

  // The same occurrence again (next run moved back to it) creates nothing.
  await makeDue(id, 0);
  assert.equal((await scan()).runs.filter((run) => run.scheduleId === id).length, 0);
  // The previous ticket is open, so the next occurrence is skipped.
  const at = (offset) => app.db.prepare('UPDATE ticket_schedules SET next_run_at = ? WHERE id = ?').bind(new Date(jstMidnight(0) + offset).toISOString(), id).run();
  await at(60_000);
  const skipped = (await scan()).runs.find((run) => run.scheduleId === id);
  assert.deepEqual([skipped.outcome, skipped.ticketId], ['skipped_open', null]);
  await app.db.prepare(`UPDATE tickets SET status = 'resolved', resolved_at = ?, version = version + 1 WHERE id = ?`).bind(new Date().toISOString(), ticket.id).run();
  await at(120_000);
  const again = (await scan()).runs.find((run) => run.scheduleId === id);
  assert.equal(again.outcome, 'created');

  await assert.rejects(app.db.prepare('DELETE FROM ticket_schedule_runs').run(), /Append-only/);
  await assert.rejects(app.db.prepare('UPDATE ticket_schedule_runs SET outcome = ? WHERE schedule_id = ?').bind('created', id).run(), /Append-only/);
  await assert.rejects(app.db.prepare('DELETE FROM ticket_schedules WHERE id = ?').bind(id).run(), /deactivated/);
});

test('concurrent scans create one ticket per occurrence, and assignees and requesters are checked at run time', async () => {
  const id = await create('agent', recurring({ name: '同時実行', skipIfOpen: false }));
  await makeDue(id, 0);
  const [one, two] = await Promise.all([scan(), scan()]);
  const created = [...one.runs, ...two.runs].filter((run) => run.scheduleId === id);
  assert.equal(created.length, 1);
  assert.equal((await all('SELECT id FROM ticket_schedule_runs WHERE schedule_id = ?', id)).length, 1);

  // An assignee who left the group: the ticket is unassigned.
  await app.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department) VALUES ('leaving-agent','urn:surf:local','leaving-agent','異動 予定','agent','IT')`).run();
  await app.db.prepare(`INSERT INTO memberships (user_id,group_id) VALUES ('leaving-agent','helpdesk')`).run();
  const moved = await create('agent', recurring({ name: '担当者の異動', assigneeId: 'leaving-agent', skipIfOpen: false }));
  await app.db.prepare(`DELETE FROM memberships WHERE user_id = 'leaving-agent'`).run();
  await makeDue(moved, 0);
  const movedRun = (await scan()).runs.find((run) => run.scheduleId === moved);
  assert.equal((await first('SELECT assignee_id FROM tickets WHERE id = ?', movedRun.ticketId)).assignee_id, null);

  // An inactive requester: nothing is created and the reason is kept.
  await app.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department) VALUES ('former-agent','urn:surf:local','former-agent','退職 済み','agent','IT')`).run();
  await app.db.prepare(`INSERT INTO memberships (user_id,group_id) VALUES ('former-agent','helpdesk')`).run();
  cookies['former-agent'] = await login('former-agent');
  const orphan = await create('former-agent', recurring({ name: '起票者が無効', assigneeId: null }));
  await app.db.prepare(`UPDATE users SET active = 0 WHERE id = 'former-agent'`).run();
  await makeDue(orphan, 0);
  const orphanRun = (await scan()).runs.find((run) => run.scheduleId === orphan);
  assert.deepEqual([orphanRun.outcome, orphanRun.ticketId], ['requester_inactive', null]);
  const listed = (await call('agent', 'schedules')).schedules.find((schedule) => schedule.id === orphan);
  assert.deepEqual([listed.requesterActive, listed.lastOutcome], [false, 'requester_inactive']);
  // Saving it again makes the saver the requester.
  const { schedule } = await call('agent', `schedules/${orphan}`);
  await call('agent', `schedules/${orphan}`, { method: 'PATCH', body: { ...recurring({ name: '起票者が無効', assigneeId: null }), version: schedule.version } });
  assert.equal((await first('SELECT requester_id FROM ticket_schedules WHERE id = ?', orphan)).requester_id, 'agent');
});

test('renewal schedules create one ticket per contract or license in their window', async () => {
  const now = new Date().toISOString();
  const assetId = randomUUID();
  const soon = randomUUID();
  const later = randomUUID();
  const license = randomUUID();
  await app.db.batch([
    app.db.prepare(`INSERT INTO assets (id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES (?,'FAC-001','複合機 3F','device','in_use','facilities',?,?)`).bind(assetId, now, now),
    app.db.prepare(`INSERT INTO asset_contracts (id,asset_id,kind,name,contact,expires_on,created_at,updated_at)
      VALUES (?,?,'support','保守契約A','保守会社',?,?,?)`).bind(soon, assetId, dateIn(20), now, now),
    app.db.prepare(`INSERT INTO asset_contracts (id,asset_id,kind,name,contact,expires_on,created_at,updated_at)
      VALUES (?,?,'warranty','延長保証','販売店',?,?,?)`).bind(later, assetId, dateIn(90), now, now),
    app.db.prepare(`INSERT INTO saas_licenses (id,name,vendor,group_id,seats,cost_per_seat,billing,renews_on,created_at,updated_at)
      VALUES (?,'会議室予約','Vendor','facilities',10,500,'annual',?,?,?)`).bind(license, dateIn(10), now, now),
  ]);
  const contracts = await create('agent', {
    name: '保守契約の更新', kind: 'renewal', title: '契約の更新：{name}', description: '{date} までに更新するか決める。',
    category: 'device', impact: 3, urgency: 3, groupId: 'facilities', source: 'asset_contract', leadDays: 30,
  });
  const licenses = await create('agent', {
    name: 'SaaS の更新', kind: 'renewal', title: 'SaaS の更新確認', category: 'software', groupId: 'facilities',
    source: 'saas_license', leadDays: 14,
  });
  const detail = await call('agent', `schedules/${contracts}`);
  assert.deepEqual(detail.targets.map((target) => [target.name, target.created]), [['複合機 3F（保守契約A）', false], ['複合機 3F（延長保証）', false]]);
  assert.equal(detail.targets[0].createOn, dateIn(-10));

  const result = await scan();
  const mine = result.runs.filter((run) => run.scheduleId === contracts || run.scheduleId === licenses);
  assert.deepEqual(mine.map((run) => run.occurrence).sort(), [`asset_contract:${soon}:${dateIn(20)}`, `saas_license:${license}:${dateIn(10)}`].sort());
  const contractTicket = await first('SELECT * FROM tickets WHERE id = ?', mine.find((run) => run.scheduleId === contracts).ticketId);
  assert.equal(contractTicket.title, '契約の更新：複合機 3F（保守契約A）');
  assert.equal(contractTicket.group_id, 'facilities');
  assert.equal(contractTicket.description, `${dateIn(20)} までに更新するか決める。\n\n対象：保守契約 複合機 3F（保守契約A）\n期限：${dateIn(20)}`);
  const licenseTicket = await first('SELECT title FROM tickets WHERE id = ?', mine.find((run) => run.scheduleId === licenses).ticketId);
  assert.equal(licenseTicket.title, 'SaaS の更新確認：会議室予約');
  // Already created: the next scan leaves them.
  const repeat = await scan();
  assert.equal(repeat.runs.filter((run) => run.scheduleId === contracts || run.scheduleId === licenses).length, 0);
  // A renewed contract (new date) is a new occurrence once it enters the window.
  await app.db.prepare('UPDATE asset_contracts SET expires_on = ? WHERE id = ?').bind(dateIn(25), soon).run();
  const renewed = (await scan()).runs.filter((run) => run.scheduleId === contracts);
  assert.deepEqual(renewed.map((run) => run.occurrence), [`asset_contract:${soon}:${dateIn(25)}`]);
  // Renewal schedules are not run by hand.
  assert.equal((await raw('agent', `schedules/${contracts}/run`, { body: {} })).status, 400);
});

test('managing schedules: groups, assignees, versions, manual runs and requester access', async () => {
  // The agent cannot use a group they do not belong to; assignees must be members.
  assert.equal((await raw('agent', 'schedules', { body: recurring({ groupId: 'platform', assigneeId: null }) })).status, 403);
  const notMember = await raw('agent', 'schedules', { body: recurring({ assigneeId: 'platform-agent' }) });
  assert.deepEqual([notMember.status, notMember.body.code], [409, 'ASSIGNEE_NOT_MEMBER']);
  assert.equal((await raw('agent', 'schedules', { body: recurring({ frequency: 'weekly', weekdays: [] }) })).status, 400);
  assert.equal((await raw('agent', 'schedules', { body: recurring({ frequency: 'monthly', monthDay: 1, monthWeek: 2, monthWeekday: 2 }) })).status, 400);
  assert.equal((await raw('agent', 'schedules', { body: recurring({ time: '25:00' }) })).status, 400);
  assert.equal((await raw('agent', 'schedules', { body: recurring({ startsOn: '2027-02-30' }) })).status, 400);
  assert.equal((await raw('requester', 'schedules', { body: recurring() })).status, 403);
  assert.equal((await raw('requester', 'schedules')).status, 403);

  const id = await create('agent', recurring({ name: '月次パッチ', frequency: 'monthly', monthWeek: 2, monthWeekday: 2, time: '10:00', assigneeId: null }));
  assert.equal((await raw('requester', `schedules/${id}`)).status, 403);
  // The platform agent sees it but cannot change or run it.
  const seen = await call('platform-agent', `schedules/${id}`);
  assert.equal(seen.schedule.canManage, false);
  assert.equal((await raw('platform-agent', `schedules/${id}/run`, { body: {} })).status, 403);
  assert.equal((await raw('platform-agent', `schedules/${id}`, { method: 'PATCH', body: { ...recurring(), version: 1 } })).status, 403);

  // A manual run creates a ticket now without moving the plan; the key replays.
  const before = (await first('SELECT next_run_at FROM ticket_schedules WHERE id = ?', id)).next_run_at;
  const key = randomUUID();
  const ran = await raw('agent', `schedules/${id}/run`, { body: {}, key });
  assert.equal(ran.status, 201, JSON.stringify(ran.body));
  assert.equal(ran.body.run.outcome, 'created');
  assert.match(ran.body.run.occurrence, /^manual:/);
  assert.equal((await raw('agent', `schedules/${id}/run`, { body: {}, key })).body.replay, true);
  assert.equal((await all('SELECT 1 FROM ticket_schedule_runs WHERE schedule_id = ?', id)).length, 1);
  assert.equal((await first('SELECT next_run_at FROM ticket_schedules WHERE id = ?', id)).next_run_at, before);

  // Versions, the kind, and deactivation.
  const stale = await raw('agent', `schedules/${id}`, { method: 'PATCH', body: { ...recurring(), version: 9 } });
  assert.equal(stale.status, 409);
  assert.equal((await raw('agent', `schedules/${id}`, { method: 'PATCH', body: { ...recurring(), kind: 'renewal', source: 'saas_license', leadDays: 3, version: 1 } })).status, 400);
  await call('agent', `schedules/${id}`, { method: 'PATCH', body: { ...recurring({ name: '月次パッチ', assigneeId: null }), active: false, version: 1 } });
  const inactive = await first('SELECT active,next_run_at,version FROM ticket_schedules WHERE id = ?', id);
  assert.deepEqual([inactive.active, inactive.next_run_at, inactive.version], [0, null, 2]);
  assert.equal((await raw('agent', `schedules/${id}/run`, { body: {} })).body.code, 'SCHEDULE_INACTIVE');
  assert.ok((await call('agent', 'schedules?view=inactive')).schedules.some((schedule) => schedule.id === id));
  // Only administrators run the scan.
  assert.equal((await raw('agent', 'schedules/scan', { body: { automatic: true } })).status, 403);
});
