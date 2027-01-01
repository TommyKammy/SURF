import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const startScript = join(root, 'local/start.mjs');

const loaderSource = `
export function resolve(specifier, context, nextResolve) {
  if (context.parentURL && context.parentURL.endsWith('/local/start.mjs')) {
    if (specifier === './runtime.mjs') {
      return { url: process.env.SURF_TEST_RUNTIME_STUB, shortCircuit: true };
    }
    if (specifier === './access-ledger-export.mjs') {
      return { url: process.env.SURF_TEST_LEDGER_STUB, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
`;

const runtimeStub = `
import { appendFileSync } from 'node:fs';
const log = (value) => appendFileSync(process.env.SURF_TEST_EVENTS, JSON.stringify(value) + '\\n');
export async function start() {
  return {
    mf: {
      async dispose() {
        log({ event: 'dispose' });
        process.send?.({ type: 'event', name: 'dispose' });
      },
    },
    url: { origin: 'http://127.0.0.1:43123' },
    db: {},
  };
}
`;

const ledgerStub = `
import { appendFileSync } from 'node:fs';
const log = (value) => appendFileSync(process.env.SURF_TEST_EVENTS, JSON.stringify(value) + '\\n');
export const DEFAULT_LEDGER_INTERVAL_MS = 300000;
export const MIN_LEDGER_INTERVAL_MS = 1000;
export const MAX_LEDGER_INTERVAL_MS = 600000;
export async function validateAccessLedgerDirectory() {}
export function startAccessLedgerExports() {
  return {
    firstAttempt: Promise.resolve(),
    async stop() {
      log({ event: 'ledger-stop' });
      process.send?.({ type: 'event', name: 'ledger-stop' });
      if (globalThis.__surfTestReleaseLedgerStop) await globalThis.__surfTestReleaseLedgerStop();
    },
  };
}
`;

const preloadSource = `
import fs from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports, registerHooks } from 'node:module';
import { EventEmitter } from 'node:events';
import { appendFileSync } from 'node:fs';

registerHooks(await import(process.env.SURF_TEST_LOADER));
const log = (event, detail = {}) => appendFileSync(
  process.env.SURF_TEST_EVENTS, JSON.stringify({ event, ...detail }) + '\\n');

let ledgerStopResolve = null;
let statResolve = null;
const state = { spawns: [], restartTimers: [], deadlineTimers: [], emitOnRunnerError: false };
globalThis.__surfTestReleaseLedgerStop = () => new Promise((resolve) => {
  ledgerStopResolve = resolve;
});

const fakeSpawn = (command, args, options) => {
  log('spawn', { command, args });
  const child = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.stdout = null;
  child.stderr = null;
  child.stdin = null;
  child.kill = (signal) => {
    log('kill', { signal });
    if (child.exitCode === null && child.signalCode === null) {
      child.exitCode = 0;
      queueMicrotask(() => child.emit('exit', 0, null));
    }
    return true;
  };
  state.spawns.push(child);
  process.send?.({ type: 'event', name: 'spawn' });
  return child;
};
childProcess.spawn = fakeSpawn;
syncBuiltinESMExports();

const realStat = fs.promises.stat;
fs.promises.stat = async (path, options) => {
  if (process.env.SURF_TEST_GATE_STAT && String(path) === process.env.SURF_TEST_GATE_STAT && !state.statGated) {
    state.statGated = true;
    log('stat-pending', { path: String(path) });
    process.send?.({ type: 'event', name: 'stat-pending' });
    await new Promise((resolve) => { statResolve = resolve; });
    log('stat-released');
  }
  return realStat.call(fs.promises, path, options);
};
syncBuiltinESMExports();

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, ms, ...args) => {
  if (Number(ms) === 2000) {
    const entry = { callback, cleared: false };
    state.restartTimers.push(entry);
    log('restart-timer');
    return { _entry: entry, unref() {}, ref() {} };
  }
  if (Number(ms) === 5000) {
    const entry = { callback, args, cleared: false, unrefed: false };
    state.deadlineTimers.push(entry);
    log('deadline-timer');
    return {
      _deadlineEntry: entry,
      unref() { entry.unrefed = true; return this; },
      ref() { entry.unrefed = false; return this; },
    };
  }
  return realSetTimeout(callback, ms, ...args);
};
const realClearTimeout = globalThis.clearTimeout;
globalThis.clearTimeout = (timer) => {
  if (timer && timer._entry) {
    timer._entry.cleared = true;
    return;
  }
  if (timer && timer._deadlineEntry) {
    timer._deadlineEntry.cleared = true;
    return;
  }
  realClearTimeout(timer);
};

// The last line before the runner is launched; launch() follows it in the same turn.
const realConsoleLog = console.log.bind(console);
console.log = (...args) => {
  realConsoleLog(...args);
  if (String(args[0]).startsWith('自動処理')) process.send?.({ type: 'event', name: 'before-launch' });
};
const realConsoleError = console.error.bind(console);
console.error = (...args) => {
  realConsoleError(...args);
  if (state.emitOnRunnerError && args.some((arg) => String(arg).includes('[operations-runner]'))) {
    state.emitOnRunnerError = false;
    log('signal-on-console-error');
    process.emit('SIGTERM');
  }
};

process.on('message', (message) => {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'release-stat') {
    const resolve = statResolve;
    statResolve = null;
    resolve?.();
    return;
  }
  if (message.type === 'release-ledger') {
    const resolve = ledgerStopResolve;
    ledgerStopResolve = null;
    resolve?.();
    return;
  }
  if (message.type === 'emit') {
    log('emit', { signal: message.signal });
    process.emit(message.signal);
    return;
  }
  if (message.type === 'emit-both') {
    log('emit', { signal: 'SIGINT+SIGTERM' });
    process.emit('SIGINT');
    process.emit('SIGTERM');
    return;
  }
  if (message.type === 'child-error-then-exit') {
    const child = state.spawns.at(-1);
    log('child-error-exit', { spawns: state.spawns.length });
    child.emit('error', new Error('fixture spawn failure'));
    child.emit('exit', 1, null);
    return;
  }
  if (message.type === 'child-exit-with-signal-on-log') {
    const child = state.spawns.at(-1);
    state.emitOnRunnerError = true;
    log('child-exit-with-signal', { spawns: state.spawns.length });
    child.emit('exit', 1, null);
    return;
  }
  if (message.type === 'fire-stop-deadline') {
    const entry = [...state.deadlineTimers].reverse()
      .find((item) => !item.cleared && !item.unrefed);
    if (entry) {
      entry.cleared = true;
      log('stop-deadline-fired');
      entry.callback(...entry.args);
    }
    return;
  }
  if (message.type === 'query') {
    process.send?.({
      type: 'reply', id: message.id,
      spawns: state.spawns.length,
      restartTimers: state.restartTimers.length,
      activeRestartTimers: state.restartTimers.filter((entry) => !entry.cleared).length,
      activeStopTimers: state.deadlineTimers.filter((entry) => !entry.cleared && !entry.unrefed).length,
    });
  }
});
process.send?.({ type: 'ready' });
`;

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'surf-stop-guards-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

