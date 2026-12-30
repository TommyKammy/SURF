import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';
import { signChatEvent } from '../local/chat-signature.mjs';
import { additionalForms } from '../local/phase3-catalog.mjs';

const root = new URL('../', import.meta.url);
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const digestOf = (company, value) => sha256(company + ':' + value);

export const IDS = Object.freeze({
  ticket: 'c0000000-0000-4000-8000-000000000001',
  ticketResolved: 'c0000000-0000-4000-8000-000000000004',
  ticketClosed: 'c0000000-0000-4000-8000-000000000005',
  platformTicket: 'c0000000-0000-4000-8000-000000000006',
  article: 'b0000000-0000-4000-8000-000000000001',
  asset: 'daea0000-0000-4000-8000-000000000001',
  license: 'd0000000-0000-4000-8000-000000000003',
  genericUuid: 'a0000000-0000-4000-8000-000000000001',
});

export const KEYS = Object.freeze({
  scim: 's'.repeat(32),
  scimExpired: 'e'.repeat(32),
  scheduler: 'surf_job_v1_' + '1'.repeat(64),
  schedulerExpired: 'surf_job_v1_' + '2'.repeat(64),
  monitor: 'surf_mon_v1_' + '3'.repeat(64),
  monitorExpired: 'surf_mon_v1_' + '4'.repeat(64),
  report: '5'.repeat(64),
  reportExpired: '6'.repeat(64),
  external: 'surf_ext_v1_' + '7'.repeat(64),
  externalExpired: 'surf_ext_v1_' + '8'.repeat(64),
  externalNarrow: 'surf_ext_v1_' + '9'.repeat(64),
  delegated: 'surf_ext_v1_' + 'a'.repeat(64),
  chat: 'chat-secret-' + randomUUID(),
});

