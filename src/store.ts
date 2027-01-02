import { conflict, HttpError, uuid } from './http.js';
import type { AuditTarget } from './access-audit.js';
import type { Actor } from './identity.js';
import type { Company } from './company.js';

export type Value = string | number | null;

export interface Context {
  company?: Company;
  db: D1DatabaseSession;
  actor: Actor;
  request: Request;
  correlation: string;
  session: string;
  /**
   * Set only for the dedicated scheduled-work entrypoints (src/scheduled.ts).
   * The actor is the protected system-scheduler row. Writes instead require,
   * in the same batch, that the company run matches, this key expiry has not
   * passed, and the system-scheduler row still exists.
   */
  scheduler?: { expiresAt: number };
  /**
   * Set only for a signed chat event (src/integrations/chat.ts). The actor has
   * no sign-in session there; commit() instead requires, in the same batch,
   * that the actor still owns this active chat delivery address and that the
   * chat connection is available.
   */
  chat?: { source: 'slack' | 'teams'; address: string };
  /** Server-determined primary target ID for a rejected request audit row. */
  auditTargetId?: string;
  /** Server-determined additional targets for a rejected request audit row. */
  auditTargets?: AuditTarget[];
  /** Record the collected target refusals after a successful (partial) response. */
  auditDeniedTargets?: boolean;
}

export const activeActor = 'u.id = ? AND u.active = 1';

// The regular screen/API request reads the actor's own row. Scheduled work uses
// the protected row projected as an active administrator in the same SQL so
// every existing visibility rule stays in one condition. Regular requests keep
// the exact "users u" source they used before.
export function actorSource(ctx: Context) {
  return ctx.scheduler
    ? `(SELECT id,issuer,subject,name,'admin' AS role,department,1 AS active,email,job_title,
        manager_id,language,version,updated_at,authz_version
       FROM users WHERE id = 'system-scheduler') u`
    : 'users u';
}

// One shared definition keeps the ticket authorization rule identical across
// list, detail, desk, KB and merge reads. The alias form is used where a query
// compares more than one ticket (for example source/target merge gates).
export const staffTicketAs = (alias: string) => `(u.role = 'admin' OR (u.role = 'agent' AND EXISTS (
  SELECT 1 FROM memberships m JOIN support_groups sg ON sg.id = m.group_id AND sg.active = 1
  WHERE m.user_id = u.id AND m.group_id = ${alias}.group_id
)))`;

export const staffTicket = staffTicketAs('t');

// A child task of an onboarding/offboarding request (src/fulfillment.ts) is
// work of the support groups: its requester sees progress on the parent
// ticket only, never the task ticket itself.
export const visibleTicketAs = (alias: string) =>
  `((${alias}.requester_id = u.id AND ${alias}.parent_ticket_id IS NULL) OR ${staffTicketAs(alias)})`;

export const visibleTicket = visibleTicketAs('t');

export const visibleArticle = `(v.visibility = 'company'
  OR (v.visibility = 'department' AND v.department = u.department)
  OR (v.visibility = 'staff' AND u.role IN ('agent','admin'))
  OR u.role = 'admin')`;

export const manageAssetAs = (alias: string) => `(u.role = 'admin' OR (u.role = 'agent' AND EXISTS (
  SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = ${alias}.group_id)))`;

export const visibleAssetAs = (alias: string) => `(${alias}.assigned_user_id = u.id
  OR ${manageAssetAs(alias)} OR EXISTS (
    SELECT 1 FROM asset_tickets link JOIN tickets t ON t.id = link.ticket_id
    WHERE link.asset_id = ${alias}.id AND ${visibleTicket}))`;

export const manageAsset = manageAssetAs('a');
export const visibleAsset = visibleAssetAs('a');

export function statement(ctx: Context, sql: string, ...args: Value[]) {
  return ctx.db.prepare(sql).bind(...args);
}

export async function rows<T>(query: D1PreparedStatement): Promise<T[]> {
  return (await query.all<T>()).results;
}

type Receipt = {
  operation_id: string;
  target_id: string;
  request_hash: string;
  event_id: string;
  detail: string;
};

function operationId(ctx: Context) {
  const operation = ctx.request.headers.get('idempotency-key');
  if (!operation || !uuid.test(operation)) {
    throw new HttpError(400, 'OPERATION_ID_REQUIRED', '有効な操作IDが必要です。');
  }
  return operation;
}

