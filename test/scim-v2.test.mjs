import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, generateKeyPairSync, randomBytes, createSign } from 'node:crypto';
import { createServer } from 'node:http';
import { companyOptions } from '../local/company.mjs';
import { publishContractors } from '../local/contractor-demo.mjs';
import { site, ok } from './company-helpers.mjs';

const SCHEMA_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const SCHEMA_ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
const SCHEMA_GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const SCHEMA_PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const SCHEMA_ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const SCHEMA_LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';

function digestFor(companyId, token) {
  return createHash('sha256').update(companyId + ':' + token).digest('hex');
}

function token(prefix = 'tok') {
  return (prefix + randomBytes(24).toString('hex')).slice(0, 48);
}

function scimConfig(companyId, tokens, overrides = {}) {
  return {
    keys: tokens.map((entry) => {
      if (typeof entry === 'string') {
        return { digest: digestFor(companyId, entry), expiresAt: Date.now() + 600000 };
      }
      return { digest: digestFor(companyId, entry.token), expiresAt: entry.expiresAt };
    }),
    ...overrides,
  };
}

async function startScimSite(t, id, config = {}) {
  const { scim: scimOverrides = {}, ...rest } = config;
  const rawToken = token(id);
  const scim = scimConfig(id, [rawToken], { provider: 'okta', ...scimOverrides });
  const app = await site(t, id, { ...rest, scim });
  return { ...app, scimToken: rawToken };
}

function scimFetch(app, rawToken, method, path, body, headers = {}) {
  const requestHeaders = {
    accept: 'application/scim+json',
    ...(rawToken === undefined ? {} : { authorization: 'Bearer ' + rawToken }),
    ...headers,
  };
  const lower = Object.keys(requestHeaders).map((key) => key.toLowerCase());
  if (body !== undefined && !lower.includes('content-type')) {
    requestHeaders['content-type'] = 'application/scim+json';
  }
  return fetch(app.origin + '/api/v1/scim/v2' + path, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  });
}

async function scimBody(response, expectedStatus) {
  const text = await response.text();
  if (expectedStatus !== undefined) {
    assert.equal(response.status, expectedStatus, `${response.status} ${text.slice(0, 300)}`);
  }
  let value;
  try { value = JSON.parse(text); } catch {
    throw new Error(`Invalid JSON status=${response.status} body=${text.slice(0, 200)}`);
  }
  return value;
}

function assertScimError(response, body, status, scimType) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('content-type'), 'application/scim+json; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(body.schemas, [SCHEMA_ERROR]);
  assert.equal(body.status, String(status));
  assert.equal(typeof body.detail, 'string');
  if (scimType !== undefined) assert.equal(body.scimType, scimType);
}

async function createScimUser(app, rawToken, userName, extra = {}) {
  const response = await scimFetch(app, rawToken, 'POST', '/Users', {
    schemas: [SCHEMA_USER],
    userName,
    name: { givenName: 'Test', familyName: 'User' },
    emails: [{ value: userName.includes('@') ? userName : `${userName}@example.test`, primary: true }],
    active: true,
    ...extra,
  });
  return scimBody(response, 201);
}

