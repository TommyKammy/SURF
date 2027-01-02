// Absences and on-call rotations (SMB operations, item 8).
//
// An agent (or an administrator for them) registers an absence: a period and a
// stand-in. While it runs, notices for the agent's tickets also reach the
// stand-in (src/delivery.ts) and automatic assignment skips the agent
// (src/automation.ts). With "handover", the agent's open tickets move to the
// stand-in when the absence starts and the ones still with the stand-in come
// back when it ends or is cancelled. The periodic scan (POST /absences/scan,
// run by local/delivery-runner.mjs) does both; each move is written in the
// same batch as the operation record and keyed so that a ticket moves once.
//
// A group's on-call rotation names who takes unassigned tickets: notices for
// unassigned tickets go to the on-call person instead of the whole group, and
// automation rules can assign to them. Absent members are skipped.

import { ticketParticipant } from './company.js';
import { conflict, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import { activeActor, actorSource, commit, committed, replayed, rows, statement, type Context } from './store.js';

const DAY = 86_400_000;
const JST = 9 * 3_600_000;
/** Absences started or ended by one scan at most; the rest wait for the next tick. */
export const scanLimit = 20;
/** Tickets one absence moves at most. */
export const handoverLimit = 500;
const shiftCount = 6;

/** The current instant in SQL, in the same format as Date#toISOString. */
export const nowSql = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

/** SQL: the user (an SQL expression) has an active absence at `at` (an SQL expression without placeholders). */
export const absentAt = (user: string, at: string) => `EXISTS (SELECT 1 FROM agent_absences ab
  WHERE ab.user_id = ${user} AND ab.state = 'active' AND ab.starts_at <= ${at} AND ab.ends_at > ${at})`;

/** SQL: the stand-in of the user's absence at `at`, or NULL. */
export const standInAt = (user: string, at: string) => `(SELECT ab.stand_in_id FROM agent_absences ab
  WHERE ab.user_id = ${user} AND ab.state = 'active' AND ab.starts_at <= ${at} AND ab.ends_at > ${at}
  ORDER BY ab.starts_at DESC, ab.id LIMIT 1)`;

/**
 * SQL: the group's on-call person at `at`, or NULL when the group has no
 * active rotation or nobody in it can take the shift. The scheduled member is
 * member_ids[k mod n] for the k-th whole shift since starts_at; members who are
 * absent, inactive or no longer in the group are skipped in rotation order.
 * `group` may hold placeholders (it appears once); `at` must not.
 * Supply a trusted SQL condition on ou to limit the rotation for a notice.
 */
export const oncallAt = (group: string, at: string, eligible?: string) => `(SELECT j.value FROM oncall_rotations r
  JOIN support_groups og ON og.id = r.group_id AND og.active = 1
  JOIN json_each(r.member_ids) j
  JOIN users ou ON ou.id = j.value AND ou.active = 1 AND ou.role IN ('agent','admin')
  JOIN memberships om ON om.user_id = j.value AND om.group_id = r.group_id
  WHERE r.group_id = ${group} AND r.active = 1 AND r.starts_at <= ${at} ${eligible ? 'AND ('+eligible+') ' : ''}AND NOT ${absentAt('j.value', at)}
  ORDER BY ((j.key - (unixepoch(${at}) - unixepoch(r.starts_at)) / (r.shift_days * 86400))
    % json_array_length(r.member_ids) + json_array_length(r.member_ids)) % json_array_length(r.member_ids), j.key
  LIMIT 1)`;

/** SQL: the user (an SQL expression) is an active agent of the group (an SQL expression). */
const memberOf = (ctx: Context, user: string, group: string) => `EXISTS (SELECT 1 FROM memberships hm
  JOIN users hu ON hu.id = hm.user_id AND hu.active = 1 AND hu.role IN ('agent','admin')
  JOIN support_groups hg ON hg.id = hm.group_id AND hg.active = 1
  WHERE hm.user_id = ${user} AND hm.group_id = ${group} AND ${ticketParticipant(!!ctx.company,'hu.id')})`;

function requireStaff(ctx: Context) {
  if (ctx.actor.role !== 'agent' && ctx.actor.role !== 'admin') forbidden();
}

/** An ISO instant with a zone, or a form's `YYYY-MM-DDTHH:MM` read as JST. */
export function instant(value: unknown, label: string) {
  if (typeof value !== 'string') return invalid(`${label}を入力してください。`);
  const local = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value);
  const ms = local ? Date.parse(`${value}:00+09:00`)
    : /(?:[zZ]|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(ms) || (local && new Date(ms + JST).toISOString().slice(0, 16) !== value)) {
    return invalid(`${label}に有効な日時を入力してください。`);
  }
  return new Date(ms).toISOString();
}

