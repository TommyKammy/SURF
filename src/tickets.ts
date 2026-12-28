import { ticketParticipant } from './company.js';
import { replyStatements } from './ticket-reply-write.js';
import { relatedTickets, staffedTeam } from './ticket-transfer.js';
import { inbound, channelThreads } from './channel-demo.js';
import { loanDetail, loanGate } from './equipment-loans.js';
import { deviceGate, deviceJob } from './device-work.js';
import { contractJob, contractWorkRecords, contractorEnabled } from './contractor-work.js';
import { completionGate, completionInfo } from './incident-closure.js';
import { queueGuidance } from './incident-guidance.js';
import { auditIntakeSnapshot, classificationPath, intakeFields, readIntake, ticketIntakeJsonSql } from './incident-intake.js';
import { changeIncident, incidentLevels, incidentStates, incidentStatus, startIncident } from './incident-workflow.js';
import { followupColumn, followupEvidence } from './assist-followup.js';
import { hasPolicyGrant, policyReplyIntake } from './policy-auto-reply.js';
import { eligible as policyEligible } from './policy-access.js';
import { currentArticle } from './policy-reply.js';
import { validLinks } from './article-policy-links.js';
import { policyQuestionColumn } from './assist-policy-question.js';
import { dialogueColumn } from './assist-dialog.js';
import { replyIntake } from './assist-reply-policy.js';
import { routingIntake } from './assist-policy.js';
import { providers } from './assist-common.js';
import { permitted, policySend } from './assist-regulations.js';
import { assignedIntake, claimedIntake, assistAfterAssignment, assistAfterCreate, assistApproval, assistIntake, reviewStatement } from './assist.js';
import { automationFor, automationStatements } from './automation.js';
import { catalogAssignment, equipmentGate, taskResolutionBlock, taskResolutionGate, ticketTaskDetail } from './fulfillment.js';
import { templateReadable, templateUseStatement } from './reply-templates.js';
import { categories, previousStatuses, statuses } from './domain.js';
import { choice, conflict, deniedTarget, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import type { Env } from './identity.js';
import { activeActor, commit, committed, replayed, rows, staffTicket, statement, visibleArticle, visibleTicket, visibleTicketAs, type Context, type Value } from './store.js';
import type { SlaTargetResult } from './sla-calendar.js';
import { businessHorizons, readTicketSlaBatch, slaDueBasis, storeSlaDue, type TicketSlaView } from './ticket-sla.js';
import { ticketOutageDetail } from './outages.js';
import { ticketScheduleColumns } from './schedules.js';
import { absentUntilColumn, ticketAbsenceColumn } from './absences.js';
import { ticketSurveyColumns } from './surveys.js';

const kinds = ['incident', 'request'] as const;
const queues = ['all', 'mine', 'group', 'unassigned'] as const;
const conversationPageSize = 20;
const listPageSize = 100;
const dueTargets = ['first_response', 'resolution', 'any'] as const;
const dueStates = [
  'running', 'paused', 'overdue', 'due_soon', 'met', 'missed', 'open', 'completed',
] as const;
const dueOpenStates = new Set(['running', 'paused', 'overdue', 'due_soon', 'open']);
const dueCompletedStates = new Set(['met', 'missed', 'completed']);
const terminalTicketStatuses = new Set(['resolved', 'closed']);
const isTerminalTicket = (status: unknown) => terminalTicketStatuses.has(String(status));
const dueScanBatch = 500;
const summaryBatch = 90;
// A merge target is only named when the current actor can still read it under
// the same ticket rule as any other ticket. The source row itself remains
// visible, and merged tells that viewer it was merged without naming the
// destination.
const mergedVisible = visibleTicketAs('merged');
const summary = (ctx:Context) => `t.id, t.number, t.kind, t.title, t.status, t.category, t.priority, t.updated_at,
  ${ctx.company ? '(SELECT state FROM surf_incidents WHERE ticket_id=t.id) AS incident_state,' : ''}
  ${ctx.company && ctx.actor.role === 'requester' ? '1 AS requester_view,' : ''}
  g.name AS group_name, assigned.name AS assignee,
  CASE WHEN ${mergedVisible} THEN t.merged_into_id END AS merged_into_id,
  CASE WHEN ${mergedVisible} THEN merged.number END AS merged_into_number,
  CASE WHEN t.merged_into_id IS NOT NULL THEN 1 ELSE 0 END AS merged_state,
  COALESCE((SELECT json_group_array(json_object('id',l.id,'name',l.name,'color',l.color))
    FROM (SELECT l2.id,l2.name,l2.color FROM ticket_label_links tl
      JOIN ticket_labels l2 ON l2.id = tl.label_id WHERE tl.ticket_id = t.id ORDER BY l2.name,l2.id) l),'[]') AS labels_json`;
const ticketJoins = `FROM tickets t JOIN support_groups g ON g.id = t.group_id
  LEFT JOIN users assigned ON assigned.id = t.assignee_id
  LEFT JOIN tickets merged ON merged.id = t.merged_into_id JOIN users u ON ${activeActor}`;

interface ListRow extends Record<string, unknown> {
  labels_json: string;
  merged_into_id: string | null;
  merged_into_number: number | null;
  merged_state: number;
}

export interface TicketRecord extends Record<string, unknown> {
  labels: unknown[];
  merged: boolean;
  merged_into: { id: string; number: number | null } | null;
}

function decorated(ticket: ListRow | Record<string, unknown>): TicketRecord {
  const { labels_json, merged_into_number, merged_into_id, merged_state, ...rest } = ticket as ListRow;
  let labels: unknown[] = [];
  try {
    labels = JSON.parse(labels_json ?? '[]') as unknown[];
  } catch {
    labels = [];
  }
  return {
    ...rest,
    labels,
    merged: Boolean(merged_state),
    merged_into: merged_into_id
      ? { id: merged_into_id, number: merged_into_number ?? null }
      : null,
  };
}

async function groupAllowed(ctx: Context, groupId: string) {
  const found = await statement(ctx, `SELECT 1 FROM support_groups g JOIN users u ON ${activeActor}
    WHERE g.id = ? AND g.active = 1 AND (u.role = 'admin' OR (u.role = 'agent' AND EXISTS (
      SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = g.id)))`,
  ctx.actor.id, groupId).first();
  if (!found) forbidden();
}

function textChoices<T extends string>(value: string | null, allowed: readonly T[], label: string): T[] {
  if (value === null || value.trim() === '') return [];
  const result: T[] = [];
  for (const item of value.split(',').map((entry) => entry.trim()).filter(Boolean)) {
    const parsed = choice(item, allowed);
    if (!result.includes(parsed)) result.push(parsed);
  }
  if (result.length === 0) invalid(`${label}を確認してください。`);
  return result;
}

function priorityValues(value: string | null): number[] {
  if (value === null || value.trim() === '') return [];
  const result: number[] = [];
  for (const item of value.split(',').map((entry) => entry.trim()).filter(Boolean)) {
    if (!/^\d{1,3}$/.test(item)) return invalid('優先度を確認してください。');
    const priority = Number(item);
    if (priority < 1 || priority > 999) return invalid('優先度を確認してください。');
    if (!result.includes(priority)) result.push(priority);
  }
  if (result.length === 0 || result.length > 10) return invalid('優先度を確認してください。');
  return result;
}

function minuteValue(value: string | null): number | null {
  if (value === null || value.trim() === '') return null;
  if (!/^\d{1,6}$/.test(value.trim())) return invalid('期限までの分数を確認してください。');
  const minutes = Number(value);
  if (minutes < 0 || minutes > 525_600) return invalid('期限までの分数を確認してください。');
  return minutes;
}

// Keep the cursor key independent of detail-only parameters, the same way the
// browser cache canonicalizes list filters. A cursor can only continue the
// exact filter set that produced it.
function listFilterKey(url: URL) {
  return [...url.searchParams.entries()]
    .filter(([key]) => !['cursor', 'id', 'new', 'cite'].includes(key))
    .sort((left, right) => {
      if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
      if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
      return 0;
    })
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
}

// List cursors are signed, not just encoded. The session token is the HMAC
// key and never appears in the payload, response or URL. The signed payload
// still names the viewer, authorization generation, exact canonical filter and
// keyset position so a token cannot be replayed by another session or after a
// permission change. Due pages also pin the initial SLA evaluation instant so
// a pending ticket's projected deadline cannot move between pages.
interface ListCursor {
  v: 2;
  kind: 'updated' | 'due';
  user: string;
  authz: number;
  filter: string;
  at: string;
  number: number;
  asOf: string | null;
  nonce: string;
}

const listCursorVersion = 2;
const listCursorContext = 'surf-ticket-list-cursor-v2';
const listCursorMaxBytes = 8192;
const listCursorFilterMax = 4096;

function listCursorKey(secret: string) {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new HttpError(500, 'LIST_CURSOR_KEY_MISSING',
      'ローカル一覧カーソルの鍵が設定されていません。');
  }
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

function cursorTimestamp(value: unknown) {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 &&
    Number.isFinite(Date.parse(value));
}

function listCursor(value: unknown): ListCursor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.v !== listCursorVersion || (row.kind !== 'updated' && row.kind !== 'due') ||
    typeof row.user !== 'string' || row.user.length === 0 || row.user.length > 80 ||
    typeof row.authz !== 'number' || !Number.isSafeInteger(row.authz) || row.authz < 1 ||
    typeof row.filter !== 'string' || row.filter.length > listCursorFilterMax ||
    !cursorTimestamp(row.at) ||
    typeof row.number !== 'number' || !Number.isSafeInteger(row.number) || row.number < 1 ||
    typeof row.nonce !== 'string' || row.nonce.length < 16 || row.nonce.length > 64 ||
    (row.kind === 'due' ? !cursorTimestamp(row.asOf) : row.asOf !== null)) {
    return null;
  }
  return row as unknown as ListCursor;
}

function listCursorBytes(value: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(base64 + '==='.slice((base64.length + 3) % 4));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

async function encodeListCursor(ctx: Context, filter: string, kind: ListCursor['kind'],
  at: string, number: number, asOf: string | null) {
  const payload: ListCursor = {
    v: listCursorVersion, kind, user: ctx.actor.id, authz: ctx.actor.authz_version,
    filter, at, number, asOf, nonce: crypto.randomUUID(),
  };
  const encoded = base64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign('HMAC', await listCursorKey(ctx.session),
    new TextEncoder().encode(`${listCursorContext}.${encoded}`));
  return `${encoded}.${base64Url(new Uint8Array(signature))}`;
}

async function decodeListCursor(ctx: Context, filter: string, value: string) {
  if (value.length > listCursorMaxBytes) return invalid('一覧の続きを取得できません。');
  const separator = value.lastIndexOf('.');
  if (separator <= 0 || separator === value.length - 1) {
    return invalid('一覧の続きを取得できません。');
  }
  const encoded = value.slice(0, separator);
  const signature = listCursorBytes(value.slice(separator + 1));
  const bytes = listCursorBytes(encoded);
  if (!bytes || !signature || signature.length !== 32) {
    return invalid('一覧の続きを取得できません。');
  }
  let verified = false;
  try {
    verified = await crypto.subtle.verify('HMAC', await listCursorKey(ctx.session), signature,
      new TextEncoder().encode(`${listCursorContext}.${encoded}`));
  } catch {
    return invalid('一覧の続きを取得できません。');
  }
  if (!verified) return invalid('一覧の続きを取得できません。');
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return invalid('一覧の続きを取得できません。');
  }
  const cursor = listCursor(parsed);
  if (!cursor || cursor.user !== ctx.actor.id || cursor.authz !== ctx.actor.authz_version ||
    cursor.filter !== filter) {
    return invalid('一覧の続きを取得できません。');
  }
  return cursor;
}

