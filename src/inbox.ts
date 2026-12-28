/**
 * Role-based work inbox for the existing ticket, catalog request and change
 * modules.
 *
 * This module owns only the read receipt projection in 0017_inbox_reads.sql.
 * Every item is still fetched from the module that owns the record, with that
 * module's current visibility rule, membership join and active-user gate. The
 * read receipt never stores a title or a count: after a transfer or permission
 * loss the old receipt cannot expose the target because the target is no longer
 * selected by the owning query.
 *
 * Unread and deadline are independent fields. Reading an item never hides an
 * undecided approval or an assigned work item; a later version/assignment
 * creates a new receipt key and therefore a new unread item. Terminal work is
 * excluded from the projection, which is what removes it from "my work".
 */
import { choice, field, HttpError, integer, invalid, json, jsonInput, missing, pageNumber, pageWindow, uuid } from './http.js';
import { reviewInbox } from './policy-reviews.js';
import { catalogEffectiveApproverSql } from './catalog-approver.js';
import { approvalIndependent } from './request-access.js';
import {
  createBusinessCalendar,
  createSlaPolicies,
  evaluateSla,
  type SlaState,
  type SlaTargetResult,
} from './sla-calendar.js';
import {
  activeActor, rows, staffTicket, statement, visibleTicket, type Context,
} from './store.js';

export const inboxTargetTypes = ['catalog_request', 'ticket', 'change', 'policy'] as const;
export type InboxTargetType = typeof inboxTargetTypes[number];
export const inboxFilters = ['all', 'unread', 'action', 'due'] as const;
type InboxFilter = typeof inboxFilters[number];

export interface InboxItem {
  id: string;
  type: InboxTargetType;
  targetId: string;
  number: string;
  title: string;
  state: string;
  work: string;
  actionRequired: boolean;
  unread: boolean;
  readKey: string;
  eventKey: string;
  version: number;
  updatedAt: string;
  dueAt: string | null;
  dueKind: string | null;
  overdue: boolean;
  link: string;
  canOpen: boolean;
  requester: { id: string; name: string } | null;
  assignee: { id: string; name: string } | null;
  group: { id: string; name: string } | null;
  owner: { id: string; name: string } | null;
  approver: { id: string; name: string } | null;
  reviewer: { id: string; name: string } | null;
  createdAt?: string;
  contentVersion?: number;
  revision?: number;
  plannedStart?: string;
  plannedEnd?: string;
  ticket?: { id: string; number: number; title: string; kind?: string } | null;
  stepTitle?: string | null;
  delegatedFrom?: { id: string; name: string } | null;
}

interface CatalogRow extends Record<string, unknown> {
  id: string;
  state: string;
  version: number;
  content_version: number;
  updated_at: string;
  requester_id: string;
  requester_name: string;
  manager_id: string;
  manager_name: string;
  owner_id: string;
  owner_name: string;
  item_id: string;
  revision: number;
  title: string;
  work: string;
}

interface RuntimeCatalogRow extends Record<string, unknown> {
  id: string;
  state: string;
  workflow_state: string;
  version: number;
  content_version: number;
  updated_at: string;
  requester_id: string;
  requester_name: string;
  approver_id: string | null;
  approver_name: string | null;
  step_title: string | null;
  item_id: string;
  revision: number;
  title: string;
  work: string;
  delegated: number;
}

interface TicketRow extends Record<string, unknown> {
  id: string;
  number: number;
  kind: string;
  title: string;
  status: string;
  priority: number;
  group_id: string;
  group_name: string;
  assignee_id: string | null;
  assignee_name: string | null;
  requester_id: string;
  requester_name: string;
  version: number;
  updated_at: string;
  created_at: string;
  work: string;
}

interface ChangeRow extends Record<string, unknown> {
  id: string;
  number: number;
  title: string;
  state: string;
  version: number;
  revision: number;
  planned_start: string;
  planned_end: string;
  updated_at: string;
  owner_id: string;
  owner_name: string;
  approver_id: string;
  approver_name: string;
  reviewer_id: string;
  reviewer_name: string;
  created_by: string;
  creator_name: string;
  current_approval_id: string | null;
  approval_expires_at: string | null;
  approval_decided_at: string | null;
  approval_decision: string | null;
  ticket_id: string;
  ticket_number: number;
  ticket_title: string;
  ticket_kind: string;
  work: string;
  action_required: number;
}

