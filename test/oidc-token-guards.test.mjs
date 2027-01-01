import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

const keyPairs = {
  k1: { kid: 'kid-1', pair: generateKeyPairSync('rsa', { modulusLength: 2048 }) },
  k2: { kid: 'kid-2', pair: generateKeyPairSync('rsa', { modulusLength: 2048 }) },
};

const b64url = value => Buffer.from(value).toString('base64url');
const sha256b64url = value => createHash('sha256').update(value).digest('base64url');

let app;
let origin;
let db;
let stub;
let baseCompany;
let worker;
let directEnv;
let bindingsSnapshot;

function publicJwk(keyId, kid = keyPairs[keyId].kid) {
  const jwk = keyPairs[keyId].pair.publicKey.export({ format: 'jwk' });
  return { kty: 'RSA', use: 'sig', alg: 'RS256', kid, n: jwk.n, e: jwk.e };
}

function signData(data, keyId) {
  return createSign('RSA-SHA256').update(data).sign(keyPairs[keyId].pair.privateKey).toString('base64url');
}

function tokenFromRaw(headerJson, payloadJson, keyId = 'k1') {
  const head = b64url(Buffer.from(headerJson, 'utf8'));
  const body = b64url(Buffer.from(payloadJson, 'utf8'));
  return `${head}.${body}.${signData(`${head}.${body}`, keyId)}`;
}

function tokenFromJson(payloadJson, { keyId = 'k1', header = {} } = {}) {
  const head = b64url(JSON.stringify({
    alg: 'RS256', typ: 'JWT', kid: keyPairs[keyId].kid, ...header,
  }));
  const body = b64url(Buffer.from(payloadJson, 'utf8'));
  return `${head}.${body}.${signData(`${head}.${body}`, keyId)}`;
}

function signClaims(claims, { keyId = 'k1', header = {} } = {}) {
  return tokenFromJson(JSON.stringify(claims), { keyId, header });
}

function defaultClaims(stored, accessToken) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: stub.issuer,
    sub: 'sub-alice',
    aud: 'client-1',
    exp: now + 600,
    iat: now,
    nonce: stored.nonce,
    email: 'alice@example.test',
    email_verified: true,
    amr: ['pwd', 'mfa'],
  };
}

function validTokenResponse(overrides = {}) {
  return ({ stored, accessToken }) => {
    const claims = { ...defaultClaims(stored, accessToken), ...overrides };
    return {
      status: 200, contentType: 'application/json',
      text: JSON.stringify({
        id_token: signClaims(claims),
        token_type: 'Bearer', expires_in: 3600, access_token: accessToken,
      }),
    };
  };
}

function rawClaimsResponse(claims, replacements = {}, options = {}) {
  return ({ stored, accessToken }) => {
    const value = {
      ...defaultClaims(stored, accessToken),
      ...(typeof claims === 'function' ? claims(stored, accessToken) : claims),
    };
    let json = JSON.stringify(value);
    for (const [placeholder, raw] of Object.entries(replacements)) {
      json = json.replace(JSON.stringify(placeholder), raw);
    }
    return {
      status: 200, contentType: 'application/json',
      text: JSON.stringify({
        id_token: tokenFromJson(json, options),
        token_type: 'Bearer', expires_in: 3600, access_token: accessToken,
      }),
    };
  };
}

function tokenPayloadResponse(idToken, accessToken = 'access-token') {
  return () => ({
    status: 200, contentType: 'application/json',
    text: JSON.stringify({ id_token: idToken, token_type: 'Bearer', expires_in: 3600, access_token: accessToken }),
  });
}

function headerTokensResponse(headerJson) {
  return ({ stored }) => ({
    status: 200, contentType: 'application/json',
    text: JSON.stringify({
      id_token: tokenFromRaw(headerJson, JSON.stringify(defaultClaims(stored))),
      token_type: 'Bearer', expires_in: 3600, access_token: 'access-token',
    }),
  });
}

function cookiePair(response, name) {
  const list = response.headers.getSetCookie?.() ?? [response.headers.get('set-cookie') ?? ''];
  const found = list.find(value => value.startsWith(name + '='));
  return found ? found.split(';')[0] : '';
}