async function attachExistingUser(app, userId, userName, extra = {}) {
  const user = await app.db.prepare('SELECT id,name,manager_id FROM users WHERE id=?').bind(userId).first();
  assert.ok(user);
  const id = extra.id ?? crypto.randomUUID();
  const now = new Date().toISOString();
  await app.db.prepare(`INSERT INTO surf_scim_users
    (id,user_id,user_name,external_id,given_name,family_name,formatted_name,employee_number,manager_ref,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, userId, userName, extra.externalId ?? null, extra.givenName ?? null, extra.familyName ?? null,
    extra.formattedName ?? user.name, extra.employeeNumber ?? null,
    extra.managerRef !== undefined ? extra.managerRef : (user.manager_id ?? null), now, now,
  ).run();
  return id;
}

// Minimal in-process OIDC provider stub mirroring the PR #9 test fixture.
const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
function publicJwk() {
  const jwk = keyPair.publicKey.export({ format: 'jwk' });
  return { kty: 'RSA', use: 'sig', alg: 'RS256', kid: 'kid-1', n: jwk.n, e: jwk.e };
}
function signJwt(claims) {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'kid-1' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const data = `${head}.${body}`;
  const signature = createSign('RSA-SHA256').update(data).sign(keyPair.privateKey);
  return `${data}.${signature.toString('base64url')}`;
}
async function startOidcStub(t, options = {}) {
  const stub = {
    clientId: options.clientId ?? 'client-scim',
    clientSecret: options.clientSecret ?? 'secret-scim',
    confidential: options.confidential ?? true,
    subject: options.subject ?? 'sub-test',
    claims: {},
    baseClaims: {},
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
        if (params.get('response_type') !== 'code' || params.get('code_challenge_method') !== 'S256' ||
            !params.get('code_challenge') || !params.get('redirect_uri') || !params.get('client_id')) {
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
        if (stub.confidential) {
          const expected = 'Basic ' + Buffer.from(`${stub.clientId}:${stub.clientSecret}`).toString('base64');
          if (request.headers.authorization !== expected) {
            sendJson(response, 401, { error: 'invalid_client' });
            return;
          }
        }
        const stored = stub.codes.get(form.get('code'));
        if (!stored || stored.used || form.get('grant_type') !== 'authorization_code' ||
            form.get('client_id') !== stored.clientId || form.get('redirect_uri') !== stored.redirectUri) {
          sendJson(response, 400, { error: 'invalid_grant' });
          return;
        }
        const verifier = form.get('code_verifier');
        const challenge = createHash('sha256').update(verifier ?? '').digest('base64url');
        if (!verifier || challenge !== stored.challenge) {
          sendJson(response, 400, { error: 'invalid_grant' });
          return;
        }
        stored.used = true;
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          iss: stub.issuer,
          sub: stub.subject,
          aud: stored.clientId,
          exp: now + 600,
          iat: now,
          nonce: stored.nonce,
          amr: ['pwd', 'mfa'],
          email: 'alice@example.test',
          email_verified: true,
          ...stub.baseClaims,
          ...stub.claims,
        };
        sendJson(response, 200, {
          id_token: signJwt(claims), token_type: 'Bearer', expires_in: 3600,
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
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  return stub;
}

function cookiePair(response, name) {
  const header = response.headers.getSetCookie?.().find((value) => value.startsWith(name + '='));
  return header ? header.split(';')[0] : '';
}

async function oidcLogin(app, stub, subject, claims = {}) {
  stub.subject = subject;
  stub.claims = claims;
  const started = await fetch(app.origin + '/api/v1/auth/sso/start', { redirect: 'manual' });
  assert.equal(started.status, 302, await started.text());
  const tx = cookiePair(started, `surf_oidc_tx_${app.id}`);
  assert.ok(tx);
  const authorize = await fetch(started.headers.get('location'), { redirect: 'manual' });
  assert.equal(authorize.status, 302, await authorize.text());
  const callback = await fetch(authorize.headers.get('location'), {
    redirect: 'manual', headers: { cookie: tx },
  });
  const session = cookiePair(callback, `surf_session_${app.id}`);
  return { response: callback, session };
}

// ---------------------------------------------------------------------------
// 1. Configuration, defaults, gating and mode isolation
// ---------------------------------------------------------------------------

test('companyOptions validates SCIM settings, defaults and linkOidc constraints', () => {
  const digest = digestFor('alpha', 'a'.repeat(32));
  const valid = companyOptions({
    id: 'alpha', mode: 'demo',
    scim: { keys: [{ digest, expiresAt: Date.now() + 60000 }] },
  });
  assert.deepEqual(valid.scim, {
    provider: 'scim',
    keys: [{ digest, expiresAt: valid.scim.keys[0].expiresAt }],
    perMinute: 120,
    linkOidc: false,
    allowReactivation: false,
  });
  const digest2 = digestFor('alpha', 'b'.repeat(32));
  const explicit = companyOptions({
    id: 'alpha', mode: 'locked',
    scim: {
      provider: 'entra',
      keys: [
        { digest, expiresAt: 1000 },
        { digest: digest2, expiresAt: 2000 },
      ],
      perMinute: 600,
      linkOidc: false,
      allowReactivation: true,
    },
  });
  assert.deepEqual(explicit.scim, {
    provider: 'entra',
    keys: [{ digest, expiresAt: 1000 }, { digest: digest2, expiresAt: 2000 }],
    perMinute: 600,
    linkOidc: false,
    allowReactivation: true,
  });
  for (const provider of ['okta', 'entra', 'scim']) {
    assert.equal(companyOptions({
      id: 'alpha', scim: { provider, keys: [{ digest, expiresAt: 1000 }] },
    }).scim.provider, provider);
  }
  const withOidc = companyOptions({
    id: 'alpha', mode: 'locked',
    oidc: { provider: 'okta', issuer: 'https://idp.example.test/oauth2', clientId: 'client' },
    scim: { keys: [{ digest, expiresAt: 1000 }] },
  });
  assert.equal(withOidc.scim.linkOidc, true);
  assert.equal(companyOptions({ id: 'alpha' }).scim, undefined);
  const entraOidc = { provider: 'entra', issuer: 'https://idp.example.test/entra', clientId: 'client' };
  assert.throws(() => companyOptions({
    id: 'alpha', mode: 'locked', oidc: entraOidc,
    scim: { keys: [{ digest, expiresAt: 1000 }] },
  }), /Invalid SURF SCIM settings/);
  assert.throws(() => companyOptions({
    id: 'alpha', mode: 'locked', oidc: entraOidc,
    scim: { keys: [{ digest, expiresAt: 1000 }], linkOidc: true },
  }), /Invalid SURF SCIM settings/);
  assert.equal(companyOptions({
    id: 'alpha', mode: 'locked',
    oidc: { ...entraOidc, tenantId: 'tenant-1' },
    scim: { keys: [{ digest, expiresAt: 1000 }] },
  }).scim.linkOidc, true);

  const bad = [
    { scim: { keys: [] } },
    { scim: { keys: [{ digest, expiresAt: 1000 }, { digest, expiresAt: 2000 }] } },
    { scim: { keys: [{ digest, expiresAt: 1000 }, { digest: digest2, expiresAt: 2000 }, { digest: digestFor('alpha', 'c'.repeat(16)), expiresAt: 3000 }] } },
    { scim: { keys: [{ digest: 'A'.repeat(64), expiresAt: 1000 }] } },
    { scim: { keys: [{ digest: digest.slice(1), expiresAt: 1000 }] } },
    { scim: { keys: [{ digest, expiresAt: 0 }] } },
    { scim: { keys: [{ digest, expiresAt: -1 }] } },
    { scim: { keys: [{ digest, expiresAt: 1.5 }] } },
    { scim: { keys: [{ digest, expiresAt: Number.MAX_SAFE_INTEGER + 1 }] } },
    { scim: { keys: [{ digest, expiresAt: 1000, extra: true }] } },
    { scim: { keys: [{ digest, expiresAt: 1000 }], perMinute: 0 } },
    { scim: { keys: [{ digest, expiresAt: 1000 }], perMinute: 601 } },
    { scim: { keys: [{ digest, expiresAt: 1000 }], perMinute: 1.5 } },
    { scim: { keys: [{ digest, expiresAt: 1000 }], provider: 'google' } },
    { scim: { keys: [{ digest, expiresAt: 1000 }], linkOidc: 'true' } },
    { scim: { keys: [{ digest, expiresAt: 1000 }], allowReactivation: 'yes' } },
    { scim: { keys: [{ digest, expiresAt: 1000 }], unknown: true } },
    { scim: { keys: [{ digest, expiresAt: 1000 }], linkOidc: true } },
    { scim: [] },
    { scim: null },
  ];
  for (const options of bad) {
    assert.throws(() => companyOptions({ id: 'alpha', mode: 'demo', ...options }), /Invalid SURF SCIM settings/);
  }
});

test('SCIM routes are 404 without company.scim and work in demo and locked modes', async t => {
  const plain = await site(t, 'plain');
  const before = await fetch(plain.origin + '/api/v1/scim/v2/ServiceProviderConfig', {
    headers: { authorization: 'Bearer ' + 'x'.repeat(32) },
  });
  assert.equal(before.status, 404);
  assert.equal((await fetch(plain.origin + '/api/v1/local/accounts')).status, 200);
  assert.equal((await fetch(plain.origin + '/api/v1/me')).status, 401);

  for (const mode of ['demo', 'locked']) {
    const app = await startScimSite(t, 'alpha', { mode });
    const response = await scimFetch(app, app.scimToken, 'GET', '/ServiceProviderConfig');
    assert.equal(response.status, 200);
    if (mode === 'locked') {
      assert.equal((await fetch(app.origin + '/api/v1/local/accounts')).status, 404);
      assert.equal((await fetch(app.origin + '/api/v1/local/login', {
        method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' },
        body: JSON.stringify({ persona: 'admin' }),
      })).status, 404);
    } else {
      assert.equal((await fetch(app.origin + '/api/v1/local/accounts')).status, 200);
    }
  }
});

// ---------------------------------------------------------------------------
// 2. Bearer authentication, key rotation, cookies, quotas and SCIM errors
// ---------------------------------------------------------------------------

test('SCIM bearer authentication is constant-time, rotates keys, rejects cookies, and rate limits failures', async t => {
  const tokenA = 'A'.repeat(16);
  const tokenB = 'B'.repeat(256);
  const expired = token('expired');
  const app = await site(t, 'alpha', {
    scim: {
      provider: 'okta',
      perMinute: 120,
      keys: [
        {
          digest: digestFor('alpha', tokenA),
          expiresAt: Date.now() + 600000,
        },
        {
          digest: digestFor('alpha', tokenB),
          expiresAt: Date.now() + 600000,
        },
      ],
    },
  });
  const ok = await scimFetch(app, tokenA, 'GET', '/ServiceProviderConfig');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'application/scim+json; charset=utf-8');
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal((await scimFetch(app, tokenB, 'GET', '/ResourceTypes')).status, 200);
  assert.equal((await scimFetch(app, tokenA.toLowerCase(), 'GET', '/ResourceTypes')).status, 401);
  assert.equal((await scimFetch(app, 'a'.repeat(15), 'GET', '/ResourceTypes')).status, 401);
  assert.equal((await scimFetch(app, 'a'.repeat(257), 'GET', '/ResourceTypes')).status, 401);
  assert.equal((await scimFetch(app, undefined, 'GET', '/ResourceTypes')).status, 401);
  const cookieMix = await scimFetch(app, tokenA, 'GET', '/ResourceTypes', undefined, { cookie: 'surf_session_alpha=x' });
  assertScimError(cookieMix, await scimBody(cookieMix), 401);
  assert.equal((await scimFetch(app, tokenA, 'GET', '/ResourceTypes', undefined, { authorization: 'Token ' + tokenA })).status, 401);

  const expiredApp = await site(t, 'bravo', {
    scim: {
      perMinute: 120,
      keys: [
        { digest: digestFor('bravo', expired), expiresAt: Date.now() - 1000 },
        { digest: digestFor('bravo', token('valid')), expiresAt: Date.now() + 600000 },
      ],
    },
  });
  assert.equal((await scimFetch(expiredApp, expired, 'GET', '/ServiceProviderConfig')).status, 401);
  const otherToken = token('other');
  const other = await site(t, 'charlie', {
    scim: { perMinute: 120, keys: [{ digest: digestFor('charlie', otherToken), expiresAt: Date.now() + 600000 }] },
  });
  assert.equal((await scimFetch(other, tokenA, 'GET', '/ServiceProviderConfig')).status, 401);
  assert.equal((await scimFetch(other, otherToken, 'GET', '/ServiceProviderConfig')).status, 200);
  assert.equal((await scimFetch(app, tokenB, 'GET', '/ServiceProviderConfig')).status, 200);

  const failureApp = await startScimSite(t, 'failed', { scim: { perMinute: 100 } });
  const failed = await Promise.all(Array.from({ length: 14 }, () => scimFetch(failureApp, 'x'.repeat(32), 'GET', '/ServiceProviderConfig')));
  assert.equal(failed.filter((response) => response.status === 401).length, 10);
  assert.equal(failed.filter((response) => response.status === 429).length, 4);
  for (const response of failed) {
    const body = await scimBody(response);
    assertScimError(response, body, response.status);
    if (response.status === 429) assert.equal(response.headers.get('retry-after'), '60');
  }
  assert.equal(await failureApp.db.prepare("SELECT count(*) AS n FROM access_events WHERE action='scim.auth' AND reason_code='SCIM_AUTH_INVALID'").first('n'), 10);
  assert.equal(await failureApp.db.prepare("SELECT count(*) AS n FROM access_events WHERE action='scim.auth' AND reason_code='SCIM_AUTH_LIMIT'").first('n'), 1);
  assert.equal((await scimFetch(failureApp, failureApp.scimToken, 'GET', '/ServiceProviderConfig')).status, 200);

  const quotaApp = await startScimSite(t, 'quota', { scim: { perMinute: 2 } });
  await quotaApp.db.prepare('INSERT INTO surf_scim_requests(id,occurred_at) VALUES (?,?)')
    .bind(crypto.randomUUID(), Date.now() - 120000).run();
  const first = await scimFetch(quotaApp, quotaApp.scimToken, 'GET', '/ServiceProviderConfig');
  const second = await scimFetch(quotaApp, quotaApp.scimToken, 'GET', '/ResourceTypes');
  const third = await scimFetch(quotaApp, quotaApp.scimToken, 'GET', '/Schemas');
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assertScimError(third, await scimBody(third), 429);
  assert.equal(third.headers.get('retry-after'), '60');
  assert.equal(await quotaApp.db.prepare('SELECT count(*) AS n FROM surf_scim_requests').first('n'), 2);
});

// ---------------------------------------------------------------------------
// 3. Discovery, Users CRUD, filters, pagination, content-type and errors
// ---------------------------------------------------------------------------

test('SCIM discovery endpoints expose RFC 7643 definitions', async t => {
  const app = await startScimSite(t, 'alpha');
  const spc = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/ServiceProviderConfig'), 200);
  assert.deepEqual(spc.schemas, ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig']);
  assert.deepEqual(spc.patch, { supported: true });
  assert.deepEqual(spc.bulk, { supported: false, maxOperations: 0, maxPayloadSize: 0 });
  assert.deepEqual(spc.filter, { supported: true, maxResults: 100 });
  assert.deepEqual(spc.changePassword, { supported: false });
  assert.deepEqual(spc.sort, { supported: false });
  assert.deepEqual(spc.etag, { supported: false });
  assert.equal(spc.authenticationSchemes[0].type, 'oauthbearertoken');
  assert.equal(spc.authenticationSchemes[0].primary, true);
  assert.equal(spc.meta.location, app.origin + '/api/v1/scim/v2/ServiceProviderConfig');
  assert.equal(spc.meta.resourceType, 'ServiceProviderConfig');

  const resourceTypes = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/ResourceTypes'), 200);
  assert.deepEqual(resourceTypes.schemas, [SCHEMA_LIST]);
  assert.equal(resourceTypes.totalResults, 2);
  assert.deepEqual(resourceTypes.Resources.map((entry) => entry.id).sort(), ['Group', 'User']);
  assert.ok(resourceTypes.Resources.find((entry) => entry.id === 'User').schemaExtensions
    .some((extension) => extension.schema === SCHEMA_ENTERPRISE));

  const schemas = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Schemas'), 200);
  assert.deepEqual(schemas.schemas, [SCHEMA_LIST]);
  assert.equal(schemas.totalResults, 3);
  assert.deepEqual(schemas.Resources.map((entry) => entry.id).sort(), [SCHEMA_ENTERPRISE, SCHEMA_GROUP, SCHEMA_USER].sort());
  assert.equal(schemas.Resources.find((entry) => entry.id === SCHEMA_USER).name, 'User');
  assert.equal(schemas.Resources.find((entry) => entry.id === SCHEMA_ENTERPRISE).name, 'EnterpriseUser');
  assert.equal(schemas.Resources.find((entry) => entry.id === SCHEMA_GROUP).name, 'Group');
  for (const path of ['/ResourceTypes/%ZZ', '/Schemas/%ZZ']) {
    const malformed = await scimFetch(app, app.scimToken, 'GET', path);
    assertScimError(malformed, await scimBody(malformed), 404);
  }
});

test('SCIM Users support create, GET, PUT, filters, pagination, content types and validation', async t => {
  const app = await startScimSite(t, 'alpha');
  const adminEmail = await app.db.prepare("SELECT email FROM users WHERE id='admin'").first('email');
  assert.ok(adminEmail);
  const created = await scimFetch(app, app.scimToken, 'POST', '/Users', {
    schemas: [SCHEMA_USER],
    userName: 'alice@example.test',
    externalId: 'ext-alice',
    displayName: 'Alice Display',
    name: { givenName: 'Alice', familyName: 'Anderson', formatted: 'Alice A.' },
    emails: [
      { value: 'other@example.test', type: 'home', primary: false },
      { value: 'alice.primary@example.test', type: 'work', primary: true },
    ],
    title: 'Engineer',
    active: true,
    [SCHEMA_ENTERPRISE]: { department: '開発', employeeNumber: 'E-001', manager: { value: 'agent' } },
    role: 'admin',
  });
  assert.equal(created.status, 201);
  const location = created.headers.get('location');
  assert.ok(location?.startsWith(app.origin + '/api/v1/scim/v2/Users/'));
  const user = await scimBody(created);
  assert.match(user.id, /^[0-9a-f-]{36}$/);
  assert.equal(location, `${app.origin}/api/v1/scim/v2/Users/${user.id}`);
  assert.equal(user.userName, 'alice@example.test');
  assert.equal(user.externalId, 'ext-alice');
  assert.equal(user.displayName, 'Alice Display');
  assert.equal(user.name.givenName, 'Alice');
  assert.equal(user.name.familyName, 'Anderson');
  assert.equal(user.name.formatted, 'Alice Display');
  assert.deepEqual(user.emails, [{ value: 'alice.primary@example.test', type: 'work', primary: true }]);
  assert.equal(user.title, 'Engineer');
  assert.equal(user.active, true);
  assert.deepEqual(user[SCHEMA_ENTERPRISE], {
    department: '開発', employeeNumber: 'E-001', manager: { value: 'agent' },
  });
  assert.equal(user.meta.resourceType, 'User');
  assert.equal(user.meta.location, `${app.origin}/api/v1/scim/v2/Users/${user.id}`);
  assert.ok(user.schemas.includes(SCHEMA_USER) && user.schemas.includes(SCHEMA_ENTERPRISE));

  const stored = await app.db.prepare(`SELECT u.id,u.role,u.issuer,u.subject,u.email,u.name,u.department,
    u.job_title,u.manager_id,s.user_id,s.external_id FROM users u JOIN surf_scim_users s ON s.user_id=u.id
    WHERE s.id=?`).bind(user.id).first();
  assert.equal(stored.role, 'requester');
  assert.equal(stored.issuer, 'urn:surf:scim:alpha');
  assert.equal(stored.subject, user.id);
  assert.equal(stored.email, 'alice.primary@example.test');
  assert.equal(stored.name, 'Alice Display');
  assert.equal(stored.department, '開発');
  assert.equal(stored.job_title, 'Engineer');
  assert.equal(stored.manager_id, 'agent');
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM departments WHERE title='開発'").first('n'), 1);
  assert.equal(await app.db.prepare('SELECT approver_id FROM catalog_managers WHERE user_id=?').bind(stored.id).first('approver_id'), 'agent');
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM access_events WHERE action='scim.user.create' AND actor_id IS NULL AND reason_code='OK'").first('n'), 1);

  const fallbackName = await createScimUser(app, app.scimToken, 'fallback-name', {
    name: { givenName: 'Fallback', familyName: 'Name' }, displayName: undefined,
  });
  assert.equal(fallbackName.displayName, 'Fallback Name');
  const fallbackUserName = await createScimUser(app, app.scimToken, 'plain-user', {
    name: undefined, displayName: undefined, emails: undefined,
  });
  assert.equal(fallbackUserName.displayName, 'plain-user');
  assert.equal(fallbackUserName.emails[0].value, 'plain-user');
  const inactiveString = await createScimUser(app, app.scimToken, 'inactive@example.test', { active: 'False' });
  assert.equal(inactiveString.active, false);

  for (const body of [
    { userName: 'alice@example.test', emails: [{ value: 'new@example.test' }] },
    { userName: 'alice@example.test'.toUpperCase(), emails: [{ value: 'new2@example.test' }] },
    { userName: 'ext-dup', externalId: 'ext-alice', emails: [{ value: 'new3@example.test' }] },
    { userName: 'email-dup', emails: [{ value: 'ALICE.PRIMARY@example.test' }] },
    { userName: 'admin-dup', emails: [{ value: adminEmail.toUpperCase() }] },
  ]) {
    const response = await scimFetch(app, app.scimToken, 'POST', '/Users', body);
    assertScimError(response, await scimBody(response), 409, 'uniqueness');
  }

  for (const body of [
    {},
    { userName: 'x'.repeat(161) },
    { userName: 'bad\u0000name' },
    { userName: 'valid-bad-external', externalId: 'x'.repeat(161) },
    { userName: 'valid-bad-title', title: 'x'.repeat(81) },
    { userName: 'valid-bad-dept', [SCHEMA_ENTERPRISE]: { department: 'x'.repeat(81) } },
    { userName: 'valid-bad-active', active: 'maybe' },
    { userName: 'valid-bad-name', name: { givenName: 'x'.repeat(81) } },
    { userName: 'valid-bad-emails', emails: 'not-an-array' },
  ]) {
    const response = await scimFetch(app, app.scimToken, 'POST', '/Users', body);
    assertScimError(response, await scimBody(response), 400, 'invalidValue');
  }

  const single = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Users/' + user.id), 200);
  assert.equal(single.id, user.id);
  const unknown = await scimFetch(app, app.scimToken, 'GET', '/Users/' + crypto.randomUUID());
  assertScimError(unknown, await scimBody(unknown), 404);

  const allBefore = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Users'), 200);
  const total = allBefore.totalResults;
  assert.ok(total >= 4);
  assert.ok(Array.isArray(allBefore.Resources));

  const page = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Users?startIndex=2&count=2'), 200);
  assert.equal(page.startIndex, 2);
  assert.equal(page.itemsPerPage, 2);
  assert.equal(page.Resources.length, 2);
  assert.equal(page.totalResults, total);
  const zero = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Users?startIndex=0&count=-5'), 200);
  assert.equal(zero.startIndex, 1);
  assert.equal(zero.itemsPerPage, 0);
  assert.deepEqual(zero.Resources, []);
  assert.equal(zero.totalResults, total);
  const capped = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Users?count=500'), 200);
  assert.ok(capped.itemsPerPage <= 100);
  assert.ok(capped.Resources.length <= 100);

  const filter = async (expression) => scimFetch(app, app.scimToken, 'GET',
    '/Users?filter=' + encodeURIComponent(expression));
  assert.equal((await scimBody(await filter('userName eq "ALICE@EXAMPLE.TEST"'), 200)).totalResults, 1);
  assert.equal((await scimBody(await filter('externalId eq "ext-alice"'), 200)).totalResults, 1);
  assert.equal((await scimBody(await filter('externalId eq "EXT-ALICE"'), 200)).totalResults, 0);
  assert.equal((await scimBody(await filter('emails.value eq "ALICE.PRIMARY@example.test"'), 200)).totalResults, 1);
  assert.equal((await scimBody(await filter('emails[type eq "work"].value eq "ALICE.PRIMARY@example.test"'), 200)).totalResults, 1);
  assert.equal((await scimBody(await filter('active eq true'), 200)).totalResults, total - 1);
  assert.equal((await scimBody(await filter('active eq false'), 200)).totalResults, 1);
  assert.equal((await scimBody(await filter('userName eq "none@example.test"'), 200)).Resources.length, 0);
  const quoteUser = await createScimUser(app, app.scimToken, 'quote"user', { emails: [{ value: 'quote@example.test' }] });
  assert.equal(quoteUser.userName, 'quote"user');
  assert.equal((await scimBody(await filter('userName eq "quote\\"user"'), 200)).totalResults, 1);
  for (const bad of ['userName sw "a"', 'role eq "admin"', 'active eq "true"',
    'emails[type eq "home"].value eq "x"', 'userName eq "unclosed', 'userName eq "a\\qb"']) {
    const response = await filter(bad);
    assertScimError(response, await scimBody(response), 400, 'invalidFilter');
  }

  const untyped = await fetch(app.origin + '/api/v1/scim/v2/Users', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + app.scimToken, 'content-type': 'text/plain' },
    body: JSON.stringify({ userName: 'untyped' }),
  });
  assertScimError(untyped, await scimBody(untyped), 415);
  const jsonType = await scimFetch(app, app.scimToken, 'POST', '/Users', {
    userName: 'json-type@example.test', emails: [{ value: 'json-type@example.test' }],
  }, { 'content-type': 'application/json; charset=utf-8' });
  assert.equal(jsonType.status, 201);
  const malformed = await scimFetch(app, app.scimToken, 'POST', '/Users', '{', { 'content-type': 'application/json' });
  assertScimError(malformed, await scimBody(malformed), 400, 'invalidSyntax');
  const arrayBody = await scimFetch(app, app.scimToken, 'POST', '/Users', '[]', { 'content-type': 'application/json' });
  assertScimError(arrayBody, await scimBody(arrayBody), 400, 'invalidSyntax');
  const tooLarge = await scimFetch(app, app.scimToken, 'POST', '/Users',
    JSON.stringify({ userName: 'a'.repeat(70 * 1024) }), { 'content-type': 'application/json' });
  assertScimError(tooLarge, await scimBody(tooLarge), 413);

  const replacement = await scimFetch(app, app.scimToken, 'PUT', '/Users/' + user.id, {
    schemas: [SCHEMA_USER],
    userName: 'alice@example.test',
    displayName: 'Alice Replaced',
    name: { givenName: 'Alice', familyName: 'Replaced' },
    emails: [{ value: 'alice.replaced@example.test', type: 'work', primary: true }],
    title: 'Senior Engineer',
    active: true,
    [SCHEMA_ENTERPRISE]: { department: '新部署', employeeNumber: 'E-002', manager: 'platform-agent' },
  });
  const replaced = await scimBody(replacement, 200);
  assert.equal(replaced.displayName, 'Alice Replaced');
  assert.equal(replaced.title, 'Senior Engineer');
  assert.equal(replaced.externalId, undefined);
  assert.equal(replaced.emails[0].value, 'alice.replaced@example.test');
  assert.equal(replaced[SCHEMA_ENTERPRISE].department, '新部署');
  assert.equal(replaced[SCHEMA_ENTERPRISE].employeeNumber, 'E-002');
  assert.equal(replaced[SCHEMA_ENTERPRISE].manager.value, 'platform-agent');
  const afterPut = await app.db.prepare(`SELECT u.name,u.email,u.department,u.manager_id,u.version,
    s.external_id,s.formatted_name FROM users u JOIN surf_scim_users s ON s.user_id=u.id WHERE s.id=?`)
    .bind(user.id).first();
  assert.equal(afterPut.name, 'Alice Replaced');
  assert.equal(afterPut.email, 'alice.replaced@example.test');
  assert.equal(afterPut.department, '新部署');
  assert.equal(afterPut.manager_id, 'platform-agent');
  assert.equal(afterPut.external_id, null);
  assert.equal(await app.db.prepare('SELECT approver_id FROM catalog_managers WHERE user_id=?')
    .bind(stored.id).first('approver_id'), 'platform-agent');
  assert.ok(afterPut.version > 1);
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM departments WHERE title='新部署'").first('n'), 1);

  const putDuplicate = await scimFetch(app, app.scimToken, 'PUT', '/Users/' + user.id, {
    userName: fallbackName.userName, emails: [{ value: 'unique-put@example.test' }],
  });
  assertScimError(putDuplicate, await scimBody(putDuplicate), 409, 'uniqueness');
  const putUnknown = await scimFetch(app, app.scimToken, 'PUT', '/Users/' + crypto.randomUUID(), { userName: 'x' });
  assertScimError(putUnknown, await scimBody(putUnknown), 404);
});

test('SCIM Users PATCH supports Okta and Entra dialects and protects immutable attributes', async t => {
  const app = await startScimSite(t, 'alpha');
  const base = await createScimUser(app, app.scimToken, 'patch-all@example.test', {
    externalId: 'ext-patch',
    title: 'Initial',
    [SCHEMA_ENTERPRISE]: { department: 'Initial', employeeNumber: 'N-1', manager: 'agent' },
  });
  const patch = async (id, operations, schemas = [SCHEMA_PATCH]) => {
    const response = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + id, { schemas, Operations: operations });
    return { response, body: await scimBody(response) };
  };
  let result = await patch(base.id, [
    { op: 'replace', value: { displayName: 'Okta Name', [SCHEMA_ENTERPRISE]: { department: 'Okta Dept' } } },
  ]);
  assert.equal(result.response.status, 200);
  assert.equal(result.body.displayName, 'Okta Name');
  assert.equal(result.body[SCHEMA_ENTERPRISE].department, 'Okta Dept');
  assert.equal(result.body[SCHEMA_ENTERPRISE].manager.value, 'agent');

  result = await patch(base.id, [
    { op: 'Replace', path: 'name.givenName', value: 'Entra' },
    { op: 'Replace', path: 'name.familyName', value: 'Person' },
    { op: 'Replace', path: 'name.formatted', value: 'Entra Person' },
    { op: 'Replace', path: 'active', value: 'True' },
    { op: 'Replace', path: 'emails[type eq "work"].value', value: 'entra.patch@example.test' },
    { op: 'Replace', path: 'emails[primary eq true].value', value: 'primary.patch@example.test' },
    { op: 'Replace', path: `${SCHEMA_ENTERPRISE}:department`, value: 'Entra Dept' },
    { op: 'Replace', path: `${SCHEMA_ENTERPRISE}.employeeNumber`, value: 'N-2' },
    { op: 'Replace', path: `${SCHEMA_ENTERPRISE}:manager`, value: { value: 'platform-agent' } },
    { op: 'Replace', path: `${SCHEMA_ENTERPRISE}:manager.value`, value: 'agent' },
    { op: 'Add', path: 'title', value: 'Updated Title' },
  ]);
  assert.equal(result.response.status, 200);
  assert.equal(result.body.name.givenName, 'Entra');
  assert.equal(result.body.name.familyName, 'Person');
  assert.equal(result.body.name.formatted, 'Entra Person');
  assert.equal(result.body.displayName, 'Entra Person');
  assert.equal(result.body.emails[0].value, 'primary.patch@example.test');
  assert.equal(result.body.title, 'Updated Title');
  assert.equal(result.body[SCHEMA_ENTERPRISE].department, 'Entra Dept');
  assert.equal(result.body[SCHEMA_ENTERPRISE].employeeNumber, 'N-2');
  assert.equal(result.body[SCHEMA_ENTERPRISE].manager.value, 'agent');

  result = await patch(base.id, [
    { op: 'remove', path: 'title' },
    { op: 'remove', path: `${SCHEMA_ENTERPRISE}:department` },
    { op: 'remove', path: `${SCHEMA_ENTERPRISE}.employeeNumber` },
    { op: 'remove', path: `${SCHEMA_ENTERPRISE}:manager.value` },
    { op: 'remove', path: 'externalId' },
    { op: 'replace', path: 'active', value: 'False' },
  ]);
  assert.equal(result.response.status, 200);
  assert.equal(result.body.title, undefined);
  assert.equal(result.body.externalId, undefined);
  assert.equal(result.body.active, false);
  assert.equal(result.body[SCHEMA_ENTERPRISE], undefined);
  const stored = await app.db.prepare(`SELECT u.job_title,u.department,u.manager_id,s.external_id,s.manager_ref
    FROM users u JOIN surf_scim_users s ON s.user_id=u.id WHERE s.id=?`).bind(base.id).first();
  assert.equal(stored.job_title, null);
  assert.equal(stored.department, null);
  assert.equal(stored.manager_id, null);
  assert.equal(stored.external_id, null);
  assert.equal(stored.manager_ref, null);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM catalog_managers WHERE user_id=?')
    .bind(await app.db.prepare('SELECT user_id FROM surf_scim_users WHERE id=?').bind(base.id).first('user_id')).first('n'), 0);
  assert.ok((await app.db.prepare("SELECT count(*) AS n FROM access_events WHERE action='scim.user.deactivate'").first('n')) >= 1);

  const rolePath = await patch(base.id, [{ op: 'replace', path: 'role', value: 'admin' }]);
  assertScimError(rolePath.response, rolePath.body, 400, 'mutability');
  const roleObject = await patch(base.id, [{ op: 'replace', value: { role: 'admin' } }]);
  assertScimError(roleObject.response, roleObject.body, 400, 'mutability');
  const idPath = await patch(base.id, [{ op: 'replace', path: 'id', value: crypto.randomUUID() }]);
  assertScimError(idPath.response, idPath.body, 400, 'mutability');
  const unknownPath = await patch(base.id, [{ op: 'replace', path: 'nickName', value: 'x' }]);
  assertScimError(unknownPath.response, unknownPath.body, 400, 'mutability');
  const storedRole = await app.db.prepare(`SELECT u.role,s.id FROM users u JOIN surf_scim_users s ON s.user_id=u.id
    WHERE s.id=?`).bind(base.id).first();
  assert.equal(storedRole.role, 'requester');

  const missingSchema = await patch(base.id, [{ op: 'replace', path: 'title', value: 'x' }], null);
  assert.equal(missingSchema.response.status, 400);
  const noOperations = await patch(base.id, []);
  assert.equal(noOperations.response.status, 400);
  const badOp = await patch(base.id, [{ op: 'move', path: 'title', value: 'x' }]);
  assert.equal(badOp.response.status, 400);
});

// ---------------------------------------------------------------------------
// 4. Groups, dialects and privilege isolation
// ---------------------------------------------------------------------------

test('SCIM Groups CRUD supports Okta and Entra member dialects without touching SURF groups or roles', async t => {
  const app = await startScimSite(t, 'alpha');
  const users = [];
  for (let index = 0; index < 4; index++) {
    users.push(await createScimUser(app, app.scimToken, `group-user-${index}@example.test`));
  }
  const supportGroupsBefore = await app.db.prepare('SELECT id,name,active,version FROM support_groups ORDER BY id').all();
  const membershipsBefore = await app.db.prepare('SELECT user_id,group_id FROM memberships ORDER BY user_id,group_id').all();
  const rolesBefore = await app.db.prepare('SELECT id,role FROM users ORDER BY id').all();

  const create = await scimFetch(app, app.scimToken, 'POST', '/Groups', {
    schemas: [SCHEMA_GROUP],
    displayName: 'Admins',
    externalId: 'grp-1',
    members: [{ value: users[0].id }, { value: users[1].id }],
  });
  const group = await scimBody(create, 201);
  assert.ok(create.headers.get('location')?.endsWith('/api/v1/scim/v2/Groups/' + group.id));
  assert.equal(group.displayName, 'Admins');
  assert.equal(group.externalId, 'grp-1');
  assert.deepEqual(group.members.map((member) => member.value).sort(), [users[0].id, users[1].id].sort());
  assert.equal(group.members.find((member) => member.value === users[0].id).display, users[0].userName);
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM access_events WHERE action='scim.group.create'").first('n'), 1);

  const duplicate = await scimFetch(app, app.scimToken, 'POST', '/Groups', { displayName: 'admins' });
  assertScimError(duplicate, await scimBody(duplicate), 409, 'uniqueness');
  for (const body of [
    {},
    { displayName: 'x'.repeat(121) },
    { displayName: 'BadMember', members: [{ value: crypto.randomUUID() }] },
    { displayName: 'BadMember2', members: [{ value: 'not a member' }] },
  ]) {
    const response = await scimFetch(app, app.scimToken, 'POST', '/Groups', body);
    assertScimError(response, await scimBody(response), 400, 'invalidValue');
  }

  const read = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups/' + group.id), 200);
  assert.equal(read.id, group.id);
  const unknown = await scimFetch(app, app.scimToken, 'GET', '/Groups/' + crypto.randomUUID());
  assertScimError(unknown, await scimBody(unknown), 404);

  const createSecond = await scimBody(await scimFetch(app, app.scimToken, 'POST', '/Groups', {
    displayName: 'Second Group', externalId: 'grp-2', members: [{ value: users[2].id }],
  }), 201);
  const list = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups'), 200);
  assert.equal(list.totalResults, 2);
  const filtered = await scimBody(await scimFetch(app, app.scimToken,
    'GET', '/Groups?filter=' + encodeURIComponent('displayName eq "SECOND GROUP"')), 200);
  assert.equal(filtered.totalResults, 1);
  assert.equal(filtered.Resources[0].id, createSecond.id);
  const external = await scimBody(await scimFetch(app, app.scimToken,
    'GET', '/Groups?filter=' + encodeURIComponent('externalId eq "grp-1"')), 200);
  assert.equal(external.totalResults, 1);
  const badFilter = await scimFetch(app, app.scimToken,
    'GET', '/Groups?filter=' + encodeURIComponent('role eq "admin"'));
  assertScimError(badFilter, await scimBody(badFilter), 400, 'invalidFilter');
  const page = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups?startIndex=2&count=1'), 200);
  assert.equal(page.startIndex, 2);
  assert.equal(page.itemsPerPage, 1);
  assert.equal(page.Resources.length, 1);
  assert.equal(page.totalResults, 2);

  const put = await scimFetch(app, app.scimToken, 'PUT', '/Groups/' + group.id, {
    schemas: [SCHEMA_GROUP],
    displayName: 'Renamed Group',
    externalId: 'grp-1b',
    members: [{ value: users[2].id }, { value: users[3].id }],
  });
  const replaced = await scimBody(put, 200);
  assert.equal(replaced.displayName, 'Renamed Group');
  assert.equal(replaced.externalId, 'grp-1b');
  assert.deepEqual(replaced.members.map((member) => member.value).sort(), [users[2].id, users[3].id].sort());
  const putDup = await scimFetch(app, app.scimToken, 'PUT', '/Groups/' + group.id, {
    displayName: 'second group', members: [],
  });
  assertScimError(putDup, await scimBody(putDup), 409, 'uniqueness');
  const putBadMember = await scimFetch(app, app.scimToken, 'PUT', '/Groups/' + group.id, {
    displayName: 'Renamed Group', members: [{ value: 'missing' }],
  });
  assertScimError(putBadMember, await scimBody(putBadMember), 400, 'invalidValue');
  const putUnknown = await scimFetch(app, app.scimToken, 'PUT', '/Groups/' + crypto.randomUUID(), { displayName: 'x' });
  assertScimError(putUnknown, await scimBody(putUnknown), 404);

  const patchGroup = async (operations) => {
    const response = await scimFetch(app, app.scimToken, 'PATCH', '/Groups/' + group.id, {
      schemas: [SCHEMA_PATCH], Operations: operations,
    });
    return { response, body: await scimBody(response) };
  };
  let patched = await patchGroup([
    { op: 'Replace', path: 'displayName', value: 'Patched Name' },
    { op: 'Replace', path: 'externalId', value: 'grp-patch' },
    { op: 'Add', path: 'members', value: [{ value: users[0].id }] },
    { op: 'Add', path: 'members', value: { value: users[1].id } },
  ]);
  assert.equal(patched.response.status, 200);
  assert.equal(patched.body.displayName, 'Patched Name');
  assert.equal(patched.body.externalId, 'grp-patch');
  assert.deepEqual(patched.body.members.map((member) => member.value).sort(),
    [users[0].id, users[1].id, users[2].id, users[3].id].sort());
  patched = await patchGroup([
    { op: 'Remove', path: 'members', value: [{ value: users[0].id }] },
    { op: 'remove', path: `members[value eq "${users[1].id}"]` },
  ]);
  assert.equal(patched.response.status, 200);
  assert.deepEqual(patched.body.members.map((member) => member.value).sort(), [users[2].id, users[3].id].sort());
  patched = await patchGroup([
    { op: 'Replace', path: 'members', value: [{ value: users[0].id }] },
  ]);
  assert.deepEqual(patched.body.members.map((member) => member.value), [users[0].id]);
  patched = await patchGroup([{ op: 'remove', path: 'members' }]);
  assert.deepEqual(patched.body.members, []);
  patched = await patchGroup([{ op: 'remove', path: 'externalId' }]);
  assert.equal(patched.body.externalId, undefined);
  const badGroupRole = await patchGroup([{ op: 'replace', path: 'role', value: 'admin' }]);
  assertScimError(badGroupRole.response, badGroupRole.body, 400, 'mutability');

  const usersAfterGroups = await app.db.prepare('SELECT id,role FROM users ORDER BY id').all();
  assert.deepEqual(usersAfterGroups.results, rolesBefore.results);
  assert.deepEqual((await app.db.prepare('SELECT id,name,active,version FROM support_groups ORDER BY id').all()).results, supportGroupsBefore.results);
  assert.deepEqual((await app.db.prepare('SELECT user_id,group_id FROM memberships ORDER BY user_id,group_id').all()).results, membershipsBefore.results);
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM support_groups WHERE name='Admins'").first('n'), 0);

  const memberBeforeDelete = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups/' + group.id), 200);
  assert.deepEqual(memberBeforeDelete.members, []);
  await scimFetch(app, app.scimToken, 'PATCH', '/Groups/' + group.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'add', path: 'members', value: [{ value: users[0].id }] }],
  });
  const removed = await scimFetch(app, app.scimToken, 'DELETE', '/Groups/' + group.id);
  assert.equal(removed.status, 204);
  assert.equal(await removed.text(), '');
  assert.equal(removed.headers.get('content-type'), null);
  assert.equal((await scimFetch(app, app.scimToken, 'GET', '/Groups/' + group.id)).status, 404);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM surf_scim_group_members WHERE group_id=?')
    .bind(group.id).first('n'), 0);
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM access_events WHERE action='scim.group.delete'").first('n'), 1);
  const deleteUnknown = await scimFetch(app, app.scimToken, 'DELETE', '/Groups/' + crypto.randomUUID());
  assertScimError(deleteUnknown, await scimBody(deleteUnknown), 404);
});

// ---------------------------------------------------------------------------
// 5. OIDC + SCIM sessions and immediate revocation
// ---------------------------------------------------------------------------

test('SCIM OIDC link with Okta sub and Entra oid_tid revokes sessions immediately', async t => {
  const oktaStub = await startOidcStub(t, { subject: 'sub-alice' });
  const oktaScimToken = token('okta');
  const okta = await site(t, 'alpha', {
    mode: 'locked',
    oidc: {
      provider: 'okta', issuer: oktaStub.issuer, clientId: oktaStub.clientId,
      clientSecret: oktaStub.clientSecret, requireMfa: true, requireVerifiedEmail: true,
    },
    scim: {
      provider: 'okta',
      keys: [{ digest: digestFor('alpha', oktaScimToken), expiresAt: Date.now() + 600000 }],
      linkOidc: true,
    },
  });
  const alice = await createScimUser(okta, oktaScimToken, 'alice@example.test', { externalId: 'sub-alice' });
  const aliceDb = await okta.db.prepare(`SELECT u.id,u.issuer,u.subject FROM users u
    JOIN surf_scim_users s ON s.user_id=u.id WHERE s.id=?`).bind(alice.id).first();
  assert.equal(aliceDb.issuer, oktaStub.issuer);
  assert.equal(aliceDb.subject, 'sub-alice');

  let login = await oidcLogin(okta, oktaStub, 'sub-alice');
  assert.equal(login.response.status, 303, await login.response.clone().text());
  assert.ok(login.session);
  let me = await fetch(okta.origin + '/api/v1/me', { headers: { cookie: login.session } });
  assert.equal(me.status, 200);
  const meBody = await me.json();
  assert.equal(meBody.user.id, aliceDb.id);
  assert.equal(meBody.user.auth_method, 'oidc');
  assert.equal(await okta.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), 1);
  assert.equal(await okta.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 1);

  const deactivate = await scimFetch(okta, oktaScimToken, 'PATCH', '/Users/' + alice.id, {
    schemas: [SCHEMA_PATCH],
    Operations: [{ op: 'Replace', path: 'active', value: 'False' }],
  });
  assert.equal(deactivate.status, 200);
  assert.equal((await fetch(okta.origin + '/api/v1/me', { headers: { cookie: login.session } })).status, 401);
  assert.equal(await okta.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), 0);
  assert.equal(await okta.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 0);
  login = await oidcLogin(okta, oktaStub, 'sub-alice');
  assert.equal(login.response.status, 401);
  assert.equal((await login.response.json()).code, 'OIDC_SUBJECT_INACTIVE');
  assert.equal(login.session, '');
  assert.equal(await okta.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), 0);

  const carol = await createScimUser(okta, oktaScimToken, 'carol@example.test', { externalId: 'sub-carol' });
  login = await oidcLogin(okta, oktaStub, 'sub-carol');
  assert.equal(login.response.status, 303, await login.response.clone().text());
  assert.equal((await fetch(okta.origin + '/api/v1/me', { headers: { cookie: login.session } })).status, 200);
  const deleted = await scimFetch(okta, oktaScimToken, 'DELETE', '/Users/' + carol.id);
  assert.equal(deleted.status, 204);
  assert.equal(await deleted.text(), '');
  assert.equal((await fetch(okta.origin + '/api/v1/me', { headers: { cookie: login.session } })).status, 401);
  assert.equal(await okta.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), 0);
  assert.equal(await okta.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 0);
  login = await oidcLogin(okta, oktaStub, 'sub-carol');
  assert.equal(login.response.status, 401);
  assert.equal((await login.response.json()).code, 'OIDC_SUBJECT_INACTIVE');
  assert.equal(login.session, '');

  const dana = await createScimUser(okta, oktaScimToken, 'dana@example.test', { externalId: 'sub-dana' });
  let danaLogin = await oidcLogin(okta, oktaStub, 'sub-dana');
  assert.equal(danaLogin.response.status, 303, await danaLogin.response.clone().text());
  assert.equal((await fetch(okta.origin + '/api/v1/me', { headers: { cookie: danaLogin.session } })).status, 200);
  assert.equal(await okta.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 1);
  const renamed = await scimFetch(okta, oktaScimToken, 'PATCH', '/Users/' + dana.id, {
    schemas: [SCHEMA_PATCH],
    Operations: [{ op: 'Replace', path: 'externalId', value: 'sub-dana-new' }],
  });
  assert.equal((await scimBody(renamed, 200)).externalId, 'sub-dana-new');
  assert.equal((await fetch(okta.origin + '/api/v1/me', { headers: { cookie: danaLogin.session } })).status, 401);
  assert.equal(await okta.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), 0);
  assert.equal(await okta.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 0);
  const oldIdentity = await oidcLogin(okta, oktaStub, 'sub-dana');
  assert.equal(oldIdentity.response.status, 403);
  assert.equal((await oldIdentity.response.json()).code, 'OIDC_SUBJECT_UNMAPPED');
  danaLogin = await oidcLogin(okta, oktaStub, 'sub-dana-new');
  assert.equal(danaLogin.response.status, 303, await danaLogin.response.clone().text());
  assert.equal((await fetch(okta.origin + '/api/v1/me', { headers: { cookie: danaLogin.session } })).status, 200);
  assert.equal((await scimFetch(okta, oktaScimToken, 'DELETE', '/Users/' + dana.id)).status, 204);
  assert.equal(await okta.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), 0);
  assert.equal(await okta.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 0);

  // Entra oid_tid mapping: externalId is the object id while tid is the tenant.
  const entraStub = await startOidcStub(t, { confidential: false, subject: 'pairwise' });
  entraStub.baseClaims = { oid: 'oid-bob', tid: 'tenant-guid-1' };
  const bravoToken = token('bravo');
  const bravo = await site(t, 'bravo', {
    mode: 'locked',
    oidc: {
      provider: 'entra', issuer: entraStub.issuer, clientId: entraStub.clientId,
      tenantId: 'tenant-guid-1', requireMfa: false, requireVerifiedEmail: false,
    },
    scim: {
      provider: 'entra',
      keys: [{ digest: digestFor('bravo', bravoToken), expiresAt: Date.now() + 600000 }],
      linkOidc: true,
    },
  });
  const bob = await createScimUser(bravo, bravoToken, 'bob@example.test', { externalId: 'oid-bob' });
  const bobDb = await bravo.db.prepare(`SELECT u.id,u.issuer,u.subject FROM users u
    JOIN surf_scim_users s ON s.user_id=u.id WHERE s.id=?`).bind(bob.id).first();
  assert.equal(bobDb.issuer, entraStub.issuer);
  assert.equal(bobDb.subject, 'tenant-guid-1:oid-bob');

  login = await oidcLogin(bravo, entraStub, 'pairwise');
  assert.equal(login.response.status, 303, await login.response.clone().text());
  assert.ok(login.session);
  assert.equal((await fetch(bravo.origin + '/api/v1/me', { headers: { cookie: login.session } })).status, 200);
  assert.equal(await bravo.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 1);

  const deactivateEntra = await scimFetch(bravo, bravoToken, 'PATCH', '/Users/' + bob.id, {
    schemas: [SCHEMA_PATCH],
    Operations: [{ op: 'Replace', path: 'active', value: 'False' }],
  });
  assert.equal(deactivateEntra.status, 200);
  assert.equal((await fetch(bravo.origin + '/api/v1/me', { headers: { cookie: login.session } })).status, 401);
  assert.equal(await bravo.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), 0);
  assert.equal(await bravo.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 0);
  login = await oidcLogin(bravo, entraStub, 'pairwise');
  assert.equal(login.response.status, 401);
  assert.equal((await login.response.json()).code, 'OIDC_SUBJECT_INACTIVE');
  assert.equal(login.session, '');

  // The true OIDC subject (tenant:oid) is also protected from duplicate provisioning.
  await bravo.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES ('collision-user',?,'tenant-guid-1:oid-collide','Collision','requester','IT',1,'collision@example.test')`)
    .bind(entraStub.issuer).run();
  const collision = await scimFetch(bravo, bravoToken, 'POST', '/Users', {
    userName: 'collision@example.test', externalId: 'oid-collide',
    emails: [{ value: 'collision-scim@example.test' }],
  });
  assertScimError(collision, await scimBody(collision), 409, 'uniqueness');

  // linkOidc=false (and missing externalId) uses the private SCIM issuer namespace.
  const unlinkedToken = token('unlinked');
  const unlinked = await site(t, 'charlie', {
    mode: 'locked',
    oidc: {
      provider: 'okta', issuer: entraStub.issuer, clientId: entraStub.clientId,
      requireMfa: false, requireVerifiedEmail: false,
    },
    scim: {
      provider: 'scim',
      keys: [{ digest: digestFor('charlie', unlinkedToken), expiresAt: Date.now() + 600000 }],
      linkOidc: false,
    },
  });
  const unlinkedUser = await createScimUser(unlinked, unlinkedToken, 'unlinked@example.test', { externalId: 'sub-alice' });
  const unlinkedDb = await unlinked.db.prepare('SELECT issuer,subject FROM users WHERE id=(SELECT user_id FROM surf_scim_users WHERE id=?)')
    .bind(unlinkedUser.id).first();
  assert.equal(unlinkedDb.issuer, 'urn:surf:scim:charlie');
  assert.equal(unlinkedDb.subject, unlinkedUser.id);
  const noExternal = await createScimUser(unlinked, unlinkedToken, 'no-external@example.test');
  const noExternalDb = await unlinked.db.prepare('SELECT issuer,subject FROM users WHERE id=(SELECT user_id FROM surf_scim_users WHERE id=?)')
    .bind(noExternal.id).first();
  assert.equal(noExternalDb.issuer, 'urn:surf:scim:charlie');
  assert.equal(noExternalDb.subject, noExternal.id);
  const unmappedLogin = await oidcLogin(unlinked, entraStub, 'sub-alice');
  assert.equal(unmappedLogin.response.status, 403);
  assert.equal((await unmappedLogin.response.json()).code, 'OIDC_SUBJECT_UNMAPPED');
});

