import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, generateKeyPairSync, randomBytes, createSign } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { companyOptions } from '../local/company.mjs';
import { executeOktaContractor } from '../src/contractor-provider.ts';
import { publishContractors } from '../local/contractor-demo.mjs';
import { site, ok, temporary } from './company-helpers.mjs';

const GROUP_ID = '00g-contractors_1';
const API_TOKEN = 'ssws-test-token-0123456789abcdef';
const LOGIN_DOMAIN = 'contractors.example.test';

// Minimal in-process OIDC provider stub for locked-mode company sessions.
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
async function startOidcStub(t) {
  const stub = {
    clientId: 'client-okta',
    clientSecret: 'secret-okta',
    subject: '',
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
        const expected = 'Basic ' + Buffer.from(`${stub.clientId}:${stub.clientSecret}`).toString('base64');
        if (request.headers.authorization !== expected) {
          sendJson(response, 401, { error: 'invalid_client' });
          return;
        }
        const stored = stub.codes.get(form.get('code'));
        if (!stored || stored.used || form.get('grant_type') !== 'authorization_code' ||
            form.get('client_id') !== stored.clientId || form.get('redirect_uri') !== stored.redirectUri) {
          sendJson(response, 400, { error: 'invalid_grant' });
          return;
        }
        const verifier = form.get('code_verifier');
        if (!verifier || createHash('sha256').update(verifier).digest('base64url') !== stored.challenge) {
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
    await new Promise(resolve => server.close(() => resolve()));
  });
  return stub;
}

function cookiePair(response, name) {
  const header = response.headers.getSetCookie?.().find(value => value.startsWith(name + '='));
  return header ? header.split(';')[0] : '';
}

async function loginAsSubject(app, stub, subject) {
  stub.subject = subject;
  const started = await fetch(app.origin + '/api/v1/auth/sso/start', { redirect: 'manual' });
  assert.equal(started.status, 302, await started.text());
  const tx = cookiePair(started, `surf_oidc_tx_${app.id}`);
  assert.ok(tx);
  const authorize = await fetch(started.headers.get('location'), { redirect: 'manual' });
  assert.equal(authorize.status, 302, await authorize.text());
  const callback = await fetch(authorize.headers.get('location'), {
    redirect: 'manual', headers: { cookie: tx },
  });
  assert.equal(callback.status, 303, await callback.clone().text());
  const session = cookiePair(callback, `surf_session_${app.id}`);
  assert.ok(session);
  return session;
}

// In-process Okta Management API v1 stub with strict SSWS authentication.
async function startOktaStub(t) {
  const stub = {
    token: API_TOKEN,
    groupId: GROUP_ID,
    origin: '',
    baseUrl: '',
    calls: [],
    users: new Map(),
    aliases: new Map(),
    nextId: 1,
    userGetStatus: null,
    hangNextUserGet: false,
    hangAfterGroupPut: false,
    failGroupPut: 0,
    delayPostUsers: 0,
    delayMs: 0,
    afterGroupPut: null,
    shouldRedirect: null,
    shouldOversize: null,
    oversizeNextUserGet: false,
    oversizeAfterWrite: false,
    deactivateNoop: false,
    keepGroupOnDelete: false,
    wrongReadbackAfterWrite: null,
    nextUserGetWrong: null,
  };
  const sendJson = (response, status, value) => {
    response.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    response.end(JSON.stringify(value));
  };
  const sendEmpty = (response, status) => {
    response.writeHead(status, { connection: 'close' });
    response.end();
  };
  const sendOversize = response => {
    response.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
    response.end(JSON.stringify({ id: 'okta-oversize', status: 'ACTIVE', pad: 'x'.repeat(70 * 1024) }));
  };
  const findUser = key => {
    for (const user of [...stub.users.values(), ...stub.aliases.values()]) {
      if (user.id === key || user.login === key || user.email === key) return user;
    }
    return null;
  };
  stub.seedUser = ({ login, id, status = 'ACTIVE', inGroup = true }) => {
    const userId = id ?? `okta-seed-${stub.nextId++}`;
    const user = {
      id: userId,
      login,
      email: login,
      status,
      profile: { login, email: login, firstName: 'Seeded', lastName: 'Contractor' },
      groups: new Set(inGroup ? [stub.groupId] : []),
    };
    stub.users.set(userId, user);
    return user;
  };
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const raw = Buffer.concat(chunks).toString('utf8');
      let body;
      try { body = raw ? JSON.parse(raw) : undefined; } catch { body = raw; }
      const url = new URL(request.url, stub.origin);
      const apiPath = url.pathname.startsWith('/okta') ? url.pathname.slice('/okta'.length) : url.pathname;
      const decodedPath = decodeURIComponent(apiPath);
      stub.calls.push({
        method: request.method,
        path: decodedPath,
        search: url.search,
        authorization: request.headers.authorization,
        contentType: request.headers['content-type'] ?? null,
        body,
      });
      if (request.headers.authorization !== `SSWS ${stub.token}`) {
        sendJson(response, 401, { errorCode: 'E0000001' });
        return;
      }
      if (stub.delayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, stub.delayMs));
      }
      if (stub.shouldRedirect?.(request.method, decodedPath)) {
        response.writeHead(302, { location: 'http://127.0.0.1:1/redirected', connection: 'close' });
        response.end();
        return;
      }
      if (stub.shouldOversize?.(request.method, decodedPath)) {
        sendOversize(response);
        return;
      }
      if (request.method === 'POST' && apiPath === '/api/v1/users') {
        if (stub.delayPostUsers > 0) {
          await new Promise(resolve => setTimeout(resolve, stub.delayPostUsers));
        }
        const profile = body?.profile;
        if (!profile || typeof profile.login !== 'string' || typeof profile.email !== 'string') {
          sendJson(response, 400, { errorCode: 'E0000001' });
          return;
        }
        for (const user of stub.users.values()) {
          if (user.login === profile.login || user.email === profile.email) {
            sendJson(response, 400, { errorCode: 'E0000004' });
            return;
          }
        }
        const activate = url.searchParams.get('activate') === 'true';
        const id = `okta-user-${stub.nextId++}`;
        const user = {
          id, login: profile.login, email: profile.email,
          status: activate ? 'ACTIVE' : 'STAGED', profile, groups: new Set(),
        };
        stub.users.set(id, user);
        sendJson(response, 200, { id, status: user.status, profile });
        return;
      }
      let match = /^\/api\/v1\/users\/([^/]+)\/groups$/.exec(apiPath);
      if (request.method === 'GET' && match) {
        const user = findUser(decodeURIComponent(match[1]));
        if (!user) { sendJson(response, 404, { errorCode: 'E0000007' }); return; }
        sendJson(response, 200, [...user.groups].map(id => ({ id })));
        return;
      }
      match = /^\/api\/v1\/users\/([^/]+)$/.exec(apiPath);
      if (request.method === 'GET' && match) {
        if (stub.oversizeNextUserGet) {
          stub.oversizeNextUserGet = false;
          sendOversize(response);
          return;
        }
        if (stub.nextUserGetWrong) {
          const wrong = stub.nextUserGetWrong;
          stub.nextUserGetWrong = null;
          const alias = {
            id: wrong.id, login: 'other', email: 'other', status: wrong.status, profile: {},
            groups: new Set(wrong.inGroup ? [stub.groupId] : []),
          };
          stub.aliases.set(alias.id, alias);
          sendJson(response, 200, { id: alias.id, status: alias.status, profile: alias.profile });
          return;
        }
        if (stub.hangNextUserGet) {
          stub.hangNextUserGet = false;
          const timer = setTimeout(() => {
            try { sendJson(response, 500, { errorCode: 'E0000000' }); } catch { /* closed */ }
          }, 2500);
          timer.unref?.();
          return;
        }
        if (stub.userGetStatus === 'redirect') {
          response.writeHead(302, { location: 'http://127.0.0.1:1/redirected', connection: 'close' });
          response.end();
          return;
        }
        if (typeof stub.userGetStatus === 'number') {
          sendJson(response, stub.userGetStatus, { errorCode: 'E0000000' });
          return;
        }
        const user = findUser(decodeURIComponent(match[1]));
        if (!user) { sendJson(response, 404, { errorCode: 'E0000007' }); return; }
        sendJson(response, 200, { id: user.id, status: user.status, profile: user.profile });
        return;
      }
      match = /^\/api\/v1\/users\/([^/]+)\/lifecycle\/deactivate$/.exec(apiPath);
      if (request.method === 'POST' && match) {
        const user = findUser(decodeURIComponent(match[1]));
        if (!user) { sendJson(response, 404, { errorCode: 'E0000007' }); return; }
        if (!stub.deactivateNoop) user.status = 'DEPROVISIONED';
        if (stub.oversizeAfterWrite) stub.oversizeNextUserGet = true;
        if (stub.wrongReadbackAfterWrite) stub.nextUserGetWrong = { ...stub.wrongReadbackAfterWrite };
        sendEmpty(response, 204);
        return;
      }
      match = /^\/api\/v1\/groups\/([^/]+)\/users\/([^/]+)$/.exec(apiPath);
      if (match && (request.method === 'PUT' || request.method === 'DELETE')) {
        const groupId = decodeURIComponent(match[1]);
        const user = findUser(decodeURIComponent(match[2]));
        if (groupId !== stub.groupId || !user) {
          sendJson(response, 404, { errorCode: 'E0000007' });
          return;
        }
        if (request.method === 'PUT') {
          if (stub.failGroupPut > 0) {
            stub.failGroupPut -= 1;
            sendJson(response, 500, { errorCode: 'E0000000' });
            return;
          }
          user.groups.add(groupId);
          if (stub.hangAfterGroupPut) {
            stub.hangAfterGroupPut = false;
            stub.hangNextUserGet = true;
          }
          if (stub.afterGroupPut) {
            const hook = stub.afterGroupPut;
            stub.afterGroupPut = null;
            await hook();
          }
          if (stub.oversizeAfterWrite) stub.oversizeNextUserGet = true;
          if (stub.wrongReadbackAfterWrite) stub.nextUserGetWrong = { ...stub.wrongReadbackAfterWrite };
          sendEmpty(response, 204);
          return;
        }
        if (!user.groups.has(groupId)) {
          sendJson(response, 404, { errorCode: 'E0000007' });
          return;
        }
        if (!stub.keepGroupOnDelete) user.groups.delete(groupId);
        if (stub.oversizeAfterWrite) stub.oversizeNextUserGet = true;
        if (stub.wrongReadbackAfterWrite) stub.nextUserGetWrong = { ...stub.wrongReadbackAfterWrite };
        sendEmpty(response, 204);
        return;
      }
      sendJson(response, 404, { errorCode: 'E0000007' });
    } catch (error) {
      try { sendJson(response, 500, { error: String(error?.message ?? error) }); } catch { /* closed */ }
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  stub.origin = `http://127.0.0.1:${server.address().port}`;
  stub.baseUrl = stub.origin;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve()));
  });
  return stub;
}

