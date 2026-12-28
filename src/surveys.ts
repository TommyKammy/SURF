// Satisfaction surveys and monthly reports (SMB operations, item 9).
//
// When a requester's ticket is resolved, the requester rates it once (1-5 and
// an optional comment) on the ticket, within surveyDays of the resolution.
// Staff of the ticket's group see the answer on the ticket and the month's
// low ratings on the monthly report.
//
// On the 1st of each month at 09:00 JST the periodic scan (POST
// /reports/monthly/scan, run by local/delivery-runner.mjs) fixes the previous
// month's report: tickets created and resolved, the month-end backlog, SLA
// achievement, MTTR, categories and satisfaction, with the month before for
// comparison. It is stored once and mailed to the recipients an administrator
// chose, in the same batch as the operation record. The mail is kept in
// report_mailings (a local mock, like delivery_sink), since delivery_events
// only accepts its fixed event types.

import { auditorGrantFor } from './governance.js';
import { categories } from './domain.js';
import { recordExport } from './export-audit.js';
import { conflict, forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import { reportCsv, type ReportLine } from './report-csv.js';
import { buildReport, resolutionAt } from './reports.js';
import {
  activeActor, actorSource, commit, committed, replayed, rows, staffTicket, statement, visibleTicket,
  type Context, type Value,
} from './store.js';

/** Days after the resolution during which the requester can answer. */
export const surveyDays = 14;
export const surveyAlertPrefix = 'survey-low:';
const JST = 9 * 3_600_000;
const recipientLimit = 100;
const lowLimit = 50;
const storedMonthLimit = 24;
/** The report of a month is fixed at this hour (JST) on the 1st of the next month. */
const fixHour = 9;

const categoryNames: Record<string, string> = {
  account: 'アカウント', device: 'デバイス', network: 'ネットワーク', software: 'ソフトウェア', other: 'その他',
};

// ---------------------------------------------------------------------------
// Surveys
// ---------------------------------------------------------------------------

/** SQL (ticket `t`, actor `u`): the actor can answer the ticket's survey now. */
const surveyOpen = `(t.requester_id = u.id AND t.parent_ticket_id IS NULL AND t.merged_into_id IS NULL
  AND t.status IN ('resolved','closed') AND t.resolved_at IS NOT NULL
  AND t.resolved_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-${surveyDays} days')
  AND NOT EXISTS (SELECT 1 FROM ticket_surveys open_sv WHERE open_sv.ticket_id = t.id))`;

/**
 * Columns for the ticket detail (ticket `t`, actor `u`): the answer, shown to
 * the requester and the ticket's staff, and whether the actor can answer.
 * Ends with a comma.
 */
export const ticketSurveyColumns = (staff: string) => `
  (SELECT json_object('rating',sv.rating,'comment',sv.comment,'answeredAt',sv.answered_at)
    FROM ticket_surveys sv WHERE sv.ticket_id = t.id AND (t.requester_id = u.id OR ${staff})) AS survey,
  CASE WHEN ${surveyOpen} THEN 1 ELSE 0 END AS can_answer_survey,`;

/** POST /tickets/:id/survey {rating, comment}: the requester's answer. */
export async function surveyAnswer(ctx: Context, ticketId: string) {
  const body = await jsonInput(ctx.request, ['rating', 'comment']);
  if (typeof body.rating !== 'number') invalid('満足度を選んでください。');
  const rating = integer(body.rating, 1, 5);
  if (body.comment !== undefined && body.comment !== null && typeof body.comment !== 'string') invalid('コメントを確認してください。');
  const comment = typeof body.comment === 'string' ? body.comment.trim() : '';
  if (comment.length > 1000 || comment.includes('\0')) invalid('コメントは1000文字以内で入力してください。');
  const input = [ticketId, rating, comment];
  const replay = await replayed(ctx, 'ticket.survey', input);
  if (replay) return json(replay);
  const ticket = await statement(ctx, `SELECT t.requester_id,
      EXISTS (SELECT 1 FROM ticket_surveys sv WHERE sv.ticket_id = t.id) AS answered,
      CASE WHEN ${surveyOpen} THEN 1 ELSE 0 END AS open
    FROM tickets t JOIN users u ON ${activeActor} WHERE t.id = ? AND ${visibleTicket}`, ctx.actor.id, ticketId)
    .first<{ requester_id: string; answered: number; open: number }>();
  if (!ticket) missing();
  if (ticket.requester_id !== ctx.actor.id) forbidden();
  if (Number(ticket.answered)) throw new HttpError(409, 'SURVEY_ANSWERED', 'このチケットの満足度は回答済みです。');
  if (!Number(ticket.open)) {
    throw new HttpError(409, 'SURVEY_CLOSED', `満足度は、解決したチケットに解決から${surveyDays}日以内に回答できます。`);
  }
  const result = await commit(ctx, {
    action: 'ticket.survey', target: ticketId, input,
    gate: `SELECT 1 FROM tickets t JOIN users u ON ${activeActor} WHERE t.id = ? AND ${surveyOpen}`,
    gateArgs: [ctx.actor.id, ticketId],
    detail: `json_object('rating',?)`, detailArgs: [rating],
    write: (event, now) => {
      const writes = [statement(ctx, `INSERT INTO ticket_surveys
          (ticket_id,requester_id,rating,comment,resolved_at,group_id,assignee_id,category,answered_at,event_id)
        SELECT t.id,t.requester_id,?,?,t.resolved_at,t.group_id,t.assignee_id,t.category,?,?
        FROM tickets t WHERE t.id = ? AND ${committed}`, rating, comment, now, event, ticketId, event)];
      if (ctx.company?.intake && rating <= 2) {
        // The existing status subscription also carries non-transition notices.
        // Omit status (used by historical reports), title, author and free text.
        const key = surveyAlertPrefix + ticketId;
        writes.push(statement(ctx, `INSERT INTO delivery_events
          (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
          SELECT ?,'ticket.status.changed','ticket',ticket_id,NULL,
            json_object('ticketId',ticket_id,'surveyRating',rating),?,answered_at
          FROM ticket_surveys WHERE event_id=? AND rating IN (1,2)`, key, key, event));
      }
      return writes;
    },
  });
  const survey = await statement(ctx, 'SELECT rating,comment,answered_at FROM ticket_surveys WHERE ticket_id = ?', ticketId)
    .first<{ rating: number; comment: string; answered_at: string }>();
  return json({
    ...result,
    survey: survey ? { rating: Number(survey.rating), comment: survey.comment, answeredAt: survey.answered_at } : null,
  }, result.replay ? 200 : 201);
}

// Read the committed event rather than the mail queue: an administrator can
// see the alert even before fan-out, or with email turned off. No backfill.
export async function recentSurveyAlerts(ctx: Context) {
  if (!ctx.company?.intake || ctx.actor.role !== 'admin') return undefined;
  return rows(statement(ctx, `SELECT t.id,t.number,t.kind,s.rating,s.answered_at
    FROM ticket_surveys s JOIN tickets t ON t.id=s.ticket_id
    JOIN delivery_events e ON e.id=? || s.ticket_id
    JOIN users u ON ${activeActor}
    WHERE u.role='admin' AND u.authz_version=? AND s.rating IN (1,2)
    ORDER BY s.answered_at DESC,s.rowid DESC LIMIT 10`,
  surveyAlertPrefix,ctx.actor.id,ctx.actor.authz_version));
}

// ---------------------------------------------------------------------------
// Months (JST)
// ---------------------------------------------------------------------------

const pad = (value: number) => String(value).padStart(2, '0');

/** The JST month ('YYYY-MM') containing the instant. */
export function monthOf(ms: number) {
  const local = new Date(ms + JST);
  return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}`;
}

function monthStart(month: string) {
  const [year, number] = month.split('-').map(Number);
  return Date.UTC(year, number - 1, 1) - JST;
}

export function shiftMonth(month: string, by: number) {
  const [year, number] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, number - 1 + by, 1));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`;
}

