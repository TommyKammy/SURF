import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadQualityReport } from './assist-quality-report.mjs';
import { assistConfig } from './assist-config.mjs';
import { start } from './runtime.mjs';
import { companyFromEnv } from './company-env.mjs';
import { BackupError, ensureHomePath } from './backup-common.mjs';
import {
  DEFAULT_LEDGER_INTERVAL_MS, MAX_LEDGER_INTERVAL_MS, MIN_LEDGER_INTERVAL_MS,
  startAccessLedgerExports, validateAccessLedgerDirectory,
} from './access-ledger-export.mjs';
import { WeakSecretError, weakSecret } from '../src/secrets.ts';

if (!['0','1'].includes(process.env.SURF_INTAKE ?? '0')) throw new Error('Invalid SURF_INTAKE');
const { company, normalizedCompany } = companyFromEnv(process.env);

const port = Number(process.env.SURF_PORT ?? 8794);
// 0 asks the OS for a free loopback port. Tests use it to avoid racing another
// local Worker for a port they released a moment earlier; the printed URL is
// the actual bound address.
if (!Number.isInteger(port) || port < 0 || port > 65535 || (port > 0 && port < 1024)) {
  throw new Error('SURF_PORT は 0（自動割当）または 1024〜65535 で指定してください。');
}

const interval = Number(process.env.SURF_OPERATIONS_INTERVAL_MS ?? process.env.SURF_DELIVERY_INTERVAL_MS ?? 60000);
if (!Number.isFinite(interval) || interval < 1000) {
  throw new Error('SURF_OPERATIONS_INTERVAL_MS は 1000 以上で指定してください。');
}
const runnerStopRequested = ['0', 'false', 'off', 'no'].includes(
  String(process.env.SURF_OPERATIONS_RUNNER ?? '').toLowerCase(),
);
const schedulerConfigured = Boolean(normalizedCompany?.scheduler);
const runnerEnabled = !runnerStopRequested
  && (normalizedCompany?.mode !== 'locked' || schedulerConfigured)
  && (!normalizedCompany?.oidc?.disableLocalLogin || schedulerConfigured);
if (process.env.SURF_PERSIST !== undefined && !process.env.SURF_PERSIST.trim()) {
  console.error('SURF_PERSIST が空です。データの保存先を指定するか、設定を外してください。');
  process.exit(1);
}
// One absolute path for the server, the ledger place checks and the default ledger folder.
const persist = resolve(process.env.SURF_PERSIST ?? fileURLToPath(new URL(
  company ? '../.local/companies/' + company.id + '/data' : '../.local/data', import.meta.url)));
const ledgerDir = resolve(ensureHomePath(
  process.env.SURF_LEDGER_DIR
    ? process.env.SURF_LEDGER_DIR
    : process.env.SURF_PERSIST !== undefined
      ? `${persist}-ledgers`
      : fileURLToPath(new URL(
        company ? '../.local/companies/' + company.id + '/ledgers/auto' : '../.local/ledgers/auto',
        import.meta.url,
      )),
));
const ledgerIntervalMs = process.env.SURF_LEDGER_INTERVAL_MS === undefined
  ? DEFAULT_LEDGER_INTERVAL_MS : Number(process.env.SURF_LEDGER_INTERVAL_MS);
if (!Number.isInteger(ledgerIntervalMs)
    || ledgerIntervalMs < MIN_LEDGER_INTERVAL_MS || ledgerIntervalMs > MAX_LEDGER_INTERVAL_MS) {
  console.error('SURF_LEDGER_INTERVAL_MS は 1000〜600000 の整数で指定してください。');
  process.exit(1);
}
const runner = fileURLToPath(new URL('./delivery-runner.mjs', import.meta.url));

