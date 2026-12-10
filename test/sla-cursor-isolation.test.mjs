import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { splitSqlStatements } from '../local/sql-statements.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const now = '2026-12-09T03:00:00.000Z';
const helpdeskFirst = '40000000-0000-4000-8000-000000000001';
const platformOverdue = '40000000-0000-4000-8000-000000000002';
const helpdeskSecond = '40000000-0000-4000-8000-000000000003';
const platformSecond = '40000000-0000-4000-8000-000000000004';

const baseSeed = `
INSERT INTO users (id,issuer,subject,name,role,department) VALUES
  ('requester','urn:surf:local','requester','佐藤 美咲','requester','総務'),
  ('admin','urn:surf:local','admin','高橋 蓮','admin','IT'),
  ('helpdesk-agent','urn:surf:local','helpdesk-agent','青木 直樹','agent','IT'),
  ('platform-agent','urn:surf:local','platform-agent','杉山 遥','agent','IT');
INSERT INTO memberships (user_id,group_id) VALUES
  ('helpdesk-agent','helpdesk'),
  ('platform-agent','platform');
INSERT INTO local_sessions(token,user_id,expires_at) VALUES
  ('sla-cursor-admin','admin',unixepoch()+3600),
  ('sla-cursor-helpdesk-agent','helpdesk-agent',unixepoch()+3600),
  ('sla-cursor-platform-agent','platform-agent',unixepoch()+3600);
INSERT INTO sla_calendar_revisions
  (revision,business_days,start_time,end_time,holidays,alert_lead_minutes,
   escalation_after_minutes,escalation_group_id,created_at,created_by)
VALUES (2,'[1,2,3,4,5]','09:00','17:30','[]',30,100000,NULL,
  '2026-12-09T00:00:00.000Z',NULL);
UPDATE sla_calendar_state
  SET current_revision = 2,version = version + 1,
    updated_at = '2026-12-09T00:00:00.000Z',updated_by = NULL
  WHERE id = 1;
`;

let mf;
let db;
let api;
let tempDir;
let bundleDir;

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'surf-sla-cursor-db-'));
  bundleDir = await mkdtemp(join(tmpdir(), 'surf-sla-cursor-bundle-'));
  const worker = join(tempDir, 'worker.mjs');
  await writeFile(worker, 'export default { fetch() { return new Response("ok"); } };');
  mf = new Miniflare({ ...convertV4MiniflareOptions({
    compatibilityDate: '2026-12-08',
    modules: [{ type: 'ESModule', path: worker }],
    modulesRoot: tempDir,
    d1Databases: { DB: 'sla-cursor-' + crypto.randomUUID() },
  }), telemetry: { enabled: false }, enableDevRegistry: false });
  const base = await mf.getD1Database('DB');
  await applyAllMigrations(base);
  await applySql(base, baseSeed);
  db = base.withSession('first-primary');

  const bridge = join(bundleDir, 'bridge.ts');
  await writeFile(bridge, `export * from ${JSON.stringify(join(root, 'src/ticket-sla.ts'))};`);
  await build({
    entryPoints: [bridge],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outfile: join(bundleDir, 'bridge.mjs'),
    logLevel: 'silent',
  });
  api = await import(pathToFileURL(join(bundleDir, 'bridge.mjs')).href);

  await seedTickets();
});

after(async () => {
  await mf?.dispose();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
  if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
});

function statements(sql) {
  return splitSqlStatements(sql, 'sla-cursor-isolation.test.mjs');
}

async function applySql(database, sql) {
  await database.batch(statements(sql).map((part) => database.prepare(part)));
}

async function applyAllMigrations(database) {
  const files = (await readdir(join(root, 'migrations')))
    .filter((file) => /^\d+_.+\.sql$/.test(file)).sort();
  for (const file of files) {
    await applySql(database, await readFile(join(root, 'migrations', file), 'utf8'));
  }
}

function ticketStatement({
  id, title, updatedAt, createdAt = updatedAt, group, assignee, priority = 4,
}) {
  const severity = priority === 1 ? 3 : 1;
  return db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, 'requester', title, 'SLA cursor isolation fixture.', 'other',
    severity, severity, 'open', group, assignee, '', createdAt, updatedAt, null, 'incident',
  );
}

