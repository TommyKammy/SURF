// SaaS license ledger (SMB operations automation, item 5).
//
// Licenses are seat-based subscriptions kept by a support group. Agents and
// administrators read the ledger; administrators and members of a license's
// group change it. A seat is assigned to a user and later released; the seat
// limit, the one-seat-per-user rule and "no fewer seats than in use" are all
// conditions of the same batch as the write, so concurrent requests cannot
// exceed them. Seats held by inactive users are listed for reclaim and never
// released automatically.

import { conflict, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import { activeActor, commit, committed, replayed, rows, statement, type Context, type Value } from './store.js';

const billings = ['monthly', 'annual'] as const;
type Billing = typeof billings[number];
export const releaseReasons = ['returned', 'offboarding', 'reassigned', 'other'] as const;
const views = ['all', 'renewal', 'reclaim'] as const;
const listLimit = 300;
const renewalDays = 60;

const staff = `u.role IN ('agent','admin')`;
const manageLicenseAs = (alias: string) => `(u.role = 'admin' OR (u.role = 'agent' AND EXISTS (
  SELECT 1 FROM memberships m JOIN support_groups mg ON mg.id = m.group_id AND mg.active = 1
  WHERE m.user_id = u.id AND m.group_id = ${alias}.group_id)))`;
const manageLicense = manageLicenseAs('l');
const usedSeats = (alias: string) => `(SELECT count(*) FROM saas_license_assignments s
  WHERE s.license_id = ${alias}.id AND s.released_at IS NULL)`;
const reclaimSeats = (alias: string) => `(SELECT count(*) FROM saas_license_assignments s
  JOIN users holder ON holder.id = s.user_id
  WHERE s.license_id = ${alias}.id AND s.released_at IS NULL AND holder.active = 0)`;
/** Monthly yen equivalent of one license's seats (annual prices over 12 months). */
const monthlyCost = (alias: string, seats: string) =>
  `(CASE ${alias}.billing WHEN 'annual' THEN ${alias}.cost_per_seat * ${seats} / 12.0 ELSE ${alias}.cost_per_seat * ${seats} END)`;

interface LicenseRow {
  id: string;
  name: string;
  vendor: string;
  group_id: string;
  group_name: string;
  seats: number;
  cost_per_seat: number;
  billing: Billing;
  renews_on: string | null;
  notes: string;
  active: number;
  version: number;
  updated_at: string;
  used: number;
  reclaim: number;
  can_manage: number;
}

const licenseColumns = `l.id,l.name,l.vendor,l.group_id,g.name AS group_name,l.seats,l.cost_per_seat,l.billing,
  l.renews_on,l.notes,l.active,l.version,l.updated_at,${usedSeats('l')} AS used,${reclaimSeats('l')} AS reclaim,
  ${manageLicense} AS can_manage`;
const licenseFrom = `FROM saas_licenses l JOIN support_groups g ON g.id = l.group_id JOIN users u ON ${activeActor}`;

function monthly(row: Pick<LicenseRow, 'billing' | 'cost_per_seat'>, seats: number) {
  return Math.round(row.billing === 'annual' ? row.cost_per_seat * seats / 12 : row.cost_per_seat * seats);
}

function jstToday() {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

function addDays(date: string, days: number) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
}

function licenseView(row: LicenseRow) {
  const used = Number(row.used);
  const seats = Number(row.seats);
  const today = jstToday();
  return {
    id: row.id,
    name: row.name,
    vendor: row.vendor,
    groupId: row.group_id,
    groupName: row.group_name,
    seats,
    used,
    free: Math.max(seats - used, 0),
    reclaim: Number(row.reclaim),
    costPerSeat: Number(row.cost_per_seat),
    billing: row.billing,
    monthlyCost: monthly(row, seats),
    unusedMonthlyCost: monthly(row, Math.max(seats - used, 0)),
    renewsOn: row.renews_on,
    renewalSoon: Boolean(row.active && row.renews_on && row.renews_on <= addDays(today, renewalDays)),
    renewalPast: Boolean(row.active && row.renews_on && row.renews_on < today),
    notes: row.notes,
    active: Boolean(row.active),
    version: Number(row.version),
    updatedAt: row.updated_at,
    canManage: Boolean(row.can_manage),
  };
}

function requireStaff(ctx: Context) {
  if (ctx.actor.role !== 'agent' && ctx.actor.role !== 'admin') forbidden();
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function licenseList(ctx: Context, url: URL) {
  requireStaff(ctx);
  const view = (url.searchParams.get('view') ?? 'all') as typeof views[number];
  if (!views.includes(view)) return invalid('表示の種類を確認してください。');
  const horizon = addDays(jstToday(), renewalDays);
  const where = [staff];
  const args: Value[] = [ctx.actor.id];
  let order = 'l.active DESC, lower(l.name), l.id';
  if (view === 'renewal') {
    where.push('l.active = 1 AND l.renews_on IS NOT NULL AND l.renews_on <= ?');
    args.push(horizon);
    order = 'l.renews_on, l.id';
  } else if (view === 'reclaim') {
    where.push(`EXISTS (SELECT 1 FROM saas_license_assignments s JOIN users holder ON holder.id = s.user_id
      WHERE s.license_id = l.id AND s.released_at IS NULL AND holder.active = 0)`);
  }
  const [found, totals, reclaims] = await ctx.db.batch<Record<string, unknown>>([
    statement(ctx, `SELECT ${licenseColumns} ${licenseFrom} WHERE ${where.join(' AND ')}
      ORDER BY ${order} LIMIT ${listLimit + 1}`, ...args),
    statement(ctx, `SELECT count(*) AS licenses, coalesce(sum(l.seats),0) AS seats,
        coalesce(sum(${usedSeats('l')}),0) AS used,
        coalesce(sum(${monthlyCost('l', 'l.seats')}),0) AS monthly_cost,
        coalesce(sum(${monthlyCost('l', `max(l.seats - ${usedSeats('l')}, 0)`)}),0) AS unused_monthly_cost,
        coalesce(sum(CASE WHEN l.renews_on IS NOT NULL AND l.renews_on <= ? THEN 1 ELSE 0 END),0) AS renewals
      FROM saas_licenses l JOIN users u ON ${activeActor} WHERE l.active = 1 AND ${staff}`, horizon, ctx.actor.id),
    statement(ctx, `SELECT s.id,s.license_id,l.name AS license_name,holder.id AS user_id,holder.name AS user_name,
        holder.email,s.assigned_at,${manageLicense} AS can_manage
      FROM saas_license_assignments s JOIN saas_licenses l ON l.id = s.license_id
      JOIN users holder ON holder.id = s.user_id JOIN users u ON ${activeActor}
      WHERE s.released_at IS NULL AND holder.active = 0 AND ${staff}
      ORDER BY holder.name, lower(l.name), s.id LIMIT 201`, ctx.actor.id),
  ]);
  const licenses = (found.results as unknown as LicenseRow[]);
  const total = totals.results[0] ?? {};
  const pending = reclaims.results;
  const groups = await groupsFor(ctx);
  return json({
    view,
    renewalDays,
    licenses: licenses.slice(0, listLimit).map(licenseView),
    truncated: licenses.length > listLimit,
    totals: {
      licenses: Number(total.licenses ?? 0),
      seats: Number(total.seats ?? 0),
      used: Number(total.used ?? 0),
      monthlyCost: Math.round(Number(total.monthly_cost ?? 0)),
      unusedMonthlyCost: Math.round(Number(total.unused_monthly_cost ?? 0)),
      renewals: Number(total.renewals ?? 0),
      reclaim: pending.length > 200 ? 200 : pending.length,
    },
    reclaims: pending.slice(0, 200).map((row) => ({
      id: row.id, licenseId: row.license_id, licenseName: row.license_name, userId: row.user_id,
      userName: row.user_name, email: row.email, assignedAt: row.assigned_at, canManage: Boolean(row.can_manage),
    })),
    reclaimTruncated: pending.length > 200,
    groups,
    canCreate: groups.length > 0,
  });
}

async function groupsFor(ctx: Context) {
  return rows<{ id: string; name: string }>(statement(ctx, `SELECT g.id,g.name FROM support_groups g
    JOIN users u ON ${activeActor}
    WHERE g.active = 1 AND (u.role = 'admin' OR (u.role = 'agent' AND EXISTS (
      SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = g.id)))
    ORDER BY g.name`, ctx.actor.id));
}

async function licenseRow(ctx: Context, id: string) {
  return statement(ctx, `SELECT ${licenseColumns} ${licenseFrom} WHERE l.id = ? AND ${staff}`, ctx.actor.id, id)
    .first<LicenseRow>();
}

export async function licenseRead(ctx: Context, id: string, url: URL) {
  requireStaff(ctx);
  const cursor = url.searchParams.get('cursor');
  if (cursor !== null && !uuidPart.test(cursor)) return invalid('割り当ての続き位置を確認してください。');
  const limit = integer(Number(url.searchParams.get('limit') ?? 1000), 1, 1000);
  const term = field(url.searchParams.get('q') ?? '', '利用者の検索語', 254, 0);
  const holders = `FROM saas_license_assignments s JOIN users holder ON holder.id = s.user_id`;
  const filter = `s.released_at IS NULL` + (term
    ? ` AND (instr(lower(holder.name),lower(?)) > 0 OR instr(lower(holder.email),lower(?)) > 0)` : '');
  const terms = term ? [term, term] : [];
  // Within each activity group use the immutable assignment ID. Renaming
  // the anchor or any other holder must not move a seat across a page.
  // Released assignments remain valid anchors for existing API clients.
  const after = cursor ? `AND (holder.active,s.id) > (
      SELECT h.active,a.id FROM saas_license_assignments a JOIN users h ON h.id = a.user_id
      WHERE a.license_id = ? AND a.id = ?)` : '';
  const [licenses, page, history] = await ctx.db.batch<Record<string, unknown>>([
    statement(ctx, `SELECT ${licenseColumns},
        ${term ? 'l.seat_revision + l.search_revision' : 'l.seat_revision'} AS page_revision,
        ${term ? `(SELECT count(*) ${holders} WHERE s.license_id = l.id AND ${filter})` : 'NULL'} AS matched,
        ${cursor ? 'EXISTS (SELECT 1 FROM saas_license_assignments a WHERE a.license_id = l.id AND a.id = ?)' : '1'} AS valid_cursor
      ${licenseFrom} WHERE l.id = ? AND ${staff}`, ...terms, ...(cursor ? [cursor] : []), ctx.actor.id, id),
    statement(ctx, `SELECT s.id,holder.id AS user_id,holder.name AS user_name,
        holder.email,holder.department,holder.active AS user_active,s.assigned_at,assigner.name AS assigned_by
      ${holders} LEFT JOIN users assigner ON assigner.id = s.assigned_by
      JOIN users u ON ${activeActor}
      WHERE ${staff} AND s.license_id = ? AND ${filter} ${after}
      ORDER BY holder.active,s.id LIMIT ?`, ctx.actor.id, id, ...terms, ...(cursor ? [id, cursor] : []), limit + 1),
    statement(ctx, `SELECT s.id,holder.name AS user_name,s.assigned_at,s.released_at,
        releaser.name AS released_by,s.release_reason,s.release_note
      ${holders} LEFT JOIN users releaser ON releaser.id = s.released_by
      JOIN users u ON ${activeActor}
      WHERE ${staff} AND s.license_id = ? AND s.released_at IS NOT NULL
      ORDER BY s.released_at DESC,s.id LIMIT 50`, ctx.actor.id, id),
  ]);
  const row = licenses.results[0];
  if (!row) return missing();
  if (!row.valid_cursor) return invalid('割り当ての続き位置を確認してください。');
  const groups = row.can_manage ? await groupsFor(ctx) : [];
  const seats = page.results.slice(0, limit);
  return json({
    license: licenseView(row as unknown as LicenseRow),
    pageRevision: row.page_revision,
    matched: row.matched ?? row.used,
    nextCursor: page.results.length > limit ? seats[limit - 1].id : null,
    seats: seats.map((seat) => ({
      id: seat.id, userId: seat.user_id, userName: seat.user_name, email: seat.email, department: seat.department,
      userActive: Number(seat.user_active) === 1, assignedAt: seat.assigned_at, assignedBy: seat.assigned_by,
    })),
    history: history.results.map((entry) => ({
      id: entry.id, userName: entry.user_name, assignedAt: entry.assigned_at, releasedAt: entry.released_at,
      releasedBy: entry.released_by, reason: entry.release_reason, note: entry.release_note,
    })),
    groups,
  });
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

interface LicenseInput {
  name: string;
  vendor: string;
  groupId: string;
  seats: number;
  costPerSeat: number;
  billing: Billing;
  renewsOn: string | null;
  notes: string;
}

function dateInput(value: unknown) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return invalid('更新日は YYYY-MM-DD で入力してください。');
  const parsed = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return invalid('更新日に実在する日付を入力してください。');
  }
  return value;
}

function licenseInput(body: Record<string, unknown>): LicenseInput {
  const billing = body.billing;
  if (!billings.includes(billing as Billing)) invalid('支払いは月額か年額を選んでください。');
  return {
    name: field(body.name, '製品名', 80).trim(),
    vendor: body.vendor === undefined || body.vendor === null ? '' : field(body.vendor, 'ベンダー', 80, 0).trim(),
    groupId: field(body.groupId, '担当グループ', 80),
    seats: integer(body.seats, 0, 100_000),
    costPerSeat: integer(body.costPerSeat, 0, 10_000_000),
    billing: billing as Billing,
    renewsOn: dateInput(body.renewsOn),
    notes: body.notes === undefined || body.notes === null ? '' : field(body.notes, 'メモ', 600, 0),
  };
}

const groupManageable = `EXISTS (SELECT 1 FROM support_groups target WHERE target.id = ? AND target.active = 1 AND (
  u.role = 'admin' OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = target.id)))`;

/** The license's group must be active and, for an agent, one of their own. */
async function requireGroup(ctx: Context, groupId: string) {
  if (!(await groupsFor(ctx)).some((group) => group.id === groupId)) {
    return invalid('担当グループは、有効で自分が所属するグループから選んでください。');
  }
}

async function nameTaken(ctx: Context, name: string, except: string | null) {
  return Boolean(await statement(ctx, `SELECT 1 FROM saas_licenses WHERE lower(name) = lower(?) AND id IS NOT ?`,
    name, except).first());
}

const fields = ['name', 'vendor', 'groupId', 'seats', 'costPerSeat', 'billing', 'renewsOn', 'notes'];

export async function licenseCreate(ctx: Context) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, fields);
  const input = licenseInput(body);
  const replay = await replayed(ctx, 'license.create', [input]);
  if (replay) return json(replay);
  await requireGroup(ctx, input.groupId);
  const id = crypto.randomUUID();
  if (await nameTaken(ctx, input.name, null)) {
    throw new HttpError(409, 'LICENSE_EXISTS', `「${input.name}」はすでに台帳にあります。`);
  }
  const result = await commit(ctx, {
    action: 'license.create', target: id, input: [input],
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND ${staff} AND ${groupManageable}
      AND NOT EXISTS (SELECT 1 FROM saas_licenses l WHERE lower(l.name) = lower(?))`,
    gateArgs: [ctx.actor.id, input.groupId, input.name],
    detail: "json_object('name',?,'group',?,'seats',?,'costPerSeat',?,'billing',?,'renewsOn',?)",
    detailArgs: [input.name, input.groupId, input.seats, input.costPerSeat, input.billing, input.renewsOn],
    write: (event, now) => [statement(ctx, `INSERT INTO saas_licenses
      (id,name,vendor,group_id,seats,cost_per_seat,billing,renews_on,notes,created_by,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
    id, input.name, input.vendor, input.groupId, input.seats, input.costPerSeat, input.billing, input.renewsOn,
    input.notes, ctx.actor.id, now, now, event)],
  });
  return json(result, 201);
}

