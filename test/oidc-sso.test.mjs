import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, generateKeyPairSync, randomBytes, createSign } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { companyOptions } from '../local/company.mjs';
import { publishContractors } from '../local/contractor-demo.mjs';
import { publishAdditionalForms } from '../local/phase3-catalog.mjs';
import { site, ok, temporary } from './company-helpers.mjs';

const keyPairs = {
  k1: { kid: 'kid-1', pair: generateKeyPairSync('rsa', { modulusLength: 2048 }) },
  k2: { kid: 'kid-2', pair: generateKeyPairSync('rsa', { modulusLength: 2048 }) },
};

const b64url = value => Buffer.from(value).toString('base64url');
const sha256b64url = value => createHash('sha256').update(value).digest('base64url');
const atHash = value => createHash('sha256').update(value).digest().subarray(0, 16).toString('base64url');

function publicJwk(id) {
  const jwk = keyPairs[id].pair.publicKey.export({ format: 'jwk' });
  return { kty: 'RSA', use: 'sig', alg: 'RS256', kid: keyPairs[id].kid, n: jwk.n, e: jwk.e };
}

function signJwt(header, claims, keyId) {
  const head = b64url(JSON.stringify(header));
  const body = b64url(JSON.stringify(claims));
  const data = `${head}.${body}`;
  const signature = createSign('RSA-SHA256').update(data).sign(keyPairs[keyId].pair.privateKey);
  return `${data}.${signature.toString('base64url')}`;
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function startStub(t, options = {}) {
  const stub = {
    path: options.path ?? '/oidc',
    clientId: options.clientId ?? 'client-okta',
    clientSecret: options.clientSecret ?? 'secret-okta',
    confidential: options.confidential ?? true,
    subject: options.subject ?? 'sub-alice',
    includeEmail: options.includeEmail ?? true,
    baseClaims: { ...(options.baseClaims ?? {}) },
    current: options.current ?? 'k1',
    exposed: options.exposed ?? ['k1'],
    discoveryHits: 0,
    jwksHits: 0,
    tokenHits: 0,
    authorizeHits: 0,
    discoveryOverride: undefined,
    discoveryStatus: undefined,
    jwksStatus: undefined,
    codes: new Map(),
    tokenOptions: {},
    lastAuthorize: null,
    lastToken: null,
    origin: '',
    issuer: '',
  };
  const send = (response, status, contentType, body) => {
    response.writeHead(status, { 'content-type': contentType, 'connection': 'close' });
    response.end(body);
  };
  const sendJson = (response, status, value) => send(response, status, 'application/json', JSON.stringify(value));
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, stub.origin);
      if (url.pathname === stub.path + '/.well-known/openid-configuration') {
        stub.discoveryHits++;
        if (stub.discoveryStatus) { send(response, stub.discoveryStatus, 'text/plain', 'failed'); return; }
        const discovery = stub.discoveryOverride ?? {
          issuer: stub.issuer,
          authorization_endpoint: stub.issuer + '/authorize',
          token_endpoint: stub.issuer + '/token',
          jwks_uri: stub.issuer + '/jwks',
          end_session_endpoint: stub.issuer + '/logout',
        };
        sendJson(response, 200, discovery);
        return;
      }
      if (url.pathname === stub.path + '/jwks') {
        stub.jwksHits++;
        if (stub.jwksStatus) { send(response, stub.jwksStatus, 'text/plain', 'failed'); return; }
        sendJson(response, 200, { keys: stub.exposed.map(publicJwk) });
        return;
      }
      if (url.pathname === stub.path + '/authorize') {
        stub.authorizeHits++;
        const params = Object.fromEntries(url.searchParams);
        stub.lastAuthorize = params;
        if (params.response_type !== 'code' || params.code_challenge_method !== 'S256' ||
            !params.code_challenge || !params.redirect_uri || !params.client_id) {
          sendJson(response, 400, { error: 'invalid_request' });
          return;
        }
        const code = randomBytes(12).toString('hex');
        stub.codes.set(code, {
          redirectUri: params.redirect_uri,
          challenge: params.code_challenge,
          nonce: params.nonce,
          state: params.state,
          clientId: params.client_id,
          used: false,
        });
        const target = new URL(params.redirect_uri);
        target.searchParams.set('code', code);
        target.searchParams.set('state', params.state);
        response.writeHead(302, { location: target.toString(), connection: 'close' });
        response.end();
        return;
      }
      if (url.pathname === stub.path + '/token' && request.method === 'POST') {
        const body = new URLSearchParams(await readBody(request));
        stub.tokenHits++;
        stub.lastToken = { body, authorization: request.headers.authorization ?? '' };
        const opts = stub.tokenOptions ?? {};
        if (opts.fault === 'server') { send(response, 500, 'text/plain', 'upstream failure'); return; }
        if (opts.fault === 'invalid_grant') { sendJson(response, 400, { error: 'invalid_grant' }); return; }
        if (opts.fault === 'malformed') { send(response, 200, 'application/json', '{'); return; }
        if (body.get('grant_type') !== 'authorization_code') {
          sendJson(response, 400, { error: 'unsupported_grant_type' });
          return;
        }
        const stored = stub.codes.get(body.get('code'));
        if (!stored || stored.used || body.get('redirect_uri') !== stored.redirectUri ||
            body.get('client_id') !== stored.clientId) {
          sendJson(response, 400, { error: 'invalid_grant' });
          return;
        }
        if (stub.confidential) {
          const expected = 'Basic ' + Buffer.from(`${stub.clientId}:${stub.clientSecret}`).toString('base64');
          if (request.headers.authorization !== expected) {
            sendJson(response, 401, { error: 'invalid_client' });
            return;
          }
        }
        const verifier = body.get('code_verifier');
        if (!verifier || sha256b64url(verifier) !== stored.challenge) {
          sendJson(response, 400, { error: 'invalid_grant' });
          return;
        }
        stored.used = true;
        const accessToken = opts.omitAccessToken ? undefined : `access-${randomBytes(8).toString('hex')}`;
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          iss: stub.issuer,
          sub: stub.subject,
          aud: stored.clientId,
          exp: now + 600,
          iat: now,
          nonce: stored.nonce,
          amr: ['pwd', 'mfa'],
          ...(stub.includeEmail ? { email: 'alice@example.test', email_verified: true } : {}),
          ...(accessToken ? { at_hash: atHash(accessToken) } : {}),
          ...stub.baseClaims,
          ...(opts.claims ?? {}),
        };
        if (opts.mutate) opts.mutate(claims, accessToken);
        const header = { alg: 'RS256', typ: 'JWT', kid: keyPairs[stub.current].kid };
        if (opts.header) opts.header(header);
        let idToken;
        if (header.alg === 'none') {
          idToken = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}.`;
        } else {
          idToken = signJwt(header, claims, opts.signWith ?? stub.current);
          if (opts.tamperPayload) {
            const parts = idToken.split('.');
            parts[1] = b64url(JSON.stringify({ ...claims, tampered: true, email: 'attacker@evil.example' }));
            idToken = parts.join('.');
          }
        }
        const output = { id_token: idToken, token_type: 'Bearer', expires_in: 3600 };
        if (accessToken !== undefined) output.access_token = accessToken;
        sendJson(response, 200, output);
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
  stub.issuer = stub.origin + stub.path;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve()));
  });
  return stub;
}

function cookieHeader(response, name) {
  const list = response.headers.getSetCookie?.() ?? [];
  return list.find(value => value.startsWith(name + '=')) ?? '';
}

function cookiePair(response, name) {
  const header = cookieHeader(response, name);
  return header ? header.split(';')[0] : '';
}

function sessionCookie(response, company = 'alpha') {
  return cookiePair(response, `surf_session_${company}`);
}

function oidcConfig(stub, overrides = {}) {
  return {
    provider: 'okta',
    issuer: stub.issuer,
    clientId: stub.clientId,
    ...(stub.confidential ? { clientSecret: stub.clientSecret } : {}),
    requireMfa: true,
    requireVerifiedEmail: true,
    ...overrides,
  };
}

async function addUser(app, values) {
  await app.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active)
    VALUES (?,?,?,?,?,?,?)`).bind(
    values.id, values.issuer, values.subject, values.name ?? values.id,
    values.role ?? 'admin', values.department ?? 'IT', values.active ?? 1,
  ).run();
}