interface ReadRow {
  target_type: string;
  target_id: string;
  target_version: number;
  event_key: string;
}

interface TicketSlaRow {
  ticket_id: string;
  priority: number;
  first_response_minutes: number;
  resolution_minutes: number;
  calendar_revision: number;
  first_response_at: string | null;
  resolved_at: string | null;
  created_at: string;
  business_days: string;
  start_time: string;
  end_time: string;
  holidays: string;
  year_end_closure: number;
}

interface PauseRow {
  ticket_id: string;
  started_at: string;
  ended_at: string | null;
}

interface DueValue {
  dueAt: string;
  dueKind: string;
  overdue: boolean;
}

type ReadMap = Map<string, Map<number, Set<string>>>;

const catalogStaff = `(u.role IN ('agent','admin') AND (
  (r.state = 'manager' AND r.manager_id = u.id)
  OR (r.state = 'owner' AND r.owner_id = u.id AND EXISTS (
    SELECT 1 FROM catalog_owners o
    WHERE o.item_id = r.item_id AND o.approver_id = u.id
  ))
))`;
const catalogVisible = `(r.requester_id = u.id OR ${catalogStaff})`;

// The extended catalog runtime keeps its route snapshot, per-step approver and
// delegation/ handover history in 0006_approval_runtime.sql. These expressions
// are intentionally the same ones used by src/workflow-runtime.ts; the inbox
// must not fall back to the legacy manager_id/owner_id compatibility columns,
// which may name a different person for a one-step or handed-over route.
const runtimeNow = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
function runtimeApproverSql(alias: string) {
  return catalogEffectiveApproverSql(alias);
}
function runtimeDelegationSql(approver: string, actor: string) {
  return `EXISTS (SELECT 1 FROM catalog_approval_delegations d
    WHERE d.delegator_id = ${approver} AND d.delegate_id = ${actor}.id AND d.state = 'active'
      AND d.starts_at <= ${runtimeNow} AND d.ends_at >= ${runtimeNow})`;
}

// Kept textually aligned with src/changes.ts so the inbox does not invent a
// second authorization rule for the change module.
const visibleChange = `(u.role = 'admin' OR c.created_by = u.id OR c.owner_id = u.id
  OR c.approver_id = u.id OR c.reviewer_id = u.id
  OR (u.role = 'agent' AND EXISTS (
    SELECT 1 FROM change_assets ca JOIN assets a ON a.id = ca.asset_id
    WHERE ca.change_id = c.id AND EXISTS (
      SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = a.group_id))))`;

function numberText(prefix: string, value: number, width: number) {
  return `${prefix}-${String(value).padStart(width, '0')}`;
}

function ticketNumber(row: TicketRow) {
  return numberText(row.kind === 'request' ? 'REQ' : 'INC', row.number, 4);
}

function changeNumber(value: number) {
  return numberText('CHG', value, 6);
}

function linkFor(type: InboxTargetType, id: string) {
  if (type === 'catalog_request') return `#request/${encodeURIComponent(id)}`;
  if (type === 'ticket') return `#ticket/${encodeURIComponent(id)}`;
  // The stage 5 screen uses the shared workspace route; the detail id is
  // re-authorized by GET /changes/:id when opened.
  return `#changes?id=${encodeURIComponent(id)}`;
}

function targetKey(type: string, id: string) {
  return `${type}:${id}`;
}

function readState(reads: ReadRow[]): ReadMap {
  const map: ReadMap = new Map();
  for (const row of reads) {
    const key = targetKey(row.target_type, row.target_id);
    const versions = map.get(key) ?? new Map<number, Set<string>>();
    const keys = versions.get(Number(row.target_version)) ?? new Set<string>();
    keys.add(row.event_key);
    versions.set(Number(row.target_version), keys);
    map.set(key, versions);
  }
  return map;
}

function readMatches(
  reads: ReadMap, type: string, id: string, version: number, eventKey: string,
) {
  const keys = reads.get(targetKey(type, id))?.get(version);
  return Boolean(keys && (keys.has('') || keys.has(eventKey)));
}

function isRead(reads: ReadMap, item: InboxItem) {
  return readMatches(reads, item.type, item.targetId, item.version, item.eventKey);
}

