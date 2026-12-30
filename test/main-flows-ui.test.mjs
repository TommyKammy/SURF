import assert from 'node:assert/strict';
import { test } from 'node:test';
import { site } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';
import { reviewBrowser, shotRecorder, signInAs } from './main-flows-helpers.mjs';

const skip = chromeAvailable ? false : 'Chrome not found';

test('V-01-1 インシデント: 依頼者が起票し、担当者が受け取って返信・解決し、依頼者が結果を確認する', {
  skip, timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  await reviewBrowser(t, async (ui) => {
    const shot = shotRecorder('1');
    await signInAs(ui, s, 'requester');
    assert.match(await ui.evaluate("document.querySelector('#main').innerText"), /ヘルプセンター/);

    await ui.click('#main [data-action="new-ticket"]');
    await ui.until("!!document.querySelector('#dialog[open] #create-ticket')");
    await ui.fillForm('#create-ticket', {
      title: '共用プリンターから印刷できない',
      description: '4階の共用プリンターに印刷ジョブを送っても、紙が出てきません。',
      category: 'device',
      impact: '2',
      urgency: '3',
    });
    await shot(ui, 'requester', '起票');
    await ui.submit('#create-ticket');
    await ui.until("location.hash.startsWith('#ticket/') && !!document.querySelector('.ticket-actionbar')");
    const ticketId = await ui.evaluate("location.hash.slice('#ticket/'.length)");
    await ui.until("document.querySelector('#main').innerText.includes('共用プリンターから印刷できない') && document.querySelector('#main').innerText.includes('未対応')");
    await shot(ui, 'requester', 'チケット詳細');

    await ui.switchRole('agent', '青木 直樹');
    await ui.go('#ticket/' + ticketId);
    await ui.until("!!document.querySelector('[data-action=\"accept-ticket\"]') && document.querySelector('#main').innerText.includes('共用プリンターから印刷できない')");
    await ui.until("!document.querySelector('#quick-manage-ticket') || document.querySelector('#quick-manage-ticket').dataset.assignmentReady === 'true'");
    await ui.click('[data-action="accept-ticket"]');
    await ui.until("!document.querySelector('[data-action=\"accept-ticket\"]') && document.querySelector('#main').innerText.includes('青木 直樹')");
    await ui.until("document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'");
    await ui.until("!!document.querySelector('#reply textarea[name=\"body\"]')");
    const reply = 'お問い合わせありがとうございます。プリンターの接続設定を確認し、印刷できる状態に戻しました。';
    await ui.fill('#reply textarea[name="body"]', reply);
    await ui.submit('#reply');
    await ui.until(`document.querySelector('#main').innerText.includes(${JSON.stringify(reply)}) && document.querySelector('#reply textarea[name="body"]')?.value === ''`);
    await ui.until("!document.querySelector('#quick-manage-ticket') || document.querySelector('#quick-manage-ticket').dataset.assignmentReady === 'true'");
    await ui.click('[data-ticket-status="resolved"]');
    await ui.until("document.querySelector('[data-ticket-status=\"resolved\"]')?.getAttribute('aria-current') === 'true'");
    await ui.until("document.querySelector('#main').innerText.includes('解決済み')");
    await shot(ui, 'agent', '解決');

    await ui.switchRole('requester', '佐藤 美咲');
    await ui.go('#ticket/' + ticketId);
    await ui.until(`document.querySelector('#main').innerText.includes(${JSON.stringify(reply)}) && document.querySelector('#main').innerText.includes('解決済み')`);
    assert.match(await ui.evaluate("document.querySelector('#main').innerText"), /共用プリンターから印刷できない/);
    await shot(ui, 'requester', '解決確認');

    await ui.reload('#ticket/' + ticketId);
    await ui.until(`document.querySelector('#main').innerText.includes(${JSON.stringify(reply)}) && document.querySelector('#main').innerText.includes('解決済み')`);
  }, { origin: s.origin });
});

