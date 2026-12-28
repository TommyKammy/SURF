// Scheduled tickets (SMB operations automation, item 7).
//
// Agents and administrators register routine work (monthly patching, backup
// checks, certificate and contract renewals) as schedules. A recurring
// schedule creates one ticket per occurrence; a renewal schedule creates one
// ticket per asset contract or SaaS license of its group, a number of days
// before it expires or renews. The periodic scan (POST /schedules/scan, run
// by local/delivery-runner.mjs) creates them. Each occurrence has one run row
// whose unique key keeps concurrent or repeated scans from creating a second
// ticket, and the ticket, the run and the next occurrence are written in the
// same batch as the operation record. Occurrences missed while the scan was
// stopped become one ticket, with the number missed recorded.

import { categories } from './domain.js';
import { choice, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing, conflict } from './http.js';
import { activeActor, actorSource, commit, committed, replayed, rows, statement, type Context } from './store.js';
import {
  dueOccurrence, fillTemplate, frequencies, isCalendarDate, isTimeOfDay, jstDate, maxEvery, occurrenceAfter,
  occurrenceValues, upcoming, type Frequency, type Recurrence,
} from './recurrence.js';

const kinds = ['incident', 'request'] as const;
const scheduleKinds = ['recurring', 'renewal'] as const;
const renewalSources = ['asset_contract', 'saas_license'] as const;
type RenewalSource = typeof renewalSources[number];
/** Tickets created by one scan at most; the rest wait for the next tick. */
export const scanLimit = 20;
const listLimit = 200;
const sourceLabels: Record<RenewalSource, string> = { asset_contract: '保守契約', saas_license: 'SaaS の更新' };

const staff = `u.role IN ('agent','admin')`;
const manageAs = (alias: string) => `(u.role = 'admin' OR (u.role = 'agent' AND EXISTS (
  SELECT 1 FROM memberships m JOIN support_groups mg ON mg.id = m.group_id AND mg.active = 1
  WHERE m.user_id = u.id AND m.group_id = ${alias}.group_id)))`;
const manage = manageAs('s');
/** The group given as the next placeholder is active and the actor (u) may use it. */
const groupManageable = `EXISTS (SELECT 1 FROM support_groups g WHERE g.id = ? AND g.active = 1
  AND (u.role = 'admin' OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = g.id)))`;
/** Placeholders: assignee, assignee, group. Empty, or an active agent of the group. */
const assigneeAllowed = `(? IS NULL OR EXISTS (SELECT 1 FROM users a JOIN memberships am ON am.user_id = a.id
  WHERE a.id = ? AND a.active = 1 AND a.role IN ('agent','admin') AND am.group_id = ?))`;

function requireStaff(ctx: Context) {
  if (ctx.actor.role !== 'agent' && ctx.actor.role !== 'admin') forbidden();
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

interface ScheduleInput {
  name: string;
  kind: typeof scheduleKinds[number];
  title: string;
  description: string;
  category: string;
  ticketKind: typeof kinds[number];
  impact: number;
  urgency: number;
  groupId: string;
  assigneeId: string | null;
  active: boolean;
  recurrence: Recurrence | null;
  skipIfOpen: boolean;
  source: RenewalSource | null;
  leadDays: number | null;
}

const inputFields = ['name', 'kind', 'title', 'description', 'category', 'ticketKind', 'impact', 'urgency', 'groupId',
  'assigneeId', 'active', 'frequency', 'every', 'weekdays', 'monthDay', 'monthWeek', 'monthWeekday', 'time', 'startsOn',
  'skipIfOpen', 'source', 'leadDays'];

function flag(value: unknown, label: string, fallback: boolean) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') invalid(`${label}を確認してください。`);
  return value as boolean;
}

