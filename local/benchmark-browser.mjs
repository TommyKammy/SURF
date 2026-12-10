import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { arch, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { start } from './runtime.mjs';
import { ARTICLE_TARGET, TICKET_TARGET, seedSyntheticData } from './fixtures.mjs';

// WORK_PLAN.md 段階0: 実ブラウザUIで一覧、キーワード検索、最終承認を測る。
// 既存の HTTP/D1 ベンチと同じ 1 万チケット・1 千記事を一時 Miniflare に生成し、
// 既設 Chrome を専用の一時プロファイル・localhost だけで動かす。新規依存なし。
const ITERATIONS = 100;
const READ_WARMUP = 5;
const APPROVAL_WARMUP = 5;
const SEARCH_TERM = 'VPN';
const NO_MATCH_TERM = '__surf_browser_benchmark_no_match__';
const APPROVAL_REQUESTS = ITERATIONS + APPROVAL_WARMUP;
const COMPATIBILITY_DATE = '2026-12-08';
const OPERATION_TIMEOUT_MS = 15_000;
const CDP_TIMEOUT_MS = 30_000;
const CHROME_BIN = process.env.SURF_CHROME_BIN ?? '/usr/bin/google-chrome';
const VIEWPORT = { width: 1440, height: 900, deviceScaleFactor: 1 };
const DIST_MODULE = new URL('../dist/index.js', import.meta.url);

let app;
let dir;
let origin;
let chrome;
let chromeProfile;
let cdp;
let pageErrors = [];
let consoleErrors = [];

function fail(message) {
  throw new Error(message);
}

function assert(condition, message) {
  if (!condition) fail(message);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

function percentile(sorted, value) {
  // HTTP/D1 ベンチと同じ nearest-rank。p50/p95 の比較条件を揃える。
  const rank = Math.ceil((value / 100) * sorted.length) - 1;
  return sorted[Math.max(0, rank)];
}

function summarize(samples) {
  assert(samples.length > 0, '集計対象の標本がありません');
  const sorted = [...samples].sort((a, b) => a - b);
  const total = samples.reduce((sum, sample) => sum + sample, 0);
  return {
    iterations: samples.length,
    p50_ms: round(percentile(sorted, 50)),
    p95_ms: round(percentile(sorted, 95)),
    min_ms: round(sorted[0]),
    max_ms: round(sorted[sorted.length - 1]),
    mean_ms: round(total / samples.length),
  };
}

async function packageVersion(name) {
  try {
    return JSON.parse(await readFile(new URL(`../node_modules/${name}/package.json`, import.meta.url), 'utf8')).version;
  } catch {
    return 'unknown';
  }
}

async function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', done);
      resolve(false);
    }, timeoutMs);
    function done() {
      clearTimeout(timer);
      resolve(true);
    }
    child.once('exit', done);
  });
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
      this.ws.addEventListener('error', () => reject(new Error('CDP WebSocket の接続に失敗しました')));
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

  send(method, params = {}, timeout = CDP_TIMEOUT_MS) {
    if (this.closed) return Promise.reject(new Error(`CDP ${method}: 接続済みではありません`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method}: ${timeout} ms タイムアウト`));
      }, timeout);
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
      pending.reject(new Error(`CDP ${pending.method}: 接続が閉じられました`));
    }
    this.pending.clear();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws?.close();
    } catch {
      // Cleanup must continue.
    }
    this.closePending();
  }
}

async function evaluate(expression, { awaitPromise = false, returnByValue = true } = {}) {
  const response = await cdp.send('Runtime.evaluate', {
    expression, awaitPromise, returnByValue, userGesture: true,
  });
  if (response.exceptionDetails) {
    const detail = response.exceptionDetails.exception?.description ?? response.exceptionDetails.text;
    fail(`ページ内評価に失敗しました: ${detail}`);
  }
  return response.result?.value;
}

async function waitFor(expression, label, timeout = OPERATION_TIMEOUT_MS) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await evaluate(expression);
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(20);
  }
  const snapshot = await evaluate(`({
    hash: location.hash,
    busy: document.querySelector('#main')?.getAttribute('aria-busy') ?? null,
    main: document.querySelector('#main')?.innerText?.slice(0, 500) ?? '',
    dialog: Boolean(document.querySelector('#dialog')?.open)
  })`).catch(() => null);
  const reason = lastError === null ? '' : ` / last=${lastError.message}`;
  fail(`${label} を待機中に ${timeout} ms タイムアウト: ${JSON.stringify(snapshot)}${reason}`);
}

async function nextFrames(count = 2) {
  await evaluate(`new Promise((resolve) => {
    let remaining = ${count};
    function tick() {
      remaining -= 1;
      if (remaining <= 0) resolve(true);
      else requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  })`, { awaitPromise: true });
}

async function pointFor(selector) {
  const scrolled = await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return false;
    element.scrollIntoView({ block: 'center', inline: 'center' });
    return true;
  })()`);
  assert(scrolled, `操作対象 ${selector} が見つかりません`);
  await nextFrames(1);
  const point = await evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    if (rect.width <= 0 || rect.height <= 0 || style.display === 'none' || style.visibility === 'hidden') return null;
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width, height: rect.height };
  })()`);
  assert(point, `操作対象 ${selector} が表示されていません`);
  return point;
}

async function dispatchClick(point) {
  const { x, y } = point;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

async function clickSelector(selector) {
  const point = await pointFor(selector);
  await dispatchClick(point);
}

async function pressEnter() {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    text: '\r', unmodifiedText: '\r',
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
  });
}

function pageHarnessInstall() {
  const state = {
    observer: null, timer: null, resolve: null, promise: null, result: null,
    t0: null, scheduled: false, finished: false, cleanup: null,
  };
  function visible(element) {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
  }
  function matches(conditions) {
    return conditions.every((condition) => {
      const all = Array.from(document.querySelectorAll(condition.selector));
      if (all.length < (condition.min ?? 1)) return false;
      const candidates = condition.text
        ? all.filter((element) => (element.textContent ?? '').includes(condition.text))
        : all;
      if (candidates.length < (condition.textMin ?? 1)) return false;
      return candidates.slice(0, 4).some(visible);
    });
  }
  window.__surfBench = {
    arm(conditions, startType, timeoutMs) {
      if (state.cleanup) state.cleanup();
      state.result = null;
      state.t0 = null;
      state.scheduled = false;
      state.finished = false;
      state.resolve = null;
      state.promise = new Promise((resolve) => { state.resolve = resolve; });
      if (matches(conditions)) {
        return { armed: false, reason: 'target_preexisting', hash: location.hash };
      }
      const started = (event) => {
        if (event.type !== startType || state.t0 !== null) return;
        state.t0 = performance.now();
      };
      window.addEventListener('pointerdown', started, true);
      window.addEventListener('keydown', started, true);
      const finish = (value) => {
        if (state.finished) return;
        state.finished = true;
        state.result = value;
        if (state.cleanup) state.cleanup();
        if (state.resolve) state.resolve(value);
      };
      const check = () => {
        if (state.finished || state.t0 === null || state.scheduled) return;
        if (!matches(conditions)) return;
        state.scheduled = true;
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            finish({
              ok: true,
              visibleMs: performance.now() - state.t0,
              startedAt: state.t0,
              finishedAt: performance.now(),
              hash: location.hash,
            });
          });
        });
      };
      const observer = new MutationObserver(check);
      observer.observe(document.documentElement, {
        childList: true, subtree: true, attributes: true, characterData: true,
      });
      const timer = setTimeout(() => {
        finish({
          ok: false,
          reason: 'timeout',
          visibleMs: state.t0 === null ? null : performance.now() - state.t0,
          hash: location.hash,
        });
      }, timeoutMs);
      state.cleanup = () => {
        observer.disconnect();
        clearTimeout(timer);
        window.removeEventListener('pointerdown', started, true);
        window.removeEventListener('keydown', started, true);
      };
      state.check = check;
      return { armed: true, hash: location.hash };
    },
    wait() {
      return state.promise;
    },
  };
}

async function performanceMetrics() {
  const response = await cdp.send('Performance.getMetrics');
  const metrics = Object.fromEntries(response.metrics.map((entry) => [entry.name, entry.value]));
  assert(Number.isFinite(metrics.ScriptDuration), 'Performance.getMetrics に ScriptDuration がありません');
  return metrics;
}

async function measureAction({ label, targets, startType, dispatch }) {
  const armed = await evaluate(`window.__surfBench.arm(${JSON.stringify(targets)}, ${JSON.stringify(startType)}, ${OPERATION_TIMEOUT_MS})`);
  assert(armed?.armed === true, `${label}: 計測対象が操作前に既に表示されています (${JSON.stringify(armed)})`);
  const before = await performanceMetrics();
  const resultPromise = cdp.send('Runtime.evaluate', {
    expression: 'window.__surfBench.wait()', awaitPromise: true, returnByValue: true,
  }, OPERATION_TIMEOUT_MS + 5_000);
  try {
    await dispatch();
  } catch (error) {
    resultPromise.catch(() => {});
    throw error;
  }
  const response = await resultPromise;
  assert(!response.exceptionDetails, `${label}: 待機中のページ例外 ${response.exceptionDetails?.text}`);
  const result = response.result?.value;
  const after = await performanceMetrics();
  assert(result?.ok === true, `${label}: ${JSON.stringify(result)}`);
  assert(Number.isFinite(result.visibleMs) && result.visibleMs > 0,
    `${label}: visibleMs=${result.visibleMs}`);
  const jsMs = (after.ScriptDuration - before.ScriptDuration) * 1000;
  assert(Number.isFinite(jsMs) && jsMs >= 0, `${label}: JS実行時間が不正です (${jsMs})`);
  return { visibleMs: result.visibleMs, jsMs, hash: result.hash };
}

function api(path, { cookie, method = 'GET', body } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    headers['idempotency-key'] = crypto.randomUUID();
  }
  return fetch(origin + '/api/v1/' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function login(persona) {
  const response = await api('local/login', { method: 'POST', body: { persona } });
  const text = await response.text();
  assert(response.status === 200, `login(${persona}): status=${response.status} body=${text.slice(0, 200)}`);
  const cookie = response.headers.get('set-cookie');
  assert(cookie, `login(${persona}): set-cookie がありません`);
  return cookie.split(';')[0];
}

async function first(query, ...args) {
  return app.db.prepare(query).bind(...args).first();
}

async function ticketCount() {
  return (await first('SELECT count(*) AS n FROM tickets')).n;
}

async function createOwnerRequests(count, requesterCookie, managerCookie) {
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const create = await api('requests', {
      cookie: requesterCookie,
      method: 'POST',
      body: {
        itemId: 'pc-loan',
        revision: 1,
        answers: {
          model: 'Windows ノート',
          startDate: '2027-01-12',
          pickup: `ブラウザベンチ会場 ${index + 1}`,
          reason: `ブラウザ性能測定用の独立申請 ${index + 1}`,
        },
      },
    });
    const createBody = await create.json();
    assert(create.status === 201, `request create ${index + 1}: status=${create.status} body=${JSON.stringify(createBody).slice(0, 300)}`);
    assert(createBody?.replay === false, `request create ${index + 1}: replay=${createBody?.replay}`);
    const id = createBody?.targetId;
    assert(typeof id === 'string' && id, `request create ${index + 1}: targetId がありません`);
    const approval = await api(`requests/${id}/decision`, {
      cookie: managerCookie,
      method: 'POST',
      body: { version: 1, decision: 'approve', reason: '' },
    });
    const approvalBody = await approval.json();
    assert(approval.status === 200, `manager approval ${index + 1}: status=${approval.status} body=${JSON.stringify(approvalBody).slice(0, 300)}`);
    assert(approvalBody?.targetId === id, `manager approval ${index + 1}: targetId が一致しません`);
    ids.push(id);
  }
  const counts = await first(`SELECT count(*) AS total,
    sum(CASE WHEN state = 'owner' THEN 1 ELSE 0 END) AS owner,
    sum(CASE WHEN state = 'owner' AND ticket_id IS NULL THEN 1 ELSE 0 END) AS ready
    FROM catalog_requests`);
  assert(counts.total === count, `準備した申請が ${counts.total} 件で、期待 ${count} 件と一致しません`);
  assert(counts.owner === count, `最終承認待ちの申請が ${counts.owner} 件で、期待 ${count} 件と一致しません`);
  assert(counts.ready === count, `最終承認前に作業チケットがある申請が ${count - counts.ready} 件あります`);
  return ids;
}

async function verifyApproval(id, beforeTickets, seenTicketIds) {
  const request = await first('SELECT state, ticket_id FROM catalog_requests WHERE id = ?', id);
  assert(request, `承認 ${id}: 申請が見つかりません`);
  assert(request.state === 'approved', `承認 ${id}: state=${request.state}`);
  assert(typeof request.ticket_id === 'string' && request.ticket_id, `承認 ${id}: ticket_id がありません`);
  assert(!seenTicketIds.has(request.ticket_id), `承認 ${id}: 作業チケット ${request.ticket_id} が重複しています`);
  seenTicketIds.add(request.ticket_id);
  const ticket = await first('SELECT id, number, kind, status, group_id FROM tickets WHERE id = ?', request.ticket_id);
  assert(ticket, `承認 ${id}: 作業チケット ${request.ticket_id} が存在しません`);
  assert(ticket.kind === 'request', `承認 ${id}: 作業チケットの kind=${ticket.kind}`);
  assert(ticket.status === 'open', `承認 ${id}: 作業チケットの status=${ticket.status}`);
  assert(ticket.group_id === 'helpdesk', `承認 ${id}: 作業チケットの group_id=${ticket.group_id}`);
  const afterTickets = await ticketCount();
  assert(afterTickets === beforeTickets + 1,
    `承認 ${id}: チケット件数が ${beforeTickets} → ${afterTickets} (期待 +1)`);
  return { ticketId: request.ticket_id, ticketNumber: ticket.number };
}

async function launchChrome() {
  assert(typeof WebSocket === 'function', 'この Node には標準 WebSocket がありません');
  chromeProfile = await mkdtemp(join(tmpdir(), 'surf-browser-profile-'));
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${chromeProfile}`,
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
    `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
    '--force-device-scale-factor=1',
    'about:blank',
  ];
  chrome = spawn(CHROME_BIN, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  chrome.stderr.on('data', (chunk) => {
    if (stderr.length < 16_384) stderr += chunk.toString();
  });

  const portFile = join(chromeProfile, 'DevToolsActivePort');
  const deadline = Date.now() + 20_000;
  let port = null;
  while (Date.now() < deadline) {
    if (chrome.exitCode !== null) fail(`Chrome が起動直後に終了しました (exit=${chrome.exitCode}): ${stderr.slice(-1500)}`);
    try {
      const value = Number((await readFile(portFile, 'utf8')).split('\n')[0]);
      if (Number.isInteger(value) && value > 0) {
        port = value;
        break;
      }
    } catch {
      // DevToolsActivePort appears after the browser is ready.
    }
    await sleep(50);
  }
  assert(port !== null, `Chrome の DevTools ポートを取得できませんでした: ${stderr.slice(-1500)}`);

  const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((response) => response.json());
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
  const page = targets.find((target) => target.type === 'page');
  assert(page?.webSocketDebuggerUrl, 'Chrome の page ターゲットが見つかりません');

  cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.open();
  pageErrors = [];
  consoleErrors = [];
  cdp.on('Runtime.exceptionThrown', (params) => {
    pageErrors.push({
      text: params.exceptionDetails?.text ?? '',
      description: params.exceptionDetails?.exception?.description ?? '',
      url: params.exceptionDetails?.url ?? '',
      line: params.exceptionDetails?.lineNumber ?? null,
    });
  });
  cdp.on('Log.entryAdded', (params) => {
    if (params.entry?.level === 'error') {
      consoleErrors.push({ source: params.entry.source, text: params.entry.text, url: params.entry.url ?? '' });
    }
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: VIEWPORT.width, height: VIEWPORT.height, deviceScaleFactor: VIEWPORT.deviceScaleFactor,
    mobile: false, screenWidth: VIEWPORT.width, screenHeight: VIEWPORT.height,
  });
  return { port, version };
}

async function waitAppReady(label) {
  await waitFor(`document.readyState === 'complete' && !!document.querySelector('#main') &&
    !document.querySelector('#main').hasAttribute('aria-busy')`, label, 20_000);
}

async function loginBrowserPersona(id, name) {
  await waitFor(`!!document.querySelector('#main [data-action="login"][data-id="${id}"]')`, `ログイン画面(${id})`, 20_000);
  await clickSelector(`#main [data-action="login"][data-id="${id}"]`);
  await waitFor(`!!document.querySelector('#nav a[href="#tickets"]') &&
    !document.querySelector('#main').hasAttribute('aria-busy') &&
    (document.querySelector('#account')?.textContent ?? '').includes(${JSON.stringify(name)})`, `ログイン後(${id})`, 20_000);
  await nextFrames(2);
}

