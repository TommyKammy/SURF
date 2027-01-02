import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../local/runtime.mjs';
import { createBackup } from '../local/backup.mjs';
import { restoreBackup } from '../local/restore.mjs';
import { withPersistence } from '../local/backup-snapshot.mjs';
import { runRestoreRetentionDeletion } from '../dist/index.js';
import { applyAccessApply, exportAccessLedger, planAccessApply } from '../local/restore-access.mjs';
import { companyOptions } from '../local/company.mjs';
import { digestJson } from '../local/backup-common.mjs';
import { writeFile } from 'node:fs/promises';

const DAY = 86_400_000;
const OLD = '2019-01-01T00:00:00.000Z';

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'surf-retention-restore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function companyConfig(id, extra = {}) {
  return {
    id, mode: 'demo',
    scheduler: { keys: [{ digest: 'a'.repeat(64), expiresAt: Date.now() + 30 * DAY }] },
    retention: { delete: true },
    ...extra,
  };
}

async function seedSource(t, id, extra = {}, prepare = null) {
  const dir = await tempDir(t);
  const source = join(dir, 'source');
  const config = companyConfig(id, extra);
  const app = await start({ persist: source, company: config, environment: 'development' });
  if (prepare) await prepare(app);
  const ticketId = 'rt-restore-ticket';
  const attachmentId = 'rt-restore-attachment';
  const objectKey = 'approved/ticket/' + ticketId + '/' + attachmentId;
  const stagingKey = 'quarantine/ticket/' + ticketId + '/' + attachmentId;
  const bytes = new TextEncoder().encode('expired attachment body');
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    .map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const bucket = await app.mf.getR2Bucket('ATTACHMENTS');
  await bucket.put(objectKey, bytes);
  await app.db.batch([
    app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
       created_at,updated_at,resolved_at,kind)
      VALUES (?,'requester','expired ticket','detail','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
      .bind(ticketId, OLD, OLD, OLD),
    app.db.prepare(`INSERT INTO attachments
      (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,
       staging_key,object_key,inspected_sha256,inspected_size,scanner,created_at,inspected_at,promoted_at,version)
      VALUES (?,'ticket',?,'admin','file.txt','text/plain',?,?,'public','approved',?,?,?,?,'test',?,?,?,1)`)
      .bind(attachmentId, ticketId, bytes.length, digest, stagingKey, objectKey, digest, bytes.length, OLD, OLD, OLD),
  ]);
  const backup = join(dir, 'backup');
  const ledger = join(dir, 'ledger.json');
  await createBackup({ source, destination: backup, label: 'retention restore' });
  await exportAccessLedger({ source, out: ledger, company: id });
  await app.mf.dispose();
  return { dir, source, backup, ledger, config, ticketId, objectKey };
}

async function restoreAndApply(fixture) {
  const target = join(fixture.dir, 'restored');
  await restoreBackup({ backup: fixture.backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: fixture.ledger, actor: 'admin', company: fixture.config.id };
  const plan = await planAccessApply(options);
  await applyAccessApply({ ...options, confirm: plan.plan_sha256 });
  return { target, data };
}

async function readState(data) {
  return withPersistence(data, {}, async ({ db }) => {
    const state = await db.prepare('SELECT restore_pending, clock_blocked_at FROM retention_state WHERE singleton=1').first();
    const ticket = await db.prepare('SELECT 1 FROM tickets WHERE id=?').bind('rt-restore-ticket').first();
    const filesTable = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='retention_files'").first();
    const files = filesTable ? await db.prepare('SELECT count(*) AS n FROM retention_files').first() : { n: 0 };
    const ops = (await db.prepare("SELECT actor_id,detail FROM operations WHERE action='retention.delete'").all()).results;
    return { state, ticket, files: Number(files.n), ops };
  });
}

test('restore apply sets restore_pending and startup deletes expired data and R2 objects without a new entrypoint', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-start');
  const { data } = await restoreAndApply(fixture);
  const afterApply = await readState(data);
  assert.equal(Number(afterApply.state.restore_pending), 1);
  assert.ok(afterApply.ticket);
  assert.equal(afterApply.ops.length, 0);

  const app = await start({ persist: data, company: fixture.config, environment: 'development' });
  t.after(() => app.mf.dispose());
  const state = await app.db.prepare('SELECT restore_pending, clock_blocked_at FROM retention_state WHERE singleton=1').first();
  assert.equal(Number(state.restore_pending), 0);
  assert.equal(state.clock_blocked_at, null);
  assert.equal(await app.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(fixture.ticketId).first(), null);
  assert.equal(await app.db.prepare('SELECT 1 FROM attachments WHERE target_id=?').bind(fixture.ticketId).first(), null);
  assert.equal(Number((await app.db.prepare('SELECT count(*) AS n FROM retention_files').first()).n), 0);
  const bucket = await app.mf.getR2Bucket('ATTACHMENTS');
  assert.equal(await bucket.get(fixture.objectKey), null);
  const ops = (await app.db.prepare("SELECT actor_id,detail FROM operations WHERE action='retention.delete'").all()).results;
  assert.ok(ops.length >= 1);
  assert.ok(ops.every((row) => row.actor_id === 'system-scheduler'));
  assert.ok(ops.some((row) => Number(JSON.parse(row.detail).ticket) >= 1));
  assert.equal(ops.some((row) => Object.hasOwn(JSON.parse(row.detail), 'temporary')), false);
  // No retention.run was invented for the restore pass.
  assert.equal(await app.db.prepare("SELECT 1 FROM operations WHERE action='retention.run'").first(), null);
});

test('restore startup leaves the marker when deletion is disabled and deletes afterwards', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-off');
  const { data } = await restoreAndApply(fixture);
  const off = await start({
    persist: data,
    company: { ...fixture.config, retention: { delete: false } },
    environment: 'development',
  });
  try {
    const state = await off.db.prepare('SELECT restore_pending FROM retention_state WHERE singleton=1').first();
    assert.equal(Number(state.restore_pending), 1);
    assert.ok(await off.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(fixture.ticketId).first());
  } finally {
    await off.mf.dispose();
  }
  const on = await start({ persist: data, company: fixture.config, environment: 'development' });
  try {
    const state = await on.db.prepare('SELECT restore_pending FROM retention_state WHERE singleton=1').first();
    assert.equal(Number(state.restore_pending), 0);
    assert.equal(await on.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(fixture.ticketId).first(), null);
  } finally {
    await on.mf.dispose();
  }
});

test('clock-blocked restore stops startup with clockConfirmed guidance, then resumes after confirmation', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-clock');
  const { data } = await restoreAndApply(fixture);
  const blockedAt = new Date(Date.now() - 2 * DAY).toISOString();
  await withPersistence(data, {}, async ({ db }) => {
    await db.prepare(`UPDATE retention_state SET clock_blocked_at=? WHERE singleton=1`).bind(blockedAt).run();
  });
  await assert.rejects(
    start({ persist: data, company: fixture.config, environment: 'development' }),
    /clockConfirmed/,
  );
  const blocked = await readState(data);
  assert.equal(Number(blocked.state.restore_pending), 1);
  assert.ok(blocked.state.clock_blocked_at);
  assert.ok(blocked.ticket);
  // Confirm the blocked day (JST) to proceed.
  const jstDay = new Date(Date.parse(blockedAt) + 9 * 3_600_000).toISOString().slice(0, 10);
  const app = await start({
    persist: data,
    company: { ...fixture.config, retention: { delete: true, clockConfirmed: jstDay } },
    environment: 'development',
  });
  try {
    const state = await app.db.prepare('SELECT restore_pending, clock_blocked_at FROM retention_state WHERE singleton=1').first();
    assert.equal(Number(state.restore_pending), 0);
    assert.equal(state.clock_blocked_at, null);
    assert.equal(await app.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(fixture.ticketId).first(), null);
  } finally {
    await app.mf.dispose();
  }
});

test('restore apply handles an old backup without the retention state table', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-old');
  const target = join(fixture.dir, 'old-restored');
  await restoreBackup({ backup: fixture.backup, target });
  const data = join(target, 'data');
  // Simulate a backup taken before migration 0079: no retention tables and no ledger row.
  await withPersistence(data, {}, async ({ db }) => {
    await db.batch([
      db.prepare('DROP TABLE IF EXISTS retention_state'),
      db.prepare('DROP TABLE IF EXISTS retention_erased'),
      db.prepare('DROP TABLE IF EXISTS retention_files'),
      db.prepare('DROP TABLE IF EXISTS retention_expired'),
      db.prepare('DROP TABLE IF EXISTS retention_checks'),
      db.prepare("DELETE FROM local_migrations WHERE version IN ('0079_retention_delete.sql','0080_retention_user_erase.sql')"),
    ]);
  });
  const options = { data, ledger: fixture.ledger, actor: 'admin', company: fixture.config.id };
  const plan = await planAccessApply(options);
  await applyAccessApply({ ...options, confirm: plan.plan_sha256 });
  const afterApply = await readState(data);
  assert.equal(Number(afterApply.state.restore_pending), 1);
  // The migration keeps the table that the restore made, so both must have the same columns.
  const columns = (path) => withPersistence(path, {}, async ({ db }) =>
    (await db.prepare('PRAGMA table_info(retention_state)').all()).results
      .map(({ name, type, notnull, dflt_value: value, pk }) => [name, type, notnull, value, pk]));
  assert.deepEqual(await columns(data), await columns(fixture.source));
  const app = await start({ persist: data, company: fixture.config, environment: 'development' });
  try {
    const state = await app.db.prepare('SELECT restore_pending FROM retention_state WHERE singleton=1').first();
    assert.equal(Number(state.restore_pending), 0);
    assert.equal(await app.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(fixture.ticketId).first(), null);
  } finally {
    await app.mf.dispose();
  }
});

