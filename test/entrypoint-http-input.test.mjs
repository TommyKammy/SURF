import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';
import { signChatEvent } from '../local/chat-signature.mjs';

const root = new URL('../', import.meta.url);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

async function loadEntrypoints() {
  const built = await build({
    entryPoints: [new URL('src/entrypoints.ts', root).pathname],
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64');
  return import(url);
}

const { ENTRYPOINTS, findEntrypoint } = await loadEntrypoints();
const EXCLUDED_AUTH = new Set(['none', 'oidc', 'scim-key']);
const AUDITED = ENTRYPOINTS.filter((entry) => !EXCLUDED_AUTH.has(entry.auth));
const UUID = 'a0000000-0000-4000-8000-000000000001';
const TICKET = 'c0000000-0000-4000-8000-000000000001';
const PLATFORM_TICKET = 'c0000000-0000-4000-8000-000000000006';
const VALUES = {
  uuid: UUID, directory: 'agent', item: 'onboarding', source: 'okta', chatSource: 'slack',
  category: 'network', clause: '1', slaPolicy: '1', uuid36: UUID, number: '1', anyId: UUID,
  company: 'alpha', safeId: 'support:' + UUID, eventId: 'ticket-created:' + UUID,
  scim: 'user-1', scimRest: 'User', rest: 'x', staticFile: 'app.js',
};
function concretePath(path) {
  return path.replace(/\{([A-Za-z0-9]+)\}/g, (whole, name) => {
    if (!(name in VALUES)) throw new Error(`missing sample for ${whole}`);
    return VALUES[name];
  });
}

const companyId = 'alpha';
const chatSecret = randomUUID();
const externalKey = 'surf_ext_v1_' + '1'.repeat(64);
const reportKey = '2'.repeat(64);
const schedulerKey = 'surf_job_v1_' + '3'.repeat(64);
const monitorKey = 'surf_mon_v1_' + '4'.repeat(64);
const expiresAt = Date.now() + 3_600_000;
const digestOf = (value) => sha256(companyId + ':' + value);
const externalClient = {
  grant: {
    company: companyId, client: 'monitor', source: 'monitor', purpose: 'monitoring',
    enabled: true, mode: 'machine', coverage: 'group',
    scopes: ['incident.read', 'request.read', 'proposal.create', 'proposal.read', 'catalog.read', 'draft.create', 'draft.read'],
    groups: ['helpdesk'], expiresAt,
  },
  perMinute: 200,
  keys: [{ digest: digestOf(externalKey), expiresAt }],
};
const companyConfig = {
  id: companyId, mode: 'demo', intake: true, proposals: 'open', channelDemo: true,
  contractorDemo: true, approvers: ['manager'], managerAlternates: [],
  proxies: { admin: ['requester'], agent: ['requester'] },
  catalogProxies: { admin: ['requester'], agent: ['requester'] },
  caseClients: [externalClient],
  requestDrafts: [{
    client: 'monitor', itemId: 'trial-laptop', mode: 'open',
    fields: ['device', 'delivery', 'start'],
    recipients: [{ ref: 'r-001', userId: 'requester', department: '総務' }],
  }],
  reportClients: [{
    company: companyId, id: 'report-a', perMinute: 100,
    digest: digestOf(reportKey), expiresAt,
  }],
  scheduler: { keys: [{ digest: digestOf(schedulerKey), expiresAt }] },
  monitor: { keys: [{ digest: digestOf(monitorKey), expiresAt }] },
  oidc: {
    provider: 'okta', issuer: 'http://127.0.0.1:9/oidc', clientId: 'client-1',
    subjectClaim: 'sub', scopes: ['openid', 'profile', 'email'],
    requireMfa: false, requireVerifiedEmail: false, clockSkewSeconds: 60,
    disableLocalLogin: false,
  },
};

let devApp;
let companyApp;
let devOrigin;
let companyOrigin;
let devAdmin;
let devAgent;
let devRequester;
let companyAdmin;
let companyRequester;
let companyAgent;
let exchangeAssertion;
let exchangeNonce;
let integrationCookie;
let keepAlive;
let httpAgent;

before(async () => {
  devApp = await start({ chatSigningSecret: chatSecret });
  companyApp = await start({ company: companyConfig });
  devOrigin = devApp.url.origin;
  companyOrigin = companyApp.url.origin;
  async function login(origin, persona) {
    const response = await fetch(origin + '/api/v1/local/login', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ persona }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers.get('set-cookie').split(';')[0];
  }
  [devAdmin, devAgent, devRequester, companyAdmin, companyRequester, companyAgent] = await Promise.all([
    login(devOrigin, 'admin'), login(devOrigin, 'agent'), login(devOrigin, 'requester'),
    login(companyOrigin, 'admin'), login(companyOrigin, 'requester'), login(companyOrigin, 'agent'),
  ]);
  const email = (await devApp.db.prepare("SELECT email FROM users WHERE id = 'admin'").first()).email;
  async function issueAssertion(nonce) {
    const response = await fetch(devOrigin + '/api/v1/integrations/idp/assertions', {
      method: 'POST',
      headers: {
        origin: devOrigin, cookie: devAdmin, 'content-type': 'application/json',
        'idempotency-key': randomUUID(),
      },
      body: JSON.stringify({
        subject: 'entrypoint-http', email, displayName: 'Entrypoint Http',
        audience: 'surf-local', nonce, redirectUri: 'http://localhost:8794/callback', ttlSeconds: 300,
      }),
    });
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).assertion;
  }
  const sessionNonce = 'entrypoint-session-' + randomUUID();
  const sessionAssertion = await issueAssertion(sessionNonce);
  const exchanged = await fetch(devOrigin + '/api/v1/integrations/idp/exchange', {
    method: 'POST', headers: { origin: devOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({
      assertion: sessionAssertion, nonce: sessionNonce,
      redirectUri: 'http://localhost:8794/callback', audience: 'surf-local',
    }),
  });
  assert.equal(exchanged.status, 200, await exchanged.clone().text());
  integrationCookie = exchanged.headers.get('set-cookie').split(';')[0];
  exchangeNonce = 'entrypoint-exchange-' + randomUUID();
  exchangeAssertion = await issueAssertion(exchangeNonce);
  keepAlive = new http.Agent({ keepAlive: true, maxSockets: 64, maxFreeSockets: 64 });
  httpAgent = keepAlive;
});

after(async () => {
  httpAgent?.destroy();
  await companyApp?.mf.dispose();
  await devApp?.mf.dispose();
});

function requestViaHttp(origin, method, path, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(origin + path);
    const next = { ...headers };
    if (body !== undefined) next['content-length'] = Buffer.byteLength(body);
    const request = http.request(url, { method, headers: next, agent: httpAgent }, (response) => {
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

async function snapshotTables(app, excluded) {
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

async function accessEventRows(app) {
  return app.db.prepare('SELECT * FROM access_events ORDER BY occurred_at, correlation_id').all();
}

function requestPlan(entry, kind, markerName, markerValue) {
  const path = concretePath(entry.path);
  const marker = `${encodeURIComponent(markerName)}=${encodeURIComponent(markerValue)}`;
  const target = kind === 'query' ? `${path}${path.includes('?') ? '&' : '?'}${marker}` : path;
  const method = entry.method;
  const headers = {};
  let body;
  const json = (value) => { headers['content-type'] = 'application/json'; return JSON.stringify(value); };
  let origin;
  let app;
  if (entry.auth === 'session') {
    const integration = path.startsWith('/api/v1/integrations');
    app = integration ? devApp : companyApp;
    origin = integration ? devOrigin : companyOrigin;
    headers.cookie = integration ? devAdmin : companyAdmin;
    if (method !== 'GET' && method !== 'HEAD') {
      headers.origin = origin;
      headers['idempotency-key'] = randomUUID();
      if (kind === 'query') body = json({});
    }
    if (kind === 'body') body = json({ [markerName]: markerValue });
  } else if (entry.auth === 'local-login') {
    app = devApp; origin = devOrigin;
    if (method === 'POST') {
      headers.origin = origin;
      body = kind === 'query'
        ? json({ persona: 'admin' })
        : json({ persona: 'admin', [markerName]: markerValue });
    } else if (kind === 'body') body = json({ [markerName]: markerValue });
  } else if (entry.auth === 'chat-signature') {
    app = devApp; origin = devOrigin;
    const raw = kind === 'query' ? '{}' : JSON.stringify({ [markerName]: markerValue });
    body = raw;
    headers['content-type'] = 'application/json';
    Object.assign(headers, signChatEvent(chatSecret, 'slack', raw));
  } else if (entry.auth === 'mock-idp-assertion') {
    app = devApp; origin = devOrigin;
    headers.origin = origin;
    const allowed = {
      assertion: exchangeAssertion, nonce: exchangeNonce,
      redirectUri: 'http://localhost:8794/callback', audience: 'surf-local',
    };
    body = kind === 'query' ? json(allowed) : json({ ...allowed, [markerName]: markerValue });
  } else if (entry.auth === 'mock-idp-session') {
    app = devApp; origin = devOrigin;
    headers.cookie = integrationCookie;
    if (method === 'POST') {
      headers.origin = origin;
      if (kind === 'query') body = json({});
    }
    if (kind === 'body') body = json({ [markerName]: markerValue });
  } else if (entry.auth === 'scheduler-key') {
    app = companyApp; origin = companyOrigin;
    headers.authorization = 'Bearer ' + schedulerKey;
    headers['x-surf-runner-company'] = companyId;
    headers['idempotency-key'] = randomUUID();
    body = kind === 'query' ? json({}) : json({ [markerName]: markerValue });
  } else if (entry.auth === 'monitor-key') {
    app = companyApp; origin = companyOrigin;
    headers.authorization = 'Bearer ' + monitorKey;
    headers['x-surf-runner-company'] = companyId;
    if (kind === 'body') body = json({ [markerName]: markerValue });
  } else if (entry.auth === 'report-key') {
    app = companyApp; origin = companyOrigin;
    headers.authorization = 'Bearer ' + reportKey;
    if (kind === 'body') body = json({ [markerName]: markerValue });
  } else if (entry.auth === 'external-key') {
    app = companyApp; origin = companyOrigin;
    headers.authorization = 'Bearer ' + externalKey;
    if (method !== 'GET' && method !== 'HEAD') {
      if (kind === 'query') body = json({});
      else body = json({ [markerName]: markerValue });
    } else if (kind === 'body') body = json({ [markerName]: markerValue });
  } else {
    throw new Error(`Unhandled auth ${entry.auth}`);
  }
  return { entry, kind, app, origin, method, path: target, headers, body, markerName, markerValue };
}

async function sendPlan(plan) {
  const response = await requestViaHttp(plan.origin, plan.method, plan.path, plan.headers, plan.body);
  assert.equal(response.status, 400, `${plan.entry.method} ${plan.entry.path} ${plan.kind}: ${response.text}`);
  let payload;
  try {
    payload = JSON.parse(response.text);
  } catch {
    assert.fail(`${plan.entry.method} ${plan.entry.path} ${plan.kind}: non-JSON response ${response.text}`);
  }
  assert.equal(payload.code, 'INVALID_INPUT', `${plan.entry.method} ${plan.entry.path} ${plan.kind}`);
  assert.equal(payload.message, '入力項目を確認してください。', `${plan.entry.method} ${plan.entry.path} ${plan.kind}`);
  assert.match(payload.correlationId, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
  const sent = JSON.stringify([plan.markerName, plan.markerValue]);
  assert.equal(response.text.includes(plan.markerName) || response.text.includes(plan.markerValue), false,
    `${plan.entry.method} ${plan.entry.path} ${plan.kind}: marker in response`);
  assert.equal(JSON.stringify(response.headers).includes(plan.markerName)
    || JSON.stringify(response.headers).includes(plan.markerValue), false,
  `${plan.entry.method} ${plan.entry.path} ${plan.kind}: marker in response headers`);
  const rows = (await plan.app.db.prepare('SELECT * FROM access_events WHERE correlation_id = ?')
    .bind(payload.correlationId).all()).results;
  assert.equal(rows.length, 1, `${plan.entry.method} ${plan.entry.path} ${plan.kind}: audit rows ${rows.length}`);
  const row = rows[0];
  assert.equal(row.reason_code, 'UNDEFINED_INPUT', `${plan.entry.method} ${plan.entry.path} ${plan.kind}`);
  assert.equal(JSON.stringify(Object.values(row)).includes(plan.markerName)
    || JSON.stringify(Object.values(row)).includes(plan.markerValue), false,
  `${plan.entry.method} ${plan.entry.path} ${plan.kind}: marker in access_events`);
  assert.ok(sent.length > 4);
  return { payload, row };
}

async function mapPool(items, limit, worker) {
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

const EXTERNAL_RECEIPTS = ['surf_case_reads', 'surf_proposal_access', 'surf_draft_access'];

test('all audited entrypoints reject undefined query and body names over HTTP', async () => {
  assert.equal(AUDITED.length, 393);
  const excludedTables = new Map([
    ['access_events', '拒否の記録先として要求ごとに1行増える。増分は要求ごとに別に確認する'],
    ['surf_case_admissions', '外部クライアントの認証後の呼出上限枠だけで使う表'],
    ...EXTERNAL_RECEIPTS.map((name) => [name, '外部クライアントごとの照会・受付の記録。断った要求も残し、中身は別に確認する']),
  ]);
  const receiptRows = async (name) => (await companyApp.db.prepare(`SELECT * FROM ${name}`).all()).results;
  const receiptsBefore = Object.fromEntries(await Promise.all(EXTERNAL_RECEIPTS.map(async (name) =>
    [name, (await receiptRows(name)).length])));
  const beforeBusiness = {
    dev: await snapshotTables(devApp, excludedTables),
    company: await snapshotTables(companyApp, excludedTables),
  };
  assert.ok('operations' in beforeBusiness.company);
  assert.ok('operations' in beforeBusiness.dev);
  const beforeAudit = {
    dev: (await accessEventRows(devApp)).results.map((row) => JSON.stringify(row)).sort(),
    company: (await accessEventRows(companyApp)).results.map((row) => JSON.stringify(row)).sort(),
  };
  const plans = [];
  const seen = new Set();
  for (const entry of AUDITED) {
    // An upload's body is the file itself, so only its query has names.
    for (const kind of entry.body === 'bytes' ? ['query'] : ['query', 'body']) {
      const nonce = randomUUID().replaceAll('-', '');
      const markerName = `undef_${kind}_${nonce}`;
      const markerValue = `value_${nonce}`;
      const plan = requestPlan(entry, kind, markerName, markerValue);
      plans.push(plan);
      seen.add(`${entry.method} ${entry.path} ${kind}`);
    }
  }
  const uploads = AUDITED.filter((entry) => entry.body === 'bytes').length;
  assert.equal(uploads, 2);
  assert.equal(plans.length, AUDITED.length * 2 - uploads);
  assert.equal(plans.filter((plan) => plan.kind === 'query').length, AUDITED.length);
  assert.equal(plans.filter((plan) => plan.kind === 'body').length, AUDITED.length - uploads);
  assert.equal(seen.size, plans.length);
  const started = Date.now();
  const results = await mapPool(plans, 32, async (plan) => {
    const outcome = await sendPlan(plan);
    return { app: plan.app === devApp ? 'dev' : 'company', ...outcome };
  });
  const elapsed = Date.now() - started;
  assert.equal(results.length, plans.length);
  assert.ok(elapsed < 60_000, `entrypoint HTTP test took ${elapsed}ms`);
  // Logout and revoke reject before changing sessions; the caller can still use them.
  const stillSignedIn = await requestViaHttp(companyOrigin, 'GET', '/api/v1/me', { cookie: companyAdmin });
  assert.equal(stillSignedIn.status, 200);
  const stillPaired = await requestViaHttp(devOrigin, 'GET', '/api/v1/integrations/idp/session', { cookie: integrationCookie });
  assert.equal(stillPaired.status, 200);

  for (const [name, snapshot] of Object.entries({
    dev: await snapshotTables(devApp, excludedTables),
    company: await snapshotTables(companyApp, excludedTables),
  })) {
    assert.deepEqual(snapshot, beforeBusiness[name], `business tables changed on ${name} app`);
  }
  const markers = plans.flatMap((plan) => [plan.markerName, plan.markerValue]);
  let receipts = 0;
  for (const name of EXTERNAL_RECEIPTS) {
    const added = (await receiptRows(name)).slice(receiptsBefore[name]);
    receipts += added.length;
    for (const row of added) {
      const text = JSON.stringify(row);
      assert.equal(row.result, 'INVALID_INPUT', `${name}: ${text}`);
      assert.equal(markers.some((marker) => text.includes(marker)), false, `${name}: marker in receipt`);
    }
  }
  assert.equal(receipts, plans.filter((plan) => plan.entry.auth === 'external-key').length);
  for (const [name, app] of Object.entries({ dev: devApp, company: companyApp })) {
    const afterRows = (await accessEventRows(app)).results.map((row) => JSON.stringify(row)).sort();
    const expectedNew = results.filter((result) => result.app === name).length;
    assert.equal(afterRows.length, beforeAudit[name].length + expectedNew, `${name} access_events count`);
    for (const oldRow of beforeAudit[name]) {
      assert.ok(afterRows.includes(oldRow), `${name} existing access_events row changed`);
    }
  }
});

async function companyCall(cookie, method, path, { body, rawBody, headers = {} } = {}) {
  const next = { ...headers, cookie };
  if (method !== "GET" && method !== "HEAD") {
    next.origin = companyOrigin;
    next["idempotency-key"] = randomUUID();
  }
  let payload = rawBody;
  if (body !== undefined) {
    next["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  return requestViaHttp(companyOrigin, method, path, next, payload);
}

async function devCall(cookie, method, path, { body, headers = {} } = {}) {
  const next = { ...headers };
  if (cookie) next.cookie = cookie;
  if (method !== "GET" && method !== "HEAD") {
    next.origin = devOrigin;
    next["idempotency-key"] = randomUUID();
  }
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (body !== undefined) next["content-type"] = "application/json";
  return requestViaHttp(devOrigin, method, path, next, payload);
}

const ARTICLE = "b0000000-0000-4000-8000-000000000001";

function roleManifest(requestId) {
  const future = Date.now() + 3_600_000;
  const later = future + 3_600_000;
  const ticketsBase = { intakeVersion: "1", topic: "network" };
  return [
    {
      entry: "POST /api/v1/tickets", item: "`dialogue`", allowed: "依頼者（`requester`）", response: "403 `FORBIDDEN`",
      app: "dev", cookie: () => devAgent, method: "POST", path: "/api/v1/tickets",
      baseBody: { title: "x", description: "y", category: "other", impact: 2, urgency: 2 },
      fields: [{ name: "dialogue", value: true }],
    },
    {
      entry: "POST /api/v1/tickets", item: "`policyQuestion`", allowed: "依頼者（`requester`）", response: "403 `FORBIDDEN`",
      app: "dev", cookie: () => devAgent, method: "POST", path: "/api/v1/tickets",
      baseBody: { title: "x", description: "y", category: "other", impact: 2, urgency: 2 },
      fields: [{ name: "policyQuestion", value: true }],
    },
    {
      entry: "POST /api/v1/tickets", item: "`policyAutoReply`", allowed: "依頼者（`requester`）", response: "403 `FORBIDDEN`",
      app: "dev", cookie: () => devAgent, method: "POST", path: "/api/v1/tickets",
      baseBody: { title: "x", description: "y", category: "other", impact: 2, urgency: 2 },
      fields: [{ name: "policyAutoReply", value: true }],
    },
    {
      entry: "POST /api/v1/tickets", item: "`onBehalfOf`", allowed: "代理起票の許可がある管理者・担当者", response: "403 `FORBIDDEN`",
      cookie: () => companyRequester, method: "POST", path: "/api/v1/tickets",
      baseBody: { ...ticketsBase, onBehalfOf: "requester" }, fields: [{ name: "onBehalfOf", value: "requester" }],
    },
    {
      entry: "POST /api/v1/tickets", item: "`channel`（`email`/`teams`）, `channelCompany`, `messageId`",
      allowed: "依頼者（チャネル設定と宛先がある会社）", response: "403 `FORBIDDEN`",
      cookie: () => companyAgent, method: "POST", path: "/api/v1/tickets",
      baseBody: { ...ticketsBase, channel: "teams", channelCompany: "alpha", messageId: "m-1" },
      fields: [
        { name: "channel", value: "teams" },
        { name: "channelCompany", value: "alpha" },
        { name: "messageId", value: "m-1" },
      ],
    },
    {
      entry: "POST /api/v1/tickets", item: "`channel`（`phone`/`chat`/`visit`）",
      allowed: "代理起票の許可がある管理者・担当者", response: "403 `FORBIDDEN`",
      cookie: () => companyRequester, method: "POST", path: "/api/v1/tickets",
      baseBody: { ...ticketsBase, channel: "phone" }, fields: [{ name: "channel", value: "phone" }],
    },
    {
      entry: "POST /api/v1/tickets/{uuid}/replies", item: "`visibility: private`",
      allowed: "チケットを管理できる担当者・管理者", response: "403 `FORBIDDEN`",
      cookie: () => companyRequester, method: "POST", path: `/api/v1/tickets/${TICKET}/replies`,
      baseBody: { body: "x", visibility: "private" }, fields: [{ name: "visibility", value: "private" }],
    },
    {
      entry: "POST /api/v1/tickets/{uuid}/replies", item: "`templateId`",
      allowed: "依頼者以外の担当者・管理者", response: "403 `FORBIDDEN`",
      cookie: () => companyRequester, method: "POST", path: `/api/v1/tickets/${TICKET}/replies`,
      baseBody: { body: "x", visibility: "public", templateId: UUID }, fields: [{ name: "templateId", value: UUID }],
    },
    {
      entry: "POST /api/v1/tickets/{uuid}/replies", item: "`assistId`",
      allowed: "チケットを管理できる担当者・管理者（`visibility: public`）", response: "403 `FORBIDDEN`",
      cookie: () => companyRequester, method: "POST", path: `/api/v1/tickets/${TICKET}/replies`,
      baseBody: { body: "x", visibility: "public", assistId: UUID }, fields: [{ name: "assistId", value: UUID }],
    },
    {
      entry: "POST /api/v1/tickets/{uuid}/attachments", item: "`visibility: private`",
      allowed: "チケットを管理できる担当者・管理者", response: "403 `FORBIDDEN`",
      cookie: () => companyRequester, method: "POST", path: `/api/v1/tickets/${TICKET}/attachments`,
      baseQuery: { filename: "note.txt" }, rawBody: "hello", rawType: "text/plain",
      fields: [{ name: "visibility", in: "query", value: "private" }],
    },
    {
      entry: "POST /api/v1/requests/{uuid}/attachments", item: "`visibility: private`",
      allowed: "申請を管理できる担当者・管理者", response: "403 `FORBIDDEN`",
      cookie: () => companyRequester, method: "POST", path: `/api/v1/requests/${requestId}/attachments`,
      baseQuery: { filename: "note.txt" }, rawBody: "hello", rawType: "text/plain",
      fields: [{ name: "visibility", in: "query", value: "private" }],
    },
    {
      entry: "POST /api/v1/reply-templates", item: "`scope: global`",
      allowed: "管理者", response: "403 `FORBIDDEN`",
      cookie: () => companyAgent, method: "POST", path: "/api/v1/reply-templates",
      baseBody: { title: "x", body: "x" }, fields: [{ name: "scope", value: "global" }],
    },
    {
      entry: "POST /api/v1/absences", item: "`userId`（本人以外）",
      allowed: "管理者（本人だけなら担当者も可）", response: "403 `FORBIDDEN`",
      cookie: () => companyAgent, method: "POST", path: "/api/v1/absences",
      baseBody: { userId: "manager", standInId: "platform-agent", startsAt: new Date(future).toISOString(), endsAt: new Date(later).toISOString() },
      fields: [{ name: "userId", value: "manager" }],
    },
    {
      entry: "GET /api/v1/changes/inbox", item: "`assignee`（本人以外）",
      allowed: "管理者（本人だけなら担当者も可）", response: "403 `FORBIDDEN`",
      cookie: () => companyAgent, method: "GET", path: "/api/v1/changes/inbox",
      baseQuery: { from: "2026-01-01T00:00:00.000Z" }, fields: [{ name: "assignee", in: "query", value: "manager" }],
    },
    {
      entry: "GET /api/v1/assets", item: "`stock`", allowed: "管理者・担当者", response: "403 `FORBIDDEN`",
      cookie: () => companyRequester, method: "GET", path: "/api/v1/assets",
      baseQuery: { q: "x" }, fields: [{ name: "stock", in: "query", value: "available" }],
    },
    {
      entry: "GET /api/v1/assets", item: "`equipmentKind`", allowed: "管理者・担当者", response: "403 `FORBIDDEN`",
      cookie: () => companyRequester, method: "GET", path: "/api/v1/assets",
      baseQuery: { q: "x" }, fields: [{ name: "equipmentKind", in: "query", value: "pc" }],
    },
    {
      entry: "GET /api/v1/assets", item: "`ledger`", allowed: "管理者・担当者", response: "403 `FORBIDDEN`",
      cookie: () => companyRequester, method: "GET", path: "/api/v1/assets",
      baseQuery: { q: "x" }, fields: [{ name: "ledger", in: "query", value: "review" }],
    },
    {
      entry: "GET /api/v1/assets/suggest", item: "`assignable`", allowed: "管理者", response: "403 `FORBIDDEN`",
      cookie: () => companyAgent, method: "GET", path: "/api/v1/assets/suggest",
      baseQuery: { q: "x" }, fields: [{ name: "assignable", in: "query", value: "1" }],
    },
    {
      entry: "POST /api/v1/requests", item: "`onBehalfOf`", allowed: "代理申請の許可がある管理者・担当者", response: "403 `FORBIDDEN`",
      cookie: () => companyRequester, method: "POST", path: "/api/v1/requests",
      baseBody: { itemId: "pc-loan", revision: 1, answers: {}, onBehalfOf: "requester" },
      fields: [{ name: "onBehalfOf", value: "requester" }],
    },
    {
      entry: "GET /api/v1/approval-delegations", item: "`userId`", allowed: "管理者", response: "403 `FORBIDDEN`",
      cookie: () => companyAgent, method: "GET", path: "/api/v1/approval-delegations",
      baseQuery: {}, fields: [{ name: "userId", in: "query", value: "manager" }],
    },
    {
      entry: "GET /api/v1/articles", item: "`mode`（`edit`）", allowed: "管理者", response: "403 `FORBIDDEN`",
      cookie: () => companyAgent, method: "GET", path: "/api/v1/articles",
      baseQuery: {}, fields: [{ name: "mode", in: "query", value: "edit" }],
    },
    {
      entry: "GET /api/v1/articles/{uuid}", item: "`mode`（`edit`）", allowed: "管理者", response: "403 `FORBIDDEN`",
      cookie: () => companyAgent, method: "GET", path: `/api/v1/articles/${ARTICLE}`,
      baseQuery: {}, fields: [{ name: "mode", in: "query", value: "edit" }],
    },
  ];
}

function roleFieldValue(name) {
  const values = {
    active: true, version: 1, role: "agent", status: "active", department: "総務",
    publication: "draft", visibility: "company", policyLinks: [], category: "IT", body: "x",
    title: "x", manager: "manager", managerId: "manager", manager_id: "manager",
    group_ids: [], groupIds: [], members: [], member_ids: [], memberIds: [],
    add_member_ids: [], remove_member_ids: [], successor_id: null, successorId: null,
    external_id: "sub", parent_id: null, parentId: null, parent: null, head_user_id: null,
    headId: null, head: null, startsAt: new Date(Date.now() + 3_600_000).toISOString(),
    endsAt: new Date(Date.now() + 7_200_000).toISOString(), reason: "x",
    delegateId: "agent", limit: 50, automatic: true, comment: "x", rating: 5,
  };
  return Object.hasOwn(values, name) ? values[name] : "x";
}

test("role-restricted fields return 403 FORBIDDEN and leave business data unchanged", async () => {
  const created = await companyCall(companyRequester, "POST", "/api/v1/requests", {
    body: {
      itemId: "pc-loan", revision: 1,
      answers: { model: "Windows ノート", startDate: "2030-01-01", pickup: "1F", reason: "test" },
    },
  });
  assert.equal(created.status, 201, created.text);
  const requestId = (JSON.parse(created.text)).targetId;
  const rows = roleManifest(requestId);
  const excludedTables = new Set(["access_events", "surf_case_admissions"]);
  const before = {
    company: await snapshotTables(companyApp, excludedTables),
    dev: await snapshotTables(devApp, excludedTables),
  };
  let sent = 0;
  for (const row of rows) {
    for (const field of row.fields) {
      const location = field.in ?? (row.baseQuery !== undefined ? "query" : "body");
      const baseBody = row.baseBody ? { ...row.baseBody } : (location === "body" ? {} : undefined);
      const query = new URLSearchParams(row.baseQuery ?? {});
      if (location === "query") {
        query.set(field.name, String(field.value ?? roleFieldValue(field.name) ?? ""));
      } else {
        baseBody[field.name] = field.value ?? roleFieldValue(field.name);
      }
      const path = row.path + (query.size ? "?" + query : "");
      const headers = row.rawBody !== undefined ? { "content-type": row.rawType ?? "text/plain" } : {};
      const response = row.app === "dev"
        ? await devCall(row.cookie(), row.method, path, { body: baseBody, headers })
        : await companyCall(row.cookie(), row.method, path, {
          body: location === "body" && row.rawBody === undefined ? baseBody : undefined,
          rawBody: row.rawBody,
          headers,
        });
      assert.equal(response.status, 403, `${row.entry} ${row.item} ${field.name}: ${response.status} ${response.text}`);
      const data = JSON.parse(response.text);
      assert.equal(data.code, "FORBIDDEN", `${row.entry} ${field.name}`);
      const app = row.app === "dev" ? devApp : companyApp;
      const audit = (await app.db.prepare(
        "SELECT reason_code FROM access_events WHERE correlation_id = ?",
      ).bind(data.correlationId).all()).results;
      assert.equal(audit.length, 1, `${row.entry} ${field.name} audit`);
      assert.equal(audit[0].reason_code, "FORBIDDEN", `${row.entry} ${field.name}`);
      sent += 1;
    }
  }
  assert.ok(sent >= rows.length);
  assert.deepEqual(await snapshotTables(companyApp, excludedTables), before.company,
    "role-restricted field requests changed company business tables");
  assert.deepEqual(await snapshotTables(devApp, excludedTables), before.dev,
    "role-restricted field requests changed dev business tables");

  // The field, not the entry, is what the role may not use: without it the
  // same request is not refused for its role.
  for (const row of rows) {
    const names = new Set(row.fields.map((field) => field.name));
    const without = (values) => Object.fromEntries(Object.entries(values).filter(([name]) => !names.has(name)));
    const query = new URLSearchParams(without(row.baseQuery ?? {}));
    const path = row.path + (query.size ? "?" + query : "");
    const options = {
      body: row.baseBody ? without(row.baseBody) : undefined,
      rawBody: row.rawBody,
      headers: row.rawBody !== undefined ? { "content-type": row.rawType ?? "text/plain" } : {},
    };
    const response = row.app === "dev"
      ? await devCall(row.cookie(), row.method, path, options)
      : await companyCall(row.cookie(), row.method, path, options);
    assert.notEqual(response.status, 403, `${row.entry} ${row.item} without the field: ${response.text}`);
    assert.ok(response.status < 500, `${row.entry} ${row.item} without the field: ${response.text}`);
  }
});

test("documented role-restricted fields match the tested manifest", () => {
  const markdown = readFileSync(new URL("../docs/entrypoints.md", import.meta.url), "utf8");
  const section = markdown.split("## 権限で変わる項目")[1]?.split(/\n## /)[0] ?? "";
  const lines = section.split("\n").filter((line) => line.startsWith("| `"));
  const expected = roleManifest("x").map((row) =>
    `| \`${row.entry}\` | ${row.item} | ${row.allowed} | ${row.response} |`);
  assert.deepEqual(lines, expected);
});

test("GET with an undefined JSON body field is rejected through node:http", async () => {
  const marker = "get_body_" + randomUUID().replaceAll("-", "");
  const response = await requestViaHttp(companyOrigin, "GET", "/api/v1/tickets", {
    cookie: companyAdmin,
    "content-type": "application/json",
  }, JSON.stringify({ [marker]: "value" }));
  // node:http sends a GET body; this runtime forwards it to the Worker request.
  assert.equal(response.status, 400, response.text);
  const body = JSON.parse(response.text);
  assert.equal(body.code, "INVALID_INPUT");
  assert.equal(body.message, "入力項目を確認してください。");
  const row = await companyApp.db.prepare("SELECT reason_code FROM access_events WHERE correlation_id = ?")
    .bind(body.correlationId).first();
  assert.equal(row?.reason_code, "UNDEFINED_INPUT");
});

test("body-less entrypoints accept no body, {}, and an empty JSON body", async () => {
  async function variants(row, origin, path, headers, freshCookie) {
    const results = [];
    for (const variant of ["none", "object", "empty"]) {
      const next = { ...headers };
      if (freshCookie) next.cookie = await freshCookie();
      let body;
      if (variant === "object") {
        next["content-type"] = "application/json";
        body = "{}";
      } else if (variant === "empty") {
        next["content-type"] = "application/json";
        body = "";
      }
      const response = await requestViaHttp(origin, "POST", path, next, body);
      results.push({ variant, status: response.status, text: response.text });
    }
    return results;
  }

  const routed = await variants(null, companyOrigin, `/api/v1/tickets/${PLATFORM_TICKET}/route`, {
    cookie: companyAdmin, origin: companyOrigin, "idempotency-key": randomUUID(),
  });
  for (const result of routed) {
    assert.equal(result.status, 200, `tickets route ${result.variant}: ${result.text}`);
    assert.equal(JSON.parse(result.text).reason, "already_routed", result.variant);
  }

  async function freshDevAdmin() {
    const response = await fetch(devOrigin + "/api/v1/local/login", {
      method: "POST", headers: { origin: devOrigin, "content-type": "application/json" },
      body: JSON.stringify({ persona: "admin" }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers.get("set-cookie").split(";")[0];
  }
  const loggedOut = await variants(null, devOrigin, "/api/v1/local/logout", { origin: devOrigin }, freshDevAdmin);
  for (const result of loggedOut) {
    assert.equal(result.status, 200, `local logout ${result.variant}: ${result.text}`);
    assert.deepEqual(JSON.parse(result.text), { ok: true });
  }

  const processed = await variants(null, devOrigin, "/api/v1/integrations/okta/jobs/process", {
    cookie: devAdmin, origin: devOrigin, "idempotency-key": randomUUID(),
  });
  for (const result of processed) {
    assert.equal(result.status, 200, `okta jobs process ${result.variant}: ${result.text}`);
    assert.equal(JSON.parse(result.text).code, undefined, result.variant);
  }
});

test("allowed fields with prototype, constructor, toString and case variants are rejected", async () => {
  const allowed = { title: "x", description: "y", category: "other", impact: 2, urgency: 2 };
  for (const name of ["__proto__", "constructor", "toString", "Title", "GROUPID"]) {
    const marker = "value_" + randomUUID().replaceAll("-", "");
    const raw = name === "__proto__"
      ? JSON.stringify(allowed).slice(0, -1) + `,"__proto__":${JSON.stringify(marker)}}`
      : JSON.stringify({ ...allowed, [name]: marker });
    const response = await requestViaHttp(companyOrigin, "POST", "/api/v1/tickets", {
      cookie: companyAdmin, origin: companyOrigin, "idempotency-key": randomUUID(),
      "content-type": "application/json",
    }, raw);
    assert.equal(response.status, 400, `body ${name}: ${response.text}`);
    const data = JSON.parse(response.text);
    assert.equal(data.code, "INVALID_INPUT");
    assert.equal(data.message, "入力項目を確認してください。");
    const audit = await companyApp.db.prepare("SELECT reason_code FROM access_events WHERE correlation_id = ?")
      .bind(data.correlationId).first();
    assert.equal(audit?.reason_code, "UNDEFINED_INPUT", `body ${name} audit`);
  }
  for (const name of ["__proto__", "constructor", "toString", "GROUPID"]) {
    const query = new URLSearchParams({ groupId: "helpdesk", [name]: "marker" });
    const response = await companyCall(companyAdmin, "GET", "/api/v1/tickets?" + query);
    assert.equal(response.status, 400, `query ${name}: ${response.text}`);
    const data = JSON.parse(response.text);
    assert.equal(data.code, "INVALID_INPUT");
    assert.equal(data.message, "入力項目を確認してください。");
    const audit = await companyApp.db.prepare("SELECT reason_code FROM access_events WHERE correlation_id = ?")
      .bind(data.correlationId).first();
    assert.equal(audit?.reason_code, "UNDEFINED_INPUT", `query ${name} audit`);
  }
});

test("undeclared names inside job payloads refuse the whole request without echoing them", async () => {
  const job = (kind, payload) => ({ operationKey: "nested-" + randomUUID(), kind, payload });
  const asset = { externalId: "nested-1", assetTag: "NESTED-1", name: "入れ子の確認" };
  const created = await devCall(devAdmin, "POST", "/api/v1/integrations/okta/jobs", { body: job("asset.sync", asset) });
  assert.equal(created.status, 201, created.text);
  const jobId = JSON.parse(created.text).job.id;
  await devApp.db.prepare("UPDATE integration_jobs SET state='failed' WHERE id=?").bind(jobId).run();
  const jobs = "/api/v1/integrations/okta/jobs";
  const work = `/api/v1/tickets/${TICKET}/work-jobs`;
  const cases = [
    ["asset.sync", jobs, (extra) => job("asset.sync", { ...asset, ...extra })],
    ["device.sync", jobs, (extra) => job("device.sync", { ...asset, ...extra })],
    ["user.provision", jobs, (extra) => job("user.provision", { localUserId: "requester", ...extra })],
    ["user.deactivate", jobs, (extra) => job("user.deactivate", { localUserId: "requester", ...extra })],
    ["group.assign", jobs, (extra) => job("group.assign", { localUserId: "agent", groupId: "helpdesk", ...extra })],
    ["retry", `/api/v1/integrations/jobs/${jobId}/retry`, (extra) => ({ payload: { ...asset, ...extra } })],
    ["work job", work, (extra) => ({ kind: "local_notice", summary: "入れ子の確認", payload: { failOnce: false, ...extra } })],
  ];
  const excludedTables = new Set(["access_events"]);
  const before = await snapshotTables(devApp, excludedTables);
  const name = "nested_" + randomUUID().replaceAll("-", "");
  const value = "value_" + randomUUID().replaceAll("-", "");
  for (const [label, path, body] of cases) {
    const response = await devCall(devAdmin, "POST", path, { body: body({ [name]: value }) });
    assert.equal(response.status, 400, `${label}: ${response.text}`);
    assert.ok(!response.text.includes(name) && !response.text.includes(value), label);
    const data = JSON.parse(response.text);
    assert.equal(data.message, "入力項目を確認してください。", label);
    const audit = await devApp.db.prepare("SELECT * FROM access_events WHERE correlation_id = ?")
      .bind(data.correlationId).first();
    assert.equal(audit?.reason_code, "UNDEFINED_INPUT", label);
    assert.ok(!JSON.stringify(audit).includes(name) && !JSON.stringify(audit).includes(value), label);
  }
  // A name another kind uses is still undeclared here.
  const mixed = await devCall(devAdmin, "POST", jobs, {
    body: job("user.provision", { localUserId: "requester", groupId: "helpdesk" }),
  });
  assert.equal(mixed.status, 400, mixed.text);
  assert.deepEqual(await snapshotTables(devApp, excludedTables), before);
  // Without the extra name the same requests are accepted.
  for (const [label, path, body] of cases) {
    const response = await devCall(devAdmin, "POST", path, { body: body({}) });
    assert.ok([200, 201].includes(response.status), `${label}: ${response.text}`);
  }
});