async function switchBrowserPersona(id, name) {
  await clickSelector('[data-action="accounts"]');
  await waitFor(`Boolean(document.querySelector('#dialog')?.open) &&
    !!document.querySelector('#dialog [data-action="login"][data-id="${id}"]')`, `アカウントダイアログ(${id})`);
  await clickSelector(`#dialog [data-action="login"][data-id="${id}"]`);
  await waitFor(`!document.querySelector('#dialog')?.open &&
    !document.querySelector('#main').hasAttribute('aria-busy') &&
    (document.querySelector('#account')?.textContent ?? '').includes(${JSON.stringify(name)})`, `担当者切替(${id})`, 20_000);
  await nextFrames(2);
}

async function resetList() {
  await evaluate(`location.hash = '#home'`);
  await waitFor(`!document.querySelector('#main').hasAttribute('aria-busy') &&
    !!document.querySelector('#main .dashboard-grid') &&
    !!document.querySelector('#nav a[href="#tickets"]')`, '一覧リセット(home)');
  await nextFrames(2);
}

async function resetSearch() {
  await evaluate(`location.hash = ${JSON.stringify('#knowledge?q=' + encodeURIComponent(NO_MATCH_TERM))}`);
  await waitFor(`!document.querySelector('#main').hasAttribute('aria-busy') &&
    !!document.querySelector('#main .empty') &&
    document.querySelector('#kb-filters input[name="q"]')?.value === ${JSON.stringify(NO_MATCH_TERM)}`, '検索リセット(no-match)');
  await nextFrames(2);
}

