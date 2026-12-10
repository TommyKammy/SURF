import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

const pc = { itemId: 'pc-loan', revision: 1, answers: {
  model: 'Windows ノート', startDate: '2027-03-01', pickup: '東京本社', reason: '再送と引継ぎの確認',
} };
let app;
let dir;
let origin;
let admin;
let agent;
let requester;
let adminId;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-directory-replay-'));
  app = await start({ persist: dir });
  origin = app.url.origin;
  [admin, agent, requester] = await Promise.all(['admin', 'agent', 'requester'].map(login));
  adminId = await count('SELECT count(*) AS n FROM users WHERE id = ?', 'admin');
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function call(path, cookie, payload, { method, key = crypto.randomUUID() } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (payload !== undefined) Object.assign(headers, {
    origin, 'content-type': 'application/json', 'idempotency-key': key,
  });
  return fetch(origin + '/api/v1/' + path, {
    method: method ?? (payload === undefined ? 'GET' : 'POST'),
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

async function login(persona) {
  const response = await call('local/login', null, { persona });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

async function body(response, status = 200) {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
}

function withoutReplay(value) {
  const { replay, ...rest } = value;
  return rest;
}

async function count(sql, ...args) {
  return Number(await app.db.prepare(sql).bind(...args).first('n'));
}

function operations(key) {
  return count('SELECT count(*) AS n FROM operations WHERE operation_id = ?', key);
}

async function hash(action, input) {
  const bytes = await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify([action, input])));
  return Buffer.from(bytes).toString('hex');
}

async function runBatch(statements) {
  for (let index = 0; index < statements.length; index += 80) {
    await app.db.batch(statements.slice(index, index + 80));
  }
}

function insertRequests(prefix, requesterId, managerId, rows) {
  return rows.map((row, index) => app.db.prepare(`INSERT INTO catalog_requests
    (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    `${prefix}-${String(index + 1).padStart(12, '0')}`,
    'pc-loan', 1, row.requester ?? requesterId, managerId, 'service-owner',
    row.state ?? 'manager', new Date().toISOString(), new Date().toISOString(),
  ));
}

function insertTickets(prefix, requesterId, assigneeId, rows) {
  return rows.map((_, index) => app.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,
     assignee_id,created_at,updated_at,kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    `${prefix}-${String(index + 1).padStart(12, '0')}`,
    requesterId, `再送テスト ${index + 1}`, '引継ぎ対象の未完了チケット',
    'other', 1, 1, 'open', 'helpdesk', assigneeId,
    new Date().toISOString(), new Date().toISOString(), 'incident',
  ));
}

test('create and update replays stay stable, authorized, payload-bound and target the same record', async () => {
  const stamp = crypto.randomUUID().slice(0, 8);

  const userKey = crypto.randomUUID();
  const userInput = {
    name: '再送 太郎', email: `replay-${stamp}@example.test`,
    department: `再送部署 ${stamp}`, role: 'agent', group_ids: ['helpdesk'],
  };
  const userFirst = await body(await call('users', admin, userInput, { key: userKey }), 201);
  assert.equal(userFirst.replay, false);
  const userSecond = await body(await call('users', admin, userInput, { key: userKey }), 200);
  assert.equal(userSecond.replay, true);
  assert.equal(userSecond.targetId, userFirst.targetId);
  assert.deepEqual(withoutReplay(userSecond), withoutReplay(userFirst));
  assert.equal(await operations(userKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM users WHERE email = ?', userInput.email), 1);
  assert.equal(await count('SELECT count(*) AS n FROM departments WHERE title = ?', userInput.department), 1);

  const differentUser = await call('users', admin,
    { ...userInput, email: `other-${stamp}@example.test` }, { key: userKey });
  assert.equal(differentUser.status, 409);
  assert.equal((await differentUser.json()).code, 'CONFLICT');
  assert.equal(await operations(userKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM users WHERE email = ?', `other-${stamp}@example.test`), 0);

  const denied = await call('users', agent, userInput, { key: userKey });
  assert.equal(denied.status, 403);
  assert.equal(await count('SELECT count(*) AS n FROM users WHERE email = ?', userInput.email), 1);

  const groupKey = crypto.randomUUID();
  const groupInput = { name: `再送グループ ${stamp}`, active: true, member_ids: ['agent'] };
  const groupFirst = await body(await call('groups', admin, groupInput, { key: groupKey }), 201);
  const groupSecond = await body(await call('groups', admin, groupInput, { key: groupKey }), 200);
  assert.equal(groupSecond.replay, true);
  assert.equal(groupSecond.targetId, groupFirst.targetId);
  assert.deepEqual(withoutReplay(groupSecond), withoutReplay(groupFirst));
  assert.equal(await operations(groupKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM support_groups WHERE name = ?', groupInput.name), 1);

  const concurrentGroupKey = crypto.randomUUID();
  const concurrentGroupInput = { name: `同時グループ ${stamp}`, member_ids: ['agent'] };
  const concurrentGroups = await Promise.all([
    call('groups', admin, concurrentGroupInput, { key: concurrentGroupKey }),
    call('groups', admin, concurrentGroupInput, { key: concurrentGroupKey }),
  ]);
  assert.deepEqual(concurrentGroups.map((response) => response.status).sort(), [200, 201]);
  const concurrentGroupBodies = await Promise.all(concurrentGroups.map((response) => response.json()));
  assert.equal(concurrentGroupBodies[0].targetId, concurrentGroupBodies[1].targetId);
  assert.equal(concurrentGroupBodies.filter((value) => value.replay).length, 1);
  assert.equal(await operations(concurrentGroupKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM support_groups WHERE name = ?',
    concurrentGroupInput.name), 1);

  const departmentKey = crypto.randomUUID();
  const departmentInput = { name: `再送課 ${stamp}` };
  const departmentFirst = await body(await call('departments', admin, departmentInput, { key: departmentKey }), 201);
  const departmentSecond = await body(await call('departments', admin, departmentInput, { key: departmentKey }), 200);
  assert.equal(departmentSecond.replay, true);
  assert.equal(departmentSecond.targetId, departmentFirst.targetId);
  assert.deepEqual(withoutReplay(departmentSecond), withoutReplay(departmentFirst));
  assert.equal(await operations(departmentKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM departments WHERE title = ?', departmentInput.name), 1);

  const concurrentDepartmentKey = crypto.randomUUID();
  const concurrentDepartmentInput = { name: `同時課 ${stamp}` };
  const concurrentDepartments = await Promise.all([
    call('departments', admin, concurrentDepartmentInput, { key: concurrentDepartmentKey }),
    call('departments', admin, concurrentDepartmentInput, { key: concurrentDepartmentKey }),
  ]);
  assert.deepEqual(concurrentDepartments.map((response) => response.status).sort(), [200, 201]);
  const concurrentDepartmentBodies = await Promise.all(concurrentDepartments.map((response) => response.json()));
  assert.equal(concurrentDepartmentBodies[0].targetId, concurrentDepartmentBodies[1].targetId);
  assert.equal(concurrentDepartmentBodies.filter((value) => value.replay).length, 1);
  assert.equal(await operations(concurrentDepartmentKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM departments WHERE title = ?',
    concurrentDepartmentInput.name), 1);

  const concurrentKey = crypto.randomUUID();
  const concurrentInput = {
    name: '同時 登録', email: `concurrent-${stamp}@example.test`, role: 'requester',
  };
  const concurrentResponses = await Promise.all([
    call('users', admin, concurrentInput, { key: concurrentKey }),
    call('users', admin, concurrentInput, { key: concurrentKey }),
  ]);
  assert.deepEqual(concurrentResponses.map((response) => response.status).sort(), [200, 201]);
  const concurrentBodies = await Promise.all(concurrentResponses.map((response) => response.json()));
  assert.equal(concurrentBodies[0].targetId, concurrentBodies[1].targetId);
  assert.equal(concurrentBodies.filter((value) => value.replay).length, 1);
  assert.equal(await operations(concurrentKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM users WHERE email = ?', concurrentInput.email), 1);

  const differentKey = crypto.randomUUID();
  const simultaneous = await Promise.all([
    call('users', admin, { name: '競合 A', email: `race-a-${stamp}@example.test` }, { key: differentKey }),
    call('users', admin, { name: '競合 B', email: `race-b-${stamp}@example.test` }, { key: differentKey }),
  ]);
  assert.deepEqual(simultaneous.map((response) => response.status).sort(), [201, 409]);
  assert.equal(await operations(differentKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM users WHERE email IN (?,?)',
    `race-a-${stamp}@example.test`, `race-b-${stamp}@example.test`), 1);

  const userVersion = userFirst.user.version;
  const userPatchKey = crypto.randomUUID();
  const userPatch = { version: userVersion, name: '再送 次郎', job_title: '主任' };
  const userPatched = await body(await call('users/' + userFirst.targetId, admin, userPatch,
    { method: 'PATCH', key: userPatchKey }));
  const userReplayed = await body(await call('users/' + userFirst.targetId, admin, userPatch,
    { method: 'PATCH', key: userPatchKey }));
  assert.equal(userReplayed.replay, true);
  assert.deepEqual(withoutReplay(userReplayed), withoutReplay(userPatched));
  assert.equal(await operations(userPatchKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM users WHERE id = ? AND version = ?',
    userFirst.targetId, userVersion + 1), 1);

  const userWrong = await call('users/' + userFirst.targetId, admin,
    { ...userPatch, name: '別の名前' }, { method: 'PATCH', key: userPatchKey });
  assert.equal(userWrong.status, 409);
  assert.equal((await userWrong.json()).code, 'CONFLICT');
  assert.equal(await count('SELECT count(*) AS n FROM users WHERE id = ? AND name = ?',
    userFirst.targetId, '再送 次郎'), 1);

  const concurrentPatchKey = crypto.randomUUID();
  const concurrentPatch = { version: userPatched.user.version, job_title: '同時更新' };
  const concurrentPatches = await Promise.all([
    call('users/' + userFirst.targetId, admin, concurrentPatch,
      { method: 'PATCH', key: concurrentPatchKey }),
    call('users/' + userFirst.targetId, admin, concurrentPatch,
      { method: 'PATCH', key: concurrentPatchKey }),
  ]);
  assert.deepEqual(concurrentPatches.map((response) => response.status), [200, 200]);
  const concurrentPatchBodies = await Promise.all(concurrentPatches.map((response) => response.json()));
  assert.equal(concurrentPatchBodies[0].targetId, concurrentPatchBodies[1].targetId);
  assert.equal(concurrentPatchBodies.filter((value) => value.replay).length, 1);
  assert.equal(await operations(concurrentPatchKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM users WHERE id = ? AND version = ?',
    userFirst.targetId, concurrentPatch.version + 1), 1);

  const groupVersion = groupFirst.group.version;
  const groupPatchKey = crypto.randomUUID();
  const groupPatch = { version: groupVersion, name: `再送グループ改名 ${stamp}`, member_ids: [] };
  const groupPatched = await body(await call('groups/' + groupFirst.targetId, admin, groupPatch,
    { method: 'PATCH', key: groupPatchKey }));
  const groupReplayed = await body(await call('groups/' + groupFirst.targetId, admin, groupPatch,
    { method: 'PATCH', key: groupPatchKey }));
  assert.equal(groupReplayed.replay, true);
  assert.deepEqual(withoutReplay(groupReplayed), withoutReplay(groupPatched));
  assert.equal(await operations(groupPatchKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM support_groups WHERE id = ? AND version = ?',
    groupFirst.targetId, groupPatched.group.version), 1);
  const groupWrong = await call('groups/' + groupFirst.targetId, admin,
    { ...groupPatch, name: `別グループ ${stamp}` }, { method: 'PATCH', key: groupPatchKey });
  assert.equal(groupWrong.status, 409);
  assert.equal((await groupWrong.json()).code, 'CONFLICT');

  const parent = await body(await call('departments', admin, { name: `再送親 ${stamp}` }), 201);
  const childKey = crypto.randomUUID();
  const childPatch = { version: departmentFirst.department.version, parent_id: parent.targetId };
  const childPatched = await body(await call('departments/' + departmentFirst.targetId, admin, childPatch,
    { method: 'PATCH', key: childKey }));
  const childReplayed = await body(await call('departments/' + departmentFirst.targetId, admin, childPatch,
    { method: 'PATCH', key: childKey }));
  assert.equal(childReplayed.replay, true);
  assert.deepEqual(withoutReplay(childReplayed), withoutReplay(childPatched));
  assert.equal(await operations(childKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM departments WHERE id = ? AND parent_id = ? AND version = ?',
    departmentFirst.targetId, parent.targetId, departmentFirst.department.version + 1), 1);

  const meKey = crypto.randomUUID();
  const mePatch = { name: '再送 美咲', job_title: '再送担当', language: 'en' };
  const mePatched = await body(await call('me', requester, mePatch, { method: 'PATCH', key: meKey }));
  const meReplayed = await body(await call('me', requester, mePatch, { method: 'PATCH', key: meKey }));
  assert.equal(meReplayed.replay, true);
  assert.deepEqual(withoutReplay(meReplayed), withoutReplay(mePatched));
  assert.equal(await operations(meKey), 1);
  const meWrong = await call('me', requester, { ...mePatch, name: '別名' }, { method: 'PATCH', key: meKey });
  assert.equal(meWrong.status, 409);

  const legacyId = `legacy-${stamp}`;
  const legacyEmail = `legacy-${stamp}@example.test`;
  const now = new Date().toISOString();
  await app.db.prepare(`INSERT INTO users
    (id,issuer,subject,name,role,department,active,email,job_title,manager_id,language,version,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    legacyId, 'urn:surf:local', legacyId, '旧式 太郎', 'requester', null, 1,
    legacyEmail, null, null, 'ja', 1, now,
  ).run();
  const legacyKey = crypto.randomUUID();
  const legacyInput = [legacyId, '旧式 太郎', legacyEmail, null, null, 'requester', true, null, []];
  await app.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    crypto.randomUUID(), 'admin', legacyKey, 'user.create', legacyId,
    await hash('user.create', legacyInput), crypto.randomUUID(), now, '{}',
  ).run();
  const legacyReplay = await body(await call('users', admin,
    { name: '旧式 太郎', email: legacyEmail, role: 'requester' }, { key: legacyKey }), 200);
  assert.equal(legacyReplay.replay, true);
  assert.equal(legacyReplay.targetId, legacyId);
  assert.equal(await operations(legacyKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM users WHERE email = ?', legacyEmail), 1);
});

test('handover replay preserves decisions and moves every unfinished item', async () => {
  const stamp = crypto.randomUUID().slice(0, 8);
  const manager = await body(await call('users', admin, {
    name: '引継 管理', email: `handover-manager-${stamp}@example.test`, role: 'agent',
  }), 201);
  const owner = await body(await call('users', admin, {
    name: '引継 依頼', email: `handover-requester-${stamp}@example.test`,
    role: 'requester', manager_id: manager.targetId,
  }), 201);
  const requesterCookie = await login(owner.targetId);
  const managerCookie = await login(manager.targetId);

  const approved = await body(await call('requests', requesterCookie, pc), 201);
  await body(await call('requests/' + approved.targetId + '/decision', managerCookie,
    { version: 1, decision: 'approve', reason: '引継ぎ前の判断' }));
  const pending = await body(await call('requests', requesterCookie, pc), 201);
  const historyBefore = (await body(await call('requests/' + approved.targetId, admin))).history;

  await runBatch(insertTickets(`55555555-5555-4555-8555`, owner.targetId, manager.targetId,
    Array.from({ length: 3 }, () => ({}))));
  const before = await body(await call('users/' + manager.targetId, admin));
  assert.equal(before.impact.pending_approvals.count, 1);
  assert.equal(before.impact.unfinished_tickets.count, 3);
  assert.ok(before.impact.pending_approvals.items.some((request) => request.id === pending.targetId));
  const agentTicketsBefore = await count('SELECT count(*) AS n FROM tickets WHERE assignee_id = ?', 'agent');

  const handoverKey = crypto.randomUUID();
  const patch = { version: before.user.version, active: false, successor_id: 'agent' };
  const handed = await body(await call('users/' + manager.targetId, admin, patch,
    { method: 'PATCH', key: handoverKey }));
  const replayed = await body(await call('users/' + manager.targetId, admin, patch,
    { method: 'PATCH', key: handoverKey }));
  assert.equal(handed.user.active, false);
  assert.equal(replayed.replay, true);
  assert.deepEqual(withoutReplay(replayed), withoutReplay(handed));
  assert.equal(await operations(handoverKey), 1);
  assert.equal(replayed.impact.pending_approvals.count, 0);
  assert.equal(replayed.impact.unfinished_tickets.count, 0);
  assert.equal(await count('SELECT count(*) AS n FROM catalog_requests WHERE manager_id = ?', manager.targetId), 0);
  assert.equal(await count('SELECT count(*) AS n FROM catalog_requests WHERE manager_id = ?', 'agent'), 2);
  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE assignee_id = ?', manager.targetId), 0);
  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE assignee_id = ?', 'agent'),
    agentTicketsBefore + 3);

  const pendingAfter = await body(await call('requests/' + pending.targetId, admin));
  assert.equal(pendingAfter.request.state, 'manager');
  assert.equal(pendingAfter.request.can_decide, false);
  assert.equal(await count('SELECT count(*) AS n FROM catalog_requests WHERE id = ? AND manager_id = ?',
    pending.targetId, 'agent'), 1);
  const historyAfter = (await body(await call('requests/' + approved.targetId, admin))).history;
  assert.deepEqual(historyAfter, historyBefore);
  const managerDetail = await body(await call('users/' + manager.targetId, admin));
  assert.ok(managerDetail.approval_history.some((entry) => entry.request_id === approved.targetId));
  assert.equal((await call('local/login', null, { persona: manager.targetId })).status, 401);

  const raceManager = await body(await call('users', admin, {
    name: '競合 管理', email: `race-manager-${stamp}@example.test`, role: 'agent',
  }), 201);
  const raceRequester = await body(await call('users', admin, {
    name: '競合 依頼', email: `race-requester-${stamp}@example.test`,
    role: 'requester', manager_id: raceManager.targetId,
  }), 201);
  const raceRequesterCookie = await login(raceRequester.targetId);
  const raceManagerCookie = await login(raceManager.targetId);
  const racing = await body(await call('requests', raceRequesterCookie, pc), 201);
  const raceUser = await body(await call('users/' + raceManager.targetId, admin));
  const [handoverResponse, decisionResponse] = await Promise.all([
    call('users/' + raceManager.targetId, admin,
      { version: raceUser.user.version, active: false, successor_id: 'agent' },
      { method: 'PATCH', key: crypto.randomUUID() }),
    call('requests/' + racing.targetId + '/decision', raceManagerCookie,
      { version: 1, decision: 'approve', reason: '競合確認' }),
  ]);
  assert.equal(handoverResponse.status, 200, await handoverResponse.clone().text());
  assert.ok([200, 401, 409].includes(decisionResponse.status),
    await decisionResponse.clone().text());
  const raceDetail = await body(await call('requests/' + racing.targetId, admin));
  const approvedByManager = raceDetail.history.filter((entry) =>
    entry.step === 'manager' && entry.actor === '競合 管理').length;
  assert.equal(approvedByManager, decisionResponse.status === 200 ? 1 : 0);
  assert.equal(await count('SELECT count(*) AS n FROM catalog_requests WHERE id = ? AND manager_id = ?',
    racing.targetId, 'agent'), 1);
});

test('impact counts stay exact beyond 101 rows and hidden approvals block handover', async () => {
  const stamp = crypto.randomUUID().slice(0, 8);
  const manager = await body(await call('users', admin, {
    name: '大量 管理', email: `bulk-manager-${stamp}@example.test`, role: 'agent',
  }), 201);
  const owner = await body(await call('users', admin, {
    name: '大量 依頼', email: `bulk-requester-${stamp}@example.test`,
    role: 'requester', manager_id: manager.targetId,
  }), 201);
  const bulkRequests = insertRequests('11111111-1111-4111-8111', owner.targetId, manager.targetId,
    Array.from({ length: 105 }, () => ({})));
  const bulkTickets = insertTickets('66666666-6666-4666-8666', owner.targetId, manager.targetId,
    Array.from({ length: 105 }, () => ({})));
  await runBatch([...bulkRequests, ...bulkTickets]);

  const before = await body(await call('users/' + manager.targetId, admin));
  assert.equal(before.impact.pending_approvals.count, 105);
  assert.equal(before.impact.pending_approvals.items.length, 101);
  assert.equal(before.impact.unfinished_tickets.count, 105);
  assert.equal(before.impact.unfinished_tickets.items.length, 101);
  assert.equal(before.impact.direct_reports.count, 1);
  assert.equal(before.impact.total, 211);
  const agentRequestsBefore = await count('SELECT count(*) AS n FROM catalog_requests WHERE manager_id = ?', 'agent');
  const agentTicketsBefore = await count('SELECT count(*) AS n FROM tickets WHERE assignee_id = ?', 'agent');

  const handoverKey = crypto.randomUUID();
  const handed = await body(await call('users/' + manager.targetId, admin, {
    version: before.user.version, active: false, successor_id: 'agent',
  }, { method: 'PATCH', key: handoverKey }));
  assert.equal(handed.impact.pending_approvals.count, 0);
  assert.equal(handed.impact.unfinished_tickets.count, 0);
  assert.equal(await count('SELECT count(*) AS n FROM catalog_requests WHERE manager_id = ?',
    manager.targetId), 0);
  assert.equal(await count('SELECT count(*) AS n FROM catalog_requests WHERE manager_id = ?',
    'agent'), agentRequestsBefore + 105);
  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE assignee_id = ?', manager.targetId), 0);
  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE assignee_id = ?', 'agent'),
    agentTicketsBefore + 105);
  const audit = await app.db.prepare(`SELECT detail FROM operations WHERE operation_id = ?`)
    .bind(handoverKey).first('detail');
  assert.equal(JSON.parse(audit).handover.pending_approvals, 105);
  assert.equal(JSON.parse(audit).handover.unfinished_tickets, 105);

  const conflictManager = await body(await call('users', admin, {
    name: '隠れ 管理', email: `hidden-manager-${stamp}@example.test`, role: 'agent',
  }), 201);
  const conflictOwner = await body(await call('users', admin, {
    name: '隠れ 依頼', email: `hidden-requester-${stamp}@example.test`,
    role: 'requester', manager_id: conflictManager.targetId,
  }), 201);
  const normal = insertRequests('22222222-2222-4222-8222', conflictOwner.targetId,
    conflictManager.targetId, Array.from({ length: 101 }, () => ({})));
  const hidden = insertRequests('33333333-3333-4333-8333', 'agent',
    conflictManager.targetId, [{}]);
  await runBatch([...normal, ...hidden]);
  const conflictBefore = await body(await call('users/' + conflictManager.targetId, admin));
  assert.equal(conflictBefore.impact.pending_approvals.count, 102);
  const denied = await call('users/' + conflictManager.targetId, admin, {
    version: conflictBefore.user.version, active: false, successor_id: 'agent',
  }, { method: 'PATCH', key: crypto.randomUUID() });
  assert.equal(denied.status, 409);
  assert.equal((await denied.json()).code, 'HANDOVER_INVALID');
  assert.equal(await count('SELECT count(*) AS n FROM users WHERE id = ? AND active = 1',
    conflictManager.targetId), 1);
  assert.equal(await count('SELECT count(*) AS n FROM catalog_requests WHERE manager_id = ?',
    conflictManager.targetId), 102);
});

test('concurrent department cycles and the last two administrators keep an invariant', async () => {
  const stamp = crypto.randomUUID().slice(0, 8);
  const a = await body(await call('departments', admin, { name: `循環 A ${stamp}` }), 201);
  const b = await body(await call('departments', admin, { name: `循環 B ${stamp}` }), 201);
  const cycleResponses = await Promise.all([
    call('departments/' + a.targetId, admin, { parent_id: b.targetId },
      { method: 'PATCH', key: crypto.randomUUID() }),
    call('departments/' + b.targetId, admin, { parent_id: a.targetId },
      { method: 'PATCH', key: crypto.randomUUID() }),
  ]);
  assert.equal(cycleResponses.filter((response) => response.status === 200).length, 1,
    JSON.stringify(await Promise.all(cycleResponses.map((response) => response.clone().text()))));
  assert.equal(await count(`SELECT count(*) AS n FROM departments a
    JOIN departments b ON b.id = a.parent_id AND b.parent_id = a.id`), 0);

  const parent = await body(await call('departments', admin, { name: `再送親 B ${stamp}` }), 201);
  const child = await body(await call('departments', admin, { name: `再送子 B ${stamp}` }), 201);
  const cycleKey = crypto.randomUUID();
  const move = { version: child.department.version, parent_id: parent.targetId };
  const moved = await body(await call('departments/' + child.targetId, admin, move,
    { method: 'PATCH', key: cycleKey }));
  const movedAgain = await body(await call('departments/' + child.targetId, admin, move,
    { method: 'PATCH', key: cycleKey }));
  assert.equal(movedAgain.replay, true);
  assert.deepEqual(withoutReplay(movedAgain), withoutReplay(moved));
  assert.equal(await operations(cycleKey), 1);
  assert.equal(await count('SELECT count(*) AS n FROM departments WHERE id = ? AND parent_id = ?',
    child.targetId, parent.targetId), 1);
  const wrongMove = await call('departments/' + child.targetId, admin,
    { ...move, parent_id: null }, { method: 'PATCH', key: cycleKey });
  assert.equal(wrongMove.status, 409);
  assert.equal(await count('SELECT count(*) AS n FROM departments WHERE id = ? AND parent_id = ?',
    child.targetId, parent.targetId), 1);

  const secondAdmin = await body(await call('users', admin, {
    name: '最後 管理者', email: `last-admin-${stamp}@example.test`, role: 'admin',
  }), 201);
  const secondAdminCookie = await login(secondAdmin.targetId);
  const firstAdmin = await body(await call('users/admin', admin));
  const [firstResult, secondResult] = await Promise.all([
    call('users/' + secondAdmin.targetId, admin,
      { version: secondAdmin.user.version, active: false },
      { method: 'PATCH', key: crypto.randomUUID() }),
    call('users/admin', secondAdminCookie,
      { version: firstAdmin.user.version, active: false },
      { method: 'PATCH', key: crypto.randomUUID() }),
  ]);
  const statuses = [firstResult.status, secondResult.status].sort();
  assert.equal(statuses[0], 200, JSON.stringify(await Promise.all([
    firstResult.clone().text(), secondResult.clone().text(),
  ])));
  assert.ok([401, 409].includes(statuses[1]), JSON.stringify(await Promise.all([
    firstResult.clone().text(), secondResult.clone().text(),
  ])));
  assert.equal(await count(`SELECT count(*) AS n FROM users WHERE role = 'admin' AND active = 1`), 1);
  assert.equal(adminId, 1);
});