export async function requestHash(action: string, input: unknown) {
  const fingerprint = JSON.stringify([action, input]);
  const hashBytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fingerprint));
  return Array.from(new Uint8Array(hashBytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function receiptResult(receipt: Receipt) {
  return { operationId: receipt.operation_id, targetId: receipt.target_id, replay: true };
}

/** The current request principal condition, shared by commit() and export records. */
export function principalCondition(ctx: Context): { sql: string; args: Value[] } {
  if (ctx.scheduler) {
    return {
      sql: `SELECT 1 FROM surf_company c JOIN users su ON su.id = 'system-scheduler'
        WHERE c.singleton = 1 AND c.company = ? AND c.run = ? AND ? > CAST(unixepoch('subsec') * 1000 AS INTEGER)`,
      args: [ctx.company?.id ?? '', ctx.company?.run ?? '', ctx.scheduler.expiresAt],
    };
  }
  if (ctx.chat) {
    return {
      sql: `SELECT 1 FROM delivery_destinations d JOIN users viewer ON viewer.id = d.user_id
        JOIN integration_connections c ON c.source = d.channel AND c.status = 'available'
        WHERE d.channel = ? AND d.address = ? AND d.active = 1 AND d.user_id = ?
        AND viewer.active = 1 AND viewer.authz_version = ?`,
      args: [ctx.chat.source, ctx.chat.address, ctx.actor.id, ctx.actor.authz_version],
    };
  }
  return {
    sql: `SELECT 1 FROM local_sessions s JOIN users viewer ON viewer.id = s.user_id
      WHERE s.token = ? AND s.user_id = ? AND s.expires_at > unixepoch()
      AND viewer.active = 1 AND viewer.authz_version = ?`,
    args: [ctx.session, ctx.actor.id, ctx.actor.authz_version],
  };
}

// A replay is resolved before state-dependent validation so a retried create or
// update still succeeds after its first attempt changed the underlying rows.
// The legacy hash keeps receipts written before generated target IDs were
// removed from create fingerprints replayable without weakening payload checks.
export async function replayed(
  ctx: Context, action: string, input: unknown,
  legacy?: (targetId: string, detail: Record<string, unknown>) => unknown,
) {
  const operation = operationId(ctx);
  const receipt = await statement(ctx, `SELECT operation_id, target_id, request_hash, event_id, detail
    FROM operations WHERE actor_id = ? AND operation_id = ?`, ctx.actor.id, operation).first<Receipt>();
  if (!receipt) return null;
  if (receipt.request_hash === await requestHash(action, input)) return receiptResult(receipt);
  let detail: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(receipt.detail);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) detail = parsed;
  } catch { /* keep the new fingerprint path when legacy detail is unreadable */ }
  if (legacy && receipt.request_hash === await requestHash(action, legacy(receipt.target_id, detail))) {
    return receiptResult(receipt);
  }
  return conflict();
}

export async function commit(ctx: Context, command: {
  // A local simulated provider may retry with a different HTTP operation ID.
  inboundKey?: readonly string[];
  action: string;
  target: string;
  input: unknown;
  /** Deterministic operation id for internal batches that write more than once. */
  operationId?: string;
  /** Read the operation receipt in the same batch instead of a follow-up query. */
  receiptInBatch?: boolean;
  gate: string;
  gateArgs: Value[];
  detail?: string;
  detailArgs?: Value[];
  /** Optional caller-provided clock, used by retention tests and scheduled scans. */
  now?: string;
  write: (event: string, now: string) => D1PreparedStatement[];
}) {
  const httpOperation = operationId(ctx);
  const operation = command.inboundKey
    ? 'inbound-' + await requestHash('inbound',command.inboundKey)
    : command.operationId ?? httpOperation;
  const hash = await requestHash(command.action, command.input);
  const event = crypto.randomUUID();
  const now = command.now ?? new Date().toISOString();
  const principal = principalCondition(ctx);
  const audit = statement(ctx, `INSERT INTO operations
    (event_id, actor_id, operation_id, action, target_id, request_hash, correlation_id, occurred_at, detail)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ${command.detail ?? "'{}'"}
    WHERE EXISTS (${command.gate}) AND EXISTS (${principal.sql})
    ON CONFLICT(actor_id, operation_id) DO NOTHING`,
  event, ctx.actor.id, operation, command.action, command.target, hash, ctx.correlation, now,
  ...(command.detailArgs ?? []), ...command.gateArgs, ...principal.args);

  // Read the actor's row in the same batch as the write. Re-reading in a
  // separate query afterward could miss a later permission change and keep
  // this request valid using only the trigger bump from its own save.
  const actorState = statement(ctx, `SELECT role, active, authz_version, department
    FROM users WHERE id = ? AND ${committed}`, ctx.actor.id, event);
  const receiptQuery = statement(ctx, `SELECT operation_id, target_id, request_hash, event_id FROM operations
    WHERE actor_id = ? AND operation_id = ?`, ctx.actor.id, operation);
  const results = await ctx.db.batch<{
    role: string; active: number; authz_version: number; department: string | null;
    operation_id?: string; target_id?: string; request_hash?: string; event_id?: string;
  }>([audit, ...command.write(event, now), actorState, ...(command.receiptInBatch ? [receiptQuery] : [])]);
  const own = results[results.length - (command.receiptInBatch ? 2 : 1)]?.results[0];
  if (own && Number(own.active) === 1 && own.role === ctx.actor.role) {
    ctx.actor.authz_version = Number(own.authz_version);
    ctx.actor.department = own.department;
  }
  const receipt = command.receiptInBatch
    ? results[results.length - 1]?.results[0] as {
      operation_id: string; target_id: string; request_hash: string; event_id: string;
    } | undefined
    : await statement(ctx, `SELECT operation_id, target_id, request_hash, event_id FROM operations
      WHERE actor_id = ? AND operation_id = ?`, ctx.actor.id, operation)
      .first<{ operation_id: string; target_id: string; request_hash: string; event_id: string }>();
  if (!receipt || receipt.request_hash !== hash) return conflict();
  return { operationId: receipt.operation_id, targetId: receipt.target_id, replay: receipt.event_id !== event };
}

export const committed = 'EXISTS (SELECT 1 FROM operations WHERE event_id = ?)';