/** The month's bounds as ISO instants: from its first millisecond to its last. */
export function monthBounds(month: string) {
  return {
    from: new Date(monthStart(month)).toISOString(),
    to: new Date(monthStart(shiftMonth(month, 1)) - 1).toISOString(),
  };
}

/** The month whose report is due at the instant: the previous month from the 1st 09:00 JST. */
export function dueMonth(ms: number) {
  const current = monthOf(ms);
  return ms >= monthStart(current) + fixHour * 3_600_000 ? shiftMonth(current, -1) : shiftMonth(current, -2);
}

function monthValue(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value) || value < '2000-01') {
    invalid('月は YYYY-MM の形式で指定してください。');
  }
  return value;
}

// ---------------------------------------------------------------------------
// Monthly figures
// ---------------------------------------------------------------------------

interface Target { met: number; denominator: number; percent: number | null }

export interface MonthFigures {
  month: string;
  from: string;
  to: string;
  created: number;
  resolved: number;
  backlog: number;
  firstResponse: Target;
  resolution: Target;
  mttrHours: number | null;
  byCategory: Array<{ category: string; created: number; resolved: number }>;
  satisfaction: {
    responses: number;
    average: number | null;
    distribution: number[];
    low: number;
    resolvedTickets: number;
    answeredTickets: number;
    ratePercent: number | null;
  };
}