function recurrenceInput(body: Record<string, unknown>): Recurrence {
  const frequency = choice(body.frequency, frequencies) as Frequency;
  const every = integer(body.every ?? 1, 1, maxEvery(frequency));
  if (!isTimeOfDay(body.time)) invalid('時刻を HH:MM で指定してください。');
  if (!isCalendarDate(body.startsOn)) invalid('開始日を確認してください。');
  let weekdays = 0;
  let monthDay: number | null = null;
  let monthWeek: number | null = null;
  let monthWeekday: number | null = null;
  if (frequency === 'weekly') {
    if (!Array.isArray(body.weekdays) || !body.weekdays.length || body.weekdays.length > 7) invalid('曜日を選んでください。');
    for (const day of body.weekdays as unknown[]) weekdays |= 1 << integer(day, 0, 6);
  }
  if (frequency === 'monthly') {
    if (body.monthDay !== undefined && body.monthDay !== null) {
      if (body.monthWeek !== undefined && body.monthWeek !== null) invalid('毎月の日付と第N曜日は、どちらか一方を指定してください。');
      monthDay = integer(body.monthDay, 0, 31);
    } else {
      monthWeek = integer(body.monthWeek, 1, 5);
      monthWeekday = integer(body.monthWeekday, 0, 6);
    }
  }
  return { frequency, every, weekdays, monthDay, monthWeek, monthWeekday, time: body.time as string, startsOn: body.startsOn as string };
}

function scheduleInput(body: Record<string, unknown>): ScheduleInput {
  const kind = choice(body.kind, scheduleKinds);
  const assignee = body.assigneeId === undefined || body.assigneeId === null || body.assigneeId === ''
    ? null : field(body.assigneeId, '担当者', 80);
  const input: ScheduleInput = {
    name: field(body.name, '名前', 80),
    kind,
    title: field(body.title, '件名', 120),
    description: body.description === undefined || body.description === null ? '' : field(body.description, '詳細', 4000, 0),
    category: choice(body.category, categories),
    ticketKind: body.ticketKind === undefined ? 'request' : choice(body.ticketKind, kinds),
    impact: integer(body.impact ?? 3, 1, 3),
    urgency: integer(body.urgency ?? 3, 1, 3),
    groupId: field(body.groupId, '担当グループ', 80),
    assigneeId: assignee,
    active: flag(body.active, '有効かどうか', true),
    recurrence: null,
    skipIfOpen: flag(body.skipIfOpen, '未解決のときの扱い', true),
    source: null,
    leadDays: null,
  };
  if (kind === 'recurring') input.recurrence = recurrenceInput(body);
  else {
    input.source = choice(body.source, renewalSources);
    input.leadDays = integer(body.leadDays, 1, 180);
  }
  return input;
}

function nextRun(input: ScheduleInput, nowMs: number) {
  if (!input.recurrence || !input.active) return null;
  const next = occurrenceAfter(input.recurrence, nowMs);
  if (next === null) invalid('5年以内に次の予定がありません。周期と開始日を確認してください。');
  return new Date(next!).toISOString();
}

async function precheck(ctx: Context, input: ScheduleInput) {
  const found = await statement(ctx, `SELECT
      EXISTS (SELECT 1 FROM support_groups g WHERE g.id = ? AND g.active = 1) AS group_ok,
      ${groupManageable} AS group_allowed, ${assigneeAllowed} AS assignee_ok
    FROM users u WHERE ${activeActor}`,
  input.groupId, input.groupId, input.assigneeId, input.assigneeId, input.groupId, ctx.actor.id)
    .first<{ group_ok: number; group_allowed: number | null; assignee_ok: number }>();
  if (!found?.group_ok) {
    if (ctx.actor.role === 'admin') throw new HttpError(400, 'GROUP_NOT_FOUND', '担当グループを確認してください。');
    forbidden();
  }
  if (!found.group_allowed) forbidden();
  if (!found.assignee_ok) throw new HttpError(409, 'ASSIGNEE_NOT_MEMBER', '担当者は担当グループに所属する有効な担当者から選んでください。');
}

