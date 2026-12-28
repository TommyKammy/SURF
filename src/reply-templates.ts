/**
 * Reply templates (SMB operations automation, item 2).
 *
 * Staff keep reusable reply texts in three scopes:
 *
 * - personal: read and edited only by its owner.
 * - group: read and edited by members of the support group, and by
 *   administrators, who already see every group's tickets.
 * - global: read by every agent, edited only by administrators.
 *
 * A template is never sent by itself. GET /reply-templates/:id/insert returns
 * its text, the values for its variables and whether its article version can
 * be cited on the ticket; the reply box expands the variables on the screen
 * and the agent edits and sends the result as an ordinary reply. The reply
 * carries the template ID only so the use can be counted in
 * reply_template_uses; nothing about the template is stored on the reply or
 * returned to the requester.
 */
import { conflict, deniedTarget, field, forbidden, integer, invalid, json, jsonInput, missing } from './http.js';
import {
  activeActor, commit, committed, replayed, staffTicket, statement, visibleArticle, visibleTicket,
  type Context,
} from './store.js';
import { readTicketSla } from './ticket-sla.js';

type Value = string | number | null;
type Scope = 'personal' | 'group' | 'global';

const scopes = ['personal', 'group', 'global'] as const;
const nextStatuses = ['open', 'pending', 'resolved'] as const;
export const staleDays = 90;
const listLimit = 200;

/** Templates the actor (users u) can read, over alias rt. */
const readable = `rt.active = 1 AND u.role IN ('agent','admin') AND (
  (rt.scope = 'personal' AND rt.owner_id = u.id)
  OR (rt.scope = 'group' AND (u.role = 'admin' OR EXISTS (
    SELECT 1 FROM memberships m JOIN support_groups sg ON sg.id = m.group_id AND sg.active = 1
    WHERE m.user_id = u.id AND m.group_id = rt.group_id)))
  OR rt.scope = 'global')`;

/** Templates the actor (users u) can edit, over alias rt. */
const editable = `rt.active = 1 AND u.role IN ('agent','admin') AND (
  (rt.scope = 'personal' AND rt.owner_id = u.id)
  OR (rt.scope = 'group' AND (u.role = 'admin' OR EXISTS (
    SELECT 1 FROM memberships m JOIN support_groups sg ON sg.id = m.group_id AND sg.active = 1
    WHERE m.user_id = u.id AND m.group_id = rt.group_id)))
  OR (rt.scope = 'global' AND u.role = 'admin'))`;

/** Whether the actor may create a template in a scope (group id bound). */
const mayCreate = `u.role IN ('agent','admin') AND (
  ? = 'personal'
  OR (? = 'group' AND EXISTS (SELECT 1 FROM support_groups sg WHERE sg.id = ? AND sg.active = 1)
    AND (u.role = 'admin' OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = ?)))
  OR (? = 'global' AND u.role = 'admin'))`;

function requireStaff(ctx: Context) {
  if (ctx.actor.role !== 'agent' && ctx.actor.role !== 'admin') forbidden();
}

interface TemplateRow {
  id: string; scope: Scope; owner_id: string | null; group_id: string | null; group_name: string | null;
  title: string; body: string; next_status: string | null; article_id: string | null;
  article_version: number | null; article_title: string | null; version: number;
  updated_at: string; updated_by_name: string | null; uses: number; last_used_at: string | null;
  can_edit: number;
}

const templateColumns = `rt.id,rt.scope,rt.owner_id,rt.group_id,g.name AS group_name,rt.title,rt.body,
  rt.next_status,rt.article_id,rt.article_version,av.title AS article_title,rt.version,rt.updated_at,
  editor.name AS updated_by_name,
  (SELECT count(*) FROM reply_template_uses x WHERE x.template_id = rt.id) AS uses,
  (SELECT max(x.used_at) FROM reply_template_uses x WHERE x.template_id = rt.id) AS last_used_at`;
