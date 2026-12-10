import assert from 'node:assert/strict';
import { readdir, readFile, rm, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { splitSqlStatements } from '../local/sql-statements.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const vpnTicket = 'c0000000-0000-4000-8000-000000000001';
const pendingTicket = 'c0000000-0000-4000-8000-000000000002';
const platformTicket = 'c0000000-0000-4000-8000-000000000006';
const at = (local) => new Date(local + '+09:00').toISOString();

let mf;
let db;
let api;
let tempDir;
let bundleDir;

const baseSeed = `
INSERT INTO users (id,issuer,subject,name,role,department) VALUES
('requester','urn:surf:local','requester','佐藤 美咲','requester','総務'),
('agent','urn:surf:local','agent','青木 直樹','agent','IT'),
('platform-agent','urn:surf:local','platform-agent','杉山 遥','agent','IT'),
('admin','urn:surf:local','admin','高橋 蓮','admin','IT'),
('manager','urn:surf:local','manager','井上 彩','agent','総務'),
('service-owner','urn:surf:local','service-owner','森 健太','agent','IT');
INSERT INTO memberships VALUES ('agent','helpdesk'),('platform-agent','platform');
INSERT INTO tickets
  (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
   tags,created_at,updated_at,resolved_at,kind)
VALUES
('${vpnTicket}','requester','社内 VPN に接続できない','今朝から VPN 接続時に認証エラーが表示されます。',
 'network',2,3,'open','helpdesk','agent','VPN, 在宅勤務',
 strftime('%FT%H:%M:%fZ','now','-2 hours'),strftime('%FT%H:%M:%fZ','now','-30 minutes'),NULL,'incident'),
('${pendingTicket}','requester','新入社員のアカウント発行','来週入社予定のメンバーの Google Workspace アカウント発行をお願いします。',
 'account',1,2,'pending','helpdesk','agent','入社準備',
 strftime('%FT%H:%M:%fZ','now','-1 day'),strftime('%FT%H:%M:%fZ','now','-3 hours'),NULL,'request'),
('c0000000-0000-4000-8000-000000000003','admin','会議室のディスプレイが映らない','3F 会議室の HDMI を差し直しても画面が表示されません。',
 'device',2,2,'open','helpdesk',NULL,'会議室',
 strftime('%FT%H:%M:%fZ','now','-1 day'),strftime('%FT%H:%M:%fZ','now','-5 hours'),NULL,'incident'),
('c0000000-0000-4000-8000-000000000004','requester','プリンターの設定を確認したい','新しい端末にフロアの複合機を登録したいです。',
 'device',1,1,'resolved','helpdesk','agent','',
 strftime('%FT%H:%M:%fZ','now','-2 days'),strftime('%FT%H:%M:%fZ','now','-1 day'),
 strftime('%FT%H:%M:%fZ','now','-1 day'),'incident'),
('c0000000-0000-4000-8000-000000000005','admin','ソフトウェアの更新について','指定バージョンへの更新方法を確認したいです。',
 'software',1,2,'closed','helpdesk','agent','',
 strftime('%FT%H:%M:%fZ','now','-3 days'),strftime('%FT%H:%M:%fZ','now','-2 days'),
 strftime('%FT%H:%M:%fZ','now','-2 days'),'incident'),
('${platformTicket}','admin','社内 DNS の設定を確認','社内専用サブドメインの名前解決を確認してください。',
 'network',3,3,'open','platform','platform-agent','基盤',
 strftime('%FT%H:%M:%fZ','now','-5 days'),strftime('%FT%H:%M:%fZ','now','-15 minutes'),NULL,'incident');
INSERT INTO replies (id,ticket_id,author_id,visibility,body,created_at) VALUES
('r001','${vpnTicket}','agent','public','ご連絡ありがとうございます。エラーの発生時刻をお知らせください。',
 strftime('%FT%H:%M:%fZ','now','-30 minutes')),
('r002','${vpnTicket}','agent','private','管理コンソールの認証ログを確認中。',
 strftime('%FT%H:%M:%fZ','now','-20 minutes'));
`;

before(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'surf-ticket-sla-db-'));
  bundleDir = await mkdtemp(join(tmpdir(), 'surf-ticket-sla-bundle-'));
  const worker = join(tempDir, 'worker.mjs');
  await writeFile(worker, 'export default { fetch() { return new Response("ok"); } };');
  mf = new Miniflare({ ...convertV4MiniflareOptions({
    compatibilityDate: '2026-12-08',
    modules: [{ type: 'ESModule', path: worker }],
    modulesRoot: tempDir,
    d1Databases: { DB: 'sla-main-' + crypto.randomUUID() },
  }), telemetry: { enabled: false }, enableDevRegistry: false });
  const base = await mf.getD1Database('DB');
  await applyAllMigrations(base);
  await applySql(base, baseSeed);
  db = base.withSession('first-primary');
  for (const persona of ['requester', 'agent', 'platform-agent', 'admin', 'manager', 'service-owner']) {
    await db.prepare('INSERT INTO local_sessions(token,user_id,expires_at) VALUES (?,?,unixepoch()+3600)')
      .bind('sla-handler-' + persona, persona).run();
  }

  const bridge = join(bundleDir, 'bridge.ts');
  await writeFile(bridge, [
    `export * from ${JSON.stringify(join(root, 'src/ticket-sla.ts'))};`,
    `export * from ${JSON.stringify(join(root, 'src/tickets.ts'))};`,
  ].join('\n'));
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
});

