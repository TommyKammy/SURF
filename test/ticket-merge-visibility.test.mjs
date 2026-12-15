// Merge visibility boundaries for the normal ticket list/detail and the
// read-only merge history projection.
//
// The source ticket and the surviving target deliberately live in different
// groups with different requesters. A requester who owns only the source, the
// source group's agent, the target group's agent and an administrator are
// checked with separate sessions. Target identifiers must only be projected
// when that viewer can still read the target.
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

after(async () => {
  await app?.mf.dispose();
});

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

function mutate(path, cookie, body, { method = 'POST', operation = crypto.randomUUID() } = {}) {
  return call(path, { cookie, body, method, operation });
}

async function body(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function ticket(id, cookie) {
  return (await body(await call('tickets/' + id, { cookie }))).ticket;
}

async function createTicket(cookie, fields) {
  return body(await mutate('tickets', cookie, {
    description: '統合可視性の境界試験です。', kind: 'incident', impact: 1, urgency: 1,
    ...fields,
  }));
}

function keys(value, name, path = '') {
  const found = [];
  if (Array.isArray(value)) {
    value.forEach((entry, index) => found.push(...keys(entry, name, `${path}[${index}]`)));
  } else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      if (key === name) found.push(`${path}.${key}`);
      found.push(...keys(entry, name, `${path}.${key}`));
    }
  }
  return found;
}

function assertNoTarget(value, target, label) {
  const text = JSON.stringify(value);
  assert.ok(!text.includes(target.id), `${label}: target id leaked`);
  assert.ok(!text.includes(target.title), `${label}: target title leaked`);
  assert.ok(!text.includes(String(target.number)), `${label}: target number leaked`);
}

function assertNoRawMergedId(value, label) {
  assert.deepEqual(keys(value, 'merged_into_id'), [], `${label}: raw merged_into_id leaked`);
}

test('merge target identifiers are hidden from source-only viewers but kept for readers of both', async () => {
  const createdSource = await createTicket(requester, {
    title: '可視性試験の統合元', category: 'software',
  });
  const sourceId = createdSource.targetId;
  const createdTarget = await createTicket(admin, {
    title: '可視性試験の統合先', category: 'network',
  });
  const targetId = createdTarget.targetId;

  // Search the entire response, including revision hashes and UUIDs. A short
  // sentinel (4242) can occur in either even when the target is inaccessible.
  const targetNumber = 1_424_242_424;
  await app.db.prepare('UPDATE tickets SET number = ? WHERE id = ?').bind(targetNumber, targetId).run();
  const target = await ticket(targetId, admin);
  assert.equal(target.number, targetNumber);
  const source = await ticket(sourceId, requester);

  assert.equal((await call('tickets/' + targetId, { cookie: requester })).status, 404);
  assert.equal((await call('tickets/' + targetId, { cookie: agent })).status, 404);
  assert.equal((await call('tickets/' + targetId, { cookie: platformAgent })).status, 200);
  assert.equal((await call('tickets/' + sourceId, { cookie: platformAgent })).status, 404);

  await body(await mutate(`tickets/${sourceId}/merge`, admin, {
    targetId, sourceVersion: source.version, targetVersion: target.version,
    reason: '可視性の境界',
  }));

  for (const [label, cookie] of [['requester', requester], ['source group agent', agent]]) {
    const detail = await body(await call('tickets/' + sourceId, { cookie }));
    assert.equal(detail.ticket.merged, true, label);
    assert.equal(detail.ticket.merged_into, null, label);
    assert.equal(detail.ticket.has_merge_history, true, label);
    assertNoRawMergedId(detail, `${label} detail`);
    assertNoTarget(detail, target, `${label} detail`);

    const oldNumber = `INC-${String(source.number).padStart(4, '0')}`;
    const list = await body(await call('tickets?q=' + oldNumber, { cookie }));
    const row = list.tickets.find((entry) => entry.id === sourceId);
    assert.ok(row, `${label} list row`);
    assert.equal(row.merged, true, label);
    assert.equal(row.merged_into, null, label);
    assertNoRawMergedId(list, `${label} list`);
    assertNoTarget(list, target, `${label} list`);

    const records = await body(await call(`tickets/${sourceId}/merge-records`, { cookie }));
    assert.equal(records.ticket.merged, true, label);
    assert.equal(records.ticket.merged_into, null, label);
    assert.equal(records.root, null, label);
    assertNoTarget(records, target, `${label} records`);
    const sourceRow = records.sources.find((entry) => entry.id === sourceId);
    assert.ok(sourceRow, `${label} records source`);
    assert.equal(sourceRow.merged, true, label);
    assert.equal(sourceRow.merged_into_id, null, label);
  }

  // Hiding the raw target reference must not make a merged source writable.
  const hidden = await ticket(sourceId, agent);
  assert.equal((await mutate('tickets/' + sourceId, agent, {
    version: hidden.version, status: hidden.status, category: hidden.category,
    impact: hidden.impact, urgency: hidden.urgency, groupId: hidden.group_id,
    assigneeId: hidden.assignee_id, tags: hidden.tags,
  }, { method: 'PATCH' })).status, 409);

  // A viewer of both tickets keeps the old-number link and the target number.
  const adminDetail = await body(await call('tickets/' + sourceId, { cookie: admin }));
  assert.equal(adminDetail.ticket.merged, true);
  assert.equal(adminDetail.ticket.merged_into.id, targetId);
  assert.equal(adminDetail.ticket.merged_into.number, targetNumber);
  assertNoRawMergedId(adminDetail, 'admin detail');
  const adminTargetDetail = await body(await call('tickets/' + targetId, { cookie: admin }));
  assert.equal(adminTargetDetail.ticket.has_merge_history, true);

  const adminList = await body(await call(
    'tickets?q=' + `INC-${String(source.number).padStart(4, '0')}`, { cookie: admin },
  ));
  const adminRow = adminList.tickets.find((entry) => entry.id === sourceId);
  assert.ok(adminRow);
  assert.equal(adminRow.merged_into.id, targetId);
  assert.equal(adminRow.merged_into.number, targetNumber);
  assertNoRawMergedId(adminList, 'admin list');

  const adminRecords = await body(await call(`tickets/${sourceId}/merge-records`, { cookie: admin }));
  assert.equal(adminRecords.ticket.merged_into.id, targetId);
  assert.equal(adminRecords.root.id, targetId);
  assert.equal(adminRecords.root.number, targetNumber);
  const adminSourceRow = adminRecords.sources.find((entry) => entry.id === sourceId);
  assert.ok(adminSourceRow);
  assert.equal(adminSourceRow.merged, true);
  assert.equal(adminSourceRow.merged_into_id, targetId);

  // The target group alone must not learn about the source through the ledger.
  // The detail flag must also stay false, or the UI would probe merge history
  // that this viewer is not allowed to see.
  const platformTargetDetail = await body(await call('tickets/' + targetId, { cookie: platformAgent }));
  assert.equal(platformTargetDetail.ticket.has_merge_history, false);
  assert.ok(!JSON.stringify(platformTargetDetail).includes(sourceId));
  assert.ok(!JSON.stringify(platformTargetDetail).includes(source.title));
  const platformRecords = await body(await call(`tickets/${targetId}/merge-records`, {
    cookie: platformAgent,
  }));
  assert.deepEqual(platformRecords.sources, []);
  assert.deepEqual(platformRecords.totals, { replies: 0, attachments: 0, assets: 0 });
  assert.ok(!JSON.stringify(platformRecords).includes(sourceId));
  assert.ok(!JSON.stringify(platformRecords).includes(source.title));
});

