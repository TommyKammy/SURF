import { reportCsv, type ReportLine } from './report-csv.js';
import { choice, invalid, json, forbidden } from './http.js';
import { exportAuditActions, recordExport, type ExportAuditKind } from './export-audit.js';
import { redactAudit } from './audit-notes.js';
import {
  auditorGrantFor, auditorLogWindow, auditTargetLink, recordAuditRead,
} from './governance.js';
import {
  createBusinessCalendar, createSlaPolicies, evaluateSla, SlaConfigError,
  type BusinessCalendar, type SlaPolicyTable,
} from './sla-calendar.js';
import {
  activeActor, actorSource, rows, statement, visibleTicket, type Context, type Value,
} from './store.js';

const categories = ['account', 'device', 'network', 'software', 'other'] as const;
const MIN_TIME = '1970-01-01T00:00:00.000Z';
const MAX_TIME = '9999-12-31T23:59:59.999Z';
type Row = Record<string, unknown>;

interface ReportTicketRow {
  ticket_id: string;
  number: number;
  status: string;
  category: string;
  group_id: string;
  group_name: string;
  assignee_id: string | null;
  assignee_name: string | null;
  requester_id: string;
  priority: number;
  calendar_revision: number;
  first_response_minutes: number;
  resolution_minutes: number;
  first_response_at: string | null;
  first_response_waived: number;
  self_resolved_at?: string | null;
  last_status?: string | null;
  resolved_at: string | null;
  created_at: string;
}

interface PauseRow {
  ticket_id: string;
  started_at: string;
  ended_at: string | null;
}

interface CalendarRow {
  revision: number;
  business_days: string;
  start_time: string;
  end_time: string;
  holidays: string;
  year_end_closure: number;
}

interface Metrics {
  target_count: number;
  resolved_count: number;
  unresolved_count: number;
  first_response: {
    eligible: number;
    met: number;
    missed: number;
    breached_open: number;
    open: number;
    denominator: number;
    achievement_rate: number;
    achievement_percent: number;
    zero_denominator: boolean;
  };
  resolution: {
    eligible: number;
    met: number;
    missed: number;
    breached_open: number;
    open: number;
    denominator: number;
    achievement_rate: number;
    achievement_percent: number;
    zero_denominator: boolean;
  };
  mttr_minutes: number | null;
  mttr_hours: number | null;
  mttr_sample: number;
  mttr_sum: number;
}

function timeValue(value: string | null, label: string, fallback: string) {
  if (value === null || value === '') return fallback;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) invalid(`${label}の日時を確認してください。`);
  return new Date(ms).toISOString();
}

function round(value: number, digits = 1) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function newMetrics(): Metrics {
  return {
    target_count: 0,
    resolved_count: 0,
    unresolved_count: 0,
    first_response: {
      eligible: 0, met: 0, missed: 0, breached_open: 0, open: 0,
      denominator: 0, achievement_rate: 0, achievement_percent: 0, zero_denominator: true,
    },
    resolution: {
      eligible: 0, met: 0, missed: 0, breached_open: 0, open: 0,
      denominator: 0, achievement_rate: 0, achievement_percent: 0, zero_denominator: true,
    },
    mttr_minutes: null,
    mttr_hours: null,
    mttr_sample: 0,
    mttr_sum: 0,
  };
}

function addTarget(
  target: Metrics['first_response'],
  status: string,
) {
  target.eligible += 1;
  if (status === 'met') target.met += 1;
  else if (status === 'missed') target.missed += 1;
  else if (status === 'overdue') target.breached_open += 1;
  else target.open += 1;
  target.denominator = target.met + target.missed + target.breached_open;
  target.zero_denominator = target.denominator === 0;
  target.achievement_rate = target.denominator
    ? round(target.met / target.denominator, 4) : 0;
  target.achievement_percent = target.denominator
    ? round(target.met / target.denominator * 100, 1) : 0;
}

function addMetrics(
  metrics: Metrics, row: ReportTicketRow,
  firstStatus: string, resolutionStatus: string, resolutionUsedMinutes: number | null,
) {
  metrics.target_count += 1;
  if (['resolved', 'closed'].includes(row.status)) metrics.resolved_count += 1;
  if (['open', 'pending'].includes(row.status)) metrics.unresolved_count += 1;
  if (firstStatus !== 'not_applicable') addTarget(metrics.first_response, firstStatus);
  addTarget(metrics.resolution, resolutionStatus);
  if (resolutionUsedMinutes !== null) {
    metrics.mttr_sample += 1;
    metrics.mttr_sum += resolutionUsedMinutes;
  }
}

