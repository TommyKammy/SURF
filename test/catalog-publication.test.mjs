import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
let agent;

const harness = String.raw`
import { catalogDesignerRoute } from ${JSON.stringify(join(root, 'src/catalog-publication.ts'))};

function json(value, status = 200) {
  return Response.json(value, { status, headers: { 'cache-control': 'no-store' } });
}
function cookie(request) {
  return /(?:^|;\s*)surf_session=([a-f\d.-]{73})(?:;|$)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? '';
}
async function digest(token) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
function actorFor(db, session) {
  return db.prepare('SELECT u.id,u.role,u.name,u.department,u.authz_version FROM local_sessions s ' +
    'JOIN users u ON u.id = s.user_id AND u.active = 1 WHERE s.token = ? AND s.expires_at > unixepoch()')
    .bind(session).first();
}
async function login(request, db) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body.persona !== 'string') return json({ code: 'INVALID_INPUT' }, 400);
  const token = crypto.randomUUID() + '.' + crypto.randomUUID();
  const hash = await digest(token);
  const old = await digest(cookie(request));
  const result = await db.batch([
    db.prepare('DELETE FROM local_sessions WHERE expires_at <= unixepoch() OR token = ?').bind(old),
    db.prepare('INSERT INTO local_sessions(token,user_id,expires_at) ' +
      "SELECT ?,id,unixepoch() + 28800 FROM users WHERE id = ? AND issuer = 'urn:surf:local' AND active = 1").bind(hash, body.persona),
  ]);
  if (result[1].meta.changes !== 1) return json({ code: 'AUTH_REQUIRED' }, 401);
  const response = json({ ok: true });
  response.headers.set('set-cookie', 'surf_session=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800');
  return response;
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const db = env.DB.withSession('first-primary');
    try {
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(url.host)) return new Response(null, { status: 421 });
      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
        return json({ code: 'ORIGIN_DENIED' }, 403);
      }
      if (url.pathname === '/api/v1/local/login' && request.method === 'POST') return await login(request, db);
      const session = await digest(cookie(request));
      const actor = await actorFor(db, session);
      if (!actor) return json({ code: 'AUTH_REQUIRED' }, 401);
      if (url.pathname.startsWith('/api/v1/catalog-designer')) {
        return await catalogDesignerRoute({ db, actor, request, correlation: crypto.randomUUID(), session }, url);
      }
      return json({ code: 'NOT_FOUND' }, 404);
    } catch (error) {
      return json({ code: error?.code ?? 'INTERNAL_ERROR', message: error?.message ?? 'error' }, error?.status ?? 500);
    }
  },
};
`;

