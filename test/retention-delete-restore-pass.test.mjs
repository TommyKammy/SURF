import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { withPersistence } from '../local/backup-snapshot.mjs';
import { runRestoreRetentionDeletion } from '../dist/index.js';
import { companyOptions } from '../local/company.mjs';
import { seedSource, restoreAndApply, DAY } from './retention-restore-helpers.mjs';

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
