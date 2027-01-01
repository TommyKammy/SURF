import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';
import { additionalForms } from '../local/phase3-catalog.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const FUTURE_MS = 4_102_444_800_000;
const EXT_KEY = 'surf_ext_v1_' + 'a'.repeat(64);
const MISSING = { status: 404, code: 'NOT_FOUND', message: '対象を表示できません。' };
const FORBIDDEN = { status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。' };
const CONFLICT = {
  status: 409,
  code: 'CONFLICT',
  message: '内容が更新されたか、操作が競合しました。最新の状態を確認してください。',
};
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

if (typeof crypto.subtle.timingSafeEqual !== 'function') {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', {
    value(a, b) {
      const left = new Uint8Array(a);
      const right = new Uint8Array(b);
      if (left.length !== right.length) return false;
      let diff = 0;
      for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
      return diff === 0;
    },
  });
}

const DEFAULT_FIELDS = [
  { key: 'reason', label: 'Reason', type: 'textarea', required: false, maxLength: 200 },
];
const SINGLE_WORKFLOW = {
  schema: 'surf.catalog.workflow',
  schemaVersion: 1,
  template: 'single',
  steps: [{ key: 'owner', title: 'Owner', kind: 'fixed', approver_id: 'service-owner' }],
};
const TRIAL_ANSWERS = {
  subject: '佐藤 美咲',
  phone: '000-1111',
  device: 'model-B',
  start: '2029-01-03',
  delivery: '手渡し',
};

let app;
let db;
let baseCompany;
let modules;

