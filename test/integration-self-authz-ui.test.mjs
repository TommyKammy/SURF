import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { browser } from './company-helpers.mjs';
import { CHROME_BIN, chromeAvailable } from './chrome.mjs';

test('Chrome: processing a job that adds myself to a group succeeds without a sign-in error', {
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
  timeout: 120_000,
}, async (t) => {
  const app = await start({ environment: 'development' });
  t.after(async () => {
    await app?.mf.dispose();
  });
  const origin = app.url.origin;
  const operationKey = 'ui-self-group-' + crypto.randomUUID().slice(0, 8);
  const loginResponse = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(loginResponse.status, 200, await loginResponse.clone().text());
  const cookie = loginResponse.headers.get('set-cookie').split(';')[0];
  const created = await fetch(origin + '/api/v1/integrations/okta/jobs', {
    method: 'POST',
    headers: {
      origin, cookie, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      operationKey,
      kind: 'group.assign',
      payload: { localUserId: 'admin', groupId: 'helpdesk' },
      maxAttempts: 3,
    }),
  });
  assert.equal(created.status, 201, await created.clone().text());

  await browser(t, async ({ evaluate, until, go, signIn, load }) => {
    await load(origin + '/');
    await signIn('admin');
    await go('#integrations');
    await until('!!document.querySelector(\'[data-integration-action="process-jobs"]\')');
    assert.equal(await evaluate("document.body.innerText.includes('サインインが必要です。')"), false);
    await evaluate(`(() => {
      window.__selfAuthzSignInSeen = document.body.innerText.includes('サインインが必要です。');
      new MutationObserver(() => {
        if (document.body.innerText.includes('サインインが必要です。')) window.__selfAuthzSignInSeen = true;
      }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
      return true;
    })()`);

    await evaluate("document.querySelector('[data-integration-action=\"process-jobs\"]').click()");
    await until("document.querySelector('#toast')?.textContent.includes('ローカル連携の状態を更新しました。')");
    await until(`[...document.querySelectorAll('.integration-row')].some((row) =>
      row.textContent.includes(${JSON.stringify(operationKey)}) && row.textContent.includes('成功'))`);
    assert.match(await evaluate("document.querySelector('#toast').textContent"), /ローカル連携の状態を更新しました。/);
    assert.equal(await evaluate(`(() => {
      const row = [...document.querySelectorAll('.integration-row')]
        .find((node) => node.textContent.includes(${JSON.stringify(operationKey)}));
      return Boolean(row) && row.textContent.includes('成功')
        && row.querySelector('.integration-badge.state-succeeded') !== null;
    })()`), true);
    await evaluate('new Promise((resolve) => requestAnimationFrame(() => resolve(true)))');
    assert.equal(await evaluate('window.__selfAuthzSignInSeen'), false);
    assert.equal(await evaluate("document.body.innerText.includes('サインインが必要です。')"), false);
    assert.equal(await evaluate("!document.querySelector('[data-action=login]')"), true);
  });

  const row = await app.db.prepare('SELECT state FROM integration_jobs WHERE operation_key = ?')
    .bind(operationKey).first();
  assert.equal(row.state, 'succeeded');
  const membership = await app.db.prepare(
    "SELECT count(*) AS n FROM memberships WHERE user_id='admin' AND group_id='helpdesk'",
  ).first();
  assert.equal(Number(membership.n), 1);
});
