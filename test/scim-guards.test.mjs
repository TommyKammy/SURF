import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { start } from '../local/runtime.mjs';

const SCHEMA_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const SCHEMA_PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const SCHEMA_ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const PATCH_OFF = { schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'active', value: false }] };
const PATCH_TITLE = { schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'title', value: 'Updated' }] };

let app;
let origin;
let db;
let token;

const digestFor = (companyId, secret) =>
  createHash('sha256').update(companyId + ':' + secret).digest('hex');

function sqlText(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function scimFetch(method, path, body, headers = {}) {
  const requestHeaders = { accept: 'application/scim+json', authorization: 'Bearer ' + token, ...headers };
  if (body !== undefined) {
    requestHeaders['content-type'] ??= 'application/scim+json';
  }
  return fetch(origin + '/api/v1/scim/v2' + path, {
    method, headers: requestHeaders,
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });
}

async function scimJson(response, status) {
  const text = await response.text();
  assert.equal(response.status, status, `${response.status} ${text.slice(0, 300)}`);
  assert.equal(response.headers.get('content-type'), 'application/scim+json; charset=utf-8');
  return JSON.parse(text);
}

async function expectScimError(response, status, detail) {
  const body = await scimJson(response, status);
  assert.deepEqual(body.schemas, [SCHEMA_ERROR]);
  assert.equal(body.status, String(status));
  assert.equal(body.detail, detail);
  return body;
}

async function createScimUser(userName) {
  const created = await scimJson(await scimFetch('POST', '/Users', {
    schemas: [SCHEMA_USER],
    userName,
    name: { givenName: 'Guard', familyName: 'User' },
    emails: [{ value: userName, primary: true }],
    active: true,
    title: 'Initial',
  }), 201);
  const row = await db.prepare(`SELECT s.id,s.user_id,s.user_name,s.formatted_name,u.name,u.email,
    u.job_title AS title,u.active,u.version FROM surf_scim_users s JOIN users u ON u.id=s.user_id WHERE s.id=?`)
    .bind(created.id).first();
  assert.ok(row);
  return row;
}

async function attachExistingUser(userId, userName) {
  const now = new Date().toISOString();
  const id = randomUUID();
  await db.prepare(`INSERT INTO surf_scim_users
    (id,user_id,user_name,external_id,given_name,family_name,formatted_name,employee_number,
     manager_ref,created_at,updated_at)
    VALUES (?,?,?,NULL,'Guard','Assist','Guard Assist',NULL,NULL,?,?)`).bind(
    id, userId, userName, now, now,
  ).run();
  return id;
}

async function readScimUser(scimId) {
  return db.prepare(`SELECT s.id,s.user_id,s.user_name,s.formatted_name,s.deleted_at,
    u.name,u.email,u.job_title AS title,u.active,u.role,u.version
    FROM surf_scim_users s JOIN users u ON u.id=s.user_id WHERE s.id=?`).bind(scimId).first();
}

async function gatesCount() {
  return db.prepare('SELECT count(*) AS n FROM surf_scim_gates').first('n');
}

async function updateAuditCount(action) {
  return db.prepare('SELECT count(*) AS n FROM access_events WHERE action=?').bind(action).first('n');
}

async function dropTrigger(name) {
  await db.prepare(`DROP TRIGGER IF EXISTS ${name}`).run();
}

before(async () => {
  const companyId = 'alpha';
  token = 'scim-guard-' + randomBytes(24).toString('hex');
  const expiresAt = Date.now() + 3_600_000;
  app = await start({
    environment: 'development',
    company: {
      id: companyId,
      mode: 'demo',
      scim: {
        provider: 'okta',
        keys: [{ digest: digestFor(companyId, token), expiresAt }],
        perMinute: 600,
        linkOidc: false,
        allowReactivation: true,
      },
    },
  });
  origin = app.url.origin;
  db = app.db;
  await db.prepare(`INSERT OR IGNORE INTO users
    (id,issuer,subject,name,role,department,active,email)
    VALUES ('surf-assist','urn:surf:local','surf-assist','Assist User','requester','IT',1,'surf-assist@example.test')`).run();
});

after(async () => {
  if (app) await app.mf.dispose().catch(() => {});
});

test('user update maps an admin conflict raised by the batch guard to a privileged-account refusal', async () => {
  const user = await createScimUser(`upd-admin-${randomUUID()}@example.test`);
  const before = await readScimUser(user.id);
  const updatesBefore = await updateAuditCount('scim.user.update');
  await db.prepare(`CREATE TRIGGER test_promote_on_access BEFORE INSERT ON access_events
    WHEN NEW.action='scim.user.update'
    BEGIN SELECT RAISE(ABORT,'SCIM_CONFLICT_ADMIN'); END`).run();
  try {
    const response = await scimFetch('PATCH', '/Users/' + user.id, PATCH_TITLE);
    await expectScimError(response, 403, 'Privileged account cannot be modified through SCIM');
  } finally {
    await dropTrigger('test_promote_on_access');
  }
  const after = await readScimUser(user.id);
  assert.equal(after.role, 'requester');
  assert.equal(after.title, before.title);
  assert.equal(after.formatted_name, before.formatted_name);
  assert.equal(after.active, before.active);
  assert.equal(await updateAuditCount('scim.user.update'), updatesBefore);
  assert.equal(await gatesCount(), 0);
});

test('user update detects an account promoted to admin after the gate row is written', async () => {
  const user = await createScimUser(`upd-role-${randomUUID()}@example.test`);
  const before = await readScimUser(user.id);
  const updatesBefore = await updateAuditCount('scim.user.update');
  await db.prepare(`CREATE TRIGGER test_promote_on_gate BEFORE INSERT ON surf_scim_gates
    BEGIN
      UPDATE users SET role='admin' WHERE id=${sqlText(user.user_id)};
    END`).run();
  try {
    const response = await scimFetch('PATCH', '/Users/' + user.id, PATCH_OFF);
    await expectScimError(response, 403, 'Privileged account cannot be modified through SCIM');
  } finally {
    await dropTrigger('test_promote_on_gate');
    await db.prepare("UPDATE users SET role='requester' WHERE id=?").bind(user.user_id).run();
  }
  const after = await readScimUser(user.id);
  assert.equal(after.role, 'requester');
  assert.equal(after.title, before.title);
  assert.equal(after.formatted_name, before.formatted_name);
  assert.equal(after.active, before.active);
  assert.equal(await updateAuditCount('scim.user.update'), updatesBefore);
  assert.equal(await gatesCount(), 0);
});

test('user update detects a concurrent rename to the protected assistant account', async () => {
  const user = await createScimUser(`upd-id-${randomUUID()}@example.test`);
  const before = await readScimUser(user.id);
  const updatesBefore = await updateAuditCount('scim.user.update');
  await db.prepare(`CREATE TRIGGER test_rename_on_gate BEFORE INSERT ON surf_scim_gates
    BEGIN
      UPDATE surf_scim_users SET user_id='surf-assist' WHERE id=NEW.scim_id;
    END`).run();
  try {
    const response = await scimFetch('PATCH', '/Users/' + user.id, PATCH_OFF);
    await expectScimError(response, 403, 'Privileged account cannot be modified through SCIM');
  } finally {
    await dropTrigger('test_rename_on_gate');
    await db.prepare('UPDATE surf_scim_users SET user_id=? WHERE id=?')
      .bind(user.user_id, user.id).run();
  }
  const after = await readScimUser(user.id);
  assert.deepEqual(after, before);
  assert.equal(await updateAuditCount('scim.user.update'), updatesBefore);
  assert.equal(await gatesCount(), 0);
});

test('user deletion maps an admin conflict raised by the batch guard to a privileged-account refusal', async () => {
  const user = await createScimUser(`del-admin-${randomUUID()}@example.test`);
  const before = await readScimUser(user.id);
  const deletesBefore = await updateAuditCount('scim.user.delete');
  await db.prepare(`CREATE TRIGGER test_promote_on_delete BEFORE INSERT ON access_events
    WHEN NEW.action='scim.user.delete'
    BEGIN SELECT RAISE(ABORT,'SCIM_CONFLICT_ADMIN'); END`).run();
  try {
    const response = await scimFetch('DELETE', '/Users/' + user.id);
    await expectScimError(response, 403, 'Privileged account cannot be modified through SCIM');
  } finally {
    await dropTrigger('test_promote_on_delete');
  }
  const after = await readScimUser(user.id);
  assert.equal(after.deleted_at, null);
  assert.equal(after.active, 1);
  assert.equal(before.deleted_at, null);
  assert.equal(await updateAuditCount('scim.user.delete'), deletesBefore);
  assert.equal(await gatesCount(), 0);
});

test('user deletion detects an account promoted to admin after the gate row is written', async () => {
  const user = await createScimUser(`del-role-${randomUUID()}@example.test`);
  const before = await readScimUser(user.id);
  const deletesBefore = await updateAuditCount('scim.user.delete');
  await db.prepare(`CREATE TRIGGER test_promote_delete_gate BEFORE INSERT ON surf_scim_gates
    BEGIN
      UPDATE users SET role='admin' WHERE id=${sqlText(user.user_id)};
    END`).run();
  try {
    const response = await scimFetch('DELETE', '/Users/' + user.id);
    await expectScimError(response, 403, 'Privileged account cannot be modified through SCIM');
  } finally {
    await dropTrigger('test_promote_delete_gate');
    await db.prepare("UPDATE users SET role='requester' WHERE id=?").bind(user.user_id).run();
  }
  const after = await readScimUser(user.id);
  assert.equal(after.deleted_at, null);
  assert.equal(after.active, 1);
  assert.equal(after.role, 'requester');
  assert.equal(after.title, before.title);
  assert.equal(await updateAuditCount('scim.user.delete'), deletesBefore);
  assert.equal(await gatesCount(), 0);
});

test('user deletion detects a concurrent rename to the protected assistant account', async () => {
  const user = await createScimUser(`del-id-${randomUUID()}@example.test`);
  const before = await readScimUser(user.id);
  const deletesBefore = await updateAuditCount('scim.user.delete');
  await db.prepare(`CREATE TRIGGER test_rename_delete_gate BEFORE INSERT ON surf_scim_gates
    BEGIN
      UPDATE surf_scim_users SET user_id='surf-assist' WHERE id=NEW.scim_id;
    END`).run();
  try {
    const response = await scimFetch('DELETE', '/Users/' + user.id);
    await expectScimError(response, 403, 'Privileged account cannot be modified through SCIM');
  } finally {
    await dropTrigger('test_rename_delete_gate');
    await db.prepare('UPDATE surf_scim_users SET user_id=? WHERE id=?')
      .bind(user.user_id, user.id).run();
  }
  const after = await readScimUser(user.id);
  assert.deepEqual(after, before);
  assert.equal(await updateAuditCount('scim.user.delete'), deletesBefore);
  assert.equal(await gatesCount(), 0);
});

test('PUT and PATCH refuse the protected assistant account before input validation', async () => {
  const scimId = await attachExistingUser('surf-assist', `assist-${randomUUID()}@example.test`);
  const before = await readScimUser(scimId);
  const updatesBefore = await updateAuditCount('scim.user.update');

  const put = await scimFetch('PUT', '/Users/' + scimId, {});
  await expectScimError(put, 403, 'Privileged account cannot be modified through SCIM');

  const patch = await scimFetch('PATCH', '/Users/' + scimId, {});
  await expectScimError(patch, 403, 'Privileged account cannot be modified through SCIM');

  assert.deepEqual(await readScimUser(scimId), before);
  assert.equal(await updateAuditCount('scim.user.update'), updatesBefore);
  assert.equal(await gatesCount(), 0);
});
