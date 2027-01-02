#!/usr/bin/env node
// Local scheduler stand-in for the Stage 3 outbox. It logs in with a synthetic
// local persona and calls the same-origin processing endpoints, which perform
// SLA deadline scanning, idle automation rules, scheduled tickets, absence handovers, the monthly report,
// fan-out, local mail/chat simulation and approved work jobs. Both processing requests carry automatic:true so the server can keep a
// pure empty tick un-audited while still auditing an operator's manual press.
// It never sends an external message and never executes a host command.
//
// Usage:
//   node local/delivery-runner.mjs --once
//   node local/delivery-runner.mjs --interval 60000
//   node local/delivery-runner.mjs --url http://127.0.0.1:8794 --persona admin
//   node local/delivery-runner.mjs --no-sla
//
// The HTTP routes are mounted through src/service-operations-routes.ts (and the
// existing src/module-routes.ts for /sla/alerts/scan).

import { readFile, stat } from 'node:fs/promises';
import { WeakSecretError, weakSecret } from '../src/secrets.ts';

const options = parseArgs(process.argv.slice(2));
const base = options.url.replace(/\/$/, '');
const interval = Number(options.interval ?? 60000);
const limit = Number(options.limit ?? 50);
const slaEnabled = options.sla !== 'false';
const keyMode = process.env.SURF_SCHEDULER_KEY_FILE !== undefined;
let cookie = '';
const companyHeader = { 'x-surf-runner-company':process.env.SURF_COMPANY_ID ?? '-' };
let stopped = false;
let wake = null;

function parseArgs(args) {
  const result = { url: 'http://127.0.0.1:8794', persona: 'admin', interval: '60000', limit: '50' };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--once') result.once = true;
    else if (arg === '--no-sla') result.sla = 'false';
    else if (arg === '--sla') result.sla = 'true';
    else if (arg === '--help' || arg === '-h') result.help = true;
    else if (arg.startsWith('--')) {
      const [key, inline] = arg.slice(2).split('=');
      const value = inline ?? args[++index];
      if (value === undefined) throw new Error(`${key} の値がありません。`);
      result[key] = value;
    } else throw new Error(`不明な引数です: ${arg}`);
  }
  return result;
}

function usage() {
  console.log(`SURF delivery runner (localhost only)
  node local/delivery-runner.mjs [--url URL] [--persona ID] [--interval MS] [--limit N] [--once] [--no-sla]

  --url       起動中の SURF URL (既定 http://127.0.0.1:8794)
  --persona   ローカル管理者 ID (既定 admin)
  --interval  連続実行の間隔ミリ秒 (既定 60000)
  --limit     1回に配送する上限 (既定 50)
  --once      1回だけ実行して終了（処理失敗時は終了コード1）
  --no-sla    期限スキャン、自動化の時間経過評価、定期起票、不在の振り替え、月次レポートの確定をせず配送と承認済み作業だけを処理`);
}

async function login() {
  const response = await fetch(base + '/api/v1/local/login', {
    method: 'POST',
    headers: { ...companyHeader, origin: base, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: options.persona }),
  });
  if (!response.ok) {
    throw new Error(`ログインできません (${response.status})。SURF が ${base} で起動しているか確認してください。`);
  }
  cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
  if (!cookie) throw new Error('ローカルセッション Cookie を取得できませんでした。');
}

// Only a processing failure can be isolated. Login, company verification
// (including COMPANY_NOT_READY / 503) and transport failures abort the cycle.
class ProcessingError extends Error {}
class AuthError extends Error {}

