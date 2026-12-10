import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

const vpnTicket = 'c0000000-0000-4000-8000-000000000001';
const platformTicket = 'c0000000-0000-4000-8000-000000000006';
const pc = { itemId: 'pc-loan', revision: 1, answers: {
  model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: '段階1aの結合確認',
} };
const saas = { itemId: 'saas-account', revision: 1, answers: {
  service: 'Slack', displayName: '段階一課', team: 'IT', reason: '段階1aの引継ぎ確認',
} };
let app;
let dir;
let origin;
let requester;
let agent;
let admin;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-directory-test-'));
  app = await start({ persist: dir });
  origin = app.url.origin;
  [requester, agent, admin] = await Promise.all(['requester', 'agent', 'admin'].map(login));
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

function mutate(path, cookie, payload, options = {}) {
  return call(path, cookie, payload, options);
}

async function login(persona) {
  const response = await call('local/login', null, { persona });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function json(response) {
  const body = await response.json();
  assert.ok(response.ok, JSON.stringify(body));
  return body;
}

async function userDetail(id) {
  return json(await call('users/' + id, admin));
}

test('serves active local accounts and persists own profile and language', async () => {
  const accounts = await json(await call('local/accounts'));
  assert.ok(accounts.accounts.some((account) => account.id === 'agent'));
  assert.ok(!accounts.accounts.some((account) => account.id === 'missing'));

  const me = (await json(await call('me', requester))).user;
  assert.equal(me.id, 'requester');
  assert.equal(me.email, 'requester@example.test');
  assert.equal(me.manager_id, 'manager');
  assert.match(me.job_title, /総務/);
  assert.equal(me.language, 'ja');
  assert.equal(Number.isInteger(me.authz_version), true);
  assert.ok(me.groups.length === 0);

  const changed = await mutate('me', requester, {
    email: 'misaki@example.test', job_title: '総務リーダー', language: 'en', version: me.version,
  }, { method: 'PATCH' });
  const own = await json(changed);
  assert.equal(own.user.email, 'misaki@example.test');
  assert.equal(own.user.job_title, '総務リーダー');
  assert.equal(own.user.language, 'en');

  const restored = await json(await call('me', requester));
  assert.equal(restored.user.email, 'misaki@example.test');
  assert.equal(restored.user.language, 'en');
  assert.equal((await mutate('me', requester, { email: 'agent@example.test' }, { method: 'PATCH' })).status, 409);
  assert.equal((await mutate('me', requester, { role: 'admin' }, { method: 'PATCH' })).status, 400);
  const japanese = await json(await mutate('me/language', requester, {
    language: 'ja', version: own.user.version,
  }, { method: 'PATCH' }));
  assert.equal(japanese.user.language, 'ja');
});

test('denies directory reads and writes to non-admins', async () => {
  assert.equal((await call('users', requester)).status, 403);
  assert.equal((await call('groups', agent)).status, 403);
  assert.equal((await call('departments', requester)).status, 403);
  assert.equal((await mutate('users', agent, {
    name: '侵入', email: 'intruder@example.test', role: 'admin',
  })).status, 403);
  const events = await app.db.prepare(`SELECT reason_code FROM access_events WHERE reason_code = 'FORBIDDEN'`).all();
  assert.ok(events.results.length >= 4);
});

test('creates, searches and updates users with groups, manager and department', async () => {
  const department = await json(await mutate('departments', admin, {
    name: '営業', parent_id: 'dept-hq', head_user_id: 'manager',
  }));
  assert.equal(department.department.name, '営業');
  assert.equal(department.department.head_name, '井上 彩');

  const created = await json(await mutate('users', admin, {
    name: '山田 太郎', email: 'yamada@example.test', department: '営業',
    job_title: '営業担当', role: 'agent', manager_id: 'manager', group_ids: ['helpdesk'],
  }));
  assert.equal(created.user.name, '山田 太郎');
  assert.equal(created.user.department, '営業');
  assert.equal(created.user.manager_name, '井上 彩');
  assert.deepEqual(created.user.groups.map((group) => group.id), ['helpdesk']);
  const userId = created.targetId;

  const search = await json(await call('users?q=yamada&department=' + encodeURIComponent('営業')
    + '&role=agent&status=active', admin));
  assert.deepEqual(search.users.map((user) => user.id), [userId]);
  assert.equal((await mutate('users', admin, {
    name: '重複', email: 'YAMADA@example.test',
  })).status, 409);

  const patched = await json(await mutate('users/' + userId, admin, {
    version: created.user.version, name: '山田 次郎', job_title: '主任',
    role: 'requester', group_ids: ['platform'],
  }, { method: 'PATCH' }));
  assert.equal(patched.user.name, '山田 次郎');
  assert.equal(patched.user.role, 'requester');
  assert.deepEqual(patched.user.groups.map((group) => group.id), ['platform']);
  assert.equal(patched.user.manager_id, 'manager');

  assert.equal((await mutate('users/' + userId, admin, {
    version: created.user.version, name: '古い版',
  }, { method: 'PATCH' })).status, 409);
  const detail = await userDetail(userId);
  assert.equal(detail.user.name, '山田 次郎');
  assert.equal(detail.impact.pending_approvals.count, 0);
  assert.ok(Array.isArray(detail.approval_history));
});

test('manages department hierarchy and rejects cycles', async () => {
  const list = await json(await call('departments', admin));
  const sales = list.departments.find((department) => department.name === '営業');
  assert.ok(sales);
  const child = await json(await mutate('departments', admin, {
    name: '営業一課', parent_id: sales.id, head_user_id: 'agent',
  }));
  assert.equal(child.department.parent_id, sales.id);
  assert.equal(child.department.head_name, '青木 直樹');

  const detail = await json(await call('departments/' + sales.id, admin));
  assert.equal(detail.children.some((department) => department.id === child.targetId), true);
  assert.equal(detail.ancestors.some((department) => department.id === 'dept-hq'), true);

  const cycle = await mutate('departments/' + sales.id, admin, {
    version: detail.department.version, parent_id: child.targetId,
  }, { method: 'PATCH' });
  assert.equal(cycle.status, 400);
  assert.equal((await cycle.json()).code, 'DEPARTMENT_CYCLE');

  const headed = await json(await mutate('departments/' + sales.id, admin, {
    version: detail.department.version, head_user_id: 'agent',
  }, { method: 'PATCH' }));
  assert.equal(headed.department.head_name, '青木 直樹');
});

test('keeps at least one active administrator', async () => {
  const current = await userDetail('admin');
  const deactivate = await mutate('users/admin', admin, {
    version: current.user.version, active: false,
  }, { method: 'PATCH' });
  assert.equal(deactivate.status, 409);
  assert.equal((await deactivate.json()).code, 'LAST_ADMIN');
  const demote = await mutate('users/admin', admin, {
    version: current.user.version, role: 'requester',
  }, { method: 'PATCH' });
  assert.equal(demote.status, 409);
  assert.equal((await demote.json()).code, 'LAST_ADMIN');
  assert.equal((await userDetail('admin')).user.role, 'admin');
});

test('removes ticket visibility as soon as group membership ends', async () => {
  assert.equal((await call('tickets/' + vpnTicket, agent)).status, 200);
  const group = await json(await call('groups/helpdesk', admin));
  const removed = await json(await mutate('groups/helpdesk', admin, {
    version: group.group.version, member_ids: [],
  }, { method: 'PATCH' }));
  assert.equal(removed.group.members.length, 0);
  assert.equal((await call('tickets/' + vpnTicket, agent)).status, 404);
  const list = await json(await call('tickets', agent));
  assert.equal(list.tickets.some((ticket) => ticket.id === vpnTicket), false);

  const restored = await json(await mutate('groups/helpdesk', admin, {
    version: removed.group.version, member_ids: ['agent'],
  }, { method: 'PATCH' }));
  assert.equal(restored.group.members[0].id, 'agent');
  assert.equal((await call('tickets/' + vpnTicket, agent)).status, 200);
});

test('hands pending approvals and reports over while preserving approval history', async () => {
  const first = await json(await mutate('requests', requester, pc));
  const firstId = first.targetId;
  assert.equal((await mutate('requests/' + firstId + '/decision', await login('manager'), {
    version: 1, decision: 'approve', reason: '',
  })).status, 200);

  const second = await json(await mutate('requests', requester, pc));
  const secondId = second.targetId;
  const before = await userDetail('manager');
  assert.equal(before.impact.pending_approvals.count, 1);
  assert.equal(before.impact.pending_approvals.items[0].id, secondId);
  assert.ok(before.approval_history.some((entry) => entry.request_id === firstId));
  assert.equal(before.impact.department_heads.items.some((department) => department.id === 'dept-general'), true);

  const handed = await json(await mutate('users/manager', admin, {
    version: before.user.version, active: false, successor_id: 'agent',
  }, { method: 'PATCH' }));
  assert.equal(handed.user.active, false);
  assert.equal(handed.impact.pending_approvals.count, 0);
  assert.equal(handed.impact.department_heads.count, 0);

  const pending = await json(await call('requests/' + secondId, agent));
  assert.equal(pending.request.can_decide, true);
  assert.equal((await mutate('requests/' + secondId + '/decision', agent, {
    version: pending.request.version, decision: 'approve', reason: '',
  })).status, 200);

  const firstDetail = await json(await call('requests/' + firstId, admin));
  assert.ok(firstDetail.history.some((entry) => entry.step === 'manager' && entry.actor === '井上 彩'));
  const after = await userDetail('manager');
  assert.ok(after.approval_history.some((entry) => entry.request_id === firstId));
  const general = await json(await call('departments/dept-general', admin));
  assert.equal(general.department.head_user_id, 'agent');
  const requesterMe = await json(await call('me', requester));
  assert.equal(requesterMe.user.manager_id, 'agent');

  const third = await json(await mutate('requests', requester, pc));
  const thirdDetail = await json(await call('requests/' + third.targetId, agent));
  assert.equal(thirdDetail.request.can_decide, true);
  assert.equal((await mutate('requests/' + third.targetId + '/cancel', requester, { version: 1 })).status, 200);

  const inactive = await mutate('local/login', null, { persona: 'manager' });
  assert.equal(inactive.status, 401);
});

test('deactivates a group with handover and keeps catalog fulfillment linked', async () => {
  const successor = await json(await mutate('groups', admin, {
    name: '基盤サポート', member_ids: ['agent'],
  }));
  const request = await json(await mutate('requests', requester, saas));
  assert.equal((await mutate('requests/' + request.targetId + '/decision', agent, {
    version: 1, decision: 'approve', reason: '',
  })).status, 200);

  const platform = await json(await call('groups/platform', admin));
  assert.equal(platform.impact.published_items.count, 2);
  assert.equal(platform.impact.pending_requests.count, 1);
  assert.equal(platform.impact.unfinished_tickets.count, 1);
  assert.equal(platform.impact.successor_required, true);
  const missing = await mutate('groups/platform', admin, {
    version: platform.group.version, active: false,
  }, { method: 'PATCH' });
  assert.equal(missing.status, 409);
  assert.equal((await missing.json()).code, 'HANDOVER_REQUIRED');

  const moved = await json(await mutate('groups/platform', admin, {
    version: platform.group.version, active: false, successor_id: successor.targetId,
  }, { method: 'PATCH' }));
  assert.equal(moved.group.active, false);
  assert.equal(moved.group.successor_id, successor.targetId);

  const catalog = await json(await call('catalog/saas-account', admin));
  assert.equal(catalog.item.revision, 2);
  const next = await json(await call('groups/' + successor.targetId, admin));
  assert.equal(next.impact.published_items.count, 2);
  assert.equal(next.impact.unfinished_tickets.count, 1);
  const oldTicket = await json(await call('tickets/' + platformTicket, admin));
  assert.equal(oldTicket.ticket.group_id, successor.targetId);

  const approved = await json(await mutate('requests/' + request.targetId + '/decision', await login('service-owner'), {
    version: 2, decision: 'approve', reason: '',
  }));
  assert.equal(approved.replay, false);
  const completed = await json(await call('requests/' + request.targetId, admin));
  assert.equal(completed.request.state, 'approved');
  const work = await json(await call('tickets/' + completed.request.ticket.id, admin));
  assert.equal(work.ticket.group_id, successor.targetId);
  assert.equal(work.ticket.kind, 'request');
});

test('records directory changes with before and after audit details', async () => {
  const audit = await json(await call('audit', admin));
  const actions = new Set(audit.events.map((event) => event.action));
  for (const action of ['user.create', 'user.update', 'group.create', 'group.update',
    'department.create', 'department.update', 'profile.update']) {
    assert.equal(actions.has(action), true, action);
  }
  const userEvent = audit.events.find((event) => event.action === 'user.update' && event.target_id === 'manager');
  assert.ok(userEvent);
  const detail = JSON.parse(userEvent.detail);
  assert.equal(detail.before.active, true);
  assert.equal(detail.after.active, false);
  assert.equal(detail.handover.successor_id, 'agent');
  const groupEvent = audit.events.find((event) => event.action === 'group.update' && event.target_id === 'platform');
  assert.ok(groupEvent);
  const groupDetail = JSON.parse(groupEvent.detail);
  assert.equal(groupDetail.handover.published_items, 2);
  assert.equal(groupDetail.handover.pending_requests, 1);
});

test('lists only active personas and permits login with a created account', async () => {
  const accounts = await json(await call('local/accounts'));
  const yamada = accounts.accounts.find((account) => account.name === '山田 次郎');
  assert.ok(yamada);
  assert.equal(accounts.accounts.some((account) => account.id === 'manager'), false);

  const cookie = await login(yamada.id);
  const me = await json(await call('me', cookie));
  assert.equal(me.user.id, yamada.id);
  assert.equal(me.user.email, 'yamada@example.test');
  assert.equal((await mutate('local/logout', cookie, {})).status, 200);
  assert.equal((await call('me', cookie)).status, 401);
});

test('replays creates and updates with one target and one audit receipt', async () => {
  const body = {
    name: '再送 太郎', email: 'replay@example.test', department: 'IT',
    role: 'requester', group_ids: [],
  };
  const createKey = crypto.randomUUID();
  const [first, second] = await Promise.all([
    mutate('users', admin, body, { key: createKey }),
    mutate('users', admin, body, { key: createKey }),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 201]);
  const [a, b] = await Promise.all([first.json(), second.json()]);
  assert.equal(a.targetId, b.targetId);
  assert.deepEqual([a.replay, b.replay].sort(), [false, true]);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM users WHERE email = ?')
    .bind(body.email).first()).n, 1);
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM operations WHERE operation_id = ? AND action = 'user.create'")
    .bind(createKey).first()).n, 1);

  const detail = await userDetail(a.targetId);
  const update = { version: detail.user.version, name: '再送 次郎', job_title: '再送担当' };
  const updateKey = crypto.randomUUID();
  const [one, two] = await Promise.all([
    mutate('users/' + a.targetId, admin, update, { method: 'PATCH', key: updateKey }),
    mutate('users/' + a.targetId, admin, update, { method: 'PATCH', key: updateKey }),
  ]);
  assert.deepEqual([one.status, two.status], [200, 200]);
  const [oneBody, twoBody] = await Promise.all([one.json(), two.json()]);
  assert.deepEqual([oneBody.replay, twoBody.replay].sort(), [false, true]);
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM operations WHERE operation_id = ? AND action = 'user.update'")
    .bind(updateKey).first()).n, 1);
  assert.equal((await userDetail(a.targetId)).user.name, '再送 次郎');

  const groupBody = { name: '再送グループ', member_ids: ['agent'] };
  const groupKey = crypto.randomUUID();
  const [g1, g2] = await Promise.all([
    mutate('groups', admin, groupBody, { key: groupKey }),
    mutate('groups', admin, groupBody, { key: groupKey }),
  ]);
  assert.deepEqual([g1.status, g2.status].sort(), [200, 201]);
  const [groupA, groupB] = await Promise.all([g1.json(), g2.json()]);
  assert.equal(groupA.targetId, groupB.targetId);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM support_groups WHERE name = ?')
    .bind(groupBody.name).first()).n, 1);

  const departmentBody = { name: '再送部署', parent_id: 'dept-hq', head_user_id: null };
  const departmentKey = crypto.randomUUID();
  const [d1, d2] = await Promise.all([
    mutate('departments', admin, departmentBody, { key: departmentKey }),
    mutate('departments', admin, departmentBody, { key: departmentKey }),
  ]);
  assert.deepEqual([d1.status, d2.status].sort(), [200, 201]);
  const [departmentA, departmentB] = await Promise.all([d1.json(), d2.json()]);
  assert.equal(departmentA.targetId, departmentB.targetId);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM departments WHERE title = ?')
    .bind(departmentBody.name).first()).n, 1);
});

