import { json } from './http.js';
import { auditorGrantFor, auditorLogWindow } from './governance.js';
import { parseCalendar } from './reports.js';
import { completedBusinessMinutes, type BusinessCalendar } from './sla-calendar.js';
import { activeActor, statement, visibleTicket, type Context } from './store.js';
import { recentArticles } from './articles.js';
import { recentTickets } from './tickets.js';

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
