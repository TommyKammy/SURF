import assert from 'node:assert/strict';
import { createHash, createHmac, createSign, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

if (typeof crypto.subtle.timingSafeEqual !== 'function') {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', {
    value(left, right) {
      const a = new Uint8Array(left);
      const b = new Uint8Array(right);
      if (a.length !== b.length) return false;
      let diff = 0;
      for (let index = 0; index < a.length; index += 1) diff |= a[index] ^ b[index];
      return diff === 0;
    },
  });
}

const root = fileURLToPath(new URL('../', import.meta.url));
const OIDC_ISSUER = 'https://idp.example.test/oidc';
const OIDC_CLIENT = 'oidc-guard-client';
const SCIM_ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const SCIM_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const SCIM_PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const FAR_FUTURE = 4_102_444_800;
const FAR_PAST = 1;
const PATCH_TITLE = {
  schemas: [SCIM_PATCH],
  Operations: [{ op: 'replace', path: 'title', value: 'Updated title' }],
};

const digestOf = (company, token) => createHash('sha256').update(`${company}:${token}`).digest('hex');
const digestText = (value) => createHash('sha256').update(value).digest('hex');
const sqlText = (value) => `'${String(value).replaceAll("'", "''")}'`;
const short = () => randomUUID().slice(0, 8);

const SCIM_TOKEN = 'scim-guard-' + randomBytes(24).toString('hex');
const SCHEDULER_TOKEN = 'surf_job_v1_' + randomBytes(32).toString('hex');
const MONITOR_TOKEN = 'surf_mon_v1_' + randomBytes(32).toString('hex');
const CASE_TOKEN = 'surf_ext_v1_' + randomBytes(32).toString('hex');
const CHAT_SECRET = 'chat-guard-secret-' + randomBytes(24).toString('hex');

let app;
let db;
let bindings;
let baseCompany;
let directEnv;
let worker;
let api;
let keyPair;
let keyId;

async function loadModules() {
  const result = await build({
    stdin: {
      contents: `
        export { pairViewer } from './src/case-viewers.ts';
        export { teamsCases, inbound } from './src/channel-demo.ts';
        export { companyGate } from './src/company.ts';
        export { entraSync } from './src/entra-sync.ts';
        export { externalCases } from './src/external-cases.ts';
        export { chatEventRoute } from './src/integrations/chat.ts';
        export { integrationConnectionUpdate } from './src/integrations/dashboard.ts';
        export { idpExchange, idpReadSession } from './src/integrations/idp.ts';
        export { scimSync } from './src/integrations/scim.ts';
        export { requireConnection } from './src/integrations/shared.ts';
        export { integrationJobCreate, integrationJobRetry } from './src/integrations/workforce.ts';
        export { monitoringRoute } from './src/monitoring.ts';
        export { oidcRoute, oidcLogout } from './src/oidc.ts';
        export { restoreReportRead } from './src/restore-report.ts';
        export { scheduledRoute } from './src/scheduled.ts';
        export { scimRoute } from './src/scim.ts';
        export { inboundEmail } from './src/integrations/email.ts';
      `,
      resolveDir: root,
      sourcefile: 'guard-entry.ts',
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'es2023',
    write: false,
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64');
  return import(url);
}

before(async () => {
  keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  keyId = 'guard-kid';
  const expiresAt = Date.now() + 86_400_000;
  app = await start({
    environment: 'development',
    company: {
      id: 'alpha',
      mode: 'demo',
      intake: true,
      channelDemo: true,
      proposals: 'open',
      scheduler: { keys: [{ digest: digestOf('alpha', SCHEDULER_TOKEN), expiresAt }] },
      monitor: { keys: [{ digest: digestOf('alpha', MONITOR_TOKEN), expiresAt }] },
      scim: {
        provider: 'scim',
        perMinute: 600,
        linkOidc: false,
        allowReactivation: true,
        keys: [{ digest: digestOf('alpha', SCIM_TOKEN), expiresAt }],
      },
      oidc: {
        provider: 'okta',
        issuer: OIDC_ISSUER,
        clientId: OIDC_CLIENT,
        clientSecret: 'oidc-guard-secret',
        subjectClaim: 'sub',
        scopes: ['openid', 'profile', 'email'],
        requireMfa: false,
        requireVerifiedEmail: false,
        clockSkewSeconds: 60,
        disableLocalLogin: false,
      },
      caseClients: [{
        grant: {
          company: 'alpha',
          client: 'guard-client',
          source: 'guard-source',
          purpose: 'monitoring',
          enabled: true,
          mode: 'machine',
          coverage: 'group',
          groups: ['helpdesk'],
          scopes: ['incident.read'],
          expiresAt,
        },
        perMinute: 600,
        keys: [{ digest: digestOf('alpha', CASE_TOKEN), expiresAt }],
      }],
    },
  });
  db = app.db;
  bindings = await app.mf.getBindings();
  baseCompany = JSON.parse(bindings.SURF_COMPANY);
  directEnv = {
    ...bindings,
    DB: await app.mf.getD1Database('DB'),
    ATTACHMENTS: await app.mf.getR2Bucket('ATTACHMENTS'),
    SURF_ENVIRONMENT: 'development',
  };
  worker = (await import(pathToFileURL(join(root, 'dist/index.js')).href)).default;
  api = await loadModules();
  await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES ('oidc-guard-user',?,?, 'OIDC Guard','requester','IT',1,'oidc-guard@example.test')`)
    .bind(OIDC_ISSUER, 'sub-oidc-guard').run();
});

after(async () => {
  if (app) await app.mf.dispose().catch(() => {});
});

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

async function tableSnapshot(tables) {
  const result = {};
  for (const table of tables) {
    const { results } = await db.prepare(`SELECT * FROM "${table}"`).all();
    result[table] = results.map((row) => JSON.stringify(row)).sort().join('\n');
  }
  return result;
}

async function expectReject(action, expected, tables = []) {
  const before = tables.length ? await tableSnapshot(tables) : null;
  let error;
  let result;
  try {
    result = await action();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, `expected rejection, received ${result?.status ?? String(result)}`);
  assert.equal(error.status, expected.status, String(error));
  assert.equal(error.code, expected.code, String(error));
  if (expected.message !== undefined) assert.equal(error.message, expected.message, String(error));
  if (before) assert.deepEqual(await tableSnapshot(tables), before, 'rejected request changed tables');
  return error;
}

async function expectScimReject(action, expected, tables = []) {
  const before = tables.length ? await tableSnapshot(tables) : null;
  let response;
  try {
    response = await action();
  } catch (error) {
    assert.fail(`expected SCIM response, threw ${error}`);
  }
  const text = await response.text();
  assert.equal(response.status, expected.status, `${response.status} ${text.slice(0, 300)}`);
  assert.equal(response.headers.get('content-type'), 'application/scim+json; charset=utf-8');
  const body = JSON.parse(text);
  assert.deepEqual(body.schemas, [SCIM_ERROR]);
  assert.equal(body.status, String(expected.status));
  assert.equal(body.detail, expected.detail);
  if (before) assert.deepEqual(await tableSnapshot(tables), before, 'rejected request changed tables');
  return response;
}

async function actorRow(id) {
  const row = await db.prepare(
    'SELECT id,role,name,department,authz_version FROM users WHERE id=? AND active=1',
  ).bind(id).first();
  assert.ok(row, `active actor ${id}`);
  return row;
}

const directSessions = new Map();
async function directSession(userId) {
  if (!directSessions.has(userId)) {
    const token = randomBytes(32).toString('hex');
    await db.prepare('INSERT INTO local_sessions(token,user_id,expires_at) VALUES (?,?,?)')
      .bind(token, userId, FAR_FUTURE).run();
    directSessions.set(userId, token);
  }
  return directSessions.get(userId);
}

async function contextFor(actorId, path, {
  method = 'GET', body, company = baseCompany, headers = {}, dbOverride, sessionToken,
} = {}) {
  const actor = await actorRow(actorId);
  const session = sessionToken ?? await directSession(actorId);
  const requestHeaders = new Headers(headers);
  if (body !== undefined && !requestHeaders.has('content-type')) {
    requestHeaders.set('content-type', 'application/json');
  }
  if (method !== 'GET' && method !== 'HEAD' && !requestHeaders.has('idempotency-key')) {
    requestHeaders.set('idempotency-key', randomUUID());
  }
  const request = new Request('http://127.0.0.1' + path, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    db: dbOverride ?? db,
    actor,
    request,
    correlation: randomUUID(),
    session,
    company,
  };
}

function scimRequest(method, pathname, body) {
  const headers = { accept: 'application/scim+json', authorization: 'Bearer ' + SCIM_TOKEN };
  if (body !== undefined) headers['content-type'] = 'application/scim+json';
  return new Request('http://127.0.0.1' + pathname, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function scimCall(company, method, pathname, body, correlation = randomUUID()) {
  const request = scimRequest(method, pathname, body);
  const url = new URL(request.url);
  return api.scimRoute(request, db, company, url, correlation, undefined, false);
}

async function insertScimUser(overrides = {}) {
  const suffix = short();
  const scimId = overrides.scimId ?? randomUUID();
  const userId = overrides.userId ?? randomUUID();
  const userName = overrides.userName ?? `scim-${suffix}@example.test`;
  const email = overrides.email ?? userName;
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES (?,?,?,?,?,?,?,?)`).bind(
    userId, 'urn:surf:scim:alpha', overrides.subject ?? `sub-${suffix}`,
    overrides.name ?? 'SCIM Guard', overrides.role ?? 'requester', 'IT',
    overrides.active ?? 1, email,
  ).run();
  await db.prepare(`INSERT INTO surf_scim_users
    (id,user_id,user_name,external_id,given_name,family_name,formatted_name,
     employee_number,manager_ref,created_at,updated_at,deleted_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    scimId, userId, userName, overrides.externalId ?? null, 'Guard', 'User',
    'Guard User', null, null, now, now, overrides.deletedAt ?? null,
  ).run();
  return { id: scimId, userId, userName, email, now };
}

async function insertScimGroup(overrides = {}) {
  const id = overrides.id ?? randomUUID();
  const displayName = overrides.displayName ?? `guard-group-${short()}`;
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO surf_scim_groups
    (id,display_name,external_id,created_at,updated_at) VALUES (?,?,?,?,?)`)
    .bind(id, displayName, null, now, now).run();
  return { id, displayName };
}

function scimUserBody(userName, email, title = 'Guard title') {
  return {
    schemas: [SCIM_USER],
    userName,
    name: { givenName: 'Guard', familyName: 'User' },
    displayName: 'Guard User',
    emails: [{ value: email, type: 'work', primary: true }],
    active: true,
    title,
  };
}

function insertTicketFixture({
  id = randomUUID(), requester = 'requester', group = 'helpdesk', assignee = 'agent',
  status = 'open', kind = 'incident', number = 9000 + Math.floor(Math.random() * 1000),
  title = 'Guard fixture ticket',
} = {}) {
  const now = new Date().toISOString();
  return db.batch([
    db.prepare(`INSERT INTO tickets
      (number,id,requester_id,title,description,category,impact,urgency,status,group_id,
       assignee_id,tags,created_at,updated_at,kind,version)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`).bind(
      number, id, requester, title, 'guard fixture', 'other', 2, 2, status, group,
      assignee, '', now, now, kind,
    ),
    db.prepare(`INSERT INTO surf_incidents(ticket_id,state,since) VALUES (?,?,?)`)
      .bind(id, status === 'closed' ? 'closed' : status === 'resolved' ? 'resolved' : 'open', now),
  ]).then(() => ({ id, number }));
}

// ---------------------------------------------------------------------------
// Case viewer pairing
// ---------------------------------------------------------------------------

test('case viewer pairing rejects a missing company', async () => {
  const ctx = {
    db,
    actor: await actorRow('requester'),
    request: new Request('http://127.0.0.1/api/v1/case-viewers', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }),
    correlation: randomUUID(),
    session: 'unused',
    company: undefined,
  };
  await expectReject(() => api.pairViewer(ctx), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  });
});

test('case viewer pairing rejects a chat context before reading the body', async () => {
  const company = {
    ...baseCompany,
    mode: 'demo',
    caseClients: [{
      grant: { mode: 'delegated', client: 'delegated-client', viewerId: 'requester', enabled: true },
    }],
  };
  const ctx = {
    db,
    actor: await actorRow('requester'),
    request: new Request('http://127.0.0.1/api/v1/case-viewers', { method: 'POST', body: '{}' }),
    correlation: randomUUID(),
    session: 'unused',
    company,
    chat: { source: 'slack', address: '@requester.slack.mock' },
  };
  await expectReject(() => api.pairViewer(ctx), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  });
});

