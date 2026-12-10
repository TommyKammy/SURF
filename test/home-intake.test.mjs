import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';

// Final acceptance for the home intake path: open the normal ticket dialog from
// home in both languages, prove draft/suggestion/submit are handled by the
// ticket route, and count the committed rows in a temporary D1 database.
const CHROME_BIN = process.env.SURF_CHROME_BIN ?? '/usr/bin/google-chrome';
const TIMEOUT = 20_000;
const BUDGET = 64 * 1024;

let chromeAvailable = true;
try {
  await stat(CHROME_BIN);
} catch {
  chromeAvailable = false;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class CDP {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
  }

  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', () => reject(new Error('CDP WebSocket connection failed')));
      this.ws.addEventListener('message', (event) => this.message(event));
      this.ws.addEventListener('close', () => this.closePending());
    });
  }

  message(event) {
    let data;
    try {
      data = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString());
    } catch {
      return;
    }
    if (data.id !== undefined) {
      const pending = this.pending.get(data.id);
      if (!pending) return;
      this.pending.delete(data.id);
      clearTimeout(pending.timer);
      if (data.error) pending.reject(new Error(`CDP ${pending.method}: ${data.error.message}`));
      else pending.resolve(data.result);
      return;
    }
    if (data.method) {
      for (const listener of this.listeners.get(data.method) ?? []) listener(data.params);
    }
  }

  on(method, listener) {
    const list = this.listeners.get(method) ?? [];
    list.push(listener);
    this.listeners.set(method, list);
  }

  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error(`CDP ${method}: not connected`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method}: timeout`));
      }, TIMEOUT);
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  closePending() {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(`CDP ${pending.method}: connection closed`));
    }
    this.pending.clear();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.ws?.close(); } catch { /* cleanup continues */ }
    this.closePending();
  }
}

async function launchChrome(profile) {
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--remote-allow-origins=*',
    '--no-first-run',
    '--no-default-browser-check',
    '--no-sandbox',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-dev-shm-usage',
    '--disable-domain-reliability',
    '--disable-extensions',
    '--disable-sync',
    '--disable-features=Translate,OptimizationHints,MediaRouter,CertificateTransparencyComponentUpdater',
    '--metrics-recording-only',
    '--mute-audio',
    '--no-pings',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    '--window-size=1440,900',
    '--force-device-scale-factor=1',
    'about:blank',
  ];
  const chrome = spawn(CHROME_BIN, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  chrome.stderr.on('data', (chunk) => {
    if (stderr.length < 16_384) stderr += chunk.toString();
  });

  const portFile = join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + TIMEOUT;
  let port = null;
  while (Date.now() < deadline) {
    if (chrome.exitCode !== null) {
      throw new Error(`Chrome exited during startup (exit=${chrome.exitCode}): ${stderr.slice(-1000)}`);
    }
    try {
      const value = Number((await readFile(portFile, 'utf8')).split('\n')[0]);
      if (Number.isInteger(value) && value > 0) {
        port = value;
        break;
      }
    } catch {
      // DevToolsActivePort is written after the browser is ready.
    }
    await sleep(50);
  }
  if (port === null) throw new Error(`Chrome DevTools port unavailable: ${stderr.slice(-1000)}`);

  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
  const page = targets.find((target) => target.type === 'page');
  if (!page?.webSocketDebuggerUrl) throw new Error('Chrome page target not found');
  const cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');
  return { chrome, cdp };
}

async function stopChrome(chrome) {
  if (!chrome || chrome.exitCode !== null || chrome.signalCode !== null) return;
  const exited = new Promise((resolve) => chrome.once('exit', resolve));
  chrome.kill('SIGTERM');
  const timed = await Promise.race([exited.then(() => true), sleep(3000).then(() => false)]);
  if (!timed && chrome.exitCode === null && chrome.signalCode === null) chrome.kill('SIGKILL');
}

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
      throw new Error(`${label} timed out: ${JSON.stringify(snapshot)}${last ? ` / ${last.message}` : ''}`);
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
      location.hash === '#home' && !!document.querySelector('#main .dashboard-grid') &&
      (document.querySelector('#account')?.textContent ?? '').includes('佐藤 美咲')`, 'Japanese home');

    const jaBudget = await jsBudget('Japanese home');
    assert.equal(jaBudget.names.some((name) => name.endsWith('/routes/tickets.js')), false);
    assert.equal(jaBudget.names.some((name) => name.endsWith('/routes/knowledge.js')), false);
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
      !!document.querySelector('#main .dashboard-grid')`, 'home after Japanese ticket');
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
      !!document.querySelector('#main .dashboard-grid') &&
      (document.querySelector('#main [data-action="new-ticket"]')?.textContent ?? '').toLowerCase().includes('new ticket')`,
    'English home');

    await cdp.send('Network.clearBrowserCache');
    await evaluate(`performance.clearResourceTimings()`);
    await cdp.send('Page.reload', { ignoreCache: true });
    await waitFor(`document.readyState === 'complete' &&
      !document.querySelector('#main').hasAttribute('aria-busy') &&
      location.hash === '#home' && !!document.querySelector('#main .dashboard-grid') &&
      (document.querySelector('#main [data-action="new-ticket"]')?.textContent ?? '').toLowerCase().includes('new ticket')`,
    'cold English home');
    const enBudget = await jsBudget('English home');
    assert.equal(enBudget.names.some((name) => name.endsWith('/routes/tickets.js')), false);
    assert.equal(enBudget.names.some((name) => name.endsWith('/routes/knowledge.js')), false);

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