// ---------------------------------------------------------------------------
// Absences: reads
// ---------------------------------------------------------------------------

interface AbsenceRow {
  id: string; user_id: string; user_name: string; stand_in_id: string; stand_in_name: string;
  starts_at: string; ends_at: string; reason: string; handover: number; state: string;
  handed_over_at: string | null; moved: number; returned_at: string | null; returned: number;
  created_by: string; created_by_name: string; version: number; created_at: string;
  cancelled_at: string | null; cancelled_by_name: string | null;
}

const absenceSelect = `SELECT a.id,a.user_id,au.name AS user_name,a.stand_in_id,si.name AS stand_in_name,
    a.starts_at,a.ends_at,a.reason,a.handover,a.state,a.handed_over_at,a.moved,a.returned_at,a.returned,
    a.created_by,cb.name AS created_by_name,a.version,a.created_at,a.cancelled_at,xb.name AS cancelled_by_name
  FROM agent_absences a JOIN users au ON au.id = a.user_id JOIN users si ON si.id = a.stand_in_id
  JOIN users cb ON cb.id = a.created_by LEFT JOIN users xb ON xb.id = a.cancelled_by`;

function absenceView(row: AbsenceRow, ctx: Context, now: string) {
  const status = row.state === 'cancelled' ? 'cancelled'
    : row.ends_at <= now ? 'ended' : row.starts_at <= now ? 'current' : 'scheduled';
  return {
    id: row.id, userId: row.user_id, userName: row.user_name, standInId: row.stand_in_id, standInName: row.stand_in_name,
    startsAt: row.starts_at, endsAt: row.ends_at, reason: row.reason, handover: Boolean(row.handover), status,
    handedOverAt: row.handed_over_at, moved: Number(row.moved), returnedAt: row.returned_at, returned: Number(row.returned),
    createdBy: row.created_by, createdByName: row.created_by_name, createdAt: row.created_at,
    cancelledAt: row.cancelled_at, cancelledByName: row.cancelled_by_name, version: Number(row.version),
    canCancel: row.state === 'active' && row.ends_at > now
      && (ctx.actor.role === 'admin' || ctx.actor.id === row.user_id || ctx.actor.id === row.created_by),
  };
}

async function staffOptions(ctx: Context) {
  return rows<{ id: string; name: string }>(statement(ctx, `SELECT id,name FROM users
    WHERE active = 1 AND role IN ('agent','admin') AND ${ticketParticipant(!!ctx.company,'users.id')} ORDER BY name,id`));
}

export async function absenceList(ctx: Context, url: URL) {
  requireStaff(ctx);
  const past = url.searchParams.get('view') === 'past';
  const now = new Date().toISOString();
  const [found, staff] = await Promise.all([
    rows<AbsenceRow>(past
      ? statement(ctx, `${absenceSelect} WHERE a.state = 'cancelled' OR a.ends_at <= ?
          ORDER BY a.ends_at DESC, a.id LIMIT 100`, now)
      : statement(ctx, `${absenceSelect} WHERE a.state = 'active' AND a.ends_at > ?
          ORDER BY a.starts_at, a.id LIMIT 200`, now)),
    staffOptions(ctx),
  ]);
  return json({
    absences: found.map((row) => absenceView(row, ctx, now)),
    staff,
    canRegisterOthers: ctx.actor.role === 'admin',
  });
}

