import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';
import { chatButton, postChatEvent } from '../local/chat-signature.mjs';
import { requestPanel } from '../public/views/catalog.js';
import enTickets from '../public/locales/en-tickets.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const secret = randomUUID();
let app;
let dir;
let origin;
const cookies = {};
let itemCounter = 0;
let approvalIndependent;
let notPriorDecision;
let notRequestParty;
let fanoutDeliveryEvents;
let processDeliveryMessages;

const requester = 'requester';
const staff = ['service-owner', 'manager', 'agent', 'platform-agent'];
const SELF_MESSAGE = '申請者または代理で提出した人が関わる承認はできません。承認者の変更を管理者に依頼してください。';
const PRIOR_MESSAGE = 'この申請のほかの段階の判断に関わった人は、代理の場合も承認できません。承認者の変更を管理者に依頼してください。';
const CHANGE_MESSAGE = 'いまの承認者は、この申請の別の段階の判断か申請に関わっているため、承認できません。管理者が承認者を変更するか、申請者が取り消して申請し直すと進みます。';

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-approval-independence-'));
  await build({
    entryPoints: [join(root, 'src/index.ts')], bundle: true, platform: 'browser', format: 'esm',
    target: 'es2023', outfile: join(dir, 'worker.mjs'), absWorkingDir: root, logLevel: 'silent',
  });
  const exportEntry = join(dir, 'test-exports.ts');
  await writeFile(exportEntry, `export {
      approvalIndependent, notPriorDecision, notRequestParty,
    } from ${JSON.stringify(join(root, 'src/request-access.ts'))};
    export { fanoutDeliveryEvents, processDeliveryMessages } from ${JSON.stringify(join(root, 'src/delivery.ts'))};`);
  await build({
    entryPoints: [exportEntry], bundle: true, platform: 'neutral', format: 'esm',
    target: 'es2023', outfile: join(dir, 'test-exports.mjs'), absWorkingDir: root, logLevel: 'silent',
  });
  const exported = await import(pathToFileURL(join(dir, 'test-exports.mjs')).href);
  ({ approvalIndependent, notPriorDecision, notRequestParty } = exported);
  ({ fanoutDeliveryEvents, processDeliveryMessages } = exported);
  app = await start({
    persist: join(dir, 'db'),
    modules: [{ type: 'ESModule', path: join(dir, 'worker.mjs') }],
    modulesRoot: dir,
    chatSigningSecret: secret,
  });
  origin = app.url.origin;
  for (const persona of [requester, ...staff, 'admin']) cookies[persona] = await login(persona);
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
  assert.ok(response.ok, `${response.status} ${response.url} ${JSON.stringify(body)}`);
  return body;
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

function itemName() {
  let value = ++itemCounter;
  let suffix = '';
  while (value > 0) {
    suffix = String.fromCharCode(97 + ((value - 1) % 26)) + suffix;
    value = Math.floor((value - 1) / 26);
  }
  return `ind-${suffix}`;
}

const published = new Set();

async function publishFixed(itemId, approvers) {
  if (published.has(itemId)) return;
  const draft = await json(await call('catalog-designer', cookies.admin, {
    itemId,
    title: '承認独立性の確認',
    summary: '承認段階の独立した判断を確認します。',
    category: 'other',
    fulfillmentGroupId: 'helpdesk',
    fields: [
      { key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 },
      { key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 600, approvalOnly: true },
    ],
    workflow: {
      schema: 'surf.catalog.workflow', schemaVersion: 1,
      template: approvers.length === 1 ? 'single' : 'multi',
      steps: approvers.map((id, index) => ({
        key: `step-${String.fromCharCode(97 + index)}`, title: `段階${index + 1}`,
        kind: 'fixed', approver_id: id,
      })),
    },
  }));
  await json(await call(`catalog-designer/${itemId}/publish`, cookies.admin, {
    draftVersion: draft.draft.version, expectedRevision: 0,
  }));
  published.add(itemId);
}

async function createRequest(approvers, cookie = cookies[requester]) {
  const itemId = itemName();
  await publishFixed(itemId, approvers);
  const response = await call('requests', cookie, {
    itemId, revision: 1, answers: { note: '独立性の確認', reason: '承認独立性の試験' },
  });
  const body = await response.json();
  assert.ok(response.ok, `${response.status} ${JSON.stringify(body)}`);
  return body.targetId;
}