function requestFor(path, { method = 'POST', body, headers = {} } = {}) {
  const url = path.startsWith('http') ? path : 'http://127.0.0.1' + (path.startsWith('/') ? path : '/' + path);
  const next = { ...headers };
  if (method !== 'GET' && method !== 'HEAD' && !next['idempotency-key']) {
    next['idempotency-key'] = randomUUID();
  }
  let payload;
  if (body !== undefined) {
    next['content-type'] ??= 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return new Request(url, { method, headers: next, body: payload });
}

async function contextFor(userId, request, options = {}) {
  const { company = baseCompany, dbOverride, actor: actorOverride, sessionUser = userId } = options;
  let actor = actorOverride;
  if (!actor) {
    actor = await db.prepare(
      'SELECT id,role,name,department,authz_version FROM users WHERE id=? AND active=1',
    ).bind(userId).first();
    assert.ok(actor, `active user ${userId}`);
  }
  const session = actorOverride ? '' : await db.prepare(
    'SELECT token FROM local_sessions WHERE user_id=? AND expires_at>unixepoch() ORDER BY expires_at DESC LIMIT 1',
  ).bind(sessionUser).first('token') ?? '';
  return {
    db: dbOverride ?? db,
    actor: { ...actor },
    session,
    request,
    correlation: randomUUID(),
    company: company === null ? undefined : company,
  };
}

async function tableState(tables) {
  const state = {};
  for (const table of tables) {
    const result = await db.prepare(`SELECT * FROM "${table}"`).all();
    const rows = result.results.map((row) => JSON.stringify(row)).sort();
    state[table] = { count: rows.length, hash: sha256(rows.join('\n')) };
  }
  return state;
}

async function expectRefusal(action, expected, { tables = [] } = {}) {
  const before = tables.length ? await tableState(tables) : null;
  let error;
  let returned;
  try {
    returned = await action();
  } catch (caught) {
    error = caught;
  }
  assert.ok(
    error,
    `expected a refusal${returned ? ` but received status ${returned.status}` : ''}`,
  );
  assert.equal(error.constructor?.name, 'HttpError', String(error));
  assert.equal(error.status, expected.status, `${error.code}: ${error.message}`);
  assert.equal(error.code, expected.code, `${error.status}: ${error.message}`);
  if (expected.message !== undefined) assert.equal(error.message, expected.message);
  if (before) {
    assert.deepEqual(await tableState(tables), before, `unexpected writes to ${tables.join(', ')}`);
  }
  return error;
}

function contentBody(overrides = {}) {
  return {
    title: 'Seeded service',
    summary: 'Seeded summary',
    category: 'other',
    fulfillmentGroupId: 'helpdesk',
    fields: DEFAULT_FIELDS,
    workflow: SINGLE_WORKFLOW,
    ...overrides,
  };
}

async function insertRevision(itemId, revision, {
  fields = DEFAULT_FIELDS,
  workflow = SINGLE_WORKFLOW,
  runtime = true,
  title = 'Seeded service',
  summary = 'Seeded summary',
  category = 'other',
  group = 'helpdesk',
  workflowRevision = 2,
} = {}) {
  const fieldsJson = JSON.stringify(fields);
  await db.prepare(`INSERT INTO catalog_revisions
    (item_id,revision,title,summary,fields_json,ticket_category,fulfillment_group_id,workflow_revision,
     form_json,workflow_json,state_definition_json,workflow_digest,content_digest,created_by,created_at,restored_from)
    VALUES (?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,'admin','2020-01-01T00:00:00.000Z',NULL)`).bind(
    itemId, revision, title, summary, fieldsJson, category, group, workflowRevision,
    runtime ? fieldsJson : null, runtime ? JSON.stringify(workflow) : null,
  ).run();
}

async function setCurrent(itemId, revision) {
  await db.prepare(`INSERT INTO catalog_items(item_id,current_revision) VALUES (?,?)
    ON CONFLICT(item_id) DO UPDATE SET current_revision=excluded.current_revision`).bind(itemId, revision).run();
}

async function seedPublished(itemId, revision = 1, options = {}) {
  await insertRevision(itemId, revision, options);
  await setCurrent(itemId, revision);
}

async function insertDraft(itemId, options = {}) {
  const {
    version = 1,
    baseRevision = null,
    title = 'Seeded draft',
    summary = 'Seeded draft summary',
    category = 'other',
    group = 'helpdesk',
    fields = DEFAULT_FIELDS,
    workflow = SINGLE_WORKFLOW,
    updatedBy = 'admin',
  } = options;
  await db.prepare(`INSERT INTO catalog_designer_drafts
    (item_id,draft_version,base_revision,title,summary,ticket_category,fulfillment_group_id,
     fields_json,workflow_json,restored_from,updated_by,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,NULL,?,'2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z')`).bind(
    itemId, version, baseRevision, title, summary, category, group,
    JSON.stringify(fields), JSON.stringify(workflow), updatedBy,
  ).run();
}

async function withCurrentRevision(itemId, revision, action) {
  const row = await db.prepare('SELECT current_revision FROM catalog_items WHERE item_id=?').bind(itemId).first();
  assert.ok(row, `catalog item ${itemId}`);
  await db.prepare('UPDATE catalog_items SET current_revision=? WHERE item_id=?').bind(revision, itemId).run();
  try {
    return await action();
  } finally {
    await db.prepare('UPDATE catalog_items SET current_revision=? WHERE item_id=?')
      .bind(row.current_revision, itemId).run();
  }
}

async function insertPersonalDraft(options = {}) {
  const {
    id = randomUUID(),
    state = 'draft',
    version = 1,
    revision = 1,
    expiresAt = FUTURE_MS,
    answers = '{}',
    source = 'monitor',
    clientId = 'monitor',
    itemId = 'trial-laptop',
    groupId = 'helpdesk',
    recipientRef = 'r-001',
  } = options;
  const owner = await db.prepare(
    "SELECT authz_version,department FROM users WHERE id='requester'",
  ).first();
  const now = '2020-01-01T00:00:00.000Z';
  await db.prepare(`INSERT INTO surf_request_drafts
    (id,source,client_id,external_ref,correlation_id,initial_hash,item_id,revision,group_id,recipient_ref,
     recipient_id,authz,department,external_fields,created_at,expires_at,updated_at,state,version)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, source, clientId, 'ext-' + randomUUID(), randomUUID(), 'b'.repeat(64),
    itemId, revision, groupId, recipientRef, 'requester', Number(owner.authz_version),
    owner.department, '[]', now, expiresAt, now, state, version,
  ).run();
  await db.prepare('INSERT INTO surf_draft_payloads(draft_id,answers) VALUES (?,?)').bind(id, answers).run();
  return id;
}

async function loadModules() {
  const entry = `
    export * as publication from './src/catalog-publication.ts';
    export * as catalog from './src/catalog.ts';
    export * as directory from './src/directory.ts';
    export * as fulfillment from './src/fulfillment.ts';
    export * as personal from './src/personal-drafts.ts';
    export * as requests from './src/request-drafts.ts';
    export * as holds from './src/request-read-holds.ts';
    export * as runtime from './src/workflow-runtime.ts';
  `;
  const built = await build({
    stdin: { contents: entry, resolveDir: root, sourcefile: 'not-found-guards-entry.ts', loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'es2023',
    write: false,
    logLevel: 'silent',
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64');
  return import(url);
}

function externalRequest(pathname, { method = 'GET', body, search = '' } = {}) {
  const headers = { authorization: 'Bearer ' + EXT_KEY };
  let payload;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    if (method !== 'GET' && method !== 'HEAD') headers['idempotency-key'] = randomUUID();
    payload = JSON.stringify(body);
  }
  return new Request('http://127.0.0.1' + pathname + search, { method, headers, body: payload });
}

function companyWith(overrides = {}) {
  return { ...baseCompany, ...overrides };
}

before(async () => {
  const company = {
    id: 'alpha',
    mode: 'demo',
    intake: true,
    proposals: 'open',
    approvers: ['manager'],
    caseClients: [{
      grant: {
        company: 'alpha',
        client: 'monitor',
        source: 'monitor',
        purpose: 'intake',
        enabled: true,
        mode: 'machine',
        coverage: 'group',
        groups: ['helpdesk'],
        scopes: ['catalog.read', 'draft.create', 'draft.read', 'request.read'],
        expiresAt: FUTURE_MS,
      },
      perMinute: 600,
      keys: [{ digest: sha256('alpha:' + EXT_KEY), expiresAt: FUTURE_MS }],
    }],
    requestDrafts: [{
      client: 'monitor',
      itemId: 'trial-laptop',
      mode: 'open',
      fields: ['device', 'delivery', 'start'],
      recipients: [{ ref: 'r-001', userId: 'requester', department: '総務' }],
    }],
  };
  app = await start({ environment: 'development', company });
  db = app.db;
  const bindings = await app.mf.getBindings();
  baseCompany = JSON.parse(bindings.SURF_COMPANY);
  modules = await loadModules();
  for (const userId of ['admin', 'requester', 'agent', 'platform-agent', 'manager', 'service-owner']) {
    await db.prepare('INSERT OR REPLACE INTO local_sessions(token,user_id,expires_at) VALUES (?,?,?)')
      .bind('sess-' + userId, userId, 4_102_444_800).run();
  }
  const form = additionalForms().find((item) => item.itemId === 'trial-laptop');
  assert.ok(form, 'trial-laptop form');
  const createCtx = await contextFor('admin', requestFor('/api/v1/catalog-designer', { body: form }));
  const createdResponse = await modules.publication.catalogDesignerCreate(createCtx);
  assert.equal(createdResponse.status, 201, await createdResponse.clone().text());
  const created = await createdResponse.json();
  const publishCtx = await contextFor(
    'admin',
    requestFor('/api/v1/catalog-designer/trial-laptop/publish', {
      body: { draftVersion: created.draft.version, expectedRevision: 0 },
    }),
  );
  const publishedResponse = await modules.publication.catalogDesignerPublish(publishCtx, 'trial-laptop');
  assert.equal(publishedResponse.status, 200, await publishedResponse.clone().text());
});

after(async () => {
  if (app) await app.mf.dispose();
});

// ---------------------------------------------------------------------------
// Catalog publication
// ---------------------------------------------------------------------------

test('catalog designer revision answers 404 for an absent revision', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/missing-tool/revisions/1', {
    method: 'GET',
  }));
  await expectRefusal(() => modules.publication.catalogDesignerRevision(ctx, 'missing-tool', 1), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'catalog_designer_drafts', 'operations'],
  });
});

test('catalog designer read rejects a malformed item id even when a record exists', async () => {
  const itemId = 'BadRead';
  await seedPublished(itemId);
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/' + itemId, { method: 'GET' }));
  await expectRefusal(() => modules.publication.catalogDesignerRead(ctx, itemId), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'catalog_designer_drafts', 'operations'],
  });
});

test('catalog designer revisions rejects malformed and absent item ids', async () => {
  const invalidItem = 'BadRevisions';
  await seedPublished(invalidItem);
  const cases = [
    ['malformed existing id', invalidItem],
    ['well-formed absent id', 'missing-tool'],
  ];
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/revisions', { method: 'GET' }));
  for (const [name, itemId] of cases) {
    await expectRefusal(() => modules.publication.catalogDesignerRevisions(ctx, itemId), MISSING, {
      tables: ['catalog_revisions', 'catalog_items', 'operations'],
    });
    void name;
  }
});

test('catalog designer revision rejects a malformed item id even when a revision exists', async () => {
  const itemId = 'BadRevision';
  await seedPublished(itemId);
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/' + itemId + '/revisions/1', {
    method: 'GET',
  }));
  await expectRefusal(() => modules.publication.catalogDesignerRevision(ctx, itemId, 1), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'operations'],
  });
});

test('catalog designer diff rejects malformed and absent targets before comparing revisions', async () => {
  const invalidItem = 'BadDiff';
  await seedPublished(invalidItem);
  await insertDraft(invalidItem);
  const invalidCtx = await contextFor('admin', requestFor('/api/v1/catalog-designer/' + invalidItem + '/diff'));
  await expectRefusal(
    () => modules.publication.catalogDesignerDiff(invalidCtx, invalidItem,
      new URL('http://127.0.0.1/api/v1/catalog-designer/' + invalidItem + '/diff')),
    MISSING,
    { tables: ['catalog_revisions', 'catalog_items', 'catalog_designer_drafts', 'operations'] },
  );
  const missingCtx = await contextFor('admin', requestFor('/api/v1/catalog-designer/missing-tool/diff'));
  await expectRefusal(
    () => modules.publication.catalogDesignerDiff(missingCtx, 'missing-tool',
      new URL('http://127.0.0.1/api/v1/catalog-designer/missing-tool/diff?from=abc&to=abc')),
    MISSING,
    { tables: ['catalog_revisions', 'catalog_items', 'catalog_designer_drafts', 'operations'] },
  );
});

test('catalog designer diff answers 404 when no draft exists for the requested side', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/trial-laptop/diff'));
  await expectRefusal(
    () => modules.publication.catalogDesignerDiff(ctx, 'trial-laptop',
      new URL('http://127.0.0.1/api/v1/catalog-designer/trial-laptop/diff?from=published&to=draft')),
    MISSING,
    { tables: ['catalog_revisions', 'catalog_items', 'catalog_designer_drafts', 'operations'] },
  );
});

test('catalog designer draft save rejects a malformed item id even when a draft exists', async () => {
  const itemId = 'BadSave';
  await insertDraft(itemId);
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/' + itemId + '/draft', {
    method: 'PUT', body: { version: 1, baseRevision: null, ...contentBody() },
  }));
  await expectRefusal(() => modules.publication.catalogDesignerSaveDraft(ctx, itemId), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'catalog_designer_drafts', 'operations'],
  });
});

test('catalog designer draft save answers 404 when neither a draft nor a publication exists', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/missing-tool/draft', {
    method: 'PUT', body: { version: 0, baseRevision: null, ...contentBody() },
  }));
  await expectRefusal(() => modules.publication.catalogDesignerSaveDraft(ctx, 'missing-tool'), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'catalog_designer_drafts', 'operations'],
  });
});

test('catalog designer draft discard rejects a malformed item id even when a draft exists', async () => {
  const itemId = 'BadDiscard';
  await insertDraft(itemId);
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/' + itemId + '/draft', {
    method: 'DELETE', body: { version: 1 },
  }));
  await expectRefusal(() => modules.publication.catalogDesignerDiscardDraft(ctx, itemId), MISSING, {
    tables: ['catalog_designer_drafts', 'operations'],
  });
});

test('catalog designer draft discard answers 404 when no draft exists', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/missing-tool/draft', {
    method: 'DELETE', body: { version: 1 },
  }));
  await expectRefusal(() => modules.publication.catalogDesignerDiscardDraft(ctx, 'missing-tool'), MISSING, {
    tables: ['catalog_designer_drafts', 'operations'],
  });
});

test('catalog designer validate answers 404 when the draft source is requested without a draft', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/trial-laptop/validate', {
    body: { source: 'draft' },
  }));
  await expectRefusal(() => modules.publication.catalogDesignerValidate(ctx, 'trial-laptop'), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'catalog_designer_drafts', 'operations'],
  });
});

test('catalog designer preview rejects a malformed item id even when a publication exists', async () => {
  const itemId = 'BadPreview';
  await seedPublished(itemId);
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/' + itemId + '/preview', {
    body: { source: 'published', requesterId: 'requester', answers: {} },
  }));
  await expectRefusal(() => modules.publication.catalogDesignerPreview(ctx, itemId), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'catalog_designer_drafts', 'catalog_requests', 'operations'],
  });
});

test('catalog designer preview answers 404 for an unknown requester', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/trial-laptop/preview', {
    body: { source: 'published', requesterId: 'ghost-preview', answers: {} },
  }));
  await expectRefusal(() => modules.publication.catalogDesignerPreview(ctx, 'trial-laptop'), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'catalog_requests', 'operations'],
  });
});

test('catalog designer validate rejects a malformed item id even when a publication exists', async () => {
  const itemId = 'BadValidate';
  await seedPublished(itemId);
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/' + itemId + '/validate', {
    body: { source: 'published' },
  }));
  await expectRefusal(() => modules.publication.catalogDesignerValidate(ctx, itemId), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'operations'],
  });
});

test('catalog designer publish rejects a malformed item id even when a draft exists', async () => {
  const itemId = 'BadPublish';
  await insertDraft(itemId);
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/' + itemId + '/publish', {
    body: { draftVersion: 1, expectedRevision: 0 },
  }));
  await expectRefusal(() => modules.publication.catalogDesignerPublish(ctx, itemId), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'catalog_designer_drafts', 'catalog_owners', 'operations'],
  });
});

test('catalog designer publish answers 404 or 409 when no draft exists', async () => {
  const rows = [
    [
      'published item without draft',
      'trial-laptop',
      { draftVersion: 1, expectedRevision: 1 },
      {
        status: 409,
        code: 'CONFLICT',
        message: '下書きがありません。公開版が更新されたか、下書きが破棄されています。',
      },
    ],
    ['absent item', 'missing-tool', { draftVersion: 1, expectedRevision: 0 }, MISSING],
  ];
  for (const [name, itemId, body, expected] of rows) {
    const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/' + itemId + '/publish', { body }));
    await expectRefusal(() => modules.publication.catalogDesignerPublish(ctx, itemId), expected, {
      tables: ['catalog_revisions', 'catalog_items', 'catalog_designer_drafts', 'catalog_owners', 'operations'],
    });
    void name;
  }
});

test('catalog designer restore rejects a malformed item id even when a publication exists', async () => {
  const itemId = 'BadRestore';
  await seedPublished(itemId);
  const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/' + itemId + '/restore', {
    body: { revision: 1, mode: 'draft' },
  }));
  await expectRefusal(() => modules.publication.catalogDesignerRestore(ctx, itemId), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'catalog_designer_drafts', 'operations'],
  });
});

test('catalog designer restore answers 404 when the item pointer is absent in either mode', async () => {
  const itemId = 'orphan-restore';
  await insertRevision(itemId, 1);
  const cases = [
    ['draft mode', { revision: 1, mode: 'draft' }],
    ['publish mode', { revision: 1, mode: 'publish', expectedRevision: 1 }],
  ];
  for (const [name, body] of cases) {
    const ctx = await contextFor('admin', requestFor('/api/v1/catalog-designer/' + itemId + '/restore', { body }));
    await expectRefusal(() => modules.publication.catalogDesignerRestore(ctx, itemId), MISSING, {
      tables: ['catalog_revisions', 'catalog_items', 'catalog_designer_drafts', 'operations'],
    });
    void name;
  }
});

test('catalog designer route refuses malformed item and revision segments before administration checks', async () => {
  const ctx = await contextFor('requester', requestFor('/api/v1/catalog-designer/Bad_Id', { method: 'GET' }));
  const url = new URL('http://127.0.0.1/api/v1/catalog-designer/Bad_Id');
  await expectRefusal(() => modules.publication.catalogDesignerRoute(ctx, url), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'operations'],
  });
  const revisionCtx = await contextFor('requester', requestFor(
    '/api/v1/catalog-designer/trial-laptop/revisions/abc', { method: 'GET' },
  ));
  const revisionUrl = new URL('http://127.0.0.1/api/v1/catalog-designer/trial-laptop/revisions/abc');
  await expectRefusal(() => modules.publication.catalogDesignerRoute(revisionCtx, revisionUrl), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Catalog reads and legacy requests
// ---------------------------------------------------------------------------

test('catalog read answers 404 for an unknown item', async () => {
  const ctx = await contextFor('requester', requestFor('/api/v1/catalog/missing-tool', { method: 'GET' }));
  await expectRefusal(() => modules.catalog.catalogRead(ctx, 'missing-tool'), MISSING, {
    tables: ['catalog_revisions', 'catalog_items', 'operations'],
  });
});

test('request read answers 404 for an unknown request without company context', async () => {
  const id = randomUUID();
  const ctx = await contextFor('admin', requestFor('/api/v1/requests/' + id, { method: 'GET' }), {
    company: null,
  });
  await expectRefusal(() => modules.catalog.requestRead(ctx, id), MISSING, {
    tables: ['catalog_requests', 'operations'],
  });
});

test('request read refuses the mail query on a legacy request', async () => {
  const id = randomUUID();
  const now = '2020-01-01T00:00:00.000Z';
  await db.batch([
    db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,version,content_version,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'pc-loan', 1, 'requester', 'manager', 'service-owner', 'manager', 1, 1, now, now,
    ),
    db.prepare(`INSERT INTO catalog_submissions(request_id,content_version,answers_json,submitted_at)
      VALUES (?,?,?,?)`).bind(
      id, 1, JSON.stringify({
        model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: 'Check',
      }), now,
    ),
  ]);
  const ctx = await contextFor('requester', requestFor('/api/v1/requests/' + id + '?mail=abc', { method: 'GET' }));
  await expectRefusal(() => modules.catalog.requestRead(ctx, id), MISSING, {
    tables: ['catalog_requests', 'catalog_submissions', 'operations'],
  });
});

test('request read answers 404 for a request hidden from the actor', async () => {
  const id = randomUUID();
  const now = '2020-01-01T00:00:00.000Z';
  await db.batch([
    db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,version,content_version,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'pc-loan', 1, 'requester', 'manager', 'service-owner', 'manager', 1, 1, now, now,
    ),
    db.prepare(`INSERT INTO catalog_submissions(request_id,content_version,answers_json,submitted_at)
      VALUES (?,?,?,?)`).bind(
      id, 1, JSON.stringify({
        model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: 'Check',
      }), now,
    ),
  ]);
  const ctx = await contextFor('platform-agent', requestFor('/api/v1/requests/' + id, { method: 'GET' }));
  await expectRefusal(() => modules.catalog.requestRead(ctx, id), MISSING, {
    tables: ['catalog_requests', 'catalog_submissions', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Directory
// ---------------------------------------------------------------------------

test('directory reads reject malformed identifiers even when a row exists', async () => {
  const userId = 'bad/user-id';
  const groupId = 'bad group id';
  const departmentId = 'bad/dept-id';
  await db.batch([
    db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
      VALUES (?,'urn:surf:local',?,?,'requester','IT',1,?)`).bind(
      userId, userId, 'Bad User', 'bad-user@example.test',
    ),
    db.prepare(`INSERT INTO support_groups(id,name,active) VALUES (?,?,1)`).bind(
      groupId, 'Bad Group Guard',
    ),
    db.prepare(`INSERT INTO departments(id,title,parent_id,head_user_id,version,created_at,updated_at)
      VALUES (?,?,NULL,NULL,1,'2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z')`).bind(
      departmentId, 'Bad Department Guard',
    ),
  ]);
  try {
    const adminRead = await contextFor('admin', requestFor('/api/v1/users/' + userId, { method: 'GET' }));
    await expectRefusal(() => modules.directory.userRead(adminRead, userId), MISSING, {
      tables: ['users', 'operations'],
    });
    const groupCtx = await contextFor('admin', requestFor('/api/v1/groups/' + groupId, { method: 'GET' }));
    await expectRefusal(() => modules.directory.groupRead(groupCtx, groupId,
      new URL('http://127.0.0.1/api/v1/groups/' + groupId)), MISSING, {
      tables: ['support_groups', 'users', 'operations'],
    });
    const deptCtx = await contextFor('admin', requestFor('/api/v1/departments/' + departmentId, { method: 'GET' }));
    await expectRefusal(() => modules.directory.departmentRead(deptCtx, departmentId), MISSING, {
      tables: ['departments', 'users', 'operations'],
    });
  } finally {
    await db.prepare('DELETE FROM support_groups WHERE id=?').bind(groupId).run().catch(() => {});
    await db.prepare('DELETE FROM departments WHERE id=?').bind(departmentId).run().catch(() => {});
  }
});

