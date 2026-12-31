#!/usr/bin/env node
// Standalone SURF monitor. It is intentionally not started by local/start.mjs:
// it keeps watching when SURF itself is stopped and sends fixed-format notices
// to a configured local test destination.
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { uptime } from 'node:os';
import { dirname } from 'node:path';
import {
  buildNotificationPayload, confirmNotification, createInitialState, evaluateMonitor,
  prepareStateForStart, validateState, validateStatus,
} from './monitor-rules.mjs';
import { WeakSecretError, weakSecret } from '../src/secrets.ts';

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const STATE_VERSION = 1;

class MonitorError extends Error {}
class ConfigError extends MonitorError {}

function parseArgs(argv) {
  const result = { once: false, test: false, help: false };
  for (const arg of argv) {
    if (arg === '--once') result.once = true;
    else if (arg === '--test') result.test = true;
    else if (arg === '--help' || arg === '-h') result.help = true;
    else throw new ConfigError(`不明な引数です: ${arg}`);
  }
  if (result.once && result.test) throw new ConfigError('--once と --test は同時に指定できません。');
  return result;
}

function usage() {
  console.log(`SURF monitor
  node local/monitor.mjs [--once] [--test] [--help]

  --once   1回だけ確認して終了（SURF の異常・通知の送信失敗は終了コード1）
  --test   試験の通知を1件送って終了
  --help   この使い方を表示

環境変数:
  SURF_MONITOR_URL                確認する SURF の origin（http の localhost か https）
  SURF_COMPANY_ID                 会社ID（鍵を使う時は必須）
  SURF_MONITOR_KEY_FILE           監視の鍵ファイル（未指定なら health だけを確認）
  SURF_MONITOR_DESTINATION_FILE   送り先 URL を1行書いたファイル
  SURF_MONITOR_FORMAT             slack（既定）または teams
  SURF_MONITOR_STATE              状態ファイル（必須）
  SURF_MONITOR_INTERVAL_MS        確認間隔ミリ秒（既定 60000、1000 以上）
  SURF_MONITOR_EXTERNAL           localhost 以外へ送る時の承認値 approved
  SURF_ENVIRONMENT                development では localhost 以外へ送らない`);
}

function validateSurfOrigin(value) {
  if (typeof value !== 'string' || !value) {
    throw new ConfigError('SURF_MONITOR_URL を指定してください。');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError('SURF_MONITOR_URL は URL で指定してください。');
  }
  if (url.username || url.password || url.search || url.hash
      || (url.pathname !== '/' && url.pathname !== '')) {
    throw new ConfigError('SURF_MONITOR_URL は origin だけを指定してください。');
  }
  if (url.protocol === 'https:') {
    if (!url.hostname) throw new ConfigError('SURF_MONITOR_URL のホストを確認してください。');
  } else if (url.protocol === 'http:') {
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) {
      throw new ConfigError('SURF_MONITOR_URL の http は localhost か 127.0.0.1 だけを使えます。');
    }
  } else {
    throw new ConfigError('SURF_MONITOR_URL は http か https で指定してください。');
  }
  return url.origin;
}

function validateFormat(value) {
  const format = value === undefined || value === '' ? 'slack' : value;
  if (format !== 'slack' && format !== 'teams') {
    throw new ConfigError('SURF_MONITOR_FORMAT は slack か teams を指定してください。');
  }
  return format;
}

function parseInterval(value) {
  const interval = value === undefined || value === '' ? 60_000 : Number(value);
  if (!Number.isInteger(interval) || interval < 1000) {
    throw new ConfigError('SURF_MONITOR_INTERVAL_MS は 1000 以上の整数で指定してください。');
  }
  return interval;
}

async function readSecureFile(path, label) {
  if (typeof path !== 'string' || !path) throw new ConfigError(`${label} を指定してください。`);
  const info = await lstat(path).catch(() => null);
  if (!info) throw new ConfigError(`${label} を読み取れません。`);
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new ConfigError(`${label} は通常ファイルにしてください。`);
  }
  if ((info.mode & 0o077) !== 0) {
    throw new ConfigError(`${label} はグループとその他に権限がないファイル（0600 など）にしてください。`);
  }
  try {
    return await readFile(path, 'utf8');
  } catch {
    throw new ConfigError(`${label} を読み取れません。`);
  }
}

