/**
 * Lightweight health and monitoring status entrypoints.
 *
 * Health deliberately avoids the normal request pipeline so a stopped SURF
 * database or malformed company binding still yields a fixed 503 JSON answer
 * without writing access_events or operations. Monitoring status is a
 * read-only machine view; successful calls write nothing.
 */
import type { Company } from './company.js';
import { authenticateCredential } from './credential-auth.js';
import { checkEntrypointInput } from './entrypoint-input.js';
import { findEntrypoint } from './entrypoints.js';
import { HttpError, json, missing } from './http.js';
import type { Env } from './identity.js';

export const SCHEDULED_TASKS = Object.freeze([
  'sla-alerts', 'automation', 'draflow', 'schedules',
  'absences', 'monthly-report', 'deliveries', 'retention',
] as const);

const HEALTH_TIMEOUT_MS = 5_000;
const ERRORS_WINDOW_SECONDS = 300;
const FAILED_LAST_HOUR_MS = 60 * 60 * 1000;
const INTEGRATION_RUNNING_STALE_MS = 30 * 60 * 1000;

function healthResponse(ok: boolean) {
  return new Response(JSON.stringify({ status: ok ? 'ok' : 'error' }), {
    status: ok ? 200 : 503,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

export async function healthRoute(env: Env): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<boolean> | undefined;
  let ok = false;
  try {
    const companyText = env.SURF_COMPANY;
    const company: unknown = companyText ? JSON.parse(companyText) : undefined;
    let expected: { id: string; run: string } | null = null;
    if (company !== undefined) {
      if (!company || typeof company !== 'object' || Array.isArray(company)) {
        return healthResponse(false);
      }
      const record = company as Record<string, unknown>;
      if (typeof record.id !== 'string' || typeof record.run !== 'string') {
        return healthResponse(false);
      }
      expected = { id: record.id, run: record.run };
    }
    const db = env.DB.withSession('first-primary');
    pending = (async () => {
      if (expected) {
        const row = await db.prepare(
          'SELECT company, run FROM surf_company WHERE singleton=1',
        ).first<{ company: string; run: string | null }>();
        return Boolean(row && row.company === expected.id && row.run === expected.run);
      }
      const row = await db.prepare('SELECT 1 AS ok').first<{ ok: number }>();
      return Boolean(row && Number(row.ok) === 1);
    })();
    // A late rejection after the deadline must not become unhandled.
    pending.catch(() => {});
    const deadline = new Promise<boolean>((_, reject) => {
      timer = setTimeout(() => reject(new Error('health timeout')), HEALTH_TIMEOUT_MS);
    });
    ok = await Promise.race([pending, deadline]);
  } catch {
    ok = false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  return healthResponse(ok);
}

function isoOrNull(value: unknown) {
  if (value === null || value === undefined || value === '') return null;
  const ms = typeof value === 'number' ? value : Date.parse(String(value));
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function numberOrZero(value: unknown) {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export async function monitoringRoute(
  request: Request, db: D1DatabaseSession, company: Company | undefined,
  url: URL, correlation: string,
): Promise<Response> {
  if (!company?.monitor || !company.scheduler) missing();
  const auth = await authenticateCredential(db, company, request, correlation, {
    keys: company.monitor.keys,
    tokenPattern: /^surf_mon_v1_[a-f0-9]{64}$/,
    action: 'monitor.auth',
    invalidCode: 'MONITOR_AUTH_INVALID',
    limitCode: 'MONITOR_AUTH_LIMIT',
    invalidMessage: '監視の認証を確認してください。',
    limitMessage: '認証の試行上限に達しました。',
  });
  if (!auth.ok) return auth.response;
  const entry = findEntrypoint(request.method, url.pathname);
  if (entry) await checkEntrypointInput(entry, request, url);
  if (url.search) {
    throw new HttpError(400, 'INVALID_INPUT', '照会パラメーターは指定できません。');
  }
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const errorsCutoff = new Date(nowMs - ERRORS_WINDOW_SECONDS * 1000).toISOString();
  const hourCutoff = new Date(nowMs - FAILED_LAST_HOUR_MS).toISOString();
  const integrationStaleCutoff = new Date(nowMs - INTEGRATION_RUNNING_STALE_MS).toISOString();

  const runRows = await db.prepare(
    'SELECT task, succeeded_at, key_expires_at FROM surf_scheduled_runs',
  ).all<{ task: string; succeeded_at: string; key_expires_at: number }>();
  const runs = new Map<string, { succeeded_at: string; key_expires_at: number }>();
  for (const row of runRows.results ?? []) {
    if (typeof row.task === 'string') {
      runs.set(row.task, { succeeded_at: row.succeeded_at, key_expires_at: row.key_expires_at });
    }
  }
  const tasks: Record<string, { lastSucceededAt: string | null }> = {};
  let lastKeyExpiresAt: number | null = null;
  let latestSucceeded = '';
  for (const task of SCHEDULED_TASKS) {
    const row = runs.get(task);
    tasks[task] = { lastSucceededAt: row ? isoOrNull(row.succeeded_at) : null };
    if (row) {
      const succeeded = String(row.succeeded_at ?? '');
      const expiry = Number(row.key_expires_at);
      if (lastKeyExpiresAt === null || succeeded > latestSucceeded
          || (succeeded === latestSucceeded && expiry > lastKeyExpiresAt)) {
        latestSucceeded = succeeded;
        lastKeyExpiresAt = Number.isFinite(expiry) ? expiry : null;
      }
    }
  }
  if (lastKeyExpiresAt === null) {
    lastKeyExpiresAt = Math.max(...company.scheduler.keys.map((key) => key.expiresAt));
  }

  const errorsRow = await db.prepare(`SELECT count(*) AS n FROM access_events
    WHERE reason_code IN ('INTERNAL_ERROR','SCIM_INTERNAL_ERROR') AND occurred_at >= ?`)
    .bind(errorsCutoff).first<{ n: number }>();

  const dueRow = await db.prepare(`SELECT count(*) AS n, min(next_attempt_at) AS oldest FROM (
      SELECT next_attempt_at FROM delivery_messages
      WHERE status IN ('pending','retry') AND next_attempt_at <= ?
      UNION ALL
      SELECT next_attempt_at FROM delivery_messages
      WHERE status = 'processing' AND (lease_until IS NULL OR lease_until <= ?)
    )`).bind(nowIso, nowIso).first<{ n: number; oldest: string | null }>();
  const failedRow = await db.prepare(`SELECT count(*) AS n FROM delivery_messages m
    WHERE m.status = 'failed' AND m.updated_at >= ?
      AND NOT EXISTS (
        SELECT 1 FROM delivery_attempts a
        WHERE a.message_id = m.id AND json_extract(a.detail,'$.suppressed') = 1
      )`).bind(hourCutoff).first<{ n: number }>();

  const workDueRow = await db.prepare(`SELECT count(*) AS n, min(next_attempt_at) AS oldest FROM (
      SELECT next_attempt_at FROM delivery_work_jobs
      WHERE state = 'approved' AND next_attempt_at <= ?
      UNION ALL
      SELECT next_attempt_at FROM delivery_work_jobs
      WHERE state = 'running' AND (lease_until IS NULL OR lease_until <= ?)
    )`).bind(nowIso, nowIso).first<{ n: number; oldest: string | null }>();
  const workAttentionRow = await db.prepare(`SELECT count(*) AS n FROM delivery_work_jobs
    WHERE state IN ('failed','retry')`).first<{ n: number }>();

  const waitingRow = await db.prepare(`SELECT count(*) AS n, min(next_attempt_at) AS oldest
    FROM integration_jobs
    WHERE state IN ('queued','retry') AND next_attempt_at <= ?`)
    .bind(nowIso).first<{ n: number; oldest: string | null }>();
  const integrationAttentionRow = await db.prepare(`SELECT
      (SELECT count(*) FROM integration_jobs
        WHERE state IN ('failed','manual_required')
          OR (state = 'running' AND updated_at <= ?)) +
      (SELECT count(*) FROM surf_contract_jobs
        WHERE status IN ('manual','check')) +
      (SELECT count(*) FROM surf_device_jobs
        WHERE status IN ('failed','unknown')) AS n`)
    .bind(integrationStaleCutoff).first<{ n: number }>();
  const ledgerExportRow = await db.prepare(
    'SELECT exported_at FROM surf_ledger_exports WHERE singleton = 1',
  ).first<{ exported_at: string }>();
  const retentionRow = await db.prepare(`SELECT clock_blocked_at,last_deleted_at,last_failed_at,
    restore_pending FROM retention_state WHERE singleton = 1`)
    .first<{ clock_blocked_at: string | null; last_deleted_at: string | null;
      last_failed_at: string | null; restore_pending: number }>();
  const retentionFilesRow = await db.prepare(`SELECT count(*) AS n, min(queued_at) AS oldest
    FROM retention_files WHERE queued_at <= ?`).bind(new Date().toISOString())
    .first<{ n: number; oldest: string | null }>();
  const retentionDeletion = company.retention?.delete === true
    ? (retentionRow?.clock_blocked_at ? 'clock_blocked' : 'on')
    : 'off';

  return json({
    schemaVersion: 1,
    now: nowIso,
    scheduled: {
      tasks,
      keyExpiresAt: lastKeyExpiresAt,
    },
    monitorKeyExpiresAt: auth.expiresAt,
    errors: {
      windowSeconds: ERRORS_WINDOW_SECONDS,
      count: numberOrZero(errorsRow?.n),
    },
    deliveries: {
      oldestDueAt: isoOrNull(dueRow?.oldest),
      dueCount: numberOrZero(dueRow?.n),
      failedLastHour: numberOrZero(failedRow?.n),
    },
    workJobs: {
      oldestDueAt: isoOrNull(workDueRow?.oldest),
      dueCount: numberOrZero(workDueRow?.n),
      attention: numberOrZero(workAttentionRow?.n),
    },
    integrations: {
      oldestWaitingAt: isoOrNull(waitingRow?.oldest),
      waitingCount: numberOrZero(waitingRow?.n),
      attention: numberOrZero(integrationAttentionRow?.n),
    },
    accessLedger: {
      lastExportedAt: isoOrNull(ledgerExportRow?.exported_at),
    },
    retention: {
      deletion: retentionDeletion,
      clockBlockedAt: isoOrNull(retentionRow?.clock_blocked_at),
      lastDeletedAt: isoOrNull(retentionRow?.last_deleted_at),
      lastFailedAt: isoOrNull(retentionRow?.last_failed_at),
      pendingFiles: numberOrZero(retentionFilesRow?.n),
      oldestPendingFileAt: isoOrNull(retentionFilesRow?.oldest),
      restorePending: Number(retentionRow?.restore_pending ?? 0) === 1,
    },
  });
}