async function readRequest(id, cookie) {
  return (await json(await call(`requests/${id}`, cookie))).request;
}

async function decide(id, cookie, version, decision = 'approve', reason = '確認') {
  return json(await call(`requests/${id}/decision`, cookie, { version, decision, reason }));
}

async function snapshot(id) {
  return {
    request: await first('SELECT * FROM catalog_requests WHERE id = ?', id),
    steps: await all(`SELECT * FROM catalog_request_steps WHERE request_id = ?
      ORDER BY content_version, step_index`, id),
    tickets: await all('SELECT * FROM tickets ORDER BY id'),
    operations: await count('SELECT count(*) AS n FROM operations WHERE target_id = ?', id),
  };
}

async function delegate(delegatorId, delegateId) {
  const now = Date.now();
  const created = await json(await call('approval-delegations', cookies[delegatorId], {
    delegateId,
    startsAt: new Date(now - 60 * 60 * 1000).toISOString(),
    endsAt: new Date(now + 60 * 60 * 1000).toISOString(),
    reason: '独立性の確認',
  }));
  return created;
}

async function cancelDelegation(delegatorId, created) {
  await call(`approval-delegations/${created.targetId}/cancel`, cookies[delegatorId], {
    version: created.delegation.version, reason: '試験終了',
  });
}

async function withDelegation(delegatorId, delegateId, run) {
  const created = await delegate(delegatorId, delegateId);
  try {
    return await run(created);
  } finally {
    await cancelDelegation(delegatorId, created);
  }
}

async function handover(id, stepIndex, oldUser, successor) {
  await app.db.prepare(`INSERT INTO catalog_approver_handovers
    (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
    VALUES (?,1,?,?,?,?)`).bind(id, stepIndex, oldUser, successor, new Date().toISOString()).run();
}

async function addSubmitOperation(id, actorId) {
  await app.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    crypto.randomUUID(), actorId, crypto.randomUUID(), 'catalog.submit', id,
    'a'.repeat(64), crypto.randomUUID(), new Date().toISOString(), '{}',
  ).run();
}

function targets(row) {
  if (!row?.request_targets) return [];
  return JSON.parse(row.request_targets);
}

async function expectDenied(id, actorId, version, decision, code, {
  forDecisions = [decision], detail = true,
} = {}) {
  const cookie = cookies[actorId];
  for (const nextDecision of forDecisions) {
    const before = await snapshot(id);
    const reason = nextDecision === 'approve' ? '' : '独立性の確認理由';
    const response = await call(`requests/${id}/decision`, cookie, {
      version, decision: nextDecision, reason,
    });
    const body = await response.json();
    assert.equal(response.status, 403, `${actorId} ${nextDecision}: ${JSON.stringify(body)}`);
    assert.equal(body.code, code, `${actorId} ${nextDecision}: ${JSON.stringify(body)}`);
    assert.equal(body.message, code === 'SELF_APPROVAL' ? SELF_MESSAGE : PRIOR_MESSAGE);
    assert.deepEqual(await snapshot(id), before, `${actorId} ${nextDecision} changed the request`);
  }
  const approvals = await json(await call('requests?mode=approval', cookie));
  assert.equal(approvals.requests.some((entry) => entry.id === id), false,
    `${actorId} sees the denied request in the approval list`);
  const inbox = await json(await call('inbox', cookie));
  assert.equal(inbox.items.some((entry) => entry.targetId === id && entry.work === 'approval'), false,
    `${actorId} sees the denied request in the inbox`);
  if (detail) {
    const response = await call(`requests/${id}`, cookie);
    const body = await response.json();
    assert.equal(response.status, 200, `${actorId} detail: ${response.status} ${JSON.stringify(body)}`);
    assert.equal(body.request.can_decide, false, `${actorId} can_decide`);
  }
}

