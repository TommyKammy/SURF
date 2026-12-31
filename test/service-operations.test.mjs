import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const pendingTicket = 'c0000000-0000-4000-8000-000000000002';
const overdueTicket = 'c0000000-0000-4000-8000-000000000003';

const wrapperSource = `
import base from ${JSON.stringify(join(root, 'src/index.ts'))};
import { serviceOperationsRoute } from ${JSON.stringify(join(root, 'src/service-operations-routes.ts'))};
import { HttpError } from ${JSON.stringify(join(root, 'src/http.ts'))};
import { unauthenticated } from ${JSON.stringify(join(root, 'src/identity.ts'))};

const owned = (pathname) => pathname.startsWith('/api/v1/desk/')
  || pathname === '/api/v1/notification-preferences'
  || pathname === '/api/v1/notification-destinations'
  || pathname === '/api/v1/me/notification-preferences'
  || pathname === '/api/v1/deliveries'
  || pathname.startsWith('/api/v1/deliveries/')
  || pathname === '/api/v1/work-jobs'
  || pathname.startsWith('/api/v1/work-jobs/')
  || pathname.startsWith('/api/v1/support-proposals/')
  || (pathname.startsWith('/api/v1/tickets/') && pathname.split('/').length > 5);
const cookie = (request) => /(?:^|;\\s*)surf_session=([a-f\\d.-]{73})(?:;|$)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? '';
async function digest(token) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2,'0')).join('');
}
function actorFor(db, session) {
  return db.prepare(\`SELECT u.id,u.role,u.name,u.department,u.authz_version FROM local_sessions s
    JOIN users u ON u.id = s.user_id AND u.active = 1 WHERE s.token = ? AND s.expires_at > unixepoch()\`)
    .bind(session).first();
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!owned(url.pathname)) return base.fetch(request, env);
    const db = env.DB.withSession('first-primary');
    const correlation = crypto.randomUUID();
    try {
      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
        throw new HttpError(403, 'ORIGIN_DENIED', '同じオリジンから送信してください。');
      }
      const session = await digest(cookie(request));
      const actor = await actorFor(db, session);
      if (!actor) throw unauthenticated();
      // Test-only simulation of a role change between actor resolution and the
      // route's own current-permission gate. The production index performs the
      // same resolve-then-route sequence.
      if (request.headers.get('x-test-demote-admin-after-auth') === '1') {
        await db.prepare(\`UPDATE users SET role = 'agent', authz_version = authz_version + 1
          WHERE id = ?\`).bind(actor.id).run();
      }
      const response = await serviceOperationsRoute({ db, actor, request, correlation, session }, url);
      if (response !== undefined) return response;
      return base.fetch(request, env);
    } catch (error) {
      const failure = error instanceof HttpError
        ? error : new HttpError(500, 'INTERNAL_ERROR', '処理を完了できませんでした。');
      if (failure.status === 500) console.error(JSON.stringify({ correlation, error: String(error), stack: error?.stack }));
      return Response.json({ schemaVersion: 1, code: failure.code, message: failure.message, correlationId: correlation },
        { status: failure.status });
    }
  }
};`;

let app;
let bundleDir;
let persistBase;
let persistDir;
let origin;
let requester;
let agent;
let platformAgent;
let admin;
let manager;
let serviceOwner;
let fallbackTicketId;

before(async () => {
  bundleDir = await mkdtemp(join(tmpdir(), 'surf-service-operations-bundle-'));
  persistBase = await mkdtemp(join(tmpdir(), 'surf-service-operations-db-'));
  persistDir = join(persistBase, 'data');
  const entry = join(bundleDir, 'worker.ts');
  await writeFile(entry, wrapperSource);
  await build({
    entryPoints: [entry], bundle: true, platform: 'neutral', format: 'esm', target: 'es2023',
    outfile: join(bundleDir, 'worker.mjs'), absWorkingDir: root, logLevel: 'silent',
  });
  await launch();
  [requester, agent, platformAgent, admin, manager, serviceOwner] = await Promise.all(
    ['requester', 'agent', 'platform-agent', 'admin', 'manager', 'service-owner'].map(login),
  );
});

async function launch() {
  app = await start({
    persist: persistDir,
    modules: [{ type: 'ESModule', path: join(bundleDir, 'worker.mjs') }],
    modulesRoot: bundleDir,
  });
  origin = app.url.origin;
}

async function restart() {
  await app.mf.dispose();
  await launch();
}

after(async () => {
  await app?.mf.dispose();
  if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
  if (persistBase) await rm(persistBase, { recursive: true, force: true });
});