function scheduleValues(input: ScheduleInput) {
  const r = input.recurrence;
  return [
    input.name, input.kind, input.title, input.description, input.category, input.ticketKind, input.impact, input.urgency,
    input.groupId, input.assigneeId,
    r?.frequency ?? null, r ? r.every : null, r && r.frequency === 'weekly' ? r.weekdays : null,
    r && r.frequency === 'monthly' ? r.monthDay : null, r && r.frequency === 'monthly' ? r.monthWeek : null,
    r && r.frequency === 'monthly' ? r.monthWeekday : null, r?.time ?? null, r?.startsOn ?? null,
    input.skipIfOpen ? 1 : 0, input.source, input.leadDays, input.active ? 1 : 0,
  ];
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

interface ScheduleRow {
  id: string; name: string; kind: 'recurring' | 'renewal'; title: string; description: string; category: string;
  ticket_kind: typeof kinds[number]; impact: number; urgency: number; group_id: string; group_name: string;
  assignee_id: string | null; assignee_name: string | null; requester_id: string; requester_name: string;
  requester_active: number; frequency: Frequency | null; every: number | null; weekdays: number | null;
  month_day: number | null; month_week: number | null; month_weekday: number | null; at_time: string | null;
  starts_on: string | null; skip_if_open: number; next_run_at: string | null; source: RenewalSource | null;
  lead_days: number | null; active: number; last_run_at: string | null; version: number; updated_at: string;
  last_outcome: string | null; created_count: number; can_manage: number;
}

const scheduleColumns = `s.id,s.name,s.kind,s.title,s.description,s.category,s.ticket_kind,s.impact,s.urgency,s.group_id,
  g.name AS group_name,s.assignee_id,assignee.name AS assignee_name,s.requester_id,requester.name AS requester_name,
  requester.active AS requester_active,s.frequency,s.every,s.weekdays,s.month_day,s.month_week,s.month_weekday,s.at_time,
  s.starts_on,s.skip_if_open,s.next_run_at,s.source,s.lead_days,s.active,s.last_run_at,s.version,s.updated_at,
  (SELECT r.outcome FROM ticket_schedule_runs r WHERE r.schedule_id = s.id ORDER BY r.ran_at DESC, r.id DESC LIMIT 1) AS last_outcome,
  (SELECT count(*) FROM ticket_schedule_runs r WHERE r.schedule_id = s.id AND r.outcome = 'created') AS created_count,
  ${manage} AS can_manage`;
const scheduleFrom = (ctx: Context) => `FROM ticket_schedules s JOIN support_groups g ON g.id = s.group_id
  LEFT JOIN users assignee ON assignee.id = s.assignee_id JOIN users requester ON requester.id = s.requester_id
  JOIN ${actorSource(ctx)} ON ${activeActor}`;

function rule(row: Pick<ScheduleRow, 'frequency' | 'every' | 'weekdays' | 'month_day' | 'month_week' | 'month_weekday' | 'at_time' | 'starts_on'>): Recurrence | null {
  if (!row.frequency || !row.at_time || !row.starts_on) return null;
  return {
    frequency: row.frequency, every: Number(row.every ?? 1), weekdays: Number(row.weekdays ?? 0),
    monthDay: row.month_day === null ? null : Number(row.month_day),
    monthWeek: row.month_week === null ? null : Number(row.month_week),
    monthWeekday: row.month_weekday === null ? null : Number(row.month_weekday),
    time: row.at_time, startsOn: row.starts_on,
  };
}

function scheduleView(row: ScheduleRow) {
  const weekdays: number[] = [];
  for (let day = 0; day < 7; day += 1) if ((Number(row.weekdays ?? 0) >> day) & 1) weekdays.push(day);
  return {
    id: row.id, name: row.name, kind: row.kind, title: row.title, description: row.description, category: row.category,
    ticketKind: row.ticket_kind, impact: Number(row.impact), urgency: Number(row.urgency),
    groupId: row.group_id, groupName: row.group_name, assigneeId: row.assignee_id, assigneeName: row.assignee_name,
    requesterId: row.requester_id, requesterName: row.requester_name, requesterActive: Boolean(row.requester_active),
    frequency: row.frequency, every: row.every === null ? null : Number(row.every), weekdays,
    monthDay: row.month_day === null ? null : Number(row.month_day),
    monthWeek: row.month_week === null ? null : Number(row.month_week),
    monthWeekday: row.month_weekday === null ? null : Number(row.month_weekday),
    time: row.at_time, startsOn: row.starts_on, skipIfOpen: Boolean(row.skip_if_open),
    source: row.source, leadDays: row.lead_days === null ? null : Number(row.lead_days),
    active: Boolean(row.active), nextRunAt: row.next_run_at, lastRunAt: row.last_run_at,
    lastOutcome: row.last_outcome, createdCount: Number(row.created_count),
    version: Number(row.version), updatedAt: row.updated_at, canManage: Boolean(row.can_manage),
  };
}

async function scheduleRow(ctx: Context, id: string) {
  return statement(ctx, `SELECT ${scheduleColumns} ${scheduleFrom(ctx)} WHERE s.id = ?`, ctx.actor.id, id).first<ScheduleRow>();
}

export async function scheduleList(ctx: Context, url: URL) {
  requireStaff(ctx);
  const view = url.searchParams.get('view') ?? 'active';
  if (view !== 'active' && view !== 'inactive') return invalid('表示の種類を確認してください。');
  const found = await rows<ScheduleRow>(statement(ctx, `SELECT ${scheduleColumns} ${scheduleFrom(ctx)}
    WHERE s.active = ? ORDER BY s.next_run_at IS NULL, s.next_run_at, s.name, s.id LIMIT ?`,
  ctx.actor.id, view === 'active' ? 1 : 0, listLimit + 1));
  return json({ schedules: found.slice(0, listLimit).map(scheduleView), truncated: found.length > listLimit });
}

/** Contracts or licenses of a renewal schedule's group in its window (and the next ones after it). */
async function renewalTargets(ctx: Context, row: ScheduleRow, today: string) {
  const sql = row.source === 'asset_contract'
    ? `SELECT c.id AS source_id, c.expires_on AS due_on, a.name || '（' || c.name || '）' AS target_name, a.id AS link_id
        FROM asset_contracts c JOIN assets a ON a.id = c.asset_id AND a.status != 'retired' AND a.group_id = ?
        WHERE c.expires_on >= ? ORDER BY c.expires_on, c.id LIMIT 10`
    : `SELECT l.id AS source_id, l.renews_on AS due_on, l.name AS target_name, l.id AS link_id
        FROM saas_licenses l WHERE l.group_id = ? AND l.active = 1 AND l.renews_on >= ?
        ORDER BY l.renews_on, l.id LIMIT 10`;
  const found = await rows<{ source_id: string; due_on: string; target_name: string; link_id: string }>(statement(ctx, sql, row.group_id, today));
  const runs = found.length ? await rows<{ occurrence: string; ticket_id: string | null }>(statement(ctx, `SELECT occurrence,ticket_id
      FROM ticket_schedule_runs WHERE schedule_id = ? AND occurrence IN (SELECT value FROM json_each(?))`,
    row.id, JSON.stringify(found.map((target) => `${row.source}:${target.source_id}:${target.due_on}`)))) : [];
  const ticketed = new Map(runs.map((run) => [run.occurrence, run.ticket_id]));
  return found.map((target) => {
    const key = `${row.source}:${target.source_id}:${target.due_on}`;
    const createOn = new Date(Date.parse(target.due_on + 'T00:00:00Z') - Number(row.lead_days) * 86_400_000).toISOString().slice(0, 10);
    return { name: target.target_name, dueOn: target.due_on, createOn, linkId: target.link_id, ticketId: ticketed.get(key) ?? null, created: ticketed.has(key) };
  });
}

export async function scheduleRead(ctx: Context, id: string) {
  requireStaff(ctx);
  const row = await scheduleRow(ctx, id);
  if (!row) return missing();
  const now = Date.now();
  const recurrence = rule(row);
  const [runs, targets] = await Promise.all([
    rows<Record<string, unknown>>(statement(ctx, `SELECT r.id,r.occurrence,r.outcome,r.missed,r.ran_at,r.ticket_id,
        t.number,t.kind,t.title,t.status
      FROM ticket_schedule_runs r LEFT JOIN tickets t ON t.id = r.ticket_id
      WHERE r.schedule_id = ? ORDER BY r.ran_at DESC, r.id DESC LIMIT 20`, id)),
    row.kind === 'renewal' ? renewalTargets(ctx, row, jstDate(now)) : Promise.resolve([]),
  ]);
  // The plan starts at the stored next run, which may be due and not yet scanned.
  const from = row.next_run_at ? Date.parse(row.next_run_at) - 1 : now;
  const plan = recurrence && row.active ? upcoming(recurrence, from, 3) : [];
  return json({
    schedule: scheduleView(row),
    upcoming: plan.map((ms) => new Date(ms).toISOString()),
    targets,
    runs: runs.map((run) => ({
      id: run.id, occurrence: run.occurrence, outcome: run.outcome, missed: Number(run.missed), ranAt: run.ran_at,
      ticketId: run.ticket_id, number: run.number, kind: run.kind, title: run.title, status: run.status,
    })),
  });
}

/** For ticket detail (needs t and u): the schedule that created a ticket, for staff only. */
export const ticketScheduleColumns = (staffTicket: string) => `
  (SELECT sr.schedule_id FROM ticket_schedule_runs sr WHERE sr.ticket_id = t.id AND ${staffTicket}) AS schedule_id,
  (SELECT ts.name FROM ticket_schedule_runs sr JOIN ticket_schedules ts ON ts.id = sr.schedule_id
    WHERE sr.ticket_id = t.id AND ${staffTicket}) AS schedule_name,`;

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export async function scheduleCreate(ctx: Context) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, inputFields);
  const input = scheduleInput(body);
  const replay = await replayed(ctx, 'schedule.create', input);
  if (replay) return json(replay, 200);
  await precheck(ctx, input);
  const next = nextRun(input, Date.now());
  const id = crypto.randomUUID();
  const result = await commit(ctx, {
    action: 'schedule.create', target: id, input,
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND ${staff} AND ${groupManageable} AND ${assigneeAllowed}`,
    gateArgs: [ctx.actor.id, input.groupId, input.assigneeId, input.assigneeId, input.groupId],
    detail: "json_object('kind',?,'group',?,'nextRunAt',?)",
    detailArgs: [input.kind, input.groupId, next],
    write: (event, now) => [statement(ctx, `INSERT INTO ticket_schedules (id,name,kind,title,description,category,
        ticket_kind,impact,urgency,group_id,assignee_id,frequency,every,weekdays,month_day,month_week,month_weekday,
        at_time,starts_on,skip_if_open,source,lead_days,active,requester_id,next_run_at,created_by,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
    id, ...scheduleValues(input), ctx.actor.id, next, ctx.actor.id, now, now, event)],
  });
  return json(result, 201);
}