// ---------------------------------------------------------------------------
// 6. Department / manager changes and approval routing integration
// ---------------------------------------------------------------------------

const contractorStart = {
  itemId: 'contract-start',
  revision: 1,
  answers: {
    subject: 'Private contractor', dept: 'Sample', supervisor: 'Synthetic',
    start: '2028-01-01', end: '2028-06-30', pesv: true,
  },
};

test('SCIM department and manager updates create directories and re-route pending approvals', async t => {
  const app = await startScimSite(t, 'alpha');
  const admin = await app.login('admin');
  const requester = await app.login('requester');
  const desk = await app.login('agent');
  await publishContractors((path, data) => app.call(path, admin, data).then(ok));
  const requesterScimId = await attachExistingUser(app, 'requester', 'requester@example.test');
  await app.db.prepare("UPDATE users SET issuer='urn:surf:scim:alpha', subject=? WHERE id='requester'")
    .bind(requesterScimId).run();
  assert.equal((await ok(await app.call('requests', requester, contractorStart))).targetId !== undefined, true);
  const first = await app.db.prepare(`SELECT id,version,state,workflow_state,step_index,manager_id,route_json
    FROM catalog_requests ORDER BY created_at DESC LIMIT 1`).first();
  assert.equal(first.workflow_state, 'step-0');
  assert.equal(first.step_index, 0);
  assert.equal(first.manager_id, 'manager');
  assert.ok(first.route_json);
  assert.equal((await ok(await app.call('requests', requester, contractorStart))).targetId !== undefined, true);
  const second = await app.db.prepare(`SELECT id FROM catalog_requests ORDER BY created_at DESC LIMIT 1`).first();
  assert.notEqual(second.id, first.id);

  let patch = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + requesterScimId, {
    schemas: [SCHEMA_PATCH],
    Operations: [{ op: 'Replace', path: `${SCHEMA_ENTERPRISE}:department`, value: '新事業部' }],
  });
  assert.equal(patch.status, 200, await patch.clone().text());
  const requesterRow = await app.db.prepare("SELECT department FROM users WHERE id='requester'").first();
  assert.equal(requesterRow.department, '新事業部');
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM departments WHERE title='新事業部'").first('n'), 1);
  for (const requestId of [first.id, second.id]) {
    const row = await app.db.prepare('SELECT workflow_state,step_index,state,version FROM catalog_requests WHERE id=?')
      .bind(requestId).first();
    assert.equal(row.workflow_state, 'routing');
    assert.equal(row.step_index, null);
    assert.equal(row.state, 'manager');
    assert.ok(row.version > (requestId === first.id ? first.version : 1));
    const queue = await app.db.prepare('SELECT state FROM surf_manager_queue WHERE id=?').bind(requestId).first();
    assert.equal(queue.state, 'routing');
    const reset = await app.db.prepare('SELECT reason FROM surf_routing_resets WHERE request_id=? ORDER BY version DESC LIMIT 1')
      .bind(requestId).first();
    assert.equal(reset.reason, 'department');
  }
  const routingList = await ok(await app.call('requests?mode=routing', desk));
  assert.ok(routingList.requests.some((entry) => entry.id === first.id));
  assert.ok(routingList.requests.some((entry) => entry.id === second.id));

  // A fresh request remains on the manager step until the manager changes.
  assert.equal((await ok(await app.call('requests', requester, contractorStart))).targetId !== undefined, true);
  const third = await app.db.prepare(`SELECT id,version FROM catalog_requests ORDER BY created_at DESC LIMIT 1`).first();
  assert.equal((await app.db.prepare('SELECT workflow_state FROM catalog_requests WHERE id=?').bind(third.id).first()).workflow_state, 'step-0');
  patch = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + requesterScimId, {
    schemas: [SCHEMA_PATCH],
    Operations: [{ op: 'Replace', path: `${SCHEMA_ENTERPRISE}:manager.value`, value: 'platform-agent' }],
  });
  assert.equal(patch.status, 200, await patch.clone().text());
  const managerRow = await app.db.prepare("SELECT manager_id FROM users WHERE id='requester'").first();
  assert.equal(managerRow.manager_id, 'platform-agent');
  assert.equal(await app.db.prepare("SELECT approver_id FROM catalog_managers WHERE user_id='requester'").first('approver_id'), 'platform-agent');
  const thirdAfter = await app.db.prepare('SELECT workflow_state,step_index,version FROM catalog_requests WHERE id=?').bind(third.id).first();
  assert.equal(thirdAfter.workflow_state, 'routing');
  assert.equal(thirdAfter.step_index, null);
  assert.ok(thirdAfter.version > third.version);
  const managerReset = await app.db.prepare('SELECT reason FROM surf_routing_resets WHERE request_id=? ORDER BY version DESC LIMIT 1')
    .bind(third.id).first();
  assert.equal(managerReset.reason, 'manager');

  // Manager resolution rejects missing, inactive, wrong-role, self and cyclic targets
  // while retaining manager_ref for echo.
  const ghostPatch = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + requesterScimId, {
    schemas: [SCHEMA_PATCH],
    Operations: [{ op: 'Replace', path: `${SCHEMA_ENTERPRISE}:manager.value`, value: 'ghost-manager' }],
  });
  const ghostBody = await scimBody(ghostPatch, 200);
  assert.equal(ghostBody[SCHEMA_ENTERPRISE].manager.value, 'ghost-manager');
  assert.equal(await app.db.prepare("SELECT manager_id FROM users WHERE id='requester'").first('manager_id'), null);
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM catalog_managers WHERE user_id='requester'").first('n'), 0);

  const subordinate = await createScimUser(app, app.scimToken, 'subordinate@example.test');
  const subordinateRow = await app.db.prepare('SELECT u.id,s.id AS scim_id FROM users u JOIN surf_scim_users s ON s.user_id=u.id WHERE s.id=?')
    .bind(subordinate.id).first();
  await app.db.prepare("UPDATE users SET role='agent',manager_id='requester' WHERE id=?")
    .bind(subordinateRow.id).run();
  const cyclePatch = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + requesterScimId, {
    schemas: [SCHEMA_PATCH],
    Operations: [{ op: 'Replace', path: `${SCHEMA_ENTERPRISE}:manager.value`, value: subordinate.id }],
  });
  assert.equal(cyclePatch.status, 200);
  assert.equal(await app.db.prepare("SELECT manager_id FROM users WHERE id='requester'").first('manager_id'), null);
  const selfPatch = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + requesterScimId, {
    schemas: [SCHEMA_PATCH],
    Operations: [{ op: 'Replace', path: `${SCHEMA_ENTERPRISE}:manager.value`, value: 'requester' }],
  });
  assert.equal(selfPatch.status, 200);
  assert.equal(await app.db.prepare("SELECT manager_id FROM users WHERE id='requester'").first('manager_id'), null);
});