test('V-01-2 サービス申請: 差し戻しを直して出し直し、2段階の承認後に担当者が作業を終える', {
  skip, timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  await reviewBrowser(t, async (ui) => {
    const shot = shotRecorder('2');
    await signInAs(ui, s, 'requester');
    await ui.go('#catalog');
    await ui.navClick('[data-open="pc-loan"]');
    await ui.until("!!document.querySelector('#catalog-submit')");
    await ui.fillForm('#catalog-submit', {
      model: 'Windows ノート',
      startDate: '2027-01-12',
      pickup: '東京本社',
      reason: '業務用の貸与端末を希望します。',
    });
    await shot(ui, 'requester', '申請入力');
    await ui.submit('#catalog-submit');
    await ui.until("location.hash.startsWith('#request/') && !!document.querySelector('.detail-flow')");
    const requestId = await ui.evaluate("location.hash.slice('#request/'.length)");
    await ui.until("document.querySelector('#main').innerText.includes('上長承認待ち') && document.querySelector('#main').innerText.includes('PC 貸与')");
    await ui.reload('#request/' + requestId);
    await ui.until("document.querySelector('#main').innerText.includes('上長承認待ち') && document.querySelector('#main').innerText.includes('PC 貸与')");
    await shot(ui, 'requester', '申請詳細');

    await ui.switchRole('manager', '井上 彩');
    await ui.go('#request/' + requestId);
    await ui.until("!!document.querySelector('#catalog-decision')");
    await ui.fill('#approval-decision', 'return');
    await ui.fill('#approval-reason', '利用開始日を来週以降に変更してください。');
    await ui.submit('#catalog-decision');
    await ui.until("document.querySelector('#main').innerText.includes('差し戻し') && document.querySelector('#main').innerText.includes('利用開始日を来週以降に変更してください。')");
    await shot(ui, 'manager', '差し戻し');

    await ui.switchRole('requester', '佐藤 美咲');
    await ui.go('#request/' + requestId);
    await ui.until("!!document.querySelector('#catalog-resubmit')");
    assert.equal(await ui.evaluate("document.querySelector('#catalog-resubmit [name=\"pickup\"]').value"), '東京本社');
    await ui.fill('#catalog-resubmit [name="pickup"]', '大阪支社');
    await ui.fill('#catalog-resubmit [name="startDate"]', '2027-01-19');
    await ui.submit('#catalog-resubmit');
    await ui.until("document.querySelector('#main').innerText.includes('上長承認待ち') && document.querySelector('#main').innerText.includes('大阪支社')");
    await shot(ui, 'requester', '再申請');

    await ui.switchRole('manager', '井上 彩');
    await ui.go('#request/' + requestId);
    await ui.until("!!document.querySelector('#catalog-decision') && document.querySelector('#main').innerText.includes('大阪支社')");
    await ui.fill('#approval-decision', 'approve');
    await ui.submit('#catalog-decision');
    await ui.until("document.querySelector('#main').innerText.includes('システム責任者の承認待ち')");
    await shot(ui, 'manager', '上長承認');

    await ui.switchRole('service-owner', '森 健太');
    await ui.go('#request/' + requestId);
    await ui.until("!!document.querySelector('#catalog-decision')");
    await ui.fill('#approval-decision', 'approve');
    await ui.submit('#catalog-decision');
    await ui.until("document.querySelector('#main').innerText.includes('承認済み')");

    await ui.switchRole('requester', '佐藤 美咲');
    await ui.go('#request/' + requestId);
    await ui.until("document.querySelector('#main').innerText.includes('承認済み') && !!document.querySelector('.details a[href^=\"#ticket/\"]')");
    const workHref = await ui.evaluate("document.querySelector('.details a[href^=\"#ticket/\"]').getAttribute('href')");
    assert.match(workHref, /^#ticket\//);
    await shot(ui, 'requester', '承認後');

    await ui.switchRole('agent', '青木 直樹');
    await ui.go(workHref);
    await ui.until("!!document.querySelector('.ticket-actionbar') && document.querySelector('#main').innerText.includes('PC 貸与')");
    await ui.until("!document.querySelector('#quick-manage-ticket') || document.querySelector('#quick-manage-ticket').dataset.assignmentReady === 'true'");
    if (await ui.evaluate("!!document.querySelector('[data-action=\"accept-ticket\"]')")) {
      await ui.click('[data-action="accept-ticket"]');
      await ui.until("!document.querySelector('[data-action=\"accept-ticket\"]')");
      await ui.until("document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'");
    }
    await ui.click('[data-ticket-status="resolved"]');
    await ui.until("document.querySelector('[data-ticket-status=\"resolved\"]')?.getAttribute('aria-current') === 'true'");
    await shot(ui, 'agent', '作業完了');

    await ui.switchRole('requester', '佐藤 美咲');
    await ui.go(workHref);
    await ui.until("document.querySelector('#main').innerText.includes('解決済み') && document.querySelector('#main').innerText.includes('大阪支社')");
    await shot(ui, 'requester', '結果');
    await ui.reload(workHref);
    await ui.until("document.querySelector('#main').innerText.includes('解決済み') && document.querySelector('#main').innerText.includes('大阪支社')");
    await ui.go('#request/' + requestId);
    await ui.until("document.querySelector('#main').innerText.includes('承認済み')");
  }, { origin: s.origin });
});

test('V-01-4 ナレッジ: 担当者が下書きを作り、レビュー担当者が承認・公開し、依頼者が検索して読む', {
  skip, timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  await reviewBrowser(t, async (ui) => {
    const shot = shotRecorder('4');
    await signInAs(ui, s, 'agent');
    await ui.go('#knowledge?mode=drafts');
    await ui.until("!!document.querySelector('[data-action=\"new-draft\"]')");
    await ui.click('[data-action="new-draft"]');
    await ui.until("!!document.querySelector('#dialog[open] #draft-create')");
    const title = '社内Wi-Fiの接続手順';
    const body = '## 接続手順\n- 端末のWi-Fi設定を開きます。\n- 社内ネットワークを選び、画面の案内に従って認証します。';
    await ui.fillForm('#draft-create', {
      title,
      category: 'IT/ネットワーク',
      visibility: 'company',
      body,
    });
    await ui.submit('#draft-create');
    await ui.until("location.hash.includes('mode=drafts') && location.hash.includes('draft=') && !!document.querySelector('#draft-save')");
    const draftId = await ui.evaluate("new URLSearchParams(location.hash.split('?')[1]).get('draft')");
    await ui.until(`document.querySelector('.draft-panel #draft-save [name="title"]')?.value === ${JSON.stringify(title)}`);
    await ui.fillForm('#draft-submit', { reviewerId: 'admin', note: '公開前の確認をお願いします。' });
    await ui.submit('#draft-submit');
    await ui.until("!document.querySelector('#draft-submit') && document.querySelector('.draft-panel')?.innerText.includes('レビュー待ち')");
    await shot(ui, 'agent', '下書き');

    await ui.switchRole('admin', '高橋 蓮');
    await ui.go('#knowledge?mode=reviews&draft=' + encodeURIComponent(draftId));
    await ui.until("!!document.querySelector('#draft-review')");
    await ui.fillForm('#draft-review', { decision: 'approve', note: '内容を確認しました。' });
    await ui.submit('#draft-review');
    await ui.until("location.hash.startsWith('#knowledge?id=') && document.querySelector('#item-detail')?.innerText.includes('社内Wi-Fiの接続手順')");
    const articleId = await ui.evaluate("new URLSearchParams(location.hash.split('?')[1]).get('id')");
    await ui.until("document.querySelector('#item-detail')?.innerText.includes('社内ネットワークを選び')");
    await shot(ui, 'admin', '公開');

    await ui.switchRole('requester', '佐藤 美咲');
    await ui.go('#knowledge');
    await ui.until("!!document.querySelector('#kb-filters')");
    await ui.fill('#kb-filters [name="q"]', 'Wi-Fi');
    await ui.submit('#kb-filters');
    await ui.until("location.hash.includes('q=Wi-Fi') && document.querySelector('[data-knowledge-list]')?.innerText.includes('社内Wi-Fiの接続手順')");
    await shot(ui, 'requester', '検索');
    await ui.navClick(`[data-knowledge-list] a[href*="id=${articleId}"]`);
    await ui.until("document.querySelector('#item-detail')?.innerText.includes('社内Wi-Fiの接続手順') && document.querySelector('#item-detail')?.innerText.includes('接続手順')");
    assert.match(await ui.evaluate("document.querySelector('#item-detail').innerText"), /社内ネットワークを選び/);
    await shot(ui, 'requester', '記事');
    await ui.reload('#knowledge?id=' + encodeURIComponent(articleId));
    await ui.until("document.querySelector('#item-detail')?.innerText.includes('社内Wi-Fiの接続手順') && document.querySelector('#item-detail')?.innerText.includes('社内ネットワークを選び')");
  }, { origin: s.origin });
});

test('V-01-3 サービス申請の却下: 申請を却下し、依頼者が理由を確認する', {
  skip, timeout: 120_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  await reviewBrowser(t, async (ui) => {
    const shot = shotRecorder('3');
    await signInAs(ui, s, 'requester');
    await ui.go('#catalog');
    await ui.navClick('[data-open="pc-loan"]');
    await ui.until("!!document.querySelector('#catalog-submit')");
    await ui.fillForm('#catalog-submit', {
      model: 'MacBook',
      startDate: '2027-02-01',
      pickup: '東京本社',
      reason: '出張用の端末を希望します。',
    });
    await ui.submit('#catalog-submit');
    await ui.until("location.hash.startsWith('#request/') && !!document.querySelector('.detail-flow')");
    const requestId = await ui.evaluate("location.hash.slice('#request/'.length)");

    await ui.switchRole('manager', '井上 彩');
    await ui.go('#request/' + requestId);
    await ui.until("!!document.querySelector('#catalog-decision')");
    await ui.fill('#approval-decision', 'reject');
    await ui.fill('#approval-reason', '今回は支給対象外のため、申請を却下します。');
    await ui.submit('#catalog-decision');
    await ui.until("document.querySelector('#main').innerText.includes('却下') && document.querySelector('#main').innerText.includes('今回は支給対象外のため、申請を却下します。')");

    await ui.switchRole('requester', '佐藤 美咲');
    await ui.go('#request/' + requestId);
    await ui.until("document.querySelector('#main').innerText.includes('却下') && document.querySelector('#main').innerText.includes('今回は支給対象外のため、申請を却下します。')");
    await shot(ui, 'requester', '却下理由');
    await ui.reload('#request/' + requestId);
    await ui.until("document.querySelector('#main').innerText.includes('却下') && document.querySelector('#main').innerText.includes('今回は支給対象外のため、申請を却下します。')");
  }, { origin: s.origin });
});