export async function scheduleUpdate(ctx: Context, id: string) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, ['version', ...inputFields]);
  const version = integer(body.version, 1, 2_147_483_647);
  const input = scheduleInput(body);
  const replay = await replayed(ctx, 'schedule.update', [id, version, input]);
  if (replay) return json(replay);
  const current = await scheduleRow(ctx, id);
  if (!current) return missing();
  if (!current.can_manage) return forbidden();
  if (Number(current.version) !== version) return conflict();
  if (current.kind !== input.kind) invalid('定期起票の種類は変えられません。');
  await precheck(ctx, input);
  const next = nextRun(input, Date.now());
  const result = await commit(ctx, {
    action: 'schedule.update', target: id, input: [id, version, input],
    gate: `SELECT 1 FROM ticket_schedules s JOIN users u ON ${activeActor}
      WHERE s.id = ? AND s.version = ? AND ${staff} AND ${manage} AND ${groupManageable} AND ${assigneeAllowed}`,
    gateArgs: [ctx.actor.id, id, version, input.groupId, input.assigneeId, input.assigneeId, input.groupId],
    detail: `(SELECT json_object('fromActive',active,'active',?,'fromGroup',group_id,'group',?,'nextRunAt',?,
      'version',version + 1) FROM ticket_schedules WHERE id = ?)`,
    detailArgs: [input.active ? 1 : 0, input.groupId, next, id],
    write: (event, now) => [statement(ctx, `UPDATE ticket_schedules SET name = ?,kind = ?,title = ?,description = ?,
        category = ?,ticket_kind = ?,impact = ?,urgency = ?,group_id = ?,assignee_id = ?,frequency = ?,every = ?,
        weekdays = ?,month_day = ?,month_week = ?,month_weekday = ?,at_time = ?,starts_on = ?,skip_if_open = ?,
        source = ?,lead_days = ?,active = ?,requester_id = ?,next_run_at = ?,version = version + 1,updated_at = ?
      WHERE id = ? AND version = ? AND ${committed}`,
    ...scheduleValues(input), ctx.actor.id, next, now, id, version, event)],
  });
  return json(result);
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