test('SCIM deactivation and deletion reroute pending approvals and clear directory links', async t => {
  for (const mode of ['deactivate', 'delete']) {
    const app = await startScimSite(t, mode === 'deactivate' ? 'alpha' : 'bravo');
    const admin = await app.login('admin');
    const requester = await app.login('requester');
    await publishContractors((path, data) => app.call(path, admin, data).then(ok));
    const managerScimId = await attachExistingUser(app, 'manager', 'manager@example.test');
    assert.equal((await ok(await app.call('requests', requester, contractorStart))).targetId !== undefined, true);
    const request = await app.db.prepare(`SELECT id,version,state,workflow_state,step_index,manager_id
      FROM catalog_requests ORDER BY created_at DESC LIMIT 1`).first();
    assert.equal(request.workflow_state, 'step-0');
    assert.equal(await app.db.prepare("SELECT manager_id FROM users WHERE id='requester'").first('manager_id'), 'manager');
    assert.equal(await app.db.prepare("SELECT count(*) AS n FROM catalog_managers WHERE user_id='requester' AND approver_id='manager'").first('n'), 1);
    assert.equal(await app.db.prepare("SELECT head_user_id FROM departments WHERE title='総務'").first('head_user_id'), 'manager');

    let response;
    if (mode === 'deactivate') {
      response = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + managerScimId, {
        schemas: [SCHEMA_PATCH],
        Operations: [{ op: 'replace', value: { active: false } }],
      });
      assert.equal(response.status, 200);
    } else {
      response = await scimFetch(app, app.scimToken, 'DELETE', '/Users/' + managerScimId);
      assert.equal(response.status, 204);
      assert.equal(await response.text(), '');
    }
    const after = await app.db.prepare(`SELECT state,workflow_state,step_index,version FROM catalog_requests WHERE id=?`)
      .bind(request.id).first();
    assert.equal(after.state, 'manager');
    assert.equal(after.workflow_state, 'routing');
    assert.equal(after.step_index, null);
    assert.ok(after.version > request.version);
    const queue = await app.db.prepare('SELECT state FROM surf_manager_queue WHERE id=?').bind(request.id).first();
    assert.equal(queue.state, 'routing');
    assert.equal(await app.db.prepare("SELECT active FROM users WHERE id='manager'").first('active'), 0);
    assert.equal(await app.db.prepare("SELECT head_user_id FROM departments WHERE title='総務'").first('head_user_id'), null);
    for (const userId of ['requester', 'agent', 'platform-agent', 'admin']) {
      assert.equal(await app.db.prepare('SELECT manager_id FROM users WHERE id=?').bind(userId).first('manager_id'), null);
      assert.equal(await app.db.prepare('SELECT count(*) AS n FROM catalog_managers WHERE user_id=?').bind(userId).first('n'), 0);
    }
    if (mode === 'deactivate') {
      assert.equal(await app.db.prepare('SELECT deleted_at FROM surf_scim_users WHERE id=?').bind(managerScimId).first('deleted_at'), null);
      assert.ok((await app.db.prepare("SELECT count(*) AS n FROM access_events WHERE action='scim.user.deactivate'").first('n')) >= 1);
    } else {
      assert.notEqual(await app.db.prepare('SELECT deleted_at FROM surf_scim_users WHERE id=?').bind(managerScimId).first('deleted_at'), null);
      assert.ok((await app.db.prepare("SELECT count(*) AS n FROM access_events WHERE action='scim.user.delete'").first('n')) >= 1);
      assert.equal((await scimFetch(app, app.scimToken, 'GET', '/Users/' + managerScimId)).status, 404);
    }
  }
});