test('two- and three-stage routes reject prior actors and delegators in both approval roles', async () => {
  for (const length of [2, 3]) {
    // 1. A prior direct decider tries to act as the next approver's delegate.
    {
      const [x, y] = ['service-owner', 'manager'];
      const approvers = length === 2 ? [x, y] : [x, y, 'agent'];
      const id = await createRequest(approvers);
      await decide(id, cookies[x], 1, 'approve', '前段の判断');
      const current = await readRequest(id, cookies[requester]);
      assert.equal(current.step_index, 1);
      await withDelegation(y, x, async () => {
        await expectDenied(id, x, current.version, 'approve', 'APPROVER_NOT_INDEPENDENT', {
          forDecisions: length === 2 ? ['approve', 'reject', 'return'] : ['approve'],
        });
      });
    }

    // 2. The next stage's approver itself is the prior direct decider.
    {
      const [x, y] = ['service-owner', 'manager'];
      const approvers = length === 2 ? [x, y] : [x, y, 'agent'];
      const id = await createRequest(approvers);
      await decide(id, cookies[x], 1, 'approve', '前段の判断');
      await handover(id, 1, y, x);
      const current = await readRequest(id, cookies[x]);
      assert.equal(current.step_index, 1);
      await withDelegation(x, 'platform-agent', async () => {
        await expectDenied(id, 'platform-agent', current.version, 'approve', 'APPROVER_NOT_INDEPENDENT');
      });
      const stuck = await readRequest(id, cookies[x]);
      assert.equal(stuck.approver_change_needed, true);
    }

    // 3a. A prior delegate's delegator tries to decide the next stage in person.
    {
      const [a, b, c] = ['service-owner', 'agent', 'manager'];
      const approvers = length === 2 ? [a, c] : [a, c, 'platform-agent'];
      const id = await createRequest(approvers);
      await withDelegation(a, b, async () => {
        await decide(id, cookies[b], 1, 'approve', '代理で前段');
      });
      await handover(id, 1, c, a);
      const current = await readRequest(id, cookies[requester]);
      await expectDenied(id, a, current.version, 'approve', 'APPROVER_NOT_INDEPENDENT');
    }

    // 3b. The prior delegate's delegator tries to decide the next stage as a delegate.
    {
      const [a, b, c] = ['service-owner', 'agent', 'manager'];
      const approvers = length === 2 ? [a, c] : [a, c, 'platform-agent'];
      const id = await createRequest(approvers);
      await withDelegation(a, b, async () => {
        await decide(id, cookies[b], 1, 'approve', '代理で前段');
      });
      const current = await readRequest(id, cookies[requester]);
      await withDelegation(c, a, async () => {
        await expectDenied(id, a, current.version, 'approve', 'APPROVER_NOT_INDEPENDENT');
      });
    }

    // 4a. The prior delegate tries to decide the next stage in person.
    {
      const [a, b, c] = ['service-owner', 'agent', 'manager'];
      const approvers = length === 2 ? [a, c] : [a, c, 'platform-agent'];
      const id = await createRequest(approvers);
      await withDelegation(a, b, async () => {
        await decide(id, cookies[b], 1, 'approve', '代理で前段');
      });
      await handover(id, 1, c, b);
      const current = await readRequest(id, cookies[requester]);
      await expectDenied(id, b, current.version, 'approve', 'APPROVER_NOT_INDEPENDENT');
    }

    // 4b. The prior delegate tries to decide the next stage as a delegate.
    {
      const [a, b, c] = ['service-owner', 'agent', 'manager'];
      const approvers = length === 2 ? [a, c] : [a, c, 'platform-agent'];
      const id = await createRequest(approvers);
      await withDelegation(a, b, async () => {
        await decide(id, cookies[b], 1, 'approve', '代理で前段');
      });
      const current = await readRequest(id, cookies[requester]);
      await withDelegation(c, b, async () => {
        await expectDenied(id, b, current.version, 'approve', 'APPROVER_NOT_INDEPENDENT');
      });
    }

    // 5a. The next effective approver is the prior delegate's delegator.
    {
      const [a, b, c, d] = ['service-owner', 'agent', 'manager', 'platform-agent'];
      const approvers = length === 2 ? [a, c] : [a, c, d];
      const id = await createRequest(approvers);
      await withDelegation(a, b, async () => {
        await decide(id, cookies[b], 1, 'approve', '代理で前段');
      });
      await handover(id, 1, c, a);
      const current = await readRequest(id, cookies[requester]);
      await withDelegation(a, d, async () => {
        await expectDenied(id, d, current.version, 'approve', 'APPROVER_NOT_INDEPENDENT');
      });
    }

    // 5b. The next effective approver is the prior delegate.
    {
      const [a, b, c, d] = ['service-owner', 'agent', 'manager', 'platform-agent'];
      const approvers = length === 2 ? [a, c] : [a, c, d];
      const id = await createRequest(approvers);
      await withDelegation(a, b, async () => {
        await decide(id, cookies[b], 1, 'approve', '代理で前段');
      });
      await handover(id, 1, c, b);
      const current = await readRequest(id, cookies[requester]);
      await withDelegation(b, d, async () => {
        await expectDenied(id, d, current.version, 'approve', 'APPROVER_NOT_INDEPENDENT');
      });
    }
  }
});

