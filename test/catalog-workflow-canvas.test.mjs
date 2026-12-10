import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const item = 'canvas-metadata';
let app;
let dir;
let origin;
let admin;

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

async function body(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status} ${JSON.stringify(value)}`);
  return value;
}

function fields() {
  return [{ key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 200 }];
}

function workflow(canvas) {
  return {
    schema: 'surf.catalog.workflow',
    schemaVersion: 1,
    template: 'multi',
    steps: [
      { key: 'manager', title: '上長承認', kind: 'manager' },
      { key: 'owner', title: '最終承認', kind: 'fixed', approver_id: 'service-owner' },
    ],
    ...(canvas === undefined ? {} : { canvas }),
  };
}

function payload(itemId, options = {}) {
  return {
    itemId,
    title: options.title ?? 'キャンバス配置の保存',
    summary: options.summary ?? '承認経路の表示位置を保存します。',
    category: 'device',
    fulfillmentGroupId: 'helpdesk',
    fields: fields(),
    workflow: options.workflow ?? workflow(),
  };
}

function first(sql, ...args) {
  return app.db.prepare(sql).bind(...args).first();
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-catalog-canvas-'));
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
  admin = await login('admin');
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('persists filtered canvas positions through draft, preview and publication', async () => {
  const canvas = {
    version: 1,
    positions: {
      manager: { x: -20, y: 40.5 },
      owner: { x: 320.25, y: 480 },
      '$start': { x: 0, y: 0 },
      '$end': { x: 1_000_000, y: -1_000_000 },
      obsolete: { x: 9_999, y: 9_999 },
    },
  };
  const created = await body(await call('catalog-designer', admin, payload(item, {
    workflow: workflow(canvas),
  })));
  assert.equal(created.draft.version, 1);
  assert.deepEqual(created.draft.workflow.canvas, {
    version: 1,
    positions: {
      manager: { x: -20, y: 40.5 },
      owner: { x: 320.25, y: 480 },
      '$start': { x: 0, y: 0 },
      '$end': { x: 1_000_000, y: -1_000_000 },
    },
  });
  const storedDraft = await first(`SELECT workflow_json FROM catalog_designer_drafts WHERE item_id=?`, item);
  assert.deepEqual(JSON.parse(storedDraft.workflow_json).canvas, created.draft.workflow.canvas);

  const detail = (await body(await call(`catalog-designer/${item}`, admin))).item;
  assert.deepEqual(detail.draft.workflow.canvas, created.draft.workflow.canvas);
  assert.deepEqual(detail.draft.workflow.steps, workflow().steps);

  const preview = await body(await call(`catalog-designer/${item}/preview`, admin, {
    source: 'draft',
    requesterId: 'requester',
    answers: { reason: '配置の確認' },
  }));
  assert.equal(preview.validation.ok, true, JSON.stringify(preview.validation.issues));
  assert.deepEqual(preview.definition.workflow.canvas, created.draft.workflow.canvas);
  assert.equal(preview.route.decision_count, 2);
  assert.equal(preview.side_effects.requests, 0);
  assert.equal(preview.side_effects.tickets, 0);

  const validation = await body(await call(`catalog-designer/${item}/validate`, admin, { source: 'draft' }));
  assert.equal(validation.validation.ok, true, JSON.stringify(validation.validation.issues));
  assert.deepEqual(validation.definition.workflow.canvas, created.draft.workflow.canvas);

  const moved = {
    version: 1,
    positions: {
      manager: { x: 10, y: 20 },
      owner: { x: 30.5, y: 60 },
      '$start': { x: 1, y: 2 },
      '$end': { x: 3, y: 4 },
      retired: { x: 'not-a-number', y: null },
    },
  };
  const saved = await body(await call(`catalog-designer/${item}/draft`, admin, {
    version: 1,
    baseRevision: null,
    title: 'キャンバス配置の保存',
    summary: '承認経路の表示位置を保存します。',
    category: 'device',
    fulfillmentGroupId: 'helpdesk',
    fields: fields(),
    workflow: workflow(moved),
  }, { method: 'PUT' }));
  assert.equal(saved.draft.version, 2);
  assert.deepEqual(saved.draft.workflow.canvas, {
    version: 1,
    positions: {
      manager: { x: 10, y: 20 },
      owner: { x: 30.5, y: 60 },
      '$start': { x: 1, y: 2 },
      '$end': { x: 3, y: 4 },
    },
  });

  const publish = await body(await call(`catalog-designer/${item}/publish`, admin, {
    draftVersion: 2,
    expectedRevision: 0,
  }));
  assert.equal(publish.revision, 1);
  assert.equal(publish.workflow_revision, 2);

  const storedRevision = await first(`SELECT workflow_json,state_definition_json,workflow_digest
    FROM catalog_revisions WHERE item_id=? AND revision=1`, item);
  assert.deepEqual(JSON.parse(storedRevision.workflow_json).canvas, saved.draft.workflow.canvas);
  const state = JSON.parse(storedRevision.state_definition_json);
  assert.equal(state.transitions.filter((entry) => entry.event === 'approve').length, 2);
  assert.equal(JSON.parse(storedRevision.workflow_json).revision, 2);
  assert.equal(storedRevision.workflow_digest, publish.workflow_digest);

  const publishedDetail = (await body(await call(`catalog-designer/${item}`, admin))).item;
  assert.deepEqual(publishedDetail.published.workflow.canvas, saved.draft.workflow.canvas);
  const revision = (await body(await call(`catalog-designer/${item}/revisions/1`, admin))).revision;
  assert.deepEqual(revision.workflow.canvas, saved.draft.workflow.canvas);
  const publicItem = (await body(await call(`catalog/${item}`, admin))).item;
  assert.deepEqual(publicItem.workflow.canvas, saved.draft.workflow.canvas);

  const restoredDraft = await body(await call(`catalog-designer/${item}/restore`, admin, {
    revision: 1,
    mode: 'draft',
  }));
  assert.equal(restoredDraft.draft_version, 1);
  const afterDraftRestore = (await body(await call(`catalog-designer/${item}`, admin))).item;
  assert.deepEqual(afterDraftRestore.draft.workflow.canvas, saved.draft.workflow.canvas);

  const restoredPublication = await body(await call(`catalog-designer/${item}/restore`, admin, {
    revision: 1,
    mode: 'publish',
    expectedRevision: 1,
  }));
  assert.equal(restoredPublication.revision, 2);
  assert.equal(restoredPublication.restored_from, 1);
  const republished = (await body(await call(`catalog-designer/${item}`, admin))).item.published;
  assert.equal(republished.revision, 2);
  assert.equal(republished.restored_from, 1);
  assert.deepEqual(republished.workflow.canvas, saved.draft.workflow.canvas);
  assert.equal((await first(`SELECT current_revision FROM catalog_items WHERE item_id=?`, item)).current_revision, 2);
});

test('keeps older workflows without canvas and ignores stale positions after list-mode edits', async () => {
  const legacyItem = 'canvas-legacy';
  const create = await body(await call('catalog-designer', admin, payload(legacyItem, {
    title: 'キャンバスなしの既存経路',
    workflow: workflow(),
  })));
  assert.equal(Object.hasOwn(create.draft.workflow, 'canvas'), false);
  await body(await call(`catalog-designer/${legacyItem}/publish`, admin, {
    draftVersion: 1,
    expectedRevision: 0,
  }));
  const legacy = (await body(await call(`catalog-designer/${legacyItem}`, admin))).item.published;
  assert.equal(Object.hasOwn(legacy.workflow, 'canvas'), false);
  assert.deepEqual(legacy.workflow.steps, workflow().steps);

  const editedItem = 'canvas-list-edit';
  await body(await call('catalog-designer', admin, payload(editedItem, {
    title: '一覧編集の互換性',
    workflow: workflow({
      version: 1,
      positions: {
        manager: { x: 10, y: 20 },
        owner: { x: 30, y: 40 },
        '$start': { x: 0, y: 0 },
        gone: { x: 50, y: 60 },
      },
    }),
  })));
  const saved = await body(await call(`catalog-designer/${editedItem}/draft`, admin, {
    version: 1,
    baseRevision: null,
    title: '一覧編集の互換性',
    summary: '承認経路の表示位置を保存します。',
    category: 'device',
    fulfillmentGroupId: 'helpdesk',
    fields: fields(),
    workflow: {
      ...workflow({
        version: 1,
        positions: {
          owner: { x: 70, y: 80 },
          '$end': { x: 90, y: 100 },
          removed: { x: 110, y: 120 },
        },
      }),
      steps: [{ key: 'owner', title: '最終承認', kind: 'fixed', approver_id: 'service-owner' }],
      template: 'single',
    },
  }, { method: 'PUT' }));
  assert.equal(saved.draft.version, 2);
  assert.deepEqual(saved.draft.workflow.steps.map((entry) => entry.key), ['owner']);
  assert.deepEqual(saved.draft.workflow.canvas, {
    version: 1,
    positions: {
      owner: { x: 70, y: 80 },
      '$end': { x: 90, y: 100 },
    },
  });
});

test('rejects unsafe canvas coordinates and malformed canvas metadata before writing', async () => {
  const cases = [
    ['canvas-too-far', { version: 1, positions: { owner: { x: 1_000_001, y: 0 } } }],
    ['canvas-not-finite', { version: 1, positions: { owner: { x: '10', y: 0 } } }],
    ['canvas-bad-version', { version: 2, positions: { owner: { x: 1, y: 2 } } }],
    ['canvas-bad-positions', { version: 1, positions: [] }],
    ['canvas-extra-property', { version: 1, positions: {}, scale: 1 }],
  ];
  for (const [itemId, canvas] of cases) {
    const response = await call('catalog-designer', admin, payload(itemId, {
      title: '不正なキャンバス配置',
      workflow: { ...workflow(), canvas },
    }));
    assert.equal(response.status, 400, itemId);
    const error = await response.json();
    assert.equal(error.code, 'INVALID_CATALOG', itemId);
    assert.equal(await first(`SELECT count(*) AS n FROM catalog_designer_drafts WHERE item_id=?`, itemId)
      .then((row) => row.n), 0, itemId);
  }
});