async function beginLogin(app, query = '') {
  const startResponse = await fetch(app.origin + '/api/v1/auth/sso/start' + query, { redirect: 'manual' });
  assert.equal(startResponse.status, 302, await startResponse.text().catch(() => ''));
  const tx = cookieHeader(startResponse, `surf_oidc_tx_${app.id}`);
  assert.match(tx, /HttpOnly/);
  assert.match(tx, /SameSite=Lax/);
  assert.match(tx, /Max-Age=300/);
  assert.match(tx, /Path=\/api\/v1\/auth\/sso/);
  const authorizeUrl = startResponse.headers.get('location');
  assert.ok(authorizeUrl);
  return { startResponse, tx, txPair: tx.split(';')[0], authorizeUrl };
}

async function exchange(app, begin, options = {}) {
  const authorizeResponse = await fetch(begin.authorizeUrl, { redirect: 'manual' });
  if (authorizeResponse.status !== 302) return { authorizeResponse, callbackResponse: authorizeResponse };
  let callbackUrl = authorizeResponse.headers.get('location');
  if (options.rewriteCallback) callbackUrl = options.rewriteCallback(callbackUrl);
  const headers = {};
  if (!options.noCookie) headers.cookie = options.cookie ?? begin.txPair;
  const callbackResponse = await fetch(callbackUrl, { redirect: 'manual', headers });
  return { authorizeResponse, callbackUrl, callbackResponse };
}

async function login(app, options = {}) {
  const begin = await beginLogin(app, options.query ?? '');
  const result = await exchange(app, begin, options);
  return { ...begin, ...result, response: result.callbackResponse };
}

function nextLogin(stub, tokenOptions) {
  stub.tokenOptions = tokenOptions;
}

async function mapOidcUsers(app, stub, mapping) {
  await app.db.batch(Object.entries(mapping).map(([id, subject]) =>
    app.db.prepare('UPDATE users SET issuer=?, subject=? WHERE id=?').bind(stub.issuer, subject, id)));
}

async function loginAsSubject(app, stub, subject, tokenOptions = {}) {
  stub.subject = subject;
  nextLogin(stub, tokenOptions);
  const result = await login(app);
  assert.equal(result.response.status, 303, await result.response.clone().text());
  const session = sessionCookie(result.response, app.id);
  assert.ok(session);
  return session;
}

async function expectFailure(stub, app, tokenOptions, status, code, shared = {}) {
  const sessions = await app.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n');
  nextLogin(stub, tokenOptions);
  const result = await login(app, shared);
  const body = await result.response.json();
  assert.equal(result.response.status, status, JSON.stringify(body));
  assert.equal(body.code, code, JSON.stringify(body));
  assert.equal(sessionCookie(result.response, app.id), '');
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), sessions);
  return { body, result };
}

test('companyOptions validates OIDC settings and normalizes defaults', () => {
  const okta = companyOptions({
    id: 'alpha', mode: 'demo',
    oidc: { provider: 'okta', issuer: 'https://dev.example.test/oauth2/default', clientId: 'cid' },
  });
  assert.deepEqual(okta.oidc, {
    provider: 'okta',
    issuer: 'https://dev.example.test/oauth2/default',
    clientId: 'cid',
    subjectClaim: 'sub',
    scopes: ['openid', 'profile', 'email'],
    requireMfa: true,
    requireVerifiedEmail: false,
    clockSkewSeconds: 60,
    disableLocalLogin: false,
  });
  const entra = companyOptions({
    id: 'bravo', mode: 'locked',
    oidc: {
      provider: 'entra',
      issuer: 'http://localhost:8700/t/bravo',
      clientId: 'entra-client',
      clientSecret: 'top-secret',
      tenantId: 'tenant-1',
      requireMfa: false,
      requireVerifiedEmail: true,
      scopes: ['openid', 'email'],
      clockSkewSeconds: 300,
      disableLocalLogin: false,
    },
  });
  assert.equal(entra.oidc.subjectClaim, 'oid_tid');
  assert.equal(entra.oidc.disableLocalLogin, true);
  assert.equal(entra.oidc.requireMfa, false);
  assert.equal(entra.oidc.requireVerifiedEmail, true);
  assert.deepEqual(entra.oidc.scopes, ['openid', 'email']);
  assert.equal(entra.oidc.clockSkewSeconds, 300);
  const custom = companyOptions({
    id: 'gamma', mode: 'demo',
    oidc: {
      provider: 'oidc', issuer: 'https://idp.example.test', clientId: 'c',
      subjectClaim: 'oid_tid', disableLocalLogin: true,
    },
  });
  assert.equal(custom.oidc.subjectClaim, 'oid_tid');
  assert.equal(custom.oidc.disableLocalLogin, true);
  const noOidc = companyOptions({ id: 'alpha', mode: 'locked' });
  assert.equal('oidc' in noOidc, false);

  const base = { provider: 'okta', issuer: 'https://dev.example.test', clientId: 'cid' };
  const invalid = [
    null, [], 'x', { ...base, extra: true },
    { ...base, provider: 'github' },
    { ...base, issuer: 'http://idp.example.test' },
    { ...base, issuer: 'http://127.0.0.1' },
    { ...base, issuer: 'http://127.0.0.1:8080/x?y=1' },
    { ...base, issuer: 'https://user:pass@dev.example.test' },
    { ...base, issuer: 'javascript:alert(1)' },
    { ...base, clientId: '' },
    { ...base, clientId: 'x'.repeat(201) },
    { ...base, clientSecret: '' },
    { ...base, clientSecret: 42 },
    { ...base, subjectClaim: 'email' },
    { ...base, tenantId: '' },
    { ...base, scopes: [] },
    { ...base, scopes: ['profile', 'email'] },
    { ...base, scopes: 'openid' },
    { ...base, scopes: ['openid', 'bad scope'] },
    { ...base, scopes: ['openid', 'openid'] },
    { ...base, requireMfa: 'yes' },
    { ...base, requireVerifiedEmail: 1 },
    { ...base, clockSkewSeconds: -1 },
    { ...base, clockSkewSeconds: 301 },
    { ...base, clockSkewSeconds: 1.5 },
    { ...base, disableLocalLogin: 'no' },
  ];
  for (const input of invalid) {
    assert.throws(() => companyOptions({ id: 'alpha', mode: 'demo', oidc: input }), /Invalid SURF OIDC/);
  }
});