test('erased users in a restored backup cannot be reactivated by an older ledger', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-erased');
  const erasedId = 'rt-restore-erased-user';
  const old = new Date(Date.now() - 4000 * DAY).toISOString();
  const sourceData = fixture.source;
  await withPersistence(sourceData, {}, async ({ db }) => {
    await db.batch([
      db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,email,job_title,active,manager_id,version,updated_at)
        VALUES (?,'urn:surf:local',?,'消す利用者','agent','IT','erased@example.test','担当',1,'admin',1,?)`)
        .bind(erasedId, erasedId, old),
      db.prepare(`UPDATE users SET name='削除済みの利用者',email=NULL,job_title=NULL,department=NULL,
        manager_id=NULL,issuer='urn:surf:deleted',subject=id,active=0,version=version+1,updated_at=? WHERE id=?`)
        .bind(old, erasedId),
      db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('users',?,?)`).bind(erasedId, old),
    ]);
  });
  const backupAfter = join(fixture.dir, 'backup-after');
  await createBackup({ source: sourceData, destination: backupAfter, label: 'after erase' });
  // A matching post-erasure ledger applies cleanly and keeps the erased row.
  const matchingLedger = join(fixture.dir, 'ledger-matching.json');
  await exportAccessLedger({ source: sourceData, out: matchingLedger, company: fixture.config.id });
  const matchingTarget = join(fixture.dir, 'restored-matching');
  await restoreBackup({ backup: backupAfter, target: matchingTarget });
  const matchingOptions = {
    data: join(matchingTarget, 'data'), ledger: matchingLedger, actor: 'admin', company: fixture.config.id,
  };
  const matchingPlan = await planAccessApply(matchingOptions);
  const matchingApplied = await applyAccessApply({ ...matchingOptions, confirm: matchingPlan.plan_sha256 });
  assert.equal(matchingApplied.ok, true);
  const matchingRow = await withPersistence(join(matchingTarget, 'data'), {}, async ({ db }) =>
    db.prepare('SELECT active,issuer,name FROM users WHERE id=?').bind(erasedId).first());
  assert.deepEqual(matchingRow, { active: 0, issuer: 'urn:surf:deleted', name: '削除済みの利用者' });
  const ledgerPath = join(fixture.dir, 'ledger-reactivating.json');
  await exportAccessLedger({ source: sourceData, out: ledgerPath, company: fixture.config.id });
  const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'));
  const row = ledger.tables.users.rows.find((entry) => entry.id === erasedId);
  assert.ok(row);
  Object.assign(row, {
    active: 1, role: 'agent', department: 'IT', manager_id: 'admin',
    issuer: 'urn:surf:local', subject: erasedId,
  });
  delete ledger.sha256;
  ledger.sha256 = digestJson(ledger);
  await writeFile(ledgerPath, JSON.stringify(ledger, null, 2) + '\n');
  const target = join(fixture.dir, 'restored-erased');
  await restoreBackup({ backup: backupAfter, target });
  const data = join(target, 'data');
  const options = { data, ledger: ledgerPath, actor: 'admin', company: fixture.config.id };
  const plan = await planAccessApply(options);
  await assert.rejects(
    applyAccessApply({ ...options, confirm: plan.plan_sha256 }),
    (error) => error.name === 'BackupError' && error.code === 'USER_ERASED',
  );
  const restoredRow = await withPersistence(data, {}, async ({ db }) =>
    db.prepare('SELECT active,issuer,name,email FROM users WHERE id=?').bind(erasedId).first());
  assert.equal(restoredRow.active, 0);
  assert.equal(restoredRow.issuer, 'urn:surf:deleted');
  assert.equal(restoredRow.name, '削除済みの利用者');
  assert.equal(restoredRow.email, null);
});

test('a person erased after the backup does not come back with their name', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-name');
  const ids = ['rt-restore-kept', 'rt-restore-gone'];
  const recent = new Date(Date.now() - DAY).toISOString();
  const eraseRow = (db, id) => db.prepare(`UPDATE users SET name='削除済みの利用者',email=NULL,job_title=NULL,
    department=NULL,manager_id=NULL,issuer='urn:surf:deleted',subject=id,version=version+1 WHERE id=?`).bind(id);
  await withPersistence(fixture.source, {}, async ({ db }) => {
    for (const id of ids) {
      await db.batch([
        db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,email,job_title,active,manager_id,version)
          VALUES (?,'urn:surf:local',?,'復元前の氏名','agent','IT',?,'担当',0,'admin',1)`).bind(id, id, id + '@example.test'),
        db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('users',?,?)`).bind(id, recent),
        db.prepare(`INSERT OR REPLACE INTO delivery_destinations(user_id,channel,address,active,updated_at)
          VALUES (?,'email',?,0,?)`).bind(id, id + '@example.test', recent),
        db.prepare('INSERT INTO surf_entra_bindings(external_id,user_id) VALUES (?,?)').bind('ext-' + id, id),
      ]);
    }
    await db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,created_at,updated_at,kind)
      VALUES ('rt-restore-open',?,'open ticket','detail','other',1,1,'open','helpdesk','admin','',?,?,'incident')`)
      .bind(ids[0], recent, recent).run();
  });
  const before = join(fixture.dir, 'backup-before');
  await createBackup({ source: fixture.source, destination: before, label: 'before erase' });
  await withPersistence(fixture.source, {}, async ({ db }) => {
    await db.batch(ids.flatMap((id) => [
      eraseRow(db, id),
      db.prepare('DELETE FROM catalog_managers WHERE user_id=?').bind(id),
      db.prepare('DELETE FROM delivery_destinations WHERE user_id=?').bind(id),
      db.prepare('DELETE FROM surf_entra_bindings WHERE user_id=?').bind(id),
    ]));
  });
  const after = join(fixture.dir, 'backup-erased');
  await createBackup({ source: fixture.source, destination: after, label: 'after erase' });
  const ledger = join(fixture.dir, 'ledger-erased.json');
  await exportAccessLedger({ source: fixture.source, out: ledger, company: fixture.config.id });
  await withPersistence(fixture.source, {}, ({ db }) => db.prepare('DELETE FROM users WHERE id=?').bind(ids[1]).run());
  const laterLedger = join(fixture.dir, 'ledger-gone.json');
  await exportAccessLedger({ source: fixture.source, out: laterLedger, company: fixture.config.id });

  const restored = await restoreAndApply({ ...fixture, backup: before, ledger });
  const names = await withPersistence(restored.data, {}, async ({ db }) =>
    (await db.prepare(`SELECT id,name,email,job_title,active,issuer FROM users
      WHERE id LIKE 'rt-restore-%' ORDER BY id`).all()).results);
  assert.equal(names.length, 2);
  for (const row of names) {
    assert.deepEqual([row.name, row.email, row.job_title, row.active, row.issuer],
      ['削除済みの利用者', null, null, 0, 'urn:surf:deleted']);
  }
  await withPersistence(restored.data, {}, async ({ db }) => {
    for (const table of ['delivery_destinations', 'delivery_preferences', 'surf_entra_bindings']) {
      assert.equal(await db.prepare(`SELECT 1 FROM ${table} WHERE user_id LIKE 'rt-restore-%'`).first(), null, table);
    }
  });
  const app = await start({ persist: restored.data, company: fixture.config, environment: 'development' });
  try {
    const left = (await app.db.prepare(`SELECT u.id,u.name,e.user_id AS erased FROM users u
      LEFT JOIN retention_erased e ON e.user_id=u.id WHERE u.id LIKE 'rt-restore-%'`).all()).results;
    assert.deepEqual(left, [{ id: ids[0], name: '削除済みの利用者', erased: ids[0] }]);
    assert.equal(await app.db.prepare("SELECT 1 FROM delivery_destinations WHERE user_id LIKE 'rt-restore-%'").first(), null);
  } finally {
    await app.mf.dispose();
  }

  // An erased row that was removed after the backup does not stop the restore.
  const goneTarget = join(fixture.dir, 'gone');
  await restoreBackup({ backup: after, target: goneTarget });
  const options = { data: join(goneTarget, 'data'), ledger: laterLedger, actor: 'admin', company: fixture.config.id };
  const plan = await planAccessApply(options);
  assert.equal((await applyAccessApply({ ...options, confirm: plan.plan_sha256 })).ok, true);
});

test('applying the ledger to an older backup keeps a move that waits for a decision when its holder was erased', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-move');
  const ids = ['rt-restore-kept', 'rt-restore-gone'];
  const recent = new Date(Date.now() - DAY).toISOString();
  const first = await readFile(new URL('../local/asset-review.sql', import.meta.url), 'utf8');
  const original = /CREATE TRIGGER surf_move_on_directory[\s\S]*?\nEND;/.exec(first)[0];
  await withPersistence(fixture.source, {}, async ({ db }) => {
    // The trigger as it was before retention deletion.
    await db.batch([db.prepare('DROP TRIGGER surf_move_on_directory'), db.prepare(original)]);
    for (const id of ids) {
      await db.batch([
        db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,version)
          VALUES (?,'urn:surf:local',?,'復元前の氏名','requester','IT',0,1)`).bind(id, id),
        db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,assigned_user_id,location,created_at,updated_at)
          VALUES (?,?,?,'device','in_use','helpdesk',?,'東京',?,?)`).bind('pc-' + id, id.toUpperCase(), id, id, recent, recent),
        db.prepare("INSERT INTO surf_equipment(asset_id,kind,product,department) VALUES (?,'pc','PC','IT')").bind('pc-' + id),
        db.prepare(`INSERT INTO surf_moves(asset,before_values,proposed,created,source)
          VALUES (?,'{}','{}',?,'manual')`).bind('pc-' + id, recent),
      ]);
    }
  });
  const backup = join(fixture.dir, 'backup-moves');
  await createBackup({ source: fixture.source, destination: backup, label: 'before erase' });
  await withPersistence(fixture.source, {}, async ({ db }) => {
    await db.batch([
      db.prepare(`UPDATE users SET name='削除済みの利用者',email=NULL,job_title=NULL,department=NULL,
        manager_id=NULL,issuer='urn:surf:deleted',subject=id,version=version+1 WHERE id=?`).bind(ids[0]),
      db.prepare('UPDATE assets SET assigned_user_id=NULL WHERE id=?').bind('pc-' + ids[1]),
      db.prepare('DELETE FROM catalog_managers WHERE user_id=?').bind(ids[1]),
    ]);
  });
  await deleteSourceUser(fixture.source, ids[1]);
  const ledger = join(fixture.dir, 'ledger-moves.json');
  await exportAccessLedger({ source: fixture.source, out: ledger, company: fixture.config.id });
  const restored = await restoreAndApply({ ...fixture, backup, ledger });
  await withPersistence(restored.data, {}, async ({ db }) => {
    const people = (await db.prepare(`SELECT department,issuer FROM users
      WHERE id LIKE 'rt-restore-%'`).all()).results;
    assert.deepEqual(people, ids.map(() => ({ department: null, issuer: 'urn:surf:deleted' })));
    const moves = (await db.prepare('SELECT asset,source,state FROM surf_moves ORDER BY asset').all()).results;
    assert.deepEqual(moves, ids.map((id) => ({ asset: 'pc-' + id, source: 'manual', state: 'pending' }))
      .sort((a, b) => a.asset < b.asset ? -1 : 1));
  });
});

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

test('a row turned on and off again after the backup counts from the later day', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-ended');
  const day = (by) => new Date(Date.now() + by * DAY).toISOString();
  const rows = [['users', 'rt-ended-user'], ['support_groups', 'rt-ended-group'],
    ['report_recipients', 'manager'], ['delivery_destinations', 'manager:slack']];
  const setEnd = (at) => withPersistence(fixture.source, {}, ({ db }) => db.batch(rows.map(([table, id]) =>
    db.prepare('UPDATE retention_ends SET ended_at=? WHERE table_name=? AND target_id=?').bind(at, table, id))));
  await withPersistence(fixture.source, {}, ({ db }) => db.batch([
    db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,version)
      VALUES ('rt-ended-user','urn:surf:local','rt-ended-user','n','requester','IT',0,1)`),
    db.prepare("INSERT INTO support_groups(id,name,active) VALUES ('rt-ended-group','rt ended',0)"),
    db.prepare(`INSERT INTO report_recipients(user_id,active,version,updated_by,created_at,updated_at)
      VALUES ('manager',0,1,'admin',?,?)`).bind(day(-40), day(-40)),
    db.prepare("UPDATE delivery_destinations SET active=0 WHERE user_id='manager' AND channel='slack'"),
  ]));
  await setEnd(day(-4000));
  const backup = join(fixture.dir, 'backup-ended');
  await createBackup({ source: fixture.source, destination: backup, label: 'before' });
  const later = day(-1);
  await setEnd(later);
  const ledger = join(fixture.dir, 'ledger-ended.json');
  await exportAccessLedger({ source: fixture.source, out: ledger, company: fixture.config.id });
  const ends = async (data) => withPersistence(data, {}, async ({ db }) => Promise.all(rows.map(([table, id]) =>
    db.prepare('SELECT ended_at FROM retention_ends WHERE table_name=? AND target_id=?').bind(table, id).first('ended_at'))));
  assert.deepEqual(await ends((await restoreAndApply({ ...fixture, backup, ledger })).data), rows.map(() => later));

  // A ledger without the days: its own time, never the older day of the backup.
  const raw = JSON.parse(await readFile(ledger, 'utf8'));
  delete raw.retention.ended;
  delete raw.sha256;
  raw.sha256 = digestJson(raw);
  const plain = join(fixture.dir, 'ledger-plain.json');
  await writeFile(plain, JSON.stringify(raw));
  const second = await mkdtemp(join(fixture.dir, 'plain-'));
  assert.deepEqual(await ends((await restoreAndApply({ ...fixture, dir: second, backup, ledger: plain })).data),
    rows.map(() => raw.created_at));

  raw.retention.ended = [['tickets', 'x', later]];
  delete raw.sha256;
  raw.sha256 = digestJson(raw);
  await writeFile(plain, JSON.stringify(raw));
  await assert.rejects(planAccessApply({ data: join(second, 'restored', 'data'), ledger: plain, actor: 'admin', company: fixture.config.id }),
    (error) => error.code === 'LEDGER_FORMAT');
});