// ---------------------------------------------------------------------------
// Channel demo routes
// ---------------------------------------------------------------------------

test('teams cases are hidden without intake', async () => {
  const ctx = await contextFor('requester', '/api/v1/teams-cases', {
    company: { ...baseCompany, intake: false, channelDemo: true },
  });
  await expectReject(() => api.teamsCases(ctx), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['access_events', 'operations', 'tickets']);
});

test('teams cases are hidden without channel demo', async () => {
  const ctx = await contextFor('requester', '/api/v1/teams-cases', {
    company: { ...baseCompany, intake: true, channelDemo: false },
  });
  await expectReject(() => api.teamsCases(ctx), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['access_events', 'operations', 'tickets']);
});

test('channel inbound case reply requires intake', async () => {
  const ticket = await insertTicketFixture({ requester: 'requester' });
  const ctx = await contextFor('requester', '/api/v1/channel-replies', {
    method: 'POST',
    company: { ...baseCompany, intake: false, channelDemo: true },
  });
  const body = {
    channel: 'teams', channelCompany: 'alpha', messageId: 'msg-' + short(),
    inReplyTo: `case:${ticket.id}:1`,
  };
  await expectReject(() => api.inbound(ctx, body, true), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['access_events', 'operations', 'surf_channel_messages']);
});

test('channel inbound case reply requires a UUID-shaped case id', async () => {
  const malformedId = 'malformed-case-' + short();
  await insertTicketFixture({ id: malformedId, requester: 'requester' });
  const ctx = await contextFor('requester', '/api/v1/channel-replies', {
    method: 'POST', company: { ...baseCompany, intake: true, channelDemo: true },
  });
  const body = {
    channel: 'teams', channelCompany: 'alpha', messageId: 'msg-' + short(),
    inReplyTo: `case:${malformedId}:1`,
  };
  await expectReject(() => api.inbound(ctx, body, true), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['access_events', 'operations', 'surf_channel_messages']);
});