export async function absenceRead(ctx: Context, id: string) {
  requireStaff(ctx);
  const now = new Date().toISOString();
  const [row, handovers, uncovered] = await Promise.all([
    statement(ctx, `${absenceSelect} WHERE a.id = ?`, id).first<AbsenceRow>(),
    rows<{ ticket_id: string; number: number; kind: string; title: string; status: string; assignee: string | null;
      moved_at: string; returned_at: string | null }>(statement(ctx, `SELECT h.ticket_id,t.number,t.kind,t.title,t.status,
        asg.name AS assignee,h.moved_at,h.returned_at
      FROM absence_handovers h JOIN tickets t ON t.id = h.ticket_id LEFT JOIN users asg ON asg.id = t.assignee_id
      WHERE h.absence_id = ? ORDER BY t.number LIMIT ${handoverLimit}`, id)),
    // Open tickets of the absent agent in groups the stand-in is not in: the
    // stand-in can neither open them nor take them over.
    statement(ctx, `SELECT count(*) AS n FROM agent_absences a JOIN tickets t ON t.assignee_id = a.user_id
      WHERE a.id = ? AND a.state = 'active' AND a.ends_at > ? AND t.status IN ('open','pending') AND t.merged_into_id IS NULL
        AND NOT ${memberOf(ctx,'a.stand_in_id', 't.group_id')}`, id, now).first<{ n: number }>(),
  ]);
  if (!row) return missing();
  return json({
    absence: absenceView(row, ctx, now),
    uncovered: Number(uncovered?.n ?? 0),
    tickets: handovers.map((item) => ({
      id: item.ticket_id, number: item.number, kind: item.kind, title: item.title, status: item.status,
      assignee: item.assignee, movedAt: item.moved_at, returnedAt: item.returned_at,
    })),
  });
}

// ---------------------------------------------------------------------------
// Absences: writes
// ---------------------------------------------------------------------------

/**
 * Moves the agent's open tickets to the stand-in, once, when the absence has
 * started and not ended. Only tickets whose group the stand-in belongs to move.
 */
function handoverStatements(ctx: Context, id: string, event: string, now: string) {
  return [
    statement(ctx, `INSERT OR IGNORE INTO absence_handovers (absence_id,ticket_id,moved_at,moved_event_id)
      SELECT a.id,t.id,?,? FROM agent_absences a JOIN tickets t ON t.assignee_id = a.user_id
      WHERE a.id = ? AND a.state = 'active' AND a.handover = 1 AND a.handed_over_at IS NULL
        AND a.starts_at <= ? AND a.ends_at > ?
        AND t.status IN ('open','pending') AND t.merged_into_id IS NULL
        AND ${memberOf(ctx,'a.stand_in_id', 't.group_id')} AND ${committed}
      ORDER BY t.id LIMIT ${handoverLimit}`, now, event, id, now, now, event),
    statement(ctx, `UPDATE tickets SET assignee_id = (SELECT stand_in_id FROM agent_absences WHERE id = ?),
        version = version + 1, updated_at = ?
      WHERE id IN (SELECT ticket_id FROM absence_handovers WHERE absence_id = ? AND moved_event_id = ?)`,
    id, now, id, event),
    statement(ctx, `UPDATE agent_absences SET handed_over_at = ?,
        moved = (SELECT count(*) FROM absence_handovers WHERE absence_id = ? AND moved_event_id = ?),
        version = version + 1, updated_at = ?
      WHERE id = ? AND state = 'active' AND handover = 1 AND handed_over_at IS NULL
        AND starts_at <= ? AND ends_at > ? AND ${committed}`, now, id, event, now, id, now, now, event),
  ];
}

/**
 * Returns the moved tickets that are still with the stand-in and open, once,
 * after the absence ended or was cancelled, when the agent is still in the
 * ticket's group. Tickets reassigned or resolved meanwhile stay where they are.
 */
