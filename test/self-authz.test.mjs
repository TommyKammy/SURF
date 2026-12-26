import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { buildRaceWorker } from './authz-race-worker.mjs';

const company = {
  id: 'alpha',
  mode: 'locked',
  oidc: { provider: 'okta', issuer: 'https://idp.example.test', clientId: 'self-authz-test' },
};

async function withSite(t, run, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'surf-self-authz-'));
  let app;
  t.after(async () => {
    await app?.mf.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const production = options.environment !== 'development';
  app = await start({
    environment: production ? 'production' : 'development',
    persist: join(dir, 'data'),
    ...(production ? { company } : {}),
    ...(options.modules ? { modules: options.modules, modulesRoot: options.modulesRoot } : {}),
  });
  const origin = app.url.origin;
  const cookieName = production ? 'surf_session_alpha' : 'surf_session';

  async function first(sql, ...args) {
    return app.db.prepare(sql).bind(...args).first();
  }
  async function all(sql, ...args) {
    return (await app.db.prepare(sql).bind(...args).all()).results;
  }
  async function count(table, where = '', ...args) {
    const row = await first(`SELECT count(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ''}`, ...args);
    return Number(row?.n ?? 0);
  }
  function call(path, cookie, payload, { method, key, headers: extraHeaders = {} } = {}) {
    const headers = { ...extraHeaders };
    const verb = method ?? (payload === undefined ? 'GET' : 'POST');
    if (cookie) headers.cookie = cookie;
    if (verb !== 'GET') {
      headers.origin = origin;
      headers['idempotency-key'] = key ?? crypto.randomUUID();
      if (payload !== undefined) headers['content-type'] = 'application/json';
    }
    return fetch(origin + '/api/v1/' + path, {
      method: verb,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  }
  async function session(userId) {
    const token = crypto.randomUUID() + '.' + crypto.randomUUID();
    const hash = createHash('sha256').update(token).digest('hex');
    await app.db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at)
      VALUES (?,?,unixepoch()+28800)`).bind(hash, userId).run();
    return `${cookieName}=${token}`;
  }
  async function insertUser(id, { role = 'agent', name = `試験 ${id}`, department = 'IT', active = 1, manager = null } = {}) {
    await app.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,manager_id)
      VALUES (?,?,?,?,?,?,?,?)`)
      .bind(id, 'urn:surf:local', id, name, role, department, active, manager).run();
    return id;
  }
  async function adminAuthz() {
    return Number((await first("SELECT authz_version FROM users WHERE id='admin'")).authz_version);
  }
  async function userVersion(id) {
    return Number((await first('SELECT version FROM users WHERE id=?', id)).version);
  }
  async function expectSuccess(label, cookie, action, {
    status = 200, getPath = 'me', authzDelta,
  } = {}) {
    const beforeEvents = await count('access_events');
    const beforeAuthz = await adminAuthz();
    const response = await action();
    const text = await response.text();
    assert.equal(response.status, status, `${label}: ${text}`);
    const body = JSON.parse(text);
    const afterAuthz = await adminAuthz();
    if (authzDelta !== undefined) {
      assert.equal(afterAuthz - beforeAuthz, authzDelta, `${label}: authz_version delta`);
    }
    assert.equal(await count('access_events'), beforeEvents, `${label}: unexpected access_events`);
    const next = await call(getPath, cookie);
    const nextText = await next.text();
    assert.equal(next.status, 200, `${label} next GET: ${nextText}`);
    const nextBody = JSON.parse(nextText);
    if (getPath === 'me') {
      assert.equal(nextBody.user.authz_version, afterAuthz, `${label}: next GET authz_version`);
    }
    assert.equal(await count('access_events'), beforeEvents, `${label}: next GET access_events`);
    return { body, next: nextBody, beforeAuthz, afterAuthz };
  }

  await run({
    app, origin, call, first, all, count, session, insertUser, adminAuthz, userVersion, expectSuccess,
  });
}

async function insertBaseUsers(h) {
  await h.insertUser('admin', { role: 'admin', name: '高橋 蓮', department: 'IT' });
  await h.insertUser('admin2', { role: 'admin', name: '別 管理者', department: 'IT' });
  await h.insertUser('manager', { role: 'agent', name: '井上 彩', department: '総務' });
  await h.insertUser('service-owner', { role: 'agent', name: '森 健太', department: 'IT' });
  await h.insertUser('agent', { role: 'agent', name: '青木 直樹', department: 'IT' });
  await h.insertUser('requester', { role: 'requester', name: '佐藤 美咲', department: '総務' });
}

function catalogDefinition(itemId, owner, title) {
  return {
    itemId,
    title,
    summary: '自分自身の権限変更を保存する試験です。',
    category: 'other',
    fulfillmentGroupId: 'helpdesk',
    fields: [{ key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 600 }],
    workflow: {
      schema: 'surf.catalog.workflow',
      schemaVersion: 1,
      template: 'single',
      steps: [{ key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: owner }],
    },
  };
}

function catalogDraft(owner, title) {
  const { itemId: _itemId, ...definition } = catalogDefinition('unused', owner, title);
  return definition;
}

test('self-affecting catalog, user and group saves keep the same session and record no rejection', async (t) => {
  await withSite(t, async (h) => {
    await insertBaseUsers(h);
    const admin = await h.session('admin');

    const itemId = 'self-authz-catalog';
    const created = await h.call('catalog-designer', admin, catalogDefinition(itemId, 'service-owner', '初期版'), { method: 'POST' });
    assert.equal(created.status, 201, await created.clone().text());
    const baseline = await h.call(`catalog-designer/${itemId}/publish`, admin, { draftVersion: 1, expectedRevision: 0 });
    assert.equal(baseline.status, 200, await baseline.clone().text());
    assert.equal((await h.first('SELECT approver_id FROM catalog_owners WHERE item_id=?', itemId)).approver_id, 'service-owner');

    const saveCatalogDraft = async (owner, title, baseRevision) => {
      const response = await h.call(`catalog-designer/${itemId}/draft`, admin, {
        version: 0, baseRevision, ...catalogDraft(owner, title),
      }, { method: 'PUT' });
      assert.equal(response.status, 200, await response.clone().text());
    };

    await saveCatalogDraft('admin', '別の人から自分', 1);
    const otherToSelf = await h.expectSuccess('catalog other->self', admin, () =>
      h.call(`catalog-designer/${itemId}/publish`, admin, { draftVersion: 1, expectedRevision: 1 }),
    { getPath: `catalog-designer/${itemId}`, authzDelta: 1 });
    assert.equal(otherToSelf.body.revision, 2);
    assert.equal(otherToSelf.body.replay, false);
    assert.equal((await h.first('SELECT approver_id FROM catalog_owners WHERE item_id=?', itemId)).approver_id, 'admin');
    assert.equal(Number((await h.first('SELECT current_revision FROM catalog_items WHERE item_id=?', itemId)).current_revision), 2);

    await saveCatalogDraft('admin', '自分から自分で項目変更', 2);
    const selfToSelf = await h.expectSuccess('catalog self->self', admin, () =>
      h.call(`catalog-designer/${itemId}/publish`, admin, { draftVersion: 1, expectedRevision: 2 }),
    { getPath: `catalog-designer/${itemId}`, authzDelta: 1 });
    assert.equal(selfToSelf.body.revision, 3);
    assert.equal((await h.first('SELECT approver_id FROM catalog_owners WHERE item_id=?', itemId)).approver_id, 'admin');
    assert.equal((await h.first('SELECT title FROM catalog_revisions WHERE item_id=? AND revision=3', itemId)).title, '自分から自分で項目変更');

    await saveCatalogDraft('service-owner', '自分から別の人', 3);
    const selfToOther = await h.expectSuccess('catalog self->other', admin, () =>
      h.call(`catalog-designer/${itemId}/publish`, admin, { draftVersion: 1, expectedRevision: 3 }),
    { getPath: `catalog-designer/${itemId}`, authzDelta: 1 });
    assert.equal(selfToOther.body.revision, 4);
    assert.equal((await h.first('SELECT approver_id FROM catalog_owners WHERE item_id=?', itemId)).approver_id, 'service-owner');

    const restored = await h.expectSuccess('catalog restore publish own revision', admin, () =>
      h.call(`catalog-designer/${itemId}/restore`, admin, { revision: 3, mode: 'publish', expectedRevision: 4 }),
    { getPath: `catalog-designer/${itemId}`, authzDelta: 1 });
    assert.equal(restored.body.revision, 5);
    assert.equal(restored.body.restored_from, 3);
    assert.equal((await h.first('SELECT approver_id FROM catalog_owners WHERE item_id=?', itemId)).approver_id, 'admin');
    const restoredRevision = await h.first('SELECT restored_from FROM catalog_revisions WHERE item_id=? AND revision=5', itemId);
    assert.equal(restoredRevision.restored_from, 3);

    const setManager = await h.expectSuccess('user manager -> self', admin, () =>
      h.call('users/agent', admin, { version: 1, manager_id: 'admin' }, { method: 'PATCH' }),
    { getPath: 'users/agent', authzDelta: 1 });
    assert.equal(setManager.body.user.manager_id, 'admin');
    assert.equal((await h.first("SELECT approver_id FROM catalog_managers WHERE user_id='agent'")).approver_id, 'admin');
    assert.equal((await h.first("SELECT manager_id FROM users WHERE id='agent'")).manager_id, 'admin');

    const removeManager = await h.expectSuccess('user manager removed from self', admin, async () =>
      h.call('users/agent', admin, { version: await h.userVersion('agent'), manager_id: null }, { method: 'PATCH' }),
    { getPath: 'users/agent', authzDelta: 1 });
    assert.equal(removeManager.body.user.manager_id, null);
    assert.equal(await h.count('catalog_managers', "user_id='agent'"), 0);
    assert.equal((await h.first("SELECT manager_id FROM users WHERE id='agent'")).manager_id, null);

    const addOwnGroup = await h.expectSuccess('user own group add', admin, async () =>
      h.call('users/admin', admin, { version: await h.userVersion('admin'), group_ids: ['helpdesk'] }, { method: 'PATCH' }),
    { getPath: 'users/admin', authzDelta: 1 });
    assert.equal(addOwnGroup.body.user.groups.some((group) => group.id === 'helpdesk'), true);
    assert.equal(await h.count('memberships', "user_id='admin' AND group_id='helpdesk'"), 1);

    const removeOwnGroup = await h.expectSuccess('user own group remove', admin, async () =>
      h.call('users/admin', admin, { version: await h.userVersion('admin'), group_ids: [] }, { method: 'PATCH' }),
    { getPath: 'users/admin', authzDelta: 1 });
    assert.equal(removeOwnGroup.body.user.groups.length, 0);
    assert.equal(await h.count('memberships', "user_id='admin' AND group_id='helpdesk'"), 0);

    const changeDepartment = await h.expectSuccess('user own department', admin, async () =>
      h.call('users/admin', admin, { version: await h.userVersion('admin'), department: '総務' }, { method: 'PATCH' }),
    { getPath: 'me', authzDelta: 1 });
    assert.equal(changeDepartment.next.user.department, '総務');
    assert.equal((await h.first("SELECT department FROM users WHERE id='admin'")).department, '総務');

    await h.insertUser('leaver', { role: 'agent', name: '退職 予定', department: 'IT' });
    await h.insertUser('report', { role: 'requester', name: '直属 利用者', department: 'IT', manager: 'leaver' });
    await h.app.db.prepare("INSERT INTO catalog_managers(user_id,approver_id) VALUES ('report','leaver')").run();
    const deactivateWithSuccessor = await h.expectSuccess('user deactivate with self successor', admin, async () =>
      h.call('users/leaver', admin, { version: await h.userVersion('leaver'), active: false, successor_id: 'admin' }, { method: 'PATCH' }),
    { getPath: 'users/leaver', authzDelta: 1 });
    assert.equal(deactivateWithSuccessor.body.user.active, false);
    assert.equal(Number((await h.first("SELECT active FROM users WHERE id='leaver'")).active), 0);
    assert.equal((await h.first("SELECT manager_id FROM users WHERE id='report'")).manager_id, 'admin');
    assert.equal((await h.first("SELECT approver_id FROM catalog_managers WHERE user_id='report'")).approver_id, 'admin');

    const createdUser = await h.expectSuccess('user create with self manager', admin, () =>
      h.call('users', admin, {
        name: '新規 利用者',
        email: `self-authz-created-${crypto.randomUUID().slice(0, 8)}@example.test`,
        role: 'agent',
        department: 'IT',
        manager_id: 'admin',
        group_ids: [],
      }, { method: 'POST' }),
    { status: 201, getPath: 'me', authzDelta: 0 });
    const createdId = createdUser.body.targetId;
    assert.equal(createdUser.body.user.manager_id, 'admin');
    assert.equal((await h.first('SELECT manager_id FROM users WHERE id=?', createdId)).manager_id, 'admin');
    const createdRead = await h.call(`users/${createdId}`, admin);
    assert.equal(createdRead.status, 200, await createdRead.clone().text());

    const group = await h.first("SELECT version FROM support_groups WHERE id='helpdesk'");
    const groupAdd = await h.expectSuccess('group add self', admin, () =>
      h.call('groups/helpdesk', admin, { version: Number(group.version), member_ids: ['admin'] }, { method: 'PATCH' }),
    { getPath: 'groups/helpdesk', authzDelta: 1 });
    assert.equal(groupAdd.body.group.members.some((member) => member.id === 'admin'), true);
    assert.equal(await h.count('memberships', "user_id='admin' AND group_id='helpdesk'"), 1);

    const groupAfterAdd = await h.first("SELECT version FROM support_groups WHERE id='helpdesk'");
    const groupRemove = await h.expectSuccess('group remove self', admin, () =>
      h.call('groups/helpdesk', admin, { version: Number(groupAfterAdd.version), member_ids: [] }, { method: 'PATCH' }),
    { getPath: 'groups/helpdesk', authzDelta: 1 });
    assert.equal(groupRemove.body.group.members.length, 0);
    assert.equal(await h.count('memberships', "user_id='admin' AND group_id='helpdesk'"), 0);

    const groupName = `自分を含むグループ ${crypto.randomUUID().slice(0, 8)}`;
    const groupCreate = await h.expectSuccess('group create including self', admin, () =>
      h.call('groups', admin, { name: groupName, active: true, member_ids: ['admin'] }, { method: 'POST' }),
    { status: 201, getPath: 'me', authzDelta: 1 });
    const newGroupId = groupCreate.body.targetId;
    assert.equal(await h.count('memberships', "user_id='admin' AND group_id=?", newGroupId), 1);
    const groupRead = await h.call(`groups/${newGroupId}`, admin);
    assert.equal(groupRead.status, 200, await groupRead.clone().text());
  });
});

test('replaying self-approver publication and self-manager update succeeds without a second save', async (t) => {
  await withSite(t, async (h) => {
    await insertBaseUsers(h);
    const admin = await h.session('admin');
    const itemId = 'self-authz-replay';
    const createKey = crypto.randomUUID();
    const created = await h.call('catalog-designer', admin, catalogDefinition(itemId, 'admin', '再送の公開'), {
      method: 'POST', key: createKey,
    });
    assert.equal(created.status, 201, await created.clone().text());

    const publishKey = crypto.randomUUID();
    const publishBody = { draftVersion: 1, expectedRevision: 0 };
    const firstPublish = await h.expectSuccess('publish replay first', admin, () =>
      h.call(`catalog-designer/${itemId}/publish`, admin, publishBody, { method: 'POST', key: publishKey }),
    { getPath: `catalog-designer/${itemId}`, authzDelta: 1 });
    assert.equal(firstPublish.body.replay, false);
    assert.equal(await h.count('catalog_revisions', 'item_id=?', itemId), 1);
    assert.equal(await h.count('operations', 'operation_id=?', publishKey), 1);
    const authzAfterPublish = await h.adminAuthz();

    const replayPublish = await h.expectSuccess('publish replay second', admin, () =>
      h.call(`catalog-designer/${itemId}/publish`, admin, publishBody, { method: 'POST', key: publishKey }),
    { getPath: `catalog-designer/${itemId}`, authzDelta: 0 });
    assert.equal(replayPublish.body.replay, true);
    assert.equal(await h.count('catalog_revisions', 'item_id=?', itemId), 1);
    assert.equal(await h.adminAuthz(), authzAfterPublish);
    assert.equal(await h.count('operations', 'operation_id=?', publishKey), 1);

    await h.insertUser('replay-target', { role: 'agent', name: '再送 対象', department: 'IT' });
    const updateKey = crypto.randomUUID();
    const updateBody = { version: 1, manager_id: 'admin' };
    const firstUpdate = await h.expectSuccess('manager replay first', admin, () =>
      h.call('users/replay-target', admin, updateBody, { method: 'PATCH', key: updateKey }),
    { getPath: 'users/replay-target', authzDelta: 1 });
    assert.equal(firstUpdate.body.replay, false);
    const targetVersion = await h.userVersion('replay-target');
    assert.equal(targetVersion, 2);
    assert.equal(await h.count('catalog_managers', "user_id='replay-target'"), 1);
    assert.equal(await h.count('operations', 'operation_id=?', updateKey), 1);
    const authzAfterUpdate = await h.adminAuthz();

    const replayUpdate = await h.expectSuccess('manager replay second', admin, () =>
      h.call('users/replay-target', admin, updateBody, { method: 'PATCH', key: updateKey }),
    { getPath: 'users/replay-target', authzDelta: 0 });
    assert.equal(replayUpdate.body.replay, true);
    assert.equal(await h.userVersion('replay-target'), targetVersion);
    assert.equal(await h.count('catalog_managers', "user_id='replay-target'"), 1);
    assert.equal(await h.count('operations', 'operation_id=?', updateKey), 1);
    assert.equal(await h.adminAuthz(), authzAfterUpdate);
  });
});

test('self role change and self deactivation still return 401 after saving', async (t) => {
  await withSite(t, async (h) => {
    await insertBaseUsers(h);
    let admin = await h.session('admin');
    const admin2 = await h.session('admin2');

    const beforeRoleOps = await h.count('operations', "action='user.update' AND target_id='admin'");
    const roleResponse = await h.call('users/admin', admin, {
      version: await h.userVersion('admin'), role: 'agent',
    }, { method: 'PATCH' });
    const roleText = await roleResponse.text();
    assert.equal(roleResponse.status, 401, roleText);
    const roleBody = JSON.parse(roleText);
    assert.equal(roleBody.code, 'AUTH_REQUIRED');
    assert.equal((await h.first("SELECT role FROM users WHERE id='admin'")).role, 'agent');
    assert.equal(await h.count('operations', "action='user.update' AND target_id='admin'"), beforeRoleOps + 1);
    const rejectedRole = await h.first('SELECT actor_id,reason_code FROM access_events WHERE correlation_id=?', roleBody.correlationId);
    assert.ok(rejectedRole);
    assert.equal(rejectedRole.actor_id, 'admin');
    assert.equal(rejectedRole.reason_code, 'AUTH_REQUIRED');

    const restoreResponse = await h.call('users/admin', admin2, {
      version: await h.userVersion('admin'), role: 'admin',
    }, { method: 'PATCH' });
    assert.equal(restoreResponse.status, 200, await restoreResponse.clone().text());
    assert.equal((await h.first("SELECT role,active FROM users WHERE id='admin'")).role, 'admin');

    admin = await h.session('admin');
    const beforeActiveOps = await h.count('operations', "action='user.update' AND target_id='admin'");
    const deactivateResponse = await h.call('users/admin', admin, {
      version: await h.userVersion('admin'), active: false,
    }, { method: 'PATCH' });
    const deactivateText = await deactivateResponse.text();
    assert.equal(deactivateResponse.status, 401, deactivateText);
    const deactivateBody = JSON.parse(deactivateText);
    assert.equal(deactivateBody.code, 'AUTH_REQUIRED');
    const savedAdmin = await h.first("SELECT role,active FROM users WHERE id='admin'");
    assert.equal(savedAdmin.role, 'admin');
    assert.equal(Number(savedAdmin.active), 0);
    assert.equal(await h.count('operations', "action='user.update' AND target_id='admin'"), beforeActiveOps + 1);
    const rejectedDeactivate = await h.first('SELECT actor_id,reason_code FROM access_events WHERE correlation_id=?', deactivateBody.correlationId);
    assert.ok(rejectedDeactivate);
    assert.equal(rejectedDeactivate.actor_id, 'admin');
    assert.equal(rejectedDeactivate.reason_code, 'AUTH_REQUIRED');
  });
});

// A company site drops the session itself on a role change. Without a company
// the session survives, so commit() must not carry the new version forward.
test('without a company a self role change is still rejected although the session survives', async (t) => {
  await withSite(t, async (h) => {
    await h.insertUser('admin2', { role: 'admin', name: '別 管理者' });
    const admin = await h.session('admin');
    const response = await h.call('users/admin', admin, {
      version: await h.userVersion('admin'), role: 'agent',
    }, { method: 'PATCH' });
    assert.equal(response.status, 401, await response.clone().text());
    assert.equal((await response.json()).code, 'AUTH_REQUIRED');
    assert.equal((await h.first("SELECT role FROM users WHERE id='admin'")).role, 'agent');
    const next = await h.call('me', admin);
    assert.equal(next.status, 200, await next.clone().text());
    assert.equal((await next.json()).user.role, 'agent');
  }, { environment: 'development' });
});

test('a different authz_version change after the save batch is still rejected as 401', async (t) => {
  const worker = await buildRaceWorker(t);
  await withSite(t, async (h) => {
    await insertBaseUsers(h);
    await h.insertUser('target-a', { role: 'agent', name: '通常 保存', department: 'IT' });
    await h.insertUser('target-b', { role: 'agent', name: '競合 保存', department: 'IT' });
    const admin = await h.session('admin');

    const control = await h.expectSuccess('wrapped without extra update', admin, () =>
      h.call('users/target-a', admin, { version: 1, manager_id: 'admin' }, { method: 'PATCH' }),
    { getPath: 'users/target-a', authzDelta: 1 });
    assert.equal(control.body.user.manager_id, 'admin');
    assert.equal((await h.first("SELECT approver_id FROM catalog_managers WHERE user_id='target-a'")).approver_id, 'admin');

    const beforeAuthz = await h.adminAuthz();
    const beforeOps = await h.count('operations', "action='user.update' AND target_id='target-b'");
    const response = await h.call('users/target-b', admin, {
      version: 1, manager_id: 'admin',
    }, { method: 'PATCH', headers: { 'x-surf-test-after-save': 'admin' } });
    const text = await response.text();
    assert.equal(response.status, 401, text);
    const body = JSON.parse(text);
    assert.equal(body.code, 'AUTH_REQUIRED');
    assert.equal((await h.first("SELECT manager_id FROM users WHERE id='target-b'")).manager_id, 'admin');
    assert.equal((await h.first("SELECT approver_id FROM catalog_managers WHERE user_id='target-b'")).approver_id, 'admin');
    assert.equal(await h.count('operations', "action='user.update' AND target_id='target-b'"), beforeOps + 1);
    assert.equal(await h.adminAuthz() - beforeAuthz, 2);
    const rejected = await h.first('SELECT actor_id,reason_code FROM access_events WHERE correlation_id=?', body.correlationId);
    assert.ok(rejected);
    assert.equal(rejected.actor_id, 'admin');
    assert.equal(rejected.reason_code, 'AUTH_REQUIRED');
  }, { modules: worker.modules, modulesRoot: worker.modulesRoot });
});