export async function licenseUpdate(ctx: Context, id: string) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, ['version', 'active', ...fields]);
  const version = integer(body.version, 1, 2_147_483_647);
  const input = licenseInput(body);
  const active = body.active === undefined ? true : body.active;
  if (typeof active !== 'boolean') return invalid('有効・無効を指定してください。');
  const replay = await replayed(ctx, 'license.update', [id, version, input, active]);
  if (replay) return json(replay);
  const current = await licenseRow(ctx, id);
  if (!current) return missing();
  if (!current.can_manage) return forbidden();
  if (input.groupId !== current.group_id) await requireGroup(ctx, input.groupId);
  {
    if (Number(current.version) !== version) return conflict();
    const used = Number(current.used);
    if (input.seats < used) {
      throw new HttpError(409, 'SEATS_IN_USE', `使用中の席が${used}席あります。席数は${used}以上にしてください。`);
    }
    if (!active && used > 0) {
      throw new HttpError(409, 'SEATS_IN_USE', `使用中の席が${used}席あります。すべて解除してから無効にしてください。`);
    }
    if (await nameTaken(ctx, input.name, id)) {
      throw new HttpError(409, 'LICENSE_EXISTS', `「${input.name}」はすでに台帳にあります。`);
    }
  }
  const result = await commit(ctx, {
    action: 'license.update', target: id, input: [id, version, input, active],
    gate: `SELECT 1 FROM saas_licenses l JOIN users u ON ${activeActor}
      WHERE l.id = ? AND l.version = ? AND ${staff} AND ${manageLicense} AND (l.group_id = ? OR ${groupManageable})
      AND ? >= ${usedSeats('l')} AND (? = 1 OR ${usedSeats('l')} = 0)
      AND NOT EXISTS (SELECT 1 FROM saas_licenses other WHERE lower(other.name) = lower(?) AND other.id != l.id)`,
    gateArgs: [ctx.actor.id, id, version, input.groupId, input.groupId, input.seats, active ? 1 : 0, input.name],
    detail: `(SELECT json_object('fromSeats',seats,'seats',?,'fromCostPerSeat',cost_per_seat,'costPerSeat',?,
      'fromBilling',billing,'billing',?,'fromRenewsOn',renews_on,'renewsOn',?,'fromGroup',group_id,'group',?,
      'active',?,'version',version + 1) FROM saas_licenses WHERE id = ?)`,
    detailArgs: [input.seats, input.costPerSeat, input.billing, input.renewsOn, input.groupId, active ? 1 : 0, id],
    write: (event, now) => [statement(ctx, `UPDATE saas_licenses SET name = ?,vendor = ?,group_id = ?,seats = ?,
      cost_per_seat = ?,billing = ?,renews_on = ?,notes = ?,active = ?,version = version + 1,updated_at = ?
      WHERE id = ? AND ${committed}`,
    input.name, input.vendor, input.groupId, input.seats, input.costPerSeat, input.billing, input.renewsOn,
    input.notes, active ? 1 : 0, now, id, event)],
  });
  return json(result);
}

