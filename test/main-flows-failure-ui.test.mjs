import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ok, site } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';
import { reviewBrowser, shotRecorder, signInAs } from './main-flows-helpers.mjs';
import { failure } from '../public/ui.js';

const skip = chromeAvailable ? false : 'Chrome not found';
const cutMessage = '通信できません。接続を確かめ、もう一度お試しください。';
const serverMessage = '処理を完了できませんでした。時間をおいてお試しください。';
const ticketUrl = 'c0000000-0000-4000-8000-000000000001';

test('失敗の案内: 応答がない時だけ接続の確認を勧め、サーバーの文があればそれを使う', () => {
  assert.equal(failure(undefined, 0), cutMessage);
  assert.equal(failure(undefined, 502), serverMessage);
  assert.equal(failure('', 500), serverMessage);
  assert.equal(failure('件名を入力してください。', 400), '件名を入力してください。');
});

test('V-01 入力の誤り: 必須の空欄と入力内容の誤りでエラーが示され、入力が残る', {
  skip, timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  let allow400 = false;
  await reviewBrowser(t, async (ui) => {
    const shot = shotRecorder('10');
    await signInAs(ui, s, 'requester');
    await ui.click('#main [data-action="new-ticket"]');
    await ui.until("!!document.querySelector('#dialog[open] #create-ticket')");
    await ui.fill('#create-ticket [name="description"]', '入力済みの詳細を残す');
    await ui.evaluate("document.querySelector('#create-ticket').requestSubmit()");
    await ui.until("!document.querySelector('#create-ticket').checkValidity() && document.querySelector('#create-ticket [name=\"title\"]').validationMessage.length > 0");
    assert.equal(await ui.evaluate("document.querySelector('#create-ticket [name=\"title\"]').required"), true);
    assert.equal(await ui.evaluate("document.querySelector('#create-ticket [name=\"description\"]').value"), '入力済みの詳細を残す');
    assert.equal(await ui.evaluate("document.querySelector('#create-ticket [name=\"title\"]').validity.valueMissing"), true);

    await ui.fill('#create-ticket [name="title"]', '   ');
    allow400 = true;
    await ui.evaluate("document.querySelector('#create-ticket').requestSubmit()");
    await ui.until("document.querySelector('#create-ticket .form-error:not([hidden])')");
    const requesterError = await ui.evaluate("document.querySelector('#create-ticket .form-error').innerText");
    assert.match(requesterError, /件名.*入力してください/);
    assert.equal(await ui.evaluate("document.querySelector('#create-ticket [name=\"title\"]').value"), '   ');
    assert.equal(await ui.evaluate("document.querySelector('#create-ticket [name=\"description\"]').value"), '入力済みの詳細を残す');
    assert.equal(await ui.evaluate("document.querySelector('#create-ticket button[type=\"submit\"]').disabled"), false);
    await shot(ui, 'requester', '入力エラー');
    allow400 = false;
    await ui.click('#create-ticket [data-action="close"]');

    await ui.switchRole('agent', '青木 直樹');
    await ui.go('#tickets?id=' + ticketUrl);
    await ui.until("!!document.querySelector('#reply textarea[name=\"body\"]')");
    await ui.fill('#reply [name="nextStatus"]', 'resolved');
    await ui.fill('#reply textarea[name="body"]', '残す返信');
    await ui.evaluate("document.querySelector('#reply textarea[name=\"body\"]').value = ''; document.querySelector('#reply').requestSubmit()");
    await ui.until("!document.querySelector('#reply').checkValidity() && document.querySelector('#reply textarea[name=\"body\"]').validationMessage.length > 0");
    assert.equal(await ui.evaluate("document.querySelector('#reply [name=\"nextStatus\"]').value"), 'resolved');
    await ui.fill('#reply textarea[name="body"]', '   ');
    allow400 = true;
    await ui.evaluate("document.querySelector('#reply').requestSubmit()");
    await ui.until("document.querySelector('#reply .form-error:not([hidden])')");
    const staffError = await ui.evaluate("document.querySelector('#reply .form-error').innerText");
    assert.match(staffError, /返信.*入力してください/);
    assert.equal(await ui.evaluate("document.querySelector('#reply textarea[name=\"body\"]').value"), '   ');
    assert.equal(await ui.evaluate("document.querySelector('#reply [name=\"nextStatus\"]').value"), 'resolved');
    assert.equal(await ui.evaluate("document.querySelector('#reply .reply-send button').disabled"), false);
    await shot(ui, 'agent', '入力エラー', { focus: '#reply .form-error' });
    allow400 = false;
  }, { origin: s.origin, allowError: (text) => allow400 && /400/.test(text) });
});

