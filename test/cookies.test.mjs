import assert from 'node:assert/strict';
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { start } from '../local/runtime.mjs';
import { companyOptions } from '../local/company.mjs';
import { cookieHeader, relaxDevelopmentCookies } from '../src/cookies.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const CLIENT_ID = 'cookies-client';
const ISSUER = 'https://idp.example.test/oidc';
const KID = 'cookies-kid-1';
const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });

const b64url = (value) => Buffer.from(value).toString('base64url');
const atHash = (value) => createHash('sha256').update(value).digest().subarray(0, 16).toString('base64url');

function signJwt(claims) {
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID }));
  const body = b64url(JSON.stringify(claims));
  const data = `${head}.${body}`;
  const signature = createSign('RSA-SHA256').update(data).sign(keyPair.privateKey);
  return `${data}.${signature.toString('base64url')}`;
}

function createIdp() {
  const codes = new Map();
  let subject = 'sub-cookie';
  const discovery = {
    issuer: ISSUER,
    authorization_endpoint: ISSUER + '/authorize',
    token_endpoint: ISSUER + '/token',
    jwks_uri: ISSUER + '/jwks',
    end_session_endpoint: ISSUER + '/logout',
  };
  const jwk = keyPair.publicKey.export({ format: 'jwk' });
  async function outboundService(request) {
    const url = new URL(request.url);
    if (url.origin !== 'https://idp.example.test') return new Response(null, { status: 404 });
    if (url.pathname === '/oidc/.well-known/openid-configuration') return Response.json(discovery);
    if (url.pathname === '/oidc/jwks') {
      return Response.json({
        keys: [{ kty: 'RSA', use: 'sig', alg: 'RS256', kid: KID, n: jwk.n, e: jwk.e }],
      });
    }
    if (url.pathname === '/oidc/token' && request.method === 'POST') {
      const form = new URLSearchParams(await request.text());
      const stored = codes.get(form.get('code'));
      if (!stored || stored.used || form.get('grant_type') !== 'authorization_code' ||
          form.get('client_id') !== CLIENT_ID || form.get('redirect_uri') !== stored.redirectUri ||
          createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== stored.challenge) {
        return Response.json({ error: 'invalid_grant' }, { status: 400 });
      }
      stored.used = true;
      const now = Math.floor(Date.now() / 1000);
      const accessToken = 'access-' + randomBytes(8).toString('hex');
      const claims = {
        iss: ISSUER,
        sub: stored.subject,
        aud: CLIENT_ID,
        exp: now + 600,
        iat: now,
        nonce: stored.nonce,
        amr: ['pwd', 'mfa'],
        email: 'cookie@example.test',
        email_verified: true,
        at_hash: atHash(accessToken),
      };
      return Response.json({
        access_token: accessToken,
        id_token: signJwt(claims),
        token_type: 'Bearer',
        expires_in: 3600,
      });
    }
    return new Response(null, { status: 404 });
  }
  function authorizeUrlToCallback(authorizeUrl) {
    const url = new URL(authorizeUrl);
    const params = url.searchParams;
    const code = randomBytes(12).toString('hex');
    codes.set(code, {
      challenge: params.get('code_challenge') ?? '',
      nonce: params.get('nonce') ?? '',
      redirectUri: params.get('redirect_uri') ?? '',
      subject,
      used: false,
    });
    const target = new URL(params.get('redirect_uri'));
    target.searchParams.set('code', code);
    target.searchParams.set('state', params.get('state'));
    return target.toString();
  }
  function issueCode(params) {
    return authorizeUrlToCallback(ISSUER + '/authorize?' + params.toString());
  }
  return {
    outboundService,
    authorizeUrlToCallback,
    issueCode,
    setSubject(value) { subject = value; },
    get subject() { return subject; },
  };
}

function assertProtected(header, { name, path, sameSite, maxAge }) {
  assert.ok(header, `${name} Set-Cookie is missing`);
  assert.ok(header.startsWith(`${name}=`), header);
  assert.match(header, /; HttpOnly(?:;|$)/, header);
  assert.match(header, new RegExp(`; SameSite=${sameSite}(?:;|$)`), header);
  assert.match(header, /; Secure(?:;|$)/, header);
  if (path !== undefined) assert.match(header, new RegExp(`; Path=${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:;|$)`), header);
  if (maxAge !== undefined) assert.match(header, new RegExp(`; Max-Age=${maxAge}(?:;|$)`), header);
}

