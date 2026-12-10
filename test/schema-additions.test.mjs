import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyMigration, start } from '../local/runtime.mjs';

const migrations = new URL('../migrations/', import.meta.url);
const additionsVersion = '0022_schema_additions.sql';
const historicalThrough = '0020_delivery_workflow.sql';
const addedObjects = [
  ['table', 'catalog_user_handovers'],
  ['index', 'catalog_user_handover_successor'],
  ['index', 'ticket_assignee'],
  ['index', 'ticket_status'],
];

const oldUserHandoverBlock =
`-- Global successor chain from 1a user handover. New applications resolve fixed
-- approvers through this table; the request-level table above is only for
-- requests that were already pending at the time of the handover.
CREATE TABLE catalog_user_handovers (
  old_user_id TEXT NOT NULL REFERENCES users(id),
  successor_id TEXT NOT NULL REFERENCES users(id),
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (old_user_id, successor_id),
  CHECK (old_user_id != successor_id)
);
CREATE INDEX catalog_user_handover_successor
  ON catalog_user_handovers(successor_id, occurred_at DESC);

`;

const oldDeskIndexBlock =
`-- Queue filters reuse the existing group/owner indexes. These two cover the
-- common "my assigned work" and status-filtered desk lists.
CREATE INDEX ticket_assignee ON tickets(assignee_id, status, updated_at DESC);
CREATE INDEX ticket_status ON tickets(status, updated_at DESC);

`;

// Snapshot the current migration files before building each historical
// distribution, so another process adding the reserved 0021 or later files
// cannot change that test's inputs mid-run.
async function migrationSnapshot(dir) {
  await mkdir(dir, { recursive: true });
  for (const file of await readdir(migrations)) {
    if (/^\d+_.+\.sql$/.test(file)) {
      await copyFile(new URL(file, migrations), join(dir, file));
    }
  }
  return dir;
}

// Build the historical distributions reproduced by schema-parity.log from the
// stable snapshot. Files after 0020 are excluded, except the additions under
// test, so 0021 and later work remain outside this test's scope.
async function materialize(sourceDir, dir, { old0006 = false, old0013 = false, additions = false } = {}) {
  await mkdir(dir, { recursive: true });
  for (const file of await readdir(sourceDir)) {
    if (!/^\d+_.+\.sql$/.test(file)) continue;
    if (file > historicalThrough && !(additions && file === additionsVersion)) continue;
    let sql = await readFile(join(sourceDir, file), 'utf8');
    if (old0006 && file === '0006_approval_runtime.sql') {
      const currentPk = '  PRIMARY KEY (request_id, content_version, step_index, old_user_id, successor_id),';
      assert.ok(sql.includes(currentPk), 'current 0006 should contain the successor-aware PK');
      sql = sql.replace(
        currentPk,
        '  PRIMARY KEY (request_id, content_version, step_index, old_user_id),',
      );
      assert.ok(sql.includes(oldUserHandoverBlock), 'current 0006 should contain the global handover table');
      sql = sql.replace(oldUserHandoverBlock, '');
    }
    if (old0013 && file === '0013_desk.sql') {
      assert.ok(sql.includes(oldDeskIndexBlock), 'current 0013 should contain both desk indexes');
      sql = sql.replace(oldDeskIndexBlock, '');
    }
    await writeFile(join(dir, file), sql);
  }
  return dir;
}

async function schemaRow(db, type, name) {
  return (await db.prepare('SELECT name,sql FROM sqlite_master WHERE type = ? AND name = ?')
    .bind(type, name).first()) ?? null;
}

async function schemaNames(db) {
  const rows = (await db.prepare(`SELECT type,name FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name`).all()).results;
  return rows.map((row) => `${row.type}:${row.name}`);
}

async function schemaMap(db) {
  const rows = (await db.prepare(`SELECT type,name,sql FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%'`).all()).results;
  return new Map(rows.map((row) => [`${row.type}:${row.name}`, row.sql ?? '']));
}

async function differingObjects(left, right) {
  const leftSchema = await schemaMap(left);
  const rightSchema = await schemaMap(right);
  const keys = new Set([...leftSchema.keys(), ...rightSchema.keys()]);
  return [...keys]
    .filter((key) => leftSchema.get(key) !== rightSchema.get(key))
    .sort();
}

