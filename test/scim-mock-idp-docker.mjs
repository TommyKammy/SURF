// Explicit opt-in Docker integration test for the company-scoped SCIM 2.0
// inbound server against ghcr.io/ssojet/mock-idp at the pinned digest shared
// with the OIDC SSO test. No host network publication beyond loopback and a
// test-only forwarder reachable from the container.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { start } from '../local/runtime.mjs';

const MOCK_IDP_IMAGE = 'ghcr.io/ssojet/mock-idp@sha256:d92068e81b94fe465953dc198080ce9005a53518a3e1637bb953349deab76f14';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 20000, stdio: 'pipe' }).trim();
const SCHEMA_PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

function portConflict(error) {
  const text = `${error?.code ?? ''} ${error?.message ?? ''} ${error?.stderr ?? ''} ${String(error)}`;
  return /EADDRINUSE|address already in use|port is already allocated|already allocated|failed to bind/i.test(text);
}

async function freePort() {
  const server = createNetServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function scimDigest(companyId, token) {
  return createHash('sha256').update(companyId + ':' + token).digest('hex');
}

// The test Worker stays bound to loopback only. This tiny HTTP proxy listens on
// 0.0.0.0 inside the test process and forwards only /api/v1/scim/v2/* to the
// target SURF site while rewriting Host to the loopback authority it expects.
async function startScimForwarder(t, targetOrigin) {
  const target = new URL(targetOrigin);
  const server = createHttpServer((request, response) => {
    let parsed;
    try {
      parsed = new URL(request.url ?? '', 'http://127.0.0.1');
    } catch {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
      return;
    }
    if (!request.url || request.url.includes('..') ||
        !(parsed.pathname === '/api/v1/scim/v2' || parsed.pathname.startsWith('/api/v1/scim/v2/'))) {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
      return;
    }
    const forwardPath = parsed.pathname + parsed.search;
    const upstream = httpRequest({
      hostname: '127.0.0.1',
      port: Number(target.port),
      method: request.method,
      path: forwardPath,
      headers: { ...request.headers, host: target.host },
    }, (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    });
    upstream.on('error', () => {
      if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain' });
      response.end('upstream error');
    });
    request.pipe(upstream);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '0.0.0.0', resolve);
  });
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  }));
  return { port: server.address().port, urlForContainer: `http://host.docker.internal:${server.address().port}/api/v1/scim/v2` };
}