export async function loadEntrypoints() {
  const built = await build({
    entryPoints: [new URL('src/entrypoints.ts', root).pathname],
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64');
  return import(url);
}

export function requestViaHttp(origin, method, path, headers = {}, body, agent) {
  return new Promise((resolve, reject) => {
    const url = new URL(origin + path);
    const next = { ...headers };
    if (body !== undefined) next['content-length'] = Buffer.byteLength(body);
    const request = http.request(url, { method, headers: next, ...(agent ? { agent } : {}) }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    request.on('error', reject);
    if (body !== undefined) request.end(body);
    else request.end();
  });
}

export async function mapPool(items, limit, worker) {
  let index = 0;
  const results = new Array(items.length);
  async function run() {
    for (;;) {
      const at = index++;
      if (at >= items.length) return;
      results[at] = await worker(items[at], at);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}

export async function deleteTestRows(app, table, where = '1=1', ...args) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error('invalid table');
  const triggers = (await app.db.prepare(
    "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name=? ORDER BY name",
  ).bind(table).all()).results;
  for (const trigger of triggers) {
    await app.db.prepare(`DROP TRIGGER "${trigger.name.replaceAll('"', '""')}"`).run();
  }
  try {
    await app.db.prepare(`DELETE FROM "${table}" WHERE ${where}`).bind(...args).run();
  } finally {
    for (const trigger of triggers) {
      if (trigger.sql) await app.db.prepare(trigger.sql).run().catch(() => {});
    }
  }
}

// Clear only the rolling authentication-failure windows so repeated role
// checks observe the authentication result instead of the rate-limit state.
export async function resetAuthFailures(world, auth) {
  const app = world.companyApp;
  if (auth === 'scim-key') {
    await deleteTestRows(app, 'access_events', "action = 'scim.auth'");
  } else if (auth === 'scheduler-key') {
    await deleteTestRows(app, 'access_events', "action = 'scheduler.auth'");
  } else if (auth === 'monitor-key') {
    await deleteTestRows(app, 'access_events', "action = 'monitor.auth'");
  } else if (auth === 'report-key') {
    await deleteTestRows(app, 'access_events', "action = 'external' AND reason_code IN ('CLIENT_INVALID','CLIENT_LIMIT')");
  } else if (auth === 'external-key') {
    await deleteTestRows(app, 'surf_case_reads', "result IN ('CLIENT_INVALID','CLIENT_LIMIT')");
    await deleteTestRows(app, 'surf_proposal_access', "result IN ('CLIENT_INVALID','CLIENT_LIMIT')");
    await deleteTestRows(app, 'surf_draft_access', "result IN ('CLIENT_INVALID','CLIENT_LIMIT')");
  }
}

export async function snapshotTables(app, excluded) {
  const tables = (await app.db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
  ).all()).results.map((row) => row.name).filter((name) => !excluded.has(name));
  const snapshot = {};
  for (const name of tables) {
    const rows = (await app.db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all()).results
      .map((row) => JSON.stringify(row)).sort();
    snapshot[name] = { count: rows.length, hash: sha256(rows.join('\n')) };
  }
  return snapshot;
}

// Tables excluded from the business-data watch. Audit records and
// authentication/session state are written by refusals and sign-in flows.
// Business and permission state stays watched (including surf_case_viewers).
export const WATCH_EXCLUSIONS = Object.freeze({
  audit: Object.freeze({
    reason: 'Append-only access, admission and read receipts written by refusals and exported views.',
    tables: Object.freeze([
      'access_events',
      'governance_access_events',
      'surf_case_admissions',
      'surf_case_reads',
      'surf_proposal_access',
      'surf_draft_access',
      'surf_report_reads',
    ]),
  }),
  auth: Object.freeze({
    reason: 'Sign-in sessions, OIDC/IdP state, assertions and SCIM request counters maintained by authentication.',
    tables: Object.freeze([
      'local_sessions',
      'surf_oidc_sessions',
      'surf_oidc_states',
      'integration_idp_sessions',
      'integration_idp_assertions',
      'surf_scim_requests',
    ]),
  }),
  business: Object.freeze({
    reason: 'Business or permission state excluded only when it is not supposed to change; these stay watched.',
    tables: Object.freeze([]),
    watched: Object.freeze([
      'surf_case_viewers',
    ]),
  }),
});

export const EXCLUDED_TABLES = new Set([
  ...WATCH_EXCLUSIONS.audit.tables,
  ...WATCH_EXCLUSIONS.auth.tables,
]);

const r2Buckets = new WeakMap();

export async function snapshotR2(app) {
  let bucket = r2Buckets.get(app);
  if (!bucket) {
    bucket = await app.mf.getR2Bucket('ATTACHMENTS');
    r2Buckets.set(app, bucket);
  }
  const objects = [];
  let cursor;
  do {
    const page = await bucket.list(cursor ? { cursor } : {});
    for (const item of page.objects) {
      objects.push({ key: item.key, size: item.size, etag: item.etag ?? item.httpEtag });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return objects.sort((left, right) => left.key.localeCompare(right.key));
}

async function setupOidcStub() {
  const stub = { server: null, issuer: '' };
  stub.server = createServer((req, res) => {
    if (req.url === '/oidc/.well-known/openid-configuration') {
      res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
      res.end(JSON.stringify({
        issuer: stub.issuer,
        authorization_endpoint: stub.issuer + '/authorize',
        token_endpoint: stub.issuer + '/token',
        jwks_uri: stub.issuer + '/jwks',
        end_session_endpoint: stub.issuer + '/logout',
      }));
      return;
    }
    res.writeHead(404, { connection: 'close' });
    res.end();
  });
  await new Promise((resolve) => stub.server.listen(0, '127.0.0.1', resolve));
  stub.issuer = `http://127.0.0.1:${stub.server.address().port}/oidc`;
  return stub;
}

export function companyConfigFor(oidcIssuer) {
  const companyId = 'alpha';
  const future = Date.now() + 86_400_000;
  const past = Date.now() - 86_400_000;
  const externalGrant = {
    company: companyId, client: 'monitor', source: 'monitor', purpose: 'monitoring',
    enabled: true, mode: 'machine', coverage: 'group',
    scopes: ['incident.read', 'request.read', 'proposal.create', 'proposal.read', 'catalog.read', 'draft.create', 'draft.read'],
    groups: ['helpdesk'], expiresAt: future,
  };
  const narrowGrant = {
    company: companyId, client: 'readonly', source: 'monitor', purpose: 'monitoring',
    enabled: true, mode: 'machine', coverage: 'group',
    scopes: ['incident.read'], groups: ['helpdesk'], expiresAt: future,
  };
  const delegatedGrant = {
    company: companyId, client: 'lookup-requester', source: 'monitor', purpose: 'monitoring',
    enabled: true, mode: 'delegated', viewerId: 'requester', coverage: 'group',
    scopes: ['incident.read', 'request.read'], groups: ['helpdesk'], expiresAt: future,
  };
  return {
    id: companyId, mode: 'demo', intake: true, proposals: 'open', channelDemo: true,
    contractorDemo: true, approvers: ['manager'], managerAlternates: [],
    entraLinks: { 'ext-agent': 'agent' },
    proxies: { admin: ['requester'], agent: ['requester'] },
    catalogProxies: { admin: ['requester'], agent: ['requester'] },
    caseClients: [
      { grant: externalGrant, perMinute: 600, keys: [
        { digest: digestOf(companyId, KEYS.external), expiresAt: future },
        { digest: digestOf(companyId, KEYS.externalExpired), expiresAt: past },
      ] },
      { grant: narrowGrant, perMinute: 600, keys: [
        { digest: digestOf(companyId, KEYS.externalNarrow), expiresAt: future },
      ] },
      { grant: delegatedGrant, perMinute: 600, keys: [
        { digest: digestOf(companyId, KEYS.delegated), expiresAt: future },
      ] },
    ],
    requestDrafts: [{
      client: 'monitor', itemId: 'trial-laptop', mode: 'open',
      fields: ['device', 'delivery', 'start'],
      recipients: [{ ref: 'r-001', userId: 'requester', department: '総務' }],
    }],
    reportClients: [{
      company: companyId, id: 'report-a', perMinute: 600,
      digest: digestOf(companyId, KEYS.report), expiresAt: future,
      previous: { digest: digestOf(companyId, KEYS.reportExpired), expiresAt: past },
    }],
    scim: {
      provider: 'scim', perMinute: 600, linkOidc: false,
      keys: [
        { digest: digestOf(companyId, KEYS.scim), expiresAt: future },
        { digest: digestOf(companyId, KEYS.scimExpired), expiresAt: past },
      ],
    },
    scheduler: { keys: [
      { digest: digestOf(companyId, KEYS.scheduler), expiresAt: future },
      { digest: digestOf(companyId, KEYS.schedulerExpired), expiresAt: past },
    ] },
    monitor: { keys: [
      { digest: digestOf(companyId, KEYS.monitor), expiresAt: future },
      { digest: digestOf(companyId, KEYS.monitorExpired), expiresAt: past },
    ] },
    oidc: {
      provider: 'okta', issuer: oidcIssuer, clientId: 'client-1',
      subjectClaim: 'sub', scopes: ['openid', 'profile', 'email'],
      requireMfa: false, requireVerifiedEmail: false, clockSkewSeconds: 60,
      disableLocalLogin: false,
    },
  };
}

async function insertBaseUsers(app) {
  await app.db.batch([
    app.db.prepare(`INSERT OR IGNORE INTO users(id,issuer,subject,name,role,department) VALUES
      ('other','urn:surf:local','other','別の依頼者','requester','総務'),
      ('auditor','urn:surf:local','auditor','監査担当','agent','IT'),
      ('grant-target','urn:surf:local','grant-target','付与対象','agent','IT'),
      ('revoke-target','urn:surf:local','revoke-target','取消対象','agent','IT')`),
    app.db.prepare(`INSERT OR IGNORE INTO catalog_managers(user_id,approver_id) VALUES
      ('other','manager')`),
  ]);
}

async function grantAuditor(app, userId, expiresAt = new Date(Date.now() + 86_400_000)) {
  const event = randomUUID();
  const at = new Date();
  await app.db.batch([
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,?,?,?,?,?,?,?,'{}')`).bind(
      event, 'admin', randomUUID(), 'governance.auditor_grant', userId,
      'a'.repeat(64), randomUUID(), at.toISOString()),
    app.db.prepare(`INSERT INTO governance_auditor_grants
      (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(
      randomUUID(), userId, 'admin', at.toISOString(), expiresAt.toISOString(),
      '1970-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z', 'entrypoint role test', event,
      at.toISOString()),
  ]);
}

export async function createWorld() {
  const oidcStub = await setupOidcStub();
  const companyApp = await start({ company: companyConfigFor(oidcStub.issuer) });
  const devApp = await start({ chatSigningSecret: KEYS.chat });
  const keepAlive = new http.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 64 });
  const companyOrigin = companyApp.url.origin;
  const devOrigin = devApp.url.origin;
  await Promise.all([insertBaseUsers(companyApp), insertBaseUsers(devApp)]);
  await Promise.all([
    grantAuditor(companyApp, 'auditor'),
    grantAuditor(devApp, 'auditor'),
    grantAuditor(companyApp, 'revoke-target'),
  ]);

  async function login(persona, app = 'company') {
    const origin = app === 'dev' ? devOrigin : companyOrigin;
    const response = await fetch(origin + '/api/v1/local/login', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ persona }), redirect: 'manual',
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers.get('set-cookie').split(';')[0];
  }

  const personas = {
    owner: 'requester',
    other: 'other',
    agent: 'agent',
    outsider: 'platform-agent',
    approver: 'manager',
    admin: 'admin',
    auditor: 'auditor',
  };
  const companyCookies = Object.fromEntries(await Promise.all(
    Object.entries(personas).map(async ([person, id]) => [person, await login(id, 'company')]),
  ));
  const devCookies = Object.fromEntries(await Promise.all(
    Object.entries(personas).map(async ([person, id]) => [person, await login(id, 'dev')]),
  ));
  const cookies = { company: companyCookies, dev: devCookies };
  const userIds = { ...personas };

  const ids = { ...IDS };
  const world = {
    companyApp, devApp, companyOrigin, devOrigin, cookies, userIds, personas, ids,
    oidcStub, keepAlive,
    async close() {
      keepAlive.destroy();
      await companyApp.mf.dispose();
      await devApp.mf.dispose();
      await new Promise((resolve) => oidcStub.server.close(resolve));
    },
    async api(person, method, path, { body, rawBody, headers = {}, app = 'company' } = {}) {
      const origin = app === 'dev' ? devOrigin : companyOrigin;
      const nextHeaders = { ...headers };
      if (person) nextHeaders.cookie = app === 'dev' ? devCookies[person] : companyCookies[person];
      if (method !== 'GET' && method !== 'HEAD') {
        nextHeaders.origin = origin;
        nextHeaders['idempotency-key'] ??= randomUUID();
      }
      let payload = rawBody;
      if (body !== undefined) {
        nextHeaders['content-type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      return requestViaHttp(origin, method, path, nextHeaders, payload, keepAlive);
    },
    async login(person, app = 'company') {
      return login(personas[person] ?? person, app);
    },
  };

  async function fixtureOk(promise, label, status = null) {
    const response = await promise;
    if (status === null ? response.status >= 400 : response.status !== status) {
      throw new Error(`${label}: ${response.status} ${response.text}`);
    }
    let data = null;
    try { data = JSON.parse(response.text); } catch { /* not JSON */ }
    return { response, data };
  }

  // Publish the trial-laptop catalog item and create shared fixtures through
  // the same HTTP behavior the test suite exercises.
  const form = additionalForms().find((item) => item.itemId === 'trial-laptop');
  assert.ok(form, 'trial-laptop form exists');
  const createdCatalog = await fixtureOk(world.api('admin', 'POST', '/api/v1/catalog-designer', { body: form }), 'catalog create', 201);
  await fixtureOk(world.api('admin', 'POST', '/api/v1/catalog-designer/trial-laptop/publish', {
    body: { draftVersion: createdCatalog.data.draft.version, expectedRevision: 0 },
  }), 'catalog publish', 200);

  const draftCreated = await fixtureOk(world.api(null, 'POST', '/api/v1/external/request-drafts', {
    headers: { authorization: 'Bearer ' + KEYS.external },
    body: {
      externalRef: 'fixture-draft-1', itemId: 'trial-laptop', revision: 1, recipientRef: 'r-001',
      answers: { device: 'model-A', delivery: '手渡し' },
    },
  }), 'request draft create', 201);
  ids.requestDraft = draftCreated.data.id;

  const requestAnswers = {
    model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: '監査確認',
  };
  const requestCreated = await fixtureOk(world.api('owner', 'POST', '/api/v1/requests', {
    body: { itemId: 'pc-loan', revision: 1, answers: requestAnswers },
  }), 'request create', 201);
  ids.request = requestCreated.data.targetId;

  const returnedCreated = await fixtureOk(world.api('owner', 'POST', '/api/v1/requests', {
    body: { itemId: 'pc-loan', revision: 1, answers: requestAnswers },
  }), 'returned request create', 201);
  ids.requestReturned = returnedCreated.data.targetId;
  await fixtureOk(world.api('approver', 'POST', `/api/v1/requests/${ids.requestReturned}/decision`, {
    body: { version: 1, decision: 'return', reason: 'fixture' },
  }), 'return request', 200);

  const attachmentTicket = await fixtureOk(world.api('admin', 'POST', `/api/v1/tickets/${ids.ticket}/attachments?filename=fixture.txt&visibility=public`, {
    rawBody: 'fixture', headers: { 'content-type': 'text/plain' },
  }), 'ticket attachment', 201);
  ids.ticketAttachment = attachmentTicket.data.attachment?.id ?? attachmentTicket.data.id;
  const attachmentRequest = await fixtureOk(world.api('admin', 'POST', `/api/v1/requests/${ids.request}/attachments?filename=fixture.txt&visibility=public`, {
    rawBody: 'fixture', headers: { 'content-type': 'text/plain' },
  }), 'request attachment', 201);
  ids.requestAttachment = attachmentRequest.data.attachment?.id ?? attachmentRequest.data.id;

  const contract = await fixtureOk(world.api('admin', 'POST', `/api/v1/assets/${ids.asset}/contracts`, {
    body: { kind: 'warranty', name: 'fixture contract', contact: 'vendor', expiresOn: '2028-01-01' },
  }), 'contract create', 201);
  ids.contract = contract.data.contractId ?? contract.data.contract?.id ?? contract.data.id;

  const asset2 = await fixtureOk(world.api('admin', 'POST', '/api/v1/assets', {
    body: { assetTag: 'FIXTURE-2', name: 'fixture asset 2', category: 'device', status: 'in_stock', groupId: 'helpdesk' },
  }), 'asset2 create', 201);
  ids.asset2 = asset2.data.targetId ?? asset2.data.id;
  await fixtureOk(world.api('admin', 'POST', `/api/v1/assets/${ids.asset}/relations`, {
    body: { targetId: ids.asset2, type: 'depends_on' },
  }), 'asset relation');

  const policyBody = '第一条 テスト\n';
  const policyBytes = Buffer.from(policyBody);
  const policy = await fixtureOk(world.api('admin', 'POST', '/api/v1/policies', {
    body: {
      code: 'ROLE-FIXTURE-1', edition: '第1版', title: '役割試験規程', owner: '総務',
      effective: '2026-01-01', classification: 'internal', audience: 'company',
      reviewer: 'agent', ai: false, external: false, reply: false,
      filename: 'reg.txt', bytes: policyBytes.toString('base64'),
    },
  }), 'policy create', 200);
  ids.policy = policy.data.targetId;
  await fixtureOk(world.api('agent', 'POST', `/api/v1/policies/${ids.policy}/decision`, {
    body: {
      outcome: 'approved', reason: '', sha256: sha256(policyBytes), bodySha256: sha256(policyBody),
    },
  }), 'policy approve', 200);

  ids.reply = 'f0000000-0000-4000-8000-000000000001';
  await companyApp.db.batch([
    companyApp.db.prepare(`INSERT OR IGNORE INTO surf_incidents(ticket_id,state,since,matrix,impact,urgency)
      VALUES (?, 'open', ?, '{}', 2, 2)`).bind(ids.ticket, new Date().toISOString()),
    companyApp.db.prepare(`INSERT OR IGNORE INTO surf_incidents(ticket_id,state,since,matrix,impact,urgency)
      VALUES (?, 'open', ?, '{}', 2, 2)`).bind(ids.platformTicket, new Date().toISOString()),
    companyApp.db.prepare(`INSERT OR IGNORE INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      VALUES (?,?, 'agent','public','fixture reply',?)`).bind(ids.reply, ids.ticket, new Date().toISOString()),
    companyApp.db.prepare(`INSERT OR IGNORE INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,created_at,updated_at,kind)
      VALUES (?, 'requester','fixture merge target','fixture','other',1,1,'open','helpdesk','agent','',?,?,'incident')`)
      .bind('c0000000-0000-4000-8000-000000000007', new Date().toISOString(), new Date().toISOString()),
  ]);
  ids.ticket2 = 'c0000000-0000-4000-8000-000000000007';

  const proposal = await fixtureOk(world.api(null, 'POST', '/api/v1/external/incident-proposals', {
    headers: { authorization: 'Bearer ' + KEYS.external },
    body: {
      externalRef: 'fixture-proposal-1', title: 'fixture proposal', description: 'fixture description',
      impact: 2, urgency: 2, topic: 'network', intakeVersion: '1',
    },
  }), 'proposal create', 201);
  ids.proposal = proposal.data.id;

  const articleDraft = await fixtureOk(world.api('agent', 'POST', '/api/v1/desk/article-drafts', {
    body: {
      title: 'fixture draft', category: 'IT', body: 'fixture body',
      visibility: 'company', policyLinks: [],
    },
  }), 'article draft', 201);
  ids.articleDraft = articleDraft.data.targetId ?? articleDraft.data.draft?.id ?? articleDraft.data.id;
  await companyApp.db.prepare(`UPDATE article_drafts SET reviewer_id='admin', status='in_review',
    submitted_at=? WHERE id=?`).bind(new Date().toISOString(), ids.articleDraft).run();

  const draftPolicyBody = '第一条 下書き\n';
  const draftPolicyBytes = Buffer.from(draftPolicyBody);
  const draftPolicy = await fixtureOk(world.api('admin', 'POST', '/api/v1/policies', {
    body: {
      code: 'ROLE-DRAFT-2', edition: '第1版', title: '役割試験下書き規程', owner: '総務',
      effective: '2026-01-01', classification: 'internal', audience: 'company',
      reviewer: 'agent', ai: false, external: false, reply: false,
      filename: 'draft.txt', bytes: draftPolicyBytes.toString('base64'),
    },
  }), 'draft policy', 200);
  ids.policyDraft = draftPolicy.data.targetId;
  ids.policyDraftBody = draftPolicyBody;
  ids.policyDraftBytes = draftPolicyBytes;

  const template = await fixtureOk(world.api('agent', 'POST', '/api/v1/reply-templates', {
    body: { scope: 'group', groupId: 'helpdesk', title: 'fixture template', body: 'fixture body' },
  }), 'reply template', 201);
  ids.replyTemplate = template.data.targetId ?? template.data.template?.id ?? template.data.id;

  const outage = await fixtureOk(world.api('admin', 'POST', '/api/v1/outages', {
    body: {
      title: 'fixture outage', symptoms: 'symptoms', workaround: '', published: true,
      groupId: 'helpdesk', category: 'network', sourceTicketId: ids.ticket,
    },
  }), 'outage', 201);
  ids.outage = outage.data.targetId ?? outage.data.id;

  const now = new Date();
  const future = new Date(now.getTime() + 86_400_000).toISOString();
  const futureEnd = new Date(now.getTime() + 172_800_000).toISOString();
  const schedule = await fixtureOk(world.api('admin', 'POST', '/api/v1/schedules', {
    body: {
      name: 'fixture schedule', kind: 'recurring', title: 'fixture', description: '',
      category: 'other', ticketKind: 'request', impact: 2, urgency: 2, groupId: 'helpdesk',
      active: true, frequency: 'daily', every: 1, time: '09:00', startsOn: '2026-01-01',
      skipIfOpen: true, source: 'manual', leadDays: 1,
    },
  }), 'schedule create', 201);
  ids.schedule = schedule.data.targetId ?? schedule.data.id;

  const absence = await fixtureOk(world.api('admin', 'POST', '/api/v1/absences', {
    body: {
      userId: 'agent', standInId: 'platform-agent',
      startsAt: future, endsAt: futureEnd, reason: 'fixture', handover: false,
    },
  }), 'absence create', 201);
  ids.absence = absence.data.targetId ?? absence.data.id;

  const change = await fixtureOk(world.api('agent', 'POST', '/api/v1/changes', {
    body: {
      title: 'fixture change', purpose: 'test', impact: 'test', risk: 'low',
      implementationPlan: 'plan', testPlan: 'test', backoutPlan: 'backout',
      plannedStart: future, plannedEnd: futureEnd, ticketId: ids.ticket, assetIds: [ids.asset],
      ownerId: 'agent', approverId: 'admin', reviewerId: 'service-owner',
      reason: 'fixture',
    },
  }), 'change create', 201);
  ids.change = change.data.targetId;

  const workJob = await fixtureOk(world.api('admin', 'POST', `/api/v1/tickets/${ids.ticket}/work-jobs`, {
    body: { kind: 'local_notice', summary: 'fixture job ' + randomUUID(), payload: {} },
  }), 'work job create', 201);
  ids.workJob = workJob.data.job?.id ?? workJob.data.targetId;

  const review = await fixtureOk(world.api('admin', 'POST', '/api/v1/governance/reviews', {
    body: {
      title: 'fixture review', periodFrom: '2026-01-01T00:00:00.000Z',
      periodTo: '2026-02-01T00:00:00.000Z', supervisorId: 'agent',
    },
  }), 'review create', 201);
  ids.review = review.data.review?.id ?? review.data.targetId;

  ids.seat = (await companyApp.db.prepare(
    "SELECT id FROM saas_license_assignments WHERE license_id = ? ORDER BY id LIMIT 1",
  ).bind(ids.license).first()).id;
  const license = await companyApp.db.prepare('SELECT id FROM saas_licenses WHERE id = ?').bind(ids.license).first();
  ids.delivery = ids.genericUuid;
  ids.eventId = 'ticket-created:' + ids.ticket;

  await companyApp.db.batch([
    companyApp.db.prepare(`INSERT OR IGNORE INTO restore_reports
      (id,backup_id,label,status,generated_at,restored_at,source_created_at,format_version,schema_version,target_path,
       manifest_sha256,payload_sha256,source_tree_sha256,summary_json,counts_json,attachments_json,acl_json,
       search_json,history_json,checks_json,report_json,created_at)
      VALUES (?,?,'fixture','verified',?,?,?,1,1,'/tmp',?,?,?,'{}','{}','{}','{}','{}','{}','[]','{}',?)`).bind(
      ids.genericUuid, 'fixture-backup', now.toISOString(), now.toISOString(), now.toISOString(),
      'a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64), now.toISOString()),
    companyApp.db.prepare(`INSERT OR IGNORE INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
      VALUES (?, 'ticket.created','ticket',?, 'requester','{}',?,?)`).bind(
      'ticket-created:' + ids.ticket, ids.ticket, 'fixture-event:' + randomUUID(), now.toISOString()),
    companyApp.db.prepare(`INSERT OR IGNORE INTO delivery_messages
      (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,target_label,
       dedupe_key,status,attempts,next_attempt_at,created_at,updated_at)
      VALUES (?,?, 'email','requester','佐藤 美咲','requester@example.test','s','b','ticket',?,'label',?,'failed',1,?,?,?)`).bind(
      ids.delivery, 'ticket-created:' + ids.ticket, ids.ticket, 'fixture-msg:' + randomUUID(),
      now.toISOString(), now.toISOString(), now.toISOString()),
  ]);
  const campaign = await fixtureOk(world.api('admin', 'POST', '/api/v1/asset-review/open', {
    body: { title: 'fixture campaign' },
  }), 'asset review campaign', 200);
  ids.campaign = campaign.data.targetId;
  await companyApp.db.prepare(`UPDATE surf_counts SET closed=?, closed_by=(
    SELECT event_id FROM operations WHERE action='inventory.open' ORDER BY rowid DESC LIMIT 1
  ) WHERE id=?`).bind(new Date().toISOString(), ids.campaign).run();

  const job = await fixtureOk(world.api('admin', 'POST', '/api/v1/integrations/okta/jobs', {
    app: 'dev',
    body: {
      operationKey: 'fixture-job-' + randomUUID(), kind: 'asset.sync',
      payload: { externalId: 'fixture-1', assetTag: 'FIXTURE-SYNC', name: 'fixture sync' },
    },
  }), 'integration job', 201);
  ids.integrationJob = job.data.job?.id ?? job.data.id;
  await devApp.db.prepare("UPDATE integration_jobs SET state = 'failed' WHERE id = ?").bind(ids.integrationJob).run();

  // Stable held route request and change fixtures for denied-role checks.
  const savedManager = (await companyApp.db.prepare(
    "SELECT manager_id FROM users WHERE id='requester'").first())?.manager_id ?? null;
  await companyApp.db.prepare("UPDATE users SET manager_id=NULL WHERE id='requester'").run();
  const held = await fixtureOk(world.api('owner', 'POST', '/api/v1/requests', {
    body: {
      itemId: 'trial-laptop', revision: 1,
      answers: { subject: '佐藤 美咲', phone: '000-1111', device: 'model-B', start: '2029-01-03', delivery: '手渡し' },
    },
  }), 'held route request', 201);
  await companyApp.db.prepare("UPDATE users SET manager_id=? WHERE id='requester'")
    .bind(savedManager).run();
  ids.heldRoute = held.data.targetId;

  const changeFor = async (title) => {
    const created = await fixtureOk(world.api('agent', 'POST', '/api/v1/changes', {
      body: {
        title, purpose: 'fixture', impact: 'fixture', risk: 'low',
        implementationPlan: 'plan', testPlan: 'test', backoutPlan: 'backout',
        plannedStart: future, plannedEnd: futureEnd, ticketId: ids.ticket, assetIds: [ids.asset],
        ownerId: 'agent', approverId: 'admin', reviewerId: 'service-owner', reason: 'fixture',
      },
    }), 'change fixture ' + title, 201);
    return created.data.targetId;
  };
  ids.changeReview = await changeFor('fixture review change');
  await companyApp.db.prepare(
    "UPDATE changes SET state='review', version=2 WHERE id=?").bind(ids.changeReview).run();
  ids.changeCompleted = await changeFor('fixture completed change');
  await companyApp.db.prepare(
    "UPDATE changes SET state='completed', version=6, reviewer_id='admin' WHERE id=?")
    .bind(ids.changeCompleted).run();

  ids.licensesExists = Boolean(license);
  ids.contractId = ids.contract;
  ids.deliveryId = ids.delivery;
  return world;
}
