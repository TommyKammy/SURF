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
  oidc: { provider: 'okta', issuer: 'https://idp.example.test', clientId: 'unset-approver-test' },
};

const messages = {
  ownerMissing: 'このサービスの承認者が設定されていません。',
  ownerUnavailable: 'このサービスの承認者は、いま承認できない状態です。',
  managerMissing: 'あなたの上長が登録されていません。',
  managerUnavailable: 'あなたの上長は、いま承認できない状態です。',
  self: 'あなた自身が承認者になるため、申請できません。',
  same: '上長とサービスの承認者が同じ人のため、申請できません。',
  changed: '申請した時から承認者が変わったため、このまま再申請できません。取り消してから、新しく申請してください。',
  contact: '管理者に連絡してください。',
};

const fields = [
  { key: 'note', label: '内容', type: 'text', required: true, max: 120 },
  { key: 'reason', label: '申請理由', type: 'textarea', required: true, max: 600, approvalOnly: true },
];
const answers = { note: '未設定承認者の確認', reason: '承認者設定の確認' };

async function withSite(kind, t, run, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), `surf-unset-approver-${kind}-`));
  let app;
  t.after(async () => {
    await app?.mf.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  app = await start(kind === 'production'
    ? { environment: 'production', persist: join(dir, 'data'), company,
      ...(options.modules ? { modules: options.modules, modulesRoot: options.modulesRoot } : {}) }
    : { environment: 'development', persist: join(dir, 'data'),
      ...(options.modules ? { modules: options.modules, modulesRoot: options.modulesRoot } : {}) });
  const origin = app.url.origin;
  const cookieName = kind === 'production' ? 'surf_session_alpha' : 'surf_session';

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

  if (kind === 'production') {
    const users = [
      ['manager', 'agent', '井上 彩', '総務', null],
      ['service-owner', 'agent', '森 健太', 'IT', null],
      ['admin', 'admin', '高橋 蓮', 'IT', 'manager'],
      ['requester', 'requester', '佐藤 美咲', '総務', 'manager'],
      ['agent', 'agent', '青木 直樹', 'IT', 'manager'],
      ['platform-agent', 'agent', '杉山 遥', 'IT', 'manager'],
    ];
    for (const [id, role, name, department, manager] of users) {
      await app.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,manager_id)
        VALUES (?,?,?,?,?,?,1,?)`)
        .bind(id, 'urn:surf:local', id, name, role, department, manager).run();
    }
    await app.db.batch([
      app.db.prepare("INSERT INTO memberships(user_id,group_id) VALUES ('agent','helpdesk')"),
      app.db.prepare("INSERT INTO memberships(user_id,group_id) VALUES ('platform-agent','platform')"),
      ...['requester', 'agent', 'platform-agent', 'admin'].map((id) =>
        app.db.prepare("INSERT INTO catalog_managers(user_id,approver_id) VALUES (?, 'manager')").bind(id)),
    ]);
  }

  // Deactivating a user ends their sessions, so every call gets a fresh one.
  async function session(userId) {
    const token = crypto.randomUUID() + '.' + crypto.randomUUID();
    const hash = createHash('sha256').update(token).digest('hex');
    await app.db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at)
      VALUES (?,?,unixepoch()+28800)`).bind(hash, userId).run();
    return `${cookieName}=${token}`;
  }

  async function resetBase() {
    await app.db.batch([
      app.db.prepare("UPDATE users SET role='requester',active=1,manager_id='manager' WHERE id='requester'"),
      app.db.prepare("UPDATE users SET role='agent',active=1,manager_id=NULL WHERE id='manager'"),
      app.db.prepare("UPDATE users SET role='agent',active=1,manager_id=NULL WHERE id='service-owner'"),
      app.db.prepare("UPDATE users SET role='agent',active=1,manager_id='manager' WHERE id='agent'"),
      app.db.prepare("UPDATE users SET role='agent',active=1,manager_id='manager' WHERE id='platform-agent'"),
      app.db.prepare("UPDATE users SET role='admin',active=1,manager_id='manager' WHERE id='admin'"),
    ]);
  }

  async function ensureUser(id, { role = 'agent', active = 1, manager = null } = {}) {
    await app.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,manager_id)
      VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET role=excluded.role,active=excluded.active,manager_id=excluded.manager_id`)
      .bind(id, 'urn:surf:test', id, `試験 ${id}`, role, 'IT', active, manager).run();
    return id;
  }

  async function createLegacyItem(itemId, { owner, revision = 1 } = {}) {
    await app.db.batch([
      app.db.prepare(`INSERT INTO catalog_revisions
        (item_id,revision,title,summary,fields_json,ticket_category,fulfillment_group_id,workflow_revision)
        VALUES (?,1,?,?,?,'other','helpdesk',1)`)
        .bind(itemId, `試験 ${itemId}`, '未設定承認者の試験です。', JSON.stringify(fields)),
      app.db.prepare('INSERT INTO catalog_items(item_id,current_revision) VALUES (?,1)').bind(itemId),
    ]);
    if (revision > 1) await publishRevision(itemId, revision);
    if (owner) await setOwner(itemId, owner);
  }

  async function publishRevision(itemId, revision) {
    await app.db.batch([
      app.db.prepare(`INSERT INTO catalog_revisions
        (item_id,revision,title,summary,fields_json,ticket_category,fulfillment_group_id,workflow_revision)
        SELECT item_id,?,title,summary,fields_json,ticket_category,fulfillment_group_id,workflow_revision
        FROM catalog_revisions WHERE item_id=? AND revision=?`).bind(revision, itemId, revision - 1),
      app.db.prepare('UPDATE catalog_items SET current_revision=? WHERE item_id=?').bind(revision, itemId),
    ]);
  }

  async function setOwner(itemId, approverId) {
    await app.db.prepare(`INSERT INTO catalog_owners(item_id,approver_id) VALUES (?,?)
      ON CONFLICT(item_id) DO UPDATE SET approver_id=excluded.approver_id`).bind(itemId, approverId).run();
  }

  async function removeOwner(itemId) {
    await app.db.prepare('DELETE FROM catalog_owners WHERE item_id=?').bind(itemId).run();
  }

  async function writesSnapshot() {
    const tables = ['catalog_requests', 'catalog_submissions', 'operations'];
    const result = {};
    for (const table of tables) result[table] = await all(`SELECT * FROM ${table} ORDER BY rowid`);
    return result;
  }

  async function rejectedUnchanged(operation, expectedMessage, expectedCode = 'ROUTE_UNAVAILABLE') {
    const before = await writesSnapshot();
    const response = await operation();
    const text = await response.text();
    const body = JSON.parse(text);
    assert.equal(response.status, 409, text);
    assert.equal(body.code, expectedCode, text);
    if (expectedMessage !== undefined) assert.equal(body.message, expectedMessage, text);
    assert.deepEqual(await writesSnapshot(), before);
    return body;
  }

  async function returnedRequest(itemId, { owner = 'service-owner', manager = 'manager' } = {}) {
    await createLegacyItem(itemId, { owner });
    if (manager !== 'manager') {
      await app.db.prepare("UPDATE users SET manager_id=? WHERE id='requester'").bind(manager).run();
    }
    const created = await call('requests', await session('requester'), {
      itemId, revision: 1, answers,
    });
    const createdText = await created.text();
    assert.equal(created.status, 201, createdText);
    const id = JSON.parse(createdText).targetId;
    const approved = await call(`requests/${id}/decision`, await session('manager'), {
      version: 1, decision: 'approve', reason: '',
    });
    assert.equal(approved.status, 200, await approved.clone().text());
    const returned = await call(`requests/${id}/decision`, await session(owner), {
      version: 2, decision: 'return', reason: '修正してください',
    });
    assert.equal(returned.status, 200, await returned.clone().text());
    return { id, version: 3 };
  }

  function post(path, cookie, payload, key) {
    return call(path, cookie, payload, { method: 'POST', key });
  }
  function workflows(cookie, payload, key) {
    return call('workflows', cookie, payload, { method: 'POST', key });
  }
  async function resubmit(cookie, id, version = 3, key) {
    return post(`requests/${id}/resubmit`, cookie, { version, answers }, key);
  }
  async function createRequest(cookie, itemId, revision = 1, key) {
    return post('requests', cookie, { itemId, revision, answers }, key);
  }

  await resetBase();
  await run({
    app, origin, kind, call, first, all, count, session, resetBase, ensureUser,
    createLegacyItem, publishRevision, setOwner, removeOwner, writesSnapshot, rejectedUnchanged,
    returnedRequest, post, workflows, resubmit, createRequest,
  });
}

for (const kind of ['development', 'production']) {
  test(`${kind}: create explains each approval problem, combines them, and keeps conflicts for stale revisions`, async (t) => {
    await withSite(kind, t, async (h) => {
      await h.createLegacyItem('create-missing');
      await h.rejectedUnchanged(
        async () => h.createRequest(await h.session('requester'), 'create-missing'),
        `${messages.ownerMissing}\n${messages.contact}`,
      );

      await h.ensureUser('invalid-owner', { role: 'agent', active: 0 });
      await h.createLegacyItem('create-owner-invalid', { owner: 'invalid-owner' });
      await h.rejectedUnchanged(
        async () => h.createRequest(await h.session('requester'), 'create-owner-invalid'),
        `${messages.ownerUnavailable}\n${messages.contact}`,
      );
      await h.ensureUser('invalid-owner', { role: 'requester', active: 1 });
      await h.rejectedUnchanged(
        async () => h.createRequest(await h.session('requester'), 'create-owner-invalid'),
        `${messages.ownerUnavailable}\n${messages.contact}`,
      );

      await h.createLegacyItem('create-manager-missing', { owner: 'service-owner' });
      await h.app.db.prepare("UPDATE users SET manager_id=NULL WHERE id='requester'").run();
      await h.rejectedUnchanged(
        async () => h.createRequest(await h.session('requester'), 'create-manager-missing'),
        `${messages.managerMissing}\n${messages.contact}`,
      );
      await h.app.db.prepare("UPDATE users SET manager_id='manager' WHERE id='requester'").run();

      await h.createLegacyItem('create-manager-invalid', { owner: 'service-owner' });
      await h.ensureUser('bad-manager', { role: 'agent', active: 0 });
      await h.app.db.prepare("UPDATE users SET manager_id='bad-manager' WHERE id='requester'").run();
      await h.rejectedUnchanged(
        async () => h.createRequest(await h.session('requester'), 'create-manager-invalid'),
        `${messages.managerUnavailable}\n${messages.contact}`,
      );
      await h.app.db.prepare("UPDATE users SET manager_id='manager' WHERE id='requester'").run();

      await h.ensureUser('self-owner', { role: 'agent', active: 1, manager: 'manager' });
      await h.createLegacyItem('create-self-owner', { owner: 'self-owner' });
      await h.rejectedUnchanged(
        async () => h.createRequest(await h.session('self-owner'), 'create-self-owner'),
        `${messages.self}\n${messages.contact}`,
      );

      await h.ensureUser('self-manager', { role: 'agent', active: 1, manager: 'self-manager' });
      await h.createLegacyItem('create-self-manager', { owner: 'service-owner' });
      await h.rejectedUnchanged(
        async () => h.createRequest(await h.session('self-manager'), 'create-self-manager'),
        `${messages.self}\n${messages.contact}`,
      );

      await h.createLegacyItem('create-same', { owner: 'manager' });
      await h.rejectedUnchanged(
        async () => h.createRequest(await h.session('requester'), 'create-same'),
        `${messages.same}\n${messages.contact}`,
      );

      await h.createLegacyItem('create-multiple');
      await h.app.db.prepare("UPDATE users SET manager_id=NULL WHERE id='requester'").run();
      await h.rejectedUnchanged(
        async () => h.createRequest(await h.session('requester'), 'create-multiple'),
        `${messages.ownerMissing}\n${messages.managerMissing}\n${messages.contact}`,
      );
      await h.app.db.prepare("UPDATE users SET manager_id='manager' WHERE id='requester'").run();

      await h.createLegacyItem('create-stale-revision', { revision: 2 });
      await h.rejectedUnchanged(
        async () => h.createRequest(await h.session('requester'), 'create-stale-revision', 1),
        undefined,
        'CONFLICT',
      );
    });
  });

  test(`${kind}: replaying a successful create stays 200 after the approver is removed`, async (t) => {
    await withSite(kind, t, async (h) => {
      await h.createLegacyItem('replay-create', { owner: 'service-owner' });
      const key = crypto.randomUUID();
      const first = await h.createRequest(await h.session('requester'), 'replay-create', 1, key);
      const firstText = await first.text();
      assert.equal(first.status, 201, firstText);
      const { targetId } = JSON.parse(firstText);
      assert.equal(await h.count('catalog_requests'), 1);
      await h.removeOwner('replay-create');
      const replay = await h.createRequest(await h.session('requester'), 'replay-create', 1, key);
      const replayText = await replay.text();
      assert.equal(replay.status, 200, replayText);
      assert.equal(JSON.parse(replayText).targetId, targetId);
      assert.equal(JSON.parse(replayText).replay, true);
      assert.equal(await h.count('catalog_requests'), 1);
    });
  });

  test(`${kind}: resubmit explains approver changes, invalid approvers, company manager changes and stale versions`, async (t) => {
    await withSite(kind, t, async (h) => {
      const ownerInvalid = await h.returnedRequest('resubmit-owner-invalid');
      await h.app.db.prepare("UPDATE users SET active=0 WHERE id='service-owner'").run();
      await h.rejectedUnchanged(
        async () => h.resubmit(await h.session('requester'), ownerInvalid.id, ownerInvalid.version),
        `${messages.ownerUnavailable}\n${messages.contact}`,
      );
      await h.app.db.prepare("UPDATE users SET active=1 WHERE id='service-owner'").run();

      const managerInvalid = await h.returnedRequest('resubmit-manager-invalid');
      await h.app.db.prepare("UPDATE users SET active=0 WHERE id='manager'").run();
      await h.rejectedUnchanged(
        async () => h.resubmit(await h.session('requester'), managerInvalid.id, managerInvalid.version),
        `${messages.managerUnavailable}\n${messages.contact}`,
      );
      await h.app.db.prepare("UPDATE users SET active=1 WHERE id='manager'").run();

      const ownerChanged = await h.returnedRequest('resubmit-owner-changed');
      await h.setOwner('resubmit-owner-changed', 'agent');
      await h.rejectedUnchanged(
        async () => h.resubmit(await h.session('requester'), ownerChanged.id, ownerChanged.version),
        messages.changed,
      );

      const managerChanged = await h.returnedRequest('resubmit-manager-changed');
      await h.app.db.prepare("UPDATE users SET manager_id='agent' WHERE id='requester'").run();
      if (kind === 'production') {
        await h.rejectedUnchanged(
          async () => h.resubmit(await h.session('requester'), managerChanged.id, managerChanged.version),
          messages.changed,
        );
      } else {
        const allowed = await h.resubmit(await h.session('requester'), managerChanged.id, managerChanged.version);
        assert.equal(allowed.status, 200, await allowed.clone().text());
        const row = await h.first('SELECT state,version,content_version FROM catalog_requests WHERE id=?', managerChanged.id);
        assert.deepEqual({ ...row }, { state: 'manager', version: 4, content_version: 2 });
      }
      await h.app.db.prepare("UPDATE users SET manager_id='manager' WHERE id='requester'").run();

      // Without a company the gate ignores a moved manager, so it is not a cause.
      const managerMoved = await h.returnedRequest('resubmit-manager-moved');
      await h.app.db.batch([
        h.app.db.prepare("UPDATE users SET manager_id='agent' WHERE id='requester'"),
        h.app.db.prepare("UPDATE users SET active=0 WHERE id='service-owner'"),
      ]);
      await h.rejectedUnchanged(
        async () => h.resubmit(await h.session('requester'), managerMoved.id, managerMoved.version),
        [messages.ownerUnavailable, ...(kind === 'production' ? [messages.changed] : []), messages.contact].join('\n'),
      );
      await h.resetBase();

      const stale = await h.returnedRequest('resubmit-stale');
      await h.app.db.prepare("UPDATE users SET active=0 WHERE id='service-owner'").run();
      await h.rejectedUnchanged(
        async () => h.resubmit(await h.session('requester'), stale.id, 2),
        undefined,
        'CONFLICT',
      );
      await h.app.db.prepare("UPDATE users SET active=1 WHERE id='service-owner'").run();

      const changedAndInvalid = await h.returnedRequest('resubmit-both');
      await h.setOwner('resubmit-both', 'agent');
      await h.app.db.prepare("UPDATE users SET active=0 WHERE id='agent'").run();
      await h.rejectedUnchanged(
        async () => h.resubmit(await h.session('requester'), changedAndInvalid.id, changedAndInvalid.version),
        `${messages.ownerUnavailable}\n${messages.changed}\n${messages.contact}`,
      );
      await h.app.db.prepare("UPDATE users SET active=1 WHERE id='agent'").run();
    });
  });

  test(`${kind}: setting the first owner allows a request to be approved into a work ticket`, async (t) => {
    await withSite(kind, t, async (h) => {
      await h.createLegacyItem('first-owner');
      const admin = await h.session('admin');
      const configured = await h.workflows(admin, {
        item: 'first-owner', version: 1, owner: 'service-owner', group: 'helpdesk',
      });
      assert.equal(configured.status, 200, await configured.clone().text());
      assert.equal((await h.first("SELECT approver_id FROM catalog_owners WHERE item_id='first-owner'")).approver_id,
        'service-owner');
      assert.equal((await h.first("SELECT current_revision FROM catalog_items WHERE item_id='first-owner'")).current_revision, 2);

      const created = await h.createRequest(await h.session('requester'), 'first-owner', 2);
      const createdText = await created.text();
      assert.equal(created.status, 201, createdText);
      const id = JSON.parse(createdText).targetId;
      const managerApprove = await h.post(`requests/${id}/decision`, await h.session('manager'), {
        version: 1, decision: 'approve', reason: '',
      });
      assert.equal(managerApprove.status, 200, await managerApprove.clone().text());
      const ownerApprove = await h.post(`requests/${id}/decision`, await h.session('service-owner'), {
        version: 2, decision: 'approve', reason: '',
      });
      assert.equal(ownerApprove.status, 200, await ownerApprove.clone().text());
      const ticket = await h.first(`SELECT t.id,t.kind,t.group_id,t.title FROM catalog_requests r
        JOIN tickets t ON t.id = r.ticket_id WHERE r.id = ?`, id);
      assert.ok(ticket?.id);
      assert.equal(ticket.kind, 'request');
      assert.equal(ticket.group_id, 'helpdesk');
    });
  });

  test(`${kind}: simple settings reject pending legacy requests without an owner row, stale versions and ineligible owners`, async (t) => {
    await withSite(kind, t, async (h) => {
      const admin = await h.session('admin');

      await h.createLegacyItem('pending-block');
      const firstSet = await h.workflows(admin, {
        item: 'pending-block', version: 1, owner: 'service-owner', group: 'helpdesk',
      });
      assert.equal(firstSet.status, 200, await firstSet.clone().text());
      const created = await h.createRequest(await h.session('requester'), 'pending-block', 2);
      const createdText = await created.text();
      assert.equal(created.status, 201, createdText);
      await h.removeOwner('pending-block');
      const blocked = await h.workflows(admin, {
        item: 'pending-block', version: 2, owner: 'agent', group: 'helpdesk',
      });
      assert.equal(blocked.status, 409, await blocked.clone().text());
      assert.equal(await h.count('catalog_revisions', 'item_id=?', 'pending-block'), 2);
      assert.equal(await h.count('catalog_owners', 'item_id=?', 'pending-block'), 0);
      assert.equal((await h.first("SELECT current_revision FROM catalog_items WHERE item_id='pending-block'")).current_revision, 2);

      await h.createLegacyItem('stale-configure');
      assert.equal((await h.workflows(admin, {
        item: 'stale-configure', version: 1, owner: 'service-owner', group: 'helpdesk',
      })).status, 200);
      const stale = await h.workflows(admin, {
        item: 'stale-configure', version: 1, owner: 'agent', group: 'platform',
      });
      assert.equal(stale.status, 409, await stale.clone().text());
      assert.equal(await h.count('catalog_revisions', 'item_id=?', 'stale-configure'), 2);
      assert.equal((await h.first("SELECT approver_id FROM catalog_owners WHERE item_id='stale-configure'")).approver_id,
        'service-owner');

      await h.createLegacyItem('bad-configure-owner');
      for (const owner of ['requester', 'manager']) {
        const rejected = await h.workflows(admin, {
          item: 'bad-configure-owner', version: 1, owner, group: 'helpdesk',
        });
        assert.equal(rejected.status, 409, await rejected.clone().text());
        assert.equal(await h.count('catalog_owners', 'item_id=?', 'bad-configure-owner'), 0);
        assert.equal(await h.count('catalog_revisions', 'item_id=?', 'bad-configure-owner'), 1);
      }
    });
  });

  test(`${kind}: setting myself as owner bumps authz_version once and keeps the session working; switching and replay too`, async (t) => {
    await withSite(kind, t, async (h) => {
      await h.createLegacyItem('self-admin-owner');
      const admin = await h.session('admin');
      const before = Number((await h.first("SELECT authz_version FROM users WHERE id='admin'")).authz_version);
      const firstKey = crypto.randomUUID();
      const setSelf = await h.workflows(admin, {
        item: 'self-admin-owner', version: 1, owner: 'admin', group: 'helpdesk',
      }, firstKey);
      const setSelfText = await setSelf.text();
      assert.equal(setSelf.status, 200, setSelfText);
      assert.equal(JSON.parse(setSelfText).replay, false);
      assert.equal(Number((await h.first("SELECT authz_version FROM users WHERE id='admin'")).authz_version), before + 1);

      const listed = await h.call('workflows', admin);
      assert.equal(listed.status, 200, await listed.clone().text());
      assert.equal((await listed.json()).items.find((item) => item.item_id === 'self-admin-owner').approver_id, 'admin');

      const replaySelf = await h.workflows(admin, {
        item: 'self-admin-owner', version: 1, owner: 'admin', group: 'helpdesk',
      }, firstKey);
      const replaySelfText = await replaySelf.text();
      assert.equal(replaySelf.status, 200, replaySelfText);
      assert.equal(JSON.parse(replaySelfText).replay, true);
      assert.equal(Number((await h.first("SELECT authz_version FROM users WHERE id='admin'")).authz_version), before + 1);

      const secondKey = crypto.randomUUID();
      const switched = await h.workflows(admin, {
        item: 'self-admin-owner', version: 2, owner: 'service-owner', group: 'helpdesk',
      }, secondKey);
      assert.equal(switched.status, 200, await switched.clone().text());
      assert.equal(Number((await h.first("SELECT authz_version FROM users WHERE id='admin'")).authz_version), before + 2);
      assert.equal((await h.first("SELECT approver_id FROM catalog_owners WHERE item_id='self-admin-owner'")).approver_id,
        'service-owner');

      const replaySwitch = await h.workflows(admin, {
        item: 'self-admin-owner', version: 2, owner: 'service-owner', group: 'helpdesk',
      }, secondKey);
      const replaySwitchText = await replaySwitch.text();
      assert.equal(replaySwitch.status, 200, replaySwitchText);
      assert.equal(JSON.parse(replaySwitchText).replay, true);
      assert.equal(Number((await h.first("SELECT authz_version FROM users WHERE id='admin'")).authz_version), before + 2);
      // The owner has moved on since: an old receipt must not predict a bump.
      const lateReplay = await h.workflows(admin, {
        item: 'self-admin-owner', version: 1, owner: 'admin', group: 'helpdesk',
      }, firstKey);
      assert.equal(lateReplay.status, 200, await lateReplay.clone().text());
      assert.equal((await lateReplay.json()).replay, true);
      assert.equal((await h.call('workflows', admin)).status, 200);
    });
  });

  test(`${kind}: a different authz_version change after the simple settings save is still rejected as 401`, async (t) => {
    const worker = await buildRaceWorker(t);
    await withSite(kind, t, async (h) => {
      const admin = await h.session('admin');
      await h.createLegacyItem('race-version-control');
      const beforeControl = Number((await h.first("SELECT authz_version FROM users WHERE id='admin'")).authz_version);
      const control = await h.call('workflows', admin, {
        item: 'race-version-control', version: 1, owner: 'admin', group: 'helpdesk',
      }, { method: 'POST', key: crypto.randomUUID() });
      const controlText = await control.text();
      assert.equal(control.status, 200, controlText);
      assert.equal((await h.first("SELECT approver_id FROM catalog_owners WHERE item_id='race-version-control'")).approver_id, 'admin');
      assert.equal(Number((await h.first("SELECT authz_version FROM users WHERE id='admin'")).authz_version), beforeControl + 1);
      assert.equal((await h.call('workflows', admin)).status, 200);

      await h.createLegacyItem('race-version-insert');
      const beforeInsert = Number((await h.first("SELECT authz_version FROM users WHERE id='admin'")).authz_version);
      const inserted = await h.call('workflows', admin, {
        item: 'race-version-insert', version: 1, owner: 'admin', group: 'helpdesk',
      }, { method: 'POST', key: crypto.randomUUID(), headers: { 'x-surf-test-after-save': 'admin' } });
      const insertedText = await inserted.text();
      assert.equal(inserted.status, 401, insertedText);
      const insertedBody = JSON.parse(insertedText);
      assert.equal(insertedBody.code, 'AUTH_REQUIRED');
      assert.equal((await h.first("SELECT approver_id FROM catalog_owners WHERE item_id='race-version-insert'")).approver_id, 'admin');
      assert.equal(Number((await h.first("SELECT authz_version FROM users WHERE id='admin'")).authz_version), beforeInsert + 2);
      const rejectedInsert = await h.first(
        'SELECT actor_id,reason_code FROM access_events WHERE correlation_id=?', insertedBody.correlationId);
      assert.ok(rejectedInsert);
      assert.equal(rejectedInsert.actor_id, 'admin');
      assert.equal(rejectedInsert.reason_code, 'AUTH_REQUIRED');

      await h.createLegacyItem('race-version-update', { owner: 'service-owner' });
      const beforeUpdate = Number((await h.first("SELECT authz_version FROM users WHERE id='admin'")).authz_version);
      const updated = await h.call('workflows', admin, {
        item: 'race-version-update', version: 1, owner: 'admin', group: 'helpdesk',
      }, { method: 'POST', key: crypto.randomUUID(), headers: { 'x-surf-test-after-save': 'admin' } });
      const updatedText = await updated.text();
      assert.equal(updated.status, 401, updatedText);
      const updatedBody = JSON.parse(updatedText);
      assert.equal(updatedBody.code, 'AUTH_REQUIRED');
      assert.equal((await h.first("SELECT approver_id FROM catalog_owners WHERE item_id='race-version-update'")).approver_id, 'admin');
      assert.equal(Number((await h.first("SELECT authz_version FROM users WHERE id='admin'")).authz_version), beforeUpdate + 2);
      const rejectedUpdate = await h.first(
        'SELECT actor_id,reason_code FROM access_events WHERE correlation_id=?', updatedBody.correlationId);
      assert.ok(rejectedUpdate);
      assert.equal(rejectedUpdate.actor_id, 'admin');
      assert.equal(rejectedUpdate.reason_code, 'AUTH_REQUIRED');
    }, worker);
  });

  test(`${kind}: two administrators setting the first owner concurrently produce one success`, async (t) => {
    await withSite(kind, t, async (h) => {
      await h.ensureUser('admin2', { role: 'admin', active: 1, manager: 'manager' });
      await h.createLegacyItem('concurrent-owner');
      const first = await h.session('admin');
      const second = await h.session('admin2');
      const results = await Promise.all([
        h.workflows(first, { item: 'concurrent-owner', version: 1, owner: 'service-owner', group: 'helpdesk' }),
        h.workflows(second, { item: 'concurrent-owner', version: 1, owner: 'agent', group: 'platform' }),
      ]);
      const statuses = results.map((response) => response.status).sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 409]);
      assert.equal(await h.count('catalog_revisions', 'item_id=?', 'concurrent-owner'), 2);
      const owner = await h.first("SELECT approver_id FROM catalog_owners WHERE item_id='concurrent-owner'");
      assert.ok(['service-owner', 'agent'].includes(owner.approver_id));
      const winner = results[0].status === 200 ? 'service-owner' : 'agent';
      assert.equal(owner.approver_id, winner);
    });
  });
}
