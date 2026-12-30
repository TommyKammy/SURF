import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ok, site } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';
import { reviewBrowser, setFile, shotRecorder, signInAs } from './main-flows-helpers.mjs';

const skip = chromeAvailable ? false : 'Chrome not found';

function localDateTime(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

test('V-01-5 変更管理: 作成、承認、日程、開始、結果の記録を経て作成者が結果を見る', {
  skip, timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  const admin = await s.login('admin');
  const asset = await ok(await s.call('assets', admin, {
    assetTag: 'CHG-UI-01',
    name: '変更確認用の検証端末',
    category: 'device',
    status: 'in_stock',
    groupId: 'helpdesk',
    location: '東京',
  }));
  await reviewBrowser(t, async (ui) => {
    const shot = shotRecorder('5');
    await signInAs(ui, s, 'agent');
    await ui.go('#changes');
    await ui.until("!!document.querySelector('[data-action=\"change-create\"]')");
    await ui.click('[data-action="change-create"]');
    await ui.until("!!document.querySelector('#dialog[open] form[data-change-form=\"create\"]')");
    const now = Date.now();
    const title = '検証端末のネットワーク設定変更';
    const summary = '設定変更と接続確認が完了しました。';
    await ui.fillForm('#dialog[open] form[data-change-form="create"]', {
      title,
      purpose: '検証端末の接続設定を更新し、動作を確認します。',
      impact: '検証端末1台。業務影響はありません。',
      risk: 'low',
      implementationPlan: '設定を変更し、接続を確認します。',
      testPlan: 'テスト端末から接続と通信を確認します。',
      backoutPlan: '変更前の設定に戻します。',
      plannedStart: localDateTime(new Date(now - 30 * 60_000)),
      plannedEnd: localDateTime(new Date(now + 2 * 3600_000)),
      ticketId: 'c0000000-0000-4000-8000-000000000001',
      ownerId: 'agent',
      approverId: 'admin',
      reviewerId: 'service-owner',
    });
    await ui.fill(`#dialog[open] form[data-change-form="create"] input[name="assetIds"][value="${asset.targetId}"]`, true);
    await ui.submit('#dialog[open] form[data-change-form="create"]');
    await ui.until("location.hash.startsWith('#changes?id=') && !!document.querySelector('.change-detail')");
    const changeId = await ui.evaluate("new URLSearchParams(location.hash.split('?')[1]).get('id')");
    await ui.until(`document.querySelector('.change-detail').innerText.includes(${JSON.stringify(title)})`);
    const planIsVisible = async (reader) => {
      const panel = await ui.evaluate("document.querySelector('.change-detail').innerText");
      for (const text of ['検証端末の接続設定を更新し、動作を確認します。', '検証端末1台。業務影響はありません。',
        '設定を変更し、接続を確認します。', 'テスト端末から接続と通信を確認します。', '変更前の設定に戻します。']) {
        assert.ok(panel.includes(text), `the ${reader} cannot see: ${text}`);
      }
    };
    await planIsVisible('author');
    await shot(ui, 'agent', '作成');

    await ui.navClick('[data-change-form="submit"] button');
    await ui.until("!document.querySelector('[data-change-form=\"submit\"]') && document.querySelector('.change-detail').innerText.includes('承認待ち')");

    await ui.switchRole('admin', '高橋 蓮');
    await ui.go('#changes?id=' + encodeURIComponent(changeId));
    await ui.until("!!document.querySelector('[data-change-form=\"decision\"]')");
    await planIsVisible('approver');
    await ui.fillForm('[data-change-form="decision"]', { decision: 'approve', reason: '内容を確認しました。' });
    await ui.submit('[data-change-form="decision"]');
    await ui.until("!document.querySelector('[data-change-form=\"decision\"]') && document.querySelector('.change-detail').innerText.includes('承認済み')");

    await ui.switchRole('agent', '青木 直樹');
    await ui.go('#changes?id=' + encodeURIComponent(changeId));
    await ui.until("!!document.querySelector('[data-change-form=\"schedule\"]')");
    await ui.submit('[data-change-form="schedule"]');
    await ui.until("document.querySelector('.change-detail').innerText.includes('日程確定') && !!document.querySelector('[data-change-form=\"start\"]')");
    await ui.submit('[data-change-form="start"]');
    await ui.until("document.querySelector('.change-detail').innerText.includes('実施中') && !!document.querySelector('[data-change-form=\"result\"]')");
    await ui.fillForm('[data-change-form="result"]', {
      outcome: 'completed',
      summary,
      testResults: 'テスト端末2台で接続と通信を確認しました。',
      backoutSummary: '',
      externalChanges: '0',
    });
    await ui.submit('[data-change-form="result"]');
    await ui.until(`document.querySelector('.change-detail').innerText.includes('成功') && document.querySelector('.change-detail').innerText.includes(${JSON.stringify(summary)})`);
    await shot(ui, 'agent', '結果');

    await ui.reload('#changes?id=' + encodeURIComponent(changeId));
    await ui.until(`document.querySelector('.change-detail')?.innerText.includes('成功') && document.querySelector('.change-detail')?.innerText.includes(${JSON.stringify(summary)})`);
  }, { origin: s.origin });
});

test('V-01-6 資産: 登録、利用者への割り当て、棚卸しでの本人確認、棚卸一覧での結果確認', {
  skip, timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  await reviewBrowser(t, async (ui) => {
    const shot = shotRecorder('6');
    await signInAs(ui, s, 'agent');
    await ui.go('#assets');
    await ui.until("!!document.querySelector('[data-action=\"asset-create\"]')");
    await ui.click('[data-action="asset-create"]');
    await ui.until("!!document.querySelector('#dialog[open] #asset-create')");
    await ui.fill('#asset-create [name="category"]', 'device');
    await ui.fillForm('#asset-create', {
      assetTag: 'UI-PC-01',
      name: '棚卸確認用の検証端末',
      category: 'device',
      status: 'in_use',
      equipmentKind: 'pc',
      product: 'Model-UI',
      assetDepartment: '総務',
      groupId: 'helpdesk',
      serialNumber: 'UI-SN-001',
      location: '東京',
    });
    await shot(ui, 'agent', '登録');
    await ui.submit('#asset-create');
    await ui.until("location.hash.startsWith('#assets?id=') && !!document.querySelector('#item-detail .props')");
    const assetId = await ui.evaluate("new URLSearchParams(location.hash.split('?')[1]).get('id')");
    await ui.until("document.querySelector('#item-detail').innerText.includes('棚卸確認用の検証端末')");

    await ui.click('#item-detail [data-action="asset-assign"]');
    await ui.until("!!document.querySelector('#dialog[open] #asset-assign')");
    await ui.fill('#asset-assign [name="userId"]', 'requester');
    await ui.submit('#asset-assign');
    await ui.until("!document.querySelector('#dialog[open]') && document.querySelector('#item-detail')?.innerText.includes('佐藤 美咲')");
    await shot(ui, 'agent', '割当');

    await ui.switchRole('admin', '高橋 蓮');
    await ui.go('#assets?view=inventory');
    await ui.until("!!document.querySelector('[data-review=\"open\"]')");
    await ui.fill('[data-review="open"] input[name="title"]', '定期棚卸');
    await ui.submit('[data-review="open"]');
    await ui.until("document.querySelector('[data-review-page]')?.innerText.includes('UI-PC-01')");

    await ui.switchRole('requester', '佐藤 美咲');
    await ui.go('#assets?view=inventory');
    await ui.until("!!document.querySelector('[data-review=\"check\"]') && document.querySelector('[data-review-page]').innerText.includes('UI-PC-01')");
    await shot(ui, 'requester', '棚卸回答');
    await ui.navClick('[data-review="check"] button');
    await ui.until("document.querySelector('[data-review-page]')?.innerText.includes('回答待ちの機器はありません')");

    await ui.switchRole('admin', '高橋 蓮');
    await ui.go('#assets?view=inventory');
    const confirmed = `[...document.querySelectorAll('[data-review-page] section.card h3')]
      .some((heading) => heading.innerText.includes('UI-PC-01') && heading.innerText.includes('本人確認済み'))`;
    await ui.until(confirmed);
    await shot(ui, 'admin', '棚卸結果');
    await ui.reload('#assets?view=inventory');
    await ui.until(confirmed);
    await ui.go('#assets?id=' + encodeURIComponent(assetId));
    await ui.until("document.querySelector('#item-detail')?.innerText.includes('佐藤 美咲') && document.querySelector('#item-detail')?.innerText.includes('東京')");
  }, { origin: s.origin });
});

test('V-01-7 規程: 管理者が登録し、レビュー担当者が承認し、依頼者が読む', {
  skip, timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  await reviewBrowser(t, async (ui) => {
    const shot = shotRecorder('7');
    await signInAs(ui, s, 'admin');
    await ui.go('#policies/new');
    await ui.until("!!document.querySelector('#policy-import')");
    await ui.fillForm('#policy-import', {
      code: 'PROF-001',
      title: '情報管理規程',
      edition: '1',
      owner: '情報システム',
      reviewer: 'agent',
      audience: 'company',
    });
    const policyBody = '第1条（目的）\n本規程は、社内の情報を適切に管理することを目的とします。\n第2条（取扱い）\n情報は許可された場所で取り扱います。';
    await setFile(ui, '#policy-import [name="original"]', 'policy.md', policyBody);
    await ui.until("document.querySelector('#policy-import [name=\"preview\"]')?.value.includes('第2条') && !document.querySelector('#policy-import [type=\"submit\"]')?.disabled");
    await ui.submit('#policy-import');
    await ui.until("location.hash.startsWith('#policies/') && document.querySelector('.policy-sheet h1')?.innerText === '情報管理規程'");
    const policyId = await ui.evaluate("location.hash.slice('#policies/'.length).split('?')[0]");

    await ui.switchRole('agent', '青木 直樹');
    await ui.go('#policies?view=review');
    await ui.until("!!document.querySelector('.article-links a') && document.querySelector('.article-links').innerText.includes('情報管理規程')");
    await ui.navClick('.article-links a');
    await ui.until("!!document.querySelector('.policy-decision input[type=\"checkbox\"]')");
    await ui.click('.policy-decision input[type="checkbox"]');
    await ui.navClick('.policy-decision button[value="approved"]');
    await ui.until("location.hash === '#policies?view=review' && !document.querySelector('.policy-decision')");

    await ui.switchRole('requester', '佐藤 美咲');
    await ui.go('#policies');
    await ui.until("document.querySelector('.article-links')?.innerText.includes('情報管理規程')");
    await ui.navClick('.article-links a');
    await ui.until("document.querySelector('.policy-sheet h1')?.innerText === '情報管理規程' && document.querySelector('.body-text')?.innerText.includes('第1条（目的）')");
    await shot(ui, 'requester', '規程閲覧');
    await ui.reload('#policies/' + encodeURIComponent(policyId));
    await ui.until("document.querySelector('.policy-sheet h1')?.innerText === '情報管理規程' && document.querySelector('.body-text')?.innerText.includes('第2条（取扱い）')");
  }, { origin: s.origin });
});

test('V-01-8 レポートと監査: 管理者が集計とCSV書き出しを行い、監査者が記録を見て業務を変更できない', {
  skip, timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  const admin = await s.login('admin');
  await ok(await s.call('governance/auditors', admin, {
    userId: 'agent',
    reason: '動作レビューの監査確認',
    logFrom: '2020-01-01T00:00:00.000Z',
    logTo: '2099-01-01T00:00:00.000Z',
  }));
  const downloads = await mkdtemp(join(tmpdir(), 'surf-review-download-'));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  let allow403 = false;
  await reviewBrowser(t, async (ui) => {
    const shot = shotRecorder('8');
    await ui.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await signInAs(ui, s, 'admin');
    await ui.go('#reports');
    await ui.until("document.querySelector('#main h1')?.innerText === '運用・レポート' && !!document.querySelector('a[download][href*=\"format=csv\"]')");
    await ui.until("document.querySelector('#main .operations-report') !== null || document.querySelector('#main').innerText.includes('対象件数')");
    await shot(ui, 'admin', '集計');
    await ui.evaluate("document.querySelector('a[download][href*=\"format=csv\"]').click()");
    const deadline = Date.now() + 10_000;
    let files = [];
    while (Date.now() < deadline) {
      files = (await readdir(downloads)).filter((name) => name.endsWith('.csv') && !name.endsWith('.crdownload'));
      if (files.length) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(files.length > 0, 'CSV download was not written');
    const csv = await readFile(join(downloads, files[0]), 'utf8');
    assert.match(csv, /開始\(UTC\)/);
    assert.match(csv, /全体/);

    await ui.switchRole('agent', '青木 直樹');
    await ui.go('#audit');
    await ui.until("!!document.querySelector('.audit-list')");
    await ui.fill('#filters [name="kind"]', 'export');
    await ui.submit('#filters');
    await ui.until("location.hash.includes('kind=export') && document.querySelector('.audit-list')?.innerText.includes('集計の書き出し')");
    assert.match(await ui.evaluate("document.querySelector('.impact-box').innerText"),
      /ログ範囲: 2020\/01\/01 9:00 〜 2099\/01\/01 9:00/);
    await shot(ui, 'agent', '監査ログ');
    await ui.rerender(() => ui.evaluate(`(() => {
      const row = [...document.querySelectorAll('.audit-list .operation-row')]
        .find((entry) => entry.innerText.includes('集計の書き出し'));
      if (!row) throw new Error('export row not found');
      row.click();
    })()`));
    await ui.until("document.querySelector('#item-detail')?.innerText.includes('集計の書き出し') && document.querySelector('#item-detail')?.innerText.includes('report:summary')");
    await shot(ui, 'agent', '監査詳細');

    await ui.go('#ticket/c0000000-0000-4000-8000-000000000001');
    await ui.until("!!document.querySelector('#main .ticket-actionbar') && document.querySelector('#main').innerText.includes('社内 VPN に接続できない')");
    assert.equal(await ui.evaluate("!!document.querySelector('[data-ticket-status-group],[data-action=\"manage-ticket\"],[data-action=\"accept-ticket\"]')"), false);
    await ui.fill('#reply textarea[name="body"]', '監査者からの変更確認');
    allow403 = true;
    await ui.evaluate("document.querySelector('#reply').requestSubmit()");
    await ui.until("document.querySelector('#reply .form-error:not([hidden])')?.innerText.includes('監査者は参照のみ実行できます')");
    allow403 = false;
    await ui.reload('#ticket/c0000000-0000-4000-8000-000000000001');
    await ui.until("document.querySelector('#main').innerText.includes('社内 VPN に接続できない')");
    assert.equal(await ui.evaluate("document.querySelector('#main').innerText.includes('監査者からの変更確認')"), false);
  }, { origin: s.origin, allowError: (text) => allow403 && /403/.test(text) });
});

test('V-01-9 利用者と権限: 管理者が所属と役割を変え、その人の画面に反映される', {
  skip, timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  await reviewBrowser(t, async (ui) => {
    const shot = shotRecorder('9');
    await signInAs(ui, s, 'admin');
    await ui.go('#users?id=requester');
    await ui.until("!!document.querySelector('#item-detail [data-action=\"directory-edit\"][data-kind=\"users\"]')");
    await ui.click('#item-detail [data-action="directory-edit"][data-kind="users"]');
    await ui.until("!!document.querySelector('#dialog[open] #directory-form')");
    await ui.fill('#directory-form [name="department"]', 'IT');
    await ui.fill('#directory-form [name="role"]', 'agent');
    await ui.submit('#directory-form');
    await ui.until("!document.querySelector('#dialog[open]') && document.querySelector('#item-detail')?.innerText.includes('IT') && document.querySelector('#item-detail')?.innerText.includes('エージェント')");
    await shot(ui, 'admin', '利用者編集');

    await ui.switchRole('requester', '佐藤 美咲');
    await ui.until("document.querySelector('#nav').innerText.includes('受信箱') && document.querySelector('#account').innerText.includes('エージェント')");
    await ui.go('#settings?id=PROFILE');
    await ui.until("document.querySelector('#item-detail')?.innerText.includes('所属部署') && document.querySelector('#item-detail')?.innerText.includes('IT') && document.querySelector('#item-detail')?.innerText.includes('エージェント')");
    await shot(ui, 'requester', '設定反映');
    await ui.reload('#settings?id=PROFILE');
    await ui.until("document.querySelector('#item-detail')?.innerText.includes('IT') && document.querySelector('#item-detail')?.innerText.includes('エージェント') && document.querySelector('#nav')?.innerText.includes('受信箱')");
  }, { origin: s.origin });
});