async function seedTickets() {
  await db.batch([
    ticketStatement({
      id: helpdeskFirst, title: 'Helpdesk quiet first',
      updatedAt: '2026-12-09T02:40:00.000Z',
      group: 'helpdesk', assignee: 'helpdesk-agent',
    }),
    ticketStatement({
      id: platformOverdue, title: 'Platform overdue between helpdesk rows',
      updatedAt: '2026-12-09T02:41:00.000Z',
      createdAt: '2026-12-01T00:00:00.000Z',
      group: 'platform', assignee: 'platform-agent', priority: 1,
    }),
    ticketStatement({
      id: helpdeskSecond, title: 'Helpdesk quiet second',
      updatedAt: '2026-12-09T02:42:00.000Z',
      group: 'helpdesk', assignee: 'helpdesk-agent',
    }),
    ticketStatement({
      id: platformSecond, title: 'Platform quiet tail',
      updatedAt: '2026-12-09T02:43:00.000Z',
      group: 'platform', assignee: 'platform-agent',
    }),
  ]);
  await db.prepare(`UPDATE ticket_sla SET first_response_at = ?
    WHERE ticket_id = ?`).bind('2026-12-01T00:10:00.000Z', platformOverdue).run();
}

async function context(persona, operation = crypto.randomUUID()) {
  const actor = await db.prepare(`SELECT id,role,name,department,authz_version FROM users
    WHERE id = ? AND active = 1`).bind(persona).first();
  assert.ok(actor, 'test actor exists');
  return {
    db,
    actor,
    request: new Request('http://127.0.0.1/api/v1/sla-cursor', {
      method: 'POST',
      headers: { 'idempotency-key': operation },
    }),
    correlation: crypto.randomUUID(),
    session: 'sla-cursor-' + persona,
  };
}

async function operationCount() {
  return Number((await db.prepare('SELECT count(*) AS n FROM operations').first()).n);
}

async function cursors() {
  const result = await db.prepare(`SELECT id,updated_at,ticket_id
    FROM ticket_sla_scan_cursors ORDER BY id`).all();
  return result.results.map((row) => [row.id, row.updated_at, row.ticket_id]);
}