test('the requester and proxy submitter are rejected as actor and delegator', async () => {
  async function syntheticPartyRequest() {
    const id = await createRequest(['manager'], cookies.agent);
    await app.db.prepare("UPDATE catalog_requests SET requester_id = 'service-owner' WHERE id = ?")
      .bind(id).run();
    return id;
  }

  // Requester acting as a delegate.
  {
    const id = await syntheticPartyRequest();
    await withDelegation('manager', 'service-owner', async () => {
      await expectDenied(id, 'service-owner', 1, 'approve', 'SELF_APPROVAL');
    });
  }

  // Proxy submitter acting as a delegate.
  {
    const id = await syntheticPartyRequest();
    await withDelegation('manager', 'agent', async () => {
      await expectDenied(id, 'agent', 1, 'approve', 'SELF_APPROVAL', { detail: false });
    });
  }

  // Requester as the effective approver, with an independent delegate.
  {
    const id = await syntheticPartyRequest();
    await handover(id, 0, 'manager', 'service-owner');
    await withDelegation('service-owner', 'platform-agent', async () => {
      const current = await readRequest(id, cookies['platform-agent']);
      assert.equal(current.approver_change_needed, true);
      await expectDenied(id, 'platform-agent', 1, 'approve', 'SELF_APPROVAL');
    });
  }

  // Proxy submitter as the effective approver, with an independent delegate.
  {
    const id = await syntheticPartyRequest();
    await handover(id, 0, 'manager', 'agent');
    await withDelegation('agent', 'platform-agent', async () => {
      const current = await readRequest(id, cookies['platform-agent']);
      assert.equal(current.approver_change_needed, true);
      await expectDenied(id, 'platform-agent', 1, 'approve', 'SELF_APPROVAL');
    });
  }
});

test('independent approvals and decisions on a new content version still succeed', async () => {
  for (const length of [2, 3]) {
    const approvers = length === 2
      ? ['service-owner', 'manager']
      : ['service-owner', 'manager', 'platform-agent'];
    const id = await createRequest(approvers);
    let version = 1;
    if (length === 2) {
      await withDelegation(approvers[0], 'agent', async () => {
        await decide(id, cookies.agent, version, 'approve', '独立した代理');
      });
      version += 1;
      await decide(id, cookies[approvers[1]], version, 'approve', '本人');
      version += 1;
    } else {
      await withDelegation(approvers[0], 'agent', async () => {
        await decide(id, cookies.agent, version, 'approve', '独立した代理');
      });
      version += 1;
      await withDelegation(approvers[1], 'admin', async () => {
        await decide(id, cookies.admin, version, 'approve', '独立した代理');
      });
      version += 1;
      await decide(id, cookies[approvers[2]], version, 'approve', '本人');
      version += 1;
    }
    const final = await readRequest(id, cookies[requester]);
    assert.equal(final.state, 'approved');
    assert.equal(final.version, version);
    assert.ok(final.ticket?.id);
  }

  // A direct approval without delegation still works.
  {
    const id = await createRequest(['service-owner', 'manager']);
    await decide(id, cookies['service-owner'], 1, 'approve', '本人');
    await decide(id, cookies.manager, 2, 'approve', '本人');
    assert.equal((await readRequest(id, cookies[requester])).state, 'approved');
  }

  // Return, resubmit and decide again: the new content version has its own history.
  {
    const id = await createRequest(['service-owner', 'manager']);
    await decide(id, cookies['service-owner'], 1, 'return', '修正してください');
    assert.equal((await readRequest(id, cookies[requester])).state, 'returned');
    const resubmit = await json(await call(`requests/${id}/resubmit`, cookies[requester], {
      version: 2, answers: { note: '修正した内容', reason: '再申請' },
    }));
    assert.equal(resubmit.targetId, id);
    const resent = await readRequest(id, cookies[requester]);
    assert.equal(resent.content_version, 2);
    assert.equal(resent.workflow_state, 'step-0');
    await decide(id, cookies['service-owner'], resent.version, 'approve', '新版の一段目');
    await decide(id, cookies.manager, resent.version + 1, 'approve', '新版の二段目');
    const final = await json(await call(`requests/${id}`, cookies[requester]));
    assert.equal(final.request.state, 'approved');
    assert.deepEqual(
      final.history.filter((entry) => entry.content_version === 2).map((entry) => entry.actor_id),
      ['service-owner', 'manager'],
    );
  }
});