after(async () => {
  await mf?.dispose();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
  if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
});

function statements(sql) {
  return splitSqlStatements(sql, 'ticket-sla.test.mjs');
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

async function context(persona, { body, method = 'POST', operation = crypto.randomUUID() } = {}) {
  const actor = await db.prepare(`SELECT id,role,name,department,authz_version FROM users
    WHERE id = ? AND active = 1`).bind(persona).first();
  assert.ok(actor, 'test actor exists');
  const headers = { 'idempotency-key': operation };
  if (body !== undefined) headers['content-type'] = 'application/json';
  return {
    db,
    actor,
    request: new Request('http://127.0.0.1/api/v1/sla-test', {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    correlation: crypto.randomUUID(),
    session: 'sla-handler-' + persona,
  };
}

async function jsonResponse(response, status = 200) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  return JSON.parse(text);
}

async function ticketDetail(id, persona = 'requester') {
  return jsonResponse(await api.ticketDetail(await context(persona, { method: 'GET' }), id));
}

async function patchTicket(id, persona, overrides) {
  const ticket = (await ticketDetail(id, persona)).ticket;
  return api.ticketUpdate(await context(persona, {
    method: 'PATCH',
    body: {
      version: ticket.version,
      status: ticket.status,
      category: ticket.category,
      impact: ticket.impact,
      urgency: ticket.urgency,
      groupId: ticket.group_id,
      assigneeId: ticket.assignee_id,
      tags: ticket.tags,
      ...overrides,
    },
  }), id);
}

async function directTicket({
  id = crypto.randomUUID(),
  title = 'SLA direct ticket',
  category = 'other',
  impact = 3,
  urgency = 3,
  status = 'open',
  group = 'helpdesk',
  assignee = 'agent',
  requester = 'requester',
  createdAt = '2026-12-07T07:00:00.000Z',
  updatedAt = createdAt,
  resolvedAt = null,
} = {}) {
  await db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, requester, title, 'SLA 試験用のチケットです。', category, impact, urgency, status,
    group, assignee, '', createdAt, updatedAt, resolvedAt, 'incident',
  ).run();
  return id;
}

async function directReply(ticketId, authorId, visibility, body, createdAt = new Date().toISOString()) {
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO replies (id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,?,?,?)`).bind(id, ticketId, authorId, visibility, body, createdAt).run();
  return id;
}

async function slaRow(ticketId) {
  return db.prepare('SELECT * FROM ticket_sla WHERE ticket_id = ?').bind(ticketId).first();
}

test('places SLA configuration in SQL and initializes existing and new tickets', async () => {
  const settings = await jsonResponse(
    await api.ticketSlaSettingsRead(await context('admin', { method: 'GET' })),
  );
  assert.equal(settings.settings.revision, 1);
  assert.deepEqual(settings.settings.business_days, [1, 2, 3, 4, 5]);
  assert.equal(settings.settings.start, '09:00');
  assert.equal(settings.settings.end, '17:30');
  assert.equal(settings.policies.length, 4);
  assert.deepEqual(settings.policies.find((policy) => policy.priority === 1), {
    priority: 1,
    first_response_minutes: 120,
    resolution_minutes: 1440,
    policy_revision: 2,
    active: true,
  });
  assert.equal(settings.routes.length, 5);
  assert.equal(settings.routes.find((route) => route.category === 'account').group_id, 'platform');

  const missing = await db.prepare(`SELECT count(*) AS n FROM tickets t
    LEFT JOIN ticket_sla s ON s.ticket_id = t.id WHERE s.ticket_id IS NULL`).first();
  assert.equal(missing.n, 0);

  const vpn = await db.prepare(`SELECT s.first_response_at,
    (SELECT min(r.created_at) FROM replies r JOIN users author ON author.id = r.author_id
      WHERE r.ticket_id = t.id AND r.visibility = 'public'
      AND author.role IN ('agent','admin')) AS expected
    FROM tickets t JOIN ticket_sla s ON s.ticket_id = t.id WHERE t.id = ?`).bind(vpnTicket).first();
  assert.equal(vpn.first_response_at, vpn.expected);
  const privateOnly = await db.prepare(`SELECT first_response_at FROM ticket_sla WHERE ticket_id = ?`)
    .bind(pendingTicket).first();
  assert.equal(privateOnly.first_response_at, null);

  const pause = await db.prepare(`SELECT started_at,ended_at FROM ticket_sla_pauses
    WHERE ticket_id = ? ORDER BY id`).bind(pendingTicket).all();
  assert.equal(pause.results.length, 1);
  assert.equal(pause.results[0].ended_at, null);
});

test('records public staff replies, ignores private notes, pauses on pending and resumes by requester', async () => {
  const created = await jsonResponse(await api.ticketCreate(await context('requester', {
    body: {
      title: 'SLA trigger test',
      description: '公開返信と非公開メモの差異を確認します。',
      category: 'other',
      impact: 3,
      urgency: 3,
    },
  })), 201);
  const id = created.targetId;
  assert.equal(created.ticket.priority, 1);

  let patched = await patchTicket(id, 'agent', { assigneeId: 'agent' });
  assert.equal(patched.status, 200, await patched.clone().text());
  assert.equal((await slaRow(id)).first_response_at, null);

  assert.equal((await api.replyCreate(await context('agent', {
    body: { body: '非公開メモ', visibility: 'private' },
  }), id)).status, 201);
  assert.equal((await slaRow(id)).first_response_at, null);

  const replyOperation = crypto.randomUUID();
  const first = await api.replyCreate(await context('agent', {
    operation: replyOperation,
    body: { body: '公開返信', visibility: 'public' },
  }), id);
  assert.equal(first.status, 201, await first.clone().text());
  const firstResponse = (await slaRow(id)).first_response_at;
  assert.ok(firstResponse);
  const replay = await api.replyCreate(await context('agent', {
    operation: replyOperation,
    body: { body: '公開返信', visibility: 'public' },
  }), id);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).replay, true);
  assert.equal((await slaRow(id)).first_response_at, firstResponse);
  const publicCount = await db.prepare(`SELECT count(*) AS n FROM replies
    WHERE ticket_id = ? AND visibility = 'public'`).bind(id).first();
  assert.equal(publicCount.n, 1);

  patched = await patchTicket(id, 'agent', { status: 'pending' });
  assert.equal(patched.status, 200, await patched.clone().text());
  let pauses = await db.prepare(`SELECT started_at,ended_at FROM ticket_sla_pauses
    WHERE ticket_id = ? ORDER BY id`).bind(id).all();
  assert.equal(pauses.results.length, 1);
  assert.equal(pauses.results[0].ended_at, null);

  assert.equal((await api.replyCreate(await context('agent', {
    body: { body: '待機中の非公開メモ', visibility: 'private' },
  }), id)).status, 201);
  assert.equal((await ticketDetail(id)).ticket.status, 'pending');
  pauses = await db.prepare(`SELECT ended_at FROM ticket_sla_pauses WHERE ticket_id = ?`)
    .bind(id).all();
  assert.equal(pauses.results[0].ended_at, null);

  const resumeTime = new Date().toISOString();
  const resumed = await api.replyCreate(await context('requester', {
    body: { body: '追加情報です。', visibility: 'public' },
  }), id);
  assert.equal(resumed.status, 201, await resumed.clone().text());
  assert.equal((await ticketDetail(id)).ticket.status, 'open');
  pauses = await db.prepare(`SELECT ended_at FROM ticket_sla_pauses WHERE ticket_id = ?`)
    .bind(id).all();
  assert.ok(pauses.results[0].ended_at);
  assert.ok(pauses.results[0].ended_at >= resumeTime);
  const resumedEvent = await db.prepare(`SELECT count(*) AS n FROM ticket_sla_events
    WHERE ticket_id = ? AND kind = 'resumed'`).bind(id).first();
  assert.equal(resumedEvent.n, 1);

  patched = await patchTicket(id, 'agent', { status: 'resolved' });
  assert.equal(patched.status, 200, await patched.clone().text());
  const resolvedTicket = await db.prepare('SELECT resolved_at FROM tickets WHERE id = ?').bind(id).first();
  assert.ok(resolvedTicket.resolved_at);
  assert.equal((await slaRow(id)).resolved_at, resolvedTicket.resolved_at);
  const resolvedEvent = await db.prepare(`SELECT count(*) AS n FROM ticket_sla_events
    WHERE ticket_id = ? AND kind = 'resolved'`).bind(id).first();
  assert.equal(resolvedEvent.n, 1);

  patched = await patchTicket(id, 'agent', { status: 'open' });
  assert.equal(patched.status, 200, await patched.clone().text());
  assert.equal((await db.prepare('SELECT resolved_at FROM tickets WHERE id = ?').bind(id).first()).resolved_at, null);
  assert.equal((await slaRow(id)).resolved_at, null);
  const reopenEvent = await db.prepare(`SELECT count(*) AS n FROM ticket_sla_events
    WHERE ticket_id = ? AND kind = 'reopened'`).bind(id).first();
  assert.equal(reopenEvent.n, 1);
});

test('uses priority targets, JST holidays and pending pauses for deadlines and unique alerts', async () => {
  let settings = await jsonResponse(
    await api.ticketSlaSettingsRead(await context('admin', { method: 'GET' })),
  );
  const policy = settings.policies.find((entry) => entry.priority === 1);
  const policyResult = await api.ticketSlaPolicyUpdate(await context('admin', {
    body: {
      version: policy.policy_revision,
      firstResponseMinutes: 60,
      resolutionMinutes: 120,
    },
  }), '1');
  assert.equal(policyResult.status, 200, await policyResult.clone().text());

  settings = await jsonResponse(
    await api.ticketSlaSettingsRead(await context('admin', { method: 'GET' })),
  );
  const settingResult = await api.ticketSlaSettingsUpdate(await context('admin', {
    body: {
      version: settings.settings.version,
      holidays: ['2026-12-08'],
      alertLeadMinutes: 100,
      escalationAfterMinutes: 0,
    },
  }));
  const updated = await jsonResponse(settingResult);
  assert.equal(updated.settings.revision, settings.settings.revision + 1);

  const id = await directTicket({ title: '休日をまたぐ期限' });
  const admin = await context('admin', { method: 'GET' });
  const view = await api.readTicketSla(admin, id, '2026-12-07T07:30:00.000Z');
  assert.equal(view.firstResponse.dueAt, at('2026-12-07T17:00:00'));
  assert.equal(view.firstResponse.remainingMinutes, 30);
  assert.equal(view.resolution.dueAt, at('2026-12-09T09:30:00'));
  assert.equal(view.resolution.remainingMinutes, 90);

  const scanAudits = async () => (await db.prepare(`SELECT count(*) AS n FROM operations
    WHERE action = 'sla.alert.scan'`).first()).n;
  const alertEvents = async () => (await db.prepare(`SELECT count(*) AS n FROM ticket_sla_events
    WHERE ticket_id = ? AND kind IN ('alerted','escalated')`).bind(id).first()).n;
  const outboxAlerts = async () => (await db.prepare(`SELECT count(*) AS n FROM delivery_events
    WHERE aggregate_id = ? AND event_type = 'ticket.sla.alert'`).bind(id).first()).n;
  const firstScan = await api.scanTicketSlaAlerts(await context('admin'), {
    now: '2026-12-07T07:45:00.000Z',
    ticketId: id,
  });
  assert.equal(firstScan.replay, false);
  assert.equal(firstScan.alerts.length, 2);
  let alerts = await db.prepare(`SELECT target,kind,due_at FROM ticket_sla_alerts
    WHERE ticket_id = ? ORDER BY target,kind`).bind(id).all();
  assert.deepEqual(alerts.results.map((alert) => [alert.target, alert.kind]), [
    ['first_response', 'due_soon'],
    ['resolution', 'due_soon'],
  ]);
  const auditsAfterFirst = await scanAudits();
  const eventsAfterFirst = await alertEvents();
  const outboxAfterFirst = await outboxAlerts();
  assert.equal(eventsAfterFirst, 2);
  assert.equal(outboxAfterFirst, 2);

  const repeatedScan = await api.scanTicketSlaAlerts(await context('admin'), {
    now: '2026-12-07T07:45:00.000Z',
    ticketId: id,
  });
  assert.deepEqual(repeatedScan.alerts, []);
  assert.equal(await scanAudits(), auditsAfterFirst);
  assert.equal(await alertEvents(), eventsAfterFirst);
  assert.equal(await outboxAlerts(), outboxAfterFirst);
  alerts = await db.prepare(`SELECT kind FROM ticket_sla_alerts WHERE ticket_id = ? AND target = 'first_response'`)
    .bind(id).all();
  assert.equal(alerts.results.length, 1);

  const escalationScan = await api.scanTicketSlaAlerts(await context('admin'), {
    now: '2026-12-07T08:01:00.000Z',
    ticketId: id,
  });
  assert.deepEqual(escalationScan.alerts.map((alert) => [alert.target, alert.kind]).sort(), [
    ['first_response', 'escalation'],
    ['first_response', 'overdue'],
  ]);
  assert.equal(await scanAudits(), auditsAfterFirst + 1);
  assert.equal(await alertEvents(), eventsAfterFirst + 2);
  assert.equal(await outboxAlerts(), outboxAfterFirst + 2);
  alerts = await db.prepare(`SELECT kind FROM ticket_sla_alerts
    WHERE ticket_id = ? AND target = 'first_response' ORDER BY kind`).bind(id).all();
  assert.deepEqual(alerts.results.map((alert) => alert.kind), ['due_soon', 'escalation', 'overdue']);
  const escalationAudits = await scanAudits();
  const escalationEvents = await alertEvents();
  const escalationOutbox = await outboxAlerts();
  const repeatedEscalation = await api.scanTicketSlaAlerts(await context('admin'), {
    now: '2026-12-07T08:01:00.000Z',
    ticketId: id,
  });
  assert.deepEqual(repeatedEscalation.alerts, []);
  assert.equal(await scanAudits(), escalationAudits);
  assert.equal(await alertEvents(), escalationEvents);
  assert.equal(await outboxAlerts(), escalationOutbox);
  alerts = await db.prepare(`SELECT kind FROM ticket_sla_alerts
    WHERE ticket_id = ? AND target = 'first_response'`).bind(id).all();
  assert.equal(alerts.results.length, 3);

  const pausedId = await directTicket({
    title: 'Pending 中の期限',
    status: 'pending',
    createdAt: '2026-12-07T07:00:00.000Z',
    updatedAt: '2026-12-07T07:10:00.000Z',
  });
  const pausedView = await api.readTicketSla(admin, pausedId, '2026-12-07T07:30:00.000Z');
  assert.equal(pausedView.paused, true);
  assert.equal(pausedView.firstResponse.status, 'paused');
  const pausedAudits = await scanAudits();
  const pausedScan = await api.scanTicketSlaAlerts(await context('admin'), {
    now: '2026-12-07T07:30:00.000Z',
    ticketId: pausedId,
  });
  assert.deepEqual(pausedScan.alerts, []);
  assert.equal(await scanAudits(), pausedAudits);
  let pausedAlerts = await db.prepare('SELECT kind FROM ticket_sla_alerts WHERE ticket_id = ?')
    .bind(pausedId).all();
  assert.equal(pausedAlerts.results.length, 0);

  await directReply(pausedId, 'requester', 'public', '休日を確認しました。', '2026-12-07T07:40:00.000Z');
  const resumedView = await api.readTicketSla(admin, pausedId, '2026-12-07T07:45:00.000Z');
  assert.equal(resumedView.paused, false);
  assert.equal(resumedView.ticketStatus, 'open');
  assert.equal(resumedView.pendingPeriods[0].endedAt, '2026-12-07T07:40:00.000Z');
  assert.equal(resumedView.resolution.dueAt, at('2026-12-09T10:00:00'));
  await api.scanTicketSlaAlerts(await context('admin'), {
    now: '2026-12-07T07:45:00.000Z',
    ticketId: pausedId,
  });
  pausedAlerts = await db.prepare(`SELECT kind FROM ticket_sla_alerts
    WHERE ticket_id = ? AND target = 'first_response'`).bind(pausedId).all();
  assert.deepEqual(pausedAlerts.results.map((alert) => alert.kind), ['due_soon']);
});

test('retries settings updates once and reports conflicts for changed payloads', async () => {
  const current = await jsonResponse(
    await api.ticketSlaSettingsRead(await context('admin', { method: 'GET' })),
  );
  const operation = crypto.randomUUID();
  const body = { version: current.settings.version, alertLeadMinutes: 45 };
  const first = await api.ticketSlaSettingsUpdate(await context('admin', { operation, body }));
  const firstJson = await jsonResponse(first);
  const second = await api.ticketSlaSettingsUpdate(await context('admin', { operation, body }));
  const secondJson = await jsonResponse(second);
  assert.deepEqual([firstJson.replay, secondJson.replay].sort(), [false, true]);
  assert.equal(secondJson.settings.revision, firstJson.settings.revision);
  assert.equal(secondJson.settings.version, firstJson.settings.version);
  const revised = await jsonResponse(
    await api.ticketSlaSettingsRead(await context('admin', { method: 'GET' })),
  );
  assert.equal(revised.settings.revision, current.settings.revision + 1);

  await assert.rejects(
    async () => api.ticketSlaSettingsUpdate(await context('admin', {
      operation,
      body: { version: current.settings.version, alertLeadMinutes: 46 },
    })),
    (error) => error.status === 409,
  );

  await assert.rejects(
    async () => api.ticketSlaSettingsUpdate(await context('agent', {
      body: { version: revised.settings.version, alertLeadMinutes: 30 },
    })),
    (error) => error.status === 403,
  );
});

test('applies category routing only to non-catalog tickets and keeps the catalog destination', async () => {
  let settings = await jsonResponse(
    await api.ticketSlaSettingsRead(await context('admin', { method: 'GET' })),
  );
  const device = settings.routes.find((route) => route.category === 'device');
  const routeResult = await api.ticketSlaRouteUpdate(await context('admin', {
    body: { version: device.version, groupId: 'platform' },
  }), 'device');
  const routedSettings = await jsonResponse(routeResult);
  assert.equal(routedSettings.routes.find((route) => route.category === 'device').group_id, 'platform');

  await assert.rejects(
    async () => api.ticketSlaRouteUpdate(await context('agent', {
      body: { version: device.version, groupId: 'helpdesk' },
    }), 'device'),
    (error) => error.status === 403,
  );

  const id = await directTicket({ title: 'カテゴリルーティング対象', category: 'device' });
  const before = await db.prepare('SELECT group_id,version,routing_source FROM tickets WHERE id = ?')
    .bind(id).first();
  const routed = await api.routeTicketByCategory(await context('agent'), id);
  const routedJson = await jsonResponse(routed);
  assert.equal(routedJson.routed, true);
  assert.equal(routedJson.fromGroupId, before.group_id);
  assert.equal(routedJson.groupId, 'platform');
  const after = await db.prepare('SELECT group_id,version,routing_source FROM tickets WHERE id = ?')
    .bind(id).first();
  assert.equal(after.group_id, 'platform');
  assert.equal(after.routing_source, 'category');
  assert.equal(after.version, before.version + 1);
  const audit = await db.prepare(`SELECT count(*) AS n FROM operations
    WHERE target_id = ? AND action = 'ticket.route'`).bind(id).first();
  assert.equal(audit.n, 1);

  const catalogTicket = await directTicket({
    title: 'カタログ明示先',
    category: 'device',
    group: 'helpdesk',
  });
  await db.prepare(`INSERT INTO catalog_requests
    (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,ticket_id,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(
    crypto.randomUUID(), 'pc-loan', 1, 'requester', 'manager', 'service-owner',
    'approved', catalogTicket, new Date().toISOString(), new Date().toISOString(),
  ).run();
  const preserved = await api.routeTicketByCategory(await context('admin'), catalogTicket);
  const preservedJson = await jsonResponse(preserved);
  assert.equal(preservedJson.routed, false);
  assert.equal(preservedJson.reason, 'catalog_destination');
  assert.equal(preservedJson.groupId, 'helpdesk');

  await assert.rejects(
    async () => api.routeTicketByCategory(await context('requester'), id),
    (error) => error.status === 403,
  );
  await assert.rejects(
    async () => api.routeTicketByCategory(await context('platform-agent'), catalogTicket),
    (error) => error.status === 404,
  );
});

test('authorizes SLA detail, scans and alert lists with the existing ticket visibility rules', async () => {
  const requester = await context('requester', { method: 'GET' });
  await assert.rejects(() => api.readTicketSla(requester, platformTicket), (error) => error.status === 404);
  const helpdesk = await context('agent', { method: 'GET' });
  await assert.rejects(() => api.readTicketSla(helpdesk, platformTicket), (error) => error.status === 404);
  const platform = await context('platform-agent', { method: 'GET' });
  const view = await api.readTicketSla(platform, platformTicket);
  assert.equal(view.ticketId, platformTicket);

  await assert.rejects(() => api.scanTicketSlaAlerts(requester), (error) => error.status === 403);
  await assert.rejects(
    async () => api.ticketSlaTicketAlertScan(helpdesk, platformTicket),
    (error) => error.status === 404,
  );

  const scan = await api.scanTicketSlaAlerts(await context('admin'));
  assert.equal(scan.replay, false);
  const list = (state) => api.ticketSlaAlerts(
    state,
    new URL('http://127.0.0.1/api/v1/sla/alerts?state=all'),
  );
  const adminList = await jsonResponse(await list(await context('admin', { method: 'GET' })));
  assert.ok(adminList.alerts.some((alert) => alert.ticket_id === platformTicket));
  const platformList = await jsonResponse(await list(platform));
  assert.ok(platformList.alerts.some((alert) => alert.ticket_id === platformTicket));
  const helpdeskList = await jsonResponse(await list(helpdesk));
  assert.equal(helpdeskList.alerts.some((alert) => alert.ticket_id === platformTicket), false);
  const requesterList = await jsonResponse(await list(requester));
  assert.equal(requesterList.alerts.some((alert) => alert.ticket_id === platformTicket), false);
});

test('audits manual empty scans while automatic ticks and stale replay stay quiet', async () => {
  const scanAudits = async () => (await db.prepare(`SELECT count(*) AS n FROM operations
    WHERE action = 'sla.alert.scan'`).first()).n;
  const pendingId = await directTicket({
    title: '空スキャン監査の確認',
    status: 'pending',
    createdAt: '2026-12-07T07:00:00.000Z',
    updatedAt: '2026-12-07T07:10:00.000Z',
  });
  const key = crypto.randomUUID();
  const manualContext = await context('admin', { operation: key });
  const manual = await api.scanTicketSlaAlerts(manualContext, { ticketId: pendingId, manual: true });
  assert.ok(manual.operationId);
  assert.deepEqual(manual.alerts, []);
  const auditsAfterManual = await scanAudits();

  const replay = await api.scanTicketSlaAlerts(manualContext, { ticketId: pendingId, manual: true });
  assert.equal(replay.operationId, manual.operationId);
  assert.equal(replay.replay, true);
  assert.equal(await scanAudits(), auditsAfterManual);

  const automatic = await api.scanTicketSlaAlerts(await context('admin'), { ticketId: pendingId });
  assert.equal(automatic.operationId, null);
  assert.deepEqual(automatic.alerts, []);
  assert.equal(await scanAudits(), auditsAfterManual);

  // A request that resolved an admin actor before a role change must not use
  // the stale role to scan or replay. A second admin avoids the last-admin
  // guard while keeping the real admin untouched.
  await db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department)
    VALUES ('stale-admin','urn:surf:local','stale-admin','権限変更の確認','admin','IT')`).run();
  await db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at)
    VALUES ('sla-handler-stale-admin','stale-admin',unixepoch()+3600)`).run();
  const staleKey = crypto.randomUUID();
  const staleContext = await context('stale-admin', { operation: staleKey });
  const staleManual = await api.scanTicketSlaAlerts(
    staleContext, { ticketId: pendingId, manual: true });
  assert.ok(staleManual.operationId);
  const auditsAfterStaleManual = await scanAudits();
  await db.prepare("UPDATE users SET role = 'requester' WHERE id = 'stale-admin'").run();
  try {
    await assert.rejects(
      () => api.scanTicketSlaAlerts(staleContext, { ticketId: pendingId, manual: true }),
      (error) => error.status === 403,
    );
    assert.equal(await scanAudits(), auditsAfterStaleManual);
  } finally {
    await db.prepare("UPDATE users SET role = 'admin' WHERE id = 'stale-admin'").run();
  }
});