test('channel inbound case reply requires a positive version', async () => {
  const ticket = await insertTicketFixture({ requester: 'requester' });
  const ctx = await contextFor('requester', '/api/v1/channel-replies', {
    method: 'POST', company: { ...baseCompany, intake: true, channelDemo: true },
  });
  const body = {
    channel: 'teams', channelCompany: 'alpha', messageId: 'msg-' + short(),
    inReplyTo: `case:${ticket.id}:01`,
  };
  await expectReject(() => api.inbound(ctx, body, true), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['access_events', 'operations', 'surf_channel_messages']);
});

test('channel inbound case reply rejects extra path segments', async () => {
  const ticket = await insertTicketFixture({ requester: 'requester' });
  const ctx = await contextFor('requester', '/api/v1/channel-replies', {
    method: 'POST', company: { ...baseCompany, intake: true, channelDemo: true },
  });
  const body = {
    channel: 'teams', channelCompany: 'alpha', messageId: 'msg-' + short(),
    inReplyTo: `case:${ticket.id}:1:extra`,
  };
  await expectReject(() => api.inbound(ctx, body, true), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['access_events', 'operations', 'surf_channel_messages']);
});

// ---------------------------------------------------------------------------
// Company route gates
// ---------------------------------------------------------------------------

test('company gate hides scheduled paths without a scheduler', async () => {
  await expectReject(() => api.companyGate(db, {
    ...baseCompany, scheduler: undefined,
  }, '/api/v1/scheduled/sla-alerts'), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['surf_company']);
});

test('company gate hides monitoring status without a monitor', async () => {
  await expectReject(() => api.companyGate(db, {
    ...baseCompany, monitor: undefined,
  }, '/api/v1/monitoring/status'), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['surf_company']);
});

test('company gate hides SCIM paths without SCIM configuration', async () => {
  await expectReject(() => api.companyGate(db, {
    ...baseCompany, scim: undefined,
  }, '/api/v1/scim/v2/Users'), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['surf_company']);
});

// ---------------------------------------------------------------------------
// Directory sync and external case lookup
// ---------------------------------------------------------------------------

test('entra sync is hidden without linked identities', async () => {
  const ctx = await contextFor('admin', '/api/v1/directory-sync/entra', {
    method: 'POST',
    body: { company: 'alpha', revision: 1, users: [], dryRun: true },
    company: { ...baseCompany, entraLinks: {} },
  });
  await expectReject(() => api.entraSync(ctx), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['access_events', 'operations', 'users']);
});

test('external case single lookup rejects a malformed identifier before search checks', async () => {
  const request = new Request('http://127.0.0.1/api/v1/external/incidents?limit=1', {
    method: 'GET',
    headers: { authorization: 'Bearer ' + CASE_TOKEN },
  });
  await expectReject(() => api.externalCases(
    db, baseCompany, request, randomUUID(), 'incident', 'not-a-uuid',
  ), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['operations', 'tickets']);
});

// ---------------------------------------------------------------------------
// Index-level policy OCR and external intake gates
// ---------------------------------------------------------------------------

test('policy OCR serves only GET and HEAD', async () => {
  let calls = 0;
  const stub = {
    async fetch() {
      calls += 1;
      return new Response('forwarded', { status: 200 });
    },
  };
  const env = { ...directEnv, POLICY_OCR_ASSETS: stub };
  const request = new Request('http://127.0.0.1/policy-ocr/guide.txt', { method: 'POST' });
  const response = await worker.fetch(request, env, {});
  assert.equal(response.status, 404);
  assert.equal(await response.text(), '');
  assert.equal(calls, 0);
});

test('policy OCR is hidden without an assets binding', async () => {
  const env = { ...directEnv, POLICY_OCR_ASSETS: undefined };
  const request = new Request('http://127.0.0.1/policy-ocr/guide.txt', { method: 'GET' });
  const response = await worker.fetch(request, env, {});
  assert.equal(response.status, 404);
  assert.equal(await response.text(), '');
});

test('proposal intake is hidden when company intake is disabled', async () => {
  const company = { ...baseCompany, intake: false, proposals: 'open' };
  const env = { ...directEnv, SURF_COMPANY: JSON.stringify(company) };
  const before = await tableSnapshot(['surf_incident_proposals', 'surf_proposal_access', 'operations']);
  const response = await worker.fetch(
    new Request('http://127.0.0.1/api/v1/external/incident-proposals'), env, {},
  );
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.equal(body.code, 'NOT_FOUND');
  assert.equal(body.message, '対象を表示できません。');
  assert.deepEqual(await tableSnapshot(['surf_incident_proposals', 'surf_proposal_access', 'operations']), before);
});

test('draft intake is hidden when no draft policy is configured', async () => {
  const company = { ...baseCompany, requestDrafts: [] };
  const env = { ...directEnv, SURF_COMPANY: JSON.stringify(company) };
  const before = await tableSnapshot(['surf_request_drafts', 'surf_draft_access', 'operations']);
  const response = await worker.fetch(
    new Request('http://127.0.0.1/api/v1/external/request-drafts'), env, {},
  );
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.equal(body.code, 'NOT_FOUND');
  assert.equal(body.message, '対象を表示できません。');
  assert.deepEqual(await tableSnapshot(['surf_request_drafts', 'surf_draft_access', 'operations']), before);
});

test('paths outside the API prefix return a fixed not-found body', async () => {
  const before = await tableSnapshot(['access_events', 'operations']);
  const response = await worker.fetch(
    new Request('http://127.0.0.1/not-an-api-path'), directEnv, {},
  );
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.deepEqual(body, { code: 'NOT_FOUND' });
  assert.deepEqual(await tableSnapshot(['access_events', 'operations']), before);
});

// ---------------------------------------------------------------------------
// Signed chat events
// ---------------------------------------------------------------------------

function chatSignature(secret, source, stamp, raw) {
  const derived = createHmac('sha256', secret).update(`surf-chat:${source}`).digest();
  return 'v0=' + createHmac('sha256', derived).update(`v0:${stamp}:${raw}`).digest('hex');
}

test('chat webhook requires a numeric timestamp even with a matching signature', async () => {
  const raw = JSON.stringify({ type: 'url_verification', challenge: 'guard-challenge' });
  const stamp = 'not-a-timestamp';
  const request = new Request('http://127.0.0.1/api/v1/integrations/slack/events', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-slack-request-timestamp': stamp,
      'x-slack-signature': chatSignature(CHAT_SECRET, 'slack', stamp, raw),
    },
    body: raw,
  });
  await expectReject(() => api.chatEventRoute(
    request, { CHAT_SIGNING_SECRET: CHAT_SECRET }, db, new URL(request.url), randomUUID(),
  ), {
    status: 401, code: 'CHAT_SIGNATURE_INVALID', message: '署名を確認できません。',
  }, ['access_events', 'operations', 'integration_inbound_messages']);
});

test('chat webhook requires a signature header', async () => {
  const raw = JSON.stringify({ type: 'url_verification', challenge: 'guard-challenge' });
  const stamp = String(Math.floor(Date.now() / 1000));
  const request = new Request('http://127.0.0.1/api/v1/integrations/slack/events', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-slack-request-timestamp': stamp,
    },
    body: raw,
  });
  await expectReject(() => api.chatEventRoute(
    request, { CHAT_SIGNING_SECRET: CHAT_SECRET }, db, new URL(request.url), randomUUID(),
  ), {
    status: 401, code: 'CHAT_SIGNATURE_INVALID', message: '署名を確認できません。',
  }, ['access_events', 'operations', 'integration_inbound_messages']);
});

