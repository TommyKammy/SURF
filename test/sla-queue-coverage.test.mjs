import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { splitSqlStatements } from '../local/sql-statements.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const now = '2026-12-09T03:00:00.000Z';
const fillerAt = '2026-12-09T02:55:00.000Z';
const overdueAt = '2026-12-09T02:56:00.000Z';
const overdueId = '20000000-0000-4000-8000-000000000001';
const pendingId = '30000000-0000-4000-8000-000000000001';
const fillerId = (index) => `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

const baseSeed = `
INSERT INTO users (id,issuer,subject,name,role,department) VALUES
  ('requester','urn:surf:local','requester','佐藤 美咲','requester','総務'),
  ('agent','urn:surf:local','agent','青木 直樹','agent','IT'),
  ('admin','urn:surf:local','admin','高橋 蓮','admin','IT');
INSERT INTO memberships VALUES ('agent','helpdesk');
INSERT INTO local_sessions(token,user_id,expires_at) VALUES
  ('sla-queue-requester','requester',unixepoch()+3600),
  ('sla-queue-admin','admin',unixepoch()+3600);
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
  tempDir = await mkdtemp(join(tmpdir(), 'surf-sla-queue-db-'));
  bundleDir = await mkdtemp(join(tmpdir(), 'surf-sla-queue-bundle-'));
  const worker = join(tempDir, 'worker.mjs');
  await writeFile(worker, 'export default { fetch() { return new Response("ok"); } };');
  mf = new Miniflare({ ...convertV4MiniflareOptions({
    compatibilityDate: '2026-12-08',
    modules: [{ type: 'ESModule', path: worker }],
    modulesRoot: tempDir,
    d1Databases: { DB: 'sla-queue-' + crypto.randomUUID() },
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

  await seedQueue();
});

after(async () => {
  await mf?.dispose();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
  if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
});

function statements(sql) {
  return splitSqlStatements(sql, 'sla-queue-coverage.test.mjs');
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
  id, title, createdAt, updatedAt, status = 'open', impact = 1, urgency = 1,
}) {
  return db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, 'requester', title, 'SLA queue coverage fixture.', 'other', impact, urgency, status,
    'helpdesk', 'agent', '', createdAt, updatedAt, null, 'incident',
  );
}

async function seedQueue() {
  const tickets = [];
  for (let index = 1; index <= 500; index += 1) {
    tickets.push(ticketStatement({
      id: fillerId(index),
      title: `Notification-free queue ticket ${index}`,
      createdAt: fillerAt,
      updatedAt: fillerAt,
    }));
  }
  tickets.push(ticketStatement({
    id: overdueId,
    title: 'Overdue ticket after the first page',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: overdueAt,
    impact: 3,
    urgency: 3,
  }));
  for (let offset = 0; offset < tickets.length; offset += 90) {
    await db.batch(tickets.slice(offset, offset + 90));
  }
  await db.prepare(`UPDATE ticket_sla SET first_response_at = ?
    WHERE ticket_id = ?`).bind('2026-12-01T00:15:00.000Z', overdueId).run();
}

async function context(persona, operation = crypto.randomUUID(), database = db) {
  const actor = await db.prepare(`SELECT id,role,name,department,authz_version FROM users
    WHERE id = ? AND active = 1`).bind(persona).first();
  assert.ok(actor, 'test actor exists');
  return {
    db: database,
    actor,
    request: new Request('http://127.0.0.1/api/v1/sla-queue', {
      method: 'POST',
      headers: { 'idempotency-key': operation },
    }),
    correlation: crypto.randomUUID(),
    session: 'sla-queue-' + persona,
  };
}