const target = (value: { met?: number; denominator?: number } | undefined): Target => {
  const met = Number(value?.met ?? 0);
  const denominator = Number(value?.denominator ?? 0);
  return { met, denominator, percent: denominator ? Math.round((met / denominator) * 1000) / 10 : null };
};

/** The month's figures over the tickets the actor can read. */
export async function monthFigures(ctx: Context, month: string): Promise<MonthFigures> {
  const { from, to } = monthBounds(month);
  const visible = (sql: string, ...args: Value[]) => statement(ctx, sql, ctx.actor.id, ...args);
  const [report, batch] = await Promise.all([
    buildReport(ctx, { from, to }),
    ctx.db.batch<Record<string, unknown>>([
      // Reuse the same month-end resolution for counts, backlog and the
      // survey population, including tickets created in earlier months.
      statement(ctx, `WITH scoped AS MATERIALIZED (
          SELECT t.id,t.category,t.parent_ticket_id,${resolutionAt('t.resolved_at')} AS at_end
          FROM tickets t JOIN ${actorSource(ctx)} ON ${activeActor}
          WHERE t.created_at <= ? AND t.merged_into_id IS NULL AND ${visibleTicket}
        )
        SELECT category, count(*) FILTER (WHERE at_end >= ?) AS n,
          count(*) FILTER (WHERE at_end IS NULL) AS backlog,
          count(*) FILTER (WHERE at_end >= ? AND parent_ticket_id IS NULL) AS resolved,
          count(*) FILTER (WHERE at_end >= ? AND parent_ticket_id IS NULL AND EXISTS
            (SELECT 1 FROM ticket_surveys sv WHERE sv.ticket_id=scoped.id
              ${ctx.company ? 'AND sv.resolved_at=scoped.at_end AND sv.answered_at <= ?' : ''})) AS answered
        FROM scoped GROUP BY category`, to,to,ctx.actor.id,to,from,from,from,...(ctx.company ? [to] : [])),
      visible(`SELECT t.category, COUNT(*) AS n FROM tickets t JOIN ${actorSource(ctx)} ON ${activeActor}
        WHERE t.created_at >= ? AND t.created_at <= ? AND t.merged_into_id IS NULL AND ${visibleTicket}
        GROUP BY t.category`, from, to),
      visible(`SELECT sv.rating, COUNT(*) AS n FROM ticket_surveys sv JOIN tickets t ON t.id = sv.ticket_id
        JOIN ${actorSource(ctx)} ON ${activeActor}
        WHERE sv.answered_at >= ? AND sv.answered_at <= ? AND ${ctx.company ? staffTicket : visibleTicket}
          ${ctx.company ? 'AND t.merged_into_id IS NULL' : ''} GROUP BY sv.rating`, from, to),
    ]),
  ]);
  const [resolvedRows, createdRows, ratingRows] = batch.map((result) => result.results);
  const resolvedBy = new Map(resolvedRows.map((row) => [String(row.category), Number(row.n)]));
  const createdBy = new Map(createdRows.map((row) => [String(row.category), Number(row.n)]));
  const distribution = [1, 2, 3, 4, 5].map((rating) =>
    Number(ratingRows.find((row) => Number(row.rating) === rating)?.n ?? 0));
  const responses = distribution.reduce((sum, count) => sum + count, 0);
  const total = distribution.reduce((sum, count, index) => sum + count * (index + 1), 0);
  const sumTickets = (key: string) => resolvedRows.reduce((sum, row) => sum + Number(row[key]), 0);
  const resolvedTickets = sumTickets('resolved');
  const answeredTickets = sumTickets('answered');
  return {
    month, from, to,
    created: [...createdBy.values()].reduce((sum, count) => sum + count, 0),
    resolved: [...resolvedBy.values()].reduce((sum, count) => sum + count, 0),
    backlog: sumTickets('backlog'),
    firstResponse: target(report.sla.first_response),
    resolution: target(report.sla.resolution),
    mttrHours: report.mttr.hours ?? null,
    byCategory: categories
      .map((category) => ({ category, created: createdBy.get(category) ?? 0, resolved: resolvedBy.get(category) ?? 0 }))
      .filter((row) => row.created || row.resolved),
    satisfaction: {
      responses,
      average: responses ? Math.round((total / responses) * 10) / 10 : null,
      distribution,
      low: distribution[0] + distribution[1],
      resolvedTickets, answeredTickets,
      ratePercent: resolvedTickets ? Math.round((answeredTickets / resolvedTickets) * 1000) / 10 : null,
    },
  };
}

