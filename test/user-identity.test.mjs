import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../local/runtime.mjs';

const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const kid = 'identity-kid-1';
const issuerTenant = '11111111-1111-4111-8111-111111111111';
const b64url = value => Buffer.from(value).toString('base64url');
const sha256b64url = value => createHash('sha256').update(value).digest('base64url');

function publicJwk() {
  const jwk = keyPair.publicKey.export({ format: 'jwk' });
  return { kty: 'RSA', use: 'sig', alg: 'RS256', kid, n: jwk.n, e: jwk.e };
}

function signJwt(claims) {
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
  const body = b64url(JSON.stringify(claims));
  const data = `${head}.${body}`;
  const signature = createSign('RSA-SHA256').update(data).sign(keyPair.privateKey);
  return `${data}.${signature.toString('base64url')}`;
}

async function startStub() {
  const stub = {
    clientId: 'client-identity',
    subject: 'sub-default',
    oid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    tid: issuerTenant,
    codes: new Map(),
    origin: '',
    issuer: '',
  };
  const sendJson = (response, status, value) => {
    response.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    response.end(JSON.stringify(value));
  };
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, stub.origin);
      if (url.pathname === '/oidc/.well-known/openid-configuration') {
        sendJson(response, 200, {
          issuer: stub.issuer,
          authorization_endpoint: stub.issuer + '/authorize',
          token_endpoint: stub.issuer + '/token',
          jwks_uri: stub.issuer + '/jwks',
        });
        return;
      }
      if (url.pathname === '/oidc/jwks') {
        sendJson(response, 200, { keys: [publicJwk()] });
        return;
      }
      if (url.pathname === '/oidc/authorize') {
        const params = url.searchParams;
        if (params.get('response_type') !== 'code' ||
            params.get('code_challenge_method') !== 'S256' ||
            !params.get('code_challenge') || !params.get('redirect_uri') ||
            !params.get('client_id')) {
          sendJson(response, 400, { error: 'invalid_request' });
          return;
        }
        const code = randomBytes(12).toString('hex');
        stub.codes.set(code, {
          redirectUri: params.get('redirect_uri'),
          challenge: params.get('code_challenge'),
          nonce: params.get('nonce'),
          clientId: params.get('client_id'),
          used: false,
        });
        const target = new URL(params.get('redirect_uri'));
        target.searchParams.set('code', code);
        target.searchParams.set('state', params.get('state') ?? '');
        response.writeHead(302, { location: target.toString(), connection: 'close' });
        response.end();
        return;
      }
      if (url.pathname === '/oidc/token' && request.method === 'POST') {
        let raw = '';
        for await (const chunk of request) raw += chunk;
        const form = new URLSearchParams(raw);
        const stored = stub.codes.get(form.get('code'));
        const verifier = form.get('code_verifier');
        if (!stored || stored.used || form.get('grant_type') !== 'authorization_code' ||
            form.get('client_id') !== stored.clientId ||
            form.get('redirect_uri') !== stored.redirectUri ||
            !verifier || sha256b64url(verifier) !== stored.challenge) {
          sendJson(response, 400, { error: 'invalid_grant' });
          return;
        }
        stored.used = true;
        const now = Math.floor(Date.now() / 1000);
        sendJson(response, 200, {
          id_token: signJwt({
            iss: stub.issuer,
            sub: stub.subject,
            oid: stub.oid,
            tid: stub.tid,
            aud: stored.clientId,
            exp: now + 600,
            iat: now,
            nonce: stored.nonce,
            amr: ['pwd', 'mfa'],
            email: 'identity@example.test',
            email_verified: true,
          }),
          token_type: 'Bearer',
          expires_in: 3600,
        });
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
  stub.origin = `http://127.0.0.1:${server.address().port}`;
  stub.issuer = stub.origin + '/oidc';
  stub.close = async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve()));
  };
  return stub;
}

function oidcConfig(extra = {}) {
  return {
    provider: 'okta',
    issuer: stub.issuer,
    clientId: stub.clientId,
    subjectClaim: 'sub',
    requireMfa: false,
    requireVerifiedEmail: false,
    scopes: ['openid', 'profile', 'email'],
    clockSkewSeconds: 60,
    disableLocalLogin: false,
    ...extra,
  };
}