async function tableNames(ctx: Context, names: readonly string[]) {
  if (!names.length) return new Set<string>();
  const placeholders = names.map(() => '?').join(',');
  const result = await rows<{ name: string }>(statement(ctx,
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`,
    ...names));
  return new Set(result.map((row) => row.name));
}

async function viewerGroups(ctx: Context) {
  return rows(statement(ctx, `SELECT g.id,g.name FROM memberships m
    JOIN support_groups g ON g.id = m.group_id AND g.active = 1
    WHERE m.user_id = ? ORDER BY g.name,g.id`, ctx.actor.id));
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function dueForTicket(row: TicketSlaRow, pauses: readonly PauseRow[], now: string): DueValue | null {
  try {
    const calendar = createBusinessCalendar({
      businessDays: parseJson<number[]>(row.business_days, [1, 2, 3, 4, 5]),
      start: row.start_time,
      end: row.end_time,
      holidays: parseJson<string[]>(row.holidays, []),
      yearEndClosure: Boolean(row.year_end_closure),
    });
    const policies = createSlaPolicies({
      [row.priority]: {
        firstResponseMinutes: row.first_response_minutes,
        resolutionMinutes: row.resolution_minutes,
      },
    });
    const state: SlaState = {
      createdAt: row.created_at,
      firstResponseAt: row.first_response_at,
      resolvedAt: row.resolved_at,
      pendingPeriods: pauses.map((pause) => ({ startedAt: pause.started_at, endedAt: pause.ended_at })),
    };
    const evaluation = evaluateSla(calendar, policies, row.priority, state, now);
    const targets: Array<[string, SlaTargetResult]> = [
      ['first_response', evaluation.firstResponse],
      ['resolution', evaluation.resolution],
    ];
    const open = targets.filter(([, target]) =>
      target.completedAt === null && target.status !== 'met' && target.status !== 'missed');
    if (!open.length) return null;
    open.sort((left, right) => Date.parse(left[1].dueAt) - Date.parse(right[1].dueAt));
    return {
      dueAt: open[0][1].dueAt,
      dueKind: open[0][0],
      overdue: open[0][1].status === 'overdue',
    };
  } catch {
    // A malformed calendar must not hide the whole inbox. The item remains
    // visible with no deadline rather than leaking a partial evaluation.
    return null;
  }
}

// Pass IDs in one JSON parameter to stay within D1's bind limit. Evaluate
// each batch before fetching the next, including pauses on older tickets.
const dueBatch = 500;

async function ticketDue(ctx: Context, ids: string[], now: string) {
  const result = new Map<string, DueValue>();
  for (let offset = 0; offset < ids.length; offset += dueBatch) {
    const batch = JSON.stringify(ids.slice(offset, offset + dueBatch));
    const [slas, pauses] = await Promise.all([
      rows<TicketSlaRow>(statement(ctx, `SELECT s.ticket_id,s.priority,s.first_response_minutes,
        s.resolution_minutes,s.calendar_revision,s.first_response_at,s.resolved_at,s.created_at,
        c.business_days,c.start_time,c.end_time,c.holidays,c.year_end_closure
        FROM ticket_sla s JOIN sla_calendar_revisions c ON c.revision = s.calendar_revision
        WHERE s.ticket_id IN (SELECT value FROM json_each(?))`, batch)),
      rows<PauseRow>(statement(ctx, `SELECT ticket_id,started_at,ended_at FROM ticket_sla_pauses
        WHERE ticket_id IN (SELECT value FROM json_each(?)) ORDER BY ticket_id,started_at,id`, batch)),
    ]);
    const grouped = new Map<string, PauseRow[]>();
    for (const pause of pauses) {
      const list = grouped.get(pause.ticket_id) ?? [];
      list.push(pause);
      grouped.set(pause.ticket_id, list);
    }
    for (const sla of slas) {
      const due = dueForTicket(sla, grouped.get(sla.ticket_id) ?? [], now);
      if (due) result.set(sla.ticket_id, due);
    }
  }
  return result;
}

async function catalogItems(ctx: Context, reads: ReadMap) {
  const result = await rows<CatalogRow>(statement(ctx, `SELECT r.id,r.state,r.version,
    r.content_version,r.updated_at,r.requester_id,requester.name AS requester_name,
    r.manager_id,manager.name AS manager_name,r.owner_id,owner.name AS owner_name,
    r.item_id,r.catalog_revision AS revision,v.title,
    CASE WHEN r.requester_id = u.id THEN 'own_request' ELSE 'approval' END AS work
    FROM catalog_requests r
    JOIN catalog_revisions v ON v.item_id = r.item_id AND v.revision = r.catalog_revision
    JOIN users requester ON requester.id = r.requester_id
    LEFT JOIN users manager ON manager.id = r.manager_id
    LEFT JOIN users owner ON owner.id = r.owner_id
    JOIN users u ON ${activeActor}
    WHERE r.route_json IS NULL AND r.state IN ('manager','owner','returned') AND ${catalogVisible}
    ORDER BY r.updated_at DESC,r.id`, ctx.actor.id));
  return result.map((row): InboxItem => {
    const work = row.work === 'own_request' ? 'own_request' : 'approval';
    const eventKey = `${row.state}:${row.content_version}`;
    const unread = !readMatches(reads, 'catalog_request', row.id, row.version, eventKey);
    return {
      id: targetKey('catalog_request', row.id),
      type: 'catalog_request',
      targetId: row.id,
      number: row.id,
      title: row.title,
      state: row.state,
      work,
      actionRequired: work === 'approval' || (work === 'own_request' && row.state === 'returned'),
      unread,
      readKey: `${row.version}:${eventKey}`,
      eventKey,
      version: row.version,
      updatedAt: row.updated_at,
      dueAt: null,
      dueKind: null,
      overdue: false,
      link: linkFor('catalog_request', row.id),
      canOpen: true,
      requester: { id: row.requester_id, name: row.requester_name },
      assignee: null,
      group: null,
      owner: { id: row.owner_id, name: row.owner_name },
      approver: { id: row.manager_id, name: row.manager_name },
      reviewer: null,
      contentVersion: row.content_version,
      revision: row.revision,
    };
  });
}

async function runtimeCatalogItems(ctx: Context, reads: ReadMap, home: boolean) {
  // The desk queue owns a receipt until nomination. A resubmission can
  // retain a 'returned' catalog row while its workflow is back in routing.
  // Read both sources in the same statement so a handoff cannot duplicate
  // or hide a request. Never include form answers or routing reasons.
  const routing = home && ctx.company ? `UNION ALL
      SELECT q.id,q.item_id,q.catalog_revision,q.requester_id,q.state,q.state,
        NULL,q.version,q.content_version,q.updated_at,NULL,NULL
      FROM surf_manager_queue q WHERE q.state='routing' AND q.requester_id=?` : '';
  const result = await rows<RuntimeCatalogRow>(statement(ctx, `WITH current_request AS (
      SELECT r.id,r.item_id,r.catalog_revision,r.requester_id,r.state,r.workflow_state,
        r.step_index,r.version,r.content_version,r.updated_at,r.route_json,
        ${runtimeApproverSql('r')} AS approver_id
      FROM catalog_requests r WHERE r.route_json IS NOT NULL AND r.workflow_state IS NOT 'routing'
      ${routing}
    )
    SELECT c.id,c.state,c.workflow_state,c.version,c.content_version,c.updated_at,
      c.requester_id,requester.name AS requester_name,c.approver_id,
      approver.name AS approver_name,
      json_extract(c.route_json,'$.steps[' || COALESCE(c.step_index,0) || '].title') AS step_title,
      c.item_id,c.catalog_revision AS revision,v.title,
      CASE WHEN c.requester_id = u.id THEN 'own_request' ELSE 'approval' END AS work,
      CASE WHEN c.approver_id != u.id AND ${runtimeDelegationSql('c.approver_id', 'u')}
        THEN 1 ELSE 0 END AS delegated
    FROM current_request c
    JOIN users u ON ${activeActor}
    JOIN catalog_revisions v ON v.item_id = c.item_id AND v.revision = c.catalog_revision
    JOIN users requester ON requester.id = c.requester_id
    LEFT JOIN users approver ON approver.id = c.approver_id
    WHERE (c.workflow_state LIKE 'step-%' OR (c.requester_id = u.id AND c.state IN ('returned','routing')))
      AND (c.requester_id = u.id OR (u.role IN ('agent','admin')
        AND c.requester_id != u.id AND c.workflow_state LIKE 'step-%'
        AND (c.approver_id = u.id OR ${runtimeDelegationSql('c.approver_id', 'u')})
        AND ${approvalIndependent('c', 'u.id', 'c.approver_id')}))
    ORDER BY c.updated_at DESC,c.id`, ...(routing ? [ctx.actor.id] : []), ctx.actor.id));
  return result.map((row): InboxItem => {
    const work = row.work === 'own_request' ? 'own_request' : 'approval';
    const eventKey = `${row.state}:${row.content_version}:${row.step_title ?? ''}`;
    const unread = !readMatches(reads, 'catalog_request', row.id, row.version, eventKey);
    const approver = row.approver_id
      ? { id: row.approver_id, name: row.approver_name ?? row.approver_id }
      : null;
    return {
      id: targetKey('catalog_request', row.id),
      type: 'catalog_request',
      targetId: row.id,
      number: row.id,
      title: row.title,
      state: row.state,
      work,
      actionRequired: work === 'approval' || (work === 'own_request' && row.state === 'returned'),
      unread,
      readKey: `${row.version}:${eventKey}`,
      eventKey,
      version: row.version,
      updatedAt: row.updated_at,
      dueAt: null,
      dueKind: null,
      overdue: false,
      link: linkFor('catalog_request', row.id),
      canOpen: true,
      requester: { id: row.requester_id, name: row.requester_name },
      assignee: null,
      group: null,
      owner: null,
      approver,
      reviewer: null,
      contentVersion: row.content_version,
      revision: row.revision,
      stepTitle: row.step_title,
      delegatedFrom: Number(row.delegated) === 1 ? approver : null,
    };
  });
}

async function ticketItems(
  ctx: Context, reads: ReadMap, slaTables: boolean, now: string,
) {
  if (ctx.actor.role === 'requester') return [] as InboxItem[];
  const result = await rows<TicketRow>(statement(ctx, `SELECT t.id,t.number,t.kind,t.title,
    t.status,t.priority,t.group_id,g.name AS group_name,t.assignee_id,
    assigned.name AS assignee_name,t.requester_id,requester.name AS requester_name,
    t.version,t.updated_at,t.created_at,
    CASE WHEN t.assignee_id = u.id THEN 'assigned_work' ELSE 'group_work' END AS work
    FROM tickets t JOIN support_groups g ON g.id = t.group_id
    LEFT JOIN users assigned ON assigned.id = t.assignee_id
    JOIN users requester ON requester.id = t.requester_id
    JOIN users u ON ${activeActor}
    WHERE t.status IN ('open','pending') AND t.merged_into_id IS NULL
    AND ${visibleTicket}
    AND u.role IN ('agent','admin')
    AND (t.assignee_id = u.id OR (t.assignee_id IS NULL AND u.role = 'agent' AND ${staffTicket}))
    ORDER BY t.updated_at DESC,t.number DESC`, ctx.actor.id));
  const due = slaTables ? await ticketDue(ctx, result.map((row) => row.id), now) : new Map<string, DueValue>();
  return result.map((row): InboxItem => {
    const value = due.get(row.id) ?? null;
    const eventKey = `${row.status}:${row.assignee_id ?? ''}:${row.group_id}`;
    return {
      id: targetKey('ticket', row.id),
      type: 'ticket',
      targetId: row.id,
      number: ticketNumber(row),
      title: row.title,
      state: row.status,
      work: row.work,
      actionRequired: true,
      unread: !readMatches(reads, 'ticket', row.id, row.version, eventKey),
      readKey: `${row.version}:${eventKey}`,
      eventKey,
      version: row.version,
      updatedAt: row.updated_at,
      dueAt: value?.dueAt ?? null,
      dueKind: value?.dueKind ?? null,
      overdue: value?.overdue ?? false,
      link: linkFor('ticket', row.id),
      canOpen: true,
      requester: { id: row.requester_id, name: row.requester_name },
      assignee: row.assignee_id ? { id: row.assignee_id, name: row.assignee_name ?? row.assignee_id } : null,
      group: { id: row.group_id, name: row.group_name },
      owner: null,
      approver: null,
      reviewer: null,
      createdAt: row.created_at,
    };
  });
}

async function changeItems(ctx: Context, reads: ReadMap) {
  if (ctx.actor.role === 'requester') return [] as InboxItem[];
  const result = await rows<ChangeRow>(statement(ctx, `SELECT c.id,c.number,c.title,c.state,
    c.version,c.revision,c.planned_start,c.planned_end,c.updated_at,
    c.owner_id,owner.name AS owner_name,c.approver_id,approver.name AS approver_name,
    c.reviewer_id,reviewer.name AS reviewer_name,c.created_by,creator.name AS creator_name,
    c.current_approval_id,ap.expires_at AS approval_expires_at,
    d.decided_at AS approval_decided_at,d.decision AS approval_decision,
    c.ticket_id,t.number AS ticket_number,t.title AS ticket_title,t.kind AS ticket_kind,
    CASE
      WHEN c.state = 'review' AND c.approver_id = u.id THEN 'change_approval'
      WHEN c.state IN ('approved','scheduled') AND c.owner_id = u.id THEN 'change_schedule'
      WHEN c.state = 'in_progress' AND c.owner_id = u.id THEN 'change_work'
      WHEN c.state IN ('completed','failed','rolled_back') AND c.reviewer_id = u.id THEN 'change_review'
      WHEN c.state = 'draft' THEN 'change_draft'
      ELSE 'change_plan'
    END AS work,
    CASE
      WHEN c.state = 'review' AND c.approver_id = u.id
        AND ap.id IS NOT NULL AND d.id IS NULL THEN 1
      WHEN c.state IN ('approved','scheduled','in_progress') AND c.owner_id = u.id THEN 1
      WHEN c.state IN ('completed','failed','rolled_back') AND c.reviewer_id = u.id
        AND NOT EXISTS (SELECT 1 FROM change_reviews review WHERE review.change_id = c.id) THEN 1
      WHEN c.state = 'draft' AND (c.created_by = u.id OR c.owner_id = u.id) THEN 1
      ELSE 0
    END AS action_required
    FROM changes c
    JOIN users u ON ${activeActor}
    JOIN users owner ON owner.id = c.owner_id
    JOIN users approver ON approver.id = c.approver_id
    JOIN users reviewer ON reviewer.id = c.reviewer_id
    JOIN users creator ON creator.id = c.created_by
    JOIN tickets t ON t.id = c.ticket_id
    LEFT JOIN change_approvals ap ON ap.id = c.current_approval_id
    LEFT JOIN change_decisions d ON d.approval_id = ap.id
    WHERE ${visibleChange}
    AND (
      (c.state = 'draft' AND (c.created_by = u.id OR c.owner_id = u.id))
      OR (c.state = 'review' AND (c.approver_id = u.id OR c.owner_id = u.id
        OR c.created_by = u.id OR c.reviewer_id = u.id))
      OR (c.state IN ('approved','scheduled','in_progress')
        AND (c.owner_id = u.id OR c.approver_id = u.id OR c.reviewer_id = u.id OR c.created_by = u.id))
      OR (c.state IN ('completed','failed','rolled_back') AND c.reviewer_id = u.id)
    )
    ORDER BY c.planned_start,c.updated_at DESC,c.number DESC`, ctx.actor.id));
  return result.map((row): InboxItem => {
    const approvalPending = row.state === 'review' && row.approver_id === ctx.actor.id
      && row.current_approval_id !== null && row.approval_decided_at === null;
    const dueAt = approvalPending && row.approval_expires_at
      ? row.approval_expires_at
      : ['approved', 'scheduled', 'in_progress'].includes(row.state)
        ? row.planned_end
        : null;
    const eventKey = `${row.state}:${row.current_approval_id ?? ''}:${row.revision}`;
    return {
      id: targetKey('change', row.id),
      type: 'change',
      targetId: row.id,
      number: changeNumber(row.number),
      title: row.title,
      state: row.state,
      work: row.work,
      actionRequired: Number(row.action_required) === 1,
      unread: !readMatches(reads, 'change', row.id, row.version, eventKey),
      readKey: `${row.version}:${eventKey}`,
      eventKey,
      version: row.version,
      updatedAt: row.updated_at,
      dueAt,
      dueKind: dueAt === null ? null : approvalPending ? 'approval_expiry' : 'change_end',
      overdue: dueAt !== null && Date.parse(dueAt) < Date.now(),
      link: linkFor('change', row.id),
      canOpen: true,
      requester: null,
      assignee: null,
      group: null,
      owner: { id: row.owner_id, name: row.owner_name },
      approver: { id: row.approver_id, name: row.approver_name },
      reviewer: { id: row.reviewer_id, name: row.reviewer_name },
      revision: row.revision,
      plannedStart: row.planned_start,
      plannedEnd: row.planned_end,
      ticket: {
        id: row.ticket_id,
        number: row.ticket_number,
        title: row.ticket_title,
        kind: row.ticket_kind,
      },
    };
  });
}

// Home uses only requests, approvals and changes. Avoid evaluating the
// entire ticket SLA queue and loading read receipts on either home screen.
export function inboxSnapshot(ctx: Context, now: string) {
  return collect(ctx, now, true);
}

async function collect(ctx: Context, now: string, home = false) {
  const tables = await tableNames(ctx, [
    'ticket_sla', 'sla_calendar_revisions', 'ticket_sla_pauses',
    'changes', 'change_approvals', 'change_decisions', 'change_reviews',
    'change_assets', 'assets', 'policy_review_reads',
    'catalog_approval_delegations', 'catalog_approver_handovers',
  ]);
  const slaTables = tables.has('ticket_sla') && tables.has('sla_calendar_revisions')
    && tables.has('ticket_sla_pauses');
  const runtimeCatalogTables = tables.has('catalog_approval_delegations')
    && tables.has('catalog_approver_handovers');
  const changeTables = tables.has('changes') && tables.has('change_approvals')
    && tables.has('change_decisions') && tables.has('change_reviews')
    && tables.has('change_assets') && tables.has('assets');
  const reviews=tables.has('policy_review_reads') && ctx.actor.role!=='requester';
  const [readRows, groups, catalog, runtimeCatalog, tickets, changes, policies] = await Promise.all([
    home ? [] : rows<ReadRow>(statement(ctx, `SELECT target_type,target_id,target_version,event_key
      FROM inbox_reads WHERE user_id = ?1 ${reviews?"UNION ALL SELECT 'policy',version_id,seq,event_key FROM policy_review_reads WHERE user_id=?1":''}`, ctx.actor.id)),
    home ? [] : viewerGroups(ctx),
    catalogItems(ctx, new Map()),
    runtimeCatalogTables ? runtimeCatalogItems(ctx, new Map(), home) : Promise.resolve([] as InboxItem[]),
    home ? [] : ticketItems(ctx, new Map(), slaTables, now),
    changeTables ? changeItems(ctx, new Map()) : Promise.resolve([] as InboxItem[]),
    !home && reviews ? reviewInbox(ctx) : [],
  ]);
  const reads = readState(readRows);
  const items = [...catalog, ...runtimeCatalog, ...tickets, ...changes, ...policies].map((item) => ({
    ...item,
    unread: !isRead(reads, item),
  }));
  const counts = {
    total: items.length,
    unread: items.filter((item) => item.unread).length,
    action: items.filter((item) => item.actionRequired).length,
    due: items.filter((item) => item.dueAt !== null).length,
    overdue: items.filter((item) => item.overdue).length,
  };
  return {
    asOf: now,
    viewer: {
      id: ctx.actor.id,
      role: ctx.actor.role,
      groups,
    },
    counts,
    items,
  };
}

function sortItems(items: InboxItem[]) {
  return items.sort((left, right) => {
    if (left.unread !== right.unread) return left.unread ? -1 : 1;
    if (left.actionRequired !== right.actionRequired) return left.actionRequired ? -1 : 1;
    const leftDue = left.dueAt === null ? Number.POSITIVE_INFINITY : Date.parse(left.dueAt);
    const rightDue = right.dueAt === null ? Number.POSITIVE_INFINITY : Date.parse(right.dueAt);
    if (leftDue !== rightDue) return leftDue - rightDue;
    return right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id);
  });
}

function queryChoice<T extends string>(url: URL, key: string, values: readonly T[]): T | null {
  const value = url.searchParams.get(key);
  if (value === null || value === '') return null;
  return choice(value, values);
}

export async function inboxList(ctx: Context, url: URL) {
  const requested = pageNumber(url);
  const filter = queryChoice(url, 'filter', inboxFilters) ?? 'all';
  const type = queryChoice(url, 'type', inboxTargetTypes);
  const term = field(url.searchParams.get('q') ?? '', '検索語', 80, 0).toLowerCase();
  const limitValue = url.searchParams.get('limit');
  const limit = limitValue === null || limitValue === ''
    ? 100
    : Math.min(integer(Number(limitValue), 1, 200), 200);
  const snapshot = await collect(ctx, new Date().toISOString());
  let items = snapshot.items;
  if (type) items = items.filter((item) => item.type === type);
  if (term !== '') {
    items = items.filter((item) =>
      item.title.toLowerCase().includes(term)
      || item.number.toLowerCase().includes(term)
      || item.targetId.toLowerCase().includes(term));
  }
  if (filter === 'unread') items = items.filter((item) => item.unread);
  if (filter === 'action') items = items.filter((item) => item.actionRequired);
  if (filter === 'due') items = items.filter((item) => item.dueAt !== null);
  const matched = items.length;
  const { page, pages, offset } = pageWindow(matched, limit, requested);
  return json({
    ...snapshot,
    filter,
    type,
    matched, page, pages,
    truncated: page < pages,
    items: sortItems(items).slice(offset, offset + limit),
  });
}

export async function inboxRead(ctx: Context) {
  const body = await jsonInput(ctx.request, [
    'targetType', 'targetId', 'targetVersion', 'version', 'eventKey',
  ]);
  const targetType = choice(body.targetType, inboxTargetTypes);
  const targetId = field(body.targetId, '対象', 36);
  if (!uuid.test(targetId)) invalid('対象を確認してください。');
  const requestedEventKey = body.eventKey === undefined
    ? '' : field(body.eventKey, 'イベント', 80, 0);
  const versionInput = body.targetVersion === undefined ? body.version : body.targetVersion;
  const snapshot = await collect(ctx, new Date().toISOString());
  const item = snapshot.items.find((entry) => entry.type === targetType && entry.targetId === targetId);
  if (!item) missing();
  ctx.auditTargetId = item.targetId;
  if (versionInput !== undefined) {
    const expected = integer(versionInput, 1, 2_147_483_647);
    if (expected !== item.version) {
      throw new HttpError(409, 'CONFLICT', '対象が更新されました。最新の受信箱を確認してください。');
    }
  }
  if (requestedEventKey !== '' && requestedEventKey !== item.eventKey) {
    throw new HttpError(409, 'CONFLICT', '対象の担当イベントが更新されました。最新の受信箱を確認してください。');
  }
  const eventKey = requestedEventKey || item.eventKey;
  const readAt = new Date().toISOString();
  if(targetType==='policy') {
    await statement(ctx, `INSERT INTO policy_review_reads(user_id,version_id,seq,event_key,read_at)
      VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING`,ctx.actor.id,targetId,item.version,eventKey,readAt).run();
  } else await statement(ctx, `INSERT INTO inbox_reads
    (user_id,target_type,target_id,target_version,event_key,read_at)
    VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
  ctx.actor.id, targetType, targetId, item.version, eventKey, readAt).run();
  const unread = item.unread;
  return json({
    ok: true,
    targetType,
    targetId,
    targetVersion: item.version,
    eventKey,
    readKey: item.readKey,
    readAt,
    item: { ...item, unread: false },
    counts: {
      ...snapshot.counts,
      unread: Math.max(0, snapshot.counts.unread - (unread ? 1 : 0)),
    },
  });
}

const prefix = '/api/v1/';

export function inboxRoute(ctx: Context, url: URL): Response | Promise<Response> | undefined {
  if (!url.pathname.startsWith(prefix)) return undefined;
  const path = url.pathname.slice(prefix.length).split('/');
  if (path.some((part) => part === '')) return undefined;
  const [collection, action] = path;
  if (collection !== 'inbox') return undefined;
  const method = ctx.request.method;
  if (path.length === 1) {
    if (method === 'GET') return inboxList(ctx, url);
    return undefined;
  }
  if (path.length === 2 && action === 'read' && method === 'POST') return inboxRead(ctx);
  return undefined;
}

export const inboxApiRoutes = Object.freeze([
  'GET /api/v1/inbox',
  'POST /api/v1/inbox/read',
]);