export async function licenseAssign(ctx: Context, id: string) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, ['email']);
  const email = field(body.email, 'メールアドレス', 254).trim();
  const input = [id, email.toLowerCase()];
  const replay = await replayed(ctx, 'license.assign', input);
  if (replay) return json(replay);
  const current = await licenseRow(ctx, id);
  if (!current) return missing();
  if (!current.can_manage) return forbidden();
  const holder = await statement(ctx, `SELECT id,name,active FROM users WHERE lower(email) = lower(?)`, email)
    .first<{ id: string; name: string; active: number }>();
  {
    if (!holder) throw new HttpError(409, 'USER_NOT_FOUND', `「${email}」に一致する利用者がいません。`);
    if (Number(holder.active) !== 1) throw new HttpError(409, 'USER_INACTIVE', `${holder.name}さんの利用者は無効です。`);
    if (!current.active) throw new HttpError(409, 'LICENSE_INACTIVE', 'このライセンスは無効です。');
    const taken = await statement(ctx, `SELECT 1 FROM saas_license_assignments WHERE license_id = ? AND user_id = ?
      AND released_at IS NULL`, id, holder.id).first();
    if (taken) throw new HttpError(409, 'ALREADY_ASSIGNED', `${holder.name}さんにはすでに割り当てています。`);
    if (Number(current.used) >= Number(current.seats)) {
      throw new HttpError(409, 'NO_SEATS', `空き席がありません（${current.seats}席すべて使用中）。席数を増やすか、使っていない席を解除してください。`);
    }
  }
  const seat = crypto.randomUUID();
  const user = holder?.id ?? '';
  const result = await commit(ctx, {
    action: 'license.assign', target: id, input,
    gate: `SELECT 1 FROM saas_licenses l JOIN users u ON ${activeActor} JOIN users holder ON holder.id = ?
      WHERE l.id = ? AND l.active = 1 AND ${staff} AND ${manageLicense} AND holder.active = 1
      AND ${usedSeats('l')} < l.seats
      AND NOT EXISTS (SELECT 1 FROM saas_license_assignments s WHERE s.license_id = l.id AND s.user_id = holder.id
        AND s.released_at IS NULL)`,
    gateArgs: [ctx.actor.id, user, id],
    detail: "json_object('seatId',?,'userId',?,'license',?)",
    detailArgs: [seat, user, current.name],
    write: (event, now) => [statement(ctx, `INSERT INTO saas_license_assignments
      (id,license_id,user_id,assigned_by,assigned_at) SELECT ?,?,?,?,? WHERE ${committed}`,
    seat, id, user, ctx.actor.id, now, event)],
  });
  return json({ ...result, seatId: seat }, 201);
}