test('locked Okta OIDC login issues a scoped session, audits it and keeps local login closed', async t => {
  const stub = await startStub(t, { clientId: 'client-okta', clientSecret: 'secret-okta' });
  const app = await site(t, 'alpha', {
    mode: 'locked',
    oidc: oidcConfig(stub, { requireVerifiedEmail: true }),
  });
  await addUser(app, { id: 'alice', issuer: stub.issuer, subject: 'sub-alice', name: 'Alice', role: 'admin' });
  await addUser(app, { id: 'inactive', issuer: stub.issuer, subject: 'sub-inactive', name: 'Inactive', role: 'agent', active: 0 });

  const statusResponse = await fetch(app.origin + '/api/v1/auth/sso/status');
  assert.equal(statusResponse.status, 200);
  assert.equal(statusResponse.headers.get('cache-control'), 'no-store');
  const status = await statusResponse.json();
  assert.deepEqual(status, {
    enabled: true,
    provider: 'okta',
    localLoginDisabled: true,
    startUrl: '/api/v1/auth/sso/start',
  });
  assert.ok(!JSON.stringify(status).includes('secret-okta'));

  assert.equal((await app.call('local/login', null, { persona: 'alice' })).status, 404);
  assert.equal((await app.call('local/accounts')).status, 404);
  assert.equal((await app.call('integrations')).status, 404);
  assert.equal((await app.call('me')).status, 401);
  assert.equal((await fetch(app.origin + '/company/alpha', { redirect: 'manual' })).status, 303);

  const begin = await beginLogin(app, '?returnTo=' + encodeURIComponent('#tickets?x=1'));
  const authorize = new URL(begin.authorizeUrl);
  assert.equal(authorize.origin + authorize.pathname, stub.issuer + '/authorize');
  assert.equal(authorize.searchParams.get('response_type'), 'code');
  assert.equal(authorize.searchParams.get('client_id'), 'client-okta');
  assert.equal(authorize.searchParams.get('redirect_uri'), app.origin + '/api/v1/auth/sso/callback');
  assert.equal(authorize.searchParams.get('scope'), 'openid profile email');
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(authorize.searchParams.get('state'));
  assert.ok(authorize.searchParams.get('nonce'));
  assert.ok(authorize.searchParams.get('code_challenge'));

  const stateRow = await app.db.prepare('SELECT * FROM surf_oidc_states').first();
  assert.notEqual(stateRow.state_hash, authorize.searchParams.get('state'));
  assert.equal(stateRow.state_hash, createHash('sha256').update(authorize.searchParams.get('state')).digest('hex'));
  assert.equal(stateRow.binding_hash, createHash('sha256').update(begin.txPair.split('=')[1]).digest('hex'));
  assert.equal(stateRow.nonce, authorize.searchParams.get('nonce'));
  assert.equal(stateRow.redirect_uri, app.origin + '/api/v1/auth/sso/callback');
  assert.equal(stateRow.return_to, '#tickets?x=1');
  assert.equal(stateRow.consumed_at, null);
  assert.ok(stateRow.created_at);
  assert.ok(Number.isInteger(stateRow.expires_at));
  assert.ok(Math.abs(stateRow.expires_at - (Math.floor(Date.now() / 1000) + 300)) <= 5);
  assert.equal(stateRow.code_verifier.length >= 43, true);
  assert.equal(createHash('sha256').update(stateRow.code_verifier).digest('base64url'), authorize.searchParams.get('code_challenge'));
  const startAudit = await app.db.prepare("SELECT actor_id,action,reason_code FROM access_events WHERE action='oidc.start'").first();
  assert.deepEqual(startAudit, { actor_id: null, action: 'oidc.start', reason_code: 'STARTED' });

  const result = await exchange(app, begin);
  assert.equal(result.callbackResponse.status, 303);
  assert.equal(result.callbackResponse.headers.get('location'), `/#tickets?x=1`);
  const session = sessionCookie(result.callbackResponse, 'alpha');
  assert.ok(session);
  const sessionHeader = cookieHeader(result.callbackResponse, 'surf_session_alpha');
  assert.match(sessionHeader, /HttpOnly/);
  assert.match(sessionHeader, /SameSite=Strict/);
  assert.match(sessionHeader, /Path=\//);
  assert.match(sessionHeader, /Max-Age=28800/);
  const txClear = cookieHeader(result.callbackResponse, 'surf_oidc_tx_alpha');
  assert.match(txClear, /Max-Age=0/);
  assert.match(txClear, /Path=\/api\/v1\/auth\/sso/);
  assert.match(txClear, /SameSite=Lax/);
  const syncCookie = cookieHeader(result.callbackResponse, 'surf_sso_sync_alpha');
  assert.equal(syncCookie, 'surf_sso_sync_alpha=1; Path=/; HttpOnly; SameSite=Strict; Max-Age=60');
  assert.match(syncCookie, /HttpOnly/);

  const me = await ok(await app.call('me', session));
  assert.equal(me.user.id, 'alice');
  const audit = await app.db.prepare("SELECT actor_id,action,reason_code FROM access_events WHERE action='oidc.login' AND reason_code='OK'").first();
  assert.deepEqual(audit, { actor_id: 'alice', action: 'oidc.login', reason_code: 'OK' });
  const consumed = await app.db.prepare('SELECT consumed_at FROM surf_oidc_states').first();
  assert.ok(consumed.consumed_at);
  assert.equal(stub.lastAuthorize.scope, 'openid profile email');
  assert.ok(stub.lastToken.body.get('code_verifier'));
  assert.equal(stub.lastToken.authorization, 'Basic ' + Buffer.from('client-okta:secret-okta').toString('base64'));

  const logoutCross = await fetch(app.origin + '/api/v1/auth/sso/logout', {
    method: 'POST', headers: { cookie: session, origin: 'https://evil.example' },
  });
  assert.equal(logoutCross.status, 403);
  assert.equal((await app.call('me', session)).status, 200);
  const logout = await fetch(app.origin + '/api/v1/auth/sso/logout', {
    method: 'POST', headers: { cookie: session, origin: app.origin },
  });
  assert.equal(logout.status, 200);
  const logoutBody = await logout.json();
  assert.deepEqual(logoutBody, { ok: true, endSessionUrl: stub.issuer + '/logout' });
  assert.equal(cookieHeader(logout, 'surf_sso_sync_alpha'), 'surf_sso_sync_alpha=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
  const logoutAudit = await app.db.prepare("SELECT actor_id,action,reason_code FROM access_events WHERE action='oidc.logout'").first();
  assert.deepEqual(logoutAudit, { actor_id: 'alice', action: 'oidc.logout', reason_code: 'OK' });
  assert.match(cookieHeader(logout, 'surf_session_alpha'), /Max-Age=0/);
  assert.equal((await app.call('me', session)).status, 401);
  assert.equal((await fetch(app.origin + '/api/v1/auth/sso/logout', {
    method: 'POST', headers: { origin: app.origin },
  })).status, 401);

  nextLogin(stub, {});
  const relogin = await login(app);
  const session2 = sessionCookie(relogin.response, 'alpha');
  assert.ok(session2);
  await app.db.prepare("UPDATE users SET active=0 WHERE id='alice'").run();
  assert.equal((await app.call('me', session2)).status, 401);
  await app.db.prepare("UPDATE users SET active=1 WHERE id='alice'").run();
  nextLogin(stub, {});
  const relogin2 = await login(app);
  const session3 = sessionCookie(relogin2.response, 'alpha');
  assert.ok(session3);
  await app.db.prepare("UPDATE users SET role='agent' WHERE id='alice'").run();
  assert.equal((await app.call('me', session3)).status, 401);
});

test('state, binding cookie, code replay and returnTo validation reject unsafe flows', async t => {
  const stub = await startStub(t);
  const app = await site(t, 'alpha', { mode: 'locked', oidc: oidcConfig(stub) });
  await addUser(app, { id: 'alice', issuer: stub.issuer, subject: 'sub-alice' });

  for (const bad of ['https://evil.example', '//evil.example/x', 'javascript:alert(1)', '#bad space', '#x'.repeat(101), '']) {
    const response = await fetch(app.origin + '/api/v1/auth/sso/start?returnTo=' + encodeURIComponent(bad), { redirect: 'manual' });
    assert.equal(response.status, 400, bad);
    assert.equal((await response.json()).code, 'INVALID_RETURN_TO');
  }
  assert.equal((await fetch(app.origin + '/api/v1/auth/sso/start?returnTo=%23home&returnTo=%23home', { redirect: 'manual' })).status, 400);

  const begin = await beginLogin(app);
  const authorizeResponse = await fetch(begin.authorizeUrl, { redirect: 'manual' });
  const callbackUrl = authorizeResponse.headers.get('location');
  assert.equal((await fetch(callbackUrl, { redirect: 'manual' })).status, 401);
  const wrongCookie = await fetch(callbackUrl, { redirect: 'manual', headers: { cookie: begin.txPair.replace(/=.*/, '=tampered') } });
  assert.equal(wrongCookie.status, 401);
  assert.equal((await wrongCookie.json()).code, 'OIDC_STATE_INVALID');
  assert.match(cookieHeader(wrongCookie, 'surf_oidc_tx_alpha'), /Max-Age=0/);
  const valid = await fetch(callbackUrl, { redirect: 'manual', headers: { cookie: begin.txPair } });
  assert.equal(valid.status, 303);
  const replay = await fetch(callbackUrl, { redirect: 'manual', headers: { cookie: begin.txPair } });
  assert.equal(replay.status, 401);
  assert.equal((await replay.json()).code, 'OIDC_STATE_INVALID');

  nextLogin(stub, {});
  const first = await login(app);
  assert.equal(first.response.status, 303);
  const usedCode = new URL(first.callbackUrl).searchParams.get('code');
  const secondBegin = await beginLogin(app);
  const secondAuthorize = await fetch(secondBegin.authorizeUrl, { redirect: 'manual' });
  const secondCallback = new URL(secondAuthorize.headers.get('location'));
  secondCallback.searchParams.set('code', usedCode);
  const replayCode = await fetch(secondCallback, { redirect: 'manual', headers: { cookie: secondBegin.txPair } });
  assert.equal(replayCode.status, 401);
  assert.equal((await replayCode.json()).code, 'OIDC_TOKEN_ERROR');
  assert.match(cookieHeader(replayCode, 'surf_oidc_tx_alpha'), /Max-Age=0/);

  nextLogin(stub, {});
  const errorBegin = await beginLogin(app);
  const errorState = new URL(errorBegin.authorizeUrl).searchParams.get('state');
  const errorCallback = new URL(app.origin + '/api/v1/auth/sso/callback');
  errorCallback.searchParams.set('error', 'access_denied');
  errorCallback.searchParams.set('state', errorState);
  const errorResponse = await fetch(errorCallback, { redirect: 'manual', headers: { cookie: errorBegin.txPair } });
  assert.equal(errorResponse.status, 401);
  assert.equal((await errorResponse.json()).code, 'OIDC_IDP_ERROR');
  assert.match(cookieHeader(errorResponse, 'surf_oidc_tx_alpha'), /Max-Age=0/);
  const errorStateRow = await app.db.prepare('SELECT consumed_at FROM surf_oidc_states WHERE state_hash=?')
    .bind(createHash('sha256').update(errorState).digest('hex')).first();
  assert.ok(errorStateRow.consumed_at);
  const audit = await app.db.prepare("SELECT reason_code FROM access_events WHERE reason_code='OIDC_IDP_ERROR'").first();
  assert.deepEqual(audit, { reason_code: 'OIDC_IDP_ERROR' });

  nextLogin(stub, { fault: 'server' });
  const serverError = await login(app);
  assert.equal(serverError.response.status, 503);
  assert.equal((await serverError.response.json()).code, 'OIDC_UPSTREAM_UNAVAILABLE');
  nextLogin(stub, { fault: 'invalid_grant' });
  const tokenError = await login(app);
  assert.equal(tokenError.response.status, 401);
  assert.equal((await tokenError.response.json()).code, 'OIDC_TOKEN_ERROR');
  nextLogin(stub, { fault: 'malformed' });
  const malformed = await login(app);
  assert.equal(malformed.response.status, 401);
  assert.equal((await malformed.response.json()).code, 'OIDC_TOKEN_ERROR');
});

test('ID token claims, signature, algorithm, key rotation and subject mapping are enforced', async t => {
  const stub = await startStub(t, { clientId: 'client-okta', clientSecret: 'secret-okta' });
  const app = await site(t, 'alpha', {
    mode: 'locked',
    oidc: oidcConfig(stub, { requireMfa: true, requireVerifiedEmail: true, clockSkewSeconds: 60 }),
  });
  await addUser(app, { id: 'alice', issuer: stub.issuer, subject: 'sub-alice', name: 'Alice', role: 'admin' });
  await addUser(app, { id: 'inactive', issuer: stub.issuer, subject: 'sub-inactive', name: 'Inactive', role: 'agent', active: 0 });
  const initialUserCount = await app.db.prepare('SELECT count(*) AS n FROM users').first('n');

  nextLogin(stub, {});
  const initial = await login(app);
  assert.equal(initial.response.status, 303);
  assert.equal(stub.jwksHits, 1);
  assert.equal((await app.call('me', sessionCookie(initial.response, 'alpha'))).status, 200);

  nextLogin(stub, {});
  const second = await login(app);
  assert.equal(second.response.status, 303);
  assert.equal(stub.jwksHits, 1, 'JWKS must be cached');

  await expectFailure(stub, app, { header: h => { h.alg = 'none'; } }, 401, 'OIDC_ALG_INVALID');
  // alg none must not even ask the JWKS endpoint for another key.
  assert.equal(stub.jwksHits, 1);
  await expectFailure(stub, app, { tamperPayload: true }, 401, 'OIDC_SIGNATURE_INVALID');
  await expectFailure(stub, app, { claims: { iss: 'https://wrong-issuer.example' } }, 401, 'OIDC_ISSUER_MISMATCH');
  await expectFailure(stub, app, { claims: { aud: 'other-client' } }, 401, 'OIDC_AUDIENCE_MISMATCH');
  await expectFailure(stub, app, { claims: { aud: ['client-okta', 'other-client'] } }, 401, 'OIDC_AUDIENCE_MISMATCH');
  await expectFailure(stub, app, { claims: { aud: ['client-okta', 'other-client'], azp: 'other-client' } }, 401, 'OIDC_AUDIENCE_MISMATCH');
  await expectFailure(stub, app, { claims: { exp: Math.floor(Date.now() / 1000) - 120 } }, 401, 'OIDC_TOKEN_EXPIRED');
  const expired = Math.floor(Date.now() / 1000) - 30;
  nextLogin(stub, { claims: { exp: expired } });
  assert.equal((await login(app)).response.status, 303, 'exp within clock skew is accepted');
  await expectFailure(stub, app, { claims: { nbf: Math.floor(Date.now() / 1000) + 180 } }, 401, 'OIDC_TOKEN_NOT_YET_VALID');
  await expectFailure(stub, app, { claims: { iat: Math.floor(Date.now() / 1000) + 180 } }, 401, 'OIDC_TOKEN_NOT_YET_VALID');
  const nearFuture = Math.floor(Date.now() / 1000) + 30;
  nextLogin(stub, { claims: { nbf: nearFuture, iat: nearFuture } });
  assert.equal((await login(app)).response.status, 303, 'nbf/iat within clock skew are accepted');
  await expectFailure(stub, app, { claims: { nonce: 'wrong-nonce' } }, 401, 'OIDC_NONCE_MISMATCH');
  await expectFailure(stub, app, { claims: { at_hash: 'wrong-at-hash' } }, 401, 'OIDC_AT_HASH_MISMATCH');
  nextLogin(stub, { claims: { at_hash: undefined } });
  assert.equal((await login(app)).response.status, 303, 'missing at_hash is allowed when both are absent');
  await expectFailure(stub, app, { claims: { amr: ['pwd'] } }, 401, 'OIDC_MFA_REQUIRED');
  await expectFailure(stub, app, { claims: { amr: 'mfa' } }, 401, 'OIDC_MFA_REQUIRED');
  await expectFailure(stub, app, { mutate: claims => { delete claims.email; delete claims.email_verified; } }, 401, 'OIDC_EMAIL_UNVERIFIED');
  await expectFailure(stub, app, { claims: { email_verified: false } }, 401, 'OIDC_EMAIL_UNVERIFIED');
  await expectFailure(stub, app, { claims: { email: 'not-an-email', email_verified: true } }, 401, 'OIDC_EMAIL_UNVERIFIED');
  await expectFailure(stub, app, { claims: { sub: 'unknown-subject' } }, 403, 'OIDC_SUBJECT_UNMAPPED');
  await expectFailure(stub, app, { claims: { sub: 'unknown-subject', email: 'alice@example.test', email_verified: true } }, 403, 'OIDC_SUBJECT_UNMAPPED');
  await expectFailure(stub, app, { claims: { sub: 'sub-inactive' } }, 401, 'OIDC_SUBJECT_INACTIVE');
  await expectFailure(stub, app, { mutate: claims => { delete claims.sub; } }, 401, 'OIDC_SUBJECT_INVALID');
  const count = await app.db.prepare('SELECT count(*) AS n FROM users').first('n');
  assert.equal(count, initialUserCount, 'unmapped subjects must never create users');

  nextLogin(stub, { claims: { aud: ['client-okta'] } });
  assert.equal((await login(app)).response.status, 303, 'single-element audience array is accepted');
  nextLogin(stub, { claims: { aud: ['client-okta', 'other'], azp: 'client-okta' } });
  assert.equal((await login(app)).response.status, 303, 'multi-element audience array with matching azp is accepted');

  // Key rotation: near login used the cached key; a new kid in the JWKS is
  // fetched once more and the token verifies.
  stub.current = 'k2';
  stub.exposed = ['k2'];
  nextLogin(stub, {});
  const rotated = await login(app);
  assert.equal(rotated.response.status, 303);
  assert.equal(stub.jwksHits, 2);
  assert.equal((await app.call('me', sessionCookie(rotated.response, 'alpha'))).status, 200);
  nextLogin(stub, {});
  assert.equal((await login(app)).response.status, 303);
  assert.equal(stub.jwksHits, 2);

  nextLogin(stub, { header: h => { h.kid = 'unknown-kid'; } });
  const unknown = await login(app);
  assert.equal(unknown.response.status, 401);
  assert.equal((await unknown.response.json()).code, 'OIDC_KEY_UNKNOWN');
  assert.equal(stub.jwksHits, 3, 'unknown kid refetches JWKS exactly once');
  nextLogin(stub, {});
  assert.equal((await login(app)).response.status, 303);
  assert.equal(stub.jwksHits, 3);

  const auditRows = await app.db.prepare("SELECT count(*) AS n FROM access_events WHERE action='oidc.login' AND reason_code='OK'").first('n');
  assert.ok(auditRows >= 1);
});

test('Entra ID oid and tid mapping supports missing email and public clients', async t => {
  const stub = await startStub(t, {
    path: '/entra',
    clientId: 'client-entra',
    confidential: false,
    subject: 'pairwise-sub-bob',
    includeEmail: false,
    baseClaims: { oid: 'oid-bob', tid: 'tenant-guid-1' },
  });
  const app = await site(t, 'bravo', {
    mode: 'locked',
    oidc: {
      provider: 'entra',
      issuer: stub.issuer,
      clientId: stub.clientId,
      tenantId: 'tenant-guid-1',
      requireMfa: true,
      requireVerifiedEmail: false,
    },
  });
  const issuer = stub.issuer;
  await addUser(app, {
    id: 'bob', issuer, subject: 'tenant-guid-1:oid-bob', name: 'Bob', role: 'agent',
  });
  assert.equal((await fetch(app.origin + '/api/v1/auth/sso/status')).status, 200);
  nextLogin(stub, {});
  const result = await login(app, { query: '?returnTo=' + encodeURIComponent('#home') });
  assert.equal(result.response.status, 303, await result.response.clone().text());
  assert.equal(result.response.headers.get('location'), '/#home');
  assert.equal(stub.lastToken.authorization, '');
  const session = sessionCookie(result.response, 'bravo');
  const me = await ok(await app.call('me', session));
  assert.equal(me.user.id, 'bob');
  assert.equal(me.user.role, 'agent');

  nextLogin(stub, { claims: { tid: 'another-tenant' } });
  const mismatch = await login(app);
  assert.equal(mismatch.response.status, 401);
  assert.equal((await mismatch.response.json()).code, 'OIDC_TENANT_MISMATCH');
  nextLogin(stub, { claims: { oid: undefined } });
  const missingOid = await login(app);
  assert.equal(missingOid.response.status, 401);
  assert.equal((await missingOid.response.json()).code, 'OIDC_SUBJECT_INVALID');
  nextLogin(stub, { claims: { tid: 'tenant-guid-1', oid: 'oid-bob', email_verified: false } });
  assert.equal((await login(app)).response.status, 303, 'requireVerifiedEmail=false does not require an email claim');

  // A mapped subject with a different email is still the same immutable
  // (issuer, subject) identity; an unmapped email is never auto-linked.
  nextLogin(stub, { claims: { email: 'changed@example.test' } });
  assert.equal((await login(app)).response.status, 303);
  nextLogin(stub, { claims: { oid: 'oid-unmapped' } });
  const unmapped = await login(app);
  assert.equal(unmapped.response.status, 403);
  assert.equal((await unmapped.response.json()).code, 'OIDC_SUBJECT_UNMAPPED');
});

test('discovery is validated, rejects unsafe endpoints and is cached', async t => {
  const stub = await startStub(t, { path: '/discovery', clientId: 'client-okta', clientSecret: 'secret-okta' });
  const app = await site(t, 'alpha', { mode: 'locked', oidc: oidcConfig(stub) });
  await addUser(app, { id: 'alice', issuer: stub.issuer, subject: 'sub-alice' });

  const first = await beginLogin(app);
  assert.equal(stub.discoveryHits, 1);
  await beginLogin(app);
  assert.equal(stub.discoveryHits, 1, 'discovery must be cached');
  const result = await exchange(app, first);
  assert.equal(result.callbackResponse.status, 303);
  nextLogin(stub, {});
  assert.equal((await login(app)).response.status, 303);
  assert.equal(stub.discoveryHits, 1);

  const mismatch = await startStub(t, { path: '/mismatch', clientId: 'client-okta', clientSecret: 'secret-okta' });
  mismatch.discoveryOverride = {
    issuer: 'https://wrong-issuer.example',
    authorization_endpoint: mismatch.issuer + '/authorize',
    token_endpoint: mismatch.issuer + '/token',
    jwks_uri: mismatch.issuer + '/jwks',
  };
  const mismatchApp = await site(t, 'alpha', { mode: 'locked', oidc: oidcConfig(mismatch) });
  assert.equal((await fetch(mismatchApp.origin + '/api/v1/auth/sso/start', { redirect: 'manual' })).status, 503);
  assert.equal((await mismatchApp.db.prepare('SELECT count(*) AS n FROM surf_oidc_states').first('n')), 0);

  const evil = await startStub(t, { path: '/evil', clientId: 'client-okta', clientSecret: 'secret-okta' });
  evil.discoveryOverride = {
    issuer: evil.issuer,
    authorization_endpoint: 'javascript:alert(1)',
    token_endpoint: evil.issuer + '/token',
    jwks_uri: evil.issuer + '/jwks',
  };
  const evilApp = await site(t, 'alpha', { mode: 'locked', oidc: oidcConfig(evil) });
  const evilResponse = await fetch(evilApp.origin + '/api/v1/auth/sso/start', { redirect: 'manual' });
  assert.equal(evilResponse.status, 503);
  assert.equal((await evilResponse.json()).code, 'OIDC_DISCOVERY_INVALID');

  const crossOrigin = await startStub(t, { path: '/cross', clientId: 'client-okta', clientSecret: 'secret-okta' });
  crossOrigin.discoveryOverride = {
    issuer: crossOrigin.issuer,
    authorization_endpoint: 'https://attacker.example/authorize',
    token_endpoint: crossOrigin.issuer + '/token',
    jwks_uri: crossOrigin.issuer + '/jwks',
  };
  const crossApp = await site(t, 'alpha', { mode: 'locked', oidc: oidcConfig(crossOrigin) });
  assert.equal((await fetch(crossApp.origin + '/api/v1/auth/sso/start', { redirect: 'manual' })).status, 503);

  const deadServer = createServer((request, response) => { request.socket.destroy(); });
  await new Promise((resolve, reject) => {
    deadServer.once('error', reject);
    deadServer.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    deadServer.closeAllConnections?.();
    await new Promise(resolve => deadServer.close(() => resolve()));
  });
  const deadPort = deadServer.address().port;
  const unreachable = await site(t, 'alpha', {
    mode: 'locked',
    oidc: {
      provider: 'okta', issuer: `http://127.0.0.1:${deadPort}/oidc`, clientId: 'cid',
    },
  });
  const down = await fetch(unreachable.origin + '/api/v1/auth/sso/start', { redirect: 'manual' });
  assert.equal(down.status, 503);
  assert.equal((await down.json()).code, 'OIDC_UPSTREAM_UNAVAILABLE');

  const externalEnd = await startStub(t, { path: '/external-end', clientId: 'client-okta', clientSecret: 'secret-okta' });
  externalEnd.discoveryOverride = {
    issuer: externalEnd.issuer,
    authorization_endpoint: externalEnd.issuer + '/authorize',
    token_endpoint: externalEnd.issuer + '/token',
    jwks_uri: externalEnd.issuer + '/jwks',
    end_session_endpoint: 'https://attacker.example/logout',
  };
  const externalApp = await site(t, 'alpha', { mode: 'locked', oidc: oidcConfig(externalEnd) });
  await addUser(externalApp, { id: 'alice', issuer: externalEnd.issuer, subject: 'sub-alice' });
  nextLogin(externalEnd, {});
  const externalLogin = await login(externalApp);
  assert.equal(externalLogin.response.status, 303);
  const externalSession = sessionCookie(externalLogin.response, 'alpha');
  assert.ok(externalSession);
  const externalLogout = await fetch(externalApp.origin + '/api/v1/auth/sso/logout', {
    method: 'POST', headers: { cookie: externalSession, origin: externalApp.origin },
  });
  assert.equal(externalLogout.status, 200);
  assert.deepEqual(await externalLogout.json(), { ok: true, endSessionUrl: null });
});

test('company OIDC configuration is optional and disableLocalLogin is explicit in demo mode', async t => {
  const demo = await site(t, 'alpha');
  assert.equal((await fetch(demo.origin + '/api/v1/auth/sso/status')).status, 404);
  assert.equal((await demo.call('local/login', null, { persona: 'admin' })).status, 200);
  assert.equal((await demo.call('local/accounts')).status, 200);
  const demoSession = await demo.login('admin');
  assert.equal('auth_method' in (await ok(await demo.call('me', demoSession))).user, false);
  const locked = await site(t, 'alpha', { mode: 'locked' });
  assert.equal((await fetch(locked.origin + '/api/v1/auth/sso/status')).status, 404);
  assert.equal((await locked.call('local/login', null, { persona: 'admin' })).status, 404);

  const stub = await startStub(t);
  const demoOidc = await site(t, 'alpha', {
    mode: 'demo',
    oidc: oidcConfig(stub, { disableLocalLogin: false, requireMfa: false, requireVerifiedEmail: false }),
  });
  const status = await (await fetch(demoOidc.origin + '/api/v1/auth/sso/status')).json();
  assert.equal(status.localLoginDisabled, false);
  assert.equal((await demoOidc.call('local/accounts')).status, 200);

  const demoDisabled = await site(t, 'alpha2', {
    mode: 'demo',
    oidc: oidcConfig(stub, { disableLocalLogin: true, requireMfa: false, requireVerifiedEmail: false }),
  });
  const disabledStatus = await (await fetch(demoDisabled.origin + '/api/v1/auth/sso/status')).json();
  assert.equal(disabledStatus.localLoginDisabled, true);
  assert.equal((await demoDisabled.call('local/login', null, { persona: 'admin' })).status, 404);
  assert.equal((await demoDisabled.call('local/accounts')).status, 404);
  assert.equal((await fetch(demo.origin + '/api/v1/auth/sso/logout', { method: 'POST' })).status, 404);
  assert.equal((await fetch(demoDisabled.origin + '/api/v1/auth/sso/logout', {
    method: 'POST', headers: { origin: demoDisabled.origin },
  })).status, 401);
});

test('start.mjs keeps the delivery runner stopped for SSO-only demo companies and exits cleanly', async t => {
  const startScript = fileURLToPath(new URL('../local/start.mjs', import.meta.url));
  const cwd = fileURLToPath(new URL('..', import.meta.url));
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const dir = await temporary(t);
    const env = {
      ...process.env,
      SURF_ENVIRONMENT: 'development',
      SURF_COMPANY_ID: 'alpha',
      SURF_COMPANY_MODE: 'demo',
      SURF_PORT: '0',
      SURF_PERSIST: join(dir, 'data'),
      SURF_OIDC: JSON.stringify({
        provider: 'okta',
        issuer: 'https://idp.example.test',
        clientId: 'start-test-client',
        disableLocalLogin: true,
      }),
    };
    delete env.SURF_OPERATIONS_RUNNER;
    const child = spawn(process.execPath, [startScript], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const exited = new Promise(resolve => child.once('exit', (code, exitSignal) => resolve({ code, signal: exitSignal })));
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    });
    const deadline = Date.now() + 20000;
    while (!stdout.includes('自動処理    |')) {
      if (child.exitCode !== null) assert.fail(`start.mjs exited early (${child.exitCode}): ${stdout} ${stderr}`);
      if (Date.now() > deadline) assert.fail(`start.mjs did not report startup: ${stdout} ${stderr}`);
      await delay(50);
    }
    assert.match(stdout, /SURF ITSM\s+\|\s+http:\/\/127\.0\.0\.1:\d+\s+\|\s+ローカルデモ \/ alpha \/ demo/);
    assert.match(stdout, /disableLocalLogin/);
    assert.doesNotMatch(stdout, /SURF_OPERATIONS_RUNNER/);
    await delay(2300);
    assert.equal(child.exitCode, null, `${signal}: start.mjs was not stable: ${stdout} ${stderr}`);
    assert.equal(child.signalCode, null);
    assert.doesNotMatch(stdout + stderr, /\[operations-runner\]|再起動/);
    child.kill(signal);
    let timer;
    const result = await Promise.race([
      exited,
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 10000); }),
    ]);
    clearTimeout(timer);
    assert.deepEqual(result, { code: 0, signal: null }, `${signal}: ${stdout} ${stderr}`);
  }
});