test('rejected decisions record actor, delegator, request and reason for API and chat', async () => {
  // Screen/API refusal with a delegate.
  {
    const id = await createRequest(['manager']);
    await addSubmitOperation(id, 'platform-agent');
    await withDelegation('manager', 'platform-agent', async () => {
      const response = await call(`requests/${id}/decision`, cookies['platform-agent'], {
        version: 1, decision: 'reject', reason: 'AUDIT_SECRET_MARKER_123',
      });
      const body = await response.json();
      assert.equal(response.status, 403, JSON.stringify(body));
      assert.equal(body.code, 'SELF_APPROVAL');
      const row = await first('SELECT * FROM access_events WHERE correlation_id = ?', body.correlationId);
      assert.ok(row);
      assert.equal(row.actor_id, 'platform-agent');
      assert.equal(row.action, 'requests');
      assert.equal(row.operation, 'submit.decision');
      assert.equal(row.target_id, id);
      assert.equal(row.reason_code, 'SELF_APPROVAL');
      assert.deepEqual(targets(row), [{ field: 'delegatedFrom', id: 'manager' }]);
      const serialized = JSON.stringify(row);
      assert.equal(serialized.includes('AUDIT_SECRET_MARKER_123'), false);
      assert.equal(serialized.includes('森 健太'), false);
    });
  }

  // A later conflict still records the delegator.
  {
    const id = await createRequest(['manager']);
    await withDelegation('manager', 'platform-agent', async () => {
      const response = await call(`requests/${id}/decision`, cookies['platform-agent'], {
        version: 99, decision: 'approve', reason: '',
      });
      const body = await response.json();
      assert.equal(response.status, 409, JSON.stringify(body));
      assert.equal(body.code, 'CONFLICT');
      const row = await first('SELECT * FROM access_events WHERE correlation_id = ?', body.correlationId);
      assert.ok(row);
      assert.equal(row.actor_id, 'platform-agent');
      assert.equal(row.target_id, id);
      assert.equal(row.reason_code, 'CONFLICT');
      assert.deepEqual(targets(row), [{ field: 'delegatedFrom', id: 'manager' }]);
    });
  }

  // Request body and query cannot supply delegatedFrom.
  {
    const id = await createRequest(['manager']);
    const bodyResponse = await call(`requests/${id}/decision`, cookies.manager, {
      version: 1, decision: 'approve', reason: '', delegatedFrom: 'agent',
    });
    const bodyData = await bodyResponse.json();
    assert.equal(bodyResponse.status, 400, JSON.stringify(bodyData));
    assert.equal(bodyData.code, 'INVALID_INPUT');
    const bodyRow = await first('SELECT * FROM access_events WHERE correlation_id = ?', bodyData.correlationId);
    assert.ok(bodyRow);
    assert.equal(bodyRow.reason_code, 'UNDEFINED_INPUT');
    assert.equal(targets(bodyRow).some((entry) => entry.field === 'delegatedFrom'), false);

    const queryResponse = await call(`requests/${id}/decision?delegatedFrom=agent`, cookies.manager, {
      version: 1, decision: 'approve', reason: '',
    });
    const queryData = await queryResponse.json();
    assert.equal(queryResponse.status, 400, JSON.stringify(queryData));
    assert.equal(queryData.code, 'INVALID_INPUT');
    const queryRow = await first('SELECT * FROM access_events WHERE correlation_id = ?', queryData.correlationId);
    assert.ok(queryRow);
    assert.equal(queryRow.reason_code, 'UNDEFINED_INPUT');
    assert.equal(targets(queryRow).some((entry) => entry.field === 'delegatedFrom'), false);
  }

  // Chat button refusal through requestAction.
  {
    const id = await createRequest(['service-owner']);
    await withDelegation('service-owner', 'platform-agent', async () => {
      await json(await call('deliveries/process', cookies.admin, { limit: 100 }));
      const notice = await first(`SELECT m.id,m.thread_key,m.status FROM delivery_messages m
        WHERE m.target_id = ? AND m.recipient_user_id = 'platform-agent' AND m.channel = 'slack'
          AND m.status = 'delivered' ORDER BY m.created_at DESC,m.id DESC LIMIT 1`, id);
      assert.ok(notice, 'delegate has a delivered chat notice');
      await addSubmitOperation(id, 'platform-agent');
      const before = await count(`SELECT count(*) AS n FROM access_events
        WHERE actor_id = 'platform-agent' AND target_id = ? AND operation = 'submit.decision'`, id);
      const sent = await postChatEvent(origin, secret, 'slack', chatButton('slack', {
        id: `slack-${randomUUID()}`, user: '@platform-agent.slack.mock', action: 'approve',
        ref: notice.id, thread: notice.thread_key, reason: 'CHAT_SECRET_MARKER_789',
      }));
      assert.equal(sent.body.reason, 'SELF_APPROVAL', JSON.stringify(sent.body));
      const rows = await all(`SELECT * FROM access_events
        WHERE actor_id = 'platform-agent' AND target_id = ? AND operation = 'submit.decision'
        ORDER BY rowid`, id);
      assert.equal(rows.length, before + 1);
      const row = rows.at(-1);
      assert.equal(row.action, 'requests');
      assert.equal(row.target_id, id);
      assert.equal(row.reason_code, 'SELF_APPROVAL');
      assert.deepEqual(targets(row), [{ field: 'delegatedFrom', id: 'service-owner' }]);
      const serialized = JSON.stringify(row);
      assert.equal(serialized.includes('CHAT_SECRET_MARKER_789'), false);
      assert.equal(serialized.includes('森 健太'), false);
    });
  }
});