function oktaProvisioningConfig(okta, overrides = {}) {
  return {
    baseUrl: okta.baseUrl,
    apiToken: API_TOKEN,
    contractorGroupId: GROUP_ID,
    loginDomain: LOGIN_DOMAIN,
    activateOnCreate: true,
    timeoutMs: 1500,
    ...overrides,
  };
}

async function setup(t, options = {}) {
  const oidc = await startOidcStub(t);
  const okta = await startOktaStub(t);
  const app = await site(t, 'alpha', {
    mode: 'locked',
    oidc: {
      provider: 'okta',
      issuer: oidc.issuer,
      clientId: oidc.clientId,
      clientSecret: oidc.clientSecret,
      requireMfa: false,
      requireVerifiedEmail: false,
    },
    approvers: ['manager'],
    oktaProvisioning: oktaProvisioningConfig(okta, options.oktaOverrides ?? {}),
  });
  await app.db.batch([
    ['admin', 'sub-admin'],
    ['requester', 'sub-requester'],
    ['manager', 'sub-manager'],
    ['platform-agent', 'sub-platform'],
  ].map(([id, subject]) => app.db.prepare(
    'UPDATE users SET issuer=?, subject=? WHERE id=?').bind(oidc.issuer, subject, id)));
  const admin = await loginAsSubject(app, oidc, 'sub-admin');
  const requester = await loginAsSubject(app, oidc, 'sub-requester');
  const manager = await loginAsSubject(app, oidc, 'sub-manager');
  const platform = await loginAsSubject(app, oidc, 'sub-platform');
  await publishContractors((path, body, method = 'POST') =>
    app.call(path, admin, body, method).then(ok), { identity: true });
  const issue = (target, extra = {}) => ({
    itemId: 'contract-start', revision: 1,
    answers: {
      subject: 'Sato Taro', dept: '開発', supervisor: 'Synthetic',
      start: '2028-01-01', end: '2028-06-30', pesv: true, target, ...extra,
    },
  });
  const disable = (target, extra = {}) => ({
    itemId: 'contract-end', revision: 1,
    answers: { subject: 'Sato Taro', target, end: '2028-12-31', reason: 'End', ...extra },
  });
  const plan = async body => {
    const { targetId } = await ok(await app.call('requests', requester, body));
    const requestPath = 'requests/' + targetId;
    await ok(await app.call(requestPath + '/decision', manager, { decision: 'approve', version: 1 }));
    await ok(await app.call(requestPath + '/decision', platform, { decision: 'approve', version: 2 }));
    const detail = await ok(await app.call(requestPath, requester));
    const ticketId = detail.request.ticket.id;
    return { requestId: targetId, ticketId, path: 'tickets/' + ticketId };
  };
  const ticket = async path => ok(await app.call(path, platform));
  const job = async (path, actor = platform) => (await ok(await app.call(path, actor))).ticket.contractJob;
  const run = (path, version, mode = 'execute', extra = {}, key = crypto.randomUUID()) =>
    app.call(path + '/contract-work', platform, { version, mode, ...extra }, 'POST', key);
  const close = async path => {
    const { ticket: current } = await ok(await app.call(path, platform));
    return app.call(path, platform, {
      version: current.version, status: 'resolved', category: current.category,
      impact: current.impact, urgency: current.urgency,
      groupId: 'platform', assigneeId: 'platform-agent', tags: '',
    }, 'PATCH');
  };
  const cache = target => app.db.prepare(
    'SELECT active,contractor_group,version,last_ticket FROM surf_mock_accounts WHERE external_id=?'
  ).bind(target).first();
  return {
    app, oidc, okta, admin, requester, manager, platform,
    issue, disable, plan, ticket, job, run, close, cache,
  };
}

const startScript = fileURLToPath(new URL('../local/start.mjs', import.meta.url));
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

