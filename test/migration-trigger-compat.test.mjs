import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';

const migrations = new URL('../migrations/', import.meta.url);
const legacyFiles = [
  '0001_core.sql', '0002_request_and_policy.sql', '0003_service_catalog.sql',
  '0004_directory.sql', '0005_catalog_publications.sql', '0006_directory_guards.sql',
  '0007_ticket_sla.sql', '0008_attachments.sql', '0009_delivery.sql', '0010_assets.sql',
];
const compatVersion = '0016_trigger_compat.sql';
const triggerNames = [
  'membership_user_version_insert', 'membership_user_version_delete',
  'membership_user_version_update', 'delivery_sla_alert',
];
const preservedTables = {
  users: 'id',
  memberships: 'user_id,group_id',
  support_groups: 'id',
  tickets: 'number',
  replies: 'id',
  operations: 'event_id',
  catalog_requests: 'id',
  catalog_submissions: 'request_id,content_version',
  catalog_approvals: 'request_id,content_version,step',
  delivery_events: 'id',
  delivery_messages: 'id',
  delivery_event_dispatches: 'event_id',
  ticket_sla_alerts: 'id',
};

// The reference distribution used these definitions. Build a temporary legacy
// migrations directory from a stable snapshot of the current history so the
// test exercises the same already-applied path without depending on files
// outside the repository or on migrations added by another process mid-run.
async function migrationSnapshot(dir) {
  await mkdir(dir, { recursive: true });
  for (const file of await readdir(migrations)) {
    if (/^\d+_.+\.sql$/.test(file)) {
      await copyFile(new URL(file, migrations), join(dir, file));
    }
  }
  return dir;
}

async function legacyMigrations(sourceDir, dir) {
  await mkdir(dir, { recursive: true });
  for (const file of legacyFiles) {
    const source = await readFile(join(sourceDir, file), 'utf8');
    let sql = source;
    if (file === '0004_directory.sql') {
      const replacements = [
        [
          'CREATE TRIGGER membership_user_version_insert AFTER INSERT ON memberships\n' +
          'BEGIN UPDATE users SET version = version + 1 WHERE id = NEW.user_id; END;',
          'CREATE TRIGGER membership_user_version_insert AFTER INSERT ON memberships\n' +
          'BEGIN UPDATE users SET version = version + 1 WHERE id = NEW.user_id; UPDATE support_groups SET version = version + 1 WHERE id = NEW.group_id; END;',
        ],
        [
          'CREATE TRIGGER membership_user_version_delete AFTER DELETE ON memberships\n' +
          'BEGIN UPDATE users SET version = version + 1 WHERE id = OLD.user_id; END;',
          'CREATE TRIGGER membership_user_version_delete AFTER DELETE ON memberships\n' +
          'BEGIN UPDATE users SET version = version + 1 WHERE id = OLD.user_id; UPDATE support_groups SET version = version + 1 WHERE id = OLD.group_id; END;',
        ],
        [
          'CREATE TRIGGER membership_user_version_update AFTER UPDATE ON memberships\n' +
          'BEGIN UPDATE users SET version = version + 1 WHERE id IN (OLD.user_id,NEW.user_id); END;',
          'CREATE TRIGGER membership_user_version_update AFTER UPDATE ON memberships\n' +
          'BEGIN UPDATE users SET version = version + 1 WHERE id IN (OLD.user_id,NEW.user_id); UPDATE support_groups SET version = version + 1 WHERE id IN (OLD.group_id,NEW.group_id); END;',
        ],
      ];
      for (const [current, legacy] of replacements) {
        assert.ok(sql.includes(current), `${file} should contain the current trigger`);
        sql = sql.replace(current, legacy);
      }
    }
    if (file === '0006_directory_guards.sql') {
      const start = sql.indexOf('DROP TRIGGER IF EXISTS membership_user_version_insert;');
      const end = sql.indexOf('CREATE TRIGGER IF NOT EXISTS users_last_admin_guard');
      assert.ok(start > 0 && end > start, `${file} should contain the trigger replacement block`);
      sql = sql.slice(0, start) + sql.slice(end);
    }
    if (file === '0009_delivery.sql') {
      const end = sql.indexOf('\nCREATE TRIGGER delivery_sla_alert AFTER INSERT ON ticket_sla_alerts');
      assert.ok(end > 0, `${file} should contain the SLA alert trigger`);
      sql = sql.slice(0, end) + '\n';
    }
    await writeFile(join(dir, file), sql);
  }
  // These migrations did not exist in the reference distribution.
  return dir;
}