async function fillSearch() {
  await clickSelector('#kb-filters input[name="q"]');
  await evaluate(`(() => {
    const input = document.querySelector('#kb-filters input[name="q"]');
    input.focus();
    input.select();
    return true;
  })()`);
  await cdp.send('Input.insertText', { text: SEARCH_TERM });
  await waitFor(`document.querySelector('#kb-filters input[name="q"]')?.value === ${JSON.stringify(SEARCH_TERM)} &&
    document.activeElement === document.querySelector('#kb-filters input[name="q"]')`, '検索語入力');
}

async function resetApproval(id) {
  const hash = '#request/' + id + '?from=approval';
  await evaluate(`location.hash = ${JSON.stringify(hash)}`);
  await waitFor(`!document.querySelector('#main').hasAttribute('aria-busy') &&
    location.hash === ${JSON.stringify(hash)} &&
    !!document.querySelector('#catalog-decision') &&
    !!document.querySelector('#approval-decision') &&
    (document.querySelector('#main .badge')?.textContent ?? '').includes('システム責任者の承認待ち')`, `申請準備(${id})`);
  await nextFrames(2);
}

async function prepareApprovalDecision() {
  await evaluate(`(() => {
    const select = document.querySelector('#approval-decision');
    select.value = 'approve';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return select.value;
  })()`);
  await waitFor(`document.querySelector('#approval-decision')?.value === 'approve'`, '承認判断の選択');
}