const templateFrom = `FROM reply_templates rt JOIN users u ON ${activeActor}
  LEFT JOIN support_groups g ON g.id = rt.group_id
  LEFT JOIN article_versions av ON av.article_id = rt.article_id AND av.version = rt.article_version
  LEFT JOIN users editor ON editor.id = rt.updated_by`;

function templateView(row: TemplateRow) {
  return {
    id: row.id,
    scope: row.scope,
    groupId: row.group_id,
    groupName: row.group_name,
    title: row.title,
    body: row.body,
    nextStatus: row.next_status,
    article: row.article_id
      ? { id: row.article_id, version: row.article_version, title: row.article_title }
      : null,
    version: row.version,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by_name,
    uses: row.uses,
    lastUsedAt: row.last_used_at,
    canEdit: Boolean(row.can_edit),
  };
}

function likePattern(text: string) {
  return '%' + text.replace(/[\\%_]/g, (match) => '\\' + match) + '%';
}

/** GET /reply-templates?q= : the templates the actor can read. */
export async function replyTemplateList(ctx: Context, url: URL) {
  requireStaff(ctx);
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 80);
  const filter = q ? `AND (rt.title LIKE ? ESCAPE '\\' OR rt.body LIKE ? ESCAPE '\\')` : '';
  const args: Value[] = q ? [likePattern(q), likePattern(q)] : [];
  const [templates, groups] = await ctx.db.batch<Record<string, unknown>>([
    statement(ctx, `SELECT ${templateColumns}, CASE WHEN ${editable} THEN 1 ELSE 0 END AS can_edit
      ${templateFrom} WHERE ${readable} ${filter}
      ORDER BY CASE rt.scope WHEN 'personal' THEN 0 WHEN 'group' THEN 1 ELSE 2 END, rt.title, rt.id
      LIMIT ${listLimit}`, ctx.actor.id, ...args),
    // The groups the actor can share a template with.
    statement(ctx, `SELECT g.id,g.name FROM support_groups g JOIN users u ON ${activeActor}
      WHERE g.active = 1 AND (u.role = 'admin' OR EXISTS (
        SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = g.id))
      ORDER BY g.name`, ctx.actor.id),
  ]);
  return json({
    templates: (templates.results as unknown as TemplateRow[]).map(templateView),
    groups: groups.results,
    canEditGlobal: ctx.actor.role === 'admin',
    limit: listLimit,
    staleDays,
  });
}

interface TemplateInput {
  title: string; body: string; nextStatus: string | null; articleId: string | null; articleVersion: number | null;
}

function templateInput(body: Record<string, unknown>): TemplateInput {
  const title = field(body.title, '題名', 80);
  const text = field(body.body, '本文', 8000);
  const nextStatus = body.nextStatus === null || body.nextStatus === undefined || body.nextStatus === ''
    ? null
    : (nextStatuses as readonly unknown[]).includes(body.nextStatus) ? String(body.nextStatus) : invalid('送信後の状態を確認してください。');
  const hasArticle = body.articleId !== undefined && body.articleId !== null && body.articleId !== '';
  const hasVersion = body.articleVersion !== undefined && body.articleVersion !== null && body.articleVersion !== '';
  if (hasArticle !== hasVersion) invalid('引用する記事と版を両方指定してください。');
  return {
    title, body: text, nextStatus,
    articleId: hasArticle ? field(body.articleId, '記事', 80) : null,
    articleVersion: hasArticle ? integer(body.articleVersion, 1, 2_147_483_647) : null,
  };
}

async function checkArticle(ctx: Context, input: TemplateInput) {
  if (!input.articleId) return;
  const found = await statement(ctx, `SELECT 1 FROM articles a JOIN article_versions v
    ON v.article_id = a.id AND v.version = ? JOIN users u ON ${activeActor}
    WHERE a.id = ? AND ${visibleArticle}`, input.articleVersion, ctx.actor.id, input.articleId).first();
  if (!found) deniedTarget('引用する記事版が見つからないか、閲覧できません。');
}