interface RunItem {
  runId: string;
  ticketId: string;
  scheduleId: string;
  version: number;
  occurrence: string;
  /** Recurring scans move the schedule on only from the expected next run. */
  expectedNext: string | null;
  next: string | null;
  missed: number;
  checkOpen: boolean;
  title: string;
  description: string;
}

function runStatements(ctx: Context, event: string, now: string, item: RunItem) {
  return [
    statement(ctx, `INSERT INTO ticket_schedule_runs (id,schedule_id,occurrence,outcome,missed,event_id,ran_at)
      SELECT ?,s.id,?,CASE
          WHEN NOT EXISTS (SELECT 1 FROM users rq WHERE rq.id = s.requester_id AND rq.active = 1) THEN 'requester_inactive'
          WHEN NOT EXISTS (SELECT 1 FROM support_groups sg WHERE sg.id = s.group_id AND sg.active = 1) THEN 'group_inactive'
          WHEN ? = 1 AND s.skip_if_open = 1 AND EXISTS (SELECT 1 FROM ticket_schedule_runs pr
            JOIN tickets pt ON pt.id = pr.ticket_id
            WHERE pr.schedule_id = s.id AND pt.status IN ('open','pending') AND pt.merged_into_id IS NULL) THEN 'skipped_open'
          ELSE 'created' END,?,?,?
      FROM ticket_schedules s
      WHERE s.id = ? AND s.version = ? AND s.active = 1 AND (? IS NULL OR s.next_run_at = ?) AND ${committed}
      ON CONFLICT(schedule_id, occurrence) DO NOTHING`,
    item.runId, item.occurrence, item.checkOpen ? 1 : 0, item.missed, event, now,
    item.scheduleId, item.version, item.expectedNext, item.expectedNext, event),
    statement(ctx, `INSERT INTO tickets (id,requester_id,title,description,category,impact,urgency,group_id,assignee_id,
        routing_source,created_at,updated_at,kind)
      SELECT ?,s.requester_id,?,?,s.category,s.impact,s.urgency,s.group_id,
        (SELECT a.id FROM users a JOIN memberships am ON am.user_id = a.id AND am.group_id = s.group_id
          WHERE a.id = s.assignee_id AND a.active = 1 AND a.role IN ('agent','admin')),
        'manual',?,?,s.ticket_kind
      FROM ticket_schedules s JOIN ticket_schedule_runs r ON r.schedule_id = s.id
      WHERE s.id = ? AND r.id = ? AND r.event_id = ? AND r.outcome = 'created'`,
    item.ticketId, item.title, item.description, now, now, item.scheduleId, item.runId, event),
    statement(ctx, `UPDATE ticket_schedule_runs SET ticket_id = ?
      WHERE id = ? AND event_id = ? AND outcome = 'created' AND EXISTS (SELECT 1 FROM tickets WHERE id = ?)`,
    item.ticketId, item.runId, event, item.ticketId),
    statement(ctx, `UPDATE ticket_schedules SET last_run_at = ?,
        next_run_at = CASE WHEN ? IS NULL THEN next_run_at ELSE ? END
      WHERE id = ? AND EXISTS (SELECT 1 FROM ticket_schedule_runs WHERE id = ? AND event_id = ?)`,
    now, item.expectedNext, item.next, item.scheduleId, item.runId, event),
  ];
}

