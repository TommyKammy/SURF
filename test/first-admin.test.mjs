import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import {
  cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { start } from '../local/runtime.mjs';
import { createBackup } from '../local/backup.mjs';
import { restoreBackup } from '../local/restore.mjs';
import { withPersistence } from '../local/backup-snapshot.mjs';
import { planFirstAdmin, applyFirstAdmin } from '../local/first-admin.mjs';
import {
  BackupError, pathExists, writeRestorePendingMarker,
} from '../local/backup-common.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const SCHEMA_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const FIXED_ISSUER = 'https://idp.example.test/oidc';
const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KID = 'kid-1';

function digestFor(companyId, token) {
  return createHash('sha256').update(companyId + ':' + token).digest('hex');
}

function publicJwk() {
  const jwk = keyPair.publicKey.export({ format: 'jwk' });
  return { kty: 'RSA', use: 'sig', alg: 'RS256', kid: KID, n: jwk.n, e: jwk.e };
}

function signJwt(claims) {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID })).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const data = `${head}.${body}`;
  const signature = createSign('RSA-SHA256').update(data).sign(keyPair.privateKey);
  return `${data}.${signature.toString('base64url')}`;
}

async function startOidcStub() {
  const stub = {
    clientId: 'client-first-admin',
    clientSecret: randomBytes(32).toString('hex'),
    subject: 'sub-admin',
    claims: {},
    codes: new Map(),
    origin: '',
    issuer: '',
  };
  const sendJson = (response, status, value) => {
    response.writeHead(status, {
      'content-type': 'application/json', connection: 'close',
    });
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
        const expected = 'Basic ' +
          Buffer.from(`${stub.clientId}:${stub.clientSecret}`).toString('base64');
        if (request.headers.authorization !== expected) {
          sendJson(response, 401, { error: 'invalid_client' });
          return;
        }
        const stored = stub.codes.get(form.get('code'));
        if (!stored || stored.used || form.get('grant_type') !== 'authorization_code' ||
            form.get('client_id') !== stored.clientId ||
            form.get('redirect_uri') !== stored.redirectUri) {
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
        sendJson(response, 200, {
          id_token: signJwt({
            iss: stub.issuer,
            sub: stub.subject,
            aud: stored.clientId,
            exp: now + 600,
            iat: now,
            nonce: stored.nonce,
            amr: ['pwd', 'mfa'],
            email: 'admin@example.test',
            email_verified: true,
            ...stub.claims,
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
  stub.issuer = FIXED_ISSUER;
  stub.close = async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  };
  return stub;
}

let baseDir;
let baselineDir;
let stub;
let scimToken;
let oidcConfig;
let createCompany;
let scimCompany;
let baselineUsers;

async function scimCreate(app, { userName, externalId, email, givenName, familyName, active = true }) {
  const response = await fetch(app.url.origin + '/api/v1/scim/v2/Users', {
    method: 'POST',
    headers: {
      accept: 'application/scim+json',
      authorization: 'Bearer ' + scimToken,
      'content-type': 'application/scim+json',
    },
    body: JSON.stringify({
      schemas: [SCHEMA_USER],
      userName,
      externalId,
      name: { givenName, familyName },
      emails: [{ value: email, primary: true }],
      active,
    }),
  });
  const text = await response.text();
  assert.equal(response.status, 201, text);
  const created = JSON.parse(text);
  const row = await app.db.prepare('SELECT user_id FROM surf_scim_users WHERE id=?')
    .bind(created.id).first();
  assert.ok(row?.user_id);
  return row.user_id;
}

before(async () => {
  stub = await startOidcStub();
  baseDir = await mkdtemp(join(tmpdir(), 'surf-first-admin-'));
  baselineDir = join(baseDir, 'baseline');
  scimToken = 'scim-first-admin-' + randomBytes(16).toString('hex');
  oidcConfig = {
    provider: 'okta',
    issuer: stub.issuer,
    clientId: stub.clientId,
    clientSecret: stub.clientSecret,
    requireMfa: true,
    requireVerifiedEmail: true,
  };
  createCompany = { id: 'alpha', mode: 'locked', oidc: oidcConfig };
  scimCompany = {
    id: 'alpha',
    mode: 'locked',
    oidc: oidcConfig,
    scim: {
      provider: 'okta',
      keys: [{ digest: digestFor('alpha', scimToken), expiresAt: 4102444800000 }],
      perMinute: 120,
      linkOidc: true,
    },
  };
  const app = await start({ environment: 'production', persist: baselineDir, company: scimCompany });
  try {
    baselineUsers = {};
    baselineUsers.admin = await scimCreate(app, {
      userName: 'admin001',
      externalId: 'sub-admin',
      email: 'admin@example.test',
      givenName: '花子',
      familyName: '管理者',
    });
    baselineUsers.second = await scimCreate(app, {
      userName: 'second001',
      externalId: 'sub-second',
      email: 'second@example.test',
      givenName: '太郎',
      familyName: '別管理者',
    });
    baselineUsers.inactive = await scimCreate(app, {
      userName: 'inactive001',
      externalId: 'sub-inactive',
      email: 'inactive@example.test',
      givenName: '休止',
      familyName: '利用者',
      active: false,
    });
    const now = new Date().toISOString();
    await app.db.prepare(`INSERT INTO users
      (id,issuer,subject,name,role,department,active,email,job_title,manager_id,
       language,version,updated_at)
      VALUES ('surf-assist',?,?,'SURF Assist','requester',NULL,1,?,
        NULL,NULL,'ja',1,?)`).bind(
      stub.issuer, 'surf-assist', 'assist@example.test', now,
    ).run();
  } finally {
    await app.mf.dispose();
  }
});

after(async () => {
  await stub?.close();
  if (baseDir) await rm(baseDir, { recursive: true, force: true });
});

async function copyBaseline(t) {
  const dir = await mkdtemp(join(baseDir, 'case-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const data = join(dir, 'data');
  await cp(baselineDir, data, { recursive: true });
  return { dir, data };
}

async function sqlitePath(data) {
  const dir = join(data, 'd1', 'miniflare-D1DatabaseObject');
  const entries = await readdir(dir);
  const name = entries.find((entry) => entry.endsWith('.sqlite') && entry !== 'metadata.sqlite');
  assert.ok(name, 'sqlite file exists');
  return join(dir, name);
}

async function rawDb(data, callback) {
  const db = new DatabaseSync(await sqlitePath(data), { timeout: 5000 });
  try {
    return callback(db);
  } finally {
    db.close();
  }
}

async function snapshot(data) {
  return rawDb(data, (db) => ({
    users: db.prepare(`SELECT id,issuer,subject,name,role,department,active,email,
      job_title,manager_id,language,version,updated_at,authz_version
      FROM users ORDER BY id`).all(),
    operations: db.prepare('SELECT * FROM operations ORDER BY event_id').all(),
    notes: db.prepare('SELECT * FROM operation_notes ORDER BY event_id').all(),
  }));
}

function createArgs(overrides = {}) {
  return {
    company: createCompany,
    subject: 'new-admin-sub',
    name: '新規 管理者',
    email: 'new-admin@example.test',
    executor: '山田 太郎',
    approver: '佐藤 花子',
    reason: '最初の管理者を登録する理由',
    ...overrides,
  };
}

function isJapanese(message) {
  return typeof message === 'string' && /[ぁ-んァ-ヶ一-龠]/.test(message);
}

async function expectReject(operation, code) {
  await assert.rejects(operation, (error) => {
    assert.ok(error instanceof BackupError, String(error));
    assert.equal(error.code, code);
    assert.ok(isJapanese(error.message), `non-Japanese message: ${error.message}`);
    return true;
  });
}

async function expectRejectedUnchanged(data, code, operation) {
  const before = await snapshot(data);
  await expectReject(operation, code);
  assert.deepEqual(await snapshot(data), before);
}

function insertAdmin(data, id, issuer, subject, email) {
  return rawDb(data, (db) => {
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO users
      (id,issuer,subject,name,role,department,active,email,job_title,manager_id,
       language,version,updated_at)
      VALUES (?,?,?,?, 'admin',NULL,1,?,NULL,NULL,'ja',1,?)`).run(
      id, issuer, subject, '既存 管理者', email, now,
    );
  });
}

async function registerAdmin(data, overrides = {}) {
  const args = createArgs({ data, ...overrides });
  const plan = await planFirstAdmin(args);
  const result = await applyFirstAdmin({ ...args, confirm: plan.plan_sha256 });
  return { plan, result };
}

function cookiePair(response, name) {
  const header = response.headers.getSetCookie?.().find((value) => value.startsWith(name + '='));
  return header ? header.split(';')[0] : '';
}

async function oidcLogin(app, subject, claims = {}) {
  stub.subject = subject;
  stub.claims = claims;
  const started = await fetch(app.url.origin + '/api/v1/auth/sso/start', { redirect: 'manual' });
  assert.equal(started.status, 302, await started.text());
  const tx = cookiePair(started, 'surf_oidc_tx_alpha');
  assert.ok(tx);
  const authorizeUrl = new URL(started.headers.get('location'));
  const localAuthorize = new URL(authorizeUrl.pathname + authorizeUrl.search, stub.origin);
  const authorize = await fetch(localAuthorize, { redirect: 'manual' });
  assert.equal(authorize.status, 302, await authorize.text());
  const callback = await fetch(authorize.headers.get('location'), {
    redirect: 'manual', headers: { cookie: tx },
  });
  assert.equal(callback.status, 303, await callback.text());
  return cookiePair(callback, 'surf_session_alpha');
}

async function forwardIdp(request) {
  const url = new URL(request.url);
  if (url.origin !== 'https://idp.example.test') {
    return new Response('blocked', { status: 403 });
  }
  const init = { method: request.method, headers: request.headers };
  if (request.method !== 'GET' && request.method !== 'HEAD') init.body = await request.text();
  return fetch(stub.origin + url.pathname + url.search, init);
}

function runCli(args, envExtra = {}, removeSurf = false) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    if (removeSurf) {
      for (const key of Object.keys(env)) {
        if (key.startsWith('SURF_')) delete env[key];
      }
    }
    Object.assign(env, envExtra);
    const child = spawn(process.execPath, ['local/first-admin.mjs', ...args], {
      cwd: root, env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('create registers the first admin and records audit detail and a separate reason note', async (t) => {
  const { data } = await copyBaseline(t);
  const args = createArgs({ data, reason: 'FIRST-ADMIN-REASON-MARKER' });
  const plan = await planFirstAdmin(args);
  assert.equal(plan.format, 'surf-first-admin-plan');
  assert.equal(plan.company, 'alpha');
  assert.equal(plan.mode, 'create');
  assert.equal(plan.target.id, undefined);
  assert.equal(plan.target.issuer, stub.issuer);
  assert.equal(plan.target.subject, args.subject);
  assert.equal(plan.target.name, args.name);
  assert.equal(plan.target.email, args.email);
  assert.equal(plan.target.role, null);
  assert.equal(plan.input_name, args.name);
  assert.equal(plan.executor, args.executor);
  assert.equal(plan.approver, args.approver);
  assert.equal(plan.reason, args.reason);
  assert.ok(JSON.stringify(plan.notice).includes('本人確認'));
  assert.ok(JSON.stringify(plan.notice).includes('2人目'));
  assert.match(plan.plan_sha256, /^[a-f0-9]{64}$/);
  const again = await planFirstAdmin(args);
  assert.equal(again.plan_sha256, plan.plan_sha256);

  const before = await snapshot(data);
  const result = await applyFirstAdmin({ ...args, confirm: plan.plan_sha256 });
  assert.equal(result.format, 'surf-first-admin-result');
  assert.equal(result.mode, 'create');
  assert.equal(result.replay, false);
  assert.equal(result.plan_sha256, plan.plan_sha256);
  assert.ok(result.applied_at);

  const after = await snapshot(data);
  assert.equal(after.users.length, before.users.length + 1);
  assert.equal(after.operations.length, before.operations.length + 1);
  assert.equal(after.notes.length, before.notes.length + 1);
  const user = after.users.find((row) => row.id === result.user_id);
  assert.ok(user);
  assert.equal(user.issuer, stub.issuer);
  assert.equal(user.subject, args.subject);
  assert.equal(user.name, args.name);
  assert.equal(user.email, args.email);
  assert.equal(user.role, 'admin');
  assert.equal(user.department, null);
  assert.equal(user.job_title, null);
  assert.equal(user.manager_id, null);
  assert.equal(user.active, 1);
  assert.equal(user.language, 'ja');
  assert.equal(user.version, 1);
  const operation = after.operations.find((row) => row.event_id === result.event_id);
  assert.ok(operation);
  assert.equal(operation.action, 'user.first_admin');
  assert.equal(operation.actor_id, result.user_id);
  assert.equal(operation.target_id, result.user_id);
  assert.equal(operation.correlation_id, plan.plan_sha256);
  assert.equal(operation.occurred_at, result.applied_at);
  assert.equal(JSON.stringify(operation).includes(args.reason), false,
    'reason must not appear anywhere in operations');
  const detail = JSON.parse(operation.detail);
  assert.equal(detail.mode, 'create');
  assert.equal('before' in detail, false);
  assert.deepEqual(detail.after, { role: 'admin', active: true });
  assert.deepEqual(detail.changedFields, ['name', 'email']);
  assert.equal('executor' in detail, false);
  assert.equal('approver' in detail, false);
  assert.equal(detail.reasonRecorded, true);
  assert.equal('reason' in detail, false);
  const note = after.notes.find((row) => row.event_id === result.event_id);
  assert.ok(note);
  assert.equal(note.note, `${args.reason}\n実行者: ${args.executor}\n承認者: ${args.approver}`);
  assert.equal(note.created_at, result.applied_at);
});

test('promote upgrades a SCIM-created user without changing its name or user count', async (t) => {
  const { data } = await copyBaseline(t);
  const baseline = await snapshot(data);
  const target = baseline.users.find((row) => row.id === baselineUsers.admin);
  assert.ok(target);
  const args = createArgs({
    data,
    company: scimCompany,
    subject: 'sub-admin',
    name: '入力だけの氏名',
    email: 'ADMIN@example.test',
    reason: 'PROMOTE-REASON-MARKER',
  });
  const plan = await planFirstAdmin(args);
  assert.equal(plan.mode, 'promote');
  assert.equal(plan.target.id, baselineUsers.admin);
  assert.equal(plan.target.issuer, stub.issuer);
  assert.equal(plan.target.subject, 'sub-admin');
  assert.equal(plan.target.name, target.name);
  assert.equal(plan.target.email, target.email);
  assert.equal(plan.target.role, 'requester');
  assert.equal(plan.target.version, target.version);
  assert.equal(plan.input_name, args.name);
  assert.notEqual(plan.input_name, plan.target.name);
  const again = await planFirstAdmin(args);
  assert.equal(again.plan_sha256, plan.plan_sha256);

  const result = await applyFirstAdmin({ ...args, confirm: plan.plan_sha256 });
  assert.equal(result.format, 'surf-first-admin-result');
  assert.equal(result.user_id, baselineUsers.admin);
  assert.equal(result.mode, 'promote');
  assert.equal(result.replay, false);
  const after = await snapshot(data);
  assert.equal(after.users.length, baseline.users.length);
  const user = after.users.find((row) => row.id === baselineUsers.admin);
  assert.equal(user.role, 'admin');
  assert.equal(user.active, 1);
  assert.equal(user.version, target.version + 1);
  assert.equal(user.name, target.name);
  assert.equal(user.email, target.email);
  const operation = after.operations.find((row) => row.event_id === result.event_id);
  assert.equal(operation.action, 'user.first_admin');
  assert.equal(operation.actor_id, baselineUsers.admin);
  assert.equal(operation.target_id, baselineUsers.admin);
  assert.equal(operation.correlation_id, plan.plan_sha256);
  assert.equal(JSON.stringify(operation).includes(args.reason), false);
  const detail = JSON.parse(operation.detail);
  assert.equal(detail.mode, 'promote');
  assert.equal(detail.before, 'requester');
  assert.deepEqual(detail.after, { role: 'admin', active: true });
  assert.equal(detail.reasonRecorded, true);
  assert.equal('changedFields' in detail, false);
  assert.equal('executor' in detail, false);
  assert.equal('approver' in detail, false);
  assert.equal(JSON.stringify(detail).includes('花子 管理者'), false);
  assert.equal(JSON.stringify(detail).includes('admin@example.test'), false);
  const note = after.notes.find((row) => row.event_id === result.event_id);
  assert.equal(note.note, `${args.reason}\n実行者: ${args.executor}\n承認者: ${args.approver}`);
});

test('registered admin logs in through OIDC, reads audit, and promotes a second SCIM user via the user API', async (t) => {
  const { data } = await copyBaseline(t);
  const args = createArgs({
    data,
    company: scimCompany,
    subject: 'sub-admin',
    name: '入力だけの氏名',
    email: 'admin@example.test',
    reason: 'OIDC ログイン確認用',
  });
  const plan = await planFirstAdmin(args);
  await applyFirstAdmin({ ...args, confirm: plan.plan_sha256 });
  const app = await start({
    environment: 'production', persist: data, company: scimCompany,
    outboundService: forwardIdp,
  });
  try {
    const session = await oidcLogin(app, 'sub-admin');
    assert.ok(session);
    const me = await fetch(app.url.origin + '/api/v1/me', { headers: { cookie: session } });
    const meText = await me.text();
    assert.equal(me.status, 200, meText);
    const meBody = JSON.parse(meText);
    assert.equal(meBody.user.id, baselineUsers.admin);
    assert.equal(meBody.user.role, 'admin');
    const audit = await fetch(app.url.origin + '/api/v1/audit', { headers: { cookie: session } });
    const auditText = await audit.text();
    assert.equal(audit.status, 200, auditText);
    const auditBody = JSON.parse(auditText);
    assert.ok(Array.isArray(auditBody.events));

    const detail = await fetch(app.url.origin + '/api/v1/users/' + baselineUsers.second, {
      headers: { cookie: session },
    });
    const detailText = await detail.text();
    assert.equal(detail.status, 200, detailText);
    const detailBody = JSON.parse(detailText);
    const patch = await fetch(app.url.origin + '/api/v1/users/' + baselineUsers.second, {
      method: 'PATCH',
      headers: {
        origin: app.url.origin,
        cookie: session,
        'content-type': 'application/json',
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({ version: detailBody.user.version, role: 'admin' }),
    });
    const patchText = await patch.text();
    assert.equal(patch.status, 200, patchText);
    const patchBody = JSON.parse(patchText);
    assert.equal(patchBody.user.role, 'admin');
    const row = await app.db.prepare('SELECT role FROM users WHERE id=?')
      .bind(baselineUsers.second).first();
    assert.equal(row.role, 'admin');
  } finally {
    await app.mf.dispose();
  }
});

test('rejects missing or invalid company, OIDC, fields, and unknown options without touching data', async (t) => {
  const { data } = await copyBaseline(t);
  const args = createArgs({ data });
  await expectRejectedUnchanged(data, 'COMPANY_REQUIRED',
    () => planFirstAdmin({ ...args, company: undefined }));
  await expectRejectedUnchanged(data, 'OIDC_REQUIRED',
    () => planFirstAdmin({ ...args, company: { id: 'alpha', mode: 'locked' } }));
  await expectRejectedUnchanged(data, 'COMPANY_INVALID',
    () => planFirstAdmin({
      ...args,
      company: { id: 'alpha', mode: 'locked', oidc: { provider: 'bad' } },
    }));
  await expectRejectedUnchanged(data, 'FIELD_REQUIRED',
    () => planFirstAdmin({ ...args, name: '   ' }));
  await expectRejectedUnchanged(data, 'FIELD_CONTROL',
    () => planFirstAdmin({ ...args, name: '管理\u0007者' }));
  await expectRejectedUnchanged(data, 'FIELD_TOO_LONG',
    () => planFirstAdmin({ ...args, name: 'あ'.repeat(121) }));
  await expectRejectedUnchanged(data, 'FIELD_TOO_LONG',
    () => planFirstAdmin({ ...args, subject: 'a'.repeat(256) }));
  await expectRejectedUnchanged(data, 'FIELD_TOO_LONG',
    () => planFirstAdmin({ ...args, reason: 'あ'.repeat(1001) }));
  await expectRejectedUnchanged(data, 'EMAIL_INVALID',
    () => planFirstAdmin({ ...args, email: 'not-an-email' }));
  await expectRejectedUnchanged(data, 'FIELD_TOO_LONG',
    () => planFirstAdmin({ ...args, email: 'a'.repeat(150) + '@example.test' }));
  await expectRejectedUnchanged(data, 'EXECUTOR_APPROVER_SAME',
    () => planFirstAdmin({ ...args, executor: ' Ａlice ', approver: 'alice' }));
  await expectRejectedUnchanged(data, 'OPTION_UNKNOWN',
    () => planFirstAdmin({ ...args, extra: true }));
  await expectRejectedUnchanged(data, 'PLAN_CONFIRM_REQUIRED',
    () => applyFirstAdmin(args));
  await expectRejectedUnchanged(data, 'DATA_REQUIRED',
    () => planFirstAdmin({ ...args, data: undefined }));

  const missingPath = join(baseDir, 'no-such-' + randomBytes(6).toString('hex'));
  await expectReject(() => planFirstAdmin({ ...args, data: missingPath }), 'DATA_MISSING');
  assert.equal(await pathExists(missingPath), false);

  const empty = await mkdtemp(join(baseDir, 'empty-'));
  t.after(() => rm(empty, { recursive: true, force: true }));
  await expectReject(() => planFirstAdmin({ ...args, data: empty }), 'D1_STORAGE_MISSING');
  assert.deepEqual(await readdir(empty), []);
  const d1Dir = join(empty, 'd1', 'miniflare-D1DatabaseObject');
  await mkdir(d1Dir, { recursive: true });
  await expectReject(() => planFirstAdmin({ ...args, data: empty }), 'D1_STORAGE_MISSING');
  assert.deepEqual(await readdir(d1Dir), []);
});

test('rejects settings that cannot start in production and never writes into a backup', async (t) => {
  const { dir, data } = await copyBaseline(t);
  await expectRejectedUnchanged(data, 'COMPANY_NOT_PRODUCTION',
    () => planFirstAdmin(createArgs({
      data, company: { ...createCompany, oidc: { ...oidcConfig, issuer: 'http://127.0.0.1:9/oidc' } },
    })));
  await expectRejectedUnchanged(data, 'COMPANY_NOT_PRODUCTION',
    () => planFirstAdmin(createArgs({ data, company: { ...createCompany, mode: 'demo' } })));
  const backup = join(dir, 'backup');
  assert.equal((await createBackup({ source: data, destination: backup, label: 'x' })).ok, true);
  const saved = join(backup, 'data');
  await expectRejectedUnchanged(saved, 'DATA_IS_BACKUP',
    () => planFirstAdmin(createArgs({ data: saved })));
  await expectRejectedUnchanged(saved, 'DATA_IS_BACKUP',
    () => applyFirstAdmin({ ...createArgs({ data: saved }), confirm: 'a'.repeat(64) }));
});

test('a newly created first admin signs in through OIDC as an administrator', async (t) => {
  const { data } = await copyBaseline(t);
  const { result } = await registerAdmin(data);
  const app = await start({
    environment: 'production', persist: data, company: createCompany, outboundService: forwardIdp,
  });
  try {
    const session = await oidcLogin(app, 'new-admin-sub', { email: 'new-admin@example.test' });
    const get = (path) => fetch(app.url.origin + path, { headers: { cookie: session } });
    const me = await (await get('/api/v1/me')).json();
    assert.equal(me.user.id, result.user_id);
    assert.equal(me.user.role, 'admin');
    const audit = await (await get('/api/v1/audit')).json();
    assert.ok(JSON.stringify(audit.events).includes('user.first_admin'));
  } finally {
    await app.mf.dispose();
  }
});

test('oid_tid subject requires tenantId and only an oid without a colon is accepted', async (t) => {
  const { data } = await copyBaseline(t);
  const tenantCompany = {
    id: 'alpha',
    mode: 'locked',
    oidc: {
      provider: 'okta',
      issuer: stub.issuer,
      clientId: stub.clientId,
      clientSecret: stub.clientSecret,
      subjectClaim: 'oid_tid',
      tenantId: 'tenant-1',
    },
  };
  const args = createArgs({
    data,
    company: tenantCompany,
    subject: 'user-oid',
    email: 'oid@example.test',
  });
  const plan = await planFirstAdmin(args);
  assert.equal(plan.target.issuer, stub.issuer);
  assert.equal(plan.target.subject, 'tenant-1:user-oid');
  await expectRejectedUnchanged(data, 'SUBJECT_INVALID',
    () => planFirstAdmin({ ...args, subject: 'tenant-1:user-oid' }));
  const noTenant = {
    ...tenantCompany,
    oidc: {
      provider: 'okta',
      issuer: stub.issuer,
      clientId: stub.clientId,
      clientSecret: stub.clientSecret,
      subjectClaim: 'oid_tid',
    },
  };
  await expectRejectedUnchanged(data, 'OIDC_TENANT_REQUIRED',
    () => planFirstAdmin({ ...args, company: noTenant }));
});

test('rejects pending restore markers and pending tables without changes', async (t) => {
  const markerCase = await copyBaseline(t);
  await writeRestorePendingMarker(markerCase.data, {
    backup_id: 'backup-1',
    backup_created_at: '2026-12-01T00:00:00.000Z',
    manifest_sha256: 'a'.repeat(64),
  });
  await expectRejectedUnchanged(markerCase.data, 'RESTORE_PENDING',
    () => planFirstAdmin(createArgs({ data: markerCase.data })));

  const tableCase = await copyBaseline(t);
  await rawDb(tableCase.data, (db) => {
    db.exec(`CREATE TABLE surf_restore_pending
      (singleton INTEGER PRIMARY KEY, backup_id TEXT, backup_created_at TEXT, manifest_sha256 TEXT)`);
  });
  await expectRejectedUnchanged(tableCase.data, 'RESTORE_PENDING',
    () => applyFirstAdmin({
      ...createArgs({ data: tableCase.data }), confirm: 'a'.repeat(64),
    }));
});

test('rejects non-production data, pending migrations, and company mismatch', async (t) => {
  const notProduction = await copyBaseline(t);
  await rawDb(notProduction.data, (db) => {
    db.exec("DELETE FROM local_migrations WHERE version='local-production-v1'");
  });
  await expectRejectedUnchanged(notProduction.data, 'PRODUCTION_NOT_INITIALIZED',
    () => planFirstAdmin(createArgs({ data: notProduction.data })));

  const pendingMigration = await copyBaseline(t);
  await rawDb(pendingMigration.data, (db) => {
    db.exec("DELETE FROM local_migrations WHERE version='0001_core.sql'");
  });
  await expectRejectedUnchanged(pendingMigration.data, 'MIGRATIONS_PENDING',
    () => planFirstAdmin(createArgs({ data: pendingMigration.data })));
  await assert.rejects(
    () => planFirstAdmin(createArgs({ data: pendingMigration.data })),
    (error) => /先に.*起動.*停止/.test(error.message),
  );

  const mismatch = await copyBaseline(t);
  await expectRejectedUnchanged(mismatch.data, 'COMPANY_MISMATCH',
    () => planFirstAdmin(createArgs({
      data: mismatch.data,
      company: { ...createCompany, id: 'bravo' },
    })));
});

test('rejects existing active admin, inactive/protected targets, email conflicts, SCIM link, and confirm mismatch', async (t) => {
  const adminCase = await copyBaseline(t);
  await insertAdmin(adminCase.data, 'existing-admin', stub.issuer, 'existing-admin',
    'existing-admin@example.test');
  await expectRejectedUnchanged(adminCase.data, 'ACTIVE_ADMIN_EXISTS',
    () => planFirstAdmin(createArgs({ data: adminCase.data })));

  const inactiveCase = await copyBaseline(t);
  await expectRejectedUnchanged(inactiveCase.data, 'TARGET_INACTIVE',
    () => planFirstAdmin(createArgs({
      data: inactiveCase.data,
      subject: 'sub-inactive',
      email: 'inactive@example.test',
    })));

  const assistCase = await copyBaseline(t);
  await expectRejectedUnchanged(assistCase.data, 'TARGET_PROTECTED',
    () => planFirstAdmin(createArgs({
      data: assistCase.data,
      subject: 'surf-assist',
      email: 'assist@example.test',
    })));

  const mismatchEmail = await copyBaseline(t);
  await expectRejectedUnchanged(mismatchEmail.data, 'EMAIL_MISMATCH',
    () => planFirstAdmin(createArgs({
      data: mismatchEmail.data,
      subject: 'sub-admin',
      email: 'different@example.test',
    })));

  const duplicateEmail = await copyBaseline(t);
  await expectRejectedUnchanged(duplicateEmail.data, 'EMAIL_TAKEN',
    () => planFirstAdmin(createArgs({
      data: duplicateEmail.data,
      subject: 'brand-new-sub',
      email: 'admin@example.test',
    })));

  const scimCase = await copyBaseline(t);
  await expectRejectedUnchanged(scimCase.data, 'SCIM_LINKED',
    () => planFirstAdmin(createArgs({
      data: scimCase.data,
      company: scimCompany,
      subject: 'brand-new-sub',
      email: 'brand-new@example.test',
    })));
  await assert.rejects(
    () => planFirstAdmin(createArgs({
      data: scimCase.data,
      company: scimCompany,
      subject: 'brand-new-sub',
      email: 'brand-new@example.test',
    })),
    (error) => /先に SCIM で同期/.test(error.message),
  );

  const confirmCase = await copyBaseline(t);
  const before = await snapshot(confirmCase.data);
  const plan = await planFirstAdmin(createArgs({ data: confirmCase.data }));
  await expectReject(() => applyFirstAdmin({
    ...createArgs({ data: confirmCase.data }),
    confirm: '0'.repeat(64),
  }), 'PLAN_MISMATCH');
  assert.equal(plan.plan_sha256 === '0'.repeat(64), false);
  assert.deepEqual(await snapshot(confirmCase.data), before);
});

test('refuses while a real server is running and succeeds after it stops', async (t) => {
  const { data } = await copyBaseline(t);
  let app = await start({ environment: 'production', persist: data, company: createCompany });
  let disposed = false;
  const close = async () => {
    if (!disposed) {
      disposed = true;
      await app.mf.dispose();
    }
  };
  t.after(close);
  await expectReject(() => planFirstAdmin(createArgs({ data })), 'SERVER_RUNNING');
  await expectReject(() => applyFirstAdmin({
    ...createArgs({ data }), confirm: 'a'.repeat(64),
  }), 'SERVER_RUNNING');
  const status = await fetch(app.url.origin + '/api/v1/auth/sso/status');
  assert.equal(status.status, 200, await status.text());
  await close();
  const { plan, result } = await registerAdmin(data);
  assert.equal(plan.mode, 'create');
  assert.equal(result.replay, false);
});

test('rejects state changes after plan and after rehearsal without leaving rows', async (t) => {
  const versionCase = await copyBaseline(t);
  const args = createArgs({
    data: versionCase.data,
    company: scimCompany,
    subject: 'sub-admin',
    email: 'admin@example.test',
  });
  const plan = await planFirstAdmin(args);
  await rawDb(versionCase.data, (db) => {
    db.prepare('UPDATE users SET version=version+1 WHERE id=?').run(baselineUsers.admin);
  });
  const changed = await planFirstAdmin(args);
  assert.notEqual(changed.plan_sha256, plan.plan_sha256);
  const beforeVersion = await snapshot(versionCase.data);
  await expectReject(() => applyFirstAdmin({ ...args, confirm: plan.plan_sha256 }),
    'PLAN_MISMATCH');
  assert.deepEqual(await snapshot(versionCase.data), beforeVersion);

  const adminCase = await copyBaseline(t);
  const adminArgs = createArgs({ data: adminCase.data });
  const adminPlan = await planFirstAdmin(adminArgs);
  await insertAdmin(adminCase.data, 'late-admin', stub.issuer, 'late-admin',
    'late-admin@example.test');
  const beforeAdmin = await snapshot(adminCase.data);
  await expectReject(() => applyFirstAdmin({ ...adminArgs, confirm: adminPlan.plan_sha256 }),
    'ACTIVE_ADMIN_EXISTS');
  assert.deepEqual(await snapshot(adminCase.data), beforeAdmin);

  const hookCase = await copyBaseline(t);
  const hookArgs = createArgs({ data: hookCase.data });
  const hookPlan = await planFirstAdmin(hookArgs);
  const beforeHook = await snapshot(hookCase.data);
  await expectReject(() => applyFirstAdmin({
    ...hookArgs,
    confirm: hookPlan.plan_sha256,
    hooks: {
      beforeWrite: async () => {
        await withPersistence(hookCase.data, {}, async ({ db }) => {
          const now = new Date().toISOString();
          await db.prepare(`INSERT INTO users
            (id,issuer,subject,name,role,department,active,email,job_title,manager_id,
             language,version,updated_at)
            VALUES ('hook-admin',?,?,'フック 管理者','admin',NULL,1,?,
              NULL,NULL,'ja',1,?)`).bind(
            stub.issuer, 'hook-admin', 'hook-admin@example.test', now,
          ).run();
        });
      },
    },
  }), 'ACTIVE_ADMIN_EXISTS');
  const afterHook = await snapshot(hookCase.data);
  assert.deepEqual(afterHook.operations, beforeHook.operations);
  assert.deepEqual(afterHook.notes, beforeHook.notes);
  assert.equal(afterHook.users.some((row) => row.email === hookArgs.email), false);
  assert.equal(afterHook.users.filter((row) => row.id === 'hook-admin').length, 1);
});

test('rolls back the user when writing operations fails', async (t) => {
  const { data } = await copyBaseline(t);
  const args = createArgs({ data });
  const plan = await planFirstAdmin(args);
  const before = await snapshot(data);
  await expectReject(() => applyFirstAdmin({
    ...args,
    confirm: plan.plan_sha256,
    hooks: {
      beforeWrite: async () => {
        await withPersistence(data, {}, async ({ db }) => {
          await db.prepare(`CREATE TRIGGER test_block_operations
            BEFORE INSERT ON operations
            BEGIN SELECT RAISE(ABORT, 'operations unavailable'); END`).run();
        });
      },
    },
  }), 'APPLY_FAILED');
  const after = await snapshot(data);
  assert.deepEqual(after.users, before.users);
  assert.deepEqual(after.operations, before.operations);
  assert.deepEqual(after.notes, before.notes);
});

test('replays the same confirm without writing again', async (t) => {
  const { data } = await copyBaseline(t);
  const args = createArgs({ data });
  const plan = await planFirstAdmin(args);
  const first = await applyFirstAdmin({ ...args, confirm: plan.plan_sha256 });
  const afterFirst = await snapshot(data);
  const replay = await applyFirstAdmin({ ...args, confirm: plan.plan_sha256 });
  assert.equal(replay.replay, true);
  assert.equal(replay.format, 'surf-first-admin-result');
  assert.equal(replay.user_id, first.user_id);
  assert.equal(replay.event_id, first.event_id);
  assert.equal(replay.mode, first.mode);
  assert.equal(replay.plan_sha256, first.plan_sha256);
  assert.equal(replay.applied_at, first.applied_at);
  assert.deepEqual(await snapshot(data), afterFirst);
});

test('CLI plan/apply output JSON and use the printed confirm value', async (t) => {
  const { data } = await copyBaseline(t);
  const env = {
    SURF_COMPANY_ID: 'alpha',
    SURF_OIDC: JSON.stringify(oidcConfig),
  };
  const common = [
    '--data', data,
    '--subject', 'cli-admin-sub',
    '--name', 'CLI 管理者',
    '--email', 'cli-admin@example.test',
    '--executor', '実行 担当',
    '--approver', '承認 担当',
    '--reason', 'CLI から登録する理由',
  ];
  const planned = await runCli(['plan', ...common], env, true);
  assert.equal(planned.code, 0, planned.stderr);
  assert.equal(planned.stderr, '');
  const plan = JSON.parse(planned.stdout);
  assert.equal(plan.format, 'surf-first-admin-plan');
  assert.equal(plan.mode, 'create');
  const applied = await runCli(['apply', ...common, '--confirm', plan.plan_sha256], env, true);
  assert.equal(applied.code, 0, applied.stderr);
  assert.equal(applied.stderr, '');
  const result = JSON.parse(applied.stdout);
  assert.equal(result.format, 'surf-first-admin-result');
  assert.equal(result.replay, false);
  assert.equal(result.plan_sha256, plan.plan_sha256);
  const rows = await snapshot(data);
  assert.equal(rows.users.filter((row) => row.id === result.user_id).length, 1);

  const replayed = await runCli(['apply', ...common, '--confirm', plan.plan_sha256], env, true);
  assert.equal(replayed.code, 0, replayed.stderr);
  assert.equal(JSON.parse(replayed.stdout).replay, true);

  const unknown = await runCli(['plan', ...common, '--bogus', 'x'], env, true);
  assert.equal(unknown.code, 1);
  assert.equal(JSON.parse(unknown.stderr).code, 'OPTION_UNKNOWN');
  const duplicate = await runCli(['plan', ...common, '--name', '別の名前'], env, true);
  assert.equal(duplicate.code, 1);
  assert.equal(JSON.parse(duplicate.stderr).code, 'OPTION_DUPLICATE');
  const missingValue = await runCli(['plan', ...common.slice(0, -2), '--reason'], env, true);
  assert.equal(missingValue.code, 1);
  assert.equal(JSON.parse(missingValue.stderr).code, 'ARGUMENT_REQUIRED');
  const noCompany = await runCli(['plan', ...common], {}, true);
  assert.equal(noCompany.code, 1);
  assert.equal(JSON.parse(noCompany.stderr).code, 'COMPANY_REQUIRED');

  const broken = await copyBaseline(t);
  const file = await sqlitePath(broken.data);
  await writeFile(file, 'not a database');
  const damaged = await runCli(['plan', ...common.with(1, broken.data)], env, true);
  assert.equal(damaged.code, 1);
  assert.equal(JSON.parse(damaged.stderr).code, 'DATA_DAMAGED');

  const altered = await copyBaseline(t);
  await rawDb(altered.data, (db) => db.exec('ALTER TABLE users RENAME COLUMN email TO mail'));
  const unexpected = await runCli(['plan',
    '--data', altered.data,
    '--subject', 'LEAK-SUBJECT-123',
    '--name', 'LEAK-NAME-456',
    '--email', 'leak-email@example.test',
    '--executor', '実行者',
    '--approver', '承認者',
    '--reason', '理由',
  ], env, true);
  assert.equal(unexpected.code, 1);
  const unexpectedBody = JSON.parse(unexpected.stderr);
  assert.equal(unexpectedBody.code, 'INTERNAL_ERROR');
  for (const secret of ['LEAK-SUBJECT-123', 'LEAK-NAME-456', 'leak-email@example.test']) {
    assert.equal(`${unexpected.stdout}${unexpected.stderr}`.includes(secret), false, secret);
  }
});

test('the registered data can be backed up and restored', async (t) => {
  const { dir, data } = await copyBaseline(t);
  const { result } = await registerAdmin(data, {
    subject: 'backup-admin-sub',
    email: 'backup-admin@example.test',
  });
  const backup = join(dir, 'backup');
  const target = join(dir, 'restored');
  const created = await createBackup({ source: data, destination: backup, label: 'first-admin' });
  assert.equal(created.ok, true);
  const restored = await restoreBackup({ backup, target });
  assert.equal(restored.ok, true);
  assert.equal(restored.report.status, 'verified');
  const sourceState = await snapshot(data);
  const restoredState = await snapshot(restored.data);
  assert.deepEqual(restoredState, sourceState);
  assert.ok(restoredState.users.some((row) => row.id === result.user_id && row.role === 'admin'));
});