test('SCIM routing resets ignore active approver department changes and handle manual nominees', async t => {
  // An active approver's own department change must not reset someone else's request.
  const alpha = await startScimSite(t, 'alpha');
  const admin = await alpha.login('admin');
  const requester = await alpha.login('requester');
  await publishContractors((path, data) => alpha.call(path, admin, data).then(ok));
  const managerScimId = await attachExistingUser(alpha, 'manager', 'manager@example.test');
  assert.equal((await ok(await alpha.call('requests', requester, contractorStart))).targetId !== undefined, true);
  const pending = await alpha.db.prepare(`SELECT id,version,workflow_state,step_index,state
    FROM catalog_requests ORDER BY created_at DESC LIMIT 1`).first();
  assert.equal(pending.workflow_state, 'step-0');
  const deptPatch = await scimFetch(alpha, alpha.scimToken, 'PATCH', '/Users/' + managerScimId, {
    schemas: [SCHEMA_PATCH],
    Operations: [{ op: 'Replace', path: `${SCHEMA_ENTERPRISE}:department`, value: '管理部' }],
  });
  assert.equal(deptPatch.status, 200);
  assert.equal(await alpha.db.prepare("SELECT department FROM users WHERE id='manager'").first('department'), '管理部');
  const unchanged = await alpha.db.prepare(`SELECT version,workflow_state,step_index,state
    FROM catalog_requests WHERE id=?`).bind(pending.id).first();
  assert.equal(unchanged.version, pending.version);
  assert.equal(unchanged.workflow_state, 'step-0');
  assert.equal(unchanged.step_index, 0);
  assert.equal(unchanged.state, 'manager');
  assert.equal(await alpha.db.prepare('SELECT count(*) AS n FROM surf_routing_resets WHERE request_id=?')
    .bind(pending.id).first('n'), 0);
  assert.equal(await alpha.db.prepare('SELECT count(*) AS n FROM surf_manager_queue WHERE id=?')
    .bind(pending.id).first('n'), 0);

  // A manually nominated approver disabled or deleted through SCIM resets the request to routing.
  for (const mode of ['deactivate', 'delete']) {
    const app = await startScimSite(t, mode === 'deactivate' ? 'bravo' : 'charlie', {
      approvers: ['manager', 'service-owner'], managerAlternates: ['service-owner'],
    });
    const siteAdmin = await app.login('admin');
    const siteRequester = await app.login('requester');
    const desk = await app.login('agent');
    await publishContractors((path, data) => app.call(path, siteAdmin, data).then(ok));
    await app.db.prepare("DELETE FROM catalog_managers WHERE user_id='requester'").run();
    await app.db.prepare("UPDATE users SET manager_id=NULL WHERE id='requester'").run();
    const held = await ok(await app.call('requests', siteRequester, contractorStart));
    const requestId = held.targetId;
    assert.ok(requestId);
    await ok(await app.call('requests/' + requestId + '/route', desk, {
      version: 1, approverId: 'service-owner', reason: 'Synthetic alternate',
    }));
    const routed = await app.db.prepare(`SELECT workflow_state,state,step_index,
      json_extract(route_json,'$.steps[0].approver_id') AS approver FROM catalog_requests WHERE id=?`)
      .bind(requestId).first();
    assert.equal(routed.workflow_state, 'step-0');
    assert.equal(routed.approver, 'service-owner');
    const queueBefore = await app.db.prepare('SELECT state,approver_id FROM surf_manager_queue WHERE id=?')
      .bind(requestId).first();
    assert.equal(queueBefore.state, 'routed');
    assert.equal(queueBefore.approver_id, 'service-owner');
    const alternateScimId = await attachExistingUser(app, 'service-owner', 'service-owner@example.test');
    let response;
    if (mode === 'deactivate') {
      response = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + alternateScimId, {
        schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', value: { active: false } }],
      });
      assert.equal(response.status, 200);
    } else {
      response = await scimFetch(app, app.scimToken, 'DELETE', '/Users/' + alternateScimId);
      assert.equal(response.status, 204);
    }
    const after = await app.db.prepare('SELECT workflow_state,step_index FROM catalog_requests WHERE id=?')
      .bind(requestId).first();
    assert.equal(after.workflow_state, 'routing');
    assert.equal(after.step_index, null);
    const queueAfter = await app.db.prepare('SELECT state,approver_id FROM surf_manager_queue WHERE id=?')
      .bind(requestId).first();
    assert.equal(queueAfter.state, 'routing');
    assert.equal(queueAfter.approver_id, null);
    const reset = await app.db.prepare('SELECT reason FROM surf_routing_resets WHERE request_id=? ORDER BY version DESC LIMIT 1')
      .bind(requestId).first();
    assert.equal(reset.reason, 'manager');
  }
});