/** The month's figures with the previous month's for comparison. */
async function monthReport(ctx: Context, month: string) {
  const [current, previous] = await Promise.all([monthFigures(ctx, month), monthFigures(ctx, shiftMonth(month, -1))]);
  // Older immutable snapshots have no marker and may include a pre-reopen answer.
  return { ...current, previous, ...(ctx.company ? {responseBasis: 'resolution'} : {}) };
}

type MonthReport = Awaited<ReturnType<typeof monthReport>>;

const percentText = (value: number | null) => value === null ? '—' : `${value}%`;
const compare = (text: string, before: string) => `${text}（前月 ${before}）`;

/** The plain-text mail of a fixed monthly report. */
export function reportMail(report: MonthReport) {
  const [year, number] = report.month.split('-');
  const label = `${year}年${Number(number)}月`;
  const before = report.previous;
  const satisfaction = report.satisfaction;
  const lines = [
    `${label}（日本時間）の IT サポートの月次レポートです。`,
    '',
    compare(`受付 ${report.created}件`, `${before.created}件`),
    compare(`解決 ${report.resolved}件`, `${before.resolved}件`),
    `月末の未解決 ${report.backlog}件`,
    compare(`初回応答の SLA 達成率 ${percentText(report.firstResponse.percent)}`, percentText(before.firstResponse.percent)),
    compare(`解決の SLA 達成率 ${percentText(report.resolution.percent)}`, percentText(before.resolution.percent)),
    compare(`平均解決時間 ${report.mttrHours === null ? '—' : `${report.mttrHours}時間`}`,
      before.mttrHours === null ? '—' : `${before.mttrHours}時間`),
    satisfaction.responses
      ? compare(`満足度 ${satisfaction.average} / 5（回答 ${satisfaction.responses}件、不満 ${satisfaction.low}件、解決したチケットの回答率 ${percentText(satisfaction.ratePercent)}）`,
        before.satisfaction.average === null ? '—' : `${before.satisfaction.average}`)
      : report.responseBasis === 'resolution' && satisfaction.resolvedTickets
        ? `満足度 回答なし（解決したチケットの回答率 ${percentText(satisfaction.ratePercent)}）`
        : '満足度 回答なし',
    '',
    report.byCategory.length
      ? `カテゴリ別（受付・解決）: ${report.byCategory.map((row) => `${categoryNames[row.category] ?? row.category} ${row.created}・${row.resolved}件`).join('、')}`
      : 'カテゴリ別: 該当なし',
    '',
    `詳細（担当者向け）: #reports?view=monthly&month=${report.month}`,
  ];
  return { subject: `月次レポート: ${label}`, body: lines.join('\n') };
}

// ---------------------------------------------------------------------------
// Fixing a month
// ---------------------------------------------------------------------------

interface RecipientRow { user_id: string; version: number; authz: number; address: string | null }

