import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, ok, site } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';

async function postOk(s, path, cookie, body, method, key) {
  const response = await s.call(path, cookie, body, method, key);
  const data = await response.json();
  assert.ok(response.ok, `${method ?? 'POST'} ${path}: ${response.status} ${JSON.stringify(data)}`);
  return data;
}

async function getOk(s, path, cookie) {
  const response = await s.call(path, cookie);
  const data = await response.json();
  assert.ok(response.ok, `GET ${path}: ${response.status} ${JSON.stringify(data)}`);
  return data;
}

async function publishRuntimeItem(s) {
  const { draft } = await postOk(s, 'catalog-designer', s.admin, {
    itemId: 'audit-ui-runtime',
    title: '監査画面の申請',
    summary: '監査画面の確認用です。',
    category: 'other',
    fulfillmentGroupId: 'helpdesk',
    fields: [{ key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 }],
    workflow: {
      schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
      steps: [{ key: 'manager', title: '上長', kind: 'manager' }],
    },
  });
  await postOk(s, 'catalog-designer/audit-ui-runtime/publish', s.admin, {
    draftVersion: draft.version, expectedRevision: 0,
  });
}

async function latestEvent(s, action, targetId) {
  const row = await s.db.prepare(`SELECT event_id FROM operations
    WHERE action = ? AND target_id = ? ORDER BY occurred_at DESC,rowid DESC LIMIT 1`)
    .bind(action, targetId).first();
  assert.ok(row, `operation missing: ${action} ${targetId}`);
  return row.event_id;
}

