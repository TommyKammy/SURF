import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, site } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';

test('Chrome links, changes and explains identity links in Japanese and English at 390px', {
  skip: !chromeAvailable,
  timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha', {
    mode: 'demo',
    oidc: {
      provider: 'okta',
      issuer: 'https://idp.example.test/oidc',
      clientId: 'client-ui-identity',
      subjectClaim: 'sub',
      requireMfa: false,
      requireVerifiedEmail: false,
      disableLocalLogin: false,
    },
    scim: {
      provider: 'okta', perMinute: 120, linkOidc: false,
      keys: [{ digest: 'b'.repeat(64), expiresAt: Date.now() + 86400000 }],
    },
  });
  const now = new Date().toISOString();
  await s.db.prepare(`INSERT INTO surf_scim_users
    (id,user_id,user_name,external_id,given_name,family_name,formatted_name,
     employee_number,manager_ref,created_at,updated_at,deleted_at)
    VALUES (?,?,?,NULL,'SCIM','担当','SCIM 担当','','',?,?,NULL)`)
    .bind(crypto.randomUUID(), 'agent', `scim-ui-${crypto.randomUUID()}`, now, now).run();

  await browser(t, async ({ cdp, evaluate, until, go, signIn }) => {
    const click = async (selector) => {
      await until(`!!document.querySelector(${JSON.stringify(selector)})`);
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    };
    const setValue = async (selector, value) => {
      await until(`!!document.querySelector(${JSON.stringify(selector)})`);
      await evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        element.value = ${JSON.stringify(value)};
        element.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
    };

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 1, mobile: false,
    });
    await cdp.send('Page.navigate', { url: s.origin });
    await signIn('admin');
    await evaluate("document.documentElement.dataset.theme='dark'");
    await go('#users');
    await until("!!document.querySelector('[data-action=\"directory-create\"][data-kind=\"users\"]')");
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);

    const email = `ui-created-${crypto.randomUUID().slice(0, 8)}@example.test`;
    await click('[data-action="directory-create"][data-kind="users"]');
    await until("!!document.querySelector('#directory-form [name=external_id]')");
    const formText = await evaluate("document.querySelector('#directory-form').innerText");
    assert.ok(formText.includes('IdPの固有ID（任意）'));
    assert.ok(formText.includes('IdP の sub'));
    assert.ok(formText.includes('後から設定できます'));
    assert.equal(await evaluate('document.querySelector("dialog[open]").scrollWidth <= 390'), true);
    await setValue('#directory-form [name=name]', '画面 登録者');
    await setValue('#directory-form [name=email]', email);
    await setValue('#directory-form [name=external_id]', 'sub-ui-create');
    await click('#directory-form button.primary');
    await until("!document.querySelector('dialog[open]') && document.querySelector('#item-detail')?.innerText.includes('画面 登録者')");
    const createdUser = await s.db.prepare('SELECT id,issuer,subject FROM users WHERE email = ?').bind(email).first();
    assert.ok(createdUser);
    assert.equal(createdUser.issuer, 'https://idp.example.test/oidc');
    assert.equal(createdUser.subject, 'sub-ui-create');

    await go('#users?id=requester');
    await until("document.querySelector('[data-user-identity]')?.innerText.includes('未設定')");
    let identityText = await evaluate("document.querySelector('[data-user-identity]').innerText");
    assert.ok(identityText.includes('ログインの紐付け'));
    assert.ok(identityText.includes('紐付けを設定'));
    await click('#item-detail [data-action="user-identity"]');
    await until("!!document.querySelector('#user-identity-form')");
    assert.equal(await evaluate('document.activeElement?.getAttribute("name")'), 'external_id');
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
    assert.equal(await evaluate('document.querySelector("dialog[open]").scrollWidth <= 390'), true);
    await setValue('#user-identity-form [name=external_id]', 'sub-ui-set');
    await click('#user-identity-form button.primary');
    await until("!!document.querySelector('#user-identity-confirm')");
    let confirmText = await evaluate("document.querySelector('#user-identity-confirm').innerText");
    assert.ok(confirmText.includes('requester@example.test'));
    assert.ok(confirmText.includes('sub-ui-set'));
    assert.equal(await evaluate("!!document.querySelector('#user-identity-confirm .impact-box')"), false);
    await click('#user-identity-confirm button.primary');
    await until("!document.querySelector('dialog[open]') && document.querySelector('[data-user-identity]')?.innerText.includes('設定済み')");
    identityText = await evaluate("document.querySelector('[data-user-identity]').innerText");
    assert.ok(identityText.includes('sub-ui-set'));
    assert.ok(identityText.includes('紐付けを変更'));
    assert.equal((await s.db.prepare("SELECT issuer,subject FROM users WHERE id='requester'").first()).subject, 'sub-ui-set');

    await click('#item-detail [data-action="user-identity"]');
    await until("!!document.querySelector('#user-identity-form [name=reason]')");
    assert.equal(await evaluate("document.querySelector('#user-identity-form [name=reason]').required"), true);
    await setValue('#user-identity-form [name=external_id]', 'sub-ui-changed');
    const changeReason = `UI-CHANGE-REASON-${crypto.randomUUID().slice(0, 8)}`;
    await setValue('#user-identity-form [name=reason]', changeReason);
    await click('#user-identity-form button.primary');
    await until("!!document.querySelector('#user-identity-confirm')");
    confirmText = await evaluate("document.querySelector('#user-identity-confirm').innerText");
    assert.ok(confirmText.includes('この利用者のログインはすべて終了します。'));
    assert.ok(confirmText.includes('sub-ui-changed'));
    await click('#user-identity-confirm button.primary');
    await until("!document.querySelector('dialog[open]') && document.querySelector('[data-user-identity]')?.innerText.includes('sub-ui-changed')");
    assert.equal((await s.db.prepare("SELECT subject FROM users WHERE id='requester'").first()).subject, 'sub-ui-changed');
    const operation = await s.db.prepare(`SELECT event_id, detail FROM operations
      WHERE action = 'user.identity.update' AND target_id = 'requester'
      ORDER BY occurred_at DESC, rowid DESC LIMIT 1`).first();
    assert.equal(operation.detail.includes(changeReason), false);
    assert.equal((await s.db.prepare('SELECT note FROM operation_notes WHERE event_id = ?')
      .bind(operation.event_id).first()).note, changeReason);

    await click('#item-detail [data-action="user-identity"]');
    await until("!!document.querySelector('#user-identity-form')");
    await setValue('#user-identity-form [name=external_id]', 'sub-ui-changed');
    await setValue('#user-identity-form [name=reason]', '入力保持の確認');
    await click('#user-identity-form button.primary');
    await until("!!document.querySelector('#user-identity-confirm')");
    await click('#user-identity-confirm button.primary');
    await until("!!document.querySelector('#user-identity-confirm .form-error') && !document.querySelector('#user-identity-confirm .form-error').hidden");
    assert.equal(await evaluate("document.querySelector('#user-identity-confirm [name=external_id]').value"), 'sub-ui-changed');
    assert.equal(await evaluate("document.querySelector('#user-identity-confirm [name=reason]').value"), '入力保持の確認');
    await click('#user-identity-confirm [data-action="user-identity-back"]');
    await until("!!document.querySelector('#user-identity-form')");
    assert.equal(await evaluate("document.querySelector('#user-identity-form [name=external_id]').value"), 'sub-ui-changed');
    assert.equal(await evaluate("document.querySelector('#user-identity-form [name=reason]').value"), '入力保持の確認');
    await click('#user-identity-form button.secondary');

    await go('#users?id=admin');
    await until("document.querySelector('[data-user-identity]')?.innerText.includes('自分の紐付けは変えられません。')");
    assert.equal(await evaluate("!!document.querySelector('#item-detail [data-action=\"user-identity\"]')"), false);

    await go('#users?id=agent');
    await until("document.querySelector('[data-user-identity]')?.innerText.includes('SCIM で管理しているため、IdP 側で変更してください。')");
    assert.equal(await evaluate("!!document.querySelector('#item-detail [data-action=\"user-identity\"]')"), false);

    const duplicateEmail = `ui-duplicate-${crypto.randomUUID().slice(0, 8)}@example.test`;
    await go('#users');
    await click('[data-action="directory-create"][data-kind="users"]');
    await until("!!document.querySelector('#directory-form [name=external_id]')");
    await setValue('#directory-form [name=name]', '重複 固有ID');
    await setValue('#directory-form [name=email]', duplicateEmail);
    await setValue('#directory-form [name=external_id]', 'sub-ui-create');
    await click('#directory-form button.primary');
    await until("!!document.querySelector('#directory-form .form-error') && !document.querySelector('#directory-form .form-error').hidden");
    assert.equal(await evaluate("!!document.querySelector('dialog[open] #directory-form')"), true);
    assert.equal(await evaluate("document.querySelector('#directory-form [name=external_id]').value"), 'sub-ui-create');
    assert.equal((await s.db.prepare('SELECT count(*) AS n FROM users WHERE email = ?').bind(duplicateEmail).first('n')), 0);
    await click('#directory-form button.secondary');

    await go(`#audit?id=${operation.event_id}`);
    await until("document.querySelector('[data-reason-recorded]')?.innerText.includes('画面では表示しません')");
    assert.equal(await evaluate("document.body.innerText.includes('UI-CHANGE-REASON')"), false);
    assert.equal(await evaluate("!!document.querySelector('[data-reason-recorded] a')"), false);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);

    await evaluate("import('/ui.js').then(ui => ui.loadLanguage('en'))");
    await go('#home');
    await go('#users?id=requester');
    await until("document.querySelector('[data-user-identity]')?.innerText.includes('Login link')");
    const englishDetail = await evaluate("document.querySelector('[data-user-identity]').innerText");
    assert.ok(englishDetail.includes('Linked'));
    assert.ok(englishDetail.includes('Change link'));
    await click('#item-detail [data-action="user-identity"]');
    await until("!!document.querySelector('#user-identity-form')");
    const dialogText = await evaluate("document.querySelector('dialog[open]').innerText");
    assert.ok(dialogText.includes('Change login link'));
    assert.ok(dialogText.includes('Reason (required)'));
    assert.ok(dialogText.includes('IdP sub'));
    assert.equal(dialogText.includes('ログイン'), false);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await until("!document.querySelector('dialog[open]')");

    await go('#audit?q=requester');
    await until("document.querySelector('.audit-list')?.innerText.includes('Login link changed')");
    assert.equal(await evaluate("document.querySelector('.audit-list').innerText.includes('ログインの紐付けの変更')"), false);
  });
});

test('Chrome new user form shows the Entra oid description for oid_tid companies', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async (t) => {
  const s = await site(t, 'alpha', {
    mode: 'demo',
    oidc: {
      provider: 'entra',
      issuer: 'https://idp.example.test/entra',
      clientId: 'client-ui-entra',
      subjectClaim: 'oid_tid',
      tenantId: '11111111-1111-4111-8111-111111111111',
      requireMfa: false,
      requireVerifiedEmail: false,
      disableLocalLogin: false,
    },
  });
  await browser(t, async ({ cdp, evaluate, until, go, signIn }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await signIn('admin');
    await go('#users');
    await until("!!document.querySelector('[data-action=\"directory-create\"][data-kind=\"users\"]')");
    await evaluate("document.querySelector('[data-action=\"directory-create\"][data-kind=\"users\"]').click()");
    await until("!!document.querySelector('#directory-form [name=external_id]')");
    const text = await evaluate("document.querySelector('#directory-form').innerText");
    assert.ok(text.includes('Entra ID の oid'));
    assert.ok(text.includes('後から設定できます'));
  });
});
