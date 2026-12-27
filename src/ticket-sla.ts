/**
 * Ticket SLA business integration for stage 2.
 *
 * The database in migrations/0007_ticket_sla.sql owns the durable state:
 * calendar revisions, priority policies, routing rules, pending pauses, alerts,
 * and an append-only SLA event stream. The triggers in that migration copy the
 * first staff public reply, resolution/reopen, and pending transitions into that
 * state in the same D1 batch as the existing ticket/reply operation.
 *
 * This module is the integration surface for the HTTP router, a future outbox
 * dispatcher, and the reports module. It deliberately does not import
 * src/tickets.ts so that module can keep its independent workstream.
 */
import { categories } from './domain.js';
import { choice, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing, uuid } from './http.js';
import {
  addBusinessMinutes,
  createBusinessCalendar,
  createSlaPolicies,
  evaluateSla,
  SlaConfigError,
  type BusinessCalendar,
  type SlaPolicyTable,
  type SlaState,
  type SlaTargetResult,
} from './sla-calendar.js';
import {
  activeActor,
  actorSource,
  commit,
  committed,
  replayed,
  rows,
  staffTicket,
  statement,
  visibleTicket,
  type Context,
  type Value,
} from './store.js';

const targetNames = ['first_response', 'resolution'] as const;
const alertKinds = ['due_soon', 'overdue', 'escalation'] as const;
const settingsKeys = [
  'version', 'businessDays', 'start', 'end', 'holidays', 'yearEndClosure', 'year_end_closure',
  'alertLeadMinutes', 'escalationAfterMinutes', 'escalationGroupId',
] as const;

export type SlaTargetName = typeof targetNames[number];
export type SlaAlertKind = typeof alertKinds[number];

interface CalendarRow {
  revision: number;
  business_days: string;
  start_time: string;
  end_time: string;
  holidays: string;
  year_end_closure: number;
  alert_lead_minutes: number;
  escalation_after_minutes: number;
  escalation_group_id: string | null;
}

interface CalendarStateRow extends CalendarRow {
  state_version: number;
}

interface PolicyRow {
  priority: number;
  first_response_minutes: number;
  resolution_minutes: number;
  policy_revision: number;
  active: number;
}

interface RouteRow {
  category: string;
  group_id: string;
  group_name?: string;
  active: number;
  version: number;
}

interface CalendarConfig extends CalendarRow {
  calendar: BusinessCalendar;
}

interface SlaRuntime {
  calendars: Map<number, CalendarConfig>;
}

interface TicketSlaRow {
  ticket_id: string;
  number: number;
  status: string;
  priority: number;
  group_id: string;
  assignee_id: string | null;
  requester_id: string;
  policy_revision: number;
  first_response_minutes: number;
  resolution_minutes: number;
  calendar_revision: number;
  alert_lead_minutes: number;
  escalation_after_minutes: number;
  escalation_group_id: string | null;
  first_response_at: string | null;
  first_response_waived: number;
  resolved_at: string | null;
  created_at: string;
  ticket_updated_at: string;
  can_manage: number;
}

interface ScanCursorRow {
  updated_at: string;
  ticket_id: string;
}

interface PauseRow {
  started_at: string;
  ended_at: string | null;
}

interface RouteTicketRow {
  id: string;
  version: number;
  group_id: string;
  category: string;
  assignee_id: string | null;
  routing_source: string;
  catalog_managed: number;
  can_manage: number;
  route_group_id: string | null;
  route_version: number | null;
  route_active: number | null;
}

export interface TicketSlaView {
  ticketId: string;
  number: number;
  ticketStatus: string;
  priority: number;
  groupId: string;
  assigneeId: string | null;
  canManage: boolean;
  policyRevision: number;
  calendarRevision: number;
  alertLeadMinutes: number;
  escalationAfterMinutes: number;
  escalationGroupId: string | null;
  paused: boolean;
  evaluatedAt: string;
  firstResponse: SlaTargetResult;
  resolution: SlaTargetResult;
  pendingPeriods: Array<{ startedAt: string; endedAt: string | null }>;
}

export interface SlaAlertCandidate {
  id: string;
  ticketId: string;
  target: SlaTargetName;
  kind: SlaAlertKind;
  dueAt: string;
  createdAt: string;
  groupId: string;
  escalationGroupId: string | null;
  remainingMinutes: number;
  overdueMinutes: number;
}

export interface SlaScanOptions {
  now?: string;
  ticketId?: string;
  limit?: number;
  // Direct/internal schedulers leave this unset. HTTP route wrappers set it for
  // an operator's explicit scan so even a zero-alert press is audited.
  manual?: boolean;
}

const ticketSlaFrom = (ctx: Context) => `FROM ticket_sla s JOIN tickets t ON t.id = s.ticket_id
  JOIN ${actorSource(ctx)} ON ${activeActor}`;
const ticketSlaColumns = `s.ticket_id,t.number,t.status,s.priority,t.group_id,t.assignee_id,t.requester_id,
  s.policy_revision,s.first_response_minutes,s.resolution_minutes,s.calendar_revision,
  s.alert_lead_minutes,s.escalation_after_minutes,s.escalation_group_id,s.first_response_at,s.first_response_waived,s.resolved_at,
  t.created_at,t.updated_at AS ticket_updated_at,${staffTicket} AS can_manage`;

function parseCalendar(row: CalendarRow): CalendarConfig {
  let calendar: BusinessCalendar;
  try {
    calendar = createBusinessCalendar({
      businessDays: JSON.parse(row.business_days) as number[],
      start: row.start_time,
      end: row.end_time,
      holidays: JSON.parse(row.holidays) as string[],
      yearEndClosure: Boolean(row.year_end_closure),
    });
  } catch (error) {
    if (error instanceof SlaConfigError || error instanceof TypeError || error instanceof SyntaxError) {
      throw new HttpError(500, 'SLA_CONFIG_INVALID', 'SLA カレンダー設定が不正です。');
    }
    throw error;
  }
  return { ...row, calendar };
}