const ticketTitleMax = 140;
const ticketDescriptionMax = 8000;

function recurringItem(row: ScheduleRow, occurrenceMs: number, extra: Partial<RunItem>): RunItem {
  const values = occurrenceValues(occurrenceMs);
  return {
    runId: crypto.randomUUID(), ticketId: crypto.randomUUID(), scheduleId: row.id, version: Number(row.version),
    occurrence: new Date(occurrenceMs).toISOString(), expectedNext: null, next: null, missed: 0, checkOpen: false,
    title: fillTemplate(row.title, values).slice(0, ticketTitleMax),
    description: (fillTemplate(row.description, values) || row.name).slice(0, ticketDescriptionMax),
    ...extra,
  };
}

interface RenewalRow {
  schedule_id: string; version: number; title: string; description: string; name: string; source: RenewalSource;
  source_id: string; due_on: string; target_name: string;
}

function renewalItem(row: RenewalRow): RunItem {
  const values = { name: row.target_name, date: row.due_on, month: occurrenceValues(Date.parse(row.due_on + 'T00:00:00+09:00')).month };
  const filled = fillTemplate(row.title, values);
  const title = row.title.includes('{name}') ? filled : `${filled}：${row.target_name}`;
  const notes = `対象：${sourceLabels[row.source]} ${row.target_name}\n期限：${row.due_on}`;
  const body = fillTemplate(row.description, values);
  return {
    runId: crypto.randomUUID(), ticketId: crypto.randomUUID(), scheduleId: row.schedule_id, version: Number(row.version),
    occurrence: `${row.source}:${row.source_id}:${row.due_on}`, expectedNext: null, next: null, missed: 0, checkOpen: false,
    title: title.slice(0, ticketTitleMax), description: (body ? `${body}\n\n${notes}` : notes).slice(0, ticketDescriptionMax),
  };
}