test('directory target identifiers that fail the format answer 404 in reads and updates', async () => {
  const cases = [
    ['user read', 'users', 'bad user', (ctx, id) => modules.directory.userRead(ctx, id)],
    ['user update', 'users', 'bad/user', (ctx, id) => modules.directory.userUpdate(ctx, id)],
    ['group read', 'groups', 'bad group', (ctx, id) => modules.directory.groupRead(ctx, id,
      new URL('http://127.0.0.1/api/v1/groups/' + encodeURIComponent(id)))],
    ['group update', 'groups', 'bad/group', (ctx, id) => modules.directory.groupUpdate(ctx, id)],
    ['department read', 'departments', 'bad dept', (ctx, id) => modules.directory.departmentRead(ctx, id)],
    ['department update', 'departments', 'bad/dept', (ctx, id) => modules.directory.departmentUpdate(ctx, id)],
  ];
  for (const [name, collection, id, run] of cases) {
    const body = collection === 'users' ? { name: 'Changed' }
      : collection === 'groups' ? { name: 'Changed' }
        : { parent_id: null };
    const method = collection === 'users' || collection === 'groups' || collection === 'departments' ? 'PATCH' : 'GET';
    const ctx = await contextFor('admin', requestFor('/api/v1/' + collection + '/' + id, {
      method: collection === 'users' && name === 'user read' ? 'GET' : method,
      body: name.endsWith('update') ? body : undefined,
    }));
    await expectRefusal(() => run(ctx, id), MISSING, {
      tables: ['users', 'support_groups', 'departments', 'operations'],
    });
    void name;
  }
});