// ---------------------------------------------------------------------------
// Integration dashboard and shared connection lookup
// ---------------------------------------------------------------------------

test('integration connection update rejects an unknown source before updating', async () => {
  const rogue = 'rogue-' + short();
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO integration_connections
    (source,kind,display_name,mode,status,capabilities,note,version,updated_at)
    VALUES (?,?,?,?,?,?,?,1,?)`).bind(
    rogue, 'workforce', 'Rogue source', 'local_mock', 'available', '[]', '', now,
  ).run();
  try {
    const ctx = await contextFor('admin', `/api/v1/integrations/connections/${rogue}`, {
      method: 'PATCH', body: { status: 'disabled' },
    });
    await expectReject(() => api.integrationConnectionUpdate(ctx, rogue), {
      status: 404, code: 'INTEGRATION_NOT_FOUND', message: '連携先を表示できません。',
    }, ['integration_connections', 'operations']);
  } finally {
    await db.prepare('DELETE FROM integration_connections WHERE source=?').bind(rogue).run();
  }
});

test('integration connection update rejects a missing connection row', async () => {
  const absentDb = {
    prepare(sql) {
      if (sql.includes('SELECT source,status,version FROM integration_connections WHERE source = ?')) {
        return {
          bind() { return this; },
          async first() { return null; },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
      }
      return db.prepare(sql);
    },
    batch: (statements) => db.batch(statements),
  };
  const ctx = await contextFor('admin', '/api/v1/integrations/connections/okta', {
    method: 'PATCH', body: { status: 'disabled' }, dbOverride: absentDb,
  });
  await expectReject(() => api.integrationConnectionUpdate(ctx, 'okta'), {
    status: 404, code: 'INTEGRATION_NOT_FOUND', message: '連携先を表示できません。',
  });
});

test('shared connection lookup rejects an unknown source', async () => {
  const source = 'missing-source-' + short();
  await expectReject(() => api.requireConnection(db, source), {
    status: 404, code: 'INTEGRATION_NOT_FOUND', message: '連携先を表示できません。',
  }, ['integration_connections']);
});

test('integration scim sync rejects a non-SCIM source', async () => {
  const ctx = await contextFor('admin', '/api/v1/integrations/scim/email/sync', {
    method: 'POST',
    body: {
      dryRun: true,
      users: [{ externalId: 'ext-' + short(), email: `sync-${short()}@example.test`, name: 'Sync User' }],
    },
  });
  await expectReject(() => api.scimSync(ctx, 'email'), {
    status: 404, code: 'INTEGRATION_NOT_FOUND', message: '連携先を表示できません。',
  }, ['integration_sync_runs', 'operations', 'integration_external_ids']);
});

test('integration job creation rejects a source that cannot create jobs', async () => {
  const ctx = await contextFor('admin', '/api/v1/integrations/jobs', {
    method: 'POST',
    body: {
      operationKey: 'guard-' + short(),
      kind: 'user.provision',
      payload: { localUserId: 'requester' },
    },
  });
  await expectReject(() => api.integrationJobCreate(ctx, 'email'), {
    status: 404, code: 'INTEGRATION_NOT_FOUND', message: '連携先を表示できません。',
  }, ['integration_jobs', 'integration_job_events', 'operations']);
});

test('integration job retry rejects a missing job', async () => {
  const id = randomUUID();
  const ctx = await contextFor('admin', `/api/v1/integrations/jobs/${id}/retry`, {
    method: 'POST', body: {},
  });
  await expectReject(() => api.integrationJobRetry(ctx, id), {
    status: 404, code: 'NOT_FOUND', message: 'ジョブを表示できません。',
  }, ['integration_jobs', 'integration_job_events', 'operations']);
});

// ---------------------------------------------------------------------------
// Mock IdP assertion exchange and sessions
// ---------------------------------------------------------------------------

async function insertAssertion(overrides = {}) {
  const suffix = short();
  const assertion = overrides.assertion ?? `assertion-${suffix}`;
  const id = digestText(assertion);
  const now = new Date().toISOString();
  const row = {
    id,
    issuer: 'urn:surf:local:idp',
    subject: `subject-${suffix}`,
    audience: 'surf-local',
    nonce: `nonce-${suffix}`,
    redirect_uri: 'http://localhost:8794/callback',
    email: `idp-${suffix}@example.test`,
    display_name: 'IdP Guard',
    expires_at: FAR_FUTURE,
    consumed_at: null,
    created_at: now,
    ...overrides,
  };
  await db.prepare(`INSERT INTO integration_idp_assertions
    (id,issuer,subject,audience,nonce,redirect_uri,email,display_name,expires_at,consumed_at,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(
    row.id, row.issuer, row.subject, row.audience, row.nonce, row.redirect_uri, row.email,
    row.display_name, row.expires_at, row.consumed_at, row.created_at,
  ).run();
  return { assertion, row };
}

function idpExchangeRequest(body) {
  return new Request('http://127.0.0.1/api/v1/integrations/idp/exchange', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function exchangeBody(assertion, row, overrides = {}) {
  return {
    assertion,
    nonce: row.nonce,
    redirectUri: row.redirect_uri,
    audience: row.audience,
    ...overrides,
  };
}

test('mock IdP assertion exchange rejects a consumed assertion', async () => {
  const { assertion, row } = await insertAssertion({ consumed_at: new Date().toISOString() });
  const request = idpExchangeRequest(exchangeBody(assertion, row));
  await expectReject(() => api.idpExchange(request, db), {
    status: 401, code: 'IDP_ASSERTION_INVALID', message: 'アサーションを検証できません。',
  }, ['integration_idp_assertions', 'integration_idp_sessions']);
});

test('mock IdP assertion exchange rejects an expired assertion', async () => {
  const { assertion, row } = await insertAssertion({ expires_at: FAR_PAST });
  const request = idpExchangeRequest(exchangeBody(assertion, row));
  await expectReject(() => api.idpExchange(request, db), {
    status: 401, code: 'IDP_ASSERTION_INVALID', message: 'アサーションを検証できません。',
  }, ['integration_idp_assertions', 'integration_idp_sessions']);
});

test('mock IdP assertion exchange rejects a mismatched redirect URI', async () => {
  const { assertion, row } = await insertAssertion();
  const request = idpExchangeRequest(exchangeBody(assertion, row, {
    redirectUri: 'http://localhost:8794/other',
  }));
  await expectReject(() => api.idpExchange(request, db), {
    status: 401, code: 'IDP_ASSERTION_INVALID', message: 'アサーションを検証できません。',
  }, ['integration_idp_assertions', 'integration_idp_sessions']);
});

test('mock IdP assertion exchange rejects a mismatched audience', async () => {
  const { assertion, row } = await insertAssertion();
  const request = idpExchangeRequest(exchangeBody(assertion, row, {
    audience: 'another-audience',
  }));
  await expectReject(() => api.idpExchange(request, db), {
    status: 401, code: 'IDP_ASSERTION_INVALID', message: 'アサーションを検証できません。',
  }, ['integration_idp_assertions', 'integration_idp_sessions']);
});

test('mock IdP assertion exchange rejects an inactive local user', async () => {
  const email = `inactive-${short()}@example.test`;
  const userId = 'idp-inactive-' + short();
  await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES (?,?,?, 'Inactive Guard','requester','IT',0,?)`)
    .bind(userId, 'urn:surf:local', userId, email).run();
  const { assertion, row } = await insertAssertion({ email });
  const request = idpExchangeRequest(exchangeBody(assertion, row));
  await expectReject(() => api.idpExchange(request, db), {
    status: 401, code: 'IDP_SUBJECT_REVOKED', message: '利用者が無効化されています。',
  }, ['integration_idp_assertions', 'integration_idp_sessions']);
});

test('mock IdP assertion exchange rejects an assertion consumed concurrently', async () => {
  const { assertion, row } = await insertAssertion();
  const zeroUpdateDb = {
    prepare(sql) {
      if (/UPDATE integration_idp_assertions SET consumed_at = \?/.test(sql)) {
        return {
          bind() {
            return {
              async run() { return { meta: { changes: 0 } }; },
              async first() { return null; },
              async all() { return { results: [] }; },
            };
          },
        };
      }
      return db.prepare(sql);
    },
    batch: (statements) => db.batch(statements),
  };
  const request = idpExchangeRequest(exchangeBody(assertion, row));
  await expectReject(() => api.idpExchange(request, zeroUpdateDb), {
    status: 401, code: 'IDP_ASSERTION_INVALID', message: 'アサーションを検証できません。',
  }, ['integration_idp_assertions', 'integration_idp_sessions']);
});

test('mock IdP session read rejects a missing token even when an empty-token row exists', async () => {
  const { row } = await insertAssertion();
  const emptyHash = digestText('');
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO integration_idp_sessions
    (token_hash,assertion_id,issuer,subject,audience,email,display_name,expires_at,created_at,revoked_at)
    VALUES (?,?,?,?,?,?,?,?,?,NULL)`).bind(
    emptyHash, row.id, row.issuer, row.subject, row.audience, row.email, row.display_name,
    FAR_FUTURE, now,
  ).run();
  const request = new Request('http://127.0.0.1/api/v1/integrations/idp/session');
  await expectReject(() => api.idpReadSession(request, db), {
    status: 401, code: 'AUTH_REQUIRED', message: 'サインインが必要です。',
  }, ['integration_idp_sessions']);
});

test('mock IdP session read rejects and revokes an inactive local user', async () => {
  const email = `session-inactive-${short()}@example.test`;
  const userId = 'idp-session-inactive-' + short();
  await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES (?,?,?, 'Inactive Session Guard','requester','IT',0,?)`)
    .bind(userId, 'urn:surf:local', userId, email).run();
  const { row } = await insertAssertion({ email });
  const token = 'session-token-' + randomBytes(16).toString('hex');
  const tokenHash = digestText(token);
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO integration_idp_sessions
    (token_hash,assertion_id,issuer,subject,audience,email,display_name,expires_at,created_at,revoked_at)
    VALUES (?,?,?,?,?,?,?,?,?,NULL)`).bind(
    tokenHash, row.id, row.issuer, row.subject, row.audience, row.email, row.display_name,
    FAR_FUTURE, now,
  ).run();
  const request = new Request('http://127.0.0.1/api/v1/integrations/idp/session', {
    headers: { 'x-integration-session': token },
  });
  await expectReject(() => api.idpReadSession(request, db), {
    status: 401, code: 'AUTH_REQUIRED', message: 'サインインが必要です。',
  });
  const stored = await db.prepare(
    'SELECT revoked_at FROM integration_idp_sessions WHERE token_hash=?',
  ).bind(tokenHash).first();
  assert.ok(stored?.revoked_at, 'inactive session is revoked');
});

// ---------------------------------------------------------------------------
// Monitoring and scheduled entrypoints
// ---------------------------------------------------------------------------

test('monitoring route is hidden without monitor configuration', async () => {
  const request = new Request('http://127.0.0.1/api/v1/monitoring/status');
  await expectReject(() => api.monitoringRoute(
    request, db, { ...baseCompany, monitor: undefined }, new URL(request.url), randomUUID(),
  ), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['access_events', 'operations']);
});

test('monitoring route is hidden without scheduler configuration', async () => {
  const request = new Request('http://127.0.0.1/api/v1/monitoring/status', {
    headers: {
      authorization: 'Bearer ' + MONITOR_TOKEN,
      'x-surf-runner-company': 'alpha',
    },
  });
  await expectReject(() => api.monitoringRoute(
    request, db, { ...baseCompany, scheduler: undefined }, new URL(request.url), randomUUID(),
  ), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['access_events', 'operations']);
});

test('scheduled route is hidden without scheduler configuration', async () => {
  const request = new Request('http://127.0.0.1/api/v1/scheduled/sla-alerts', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + SCHEDULER_TOKEN,
      'x-surf-runner-company': 'alpha',
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
    },
    body: '{}',
  });
  await expectReject(() => api.scheduledRoute(
    request, db, { ...baseCompany, scheduler: undefined }, new URL(request.url), randomUUID(),
  ), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['access_events', 'operations', 'surf_scheduled_runs']);
});

