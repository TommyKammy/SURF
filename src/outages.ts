// Outage announcements and ticket links (SMB operations automation, item 6).
//
// Agents and administrators record an outage, link the tickets reporting it
// and post updates. One update can send the same public reply to every
// linked open ticket and resolve them, in the same batch as the update, and
// records how many it replied to and resolved. Only tickets the poster can
// work on are touched, and onboarding/offboarding resolution guards hold.
// Requesters see published outages (title, state, symptoms, workaround and
// public updates) on the portal and can report that they are affected,
// which creates one linked ticket per requester and outage.

import { categories } from './domain.js';
import { choice, conflict, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import { activeActor, commit, committed, replayed, rows, staffTicket, statement, type Context } from './store.js';
import { taskResolutionGate } from './fulfillment.js';
import { completionGate } from './incident-closure.js';
import { insertTicket } from './tickets.js';

export const outageStatuses = ['investigating', 'identified', 'monitoring', 'resolved'] as const;
type OutageStatus = typeof outageStatuses[number];
const statusLabels: Record<OutageStatus, string> = {
  investigating: '調査中', identified: '原因特定', monitoring: '経過観察', resolved: '解決',
};
export const maxLinkedTickets = 200;
const portalResolvedDays = 3;
const portalLimit = 5;

const staff = `u.role IN ('agent','admin')`;
const manageOutageAs = (alias: string) => `(u.role = 'admin' OR (u.role = 'agent' AND EXISTS (
  SELECT 1 FROM memberships m JOIN support_groups mg ON mg.id = m.group_id AND mg.active = 1
  WHERE m.user_id = u.id AND m.group_id = ${alias}.group_id)))`;
const manageOutage = manageOutageAs('o');
/** Linked tickets an update touches: open, not merged, and workable by the poster (u). */
const eligibleFrom = `FROM outage_tickets ot JOIN tickets t ON t.id = ot.ticket_id
  WHERE ot.outage_id = ? AND t.status IN ('open','pending') AND t.merged_into_id IS NULL AND ${staffTicket}`;
const uuidExpr = `lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2)
  || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))`;

function requireStaff(ctx: Context) {
  if (ctx.actor.role !== 'agent' && ctx.actor.role !== 'admin') forbidden();
}

function since(days: number) {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

interface OutageRow {
  id: string;
  title: string;
  symptoms: string;
  workaround: string;
  status: OutageStatus;
  published: number;
  group_id: string;
  group_name: string;
  category: string;
  source_ticket_id: string | null;
  started_at: string;
  resolved_at: string | null;
  version: number;
  updated_at: string;
  created_by_name: string | null;
  linked: number;
  open_linked: number;
  can_manage: number;
}

const outageColumns = `o.id,o.title,o.symptoms,o.workaround,o.status,o.published,o.group_id,g.name AS group_name,
  o.category,o.source_ticket_id,o.started_at,o.resolved_at,o.version,o.updated_at,creator.name AS created_by_name,
  (SELECT count(*) FROM outage_tickets ot WHERE ot.outage_id = o.id) AS linked,
  (SELECT count(*) FROM outage_tickets ot JOIN tickets lt ON lt.id = ot.ticket_id
    WHERE ot.outage_id = o.id AND lt.status IN ('open','pending') AND lt.merged_into_id IS NULL) AS open_linked,
  ${manageOutage} AS can_manage`;
const outageFrom = `FROM outages o JOIN support_groups g ON g.id = o.group_id
  LEFT JOIN users creator ON creator.id = o.created_by JOIN users u ON ${activeActor}`;

function outageView(row: OutageRow) {
  return {
    id: row.id, title: row.title, symptoms: row.symptoms, workaround: row.workaround, status: row.status,
    published: Boolean(row.published), groupId: row.group_id, groupName: row.group_name, category: row.category,
    sourceTicketId: row.source_ticket_id, startedAt: row.started_at, resolvedAt: row.resolved_at,
    version: Number(row.version), updatedAt: row.updated_at, createdBy: row.created_by_name,
    linked: Number(row.linked), openLinked: Number(row.open_linked), canManage: Boolean(row.can_manage),
  };
}

interface PublicUpdate { status: OutageStatus; body: string; posted_at: string }

function publicOutage(row: Pick<OutageRow, 'id' | 'title' | 'symptoms' | 'workaround' | 'status' | 'started_at' | 'resolved_at' | 'updated_at'>) {
  return {
    id: row.id, title: row.title, symptoms: row.symptoms, workaround: row.workaround, status: row.status,
    startedAt: row.started_at, resolvedAt: row.resolved_at, updatedAt: row.updated_at,
  };
}

export async function outageList(ctx: Context, url: URL) {
  if (ctx.actor.role === 'requester') return json({ outages: await portalOutages(ctx) });
  requireStaff(ctx);
  const view = url.searchParams.get('view') ?? 'active';
  if (view !== 'active' && view !== 'resolved') return invalid('表示の種類を確認してください。');
  const found = await rows<OutageRow>(statement(ctx, `SELECT ${outageColumns} ${outageFrom}
    WHERE ${staff} AND ${view === 'active' ? "o.status != 'resolved'" : "o.status = 'resolved'"}
    ORDER BY ${view === 'active' ? 'o.started_at DESC' : 'o.resolved_at DESC'}, o.id LIMIT 101`, ctx.actor.id));
  const groups = await manageableGroups(ctx);
  return json({ view, outages: found.slice(0, 100).map(outageView), truncated: found.length > 100, groups });
}

async function manageableGroups(ctx: Context) {
  return rows<{ id: string; name: string }>(statement(ctx, `SELECT g.id,g.name FROM support_groups g
    JOIN users u ON ${activeActor}
    WHERE g.active = 1 AND (u.role = 'admin' OR (u.role = 'agent' AND EXISTS (
      SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = g.id)))
    ORDER BY g.name`, ctx.actor.id));
}

/**
 * Published outages for the requester portal: active ones and those resolved
 * in the last few days, with the latest public update and the viewer's own
 * linked ticket, if any.
 */
export async function portalOutages(ctx: Context) {
  const found = await rows<Record<string, unknown>>(statement(ctx, `SELECT o.id,o.title,o.symptoms,o.workaround,
      o.status,o.started_at,o.resolved_at,o.updated_at,
      (SELECT substr(up.body,1,280) FROM outage_updates up WHERE up.outage_id = o.id AND up.public = 1
        ORDER BY up.posted_at DESC, up.id DESC LIMIT 1) AS latest_body,
      (SELECT up.posted_at FROM outage_updates up WHERE up.outage_id = o.id AND up.public = 1
        ORDER BY up.posted_at DESC, up.id DESC LIMIT 1) AS latest_at,
      (SELECT ot.ticket_id FROM outage_tickets ot JOIN tickets mine ON mine.id = ot.ticket_id
        WHERE ot.outage_id = o.id AND mine.requester_id = u.id AND mine.merged_into_id IS NULL
        ORDER BY ot.linked_at LIMIT 1) AS reported_ticket_id
    FROM outages o JOIN users u ON ${activeActor}
    WHERE o.published = 1 AND (o.status != 'resolved' OR o.resolved_at >= ?)
    ORDER BY o.status = 'resolved', o.started_at DESC, o.id LIMIT ${portalLimit}`, ctx.actor.id, since(portalResolvedDays)));
  return found.map((row) => ({
    ...publicOutage(row as unknown as OutageRow),
    latest: row.latest_body ? { body: row.latest_body, postedAt: row.latest_at } : null,
    reportedTicketId: row.reported_ticket_id ?? null,
  }));
}

async function outageRow(ctx: Context, id: string) {
  return statement(ctx, `SELECT ${outageColumns} ${outageFrom} WHERE o.id = ?`, ctx.actor.id, id).first<OutageRow>();
}

export async function outageRead(ctx: Context, id: string) {
  const row = await outageRow(ctx, id);
  if (!row) return missing();
  if (ctx.actor.role === 'requester') {
    if (!row.published) return missing();
    const [updates, mine] = await Promise.all([
      rows<PublicUpdate>(statement(ctx, `SELECT status,body,posted_at FROM outage_updates
        WHERE outage_id = ? AND public = 1 ORDER BY posted_at DESC, id DESC LIMIT 20`, id)),
      statement(ctx, `SELECT ot.ticket_id FROM outage_tickets ot JOIN tickets t ON t.id = ot.ticket_id
        WHERE ot.outage_id = ? AND t.requester_id = ? AND t.merged_into_id IS NULL LIMIT 1`, id, ctx.actor.id).first<{ ticket_id: string }>(),
    ]);
    return json({
      outage: publicOutage(row),
      updates: updates.map((update) => ({ status: update.status, body: update.body, postedAt: update.posted_at })),
      reportedTicketId: mine?.ticket_id ?? null,
    });
  }
  requireStaff(ctx);
  const [tickets, updates, groups] = await Promise.all([
    rows<Record<string, unknown>>(statement(ctx, `SELECT t.id,t.number,t.kind,t.title,t.status,t.merged_into_id,
        requester.name AS requester_name,g.name AS group_name,ot.source,ot.linked_at,${staffTicket} AS can_open
      FROM outage_tickets ot JOIN tickets t ON t.id = ot.ticket_id JOIN users requester ON requester.id = t.requester_id
      JOIN support_groups g ON g.id = t.group_id JOIN users u ON ${activeActor}
      WHERE ot.outage_id = ? ORDER BY ot.linked_at, t.number LIMIT ${maxLinkedTickets}`, ctx.actor.id, id)),
    rows<Record<string, unknown>>(statement(ctx, `SELECT up.id,up.status,up.body,up.public,up.replied,up.resolved,
        poster.name AS posted_by,up.posted_at
      FROM outage_updates up JOIN users poster ON poster.id = up.posted_by
      WHERE up.outage_id = ? ORDER BY up.posted_at DESC, up.id DESC LIMIT 100`, id)),
    row.can_manage ? manageableGroups(ctx) : Promise.resolve([]),
  ]);
  return json({
    outage: outageView(row),
    tickets: tickets.map((ticket) => {
      const open = Boolean(ticket.can_open);
      return {
        id: ticket.id, number: ticket.number, kind: ticket.kind,
        title: open ? ticket.title : null, status: ticket.status, merged: Boolean(ticket.merged_into_id),
        requester: ticket.requester_name, group: ticket.group_name, source: ticket.source,
        linkedAt: ticket.linked_at, canOpen: open,
      };
    }),
    updates: updates.map((update) => ({
      id: update.id, status: update.status, body: update.body, public: Number(update.public) === 1,
      replied: Number(update.replied), resolved: Number(update.resolved), postedBy: update.posted_by, postedAt: update.posted_at,
    })),
    groups,
  });
}

/** The outage a ticket is linked to, for the ticket detail. Requesters see published outages only. */
interface TicketOutageRow {
  id: string; title: string; status: OutageStatus; symptoms: string; workaround: string;
  started_at: string; resolved_at: string | null; updated_at: string; can_manage: number; updates: string | null;
}

/**
 * The outage linked to a ticket, for its detail (the ticket is already
 * authorized). One light read beside the ticket: staff get the title, state
 * and whether they manage it; the requester gets a published outage's public
 * fields and its five latest public updates.
 */
export async function ticketOutageDetail(ctx: Context, ticket: { id: string; outage_id?: unknown; can_manage?: unknown }) {
  if (typeof ticket.outage_id !== 'string' || !ticket.outage_id) return {};
  if (ticket.can_manage) {
    const row = await statement(ctx, `SELECT o.id,o.title,o.status,${manageOutage} AS can_manage
      FROM outages o JOIN users u ON ${activeActor} WHERE o.id = ?`, ctx.actor.id, ticket.outage_id)
      .first<Pick<TicketOutageRow, 'id' | 'title' | 'status' | 'can_manage'>>();
    return row ? { outage: { id: row.id, title: row.title, status: row.status, canManage: Boolean(row.can_manage) } } : {};
  }
  const row = await statement(ctx, `SELECT o.id,o.title,o.status,o.symptoms,o.workaround,o.started_at,o.resolved_at,o.updated_at,
      (SELECT json_group_array(json_object('status',p.status,'body',p.body,'postedAt',p.posted_at,'id',p.id)) FROM (
        SELECT id,status,body,posted_at FROM outage_updates WHERE outage_id = ? AND public = 1
        ORDER BY posted_at DESC, id DESC LIMIT 5) p) AS updates
    FROM outages o WHERE o.id = ? AND o.published = 1`, ticket.outage_id, ticket.outage_id).first<TicketOutageRow>();
  if (!row) return {};
  const updates = (JSON.parse(row.updates ?? '[]') as { id: string; status: OutageStatus; body: string; postedAt: string }[])
    .sort((a, b) => (a.postedAt === b.postedAt ? b.id.localeCompare(a.id) : b.postedAt.localeCompare(a.postedAt)))
    .map(({ status, body, postedAt }) => ({ status, body, postedAt }));
  return { outage: { ...publicOutage(row), updates } };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

interface OutageInput {
  title: string;
  symptoms: string;
  workaround: string;
  published: boolean;
  groupId: string;
  category: string;
}

function text(value: unknown, label: string, max: number) {
  return value === undefined || value === null ? '' : field(value, label, max, 0);
}

function outageInput(body: Record<string, unknown>): OutageInput {
  if (body.published !== undefined && typeof body.published !== 'boolean') invalid('ポータルへの掲載を指定してください。');
  return {
    title: field(body.title, '題名', 120),
    symptoms: text(body.symptoms, '症状', 2000),
    workaround: text(body.workaround, '回避策', 2000),
    published: body.published === true,
    groupId: field(body.groupId, '担当グループ', 80),
    category: choice(body.category, categories),
  };
}

async function requireGroup(ctx: Context, groupId: string) {
  if (!(await manageableGroups(ctx)).some((group) => group.id === groupId)) {
    invalid('担当グループは、有効で自分が所属するグループから選んでください。');
  }
}

const groupManageable = `EXISTS (SELECT 1 FROM support_groups target WHERE target.id = ? AND target.active = 1 AND (
  u.role = 'admin' OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = target.id)))`;

/** A ticket the actor can link: workable, not merged, not linked yet. */
async function linkableTicket(ctx: Context, ticketId: string) {
  const row = await statement(ctx, `SELECT t.id,t.number,t.merged_into_id,${staffTicket} AS can_manage,
      (SELECT ot.outage_id FROM outage_tickets ot WHERE ot.ticket_id = t.id) AS outage_id
    FROM tickets t JOIN users u ON ${activeActor} WHERE t.id = ?`, ctx.actor.id, ticketId)
    .first<{ id: string; number: number; merged_into_id: string | null; can_manage: number; outage_id: string | null }>();
  if (!row || !row.can_manage) return missing();
  if (row.merged_into_id) throw new HttpError(409, 'TICKET_MERGED', 'このチケットは統合済みです。統合先のチケットを紐付けてください。');
  if (row.outage_id) throw new HttpError(409, 'ALREADY_LINKED', 'このチケットはすでに障害に紐付いています。');
  return row;
}

const linkGate = (ticketParam = '?') => `EXISTS (SELECT 1 FROM tickets t WHERE t.id = ${ticketParam}
  AND t.merged_into_id IS NULL AND ${staffTicket}
  AND NOT EXISTS (SELECT 1 FROM outage_tickets ot WHERE ot.ticket_id = t.id))`;

export async function outageCreate(ctx: Context) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, ['title', 'symptoms', 'workaround', 'published', 'groupId', 'category', 'sourceTicketId']);
  const input = outageInput(body);
  const source = body.sourceTicketId === undefined || body.sourceTicketId === null ? null : field(body.sourceTicketId, 'チケット', 80);
  const replay = await replayed(ctx, 'outage.create', [input, source]);
  if (replay) return json(replay);
  await requireGroup(ctx, input.groupId);
  if (source) await linkableTicket(ctx, source);
  const id = crypto.randomUUID();
  const result = await commit(ctx, {
    action: 'outage.create', target: id, input: [input, source],
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND ${staff} AND ${groupManageable}
      AND (? IS NULL OR ${linkGate()})`,
    gateArgs: [ctx.actor.id, input.groupId, source, source],
    detail: "json_object('title',?,'group',?,'published',?,'sourceTicketId',?)",
    detailArgs: [input.title, input.groupId, input.published ? 1 : 0, source],
    write: (event, now) => [
      statement(ctx, `INSERT INTO outages (id,title,symptoms,workaround,status,published,group_id,category,
          source_ticket_id,started_at,created_by,created_at,updated_at)
        SELECT ?,?,?,?,'investigating',?,?,?,?,?,?,?,? WHERE ${committed}`,
      id, input.title, input.symptoms, input.workaround, input.published ? 1 : 0, input.groupId, input.category,
      source, now, ctx.actor.id, now, now, event),
      statement(ctx, `INSERT INTO outage_tickets (ticket_id,outage_id,source,linked_by,linked_at)
        SELECT ?,?,'staff',?,? WHERE ? IS NOT NULL AND ${committed}`, source, id, ctx.actor.id, now, source, event),
    ],
  });
  return json(result, 201);
}

export async function outageUpdate(ctx: Context, id: string) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, ['version', 'title', 'symptoms', 'workaround', 'published', 'groupId', 'category']);
  const version = integer(body.version, 1, 2_147_483_647);
  const input = outageInput(body);
  const replay = await replayed(ctx, 'outage.update', [id, version, input]);
  if (replay) return json(replay);
  const current = await outageRow(ctx, id);
  if (!current) return missing();
  if (!current.can_manage) return forbidden();
  if (Number(current.version) !== version) return conflict();
  if (input.groupId !== current.group_id) await requireGroup(ctx, input.groupId);
  const result = await commit(ctx, {
    action: 'outage.update', target: id, input: [id, version, input],
    gate: `SELECT 1 FROM outages o JOIN users u ON ${activeActor}
      WHERE o.id = ? AND o.version = ? AND ${staff} AND ${manageOutage} AND (o.group_id = ? OR ${groupManageable})`,
    gateArgs: [ctx.actor.id, id, version, input.groupId, input.groupId],
    detail: `(SELECT json_object('fromPublished',published,'published',?,'fromGroup',group_id,'group',?,
      'titleChanged',title != ?,'version',version + 1) FROM outages WHERE id = ?)`,
    detailArgs: [input.published ? 1 : 0, input.groupId, input.title, id],
    write: (event, now) => [statement(ctx, `UPDATE outages SET title = ?,symptoms = ?,workaround = ?,published = ?,
        group_id = ?,category = ?,version = version + 1,updated_at = ? WHERE id = ? AND ${committed}`,
    input.title, input.symptoms, input.workaround, input.published ? 1 : 0, input.groupId, input.category, now, id, event)],
  });
  return json(result);
}

/** The public reply sent to each linked ticket for an update. */
function replyBody(title: string, status: OutageStatus, body: string) {
  return `【障害のお知らせ】${title}\n状態：${statusLabels[status]}\n\n${body}`.slice(0, 8000);
}

export async function outagePost(ctx: Context, id: string) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, ['version', 'status', 'body', 'public', 'replyToTickets', 'resolveTickets']);
  const version = integer(body.version, 1, 2_147_483_647);
  const status = choice(body.status, outageStatuses) as OutageStatus;
  const message = field(body.body, '経過', 4000);
  for (const key of ['public', 'replyToTickets', 'resolveTickets'] as const) {
    if (body[key] !== undefined && typeof body[key] !== 'boolean') return invalid('投稿の設定を確認してください。');
  }
  const isPublic = body.public !== false;
  const reply = isPublic && body.replyToTickets === true;
  const resolve = status === 'resolved' && body.resolveTickets === true;
  if (body.replyToTickets === true && !isPublic) return invalid('紐付いたチケットへ返信するには、公開の投稿にしてください。');
  if (body.resolveTickets === true && status !== 'resolved') return invalid('紐付いたチケットを解決にできるのは、状態が「解決」の投稿だけです。');
  const input = [id, version, status, message, isPublic, reply, resolve];
  const replay = await replayed(ctx, 'outage.post', input);
  if (replay) return json(replay);
  const current = await outageRow(ctx, id);
  if (!current) return missing();
  if (!current.can_manage) return forbidden();
  if (Number(current.version) !== version) return conflict();
  const updateId = crypto.randomUUID();
  const actor = ctx.actor.id;
  const text = replyBody(current.title, status, message);
  // Every statement selects the same linked tickets: open, not merged and
  // workable by the poster. The counts are taken first, in the same batch.
  const eligible = `SELECT count(*) ${eligibleFrom}`;
  const canResolve = taskResolutionGate('t') + completionGate(ctx);
  const resolvable = `${eligible} AND ${canResolve}`;
  const result = await commit(ctx, {
    action: 'outage.post', target: id, input,
    gate: `SELECT 1 FROM outages o JOIN users u ON ${activeActor}
      WHERE o.id = ? AND o.version = ? AND ${staff} AND ${manageOutage}`,
    gateArgs: [actor, id, version],
    detail: `(SELECT json_object('updateId',?,'fromStatus',o.status,'status',?,'public',?,
        'replied',CASE WHEN ? = 1 THEN (${eligible}) ELSE 0 END,
        'resolved',CASE WHEN ? = 1 THEN (${resolvable}) ELSE 0 END)
      FROM outages o JOIN users u ON ${activeActor} WHERE o.id = ?)`,
    detailArgs: [updateId, status, isPublic ? 1 : 0, reply ? 1 : 0, id, resolve ? 1 : 0, id, 'resolved', actor, id],
    write: (event, now) => [
      statement(ctx, `INSERT INTO outage_updates (id,outage_id,status,body,public,replied,resolved,posted_by,posted_at)
        SELECT ?,?,?,?,?,
          CASE WHEN ? = 1 THEN (${eligible}) ELSE 0 END,
          CASE WHEN ? = 1 THEN (${resolvable}) ELSE 0 END,
          ?,? FROM users u WHERE ${activeActor} AND ${committed}`,
      updateId, id, status, message, isPublic ? 1 : 0, reply ? 1 : 0, id, resolve ? 1 : 0, id, 'resolved',
      actor, now, actor, event),
      statement(ctx, `UPDATE outages SET status = ?,
          resolved_at = CASE WHEN ? = 'resolved' THEN COALESCE(resolved_at, ?) ELSE NULL END,
          version = version + 1,updated_at = ? WHERE id = ? AND ${committed}`, status, status, now, now, id, event),
      statement(ctx, `INSERT INTO replies (id,ticket_id,author_id,visibility,body,created_at)
        SELECT ${uuidExpr},t.id,u.id,'public',?,? ${eligibleFrom.replace('FROM outage_tickets ot', `FROM users u JOIN outage_tickets ot ON ${activeActor}`)}
          AND ? = 1 AND ${committed}`, text, now, actor, id, reply ? 1 : 0, event),
      statement(ctx, `UPDATE tickets SET updated_at = ?, version = version + 1,
          status = CASE WHEN ? = 1 AND id IN (SELECT t.id FROM users u JOIN outage_tickets ot ON ${activeActor}
              JOIN tickets t ON t.id = ot.ticket_id WHERE ot.outage_id = ? AND t.status IN ('open','pending')
              AND t.merged_into_id IS NULL AND ${staffTicket} AND ${canResolve}) THEN 'resolved' ELSE status END,
          resolved_at = CASE WHEN ? = 1 AND id IN (SELECT t.id FROM users u JOIN outage_tickets ot ON ${activeActor}
              JOIN tickets t ON t.id = ot.ticket_id WHERE ot.outage_id = ? AND t.status IN ('open','pending')
              AND t.merged_into_id IS NULL AND ${staffTicket} AND ${canResolve}) THEN COALESCE(resolved_at, ?) ELSE resolved_at END
        WHERE (? = 1 OR ? = 1) AND ${committed} AND id IN (SELECT t.id FROM users u JOIN outage_tickets ot ON ${activeActor}
          JOIN tickets t ON t.id = ot.ticket_id WHERE ot.outage_id = ? AND t.status IN ('open','pending')
          AND t.merged_into_id IS NULL AND ${staffTicket})`,
      now, resolve ? 1 : 0, actor, id, 'resolved', resolve ? 1 : 0, actor, id, 'resolved', now,
      reply ? 1 : 0, resolve ? 1 : 0, event, actor, id),
    ],
  });
  const receipt = await statement(ctx, `SELECT replied,resolved FROM outage_updates WHERE id = ?`, updateId)
    .first<{ replied: number; resolved: number }>();
  return json({ ...result, updateId, replied: Number(receipt?.replied ?? 0), resolved: Number(receipt?.resolved ?? 0) }, 201);
}

export async function outageLink(ctx: Context, id: string) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, ['ticketId']);
  const ticketId = field(body.ticketId, 'チケット', 80);
  const replay = await replayed(ctx, 'outage.link', [id, ticketId]);
  if (replay) return json(replay);
  const current = await outageRow(ctx, id);
  if (!current) return missing();
  if (!current.can_manage) return forbidden();
  await linkableTicket(ctx, ticketId);
  if (Number(current.linked) >= maxLinkedTickets) {
    throw new HttpError(409, 'TOO_MANY_TICKETS', `1つの障害に紐付けられるチケットは${maxLinkedTickets}件までです。`);
  }
  const result = await commit(ctx, {
    action: 'outage.link', target: id, input: [id, ticketId],
    gate: `SELECT 1 FROM outages o JOIN users u ON ${activeActor}
      WHERE o.id = ? AND ${staff} AND ${manageOutage} AND ${linkGate()}
      AND (SELECT count(*) FROM outage_tickets ot WHERE ot.outage_id = o.id) < ${maxLinkedTickets}`,
    gateArgs: [ctx.actor.id, id, ticketId],
    detail: "json_object('ticketId',?)",
    detailArgs: [ticketId],
    write: (event, now) => [statement(ctx, `INSERT INTO outage_tickets (ticket_id,outage_id,source,linked_by,linked_at)
      SELECT ?,?,'staff',?,? WHERE ${committed}`, ticketId, id, ctx.actor.id, now, event)],
  });
  return json(result, 201);
}

export async function outageUnlink(ctx: Context, id: string, ticketId: string) {
  requireStaff(ctx);
  const replay = await replayed(ctx, 'outage.unlink', [id, ticketId]);
  if (replay) return json(replay);
  const current = await outageRow(ctx, id);
  if (!current) return missing();
  if (!current.can_manage) return forbidden();
  const linked = await statement(ctx, `SELECT 1 FROM outage_tickets WHERE outage_id = ? AND ticket_id = ?`, id, ticketId).first();
  if (!linked) return missing();
  const result = await commit(ctx, {
    action: 'outage.unlink', target: id, input: [id, ticketId],
    gate: `SELECT 1 FROM outages o JOIN users u ON ${activeActor} JOIN outage_tickets ot ON ot.outage_id = o.id AND ot.ticket_id = ?
      WHERE o.id = ? AND ${staff} AND ${manageOutage}`,
    gateArgs: [ctx.actor.id, ticketId, id],
    detail: "json_object('ticketId',?)",
    detailArgs: [ticketId],
    write: (event) => [statement(ctx, `DELETE FROM outage_tickets WHERE ticket_id = ? AND outage_id = ? AND ${committed}`,
      ticketId, id, event)],
  });
  return json(result);
}

/**
 * "I am affected": a requester (or anyone) reports a published, unresolved
 * outage. Creates one ticket per requester and outage, routed to the
 * outage's group and linked to it in the same batch.
 */
export async function outageReport(ctx: Context, id: string) {
  const body = await jsonInput(ctx.request, ['note']);
  const note = text(body.note, '補足', 2000);
  const replay = await replayed(ctx, 'outage.report', [id, note]);
  if (replay) return json(replay);
  const outage = await statement(ctx, `SELECT o.id,o.title,o.status,o.published,o.group_id,o.category,
      (SELECT count(*) FROM outage_tickets ot WHERE ot.outage_id = o.id) AS linked,
      (SELECT ot.ticket_id FROM outage_tickets ot JOIN tickets mine ON mine.id = ot.ticket_id
        WHERE ot.outage_id = o.id AND mine.requester_id = ? AND mine.merged_into_id IS NULL LIMIT 1) AS mine
    FROM outages o WHERE o.id = ?`, ctx.actor.id, id)
    .first<{ id: string; title: string; status: string; published: number; group_id: string; category: string; linked: number; mine: string | null }>();
  if (!outage || !outage.published) return missing();
  if (outage.status === 'resolved') throw new HttpError(409, 'OUTAGE_RESOLVED', 'この障害は解決済みです。症状が続く場合は、新しく問い合わせてください。');
  if (outage.mine) {
    throw new HttpError(409, 'ALREADY_REPORTED', 'この障害はすでに報告済みです。経過は報告したチケットでお知らせします。');
  }
  if (Number(outage.linked) >= maxLinkedTickets) {
    throw new HttpError(409, 'TOO_MANY_TICKETS', 'この障害の報告は受付を締め切りました。経過はホームのお知らせで確認してください。');
  }
  const ticketId = crypto.randomUUID();
  const title = `障害の影響：${outage.title}`.slice(0, 140);
  const description = [`障害「${outage.title}」の影響を受けています。`, note].filter(Boolean).join('\n\n');
  const result = await commit(ctx, {
    action: 'outage.report', target: ticketId, input: [id, note],
    gate: `SELECT 1 FROM outages o JOIN users u ON ${activeActor}
      JOIN support_groups g ON g.id = o.group_id AND g.active = 1
      WHERE o.id = ? AND o.published = 1 AND o.status != 'resolved'
      AND (SELECT count(*) FROM outage_tickets ot WHERE ot.outage_id = o.id) < ${maxLinkedTickets}
      AND NOT EXISTS (SELECT 1 FROM outage_tickets ot JOIN tickets mine ON mine.id = ot.ticket_id
        WHERE ot.outage_id = o.id AND mine.requester_id = u.id AND mine.merged_into_id IS NULL)`,
    gateArgs: [ctx.actor.id, id],
    detail: "json_object('outageId',?,'group',?)",
    detailArgs: [id, outage.group_id],
    write: (event, now) => [
      insertTicket(ctx, event, now, {
        id: ticketId, requester: ctx.actor.id, title, description, category: outage.category,
        impact: 2, urgency: 2, group: outage.group_id, kind: 'incident', routingSource: 'manual',
      }),
      statement(ctx, `INSERT INTO outage_tickets (ticket_id,outage_id,source,linked_by,linked_at)
        SELECT ?,?,'requester',?,? WHERE ${committed}`, ticketId, id, ctx.actor.id, now, event),
    ],
  });
  return json(result, 201);
}

const uuidPart = /^[0-9a-f-]{36}$/;

export function outageRoute(ctx: Context, url: URL, path: string[]): Promise<Response> | undefined {
  const method = ctx.request.method;
  const [, id, part, ticketId, action] = path;
  if (path.length === 1 && method === 'GET') return outageList(ctx, url);
  if (path.length === 1 && method === 'POST') return outageCreate(ctx);
  if (!id || !uuidPart.test(id)) return undefined;
  if (path.length === 2 && method === 'GET') return outageRead(ctx, id);
  if (path.length === 2 && method === 'PATCH') return outageUpdate(ctx, id);
  if (path.length === 3 && part === 'updates' && method === 'POST') return outagePost(ctx, id);
  if (path.length === 3 && part === 'tickets' && method === 'POST') return outageLink(ctx, id);
  if (path.length === 3 && part === 'report' && method === 'POST') return outageReport(ctx, id);
  if (path.length === 5 && part === 'tickets' && ticketId && uuidPart.test(ticketId) && action === 'unlink' && method === 'POST') {
    return outageUnlink(ctx, id, ticketId);
  }
  return undefined;
}