test('companyOptions validates and normalizes oktaProvisioning settings', () => {
  const valid = companyOptions({
    id: 'alpha', mode: 'locked',
    oktaProvisioning: {
      baseUrl: 'https://dev-000000.okta.com/',
      apiToken: 'a'.repeat(16),
      contractorGroupId: '00g_Group-1',
      loginDomain: 'Contractors.Example.TEST',
    },
  });
  assert.deepEqual(valid.oktaProvisioning, {
    baseUrl: 'https://dev-000000.okta.com',
    apiToken: 'a'.repeat(16),
    contractorGroupId: '00g_Group-1',
    loginDomain: 'contractors.example.test',
    activateOnCreate: true,
    timeoutMs: 5000,
  });
  const loopback = companyOptions({
    id: 'alpha', mode: 'demo',
    oktaProvisioning: {
      baseUrl: 'http://localhost:8700/',
      apiToken: 'b'.repeat(512),
      contractorGroupId: '00g',
      loginDomain: 'contractors.example.test',
      activateOnCreate: false,
      timeoutMs: 15000,
    },
  });
  assert.deepEqual(loopback.oktaProvisioning, {
    baseUrl: 'http://localhost:8700',
    apiToken: 'b'.repeat(512),
    contractorGroupId: '00g',
    loginDomain: 'contractors.example.test',
    activateOnCreate: false,
    timeoutMs: 15000,
  });
  assert.equal(companyOptions({
    id: 'alpha', mode: 'locked',
    oktaProvisioning: {
      baseUrl: 'http://127.0.0.1:9000',
      apiToken: 'c'.repeat(16),
      contractorGroupId: '00g',
      loginDomain: 'a.example.test',
      timeoutMs: 1000,
    },
  }).oktaProvisioning.timeoutMs, 1000);
  assert.equal(companyOptions({ id: 'alpha' }).oktaProvisioning, undefined);

  const base = {
    baseUrl: 'https://dev.example.test',
    apiToken: 'a'.repeat(16),
    contractorGroupId: '00g-contractors',
    loginDomain: 'contractors.example.test',
  };
  const bad = [
    null, [], 'x', {},
    { ...base, extra: true },
    { ...base, baseUrl: 'http://dev.example.test' },
    { ...base, baseUrl: 'http://127.0.0.1' },
    { ...base, baseUrl: 'http://localhost:0' },
    { ...base, baseUrl: 'http://localhost:65536' },
    { ...base, baseUrl: 'https://user:pass@dev.example.test' },
    { ...base, baseUrl: 'https://dev.example.test?x=1' },
    { ...base, baseUrl: 'https://dev.example.test#x' },
    { ...base, baseUrl: 'https://dev.example.test/a b' },
    { ...base, baseUrl: 'https://dev-1.okta.com/oauth2/default' },
    { ...base, baseUrl: 'https://dev.example.test/oauth2/default/' },
    { ...base, baseUrl: 'http://localhost:8700/okta' },
    { ...base, baseUrl: 'https://' + 'a'.repeat(490) + '.example.test' },
    { ...base, baseUrl: 'javascript:alert(1)' },
    { ...base, apiToken: 'a'.repeat(15) },
    { ...base, apiToken: 'a'.repeat(513) },
    { ...base, apiToken: 'a'.repeat(16) + ' ' },
    { ...base, apiToken: 'a'.repeat(16) + '\n' },
    { ...base, apiToken: 1234567890123456 },
    { ...base, contractorGroupId: '' },
    { ...base, contractorGroupId: 'bad/group' },
    { ...base, contractorGroupId: 'g'.repeat(65) },
    { ...base, loginDomain: 'localhost' },
    { ...base, loginDomain: '-bad.example.test' },
    { ...base, loginDomain: 'bad-.example.test' },
    { ...base, loginDomain: 'bad..example.test' },
    { ...base, loginDomain: 'a'.repeat(250) + '.test' },
    { ...base, loginDomain: 123 },
    { ...base, activateOnCreate: 'yes' },
    { ...base, timeoutMs: 999 },
    { ...base, timeoutMs: 15001 },
    { ...base, timeoutMs: 1500.5 },
    { ...base, timeoutMs: '5000' },
  ];
  for (const input of bad) {
    assert.throws(
      () => companyOptions({ id: 'alpha', mode: 'locked', oktaProvisioning: input }),
      /Invalid SURF Okta provisioning settings/,
    );
  }
});

test('start.mjs rejects SURF_OKTA_PROVISIONING without SURF_COMPANY_ID', async t => {
  const dir = await temporary(t);
  const env = {
    ...process.env,
    SURF_ENVIRONMENT: 'development',
    SURF_PORT: '0',
    SURF_PERSIST: dir,
    SURF_OKTA_PROVISIONING: JSON.stringify({
      baseUrl: 'https://dev.example.test',
      apiToken: 'a'.repeat(16),
      contractorGroupId: '00g-contractors',
      loginDomain: 'contractors.example.test',
    }),
  };
  for (const key of ['SURF_COMPANY_ID', 'SURF_COMPANY_MODE', 'SURF_OIDC', 'SURF_SCIM', 'SURF_INTAKE']) {
    delete env[key];
  }
  const child = spawn(process.execPath, [startScript], {
    cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exited = new Promise(resolve => child.once('exit', code => resolve(code)));
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
  const code = await exited;
  clearTimeout(timer);
  assert.notEqual(code, 0);
  assert.match(stderr, /SURF_COMPANY_ID is required for company settings/);
});

test('locked OIDC company issues and disables contractor IDs through the Okta Management API', async t => {
  const f = await setup(t);
  const target = 'contractor-01';
  const issued = await f.plan(f.issue(target));
  const issueJob = await f.job(issued.path);
  assert.equal(issueJob.provider, 'okta');
  assert.equal(issueJob.status, 'ready');
  assert.equal(issueJob.result, 'pending');
  assert.equal((await f.job(issued.path, f.requester)), undefined);

  const callsBefore = f.okta.calls.length;
  await ok(await f.run(issued.path, 1));
  const calls = f.okta.calls.slice(callsBefore);
  for (const call of calls) assert.equal(call.authorization, `SSWS ${API_TOKEN}`);
  assert.deepEqual(calls.map(call => `${call.method} ${call.path}${call.search}`), [
    `GET /api/v1/users/${target}@${LOGIN_DOMAIN}`,
    'POST /api/v1/users?activate=true',
    `PUT /api/v1/groups/${GROUP_ID}/users/okta-user-1`,
    `GET /api/v1/users/${target}@${LOGIN_DOMAIN}`,
    'GET /api/v1/users/okta-user-1/groups',
  ]);
  assert.equal(calls[1].contentType, 'application/json');
  assert.deepEqual(calls[1].body, {
    profile: {
      firstName: 'Sato', lastName: 'Taro',
      email: `${target}@${LOGIN_DOMAIN}`, login: `${target}@${LOGIN_DOMAIN}`,
      department: '開発',
    },
  });
  const verifiedIssue = await f.job(issued.path);
  assert.equal(verifiedIssue.status, 'verified');
  assert.equal(verifiedIssue.result, 'confirmed');
  const ticketNumber = (await f.ticket(issued.path)).ticket.number;
  assert.deepEqual(await f.cache(target), {
    active: 1, contractor_group: 1, version: 1, last_ticket: ticketNumber,
  });
  assert.equal((await f.close(issued.path)).status, 200);

  const disabled = await f.plan(f.disable(target));
  assert.equal((await f.job(disabled.path)).provider, 'okta');
  const beforeDisable = f.okta.calls.length;
  await ok(await f.run(disabled.path, 1));
  const disableCalls = f.okta.calls.slice(beforeDisable);
  for (const call of disableCalls) assert.equal(call.authorization, `SSWS ${API_TOKEN}`);
  assert.deepEqual(disableCalls.map(call => `${call.method} ${call.path}`), [
    `GET /api/v1/users/${target}@${LOGIN_DOMAIN}`,
    'GET /api/v1/users/okta-user-1/groups',
    `DELETE /api/v1/groups/${GROUP_ID}/users/okta-user-1`,
    'POST /api/v1/users/okta-user-1/lifecycle/deactivate',
    `GET /api/v1/users/${target}@${LOGIN_DOMAIN}`,
    'GET /api/v1/users/okta-user-1/groups',
  ]);
  const verifiedDisable = await f.job(disabled.path);
  assert.equal(verifiedDisable.status, 'verified');
  assert.equal(verifiedDisable.result, 'confirmed');
  const disableNumber = (await f.ticket(disabled.path)).ticket.number;
  assert.deepEqual(await f.cache(target), {
    active: 0, contractor_group: 0, version: 2, last_ticket: disableNumber,
  });
  assert.equal((await f.close(disabled.path)).status, 200);
});

test('execute verifies an already active grouped Okta account without provider writes', async t => {
  const f = await setup(t);
  const target = 'already-active';
  f.okta.seedUser({ login: `${target}@${LOGIN_DOMAIN}`, status: 'ACTIVE', inGroup: true });
  const planned = await f.plan(f.issue(target));
  const before = f.okta.calls.length;
  await ok(await f.run(planned.path, 1));
  const calls = f.okta.calls.slice(before);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.method === 'GET'));
  const job = await f.job(planned.path);
  assert.equal(job.status, 'verified');
  assert.equal(job.result, 'matched');
  const number = (await f.ticket(planned.path)).ticket.number;
  assert.deepEqual(await f.cache(target), {
    active: 1, contractor_group: 1, version: 1, last_ticket: number,
  });
});

