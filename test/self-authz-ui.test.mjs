import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, ok, site } from './company-helpers.mjs';
import { CHROME_BIN, chromeAvailable } from './chrome.mjs';

test('Chrome: publishing a draft with myself as approver keeps the session and shows the published state', {
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
  timeout: 120_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  const admin = await s.login('admin');
  const itemId = 'self-authz-ui';
  await ok(await s.call('catalog-designer', admin, {
    itemId,
    title: '自分を承認者にする公開',
    summary: '画面から自分自身を承認者に設定して公開します。',
    category: 'other',
    fulfillmentGroupId: 'helpdesk',
    fields: [{ key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 600 }],
    workflow: {
      schema: 'surf.catalog.workflow',
      schemaVersion: 1,
      template: 'single',
      steps: [{ key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: 'service-owner' }],
    },
  }));

  await browser(t, async ({ evaluate, until, go, signIn, load }) => {
    await load(s.origin + '/');
    await signIn('admin');
    await go('#workflows?id=' + itemId);
    await until(`!!document.querySelector('.designer-editor[data-item-id="${itemId}"]')`);
    await evaluate("document.querySelector('[data-designer-tab=\"approval\"]').click()");
    await until("document.querySelector('[data-designer-panel=\"approval\"]').hidden === false");
    await until("!!document.querySelector('[data-designer-steps] [data-step-index] [data-prop=\"approver_id\"]')");
    assert.equal(await evaluate(
      "document.querySelector('[data-designer-steps] [data-step-index] [data-prop=\"approver_id\"]').value",
    ), 'service-owner');
    assert.equal(await evaluate(`(() => {
      const select = document.querySelector('[data-designer-steps] [data-step-index] [data-prop="approver_id"]');
      select.value = 'admin';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      select.dispatchEvent(new Event('input', { bubbles: true }));
      return select.value;
    })()`), 'admin');

    await evaluate("document.querySelector('.designer-toolbar [data-designer=\"publish\"]').click()");
    await until("!!document.querySelector('[data-designer-choice=\"publish\"]')");
    await evaluate("document.querySelector('[data-designer-choice=\"publish\"]').click()");
    await until("document.querySelector('#toast')?.textContent.includes('公開しました')");
    const toast = await evaluate("document.querySelector('#toast').textContent");
    assert.match(toast, /公開しました/);
    await until("document.querySelector('.designer-chip.published')?.textContent.includes('公開中 v1')");
    assert.equal(await evaluate("document.querySelector('.designer-chip.published').textContent.includes('公開中 v1')"), true);
    assert.equal(await evaluate("document.body.innerText.includes('サインインが必要です。')"), false);
    assert.equal(await evaluate("!document.querySelector('[data-action=login]')"), true);
  });

  assert.equal((await s.db.prepare('SELECT approver_id FROM catalog_owners WHERE item_id=?').bind(itemId).first()).approver_id, 'admin');
  assert.equal(Number((await s.db.prepare('SELECT current_revision FROM catalog_items WHERE item_id=?').bind(itemId).first()).current_revision), 1);
});

test('Chrome: setting a user manager to myself closes the dialog, shows completion and does not reload the page', {
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
  timeout: 120_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  const baseRejections = Number((await s.db.prepare(
    "SELECT count(*) AS n FROM access_events WHERE actor_id='admin' AND reason_code='AUTH_REQUIRED'",
  ).first()).n);

  await browser(t, async ({ evaluate, until, go, signIn, load }) => {
    await load(s.origin + '/');
    await signIn('admin');
    await go('#users?id=agent');
    await until("!!document.querySelector('#item-detail [data-action=\"directory-edit\"][data-kind=\"users\"]')");
    await evaluate("window.__selfAuthzMarker = 'preserved'");
    await evaluate("document.querySelector('#item-detail [data-action=\"directory-edit\"]').click()");
    await until("!!document.querySelector('#dialog[open] #directory-form')");
    assert.equal(await evaluate("document.querySelector('#directory-form select[name=\"manager_id\"]').value"), 'manager');
    assert.equal(await evaluate(`(() => {
      const select = document.querySelector('#directory-form select[name="manager_id"]');
      select.value = 'admin';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return select.value;
    })()`), 'admin');
    await evaluate("document.querySelector('#directory-form button.primary').click()");
    await until("!document.querySelector('dialog[open]') && document.querySelector('#toast')?.textContent.includes('保存しました。')");
    assert.match(await evaluate("document.querySelector('#toast').textContent"), /保存しました。/);
    assert.equal(await evaluate("document.querySelector('#dialog').open"), false);
    assert.equal(await evaluate("window.__selfAuthzMarker"), 'preserved');
    assert.equal(await evaluate("performance.getEntriesByType('navigation').length"), 1);
    assert.equal(await evaluate("document.body.innerText.includes('サインインが必要です。')"), false);
    assert.equal(await evaluate("!document.querySelector('[data-action=login]')"), true);
    await until("location.hash === '#users?id=agent' && document.querySelector('#item-detail')?.innerText.includes('高橋 蓮')");
  });

  assert.equal((await s.db.prepare("SELECT manager_id FROM users WHERE id='agent'").first()).manager_id, 'admin');
  assert.equal((await s.db.prepare("SELECT approver_id FROM catalog_managers WHERE user_id='agent'").first()).approver_id, 'admin');
  const rejections = Number((await s.db.prepare(
    "SELECT count(*) AS n FROM access_events WHERE actor_id='admin' AND reason_code='AUTH_REQUIRED'",
  ).first()).n);
  assert.equal(rejections, baseRejections);
});