test('merge history stays functional above the D1 bind limit for a large family', async () => {
  const targetId = crypto.randomUUID();
  const targetNumber = 5000;
  const now = new Date().toISOString();
  const statements = [
    app.db.prepare(`INSERT INTO tickets
      (number,id,requester_id,title,description,category,impact,urgency,status,group_id,
       tags,created_at,updated_at)
      VALUES (?,?,'admin',?,?,'software',1,1,'open','helpdesk','',?,?)`)
      .bind(targetNumber, targetId, '大人数家族の統合先', '統合履歴の結合上限を確認します。', now, now),
  ];

  // 51 children make the family 52 rows. The old query bound two copies of the
  // family as IN parameters (104 binds) and failed at D1's 100-parameter limit.
  for (let index = 0; index < 51; index += 1) {
    const sourceId = crypto.randomUUID();
    const sourceNumber = targetNumber + index + 1;
    const eventId = crypto.randomUUID();
    statements.push(
      app.db.prepare(`INSERT INTO operations
        (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
        VALUES (?,'admin',?,'test.merge.family',?,'family','{}','test',?)`)
        .bind(eventId, crypto.randomUUID(), sourceId, now),
      app.db.prepare(`INSERT INTO tickets
        (number,id,requester_id,title,description,category,impact,urgency,status,group_id,
         tags,created_at,updated_at,merged_into_id,merged_at)
        VALUES (?,?,'admin',?,?,'software',1,1,'closed','helpdesk','',?,?,?,?)`)
        .bind(sourceNumber, sourceId, `大人数家族の統合元 ${index + 1}`,
          '統合履歴の結合上限を確認します。', now, now, targetId, now),
      app.db.prepare(`INSERT INTO ticket_merges
        (source_ticket_id,source_number,target_ticket_id,target_number,reason,merged_by,merged_at,event_id)
        VALUES (?,?,?,?,'大規模家族の試験','admin',?,?)`)
        .bind(sourceId, sourceNumber, targetId, targetNumber, now, eventId),
    );
  }
  await app.db.batch(statements);

  const records = await body(await call(`tickets/${targetId}/merge-records`, { cookie: admin }));
  assert.equal(records.sources.length, 51);
  assert.equal(records.totals.replies, 0);
  assert.equal(records.totals.attachments, 0);
  assert.equal(records.totals.assets, 0);

  const list = await body(await call(`tickets?q=INC-${targetNumber}`, { cookie: admin }));
  const row = list.tickets.find((entry) => entry.id === targetId);
  assert.ok(row);
  assert.equal(row.merged_into, null);
  assert.equal(row.merged, false);
});