/** POST /reply-templates */
export async function replyTemplateCreate(ctx: Context) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, ['scope', 'groupId', 'title', 'body', 'nextStatus', 'articleId', 'articleVersion']);
  const scope = (scopes as readonly unknown[]).includes(body.scope) ? body.scope as Scope : invalid('範囲を確認してください。');
  const groupId = scope === 'group' ? field(body.groupId, '担当グループ', 80) : null;
  if (scope !== 'group' && body.groupId !== undefined && body.groupId !== null && body.groupId !== '') {
    invalid('担当グループはグループ共有のときだけ指定します。');
  }
  if (scope === 'global' && ctx.actor.role !== 'admin') forbidden();
  const input = templateInput(body);
  const id = crypto.randomUUID();
  const commandInput = [id, scope, groupId, input];
  const replay = await replayed(ctx, 'reply_template.create', commandInput.slice(1));
  if (replay) return json({ ...replay, template: await readTemplate(ctx, replay.targetId) });
  await checkArticle(ctx, input);
  if (scope === 'group') {
    const allowed = await statement(ctx, `SELECT 1 FROM users u WHERE ${activeActor} AND ${mayCreate}`,
      ctx.actor.id, scope, scope, groupId, groupId, scope).first();
    if (!allowed) deniedTarget('所属している有効な担当グループを選んでください。');
  }
  const result = await commit(ctx, {
    action: 'reply_template.create', target: id, input: commandInput.slice(1),
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND ${mayCreate}`,
    gateArgs: [ctx.actor.id, scope, scope, groupId, groupId, scope],
    detail: "json_object('scope',?,'groupId',?)",
    detailArgs: [scope, groupId],
    write: (event, now) => [statement(ctx, `INSERT INTO reply_templates
      (id,scope,owner_id,group_id,title,body,next_status,article_id,article_version,
       created_by,created_at,updated_by,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
    id, scope, scope === 'personal' ? ctx.actor.id : null, groupId, input.title, input.body, input.nextStatus,
    input.articleId, input.articleVersion, ctx.actor.id, now, ctx.actor.id, now, event)],
  });
  return json({ ...result, template: await readTemplate(ctx, result.targetId) }, result.replay ? 200 : 201);
}

/** PATCH /reply-templates/:id — edit, or archive with { archived: true }. */
export async function replyTemplateUpdate(ctx: Context, id: string) {
  requireStaff(ctx);
  const body = await jsonInput(ctx.request, ['version', 'title', 'body', 'nextStatus', 'articleId', 'articleVersion', 'archived']);
  const version = integer(body.version, 1, 2_147_483_647);
  const archive = body.archived === true;
  if (body.archived !== undefined && typeof body.archived !== 'boolean') invalid('アーカイブの指定を確認してください。');
  const input = archive ? null : templateInput(body);
  const action = archive ? 'reply_template.archive' : 'reply_template.update';
  const commandInput = [id, version, input];
  const replay = await replayed(ctx, action, commandInput);
  if (replay) return json({ ...replay, template: archive ? null : await readTemplate(ctx, id) });
  const current = await statement(ctx, `SELECT rt.version, CASE WHEN ${editable} THEN 1 ELSE 0 END AS can_edit,
      CASE WHEN ${readable} THEN 1 ELSE 0 END AS can_read
    FROM reply_templates rt JOIN users u ON ${activeActor} WHERE rt.id = ? AND rt.active = 1`,
  ctx.actor.id, id).first<{ version: number; can_edit: number; can_read: number }>();
  if (!current || !current.can_read) missing();
  if (!current.can_edit) forbidden();
  if (current.version !== version) conflict();
  if (input) await checkArticle(ctx, input);
  const result = await commit(ctx, {
    action, target: id, input: commandInput,
    gate: `SELECT 1 FROM reply_templates rt JOIN users u ON ${activeActor}
      WHERE rt.id = ? AND rt.version = ? AND ${editable}`,
    gateArgs: [ctx.actor.id, id, version],
    detail: "json_object('fromVersion',?)",
    detailArgs: [version],
    write: (event, now) => [input
      ? statement(ctx, `UPDATE reply_templates SET title = ?,body = ?,next_status = ?,article_id = ?,
          article_version = ?,version = version + 1,updated_by = ?,updated_at = ?
          WHERE id = ? AND ${committed}`, input.title, input.body, input.nextStatus, input.articleId,
        input.articleVersion, ctx.actor.id, now, id, event)
      : statement(ctx, `UPDATE reply_templates SET active = 0,version = version + 1,updated_by = ?,updated_at = ?
          WHERE id = ? AND ${committed}`, ctx.actor.id, now, id, event)],
  });
  return json({ ...result, template: archive ? null : await readTemplate(ctx, id) });
}

