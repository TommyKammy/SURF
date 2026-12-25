import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

// Final acceptance for the home intake path: open the normal ticket dialog from
// home in both languages, prove draft/suggestion/submit are handled by the
// ticket route, and count the committed rows in a temporary D1 database.
const BUDGET = 64 * 1024;

test('home intake saves one ticket in Japanese and English', {
  timeout: 180_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async () => {
  let app;
  let dir;
  let profile;
  let chrome;
  let cdp;
  const pageErrors = [];

  try {
    dir = await mkdtemp(join(tmpdir(), 'surf-home-intake-db-'));
    profile = await mkdtemp(join(tmpdir(), 'surf-home-intake-chrome-'));
    app = await start({ persist: dir });
    const origin = app.url.origin;
    const browser = await launchChrome(profile);
    chrome = browser.chrome;
    cdp = browser.cdp;
    cdp.on('Runtime.exceptionThrown', (params) => {
      pageErrors.push(params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? '');
    });

    async function evaluate(expression, awaitPromise = false) {
      const response = await cdp.send('Runtime.evaluate', {
        expression, awaitPromise, returnByValue: true, userGesture: true,
      });
      if (response.exceptionDetails) {
        throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
      }
      return response.result?.value;
    }

    async function waitFor(expression, label, timeout = TIMEOUT) {
      const deadline = Date.now() + timeout;
      let last = null;
      while (Date.now() < deadline) {
        try {
          if (await evaluate(expression)) return;
        } catch (error) {
          last = error;
        }
        await sleep(25);
      }
      const snapshot = await evaluate(`({
        hash: location.hash,
        busy: document.querySelector('#main')?.getAttribute('aria-busy') ?? null,
        dialog: Boolean(document.querySelector('#dialog')?.open),
        text: document.querySelector('#main')?.innerText?.slice(0, 300) ?? '',
      })`).catch(() => null);
      throw new Error(`${label} timed out: ${JSON.stringify(snapshot)}${last ? ` / ${last.message}` : ''}\n${await describePage(evaluate)}`);
    }

    async function click(selector) {
      const point = await evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        if (!element) return null;
        element.scrollIntoView({ block: 'center', inline: 'center' });
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      assert.ok(point, `click target not visible: ${selector}`);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    }

    async function fill(selector, text) {
      const focused = await evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        if (!element) return false;
        element.focus();
        element.select?.();
        return true;
      })()`);
      assert.ok(focused, `input not found: ${selector}`);
      await cdp.send('Input.insertText', { text });
    }

    async function countTickets() {
      return (await app.db.prepare('SELECT count(*) AS n FROM tickets').first()).n;
    }

    async function ticketByTitle(title) {
      return app.db.prepare('SELECT id, requester_id, kind, status, description FROM tickets WHERE title = ?')
        .bind(title).first();
    }

    async function jsBudget(label) {
      const metrics = await evaluate(`(() => {
        const entries = performance.getEntriesByType('resource')
          .filter((entry) => new URL(entry.name).pathname.endsWith('.js'));
        return {
          total: entries.reduce((sum, entry) =>
            sum + (entry.decodedBodySize || entry.encodedBodySize || entry.transferSize || 0), 0),
          names: entries.map((entry) => new URL(entry.name).pathname),
        };
      })()`);
      assert.ok(metrics.total > 0, `${label}: no JS resource timings`);
      assert.ok(metrics.total < BUDGET, `${label}: JS ${metrics.total} B is not under ${BUDGET} B`);
      return metrics;
    }

    await cdp.send('Page.navigate', { url: origin });
    await waitFor(`document.readyState === 'complete' &&
      !!document.querySelector('#main [data-action="login"][data-id="requester"]')`, 'login screen');
    await click('#main [data-action="login"][data-id="requester"]');
    await waitFor(`!document.querySelector('#main').hasAttribute('aria-busy') &&
      location.hash === '#home' && !!document.querySelector('#main .portal-grid') &&
      (document.querySelector('#account')?.textContent ?? '').includes('佐藤 美咲')`, 'Japanese home');

    const jaBudget = await jsBudget('Japanese home');
    assert.equal(jaBudget.names.some((name) => name.endsWith('/routes/tickets.js')), false);
    assert.equal(jaBudget.names.some((name) => name.endsWith('/routes/knowledge.js')), false);
    assert.equal(await evaluate("document.querySelectorAll('.help-topic').length"), 6);
    await click('#rail');
    await waitFor("document.querySelector('#rail').ariaExpanded === 'false' && document.querySelector('#sidebar').offsetWidth < 90", 'compact sidebar');
    await click('#rail');
    await waitFor("document.querySelector('#sidebar').offsetWidth > 180", 'expanded sidebar');
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '/', code: 'Slash' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '/', code: 'Slash' });
    await waitFor("document.activeElement.matches('#portal-search input')", 'help shortcut');
    await click('.help-terms button');
    await waitFor(`document.querySelector('.portal-hits a[href^="#knowledge"]')`, 'guide suggestions');
    await click('[data-action="my-requests"]');
    await waitFor("document.activeElement.matches('.portal-grid h2')", 'jump to requests');

    const guide = '.help-topic[href^="#knowledge?category="]';
    const title = await evaluate(`document.querySelector('${guide} small').textContent`);
    await click(guide);
    await waitFor(`location.hash.startsWith('#knowledge?category=') &&
      document.querySelector('#main').innerText.includes(${JSON.stringify(title)}) &&
      !document.querySelector('.help-topics')`, 'filtered guide');
    await click('#nav a[href="#home"]');
    await waitFor("document.querySelector('.help-topics')", 'return to help center');
    await click('.help-topic[href^="#catalog?id="]');
    await waitFor("document.querySelector('#catalog-submit')", 'request form');
    await click('#nav a[href="#home"]');
    await waitFor("document.querySelector('.help-topics')", 'return to help center from catalog');
    const baseline = await countTickets();

    const jaTitle = 'VPN が自宅からつながらない（日本語ホーム）';
    await click('#main [data-action="new-ticket"]');
    await waitFor(`Boolean(document.querySelector('#dialog')?.open) &&
      !!document.querySelector('#dialog #create-ticket')`, 'Japanese ticket dialog');
    assert.match(await evaluate(`document.querySelector('#dialog').innerText`), /新規チケット/);
    assert.match(await evaluate(`document.querySelector('#dialog').innerText`), /チケットを送信/);

    await fill('#create-ticket [name="title"]', 'VPN');
    await waitFor(`!document.querySelector('#create-ticket #suggestions')?.hidden &&
      (document.querySelector('#create-ticket #suggestions')?.textContent ?? '').includes('VPN に接続できないとき')`,
    'Japanese article suggestion', 10_000);
    await fill('#create-ticket [name="title"]', jaTitle);
    await fill('#create-ticket [name="description"]', '自宅から VPN に接続すると認証エラーになります。ホーム導線の日本語確認です。');
    await waitFor(`JSON.parse(localStorage.getItem('surf.desk.ticket.requester') || '{}').title === ${JSON.stringify(jaTitle)}`,
      'Japanese draft saved');

    await click('#create-ticket [data-action="close"]');
    await waitFor(`!document.querySelector('#dialog')?.open`, 'Japanese dialog closed');
    await click('#main [data-action="new-ticket"]');
    await waitFor(`Boolean(document.querySelector('#dialog')?.open) &&
      !!document.querySelector('#dialog #create-ticket')`, 'Japanese ticket dialog reopened');
    assert.equal(await evaluate(`document.querySelector('#create-ticket [name="title"]').value`), jaTitle,
      'same user draft is restored');
    assert.equal(await evaluate(`document.querySelector('#create-ticket [name="description"]').value`),
      '自宅から VPN に接続すると認証エラーになります。ホーム導線の日本語確認です。');

    await click('#create-ticket button[type="submit"]');
    await waitFor(`!document.querySelector('#dialog')?.open &&
      location.hash.startsWith('#ticket/') &&
      !document.querySelector('#main').hasAttribute('aria-busy')`, 'Japanese ticket created');
    const jaTicket = await ticketByTitle(jaTitle);
    assert.ok(jaTicket, 'Japanese ticket exists in D1');
    assert.equal(jaTicket.requester_id, 'requester');
    assert.equal(jaTicket.kind, 'incident');
    assert.equal(await countTickets(), baseline + 1);
    assert.equal((await app.db.prepare('SELECT count(*) AS n FROM tickets WHERE title = ?').bind(jaTitle).first()).n, 1);

    // A draft from another persona must never appear after the session changes.
    await evaluate(`location.hash = '#home'`);
    await waitFor(`!document.querySelector('#main').hasAttribute('aria-busy') &&
      !!document.querySelector('#main .portal-grid')`, 'home after Japanese ticket');
    await click('#main [data-action="new-ticket"]');
    await waitFor(`!!document.querySelector('#dialog #create-ticket')`, 'requester draft dialog');
    const staleTitle = '前ユーザーの下書き（表示されたら不具合）';
    await fill('#create-ticket [name="title"]', staleTitle);
    await waitFor(`JSON.parse(localStorage.getItem('surf.desk.ticket.requester') || '{}').title === ${JSON.stringify(staleTitle)}`,
      'requester draft before switch');
    await click('#create-ticket [data-action="close"]');
    await waitFor(`!document.querySelector('#dialog')?.open`, 'requester dialog closed');

    await click('[data-action="accounts"]');
    await waitFor(`Boolean(document.querySelector('#dialog')?.open) &&
      !!document.querySelector('#dialog [data-action="login"][data-id="admin"]')`, 'account menu');
    await click('#dialog [data-action="login"][data-id="admin"]');
    await waitFor(`!document.querySelector('#dialog')?.open &&
      !document.querySelector('#main').hasAttribute('aria-busy') &&
      (document.querySelector('#account')?.textContent ?? '').includes('高橋 蓮')`, 'admin session');
    await click('#main [data-action="new-ticket"]');
    await waitFor(`!!document.querySelector('#dialog #create-ticket')`, 'admin ticket dialog');
    assert.equal(await evaluate(`document.querySelector('#create-ticket [name="title"]').value`), '',
      'new user does not inherit the previous draft');
    assert.equal(await evaluate(`document.querySelector('#create-ticket [name="description"]').value`), '');
    await click('#create-ticket [data-action="close"]');
    await waitFor(`!document.querySelector('#dialog')?.open`, 'admin dialog closed');

    await click('[data-action="accounts"]');
    await waitFor(`Boolean(document.querySelector('#dialog')?.open) &&
      !!document.querySelector('#dialog [data-action="login"][data-id="requester"]')`, 'account menu again');
    await click('#dialog [data-action="login"][data-id="requester"]');
    await waitFor(`!document.querySelector('#dialog')?.open &&
      !document.querySelector('#main').hasAttribute('aria-busy') &&
      (document.querySelector('#account')?.textContent ?? '').includes('佐藤 美咲')`, 'requester session again');
    await click('#main [data-action="new-ticket"]');
    await waitFor(`!!document.querySelector('#dialog #create-ticket')`, 'restored requester dialog');
    assert.equal(await evaluate(`document.querySelector('#create-ticket [name="title"]').value`), staleTitle,
      'the same user draft is still available');
    await click('#create-ticket [data-action="close"]');
    await waitFor(`!document.querySelector('#dialog')?.open`, 'restored dialog closed');

    // Switch to English through the normal settings screen, then reload cold.
    await evaluate(`location.hash = '#settings?id=LANG'`);
    await waitFor(`!document.querySelector('#main').hasAttribute('aria-busy') &&
      !!document.querySelector('#language-form')`, 'language settings');
    await evaluate(`(() => {
      const select = document.querySelector('#language-form [name="language"]');
      select.value = 'en';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await click('#language-form button.primary');
    await waitFor(`document.documentElement.lang === 'en' &&
      !document.querySelector('#main').hasAttribute('aria-busy')`, 'English applied');
    await evaluate(`location.hash = '#home'`);
    await waitFor(`!document.querySelector('#main').hasAttribute('aria-busy') &&
      !!document.querySelector('#main .portal-grid') &&
      (document.querySelector('#main [data-action="new-ticket"]')?.textContent ?? '').toLowerCase().includes('new ticket')`,
    'English home');

    await cdp.send('Network.clearBrowserCache');
    await evaluate(`performance.clearResourceTimings()`);
    await cdp.send('Page.reload', { ignoreCache: true });
    await waitFor(`document.readyState === 'complete' &&
      !document.querySelector('#main').hasAttribute('aria-busy') &&
      location.hash === '#home' && !!document.querySelector('#main .portal-grid') &&
      (document.querySelector('#main [data-action="new-ticket"]')?.textContent ?? '').toLowerCase().includes('new ticket')`,
    'cold English home');
    const enBudget = await jsBudget('English home');
    assert.equal(enBudget.names.some((name) => name.endsWith('/routes/tickets.js')), false);
    assert.equal(enBudget.names.some((name) => name.endsWith('/routes/knowledge.js')), false);

    assert.equal(await evaluate("document.querySelector('.help-heading h1').textContent"), 'Help center');
    for (const width of [320, 375, 768, 1280]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 850, deviceScaleFactor: 1, mobile: false });
      await waitFor(`innerWidth === ${width}`, 'English help viewport ' + width);
      assert.equal(await evaluate(`document.querySelector('#main').scrollWidth - document.querySelector('#main').clientWidth`), 0, 'English help width ' + width);
    }
    // Click at the last tested size once Chrome has painted the resized viewport.
    await evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))', true);
    const beforeEnglish = await countTickets();
    const enTitle = 'Home VPN disconnects (English intake)';
    await click('#main [data-action="new-ticket"]');
    await waitFor(`Boolean(document.querySelector('#dialog')?.open) &&
      !!document.querySelector('#dialog #create-ticket')`, 'English ticket dialog');
    assert.match(await evaluate(`document.querySelector('#dialog').innerText`), /New ticket/);
    assert.match(await evaluate(`document.querySelector('#dialog').innerText`), /Send ticket/);

    await fill('#create-ticket [name="title"]', 'VPN');
    await waitFor(`!document.querySelector('#create-ticket #suggestions')?.hidden &&
      (document.querySelector('#create-ticket #suggestions')?.textContent ?? '').includes('Related knowledge')`,
    'English article suggestion', 10_000);
    await fill('#create-ticket [name="title"]', enTitle);
    await fill('#create-ticket [name="description"]', 'The home VPN keeps disconnecting. This is the English home intake check.');
    await waitFor(`JSON.parse(localStorage.getItem('surf.desk.ticket.requester') || '{}').title === ${JSON.stringify(enTitle)}`,
      'English draft saved');
    await click('#create-ticket button[type="submit"]');
    await waitFor(`!document.querySelector('#dialog')?.open &&
      location.hash.startsWith('#ticket/') &&
      !document.querySelector('#main').hasAttribute('aria-busy')`, 'English ticket created');

    const enTicket = await ticketByTitle(enTitle);
    assert.ok(enTicket, 'English ticket exists in D1');
    assert.equal(enTicket.requester_id, 'requester');
    assert.equal(enTicket.kind, 'incident');
    assert.equal(await countTickets(), beforeEnglish + 1);
    assert.equal((await app.db.prepare('SELECT count(*) AS n FROM tickets WHERE title = ?').bind(enTitle).first()).n, 1);
    assert.equal(await countTickets(), baseline + 2);
    assert.equal(pageErrors.length, 0, `page exceptions: ${JSON.stringify(pageErrors)}`);

    console.log(`home intake OK: ja JS ${jaBudget.total} B, en JS ${enBudget.total} B, tickets ${baseline} -> ${baseline + 2}`);
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    if (dir) await rm(dir, { recursive: true, force: true });
    if (profile) await rm(profile, { recursive: true, force: true });
  }
});
