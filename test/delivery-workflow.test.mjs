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
import { deliveryRoute } from '${root}src/delivery.ts';
import { workflowRuntimeRoute } from '${root}src/workflow-runtime.ts';
import { HttpError } from '${root}src/http.ts';
import { unauthenticated } from '${root}src/identity.ts';
const routedPath = (path) => path.startsWith('/api/v1/deliveries')
  || path === '/api/v1/approval-delegations' || path.startsWith('/api/v1/approval-delegations/')
  || path === '/api/v1/delegations' || path.startsWith('/api/v1/delegations/');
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
    if (!routedPath(url.pathname)) return base.fetch(request, env);
    const db = env.DB.withSession('first-primary');
    const correlation = crypto.randomUUID();
    try {
      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
        throw new HttpError(403, 'ORIGIN_DENIED', '同じオリジンから送信してください。');
      }
      const session = await digest(cookie(request));
      const actor = await actorFor(db, session);
      if (!actor) throw unauthenticated();
      const delivery = await deliveryRoute({ db, actor, request, correlation, session }, url);
      if (delivery) return delivery;
      const workflow = await workflowRuntimeRoute({ db, actor, request, correlation, session }, url);
      if (workflow) return workflow;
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
let origin;
let requester;
let manager;
let serviceOwner;
let agent;
let platformAgent;
let admin;

