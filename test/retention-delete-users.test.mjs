import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { site } from './company-helpers.mjs';
import enCommon from '../public/locales/en-common.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const DAY = 86_400_000;

async function loadModule() {
  const built = await build({
    entryPoints: [join(root, 'src/retention.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, sourcemap: 'inline',
  });
  return import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'));
}
async function adminSession(app) {
  const cookie = await app.login('admin');
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const session = createHash('sha256').update(token).digest('hex');
  await app.db.prepare('UPDATE local_sessions SET expires_at=? WHERE token=?')
    .bind(4_102_444_800, session).run();
  const actor = await app.db.prepare(`SELECT id,role,name,department,authz_version
    FROM users WHERE id='admin'`).first();
  return { session, actor };
}
async function scan(target, company, now, mod, bucket) {
  const request = new Request('http://127.0.0.1:8794/api/v1/retention/scan', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    body: '{}',
  });
  const response = await mod.retentionScan({
    db: target.db, actor: target.actor, request, correlation: crypto.randomUUID(),
    session: target.session, company,
  }, { now, ...(bucket === undefined ? {} : { bucket }) });
  return { status: response.status, body: await response.json() };
}
async function insertOp(db, when, action = 'test.setup') {
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    id, 'admin', crypto.randomUUID(), action, 'test', 'hash', '{}', crypto.randomUUID(), when,
  ).run();
  return id;
}

