import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { buildRaceWorker } from './authz-race-worker.mjs';

async function withSite(t, run, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'surf-integration-self-authz-'));
  let app;
  t.after(async () => {
    await app?.mf.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  app = await start({
    environment: 'development',
    persist: join(dir, 'data'),
    ...(options.modules ? { modules: options.modules, modulesRoot: options.modulesRoot } : {}),
  });
  const origin = app.url.origin;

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
    return `surf_session=${token}`;
  }
  async function insertUser(id, { role = 'agent', name = `試験 ${id}`, department = 'IT', active = 1, manager = null } = {}) {
    await app.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,manager_id)
      VALUES (?,?,?,?,?,?,?,?)`)
      .bind(id, 'urn:surf:local', id, name, role, department, active, manager).run();
    return id;
  }
  async function createJob(cookie, source, { operationKey, kind, payload, externalId, maxAttempts = 3 }) {
    const response = await call(`integrations/${source}/jobs`, cookie, {
      operationKey: operationKey ?? crypto.randomUUID(),
      kind,
      payload,
      ...(externalId === undefined ? {} : { externalId }),
      maxAttempts,
    });
    const text = await response.text();
    assert.equal(response.status, 201, text);
    return JSON.parse(text).job;
  }
  async function setOrder(jobs) {
    for (let index = 0; index < jobs.length; index += 1) {
      const at = `2000-01-01T00:00:0${index + 1}.000Z`;
      await app.db.prepare('UPDATE integration_jobs SET next_attempt_at = ? WHERE id = ?')
        .bind(at, jobs[index].id).run();
    }
  }
  async function jobRow(id) {
    return first('SELECT state,attempts,next_attempt_at,result FROM integration_jobs WHERE id = ?', id);
  }
  async function me(cookie) {
    const response = await call('me', cookie);
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  await run({ app, origin, call, first, all, count, session, insertUser, createJob, setOrder, jobRow, me });
}

function assetPayload(tag) {
  return {
    externalId: tag.toLowerCase(),
    assetTag: tag,
    name: `端末 ${tag}`,
    category: 'device',
    status: 'in_stock',
    groupId: 'helpdesk',
  };
}

function selfGroupJob(operationKey) {
  return {
    operationKey,
    kind: 'group.assign',
    payload: { localUserId: 'admin', groupId: 'helpdesk' },
  };
}

test('development: adding myself to a group through a job returns 200 and keeps the same login', async (t) => {
  await withSite(t, async (h) => {
    const admin = await h.session('admin');
    const beforeEvents = await h.count('access_events');
    const beforeAuthz = Number((await h.first("SELECT authz_version FROM users WHERE id='admin'")).authz_version);
    const job = await h.createJob(admin, 'okta', selfGroupJob('self-group-1'));

    const response = await h.call('integrations/jobs/process', admin, { limit: 50 });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    const body = JSON.parse(text);
    assert.equal(body.jobs.succeeded, 1);
    assert.equal((await h.jobRow(job.id)).state, 'succeeded');
    assert.equal(await h.count('memberships', "user_id='admin' AND group_id='helpdesk'"), 1);
    const dbAuthz = Number((await h.first("SELECT authz_version FROM users WHERE id='admin'")).authz_version);
    assert.equal(dbAuthz, beforeAuthz + 1);
    const next = await h.me(admin);
    assert.equal(next.status, 200, JSON.stringify(next.body));
    assert.equal(next.body.user.authz_version, dbAuthz);
    assert.equal(await h.count('access_events'), beforeEvents);
  });
});

test('development: self group assign followed by another user and asset sync all succeed in order', async (t) => {
  await withSite(t, async (h) => {
    const admin = await h.session('admin');
    const self = await h.createJob(admin, 'okta', selfGroupJob('order-self'));
    const other = await h.createJob(admin, 'okta', {
      operationKey: 'order-other',
      kind: 'group.assign',
      payload: { localUserId: 'agent', groupId: 'platform' },
    });
    const asset = await h.createJob(admin, 'asset-sync', {
      operationKey: 'order-asset',
      kind: 'asset.sync',
      payload: assetPayload('ORDER-ASSET-1'),
      externalId: 'order-asset-1',
    });
    await h.setOrder([self, other, asset]);

    const response = await h.call('integrations/jobs/process', admin, { limit: 50 });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.equal(JSON.parse(text).jobs.succeeded, 3);
    for (const job of [self, other, asset]) {
      assert.equal((await h.jobRow(job.id)).state, 'succeeded');
    }
    assert.equal(await h.count('memberships', "user_id='admin' AND group_id='helpdesk'"), 1);
    assert.equal(await h.count('memberships', "user_id='agent' AND group_id='platform'"), 1);
    assert.equal(await h.count('assets', "asset_tag='ORDER-ASSET-1'"), 1);
  });
});

test('development: adding myself to a group I already belong to still returns 200', async (t) => {
  await withSite(t, async (h) => {
    await h.app.db.prepare("INSERT INTO memberships(user_id,group_id) VALUES ('admin','helpdesk')").run();
    const admin = await h.session('admin');
    const job = await h.createJob(admin, 'okta', selfGroupJob('self-group-existing'));

    const response = await h.call('integrations/jobs/process', admin, { limit: 50 });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.equal(JSON.parse(text).jobs.succeeded, 1);
    assert.equal((await h.jobRow(job.id)).state, 'succeeded');
    assert.equal(await h.count('memberships', "user_id='admin' AND group_id='helpdesk'"), 1);
  });
});

test('development: self deactivate stops before the following jobs and another admin can process them', async (t) => {
  await withSite(t, async (h) => {
    await h.insertUser('admin2', { role: 'admin', name: '別 管理者' });
    const admin = await h.session('admin');
    const deactivate = await h.createJob(admin, 'okta', {
      operationKey: 'deactivate-self',
      kind: 'user.deactivate',
      payload: { localUserId: 'admin' },
      maxAttempts: 2,
    });
    const group = await h.createJob(admin, 'okta', {
      operationKey: 'after-deactivate-group',
      kind: 'group.assign',
      payload: { localUserId: 'agent', groupId: 'platform' },
    });
    const asset = await h.createJob(admin, 'asset-sync', {
      operationKey: 'after-deactivate-asset',
      kind: 'asset.sync',
      payload: assetPayload('AFTER-DEACT-1'),
      externalId: 'after-deactivate-1',
    });
    await h.setOrder([deactivate, group, asset]);

    const response = await h.call('integrations/jobs/process', admin, { limit: 50 });
    const text = await response.text();
    assert.equal(response.status, 401, text);
    const body = JSON.parse(text);
    assert.equal(body.code, 'AUTH_REQUIRED');
    assert.equal((await h.jobRow(deactivate.id)).state, 'succeeded');
    assert.equal(Number((await h.first("SELECT active FROM users WHERE id='admin'")).active), 0);
    for (const job of [group, asset]) {
      const row = await h.jobRow(job.id);
      assert.equal(row.state, 'queued');
      assert.equal(Number(row.attempts), 0);
    }
    assert.equal(await h.count('memberships', "user_id='agent' AND group_id='platform'"), 0);
    assert.equal(await h.count('assets', "asset_tag='AFTER-DEACT-1'"), 0);

    const admin2 = await h.session('admin2');
    const second = await h.call('integrations/jobs/process', admin2, { limit: 50 });
    const secondText = await second.text();
    assert.equal(second.status, 200, secondText);
    assert.equal(JSON.parse(secondText).jobs.succeeded, 2);
    assert.equal((await h.jobRow(group.id)).state, 'succeeded');
    assert.equal((await h.jobRow(asset.id)).state, 'succeeded');
    assert.equal(await h.count('memberships', "user_id='agent' AND group_id='platform'"), 1);
    assert.equal(await h.count('assets', "asset_tag='AFTER-DEACT-1'"), 1);
  });
});

test('development race: authz bump after the process commit batch leaves the self job queued and returns 401', async (t) => {
  const worker = await buildRaceWorker(t);
  await withSite(t, async (h) => {
    const admin = await h.session('admin');
    const job = await h.createJob(admin, 'okta', selfGroupJob('race-after-save'));

    const response = await h.call('integrations/jobs/process', admin, { limit: 50 }, {
      headers: { 'x-surf-test-after-save': 'admin' },
    });
    const text = await response.text();
    assert.equal(response.status, 401, text);
    assert.equal(JSON.parse(text).code, 'AUTH_REQUIRED');
    const row = await h.jobRow(job.id);
    assert.equal(row.state, 'queued');
    assert.equal(Number(row.attempts), 0);
    assert.equal(await h.count('memberships', "user_id='admin' AND group_id='helpdesk'"), 0);
  }, { modules: worker.modules, modulesRoot: worker.modulesRoot });
});

test('development race: authz bump right after claim still processes the self job but returns 401 and leaves the next job queued', async (t) => {
  const worker = await buildRaceWorker(t);
  await withSite(t, async (h) => {
    const admin = await h.session('admin');
    const self = await h.createJob(admin, 'okta', selfGroupJob('race-after-claim-self'));
    const next = await h.createJob(admin, 'asset-sync', {
      operationKey: 'race-after-claim-next',
      kind: 'asset.sync',
      payload: assetPayload('RACE-CLAIM-NEXT'),
      externalId: 'race-claim-next',
    });
    await h.setOrder([self, next]);

    const response = await h.call('integrations/jobs/process', admin, { limit: 50 }, {
      headers: { 'x-surf-test-after-claim': 'admin' },
    });
    const text = await response.text();
    assert.equal(response.status, 401, text);
    assert.equal(JSON.parse(text).code, 'AUTH_REQUIRED');
    const selfRow = await h.jobRow(self.id);
    assert.equal(selfRow.state, 'succeeded');
    assert.equal(Number(selfRow.attempts), 1);
    assert.equal(await h.count('memberships', "user_id='admin' AND group_id='helpdesk'"), 1);
    const nextRow = await h.jobRow(next.id);
    assert.equal(nextRow.state, 'queued');
    assert.equal(Number(nextRow.attempts), 0);
    assert.equal(await h.count('assets', "asset_tag='RACE-CLAIM-NEXT'"), 0);
  }, { modules: worker.modules, modulesRoot: worker.modulesRoot });
});

test('development race: authz bump right after the group.assign batch returns 401 and leaves the next job queued', async (t) => {
  const worker = await buildRaceWorker(t);
  await withSite(t, async (h) => {
    const admin = await h.session('admin');
    const self = await h.createJob(admin, 'okta', selfGroupJob('race-after-group-assign-self'));
    const next = await h.createJob(admin, 'asset-sync', {
      operationKey: 'race-after-group-assign-next',
      kind: 'asset.sync',
      payload: assetPayload('RACE-GROUP-NEXT'),
      externalId: 'race-group-next',
    });
    await h.setOrder([self, next]);

    const response = await h.call('integrations/jobs/process', admin, { limit: 50 }, {
      headers: { 'x-surf-test-after-group-assign': 'admin' },
    });
    const text = await response.text();
    assert.equal(response.status, 401, text);
    assert.equal(JSON.parse(text).code, 'AUTH_REQUIRED');
    const selfRow = await h.jobRow(self.id);
    assert.equal(selfRow.state, 'succeeded');
    assert.equal(Number(selfRow.attempts), 1);
    assert.equal(await h.count('memberships', "user_id='admin' AND group_id='helpdesk'"), 1);
    const nextRow = await h.jobRow(next.id);
    assert.equal(nextRow.state, 'queued');
    assert.equal(Number(nextRow.attempts), 0);
    assert.equal(await h.count('assets', "asset_tag='RACE-GROUP-NEXT'"), 0);
  }, { modules: worker.modules, modulesRoot: worker.modulesRoot });
});

test('development race control: wrapped worker without a version bump succeeds', async (t) => {
  const worker = await buildRaceWorker(t);
  await withSite(t, async (h) => {
    const admin = await h.session('admin');
    const self = await h.createJob(admin, 'okta', selfGroupJob('race-control-self'));
    const next = await h.createJob(admin, 'asset-sync', {
      operationKey: 'race-control-next',
      kind: 'asset.sync',
      payload: assetPayload('RACE-CONTROL-NEXT'),
      externalId: 'race-control-next',
    });
    await h.setOrder([self, next]);

    const response = await h.call('integrations/jobs/process', admin, { limit: 50 });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.equal(JSON.parse(text).jobs.succeeded, 2);
    assert.equal((await h.jobRow(self.id)).state, 'succeeded');
    assert.equal((await h.jobRow(next.id)).state, 'succeeded');
    assert.equal(await h.count('memberships', "user_id='admin' AND group_id='helpdesk'"), 1);
    assert.equal(await h.count('assets', "asset_tag='RACE-CONTROL-NEXT'"), 1);
  }, { modules: worker.modules, modulesRoot: worker.modulesRoot });
});

test('development race: deleted operator session mid-process leaves remaining jobs queued and returns 401', async (t) => {
  const worker = await buildRaceWorker(t);
  await withSite(t, async (h) => {
    const admin = await h.session('admin');
    // Another valid login of the same person must not keep this one going.
    const otherLogin = await h.session('admin');
    const self = await h.createJob(admin, 'okta', selfGroupJob('race-session-self'));
    const next = await h.createJob(admin, 'asset-sync', {
      operationKey: 'race-session-next',
      kind: 'asset.sync',
      payload: assetPayload('RACE-SESSION-NEXT'),
      externalId: 'race-session-next',
    });
    await h.setOrder([self, next]);

    const response = await h.call('integrations/jobs/process', admin, { limit: 50 }, {
      headers: { 'x-surf-test-delete-session': createHash('sha256').update(admin.split('=')[1]).digest('hex') },
    });
    const text = await response.text();
    assert.equal(response.status, 401, text);
    assert.equal(JSON.parse(text).code, 'AUTH_REQUIRED');
    for (const job of [self, next]) {
      const row = await h.jobRow(job.id);
      assert.equal(row.state, 'queued');
      assert.equal(Number(row.attempts), 0);
    }
    assert.equal(await h.count('memberships', "user_id='admin' AND group_id='helpdesk'"), 0);
    assert.equal(await h.count('assets', "asset_tag='RACE-SESSION-NEXT'"), 0);
    assert.equal((await h.me(otherLogin)).status, 200);
  }, { modules: worker.modules, modulesRoot: worker.modulesRoot });
});

test('development: a job taken by another process is skipped and the following jobs still run', async (t) => {
  await withSite(t, async (h) => {
    const admin = await h.session('admin');
    const jobs = [];
    for (const name of ['first', 'taken', 'last']) {
      jobs.push(await h.createJob(admin, 'asset-sync', {
        operationKey: `skip-${name}`,
        kind: 'asset.sync',
        payload: assetPayload(`SKIP-${name.toUpperCase()}`),
        externalId: `skip-${name}`,
      }));
    }
    await h.setOrder(jobs);
    // Saving the first asset lets "another process" take the second job after
    // this request has already read its queue.
    await h.app.db.prepare(`CREATE TRIGGER test_take_second AFTER INSERT ON assets
      WHEN NEW.asset_tag = 'SKIP-FIRST'
      BEGIN UPDATE integration_jobs SET state = 'running' WHERE id = '${jobs[1].id}'; END`).run();

    const response = await h.call('integrations/jobs/process', admin, { limit: 50 });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.equal(JSON.parse(text).jobs.succeeded, 2);
    assert.deepEqual(await Promise.all(jobs.map(async (job) => (await h.jobRow(job.id)).state)),
      ['succeeded', 'running', 'succeeded']);
    assert.equal(await h.count('assets', "asset_tag='SKIP-TAKEN'"), 0);
    assert.equal(await h.count('assets', "asset_tag='SKIP-LAST'"), 1);
  });
});