test('SCIM applicant and fixed approver deactivation still return pending approvals', async t => {
  for (const [id, userId, label] of [
    ['return-requester', 'requester', 'requester'],
    ['return-approver', 'platform-agent', 'platform-agent'],
  ]) {
    const app = await startScimSite(t, id);
    const admin = await app.login('admin');
    const requester = await app.login('requester');
    await publishContractors((path, data) => app.call(path, admin, data).then(ok));
    const scimId = await attachExistingUser(app, userId, `${label}@example.test`);
    assert.equal((await ok(await app.call('requests', requester, contractorStart))).targetId !== undefined, true);
    const request = await app.db.prepare(`SELECT id,version,workflow_state FROM catalog_requests
      ORDER BY created_at DESC LIMIT 1`).first();
    assert.equal(request.workflow_state, 'step-0');
    const response = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + scimId, {
      schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', value: { active: false } }],
    });
    assert.equal(response.status, 200);
    const after = await app.db.prepare('SELECT state,workflow_state,step_index FROM catalog_requests WHERE id=?')
      .bind(request.id).first();
    assert.equal(after.state, 'returned');
    assert.equal(after.workflow_state, 'returned');
    assert.equal(after.step_index, null);
  }
});

// ---------------------------------------------------------------------------
// 7. Privilege boundaries, reactivation policy and safe audit
// ---------------------------------------------------------------------------

