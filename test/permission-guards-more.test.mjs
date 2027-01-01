import assert from 'node:assert/strict';
import { createHash, createHmac, createSign, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';
import { additionalForms } from '../local/phase3-catalog.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const TEMPLATE_TICKET = 'c0000000-0000-4000-8000-000000000001';
const DAY = 86_400_000;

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

const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const OIDC_KID = 'guard-kid-1';
const SCHEDULER_KEY = 'surf_job_v1_' + '1'.repeat(64);
const SCIM_KEY = 'scim-guard-' + randomBytes(24).toString('hex');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const digestOf = (company, value) => sha256(`${company}:${value}`);
const b64url = value => Buffer.from(value).toString('base64url');

const oidc = {
  clientId: 'client-1',
  clientSecret: 'secret-1',
  codes: new Map(),
  respond: null,
  jwksKeys: [],
  origin: '',
  issuer: '',
};

function publicJwk() {
  const jwk = keyPair.publicKey.export({ format: 'jwk' });
  return { kty: 'RSA', use: 'sig', alg: 'RS256', kid: OIDC_KID, n: jwk.n, e: jwk.e };
}

function b64urlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function signClaims(claims) {
  const header = b64urlJson({ alg: 'RS256', typ: 'JWT', kid: OIDC_KID });
  const payload = b64urlJson(claims);
  const signature = createSign('RSA-SHA256').update(`${header}.${payload}`)
    .sign(keyPair.privateKey).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

function defaultOidcClaims(stored) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: oidc.issuer,
    sub: 'sub-alice-guard',
    aud: 'client-1',
    exp: now + 600,
    iat: now,
    nonce: stored.nonce,
  };
}

function validTokenResponse(claims = {}) {
  return ({ stored, accessToken }) => ({
    status: 200,
    contentType: 'application/json',
    text: JSON.stringify({
      id_token: signClaims({ ...defaultOidcClaims(stored), ...claims }),
      token_type: 'Bearer',
      expires_in: 3600,
      access_token: accessToken,
    }),
  });
}

let app;
let db;
let origin;
let bucket;
let bindingsSnapshot;
let baseCompany;
const sessionTokens = new Map();
const cookies = new Map();
const modules = new Map();

async function sourceModule(relative) {
  if (!modules.has(relative)) {
    const built = await build({
      entryPoints: [join(root, relative)],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'es2023',
      write: false,
    });
    const url = 'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64');
    modules.set(relative, import(url));
  }
  return modules.get(relative);
}

async function login(persona) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200, `${persona}: ${response.status} ${await response.clone().text()}`);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const token = await db.prepare(
    'SELECT token FROM local_sessions WHERE user_id=? ORDER BY expires_at DESC LIMIT 1',
  ).bind(persona).first('token');
  assert.ok(token, `session for ${persona}`);
  cookies.set(persona, cookie);
  sessionTokens.set(persona, token);
}