test('expired unreferenced user is erased and its row and related rows are deleted', async (t) => {
  const mod = await loadModule();
  const nowMs = Date.now();
  const old = new Date(nowMs - 4000 * DAY).toISOString();
  const s = await site(t, 'rt-user-basic', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-user-basic', mode: 'demo', retention: { delete: true } };
  await insertOp(s.db, new Date(nowMs - 2 * DAY).toISOString(), 'retention.run');
  const userId = 'rt-user-gone';
  const scimId = 'rt-user-scim';
  const groupId = 'rt-user-scim-group';
  const nowIso = new Date(nowMs).toISOString();
  const event = await insertOp(s.db, nowIso);
  const op = await insertOp(s.db, nowIso);
  await s.db.batch([
    s.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,email,job_title,active,manager_id,version,updated_at)
      VALUES (?,'urn:surf:local',?,'消す利用者','agent','IT','gone@example.test','担当',0,'admin',1,?)`)
      .bind(userId, userId, old),
    s.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('users',?,?)`)
      .bind(userId, old),
    s.db.prepare('INSERT INTO memberships(user_id,group_id) VALUES (?,?)').bind(userId, 'helpdesk'),
    s.db.prepare('INSERT INTO catalog_managers(user_id,approver_id) VALUES (?,?)').bind(userId, 'admin'),
    s.db.prepare(`INSERT OR REPLACE INTO delivery_preferences(user_id,kind,email,slack,teams,version,updated_at)
      VALUES (?,'public_reply',1,1,0,1,?)`).bind(userId, old),
    s.db.prepare(`INSERT OR REPLACE INTO delivery_destinations(user_id,channel,address,active,updated_at)
      VALUES (?,'email','gone@example.test',1,?)`).bind(userId, old),
    s.db.prepare(`INSERT OR REPLACE INTO report_recipients(user_id,active,version,updated_by,created_at,updated_at)
      VALUES (?,1,1,'admin',?,?)`).bind(userId, old, old),
    s.db.prepare(`INSERT OR REPLACE INTO integration_ai_preferences(user_id,enabled,updated_at) VALUES (?,1,?)`)
      .bind(userId, old),
    s.db.prepare('INSERT INTO surf_entra_bindings(external_id,user_id) VALUES (?,?)').bind('ext-' + userId, userId),
    s.db.prepare(`INSERT INTO surf_scim_groups(id,display_name,external_id,created_at,updated_at)
      VALUES (?,?,?,?,?)`).bind(groupId, 'G', 'g-ext', old, old),
    s.db.prepare(`INSERT INTO surf_scim_users(id,user_id,user_name,external_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?)`).bind(scimId, userId, 'gone@example.test', 'scim-ext', old, old),
    s.db.prepare('INSERT INTO surf_scim_group_members(group_id,scim_user_id) VALUES (?,?)').bind(groupId, scimId),
    s.db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at) VALUES (?,?,?)`)
      .bind('rt-user-session-' + userId, userId, 4102444800),
  ]);
  target.actor = await s.db.prepare(`SELECT id,role,name,department,authz_version
    FROM users WHERE id='admin'`).first();
  const result = await scan(target, company, nowMs, mod);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.deletion.state, 'ran');
  assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body.deletion));
  assert.equal(await s.db.prepare('SELECT 1 FROM users WHERE id=?').bind(userId).first(), null);
  assert.equal(await s.db.prepare('SELECT 1 FROM retention_erased WHERE user_id=?').bind(userId).first(), null);
  for (const [table, column] of [
    ['memberships', 'user_id'], ['catalog_managers', 'user_id'], ['delivery_preferences', 'user_id'],
    ['delivery_destinations', 'user_id'], ['report_recipients', 'user_id'],
    ['integration_ai_preferences', 'user_id'], ['surf_entra_bindings', 'user_id'],
    ['surf_scim_users', 'user_id'], ['local_sessions', 'user_id'],
    ['retention_ends', 'target_id'],
  ]) {
    assert.equal(await s.db.prepare(`SELECT 1 FROM ${table} WHERE ${column}=?`).bind(userId).first(), null, table);
  }
  assert.equal(result.body.deletion.deleted.erasedUsers, 1);
  assert.equal(result.body.deletion.deleted.erasedUserRows, 1);
  assert.equal(result.body.deletion.deleted.user, undefined);
  const details = (await s.db.prepare(
    "SELECT detail FROM operations WHERE action='retention.delete'").all()).results
    .map((row) => JSON.parse(row.detail));
  assert.ok(details.some((detail) => Number(detail.erasedUsers) === 1));
  assert.ok(details.some((detail) => Number(detail.erasedUserRows) === 1));
  assert.equal(details.some((detail) => Number(detail.user) > 0), false);
  assert.equal(JSON.stringify(details).includes('消す利用者'), false);
  assert.equal(JSON.stringify(details).includes('gone@example.test'), false);
  const admin = await s.login('admin');
  const report = await (await s.call('governance/retention', admin)).json();
  assert.equal(report.latest_deleted_count, 1);
  assert.equal(report.policies.find((policy) => policy.id === 'user').deleted_count, 1);
  void event; void op;
});


async function seedExpiredUser(s, { id, old, extra = [] } = {}) {
  const userId = id ?? 'rt-user-' + crypto.randomUUID();
  const oldIso = old ?? new Date(Date.now() - 4000 * DAY).toISOString();
  await s.db.batch([
    s.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,email,job_title,active,manager_id,version,updated_at)
      VALUES (?,'urn:surf:local',?,'消す利用者','agent','IT',?,'担当',0,'admin',1,?)`)
      .bind(userId, userId, userId + '@example.test', oldIso),
    s.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('users',?,?)`)
      .bind(userId, oldIso),
    ...extra,
  ]);
  return { userId, oldIso };
}

test('referenced user is erased and preserved until the last reference is gone; display stays a translation key', async (t) => {
  const mod = await loadModule();
  const nowMs = Date.now();
  const s = await site(t, 'rt-user-ref', { retention: { delete: true } });
  const target = { db: s.db, ...(await adminSession(s)) };
  const company = { id: 'rt-user-ref', mode: 'demo', retention: { delete: true } };
  await insertOp(s.db, new Date(nowMs - 2 * DAY).toISOString(), 'retention.run');
  const ticketId = crypto.randomUUID();
  const old = new Date(nowMs - 4000 * DAY).toISOString();
  const userId = 'rt-user-ref';
  await seedExpiredUser(s, { id: userId, old });
  await s.db.prepare(`INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,created_at,updated_at)
    VALUES (?,'requester','keep ref','d','other',1,1,'open','helpdesk',?,'',?,?)`)
    .bind(ticketId, userId, old, old).run();
  const beforeVersion = Number((await s.db.prepare('SELECT version FROM users WHERE id=?').bind(userId).first()).version);
  const result = await scan(target, company, nowMs, mod);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body.deletion));
  assert.equal(result.body.deletion.deleted.erasedUsers, 1);
  assert.equal(result.body.deletion.deleted.user, undefined);
  const row = await s.db.prepare('SELECT * FROM users WHERE id=?').bind(userId).first();
  assert.ok(row, 'row remains while referenced');
  assert.equal(row.name, '削除済みの利用者');
  assert.equal(row.email, null);
  assert.equal(row.job_title, null);
  assert.equal(row.department, null);
  assert.equal(row.manager_id, null);
  assert.equal(row.issuer, 'urn:surf:deleted');
  assert.equal(row.subject, userId);
  assert.equal(row.role, 'agent');
  assert.equal(row.active, 0);
  assert.equal(row.version, beforeVersion + 1);
  assert.ok(await s.db.prepare('SELECT 1 FROM retention_erased WHERE user_id=?').bind(userId).first());
  assert.ok(await s.db.prepare('SELECT 1 FROM retention_ends WHERE table_name=? AND target_id=?').bind('users', userId).first());
  assert.equal(enCommon['削除済みの利用者'], 'Deleted user');

  // Screen refuses reactivation with a clear 409 and leaves the erased row intact.
  const admin = await s.login('admin');
  const denied = await s.call('users/' + userId, admin, { version: row.version, active: true }, 'PATCH');
  assert.equal(denied.status, 409);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.code, 'USER_ERASED');
  const still = await s.db.prepare('SELECT name,active,issuer FROM users WHERE id=?').bind(userId).first();
  assert.deepEqual(still, { name: '削除済みの利用者', active: 0, issuer: 'urn:surf:deleted' });

  // Directory list/detail return the DB Japanese label; English uses the existing dictionary.
  const list = await (await s.call('users', admin)).json();
  const listed = (list.users ?? []).find((user) => user.id === userId);
  if (listed) assert.equal(listed.name, '削除済みの利用者');
  const detail = await (await s.call('users/' + userId, admin)).json();
  assert.equal(detail.user.name, '削除済みの利用者');

  // Remove the last reference and run the next day's scan: row and internal rows disappear.
  await s.db.prepare('UPDATE tickets SET assignee_id=? WHERE id=?').bind('admin', ticketId).run();
  const nextDay = nowMs + DAY;
  const second = await scan(target, company, nextDay, mod);
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.deletion.deleted.user, 1);
  assert.equal(await s.db.prepare('SELECT 1 FROM users WHERE id=?').bind(userId).first(), null);
  assert.equal(await s.db.prepare('SELECT 1 FROM retention_erased WHERE user_id=?').bind(userId).first(), null);
  assert.equal(await s.db.prepare('SELECT 1 FROM retention_ends WHERE table_name=? AND target_id=?').bind('users', userId).first(), null);
  const details = (await s.db.prepare("SELECT detail FROM operations WHERE action='retention.delete' ORDER BY occurred_at").all()).results
    .map((entry) => JSON.parse(entry.detail));
  assert.ok(details.some((detail) => Number(detail.erasedUsers) === 1));
  assert.ok(details.some((detail) => Number(detail.user) === 1));
  assert.equal(JSON.stringify(details).includes('消す利用者'), false);
  assert.equal(JSON.stringify(details).includes('gone@example.test'), false);
});

test('erasing a person does not touch a move that waits for a decision, while a transfer still does', async (t) => {
  const mod = await loadModule();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const s = await site(t, 'rt-user-move', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-user-move', mode: 'demo', retention: { delete: true } };
  await insertOp(s.db, new Date(nowMs - 2 * DAY).toISOString(), 'retention.run');
  const { userId } = await seedExpiredUser(s, { id: 'rt-user-move-holder' });
  await s.db.batch([
    s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,assigned_user_id,location,created_at,updated_at)
      VALUES ('rt-move-pc','RT-MOVE','pc','device','in_use','helpdesk',?,'東京',?,?)`).bind(userId, nowIso, nowIso),
    s.db.prepare("INSERT INTO surf_equipment(asset_id,kind,product,department) VALUES ('rt-move-pc','pc','PC','IT')"),
    s.db.prepare(`INSERT INTO surf_moves(asset,before_values,proposed,created,source)
      VALUES ('rt-move-pc','{}','{}',?,'manual')`).bind(nowIso),
  ]);
  const moves = async () => (await s.db.prepare(
    "SELECT source,state FROM surf_moves WHERE asset='rt-move-pc' ORDER BY id").all()).results;
  const result = await scan(target, company, nowMs, mod);
  assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body));
  const person = await s.db.prepare('SELECT issuer,department FROM users WHERE id=?').bind(userId).first();
  assert.deepEqual(person, { issuer: 'urn:surf:deleted', department: null });
  assert.deepEqual(await moves(), [{ source: 'manual', state: 'pending' }]);

  await s.db.prepare("UPDATE assets SET assigned_user_id='requester' WHERE id='rt-move-pc'").run();
  await s.db.prepare("UPDATE users SET department='異動先' WHERE id='requester'").run();
  assert.deepEqual(await moves(), [{ source: 'manual', state: 'superseded' }, { source: 'directory', state: 'pending' }]);
});