test('serializes concurrent department cycles and keeps the last admin at the database', async () => {
  const a = await json(await mutate('departments', admin, { name: '循環A' }));
  const b = await json(await mutate('departments', admin, {
    name: '循環B', parent_id: a.targetId,
  }));
  const aVersion = (await json(await call('departments/' + a.targetId, admin))).department.version;
  const bVersion = (await json(await call('departments/' + b.targetId, admin))).department.version;
  const [left, right] = await Promise.all([
    mutate('departments/' + a.targetId, admin, { version: aVersion, parent_id: b.targetId }, { method: 'PATCH' }),
    mutate('departments/' + b.targetId, admin, { version: bVersion, parent_id: a.targetId }, { method: 'PATCH' }),
  ]);
  assert.deepEqual([left.status, right.status].sort(), [200, 400]);
  const failed = left.status === 400 ? left : right;
  assert.equal((await failed.json()).code, 'DEPARTMENT_CYCLE');

  await assert.rejects(
    () => app.db.prepare("UPDATE users SET role = 'requester' WHERE id = 'admin'").run(),
    /LAST_ADMIN/,
  );
});

test('keeps one active admin when two administrators demote each other concurrently', async () => {
  const [a, b] = await Promise.all([
    json(await mutate('users', admin, {
      name: '管理者A', email: 'admin-a@example.test', role: 'admin', group_ids: [],
    })),
    json(await mutate('users', admin, {
      name: '管理者B', email: 'admin-b@example.test', role: 'admin', group_ids: [],
    })),
  ]);
  const cookieA = await login(a.targetId);
  const cookieB = await login(b.targetId);
  const adminDetail = await userDetail('admin');
  assert.equal((await mutate('users/admin', cookieA, {
    version: adminDetail.user.version, active: false,
  }, { method: 'PATCH' })).status, 200);

  const detailA = await json(await call('users/' + a.targetId, cookieA));
  const detailB = await json(await call('users/' + b.targetId, cookieA));
  const [left, right] = await Promise.all([
    mutate('users/' + a.targetId, cookieB, {
      version: detailA.user.version, role: 'requester',
    }, { method: 'PATCH' }),
    mutate('users/' + b.targetId, cookieA, {
      version: detailB.user.version, role: 'requester',
    }, { method: 'PATCH' }),
  ]);
  const statuses = [left.status, right.status].sort();
  assert.equal(statuses.filter((status) => status === 200).length, 1);
  assert.ok([401, 403, 409].includes(statuses.find((status) => status !== 200)));
  assert.equal((await app.db.prepare(`SELECT count(*) AS n FROM users WHERE role = 'admin' AND active = 1`)
    .first()).n, 1);
});
