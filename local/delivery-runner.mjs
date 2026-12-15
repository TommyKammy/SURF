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

const options = parseArgs(process.argv.slice(2));
const base = options.url.replace(/\/$/, '');
const interval = Number(options.interval ?? 60000);
const limit = Number(options.limit ?? 50);
const slaEnabled = options.sla !== 'false';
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
  --once      1回だけ実行して終了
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
      throw new Error(`${path}: ${response.status} ${body.code ?? ''} ${body.message ?? ''}`.trim());
    }
    return body;
  }
  throw new Error(`${path}: ローカルセッションを更新できませんでした。`);
}

async function cycle() {
  if (slaEnabled) {
    const result = await post('/api/v1/sla/alerts/scan', { automatic: true });
    console.log(JSON.stringify({
      at: new Date().toISOString(),
      sla: {
        evaluatedAt: result.evaluatedAt ?? null,
        alerts: Array.isArray(result.alerts) ? result.alerts.length : 0,
        skipped: Array.isArray(result.skipped) ? result.skipped.length : 0,
      },
    }));
  }
  if (slaEnabled) {
    const result = await post('/api/v1/automation/scan', { automatic: true });
    if (process.env.SURF_COMPANY_ID) {
      const scan = await post('/api/v1/automation/draflow/scan', {});
      if (scan.processed) console.log(JSON.stringify({ at:new Date().toISOString(), draflow:scan }));
    }
    if (result.operationId) {
      console.log(JSON.stringify({
        at: new Date().toISOString(),
        automation: { candidates: result.candidates ?? 0, applied: result.applied ?? 0 },
      }));
    }
  }
  if (slaEnabled) {
    const result = await post('/api/v1/schedules/scan', { automatic: true });
    if (result.operationId) {
      const runs = Array.isArray(result.runs) ? result.runs : [];
      console.log(JSON.stringify({
        at: new Date().toISOString(),
        schedules: { created: runs.filter((run) => run.outcome === 'created').length, skipped: runs.filter((run) => run.outcome !== 'created').length },
      }));
    }
    const absences = await post('/api/v1/absences/scan', { automatic: true });
    if (absences.operationId) {
      const items = Array.isArray(absences.absences) ? absences.absences : [];
      console.log(JSON.stringify({
        at: new Date().toISOString(),
        absences: { moved: items.reduce((sum, item) => sum + (item.started ? item.moved : 0), 0),
          returned: items.reduce((sum, item) => sum + (item.ended ? item.returned : 0), 0) },
      }));
    }
    const monthly = await post('/api/v1/reports/monthly/scan', { automatic: true });
    if (monthly.operationId && monthly.fixed) {
      console.log(JSON.stringify({
        at: new Date().toISOString(),
        monthlyReport: { month: monthly.month, mailed: monthly.mailed, skipped: monthly.skipped },
      }));
    }
  }
  const body = await post('/api/v1/deliveries/process', { limit, automatic: true });
  console.log(JSON.stringify({ at: new Date().toISOString(), ...body }));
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
  await login();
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
