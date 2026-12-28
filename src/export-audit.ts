import { unauthenticated } from './identity.js';
import { principalCondition, requestHash, statement, type Context } from './store.js';

/** Actions recorded when business data is exported or downloaded. */
export const exportAuditActions = Object.freeze({
  export: Object.freeze(['report.export', 'report.monthly.export', 'inventory.export'] as const),
  download: Object.freeze([
    'attachment.download.issue', 'attachment.download', 'policy.original.download',
  ] as const),
});

export type ExportAuditKind = keyof typeof exportAuditActions;
export type ExportAuditAction =
  | typeof exportAuditActions.export[number]
  | typeof exportAuditActions.download[number];
export type ExportAuditDetail = Record<string, string | number | boolean | null>;

/**
 * Record one successful export or download before its response is handed over.
 * The operation ID is always server-generated and the principal check matches
 * commit(), so an expired session or changed authorization writes no row.
 */
export async function recordExport(ctx: Context, entry: {
  action: ExportAuditAction;
  target: string;
  detail: ExportAuditDetail;
}): Promise<string> {
  const eventId = crypto.randomUUID();
  const operationId = crypto.randomUUID();
  const hash = await requestHash(entry.action, [entry.target, entry.detail]);
  const now = new Date().toISOString();
  const principal = principalCondition(ctx);
  const result = await statement(ctx, `INSERT INTO operations
    (event_id, actor_id, operation_id, action, target_id, request_hash, correlation_id, occurred_at, detail)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE EXISTS (${principal.sql})`,
  eventId, ctx.actor.id, operationId, entry.action, entry.target, hash, ctx.correlation, now,
  JSON.stringify(entry.detail), ...principal.args).run();
  if (result.meta.changes !== 1) throw unauthenticated();
  return eventId;
}