test('me read answers 404 when the actor row is missing', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/me', { method: 'GET' }), {
    actor: { id: 'ghost-me', role: 'requester', name: 'Ghost', department: 'IT', authz_version: 1 },
  });
  await expectRefusal(() => modules.directory.meRead(ctx), MISSING, {
    tables: ['users', 'operations'],
  });
});

test('self profile update answers 404 when the actor row is missing', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/me/profile', {
    method: 'PATCH', body: { name: 'Ghost' },
  }), {
    actor: { id: 'ghost-profile', role: 'requester', name: 'Ghost', department: 'IT', authz_version: 1 },
  });
  await expectRefusal(() => modules.directory.meProfile(ctx), MISSING, {
    tables: ['users', 'operations'],
  });
});

test('user impact answers 404 for an absent user', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/users/missing-user/impact', { method: 'GET' }));
  await expectRefusal(() => modules.directory.userImpact(ctx, 'missing-user'), MISSING, {
    tables: ['users', 'catalog_requests', 'tickets', 'operations'],
  });
});

test('user update answers 404 for an absent user', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/users/missing-user', {
    method: 'PATCH', body: { name: 'Changed' },
  }));
  await expectRefusal(() => modules.directory.userUpdate(ctx, 'missing-user'), MISSING, {
    tables: ['users', 'operations'],
  });
});

