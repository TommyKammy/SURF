import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';

const migrations = new URL('../migrations/', import.meta.url);
const chainVersion = '0021_approver_handover_chain.sql';
const repeatVersion = '0024_repeat_approver_handover.sql';
const additionsVersion = '0022_schema_additions.sql';
const historicalThrough = '0020_delivery_workflow.sql';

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

async function migrationSnapshot(dir) {
  await mkdir(dir, { recursive: true });
  for (const file of await readdir(migrations)) {
    if (/^\d+_.+\.sql$/.test(file)) {
      await copyFile(new URL(file, migrations), join(dir, file));
    }
  }
  return dir;
}

async function materialize(sourceDir, dir, { old0006 = false, upgrade = false } = {}) {
  await mkdir(dir, { recursive: true });
  for (const file of await readdir(sourceDir)) {
    if (!/^\d+_.+\.sql$/.test(file)) continue;
    const afterHistory = file > historicalThrough;
    const repair = file === chainVersion || file === repeatVersion || file === additionsVersion;
    if (afterHistory && !(upgrade && repair)) continue;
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
    await writeFile(join(dir, file), sql);
  }
  return dir;
}

async function rows(db, table, order) {
  return (await db.prepare(`SELECT * FROM ${table} ORDER BY ${order}`).all()).results;
}

async function handoverRows(db, order = 'request_id,content_version,step_index,old_user_id,successor_id') {
  return (await db.prepare(`SELECT request_id,content_version,step_index,old_user_id,successor_id,occurred_at
    FROM catalog_approver_handovers ORDER BY ${order}`).all()).results;
}

async function schemaMap(db) {
  const rows = (await db.prepare(`SELECT type,name,sql FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%'`).all()).results;
  return new Map(rows.map((row) => [`${row.type}:${row.name}`, row.sql ?? '']));
}

function nodeSchemaMap(db) {
  const rows = db.prepare(`SELECT type,name,sql FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%'`).all();
  return new Map(rows.map((row) => [`${row.type}:${row.name}`, row.sql ?? '']));
}

async function differingObjects(left, right) {
  const leftSchema = await schemaMap(left);
  const rightSchema = right instanceof DatabaseSync ? nodeSchemaMap(right) : await schemaMap(right);
  const keys = new Set([...leftSchema.keys(), ...rightSchema.keys()]);
  return [...keys]
    .filter((key) => leftSchema.get(key) !== rightSchema.get(key))
    .sort();
}

async function tableColumns(db, table) {
  return (await db.prepare(`PRAGMA table_info(${table})`).all()).results;
}

async function assertIntegrity(db, label) {
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, [],
    `${label} foreign key violations`);
  assert.equal(await db.prepare('PRAGMA quick_check').first('quick_check'), 'ok', `${label} quick_check`);
}