test('partial issue failure notifies platform, reconciles read-only and completes manually without duplicating the user', async t => {
  const f = await setup(t);
  const target = 'partial-1';
  f.okta.failGroupPut = 1;
  const planned = await f.plan(f.issue(target));
  await ok(await f.run(planned.path, 1));
  const partial = await f.job(planned.path);
  assert.equal(partial.status, 'check');
  assert.equal(partial.result, 'group_pending');
  assert.equal((await f.close(planned.path)).status, 409);
  const number = (await f.ticket(planned.path)).ticket.number;
  assert.deepEqual(await f.cache(target), {
    active: 1, contractor_group: 0, version: 1, last_ticket: number,
  });

  await ok(await f.app.call('deliveries/process', f.admin, { automatic: true }));
  const sent = (await f.app.db.prepare(`SELECT DISTINCT m.recipient_user_id FROM delivery_sink d
    JOIN delivery_messages m ON d.message_id=m.id WHERE m.event_id LIKE 'contract-alert:%'`).all()).results;
  assert.ok(sent.some(entry => entry.recipient_user_id === 'platform-agent'));
  assert.ok(!sent.some(entry => entry.recipient_user_id === 'requester'));

  assert.equal((await f.run(planned.path, 2, 'manual', { reason: 'premature' })).status, 409);
  const beforeReconcile = f.okta.calls.length;
  await ok(await f.run(planned.path, 2, 'reconcile'));
  const reconcileCalls = f.okta.calls.slice(beforeReconcile);
  assert.ok(reconcileCalls.length >= 2);
  assert.ok(reconcileCalls.every(call => call.method === 'GET'));
  const reconciled = await f.job(planned.path);
  assert.equal(reconciled.status, 'ready');
  assert.equal(reconciled.result, 'retry');
  assert.equal(reconciled.provider, 'okta');

  assert.equal((await f.run(planned.path, 3, 'manual')).status, 400);
  await ok(await f.run(planned.path, 3, 'manual', { reason: 'Synthetic operator check' }));
  const completed = await f.job(planned.path);
  assert.equal(completed.status, 'verified');
  assert.equal(completed.result, 'manual_match');
  assert.equal(f.okta.users.size, 1);
  assert.equal(f.okta.calls.filter(call => call.method === 'POST' && call.path === '/api/v1/users').length, 1);
  assert.equal(f.okta.calls.filter(call => call.method === 'PUT').length, 2);
  assert.deepEqual(await f.cache(target), {
    active: 1, contractor_group: 1, version: 3, last_ticket: number,
  });
  assert.equal((await f.close(planned.path)).status, 200);
});

test('lost read-back response stays unknown and read-only reconcile matches the completed Okta state', async t => {
  const f = await setup(t, { oktaOverrides: { timeoutMs: 1000 } });
  const target = 'lost-1';
  f.okta.hangAfterGroupPut = true;
  const planned = await f.plan(f.issue(target));
  await ok(await f.run(planned.path, 1));
  const unknown = await f.job(planned.path);
  assert.equal(unknown.status, 'check');
  assert.equal(unknown.result, 'unknown');
  const user = [...f.okta.users.values()][0];
  assert.equal(user.status, 'ACTIVE');
  assert.ok(user.groups.has(GROUP_ID));
  assert.equal(await f.cache(target), null);

  const beforeReconcile = f.okta.calls.length;
  await ok(await f.run(planned.path, 2, 'reconcile'));
  const reconcileCalls = f.okta.calls.slice(beforeReconcile);
  assert.ok(reconcileCalls.every(call => call.method === 'GET'));
  const matched = await f.job(planned.path);
  assert.equal(matched.status, 'verified');
  assert.equal(matched.result, 'matched');
  const number = (await f.ticket(planned.path)).ticket.number;
  assert.deepEqual(await f.cache(target), {
    active: 1, contractor_group: 1, version: 1, last_ticket: number,
  });
});

test('unreachable Okta responses do not write state or leak the SSWS token', async t => {
  const f = await setup(t);
  for (const fault of [503, 429, 401, 'redirect']) {
    const target = `unreach-${fault}`;
    const planned = await f.plan(f.issue(target));
    f.okta.userGetStatus = fault;
    const before = f.okta.calls.length;
    const response = await f.run(planned.path, 1);
    const text = await response.text();
    assert.equal(response.status, 200, text);
    assert.ok(!text.includes(API_TOKEN));
    assert.ok(JSON.parse(text).targetId);
    const job = await f.job(planned.path);
    assert.equal(job.status, 'check');
    assert.equal(job.result, 'unreachable');
    const calls = f.okta.calls.slice(before);
    assert.ok(calls.length >= 1);
    if (fault === 'redirect') {
      assert.equal(calls.length, 1, 'redirect refusal must not resend the request');
    }
    assert.ok(calls.every(call => call.method === 'GET'));
    assert.ok(calls.every(call => call.authorization === `SSWS ${API_TOKEN}`));
    f.okta.userGetStatus = null;
  }
  const checks = [
    ['operations', 'detail'],
    ['delivery_events', 'payload'],
    ['access_events', 'reason_code'],
    ['access_events', 'correlation_id'],
  ];
  for (const [table, column] of checks) {
    const row = await f.app.db.prepare(
      `SELECT count(*) AS n FROM ${table} WHERE ${column} LIKE ?`
    ).bind(`%${API_TOKEN}%`).first();
    assert.equal(row.n, 0, `${table}.${column}`);
  }
  assert.equal(await f.app.db.prepare(
    "SELECT count(*) AS n FROM surf_mock_accounts WHERE external_id LIKE 'unreach-%'"
  ).first('n'), 0);
});

