import { forbidden, invalid, json, pageNumber, pageWindow } from './http.js';
import { inboxSnapshot } from './inbox.js';
import { auditorGrantFor, auditorLogWindow } from './governance.js';
import { parseCalendar } from './reports.js';
import { completedBusinessMinutes, type BusinessCalendar } from './sla-calendar.js';
import { activeActor, rows, statement, visibleTicket, type Context } from './store.js';
import { portalTopics, recentArticles } from './articles.js';
import { recentTickets, todayQueue } from './tickets.js';
import { portalOutages } from './outages.js';

const MAX_TIME = '9999-12-31T23:59:59.999Z';
export const HOME_TICKET_LIMIT = 6;
export const HOME_ARTICLE_LIMIT = 4;

interface CalendarRow {
  revision: number;
  business_days: string;
  start_time: string;
  end_time: string;
  holidays: string;
  year_end_closure: number;
}

interface StatusRow {
  status: string;
  count: number;
}

interface ResolvedRow {
  ticket_id: string;
  status: string;
  created_at: string;
  resolved_at: string;
  calendar_revision: number;
}

interface PauseRow {
  ticket_id: string;
  started_at: string;
  ended_at: string | null;
}

export interface HomeCounts {
  total: number;
  unresolved: number;
  open: number;
  pending: number;
  resolved: number;
  closed: number;
  resolved_total: number;
  mttr_hours: number | null;
}

function zeroCounts(): HomeCounts {
  return {
    total: 0, unresolved: 0, open: 0, pending: 0, resolved: 0, closed: 0,
    resolved_total: 0, mttr_hours: null,
  };
}

function round(value: number, digits = 1) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

// The status-count scan and the MTTR scan use this same validity filter so home
// keeps the report's meaning: a row with a missing calendar or an invalid SLA
// state is not part of the valid-data counts. The filter is deliberately
// aggregate-only; it never computes a target deadline or per-dimension report.
function validState(asOf: string) {
  return {
    sql: `s.created_at <= ?
      AND (s.first_response_at IS NULL OR (s.first_response_at >= s.created_at AND s.first_response_at <= ?))
      AND (s.resolved_at IS NULL OR (s.resolved_at >= s.created_at AND s.resolved_at <= ?))
      AND NOT EXISTS (SELECT 1 FROM ticket_sla_pauses invalid_pause
        WHERE invalid_pause.ticket_id = s.ticket_id AND (
          invalid_pause.started_at < s.created_at
          OR invalid_pause.started_at > ?
          OR (invalid_pause.ended_at IS NOT NULL AND (
            invalid_pause.ended_at < invalid_pause.started_at OR invalid_pause.ended_at > ?))
        ))`,
    args: [asOf, asOf, asOf, asOf, asOf],
  };
}