test('display-only operations.target_id does not stop user row deletion; protected internal users are excluded', async (t) => {
  const mod = await loadModule();
  const nowMs = Date.now();
  const s = await site(t, 'rt-user-display', { retention: { delete: true } });
  const target = { db: s.db, ...(await adminSession(s)) };
  const company = { id: 'rt-user-display', mode: 'demo', retention: { delete: true } };
  await insertOp(s.db, new Date(nowMs - 2 * DAY).toISOString(), 'retention.run');
  const { userId } = await seedExpiredUser(s);
  await s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    crypto.randomUUID(), 'admin', crypto.randomUUID(), 'test.display', userId, 'h', '{}', crypto.randomUUID(),
    new Date(nowMs).toISOString(),
  ).run();
  // Protected internal rows are not erased/deleted even if marked inactive and expired.
  const old = new Date(nowMs - 4000 * DAY).toISOString();
  for (const id of ['surf-assist', 'system-scheduler']) {
    const exists = await s.db.prepare('SELECT 1 FROM users WHERE id=?').bind(id).first();
    if (exists) {
      await s.db.prepare('UPDATE users SET active=0,name=? WHERE id=?').bind(id === 'surf-assist' ? 'SURF Assist' : '定時の処理', id).run();
    } else {
      await s.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,email,job_title,active,manager_id,version,updated_at)
        VALUES (?,?,?,?,?,?,?,?,0,NULL,1,?)`).bind(id, 'urn:surf:system', id, id === 'surf-assist' ? 'SURF Assist' : '定時の処理', 'requester', null, null, null, old).run().catch(() => {});
    }
    await s.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('users',?,?)`)
      .bind(id, old).run().catch(() => {});
  }
  const result = await scan(target, company, nowMs, mod);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body.deletion));
  assert.equal(await s.db.prepare('SELECT 1 FROM users WHERE id=?').bind(userId).first(), null);
  const assist = await s.db.prepare("SELECT name,issuer FROM users WHERE id='surf-assist'").first();
  if (assist) assert.notEqual(assist.name, '削除済みの利用者');
});