type DueTarget = typeof dueTargets[number];
type DueState = typeof dueStates[number];

interface DuePick {
  target: 'first_response' | 'resolution';
  value: SlaTargetResult;
}

// 'any' means the nearest unfinished target. When both targets are already
// complete, the earlier final deadline is used so the ordering remains
// deterministic. A resolved or closed ticket has no active work left: only a
// completed resolution target may represent its deadline, and an unanswered
// first response is never evaluated as an active/overdue target.
function pickDue(view: TicketSlaView, target: DueTarget, terminal = false): DuePick | null {
  const first: DuePick = { target: 'first_response', value: view.firstResponse };
  const resolution: DuePick = { target: 'resolution', value: view.resolution };
  if (terminal) {
    if (target === 'first_response') return first.value.completedAt === null ? null : first;
    return resolution.value.completedAt === null ? null : resolution;
  }
  if (target === 'first_response') return first;
  if (target === 'resolution' || first.value.status === 'not_applicable') return resolution;
  const open = [first, resolution].filter((entry) => entry.value.completedAt === null);
  const candidates = open.length ? open : [first, resolution];
  return candidates.reduce((best, entry) => entry.value.dueAt < best.value.dueAt ? entry : best);
}

function dueMatches(view: TicketSlaView, pick: DuePick | null, states: readonly DueState[],
  within: number | null) {
  if (!pick) return false;
  const value = pick.value;
  if (value.status === 'not_applicable') return false;
  if (states.length > 0) {
    const matched = states.some((state) => {
      switch (state) {
        case 'open': return value.completedAt === null;
        case 'completed': return value.completedAt !== null;
        case 'paused': return value.completedAt === null && view.paused;
        case 'due_soon':
          return value.completedAt === null && !view.paused && value.status === 'running' &&
            value.remainingMinutes <= view.alertLeadMinutes;
        default: return value.status === state;
      }
    });
    if (!matched) return false;
  } else if (value.completedAt !== null) {
    // A deadline list is an action list by default. Response targets disappear
    // after the first public staff reply and resolution targets after closing.
    return false;
  }
  if (within !== null && (value.completedAt !== null || value.remainingMinutes > within)) {
    return false;
  }
  return true;
}

function dueMeta(pick: DuePick, view: TicketSlaView) {
  const value = pick.value;
  return {
    target: pick.target,
    dueAt: value.dueAt,
    status: value.status,
    remainingMinutes: value.remainingMinutes,
    overdueMinutes: value.overdueMinutes,
    completedAt: value.completedAt,
    // Business minutes, so the list can draw how much of the target is used
    // without repeating the calendar arithmetic in the browser.
    targetMinutes: value.targetMinutes,
    usedMinutes: value.usedMinutes,
    paused: view.paused,
    soon: value.completedAt === null && !view.paused && value.status === 'running' &&
      value.remainingMinutes <= view.alertLeadMinutes,
  };
}

// Attach the nearest unfinished deadline to rows already chosen by another
// order (the updated list). It reads the SLA facts for one page only. A
// resolved or closed ticket is terminal work: its open response target must
// never draw an active overdue badge, so terminal rows show the resolution
// result when it completed instead.
async function attachDue(ctx: Context, tickets: TicketRecord[]) {
  const views = await readTicketSlaBatch(ctx, tickets.map((ticket) => String(ticket.id)));
  for (const ticket of tickets) {
    const view = views.get(String(ticket.id));
    if (!view) continue;
    try {
      const pick = pickDue(view, 'any', isTerminalTicket(ticket.status));
      if (!pick) continue;
      ticket.due = dueMeta(pick, view);
    } catch {
      // A ticket whose SLA facts cannot be evaluated simply has no deadline cell.
    }
  }
}

async function summariesByIds(ctx: Context, ids: readonly string[]) {
  const result = new Map<string, TicketRecord>();
  for (let offset = 0; offset < ids.length; offset += summaryBatch) {
    const batch = ids.slice(offset, offset + summaryBatch);
    const marks = batch.map(() => '?').join(',');
    const found = await rows<ListRow>(statement(ctx, `SELECT ${summary(ctx)} ${ticketJoins}
      WHERE t.id IN (${marks}) AND ${visibleTicket}`, ctx.actor.id, ...batch));
    for (const row of found) result.set(String(row.id), decorated(row));
  }
  return result;
}

interface DueTicketRow extends Record<string, unknown> {
  id: string;
  number: number;
  status: string;
  updated_at: string;
}

// Scan the whole authorized, filtered set in bounded batches. A due order
// cannot be produced by a single LIMIT because the deadline is business-time
// based, but every batch is still a keyset page and the pause lookup that
// follows is grouped by ID rather than one query per ticket.
async function scanDueCandidates<T extends DueTicketRow>(ctx: Context, where: string[], args: Value[],
  columns = 't.id,t.number,t.updated_at', joins = '', columnArgs: Value[] = []) {
  // A ticket updated during the scan moves ahead of the key and is read again.
  const candidates = new Map<string, T>();
  let last: T | null = null;
  for (;;) {
    const batchWhere = [...where];
    const batchArgs = [...args];
    if (last !== null) {
      batchWhere.push('(t.updated_at > ? OR (t.updated_at = ? AND t.number > ?))');
      batchArgs.push(last.updated_at, last.updated_at, last.number);
    }
    batchArgs.push(dueScanBatch);
    const batch = await rows<T>(statement(ctx, `SELECT ${columns}
      FROM tickets t JOIN users u ON ${activeActor}
      JOIN ticket_sla s ON s.ticket_id = t.id ${joins}
      WHERE ${batchWhere.join(' AND ')}
      ORDER BY t.updated_at,t.number LIMIT ?`, ...columnArgs, ...batchArgs));
    for (const row of batch) candidates.set(row.id, row);
    if (batch.length < dueScanBatch) break;
    last = batch[batch.length - 1];
  }
  return [...candidates.values()];
}

function openOnly(states: readonly DueState[], within: number | null) {
  return within !== null || states.length === 0 || states.every((state) => dueOpenStates.has(state));
}