test('DEPROVISIONED and SUSPENDED accounts with group membership are never treated as active', async t => {
  const f = await setup(t);
  const depTarget = 'deprovisioned-grouped';
  const depUser = f.okta.seedUser({
    login: `${depTarget}@${LOGIN_DOMAIN}`, status: 'DEPROVISIONED', inGroup: true,
  });
  const depIssue = await f.plan(f.issue(depTarget));
  const beforeIssue = f.okta.calls.length;
  await ok(await f.run(depIssue.path, 1));
  const depIssueJob = await f.job(depIssue.path);
  assert.equal(depIssueJob.status, 'manual');
  assert.equal(depIssueJob.result, 'disabled');
  const issueCalls = f.okta.calls.slice(beforeIssue);
  assert.ok(issueCalls.every(call => call.method === 'GET'));
  assert.ok(depUser.groups.has(GROUP_ID));

  const depDisable = await f.plan(f.disable(depTarget));
  const beforeDisable = f.okta.calls.length;
  await ok(await f.run(depDisable.path, 1));
  const depDisableJob = await f.job(depDisable.path);
  assert.equal(depDisableJob.status, 'verified');
  assert.equal(depDisableJob.result, 'confirmed');
  const disableCalls = f.okta.calls.slice(beforeDisable);
  assert.deepEqual(disableCalls.map(call => `${call.method} ${call.path}`), [
    `GET /api/v1/users/${depTarget}@${LOGIN_DOMAIN}`,
    `GET /api/v1/users/${depUser.id}/groups`,
    `DELETE /api/v1/groups/${GROUP_ID}/users/${depUser.id}`,
    `GET /api/v1/users/${depTarget}@${LOGIN_DOMAIN}`,
    `GET /api/v1/users/${depUser.id}/groups`,
  ]);
  assert.equal(disableCalls.some(call => call.path.endsWith('/lifecycle/deactivate')), false);
  assert.equal(depUser.groups.has(GROUP_ID), false);
  assert.equal(depUser.status, 'DEPROVISIONED');
  const depNumber = (await f.ticket(depDisable.path)).ticket.number;
  assert.deepEqual(await f.cache(depTarget), {
    active: 0, contractor_group: 0, version: 1, last_ticket: depNumber,
  });
  assert.equal((await f.close(depDisable.path)).status, 200);

  const suspTarget = 'suspended-grouped';
  const suspUser = f.okta.seedUser({
    login: `${suspTarget}@${LOGIN_DOMAIN}`, status: 'SUSPENDED', inGroup: true,
  });
  const suspIssue = await f.plan(f.issue(suspTarget));
  const beforeSuspIssue = f.okta.calls.length;
  await ok(await f.run(suspIssue.path, 1));
  const suspIssueJob = await f.job(suspIssue.path);
  assert.equal(suspIssueJob.status, 'manual');
  assert.equal(suspIssueJob.result, 'disabled');
  const suspIssueCalls = f.okta.calls.slice(beforeSuspIssue);
  assert.ok(suspIssueCalls.every(call => call.method === 'GET'));
  assert.ok(suspUser.groups.has(GROUP_ID));

  const suspDisable = await f.plan(f.disable(suspTarget));
  const beforeSuspDisable = f.okta.calls.length;
  await ok(await f.run(suspDisable.path, 1));
  const suspDisableJob = await f.job(suspDisable.path);
  assert.equal(suspDisableJob.status, 'verified');
  assert.equal(suspDisableJob.result, 'confirmed');
  const suspDisableCalls = f.okta.calls.slice(beforeSuspDisable);
  assert.deepEqual(suspDisableCalls.map(call => call.method), [
    'GET', 'GET', 'DELETE', 'POST', 'GET', 'GET',
  ]);
  assert.equal(suspUser.status, 'DEPROVISIONED');
  assert.equal(suspUser.groups.has(GROUP_ID), false);
});

test('disabled issue, missing disable target and simulated fault flags are protected', async t => {
  const f = await setup(t);
  const disabledTarget = 'disabled-1';
  f.okta.seedUser({ login: `${disabledTarget}@${LOGIN_DOMAIN}`, status: 'DEPROVISIONED', inGroup: false });
  const disabledPlan = await f.plan(f.issue(disabledTarget));
  const beforeDisabled = f.okta.calls.length;
  await ok(await f.run(disabledPlan.path, 1));
  const disabledJob = await f.job(disabledPlan.path);
  assert.equal(disabledJob.status, 'manual');
  assert.equal(disabledJob.result, 'disabled');
  assert.ok(f.okta.calls.slice(beforeDisabled).every(call => call.method === 'GET'));
  assert.deepEqual(await f.cache(disabledTarget), {
    active: 0, contractor_group: 0, version: 1, last_ticket: 0,
  });

  const missingTarget = 'missing-1';
  await f.app.db.prepare(`INSERT INTO surf_mock_accounts
    (external_id,active,contractor_group,version,last_ticket) VALUES (?,?,?,?,?)`)
    .bind(missingTarget, 1, 1, 1, 0).run();
  const missingPlan = await f.plan(f.disable(missingTarget));
  const beforeMissing = f.okta.calls.length;
  await ok(await f.run(missingPlan.path, 1));
  const missingJob = await f.job(missingPlan.path);
  assert.equal(missingJob.status, 'manual');
  assert.equal(missingJob.result, 'missing');
  assert.deepEqual(f.okta.calls.slice(beforeMissing).map(call => call.method), ['GET']);
  assert.equal(await f.cache(missingTarget), null);

  const faultPlan = await f.plan(f.issue('fault-1'));
  const beforeFault = f.okta.calls.length;
  const rejected = await f.run(faultPlan.path, 1, 'execute', { fault: 'lost' });
  assert.equal(rejected.status, 400);
  const rejectedBody = await rejected.json();
  assert.equal(rejectedBody.code, 'INVALID_INPUT');
  assert.equal(rejectedBody.message, '処理条件を確認してください。');
  assert.equal(f.okta.calls.length, beforeFault);
  const faultJob = await f.job(faultPlan.path);
  assert.equal(faultJob.status, 'ready');
  assert.equal(faultJob.result, 'pending');
});

test('disable verifies only truly DEPROVISIONED accounts without group membership', async t => {
  const f = await setup(t);
  f.okta.deactivateNoop = true;
  f.okta.keepGroupOnDelete = true;
  for (const status of ['DEPROVISIONED', 'SUSPENDED', 'LOCKED_OUT', 'STAGED']) {
    const target = `stuck-${status.toLowerCase()}`;
    const user = f.okta.seedUser({
      login: `${target}@${LOGIN_DOMAIN}`, status, inGroup: true,
    });
    const planned = await f.plan(f.disable(target));
    await ok(await f.run(planned.path, 1));
    const job = await f.job(planned.path);
    assert.equal(job.status, 'check', status);
    assert.equal(job.result, 'unknown', status);
    assert.ok(user.groups.has(GROUP_ID), status);
    if (status !== 'DEPROVISIONED') assert.equal(user.status, status);
    assert.equal((await f.close(planned.path)).status, 409);
  }
  f.okta.deactivateNoop = false;
  f.okta.keepGroupOnDelete = false;
  const target = 'truly-disabled';
  f.okta.seedUser({ login: `${target}@${LOGIN_DOMAIN}`, status: 'DEPROVISIONED', inGroup: false });
  const planned = await f.plan(f.disable(target));
  const before = f.okta.calls.length;
  await ok(await f.run(planned.path, 1));
  const job = await f.job(planned.path);
  assert.equal(job.status, 'verified');
  assert.equal(job.result, 'matched');
  const calls = f.okta.calls.slice(before);
  assert.deepEqual(calls.map(call => call.method), ['GET', 'GET']);
});