export async function homeCounts(ctx: Context): Promise<HomeCounts> {
  const grant = await auditorGrantFor(ctx.db, ctx.actor.id);
  const window = auditorLogWindow(grant);
  if (window.from > window.to) return zeroCounts();
  const now = new Date();
  const asOf = window.to === MAX_TIME
    ? now.toISOString()
    : new Date(Math.min(now.getTime(), Date.parse(window.to))).toISOString();
  const valid = validState(asOf);
  const where = [
    `s.created_at >= ?`, `s.created_at <= ?`, visibleTicket, valid.sql,
  ];
  const args = [ctx.actor.id, window.from, window.to, ...valid.args];
  const whereSql = where.join(' AND ');
  const [statusResult, resolvedResult, pauseResult, calendarResult] = await Promise.all([
    statement(ctx, `SELECT t.status AS status,COUNT(*) AS count
      FROM ticket_sla s JOIN tickets t ON t.id = s.ticket_id
      JOIN support_groups g ON g.id = t.group_id
      JOIN sla_calendar_revisions c ON c.revision = s.calendar_revision
      JOIN users u ON ${activeActor}
      WHERE ${whereSql}
      GROUP BY t.status`, ...args).all<StatusRow>(),
    statement(ctx, `SELECT s.ticket_id,t.status,s.created_at,s.resolved_at,s.calendar_revision
      FROM ticket_sla s JOIN tickets t ON t.id = s.ticket_id
      JOIN support_groups g ON g.id = t.group_id
      JOIN sla_calendar_revisions c ON c.revision = s.calendar_revision
      JOIN users u ON ${activeActor}
      WHERE ${whereSql} AND s.resolved_at IS NOT NULL
      ORDER BY s.resolved_at,s.ticket_id`, ...args).all<ResolvedRow>(),
    statement(ctx, `SELECT p.ticket_id,p.started_at,p.ended_at
      FROM ticket_sla_pauses p
      JOIN ticket_sla s ON s.ticket_id = p.ticket_id
      JOIN tickets t ON t.id = s.ticket_id
      JOIN support_groups g ON g.id = t.group_id
      JOIN sla_calendar_revisions c ON c.revision = s.calendar_revision
      JOIN users u ON ${activeActor}
      WHERE ${whereSql} AND s.resolved_at IS NOT NULL
      ORDER BY p.ticket_id,p.started_at`, ...args).all<PauseRow>(),
    statement(ctx, `SELECT revision,business_days,start_time,end_time,holidays,year_end_closure
      FROM sla_calendar_revisions ORDER BY revision`).all<CalendarRow>(),
  ]);

  const statusCounts = { open: 0, pending: 0, resolved: 0, closed: 0 };
  let total = 0;
  for (const row of statusResult.results) {
    const count = Number(row.count);
    total += count;
    if (Object.hasOwn(statusCounts, row.status)) {
      statusCounts[row.status as keyof typeof statusCounts] += count;
    }
  }

  const calendars = new Map<number, BusinessCalendar>();
  for (const row of calendarResult.results) calendars.set(Number(row.revision), parseCalendar(row));
  const pauses = new Map<string, PauseRow[]>();
  for (const pause of pauseResult.results) {
    const list = pauses.get(pause.ticket_id) ?? [];
    list.push(pause);
    pauses.set(pause.ticket_id, list);
  }

  let sample = 0;
  let sum = 0;
  const skipped: string[] = [];
  for (const row of resolvedResult.results) {
    const calendar = calendars.get(Number(row.calendar_revision));
    if (!calendar) {
      skipped.push(row.status);
      continue;
    }
    try {
      sum += completedBusinessMinutes(calendar, {
        createdAt: row.created_at,
        pendingPeriods: (pauses.get(row.ticket_id) ?? []).map((pause) => ({
          startedAt: pause.started_at,
          endedAt: pause.ended_at,
        })),
      }, row.resolved_at, asOf);
      sample += 1;
    } catch (error) {
      if (error instanceof RangeError || error instanceof TypeError) {
        // Match the report: an invalid row is omitted from valid-data metrics.
        skipped.push(row.status);
        continue;
      }
      throw error;
    }
  }
  for (const status of skipped) {
    total = Math.max(0, total - 1);
    if (Object.hasOwn(statusCounts, status)) {
      statusCounts[status as keyof typeof statusCounts] = Math.max(
        0, statusCounts[status as keyof typeof statusCounts] - 1,
      );
    }
  }

  return {
    total,
    unresolved: statusCounts.open + statusCounts.pending,
    open: statusCounts.open,
    pending: statusCounts.pending,
    resolved: statusCounts.resolved,
    closed: statusCounts.closed,
    resolved_total: statusCounts.resolved + statusCounts.closed,
    mttr_hours: sample ? round(sum / sample / 60, 1) : null,
  };
}

export async function homeMetrics(ctx: Context) {
  return json({ counts: await homeCounts(ctx) });
}

export async function homeRecent(ctx: Context) {
  const [tickets, articles] = await Promise.all([
    recentTickets(ctx, HOME_TICKET_LIMIT),
    recentArticles(ctx, HOME_ARTICLE_LIMIT),
  ]);
  return json({ tickets, articles });
}

export async function home(ctx: Context) {
  const [counts, tickets, articles] = await Promise.all([
    homeCounts(ctx),
    recentTickets(ctx, HOME_TICKET_LIMIT),
    recentArticles(ctx, HOME_ARTICLE_LIMIT),
  ]);
  return json({ counts, tickets, articles });
}

export const TODAY_QUEUE_LIMIT = 10;
export const TODAY_SOON_MINUTES = 240;
const TODAY_SIDE_LIMIT = 5;

function dayBound(value: string | null, label: string) {
  if (value === null || value === '') return null;
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return invalid(`${label}を確認してください。`);
  return new Date(at).toISOString();
}

