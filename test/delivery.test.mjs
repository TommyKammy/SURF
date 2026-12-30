import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const wrapperSource = `import base from '${root}src/index.ts';
import { deliveryRoute, processDeliveryMessages } from '${root}src/delivery.ts';
import { HttpError } from '${root}src/http.ts';
import { unauthenticated } from '${root}src/identity.ts';
const deliveredPath = (path) => path === '/api/v1/notification-preferences'
  || path === '/api/v1/me/notification-preferences'
  || path === '/api/v1/notification-destinations' || path.startsWith('/api/v1/deliveries')
  || path.startsWith('/api/v1/support-proposals') || path.startsWith('/api/v1/work-jobs')
  || /^\\/api\\/v1\\/tickets\\/[a-f0-9-]{36}\\/(support-proposals|work-jobs)(\\/|$)/.test(path);
const cookie = (request) => /(?:^|;\\s*)surf_session=([a-f\\d.-]{73})(?:;|$)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? '';
async function digest(token) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2,'0')).join('');
}
function actorFor(db, session) {
  return db.prepare(\`SELECT u.id,u.role,u.name,u.department,u.authz_version FROM local_sessions s
    JOIN users u ON u.id = s.user_id AND u.active = 1 WHERE s.token = ? AND s.expires_at > unixepoch()\`).bind(session).first();
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/__test/delivery-messages') {
      const mode = url.searchParams.get('mode') ?? '';
      const recipient = url.searchParams.get('recipient') ?? '';
      const transport = async (message) => {
        if (message.recipient_user_id === recipient) {
          if (mode === 'revoke-membership') {
            await env.DB.prepare('DELETE FROM memberships WHERE user_id = ? AND group_id = ?')
              .bind(recipient, 'helpdesk').run();
          } else if (mode === 'expire-lease') {
            await env.DB.prepare('UPDATE delivery_messages SET lease_until = ? WHERE id = ?')
              .bind(new Date(Date.now() - 1000).toISOString(), message.id).run();
          }
        }
        return { detail: { testMode: mode, external: false } };
      };
      return Response.json(await processDeliveryMessages(env.DB, { limit: 100, transport }));
    }
    if (!deliveredPath(url.pathname)) return base.fetch(request, env);
    const db = env.DB.withSession('first-primary');
    const correlation = crypto.randomUUID();
    try {
      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
        throw new HttpError(403, 'ORIGIN_DENIED', '同じオリジンから送信してください。');
      }
      const session = await digest(cookie(request));
      const actor = await actorFor(db, session);
      if (!actor) throw unauthenticated();
      const response = await deliveryRoute({ db, actor, request, correlation, session }, url);
      if (response) return response;
      return base.fetch(request, env);
    } catch (err) {
      const error = err instanceof HttpError ? err : new HttpError(500, 'INTERNAL_ERROR', '処理を完了できませんでした。');
      if (error.status === 500) console.error(JSON.stringify({ correlation, error: String(err), stack: err?.stack }));
      return Response.json({ schemaVersion: 1, code: error.code, message: error.message, correlationId: correlation }, { status: error.status });
    }
  }
};`;

let app;
let dir;
let work;
let worker;
let origin;
let requester;
let agent;
let platformAgent;
let admin;

before(async () => {
  work = await mkdtemp(join(tmpdir(), 'surf-delivery-worker-'));
  await writeFile(join(work, 'wrapper.ts'), wrapperSource);
  worker = join(work, 'worker.mjs');
  await build({
    entryPoints: [join(work, 'wrapper.ts')], bundle: true, platform: 'neutral',
    format: 'esm', target: 'es2023', outfile: worker,
  });
  dir = await mkdtemp(join(tmpdir(), 'surf-delivery-test-'));
  await boot();
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
  if (work) await rm(work, { recursive: true, force: true });
});

async function boot() {
  app = await start({
    persist: dir,
    modules: [{ type: 'ESModule', path: worker }],
    modulesRoot: work,
  });
  origin = app.url.origin;
  [requester, agent, platformAgent, admin] = await Promise.all(
    ['requester', 'agent', 'platform-agent', 'admin'].map(login),
  );
}