function findCookie(response, name) {
  return response.headers.getSetCookie().find((value) => value.startsWith(name + '=')) ?? '';
}

function productionCompany(id = 'alpha') {
  return {
    id,
    mode: 'locked',
    oidc: { provider: 'okta', issuer: ISSUER, clientId: CLIENT_ID },
  };
}

async function productionApp(t, idp, id = 'alpha', options = {}) {
  const app = await start({
    environment: 'production',
    company: productionCompany(id),
    outboundService: idp.outboundService,
    ...options,
  });
  t.after(() => app.mf.dispose());
  return app;
}

async function addOidcUser(app, id, subject, values = {}) {
  await app.db.prepare(`INSERT INTO users(id,issuer,subject,name,email,role,department,active)
    VALUES (?,?,?,?,?,?,?,1)`).bind(
    id, ISSUER, subject, values.name ?? 'Cookie User', values.email ?? 'cookie.user@example.test',
    values.role ?? 'admin', values.department ?? 'IT',
  ).run();
}

async function startOidc(app, idp) {
  const response = await fetch(app.url.origin + '/api/v1/auth/sso/start', { redirect: 'manual' });
  assert.equal(response.status, 302);
  const location = response.headers.get('location');
  const txHeader = findCookie(response, 'surf_oidc_tx_alpha');
  return {
    response,
    txHeader,
    txPair: txHeader.split(';')[0],
    callbackUrl: idp.authorizeUrlToCallback(location),
  };
}

async function finishOidcLogin(app, idp, extraHeaders = {}) {
  const begin = await startOidc(app, idp);
  const response = await fetch(begin.callbackUrl, {
    redirect: 'manual', headers: { cookie: begin.txPair, ...extraHeaders },
  });
  assert.equal(response.status, 303);
  return { begin, response };
}

function temporaryDir(t) {
  return mkdtemp(join(tmpdir(), 'surf-cookies-')).then((dir) => {
    t.after(() => rm(dir, { recursive: true, force: true }));
    return dir;
  });
}

async function prepareProductionStore(t, idp) {
  const dir = await temporaryDir(t);
  const app = await start({
    environment: 'production',
    persist: dir,
    company: productionCompany(),
    outboundService: idp.outboundService,
  });
  try {
    const run = (await app.db.prepare('SELECT run FROM surf_company WHERE singleton=1').first()).run;
    const company = companyOptions(productionCompany());
    company.run = run;
    company.caseCursorSecret = randomBytes(32).toString('hex');
    return { dir, company };
  } finally {
    await app.mf.dispose();
  }
}

async function rawProductionWorker(dir, company, idp, environment) {
  const bindings = {
    SURF_COMPANY: JSON.stringify(company),
    ATTACHMENT_SIGNING_KEY: 'local-test-only-signing-key-32-bytes-minimum',
    CHAT_SIGNING_SECRET: randomBytes(32).toString('hex'),
  };
  if (environment !== undefined) bindings.SURF_ENVIRONMENT = environment;
  const mf = new Miniflare({
    ...convertV4MiniflareOptions({
      outboundService: idp.outboundService,
      host: '127.0.0.1',
      port: 0,
      cf: false,
      compatibilityDate: '2026-12-08',
      compatibilityFlags: ['fetch_redirect_error'],
      modules: [{ type: 'ESModule', path: join(root, 'dist/index.js') }],
      modulesRoot: join(root, 'dist'),
      d1Databases: { DB: 'surf-local' },
      r2Buckets: { ATTACHMENTS: 'surf-attachments-local' },
      bindings,
      resourcePersistencePath: dir,
      assets: {
        directory: join(root, 'public'),
        binding: 'ASSETS',
        run_worker_first: true,
        routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
      },
    }),
    telemetry: { enabled: false },
    enableDevRegistry: false,
  });
  const url = await mf.ready;
  return { mf, url };
}