async function readSchedulerKey() {
  const file = process.env.SURF_SCHEDULER_KEY_FILE ?? '';
  if (!file) throw new Error('SURF_SCHEDULER_KEY_FILE を指定してください。');
  const info = await stat(file).catch(() => null);
  if (!info) throw new Error('SURF_SCHEDULER_KEY_FILE の鍵ファイルを読み取れません。');
  if (!info.isFile()) throw new Error('SURF_SCHEDULER_KEY_FILE は通常ファイルにしてください。');
  if ((info.mode & 0o077) !== 0) {
    throw new Error('SURF_SCHEDULER_KEY_FILE はグループとその他に権限がないファイル（0600 など）にしてください。');
  }
  const key = (await readFile(file, 'utf8').catch(() => {
    throw new Error('SURF_SCHEDULER_KEY_FILE の鍵ファイルを読み取れません。');
  })).trim();
  if (process.env.SURF_ENVIRONMENT !== 'development' && weakSecret(key)) {
    throw new WeakSecretError(['SURF_SCHEDULER_KEY_FILE']);
  }
  return key;
}

async function postKey(path, key, payload) {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: {
      ...companyHeader,
      authorization: 'Bearer ' + key,
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = `${path}: ${response.status} ${body.code ?? ''} ${body.message ?? ''}`.trim();
    if (response.status === 401) throw new AuthError(message);
    if (response.status === 500) throw new ProcessingError(message, { cause: body.correlationId });
    throw new Error(message);
  }
  return body;
}

async function post(path, payload) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: {
        ...companyHeader,
        origin: base,
        'content-type': 'application/json',
        'idempotency-key': crypto.randomUUID(),
        cookie,
      },
      body: JSON.stringify(payload),
    });
    const body = await response.json().catch(() => ({}));
    if (response.status === 401 && attempt === 0) {
      await login();
      continue;
    }
    if (!response.ok) {
      const message = `${path}: ${response.status} ${body.code ?? ''} ${body.message ?? ''}`.trim();
      if (response.status === 500) throw new ProcessingError(message, { cause: body.correlationId });
      throw new Error(message);
    }
    return body;
  }
  throw new Error(`${path}: ローカルセッションを更新できませんでした。`);
}

async function keyCycle() {
  let failed = false;
  let authAborted = false;
  const key = await readSchedulerKey();
  async function run(path, summarize, payload = {}) {
    if (authAborted) return;
    try {
      const result = await postKey('/api/v1/' + path, key, payload);
      const summary = summarize(result);
      if (summary) console.log(JSON.stringify({ at: new Date().toISOString(), ...summary }));
    } catch (error) {
      if (error instanceof AuthError) {
        authAborted = true;
        failed = true;
        console.error(JSON.stringify({ at: new Date().toISOString(), error: error.message }));
        return;
      }
      if (!(error instanceof ProcessingError)) throw error;
      failed = true;
      console.error(JSON.stringify({ at: new Date().toISOString(), error: error.message, correlationId: error.cause }));
    }
  }

  if (slaEnabled) {
    await run('scheduled/sla-alerts', result => ({
      sla: {
        evaluatedAt: result.evaluatedAt ?? null,
        alerts: Array.isArray(result.alerts) ? result.alerts.length : 0,
        skipped: Array.isArray(result.skipped) ? result.skipped.length : 0,
      },
    }));
    await run('scheduled/automation', result => result.operationId && ({
      automation: { candidates: result.candidates ?? 0, applied: result.applied ?? 0 },
    }));
    await run('scheduled/draflow', scan => scan.processed && { draflow: scan });
    await run('scheduled/schedules', result => {
      if (!result.operationId) return;
      const runs = Array.isArray(result.runs) ? result.runs : [];
      return { schedules: {
        created: runs.filter(run => run.outcome === 'created').length,
        skipped: runs.filter(run => run.outcome !== 'created').length,
      } };
    });
    await run('scheduled/absences', result => {
      if (!result.operationId) return;
      const items = Array.isArray(result.absences) ? result.absences : [];
      return { absences: {
        moved: items.reduce((sum, item) => sum + (item.started ? item.moved : 0), 0),
        returned: items.reduce((sum, item) => sum + (item.ended ? item.returned : 0), 0),
      } };
    });
    await run('scheduled/monthly-report', monthly => monthly.operationId && monthly.fixed && ({
      monthlyReport: { month: monthly.month, mailed: monthly.mailed, skipped: monthly.skipped },
    }));
    await run('scheduled/retention', result => retentionSummary(result));
  }
  await run('scheduled/deliveries', body => body, { limit });
  if (failed && options.once) process.exitCode = 1;
}