async function oidcAttempt(respond, { omitCode = false } = {}) {
  stub.respond = respond;
  const started = await fetch(origin + '/api/v1/auth/sso/start', { redirect: 'manual' });
  assert.equal(started.status, 302, await started.clone().text());
  const tx = cookiePair(started, 'surf_oidc_tx_alpha');
  assert.ok(tx.startsWith('surf_oidc_tx_alpha='));
  const authorizeUrl = started.headers.get('location');
  const state = new URL(authorizeUrl).searchParams.get('state');
  if (omitCode) {
    const callback = await fetch(origin + `/api/v1/auth/sso/callback?state=${encodeURIComponent(state)}`, {
      redirect: 'manual', headers: { cookie: tx },
    });
    return { response: callback, started, tx, authorizeUrl };
  }
  const authorized = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(authorized.status, 302, await authorized.clone().text());
  const callbackUrl = authorized.headers.get('location');
  const callback = await fetch(callbackUrl, { redirect: 'manual', headers: { cookie: tx } });
  return { response: callback, started, tx, authorizeUrl, callbackUrl };
}

async function directAttempt(company, respond, { omitCode = false, db: database } = {}) {
  stub.respond = respond;
  const env = {
    ...directEnv,
    ...(database ? { DB: database } : {}),
    SURF_COMPANY: JSON.stringify(company),
  };
  const started = await worker.fetch(new Request('http://127.0.0.1/api/v1/auth/sso/start'), env, {});
  assert.equal(started.status, 302);
  const tx = cookiePair(started, 'surf_oidc_tx_alpha');
  assert.ok(tx.startsWith('surf_oidc_tx_alpha='));
  const authorizeUrl = started.headers.get('location');
  const state = new URL(authorizeUrl).searchParams.get('state');
  if (omitCode) {
    const callback = await worker.fetch(new Request(
      `http://127.0.0.1/api/v1/auth/sso/callback?state=${encodeURIComponent(state)}`,
      { headers: { cookie: tx } },
    ), env, {});
    return { response: callback };
  }
  const authorized = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(authorized.status, 302);
  const callbackUrl = authorized.headers.get('location');
  const callback = await worker.fetch(new Request(callbackUrl, { headers: { cookie: tx } }), env, {});
  return { response: callback };
}

async function coreSnapshot() {
  const results = await db.batch([
    db.prepare('SELECT count(*) AS n FROM operations'),
    db.prepare('SELECT count(*) AS n FROM tickets'),
    db.prepare('SELECT count(*) AS n FROM users'),
  ]);
  return results.map(entry => entry.results[0].n);
}

async function sessionTokens() {
  const [local, oidc] = await db.batch([
    db.prepare('SELECT token FROM local_sessions'),
    db.prepare('SELECT token FROM surf_oidc_sessions'),
  ]);
  return {
    local: new Set(local.results.map(row => row.token)),
    oidc: new Set(oidc.results.map(row => row.token)),
  };
}

async function expectOidcFailure(attemptPromise, code, message) {
  const before = await coreSnapshot();
  const sessionsBefore = await sessionTokens();
  const { response } = await attemptPromise;
  const text = await response.text();
  assert.equal(response.status, 401, `${response.status} ${text.slice(0, 300)}`);
  let body;
  try { body = JSON.parse(text); } catch { assert.fail(`invalid JSON failure: ${text.slice(0, 200)}`); }
  assert.equal(body.schemaVersion, 1);
  assert.equal(body.code, code);
  assert.equal(body.message, message);
  assert.equal(typeof body.correlationId, 'string');
  const audit = await db.prepare(
    "SELECT action,reason_code FROM access_events WHERE correlation_id=? AND action='oidc.login'",
  ).bind(body.correlationId).all();
  assert.ok(audit.results.some(row => row.reason_code === code), JSON.stringify(audit.results));
  assert.equal(audit.results.some(row => row.reason_code === 'OK'), false, JSON.stringify(audit.results));
  const sessionCookie = cookiePair(response, 'surf_session_alpha');
  assert.equal(sessionCookie, '');
  assert.deepEqual(await coreSnapshot(), before);
  const sessionsAfter = await sessionTokens();
  for (const token of sessionsAfter.local) {
    assert.ok(sessionsBefore.local.has(token), `new local session row: ${token}`);
  }
  for (const token of sessionsAfter.oidc) {
    assert.ok(sessionsBefore.oidc.has(token), `new oidc session row: ${token}`);
  }
  return body;
}

