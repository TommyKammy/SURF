import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { chromeAvailable, describePage, installTrace, sleep } from './chrome.mjs';
import { browser, site } from './company-helpers.mjs';

const keyPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const kid = 'ui-kid-1';
const b64url = value => Buffer.from(value).toString('base64url');
const sha256b64url = value => createHash('sha256').update(value).digest('base64url');
const atHash = value => createHash('sha256').update(value).digest().subarray(0, 16).toString('base64url');

function signJwt(header, claims) {
  const head = b64url(JSON.stringify(header));
  const body = b64url(JSON.stringify(claims));
  const data = `${head}.${body}`;
  const signature = createSign('RSA-SHA256').update(data).sign(keyPair.privateKey);
  return `${data}.${signature.toString('base64url')}`;
}

async function startIdp(t, { subject: initialSubject }) {
  const stub = { origin: '', issuer: '', clientId: 'ui-client', subject: initialSubject };
  const codes = new Map();
  let origin = '';
  let issuer = '';
  const server = createServer(async (request, response) => {
    const sendJson = (status, value) => {
      response.writeHead(status, { 'content-type': 'application/json', 'connection': 'close' });
      response.end(JSON.stringify(value));
    };
    try {
      const url = new URL(request.url, origin);
      if (url.pathname === '/oidc/.well-known/openid-configuration') {
        sendJson(200, {
          issuer,
          authorization_endpoint: issuer + '/authorize',
          token_endpoint: issuer + '/token',
          jwks_uri: issuer + '/jwks',
          end_session_endpoint: issuer + '/logout',
        });
        return;
      }
      if (url.pathname === '/oidc/jwks') {
        const jwk = keyPair.publicKey.export({ format: 'jwk' });
        sendJson(200, { keys: [{ kty: 'RSA', use: 'sig', alg: 'RS256', kid, n: jwk.n, e: jwk.e }] });
        return;
      }
      if (url.pathname === '/oidc/authorize') {
        const params = url.searchParams;
        const code = randomBytes(12).toString('hex');
        codes.set(code, {
          redirectUri: params.get('redirect_uri'),
          challenge: params.get('code_challenge'),
          nonce: params.get('nonce'),
          clientId: params.get('client_id'),
        });
        const target = new URL(params.get('redirect_uri'));
        target.searchParams.set('code', code);
        target.searchParams.set('state', params.get('state'));
        response.writeHead(302, { location: target.toString(), connection: 'close' });
        response.end();
        return;
      }
      if (url.pathname === '/oidc/token' && request.method === 'POST') {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = new URLSearchParams(Buffer.concat(chunks).toString());
        const stored = codes.get(body.get('code'));
        if (!stored || !body.get('code_verifier') ||
            sha256b64url(body.get('code_verifier')) !== stored.challenge ||
            body.get('redirect_uri') !== stored.redirectUri ||
            body.get('client_id') !== stored.clientId) {
          sendJson(400, { error: 'invalid_grant' });
          return;
        }
        codes.delete(body.get('code'));
        const accessToken = `ui-access-${randomBytes(8).toString('hex')}`;
        const now = Math.floor(Date.now() / 1000);
        const claims = {
          iss: issuer,
          sub: stub.subject,
          aud: stored.clientId,
          exp: now + 600,
          iat: now,
          nonce: stored.nonce,
          amr: ['pwd', 'mfa'],
          email: 'ui@example.test',
          email_verified: true,
          at_hash: atHash(accessToken),
        };
        const idToken = signJwt({ alg: 'RS256', typ: 'JWT', kid }, claims);
        sendJson(200, { access_token: accessToken, id_token: idToken, token_type: 'Bearer', expires_in: 3600 });
        return;
      }
      sendJson(404, { error: 'not_found' });
    } catch {
      try { sendJson(500, { error: 'stub_failed' }); } catch { /* response closed */ }
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  issuer = origin + '/oidc';
  stub.origin = origin;
  stub.issuer = issuer;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve()));
  });
  return stub;
}