async function runList() {
  await resetList();
  const point = await pointFor('#nav a[href="#tickets"]');
  const outcome = await measureAction({
    label: 'ticket_list',
    targets: [
      { selector: '#main .filters' },
      { selector: '#main .ticket-table tbody tr', min: 100 },
    ],
    startType: 'pointerdown',
    dispatch: () => dispatchClick(point),
  });
  const validation = await evaluate(`({
    hash: location.hash,
    rows: document.querySelectorAll('#main .ticket-table tbody tr').length,
    limit: document.querySelector('#main .limit')?.textContent?.trim() ?? ''
  })`);
  assert(validation.hash === '#tickets', `ticket_list: hash=${validation.hash}`);
  assert(validation.rows === 100, `ticket_list: ${validation.rows} 行 (期待 100 行)`);
  assert(validation.limit.includes('先頭の100件'), `ticket_list: 100件上限の表示がありません (${validation.limit})`);
  return outcome;
}

async function runSearch() {
  await resetSearch();
  await fillSearch();
  const outcome = await measureAction({
    label: 'article_search',
    targets: [
      { selector: '#main .article-links li', min: 60 },
      { selector: '#main .limit' },
    ],
    startType: 'keydown',
    dispatch: () => pressEnter(),
  });
  const validation = await evaluate(`({
    hash: location.hash,
    rows: document.querySelectorAll('#main .article-links li').length,
    limit: document.querySelector('#main .limit')?.textContent?.trim() ?? ''
  })`);
  assert(validation.hash.includes('q=VPN'), `article_search: hash=${validation.hash}`);
  assert(validation.rows === 60, `article_search: ${validation.rows} 行 (期待 60 行)`);
  assert(validation.limit.includes('先頭の60件'), `article_search: 60件上限の表示がありません (${validation.limit})`);
  return outcome;
}

async function runApproval(id, seenTicketIds) {
  await resetApproval(id);
  await prepareApprovalDecision();
  const point = await pointFor('#catalog-decision button.button.primary');
  const beforeTickets = await ticketCount();
  const outcome = await measureAction({
    label: 'final_approval',
    targets: [
      { selector: '#main .badge', text: '承認済み' },
      { selector: '#main .approval-history li', min: 2 },
    ],
    startType: 'pointerdown',
    dispatch: () => dispatchClick(point),
  });
  const validation = await evaluate(`({
    hash: location.hash,
    badge: document.querySelector('#main .badge')?.textContent?.trim() ?? '',
    history: document.querySelectorAll('#main .approval-history li').length,
    ticketHref: document.querySelector('#main a[href^="#ticket/"]')?.getAttribute('href') ?? ''
  })`);
  assert(validation.hash === '#request/' + id + '?from=approval', `final_approval: hash=${validation.hash}`);
  assert(validation.badge.includes('承認済み'), `final_approval: badge=${validation.badge}`);
  assert(validation.history >= 2, `final_approval: 承認履歴が ${validation.history} 件です`);
  const verified = await verifyApproval(id, beforeTickets, seenTicketIds);
  if (validation.ticketHref) {
    assert(validation.ticketHref === '#ticket/' + verified.ticketId,
      `final_approval: UI の作業チケット ${validation.ticketHref} と DB ${verified.ticketId} が一致しません`);
  }
  return { ...outcome, ...verified, ticketLinkVisible: validation.ticketHref !== '' };
}