function deactivateBeforeSessionBatch(realDb, userId) {
  let armed = true;
  const sqls = new WeakMap();
  const wrapStatement = (statement, sql) => new Proxy(statement, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key === 'bind' && typeof value === 'function') {
        return (...args) => {
          const bound = Reflect.apply(value, target, args);
          sqls.set(bound, sql);
          return bound;
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const wrapSession = (session) => new Proxy(session, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key === 'prepare' && typeof value === 'function') {
        return (sql) => {
          const statement = Reflect.apply(value, target, [sql]);
          sqls.set(statement, String(sql));
          return wrapStatement(statement, String(sql));
        };
      }
      if (key === 'batch' && typeof value === 'function') {
        return async (statements) => {
          const combined = statements.map((statement) => sqls.get(statement) ?? '').join('\n');
          if (armed && combined.includes('INSERT INTO local_sessions(token,user_id,expires_at)')) {
            armed = false;
            await target.prepare('UPDATE users SET active=0 WHERE id=?').bind(userId).run();
          }
          return Reflect.apply(value, target, [statements]);
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return new Proxy(realDb, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key === 'withSession' && typeof value === 'function') {
        return (...args) => wrapSession(Reflect.apply(value, target, args));
      }
      if (key === 'prepare' && typeof value === 'function') {
        return (sql) => {
          const statement = Reflect.apply(value, target, [sql]);
          sqls.set(statement, String(sql));
          return wrapStatement(statement, String(sql));
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

before(async () => {
  stub = {
    clientId: 'client-1',
    clientSecret: 'secret-1',
    codes: new Map(),
    jwksKeys: [publicJwk('k1'), publicJwk('k2')],
    respond: null,
    origin: '',
    issuer: '',
  };
  const send = (response, status, contentType, body) => {
    response.writeHead(status, { 'content-type': contentType, connection: 'close' });
    response.end(body);
  };
  const sendJson = (response, status, value) => send(response, status, 'application/json', JSON.stringify(value));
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
        sendJson(response, 200, { keys: stub.jwksKeys });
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
        target.searchParams.set('state', params.state ?? '');
        response.writeHead(302, { location: target.toString(), connection: 'close' });
        response.end();
        return;
      }
      if (url.pathname === '/oidc/token' && request.method === 'POST') {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        const expected = 'Basic ' + Buffer.from(`${stub.clientId}:${stub.clientSecret}`).toString('base64');
        if (request.headers.authorization !== expected) {
          sendJson(response, 401, { error: 'invalid_client' });
          return;
        }
        const stored = stub.codes.get(body.get('code'));
        if (!stored || stored.used || body.get('grant_type') !== 'authorization_code' ||
            body.get('client_id') !== stored.clientId || body.get('redirect_uri') !== stored.redirectUri) {
          sendJson(response, 400, { error: 'invalid_grant' });
          return;
        }
        const verifier = body.get('code_verifier');
        if (!verifier || sha256b64url(verifier) !== stored.challenge) {
          sendJson(response, 400, { error: 'invalid_grant' });
          return;
        }
        stored.used = true;
        const accessToken = `access-${randomBytes(8).toString('hex')}`;
        const output = await stub.respond({ stored, accessToken });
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
  stub.origin = `http://127.0.0.1:${server.address().port}`;
  stub.issuer = stub.origin + '/oidc';
  stub.server = server;

  app = await start({
    environment: 'development',
    company: {
      id: 'alpha',
      mode: 'demo',
      oidc: {
        provider: 'okta',
        issuer: stub.issuer,
        clientId: stub.clientId,
        clientSecret: stub.clientSecret,
        subjectClaim: 'sub',
        scopes: ['openid', 'profile', 'email'],
        requireMfa: false,
        requireVerifiedEmail: false,
        clockSkewSeconds: 60,
        disableLocalLogin: false,
      },
    },
  });
  origin = app.url.origin;
  db = app.db;
  const bindings = await app.mf.getBindings();
  bindingsSnapshot = bindings;
  baseCompany = JSON.parse(bindings.SURF_COMPANY);
  directEnv = {
    DB: await app.mf.getD1Database('DB'),
    ATTACHMENTS: await app.mf.getR2Bucket('ATTACHMENTS'),
    ATTACHMENT_SIGNING_KEY: bindings.ATTACHMENT_SIGNING_KEY,
    CHAT_SIGNING_SECRET: bindings.CHAT_SIGNING_SECRET,
    SURF_ENVIRONMENT: 'development',
  };
  const module = await import(pathToFileURL(join(root, 'dist/index.js')).href);
  worker = module.default;
  await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES ('alice-oidc',?,?, 'Alice OIDC','admin','IT',1,'alice@example.test')`)
    .bind(stub.issuer, 'sub-alice').run();
});

after(async () => {
  if (app) await app.mf.dispose().catch(() => {});
  if (stub?.server) {
    stub.server.closeAllConnections?.();
    await new Promise(resolve => stub.server.close(resolve));
  }
});

test('ID token envelope and header structure checks', async () => {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'kid-1' }));
  const payload = b64url(JSON.stringify({ iss: stub.issuer, sub: 'sub-alice', aud: 'client-1' }));
  const cases = [
    {
      name: 'segment count', idToken: `${header}.${payload}`,
      respond: validTokenResponse({}),
    },
  ];
  // Return a raw id_token as the token endpoint payload.
  const withIdToken = idToken => () => ({
    status: 200, contentType: 'application/json',
    text: JSON.stringify({ id_token: idToken, token_type: 'Bearer', expires_in: 3600, access_token: 'access-token' }),
  });

  await expectOidcFailure(oidcAttempt(withIdToken(`${header}.${payload}`)),
    'OIDC_TOKEN_ERROR', 'ID トークンの形式が不正です。');
  await expectOidcFailure(oidcAttempt(withIdToken(`.${payload}.AA`)),
    'OIDC_TOKEN_ERROR', 'ID トークンの形式が不正です。');
  await expectOidcFailure(oidcAttempt(withIdToken(`${header}..AA`)),
    'OIDC_TOKEN_ERROR', 'ID トークンの形式が不正です。');

  await expectOidcFailure(oidcAttempt(headerTokensResponse('null')),
    'OIDC_TOKEN_ERROR', 'ID トークンのヘッダーが不正です。');
  await expectOidcFailure(oidcAttempt(headerTokensResponse('"header"')),
    'OIDC_TOKEN_ERROR', 'ID トークンのヘッダーが不正です。');
  await expectOidcFailure(oidcAttempt(headerTokensResponse('[]')),
    'OIDC_TOKEN_ERROR', 'ID トークンのヘッダーが不正です。');

  await expectOidcFailure(oidcAttempt(({ stored }) => ({
    status: 200, contentType: 'application/json',
    text: JSON.stringify({
      id_token: tokenFromRaw(JSON.stringify({ alg: 'RS256', kid: null }), JSON.stringify(defaultClaims(stored))),
      token_type: 'Bearer', expires_in: 3600, access_token: 'access-token',
    }),
  })), 'OIDC_KEY_UNKNOWN', 'ID トークンの署名鍵を確認できません。');

  stub.jwksKeys = [publicJwk('k2', '')];
  try {
    await expectOidcFailure(oidcAttempt(({ stored }) => ({
      status: 200, contentType: 'application/json',
      text: JSON.stringify({
        id_token: tokenFromJson(JSON.stringify(defaultClaims(stored)), {
          keyId: 'k2', header: { kid: '' },
        }),
        token_type: 'Bearer', expires_in: 3600, access_token: 'access-token',
      }),
    })), 'OIDC_KEY_UNKNOWN', 'ID トークンの署名鍵を確認できません。');
  } finally {
    stub.jwksKeys = [publicJwk('k1'), publicJwk('k2')];
  }

  stub.jwksKeys = [{ kty: 'RSA', use: 'sig', alg: 'RS256', kid: 'kid-bad', n: 'bad', e: 'AQAB' }];
  try {
    await expectOidcFailure(oidcAttempt(({ stored }) => ({
      status: 200, contentType: 'application/json',
      text: JSON.stringify({
        id_token: tokenFromJson(JSON.stringify(defaultClaims(stored)), {
          keyId: 'k1', header: { kid: 'kid-bad' },
        }),
        token_type: 'Bearer', expires_in: 3600, access_token: 'access-token',
      }),
    })), 'OIDC_KEY_UNKNOWN', 'ID トークンの署名鍵を確認できません。');
  } finally {
    stub.jwksKeys = [publicJwk('k1'), publicJwk('k2')];
  }
  void cases;
});

test('ID token payload shape and numeric time checks', async () => {
  await expectOidcFailure(oidcAttempt(tokenPayloadResponse(tokenFromJson('null'))),
    'OIDC_TOKEN_ERROR', 'ID トークンの内容が不正です。');
  await expectOidcFailure(oidcAttempt(tokenPayloadResponse(tokenFromJson('"payload"'))),
    'OIDC_TOKEN_ERROR', 'ID トークンの内容が不正です。');
  await expectOidcFailure(oidcAttempt(tokenPayloadResponse(tokenFromJson('[]'))),
    'OIDC_TOKEN_ERROR', 'ID トークンの内容が不正です。');

  await expectOidcFailure(oidcAttempt(rawClaimsResponse({ exp: '__INF__' }, { __INF__: '1e999' })),
    'OIDC_TOKEN_EXPIRED', 'ID トークンの有効期限が切れています。');
  await expectOidcFailure(oidcAttempt(rawClaimsResponse({ nbf: '__NINF__' }, { __NINF__: '-1e999' })),
    'OIDC_TOKEN_NOT_YET_VALID', 'ID トークンはまだ有効ではありません。');
  await expectOidcFailure(oidcAttempt(rawClaimsResponse({ iat: '__NINF__' }, { __NINF__: '-1e999' })),
    'OIDC_TOKEN_NOT_YET_VALID', 'ID トークンはまだ有効ではありません。');
});

test('ID token subject claim checks for sub and oid_tid mappings', async () => {
  await expectOidcFailure(oidcAttempt(rawClaimsResponse({ sub: '' })),
    'OIDC_SUBJECT_INVALID', 'ID トークンの利用者識別子が不正です。');

  const oidTidCompany = {
    ...baseCompany,
    oidc: { ...baseCompany.oidc, subjectClaim: 'oid_tid' },
  };
  await expectOidcFailure(directAttempt(oidTidCompany, rawClaimsResponse({ oid: '', tid: 'tenant-1' })),
    'OIDC_SUBJECT_INVALID', 'ID トークンの利用者識別子が不正です。');
  await expectOidcFailure(directAttempt(oidTidCompany, rawClaimsResponse({ oid: 'oid-1', tid: undefined })),
    'OIDC_SUBJECT_INVALID', 'ID トークンの利用者識別子が不正です。');
  await expectOidcFailure(directAttempt(oidTidCompany, rawClaimsResponse({ oid: 'oid-1', tid: '' })),
    'OIDC_SUBJECT_INVALID', 'ID トークンの利用者識別子が不正です。');
});

test('token endpoint response checks reject malformed and errored token payloads', async () => {
  const rawResponse = (text) => () => ({
    status: 200, contentType: 'application/json', text,
  });
  await expectOidcFailure(oidcAttempt(rawResponse('null')),
    'OIDC_TOKEN_ERROR', '認証トークンを取得できません。');

  await expectOidcFailure(oidcAttempt(({ stored, accessToken }) => {
    const claims = defaultClaims(stored, accessToken);
    return {
      status: 200, contentType: 'application/json',
      text: JSON.stringify({
        error: 'invalid_grant', id_token: signClaims(claims),
        token_type: 'Bearer', access_token: accessToken,
      }),
    };
  }), 'OIDC_TOKEN_ERROR', '認証トークンを取得できません。');

  await expectOidcFailure(oidcAttempt(rawResponse(JSON.stringify({ id_token: 123 }))),
    'OIDC_TOKEN_ERROR', '認証トークンを取得できません。');
  await expectOidcFailure(oidcAttempt(rawResponse(JSON.stringify({ id_token: '' }))),
    'OIDC_TOKEN_ERROR', '認証トークンを取得できません。');
});

test('callback flow requires a code after consuming state', async () => {
  await expectOidcFailure(oidcAttempt(validTokenResponse(), { omitCode: true }),
    'OIDC_TOKEN_ERROR', '認証コードがありません。');
});

test('callback flow refuses when the user becomes inactive before the session batch', async () => {
  try {
    await expectOidcFailure(directAttempt(baseCompany, validTokenResponse(), {
      db: deactivateBeforeSessionBatch(directEnv.DB, 'alice-oidc'),
    }), 'OIDC_SUBJECT_INACTIVE', 'このアカウントは無効です。');
  } finally {
    await db.prepare("UPDATE users SET active=1 WHERE id='alice-oidc'").run();
  }
});