// The staff home: the viewer's deadline queue, the saved-view counts it links
// to, approvals waiting on the viewer and the viewer's changes planned for the
// given day. Every part reuses an authorized read (the ticket views and the
// inbox snapshot), so nothing outside the viewer's reach is listed or counted.
export async function homeToday(ctx: Context, url: URL) {
  if (ctx.actor.role === 'requester') return forbidden();
  const now = new Date().toISOString();
  const from = dayBound(url.searchParams.get('from'), '一日の始まり') ?? now;
  const to = dayBound(url.searchParams.get('to'), '一日の終わり') ??
    new Date(Date.parse(now) + 24 * 60 * 60 * 1000).toISOString();
  if (to <= from || Date.parse(to) - Date.parse(from) > 48 * 60 * 60 * 1000) {
    return invalid('表示する日を確認してください。');
  }
  // The same default group as the ticket list: the first active group the
  // viewer may manage, by name.
  const group = await statement(ctx, `SELECT g.id,g.name FROM support_groups g JOIN users u ON ${activeActor}
    WHERE g.active = 1 AND (u.role = 'admin' OR EXISTS (
      SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = g.id))
    ORDER BY g.name,g.id LIMIT 1`, ctx.actor.id).first<{ id: string; name: string }>();
  const groupId = group?.id ?? null;
  // The view counts (GET /tickets/views) read every open deadline; the page
  // asks for them after it is drawn, so they are not part of this response.
  const [queue, inbox] = await Promise.all([
    todayQueue(ctx, groupId, TODAY_QUEUE_LIMIT, TODAY_SOON_MINUTES),
    inboxSnapshot(ctx, now),
  ]);
  const approvals = inbox.items
    .filter((item) => item.actionRequired && (item.work === 'approval' || item.work === 'change_approval'))
    .sort((left, right) => (left.dueAt ?? '9999') < (right.dueAt ?? '9999') ? -1
      : (left.dueAt ?? '9999') > (right.dueAt ?? '9999') ? 1 : right.updatedAt.localeCompare(left.updatedAt));
  const changes = inbox.items
    .filter((item) => item.type === 'change' && item.plannedStart && item.plannedStart < to &&
      (item.plannedEnd ?? item.plannedStart) >= from && !['completed', 'failed', 'rolled_back', 'cancelled'].includes(item.state))
    .sort((left, right) => String(left.plannedStart).localeCompare(String(right.plannedStart)));
  const side = (item: (typeof inbox.items)[number]) => ({
    id: item.targetId, type: item.type, number: item.number, title: item.title, state: item.state,
    link: item.link, dueAt: item.dueAt, overdue: item.overdue, stepTitle: item.stepTitle ?? null,
    plannedStart: item.plannedStart ?? null, plannedEnd: item.plannedEnd ?? null, ticket: item.ticket ?? null,
  });
  return json({
    asOf: now,
    group: group ?? null,
    queue,
    approvals: { total: approvals.length, items: approvals.slice(0, TODAY_SIDE_LIMIT).map(side) },
    changes: { total: changes.length, items: changes.slice(0, TODAY_SIDE_LIMIT).map(side) },
  });
}

export const PORTAL_REQUEST_LIMIT = 8;
const PORTAL_SERVICE_LIMIT = 3;
const PORTAL_RESOLVED_DAYS = 7;

interface PortalTicketRow extends Record<string, unknown> {
  total: number;
  waiting_count: number;
  incident_state: string | null;
  waiting: number;
  id: string;
  number: number;
  kind: string;
  title: string;
  status: string;
  updated_at: string;
  assignee: string | null;
  reply_author: string | null;
  reply_body: string | null;
}