test('user identity update answers 404 for an absent user', async () => {
  const company = companyWith({
    oidc: {
      issuer: 'https://idp.example.test/oidc',
      clientId: 'client',
      subjectClaim: 'sub',
      scopes: ['openid'],
      requireMfa: false,
      requireVerifiedEmail: false,
      clockSkewSeconds: 60,
      disableLocalLogin: false,
    },
  });
  const ctx = await contextFor('admin', requestFor('/api/v1/users/missing-user/identity', {
    method: 'PUT', body: { external_id: 'sub-new' },
  }), { company });
  await expectRefusal(() => modules.directory.userIdentityUpdate(ctx, 'missing-user'), MISSING, {
    tables: ['users', 'operations'],
  });
});

test('group impact answers 404 for an absent group', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/groups/missing-group/impact', { method: 'GET' }));
  await expectRefusal(() => modules.directory.groupImpact(ctx, 'missing-group'), MISSING, {
    tables: ['support_groups', 'catalog_requests', 'tickets', 'operations'],
  });
});

test('group read answers 404 for an absent group', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/groups/missing-group', { method: 'GET' }));
  await expectRefusal(() => modules.directory.groupRead(ctx, 'missing-group',
    new URL('http://127.0.0.1/api/v1/groups/missing-group')), MISSING, {
    tables: ['support_groups', 'users', 'operations'],
  });
});

test('group update answers 404 for an absent group', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/groups/missing-group', {
    method: 'PATCH', body: { name: 'Changed' },
  }));
  await expectRefusal(() => modules.directory.groupUpdate(ctx, 'missing-group'), MISSING, {
    tables: ['support_groups', 'operations'],
  });
});

test('department read answers 404 for an absent department', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/departments/missing-dept', { method: 'GET' }));
  await expectRefusal(() => modules.directory.departmentRead(ctx, 'missing-dept'), MISSING, {
    tables: ['departments', 'users', 'operations'],
  });
});

test('department update answers 404 for an absent department', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/departments/missing-dept', {
    method: 'PATCH', body: { parent_id: null },
  }));
  await expectRefusal(() => modules.directory.departmentUpdate(ctx, 'missing-dept'), MISSING, {
    tables: ['departments', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Fulfillment templates
// ---------------------------------------------------------------------------

test('fulfillment template read answers 404 for an absent item', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/fulfillment-templates/missing-tool', {
    method: 'GET',
  }));
  await expectRefusal(() => modules.fulfillment.fulfillmentTemplateRead(ctx, 'missing-tool'), MISSING, {
    tables: ['catalog_items', 'catalog_revisions', 'fulfillment_templates', 'operations'],
  });
});