test('user stage shares daily limits and resumes on the next scan', async (t) => {
  const mod = await loadModule();
  const nowMs = Date.now();
  const s = await site(t, 'rt-user-limits', { retention: { delete: true } });
  const target = { db: s.db, ...(await adminSession(s)) };
  const company = { id: 'rt-user-limits', mode: 'demo', retention: { delete: true } };
  await insertOp(s.db, new Date(nowMs - 2 * DAY).toISOString(), 'retention.run');
  const first = await seedExpiredUser(s, { id: 'rt-user-limit-1', old: new Date(nowMs - 4001 * DAY).toISOString() });
  const second = await seedExpiredUser(s, { id: 'rt-user-limit-2', old: new Date(nowMs - 4002 * DAY).toISOString() });
  const limits = mod.RETENTION_DELETE_LIMITS;
  const saved = { ...limits };
  try {
    limits.dayRows = 1;
    limits.dayRoots = 1;
    limits.batchRoots = 1;
    limits.batchRows = 1;
    const one = await scan(target, company, nowMs, mod);
    assert.equal(one.status, 200, JSON.stringify(one.body));
    assert.equal(one.body.deletion.deleted.erasedUsers, 1);
    const remainingOne = Number(await s.db.prepare(
      'SELECT count(*) AS n FROM users WHERE id IN (?,?)').bind(first.userId, second.userId).first('n'));
    assert.equal(remainingOne, 1);
    const two = await scan(target, company, nowMs + DAY, mod);
    assert.equal(two.status, 200, JSON.stringify(two.body));
    const remainingTwo = Number(await s.db.prepare(
      'SELECT count(*) AS n FROM users WHERE id IN (?,?)').bind(first.userId, second.userId).first('n'));
    assert.equal(remainingTwo, 0);
  } finally {
    Object.assign(limits, saved);
  }
});