function finish(metrics: Metrics) {
  metrics.mttr_minutes = metrics.mttr_sample
    ? round(metrics.mttr_sum / metrics.mttr_sample, 1) : null;
  metrics.mttr_hours = metrics.mttr_sample
    ? round(metrics.mttr_sum / metrics.mttr_sample / 60, 1) : null;
  const { mttr_sum: _sum, ...result } = metrics;
  return result;
}

function emptyReport(filters: Row, asOf: string) {
  const metrics = finish(newMetrics());
  return {
    filters,
    counts: {
      total: 0, unresolved: 0, open: 0, pending: 0, resolved: 0, closed: 0,
      resolved_total: 0, mttr_hours: metrics.mttr_hours,
    },
    summary: {
      target_count: 0,
      resolved_count: 0,
      unresolved_count: 0,
      resolved_in_period_count: 0,
      sla: { first_response: metrics.first_response, resolution: metrics.resolution },
      mttr: {
        sample: metrics.mttr_sample, minutes: metrics.mttr_minutes, hours: metrics.mttr_hours,
      },
    },
    sla: { first_response: metrics.first_response, resolution: metrics.resolution },
    mttr: { sample: metrics.mttr_sample, minutes: metrics.mttr_minutes, hours: metrics.mttr_hours },
    byCategory: [],
    byGroup: [],
    byAssignee: [],
    skipped: [],
  };
}

export function parseCalendar(row: CalendarRow): BusinessCalendar {
  try {
    return createBusinessCalendar({
      businessDays: JSON.parse(row.business_days) as number[],
      start: row.start_time,
      end: row.end_time,
      holidays: JSON.parse(row.holidays) as string[],
      yearEndClosure: Boolean(row.year_end_closure),
    });
  } catch (error) {
    if (error instanceof SlaConfigError || error instanceof TypeError || error instanceof SyntaxError) {
      invalid('保存済みの SLA カレンダーを読み取れません。');
    }
    throw error;
  }
}

function dimensionKey(id: string | null, name: string | null) {
  return `${id ?? ''}\u0000${name ?? ''}`;
}

function dimensionLabel(key: string) {
  const [id, name] = key.split('\u0000');
  return { id: id || null, name: name || null };
}

function summaryCsv(data: Awaited<ReturnType<typeof buildReport>>, from: string, to: string) {
  const lines: ReportLine[] = [['開始(UTC)','終了(UTC)','軸','ID','名称','受付','解決済','未解決',
    '初回達成','初回母数','初回達成率(%)','解決達成','解決母数','解決達成率(%)','平均解決時間(分)','時間標本','集計除外']];
  const values = (m: Metrics['resolution']) => [m.met, m.denominator, m.zero_denominator ? null : m.achievement_percent];
  const s = data.summary;
  lines.push([from, to, '全体', null, null, s.target_count, s.resolved_count, s.unresolved_count,
    ...values(s.sla.first_response), ...values(s.sla.resolution), s.mttr.minutes, s.mttr.sample, data.skipped.length]);
  const add = (axis: string, id: string | null, name: string | null, m: ReturnType<typeof finish>) =>
    lines.push([from, to, axis, id, name, m.target_count, m.resolved_count, m.unresolved_count,
      ...values(m.first_response), ...values(m.resolution), m.mttr_minutes, m.mttr_sample, null]);
  for (const row of data.byCategory) add('カテゴリ', row.category, row.category, row);
  for (const row of data.byGroup) add('グループ', row.id, row.name, row);
  for (const row of data.byAssignee) add('担当者', row.id, row.name ?? '未割当', row);
  return { response: reportCsv('sla-summary', lines), rows: lines.length - 1 };
}

// Requested IDs are free input, so only IDs that exist are kept.
async function recordReportExport(
  ctx: Context, format: 'csv' | 'details', rowCount: number, window: { from: string; to: string },
  category: string | null, group: string | null, assignee: string | null,
) {
  const known = await statement(ctx, `SELECT
    EXISTS (SELECT 1 FROM support_groups WHERE id = ?) AS known_group,
    EXISTS (SELECT 1 FROM users WHERE id = ?) AS known_assignee`, group, assignee)
    .first<{ known_group: number; known_assignee: number }>();
  await recordExport(ctx, {
    action: 'report.export', target: format === 'csv' ? 'report:summary' : 'report:details',
    detail: {
      format, rows: rowCount, from: window.from, to: window.to, category,
      ...(group === null || known?.known_group ? { groupId: group } : { unknownGroup: true }),
      ...(assignee === null || known?.known_assignee ? { assigneeId: assignee } : { unknownAssignee: true }),
    },
  });
}