test('SCIM never escalates roles, protects privileged accounts, respects reactivation policy and audits safely', async t => {
  const app = await startScimSite(t, 'alpha');
  const groupSnapshotsBefore = await app.db.prepare(`SELECT (SELECT count(*) FROM support_groups) AS groups,
    (SELECT count(*) FROM memberships) AS memberships`).first();
  const created = await createScimUser(app, app.scimToken, 'employee@example.test', {
    role: 'admin', groups: [{ value: 'helpdesk' }], title: 'Employee',
  });
  const stored = await app.db.prepare(`SELECT u.id,u.role FROM users u JOIN surf_scim_users s ON s.user_id=u.id
    WHERE s.id=?`).bind(created.id).first();
  assert.equal(stored.role, 'requester');
  assert.equal(await app.db.prepare('SELECT role FROM users WHERE id=?').bind(stored.id).first('role'), 'requester');

  const patchRole = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + created.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'role', value: 'admin' }],
  });
  assertScimError(patchRole, await scimBody(patchRole), 400, 'mutability');
  const putRole = await scimFetch(app, app.scimToken, 'PUT', '/Users/' + created.id, {
    userName: 'employee@example.test', role: 'admin', active: true,
    emails: [{ value: 'employee@example.test' }],
  });
  assert.equal(putRole.status, 200);
  assert.equal(await app.db.prepare('SELECT role FROM users WHERE id=?').bind(stored.id).first('role'), 'requester');

  await app.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES ('surf-assist','urn:surf:scim:assist','assist','Assistant','admin','IT',1,'assist@example.test')`).run();
  const assistScimId = await attachExistingUser(app, 'surf-assist', 'assist@example.test');
  const adminScimId = await attachExistingUser(app, 'admin', 'admin@example.test');
  for (const [scimId, userName] of [[assistScimId, 'assist@example.test'], [adminScimId, 'admin@example.test']]) {
    const duplicateEmail = await scimFetch(app, app.scimToken, 'POST', '/Users', {
      userName: 'new-' + userName, emails: [{ value: userName }],
    });
    assertScimError(duplicateEmail, await scimBody(duplicateEmail), 409, 'uniqueness');
    const put = await scimFetch(app, app.scimToken, 'PUT', '/Users/' + scimId, {
      userName, emails: [{ value: userName }],
    });
    assertScimError(put, await scimBody(put), 403);
    const patch = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + scimId, {
      schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', value: { active: false } }],
    });
    assertScimError(patch, await scimBody(patch), 403);
    const del = await scimFetch(app, app.scimToken, 'DELETE', '/Users/' + scimId);
    assertScimError(del, await scimBody(del), 403);
  }

  const adminsGroup = await scimBody(await scimFetch(app, app.scimToken, 'POST', '/Groups', {
    displayName: 'SCIM Admins', members: [{ value: created.id }],
  }), 201);
  let adminsPatch = await scimFetch(app, app.scimToken, 'PATCH', '/Groups/' + adminsGroup.id, {
    schemas: [SCHEMA_PATCH], Operations: [
      { op: 'replace', path: 'displayName', value: 'SCIM Super Admins' },
      { op: 'add', path: 'members', value: [{ value: created.id }] },
    ],
  });
  assert.equal(adminsPatch.status, 200);
  assert.equal((await app.db.prepare('SELECT role FROM users WHERE id=?').bind(stored.id).first('role')), 'requester');
  assert.deepEqual(await app.db.prepare(`SELECT (SELECT count(*) FROM support_groups) AS groups,
    (SELECT count(*) FROM memberships) AS memberships`).first(), groupSnapshotsBefore);
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM support_groups WHERE name='SCIM Admins'").first('n'), 0);

  // Reactivation is denied by default and allowed only when configured.
  let response = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + created.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'active', value: 'False' }],
  });
  assert.equal(response.status, 200);
  response = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + created.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'active', value: 'True' }],
  });
  assertScimError(response, await scimBody(response), 403);
  response = await scimFetch(app, app.scimToken, 'PUT', '/Users/' + created.id, {
    userName: 'employee@example.test', active: true, emails: [{ value: 'employee@example.test' }],
  });
  assertScimError(response, await scimBody(response), 403);
  assert.equal((await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Users/' + created.id), 200)).active, false);

  const reactivateApp = await startScimSite(t, 'reactivate', { scim: { allowReactivation: true } });
  let reactivated = await createScimUser(reactivateApp, reactivateApp.scimToken, 'reactive@example.test');
  await scimFetch(reactivateApp, reactivateApp.scimToken, 'PATCH', '/Users/' + reactivated.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'active', value: 'False' }],
  });
  reactivated = await scimBody(await scimFetch(reactivateApp, reactivateApp.scimToken, 'PATCH', '/Users/' + reactivated.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'active', value: 'True' }],
  }), 200);
  assert.equal(reactivated.active, true);
  assert.equal(await reactivateApp.db.prepare('SELECT active FROM users WHERE id=(SELECT user_id FROM surf_scim_users WHERE id=?)')
    .bind(reactivated.id).first('active'), 1);

  // Delete flow removes group memberships and keeps audit data free of secrets/PII.
  const scimGroup = await scimBody(await scimFetch(app, app.scimToken, 'POST', '/Groups', {
    displayName: 'Delete Member Group', members: [{ value: created.id }],
  }), 201);
  const deleted = await scimFetch(app, app.scimToken, 'DELETE', '/Users/' + created.id);
  assert.equal(deleted.status, 204);
  assert.equal(await deleted.text(), '');
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM surf_scim_group_members WHERE scim_user_id=?')
    .bind(created.id).first('n'), 0);
  assert.equal((await scimFetch(app, app.scimToken, 'GET', '/Users/' + created.id)).status, 404);
  assert.equal((await scimFetch(app, app.scimToken, 'GET', '/Groups/' + scimGroup.id)).status, 200);

  // Trigger an authentication failure so scim.auth is included too.
  await scimFetch(app, 'z'.repeat(32), 'GET', '/Users');
  const audit = await app.db.prepare("SELECT correlation_id,actor_id,action,reason_code,occurred_at FROM access_events WHERE action LIKE 'scim.%'").all();
  const actions = new Set(audit.results.map((row) => row.action));
  for (const expected of ['scim.auth', 'scim.user.create', 'scim.user.update',
    'scim.user.deactivate', 'scim.user.delete', 'scim.group.create', 'scim.group.update']) {
    assert.ok(actions.has(expected), `missing audit action ${expected}`);
  }
  assert.ok(audit.results.every((row) => row.actor_id === null));
  assert.ok(audit.results.filter((row) => !row.action.endsWith('.auth')).every((row) => row.reason_code === 'OK'));
  const serialized = JSON.stringify(audit.results);
  assert.equal(serialized.includes(app.scimToken), false);
  assert.equal(serialized.includes('employee@example.test'), false);
  assert.equal(serialized.includes('alice.primary@example.test'), false);
  assert.equal(serialized.includes('assist@example.test'), false);
});

// ---------------------------------------------------------------------------
// Review regression coverage
// ---------------------------------------------------------------------------

test('SCIM normalizes department titles and clears managers for inactive or deleted users', async t => {
  const app = await startScimSite(t, 'alpha');
  const itUser = await createScimUser(app, app.scimToken, 'it-user@example.test', {
    [SCHEMA_ENTERPRISE]: { department: 'it', manager: 'agent' },
  });
  assert.equal(itUser[SCHEMA_ENTERPRISE].department, 'IT');
  const itRow = await app.db.prepare(`SELECT u.id,u.department,u.manager_id,s.id AS scim_id
    FROM users u JOIN surf_scim_users s ON s.user_id=u.id WHERE s.id=?`).bind(itUser.id).first();
  assert.equal(itRow.department, 'IT');
  assert.equal(itRow.manager_id, 'agent');
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM departments WHERE lower(title)=lower('it')").first('n'), 1);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM catalog_managers WHERE user_id=?').bind(itRow.id).first('n'), 1);

  const engineering = await createScimUser(app, app.scimToken, 'engineering-a@example.test', {
    [SCHEMA_ENTERPRISE]: { department: 'Engineering', manager: 'agent' },
  });
  assert.equal(engineering[SCHEMA_ENTERPRISE].department, 'Engineering');
  const engineeringLower = await createScimUser(app, app.scimToken, 'engineering-b@example.test', {
    [SCHEMA_ENTERPRISE]: { department: 'engineering' },
  });
  assert.equal(engineeringLower[SCHEMA_ENTERPRISE].department, 'Engineering');
  const engRow = await app.db.prepare(`SELECT u.id,u.department FROM users u JOIN surf_scim_users s ON s.user_id=u.id WHERE s.id=?`)
    .bind(engineeringLower.id).first();
  assert.equal(engRow.department, 'Engineering');
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM departments WHERE lower(title)=lower('engineering')").first('n'), 1);

  const inactive = await createScimUser(app, app.scimToken, 'inactive-manager@example.test', {
    active: false,
    [SCHEMA_ENTERPRISE]: { department: 'it', manager: 'agent' },
  });
  assert.equal(inactive.active, false);
  assert.equal(inactive[SCHEMA_ENTERPRISE].department, 'IT');
  assert.equal(inactive[SCHEMA_ENTERPRISE].manager.value, 'agent');
  const inactiveRow = await app.db.prepare(`SELECT u.id,u.active,u.manager_id FROM users u
    JOIN surf_scim_users s ON s.user_id=u.id WHERE s.id=?`).bind(inactive.id).first();
  assert.equal(inactiveRow.active, 0);
  assert.equal(inactiveRow.manager_id, null);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM catalog_managers WHERE user_id=?').bind(inactiveRow.id).first('n'), 0);

  let response = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + itUser.id, {
    schemas: [SCHEMA_PATCH],
    Operations: [{ op: 'replace', path: `${SCHEMA_ENTERPRISE}:department`, value: 'engineering' }],
  });
  const patched = await scimBody(response, 200);
  assert.equal(patched[SCHEMA_ENTERPRISE].department, 'Engineering');
  assert.equal(await app.db.prepare("SELECT department FROM users WHERE id=?").bind(itRow.id).first('department'), 'Engineering');

  response = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + itUser.id, {
    schemas: [SCHEMA_PATCH],
    Operations: [{ op: 'replace', path: 'active', value: false }],
  });
  await scimBody(response, 200);
  assert.equal(await app.db.prepare('SELECT manager_id FROM users WHERE id=?').bind(itRow.id).first('manager_id'), null);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM catalog_managers WHERE user_id=?').bind(itRow.id).first('n'), 0);

  const engRowId = await app.db.prepare('SELECT user_id FROM surf_scim_users WHERE id=?').bind(engineering.id).first('user_id');
  response = await scimFetch(app, app.scimToken, 'DELETE', '/Users/' + engineering.id);
  assert.equal(response.status, 204);
  const deletedRow = await app.db.prepare('SELECT active,manager_id FROM users WHERE id=?').bind(engRowId).first();
  assert.equal(deletedRow.active, 0);
  assert.equal(deletedRow.manager_id, null);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM catalog_managers WHERE user_id=?').bind(engRowId).first('n'), 0);
});

test('SCIM PATCH requires value for add and replace and rejects invalid escapes without clearing data', async t => {
  const app = await startScimSite(t, 'alpha');
  const user = await createScimUser(app, app.scimToken, 'patch-value@example.test', {
    externalId: 'ext-keep', title: 'Keep Title',
  });
  let response = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + user.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'externalId' }],
  });
  assertScimError(response, await scimBody(response), 400, 'invalidValue');
  assert.equal((await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Users/' + user.id), 200)).externalId, 'ext-keep');
  response = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + user.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'add', path: 'title' }],
  });
  assertScimError(response, await scimBody(response), 400, 'invalidValue');
  assert.equal((await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Users/' + user.id), 200)).title, 'Keep Title');
  response = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + user.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace' }],
  });
  assertScimError(response, await scimBody(response), 400, 'invalidValue');

  const group = await scimBody(await scimFetch(app, app.scimToken, 'POST', '/Groups', {
    displayName: 'Value Required Group', members: [{ value: user.id }],
  }), 201);
  response = await scimFetch(app, app.scimToken, 'PATCH', '/Groups/' + group.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'members' }],
  });
  assertScimError(response, await scimBody(response), 400, 'invalidValue');
  assert.deepEqual((await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups/' + group.id), 200))
    .members.map((member) => member.value), [user.id]);
  response = await scimFetch(app, app.scimToken, 'PATCH', '/Groups/' + group.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'add', path: 'members' }],
  });
  assertScimError(response, await scimBody(response), 400, 'invalidValue');
  assert.deepEqual((await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups/' + group.id), 200))
    .members.map((member) => member.value), [user.id]);

  const badGroupFilter = await scimFetch(app, app.scimToken,
    'GET', '/Groups?filter=' + encodeURIComponent('displayName eq "a\\qb"'));
  assertScimError(badGroupFilter, await scimBody(badGroupFilter), 400, 'invalidFilter');
  response = await scimFetch(app, app.scimToken, 'PATCH', '/Groups/' + group.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'remove', path: 'members[value eq "a\\qb"]' }],
  });
  assertScimError(response, await scimBody(response), 400, 'invalidValue');
  assert.deepEqual((await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups/' + group.id), 200))
    .members.map((member) => member.value), [user.id]);
});

test('SCIM group PATCH applies member diffs, rejects deleted members and honors excludedAttributes', async t => {
  const app = await startScimSite(t, 'alpha');
  const users = [];
  for (let index = 0; index < 5; index++) {
    users.push(await createScimUser(app, app.scimToken, `diff-user-${index}@example.test`));
  }
  const group = await scimBody(await scimFetch(app, app.scimToken, 'POST', '/Groups', {
    displayName: 'Differential Group', members: [{ value: users[4].id }],
  }), 201);
  const patch = (operations) => scimFetch(app, app.scimToken, 'PATCH', '/Groups/' + group.id, {
    schemas: [SCHEMA_PATCH], Operations: operations,
  }).then(async (response) => ({ response, body: await scimBody(response) }));

  const concurrent = await Promise.all([
    patch([{ op: 'add', path: 'members', value: [{ value: users[0].id }] }]),
    patch([{ op: 'add', path: 'members', value: [{ value: users[1].id }] }]),
  ]);
  assert.equal(concurrent[0].response.status, 200);
  assert.equal(concurrent[1].response.status, 200);
  let read = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups/' + group.id), 200);
  assert.deepEqual(read.members.map((member) => member.value).sort(),
    [users[0].id, users[1].id, users[4].id].sort());

  await scimFetch(app, app.scimToken, 'DELETE', '/Users/' + users[2].id);
  const deletedAdd = await patch([{ op: 'add', path: 'members', value: [{ value: users[2].id }] }]);
  assertScimError(deletedAdd.response, deletedAdd.body, 400, 'invalidValue');
  read = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups/' + group.id), 200);
  assert.equal(read.members.some((member) => member.value === users[2].id), false);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM surf_scim_group_members WHERE group_id=? AND scim_user_id=?')
    .bind(group.id, users[2].id).first('n'), 0);

  const ordered = await patch([
    { op: 'replace', path: 'members', value: [{ value: users[0].id }] },
    { op: 'add', path: 'members', value: [{ value: users[1].id }] },
    { op: 'remove', path: 'members', value: [{ value: users[0].id }] },
    { op: 'add', path: 'members', value: { value: users[3].id } },
  ]);
  assert.equal(ordered.response.status, 200);
  assert.deepEqual(ordered.body.members.map((member) => member.value).sort(), [users[1].id, users[3].id].sort());

  const excludedList = await scimBody(await scimFetch(app, app.scimToken,
    'GET', '/Groups?filter=' + encodeURIComponent('displayName eq "Differential Group"')
    + '&excludedAttributes=externalId, MEMBERS'), 200);
  assert.equal(excludedList.totalResults, 1);
  assert.equal(Object.hasOwn(excludedList.Resources[0], 'members'), false);

  const excludedOne = await scimBody(await scimFetch(app, app.scimToken,
    'GET', '/Groups/' + group.id + '?excludedAttributes=members'), 200);
  assert.equal(Object.hasOwn(excludedOne, 'members'), false);
  const includedOne = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups/' + group.id), 200);
  assert.deepEqual(includedOne.members.map((member) => member.value).sort(), [users[1].id, users[3].id].sort());
});

test('SCIM optimistic gates reject concurrent version changes and delete conflicts', async t => {
  const app = await startScimSite(t, 'alpha', { scim: { allowReactivation: true } });
  const user = await createScimUser(app, app.scimToken, 'optimistic@example.test', { title: 'Before' });
  const userId = await app.db.prepare('SELECT user_id FROM surf_scim_users WHERE id=?').bind(user.id).first('user_id');
  const auditCount = (action) => app.db.prepare('SELECT count(*) AS n FROM access_events WHERE action=?').bind(action).first('n');
  const totalEvents = () => app.db.prepare('SELECT count(*) AS n FROM access_events').first('n');
  const gateCount = () => app.db.prepare('SELECT count(*) AS n FROM surf_scim_gates').first('n');
  const updateAudits = await auditCount('scim.user.update');
  const deactivateAudits = await auditCount('scim.user.deactivate');
  const eventsBefore = await totalEvents();

  // A version bump during the access-event gate rejects the whole stale update.
  await app.db.prepare(`CREATE TRIGGER test_race_user_update BEFORE INSERT ON access_events
    WHEN NEW.action IN ('scim.user.update','scim.user.deactivate')
    BEGIN
      UPDATE users SET version=version+1 WHERE id='${userId}';
    END`).run();
  try {
    const stale = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + user.id, {
      schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', value: { active: false } }],
    });
    const body = await scimBody(stale);
    assert.equal(stale.status, 409);
    assert.equal(body.detail, 'Concurrent user modification');
    assert.equal(await app.db.prepare('SELECT active FROM users WHERE id=?').bind(userId).first('active'), 1);
    assert.equal(await app.db.prepare('SELECT job_title FROM users WHERE id=?').bind(userId).first('job_title'), 'Before');
    assert.equal(await totalEvents(), eventsBefore);
    assert.equal(await auditCount('scim.user.update'), updateAudits);
    assert.equal(await auditCount('scim.user.deactivate'), deactivateAudits);
    assert.equal(await gateCount(), 0);
  } finally {
    await app.db.prepare('DROP TRIGGER test_race_user_update').run();
  }

  let response = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + user.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'active', value: false }],
  });
  assert.equal(response.status, 200);
  const reactivateEvents = await totalEvents();
  const updateBeforeReactivate = await auditCount('scim.user.update');
  await app.db.prepare(`CREATE TRIGGER test_race_user_reactivate BEFORE INSERT ON access_events
    WHEN NEW.action='scim.user.update'
    BEGIN
      UPDATE users SET version=version+1 WHERE id='${userId}';
    END`).run();
  try {
    const staleReactivation = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + user.id, {
      schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'active', value: true }],
    });
    assertScimError(staleReactivation, await scimBody(staleReactivation), 409);
    assert.equal(await app.db.prepare('SELECT active FROM users WHERE id=?').bind(userId).first('active'), 0);
    assert.equal(await totalEvents(), reactivateEvents);
    assert.equal(await auditCount('scim.user.update'), updateBeforeReactivate);
    assert.equal(await gateCount(), 0);
  } finally {
    await app.db.prepare('DROP TRIGGER test_race_user_reactivate').run();
  }

  const raced = await createScimUser(app, app.scimToken, 'race@example.test');
  const racedUserId = await app.db.prepare('SELECT user_id FROM surf_scim_users WHERE id=?').bind(raced.id).first('user_id');
  const [deactivate, remove] = await Promise.all([
    scimFetch(app, app.scimToken, 'PATCH', '/Users/' + raced.id, {
      schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', value: { active: false } }],
    }),
    scimFetch(app, app.scimToken, 'DELETE', '/Users/' + raced.id),
  ]);
  for (const result of [deactivate, remove]) {
    assert.ok([200, 204, 404, 409].includes(result.status), `unexpected concurrent status ${result.status}`);
    if (result.status !== 200 && result.status !== 204) await result.text();
  }
  assert.equal(await app.db.prepare('SELECT active FROM users WHERE id=?').bind(racedUserId).first('active'), 0);
  const racedState = await app.db.prepare('SELECT deleted_at FROM surf_scim_users WHERE id=?').bind(raced.id).first();
  if (racedState.deleted_at === null) {
    assert.equal((await scimFetch(app, app.scimToken, 'DELETE', '/Users/' + raced.id)).status, 204);
  }
  const reactivateDeleted = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + raced.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'active', value: true }],
  });
  assertScimError(reactivateDeleted, await scimBody(reactivateDeleted), 404);
  assert.equal(await app.db.prepare('SELECT active FROM users WHERE id=?').bind(racedUserId).first('active'), 0);

  const deletedTarget = await createScimUser(app, app.scimToken, 'delete-race@example.test', { title: 'Keep' });
  const deletedTargetUserId = await app.db.prepare('SELECT user_id FROM surf_scim_users WHERE id=?')
    .bind(deletedTarget.id).first('user_id');
  const deleteEventsBefore = await totalEvents();
  const deleteAuditsBefore = await auditCount('scim.user.delete');
  await app.db.prepare(`CREATE TRIGGER test_race_user_delete BEFORE INSERT ON access_events
    WHEN NEW.action='scim.user.delete'
    BEGIN
      UPDATE surf_scim_users SET deleted_at='2026-12-22T00:00:00.000Z' WHERE id='${deletedTarget.id}';
    END`).run();
  try {
    const conflict = await scimFetch(app, app.scimToken, 'DELETE', '/Users/' + deletedTarget.id);
    assertScimError(conflict, await scimBody(conflict), 404);
    assert.equal(await app.db.prepare('SELECT deleted_at FROM surf_scim_users WHERE id=?')
      .bind(deletedTarget.id).first('deleted_at'), null);
    assert.equal((await scimFetch(app, app.scimToken, 'GET', '/Users/' + deletedTarget.id)).status, 200);
    assert.equal(await totalEvents(), deleteEventsBefore);
    assert.equal(await auditCount('scim.user.delete'), deleteAuditsBefore);
    const row = await app.db.prepare('SELECT active,job_title FROM users WHERE id=?').bind(deletedTargetUserId).first();
    assert.equal(row.active, 1);
    assert.equal(row.job_title, 'Keep');
    assert.equal(await gateCount(), 0);
  } finally {
    await app.db.prepare('DROP TRIGGER test_race_user_delete').run();
  }
});

test('SCIM set-based subordinate clearing preserves concurrently reassigned subordinates', async t => {
  for (const mode of ['deactivate', 'delete']) {
    const app = await startScimSite(t, mode === 'deactivate' ? 'alpha' : 'bravo');
    const managerScimId = await attachExistingUser(app, 'manager', 'manager@example.test');
    assert.equal(await app.db.prepare("SELECT manager_id FROM users WHERE id='requester'").first('manager_id'), 'manager');
    assert.equal(await app.db.prepare("SELECT approver_id FROM catalog_managers WHERE user_id='requester'").first('approver_id'), 'manager');
    const action = mode === 'deactivate' ? 'scim.user.deactivate' : 'scim.user.delete';
    await app.db.prepare(`CREATE TRIGGER test_move_subordinate BEFORE INSERT ON access_events
      WHEN NEW.action='${action}'
      BEGIN
        UPDATE users SET manager_id='platform-agent' WHERE id='requester';
        UPDATE catalog_managers SET approver_id='platform-agent' WHERE user_id='requester';
      END`).run();
    try {
      const response = mode === 'deactivate'
        ? await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + managerScimId, {
          schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', value: { active: false } }],
        })
        : await scimFetch(app, app.scimToken, 'DELETE', '/Users/' + managerScimId);
      assert.equal(response.status, mode === 'deactivate' ? 200 : 204);
      if (mode === 'delete') assert.equal(await response.text(), '');
    } finally {
      await app.db.prepare('DROP TRIGGER test_move_subordinate').run();
    }
    assert.equal(await app.db.prepare("SELECT manager_id FROM users WHERE id='requester'").first('manager_id'), 'platform-agent');
    assert.equal(await app.db.prepare("SELECT approver_id FROM catalog_managers WHERE user_id='requester'").first('approver_id'), 'platform-agent');
    for (const userId of ['agent', 'platform-agent', 'admin']) {
      assert.equal(await app.db.prepare('SELECT manager_id FROM users WHERE id=?').bind(userId).first('manager_id'), null);
      assert.equal(await app.db.prepare('SELECT count(*) AS n FROM catalog_managers WHERE user_id=?').bind(userId).first('n'), 0);
    }
    assert.equal(await app.db.prepare("SELECT active FROM users WHERE id='manager'").first('active'), 0);
  }
});

test('SCIM revalidates manager activity inside create and update batches', async t => {
  const app = await startScimSite(t, 'alpha');
  await app.db.prepare(`CREATE TRIGGER test_deactivate_manager_on_dept BEFORE INSERT ON departments
    WHEN NEW.title='RaceDept'
    BEGIN
      UPDATE users SET active=0 WHERE id='agent';
    END`).run();
  let created;
  try {
    created = await scimBody(await scimFetch(app, app.scimToken, 'POST', '/Users', {
      userName: 'manager-race-create@example.test',
      emails: [{ value: 'manager-race-create@example.test' }],
      active: true,
      [SCHEMA_ENTERPRISE]: { department: 'RaceDept', manager: 'agent' },
    }), 201);
  } finally {
    await app.db.prepare('DROP TRIGGER test_deactivate_manager_on_dept').run();
  }
  assert.equal(created[SCHEMA_ENTERPRISE].manager.value, 'agent');
  const createdRow = await app.db.prepare(`SELECT u.id,u.manager_id FROM users u
    JOIN surf_scim_users s ON s.user_id=u.id WHERE s.id=?`).bind(created.id).first();
  assert.equal(createdRow.manager_id, null);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM catalog_managers WHERE user_id=?')
    .bind(createdRow.id).first('n'), 0);
  await app.db.prepare("UPDATE users SET active=1 WHERE id='agent'").run();

  const target = await createScimUser(app, app.scimToken, 'manager-race-update@example.test');
  const targetRow = await app.db.prepare(`SELECT u.id FROM users u JOIN surf_scim_users s ON s.user_id=u.id WHERE s.id=?`)
    .bind(target.id).first();
  await app.db.prepare(`CREATE TRIGGER test_deactivate_manager_on_update BEFORE INSERT ON access_events
    WHEN NEW.action='scim.user.update'
    BEGIN
      UPDATE users SET active=0 WHERE id='agent';
    END`).run();
  let patched;
  try {
    patched = await scimBody(await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + target.id, {
      schemas: [SCHEMA_PATCH],
      Operations: [{ op: 'replace', path: `${SCHEMA_ENTERPRISE}:manager.value`, value: 'agent' }],
    }), 200);
  } finally {
    await app.db.prepare('DROP TRIGGER test_deactivate_manager_on_update').run();
  }
  assert.equal(patched[SCHEMA_ENTERPRISE].manager.value, 'agent');
  assert.equal(await app.db.prepare('SELECT manager_id FROM users WHERE id=?').bind(targetRow.id).first('manager_id'), null);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM catalog_managers WHERE user_id=?')
    .bind(targetRow.id).first('n'), 0);
  await app.db.prepare("UPDATE users SET active=1 WHERE id='agent'").run();
});

test('SCIM deactivation keeps group membership while DELETE removes it', async t => {
  const app = await startScimSite(t, 'alpha');
  const user = await createScimUser(app, app.scimToken, 'group-retain@example.test');
  const group = await scimBody(await scimFetch(app, app.scimToken, 'POST', '/Groups', {
    displayName: 'Retain Membership', members: [{ value: user.id }],
  }), 201);
  let response = await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + user.id, {
    schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'active', value: false }],
  });
  assert.equal(response.status, 200);
  let read = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups/' + group.id), 200);
  assert.deepEqual(read.members.map((member) => member.value), [user.id]);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM surf_scim_group_members WHERE group_id=? AND scim_user_id=?')
    .bind(group.id, user.id).first('n'), 1);
  response = await scimFetch(app, app.scimToken, 'DELETE', '/Users/' + user.id);
  assert.equal(response.status, 204);
  read = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups/' + group.id), 200);
  assert.deepEqual(read.members, []);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM surf_scim_group_members WHERE group_id=? AND scim_user_id=?')
    .bind(group.id, user.id).first('n'), 0);
});

test('SCIM member-only group PATCH preserves concurrent displayName and externalId', async t => {
  const app = await startScimSite(t, 'alpha');
  const first = await createScimUser(app, app.scimToken, 'metadata-1@example.test');
  const second = await createScimUser(app, app.scimToken, 'metadata-2@example.test');
  const group = await scimBody(await scimFetch(app, app.scimToken, 'POST', '/Groups', {
    displayName: 'Before Name', externalId: 'ext-before', members: [{ value: first.id }],
  }), 201);
  await app.db.prepare(`CREATE TRIGGER test_group_metadata_race BEFORE INSERT ON access_events
    WHEN NEW.action='scim.group.update'
    BEGIN
      UPDATE surf_scim_groups SET display_name='Concurrent Name', external_id='ext-concurrent'
        WHERE id='${group.id}';
    END`).run();
  let body;
  try {
    body = await scimBody(await scimFetch(app, app.scimToken, 'PATCH', '/Groups/' + group.id, {
      schemas: [SCHEMA_PATCH],
      Operations: [{ op: 'add', path: 'members', value: [{ value: second.id }] }],
    }), 200);
  } finally {
    await app.db.prepare('DROP TRIGGER test_group_metadata_race').run();
  }
  assert.equal(body.displayName, 'Concurrent Name');
  assert.equal(body.externalId, 'ext-concurrent');
  assert.deepEqual(body.members.map((member) => member.value).sort(), [first.id, second.id].sort());
  const stored = await app.db.prepare('SELECT display_name,external_id FROM surf_scim_groups WHERE id=?')
    .bind(group.id).first();
  assert.equal(stored.display_name, 'Concurrent Name');
  assert.equal(stored.external_id, 'ext-concurrent');
});

test('parallel SCIM User creation converges on the same canonical department title', async t => {
  const app = await startScimSite(t, 'alpha');
  const [first, second] = await Promise.all([
    scimFetch(app, app.scimToken, 'POST', '/Users', {
      userName: 'finance-a@example.test', emails: [{ value: 'finance-a@example.test' }],
      [SCHEMA_ENTERPRISE]: { department: 'finance' },
    }),
    scimFetch(app, app.scimToken, 'POST', '/Users', {
      userName: 'finance-b@example.test', emails: [{ value: 'finance-b@example.test' }],
      [SCHEMA_ENTERPRISE]: { department: 'Finance' },
    }),
  ]);
  const firstBody = await scimBody(first, 201);
  const secondBody = await scimBody(second, 201);
  assert.equal(firstBody[SCHEMA_ENTERPRISE].department, secondBody[SCHEMA_ENTERPRISE].department);
  const canonical = firstBody[SCHEMA_ENTERPRISE].department;
  assert.ok(['finance', 'Finance'].includes(canonical));
  const rows = await app.db.prepare(`SELECT u.department FROM users u JOIN surf_scim_users s ON s.user_id=u.id
    WHERE s.id IN (?,?)`).bind(firstBody.id, secondBody.id).all();
  assert.ok(rows.results.every((row) => row.department === canonical));
  const departments = await app.db.prepare("SELECT title FROM departments WHERE lower(title)='finance'").all();
  assert.equal(departments.results.length, 1);
  assert.equal(departments.results[0].title, canonical);
});

test('SCIM concurrent update and delete responses never become 500', async t => {
  const app = await startScimSite(t, 'alpha');
  for (let index = 0; index < 4; index++) {
    const userName = `concurrent-response-${index}@example.test`;
    const user = await createScimUser(app, app.scimToken, userName, { title: 'Original' });
    const update = index % 2 === 0
      ? scimFetch(app, app.scimToken, 'PATCH', '/Users/' + user.id, {
        schemas: [SCHEMA_PATCH], Operations: [{ op: 'replace', path: 'title', value: 'Updated' }],
      })
      : scimFetch(app, app.scimToken, 'PUT', '/Users/' + user.id, {
        userName, displayName: 'Updated', active: true,
        emails: [{ value: userName, type: 'work', primary: true }],
      });
    const [updateResponse, deleteResponse] = await Promise.all([
      update,
      scimFetch(app, app.scimToken, 'DELETE', '/Users/' + user.id),
    ]);
    const updateText = await updateResponse.text();
    await deleteResponse.text();
    assert.notEqual(updateResponse.status, 500);
    assert.notEqual(deleteResponse.status, 500);
    assert.ok([200, 404, 409].includes(updateResponse.status), `update status ${updateResponse.status}`);
    assert.ok([204, 404, 409].includes(deleteResponse.status), `delete status ${deleteResponse.status}`);
    if (updateResponse.status === 200) {
      assert.equal(JSON.parse(updateText).id, user.id);
    }
  }
});

test('SCIM group PUT and PATCH replace roll back atomically when a member is deleted after validation', async t => {
  const app = await startScimSite(t, 'alpha');
  const existing = await createScimUser(app, app.scimToken, 'rollback-existing@example.test');
  const candidate = await createScimUser(app, app.scimToken, 'rollback-candidate@example.test');
  const group = await scimBody(await scimFetch(app, app.scimToken, 'POST', '/Groups', {
    displayName: 'Rollback Group', externalId: 'rollback-ext', members: [{ value: existing.id }],
  }), 201);
  const totalEvents = () => app.db.prepare('SELECT count(*) AS n FROM access_events').first('n');

  const putEvents = await totalEvents();
  await app.db.prepare(`CREATE TRIGGER test_delete_member_put BEFORE INSERT ON access_events
    WHEN NEW.action='scim.group.update'
    BEGIN
      UPDATE surf_scim_users SET deleted_at='2026-12-22T00:00:00.000Z' WHERE id='${candidate.id}';
    END`).run();
  try {
    const response = await scimFetch(app, app.scimToken, 'PUT', '/Groups/' + group.id, {
      displayName: 'Renamed Put', externalId: 'renamed-put', members: [{ value: candidate.id }],
    });
    assertScimError(response, await scimBody(response), 400, 'invalidValue');
  } finally {
    await app.db.prepare('DROP TRIGGER test_delete_member_put').run();
  }
  assert.equal(await totalEvents(), putEvents);
  assert.equal(await app.db.prepare('SELECT deleted_at FROM surf_scim_users WHERE id=?')
    .bind(candidate.id).first('deleted_at'), null);
  let read = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups/' + group.id), 200);
  assert.equal(read.displayName, 'Rollback Group');
  assert.equal(read.externalId, 'rollback-ext');
  assert.deepEqual(read.members.map((member) => member.value), [existing.id]);

  const patchEvents = await totalEvents();
  await app.db.prepare(`CREATE TRIGGER test_delete_member_patch BEFORE INSERT ON access_events
    WHEN NEW.action='scim.group.update'
    BEGIN
      UPDATE surf_scim_users SET deleted_at='2026-12-22T00:00:00.000Z' WHERE id='${candidate.id}';
    END`).run();
  try {
    const response = await scimFetch(app, app.scimToken, 'PATCH', '/Groups/' + group.id, {
      schemas: [SCHEMA_PATCH],
      Operations: [
        { op: 'replace', path: 'displayName', value: 'Renamed Patch' },
        { op: 'replace', path: 'externalId', value: 'renamed-patch' },
        { op: 'replace', path: 'members', value: [{ value: candidate.id }] },
      ],
    });
    assertScimError(response, await scimBody(response), 400, 'invalidValue');
  } finally {
    await app.db.prepare('DROP TRIGGER test_delete_member_patch').run();
  }
  assert.equal(await totalEvents(), patchEvents);
  assert.equal(await app.db.prepare('SELECT deleted_at FROM surf_scim_users WHERE id=?')
    .bind(candidate.id).first('deleted_at'), null);
  read = await scimBody(await scimFetch(app, app.scimToken, 'GET', '/Groups/' + group.id), 200);
  assert.equal(read.displayName, 'Rollback Group');
  assert.equal(read.externalId, 'rollback-ext');
  assert.deepEqual(read.members.map((member) => member.value), [existing.id]);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM surf_scim_group_members WHERE group_id=?')
    .bind(group.id).first('n'), 1);
});

test('SCIM manager validation rejects a cycle introduced in the same batch', async t => {
  const app = await startScimSite(t, 'alpha');
  const first = await createScimUser(app, app.scimToken, 'cycle-a@example.test');
  const second = await createScimUser(app, app.scimToken, 'cycle-b@example.test');
  const rows = await app.db.prepare(`SELECT s.id AS scim_id,u.id AS user_id FROM users u
    JOIN surf_scim_users s ON s.user_id=u.id WHERE s.id IN (?,?)`).bind(first.id, second.id).all();
  const firstRow = rows.results.find((row) => row.scim_id === first.id);
  const secondRow = rows.results.find((row) => row.scim_id === second.id);
  await app.db.prepare("UPDATE users SET role='agent',manager_id=NULL WHERE id IN (?,?)")
    .bind(firstRow.user_id, secondRow.user_id).run();
  await app.db.prepare('DELETE FROM catalog_managers WHERE user_id IN (?,?)')
    .bind(firstRow.user_id, secondRow.user_id).run();
  await app.db.prepare(`CREATE TRIGGER test_make_manager_cycle BEFORE INSERT ON access_events
    WHEN NEW.action='scim.user.update'
    BEGIN
      UPDATE users SET manager_id='${firstRow.user_id}' WHERE id='${secondRow.user_id}';
      INSERT OR REPLACE INTO catalog_managers(user_id,approver_id)
        VALUES ('${secondRow.user_id}','${firstRow.user_id}');
    END`).run();
  let patched;
  try {
    patched = await scimBody(await scimFetch(app, app.scimToken, 'PATCH', '/Users/' + first.id, {
      schemas: [SCHEMA_PATCH],
      Operations: [{ op: 'replace', path: `${SCHEMA_ENTERPRISE}:manager.value`, value: second.id }],
    }), 200);
  } finally {
    await app.db.prepare('DROP TRIGGER test_make_manager_cycle').run();
  }
  assert.equal(patched[SCHEMA_ENTERPRISE].manager.value, second.id);
  assert.equal(await app.db.prepare('SELECT manager_id FROM users WHERE id=?')
    .bind(firstRow.user_id).first('manager_id'), null);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM catalog_managers WHERE user_id=?')
    .bind(firstRow.user_id).first('n'), 0);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM catalog_managers WHERE user_id=? AND approver_id=?')
    .bind(firstRow.user_id, secondRow.user_id).first('n'), 0);
  assert.equal(await app.db.prepare('SELECT manager_id FROM users WHERE id=?')
    .bind(secondRow.user_id).first('manager_id'), firstRow.user_id);
});