before(async () => {
  work = await mkdtemp(join(tmpdir(), 'surf-delivery-workflow-worker-'));
  await writeFile(join(work, 'wrapper.ts'), wrapperSource);
  const worker = join(work, 'worker.mjs');
  await build({
    entryPoints: [join(work, 'wrapper.ts')], bundle: true, platform: 'neutral',
    format: 'esm', target: 'es2023', outfile: worker, absWorkingDir: root, logLevel: 'silent',
  });
  dir = await mkdtemp(join(tmpdir(), 'surf-delivery-workflow-test-'));
  app = await start({
    persist: join(dir, 'db'),
    modules: [{ type: 'ESModule', path: worker }],
    modulesRoot: work,
  });
  origin = app.url.origin;
  [requester, manager, serviceOwner, agent, platformAgent, admin] = await Promise.all(
    ['requester', 'manager', 'service-owner', 'agent', 'platform-agent', 'admin'].map(login),
  );
  // Drain seed-derived outbox rows so each test observes only its own request.
  await json(await call('deliveries/process', admin, { limit: 100 }));
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
  if (work) await rm(work, { recursive: true, force: true });
});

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
  const method = options.method ?? (payload === undefined ? 'GET' : 'POST');
  if (method !== 'GET' && payload === undefined) {
    headers.origin = origin;
    headers['idempotency-key'] = options.key ?? crypto.randomUUID();
  }
  return fetch(origin + '/api/v1/' + path, {
    method,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

async function json(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status} ${response.url} ${JSON.stringify(value)}`);
  return value;
}

function first(sql, ...args) {
  return app.db.prepare(sql).bind(...args).first();
}

async function all(sql, ...args) {
  return (await app.db.prepare(sql).bind(...args).all()).results;
}

async function count(sql, ...args) {
  return (await first(sql, ...args)).n;
}

function fixedWorkflow(approverId) {
  return {
    schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
    steps: [{ key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: approverId }],
  };
}

function multiWorkflow(middle, final) {
  return {
    schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'multi',
    steps: [
      { key: 'manager', title: '上長', kind: 'manager' },
      { key: 'middle', title: '中間責任者', kind: 'fixed', approver_id: middle },
      { key: 'final', title: '最終責任者', kind: 'fixed', approver_id: final },
    ],
  };
}

function fields() {
  return [
    { key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 },
    { key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 600, approvalOnly: true },
  ];
}

async function publish(itemId, workflow, title = '通知連携の確認') {
  const draft = await json(await call('catalog-designer', admin, {
    itemId,
    title,
    summary: '通常Workerと配送キューの連携を確認します。',
    category: 'other',
    fulfillmentGroupId: 'helpdesk',
    fields: fields(),
    workflow,
  }));
  const published = await json(await call(`catalog-designer/${itemId}/publish`, admin, {
    draftVersion: draft.draft.version, expectedRevision: 0,
  }));
  assert.equal(published.revision, 1);
  return published;
}

async function submit(itemId, note = '通知対象', revision = 1) {
  const created = await json(await call('requests', requester, {
    itemId, revision, answers: { note, reason: '通知連携の試験' },
  }));
  return created.targetId;
}

async function requestDetail(id, cookie = requester) {
  return json(await call(`requests/${id}`, cookie));
}

async function decide(id, cookie, version, decision = 'approve', reason = '確認しました') {
  return json(await call(`requests/${id}/decision`, cookie, { version, decision, reason }));
}

async function processDeliveries() {
  return json(await call('deliveries/process', admin, { limit: 100 }));
}

async function requestMessages(id) {
  return all(`SELECT m.*,e.event_type,e.payload AS event_payload,e.created_at AS event_created_at
    FROM delivery_messages m JOIN delivery_events e ON e.id = m.event_id
    WHERE m.target_type = 'catalog_request' AND m.target_id = ?
    ORDER BY m.created_at,m.id`, id);
}

async function sinkFor(id) {
  return all(`SELECT s.*,m.recipient_user_id FROM delivery_sink s
    JOIN delivery_messages m ON m.id = s.message_id
    WHERE m.target_type = 'catalog_request' AND m.target_id = ?
    ORDER BY s.created_at,s.id`, id);
}

async function installSinkFailure() {
  await app.db.prepare("DROP TRIGGER IF EXISTS delivery_workflow_failure").run();
  await app.db.prepare(`CREATE TRIGGER delivery_workflow_failure BEFORE INSERT ON delivery_sink
    BEGIN SELECT RAISE(ABORT, 'injected delivery workflow failure'); END`).run();
}

async function removeSinkFailure() {
  await app.db.prepare('DROP TRIGGER IF EXISTS delivery_workflow_failure').run();
}

async function retryMessages(messages) {
  for (const message of messages) {
    await json(await call(`deliveries/${message.id}/retry`, admin, {}));
  }
}

test('same projected state advances notify each effective approver once', async () => {
  const itemId = 'delivery-workflow-multi';
  await publish(itemId, multiWorkflow('service-owner', 'platform-agent'), '多段通知の確認');
  const id = await submit(itemId, '多段通知');

  const initial = await requestDetail(id);
  assert.equal(initial.request.state, 'manager');
  assert.equal(initial.request.workflow_state, 'step-0');

  await processDeliveries();
  let messages = await requestMessages(id);
  assert.deepEqual([...new Set(messages.map((row) => row.recipient_user_id))], ['manager']);
  assert.deepEqual([...new Set(messages.map((row) => row.channel))].sort(), ['email', 'slack']);
  assert.ok(messages.every((row) => row.status === 'delivered'));

  await decide(id, manager, 1);
  const firstStage = await requestDetail(id);
  assert.equal(firstStage.request.state, 'owner');
  assert.equal(firstStage.request.workflow_state, 'step-1');
  await processDeliveries();
  messages = await requestMessages(id);
  const firstStageMessages = messages.filter((row) => row.recipient_user_id === 'service-owner');
  assert.equal(firstStageMessages.length, 2);
  assert.ok(firstStageMessages.every((row) => row.status === 'delivered'));
  assert.equal(messages.some((row) => row.recipient_user_id === 'platform-agent'), false);

  const legacyStateBefore = firstStage.request.state;
  await decide(id, serviceOwner, 2);
  const secondStage = await requestDetail(id);
  assert.equal(secondStage.request.state, legacyStateBefore);
  assert.equal(secondStage.request.state, 'owner');
  assert.equal(secondStage.request.workflow_state, 'step-2');
  assert.equal(await count(`SELECT count(*) AS n FROM delivery_events
    WHERE aggregate_id = ? AND event_type = 'catalog.approval_required'`, id), 2);

  await processDeliveries();
  messages = await requestMessages(id);
  const secondStageMessages = messages.filter((row) => row.recipient_user_id === 'platform-agent');
  assert.equal(secondStageMessages.length, 2);
  assert.ok(secondStageMessages.every((row) => row.status === 'delivered'));
  assert.equal(messages.filter((row) => row.recipient_user_id === 'service-owner').length, 2);

  await decide(id, platformAgent, 3, 'approve', '最終確認');
  const completed = await requestDetail(id);
  assert.equal(completed.request.state, 'approved');
  assert.ok(completed.request.ticket?.id);
  await processDeliveries();
  messages = await requestMessages(id);

  const delivered = await sinkFor(id);
  assert.equal(messages.length, 8);
  assert.equal(delivered.length, 8);
  assert.equal(messages.filter((row) => row.recipient_user_id === 'manager').length, 2);
  assert.equal(messages.filter((row) => row.recipient_user_id === 'service-owner').length, 2);
  assert.equal(messages.filter((row) => row.recipient_user_id === 'platform-agent').length, 2);
  assert.equal(messages.filter((row) => row.recipient_user_id === 'requester').length, 2);
  assert.ok(messages.every((row) => row.status === 'delivered'));
  assert.equal(new Set(messages.map((row) => row.dedupe_key)).size, 8);
  assert.equal(new Set(delivered.map((row) => row.message_id)).size, 8);

  const again = await processDeliveries();
  assert.equal(again.notifications.delivered, 0);
  assert.equal((await requestMessages(id)).length, 8);
  assert.equal((await sinkFor(id)).length, 8);
});

test('handover reaches the successor and does not leak or duplicate queued requests', async () => {
  const created = await json(await call('users', admin, {
    name: '配送 引継', email: `delivery-handover-${Date.now()}@example.test`,
    role: 'agent', group_ids: ['helpdesk'], active: true,
  }));
  const oldApprover = created.targetId;
  const itemId = 'delivery-workflow-handover';
  await publish(itemId, {
    schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'multi',
    steps: [
      { key: 'owner', title: '引継ぎ対象', kind: 'fixed', approver_id: oldApprover },
      { key: 'final', title: '最終責任者', kind: 'fixed', approver_id: 'service-owner' },
    ],
  }, '引継ぎ通知の確認');

  const queuedId = await submit(itemId, '引継ぎ待ち');
  await installSinkFailure();
  const failedCycle = await processDeliveries();
  assert.ok(failedCycle.notifications.retried >= 2);
  const queuedOld = (await requestMessages(queuedId))
    .filter((row) => row.recipient_user_id === oldApprover && row.status === 'retry');
  assert.equal(queuedOld.length, 2);

  const handoverId = await submit(itemId, '引継ぎ後の通知');

  const before = await json(await call(`users/${oldApprover}`, admin));
  await json(await call(`users/${oldApprover}`, admin, {
    version: before.user.version, active: false, successor_id: 'platform-agent',
  }, { method: 'PATCH' }));
  const handovers = await all(`SELECT request_id,step_index,old_user_id,successor_id
    FROM catalog_approver_handovers WHERE request_id IN (?,?) ORDER BY request_id`, queuedId, handoverId);
  assert.equal(handovers.length, 2);
  assert.ok(handovers.every((row) => row.step_index === 0
    && row.old_user_id === oldApprover && row.successor_id === 'platform-agent'));

  await removeSinkFailure();
  await retryMessages(queuedOld);
  const cycle = await processDeliveries();
  assert.ok(cycle.notifications.suppressed >= 2);

  const queuedMessages = await requestMessages(queuedId);
  const suppressed = queuedMessages.filter((row) => row.recipient_user_id === oldApprover);
  assert.equal(suppressed.length, 2);
  assert.ok(suppressed.every((row) => row.status === 'failed' && /承認権限/.test(row.last_error)));
  const suppressedHistory = await all(`SELECT a.outcome,a.detail FROM delivery_attempts a
    JOIN delivery_messages m ON m.id = a.message_id
    WHERE m.target_id = ? AND m.recipient_user_id = ? ORDER BY a.id`, queuedId, oldApprover);
  assert.ok(suppressedHistory.some((row) => row.outcome === 'failed'
    && JSON.parse(row.detail).suppressed === true));

  const queuedDelivered = (await sinkFor(queuedId))
    .filter((row) => row.recipient_user_id === 'platform-agent');
  assert.equal(queuedDelivered.length, 2);
  assert.equal((await sinkFor(queuedId)).some((row) => row.recipient_user_id === oldApprover), false);

  const handoverMessages = await requestMessages(handoverId);
  assert.deepEqual([...new Set(handoverMessages.map((row) => row.recipient_user_id))], ['platform-agent']);
  assert.equal(handoverMessages.length, 2);
  assert.ok(handoverMessages.every((row) => row.status === 'delivered'));
  assert.equal((await requestMessages(handoverId)).some((row) => row.recipient_user_id === oldApprover), false);
  assert.equal((await sinkFor(handoverId)).length, 2);
  assert.equal(await count(`SELECT count(*) AS n FROM delivery_events
    WHERE aggregate_id IN (?,?) AND event_type = 'catalog.approval_required'`, queuedId, handoverId), 2);

  const handed = await requestDetail(queuedId, platformAgent);
  assert.equal(handed.request.route.effective_approver_id, 'platform-agent');
  await decide(queuedId, platformAgent, handed.request.version);
  await processDeliveries();
  const afterHandover = await requestMessages(queuedId);
  assert.equal(afterHandover.filter((row) => row.recipient_user_id === 'service-owner'
    && row.status === 'delivered').length, 2);
  assert.equal(afterHandover.filter((row) => row.recipient_user_id === oldApprover).length, 2);

  await processDeliveries();
  assert.equal((await sinkFor(queuedId)).filter((row) => row.recipient_user_id === 'platform-agent').length, 2);
  assert.equal((await requestMessages(handoverId)).length, 2);
});

test('an active delegate is rechecked and a cancelled delegation cannot receive a retry', async () => {
  const itemId = 'delivery-workflow-delegation';
  await publish(itemId, fixedWorkflow('service-owner'), '代理通知の確認');
  const now = Date.now();
  const delegation = await json(await call('approval-delegations', serviceOwner, {
    delegateId: 'agent',
    startsAt: new Date(now - 60 * 60 * 1000).toISOString(),
    endsAt: new Date(now + 60 * 60 * 1000).toISOString(),
    reason: '配送試験の代理',
  }));
  assert.equal(delegation.delegation.effective_state, 'active');

  const id = await submit(itemId, '代理通知');
  await installSinkFailure();
  await processDeliveries();
  const retrying = await requestMessages(id);
  assert.deepEqual([...new Set(retrying.map((row) => row.recipient_user_id))].sort(),
    ['agent', 'service-owner']);
  assert.ok(retrying.every((row) => row.status === 'retry' && row.attempts === 1));
  const delegateMessages = retrying.filter((row) => row.recipient_user_id === 'agent');
  assert.equal(delegateMessages.length, 2);

  await json(await call(`approval-delegations/${delegation.delegation.id}/cancel`, serviceOwner, {
    version: delegation.delegation.version, reason: '帰任',
  }));
  await removeSinkFailure();
  await retryMessages(retrying);
  const cycle = await processDeliveries();
  assert.ok(cycle.notifications.suppressed >= 2);

  const messages = await requestMessages(id);
  const delegateFinal = messages.filter((row) => row.recipient_user_id === 'agent');
  assert.equal(delegateFinal.length, 2);
  assert.ok(delegateFinal.every((row) => row.status === 'failed' && /承認権限/.test(row.last_error)));
  const delivered = await sinkFor(id);
  assert.equal(delivered.some((row) => row.recipient_user_id === 'agent'), false);
  assert.equal(delivered.filter((row) => row.recipient_user_id === 'service-owner').length, 2);
  assert.equal(messages.filter((row) => row.recipient_user_id === 'service-owner'
    && row.status === 'delivered').length, 2);

  const visibleToDelegate = await json(await call(`deliveries?targetId=${encodeURIComponent(id)}`, agent));
  assert.equal(visibleToDelegate.messages.some((row) => row.recipient_user_id === 'agent'), false);
  const visibleToOwner = await json(await call(`deliveries?targetId=${encodeURIComponent(id)}`, serviceOwner));
  assert.equal(visibleToOwner.messages.filter((row) => row.recipient_user_id === 'service-owner').length, 2);

  await processDeliveries();
  assert.equal((await sinkFor(id)).length, 2);
  assert.equal((await requestMessages(id)).length, 4);
});
