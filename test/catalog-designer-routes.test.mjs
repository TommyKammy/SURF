import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const item = 'designer-route-flow';
const raceItem = 'designer-route-race';
let app;
let dir;
let origin;
let admin;
let requester;
let agent;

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

function workflow(approver = 'service-owner') {
  return {
    schema: 'surf.catalog.workflow',
    schemaVersion: 1,
    template: 'single',
    steps: [{ key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: approver }],
  };
}

function fields(maxLength = 400) {
  return [
    { key: 'scope', label: '利用場所', type: 'select', required: true, options: ['社内', '社外'] },
    {
      key: 'location', label: '社外の利用場所', type: 'text', required: true, maxLength: 80,
      visibleWhen: { field: 'scope', operator: 'equals', value: '社外' },
    },
    { key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength },
  ];
}

function payload(itemId, options = {}) {
  return {
    itemId,
    title: options.title ?? '端末の追加貸与（配線）',
    summary: options.summary ?? '通常の HTTP 入口から下書きを作成します。',
    category: options.category ?? 'device',
    fulfillmentGroupId: options.fulfillmentGroupId ?? 'helpdesk',
    fields: options.fields ?? fields(),
    workflow: options.workflow ?? workflow(),
  };
}

function canonicalJson(value) {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((entry) => canonicalJson(entry)).join(',') + ']';
  return '{' + Object.keys(value).sort().map((key) =>
    JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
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

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-catalog-designer-routes-'));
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
  [admin, requester, agent] = await Promise.all(['admin', 'requester', 'agent'].map(login));
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('runs the admin draft, validate, publish, diff and restore flow through the production entry', async () => {
  const create = await call('catalog-designer', admin, payload(item));
  assert.equal(create.status, 201, await create.clone().text());
  const created = await create.json();
  assert.equal(created.replay, false);
  assert.equal(created.targetId, item);
  assert.equal(created.draft.version, 1);
  assert.equal(created.draft.base_revision, null);
  assert.equal(created.draft.restored_from, null);

  const draft = await first(`SELECT item_id,draft_version,base_revision,title,fields_json,workflow_json,updated_by
    FROM catalog_designer_drafts WHERE item_id=?`, item);
  assert.equal(draft.draft_version, 1);
  assert.equal(draft.base_revision, null);
  assert.equal(draft.title, '端末の追加貸与（配線）');
  assert.equal(draft.updated_by, 'admin');
  assert.equal(JSON.parse(draft.fields_json).find((entry) => entry.key === 'location').visibleWhen.value, '社外');
  assert.equal(JSON.parse(draft.workflow_json).steps[0].approver_id, 'service-owner');

  const validateResponse = await call(`catalog-designer/${item}/validate`, admin, { source: 'draft' });
  assert.equal(validateResponse.status, 200, await validateResponse.clone().text());
  const validation = await validateResponse.json();
  assert.equal(validation.source, 'draft');
  assert.equal(validation.draft_version, 1);
  assert.equal(validation.validation.ok, true, JSON.stringify(validation.validation.issues));
  assert.ok(validation.coverage.total > 0);
  assert.ok(validation.coverage.resolved > 0);

  const publishResponse = await call(`catalog-designer/${item}/publish`, admin, {
    draftVersion: 1,
    expectedRevision: 0,
  });
  assert.equal(publishResponse.status, 200, await publishResponse.clone().text());
  const published = await publishResponse.json();
  assert.equal(published.targetId, item);
  assert.equal(published.revision, 1);
  assert.equal(published.workflow_revision, 2);
  assert.match(published.workflow_digest, /^[a-f0-9]{64}$/);
  assert.match(published.content_digest, /^[a-f0-9]{64}$/);
  assert.ok(published.coverage.resolved > 0);

  const publicRead = await call(`catalog/${item}`, requester);
  assert.equal(publicRead.status, 200, await publicRead.clone().text());
  const publicItem = (await publicRead.json()).item;
  assert.equal(publicItem.revision, 1);
  assert.equal(publicItem.title, '端末の追加貸与（配線）');
  assert.deepEqual(publicItem.fields.map((entry) => entry.key), ['scope', 'reason']);

  const changed = fields(500);
  const saveResponse = await call(`catalog-designer/${item}/draft`, admin, {
    version: 0,
    baseRevision: 1,
    title: '端末の追加貸与（改訂）',
    summary: '差分と復元を確認します。',
    category: 'device',
    fulfillmentGroupId: 'helpdesk',
    fields: changed,
    workflow: workflow(),
  }, { method: 'PUT' });
  assert.equal(saveResponse.status, 200, await saveResponse.clone().text());
  const saved = await saveResponse.json();
  assert.equal(saved.draft.version, 1);
  assert.equal(saved.draft.base_revision, 1);

  const detailResponse = await call(`catalog-designer/${item}`, admin);
  assert.equal(detailResponse.status, 200, await detailResponse.clone().text());
  const detail = (await detailResponse.json()).item;
  assert.equal(detail.published.revision, 1);
  assert.equal(detail.draft.version, 1);
  assert.equal(detail.draft.title, '端末の追加貸与（改訂）');
  assert.ok(detail.diff.some((entry) => entry.area === 'meta' && entry.key === 'title'));

  const diffResponse = await call(`catalog-designer/${item}/diff?from=published&to=draft`, admin);
  assert.equal(diffResponse.status, 200, await diffResponse.clone().text());
  const diff = await diffResponse.json();
  assert.ok(diff.changes.some((entry) =>
    entry.area === 'meta' && entry.key === 'title' && entry.change === 'changed'));
  assert.ok(diff.changes.some((entry) =>
    entry.area === 'field' && entry.key === 'reason' && entry.change === 'changed'));

  const changedValidation = await call(`catalog-designer/${item}/validate`, admin, { source: 'draft' });
  assert.equal(changedValidation.status, 200, await changedValidation.clone().text());
  assert.equal((await changedValidation.json()).validation.ok, true);

  const restoreResponse = await call(`catalog-designer/${item}/restore`, admin, {
    revision: 1,
    mode: 'draft',
    version: 1,
  });
  assert.equal(restoreResponse.status, 200, await restoreResponse.clone().text());
  const restored = await restoreResponse.json();
  assert.equal(restored.draft_version, 2);
  assert.equal(restored.restored_from, 1);

  const restoredDetailResponse = await call(`catalog-designer/${item}`, admin);
  assert.equal(restoredDetailResponse.status, 200, await restoredDetailResponse.clone().text());
  const restoredDetail = (await restoredDetailResponse.json()).item;
  assert.equal(restoredDetail.draft.version, 2);
  assert.equal(restoredDetail.draft.restored_from, 1);
  assert.equal(restoredDetail.draft.title, '端末の追加貸与（配線）');
  assert.deepEqual(restoredDetail.draft.fields, restoredDetail.published.fields);
  assert.equal(restoredDetail.diff.length, 0);

  const republishResponse = await call(`catalog-designer/${item}/publish`, admin, {
    draftVersion: 2,
    expectedRevision: 1,
  });
  assert.equal(republishResponse.status, 200, await republishResponse.clone().text());
  const republished = await republishResponse.json();
  assert.equal(republished.revision, 2);
  assert.equal(republished.workflow_revision, 3);
  assert.match(republished.workflow_digest, /^[a-f0-9]{64}$/);

  const revisions = await all(`SELECT revision,title,fields_json,form_json,workflow_json,state_definition_json,
      workflow_digest,content_digest,created_by,restored_from,workflow_revision
    FROM catalog_revisions WHERE item_id=? ORDER BY revision`, item);
  assert.equal(revisions.length, 2);
  const [revisionOne, revisionTwo] = revisions;
  assert.equal(revisionOne.title, '端末の追加貸与（配線）');
  assert.equal(revisionOne.created_by, 'admin');
  assert.equal(revisionOne.restored_from, null);
  assert.equal(revisionOne.workflow_revision, 2);
  assert.equal(revisionTwo.title, '端末の追加貸与（配線）');
  assert.equal(revisionTwo.created_by, 'admin');
  assert.equal(revisionTwo.restored_from, 1);
  assert.equal(revisionTwo.workflow_revision, 3);
  assert.equal(revisionTwo.content_digest, republished.content_digest);
  assert.equal(revisionTwo.workflow_digest, republished.workflow_digest);

  for (const revision of revisions) {
    const form = JSON.parse(revision.form_json);
    const legacy = JSON.parse(revision.fields_json);
    const state = JSON.parse(revision.state_definition_json);
    assert.deepEqual(form.map((entry) => entry.key), ['scope', 'location', 'reason']);
    assert.deepEqual(legacy.map((entry) => entry.key), ['scope', 'reason']);
    assert.equal(state.initial, 'step-0');
    assert.equal(state.transitions.filter((entry) => entry.event === 'approve').length, 1);
    assert.equal(revision.workflow_digest, sha256(canonicalJson(state)));
    assert.match(revision.content_digest, /^[a-f0-9]{64}$/);
  }

  assert.equal((await first(`SELECT current_revision FROM catalog_items WHERE item_id=?`, item)).current_revision, 2);
  assert.equal(await count(`SELECT count(*) AS n FROM catalog_designer_drafts WHERE item_id=?`, item), 0);
  assert.equal((await first(`SELECT approver_id FROM catalog_owners WHERE item_id=?`, item)).approver_id, 'service-owner');

  const actions = await all(`SELECT action,count(*) AS n FROM operations WHERE target_id=? GROUP BY action ORDER BY action`, item);
  assert.deepEqual(actions, [
    { action: 'catalog.draft.create', n: 1 },
    { action: 'catalog.draft.update', n: 1 },
    { action: 'catalog.publish', n: 2 },
    { action: 'catalog.restore', n: 1 },
  ]);

  const publishOperations = await all(`SELECT detail FROM operations
    WHERE target_id=? AND action='catalog.publish' ORDER BY occurred_at`, item);
  assert.equal(publishOperations.length, 2);
  const publishDetails = publishOperations.map((entry) => JSON.parse(entry.detail));
  assert.deepEqual(publishDetails.map((entry) => entry.revision), [1, 2]);
  assert.equal(publishDetails[1].restoredFrom, 1);
  assert.equal(publishDetails[1].workflowDigest, revisionTwo.workflow_digest);

  const historyResponse = await call(`catalog-designer/${item}/revisions`, admin);
  assert.equal(historyResponse.status, 200, await historyResponse.clone().text());
  const history = (await historyResponse.json()).revisions;
  assert.deepEqual(history.map((entry) => entry.revision), [2, 1]);
  assert.equal(history[0].restored_from, 1);

  const oldRevisionResponse = await call(`catalog-designer/${item}/revisions/1`, admin);
  assert.equal(oldRevisionResponse.status, 200, await oldRevisionResponse.clone().text());
  const oldRevision = (await oldRevisionResponse.json()).revision;
  assert.equal(oldRevision.title, '端末の追加貸与（配線）');
  assert.equal(oldRevision.revision, 1);
  assert.equal(oldRevision.restored_from, null);
});

test('rejects requester and agent roles without changing designer data', async () => {
  for (const [name, cookie] of [['requester', requester], ['agent', agent]]) {
    for (const path of ['catalog-designer', 'catalog-designer/options', `catalog-designer/${item}`]) {
      const response = await call(path, cookie);
      assert.equal(response.status, 403, `${name} ${path}`);
      const body = await response.json();
      assert.equal(body.schemaVersion, 1);
      assert.equal(body.code, 'FORBIDDEN');
      assert.match(body.correlationId, /^[a-f0-9-]{36}$/);
    }
    assert.equal((await call('catalog-designer', cookie, payload('designer-route-denied'))).status, 403);
    assert.equal((await call(`catalog-designer/${item}/publish`, cookie, {
      draftVersion: 1,
      expectedRevision: 2,
    })).status, 403);
  }

  assert.equal(await count(`SELECT count(*) AS n FROM catalog_designer_drafts WHERE item_id=?`, 'designer-route-denied'), 0);
  const anonymous = await call('catalog-designer');
  assert.equal(anonymous.status, 401);
  const anonymousBody = await anonymous.json();
  assert.equal(anonymousBody.code, 'AUTH_REQUIRED');
  assert.match(anonymousBody.correlationId, /^[a-f0-9-]{36}$/);
});

test('mounts only exact catalog-designer paths and methods', async () => {
  const beforeRevisions = await count('SELECT count(*) AS n FROM catalog_revisions');
  const cases = [
    ['catalog-designer/', undefined, 'GET'],
    ['catalog-designerx', undefined, 'GET'],
    ['catalog-designer/options/extra', undefined, 'GET'],
    ['catalog-designer/options', {}, 'POST'],
    [`catalog-designer/${item}/draft`, undefined, 'GET'],
    [`catalog-designer/${item}/revisions`, {}, 'PUT'],
    [`catalog-designer/${item}/publish`, undefined, 'GET'],
    [`catalog-designer/${item}/publish/extra`, {}, 'POST'],
    ['catalog-designer/Bad_ID', undefined, 'GET'],
    [`catalog-designer/${item}/revisions/not-a-number`, undefined, 'GET'],
    ['catalog-designer', {}, 'DELETE'],
  ];

  for (const [path, body, method] of cases) {
    const response = await call(path, admin, body, { method });
    assert.equal(response.status, 404, `${method} ${path}`);
    const error = await response.json();
    assert.equal(error.code, 'NOT_FOUND', `${method} ${path}`);
    assert.equal(error.schemaVersion, 1);
    assert.match(error.correlationId, /^[a-f0-9-]{36}$/);
  }
  assert.equal(await count('SELECT count(*) AS n FROM catalog_revisions'), beforeRevisions);
});

test('keeps normal CSRF, input and operation-id error handling on the mounted route', async () => {
  const csrfItem = 'designer-route-csrf';
  const noOrigin = await call('catalog-designer', admin, payload(csrfItem), { originHeader: null });
  assert.equal(noOrigin.status, 403);
  const noOriginBody = await noOrigin.json();
  assert.equal(noOriginBody.schemaVersion, 1);
  assert.equal(noOriginBody.code, 'ORIGIN_DENIED');
  assert.match(noOriginBody.correlationId, /^[a-f0-9-]{36}$/);

  const wrongOrigin = await call('catalog-designer', admin, payload(csrfItem), {
    originHeader: 'http://external.test',
  });
  assert.equal(wrongOrigin.status, 403);
  const wrongOriginBody = await wrongOrigin.json();
  assert.equal(wrongOriginBody.schemaVersion, 1);
  assert.equal(wrongOriginBody.code, 'ORIGIN_DENIED');
  assert.equal(await count(`SELECT count(*) AS n FROM catalog_designer_drafts WHERE item_id=?`, csrfItem), 0);

  const badId = await call('catalog-designer', admin, { ...payload('Bad ID') });
  assert.equal(badId.status, 400);
  const badIdBody = await badId.json();
  assert.equal(badIdBody.code, 'INVALID_INPUT');
  assert.equal(badIdBody.schemaVersion, 1);
  assert.match(badIdBody.correlationId, /^[a-f0-9-]{36}$/);

  const invalidCatalog = await call('catalog-designer', admin, payload('designer-route-invalid', { title: '' }));
  assert.equal(invalidCatalog.status, 400);
  const invalidCatalogBody = await invalidCatalog.json();
  assert.equal(invalidCatalogBody.schemaVersion, 1);
  assert.equal(invalidCatalogBody.code, 'INVALID_CATALOG');
  assert.equal(await count(`SELECT count(*) AS n FROM catalog_designer_drafts WHERE item_id=?`, 'designer-route-invalid'), 0);

  const wrongFormat = await fetch(origin + '/api/v1/catalog-designer', {
    method: 'POST',
    headers: {
      cookie: admin,
      origin,
      'content-type': 'text/plain',
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify(payload('designer-route-format')),
  });
  assert.equal(wrongFormat.status, 415);
  const wrongFormatBody = await wrongFormat.json();
  assert.equal(wrongFormatBody.schemaVersion, 1);
  assert.equal(wrongFormatBody.code, 'UNSUPPORTED_FORMAT');

  const missingOperation = await fetch(origin + '/api/v1/catalog-designer', {
    method: 'POST',
    headers: { cookie: admin, origin, 'content-type': 'application/json' },
    body: JSON.stringify(payload('designer-route-key')),
  });
  assert.equal(missingOperation.status, 400);
  const missingOperationBody = await missingOperation.json();
  assert.equal(missingOperationBody.schemaVersion, 1);
  assert.equal(missingOperationBody.code, 'OPERATION_ID_REQUIRED');
  assert.equal(await count(`SELECT count(*) AS n FROM catalog_designer_drafts WHERE item_id=?`, 'designer-route-key'), 0);
});

test('allows only one of two concurrent publications and leaves one D1 revision', async () => {
  const create = await call('catalog-designer', admin, payload(raceItem, {
    title: '並行公開テスト（配線）',
    fields: [{ key: 'reason', label: '理由', type: 'textarea', required: true, maxLength: 200 }],
  }));
  assert.equal(create.status, 201, await create.clone().text());

  const [left, right] = await Promise.all([
    call(`catalog-designer/${raceItem}/publish`, admin, { draftVersion: 1, expectedRevision: 0 }, {
      key: crypto.randomUUID(),
    }),
    call(`catalog-designer/${raceItem}/publish`, admin, { draftVersion: 1, expectedRevision: 0 }, {
      key: crypto.randomUUID(),
    }),
  ]);
  const statuses = [left.status, right.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  const loser = left.status === 409 ? left : right;
  const loserBody = await loser.json();
  assert.equal(loserBody.schemaVersion, 1);
  assert.equal(loserBody.code, 'CONFLICT');
  assert.match(loserBody.correlationId, /^[a-f0-9-]{36}$/);

  assert.equal(await count(`SELECT count(*) AS n FROM catalog_revisions WHERE item_id=?`, raceItem), 1);
  assert.equal(await count(`SELECT count(*) AS n FROM operations WHERE target_id=? AND action='catalog.publish'`, raceItem), 1);
  assert.equal(await count(`SELECT count(*) AS n FROM catalog_designer_drafts WHERE item_id=?`, raceItem), 0);
  assert.equal((await first(`SELECT current_revision FROM catalog_items WHERE item_id=?`, raceItem)).current_revision, 1);

  const detailResponse = await call(`catalog-designer/${raceItem}`, admin);
  assert.equal(detailResponse.status, 200, await detailResponse.clone().text());
  const detail = (await detailResponse.json()).item;
  assert.equal(detail.published.revision, 1);
  assert.equal(detail.draft, null);
});