async function loadRuntime(ctx: Context): Promise<SlaRuntime> {
  const calendarRows = await rows<CalendarRow>(statement(ctx, `SELECT revision,business_days,start_time,
    end_time,holidays,year_end_closure,alert_lead_minutes,escalation_after_minutes,escalation_group_id
    FROM sla_calendar_revisions ORDER BY revision`));
  const calendars = new Map<number, CalendarConfig>();
  for (const row of calendarRows) calendars.set(row.revision, parseCalendar(row));
  return { calendars };
}

async function pausesFor(ctx: Context, ticketId: string): Promise<PauseRow[]> {
  return rows<PauseRow>(statement(ctx, `SELECT started_at,ended_at FROM ticket_sla_pauses
    WHERE ticket_id = ? ORDER BY started_at,id`, ticketId));
}

function viewFrom(
  row: TicketSlaRow,
  pauses: readonly PauseRow[],
  runtime: SlaRuntime,
  now: string,
): TicketSlaView {
  const calendar = runtime.calendars.get(row.calendar_revision);
  if (!calendar) throw new HttpError(500, 'SLA_CONFIG_MISSING', 'チケットの SLA カレンダーがありません。');
  let policies: SlaPolicyTable;
  try {
    policies = createSlaPolicies({
      [row.priority]: {
        firstResponseMinutes: row.first_response_minutes,
        resolutionMinutes: row.resolution_minutes,
      },
    });
  } catch (error) {
    if (error instanceof SlaConfigError) {
      throw new HttpError(500, 'SLA_CONFIG_INVALID', 'チケットの SLA 目標が不正です。');
    }
    throw error;
  }
  const state: SlaState = {
    createdAt: row.created_at,
    firstResponseAt: row.first_response_at,
    resolvedAt: row.resolved_at,
    pendingPeriods: pauses.map((pause) => ({ startedAt: pause.started_at, endedAt: pause.ended_at })),
  };
  let evaluation;
  try {
    evaluation = evaluateSla(calendar.calendar, policies, row.priority, state, now);
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) {
      throw new HttpError(500, 'SLA_STATE_INVALID', 'チケットの SLA 状態が不正です。');
    }
    throw error;
  }
  return {
    ticketId: row.ticket_id,
    number: row.number,
    ticketStatus: row.status,
    priority: row.priority,
    groupId: row.group_id,
    assigneeId: row.assignee_id,
    canManage: Boolean(row.can_manage),
    policyRevision: row.policy_revision,
    calendarRevision: row.calendar_revision,
    alertLeadMinutes: row.alert_lead_minutes,
    escalationAfterMinutes: row.escalation_after_minutes,
    escalationGroupId: row.escalation_group_id,
    paused: evaluation.paused,
    evaluatedAt: evaluation.evaluatedAt,
    firstResponse: row.first_response_waived && row.resolved_at
      ? { ...evaluation.firstResponse, status:'not_applicable', completedAt:null,
        usedMinutes:evaluation.resolution.usedMinutes, remainingMinutes:0, overdueMinutes:0 }
      : evaluation.firstResponse,
    resolution: evaluation.resolution,
    pendingPeriods: pauses.map((pause) => ({ startedAt: pause.started_at, endedAt: pause.ended_at })),
  };
}

export async function readTicketSla(ctx: Context, id: string, now?: string): Promise<TicketSlaView> {
  const [row, runtime] = await Promise.all([
    statement(ctx, `SELECT ${ticketSlaColumns} ${ticketSlaFrom(ctx)}
      WHERE s.ticket_id = ? AND ${visibleTicket}`, ctx.actor.id, id).first<TicketSlaRow>(),
    loadRuntime(ctx),
  ]);
  if (!row) return missing();
  return viewFrom(row, await pausesFor(ctx, id), runtime, now ?? new Date().toISOString());
}

export async function ticketSlaRead(ctx: Context, id: string) {
  return json({ sla: await readTicketSla(ctx, id) });
}

// A list pins one evaluation instant across pages, so a row that changed after
// that instant must still evaluate at its latest fact instead of failing.
function rowEvaluationTime(row: TicketSlaRow, pauses: readonly PauseRow[], now: string) {
  let latest = Date.parse(now);
  let at = now;
  const consider = (value: string | null) => {
    if (value === null) return;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > latest) {
      latest = parsed;
      at = value;
    }
  };
  consider(row.created_at);
  consider(row.first_response_at);
  consider(row.resolved_at);
  for (const pause of pauses) {
    consider(pause.started_at);
    consider(pause.ended_at);
  }
  return at;
}

// Evaluate many tickets with one SLA calendar load and bounded ID batches.
// Ticket lists that order or filter by a deadline use this instead of issuing
// one detail read per row. The caller still gets the same TicketSlaView values
// as GET /tickets/:id/sla, so old snapshots and newly created tickets share the
// same business-calendar, pause and completion rules.
export async function readTicketSlaBatch(
  ctx: Context,
  ticketIds: readonly string[],
  now: string = new Date().toISOString(),
): Promise<Map<string, TicketSlaView | null>> {
  const ids = [...new Set(ticketIds)];
  const result = new Map<string, TicketSlaView | null>();
  if (ids.length === 0) return result;
  const runtime = await loadRuntime(ctx);
  let unevaluated = 0;
  for (let offset = 0; offset < ids.length; offset += factBatchSize) {
    const batch = ids.slice(offset, offset + factBatchSize);
    const marks = placeholders(batch.length);
    const [ticketRows, pauseRows] = await Promise.all([
      rows<TicketSlaRow>(statement(ctx, `SELECT ${ticketSlaColumns} ${ticketSlaFrom(ctx)}
        WHERE s.ticket_id IN (${marks}) AND ${visibleTicket}`, ctx.actor.id, ...batch)),
      rows<PauseRow & { ticket_id: string }>(statement(ctx, `SELECT ticket_id,started_at,ended_at
        FROM ticket_sla_pauses WHERE ticket_id IN (${marks})
        ORDER BY ticket_id,started_at,id`, ...batch)),
    ]);
    const pauses = new Map<string, PauseRow[]>();
    for (const pause of pauseRows) {
      const list = pauses.get(pause.ticket_id);
      if (list) list.push(pause);
      else pauses.set(pause.ticket_id, [pause]);
    }
    for (const row of ticketRows) {
      const rowPauses = pauses.get(row.ticket_id) ?? [];
      try {
        const at = rowEvaluationTime(row, rowPauses, now);
        result.set(row.ticket_id, viewFrom(row, rowPauses, runtime, at));
      } catch (error) {
        // Only the row's own evaluation is isolated; configuration load errors
        // above still fail the whole read.
        if (!(error instanceof HttpError && error.status === 500)) throw error;
        result.set(row.ticket_id, null);
        unevaluated += 1;
      }
    }
  }
  if (unevaluated > 0) {
    console.error(JSON.stringify({ correlation: ctx.correlation, code: 'SLA_ROWS_UNEVALUATED', count: unevaluated }));
  }
  return result;
}