test('mock-idp Docker: Okta and Entra SCIM conformance, sync, OIDC SSO and deactivation', { timeout: 240000 }, async t => {
  const context = docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}');
  assert.ok(context.startsWith('unix://') && !process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT,
    'Use a local Docker context with no endpoint overrides');
  let port = 0;
  let base = '';
  let container = '';
  for (let attempt = 1; attempt <= 5; attempt++) {
    port = await freePort();
    base = `http://127.0.0.1:${port}`;
    try {
      container = docker('run', '-d', '--rm', '--pull=never',
        '--read-only', '--cap-drop=ALL', '--security-opt', 'no-new-privileges',
        '--add-host=host.docker.internal:host-gateway',
        '-e', 'MOCKIDP_DATA=',
        '-e', `MOCKIDP_BASE_URL=${base}`,
        '-p', `127.0.0.1:${port}:7070`,
        MOCK_IDP_IMAGE);
    } catch (error) {
      if (attempt < 5 && portConflict(error)) { await delay(100); continue; }
      throw error;
    }
    break;
  }
  assert.ok(container, 'mock-idp container did not start');
  t.after(() => {
    try { docker('rm', '-f', container); } catch { /* already removed */ }
  });

  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const response = await fetch(base + '/api/info');
      if (response.ok) { ready = true; break; }
    } catch { /* booting */ }
    await delay(100);
  }
  assert.ok(ready, 'mock-idp did not become ready');
  t.diagnostic(`mock-idp ${base} container ${container.slice(0, 12)}`);

  async function api(method, path, body) {
    const response = await fetch(base + '/api' + path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    assert.ok(response.ok, `${method} ${path} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  }

  const alphaTenant = await api('POST', '/tenants', {
    id: 'scim-alpha', name: 'SCIM Alpha', provider: 'okta', domain: 'alpha.example', seed: false,
  });
  const bravoTenant = await api('POST', '/tenants', {
    id: 'scim-bravo', name: 'SCIM Bravo', provider: 'entra', domain: 'bravo.example', seed: false,
  });
  assert.equal(alphaTenant.provider, 'okta');
  assert.equal(bravoTenant.provider, 'entra');
  assert.ok(bravoTenant.externalId);

  const alice = await api('POST', `/tenants/${alphaTenant.id}/users`, {
    userName: 'alice@alpha.example', email: 'alice@alpha.example', emailVerified: true,
    givenName: 'Alice', familyName: 'Anderson', password: 'password', active: true,
  });
  const bob = await api('POST', `/tenants/${bravoTenant.id}/users`, {
    userName: 'bob@bravo.example', email: 'bob@bravo.example', emailVerified: true,
    givenName: 'Bob', familyName: 'Brown', password: 'password', active: true,
  });

  async function launchSite(id, tenantId, issuer, buildOidc, scimProvider) {
    let lastError;
    for (let attempt = 1; attempt <= 5; attempt++) {
      const sitePort = await freePort();
      const redirectUri = `http://127.0.0.1:${sitePort}/api/v1/auth/sso/callback`;
      const app = await api('POST', `/tenants/${tenantId}/apps`, {
        type: 'oidc', name: `${id} app ${attempt}`, redirectUris: [redirectUri],
        requirePkce: true, public: id === 'bravo',
      });
      const token = randomBytes(24).toString('hex');
      const config = {
        id,
        mode: 'locked',
        oidc: {
          issuer,
          clientId: app.clientId,
          ...(app.clientSecret ? { clientSecret: app.clientSecret } : {}),
          ...buildOidc(issuer),
        },
        scim: {
          provider: scimProvider,
          keys: [{ digest: scimDigest(id, token), expiresAt: Date.now() + 30 * 60000 }],
          perMinute: 600,
          linkOidc: true,
        },
      };
      let site;
      try {
        site = await start({ port: sitePort, company: config });
      } catch (error) {
        lastError = error;
        if (attempt < 5 && portConflict(error)) { await delay(100); continue; }
        throw error;
      }
      t.after(async () => { await site.mf.dispose(); });
      return { ...site, id, token, app, redirectUri, origin: site.url.origin };
    }
    throw lastError ?? new Error(`Could not start SCIM site ${id}`);
  }

  const alphaIssuer = `${base}/t/${alphaTenant.id}`;
  const bravoIssuer = `${base}/t/${bravoTenant.id}`;
  const alpha = await launchSite('alpha', alphaTenant.id, alphaIssuer, () => ({
    provider: 'okta', requireMfa: false, requireVerifiedEmail: true, clockSkewSeconds: 60,
  }), 'okta');
  const bravo = await launchSite('bravo', bravoTenant.id, bravoIssuer, () => ({
    provider: 'entra', tenantId: bravoTenant.externalId,
    requireMfa: false, requireVerifiedEmail: false, clockSkewSeconds: 60,
  }), 'entra');

  const alphaForwarder = await startScimForwarder(t, alpha.origin);
  const bravoForwarder = await startScimForwarder(t, bravo.origin);
  const rawProxyStatus = (path) => new Promise((resolve, reject) => {
    const request = httpRequest({ hostname: '127.0.0.1', port: alphaForwarder.port, path, method: 'GET' }, (response) => {
      response.resume(); response.on('end', () => resolve(response.statusCode));
    });
    request.on('error', reject); request.end();
  });
  assert.equal(await rawProxyStatus('/api/v1/scim/v2evil'), 404);
  assert.equal(await rawProxyStatus('/api/v1/scim/v2/../local/accounts'), 404);
  const alphaTarget = await api('POST', `/tenants/${alphaTenant.id}/scim-targets`, {
    name: 'surf-alpha', baseUrl: alphaForwarder.urlForContainer, token: alpha.token, autoPush: false,
  });
  const bravoTarget = await api('POST', `/tenants/${bravoTenant.id}/scim-targets`, {
    name: 'surf-bravo', baseUrl: bravoForwarder.urlForContainer, token: bravo.token, autoPush: false,
  });

  async function conformance(tenantId, targetId, flavor) {
    const result = await api('POST', `/tenants/${tenantId}/scim-targets/${targetId}/conformance`, { flavor });
    t.diagnostic(`${flavor} conformance: passed=${result.passed} failed=${result.failed} warned=${result.warned}`);
    if (result.passed !== 24 || result.failed !== 0 || result.warned !== 0) {
      const issues = (result.checks ?? []).filter((check) => check.result !== 'pass');
      t.diagnostic(JSON.stringify(issues, null, 2));
    }
    assert.equal(result.passed, 24);
    assert.equal(result.failed, 0);
    assert.equal(result.warned, 0);
  }

  await conformance(alphaTenant.id, alphaTarget.id, 'okta');
  await conformance(bravoTenant.id, bravoTarget.id, 'entra');

  async function scim(site, method, path, body, headers = {}) {
    const requestHeaders = {
      authorization: `Bearer ${site.token}`,
      accept: 'application/scim+json',
      ...headers,
    };
    if (body !== undefined) {
      requestHeaders['content-type'] = 'application/scim+json';
    }
    return fetch(`${site.origin}/api/v1/scim/v2${path}`, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function scimJson(response, label) {
    const text = await response.text();
    let value;
    try { value = JSON.parse(text); } catch {
      throw new Error(`Invalid SCIM JSON ${label} status=${response.status} body=${text.slice(0, 200)}`);
    }
    assert.ok(response.ok, `${label}: ${response.status} ${text.slice(0, 300)}`);
    return value;
  }

  async function findScimUser(site, userName) {
    const response = await scim(site, 'GET',
      '/Users?filter=' + encodeURIComponent(`userName eq "${userName}"`));
    const data = await scimJson(response, 'find user ' + userName);
    assert.equal(data.totalResults, 1, `expected one SCIM user for ${userName}`);
    return data.Resources[0];
  }

  async function sync(tenantId, targetId, label) {
    const result = await api('POST', `/tenants/${tenantId}/scim-targets/${targetId}/sync`, {});
    assert.equal(result.failed, 0, `${label}: ${JSON.stringify(result.checks)}`);
    return result;
  }

  async function oidcLogin(site, tenantId, userName) {
    await api('PATCH', `/tenants/${tenantId}/simulations`, { autoLogin: userName });
    const started = await fetch(site.origin + '/api/v1/auth/sso/start', { redirect: 'manual' });
    assert.equal(started.status, 302, await started.text());
    const tx = started.headers.getSetCookie?.().find((value) => value.startsWith(`surf_oidc_tx_${site.id}=`));
    assert.ok(tx, 'transaction binding cookie');
    const authorize = await fetch(started.headers.get('location'), { redirect: 'manual' });
    if (authorize.status !== 302) return { response: authorize, cookie: '', token: '' };
    const callback = await fetch(authorize.headers.get('location'), {
      redirect: 'manual', headers: { cookie: tx.split(';')[0] },
    });
    const session = callback.headers.getSetCookie?.().find((value) => value.startsWith(`surf_session_${site.id}=`));
    return {
      response: callback,
      cookie: session ? session.split(';')[0] : '',
      token: session ? session.split(';')[0].slice(`surf_session_${site.id}=`.length) : '',
    };
  }

  async function sessionCounts(site) {
    const local = await site.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n');
    const oidc = await site.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n');
    return { local, oidc };
  }

  // Okta company: sync from mock-idp, link the synced account with externalId
  // equal to the Okta sub, then login through real mock-idp OIDC.
  const alphaSync = await sync(alphaTenant.id, alphaTarget.id, 'alpha initial sync');
  assert.ok(alphaSync.passed >= 1);
  let alphaUser = await findScimUser(alpha, 'alice@alpha.example');
  let response = await scim(alpha, 'PATCH', `/Users/${alphaUser.id}`, {
    schemas: [SCHEMA_PATCH],
    Operations: [{ op: 'replace', value: { externalId: alice.id } }],
  });
  alphaUser = await scimJson(response, 'alpha link externalId');
  assert.equal(alphaUser.externalId, alice.id);

  let login = await oidcLogin(alpha, alphaTenant.id, alice.userName);
  assert.equal(login.response.status, 303, await login.response.clone().text());
  assert.ok(login.cookie);
  let me = await fetch(alpha.origin + '/api/v1/me', { headers: { cookie: login.cookie } });
  assert.equal(me.status, 200);
  assert.deepEqual(await sessionCounts(alpha), { local: 1, oidc: 1 });

  await api('PATCH', `/tenants/${alphaTenant.id}/users/${encodeURIComponent(alice.id)}`, { active: false });
  await sync(alphaTenant.id, alphaTarget.id, 'alpha deactivation sync');
  assert.equal((await fetch(alpha.origin + '/api/v1/me', { headers: { cookie: login.cookie } })).status, 401);
  assert.deepEqual(await sessionCounts(alpha), { local: 0, oidc: 0 });
  const alphaRelogin = await oidcLogin(alpha, alphaTenant.id, alice.userName);
  assert.equal(alphaRelogin.response.status, 401);
  assert.equal(alphaRelogin.cookie, '');
  const alphaReloginBody = await alphaRelogin.response.json();
  assert.ok(['OIDC_TOKEN_ERROR', 'OIDC_SUBJECT_INACTIVE'].includes(alphaReloginBody.code));

  // Entra company: sync from mock-idp, replace the SCIM externalId with the
  // Entra object id, then login using oid + tid mapping and revoke sessions.
  const bravoSync = await sync(bravoTenant.id, bravoTarget.id, 'bravo initial sync');
  assert.ok(bravoSync.passed >= 1);
  let bravoUser = await findScimUser(bravo, 'bob@bravo.example');
  response = await scim(bravo, 'PATCH', `/Users/${bravoUser.id}`, {
    schemas: [SCHEMA_PATCH],
    Operations: [{ op: 'Replace', path: 'externalId', value: bob.id }],
  });
  bravoUser = await scimJson(response, 'bravo link externalId');
  assert.equal(bravoUser.externalId, bob.id);

  login = await oidcLogin(bravo, bravoTenant.id, bob.userName);
  assert.equal(login.response.status, 303, await login.response.clone().text());
  assert.ok(login.cookie);
  me = await fetch(bravo.origin + '/api/v1/me', { headers: { cookie: login.cookie } });
  assert.equal(me.status, 200);
  assert.deepEqual(await sessionCounts(bravo), { local: 1, oidc: 1 });

  await api('PATCH', `/tenants/${bravoTenant.id}/users/${encodeURIComponent(bob.id)}`, { active: false });
  await sync(bravoTenant.id, bravoTarget.id, 'bravo deactivation sync');
  assert.equal((await fetch(bravo.origin + '/api/v1/me', { headers: { cookie: login.cookie } })).status, 401);
  assert.deepEqual(await sessionCounts(bravo), { local: 0, oidc: 0 });
  const bravoRelogin = await oidcLogin(bravo, bravoTenant.id, bob.userName);
  assert.equal(bravoRelogin.response.status, 401);
  assert.equal(bravoRelogin.cookie, '');

  // Company-scoped credentials do not cross over to the other company.
  const crossed = await fetch(bravo.origin + '/api/v1/scim/v2/Users', {
    headers: { authorization: `Bearer ${alpha.token}`, accept: 'application/scim+json' },
  });
  assert.equal(crossed.status, 401);
  assert.equal(crossed.headers.get('content-type'), 'application/scim+json; charset=utf-8');
  const crossedBody = await crossed.json();
  assert.deepEqual(crossedBody.schemas, ['urn:ietf:params:scim:api:messages:2.0:Error']);
  const reverse = await fetch(alpha.origin + '/api/v1/scim/v2/Users', {
    headers: { authorization: `Bearer ${bravo.token}`, accept: 'application/scim+json' },
  });
  assert.equal(reverse.status, 401);
});