function call(path, cookie, payload, key = crypto.randomUUID(), method) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (payload !== undefined) {
    headers.origin = origin;
    headers['content-type'] = 'application/json';
    headers['idempotency-key'] = key;
  }
  return fetch(origin + '/api/v1/' + path, {
    method: method ?? (payload === undefined ? 'GET' : 'POST'),
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

async function login(persona) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function body(response) {
  return response.json();
}

function sampleFields() {
  return [
    { key: 'scope', label: '利用場所', type: 'select', required: true, options: ['社内', '社外'] },
    {
      key: 'location', label: '社外の利用場所', type: 'text', required: true, maxLength: 80,
      visibleWhen: { field: 'scope', operator: 'equals', value: '社外' },
    },
    { key: 'count', label: '台数', type: 'number', required: true, min: 1, max: 20 },
    { key: 'options', label: '追加オプション', type: 'multiselect', required: false, options: ['A', 'B', 'C'], maxSelections: 2 },
    { key: 'urgent', label: '至急', type: 'checkbox', required: false },
    { key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 600, approvalOnly: true },
  ];
}

function singleWorkflow(owner = 'service-owner') {
  return {
    schema: 'surf.catalog.workflow',
    schemaVersion: 1,
    template: 'single',
    steps: [{ key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: owner }],
  };
}

async function createDraft(itemId, options = {}) {
  const response = await call('catalog-designer', admin, {
    itemId,
    title: options.title ?? '端末の追加貸与',
    summary: options.summary ?? '業務端末を追加で貸与します。',
    category: options.category ?? 'device',
    fulfillmentGroupId: options.fulfillmentGroupId ?? 'helpdesk',
    fields: options.fields ?? sampleFields(),
    workflow: options.workflow ?? singleWorkflow(),
  }, options.key);
  return response;
}

async function itemDetail(itemId) {
  const response = await call('catalog-designer/' + itemId, admin);
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()).item;
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-catalog-publication-'));
  const entry = join(dir, 'worker.ts');
  const outfile = join(dir, 'worker.mjs');
  await writeFile(entry, harness);
  await build({
    entryPoints: [entry],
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
  [admin, requester, agent] = await Promise.all(['admin', 'requester', 'agent'].map(login));
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('limits designer access to administrators', async () => {
  const denied = await call('catalog-designer', requester);
  assert.equal(denied.status, 403, await denied.clone().text());
  assert.equal((await call('catalog-designer', agent)).status, 403);
  assert.equal((await call('catalog-designer/preview-only', requester)).status, 403);
  const response = await call('catalog-designer', admin);
  assert.equal(response.status, 200);
  assert.ok(Array.isArray((await body(response)).items));
});

test('creates a new service and previews both conditional branches without side effects', async () => {
  const create = await createDraft('device-refresh');
  assert.equal(create.status, 201, await create.clone().text());
  const created = await body(create);
  assert.equal(created.draft.version, 1);
  assert.equal(created.draft.base_revision, null);

  const detail = await itemDetail('device-refresh');
  assert.equal(detail.published, null);
  assert.equal(detail.draft.title, '端末の追加貸与');
  assert.equal(detail.draft.fields.find((entry) => entry.key === 'location').visibleWhen.value, '社外');
  assert.ok(detail.diff.length >= 2);

  const list = await body(await call('catalog-designer?q=端末', admin));
  assert.ok(list.items.some((item) => item.item_id === 'device-refresh' && item.draft_version === 1));

  const beforeRequests = (await app.db.prepare('SELECT count(*) AS n FROM catalog_requests').first()).n;
  const beforeTickets = (await app.db.prepare('SELECT count(*) AS n FROM tickets').first()).n;

  const internal = await call('catalog-designer/device-refresh/preview', admin, {
    requesterId: 'requester',
    answers: { scope: '社内', location: '送られない値', count: 2, options: ['B'], urgent: true, reason: '検証' },
  });
  assert.equal(internal.status, 200, await internal.clone().text());
  const internalPreview = await body(internal);
  assert.equal(internalPreview.validation.ok, true, JSON.stringify(internalPreview.validation.issues));
  assert.ok(internalPreview.hidden_fields.includes('location'));
  assert.equal(Object.hasOwn(internalPreview.answers, 'location'), false);
  assert.equal(internalPreview.answers.count, '2');
  assert.deepEqual(internalPreview.answers.options, ['B']);
  assert.equal(internalPreview.route.decision_count, 1);
  assert.equal(internalPreview.decisions, 1);
  assert.equal(internalPreview.state.initial, 'step-0');
  assert.equal(internalPreview.state.final_after_approvals, 'approved');
  assert.equal(internalPreview.side_effects.requests, 0);

  const missingLocation = await body(await call('catalog-designer/device-refresh/preview', admin, {
    requesterId: 'requester',
    answers: { scope: '社外', count: 1, reason: '検証' },
  }));
  assert.equal(missingLocation.validation.ok, false);
  assert.ok(missingLocation.validation.issues.some((entry) => entry.path === '/answers/location' && entry.code === 'required'));
  assert.ok(missingLocation.visible_fields.some((entry) => entry.key === 'location'));

  const external = await body(await call('catalog-designer/device-refresh/preview', admin, {
    requesterId: 'requester',
    answers: { scope: '社外', location: '大阪支社', count: 1, reason: '検証' },
  }));
  assert.equal(external.validation.ok, true);
  assert.equal(external.answers.location, '大阪支社');

  const selfApproval = await body(await call('catalog-designer/device-refresh/preview', admin, {
    requesterId: 'service-owner',
    answers: { scope: '社内', count: 1, reason: '検証' },
  }));
  assert.equal(selfApproval.route.ok, false);
  assert.ok(selfApproval.route.issues.length > 0);

  const unknown = await body(await call('catalog-designer/device-refresh/preview', admin, {
    requesterId: 'requester',
    answers: { scope: '社内', count: 1, reason: '検証', ghost: 'x' },
  }));
  assert.equal(unknown.validation.ok, false);
  assert.ok(unknown.validation.issues.some((entry) => entry.path === '/answers' && entry.code === 'unknown_field'));
  assert.doesNotMatch(JSON.stringify(unknown.validation), /ghost/);

  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM catalog_requests').first()).n, beforeRequests);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM tickets').first()).n, beforeTickets);
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM catalog_designer_drafts WHERE item_id='device-refresh'").first()).n, 1);
});

test('publishes revision one and writes a compatible legacy projection', async () => {
  const response = await call('catalog-designer/device-refresh/publish', admin, { draftVersion: 1, expectedRevision: 0 });
  assert.equal(response.status, 200, await response.clone().text());
  const published = await body(response);
  assert.equal(published.revision, 1);
  assert.equal(published.workflow_revision, 2);
  assert.match(published.content_digest, /^[a-f0-9]{64}$/);
  assert.match(published.workflow_digest, /^[a-f0-9]{64}$/);

  const detail = await itemDetail('device-refresh');
  assert.equal(detail.draft, null);
  assert.equal(detail.published.revision, 1);
  assert.equal(detail.published.workflow.steps.length, 1);
  assert.equal(detail.published.fields.find((entry) => entry.key === 'location').visibleWhen.value, '社外');

  const row = await app.db.prepare(`SELECT fields_json,form_json,workflow_json,state_definition_json,workflow_revision,created_by
    FROM catalog_revisions WHERE item_id='device-refresh' AND revision=1`).first();
  assert.equal(row.workflow_revision, 2);
  assert.equal(row.created_by, 'admin');
  const legacy = JSON.parse(row.fields_json);
  assert.deepEqual(Object.keys(legacy[0]).sort(), ['key', 'label', 'options', 'required', 'type']);
  assert.equal(legacy.some((entry) => entry.key === 'location'), false);
  assert.equal(legacy.find((entry) => entry.key === 'count').type, 'text');
  const extended = JSON.parse(row.form_json);
  assert.equal(extended.find((entry) => entry.key === 'location').type, 'text');
  const state = JSON.parse(row.state_definition_json);
  assert.equal(state.initial, 'step-0');
  assert.equal(state.transitions.filter((entry) => entry.event === 'approve').length, 1);
  assert.equal((await app.db.prepare(`SELECT approver_id FROM catalog_owners WHERE item_id='device-refresh'`).first()).approver_id, 'service-owner');
  assert.equal((await app.db.prepare(`SELECT current_revision FROM catalog_items WHERE item_id='device-refresh'`).first()).current_revision, 1);
});

test('diffs drafts, keeps pending requests pinned, and publishes revision two', async () => {
  const before = await itemDetail('pc-loan');
  assert.equal(before.published.legacy, true);
  assert.equal(before.published.workflow.steps.length, 2);
  assert.ok(before.published.fields.length > 0);

  const requestId = crypto.randomUUID();
  const now = new Date().toISOString();
  await app.db.prepare(`INSERT INTO catalog_requests
    (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    requestId, 'pc-loan', 1, 'requester', 'manager', 'service-owner', 'manager', now, now,
  ).run();

  const fields = before.published.fields.map((entry, index) =>
    index === 0 ? { ...entry, label: entry.label + '（必須）' } : entry);
  const save = await call('catalog-designer/pc-loan/draft', admin, {
    version: 0,
    baseRevision: 1,
    title: 'PC 貸与（改訂）',
    summary: before.published.summary,
    category: before.published.category,
    fulfillmentGroupId: 'helpdesk',
    fields,
    workflow: {
      schemaVersion: 1,
      template: 'multi',
      steps: [
        { key: 'manager', title: '上長', kind: 'manager' },
        { key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: 'service-owner' },
      ],
    },
  }, crypto.randomUUID(), 'PUT');
  assert.equal(save.status, 200, await save.clone().text());
  assert.equal((await body(save)).draft.version, 1);

  const diff = await body(await call('catalog-designer/pc-loan/diff?from=published&to=draft', admin));
  assert.ok(diff.changes.some((entry) => entry.area === 'meta' && entry.key === 'title'));
  assert.ok(diff.changes.some((entry) => entry.area === 'field' && entry.key === before.published.fields[0].key && entry.change === 'changed'));

  const publish = await call('catalog-designer/pc-loan/publish', admin, { draftVersion: 1, expectedRevision: 1 });
  assert.equal(publish.status, 200, await publish.clone().text());
  assert.equal((await body(publish)).revision, 2);

  const pending = await app.db.prepare(`SELECT catalog_revision,state FROM catalog_requests WHERE id=?`).bind(requestId).first();
  assert.equal(pending.catalog_revision, 1);
  assert.equal(pending.state, 'manager');
  const oldRevision = await app.db.prepare(`SELECT fields_json,form_json,title FROM catalog_revisions
    WHERE item_id='pc-loan' AND revision=1`).first();
  assert.equal(oldRevision.form_json, null);
  assert.equal(oldRevision.title, 'PC 貸与');
  const oldApi = await body(await call('catalog-designer/pc-loan/revisions/1', admin));
  assert.equal(oldApi.revision.title, 'PC 貸与');
  assert.equal(oldApi.revision.legacy, true);
  assert.equal((await app.db.prepare(`SELECT current_revision FROM catalog_items WHERE item_id='pc-loan'`).first()).current_revision, 2);
});

test('republishes an old revision as a new version and replays the receipt', async () => {
  const key = crypto.randomUUID();
  const input = { revision: 1, mode: 'publish', expectedRevision: 2 };
  const response = await call('catalog-designer/pc-loan/restore', admin, input, key);
  assert.equal(response.status, 200, await response.clone().text());
  const restored = await body(response);
  assert.equal(restored.revision, 3);
  assert.equal(restored.restored_from, 1);

  const replay = await call('catalog-designer/pc-loan/restore', admin, input, key);
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.equal((await body(replay)).replay, true);

  const revision = (await body(await call('catalog-designer/pc-loan/revisions/3', admin))).revision;
  assert.equal(revision.title, 'PC 貸与');
  assert.equal(revision.restored_from, 1);
  assert.equal(revision.workflow.steps.length, 2);
  const audit = await app.db.prepare(`SELECT detail FROM operations
    WHERE target_id='pc-loan' AND action='catalog.publish' ORDER BY occurred_at DESC LIMIT 2`).all();
  assert.ok(audit.results.some((entry) => JSON.parse(entry.detail).restoredFrom === 1));
});

test('restores into a draft and locks the draft version', async () => {
  const response = await call('catalog-designer/pc-loan/restore', admin, {
    revision: 2, mode: 'draft', version: 0,
  });
  assert.equal(response.status, 200, await response.clone().text());
  const restored = await body(response);
  assert.equal(restored.draft_version, 1);
  assert.equal(restored.restored_from, 2);

  const detail = await itemDetail('pc-loan');
  assert.equal(detail.draft.restored_from, 2);
  assert.equal(detail.published.revision, 3);
  assert.ok(detail.diff.some((entry) => entry.key === 'title'));

  const stale = await call('catalog-designer/pc-loan/restore', admin, {
    revision: 2, mode: 'draft', version: 9,
  }, crypto.randomUUID());
  assert.equal(stale.status, 409);

  const key = crypto.randomUUID();
  const discard = await call('catalog-designer/pc-loan/draft', admin, { version: 1 }, key, 'DELETE');
  assert.equal(discard.status, 200, await discard.clone().text());
  const replay = await call('catalog-designer/pc-loan/draft', admin, { version: 1 }, key, 'DELETE');
  assert.equal(replay.status, 200);
  assert.equal((await body(replay)).replay, true);
  assert.equal((await itemDetail('pc-loan')).draft, null);
});

test('allows only one of two concurrent publications', async () => {
  const create = await createDraft('parallel-tool', {
    title: '並行公開テスト',
    fields: [{ key: 'reason', label: '理由', type: 'textarea', required: true, maxLength: 200 }],
  });
  assert.equal(create.status, 201, await create.clone().text());

  const [left, right] = await Promise.all([
    call('catalog-designer/parallel-tool/publish', admin, { draftVersion: 1, expectedRevision: 0 }),
    call('catalog-designer/parallel-tool/publish', admin, { draftVersion: 1, expectedRevision: 0 }),
  ]);
  assert.deepEqual([left.status, right.status].sort(), [200, 409]);
  const revisions = await app.db.prepare(`SELECT count(*) AS n FROM catalog_revisions WHERE item_id='parallel-tool'`).first();
  assert.equal(revisions.n, 1);
  const audits = await app.db.prepare(`SELECT count(*) AS n FROM operations
    WHERE target_id='parallel-tool' AND action='catalog.publish'`).first();
  assert.equal(audits.n, 1);
  assert.equal((await itemDetail('parallel-tool')).published.revision, 1);
});

test('replays draft saves and publication after the state has moved on', async () => {
  const create = await createDraft('retry-tool', {
    title: '再送テスト',
    fields: [{ key: 'reason', label: '理由', type: 'textarea', required: true, maxLength: 200 }],
  });
  assert.equal(create.status, 201);

  const saveKey = crypto.randomUUID();
  const saveBody = {
    version: 1,
    baseRevision: null,
    title: '再送テスト（更新）',
    summary: '再送を確認します。',
    category: 'other',
    fulfillmentGroupId: 'helpdesk',
    fields: [{ key: 'reason', label: '理由', type: 'textarea', required: true, maxLength: 300 }],
    workflow: singleWorkflow(),
  };
  const first = await call('catalog-designer/retry-tool/draft', admin, saveBody, saveKey, 'PUT');
  assert.equal(first.status, 200, await first.clone().text());
  const repeat = await call('catalog-designer/retry-tool/draft', admin, saveBody, saveKey, 'PUT');
  assert.equal(repeat.status, 200, await repeat.clone().text());
  assert.equal((await body(repeat)).replay, true);
  assert.equal((await app.db.prepare(`SELECT draft_version FROM catalog_designer_drafts WHERE item_id='retry-tool'`).first()).draft_version, 2);

  const differing = await call('catalog-designer/retry-tool/draft', admin, { ...saveBody, title: '別の内容' }, saveKey, 'PUT');
  assert.equal(differing.status, 409);

  const publishKey = crypto.randomUUID();
  const publishBody = { draftVersion: 2, expectedRevision: 0 };
  const publish = await call('catalog-designer/retry-tool/publish', admin, publishBody, publishKey);
  assert.equal(publish.status, 200, await publish.clone().text());
  const replay = await call('catalog-designer/retry-tool/publish', admin, publishBody, publishKey);
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.equal((await body(replay)).replay, true);
  assert.equal((await app.db.prepare(`SELECT count(*) AS n FROM catalog_revisions WHERE item_id='retry-tool'`).first()).n, 1);
});

test('rejects invalid forms, references and unreachable routes', async () => {
  const forward = await createDraft('invalid-forward', {
    fields: [
      { key: 'first', label: '先', type: 'text', required: false, maxLength: 20, visibleWhen: { field: 'second', operator: 'empty' } },
      { key: 'second', label: '後', type: 'text', required: false, maxLength: 20 },
    ],
  });
  assert.equal(forward.status, 400);

  const duplicate = await createDraft('invalid-duplicate', {
    workflow: {
      schemaVersion: 1,
      steps: [
        { key: 'one', title: '責任者1', kind: 'fixed', approver_id: 'service-owner' },
        { key: 'two', title: '責任者2', kind: 'fixed', approver_id: 'service-owner' },
      ],
    },
  });
  assert.equal(duplicate.status, 400);

  const missingApprover = await createDraft('invalid-approver', {
    workflow: {
      schemaVersion: 1,
      steps: [{ key: 'owner', title: '責任者', kind: 'fixed', approver_id: 'nobody' }],
    },
  });
  assert.equal(missingApprover.status, 400);

  const valid = await createDraft('coverage-tool', {
    title: '経路網羅テスト',
    fields: [{ key: 'reason', label: '理由', type: 'textarea', required: true, maxLength: 200 }],
    workflow: {
      schemaVersion: 1,
      steps: [{ key: 'manager', title: '上長', kind: 'manager' }],
    },
  });
  assert.equal(valid.status, 201, await valid.clone().text());
  const validation = await body(await call('catalog-designer/coverage-tool/validate', admin, { source: 'draft' }));
  assert.equal(validation.validation.ok, true, JSON.stringify(validation.validation.issues));
  assert.ok(validation.coverage.resolved > 0);
  assert.ok(validation.coverage.unresolved.some((entry) => entry.id === 'manager'));

  const preview = await body(await call('catalog-designer/coverage-tool/preview', admin, {
    source: 'draft', requesterId: 'requester', answers: { reason: '理由' },
  }));
  assert.equal(preview.route.ok, true);
  assert.equal(preview.route.decision_count, 1);
  assert.equal(preview.route.steps[0].approver_id, 'manager');
});
