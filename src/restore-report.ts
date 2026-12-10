/**
 * Stage 5 admin read-only API for local restore verification receipts.
 *
 * The restore CLI writes restore_reports through local/restore.mjs. This
 * module only lists and reads those immutable rows. Mount it before the
 * existing missing() fallback:
 *
 *   return restoreReportRoute(ctx, url) ?? moduleRoute(ctx, url) ?? missing();
 *
 * The shared router and shell are intentionally not edited here. See
 * /tmp/surf-plan.931Fom/restore-integration.md for the wiring contract.
 */
import { forbidden, invalid, json, missing, uuid } from './http.js';
import { rows, statement, type Context } from './store.js';

interface ReportSummaryRow {
  id: string;
  backup_id: string;
  label: string | null;
  status: 'verified' | 'failed';
  generated_at: string;
  restored_at: string;
  source_created_at: string;
  format_version: number;
  schema_version: number;
  manifest_sha256: string;
  payload_sha256: string;
  source_tree_sha256: string;
  summary_json: string;
}

interface ReportRow extends ReportSummaryRow {
  target_path: string;
  counts_json: string;
  attachments_json: string;
  acl_json: string;
  search_json: string;
  history_json: string;
  checks_json: string;
  report_json: string;
}

function requireAdmin(ctx: Context) {
  if (ctx.actor.role !== 'admin') return forbidden();
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function summary(row: ReportSummaryRow) {
  return {
    id: row.id,
    backup_id: row.backup_id,
    label: row.label,
    status: row.status,
    generated_at: row.generated_at,
    restored_at: row.restored_at,
    source_created_at: row.source_created_at,
    format_version: row.format_version,
    schema_version: row.schema_version,
    manifest_sha256: row.manifest_sha256,
    payload_sha256: row.payload_sha256,
    source_tree_sha256: row.source_tree_sha256,
    summary: parseJson<Record<string, unknown>>(row.summary_json, {}),
  };
}

function detail(row: ReportRow) {
  const report = parseJson<Record<string, unknown>>(row.report_json, {});
  return {
    ...summary(row),
    target_path: row.target_path,
    counts: parseJson<Record<string, unknown>>(row.counts_json, {}),
    attachments: parseJson<Record<string, unknown>>(row.attachments_json, {}),
    acl: parseJson<Record<string, unknown>>(row.acl_json, {}),
    search: parseJson<Record<string, unknown>>(row.search_json, {}),
    history: parseJson<Record<string, unknown>>(row.history_json, {}),
    checks: parseJson<unknown[]>(row.checks_json, []),
    database: report.database ?? null,
    source: report.source ?? null,
  };
}

function encodeCursor(report: { generated_at: string; id: string }) {
  return btoa(JSON.stringify([report.generated_at, report.id]))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeCursor(value: string | null) {
  if (!value) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return invalid('一覧の続きを取得できません。');
  try {
    const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
    const parsed = JSON.parse(atob(base64 + '==='.slice((base64.length + 3) % 4)));
    if (!Array.isArray(parsed) || parsed.length !== 2 ||
      typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string') {
      return invalid('一覧の続きを取得できません。');
    }
    return { generated_at: parsed[0], id: parsed[1] };
  } catch {
    return invalid('一覧の続きを取得できません。');
  }
}

export async function restoreReportList(ctx: Context, url: URL) {
  requireAdmin(ctx);
  const rawLimit = url.searchParams.get('limit') ?? '20';
  if (!/^\d+$/.test(rawLimit)) return invalid('表示件数を確認してください。');
  const limit = Math.min(50, Math.max(1, Number(rawLimit)));
  const cursor = decodeCursor(url.searchParams.get('cursor'));
  const where = cursor
    ? 'WHERE (r.generated_at < ? OR (r.generated_at = ? AND r.id < ?))'
    : '';
  const args = cursor ? [cursor.generated_at, cursor.generated_at, cursor.id] : [];
  const found = await rows<ReportSummaryRow>(statement(ctx, `SELECT r.id, r.backup_id, r.label,
    r.status, r.generated_at, r.restored_at, r.source_created_at, r.format_version,
    r.schema_version, r.manifest_sha256, r.payload_sha256, r.source_tree_sha256, r.summary_json
    FROM restore_reports r ${where}
    ORDER BY r.generated_at DESC, r.id DESC LIMIT ?`, ...args, limit + 1));
  const visible = found.slice(0, limit);
  return json({
    reports: visible.map(summary),
    next_cursor: found.length > limit && visible.length
      ? encodeCursor(visible[visible.length - 1])
      : null,
  });
}

export async function restoreReportRead(ctx: Context, id: string) {
  requireAdmin(ctx);
  if (!uuid.test(id)) return missing();
  const row = await statement(ctx, `SELECT r.id, r.backup_id, r.label, r.status,
    r.generated_at, r.restored_at, r.source_created_at, r.format_version, r.schema_version,
    r.target_path, r.manifest_sha256, r.payload_sha256, r.source_tree_sha256,
    r.summary_json, r.counts_json, r.attachments_json, r.acl_json, r.search_json,
    r.history_json, r.checks_json, r.report_json
    FROM restore_reports r WHERE r.id = ?`, id).first<ReportRow>();
  if (!row) return missing();
  return json({ report: detail(row) });
}

export async function restoreReportRoute(
  ctx: Context, url: URL,
): Promise<Response | undefined> {
  const prefix = '/api/v1/restore-reports';
  if (url.pathname !== prefix && !url.pathname.startsWith(prefix + '/')) return undefined;
  if (ctx.request.method !== 'GET') return undefined;
  if (url.pathname === prefix || url.pathname === prefix + '/') {
    return restoreReportList(ctx, url);
  }
  const id = url.pathname.slice(prefix.length + 1);
  if (!uuid.test(id)) return undefined;
  return restoreReportRead(ctx, id);
}