test('demo OIDC companies expose auth_method and track OIDC sessions separately from local sessions', async t => {
  const stub = await startStub(t);
  const app = await site(t, 'alpha', {
    mode: 'demo',
    oidc: oidcConfig(stub, { disableLocalLogin: false, requireMfa: false, requireVerifiedEmail: false }),
  });
  await addUser(app, { id: 'sso-demo', issuer: stub.issuer, subject: 'sub-demo', name: 'SSO デモ', role: 'admin' });
  const oidcSession = await loginAsSubject(app, stub, 'sub-demo');
  const meOidc = await ok(await app.call('me', oidcSession));
  assert.equal(meOidc.user.auth_method, 'oidc');
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 1);
  const ssoLogout = await fetch(app.origin + '/api/v1/auth/sso/logout', {
    method: 'POST', headers: { cookie: oidcSession, origin: app.origin },
  });
  assert.equal(ssoLogout.status, 200);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 0);
  assert.equal((await app.call('me', oidcSession)).status, 401);
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM access_events WHERE action='oidc.logout'").first('n'), 1);

  const localSession = await app.login('admin');
  const meLocal = await ok(await app.call('me', localSession));
  assert.equal(meLocal.user.auth_method, 'local');
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 0);
  await ok(await app.call('local/logout', localSession, {}));
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM access_events WHERE action='oidc.logout'").first('n'), 1);
});

