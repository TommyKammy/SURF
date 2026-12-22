// Explicit opt-in Docker integration test for company OIDC SSO against the
// synthetic Okta / Entra ID provider in ghcr.io/ssojet/mock-idp@sha256:d92068e81b94fe465953dc198080ce9005a53518a3e1637bb953349deab76f14.
// No host network publication, source mount, or image pull.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { start } from '../local/runtime.mjs';

const MOCK_IDP_IMAGE = 'ghcr.io/ssojet/mock-idp@sha256:d92068e81b94fe465953dc198080ce9005a53518a3e1637bb953349deab76f14';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 20000, stdio: 'pipe' }).trim();

function portConflict(error) {
  const text = `${error?.code ?? ''} ${error?.message ?? ''} ${error?.stderr ?? ''} ${String(error)}`;
  return /EADDRINUSE|address already in use|port is already allocated|already allocated|failed to bind/i.test(text);
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

function cookies(response) {
  return response.headers.getSetCookie?.() ?? [];
}

function cookieHeader(response, name) {
  return cookies(response).find(value => value.startsWith(name + '=')) ?? '';
}

function cookiePair(response, name) {
  const header = cookieHeader(response, name);
  return header ? header.split(';')[0] : '';
}

function sessionPair(response, companyId) {
  return cookiePair(response, `surf_session_${companyId}`);
}

async function readJson(response, label = '') {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON ${label} status=${response.status} body=${text.slice(0, 200)}`);
  }
}

test('mock-idp Docker: two-company Okta and Entra OIDC SSO, faults, isolation and logout', { timeout: 180000 }, async t => {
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
    id: 'alpha', name: 'Alpha', provider: 'okta', domain: 'alpha.example', seed: false,
  });
  const bravoTenant = await api('POST', '/tenants', {
    id: 'bravo', name: 'Bravo', provider: 'entra', domain: 'bravo.example', seed: false,
  });
  assert.equal(alphaTenant.provider, 'okta');
  assert.equal(bravoTenant.provider, 'entra');
  assert.ok(bravoTenant.externalId);

  const alice = await api('POST', '/tenants/alpha/users', {
    userName: 'alice@alpha.example', email: 'alice@alpha.example', emailVerified: true,
    givenName: 'Alice', familyName: 'Anderson', password: 'password', active: true,
  });
  const bobCreated = await api('POST', '/tenants/bravo/users', {
    userName: 'bob@bravo.example', email: 'bob@bravo.example',
    givenName: 'Bob', familyName: 'Brown', password: 'password', active: true,
  });
  const bob = await api('PATCH', '/tenants/bravo/users/' + encodeURIComponent(bobCreated.id), { email: '' });
  assert.equal(bob.email, '');

  async function launchSite(id, tenantId, appName, appOptions, buildOidc) {
    let lastError;
    for (let attempt = 1; attempt <= 5; attempt++) {
      const sitePort = await freePort();
      const redirectUri = `http://127.0.0.1:${sitePort}/api/v1/auth/sso/callback`;
      const app = await api('POST', `/tenants/${tenantId}/apps`, {
        type: 'oidc', name: appName, redirectUris: [redirectUri], requirePkce: true, ...appOptions,
      });
      const issuer = `${base}/t/${tenantId}`;
      const oidc = {
        issuer,
        clientId: app.clientId,
        ...(app.clientSecret ? { clientSecret: app.clientSecret } : {}),
        ...buildOidc(app, issuer),
      };
      let site;
      try {
        site = await start({ port: sitePort, company: { id, mode: 'locked', oidc } });
      } catch (error) {
        lastError = error;
        if (attempt < 5 && portConflict(error)) { await delay(100); continue; }
        throw error;
      }
      t.after(async () => { await site.mf.dispose(); });
      const appSite = { ...site, id, issuer, origin: site.url.origin };
      await site.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department)
        VALUES (?,?,?,?,?,?)`).bind(
        id === 'bravo' ? 'bob' : 'alice',
        issuer,
        id === 'bravo' ? `${bravoTenant.externalId}:${bob.id}` : alice.id,
        id === 'bravo' ? 'Bob' : 'Alice',
        id === 'bravo' ? 'agent' : 'admin',
        id === 'bravo' ? 'Sales' : 'IT',
      ).run();
      return { ...appSite, app, redirectUri };
    }
    throw lastError ?? new Error(`Could not start OIDC test site ${id}`);
  }

  const alpha = await launchSite('alpha', 'alpha', 'SURF Alpha', { public: false }, () => ({
    provider: 'okta',
    requireMfa: false,
    requireVerifiedEmail: true,
    clockSkewSeconds: 60,
  }));
  const alphaMfa = await launchSite('alpha-mfa', 'alpha', 'SURF Alpha MFA', { public: false }, () => ({
    provider: 'okta',
    requireMfa: true,
    requireVerifiedEmail: false,
    clockSkewSeconds: 60,
  }));
  const bravo = await launchSite('bravo', 'bravo', 'SURF Bravo', { public: true }, () => ({
    provider: 'entra',
    tenantId: bravoTenant.externalId,
    requireMfa: false,
    requireVerifiedEmail: false,
    clockSkewSeconds: 60,
  }));
  assert.ok(alpha.app.clientSecret);
  assert.equal(bravo.app.clientSecret ?? '', '');

  // locked company keeps local login, account listing and integrations closed.
  assert.equal((await fetch(alpha.origin + '/api/v1/local/accounts')).status, 404);
  assert.equal((await fetch(alpha.origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin: alpha.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  })).status, 404);
  assert.equal((await fetch(alpha.origin + '/api/v1/integrations')).status, 404);

  async function resetSims(tenant, sims) {
    await api('DELETE', `/tenants/${tenant}/simulations`);
    if (sims) await api('PATCH', `/tenants/${tenant}/simulations`, sims);
  }

  async function begin(site, query = '') {
    const response = await fetch(site.origin + '/api/v1/auth/sso/start' + query, { redirect: 'manual' });
    assert.equal(response.status, 302, await response.clone().text());
    const tx = cookieHeader(response, `surf_oidc_tx_${site.id}`);
    assert.ok(tx, 'transaction binding cookie');
    return { response, tx, txPair: tx.split(';')[0], authorizeUrl: response.headers.get('location') };
  }

  async function autoLogin(site, tenant, user, sims = {}, options = {}) {
    await resetSims(tenant, { autoLogin: user, ...sims });
    const started = await begin(site, options.query ?? '');
    const authorizeResponse = await fetch(started.authorizeUrl, { redirect: 'manual' });
    if (options.beforeCallback) await options.beforeCallback();
    if (authorizeResponse.status !== 302) {
      return { ...started, authorizeResponse, response: authorizeResponse };
    }
    const callbackUrl = authorizeResponse.headers.get('location');
    const headers = { cookie: options.cookie ?? started.txPair };
    const callbackResponse = await fetch(callbackUrl, { redirect: 'manual', headers });
    return { ...started, authorizeResponse, callbackUrl, response: callbackResponse };
  }

  async function interactiveMfaLogin(site, tenant, user) {
    await resetSims(tenant, { requireMfa: true });
    const started = await begin(site);
    const authorizeResponse = await fetch(started.authorizeUrl, { redirect: 'manual' });
    assert.equal(authorizeResponse.status, 302);
    const loginUrl = new URL(authorizeResponse.headers.get('location'));
    assert.equal(loginUrl.pathname, `/t/${tenant}/login`);
    const interaction = loginUrl.searchParams.get('i');
    assert.ok(interaction);
    const pick = await fetch(loginUrl, {
      method: 'POST', redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ i: interaction, step: 'pick', user }).toString(),
    });
    assert.equal(pick.status, 200);
    const mfa = await fetch(`${base}/t/${tenant}/login?i=${encodeURIComponent(interaction)}`, {
      method: 'POST', redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ i: interaction, step: 'mfa', code: '123456' }).toString(),
    });
    assert.equal(mfa.status, 302);
    const callbackUrl = mfa.headers.get('location');
    assert.ok(callbackUrl.startsWith(site.origin + '/api/v1/auth/sso/callback'));
    const callbackResponse = await fetch(callbackUrl, { redirect: 'manual', headers: { cookie: started.txPair } });
    return { ...started, response: callbackResponse, callbackUrl };
  }

  async function me(site, cookie) {
    return fetch(site.origin + '/api/v1/me', { headers: { cookie } });
  }

  // Normal Okta login (also warms the SURF discovery/JWKS caches).
  const alphaInitial = await autoLogin(alpha, 'alpha', alice.userName);
  assert.equal(alphaInitial.response.status, 303, await alphaInitial.response.clone().text());
  const alphaSession = sessionPair(alphaInitial.response, 'alpha');
  assert.ok(alphaSession);
  assert.equal(alphaInitial.response.headers.get('location'), '/#home');
  assert.equal((await me(alpha, alphaSession)).status, 200);

  // Public Entra ID app: user mapped by (issuer, tid:oid) with no email claim.
  const bravoInitial = await autoLogin(bravo, 'bravo', bob.userName);
  assert.equal(bravoInitial.response.status, 303, await bravoInitial.response.clone().text());
  const bravoSession = sessionPair(bravoInitial.response, 'bravo');
  assert.ok(bravoSession);
  assert.equal((await me(bravo, bravoSession)).status, 200);
  assert.equal((await readJson(await fetch(bravo.origin + '/api/v1/auth/sso/status'), 'status')).provider, 'entra');

  // Cross-company isolation: neither session, token, nor state crosses over.
  assert.equal((await me(bravo, alphaSession)).status, 401);
  assert.equal((await me(alpha, bravoSession)).status, 401);
  const alphaToken = alphaSession.split('=')[1];
  const bravoToken = bravoSession.split('=')[1];
  assert.equal((await fetch(bravo.origin + '/api/v1/me', { headers: { cookie: `surf_session_bravo=${alphaToken}` } })).status, 401);
  assert.equal((await fetch(alpha.origin + '/api/v1/me', { headers: { cookie: `surf_session_alpha=${bravoToken}` } })).status, 401);
  const alphaStart = await begin(alpha);
  const alphaState = new URL(alphaStart.authorizeUrl).searchParams.get('state');
  const alphaBinding = alphaStart.txPair.split('=')[1];
  const crossState = await fetch(
    bravo.origin + '/api/v1/auth/sso/callback?code=cross&state=' + encodeURIComponent(alphaState),
    { redirect: 'manual', headers: { cookie: `surf_oidc_tx_bravo=${alphaBinding}` } },
  );
  assert.equal(crossState.status, 401);
  assert.equal((await readJson(crossState, 'crossState')).code, 'OIDC_STATE_INVALID');

  // Key rotation after the old JWKS was cached: SURF refetches once and accepts.
  await api('POST', '/tenants/alpha/rotate-keys');
  const rotated = await autoLogin(alpha, 'alpha', alice.userName);
  assert.equal(rotated.response.status, 303, await rotated.response.clone().text());
  const rotatedSession = sessionPair(rotated.response, 'alpha');
  assert.ok(rotatedSession);
  assert.equal((await me(alpha, rotatedSession)).status, 200);

  // OIDC faults must all fail without issuing a SURF session.
  const faults = [
    ['oidcExpired', 401, 'OIDC_TOKEN_EXPIRED'],
    ['oidcWrongIssuer', 401, 'OIDC_ISSUER_MISMATCH'],
    ['oidcWrongAudience', 401, 'OIDC_AUDIENCE_MISMATCH'],
    ['oidcBadSignature', 401, 'OIDC_SIGNATURE_INVALID'],
    ['oidcAlgNone', 401, 'OIDC_ALG_INVALID'],
    ['oidcUnknownKid', 401, 'OIDC_KEY_UNKNOWN'],
    ['oidcWrongNonce', 401, 'OIDC_NONCE_MISMATCH'],
    ['oidcWrongAtHash', 401, 'OIDC_AT_HASH_MISMATCH'],
    ['oidcWrongState', 401, 'OIDC_STATE_INVALID'],
    ['oidcMissingEmail', 401, 'OIDC_EMAIL_UNVERIFIED'],
    ['oidcEmailUnverified', 401, 'OIDC_EMAIL_UNVERIFIED'],
    ['tokenError', 401, 'OIDC_TOKEN_ERROR', { tokenError: 'invalid_grant' }],
    ['authError', 401, 'OIDC_IDP_ERROR', { authError: 'access_denied' }],
  ];
  for (const [label, status, code, sims = {}] of faults) {
    const sessions = await alpha.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n');
    const result = await autoLogin(alpha, 'alpha', alice.userName, { [label]: true, ...sims, once: true });
    const body = await readJson(result.response, label);
    assert.equal(result.response.status, status, `${label}: ${JSON.stringify(body)}`);
    assert.equal(body.code, code, label);
    assert.equal(sessionPair(result.response, 'alpha'), '', label);
    assert.equal(await alpha.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), sessions, label);
  }
  {
    const sims = { clockSkewSec: 600, once: true };
    const sessions = await alpha.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n');
    const result = await autoLogin(alpha, 'alpha', alice.userName, sims);
    const body = await readJson(result.response, 'clockSkew');
    assert.equal(result.response.status, 401, JSON.stringify(body));
    assert.equal(body.code, 'OIDC_TOKEN_NOT_YET_VALID');
    assert.equal(sessionPair(result.response, 'alpha'), '');
    assert.equal(await alpha.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), sessions);
  }

  // HTTP 503 at the token endpoint (and an outage at authorize) issues no session.
  {
    await resetSims('alpha', { autoLogin: alice.userName });
    const started = await begin(alpha);
    const authorizeResponse = await fetch(started.authorizeUrl, { redirect: 'manual' });
    assert.equal(authorizeResponse.status, 302);
    const callbackUrl = authorizeResponse.headers.get('location');
    const sessions = await alpha.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n');
    await api('PATCH', '/tenants/alpha/simulations', { httpStatus: 503 });
    const callbackResponse = await fetch(callbackUrl, { redirect: 'manual', headers: { cookie: started.txPair } });
    const body = await readJson(callbackResponse, 'httpStatus token');
    assert.equal(callbackResponse.status, 503, JSON.stringify(body));
    assert.equal(body.code, 'OIDC_UPSTREAM_UNAVAILABLE');
    assert.equal(sessionPair(callbackResponse, 'alpha'), '');
    assert.equal(await alpha.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), sessions);
    await resetSims('alpha', { autoLogin: alice.userName, httpStatus: 503, once: true });
    const outageStart = await begin(alpha);
    const outage = await fetch(outageStart.authorizeUrl, { redirect: 'manual' });
    assert.equal(outage.status, 503);
    assert.equal(await alpha.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), sessions);
  }

  // requireMfa: autoLogin only produces amr=['pwd'] and must fail; the
  // interactive password + MFA flow produces amr=['pwd','mfa'] and succeeds.
  {
    const fail = await autoLogin(alphaMfa, 'alpha', alice.userName, { once: true });
    const failureBody = await readJson(fail.response, 'mfa fail');
    assert.equal(fail.response.status, 401, JSON.stringify(failureBody));
    assert.equal(failureBody.code, 'OIDC_MFA_REQUIRED');
    assert.equal(sessionPair(fail.response, 'alpha-mfa'), '');
    assert.equal(await alphaMfa.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), 0);

    const pass = await interactiveMfaLogin(alphaMfa, 'alpha', alice.userName);
    assert.equal(pass.response.status, 303, await pass.response.clone().text());
    const mfaSession = sessionPair(pass.response, 'alpha-mfa');
    assert.ok(mfaSession);
    assert.equal((await me(alphaMfa, mfaSession)).status, 200);
  }

  // SURF-side user deactivation revokes the session immediately; logout too.
  {
    const normal = await autoLogin(alpha, 'alpha', alice.userName);
    assert.equal(normal.response.status, 303);
    const session = sessionPair(normal.response, 'alpha');
    assert.ok(session);
    assert.equal((await me(alpha, session)).status, 200);
    await alpha.db.prepare("UPDATE users SET active=0 WHERE id='alice'").run();
    assert.equal((await me(alpha, session)).status, 401);
    await alpha.db.prepare("UPDATE users SET active=1 WHERE id='alice'").run();

    const again = await autoLogin(alpha, 'alpha', alice.userName);
    assert.equal(again.response.status, 303);
    const session2 = sessionPair(again.response, 'alpha');
    assert.equal((await me(alpha, session2)).status, 200);
    const logout = await fetch(alpha.origin + '/api/v1/auth/sso/logout', {
      method: 'POST', headers: { cookie: session2, origin: alpha.origin },
    });
    assert.equal(logout.status, 200);
    const logoutBody = await readJson(logout, 'logout');
    assert.equal(logoutBody.ok, true);
    assert.equal(logoutBody.endSessionUrl, `${base}/t/alpha/logout`);
    assert.match(cookieHeader(logout, 'surf_session_alpha'), /Max-Age=0/);
    assert.equal((await me(alpha, session2)).status, 401);
    await resetSims('alpha');
  }
});