async function triggerMap(db) {
  const rows = (await db.prepare(
    "SELECT name,sql FROM sqlite_master WHERE type='trigger' ORDER BY name",
  ).all()).results;
  return new Map(rows.map((row) => [row.name, row.sql]));
}

async function tableColumns(db) {
  const result = {};
  for (const table of Object.keys(preservedTables)) {
    const rows = (await db.prepare(`PRAGMA table_info(${table})`).all()).results;
    result[table] = rows.map((row) => row.name);
  }
  return result;
}

async function snapshot(db, columns) {
  const projection = columns ?? await tableColumns(db);
  const result = {};
  for (const [table, order] of Object.entries(preservedTables)) {
    const selected = projection[table].join(',');
    const rows = (await db.prepare(`SELECT ${selected} FROM ${table} ORDER BY ${order}`).all()).results;
    result[table] = rows.map((row) => JSON.stringify(row)).sort();
  }
  return result;
}

async function seedBusinessEvidence(db) {
  const at = '2026-12-09T00:00:00.000Z';
  await db.batch([
    db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('compat-audit-event','admin','compat-operation','compat.audit','compat-target',
        'compat-request-hash','{"note":"preserve"}','compat-correlation',?)`).bind(at),
    db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,ticket_id,created_at,updated_at)
      VALUES ('compat-request','pc-loan',1,'requester','manager','service-owner',2,1,'owner',NULL,?,?)`)
      .bind(at, at),
    db.prepare(`INSERT INTO catalog_submissions
      (request_id,content_version,answers_json,submitted_at)
      VALUES ('compat-request',1,'{"reason":"preserve"}',?)`).bind(at),
    db.prepare(`INSERT INTO catalog_approvals
      (request_id,content_version,step,actor_id,decision,reason,event_id,decided_at)
      VALUES ('compat-request',1,'manager','manager','approve','preserve','compat-audit-event',?)`)
      .bind(at),
  ]);
}

async function login(app) {
  const origin = app.url.origin;
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return { origin, cookie: response.headers.get('set-cookie').split(';')[0] };
}