test('a read hold of a request made after the backup is not created by the restore', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-hold');
  const now = new Date().toISOString();
  const queue = (db, id) => db.prepare(`INSERT INTO surf_manager_queue
      (id,item_id,catalog_revision,requester_id,answers_json,state,created_at,updated_at,submit_event)
      SELECT ?,item_id,revision,'requester','{}','routing',?,?,? FROM catalog_revisions LIMIT 1`);
  const add = (id) => withPersistence(fixture.source, {}, async ({ db }) => {
    const event = id + '-event';
    await db.batch([
      db.prepare(`INSERT INTO operations(event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
        VALUES (?,'requester',?,'catalog.submit',?,'h','{}',?,?)`).bind(event, event, id, event, now),
      queue(db, id).bind(id, now, now, event),
    ]);
  });
  await add('rt-hold-before');
  const before = join(fixture.dir, 'backup-hold');
  await createBackup({ source: fixture.source, destination: before, label: 'before hold' });
  await add('rt-hold-after');
  await withPersistence(fixture.source, {}, ({ db }) => db.prepare(`INSERT INTO surf_request_read_holds
    (request_id,requester_id,version) VALUES ('rt-hold-before','requester',1),('rt-hold-after','requester',1)`).run());
  const ledger = join(fixture.dir, 'ledger-hold.json');
  await exportAccessLedger({ source: fixture.source, out: ledger, company: fixture.config.id });
  const { data } = await restoreAndApply({ ...fixture, backup: before, ledger });
  const held = await withPersistence(data, {}, async ({ db }) =>
    (await db.prepare("SELECT request_id FROM surf_request_read_holds WHERE request_id LIKE 'rt-hold-%'").all()).results);
  assert.deepEqual(held, [{ request_id: 'rt-hold-before' }]);
});

test('an unreadable record of deleted cutoffs stops the restore pass and keeps the marker', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-badcutoff');
  const { data } = await restoreAndApply(fixture);
  const config = companyOptions(fixture.config);
  await withPersistence(data, {}, async ({ db }) => {
    for (const bad of ['{', '[]', '{"ticket":"yesterday"}', '{"ticket":"2099"}',
      '{"ticket":"2026-01-01"}', '{"ticket":"2999-01-01T00:00:00.000Z"}', '{"unknown":"2026-01-01T00:00:00.000Z"}']) {
      await db.prepare('UPDATE retention_state SET deleted_cutoffs=? WHERE singleton=1').bind(bad).run();
      await assert.rejects(runRestoreRetentionDeletion({ db, company: config }), /deleted_cutoffs/, bad);
      assert.equal(Number((await db.prepare(
        'SELECT restore_pending FROM retention_state WHERE singleton=1').first()).restore_pending), 1);
    }
  });
});

test('the restore pass does nothing without its marker and stops when it cannot run', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-conditions', { scheduler: undefined });
  const { data } = await restoreAndApply(fixture);
  const config = companyOptions(fixture.config);
  await withPersistence(data, {}, async ({ db }) => {
    const ticket = () => db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(fixture.ticketId).first();
    const run = (extra = {}) => runRestoreRetentionDeletion({ db, company: config, ...extra });
    await assert.rejects(run({ now: Number.NaN }), /Invalid retention time/);
    await db.prepare('UPDATE retention_state SET restore_pending=0 WHERE singleton=1').run();
    assert.equal((await run()).skipped, true);
    assert.ok(await ticket());
    await db.prepare('UPDATE retention_state SET restore_pending=1 WHERE singleton=1').run();
    // The database itself keeps the last administrator, so this needs a damaged one.
    for (const { name } of (await db.prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND instr(sql,'LAST_ADMIN')").all()).results) {
      await db.prepare(`DROP TRIGGER "${name}"`).run();
    }
    await db.prepare("UPDATE users SET active=0 WHERE role='admin'").run();
    await assert.rejects(run(), /有効な管理者が見つかりません/);
    assert.ok(await ticket());
    await db.prepare('DELETE FROM retention_state').run();
    assert.equal((await run()).skipped, true);
    await db.prepare('DROP TABLE retention_state').run();
    assert.equal((await run()).skipped, true);
  });
});

test('the restore pass keeps its marker while deletion is off or fails, then finishes', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-marker-kept');
  const { data } = await restoreAndApply(fixture);
  const config = companyOptions(fixture.config);
  const bucket = { async delete() {} };
  await withPersistence(data, {}, async ({ db }) => {
    const ticket = () => db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(fixture.ticketId).first();
    const pending = async () => Number((await db.prepare(
      'SELECT restore_pending FROM retention_state WHERE singleton=1').first()).restore_pending);
    const off = await runRestoreRetentionDeletion({
      db, bucket, company: { ...config, retention: { ...config.retention, delete: false } },
    });
    assert.equal(off.cleared, false);
    assert.equal(await pending(), 1);
    assert.ok(await ticket());

    await db.prepare(`CREATE TRIGGER test_keep_ticket BEFORE DELETE ON tickets
      BEGIN SELECT RAISE(ABORT, 'test failure'); END`).run();
    await assert.rejects(runRestoreRetentionDeletion({ db, bucket, company: config }), /失敗した処理/);
    assert.equal(await pending(), 1);
    assert.ok(await ticket());

    // A kind without a period is left alone; the others are still deleted.
    await db.batch([
      db.prepare('DROP TRIGGER test_keep_ticket'),
      db.prepare("DELETE FROM governance_retention_policies WHERE id='draft'"),
    ]);
    assert.equal((await runRestoreRetentionDeletion({ db, bucket, company: config })).cleared, true);
    assert.equal(await pending(), 0);
    assert.equal(await ticket(), null);
  });
});