test('post-write readback with a different Okta user ID is never verified', async t => {
  const f = await setup(t);
  f.okta.wrongReadbackAfterWrite = { id: 'okta-other-id', status: 'ACTIVE', inGroup: true };
  const issueTarget = 'wrong-id-issue';
  const issue = await f.plan(f.issue(issueTarget));
  await ok(await f.run(issue.path, 1));
  const issueJob = await f.job(issue.path);
  assert.equal(issueJob.status, 'check');
  assert.equal(issueJob.result, 'unknown');
  assert.equal(await f.cache(issueTarget), null);
  const created = [...f.okta.users.values()].find(user => user.login === `${issueTarget}@${LOGIN_DOMAIN}`);
  assert.ok(created);
  assert.ok(created.groups.has(GROUP_ID));

  f.okta.wrongReadbackAfterWrite = { id: 'okta-other-id', status: 'DEPROVISIONED', inGroup: false };
  const disableTarget = 'wrong-id-disable';
  const seeded = f.okta.seedUser({
    login: `${disableTarget}@${LOGIN_DOMAIN}`, id: 'okta-real-disable',
    status: 'ACTIVE', inGroup: true,
  });
  const disable = await f.plan(f.disable(disableTarget));
  await ok(await f.run(disable.path, 1));
  const disableJob = await f.job(disable.path);
  assert.equal(disableJob.status, 'check');
  assert.equal(disableJob.result, 'unknown');
  assert.equal(seeded.status, 'DEPROVISIONED');
  assert.equal(seeded.groups.has(GROUP_ID), false);
  assert.equal(await f.cache(disableTarget), null);
});

