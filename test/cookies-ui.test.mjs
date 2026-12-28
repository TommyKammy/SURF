import assert from 'node:assert/strict';
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { browser } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';

const CLIENT_ID = 'cookies-ui-client';
const ISSUER = 'https://idp.example.test/oidc';
const KID = 'cookies-ui-kid';
const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });

function signJwt(claims) {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID })).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const data = `${head}.${body}`;
  const signature = createSign('RSA-SHA256').update(data).sign(keyPair.privateKey);
  return `${data}.${signature.toString('base64url')}`;
}

function createIdp() {
  const codes = new Map();
  const subject = 'sub-browser';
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
      if (!stored || stored.used || form.get('client_id') !== CLIENT_ID ||
          form.get('redirect_uri') !== stored.redirectUri ||
          createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== stored.challenge) {
        return Response.json({ error: 'invalid_grant' }, { status: 400 });
      }
      stored.used = true;
      const now = Math.floor(Date.now() / 1000);
      const accessToken = 'access-' + randomBytes(8).toString('hex');
      return Response.json({
        access_token: accessToken,
        id_token: signJwt({
          iss: ISSUER,
          sub: subject,
          aud: CLIENT_ID,
          exp: now + 600,
          iat: now,
          nonce: stored.nonce,
          amr: ['pwd', 'mfa'],
          email: 'browser@example.test',
          email_verified: true,
          at_hash: createHash('sha256').update(accessToken).digest().subarray(0, 16).toString('base64url'),
        }),
        token_type: 'Bearer',
        expires_in: 3600,
      });
    }
    return new Response(null, { status: 404 });
  }
  function issueCode(params) {
    const code = randomBytes(12).toString('hex');
    codes.set(code, {
      challenge: params.get('code_challenge'),
      nonce: params.get('nonce'),
      redirectUri: params.get('redirect_uri'),
      used: false,
    });
    const target = new URL(params.get('redirect_uri'));
    target.searchParams.set('code', code);
    target.searchParams.set('state', params.get('state'));
    return target.toString();
  }
  return { outboundService, issueCode };
}

test('Chrome production login, update and logout work with Secure HttpOnly cookies and no document.cookie access', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async (t) => {
  const idp = createIdp();
  const app = await start({
    environment: 'production',
    company: {
      id: 'alpha',
      mode: 'locked',
      oidc: { provider: 'okta', issuer: ISSUER, clientId: CLIENT_ID },
    },
    outboundService: idp.outboundService,
  });
  t.after(() => app.mf.dispose());
  const origin = app.url.origin;
  await app.db.prepare(`INSERT INTO users(id,issuer,subject,name,email,role,department,active)
    VALUES ('browser-admin',?,?,'SSO 管理者','browser@example.test','admin','IT',1)`)
    .bind(ISSUER, 'sub-browser').run();

  let pausedError = null;
  const requests = [];
  await browser(t, async ({ cdp, evaluate, until }) => {
    await cdp.send('Network.enable');
    cdp.on('Network.requestWillBeSent', (event) => {
      if (event.request.method !== 'GET') {
        requests.push({
          method: event.request.method,
          path: new URL(event.request.url).pathname,
        });
      }
    });
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: 'https://idp.example.test/*', requestStage: 'Request' }],
    });
    cdp.on('Fetch.requestPaused', async (event) => {
      try {
        const url = new URL(event.request.url);
        if (url.origin !== 'https://idp.example.test' || url.pathname !== '/oidc/authorize') {
          await cdp.send('Fetch.continueRequest', { requestId: event.requestId });
          return;
        }
        const callbackUrl = idp.issueCode(url.searchParams);
        await cdp.send('Fetch.fulfillRequest', {
          requestId: event.requestId,
          responseCode: 302,
          responseHeaders: [
            { name: 'Location', value: callbackUrl },
            { name: 'Cache-Control', value: 'no-store' },
          ],
          body: '',
        });
      } catch (error) {
        pausedError = error;
      }
    });

    await cdp.send('Page.navigate', { url: origin });
    await until("!!document.querySelector('.login-card a[href=\"/api/v1/auth/sso/start\"]')");
    await evaluate("document.querySelector('.login-card a[href=\"/api/v1/auth/sso/start\"]').click()");
    await until(`location.origin===${JSON.stringify(origin)} && location.hash==='#home' &&
      document.readyState==='complete' && !!document.querySelector('#account') &&
      !document.querySelector('#account').hidden && !document.querySelector('#main').hasAttribute('aria-busy')`);
    assert.equal(pausedError, null, String(pausedError));

    assert.equal(await evaluate("document.cookie.includes('surf_session_alpha')"), false);
    assert.equal(await evaluate("document.cookie.includes('surf_sso_sync_alpha')"), false);
    assert.equal(await evaluate("document.cookie.includes('surf_oidc_tx_alpha')"), false);
    const { cookies } = await cdp.send('Network.getCookies', { urls: [origin] });
    const session = cookies.find((cookie) => cookie.name === 'surf_session_alpha');
    assert.ok(session, JSON.stringify(cookies));
    assert.equal(session.httpOnly, true);
    assert.equal(session.secure, true);
    assert.equal(session.sameSite, 'Strict');
    assert.equal(cookies.some((cookie) => cookie.name === 'surf_sso_sync_alpha'), false);
    assert.equal(cookies.some((cookie) => cookie.name === 'surf_oidc_tx_alpha'), false);

    await evaluate("location.hash='#settings?id=LANG'");
    await until("!!document.querySelector('#language-form [name=\"language\"]') && !document.querySelector('#main').hasAttribute('aria-busy')");
    await evaluate(`(() => {
      const select = document.querySelector('#language-form [name="language"]');
      select.value = 'en';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#language-form button.primary').click();
      return true;
    })()`);
    await until("document.documentElement.lang === 'en' && !document.querySelector('#main').hasAttribute('aria-busy')");
    assert.ok(requests.some((request) => request.method === 'PATCH' && request.path === '/api/v1/me'),
      JSON.stringify(requests));

    await evaluate("document.querySelector('#account').click()");
    await until("!!document.querySelector('dialog[open] .account-menu button[data-action=\"logout\"]')");
    await evaluate("document.querySelector('dialog[open] .account-menu button[data-action=\"logout\"]').click()");
    await until("!!document.querySelector('.login-card a[href=\"/api/v1/auth/sso/start\"]')");
    assert.equal(requests.filter((request) => request.method === 'POST' &&
      request.path === '/api/v1/auth/sso/logout').length, 1, JSON.stringify(requests));
    assert.equal(requests.filter((request) => request.method === 'POST' &&
      request.path === '/api/v1/local/logout').length, 0, JSON.stringify(requests));
    const afterLogout = await cdp.send('Network.getCookies', { urls: [origin] });
    assert.equal(afterLogout.cookies.some((cookie) => cookie.name === 'surf_session_alpha'), false);
    assert.equal(afterLogout.cookies.some((cookie) => cookie.name === 'surf_sso_sync_alpha'), false);
    await cdp.send('Fetch.disable');
  });

  assert.equal(pausedError, null, String(pausedError));
  const user = await app.db.prepare("SELECT language,version FROM users WHERE id = 'browser-admin'").first();
  assert.equal(user.language, 'en');
  assert.equal(user.version, 2);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), 0);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM surf_oidc_sessions').first('n'), 0);
});