function countingSession() {
  const counts = { prepare: 0 };
  const proxy = new Proxy(db, {
    get(target, property) {
      if (property === 'prepare') {
        return (...args) => {
          counts.prepare += 1;
          return target.prepare(...args);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db: proxy, counts };
}

async function count(sql) {
  return Number((await db.prepare(sql).first()).n);
}

async function snapshot() {
  return {
    operations: await count('SELECT count(*) AS n FROM operations'),
    alerts: await count('SELECT count(*) AS n FROM ticket_sla_alerts'),
    slaEvents: await count(`SELECT count(*) AS n FROM ticket_sla_events
      WHERE kind IN ('alerted','escalated')`),
    alertOutbox: await count(`SELECT count(*) AS n FROM delivery_events
      WHERE event_type = 'ticket.sla.alert'`),
    outbox: await count('SELECT count(*) AS n FROM delivery_events'),
  };
}

async function scanCursor() {
  return db.prepare(`SELECT updated_at,ticket_id FROM ticket_sla_scan_cursors
    WHERE id = 'global'`).first();
}

test('automatic scan advances past 500 unchanged tickets and records the next overdue once', async () => {
  assert.equal(await count('SELECT count(*) AS n FROM tickets'), 501);
  const before = await snapshot();
  assert.equal(before.alerts, 0);

  await assert.rejects(
    async () => api.scanTicketSlaAlerts(await context('requester'), { now }),
    (error) => error.status === 403,
  );
  assert.deepEqual(await snapshot(), before);

  const counted = countingSession();
  const first = await api.scanTicketSlaAlerts(
    await context('admin', crypto.randomUUID(), counted.db), { now },
  );
  assert.deepEqual(first.alerts, []);
  assert.deepEqual(first.skipped, []);
  // 500 tickets use six 90-id batches for pauses and alerts rather than one or
  // two queries per ticket; the fixed cursor/calendar/page queries stay small.
  assert.ok(counted.counts.prepare <= 24,
    `first page issued ${counted.counts.prepare} prepared statements`);
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await scanCursor(), {
    updated_at: fillerAt,
    ticket_id: fillerId(500),
  });

  const second = await api.scanTicketSlaAlerts(await context('admin'), { now });
  assert.equal(second.alerts.length, 1);
  assert.deepEqual(
    { ticketId: second.alerts[0].ticketId, target: second.alerts[0].target, kind: second.alerts[0].kind },
    { ticketId: overdueId, target: 'resolution', kind: 'overdue' },
  );
  const alerted = await snapshot();
  assert.deepEqual(alerted, {
    ...before,
    operations: before.operations + 1,
    alerts: before.alerts + 1,
    slaEvents: before.slaEvents + 1,
    alertOutbox: before.alertOutbox + 1,
    outbox: before.outbox + 1,
  });
  assert.deepEqual(await scanCursor(), {
    updated_at: overdueAt,
    ticket_id: overdueId,
  });
  assert.deepEqual(await db.prepare(`SELECT target,kind FROM ticket_sla_alerts
    WHERE ticket_id = ?`).bind(overdueId).all().then((result) => result.results), [
    { target: 'resolution', kind: 'overdue' },
  ]);

  const repeated = await api.scanTicketSlaAlerts(await context('admin'), { now });
  assert.deepEqual(repeated.alerts, []);
  assert.deepEqual(await scanCursor(), { updated_at: '', ticket_id: '' });
  assert.deepEqual(await snapshot(), alerted);

  const restarted = await api.scanTicketSlaAlerts(await context('admin'), { now });
  assert.deepEqual(restarted.alerts, []);
  assert.deepEqual(await scanCursor(), {
    updated_at: fillerAt,
    ticket_id: fillerId(500),
  });
  assert.deepEqual(await snapshot(), alerted);

  const secondLook = await api.scanTicketSlaAlerts(await context('admin'), { now });
  assert.deepEqual(secondLook.alerts, []);
  assert.deepEqual(await scanCursor(), {
    updated_at: overdueAt,
    ticket_id: overdueId,
  });
  assert.deepEqual(await snapshot(), alerted);
});

test('manual empty scans stay audited once and single-ticket pending scans stay quiet', async () => {
  await db.batch([
    ticketStatement({
      id: pendingId,
      title: 'Pending ticket before its deadline',
      createdAt: '2026-12-09T02:30:00.000Z',
      updatedAt: '2026-12-09T02:30:00.000Z',
      status: 'pending',
    }),
  ]);
  const before = await snapshot();

  const pendingScan = await api.scanTicketSlaAlerts(await context('admin'), {
    now,
    ticketId: pendingId,
  });
  assert.deepEqual(pendingScan.alerts, []);
  assert.equal(pendingScan.operationId, null);
  assert.deepEqual(await snapshot(), before);

  const operation = crypto.randomUUID();
  const manual = await api.scanTicketSlaAlerts(await context('admin', operation), {
    now,
    manual: true,
  });
  assert.deepEqual(manual.alerts, []);
  assert.equal(manual.replay, false);
  const audited = await snapshot();
  assert.deepEqual(audited, {
    ...before,
    operations: before.operations + 1,
  });

  const replay = await api.scanTicketSlaAlerts(await context('admin', operation), {
    now,
    manual: true,
  });
  assert.equal(replay.replay, true);
  assert.deepEqual(replay.alerts, []);
  assert.deepEqual(await snapshot(), audited);

  const empty = await api.scanTicketSlaAlerts(await context('admin'), { now });
  assert.deepEqual(empty.alerts, []);
  assert.deepEqual(await snapshot(), audited);
});