test('audit notes render escaped business reasons in English, dark mode and 390px', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async (t) => {
  const s = await site(t, 'alpha', { approvers: ['manager'] });
  const [admin, agent, requester, manager] = await Promise.all(
    ['admin', 'agent', 'requester', 'manager'].map((persona) => s.login(persona)));
  s.admin = admin;
  await publishRuntimeItem(s);

  const approvalNote = `承認コメント確認用：${'長い理由を確認します。'.repeat(14)}\n改行後の確認 <b>承認</b>`;
  const cancelNote = `取消理由確認用：${'画面の幅を超えないことを確認します。'.repeat(12)}\n改行後 <i>取消</i>`;
  const submit = await postOk(s, 'requests', requester, {
    itemId: 'audit-ui-runtime', revision: 1, answers: { note: '内容' },
  });
  const requestId = submit.targetId;
  await postOk(s, `requests/${requestId}/decision`, manager, {
    version: 1, decision: 'return', reason: approvalNote,
  });
  const returned = await getOk(s, `requests/${requestId}`, requester);
  await postOk(s, `requests/${requestId}/cancel`, requester, {
    version: returned.request.version, reason: cancelNote,
  });
  const cancelEvent = await latestEvent(s, 'catalog.cancel', requestId);

  const ticket = await postOk(s, 'tickets', requester, {
    title: '監査UIの変更元チケット', description: '変更管理の画面確認用です。',
    category: 'software', impact: 1, urgency: 1,
  });
  const asset = await postOk(s, 'assets', admin, {
    assetTag: `AUDIT-UI-${crypto.randomUUID().slice(0, 6)}`, name: '監査UIの変更対象',
    category: 'other', status: 'in_stock', groupId: 'helpdesk', location: '東京',
  });
  const now = Date.now();
  const change = await postOk(s, 'changes', admin, {
    title: '監査UIの取消変更', purpose: '目的', impact: '影響', risk: 'low',
    implementationPlan: '手順', testPlan: '試験', backoutPlan: '切戻し',
    plannedStart: new Date(now - 60_000).toISOString(),
    plannedEnd: new Date(now + 3_600_000).toISOString(),
    ticketId: ticket.ticket.id, assetIds: [asset.targetId],
    ownerId: 'agent', approverId: 'service-owner', reviewerId: 'manager',
    reason: 'UI確認の初期理由',
  });
  const changeId = change.targetId;
  const changeNote = `変更取消理由：${'長い文章でも画面をはみ出しません。'.repeat(14)}\n改行後 <b>変更</b>`;
  await postOk(s, `changes/${changeId}/cancel`, admin, {
    version: 1, reason: changeNote,
  });
  const changeEvent = await latestEvent(s, 'change.cancel', changeId);
  await getOk(s, `requests/${requestId}`, requester);
  const changeDetail = await getOk(s, `changes/${changeId}`, admin);
  assert.equal(changeDetail.change.cancelReason, changeNote);

  const historyAsset = await postOk(s, 'assets', admin, {
    assetTag: `AUDIT-UI-HIST-${crypto.randomUUID().slice(0, 6)}`, name: '監査UIの履歴資産',
    category: 'device', status: 'in_use', groupId: 'helpdesk', assignedUserId: 'requester',
    location: '東京', equipment: { kind: 'pc', product: '確認用', department: '総務' },
  });
  const assetNote = `資産履歴の理由：${'履歴の行に表示する長い確認記録です。'.repeat(14)}\n改行後 <b>資産</b>`;
  await postOk(s, `assets/${historyAsset.targetId}/lifecycle`, agent, {
    version: 1, mode: 'return', reason: assetNote, location: '東京',
  });
  const assetEvent = await latestEvent(s, 'asset.lifecycle.return', historyAsset.targetId);

  await browser(t, async ({ cdp, evaluate, until, go, rerender }) => {
    const click = async (selector) => {
      await until(`!!document.querySelector(${JSON.stringify(selector)})`);
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    };
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 1, mobile: false,
    });
    await cdp.send('Page.navigate', { url: s.origin });
    await click('[data-action="login"][data-id="admin"]');
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket],.help-heading')");
    await evaluate("document.documentElement.dataset.theme='dark'; import('/ui.js').then(ui=>ui.loadLanguage('en'))");

    const requestRoute = `#request/${requestId}`;
    await go(requestRoute);
    await until(`!!document.querySelector('.approval-history') && document.querySelector('#main')?.innerText.includes('承認コメント確認用') && document.querySelector('#main')?.innerText.includes('取消理由確認用')`);
    const requestText = await evaluate("document.querySelector('#main').innerText");
    assert.ok(requestText.includes('改行後の確認 <b>承認</b>'));
    assert.ok(requestText.includes('改行後 <i>取消</i>'));
    assert.ok(requestText.includes('Request cancelled'));
    assert.equal(await evaluate("!!document.querySelector('.approval-history b, .approval-history i')"), false);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);

    await go(`#changes?id=${changeId}`);
    await until("document.querySelector('.change-detail')?.innerText.includes('変更取消理由')");
    const changeMarkup = await evaluate("document.querySelector('.change-detail').innerHTML");
    assert.ok(changeMarkup.includes('&lt;b&gt;変更&lt;/b&gt;'));
    assert.equal(await evaluate("!!document.querySelector('.change-detail b')"), false);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);

    await go(`#assets?id=${historyAsset.targetId}`);
    await until("document.querySelector('#item-detail .approval-history')?.innerText.includes('資産履歴の理由')");
    const assetMarkup = await evaluate("document.querySelector('#item-detail .approval-history').innerHTML");
    assert.ok(assetMarkup.includes('&lt;b&gt;資産&lt;/b&gt;'));
    assert.equal(await evaluate("!!document.querySelector('#item-detail .approval-history b')"), false);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);

    await go(`#audit?id=${changeEvent}`);
    await until("!!document.querySelector('[data-reason-recorded]')");
    const auditNotice = await evaluate("document.querySelector('[data-reason-recorded]').innerText");
    assert.match(auditNotice, /The reason is saved in the related business record\./);
    const auditLink = await evaluate("document.querySelector('[data-reason-recorded] a')?.getAttribute('href')");
    assert.equal(auditLink, `#changes?id=${changeId}`);
    assert.equal(await evaluate("document.querySelector('[data-reason-recorded] a')?.textContent"), 'Related business record');
    const auditBody = await evaluate('document.body.innerText');
    assert.equal(auditBody.includes('変更取消理由'), false);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
    assert.notEqual(await evaluate('getComputedStyle(document.body).backgroundColor'), 'rgb(255, 255, 255)');
    await rerender(() => click('[data-reason-recorded] a'));
    await until("location.hash.startsWith('#changes?id=') && document.querySelector('.change-detail')?.innerText.includes('変更取消理由')");

    await go(`#audit?id=${cancelEvent}`);
    await until("!!document.querySelector('[data-reason-recorded]')");
    assert.equal(await evaluate("document.querySelectorAll('[data-reason-recorded] a').length"), 1);

    await go(`#audit?id=${assetEvent}`);
    await until("!!document.querySelector('[data-reason-recorded]')");
    assert.equal(await evaluate("document.querySelector('[data-reason-recorded] a')?.getAttribute('href')"),
      `#assets?id=${historyAsset.targetId}`);
    assert.equal((await evaluate('document.body.innerText')).includes('資産履歴の理由'), false);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
  });
});