export async function licenseRelease(ctx: Context, id: string, seat: string) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, ['reason', 'note', 'expectedUserActive']);
  const reason = body.reason === undefined ? 'returned' : body.reason;
  if (!releaseReasons.includes(reason as typeof releaseReasons[number])) return invalid('解除の理由を選んでください。');
  const note = body.note === undefined || body.note === null ? '' : field(body.note, 'メモ', 200, 0);
  // A UI-suggested reason depends on the holder's displayed status. Keep
  // explicit releases and their existing idempotency keys compatible.
  const expected = body.expectedUserActive;
  if (expected !== undefined && typeof expected !== 'boolean') return invalid('利用者の有効状態を確認してください。');
  const input = [id, seat, reason, note, ...(expected === undefined ? [] : [expected])];
  const replay = await replayed(ctx, 'license.release', input);
  if (replay) return json(replay);
  const current = await licenseRow(ctx, id);
  if (!current) return missing();
  if (!current.can_manage) return forbidden();
  const row = await statement(ctx, `SELECT s.released_at,s.user_id,h.active FROM saas_license_assignments s
    JOIN users h ON h.id = s.user_id WHERE s.id = ? AND s.license_id = ?`,
  seat, id).first<{ released_at: string | null; user_id: string; active: number }>();
  if (!row) return missing();
  if (row.released_at) throw new HttpError(409, 'ALREADY_RELEASED', 'この席はすでに解除されています。');
  if (expected !== undefined && Boolean(row.active) !== expected) {
    throw new HttpError(409, 'HOLDER_CHANGED', '利用者の有効状態が変わりました。解除理由を再確認してください。');
  }
  const result = await commit(ctx, {
    action: 'license.release', target: id, input,
    gate: `SELECT 1 FROM saas_licenses l JOIN users u ON ${activeActor}
      JOIN saas_license_assignments s ON s.id = ? AND s.license_id = l.id AND s.released_at IS NULL
      JOIN users h ON h.id = s.user_id AND h.active = ?
      WHERE l.id = ? AND ${staff} AND ${manageLicense}`,
    gateArgs: [ctx.actor.id, seat, row.active, id],
    detail: "json_object('seatId',?,'userId',?,'reason',?,'license',?)",
    detailArgs: [seat, row.user_id, reason as string, current.name],
    write: (event, now) => [statement(ctx, `UPDATE saas_license_assignments SET released_at = ?,released_by = ?,
      release_reason = ?,release_note = ? WHERE id = ? AND released_at IS NULL AND ${committed}`,
    now, ctx.actor.id, reason as string, note, seat, event)],
  });
  return json(result);
}