test('the shared rule checks every party in the actual D1 database and gates decisions', async () => {
  const id = await createRequest(['manager']);
  await addSubmitOperation(id, 'agent');
  const priorEvent = crypto.randomUUID();
  await app.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    priorEvent, 'platform-agent', crypto.randomUUID(), 'catalog.decision', id,
    'b'.repeat(64), crypto.randomUUID(), new Date().toISOString(), '{}',
  ).run();
  await app.db.prepare(`INSERT INTO catalog_request_steps
    (request_id,content_version,step_index,step_key,step_title,step_kind,approver_id,
     actor_id,delegated_from,authority,decision,reason,route_digest,workflow_digest,event_id,decided_at)
    VALUES (?,1,5,'prior','前段','fixed','manager','platform-agent','manager','delegate','approve','','r','w',?,?)`)
    .bind(id, priorEvent, new Date().toISOString()).run();

  async function evaluate(rule, actor, approver) {
    const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
    const row = await app.db.prepare(`SELECT ${rule('r', literal(actor), literal(approver))} AS ok
      FROM catalog_requests r WHERE r.id = ?`).bind(id).first();
    return Number(row?.ok);
  }

  const independent = 'service-owner';
  assert.equal(await evaluate(approvalIndependent, independent, independent), 1);
  assert.equal(await evaluate(notRequestParty, independent, independent), 1);
  assert.equal(await evaluate(notPriorDecision, independent, independent), 1);

  for (const party of ['requester', 'agent']) {
    for (const [actor, approver] of [[party, independent], [independent, party]]) {
      assert.equal(await evaluate(notRequestParty, actor, approver), 0, `${party}: ${actor}/${approver}`);
      assert.equal(await evaluate(notPriorDecision, actor, approver), 1, `${party}: ${actor}/${approver}`);
      assert.equal(await evaluate(approvalIndependent, actor, approver), 0, `${party}: ${actor}/${approver}`);
    }
  }
  for (const prior of ['platform-agent', 'manager']) {
    for (const [actor, approver] of [[prior, independent], [independent, prior]]) {
      assert.equal(await evaluate(notPriorDecision, actor, approver), 0, `${prior}: ${actor}/${approver}`);
      assert.equal(await evaluate(notRequestParty, actor, approver), 1, `${prior}: ${actor}/${approver}`);
      assert.equal(await evaluate(approvalIndependent, actor, approver), 0, `${prior}: ${actor}/${approver}`);
    }
  }

  const runtime = await readFile(new URL('../src/workflow-runtime.ts', import.meta.url), 'utf8');
  assert.ok(runtime.includes("${approvalIndependent('r', 'viewer.id', effectiveApproverSql('r'))}"),
    'decision gate uses the shared rule');
  const access = await readFile(new URL('../src/request-access.ts', import.meta.url), 'utf8');
  assert.equal(access.includes('notDecided'), false);
});