test('audit screen shows export action labels, kind filter and URL state in Japanese and English', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  const token = `kind-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const labels = {
    'report.export': ['集計の書き出し', 'Report exported'],
    'report.monthly.export': ['月次レポートの書き出し', 'Monthly report exported'],
    'inventory.export': ['棚卸の書き出し', 'Inventory exported'],
    'attachment.download.issue': ['添付のダウンロード用URLの発行', 'Attachment download URL issued'],
    'attachment.download': ['添付のダウンロード', 'Attachment downloaded'],
    'policy.original.download': ['規程の原本のダウンロード', 'Policy original downloaded'],
  };
  const eventIds = {};
  for (const action of Object.keys(labels)) {
    const eventId = crypto.randomUUID();
    eventIds[action] = eventId;
    await s.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?, 'admin', ?, ?, ?, ?, '{}', ?, ?)`)
      .bind(eventId, crypto.randomUUID(), action, `${token}-${action}`, 'a'.repeat(64),
        crypto.randomUUID(), now).run();
  }
  await browser(t, async ({ cdp, evaluate, until, go }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"admin\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"admin\"]').click()");
    await until("location.hash==='#home' && !document.querySelector('#main').hasAttribute('aria-busy')");
    await go(`#audit?q=${token}`);
    await until("!!document.querySelector('.audit-list')");
    const japaneseOptions = await evaluate(`(() => {
      const select = document.querySelector('#filters select[name=kind]');
      return select ? [...select.options].map((option) => [option.value, option.textContent]) : null;
    })()`);
    assert.deepEqual(japaneseOptions, [['', 'すべて'], ['export', '書き出しだけ'], ['download', 'ダウンロードだけ']]);
    for (const [ja] of Object.values(labels)) {
      await until(`document.querySelector('.audit-list')?.innerText.includes(${JSON.stringify(ja)})`);
    }
    const japaneseText = await evaluate("document.querySelector('.audit-list').innerText");
    for (const [ja] of Object.values(labels)) assert.ok(japaneseText.includes(ja));

    await evaluate("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await go('#home');
    await go(`#audit?q=${token}`);
    await until("!!document.querySelector('.audit-list')");
    const englishOptions = await evaluate(`(() => {
      const select = document.querySelector('#filters select[name=kind]');
      return select ? [...select.options].map((option) => [option.value, option.textContent]) : null;
    })()`);
    assert.deepEqual(englishOptions, [['', 'All'], ['export', 'Exports only'], ['download', 'Downloads only']]);
    const englishText = await evaluate("document.querySelector('.audit-list').innerText");
    for (const [, en] of Object.values(labels)) assert.ok(englishText.includes(en), en);

    const from = '2020-01-01T00:00:00.000Z';
    const to = '2099-01-01T00:00:00.000Z';
    await go(`#audit?q=${token}&kind=download&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&id=${eventIds['attachment.download']}`);
    await until("document.querySelector('.audit-list')?.innerText.includes('Attachment downloaded')");
    const state = await evaluate(`(() => {
      const select = document.querySelector('#filters select[name=kind]');
      const form = document.querySelector('#filters');
      return {
        kind: select?.value,
        from: form?.querySelector('[name=from]')?.value,
        to: form?.querySelector('[name=to]')?.value,
        q: form?.querySelector('[name=q]')?.value,
        text: document.querySelector('.audit-list')?.innerText ?? '',
      };
    })()`);
    assert.equal(state.kind, 'download');
    assert.equal(state.from, from);
    assert.equal(state.to, to);
    assert.equal(state.q, token);
    assert.equal(state.text.includes('Report exported'), false);

    await evaluate(`(() => {
      const form = document.querySelector('#filters');
      form.querySelector('select[name=kind]').value = 'export';
      form.requestSubmit();
    })()`);
    await until(`location.hash.includes('kind=export') && !document.querySelector('#main').hasAttribute('aria-busy')`);
    const submitted = await evaluate(`Object.fromEntries(new URLSearchParams(location.hash.split('?')[1]))`);
    assert.deepEqual(submitted, {
      q: token, kind: 'export', from, to,
    });
    await until("document.querySelector('.audit-list')?.innerText.includes('Report exported')");
    assert.equal(await evaluate("document.querySelector('.audit-list').innerText.includes('Attachment downloaded')"), false);
  });
});

test('audit screen shows the first admin action label in Japanese and English', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  const eventId = crypto.randomUUID();
  const now = new Date().toISOString();
  await s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?, 'admin', ?, 'user.first_admin', 'admin', ?, ?, ?, ?)`)
    .bind(eventId, crypto.randomUUID(), 'a'.repeat(64),
      JSON.stringify({ mode: 'create', after: { role: 'admin', active: true }, reasonRecorded: true }),
      crypto.randomUUID(), now).run();
  await browser(t, async ({ cdp, evaluate, until, go }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"admin\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"admin\"]').click()");
    await until("location.hash==='#home' && !document.querySelector('#main').hasAttribute('aria-busy')");
    await go(`#audit?q=${eventId}`);
    await until("document.querySelector('.audit-list')?.innerText.includes('最初の管理者の登録')");
    await evaluate("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await go('#home');
    await go(`#audit?q=${eventId}`);
    await until("document.querySelector('.audit-list')?.innerText.includes('First admin registered')");
    await go(`#audit?id=${eventId}`);
    await until("document.querySelector('[data-reason-recorded]')?.innerText.includes('not shown on screen')");
    assert.equal(await evaluate("document.querySelector('[data-reason-recorded] a')"), null);
  });
});
