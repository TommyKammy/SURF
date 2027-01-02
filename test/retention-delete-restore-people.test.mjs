import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { start } from '../local/runtime.mjs';
import { createBackup } from '../local/backup.mjs';
import { restoreBackup } from '../local/restore.mjs';
import { withPersistence } from '../local/backup-snapshot.mjs';
import { applyAccessApply, exportAccessLedger, planAccessApply } from '../local/restore-access.mjs';
import { digestJson } from '../local/backup-common.mjs';
import { seedSource, restoreAndApply, deleteSourceUser, DAY } from './retention-restore-helpers.mjs';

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
