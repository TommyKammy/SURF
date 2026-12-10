import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
let app;
let dir;
let origin;
let admin;
let requester;
let manager;
let owner;
let agent;
let platformAgent;

function call(path, cookie, payload, { method, key } = {}) {
  const headers = {};
  const verb = method ?? (payload === undefined ? 'GET' : 'POST');
  if (cookie) headers.cookie = cookie;
  if (verb !== 'GET') {
    headers.origin = origin;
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

async function count(sql, ...args) {
  return (await first(sql, ...args)).n;
}

function fields() {
  return [
    { key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 },
    { key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 600, approvalOnly: true },
  ];
}

function workflow(steps) {
  return {
    schema: 'surf.catalog.workflow',
    schemaVersion: 1,
    template: steps.length === 1 ? 'single' : 'multi',
    steps,
  };
}

async function publish(itemId, options = {}) {
  const created = await call('catalog-designer', admin, {
    itemId,
    title: options.title ?? '引継ぎ実行の確認',
    summary: '段階1a/1bの引継ぎ契約を確認します。',
    category: 'other',
    fulfillmentGroupId: options.fulfillmentGroupId ?? 'helpdesk',
    fields: fields(),
    workflow: options.workflow ?? workflow([
      { key: 'manager', title: '上長', kind: 'manager' },
      { key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: 'service-owner' },
    ]),
  });
  assert.equal(created.status, 201, await created.clone().text());
  const published = await call(`catalog-designer/${itemId}/publish`, admin, {
    draftVersion: 1, expectedRevision: 0,
  });
  assert.equal(published.status, 200, await published.clone().text());
  return published.json();
}

async function submit(itemId, revision, key, answers) {
  const response = await call('requests', requester, {
    itemId,
    revision,
    answers: answers ?? { note: `引継ぎ ${itemId}`, reason: '実行権限の確認' },
  }, { key });
  return json(response);
}

async function detail(id) {
  return json(await call(`requests/${id}`, admin));
}

function act(id, cookie, version, decision = 'approve', reason = '') {
  return call(`requests/${id}/decision`, cookie, { version, decision, reason });
}

async function approve(id, cookie) {
  const before = await detail(id);
  const response = await act(id, cookie, before.request.version);
  assert.equal(response.status, 200, await response.clone().text());
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-catalog-handover-runtime-'));
  await build({
    entryPoints: [join(root, 'src/index.ts')],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2023',
    outfile: join(dir, 'worker.mjs'),
    absWorkingDir: root,
    logLevel: 'silent',
  });
  app = await start({
    persist: join(dir, 'db'),
    modules: [{ type: 'ESModule', path: join(dir, 'worker.mjs') }],
    modulesRoot: dir,
  });
  origin = app.url.origin;
  [admin, requester, manager, owner, agent, platformAgent] = await Promise.all(
    ['admin', 'requester', 'manager', 'service-owner', 'agent', 'platform-agent'].map(login),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('legacy owner API publishes the final fixed owner without rewriting pending requests', async () => {
  const item = 'handover-admin-owner';
  await publish(item);
  const pending = await submit(item, 1);
  await approve(pending.targetId, manager);
  const before = await first(`SELECT * FROM catalog_revisions WHERE item_id=? AND revision=1`, item);
  assert.equal(JSON.parse(before.workflow_json).steps[1].approver_id, 'service-owner');

  const updated = await call('workflows', admin, {
    item, version: 1, owner: 'agent', group: 'platform',
  });
  assert.equal(updated.status, 200, await updated.clone().text());
  const unchanged = await first(`SELECT * FROM catalog_revisions WHERE item_id=? AND revision=1`, item);
  for (const key of ['form_json', 'workflow_json', 'state_definition_json', 'workflow_digest', 'content_digest']) {
    assert.equal(unchanged[key], before[key], key);
  }
  const nextRevision = await first(`SELECT * FROM catalog_revisions WHERE item_id=? AND revision=2`, item);
  assert.equal(JSON.parse(nextRevision.workflow_json).steps[1].approver_id, 'agent');
  assert.equal(nextRevision.fulfillment_group_id, 'platform');
  assert.equal((await first(`SELECT approver_id FROM catalog_owners WHERE item_id=?`, item)).approver_id, 'agent');

  // The pending request remains pinned to the old publication and approver.
  const handed = await detail(pending.targetId);
  assert.equal(handed.request.route.steps[1].approver_id, 'service-owner');
  assert.equal(handed.request.route.steps[1].kind, 'fixed');
  assert.equal((await act(pending.targetId, agent, handed.request.version)).status, 404);
  await approve(pending.targetId, owner);
  assert.equal((await detail(pending.targetId)).request.state, 'approved');

  const second = await submit(item, 2);
  await approve(second.targetId, manager);
  const secondPending = await detail(second.targetId);
  assert.equal(secondPending.request.route.steps[1].approver_id, 'agent');
  assert.equal((await act(second.targetId, platformAgent, secondPending.request.version)).status, 404);

  // A second consecutive owner change also leaves the in-flight request alone.
  const secondUpdate = await call('workflows', admin, {
    item, version: 2, owner: 'platform-agent', group: 'platform',
  });
  assert.equal(secondUpdate.status, 200, await secondUpdate.clone().text());
  const thirdRevision = await first(`SELECT * FROM catalog_revisions WHERE item_id=? AND revision=3`, item);
  assert.equal(JSON.parse(thirdRevision.workflow_json).steps[1].approver_id, 'platform-agent');
  assert.equal((await first(`SELECT approver_id FROM catalog_owners WHERE item_id=?`, item)).approver_id, 'platform-agent');
  await approve(second.targetId, agent);
  assert.equal((await detail(second.targetId)).request.state, 'approved');

  const third = await submit(item, 3);
  await approve(third.targetId, manager);
  const thirdDetail = await detail(third.targetId);
  assert.equal(thirdDetail.request.route.steps[1].approver_id, 'platform-agent');
  await approve(third.targetId, platformAgent);
  const completed = await detail(third.targetId);
  assert.equal(completed.request.state, 'approved');
  assert.equal((await first('SELECT group_id FROM tickets WHERE id=?', completed.request.ticket.id)).group_id, 'platform');
});

test('legacy pending requests keep the old owner gate on the compatibility API', async () => {
  const pending = await submit('access-grant', 1, undefined, {
    system: '社内ポータル', access: '閲覧', reason: '旧申請の実行権限確認',
  });
  await approve(pending.targetId, manager);
  const pendingDetail = await detail(pending.targetId);
  assert.equal(pendingDetail.request.state, 'owner');
  const before = await first(`SELECT * FROM catalog_revisions
    WHERE item_id='access-grant' AND revision=1`);

  const denied = await call('workflows', admin, {
    item: 'access-grant', version: 1, owner: 'agent', group: 'platform',
  });
  assert.equal(denied.status, 409);
  assert.equal((await first(`SELECT approver_id FROM catalog_owners WHERE item_id='access-grant'`)).approver_id,
    'service-owner');
  assert.equal(await count(`SELECT count(*) AS n FROM catalog_revisions WHERE item_id='access-grant'`), 1);
  const unchanged = await first(`SELECT * FROM catalog_revisions
    WHERE item_id='access-grant' AND revision=1`);
  for (const key of ['form_json', 'workflow_json', 'state_definition_json', 'workflow_digest', 'content_digest']) {
    assert.equal(unchanged[key], before[key], key);
  }

  await approve(pending.targetId, owner);
  assert.equal((await detail(pending.targetId)).request.state, 'approved');
});

test('rejects an owner change on a route whose final stage is not the named owner', async () => {
  const item = 'handover-complex-route';
  await publish(item, {
    workflow: workflow([
      { key: 'manager', title: '上長', kind: 'manager' },
      { key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: 'service-owner' },
      { key: 'review', title: '最終確認グループ', kind: 'group', group_id: 'platform' },
    ]),
  });
  const before = await first(`SELECT * FROM catalog_revisions WHERE item_id=? AND revision=1`, item);
  const rejected = await call('workflows', admin, {
    item, version: 1, owner: 'agent', group: 'helpdesk',
  });
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).code, 'WORKFLOW_OWNER_NOT_APPLICABLE');
  assert.equal(await count(`SELECT count(*) AS n FROM catalog_revisions WHERE item_id=?`, item), 1);
  const after = await first(`SELECT * FROM catalog_revisions WHERE item_id=? AND revision=1`, item);
  assert.equal(after.workflow_json, before.workflow_json);
  assert.equal((await first(`SELECT approver_id FROM catalog_owners WHERE item_id=?`, item)).approver_id,
    'service-owner');
});

test('group handover moves approval-group references but not the fulfillment destination', async () => {
  const approvalGroup = await json(await call('groups', admin, {
    name: `承認グループ ${Date.now()}`, active: true, member_ids: ['platform-agent'],
  }));
  const successor = await json(await call('groups', admin, {
    name: `承認引継先 ${Date.now()}`, active: true, member_ids: ['agent'],
  }));
  const item = 'handover-approval-group';
  await publish(item, {
    fulfillmentGroupId: 'helpdesk',
    workflow: workflow([
      { key: 'manager', title: '上長', kind: 'manager' },
      { key: 'review', title: '承認グループ', kind: 'group', group_id: approvalGroup.targetId },
    ]),
  });
  const before = await first(`SELECT * FROM catalog_revisions WHERE item_id=? AND revision=1`, item);
  const current = await submit(item, 1);
  await approve(current.targetId, manager);
  const future = await submit(item, 1);

  const impact = await json(await call(`groups/${approvalGroup.targetId}`, admin));
  assert.equal(impact.impact.published_items.count, 0);
  assert.equal(impact.impact.pending_requests.count, 0);
  assert.equal(impact.impact.approval_items.count, 1);
  assert.equal(impact.impact.approval_items.items[0].item_id, item);
  assert.equal(impact.impact.pending_approvals.count, 2);
  assert.equal(impact.impact.successor_required, true);

  const missing = await call(`groups/${approvalGroup.targetId}`, admin, {
    version: impact.group.version, active: false,
  }, { method: 'PATCH' });
  assert.equal(missing.status, 409);
  assert.equal((await missing.json()).code, 'HANDOVER_REQUIRED');

  const moved = await json(await call(`groups/${approvalGroup.targetId}`, admin, {
    version: impact.group.version, active: false, successor_id: successor.targetId,
  }, { method: 'PATCH' }));
  assert.equal(moved.group.active, false);
  const unchanged = await first(`SELECT * FROM catalog_revisions WHERE item_id=? AND revision=1`, item);
  for (const key of ['form_json', 'workflow_json', 'state_definition_json', 'workflow_digest', 'content_digest']) {
    assert.equal(unchanged[key], before[key], key);
  }
  const carried = await first(`SELECT * FROM catalog_revisions WHERE item_id=? AND revision=2`, item);
  const carriedWorkflow = JSON.parse(carried.workflow_json);
  assert.equal(carriedWorkflow.steps[1].kind, 'group');
  assert.equal(carriedWorkflow.steps[1].group_id, successor.targetId);
  assert.equal(carried.fulfillment_group_id, 'helpdesk');
  assert.notEqual(carried.workflow_digest, before.workflow_digest);

  // Both requests that were already pinned to the old group stay decidable by
  // their original member; neither route snapshot nor fulfillment changes.
  const currentDetail = await detail(current.targetId);
  assert.equal(currentDetail.request.route.steps[1].group_id, approvalGroup.targetId);
  assert.equal(currentDetail.request.route.steps[1].approver_id, 'platform-agent');
  await approve(current.targetId, platformAgent);
  const currentDone = await detail(current.targetId);
  assert.equal(currentDone.request.state, 'approved');
  assert.equal((await first('SELECT group_id FROM tickets WHERE id=?', currentDone.request.ticket.id)).group_id,
    'helpdesk');

  await approve(future.targetId, manager);
  const futureDetail = await detail(future.targetId);
  assert.equal(futureDetail.request.route.steps[1].group_id, approvalGroup.targetId);
  await approve(future.targetId, platformAgent);
  assert.equal((await detail(future.targetId)).request.state, 'approved');

  const fresh = await submit(item, 2);
  await approve(fresh.targetId, manager);
  const freshDetail = await detail(fresh.targetId);
  assert.equal(freshDetail.request.route.steps[1].group_id, successor.targetId);
  assert.equal(freshDetail.request.route.steps[1].approver_id, 'agent');
  await approve(fresh.targetId, agent);
  const freshDone = await detail(fresh.targetId);
  assert.equal(freshDone.request.state, 'approved');
  assert.equal((await first('SELECT group_id FROM tickets WHERE id=?', freshDone.request.ticket.id)).group_id,
    'helpdesk');
});

test('user handover finds named future stages and finishes 3-step requests with one ticket each', async () => {
  const midOwner = await json(await call('users', admin, {
    name: `途中 責任者 ${Date.now()}`,
    email: `mid-owner-${Date.now()}@example.test`,
    role: 'agent',
  }));
  const item = 'handover-user-chain';
  await publish(item, {
    title: '三段引継ぎの確認',
    workflow: workflow([
      { key: 'manager', title: '上長', kind: 'manager' },
      { key: 'mid', title: '途中責任者', kind: 'fixed', approver_id: midOwner.targetId },
      { key: 'owner', title: '最終責任者', kind: 'fixed', approver_id: 'service-owner' },
    ]),
  });
  const before = await first(`SELECT * FROM catalog_revisions WHERE item_id=? AND revision=1`, item);
  const current = await submit(item, 1);
  await approve(current.targetId, manager);
  const future = await submit(item, 1);

  const impact = await json(await call(`users/${midOwner.targetId}`, admin));
  assert.equal(impact.impact.pending_approvals.count, 2);
  assert.equal(impact.impact.published_items.count, 1);
  assert.equal(impact.impact.published_items.items[0].item_id, item);

  const missing = await call(`users/${midOwner.targetId}`, admin, {
    version: impact.user.version, active: false,
  }, { method: 'PATCH' });
  assert.equal(missing.status, 409);
  assert.equal((await missing.json()).code, 'HANDOVER_REQUIRED');

  const handed = await json(await call(`users/${midOwner.targetId}`, admin, {
    version: impact.user.version, active: false, successor_id: 'platform-agent',
  }, { method: 'PATCH' }));
  assert.equal(handed.user.active, false);
  const handovers = await app.db.prepare(`SELECT request_id,step_index,old_user_id,successor_id
    FROM catalog_approver_handovers WHERE old_user_id=? ORDER BY request_id`).bind(midOwner.targetId).all();
  assert.equal(handovers.results.length, 2);
  assert.ok(handovers.results.every((row) => row.step_index === 1 &&
    row.successor_id === 'platform-agent'));
  const unchanged = await first(`SELECT * FROM catalog_revisions WHERE item_id=? AND revision=1`, item);
  assert.equal(unchanged.workflow_json, before.workflow_json);
  assert.equal(unchanged.state_definition_json, before.state_definition_json);

  // A current middle stage and a future middle stage both resolve to the
  // successor without rewriting the pinned route or earlier decisions.
  let state = await detail(current.targetId);
  assert.equal(state.request.route.steps[1].approver_id, midOwner.targetId);
  assert.equal(state.request.route.current_index, 1);
  await approve(current.targetId, platformAgent);
  state = await detail(current.targetId);
  assert.equal(state.request.route.current_index, 2);
  const middleStep = await first(`SELECT approver_id,actor_id,authority FROM catalog_request_steps
    WHERE request_id=? AND step_index=1`, current.targetId);
  assert.deepEqual({ ...middleStep }, {
    approver_id: midOwner.targetId, actor_id: 'platform-agent', authority: 'handover',
  });
  assert.equal(state.history[0].actor_id, 'manager');
  assert.equal(state.history[1].approver_id, midOwner.targetId);
  assert.equal(state.history[1].actor_id, 'platform-agent');
  await approve(current.targetId, owner);
  const currentDone = await detail(current.targetId);
  assert.equal(currentDone.request.state, 'approved');

  await approve(future.targetId, manager);
  await approve(future.targetId, platformAgent);
  await approve(future.targetId, owner);
  assert.equal((await detail(future.targetId)).request.state, 'approved');

  const fresh = await submit(item, 1);
  await approve(fresh.targetId, manager);
  const freshDetail = await detail(fresh.targetId);
  assert.equal(freshDetail.request.route.steps[1].approver_id, 'platform-agent');
  await approve(fresh.targetId, platformAgent);
  await approve(fresh.targetId, owner);
  assert.equal((await detail(fresh.targetId)).request.state, 'approved');

  assert.equal(await count('SELECT count(*) AS n FROM tickets WHERE title=?', '三段引継ぎの確認'), 3);
  assert.equal(await count(`SELECT count(*) AS n FROM catalog_revisions WHERE item_id=?`, item), 1);
  const afterImpact = await json(await call(`users/${midOwner.targetId}`, admin));
  assert.equal(afterImpact.impact.pending_approvals.count, 0);
  assert.equal(afterImpact.impact.published_items.count, 0);
});

test('serializes concurrent owner and group publications without duplicate revisions', async () => {
  const item = 'handover-concurrent';
  await publish(item);
  const pending = await submit(item, 1);
  await approve(pending.targetId, manager);
  const [left, right] = await Promise.all([
    call('workflows', admin, { item, version: 1, owner: 'agent', group: 'platform' }),
    call('workflows', admin, { item, version: 1, owner: 'platform-agent', group: 'platform' }),
  ]);
  assert.equal([left.status, right.status].filter((status) => status === 200).length, 1,
    JSON.stringify(await Promise.all([left.clone().text(), right.clone().text()])));
  assert.equal(await count(`SELECT count(*) AS n FROM catalog_revisions WHERE item_id=?`, item), 2);
  const revision = await first(`SELECT workflow_json,fulfillment_group_id FROM catalog_revisions
    WHERE item_id=? AND revision=2`, item);
  const approver = JSON.parse(revision.workflow_json).steps[1].approver_id;
  assert.ok(['agent', 'platform-agent'].includes(approver));
  assert.equal((await first(`SELECT approver_id FROM catalog_owners WHERE item_id=?`, item)).approver_id, approver);

  const group = await json(await call('groups', admin, {
    name: `同時承認グループ ${Date.now()}`, active: true, member_ids: ['platform-agent'],
  }));
  const successor = await json(await call('groups', admin, {
    name: `同時引継先 ${Date.now()}`, active: true, member_ids: ['agent'],
  }));
  const groupItem = 'handover-concurrent-group';
  await publish(groupItem, {
    workflow: workflow([
      { key: 'review', title: '承認グループ', kind: 'group', group_id: group.targetId },
    ]),
  });
  const current = await json(await call(`groups/${group.targetId}`, admin));
  const [one, two] = await Promise.all([
    call(`groups/${group.targetId}`, admin, {
      version: current.group.version, active: false, successor_id: successor.targetId,
    }, { method: 'PATCH' }),
    call(`groups/${group.targetId}`, admin, {
      version: current.group.version, active: false, successor_id: successor.targetId,
    }, { method: 'PATCH' }),
  ]);
  assert.equal([one.status, two.status].filter((status) => status === 200).length, 1,
    JSON.stringify(await Promise.all([one.clone().text(), two.clone().text()])));
  assert.equal(await count(`SELECT count(*) AS n FROM catalog_revisions WHERE item_id=?`, groupItem), 2);
});
