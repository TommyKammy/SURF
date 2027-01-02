import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { start } from '../local/runtime.mjs';
import { restoreBackup } from '../local/restore.mjs';
import { withPersistence } from '../local/backup-snapshot.mjs';
import { applyAccessApply, exportAccessLedger, planAccessApply } from '../local/restore-access.mjs';
import { digestJson } from '../local/backup-common.mjs';
import { seedSource, backupWithUser, deleteSourceUser, DAY } from './retention-restore-helpers.mjs';

test('an access ledger is not written from an unreadable record of deleted cutoffs', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-record');
  const out = join(fixture.dir, 'ledger-record.json');
  const write = () => exportAccessLedger({ source: fixture.source, out, company: fixture.config.id });
  for (const value of ['', '[]', '{broken']) {
    await withPersistence(fixture.source, {}, ({ db }) =>
      db.prepare('UPDATE retention_state SET deleted_cutoffs=?').bind(value).run());
    await assert.rejects(write(), (error) => error.code === 'LEDGER_FORMAT', value);
  }
  await withPersistence(fixture.source, {}, ({ db }) => db.prepare('DELETE FROM retention_state').run());
  await assert.rejects(write(), (error) => error.code === 'LEDGER_FORMAT');
  await withPersistence(fixture.source, {}, ({ db }) =>
    db.prepare('ALTER TABLE retention_state DROP COLUMN deleted_cutoffs').run());
  await assert.rejects(write(), (error) => error.code === 'LEDGER_FORMAT');
});