export async function report(ctx: Context) {
  const grant = await auditorGrantFor(ctx.db, ctx.actor.id);
  const url = new URL(ctx.request.url);
  const requestedFrom = timeValue(url.searchParams.get('from'), '集計期間の開始', MIN_TIME);
  const requestedTo = timeValue(url.searchParams.get('to'), '集計期間の終了', MAX_TIME);
  if (requestedFrom > requestedTo) invalid('集計期間の終了は開始より後にしてください。');
  const window = auditorLogWindow(grant, requestedFrom, requestedTo);
  const groupId = url.searchParams.get('groupId') ?? url.searchParams.get('group_id') ?? '';
  const assigneeId = url.searchParams.get('assigneeId') ?? url.searchParams.get('assignee_id') ?? '';
  const categoryValue = url.searchParams.get('category') ?? '';
  const category = categoryValue === '' ? null : choice(categoryValue, categories);
  const selectedGroup = groupId === '' ? null : groupId.slice(0, 80);
  const selectedAssignee = assigneeId === '' ? null : assigneeId.slice(0, 80);
  const format = ctx.company ? url.searchParams.get('format') : null;
  if (format && (grant || !['agent', 'admin'].includes(ctx.actor.role))) return forbidden();
  const details: ReportLine[] | undefined = format === 'details' ? [[
    '番号','受付(UTC)','判定時点(UTC)','カテゴリ','グループID','担当者ID','状態',
    '初回応答','初回経過(分)','初回目標(分)','解決','解決時間(分)','解決目標(分)','除外理由',
  ]] : undefined;
  const data = await buildReport(ctx, {
    from: window.from, to: window.to, bounded: window.bounded,
    groupId: selectedGroup, assigneeId: selectedAssignee, category, grant, details,
  });
  if (details) {
    const response = reportCsv('sla-details', details);
    await recordReportExport(ctx, 'details', details.length - 1, window, category, selectedGroup, selectedAssignee);
    return response;
  }
  if (format === 'csv') {
    const csv = summaryCsv(data, window.from, String(data.filters.as_of));
    await recordReportExport(ctx, 'csv', csv.rows, window, category, selectedGroup, selectedAssignee);
    return csv.response;
  }
  return json(data);
}

// A reopen clears the live timestamp. Recover the last transition at the
// inclusive cutoff, not just the last resolution. Older imported tickets
// can have a live timestamp without a matching event. Bind the cutoff twice.
export const resolutionAt = (column: 's.resolved_at' | 't.resolved_at') =>
  `CASE WHEN ${column} <= ? THEN ${column} ELSE (
    SELECT CASE WHEN h.kind='resolved' THEN h.occurred_at END
    FROM ticket_sla_events h WHERE h.ticket_id=t.id AND h.kind IN ('resolved','reopened')
      AND h.occurred_at <= ? ORDER BY h.occurred_at DESC,h.id DESC LIMIT 1
  ) END`;

const historical = (scoped:boolean) => `${resolutionAt('s.resolved_at')} AS resolved_at,
  coalesce((SELECT responded_at FROM assist_reply_outcomes WHERE ticket_id=t.id AND outcome='resolved'),
           (SELECT responded_at FROM policy_auto_outcomes WHERE ticket_id=t.id AND outcome='resolved')
           ${scoped ? `,(SELECT m.delivered_at FROM surf_incidents i JOIN delivery_messages m ON m.id=i.guidance_message
             WHERE i.ticket_id=t.id AND m.status='delivered')` : ''}) AS self_resolved_at,
  (SELECT json_extract(e.payload,'$.status') FROM delivery_events e
    WHERE e.aggregate_type='ticket' AND e.aggregate_id=t.id AND e.event_type='ticket.status.changed'
      AND e.created_at <= ? AND json_extract(e.payload,'$.status') IS NOT NULL
    ORDER BY e.created_at DESC,e.rowid DESC LIMIT 1) AS last_status`;

