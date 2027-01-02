import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../local/runtime.mjs';
import { restoreBackup } from '../local/restore.mjs';
import { withPersistence } from '../local/backup-snapshot.mjs';
import { applyAccessApply, planAccessApply } from '../local/restore-access.mjs';
import { companyOptions } from '../local/company.mjs';
import { tempDir, companyConfig, seedSource, restoreAndApply, readState, DAY } from './retention-restore-helpers.mjs';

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