test('locked OIDC restarts reset manually nominated alternates when managerAlternates changes', async t => {
  const dir = await temporary(t);
  const stub = await startStub(t);
  const oidc = oidcConfig(stub, { requireMfa: false, requireVerifiedEmail: false });
  const config = {
    mode: 'locked', oidc,
    approvers: ['manager', 'service-owner'],
    managerAlternates: ['alt-boss'],
  };
  let app = await site(t, 'alpha', config, dir);
  await mapOidcUsers(app, stub, {
    requester: 'sub-requester',
    agent: 'sub-agent',
    admin: 'sub-admin',
    manager: 'sub-manager',
    'service-owner': 'sub-owner',
    'platform-agent': 'sub-platform',
  });
  await addUser(app, { id: 'alt-boss', issuer: stub.issuer, subject: 'sub-alt-boss', name: '代替 上長', role: 'agent' });
  const admin = await loginAsSubject(app, stub, 'sub-admin');
  await publishContractors((path, body, method = 'POST') => app.call(path, admin, body, method).then(ok));
  await app.db.prepare("UPDATE users SET manager_id=NULL WHERE id='requester'").run();
  const owner = await loginAsSubject(app, stub, 'sub-requester');
  const desk = await loginAsSubject(app, stub, 'sub-agent');
  const start = {
    itemId: 'contract-start', revision: 1,
    answers: {
      subject: 'Private contractor', dept: 'Sample', supervisor: 'Synthetic',
      start: '2028-01-01', end: '2028-06-30', pesv: true,
    },
  };
  const { targetId: id } = await ok(await app.call('requests', owner, start));
  const held = await ok(await app.call('requests/' + id, desk));
  assert.equal(held.request.state, 'routing');
  assert.deepEqual(held.request.alternates.map(a => a.id), ['alt-boss']);
  await ok(await app.call('requests/' + id + '/route', desk, {
    version: held.request.version, approverId: 'alt-boss', reason: '代替上長へ',
  }));
  const active = await ok(await app.call('requests/' + id, owner));
  assert.equal(active.request.state, 'manager');
  assert.equal(active.request.route.steps[0].approver_id, 'alt-boss');
  assert.equal(active.request.route.effective_approver_id, 'alt-boss');
  const activeVersion = active.request.version;
  await app.close();

  app = await site(t, 'alpha', { ...config, managerAlternates: [] }, dir);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), 0);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 0);
  const desk2 = await loginAsSubject(app, stub, 'sub-agent');
  const owner2 = await loginAsSubject(app, stub, 'sub-requester');
  const reset = await ok(await app.call('requests/' + id, desk2));
  assert.equal(reset.request.state, 'routing');
  assert.equal(reset.request.held, true);
  const oldAlternate = await loginAsSubject(app, stub, 'sub-alt-boss');
  const attempted = await app.call('requests/' + id + '/decision', oldAlternate, {
    version: activeVersion, decision: 'approve', reason: '旧代替者',
  });
  assert.ok([403, 404, 409].includes(attempted.status), `${attempted.status} ${await attempted.text()}`);
  const final = await ok(await app.call('requests/' + id, owner2));
  assert.equal(final.request.state, 'routing');
});

