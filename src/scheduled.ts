/**
 * Dedicated scheduled-work entrypoints. They authenticate with a per-company
 * key in the SURF_SCHEDULER company setting and call the existing processing
 * functions under the protected system-scheduler actor. They are never mixed
 * with a browser session, an Origin check or the screen API flow.
 */
import { missing, forbidden, HttpError, integer, json, jsonInput, uuid } from './http.js';
import { authenticateCredential } from './credential-auth.js';
import { checkEntrypointInput } from './entrypoint-input.js';
import { findEntrypoint } from './entrypoints.js';
import { absenceScan } from './absences.js';
import { automationScan } from './automation.js';
import { scanDraflow } from './draflow-runner.js';
import { deliveryProcess } from './delivery.js';
import { scanTicketSlaAlerts } from './ticket-sla.js';
import { scheduleScan } from './schedules.js';
import { monthlyScan } from './surveys.js';
import { retentionScan } from './retention.js';
import { retireExternalJobs } from './assist-retirement.js';
import type { Company } from './company.js';
import type { Context } from './store.js';

export type ScheduledTask =
  | 'sla-alerts' | 'automation' | 'draflow' | 'schedules'
  | 'absences' | 'monthly-report' | 'deliveries' | 'retention';

export const SCHEDULED_TASK_BY_PATH: Readonly<Record<string, ScheduledTask>> = Object.freeze({
  '/api/v1/scheduled/sla-alerts': 'sla-alerts',
  '/api/v1/scheduled/automation': 'automation',
  '/api/v1/scheduled/draflow': 'draflow',
  '/api/v1/scheduled/schedules': 'schedules',
  '/api/v1/scheduled/absences': 'absences',
  '/api/v1/scheduled/monthly-report': 'monthly-report',
  '/api/v1/scheduled/deliveries': 'deliveries',
  '/api/v1/scheduled/retention': 'retention',
});

async function recordScheduledRun(
  db: D1DatabaseSession, task: ScheduledTask, succeededAt: string, keyExpiresAt: number,
) {
  try {
    await db.prepare(`INSERT INTO surf_scheduled_runs(task,succeeded_at,key_expires_at)
      VALUES(?,?,?)
      ON CONFLICT(task) DO UPDATE SET
        key_expires_at = CASE WHEN excluded.succeeded_at >= surf_scheduled_runs.succeeded_at
          THEN excluded.key_expires_at ELSE surf_scheduled_runs.key_expires_at END,
        succeeded_at = max(surf_scheduled_runs.succeeded_at, excluded.succeeded_at)`)
      .bind(task, succeededAt, keyExpiresAt).run();
  } catch {
    // The completed processing response must not depend on this marker.
    console.error(JSON.stringify({ code: 'SCHEDULED_RUN_UPDATE_FAILED' }));
  }
}

export async function scheduledRoute(
  request: Request, db: D1DatabaseSession, company: Company | undefined,
  url: URL, correlation: string, bucket?: R2Bucket,
): Promise<Response> {
  if (!company?.scheduler) missing();
  const entry = findEntrypoint(request.method, url.pathname);
  if (!entry || entry.auth !== 'scheduler-key') missing();
  const auth = await authenticateCredential(db, company, request, correlation, {
    keys: company.scheduler.keys,
    tokenPattern: /^surf_job_v1_[a-f0-9]{64}$/,
    action: 'scheduler.auth',
    invalidCode: 'SCHEDULER_AUTH_INVALID',
    limitCode: 'SCHEDULER_AUTH_LIMIT',
    invalidMessage: '定時の処理の認証を確認してください。',
    limitMessage: '認証の試行上限に達しました。',
  });
  if (!auth.ok) return auth.response;
  await checkEntrypointInput(entry, request, url);
  const succeededAt = new Date().toISOString();
  const operation = request.headers.get('idempotency-key');
  if (!operation || !uuid.test(operation)) {
    throw new HttpError(400, 'OPERATION_ID_REQUIRED', '有効な操作IDが必要です。');
  }
  const delivery = entry.path === '/api/v1/scheduled/deliveries';
  const body = delivery ? await jsonInput(request, ['limit']) : await jsonInput(request, []);
  const limit = delivery
    ? (body.limit === undefined ? 50 : integer(body.limit, 1, 100))
    : null;
  const actorRow = await db.prepare(`SELECT authz_version FROM users
    WHERE id = 'system-scheduler'`).first<{ authz_version: number }>();
  if (!actorRow) {
    throw new HttpError(503, 'SCHEDULER_NOT_READY', '定時の処理の開始準備ができていません。');
  }
  const headers = new Headers(request.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  const forward = new Request(url.href, {
    method: request.method,
    headers,
    body: JSON.stringify(delivery ? { limit, automatic: true } : { automatic: true }),
  });
  const ctx: Context = {
    db,
    actor: {
      id: 'system-scheduler',
      role: 'admin',
      name: '定時の処理',
      department: null,
      authz_version: Number(actorRow.authz_version),
    },
    request: forward,
    correlation,
    session: `scheduler:${correlation}`,
    company,
    scheduler: { expiresAt: auth.expiresAt },
  };
  const task = SCHEDULED_TASK_BY_PATH[entry.path];
  let response: Response;
  switch (entry.path) {
    case '/api/v1/scheduled/sla-alerts':
      response = json(await scanTicketSlaAlerts(ctx, { manual: false }));
      break;
    case '/api/v1/scheduled/automation':
      response = await automationScan(ctx);
      await retireExternalJobs(ctx);
      break;
    case '/api/v1/scheduled/draflow':
      response = json(company.intake ? await scanDraflow(ctx, company.id) : { processed: 0 });
      break;
    case '/api/v1/scheduled/schedules':
      response = await scheduleScan(ctx);
      break;
    case '/api/v1/scheduled/absences':
      response = await absenceScan(ctx);
      break;
    case '/api/v1/scheduled/monthly-report':
      response = await monthlyScan(ctx);
      break;
    case '/api/v1/scheduled/deliveries':
      response = await deliveryProcess(ctx);
      break;
    case '/api/v1/scheduled/retention':
      response = await retentionScan(ctx, { bucket });
      break;
    default:
      throw forbidden();
  }
  if (task && response.ok) {
    await recordScheduledRun(db, task, succeededAt, auth.expiresAt);
  }
  return response;
}