async function addSsoAdmin(app, stub) {
  await app.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department)
    VALUES ('sso-admin',?,?,'SSO 管理者','admin','IT')`).bind(stub.issuer, stub.subject).run();
}

function page(evaluate) {
  async function wait(expression) {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      try {
        if (await evaluate(expression)) return;
      } catch { /* execution context replaced during navigation or render */ }
      await sleep(50);
    }
    assert.fail(expression + ' / ' + await evaluate('location.href + document.body.innerText.slice(0,300)').catch(() => 'unavailable') + '\n' + await describePage(evaluate));
  }
  return { evaluate, wait };
}

async function waitSignedIn(browserPage, origin) {
  await browserPage.wait(
    `location.origin===${JSON.stringify(origin)} && location.hash==='#home' && ` +
    `document.readyState==='complete' && !!document.querySelector('#account') && !document.querySelector('#account').hidden`,
  );
}

async function signInWithSso(browserPage, origin) {
  const link = '.login-card a[href="/api/v1/auth/sso/start"]';
  await browserPage.wait(`!!document.querySelector('${link}')`);
  assert.match(await browserPage.evaluate(`document.querySelector('${link}').textContent`), /SSO でサインイン/);
  await browserPage.evaluate(`document.querySelector('${link}').click()`);
  await waitSignedIn(browserPage, origin);
}

test('Chrome SSO logout calls the OIDC logout endpoint and returns to the SSO sign-in card', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async t => {
  const stub = await startIdp(t, { subject: 'sub-ui-admin' });
  const app = await site(t, 'alpha', {
    mode: 'locked',
    oidc: { provider: 'okta', issuer: stub.issuer, clientId: stub.clientId },
  });
  await addSsoAdmin(app, stub);
  const posts = [];
  await browser(t, async ({ cdp, evaluate }) => {
    cdp.on('Network.requestWillBeSent', event => {
      if (event.request.method === 'POST') posts.push(new URL(event.request.url).pathname);
    });
    const ui = page(evaluate);
    await cdp.send('Page.navigate', { url: app.origin });
    await signInWithSso(ui, app.origin);
    await evaluate("document.querySelector('#account').click()");
    await ui.wait(`!!document.querySelector('dialog[open] .account-menu button[data-action="logout"]')`);
    await evaluate(`document.querySelector('dialog[open] .account-menu button[data-action="logout"]').click()`);
    await ui.wait(`!!document.querySelector('.login-card a[href="/api/v1/auth/sso/start"]')`);
    assert.match(await evaluate(`document.querySelector('.login-card a[href="/api/v1/auth/sso/start"]').textContent`), /SSO でサインイン/);
  });
  const audit = await app.db.prepare(
    "SELECT actor_id,action,reason_code FROM access_events WHERE action='oidc.logout'",
  ).first();
  assert.deepEqual(audit, { actor_id: 'sso-admin', action: 'oidc.logout', reason_code: 'OK' });
  assert.ok(posts.includes('/api/v1/auth/sso/logout'), JSON.stringify(posts));
  assert.ok(!posts.includes('/api/v1/local/logout'), JSON.stringify(posts));
});

test('Chrome demo OIDC logout follows the active authentication method', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async t => {
  const stub = await startIdp(t, { subject: 'sub-demo-admin' });
  const app = await site(t, 'alpha', {
    mode: 'demo',
    oidc: {
      provider: 'okta',
      issuer: stub.issuer,
      clientId: stub.clientId,
      disableLocalLogin: false,
    },
  });
  await app.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department)
    VALUES ('sso-demo',?,?,'SSO デモ','admin','IT')`).bind(stub.issuer, stub.subject).run();
  const posts = [];
  await browser(t, async ({ cdp, evaluate }) => {
    cdp.on('Network.requestWillBeSent', event => {
      if (event.request.method === 'POST') posts.push(new URL(event.request.url).pathname);
    });
    const ui = page(evaluate);
    await cdp.send('Page.navigate', { url: app.origin + '/api/v1/auth/sso/start' });
    await waitSignedIn(ui, app.origin);
    assert.equal(await evaluate("fetch('/api/v1/me').then(r=>r.json()).then(d=>d.user.auth_method)"), 'oidc');
    await evaluate("document.querySelector('#account').click()");
    await ui.wait(`!!document.querySelector('dialog[open] .account-menu button[data-action="logout"]')`);
    await evaluate(`document.querySelector('dialog[open] .account-menu button[data-action="logout"]').click()`);
    await ui.wait(`!!document.querySelector('.login-card [data-action="login"][data-id="admin"]')`);
    await evaluate(`document.querySelector('.login-card [data-action="login"][data-id="admin"]').click()`);
    await waitSignedIn(ui, app.origin);
    assert.equal(await evaluate("fetch('/api/v1/me').then(r=>r.json()).then(d=>d.user.auth_method)"), 'local');
    await evaluate("document.querySelector('#account').click()");
    await ui.wait(`!!document.querySelector('dialog[open] .account-menu button[data-action="logout"]')`);
    await evaluate(`document.querySelector('dialog[open] .account-menu button[data-action="logout"]').click()`);
    await ui.wait(`!!document.querySelector('.login-card [data-action="login"][data-id="admin"]')`);
  });
  const logoutAudit = await app.db.prepare(
    "SELECT actor_id,action,reason_code FROM access_events WHERE action='oidc.logout'",
  ).all();
  assert.deepEqual(logoutAudit.results, [{ actor_id: 'sso-demo', action: 'oidc.logout', reason_code: 'OK' }]);
  assert.equal(posts.filter(path => path === '/api/v1/auth/sso/logout').length, 1, JSON.stringify(posts));
  assert.equal(posts.filter(path => path === '/api/v1/local/logout').length, 1, JSON.stringify(posts));
});