test('V-01 保存の失敗: 通信の切断とサーバーのエラーでエラーが示され、入力が残る', {
  skip, timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  // The write itself fails inside the server, as a full or broken disk would.
  const breakWrites = (table) => s.db.prepare(`CREATE TRIGGER review_failure BEFORE INSERT ON ${table}
    BEGIN SELECT RAISE(ABORT,'review failure'); END`).run();
  const repairWrites = () => s.db.prepare('DROP TRIGGER review_failure').run();
  let allowFailure = false;
  await reviewBrowser(t, async (ui) => {
    const shot = shotRecorder('11');
    await signInAs(ui, s, 'requester');
    await ui.click('#main [data-action="new-ticket"]');
    await ui.until("!!document.querySelector('#dialog[open] #create-ticket')");
    await ui.fill('#create-ticket [name="title"]', '保存失敗の確認');
    await ui.fill('#create-ticket [name="description"]', '入力した詳細を保持する');

    allowFailure = true;
    await ui.cdp.send('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
    });
    await ui.evaluate("document.querySelector('#create-ticket').requestSubmit()");
    await ui.until("document.querySelector('#create-ticket .form-error:not([hidden])') && !document.querySelector('#create-ticket').hasAttribute('aria-busy')");
    const offlineRequester = await ui.evaluate("document.querySelector('#create-ticket .form-error').innerText");
    assert.equal(offlineRequester, cutMessage);
    assert.equal(await ui.evaluate("document.querySelector('#create-ticket [name=\"title\"]').value"), '保存失敗の確認');
    assert.equal(await ui.evaluate("document.querySelector('#create-ticket [name=\"description\"]').value"), '入力した詳細を保持する');
    assert.equal(await ui.evaluate("document.querySelector('#create-ticket button[type=\"submit\"]').disabled"), false);
    await shot(ui, 'requester', '通信エラー');
    await ui.cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    });

    await breakWrites('tickets');
    await ui.evaluate("document.querySelector('#create-ticket').requestSubmit()");
    await ui.until("document.querySelector('#create-ticket .form-error:not([hidden])') && !document.querySelector('#create-ticket').hasAttribute('aria-busy')");
    const serverRequester = await ui.evaluate("document.querySelector('#create-ticket .form-error').innerText");
    assert.equal(serverRequester, serverMessage);
    assert.equal(await ui.evaluate("document.querySelector('#create-ticket [name=\"title\"]').value"), '保存失敗の確認');
    assert.equal(await ui.evaluate("document.querySelector('#create-ticket [name=\"description\"]').value"), '入力した詳細を保持する');
    assert.equal(await ui.evaluate("document.querySelector('#create-ticket button[type=\"submit\"]').disabled"), false);
    await shot(ui, 'requester', 'サーバーエラー');
    await repairWrites();
    await ui.click('#create-ticket [data-action="close"]');

    await ui.switchRole('agent', '青木 直樹');
    await ui.go('#tickets?id=' + ticketUrl);
    await ui.until("!!document.querySelector('#reply textarea[name=\"body\"]')");
    await ui.until("performance.getEntriesByType('resource').some((entry) => entry.name.includes('/ticket-copilot.js'))");
    await ui.settle();
    await ui.fill('#reply [name="nextStatus"]', 'resolved');
    await ui.fill('#reply textarea[name="body"]', '通信失敗でも残す返信');
    await ui.cdp.send('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0,
    });
    await ui.evaluate("document.querySelector('#reply').requestSubmit()");
    await ui.until("document.querySelector('#reply .form-error:not([hidden])') && !document.querySelector('#reply').hasAttribute('aria-busy')");
    const offlineStaff = await ui.evaluate("document.querySelector('#reply .form-error').innerText");
    assert.equal(offlineStaff, cutMessage);
    assert.equal(await ui.evaluate("document.querySelector('#reply textarea[name=\"body\"]').value"), '通信失敗でも残す返信');
    assert.equal(await ui.evaluate("document.querySelector('#reply [name=\"nextStatus\"]').value"), 'resolved');
    assert.equal(await ui.evaluate("document.querySelector('#reply .reply-send button').disabled"), false);
    await shot(ui, 'agent', '通信エラー', { focus: '#reply .form-error' });
    await ui.cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    });

    await breakWrites('replies');
    await ui.evaluate("document.querySelector('#reply').requestSubmit()");
    await ui.until("document.querySelector('#reply .form-error:not([hidden])') && !document.querySelector('#reply').hasAttribute('aria-busy')");
    const serverStaff = await ui.evaluate("document.querySelector('#reply .form-error').innerText");
    assert.equal(serverStaff, serverMessage);
    assert.equal(await ui.evaluate("document.querySelector('#reply textarea[name=\"body\"]').value"), '通信失敗でも残す返信');
    assert.equal(await ui.evaluate("document.querySelector('#reply [name=\"nextStatus\"]').value"), 'resolved');
    assert.equal(await ui.evaluate("document.querySelector('#reply .reply-send button').disabled"), false);
    await shot(ui, 'agent', 'サーバーエラー', { focus: '#reply .form-error' });
    await repairWrites();
    allowFailure = false;
  }, {
    origin: s.origin,
    allowError: (text) => allowFailure && (/Failed to load resource|ERR_INTERNET_DISCONNECTED|500/.test(text)),
  });
});