async function restart() {
  await app.mf.dispose();
  await boot();
}

async function login(persona) {
  const response = await call('local/login', null, { persona });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

function call(path, cookie, payload, options = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (payload !== undefined) Object.assign(headers, {
    origin, 'content-type': 'application/json', 'idempotency-key': options.key ?? crypto.randomUUID(),
  });
  return fetch(origin + '/api/v1/' + path, {
    method: options.method ?? (payload === undefined ? 'GET' : 'POST'),
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

async function json(response) {
  const value = await response.json();
  assert.ok(response.ok, JSON.stringify(value));
  return value;
}

async function createTicket(title = 'VPN 接続の確認', category = 'software') {
  return json(await call('tickets', requester, {
    title, description: '段階3の結合確認', category, impact: 1, urgency: 1, kind: 'incident',
  }));
}

async function messageRows(ticketId) {
  return (await app.db.prepare(`SELECT m.*,e.event_type FROM delivery_messages m
    JOIN delivery_events e ON e.id = m.event_id
    WHERE m.target_id = ? ORDER BY m.created_at,m.id`).bind(ticketId).all()).results;
}

async function queueMessage(ticketId, recipientId) {
  const eventId = 'test-commit-' + crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const now = new Date().toISOString();
  await app.db.prepare(`INSERT INTO delivery_events
    (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
    VALUES (?,?,?,?,?,?,?,?)`).bind(
    eventId, 'ticket.status.changed', 'ticket', ticketId, 'agent',
    JSON.stringify({ ticketId }), eventId, now,
  ).run();
  await app.db.prepare(`INSERT INTO delivery_messages
    (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,
     target_label,dedupe_key,status,attempts,next_attempt_at,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'pending',0,?,?,?)`).bind(
    messageId, eventId, 'email', recipientId, recipientId, `${recipientId}@example.test`,
    '配送確定の確認', '配送確定の確認', 'ticket', ticketId, '配送確定の確認',
    `test-commit:${messageId}`, now, now, now,
  ).run();
  return { eventId, messageId };
}

function processTestMessages(query = '') {
  return fetch(`${origin}/__test/delivery-messages${query ? `?${query}` : ''}`).then(json);
}

async function sinkCount(messageId) {
  return (await app.db.prepare('SELECT count(*) AS n FROM delivery_sink WHERE message_id = ?')
    .bind(messageId).first()).n;
}

test('routes network intake to platform and hides it from the helpdesk agent', async () => {
  const created = await createTicket('ネットワーク経路の確認', 'network');
  const ticketId = created.targetId;
  assert.equal(created.ticket.group_id, 'platform');
  const row = await app.db.prepare('SELECT group_id,routing_source FROM tickets WHERE id = ?')
    .bind(ticketId).first();
  assert.equal(row.group_id, 'platform');
  assert.equal(row.routing_source, 'category');

  // Denying the helpdesk agent must come from the normal ticket visibility
  // rule, not from removing the agent's role or the platform group membership.
  const hidden = await call('tickets/' + ticketId, agent);
  assert.equal(hidden.status, 404);
  assert.equal((await hidden.json()).code, 'NOT_FOUND');
  assert.equal((await json(await call('tickets/' + ticketId, requester))).ticket.id, ticketId);
  const platformView = await json(await call('tickets/' + ticketId, platformAgent));
  assert.equal(platformView.ticket.id, ticketId);
  assert.equal(platformView.ticket.group_id, 'platform');
  assert.equal(platformView.ticket.can_manage, true);
});

test('stores outbox events atomically, applies per-kind preferences and role-based recipients', async () => {
  await json(await call('notification-preferences', requester, {
    preferences: [
      { kind: 'status_change', email: true, slack: false, teams: true },
      { kind: 'public_reply', email: true, slack: false, teams: false },
    ],
  }, { method: 'PATCH' }));
  const alias = await json(await call('me/notification-preferences', requester));
  assert.equal(alias.preferences.find((entry) => entry.kind === 'status_change').teams, true);

  const created = await createTicket('VPN 接続の確認');
  const ticketId = created.targetId;
  // Delivery recipients are checked from the helpdesk group, so this fixture
  // must stay on the category route that actually reaches helpdesk.
  assert.equal(created.ticket.group_id, 'helpdesk');
  const events = (await app.db.prepare(`SELECT event_type FROM delivery_events
    WHERE aggregate_id = ? ORDER BY event_type`).bind(ticketId).all()).results.map((row) => row.event_type);
  assert.deepEqual(events, ['ticket.created']);

  const detail = await json(await call('tickets/' + ticketId, agent));
  const ticket = detail.ticket;
  const replied = await call('tickets/' + ticketId + '/replies', agent, {
    body: 'VPN クライアントの版を確認してください。', visibility: 'public',
  });
  assert.equal(replied.status, 201, await replied.clone().text());
  const afterReply = (await json(await call('tickets/' + ticketId, agent))).ticket;
  await json(await call('tickets/' + ticketId, agent, {
    version: afterReply.version, status: 'pending', category: afterReply.category,
    impact: afterReply.impact, urgency: afterReply.urgency, groupId: afterReply.group_id,
    assigneeId: afterReply.assignee_id, tags: afterReply.tags,
  }, { method: 'PATCH' }));

  const beforeProcess = (await app.db.prepare(`SELECT event_type FROM delivery_events
    WHERE aggregate_id = ? ORDER BY event_type`).bind(ticketId).all()).results.map((row) => row.event_type);
  assert.deepEqual(beforeProcess, ['ticket.created', 'ticket.reply.public', 'ticket.status.changed']);
  assert.equal((await app.db.prepare(`SELECT count(*) AS n FROM delivery_event_dispatches d
    JOIN delivery_events e ON e.id = d.event_id WHERE e.aggregate_id = ?`).bind(ticketId).first()).n, 0);

  const processed = await json(await call('deliveries/process', admin, { limit: 100 }));
  assert.ok(processed.fanout.messages >= 3);
  assert.equal(processed.notifications.failed, 0);

  const rows = await messageRows(ticketId);
  const requesterStatus = rows.filter((row) => row.recipient_user_id === 'requester'
    && row.event_type === 'ticket.status.changed');
  assert.deepEqual([...new Set(requesterStatus.map((row) => row.channel))].sort(), ['email', 'teams']);
  const requesterReply = rows.filter((row) => row.recipient_user_id === 'requester'
    && row.event_type === 'ticket.reply.public');
  assert.deepEqual([...new Set(requesterReply.map((row) => row.channel))], ['email']);
  assert.ok(rows.some((row) => row.recipient_user_id === 'agent' && row.channel === 'slack'));
  assert.ok(!rows.some((row) => row.recipient_user_id === 'platform-agent'));
  assert.ok(rows.every((row) => row.status === 'delivered'));
  assert.ok(rows.every((row) => row.target_type === 'ticket' && row.target_id === ticketId));

  const delivered = await json(await call('deliveries?status=delivered&targetId=' + encodeURIComponent(ticketId), admin));
  assert.ok(delivered.messages.length >= rows.length);
  assert.ok(delivered.messages.every((message) => message.target.link === '#tickets?id=' + ticketId));
  const dispatches = await app.db.prepare(`SELECT count(*) AS n FROM delivery_event_dispatches d
    JOIN delivery_events e ON e.id = d.event_id WHERE e.aggregate_id = ?`).bind(ticketId).first();
  assert.equal(dispatches.n, 3);
});

test('retries failed delivery from its target link and tolerates concurrent consumers', async () => {
  const created = await createTicket('配送失敗の確認');
  const ticketId = created.targetId;
  const eventId = 'test-delivery-' + crypto.randomUUID();
  const at = new Date().toISOString();
  await app.db.prepare(`INSERT INTO delivery_events
    (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
    VALUES (?,?,?,?,?,?,?,?)`).bind(
    eventId, 'ticket.created', 'ticket', ticketId, 'requester',
    JSON.stringify({ ticketId, number: created.ticket.number, title: created.ticket.title }),
    eventId, at,
  ).run();
  await app.db.prepare(`CREATE TRIGGER test_delivery_failure BEFORE INSERT ON delivery_sink
    BEGIN SELECT RAISE(ABORT, 'injected delivery failure'); END`).run();

  const failedCycle = await json(await call('deliveries/process', admin, { limit: 100 }));
  assert.ok(failedCycle.notifications.retried >= 1);
  const failed = (await app.db.prepare(`SELECT * FROM delivery_messages WHERE event_id = ? ORDER BY id`)
    .bind(eventId).all()).results;
  assert.ok(failed.length >= 1);
  assert.ok(failed.every((row) => row.status === 'retry' && row.attempts === 1 && /injected/.test(row.last_error)));
  const history = (await app.db.prepare(`SELECT outcome FROM delivery_attempts
    WHERE message_id = ? ORDER BY id`).bind(failed[0].id).all()).results.map((row) => row.outcome);
  assert.deepEqual(history, ['retry']);

  await app.db.prepare('DROP TRIGGER test_delivery_failure').run();
  await json(await call('deliveries/' + failed[0].id + '/retry', agent, {}));
  await json(await call('deliveries/process', admin, { limit: 100 }));
  const delivered = await app.db.prepare('SELECT * FROM delivery_messages WHERE id = ?').bind(failed[0].id).first();
  assert.equal(delivered.status, 'delivered');
  const outcomes = (await app.db.prepare(`SELECT outcome FROM delivery_attempts
    WHERE message_id = ? ORDER BY id`).bind(failed[0].id).all()).results.map((row) => row.outcome);
  assert.deepEqual(outcomes, ['retry', 'requeued', 'delivered']);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM delivery_sink WHERE message_id = ?')
    .bind(failed[0].id).first()).n, 1);

  const concurrentEvent = 'test-concurrent-' + crypto.randomUUID();
  await app.db.prepare(`INSERT INTO delivery_events
    (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
    VALUES (?,?,?,?,?,?,?,?)`).bind(
    concurrentEvent, 'ticket.created', 'ticket', ticketId, 'requester',
    JSON.stringify({ ticketId, number: created.ticket.number, title: created.ticket.title }),
    concurrentEvent, new Date().toISOString(),
  ).run();
  const [first, second] = await Promise.all([
    call('deliveries/process', admin, { limit: 100 }),
    call('deliveries/process', admin, { limit: 100 }),
  ]);
  assert.equal(first.status, 200, await first.clone().text());
  assert.equal(second.status, 200, await second.clone().text());
  const concurrent = (await app.db.prepare(`SELECT m.id,m.status,
    (SELECT count(*) FROM delivery_sink s WHERE s.message_id = m.id) AS sinks,
    (SELECT count(*) FROM delivery_attempts a WHERE a.message_id = m.id AND a.outcome = 'delivered') AS delivered
    FROM delivery_messages m WHERE m.event_id = ?`).bind(concurrentEvent).all()).results;
  assert.ok(concurrent.length >= 1);
  assert.ok(concurrent.every((row) => row.status === 'delivered' && row.sinks === 1 && row.delivered === 1));
});

test('rechecks target access and lease in the sink commit and rolls back partial writes', async () => {
  const created = await createTicket('配送確定の認可確認');
  const ticketId = created.targetId;
  const revokedId = 'delivery-revoked-' + crypto.randomUUID().slice(0, 8);
  await app.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department)
    VALUES (?,?,?,?,?,?)`).bind(
    revokedId, 'urn:surf:local', revokedId, '配送 取消', 'agent', 'IT',
  ).run();
  await app.db.prepare('INSERT INTO memberships(user_id,group_id) VALUES (?,?)')
    .bind(revokedId, 'helpdesk').run();

  // Membership disappears during transport, after the pre-check. The final
  // guard must reject the sink write while a still-authorized peer is delivered.
  const revoked = await queueMessage(ticketId, revokedId);
  const normal = await queueMessage(ticketId, 'agent');
  const deniedCycle = await processTestMessages(`mode=revoke-membership&recipient=${revokedId}`);
  assert.ok(deniedCycle.suppressed >= 1);
  const revokedRow = await app.db.prepare('SELECT * FROM delivery_messages WHERE id = ?')
    .bind(revoked.messageId).first();
  assert.equal(revokedRow.status, 'failed');
  assert.match(revokedRow.last_error, /閲覧権限/);
  assert.equal(await sinkCount(revoked.messageId), 0);
  const revokedAttempt = await app.db.prepare(`SELECT outcome,detail FROM delivery_attempts
    WHERE message_id = ? ORDER BY id DESC LIMIT 1`).bind(revoked.messageId).first();
  assert.equal(revokedAttempt.outcome, 'failed');
  assert.equal(JSON.parse(revokedAttempt.detail).suppressed, true);
  assert.equal(JSON.parse(revokedAttempt.detail).reason, 'recipient_authorization_changed');
  assert.equal((await app.db.prepare('SELECT status FROM delivery_messages WHERE id = ?')
    .bind(normal.messageId).first()).status, 'delivered');
  assert.equal(await sinkCount(normal.messageId), 1);

  await app.db.prepare('INSERT OR IGNORE INTO memberships(user_id,group_id) VALUES (?,?)')
    .bind(revokedId, 'helpdesk').run();

  // Expiring the claimed lease during transport must not write a sink or an
  // attempt. A later cycle may reclaim the same message and deliver exactly once.
  const leased = await queueMessage(ticketId, revokedId);
  await processTestMessages(`mode=expire-lease&recipient=${revokedId}`);
  const expired = await app.db.prepare('SELECT * FROM delivery_messages WHERE id = ?')
    .bind(leased.messageId).first();
  assert.equal(expired.status, 'processing');
  assert.equal(expired.attempts, 0);
  assert.equal(await sinkCount(leased.messageId), 0);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM delivery_attempts WHERE message_id = ?')
    .bind(leased.messageId).first()).n, 0);

  await processTestMessages();
  const recovered = await app.db.prepare('SELECT * FROM delivery_messages WHERE id = ?')
    .bind(leased.messageId).first();
  assert.equal(recovered.status, 'delivered');
  assert.equal(recovered.attempts, 1);
  assert.equal(await sinkCount(leased.messageId), 1);
  assert.equal((await app.db.prepare(`SELECT count(*) AS n FROM delivery_attempts
    WHERE message_id = ? AND outcome = 'delivered'`).bind(leased.messageId).first()).n, 1);
  await processTestMessages();
  assert.equal(await sinkCount(leased.messageId), 1);

  // A failure after the sink insert must roll the whole confirmation batch back.
  const failing = await queueMessage(ticketId, 'agent');
  await app.db.prepare(`CREATE TRIGGER test_delivery_post_sink_failure
    BEFORE UPDATE OF status ON delivery_messages WHEN NEW.status = 'delivered'
    BEGIN SELECT RAISE(ABORT, 'injected post-sink failure'); END`).run();
  await processTestMessages();
  const failedRow = await app.db.prepare('SELECT * FROM delivery_messages WHERE id = ?')
    .bind(failing.messageId).first();
  assert.equal(failedRow.status, 'retry');
  assert.equal(failedRow.attempts, 1);
  assert.match(failedRow.last_error, /injected post-sink failure/);
  assert.equal(await sinkCount(failing.messageId), 0);
  assert.deepEqual((await app.db.prepare(`SELECT outcome FROM delivery_attempts
    WHERE message_id = ? ORDER BY id`).bind(failing.messageId).all()).results.map((row) => row.outcome),
  ['retry']);

  await app.db.prepare('DROP TRIGGER test_delivery_post_sink_failure').run();
  await json(await call('deliveries/' + failing.messageId + '/retry', admin, {}));
  await json(await call('deliveries/process', admin, { limit: 100 }));
  assert.equal((await app.db.prepare('SELECT status FROM delivery_messages WHERE id = ?')
    .bind(failing.messageId).first()).status, 'delivered');
  assert.equal(await sinkCount(failing.messageId), 1);
  assert.deepEqual((await app.db.prepare(`SELECT outcome FROM delivery_attempts
    WHERE message_id = ? ORDER BY id`).bind(failing.messageId).all()).results.map((row) => row.outcome),
  ['retry', 'requeued', 'delivered']);
});

test('requires adoption, then approval by another qualified person before simulated proposal execution', async () => {
  const created = await createTicket('VPN の確認手順');
  const ticketId = created.targetId;
  const requesterView = await json(await call('tickets/' + ticketId + '/support-proposals', requester));
  assert.equal(requesterView.proposals.length, 1);
  assert.equal(requesterView.proposals[0].can_adopt, false);

  const agentView = await json(await call('tickets/' + ticketId + '/support-proposals', agent));
  const proposal = agentView.proposals[0];
  assert.equal(proposal.state, 'proposed');
  assert.equal(proposal.can_adopt, true);
  assert.equal(proposal.can_approve, false);

  const adoptKey = crypto.randomUUID();
  const adoptBody = { version: proposal.version, reason: '案内を送る' };
  const adopted = await json(await call('support-proposals/' + proposal.id + '/adopt', agent, adoptBody, { key: adoptKey }));
  const adoptReplay = await json(await call('support-proposals/' + proposal.id + '/adopt', agent, adoptBody, { key: adoptKey }));
  assert.equal(adoptReplay.replay, true);
  assert.equal(adoptReplay.proposal.state, 'adopted');
  assert.equal(adopted.proposal.state, 'adopted');
  assert.equal(adopted.proposal.can_approve, false);
  assert.equal((await call('support-proposals/' + proposal.id + '/approve', agent, {
    version: adopted.proposal.version, decision: 'approve', reason: '',
  })).status, 403);
  assert.equal((await call('support-proposals/' + proposal.id + '/approve', requester, {
    version: adopted.proposal.version, decision: 'approve', reason: '',
  })).status, 403);
  assert.equal((await call('support-proposals/' + proposal.id + '/execute', agent, {
    version: adopted.proposal.version,
  })).status, 409);

  const adminView = await json(await call('tickets/' + ticketId + '/support-proposals', admin));
  assert.equal(adminView.proposals[0].can_approve, true);
  const approved = await json(await call('support-proposals/' + proposal.id + '/approve', admin, {
    version: adopted.proposal.version, decision: 'approve', reason: '実行してよい',
  }));
  assert.equal(approved.proposal.state, 'approved');
  assert.equal(approved.proposal.can_execute, true);

  const executed = await json(await call('support-proposals/' + proposal.id + '/execute', agent, {
    version: approved.proposal.version,
  }));
  assert.equal(executed.proposal.state, 'executed');
  assert.equal(executed.proposal.execution_result.external, false);
  assert.equal(executed.proposal.execution_result.mode, 'localhost-d1-simulation');
  const run = await app.db.prepare('SELECT * FROM support_proposal_runs WHERE proposal_id = ?')
    .bind(proposal.id).first();
  assert.ok(run);
  assert.match(run.checksum, /^[a-f0-9]{64}$/);
  assert.equal(executed.proposal.run.checksum, run.checksum);
  assert.equal(executed.proposal.run.event_id, run.event_id);
  const audit = await app.db.prepare(`SELECT target_id,detail FROM operations
    WHERE action = 'support.proposal.executed' AND target_id = ?`).bind(proposal.id).first();
  assert.equal(audit.target_id, proposal.id);
  const auditDetail = JSON.parse(audit.detail);
  assert.equal(auditDetail.ticketId, ticketId);
  assert.equal(auditDetail.external, 0);
  assert.equal(auditDetail.resultChecksum, run.checksum);

  const skippedTicket = await createTicket('見送り確認');
  const skippedView = await json(await call('tickets/' + skippedTicket.targetId + '/support-proposals', agent));
  const skippedProposal = skippedView.proposals[0];
  const skipped = await json(await call('support-proposals/' + skippedProposal.id + '/skip', agent, {
    version: skippedProposal.version, reason: '今回は案内しない',
  }));
  assert.equal(skipped.proposal.state, 'skipped');
  assert.equal((await call('support-proposals/' + skippedProposal.id + '/execute', agent, {
    version: skipped.proposal.version,
  })).status, 409);
});

test('deferred proposal actions re-authorize against the current server permission', async () => {
  const created = await createTicket('遅延提案の再認可');
  const ticketId = created.targetId;
  const agentView = await json(await call('tickets/' + ticketId + '/support-proposals', agent));
  const proposal = agentView.proposals[0];
  assert.equal(proposal.can_adopt, true);

  // The deferred UI may still hold this proposal and viewer after a role or
  // membership change. The action must be decided by the server's current
  // authorization, not by the client's stale can_adopt flag.
  await app.db.prepare("DELETE FROM memberships WHERE user_id = 'agent' AND group_id = 'helpdesk'").run();
  try {
    const stale = await call('support-proposals/' + proposal.id + '/adopt', agent, {
      version: proposal.version, reason: '古い画面から採用',
    });
    assert.equal(stale.status, 404);
    const staleBody = await stale.json();
    assert.equal(staleBody.code, 'NOT_FOUND');
    assert.equal((await call('tickets/' + ticketId + '/support-proposals', agent)).status, 404);
    const malformedHidden = await call('support-proposals/' + proposal.id + '/adopt', agent,
      { version: 'invalid' });
    const malformedMissing = await call('support-proposals/support:' + crypto.randomUUID() + '/adopt', agent,
      { version: 'invalid' });
    assert.equal(malformedHidden.status, 404);
    assert.equal(malformedMissing.status, 404);
    const [malformedHiddenBody, malformedMissingBody] = await Promise.all([
      malformedHidden.json(), malformedMissing.json(),
    ]);
    delete malformedHiddenBody.correlationId;
    delete malformedMissingBody.correlationId;
    delete staleBody.correlationId;
    assert.deepEqual(malformedHiddenBody, staleBody);
    assert.deepEqual(malformedHiddenBody, malformedMissingBody);
    assert.equal((await call('support-proposals/' + proposal.id + '/adopt', requester, {
      version: 'invalid',
    })).status, 400);
  } finally {
    await app.db.prepare("INSERT OR IGNORE INTO memberships(user_id,group_id) VALUES ('agent','helpdesk')")
      .run();
  }

  const restored = await json(await call('tickets/' + ticketId + '/support-proposals', agent));
  assert.equal(restored.proposals[0].state, 'proposed');
  assert.equal(restored.proposals[0].can_adopt, true);
});

test('executes only approved work once, retries simulated failure and links results to ticket and audit', async () => {
  const created = await createTicket('作業実行の確認');
  const ticketId = created.targetId;
  const payload = { kind: 'account_provision', summary: 'アカウント発行を模擬', payload: { failOnce: false } };
  const first = await json(await call('tickets/' + ticketId + '/work-jobs', agent, payload));
  assert.equal(first.job.state, 'pending_approval');
  assert.equal((await call('work-jobs/' + first.job.id + '/approve', agent, {
    version: first.job.version, decision: 'approve', reason: '',
  })).status, 403);

  const duplicate = await json(await call('tickets/' + ticketId + '/work-jobs', agent, payload));
  assert.equal(duplicate.targetId, first.job.id);
  assert.equal(duplicate.replay, true);

  const approveKey = crypto.randomUUID();
  const approveBody = { version: first.job.version, decision: 'approve', reason: '別担当として承認' };
  const approved = await json(await call('work-jobs/' + first.job.id + '/approve', admin, approveBody, { key: approveKey }));
  const approveReplay = await json(await call('work-jobs/' + first.job.id + '/approve', admin, approveBody, { key: approveKey }));
  assert.equal(approveReplay.replay, true);
  assert.equal(approveReplay.job.state, 'approved');
  assert.equal(approved.job.state, 'approved');
  assert.equal(approved.job.can_execute, true);

  const [one, two] = await Promise.all([
    call('deliveries/process', admin, { limit: 100 }),
    call('deliveries/process', admin, { limit: 100 }),
  ]);
  assert.equal(one.status, 200, await one.clone().text());
  assert.equal(two.status, 200, await two.clone().text());
  const result = await app.db.prepare('SELECT * FROM delivery_work_job_results WHERE job_id = ?')
    .bind(first.job.id).first();
  assert.ok(result);
  assert.match(result.checksum, /^[a-f0-9]{64}$/);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM delivery_work_job_results WHERE job_id = ?')
    .bind(first.job.id).first()).n, 1);
  const audit = await app.db.prepare(`SELECT target_id,detail FROM operations
    WHERE action = 'work.job.execute' AND target_id = ?`).bind(ticketId).first();
  assert.ok(audit);
  assert.equal(JSON.parse(audit.detail).jobId, first.job.id);
  assert.equal(JSON.parse(audit.detail).resultChecksum, result.checksum);
  const repeated = await json(await call('work-jobs/' + first.job.id + '/execute', agent, {}));
  assert.equal(repeated.replay, true);
  assert.equal(repeated.job.state, 'succeeded');

  const failing = await json(await call('tickets/' + ticketId + '/work-jobs', agent, {
    kind: 'local_notice', summary: '初回失敗の模擬', payload: { failOnce: true },
  }));
  const failingApproved = await json(await call('work-jobs/' + failing.job.id + '/approve', admin, {
    version: failing.job.version, decision: 'approve', reason: '再処理を確認',
  }));
  const failed = await json(await call('work-jobs/' + failing.job.id + '/execute', agent, { version: failingApproved.job.version }));
  assert.equal(failed.job.state, 'retry');
  assert.match(failed.job.last_error, /一時的な失敗/);
  assert.equal(failed.job.result, null);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM delivery_work_job_results WHERE job_id = ?')
    .bind(failing.job.id).first()).n, 0);
  const retried = await json(await call('work-jobs/' + failing.job.id + '/retry', agent, {
    version: failed.job.version,
  }));
  assert.equal(retried.job.state, 'approved');
  await json(await call('deliveries/process', admin, { limit: 100 }));
  const recovered = await json(await call('work-jobs/' + failing.job.id, agent));
  assert.equal(recovered.job.state, 'succeeded');
  assert.equal(recovered.job.result.result.external, false);
  const events = (await app.db.prepare('SELECT kind FROM delivery_work_job_events WHERE job_id = ? ORDER BY id')
    .bind(failing.job.id).all()).results.map((row) => row.kind);
  assert.ok(events.includes('failed'));
  assert.ok(events.includes('retried'));
  assert.ok(events.includes('succeeded'));
});

test('delivery UI module stays import-safe and exposes the integration renderers', async () => {
  const ui = await import('../public/delivery-ui.js');
  for (const name of ['renderNotificationPreferences', 'renderDeliveryQueue', 'renderTicketDelivery']) {
    assert.equal(typeof ui[name], 'function', name);
  }
  assert.equal(typeof ui.SurfDeliveryQueue, 'function');
  assert.equal(typeof ui.SurfTicketDelivery, 'function');
});

test('recovers an approved job after restart and keeps one execution result', async () => {
  const created = await createTicket('再起動後の作業');
  const ticketId = created.targetId;
  const createdJob = await json(await call('tickets/' + ticketId + '/work-jobs', agent, {
    kind: 'device_prepare', summary: '再起動後も実行する', payload: {},
  }));
  const approved = await json(await call('work-jobs/' + createdJob.job.id + '/approve', admin, {
    version: createdJob.job.version, decision: 'approve', reason: '再起動試験',
  }));
  assert.equal(approved.job.state, 'approved');

  await restart();
  const afterRestart = await json(await call('work-jobs/' + createdJob.job.id, agent));
  assert.equal(afterRestart.job.state, 'approved');
  await json(await call('deliveries/process', admin, { limit: 100 }));
  const recovered = await json(await call('work-jobs/' + createdJob.job.id, agent));
  assert.equal(recovered.job.state, 'succeeded');
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM delivery_work_job_results WHERE job_id = ?')
    .bind(createdJob.job.id).first()).n, 1);
  assert.equal((await app.db.prepare(`SELECT count(*) AS n FROM operations
    WHERE action = 'work.job.execute' AND target_id = ?`).bind(ticketId).first()).n, 1);
});