test('R2 deletion failure stops the restore pass and keeps the marker', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-r2fail');
  const { data } = await restoreAndApply(fixture);
  const mod = await import('../dist/index.js');
  const failingBucket = { async delete() { throw new Error('R2 unavailable'); } };
  const config = companyOptions(fixture.config);
  await withPersistence(data, {}, async ({ db }) => {
    await assert.rejects(
      mod.runRestoreRetentionDeletion({ db, company: config, bucket: failingBucket }),
      /R2/,
    );
    const state = await db.prepare('SELECT restore_pending FROM retention_state WHERE singleton=1').first();
    assert.equal(Number(state.restore_pending), 1);
    assert.ok(Number((await db.prepare('SELECT count(*) AS n FROM retention_files').first()).n) >= 1);
  });
});

test('keys reserved when the backup was taken are settled before the restore pass ends', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-reserved');
  const { data } = await restoreAndApply(fixture);
  const deleted = [];
  await withPersistence(data, {}, async ({ db }) => {
    const later = new Date(Date.now() + DAY).toISOString();
    const keys = (await db.prepare('SELECT staging_key,object_key FROM attachments WHERE target_id=?')
      .bind(fixture.ticketId).all()).results.flatMap((row) => [row.staging_key, row.object_key]).filter(Boolean);
    assert.ok(keys.length);
    keys.push('quarantine/never-recorded');
    await db.batch(keys.map((key) => db.prepare(`INSERT OR REPLACE INTO retention_files
      (object_key,queued_at,attempts,last_attempt_at) VALUES (?,?,0,NULL)`).bind(key, later)));
    await runRestoreRetentionDeletion({ db, company: companyOptions(fixture.config),
      bucket: { async delete(key) { deleted.push(key); } } });
    for (const key of keys) assert.ok(deleted.includes(key), key);
    assert.equal(Number((await db.prepare('SELECT count(*) AS n FROM retention_files').first()).n), 0);
  });
});

test('restore startup uses an existing active administrator when no scheduler actor exists', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-admin', { scheduler: undefined });
  const { data } = await restoreAndApply(fixture);
  const app = await start({ persist: data, company: fixture.config, environment: 'development' });
  try {
    const state = await app.db.prepare('SELECT restore_pending FROM retention_state WHERE singleton=1').first();
    assert.equal(Number(state.restore_pending), 0);
    assert.equal(await app.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(fixture.ticketId).first(), null);
    assert.equal(await app.db.prepare("SELECT 1 FROM users WHERE id='system-scheduler'").first(), null);
    const ops = (await app.db.prepare("SELECT actor_id FROM operations WHERE action='retention.delete'").all()).results;
    assert.ok(ops.length >= 1);
    assert.ok(ops.every((row) => row.actor_id === 'admin'));
    // The temporary internal session is removed before startup returns.
    const sessions = await app.db.prepare(`SELECT count(*) AS n FROM local_sessions WHERE user_id='admin'`).first();
    assert.equal(Number(sessions.n), 0);
  } finally {
    await app.mf.dispose();
  }
});

async function backupWithUser(t, id, userId, prepare = null) {
  const old = new Date(Date.now() - 4000 * DAY).toISOString();
  const fixture = await seedSource(t, id, {}, async (app) => {
    await app.db.prepare(`INSERT INTO users
      (id,issuer,subject,name,role,department,email,job_title,active,manager_id,version,updated_at)
      VALUES (?,'urn:surf:local',?,'消す前の名前','agent','IT',?,'担当',1,'admin',1,?)`)
      .bind(userId, userId, userId + '@example.test', old).run();
    if (prepare) await prepare(app);
  });
  return { ...fixture, old };
}

async function deleteSourceUser(source, userId) {
  await withPersistence(source, {}, async ({ db }) => {
    await db.batch([
      db.prepare('DELETE FROM delivery_destinations WHERE user_id=?').bind(userId),
      db.prepare('DELETE FROM delivery_preferences WHERE user_id=?').bind(userId),
      db.prepare('DELETE FROM users WHERE id=?').bind(userId),
    ]);
  });
}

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

test('restore startup deletes more than 500 expired temporary rows per source before serving', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-temp');
  const { data } = await restoreAndApply(fixture);
  const nowMs = Date.now();
  const pastMs = nowMs - 120_000;
  const futureMs = nowMs + 3_600_000;
  const old = new Date(nowMs - 4000 * DAY).toISOString();
  const nowIso = new Date(nowMs).toISOString();
  await withPersistence(data, {}, async ({ db }) => {
    const revision = await db.prepare(
      'SELECT item_id,revision FROM catalog_revisions ORDER BY item_id,revision LIMIT 1').first();
    await db.batch([
      db.prepare(`INSERT INTO tickets
        (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
         created_at,updated_at,resolved_at,kind)
        VALUES ('rt-temp-ticket','requester','temp','d','other',1,1,'open','helpdesk','admin','',?,?,NULL,'incident')`)
        .bind(nowIso, nowIso),
      db.prepare(`INSERT INTO catalog_requests
        (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,
         ticket_id,created_at,updated_at)
        VALUES ('rt-temp-request',?,?,'requester','manager','service-owner',1,1,'approved',
         'rt-temp-ticket',?,?)`).bind(revision.item_id, revision.revision, nowIso, nowIso),
      db.prepare(`INSERT INTO surf_contract_jobs
        (ticket_id,request_id,external_id,kind,status,updated_at)
        VALUES ('rt-temp-ticket','rt-temp-request','rt-temp-ext','disable','ready',?)`).bind(nowIso),
    ]);
    const statements = [];
    for (let index = 0; index < 501; index += 1) {
      const name = String(index).padStart(3, '0');
      statements.push(db.prepare('INSERT INTO surf_scim_requests(id,occurred_at) VALUES (?,?)')
        .bind('rt-temp-scim-' + name, pastMs));
      statements.push(db.prepare(`INSERT INTO surf_contract_locks
        (external_id,ticket_id,version,token,expires_at) VALUES (?,?,1,'tok',?)`)
        .bind('rt-temp-lock-' + name, 'rt-temp-ticket', pastMs));
    }
    statements.push(
      db.prepare('INSERT INTO surf_scim_requests(id,occurred_at) VALUES (?,?)')
        .bind('rt-temp-scim-keep', nowMs - 30_000),
      db.prepare(`INSERT INTO surf_contract_locks
        (external_id,ticket_id,version,token,expires_at) VALUES (?,?,1,'tok',?)`)
        .bind('rt-temp-lock-keep', 'rt-temp-ticket', futureMs),
    );
    for (let offset = 0; offset < statements.length; offset += 100) {
      await db.batch(statements.slice(offset, offset + 100));
    }
  });
  const app = await start({ persist: data, company: fixture.config, environment: 'development' });
  try {
    assert.equal(Number((await app.db.prepare(
      "SELECT count(*) AS n FROM surf_scim_requests WHERE id LIKE 'rt-temp-scim-%'").first()).n), 1);
    assert.deepEqual((await app.db.prepare(
      "SELECT id FROM surf_scim_requests WHERE id LIKE 'rt-temp-scim-%'").all()).results,
    [{ id: 'rt-temp-scim-keep' }]);
    assert.deepEqual((await app.db.prepare(
      "SELECT external_id FROM surf_contract_locks WHERE external_id LIKE 'rt-temp-lock-%'").all()).results,
    [{ external_id: 'rt-temp-lock-keep' }]);
    const ops = (await app.db.prepare(
      "SELECT detail FROM operations WHERE action='retention.delete'").all()).results
      .map((row) => JSON.parse(row.detail));
    const temporary = ops.reduce((sum, detail) => sum + Number(detail.temporary ?? 0), 0);
    assert.equal(temporary, 1002);
    const state = await app.db.prepare(
      'SELECT last_deleted_at FROM retention_state WHERE singleton=1').first();
    const lastOp = await app.db.prepare(
      "SELECT max(occurred_at) AS at FROM operations WHERE action='retention.delete'").first();
    assert.ok(state.last_deleted_at);
    assert.equal(state.last_deleted_at, lastOp.at);
  } finally {
    await app.mf.dispose();
  }
});