async function readKeyFile(path, env) {
  const value = (await readSecureFile(path, 'SURF_MONITOR_KEY_FILE')).trim();
  if (env.SURF_ENVIRONMENT !== 'development' && weakSecret(value)) {
    throw new WeakSecretError(['SURF_MONITOR_KEY_FILE']);
  }
  if (!/^surf_mon_v1_[a-f0-9]{64}$/.test(value)) {
    throw new ConfigError('SURF_MONITOR_KEY_FILE の鍵の形式を確認してください。');
  }
  return value;
}

async function readDestinationFile(path, env) {
  const text = await readSecureFile(path, 'SURF_MONITOR_DESTINATION_FILE');
  let line = text;
  if (line.endsWith('\n')) line = line.slice(0, -1);
  if (!line || line.includes('\n') || line.includes('\r') || /\s/.test(line)) {
    throw new ConfigError('SURF_MONITOR_DESTINATION_FILE は URL を1行だけ書いてください。');
  }
  let url;
  try {
    url = new URL(line);
  } catch {
    throw new ConfigError('SURF_MONITOR_DESTINATION_FILE の URL を確認してください。');
  }
  if (url.username || url.password) {
    throw new ConfigError('送り先 URL に利用者名やパスワードを書かないでください。');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('送り先 URL は http か https にしてください。');
  }
  if (!url.hostname) throw new ConfigError('送り先 URL にホストがありません。');
  const localhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (!localhost) {
    if (env.SURF_MONITOR_EXTERNAL !== 'approved') {
      throw new ConfigError('送り先が localhost 以外です。SURF_MONITOR_EXTERNAL=approved が必要です。');
    }
    if (url.protocol !== 'https:') {
      throw new ConfigError('localhost 以外の送り先は https にしてください。');
    }
    if (env.SURF_ENVIRONMENT === 'development') {
      throw new ConfigError('SURF_ENVIRONMENT=development では localhost 以外へ送れません。');
    }
  }
  return url.href;
}

function loadConfig(env, { test = false } = {}) {
  const url = validateSurfOrigin(env.SURF_MONITOR_URL);
  const format = validateFormat(env.SURF_MONITOR_FORMAT);
  const interval = parseInterval(env.SURF_MONITOR_INTERVAL_MS);
  const statePath = env.SURF_MONITOR_STATE;
  if (typeof statePath !== 'string' || !statePath) {
    throw new ConfigError('SURF_MONITOR_STATE を指定してください。');
  }
  const destinationPath = env.SURF_MONITOR_DESTINATION_FILE;
  if (typeof destinationPath !== 'string' || !destinationPath) {
    throw new ConfigError('SURF_MONITOR_DESTINATION_FILE を指定してください。');
  }
  const keyPath = env.SURF_MONITOR_KEY_FILE;
  const keyMode = Boolean(keyPath);
  let rawCompany = env.SURF_COMPANY_ID;
  let company = null;
  if (rawCompany !== undefined && rawCompany !== '') {
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(rawCompany)) {
      throw new ConfigError('SURF_COMPANY_ID を確認してください。');
    }
    company = rawCompany;
  }
  if (keyMode && !company) {
    throw new ConfigError('SURF_MONITOR_KEY_FILE を使うには SURF_COMPANY_ID を指定してください。');
  }
  return { url, format, interval, statePath, destinationPath, keyPath, keyMode, company, test };
}

async function validateStartupFiles(config, env) {
  await readDestinationFile(config.destinationPath, env);
  if (config.keyMode) await readKeyFile(config.keyPath, env);
}

async function readStateFile(path, { url, company }) {
  const info = await lstat(path).catch(() => null);
  if (!info) return createInitialState({ url, company });
  if (!info.isFile()) throw new MonitorError('状態ファイルが通常ファイルではありません。');
  let parsed;
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    throw new MonitorError('状態ファイルが壊れています。');
  }
  if (!parsed || parsed.version !== STATE_VERSION) {
    throw new MonitorError('状態ファイルの形式が正しくありません。');
  }
  try {
    return validateState(parsed, { url, company });
  } catch (error) {
    throw new MonitorError(error instanceof Error
      ? error.message : '状態ファイルの形式が正しくありません。');
  }
}