let dir;
let stub;
let oktaApp;
let entraApp;
let plainApp;
let admin;
let entraAdmin;
let plainAdmin;

async function launch(company) {
  const app = await start({ persist: join(dir, 'data-' + randomBytes(4).toString('hex')), company });
  return app;
}

function call(app, path, cookie, body, method, key = crypto.randomUUID()) {
  const headers = { origin: app.origin ?? app.url.origin };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    headers['idempotency-key'] = key;
  }
  return fetch((app.origin ?? app.url.origin) + '/api/v1/' + path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function responseJson(response) {
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { response, body, text };
}

async function login(app, persona) {
  const { response, text } = await responseJson(await call(app, 'local/login', null, { persona }));
  assert.equal(response.status, 200, text);
  return response.headers.get('set-cookie').split(';')[0];
}

function cookieFor(response, name) {
  const headers = response.headers.getSetCookie?.() ??
    (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')] : []);
  const value = headers.find(entry => entry.startsWith(name + '='));
  return value ? value.split(';')[0] : '';
}

async function beginOidcLogin(app, { subject = stub.subject, oid = stub.oid, tid = stub.tid } = {}) {
  stub.subject = subject;
  stub.oid = oid;
  stub.tid = tid;
  const started = await fetch(app.url.origin + '/api/v1/auth/sso/start', { redirect: 'manual' });
  assert.equal(started.status, 302, await started.text());
  const tx = cookieFor(started, 'surf_oidc_tx_alpha');
  assert.ok(tx);
  const authorizeUrl = new URL(started.headers.get('location'));
  const authorize = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(authorize.status, 302, await authorize.text());
  const callbackUrl = authorize.headers.get('location');
  return { tx, callbackUrl };
}

async function finishOidcLogin({ tx, callbackUrl }) {
  const response = await fetch(callbackUrl, {
    redirect: 'manual', headers: { cookie: tx },
  });
  return {
    response,
    session: cookieFor(response, 'surf_session_alpha'),
    body: await response.json().catch(() => null),
  };
}

async function oidcLogin(app, options) {
  return finishOidcLogin(await beginOidcLogin(app, options));
}

let userSeq = 0;
async function createUser(app, cookie, fields) {
  userSeq += 1;
  const body = {
    name: `固有ID 利用者 ${userSeq}`,
    email: `identity-${userSeq}-${randomBytes(3).toString('hex')}@example.test`,
    role: 'requester',
    ...fields,
  };
  const { response, body: data, text } = await responseJson(await call(app, 'users', cookie, body));
  assert.equal(response.status, 201, text);
  return { ...data, body };
}

async function snapshot(app) {
  const [users, operations, notes, sessions] = await Promise.all([
    app.db.prepare('SELECT * FROM users ORDER BY id').all(),
    app.db.prepare('SELECT * FROM operations ORDER BY event_id').all(),
    app.db.prepare('SELECT * FROM operation_notes ORDER BY event_id').all(),
    app.db.prepare('SELECT * FROM local_sessions ORDER BY token').all(),
  ]);
  return {
    users: users.results,
    operations: operations.results,
    notes: notes.results,
    sessions: sessions.results,
  };
}

async function expectUnchanged(app, path, cookie, body, method, status) {
  const before = await snapshot(app);
  const result = await responseJson(await call(app, path, cookie, body, method));
  assert.equal(result.response.status, status, result.text);
  assert.deepEqual(await snapshot(app), before);
  return result;
}

async function userRow(app, id) {
  return app.db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-user-identity-'));
  stub = await startStub();
  oktaApp = await launch({
    id: 'alpha', mode: 'demo', oidc: oidcConfig(),
    scim: {
      provider: 'okta', perMinute: 120, linkOidc: false,
      keys: [{ digest: 'a'.repeat(64), expiresAt: Date.now() + 86400000 }],
    },
  });
  entraApp = await launch({
    id: 'alpha', mode: 'demo',
    oidc: oidcConfig({ provider: 'entra', subjectClaim: 'oid_tid', tenantId: issuerTenant }),
  });
  plainApp = await launch({ id: 'alpha', mode: 'demo' });
  admin = await login(oktaApp, 'admin');
  entraAdmin = await login(entraApp, 'admin');
  plainAdmin = await login(plainApp, 'admin');
  for (const app of [oktaApp, entraApp, plainApp]) app.origin = app.url.origin;
});

after(async () => {
  await Promise.all([oktaApp, entraApp, plainApp].map(app => app?.mf.dispose()));
  await stub?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('registers with an IdP ID, signs in and links an existing user afterwards', async () => {
  const created = await createUser(oktaApp, admin, {
    name: 'OIDC 登録者', email: `alice-${randomBytes(3).toString('hex')}@example.test`,
    external_id: 'sub-alice-1',
  });
  const row = await userRow(oktaApp, created.targetId);
  assert.equal(row.issuer, stub.issuer);
  assert.equal(row.subject, 'sub-alice-1');

  const detail = (await responseJson(await call(oktaApp, 'users/' + created.targetId, admin))).body;
  assert.equal(detail.identity.status, 'linked');
  assert.equal(detail.identity.external_id, 'sub-alice-1');
  assert.equal(detail.identity.input, 'sub');
  assert.equal(detail.identity.managed_by_scim, false);
  assert.equal(detail.identity.editable, true);
  assert.equal(detail.identity.reason_required, true);

  const first = await oidcLogin(oktaApp, { subject: 'sub-alice-1' });
  assert.equal(first.response.status, 303, JSON.stringify(first.body));
  assert.ok(first.session);
  const me = (await responseJson(await call(oktaApp, 'me', first.session))).body;
  assert.equal(me.user.id, created.targetId);
  assert.equal(me.user.role, 'requester');
  assert.equal((await call(oktaApp, 'users', first.session)).status, 403);

  const promoted = await responseJson(await call(oktaApp, 'users/' + created.targetId, admin, {
    version: detail.user.version, role: 'admin',
  }, 'PATCH'));
  assert.equal(promoted.response.status, 200, promoted.text);
  assert.equal((await call(oktaApp, 'me', first.session)).status, 401);
  const second = await oidcLogin(oktaApp, { subject: 'sub-alice-1' });
  assert.equal(second.response.status, 303, JSON.stringify(second.body));
  assert.equal((await call(oktaApp, 'users', second.session)).status, 200);
  assert.equal((await call(oktaApp, 'audit', second.session)).status, 200);

  const local = await createUser(oktaApp, admin, { name: '後から紐付け' });
  const localRow = await userRow(oktaApp, local.targetId);
  assert.equal(localRow.issuer, 'urn:surf:local');
  assert.equal(localRow.subject, local.targetId);
  const localDetail = (await responseJson(await call(oktaApp, 'users/' + local.targetId, admin))).body;
  assert.deepEqual(localDetail.identity, {
    status: 'unlinked', external_id: null, managed_by_scim: false,
    input: 'sub', editable: true, reason_required: false,
  });
  const beforeLink = await oidcLogin(oktaApp, { subject: 'sub-after' });
  assert.equal(beforeLink.response.status, 403);
  assert.equal(beforeLink.body.code, 'OIDC_SUBJECT_UNMAPPED');
  assert.equal(beforeLink.session, '');

  const linked = await responseJson(await call(oktaApp, 'users/' + local.targetId + '/identity', admin, {
    version: localDetail.user.version, external_id: 'sub-after',
  }, 'PUT'));
  assert.equal(linked.response.status, 200, linked.text);
  assert.equal(linked.body.identity.status, 'linked');
  assert.equal(linked.body.identity.external_id, 'sub-after');
  const linkedRow = await userRow(oktaApp, local.targetId);
  assert.equal(linkedRow.issuer, stub.issuer);
  assert.equal(linkedRow.subject, 'sub-after');
  const afterLink = await oidcLogin(oktaApp, { subject: 'sub-after' });
  assert.equal(afterLink.response.status, 303, JSON.stringify(afterLink.body));
  assert.equal((await responseJson(await call(oktaApp, 'me', afterLink.session))).body.user.id, local.targetId);

  const list = (await responseJson(await call(oktaApp, 'users', admin))).body;
  assert.equal(list.oidc.input, 'sub');
  assert.equal(list.users.some(user => Object.hasOwn(user, 'identity')), false);
});

test('changing the link ends sessions, rejects the old subject and keeps the reason out of operations', async () => {
  const created = await createUser(oktaApp, admin, { external_id: 'sub-old' });
  const oldLogin = await oidcLogin(oktaApp, { subject: 'sub-old' });
  assert.equal(oldLogin.response.status, 303);
  assert.equal((await call(oktaApp, 'me', oldLogin.session)).status, 200);
  const oldTokens = (await oktaApp.db.prepare(
    'SELECT token FROM local_sessions WHERE user_id = ?').bind(created.targetId).all()).results.map(row => row.token);
  assert.ok(oldTokens.length > 0);
  const detail = (await responseJson(await call(oktaApp, 'users/' + created.targetId, admin))).body;
  const marker = `REASON-IDENTITY-${randomBytes(5).toString('hex')}`;
  const changed = await responseJson(await call(oktaApp, 'users/' + created.targetId + '/identity', admin, {
    version: detail.user.version, external_id: 'sub-new', reason: marker,
  }, 'PUT'));
  assert.equal(changed.response.status, 200, changed.text);
  assert.equal(changed.text.includes(marker), false);

  assert.equal((await call(oktaApp, 'me', oldLogin.session)).status, 401);
  assert.equal(Number(await oktaApp.db.prepare(
    'SELECT count(*) AS n FROM local_sessions WHERE user_id = ?').bind(created.targetId).first('n')), 0);
  const placeholders = oldTokens.map(() => '?').join(',');
  assert.equal(Number(await oktaApp.db.prepare(
    `SELECT count(*) AS n FROM surf_oidc_sessions WHERE token IN (${placeholders})`)
    .bind(...oldTokens).first('n')), 0);

  const oldSubject = await oidcLogin(oktaApp, { subject: 'sub-old' });
  assert.equal(oldSubject.response.status, 403);
  assert.equal(oldSubject.body.code, 'OIDC_SUBJECT_UNMAPPED');
  assert.equal(oldSubject.session, '');
  const newSubject = await oidcLogin(oktaApp, { subject: 'sub-new' });
  assert.equal(newSubject.response.status, 303);
  assert.equal((await responseJson(await call(oktaApp, 'me', newSubject.session))).body.user.id, created.targetId);

  const operations = await oktaApp.db.prepare('SELECT * FROM operations ORDER BY event_id').all();
  assert.equal(JSON.stringify(operations.results).includes(marker), false);
  const operation = await oktaApp.db.prepare(`SELECT event_id, detail FROM operations
    WHERE action = 'user.identity.update' AND target_id = ? ORDER BY occurred_at DESC, rowid DESC LIMIT 1`)
    .bind(created.targetId).first();
  assert.ok(operation);
  const parsed = JSON.parse(operation.detail);
  assert.deepEqual(parsed, {
    before: { issuer: stub.issuer, subject: 'sub-old' },
    after: { issuer: stub.issuer, subject: 'sub-new' },
    reasonRecorded: true,
  });
  const note = await oktaApp.db.prepare('SELECT note FROM operation_notes WHERE event_id = ?')
    .bind(operation.event_id).first();
  assert.equal(note.note, marker);
  const audit = await responseJson(await call(oktaApp, 'audit?q=' + encodeURIComponent(created.targetId), admin));
  assert.equal(audit.response.status, 200);
  assert.equal(audit.text.includes(marker), false);
  const auditEvent = audit.body.events.find(event => event.event_id === operation.event_id);
  assert.ok(auditEvent);
  assert.equal(auditEvent.detail.includes(marker), false);
  assert.equal(JSON.parse(auditEvent.detail).reasonRecorded, true);
});

test('oid_tid uses the tenant prefix internally and displays and normalizes only the GUID', async () => {
  const guid = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';
  const lower = guid.toLowerCase();
  const created = await createUser(entraApp, entraAdmin, { external_id: guid });
  const row = await userRow(entraApp, created.targetId);
  assert.equal(row.issuer, stub.issuer);
  assert.equal(row.subject, `${issuerTenant}:${lower}`);
  const detail = (await responseJson(await call(entraApp, 'users/' + created.targetId, entraAdmin))).body;
  assert.equal(detail.identity.input, 'oid');
  assert.equal(detail.identity.external_id, lower);
  assert.equal(detail.identity.status, 'linked');

  const login = await oidcLogin(entraApp, { oid: lower, tid: issuerTenant });
  assert.equal(login.response.status, 303, JSON.stringify(login.body));
  assert.equal((await responseJson(await call(entraApp, 'me', login.session))).body.user.id, created.targetId);

  const nextGuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const changed = await responseJson(await call(entraApp, 'users/' + created.targetId + '/identity', entraAdmin, {
    version: detail.user.version, external_id: nextGuid, reason: 'Entra の変更',
  }, 'PUT'));
  assert.equal(changed.response.status, 200, changed.text);
  assert.equal((await call(entraApp, 'me', login.session)).status, 401);
  const oldId = await oidcLogin(entraApp, { oid: lower, tid: issuerTenant });
  assert.equal(oldId.response.status, 403);
  assert.equal(oldId.body.code, 'OIDC_SUBJECT_UNMAPPED');
  const newId = await oidcLogin(entraApp, { oid: nextGuid, tid: issuerTenant });
  assert.equal(newId.response.status, 303);
  assert.equal((await responseJson(await call(entraApp, 'me', newId.session))).body.user.id, created.targetId);
  const updated = (await responseJson(await call(entraApp, 'users/' + created.targetId, entraAdmin))).body;
  assert.equal(updated.identity.external_id, nextGuid);
  assert.equal((await userRow(entraApp, created.targetId)).subject, `${issuerTenant}:${nextGuid}`);
});

test('rejects each invalid identity change without touching users, operations, notes or sessions', async () => {
  const linked = await createUser(oktaApp, admin, { external_id: 'sub-reject-1' });
  const other = await createUser(oktaApp, admin, { name: '別人 固有ID', external_id: 'sub-reject-2' });
  const local = await createUser(oktaApp, admin);

  const agent = await login(oktaApp, 'agent');
  await expectUnchanged(oktaApp, 'users/' + linked.targetId + '/identity', agent, {
    version: 1, external_id: 'sub-non-admin', reason: '権限なし',
  }, 'PUT', 403);

  const current = (await responseJson(await call(oktaApp, 'users/' + linked.targetId, admin))).body;
  await expectUnchanged(oktaApp, 'users/admin/identity', admin, {
    version: 1, external_id: 'sub-self', reason: '自分',
  }, 'PUT', 403);
  await expectUnchanged(oktaApp, 'users/surf-assist/identity', admin, {
    version: 1, external_id: 'sub-assist', reason: '保護',
  }, 'PUT', 403);
  await expectUnchanged(oktaApp, 'users/' + linked.targetId + '/identity', admin, {
    version: current.user.version, external_id: 'sub-reject-2', reason: '重複',
  }, 'PUT', 409);

  const duplicate = await expectUnchanged(oktaApp, 'users/agent/identity', admin, {
    version: 1, external_id: 'sub-reject-1', reason: '重複',
  }, 'PUT', 409);
  const agentRow = await userRow(oktaApp, 'agent');
  assert.equal(duplicate.body.message.includes(agentRow.name), false);

  await expectUnchanged(oktaApp, 'users/' + linked.targetId + '/identity', admin, {
    version: current.user.version, external_id: 'sub-control\nbad', reason: '形式',
  }, 'PUT', 400);
  await expectUnchanged(oktaApp, 'users/' + linked.targetId + '/identity', admin, {
    version: current.user.version, external_id: 'x'.repeat(256), reason: '長い',
  }, 'PUT', 400);
  await expectUnchanged(oktaApp, 'users/' + linked.targetId + '/identity', admin, {
    version: current.user.version, external_id: '', reason: '空',
  }, 'PUT', 400);
  await expectUnchanged(oktaApp, 'users/' + linked.targetId + '/identity', admin, {
    version: current.user.version, external_id: 'sub-reject-1', reason: '同じ値',
  }, 'PUT', 400);
  await expectUnchanged(oktaApp, 'users/' + linked.targetId + '/identity', admin, {
    version: current.user.version, external_id: 'sub-reject-3',
  }, 'PUT', 400);
  await expectUnchanged(oktaApp, 'users/' + linked.targetId + '/identity', admin, {
    version: current.user.version, external_id: 'sub-reject-3', reason: 'あ'.repeat(501),
  }, 'PUT', 400);
  await expectUnchanged(oktaApp, 'users/' + linked.targetId + '/identity', admin, {
    version: current.user.version + 1, external_id: 'sub-reject-3', reason: '古い版',
  }, 'PUT', 409);

  await oktaApp.db.prepare(`INSERT INTO surf_scim_users
    (id,user_id,user_name,external_id,given_name,family_name,formatted_name,employee_number,manager_ref,created_at,updated_at,deleted_at)
    VALUES (?,?,?,NULL,'SCIM','管理','SCIM 管理','','',?,?,NULL)`)
    .bind(crypto.randomUUID(), local.targetId, `scim-${local.targetId}`, new Date().toISOString(), new Date().toISOString())
    .run();
  const scimDetail = (await responseJson(await call(oktaApp, 'users/' + local.targetId, admin))).body;
  assert.equal(scimDetail.identity.managed_by_scim, true);
  assert.equal(scimDetail.identity.editable, false);
  const managed = await expectUnchanged(oktaApp, 'users/' + local.targetId + '/identity', admin, {
    version: scimDetail.user.version, external_id: 'sub-scim-blocked', reason: 'SCIM',
  }, 'PUT', 409);
  assert.equal(managed.body.code, 'SCIM_MANAGED');

  const entraCurrent = (await responseJson(await call(entraApp, 'users/requester', entraAdmin))).body;
  await expectUnchanged(entraApp, 'users/requester/identity', entraAdmin, {
    version: entraCurrent.user.version, external_id: 'not-a-guid', reason: '形式',
  }, 'PUT', 400);

  const plain = await createUser(plainApp, plainAdmin);
  const plainBefore = await snapshot(plainApp);
  const plainResult = await responseJson(await call(plainApp, 'users/' + plain.targetId + '/identity', plainAdmin, {
    version: plain.user.version, external_id: 'sub-without-oidc',
  }, 'PUT'));
  assert.equal(plainResult.response.status, 400, plainResult.text);
  assert.deepEqual(await snapshot(plainApp), plainBefore);

  const noTenant = await launch({
    id: 'alpha', mode: 'demo',
    oidc: oidcConfig({ provider: 'entra', subjectClaim: 'oid_tid' }),
  });
  try {
    const noTenantAdmin = await login(noTenant, 'admin');
    const noTenantBefore = await snapshot(noTenant);
    const result = await responseJson(await call(noTenant, 'users', noTenantAdmin, {
      name: 'テナントなし', email: `no-tenant-${randomBytes(3).toString('hex')}@example.test`,
      external_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    }));
    assert.equal(result.response.status, 400, result.text);
    assert.match(result.body.message, /tenantId/);
    assert.deepEqual(await snapshot(noTenant), noTenantBefore);
  } finally {
    await noTenant.mf.dispose();
  }
});

test('concurrent, swapped or duplicated identity writes converge on one owner', async () => {
  const left = await createUser(oktaApp, admin);
  const right = await createUser(oktaApp, admin);
  const [a, b] = await Promise.all([
    call(oktaApp, 'users/' + left.targetId + '/identity', admin, {
      version: left.user.version, external_id: 'sub-race',
    }, 'PUT'),
    call(oktaApp, 'users/' + right.targetId + '/identity', admin, {
      version: right.user.version, external_id: 'sub-race',
    }, 'PUT'),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [200, 409], await Promise.all([a.clone().text(), b.clone().text()]).then(x => x.join('\n')));
  const owners = await oktaApp.db.prepare(`SELECT id FROM users
    WHERE issuer = ? AND subject = 'sub-race'`).bind(stub.issuer).all();
  assert.equal(owners.results.length, 1);
  assert.ok([left.targetId, right.targetId].includes(owners.results[0].id));
  const operations = await oktaApp.db.prepare(`SELECT count(*) AS n FROM operations
    WHERE action = 'user.identity.update' AND target_id IN (?, ?)`)
    .bind(left.targetId, right.targetId).first('n');
  assert.equal(Number(operations), 1);
});

test('idempotent replay writes once, including replay after the user becomes linked', async () => {
  const created = await createUser(oktaApp, admin);
  const key = crypto.randomUUID();
  const body = { version: created.user.version, external_id: 'sub-idempotent' };
  const first = await responseJson(await call(oktaApp, 'users/' + created.targetId + '/identity', admin, body, 'PUT', key));
  assert.equal(first.response.status, 200, first.text);
  assert.equal(first.body.replay, false);
  const firstRow = await userRow(oktaApp, created.targetId);
  assert.equal(firstRow.subject, 'sub-idempotent');
  const second = await responseJson(await call(oktaApp, 'users/' + created.targetId + '/identity', admin, body, 'PUT', key));
  assert.equal(second.response.status, 200, second.text);
  assert.equal(second.body.replay, true);
  const secondRow = await userRow(oktaApp, created.targetId);
  assert.equal(secondRow.subject, 'sub-idempotent');
  assert.equal(secondRow.version, firstRow.version);
  assert.equal(Number(await oktaApp.db.prepare(
    'SELECT count(*) AS n FROM operations WHERE operation_id = ? AND action = ?')
    .bind(key, 'user.identity.update').first('n')), 1);
  const wrong = await responseJson(await call(oktaApp, 'users/' + created.targetId + '/identity', admin, {
    ...body, external_id: 'sub-idempotent-other',
  }, 'PUT', key));
  assert.equal(wrong.response.status, 409, wrong.text);

  const createKey = crypto.randomUUID();
  const createBody = {
    name: '再送 固有ID', email: `create-replay-${randomBytes(3).toString('hex')}@example.test`,
    external_id: 'sub-create-replay',
  };
  const c1 = await responseJson(await call(oktaApp, 'users', admin, createBody, 'POST', createKey));
  assert.equal(c1.response.status, 201, c1.text);
  const c2 = await responseJson(await call(oktaApp, 'users', admin, createBody, 'POST', createKey));
  assert.equal(c2.response.status, 200, c2.text);
  assert.equal(c2.body.replay, true);
  assert.equal(c2.body.targetId, c1.body.targetId);
  assert.equal(Number(await oktaApp.db.prepare(
    'SELECT count(*) AS n FROM users WHERE email = ?').bind(createBody.email).first('n')), 1);
  assert.equal(Number(await oktaApp.db.prepare(
    "SELECT count(*) AS n FROM operations WHERE operation_id = ? AND action = 'user.create'")
    .bind(createKey).first('n')), 1);
  const detail = JSON.parse(await oktaApp.db.prepare(
    "SELECT detail FROM operations WHERE operation_id = ? AND action = 'user.create'")
    .bind(createKey).first('detail'));
  assert.equal(detail.after.external_id, 'sub-create-replay');
});

test('create keeps the old input and audit detail without external_id and adds them only when set', async () => {
  async function digest(action, input) {
    return createHash('sha256').update(JSON.stringify([action, input])).digest('hex');
  }
  const plainKey = crypto.randomUUID();
  const plainBody = {
    name: '従来 登録', email: `plain-create-${randomBytes(3).toString('hex')}@example.test`,
  };
  const plainResult = await responseJson(await call(oktaApp, 'users', admin, plainBody, 'POST', plainKey));
  assert.equal(plainResult.response.status, 201, plainResult.text);
  const plainOp = await oktaApp.db.prepare(
    "SELECT request_hash, detail FROM operations WHERE action = 'user.create' AND operation_id = ?")
    .bind(plainKey).first();
  const plainArray = [plainBody.name, plainBody.email, null, null, 'requester', true, null, []];
  assert.equal(plainOp.request_hash, await digest('user.create', plainArray));
  const plainDetail = JSON.parse(plainOp.detail);
  assert.equal(Object.hasOwn(plainDetail.after, 'external_id'), false);
  const plainRow = await userRow(oktaApp, plainResult.body.targetId);
  assert.equal(plainRow.issuer, 'urn:surf:local');
  assert.equal(plainRow.subject, plainRow.id);

  const linkedKey = crypto.randomUUID();
  const linkedBody = {
    name: '固有ID 登録', email: `linked-create-${randomBytes(3).toString('hex')}@example.test`,
    external_id: 'sub-create-audit',
  };
  const linkedResult = await responseJson(await call(oktaApp, 'users', admin, linkedBody, 'POST', linkedKey));
  assert.equal(linkedResult.response.status, 201, linkedResult.text);
  const linkedOp = await oktaApp.db.prepare(
    "SELECT request_hash, detail FROM operations WHERE action = 'user.create' AND operation_id = ?")
    .bind(linkedKey).first();
  const linkedArray = [linkedBody.name, linkedBody.email, null, null, 'requester', true, null, [], 'sub-create-audit'];
  assert.equal(linkedOp.request_hash, await digest('user.create', linkedArray));
  const linkedDetail = JSON.parse(linkedOp.detail);
  assert.equal(linkedDetail.after.external_id, 'sub-create-audit');
});

test('the OIDC callback session insert rejects a subject changed after the user select', async () => {
  const created = await createUser(oktaApp, admin, { external_id: 'sub-mid-flow' });
  const { tx, callbackUrl } = await beginOidcLogin(oktaApp, { subject: 'sub-mid-flow' });
  const oidcSessionsBefore = Number(await oktaApp.db.prepare(
    'SELECT count(*) AS n FROM surf_oidc_sessions').first('n'));
  const trigger = `identity_mid_${randomBytes(4).toString('hex')}`;
  await oktaApp.db.batch([
    oktaApp.db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at) VALUES (?,?,1)`)
      .bind('expired-race-token', created.targetId),
    oktaApp.db.prepare(`CREATE TRIGGER ${trigger} BEFORE DELETE ON local_sessions
      WHEN OLD.token = 'expired-race-token'
      BEGIN UPDATE users SET subject = 'sub-moved-mid-flow' WHERE id = '${created.targetId}'; END`),
  ]);
  try {
    const result = await finishOidcLogin({ tx, callbackUrl });
    assert.notEqual(result.response.status, 303);
    assert.equal(result.session, '');
    assert.equal(Number(await oktaApp.db.prepare(
      'SELECT count(*) AS n FROM local_sessions WHERE user_id = ?').bind(created.targetId).first('n')), 0);
    assert.equal(Number(await oktaApp.db.prepare(
      'SELECT count(*) AS n FROM surf_oidc_sessions').first('n')), oidcSessionsBefore);
    const row = await userRow(oktaApp, created.targetId);
    assert.equal(row.subject, 'sub-moved-mid-flow');
  } finally {
    await oktaApp.db.prepare(`DROP TRIGGER IF EXISTS ${trigger}`).run();
  }
});

test('an environment without OIDC keeps GET and POST responses unchanged', async () => {
  const plain = await createUser(plainApp, plainAdmin, { name: 'OIDC なし 登録' });
  const detail = await responseJson(await call(plainApp, 'users/' + plain.targetId, plainAdmin));
  assert.equal(detail.response.status, 200, detail.text);
  assert.equal(Object.hasOwn(detail.body, 'identity'), false);
  const list = await responseJson(await call(plainApp, 'users', plainAdmin));
  assert.equal(list.response.status, 200, list.text);
  assert.equal(Object.hasOwn(list.body, 'oidc'), false);
  assert.equal(list.body.users.some(user => Object.hasOwn(user, 'identity')), false);

  const before = await snapshot(plainApp);
  const rejected = await responseJson(await call(plainApp, 'users', plainAdmin, {
    name: 'OIDC なし 固有ID', email: `no-oidc-${randomBytes(3).toString('hex')}@example.test`,
    external_id: 'sub-no-oidc',
  }));
  assert.equal(rejected.response.status, 400, rejected.text);
  assert.deepEqual(await snapshot(plainApp), before);
  const detailAfter = await responseJson(await call(plainApp, 'users/' + plain.targetId, plainAdmin));
  assert.deepEqual(detailAfter.body, detail.body);
});