test('cookieHeader always adds all three directives and development relaxation keeps order and other attributes', async () => {
  assert.equal(
    cookieHeader({ name: 'a', value: '1', path: '/', sameSite: 'Strict', maxAge: 28800 }),
    'a=1; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800; Secure',
  );
  assert.equal(
    cookieHeader({ name: 'tx', value: '', path: '/api/v1/auth/sso', sameSite: 'Lax', maxAge: 0 }),
    'tx=; Path=/api/v1/auth/sso; HttpOnly; SameSite=Lax; Max-Age=0; Secure',
  );

  const response = new Response('body', { status: 201, headers: { 'content-type': 'text/plain' } });
  response.headers.append('set-cookie', 'a=1; Path=/; HttpOnly; SameSite=Strict; Max-Age=60; Secure');
  response.headers.append('set-cookie', 'b=2; Path=/; HttpOnly; SameSite=Lax; Max-Age=300; Secure');
  response.headers.append('set-cookie', 'c=3; Path=/; HttpOnly; SameSite=Strict');
  const relaxed = relaxDevelopmentCookies(response);
  assert.equal(relaxed.status, 201);
  assert.equal(relaxed.headers.get('content-type'), 'text/plain');
  assert.deepEqual(relaxed.headers.getSetCookie(), [
    'a=1; Path=/; HttpOnly; SameSite=Strict; Max-Age=60',
    'b=2; Path=/; HttpOnly; SameSite=Lax; Max-Age=300',
    'c=3; Path=/; HttpOnly; SameSite=Strict',
  ]);
  assert.equal(await relaxed.text(), 'body');

  const empty = new Response(null, { status: 204 });
  assert.equal(relaxDevelopmentCookies(empty), empty);
});