function returnStatements(ctx: Context, id: string, event: string, now: string) {
  const due = `a.handed_over_at IS NOT NULL AND a.returned_at IS NULL AND (a.state = 'cancelled' OR a.ends_at <= ?)`;
  return [
    statement(ctx, `UPDATE absence_handovers SET returned_at = ?, returned_event_id = ?
      WHERE absence_id = ? AND returned_at IS NULL AND EXISTS (
        SELECT 1 FROM agent_absences a JOIN tickets t ON t.id = absence_handovers.ticket_id
        WHERE a.id = absence_handovers.absence_id AND ${due}
          AND t.assignee_id = a.stand_in_id AND t.status IN ('open','pending') AND t.merged_into_id IS NULL
          AND ${memberOf(ctx,'a.user_id', 't.group_id')})
        AND ${committed}`, now, event, id, now, event),
    statement(ctx, `UPDATE tickets SET assignee_id = (SELECT user_id FROM agent_absences WHERE id = ?),
        version = version + 1, updated_at = ?
      WHERE id IN (SELECT ticket_id FROM absence_handovers WHERE absence_id = ? AND returned_event_id = ?)`,
    id, now, id, event),
    statement(ctx, `UPDATE agent_absences AS a SET returned_at = ?,
        returned = (SELECT count(*) FROM absence_handovers WHERE absence_id = ? AND returned_event_id = ?),
        version = version + 1, updated_at = ?
      WHERE a.id = ? AND ${due} AND ${committed}`, now, id, event, now, id, now, event),
  ];
}

const staffUser = (alias: string) => `${alias}.active = 1 AND ${alias}.role IN ('agent','admin')`;