test('a backup restored with a post-deletion ledger is accepted by deleted cutoffs and expired rows stay gone', async (t) => {
  const id = 'rt-restore-cutoffs';
  const dir = await tempDir(t);
  const source = join(dir, 'source');
  const config = companyConfig(id);
  const app = await start({ persist: source, company: config, environment: 'development' });
  let appDisposed = false;
  t.after(() => (appDisposed ? undefined : app.mf.dispose()));
  const nowMs = Date.now();
  const old = new Date(nowMs - 4000 * DAY).toISOString();
  const recent = new Date(nowMs - 60_000).toISOString();
  const attachmentBytes = new Uint8Array([0x61]);
  const attachmentSha = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', attachmentBytes)),
  ).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const policyBytes = new Uint8Array([0x62]);
  const policySha = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', policyBytes)),
  ).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const sourceBucket = await app.mf.getR2Bucket('ATTACHMENTS');
  await sourceBucket.put('approved/ticket/rt-exp-ticket/rt-exp-attachment', attachmentBytes);
  await sourceBucket.put('policies/rt-exp-policy', policyBytes);
  const cat = await app.db.prepare(
    'SELECT item_id,revision FROM catalog_revisions ORDER BY item_id,revision LIMIT 1').first();
  await app.db.batch([
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('rt-exp-op','admin','rt-exp-op-op','test.expired','x','h','{}','rt-exp-op-corr',?)`)
      .bind(old),
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('rt-keep-op','admin','rt-keep-op-op','test.keep','x','h','{}','rt-keep-op-corr',?)`)
      .bind(recent),
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('rt-exp-delegation-event','admin','rt-exp-delegation-event-op','test.delegation','x','h','{}','rt-exp-delegation-corr',?)`)
      .bind(recent),
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('rt-previous-run','admin',?,'retention.run','retention:scan','h','{}',?,?)`)
      .bind(crypto.randomUUID(), crypto.randomUUID(), new Date(nowMs - 2 * DAY).toISOString()),
    app.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES ('rt-exp-access','admin','test.expired','OK',?)`).bind(old),
    app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
       created_at,updated_at,resolved_at,kind)
      VALUES ('rt-exp-ticket','requester','expired','detail','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
      .bind(old, old, old),
    app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
       created_at,updated_at,resolved_at,kind)
      VALUES ('rt-keep-ticket','requester','keep','detail','other',1,1,'open','helpdesk','admin','',?,?,NULL,'incident')`)
      .bind(recent, recent),
    app.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      VALUES ('rt-exp-reply','rt-exp-ticket','admin','public','old reply',?)`).bind(old),
    app.db.prepare(`INSERT INTO attachments
      (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,
       staging_key,object_key,inspected_sha256,inspected_size,scanner,created_at,inspected_at,promoted_at,version)
      VALUES ('rt-exp-attachment','ticket','rt-exp-ticket','admin','expired.txt','text/plain',1,?,'public','approved',
       'quarantine/ticket/rt-exp-ticket/rt-exp-attachment','approved/ticket/rt-exp-ticket/rt-exp-attachment',
       ?,1,'test',?,?,?,1)`)
      .bind(attachmentSha, attachmentSha, old, old, old),
    app.db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,
       ticket_id,created_at,updated_at)
      VALUES ('rt-exp-request',?,?,'requester','manager','service-owner',1,1,'rejected',NULL,?,?)`)
      .bind(cat.item_id, cat.revision, old, old),
    app.db.prepare(`INSERT INTO assets
      (id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES ('rt-exp-asset','RT-EXP-ASSET','expired asset','device','retired','helpdesk',?,?)`)
      .bind(old, old),
    app.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
      VALUES ('assets','rt-exp-asset',?)`).bind(old),
    app.db.prepare(`INSERT INTO articles(id,current_version,published_version)
      VALUES ('rt-exp-article',1,NULL)`),
    app.db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,author_id,created_at)
      VALUES ('rt-exp-article',1,'expired article','other','body','company','admin',?)`).bind(old),
    app.db.prepare(`INSERT INTO policy_versions
      (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
       allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
       reviewer_id,created_at)
      VALUES ('rt-exp-policy','RT-EXP-POL',1,'e','expired policy','owner','2019-01-01',NULL,'internal','company',
       NULL,NULL,0,0,0,'p.txt','policies/rt-exp-policy',1,?,'body',?,'admin','manager',?)`)
      .bind(policySha, 'c'.repeat(64), old),
    app.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
      VALUES ('rt-exp-policy','returned','manager','',?)`).bind(old),
    app.db.prepare(`INSERT INTO policy_review_reads(user_id,version_id,seq,event_key,read_at)
      VALUES ('requester','rt-exp-policy',1,'',?)`).bind(old),
    app.db.prepare(`INSERT INTO users
      (id,issuer,subject,name,role,department,email,job_title,active,manager_id,version,updated_at)
      VALUES ('rt-exp-user','urn:surf:local','rt-exp-user','expired user','agent','IT',NULL,NULL,0,'admin',1,?)`)
      .bind(old),
    app.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
      VALUES ('users','rt-exp-user',?)`).bind(old),
    app.db.prepare(`INSERT INTO support_groups(id,name,active,successor_id)
      VALUES ('rt-exp-group','Expired group',0,'helpdesk')`),
    app.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
      VALUES ('support_groups','rt-exp-group',?)`).bind(old),
    app.db.prepare(`INSERT INTO catalog_approval_delegations
      (id,delegator_id,delegate_id,starts_at,ends_at,reason,state,version,created_at,updated_at,event_id)
      VALUES ('rt-exp-delegation','admin','agent',?,?,'old','active',1,?,?,'rt-exp-delegation-event')`)
      .bind(old, new Date(Date.parse(old) + 3_600_000).toISOString(), old, old),
  ]);
  const backup = join(dir, 'backup');
  await createBackup({ source, destination: backup, label: 'before retention' });
  const login = await fetch(app.url.origin + '/api/v1/local/login', {
    method: 'POST', headers: { origin: app.url.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(login.status, 200, await login.clone().text());
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const scan = await fetch(app.url.origin + '/api/v1/retention/scan', {
    method: 'POST',
    headers: {
      origin: app.url.origin, cookie, 'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: '{}',
  });
  assert.equal(scan.status, 200, await scan.clone().text());
  const scanBody = await scan.json();
  assert.equal(scanBody.deletion.state, 'ran');
  assert.equal(scanBody.deletion.failed, 0, JSON.stringify(scanBody.deletion));
  const ledgerAfter = join(dir, 'ledger-after.json');
  await exportAccessLedger({ source, out: ledgerAfter, company: id });
  const ledger = JSON.parse(await readFile(ledgerAfter, 'utf8'));
  for (const kind of ['audit', 'ticket', 'request', 'asset', 'knowledge', 'settings', 'user']) {
    assert.ok(ledger.retention.deleted_cutoffs[kind], kind);
  }
  await app.mf.dispose();
  appDisposed = true;

  const target = join(dir, 'restored');
  await restoreBackup({ backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: ledgerAfter, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  assert.ok(plan.counts.retention_deleted_operations >= 1);
  assert.ok(plan.counts.retention_deleted_rows.tickets >= 1);
  assert.ok(plan.counts.retention_deleted_rows.replies >= 1);
  assert.ok(plan.counts.retention_deleted_rows.attachments >= 1);
  assert.ok(plan.target_ids.retention_deleted_operations.includes('rt-exp-op'));
  assert.ok(plan.target_ids.retention_deleted_rows.tickets.some((row) => row.id === 'rt-exp-ticket'));
  assert.equal(plan.counts.articles_unpublished, 0);
  assert.equal(plan.counts.groups_updated, 1);
  assert.ok(plan.target_ids.changed_groups.includes('rt-exp-group'));
  assert.equal(await applyAccessApply({ ...options, confirm: plan.plan_sha256 }).then((r) => r.ok), true);
  const restored = await start({ persist: data, company: config, environment: 'development' });
  try {
    for (const [table, column, value] of [
      ['operations', 'event_id', 'rt-exp-op'],
      ['access_events', 'correlation_id', 'rt-exp-access'],
      ['tickets', 'id', 'rt-exp-ticket'],
      ['replies', 'id', 'rt-exp-reply'],
      ['attachments', 'id', 'rt-exp-attachment'],
      ['catalog_requests', 'id', 'rt-exp-request'],
      ['assets', 'id', 'rt-exp-asset'],
      ['articles', 'id', 'rt-exp-article'],
      ['article_versions', 'article_id', 'rt-exp-article'],
      ['policy_versions', 'id', 'rt-exp-policy'],
      ['policy_decisions', 'version_id', 'rt-exp-policy'],
      ['policy_review_reads', 'version_id', 'rt-exp-policy'],
      ['users', 'id', 'rt-exp-user'],
      ['support_groups', 'id', 'rt-exp-group'],
      ['catalog_approval_delegations', 'id', 'rt-exp-delegation'],
    ]) {
      assert.equal(await restored.db.prepare(
        `SELECT 1 FROM ${table} WHERE ${column}=? LIMIT 1`).bind(value).first(), null, table);
    }
    assert.ok(await restored.db.prepare(
      "SELECT 1 FROM tickets WHERE id='rt-keep-ticket'").first());
    assert.ok(await restored.db.prepare(
      "SELECT 1 FROM operations WHERE event_id='rt-keep-op'").first());
  } finally {
    await restored.mf.dispose();
  }

  // A newer operation missing from the ledger is still a lineage failure.
  const newerLedger = join(dir, 'ledger-newer-op.json');
  const rawNewer = structuredClone(ledger);
  delete rawNewer.sha256;
  rawNewer.operation_ids = rawNewer.operation_ids.filter((item) => item !== 'rt-keep-op');
  rawNewer.retention.deleted_cutoffs.audit = new Date(nowMs - 2000 * DAY).toISOString();
  rawNewer.sha256 = digestJson(rawNewer);
  await writeFile(newerLedger, JSON.stringify(rawNewer, null, 2) + '\n');
  const opTarget = join(dir, 'restored-newer-op');
  await restoreBackup({ backup, target: opTarget });
  await assert.rejects(
    planAccessApply({ data: join(opTarget, 'data'), ledger: newerLedger, actor: 'admin', company: id }),
    (error) => error.code === 'RESTORE_ACCESS_LINEAGE',
  );

  // A newer ticket missing from the ledger is still a retained-data failure.
  const newerTicketLedger = join(dir, 'ledger-newer-ticket.json');
  const rawTicket = structuredClone(ledger);
  delete rawTicket.sha256;
  rawTicket.remaining_ids.retained.tickets.rows = rawTicket.remaining_ids.retained.tickets.rows
    .filter((row) => row.id !== 'rt-keep-ticket');
  rawTicket.retention.deleted_cutoffs.ticket = new Date(nowMs - 2000 * DAY).toISOString();
  rawTicket.sha256 = digestJson(rawTicket);
  await writeFile(newerTicketLedger, JSON.stringify(rawTicket, null, 2) + '\n');
  const ticketTarget = join(dir, 'restored-newer-ticket');
  await restoreBackup({ backup, target: ticketTarget });
  await assert.rejects(
    planAccessApply({ data: join(ticketTarget, 'data'), ledger: newerTicketLedger, actor: 'admin', company: id }),
    (error) => error.code === 'RESTORE_ACCESS_RETAINED_DATA_MISSING' && error.details?.table === 'tickets',
  );
});

test('retention cutoffs accept expired roots with recent children and reject unresolved or parent-retained rows', async (t) => {
  const id = 'rt-restore-root-cutoffs';
  const dir = await tempDir(t);
  const source = join(dir, 'source');
  const config = companyConfig(id);
  const app = await start({ persist: source, company: config, environment: 'development' });
  let appDisposed = false;
  t.after(() => (appDisposed ? undefined : app.mf.dispose()));
  const nowMs = Date.now();
  const old = new Date(nowMs - 4000 * DAY).toISOString();
  const recent = new Date(nowMs - 60_000).toISOString();
  const attachmentId = 'rt-cutoff-attachment';
  const attachmentBytes = new Uint8Array([0x61]);
  const attachmentSha = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', attachmentBytes)),
  ).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const bucket = await app.mf.getR2Bucket('ATTACHMENTS');
  await bucket.put(`approved/ticket/rt-cutoff-ticket/${attachmentId}`, attachmentBytes);
  await app.db.batch([
    app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
       created_at,updated_at,resolved_at,kind)
      VALUES ('rt-cutoff-ticket','requester','expired','detail','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
      .bind(old, old, old),
    app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
       created_at,updated_at,resolved_at,kind)
      VALUES ('rt-cutoff-keep','requester','keep','detail','other',1,1,'open','helpdesk','admin','',?,?,NULL,'incident')`)
      .bind(recent, recent),
    app.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      VALUES ('rt-cutoff-reply','rt-cutoff-ticket','admin','public','after resolution',?)`).bind(recent),
    app.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      VALUES ('rt-cutoff-keep-reply','rt-cutoff-keep','admin','public','keep reply',?)`).bind(recent),
    app.db.prepare(`INSERT INTO attachments
      (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,
       staging_key,object_key,inspected_sha256,inspected_size,scanner,created_at,inspected_at,promoted_at,version)
      VALUES (?,'ticket','rt-cutoff-ticket','admin','late.txt','text/plain',1,?,'public','approved',
       'quarantine/ticket/rt-cutoff-ticket/${attachmentId}','approved/ticket/rt-cutoff-ticket/${attachmentId}',
       ?,1,'test',?,?,?,1)`)
      .bind(attachmentId, attachmentSha, attachmentSha, recent, recent, recent),
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('rt-cutoff-prev','admin',?,'retention.run','retention:scan','h','{}',?,?)`)
      .bind(crypto.randomUUID(), crypto.randomUUID(), new Date(nowMs - 2 * DAY).toISOString()),
  ]);
  const backup = join(dir, 'backup');
  await createBackup({ source, destination: backup, label: 'root cutoffs' });
  const login = await fetch(app.url.origin + '/api/v1/local/login', {
    method: 'POST', headers: { origin: app.url.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(login.status, 200, await login.clone().text());
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const scan = await fetch(app.url.origin + '/api/v1/retention/scan', {
    method: 'POST',
    headers: {
      origin: app.url.origin, cookie, 'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: '{}',
  });
  const scanBody = await scan.json();
  assert.equal(scan.status, 200, JSON.stringify(scanBody));
  assert.equal(scanBody.deletion.failed, 0, JSON.stringify(scanBody.deletion));
  const ledgerPath = join(dir, 'ledger.json');
  await exportAccessLedger({ source, out: ledgerPath, company: id });
  const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'));
  assert.equal(ledger.remaining_ids.retained.tickets.rows.some((row) => row.id === 'rt-cutoff-ticket'), false);
  assert.equal(ledger.remaining_ids.retained.replies.rows.some((row) => row.id === 'rt-cutoff-reply'), false);
  assert.equal(ledger.remaining_ids.retained.attachments.rows.some((row) => row.id === attachmentId), false);
  await app.mf.dispose();
  appDisposed = true;

  // The expired ticket plus its recent reply and attachment are allowed by the
  // retention root SQL on the restored backup.
  const target = join(dir, 'restored');
  await restoreBackup({ backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: ledgerPath, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  assert.ok(plan.counts.retention_deleted_rows.tickets >= 1);
  assert.ok(plan.counts.retention_deleted_rows.replies >= 1);
  assert.ok(plan.counts.retention_deleted_rows.attachments >= 1);
  await applyAccessApply({ ...options, confirm: plan.plan_sha256 });
  const restored = await start({ persist: data, company: config, environment: 'development' });
  try {
    for (const [table, column, value] of [
      ['tickets', 'id', 'rt-cutoff-ticket'],
      ['replies', 'id', 'rt-cutoff-reply'],
      ['attachments', 'id', attachmentId],
    ]) {
      assert.equal(await restored.db.prepare(
        `SELECT 1 FROM ${table} WHERE ${column}=? LIMIT 1`).bind(value).first(), null, table);
    }
    assert.ok(await restored.db.prepare(
      "SELECT 1 FROM tickets WHERE id='rt-cutoff-keep'").first());
    assert.ok(await restored.db.prepare(
      "SELECT 1 FROM replies WHERE id='rt-cutoff-keep-reply'").first());
  } finally {
    await restored.mf.dispose();
  }

  // At backup time the second ticket was still unresolved, so it cannot be
  // allowed even if the ledger has a ticket cutoff.
  const unresolvedLedger = join(dir, 'ledger-unresolved.json');
  const rawUnresolved = structuredClone(ledger);
  delete rawUnresolved.sha256;
  rawUnresolved.remaining_ids.retained.tickets.rows = rawUnresolved.remaining_ids.retained.tickets.rows
    .filter((row) => row.id !== 'rt-cutoff-keep');
  rawUnresolved.sha256 = digestJson(rawUnresolved);
  await writeFile(unresolvedLedger, JSON.stringify(rawUnresolved, null, 2) + '\n');
  const unresolvedTarget = join(dir, 'restored-unresolved');
  await restoreBackup({ backup, target: unresolvedTarget });
  await assert.rejects(
    planAccessApply({
      data: join(unresolvedTarget, 'data'), ledger: unresolvedLedger, actor: 'admin', company: id,
    }),
    (error) => error.code === 'RESTORE_ACCESS_RETAINED_DATA_MISSING' &&
      error.details?.table === 'tickets' &&
      error.details.ids.includes('rt-cutoff-keep') &&
      /バックアップが保持期間より古い可能性/.test(error.message),
  );

  // The parent ticket remains in the ledger, so a missing reply is rejected
  // even though it is older than its cutoff.
  const parentRetainedLedger = join(dir, 'ledger-parent-retained.json');
  const rawParent = structuredClone(ledger);
  delete rawParent.sha256;
  rawParent.remaining_ids.retained.replies.rows = rawParent.remaining_ids.retained.replies.rows
    .filter((row) => row.id !== 'rt-cutoff-keep-reply');
  rawParent.sha256 = digestJson(rawParent);
  await writeFile(parentRetainedLedger, JSON.stringify(rawParent, null, 2) + '\n');
  const parentTarget = join(dir, 'restored-parent');
  await restoreBackup({ backup, target: parentTarget });
  await assert.rejects(
    planAccessApply({
      data: join(parentTarget, 'data'), ledger: parentRetainedLedger, actor: 'admin', company: id,
    }),
    (error) => error.code === 'RESTORE_ACCESS_RETAINED_DATA_MISSING' &&
      error.details?.table === 'replies' &&
      error.details.ids.includes('rt-cutoff-keep-reply'),
  );

  // The ledger still has the expired ticket, so its reply was not deleted with it.
  const heldLedger = join(dir, 'ledger-held-parent.json');
  const rawHeld = structuredClone(ledger);
  delete rawHeld.sha256;
  rawHeld.remaining_ids.retained.tickets.rows.push({ id: 'rt-cutoff-ticket' });
  rawHeld.sha256 = digestJson(rawHeld);
  await writeFile(heldLedger, JSON.stringify(rawHeld, null, 2) + '\n');
  await assert.rejects(
    planAccessApply({
      data: join(parentTarget, 'data'), ledger: heldLedger, actor: 'admin', company: id,
    }),
    (error) => error.code === 'RESTORE_ACCESS_RETAINED_DATA_MISSING' &&
      error.details?.table === 'replies' &&
      error.details.ids.includes('rt-cutoff-reply'),
  );
});

test('a deleted auditor grant cannot be restored as active with a post-deletion ledger', async (t) => {
  const id = 'rt-restore-grant-gone';
  const dir = await tempDir(t);
  const source = join(dir, 'source');
  const config = companyConfig(id, { retention: { delete: true, days: { audit: 30 } } });
  const app = await start({ persist: source, company: config, environment: 'development' });
  const nowMs = Date.now();
  const recent = new Date(nowMs - 60_000).toISOString();
  const old = new Date(nowMs - 4000 * DAY).toISOString();
  const grantId = 'rt-restore-grant-id';
  const marker = 'GRANT-SECRET-REASON';
  const grantEvent = crypto.randomUUID();
  const revokeEvent = crypto.randomUUID();
  await app.db.batch([
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'governance.auditor.grant',?,'h','{}',?,?)`)
      .bind(grantEvent, crypto.randomUUID(), grantId, crypto.randomUUID(), recent),
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'governance.auditor.revoke',?,'h','{}',?,?)`)
      .bind(revokeEvent, crypto.randomUUID(), grantId, crypto.randomUUID(), recent),
    app.db.prepare(`INSERT INTO governance_auditor_grants
      (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
      VALUES (?,'platform-agent','admin',?,?,'2020-01-01T00:00:00.000Z','2999-01-01T00:00:00.000Z',?,?,?)`)
      .bind(grantId, old, new Date(nowMs + 365 * DAY).toISOString(), marker, grantEvent, old),
  ]);
  // Still running, but a newer grant for the same person is revoked later.
  const supersede = async (grant, at) => {
    const event = crypto.randomUUID();
    await app.db.batch([
      app.db.prepare(`INSERT INTO operations
        (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
        VALUES (?,'admin',?,'governance.auditor.grant',?,'h','{}',?,?)`)
        .bind(event, crypto.randomUUID(), grant, crypto.randomUUID(), recent),
      app.db.prepare(`INSERT INTO governance_auditor_grants
        (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
        VALUES (?,'manager','admin',?,?,'2020-01-01T00:00:00.000Z','2999-01-01T00:00:00.000Z','',?,?)`)
        .bind(grant, at, new Date(nowMs + 365 * DAY).toISOString(), event, at),
    ]);
  };
  await supersede('rt-grant-older', new Date(nowMs - 3 * DAY).toISOString());
  // In force before and after the backup: applying the ledger leaves it alone.
  const keptEvent = crypto.randomUUID();
  await app.db.batch([
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'governance.auditor.grant','rt-grant-kept','h','{}',?,?)`)
      .bind(keptEvent, crypto.randomUUID(), crypto.randomUUID(), recent),
    app.db.prepare(`INSERT INTO governance_auditor_grants
      (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
      VALUES ('rt-grant-kept','requester','admin',?,?,'2020-01-01T00:00:00.000Z','2999-01-01T00:00:00.000Z','',?,?)`)
      .bind(recent, new Date(nowMs + 365 * DAY).toISOString(), keptEvent, recent),
  ]);
  // Expired on its own inside the period: nothing revoked it.
  const expiredEvent = crypto.randomUUID();
  await app.db.batch([
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'governance.auditor.grant','rt-expired-grant','h','{}',?,?)`)
      .bind(expiredEvent, crypto.randomUUID(), crypto.randomUUID(), recent),
    app.db.prepare(`INSERT INTO governance_auditor_grants
      (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
      VALUES ('rt-expired-grant','agent','admin',?,?,'2020-01-01T00:00:00.000Z','2999-01-01T00:00:00.000Z','',?,?)`)
      .bind(old, new Date(nowMs - 5 * DAY).toISOString(), expiredEvent, old),
  ]);
  const backup = join(dir, 'backup');
  await createBackup({ source, destination: backup, label: 'active auditor grant' });
  await supersede('rt-grant-newer', new Date(nowMs - 2 * DAY).toISOString());
  const newerRevoked = crypto.randomUUID();
  await app.db.batch([
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'governance.auditor.revoke','rt-grant-newer','h','{}',?,?)`)
      .bind(newerRevoked, crypto.randomUUID(), crypto.randomUUID(), recent),
    app.db.prepare(`INSERT INTO governance_auditor_revocations
      (id,grant_id,user_id,revoked_by,revoked_at,reason,event_id,created_at)
      VALUES ('rt-newer-revoked','rt-grant-newer','manager','admin',?,'',?,?)`)
      .bind(recent, newerRevoked, recent),
  ]);
  await app.db.prepare(`INSERT INTO governance_auditor_revocations
    (id,grant_id,user_id,revoked_by,revoked_at,reason,event_id,created_at)
    VALUES ('rt-restore-grant-revoked',?, 'platform-agent','admin',?,?,?,?)`)
    .bind(grantId, old, marker, revokeEvent, old).run();
  await app.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,'admin',?,'retention.run','retention:scan','h','{}',?,?)`)
    .bind(crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(),
      new Date(nowMs - 2 * DAY).toISOString()).run();
  const login = await fetch(app.url.origin + '/api/v1/local/login', {
    method: 'POST', headers: { origin: app.url.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(login.status, 200, await login.clone().text());
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const scan = await fetch(app.url.origin + '/api/v1/retention/scan', {
    method: 'POST',
    headers: {
      origin: app.url.origin, cookie, 'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: '{}',
  });
  const scanBody = await scan.json();
  assert.equal(scan.status, 200, JSON.stringify(scanBody));
  assert.equal(scanBody.deletion.failed, 0, JSON.stringify(scanBody.deletion));
  assert.equal(await app.db.prepare(
    'SELECT 1 FROM governance_auditor_grants WHERE id=?').bind(grantId).first(), null);
  assert.equal(await app.db.prepare(
    'SELECT 1 FROM governance_auditor_revocations WHERE grant_id=?').bind(grantId).first(), null);
  const ledgerPath = join(dir, 'ledger.json');
  await exportAccessLedger({ source, out: ledgerPath, company: id });
  const ledgerText = await readFile(ledgerPath, 'utf8');
  const ledger = JSON.parse(ledgerText);
  assert.equal(ledger.tables.governance_auditor_grants.rows.some(
    (row) => row.id === grantId), false);
  assert.equal(ledgerText.includes(marker), false);
  await app.mf.dispose();

  const target = join(dir, 'restored');
  await restoreBackup({ backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: ledgerPath, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  assert.ok(plan.counts.auditor_revocations_added >= 1);
  assert.ok(plan.target_ids.auditor_revocations_added.includes(grantId));
  assert.equal(plan.target_ids.auditor_revocations_added.includes('rt-grant-kept'), false);
  await applyAccessApply({ ...options, confirm: plan.plan_sha256 });
  const restored = await start({ persist: data, company: config, environment: 'development' });
  try {
    for (const sql of ['SELECT 1 FROM governance_auditor_grants WHERE id=?',
      'SELECT 1 FROM governance_auditor_revocations WHERE grant_id=?']) {
      assert.equal(await restored.db.prepare(sql).bind(grantId).first(), null);
    }
    assert.equal(await restored.db.prepare(
      'SELECT 1 FROM governance_auditor_revocations WHERE grant_id=?').bind('rt-expired-grant').first(), null);
    assert.ok(await restored.db.prepare(
      'SELECT 1 FROM governance_auditor_grants WHERE id=?').bind('rt-expired-grant').first());
    // The older grant stays as a record, but does not become the one in force.
    assert.ok(await restored.db.prepare(
      'SELECT 1 FROM governance_auditor_grants WHERE id=?').bind('rt-grant-older').first());
    assert.ok((await restored.db.prepare(
      'SELECT revoked_at FROM governance_auditor_revocations WHERE grant_id=?')
      .bind('rt-grant-older').first()).revoked_at >= recent);
    const platform = await fetch(restored.url.origin + '/api/v1/local/login', {
      method: 'POST', headers: { origin: restored.url.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ persona: 'platform-agent' }),
    });
    assert.equal(platform.status, 200, await platform.clone().text());
    const status = await fetch(restored.url.origin + '/api/v1/governance/status', {
      headers: { cookie: platform.headers.get('set-cookie').split(';')[0] },
    });
    assert.equal(status.status, 200, await status.clone().text());
    assert.equal((await status.json()).auditor.granted, false);
  } finally {
    await restored.mf.dispose();
  }
});

test('restore retention deletion uses the later of current and restored cutoffs for extended periods', async (t) => {
  const id = 'rt-restore-extended-cutoff';
  const dir = await tempDir(t);
  const source = join(dir, 'source');
  const config = companyConfig(id, { retention: { delete: true, days: { ticket: 30 } } });
  const app = await start({ persist: source, company: config, environment: 'development' });
  const nowMs = Date.now();
  const old = new Date(nowMs - 60 * DAY).toISOString();
  const ticketId = 'rt-extended-ticket';
  const attachmentId = 'rt-extended-attachment';
  const objectKey = 'approved/ticket/' + ticketId + '/' + attachmentId;
  const bytes = new TextEncoder().encode('extended cutoff attachment');
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    .map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const bucket = await app.mf.getR2Bucket('ATTACHMENTS');
  await bucket.put(objectKey, bytes);
  await app.db.batch([
    app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
       created_at,updated_at,resolved_at,kind)
      VALUES (?,'requester','old ticket','detail','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
      .bind(ticketId, old, old, old),
    app.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      VALUES ('rt-extended-reply',?,'admin','public','old reply',?)`).bind(ticketId, old),
    app.db.prepare(`INSERT INTO attachments
      (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,
       staging_key,object_key,inspected_sha256,inspected_size,scanner,created_at,inspected_at,promoted_at,version)
      VALUES (?,'ticket',?,'admin','old.txt','text/plain',?,?,'public','approved',?,?,?,?,'test',?,?,?,1)`)
      .bind(attachmentId, ticketId, bytes.length, digest,
        'quarantine/ticket/' + ticketId + '/' + attachmentId, objectKey, digest, bytes.length, old, old, old),
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'retention.run','retention:scan','h','{}',?,?)`)
      .bind(crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(),
        new Date(nowMs - 2 * DAY).toISOString()),
  ]);
  const backup = join(dir, 'backup');
  await createBackup({ source, destination: backup, label: 'before short deletion' });
  const login = await fetch(app.url.origin + '/api/v1/local/login', {
    method: 'POST', headers: { origin: app.url.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(login.status, 200, await login.clone().text());
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const scan = await fetch(app.url.origin + '/api/v1/retention/scan', {
    method: 'POST',
    headers: {
      origin: app.url.origin, cookie, 'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: '{}',
  });
  const scanBody = await scan.json();
  assert.equal(scan.status, 200, JSON.stringify(scanBody));
  assert.equal(scanBody.deletion.failed, 0, JSON.stringify(scanBody.deletion));
  assert.equal(await app.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(ticketId).first(), null);
  assert.equal(await app.db.prepare('SELECT 1 FROM replies WHERE ticket_id=?').bind(ticketId).first(), null);
  assert.equal(await app.db.prepare('SELECT 1 FROM attachments WHERE target_id=?').bind(ticketId).first(), null);
  const ledgerPath = join(dir, 'ledger.json');
  await exportAccessLedger({ source, out: ledgerPath, company: id });
  const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'));
  assert.ok(ledger.retention.deleted_cutoffs.ticket);
  await app.mf.dispose();

  const target = join(dir, 'restored');
  await restoreBackup({ backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: ledgerPath, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  await applyAccessApply({ ...options, confirm: plan.plan_sha256 });
  const extended = {
    ...config, retention: { delete: true, days: { ticket: 1825 } },
  };
  const restored = await start({ persist: data, company: extended, environment: 'development' });
  try {
    const state = await restored.db.prepare(
      'SELECT restore_pending FROM retention_state WHERE singleton=1').first();
    assert.equal(Number(state.restore_pending), 0);
    assert.equal(await restored.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(ticketId).first(), null);
    assert.equal(await restored.db.prepare('SELECT 1 FROM replies WHERE ticket_id=?').bind(ticketId).first(), null);
    assert.equal(await restored.db.prepare('SELECT 1 FROM attachments WHERE target_id=?').bind(ticketId).first(), null);
    assert.equal(Number((await restored.db.prepare(
      'SELECT count(*) AS n FROM retention_files').first()).n), 0);
    const restoredBucket = await restored.mf.getR2Bucket('ATTACHMENTS');
    assert.equal(await restoredBucket.get(objectKey), null);
  } finally {
    await restored.mf.dispose();
  }
});

test('restore accepts policy revisions deleted over several passes and rejects a held revision in the ledger', async (t) => {
  const id = 'rt-restore-policy-multi';
  const dir = await tempDir(t);
  const source = join(dir, 'source');
  const config = companyConfig(id);
  const app = await start({ persist: source, company: config, environment: 'development' });
  const old = new Date(Date.now() - 4000 * DAY).toISOString();
  const sourceBucket = await app.mf.getR2Bucket('ATTACHMENTS');
  const digestOf = async (bytes) => Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  ).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const insertPolicy = async (versionId, code, revision, effective, expires) => {
    const bytes = new TextEncoder().encode('policy original ' + versionId);
    const body = '第1条 本文 ' + versionId;
    const bodySha = await digestOf(new TextEncoder().encode(body));
    const key = 'policies/' + versionId;
    await sourceBucket.put(key, bytes);
    await app.db.batch([
      app.db.prepare(`INSERT INTO policy_versions
        (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
         allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
         reviewer_id,created_at)
        VALUES (?,?,?,'e','title','owner',?,?,'internal','company',NULL,NULL,0,0,0,'p.txt',?,?,?,?,?,?,?,?)`)
        .bind(versionId, code, revision, effective, expires, key, bytes.length, await digestOf(bytes),
          body, bodySha, 'admin', 'manager', old),
      app.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
        VALUES (?,'approved','manager','',?)`).bind(versionId, old),
    ]);
  };
  await insertPolicy('rt-mp-a1', 'RT-MULTI-A', 1, '2019-01-01', null);
  await insertPolicy('rt-mp-a2', 'RT-MULTI-A', 2, '2020-01-01', '2021-01-01');
  await insertPolicy('rt-mp-b1', 'RT-MULTI-B', 1, '2019-01-01', null);
  await insertPolicy('rt-mp-b2', 'RT-MULTI-B', 2, '2020-01-01', null);
  await insertPolicy('rt-mp-b3', 'RT-MULTI-B', 3, '2021-01-01', '2022-01-01');
  // The citing draft expired and went first; the backup still has both.
  await app.db.prepare(`INSERT INTO article_drafts
    (id,author_id,title,category,body,visibility,status,created_at,updated_at,policy_links)
    VALUES ('rt-mp-draft','admin','t','c','body','company','draft',?,?,?)`).bind(old, old,
    JSON.stringify([{ id: 'rt-mp-a1', code: 'RT-MULTI-A', revision: 1, ordinal: 1, sha: 'b'.repeat(64), article: '' }])).run();
  await app.mf.dispose();
  const backup = join(dir, 'backup');
  await createBackup({ source, destination: backup, label: 'all policy revisions' });
  const cleanup = await start({ persist: source, company: config, environment: 'development' });
  await cleanup.db.prepare(`UPDATE retention_state SET restore_pending=1 WHERE singleton=1`).run();
  const bucket = await cleanup.mf.getR2Bucket('ATTACHMENTS');
  await runRestoreRetentionDeletion({
    db: cleanup.db, company: { ...config }, bucket, now: Date.now(),
  });
  assert.equal(Number((await cleanup.db.prepare(
    'SELECT count(*) AS n FROM policy_versions WHERE code LIKE \'RT-MULTI-%\'').first()).n), 0);
  const ledgerPath = join(dir, 'ledger.json');
  await exportAccessLedger({ source, out: ledgerPath, company: id });
  await cleanup.mf.dispose();

  const target = join(dir, 'restored');
  await restoreBackup({ backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: ledgerPath, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  assert.ok(plan.counts.retention_deleted_rows.policy_versions >= 5,
    JSON.stringify(plan.counts.retention_deleted_rows));

  const heldLedger = join(dir, 'ledger-held.json');
  const raw = JSON.parse(await readFile(ledgerPath, 'utf8'));
  const entry = raw.remaining_ids.retained.policy_versions;
  entry.rows = [
    { id: 'rt-mp-a1' }, { id: 'rt-mp-a2' }, { id: 'rt-mp-b1' }, { id: 'rt-mp-b3' },
  ];
  entry.columns = [...new Set([...(entry.columns ?? []), 'id'])];
  delete raw.sha256;
  raw.sha256 = digestJson(raw);
  await writeFile(heldLedger, JSON.stringify(raw, null, 2) + '\n');
  const heldTarget = join(dir, 'restored-held');
  await restoreBackup({ backup, target: heldTarget });
  await assert.rejects(
    planAccessApply({
      data: join(heldTarget, 'data'), ledger: heldLedger, actor: 'admin', company: id,
    }),
    (error) => error.code === 'RESTORE_ACCESS_RETAINED_DATA_MISSING' &&
      error.details?.table === 'policy_versions' &&
      error.details.ids.includes('rt-mp-b2') &&
      !error.details.ids.includes('rt-mp-a1') &&
      !error.details.ids.includes('rt-mp-a2') &&
      !error.details.ids.includes('rt-mp-b1') &&
      !error.details.ids.includes('rt-mp-b3'),
  );
});