async function measureScenario(label, operation, warmup) {
  for (let index = 0; index < warmup; index += 1) await operation();
  const visible = [];
  const js = [];
  const details = [];
  for (let index = 0; index < ITERATIONS; index += 1) {
    const result = await operation();
    visible.push(result.visibleMs);
    js.push(result.jsMs);
    details.push(result);
  }
  return {
    label,
    visible: summarize(visible),
    js: summarize(js),
    details,
  };
}

async function measureFrameInterval() {
  const intervals = await evaluate(`new Promise((resolve) => {
    const values = [];
    let last = performance.now();
    function tick(now) {
      values.push(now - last);
      last = now;
      if (values.length < 20) requestAnimationFrame(tick);
      else resolve(values.slice(4));
    }
    requestAnimationFrame(tick);
  })`, { awaitPromise: true });
  const sorted = intervals.filter((value) => value > 0).sort((a, b) => a - b);
  assert(sorted.length > 0, 'rAF 間隔を測定できませんでした');
  return round(percentile(sorted, 50));
}

async function closePass() {
  const errors = [];
  try {
    cdp?.close();
  } catch (error) {
    errors.push('cdp: ' + (error instanceof Error ? error.message : String(error)));
  }
  cdp = null;
  try {
    if (chrome) {
      chrome.kill('SIGTERM');
      if (!await waitForExit(chrome, 3_000)) {
        chrome.kill('SIGKILL');
        await waitForExit(chrome, 2_000);
      }
    }
  } catch (error) {
    errors.push('chrome: ' + (error instanceof Error ? error.message : String(error)));
  }
  chrome = null;
  try {
    if (chromeProfile) await rm(chromeProfile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch (error) {
    errors.push('profile: ' + (error instanceof Error ? error.message : String(error)));
  }
  chromeProfile = null;
  try {
    if (app?.mf) await app.mf.dispose();
  } catch (error) {
    errors.push('dispose: ' + (error instanceof Error ? error.message : String(error)));
  }
  app = null;
  try {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch (error) {
    errors.push('rm: ' + (error instanceof Error ? error.message : String(error)));
  }
  dir = null;
  origin = null;
  if (errors.length > 0) throw new Error('BROWSER_BENCHMARK_CLEANUP_ERROR ' + errors.join('; '));
}

async function setup() {
  dir = await mkdtemp(join(tmpdir(), 'surf-browser-benchmark-'));
  app = await start({ persist: dir });
  origin = app.url.origin;
  await seedSyntheticData(app.db);
  try {
    await app.db.prepare('ANALYZE').run();
  } catch {
    // ANALYZE is an optimization only; its absence must not change benchmark correctness.
  }

  const totalTickets = (await first('SELECT count(*) AS n FROM tickets')).n;
  const totalArticles = (await first('SELECT count(*) AS n FROM articles')).n;
  const adminTickets = (await first("SELECT count(*) AS n FROM tickets t JOIN users u ON u.id = 'admin'")).n;
  const searchCount = (await first(`SELECT count(*) AS n FROM articles a
    JOIN article_versions v ON v.article_id = a.id AND v.version = a.published_version
    JOIN users u ON u.id = ?
    WHERE (v.visibility = 'company'
      OR (v.visibility = 'department' AND v.department = u.department)
      OR (v.visibility = 'staff' AND u.role IN ('agent','admin'))
      OR u.role = 'admin')
    AND (instr(lower(v.title), lower(?)) > 0
      OR instr(lower(v.body), lower(?)) > 0
      OR instr(lower(v.category), lower(?)) > 0)`,
  'requester', SEARCH_TERM, SEARCH_TERM, SEARCH_TERM)).n;
  assert(totalTickets === TICKET_TARGET, `初期チケットが ${totalTickets} 件です`);
  assert(totalArticles === ARTICLE_TARGET, `初期記事が ${totalArticles} 件です`);
  assert(adminTickets === TICKET_TARGET, `admin の可視チケットが ${adminTickets} 件です`);
  assert(searchCount > 60, `検索語 ${SEARCH_TERM} の一致記事が ${searchCount} 件です`);

  const [requesterCookie, managerCookie] = await Promise.all([login('requester'), login('manager')]);
  const requestIds = await createOwnerRequests(APPROVAL_REQUESTS, requesterCookie, managerCookie);
  const beforeApprovalTickets = await ticketCount();
  assert(beforeApprovalTickets === TICKET_TARGET,
    `申請準備後にチケットが ${beforeApprovalTickets} 件あります (期待 ${TICKET_TARGET})`);

  const chromeInfo = await launchChrome();
  await cdp.send('Page.navigate', { url: origin + '/' });
  await waitAppReady('初期ページ');
  await evaluate(`(${pageHarnessInstall.toString()})()`);
  await loginBrowserPersona('admin', '高橋 蓮');
  const frameInterval = await measureFrameInterval();

  return {
    totalTickets, totalArticles, adminTickets, searchCount, requestIds,
    beforeApprovalTickets, chromeInfo, frameInterval,
  };
}

function printResult(name, result) {
  const visible = result.visible;
  const js = result.js;
  console.log(`${name}\t${visible.iterations}\t${visible.p50_ms}\t${visible.p95_ms}\t${visible.min_ms}\t${visible.max_ms}\t${visible.mean_ms}\t${js.p50_ms}\t${js.p95_ms}\t${js.min_ms}\t${js.max_ms}\t${js.mean_ms}`);
}

async function main() {
  let dist;
  try {
    dist = {
      bytes: (await stat(DIST_MODULE)).size,
      sha256: createHash('sha256').update(await readFile(DIST_MODULE)).digest('hex'),
    };
  } catch {
    fail('dist/index.js がありません。先に npm run build を実行してください。');
  }
  try {
    await stat(CHROME_BIN);
  } catch {
    fail(`Chrome が見つかりません: ${CHROME_BIN}`);
  }

  const setupResult = await setup();
  const seenRequestIds = new Set();
  const seenTicketIds = new Set();

  const list = await measureScenario('ticket_list', runList, READ_WARMUP);
  await switchBrowserPersona('requester', '佐藤 美咲');
  const search = await measureScenario('article_search', runSearch, READ_WARMUP);
  await switchBrowserPersona('service-owner', '森 健太');
  const approvals = await measureScenario(
    'final_approval',
    () => {
      const id = setupResult.requestIds.shift();
      assert(typeof id === 'string' && id, '最終承認の申請IDが不足しています');
      assert(!seenRequestIds.has(id), `最終承認の申請 ${id} が重複しています`);
      seenRequestIds.add(id);
      return runApproval(id, seenTicketIds);
    },
    APPROVAL_WARMUP,
  );

  assert(setupResult.requestIds.length === 0, `未計測の申請が ${setupResult.requestIds.length} 件残っています`);
  assert(seenRequestIds.size === APPROVAL_REQUESTS,
    `最終承認の申請が ${seenRequestIds.size} 件です (期待 ${APPROVAL_REQUESTS})`);
  assert(seenTicketIds.size === APPROVAL_REQUESTS,
    `最終承認の作業チケットが ${seenTicketIds.size} 件です (期待 ${APPROVAL_REQUESTS})`);
  const afterTickets = await ticketCount();
  assert(afterTickets === setupResult.beforeApprovalTickets + APPROVAL_REQUESTS,
    `最終承認後のチケット増分が ${afterTickets - setupResult.beforeApprovalTickets} 件です`);
  const approved = (await first("SELECT count(*) AS n FROM catalog_requests WHERE state = 'approved'")).n;
  assert(approved === APPROVAL_REQUESTS, `approved の申請が ${approved} 件です`);
  const ticketLinkVisible = approvals.details.filter((entry) => entry.ticketLinkVisible).length;
  assert(pageErrors.length === 0, `ページ例外が ${pageErrors.length} 件あります: ${JSON.stringify(pageErrors.slice(0, 3))}`);
  // 未ログインの初期 /api/v1/me は仕様どおり 401 になり、Chrome が network error として記録する。
  const expectedUnauthenticated = (entry) => entry.source === 'network' &&
    entry.text.includes('401 (Unauthorized)') && entry.url === origin + '/api/v1/me';
  const unexpectedConsoleErrors = consoleErrors.filter((entry) => !expectedUnauthenticated(entry));
  assert(unexpectedConsoleErrors.length === 0,
    `想定外のコンソールエラーが ${unexpectedConsoleErrors.length} 件あります: ${JSON.stringify(unexpectedConsoleErrors.slice(0, 3))}`);
  const consoleErrorSamples = consoleErrors.slice(0, 5);

  const resources = await evaluate(`performance.getEntriesByType('resource').map((entry) => entry.name)`);
  const externalResources = [...new Set(resources.filter((name) => !name.startsWith(origin)))];
  assert(externalResources.length === 0,
    `同一オリジン以外のページリソースがあります: ${externalResources.slice(0, 5).join(', ')}`);

  const environment = {
    generated_at: new Date().toISOString(),
    node: process.version,
    platform: `${platform()} ${arch()}`,
    kernel: release(),
    cpu_model: cpus()[0]?.model ?? 'unknown',
    cpu_logical: cpus().length,
    memory_bytes: totalmem(),
    miniflare: await packageVersion('miniflare'),
    workerd: await packageVersion('workerd'),
    compatibility_date: COMPATIBILITY_DATE,
    dist_bytes: dist.bytes,
    dist_sha256: dist.sha256,
    chrome_path: CHROME_BIN,
    chrome_browser: setupResult.chromeInfo.version.Browser ?? 'unknown',
    chrome_protocol: setupResult.chromeInfo.version['Protocol-Version'] ?? 'unknown',
    chrome_user_agent: setupResult.chromeInfo.version['User-Agent'] ?? 'unknown',
    browser_mode: 'headless=new (no physical display)',
    sandbox: 'disabled (--no-sandbox)',
    viewport: `${VIEWPORT.width}x${VIEWPORT.height} @${VIEWPORT.deviceScaleFactor}x`,
    frame_interval_ms: setupResult.frameInterval,
    origin,
    transport: 'loopback HTTP (127.0.0.1)',
    persistence: 'temporary resourcePersistencePath',
    profile: 'temporary Chrome user-data-dir',
    concurrency: 1,
    external_network: 'Chrome host resolver maps non-127.0.0.1 to ~NOTFOUND; page resource timing asserted same-origin',
    cache: 'initial JS/CSS loaded once; measured operations are SPA hash changes on a warm page',
  };
  const boundaries = [
    '単一プロセス・単一 Worker・loopback HTTP・Miniflare ローカル D1 のみ。既存 .local データは不使用',
    `合成データは HTTP/D1 ベンチと同じ fixtures.mjs: チケット ${setupResult.totalTickets} 件、記事 ${setupResult.totalArticles} 件`,
    'Chrome は既設 /usr/bin/google-chrome を専用の一時 user-data-dir・localhost のみで起動。終了時にプロファイルを削除',
    '同時実行 1。各シナリオ内は直列。初期ページ読込、ログイン、一覧・申請画面への移動、検索語の入力は計測外。計測区間は一覧のナビクリック、検索の Enter、最終承認の送信クリックから',
    `一覧: admin でホームからサイドナビの「チケット」をクリック。${setupResult.adminTickets} 件中 100 件と 100 件上限表示を確認`,
    `検索: requester でナレッジの no-match 画面から検索語 ${SEARCH_TERM} を入力し Enter。一致 ${setupResult.searchCount} 件中 60 件と 60 件上限表示を確認（既存HTTP/D1の article_search と同条件）`,
    `最終承認: service-owner で独立申請 ${APPROVAL_REQUESTS} 件を順に開き、判断「承認」を選択して送信ボタンをクリック。各申請で state=approved、固有の作業チケット1件、チケット総数 +1 を DB で確認し、UI では承認済みバッジと承認履歴2件を確認`,
    'ページ可視時間: 計測対象の pointerdown / keydown から、指定 DOM が表示され、次の2回の requestAnimationFrame が完了するまで。ネットワーク待ち・JS・レイアウト・描画機会を含む',
    'JS実行時間: 同じ区間の CDP Performance.getMetrics ScriptDuration 差分。ページ main thread の V8 実行時間で、ネイティブのレイアウト・描画・ネットワーク待ちは含まない',
    `ウォームアップ: 一覧 ${READ_WARMUP} 回、検索 ${READ_WARMUP} 回、最終承認 ${APPROVAL_WARMUP} 回。計測は各 ${ITERATIONS} 回`,
    '最終承認の準備（申請作成と上長承認）は API で事前実施。計測対象の最終承認そのものは実 UI のクリックで実行し、API だけの代替計測はしない',
    '百分位は nearest-rank。各操作は前の DOM をリセットしてから開始し、対象 DOM が操作前に存在しないことを assert',
    `操作タイムアウト ${OPERATION_TIMEOUT_MS} ms、CDP タイムアウト ${CDP_TIMEOUT_MS} ms。失敗時も Chrome・Miniflare・一時ディレクトリを削除`,
  ];
  const limitations = [
    'headless=new のソフトウェア描画。物理ディスプレイ・GPU・コンポジタの実表示は測らない',
    '「描画機会」は DOM 表示後の2回の rAF で近似する。実測 frame 間隔に依存し、60Hz では約1〜2フレーム分（16.7〜33.4 ms）の待ちを含む',
    'JS実行時間は ScriptDuration 差分で、アプリ JS のほか計測用 MutationObserver / rAF コールバックも含む。関数別内訳・GC・ネイティブ処理は分離しない',
    'ウォームな SPA の遷移のみ。初回 HTML/CSS/JS の取得・解析・初期描画は含まない',
    '単一マシン・単一ブラウザの絶対値。端末間の比較や SLO には使わず、同一環境の回帰比較に使う',
    'ブラウザ計測では D1 の statements / rows_read を再計装しない。SQL 回数と走査行数は既存の HTTP/D1 ベンチ値を使う',
    'CDP のメトリクス分解能と headless のフレームスケジューリングにより、実ブラウザ表示の体感とは差があり得る',
  ];
  const unmeasured = [
    '初回ロード（HTML/CSS/JS 転送・解析・初期描画）',
    '関数別 CPU プロファイル、レイアウト / スタイル再計算 / ペイントのネイティブ時間内訳',
    'ディスプレイへのプレゼンテーション完了時刻（vsync / presentation feedback）',
    'メモリ使用量、GC 一時停止、ネットワーク帯域・RTT の変化',
    'モバイル幅・タッチ操作・キーボードのみの操作',
  ];

  const scenarios = {
    ticket_list: { visible: list.visible, js: list.js },
    article_search: { visible: search.visible, js: search.js },
    final_approval: { visible: approvals.visible, js: approvals.js },
  };

  console.log('SURF 段階0 ブラウザ性能ベースライン（実UI）');
  console.log('');
  console.log('[環境]');
  console.log(`- 日時: ${environment.generated_at}`);
  console.log(`- Chrome: ${environment.chrome_browser} / protocol ${environment.chrome_protocol}`);
  console.log(`- 実行: ${environment.chrome_path} / ${environment.browser_mode} / sandbox ${environment.sandbox}`);
  console.log(`- Viewport: ${environment.viewport} / rAF 間隔 p50 ${environment.frame_interval_ms} ms`);
  console.log(`- Node.js: ${environment.node}`);
  console.log(`- OS: ${environment.platform} / kernel ${environment.kernel}`);
  console.log(`- CPU: ${environment.cpu_model} (${environment.cpu_logical} logical)`);
  console.log(`- Memory: ${Math.round(environment.memory_bytes / 1024 / 1024)} MiB`);
  console.log(`- Miniflare: ${environment.miniflare} / workerd ${environment.workerd}`);
  console.log(`- Compatibility date: ${environment.compatibility_date}`);
  console.log(`- dist/index.js: ${environment.dist_bytes} B, sha256 ${environment.dist_sha256}`);
  console.log(`- Origin: ${environment.origin}`);
  console.log('');
  console.log('[境界]');
  for (const boundary of boundaries) console.log(`- ${boundary}`);
  console.log('');
  console.log('[データ]');
  console.log(`- tickets=${setupResult.totalTickets} / articles=${setupResult.totalArticles}`);
  console.log(`- admin 可視チケット=${setupResult.adminTickets} / 検索一致=${setupResult.searchCount} (${SEARCH_TERM})`);
  console.log(`- 最終承認用の独立申請=${APPROVAL_REQUESTS} (ウォームアップ ${APPROVAL_WARMUP} + 計測 ${ITERATIONS})`);
  console.log(`- 承認前 tickets=${setupResult.beforeApprovalTickets} / 承認後 tickets=${afterTickets}`);
  console.log('');
  console.log('[結果]');
  console.log('scenario\titerations\tvisible_p50_ms\tvisible_p95_ms\tvisible_min_ms\tvisible_max_ms\tvisible_mean_ms\tjs_p50_ms\tjs_p95_ms\tjs_min_ms\tjs_max_ms\tjs_mean_ms');
  printResult('ticket_list', list);
  printResult('article_search', search);
  printResult('final_approval', approvals);
  console.log('');
  console.log('[検証]');
  console.log(`- 一覧: 全 ${ITERATIONS} 回で 200 応答後の 100 行と 100 件上限表示を確認`);
  console.log(`- 検索: 全 ${ITERATIONS} 回で 60 行と 60 件上限表示を確認`);
  console.log(`- 最終承認: 全 ${ITERATIONS} 回で 承認済み バッジと承認履歴2件を確認`);
  console.log(`- 最終承認 ${APPROVAL_REQUESTS} 件（ウォームアップ含む）は申請ID・作業チケットIDとも一意`);
  console.log(`- 承認後のチケット増分 ${afterTickets - setupResult.beforeApprovalTickets} 件、state=approved ${approved} 件`);
  console.log(`- 作業チケットへの UI リンクが表示された承認: ${ticketLinkVisible} 件（seed の service-owner は helpdesk 非所属のため、表示されない場合は DB で確認）`);
  console.log(`- ページ例外 ${pageErrors.length} 件、想定外のコンソールエラー ${unexpectedConsoleErrors.length} 件、同一オリジン外のページリソース ${externalResources.length} 件`);
  console.log(`- 想定内の初期 401 (/api/v1/me) ${consoleErrors.length - unexpectedConsoleErrors.length} 件`);
  if (consoleErrorSamples.length) console.log(`- コンソールエラー例: ${JSON.stringify(consoleErrorSamples)}`);
  console.log('');
  console.log('[限界]');
  for (const limitation of limitations) console.log(`- ${limitation}`);
  console.log('');
  console.log('[未計測]');
  for (const item of unmeasured) console.log(`- ${item}`);
  console.log('');
  console.log('[再現条件]');
  console.log('- npm run build 後に node local/benchmark-browser.mjs。本スクリプトはビルドしない');
  console.log(`- Chrome は ${CHROME_BIN}（SURF_CHROME_BIN で変更可）。専用の一時プロファイルを使用し、終了時に削除`);
  console.log('- 一時 Miniflare D1 に fixtures.mjs で 1 万チケット・1 千記事を生成。既存 .local や既存 DB は編集しない');
  console.log(`- ウォームアップ: 一覧 ${READ_WARMUP}、検索 ${READ_WARMUP}、最終承認 ${APPROVAL_WARMUP}。計測は各 ${ITERATIONS} 回`);
  console.log('- 百分位: nearest-rank (p50=ceil(0.50*n), p95=ceil(0.95*n))');
  console.log('- 可視時間は pointerdown / keydown から対象 DOM 表示後の2回の rAF まで。JS は CDP ScriptDuration 差分');
  console.log('');
  console.log('BROWSER_BENCHMARK_JSON ' + JSON.stringify({
    environment,
    boundaries,
    data: {
      tickets: setupResult.totalTickets,
      articles: setupResult.totalArticles,
      adminTickets: setupResult.adminTickets,
      searchMatches: setupResult.searchCount,
      approvalRequests: APPROVAL_REQUESTS,
      ticketsBeforeApproval: setupResult.beforeApprovalTickets,
      ticketsAfterApproval: afterTickets,
    },
    warmup: { reads: READ_WARMUP, approvals: APPROVAL_WARMUP },
    iterations: ITERATIONS,
    results: scenarios,
    definitions: {
      visible: 'pointerdown / keydown of the measured UI operation -> target DOM visible -> two requestAnimationFrame callbacks complete',
      js: 'delta of CDP Performance.getMetrics ScriptDuration over the same interval (page main thread V8, excluding native layout/paint/network wait)',
      percentile: 'nearest-rank',
    },
    verification: {
      approvals: APPROVAL_REQUESTS,
      uniqueRequests: seenRequestIds.size,
      uniqueWorkTickets: seenTicketIds.size,
      ticketsBeforeApproval: setupResult.beforeApprovalTickets,
      ticketsAfterApproval: afterTickets,
      approvedRequests: approved,
      ticketLinkVisible,
      pageExceptions: pageErrors.length,
      consoleErrors: consoleErrors.length,
      unexpectedConsoleErrors: unexpectedConsoleErrors.length,
      expectedInitialUnauthenticated: consoleErrors.length - unexpectedConsoleErrors.length,
      consoleErrorSamples,
      sameOriginResources: true,
      externalPageResources: externalResources.length,
    },
    limitations,
    unmeasured,
  }));
}

try {
  await main();
} catch (error) {
  console.error('BROWSER_BENCHMARK_FAILED: ' + (error instanceof Error ? error.message : String(error)));
  if (error instanceof Error && error.stack) console.error(error.stack);
  process.exitCode = 1;
} finally {
  try {
    await closePass();
  } catch (error) {
    console.error('BROWSER_BENCHMARK_CLEANUP_ERROR: ' + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
