/**
 * Dedicated scheduled-work entrypoints. They authenticate with a per-company
 * key in the SURF_SCHEDULER company setting and call the existing processing
 * functions under the protected system-scheduler actor. They are never mixed
 * with a browser session, an Origin check or the screen API flow.
 */
import { describeAccess, recordRejectedAccess } from './access-audit.js';
import type { Company } from './company.js';
import { missing, forbidden, HttpError, integer, json, jsonInput, uuid } from './http.js';
import { findEntrypoint } from './entrypoints.js';
import { absenceScan } from './absences.js';
import { automationScan } from './automation.js';
import { scanDraflow } from './draflow-runner.js';
import { deliveryProcess } from './delivery.js';
import { scanTicketSlaAlerts } from './ticket-sla.js';
import { scheduleScan } from './schedules.js';
import { monthlyScan } from './surveys.js';
import type { Context } from './store.js';

const failure = async (
  db: D1DatabaseSession, correlation: string, request: Request,
) => {
  const access = describeAccess(request.method, new URL(request.url).pathname);
  const result = await recordRejectedAccess({
    db, correlation, actorId: null, action: 'scheduler.auth', operation: access.operation,
    request, reasonCode: 'SCHEDULER_AUTH_INVALID', targetId: null, targetTable: null,
    uuidOnly: true, authenticated: false,
    rateLimit: { invalidCode: 'SCHEDULER_AUTH_INVALID', limitCode: 'SCHEDULER_AUTH_LIMIT' },
  });
  const limited = result.limited;
  const response = json({
    schemaVersion: 1, correlationId: correlation,
    code: limited ? 'SCHEDULER_AUTH_LIMIT' : 'SCHEDULER_AUTH_INVALID',
    message: limited ? '認証の試行上限に達しました。' : '定時の処理の認証を確認してください。',
  }, limited ? 429 : 401);
  if (limited) response.headers.set('retry-after', '60');
  return response;
};

async function authenticate(
  db: D1DatabaseSession, company: Company, request: Request, correlation: string,
): Promise<{ ok: true; expiresAt: number } | { ok: false; response: Response }> {
  const reject = async () => ({ ok: false as const, response: await failure(db, correlation, request) });
  if (request.headers.has('cookie')) return reject();
  const authorization = request.headers.get('authorization') ?? '';
  const scheme = /^Bearer\s+([\x21-\x7E]+)$/i.exec(authorization);
  const supplied = scheme && /^surf_job_v1_[a-f0-9]{64}$/.test(scheme[1]!) ? scheme[1]! : '';
  if (!supplied) return reject();
  const hash = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(company.id + ':' + supplied),
  );
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual(a: ArrayBuffer, b: Uint8Array): boolean };
  const now = Date.now();
  let expiresAt: number | null = null;
  for (const key of company.scheduler!.keys) {
    const expected = Uint8Array.from(key.digest.match(/../g)!, (pair) => parseInt(pair, 16));
    if (subtle.timingSafeEqual(hash, expected) && key.expiresAt > now) expiresAt = key.expiresAt;
  }
  if (expiresAt === null || request.headers.get('x-surf-runner-company') !== company.id) return reject();
  return { ok: true, expiresAt };
}

export async function scheduledRoute(
  request: Request, db: D1DatabaseSession, company: Company | undefined,
  url: URL, correlation: string,
): Promise<Response> {
  if (!company?.scheduler) missing();
  const entry = findEntrypoint(request.method, url.pathname);
  if (!entry || entry.auth !== 'scheduler-key') missing();
  const auth = await authenticate(db, company, request, correlation);
  if (!auth.ok) return auth.response;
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
  switch (entry.path) {
    case '/api/v1/scheduled/sla-alerts':
      return json(await scanTicketSlaAlerts(ctx, { manual: false }));
    case '/api/v1/scheduled/automation':
      return await automationScan(ctx);
    case '/api/v1/scheduled/draflow':
      return json(company.intake ? await scanDraflow(ctx, company.id) : { processed: 0 });
    case '/api/v1/scheduled/schedules':
      return await scheduleScan(ctx);
    case '/api/v1/scheduled/absences':
      return await absenceScan(ctx);
    case '/api/v1/scheduled/monthly-report':
      return await monthlyScan(ctx);
    case '/api/v1/scheduled/deliveries':
      return await deliveryProcess(ctx);
    default:
      throw forbidden();
  }
}