// Stored deadlines (migration 0033). The inputs a stored row was computed
// from, as one SQL string over aliases s (ticket_sla) and t (tickets). A row
// whose basis no longer matches is stale and recomputed by the reader.
export const slaDueBasis = `(s.calendar_revision || ':' || s.first_response_minutes || ':' ||
  s.resolution_minutes || ':' || t.created_at || ':' || (SELECT COUNT(*) || ':' || COALESCE(MAX(p.ended_at), '')
  FROM ticket_sla_pauses p WHERE p.ticket_id = s.ticket_id AND p.ended_at IS NOT NULL))`;

// For each calendar revision, the instant `minutes` business minutes after
// `from`. A revision whose instant cannot be computed is left out.
export async function businessHorizons(ctx: Context, from: string, minutes: number) {
  const runtime = await loadRuntime(ctx);
  const result = new Map<number, string>();
  for (const [revision, config] of runtime.calendars) {
    try {
      result.set(revision, addBusinessMinutes(config.calendar, from, minutes));
    } catch {
      // Tickets on this calendar are evaluated in full.
    }
  }
  return result;
}

interface DueBasisRow {
  ticket_id: string;
  priority: number;
  first_response_minutes: number;
  resolution_minutes: number;
  calendar_revision: number;
  created_at: string;
  basis: string;
}

// Store, for each ticket, both targets' deadlines given its closed pauses:
// the same dueAt the evaluation reports for an open, running target. Tickets
// whose facts cannot be evaluated, or whose closed pauses end after `now`, are
// left out, so their readers evaluate them in full as before. Returns the
// number of rows stored.
export async function storeSlaDue(ctx: Context, ticketIds: readonly string[], now = new Date().toISOString()) {
  const ids = [...new Set(ticketIds)];
  if (ids.length === 0) return 0;
  const runtime = await loadRuntime(ctx);
  let stored = 0;
  for (let offset = 0; offset < ids.length; offset += factBatchSize) {
    const batch = ids.slice(offset, offset + factBatchSize);
    const marks = placeholders(batch.length);
    const [facts, pauseRows] = await Promise.all([
      rows<DueBasisRow>(statement(ctx, `SELECT s.ticket_id,s.priority,s.first_response_minutes,s.resolution_minutes,
        s.calendar_revision,t.created_at,${slaDueBasis} AS basis
        FROM ticket_sla s JOIN tickets t ON t.id = s.ticket_id WHERE s.ticket_id IN (${marks})`, ...batch)),
      rows<PauseRow & { ticket_id: string }>(statement(ctx, `SELECT ticket_id,started_at,ended_at
        FROM ticket_sla_pauses WHERE ticket_id IN (${marks}) AND ended_at IS NOT NULL
        ORDER BY ticket_id,started_at,id`, ...batch)),
    ]);
    const closed = new Map<string, PauseRow[]>();
    for (const pause of pauseRows) {
      const list = closed.get(pause.ticket_id);
      if (list) list.push(pause);
      else closed.set(pause.ticket_id, [pause]);
    }
    const writes: D1PreparedStatement[] = [];
    for (const row of facts) {
      const calendar = runtime.calendars.get(row.calendar_revision);
      const pauses = closed.get(row.ticket_id) ?? [];
      if (!calendar || pauses.some((pause) => String(pause.ended_at) > now)) continue;
      let evaluation;
      try {
        const policies = createSlaPolicies({
          [row.priority]: { firstResponseMinutes: row.first_response_minutes, resolutionMinutes: row.resolution_minutes },
        });
        evaluation = evaluateSla(calendar.calendar, policies, row.priority, {
          createdAt: row.created_at, firstResponseAt: null, resolvedAt: null,
          pendingPeriods: pauses.map((pause) => ({ startedAt: pause.started_at, endedAt: pause.ended_at })),
        }, row.created_at > now ? row.created_at : now);
      } catch {
        continue;
      }
      writes.push(statement(ctx, `INSERT OR REPLACE INTO ticket_sla_due
        (ticket_id,basis,first_response_due_at,resolution_due_at,computed_at) VALUES (?,?,?,?,?)`,
      row.ticket_id, row.basis, evaluation.firstResponse.dueAt, evaluation.resolution.dueAt, now));
    }
    if (writes.length) await ctx.db.batch(writes);
    stored += writes.length;
  }
  return stored;
}