// Stored deadlines (migration 0033) as lower bounds. For an open target the
// deadline the evaluation reports is never earlier than the stored one: a
// pause, the only input the stored row may lack, only moves it later. With no
// open pause the two are equal. A bound is trusted only when the stored row
// is current and every fact lies between creation and asOf (an earlier list
// page's instant). A later fact moves the evaluation instant, and an earlier
// one cannot be evaluated; such rows get '' and are always evaluated in full,
// like times not in the form SURF writes, which SQLite and JavaScript may read
// differently.
const isoAt = (column: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${column})`;
const isoForm = (column: string) => `(${column} = ${isoAt(column)} OR ${column} = strftime('%Y-%m-%dT%H:%M:%SZ', ${column}))`;
const isoBetween = (column: string) => `(${isoForm(column)}
  AND ${isoAt(column)} BETWEEN ${isoAt('t.created_at')} AND ?)`;
const dueTrusted = `(d.ticket_id IS NOT NULL AND ${isoForm('t.created_at')} AND ${isoAt('t.created_at')} <= ?
  AND (s.first_response_at IS NULL OR ${isoBetween('s.first_response_at')})
  AND (s.resolved_at IS NULL OR ${isoBetween('s.resolved_at')})
  AND NOT EXISTS (SELECT 1 FROM ticket_sla_pauses q WHERE q.ticket_id = s.ticket_id AND NOT COALESCE(
    ${isoBetween('q.started_at')} AND (q.ended_at IS NULL OR ${isoBetween('q.ended_at')}), 0))) IS 1`;
const dueTrustedArgs = (asOf: string) => [asOf, asOf, asOf, asOf, asOf];
const dueJoin = `LEFT JOIN ticket_sla_due d ON d.ticket_id = s.ticket_id AND d.basis = ${slaDueBasis}`;
const boundColumns = `d.ticket_id IS NOT NULL AS stored, s.calendar_revision,
  d.first_response_due_at AS fr_due, d.resolution_due_at AS res_due,
  (s.first_response_at IS NULL AND s.first_response_waived=0) AS fr_open, s.resolved_at IS NULL AS res_open,
  (SELECT ${isoAt('q.started_at')} FROM ticket_sla_pauses q WHERE q.ticket_id = s.ticket_id AND q.ended_at IS NULL)
    AS pause_start,
  ${dueTrusted} AS safe`;

interface Bounded extends DueTicketRow {
  stored: number;
  calendar_revision: number;
  fr_due: string | null;
  res_due: string | null;
  fr_open: number;
  res_open: number;
  pause_start: string | null;
  safe: number;
  lb: string;
}

function lowerBound(row: Bounded, target: DueTarget) {
  if (!row.safe) return '';
  const first = row.fr_open ? row.fr_due : null;
  const resolution = row.res_open ? row.res_due : null;
  const value = target === 'first_response' ? first : target === 'resolution' ? resolution
    : first !== null && resolution !== null ? (resolution < first ? resolution : first) : first ?? resolution;
  return value ?? '';
}

// The open target's deadline has passed at asOf, by its stored deadline: while
// paused, a deadline after the pause began has moved past asOf.
function lateByBound(row: Bounded, asOf: string) {
  const late = (due: string | null, open: number) => Boolean(open) && due !== null && due < asOf &&
    (row.pause_start === null || due <= row.pause_start);
  return Boolean(row.safe) && (late(row.fr_due, row.fr_open) || late(row.res_due, row.res_open));
}

// The candidates with a lower bound each (all '' when the list may hold
// completed targets). Missing or stale stored rows are computed first.
async function boundedCandidates<T extends DueTicketRow>(ctx: Context, where: string[], args: Value[],
  target: DueTarget, open: boolean, asOf: string, columns = 't.id,t.number,t.updated_at') {
  if (!open) {
    return (await scanDueCandidates<T>(ctx, where, args, columns))
      .map((row) => ({ ...row, safe: 0, pause_start: null, lb: '' }) as unknown as T & Bounded);
  }
  const scan = () => scanDueCandidates<T & Bounded>(ctx, where, args, `${columns},${boundColumns}`, dueJoin,
    dueTrustedArgs(asOf));
  let candidates = await scan();
  const missing = candidates.filter((row) => !row.stored).map((row) => row.id);
  if (missing.length && await storeSlaDue(ctx, missing) > 0) candidates = await scan();
  for (const row of candidates) row.lb = lowerBound(row, target);
  return candidates;
}

const unevaluatedDueAt = '9999-12-31T23:59:59.999Z';
type Ordered<T> = T & { dueAt: string; due: ReturnType<typeof dueMeta> | null };

const byDue = (left: { dueAt: string; number: unknown }, right: { dueAt: string; number: unknown }) =>
  left.dueAt !== right.dueAt ? (left.dueAt < right.dueAt ? -1 : 1) : Number(left.number) - Number(right.number);

// Evaluate candidates in lower-bound order, in growing batches, until
// `settled` says the unevaluated rest cannot change the result. Returns the
// accepted entries in deadline order and the rest, still in bound order.
async function evaluateByBound<T extends Bounded>(ctx: Context, candidates: T[], asOf: string,
  accept: (view: TicketSlaView, row: T) => DuePick | null,
  settled: (entries: Ordered<T>[], rest: T[]) => boolean,
  acceptUnevaluated: ((row: T) => boolean) | null = null) {
  candidates.sort((left, right) => left.lb !== right.lb ? (left.lb < right.lb ? -1 : 1)
    : Number(left.number) - Number(right.number));
  const entries: Ordered<T>[] = [];
  let offset = 0;
  for (let size = 100; offset < candidates.length; size *= 2) {
    const batch = candidates.slice(offset, offset + size);
    offset += batch.length;
    const views = await readTicketSlaBatch(ctx, batch.map((row) => row.id), asOf);
    for (const row of batch) {
      const view = views.get(row.id);
      if (view === undefined) continue;
      if (view === null) {
        if (acceptUnevaluated !== null && acceptUnevaluated(row)) {
          entries.push({ ...row, dueAt: unevaluatedDueAt, due: null });
        }
        continue;
      }
      let pick: DuePick | null;
      try {
        pick = accept(view, row);
      } catch {
        continue;
      }
      if (pick) entries.push({ ...row, dueAt: pick.value.dueAt, due: dueMeta(pick, view) });
    }
    entries.sort(byDue);
    if (offset < candidates.length && candidates[offset].lb !== '' &&
      settled(entries, candidates.slice(offset))) break;
  }
  return { entries, rest: candidates.slice(offset) };
}

// The nth entry is final once the next unevaluated bound is later than it.
const settledAt = <T extends Bounded>(entries: Ordered<T>[], rest: T[], count: number) =>
  entries.length >= count && entries[count - 1].dueAt < rest[0].lb;

function completionClause(target: DueTarget, states: readonly DueState[], within: number | null) {
  const allOpen = openOnly(states, within);
  const allCompleted = within === null && states.length > 0 &&
    states.every((state) => dueCompletedStates.has(state));
  if (target === 'first_response') {
    if (allOpen) {
      return "(t.status IN ('open','pending') AND s.first_response_at IS NULL AND s.first_response_waived=0)";
    }
    if (allCompleted) return '(s.first_response_at IS NOT NULL AND s.first_response_waived=0)';
    // Mixed open/completed filters keep terminal tickets only when their first
    // response actually completed; an unanswered first response is not active.
    return "(t.status NOT IN ('resolved','closed') OR (s.first_response_at IS NOT NULL AND s.first_response_waived=0))";
  }
  if (target === 'resolution') {
    if (allOpen) return 's.resolved_at IS NULL';
    if (allCompleted) return 's.resolved_at IS NOT NULL';
    return null;
  }
  // An active queue only holds live work. A resolved or closed ticket without
  // a public first response must never stay at the top of every open list.
  if (allOpen) {
    return "(t.status IN ('open','pending') AND ((s.first_response_at IS NULL AND s.first_response_waived=0) OR s.resolved_at IS NULL))";
  }
  if (allCompleted) {
    // Terminal tickets are evaluated by their completed resolution target even
    // when a separate public first response never happened.
    return "((t.status IN ('resolved','closed') AND s.resolved_at IS NOT NULL) OR (t.status NOT IN ('resolved','closed') AND (s.first_response_at IS NOT NULL OR s.first_response_waived=1) AND s.resolved_at IS NOT NULL))";
  }
  // Mixed open/completed states (overdue,met and similar) also use only the
  // terminal ticket's completed resolution target; SQL excludes terminal rows
  // whose resolution never completed, and evaluation selects resolution below.
  return "(t.status NOT IN ('resolved','closed') OR s.resolved_at IS NOT NULL)";
}

async function dueTicketList(ctx: Context, options: {
  where: string[];
  args: Value[];
  target: DueTarget;
  states: readonly DueState[];
  within: number | null;
  cursor: ListCursor | null;
  filter: string;
  queue: string;
  groupId: string | null;
  asOf: string;
}) {
  const where = [...options.where];
  const args = [...options.args];
  const completion = completionClause(options.target, options.states, options.within);
  if (completion !== null) where.push(completion);
  const open = completion !== null && openOnly(options.states, options.within);
  const now = options.asOf;
  const cursor = options.cursor !== null && options.cursor.kind === 'due' ? options.cursor : null;
  const after = (at: string, number: unknown) =>
    cursor === null || at > cursor.at || (at === cursor.at && Number(number) > cursor.number);

  // Only the page and one more row are needed. Rows whose bound settles that
  // they cannot match, or (with no open pause, where the bound is the
  // deadline) that they fall before the cursor, are never evaluated.
  const candidates = (await boundedCandidates<DueTicketRow>(
    ctx, where, args, options.target, open, now, 't.id,t.number,t.updated_at,t.status',
  ))
    .filter((row) => {
      if (row.lb === '') return true;
      const paused = row.pause_start !== null;
      if (!paused && !after(row.lb, row.number)) return false;
      return options.states.length === 0 || options.states.some((state) => {
        switch (state) {
          case 'overdue': return row.lb < now;
          case 'paused': return paused;
          case 'running': case 'due_soon': return !paused && row.lb >= now;
          default: return true;
        }
      });
    });
  const unfiltered = options.states.length === 0 && options.within === null;
  const { entries } = await evaluateByBound(ctx, candidates, now, (view, row) => {
    const pick = pickDue(view, options.target, isTerminalTicket(row.status));
    return pick !== null && dueMatches(view, pick, options.states, options.within) &&
      after(pick.value.dueAt, row.number) ? pick : null;
  }, (found, rest) => settledAt(found, rest, listPageSize + 1),
  unfiltered ? (row) => after(unevaluatedDueAt, row.number) : null);

  const hasMore = entries.length > listPageSize;
  const page = entries.slice(0, listPageSize);
  const lastShown = page[page.length - 1];
  const nextCursor = hasMore && lastShown
    ? await encodeListCursor(ctx, options.filter, 'due', lastShown.dueAt,
      Number(lastShown.number), options.asOf)
    : null;
  const summaries = await summariesByIds(ctx, page.map((entry) => entry.id));
  const tickets: TicketRecord[] = [];
  for (const entry of page) {
    const ticket = summaries.get(entry.id);
    if (!ticket) continue;
    if (entry.due !== null) ticket.due = entry.due;
    tickets.push(ticket);
  }
  return {
    tickets,
    truncated: hasMore,
    nextCursor,
    queue: options.queue,
    groupId: options.groupId,
    due: options.target,
  };
}

// Conversation pages use a keyset boundary on (created_at,id), the same order
// as reply_ticket. The encrypted cursor also carries the first page's top row
// and the replies rowid snapshot taken with that page, so replies added while
// the reader pages remain outside that stable window even when their timestamp
// and id would otherwise fall inside the keyset range.
interface ReplyBoundary { at: string; id: string }
interface ReplyCursor {
  v: 2;
  ticket: string;
  user: string;
  authz: number;
  session: string;
  upper: ReplyBoundary;
  lower: ReplyBoundary;
  snapshot: number;
}

const replyColumns = (ctx:Context) => `${ctx.company?.channelDemo ? `
    CASE WHEN u.role='requester' AND u.id=t.requester_id AND r.author_id=u.id AND r.visibility='public'
      THEN (SELECT c.message_id FROM surf_channel_messages c
        JOIN surf_destinations d ON d.user_id=c.user_id AND d.channel=c.channel AND d.active=1
        WHERE c.event_id=r.id AND c.ticket_id=t.id AND c.user_id=u.id AND c.channel='teams'
          AND c.reply_to LIKE 'case:%') END AS teams_receipt,
    (SELECT c.channel FROM surf_channel_messages c
      WHERE c.event_id=r.id AND c.ticket_id=t.id AND c.user_id=r.author_id) AS inbound_channel,` : ''}
    r.id, r.body, r.visibility, r.created_at, author.name AS author,
    (r.author_id='surf-assist') AS automated,
    EXISTS (SELECT 1 FROM draflow_notice_replies n WHERE n.reply_id=r.id) AS draflow_notice,
    CASE WHEN r.author_id='surf-assist' AND r.article_id IS NULL THEN (
      SELECT CASE WHEN (${permitted}) AND ${policyEligible('u')} AND c.body_sha256=g.sha AND v.body_sha256=g.sha
        THEN json_object('id',v.id,'ordinal',g.ordinal) ELSE '{}' END
      FROM policy_auto_jobs j JOIN policy_reply_grants g ON g.seq=j.grant_seq
      JOIN policy_versions v ON v.id=g.version_id JOIN policy_decisions d ON d.version_id=v.id
      LEFT JOIN policy_withdrawals w ON w.code=v.code
      LEFT JOIN policy_clauses c ON c.version_id=v.id AND c.ordinal=g.ordinal
      WHERE j.reply_id=r.id AND j.ticket_id=t.id
    ) END AS policy_source,
    r.article_id AS citation_article_id, r.article_version AS citation_version,
    av.title AS citation_title, av.visibility AS citation_visibility,
    CASE WHEN r.article_id IS NULL THEN 0
      WHEN av.visibility = 'company' THEN 1
      WHEN av.visibility = 'department' AND av.department = u.department THEN 1
      WHEN av.visibility = 'staff' AND u.role IN ('agent','admin') THEN 1
      WHEN u.role = 'admin' THEN 1 ELSE 0 END AS citation_visible`;
const replyJoins = `FROM replies r JOIN tickets t ON t.id = r.ticket_id JOIN users u ON ${activeActor}
    JOIN users author ON author.id = r.author_id
    LEFT JOIN article_versions av ON av.article_id = r.article_id AND av.version = r.article_version`;
const replyVisible = `(r.visibility = 'public' OR ${staffTicket})`;
const replySnapshot = `SELECT MAX(rowid) AS max_rowid FROM replies`;
const cursorAad = new TextEncoder().encode('surf-conversation-cursor-v1');

// Requesters always add the literal public-visibility term beside the ticket
// authorization rule. That constant lets SQLite seek the visibility index,
// while staff keep the existing rule and continue to see private notes. The
// term is chosen per request, so a role change is authorized against the
// current actor on every page instead of the role that opened the cursor.
function replyFilter(ctx: Context) {
  return ctx.actor.role === 'requester'
    ? `r.visibility = 'public'`
    : replyVisible;
}

function replySnapshotValue(result: { results: Record<string, unknown>[] } | undefined) {
  const value = result?.results[0]?.max_rowid;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

interface ReplyRow extends Record<string, unknown> {
  id: string;
  created_at: string;
  citation_article_id?: string | null;
  citation_version?: number | null;
  citation_title?: string | null;
  citation_visibility?: string | null;
  citation_visible?: number | null;
}

function replyView(reply: ReplyRow) {
  const { citation_article_id, citation_version, citation_title, citation_visibility,
    citation_visible, automated, draflow_notice, policy_source, inbound_channel, teams_receipt, ...rest } = reply;
  return {
    ...rest,
    ...(inbound_channel ? {channel:inbound_channel} : {}),
    ...(teams_receipt ? {teamsReceipt:teams_receipt} : {}),
    ...(automated || draflow_notice ? { auto_reply:true } : {}),
    ...(draflow_notice ? { auto_reply_source:'draflow' } : {}),
    ...(typeof policy_source==='string' ? {policySource:JSON.parse(policy_source)} : {}),
    citation: citation_article_id
      ? {
          articleId: citation_article_id,
          version: citation_version ?? null,
          title: citation_visible ? citation_title ?? null : null,
          visibility: citation_visible ? citation_visibility ?? null : null,
          visible: Boolean(citation_visible),
        }
      : null,
  };
}

function base64Url(bytes: Uint8Array) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(value: string) {
  if (!/^[A-Za-z0-9_-]{1,2048}$/.test(value)) {
    return invalid('会話の続きを取得できません。');
  }
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(base64 + '==='.slice((base64.length + 3) % 4));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return invalid('会話の続きを取得できません。');
  }
}

function cursorKey(secret: string) {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new HttpError(500, 'CONVERSATION_CURSOR_KEY_MISSING',
      'ローカル会話カーソルの鍵が設定されていません。');
  }
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(`surf-conversation-cursor-v1:${secret}`))
    .then((digest) => crypto.subtle.importKey('raw', digest,
      { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']));
}

function boundary(value: unknown): value is ReplyBoundary {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.at === 'string' && row.at.length > 0 && row.at.length <= 64 &&
    typeof row.id === 'string' && row.id.length > 0 && row.id.length <= 64;
}

function replyCursor(value: unknown): ReplyCursor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.v !== 2 || typeof row.ticket !== 'string' || typeof row.user !== 'string' ||
    typeof row.authz !== 'number' || !Number.isSafeInteger(row.authz) ||
    typeof row.session !== 'string' || !boundary(row.upper) || !boundary(row.lower) ||
    typeof row.snapshot !== 'number' || !Number.isSafeInteger(row.snapshot) ||
    row.snapshot < 0) return null;
  return row as unknown as ReplyCursor;
}

async function encodeReplyCursor(env: Env | undefined, ctx: Context, ticketId: string,
  page: ReplyRow[], upper: ReplyBoundary | undefined, snapshot: number) {
  if (!env || page.length <= conversationPageSize) return null;
  const top = upper ?? { at: page[0].created_at, id: page[0].id };
  const bottom = page[conversationPageSize - 1];
  const payload: ReplyCursor = {
    v: 2,
    ticket: ticketId,
    user: ctx.actor.id,
    authz: ctx.actor.authz_version,
    session: ctx.session,
    upper: top,
    lower: { at: bottom.created_at, id: bottom.id },
    snapshot,
  };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: cursorAad },
    await cursorKey(env.ATTACHMENT_SIGNING_KEY),
    new TextEncoder().encode(JSON.stringify(payload)),
  ));
  const token = new Uint8Array(iv.length + ciphertext.length);
  token.set(iv);
  token.set(ciphertext, iv.length);
  return base64Url(token);
}

async function decodeReplyCursor(env: Env, ctx: Context, ticketId: string, value: string) {
  const bytes = fromBase64Url(value);
  if (bytes.length < 12 + 16) return invalid('会話の続きを取得できません。');
  const iv = bytes.subarray(0, 12);
  let clear: ArrayBuffer;
  try {
    clear = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: cursorAad },
      await cursorKey(env.ATTACHMENT_SIGNING_KEY),
      bytes.subarray(12),
    );
  } catch {
    return invalid('会話の続きを取得できません。');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(clear));
  } catch {
    return invalid('会話の続きを取得できません。');
  }
  const cursor = replyCursor(parsed);
  if (!cursor || cursor.ticket !== ticketId || cursor.user !== ctx.actor.id ||
    cursor.authz !== ctx.actor.authz_version || cursor.session !== ctx.session) {
    return invalid('会話の続きを取得できません。');
  }
  return cursor;
}

export async function recentTickets(ctx: Context, limit: number) {
  const result = await rows<ListRow>(statement(ctx, `SELECT ${summary(ctx)} ${ticketJoins}
    WHERE ${visibleTicket}
    ORDER BY t.updated_at DESC, t.number DESC LIMIT ?`, ctx.actor.id, limit));
  return result.map(decorated);
}

async function ticketListPayload(ctx: Context, url: URL) {
  const statusValue = url.searchParams.get('status');
  const category = url.searchParams.get('category');
  const kind = url.searchParams.get('kind');
  const queueValue = url.searchParams.get('queue') ?? 'all';
  const groupValue = url.searchParams.get('groupId');
  const labelValue = url.searchParams.get('label') ?? '';
  const priorities = priorityValues(url.searchParams.get('priority'));
  const term = field(url.searchParams.get('q') ?? '', '検索語', 80, 0);
  const where = [visibleTicket];
  const args: Value[] = [ctx.actor.id];

  if (statusValue !== null && statusValue !== '') {
    if (ctx.company && statusValue === 'processing') {
      where.push("t.id IN (SELECT ticket_id FROM surf_incidents WHERE state IN ('working','waiting_vendor','replied'))");
    } else if (ctx.company && !(statuses as readonly string[]).includes(statusValue)) {
      where.push('t.id IN (SELECT ticket_id FROM surf_incidents WHERE state=?)');
      args.push(choice(statusValue === 'received' ? 'open' : statusValue, incidentStates));
    } else {
      where.push('t.status = ?');
      args.push(choice(statusValue, statuses));
    }
  }
  if (category !== null && category !== '') {
    where.push('t.category = ?');
    args.push(choice(category, categories));
  }
  if (kind !== null && kind !== '') {
    where.push('t.kind = ?');
    args.push(choice(kind, kinds));
  }
  if (priorities.length > 0) {
    where.push(`t.priority IN (${priorities.map(() => '?').join(',')})`);
    args.push(...priorities);
  }

  const queue = queueValue === '' ? 'all' : choice(queueValue, queues);
  let groupId: string | null = null;
  if (queue === 'group' || queue === 'unassigned' || (groupValue !== null && groupValue !== '')) {
    groupId = field(groupValue, '担当グループ', 80);
    await groupAllowed(ctx, groupId);
    where.push('t.group_id = ?');
    args.push(groupId);
  }
  if (queue === 'unassigned') where.push('t.assignee_id IS NULL', "t.status IN ('open','pending')");
  if (queue === 'mine') {
    where.push(ctx.actor.role === 'requester' ? 't.requester_id = ?' : 't.assignee_id = ?');
    args.push(ctx.actor.id);
  }

  if (labelValue === 'none') {
    where.push('NOT EXISTS (SELECT 1 FROM ticket_label_links tl WHERE tl.ticket_id = t.id)');
  } else if (labelValue === 'any') {
    where.push('EXISTS (SELECT 1 FROM ticket_label_links tl WHERE tl.ticket_id = t.id)');
  } else if (labelValue !== '') {
    for (const labelId of [...new Set(labelValue.split(',').map((value) => field(value, 'ラベル', 80)))].slice(0, 10)) {
      where.push('EXISTS (SELECT 1 FROM ticket_label_links tl WHERE tl.ticket_id = t.id AND tl.label_id = ?)');
      args.push(labelId);
    }
  }

  if (term !== '') {
    where.push(`(instr(lower(t.title),lower(?)) > 0 OR CAST(t.number AS TEXT) = ?
      OR printf('%s-%04d', CASE t.kind WHEN 'request' THEN 'REQ' ELSE 'INC' END, t.number) = upper(?))`);
    args.push(term, term, term);
  }

  const dueValue = url.searchParams.get('due') ?? url.searchParams.get('deadline');
  let dueTarget: DueTarget | null = null;
  if (dueValue !== null && dueValue !== '') dueTarget = choice(dueValue, dueTargets);
  const states = textChoices(url.searchParams.get('dueState') ?? url.searchParams.get('deadlineState'),
    dueStates, '期限の状態');
  const within = minuteValue(url.searchParams.get('dueWithin') ?? url.searchParams.get('deadlineWithin'));
  // A state or remaining-time filter without an explicit target still needs a
  // deadline to sort. Use the nearest unfinished target instead of rejecting
  // the request, matching the screen's "nearest deadline" option.
  if (dueTarget === null && (states.length > 0 || within !== null)) dueTarget = 'any';

  const filter = listFilterKey(url);
  const cursorValue = url.searchParams.get('cursor');
  const cursor = cursorValue === null || cursorValue === ''
    ? null : await decodeListCursor(ctx, filter, cursorValue);
  if (cursor !== null && (dueTarget === null) !== (cursor.kind === 'updated')) {
    return invalid('一覧の続きを取得できません。');
  }

  if (dueTarget !== null) {
    const asOf = cursor !== null && cursor.kind === 'due' && cursor.asOf !== null
      ? cursor.asOf : new Date().toISOString();
    return dueTicketList(ctx, {
      where, args, target: dueTarget, states, within, cursor, filter, queue, groupId, asOf,
    });
  }

  const queryWhere = [...where];
  const queryArgs = [...args];
  if (cursor !== null) {
    queryWhere.push('(t.updated_at < ? OR (t.updated_at = ? AND t.number < ?))');
    queryArgs.push(cursor.at, cursor.at, cursor.number);
  }
  queryArgs.push(listPageSize + 1);
  const result = await rows<ListRow>(statement(ctx, `SELECT ${summary(ctx)} ${ticketJoins}
    WHERE ${queryWhere.join(' AND ')}
    ORDER BY t.updated_at DESC, t.number DESC LIMIT ?`, ...queryArgs));
  const hasMore = result.length > listPageSize;
  const tickets = result.slice(0, listPageSize);
  const last = tickets[tickets.length - 1];
  const records = tickets.map(decorated);
  if (ctx.actor.role !== 'requester') await attachDue(ctx, records);
  return {
    tickets: records,
    truncated: hasMore,
    nextCursor: hasMore && last
      ? await encodeListCursor(ctx, filter, 'updated', String(last.updated_at), Number(last.number), null)
      : null,
    queue,
    groupId,
  };
}

// The revision is a digest of exactly the rows this viewer may already see on
// the first page. Page cursors and the projected deadline of an open pause are
// deliberately excluded: they move with time or page position without changing
// which rows belong to the list, and a revision that changed every second would
// make a stable detail pane look stale. The rows are sorted by their stable ID
// so a time-shifted deadline order alone cannot change the revision either.
function revisionPayload(value: Record<string, unknown>) {
  const { nextCursor: _cursor, ...rest } = value;
  const tickets = Array.isArray(rest.tickets)
    ? rest.tickets.map((ticket) => {
        const { due: _due, ...row } = ticket as Record<string, unknown>;
        return row;
      }).sort((left, right) => {
        const leftId = String(left.id ?? '');
        const rightId = String(right.id ?? '');
        return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
      })
    : rest.tickets;
  return { ...rest, tickets };
}

async function listRevision(value: Record<string, unknown>) {
  const bytes = new TextEncoder().encode(JSON.stringify(revisionPayload(value)));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function ticketList(ctx: Context, url: URL) {
  const data = await ticketListPayload(ctx, url);
  return json({ ...data, revision: await listRevision(data) });
}

interface ViewCandidate extends DueTicketRow {
  assignee_id: string | null;
  group_id: string;
  status: string;
}

async function countVisible(ctx: Context, extra = '', ...args: Value[]) {
  const row = await statement(ctx, `SELECT COUNT(*) AS n FROM tickets t JOIN users u ON ${activeActor}
    WHERE ${visibleTicket}${extra}`, ctx.actor.id, ...args).first<{ n: number }>();
  return Number(row?.n ?? 0);
}

// Counts for the saved views above the list. Each count uses the same rule as
// the list the tab opens: GET /tickets?queue=mine&due=any, queue=unassigned,
// queue=group, dueState=overdue and the plain list. One scan of the open SLA
// set serves the four deadline views, and only visible tickets are counted.
export async function ticketViewCounts(ctx: Context, url: URL) {
  if (ctx.actor.role === 'requester') {
    const all = await countVisible(ctx);
    return json({ views: { mine: await countVisible(ctx, ' AND t.requester_id = ?', ctx.actor.id), all } });
  }
  const groupValue = url.searchParams.get('groupId') ?? '';
  let groupId: string | null = null;
  if (groupValue !== '') {
    groupId = field(groupValue, '担当グループ', 80);
    await groupAllowed(ctx, groupId);
  }
  return json({ views: await staffViewCounts(ctx, groupId), groupId });
}

// Staff counts for the saved views, shared by the ticket list tabs and the
// home band so both always agree. groupId must already be authorized.
//
// Each count is the length of the list its tab opens (the deadline lists keep
// open targets only). Membership in mine, group and unassigned needs no
// deadline, so SQL counts it. Overdue uses the stored deadlines of migration
// 0033: an open target is overdue when its deadline has passed and, while the
// ticket is paused, the deadline is not after the pause began, which is what
// the full evaluation reports. Rows whose stored deadline is missing or stale
// are recomputed first; any that still cannot be trusted are evaluated in full.
export async function staffViewCounts(ctx: Context, groupId: string | null) {
  const now = new Date().toISOString();
  const open = completionClause('any', [], null) as string;
  const from = `FROM tickets t JOIN users u ON ${activeActor} JOIN ticket_sla s ON s.ticket_id = t.id
    LEFT JOIN ticket_sla_due d ON d.ticket_id = s.ticket_id AND d.basis = ${slaDueBasis}
    WHERE ${visibleTicket} AND ${open}`;
  const missing = (await rows<{ id: string }>(statement(ctx, `SELECT t.id ${from} AND d.ticket_id IS NULL`,
    ctx.actor.id))).map((row) => row.id);
  if (missing.length) await storeSlaDue(ctx, missing, now);
  const late = (target: string, completed: string) => `(s.${completed} IS NULL AND d.${target}_due_at < ?
    AND (pause.started_at IS NULL OR d.${target}_due_at <= strftime('%Y-%m-%dT%H:%M:%fZ', pause.started_at)))`;
  const group = groupId ?? '';
  // One batch reads one state, so a concurrent reply cannot leave a row out of both.
  const [sums, untrusted] = await ctx.db.batch<Record<string, unknown>>([statement(ctx, `SELECT COUNT(*) AS open,
      COALESCE(SUM(t.assignee_id = ?), 0) AS mine,
      COALESCE(SUM(t.group_id = ?), 0) AS grouped,
      COALESCE(SUM(t.group_id = ? AND t.assignee_id IS NULL AND t.status IN ('open','pending')), 0) AS unassigned,
      COALESCE(SUM(${dueTrusted} AND (${late('first_response', 'first_response_at')}
        OR ${late('resolution', 'resolved_at')})), 0) AS overdue
    FROM tickets t JOIN users u ON ${activeActor} JOIN ticket_sla s ON s.ticket_id = t.id
    LEFT JOIN ticket_sla_due d ON d.ticket_id = s.ticket_id AND d.basis = ${slaDueBasis}
    LEFT JOIN ticket_sla_pauses pause ON pause.ticket_id = s.ticket_id AND pause.ended_at IS NULL
    WHERE ${visibleTicket} AND ${open}`, ctx.actor.id, group, group,
    ...dueTrustedArgs(now), now, now, ctx.actor.id),
  statement(ctx, `SELECT t.id ${from} AND NOT (${dueTrusted})`, ctx.actor.id, ...dueTrustedArgs(now))]);
  const totals = sums.results[0];
  const unbounded = untrusted.results.map((row) => String(row.id));
  const counts = {
    mine: Number(totals?.mine ?? 0), unassigned: Number(totals?.unassigned ?? 0), group: Number(totals?.grouped ?? 0),
    overdue: Number(totals?.overdue ?? 0), all: await countVisible(ctx),
  };
  if (unbounded.length) {
    const views = await readTicketSlaBatch(ctx, unbounded, now);
    for (const view of views.values()) {
      if (view && dueMatches(view, pickDue(view, 'any'), ['overdue'], null)) counts.overdue += 1;
    }
  }
  return groupId === null ? { ...counts, unassigned: null, group: null } : counts;
}

// The staff home queue: tickets assigned to the viewer plus the unassigned
// open tickets of one group, in the deadline order of GET /tickets?due=any.
// It is the union of the "mine" and "unassigned" views, so its length is the
// sum of those two counts.
export async function todayQueue(ctx: Context, groupId: string | null, limit: number, soonMinutes: number) {
  const open = completionClause('any', [], null) as string;
  const scope = groupId === null
    ? 't.assignee_id = ?'
    : "(t.assignee_id = ? OR (t.group_id = ? AND t.assignee_id IS NULL AND t.status IN ('open','pending')))";
  const args: Value[] = groupId === null ? [ctx.actor.id, ctx.actor.id] : [ctx.actor.id, ctx.actor.id, groupId];
  const now = new Date().toISOString();
  const candidates = await boundedCandidates<ViewCandidate>(ctx, [visibleTicket, open, scope], args, 'any', true,
    now, 't.id,t.number,t.updated_at,t.assignee_id,t.group_id,t.status');
  const accept = (view: TicketSlaView, row: ViewCandidate) => {
    const pick = pickDue(view, 'any', isTerminalTicket(row.status));
    return dueMatches(view, pick, [], null) ? pick : null;
  };
  // Evaluated until the shown rows are final, then, among the unassigned
  // rows only, until the first of them is.
  const first = await evaluateByBound(ctx, candidates, now, accept,
    (found, remaining) => settledAt(found, remaining, limit), () => true);
  let firstUnassigned = first.entries.find((entry) => entry.assignee_id === null) ?? null;
  const waiting = first.rest.filter((row) => row.assignee_id === null);
  const more = waiting.length && !(firstUnassigned && firstUnassigned.dueAt < waiting[0].lb)
    ? await evaluateByBound(ctx, waiting, now, accept,
      (found, remaining) => settledAt(found, remaining, 1), () => true)
    : { entries: [], rest: waiting };
  if (more.entries.length && (!firstUnassigned || byDue(more.entries[0], firstUnassigned) < 0)) {
    firstUnassigned = more.entries[0];
  }
  const entries = [...first.entries, ...more.entries];
  const rest = [...first.rest.filter((row) => row.assignee_id !== null), ...more.rest];
  const shown = first.entries.slice(0, limit);
  const soon = (due: ReturnType<typeof dueMeta> | null) => due !== null && due.completedAt === null &&
    !due.paused && due.status === 'running' && due.remainingMinutes <= soonMinutes;
  // The unevaluated rest: each one's bound is its deadline unless paused, a
  // paused row can never be due soon, and a running row is due soon only
  // when its deadline is before the instant soonMinutes + 1 business minutes
  // ahead on its calendar. Only those are evaluated.
  let restSoon = 0;
  if (rest.length) {
    const horizons = await businessHorizons(ctx, now, soonMinutes + 1);
    const near = rest.filter((row) => row.pause_start === null && row.lb >= now &&
      !(row.lb >= (horizons.get(row.calendar_revision) ?? '\uffff')));
    const views = await readTicketSlaBatch(ctx, near.map((row) => row.id), now);
    const nearById = new Map(near.map((row) => [String(row.id), row]));
    for (const [id, view] of views) {
      const row = nearById.get(String(id));
      if (!row || view === null) continue;
      const pick = accept(view, row);
      if (pick && soon(dueMeta(pick, view))) restSoon += 1;
    }
  }
  const ids = [...new Set([...shown.map((entry) => entry.id), ...(firstUnassigned ? [firstUnassigned.id] : [])])];
  const summaries = await summariesByIds(ctx, ids);
  const withDue = (entry: (typeof entries)[number]) => {
    const ticket = summaries.get(entry.id);
    if (ticket && entry.due !== null) ticket.due = entry.due;
    return ticket ?? null;
  };
  return {
    tickets: shown.map(withDue).filter((ticket): ticket is TicketRecord => ticket !== null),
    total: entries.length + rest.length,
    overdue: entries.filter((entry) => entry.due !== null && entry.due.status === 'overdue' &&
      entry.due.completedAt === null).length +
      rest.filter((row) => lateByBound(row, now)).length,
    dueSoon: entries.filter((entry) => soon(entry.due)).length + restSoon,
    nextUnassigned: firstUnassigned ? withDue(firstUnassigned) : null,
  };
}

export async function ticketListRevision(ctx: Context, url: URL) {
  const data = await ticketListPayload(ctx, url);
  return json({ revision: await listRevision(data) });
}

export async function viewTicket(ctx: Context, id: string, env?: Env) {
  // A target only advertises history when at least one merged source is still
  // readable under the normal ticket rule. Otherwise the flag itself would
  // reveal that another group's source exists behind the target.
  const ticket = statement(ctx, `SELECT ${summary(ctx)}, t.description, t.impact, t.urgency, t.tags, t.group_id,
    ${ctx.company ? `(SELECT json_object('since',since,'matrix',json(matrix),'impact',impact,'urgency',urgency,
        'classification',json(classification),'guided',guidance_message IS NOT NULL)
      FROM surf_incidents WHERE ticket_id=t.id) AS workflow,` : ''}
    ${ctx.company ? `(SELECT ${ticketIntakeJsonSql('t')}) AS intake,` : ''}
    t.assignee_id, t.requester_id, t.created_at, t.version, t.resolved_at, t.merged_at, requester.name AS requester,
    t.parent_ticket_id, EXISTS (SELECT 1 FROM tickets child WHERE child.parent_ticket_id = t.id) AS has_tasks,
    (SELECT ot.outage_id FROM outage_tickets ot JOIN outages linked ON linked.id = ot.outage_id
      WHERE ot.ticket_id = t.id AND (linked.published = 1 OR ${staffTicket})) AS outage_id,${ticketScheduleColumns(staffTicket)}${ticketAbsenceColumn(staffTicket)}${ticketSurveyColumns(staffTicket)}
    CASE WHEN t.merged_into_id IS NOT NULL OR EXISTS (
      SELECT 1 FROM ticket_merges history
      JOIN tickets merged_source ON merged_source.id = history.source_ticket_id
      WHERE history.target_ticket_id = t.id AND ${visibleTicketAs('merged_source')}
    ) THEN 1 ELSE 0 END AS has_merge_history,
    (EXISTS(SELECT 1 FROM policy_auto_jobs pj WHERE pj.ticket_id=t.id AND pj.state='pending'
      AND t.created_at>strftime('%Y-%m-%dT%H:%M:%fZ','now','-60 seconds')) OR
    EXISTS(SELECT 1 FROM assist_reply_jobs aj WHERE aj.ticket_id=t.id
      AND NOT EXISTS (SELECT 1 FROM assist_shadow_cases sh WHERE sh.ticket_id=t.id) AND aj.state IN ('pending','running')
      AND NOT EXISTS (SELECT 1 FROM assist_dialogs d WHERE d.ticket_id=t.id)
      AND t.created_at>strftime('%Y-%m-%dT%H:%M:%fZ','now','-60 seconds'))) AS auto_reply_pending,
    ${followupColumn}, ${dialogueColumn}, ${policyQuestionColumn},
    EXISTS(SELECT 1 FROM assist_escalations ae WHERE ae.ticket_id=t.id) AS has_handoff,
    ${staffTicket} AS can_manage,
    CASE WHEN t.assignee_id IS NULL AND t.status IN ('open','pending')
      AND t.merged_into_id IS NULL AND ${staffTicket} THEN 1 ELSE 0 END AS can_accept
    ${ticketJoins} JOIN users requester ON requester.id = t.requester_id
    WHERE ${visibleTicket} AND t.id = ?`, ctx.actor.id, id);
  const replies = statement(ctx, `SELECT ${replyColumns(ctx)} ${replyJoins}
    WHERE r.ticket_id = ? AND ${visibleTicket} AND ${replyFilter(ctx)}
    ORDER BY r.created_at DESC, r.id DESC LIMIT 101`, ctx.actor.id, id);
  const snapshot = env ? statement(ctx, replySnapshot) : null;
  const [record, notes, ceiling] = await ctx.db.batch<Record<string, unknown>>(
    snapshot ? [ticket, replies, snapshot] : [ticket, replies]);
  if (!record.results[0]) return missing();
  const ticketRecord = decorated(record.results[0]);
  if (typeof ticketRecord.workflow === 'string') {
    const workflow = JSON.parse(ticketRecord.workflow);
    ticketRecord.state_since = workflow.since;
    if (workflow.classification) ticketRecord.classification = workflow.classification;
    if (workflow.guided) ticketRecord.guidance_delivered = true;
    if (workflow.matrix) {
      ticketRecord.priorities = workflow.matrix;
      ticketRecord.impact = workflow.impact;
      ticketRecord.urgency = workflow.urgency;
    }
  }
  delete ticketRecord.workflow;
  if (typeof ticketRecord.intake === 'string') ticketRecord.intake = JSON.parse(ticketRecord.intake);
  else delete ticketRecord.intake;
  ticketRecord.can_manage = Boolean(ticketRecord.can_manage);
  if (ticketRecord.auto_reply_pending) ticketRecord.auto_reply_pending = true;
  else delete ticketRecord.auto_reply_pending;
  if (typeof ticketRecord.policy_question === 'string') ticketRecord.policy_question = JSON.parse(ticketRecord.policy_question);
  else delete ticketRecord.policy_question;
  if (typeof ticketRecord.assist_dialog === 'string') {
    const dialog=JSON.parse(ticketRecord.assist_dialog);
    if (!ticketRecord.can_manage || dialog.state!=='human' || !dialog.exchange?.lastSpeaker) delete dialog.exchange;
    ticketRecord.assist_dialog=dialog;
  } else delete ticketRecord.assist_dialog;
  if (typeof ticketRecord.assist_followup === 'string') {
    const followup = JSON.parse(ticketRecord.assist_followup);
    if(followup.policy) {
      followup.policy=true;
      followup.canResolve=Boolean(followup.canResolve);
    }
    if (followup.policy || followup.reopened) followup.reopened=Boolean(followup.reopened);
    else delete followup.reopened;
    if (!followup.attempt) delete followup.attempt;
    if (!ticketRecord.can_manage || !followup.exchange) delete followup.exchange;
    if (followup.canRespond && !await followupEvidence(ctx,id,followup.replyId,!!followup.policy)) {
      followup.canResolve=false;
    }
    ticketRecord.assist_followup = { ...followup, canRespond:Boolean(followup.canRespond) };
  } else delete ticketRecord.assist_followup;
  if (ticketRecord.can_manage) ticketRecord.has_handoff = Boolean(ticketRecord.has_handoff);
  else delete ticketRecord.has_handoff;
  ticketRecord.has_merge_history = Boolean(ticketRecord.has_merge_history);
  if (typeof ticketRecord.assignee_absence === 'string') ticketRecord.assignee_absence = JSON.parse(ticketRecord.assignee_absence);
  if (typeof ticketRecord.survey === 'string') ticketRecord.survey = JSON.parse(ticketRecord.survey);
  ticketRecord.can_answer_survey = Boolean(ticketRecord.can_answer_survey);
  const visible = notes.results as ReplyRow[];
  return {
    ticket: ticketRecord,
    replies: visible.slice(0, 100).map(replyView),
    truncated: visible.length > 100,
    conversationPage: {
      nextCursor: await encodeReplyCursor(env, ctx, id, visible, undefined,
        replySnapshotValue(ceiling)),
    },
  };
}

export async function ticketReplyPage(ctx: Context, id: string, url: URL, env: Env) {
  const raw = url.searchParams.get('cursor');
  const cursor = raw === null ? null : await decodeReplyCursor(env, ctx, id, raw);
  const access = statement(ctx, `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
    WHERE t.id = ? AND ${visibleTicket}`, ctx.actor.id, id);
  const bounds = cursor
    ? {
        sql: `AND (r.created_at, r.id) <= (?, ?)
          AND (r.created_at, r.id) < (?, ?) AND r.rowid <= ?`,
        args: [cursor.upper.at, cursor.upper.id, cursor.lower.at, cursor.lower.id,
          cursor.snapshot] as Value[],
      }
    : { sql: '', args: [] as Value[] };
  const page = statement(ctx, `SELECT ${replyColumns(ctx)} ${replyJoins}
    WHERE r.ticket_id = ? AND ${visibleTicket} AND ${replyFilter(ctx)} ${bounds.sql}
    ORDER BY r.created_at DESC, r.id DESC LIMIT ${conversationPageSize + 1}`,
  ctx.actor.id, id, ...bounds.args);
  const [record, found, ceiling] = await ctx.db.batch<Record<string, unknown>>(
    cursor ? [access, page] : [access, page, statement(ctx, replySnapshot)]);
  if (!record.results[0]) return missing();
  const visible = found.results as ReplyRow[];
  return json({
    replies: visible.slice(0, conversationPageSize).map(replyView),
    nextCursor: await encodeReplyCursor(env, ctx, id, visible, cursor?.upper,
      cursor?.snapshot ?? replySnapshotValue(ceiling)),
  });
}

export async function ticketDetail(ctx: Context, id: string, env?: Env) {
  const data = await viewTicket(ctx, id, env);
  const [tasks, outage, related, completion] = await Promise.all([
    ticketTaskDetail(ctx, data.ticket as unknown as { id: string }),
    ticketOutageDetail(ctx, data.ticket as unknown as { id: string }),
    ctx.company?.intake && data.ticket.can_manage && !data.ticket.merged ? relatedTickets(ctx,id) : undefined,
    ctx.company?.intake && data.ticket.incident_state && data.ticket.can_manage && !data.ticket.merged
      ? completionInfo(ctx,id) : undefined,
  ]);
  if (completion) data.ticket.completion = completion;
  if (data.ticket.incident_state && ctx.company?.channelDemo) {
    data.ticket.channelThreads=await channelThreads(ctx,id);
  }
  if (ctx.company?.contractorDemo && data.ticket.kind==='request') {
    data.ticket.equipment=await loanDetail(ctx,id);
  }
  if (contractorEnabled(ctx.company) && data.ticket.can_manage) {
    const job = await contractJob(ctx, id);
    if (job) data.ticket.contractJob={kind:job.kind,target:job.external_id,status:job.status,result:job.result,version:job.version,
      provider:job.provider,records:await contractWorkRecords(ctx,id)};
    if (ctx.company?.contractorDemo) {
      const device=await deviceJob(ctx,id);
      if (device) data.ticket.deviceJob=device;
    }
  }
  if (related) data.ticket.related = related;
  // The detail request already resolved and revalidated the actor. Returning
  // that same actor lets the UI detect an authz_version change without a second
  // /me round trip; every read and write still authorizes independently.
  return json({
    ...data,
    ...tasks,
    ...outage,
    viewer: {
      ...(ctx.company ? { company: ctx.company.id } : {}),
      id: ctx.actor.id,
      role: ctx.actor.role,
      name: ctx.actor.name,
      department: ctx.actor.department,
      authz_version: ctx.actor.authz_version,
    },
  });
}

export async function ticketOptions(ctx: Context) {
  const [groups, agents] = await ctx.db.batch([
    statement(ctx, `SELECT g.id, g.name FROM support_groups g JOIN users u ON ${activeActor}
      WHERE g.active = 1 AND (u.role = 'admin' OR (u.role = 'agent' AND EXISTS (
        SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = g.id
      ))) ORDER BY g.name`, ctx.actor.id),
    statement(ctx, `SELECT a.id, a.name, m.group_id, ${absentUntilColumn} FROM memberships m JOIN users a
      ON a.id = m.user_id AND a.active = 1 AND a.role IN ('agent','admin')
        AND ${ticketParticipant(!!ctx.company,'a.id')}
      JOIN users u ON ${activeActor}
      WHERE u.role = 'admin' OR (u.role = 'agent' AND EXISTS (
        SELECT 1 FROM memberships own WHERE own.user_id = u.id AND own.group_id = m.group_id
      )) ORDER BY a.name`, ctx.actor.id),
  ]);
  return json({ groups: groups.results, agents: agents.results });
}

export type TicketRoutingSource = 'request' | 'category' | 'catalog' | 'manual';

export function insertTicket(ctx: Context, event: string, now: string, ticket: {
  id: string; requester: string; title: string; description: string; category: string;
  impact: number; urgency: number; group: string; kind: typeof kinds[number];
  routingSource?: TicketRoutingSource;
  autoRoute?: boolean;
  catalogItem?: string;
}) {
  if (ticket.autoRoute) {
    // Normal web intake resolves the category route inside the same INSERT as
    // the ticket, so a missing/inactive route falls back to helpdesk without a
    // second operation. The committed guard keeps the write atomic with the
    // operation receipt when this runs inside ctx.db.batch().
    return statement(ctx, `INSERT INTO tickets
      (id, requester_id, title, description, category, impact, urgency, group_id, routing_source,
       created_at, updated_at, kind)
      SELECT ?, ?, ?, ?, ?, ?, ?,
        COALESCE((SELECT r.group_id FROM sla_category_routes r
          JOIN support_groups g ON g.id = r.group_id AND g.active = 1
          WHERE r.category = ? AND r.active = 1), ?),
        CASE WHEN EXISTS (SELECT 1 FROM sla_category_routes r
          JOIN support_groups g ON g.id = r.group_id AND g.active = 1
          WHERE r.category = ? AND r.active = 1) THEN 'category' ELSE 'request' END,
        ?, ?, ?
      WHERE ${committed}`,
    ticket.id, ticket.requester, ticket.title, ticket.description, ticket.category, ticket.impact,
    ticket.urgency, ticket.category, ticket.group, ticket.category, now, now, ticket.kind, event);
  }
  const assignment=catalogAssignment(ctx,ticket.group,ticket.catalogItem);
  return statement(ctx, `INSERT INTO tickets
    (id, requester_id, title, description, category, impact, urgency, group_id, routing_source,
     created_at, updated_at, kind, assignee_id)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${assignment.sql} WHERE ${committed}`,
  ticket.id, ticket.requester, ticket.title, ticket.description, ticket.category, ticket.impact,
  ticket.urgency, ticket.group, ticket.routingSource ?? 'request', now, now, ticket.kind, ...assignment.args, event);
}

// Only supplied by the authenticated review handler. The operation gate,
// ticket, effects and proposal decision share one commit.
type ProposalDecision = {
  id:string; reviewId:string; hash:string; body:Record<string,unknown>;
  gate:string; args:Value[];
};
export async function ticketCreate(ctx: Context, web?: { env: Env; afterCreate: (task: () => Promise<void>) => void; providers: string[] },
  proposal?:ProposalDecision) {
  // The published rules are read while the body is parsed; a refused body
  // leaves the read unobserved, so its failure is not an unhandled rejection.
  const rules = automationFor(ctx.db, 'ticket.created');
  rules.catch(() => undefined);
  const configured = (web || proposal) && ctx.company?.intake;
  const body = proposal?.body ?? await jsonInput(ctx.request, ['title','description','impact','urgency','kind',
    ...(configured ? intakeFields : ['category','externalAssist','policyAssist','policyQuestion','policyAutoReply','autoEscalation','autoReply','dialogue','knowledgeAssist','shadowVersion','limitedVersion'])]);
  const intake = configured ? await readIntake(ctx,body) : null;
  const target = intake?.target;
  if (intake && target) await groupAllowed(ctx,intake.group);
  const limited = body.limitedVersion === undefined ? null : integer(body.limitedVersion,1,2147483647);
  const shadow = body.shadowVersion === undefined ? null : integer(body.shadowVersion,1,2147483647);
  if (shadow && limited) return invalid('モードを確認してください。');
  const reply = body.autoReply === undefined ? null : choice(body.autoReply, ['local', ...providers] as const);
  if (reply && (!web || (reply !== 'local' && !web.providers.includes(reply)))) return invalid('自動返信の設定を確認してください。');
  const dialogue = body.dialogue === true;
  if (body.dialogue !== undefined && ctx.actor.role !== 'requester') return forbidden();
  if (body.dialogue !== undefined && (!dialogue || !reply || shadow))
    return invalid('自動返信の設定を確認してください。');
  const auto = body.autoEscalation === undefined ? null : choice(body.autoEscalation, providers);
  if (auto && !web?.providers.includes(auto)) return invalid('自動転送のプロバイダーを確認してください。');
  const clarify=body.policyQuestion===true;
  if(body.policyQuestion!==undefined && ctx.actor.role!=='requester') return forbidden();
  if(body.policyQuestion!==undefined && (!clarify || !web || reply || auto || limited || shadow))
    return invalid('規程の確認質問の設定を確認してください。');
  const direct=body.policyAutoReply===true;
  if(body.policyAutoReply!==undefined && ctx.actor.role!=='requester') return forbidden();
  if(body.policyAutoReply!==undefined && (!direct || !web || clarify || reply || auto || limited || shadow))
    return invalid('規程の自動返信の設定を確認してください。');
  const consent = body.externalAssist === undefined ? [] : body.externalAssist;
  const policyConsent = body.policyAssist===true;
  const knowledgeConsent = body.knowledgeAssist === undefined ? [] : body.knowledgeAssist;
  if (!Array.isArray(consent) || (body.policyAssist!==undefined && (!policyConsent || !consent.length || shadow)) || consent.length > 2 || consent.some(name => !web?.providers.includes(name))
    || !Array.isArray(knowledgeConsent) || knowledgeConsent.length > 2
    || knowledgeConsent.some(name => !web?.providers.includes(name)) || new Set(knowledgeConsent).size !== knowledgeConsent.length) {
    return invalid('外部AIの利用設定を確認してください。');
  }
  const title = field(body.title, '件名', 140);
  const description = field(body.description, '詳細', 8000);
  const kind = body.kind === undefined ? 'incident' : choice(body.kind, kinds);
  const category = intake?.category ?? choice(body.category, categories);
  const matrix = intake ? ctx.company?.priorities : undefined;
  const {impact,urgency,storedImpact,storedUrgency} = incidentLevels(body,matrix);
  const id = crypto.randomUUID();
  const published = await rules;
  // Profile routing takes precedence over rules which would move the new
  // ticket to a different team. Keep each rule's actions together.
  const automation = intake && published ? { ...published, rules:published.rules.filter(rule =>
    !rule.actions.groupId || rule.actions.groupId === intake.group) } : published;
  const result = await commit(ctx, {
    inboundKey:intake?.event?.key,
    action: 'ticket.create', target: id, input: [title, description, category, impact, urgency, kind,
      ...(intake ? [intake.snapshot, target?.id ?? null] : []),
      ...(proposal ? [proposal.id,proposal.reviewId,proposal.hash] : []),
      ...(consent.length ? [consent] : []), ...(policyConsent ? [{policyConsent}] : []), ...(auto ? [{ auto }] : []), ...(reply ? [{ autoReply:reply }] : []),
      ...(direct ? [{policyAutoReply:true}] : []), ...(clarify ? [{clarify}] : []), ...(dialogue ? [{dialogue}] : []), ...(knowledgeConsent.length ? [{ knowledgeConsent }] : []), ...(shadow ? [{shadow}] : []), ...(limited ? [{limited}] : [])],
    gate: `SELECT 1 FROM users u WHERE ${activeActor}
      AND EXISTS (SELECT 1 FROM support_groups g WHERE g.id = ? AND g.active = 1
        ${target ? `AND (u.role='admin' OR (u.role='agent' AND EXISTS
          (SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.group_id=g.id)))` : ''})
      ${intake?.event?.gate ?? ''}
      ${proposal ? 'AND '+proposal.gate : ''}
      ${target ? `AND EXISTS (SELECT 1 FROM users req WHERE req.id=? AND req.active=1 AND req.role='requester'
        AND req.department IS ?)` : ''}
      AND EXISTS (SELECT 1 FROM assist_modes m WHERE m.version=(SELECT max(version) FROM assist_modes)
        AND ((m.mode='shadow' AND m.version=?) OR (m.scopes IS NOT NULL AND m.version=?)
          OR (? IS NULL AND ((m.mode='normal' AND m.scopes IS NULL) OR ?=0))) AND (?=0 OR (m.mode='normal' AND m.scopes IS NULL)))
      ${direct ? `AND u.role='requester' AND ${policyEligible('u')} AND ${hasPolicyGrant}` : ''}`,
    gateArgs: [ctx.actor.id,intake?.group ?? 'helpdesk',...(intake?.event?.args ?? []),...(proposal?.args ?? []),...(target ? [target.id,target.department] : []),
      shadow,limited,shadow ?? limited,Number(!!(auto || reply)),Number(clarify || direct)],
    detail: intake ? '?' : `(SELECT json_object('status','open','group',COALESCE(r.group_id,'helpdesk'),
      'routingSource',CASE WHEN r.group_id IS NULL THEN 'request' ELSE 'category' END,'kind',?)
      FROM (SELECT 1) AS seed
      LEFT JOIN sla_category_routes r ON r.category = ? AND r.active = 1
        AND EXISTS (SELECT 1 FROM support_groups g WHERE g.id = r.group_id AND g.active = 1))`,
    detailArgs: intake ? [JSON.stringify({status:'open',group:intake.group,routingSource:'category',kind,
      intake:auditIntakeSnapshot(intake.snapshot as unknown as Record<string, unknown>), requesterId:target?.id ?? ctx.actor.id,
      ...(proposal ? {proposalId:proposal.id,reviewId:proposal.reviewId,inputHash:proposal.hash} : {}),
      ...(matrix ? {impact,urgency,priorities:matrix,slaProfile:'incident-v1'} : {})})] : [kind, category],
    write: (event, now) => [
      insertTicket(ctx, event, now, {
        id, requester: target?.id ?? ctx.actor.id, title, description, category, impact:storedImpact, urgency:storedUrgency,
        group: intake?.group ?? 'helpdesk', kind, autoRoute: !intake, routingSource:'category',
      }),
      ...(intake ? [statement(ctx, `INSERT INTO ticket_intakes(ticket_id,snapshot_json,created_at)
        SELECT ?,?,? WHERE ${committed}`, id, JSON.stringify(intake.snapshot), now, event)] : []),
      ...(intake?.event ? [intake.event.record(event,id)] : []), ...automationStatements(ctx, automation, {
      event, now, ticketId: id, trigger: 'ticket.created',
      facts: { category, kind, text: `${title}\n${description}`, department: target ? target.department : ctx.actor.department },
    }), ...(intake ? startIncident(ctx,event,id,now,impact,urgency) : []),
    ...(proposal ? [statement(ctx,`UPDATE surf_incident_proposals SET state='created',version=version+1,
      updated_at=?,decision_event=?,ticket_id=? WHERE id=? AND ${committed}`,now,event,id,proposal.id,event)] : []),
    ...(intake?.contact && intake.snapshot.department
      ? [queueGuidance(ctx,event,id,now,intake.snapshot.department)] : []),
    ...(web && intake ? [assignedIntake(ctx,event,id,now)] : []),
    ...(web && !intake ? [assistIntake(ctx, event, id, now, consent, knowledgeConsent, policyConsent, clarify), routingIntake(ctx, event, auto, limited),
      ...(direct ? [policyReplyIntake(ctx,event)] : []),
      ...(reply ? [replyIntake(ctx, event, reply, dialogue)] : [])] : [])],
  });
  if (web && !intake && !result.replay) {
    web.afterCreate(() => assistAfterCreate(ctx.db, result.targetId, web.env));
  }
  const view = await viewTicket(ctx, result.targetId);
  if (web && intake && view.ticket.assignee_id && !result.replay) {
    web.afterCreate(() => assistAfterAssignment(ctx,result.operationId));
  }
  return json({ ...result, ...view }, result.replay ? 200 : 201);
}

export async function ticketUpdate(ctx: Context, id: string) {
  const rules = automationFor(ctx.db, 'ticket.updated');
  rules.catch(() => undefined);
  const current = await viewTicket(ctx, id);
  if (!current.ticket.can_manage) return forbidden();
  if (current.ticket.merged) return conflict();
  const canClassify = ctx.company?.intake && current.ticket.incident_state && current.ticket.intake;
  const fields = ['intakeVersion','classification','subcategory','item'];
  const body = await jsonInput(ctx.request, ['version','status','category','impact','urgency','groupId','assigneeId','tags',
    ...(canClassify ? fields : [])]);
  const classification = fields.some(key => Object.hasOwn(body,key))
    ? {version:body.intakeVersion,path:classificationPath(ctx,body)} : null;
  if (classification && !classification.path.length) invalid('分類を確認してください。');
  const previous = (current.ticket.classification ?? current.ticket.intake) as {version:string;path:string[]};
  const version = integer(body.version, 1, 2_147_483_647);
  const requested = current.ticket.incident_state ? incidentStatus(body.status) : null;
  const category = choice(body.category, categories);
  const {impact,urgency,storedImpact,storedUrgency} = incidentLevels(body,current.ticket.priorities as number[][] | undefined,current.ticket);
  const group = field(body.groupId, '担当グループ', 80);
  const requestedAssignee = body.assigneeId === null ? null : field(body.assigneeId, '担当者', 80);
  // Keep the existing editor's group authorization. Moving an incident always
  // starts a fresh acceptance, including for users who manage both teams.
  const moving = requested && current.ticket.group_id !== group;
  const assignee = moving ? null : requestedAssignee;
  const assigned = assignee && current.ticket.assignee_id !== assignee;
  const prepare = current.ticket.intake ? assignedIntake : claimedIntake;
  const incident = moving ? incidentStatus('open') :
    requested?.state === 'open' && assignee && !current.ticket.assignee_id ? incidentStatus('working') : requested;
  const status = incident?.status ?? choice(body.status, statuses);
  const finishing = !!incident && (status==='resolved' || status==='closed');
  if (finishing && !assignee) {
    throw new HttpError(409,'ASSIGNEE_REQUIRED','完結・クローズには担当者を指定してください。');
  }
  if (assignee && ctx.company?.approvers.includes(assignee)) return forbidden();
  const tags = [...new Set(field(body.tags, 'タグ', 160, 0).split(',').map((tag) => tag.trim()).filter(Boolean))];
  if (tags.length > 10 || tags.some((tag) => tag.length > 24)) return invalid('タグは最大10件、1件24文字までです。');
  const from = previousStatuses(status);
  // Onboarding/offboarding tasks: refuse with the reason first; the same
  // condition is in the gate so a concurrent change cannot slip past it.
  if ((status === 'resolved' || status === 'closed') && !['resolved', 'closed'].includes(String(current.ticket.status))) {
    const block = await taskResolutionBlock(ctx, id);
    if (block) throw new HttpError(409, block.code, block.message);
  }
  const published = await rules;
  // A rule must not undo the validated owner/group after a terminal
  // transition. Skip the whole routing rule, as for an explicit move.
  const automation = (moving || finishing) && published ? {...published,rules:published.rules.filter(rule =>
    !rule.actions.groupId && rule.actions.assign==='none')} : published;
  const result = await commit(ctx, {
    action: 'ticket.update', target: id, input: [id, version, requested?.state ?? status, category, impact, urgency, group, requestedAssignee, tags,
      ...(classification ? [classification] : [])],
    gate: `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
      WHERE t.id = ? AND t.version = ? AND t.merged_into_id IS NULL AND ${staffTicket}
      AND t.status IN (${from.map(() => '?').join(',')}) AND ${taskResolutionGate('t')}
      ${finishing ? completionGate(ctx,'t','?') : status==='resolved'||status==='closed' ? equipmentGate(ctx,'t') : ''}
      ${ctx.company && (status==='resolved'||status==='closed'||group!==current.ticket.group_id)
        ? deviceGate('t') + loanGate('t') : ''}
      ${ctx.company && group!==current.ticket.group_id ? 'AND NOT EXISTS (SELECT 1 FROM surf_loans l WHERE l.parent=t.id OR l.task=t.id)' : ''}
      ${ctx.company && (status==='resolved'||status==='closed'||group!=='platform')
        ? "AND NOT EXISTS (SELECT 1 FROM surf_contract_jobs j WHERE j.ticket_id=t.id AND j.status<>'verified')" : ''}
      ${moving ? `AND t.status IN ('open','pending') AND EXISTS (SELECT 1 ${staffedTeam} AND g.id=?)` : ''}
      ${incident?.state === 'replied' ? "AND EXISTS (SELECT 1 FROM surf_incidents i WHERE i.ticket_id=t.id AND i.state='replied')" : ''}
      AND EXISTS (SELECT 1 FROM support_groups g WHERE g.id = ? AND g.active = 1 AND (
        u.role = 'admin' OR EXISTS (SELECT 1 FROM memberships m WHERE m.group_id = g.id AND m.user_id = u.id)
      ))
      AND (? IS NULL OR EXISTS (SELECT 1 FROM memberships m JOIN users a ON a.id = m.user_id
        WHERE m.user_id = ? AND m.group_id = ? AND a.active = 1 AND a.role IN ('admin','agent')
          AND ${ticketParticipant(!!ctx.company,'a.id')}))`,
    gateArgs: [ctx.actor.id, id, version, ...from, status,
      ...(finishing ? [assignee] : []),
      ...(moving ? [JSON.stringify(ctx.company?.approvers ?? []),group] : []),group,assignee,assignee,group],
    detail: `(SELECT json_object('fromStatus', status,'status',?,'fromGroup',group_id,'group',?,
      ${incident ? "'fromState',(SELECT state FROM surf_incidents WHERE ticket_id=tickets.id),'state',?," : ''}
      ${classification ? "'fromClassification',json(?),'classification',json(?)," : ''}
      'fromAssignee',assignee_id,'assignee',?,'category',?,'impact',?,'urgency',?,'tagsChanged',tags != ?)
      FROM tickets WHERE id = ?)`,
    detailArgs: [status, group, ...(incident ? [incident.state] : []),
      ...(classification ? [JSON.stringify({version:previous.version,path:previous.path}), JSON.stringify(classification)] : []),
      assignee, category, impact, urgency, tags.join(', '), id],
    write: (event, now) => [statement(ctx, `UPDATE tickets SET status = ?, category = ?, impact = ?,
      urgency = ?, routing_source = CASE WHEN group_id IS NOT ? OR assignee_id IS NOT ?
        THEN 'manual' ELSE routing_source END,
      group_id = ?, assignee_id = ?, tags = ?, updated_at = ?, version = version + 1,
      resolved_at = CASE WHEN ? IN ('open','pending') THEN NULL
        WHEN ? = 'resolved' AND resolved_at IS NULL THEN ? ELSE resolved_at END
      WHERE id = ? AND ${committed}`, status, category, storedImpact, storedUrgency, group, assignee,
    group, assignee, tags.join(', '), now, status, status, now, id, event),
    ...(incident ? [changeIncident(ctx,event,id,now,incident.state,impact,urgency)] : []),
    ...(classification ? [statement(ctx,`UPDATE surf_incidents SET classification=? WHERE ticket_id=? AND ${committed}`,
      JSON.stringify(classification),id,event)] : []),
    ...automationStatements(ctx, automation, {
      event, now, ticketId: id, trigger: 'ticket.updated', facts: { category },
    }), ...(assigned ? [prepare(ctx,event,id,now)] : [])],
  });
  if (assigned && !result.replay) await assistAfterAssignment(ctx,result.operationId);
  return json(result);
}

export async function channelReply(ctx:Context) {
  if (!ctx.company?.channelDemo) return missing();
  const body=await jsonInput(ctx.request,['body','channel','channelCompany','messageId','inReplyTo']);
  const source=await inbound(ctx,body,true);
  if (!source.ticketId) return missing();
  ctx.auditTargetId=source.ticketId;
  return replyCreate(ctx,source.ticketId,{source,body:body.body});
}

// A retry returns today's readable conversation, but only the original receipt
// can authorize the UI to follow the reply with a status change. Old receipts
// without a saved version deliberately require a fresh decision.
async function replyResponse(ctx: Context, id: string, result: Awaited<ReturnType<typeof commit>>) {
  const [view, replyVersion] = await Promise.all([
    viewTicket(ctx, id),
    statement(ctx, `SELECT json_extract(detail,'$.replyVersion') AS reply_version FROM operations
      WHERE actor_id = ? AND operation_id = ? AND action = 'ticket.reply' AND target_id = ?`,
    ctx.actor.id, result.operationId, id).first<number>('reply_version'),
  ]);
  return json({ ...result, ...view, replyVersion }, result.replay ? 200 : 201);
}

export async function replyCreate(ctx: Context, id: string,
  external?:{source:Awaited<ReturnType<typeof inbound>>;body:unknown}) {
  const current = await viewTicket(ctx, id);
  const source=external?.source;
  if (source && (!current.ticket.incident_state || current.ticket.requester_id!==ctx.actor.id)) return missing();
  const body:Record<string,unknown> = external ? {body:external.body,visibility:'public'}
    : await jsonInput(ctx.request, ['body','visibility','articleId','articleVersion','templateId','assistId']);
  const message = field(body.body, '返信', 8000);
  const visibility = choice(body.visibility, ['public','private'] as const);
  if (visibility === 'private' && !current.ticket.can_manage) return forbidden();
  // A reply sent from a reply template names it only so the use is counted;
  // the reply itself keeps nothing about the template.
  let templateId: string | null = null;
  if (body.templateId !== undefined && body.templateId !== null) {
    if (ctx.actor.role === 'requester') return forbidden();
    templateId = field(body.templateId, '定型返信', 80);
    if (!await templateReadable(ctx, templateId)) return deniedTarget('この定型返信は使用できません。');
  }
  if ((body.articleId === undefined) !== (body.articleVersion === undefined)) {
    return invalid('引用する記事と版を両方指定してください。');
  }
  let citationId: string | null = null;
  let citationVersion: number | null = null;
  if (body.articleId !== undefined) {
    citationId = field(body.articleId, '記事', 80);
    citationVersion = integer(body.articleVersion, 1, 2_147_483_647);
    const readable = await statement(ctx, `SELECT 1 FROM articles a JOIN article_versions v
      ON v.article_id = a.id AND v.version = ? JOIN users u ON ${activeActor}
      WHERE a.id = ? AND ${visibleArticle}`, citationVersion, ctx.actor.id, citationId).first();
    if (!readable) return missing();
    if (visibility === 'public') {
      const requesterCanRead = await statement(ctx, `SELECT 1 FROM tickets t
        JOIN users requester ON requester.id = t.requester_id
        JOIN article_versions v ON v.article_id = ? AND v.version = ?
        WHERE t.id = ? AND (v.visibility = 'company'
          OR (v.visibility = 'department' AND v.department = requester.department)
          OR (v.visibility = 'staff' AND requester.role IN ('agent','admin'))
          OR requester.role = 'admin')`, citationId, citationVersion, id).first();
      if (!requesterCanRead) return deniedTarget('依頼者が閲覧できない記事版は公開返信に引用できません。');
    }
  }
  const assistId = body.assistId === undefined ? null : field(body.assistId, '提案', 80);
  if (assistId && (!current.ticket.can_manage || visibility !== 'public')) return forbidden();
  const input = [id, message, visibility, citationId, citationVersion, ...(templateId ? [templateId] : []),
    ...(assistId ? [{ assistId }] : []),...(source ? [source.channel,source.replyTo] : [])];
  // Replay the original receipt before rechecking mutable stop/approval
  // state, so a retry after a citation is stopped still returns the reply.
  const previous = await replayed(ctx, 'ticket.reply', input);
  if (previous) return replyResponse(ctx, id, previous);
  if (citationId !== null && visibility === 'public') {
    const citable = await statement(ctx, `SELECT 1 FROM article_versions v
      WHERE v.article_id = ? AND v.version = ?
        AND ${currentArticle('v.article_id', 'v.version')}
        AND (v.policy_links = '[]' OR ${validLinks('v.policy_links')})`,
    citationId, citationVersion).first();
    if (!citable) {
      throw new HttpError(409, 'CONFLICT', 'この引用記事版は規程との整合性確認のため返信への引用を停止しています。最新の記事を確認してください。');
    }
  }
  const approval = assistApproval(ctx) + ' AND s.article_id IS ? AND s.article_version IS ?' + policySend;
  const approvalArgs = [ctx.actor.id, id, assistId, citationId, citationVersion, message.replace(/\r\n?/g,'\n')];
  if (assistId) {
    if (!await statement(ctx, approval, ...approvalArgs).first()) {
      throw new HttpError(409, 'ASSIST_STALE', '提案または引用が最新ではありません。返信欄を空にし、最新のチケットを確認してください。');
    }
  }
  const citationGate = !assistId && citationId !== null && visibility === 'public'
    ? ` AND EXISTS (SELECT 1 FROM article_versions v
        WHERE v.article_id = ? AND v.version = ?
          AND ${currentArticle('v.article_id', 'v.version')}
          AND (v.policy_links = '[]' OR ${validLinks('v.policy_links')}))`
    : '';
  const citationGateArgs = citationGate ? [citationId, citationVersion] : [];
  const result = await commit(ctx, {
    inboundKey:source?.key,
    action: 'ticket.reply', target: id, input,
    gate: assistId ? approval : `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
      WHERE t.id = ? AND (t.status != 'closed' ${current.ticket.incident_state && visibility==='public' ? 'OR t.requester_id=u.id' : ''})
      AND t.merged_into_id IS NULL AND ${visibleTicket}
      AND (? = 'public' OR ${staffTicket}) ${source ? ' AND t.requester_id=u.id'+source.gate : ''}${citationGate}`,
    gateArgs: assistId ? approvalArgs : [ctx.actor.id, id, visibility, ...(source?.args ?? []), ...citationGateArgs],
    // The receipt precedes replyStatements in the same transaction. Only
    // public replies increment the ticket version.
    detail: `json_object('visibility',?,'articleId',?,'articleVersion',?,
      'replyVersion',(SELECT version + ? FROM tickets WHERE id = ?)${assistId ? ",'assistId',?" : ''})`,
    detailArgs: [visibility, citationId, citationVersion, visibility === 'public' ? 1 : 0, id,
      ...(assistId ? [assistId] : [])],
    write: (event, now) => [
      ...replyStatements(ctx,event,now,id,message,visibility,citationId,citationVersion),
      ...(source ? [source.record(event,id)] : []),
      ...(assistId ? [reviewStatement(ctx, event, assistId, 'used', message)] : []),
      ...(templateId ? [templateUseStatement(ctx, { event, now, templateId, ticketId: id })] : []),
    ],
  });
  return replyResponse(ctx, id, result);
}