test('fulfillment template save answers 404 for an absent item', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/fulfillment-templates/missing-tool', {
    method: 'PUT', body: { revision: 0, tasks: [] },
  }));
  await expectRefusal(() => modules.fulfillment.fulfillmentTemplateSave(ctx, 'missing-tool'), MISSING, {
    tables: ['catalog_items', 'catalog_revisions', 'fulfillment_templates', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Personal request drafts
// ---------------------------------------------------------------------------

test('personal draft list refuses query parameters without writing', async () => {
  const draftId = await insertPersonalDraft();
  const ctx = await contextFor('requester', requestFor('/api/v1/request-drafts?extra=1', { method: 'GET' }));
  const url = new URL('http://127.0.0.1/api/v1/request-drafts?extra=1');
  await expectRefusal(() => modules.personal.personalDrafts(ctx, ['request-drafts'], url), MISSING, {
    tables: ['surf_request_drafts', 'surf_draft_payloads', 'operations'],
  });
  void draftId;
});

test('personal draft access without a company answers 404', async () => {
  const ctx = await contextFor('requester', requestFor('/api/v1/request-drafts', { method: 'GET' }), {
    company: null,
  });
  const url = new URL('http://127.0.0.1/api/v1/request-drafts');
  await expectRefusal(() => modules.personal.personalDrafts(ctx, ['request-drafts'], url), MISSING, {
    tables: ['surf_request_drafts', 'surf_draft_payloads', 'operations'],
  });
});

test('personal draft path with an empty trailing segment answers 404', async () => {
  const draftId = await insertPersonalDraft();
  const ctx = await contextFor('requester', requestFor('/api/v1/request-drafts/' + draftId + '/', {
    method: 'GET',
  }));
  const url = new URL('http://127.0.0.1/api/v1/request-drafts/' + draftId + '/');
  await expectRefusal(
    () => modules.personal.personalDrafts(ctx, ['request-drafts', draftId, ''], url),
    MISSING,
    { tables: ['surf_request_drafts', 'surf_draft_payloads', 'operations'] },
  );
});

test('personal draft rejects an empty id even when a draft row has an empty id', async () => {
  await insertPersonalDraft({ id: '' });
  const ctx = await contextFor('requester', requestFor('/api/v1/request-drafts/', { method: 'GET' }));
  const url = new URL('http://127.0.0.1/api/v1/request-drafts/');
  await expectRefusal(
    () => modules.personal.personalDrafts(ctx, ['request-drafts', ''], url),
    MISSING,
    { tables: ['surf_request_drafts', 'surf_draft_payloads', 'operations'] },
  );
});

test('personal draft rejects a non-uuid id even when a draft row exists', async () => {
  const id = 'bad-personal-draft';
  await insertPersonalDraft({ id });
  const ctx = await contextFor('requester', requestFor('/api/v1/request-drafts/' + id, { method: 'GET' }));
  const url = new URL('http://127.0.0.1/api/v1/request-drafts/' + id);
  await expectRefusal(
    () => modules.personal.personalDrafts(ctx, ['request-drafts', id], url),
    MISSING,
    { tables: ['surf_request_drafts', 'surf_draft_payloads', 'operations'] },
  );
});

test('personal draft method mismatch answers 404', async () => {
  const draftId = await insertPersonalDraft();
  const ctx = await contextFor('requester', requestFor('/api/v1/request-drafts/' + draftId, {
    method: 'POST',
  }));
  const url = new URL('http://127.0.0.1/api/v1/request-drafts/' + draftId);
  await expectRefusal(
    () => modules.personal.personalDrafts(ctx, ['request-drafts', draftId], url),
    MISSING,
    { tables: ['surf_request_drafts', 'surf_draft_payloads', 'operations'] },
  );
});

test('personal draft with no matching policy answers 404', async () => {
  const draftId = await insertPersonalDraft();
  const ctx = await contextFor('requester', requestFor('/api/v1/request-drafts/' + draftId + '/discard', {
    method: 'POST', body: {},
  }), { company: companyWith({ requestDrafts: [] }) });
  const url = new URL('http://127.0.0.1/api/v1/request-drafts/' + draftId + '/discard');
  await expectRefusal(
    () => modules.personal.personalDrafts(ctx, ['request-drafts', draftId, 'discard'], url),
    MISSING,
    { tables: ['surf_request_drafts', 'surf_draft_payloads', 'surf_draft_operations', 'operations'] },
  );
});

test('personal draft refuses unsupported actions', async () => {
  const draftId = await insertPersonalDraft();
  const ctx = await contextFor('requester', requestFor('/api/v1/request-drafts/' + draftId + '/bogus', {
    method: 'POST', body: { revision: 1, answers: {} },
  }));
  const url = new URL('http://127.0.0.1/api/v1/request-drafts/' + draftId + '/bogus');
  await expectRefusal(
    () => modules.personal.personalDrafts(ctx, ['request-drafts', draftId, 'bogus'], url),
    MISSING,
    { tables: ['surf_request_drafts', 'surf_draft_payloads', 'surf_draft_operations', 'operations'] },
  );
});

// ---------------------------------------------------------------------------
// External request drafts
// ---------------------------------------------------------------------------

test('external draft intake refuses a path that has no entrypoint before creating', async () => {
  const request = externalRequest('/api/v1/external/unknown-path', {
    method: 'POST',
    body: {
      externalRef: 'ref-' + randomUUID().slice(0, 8),
      itemId: 'trial-laptop',
      revision: 1,
      recipientRef: 'r-001',
      answers: { device: 'model-A', delivery: '手渡し', start: '2029-01-03' },
    },
  });
  await expectRefusal(
    () => modules.requests.externalDrafts(db, baseCompany, request, randomUUID(), 'request-drafts'),
    MISSING,
    {
      tables: [
        'catalog_items', 'catalog_revisions', 'surf_request_drafts', 'surf_draft_payloads',
        'surf_draft_operations', 'operations',
      ],
    },
  );
});

test('external draft lookup refuses a malformed draft id', async () => {
  const id = 'bad-external-draft';
  await insertPersonalDraft({ id });
  const request = externalRequest('/api/v1/external/request-drafts/' + randomUUID(), { method: 'GET' });
  await expectRefusal(
    () => modules.requests.externalDrafts(db, baseCompany, request, randomUUID(), 'request-drafts', id),
    MISSING,
    {
      tables: [
        'catalog_items', 'catalog_revisions', 'surf_request_drafts', 'surf_draft_payloads',
        'surf_draft_operations', 'operations',
      ],
    },
  );
});

test('external catalog read refuses a query string without accepted parameters', async () => {
  const request = externalRequest('/api/v1/external/catalog-items/trial-laptop', {
    method: 'GET', search: '?&',
  });
  await expectRefusal(
    () => modules.requests.externalDrafts(db, baseCompany, request, randomUUID(), 'catalog-items', 'trial-laptop'),
    MISSING,
    {
      tables: ['catalog_items', 'catalog_revisions', 'catalog_designer_drafts', 'operations'],
    },
  );
});

test('external catalog read refuses a paused draft policy', async () => {
  const company = companyWith({
    requestDrafts: baseCompany.requestDrafts.map((policy) => ({ ...policy, mode: 'paused' })),
  });
  const request = externalRequest('/api/v1/external/catalog-items/trial-laptop', { method: 'GET' });
  await expectRefusal(
    () => modules.requests.externalDrafts(db, company, request, randomUUID(), 'catalog-items', 'trial-laptop'),
    MISSING,
    {
      tables: ['catalog_items', 'catalog_revisions', 'catalog_designer_drafts', 'operations'],
    },
  );
});

test('external catalog read refuses a publication without an extended form', async () => {
  const revision = 900;
  await insertRevision('trial-laptop', revision, {
    runtime: false, workflowRevision: 1, fields: DEFAULT_FIELDS,
  });
  await withCurrentRevision('trial-laptop', revision, async () => {
    const request = externalRequest('/api/v1/external/catalog-items/trial-laptop', { method: 'GET' });
    await expectRefusal(
      () => modules.requests.externalDrafts(db, baseCompany, request, randomUUID(), 'catalog-items', 'trial-laptop'),
      MISSING,
      {
        tables: ['catalog_items', 'catalog_revisions', 'catalog_designer_drafts', 'operations'],
      },
    );
  });
});

test('external draft creation answers 404 for an absent revision', async () => {
  const request = externalRequest('/api/v1/external/request-drafts', {
    method: 'POST',
    body: {
      externalRef: 'ref-' + randomUUID().slice(0, 8),
      itemId: 'trial-laptop',
      revision: 999,
      recipientRef: 'r-001',
      answers: { device: 'model-A', delivery: '手渡し', start: '2029-01-03' },
    },
  });
  await expectRefusal(
    () => modules.requests.externalDrafts(db, baseCompany, request, randomUUID(), 'request-drafts'),
    MISSING,
    {
      tables: [
        'catalog_items', 'catalog_revisions', 'surf_request_drafts', 'surf_draft_payloads',
        'surf_draft_operations', 'operations',
      ],
    },
  );
});

test('external catalog projection rejects forms without draft support', async () => {
  const revisions = [
    {
      revision: 101,
      fields: [
        { key: 'device', label: 'Device', type: 'text', required: false, maxLength: 120 },
        { key: 'start', label: 'Start', type: 'date', required: false },
        { key: 'delivery', label: 'Delivery', type: 'select', required: false, options: ['手渡し', '発送'] },
      ],
    },
    {
      revision: 102,
      fields: [
        { key: 'subject', label: 'Subject', type: 'text', required: true, maxLength: 120 },
        { key: 'device', label: 'Device', type: 'text', required: false, maxLength: 120 },
        { key: 'start', label: 'Start', type: 'date', required: false },
        { key: 'delivery', label: 'Delivery', type: 'select', required: false, options: ['手渡し', '発送'] },
        { key: 'reason', label: 'Reason', type: 'textarea', required: false, maxLength: 200, approvalOnly: true },
      ],
    },
  ];
  for (const entry of revisions) {
    await insertRevision('trial-laptop', entry.revision, { fields: entry.fields });
    await withCurrentRevision('trial-laptop', entry.revision, async () => {
      const request = externalRequest('/api/v1/external/catalog-items/trial-laptop', { method: 'GET' });
      await expectRefusal(
        () => modules.requests.externalDrafts(db, baseCompany, request, randomUUID(), 'catalog-items', 'trial-laptop'),
        MISSING,
        {
          tables: ['catalog_items', 'catalog_revisions', 'catalog_designer_drafts', 'operations'],
        },
      );
    });
  }
});

test('external catalog projection rejects policy fields missing from the form', async () => {
  const revision = 103;
  await insertRevision('trial-laptop', revision, {
    fields: [
      { key: 'subject', label: 'Subject', type: 'text', required: true, maxLength: 120 },
      { key: 'device', label: 'Device', type: 'text', required: false, maxLength: 120 },
    ],
  });
  await withCurrentRevision('trial-laptop', revision, async () => {
    const request = externalRequest('/api/v1/external/catalog-items/trial-laptop', { method: 'GET' });
    await expectRefusal(
      () => modules.requests.externalDrafts(db, baseCompany, request, randomUUID(), 'catalog-items', 'trial-laptop'),
      MISSING,
      {
        tables: ['catalog_items', 'catalog_revisions', 'catalog_designer_drafts', 'operations'],
      },
    );
  });
});

test('external catalog projection rejects policy fields with the wrong shape', async () => {
  const revisions = [
    {
      revision: 104,
      fields: [
        { key: 'subject', label: 'Subject', type: 'text', required: true, maxLength: 120 },
        { key: 'device', label: 'Device', type: 'text', required: false, maxLength: 120 },
        { key: 'start', label: 'Start', type: 'date', required: false },
        { key: 'delivery', label: 'Delivery', type: 'text', required: false, maxLength: 120 },
      ],
    },
    {
      revision: 105,
      fields: [
        { key: 'subject', label: 'Subject', type: 'text', required: true, maxLength: 120 },
        {
          key: 'device', label: 'Device', type: 'text', required: false, maxLength: 120,
          visibleWhen: { field: 'subject', operator: 'notEmpty' },
        },
        { key: 'start', label: 'Start', type: 'date', required: false },
        { key: 'delivery', label: 'Delivery', type: 'select', required: false, options: ['手渡し', '発送'] },
      ],
    },
  ];
  for (const entry of revisions) {
    await insertRevision('trial-laptop', entry.revision, { fields: entry.fields });
    await withCurrentRevision('trial-laptop', entry.revision, async () => {
      const request = externalRequest('/api/v1/external/catalog-items/trial-laptop', { method: 'GET' });
      await expectRefusal(
        () => modules.requests.externalDrafts(db, baseCompany, request, randomUUID(), 'catalog-items', 'trial-laptop'),
        MISSING,
        {
          tables: ['catalog_items', 'catalog_revisions', 'catalog_designer_drafts', 'operations'],
        },
      );
    });
  }
});

// ---------------------------------------------------------------------------
// Request read holds
// ---------------------------------------------------------------------------

test('read review decision answers 404 without a company client list', async () => {
  const id = randomUUID();
  const ctx = await contextFor('admin', requestFor('/api/v1/requests/' + id + '/read-review', {
    method: 'POST', body: { client: 'c', revision: 'r', decision: 'bogus' },
  }), { company: null });
  await expectRefusal(() => modules.holds.decideReadReview(ctx, id), MISSING, {
    tables: ['surf_request_read_holds', 'surf_request_read_releases', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Workflow runtime
// ---------------------------------------------------------------------------

async function createRuntimeRequest() {
  const ctx = await contextFor('requester', requestFor('/api/v1/requests', { body: {} }));
  const response = await modules.runtime.runtimeRequestCreate(ctx, {
    itemId: 'trial-laptop', revision: 1, answers: TRIAL_ANSWERS,
  });
  assert.equal(response.status, 201, await response.clone().text());
  const data = await response.json();
  return data.targetId;
}

test('approval delegation cancel rejects a malformed delegation id even when the row exists', async () => {
  const id = 'bad-delegation-id';
  const event = randomUUID();
  const now = '2020-01-01T00:00:00.000Z';
  await db.batch([
    db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,?,?,?,?,?,?,?,?)`).bind(
      event, 'manager', randomUUID(), 'catalog.delegation.create', id, 'a'.repeat(64),
      randomUUID(), now, '{}',
    ),
    db.prepare(`INSERT INTO catalog_approval_delegations
      (id,delegator_id,delegate_id,starts_at,ends_at,reason,state,version,created_at,updated_at,event_id)
      VALUES (?,?,?,?,?,?,'active',1,?,?,?)`).bind(
      id, 'manager', 'agent', '2030-01-01T00:00:00.000Z', '2030-01-02T00:00:00.000Z',
      'Seeded', now, now, event,
    ),
  ]);
  const ctx = await contextFor('admin', requestFor('/api/v1/approval-delegations/' + id + '/cancel', {
    method: 'POST', body: { version: 1, reason: '' },
  }));
  await expectRefusal(() => modules.runtime.approvalDelegationCancel(ctx, id), MISSING, {
    tables: ['catalog_approval_delegations', 'operations'],
  });
});

test('request route assignment answers 404 without company context', async () => {
  const id = randomUUID();
  const ctx = await contextFor('admin', requestFor('/api/v1/requests/' + id + '/route', {
    method: 'POST', body: {},
  }), { company: null });
  await expectRefusal(() => modules.runtime.assignManager(ctx, id), MISSING, {
    tables: ['catalog_requests', 'surf_manager_queue', 'operations'],
  });
});

test('held request read answers 404 for an unknown queue entry', async () => {
  const id = randomUUID();
  const ctx = await contextFor('admin', requestFor('/api/v1/requests/' + id, { method: 'GET' }));
  await expectRefusal(() => modules.runtime.heldRequestRead(ctx, id), MISSING, {
    tables: ['surf_manager_queue', 'catalog_requests', 'operations'],
  });
});

test('runtime request action refuses a request still in routing', async () => {
  const id = await createRuntimeRequest();
  await db.prepare("UPDATE catalog_requests SET workflow_state='routing' WHERE id=?").bind(id).run();
  const ctx = await contextFor('requester', requestFor('/api/v1/requests/' + id + '/decision', {
    method: 'POST', body: { version: 1, decision: 'approve', reason: '' },
  }));
  await expectRefusal(() => modules.runtime.runtimeRequestAction(ctx, id, 'decision'), MISSING, {
    tables: ['catalog_requests', 'catalog_submissions', 'operations'],
  });
});

test('runtime request create rejects a legacy revision as not found', async () => {
  const ctx = await contextFor('requester', requestFor('/api/v1/requests', { body: {} }));
  await expectRefusal(
    () => modules.runtime.runtimeRequestCreate(ctx, {
      itemId: 'pc-loan', revision: 1, answers: {
        model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: 'Check',
      },
    }),
    MISSING,
    { tables: ['catalog_requests', 'catalog_submissions', 'operations'] },
  );
});

test('runtime request create answers 404 for an absent item revision', async () => {
  const ctx = await contextFor('requester', requestFor('/api/v1/requests', { body: {} }));
  await expectRefusal(
    () => modules.runtime.runtimeRequestCreate(ctx, {
      itemId: 'missing-tool', revision: 1, answers: {},
    }),
    MISSING,
    { tables: ['catalog_requests', 'catalog_submissions', 'operations'] },
  );
});

test('runtime request read answers 404 for an unknown request', async () => {
  const id = randomUUID();
  const ctx = await contextFor('admin', requestFor('/api/v1/requests/' + id, { method: 'GET' }));
  await expectRefusal(() => modules.runtime.runtimeRequestRead(ctx, id), MISSING, {
    tables: ['catalog_requests', 'catalog_submissions', 'operations'],
  });
});

test('runtime request read refuses a request still in routing', async () => {
  const id = await createRuntimeRequest();
  await db.prepare("UPDATE catalog_requests SET workflow_state='routing' WHERE id=?").bind(id).run();
  const ctx = await contextFor('requester', requestFor('/api/v1/requests/' + id, { method: 'GET' }));
  await expectRefusal(() => modules.runtime.runtimeRequestRead(ctx, id), MISSING, {
    tables: ['catalog_requests', 'catalog_submissions', 'operations'],
  });
});

/** The same database, with the actor deactivated right after a statement or batch that matches. */
function deactivateAfter(userId, pattern) {
  let done = false;
  const deactivate = async (sql) => {
    if (done || !pattern.test(sql)) return;
    done = true;
    await db.prepare('UPDATE users SET active=0 WHERE id=?').bind(userId).run();
  };
  const wrap = (sql, inner) => ({
    sql,
    inner,
    bind: (...values) => wrap(sql, inner.bind(...values)),
    async first(...args) { const row = await inner.first(...args); await deactivate(sql); return row; },
    async all() { const rows = await inner.all(); await deactivate(sql); return rows; },
    run: () => inner.run(),
  });
  return {
    used: () => done,
    db: {
      prepare: (sql) => wrap(sql, db.prepare(sql)),
      async batch(statements) {
        const rows = await db.batch(statements.map((entry) => entry.inner));
        await deactivate(statements.map((entry) => entry.sql).join('\n'));
        return rows;
      },
    },
  };
}

async function refusedAfterDeactivation(pattern, read) {
  const change = deactivateAfter('requester', pattern);
  try {
    await expectRefusal(() => read(change.db), MISSING);
    assert.equal(change.used(), true, 'the account changed between the two reads');
  } finally {
    await db.prepare("UPDATE users SET active=1 WHERE id='requester'").run();
  }
}

test('a request read is refused when the reader is deactivated between its two reads', async () => {
  const created = await modules.catalog.requestCreate(await contextFor('requester', requestFor('/api/v1/requests', {
    body: {
      itemId: 'pc-loan',
      revision: 1,
      answers: { model: 'Windows ノート', startDate: '2099-02-01', pickup: '東京本社', reason: 'Check' },
    },
  })));
  assert.equal(created.status, 201, await created.clone().text());
  const { targetId } = await created.json();
  const read = async (dbOverride) => modules.catalog.requestRead(await contextFor(
    'requester', requestFor('/api/v1/requests/' + targetId, { method: 'GET' }), { dbOverride },
  ), targetId);
  assert.equal((await read(db)).status, 200);
  await refusedAfterDeactivation(/catalog_submissions s/, read);
});

test('a waiting request read is refused when the reader is deactivated before its form is read', async () => {
  const id = randomUUID();
  const event = randomUUID();
  const now = '2020-01-01T00:00:00.000Z';
  await db.batch([
    db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,'requester',?,'catalog.submit',?,?,?,?,'{}')`).bind(event, randomUUID(), id, 'a'.repeat(64), randomUUID(), now),
    db.prepare(`INSERT INTO surf_manager_queue
      (id,item_id,catalog_revision,requester_id,answers_json,created_at,updated_at,submit_event)
      VALUES (?,'trial-laptop',1,'requester',?,?,?,?)`).bind(id, JSON.stringify(TRIAL_ANSWERS), now, now, event),
  ]);
  const read = async (dbOverride) => modules.runtime.heldRequestRead(await contextFor(
    'requester', requestFor('/api/v1/requests/' + id, { method: 'GET' }), { dbOverride },
  ), id);
  assert.equal((await read(db)).status, 200);
  await refusedAfterDeactivation(/surf_manager_queue/, read);
});