function candidatesFor(view: TicketSlaView): SlaAlertCandidate[] {
  const result: SlaAlertCandidate[] = [];
  const nowMs = Date.parse(view.evaluatedAt);
  const targets: Array<[SlaTargetName, SlaTargetResult]> = [
    ['first_response', view.firstResponse],
    ['resolution', view.resolution],
  ];
  for (const [target, value] of targets) {
    if (value.completedAt !== null || value.status === 'not_applicable') continue;
    const dueMs = Date.parse(value.dueAt);
    const common = {
      ticketId: view.ticketId,
      target,
      dueAt: value.dueAt,
      createdAt: view.evaluatedAt,
      groupId: view.groupId,
      escalationGroupId: view.escalationGroupId,
    };
    if (value.status === 'overdue') {
      result.push({
        ...common,
        id: crypto.randomUUID(),
        kind: 'overdue',
        remainingMinutes: 0,
        overdueMinutes: value.overdueMinutes,
      });
      if (value.overdueMinutes >= view.escalationAfterMinutes) {
        result.push({
          ...common,
          id: crypto.randomUUID(),
          kind: 'escalation',
          remainingMinutes: 0,
          overdueMinutes: value.overdueMinutes,
        });
      }
      continue;
    }
    // While pending the deadline is projected from a hypothetical resume, so a
    // lead-time alert would point at a moving instant. Only overdue work alerts.
    if (view.paused) continue;
    if (nowMs < dueMs && value.remainingMinutes <= view.alertLeadMinutes) {
      result.push({
        ...common,
        id: crypto.randomUUID(),
        kind: 'due_soon',
        remainingMinutes: value.remainingMinutes,
        overdueMinutes: 0,
      });
    }
  }
  return result;
}

function alertKey(alert: { ticketId: string; target: string; kind: string; dueAt: string }) {
  return `${alert.ticketId}\u0000${alert.target}\u0000${alert.kind}\u0000${alert.dueAt}`;
}

// The alert table's unique key is (ticket,target,kind,due_at), but each scan
// used to generate a fresh random id. A repeated scan therefore inserted no new
// alert row yet still appended an SLA event and an audit operation. A stable id
// lets the outbox/event dedupe at the database boundary, including when two
// schedulers scan at the same instant.
function alertId(alert: { ticketId: string; target: string; kind: string; dueAt: string }) {
  return `sla-alert:${alertKey(alert).replaceAll('\u0000', ':')}`;
}

const scanCursorStart: ScanCursorRow = { updated_at: '', ticket_id: '' };
const factBatchSize = 90;

function placeholders(count: number) {
  return Array.from({ length: count }, () => '?').join(',');
}

// The scheduled scan keeps a durable keyset cursor so an unchanged first page
// cannot starve later tickets. Migration 0025 owns the table; it is not a
// business record and a pure cursor move writes no audit or outbox row.
//
// Administrators keep the historical shared 'global' cursor because their view
// is the whole queue. Everyone else pages a private cursor: an agent's visible
// set is based on their own request tickets and active group memberships, so
// letting a group-limited manual scan move the scheduler's cursor skips every
// ticket between the operator's last visible row and the end of their page.
async function readScanCursor(ctx: Context, id: string): Promise<ScanCursorRow> {
  const current = await statement(ctx, `SELECT updated_at,ticket_id
    FROM ticket_sla_scan_cursors WHERE id = ?`, id).first<ScanCursorRow>();
  if (current) return current;
  await statement(ctx, `INSERT OR IGNORE INTO ticket_sla_scan_cursors
    (id,updated_at,ticket_id,changed_at) VALUES (?,'','',?)`,
  id, new Date().toISOString()).run();
  return scanCursorStart;
}

async function advanceScanCursor(
  ctx: Context, id: string, from: ScanCursorRow, to: ScanCursorRow, changedAt: string,
) {
  await statement(ctx, `UPDATE ticket_sla_scan_cursors SET updated_at = ?,ticket_id = ?,changed_at = ?
    WHERE id = ? AND updated_at = ? AND ticket_id = ?`,
  to.updated_at, to.ticket_id, changedAt, id, from.updated_at, from.ticket_id).run();
}

function scanCursorWrite(
  ctx: Context, id: string, event: string,
  from: ScanCursorRow, to: ScanCursorRow, changedAt: string,
) {
  return statement(ctx, `UPDATE ticket_sla_scan_cursors SET updated_at = ?,ticket_id = ?,changed_at = ?
    WHERE id = ? AND updated_at = ? AND ticket_id = ? AND ${committed}`,
  to.updated_at, to.ticket_id, changedAt, id, from.updated_at, from.ticket_id, event);
}

// Load pauses and existing alert keys for the whole page in a bounded number of
// queries. D1 limits bound parameters, so each IN list stays below that limit.
async function ticketFacts(ctx: Context, ticketIds: readonly string[]) {
  const pauses = new Map<string, PauseRow[]>();
  const alertKeys = new Map<string, Set<string>>();
  for (let offset = 0; offset < ticketIds.length; offset += factBatchSize) {
    const ids = ticketIds.slice(offset, offset + factBatchSize);
    const marks = placeholders(ids.length);
    const [pauseRows, alertRows] = await Promise.all([
      rows<PauseRow & { ticket_id: string }>(statement(ctx, `SELECT ticket_id,started_at,ended_at
        FROM ticket_sla_pauses WHERE ticket_id IN (${marks})
        ORDER BY ticket_id,started_at,id`, ...ids)),
      rows<{ ticket_id: string; target: string; kind: string; due_at: string }>(
        statement(ctx, `SELECT ticket_id,target,kind,due_at FROM ticket_sla_alerts
          WHERE ticket_id IN (${marks})`, ...ids),
      ),
    ]);
    for (const pause of pauseRows) {
      const list = pauses.get(pause.ticket_id);
      if (list) list.push(pause);
      else pauses.set(pause.ticket_id, [pause]);
    }
    for (const alert of alertRows) {
      const key = alertKey({
        ticketId: alert.ticket_id, target: alert.target, kind: alert.kind, dueAt: alert.due_at,
      });
      const keys = alertKeys.get(alert.ticket_id);
      if (keys) keys.add(key);
      else alertKeys.set(alert.ticket_id, new Set([key]));
    }
  }
  return { pauses, alertKeys };
}