async function readTemplate(ctx: Context, id: string) {
  const row = await statement(ctx, `SELECT ${templateColumns}, CASE WHEN ${editable} THEN 1 ELSE 0 END AS can_edit
    ${templateFrom} WHERE rt.id = ? AND ${readable}`, ctx.actor.id, id).first<TemplateRow>();
  return row ? templateView(row) : null;
}

/** GET /reply-templates/:id */
export async function replyTemplateRead(ctx: Context, id: string) {
  requireStaff(ctx);
  const template = await readTemplate(ctx, id);
  if (!template) missing();
  return json({ template });
}

/**
 * GET /reply-templates/:id/insert?ticketId=&visibility= — what the reply box
 * needs to insert a template into a ticket the actor handles: the text, the
 * values of its variables, and the article version it cites with the reason
 * it cannot be cited here, if any. Nothing is written.
 */
export async function replyTemplateInsert(ctx: Context, id: string, url: URL) {
  requireStaff(ctx);
  const ticketId = field(url.searchParams.get('ticketId'), 'チケット', 80);
  const visibility = url.searchParams.get('visibility') === 'private' ? 'private' : 'public';
  const template = await readTemplate(ctx, id);
  if (!template) missing();
  const ticket = await statement(ctx, `SELECT t.id,t.number,t.kind,requester.name AS requester,
      assignee.name AS assignee
    FROM tickets t JOIN users u ON ${activeActor}
    JOIN users requester ON requester.id = t.requester_id
    LEFT JOIN users assignee ON assignee.id = t.assignee_id
    WHERE t.id = ? AND ${visibleTicket} AND ${staffTicket}`, ctx.actor.id, ticketId)
    .first<{ id: string; number: number; kind: string; requester: string; assignee: string | null }>();
  if (!ticket) missing();
  let dueAt: string | null = null;
  try {
    const sla = await readTicketSla(ctx, ticketId);
    dueAt = sla.resolution?.dueAt ?? null;
  } catch {
    dueAt = null;
  }
  let citation: { articleId: string; version: number; title: string | null } | null = null;
  let citationProblem: string | null = null;
  if (template.article) {
    const article = await statement(ctx, `SELECT a.published_version, v.title,
        CASE WHEN ${visibleArticle} THEN 1 ELSE 0 END AS actor_can_read,
        CASE WHEN v.visibility = 'company'
          OR (v.visibility = 'department' AND v.department = requester.department)
          OR (v.visibility = 'staff' AND requester.role IN ('agent','admin'))
          OR requester.role = 'admin' THEN 1 ELSE 0 END AS requester_can_read
      FROM articles a JOIN article_versions v ON v.article_id = a.id AND v.version = ?
      JOIN users u ON ${activeActor}
      JOIN tickets t ON t.id = ? JOIN users requester ON requester.id = t.requester_id
      WHERE a.id = ?`, template.article.version, ctx.actor.id, ticketId, template.article.id)
      .first<{ published_version: number | null; title: string; actor_can_read: number; requester_can_read: number }>();
    if (!article || !article.actor_can_read) {
      citationProblem = 'unreadable';
    } else if (article.published_version === null) {
      citationProblem = 'withdrawn';
    } else if (article.published_version !== template.article.version) {
      citationProblem = 'superseded';
    } else if (visibility === 'public' && !article.requester_can_read) {
      citationProblem = 'requester';
    } else {
      citation = { articleId: template.article.id, version: template.article.version ?? 0, title: article.title };
    }
  }
  return json({
    template: { id: template.id, title: template.title, body: template.body, nextStatus: template.nextStatus },
    values: {
      requester: ticket.requester,
      number: ticket.number,
      kind: ticket.kind,
      assignee: ticket.assignee,
      dueAt,
    },
    citation,
    citationProblem,
  });
}