/**
 * The SLA report over tickets created in [from, to] that the actor can read
 * (src/store.ts visibleTicket), also used by the monthly report
 * (src/surveys.ts) with the month's bounds.
 */
export async function buildReport(ctx: Context, options: {
  from: string; to: string; bounded?: boolean; groupId?: string | null; assigneeId?: string | null;
  details?: ReportLine[];
  category?: string | null; grant?: Awaited<ReturnType<typeof auditorGrantFor>> | null;
}) {
  const window = { from: options.from, to: options.to, bounded: options.bounded ?? false };
  const selectedGroup = options.groupId ?? null;
  const selectedAssignee = options.assigneeId ?? null;
  const category = options.category ?? null;
  const grant = options.grant ?? null;
  const now = new Date();
  const asOf = window.to === MAX_TIME
    ? now.toISOString()
    : new Date(Math.min(now.getTime(), Date.parse(window.to))).toISOString();
  const pastWindow = asOf < now.toISOString();
  const filters = {
    from: window.from,
    to: window.to,
    group_id: selectedGroup,
    assignee_id: selectedAssignee,
    category,
    permission: 'current_ticket_visibility',
    sla_source: 'ticket_sla_snapshot',
    period_basis: 'ticket_created_at',
    as_of: asOf,
    bounded_by_auditor_grant: window.bounded,
  };
  if (window.from > window.to) return emptyReport(filters, asOf);

  const where = [
    `u.active = 1`, `s.created_at >= ?`, `s.created_at <= ?`, visibleTicket,
  ];
  const args: Value[] = [ctx.actor.id, window.from, window.to];
  if (ctx.company) where.push('t.merged_into_id IS NULL');
  if (selectedGroup !== null) { where.push('t.group_id = ?'); args.push(selectedGroup); }
  if (selectedAssignee !== null) { where.push('t.assignee_id = ?'); args.push(selectedAssignee); }
  if (category !== null) { where.push('t.category = ?'); args.push(category); }
  const whereSql = where.join(' AND ');

  const [ticketResult, pauseResult, calendarResult] = await Promise.all([
    statement(ctx, `SELECT s.ticket_id,t.number,t.status,t.category,t.group_id,g.name AS group_name,
      t.assignee_id,assignee.name AS assignee_name,t.requester_id,s.priority,s.calendar_revision,
      s.first_response_minutes,s.resolution_minutes,s.first_response_at,s.first_response_waived,
      ${pastWindow ? historical(!!ctx.company) : 's.resolved_at'},
      s.created_at
      FROM ticket_sla s JOIN tickets t ON t.id = s.ticket_id
      JOIN support_groups g ON g.id = t.group_id
      LEFT JOIN users assignee ON assignee.id = t.assignee_id
      JOIN ${actorSource(ctx)} ON ${activeActor}
      WHERE ${whereSql}
      ORDER BY s.created_at,t.number`, ...(pastWindow ? [asOf,asOf,asOf] : []), ...args).all<ReportTicketRow>(),
    statement(ctx, `SELECT p.ticket_id,p.started_at,p.ended_at
      FROM ticket_sla_pauses p
      JOIN ticket_sla s ON s.ticket_id = p.ticket_id
      JOIN tickets t ON t.id = s.ticket_id
      JOIN ${actorSource(ctx)} ON ${activeActor}
      WHERE ${whereSql}
      ORDER BY p.ticket_id,p.started_at`, ...args).all<PauseRow>(),
    statement(ctx, `SELECT revision,business_days,start_time,end_time,holidays,year_end_closure
      FROM sla_calendar_revisions ORDER BY revision`).all<CalendarRow>(),
  ]);
  const tickets = ticketResult.results;
  if (!tickets.length) return emptyReport(filters, asOf);

  const calendars = new Map<number, BusinessCalendar>();
  for (const row of calendarResult.results) calendars.set(Number(row.revision), parseCalendar(row));
  const pauses = new Map<string, PauseRow[]>();
  for (const pause of pauseResult.results) {
    const list = pauses.get(pause.ticket_id) ?? [];
    list.push(pause);
    pauses.set(pause.ticket_id, list);
  }

  const total = newMetrics();
  const byCategory = new Map<string, Metrics>();
  const byGroup = new Map<string, Metrics>();
  const byAssignee = new Map<string, Metrics>();
  const statusCounts = { open: 0, pending: 0, resolved: 0, closed: 0 };
  const skipped: Array<{ ticket_id: string; code: string }> = [];
  let resolvedInPeriod = 0;

  for (const row of tickets) {
    const skip = (code: string) => {
      skipped.push({ ticket_id: row.ticket_id, code });
      options.details?.push([row.number, row.created_at, asOf, row.category, row.group_id, row.assignee_id,
        null, null, null, null, null, null, null, code]);
    };
    const calendar = calendars.get(Number(row.calendar_revision));
    if (!calendar) {
      skip('SLA_CONFIG_MISSING');
      continue;
    }
    let policies: SlaPolicyTable;
    try {
      policies = createSlaPolicies({
        [Number(row.priority)]: {
          firstResponseMinutes: Number(row.first_response_minutes),
          resolutionMinutes: Number(row.resolution_minutes),
        },
      });
    } catch {
      skip('SLA_POLICY_INVALID');
      continue;
    }
    let evaluation;
    try {
      // A window that ends in the past judges the SLA as of its end: a
      // response, resolution or pause after it has not happened yet (such a
      // ticket used to be skipped as SLA_STATE_INVALID). Up to now, a time
      // after now stays invalid data.
      const by = (at: string | null) => (at !== null && (!pastWindow || at <= asOf) ? at : null);
      evaluation = evaluateSla(calendar, policies, Number(row.priority), {
        createdAt: row.created_at,
        firstResponseAt: by(row.first_response_at),
        resolvedAt: by(row.resolved_at),
        pendingPeriods: (pauses.get(row.ticket_id) ?? []).filter((pause) => !pastWindow || pause.started_at <= asOf).map((pause) => ({
          startedAt: pause.started_at,
          endedAt: by(pause.ended_at),
        })),
      }, asOf);
    } catch {
      skip('SLA_STATE_INVALID');
      continue;
    }
    const resolutionUsed = evaluation.resolution.completedAt !== null
      ? evaluation.resolution.usedMinutes : null;
    if (pastWindow) {
      // Only the original self-resolution interval is exempt. A later
      // resolution by staff must not inherit the previous waiver.
      row.first_response_waived = Number(!!row.resolved_at && row.self_resolved_at === row.resolved_at);
      const pending = pauses.get(row.ticket_id)?.some(p=>p.started_at <= asOf && (!p.ended_at || p.ended_at > asOf));
      row.status = row.resolved_at ? (row.last_status === 'closed' ? 'closed' : 'resolved')
        : pending ? 'pending' : 'open';
    }
    const firstStatus = row.first_response_waived && evaluation.resolution.completedAt
      ? 'not_applicable' : evaluation.firstResponse.status;
    const resolutionStatus = evaluation.resolution.status;
    options.details?.push([row.number, row.created_at, asOf, row.category, row.group_id, row.assignee_id,
      row.status, firstStatus, firstStatus === 'not_applicable' ? null : evaluation.firstResponse.usedMinutes,
      row.first_response_minutes, resolutionStatus, resolutionUsed, row.resolution_minutes, null]);
    addMetrics(total, row, firstStatus, resolutionStatus, resolutionUsed);
    const categoryBucket = byCategory.get(row.category) ?? newMetrics();
    addMetrics(categoryBucket, row, firstStatus, resolutionStatus, resolutionUsed);
    byCategory.set(row.category, categoryBucket);
    const groupKey = dimensionKey(row.group_id, row.group_name);
    const groupBucket = byGroup.get(groupKey) ?? newMetrics();
    addMetrics(groupBucket, row, firstStatus, resolutionStatus, resolutionUsed);
    byGroup.set(groupKey, groupBucket);
    const assigneeKey = dimensionKey(row.assignee_id, row.assignee_name);
    const assigneeBucket = byAssignee.get(assigneeKey) ?? newMetrics();
    addMetrics(assigneeBucket, row, firstStatus, resolutionStatus, resolutionUsed);
    byAssignee.set(assigneeKey, assigneeBucket);
    if (['open', 'pending', 'resolved', 'closed'].includes(row.status)) {
      statusCounts[row.status as keyof typeof statusCounts] += 1;
    }
    if (row.resolved_at !== null && row.resolved_at >= window.from && row.resolved_at <= window.to) {
      resolvedInPeriod += 1;
    }
  }

  const finished = finish(total);
  const response = {
    filters,
    counts: {
      total: finished.target_count,
      unresolved: statusCounts.open + statusCounts.pending,
      open: statusCounts.open,
      pending: statusCounts.pending,
      resolved: statusCounts.resolved,
      closed: statusCounts.closed,
      resolved_total: statusCounts.resolved + statusCounts.closed,
      mttr_hours: finished.mttr_hours,
    },
    summary: {
      target_count: finished.target_count,
      resolved_count: finished.resolved_count,
      unresolved_count: finished.unresolved_count,
      resolved_in_period_count: resolvedInPeriod,
      sla: {
        first_response: finished.first_response,
        resolution: finished.resolution,
      },
      mttr: {
        sample: finished.mttr_sample,
        minutes: finished.mttr_minutes,
        hours: finished.mttr_hours,
      },
    },
    sla: {
      first_response: finished.first_response,
      resolution: finished.resolution,
    },
    mttr: {
      sample: finished.mttr_sample,
      minutes: finished.mttr_minutes,
      hours: finished.mttr_hours,
    },
    byCategory: [...byCategory.entries()].map(([key, value]) => {
      const metric = finish(value);
      return { category: key, count: metric.target_count, ...metric };
    }).sort((left, right) => right.count - left.count || left.category.localeCompare(right.category)),
    byGroup: [...byGroup.entries()].map(([key, value]) => {
      const metric = finish(value);
      return { ...dimensionLabel(key), group_id: dimensionLabel(key).id,
        group_name: dimensionLabel(key).name, count: metric.target_count, ...metric };
    }).sort((left, right) => right.count - left.count),
    byAssignee: [...byAssignee.entries()].map(([key, value]) => {
      const metric = finish(value);
      return { ...dimensionLabel(key), assignee_id: dimensionLabel(key).id,
        assignee_name: dimensionLabel(key).name, count: metric.target_count, ...metric };
    }).sort((left, right) => right.count - left.count),
    skipped,
    auditor: {
      read_only: Boolean(grant),
      log_from: grant?.log_from ?? null,
      log_to: grant?.log_to ?? null,
    },
    generated_at: now.toISOString(),
  };
  return response;
}