test('a restored user absent from a newer ledger is anonymized and then erased at startup', async (t) => {
  const id = 'rt-restore-absent';
  const userId = 'rt-restore-absent-user';
  const fixture = await backupWithUser(t, id, userId);
  await deleteSourceUser(fixture.source, userId);
  // Someone else took over the login link of the deleted person.
  await withPersistence(fixture.source, {}, async ({ db }) => {
    await db.prepare("UPDATE users SET subject=? WHERE id='manager'").bind(userId).run();
  });
  const laterLedger = join(fixture.dir, 'ledger-gone.json');
  await exportAccessLedger({ source: fixture.source, out: laterLedger, company: id });
  const target = join(fixture.dir, 'restored-absent');
  await restoreBackup({ backup: fixture.backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: laterLedger, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  const applied = await applyAccessApply({ ...options, confirm: plan.plan_sha256 });
  assert.equal(applied.ok, true);
  const row = await withPersistence(data, {}, async ({ db }) => db.prepare(`SELECT
    active,name,email,job_title,department,manager_id,issuer,subject FROM users WHERE id=?`)
    .bind(userId).first());
  assert.deepEqual(row, {
    active: 0, name: '削除済みの利用者', email: null, job_title: null,
    department: null, manager_id: null, issuer: 'urn:surf:deleted', subject: userId,
  });
  assert.equal(await withPersistence(data, {}, async ({ db }) => db.prepare(
    "SELECT subject FROM users WHERE id='manager'").first('subject')), userId);
  const ended = await withPersistence(data, {}, async ({ db }) => db.prepare(
    "SELECT ended_at FROM retention_ends WHERE table_name='users' AND target_id=?",
  ).bind(userId).first());
  assert.equal(ended?.ended_at, '1970-01-01T00:00:00.000Z');
  const app = await start({ persist: data, company: fixture.config, environment: 'development' });
  try {
    assert.equal(await app.db.prepare('SELECT 1 FROM users WHERE id=?').bind(userId).first(), null);
    assert.equal(await app.db.prepare(
      'SELECT 1 FROM retention_ends WHERE table_name=? AND target_id=?').bind('users', userId).first(), null);
  } finally {
    await app.mf.dispose();
  }
});

test('the synchronized copy of an erased person is removed when the ledger is applied', async (t) => {
  const id = 'rt-restore-scim-erased';
  const at = new Date(Date.now() - 4000 * DAY).toISOString();
  const people = { gone: 'rt-scim-gone', shell: 'rt-scim-shell', stays: 'rt-scim-stays' };
  const scim = { provider: 'scim', keys: [{ digest: 'a'.repeat(64), expiresAt: Date.now() + DAY }] };
  const fixture = await seedSource(t, id, { scim }, async (app) => {
    await app.db.prepare(`INSERT INTO surf_scim_groups(id,display_name,external_id,created_at,updated_at)
      VALUES ('rt-scim-group','group',NULL,?,?)`).bind(at, at).run();
    for (const person of Object.values(people)) {
      await app.db.batch([
        app.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,active,version,updated_at)
          VALUES (?,'urn:surf:local',?,?,'requester',1,1,?)`).bind(person, person, '氏名 ' + person, at),
        app.db.prepare(`INSERT INTO surf_scim_users(id,user_id,user_name,external_id,formatted_name,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?)`).bind('scim-' + person, person, person, 'ext-' + person, '氏名 ' + person, at, at),
        app.db.prepare('INSERT INTO surf_scim_group_members(group_id,scim_user_id) VALUES (?,?)')
          .bind('rt-scim-group', 'scim-' + person),
      ]);
    }
  });
  await withPersistence(fixture.source, {}, async ({ db }) => {
    await db.batch([people.gone, people.shell].flatMap((person) => [
      db.prepare('DELETE FROM surf_scim_group_members WHERE scim_user_id=?').bind('scim-' + person),
      db.prepare('DELETE FROM surf_scim_users WHERE user_id=?').bind(person),
    ]));
    // One is still referenced, so only the emptied row stays; the value is reused.
    await db.prepare(`UPDATE users SET active=0,name='削除済みの利用者',email=NULL,issuer='urn:surf:deleted',subject=id
      WHERE id=?`).bind(people.shell).run();
    await db.prepare('UPDATE surf_scim_users SET external_id=? WHERE user_id=?')
      .bind('ext-' + people.gone, people.stays).run();
  });
  await deleteSourceUser(fixture.source, people.gone);
  const ledger = join(fixture.dir, 'ledger-scim.json');
  await exportAccessLedger({ source: fixture.source, out: ledger, company: id });
  const target = join(fixture.dir, 'restored-scim');
  await restoreBackup({ backup: fixture.backup, target });
  const options = { data: join(target, 'data'), ledger, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  assert.equal(plan.counts.scim_users_erased, 2);
  assert.equal((await applyAccessApply({ ...options, confirm: plan.plan_sha256 })).ok, true);
  // Checked before any startup, so this also holds with deletion disabled.
  await withPersistence(options.data, {}, async ({ db }) => {
    assert.deepEqual((await db.prepare('SELECT user_id,external_id FROM surf_scim_users').all()).results
      .map((row) => ({ ...row })), [{ user_id: people.stays, external_id: 'ext-' + people.gone }]);
    assert.deepEqual((await db.prepare('SELECT scim_user_id FROM surf_scim_group_members').all()).results
      .map((row) => row.scim_user_id), ['scim-' + people.stays]);
  });
});

test('an older ledger without identity columns only deactivates a restored user absent from it', async (t) => {
  const id = 'rt-restore-old-ledger';
  const userId = 'rt-restore-old-ledger-user';
  const fixture = await backupWithUser(t, id, userId);
  await deleteSourceUser(fixture.source, userId);
  const laterLedger = join(fixture.dir, 'ledger-old-format.json');
  await exportAccessLedger({ source: fixture.source, out: laterLedger, company: id });
  const ledger = JSON.parse(await readFile(laterLedger, 'utf8'));
  ledger.tables.users.columns = ledger.tables.users.columns
    .filter((column) => column !== 'issuer' && column !== 'subject');
  for (const row of ledger.tables.users.rows) {
    delete row.issuer;
    delete row.subject;
  }
  delete ledger.sha256;
  ledger.sha256 = digestJson(ledger);
  await writeFile(laterLedger, JSON.stringify(ledger, null, 2) + '\n');
  const target = join(fixture.dir, 'restored-old-ledger');
  await restoreBackup({ backup: fixture.backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: laterLedger, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  const applied = await applyAccessApply({ ...options, confirm: plan.plan_sha256 });
  assert.equal(applied.ok, true);
  const row = await withPersistence(data, {}, async ({ db }) => db.prepare(`SELECT
    active,name,email,job_title,department,manager_id,issuer,subject FROM users WHERE id=?`)
    .bind(userId).first());
  assert.deepEqual(row, {
    active: 0, name: '消す前の名前', email: userId + '@example.test', job_title: '担当',
    department: 'IT', manager_id: 'admin', issuer: 'urn:surf:local', subject: userId,
  });
  const ended = await withPersistence(data, {}, async ({ db }) => db.prepare(
    "SELECT ended_at FROM retention_ends WHERE table_name='users' AND target_id=?",
  ).bind(userId).first());
  assert.ok(ended?.ended_at);
  assert.notEqual(ended.ended_at, '1970-01-01T00:00:00.000Z');
});

test('restore apply creates retention_ends with the erased date on an old backup without that table', async (t) => {
  const id = 'rt-restore-no-ends';
  const userId = 'rt-restore-no-ends-user';
  const fixture = await backupWithUser(t, id, userId);
  await deleteSourceUser(fixture.source, userId);
  const laterLedger = join(fixture.dir, 'ledger-no-ends.json');
  await exportAccessLedger({ source: fixture.source, out: laterLedger, company: id });
  const target = join(fixture.dir, 'restored-no-ends');
  await restoreBackup({ backup: fixture.backup, target });
  const data = join(target, 'data');
  await withPersistence(data, {}, async ({ db }) => {
    await db.prepare('DROP TABLE retention_ends').run();
  });
  const options = { data, ledger: laterLedger, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  const applied = await applyAccessApply({ ...options, confirm: plan.plan_sha256 });
  assert.equal(applied.ok, true);
  const row = await withPersistence(data, {}, async ({ db }) => ({
    user: await db.prepare('SELECT active,name,issuer FROM users WHERE id=?').bind(userId).first(),
    ended: await db.prepare(
      "SELECT ended_at FROM retention_ends WHERE table_name='users' AND target_id=?",
    ).bind(userId).first(),
  }));
  assert.deepEqual(row.user, { active: 0, name: '削除済みの利用者', issuer: 'urn:surf:deleted' });
  assert.equal(row.ended?.ended_at, '1970-01-01T00:00:00.000Z');
});