test('enables recurring year-end closure in a new revision without moving old snapshots', async () => {
  const current = await jsonResponse(
    await api.ticketSlaSettingsRead(await context('admin', { method: 'GET' })),
  );
  const oldRevision = current.settings.revision;
  const oldRow = await db.prepare(`SELECT holidays,year_end_closure
    FROM sla_calendar_revisions WHERE revision = ?`).bind(oldRevision).first();
  assert.equal(oldRow.year_end_closure, 0);

  const existingId = await directTicket({
    title: '年末年始の既存期限',
    createdAt: '2026-12-28T07:00:00.000Z',
    updatedAt: '2026-12-28T07:00:00.000Z',
  });
  const before = await api.readTicketSla(
    await context('admin', { method: 'GET' }), existingId, '2026-12-28T07:10:00.000Z');
  assert.equal(before.calendarRevision, oldRevision);

  const updated = await jsonResponse(await api.ticketSlaSettingsUpdate(await context('admin', {
    body: {
      version: current.settings.version,
      yearEndClosure: true,
      holidays: current.settings.holidays,
    },
  })));
  assert.equal(updated.settings.year_end_closure, true);
  assert.equal(updated.settings.revision, oldRevision + 1);
  assert.deepEqual(updated.settings.holidays, current.settings.holidays);
  assert.deepEqual(
    await db.prepare(`SELECT holidays,year_end_closure
      FROM sla_calendar_revisions WHERE revision = ?`).bind(oldRevision).first(),
    oldRow,
  );

  const after = await api.readTicketSla(
    await context('admin', { method: 'GET' }), existingId, '2027-01-04T01:00:00.000Z');
  assert.equal(after.calendarRevision, oldRevision);
  assert.equal(after.firstResponse.dueAt, before.firstResponse.dueAt);
  assert.equal(after.resolution.dueAt, before.resolution.dueAt);

  const newId = await directTicket({
    title: '年末年始の新しい期限',
    createdAt: '2026-12-28T07:00:00.000Z',
    updatedAt: '2026-12-28T07:00:00.000Z',
  });
  const fresh = await api.readTicketSla(
    await context('admin', { method: 'GET' }), newId, '2026-12-28T07:10:00.000Z');
  assert.equal(fresh.calendarRevision, updated.settings.revision);
  assert.equal(fresh.firstResponse.dueAt, at('2026-12-28T17:00:00'));
  assert.equal(fresh.resolution.dueAt, at('2027-01-04T09:30:00'));

  await assert.rejects(
    async () => api.ticketSlaSettingsUpdate(await context('admin', {
      body: { version: current.settings.version, yearEndClosure: false },
    })),
    (error) => error.status === 409,
  );
});