test('production OIDC cookies, me signal clearing, and local or mock IdP refusal', async (t) => {
  const idp = createIdp();
  idp.setSubject('sub-production');
  const app = await productionApp(t, idp);
  const origin = app.url.origin;
  await addOidcUser(app, 'alice', 'sub-production', { name: 'Alice' });

  const begin = await startOidc(app, idp);
  assertProtected(begin.txHeader, {
    name: 'surf_oidc_tx_alpha', path: '/api/v1/auth/sso', sameSite: 'Lax', maxAge: 300,
  });

  const callback = await fetch(begin.callbackUrl, {
    redirect: 'manual', headers: { cookie: begin.txPair },
  });
  assert.equal(callback.status, 303);
  const callbackCookies = callback.headers.getSetCookie();
  assert.equal(callbackCookies.length, 3);
  assertProtected(callbackCookies[0], {
    name: 'surf_session_alpha', path: '/', sameSite: 'Strict', maxAge: 28800,
  });
  assertProtected(callbackCookies[1], {
    name: 'surf_oidc_tx_alpha', path: '/api/v1/auth/sso', sameSite: 'Lax', maxAge: 0,
  });
  assert.equal(
    callbackCookies[2],
    'surf_sso_sync_alpha=1; Path=/; HttpOnly; SameSite=Strict; Max-Age=60; Secure',
  );
  const sessionPair = callbackCookies[0].split(';')[0];
  const syncPair = callbackCookies[2].split(';')[0];

  const plain = await fetch(origin + '/api/v1/me', { headers: { cookie: sessionPair } });
  assert.equal(plain.status, 200);
  assert.equal(plain.headers.getSetCookie().length, 0);
  const plainText = await plain.text();
  assert.equal(JSON.parse(plainText).session_changed, undefined);

  const signaled = await fetch(origin + '/api/v1/me', {
    headers: { cookie: `foo=bar; ${sessionPair}; ${syncPair}; baz=qux` },
  });
  assert.equal(signaled.status, 200);
  const signaledText = await signaled.text();
  const signaledBody = JSON.parse(signaledText);
  assert.equal(Object.keys(signaledBody)[0], 'session_changed');
  assert.equal(signaledBody.session_changed, true);
  assert.equal(signaledBody.user.id, 'alice');
  assert.equal(signaledText, '{"session_changed":true,' + plainText.slice(1));
  assert.deepEqual(signaled.headers.getSetCookie(), [
    'surf_sso_sync_alpha=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure',
  ]);

  for (const other of [
    'surf_sso_sync_alpha=10', 'surf_sso_sync_alpha=0', 'prev_surf_sso_sync_alpha=1',
    'surf_sso_sync_bravo=1', 'foo=1',
  ]) {
    const response = await fetch(origin + '/api/v1/me', {
      headers: { cookie: `${sessionPair}; ${other}` },
    });
    assert.equal(response.status, 200, other);
    assert.equal(response.headers.getSetCookie().length, 0, other);
    assert.equal(await response.text(), plainText, other);
  }

  const localToken = crypto.randomUUID() + '.' + crypto.randomUUID();
  const localHash = createHash('sha256').update(localToken).digest('hex');
  await app.db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at)
    VALUES (?,?,unixepoch() + 28800)`).bind(localHash, 'alice').run();
  const localPair = `surf_session_alpha=${localToken}`;
  const localPlain = await fetch(origin + '/api/v1/me', { headers: { cookie: localPair } });
  const localPlainText = await localPlain.text();
  assert.equal(JSON.parse(localPlainText).user.auth_method, 'local');
  const localWithSignal = await fetch(origin + '/api/v1/me', {
    headers: { cookie: `${localPair}; ${syncPair}` },
  });
  assert.equal(localWithSignal.status, 200);
  assert.equal(localWithSignal.headers.getSetCookie().length, 0);
  assert.equal(await localWithSignal.text(), localPlainText);

  const failureStart = await startOidc(app, idp);
  const failedUrl = new URL(failureStart.callbackUrl);
  failedUrl.searchParams.delete('code');
  failedUrl.searchParams.set('error', 'access_denied');
  const failed = await fetch(failedUrl, {
    redirect: 'manual', headers: { cookie: failureStart.txPair },
  });
  assert.equal(failed.status, 401);
  assert.equal((await failed.json()).code, 'OIDC_IDP_ERROR');
  assert.equal(
    findCookie(failed, 'surf_oidc_tx_alpha'),
    'surf_oidc_tx_alpha=; Path=/api/v1/auth/sso; HttpOnly; SameSite=Lax; Max-Age=0; Secure',
  );

  const localLogin = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(localLogin.status, 404);
  assert.deepEqual(localLogin.headers.getSetCookie(), []);
  assert.equal((await fetch(origin + '/api/v1/local/accounts')).status, 404);

  for (const path of ['/api/v1/integrations/idp/exchange', '/api/v1/integrations/idp/revoke']) {
    const response = await fetch(origin + path, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(response.status, 404, path);
    assert.deepEqual(response.headers.getSetCookie(), [], path);
  }

  const logout = await fetch(origin + '/api/v1/auth/sso/logout', {
    method: 'POST', headers: { cookie: sessionPair, origin },
  });
  assert.equal(logout.status, 200);
  const logoutCookies = logout.headers.getSetCookie();
  assert.equal(logoutCookies.length, 2);
  assertProtected(logoutCookies[0], {
    name: 'surf_session_alpha', path: '/', sameSite: 'Strict', maxAge: 0,
  });
  assert.equal(
    logoutCookies[1],
    'surf_sso_sync_alpha=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Secure',
  );
});

test('production keeps Secure with forwarding headers and every non-development Worker binding', async (t) => {
  const idp = createIdp();
  idp.setSubject('sub-forwarded');
  const app = await productionApp(t, idp);
  await addOidcUser(app, 'forwarded-user', 'sub-forwarded');
  const forwarded = {
    'x-forwarded-proto': 'http',
    forwarded: 'proto=http;host=evil.example',
    'x-forwarded-host': 'evil.example',
    'x-forwarded-ssl': 'off',
  };
  const startResponse = await fetch(app.url.origin + '/api/v1/auth/sso/start', {
    redirect: 'manual', headers: forwarded,
  });
  assert.equal(startResponse.status, 302);
  assertProtected(findCookie(startResponse, 'surf_oidc_tx_alpha'), {
    name: 'surf_oidc_tx_alpha', path: '/api/v1/auth/sso', sameSite: 'Lax', maxAge: 300,
  });
  const callback = await fetch(idp.authorizeUrlToCallback(startResponse.headers.get('location')), {
    redirect: 'manual',
    headers: { cookie: findCookie(startResponse, 'surf_oidc_tx_alpha').split(';')[0], ...forwarded },
  });
  assert.equal(callback.status, 303);
  for (const cookie of callback.headers.getSetCookie()) {
    assert.match(cookie, /; Secure$/, cookie);
  }

  const { dir, company } = await prepareProductionStore(t, idp);
  for (const environment of [undefined, '', 'production', 'Development', 'development ', 'dev']) {
    const { mf, url } = await rawProductionWorker(dir, company, idp, environment);
    try {
      const response = await fetch(url.origin + '/api/v1/auth/sso/start', {
        redirect: 'manual', headers: forwarded,
      });
      const label = JSON.stringify(environment);
      assert.equal(response.status, 302, label);
      assertProtected(findCookie(response, 'surf_oidc_tx_alpha'), {
        name: 'surf_oidc_tx_alpha', path: '/api/v1/auth/sso', sameSite: 'Lax', maxAge: 300,
      });
    } finally {
      await mf.dispose();
    }
  }
});

test('development local cookies and mock IdP cookies keep HttpOnly and SameSite without Secure', async (t) => {
  const app = await start({ environment: 'development' });
  t.after(() => app.mf.dispose());
  const origin = app.url.origin;

  const login = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(login.status, 200);
  const loginCookie = findCookie(login, 'surf_session');
  assert.match(loginCookie, /^surf_session=[^;]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800$/);
  assert.doesNotMatch(loginCookie, /Secure/);
  const sessionPair = loginCookie.split(';')[0];

  const adminEmail = (await app.db.prepare("SELECT email FROM users WHERE id = 'admin'").first()).email;
  const issued = await fetch(origin + '/api/v1/integrations/idp/assertions', {
    method: 'POST',
    headers: {
      origin, cookie: sessionPair, 'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      subject: 'external-admin', email: adminEmail, displayName: '高橋 蓮',
      audience: 'surf-local', nonce: 'nonce-cookie-123',
      redirectUri: 'http://localhost:8794/integrations/callback', ttlSeconds: 120,
    }),
  });
  assert.equal(issued.status, 201, await issued.clone().text());
  const { assertion } = await issued.json();

  const exchanged = await fetch(origin + '/api/v1/integrations/idp/exchange', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({
      assertion, nonce: 'nonce-cookie-123',
      redirectUri: 'http://localhost:8794/integrations/callback', audience: 'surf-local',
    }),
  });
  assert.equal(exchanged.status, 200, await exchanged.clone().text());
  const integrationCookie = findCookie(exchanged, 'surf_integration_session');
  assert.match(integrationCookie,
    /^surf_integration_session=[^;]+; Path=\/api\/v1\/integrations; HttpOnly; SameSite=Strict; Max-Age=28800$/);
  assert.doesNotMatch(integrationCookie, /Secure/);
  const integrationPair = integrationCookie.split(';')[0];

  const revoked = await fetch(origin + '/api/v1/integrations/idp/revoke', {
    method: 'POST', headers: { origin, cookie: integrationPair },
  });
  assert.equal(revoked.status, 200);
  assert.equal(
    findCookie(revoked, 'surf_integration_session'),
    'surf_integration_session=; Path=/api/v1/integrations; HttpOnly; SameSite=Strict; Max-Age=0',
  );

  const logout = await fetch(origin + '/api/v1/local/logout', {
    method: 'POST', headers: { origin, cookie: sessionPair },
  });
  assert.equal(logout.status, 200);
  assert.equal(
    findCookie(logout, 'surf_session'),
    'surf_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0',
  );
});

test('development OIDC cookies and me signal clearing omit only Secure', async (t) => {
  const idp = createIdp();
  idp.setSubject('sub-dev');
  const app = await start({
    environment: 'development',
    company: productionCompany(),
    outboundService: idp.outboundService,
  });
  t.after(() => app.mf.dispose());
  await addOidcUser(app, 'dev-user', 'sub-dev');

  const begin = await startOidc(app, idp);
  assert.match(begin.txHeader,
    /^surf_oidc_tx_alpha=[^;]+; Path=\/api\/v1\/auth\/sso; HttpOnly; SameSite=Lax; Max-Age=300$/);
  assert.doesNotMatch(begin.txHeader, /Secure/);

  const callback = await fetch(begin.callbackUrl, { redirect: 'manual', headers: { cookie: begin.txPair } });
  assert.equal(callback.status, 303);
  const cookies = callback.headers.getSetCookie();
  assert.equal(cookies.length, 3);
  assert.equal(cookies[2], 'surf_sso_sync_alpha=1; Path=/; HttpOnly; SameSite=Strict; Max-Age=60');
  for (const cookie of cookies) {
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=/);
    assert.doesNotMatch(cookie, /Secure/);
  }
  const sessionPair = cookies[0].split(';')[0];
  const syncPair = cookies[2].split(';')[0];
  const me = await fetch(app.url.origin + '/api/v1/me', {
    headers: { cookie: `${sessionPair}; ${syncPair}` },
  });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).session_changed, true);
  assert.equal(
    findCookie(me, 'surf_sso_sync_alpha'),
    'surf_sso_sync_alpha=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0',
  );
});

test('production updates with cross-site, null or missing Origin are denied without changing data', async (t) => {
  const idp = createIdp();
  idp.setSubject('sub-origin');
  const app = await productionApp(t, idp);
  const origin = app.url.origin;
  await addOidcUser(app, 'origin-user', 'sub-origin', { name: 'Origin User' });
  const { response: callback } = await finishOidcLogin(app, idp);
  const sessionPair = findCookie(callback, 'surf_session_alpha').split(';')[0];
  const before = await app.db.prepare("SELECT language,version FROM users WHERE id = 'origin-user'").first();
  const beforeOperations = await app.db.prepare('SELECT count(*) AS n FROM operations').first('n');

  const attempts = [
    { label: 'other site', headers: { origin: 'https://evil.example' } },
    { label: 'null', headers: { origin: 'null' } },
    { label: 'missing', headers: {} },
  ];
  for (const { label, headers } of attempts) {
    const response = await fetch(origin + '/api/v1/me', {
      method: 'PATCH',
      headers: {
        cookie: sessionPair,
        'content-type': 'application/json',
        'idempotency-key': crypto.randomUUID(),
        ...headers,
      },
      body: JSON.stringify({ version: before.version, language: 'en' }),
    });
    const body = await response.json();
    assert.equal(response.status, 403, label);
    assert.equal(body.code, 'ORIGIN_DENIED', label);
  }
  assert.deepEqual(
    await app.db.prepare("SELECT language,version FROM users WHERE id = 'origin-user'").first(),
    before,
  );
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM operations').first('n'), beforeOperations);

  const allowed = await fetch(origin + '/api/v1/me', {
    method: 'PATCH',
    headers: {
      cookie: sessionPair,
      origin,
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({ version: before.version, language: 'en' }),
  });
  assert.equal(allowed.status, 200, await allowed.clone().text());
  assert.equal(
    (await app.db.prepare("SELECT language FROM users WHERE id = 'origin-user'").first()).language,
    'en',
  );
});

async function collectFiles(dir, prefix = '') {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isDirectory()) result.push(...await collectFiles(join(dir, entry.name), relative));
    else if (entry.isFile()) result.push(relative);
  }
  return result;
}

function readExpression(source, start) {
  let i = start;
  while (i < source.length && /\s/.test(source[i])) i += 1;
  const begin = i;
  let depth = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < source.length) {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === quote) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (depth === 0 && (ch === ',' || ch === ')' || ch === '}' || ch === ';')) {
      return source.slice(begin, i).trim();
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    i += 1;
  }
  return source.slice(begin).trim();
}

function isCookieExpression(expression, headerFns, derivedVars) {
  const text = expression.trim();
  const call = /^([A-Za-z_$][\w$]*)\s*\(/.exec(text);
  if (call) {
    // The call must be the whole value, so nothing can edit its result.
    const inner = text.slice(call[0].length);
    let depth = 1;
    let end = -1;
    for (let i = 0; i < inner.length && end < 0; i += 1) {
      if (inner[i] === '(') depth += 1;
      else if (inner[i] === ')' && --depth === 0) end = i;
    }
    return end === inner.length - 1 && (call[1] === 'cookieHeader' || headerFns.has(call[1]));
  }
  return /^[A-Za-z_$][\w$]*$/.test(text) && derivedVars.has(text);
}

function analyzeCookieSources(sources) {
  const errors = [];
  const pairs = new Set();
  for (const [file, source] of Object.entries(sources)) {
    if (file === 'src/cookies.ts') continue;
    for (const forbidden of ['Max-Age=', 'HttpOnly', 'SameSite=']) {
      // Cache-Control also uses a lowercase max-age, so only that one is exact.
      if (source.includes(forbidden) || (forbidden !== 'Max-Age='
          && source.toLowerCase().includes(forbidden.toLowerCase()))) errors.push(`${file}: hand-written cookie attribute ${forbidden}`);
    }
    const headerFns = new Set();
    for (const match of source.matchAll(/\bcookieHeader\s*\(/g)) {
      const before = source.slice(0, match.index);
      const definitions = [...before.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)];
      const fn = definitions.at(-1)?.[1];
      if (!fn) {
        errors.push(`${file}: cookieHeader call outside a named function`);
        continue;
      }
      headerFns.add(fn);
      pairs.add(`${file} の ${fn}`);
    }
    const derivedVars = new Set();
    let changed = true;
    while (changed) {
      changed = false;
      for (const match of source.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+);/g)) {
        if (!derivedVars.has(match[1]) && isCookieExpression(match[2], headerFns, derivedVars)) {
          derivedVars.add(match[1]);
          changed = true;
        }
      }
    }
    for (const match of source.matchAll(/['"`]set-cookie['"`]/gi)) {
      const token = match[0];
      let pos = match.index + token.length;
      while (/\s/.test(source[pos])) pos += 1;
      if (source[pos] === ':') {
        const expression = readExpression(source, pos + 1);
        if (!isCookieExpression(expression, headerFns, derivedVars)) {
          errors.push(`${file}: set-cookie is not derived from cookieHeader: ${expression}`);
        }
      } else if (source[pos] === ',') {
        const before = source.slice(Math.max(0, match.index - 80), match.index);
        if (!/\.(?:set|append)\(\s*$/.test(before)) {
          errors.push(`${file}: unexpected set-cookie call`);
          continue;
        }
        const expression = readExpression(source, pos + 1);
        if (!isCookieExpression(expression, headerFns, derivedVars)) {
          errors.push(`${file}: set-cookie is not derived from cookieHeader: ${expression}`);
        }
      } else {
        errors.push(`${file}: unexpected set-cookie usage`);
      }
    }
  }
  return { errors, pairs };
}