test('Chrome Entra directory sync completes when local accounts are disabled by OIDC', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async t => {
  const stub = await startIdp(t, { subject: 'sub-sync-admin' });
  const app = await site(t, 'alpha', {
    entraLinks: { employee: 'requester', boss: 'manager' },
    oidc: {
      provider: 'oidc',
      issuer: stub.issuer,
      clientId: stub.clientId,
      disableLocalLogin: true,
    },
  });
  await addSsoAdmin(app, stub);
  assert.equal((await fetch(app.origin + '/api/v1/local/accounts')).status, 404);
  await browser(t, async ({ cdp, evaluate }) => {
    const ui = page(evaluate);
    await cdp.send('Page.navigate', { url: app.origin });
    await signInWithSso(ui, app.origin);
    await evaluate("location.hash='#users'");
    await ui.wait(`!!document.querySelector('[data-action="entra-sync"]')`);
    await evaluate(`document.querySelector('[data-action="entra-sync"]').click()`);
    await ui.wait("!!document.querySelector('#entra-preview textarea')");
    const employee = { externalId: 'employee', department: '開発', managerExternalId: 'boss', active: true };
    await evaluate(`document.querySelector('#entra-preview textarea').value=${JSON.stringify(JSON.stringify([employee]))}`);
    await evaluate(`document.querySelector('#entra-preview button').click()`);
    await ui.wait("document.querySelector('#entra-apply')?.innerText.includes('開発')");
    await evaluate(`document.querySelector('#entra-apply button').click()`);
    await ui.wait("!document.querySelector('dialog[open]')");
    await ui.wait("document.querySelector('#toast')?.innerText.includes('同期を反映しました。承認先の再確認件数')");
    await ui.wait("document.querySelector('#main')?.innerText.includes('開発')");
  });
  const row = await app.db.prepare("SELECT department,manager_id FROM users WHERE id='requester'").first();
  assert.deepEqual(row, { department: '開発', manager_id: 'manager' });
});