async function writeStateFile(path, state) {
  await mkdir(dirname(path), { recursive: true });
  const body = JSON.stringify(state, null, 2) + '\n';
  const temporary = `${path}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(body, 'utf8');
    await handle.sync();
    await handle.chmod(0o600);
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

async function acquireLock(lockPath) {
  await mkdir(dirname(lockPath), { recursive: true });
  const body = JSON.stringify({ pid: process.pid }) + '\n';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await open(lockPath, 'wx', 0o600).then(async (handle) => {
        try {
          await handle.writeFile(body, 'utf8');
          await handle.chmod(0o600);
        } finally {
          await handle.close();
        }
      });
      return async () => { await rm(lockPath, { force: true }); };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw new MonitorError('状態ファイルの排他ファイルを作れません。');
      let owner = null;
      try {
        // A lock from before the last boot is stale even if its PID is in use again.
        if ((await stat(lockPath)).mtimeMs >= Date.now() - uptime() * 1000) {
          owner = JSON.parse(await readFile(lockPath, 'utf8'))?.pid;
        }
      } catch {
        owner = null;
      }
      if (processAlive(owner)) {
        throw new MonitorError('同じ状態ファイルを使う監視プロセスが既に動いています。');
      }
      await rm(lockPath, { force: true }).catch(() => {});
    }
  }
  throw new MonitorError('状態ファイルの排他ファイルを取得できません。');
}

async function readBoundedBody(response, limit) {
  if (!response.body) return { text: '', tooLarge: false };
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let tooLarge = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        tooLarge = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* cancelled or pending */ }
  }
  if (tooLarge) return { text: '', tooLarge: true };
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(merged), tooLarge: false };
}

async function fetchBounded({ url, method = 'GET', headers = {}, body, signal }) {
  const controller = new AbortController();
  let timer;
  const onAbort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method,
      headers,
      body,
      redirect: 'manual',
      signal: controller.signal,
    });
    const read = await readBoundedBody(response, MAX_RESPONSE_BYTES);
    return { ok: true, status: response.status, text: read.text, tooLarge: read.tooLarge };
  } catch {
    return { ok: false, status: 0, text: '', tooLarge: false };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

function parseHealth(response) {
  if (!response.ok || response.status !== 200 || response.tooLarge) return false;
  try {
    const body = JSON.parse(response.text);
    return body !== null && typeof body === 'object' && !Array.isArray(body)
      && Object.keys(body).length === 1 && body.status === 'ok';
  } catch {
    return false;
  }
}

function reportProblem(error, fallback) {
  const message = error instanceof MonitorError ? error.message : fallback;
  console.error(JSON.stringify({ at: new Date().toISOString(), error: message }));
}

async function observeSurf(config, env, signal) {
  const healthResponse = await fetchBounded({
    url: config.url + '/api/v1/health',
    headers: { accept: 'application/json' },
    signal,
  });
  const health = parseHealth(healthResponse);
  if (!health) return { health: false, statusChecked: false, status: null };
  if (!config.keyMode) return { health: true, statusChecked: false, status: null };
  let key;
  try {
    key = await readKeyFile(config.keyPath, env);
  } catch (error) {
    // Keep watching: an unreadable key is reported as "cannot read the status".
    reportProblem(error, 'SURF_MONITOR_KEY_FILE を読み取れません。');
    return { health: true, statusChecked: true, status: null };
  }
  const statusResponse = await fetchBounded({
    url: config.url + '/api/v1/monitoring/status',
    headers: {
      accept: 'application/json',
      authorization: 'Bearer ' + key,
      'x-surf-runner-company': config.company,
    },
    signal,
  });
  if (!statusResponse.ok || statusResponse.status !== 200 || statusResponse.tooLarge) {
    return { health: true, statusChecked: true, status: null };
  }
  try {
    const parsed = JSON.parse(statusResponse.text);
    if (!validateStatus(parsed)) {
      return { health: true, statusChecked: true, status: null };
    }
    return { health: true, statusChecked: true, status: parsed };
  } catch {
    return { health: true, statusChecked: true, status: null };
  }
}

async function sendNotification(config, env, events, signal) {
  let destination;
  try {
    destination = await readDestinationFile(config.destinationPath, env);
  } catch (error) {
    reportProblem(error, 'SURF_MONITOR_DESTINATION_FILE を読み取れません。');
    return false;
  }
  const payload = buildNotificationPayload(events, config.format);
  const result = await fetchBounded({
    url: destination,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  return result.ok && result.status >= 200 && result.status < 300 && !result.tooLarge;
}

function logCheck(now, events, sent) {
  const types = [...new Set((events ?? []).map((event) => event.kind))];
  console.log(JSON.stringify({ at: now, types, sent }));
}

// A full disk must not stop the notice itself. The state stays in memory and is
// written again at the next check.
async function saveState(config, state) {
  try {
    await writeStateFile(config.statePath, state);
    return true;
  } catch {
    reportProblem(null, '状態ファイルを書けません。');
    return false;
  }
}

async function runCheck(config, env, state, signal) {
  const now = new Date().toISOString();
  // Both files are re-read when they are used. After startup, an unreadable or
  // unsafe file never stops the monitor and its content is never used.
  const observation = await observeSurf(config, env, signal);
  if (signal.aborted) return { state, exitCode: 0, skipped: true };
  const { state: nextState, notification } = evaluateMonitor({
    state,
    now,
    health: observation.health,
    status: observation.status,
    statusChecked: observation.statusChecked,
    keyMode: config.keyMode,
  });
  let finalState = nextState;
  let sent = null;
  let sendFailed = false;
  let exitCode = observation.health ? 0 : 1;
  if (config.keyMode && observation.health
      && !(observation.statusChecked && observation.status !== null)) {
    exitCode = 1;
  }
  if (notification) {
    let saved = await saveState(config, nextState);
    if (signal.aborted) return { state: nextState, exitCode, skipped: true };
    const delivered = await sendNotification(config, env, notification.events, signal);
    // Record a completed delivery even when a stop arrives at the same time.
    if (delivered) {
      finalState = confirmNotification(nextState, new Date().toISOString());
      saved = await saveState(config, finalState);
      sent = true;
    } else {
      if (signal.aborted) return { state: nextState, exitCode, skipped: true };
      sent = false;
      sendFailed = true;
      exitCode = 1;
    }
    if (!saved) exitCode = 1;
    logCheck(now, notification.events, sent);
  } else {
    if (!await saveState(config, nextState)) exitCode = 1;
    logCheck(now, [], null);
  }
  return { state: finalState, exitCode: sendFailed || exitCode === 1 ? 1 : 0, skipped: false };
}

async function runTest(config, env, signal) {
  await readDestinationFile(config.destinationPath, env);
  const now = new Date().toISOString();
  const events = [{
    kind: 'service', state: 'recovery', startedAt: now, detail: { count: 1 },
  }];
  const text = '【SURF監視】試験通知\n監視の通知先への送信を確認しました。';
  const payload = config.format === 'slack'
    ? { text }
    : buildNotificationPayload(events, 'teams');
  if (config.format === 'teams') {
    const content = payload.attachments[0].content;
    content.body = [{ type: 'TextBlock', text, wrap: true }];
  }
  const destination = await readDestinationFile(config.destinationPath, env);
  const result = await fetchBounded({
    url: destination,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  const delivered = result.ok && result.status >= 200 && result.status < 300 && !result.tooLarge;
  console.log(JSON.stringify({ at: now, types: ['test'], sent: delivered }));
  if (!delivered) throw new MonitorError('試験通知を送信できませんでした。');
}

function wait(ms, wake) {
  return new Promise((resolve) => {
    if (wake.stopped) return resolve();
    const timer = setTimeout(() => {
      wake.current = null;
      resolve();
    }, ms);
    wake.current = () => {
      clearTimeout(timer);
      wake.current = null;
      resolve();
    };
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }
  const env = process.env;
  const config = loadConfig(env, { test: args.test });
  await validateStartupFiles(config, env);
  if (args.test) {
    const controller = new AbortController();
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => controller.abort());
    }
    await runTest(config, env, controller.signal);
    return;
  }

  const lockPath = config.statePath + '.lock';
  const releaseLock = await acquireLock(lockPath);
  const stopping = new AbortController();
  const wake = { current: null, stopped: false };
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      wake.stopped = true;
      stopping.abort();
      wake.current?.();
    });
  }
  let exitCode = 0;
  try {
    let state = await readStateFile(config.statePath, config);
    state = prepareStateForStart(state);
    if (!config.keyMode) {
      console.log('SURF_MONITOR_KEY_FILE が未設定のため、health だけを確認します（会社なしの開発環境用）。');
    }
    do {
      if (wake.stopped) break;
      const result = await runCheck(config, env, state, stopping.signal);
      state = result.state;
      if (result.skipped) break;
      if (args.once) {
        exitCode = result.exitCode;
        break;
      }
      if (!wake.stopped) await wait(config.interval, wake);
    } while (!wake.stopped);
  } finally {
    await releaseLock().catch(() => {});
  }
  if (args.once) process.exitCode = exitCode;
}

main().catch((error) => {
  const message = error instanceof MonitorError || error instanceof WeakSecretError
    ? error.message
    : '監視の処理に失敗しました。';
  console.error(message);
  process.exitCode = 1;
});
