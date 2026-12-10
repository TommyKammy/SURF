import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const item = 'published-request-route';
const title = '公開経路の端末貸与';
const reason = '通常HTTPの公開申請経路を確認します。';
let app;
let dir;
let origin;
let admin;
let requester;
let manager;
let owner;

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

async function all(sql, ...args) {
  return (await app.db.prepare(sql).bind(...args).all()).results;
}

async function count(sql, ...args) {
  return (await first(sql, ...args)).n;
}

function fields() {
  return [
    { key: 'scope', label: '利用場所', type: 'select', required: true, options: ['社内', '社外'] },
    {
      key: 'location', label: '社外の利用場所', type: 'text', required: true, maxLength: 80,
      visibleWhen: { field: 'scope', operator: 'equals', value: '社外' },
    },
    { key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 600 },
  ];
}

function workflow() {
  return {
    schema: 'surf.catalog.workflow',
    schemaVersion: 1,
    template: 'single',
    steps: [{ key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: 'service-owner' }],
  };
}

function draftPayload(itemId) {
  return {
    itemId,
    title,
    summary: '条件付きフォームと単段固定承認を通常の管理APIから公開します。',
    category: 'device',
    fulfillmentGroupId: 'helpdesk',
    fields: fields(),
    workflow: workflow(),
  };
}