export async function auditLog(ctx: Context) {
  const grant = await auditorGrantFor(ctx.db, ctx.actor.id);
  if (ctx.actor.role !== 'admin' && !grant) return forbidden();
  const url = new URL(ctx.request.url);
  const fromValue = url.searchParams.get('from');
  const toValue = url.searchParams.get('to');
  const window = auditorLogWindow(grant, fromValue, toValue);
  const query = url.searchParams.get('q')?.trim() ?? '';
  const id = url.searchParams.get('id') ?? '';
  if (query.length > 128 || id.length > 128) return invalid('検索条件が長すぎます。');
  const kindValue = url.searchParams.get('kind') ?? '';
  const kind: ExportAuditKind | null = kindValue === 'export' || kindValue === 'download' ? kindValue : null;
  if (kindValue !== '' && kind === null) return invalid('種類を確認してください。');
  const kindActions = kind ? exportAuditActions[kind] : null;
  const kindFilter = kindActions
    ? `AND log.action IN (${kindActions.map((action) => `'${action}'`).join(', ')})` : '';
  const searchTargetActions = [...exportAuditActions.export, ...exportAuditActions.download]
    .map((action) => `'${action}'`).join(', ');
  await recordAuditRead(ctx, grant, { from: window.from, to: window.to, limit: 100, filtered:Boolean(query || id || kind) });
  // Applied automation rules are listed beside the operations that caused
  // them, with "自動化" as the actor and the triggering event in the detail.
  const events = await rows<Row>(statement(ctx, `SELECT log.*,
    coalesce(ticket.requester_id,req.requester_id) AS requester_id,
    coalesce(step.decision,legacy.decision,change_decision.decision) AS decision,
    step.delegated_from AS delegated_from
    FROM (
    SELECT o.event_id,o.occurred_at,o.action,o.target_id,
      o.detail,o.correlation_id,a.name AS actor,o.policy_revision,o.actor_id
    FROM operations o
    JOIN users a ON a.id = o.actor_id
    WHERE o.occurred_at >= ? AND o.occurred_at <= ?
    UNION ALL
    SELECT r.id,r.created_at,'automation.apply',r.ticket_id,
      json_object('ruleId',r.rule_id,'revision',r.revision,'trigger',r.trigger,
        'sourceEvent',r.event_id,'actions',json(r.actions),'groupId',res.group_id,
        'assigneeId',res.assignee_id,'priority',res.priority),
      o.correlation_id,'自動化',o.policy_revision,o.actor_id
    FROM automation_runs r JOIN operations o ON o.event_id = r.event_id
    LEFT JOIN automation_run_results res ON res.run_id = r.id
    WHERE r.created_at >= ? AND r.created_at <= ?
    UNION ALL
    SELECT e.id,e.created_at,'ticket.escalation.transfer',e.ticket_id,
      json_object('fromGroup',e.from_group_id,'group',e.to_group_id,'policyVersion',p.version,
        'provider',CASE WHEN e.followup_event IS NULL THEN p.provider ELSE 'local' END,
        'model',CASE WHEN e.followup_event IS NULL THEN j.model ELSE 'requester-followup-v1' END,
        'effort',CASE WHEN e.followup_event IS NULL THEN j.effort END,
        'sourceEvent',o.event_id,'decision',CASE WHEN e.followup_event IS NULL THEN j.decision ELSE 'unresolved' END),
      o.correlation_id,'SURF Assist',o.policy_revision,o.actor_id
    FROM assist_escalations e JOIN assist_routing_jobs j ON j.ticket_id=e.ticket_id
    JOIN assist_routing_policies p ON p.version=j.policy_version
    JOIN operations o ON o.event_id=coalesce(e.followup_event,j.run_id)
    WHERE e.created_at >= ? AND e.created_at <= ?
    UNION ALL
    SELECT j.reply_id,j.finished_at,'ticket.assist.reply',j.ticket_id,
      json_object('provider',j.provider,'model',j.model,'effort',j.effort,'policyVersion',j.policy_version,
        'articleId',j.article_id,'articleVersion',j.article_version,'sourceEvent',j.run_id),
      o.correlation_id,'SURF Assist',o.policy_revision,o.actor_id
    FROM assist_reply_jobs j JOIN operations o ON o.event_id=j.run_id
    WHERE j.state='answered' AND j.finished_at>=? AND j.finished_at<=?
    UNION ALL
    SELECT j.reply_id,j.finished_at,'ticket.assist.policy-reply',j.ticket_id,
      json_object('provider','local','sourceEvent',j.run_id,'grant',g.event_id,'versionId',g.version_id,
        'ordinal',g.ordinal,'sha',g.sha),o.correlation_id,'SURF Assist',o.policy_revision,o.actor_id
    FROM policy_auto_jobs j JOIN policy_reply_grants g ON g.seq=j.grant_seq JOIN operations o ON o.event_id=j.run_id
    WHERE j.state='answered' AND j.finished_at>=? AND j.finished_at<=?
  ) log
  LEFT JOIN tickets ticket ON ticket.id = log.target_id
  LEFT JOIN catalog_requests req ON req.id = log.target_id
  LEFT JOIN catalog_request_steps step ON step.event_id = log.event_id
  LEFT JOIN catalog_approvals legacy ON legacy.event_id = log.event_id
  LEFT JOIN change_decisions change_decision ON change_decision.event_id = log.event_id
  WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = ? AND u.active = 1)
  AND (? = '' OR log.event_id = ?)
  AND (? = '' OR instr(lower(log.actor || char(10) || log.actor_id || char(10) || log.action || char(10) ||
    log.event_id || char(10) || log.target_id || char(10) || log.correlation_id || char(10) ||
    coalesce(ticket.requester_id,req.requester_id,'') || char(10) || coalesce(step.delegated_from,'') || char(10) ||
    coalesce(CASE WHEN log.action IN (${searchTargetActions})
      THEN json_extract(CASE WHEN json_valid(log.detail) THEN log.detail ELSE '{}' END, '$.targetId') END,'')),
    lower(?)) > 0)
  ${kindFilter}
  ORDER BY log.occurred_at DESC,log.event_id DESC LIMIT 100`,
  window.from, window.to, window.from, window.to, window.from, window.to, window.from, window.to, window.from, window.to,
  ctx.actor.id, id, id, query, query));
  return json({
    events: events.map((event) => ({
      ...event,
      detail: JSON.stringify(redactAudit(String(event.action), event.detail)),
      audit_link: `#audit?id=${encodeURIComponent(String(event.event_id))}`,
      target_link: auditTargetLink(String(event.action), String(event.target_id)),
    })),
    window,
    auditor: {
      read_only: Boolean(grant),
      grant_id: grant?.id ?? null,
      log_from: grant?.log_from ?? null,
      log_to: grant?.log_to ?? null,
    },
  });
}