test('migrates a database that already contains tickets and replies before 0007', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-sla-migration-'));
  const worker = join(dir, 'worker.mjs');
  await writeFile(worker, 'export default { fetch() { return new Response("ok"); } };');
  const legacy = new Miniflare({ ...convertV4MiniflareOptions({
    compatibilityDate: '2026-12-08',
    modules: [{ type: 'ESModule', path: worker }],
    modulesRoot: dir,
    d1Databases: { DB: 'sla-migration-' + crypto.randomUUID() },
  }), telemetry: { enabled: false }, enableDevRegistry: false });
  try {
    const migrationDb = await legacy.getD1Database('DB');
    const files = (await readdir(join(root, 'migrations')))
      .filter((file) => /^\d+_.+\.sql$/.test(file) && file < '0007_ticket_sla.sql')
      .sort();
    for (const file of files) {
      await applySql(migrationDb, await readFile(join(root, 'migrations', file), 'utf8'));
    }
    await applySql(migrationDb, baseSeed);
    assert.equal((await migrationDb.prepare('SELECT count(*) AS n FROM tickets').first()).n, 6);
    await applySql(migrationDb, await readFile(join(root, 'migrations', '0007_ticket_sla.sql'), 'utf8'));

    assert.equal((await migrationDb.prepare('SELECT count(*) AS n FROM ticket_sla').first()).n, 6);
    assert.equal((await migrationDb.prepare('PRAGMA quick_check').first()).quick_check, 'ok');
    const first = await migrationDb.prepare(`SELECT s.first_response_at,
      (SELECT min(r.created_at) FROM replies r JOIN users author ON author.id = r.author_id
        WHERE r.ticket_id = t.id AND r.visibility = 'public'
        AND author.role IN ('agent','admin')) AS expected
      FROM tickets t JOIN ticket_sla s ON s.ticket_id = t.id WHERE t.id = ?`).bind(vpnTicket).first();
    assert.equal(first.first_response_at, first.expected);
    const pauses = await migrationDb.prepare(`SELECT ticket_id,ended_at FROM ticket_sla_pauses
      WHERE ended_at IS NULL`).all();
    assert.deepEqual(pauses.results.map((pause) => pause.ticket_id), [pendingTicket]);
    const routing = await migrationDb.prepare(`SELECT routing_source,count(*) AS n
      FROM tickets GROUP BY routing_source`).all();
    assert.deepEqual(routing.results, [{ routing_source: 'request', n: 6 }]);
  } finally {
    await legacy.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