/** Fixes the month's report and mails it, once. Admin only; the actor's view is the whole organization. */
async function fixMonth(ctx: Context, month: string, automatic: boolean) {
  const report = await monthReport(ctx, month);
  const recipients = await rows<RecipientRow>(statement(ctx, `SELECT r.user_id, r.version, ru.authz_version AS authz, d.address
    FROM report_recipients r JOIN users ru ON ru.id = r.user_id AND ru.active = 1
    LEFT JOIN ${ctx.company ? 'surf_destinations' : 'delivery_destinations'} d ON d.user_id = r.user_id AND d.channel = 'email' AND d.active = 1
    WHERE r.active = 1 ORDER BY ru.name, r.user_id LIMIT ${recipientLimit}`));
  const mailed = recipients.filter((row) => row.address);
  const pending = recipients.filter(row => !row.address)
    .map(({ user_id: id, version, authz }) => ({ id, version, authz }));
  const skipped = pending.length;
  const mail = reportMail(report);
  return commit(ctx, {
    action: 'report.monthly', target: `monthly-report:${month}`, input: [month],
    gate: `SELECT 1 FROM ${actorSource(ctx)} WHERE ${activeActor} AND u.role = 'admin'
      AND NOT EXISTS (SELECT 1 FROM monthly_reports WHERE month = ?)`,
    gateArgs: [ctx.actor.id, month],
    detail: `json_object('month',?,'mailed',?,'skipped',?,'automatic',json(?))`,
    detailArgs: [month, mailed.length, skipped, JSON.stringify(automatic)],
    write: (event, now) => [
      statement(ctx, `INSERT INTO monthly_reports (month,data,mailed,skipped,automatic,generated_by,generated_at,event_id)
        SELECT ?,?,?,?,?,?,?,? WHERE ${committed}`,
      month, JSON.stringify(report), mailed.length, skipped, automatic ? 1 : 0, ctx.actor.id, now, event, event),
      ...(ctx.company && skipped ? [statement(ctx, `INSERT INTO surf_report_recovery (month,skipped,subject,body)
        SELECT ?,?,?,? WHERE ${committed}`, month, JSON.stringify(pending), mail.subject, mail.body, event)] : []),
      ...mailed.map((row) => statement(ctx, `INSERT INTO report_mailings (month,user_id,address,subject,body,sent_at)
        SELECT ?,?,?,?,?,? WHERE ${committed}`, month, row.user_id, row.address, mail.subject, mail.body, now, event)),
    ],
  });
}