// The requester home: the viewer's own open (and recently resolved) tickets
// and catalog requests, each with the next step instead of a bare state. The
// question quoted is the latest public reply from the support side; private
// memos are never read and no support group is named. Catalog requests
// come from the inbox snapshot, so their approval stage follows the same rule.
export async function homePortal(ctx: Context, url: URL) {
  const requested = pageNumber(url);
  const now = new Date();
  const since = new Date(now.getTime() - PORTAL_RESOLVED_DAYS * 86_400_000).toISOString();
  // Count the entire visible set. Only the first page * size tickets in
  // this same order can enter the requested page after merging requests.
  const prefix = Math.min(Number.MAX_SAFE_INTEGER, requested * PORTAL_REQUEST_LIMIT);
  const [tickets, inbox, articles, services, outages, topics] = await Promise.all([
    rows<PortalTicketRow>(statement(ctx, `WITH candidates AS (
        SELECT t.id,t.number,t.kind,t.title,t.status,t.updated_at,t.assignee_id,t.requester_id,
          ${ctx.company ? 'i.state' : 'NULL'} AS incident_state,
          ${ctx.company ? "coalesce(i.state='waiting_user',t.status='pending')" : "t.status='pending'"} AS waiting
        FROM tickets t JOIN users u ON ${activeActor}
        ${ctx.company ? 'LEFT JOIN surf_incidents i ON i.ticket_id=t.id' : ''}
        WHERE t.requester_id = u.id AND t.merged_into_id IS NULL AND ${visibleTicket}
          AND (t.status IN ('open','pending') OR (t.status = 'resolved' AND t.updated_at >= ?))
      ), ranked AS (
        SELECT *,count(*) OVER () AS total,sum(waiting) OVER () AS waiting_count FROM candidates
        ORDER BY waiting DESC,(status='resolved'),updated_at DESC,number DESC LIMIT ?
      )
      SELECT t.*,assigned.name AS assignee,author.name AS reply_author,substr(r.body,1,160) AS reply_body
      FROM ranked t LEFT JOIN users assigned ON assigned.id = t.assignee_id
      LEFT JOIN replies r ON r.id = CASE WHEN t.waiting THEN (SELECT last.id FROM replies last WHERE last.ticket_id = t.id
        AND last.visibility = 'public' AND last.author_id != t.requester_id
        AND NOT EXISTS (SELECT 1 FROM draflow_notice_replies n WHERE n.reply_id=last.id)
        ORDER BY last.created_at DESC, last.rowid DESC LIMIT 1) END
      LEFT JOIN users author ON author.id = r.author_id
      ORDER BY t.waiting DESC,(t.status='resolved'),t.updated_at DESC,t.number DESC`, ctx.actor.id, since, prefix)),
    inboxSnapshot(ctx, now.toISOString()),
    recentArticles(ctx, HOME_ARTICLE_LIMIT),
    rows<Record<string, unknown>>(statement(ctx, `SELECT v.item_id,v.title,v.summary
      FROM catalog_items i JOIN catalog_revisions v ON v.item_id = i.item_id AND v.revision = i.current_revision
      JOIN support_groups g ON g.id = v.fulfillment_group_id AND g.active = 1 JOIN users u ON ${activeActor}
      ORDER BY v.item_id LIMIT ?`, ctx.actor.id, PORTAL_SERVICE_LIMIT)),
    portalOutages(ctx),
    portalTopics(ctx),
  ]);
  const ticketItems = tickets.map((row) => {
    // Only legacy tickets use pending alone. Vendor waits never require a reply.
    const waiting = Boolean(row.waiting);
    const next = row.status === 'resolved' ? { step: 'resolved' }
      : waiting ? { step: 'answer', from: row.reply_author ?? row.assignee, question: row.reply_body }
        : (row.incident_state ? row.incident_state !== 'open' : row.assignee)
          ? { step: 'working', from: row.assignee } : { step: 'received' };
    return {
      type: 'ticket', id: row.id, number: row.number, kind: row.kind, title: row.title,
      status: row.status, updatedAt: row.updated_at, link: `#tickets?id=${encodeURIComponent(row.id)}`,
      waiting, next,
    };
  });
  const requestItems = inbox.items.filter((item) => item.work === 'own_request').map((item) => {
    const waiting = item.state === 'returned';
    const runtime = item.stepTitle !== undefined;
    const step = item.state === 'routing' ? 'routing' : waiting ? 'returned' : runtime ? 'approval' : item.state === 'owner' ? 'owner' : 'manager';
    const approver = item.state === 'owner' && !runtime ? item.owner : item.approver;
    return {
      type: 'request', id: item.targetId, number: item.number, kind: 'catalog', title: item.title,
      status: item.state, updatedAt: item.updatedAt, link: item.link, waiting,
      next: { step, from: approver?.name ?? null, stage: item.stepTitle ?? null },
    };
  });
  const items = [...ticketItems, ...requestItems].sort((left, right) =>
    left.waiting !== right.waiting ? (left.waiting ? -1 : 1)
      : (left.next.step === 'resolved') !== (right.next.step === 'resolved') ? (left.next.step === 'resolved' ? 1 : -1)
        : right.updatedAt.localeCompare(left.updatedAt));
  const total = (tickets[0]?.total ?? 0) + requestItems.length;
  const { page, pages, offset } = pageWindow(total, PORTAL_REQUEST_LIMIT, requested);
  return json({
    waiting: (tickets[0]?.waiting_count ?? 0) + requestItems.filter(item => item.waiting).length,
    total, page, pages,
    items: items.slice(offset, offset + PORTAL_REQUEST_LIMIT),
    articles,
    services,
    topics,
    outages,
  });
}