test('V-01 保存の失敗: 英語の画面でも、通信の切断とサーバーのエラーの案内が英語で出る', {
  skip, timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  await s.db.prepare("UPDATE users SET language='en' WHERE id IN ('requester','agent')").run();
  let allowFailure = false;
  await reviewBrowser(t, async (ui) => {
    const offline = (value) => ui.cdp.send('Network.emulateNetworkConditions', value
      ? { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }
      : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    const sendAndRead = async (form) => {
      await ui.evaluate(`document.querySelector('${form} .form-error').hidden = true; document.querySelector('${form}').requestSubmit()`);
      await ui.until(`document.querySelector('${form} .form-error:not([hidden])') && !document.querySelector('${form}').hasAttribute('aria-busy')`);
      return ui.evaluate(`document.querySelector('${form} .form-error').innerText`);
    };
    const check = async (form, table) => {
      allowFailure = true;
      await offline(true);
      assert.equal(await sendAndRead(form), 'Check your connection and try again.');
      await offline(false);
      await s.db.prepare(`CREATE TRIGGER review_failure BEFORE INSERT ON ${table}
        BEGIN SELECT RAISE(ABORT,'review failure'); END`).run();
      assert.equal(await sendAndRead(form), 'The action failed. Try again later.');
      await s.db.prepare('DROP TRIGGER review_failure').run();
      allowFailure = false;
    };
    await signInAs(ui, s, 'requester');
    await ui.click('#main [data-action="new-ticket"]');
    await ui.until("!!document.querySelector('#dialog[open] #create-ticket')");
    await ui.fill('#create-ticket [name="title"]', 'Save failure');
    await ui.fill('#create-ticket [name="description"]', 'Keep this text');
    await check('#create-ticket', 'tickets');
    assert.equal(await ui.evaluate("document.querySelector('#create-ticket [name=\"description\"]').value"), 'Keep this text');
    await ui.click('#create-ticket [data-action="close"]');

    await ui.switchRole('agent', '青木 直樹');
    await ui.go('#tickets?id=' + ticketUrl);
    await ui.until("!!document.querySelector('#reply textarea[name=\"body\"]')");
    await ui.until("performance.getEntriesByType('resource').some((entry) => entry.name.includes('/ticket-copilot.js'))");
    await ui.settle();
    await ui.fill('#reply textarea[name="body"]', 'Keep this reply');
    await check('#reply', 'replies');
    assert.equal(await ui.evaluate("document.querySelector('#reply textarea[name=\"body\"]').value"), 'Keep this reply');
  }, {
    origin: s.origin,
    allowError: (text) => allowFailure && (/Failed to load resource|ERR_INTERNET_DISCONNECTED|500/.test(text)),
  });
});

test('V-01 データが1件もない時: 依頼者と担当者の主な画面に案内が出る', {
  skip, timeout: 180_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  const admin = await s.login('admin');
  const emptyRequester = await ok(await s.call('users', admin, {
    name: '空 依頼者', email: 'empty-requester@example.test', role: 'requester', department: '総務',
  }));
  const emptyAgent = await ok(await s.call('users', admin, {
    name: '空 担当', email: 'empty-agent@example.test', role: 'agent', department: 'IT',
  }));
  const shot = shotRecorder('12');
  await reviewBrowser(t, async (ui) => {
    await signInAs(ui, s, emptyRequester.targetId);
    await ui.until("location.hash === '#home' && document.querySelector('#main')?.innerText.includes('進行中の依頼はありません。')");
    const portalText = await ui.evaluate("document.querySelector('#main').innerText");
    assert.match(portalText, /回答が必要な依頼はありません/);
    assert.match(portalText, /進行中の依頼はありません。/);
    assert.match(portalText, /新規チケット/);
    await shot(ui, 'requester', 'ホーム0件');
  }, { origin: s.origin });
  await reviewBrowser(t, async (ui) => {
    await signInAs(ui, s, emptyAgent.targetId);
    await ui.until("location.hash === '#home' && document.querySelector('#main')?.innerText.includes('対応待ちのチケットはありません。')");
    const homeText = await ui.evaluate("document.querySelector('#main').innerText");
    assert.match(homeText, /対応待ちのチケットはありません。/);
    assert.match(homeText, /承認待ちはありません。/);
    assert.match(homeText, /今日の変更予定はありません。/);
    assert.match(homeText, /新規チケット/);
    await shot(ui, 'agent', 'ホーム0件');
    await ui.go('#tickets?queue=mine&due=any');
    await ui.until("document.querySelector('#main')?.innerText.includes('該当するチケットはありません。')");
    assert.match(await ui.evaluate("document.querySelector('#main').innerText"), /新規チケット/);
    await shot(ui, 'agent', '一覧0件');
  }, { origin: s.origin });
});