test('Chrome two tabs sync an OIDC login and log out from the first tab', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async t => {
  const stub = await startIdp(t, { subject: 'sub-tab-sso' });
  const app = await site(t, 'alpha', {
    mode: 'demo',
    oidc: {
      provider: 'okta',
      issuer: stub.issuer,
      clientId: stub.clientId,
      disableLocalLogin: false,
    },
  });
  await app.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department)
    VALUES ('sso-demo',?,?,'SSO デモ','admin','IT')`).bind(stub.issuer, stub.subject).run();
  await browser(t, async ({ cdp, evaluate }) => {
    const uiA = page(evaluate);
    await cdp.send('Page.navigate', { url: app.origin });
    await uiA.wait(`!!document.querySelector('.login-card [data-action="login"][data-id="admin"]')`);
    await evaluate(`document.querySelector('.login-card [data-action="login"][data-id="admin"]').click()`);
    await waitSignedIn(uiA, app.origin);
    const localMe = await evaluate("fetch('/api/v1/me').then(r=>r.json()).then(d=>d.user)");
    assert.equal(localMe.id, 'admin');
    assert.equal(localMe.auth_method, 'local');
    assert.match(await evaluate("document.querySelector('#account').innerText"), /高橋/);
    await evaluate('window.__tabA = true');
    await evaluate("document.cookie='prev_surf_sso_sync_alpha=1; Path=/'");
    await evaluate("document.cookie='surf_sso_sync_bravo=1; Path=/'");
    await evaluate(`(() => {
      window.__syncMessages = 0;
      window.__syncReceiver = new BroadcastChannel('surf-local-session');
      window.__syncReceiver.addEventListener('message', event => {
        if (event.data === 'session-changed') window.__syncMessages++;
      });
    })()`);

    const created = await cdp.send('Target.createTarget', { url: app.origin + '/api/v1/auth/sso/start' });
    const attached = await cdp.send('Target.attachToTarget', { targetId: created.targetId, flatten: true });
    const sessionB = attached.sessionId;
    assert.ok(sessionB);
    await cdp.send('Runtime.enable', {}, sessionB);
    const evaluateB = async expression => {
      const result = await cdp.send('Runtime.evaluate', {
        expression, returnByValue: true, awaitPromise: true, userGesture: true,
      }, sessionB);
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    };
    const uiB = page(evaluateB);
    await waitSignedIn(uiB, app.origin);
    const oidcMeB = await evaluateB("fetch('/api/v1/me').then(r=>r.json()).then(d=>d.user)");
    assert.equal(oidcMeB.id, 'sso-demo');
    assert.equal(oidcMeB.auth_method, 'oidc');

    await uiA.wait("document.querySelector('#account')?.innerText.includes('SSO デモ')");
    assert.equal(await evaluate('window.__tabA === true'), true);
    const oidcMeA = await evaluate("fetch('/api/v1/me').then(r=>r.json()).then(d=>d.user)");
    assert.equal(oidcMeA.id, 'sso-demo');
    assert.equal(oidcMeA.auth_method, 'oidc');
    await sleep(300);
    assert.equal(await evaluate("document.cookie.split('; ').includes('surf_sso_sync_alpha=1')"), false);
    assert.equal(await evaluateB("document.cookie.split('; ').includes('surf_sso_sync_alpha=1')"), false);
    assert.equal(await evaluate("document.cookie.split('; ').includes('prev_surf_sso_sync_alpha=1')"), true);
    assert.equal(await evaluate("document.cookie.split('; ').includes('surf_sso_sync_bravo=1')"), true);
    assert.equal(await evaluate('window.__syncMessages'), 1);

    const posts = [];
    cdp.on('Network.requestWillBeSent', event => {
      if (event.request.method === 'POST') posts.push(new URL(event.request.url).pathname);
    });
    await evaluate("document.querySelector('#account').click()");
    await uiA.wait(`!!document.querySelector('dialog[open] .account-menu button[data-action="logout"]')`);
    await evaluate(`document.querySelector('dialog[open] .account-menu button[data-action="logout"]').click()`);
    await uiA.wait(`!!document.querySelector('.login-card [data-action="login"][data-id="admin"]')`);
    await uiB.wait(`!!document.querySelector('.login-card [data-action="login"][data-id="admin"]')`);
    assert.equal(posts.filter(path => path === '/api/v1/auth/sso/logout').length, 1, JSON.stringify(posts));
    assert.equal(posts.filter(path => path === '/api/v1/local/logout').length, 0, JSON.stringify(posts));
  });
  const audit = await app.db.prepare(
    "SELECT actor_id,action,reason_code FROM access_events WHERE action='oidc.logout'",
  ).all();
  assert.deepEqual(audit.results, [{ actor_id: 'sso-demo', action: 'oidc.logout', reason_code: 'OK' }]);
});

test('Chrome two tabs refetch a stale OIDC me response after consuming the sync cookie', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async t => {
  const stub = await startIdp(t, { subject: 'sub-one' });
  const app = await site(t, 'alpha', {
    mode: 'demo',
    oidc: {
      provider: 'okta',
      issuer: stub.issuer,
      clientId: stub.clientId,
      disableLocalLogin: false,
    },
  });
  await app.db.batch([
    app.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department)
      VALUES ('sso-one',?,?,'SSO 一人目','admin','IT')`).bind(stub.issuer, 'sub-one'),
    app.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department)
      VALUES ('sso-two',?,?,'SSO 二人目','admin','IT')`).bind(stub.issuer, 'sub-two'),
  ]);
  await browser(t, async ({ cdp, evaluate }) => {
    const uiA = page(evaluate);
    await cdp.send('Page.navigate', { url: app.origin + '/api/v1/auth/sso/start' });
    await waitSignedIn(uiA, app.origin);
    assert.match(await evaluate("document.querySelector('#account').innerText"), /SSO 一人目/);

    await evaluate(`(() => {
      const originalFetch = window.fetch.bind(window);
      window.__meCallsA = 0;
      window.__meGotResponseA = false;
      window.__releaseMeA = null;
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.endsWith('/api/v1/me') && window.__meCallsA++ === 0) {
          const response = originalFetch(input, init);
          response.then(() => { window.__meGotResponseA = true; }, () => {});
          return new Promise((resolve, reject) => {
            let settled = false;
            const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
            const finish = (fn) => (value) => {
              if (settled) return;
              settled = true;
              signal?.removeEventListener?.('abort', onAbort);
              fn(value);
            };
            const ok = finish(resolve), fail = finish(reject);
            const onAbort = () => fail(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
            if (signal?.aborted) onAbort();
            else signal?.addEventListener?.('abort', onAbort, { once: true });
            response.then(undefined, fail);
            window.__releaseMeA = () => { response.then(ok, fail); };
          });
        }
        return originalFetch(input, init);
      };
    })()`);
    await evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))");
    await uiA.wait("window.__meCallsA === 1 && window.__meGotResponseA === true && typeof window.__releaseMeA === 'function'");

    stub.subject = 'sub-two';
    const created = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const attached = await cdp.send('Target.attachToTarget', { targetId: created.targetId, flatten: true });
    const sessionB = attached.sessionId;
    await cdp.send('Page.enable', {}, sessionB);
    await cdp.send('Runtime.enable', {}, sessionB);
    await installTrace(cdp, sessionB);
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const originalFetch = window.fetch.bind(window);
        window.__meCallsB = 0;
        window.__releaseMeB = null;
        window.fetch = (input, init) => {
          const url = typeof input === 'string' ? input : input.url;
          if (url.endsWith('/api/v1/me') && window.__meCallsB++ === 0) {
            const response = originalFetch(input, init);
            return new Promise((resolve, reject) => {
              let settled = false;
              const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
              const finish = (fn) => (value) => {
                if (settled) return;
                settled = true;
                signal?.removeEventListener?.('abort', onAbort);
                fn(value);
              };
              const ok = finish(resolve), fail = finish(reject);
              const onAbort = () => fail(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
              if (signal?.aborted) onAbort();
              else signal?.addEventListener?.('abort', onAbort, { once: true });
              response.then(undefined, fail);
              window.__releaseMeB = () => { response.then(ok, fail); };
            });
          }
          return originalFetch(input, init);
        };
      })();`,
    }, sessionB);
    await cdp.send('Page.navigate', { url: app.origin + '/api/v1/auth/sso/start' }, sessionB);
    const evaluateB = async expression => {
      const result = await cdp.send('Runtime.evaluate', {
        expression, returnByValue: true, awaitPromise: true, userGesture: true,
      }, sessionB);
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    };
    const uiB = page(evaluateB);
    await uiB.wait(
      `location.origin===${JSON.stringify(app.origin)} && window.__meCallsB >= 1 && ` +
      `typeof window.__releaseMeB === 'function'`,
    );
    assert.equal(await evaluate("document.cookie.split('; ').includes('surf_sso_sync_alpha=1')"), true);

    await evaluate('window.__releaseMeA()');
    await uiA.wait("document.querySelector('#account')?.innerText.includes('SSO 二人目')");
    assert.equal(await evaluate("window.__meCallsA"), 2);
    assert.equal(await evaluate("document.cookie.split('; ').includes('surf_sso_sync_alpha=1')"), false);
    assert.equal(await evaluate("document.querySelector('#account').innerText.includes('SSO 一人目')"), false);

    await evaluateB('window.__releaseMeB()');
    await uiB.wait("document.querySelector('#account')?.innerText.includes('SSO 二人目')");
    assert.equal(await evaluateB("document.cookie.split('; ').includes('surf_sso_sync_alpha=1')"), false);
  });
});