async function prepare(t) {
  const dir = await tempDir(t);
  const persist = join(dir, 'data');
  const ledger = join(dir, 'ledgers');
  await mkdir(persist, { mode: 0o700 });
  await mkdir(ledger, { mode: 0o700 });
  const loader = join(dir, 'loader.mjs');
  const runtime = join(dir, 'runtime-stub.mjs');
  const ledgerModule = join(dir, 'ledger-stub.mjs');
  const preload = join(dir, 'preload.mjs');
  const events = join(dir, 'events.jsonl');
  await writeFile(loader, loaderSource);
  await writeFile(runtime, runtimeStub);
  await writeFile(ledgerModule, ledgerStub);
  await writeFile(preload, preloadSource);
  return { dir, persist, ledger, loader, runtime, ledgerModule, preload, events };
}

function startChild(files, extraEnv = {}) {
  const child = spawn(process.execPath, ['--import', pathToFileURL(files.preload).href, startScript], {
    cwd: root,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      TMPDIR: process.env.TMPDIR ?? '',
      LANG: process.env.LANG ?? 'en_US.UTF-8',
      SURF_ENVIRONMENT: 'production',
      SURF_PERSIST: files.persist,
      SURF_LEDGER_DIR: files.ledger,
      SURF_TEST_EVENTS: files.events,
      SURF_TEST_LOADER: pathToFileURL(files.loader).href,
      SURF_TEST_RUNTIME_STUB: pathToFileURL(files.runtime).href,
      SURF_TEST_LEDGER_STUB: pathToFileURL(files.ledgerModule).href,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const state = {
    child, stdout: '', stderr: '', exited: null,
    events: [],
    waiters: new Map(),
    queryId: 0,
  };
  child.stdout.on('data', (chunk) => { state.stdout += chunk; });
  child.stderr.on('data', (chunk) => { state.stderr += chunk; });
  child.on('message', (message) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'event') {
      state.events.push(message.name);
      const waiters = state.waiters.get(message.name);
      if (waiters?.length) waiters.shift()();
      return;
    }
    if (message.type === 'reply') {
      const resolve = state.waiters.get(`reply:${message.id}`);
      if (resolve) {
        state.waiters.delete(`reply:${message.id}`);
        resolve(message);
      }
    }
  });
  state.exited = new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({
      code, signal, stdout: state.stdout, stderr: state.stderr,
    }));
  });
  state.wait = (name, timeoutMs = 15000) => {
    if (state.events.includes(name)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`timed out waiting for ${name}: events=${state.events.join(',')} stderr=${state.stderr.slice(-500)}`));
      }, timeoutMs);
      timer.unref?.();
      const list = state.waiters.get(name) ?? [];
      list.push(() => { clearTimeout(timer); resolve(); });
      state.waiters.set(name, list);
    });
  };
  state.send = (message) => child.send(message);
  state.query = () => new Promise((resolve, reject) => {
    const id = ++state.queryId;
    const timer = setTimeout(() => reject(new Error(`query timeout: ${state.stderr.slice(-500)}`)), 5000);
    timer.unref?.();
    state.waiters.set(`reply:${id}`, (message) => { clearTimeout(timer); resolve(message); });
    child.send({ type: 'query', id });
  });
  state.waitExit = async (timeoutMs = 15000, label = 'child exit') => {
    let timer;
    try {
      return await Promise.race([
        state.exited,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(
            `timed out waiting for ${label}: ${state.stderr.slice(-500)}`,
          )), timeoutMs);
        }),
      ]);
    } catch (error) {
      if (String(error?.message ?? '').startsWith('timed out waiting for')) {
        if (state.child.exitCode === null && state.child.signalCode === null) {
          state.child.kill('SIGKILL');
        }
        let reapTimer;
        await Promise.race([
          state.exited,
          new Promise((resolve) => { reapTimer = setTimeout(resolve, 2000); }),
        ]);
        clearTimeout(reapTimer);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
  state.finish = async () => {
    if (state.child.exitCode === null && state.child.signalCode === null) {
      if (state.child.connected) {
        try {
          state.child.send({ type: 'emit', signal: 'SIGTERM' });
          state.child.send({ type: 'release-ledger' });
        } catch { /* child already closed */ }
      }
      await state.wait('dispose', 5000).catch(() => {});
    }
    return state.waitExit(5000, 'finish exit');
  };
  return state;
}

async function loggedEvents(files) {
  try {
    return (await readFile(files.events, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

test('shutdown does not start twice when SIGINT and SIGTERM arrive together', async (t) => {
  const files = await prepare(t);
  const state = startChild(files);
  try {
    await state.wait('spawn');
    state.send({ type: 'emit-both' });
    await state.wait('ledger-stop');
    const pending = await state.query();
    assert.equal(pending.spawns, 1);
    assert.equal(pending.activeStopTimers, 1);
    state.send({ type: 'release-ledger' });
    await state.wait('dispose');
    const ended = await state.waitExit(15000, 'shutdown exit');
    assert.equal(ended.code, 0, ended.stderr);
    const events = await loggedEvents(files);
    assert.equal(events.filter((entry) => entry.event === 'ledger-stop').length, 1);
    assert.equal(events.filter((entry) => entry.event === 'dispose').length, 1);
  } finally {
    await state.finish();
  }
});

test('a runner exit and error start only one restart', async (t) => {
  const files = await prepare(t);
  const state = startChild(files);
  try {
    await state.wait('spawn');
    state.send({ type: 'child-error-then-exit' });
    const info = await state.query();
    assert.equal(info.spawns, 1);
    assert.equal(info.restartTimers, 1);
    assert.equal(info.activeRestartTimers, 1);
  } finally {
    await state.finish();
  }
});

test('a launch requested while stopping starts no child process', async (t) => {
  const files = await prepare(t);
  const state = startChild(files, { SURF_TEST_GATE_STAT: files.persist });
  try {
    await state.wait('stat-pending');
    state.send({ type: 'emit', signal: 'SIGTERM' });
    await state.wait('ledger-stop');
    state.send({ type: 'release-stat' });
    await state.wait('before-launch');
    const pending = await state.query();
    assert.equal(pending.spawns, 0);
    assert.equal(pending.activeStopTimers, 1);
    state.send({ type: 'release-ledger' });
    const ended = await state.waitExit(15000, 'shutdown exit');
    assert.equal(ended.code, 0, ended.stderr);
    assert.equal((await loggedEvents(files)).filter((entry) => entry.event === 'spawn').length, 0);
  } finally {
    await state.finish();
  }
});

test('a runner finish observed while stopping does not schedule a restart', async (t) => {
  const files = await prepare(t);
  const state = startChild(files);
  try {
    await state.wait('spawn');
    state.send({ type: 'child-exit-with-signal-on-log' });
    const info = await state.query();
    assert.equal(info.spawns, 1);
    assert.equal(info.restartTimers, 0);
  } finally {
    await state.finish();
  }
});
