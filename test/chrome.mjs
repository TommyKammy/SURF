// Headless Chrome for browser tests: launch with a throwaway profile, talk to
// the page over the DevTools protocol, and stop it again.
import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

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

const detached = process.platform !== 'win32';
const cleanupHandlers = new WeakMap();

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

export async function stopChrome(chrome) {
  if (!chrome) return;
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
}

