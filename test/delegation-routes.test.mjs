import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const item = 'delegation-routes';
let app;
let dir;
let origin;
let admin;
let requester;
let owner;
let agent;
let platformAgent;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-delegation-routes-'));
  const outfile = join(dir, 'worker.mjs');
  await build({
    entryPoints: [join(root, 'src/index.ts')],
    outfile,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2023',
    absWorkingDir: root,
    logLevel: 'silent',
  });
  app = await start({ persist: dir, modules: [{ type: 'ESModule', path: outfile }], modulesRoot: dir });
  origin = app.url.origin;
  [admin, requester, owner, agent, platformAgent] = await Promise.all(
    ['admin', 'requester', 'service-owner', 'agent', 'platform-agent'].map(login),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function call(path, cookie, payload, { method, key, originHeader = origin } = {}) {
  const headers = {};
  const verb = method ?? (payload === undefined ? 'GET' : 'POST');
  if (cookie) headers.cookie = cookie;
  if (verb !== 'GET') {
    if (originHeader !== null) headers.origin = originHeader;
    headers['idempotency-key'] = key ?? crypto.randomUUID();
    if (payload !== undefined) headers['content-type'] = 'application/json';
  }
  return fetch(origin + '/api/v1/' + path, {
    method: verb,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

async function login(persona) {
  const response = await call('local/login', null, { persona });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

async function json(response) {
  const body = await response.json();
  assert.ok(response.ok, `${response.status} ${JSON.stringify(body)}`);
  return body;
}

function first(sql, ...args) {
  return app.db.prepare(sql).bind(...args).first();
}

function draftPayload() {
  return {
    itemId: item,
    title: '承認委任の通常経路',
    summary: '承認委任の通常HTTP入口を確認します。',
    category: 'device',
    fulfillmentGroupId: 'helpdesk',
    fields: [
      { key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 },
      { key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 600 },
    ],
    workflow: {
      schema: 'surf.catalog.workflow',
      schemaVersion: 1,
      template: 'single',
      steps: [{ key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: 'service-owner' }],
    },
  };
}

function delegationPayload() {
  const now = Date.now();
  return {
    delegateId: 'agent',
    startsAt: new Date(now - 60 * 60 * 1000).toISOString(),
    endsAt: new Date(now + 60 * 60 * 1000).toISOString(),
    reason: '出張中の代理',
  };
}

async function submit(note) {
  const response = await call('requests', requester, {
    itemId: item,
    revision: 1,
    answers: { note, reason: '承認委任の通常経路' },
  });
  assert.equal(response.status, 201, await response.clone().text());
  return (await response.json()).targetId;
}

test('routes approval delegations through the protected normal worker', async () => {
  // Publish a single-step workflow through the already connected designer route.
  const create = await call('catalog-designer', admin, draftPayload());
  assert.equal(create.status, 201, await create.clone().text());
  const publish = await call(`catalog-designer/${item}/publish`, admin, {
    draftVersion: 1,
    expectedRevision: 0,
  });
  assert.equal(publish.status, 200, await publish.clone().text());
  assert.equal((await publish.json()).revision, 1);

  // The normal worker requires a loopback host and a session before the
  // delegation router is reached.
  assert.equal((await app.mf.dispatchFetch('http://external.test/api/v1/approval-delegations')).status, 421);
  for (const response of [
    await call('approval-delegations', null),
    await call('approval-delegations', null, delegationPayload()),
  ]) {
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'AUTH_REQUIRED');
  }

  // Same-origin and role checks stay in front of the delegation handler.
  const csrf = await call('approval-delegations', owner, delegationPayload(), {
    originHeader: 'http://external.test',
  });
  assert.equal(csrf.status, 403);
  assert.equal((await csrf.json()).code, 'ORIGIN_DENIED');
  const requesterCreate = await call('approval-delegations', requester, delegationPayload());
  assert.equal(requesterCreate.status, 403);
  assert.equal((await requesterCreate.json()).code, 'FORBIDDEN');

  const missingKey = await fetch(origin + '/api/v1/approval-delegations', {
    method: 'POST',
    headers: { cookie: owner, origin, 'content-type': 'application/json' },
    body: JSON.stringify(delegationPayload()),
  });
  assert.equal(missingKey.status, 400);
  assert.equal((await missingKey.json()).code, 'OPERATION_ID_REQUIRED');

  const createdResponse = await call('approval-delegations', owner, delegationPayload());
  assert.equal(createdResponse.status, 201, await createdResponse.clone().text());
  const created = await createdResponse.json();
  const delegationId = created.targetId;
  assert.equal(created.replay, false);
  assert.equal(created.delegation.delegator_id, 'service-owner');
  assert.equal(created.delegation.delegate_id, 'agent');
  assert.equal(created.delegation.effective_state, 'active');
  assert.equal(created.delegation.reason, '出張中の代理');
  assert.equal(created.delegation.can_cancel, true);

  const row = await first(`SELECT delegator_id,delegate_id,state,version,reason
    FROM catalog_approval_delegations WHERE id = ?`, delegationId);
  assert.equal(row.delegator_id, 'service-owner');
  assert.equal(row.delegate_id, 'agent');
  assert.equal(row.state, 'active');
  assert.equal(row.version, 1);
  assert.equal(row.reason, '出張中の代理');
  assert.equal((await first(`SELECT count(*) AS n FROM operations
    WHERE target_id = ? AND action = 'catalog.delegation.create'`, delegationId)).n, 1);

  const ownerList = await json(await call('approval-delegations', owner));
  const ownerEntry = ownerList.delegations.find((entry) => entry.id === delegationId);
  assert.ok(ownerEntry);
  assert.equal(ownerEntry.can_cancel, true);
  assert.equal(ownerEntry.as_delegate, false);
  const agentList = await json(await call('approval-delegations', agent));
  const agentEntry = agentList.delegations.find((entry) => entry.id === delegationId);
  assert.ok(agentEntry);
  assert.equal(agentEntry.can_cancel, false);
  assert.equal(agentEntry.as_delegate, true);
  const options = await json(await call('approval-delegations/options', owner));
  assert.ok(options.candidates.some((entry) => entry.id === 'agent'));

  // A qualified but unrelated user cannot read another user's delegations or cancel them.
  const foreignList = await call('approval-delegations?userId=service-owner', platformAgent);
  assert.equal(foreignList.status, 403);
  const foreignCancel = await call(`approval-delegations/${delegationId}/cancel`, platformAgent, {
    version: 1,
    reason: '対象外',
  });
  assert.equal(foreignCancel.status, 403);
  assert.equal((await foreignCancel.json()).code, 'FORBIDDEN');

  // The in-period delegate may decide, and the receipt keeps the delegator.
  const delegatedRequest = await submit('代理判断');
  const delegatedDecision = await call(`requests/${delegatedRequest}/decision`, agent, {
    version: 1,
    decision: 'approve',
    reason: '代理で確認しました',
  });
  assert.equal(delegatedDecision.status, 200, await delegatedDecision.clone().text());
  const delegatedStep = await first(`SELECT actor_id,approver_id,delegated_from,authority,decision,reason
    FROM catalog_request_steps WHERE request_id = ?`, delegatedRequest);
  assert.equal(delegatedStep.actor_id, 'agent');
  assert.equal(delegatedStep.approver_id, 'service-owner');
  assert.equal(delegatedStep.delegated_from, 'service-owner');
  assert.equal(delegatedStep.authority, 'delegate');
  assert.equal(delegatedStep.decision, 'approve');
  assert.equal(delegatedStep.reason, '代理で確認しました');
  const delegatedRow = await first(`SELECT state,workflow_state,ticket_id
    FROM catalog_requests WHERE id = ?`, delegatedRequest);
  assert.equal(delegatedRow.state, 'approved');
  assert.equal(delegatedRow.workflow_state, 'approved');
  assert.ok(delegatedRow.ticket_id);
  assert.equal((await first('SELECT count(*) AS n FROM tickets WHERE id = ?', delegatedRow.ticket_id)).n, 1);
  const delegatedAudit = JSON.parse((await first(`SELECT detail FROM operations
    WHERE target_id = ? AND action = 'catalog.decision'`, delegatedRequest)).detail);
  assert.equal(delegatedAudit.authority, 'delegate');
  assert.equal(delegatedAudit.delegatedFrom, 'service-owner');
  assert.equal(delegatedAudit.actorId, 'agent');
  // The reason stays in the approval step above; the audit only says that one was given.
  assert.equal(delegatedAudit.reasonRecorded, true);
  assert.ok(!JSON.stringify(delegatedAudit).includes('代理で確認しました'));

  // The named approver may still decide directly while the delegation is active.
  const directRequest = await submit('本人承認');
  const directDecision = await call(`requests/${directRequest}/decision`, owner, {
    version: 1,
    decision: 'approve',
    reason: '本人で確認',
  });
  assert.equal(directDecision.status, 200, await directDecision.clone().text());
  const directStep = await first(`SELECT actor_id,approver_id,delegated_from,authority,decision
    FROM catalog_request_steps WHERE request_id = ?`, directRequest);
  assert.equal(directStep.actor_id, 'service-owner');
  assert.equal(directStep.approver_id, 'service-owner');
  assert.equal(directStep.delegated_from, null);
  assert.equal(directStep.authority, 'direct');
  assert.equal(directStep.decision, 'approve');

  // Self-approval is a 403 on a request the requester can see. An unrelated
  // qualified user cannot see the request at all, so the normal visibility
  // check returns 404 instead of exposing that the request exists.
  const selfRequest = await submit('自己承認');
  const selfDecision = await call(`requests/${selfRequest}/decision`, requester, {
    version: 1,
    decision: 'approve',
    reason: '自己承認',
  });
  assert.equal(selfDecision.status, 403);
  assert.equal((await selfDecision.json()).code, 'FORBIDDEN');
  const selfRow = await first(`SELECT state,workflow_state,version,ticket_id
    FROM catalog_requests WHERE id = ?`, selfRequest);
  assert.equal(selfRow.state, 'owner');
  assert.equal(selfRow.workflow_state, 'step-0');
  assert.equal(selfRow.version, 1);
  assert.equal(selfRow.ticket_id, null);
  assert.equal((await first(`SELECT count(*) AS n FROM catalog_request_steps
    WHERE request_id = ?`, selfRequest)).n, 0);

  const outsiderRequest = await submit('対象外');
  const outsiderDecision = await call(`requests/${outsiderRequest}/decision`, platformAgent, {
    version: 1,
    decision: 'approve',
    reason: '対象外',
  });
  assert.equal(outsiderDecision.status, 404);
  assert.equal((await outsiderDecision.json()).code, 'NOT_FOUND');
  const outsiderRow = await first(`SELECT state,workflow_state,version,ticket_id
    FROM catalog_requests WHERE id = ?`, outsiderRequest);
  assert.equal(outsiderRow.state, 'owner');
  assert.equal(outsiderRow.workflow_state, 'step-0');
  assert.equal(outsiderRow.version, 1);
  assert.equal(outsiderRow.ticket_id, null);
  assert.equal((await first(`SELECT count(*) AS n FROM catalog_request_steps
    WHERE request_id = ?`, outsiderRequest)).n, 0);

  // Cancellation closes the delegation; the delegate loses access and the owner keeps direct authority.
  const cancelledResponse = await call(`approval-delegations/${delegationId}/cancel`, owner, {
    version: created.delegation.version,
    reason: '帰任',
  });
  assert.equal(cancelledResponse.status, 200, await cancelledResponse.clone().text());
  const cancelled = await cancelledResponse.json();
  assert.equal(cancelled.delegation.effective_state, 'cancelled');
  assert.equal(cancelled.delegation.cancel_reason, '帰任');
  assert.equal(cancelled.delegation.version, 2);
  const repeatCancel = await call(`approval-delegations/${delegationId}/cancel`, owner, {
    version: cancelled.delegation.version,
    reason: '再取消',
  });
  assert.equal(repeatCancel.status, 409);
  assert.equal((await repeatCancel.json()).code, 'CONFLICT');

  const afterCancelRequest = await submit('取消後');
  const beforeCancelDecision = await first(`SELECT state,workflow_state,version,ticket_id
    FROM catalog_requests WHERE id = ?`, afterCancelRequest);
  assert.equal(beforeCancelDecision.state, 'owner');
  assert.equal(beforeCancelDecision.workflow_state, 'step-0');
  assert.equal(beforeCancelDecision.version, 1);
  assert.equal(beforeCancelDecision.ticket_id, null);

  const delegateAfterCancel = await call(`requests/${afterCancelRequest}/decision`, agent, {
    version: 1,
    decision: 'approve',
    reason: '取消後',
  });
  assert.equal(delegateAfterCancel.status, 404);
  assert.equal((await delegateAfterCancel.json()).code, 'NOT_FOUND');
  const afterCancelAttempt = await first(`SELECT state,workflow_state,version,ticket_id
    FROM catalog_requests WHERE id = ?`, afterCancelRequest);
  assert.equal(afterCancelAttempt.state, beforeCancelDecision.state);
  assert.equal(afterCancelAttempt.workflow_state, beforeCancelDecision.workflow_state);
  assert.equal(afterCancelAttempt.version, beforeCancelDecision.version);
  assert.equal(afterCancelAttempt.ticket_id, beforeCancelDecision.ticket_id);
  assert.equal((await first(`SELECT count(*) AS n FROM catalog_request_steps
    WHERE request_id = ?`, afterCancelRequest)).n, 0);

  const ownerDecisionBody = { version: 1, decision: 'approve', reason: '取消後の本人' };
  const ownerDecisionKey = crypto.randomUUID();
  const ownerAfterCancel = await call(`requests/${afterCancelRequest}/decision`, owner,
    ownerDecisionBody, { key: ownerDecisionKey });
  assert.equal(ownerAfterCancel.status, 200, await ownerAfterCancel.clone().text());
  assert.equal((await ownerAfterCancel.json()).replay, false);
  const completedRow = await first(`SELECT state,workflow_state,version,ticket_id
    FROM catalog_requests WHERE id = ?`, afterCancelRequest);
  assert.equal(completedRow.state, 'approved');
  assert.equal(completedRow.workflow_state, 'approved');
  assert.equal(completedRow.version, 2);
  assert.ok(completedRow.ticket_id);
  assert.equal((await first(`SELECT count(*) AS n FROM catalog_request_steps
    WHERE request_id = ?`, afterCancelRequest)).n, 1);
  assert.equal((await first('SELECT count(*) AS n FROM tickets WHERE id = ?',
    completedRow.ticket_id)).n, 1);

  // Replaying the same decision after cancellation still returns the original
  // receipt and does not create another step or work ticket.
  const ownerReplay = await call(`requests/${afterCancelRequest}/decision`, owner,
    ownerDecisionBody, { key: ownerDecisionKey });
  assert.equal(ownerReplay.status, 200, await ownerReplay.clone().text());
  assert.equal((await ownerReplay.json()).replay, true);
  assert.equal((await first(`SELECT count(*) AS n FROM catalog_request_steps
    WHERE request_id = ?`, afterCancelRequest)).n, 1);
  assert.equal((await first('SELECT count(*) AS n FROM tickets WHERE id = ?',
    completedRow.ticket_id)).n, 1);

  // Only the exact approval-delegations collection and its known subpaths are mounted.
  for (const [method, path, payload] of [
    ['GET', 'delegations'],
    ['GET', 'delegations/options'],
    ['GET', 'approval-delegations/'],
    ['GET', 'approval-delegations/options/extra'],
    ['GET', `approval-delegations/${crypto.randomUUID()}`],
    ['GET', `approval-delegations/${delegationId}/cancel`],
    ['POST', 'approval-delegations/not-a-uuid/cancel', {}],
    ['DELETE', 'approval-delegations'],
  ]) {
    const response = await call(path, owner, payload, { method });
    assert.equal(response.status, 404, `${method} /api/v1/${path}`);
    assert.equal((await response.json()).code, 'NOT_FOUND', `${method} /api/v1/${path}`);
  }
});