test('locked OIDC companies hide simulated Entra synchronization', async t => {
  const stub = await startStub(t, { path: '/locked-entra' });
  const app = await site(t, 'alpha', {
    mode: 'locked',
    entraLinks: { employee: 'requester', boss: 'manager' },
    oidc: oidcConfig(stub, { requireMfa: false, requireVerifiedEmail: false }),
  });
  await mapOidcUsers(app, stub, { admin: 'sub-admin' });
  const admin = await loginAsSubject(app, stub, 'sub-admin');
  const users = await ok(await app.call('users', admin));
  assert.equal('entra' in users, false);
  const sync = await app.call('directory-sync/entra', admin, {
    company: 'alpha', revision: 1, dryRun: true,
    users: [{ externalId: 'employee', department: '開発', managerExternalId: 'boss', active: true }],
  });
  assert.equal(sync.status, 404);
});

test('locked OIDC restarts reset catalog owners and reject the old owner decision', async t => {
  const dir = await temporary(t);
  const stub = await startStub(t, { clientId: 'client-okta', clientSecret: 'secret-okta' });
  let app = await site(t, 'alpha', {
    mode: 'demo',
    contractorDemo: true,
    intake: true,
    approvers: ['manager', 'service-owner'],
    catalogOwners: { 'trial-zoom': { '*': 'owner-a' } },
  }, dir);
  await addUser(app, { id: 'owner-a', issuer: stub.issuer, subject: 'sub-owner-a', name: '旧オーナー', role: 'agent' });
  const admin = await app.login('admin');
  const requester = await app.login('requester');
  const manager = await app.login('manager');
  await publishAdditionalForms((path, body, method) => app.call(path, admin, body, method).then(ok));
  const zoom = {
    itemId: 'trial-zoom', revision: 1,
    answers: { subject: 'Sample', phone: '000', license: 'sample', start: '2029-01-02', reason: 'test' },
  };
  const { targetId: id } = await ok(await app.call('requests', requester, zoom));
  const submitted = await ok(await app.call('requests/' + id, requester));
  assert.equal(submitted.request.state, 'manager');
  assert.deepEqual(submitted.request.route.steps.map(step => step.approver_id), ['manager', 'owner-a', 'platform-agent']);
  await ok(await app.call('requests/' + id + '/decision', manager, {
    version: submitted.request.version, decision: 'approve', reason: '',
  }));
  const waiting = await ok(await app.call('requests/' + id, requester));
  assert.equal(waiting.request.state, 'owner');
  assert.equal(waiting.request.route.effective_approver_id, 'owner-a');
  await app.close();

  app = await site(t, 'alpha', {
    mode: 'locked',
    oidc: oidcConfig(stub, { requireMfa: false, requireVerifiedEmail: false }),
    catalogOwners: {},
  }, dir);
  await mapOidcUsers(app, stub, { requester: 'sub-requester' });
  const requester2 = await loginAsSubject(app, stub, 'sub-requester');
  const returned = await ok(await app.call('requests/' + id, requester2));
  assert.equal(returned.request.state, 'returned');
  const oldOwner = await loginAsSubject(app, stub, 'sub-owner-a');
  const decision = await app.call('requests/' + id + '/decision', oldOwner, {
    version: returned.request.version, decision: 'approve', reason: '旧オーナー',
  });
  assert.ok([403, 404, 409].includes(decision.status), `${decision.status} ${await decision.text()}`);
});