async function api(origin, cookie, path, payload, method) {
  const headers = { cookie };
  if (payload !== undefined) {
    Object.assign(headers, {
      origin, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
    });
  }
  const response = await fetch(origin + '/api/v1/' + path, {
    method: method ?? (payload === undefined ? 'GET' : 'POST'),
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const body = await response.json();
  assert.ok(response.ok, JSON.stringify(body));
  return body;
}

async function version(db, table, id) {
  return Number((await db.prepare(`SELECT version FROM ${table} WHERE id = ?`).bind(id).first('version')));
}

// Exercise the two behaviors that differ between the reference and current
// distributions. The result contains only deltas so an upgraded database with
// older group-version history can be compared with a fresh database.
async function exercise(app, label) {
  const db = app.db;
  const user = 'requester';
  const userId = async () => version(db, 'users', user);
  const groupVersion = async (id) => version(db, 'support_groups', id);
  const deltas = {};
  let userBefore = await userId();
  let helpdesk = await groupVersion('helpdesk');
  let platform = await groupVersion('platform');

  await db.prepare("INSERT INTO memberships(user_id,group_id) VALUES ('requester','helpdesk')").run();
  deltas.insert = {
    user: (await userId()) - userBefore,
    helpdesk: (await groupVersion('helpdesk')) - helpdesk,
    platform: (await groupVersion('platform')) - platform,
  };

  userBefore = await userId();
  helpdesk = await groupVersion('helpdesk');
  platform = await groupVersion('platform');
  await db.prepare("UPDATE memberships SET group_id = 'platform' WHERE user_id = 'requester' AND group_id = 'helpdesk'").run();
  deltas.update = {
    user: (await userId()) - userBefore,
    helpdesk: (await groupVersion('helpdesk')) - helpdesk,
    platform: (await groupVersion('platform')) - platform,
  };

  userBefore = await userId();
  helpdesk = await groupVersion('helpdesk');
  platform = await groupVersion('platform');
  await db.prepare("DELETE FROM memberships WHERE user_id = 'requester' AND group_id = 'platform'").run();
  deltas.delete = {
    user: (await userId()) - userBefore,
    helpdesk: (await groupVersion('helpdesk')) - helpdesk,
    platform: (await groupVersion('platform')) - platform,
  };

  const alertId = 'compat-alert';
  const at = '2026-12-09T01:00:00.000Z';
  const insertAlert = () => db.prepare(`INSERT OR IGNORE INTO ticket_sla_alerts
    (id,ticket_id,target,kind,due_at,created_at,group_id,remaining_minutes,overdue_minutes)
    VALUES (?, 'c0000000-0000-4000-8000-000000000001', 'resolution', 'due_soon', ?, ?, 'helpdesk', 10, 0)`)
    .bind(alertId, at, at).run();
  await insertAlert();
  await insertAlert();
  const event = await db.prepare(`SELECT id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at
    FROM delivery_events WHERE id = 'sla-alert:' || ?`).bind(alertId).first();
  const eventCount = await db.prepare('SELECT count(*) AS n FROM delivery_events WHERE id = ?')
    .bind('sla-alert:' + alertId).first('n');
  const alertCount = await db.prepare('SELECT count(*) AS n FROM ticket_sla_alerts WHERE id = ?')
    .bind(alertId).first('n');

  const session = await login(app);
  helpdesk = await groupVersion('helpdesk');
  const created = await api(session.origin, session.cookie, 'users', {
    name: '互換 確認', email: `compat-${label}@example.test`, role: 'agent',
    group_ids: ['helpdesk'],
  });
  const afterCreate = await groupVersion('helpdesk');

  return {
    membership: deltas,
    sla: { event, eventCount, alertCount },
    userCreate: {
      status: 201,
      groupDelta: afterCreate - helpdesk,
      userVersion: created.user?.version,
      memberGroups: created.user?.groups?.map((group) => group.id),
    },
  };
}

async function assertRestartStable(app, persist, migrationsDir, expected, label) {
  const columns = await tableColumns(app.db);
  const beforeLedger = (await app.db.prepare('SELECT version FROM local_migrations ORDER BY version').all())
    .results.map((row) => row.version);
  const beforeTriggers = await triggerMap(app.db);
  const beforeData = await snapshot(app.db, columns);
  try {
    for (let restart = 0; restart < 2; restart += 1) {
      await app.mf.dispose();
      app = await start({ persist, migrationsDir });
      assert.deepEqual(
        (await app.db.prepare('SELECT version FROM local_migrations ORDER BY version').all())
          .results.map((row) => row.version),
        beforeLedger,
        `${label} restart ${restart + 1} ledger`,
      );
      assert.deepEqual(await triggerMap(app.db), beforeTriggers, `${label} restart ${restart + 1} triggers`);
      assert.deepEqual(await snapshot(app.db, columns), beforeData, `${label} restart ${restart + 1} data`);
      assert.deepEqual(await snapshot(app.db, columns), expected, `${label} restart ${restart + 1} fixture`);
    }
  } catch (error) {
    await app?.mf.dispose().catch(() => {});
    throw error;
  }
  return app;
}

test('converges old and fresh databases on trigger behavior without replaying data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-trigger-compat-'));
  const sourceDir = await migrationSnapshot(join(dir, 'current-migrations'));
  const legacyDir = await legacyMigrations(sourceDir, join(dir, 'legacy-migrations'));
  const legacyPersist = join(dir, 'legacy-db');
  const freshPersist = join(dir, 'fresh-db');
  let legacy;
  let fresh;
  try {
    legacy = await start({ persist: legacyPersist, migrationsDir: legacyDir });
    const oldTriggers = await triggerMap(legacy.db);
    assert.match(oldTriggers.get('membership_user_version_insert'), /support_groups/);
    assert.equal(oldTriggers.has('delivery_sla_alert'), false);
    await seedBusinessEvidence(legacy.db);
    const legacyColumns = await tableColumns(legacy.db);
    const evidence = await snapshot(legacy.db, legacyColumns);
    assert.equal(evidence.tickets.length, 6);
    assert.equal(evidence.catalog_approvals.length, 1);
    assert.ok(evidence.operations.includes(JSON.stringify({
      event_id: 'compat-audit-event', actor_id: 'admin', operation_id: 'compat-operation',
      action: 'compat.audit', target_id: 'compat-target', request_hash: 'compat-request-hash',
      detail: '{"note":"preserve"}', correlation_id: 'compat-correlation', occurred_at: '2026-12-09T00:00:00.000Z',
      policy_revision: 1,
    })));

    await legacy.mf.dispose();
    legacy = await start({ persist: legacyPersist, migrationsDir: sourceDir });
    const applied = (await legacy.db.prepare('SELECT version FROM local_migrations WHERE version = ?')
      .bind(compatVersion).all()).results;
    assert.equal(applied.length, 1, 'compatibility migration applies once');
    assert.deepEqual(await snapshot(legacy.db, legacyColumns), evidence, 'upgrade preserves existing business data');

    fresh = await start({ persist: freshPersist, migrationsDir: sourceDir });
    assert.deepEqual(await triggerMap(legacy.db), await triggerMap(fresh.db), 'all triggers converge');

    const routine = async (db) => (await db.prepare(`SELECT version FROM local_migrations
      WHERE version IN ('0004_directory.sql','0006_directory_guards.sql','0009_delivery.sql')
      ORDER BY version`).all()).results.map((row) => row.version);
    assert.deepEqual(await routine(legacy.db), [
      '0004_directory.sql', '0006_directory_guards.sql', '0009_delivery.sql',
    ], 'historical ledger rows remain untouched');

    const upgraded = await exercise(legacy, 'legacy');
    const reference = await exercise(fresh, 'fresh');
    assert.deepEqual(upgraded.membership, reference.membership, 'membership version behavior matches');
    assert.deepEqual(upgraded.sla, reference.sla, 'new SLA alerts emit the same outbox event');
    assert.deepEqual(upgraded.userCreate, reference.userCreate, 'user creation bumps a group once');
    assert.deepEqual(upgraded.membership, {
      insert: { user: 1, helpdesk: 0, platform: 0 },
      update: { user: 1, helpdesk: 0, platform: 0 },
      delete: { user: 1, helpdesk: 0, platform: 0 },
    });
    assert.equal(upgraded.sla.eventCount, 1);
    assert.equal(upgraded.sla.alertCount, 1);
    assert.equal(upgraded.sla.event.event_type, 'ticket.sla.alert');
    assert.equal(upgraded.sla.event.dedupe_key, 'ticket.sla.alert:compat-alert');
    assert.equal(upgraded.userCreate.groupDelta, 1);

    const legacyAfter = await snapshot(legacy.db);
    const freshAfter = await snapshot(fresh.db);
    legacy = await assertRestartStable(legacy, legacyPersist, sourceDir, legacyAfter, 'upgraded database');
    fresh = await assertRestartStable(fresh, freshPersist, sourceDir, freshAfter, 'fresh database');
  } finally {
    await legacy?.mf.dispose();
    await fresh?.mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