test('approval notifications skip ineligible approvers and delegates and recheck before sending', async () => {
  // Fan-out skips a barred effective approver and its delegate.
  {
    const [x, y] = ['service-owner', 'manager'];
    const id = await createRequest([x, y]);
    await json(await call('deliveries/process', cookies.admin, { limit: 100 }));
    await decide(id, cookies[x], 1, 'approve', '前段');
    await handover(id, 1, y, x);
    await withDelegation(x, 'platform-agent', async () => {
      const before = new Set((await all('SELECT id FROM delivery_messages WHERE target_id = ?', id))
        .map((row) => row.id));
      await json(await call('deliveries/process', cookies.admin, { limit: 100 }));
      const added = (await all('SELECT id,recipient_user_id FROM delivery_messages WHERE target_id = ?', id))
        .filter((row) => !before.has(row.id));
      assert.equal(added.some((row) => ['service-owner', 'platform-agent'].includes(row.recipient_user_id)), false,
        JSON.stringify(added));
    });
  }

  // The eligible approver still receives a notice while a barred delegate does not.
  {
    const [d, y] = ['platform-agent', 'manager'];
    const id = await createRequest([d, y]);
    await json(await call('deliveries/process', cookies.admin, { limit: 100 }));
    await decide(id, cookies[d], 1, 'approve', '前段本人');
    await withDelegation(y, d, async () => {
      const before = new Set((await all('SELECT id FROM delivery_messages WHERE target_id = ?', id))
        .map((row) => row.id));
      await json(await call('deliveries/process', cookies.admin, { limit: 100 }));
      const added = (await all('SELECT id,recipient_user_id FROM delivery_messages WHERE target_id = ?', id))
        .filter((row) => !before.has(row.id));
      assert.ok(added.some((row) => row.recipient_user_id === y));
      assert.equal(added.some((row) => row.recipient_user_id === d), false);
    });
  }

  // A queued message is suppressed when the recipient becomes ineligible before sending.
  {
    const id = await createRequest(['service-owner']);
    await json(await call('deliveries/process', cookies.admin, { limit: 100 }));
    await withDelegation('service-owner', 'platform-agent', async () => {
      const requestId = await createRequest(['service-owner']);
      await fanoutDeliveryEvents(app.db, { now: new Date().toISOString(), consumer: 'ind-fanout' });
      const queued = await all(`SELECT id FROM delivery_messages WHERE target_id = ?
        AND recipient_user_id IN ('service-owner','platform-agent') AND status = 'pending'`, requestId);
      assert.ok(queued.length >= 2, JSON.stringify(queued));
      await addSubmitOperation(requestId, 'service-owner');
      const cycle = await processDeliveryMessages(app.db, {
        now: new Date().toISOString(), consumer: 'ind-send', limit: 100,
      });
      assert.ok(cycle.suppressed >= queued.length);
      const rows = await all(`SELECT id,status,last_error FROM delivery_messages
        WHERE id IN (${queued.map(() => '?').join(',')})`, ...queued.map((row) => row.id));
      assert.ok(rows.every((row) => row.status === 'failed' && /承認権限/.test(row.last_error ?? '')));
      assert.equal(await count(`SELECT count(*) AS n FROM delivery_sink s
        JOIN delivery_messages m ON m.id = s.message_id WHERE m.target_id = ?`, requestId), 0);
    });
  }
});