test('scheduled route rejects an entrypoint outside scheduled paths', async () => {
  const request = new Request('http://127.0.0.1/api/v1/monitoring/status');
  await expectReject(() => api.scheduledRoute(
    request, db, baseCompany, new URL(request.url), randomUUID(),
  ), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['access_events', 'operations', 'surf_scheduled_runs']);
});

// ---------------------------------------------------------------------------
// OIDC route and callback
// ---------------------------------------------------------------------------

function oidcJsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status, headers: { 'content-type': 'application/json' },
  });
}

function b64urlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function signIdToken(claims) {
  const header = b64urlJson({ alg: 'RS256', typ: 'JWT', kid: keyId });
  const payload = b64urlJson(claims);
  const signature = createSign('RSA-SHA256')
    .update(`${header}.${payload}`)
    .sign(keyPair.privateKey)
    .toString('base64url');
  return `${header}.${payload}.${signature}`;
}

function cookiePair(response, name) {
  const list = response.headers.getSetCookie?.() ?? [response.headers.get('set-cookie') ?? ''];
  const found = list.find((value) => value.startsWith(name + '='));
  return found ? found.split(';')[0] : '';
}

test('OIDC status rejects non-GET methods', async () => {
  const url = new URL('http://127.0.0.1/api/v1/auth/sso/status');
  await expectReject(() => api.oidcRoute(
    new Request(url, { method: 'POST' }), db, baseCompany, url, randomUUID(),
  ), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['access_events', 'local_sessions', 'surf_oidc_sessions', 'surf_oidc_states']);
});

test('OIDC logout route rejects non-POST methods', async () => {
  const url = new URL('http://127.0.0.1/api/v1/auth/sso/logout');
  const before = await tableSnapshot(['access_events', 'local_sessions', 'surf_oidc_sessions', 'surf_oidc_states']);
  let result;
  let error;
  try {
    result = await api.oidcRoute(new Request(url), db, baseCompany, url, randomUUID());
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, `expected rejection, received ${result?.status ?? String(result)}`);
  assert.equal(error.status, 404);
  assert.equal(error.code, 'NOT_FOUND');
  assert.equal(error.message, '対象を表示できません。');
  assert.deepEqual(
    await tableSnapshot(['access_events', 'local_sessions', 'surf_oidc_sessions', 'surf_oidc_states']),
    before,
    'rejected logout request changed tables',
  );
});

test('OIDC logout is hidden without company OIDC configuration', async () => {
  const token = 'logout-guard-' + randomBytes(16).toString('hex');
  await db.prepare('INSERT INTO local_sessions(token,user_id,expires_at) VALUES (?,?,?)')
    .bind(token, 'admin', FAR_FUTURE).run();
  await expectReject(() => api.oidcLogout(
    db, { ...baseCompany, oidc: undefined }, token, 'admin', randomUUID(),
  ), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['access_events', 'local_sessions', 'surf_oidc_sessions']);
});