/**
 * GET /reply-templates/stale (administrators): group and global templates
 * not used for staleDays days. Personal templates are their owner's own and
 * are not listed.
 */
export async function replyTemplateStale(ctx: Context) {
  if (ctx.actor.role !== 'admin') forbidden();
  const since = new Date(Date.now() - staleDays * 86_400_000).toISOString();
  const rows = await statement(ctx, `SELECT ${templateColumns}, 1 AS can_edit ${templateFrom}
    WHERE rt.active = 1 AND rt.scope IN ('group','global') AND u.role = 'admin'
      AND COALESCE((SELECT max(x.used_at) FROM reply_template_uses x WHERE x.template_id = rt.id), rt.created_at) < ?
    ORDER BY COALESCE((SELECT max(x.used_at) FROM reply_template_uses x WHERE x.template_id = rt.id), rt.created_at), rt.title
    LIMIT ${listLimit}`, ctx.actor.id, since).all<TemplateRow>();
  return json({ templates: rows.results.map(templateView), staleDays, since });
}

/**
 * The statement that counts a reply sent from a template, for the reply's
 * batch. It writes only when the reply committed and the template is still
 * readable by the sender.
 */
export function templateUseStatement(ctx: Context, input: {
  event: string; now: string; templateId: string; ticketId: string;
}) {
  return statement(ctx, `INSERT INTO reply_template_uses(reply_id,template_id,user_id,ticket_id,used_at)
    SELECT ?,rt.id,u.id,?,? FROM reply_templates rt JOIN users u ON ${activeActor}
    WHERE rt.id = ? AND ${readable} AND ${committed}
      AND EXISTS (SELECT 1 FROM replies r WHERE r.id = ?)`,
  input.event, input.ticketId, input.now, ctx.actor.id, input.templateId, input.event, input.event);
}

/** Whether the actor can send from a template (checked before the write). */
export async function templateReadable(ctx: Context, id: string) {
  return Boolean(await statement(ctx, `SELECT 1 FROM reply_templates rt JOIN users u ON ${activeActor}
    WHERE rt.id = ? AND ${readable}`, ctx.actor.id, id).first());
}

export const replyTemplateIdPattern = /^[0-9a-f-]{36}$/;

export function replyTemplateRoute(ctx: Context, url: URL, path: string[]): Promise<Response> | undefined {
  const method = ctx.request.method;
  const [, part, action] = path;
  if (path.length === 1 && method === 'GET') return replyTemplateList(ctx, url);
  if (path.length === 1 && method === 'POST') return replyTemplateCreate(ctx);
  if (path.length === 2 && part === 'stale' && method === 'GET') return replyTemplateStale(ctx);
  if (!part || !replyTemplateIdPattern.test(part)) return undefined;
  if (path.length === 2 && method === 'GET') return replyTemplateRead(ctx, part);
  if (path.length === 2 && method === 'PATCH') return replyTemplateUpdate(ctx, part);
  if (path.length === 3 && action === 'insert' && method === 'GET') return replyTemplateInsert(ctx, part, url);
  return undefined;
}
