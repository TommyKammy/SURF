import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, site } from './company-helpers.mjs';
import { CHROME_BIN, chromeAvailable } from './chrome.mjs';

const ownerMissing = 'このサービスの承認者が設定されていません。';
const contact = '管理者に連絡してください。';

async function setViewport(cdp, width = 390) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height: 844, deviceScaleFactor: 1, mobile: false,
  });
}

async function fillRequestForm(evaluate) {
  await evaluate(`(() => {
    const form = document.querySelector('#catalog-submit');
    const set = (name, value) => {
      const field = form.elements[name];
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    };
    set('system', '社内ポータル');
    set('access', '編集');
    set('endDate', '2027-06-30');
    set('reason', '画面確認の申請理由');
    form.requestSubmit();
  })()`);
}

async function requestValues(evaluate) {
  return evaluate(`(() => {
    const form = document.querySelector('#catalog-submit');
    return {
      system: form.elements.system.value,
      access: form.elements.access.value,
      endDate: form.elements.endDate.value,
      reason: form.elements.reason.value,
    };
  })()`);
}

test('Chrome: legacy service settings show unset approvers, require a choice and keep the admin on screen', {
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
  timeout: 120_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  await s.db.batch([
    s.db.prepare("DELETE FROM catalog_owners WHERE item_id='pc-loan'"),
    s.db.prepare(`INSERT INTO catalog_owners(item_id,approver_id) VALUES('saas-account','manager')
      ON CONFLICT(item_id) DO UPDATE SET approver_id=excluded.approver_id`),
    s.db.prepare(`INSERT INTO catalog_revisions
      (item_id,revision,title,summary,fields_json,form_json,ticket_category,fulfillment_group_id,workflow_revision)
      VALUES('extended-unset',1,'拡張形式の確認','一覧に出さない確認用です。','[]','[]','other','helpdesk',2)`),
    s.db.prepare("INSERT INTO catalog_items(item_id,current_revision) VALUES('extended-unset',1)"),
  ]);

  await browser(t, async ({ cdp, evaluate, until, go, rerender, signIn, load, painted }) => {
    await load(s.origin + '/');
    await signIn('admin');
    await go('#workflows?mode=legacy');
    await until(`!!document.querySelector('.approval-list [data-row-id="pc-loan"]')
      && !!document.querySelector('.approval-list [data-row-id="extended-unset"]')`);
    const rows = await evaluate(`Object.fromEntries([...document.querySelectorAll('.approval-list .operation-row')]
      .map((row) => [row.dataset.rowId, {
        text: row.innerText,
        attention: Boolean(row.querySelector('.operation-state.needs-attention')),
      }]))`);
    assert.ok(rows['pc-loan'].text.includes('承認者が未設定'), JSON.stringify(rows['pc-loan']));
    assert.equal(rows['pc-loan'].attention, true);
    assert.ok(rows['saas-account'].text.includes('承認者の変更が必要'), JSON.stringify(rows['saas-account']));
    assert.equal(rows['saas-account'].attention, true);
    assert.ok(!rows['access-grant'].text.includes('承認者が未設定'));
    assert.ok(!rows['access-grant'].text.includes('承認者の変更が必要'));
    assert.equal(rows['access-grant'].attention, false);
    assert.ok(!rows['extended-unset'].text.includes('承認者が未設定'));
    assert.ok(!rows['extended-unset'].text.includes('承認者の変更が必要'));
    assert.equal(rows['extended-unset'].attention, false);

    await setViewport(cdp);
    await until('document.documentElement.scrollWidth <= 390');
    assert.equal(await evaluate(`[...document.querySelectorAll('.approval-list .operation-row')]
      .every((row) => row.scrollWidth <= row.clientWidth + 1)`), true);

    await go('#workflows?mode=legacy&id=saas-account');
    await until("!!document.querySelector('.workflow-config select[name=owner]')");
    const unavailable = await evaluate(`(() => {
      const form = document.querySelector('.workflow-config');
      const select = form.elements.owner;
      return {
        value: select.value,
        required: select.required,
        first: select.options[0].value,
        firstText: select.options[0].textContent,
      };
    })()`);
    assert.deepEqual(unavailable, {
      value: '', required: true, first: '', firstText: '承認者を選んでください',
    });

    await go('#workflows?mode=legacy&id=pc-loan');
    await until("!!document.querySelector('.workflow-config select[name=owner]')");
    const initial = await evaluate(`(() => {
      const form = document.querySelector('.workflow-config');
      const select = form.elements.owner;
      return {
        value: select.value,
        required: select.required,
        first: select.options[0].value,
        firstText: select.options[0].textContent,
        hasPlaceholder: [...select.options].some((option) => option.textContent === '承認者を選んでください'),
      };
    })()`);
    assert.deepEqual(initial, {
      value: '', required: true, first: '', firstText: '承認者を選んでください', hasPlaceholder: true,
    });

    await evaluate(`(() => {
      window.__workflowPosts = 0;
      window.__originalFetch = window.fetch;
      window.fetch = (...args) => {
        const url = String(args[0]);
        if (url.includes('/api/v1/workflows') && String(args[1]?.method || 'GET').toUpperCase() === 'POST') {
          window.__workflowPosts += 1;
        }
        return window.__originalFetch(...args);
      };
      document.querySelector('.workflow-config button.primary').click();
    })()`);
    await painted("document.querySelector('.workflow-config').checkValidity() === false"
      + " && window.__workflowPosts === 0");
    assert.equal(await evaluate('window.__workflowPosts'), 0);
    await evaluate(`(() => {
      window.fetch = window.__originalFetch;
      delete window.__originalFetch;
      delete window.__workflowPosts;
    })()`);
    const before = await s.db.prepare("SELECT current_revision FROM catalog_items WHERE item_id='pc-loan'").first();
    assert.equal(before.current_revision, 1);
    assert.equal(await s.db.prepare("SELECT count(*) AS n FROM catalog_owners WHERE item_id='pc-loan'").first('n'), 0);

    await rerender(() => evaluate(`(() => {
      const form = document.querySelector('.workflow-config');
      form.elements.owner.value = 'service-owner';
      form.requestSubmit();
    })()`));
    await until("document.querySelector('.workflow-config select[name=owner]')?.value === 'service-owner'");
    const set = await s.db.prepare("SELECT approver_id FROM catalog_owners WHERE item_id='pc-loan'").first();
    assert.equal(set.approver_id, 'service-owner');
    assert.equal((await s.db.prepare("SELECT current_revision FROM catalog_items WHERE item_id='pc-loan'").first()).current_revision, 2);
    assert.equal(await evaluate(`(() => {
      const select = document.querySelector('.workflow-config select[name=owner]');
      return select.required;
    })()`), false);

    const authzBefore = Number((await s.db.prepare("SELECT authz_version FROM users WHERE id='admin'").first()).authz_version);
    await rerender(() => evaluate(`(() => {
      const form = document.querySelector('.workflow-config');
      form.elements.owner.value = 'admin';
      form.requestSubmit();
    })()`));
    await until("document.querySelector('.workflow-config select[name=owner]')?.value === 'admin'");
    assert.equal(await evaluate("location.hash"), '#workflows?mode=legacy&id=pc-loan');
    assert.equal(await evaluate("!!document.querySelector('.workflow-config') && !document.querySelector('[data-action=login]')"), true);
    assert.equal((await s.db.prepare("SELECT approver_id FROM catalog_owners WHERE item_id='pc-loan'").first()).approver_id, 'admin');
    const authzAfter = Number((await s.db.prepare("SELECT authz_version FROM users WHERE id='admin'").first()).authz_version);
    assert.equal(authzAfter, authzBefore + 1);

    await setViewport(cdp);
    await until('document.documentElement.scrollWidth <= 390');
    assert.equal(await evaluate("document.querySelector('#item-detail').scrollWidth <= document.querySelector('#item-detail').clientWidth + 1"), true);
  });
});