async function cycle() {
  if (keyMode) return keyCycle();
  let failed = false;
  async function run(path, summarize, payload = { automatic: true }) {
    try {
      const result = await post('/api/v1/' + path, payload);
      const summary = summarize(result);
      if (summary) console.log(JSON.stringify({ at: new Date().toISOString(), ...summary }));
    } catch (error) {
      if (!(error instanceof ProcessingError)) throw error;
      failed = true;
      console.error(JSON.stringify({ at: new Date().toISOString(), error: error.message, correlationId: error.cause }));
    }
  }

  if (slaEnabled) {
    await run('sla/alerts/scan', result => ({
      sla: {
        evaluatedAt: result.evaluatedAt ?? null,
        alerts: Array.isArray(result.alerts) ? result.alerts.length : 0,
        skipped: Array.isArray(result.skipped) ? result.skipped.length : 0,
      },
    }));
    await run('automation/scan', result => result.operationId && ({
      automation: { candidates: result.candidates ?? 0, applied: result.applied ?? 0 },
    }));
    if (process.env.SURF_COMPANY_ID) {
      await run('automation/draflow/scan', scan => scan.processed && { draflow: scan }, {});
    }
    await run('schedules/scan', result => {
      if (!result.operationId) return;
      const runs = Array.isArray(result.runs) ? result.runs : [];
      return { schedules: {
        created: runs.filter(run => run.outcome === 'created').length,
        skipped: runs.filter(run => run.outcome !== 'created').length,
      } };
    });
    await run('absences/scan', result => {
      if (!result.operationId) return;
      const items = Array.isArray(result.absences) ? result.absences : [];
      return { absences: {
        moved: items.reduce((sum, item) => sum + (item.started ? item.moved : 0), 0),
        returned: items.reduce((sum, item) => sum + (item.ended ? item.returned : 0), 0),
      } };
    });
    await run('reports/monthly/scan', monthly => monthly.operationId && monthly.fixed && ({
      monthlyReport: { month: monthly.month, mailed: monthly.mailed, skipped: monthly.skipped },
    }));
    await run('retention/scan', result => retentionSummary(result));
  }
  await run('deliveries/process', body => body, { limit, automatic: true });
  if (failed && options.once) process.exitCode = 1;
}

function retentionSummary(result) {
  if (!result?.operationId) return null;
  let counted = 0;
  let deleted = 0;
  for (const entry of Object.values(result.counts ?? {})) {
    if (!entry || typeof entry !== 'object') continue;
    counted += Number(entry.counted ?? 0);
    deleted += Number(entry.deleted ?? 0);
  }
  const summary = { counted, deleted, clockSkipped: Boolean(result.clockSkipped) };
  if (result.deletion && typeof result.deletion === 'object') {
    const deletion = result.deletion;
    summary.deletion = {
      state: deletion.state ?? 'off',
      deleted: deletion.deleted ?? {},
      held: Number(deletion.held ?? 0),
      failed: Number(deletion.failed ?? 0),
      files: {
        deleted: Number(deletion.files?.deleted ?? 0),
        pending: Number(deletion.files?.pending ?? 0),
      },
    };
  }
  return { retention: summary };
}

function wait(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      wake = null;
      resolve();
    }, ms);
    wake = () => {
      clearTimeout(timer);
      wake = null;
      resolve();
    };
  });
}

async function main() {
  if (options.help) {
    usage();
    return;
  }
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) {
    throw new Error('localhost / 127.0.0.1 の URL だけを使用できます。');
  }
  if (!Number.isFinite(interval) || interval < 1000) throw new Error('interval は 1000 以上で指定してください。');
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('limit は 1〜100 で指定してください。');
  if (!keyMode) await login();
  do {
    await cycle();
    if (options.once) break;
    await wait(interval);
  } while (!stopped);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopped = true;
    console.log(JSON.stringify({ at: new Date().toISOString(), stopped: true }));
    wake?.();
  });
}

main().catch((error) => {
  if (stopped) return;
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