export async function absenceCreate(ctx: Context) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, ['userId', 'standInId', 'startsAt', 'endsAt', 'reason', 'handover']);
  const userId = body.userId === undefined || body.userId === null || body.userId === ''
    ? ctx.actor.id : field(body.userId, '不在の担当者', 80);
  const standInId = field(body.standInId, '代理担当', 80);
  const startsAt = instant(body.startsAt, '開始日時');
  const endsAt = instant(body.endsAt, '終了日時');
  const reason = body.reason === undefined || body.reason === null ? '' : field(body.reason, '理由', 200, 0);
  if (body.handover !== undefined && typeof body.handover !== 'boolean') invalid('チケットの振り替えの指定を確認してください。');
  const handover = body.handover === true;
  if (startsAt >= endsAt) invalid('終了日時は開始日時より後にしてください。');
  if (Date.parse(endsAt) - Date.parse(startsAt) > 366 * DAY) invalid('不在の期間は366日以内にしてください。');
  const input = [userId, standInId, startsAt, endsAt, reason, handover];
  const replay = await replayed(ctx, 'absence.create', input);
  if (replay) return json(replay);
  const now = new Date().toISOString();
  if (endsAt <= now) invalid('終了日時は現在より後にしてください。');
  if (userId !== ctx.actor.id && ctx.actor.role !== 'admin') forbidden();
  if (userId === standInId) throw new HttpError(409, 'STAND_IN_INVALID', '本人を代理担当にはできません。');
  const [people, overlaps] = await Promise.all([
    rows<{ id: string; active: number; role: string }>(statement(ctx,
      'SELECT id,active,role FROM users WHERE id IN (?,?)', userId, standInId)),
    rows<{ user_id: string; stand_in_id: string; user_name: string }>(statement(ctx, `SELECT x.user_id,x.stand_in_id,u.name AS user_name
      FROM agent_absences x JOIN users u ON u.id = x.user_id
      WHERE x.state = 'active' AND x.starts_at < ? AND x.ends_at > ?
        AND (x.user_id IN (?,?) OR x.stand_in_id = ?)`, endsAt, startsAt, userId, standInId, userId)),
  ]);
  const isStaff = (id: string) => !ctx.company?.approvers.includes(id) && people.some((person) => person.id === id && Number(person.active) === 1
    && (person.role === 'agent' || person.role === 'admin'));
  if (!isStaff(userId)) throw new HttpError(409, 'ABSENCE_INVALID', '不在を登録できるのは有効な担当者だけです。');
  if (!isStaff(standInId)) throw new HttpError(409, 'STAND_IN_INVALID', '代理担当は有効な担当者を指定してください。');
  if (overlaps.some((row) => row.user_id === userId)) {
    throw new HttpError(409, 'ABSENCE_OVERLAP', '同じ期間にすでに不在が登録されています。');
  }
  if (overlaps.some((row) => row.user_id === standInId)) {
    throw new HttpError(409, 'STAND_IN_ABSENT', '代理担当がこの期間に不在です。');
  }
  const covering = overlaps.find((row) => row.stand_in_id === userId);
  if (covering) {
    throw new HttpError(409, 'COVERING_ABSENCE', `この期間は ${covering.user_name} さんの代理担当です。`);
  }
  const id = crypto.randomUUID();
  const result = await commit(ctx, {
    action: 'absence.create', target: id, input,
    gate: `SELECT 1 FROM users u JOIN users p ON p.id = ? AND ${staffUser('p')} JOIN users s ON s.id = ? AND ${staffUser('s')}
      WHERE ${activeActor} AND ${staffUser('u')} AND (u.role = 'admin' OR u.id = p.id) AND p.id != s.id
        AND ${ticketParticipant(!!ctx.company,'p.id')} AND ${ticketParticipant(!!ctx.company,'s.id')}
        AND NOT EXISTS (SELECT 1 FROM agent_absences x WHERE x.state = 'active' AND x.starts_at < ? AND x.ends_at > ?
          AND (x.user_id IN (p.id, s.id) OR x.stand_in_id = p.id))`,
    gateArgs: [userId, standInId, ctx.actor.id, endsAt, startsAt],
    detail: `json_object('userId',?,'standInId',?,'startsAt',?,'endsAt',?,'handover',json(?))`,
    detailArgs: [userId, standInId, startsAt, endsAt, handover ? 'true' : 'false'],
    write: (event, at) => [
      statement(ctx, `INSERT INTO agent_absences (id,user_id,stand_in_id,starts_at,ends_at,reason,handover,
          created_by,created_at,updated_at,event_id)
        SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
      id, userId, standInId, startsAt, endsAt, reason, handover ? 1 : 0, ctx.actor.id, at, at, event, event),
      ...(handover ? handoverStatements(ctx, id, event, at) : []),
    ],
  });
  const row = await statement(ctx, `${absenceSelect} WHERE a.id = ?`, id).first<AbsenceRow>();
  return json({ ...result, absence: row ? absenceView(row, ctx, new Date().toISOString()) : null }, 201);
}

/** Ends a running absence now, or withdraws one that has not started. */
export async function absenceCancel(ctx: Context, id: string) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, ['version']);
  const version = body.version === undefined || body.version === null ? null : integer(body.version, 1, 2_147_483_647);
  const input = [id, version];
  const replay = await replayed(ctx, 'absence.cancel', input);
  if (replay) return json(replay);
  const now = new Date().toISOString();
  const row = await statement(ctx, `${absenceSelect} WHERE a.id = ?`, id).first<AbsenceRow>();
  if (!row) return missing();
  if (ctx.actor.role !== 'admin' && ctx.actor.id !== row.user_id && ctx.actor.id !== row.created_by) forbidden();
  if (row.state !== 'active' || row.ends_at <= now) {
    throw new HttpError(409, 'ABSENCE_ENDED', 'この不在はすでに終わっています。');
  }
  if (version !== null && Number(row.version) !== version) conflict();
  const result = await commit(ctx, {
    action: 'absence.cancel', target: id, input,
    gate: `SELECT 1 FROM users u JOIN agent_absences a ON a.id = ?
      WHERE ${activeActor} AND ${staffUser('u')} AND a.state = 'active' AND a.ends_at > ?
        AND (u.role = 'admin' OR u.id IN (a.user_id, a.created_by)) AND (? IS NULL OR a.version = ?)`,
    gateArgs: [id, ctx.actor.id, now, version, version],
    detail: `json_object('userId',?,'standInId',?,'started',json(?))`,
    detailArgs: [row.user_id, row.stand_in_id, row.starts_at <= now ? 'true' : 'false'],
    write: (event, at) => [
      statement(ctx, `UPDATE agent_absences SET state = 'cancelled', cancelled_at = ?, cancelled_by = ?,
          cancel_event_id = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND state = 'active' AND ${committed}`, at, ctx.actor.id, event, at, id, event),
      ...returnStatements(ctx, id, event, at),
    ],
  });
  const updated = await statement(ctx, `${absenceSelect} WHERE a.id = ?`, id).first<AbsenceRow>();
  return json({ ...result, absence: updated ? absenceView(updated, ctx, new Date().toISOString()) : null });
}

async function scanOptions(ctx: Context) {
  if (!(ctx.request.headers.get('content-type') ?? '').includes('application/json')) return { manual: true };
  const body = await jsonInput(ctx.request, ['automatic']);
  if (body.automatic !== undefined && typeof body.automatic !== 'boolean') invalid('自動実行の指定を確認してください。');
  return { manual: body.automatic !== true };
}

/** Starts the handover of absences that began and returns the tickets of absences that ended. */
export async function absenceScan(ctx: Context) {
  if (ctx.actor.role !== 'admin') forbidden();
  const { manual } = await scanOptions(ctx);
  const replay = await replayed(ctx, 'absence.scan', []);
  if (replay) return json({ ...replay, absences: [] });
  const now = new Date().toISOString();
  const [starting, ending] = await ctx.db.batch<{ id: string }>([
    statement(ctx, `SELECT id FROM agent_absences
      WHERE handover = 1 AND state = 'active' AND handed_over_at IS NULL AND starts_at <= ? AND ends_at > ?
      ORDER BY starts_at, id LIMIT ${scanLimit}`, now, now),
    statement(ctx, `SELECT id FROM agent_absences
      WHERE handed_over_at IS NOT NULL AND returned_at IS NULL AND (state = 'cancelled' OR ends_at <= ?)
      ORDER BY ends_at, id LIMIT ${scanLimit}`, now),
  ]);
  const starts = starting.results.map((row) => row.id);
  const ends = ending.results.map((row) => row.id);
  if (!starts.length && !ends.length && !manual) {
    return json({ operationId: null, targetId: 'absences:scan', replay: false, evaluatedAt: now, absences: [] });
  }
  const result = await commit(ctx, {
    action: 'absence.scan', target: 'absences:scan', input: [],
    gate: `SELECT 1 FROM ${actorSource(ctx)} WHERE ${activeActor} AND u.role = 'admin'`,
    gateArgs: [ctx.actor.id],
    detail: `json_object('handover',json(?),'return',json(?))`,
    detailArgs: [JSON.stringify(starts), JSON.stringify(ends)],
    write: (event, at) => [
      ...starts.flatMap((id) => handoverStatements(ctx, id, event, at)),
      ...ends.flatMap((id) => returnStatements(ctx, id, event, at)),
    ],
  });
  const touched = [...starts, ...ends];
  const after = touched.length ? await rows<{ id: string; user_id: string; moved: number; returned: number;
    handed_over_at: string | null; returned_at: string | null }>(statement(ctx, `SELECT id,user_id,moved,returned,
      handed_over_at,returned_at FROM agent_absences WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(touched))) : [];
  return json({
    ...result, evaluatedAt: now,
    absences: after.map((row) => ({
      id: row.id, userId: row.user_id,
      started: starts.includes(row.id), ended: ends.includes(row.id),
      moved: Number(row.moved), returned: Number(row.returned),
      handedOverAt: row.handed_over_at, returnedAt: row.returned_at,
    })),
  });
}

// ---------------------------------------------------------------------------
// On-call rotations
// ---------------------------------------------------------------------------

interface RotationRow {
  id: string; name: string; member_ids: string | null; shift_days: number | null; starts_at: string | null;
  active: number | null; version: number | null; updated_at: string | null; updated_by_name: string | null;
  current_id: string | null; can_manage: number;
}

const manageGroup = (group: string) => `(u.role = 'admin' OR (u.role = 'agent' AND EXISTS (
  SELECT 1 FROM memberships mm WHERE mm.user_id = u.id AND mm.group_id = ${group})))`;

/** The scheduled shifts from the current one (or the first, before the rotation starts). */
export function shifts(rotation: { memberIds: string[]; shiftDays: number; startsAt: string }, nowMs: number, count = shiftCount) {
  const length = rotation.shiftDays * DAY;
  const start = Date.parse(rotation.startsAt);
  const first = nowMs < start ? 0 : Math.floor((nowMs - start) / length);
  return Array.from({ length: count }, (_, index) => {
    const k = first + index;
    return {
      startsAt: new Date(start + k * length).toISOString(),
      endsAt: new Date(start + (k + 1) * length).toISOString(),
      userId: rotation.memberIds[k % rotation.memberIds.length],
    };
  });
}

export async function oncallList(ctx: Context) {
  requireStaff(ctx);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const horizon = new Date(nowMs + (shiftCount + 1) * 28 * DAY).toISOString();
  const [groups, members, absences] = await ctx.db.batch([
    statement(ctx, `SELECT g.id,g.name,r.member_ids,r.shift_days,r.starts_at,r.active,r.version,r.updated_at,
        ub.name AS updated_by_name,${oncallAt('g.id', nowSql,ticketParticipant(!!ctx.company,'ou.id'))} AS current_id,${manageGroup('g.id')} AS can_manage
      FROM support_groups g JOIN users u ON ${activeActor}
      LEFT JOIN oncall_rotations r ON r.group_id = g.id LEFT JOIN users ub ON ub.id = r.updated_by
      WHERE g.active = 1 ORDER BY g.name, g.id`, ctx.actor.id),
    statement(ctx, `SELECT m.group_id,a.id,a.name FROM memberships m
      JOIN users a ON a.id = m.user_id AND a.active = 1 AND a.role IN ('agent','admin')
      WHERE ${ticketParticipant(!!ctx.company,'a.id')} ORDER BY a.name, a.id`),
    statement(ctx, `SELECT user_id,stand_in_id,starts_at,ends_at FROM agent_absences
      WHERE state = 'active' AND ends_at > ? AND starts_at < ?`, now, horizon),
  ]);
  const people = new Map<string, string>();
  const byGroup = new Map<string, { id: string; name: string }[]>();
  for (const row of members.results as { group_id: string; id: string; name: string }[]) {
    people.set(row.id, row.name);
    const list = byGroup.get(row.group_id) ?? [];
    list.push({ id: row.id, name: row.name });
    byGroup.set(row.group_id, list);
  }
  const away = absences.results as { user_id: string; starts_at: string; ends_at: string }[];
  const absentDuring = (userId: string, from: string, to: string) =>
    away.some((row) => row.user_id === userId && row.starts_at < to && row.ends_at > from);
  return json({
    groups: (groups.results as unknown as RotationRow[]).map((row) => {
      const rotation = row.member_ids === null ? null : {
        memberIds: JSON.parse(row.member_ids) as string[], shiftDays: Number(row.shift_days),
        startsAt: String(row.starts_at), active: Boolean(row.active), version: Number(row.version),
        updatedAt: row.updated_at, updatedByName: row.updated_by_name,
      };
      return {
        id: row.id, name: row.name, canManage: Boolean(row.can_manage),
        members: byGroup.get(row.id) ?? [],
        rotation,
        current: row.current_id ? { id: row.current_id, name: people.get(row.current_id) ?? row.current_id } : null,
        shifts: rotation?.active ? shifts(rotation, nowMs).map((shift) => ({
          ...shift, name: people.get(shift.userId) ?? null,
          absent: absentDuring(shift.userId, shift.startsAt, shift.endsAt),
        })) : [],
      };
    }),
  });
}

export async function oncallSave(ctx: Context, groupId: string) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, ['memberIds', 'shiftDays', 'startsAt', 'active', 'version']);
  if (!Array.isArray(body.memberIds) || body.memberIds.length < 1 || body.memberIds.length > 20) {
    invalid('当番の担当者を1〜20人選んでください。');
  }
  const memberIds = (body.memberIds as unknown[]).map((value) => field(value, '当番の担当者', 80));
  if (new Set(memberIds).size !== memberIds.length) invalid('同じ担当者を2回選ばないでください。');
  const shiftDays = integer(body.shiftDays, 1, 28);
  const startsAt = instant(body.startsAt, '開始日時');
  if (body.active !== undefined && typeof body.active !== 'boolean') invalid('有効・無効の指定を確認してください。');
  const active = body.active !== false;
  const version = body.version === undefined || body.version === null ? null : integer(body.version, 1, 2_147_483_647);
  const members = JSON.stringify(memberIds);
  const input = [groupId, memberIds, shiftDays, startsAt, active, version];
  const replay = await replayed(ctx, 'oncall.save', input);
  if (replay) return json(replay);
  const [group, valid, current] = await Promise.all([
    statement(ctx, `SELECT g.id,${manageGroup('g.id')} AS can_manage FROM support_groups g JOIN users u ON ${activeActor}
      WHERE g.id = ? AND g.active = 1`, ctx.actor.id, groupId).first<{ id: string; can_manage: number }>(),
    rows<{ value: string }>(statement(ctx, `SELECT j.value FROM json_each(?) j WHERE ${memberOf(ctx,'j.value', '?')}`, members, groupId)),
    statement(ctx, 'SELECT version FROM oncall_rotations WHERE group_id = ?', groupId).first<{ version: number }>(),
  ]);
  if (!group) return missing();
  if (!group.can_manage) forbidden();
  if (valid.length !== memberIds.length) {
    throw new HttpError(409, 'MEMBER_NOT_IN_GROUP', '当番にはグループに所属する有効な担当者だけを選んでください。');
  }
  if ((current ? Number(current.version) : null) !== version) conflict();
  const result = await commit(ctx, {
    action: 'oncall.save', target: groupId, input,
    gate: `SELECT 1 FROM users u JOIN support_groups g ON g.id = ? AND g.active = 1
      WHERE ${activeActor} AND ${staffUser('u')} AND ${manageGroup('g.id')}
        AND NOT EXISTS (SELECT 1 FROM json_each(?) j WHERE NOT ${memberOf(ctx,'j.value', 'g.id')})
        AND (CASE WHEN ? IS NULL THEN NOT EXISTS (SELECT 1 FROM oncall_rotations r WHERE r.group_id = g.id)
          ELSE EXISTS (SELECT 1 FROM oncall_rotations r WHERE r.group_id = g.id AND r.version = ?) END)`,
    gateArgs: [groupId, ctx.actor.id, members, version, version],
    detail: `json_object('groupId',?,'memberIds',json(?),'shiftDays',?,'startsAt',?,'active',json(?))`,
    detailArgs: [groupId, members, shiftDays, startsAt, active ? 'true' : 'false'],
    write: (event, at) => [statement(ctx, `INSERT INTO oncall_rotations
        (group_id,member_ids,shift_days,starts_at,active,version,updated_by,created_at,updated_at)
      SELECT ?,?,?,?,?,1,?,?,? WHERE ${committed}
      ON CONFLICT(group_id) DO UPDATE SET member_ids = excluded.member_ids, shift_days = excluded.shift_days,
        starts_at = excluded.starts_at, active = excluded.active, version = oncall_rotations.version + 1,
        updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    groupId, members, shiftDays, startsAt, active ? 1 : 0, ctx.actor.id, at, at, event)],
  });
  return json(result, version === null ? 201 : 200);
}

// ---------------------------------------------------------------------------
// Ticket detail and assignment options
// ---------------------------------------------------------------------------

/** Ticket detail column: the assignee's running absence (until, stand-in), for staff. */
export const ticketAbsenceColumn = (staffTicket: string) => `
  (SELECT json_object('until', ab.ends_at, 'standIn', si.name) FROM agent_absences ab JOIN users si ON si.id = ab.stand_in_id
    WHERE ab.user_id = t.assignee_id AND ab.state = 'active' AND ab.starts_at <= ${nowSql} AND ab.ends_at > ${nowSql}
      AND ${staffTicket} ORDER BY ab.starts_at DESC LIMIT 1) AS assignee_absence,`;

/** Assignment-options column: when the agent (a) is absent now, the end of that absence. */
export const absentUntilColumn = `(SELECT max(ab.ends_at) FROM agent_absences ab
  WHERE ab.user_id = a.id AND ab.state = 'active' AND ab.starts_at <= ${nowSql} AND ab.ends_at > ${nowSql}) AS absent_until`;

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export function absenceRoute(ctx: Context, url: URL, path: string[]): Promise<Response> | undefined {
  const method = ctx.request.method;
  const [, id, action] = path;
  if (path.length === 1 && method === 'GET') return absenceList(ctx, url);
  if (path.length === 1 && method === 'POST') return absenceCreate(ctx);
  if (path.length === 2 && id === 'scan' && method === 'POST') return absenceScan(ctx);
  if (path.length === 2 && method === 'GET') return absenceRead(ctx, id);
  if (path.length === 3 && action === 'cancel' && method === 'POST') return absenceCancel(ctx, id);
  return undefined;
}

export function oncallRoute(ctx: Context, path: string[]): Promise<Response> | undefined {
  const method = ctx.request.method;
  const [, groupId] = path;
  if (path.length === 1 && method === 'GET') return oncallList(ctx);
  if (path.length === 2 && method === 'PUT') return oncallSave(ctx, groupId);
  return undefined;
}