// Resolve the actor's current staff role and session from D1 before the empty
// and replay paths. The request's actor snapshot is not enough: a role change or
// a session revoked after sign-in must not let an old permission scan or replay.
async function currentStaff(ctx: Context): Promise<string | null> {
  if (ctx.scheduler) {
    const row = await statement(ctx, `SELECT 'admin' AS role FROM surf_company c
      JOIN users su ON su.id = 'system-scheduler'
      WHERE c.singleton = 1 AND c.company = ? AND c.run = ? AND ? > CAST(unixepoch('subsec') * 1000 AS INTEGER)`,
    ctx.company?.id ?? '', ctx.company?.run ?? '', ctx.scheduler.expiresAt).first<{ role: string }>();
    return row?.role ?? null;
  }
  const row = await statement(ctx, `SELECT u.role AS role FROM users u
    JOIN local_sessions s ON s.user_id = u.id
    WHERE ${activeActor} AND u.role IN ('agent','admin') AND s.token = ?
      AND s.expires_at > unixepoch() AND u.authz_version = ?`,
  ctx.actor.id, ctx.session, ctx.actor.authz_version).first<{ role: string }>();
  return row?.role ?? null;
}

// The current database role decides the cursor scope rather than the request's
// actor snapshot, so a role change cannot move the full-queue cursor by accident.
function scanCursorId(ctx: Context, role: string) {
  return role === 'admin' ? 'global' : `actor:${ctx.actor.id}`;
}