async function addedFingerprint(db) {
  const result = {};
  for (const [type, name] of addedObjects) {
    const row = await schemaRow(db, type, name);
    assert.ok(row, `${type} ${name} should exist`);
    result[`${type}:${name}`] = type === 'table'
      ? {
          sql: row.sql,
          columns: (await db.prepare(`PRAGMA table_info(${name})`).all()).results,
          foreignKeys: (await db.prepare(`PRAGMA foreign_key_list(${name})`).all()).results,
        }
      : {
          sql: row.sql,
          columns: (await db.prepare(`PRAGMA index_info(${name})`).all()).results,
          order: (await db.prepare(`PRAGMA index_xinfo(${name})`).all()).results,
        };
  }
  return result;
}

async function indexColumns(db, name) {
  return (await db.prepare(`PRAGMA index_info(${name})`).all()).results
    .map((row) => row.name);
}

async function rows(db, table, order) {
  return (await db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all()).results;
}

async function preservedSnapshot(db) {
  return {
    users: await rows(db, 'users', 'id'),
    tickets: await rows(db, 'tickets', 'number'),
    approverHandovers: await rows(
      db,
      'catalog_approver_handovers',
      'request_id,content_version,step_index,old_user_id,successor_id',
    ),
    userHandovers: await rows(db, 'catalog_user_handovers', 'old_user_id,successor_id'),
  };
}

async function ledgerVersions(db) {
  return (await db.prepare('SELECT version FROM local_migrations ORDER BY version').all()).results
    .map((row) => row.version);
}

async function assertIntegrity(db, label) {
  assert.deepEqual(
    (await db.prepare('PRAGMA foreign_key_check').all()).results,
    [],
    `${label} foreign key violations`,
  );
  assert.equal(await db.prepare('PRAGMA quick_check').first('quick_check'), 'ok', `${label} quick_check`);
}

async function seedApproverHandoverEvidence(db) {
  const at = '2026-12-09T02:00:00.000Z';
  await db.batch([
    db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,ticket_id,created_at,updated_at)
      VALUES ('legacy-approver-request','pc-loan',1,'requester','manager','service-owner',2,1,'owner',NULL,?,?)`)
      .bind(at, at),
    db.prepare(`INSERT INTO catalog_approver_handovers
      (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
      VALUES ('legacy-approver-request',1,0,'manager','agent',?)`).bind(at),
    db.prepare(`INSERT INTO catalog_approver_handovers
      (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
      VALUES ('legacy-approver-request',1,1,'service-owner','platform-agent',?)`).bind(at),
  ]);
}

async function seedUserHandoverChain(db) {
  const at = '2026-12-09T03:00:00.000Z';
  const later = '2026-12-09T03:01:00.000Z';
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO catalog_user_handovers(old_user_id,successor_id,occurred_at)
      VALUES ('manager','agent',?)`).bind(at),
    db.prepare(`INSERT OR IGNORE INTO catalog_user_handovers(old_user_id,successor_id,occurred_at)
      VALUES ('agent','platform-agent',?)`).bind(later),
  ]);
}

// Mirrors the resolver in src/workflow-runtime.ts so the old database proves
// the new-version query works after the forward migration.
async function resolveSuccessor(db, start) {
  let current = start;
  const seen = new Set([current]);
  for (let depth = 0; depth < 10; depth += 1) {
    const row = await db.prepare(`SELECT successor_id FROM catalog_user_handovers
      WHERE old_user_id = ? ORDER BY occurred_at DESC,rowid DESC LIMIT 1`)
      .bind(current).first();
    if (!row || seen.has(row.successor_id)) break;
    current = row.successor_id;
    seen.add(current);
  }
  return current;
}