function parseCookieDoc(markdown) {
  const lines = markdown.split('\n');
  const header = '| 名前 | 何に使うか | 発行する箇所 | Path | SameSite | 期限 |';
  const at = lines.indexOf(header);
  assert.ok(at >= 0, 'cookie table header');
  const pairs = new Set();
  assert.match(lines[at + 1], /^\|---\|---\|---\|---\|---\|---\|$/);
  for (let i = at + 2; i < lines.length && lines[i].startsWith('|'); i += 1) {
    const cells = lines[i].slice(1, -1).split('|').map((cell) => cell.trim());
    assert.equal(cells.length, 6, lines[i]);
    for (const match of cells[2].matchAll(/`(src\/[^`]+)` の `([A-Za-z_$][\w$]*)`/g)) {
      pairs.add(`${match[1]} の ${match[2]}`);
    }
  }
  assert.ok(pairs.size > 0, 'documented issuer locations');
  return pairs;
}

function validateCookieDoc(sources, markdown) {
  const { errors, pairs } = analyzeCookieSources(sources);
  const docPairs = parseCookieDoc(markdown);
  for (const pair of pairs) if (!docPairs.has(pair)) errors.push(`missing from docs/cookies.md: ${pair}`);
  for (const pair of docPairs) if (!pairs.has(pair)) errors.push(`documented but not issued in src: ${pair}`);
  return errors;
}

test('static cookie rules match src, docs/cookies.md and public files, and reject synthetic drift', async (t) => {
  const files = (await collectFiles(join(root, 'src'))).filter((file) => file.endsWith('.ts')).sort();
  const sources = {};
  for (const file of files) sources['src/' + file] = await readFile(join(root, 'src', file), 'utf8');
  const doc = await readFile(new URL('../docs/cookies.md', import.meta.url), 'utf8');
  assert.deepEqual(validateCookieDoc(sources, doc), []);

  for (const file of await collectFiles(join(root, 'public'))) {
    const text = await readFile(join(root, 'public', file), 'utf8').catch(() => '');
    assert.equal(text.includes('document.cookie'), false, `public/${file} must not read document.cookie`);
  }

  const handwritten = { ...sources };
  handwritten['src/index.ts'] = handwritten['src/index.ts'].replace(
    'function harden(response: Response, shell = false) {',
    "function injected(response: Response) {\n  response.headers.set('set-cookie', 'extra=1; Path=/; HttpOnly; SameSite=Strict');\n  return response;\n}\n\nfunction harden(response: Response, shell = false) {",
  );
  assert.notEqual(handwritten['src/index.ts'], sources['src/index.ts']);
  const handwrittenErrors = analyzeCookieSources(handwritten).errors;
  assert.ok(handwrittenErrors.some((error) => error.includes('hand-written cookie attribute')));
  assert.ok(handwrittenErrors.some((error) => error.includes('not derived from cookieHeader')));

  const plainHandwritten = { ...sources };
  plainHandwritten['src/index.ts'] = plainHandwritten['src/index.ts'].replace(
    'function harden(response: Response, shell = false) {',
    "function injected(response: Response) {\n  response.headers.set('set-cookie', 'extra=1; Path=/');\n  return response;\n}\n\nfunction harden(response: Response, shell = false) {",
  );
  const plainErrors = analyzeCookieSources(plainHandwritten).errors;
  assert.ok(plainErrors.some((error) => error.includes('not derived from cookieHeader')));
  assert.equal(plainErrors.some((error) => error.includes('hand-written cookie attribute')), false);

  for (const value of ["'Set-Cookie', 'extra=1; Path=/'", "`set-cookie`, 'extra=1; Path=/'",
    "'set-cookie', cookieHeader({ name: 'extra', value: '1', path: '/', sameSite: 'Strict', maxAge: 60 }).slice(0, -8)"]) {
    const edited = { ...sources };
    edited['src/index.ts'] += `\nfunction injected(response: Response) {\n  response.headers.set(${value});\n}\n`;
    assert.ok(analyzeCookieSources(edited).errors.some((error) => error.includes('not derived from cookieHeader')), value);
  }

  const extraIssuer = { ...sources };
  extraIssuer['src/index.ts'] +=
    "\nfunction extraCookie() {\n  return cookieHeader({ name: 'extra', value: '1', path: '/', sameSite: 'Strict', maxAge: 60 });\n}\n";
  assert.ok(validateCookieDoc(extraIssuer, doc).some((error) =>
    error.includes('missing from docs/cookies.md: src/index.ts の extraCookie')));

  const missingDocRow = doc.replace(/^\| `surf_sso_sync_<会社ID>` \| `GET \/api\/v1\/me`[^\n]*\n/m, '');
  assert.notEqual(missingDocRow, doc);
  assert.ok(validateCookieDoc(sources, missingDocRow).some((error) =>
    error.includes('missing from docs/cookies.md: src/directory.ts の meRead')));

  const extraDocRow = doc.replace(
    '| `surf_sso_sync_<会社ID>` | `GET /api/v1/me` が合図を読んだ時の消去 | `src/directory.ts` の `meRead` | `/` | `Strict` | 0 秒 |',
    '| `surf_sso_sync_<会社ID>` | `GET /api/v1/me` が合図を読んだ時の消去 | `src/directory.ts` の `missingRead` | `/` | `Strict` | 0 秒 |',
  );
  assert.notEqual(extraDocRow, doc);
  assert.ok(validateCookieDoc(sources, extraDocRow).some((error) =>
    error.includes('documented but not issued in src: src/directory.ts の missingRead')));
});