export async function scanTicketSlaAlerts(ctx: Context, options: SlaScanOptions = {}) {
  if (ctx.actor.role !== 'agent' && ctx.actor.role !== 'admin') return forbidden();
  const role = await currentStaff(ctx);
  if (role === null) return forbidden();
  const manual = options.manual === true;
  const now = options.now ?? new Date().toISOString();
  const limit = Math.min(Math.max(options.limit ?? 500, 1), 2000);
  const ticketId = options.ticketId ?? null;
  // The request input is the scan scope, not the wall-clock evaluation time.
  // Keeping it stable makes a retried operation id return its original receipt
  // instead of evaluating and acting on work that arrived after the first call.
  const scanInput = [ticketId];
  const replay = await replayed(ctx, 'sla.alert.scan', scanInput);
  if (replay) return { ...replay, evaluatedAt: now, alerts: [], skipped: [] };
  const cursorScope = ticketId === null ? scanCursorId(ctx, role) : null;
  const cursor = cursorScope === null ? null : await readScanCursor(ctx, cursorScope);
  const args: Value[] = [ctx.actor.id];
  const filters = [`${visibleTicket}`, `t.status IN ('open','pending')`];
  if (ticketId !== null) {
    filters.push('s.ticket_id = ?');
    args.push(ticketId);
  } else if (cursor !== null) {
    filters.push('(t.updated_at > ? OR (t.updated_at = ? AND s.ticket_id > ?))');
    args.push(cursor.updated_at, cursor.updated_at, cursor.ticket_id);
  }
  args.push(limit);
  const ticketRows = await rows<TicketSlaRow>(statement(ctx, `SELECT ${ticketSlaColumns} ${ticketSlaFrom(ctx)}
    WHERE ${filters.join(' AND ')}
    ORDER BY t.updated_at,s.ticket_id LIMIT ?`, ...args));
  if (ticketId !== null && ticketRows.length === 0) return missing();
  const nextCursor = cursor === null ? null : ticketRows.length === 0
    ? scanCursorStart
    : {
      updated_at: ticketRows[ticketRows.length - 1].ticket_updated_at,
      ticket_id: ticketRows[ticketRows.length - 1].ticket_id,
    };
  const runtime = await loadRuntime(ctx);
  const facts = await ticketFacts(ctx, ticketRows.map((row) => row.ticket_id));
  const candidates: SlaAlertCandidate[] = [];
  const skipped: Array<{ ticketId: string; code: string }> = [];
  for (const row of ticketRows) {
    try {
      const view = viewFrom(row, facts.pauses.get(row.ticket_id) ?? [], runtime, now);
      const raised = candidatesFor(view);
      for (const alert of raised) alert.id = alertId(alert);
      const existing = facts.alertKeys.get(row.ticket_id) ?? new Set<string>();
      candidates.push(...raised.filter((alert) => !existing.has(alertKey(alert))));
    } catch (error) {
      // One ticket with a future pause or corrupt snapshot must not stop the
      // whole scheduled scan. Operators can repair the listed ticket separately.
      if (error instanceof HttpError && error.status === 500) {
        skipped.push({ ticketId: row.ticket_id, code: error.code });
        continue;
      }
      throw error;
    }
  }
  if (candidates.length === 0 && !manual) {
    // A pure scheduler tick with no state transition writes no audit/outbox
    // rows. Explicit operator scans still commit one operation below.
    if (cursorScope !== null && cursor !== null && nextCursor !== null &&
      (cursor.updated_at !== nextCursor.updated_at || cursor.ticket_id !== nextCursor.ticket_id)) {
      await advanceScanCursor(ctx, cursorScope, cursor, nextCursor, now);
    }
    return {
      operationId: null,
      targetId: ticketId ?? 'sla:alerts',
      replay: false,
      evaluatedAt: now,
      alerts: [],
      skipped,
    };
  }
  const gateTicket = ticketId === null ? '' : `AND EXISTS (SELECT 1 FROM tickets t
    WHERE t.id = ? AND ${visibleTicket} AND ${staffTicket})`;
  const result = await commit(ctx, {
    action: 'sla.alert.scan',
    target: ticketId ?? 'sla:alerts',
    input: scanInput,
    gate: `SELECT 1 FROM ${actorSource(ctx)} WHERE ${activeActor} AND u.role IN ('agent','admin') ${gateTicket}`,
    gateArgs: ticketId === null ? [ctx.actor.id] : [ctx.actor.id, ticketId],
    detail: "json_object('candidates',?,'ticketId',?,'skipped',?)",
    detailArgs: [candidates.length, ticketId, skipped.length],
    write: (event, committedAt) => [
      ...(cursorScope !== null && cursor !== null && nextCursor !== null
        ? [scanCursorWrite(ctx, cursorScope, event, cursor, nextCursor, committedAt)]
        : []),
      ...candidates.flatMap((alert) => [
        statement(ctx, `INSERT OR IGNORE INTO ticket_sla_alerts
          (id,ticket_id,target,kind,due_at,created_at,group_id,escalation_group_id,remaining_minutes,overdue_minutes)
          SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
        alert.id, alert.ticketId, alert.target, alert.kind, alert.dueAt, committedAt,
        alert.groupId, alert.escalationGroupId, alert.remainingMinutes, alert.overdueMinutes, event),
        statement(ctx, `INSERT OR IGNORE INTO ticket_sla_events (ticket_id,kind,target,occurred_at,detail)
          SELECT a.ticket_id,?,a.target,a.created_at,json_object('alertId',a.id,'kind',?)
          FROM ticket_sla_alerts a WHERE a.id = ? AND ${committed}`,
        alert.kind === 'escalation' ? 'escalated' : 'alerted', alert.kind, alert.id, event),
      ]),
    ],
  });
  return { ...result, evaluatedAt: now, alerts: candidates, skipped };
}

// The scheduler sends {"automatic":true}; a UI button sends no body (or a body
// without the field), which keeps the operator's explicit scan auditable even
// when no alert candidates are found. Direct callers of scanTicketSlaAlerts use
// the safe automatic default unless they pass manual:true.
async function scanRequestOptions(ctx: Context) {
  if (!(ctx.request.headers.get('content-type') ?? '').includes('application/json')) {
    return { manual: true };
  }
  const body = await jsonInput(ctx.request, ['automatic']);
  if (body.automatic !== undefined && typeof body.automatic !== 'boolean') {
    invalid('自動実行の指定を確認してください。');
  }
  return { manual: body.automatic !== true };
}

export async function ticketSlaAlertScan(ctx: Context) {
  const options = await scanRequestOptions(ctx);
  return json(await scanTicketSlaAlerts(ctx, options));
}

export async function ticketSlaTicketAlertScan(ctx: Context, id: string) {
  const options = await scanRequestOptions(ctx);
  return json(await scanTicketSlaAlerts(ctx, { ...options, ticketId: id }));
}

export async function ticketSlaAlerts(ctx: Context, url: URL) {
  const ticketId = url.searchParams.get('ticketId');
  if (ticketId !== null && !uuid.test(ticketId)) return invalid('チケットIDを確認してください。');
  const state = choice(url.searchParams.get('state') ?? 'open', ['open', 'all'] as const);
  const records = await rows(statement(ctx, `SELECT a.id,a.ticket_id,a.target,a.kind,a.due_at,a.created_at,
    a.remaining_minutes,a.overdue_minutes,a.acknowledged_at,t.number,t.title,g.name AS group_name
    FROM ticket_sla_alerts a JOIN tickets t ON t.id = a.ticket_id
    JOIN support_groups g ON g.id = t.group_id JOIN users u ON ${activeActor}
    WHERE ${visibleTicket} AND (? IS NULL OR a.ticket_id = ?) AND (? = 'all' OR a.acknowledged_at IS NULL)
    ORDER BY a.created_at DESC,a.id DESC LIMIT 101`,
  ctx.actor.id, ticketId, ticketId, state));
  return json({ alerts: records.slice(0, 100), truncated: records.length > 100 });
}

const calendarStateSelect = `SELECT c.revision,c.business_days,c.start_time,c.end_time,c.holidays,
    c.year_end_closure,c.alert_lead_minutes,c.escalation_after_minutes,c.escalation_group_id,
    s.version AS state_version
    FROM sla_calendar_state s JOIN sla_calendar_revisions c ON c.revision = s.current_revision
    WHERE s.id = 1`;

async function loadSlaSettings(ctx: Context) {
  const current = await statement(ctx, calendarStateSelect).first<CalendarStateRow>();
  if (!current) throw new HttpError(500, 'SLA_CONFIG_MISSING', 'SLA 設定がありません。');
  const [policies, routes] = await Promise.all([
    rows<PolicyRow>(statement(ctx, `SELECT priority,first_response_minutes,resolution_minutes,
      policy_revision,active FROM sla_policies ORDER BY priority`)),
    rows<RouteRow>(statement(ctx, `SELECT r.category,r.group_id,g.name AS group_name,r.active,r.version
      FROM sla_category_routes r JOIN support_groups g ON g.id = r.group_id
      ORDER BY r.category`)),
  ]);
  return {
    settings: {
      revision: current.revision,
      version: current.state_version,
      business_days: JSON.parse(current.business_days) as number[],
      start: current.start_time,
      end: current.end_time,
      holidays: JSON.parse(current.holidays) as string[],
      year_end_closure: Boolean(current.year_end_closure),
      alert_lead_minutes: current.alert_lead_minutes,
      escalation_after_minutes: current.escalation_after_minutes,
      escalation_group_id: current.escalation_group_id,
    },
    policies: policies.map((policy) => ({
      priority: policy.priority,
      first_response_minutes: policy.first_response_minutes,
      resolution_minutes: policy.resolution_minutes,
      policy_revision: policy.policy_revision,
      active: Boolean(policy.active),
    })),
    routes: routes.map((route) => ({
      category: route.category,
      group_id: route.group_id,
      group_name: route.group_name,
      active: Boolean(route.active),
      version: route.version,
    })),
  };
}

export async function ticketSlaSettingsRead(ctx: Context) {
  return json(await loadSlaSettings(ctx));
}

function integerArray(value: unknown, label: string): readonly number[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'number')) {
    return invalid(`${label}は数値の配列で指定してください。`);
  }
  return value as number[];
}

function stringArray(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    return invalid(`${label}は文字列の配列で指定してください。`);
  }
  return value as string[];
}

function flag(value: unknown, label: string): number {
  if (value === true || value === 1) return 1;
  if (value === false || value === 0) return 0;
  return invalid(`${label}は true/false で指定してください。`);
}

function booleanFlag(value: unknown, label: string): boolean {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  return invalid(`${label}は true/false で指定してください。`);
}

async function activeGroup(ctx: Context, groupId: string): Promise<boolean> {
  const row = await statement(ctx, `SELECT 1 FROM support_groups g JOIN users u ON ${activeActor}
    WHERE g.id = ? AND g.active = 1`, ctx.actor.id, groupId).first();
  return row !== null;
}

export async function ticketSlaSettingsUpdate(ctx: Context) {
  if (ctx.actor.role !== 'admin') return forbidden();
  const body = await jsonInput(ctx.request, [...settingsKeys]);
  const current = await statement(ctx, calendarStateSelect).first<CalendarStateRow>();
  if (!current) throw new HttpError(500, 'SLA_CONFIG_MISSING', 'SLA 設定がありません。');
  const version = body.version === undefined
    ? current.state_version : integer(body.version, 1, 2_147_483_647);
  const businessDays = body.businessDays === undefined
    ? JSON.parse(current.business_days) as number[]
    : integerArray(body.businessDays, '営業曜日');
  const holidays = body.holidays === undefined
    ? JSON.parse(current.holidays) as string[]
    : stringArray(body.holidays, '休日');
  const closureValue = body.yearEndClosure ?? body.year_end_closure;
  const yearEndClosure = closureValue === undefined
    ? Boolean(current.year_end_closure)
    : booleanFlag(closureValue, '年末年始の自動休日');
  const start = body.start === undefined ? current.start_time : body.start;
  const end = body.end === undefined ? current.end_time : body.end;
  const alertLeadMinutes = body.alertLeadMinutes === undefined
    ? current.alert_lead_minutes : integer(body.alertLeadMinutes, 0, 525_600);
  const escalationAfterMinutes = body.escalationAfterMinutes === undefined
    ? current.escalation_after_minutes : integer(body.escalationAfterMinutes, 0, 525_600);
  const escalationGroupId = body.escalationGroupId === undefined
    ? current.escalation_group_id
    : body.escalationGroupId === null ? null : field(body.escalationGroupId, 'エスカレーション先', 80);
  let calendar: BusinessCalendar;
  try {
    calendar = createBusinessCalendar({
      businessDays,
      start: start as string,
      end: end as string,
      holidays,
      yearEndClosure,
    });
  } catch (error) {
    if (error instanceof SlaConfigError) return invalid(error.message);
    throw error;
  }
  if (escalationGroupId !== null && !await activeGroup(ctx, escalationGroupId)) {
    return invalid('有効なエスカレーション先グループを指定してください。');
  }
  const nextRevision = current.revision + 1;
  const businessJson = JSON.stringify([...calendar.businessDays]);
  const holidaysJson = JSON.stringify([...calendar.holidays].sort());
  const startText = start as string;
  const endText = end as string;
  const closureFlag = yearEndClosure ? 1 : 0;
  const result = await commit(ctx, {
    action: 'sla.settings.update',
    target: 'sla:calendar',
    input: [version, businessJson, calendar.startMinute, calendar.endMinute, holidaysJson, closureFlag,
      alertLeadMinutes, escalationAfterMinutes, escalationGroupId],
    gate: `SELECT 1 FROM users u JOIN sla_calendar_state s ON s.id = 1
      WHERE ${activeActor} AND u.role = 'admin' AND s.version = ? AND s.current_revision = ?
      AND NOT EXISTS (SELECT 1 FROM sla_calendar_revisions WHERE revision = ?)`,
    gateArgs: [ctx.actor.id, version, current.revision, nextRevision],
    detail: `json_object('fromRevision',?,'revision',?,'businessDays',?,'start',?,'end',?,
      'holidays',?,'yearEndClosure',?,'alertLeadMinutes',?,'escalationAfterMinutes',?,'escalationGroupId',?)`,
    detailArgs: [current.revision, nextRevision, businessJson, String(calendar.startMinute),
      String(calendar.endMinute), holidaysJson, closureFlag, alertLeadMinutes, escalationAfterMinutes,
      escalationGroupId],
    write: (event, now) => [
      statement(ctx, `INSERT INTO sla_calendar_revisions
        (revision,business_days,start_time,end_time,holidays,year_end_closure,alert_lead_minutes,
         escalation_after_minutes,escalation_group_id,created_at,created_by)
        SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
      nextRevision, businessJson, startText, endText, holidaysJson, closureFlag, alertLeadMinutes,
      escalationAfterMinutes, escalationGroupId, now, ctx.actor.id, event),
      statement(ctx, `UPDATE sla_calendar_state SET current_revision = ?,version = version + 1,
        updated_at = ?,updated_by = ? WHERE id = 1 AND ${committed}`,
      nextRevision, now, ctx.actor.id, event),
    ],
  });
  return json({ ...result, ...await loadSlaSettings(ctx) });
}

export async function ticketSlaPolicyUpdate(ctx: Context, priorityValue: string | number) {
  if (ctx.actor.role !== 'admin') return forbidden();
  const priority = typeof priorityValue === 'number' ? priorityValue : Number(priorityValue);
  if (!Number.isSafeInteger(priority) || priority < 1 || priority > 999) {
    return invalid('優先度を確認してください。');
  }
  const body = await jsonInput(ctx.request, ['version', 'firstResponseMinutes', 'resolutionMinutes', 'active']);
  const current = await statement(ctx, `SELECT priority,first_response_minutes,resolution_minutes,
    policy_revision,active FROM sla_policies WHERE priority = ?`, priority).first<PolicyRow>();
  if (!current) return missing();
  const version = body.version === undefined
    ? current.policy_revision : integer(body.version, 1, 2_147_483_647);
  const firstResponseMinutes = body.firstResponseMinutes === undefined
    ? current.first_response_minutes : integer(body.firstResponseMinutes, 1, 525_600);
  const resolutionMinutes = body.resolutionMinutes === undefined
    ? current.resolution_minutes : integer(body.resolutionMinutes, 1, 525_600);
  const active = body.active === undefined ? current.active : flag(body.active, '有効');
  const result = await commit(ctx, {
    action: 'sla.policy.update',
    target: `sla:priority:${priority}`,
    input: [priority, version, firstResponseMinutes, resolutionMinutes, active],
    gate: `SELECT 1 FROM users u JOIN sla_policies p ON p.priority = ?
      WHERE ${activeActor} AND u.role = 'admin' AND p.policy_revision = ?`,
    gateArgs: [priority, ctx.actor.id, version],
    detail: `json_object('priority',?,'from',json_object('firstResponseMinutes',?,'resolutionMinutes',?,'active',?),
      'to',json_object('firstResponseMinutes',?,'resolutionMinutes',?,'active',?))`,
    detailArgs: [priority, current.first_response_minutes, current.resolution_minutes, current.active,
      firstResponseMinutes, resolutionMinutes, active],
    write: (event, now) => [statement(ctx, `UPDATE sla_policies SET first_response_minutes = ?,
      resolution_minutes = ?,active = ?,policy_revision = policy_revision + 1,updated_at = ?,updated_by = ?
      WHERE priority = ? AND ${committed}`,
    firstResponseMinutes, resolutionMinutes, active, now, ctx.actor.id, priority, event)],
  });
  return json({ ...result, ...await loadSlaSettings(ctx) });
}

export async function ticketSlaRouteUpdate(ctx: Context, categoryValue: string) {
  if (ctx.actor.role !== 'admin') return forbidden();
  const category = choice(categoryValue, categories);
  const body = await jsonInput(ctx.request, ['version', 'groupId', 'active']);
  const current = await statement(ctx, `SELECT category,group_id,active,version
    FROM sla_category_routes WHERE category = ?`, category).first<RouteRow>();
  if (!current) return missing();
  const version = body.version === undefined
    ? current.version : integer(body.version, 1, 2_147_483_647);
  const groupId = body.groupId === undefined ? current.group_id : field(body.groupId, '担当グループ', 80);
  const active = body.active === undefined ? current.active : flag(body.active, '有効');
  if (!await activeGroup(ctx, groupId)) return invalid('有効な担当グループを指定してください。');
  const result = await commit(ctx, {
    action: 'sla.route.update',
    target: `sla:route:${category}`,
    input: [category, version, groupId, active],
    gate: `SELECT 1 FROM users u JOIN sla_category_routes r ON r.category = ?
      WHERE ${activeActor} AND u.role = 'admin' AND r.version = ?
      AND EXISTS (SELECT 1 FROM support_groups g WHERE g.id = ? AND g.active = 1)`,
    gateArgs: [category, ctx.actor.id, version, groupId],
    detail: `json_object('category',?,'fromGroup',?,'group',?,'fromActive',?,'active',?)`,
    detailArgs: [category, current.group_id, groupId, current.active, active],
    write: (event, now) => [statement(ctx, `UPDATE sla_category_routes SET group_id = ?,active = ?,
      version = version + 1,updated_at = ?,updated_by = ? WHERE category = ? AND ${committed}`,
    groupId, active, now, ctx.actor.id, category, event)],
  });
  return json({ ...result, ...await loadSlaSettings(ctx) });
}

export async function ticketCategoryRouteRead(ctx: Context, categoryValue: string) {
  const category = choice(categoryValue, categories);
  const route = await statement(ctx, `SELECT r.category,r.group_id,g.name AS group_name,r.active,r.version
    FROM sla_category_routes r JOIN support_groups g ON g.id = r.group_id
    JOIN users u ON ${activeActor} WHERE r.category = ?`, ctx.actor.id, category).first<RouteRow>();
  if (!route) return missing();
  return json({
    route: {
      category: route.category,
      group_id: route.group_id,
      group_name: route.group_name,
      active: Boolean(route.active),
      version: route.version,
    },
  });
}

export async function routeTicketByCategory(ctx: Context, id: string) {
  const current = await statement(ctx, `SELECT t.id,t.version,t.group_id,t.category,t.assignee_id,t.routing_source,
    EXISTS (SELECT 1 FROM catalog_requests r WHERE r.ticket_id = t.id) AS catalog_managed,
    ${staffTicket} AS can_manage,r.group_id AS route_group_id,r.version AS route_version,r.active AS route_active
    FROM tickets t JOIN users u ON ${activeActor}
    LEFT JOIN sla_category_routes r ON r.category = t.category
    WHERE t.id = ? AND ${visibleTicket}`, ctx.actor.id, id).first<RouteTicketRow>();
  if (!current) return missing();
  if (!current.can_manage) return forbidden();
  if (current.catalog_managed || current.routing_source === 'catalog') {
    return json({
      routed: false,
      reason: 'catalog_destination',
      groupId: current.group_id,
      routingSource: current.routing_source,
    });
  }
  if (current.route_group_id === null || current.route_active !== 1) {
    throw new HttpError(409, 'ROUTE_UNAVAILABLE', 'このカテゴリのルーティング先が設定されていません。');
  }
  if (current.route_group_id === current.group_id) {
    return json({
      routed: false,
      reason: 'already_routed',
      groupId: current.group_id,
      routingSource: current.routing_source,
    });
  }
  const result = await commit(ctx, {
    action: 'ticket.route',
    target: id,
    input: [id, current.version, current.route_group_id, current.route_version, current.category],
    gate: `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
      JOIN sla_category_routes r ON r.category = t.category AND r.active = 1
      WHERE t.id = ? AND t.version = ? AND ${staffTicket}
      AND t.routing_source != 'catalog'
      AND NOT EXISTS (SELECT 1 FROM catalog_requests req WHERE req.ticket_id = t.id)
      AND r.group_id = ? AND r.version = ?
      AND EXISTS (SELECT 1 FROM support_groups g WHERE g.id = r.group_id AND g.active = 1)`,
    gateArgs: [ctx.actor.id, id, current.version, current.route_group_id, current.route_version],
    detail: `json_object('category',?,'fromGroup',?,'group',?,'routingSource','category','routeVersion',?)`,
    detailArgs: [current.category, current.group_id, current.route_group_id, current.route_version],
    write: (event, now) => [statement(ctx, `UPDATE tickets SET group_id = ?,routing_source = 'category',
      assignee_id = CASE WHEN assignee_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM memberships m WHERE m.user_id = tickets.assignee_id AND m.group_id = ?
      ) THEN NULL ELSE assignee_id END,
      updated_at = ?,version = version + 1
      WHERE id = ? AND ${committed}`,
    current.route_group_id, current.route_group_id, now, id, event)],
  });
  return json({
    ...result,
    routed: true,
    fromGroupId: current.group_id,
    groupId: current.route_group_id,
  });
}