async function seedEvidence(db) {
  const at = '2026-12-09T02:00:00.000Z';
  const route = JSON.stringify({
    steps: [{ key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: 'service-owner' }],
  });
  await db.batch([
    db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind('evt-handover-audit', 'requester', '00000000-0000-4000-8000-000000000021',
        'catalog.submit', 'request-0021', 'a'.repeat(64),
        '00000000-0000-4000-8000-000000000022', at, '{"before":"kept"}'),
    db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,
       created_at,updated_at,route_json,route_digest,step_index,workflow_state)
      VALUES ('request-0021','pc-loan',1,'requester','manager','service-owner',1,1,'owner',?,?,?,?,0,'step-0')`)
      .bind(at, at, route, 'f'.repeat(64)),
    db.prepare(`INSERT INTO catalog_approver_handovers
      (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
      VALUES ('request-0021',1,1,'manager','admin',?)`).bind(at),
  ]);
}

async function updateOwner(db, owner, at) {
  await db.prepare(`UPDATE catalog_requests SET owner_id = ?, version = version + 1, updated_at = ?
    WHERE id = 'request-0021'`).bind(owner, at).run();
}

async function resolvedApprover(db) {
  return db.prepare(`SELECT COALESCE((
    SELECT h.successor_id FROM catalog_approver_handovers h
    WHERE h.request_id = r.id AND h.content_version = r.content_version
      AND h.step_index = r.step_index
      AND h.old_user_id = json_extract(r.route_json,
        '$.steps[' || COALESCE(r.step_index,0) || '].approver_id')
    ORDER BY h.occurred_at DESC,h.rowid DESC LIMIT 1
  ), json_extract(r.route_json,
    '$.steps[' || COALESCE(r.step_index,0) || '].approver_id')) AS approver
  FROM catalog_requests r WHERE r.id = 'request-0021'`).first('approver');
}

test('0021 repairs the old four-column handover key without losing rows or audit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-forward-0021-'));
  let old;
  let upgraded;
  try {
    const sourceDir = await migrationSnapshot(join(dir, 'source-migrations'));
    const oldDir = await materialize(sourceDir, join(dir, 'old-migrations'), { old0006: true });
    const upgradeDir = await materialize(
      sourceDir,
      join(dir, 'upgrade-migrations'),
      { old0006: true, upgrade: true },
    );
    const freshDir = await materialize(
      sourceDir,
      join(dir, 'fresh-migrations'),
      { upgrade: true },
    );
    const persist = join(dir, 'old-database');

    old = await start({ persist, migrationsDir: oldDir });
    const oldTable = (await old.db.prepare(`SELECT sql FROM sqlite_master
      WHERE type = 'table' AND name = 'catalog_approver_handovers'`).first()).sql;
    assert.match(oldTable, /PRIMARY KEY \(request_id, content_version, step_index, old_user_id\),/);
    assert.equal((await old.db.prepare(`SELECT name FROM sqlite_master
      WHERE name = 'catalog_user_handovers'`).first()), null);
    await seedEvidence(old.db);

    const preserved = {
      users: await rows(old.db, 'users', 'id'),
      tickets: await rows(old.db, 'tickets', 'number'),
      operations: await rows(old.db, 'operations', 'event_id'),
      request: await rows(old.db, 'catalog_requests', 'id'),
      handovers: await handoverRows(old.db),
    };
    assert.equal(preserved.handovers.length, 1);

    await old.mf.dispose();
    old = null;
    upgraded = await start({ persist, migrationsDir: upgradeDir });

    assert.equal(await upgraded.db.prepare('SELECT count(*) AS n FROM local_migrations WHERE version = ?')
      .bind(chainVersion).first('n'), 1, '0021 is ledgered exactly once');
    assert.equal(await upgraded.db.prepare('SELECT count(*) AS n FROM local_migrations WHERE version = ?')
      .bind(additionsVersion).first('n'), 1, '0022 still applies after 0021');

    const pk = (await tableColumns(upgraded.db, 'catalog_approver_handovers'))
      .filter((column) => column.pk > 0)
      .sort((left, right) => left.pk - right.pk)
      .map((column) => column.name);
    assert.deepEqual(pk, ['event_seq']);
    assert.ok(await upgraded.db.prepare(`SELECT 1 FROM sqlite_master
      WHERE type = 'index' AND name = 'catalog_approver_handover_event'`).first(),
    'the repeat handover event key exists');

    assert.deepEqual(await rows(upgraded.db, 'users', 'id'), preserved.users);
    assert.deepEqual(await rows(upgraded.db, 'tickets', 'number'), preserved.tickets);
    assert.deepEqual(await rows(upgraded.db, 'operations', 'event_id'), preserved.operations);
    assert.deepEqual(await rows(upgraded.db, 'catalog_requests', 'id'), preserved.request);
    assert.deepEqual(
      await handoverRows(upgraded.db),
      preserved.handovers,
      'old handover rows are preserved by the rebuild',
    );

    const deliveryTrigger = await upgraded.db.prepare(`SELECT sql FROM sqlite_master
      WHERE type = 'trigger' AND name = 'delivery_catalog_handover'`).first();
    assert.ok(deliveryTrigger?.sql, 'the 0020 delivery trigger survives the table rebuild');

    await updateOwner(upgraded.db, 'agent', '2026-12-09T03:00:00.000Z');
    await updateOwner(upgraded.db, 'platform-agent', '2026-12-09T03:01:00.000Z');
    const chain = await handoverRows(upgraded.db, 'occurred_at,rowid');
    assert.deepEqual(
      chain.filter((row) => row.step_index === 0).map((row) => [row.old_user_id, row.successor_id]),
      [['service-owner', 'agent'], ['service-owner', 'platform-agent']],
    );
    assert.equal(await resolvedApprover(upgraded.db), 'platform-agent');
    const notifications = await upgraded.db.prepare(`SELECT count(*) AS n FROM delivery_events
      WHERE aggregate_id = 'request-0021' AND event_type = 'catalog.approval_required'`).first('n');
    assert.equal(notifications, 2, 'both handovers still reach the delivery outbox');

    await updateOwner(upgraded.db, 'service-owner', '2026-12-09T03:02:00.000Z');
    const returned = await upgraded.db.prepare(`SELECT successor_id FROM catalog_approver_handovers
      WHERE request_id = 'request-0021' AND step_index = 0 AND old_user_id = 'service-owner'
      ORDER BY occurred_at DESC,rowid DESC LIMIT 1`).first('successor_id');
    assert.equal(returned, 'service-owner', 'a return to the pinned approver is recorded');
    assert.equal(await resolvedApprover(upgraded.db), 'service-owner');
    assert.equal((await handoverRows(upgraded.db)).length,
    preserved.handovers.length + 3, 'the return is append-only');

    await updateOwner(upgraded.db, 'agent', '2026-12-09T03:03:00.000Z');
    assert.equal(await resolvedApprover(upgraded.db), 'agent',
      'a previously used successor can take over again');
    const repeated = await handoverRows(upgraded.db, 'occurred_at,rowid');
    assert.deepEqual(
      repeated.filter((row) => row.step_index === 0)
        .map((row) => [row.old_user_id, row.successor_id]),
      [
        ['service-owner', 'agent'],
        ['service-owner', 'platform-agent'],
        ['service-owner', 'service-owner'],
        ['service-owner', 'agent'],
      ],
      'the repeated A->B handover is a separate history row',
    );
    assert.equal(repeated.length, preserved.handovers.length + 4,
      'every handover event is retained');
    assert.equal(await upgraded.db.prepare(`SELECT count(*) AS n FROM delivery_events
      WHERE aggregate_id = 'request-0021' AND event_type = 'catalog.approval_required'`)
      .first('n'), 4, 'each handover event reaches the delivery outbox');

    await assertIntegrity(upgraded.db, 'upgraded');

    const freshDb = new DatabaseSync(':memory:');
    try {
      freshDb.exec('CREATE TABLE local_migrations (version TEXT PRIMARY KEY NOT NULL)');
      for (const file of (await readdir(freshDir)).filter((name) => /^\d+_.+\.sql$/.test(name)).sort()) {
        freshDb.exec(await readFile(join(freshDir, file), 'utf8'));
      }
      assert.deepEqual(await differingObjects(upgraded.db, freshDb), [],
        'old and fresh databases converge on the same schema and triggers');
      assert.deepEqual(freshDb.prepare('PRAGMA foreign_key_check').all(), []);
      assert.equal(freshDb.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    } finally {
      freshDb.close();
    }
  } finally {
    await old?.mf.dispose();
    await upgraded?.mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