test('locked OIDC intake companies create support groups without mock users and accept security and app-lg tickets', async t => {
  const stub = await startStub(t, { path: '/locked-intake' });
  const app = await site(t, 'alpha', {
    mode: 'locked',
    intake: true,
    oidc: oidcConfig(stub, { requireMfa: false, requireVerifiedEmail: false }),
  });
  const groups = (await app.db.prepare(
    "SELECT id FROM support_groups WHERE id IN ('security','app-lg','app-cs') ORDER BY id",
  ).all()).results.map(row => row.id);
  assert.deepEqual(groups, ['app-cs', 'app-lg', 'security']);
  const mockUsers = (await app.db.prepare(
    "SELECT id FROM users WHERE id IN ('security-agent','lg-agent','cs-agent','desk-peer') ORDER BY id",
  ).all()).results;
  assert.deepEqual(mockUsers, []);
  assert.equal(await app.db.prepare('SELECT enabled FROM surf_reply_policy WHERE singleton=1').first('enabled'), 1);
  await mapOidcUsers(app, stub, { requester: 'sub-requester' });
  const requester = await loginAsSubject(app, stub, 'sub-requester');
  const input = {
    title: 'Portal issue', description: 'Synthetic example',
    intakeVersion: '1', impact: 2, urgency: 2,
  };
  const security = await app.call('tickets', requester, { ...input, topic: 'security' });
  assert.equal(security.status, 201, await security.clone().text());
  assert.equal((await security.json()).ticket.group_id, 'security');
  const appTicket = await app.call('tickets', requester, { ...input, topic: 'app', application: 'SAP' });
  assert.equal(appTicket.status, 201, await appTicket.clone().text());
  assert.equal((await appTicket.json()).ticket.group_id, 'app-lg');
});