// These cases exercise only the change-count branches with fixed batch results.
// Database-backed persistence after the batch is covered by the callback test
// in permission-guards-more.test.mjs.
async function oidcCallbackAttempt(tamperIndex) {
  const realFetch = globalThis.fetch;
  let nonce = '';
  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input.url;
    const url = new URL(raw);
    if (url.origin !== 'https://idp.example.test') {
      throw new Error('unexpected outbound request: ' + url.href);
    }
    if (url.pathname === '/oidc/.well-known/openid-configuration') {
      return oidcJsonResponse({
        issuer: OIDC_ISSUER,
        authorization_endpoint: OIDC_ISSUER + '/authorize',
        token_endpoint: OIDC_ISSUER + '/token',
        jwks_uri: OIDC_ISSUER + '/jwks',
      });
    }
    if (url.pathname === '/oidc/jwks') {
      const publicKey = keyPair.publicKey.export({ format: 'jwk' });
      return oidcJsonResponse({
        keys: [{ kty: 'RSA', use: 'sig', alg: 'RS256', kid: keyId, n: publicKey.n, e: publicKey.e }],
      });
    }
    if (url.pathname === '/oidc/token' && init?.method === 'POST') {
      const now = Math.floor(Date.now() / 1000);
      const idToken = signIdToken({
        iss: OIDC_ISSUER,
        sub: 'sub-oidc-guard',
        aud: OIDC_CLIENT,
        exp: now + 600,
        iat: now,
        nonce,
      });
      return oidcJsonResponse({
        id_token: idToken, token_type: 'Bearer', expires_in: 3600, access_token: 'access-token',
      });
    }
    throw new Error('unexpected outbound path: ' + url.pathname);
  };
  try {
    const startUrl = new URL('http://127.0.0.1/api/v1/auth/sso/start');
    const started = await api.oidcRoute(new Request(startUrl), db, baseCompany, startUrl, randomUUID());
    assert.equal(started.status, 302);
    const tx = cookiePair(started, 'surf_oidc_tx_alpha');
    assert.ok(tx.startsWith('surf_oidc_tx_alpha='));
    const authorizeUrl = new URL(started.headers.get('location'));
    const state = authorizeUrl.searchParams.get('state');
    nonce = authorizeUrl.searchParams.get('nonce');
    assert.ok(state);
    assert.ok(nonce);

    const correlation = randomUUID();
    const counts = [1, 1, 1, 1, 1];
    counts[tamperIndex] = 0;
    const fakeResults = counts.map((changes) => ({ results: [], meta: { changes } }));
    const callbackDb = {
      prepare: (sql) => db.prepare(sql),
      async batch() { return fakeResults; },
      withSession: () => callbackDb,
    };
    const callbackUrl = new URL('http://127.0.0.1/api/v1/auth/sso/callback');
    callbackUrl.searchParams.set('code', 'guard-code');
    callbackUrl.searchParams.set('state', state);
    const beforeSessions = await tableSnapshot(['local_sessions', 'surf_oidc_sessions']);
    const response = await api.oidcRoute(
      new Request(callbackUrl, { headers: { cookie: tx } }),
      callbackDb, baseCompany, callbackUrl, correlation,
    );
    return { response, correlation, beforeSessions };
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('OIDC callback branch rejects a session-state insert whose change count is not one', async () => {
  const { response, correlation, beforeSessions } = await oidcCallbackAttempt(3);
  const text = await response.text();
  assert.equal(response.status, 401, `${response.status} ${text.slice(0, 200)}`);
  const body = JSON.parse(text);
  assert.equal(body.code, 'OIDC_SUBJECT_INACTIVE');
  assert.equal(body.message, 'このアカウントは無効です。');
  assert.equal(cookiePair(response, 'surf_session_alpha'), '');
  assert.deepEqual(await tableSnapshot(['local_sessions', 'surf_oidc_sessions']), beforeSessions);
  const audit = await db.prepare(
    "SELECT reason_code FROM access_events WHERE correlation_id=? AND action='oidc.login'",
  ).bind(correlation).all();
  assert.ok(audit.results.some((row) => row.reason_code === 'OIDC_SUBJECT_INACTIVE'));
});

test('OIDC callback branch rejects an audit insert whose change count is not one', async () => {
  const { response, correlation, beforeSessions } = await oidcCallbackAttempt(4);
  const text = await response.text();
  assert.equal(response.status, 401, `${response.status} ${text.slice(0, 200)}`);
  const body = JSON.parse(text);
  assert.equal(body.code, 'OIDC_SUBJECT_INACTIVE');
  assert.equal(body.message, 'このアカウントは無効です。');
  assert.equal(cookiePair(response, 'surf_session_alpha'), '');
  assert.deepEqual(await tableSnapshot(['local_sessions', 'surf_oidc_sessions']), beforeSessions);
  const audit = await db.prepare(
    "SELECT reason_code FROM access_events WHERE correlation_id=? AND action='oidc.login'",
  ).bind(correlation).all();
  assert.ok(audit.results.some((row) => row.reason_code === 'OIDC_SUBJECT_INACTIVE'));
});

// ---------------------------------------------------------------------------
// Restore reports
// ---------------------------------------------------------------------------

test('restore report read rejects a missing row', async () => {
  const ctx = await contextFor('admin', '/api/v1/restore-reports/' + randomUUID());
  await expectReject(() => api.restoreReportRead(ctx, randomUUID()), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['restore_reports']);
});

test('restore report read rejects a malformed identifier even when a row with that id exists', async () => {
  const id = 'not-a-uuid-' + short();
  const now = new Date().toISOString();
  const hash = (char) => char.repeat(64);
  await db.prepare(`INSERT INTO restore_reports
    (id,backup_id,label,status,generated_at,restored_at,source_created_at,format_version,
     schema_version,target_path,manifest_sha256,payload_sha256,source_tree_sha256,
     summary_json,counts_json,attachments_json,acl_json,search_json,history_json,
     checks_json,report_json,created_at)
    VALUES (?,?,NULL,'verified',?,?,?,1,1,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, 'backup-' + short(), now, now, now, '/tmp/guard', hash('a'), hash('b'), hash('c'),
    '{}', '{}', '{}', '{}', '{}', '{}', '[]', '{}', now,
  ).run();
  const ctx = await contextFor('admin', '/api/v1/restore-reports/' + id);
  await expectReject(() => api.restoreReportRead(ctx, id), {
    status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
  }, ['restore_reports']);
});

// ---------------------------------------------------------------------------
// SCIM users, groups, dispatch and authentication
// ---------------------------------------------------------------------------

test('SCIM user update maps a deleted-account conflict to not found', async () => {
  const user = await insertScimUser();
  const visible = await scimCall(baseCompany, 'GET', '/api/v1/scim/v2/Users/' + user.id);
  assert.equal(visible.status, 200, 'target user is visible before the update');
  const trigger = 'guard_scim_deleted_' + short();
  await db.prepare(`CREATE TRIGGER ${trigger} BEFORE INSERT ON surf_scim_gates
    WHEN NEW.scim_id = ${sqlText(user.id)}
    BEGIN SELECT RAISE(ABORT,'SCIM_CONFLICT_DELETED'); END`).run();
  try {
    await expectScimReject(() => scimCall(
      baseCompany, 'PATCH', '/api/v1/scim/v2/Users/' + user.id, PATCH_TITLE,
    ), {
      status: 404, detail: 'Resource not found',
    }, ['users', 'surf_scim_users', 'surf_scim_gates', 'access_events', 'operations']);
  } finally {
    await db.prepare(`DROP TRIGGER IF EXISTS ${trigger}`).run();
  }
});

test('SCIM user GET rejects a malformed identifier even when a row with that id exists', async () => {
  const scimId = '!bad-user-' + short();
  await insertScimUser({ scimId });
  await expectScimReject(() => scimCall(
    baseCompany, 'GET', '/api/v1/scim/v2/Users/' + scimId,
  ), {
    status: 404, detail: 'Resource not found',
  }, ['users', 'surf_scim_users', 'access_events', 'operations']);
});

test('SCIM user PUT rejects a malformed identifier even when a row with that id exists', async () => {
  const scimId = '!bad-put-' + short();
  const user = await insertScimUser({ scimId });
  await expectScimReject(() => scimCall(
    baseCompany, 'PUT', '/api/v1/scim/v2/Users/' + scimId,
    scimUserBody(user.userName, user.email),
  ), {
    status: 404, detail: 'Resource not found',
  }, ['users', 'surf_scim_users', 'access_events', 'operations']);
});

test('SCIM user PATCH rejects a malformed identifier even when a row with that id exists', async () => {
  const scimId = '!bad-patch-' + short();
  await insertScimUser({ scimId });
  await expectScimReject(() => scimCall(
    baseCompany, 'PATCH', '/api/v1/scim/v2/Users/' + scimId, PATCH_TITLE,
  ), {
    status: 404, detail: 'Resource not found',
  }, ['users', 'surf_scim_users', 'access_events', 'operations']);
});

test('SCIM user DELETE rejects a malformed identifier even when a row with that id exists', async () => {
  const scimId = '!bad-delete-' + short();
  await insertScimUser({ scimId });
  await expectScimReject(() => scimCall(
    baseCompany, 'DELETE', '/api/v1/scim/v2/Users/' + scimId,
  ), {
    status: 404, detail: 'Resource not found',
  }, ['users', 'surf_scim_users', 'access_events', 'operations']);
});

test('SCIM user DELETE rejects a missing user', async () => {
  await expectScimReject(() => scimCall(
    baseCompany, 'DELETE', '/api/v1/scim/v2/Users/' + randomUUID(),
  ), {
    status: 404, detail: 'Resource not found',
  }, ['users', 'surf_scim_users', 'access_events', 'operations']);
});

test('SCIM user DELETE rejects when the latest row disappears after the batch', async () => {
  const user = await insertScimUser();
  const missingLatestDb = {
    prepare(sql) {
      if (/WHERE s\.id = \?\s*$/.test(sql.trim())) {
        return {
          bind() { return this; },
          async first() { return null; },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
      }
      return db.prepare(sql);
    },
    async batch(statements) {
      if (statements.length === 2) return db.batch(statements);
      return [];
    },
  };
  const request = scimRequest('DELETE', '/api/v1/scim/v2/Users/' + user.id);
  const url = new URL(request.url);
  await expectScimReject(() => api.scimRoute(
    request, missingLatestDb, baseCompany, url, randomUUID(), undefined, false,
  ), {
    status: 404, detail: 'Resource not found',
  }, ['users', 'surf_scim_users', 'surf_scim_gates', 'access_events', 'operations']);
});

test('SCIM user DELETE rejects when the latest row is already deleted', async () => {
  const user = await insertScimUser();
  const deletedLatestDb = {
    prepare(sql) {
      if (/WHERE s\.id = \?\s*$/.test(sql.trim())) {
        return {
          bind() { return this; },
          async first() {
            return {
              id: user.id, user_id: user.userId, deleted_at: new Date().toISOString(),
              role: 'requester',
            };
          },
          async all() { return { results: [] }; },
          async run() { return { meta: { changes: 0 } }; },
        };
      }
      return db.prepare(sql);
    },
    async batch(statements) {
      if (statements.length === 2) return db.batch(statements);
      return [];
    },
  };
  const request = scimRequest('DELETE', '/api/v1/scim/v2/Users/' + user.id);
  const url = new URL(request.url);
  await expectScimReject(() => api.scimRoute(
    request, deletedLatestDb, baseCompany, url, randomUUID(), undefined, false,
  ), {
    status: 404, detail: 'Resource not found',
  }, ['users', 'surf_scim_users', 'surf_scim_gates', 'access_events', 'operations']);
});

test('SCIM group PUT rejects a malformed identifier even when a row with that id exists', async () => {
  const groupId = '!bad-group-put-' + short();
  await insertScimGroup({ id: groupId });
  await expectScimReject(() => scimCall(
    baseCompany, 'PUT', '/api/v1/scim/v2/Groups/' + groupId,
    { displayName: 'Updated ' + short(), members: [] },
  ), {
    status: 404, detail: 'Resource not found',
  }, ['surf_scim_groups', 'surf_scim_group_members', 'access_events', 'operations']);
});

test('SCIM group PATCH rejects a malformed identifier even when a row with that id exists', async () => {
  const groupId = '!bad-group-patch-' + short();
  await insertScimGroup({ id: groupId });
  await expectScimReject(() => scimCall(
    baseCompany, 'PATCH', '/api/v1/scim/v2/Groups/' + groupId, {
      schemas: [SCIM_PATCH],
      Operations: [{ op: 'replace', path: 'displayName', value: 'Updated ' + short() }],
    },
  ), {
    status: 404, detail: 'Resource not found',
  }, ['surf_scim_groups', 'surf_scim_group_members', 'access_events', 'operations']);
});

test('SCIM group DELETE rejects a malformed identifier even when a row with that id exists', async () => {
  const groupId = '!bad-group-delete-' + short();
  await insertScimGroup({ id: groupId });
  await expectScimReject(() => scimCall(
    baseCompany, 'DELETE', '/api/v1/scim/v2/Groups/' + groupId,
  ), {
    status: 404, detail: 'Resource not found',
  }, ['surf_scim_groups', 'surf_scim_group_members', 'access_events', 'operations']);
});

test('SCIM group GET rejects a malformed identifier even when a row with that id exists', async () => {
  const groupId = '!bad-group-get-' + short();
  await insertScimGroup({ id: groupId });
  await expectScimReject(() => scimCall(
    baseCompany, 'GET', '/api/v1/scim/v2/Groups/' + groupId,
  ), {
    status: 404, detail: 'Resource not found',
  }, ['surf_scim_groups', 'surf_scim_group_members', 'access_events', 'operations']);
});

test('SCIM group PUT validates the body after checking the target exists', async () => {
  const groupId = randomUUID();
  await expectScimReject(() => scimCall(
    baseCompany, 'PUT', '/api/v1/scim/v2/Groups/' + groupId, {},
  ), {
    status: 404, detail: 'Resource not found',
  }, ['surf_scim_groups', 'access_events', 'operations']);
});

test('SCIM group PATCH validates the body after checking the target exists', async () => {
  const groupId = randomUUID();
  await expectScimReject(() => scimCall(
    baseCompany, 'PATCH', '/api/v1/scim/v2/Groups/' + groupId, {},
  ), {
    status: 404, detail: 'Resource not found',
  }, ['surf_scim_groups', 'access_events', 'operations']);
});

test('SCIM group DELETE rejects a missing group', async () => {
  await expectScimReject(() => scimCall(
    baseCompany, 'DELETE', '/api/v1/scim/v2/Groups/' + randomUUID(),
  ), {
    status: 404, detail: 'Resource not found',
  }, ['surf_scim_groups', 'surf_scim_group_members', 'access_events', 'operations']);
});

async function ignoreEventTrigger(predicate) {
  const name = 'guard_ignore_' + short();
  await db.prepare(`CREATE TRIGGER ${name} BEFORE INSERT ON access_events
    WHEN ${predicate}
    BEGIN SELECT RAISE(IGNORE); END`).run();
  return name;
}

test('SCIM group PUT rejects when its audit statement records no row', async () => {
  const group = await insertScimGroup();
  const visible = await scimCall(baseCompany, 'GET', '/api/v1/scim/v2/Groups/' + group.id);
  assert.equal(visible.status, 200, 'target group is visible before the update');
  const correlation = randomUUID();
  const trigger = await ignoreEventTrigger(`NEW.correlation_id = ${sqlText(correlation)}`);
  try {
    await expectScimReject(() => scimCall(
      baseCompany, 'PUT', '/api/v1/scim/v2/Groups/' + group.id,
      { displayName: 'Updated-' + short(), members: [] }, correlation,
    ), {
      status: 404, detail: 'Resource not found',
    }, ['surf_scim_groups', 'surf_scim_group_members', 'access_events', 'operations']);
  } finally {
    await db.prepare(`DROP TRIGGER IF EXISTS ${trigger}`).run();
  }
});

test('SCIM group PATCH rejects when its audit statement records no row', async () => {
  const group = await insertScimGroup();
  const visible = await scimCall(baseCompany, 'GET', '/api/v1/scim/v2/Groups/' + group.id);
  assert.equal(visible.status, 200, 'target group is visible before the update');
  const correlation = randomUUID();
  const trigger = await ignoreEventTrigger(`NEW.correlation_id = ${sqlText(correlation)}`);
  try {
    await expectScimReject(() => scimCall(
      baseCompany, 'PATCH', '/api/v1/scim/v2/Groups/' + group.id, {
        schemas: [SCIM_PATCH],
        Operations: [{ op: 'replace', path: 'displayName', value: 'Updated-' + short() }],
      }, correlation,
    ), {
      status: 404, detail: 'Resource not found',
    }, ['surf_scim_groups', 'surf_scim_group_members', 'access_events', 'operations']);
  } finally {
    await db.prepare(`DROP TRIGGER IF EXISTS ${trigger}`).run();
  }
});

test('SCIM group DELETE rejects when its audit statement records no row', async () => {
  const group = await insertScimGroup();
  const visible = await scimCall(baseCompany, 'GET', '/api/v1/scim/v2/Groups/' + group.id);
  assert.equal(visible.status, 200, 'target group is visible before the update');
  const correlation = randomUUID();
  const trigger = await ignoreEventTrigger(`NEW.correlation_id = ${sqlText(correlation)}`);
  try {
    await expectScimReject(() => scimCall(
      baseCompany, 'DELETE', '/api/v1/scim/v2/Groups/' + group.id, undefined, correlation,
    ), {
      status: 404, detail: 'Resource not found',
    }, ['surf_scim_groups', 'surf_scim_group_members', 'access_events', 'operations']);
  } finally {
    await db.prepare(`DROP TRIGGER IF EXISTS ${trigger}`).run();
  }
});

test('SCIM dispatch rejects an unknown resource type', async () => {
  await expectScimReject(() => scimCall(
    baseCompany, 'GET', '/api/v1/scim/v2/ResourceTypes/Unknown',
  ), {
    status: 404, detail: 'Resource not found',
  }, ['access_events', 'operations']);
});

test('SCIM dispatch rejects an unknown schema', async () => {
  await expectScimReject(() => scimCall(
    baseCompany, 'GET', '/api/v1/scim/v2/Schemas/Unknown',
  ), {
    status: 404, detail: 'Resource not found',
  }, ['access_events', 'operations']);
});

test('SCIM dispatch rejects a pathname outside the SCIM base even when its suffix routes', async () => {
  const base = '/api/v1/scim/v2';
  const pathname = '/' + 'x'.repeat(base.length - 1) + '/ServiceProviderConfig';
  await expectScimReject(() => scimCall(
    baseCompany, 'GET', pathname,
  ), {
    status: 404, detail: 'Resource not found',
  }, ['access_events', 'operations']);
});

test('SCIM route rejects a company without SCIM configuration', async () => {
  const request = scimRequest('GET', '/api/v1/scim/v2/ServiceProviderConfig');
  const url = new URL(request.url);
  await expectScimReject(() => api.scimRoute(
    request, db, { ...baseCompany, scim: undefined }, url, randomUUID(), undefined, false,
  ), {
    status: 404, detail: 'SCIM is not configured',
  }, ['access_events', 'operations']);
});

// ---------------------------------------------------------------------------
// Email reply audit action
// ---------------------------------------------------------------------------

test('email reply records the integration reply audit action', async () => {
  const senderId = 'email-sender-' + short();
  const email = `${senderId}.sender@example.test`;
  await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES (?, 'urn:surf:local', ?, 'Email Guard Sender','requester','総務',1,?)`)
    .bind(senderId, senderId, email).run();
  const ticket = await insertTicketFixture({
    requester: senderId, number: 9000 + Math.floor(Math.random() * 900),
  });
  const messageId = `<email-guard-${short()}@example.test>`;
  const ctx = await contextFor('admin', '/api/v1/integrations/email/inbound', {
    method: 'POST',
    body: {
      from: email,
      subject: `Re: INC-${ticket.number}`,
      text: 'Guard reply body',
      messageId,
    },
  });
  const response = await api.inboundEmail(ctx);
  const payload = await response.json();
  assert.equal(response.status, 201, JSON.stringify(payload));
  assert.equal(payload.status, 'reply_created');
  const operationId = digestText(`email:${messageId}`);
  const operations = await db.prepare(
    'SELECT action,target_id FROM operations WHERE operation_id=?',
  ).bind(operationId).all();
  assert.equal(operations.results.length, 1);
  assert.equal(operations.results[0].action, 'integration.email.reply');
  assert.equal(operations.results[0].target_id, ticket.id);
  const reply = await db.prepare(
    "SELECT body FROM replies WHERE ticket_id=? AND author_id=? AND visibility='public'",
  ).bind(ticket.id, senderId).first();
  assert.equal(reply?.body, 'Guard reply body');
});

// ---------------------------------------------------------------------------
// Copilot method check (also used with the entrypoint gate for a combined check)
// ---------------------------------------------------------------------------

test('copilot route rejects a non-GET method', async () => {
  const token = randomUUID() + '.' + randomUUID();
  await db.prepare('INSERT INTO local_sessions(token,user_id,expires_at) VALUES (?,?,?)')
    .bind(digestText(token), 'admin', FAR_FUTURE).run();
  const response = await worker.fetch(new Request(
    'http://127.0.0.1/api/v1/tickets/' + randomUUID() + '/copilot', {
      method: 'POST',
      headers: {
        origin: 'http://127.0.0.1',
        cookie: `surf_session_${baseCompany.id}=${token}`,
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
      },
      body: '{}',
    },
  ), directEnv, {});
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.equal(body.code, 'NOT_FOUND');
  assert.equal(body.message, '対象を表示できません。');
});