test('group-limited manual scans cannot move the global scheduler cursor', async () => {
  const schema = await db.prepare(`SELECT sql FROM sqlite_master
    WHERE type = 'table' AND name = 'ticket_sla_scan_cursors'`).first();
  assert.ok(schema?.sql);
  assert.doesNotMatch(schema.sql, /CHECK\s*\(\s*id\s*=\s*'global'/i);
  assert.equal(await operationCount(), 0);

  const firstTick = await api.scanTicketSlaAlerts(await context('admin'), { now, limit: 1 });
  assert.deepEqual(firstTick.alerts, []);
  assert.equal(firstTick.operationId, null);
  assert.equal(await operationCount(), 0);
  assert.deepEqual(await cursors(), [
    ['global', '2026-12-09T02:40:00.000Z', helpdeskFirst],
  ]);

  const manualOperation = crypto.randomUUID();
  const manualContext = await context('helpdesk-agent', manualOperation);
  const manual = await api.scanTicketSlaAlerts(manualContext, { now, limit: 10, manual: true });
  assert.deepEqual(manual.alerts, []);
  assert.equal(manual.replay, false);
  assert.equal(await operationCount(), 1);
  assert.deepEqual(await cursors(), [
    ['actor:helpdesk-agent', '2026-12-09T02:42:00.000Z', helpdeskSecond],
    ['global', '2026-12-09T02:40:00.000Z', helpdeskFirst],
  ]);

  const replay = await api.scanTicketSlaAlerts(manualContext, { now, limit: 10, manual: true });
  assert.equal(replay.replay, true);
  assert.deepEqual(replay.alerts, []);
  assert.equal(await operationCount(), 1);
  assert.deepEqual(await cursors(), [
    ['actor:helpdesk-agent', '2026-12-09T02:42:00.000Z', helpdeskSecond],
    ['global', '2026-12-09T02:40:00.000Z', helpdeskFirst],
  ]);

  // If the helpdesk manual scan had advanced 'global' to helpdeskSecond, this
  // tick would start at platformSecond and miss the overdue platform ticket.
  const overdueTick = await api.scanTicketSlaAlerts(await context('admin'), { now, limit: 1 });
  assert.deepEqual(overdueTick.alerts.map((alert) => [alert.ticketId, alert.target, alert.kind]), [
    [platformOverdue, 'resolution', 'overdue'],
  ]);
  assert.equal(await operationCount(), 2);
  assert.deepEqual(await cursors(), [
    ['actor:helpdesk-agent', '2026-12-09T02:42:00.000Z', helpdeskSecond],
    ['global', '2026-12-09T02:41:00.000Z', platformOverdue],
  ]);

  const platformTick = await api.scanTicketSlaAlerts(await context('platform-agent'), { now, limit: 1 });
  assert.deepEqual(platformTick.alerts, []);
  assert.equal(platformTick.operationId, null);
  assert.equal(await operationCount(), 2);
  assert.deepEqual(await cursors(), [
    ['actor:helpdesk-agent', '2026-12-09T02:42:00.000Z', helpdeskSecond],
    ['actor:platform-agent', '2026-12-09T02:41:00.000Z', platformOverdue],
    ['global', '2026-12-09T02:41:00.000Z', platformOverdue],
  ]);
});

test('0025 adopts the lazy global-only cursor table and can run again', async () => {
  const migration = await readFile(
    new URL('../migrations/0025_sla_scan_cursor_scope.sql', import.meta.url), 'utf8');
  const parts = splitSqlStatements(migration, '0025_sla_scan_cursor_scope.sql');
  const legacy = new DatabaseSync(':memory:');
  try {
    legacy.exec(`CREATE TABLE ticket_sla_scan_cursors (
      id TEXT PRIMARY KEY NOT NULL CHECK (id = 'global'),
      updated_at TEXT NOT NULL,
      ticket_id TEXT NOT NULL,
      changed_at TEXT NOT NULL
    );
    INSERT INTO ticket_sla_scan_cursors (id,updated_at,ticket_id,changed_at)
    VALUES ('global','2026-12-09T02:40:00.000Z','${helpdeskFirst}','2026-12-09T02:40:00.000Z');`);

    for (const part of parts) legacy.exec(part);
    legacy.prepare(`INSERT INTO ticket_sla_scan_cursors (id,updated_at,ticket_id,changed_at)
      VALUES ('actor:test','2026-12-09T03:00:00.000Z',?, '2026-12-09T03:00:00.000Z')`)
      .run(platformSecond);
    for (const part of parts) legacy.exec(part);

    const rows = legacy.prepare(`SELECT id,updated_at,ticket_id,changed_at
      FROM ticket_sla_scan_cursors ORDER BY id`).all()
      .map((row) => [row.id, row.updated_at, row.ticket_id, row.changed_at]);
    assert.deepEqual(rows, [
      ['actor:test', '2026-12-09T03:00:00.000Z', platformSecond, '2026-12-09T03:00:00.000Z'],
      ['global', '2026-12-09T02:40:00.000Z', helpdeskFirst, '2026-12-09T02:40:00.000Z'],
    ]);
    assert.equal(legacy.prepare(`SELECT name FROM sqlite_master
      WHERE name = 'ticket_sla_scan_cursors_0025'`).get(), undefined);
    assert.equal(legacy.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  } finally {
    legacy.close();
  }

  const fresh = new DatabaseSync(':memory:');
  try {
    for (const part of parts) fresh.exec(part);
    for (const part of parts) fresh.exec(part);
    fresh.prepare(`INSERT INTO ticket_sla_scan_cursors (id,updated_at,ticket_id,changed_at)
      VALUES ('actor:fresh','','', '2026-12-09T03:00:00.000Z')`).run();
    assert.equal(fresh.prepare('SELECT count(*) AS n FROM ticket_sla_scan_cursors').get().n, 1);
    assert.equal(fresh.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  } finally {
    fresh.close();
  }
});
