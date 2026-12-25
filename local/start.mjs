import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadQualityReport } from './assist-quality-report.mjs';
import { assistConfig } from './assist-config.mjs';
import { start } from './runtime.mjs';
import { companyOptions } from './company.mjs';

if (!['0','1'].includes(process.env.SURF_INTAKE ?? '0')) throw new Error('Invalid SURF_INTAKE');
function parseEnvJson(name) {
  const value = process.env[name];
  if (value === undefined) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`Invalid ${name} JSON`);
  }
}
const company = process.env.SURF_COMPANY_ID === undefined ? undefined : {
  oidc: process.env.SURF_OIDC ? parseEnvJson('SURF_OIDC') : undefined,
  scim: process.env.SURF_SCIM ? parseEnvJson('SURF_SCIM') : undefined,
  oktaProvisioning: process.env.SURF_OKTA_PROVISIONING ? parseEnvJson('SURF_OKTA_PROVISIONING') : undefined,
  requestDrafts: parseEnvJson('SURF_REQUEST_DRAFTS'),
  proposals: process.env.SURF_PROPOSAL_INTAKE,
  intake: process.env.SURF_INTAKE === '1',
  channelDemo: process.env.SURF_CHANNEL_DEMO === '1',
  noticeTemplates: process.env.SURF_NOTICE_TEMPLATES ? parseEnvJson('SURF_NOTICE_TEMPLATES') : undefined,
  contacts: process.env.SURF_INTAKE_CONTACTS ? parseEnvJson('SURF_INTAKE_CONTACTS') : undefined,
  classificationTree: process.env.SURF_INTAKE_TREE ? parseEnvJson('SURF_INTAKE_TREE') : undefined,
  priorities: process.env.SURF_INTAKE_PRIORITIES ? parseEnvJson('SURF_INTAKE_PRIORITIES') : undefined,
  catalogProxies: process.env.SURF_CATALOG_PROXIES ? parseEnvJson('SURF_CATALOG_PROXIES') : undefined,
  proxies: process.env.SURF_INTAKE_PROXIES ? parseEnvJson('SURF_INTAKE_PROXIES') : undefined,
  id: process.env.SURF_COMPANY_ID, mode: process.env.SURF_COMPANY_MODE ?? 'locked',
  entraLinks: process.env.SURF_ENTRA_LINKS ? parseEnvJson('SURF_ENTRA_LINKS') : undefined,
  managerAlternates: (process.env.SURF_MANAGER_ALTERNATES ?? '').split(',').map(value => value.trim()).filter(Boolean),
  approvers: (process.env.SURF_APPROVERS ?? '').split(',').map(value => value.trim()).filter(Boolean),
  caseClients: parseEnvJson('SURF_CASE_CLIENTS'),
  reportClient: process.env.SURF_REPORT_CLIENT ? parseEnvJson('SURF_REPORT_CLIENT') : undefined,
  reportClients: process.env.SURF_REPORT_CLIENTS ? parseEnvJson('SURF_REPORT_CLIENTS') : undefined,
};
const normalizedCompany = company ? companyOptions(company) : undefined;
if (!company && (
  process.env.SURF_REQUEST_DRAFTS !== undefined || process.env.SURF_PROPOSAL_INTAKE !== undefined ||
  process.env.SURF_CASE_CLIENTS !== undefined || process.env.SURF_ENTRA_LINKS ||
  process.env.SURF_MANAGER_ALTERNATES || process.env.SURF_COMPANY_MODE || process.env.SURF_APPROVERS ||
  process.env.SURF_REPORT_CLIENT || process.env.SURF_REPORT_CLIENTS || process.env.SURF_INTAKE === '1' ||
  process.env.SURF_INTAKE_PROXIES || process.env.SURF_INTAKE_PRIORITIES || process.env.SURF_OIDC ||
  process.env.SURF_SCIM || process.env.SURF_INTAKE_CONTACTS || process.env.SURF_INTAKE_TREE ||
  process.env.SURF_OKTA_PROVISIONING
)) {
  throw new Error('SURF_COMPANY_ID is required for company settings');
}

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
const runnerEnabled = normalizedCompany?.mode !== 'locked'
  && !normalizedCompany?.oidc?.disableLocalLogin
  && !['0', 'false', 'off', 'no'].includes(
    String(process.env.SURF_OPERATIONS_RUNNER ?? '').toLowerCase(),
  );
const persist = process.env.SURF_PERSIST ?? fileURLToPath(new URL(
  company ? '../.local/companies/' + company.id + '/data' : '../.local/data', import.meta.url));
const runner = fileURLToPath(new URL('./delivery-runner.mjs', import.meta.url));

// The coding subscription is reserved for the isolated development trial.
const { enabled, openai } = company ? { enabled:false } : assistConfig();
const { mf, url } = await start({ port, persist, company, embeddings:!company && process.env.SURF_POLICY_EMBEDDINGS!=='0',
  qualityReport: company ? undefined : await loadQualityReport(), assist: { enabled, openai } })
  .catch((error) => {
    // A refused environment is an expected outcome: show the reason, not a stack.
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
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
  ], { stdio: 'inherit', env: company ? {SURF_COMPANY_ID:company.id} : process.env });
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
  await mf.dispose();
  process.exit(0);
}

console.log(`SURF ITSM  |  ${url.origin}  |  ${development ? 'ローカルデモ' : '本番'}${company ? ' / ' + company.id + ' / ' + company.mode : ''}  |  ${development ? 'development' : 'production'}`);
const runnerStopped = normalizedCompany?.mode === 'locked'
  ? '会社別の locked モードにより停止中'
  : normalizedCompany?.oidc?.disableLocalLogin
    ? 'OIDC の disableLocalLogin（ローカルログイン無効）により停止中'
    : 'SURF_OPERATIONS_RUNNER により停止中';
console.log(runnerEnabled
  ? `自動処理    |  SLA期限スキャン + 自動化の時間経過 + 模擬配送/承認済み作業  |  ${interval}ms`
  : `自動処理    |  ${runnerStopped}`);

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

launch();