test('a two-stage request without a pinned route notifies its current approver', async () => {
  const id = (await json(await call('requests', cookies[requester], {
    itemId: 'access-grant', revision: 1, answers: { system: '社内ポータル', access: '閲覧', reason: '確認' },
  }))).targetId;
  const row = await first('SELECT route_json,manager_id,owner_id FROM catalog_requests WHERE id = ?', id);
  assert.equal(row.route_json, null);
  const notified = async (person) => count(`SELECT count(*) AS n FROM delivery_messages
    WHERE target_id = ? AND recipient_user_id = ? AND status = 'delivered'`, id, person);
  await json(await call('deliveries/process', cookies.admin, { limit: 100 }));
  assert.ok(await notified(row.manager_id) > 0, 'the manager receives the first notice');
  assert.equal(await notified(row.owner_id), 0);
  await decide(id, cookies[row.manager_id], 1);
  await json(await call('deliveries/process', cookies.admin, { limit: 100 }));
  assert.ok(await notified(row.owner_id) > 0, 'the owner receives the second notice');
});

test('approver_change_needed guides handover and an independent successor completes the request', async () => {
  const created = await json(await call('users', cookies.admin, {
    name: '承認 交代担当', email: `approval-handover-${Date.now()}@example.test`,
    role: 'agent', group_ids: ['helpdesk'], active: true,
  }));
  const approver = created.targetId;
  cookies[approver] = await login(approver);
  const id = await createRequest(['service-owner', approver]);

  const initial = await readRequest(id, cookies[requester]);
  assert.equal(initial.approver_change_needed, false);
  assert.equal(requestPanel(initial, []).includes(CHANGE_MESSAGE), false);

  await withDelegation('service-owner', approver, async () => {
    await decide(id, cookies[approver], 1, 'approve', '代理で前段');
  });
  const current = await readRequest(id, cookies[requester]);
  assert.equal(current.approver_change_needed, true);
  const stuckForApprover = await readRequest(id, cookies[approver]);
  assert.equal(stuckForApprover.approver_change_needed, true);
  assert.equal(stuckForApprover.can_decide, false);
  assert.equal(requestPanel(current, []).split(CHANGE_MESSAGE).length - 1, 1);

  await expectDenied(id, approver, current.version, 'approve', 'APPROVER_NOT_INDEPENDENT');
  await withDelegation(approver, 'platform-agent', async () => {
    const before = await snapshot(id);
    const response = await call(`requests/${id}/decision`, cookies['platform-agent'], {
      version: current.version, decision: 'approve', reason: '独立した代理',
    });
    const body = await response.json();
    assert.equal(response.status, 403, JSON.stringify(body));
    assert.equal(body.code, 'APPROVER_NOT_INDEPENDENT');
    assert.deepEqual(await snapshot(id), before);
  });

  const user = await json(await call(`users/${approver}`, cookies.admin));
  await json(await call(`users/${approver}`, cookies.admin, {
    version: user.user.version, active: false, successor_id: 'platform-agent',
  }, { method: 'PATCH' }));
  const handoverRow = await first(`SELECT old_user_id,successor_id FROM catalog_approver_handovers
    WHERE request_id = ? AND step_index = 1 ORDER BY event_seq DESC LIMIT 1`, id);
  assert.deepEqual({ ...handoverRow }, { old_user_id: approver, successor_id: 'platform-agent' });

  const successor = await readRequest(id, cookies['platform-agent']);
  assert.equal(successor.approver_change_needed, false);
  assert.equal(successor.can_decide, true);
  assert.equal(requestPanel(successor, []).includes(CHANGE_MESSAGE), false);
  const approvals = await json(await call('requests?mode=approval', cookies['platform-agent']));
  assert.ok(approvals.requests.some((entry) => entry.id === id && entry.can_decide === 1));
  const inbox = await json(await call('inbox', cookies['platform-agent']));
  assert.ok(inbox.items.some((entry) => entry.targetId === id && entry.work === 'approval'));

  await decide(id, cookies['platform-agent'], successor.version, 'approve', '引継ぎ後');
  const final = await readRequest(id, cookies[requester]);
  assert.equal(final.state, 'approved');
  assert.ok(final.ticket?.id);
  assert.equal(final.approver_change_needed, false);

  assert.equal(typeof enTickets[CHANGE_MESSAGE], 'string');
  assert.notEqual(enTickets[CHANGE_MESSAGE], CHANGE_MESSAGE);
});