test('restore startup clears the clock block only with restore_pending after a confirmed retry succeeds', async (t) => {
  const fixture = await seedSource(t, 'rt-restore-clock-retry');
  const { data } = await restoreAndApply(fixture);
  const blockedAt = new Date(Date.now() - DAY).toISOString();
  const blockedDay = new Date(Date.parse(blockedAt) + 9 * 3_600_000).toISOString().slice(0, 10);
  const oldRun = new Date(Date.now() - 40 * DAY).toISOString();
  await withPersistence(data, {}, async ({ db }) => {
    await db.batch([
      db.prepare(`INSERT INTO operations
        (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
        VALUES ('rt-old-run','admin',?,'retention.run','retention:scan','h','{}',?,?)`)
        .bind(crypto.randomUUID(), crypto.randomUUID(), oldRun),
      db.prepare('UPDATE retention_state SET clock_blocked_at=?,restore_pending=1 WHERE singleton=1')
        .bind(blockedAt),
    ]);
  });
  const mod = await import('../dist/index.js');
  const config = {
    ...fixture.config,
    retention: { delete: true, clockConfirmed: blockedDay },
  };
  await withPersistence(data, {}, async ({ db }) => {
    await assert.rejects(
      mod.runRestoreRetentionDeletion({
        db, company: companyOptions(config),
        bucket: { async delete() { throw new Error('R2 unavailable'); } },
      }),
      /R2/,
    );
    const state = await db.prepare(
      'SELECT restore_pending,clock_blocked_at FROM retention_state WHERE singleton=1').first();
    assert.equal(Number(state.restore_pending), 1);
    assert.equal(state.clock_blocked_at, blockedAt);
    assert.ok(Number((await db.prepare(
      'SELECT count(*) AS n FROM retention_files').first()).n) >= 1);
  });
  const app = await start({ persist: data, company: config, environment: 'development' });
  try {
    const state = await app.db.prepare(
      'SELECT restore_pending,clock_blocked_at,clock_confirmed_at FROM retention_state WHERE singleton=1').first();
    assert.equal(Number(state.restore_pending), 0);
    assert.equal(state.clock_blocked_at, null);
    assert.ok(state.clock_confirmed_at);
    assert.equal(Number((await app.db.prepare(
      'SELECT count(*) AS n FROM retention_files').first()).n), 0);
    assert.equal(await app.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(fixture.ticketId).first(), null);
    // The next normal scan measures the clock gap from the successful
    // confirmation, not the old retention.run, so it is not blocked again.
    const login = await fetch(app.url.origin + '/api/v1/local/login', {
      method: 'POST', headers: { origin: app.url.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ persona: 'admin' }),
    });
    assert.equal(login.status, 200, await login.clone().text());
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const nextScan = await fetch(app.url.origin + '/api/v1/retention/scan', {
      method: 'POST',
      headers: {
        origin: app.url.origin, cookie, 'content-type': 'application/json',
        'idempotency-key': crypto.randomUUID(),
      },
      body: '{}',
    });
    const nextBody = await nextScan.json();
    assert.equal(nextScan.status, 200, JSON.stringify(nextBody));
    assert.equal(nextBody.clockSkipped, false);
    assert.equal(nextBody.deletion.state, 'ran');
    const afterScan = await app.db.prepare(
      'SELECT clock_blocked_at,clock_confirmed_at FROM retention_state WHERE singleton=1').first();
    assert.equal(afterScan.clock_blocked_at, null);
    assert.ok(afterScan.clock_confirmed_at);
  } finally {
    await app.mf.dispose();
  }
});