async function scanOptions(ctx: Context) {
  if (!(ctx.request.headers.get('content-type') ?? '').includes('application/json')) return { manual: true };
  const body = await jsonInput(ctx.request, ['automatic']);
  if (body.automatic !== undefined && typeof body.automatic !== 'boolean') invalid('自動実行の指定を確認してください。');
  return { manual: body.automatic !== true };
}

async function runResults(ctx: Context, event: string) {
  const found = await rows<{ schedule_id: string; occurrence: string; outcome: string; ticket_id: string | null; missed: number }>(
    statement(ctx, `SELECT schedule_id,occurrence,outcome,ticket_id,missed FROM ticket_schedule_runs WHERE event_id = ?
      ORDER BY ran_at,id`, event));
  return found.map((run) => ({ scheduleId: run.schedule_id, occurrence: run.occurrence, outcome: run.outcome, ticketId: run.ticket_id, missed: Number(run.missed) }));
}

/**
 * The periodic scan: due recurring occurrences and renewal targets in their
 * window, up to the scan limit. An empty automatic tick writes nothing.
 */
export async function scheduleScan(ctx: Context) {
  if (ctx.actor.role !== 'admin') forbidden();
  const { manual } = await scanOptions(ctx);
  const replay = await replayed(ctx, 'schedule.scan', []);
  if (replay) return json({ ...replay, runs: [] });
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const today = jstDate(nowMs);
  const [due, renewals] = await Promise.all([
    rows<ScheduleRow>(statement(ctx, `SELECT ${scheduleColumns} ${scheduleFrom(ctx)}
      WHERE s.active = 1 AND s.kind = 'recurring' AND s.next_run_at <= ? ORDER BY s.next_run_at, s.id LIMIT ?`,
    ctx.actor.id, nowIso, scanLimit)),
    rows<RenewalRow>(statement(ctx, `SELECT * FROM (
        SELECT s.id AS schedule_id,s.version,s.title,s.description,s.name,s.source,c.id AS source_id,
          c.expires_on AS due_on,a.name || '（' || c.name || '）' AS target_name
        FROM ticket_schedules s JOIN assets a ON a.group_id = s.group_id AND a.status != 'retired'
        JOIN asset_contracts c ON c.asset_id = a.id AND c.expires_on >= ?1
          AND c.expires_on <= date(?1, '+' || s.lead_days || ' days')
        WHERE s.active = 1 AND s.kind = 'renewal' AND s.source = 'asset_contract'
          AND NOT EXISTS (SELECT 1 FROM ticket_schedule_runs r WHERE r.schedule_id = s.id
            AND r.occurrence = 'asset_contract:' || c.id || ':' || c.expires_on)
        UNION ALL
        SELECT s.id,s.version,s.title,s.description,s.name,s.source,l.id,l.renews_on,l.name
        FROM ticket_schedules s JOIN saas_licenses l ON l.group_id = s.group_id AND l.active = 1
          AND l.renews_on >= ?1 AND l.renews_on <= date(?1, '+' || s.lead_days || ' days')
        WHERE s.active = 1 AND s.kind = 'renewal' AND s.source = 'saas_license'
          AND NOT EXISTS (SELECT 1 FROM ticket_schedule_runs r WHERE r.schedule_id = s.id
            AND r.occurrence = 'saas_license:' || l.id || ':' || l.renews_on)
      ) ORDER BY due_on, schedule_id, source_id LIMIT ?2`, today, scanLimit)),
  ]);
  const items: RunItem[] = [];
  for (const row of due) {
    const recurrence = rule(row);
    if (!recurrence || !row.next_run_at) continue;
    const found = dueOccurrence(recurrence, Date.parse(row.next_run_at), nowMs);
    if (!found) continue;
    items.push(recurringItem(row, found.occurrence, {
      expectedNext: row.next_run_at, next: found.next === null ? null : new Date(found.next).toISOString(),
      missed: found.missed, checkOpen: true,
    }));
  }
  for (const row of renewals) {
    if (items.length >= scanLimit) break;
    items.push(renewalItem(row));
  }
  if (!items.length && !manual) {
    return json({ operationId: null, targetId: 'schedules:scan', replay: false, evaluatedAt: nowIso, runs: [] });
  }
  let eventId = '';
  const result = await commit(ctx, {
    action: 'schedule.scan', target: 'schedules:scan', input: [],
    gate: `SELECT 1 FROM ${actorSource(ctx)} WHERE ${activeActor} AND u.role = 'admin'`,
    gateArgs: [ctx.actor.id],
    detail: "json_object('runs',json(?))",
    detailArgs: [JSON.stringify(items.map((item) => ({ schedule: item.scheduleId, occurrence: item.occurrence, missed: item.missed })))],
    write: (event, now) => {
      eventId = event;
      return items.flatMap((item) => runStatements(ctx, event, now, item));
    },
  });
  return json({ ...result, evaluatedAt: nowIso, runs: eventId ? await runResults(ctx, eventId) : [] });
}