function requestFor(path, { method = 'POST', body, headers = {} } = {}) {
  const url = path.startsWith('http') ? path : 'http://127.0.0.1' + path;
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

async function contextFor(userId, request, {
  dbOverride, company = baseCompany, scheduler,
} = {}) {
  const lookup = dbOverride ?? db;
  const actor = await db.prepare(`SELECT id,role,name,department,authz_version
    FROM users WHERE id=? AND active=1`).bind(userId).first();
  assert.ok(actor, `active actor ${userId}`);
  const session = sessionTokens.get(userId)
    ?? await db.prepare('SELECT token FROM local_sessions WHERE user_id=? ORDER BY expires_at DESC LIMIT 1')
      .bind(userId).first('token') ?? '';
  return {
    db: lookup,
    actor,
    session,
    request,
    correlation: randomUUID(),
    company,
    ...(scheduler ? { scheduler } : {}),
  };
}

function sqlText(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function snapshot(tables) {
  const state = {};
  for (const table of tables) {
    const rows = (await db.prepare(`SELECT * FROM "${table}"`).all()).results;
    const values = rows.map(row => JSON.stringify(row)).sort().join('\n');
    state[table] = { count: rows.length, hash: createHash('sha256').update(values).digest('hex') };
  }
  return state;
}

async function rejection(action, { status, code, message, tables = [] }) {
  const beforeState = tables.length ? await snapshot(tables) : null;
  let error;
  let returned;
  try {
    returned = await action();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, `expected rejection; returned ${returned?.status ?? String(returned)}`);
  assert.equal(error.status, status, String(error));
  assert.equal(error.code, code, String(error));
  if (message !== undefined) assert.equal(error.message, message, String(error));
  if (beforeState) assert.deepEqual(await snapshot(tables), beforeState);
  return error;
}

function cookieValues(response, name) {
  const list = response.headers.getSetCookie?.() ?? [response.headers.get('set-cookie') ?? ''];
  return list.filter(value => value.startsWith(name + '=')).map(value => value.split(';')[0]);
}

async function expectResponseFailure(response, status, code, message) {
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { assert.fail(`invalid JSON ${response.status}: ${text.slice(0, 300)}`); }
  assert.equal(response.status, status, `${response.status}: ${text.slice(0, 300)}`);
  assert.equal(body.code, code);
  if (message !== undefined) assert.equal(body.message, message);
  assert.equal(typeof body.correlationId, 'string');
  return body;
}

async function insertTicket({
  requester = 'requester', group = 'helpdesk', assignee = 'agent', status = 'open',
  category = 'other', kind = 'incident', title = 'Guard ticket', impact = 2, urgency = 2,
} = {}) {
  const id = randomUUID();
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,kind,version)
    VALUES (?,?,?,?,?,?,?,?,?,?,'',?,?,?,1)`).bind(
    id, requester, title, 'guard fixture', category, impact, urgency,
    status, group, assignee, now, now, kind,
  ).run();
  return id;
}

async function insertOperation({
  actor = 'admin', action, target, detail = '{}', event = randomUUID(),
  operation = randomUUID(), occurredAt = new Date().toISOString(),
}) {
  await db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    event, actor, operation, action, target, 'a'.repeat(64), detail, randomUUID(), occurredAt,
  ).run();
  return event;
}

async function insertExternalStop(kind, target, stopped = true) {
  const event = await insertOperation({
    action: stopped ? 'external.stop' : 'external.resume',
    target: kind + (target ? ':' + target : ''),
    detail: JSON.stringify({ kind, target }),
  });
  const version = Number(await db.prepare(
    'SELECT coalesce(max(version),0)+1 AS version FROM external_stops',
  ).first('version'));
  await db.prepare(`INSERT INTO external_stops(version,kind,target,stopped,event_id,created_at)
    VALUES (?,?,?,?,?,?)`).bind(
    version, kind, target, stopped ? 1 : 0, event, new Date().toISOString(),
  ).run();
  return version;
}

function makeExternalClient(client, scopes, options = {}) {
  const key = 'surf_ext_v1_' + randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 3_600_000;
  const grant = {
    company: 'alpha', client, source: 'monitor', purpose: 'monitoring', enabled: true,
    mode: 'machine', coverage: 'group', groups: ['helpdesk'], scopes, expiresAt,
    ...options,
  };
  return {
    key,
    config: {
      grant,
      perMinute: 600,
      keys: [{ digest: digestOf('alpha', key), expiresAt }],
    },
  };
}

function wrapDb(base, onBatch) {
  const wrap = (sql, statement) => ({
    __sql: sql,
    __statement: statement,
    bind(...args) { return wrap(sql, statement.bind(...args)); },
    async first(...args) { return statement.first(...args); },
    async all(...args) { return statement.all(...args); },
    async run(...args) { return statement.run(...args); },
  });
  return {
    prepare(sql) { return wrap(sql, base.prepare(sql)); },
    async batch(statements) {
      onBatch(statements.map(entry => entry.__sql ?? ''));
      return base.batch(statements.map(entry => entry.__statement ?? entry));
    },
  };
}

function signedAttachmentToken(payload, secret) {
  const key = createHash('sha256').update(`surf-attachments-v1:${secret}`).digest();
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', key).update(body).digest('base64url');
  return `${body}.${signature}`;
}

function attachmentSessionBinding(session) {
  return sha256(session).slice(0, 24);
}

let attachmentId;
let attachmentSecret;
let attachmentEnv;

async function beginOidc() {
  const { oidcRoute } = await sourceModule('src/oidc.ts');
  const startUrl = new URL('http://127.0.0.1/api/v1/auth/sso/start');
  const started = await oidcRoute(new Request(startUrl), db, baseCompany, startUrl, randomUUID());
  assert.equal(started.status, 302);
  const setCookie = started.headers.get('set-cookie') ?? '';
  const match = /surf_oidc_tx_alpha=([^;]+)/.exec(setCookie);
  assert.ok(match, setCookie);
  const authorizeUrl = started.headers.get('location');
  const state = new URL(authorizeUrl).searchParams.get('state');
  return { binding: match[1], authorizeUrl, state };
}

async function completeOidc(flow, respond, { omitCode = false, sendCookie = true, stateOverride, bindingOverride } = {}) {
  oidc.respond = respond ?? validTokenResponse();
  const authorized = await fetch(flow.authorizeUrl, { redirect: 'manual' });
  assert.equal(authorized.status, 302, await authorized.clone().text());
  const callbackUrl = new URL(authorized.headers.get('location'));
  if (omitCode) callbackUrl.searchParams.delete('code');
  if (stateOverride !== undefined) {
    if (stateOverride === null) callbackUrl.searchParams.delete('state');
    else callbackUrl.searchParams.set('state', stateOverride);
  }
  const headers = {};
  if (sendCookie) headers.cookie = `surf_oidc_tx_alpha=${bindingOverride ?? flow.binding}`;
  const correlation = randomUUID();
  const { oidcRoute } = await sourceModule('src/oidc.ts');
  const beforeSessions = await snapshot(['local_sessions', 'surf_oidc_sessions']);
  const response = await oidcRoute(
    new Request(callbackUrl, { headers }), db, baseCompany, callbackUrl, correlation,
  );
  return { response, correlation, beforeSessions };
}

async function expectOidcFailure(attempt, code, message, { actorId } = {}) {
  const { response, correlation, beforeSessions } = await attempt;
  const body = await expectResponseFailure(response, 401, code, message);
  assert.equal(body.schemaVersion, 1);
  assert.equal(body.correlationId, correlation);
  assert.deepEqual(cookieValues(response, 'surf_session_alpha'), []);
  const audit = await db.prepare(
    "SELECT reason_code,actor_id FROM access_events WHERE correlation_id=? AND action='oidc.login'",
  ).bind(correlation).all();
  assert.ok(audit.results.some(row => row.reason_code === code),
    `audit rows: ${JSON.stringify(audit.results)}`);
  assert.equal(audit.results.some(row => row.reason_code === 'OK'), false,
    `unexpected successful login audit: ${JSON.stringify(audit.results)}`);
  if (actorId !== undefined) {
    assert.ok(audit.results.some(row => row.actor_id === actorId),
      `audit actors: ${JSON.stringify(audit.results)}`);
  }
  if (beforeSessions) {
    await expectNoOidcSessionResidue(beforeSessions, correlation);
  }
  return body;
}

async function expectNoOidcSessionResidue(beforeSessions, correlation) {
  assert.deepEqual(await snapshot(['local_sessions', 'surf_oidc_sessions']), beforeSessions,
    'rejected callback changed session tables');
  const success = await db.prepare(
    "SELECT 1 FROM access_events WHERE correlation_id=? AND action='oidc.login' AND reason_code='OK'",
  ).bind(correlation).first();
  assert.equal(success, null, 'rejected callback recorded a successful login');
}

before(async () => {
  oidc.jwksKeys = [publicJwk()];
  const send = (response, status, contentType, body) => {
    response.writeHead(status, { 'content-type': contentType, connection: 'close' });
    response.end(body);
  };
  const sendJson = (response, status, value) => send(response, status, 'application/json', JSON.stringify(value));
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, oidc.origin);
      if (url.pathname === '/oidc/.well-known/openid-configuration') {
        sendJson(response, 200, {
          issuer: oidc.issuer,
          authorization_endpoint: oidc.issuer + '/authorize',
          token_endpoint: oidc.issuer + '/token',
          jwks_uri: oidc.issuer + '/jwks',
          end_session_endpoint: oidc.issuer + '/logout',
        });
        return;
      }
      if (url.pathname === '/oidc/jwks') {
        sendJson(response, 200, { keys: oidc.jwksKeys });
        return;
      }
      if (url.pathname === '/oidc/authorize') {
        const params = Object.fromEntries(url.searchParams);
        if (params.response_type !== 'code' || params.code_challenge_method !== 'S256' ||
            !params.code_challenge || !params.redirect_uri || !params.client_id) {
          sendJson(response, 400, { error: 'invalid_request' });
          return;
        }
        const code = randomBytes(12).toString('hex');
        oidc.codes.set(code, {
          redirectUri: params.redirect_uri,
          challenge: params.code_challenge,
          nonce: params.nonce,
          state: params.state,
          clientId: params.client_id,
          used: false,
        });
        const target = new URL(params.redirect_uri);
        target.searchParams.set('code', code);
        target.searchParams.set('state', params.state ?? '');
        response.writeHead(302, { location: target.toString(), connection: 'close' });
        response.end();
        return;
      }
      if (url.pathname === '/oidc/token' && request.method === 'POST') {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        const expected = 'Basic ' + Buffer.from(`${oidc.clientId}:${oidc.clientSecret}`).toString('base64');
        if (request.headers.authorization !== expected) {
          sendJson(response, 401, { error: 'invalid_client' });
          return;
        }
        const stored = oidc.codes.get(body.get('code'));
        if (!stored || stored.used || body.get('grant_type') !== 'authorization_code' ||
            body.get('client_id') !== stored.clientId || body.get('redirect_uri') !== stored.redirectUri) {
          sendJson(response, 400, { error: 'invalid_grant' });
          return;
        }
        const verifier = body.get('code_verifier');
        const expectedChallenge = createHash('sha256').update(verifier ?? '').digest('base64url');
        if (!verifier || expectedChallenge !== stored.challenge) {
          sendJson(response, 400, { error: 'invalid_grant' });
          return;
        }
        stored.used = true;
        const accessToken = `access-${randomBytes(8).toString('hex')}`;
        const output = await (oidc.respond ?? validTokenResponse())({ stored, accessToken });
        send(response, output.status ?? 200, output.contentType ?? 'application/json', output.text);
        return;
      }
      sendJson(response, 404, { error: 'not_found' });
    } catch (error) {
      sendJson(response, 500, { error: String(error?.message ?? error) });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  oidc.origin = `http://127.0.0.1:${server.address().port}`;
  oidc.issuer = oidc.origin + '/oidc';
  oidc.server = server;
  const future = Date.now() + 86_400_000;
  app = await start({
    environment: 'development',
    company: {
      id: 'alpha',
      mode: 'demo',
      intake: true,
      channelDemo: true,
      proposals: 'open',
      approvers: ['manager'],
      scheduler: { keys: [{ digest: digestOf('alpha', SCHEDULER_KEY), expiresAt: future }] },
      scim: {
        provider: 'scim', perMinute: 600, linkOidc: false, allowReactivation: true,
        keys: [{ digest: digestOf('alpha', SCIM_KEY), expiresAt: future }],
      },
      oidc: {
        provider: 'okta',
        issuer: oidc.issuer,
        clientId: oidc.clientId,
        clientSecret: oidc.clientSecret,
        subjectClaim: 'sub',
        scopes: ['openid', 'profile', 'email'],
        requireMfa: false,
        requireVerifiedEmail: false,
        clockSkewSeconds: 60,
        disableLocalLogin: false,
      },
    },
  });
  db = app.db;
  origin = app.url.origin;
  bucket = await app.mf.getR2Bucket('ATTACHMENTS');
  bindingsSnapshot = await app.mf.getBindings();
  baseCompany = JSON.parse(bindingsSnapshot.SURF_COMPANY);
  for (const persona of ['requester', 'agent', 'admin', 'service-owner']) {
    await login(persona);
  }

  const bytes = Buffer.from('guard attachment body');
  attachmentId = randomUUID();
  const hash = sha256(bytes);
  const stagingKey = `quarantine/ticket/${TEMPLATE_TICKET}/${attachmentId}`;
  const objectKey = `approved/ticket/${TEMPLATE_TICKET}/${attachmentId}`;
  await bucket.put(objectKey, bytes, { sha256: hash, httpMetadata: { contentType: 'text/plain' } });
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO attachments
    (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,
     staging_key,object_key,inspected_sha256,inspected_size,inspected_type,scanner,inspection_attempts,
     created_at,inspected_at,promoted_at,version)
    VALUES (?,'ticket',?,'agent','guard.txt','text/plain',?,?,'public','approved',?,?,?,?,'text/plain',
      'synthetic',1,?,?,?,1)`).bind(
    attachmentId, TEMPLATE_TICKET, bytes.length, hash, stagingKey, objectKey,
    hash, bytes.length, now, now, now,
  ).run();
  attachmentSecret = bindingsSnapshot.ATTACHMENT_SIGNING_KEY;
  attachmentEnv = { ATTACHMENTS: bucket, ATTACHMENT_SIGNING_KEY: attachmentSecret };

  await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES ('oidc-alice-guard',?,'sub-alice-guard','Guard Alice','admin','IT',1,'alice-guard@example.test')`)
    .bind(oidc.issuer).run();
  await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES ('oidc-inactive-guard',?,'sub-inactive-guard','Guard Inactive','requester','IT',0,'inactive-guard@example.test')`)
    .bind(oidc.issuer).run();
});

after(async () => {
  if (app) await app.mf.dispose().catch(() => {});
  if (oidc.server) {
    oidc.server.closeAllConnections?.();
    await new Promise(resolve => oidc.server.close(resolve));
  }
});

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

test('asset creation refuses a requester before input validation', async () => {
  const { assetCreate } = await sourceModule('src/assets.ts');
  const ctx = await contextFor('requester', requestFor('/api/v1/assets', { body: {} }));
  await rejection(() => assetCreate(ctx), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['assets', 'operations'],
  });
});

test('asset import preview refuses an inactive default group', async () => {
  const { assetImportPreview } = await sourceModule('src/assets.ts');
  const groupId = 'inactive-' + randomUUID().slice(0, 8);
  await db.prepare('INSERT INTO support_groups(id,name,active) VALUES (?,?,0)')
    .bind(groupId, 'Inactive ' + groupId).run();
  const tag = 'IMP-' + randomUUID().slice(0, 8).toUpperCase();
  const csv = `資産ID,名称,分類,状態,担当グループ\n${tag},Imported guard,デバイス,在庫,\n`;
  const ctx = await contextFor('admin', requestFor('/api/v1/assets/import/preview', {
    body: { csv, hasHeader: true, defaultGroupId: groupId },
  }));
  await rejection(() => assetImportPreview(ctx), {
    status: 400, code: 'INVALID_INPUT', message: '既定の担当グループを確認してください。',
    tables: ['assets', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Assist reports and knowledge
// ---------------------------------------------------------------------------

test('assist report refuses a requester before query validation', async () => {
  const { assistReport } = await sourceModule('src/assist-report.ts');
  const url = new URL('http://127.0.0.1/api/v1/reports/assist?unexpected=1');
  const ctx = await contextFor('requester', new Request(url));
  await rejection(() => assistReport(ctx, url), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['operations'],
  });
});

test('knowledge assistance refuses a provider outside the recorded consent', async () => {
  const { knowledgeAssist } = await sourceModule('src/assist-knowledge.ts');
  const ticketId = await insertTicket({
    requester: 'requester', group: 'helpdesk', assignee: 'agent', status: 'open',
    category: 'software', impact: 1, urgency: 1, title: 'Knowledge guard ticket',
  });
  const eventId = randomUUID();
  const now = new Date().toISOString();
  await insertOperation({
    actor: 'requester', action: 'ticket.create', target: ticketId, event: eventId, occurredAt: now,
  });
  await db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?, 'agent','public',?,?)`).bind(
    randomUUID(), ticketId, '設定画面を開き、表示項目を選んで保存します。', now,
  ).run();
  await db.prepare(`UPDATE tickets SET status='resolved', resolved_at=?, version=version+1 WHERE id=?`)
    .bind(new Date(Date.now() + 1000).toISOString(), ticketId).run();
  await db.prepare(`INSERT INTO ticket_assist_runs
    (id,ticket_id,ticket_version,provider,model,consent,state,created_at,finished_at,knowledge_consent)
    VALUES (?,?,1,'local','local-extractive-v2','{}','ready',?,?,?)`).bind(
    eventId, ticketId, now, now, JSON.stringify(['openai']),
  ).run();
  const env = { OPENAI_API_KEY: 'guard-openai-key', OPENCODE_GO_API_KEY: 'guard-opencode-key' };
  const getCtx = await contextFor('agent', requestFor(`/api/v1/tickets/${ticketId}/assist/knowledge`, {
    method: 'GET',
  }));
  const candidateResponse = await knowledgeAssist(getCtx, ticketId, env);
  assert.equal(candidateResponse.status, 200);
  const { candidate } = await candidateResponse.json();
  assert.ok(candidate?.preview, JSON.stringify(candidate));
  const postCtx = await contextFor('agent', requestFor(`/api/v1/tickets/${ticketId}/assist/knowledge`, {
    body: {
      version: candidate.version, replyId: candidate.replyId, preview: candidate.preview,
      mode: 'new', provider: 'opencode-go', externalConsent: true,
    },
  }));
  await rejection(() => knowledgeAssist(postCtx, ticketId, env), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['article_drafts', 'assist_knowledge_runs', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

test('attachment download refuses a token whose issue event id is not a string', async () => {
  const { attachmentDownload } = await sourceModule('src/attachments.ts');
  const ctx = await contextFor('agent', new Request('http://127.0.0.1/'));
  const payload = {
    v: 1,
    a: attachmentId,
    t: 'ticket',
    i: TEMPLATE_TICKET,
    u: 'agent',
    s: attachmentSessionBinding(ctx.session),
    e: Math.floor(Date.now() / 1000) + 120,
    issueEventId: [randomUUID()],
  };
  const token = signedAttachmentToken(payload, attachmentSecret);
  const url = new URL(`http://127.0.0.1/api/v1/tickets/${TEMPLATE_TICKET}/attachments/${attachmentId}/download`);
  url.searchParams.set('token', token);
  await rejection(() => attachmentDownload(
    ctx, attachmentEnv, 'ticket', TEMPLATE_TICKET, attachmentId, url, { now: Date.now() },
  ), {
    status: 403, code: 'DOWNLOAD_TOKEN_INVALID', message: 'ダウンロードリンクが無効です。',
    tables: ['attachments', 'operations'],
  });
});

test('attachment download refuses a token bound to another user', async () => {
  const { attachmentDownload } = await sourceModule('src/attachments.ts');
  const ctx = await contextFor('agent', new Request('http://127.0.0.1/'));
  const payload = {
    v: 1,
    a: attachmentId,
    t: 'ticket',
    i: TEMPLATE_TICKET,
    u: 'requester',
    s: attachmentSessionBinding(ctx.session),
    e: Math.floor(Date.now() / 1000) + 120,
    issueEventId: randomUUID(),
  };
  const token = signedAttachmentToken(payload, attachmentSecret);
  const url = new URL(`http://127.0.0.1/api/v1/tickets/${TEMPLATE_TICKET}/attachments/${attachmentId}/download`);
  url.searchParams.set('token', token);
  await rejection(() => attachmentDownload(
    ctx, attachmentEnv, 'ticket', TEMPLATE_TICKET, attachmentId, url, { now: Date.now() },
  ), {
    status: 403, code: 'DOWNLOAD_TOKEN_INVALID', message: 'ダウンロードリンクが無効です。',
    tables: ['attachments', 'operations'],
  });
});

test('attachment download refuses a request without a token', async () => {
  const { attachmentDownload } = await sourceModule('src/attachments.ts');
  const url = new URL(`http://127.0.0.1/api/v1/tickets/${TEMPLATE_TICKET}/attachments/${attachmentId}/download`);
  const ctx = await contextFor('agent', new Request(url));
  await rejection(() => attachmentDownload(
    ctx, attachmentEnv, 'ticket', TEMPLATE_TICKET, attachmentId, url, { now: Date.now() },
  ), {
    status: 403, code: 'DOWNLOAD_TOKEN_INVALID', message: 'ダウンロードリンクが無効です。',
    tables: ['attachments', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Case viewers
// ---------------------------------------------------------------------------

test('delegated viewer binding refuses a missing token even when a stored row matches', async () => {
  const { boundViewer } = await sourceModule('src/case-viewers.ts');
  const client = 'guard-lookup';
  const company = { ...baseCompany, approvers: [], mode: 'demo' };
  const grant = { client, mode: 'delegated', viewerId: 'requester' };
  const tokenHash = sha256(JSON.stringify(['case.viewer', [company.id, company.run, client, null]]));
  const session = sessionTokens.get('requester');
  const authzVersion = await db.prepare('SELECT authz_version FROM users WHERE id=?')
    .bind('requester').first('authz_version');
  await db.prepare(`INSERT INTO surf_case_viewers
    (client_id,user_id,session_hash,authz_version,token_hash,expires_at)
    VALUES (?,?,?,?,?,?)`).bind(
    client, 'requester', session, authzVersion, tokenHash, Date.now() + 600_000,
  ).run();
  try {
    await rejection(() => boundViewer(db, company, grant, new Headers()), {
      status: 401, code: 'VIEWER_INVALID', message: '本人確認をやり直してください。',
      tables: ['surf_case_viewers'],
    });
  } finally {
    await db.prepare('DELETE FROM surf_case_viewers WHERE client_id=?').bind(client).run();
  }
});

// ---------------------------------------------------------------------------
// Catalog designer
// ---------------------------------------------------------------------------

test('catalog draft discard refuses a non-admin before parsing the body', async () => {
  const { catalogDesignerDiscardDraft } = await sourceModule('src/catalog-publication.ts');
  const ctx = await contextFor('agent', requestFor('/api/v1/catalog-designer/pc-loan/draft', {
    method: 'DELETE', body: {},
  }));
  await rejection(() => catalogDesignerDiscardDraft(ctx, 'pc-loan'), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['catalog_designer_drafts', 'operations'],
  });
});

test('catalog preview treats an inactive requester as absent', async () => {
  const { catalogDesignerPreview } = await sourceModule('src/catalog-publication.ts');
  const preview = async requesterId => catalogDesignerPreview(await contextFor('admin', requestFor(
    '/api/v1/catalog-designer/pc-loan/preview', { body: { requesterId, answers: {} } },
  )), 'pc-loan');
  assert.equal((await preview('requester')).status, 200);
  await rejection(() => preview('oidc-inactive-guard'), {
    status: 404, code: 'NOT_FOUND', tables: ['catalog_designer_drafts', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

test('change decision refuses an actor who is not the assigned approver', async () => {
  const { changeDecision } = await sourceModule('src/changes.ts');
  const id = randomUUID();
  const now = new Date().toISOString();
  const createEvent = await insertOperation({
    actor: 'admin', action: 'change.create', target: id, occurredAt: now,
  });
  const revisionEvent = await insertOperation({
    actor: 'admin', action: 'change.revise', target: id, occurredAt: now,
  });
  await db.prepare(`INSERT INTO changes
    (id,ticket_id,owner_id,approver_id,reviewer_id,created_by,created_event_id,state,version,revision,
     title,purpose,impact,risk,implementation_plan,test_plan,backout_plan,planned_start,planned_end,
     snapshot_hash,created_at,updated_at)
    VALUES (?,?,'agent','manager','service-owner','admin',?,'review',2,1,
      'Guard change','guard','guard','low','plan','test','backout','2030-01-01T00:00:00.000Z',
      '2030-01-02T00:00:00.000Z',?,?,?)`).bind(
    id, TEMPLATE_TICKET, createEvent, 'a'.repeat(64), now, now,
  ).run();
  await db.prepare(`INSERT INTO change_revisions
    (change_id,revision,snapshot,snapshot_hash,reason,actor_id,event_id,created_at)
    VALUES (?,1,'{}',?,'','admin',?,?)`).bind(
    id, 'a'.repeat(64), revisionEvent, now,
  ).run();
  const ctx = await contextFor('service-owner', requestFor(`/api/v1/changes/${id}/decision`, {
    body: {
      version: 2, decision: 'approve', reason: '',
      approvalId: randomUUID(), snapshotHash: 'a'.repeat(64),
    },
  }));
  await rejection(() => changeDecision(ctx, id), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['changes', 'change_revisions', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Channel and delivery
// ---------------------------------------------------------------------------

test('channel inbound refuses a non-requester before parsing the message', async () => {
  const { inbound } = await sourceModule('src/channel-demo.ts');
  const company = { ...baseCompany, channelDemo: true };
  const ctx = await contextFor('agent', requestFor('/internal', { method: 'GET' }), { company });
  await rejection(() => inbound(ctx, { channelCompany: 'alpha' }), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['surf_channel_messages', 'operations'],
  });
});

test('delivery processing refuses a non-admin before validating the body', async () => {
  const { deliveryProcess } = await sourceModule('src/delivery.ts');
  const ctx = await contextFor('agent', requestFor('/api/v1/deliveries/process', {
    body: { automatic: 'yes' },
  }));
  await rejection(() => deliveryProcess(ctx), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['operations'],
  });
});

test('work job approval refuses the ticket requester', async () => {
  const { workJobApprove } = await sourceModule('src/delivery.ts');
  const jobId = randomUUID();
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO delivery_work_jobs
    (id,ticket_id,kind,summary,payload,request_hash,state,created_by,next_attempt_at,result_event_id,
     created_at,updated_at,version)
    VALUES (?,?,'local_notice','Guard job','{}',?,'pending_approval','admin',?,?,?,?,1)`).bind(
    jobId, TEMPLATE_TICKET, randomUUID(), now, randomUUID(), now, now,
  ).run();
  const ctx = await contextFor('requester', requestFor(`/api/v1/work-jobs/${jobId}/approve`, {
    body: { version: 1, decision: 'approve', reason: '' },
  }));
  await rejection(() => workJobApprove(ctx, jobId), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['delivery_work_jobs', 'delivery_work_job_events', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Desk
// ---------------------------------------------------------------------------

test('merge preview refuses a source ticket the actor can see but cannot manage', async () => {
  const { mergePreview } = await sourceModule('src/desk-tickets.ts');
  const source = await insertTicket({
    requester: 'agent', group: 'platform', assignee: 'platform-agent',
    title: 'Visible source',
  });
  const target = await insertTicket({
    requester: 'requester', group: 'helpdesk', assignee: 'agent',
    title: 'Manageable target',
  });
  const url = new URL(`http://127.0.0.1/api/v1/tickets/${source}/merge?targetId=${target}`);
  const ctx = await contextFor('agent', new Request(url));
  await rejection(() => mergePreview(ctx, source, url), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['tickets', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Directory
// ---------------------------------------------------------------------------

test('directory operations refuse the protected scheduler account', async () => {
  const { userImpact, userRead, userUpdate } = await sourceModule('src/directory.ts');
  const readCtx = await contextFor('admin', requestFor('/api/v1/users/system-scheduler', { method: 'GET' }));
  const writeCtx = await contextFor('admin', requestFor('/api/v1/users/system-scheduler', {
    method: 'PATCH', body: {},
  }));
  const cases = [
    ['impact', () => userImpact(readCtx, 'system-scheduler')],
    ['read', () => userRead(readCtx, 'system-scheduler')],
    ['update', () => userUpdate(writeCtx, 'system-scheduler')],
  ];
  for (const [label, run] of cases) {
    await rejection(run, {
      status: 404, code: 'NOT_FOUND', message: '対象を表示できません。',
      tables: ['users'],
    });
    void label;
  }
});

// ---------------------------------------------------------------------------
// External proposal and draft intakes
// ---------------------------------------------------------------------------

test('external proposal intake refuses a stopped client before scope checks', async () => {
  const { externalProposals } = await sourceModule('src/incident-proposals.ts');
  const client = makeExternalClient('prop-stop', ['incident.read', 'proposal.read']);
  await insertExternalStop('case', 'prop-stop');
  const company = {
    ...baseCompany,
    caseClients: [...(baseCompany.caseClients ?? []), client.config],
  };
  const externalRef = 'guard-stop-' + randomUUID();
  const request = requestFor('/api/v1/external/incident-proposals', {
    headers: { authorization: 'Bearer ' + client.key },
    body: {
      externalRef, title: 'Guard proposal', description: 'Guard proposal detail',
      impact: 2, urgency: 2, topic: 'network', intakeVersion: '1',
    },
  });
  await rejection(() => externalProposals(db, company, request, randomUUID()), {
    status: 403, code: 'EXTERNAL_STOPPED', message: '管理者が外部との連携を停止しています。',
    tables: ['surf_incident_proposals', 'surf_proposal_payloads', 'surf_proposal_operations', 'operations'],
  });
});

test('external draft intake refuses a stopped client before policy checks', async () => {
  const { externalDrafts } = await sourceModule('src/request-drafts.ts');
  const client = makeExternalClient('draft-stop', ['draft.read']);
  await insertExternalStop('case', 'draft-stop');
  const company = {
    ...baseCompany,
    requestDrafts: [],
    caseClients: [...(baseCompany.caseClients ?? []), client.config],
  };
  const request = requestFor('/api/v1/external/request-drafts', {
    method: 'GET', headers: { authorization: 'Bearer ' + client.key },
  });
  await rejection(() => externalDrafts(db, company, request, randomUUID(), 'request-drafts'), {
    status: 403, code: 'EXTERNAL_STOPPED', message: '管理者が外部との連携を停止しています。',
    tables: ['surf_request_drafts', 'surf_draft_operations'],
  });
});

test('external draft intake refuses a client without a draft policy', async () => {
  const { externalDrafts } = await sourceModule('src/request-drafts.ts');
  const client = makeExternalClient('draft-policy', ['draft.read']);
  const company = {
    ...baseCompany,
    requestDrafts: [],
    caseClients: [...(baseCompany.caseClients ?? []), client.config],
  };
  const request = requestFor('/api/v1/external/request-drafts', {
    method: 'GET', headers: { authorization: 'Bearer ' + client.key },
  });
  await rejection(() => externalDrafts(db, company, request, randomUUID(), 'request-drafts'), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['surf_request_drafts', 'surf_draft_operations'],
  });
});

// ---------------------------------------------------------------------------
// OIDC
// ---------------------------------------------------------------------------

test('OIDC ID token rejects an unknown signing key', async () => {
  const flow = await beginOidc();
  const unknown = b64urlJson({ alg: 'RS256', typ: 'JWT', kid: 'not-present' });
  const payload = b64urlJson({
    iss: oidc.issuer, sub: 'sub-alice-guard', aud: 'client-1',
    exp: Math.floor(Date.now() / 1000) + 600,
  });
  const token = `${unknown}.${payload}.AA`;
  await expectOidcFailure(completeOidc(flow, () => ({
    status: 200, contentType: 'application/json',
    text: JSON.stringify({ id_token: token, token_type: 'Bearer', expires_in: 3600, access_token: 'access' }),
  })), 'OIDC_KEY_UNKNOWN', 'ID トークンの署名鍵を確認できません。');
});

test('OIDC token exchange rejects a non-success token endpoint response', async () => {
  const flow = await beginOidc();
  await expectOidcFailure(completeOidc(flow, () => ({
    status: 400,
    contentType: 'application/json',
    text: JSON.stringify({
      id_token: `${b64urlJson({})}.${b64urlJson({})}.AA`,
      token_type: 'Bearer', expires_in: 3600, access_token: 'access',
    }),
  })), 'OIDC_TOKEN_ERROR', '認証トークンを取得できません。');
});

test('OIDC token exchange rejects a malformed token endpoint body', async () => {
  const flow = await beginOidc();
  await expectOidcFailure(completeOidc(flow, () => ({
    status: 200, contentType: 'application/json', text: '{invalid',
  })), 'OIDC_TOKEN_ERROR', '認証トークンを取得できません。');
});

test('OIDC callback rejects a missing state even when a state row matches the coerced value', async () => {
  const { oidcRoute } = await sourceModule('src/oidc.ts');
  const binding = 'guard-binding-' + randomUUID();
  const stateHash = sha256('null');
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO surf_oidc_states
    (state_hash,binding_hash,nonce,code_verifier,redirect_uri,return_to,expires_at,consumed_at,created_at)
    VALUES (?,?,?,?,?,'#home',?,NULL,?)`).bind(
    stateHash, sha256(binding), 'nonce', 'verifier',
    'http://127.0.0.1/api/v1/auth/sso/callback', Math.floor(Date.now() / 1000) + 300, now,
  ).run();
  try {
    const url = new URL('http://127.0.0.1/api/v1/auth/sso/callback');
    const correlation = randomUUID();
    const beforeSessions = await snapshot(['local_sessions', 'surf_oidc_sessions']);
    const response = await oidcRoute(new Request(url, {
      headers: { cookie: `surf_oidc_tx_alpha=${binding}` },
    }), db, baseCompany, url, correlation);
    await expectResponseFailure(
      response, 401, 'OIDC_STATE_INVALID', 'サインインの状態を確認できません。',
    );
    await expectNoOidcSessionResidue(beforeSessions, correlation);
    const row = await db.prepare('SELECT consumed_at FROM surf_oidc_states WHERE state_hash=?')
      .bind(stateHash).first();
    assert.equal(row?.consumed_at, null);
  } finally {
    await db.prepare('DELETE FROM surf_oidc_states WHERE state_hash=?').bind(stateHash).run();
  }
});

test('OIDC callback rejects a missing binding cookie even when a state row matches an empty binding', async () => {
  const { oidcRoute } = await sourceModule('src/oidc.ts');
  const state = 'guard-state-' + randomUUID();
  const stateHash = sha256(state);
  const bindingHash = sha256('');
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO surf_oidc_states
    (state_hash,binding_hash,nonce,code_verifier,redirect_uri,return_to,expires_at,consumed_at,created_at)
    VALUES (?,?,?,?,?,'#home',?,NULL,?)`).bind(
    stateHash, bindingHash, 'nonce', 'verifier',
    'http://127.0.0.1/api/v1/auth/sso/callback', Math.floor(Date.now() / 1000) + 300, now,
  ).run();
  try {
    const url = new URL(`http://127.0.0.1/api/v1/auth/sso/callback?state=${encodeURIComponent(state)}`);
    const correlation = randomUUID();
    const beforeSessions = await snapshot(['local_sessions', 'surf_oidc_sessions']);
    const response = await oidcRoute(
      new Request(url), db, baseCompany, url, correlation,
    );
    await expectResponseFailure(
      response, 401, 'OIDC_STATE_INVALID', 'サインインの状態を確認できません。',
    );
    await expectNoOidcSessionResidue(beforeSessions, correlation);
    const row = await db.prepare('SELECT consumed_at FROM surf_oidc_states WHERE state_hash=?')
      .bind(stateHash).first();
    assert.equal(row?.consumed_at, null);
  } finally {
    await db.prepare('DELETE FROM surf_oidc_states WHERE state_hash=?').bind(stateHash).run();
  }
});

test('OIDC callback rejects an inactive subject even if the account is reactivated during the batch', async () => {
  const flow = await beginOidc();
  const expiredToken = 'guard-expired-' + randomUUID();
  await db.prepare('INSERT INTO local_sessions(token,user_id,expires_at) VALUES (?,?,1)')
    .bind(expiredToken, 'admin').run();
  await db.prepare(`CREATE TRIGGER test_reactivate_oidc_user AFTER DELETE ON local_sessions
    WHEN OLD.token=${sqlText(expiredToken)}
    BEGIN UPDATE users SET active=1 WHERE id='oidc-inactive-guard'; END`).run();
  try {
    await expectOidcFailure(
      completeOidc(flow, validTokenResponse({ sub: 'sub-inactive-guard' })),
      'OIDC_SUBJECT_INACTIVE', 'このアカウントは無効です。',
      { actorId: 'oidc-inactive-guard' },
    );
    const user = await db.prepare("SELECT active FROM users WHERE id='oidc-inactive-guard'").first();
    assert.equal(Number(user?.active), 0);
    const expired = await db.prepare('SELECT token FROM local_sessions WHERE token=?').bind(expiredToken).first();
    assert.ok(expired, 'expired session row must remain untouched');
  } finally {
    await db.prepare('DROP TRIGGER IF EXISTS test_reactivate_oidc_user').run();
    await db.prepare('DELETE FROM local_sessions WHERE token=?').bind(expiredToken).run();
    await db.prepare("UPDATE users SET active=0 WHERE id='oidc-inactive-guard'").run();
    await db.prepare("DELETE FROM local_sessions WHERE user_id='oidc-inactive-guard'").run();
    await db.prepare("DELETE FROM surf_oidc_sessions WHERE token NOT IN (SELECT token FROM local_sessions)").run();
  }
});

test('OIDC callback rejects a session insert whose change count is not one', async () => {
  const flow = await beginOidc();
  await db.prepare(`CREATE TRIGGER test_extra_oidc_session AFTER INSERT ON local_sessions
    WHEN NEW.user_id='oidc-alice-guard'
    BEGIN
      INSERT INTO local_sessions(token,user_id,expires_at)
        VALUES (NEW.token || '-extra',NEW.user_id,NEW.expires_at);
    END`).run();
  try {
    const { response, correlation } = await completeOidc(
      flow, validTokenResponse({ sub: 'sub-alice-guard' }),
    );
    const body = await expectResponseFailure(
      response, 401, 'OIDC_SUBJECT_INACTIVE', 'このアカウントは無効です。',
    );
    assert.equal(body.schemaVersion, 1);
    assert.equal(body.correlationId, correlation);
    assert.deepEqual(cookieValues(response, 'surf_session_alpha'), []);
  } finally {
    await db.prepare('DROP TRIGGER IF EXISTS test_extra_oidc_session').run();
    await db.prepare("DELETE FROM local_sessions WHERE user_id='oidc-alice-guard'").run();
    await db.prepare('DELETE FROM surf_oidc_sessions WHERE token NOT IN (SELECT token FROM local_sessions)').run();
  }
});

// ---------------------------------------------------------------------------
// Outages
// ---------------------------------------------------------------------------

test('outage unlink refuses a requester before looking up the outage', async () => {
  const { outageUnlink } = await sourceModule('src/outages.ts');
  const ctx = await contextFor('requester', requestFor(
    `/api/v1/outages/${randomUUID()}/tickets/${randomUUID()}/unlink`,
  ));
  await rejection(() => outageUnlink(ctx, randomUUID(), randomUUID()), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['outage_tickets', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Schedules
// ---------------------------------------------------------------------------

test('schedule creation refuses a requester before input validation', async () => {
  const { scheduleCreate } = await sourceModule('src/schedules.ts');
  const ctx = await contextFor('requester', requestFor('/api/v1/schedules', { body: {} }));
  await rejection(() => scheduleCreate(ctx), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['ticket_schedules', 'operations'],
  });
});

test('schedule update refuses a staff member who cannot manage the schedule group', async () => {
  const { scheduleUpdate } = await sourceModule('src/schedules.ts');
  const id = randomUUID();
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO ticket_schedules
    (id,name,kind,title,description,category,ticket_kind,impact,urgency,group_id,requester_id,
     frequency,every,at_time,starts_on,skip_if_open,active,created_by,version,created_at,updated_at)
    VALUES (?,?,'recurring',?,'','other','request',2,2,'platform','admin',
      'daily',1,'09:00','2030-01-01',1,1,'admin',1,?,?)`).bind(
    id, 'Guard schedule', 'Guard schedule title', now, now,
  ).run();
  const ctx = await contextFor('agent', requestFor(`/api/v1/schedules/${id}`, {
    method: 'PATCH',
    body: {
      version: 2, name: 'Guard schedule', kind: 'recurring', title: 'Guard schedule title',
      description: '', category: 'other', ticketKind: 'request', impact: 2, urgency: 2,
      groupId: 'platform', assigneeId: null, active: true, frequency: 'daily', every: 1,
      time: '09:00', startsOn: '2030-01-01', skipIfOpen: true,
    },
  }));
  await rejection(() => scheduleUpdate(ctx, id), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['ticket_schedules', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// SCIM
// ---------------------------------------------------------------------------

async function attachScimAdmin() {
  const scimId = randomUUID();
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO surf_scim_users
    (id,user_id,user_name,external_id,given_name,family_name,formatted_name,employee_number,
     manager_ref,created_at,updated_at)
    VALUES (?,?,?,NULL,'Guard','Admin','Guard Admin',NULL,NULL,?,?)`).bind(
    scimId, 'admin', `admin-${scimId}@example.test`, now, now,
  ).run();
  return scimId;
}

async function scimCall(method, scimId, body) {
  const headers = {
    authorization: 'Bearer ' + SCIM_KEY,
    accept: 'application/scim+json',
  };
  if (body !== undefined) headers['content-type'] = 'application/scim+json';
  return fetch(`${origin}/api/v1/scim/v2/Users/${scimId}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function expectScimRefusal(response, detail) {
  const body = await response.json();
  assert.equal(response.status, 403, JSON.stringify(body));
  assert.deepEqual(body.schemas, ['urn:ietf:params:scim:api:messages:2.0:Error']);
  assert.equal(body.status, '403');
  assert.equal(body.detail, detail);
  return body;
}

test('SCIM PUT and PATCH refuse an administrator before parsing input', async () => {
  const scimId = await attachScimAdmin();
  const beforeRow = await db.prepare('SELECT * FROM surf_scim_users WHERE id=?').bind(scimId).first();
  const beforeAudit = await db.prepare("SELECT count(*) AS n FROM access_events WHERE action='scim.user.update'")
    .first('n');
  try {
    for (const method of ['PUT', 'PATCH']) {
      const response = await scimCall(method, scimId, {});
      await expectScimRefusal(response, 'Privileged account cannot be modified through SCIM');
    }
    assert.deepEqual(await db.prepare('SELECT * FROM surf_scim_users WHERE id=?').bind(scimId).first(), beforeRow);
    assert.equal(
      await db.prepare("SELECT count(*) AS n FROM access_events WHERE action='scim.user.update'").first('n'),
      beforeAudit,
    );
  } finally {
    await db.prepare('DELETE FROM surf_scim_users WHERE id=?').bind(scimId).run();
  }
});

test('SCIM DELETE refuses an administrator before starting the write batch', async () => {
  const { scimRoute } = await sourceModule('src/scim.ts');
  const scimId = await attachScimAdmin();
  const beforeRow = await db.prepare('SELECT * FROM surf_scim_users WHERE id=?').bind(scimId).first();
  const beforeUser = await db.prepare("SELECT active FROM users WHERE id='admin'").first();
  const batches = [];
  const wrapped = wrapDb(db, sqls => batches.push(sqls.join('\n')));
  try {
    const url = new URL(`http://127.0.0.1/api/v1/scim/v2/Users/${scimId}`);
    const response = await scimRoute(new Request(url, {
      method: 'DELETE', headers: { authorization: 'Bearer ' + SCIM_KEY, accept: 'application/scim+json' },
    }), wrapped, baseCompany, url, randomUUID());
    await expectScimRefusal(response, 'Privileged account cannot be modified through SCIM');
    assert.ok(
      !batches.some(sql => /surf_scim_gates|UPDATE surf_scim_users SET deleted_at|UPDATE users SET active/.test(sql)),
      'no SCIM mutation batch should be started',
    );
    assert.deepEqual(await db.prepare('SELECT * FROM surf_scim_users WHERE id=?').bind(scimId).first(), beforeRow);
    assert.deepEqual(await db.prepare("SELECT active FROM users WHERE id='admin'").first(), beforeUser);
  } finally {
    await db.prepare('DELETE FROM surf_scim_users WHERE id=?').bind(scimId).run();
  }
});

// ---------------------------------------------------------------------------
// SLA
// ---------------------------------------------------------------------------

test('SLA alert scan refuses a requester', async () => {
  const { scanTicketSlaAlerts } = await sourceModule('src/ticket-sla.ts');
  const ctx = await contextFor('requester', requestFor('/api/v1/sla/alerts/scan', { body: {} }));
  await rejection(() => scanTicketSlaAlerts(ctx), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['ticket_sla_alerts', 'operations'],
  });
});

// ---------------------------------------------------------------------------
// Workflow runtime
// ---------------------------------------------------------------------------

let runtimeItemReady = false;
async function ensureRuntimeCatalog() {
  if (runtimeItemReady) return;
  const form = additionalForms().find(item => item.itemId === 'trial-laptop');
  assert.ok(form, 'trial-laptop form');
  const headers = { origin, cookie: cookies.get('admin'), 'content-type': 'application/json' };
  const created = await fetch(origin + '/api/v1/catalog-designer', {
    method: 'POST',
    headers: { ...headers, 'idempotency-key': randomUUID() },
    body: JSON.stringify(form),
  });
  assert.equal(created.status, 201, await created.clone().text());
  const createdBody = await created.json();
  const published = await fetch(origin + '/api/v1/catalog-designer/trial-laptop/publish', {
    method: 'POST',
    headers: { ...headers, 'idempotency-key': randomUUID() },
    body: JSON.stringify({ draftVersion: createdBody.draft.version, expectedRevision: 0 }),
  });
  assert.equal(published.status, 200, await published.clone().text());
  runtimeItemReady = true;
}

test('runtime request read with a mail query refuses an actor who cannot decide', async () => {
  const { runtimeRequestRead } = await sourceModule('src/workflow-runtime.ts');
  await ensureRuntimeCatalog();
  const created = await fetch(origin + '/api/v1/requests', {
    method: 'POST',
    headers: {
      origin, cookie: cookies.get('requester'), 'content-type': 'application/json',
      'idempotency-key': randomUUID(),
    },
    body: JSON.stringify({
      itemId: 'trial-laptop', revision: 1,
      answers: {
        subject: '佐藤 美咲', phone: '000-1111', device: 'model-B',
        start: '2029-01-03', delivery: '手渡し',
      },
    }),
  });
  assert.equal(created.status, 201, await created.clone().text());
  const { targetId: requestId } = await created.json();
  const url = new URL(`http://127.0.0.1/api/v1/requests/${requestId}?mail=not-a-uuid`);
  const ctx = await contextFor('requester', new Request(url));
  await rejection(() => runtimeRequestRead(ctx, requestId), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    tables: ['catalog_requests', 'operations'],
  });
});

test('an approval mail is accepted only in a company and only by a well-formed identifier', async () => {
  const { runtimeRequestRead } = await sourceModule('src/workflow-runtime.ts');
  await ensureRuntimeCatalog();
  const created = await fetch(origin + '/api/v1/requests', {
    method: 'POST',
    headers: {
      origin, cookie: cookies.get('requester'), 'content-type': 'application/json',
      'idempotency-key': randomUUID(),
    },
    body: JSON.stringify({
      itemId: 'trial-laptop', revision: 1,
      answers: {
        subject: '佐藤 美咲', phone: '000-1111', device: 'model-B',
        start: '2029-01-03', delivery: '手渡し',
      },
    }),
  });
  assert.equal(created.status, 201, await created.clone().text());
  const { targetId: requestId } = await created.json();
  // The mail itself is presented as current, so only the checks before it can refuse.
  const currentMail = {
    prepare: sql => (/^SELECT 1 FROM surf_current_approval_mail/.test(sql)
      ? db.prepare('SELECT 1 WHERE ? IS NOT NULL AND ? IS NOT NULL AND ? IS NOT NULL') : db.prepare(sql)),
    batch: statements => db.batch(statements),
  };
  const read = async (mail, change = {}) => {
    const url = new URL(`http://127.0.0.1/api/v1/requests/${requestId}?mail=${mail}`);
    const ctx = await contextFor('manager', new Request(url), { dbOverride: currentMail });
    return runtimeRequestRead({ ...ctx, ...change }, requestId);
  };
  assert.equal((await read(randomUUID())).status, 200);
  const refused = {
    status: 403, code: 'MAIL_UNAVAILABLE', message: 'この承認メールは利用できません。承認待ち一覧を確認してください。',
    tables: ['catalog_requests', 'operations'],
  };
  await rejection(() => read('not-a-uuid'), refused);
  await rejection(() => read(randomUUID(), { company: undefined }), refused);
});

// ---------------------------------------------------------------------------
// Scheduled entry point
// ---------------------------------------------------------------------------

function schedulerRequest(key) {
  const headers = {
    authorization: 'Bearer ' + SCHEDULER_KEY,
    'x-surf-runner-company': 'alpha',
    'content-type': 'application/json',
  };
  if (key !== undefined) headers['idempotency-key'] = key;
  return new Request('http://127.0.0.1/api/v1/scheduled/draflow', {
    method: 'POST', headers, body: '{}',
  });
}

test('scheduled route refuses a malformed operation key', async () => {
  const { scheduledRoute } = await sourceModule('src/scheduled.ts');
  const request = schedulerRequest('not-a-uuid');
  const url = new URL(request.url);
  await rejection(() => scheduledRoute(request, db, baseCompany, url, randomUUID()), {
    status: 400, code: 'OPERATION_ID_REQUIRED', message: '有効な操作IDが必要です。',
    tables: ['operations', 'surf_scheduled_runs'],
  });
});

test('scheduled route refuses a missing operation key', async () => {
  const { scheduledRoute } = await sourceModule('src/scheduled.ts');
  const request = schedulerRequest();
  const url = new URL(request.url);
  await rejection(() => scheduledRoute(request, db, baseCompany, url, randomUUID()), {
    status: 400, code: 'OPERATION_ID_REQUIRED', message: '有効な操作IDが必要です。',
    tables: ['operations', 'surf_scheduled_runs'],
  });
});

test('scheduled route refuses to run while its own account is absent', async () => {
  const { scheduledRoute } = await sourceModule('src/scheduled.ts');
  const request = schedulerRequest(randomUUID());
  const url = new URL(request.url);
  // Rows refer to the account, so its absence is presented by the connection only.
  const absent = {
    prepare: sql => db.prepare(sql.replace("id = 'system-scheduler'", "id = 'system-scheduler' AND 0")),
    batch: statements => db.batch(statements),
  };
  await rejection(() => scheduledRoute(request, absent, baseCompany, url, randomUUID()), {
    status: 503, code: 'SCHEDULER_NOT_READY', message: '定時の処理の開始準備ができていません。',
    tables: ['operations', 'surf_scheduled_runs'],
  });
});

// ---------------------------------------------------------------------------
// Governance
// ---------------------------------------------------------------------------

async function insertAuditorGrant(userId, grantedAt) {
  const id = randomUUID();
  const event = await insertOperation({ action: 'governance.auditor.grant', target: id });
  await db.prepare(`INSERT INTO governance_auditor_grants
    (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
    VALUES (?,?,'admin',?,?,?,?,'guard',?,?)`).bind(
    id, userId, new Date(grantedAt).toISOString(), new Date(grantedAt + DAY).toISOString(),
    new Date(grantedAt - DAY).toISOString(), new Date(grantedAt).toISOString(),
    event, new Date(grantedAt).toISOString(),
  ).run();
  return id;
}

test('external stop read is refused when the audit grant changes during the read', async () => {
  const { governanceRoute } = await sourceModule('src/governance.ts');
  const now = Date.now();
  await insertAuditorGrant('requester', now - 60_000);
  const read = async dbOverride => governanceRoute(await contextFor(
    'requester', requestFor('/api/v1/governance/external-stops', { method: 'GET' }), { dbOverride },
  ), new URL('http://127.0.0.1/api/v1/governance/external-stops'));
  assert.equal((await read(db)).status, 200);
  const replaced = {
    prepare: sql => db.prepare(sql),
    async batch(statements) {
      const rows = await db.batch(statements);
      await insertAuditorGrant('requester', now - 30_000);
      return rows;
    },
  };
  await rejection(() => read(replaced), {
    status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
  });
});