async function assertRestartStable(app, { persist, migrationsDir, expected, label }) {
  const ledger = await ledgerVersions(app.db);
  const fingerprint = await addedFingerprint(app.db);
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await app.mf.dispose();
    app = await start({ persist, migrationsDir });
    assert.deepEqual(await ledgerVersions(app.db), ledger, `${label} restart ${attempt} ledger`);
    assert.deepEqual(await addedFingerprint(app.db), fingerprint, `${label} restart ${attempt} schema`);
    assert.deepEqual(await preservedSnapshot(app.db), expected, `${label} restart ${attempt} data`);
    await assertIntegrity(app.db, `${label} restart ${attempt}`);
  }
  return app;
}

test('adds the missing 0006 handover objects to an old applied database', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-schema-additions-0006-'));
  let app;
  let fresh;
  try {
    const sourceDir = await migrationSnapshot(join(dir, 'source-migrations'));
    const oldDir = await materialize(sourceDir, join(dir, 'old-migrations'), { old0006: true });
    const upgradeDir = await materialize(
      sourceDir,
      join(dir, 'upgrade-migrations'),
      { old0006: true, additions: true },
    );
    const freshDir = await materialize(
      sourceDir,
      join(dir, 'fresh-migrations'),
      { additions: true },
    );
    const persist = join(dir, 'old-database');
    const freshPersist = join(dir, 'fresh-database');

    app = await start({ persist, migrationsDir: oldDir });
    assert.equal(await schemaRow(app.db, 'table', 'catalog_user_handovers'), null);
    assert.equal(await schemaRow(app.db, 'index', 'catalog_user_handover_successor'), null);
    assert.ok(await schemaRow(app.db, 'index', 'ticket_assignee'));
    assert.ok(await schemaRow(app.db, 'index', 'ticket_status'));

    const oldApproverTable = await schemaRow(app.db, 'table', 'catalog_approver_handovers');
    assert.ok(oldApproverTable);
    assert.match(
      oldApproverTable.sql,
      /PRIMARY KEY \(request_id, content_version, step_index, old_user_id\),/,
    );

    await seedApproverHandoverEvidence(app.db);
    const usersBefore = await rows(app.db, 'users', 'id');
    const ticketsBefore = await rows(app.db, 'tickets', 'number');
    const approverBefore = await rows(
      app.db,
      'catalog_approver_handovers',
      'request_id,content_version,step_index,old_user_id,successor_id',
    );
    assert.equal(approverBefore.length, 2);

    const additionsSql = await readFile(join(sourceDir, additionsVersion), 'utf8');
    assert.equal(
      await applyMigration(app.db, additionsVersion, additionsSql, additionsVersion),
      true,
      '0022 should apply to the old ledger',
    );
    assert.equal(
      await applyMigration(app.db, additionsVersion, additionsSql, additionsVersion),
      false,
      '0022 should be skipped once ledgered',
    );

    assert.ok(await schemaRow(app.db, 'table', 'catalog_user_handovers'));
    assert.ok(await schemaRow(app.db, 'index', 'catalog_user_handover_successor'));
    assert.deepEqual(await indexColumns(app.db, 'catalog_user_handover_successor'),
      ['successor_id', 'occurred_at']);

    assert.deepEqual(await schemaRow(app.db, 'table', 'catalog_approver_handovers'),
      oldApproverTable, '0022 must leave the old approver handover PK unchanged');
    assert.deepEqual(await rows(app.db, 'users', 'id'), usersBefore, 'users are preserved');
    assert.deepEqual(await rows(app.db, 'tickets', 'number'), ticketsBefore, 'tickets are preserved');
    assert.deepEqual(
      await rows(app.db, 'catalog_approver_handovers',
        'request_id,content_version,step_index,old_user_id,successor_id'),
      approverBefore,
      'existing approver handover rows are preserved',
    );

    await seedUserHandoverChain(app.db);
    assert.equal(await resolveSuccessor(app.db, 'manager'), 'platform-agent');
    await assertIntegrity(app.db, 'old 0006 upgraded');

    const expected = await preservedSnapshot(app.db);

    fresh = await start({ persist: freshPersist, migrationsDir: freshDir });
    assert.deepEqual(await addedFingerprint(app.db), await addedFingerprint(fresh.db),
      'upgraded and fresh additions have the same meaning');
    assert.deepEqual(await schemaNames(app.db), await schemaNames(fresh.db),
      'no missing or extra schema objects');
    assert.deepEqual(await differingObjects(app.db, fresh.db),
      ['table:catalog_approver_handovers'],
      'only the reserved 0021 handover-table repair remains different');
    await assertIntegrity(fresh.db, 'fresh');

    app = await assertRestartStable(app, {
      persist,
      migrationsDir: upgradeDir,
      expected,
      label: 'old 0006 upgraded',
    });
  } finally {
    await app?.mf.dispose();
    await fresh?.mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('normal startup adds the missing 0013 desk indexes to an old applied database', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-schema-additions-0013-'));
  let app;
  let fresh;
  try {
    const sourceDir = await migrationSnapshot(join(dir, 'source-migrations'));
    const oldDir = await materialize(sourceDir, join(dir, 'old-migrations'), { old0013: true });
    const upgradeDir = await materialize(
      sourceDir,
      join(dir, 'upgrade-migrations'),
      { old0013: true, additions: true },
    );
    const freshDir = await materialize(
      sourceDir,
      join(dir, 'fresh-migrations'),
      { additions: true },
    );
    const persist = join(dir, 'old-database');
    const freshPersist = join(dir, 'fresh-database');

    app = await start({ persist, migrationsDir: oldDir });
    assert.equal(await schemaRow(app.db, 'index', 'ticket_assignee'), null);
    assert.equal(await schemaRow(app.db, 'index', 'ticket_status'), null);
    assert.ok(await schemaRow(app.db, 'table', 'catalog_user_handovers'));
    const userHandoverTable = await schemaRow(app.db, 'table', 'catalog_user_handovers');

    await seedUserHandoverChain(app.db);
    const usersBefore = await rows(app.db, 'users', 'id');
    const ticketsBefore = await rows(app.db, 'tickets', 'number');
    const handoversBefore = await rows(app.db, 'catalog_user_handovers', 'old_user_id,successor_id');
    assert.equal(handoversBefore.length, 2);

    await app.mf.dispose();
    app = await start({ persist, migrationsDir: upgradeDir });

    assert.equal(
      await app.db.prepare('SELECT count(*) AS n FROM local_migrations WHERE version = ?')
        .bind(additionsVersion).first('n'),
      1,
      'startup should ledger 0022 exactly once',
    );
    assert.ok(await schemaRow(app.db, 'index', 'ticket_assignee'));
    assert.ok(await schemaRow(app.db, 'index', 'ticket_status'));
    assert.deepEqual(await indexColumns(app.db, 'ticket_assignee'),
      ['assignee_id', 'status', 'updated_at']);
    assert.deepEqual(await indexColumns(app.db, 'ticket_status'), ['status', 'updated_at']);

    assert.deepEqual(await schemaRow(app.db, 'table', 'catalog_user_handovers'),
      userHandoverTable, 'existing global handover table is unchanged');
    assert.deepEqual(await rows(app.db, 'users', 'id'), usersBefore, 'users are preserved');
    assert.deepEqual(await rows(app.db, 'tickets', 'number'), ticketsBefore, 'tickets are preserved');
    assert.deepEqual(
      await rows(app.db, 'catalog_user_handovers', 'old_user_id,successor_id'),
      handoversBefore,
      'existing global handover rows are preserved',
    );
    assert.equal(await resolveSuccessor(app.db, 'manager'), 'platform-agent');
    await assertIntegrity(app.db, 'old 0013 upgraded');

    const expected = await preservedSnapshot(app.db);

    fresh = await start({ persist: freshPersist, migrationsDir: freshDir });
    assert.deepEqual(await addedFingerprint(app.db), await addedFingerprint(fresh.db),
      'upgraded and fresh additions have the same meaning');
    assert.deepEqual(await schemaNames(app.db), await schemaNames(fresh.db),
      'no missing or extra schema objects');
    assert.deepEqual(await differingObjects(app.db, fresh.db), [],
      'old 0013 and fresh schemas converge');
    await assertIntegrity(fresh.db, 'fresh');

    app = await assertRestartStable(app, {
      persist,
      migrationsDir: upgradeDir,
      expected,
      label: 'old 0013 upgraded',
    });
  } finally {
    await app?.mf.dispose();
    await fresh?.mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