/** Creates a recurring schedule's ticket now, outside its plan. */
export async function scheduleRunNow(ctx: Context, id: string) {
  requireStaff(ctx);
  const replay = await replayed(ctx, 'schedule.run', [id]);
  if (replay) return json(replay);
  const row = await scheduleRow(ctx, id);
  if (!row) return missing();
  if (!row.can_manage) return forbidden();
  if (row.kind !== 'recurring') invalid('契約の更新の定期起票は、今すぐ起票できません。');
  if (!row.active) throw new HttpError(409, 'SCHEDULE_INACTIVE', '無効な定期起票は起票できません。');
  let eventId = '';
  const item = recurringItem(row, Date.now(), {});
  const result = await commit(ctx, {
    action: 'schedule.run', target: id, input: [id],
    gate: `SELECT 1 FROM ticket_schedules s JOIN users u ON ${activeActor} WHERE s.id = ? AND ${staff} AND ${manage}`,
    gateArgs: [ctx.actor.id, id],
    detail: "json_object('occurrence','manual')",
    write: (event, now) => {
      eventId = event;
      return runStatements(ctx, event, now, { ...item, occurrence: `manual:${event}` });
    },
  });
  const runs = eventId ? await runResults(ctx, eventId) : [];
  if (!result.replay && runs[0]?.outcome && runs[0].outcome !== 'created') {
    return json({ ...result, run: runs[0] }, 200);
  }
  return json({ ...result, run: runs[0] ?? null }, result.replay ? 200 : 201);
}

export function scheduleRoute(ctx: Context, url: URL, path: string[]): Promise<Response> | undefined {
  const method = ctx.request.method;
  const [, id, action] = path;
  if (path.length === 1 && method === 'GET') return scheduleList(ctx, url);
  if (path.length === 1 && method === 'POST') return scheduleCreate(ctx);
  if (path.length === 2 && id === 'scan' && method === 'POST') return scheduleScan(ctx);
  if (path.length === 2 && method === 'GET') return scheduleRead(ctx, id);
  if (path.length === 2 && method === 'PATCH') return scheduleUpdate(ctx, id);
  if (path.length === 3 && action === 'run' && method === 'POST') return scheduleRunNow(ctx, id);
  return undefined;
}