test('persistent target locks prevent concurrent Okta writes and stale disable after an unconfirmed issue', async t => {
  const f = await setup(t, { oktaOverrides: { timeoutMs: 1500 } });
  const target = 'concurrent-1';
  f.okta.delayPostUsers = 500;
  const planned = await f.plan(f.issue(target));
  const responses = await Promise.all([f.run(planned.path, 1), f.run(planned.path, 1)]);
  const results = await Promise.all(responses.map(async response => ({
    status: response.status, body: await response.json().catch(() => null),
  })));
  assert.deepEqual(results.map(entry => entry.status).sort(), [200, 409]);
  const completed = await f.job(planned.path);
  assert.equal(completed.status, 'verified');
  assert.equal(completed.result, 'confirmed');
  assert.equal(f.okta.calls.filter(call => call.method === 'POST' && call.path === '/api/v1/users').length, 1);
  assert.equal(f.okta.calls.filter(call => call.method === 'PUT').length, 1);
  assert.equal(await f.app.db.prepare('SELECT count(*) AS n FROM surf_contract_locks').first('n'), 0);

  f.okta.delayPostUsers = 0;
  const parallelTarget = 'parallel-1';
  const oldDisable = await f.plan(f.disable(parallelTarget));
  const currentIssue = await f.plan(f.issue(parallelTarget));
  f.okta.hangAfterGroupPut = true;
  const callsBeforeCurrent = f.okta.calls.length;
  const login = `${parallelTarget}@${LOGIN_DOMAIN}`;
  const currentPromise = f.run(currentIssue.path, 1);
  const deadline = Date.now() + 5000;
  let readbackSeen = false;
  while (Date.now() < deadline) {
    const userGets = f.okta.calls.slice(callsBeforeCurrent)
      .filter(call => call.method === 'GET' && call.path === `/api/v1/users/${login}`).length;
    if (userGets >= 2) { readbackSeen = true; break; }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(readbackSeen, 'current issue readback did not start');
  const callsBeforeOldConflict = f.okta.calls.length;
  const oldConflict = await f.run(oldDisable.path, 1);
  assert.equal(oldConflict.status, 409);
  assert.equal(f.okta.calls.length, callsBeforeOldConflict);
  const currentResponse = await currentPromise;
  assert.equal(currentResponse.status, 200);
  const currentCalls = f.okta.calls.slice(callsBeforeCurrent);
  assert.equal(currentCalls.filter(call => call.method === 'POST' && call.path === '/api/v1/users').length, 1);
  assert.equal(currentCalls.filter(call => call.method === 'PUT').length, 1);
  const currentJob = await f.job(currentIssue.path);
  assert.equal(currentJob.status, 'check');
  assert.equal(currentJob.result, 'unknown');
  assert.equal(await f.cache(parallelTarget), null);

  const callsBeforeSuperseded = f.okta.calls.length;
  const supersededResponse = await f.run(oldDisable.path, 1);
  assert.equal(supersededResponse.status, 200);
  const oldJob = await f.job(oldDisable.path);
  assert.equal(oldJob.status, 'manual');
  assert.equal(oldJob.result, 'superseded');
  assert.equal(f.okta.calls.length, callsBeforeSuperseded);
  assert.equal(await f.app.db.prepare('SELECT count(*) AS n FROM surf_contract_locks').first('n'), 0);
});

test('POST and PUT redirect refusals and oversized responses fail safely with one request', async t => {
  const f = await setup(t);
  f.okta.shouldRedirect = (method, path) => method === 'POST' && path === '/api/v1/users';
  const redirectPost = await f.plan(f.issue('redirect-post'));
  const beforePost = f.okta.calls.length;
  await ok(await f.run(redirectPost.path, 1));
  const redirectPostJob = await f.job(redirectPost.path);
  assert.equal(redirectPostJob.status, 'check');
  assert.equal(redirectPostJob.result, 'unreachable');
  const postCalls = f.okta.calls.slice(beforePost);
  assert.equal(postCalls.filter(call => call.method === 'POST' && call.path === '/api/v1/users').length, 1);
  f.okta.shouldRedirect = null;

  f.okta.shouldOversize = (method, path) => method === 'POST' && path === '/api/v1/users';
  const oversizePost = await f.plan(f.issue('oversize-post'));
  const beforeOversizePost = f.okta.calls.length;
  await ok(await f.run(oversizePost.path, 1));
  const oversizePostJob = await f.job(oversizePost.path);
  assert.equal(oversizePostJob.status, 'check');
  assert.equal(oversizePostJob.result, 'unreachable');
  const oversizePostCalls = f.okta.calls.slice(beforeOversizePost);
  assert.equal(oversizePostCalls.filter(call => call.method === 'POST').length, 1);
  f.okta.shouldOversize = null;

  f.okta.shouldRedirect = (method, path) =>
    method === 'PUT' && path.startsWith('/api/v1/groups/');
  const redirectPut = await f.plan(f.issue('redirect-put'));
  const beforePut = f.okta.calls.length;
  await ok(await f.run(redirectPut.path, 1));
  const redirectPutJob = await f.job(redirectPut.path);
  assert.equal(redirectPutJob.status, 'check');
  assert.equal(redirectPutJob.result, 'unknown');
  const putCalls = f.okta.calls.slice(beforePut);
  assert.equal(putCalls.filter(call => call.method === 'PUT').length, 1);
  const redirectPutUser = [...f.okta.users.values()]
    .find(user => user.login === `redirect-put@${LOGIN_DOMAIN}`);
  assert.ok(redirectPutUser);
  assert.equal(redirectPutUser.groups.has(GROUP_ID), false);
  f.okta.shouldRedirect = null;

  f.okta.shouldOversize = (method, path) =>
    method === 'PUT' && path.startsWith('/api/v1/groups/');
  const oversizePut = await f.plan(f.issue('oversize-put'));
  const beforeOversizePut = f.okta.calls.length;
  await ok(await f.run(oversizePut.path, 1));
  const oversizePutJob = await f.job(oversizePut.path);
  assert.equal(oversizePutJob.status, 'check');
  assert.equal(oversizePutJob.result, 'unknown');
  const oversizePutCalls = f.okta.calls.slice(beforeOversizePut);
  assert.equal(oversizePutCalls.filter(call => call.method === 'PUT').length, 1);
  f.okta.shouldOversize = null;

  f.okta.oversizeNextUserGet = true;
  const preOversize = await f.plan(f.issue('pre-oversize'));
  const beforePreOversize = f.okta.calls.length;
  await ok(await f.run(preOversize.path, 1));
  const preOversizeJob = await f.job(preOversize.path);
  assert.equal(preOversizeJob.status, 'check');
  assert.equal(preOversizeJob.result, 'unreachable');
  assert.equal(f.okta.calls.slice(beforePreOversize).filter(call => call.method === 'GET').length, 1);

  f.okta.oversizeAfterWrite = true;
  const readbackOversize = await f.plan(f.issue('readback-oversize'));
  await ok(await f.run(readbackOversize.path, 1));
  const readbackJob = await f.job(readbackOversize.path);
  assert.equal(readbackJob.status, 'check');
  assert.equal(readbackJob.result, 'unknown');
  assert.equal(await f.cache('readback-oversize'), null);
  f.okta.oversizeAfterWrite = false;
});

test('start.mjs keeps invalid JSON secret values out of stdout and stderr', async t => {
  const dir = await temporary(t);
  const secret = 'SECRET-OKTA-TOKEN-FRAGMENT-0123456789';
  const env = {
    ...process.env,
    SURF_ENVIRONMENT: 'development',
    SURF_COMPANY_ID: 'alpha',
    SURF_COMPANY_MODE: 'demo',
    SURF_PORT: '0',
    SURF_PERSIST: dir,
    SURF_OKTA_PROVISIONING: `{"baseUrl":"https://dev.example.test","apiToken":"${secret}`,
  };
  for (const key of ['SURF_OIDC', 'SURF_SCIM', 'SURF_INTAKE', 'SURF_REQUEST_DRAFTS',
    'SURF_CASE_CLIENTS', 'SURF_ENTRA_LINKS']) {
    delete env[key];
  }
  const child = spawn(process.execPath, [startScript], {
    cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exited = new Promise(resolve => child.once('exit', code => resolve(code)));
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
  const code = await exited;
  clearTimeout(timer);
  assert.notEqual(code, 0);
  assert.match(stderr, /Invalid SURF_OKTA_PROVISIONING JSON/);
  assert.ok(!stdout.includes(secret));
  assert.ok(!stderr.includes(secret));
});

test('persisted mock and rebased Okta jobs reject with 409 without calling Okta', async t => {
  async function localSessions(app) {
    return {
      admin: await app.login('admin'),
      requester: await app.login('requester'),
      manager: await app.login('manager'),
      platform: await app.login('platform-agent'),
    };
  }
  async function localPlan(app, sessions, issueBody) {
    const { targetId } = await ok(await app.call('requests', sessions.requester, issueBody));
    await ok(await app.call('requests/' + targetId + '/decision', sessions.manager,
      { decision: 'approve', version: 1 }));
    await ok(await app.call('requests/' + targetId + '/decision', sessions.platform,
      { decision: 'approve', version: 2 }));
    const detail = await ok(await app.call('requests/' + targetId, sessions.requester));
    return { requestId: targetId, path: 'tickets/' + detail.request.ticket.id };
  }
  const issueBody = target => ({
    itemId: 'contract-start', revision: 1,
    answers: {
      subject: 'Sato Taro', dept: '開発', supervisor: 'Synthetic',
      start: '2028-01-01', end: '2028-06-30', pesv: true, target,
    },
  });

  const dir1 = await temporary(t);
  const oktaAfter = await startOktaStub(t);
  let app = await site(t, 'alpha', {
    mode: 'demo', contractorDemo: true, approvers: ['manager'],
  }, dir1);
  let sessions = await localSessions(app);
  await publishContractors((path, body, method = 'POST') =>
    app.call(path, sessions.admin, body, method).then(ok), { identity: true });
  const kept = await localPlan(app, sessions, issueBody('legacy-mock-kept'));
  const legacy = await localPlan(app, sessions, issueBody('legacy-mock-missing'));
  const storedBinding = await app.db.prepare(
    'SELECT provider,binding FROM surf_contract_bindings WHERE ticket_id=?'
  ).bind(kept.path.split('/')[1]).first();
  assert.deepEqual(storedBinding, { provider: 'mock', binding: 'mock' });
  await app.db.prepare('DELETE FROM surf_contract_bindings WHERE ticket_id=?')
    .bind(legacy.path.split('/')[1]).run();
  await app.close();

  app = await site(t, 'alpha', {
    mode: 'demo', approvers: ['manager'],
    oktaProvisioning: oktaProvisioningConfig(oktaAfter),
  }, dir1);
  sessions = await localSessions(app);
  for (const ticket of [kept, legacy]) {
    const detail = await ok(await app.call(ticket.path, sessions.platform));
    assert.equal(detail.ticket.contractJob.provider, 'mock');
    const rejected = await app.call(ticket.path + '/contract-work', sessions.platform,
      { version: 1, mode: 'execute' }, 'POST', crypto.randomUUID());
    assert.equal(rejected.status, 409);
  }
  assert.equal(oktaAfter.calls.length, 0);
  await app.close();

  const dir2 = await temporary(t);
  const oktaBefore = await startOktaStub(t);
  const oktaChanged = await startOktaStub(t);
  app = await site(t, 'alpha', {
    mode: 'demo', approvers: ['manager'],
    oktaProvisioning: oktaProvisioningConfig(oktaBefore),
  }, dir2);
  sessions = await localSessions(app);
  await publishContractors((path, body, method = 'POST') =>
    app.call(path, sessions.admin, body, method).then(ok), { identity: true });
  const oldOkta = await localPlan(app, sessions, issueBody('okta-old'));
  assert.equal((await ok(await app.call(oldOkta.path, sessions.platform))).ticket.contractJob.provider, 'okta');
  await app.close();

  app = await site(t, 'alpha', {
    mode: 'demo', approvers: ['manager'],
    oktaProvisioning: oktaProvisioningConfig(oktaChanged, { contractorGroupId: '00g-rebound' }),
  }, dir2);
  sessions = await localSessions(app);
  const oldDetail = await ok(await app.call(oldOkta.path, sessions.platform));
  assert.equal(oldDetail.ticket.contractJob.provider, 'okta');
  const rebased = await app.call(oldOkta.path + '/contract-work', sessions.platform,
    { version: 1, mode: 'execute' }, 'POST', crypto.randomUUID());
  assert.equal(rebased.status, 409);
  assert.equal(oktaBefore.calls.length, 0);
  assert.equal(oktaChanged.calls.length, 0);
  await app.close();
});

test('overall deadline and lock TTL stay aligned and block competing tickets', async t => {
  const stub = await startOktaStub(t);
  const config = {
    baseUrl: stub.baseUrl,
    apiToken: API_TOKEN,
    contractorGroupId: GROUP_ID,
    loginDomain: LOGIN_DOMAIN,
    activateOnCreate: true,
    timeoutMs: 400,
  };
  const past = await executeOktaContractor(config, {
    externalId: 'deadline-past', kind: 'issue', number: 1, lastTicket: 0, cachedState: 'missing',
  }, 'execute', Date.now() - 1);
  assert.deepEqual(past, {
    before: 'missing', after: 'missing', status: 'check', result: 'unreachable',
  });
  assert.equal(stub.calls.length, 0);

  stub.seedUser({ login: `deadline-multi@${LOGIN_DOMAIN}`, status: 'ACTIVE', inGroup: false });
  stub.delayMs = 250;
  const started = Date.now();
  const outcome = await executeOktaContractor(config, {
    externalId: 'deadline-multi', kind: 'issue', number: 2, lastTicket: 0, cachedState: 'ungrouped',
  }, 'execute', Date.now() + 650);
  const elapsed = Date.now() - started;
  stub.delayMs = 0;
  assert.equal(outcome.status, 'check');
  assert.equal(outcome.result, 'unknown');
  assert.ok(elapsed >= 500 && elapsed < 2000, `deadline elapsed ${elapsed}`);
  assert.deepEqual(stub.calls.map(call => call.method), ['GET', 'GET', 'PUT']);

  const f = await setup(t, { oktaOverrides: { timeoutMs: 1000 } });
  const target = 'ttl-lock';
  const oldDisable = await f.plan(f.disable(target));
  const currentIssue = await f.plan(f.issue(target));
  f.okta.delayMs = 600;
  const currentPromise = f.run(currentIssue.path, 1);
  let lockRow = null;
  const deadlinePoll = Date.now() + 5000;
  while (Date.now() < deadlinePoll) {
    lockRow = await f.app.db.prepare(
      'SELECT expires_at FROM surf_contract_locks WHERE external_id=?'
    ).bind(target).first();
    if (lockRow) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(lockRow, 'lock row was not acquired');
  const remaining = lockRow.expires_at - Date.now();
  assert.ok(remaining > 10000 && remaining <= 11000, `lock TTL remaining ${remaining}`);
  f.okta.delayMs = 0;
  const conflict = await f.run(oldDisable.path, 1);
  assert.equal(conflict.status, 409);
  const currentResponse = await currentPromise;
  assert.equal(currentResponse.status, 200);
  const currentJob = await f.job(currentIssue.path);
  assert.equal(currentJob.status, 'verified');
  assert.equal(currentJob.result, 'confirmed');
  assert.equal(await f.app.db.prepare('SELECT count(*) AS n FROM surf_contract_locks').first('n'), 0);
  const order = await f.app.db.prepare(
    'SELECT last_ticket FROM surf_contract_order WHERE external_id=?'
  ).bind(target).first();
  const currentNumber = (await f.ticket(currentIssue.path)).ticket.number;
  assert.equal(order.last_ticket, currentNumber);
});

test('surf_contract_order keeps a newer manual missing disable ahead of an older issue', async t => {
  const f = await setup(t);
  const target = 'order-missing';
  await f.app.db.prepare(`INSERT INTO surf_mock_accounts
    (external_id,active,contractor_group,version,last_ticket) VALUES (?,?,?,?,?)`)
    .bind(target, 1, 1, 1, 0).run();
  assert.ok(await f.cache(target), 'initial cache row missing');
  const oldIssue = await f.plan(f.issue(target));
  const laterDisable = await f.plan(f.disable(target));

  f.okta.userGetStatus = 503;
  await ok(await f.run(laterDisable.path, 1));
  const checked = await f.job(laterDisable.path);
  assert.equal(checked.status, 'check');
  assert.equal(checked.result, 'unreachable');
  assert.ok(await f.cache(target), 'cache row should remain after pre-observation failure');
  const disableNumber = (await f.ticket(laterDisable.path)).ticket.number;
  const order = await f.app.db.prepare(
    'SELECT last_ticket FROM surf_contract_order WHERE external_id=?'
  ).bind(target).first();
  assert.equal(order.last_ticket, disableNumber);

  f.okta.userGetStatus = null;
  await ok(await f.run(laterDisable.path, 2, 'reconcile'));
  const disableJob = await f.job(laterDisable.path);
  assert.equal(disableJob.status, 'manual');
  assert.equal(disableJob.result, 'missing');
  assert.equal(await f.cache(target), null, 'cache row was not deleted on manual missing');

  const before = f.okta.calls.length;
  await ok(await f.run(oldIssue.path, 1));
  const issueJob = await f.job(oldIssue.path);
  assert.equal(issueJob.status, 'manual');
  assert.equal(issueJob.result, 'superseded');
  assert.equal(f.okta.calls.length, before);
  assert.equal(f.okta.calls.filter(call => call.method === 'POST' && call.path === '/api/v1/users').length, 0);
  assert.equal(f.okta.calls.filter(call => call.method === 'PUT').length, 0);
  assert.equal(await f.cache(target), null);
});

test('commit failure after Okta writes persists check state and requires reconciliation', async t => {
  const f = await setup(t);
  const target = 'commit-fail-1';
  const planned = await f.plan(f.issue(target));
  const ticketNumber = (await f.ticket(planned.path)).ticket.number;
  f.okta.afterGroupPut = async () => {
    f.okta.delayMs = 0;
    await f.app.db.prepare("UPDATE users SET active=0 WHERE id='platform-agent'").run();
  };
  f.okta.delayMs = 200;
  const responses = await Promise.all([f.run(planned.path, 1), f.run(planned.path, 1)]);
  assert.deepEqual(responses.map(response => response.status), [409, 409]);
  const row = await f.app.db.prepare(
    'SELECT status,result,version FROM surf_contract_jobs WHERE ticket_id=?'
  ).bind(planned.ticketId).first();
  assert.deepEqual(row, { status: 'check', result: 'unknown', version: 1 });
  const detail = await ok(await f.app.call(planned.path, f.admin));
  assert.equal(detail.ticket.contractJob.status, 'check');
  assert.equal(detail.ticket.contractJob.result, 'unknown');
  assert.equal(await f.app.db.prepare('SELECT count(*) AS n FROM surf_contract_locks').first('n'), 0);
  const order = await f.app.db.prepare(
    'SELECT last_ticket FROM surf_contract_order WHERE external_id=?'
  ).bind(target).first();
  assert.equal(order.last_ticket, ticketNumber);
  const created = [...f.okta.users.values()].find(user => user.login === `${target}@${LOGIN_DOMAIN}`);
  assert.ok(created);
  assert.ok(created.groups.has(GROUP_ID));
  assert.equal(f.okta.calls.filter(call => call.method === 'POST' && call.path === '/api/v1/users').length, 1);
  assert.equal(f.okta.calls.filter(call => call.method === 'PUT').length, 1);
  assert.equal(await f.cache(target), null);

  const callsBefore = f.okta.calls.length;
  const retried = await f.app.call(planned.path + '/contract-work', f.admin,
    { version: 1, mode: 'execute' }, 'POST', crypto.randomUUID());
  assert.equal(retried.status, 409);
  assert.equal(f.okta.calls.length, callsBefore);

  const reconcile = await f.app.call(planned.path + '/contract-work', f.admin,
    { version: 1, mode: 'reconcile' }, 'POST', crypto.randomUUID());
  assert.equal(reconcile.status, 200);
  const reconciled = await f.job(planned.path, f.admin);
  assert.equal(reconciled.status, 'verified');
  assert.equal(reconciled.result, 'matched');
  assert.deepEqual(await f.cache(target), {
    active: 1, contractor_group: 1, version: 1, last_ticket: ticketNumber,
  });
  assert.equal(await f.app.db.prepare('SELECT count(*) AS n FROM surf_contract_locks').first('n'), 0);
});

test('a later verified issue supersedes an older pending disable without calling Okta', async t => {
  const f = await setup(t);
  const target = 'superseded-1';
  f.okta.seedUser({ login: `${target}@${LOGIN_DOMAIN}`, status: 'ACTIVE', inGroup: true });
  const oldDisable = await f.plan(f.disable(target));
  const currentIssue = await f.plan(f.issue(target));
  await ok(await f.run(currentIssue.path, 1));
  assert.equal((await f.job(currentIssue.path)).result, 'matched');
  const currentNumber = (await f.ticket(currentIssue.path)).ticket.number;

  const before = f.okta.calls.length;
  await ok(await f.run(oldDisable.path, 1));
  const oldJob = await f.job(oldDisable.path);
  assert.equal(oldJob.status, 'manual');
  assert.equal(oldJob.result, 'superseded');
  assert.equal(f.okta.calls.length, before);
  assert.deepEqual(await f.cache(target), {
    active: 1, contractor_group: 1, version: 1, last_ticket: currentNumber,
  });
});