let schedulerKey = null;
if (schedulerConfigured && !runnerEnabled && process.env.SURF_ENVIRONMENT !== 'development'
    && process.env.SURF_SCHEDULER_KEY_FILE) {
  let value;
  try {
    value = (await readFile(process.env.SURF_SCHEDULER_KEY_FILE, 'utf8')).trim();
  } catch {
    value = undefined;
  }
  if (value !== undefined && weakSecret(value)) {
    console.error(new WeakSecretError(['SURF_SCHEDULER_KEY_FILE']).message);
    process.exit(1);
  }
}
if (schedulerConfigured && runnerEnabled) {
  try {
    const keyFile = process.env.SURF_SCHEDULER_KEY_FILE;
    if (!keyFile) {
      throw new Error('SURF_SCHEDULER を使うには SURF_SCHEDULER_KEY_FILE で鍵ファイルを指定してください。');
    }
    const info = await stat(keyFile).catch(() => null);
    if (!info) throw new Error('SURF_SCHEDULER_KEY_FILE の鍵ファイルを読み取れません。');
    if (!info.isFile()) throw new Error('SURF_SCHEDULER_KEY_FILE は通常ファイルにしてください。');
    if ((info.mode & 0o077) !== 0) {
      throw new Error('SURF_SCHEDULER_KEY_FILE はグループとその他に権限がないファイル（0600 など）にしてください。');
    }
    const value = (await readFile(keyFile, 'utf8').catch(() => {
      throw new Error('SURF_SCHEDULER_KEY_FILE の鍵ファイルを読み取れません。');
    })).trim();
    if (process.env.SURF_ENVIRONMENT !== 'development' && weakSecret(value)) {
      throw new WeakSecretError(['SURF_SCHEDULER_KEY_FILE']);
    }
    const digest = createHash('sha256').update(normalizedCompany.id + ':' + value).digest('hex');
    const matched = normalizedCompany.scheduler.keys.find((key) => key.digest === digest);
    if (!matched) {
      throw new Error('SURF_SCHEDULER_KEY_FILE の鍵が SURF_SCHEDULER のどの鍵とも一致しません。');
    }
    if (matched.expiresAt <= Date.now()) {
      throw new Error('SURF_SCHEDULER_KEY_FILE の鍵は期限切れです。');
    }
    schedulerKey = { file: keyFile, expiresAt: matched.expiresAt };
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

// The coding subscription is reserved for the isolated development trial.
let assistSettings = { enabled:false, openai:'' };
if (!company) {
  try {
    assistSettings = assistConfig();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
const { enabled, openai } = assistSettings;
const ledgerCompany = company ? normalizedCompany?.id ?? company.id : null;
try {
  await validateAccessLedgerDirectory({ source: persist, dir: ledgerDir, company: ledgerCompany });
} catch (error) {
  // A wrong place refuses to start. A place that cannot be read right now does not:
  // the exporter keeps retrying and the monitoring status shows the delay.
  if (error instanceof BackupError) {
    console.error(error.message);
    process.exit(1);
  }
}
const { mf, url, db } = await start({ port, persist, company, embeddings:!company && process.env.SURF_POLICY_EMBEDDINGS!=='0',
  qualityReport: company ? undefined : await loadQualityReport(), assist: { enabled, openai } })
  .catch((error) => {
    // A refused environment is an expected outcome: show the reason, not a stack.
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
const ledgerExports = startAccessLedgerExports({
  db, dir: ledgerDir, source: persist, company: ledgerCompany,
  intervalMs: ledgerIntervalMs, log: (line) => console.error(line),
});
const development = process.env.SURF_ENVIRONMENT === 'development';
let child = null;
let restartTimer = null;
let stopping = false;

function scheduleRestart() {
  if (stopping) return;
  restartTimer = setTimeout(launch, 2000);
  restartTimer.unref?.();
}

function launch() {
  restartTimer = null;
  if (!runnerEnabled || stopping) return;
  const processHandle = spawn(process.execPath, [
    runner, '--url', url.origin, '--interval', String(interval),
  ], {
    stdio: 'inherit',
    env: schedulerKey
      ? { SURF_ENVIRONMENT: process.env.SURF_ENVIRONMENT ?? 'production',
        SURF_COMPANY_ID: company.id, SURF_SCHEDULER_KEY_FILE: schedulerKey.file }
      : company ? { SURF_COMPANY_ID: company.id } : process.env,
  });
  child = processHandle;
  let finished = false;
  const finish = (reason) => {
    if (finished) return;
    finished = true;
    if (child === processHandle) child = null;
    if (!stopping) {
      console.error(`[operations-runner] ${reason}。2秒後に再起動します。`);
      scheduleRestart();
    }
  };
  processHandle.once('error', (error) => finish(`起動できません: ${error.message}`));
  processHandle.once('exit', (code, signal) => finish(
    `終了しました (code=${code ?? '-'}, signal=${signal ?? '-'})`,
  ));
}

async function shutdown() {
  if (stopping) return;
  stopping = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  const ledgerStopped = Promise.race([
    ledgerExports.stop().then(() => true),
    new Promise((resolve) => setTimeout(resolve, 5000, false)),
  ]);
  const processHandle = child;
  if (processHandle && processHandle.exitCode === null && processHandle.signalCode === null) {
    processHandle.kill('SIGTERM');
    await Promise.race([
      new Promise((resolve) => processHandle.once('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
    if (processHandle.exitCode === null && processHandle.signalCode === null) {
      processHandle.kill('SIGKILL');
    }
  }
  const exported = await ledgerStopped;
  // The earlier ledgers stay valid; say that the running one was given up.
  if (!exported) console.error(JSON.stringify({ ok: false, code: 'LEDGER_STOP_TIMEOUT' }));
  await mf.dispose();
  process.exit(exported ? 0 : 1);
}

async function deviceOf(path) {
  let current = resolve(path);
  for (;;) {
    try {
      return (await stat(current)).dev;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error?.code)) return null;
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  // Miniflare's exit-hook installs its own SIGTERM listener that exits with
  // 128+15 before an async shutdown can finish. This entry point owns the
  // process lifecycle, so replace those listeners and close the Worker and the
  // operations runner explicitly.
  process.removeAllListeners(signal);
  process.once(signal, () => {
    shutdown().catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    });
  });
}

// Announce the server after the first export, so monitoring does not start on a stale time.
// A slow disk must not hold the start back for long.
await Promise.race([
  ledgerExports.firstAttempt, new Promise((done) => { setTimeout(done, 5000).unref(); }),
]);
if (stopping) await new Promise(() => {}); // shutdown() ends the process.

console.log(`SURF ITSM  |  ${url.origin}  |  ${development ? 'ローカルデモ' : '本番'}${company ? ' / ' + company.id + ' / ' + company.mode : ''}  |  ${development ? 'development' : 'production'}`);
if (!development) {
  const [sourceDevice, ledgerDevice] = await Promise.all([deviceOf(persist), deviceOf(ledgerDir)]);
  if (sourceDevice !== null && sourceDevice === ledgerDevice) {
    console.log('警告: 権限の控えの書き出し先が元のデータと同じディスクです。別のディスクに置くことを勧めます。');
  }
}
console.log(`権限の控え  |  ${ledgerDir}  |  ${ledgerIntervalMs}ms`);
const runnerStopped = normalizedCompany?.mode === 'locked' && !schedulerConfigured
  ? '会社別の locked モードにより停止中（SURF_SCHEDULER が未設定）'
  : normalizedCompany?.oidc?.disableLocalLogin && !schedulerConfigured
    ? 'OIDC の disableLocalLogin（ローカルログイン無効）により停止中'
    : 'SURF_OPERATIONS_RUNNER により停止中';
console.log(runnerEnabled
  ? `自動処理    |  SLA期限スキャン + 自動化の時間経過 + 模擬配送/承認済み作業${schedulerKey ? `（定時の鍵: 期限 ${new Date(schedulerKey.expiresAt).toISOString()}）` : ''}  |  ${interval}ms`
  : `自動処理    |  ${runnerStopped}`);

launch();