test('startup retention state read failures stop startup except old migration sets without the table', async (t) => {
  const migrationsSource = fileURLToPath(new URL('../migrations/', import.meta.url));
  const dir = await tempDir(t);
  const oldMigrations = join(dir, 'old-migrations');
  await mkdir(oldMigrations, { recursive: true });
  for (const file of (await readdir(migrationsSource)).sort()) {
    if (/^\d+_.+\.sql$/.test(file) && file < '0079') {
      await copyFile(join(migrationsSource, file), join(oldMigrations, file));
    }
  }
  const oldConfig = companyConfig('rt-start-old-migrations');
  const oldApp = await start({
    persist: join(dir, 'old-db'), company: oldConfig,
    migrationsDir: oldMigrations, environment: 'development',
  });
  try {
    assert.equal(await oldApp.db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='retention_state'").first(), null);
  } finally {
    await oldApp.mf.dispose();
  }

  const config = companyConfig('rt-start-read-failure');
  const persist = join(dir, 'db');
  const initialized = await start({ persist, company: config, environment: 'development' });
  await initialized.mf.dispose();
  await withPersistence(persist, {}, async ({ db }) => {
    await db.prepare('DELETE FROM retention_state').run();
  });
  await assert.rejects(
    start({ persist, company: config, environment: 'development' }),
    /retention_state/,
  );
  await withPersistence(persist, {}, async ({ db }) => {
    await db.batch([
      db.prepare('DROP TABLE retention_state'),
      db.prepare('CREATE TABLE retention_state (broken TEXT)'),
    ]);
  });
  await assert.rejects(
    start({ persist, company: config, environment: 'development' }),
    /retention_state/,
  );
});