test('Chrome: rejected request guidance is Japanese and keeps the input at 390px', {
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
  timeout: 120_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  await s.db.prepare("DELETE FROM catalog_owners WHERE item_id='access-grant'").run();
  await browser(t, async ({ cdp, evaluate, until, go, signIn, load }) => {
    await load(s.origin + '/');
    await signIn('requester');
    await go('#catalog/access-grant');
    await until("!!document.querySelector('#catalog-submit [name=reason]')");
    await fillRequestForm(evaluate);
    await until("!!document.querySelector('#catalog-submit .form-error') && !document.querySelector('#catalog-submit .form-error').hidden");
    assert.equal(await evaluate("document.querySelector('#catalog-submit .form-error').textContent"),
      `${ownerMissing} ${contact}`);
    assert.equal(await evaluate("location.hash"), '#catalog/access-grant');
    assert.deepEqual(await requestValues(evaluate), {
      system: '社内ポータル',
      access: '編集',
      endDate: '2027-06-30',
      reason: '画面確認の申請理由',
    });
    await setViewport(cdp);
    await until('document.documentElement.scrollWidth <= 390');
    const errorWidth = await evaluate(`(() => {
      const error = document.querySelector('#catalog-submit .form-error');
      return error.scrollWidth <= error.clientWidth + 1;
    })()`);
    assert.equal(errorWidth, true);
  });
});

test('Chrome: rejected request guidance uses the loaded English dictionary and keeps the input', {
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
  timeout: 120_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  await s.db.batch([
    s.db.prepare("DELETE FROM catalog_owners WHERE item_id='access-grant'"),
    s.db.prepare("UPDATE users SET language='en' WHERE id='requester'"),
  ]);
  await browser(t, async ({ cdp, evaluate, until, go, signIn, load }) => {
    await load(s.origin + '/');
    await signIn('requester');
    await go('#catalog/access-grant');
    await until("!!document.querySelector('#catalog-submit [name=reason]')");
    await fillRequestForm(evaluate);
    await until("!!document.querySelector('#catalog-submit .form-error') && !document.querySelector('#catalog-submit .form-error').hidden");
    assert.equal(await evaluate("document.querySelector('#catalog-submit .form-error').textContent"),
      'The approver for this service is not set. Contact your administrator.');
    assert.deepEqual(await requestValues(evaluate), {
      system: '社内ポータル',
      access: '編集',
      endDate: '2027-06-30',
      reason: '画面確認の申請理由',
    });
    await setViewport(cdp);
    await until('document.documentElement.scrollWidth <= 390');
  });
});