// Eligibility and number of recipients are evaluated in the audit/write transaction.
async function retryMonthly(ctx: Context) {
  if (!ctx.company || ctx.actor.role !== 'admin') forbidden();
  const month = monthValue((await jsonInput(ctx.request, ['month'])).month);
  const action = 'report.monthly.retry';
  const replay = await replayed(ctx, action, [month]);
  if (replay) return json(replay);
  const result = await commit(ctx, {
    action, target: `monthly-report:${month}`, input: [month],
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role='admin'
      AND EXISTS (SELECT 1 FROM surf_report_retryable WHERE month=?)`,
    gateArgs: [ctx.actor.id, month],
    detail: `json_object('month',?,'mailed',(SELECT count(*) FROM surf_report_retryable WHERE month=?))`,
    detailArgs: [month, month],
    write: (event, now) => [statement(ctx, `INSERT INTO report_mailings (month,user_id,address,subject,body,sent_at)
      SELECT month,user_id,address,subject,body,? FROM surf_report_retryable WHERE month=? AND ${committed}`,
      now, month, event)],
  });
  return json(result);
}

/** POST /reports/monthly {month}: an administrator fixes a past month that was not fixed yet. */
export async function monthlyCreate(ctx: Context) {
  if (ctx.actor.role !== 'admin') forbidden();
  const body = await jsonInput(ctx.request, ['month']);
  const month = monthValue(body.month);
  const replay = await replayed(ctx, 'report.monthly', [month]);
  if (replay) return json(replay);
  if (month >= monthOf(Date.now())) throw new HttpError(409, 'MONTH_NOT_OVER', '確定できるのは終わった月だけです。');
  const exists = await statement(ctx, 'SELECT 1 FROM monthly_reports WHERE month = ?', month).first();
  if (exists) throw new HttpError(409, 'REPORT_FIXED', 'この月のレポートは確定済みです。');
  const result = await fixMonth(ctx, month, false);
  return json({ ...result, month }, result.replay ? 200 : 201);
}

/** POST /reports/monthly/scan: fixes the due month (the previous one, from the 1st 09:00 JST) once. */
export async function monthlyScan(ctx: Context) {
  if (ctx.actor.role !== 'admin') forbidden();
  let manual = true;
  if ((ctx.request.headers.get('content-type') ?? '').includes('application/json')) {
    const body = await jsonInput(ctx.request, ['automatic']);
    if (body.automatic !== undefined && typeof body.automatic !== 'boolean') invalid('自動実行の指定を確認してください。');
    manual = body.automatic !== true;
  }
  const month = dueMonth(Date.now());
  const exists = await statement(ctx, 'SELECT 1 FROM monthly_reports WHERE month = ?', month).first();
  if (exists) return json({ operationId: null, targetId: `monthly-report:${month}`, replay: false, month, fixed: false });
  const replay = await replayed(ctx, 'report.monthly', [month]);
  if (replay) return json({ ...replay, month, fixed: false });
  try {
    const result = await fixMonth(ctx, month, !manual);
    const row = await statement(ctx, 'SELECT mailed,skipped FROM monthly_reports WHERE month = ?', month)
      .first<{ mailed: number; skipped: number }>();
    return json({ ...result, month, fixed: !result.replay, mailed: Number(row?.mailed ?? 0), skipped: Number(row?.skipped ?? 0) });
  } catch (error) {
    // Another scan fixed the month between the check and the batch.
    if (error instanceof HttpError && error.status === 409) {
      return json({ operationId: null, targetId: `monthly-report:${month}`, replay: false, month, fixed: false });
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function requireStaff(ctx: Context) {
  if (ctx.actor.role !== 'agent' && ctx.actor.role !== 'admin') forbidden();
}

function monthlyCsv(report: MonthReport, scope: string, fixedAt: string | null) {
  const lines: ReportLine[] = [['対象月(JST)','範囲','確定日時(UTC)','指標','区分','値','分子','母数']];
  for (const r of [report, report.previous]) {
    const add = (metric: string, value: number | null, part: number | null = null,
      base: number | null = null, label = '') =>
      lines.push([r.month, scope, fixedAt, metric, label, value, part, base]);
    add('受付', r.created);
    add('解決', r.resolved);
    add('未解決', r.backlog);
    add('初回応答SLA(%)', r.firstResponse.percent, r.firstResponse.met, r.firstResponse.denominator);
    add('解決SLA(%)', r.resolution.percent, r.resolution.met, r.resolution.denominator);
    add('平均解決時間(時間)', r.mttrHours);
    const s = r.satisfaction;
    add('回答数', s.responses);
    add('平均満足度', s.average);
    add('低評価', s.low);
    add('回答率(%)', s.ratePercent, s.answeredTickets, s.resolvedTickets);
    s.distribution.forEach((count, i) => add('評価分布', count, null, null, String(i + 1)));
    for (const item of r.byCategory) {
      add('カテゴリ別受付', item.created, null, null, item.category);
      add('カテゴリ別解決', item.resolved, null, null, item.category);
    }
  }
  return { response: reportCsv(`monthly-${report.month}`, lines), rows: lines.length - 1 };
}

// Company agents always receive a fresh calculation under current permissions.
export async function monthlyRead(ctx: Context, url: URL) {
  requireStaff(ctx);
  // Fixed snapshots include prior months and backlog outside a bounded audit window.
  if (ctx.company && await auditorGrantFor(ctx.db, ctx.actor.id)) return forbidden();
  const now = Date.now();
  const current = monthOf(now);
  const [stored, latest] = await Promise.all([
    rows<{ month: string }>(statement(ctx, `SELECT month FROM monthly_reports ORDER BY month DESC LIMIT ${storedMonthLimit}`)),
    statement(ctx, 'SELECT month FROM monthly_reports ORDER BY month DESC LIMIT 1').first<{ month: string }>(),
  ]);
  const requested = url.searchParams.get('month');
  const month = requested ? monthValue(requested) : latest?.month ?? shiftMonth(current, -1);
  if (month > current) invalid('これから先の月は表示できません。');
  const { from, to } = monthBounds(month);
  const admin = ctx.actor.role === 'admin';
  const organization = !ctx.company || admin;
  const [fixed, low, mailings, retryable] = await Promise.all([
    statement(ctx, `SELECT ${organization ? 'r.data,r.mailed,r.skipped,r.automatic,g.name AS generated_by,' : ''} r.generated_at
      FROM monthly_reports r JOIN users g ON g.id = r.generated_by WHERE r.month = ?`, month)
      .first<{ data: string; mailed: number; skipped: number; automatic: number; generated_at: string; generated_by: string }>(),
    rows<Record<string, unknown>>(statement(ctx, `SELECT t.id,t.number,t.kind,t.title,sv.rating,sv.comment,sv.answered_at,
        a.name AS assignee
      FROM ticket_surveys sv JOIN tickets t ON t.id = sv.ticket_id LEFT JOIN users a ON a.id = sv.assignee_id
      JOIN users u ON ${activeActor}
      WHERE sv.answered_at >= ? AND sv.answered_at <= ? AND sv.rating <= 2 AND ${staffTicket} ${ctx.company ? 'AND t.merged_into_id IS NULL' : ''}
      ORDER BY sv.answered_at DESC, t.id LIMIT ${lowLimit}`, ctx.actor.id, from, to)),
    admin ? rows<{ name: string; address: string; sent_at: string }>(statement(ctx, `SELECT mu.name,m.address,m.sent_at
      FROM report_mailings m JOIN users mu ON mu.id = m.user_id WHERE m.month = ? ORDER BY mu.name`, month)) : Promise.resolve([]),
    ctx.company && admin ? statement(ctx, 'SELECT count(*) AS n FROM surf_report_retryable WHERE month=?', month)
      .first<number>('n') : null,
  ]);
  const snapshot = fixed && organization ? fixed : null;
  const scope = snapshot ? 'organization' : 'visible';
  const report = snapshot ? JSON.parse(snapshot.data) as MonthReport : await monthReport(ctx, month);
  if (ctx.company && url.searchParams.get('format') === 'csv') {
    const csv = monthlyCsv(report, scope, snapshot?.generated_at ?? null);
    await recordExport(ctx, {
      action: 'report.monthly.export',
      target: `monthly-report:${month}`,
      detail: { format: 'csv', rows: csv.rows, month, scope },
    });
    return csv.response;
  }
  return json({
    month, current, dueMonth: dueMonth(now),
    months: stored.map((row) => row.month),
    fixed: fixed && organization ? {
      generatedAt: fixed.generated_at, generatedBy: fixed.generated_by, automatic: Boolean(fixed.automatic),
      mailed: Number(fixed.mailed), skipped: Number(fixed.skipped),
    } : fixed ? { generatedAt: fixed.generated_at } : null,
    scope,
    ...(ctx.company && admin ? { retryable: Number(retryable ?? 0) } : {}),
    report,
    lowRatings: low.map((row) => ({
      ticketId: row.id, number: Number(row.number), kind: row.kind, title: row.title,
      rating: Number(row.rating), comment: row.comment, answeredAt: row.answered_at, assignee: row.assignee ?? null,
    })),
    mailings: mailings.map((row) => ({ name: row.name, address: row.address, sentAt: row.sent_at })),
    canFix: admin && !fixed && month < current,
    canManage: admin,
  });
}

// ---------------------------------------------------------------------------
// Recipients
// ---------------------------------------------------------------------------

/** GET /reports/monthly/recipients (admin): the recipients and the users who can be added. */
export async function recipientList(ctx: Context) {
  if (ctx.actor.role !== 'admin' || (ctx.company && await auditorGrantFor(ctx.db, ctx.actor.id))) forbidden();
  const [recipients, users] = await Promise.all([
    rows<Record<string, unknown>>(statement(ctx, `SELECT r.user_id,ru.name,ru.role,ru.active AS user_active,r.active,r.version,
        d.address
      FROM report_recipients r JOIN users ru ON ru.id = r.user_id
      LEFT JOIN ${ctx.company ? 'surf_destinations' : 'delivery_destinations'} d ON d.user_id = r.user_id AND d.channel = 'email' AND d.active = 1
      ORDER BY r.active DESC, ru.name, r.user_id`)),
    rows<{ id: string; name: string; role: string }>(statement(ctx, `SELECT id,name,role FROM users
      WHERE active = 1 AND id NOT IN (SELECT user_id FROM report_recipients) ORDER BY name, id`)),
  ]);
  return json({
    recipients: recipients.map((row) => ({
      userId: row.user_id, name: row.name, role: row.role, userActive: Boolean(row.user_active),
      active: Boolean(row.active), version: Number(row.version), address: row.address ?? null,
    })),
    users,
    limit: recipientLimit,
  });
}

/** PUT /reports/monthly/recipients/:userId {active, version} (admin; version null adds the user). */
export async function recipientSave(ctx: Context, userId: string) {
  if (ctx.actor.role !== 'admin') forbidden();
  const body = await jsonInput(ctx.request, ['active', 'version']);
  if (typeof body.active !== 'boolean') invalid('配信するかどうかを指定してください。');
  const active = body.active;
  const version = body.version === null || body.version === undefined ? null : integer(body.version, 1, 1_000_000);
  const input = [userId, active, version];
  const replay = await replayed(ctx, 'report.recipient', input);
  if (replay) return json(replay);
  const existing = await statement(ctx, 'SELECT version FROM report_recipients WHERE user_id = ?', userId)
    .first<{ version: number }>();
  if (version === null) {
    if (existing) conflict();
    const user = await statement(ctx, 'SELECT 1 FROM users WHERE id = ? AND active = 1', userId).first();
    if (!user) throw new HttpError(409, 'RECIPIENT_INVALID', '配信先にできるのは有効な利用者だけです。');
    if (!active) invalid('追加する配信先は有効にしてください。');
    const count = await statement(ctx, 'SELECT COUNT(*) AS n FROM report_recipients WHERE active = 1').first<{ n: number }>();
    if (Number(count?.n ?? 0) >= recipientLimit) throw new HttpError(409, 'RECIPIENT_LIMIT', `配信先は${recipientLimit}人までです。`);
  } else if (!existing || Number(existing.version) !== version) {
    conflict();
  }
  const admin = `SELECT 1 FROM users u WHERE ${activeActor} AND u.role = 'admin'`;
  const result = await commit(ctx, version === null ? {
    action: 'report.recipient', target: userId, input,
    gate: `${admin} AND EXISTS (SELECT 1 FROM users WHERE id = ? AND active = 1)
      AND NOT EXISTS (SELECT 1 FROM report_recipients WHERE user_id = ?)
      AND (SELECT COUNT(*) FROM report_recipients WHERE active = 1) < ${recipientLimit}`,
    gateArgs: [ctx.actor.id, userId, userId],
    detail: `json_object('active',json('true'))`,
    write: (event, now) => [statement(ctx, `INSERT INTO report_recipients (user_id,active,version,updated_by,created_at,updated_at)
      SELECT ?,1,1,?,?,? WHERE ${committed}`, userId, ctx.actor.id, now, now, event)],
  } : {
    action: 'report.recipient', target: userId, input,
    gate: `${admin} AND EXISTS (SELECT 1 FROM report_recipients WHERE user_id = ? AND version = ?)`,
    gateArgs: [ctx.actor.id, userId, version],
    detail: `json_object('active',json(?),'version',?)`, detailArgs: [JSON.stringify(active), version],
    write: (event, now) => [statement(ctx, `UPDATE report_recipients SET active = ?, version = version + 1,
        updated_by = ?, updated_at = ?
      WHERE user_id = ? AND version = ? AND ${committed}`, active ? 1 : 0, ctx.actor.id, now, userId, version, event)],
  });
  return json(result, version === null && !result.replay ? 201 : 200);
}

/** /reports/monthly... routes. */
export function monthlyRoute(ctx: Context, url: URL, path: string[]): Promise<Response> | undefined {
  const method = ctx.request.method;
  const [, scope, action, userId] = path;
  if (scope !== 'monthly') return undefined;
  if (path.length === 2 && method === 'GET') return monthlyRead(ctx, url);
  if (path.length === 2 && method === 'POST') return monthlyCreate(ctx);
  if (path.length === 3 && action === 'retry' && method === 'POST' && ctx.company) return retryMonthly(ctx);
  if (path.length === 3 && action === 'scan' && method === 'POST') return monthlyScan(ctx);
  if (path.length === 3 && action === 'recipients' && method === 'GET') return recipientList(ctx);
  if (path.length === 4 && action === 'recipients' && method === 'PUT') return recipientSave(ctx, userId);
  return undefined;
}

