// SaaS license ledger (SMB operations automation, item 5).
//
// Seats are assigned to users within the license's seat count, released with a
// reason and kept as history. Seats held by inactive users are listed to
// reclaim, and the offboarding "license recall" task cannot be resolved while
// the person who leaves still holds a seat.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

let app;
let origin;
const cookies = {};
const personas = ['requester', 'agent', 'platform-agent', 'manager', 'service-owner', 'admin'];
const M365 = 'd0000000-0000-4000-8000-000000000001';
const ADOBE = 'd0000000-0000-4000-8000-000000000003';
const ZOOM = 'd0000000-0000-4000-8000-000000000004';

before(async () => {
  app = await start();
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

let users = 0;
async function addUser(name) {
  users += 1;
  const id = `seat-holder-${users}`;
  await app.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department,email)
    VALUES (?,'urn:surf:local',?,?,'requester','営業',?)`).bind(id, id, name, `${id}@example.test`).run();
  return { id, email: `${id}@example.test` };
}

async function deactivate(userId) {
  const { user } = await call('admin', `users/${userId}`);
  await call('admin', `users/${userId}`, { method: 'PATCH', body: { version: user.version, active: false } });
}

const assign = (persona, licenseId, email, key) => raw(persona, `licenses/${licenseId}/seats`, { body: { email }, key });
const release = (persona, licenseId, seatId, reason = 'returned', key) =>
  raw(persona, `licenses/${licenseId}/seats/${seatId}/release`, { body: { reason }, key });
const seatOf = (licenseId, userId) => first(`SELECT * FROM saas_license_assignments
  WHERE license_id = ? AND user_id = ? AND released_at IS NULL`, licenseId, userId);

test('the ledger totals seats and monthly cost, and only staff read it', async () => {
  assert.equal((await raw('requester', 'licenses')).status, 403);
  const list = await call('agent', 'licenses');
  assert.deepEqual(list.licenses.map((license) => [license.name, license.used, license.seats, license.monthlyCost]), [
    ['Adobe Acrobat Pro', 2, 3, 5940],
    ['Microsoft 365 Business Standard', 6, 10, 18740],
    ['Slack プロ', 4, 8, 8400],
    ['Zoom プロ', 1, 2, 4250],
  ]);
  // Annual prices count as a twelfth a month; unused seats cost the same per seat.
  assert.deepEqual(list.totals, {
    licenses: 4, seats: 23, used: 13, monthlyCost: 37330, unusedMonthlyCost: 7496 + 4200 + 1980 + 2125,
    renewals: 2, reclaim: 0,
  });
  const adobe = list.licenses.find((license) => license.id === ADOBE);
  assert.equal(adobe.renewalSoon, true);
  // The helpdesk agent manages helpdesk licenses only.
  assert.equal(adobe.canManage, true);
  assert.equal(list.licenses.find((license) => license.id === M365).canManage, false);
  assert.deepEqual(list.groups.map((group) => group.id), ['helpdesk']);
  const renewal = await call('agent', 'licenses?view=renewal');
  assert.deepEqual(renewal.licenses.map((license) => license.name), ['Adobe Acrobat Pro', 'Slack プロ']);

  const detail = await call('agent', `licenses/${M365}`);
  assert.equal(detail.seats.length, 6);
  assert.deepEqual(detail.groups, []);
});

test('seats never exceed the seat count, even when assigned at the same time', async () => {
  const [one, two, three] = [await addUser('席 一'), await addUser('席 二'), await addUser('席 三')];
  // Zoom has 2 seats with 1 in use: two requests at once fill exactly one seat.
  const raced = await Promise.all([assign('agent', ZOOM, one.email), assign('agent', ZOOM, two.email)]);
  assert.deepEqual(raced.map((result) => result.status).sort(), [201, 409]);
  assert.equal((await first(`SELECT count(*) AS n FROM saas_license_assignments
    WHERE license_id = ? AND released_at IS NULL`, ZOOM)).n, 2);
  const full = await assign('agent', ZOOM, three.email);
  assert.equal(full.status, 409);
  assert.equal(full.body.code, 'NO_SEATS');

  // One active seat per user and license, active users only, known users only.
  const holder = raced[0].status === 201 ? one : two;
  const adobeFirst = await assign('agent', ADOBE, holder.email);
  assert.equal(adobeFirst.status, 201);
  assert.equal((await assign('agent', ADOBE, holder.email.toUpperCase())).body.code, 'ALREADY_ASSIGNED');
  assert.equal((await assign('agent', ADOBE, 'nobody@example.test')).body.code, 'USER_NOT_FOUND');
  const gone = await addUser('無効 利用者');
  await deactivate(gone.id);
  assert.equal((await assign('agent', ADOBE, gone.email)).body.code, 'USER_INACTIVE');
  // Another group's license is read-only for this agent.
  assert.equal((await assign('agent', M365, three.email)).status, 403);
  assert.equal((await assign('platform-agent', M365, three.email)).status, 201);

  // The partial unique index backs the rule up for a direct write.
  await assert.rejects(app.db.prepare(`INSERT INTO saas_license_assignments (id,license_id,user_id,assigned_at)
    VALUES (?,?,?,'2026-12-12T00:00:00Z')`).bind(randomUUID(), ADOBE, holder.id).run(), /UNIQUE/);
});

test('seat counts, deactivation and names are checked against seats in use', async () => {
  const { license } = await call('agent', `licenses/${ADOBE}`);
  const body = {
    version: license.version, name: license.name, vendor: license.vendor, groupId: license.groupId,
    seats: license.used - 1, costPerSeat: license.costPerSeat, billing: license.billing,
    renewsOn: license.renewsOn, notes: license.notes, active: true,
  };
  const fewer = await raw('agent', `licenses/${ADOBE}`, { method: 'PATCH', body });
  assert.equal(fewer.status, 409);
  assert.equal(fewer.body.code, 'SEATS_IN_USE');
  const off = await raw('agent', `licenses/${ADOBE}`, { method: 'PATCH', body: { ...body, seats: license.seats, active: false } });
  assert.equal(off.body.code, 'SEATS_IN_USE');
  const renamed = await raw('agent', `licenses/${ADOBE}`, { method: 'PATCH', body: { ...body, seats: license.seats, name: 'zoom プロ' } });
  assert.equal(renamed.body.code, 'LICENSE_EXISTS');
  const moved = await raw('agent', `licenses/${ADOBE}`, { method: 'PATCH', body: { ...body, seats: license.seats, groupId: 'platform' } });
  assert.equal(moved.status, 400);

  const key = randomUUID();
  const grown = await raw('agent', `licenses/${ADOBE}`, { method: 'PATCH', key, body: { ...body, seats: license.seats + 2, billing: 'monthly', costPerSeat: 2000 } });
  assert.equal(grown.status, 200, JSON.stringify(grown.body));
  const again = await raw('agent', `licenses/${ADOBE}`, { method: 'PATCH', key, body: { ...body, seats: license.seats + 2, billing: 'monthly', costPerSeat: 2000 } });
  assert.equal(again.body.replay, true);
  const stale = await raw('agent', `licenses/${ADOBE}`, { method: 'PATCH', body: { ...body, seats: license.seats + 3 } });
  assert.equal(stale.status, 409);
  const after = await call('agent', `licenses/${ADOBE}`);
  assert.equal(after.license.version, license.version + 1);
  assert.equal(after.license.monthlyCost, (license.seats + 2) * 2000);
  const audit = await first(`SELECT detail FROM operations WHERE action = 'license.update' AND target_id = ?`, ADOBE);
  assert.equal(JSON.parse(audit.detail).fromSeats, license.seats);

  // Creating: admins for any active group, agents for their own groups only.
  const created = await call('admin', 'licenses', { body: {
    name: 'Figma プロフェッショナル', vendor: 'Figma', groupId: 'platform', seats: 2, costPerSeat: 2250,
    billing: 'monthly', renewsOn: '2027-04-01', notes: '',
  } });
  assert.ok(created.targetId);
  const duplicate = await raw('admin', 'licenses', { body: {
    name: 'figma プロフェッショナル', groupId: 'platform', seats: 1, costPerSeat: 0, billing: 'monthly',
  } });
  assert.equal(duplicate.body.code, 'LICENSE_EXISTS');
  assert.equal((await raw('agent', 'licenses', { body: {
    name: 'Miro', groupId: 'platform', seats: 1, costPerSeat: 0, billing: 'monthly',
  } })).status, 400);
  assert.equal((await raw('admin', 'licenses', { body: {
    name: 'Miro', groupId: 'platform', seats: 1, costPerSeat: 0, billing: 'weekly',
  } })).status, 400);
  assert.equal((await raw('admin', 'licenses', { body: {
    name: 'Miro', groupId: 'platform', seats: 1, costPerSeat: 0, billing: 'monthly', renewsOn: '2027-02-30',
  } })).status, 400);
  await assert.rejects(app.db.prepare('DELETE FROM saas_licenses WHERE id = ?').bind(created.targetId).run(), /not deleted/);
});

test('released seats stay as history, and seats of inactive users are listed to reclaim', async () => {
  const leaver = await addUser('回収 対象');
  const seat = await assign('agent', ZOOM, leaver.email);
  const freed = await first(`SELECT id FROM saas_license_assignments WHERE license_id = ? AND released_at IS NULL
    AND user_id != ? ORDER BY assigned_at DESC LIMIT 1`, ZOOM, 'manager');
  if (seat.status === 409) {
    // Zoom is full from the race above; release the newest seat first.
    assert.equal((await release('agent', ZOOM, freed.id)).status, 200);
    assert.equal((await assign('agent', ZOOM, leaver.email)).status, 201);
  }
  await assign('agent', ADOBE, leaver.email);
  await deactivate(leaver.id);

  const list = await call('agent', 'licenses?view=reclaim');
  assert.deepEqual(list.licenses.map((license) => license.name).sort(), ['Adobe Acrobat Pro', 'Zoom プロ']);
  const pending = list.reclaims.filter((row) => row.userId === leaver.id);
  assert.deepEqual(pending.map((row) => row.licenseName).sort(), ['Adobe Acrobat Pro', 'Zoom プロ']);
  assert.ok(list.totals.reclaim >= 2);
  // Nothing is released automatically.
  assert.ok(await seatOf(ZOOM, leaver.id));

  const zoomSeat = await seatOf(ZOOM, leaver.id);
  const key = randomUUID();
  const released = await release('agent', ZOOM, zoomSeat.id, 'offboarding', key);
  assert.equal(released.status, 200, JSON.stringify(released.body));
  assert.equal((await release('agent', ZOOM, zoomSeat.id, 'offboarding', key)).body.replay, true);
  const twice = await release('agent', ZOOM, zoomSeat.id, 'offboarding');
  assert.equal(twice.body.code, 'ALREADY_RELEASED');
  const row = await first('SELECT * FROM saas_license_assignments WHERE id = ?', zoomSeat.id);
  assert.equal(row.release_reason, 'offboarding');
  assert.equal(row.released_by, 'agent');
  const { history } = await call('agent', `licenses/${ZOOM}`);
  assert.equal(history[0].id, zoomSeat.id);
  assert.equal(history[0].reason, 'offboarding');
  assert.ok(await first(`SELECT 1 FROM operations WHERE action = 'license.release'
    AND json_extract(detail,'$.seatId') = ?`, zoomSeat.id));
  await assert.rejects(app.db.prepare('DELETE FROM saas_license_assignments WHERE id = ?').bind(zoomSeat.id).run(), /not deleted/);
  await assert.rejects(app.db.prepare("UPDATE saas_license_assignments SET release_reason = 'other' WHERE id = ?")
    .bind(zoomSeat.id).run(), /only record their release/);
  // Another group's agent cannot release a helpdesk seat.
  const adobeSeat = await seatOf(ADOBE, leaver.id);
  assert.equal((await release('platform-agent', ADOBE, adobeSeat.id)).status, 403);
});

test('the offboarding license recall task waits until the leaver holds no seat', async () => {
  const leaver = await addUser('退職 ライセンス');
  await assign('platform-agent', M365, leaver.email);
  const slack = 'd0000000-0000-4000-8000-000000000002';
  await assign('platform-agent', slack, leaver.email);
  const created = await call('requester', 'requests', { body: { itemId: 'offboarding', revision: 1, answers: {
    email: leaver.email, lastDay: '2027-03-05', handover: '不要', reason: '退職のため',
  } } });
  for (const persona of ['manager', 'service-owner']) {
    const { request } = await call(persona, `requests/${created.targetId}`);
    await call(persona, `requests/${created.targetId}/decision`, {
      body: { version: request.version, decision: 'approve', reason: '' },
    });
  }
  const { request } = await call('requester', `requests/${created.targetId}`);
  const task = await first(`SELECT k.*,t.description FROM ticket_tasks k JOIN tickets t ON t.id = k.ticket_id
    WHERE k.parent_ticket_id = ? AND k.task_key = 'licenses'`, request.ticket.id);
  assert.equal(task.check_kind, 'license_recall');
  assert.equal(task.subject_user_id, leaver.id);
  assert.equal(task.template_revision, 2);
  assert.match(task.description, /- Microsoft 365 Business Standard/);
  assert.match(task.description, /- Slack プロ/);

  const detail = await call('platform-agent', `tickets/${task.ticket_id}`);
  assert.equal(detail.task.check, 'license_recall');
  assert.equal(detail.task.subject.held_seats, 2);
  assert.equal(detail.resolution_block.code, 'LICENSES_OUTSTANDING');

  const update = async () => {
    const { ticket } = await call('platform-agent', `tickets/${task.ticket_id}`);
    return raw('platform-agent', `tickets/${task.ticket_id}`, { method: 'PATCH', body: {
      version: ticket.version, status: 'resolved', category: ticket.category, impact: ticket.impact, urgency: ticket.urgency,
      groupId: ticket.group_id, assigneeId: ticket.assignee_id ?? null, tags: ticket.tags ?? '',
    } });
  };
  const blocked = await update();
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'LICENSES_OUTSTANDING');
  assert.match(blocked.body.message, /2件残っています/);

  for (const licenseId of [M365, slack]) {
    const seat = await seatOf(licenseId, leaver.id);
    assert.equal((await release('platform-agent', licenseId, seat.id, 'offboarding')).status, 200);
  }
  const done = await update();
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const history = await all(`SELECT release_reason FROM saas_license_assignments WHERE user_id = ?`, leaver.id);
  assert.deepEqual(history.map((row) => row.release_reason), ['offboarding', 'offboarding']);
});