test('erased users cannot be restored through direct update, SCIM or Entra sync, while a new IdP row is allowed', async (t) => {
  const mod = await loadModule();
  const nowMs = Date.now();
  const scimToken = 'rt-scim-token-' + crypto.randomUUID();
  const scimDigest = createHash('sha256').update('rt-user-restore:' + scimToken).digest('hex');
  const s = await site(t, 'rt-user-restore', {
    retention: { delete: true },
    scim: { provider: 'scim', keys: [{ digest: scimDigest, expiresAt: Date.now() + DAY }] },
    entraLinks: { 'ext-gone': 'rt-user-sync' },
  });
  const target = { db: s.db, ...(await adminSession(s)) };
  const company = { id: 'rt-user-restore', mode: 'demo', retention: { delete: true } };
  await insertOp(s.db, new Date(nowMs - 2 * DAY).toISOString(), 'retention.run');
  const { userId } = await seedExpiredUser(s, { id: 'rt-user-sync' });
  await s.db.prepare(`INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,created_at,updated_at)
    VALUES (?,'requester','keep erased row','d','other',1,1,'open','helpdesk',?,'',?,?)`)
    .bind(crypto.randomUUID(), userId, new Date(nowMs - 4000 * DAY).toISOString(), new Date(nowMs - 4000 * DAY).toISOString()).run();
  // Keep a SCIM row even though erasure normally deletes it, to verify SCIM refusal too.
  const scimId = 'rt-scim-restore';
  await s.db.prepare(`INSERT INTO surf_scim_users
    (id,user_id,user_name,external_id,created_at,updated_at)
    VALUES (?,?,?,?,?,?)`).bind(scimId, userId, 'gone@example.test', 'scim-ext', new Date().toISOString(), new Date().toISOString()).run();
  const result = await scan(target, company, nowMs, mod);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body.deletion));
  const erased = await s.db.prepare('SELECT * FROM users WHERE id=?').bind(userId).first();
  assert.equal(erased.name, '削除済みの利用者');
  assert.equal(await s.db.prepare('SELECT 1 FROM surf_scim_users WHERE user_id=?').bind(userId).first(), null);
  // Direct DB update is blocked by the trigger.
  await assert.rejects(
    s.db.prepare("UPDATE users SET active=1,issuer='urn:surf:local',subject=?,name='戻す',email='back@example.test' WHERE id=?")
      .bind(userId, userId).run(),
    /USER_ERASED/,
  );
  for (const change of ["active=1", "issuer='urn:surf:local'", "subject='other'", "name='戻す'", "email='back@example.test'",
    "job_title='担当'", "department='IT'", "manager_id='admin'", "role='admin'"]) {
    await assert.rejects(s.db.prepare(`UPDATE users SET ${change} WHERE id=?`).bind(userId).run(), /USER_ERASED/, change);
  }
  assert.equal((await s.db.prepare('SELECT active FROM users WHERE id=?').bind(userId).first()).active, 0);

  // SCIM update cannot restore an erased user (row kept for the direct test above is re-created erased).
  await s.db.prepare(`INSERT INTO surf_scim_users
    (id,user_id,user_name,external_id,created_at,updated_at)
    VALUES (?,?,?,?,?,?)`).bind(scimId, userId, 'gone@example.test', 'scim-ext', new Date().toISOString(), new Date().toISOString()).run();
  const scimBody = {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
    userName: 'gone@example.test', externalId: 'scim-ext', displayName: 'Restore', active: true,
    emails: [{ value: 'gone@example.test', primary: true }],
  };
  const scimRes = await fetch(s.origin + '/api/v1/scim/v2/Users/' + scimId, {
    method: 'PUT',
    headers: { authorization: 'Bearer ' + scimToken, 'content-type': 'application/scim+json' },
    body: JSON.stringify(scimBody),
  });
  assert.equal(scimRes.status, 409, await scimRes.clone().text());
  assert.equal((await s.db.prepare('SELECT active FROM users WHERE id=?').bind(userId).first()).active, 0);
  await s.db.prepare('DELETE FROM surf_scim_users WHERE id=?').bind(scimId).run();

  // Entra sync rejects the erased identity.
  const admin = await s.login('admin');
  const dry = await s.call('directory-sync/entra', admin, {
    company: 'rt-user-restore', revision: 1, dryRun: true,
    users: [{ externalId: 'ext-gone', active: true, department: null, managerExternalId: null }],
  });
  assert.equal(dry.status, 409, await dry.clone().text());
  assert.equal((await dry.json()).code, 'USER_ERASED');

  // A new person row with the same email is allowed (erased row has NULL email and a different issuer).
  const created = await s.call('users', admin, {
    name: '新しい利用者', email: 'new-local@example.test', department: 'IT', role: 'requester',
  });
  assert.equal(created.status, 201, await created.clone().text());
  const newId = (await created.json()).targetId;
  assert.notEqual(newId, userId);
  assert.equal((await s.db.prepare('SELECT 1 FROM users WHERE id=?').bind(newId).first()) !== null, true);
  // A new SCIM/IdP person with the same email and user name is also allowed.
  const scimCreated = await fetch(s.origin + '/api/v1/scim/v2/Users', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + scimToken, 'content-type': 'application/scim+json' },
    body: JSON.stringify({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: 'gone@example.test', displayName: 'New Person', active: true,
      emails: [{ value: userId + '@example.test', primary: true }],
    }),
  });
  assert.equal(scimCreated.status, 201, await scimCreated.clone().text());
  const scimCreatedId = (await scimCreated.json()).id;
  const newScimUserId = (await s.db.prepare('SELECT user_id FROM surf_scim_users WHERE id=?').bind(scimCreatedId).first()).user_id;
  assert.notEqual(newScimUserId, userId);
});