const uuidPart = /^[0-9a-f-]{36}$/;

export function licenseRoute(ctx: Context, url: URL, path: string[]): Promise<Response> | undefined {
  const method = ctx.request.method;
  const [, id, part, seat, action] = path;
  if (path.length === 1 && method === 'GET') return licenseList(ctx, url);
  if (path.length === 1 && method === 'POST') return licenseCreate(ctx);
  if (!id || !uuidPart.test(id)) return undefined;
  if (path.length === 2 && method === 'GET') return licenseRead(ctx, id, url);
  if (path.length === 2 && method === 'PATCH') return licenseUpdate(ctx, id);
  if (path.length === 3 && part === 'seats' && method === 'POST') return licenseAssign(ctx, id);
  if (path.length === 5 && part === 'seats' && seat && uuidPart.test(seat) && action === 'release' && method === 'POST') {
    return licenseRelease(ctx, id, seat);
  }
  return undefined;
}

/** Active seats held by a user, for onboarding/offboarding tasks. */
export async function seatsHeldBy(ctx: Context, userId: string) {
  return rows<{ id: string; name: string }>(statement(ctx, `SELECT l.id,l.name FROM saas_license_assignments s
    JOIN saas_licenses l ON l.id = s.license_id WHERE s.user_id = ? AND s.released_at IS NULL
    ORDER BY lower(l.name) LIMIT 100`, userId));
}
