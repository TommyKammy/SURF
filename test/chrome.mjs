// Headless Chrome for browser tests: launch with a throwaway profile, talk to
// the page over the DevTools protocol, and stop it again.
import { spawn } from 'node:child_process';
import { readFile, rm, stat } from 'node:fs/promises';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { installStaleScreen, instrumentStaleScreen, takeStaleFailure } from './stale-screen.mjs';

export const CHROME_BIN = process.env.SURF_CHROME_BIN ?? '/usr/bin/google-chrome';
export const TIMEOUT = 20_000;

export let chromeAvailable = true;
try {
  await stat(CHROME_BIN);
} catch {
  chromeAvailable = false;
}

export function sleep(ms) {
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

  send(method, params = {}, sessionId) {
    return this.raw(method, params, sessionId);
  }

  raw(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error(`CDP ${method}: not connected`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method}: timeout`));
      }, TIMEOUT);
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        const message = { id, method, params };
        if (sessionId) message.sessionId = sessionId;
        this.ws.send(JSON.stringify(message));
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

const TRACE_SOURCE = String.raw`(() => {
  if (window.__surfTraceInstalled) return;
  window.__surfTraceInstalled = true;
  const trace = { entries: [], renderStarts: 0, renderEnds: 0 };
  window.__surfTrace = trace;
  const record = (kind, detail) => {
    try {
      trace.entries.unshift(Math.round(performance.now()) + 'ms ' + kind + (detail ? ' ' + detail : ''));
      if (trace.entries.length > 120) trace.entries.length = 120;
    } catch { /* tracing must not affect the app */ }
  };
  const safeHash = (value) => {
    const raw = String(value == null ? '' : value);
    const q = raw.indexOf('?');
    if (q < 0) return raw || '#';
    const keys = raw.slice(q + 1).split('&').map((part) => part.split('=')[0]).filter(Boolean);
    return raw.slice(0, q) + '?keys=' + keys.join(',');
  };
  const safeUrl = (input) => {
    const raw = typeof input === 'string' ? input : input && input.url;
    if (!raw) return '';
    try {
      const url = new URL(raw, location.href);
      const keys = [...new Set(url.searchParams.keys())];
      return url.pathname + (keys.length ? '?keys=' + keys.join(',') : '');
    } catch {
      return String(raw).split('?')[0];
    }
  };
  const safeLink = (value) => {
    const raw = String(value);
    return raw.startsWith('#') ? safeHash(raw) : safeUrl(raw);
  };
  const elementLabel = (node) => {
    if (!node || node.nodeType !== 1) return String((node && node.nodeName) || '');
    const parts = [];
    for (const attr of node.attributes || []) {
      const name = attr.name.toLowerCase();
      const keep = name.startsWith('data-')
        || ['type', 'name', 'role', 'href', 'for', 'aria-expanded', 'aria-selected', 'aria-current', 'aria-busy', 'aria-controls'].includes(name);
      if (!keep) continue;
      const value = name === 'href' ? safeLink(attr.value) : String(attr.value).slice(0, 120);
      parts.push(name + '=' + JSON.stringify(value));
    }
    const disabled = Boolean(node.disabled) || node.hasAttribute('disabled');
    parts.push('disabled=' + disabled);
    return node.tagName.toLowerCase() + (node.id ? '#' + node.id : '') + ' [' + parts.join(' ') + ']';
  };
  const targetElement = (target) => {
    if (!target || target.nodeType !== 1) return target;
    return target.closest('button,a,input,select,textarea,summary,label,[data-action],[data-open],[role="button"]') || target;
  };
  const callerFrame = () => {
    const stack = String(new Error().stack || '').split('\n');
    for (const line of stack) {
      if (line.includes('surf-trace.js')) continue;
      const match = line.match(/([^/\\\s()]+\.m?js):(\d+):(\d+)/);
      if (match) return match[1] + ':' + match[2];
    }
    return 'unknown';
  };
  document.addEventListener('click', (event) => {
    record('click', elementLabel(targetElement(event.target)));
  }, true);
  document.addEventListener('submit', (event) => {
    record('submit', elementLabel(event.target));
  }, true);
  window.addEventListener('hashchange', () => record('hashchange', safeHash(location.hash)));
  try {
    const nativeClick = HTMLElement.prototype.click;
    HTMLElement.prototype.click = function () {
      let disabled = false;
      try {
        disabled = Boolean(this.disabled) || (typeof this.matches === 'function' && this.matches(':disabled'));
      } catch {
        disabled = Boolean(this.disabled);
      }
      if (disabled) record('click-ignored', elementLabel(this));
      return nativeClick.apply(this, arguments);
    };
  } catch { /* DOM prototypes are unavailable */ }
  try {
    const nativeSet = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      const result = nativeSet.apply(this, arguments);
      if (this.id === 'main' && String(name).toLowerCase() === 'aria-busy' && String(value) === 'true') {
        trace.renderStarts += 1;
        record('render-start', '#' + trace.renderStarts + ' ' + callerFrame());
      }
      return result;
    };
    const nativeRemove = Element.prototype.removeAttribute;
    Element.prototype.removeAttribute = function (name) {
      const had = this.id === 'main' && String(name).toLowerCase() === 'aria-busy' && this.hasAttribute('aria-busy');
      const result = nativeRemove.apply(this, arguments);
      if (had) {
        trace.renderEnds += 1;
        record('render-end', '#' + trace.renderEnds);
      }
      return result;
    };
  } catch { /* DOM prototypes are unavailable */ }
  try {
    const nativeFetch = window.fetch && window.fetch.bind(window);
    if (nativeFetch) {
      window.fetch = function (input, init) {
        const method = String((init && init.method)
          || (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')).toUpperCase();
        const label = method + ' ' + safeUrl(input);
        record('net-start', label);
        let promise;
        try {
          promise = nativeFetch(input, init);
        } catch (error) {
          record('net-fail', ((error && error.name) || 'Error') + ' ' + label);
          throw error;
        }
        return promise.then(
          (response) => {
            record('net-response', ((response && response.status != null) ? response.status : '?') + ' ' + label);
            return response;
          },
          (error) => {
            record('net-fail', ((error && error.name) || 'Error') + ' ' + label);
            throw error;
          },
        );
      };
    }
  } catch { /* fetch is unavailable */ }
})();
//# sourceURL=surf-trace.js`;

const DESCRIBE_EXPRESSION = String.raw`(() => {
  const safeHash = (value) => {
    const raw = String(value == null ? '' : value);
    const q = raw.indexOf('?');
    if (q < 0) return raw || '#';
    const keys = raw.slice(q + 1).split('&').map((part) => part.split('=')[0]).filter(Boolean);
    return raw.slice(0, q) + '?keys=' + keys.join(',');
  };
  const safeLink = (value) => {
    const raw = String(value);
    if (raw.startsWith('#')) return safeHash(raw);
    try {
      const url = new URL(raw, location.href);
      const keys = [...new Set(url.searchParams.keys())];
      return url.pathname + (keys.length ? '?keys=' + keys.join(',') : '');
    } catch {
      return raw.split('?')[0];
    }
  };
  const elementLabel = (node) => {
    if (!node || node.nodeType !== 1) return String((node && node.nodeName) || '');
    const parts = [];
    for (const attr of node.attributes || []) {
      const name = attr.name.toLowerCase();
      const keep = name.startsWith('data-')
        || ['type', 'name', 'role', 'href', 'for', 'aria-expanded', 'aria-selected', 'aria-current', 'aria-busy', 'aria-controls'].includes(name);
      if (!keep) continue;
      const value = name === 'href' ? safeLink(attr.value) : String(attr.value).slice(0, 120);
      parts.push(name + '=' + JSON.stringify(value));
    }
    parts.push('disabled=' + (Boolean(node.disabled) || node.hasAttribute('disabled')));
    return node.tagName.toLowerCase() + (node.id ? '#' + node.id : '') + ' [' + parts.join(' ') + ']';
  };
  const trace = window.__surfTrace || {};
  const main = document.querySelector('#main');
  return {
    hash: safeHash(location.hash),
    busy: main ? main.getAttribute('aria-busy') : null,
    dialogs: [...document.querySelectorAll('dialog[open]')].map(elementLabel),
    focus: elementLabel(document.activeElement),
    renderStarts: trace.renderStarts ?? 0,
    renderEnds: trace.renderEnds ?? 0,
    trace: Array.isArray(trace.entries) ? trace.entries : [],
  };
})()`;

export async function installTrace(cdp, sessionId) {
  await installStaleScreen(cdp, sessionId);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: TRACE_SOURCE }, sessionId);
  try {
    await cdp.send('Runtime.evaluate', { expression: TRACE_SOURCE }, sessionId);
  } catch {
    // The new-document script still covers the next document.
  }
}

export async function describePage(evaluate) {
  try {
    const data = await evaluate(DESCRIBE_EXPRESSION);
    if (!data || typeof data !== 'object') {
      return `page description unavailable: ${String(data)}`;
    }
    return [
      `page hash=${data.hash}`,
      `main[aria-busy]=${data.busy}`,
      `renders=${data.renderStarts}/${data.renderEnds}`,
      `dialogs=${JSON.stringify(data.dialogs)}`,
      `focus=${JSON.stringify(data.focus)}`,
      `trace=${JSON.stringify(data.trace)}`,
    ].join(' ');
  } catch (error) {
    let message = 'unknown';
    try { message = error?.message ?? String(error); } catch { /* keep fallback */ }
    return `page description unavailable: ${message}`;
  }
}

const detached = process.platform !== 'win32';
const cleanupHandlers = new WeakMap();
const cdpForChrome = new WeakMap();
const profileForChrome = new WeakMap();

function killGroup(pid, signal) {
  if (!pid) return;
  try {
    process.kill(detached ? -pid : pid, signal);
  } catch {
    // Process or process group already exited.
  }
}

export async function launchChrome(profile) {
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
  const chrome = spawn(CHROME_BIN, args, { stdio: ['ignore', 'ignore', 'pipe'], detached });
  const onParentExit = () => killGroup(chrome.pid, 'SIGKILL');
  cleanupHandlers.set(chrome, onParentExit);
  profileForChrome.set(chrome, profile);
  process.once('exit', onParentExit);
  chrome.once('exit', () => {
    const handler = cleanupHandlers.get(chrome);
    if (handler) {
      process.off('exit', handler);
      cleanupHandlers.delete(chrome);
    }
  });
  let stderr = '';
  chrome.stderr.on('data', (chunk) => {
    if (stderr.length < 16_384) stderr += chunk.toString();
  });

  let cdp = null;
  try {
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
    if (port === null) {
      const written = await readFile(portFile, 'utf8').catch((error) => error.code);
      throw new Error(`Chrome DevTools port unavailable after ${TIMEOUT}ms: pid=${chrome.pid} exit=${chrome.exitCode} `
        + `signal=${chrome.signalCode} portFile=${JSON.stringify(written)} load=${loadavg()[0].toFixed(1)} `
        + `stderr=${JSON.stringify(stderr.slice(-1000))}`);
    }

    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
    const page = targets.find((target) => target.type === 'page');
    if (!page?.webSocketDebuggerUrl) throw new Error('Chrome page target not found');
    cdp = new CDP(page.webSocketDebuggerUrl);
    instrumentStaleScreen(cdp);
    cdpForChrome.set(chrome, cdp);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    await installTrace(cdp);
    return { chrome, cdp };
  } catch (error) {
    try { cdp?.close(); } catch { /* cleanup continues */ }
    try { await stopChrome(chrome); } catch { /* keep the startup error */ }
    throw error;
  }
}

export async function stopChrome(chrome) {
  if (!chrome) return;
  // Detached helpers can inherit stderr and keep the Node process alive.
  try { chrome.stderr?.destroy(); } catch { /* cleanup continues */ }
  const pid = chrome.pid;
  if (chrome.exitCode === null && chrome.signalCode === null) {
    const exited = new Promise((resolve) => chrome.once('exit', resolve));
    killGroup(pid, 'SIGTERM');
    const timed = await Promise.race([exited.then(() => true), sleep(3000).then(() => false)]);
    if (!timed && chrome.exitCode === null && chrome.signalCode === null) killGroup(pid, 'SIGKILL');
  }
  // Ensure Chrome helper subprocesses (GPU/Crashpad/Storage) release profile files before rm().
  if (detached && pid) {
    killGroup(pid, 'SIGKILL');
    const deadline = Date.now() + 1000;
    while (Date.now() < deadline) {
      try {
        process.kill(-pid, 0);
        await sleep(25);
      } catch {
        break;
      }
    }
  }
  const handler = cleanupHandlers.get(chrome);
  if (handler) {
    process.off('exit', handler);
    cleanupHandlers.delete(chrome);
  }
  const profile = profileForChrome.get(chrome);
  if (profile) {
    profileForChrome.delete(chrome);
    // Dying helpers can still add cache files under load, so a single rm() may
    // fail with ENOTEMPTY. The caller's own rm() still reports a real problem.
    await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(() => {});
  }
  const cdp = cdpForChrome.get(chrome);
  if (cdp) {
    cdpForChrome.delete(chrome);
    const failure = takeStaleFailure(cdp);
    if (failure) throw failure;
  }
}