test('an empty cursor-past generic pass proceeds to the user stage instead of starving it', async (t) => {
  const mod = await loadModule();
  const nowMs = Date.now();
  const old = new Date(nowMs - 4000 * DAY).toISOString();
  const s = await site(t, 'rt-user-starve', { retention: { delete: true } });
  const target = { db: s.db, ...(await adminSession(s)) };
  const company = { id: 'rt-user-starve', mode: 'demo', retention: { delete: true } };
  await insertOp(s.db, new Date(nowMs - 2 * DAY).toISOString(), 'retention.run');
  const heldTicket = 'rt-starve-held-ticket';
  await s.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
     created_at,updated_at,resolved_at,kind)
    VALUES (?,'requester','held root','detail','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
    .bind(heldTicket, old, old, old).run();
  const event = await insertOp(s.db, new Date(nowMs).toISOString());
  await s.db.prepare(`INSERT INTO changes
    (id,ticket_id,owner_id,approver_id,reviewer_id,created_by,created_event_id,state,title,purpose,impact,risk,
     implementation_plan,test_plan,backout_plan,planned_start,planned_end,snapshot_hash,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    'rt-starve-change', heldTicket, 'agent', 'admin', 'platform-agent', 'service-owner', event, 'draft',
    't', 'p', 'i', 'low', 'plan', 'test', 'backout', old,
    new Date(nowMs + DAY).toISOString(), 'a'.repeat(64), old,
    new Date(nowMs).toISOString(),
  ).run();
  const { userId } = await seedExpiredUser(s, {
    id: 'rt-starve-user', old: new Date(nowMs - 4001 * DAY).toISOString(),
  });
  const limits = mod.RETENTION_DELETE_LIMITS;
  const saved = { ...limits };
  try {
    limits.dayRoots = 1;
    limits.dayRows = 100;
    limits.batchRoots = 100;
    limits.batchRows = 100;
    const first = await scan(target, company, nowMs, mod);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    // The held ticket uses up the day, but the first user still goes on the same day.
    assert.equal(await s.db.prepare('SELECT 1 FROM users WHERE id=?').bind(userId).first(), null);
    const second = await scan(target, company, nowMs + DAY, mod);
    assert.equal(second.body.deletion.failed, 0, JSON.stringify(second.body));
    assert.ok(await s.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(heldTicket).first());
  } finally {
    Object.assign(limits, saved);
  }
});

test('attached rows count against user batch and daily row limits and pause across days', async (t) => {
  const mod = await loadModule();
  const nowMs = Date.now();
  const s = await site(t, 'rt-user-attached', { retention: { delete: true } });
  const target = { db: s.db, ...(await adminSession(s)) };
  const company = { id: 'rt-user-attached', mode: 'demo', retention: { delete: true } };
  await insertOp(s.db, new Date(nowMs - 2 * DAY).toISOString(), 'retention.run');
  const groups = ['rt-att-g1', 'rt-att-g2', 'rt-att-g3'];
  for (const [index, group] of groups.entries()) {
    await s.db.prepare('INSERT INTO support_groups(id,name,active) VALUES (?,?,1)')
      .bind(group, 'attached ' + index).run();
  }
  const addUser = async (id, offset) => {
    const old = new Date(nowMs - (4001 + offset) * DAY).toISOString();
    await seedExpiredUser(s, { id, old });
    for (const group of groups.slice(0, 2)) {
      await s.db.prepare('INSERT INTO memberships(user_id,group_id) VALUES (?,?)')
        .bind(id, group).run();
    }
    await s.db.prepare(`INSERT INTO delivery_preferences
      (user_id,kind,email,slack,teams,version,updated_at)
      VALUES (?,'public_reply',1,0,0,1,?)`).bind(id, old).run();
  };
  await addUser('rt-attached-1', 1);
  await addUser('rt-attached-2', 2);
  const limits = mod.RETENTION_DELETE_LIMITS;
  const saved = { ...limits };
  try {
    limits.dayRows = 5;
    limits.dayRoots = 100;
    limits.batchRoots = 100;
    limits.batchRows = 100;
    const first = await scan(target, company, nowMs, mod);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.deletion.failed, 0);
    assert.equal(first.body.deletion.deleted.erasedUsers, 1);
    const remaining = () => s.db.prepare(
      'SELECT id FROM users WHERE id LIKE ? ORDER BY id').bind('rt-attached-%').all()
      .then((result) => result.results.map((row) => row.id));
    assert.equal((await remaining()).length, 1);
    const firstOps = (await s.db.prepare(
      "SELECT detail FROM operations WHERE action='retention.delete'").all()).results
      .map((row) => JSON.parse(row.detail));
    assert.equal(firstOps.find((detail) => Number(detail.erasedUsers) > 0)?.erasedUsers, 1);
    const second = await scan(target, company, nowMs + DAY, mod);
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.deletion.failed, 0);
    assert.deepEqual(await remaining(), []);
    assert.equal(Number(await s.db.prepare(
      "SELECT count(*) AS n FROM memberships WHERE user_id LIKE 'rt-attached-%'").first('n')), 0);
  } finally {
    Object.assign(limits, saved);
  }
});

test('first generic and user batches run even when the day time limit is already exceeded', async (t) => {
  const mod = await loadModule();
  const nowMs = Date.now();
  const s = await site(t, 'rt-user-time0', { retention: { delete: true } });
  const target = { db: s.db, ...(await adminSession(s)) };
  const company = { id: 'rt-user-time0', mode: 'demo', retention: { delete: true } };
  await insertOp(s.db, new Date(nowMs - 2 * DAY).toISOString(), 'retention.run');
  const old = new Date(nowMs - 4000 * DAY).toISOString();
  const ticketId = 'rt-time0-ticket';
  await s.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
     created_at,updated_at,resolved_at,kind)
    VALUES (?,'requester','time0','detail','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
    .bind(ticketId, old, old, old).run();
  const { userId } = await seedExpiredUser(s, { id: 'rt-time0-user', old });
  await s.db.prepare('UPDATE retention_state SET last_failed_at=? WHERE singleton=1').bind(old).run();
  const limits = mod.RETENTION_DELETE_LIMITS;
  const saved = { ...limits };
  try {
    limits.dayMs = 0;
    limits.dayRows = 1000;
    limits.dayRoots = 1000;
    limits.batchRows = 1000;
    limits.batchRoots = 1000;
    const first = await scan(target, company, nowMs, mod);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.deletion.failed, 0, JSON.stringify(first.body.deletion));
    assert.equal(first.body.deletion.deleted.ticket, 1);
    assert.equal(first.body.deletion.deleted.erasedUsers, 1);
    assert.equal(await s.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(ticketId).first(), null);
    // The user's row is still there, so the pass is not over and keeps the old failure.
    assert.ok(await s.db.prepare('SELECT 1 FROM users WHERE id=?').bind(userId).first());
    assert.equal((await s.db.prepare('SELECT last_failed_at FROM retention_state').first()).last_failed_at, old);
    let genericGone = true;
    let userGone = false;
    for (let day = 1; day <= 3 && !userGone; day += 1) {
      const result = await scan(target, company, nowMs + day * DAY, mod);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body.deletion));
      genericGone = genericGone
        && !(await s.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(ticketId).first());
      userGone = !(await s.db.prepare('SELECT 1 FROM users WHERE id=?').bind(userId).first());
    }
    assert.equal(genericGone, true);
    assert.equal(userGone, true);
    assert.equal((await s.db.prepare('SELECT last_failed_at FROM retention_state').first()).last_failed_at, null);
  } finally {
    Object.assign(limits, saved);
  }
});

test('a failing batch still yields one outcome under a zero time limit and other rows drain', async (t) => {
  const mod = await loadModule();
  const nowMs = Date.now();
  const s = await site(t, 'rt-user-time-fail', { retention: { delete: true } });
  const target = { db: s.db, ...(await adminSession(s)) };
  const company = { id: 'rt-user-time-fail', mode: 'demo', retention: { delete: true } };
  await insertOp(s.db, new Date(nowMs - 2 * DAY).toISOString(), 'retention.run');
  const insertTicket = (id, when) => s.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
     created_at,updated_at,resolved_at,kind)
    VALUES (?,'requester','time-fail','detail','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
    .bind(id, when, when, when).run();
  await insertTicket('rt-time-fail-ticket', new Date(nowMs - 4000 * DAY).toISOString());
  await insertTicket('rt-time-fail-ticket-good-1', new Date(nowMs - 3999 * DAY).toISOString());
  await insertTicket('rt-time-fail-ticket-good-2', new Date(nowMs - 3998 * DAY).toISOString());
  for (const [id, offset] of [
    ['rt-time-fail-user', 4000], ['rt-time-fail-user-good-1', 3999], ['rt-time-fail-user-good-2', 3998],
  ]) {
    await seedExpiredUser(s, { id, old: new Date(nowMs - offset * DAY).toISOString() });
  }
  await s.db.batch([
    s.db.prepare(`CREATE TRIGGER rt_time_fail_ticket BEFORE DELETE ON tickets
      WHEN OLD.id='rt-time-fail-ticket'
      BEGIN SELECT RAISE(ABORT, 'always fail ticket'); END`),
    s.db.prepare(`CREATE TRIGGER rt_time_fail_user BEFORE DELETE ON users
      WHEN OLD.id='rt-time-fail-user'
      BEGIN SELECT RAISE(ABORT, 'always fail user'); END`),
  ]);
  const limits = mod.RETENTION_DELETE_LIMITS;
  const saved = { ...limits };
  const previousError = console.error;
  console.error = () => {};
  try {
    limits.dayMs = 0;
    limits.dayRows = 1000;
    limits.dayRoots = 1000;
    limits.batchRows = 1000;
    limits.batchRoots = 1000;
    let failures = 0;
    for (let day = 0; day <= 4; day += 1) {
      const result = await scan(target, company, nowMs + day * DAY, mod);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.deletion.state, 'ran');
      failures += Number(result.body.deletion.failed ?? 0);
    }
    assert.ok(failures >= 1, 'permanent failures must be recorded');
    for (const id of ['rt-time-fail-ticket-good-1', 'rt-time-fail-ticket-good-2']) {
      assert.equal(await s.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(id).first(), null, id);
    }
    for (const id of ['rt-time-fail-user-good-1', 'rt-time-fail-user-good-2']) {
      assert.equal(await s.db.prepare('SELECT 1 FROM users WHERE id=?').bind(id).first(), null, id);
    }
    assert.ok(await s.db.prepare("SELECT 1 FROM tickets WHERE id='rt-time-fail-ticket'").first());
    assert.ok(await s.db.prepare("SELECT 1 FROM users WHERE id='rt-time-fail-user'").first());
  } finally {
    console.error = previousError;
    Object.assign(limits, saved);
  }
});

test('a single user larger than the daily row limits still runs when nothing was deleted yet', async (t) => {
  const mod = await loadModule();
  const nowMs = Date.now();
  const s = await site(t, 'rt-user-oversize', { retention: { delete: true } });
  const target = { db: s.db, ...(await adminSession(s)) };
  const company = { id: 'rt-user-oversize', mode: 'demo', retention: { delete: true } };
  await insertOp(s.db, new Date(nowMs - 2 * DAY).toISOString(), 'retention.run');
  const groups = Array.from({ length: 5 }, (_, index) => 'rt-over-g' + index);
  for (const [index, group] of groups.entries()) {
    await s.db.prepare('INSERT INTO support_groups(id,name,active) VALUES (?,?,1)')
      .bind(group, 'oversize ' + index).run();
  }
  const { userId } = await seedExpiredUser(s, {
    id: 'rt-oversize-user', old: new Date(nowMs - 4001 * DAY).toISOString(),
  });
  for (const group of groups) {
    await s.db.prepare('INSERT INTO memberships(user_id,group_id) VALUES (?,?)')
      .bind(userId, group).run();
  }
  const limits = mod.RETENTION_DELETE_LIMITS;
  const saved = { ...limits };
  try {
    limits.dayRows = 2;
    limits.dayRoots = 1;
    limits.batchRoots = 1;
    limits.batchRows = 2;
    const result = await scan(target, company, nowMs, mod);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.deletion.failed, 0);
    assert.equal(result.body.deletion.deleted.erasedUsers, 1);
    assert.equal(await s.db.prepare('SELECT 1 FROM users WHERE id=?').bind(userId).first(), null);
  } finally {
    Object.assign(limits, saved);
  }
});

test('a user with more rows than the daily limit does not wait for a day without other deletions', async (t) => {
  const mod = await loadModule();
  const nowMs = Date.now();
  const s = await site(t, 'rt-user-blocking', { retention: { delete: true } });
  const target = { db: s.db, ...(await adminSession(s)) };
  const company = { id: 'rt-user-blocking', mode: 'demo', retention: { delete: true } };
  await insertOp(s.db, new Date(nowMs - 2 * DAY).toISOString(), 'retention.run');
  const old = (days) => new Date(nowMs - days * DAY).toISOString();
  await s.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
     created_at,updated_at,resolved_at,kind)
    VALUES ('rt-blocking-ticket','requester','t','d','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
    .bind(old(4000), old(4000), old(4000)).run();
  const { userId } = await seedExpiredUser(s, { id: 'rt-blocking-large', old: old(4002) });
  for (let index = 0; index < 20; index += 1) {
    await s.db.batch([
      s.db.prepare('INSERT INTO support_groups(id,name,active) VALUES (?,?,1)').bind('rt-block-g' + index, 'blocking ' + index),
      s.db.prepare('INSERT INTO memberships(user_id,group_id) VALUES (?,?)').bind(userId, 'rt-block-g' + index),
    ]);
  }
  const limits = mod.RETENTION_DELETE_LIMITS;
  const saved = { ...limits };
  try {
    limits.dayRows = 20;
    const result = await scan(target, company, nowMs, mod);
    assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body));
    assert.equal(result.body.deletion.deleted.ticket, 1);
    assert.equal(result.body.deletion.deleted.erasedUsers, 1);
    // Also when the other kinds use up the whole day.
    for (const [day, name, value] of [[1, 'dayRows', 1], [2, 'dayRoots', 1]]) {
      Object.assign(limits, saved, { [name]: value });
      const id = 'rt-blocking-day' + day;
      await s.db.prepare(`INSERT INTO tickets
        (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
         created_at,updated_at,resolved_at,kind)
        VALUES (?,'requester','t','d','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
        .bind(id, old(4000), old(4000), old(4000)).run();
      await seedExpiredUser(s, { id: id + '-user', old: old(4000) });
      const full = await scan(target, company, nowMs + day * DAY, mod);
      assert.equal(full.body.deletion.failed, 0, JSON.stringify(full.body));
      assert.equal(full.body.deletion.deleted.ticket, 1, name);
      assert.equal(full.body.deletion.deleted.erasedUsers, 1, name);
    }
  } finally {
    Object.assign(limits, saved);
  }
});