async function login(persona) {
  const response = await call('local/login', null, { persona });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

function call(path, cookie, payload, {
  method, key = crypto.randomUUID(), originHeader = origin, headers: extraHeaders,
} = {}) {
  const headers = { ...(extraHeaders ?? {}) };
  const verb = method ?? (payload === undefined ? 'GET' : 'POST');
  if (cookie) headers.cookie = cookie;
  if (verb !== 'GET') {
    if (originHeader !== null) headers.origin = originHeader;
    headers['idempotency-key'] = key;
    if (payload !== undefined) headers['content-type'] = 'application/json';
  }
  return fetch(origin + '/api/v1/' + path, {
    method: verb,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

async function json(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function first(sql, ...args) {
  return app.db.prepare(sql).bind(...args).first();
}

async function all(sql, ...args) {
  return (await app.db.prepare(sql).bind(...args).all()).results;
}

async function count(sql, ...args) {
  return (await first(sql, ...args)).n;
}

async function createTicket(title, category = 'network', key = crypto.randomUUID()) {
  const payload = {
    title, description: 'service-operations の通常起票確認', category,
    impact: 2, urgency: 2, kind: 'incident',
  };
  return { payload, key, response: await call('tickets', requester, payload, { key }) };
}

test('mounts desk, KB, label, delivery, work-job and support-proposal routes on one router', async () => {
  const queues = await json(await call('desk/queues', agent));
  assert.equal(queues.role, 'agent');
  assert.ok(queues.groups.some((group) => group.id === 'helpdesk'));

  const label = await json(await call('desk/labels', agent, { name: '統合確認', color: '#467DB0' }));
  assert.equal(label.reused, false);
  assert.match(label.label.id, /^l-/);
  const labels = await json(await call('desk/labels', agent));
  assert.ok(labels.labels.some((entry) => entry.id === label.label.id));

  const draft = await json(await call('desk/article-drafts', agent, {
    title: '統合確認のナレッジ下書き', category: 'IT/ネットワーク',
    body: '通常ルータからデスク下書きを作成します。', visibility: 'company',
  }));
  assert.equal(draft.draft.status, 'draft');
  const drafts = await json(await call('desk/article-drafts', agent));
  assert.ok(drafts.drafts.some((entry) => entry.id === draft.targetId));

  const preferences = await json(await call('notification-preferences', requester));
  assert.equal(preferences.kinds.length, 6);
  assert.equal(preferences.note.includes('localhost'), true);

  const deliveries = await json(await call('deliveries', admin));
  assert.ok(Array.isArray(deliveries.messages));

  // The base router still owns its existing collections.
  const tickets = await json(await call('tickets', requester));
  assert.ok(Array.isArray(tickets.tickets));
  assert.equal(tickets.queue, 'all');
});

test('atomically routes normal web intake by category while preserving catalog and manual destinations', async () => {
  const network = await createTicket('VPN 接続の統合確認', 'network');
  assert.equal(network.response.status, 201);
  const networkBody = await json(network.response);
  const networkId = networkBody.targetId;
  const routed = await first(`SELECT group_id,routing_source,version FROM tickets WHERE id = ?`, networkId);
  assert.deepEqual(routed, { group_id: 'platform', routing_source: 'category', version: 1 });
  assert.equal(await count(`SELECT count(*) AS n FROM ticket_sla WHERE ticket_id = ?`, networkId), 1);
  assert.equal(await count(`SELECT count(*) AS n FROM ticket_support_proposals WHERE ticket_id = ?`, networkId), 1);
  assert.equal(await count(`SELECT count(*) AS n FROM operations WHERE target_id = ? AND action = 'ticket.create'`, networkId), 1);
  const createdEvents = await all(`SELECT event_type,payload FROM delivery_events WHERE aggregate_id = ?`, networkId);
  assert.deepEqual(createdEvents.map((event) => event.event_type), ['ticket.created']);
  assert.equal(JSON.parse(createdEvents[0].payload).groupId, 'platform');

  const replay = await call('tickets', requester, network.payload, { key: network.key });
  assert.equal(replay.status, 200);
  const replayed = await json(replay);
  assert.equal(replayed.targetId, networkId);
  assert.equal(replayed.replay, true);
  assert.equal(await count(`SELECT count(*) AS n FROM tickets WHERE title = ?`, 'VPN 接続の統合確認'), 1);

  // device starts at helpdesk. Move it to platform, then a normal intake must
  // follow that route atomically.
  const initialSettings = await json(await call('sla/settings', admin));
  const initialDevice = initialSettings.routes.find((route) => route.category === 'device');
  const routedSettings = await json(await call('sla/routes/device', admin, {
    version: initialDevice.version, groupId: 'platform',
  }, { method: 'PATCH' }));
  assert.equal(routedSettings.routes.find((route) => route.category === 'device').group_id, 'platform');

  const device = await createTicket('端末貸与の統合確認', 'device');
  assert.equal(device.response.status, 201);
  const deviceId = (await json(device.response)).targetId;
  assert.deepEqual(
    await first(`SELECT group_id,routing_source FROM tickets WHERE id = ?`, deviceId),
    { group_id: 'platform', routing_source: 'category' },
  );

  // A catalog ticket keeps its explicit fulfillment group even when the
  // category route points somewhere else.
  const submitted = await json(await call('requests', requester, {
    itemId: 'pc-loan', revision: 1,
    answers: { model: 'Windows ノート', startDate: '2027-01-12', pickup: '東京本社', reason: '統合確認' },
  }));
  const requestId = submitted.targetId;
  assert.equal((await call(`requests/${requestId}/decision`, manager, {
    version: 1, decision: 'approve', reason: '',
  })).status, 200);
  assert.equal((await call(`requests/${requestId}/decision`, serviceOwner, {
    version: 2, decision: 'approve', reason: '',
  })).status, 200);
  const request = await json(await call(`requests/${requestId}`, requester));
  const catalogTicketId = request.request.ticket.id;
  assert.deepEqual(
    await first(`SELECT group_id,routing_source FROM tickets WHERE id = ?`, catalogTicketId),
    { group_id: 'helpdesk', routing_source: 'catalog' },
  );

  // Explicit manual assignment survives later updates that keep the same
  // group and assignee.
  const beforeManual = (await json(await call(`tickets/${deviceId}`, admin))).ticket;
  const manualResponse = await call(`tickets/${deviceId}`, admin, {
    version: beforeManual.version, status: beforeManual.status, category: beforeManual.category,
    impact: beforeManual.impact, urgency: beforeManual.urgency,
    groupId: 'helpdesk', assigneeId: 'agent', tags: beforeManual.tags,
  }, { method: 'PATCH' });
  assert.equal(manualResponse.status, 200);
  assert.deepEqual(
    await first(`SELECT group_id,assignee_id,routing_source FROM tickets WHERE id = ?`, deviceId),
    { group_id: 'helpdesk', assignee_id: 'agent', routing_source: 'manual' },
  );
  const manual = (await json(await call(`tickets/${deviceId}`, admin))).ticket;
  assert.equal((await call(`tickets/${deviceId}`, admin, {
    version: manual.version, status: manual.status, category: manual.category,
    impact: manual.impact, urgency: manual.urgency,
    groupId: manual.group_id, assigneeId: manual.assignee_id, tags: manual.tags,
  }, { method: 'PATCH' })).status, 200);
  assert.equal(
    (await first(`SELECT routing_source FROM tickets WHERE id = ?`, deviceId)).routing_source,
    'manual',
  );

  // Disabling the route falls back to helpdesk in the same INSERT and records
  // request as the provenance instead of pretending the category applied.
  const settings = await json(await call('sla/settings', admin));
  const deviceRoute = settings.routes.find((route) => route.category === 'device');
  const disabled = await json(await call('sla/routes/device', admin, {
    version: deviceRoute.version, groupId: 'platform', active: false,
  }, { method: 'PATCH' }));
  assert.equal(disabled.routes.find((route) => route.category === 'device').active, false);
  const fallback = await createTicket('ルート無効時の統合確認', 'device');
  fallbackTicketId = (await json(fallback.response)).targetId;
  assert.deepEqual(
    await first(`SELECT group_id,routing_source FROM tickets WHERE id = ?`, fallbackTicketId),
    { group_id: 'helpdesk', routing_source: 'request' },
  );
});

test('reuses requester reply pending release, SLA resume, SLA scan and delivery outbox', async () => {
  const reply = await call(`tickets/${pendingTicket}/replies`, requester, {
    body: '状況を確認しました。対応を再開してください。', visibility: 'public',
  });
  assert.equal(reply.status, 201);
  assert.equal((await first(`SELECT status FROM tickets WHERE id = ?`, pendingTicket)).status, 'open');
  assert.notEqual(
    (await first(`SELECT ended_at FROM ticket_sla_pauses WHERE ticket_id = ? AND ended_at IS NOT NULL
      ORDER BY id DESC LIMIT 1`, pendingTicket)).ended_at,
    null,
  );
  assert.equal(await count(`SELECT count(*) AS n FROM ticket_sla_events
    WHERE ticket_id = ? AND kind = 'resumed'`, pendingTicket), 1);
  const replyEvents = await all(`SELECT id,event_type FROM delivery_events
    WHERE aggregate_id = ? ORDER BY event_type`, pendingTicket);
  assert.ok(replyEvents.some((event) => event.event_type === 'ticket.reply.public'));
  assert.ok(replyEvents.some((event) => event.event_type === 'ticket.status.changed'));

  await json(await call('deliveries/process', admin, { limit: 100 }));
  const replyEvent = replyEvents.find((event) => event.event_type === 'ticket.reply.public');
  const replyMessages = await all(`SELECT status,address FROM delivery_messages WHERE event_id = ?`, replyEvent.id);
  assert.ok(replyMessages.length > 0);
  assert.ok(replyMessages.every((message) => message.status === 'delivered'));
  assert.ok(replyMessages.every((message) => /@example\.test$|\.mock$/.test(message.address)));
  assert.equal(await count(`SELECT count(*) AS n FROM delivery_sink
    WHERE message_id IN (SELECT id FROM delivery_messages WHERE event_id = ?)`, replyEvent.id), replyMessages.length);

  const scan = await json(await call('sla/alerts/scan', admin, {}));
  assert.ok(scan.alerts.length > 0);
  assert.ok(await count(`SELECT count(*) AS n FROM ticket_sla_alerts WHERE ticket_id = ?`, overdueTicket) > 0);
  const alertEvent = await first(`SELECT id FROM delivery_events
    WHERE aggregate_id = ? AND event_type = 'ticket.sla.alert'
    ORDER BY created_at DESC,id DESC LIMIT 1`, overdueTicket);
  assert.ok(alertEvent?.id);
  await json(await call('deliveries/process', admin, { limit: 100 }));
  const alertMessages = await all(`SELECT status FROM delivery_messages WHERE event_id = ?`, alertEvent.id);
  assert.ok(alertMessages.length > 0);
  assert.ok(alertMessages.every((message) => message.status === 'delivered'));
});

test('runs approved work jobs and support proposals through the mounted operations router', async () => {
  const job = await json(await call(`tickets/${fallbackTicketId}/work-jobs`, agent, {
    kind: 'local_notice', summary: '統合確認のローカル模擬通知', payload: {},
  }));
  const jobId = job.targetId;
  assert.equal(job.job.state, 'pending_approval');
  const approval = await call(`work-jobs/${jobId}/approve`, admin, {
    version: job.job.version, decision: 'approve', reason: '別担当による承認',
  });
  assert.equal(approval.status, 200);
  const approved = await json(approval);
  assert.equal(approved.job.state, 'approved');

  await json(await call('deliveries/process', admin, { limit: 100 }));
  const succeeded = await json(await call(`work-jobs/${jobId}`, admin));
  assert.equal(succeeded.job.state, 'succeeded');
  assert.equal(succeeded.job.result.result.external, false);
  assert.equal(succeeded.job.result.result.mode, 'localhost-d1-simulation');
  assert.equal(await count(`SELECT count(*) AS n FROM operations
    WHERE target_id = ? AND action = 'work.job.execute'`, fallbackTicketId), 1);
  assert.equal(await count(`SELECT count(*) AS n FROM delivery_work_job_results WHERE job_id = ?`, jobId), 1);

  await json(await call('deliveries/process', admin, { limit: 100 }));
  await json(await call('deliveries/process', admin, { limit: 100 }));
  assert.equal(await count(`SELECT count(*) AS n FROM delivery_work_job_results WHERE job_id = ?`, jobId), 1);

  const proposals = await json(await call(`tickets/${fallbackTicketId}/support-proposals`, agent));
  assert.ok(proposals.proposals.length > 0);
  const proposal = proposals.proposals[0];
  assert.equal(proposal.state, 'proposed');
  const adopted = await json(await call(`support-proposals/${proposal.id}/adopt`, agent, {
    version: proposal.version, reason: '統合確認で採用',
  }));
  assert.equal(adopted.proposal.state, 'adopted');
  const approvedProposal = await json(await call(`support-proposals/${proposal.id}/approve`, admin, {
    version: adopted.proposal.version, decision: 'approve', reason: '別担当による承認',
  }));
  assert.equal(approvedProposal.proposal.state, 'approved');
  const executed = await json(await call(`support-proposals/${proposal.id}/execute`, agent, {
    version: approvedProposal.proposal.version,
  }));
  assert.equal(executed.proposal.state, 'executed');
  const run = await first(`SELECT result,checksum,event_id FROM support_proposal_runs WHERE proposal_id = ?`, proposal.id);
  assert.equal(JSON.parse(run.result).external, false);
  assert.equal(JSON.parse(run.result).mode, 'localhost-d1-simulation');
  assert.match(run.checksum, /^[a-f0-9]{64}$/);
  assert.equal(await count(`SELECT count(*) AS n FROM operations
    WHERE event_id = ? AND action = 'support.proposal.executed'`, run.event_id), 1);
  await json(await call('deliveries/process', admin, { limit: 100 }));
  await json(await call('deliveries/process', admin, { limit: 100 }));
  assert.equal(await count(`SELECT count(*) AS n FROM support_proposal_runs WHERE proposal_id = ?`, proposal.id), 1);
});

test('empty scheduler ticks add no audit/outbox and restart resumes queued work once', { timeout: 120000 }, async () => {
  // Settle all work that earlier scenarios queued.
  await json(await call('sla/alerts/scan', admin, { automatic: true }));
  await json(await call('deliveries/process', admin, { limit: 100, automatic: true }));
  const deniedProcess = await call('deliveries/process', agent, { limit: 100 });
  assert.equal(deniedProcess.status, 403);
  assert.equal((await deniedProcess.json()).code, 'FORBIDDEN');
  const schedulerCounts = async () => ({
    operations: await count(`SELECT count(*) AS n FROM operations
      WHERE action IN ('sla.alert.scan','delivery.process')`),
    outbox: await count('SELECT count(*) AS n FROM delivery_events'),
    messages: await count('SELECT count(*) AS n FROM delivery_messages'),
    alerts: await count('SELECT count(*) AS n FROM ticket_sla_alerts'),
    slaEvents: await count('SELECT count(*) AS n FROM ticket_sla_events'),
  });
  const before = await schedulerCounts();
  const emptyScan = await json(await call('sla/alerts/scan', admin, { automatic: true }));
  assert.deepEqual(emptyScan.alerts, []);
  const emptyProcess = await json(await call('deliveries/process', admin, { limit: 100, automatic: true }));
  assert.equal(emptyProcess.fanout.events, 0);
  assert.equal(emptyProcess.notifications.claimed, 0);
  assert.equal(emptyProcess.jobs.claimed, 0);
  assert.deepEqual(await schedulerCounts(), before);

  // A real transition still writes its audit row and outbox event.
  const work = await createTicket('再起動後も自動処理する作業', 'software');
  assert.equal(work.response.status, 201);
  const workTicketId = (await json(work.response)).targetId;
  const job = await json(await call(`tickets/${workTicketId}/work-jobs`, agent, {
    kind: 'local_notice', summary: '再起動後の単一実行確認', payload: {},
  }));
  const approvedJob = await json(await call(`work-jobs/${job.targetId}/approve`, admin, {
    version: job.job.version, decision: 'approve', reason: '再起動前の独立承認',
  }));
  assert.equal(approvedJob.job.state, 'approved');
  const alertCount = () => count(
    'SELECT count(*) AS n FROM ticket_sla_alerts WHERE ticket_id = ?', overdueTicket);
  const alertMessages = () => count(`SELECT count(*) AS n FROM delivery_messages m
    JOIN delivery_events e ON e.id = m.event_id
    WHERE e.event_type = 'ticket.sla.alert' AND e.aggregate_id = ?`, overdueTicket);
  const processAudits = () => count(
    "SELECT count(*) AS n FROM operations WHERE action = 'delivery.process'");
  const scanAudits = () => count(
    "SELECT count(*) AS n FROM operations WHERE action = 'sla.alert.scan'");
  const alertsBeforeRestart = await alertCount();
  const messagesBeforeRestart = await alertMessages();
  const auditsBeforeRestart = await processAudits();
  const scanAuditsBeforeRestart = await scanAudits();

  await restart();

  const pendingJob = await json(await call(`work-jobs/${job.targetId}`, admin));
  assert.equal(pendingJob.job.state, 'approved');
  const afterRestart = await json(await call('deliveries/process', admin, { limit: 100, automatic: true }));
  assert.ok(afterRestart.jobs.succeeded >= 1);
  assert.equal(await processAudits(), auditsBeforeRestart + 1);
  const executedJob = await json(await call(`work-jobs/${job.targetId}`, admin));
  assert.equal(executedJob.job.state, 'succeeded');
  assert.equal(await count(
    'SELECT count(*) AS n FROM delivery_work_job_results WHERE job_id = ?', job.targetId), 1);
  assert.equal(await count(`SELECT count(*) AS n FROM operations
    WHERE action = 'work.job.execute' AND target_id = ?`, workTicketId), 1);

  // Repeated processing and scanning must not duplicate the persisted work or
  // the deadline notification that was already delivered before the restart.
  await json(await call('deliveries/process', admin, { limit: 100, automatic: true }));
  assert.equal(await count(
    'SELECT count(*) AS n FROM delivery_work_job_results WHERE job_id = ?', job.targetId), 1);
  const repeatedScan = await json(await call(
    `tickets/${overdueTicket}/sla/alerts/scan`, admin, { automatic: true }));
  assert.deepEqual(repeatedScan.alerts, []);
  assert.equal(await scanAudits(), scanAuditsBeforeRestart);
  assert.equal(await alertCount(), alertsBeforeRestart);
  assert.equal(await alertMessages(), messagesBeforeRestart);
  await json(await call('deliveries/process', admin, { limit: 100, automatic: true }));
  assert.equal(await alertMessages(), messagesBeforeRestart);
});

test('keeps manual empty operations audited while automatic ticks stay quiet', { timeout: 120000 }, async () => {
  const actionCount = (action) => count(
    'SELECT count(*) AS n FROM operations WHERE action = ?', action);
  // A second admin lets the test demote the request's actor without tripping
  // the database's last-admin guard, and keeps the real admin untouched.
  await app.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department)
    VALUES ('stale-admin','urn:surf:local','stale-admin','権限変更の確認','admin','IT')`).run();
  const staleAdmin = await login('stale-admin');
  const restoreAdmin = () => app.db.prepare(
    "UPDATE users SET role = 'admin' WHERE id = 'stale-admin'").run();
  const demoteAfterAuth = (path, payload, options = {}) => call(path, staleAdmin, payload, {
    ...options, headers: { ...(options.headers ?? {}), 'x-test-demote-admin-after-auth': '1' },
  });

  // Settle everything earlier scenarios queued so both queues are empty.
  await json(await call('sla/alerts/scan', admin, { automatic: true }));
  await json(await call('deliveries/process', admin, { limit: 100, automatic: true }));
  const scanKey = crypto.randomUUID();
  const processKey = crypto.randomUUID();
  const staleKey = crypto.randomUUID();
  const staleReceipt = await json(await call(
    'deliveries/process', staleAdmin, { limit: 100 }, { key: staleKey }));
  assert.ok(staleReceipt.operationId);
  const scanBefore = await actionCount('sla.alert.scan');
  const processBefore = await actionCount('delivery.process');

  // An explicit manual press is one audited operation even with zero items.
  // The SLA UI sends POST without a JSON body, so exercise that shape too.
  const manualScan = await json(await call(
    'sla/alerts/scan', admin, undefined, { method: 'POST', key: scanKey }));
  assert.ok(manualScan.operationId);
  assert.deepEqual(manualScan.alerts, []);
  assert.equal(await actionCount('sla.alert.scan'), scanBefore + 1);
  const manualProcess = await json(await call(
    'deliveries/process', admin, { limit: 100 }, { key: processKey }));
  assert.ok(manualProcess.operationId);
  assert.equal(manualProcess.fanout.events, 0);
  assert.equal(manualProcess.notifications.claimed, 0);
  assert.equal(manualProcess.jobs.claimed, 0);
  assert.equal(await actionCount('delivery.process'), processBefore + 1);

  // Replaying the same operation ids returns the original receipt without a
  // second audit and without running another cycle.
  const scanReplay = await json(await call(
    'sla/alerts/scan', admin, undefined, { method: 'POST', key: scanKey }));
  const processReplay = await json(await call(
    'deliveries/process', admin, { limit: 100 }, { key: processKey }));
  assert.equal(scanReplay.operationId, manualScan.operationId);
  assert.equal(scanReplay.replay, true);
  assert.equal(processReplay.operationId, manualProcess.operationId);
  assert.equal(processReplay.replay, true);
  assert.equal(await actionCount('sla.alert.scan'), scanBefore + 1);
  assert.equal(await actionCount('delivery.process'), processBefore + 1);

  // A pure scheduler tick with nothing to do stays un-audited.
  const autoScan = await json(await call('sla/alerts/scan', admin, { automatic: true }));
  const autoProcess = await json(await call(
    'deliveries/process', admin, { limit: 100, automatic: true }));
  assert.equal(autoScan.operationId, null);
  assert.equal(autoProcess.operationId, null);
  assert.equal(await actionCount('sla.alert.scan'), scanBefore + 1);
  assert.equal(await actionCount('delivery.process'), processBefore + 1);

  // New work arrives after both receipts were written. Replaying the old ids
  // must not dispatch its outbox event nor raise its SLA alert.
  const created = await json(await call('tickets', requester, {
    title: '再送が新しい作業を処理しない確認', description: '合成DBの回帰確認',
    category: 'network', impact: 2, urgency: 2, kind: 'incident',
  }));
  const newTicketId = created.targetId;
  // Backdate the synthetic ticket so its deadline is already visible to the
  // scan regardless of the current business-calendar window.
  await app.db.prepare('UPDATE tickets SET created_at = ? WHERE id = ?')
    .bind(new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(), newTicketId).run();
  const newEvent = await first(`SELECT id FROM delivery_events WHERE aggregate_id = ?
    AND event_type = 'ticket.created'`, newTicketId);
  assert.ok(newEvent?.id);
  const scanReplayAfterWork = await json(await call(
    'sla/alerts/scan', admin, undefined, { method: 'POST', key: scanKey }));
  const processReplayAfterWork = await json(await call(
    'deliveries/process', admin, { limit: 100 }, { key: processKey }));
  assert.equal(scanReplayAfterWork.operationId, manualScan.operationId);
  assert.equal(processReplayAfterWork.operationId, manualProcess.operationId);
  assert.equal(await count(
    'SELECT count(*) AS n FROM ticket_sla_alerts WHERE ticket_id = ?', newTicketId), 0);
  assert.equal(await count(
    'SELECT count(*) AS n FROM delivery_event_dispatches WHERE event_id = ?', newEvent.id), 0);
  assert.equal(await actionCount('sla.alert.scan'), scanBefore + 1);
  assert.equal(await actionCount('delivery.process'), processBefore + 1);

  // A stale actor snapshot must not process the newly queued work. The route
  // re-reads the current admin role/session before its work path.
  try {
    const staleWork = await demoteAfterAuth(
      'deliveries/process', { limit: 100, automatic: true });
    assert.equal(staleWork.status, 403);
  } finally {
    await restoreAdmin();
  }
  assert.equal(await count(
    'SELECT count(*) AS n FROM delivery_event_dispatches WHERE event_id = ?', newEvent.id), 0);
  assert.equal(await actionCount('delivery.process'), processBefore + 1);

  // A new automatic tick processes the new work and records the transition.
  const autoProcessWork = await json(await call(
    'deliveries/process', admin, { limit: 100, automatic: true }));
  assert.ok(autoProcessWork.fanout.events >= 1);
  assert.equal(await actionCount('delivery.process'), processBefore + 2);
  assert.ok(await count(
    'SELECT count(*) AS n FROM delivery_event_dispatches WHERE event_id = ?', newEvent.id) >= 1);

  // With the delivery queue empty again, an automatic tick stays un-audited,
  // but a stale actor is still refused before that empty-path check.
  try {
    const staleEmpty = await demoteAfterAuth(
      'deliveries/process', { limit: 100, automatic: true });
    assert.equal(staleEmpty.status, 403);
  } finally {
    await restoreAdmin();
  }
  assert.equal(await actionCount('delivery.process'), processBefore + 2);

  const autoScanWork = await json(await call('sla/alerts/scan', admin, { automatic: true }));
  assert.ok(autoScanWork.alerts.some((alert) => alert.ticketId === newTicketId));
  assert.equal(await actionCount('sla.alert.scan'), scanBefore + 2);
  assert.ok(await count(
    'SELECT count(*) AS n FROM ticket_sla_alerts WHERE ticket_id = ?', newTicketId) > 0);

  // A replayed receipt must not run under a stale actor either.
  try {
    const staleReplay = await demoteAfterAuth(
      'deliveries/process', { limit: 100 }, { key: staleKey });
    assert.equal(staleReplay.status, 403);
  } finally {
    await restoreAdmin();
  }
  assert.equal(await actionCount('delivery.process'), processBefore + 2);
});

test('local start runs SLA scan plus delivery/work jobs automatically and stops the runner', { timeout: 240000 }, async () => {
  // Release the in-process Worker before starting the real local entry. The
  // child reuses the already-migrated persistence directory so this test
  // measures the runner and real HTTP, not a second full migration under the
  // full suite's parallel load.
  await app?.mf.dispose();
  app = null;
  const children = new Set();
  const startLocal = async () => {
    const output = { stdout: '', stderr: '' };
    let exited = null;
    const child = spawn(process.execPath, [join(root, 'local/start.mjs')], {
      cwd: root,
      env: {
        ...process.env,
        SURF_ENVIRONMENT: 'development',
        SURF_PORT: '0',
        SURF_PERSIST: persistDir,
        SURF_OPERATIONS_INTERVAL_MS: '1000',
        SURF_OPERATIONS_RUNNER: 'on',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.add(child);
    child.stdout.on('data', (chunk) => { output.stdout += chunk; });
    child.stderr.on('data', (chunk) => { output.stderr += chunk; });
    child.once('exit', (code, signal) => {
      exited = { code, signal };
      children.delete(child);
    });
    let localOrigin = '';
    await waitUntil(() => {
      if (exited) return true;
      const match = /SURF ITSM\s+\|\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(output.stdout);
      if (match) localOrigin = match[1];
      return localOrigin !== '';
    }, 90000, () => `start.mjs did not become ready.\nstdout:\n${output.stdout}\nstderr:\n${output.stderr}`);
    assert.equal(exited, null,
      `start.mjs exited before becoming ready.\nstdout:\n${output.stdout}\nstderr:\n${output.stderr}`);
    // The printed URL is not the acceptance signal: wait for the real server.
    await waitUntil(async () => {
      if (exited) return true;
      const response = await fetch(localOrigin + '/api/v1/local/accounts').catch(() => null);
      return response?.status === 200;
    }, 15000, () => `start.mjs did not answer HTTP.\nstdout:\n${output.stdout}\nstderr:\n${output.stderr}`);
    assert.equal(exited, null,
      `start.mjs exited before answering HTTP.\nstdout:\n${output.stdout}\nstderr:\n${output.stderr}`);
    const localLogin = async (persona) => {
      const response = await fetch(localOrigin + '/api/v1/local/login', {
        method: 'POST',
        headers: { origin: localOrigin, 'content-type': 'application/json' },
        body: JSON.stringify({ persona }),
      });
      assert.equal(response.status, 200);
      return response.headers.get('set-cookie').split(';')[0];
    };
    return { child, output, origin: localOrigin, localLogin };
  };
  const stopLocal = async ({ child, output }) => {
    child.kill('SIGTERM');
    const exit = await Promise.race([
      new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal }))),
      new Promise((resolve) => setTimeout(() => resolve(null), 8000)),
    ]);
    assert.ok(exit, `start.mjs did not stop.\nstdout:\n${output.stdout}\nstderr:\n${output.stderr}`);
    assert.equal(exit.code, 0);
    assert.ok(output.stdout.includes('"stopped":true') || output.stderr.includes('stopped'),
      `runner stop was not logged.\nstdout:\n${output.stdout}\nstderr:\n${output.stderr}`);
  };
  try {
    const first = await startLocal();
    const localAdmin = await first.localLogin('admin');
    const localRequester = await first.localLogin('requester');
    const localAgent = await first.localLogin('agent');
    const assertHardened = (response, label) => {
      assert.match(response.headers.get('content-security-policy') ?? '',
        /default-src 'none';.*frame-ancestors 'none'/, label);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff', label);
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer', label);
    };
    const deskResponse = await fetch(first.origin + '/api/v1/desk/queues', {
      headers: { cookie: localAgent },
    });
    assert.equal(deskResponse.status, 200);
    assertHardened(deskResponse, 'desk response');
    const deliveriesResponse = await fetch(first.origin + '/api/v1/deliveries', {
      headers: { cookie: localAdmin },
    });
    assert.equal(deliveriesResponse.status, 200);
    assertHardened(deliveriesResponse, 'delivery response');
    await json(await fetch(first.origin + '/api/v1/governance/auditors', {
      method: 'POST',
      headers: {
        cookie: localAdmin, origin: first.origin,
        'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({
        userId: 'agent', reason: '通常起動の監査確認',
        logFrom: '2000-01-01T00:00:00.000Z', logTo: '2999-01-01T00:00:00.000Z',
      }),
    }));
    const deniedDesk = await fetch(first.origin + '/api/v1/desk/labels', {
      method: 'POST',
      headers: {
        cookie: localAgent, origin: first.origin,
        'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({ name: '監査者は作成不可', color: '#000000' }),
    });
    assert.equal(deniedDesk.status, 403);
    assert.equal((await deniedDesk.json()).code, 'AUDITOR_READ_ONLY');
    const deniedDelivery = await fetch(first.origin + '/api/v1/deliveries/process', {
      method: 'POST',
      headers: {
        cookie: localAgent, origin: first.origin,
        'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({ limit: 10 }),
    });
    assert.equal(deniedDelivery.status, 403);
    assert.equal((await deniedDelivery.json()).code, 'AUDITOR_READ_ONLY');
    await json(await fetch(first.origin + '/api/v1/governance/auditors/agent/revoke', {
      method: 'POST',
      headers: {
        cookie: localAdmin, origin: first.origin,
        'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({ reason: '通常起動の監査確認終了' }),
    }));
    const createTicketAt = async (localOrigin, cookie, title) => json(await fetch(
      localOrigin + '/api/v1/tickets', {
        method: 'POST',
        headers: {
          cookie, origin: localOrigin,
          'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          title, description: 'ローカル自動処理の確認',
          category: 'network', impact: 2, urgency: 2, kind: 'incident',
        }),
      },
    ));
    const created = await createTicketAt(first.origin, localRequester, 'npm run dev の自動処理確認');
    const ticketId = created.targetId;
    const delivered = async (localOrigin, cookie, targetId) => {
      const response = await fetch(localOrigin + `/api/v1/deliveries?targetId=${targetId}`, {
        headers: { cookie },
      });
      if (!response.ok) return null;
      return response.json();
    };
    await waitUntil(async () => {
      const body = await delivered(first.origin, localAdmin, ticketId).catch(() => null);
      return body?.messages.some((message) => message.status === 'delivered');
    }, 15000, () => `delivery runner did not process the local ticket.\nstdout:\n${first.output.stdout}\nstderr:\n${first.output.stderr}`);
    const beforeRestart = await delivered(first.origin, localAdmin, ticketId);
    const createdMessageIds = beforeRestart.messages
      .filter((message) => message.event_type === 'ticket.created')
      .map((message) => message.id).sort();
    assert.ok(createdMessageIds.length > 0);

    await stopLocal(first);

    const second = await startLocal();
    const secondAdmin = await second.localLogin('admin');
    const secondRequester = await second.localLogin('requester');
    const afterRestart = await delivered(second.origin, secondAdmin, ticketId);
    assert.deepEqual(afterRestart.messages
      .filter((message) => message.event_type === 'ticket.created')
      .map((message) => message.id).sort(), createdMessageIds,
    'restart duplicated an already delivered notification');

    const currentSettings = await json(await fetch(second.origin + '/api/v1/sla/settings', {
      headers: { cookie: secondAdmin },
    }));
    const updatedSettings = await json(await fetch(second.origin + '/api/v1/sla/settings', {
      method: 'PATCH',
      headers: {
        cookie: secondAdmin, origin: second.origin,
        'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({
        version: currentSettings.settings.version,
        alertLeadMinutes: currentSettings.settings.alert_lead_minutes + 5,
      }),
    }));
    assert.equal(updatedSettings.settings.alert_lead_minutes,
      currentSettings.settings.alert_lead_minutes + 5);

    const restarted = await createTicketAt(second.origin, secondRequester, '再起動後の新規作業確認');
    await waitUntil(async () => {
      const body = await delivered(second.origin, secondAdmin, restarted.targetId).catch(() => null);
      return body?.messages.some((message) => message.status === 'delivered');
    }, 15000, () => `delivery runner did not process work created after restart.\nstdout:\n${second.output.stdout}\nstderr:\n${second.output.stderr}`);
    // The updated lead time is applied by the restarted runner's SLA scan, and
    // its deadline notification reaches the same delivery outbox exactly once.
    await waitUntil(async () => {
      const body = await delivered(second.origin, secondAdmin, restarted.targetId).catch(() => null);
      return body?.messages.some((message) =>
        message.event_type === 'ticket.sla.alert' && message.status === 'delivered');
    }, 15000, () => `the restarted runner did not deliver the SLA alert.\nstdout:\n${second.output.stdout}\nstderr:\n${second.output.stderr}`);
    await stopLocal(second);
  } finally {
    for (const child of children) child.kill('SIGKILL');
  }
});

async function waitUntil(check, timeout, failure) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(failure?.() ?? `timeout${lastError ? `: ${lastError}` : ''}`);
}