test('OIDC session tracking rows follow local session deletion, expiry cleanup and local logout', async t => {
  const stub = await startStub(t, { path: '/session-clean' });
  const app = await site(t, 'alpha', {
    mode: 'demo',
    oidc: oidcConfig(stub, { disableLocalLogin: false, requireMfa: false, requireVerifiedEmail: false }),
  });
  await addUser(app, { id: 'session-user', issuer: stub.issuer, subject: 'sub-session-user', name: 'セッション利用者', role: 'admin' });
  const tokenHash = cookie => createHash('sha256').update(cookie.split('=')[1]).digest('hex');
  const tracked = hash => app.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions WHERE token=?')
    .bind(hash).first('n');

  const first = await loginAsSubject(app, stub, 'sub-session-user');
  const firstHash = tokenHash(first);
  assert.equal(await tracked(firstHash), 1);
  await app.db.prepare("UPDATE users SET active=0 WHERE id='session-user'").run();
  assert.equal(await tracked(firstHash), 0);
  assert.equal((await app.call('me', first)).status, 401);
  await app.db.prepare("UPDATE users SET active=1 WHERE id='session-user'").run();

  const second = await loginAsSubject(app, stub, 'sub-session-user');
  const secondHash = tokenHash(second);
  assert.equal(await tracked(secondHash), 1);
  await app.db.prepare("UPDATE users SET role='agent' WHERE id='session-user'").run();
  assert.equal(await tracked(secondHash), 0);
  await app.db.prepare("UPDATE users SET role='admin' WHERE id='session-user'").run();

  const third = await loginAsSubject(app, stub, 'sub-session-user');
  const thirdHash = tokenHash(third);
  assert.equal(await tracked(thirdHash), 1);
  await app.db.prepare('UPDATE local_sessions SET expires_at=0 WHERE token=?').bind(thirdHash).run();
  const fourth = await loginAsSubject(app, stub, 'sub-session-user');
  const fourthHash = tokenHash(fourth);
  assert.equal(await tracked(thirdHash), 0);
  assert.equal(await tracked(fourthHash), 1);

  const logout = await fetch(app.origin + '/api/v1/local/logout', {
    method: 'POST',
    headers: { cookie: fourth, origin: app.origin, 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(logout.status, 200);
  assert.equal(await tracked(fourthHash), 0);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 0);
});