function legacyPayload() {
  return {
    itemId: 'saas-account',
    revision: 1,
    answers: {
      service: 'Slack',
      displayName: '並行確認',
      team: '総務',
      reason: '旧二段申請の並行確認',
    },
  };
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-published-request-routes-'));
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
  [admin, requester, manager, owner] = await Promise.all(
    ['admin', 'requester', 'manager', 'service-owner'].map(login),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('publishes a conditional single-step form and issues exactly one ticket across approval replay', async () => {
  const requestsBefore = await count('SELECT count(*) AS n FROM catalog_requests');
  const ticketsBefore = await count('SELECT count(*) AS n FROM tickets');

  // Keep the original two-step request pending while the new publication is used.
  const legacy = await call('requests', requester, legacyPayload());
  assert.equal(legacy.status, 201, await legacy.clone().text());
  const legacyId = (await legacy.json()).targetId;
  let legacyRow = await first(`SELECT state,workflow_state,route_json,catalog_revision,version
    FROM catalog_requests WHERE id = ?`, legacyId);
  assert.equal(legacyRow.state, 'manager');
  assert.equal(legacyRow.workflow_state, null);
  assert.equal(legacyRow.route_json, null);
  assert.equal(legacyRow.catalog_revision, 1);
  assert.equal(legacyRow.version, 1);

  const create = await call('catalog-designer', admin, draftPayload(item));
  assert.equal(create.status, 201, await create.clone().text());
  assert.equal((await create.json()).draft.version, 1);

  const publish = await call(`catalog-designer/${item}/publish`, admin, {
    draftVersion: 1,
    expectedRevision: 0,
  });
  assert.equal(publish.status, 200, await publish.clone().text());
  const published = await publish.json();
  assert.equal(published.revision, 1);
  assert.equal(published.workflow_revision, 2);

  const revision = await first(`SELECT form_json,workflow_json,state_definition_json,workflow_digest,
      content_digest,workflow_revision,created_by
    FROM catalog_revisions WHERE item_id = ? AND revision = 1`, item);
  assert.equal(revision.created_by, 'admin');
  assert.equal(revision.workflow_revision, 2);
  assert.ok(revision.form_json);
  assert.ok(revision.workflow_json);
  assert.ok(revision.state_definition_json);
  const form = JSON.parse(revision.form_json);
  assert.equal(form.find((entry) => entry.key === 'location').visibleWhen.value, '社外');
  const state = JSON.parse(revision.state_definition_json);
  assert.equal(state.initial, 'step-0');
  assert.equal(state.transitions.filter((entry) => entry.event === 'approve').length, 1);

  // The conditional field is required when its branch is visible.
  const invalid = await call('requests', requester, {
    itemId: item,
    revision: 1,
    answers: { scope: '社外', reason },
  });
  assert.equal(invalid.status, 400, await invalid.clone().text());
  assert.equal((await invalid.json()).code, 'INVALID_INPUT');
  assert.equal(await count('SELECT count(*) AS n FROM catalog_requests WHERE item_id = ?', item), 0);

  // Regression for the body re-read: requestCreate must hand the parsed input
  // to runtimeRequestCreate. The old path read ctx.request again inside the
  // runtime and returned 400 INVALID_INPUT for this same valid payload.
  // A valid submit returns 201 and a retry with the same operation replays it.
  const submitPayload = {
    itemId: item,
    revision: 1,
    answers: { scope: '社外', location: '大阪支社', reason },
  };
  const submitKey = crypto.randomUUID();
  const submitted = await call('requests', requester, submitPayload, { key: submitKey });
  assert.equal(submitted.status, 201, await submitted.clone().text());
  const submittedBody = await submitted.json();
  assert.equal(submittedBody.replay, false);
  const requestId = submittedBody.targetId;
  assert.match(requestId, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);

  const submitReplay = await call('requests', requester, submitPayload, { key: submitKey });
  assert.equal(submitReplay.status, 200, await submitReplay.clone().text());
  const submitReplayBody = await submitReplay.json();
  assert.equal(submitReplayBody.replay, true);
  assert.equal(submitReplayBody.targetId, requestId);
  assert.equal(await count('SELECT count(*) AS n FROM catalog_requests WHERE item_id = ?', item), 1);

  let requestRow = await first(`SELECT item_id,catalog_revision,requester_id,manager_id,owner_id,state,
      workflow_state,step_index,version,content_version,ticket_id,route_json,route_digest
    FROM catalog_requests WHERE id = ?`, requestId);
  assert.equal(requestRow.item_id, item);
  assert.equal(requestRow.catalog_revision, 1);
  assert.equal(requestRow.requester_id, 'requester');
  assert.equal(requestRow.owner_id, 'service-owner');
  // A single fixed step named "owner" is projected to the legacy state that
  // the old API reads for that person. manager_id is only a compatibility
  // fallback here; it is not the active approval stage.
  assert.equal(requestRow.state, 'owner');
  assert.equal(requestRow.workflow_state, 'step-0');
  assert.equal(requestRow.step_index, 0);
  assert.equal(requestRow.version, 1);
  assert.equal(requestRow.content_version, 1);
  assert.equal(requestRow.ticket_id, null);
  assert.ok(requestRow.route_json);
  assert.ok(requestRow.route_digest);
  const route = JSON.parse(requestRow.route_json);
  assert.equal(route.requester_id, 'requester');
  assert.equal(route.workflow_revision, 2);
  assert.equal(route.steps.length, 1);
  assert.equal(route.steps[0].kind, 'fixed');
  assert.equal(route.steps[0].approver_id, 'service-owner');
  assert.equal(route.content_digest, revision.content_digest);

  const submission = await first(`SELECT answers_json FROM catalog_submissions
    WHERE request_id = ? AND content_version = 1`, requestId);
  assert.deepEqual(JSON.parse(submission.answers_json), submitPayload.answers);

  // The normal old request API must expose the fixed "owner" step as owner,
  // not as a fabricated manager stage, while the legacy two-step request below
  // keeps its own manager stage.
  const pendingDetail = await json(await call(`requests/${requestId}`, requester));
  assert.equal(pendingDetail.request.state, 'owner');
  assert.equal(pendingDetail.request.workflow_state, 'step-0');
  assert.equal(pendingDetail.request.route.current.key, 'owner');
  assert.equal(pendingDetail.request.route.current.kind, 'fixed');
  assert.equal(pendingDetail.request.route.current.approver_id, 'service-owner');

  // The old request is still pending at its original manager step.
  legacyRow = await first('SELECT state,workflow_state FROM catalog_requests WHERE id = ?', legacyId);
  assert.equal(legacyRow.state, 'manager');
  assert.equal(legacyRow.workflow_state, null);

  // Only the designated fixed approver can decide, and replaying the same
  // operation twice must still create one work ticket.
  const approvalPayload = { version: 1, decision: 'approve', reason: '' };
  const decisionKey = crypto.randomUUID();
  const ticketsBeforeApproval = await count('SELECT count(*) AS n FROM tickets');
  const decided = await call(`requests/${requestId}/decision`, owner, approvalPayload, { key: decisionKey });
  assert.equal(decided.status, 200, await decided.clone().text());
  const decidedBody = await decided.json();
  assert.equal(decidedBody.replay, false);
  assert.equal(decidedBody.targetId, requestId);
  assert.equal(await count('SELECT count(*) AS n FROM tickets'), ticketsBeforeApproval + 1);

  const decisionReplay = await call(`requests/${requestId}/decision`, owner, approvalPayload, {
    key: decisionKey,
  });
  assert.equal(decisionReplay.status, 200, await decisionReplay.clone().text());
  const decisionReplayBody = await decisionReplay.json();
  assert.equal(decisionReplayBody.replay, true);
  assert.equal(decisionReplayBody.operationId, decidedBody.operationId);
  assert.equal(decisionReplayBody.targetId, requestId);
  assert.equal(await count('SELECT count(*) AS n FROM tickets'), ticketsBeforeApproval + 1);

  const duplicate = await call(`requests/${requestId}/decision`, owner, approvalPayload, {
    key: crypto.randomUUID(),
  });
  assert.equal(duplicate.status, 409, await duplicate.clone().text());
  assert.equal((await duplicate.json()).code, 'CONFLICT');
  assert.equal(await count('SELECT count(*) AS n FROM tickets'), ticketsBeforeApproval + 1);

  requestRow = await first(`SELECT state,workflow_state,version,content_version,ticket_id
    FROM catalog_requests WHERE id = ?`, requestId);
  assert.equal(requestRow.state, 'approved');
  assert.equal(requestRow.workflow_state, 'approved');
  assert.equal(requestRow.version, 2);
  assert.equal(requestRow.content_version, 1);
  assert.ok(requestRow.ticket_id);

  const ticket = await first(`SELECT id,requester_id,title,description,category,group_id,kind,status
    FROM tickets WHERE id = ?`, requestRow.ticket_id);
  assert.equal(ticket.id, requestRow.ticket_id);
  assert.equal(ticket.requester_id, 'requester');
  assert.equal(ticket.title, title);
  assert.equal(ticket.category, 'device');
  assert.equal(ticket.group_id, 'helpdesk');
  assert.equal(ticket.kind, 'request');
  assert.equal(ticket.status, 'open');
  assert.match(ticket.description, /利用場所：社外/);
  assert.match(ticket.description, /社外の利用場所：大阪支社/);
  assert.match(ticket.description, new RegExp(`申請理由：${reason}`));
  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE id = ?', requestRow.ticket_id), 1);
  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE title = ?', title), 1);

  const decisions = await all(`SELECT step_index,step_key,step_kind,approver_id,actor_id,delegated_from,
      authority,decision
    FROM catalog_request_steps WHERE request_id = ? ORDER BY content_version,step_index`, requestId);
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].step_index, 0);
  assert.equal(decisions[0].step_key, 'owner');
  assert.equal(decisions[0].step_kind, 'fixed');
  assert.equal(decisions[0].approver_id, 'service-owner');
  assert.equal(decisions[0].actor_id, 'service-owner');
  assert.equal(decisions[0].delegated_from, null);
  assert.equal(decisions[0].authority, 'direct');
  assert.equal(decisions[0].decision, 'approve');

  assert.equal(await count(`SELECT count(*) AS n FROM operations
    WHERE target_id = ? AND action = 'catalog.submit'`, requestId), 1);
  assert.equal(await count(`SELECT count(*) AS n FROM operations
    WHERE target_id = ? AND action = 'catalog.decision'`, requestId), 1);

  const detail = await json(await call(`requests/${requestId}`, requester));
  assert.equal(detail.request.state, 'approved');
  assert.equal(detail.request.workflow_state, 'approved');
  assert.equal(detail.request.ticket.id, requestRow.ticket_id);
  assert.equal(detail.history.length, 1);
  assert.equal(detail.history[0].step_index, 0);
  assert.equal(detail.history[0].actor_id, 'service-owner');
  assert.equal(detail.history[0].decision, 'approve');

  // The original two-step request remained pending throughout and completes
  // afterwards without changing the published request or its ticket.
  assert.equal((await first('SELECT state FROM catalog_requests WHERE id = ?', legacyId)).state, 'manager');
  const legacyManager = await call(`requests/${legacyId}/decision`, manager, {
    version: 1, decision: 'approve', reason: '',
  }, { key: crypto.randomUUID() });
  assert.equal(legacyManager.status, 200, await legacyManager.clone().text());
  const legacyOwner = await call(`requests/${legacyId}/decision`, owner, {
    version: 2, decision: 'approve', reason: '',
  }, { key: crypto.randomUUID() });
  assert.equal(legacyOwner.status, 200, await legacyOwner.clone().text());

  const legacyDetail = await json(await call(`requests/${legacyId}`, requester));
  assert.equal(legacyDetail.request.state, 'approved');
  assert.notEqual(legacyDetail.request.ticket.id, requestRow.ticket_id);
  assert.equal(legacyDetail.history.length, 2);
  assert.deepEqual(legacyDetail.history.map((entry) => entry.step).sort(), ['manager', 'owner']);

  assert.equal(await count('SELECT count(*) AS n FROM catalog_requests'), requestsBefore + 2);
  assert.equal(await count('SELECT count(*) AS n FROM tickets'), ticketsBefore + 2);
  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE id = ?', requestRow.ticket_id), 1);
  assert.equal(await count('SELECT count(*) AS n FROM catalog_requests WHERE id = ?', requestId), 1);
  assert.equal(await count('SELECT count(*) AS n FROM catalog_requests WHERE id = ?', legacyId), 1);
});
