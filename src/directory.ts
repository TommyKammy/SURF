import { viewerClients } from './case-viewers.js';
import { ticketParticipant } from './company.js';
import { cookieHeader } from './cookies.js';
import { syncCookieName } from './oidc.js';
import { catalogRevisionCarryStatement, prepareCatalogRevisionCarry } from './catalog-revision-carry.js';
import { choice, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import { noteWrite } from './audit-notes.js';
import { commit, committed, replayed, rows, statement, type Context } from './store.js';
import {
  describeUserIdentity, identityInput, resolveUserIdentity, scimUsersTableExists,
  userIdentityStatus, userManagedByScim,
} from './user-identity.js';

export const directoryId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const roles = ['requester', 'agent', 'admin'] as const;
const languages = ['ja', 'en'] as const;
type Row = Record<string, unknown>;

function requireAdmin(ctx: Context) {
  if (ctx.actor.role !== 'admin') forbidden();
}

function targetId(value: string) {
  if (!directoryId.test(value)) missing();
  return value;
}

function email(value: unknown) {
  const text = field(value, 'メールアドレス', 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) invalid('メールアドレスの形式を確認してください。');
  return text;
}

function optionalText(value: unknown, label: string, max: number) {
  if (value === undefined || value === null || value === '') return null;
  return field(value, label, max);
}

function booleanValue(value: unknown, label: string) {
  if (value === true || value === 1 || value === 'true' || value === 'active' || value === '有効') return true;
  if (value === false || value === 0 || value === 'false' || value === 'inactive' || value === '無効') return false;
  return invalid(`${label}を確認してください。`);
}

function statusFilter(value: string) {
  if (['active', 'true', '1', '有効'].includes(value)) return 1;
  if (['inactive', 'false', '0', '無効', 'disabled'].includes(value)) return 0;
  return invalid('状態を確認してください。');
}

function versionInput(value: unknown) {
  return value === undefined ? null : integer(value, 1, 2_147_483_647);
}

function idList(value: unknown, label: string) {
  if (!Array.isArray(value)) return invalid(`${label}を確認してください。`);
  if (value.length > 50) return invalid(`${label}は最大50件です。`);
  const ids = [...new Set(value.map((entry) => field(entry, label, 80)))];
  return ids;
}

function alias(body: Record<string, unknown>, keys: string[]) {
  let found: unknown;
  let present = false;
  for (const key of keys) {
    if (body[key] === undefined) continue;
    if (present && JSON.stringify(found) !== JSON.stringify(body[key])) invalid('同じ項目に異なる値が指定されています。');
    found = body[key];
    present = true;
  }
  return { present, value: found };
}

function requestImpact(target: string) {
  // Every unfinished route step matters, not only the currently pinned one. A
  // future named approver must be included before the request reaches that
  // stage, while request-level handover rows keep already delegated stages on
  // their newest effective successor.
  return `((r.state = 'manager' AND r.manager_id = ${target})
    OR (r.state = 'owner' AND r.owner_id = ${target})
    OR (r.state = 'returned' AND (r.manager_id = ${target} OR r.owner_id = ${target}))
    OR (r.route_json IS NOT NULL AND r.state IN ('manager','owner','returned') AND EXISTS (
      SELECT 1 FROM json_each(r.route_json,'$.steps') j
      WHERE (r.state = 'returned' OR CAST(j.key AS INTEGER) >= COALESCE(r.step_index,0))
        AND COALESCE((
          SELECT h.successor_id FROM catalog_approver_handovers h
          WHERE h.request_id = r.id AND h.content_version = r.content_version
            AND h.step_index = CAST(j.key AS INTEGER)
            AND h.old_user_id = json_extract(j.value,'$.approver_id')
          ORDER BY h.occurred_at DESC,h.rowid DESC LIMIT 1
        ), json_extract(j.value,'$.approver_id')) = ${target}
    )))`;
}

function handoverConflict(oldId: string, successorId: string) {
  return {
    sql: `SELECT 1 FROM catalog_requests r
      WHERE r.state IN ('manager','owner','returned')
      AND (r.manager_id = ? OR r.owner_id = ?)
      AND (
        (CASE WHEN r.manager_id = ? THEN ? ELSE r.manager_id END) = r.requester_id
        OR (CASE WHEN r.owner_id = ? THEN ? ELSE r.owner_id END) = r.requester_id
        OR (CASE WHEN r.manager_id = ? THEN ? ELSE r.manager_id END) =
           (CASE WHEN r.owner_id = ? THEN ? ELSE r.owner_id END)
      )`,
    args: [oldId, oldId, oldId, successorId, oldId, successorId,
      oldId, successorId, oldId, successorId],
  };
}

function databaseError(err: unknown, code: string) {
  return err instanceof Error && err.message.includes(code);
}

function parsedArray(value: unknown): Row[] {  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function fixedStepApprovers(source: unknown): string[] | null {
  if (typeof source !== 'string') return null;
  try {
    const parsed = JSON.parse(source) as { steps?: unknown };
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.steps)) return null;
    return (parsed.steps as unknown[])
      .filter((step): step is { kind: string; approver_id: string } =>
        Boolean(step) && typeof step === 'object' &&
        (step as { kind?: unknown }).kind === 'fixed' &&
        typeof (step as { approver_id?: unknown }).approver_id === 'string')
      .map((step) => step.approver_id);
  } catch {
    return null;
  }
}

function userHandoverResolver(source: Row[]) {
  const latest = new Map<string, string>();
  // Rows are read in occurrence order, so the newest direct successor wins.
  for (const row of source) latest.set(String(row.old_user_id), String(row.successor_id));
  return (id: string) => {
    let current = id;
    const seen = new Set([current]);
    for (let depth = 0; depth < 10; depth += 1) {
      const next = latest.get(current);
      if (!next || seen.has(next)) break;
      current = next;
      seen.add(current);
    }
    return current;
  };
}

function mapGroupRefs(value: unknown) {
  return parsedArray(value).map((group) => ({ id: String(group.id), name: String(group.name) }));
}

function mapUser(row: Row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    department: row.department,
    job_title: row.job_title,
    role: row.role,
    active: Number(row.active) === 1,
    manager_id: row.manager_id,
    manager_name: row.manager_name ?? null,
    language: row.language,
    version: row.version,
    authz_version: Number(row.authz_version ?? 1),
    updated_at: row.updated_at,
    groups: mapGroupRefs(row.groups_json),
  };
}

function mapGroup(row: Row) {
  return {
    id: row.id,
    name: row.name,
    active: Number(row.active) === 1,
    successor_id: row.successor_id ?? null,
    version: row.version,
    member_count: Number(row.member_count ?? 0),
    open_ticket_count: Number(row.open_ticket_count ?? 0),
    members: parsedArray(row.members_json).map((member) => ({
      id: member.id, name: member.name, email: member.email, department: member.department,
      role: member.role, active: Number(member.active) === 1,
    })),
  };
}

function mapDepartment(row: Row) {
  return {
    id: row.id,
    name: row.title,
    title: row.title,
    parent_id: row.parent_id ?? null,
    parent_name: row.parent_name ?? null,
    head_user_id: row.head_user_id ?? null,
    head_name: row.head_name ?? null,
    member_count: Number(row.member_count ?? 0),
    children_count: Number(row.children_count ?? 0),
    version: row.version,
  };
}

const userSelect = (withAssets = false) => `SELECT u.id,u.issuer,u.subject,u.name,u.email,u.department,u.job_title,u.role,u.active,
  ${withAssets ? '(SELECT count(*) FROM assets a WHERE a.assigned_user_id = u.id) AS asset_count,' : ''}
  u.manager_id,u.language,u.version,u.updated_at,u.authz_version,m.name AS manager_name,
  (SELECT COALESCE(json_group_array(json_object('id',g.id,'name',g.name)),'[]')
    FROM memberships mb JOIN support_groups g ON g.id = mb.group_id
    WHERE mb.user_id = u.id) AS groups_json
  FROM users u LEFT JOIN users m ON m.id = u.manager_id`;

async function userRecord(ctx: Context, id: string) {
  return statement(ctx, `${userSelect()} WHERE u.id = ? AND u.id NOT IN ('surf-assist','system-scheduler')`, id).first<Row>();
}

async function userGroups(ctx: Context, id: string) {
  return rows<Row>(statement(ctx, `SELECT g.id,g.name,g.active FROM memberships mb
    JOIN support_groups g ON g.id = mb.group_id WHERE mb.user_id = ? ORDER BY g.name`, id));
}

function hasCookie(request: Request, name: string, value: string) {
  const header = request.headers.get('cookie');
  if (!header) return false;
  return header.split(';').some((part) => {
    const index = part.indexOf('=');
    return index >= 0 && part.slice(0, index).trim() === name && part.slice(index + 1).trim() === value;
  });
}

export async function meRead(ctx: Context) {
  const { company } = ctx;
  const row = await userRecord(ctx, ctx.actor.id);
  if (!row) missing();
  const clients=company ? viewerClients(company,ctx.actor.id).map(g=>g.client) : [];
  const authMethod = company?.oidc
    ? (await statement(ctx, 'SELECT 1 FROM surf_oidc_sessions WHERE token = ?', ctx.session).first() ? 'oidc' : 'local')
    : undefined;
  const body = { user: { ...mapUser(row), ...(clients.length?{case_viewers:clients}:{}),
    ...(authMethod ? { auth_method: authMethod } : {}), ...(company ? {
    company:company.id, approval_only:company.approvers.includes(ctx.actor.id),
    ...(ctx.actor.role==='requester' && company.requestDrafts?.some(p=>p.recipients.some(r=>
      r.userId===ctx.actor.id && r.department===ctx.actor.department)) ? {request_drafts:true} : {}),
    ...(company.intake && company.proposals!=='off' && ctx.actor.role!=='requester'
      && !company.approvers.includes(ctx.actor.id) ? {incident_proposals:true} : {}),
    ...(company.intake ? { incident_intake:true } : {}),
  } : {}) } };
  if (!company?.oidc || authMethod !== 'oidc' || !hasCookie(ctx.request, syncCookieName(company.id), '1')) {
    return json(body);
  }
  const response = json({ session_changed: true, ...body });
  response.headers.append('set-cookie', cookieHeader({
    name: syncCookieName(company.id), value: '', path: '/', sameSite: 'Strict', maxAge: 0,
  }));
  return response;
}

export async function meUpdate(ctx: Context) {
  const body = await jsonInput(ctx.request, ['version', 'name', 'email', 'job_title', 'jobTitle', 'job', 'language']);
  return updateSelf(ctx, body, ['name', 'email', 'job_title', 'language']);
}

export async function meProfile(ctx: Context) {
  const body = await jsonInput(ctx.request, ['version', 'name', 'email', 'job_title', 'jobTitle', 'job']);
  return updateSelf(ctx, body, ['name', 'email', 'job_title']);
}

export async function meLanguage(ctx: Context) {
  const body = await jsonInput(ctx.request, ['version', 'language']);
  return updateSelf(ctx, body, ['language']);
}

async function updateSelf(ctx: Context, body: Record<string, unknown>, allowed: string[]) {
  const current = await userRecord(ctx, ctx.actor.id);
  if (!current) missing();
  const changes: Row = {};
  if (allowed.includes('name') && body.name !== undefined) changes.name = field(body.name, '氏名', 80);
  if (allowed.includes('email') && body.email !== undefined) changes.email = email(body.email);
  const job = alias(body, ['job_title', 'jobTitle', 'job']);
  if (allowed.includes('job_title') && job.present) changes.job_title = optionalText(job.value, '役職', 80);
  if (allowed.includes('language') && body.language !== undefined) changes.language = choice(body.language, languages);
  if (!Object.keys(changes).length) invalid('変更する項目を指定してください。');
  const version = versionInput(body.version);
  const action = allowed.length === 1 && allowed[0] === 'language' ? 'language.update' : 'profile.update';
  const input = [ctx.actor.id, changes.name ?? null, changes.email ?? null,
    changes.job_title ?? null, changes.language ?? null];
  const prior = await replayed(ctx, action, input);
  if (prior) {
    const row = await userRecord(ctx, ctx.actor.id);
    return json({ ...prior, user: row ? mapUser(row) : null });
  }
  const nextEmail = String(changes.email ?? current.email ?? '');
  if (changes.email !== undefined && nextEmail.toLowerCase() !== String(current.email ?? '').toLowerCase()) {
    const duplicate = await statement(ctx, `SELECT 1 FROM users WHERE id != ? AND lower(email) = lower(?)`,
      ctx.actor.id, nextEmail).first();
    if (duplicate) throw new HttpError(409, 'EMAIL_TAKEN', 'このメールアドレスは登録済みです。');
  }
  const now = new Date().toISOString();
  const after = {
    name: String(changes.name ?? current.name ?? ''),
    email: nextEmail,
    job_title: changes.job_title !== undefined
      ? (changes.job_title === null ? null : String(changes.job_title))
      : (current.job_title === null ? null : String(current.job_title ?? '')),
    language: String(changes.language ?? current.language ?? 'ja'),
  };
  const changedFields = [
    ['name', current.name, after.name],
    ['email', current.email, after.email],
    ['job_title', current.job_title, after.job_title],
  ].filter(([, before, now]) => before !== now).map(([key]) => String(key));
  const result = await commit(ctx, {
    action, target: ctx.actor.id,
    input,
    gate: `SELECT 1 FROM users u WHERE u.id = ? AND u.active = 1
      ${version === null ? '' : 'AND u.version = ?'}
      ${changes.email === undefined ? '' : 'AND NOT EXISTS (SELECT 1 FROM users x WHERE x.id != u.id AND lower(x.email) = lower(?))'}`,
    gateArgs: [ctx.actor.id, ...(version === null ? [] : [version]),
      ...(changes.email === undefined ? [] : [nextEmail])],
    detail: '?',
    detailArgs: [JSON.stringify({
      before: { language: current.language },
      after: { language: after.language },
      ...(changedFields.length ? { changedFields } : {}),
    })],
    write: (event) => [statement(ctx, `UPDATE users SET name = ?,email = ?,job_title = ?,language = ?,
      updated_at = ?,version = version + 1 WHERE id = ? AND ${committed}`,
    after.name, after.email, after.job_title, after.language, now, ctx.actor.id, event)],
  });
  const row = await userRecord(ctx, ctx.actor.id);
  return json({ ...result, user: row ? mapUser(row) : null });
}

export async function localAccounts(db: D1DatabaseSession) {
  const result = await db.prepare(`SELECT id,name,role,department FROM users
    WHERE issuer = 'urn:surf:local' AND active = 1 ORDER BY name`).all();
  return json({ accounts: result.results });
}

async function userImpactData(ctx: Context, id: string) {
  const [pending, tickets, published, reports, heads, memberships, counts] = await ctx.db.batch<Row>([
    statement(ctx, `SELECT r.id,r.item_id,v.title,r.state,r.content_version,r.updated_at,
      r.manager_id,r.owner_id,r.requester_id,requester.name AS requester_name,
      CASE WHEN r.state = 'manager' OR r.manager_id = ? THEN 'manager' ELSE 'owner' END AS step
      FROM catalog_requests r
      JOIN catalog_revisions v ON v.item_id = r.item_id AND v.revision = r.catalog_revision
      JOIN users requester ON requester.id = r.requester_id
      WHERE ${requestImpact('?')}
      ORDER BY r.updated_at DESC,r.id LIMIT 101`, id, id, id, id, id, id),
    statement(ctx, `SELECT t.id,t.number,t.title,t.status,t.group_id,g.name AS group_name
      FROM tickets t JOIN support_groups g ON g.id = t.group_id
      WHERE t.assignee_id = ? AND t.status IN ('open','pending')
      ORDER BY t.updated_at DESC,t.number DESC LIMIT 101`, id),
    // Read every current publication; the handover chain is resolved below so
    // an earlier kind:fixed stage and a successor of an earlier handover are
    // both counted. Legacy rows without workflow_json still use catalog_owners.
    statement(ctx, `SELECT i.item_id,v.title,i.current_revision AS revision,o.approver_id,v.workflow_json
      FROM catalog_items i
      JOIN catalog_revisions v ON v.item_id = i.item_id AND v.revision = i.current_revision
      LEFT JOIN catalog_owners o ON o.item_id = i.item_id
      ORDER BY v.title`),
    statement(ctx, `SELECT id,name,department FROM users WHERE manager_id = ? AND id != ? AND active = 1
      ORDER BY name LIMIT 101`, id, id),
    statement(ctx, `SELECT id,title AS name FROM departments WHERE head_user_id = ? ORDER BY title`, id),
    statement(ctx, `SELECT g.id,g.name,g.active FROM memberships mb JOIN support_groups g ON g.id = mb.group_id
      WHERE mb.user_id = ? ORDER BY g.name`, id),
    statement(ctx, `SELECT
      (SELECT count(*) FROM catalog_requests r WHERE ${requestImpact('?')}) AS pending,
      (SELECT count(*) FROM tickets WHERE assignee_id = ? AND status IN ('open','pending')) AS tickets,
      (SELECT count(*) FROM users WHERE manager_id = ? AND id != ? AND active = 1) AS reports,
      (SELECT count(*) FROM departments WHERE head_user_id = ?) AS heads,
      (SELECT count(*) FROM memberships WHERE user_id = ?) AS memberships`,
    id, id, id, id, id, id, id, id, id, id),
  ]);
  const handovers = userHandoverResolver(await rows<Row>(statement(ctx,
    `SELECT old_user_id,successor_id FROM catalog_user_handovers ORDER BY occurred_at,rowid`)));
  const pendingItems = pending.results;
  const ticketItems = tickets.results;
  const publishedMatches = published.results.filter((row) => {
    if (String(row.approver_id ?? '') === id) return true;
    const approvers = fixedStepApprovers(row.workflow_json);
    if (!approvers) return false;
    return approvers.some((approver) => handovers(approver) === id);
  });
  const publishedItems = publishedMatches.slice(0, 101).map((row) => ({
    item_id: row.item_id, title: row.title, revision: row.revision,
  }));
  const reportItems = reports.results;
  const headItems = heads.results;
  const membershipItems = memberships.results.map((membership) => ({
    ...membership, active: Number(membership.active) === 1,
  }));
  const trueCount = (key: string, items: Row[]) => Number(counts.results[0]?.[key] ?? items.length);
  const pendingCount = trueCount('pending', pendingItems);
  const ticketCount = trueCount('tickets', ticketItems);
  const publishedCount = publishedMatches.length;
  const reportCount = trueCount('reports', reportItems);
  const headCount = trueCount('heads', headItems);
  const membershipCount = trueCount('memberships', membershipItems);
  const total = pendingCount + ticketCount + publishedCount + reportCount + headCount;
  return {
    pending_approvals: { count: pendingCount, items: pendingItems },
    unfinished_tickets: { count: ticketCount, items: ticketItems },
    published_items: { count: publishedCount, items: publishedItems },
    direct_reports: { count: reportCount, items: reportItems },
    department_heads: { count: headCount, items: headItems },
    memberships: { count: membershipCount, items: membershipItems },
    total,
    successor_required: total > 0,
  };
}

export async function userImpact(ctx: Context, id: string) {
  requireAdmin(ctx);
  id = targetId(id);
  if (id === 'system-scheduler') missing();
  if (!await userRecord(ctx, id)) missing();
  return json({ user_id: id, impact: await userImpactData(ctx, id) });
}

export async function userList(ctx: Context, url: URL) {
  requireAdmin(ctx);
  const q = field(url.searchParams.get('q') ?? '', '検索語', 80, 0);
  const department = url.searchParams.get('department');
  const role = url.searchParams.get('role');
  const status = url.searchParams.get('status');
  const active = status === null || status === '' ? null : statusFilter(status);
  const selectedRole = role === null || role === '' ? null : choice(role, roles);
  const selectedDepartment = department === null || department === '' ? null : field(department, '部署', 80);
  const result = await rows<Row>(statement(ctx, `${userSelect(true)}
    JOIN users viewer ON viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1
    WHERE u.id NOT IN ('surf-assist','system-scheduler') AND (? IS NULL OR u.active = ?) AND (? IS NULL OR u.role = ?)
    AND (? IS NULL OR u.department = ?)
    AND (instr(lower(u.name),lower(?)) > 0 OR instr(lower(COALESCE(u.email,'')),lower(?)) > 0 OR ? = '')
    ORDER BY u.active DESC,u.name LIMIT 101`,
  ctx.actor.id, active, active, selectedRole, selectedRole,
  selectedDepartment, selectedDepartment, q, q, q));
  const users = result.slice(0, 100).map(row => ({ ...mapUser(row), asset_count: row.asset_count }));
  const sync=ctx.company?.mode === 'demo' && ctx.company.entraLinks && Object.keys(ctx.company.entraLinks).length
    ? await statement(ctx,'SELECT COALESCE(MAX(revision),0) AS revision FROM surf_entra_runs').first<{revision:number}>() : null;
  return json({ users, items: users, truncated: result.length > 100,
    ...(sync ? {entra:{company:ctx.company!.id,revision:sync.revision}} : {}),
    ...(ctx.company?.oidc ? { oidc: { input: identityInput(ctx.company.oidc) } } : {}) });
}

export async function userRead(ctx: Context, id: string) {
  requireAdmin(ctx);
  id = targetId(id);
  if (id === 'system-scheduler') missing();
  const record = await userRecord(ctx, id);
  if (!record) missing();
  const [groups, impact, history, assets] = await Promise.all([
    userGroups(ctx, id),
    userImpactData(ctx, id),
    rows<Row>(statement(ctx, `SELECT a.request_id,v.title,a.step,a.decision,a.reason,a.content_version,
      a.decided_at,requester.name AS requester_name,a.actor_id FROM catalog_approvals a
      JOIN catalog_requests r ON r.id = a.request_id
      JOIN catalog_revisions v ON v.item_id = r.item_id AND v.revision = r.catalog_revision
      JOIN users requester ON requester.id = r.requester_id
      WHERE a.actor_id = ?
      UNION ALL
      SELECT s.request_id,v.title,
        CASE WHEN s.step_index = 0 AND s.step_kind = 'manager' THEN 'manager' ELSE 'owner' END,
        s.decision,s.reason,s.content_version,s.decided_at,requester.name,s.actor_id
      FROM catalog_request_steps s
      JOIN catalog_requests r ON r.id = s.request_id
      JOIN catalog_revisions v ON v.item_id = r.item_id AND v.revision = r.catalog_revision
      JOIN users requester ON requester.id = r.requester_id
      WHERE s.actor_id = ? OR s.delegated_from = ?
      ORDER BY decided_at DESC LIMIT 100`, id, id, id)),
    // Match the asset register's order. Only the administration view needs these fields.
    rows<Row>(statement(ctx, `SELECT a.id,a.asset_tag,a.name,a.status,a.version,g.name AS group_name,
        g.active AS group_active,count(*) OVER () AS total
      FROM assets a JOIN support_groups g ON g.id = a.group_id
      JOIN users viewer ON viewer.id = ? AND viewer.active = 1 AND viewer.role = 'admin'
      WHERE a.assigned_user_id = ? ORDER BY a.updated_at DESC,a.asset_tag LIMIT 10`, ctx.actor.id, id)),
  ]);
  const user = mapUser(record);
  const identity = ctx.company?.oidc && ctx.actor.role === 'admin'
    ? await describeUserIdentity(ctx.db, ctx.company, record, ctx.actor.id)
    : null;
  return json({
    user,
    groups: groups.map((group) => ({ id: group.id, name: group.name, active: Number(group.active) === 1 })),
    managed_groups: user.active && user.role !== 'requester'
      ? groups.filter((group) => Number(group.active) === 1).map((group) => ({ id: group.id, name: group.name }))
      : [],
    impact,
    pending_approvals: impact.pending_approvals.items,
    approval_history: history,
    asset_count: assets[0]?.total ?? 0,
    assets: assets.map(({ total, ...asset }) => asset),
    ...(identity ? { identity } : {}),
  });
}

async function departmentTitle(ctx: Context, value: unknown) {
  const title = field(value, '部署', 80);
  const row = await statement(ctx, `SELECT title FROM departments WHERE lower(title) = lower(?)`, title)
    .first<{ title: string }>();
  return { title: row?.title ?? title, create: !row };
}

async function departmentTitleById(ctx: Context, value: unknown) {
  const id = field(value, '部署', 80);
  const row = await statement(ctx, `SELECT title FROM departments WHERE id = ?`, id).first<{ title: string }>();
  if (!row) return invalid('部署を確認してください。');
  return { title: row.title, create: false };
}

function ensureDepartment(ctx: Context, event: string, now: string, title: string) {
  return statement(ctx, `INSERT INTO departments(id,title,parent_id,head_user_id,version,created_at,updated_at)
    SELECT ?,?,NULL,NULL,1,?,? WHERE ${committed}
    AND NOT EXISTS (SELECT 1 FROM departments WHERE lower(title) = lower(?))`,
  crypto.randomUUID(), title, now, now, event, title);
}

async function managerRecord(ctx: Context, value: unknown, self: string) {
  const id = field(value, '上長', 80);
  if (id === self) invalid('上長に本人は指定できません。');
  const row = await statement(ctx, `SELECT id,name,role,active FROM users WHERE id = ?`, id).first<Row>();
  if (!row) invalid('上長を確認してください。');
  if (Number(row.active) !== 1 || !['agent', 'admin'].includes(String(row.role))) {
    invalid('上長は有効なエージェントまたは管理者を指定してください。');
  }
  return row;
}

async function groupStates(ctx: Context, ids: string[]) {
  if (!ids.length) return new Map<string, Row>();
  const placeholders = ids.map(() => '?').join(',');
  const result = await rows<Row>(statement(ctx, `SELECT id,name,active FROM support_groups WHERE id IN (${placeholders})`, ...ids));
  const found = new Map(result.map((row) => [String(row.id), row]));
  for (const id of ids) {
    if (!found.has(id)) invalid('グループを確認してください。');
  }
  return found;
}

async function activeGroupStates(ctx: Context, ids: string[]) {
  const found = await groupStates(ctx, ids);
  for (const id of ids) {
    if (Number(found.get(id)?.active) !== 1) {
      throw new HttpError(409, 'GROUP_INACTIVE', '無効なグループは指定できません。');
    }
  }
  return found;
}

async function activeUserStates(ctx: Context, ids: string[], allowed: Set<string>) {
  if (!ids.length) return new Map<string, Row>();
  const placeholders = ids.map(() => '?').join(',');
  const result = await rows<Row>(statement(ctx, `SELECT id,name,active FROM users WHERE id IN (${placeholders})`, ...ids));
  const found = new Map(result.map((row) => [String(row.id), row]));
  for (const id of ids) {
    const row = found.get(id);
    if (!row) invalid('ユーザーを確認してください。');
    if (Number(row.active) !== 1 && !allowed.has(id)) invalid('無効なユーザーは追加できません。');
  }
  return found;
}

function userBodyGroups(body: Record<string, unknown>) {
  const groupIds = alias(body, ['group_ids', 'groupIds']);
  return groupIds;
}

export async function userCreate(ctx: Context) {
  requireAdmin(ctx);
  const body = await jsonInput(ctx.request, ['name', 'title', 'email', 'department', 'department_id', 'job_title', 'jobTitle',
    'job', 'role', 'manager_id', 'managerId', 'manager', 'active', 'status', 'group_ids', 'groupIds', 'external_id']);
  const nameInput = alias(body, ['name', 'title']);
  if (!nameInput.present) invalid('氏名を入力してください。');
  const name = field(nameInput.value, '氏名', 80);
  const mail = email(body.email);
  const role = body.role === undefined ? 'requester' : choice(body.role, roles);
  const activeInput = alias(body, ['active', 'status']);
  const active = activeInput.present ? booleanValue(activeInput.value, '状態') : true;
  const job = alias(body, ['job_title', 'jobTitle', 'job']);
  const jobTitle = job.present ? optionalText(job.value, '役職', 80) : null;
  const managerInput = alias(body, ['manager_id', 'managerId', 'manager']);
  const managerValue = managerInput.present && managerInput.value !== null && managerInput.value !== ''
    ? field(managerInput.value, '上長', 80) : null;
  const departmentField = alias(body, ['department', 'department_id']);
  let department: { title: string; create: boolean } | null = null;
  if (departmentField.present && departmentField.value !== null && departmentField.value !== '') {
    department = body.department_id === undefined
      ? await departmentTitle(ctx, departmentField.value)
      : await departmentTitleById(ctx, departmentField.value);
  }
  const groupInput = userBodyGroups(body);
  const groupIds = groupInput.present ? idList(groupInput.value, 'グループ') : [];
  const departmentTitleValue = department?.title ?? null;
  const externalInput = body.external_id;
  const hasExternal = externalInput !== undefined && externalInput !== null && externalInput !== '';
  let resolvedIdentity: ReturnType<typeof resolveUserIdentity> | null = null;
  if (hasExternal) {
    if (!ctx.company?.oidc) {
      invalid('この会社では OIDC が設定されていないため、IdP の固有IDを指定できません。');
    }
    resolvedIdentity = resolveUserIdentity(ctx.company.oidc, externalInput);
  }
  const input = [name, mail, departmentTitleValue, jobTitle, role, active, managerValue, groupIds,
    ...(resolvedIdentity ? [resolvedIdentity.externalId] : [])];
  const legacyInput = (target: string) => [target, name, mail, departmentTitleValue, jobTitle, role, active,
    managerValue, groupIds, ...(resolvedIdentity ? [resolvedIdentity.externalId] : [])];
  const replay = async (receipt: Awaited<ReturnType<typeof replayed>>) => {
    const row = receipt ? await userRecord(ctx, receipt.targetId) : null;
    return json({ ...receipt, user: row ? mapUser(row) : null });
  };
  const prior = await replayed(ctx, 'user.create', input, legacyInput);
  if (prior) return replay(prior);
  let managerId: string | null = null;
  if (managerValue) managerId = String((await managerRecord(ctx, managerValue, '')).id);
  await activeGroupStates(ctx, groupIds);
  const duplicate = await statement(ctx, `SELECT 1 FROM users WHERE lower(email) = lower(?)`, mail).first();
  if (duplicate) {
    const late = await replayed(ctx, 'user.create', input, legacyInput);
    if (late) return replay(late);
    throw new HttpError(409, 'EMAIL_TAKEN', 'このメールアドレスは登録済みです。');
  }
  if (resolvedIdentity) {
    const taken = await statement(ctx, `SELECT 1 FROM users WHERE issuer = ? AND subject = ?`,
      resolvedIdentity.issuer, resolvedIdentity.subject).first();
    if (taken) {
      const late = await replayed(ctx, 'user.create', input, legacyInput);
      if (late) return replay(late);
      throw new HttpError(409, 'IDENTITY_TAKEN', 'この固有IDは別の利用者に設定されています。');
    }
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const detail = {
    after: { department: departmentTitleValue, role, active, manager_id: managerId, group_ids: groupIds,
      ...(resolvedIdentity ? { external_id: resolvedIdentity.externalId } : {}) },
    changedFields: ['name', 'email', ...(jobTitle !== null ? ['job_title'] : [])],
  };
  let result;
  try {
    result = await commit(ctx, {
      action: 'user.create', target: id,
      input,
      gate: `SELECT 1 FROM users viewer WHERE viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1
        AND NOT EXISTS (SELECT 1 FROM users x WHERE lower(x.email) = lower(?))
        ${resolvedIdentity ? 'AND NOT EXISTS (SELECT 1 FROM users x WHERE x.issuer = ? AND x.subject = ?)' : ''}`,
      gateArgs: [ctx.actor.id, mail,
        ...(resolvedIdentity ? [resolvedIdentity.issuer, resolvedIdentity.subject] : [])],
      detail: '?', detailArgs: [JSON.stringify(detail)],
      write: (event, at) => [
        ...(department?.create ? [ensureDepartment(ctx, event, at, department.title)] : []),
        statement(ctx, `INSERT INTO users(id,issuer,subject,name,role,department,active,email,job_title,
          manager_id,language,version,updated_at)
          SELECT ?,?,?,?,?,?,?,?,?,?, 'ja',1,? WHERE ${committed}`,
        id, resolvedIdentity?.issuer ?? 'urn:surf:local',
        resolvedIdentity?.subject ?? id, name, role, departmentTitleValue, active ? 1 : 0,
        mail, jobTitle, managerId, at, event),
        ...groupIds.map((groupId) => statement(ctx, `INSERT INTO memberships(user_id,group_id)
          SELECT ?,? WHERE ${committed}`, id, groupId, event)),
        ...groupIds.map((groupId) => statement(ctx, `UPDATE support_groups SET version = version + 1
          WHERE id = ? AND ${committed}`, groupId, event)),
      ],
    });
  } catch (err) {
    if (resolvedIdentity && String(err).includes('users.issuer')) {
      const late = await replayed(ctx, 'user.create', input, legacyInput);
      if (late) return replay(late);
      throw new HttpError(409, 'IDENTITY_TAKEN', 'この固有IDは別の利用者に設定されています。');
    }
    if (err instanceof HttpError && err.status === 409) {
      const late = await replayed(ctx, 'user.create', input, legacyInput);
      if (late) return replay(late);
    }
    throw err;
  }
  const row = await userRecord(ctx, result.targetId);
  return json({ ...result, user: row ? mapUser(row) : null }, result.replay ? 200 : 201);
}

function successors(ctx: Context, value: unknown) {
  const id = field(value, '引継ぎ先', 80);
  return id;
}

async function handoverUser(ctx: Context, oldId: string, successorId: string, oldManager: string | null) {
  if (successorId === oldId) throw new HttpError(409, 'HANDOVER_INVALID', '引継ぎ先に本人は指定できません。');
  const successor = await statement(ctx, `SELECT id,name,role,active,manager_id FROM users WHERE id = ?`, successorId)
    .first<Row>();
  if (!successor || Number(successor.active) !== 1 || !['agent', 'admin'].includes(String(successor.role))) {
    throw new HttpError(409, 'HANDOVER_INVALID', '引継ぎ先は有効なエージェントまたは管理者を指定してください。');
  }
  const conflict = handoverConflict(oldId, successorId);
  if (await statement(ctx, conflict.sql, ...conflict.args).first()) {
    throw new HttpError(409, 'HANDOVER_INVALID', '承認を独立して判断できる引継ぎ先を選んでください。');
  }
  return { successor, oldManager };
}

export async function userUpdate(ctx: Context, id: string) {
  requireAdmin(ctx);
  id = targetId(id);
  if (id === 'system-scheduler') missing();
  const body = await jsonInput(ctx.request, ['version', 'name', 'title', 'email', 'department', 'department_id',
    'job_title', 'jobTitle', 'job', 'role', 'manager_id', 'managerId', 'manager', 'active', 'status',
    'group_ids', 'groupIds', 'successor_id', 'successorId']);
  const current = await userRecord(ctx, id);
  if (!current) missing();
  const changes: Row = {};
  const nameInput = alias(body, ['name', 'title']);
  if (nameInput.present) changes.name = field(nameInput.value, '氏名', 80);
  if (body.email !== undefined) changes.email = email(body.email);
  const job = alias(body, ['job_title', 'jobTitle', 'job']);
  if (job.present) changes.job_title = optionalText(job.value, '役職', 80);
  if (body.role !== undefined) changes.role = choice(body.role, roles);
  const activeInput = alias(body, ['active', 'status']);
  if (activeInput.present) changes.active = booleanValue(activeInput.value, '状態') ? 1 : 0;
  const managerInput = alias(body, ['manager_id', 'managerId', 'manager']);
  const managerValue = managerInput.present && managerInput.value !== null && managerInput.value !== ''
    ? field(managerInput.value, '上長', 80) : null;
  const departmentField = alias(body, ['department', 'department_id']);
  let department: { title: string; create: boolean } | null = null;
  if (departmentField.present) {
    department = departmentField.value === null || departmentField.value === ''
      ? null
      : body.department_id === undefined
        ? await departmentTitle(ctx, departmentField.value)
        : await departmentTitleById(ctx, departmentField.value);
    changes.department = department?.title ?? null;
  }
  const groupInput = userBodyGroups(body);
  const currentGroups = (await userGroups(ctx, id)).map((group) => String(group.id));
  const nextGroups = groupInput.present ? idList(groupInput.value, 'グループ') : currentGroups;
  const nextActive = changes.active === undefined ? Number(current.active) === 1 : changes.active === 1;
  const effectiveGroups = nextActive ? nextGroups : [];
  const nextRole = String(changes.role ?? current.role);
  const nextEmail = String(changes.email ?? current.email ?? '');
  const successorInput = alias(body, ['successor_id', 'successorId']);
  const successorId = successorInput.present && successorInput.value !== null && successorInput.value !== ''
    ? successors(ctx, successorInput.value) : null;
  const version = versionInput(body.version);
  const input = [id, version, changes.name ?? null, changes.email ?? null, changes.department ?? null,
    changes.job_title ?? null, changes.role ?? null, changes.active ?? null, managerValue,
    groupInput.present ? nextGroups : null, successorId];
  const legacyInput = (target: string, detail: Record<string, unknown>) => {
    const after = detail.after as Record<string, unknown> | undefined;
    const groups = groupInput.present
      ? (nextActive ? nextGroups : [])
      : (Array.isArray(after?.group_ids)
        ? after.group_ids.map(String) : (nextActive ? currentGroups : []));
    return [target, version, changes.name ?? null, changes.email ?? null,
      changes.department ?? null, changes.job_title ?? null, changes.role ?? null, changes.active ?? null,
      managerValue, groups, successorId];
  };
  const replayResult = async (receipt: NonNullable<Awaited<ReturnType<typeof replayed>>>) => {
    const [row, impact] = await Promise.all([userRecord(ctx, id), userImpactData(ctx, id)]);
    return json({ ...receipt, user: row ? mapUser(row) : null, impact });
  };
  const prior = await replayed(ctx, 'user.update', input, legacyInput);
  if (prior) return replayResult(prior);
  if (String(current.issuer) === 'urn:surf:deleted') {
    throw new HttpError(409, 'USER_ERASED', '削除済みの利用者は変更・再有効化できません。');
  }
  if (managerInput.present) {
    changes.manager_id = managerValue === null ? null
      : String((await managerRecord(ctx, managerValue, id)).id);
  }
  const additions = effectiveGroups.filter((groupId) => !currentGroups.includes(groupId));
  await activeGroupStates(ctx, additions);
  if (changes.email !== undefined && nextEmail.toLowerCase() !== String(current.email ?? '').toLowerCase()) {
    const duplicate = await statement(ctx, `SELECT 1 FROM users WHERE id != ? AND lower(email) = lower(?)`, id, nextEmail).first();
    if (duplicate) {
      const late = await replayed(ctx, 'user.update', input, legacyInput);
      if (late) return replayResult(late);
      throw new HttpError(409, 'EMAIL_TAKEN', 'このメールアドレスは登録済みです。');
    }
  }
  const losingAdmin = Number(current.active) === 1 && String(current.role) === 'admin'
    && (!nextActive || nextRole !== 'admin');
  if (losingAdmin) {
    const remaining = await statement(ctx, `SELECT count(*) AS n FROM users WHERE id != ? AND active = 1 AND role = 'admin'`, id)
      .first<{ n: number }>();
    if (!remaining || remaining.n === 0) throw new HttpError(409, 'LAST_ADMIN', '有効な管理者を1名以上残してください。');
  }
  const impact = await userImpactData(ctx, id);
  const demoting = Number(current.active) === 1 && nextActive && nextRole === 'requester'
    && (impact.pending_approvals.count > 0 || impact.published_items.count > 0);
  const deactivating = Number(current.active) === 1 && !nextActive;
  if (!nameInput.present && body.email === undefined && !job.present
    && body.role === undefined && !activeInput.present && !managerInput.present
    && !departmentField.present && !groupInput.present && !successorInput.present) {
    invalid('変更する項目を指定してください。');
  }
  const requiresHandover = (deactivating && impact.total > 0) || demoting;
  if (requiresHandover && !successorId) {
    throw new HttpError(409, 'HANDOVER_REQUIRED', '引継ぎ先を指定してから無効化してください。');
  }
  let handover: Awaited<ReturnType<typeof handoverUser>> | null = null;
  if (successorId) handover = await handoverUser(ctx, id, successorId, String(current.manager_id ?? '') || null);
  const removedGroups = currentGroups.filter((groupId) => !effectiveGroups.includes(groupId));
  const addedGroups = effectiveGroups.filter((groupId) => !currentGroups.includes(groupId));
  const now = new Date().toISOString();
  const after = {
    name: String(changes.name ?? current.name ?? ''),
    email: String(changes.email ?? current.email ?? ''),
    department: changes.department !== undefined
      ? (changes.department === null ? null : String(changes.department))
      : (current.department === null ? null : String(current.department ?? '')),
    job_title: changes.job_title !== undefined
      ? (changes.job_title === null ? null : String(changes.job_title))
      : (current.job_title === null ? null : String(current.job_title ?? '')),
    role: String(changes.role ?? current.role ?? 'requester'),
    manager_id: changes.manager_id !== undefined
      ? (changes.manager_id === null ? null : String(changes.manager_id))
      : (current.manager_id === null ? null : String(current.manager_id ?? '')),
    active: nextActive ? 1 : 0,
  };
  const changedFields = [
    ['name', current.name, after.name],
    ['email', current.email, after.email],
    ['job_title', current.job_title, after.job_title],
  ].filter(([, before, now]) => before !== now).map(([key]) => String(key));
  const detail = {
    before: { department: current.department,
      role: current.role, active: Number(current.active) === 1,
      manager_id: current.manager_id, group_ids: currentGroups },
    after: { department: after.department,
      role: after.role, active: nextActive,
      manager_id: after.manager_id, group_ids: effectiveGroups },
    handover: successorId ? { successor_id: successorId,
      pending_approvals: impact.pending_approvals.count,
      unfinished_tickets: impact.unfinished_tickets.count,
      published_items: impact.published_items.count,
      direct_reports: impact.direct_reports.count,
      department_heads: impact.department_heads.count } : null,
    ...(changedFields.length ? { changedFields } : {}),
  };
  const successorClause = successorId
    ? `AND EXISTS (SELECT 1 FROM users x WHERE x.id = ? AND x.active = 1 AND x.role IN ('agent','admin')
        AND (${ticketParticipant(!!ctx.company,'x.id')} OR NOT EXISTS
          (SELECT 1 FROM tickets t WHERE t.assignee_id=u.id AND t.status IN ('open','pending'))))`
    : '';
  const conflict = successorId ? handoverConflict(id, successorId) : null;
  const handoverClause = conflict ? `AND NOT EXISTS (${conflict.sql})` : '';
  const noHandoverClause = !successorId && deactivating
    ? `AND NOT EXISTS (SELECT 1 FROM catalog_requests r WHERE ${requestImpact('u.id')})
      AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.assignee_id = u.id AND t.status IN ('open','pending'))
      AND NOT EXISTS (SELECT 1 FROM catalog_owners o WHERE o.approver_id = u.id)
      AND NOT EXISTS (SELECT 1 FROM users x WHERE x.manager_id = u.id AND x.id != u.id AND x.active = 1)
      AND NOT EXISTS (SELECT 1 FROM departments d WHERE d.head_user_id = u.id)`
    : !successorId && demoting
      ? `AND NOT EXISTS (SELECT 1 FROM catalog_requests r WHERE ${requestImpact('u.id')})
        AND NOT EXISTS (SELECT 1 FROM catalog_owners o WHERE o.approver_id = u.id)`
      : '';
  let result;
  try {
    result = await commit(ctx, {
      action: 'user.update', target: id,
      input,
      gate: `SELECT 1 FROM users u
        JOIN users viewer ON viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1
        WHERE u.id = ? ${version === null ? '' : 'AND u.version = ?'}
        ${losingAdmin ? "AND EXISTS (SELECT 1 FROM users x WHERE x.id != u.id AND x.active = 1 AND x.role = 'admin')" : ''}
        ${changes.email === undefined ? '' : 'AND NOT EXISTS (SELECT 1 FROM users x WHERE x.id != u.id AND lower(x.email) = lower(?))'}
        ${successorClause} ${handoverClause} ${noHandoverClause}`,
      gateArgs: [ctx.actor.id, id, ...(version === null ? [] : [version]),
        ...(changes.email === undefined ? [] : [nextEmail]), ...(successorId ? [successorId] : []),
        ...(conflict?.args ?? [])],
      detail: '?', detailArgs: [JSON.stringify(detail)],
    write: (event, at) => {
      const statements = [];
      if (department?.create) statements.push(ensureDepartment(ctx, event, at, department.title));
      statements.push(statement(ctx, `UPDATE users SET name = ?,email = ?,department = ?,job_title = ?,role = ?,
        active = ?,manager_id = ?,updated_at = ?,version = version + 1 WHERE id = ? AND ${committed}`,
      after.name, after.email, after.department, after.job_title, after.role, nextActive ? 1 : 0,
      after.manager_id, at, id, event));
      if (!nextActive) {
        statements.push(statement(ctx, `DELETE FROM local_sessions WHERE user_id = ? AND ${committed}`, id, event));
      }
      for (const groupId of removedGroups) {
        statements.push(statement(ctx, `DELETE FROM memberships WHERE user_id = ? AND group_id = ? AND ${committed}`,
          id, groupId, event));
        statements.push(statement(ctx, `UPDATE support_groups SET version = version + 1
          WHERE id = ? AND ${committed}`, groupId, event));
      }
      for (const groupId of addedGroups) {
        statements.push(statement(ctx, `INSERT INTO memberships(user_id,group_id) SELECT ?,? WHERE ${committed}`,
          id, groupId, event));
        statements.push(statement(ctx, `UPDATE support_groups SET version = version + 1
          WHERE id = ? AND ${committed}`, groupId, event));
      }
      if (managerInput.present) {
        statements.push(statement(ctx, `DELETE FROM catalog_managers WHERE user_id = ? AND ${committed}`, id, event));
        if (after.manager_id) {
          statements.push(statement(ctx, `INSERT INTO catalog_managers(user_id,approver_id)
            SELECT ?,? WHERE ${committed}`, id, after.manager_id, event));
        }
      }
      if (successorId && handover) {
        statements.push(statement(ctx, `UPDATE catalog_requests SET manager_id = ?,version = version + 1,updated_at = ?
          WHERE manager_id = ? AND state IN ('manager','owner','returned') AND ${committed}`, successorId, at, id, event));
        statements.push(statement(ctx, `UPDATE catalog_requests SET owner_id = ?,version = version + 1,updated_at = ?
          WHERE owner_id = ? AND state IN ('manager','owner','returned') AND ${committed}`, successorId, at, id, event));
        // Extended routes can name the same user in a middle step, where the
        // legacy manager/owner columns cannot represent the handover. Remember
        // every pinned step that moved so the runtime resolves the successor.
        statements.push(statement(ctx, `INSERT OR IGNORE INTO catalog_approver_handovers
          (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
          SELECT r.id,r.content_version,CAST(j.key AS INTEGER),?,?,?
          FROM catalog_requests r JOIN json_each(r.route_json,'$.steps') j
          WHERE r.route_json IS NOT NULL AND r.workflow_state LIKE 'step-%'
            AND json_extract(j.value,'$.approver_id') = ? AND ${committed}`,
        id, successorId, at, id, event));
        // A second handover of an already delegated successor must resolve the
        // original pinned step directly to the newest eligible successor. Only
        // the latest snapshot for each pinned step may move; older rows would
        // resurrect a chain that has already reached someone else.
        statements.push(statement(ctx, `INSERT OR IGNORE INTO catalog_approver_handovers
          (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
          SELECT DISTINCT h.request_id,h.content_version,h.step_index,h.old_user_id,?,?
          FROM catalog_approver_handovers h
          JOIN catalog_requests r ON r.id = h.request_id
            AND r.content_version = h.content_version AND r.step_index = h.step_index
          WHERE h.successor_id = ? AND r.workflow_state LIKE 'step-%' AND ${committed}
            AND NOT EXISTS (
              SELECT 1 FROM catalog_approver_handovers h2
              WHERE h2.request_id = h.request_id
                AND h2.content_version = h.content_version
                AND h2.step_index = h.step_index
                AND h2.old_user_id = h.old_user_id
                AND (h2.occurred_at > h.occurred_at
                  OR (h2.occurred_at = h.occurred_at AND h2.rowid > h.rowid))
            )`,
        successorId, at, id, event));
        statements.push(statement(ctx, `INSERT OR IGNORE INTO catalog_user_handovers
          (old_user_id,successor_id,occurred_at) SELECT ?,?,? WHERE ${committed}`,
        id, successorId, at, event));
        // Keep a root snapshot for every user whose newest successor is the user
        // being handed over. New applications can then take the newest row for
        // their original approver instead of walking a stale/cyclic edge chain.
        statements.push(statement(ctx, `INSERT OR IGNORE INTO catalog_user_handovers
          (old_user_id,successor_id,occurred_at)
          SELECT DISTINCT h.old_user_id,?,?
          FROM catalog_user_handovers h
          WHERE h.successor_id = ? AND ${committed}
            AND NOT EXISTS (
              SELECT 1 FROM catalog_user_handovers h2
              WHERE h2.old_user_id = h.old_user_id
                AND (h2.occurred_at > h.occurred_at
                  OR (h2.occurred_at = h.occurred_at AND h2.rowid > h.rowid))
            )`,
        successorId, at, id, event));
        statements.push(statement(ctx, `UPDATE catalog_owners SET approver_id = ?
          WHERE approver_id = ? AND ${committed}`, successorId, id, event));
        statements.push(statement(ctx, `DELETE FROM catalog_managers
          WHERE user_id = ? AND approver_id = ? AND ${committed}`, successorId, id, event));
        statements.push(statement(ctx, `UPDATE catalog_managers SET approver_id = ?
          WHERE approver_id = ? AND user_id != ? AND ${committed}`, successorId, id, successorId, event));
        statements.push(statement(ctx, `UPDATE tickets SET assignee_id = ?,updated_at = ?,version = version + 1
          WHERE assignee_id = ? AND status IN ('open','pending') AND ${committed}`, successorId, at, id, event));
        statements.push(statement(ctx, `UPDATE users SET manager_id = ?,updated_at = ?,version = version + 1
          WHERE manager_id = ? AND id != ? AND ${committed}`, successorId, at, id, successorId, event));
        const promotedManager = String(handover.oldManager ?? '') === successorId ? null : (handover.oldManager || null);
        statements.push(statement(ctx, `UPDATE users SET manager_id = ?,updated_at = ?,version = version + 1
          WHERE id = ? AND manager_id = ? AND ${committed}`, promotedManager, at, successorId, id, event));
        statements.push(statement(ctx, `UPDATE departments SET head_user_id = ?,updated_at = ?,version = version + 1
          WHERE head_user_id = ? AND ${committed}`, successorId, at, id, event));
      }
      return statements;
    },
    });
  } catch (err) {
    if (databaseError(err, 'USER_ERASED')) {
      throw new HttpError(409, 'USER_ERASED', '削除済みの利用者は変更・再有効化できません。');
    }
    if (databaseError(err, 'LAST_ADMIN')) {
      throw new HttpError(409, 'LAST_ADMIN', '有効な管理者を1名以上残してください。');
    }
    if (losingAdmin && err instanceof HttpError && err.status === 409) {
      const remaining = await statement(ctx, `SELECT count(*) AS n FROM users
        WHERE id != ? AND active = 1 AND role = 'admin'`, id).first<{ n: number }>();
      if (!remaining || remaining.n === 0) {
        throw new HttpError(409, 'LAST_ADMIN', '有効な管理者を1名以上残してください。');
      }
    }
    throw err;
  }
  const [row, latest] = await Promise.all([
    userRecord(ctx, id),
    userImpactData(ctx, id),
  ]);
  return json({ ...result, user: row ? mapUser(row) : null, impact: latest });
}

export async function userIdentityUpdate(ctx: Context, id: string) {
  requireAdmin(ctx);
  id = targetId(id);
  if (id === 'surf-assist') forbidden();
  if (id === 'system-scheduler') missing();
  if (id === ctx.actor.id) forbidden();
  const body = await jsonInput(ctx.request, ['version', 'external_id', 'reason']);
  const oidc = ctx.company?.oidc;
  if (!oidc) {
    invalid('この会社では OIDC が設定されていないため、ログインの紐付けを変更できません。');
  }
  if (body.external_id === undefined || body.external_id === null || body.external_id === '') {
    invalid('IdPの固有IDを入力してください。');
  }
  const identity = resolveUserIdentity(oidc, body.external_id);
  let reason: string | null = null;
  if (body.reason !== undefined && body.reason !== null && body.reason !== '') {
    if (typeof body.reason !== 'string') invalid('理由を入力してください。');
    reason = field(body.reason, '理由', 500);
  }
  const version = versionInput(body.version);
  const input = [id, version, identity.externalId, reason];
  const response = async (receipt: Awaited<ReturnType<typeof replayed>> | Awaited<ReturnType<typeof commit>>) => {
    const row = await userRecord(ctx, id);
    const identityView = row && ctx.company?.oidc
      ? await describeUserIdentity(ctx.db, ctx.company, row, ctx.actor.id)
      : null;
    return json({ ...receipt, user: row ? mapUser(row) : null,
      ...(identityView ? { identity: identityView } : {}) });
  };
  const prior = await replayed(ctx, 'user.identity.update', input);
  if (prior) return response(prior);
  const current = await userRecord(ctx, id);
  if (!current) missing();
  if (String(current.issuer) === 'urn:surf:deleted') {
    throw new HttpError(409, 'USER_ERASED', '削除済みの利用者は変更・再有効化できません。');
  }
  const status = userIdentityStatus(ctx.company, current.issuer);
  if (status !== 'unlinked' && !reason) {
    invalid('ログインの紐付けを変更する理由を入力してください。');
  }
  if (current.issuer === identity.issuer && current.subject === identity.subject) {
    const late = await replayed(ctx, 'user.identity.update', input);
    if (late) return response(late);
    invalid('ログインの固有IDは変更されていません。');
  }
  if (await userManagedByScim(ctx.db, ctx.company, id)) {
    throw new HttpError(409, 'SCIM_MANAGED',
      'SCIM で管理しているため、IdP 側で変更して SCIM で同期してください。');
  }
  const duplicate = await statement(ctx, `SELECT 1 FROM users
    WHERE id != ? AND issuer = ? AND subject = ?`,
  id, identity.issuer, identity.subject).first();
  if (duplicate) throw new HttpError(409, 'IDENTITY_TAKEN', 'この固有IDは別の利用者に設定されています。');
  const scimGate = ctx.company?.scim && await scimUsersTableExists(ctx.db)
    ? `AND NOT EXISTS (SELECT 1 FROM surf_scim_users s WHERE s.user_id = u.id AND s.deleted_at IS NULL)`
    : '';
  const before = status === 'unlinked' ? null : { issuer: current.issuer, subject: current.subject };
  const after = { issuer: identity.issuer, subject: identity.subject };
  const detail = { before, after, ...(reason ? { reasonRecorded: true } : {}) };
  let result;
  try {
    // The reason rule and the audited "before" depend on the link read above,
    // so the write also requires that this link is unchanged.
    result = await commit(ctx, {
      action: 'user.identity.update', target: id, input,
      gate: `SELECT 1 FROM users u
        JOIN users viewer ON viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1
        WHERE u.id = ? AND u.id != viewer.id AND u.id <> 'surf-assist'
        AND u.issuer = ? AND u.subject = ?
        ${version === null ? '' : 'AND u.version = ?'}
        AND NOT EXISTS (SELECT 1 FROM users x WHERE x.id != u.id AND x.issuer = ? AND x.subject = ?)
        ${scimGate}`,
      gateArgs: [ctx.actor.id, id, String(current.issuer), String(current.subject),
        ...(version === null ? [] : [version]), identity.issuer, identity.subject],
      detail: '?', detailArgs: [JSON.stringify(detail)],
      write: (event, at) => [
        statement(ctx, `UPDATE users SET issuer = ?, subject = ?, updated_at = ?, version = version + 1
          WHERE id = ? AND ${committed}`, identity.issuer, identity.subject, at, id, event),
        statement(ctx, `DELETE FROM local_sessions WHERE user_id = ? AND ${committed}`, id, event),
        ...noteWrite(ctx, event, at, reason),
      ],
    });
  } catch (err) {
    if (String(err).includes('USER_ERASED')) {
      throw new HttpError(409, 'USER_ERASED', '削除済みの利用者は変更・再有効化できません。');
    }
    if (String(err).includes('UNIQUE constraint failed') &&
        (String(err).includes('users.issuer') || String(err).includes('users.subject'))) {
      throw new HttpError(409, 'IDENTITY_TAKEN', 'この固有IDは別の利用者に設定されています。');
    }
    throw err;
  }
  return response(result);
}

async function groupRecord(ctx: Context, id: string) {
  return statement(ctx, `SELECT g.id,g.name,g.active,g.successor_id,g.version,
    (SELECT count(*) FROM memberships m WHERE m.group_id = g.id) AS member_count,
    (SELECT count(*) FROM tickets t WHERE t.group_id = g.id AND t.status IN ('open','pending')) AS open_ticket_count,
    (SELECT COALESCE(json_group_array(json_object('id',u.id,'name',u.name,'email',u.email,
      'department',u.department,'role',u.role,'active',u.active)),'[]')
      FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.group_id = g.id AND u.id <> 'system-scheduler') AS members_json
    FROM support_groups g WHERE g.id = ?`, id).first<Row>();
}

async function groupMembers(ctx: Context, id: string) {
  return rows<Row>(statement(ctx, `SELECT u.id,u.name,u.email,u.department,u.role,u.active
    FROM memberships m JOIN users u ON u.id = m.user_id
    WHERE m.group_id = ? AND u.id <> 'system-scheduler' ORDER BY u.name`, id));
}

async function groupImpactData(ctx: Context, id: string) {
  const [published, pending, tickets, approvalPublished, pendingApprovals, counts] = await ctx.db.batch<Row>([
    statement(ctx, `SELECT i.item_id,v.revision,v.title,v.fulfillment_group_id FROM catalog_items i
      JOIN catalog_revisions v ON v.item_id = i.item_id AND v.revision = i.current_revision
      WHERE v.fulfillment_group_id = ? ORDER BY v.title`, id),
    statement(ctx, `SELECT r.id,r.state,v.title FROM catalog_requests r
      JOIN catalog_revisions v ON v.item_id = r.item_id AND v.revision = r.catalog_revision
      WHERE v.fulfillment_group_id = ? AND r.state IN ('manager','owner','returned')
      ORDER BY r.updated_at DESC LIMIT 101`, id),
    statement(ctx, `SELECT t.id,t.number,t.title,t.status FROM tickets t
      WHERE t.group_id = ? AND t.status IN ('open','pending') ORDER BY t.updated_at DESC LIMIT 101`, id),
    // A fulfillment group and an approval group are independent references.
    // The latter lives inside the published workflow snapshot and must be moved
    // by a new publication before the group can be disabled.
    statement(ctx, `SELECT i.item_id,v.revision,v.title,v.fulfillment_group_id FROM catalog_items i
      JOIN catalog_revisions v ON v.item_id = i.item_id AND v.revision = i.current_revision
      WHERE v.workflow_json IS NOT NULL AND EXISTS (
        SELECT 1 FROM json_each(v.workflow_json,'$.steps') j
        WHERE json_extract(j.value,'$.kind') = 'group'
          AND json_extract(j.value,'$.group_id') = ?
      ) ORDER BY v.title`, id),
    statement(ctx, `SELECT r.id,r.state,v.title FROM catalog_requests r
      JOIN catalog_revisions v ON v.item_id = r.item_id AND v.revision = r.catalog_revision
      WHERE r.state IN ('manager','owner','returned') AND r.route_json IS NOT NULL AND EXISTS (
        SELECT 1 FROM json_each(r.route_json,'$.steps') j
        WHERE (r.state = 'returned' OR CAST(j.key AS INTEGER) >= COALESCE(r.step_index,0))
          AND json_extract(j.value,'$.kind') = 'group'
          AND json_extract(j.value,'$.group_id') = ?
      ) ORDER BY r.updated_at DESC LIMIT 101`, id),
    statement(ctx, `SELECT
      (SELECT count(*) FROM catalog_items i JOIN catalog_revisions v
        ON v.item_id = i.item_id AND v.revision = i.current_revision
        WHERE v.fulfillment_group_id = ?) AS published,
      (SELECT count(*) FROM catalog_requests r JOIN catalog_revisions v
        ON v.item_id = r.item_id AND v.revision = r.catalog_revision
        WHERE v.fulfillment_group_id = ? AND r.state IN ('manager','owner','returned')) AS pending,
      (SELECT count(*) FROM tickets WHERE group_id = ? AND status IN ('open','pending')) AS tickets,
      (SELECT count(*) FROM catalog_items i JOIN catalog_revisions v
        ON v.item_id = i.item_id AND v.revision = i.current_revision
        WHERE v.workflow_json IS NOT NULL AND EXISTS (
          SELECT 1 FROM json_each(v.workflow_json,'$.steps') j
          WHERE json_extract(j.value,'$.kind') = 'group'
            AND json_extract(j.value,'$.group_id') = ?
        )) AS approval_published,
      (SELECT count(*) FROM catalog_requests r
        WHERE r.state IN ('manager','owner','returned') AND r.route_json IS NOT NULL AND EXISTS (
          SELECT 1 FROM json_each(r.route_json,'$.steps') j
          WHERE (r.state = 'returned' OR CAST(j.key AS INTEGER) >= COALESCE(r.step_index,0))
            AND json_extract(j.value,'$.kind') = 'group'
            AND json_extract(j.value,'$.group_id') = ?
        )) AS pending_approvals,
      (SELECT count(*) FROM memberships WHERE group_id = ?) AS members`,
    id, id, id, id, id, id),
  ]);
  const publishedItems = published.results;
  const pendingItems = pending.results;
  const ticketItems = tickets.results;
  const approvalItems = approvalPublished.results;
  const pendingApprovalItems = pendingApprovals.results;
  const trueCount = (key: string, items: Row[]) => Number(counts.results[0]?.[key] ?? items.length);
  const publishedCount = trueCount('published', publishedItems);
  const pendingCount = trueCount('pending', pendingItems);
  const ticketCount = trueCount('tickets', ticketItems);
  const approvalCount = trueCount('approval_published', approvalItems);
  const pendingApprovalCount = trueCount('pending_approvals', pendingApprovalItems);
  const total = publishedCount + pendingCount + ticketCount + approvalCount + pendingApprovalCount;
  return {
    published_items: { count: publishedCount, items: publishedItems },
    pending_requests: { count: pendingCount, items: pendingItems },
    unfinished_tickets: { count: ticketCount, items: ticketItems },
    approval_items: { count: approvalCount, items: approvalItems },
    pending_approvals: { count: pendingApprovalCount, items: pendingApprovalItems },
    members: { count: trueCount('members', []) },
    total,
    successor_required: total > 0,
  };
}

export async function groupImpact(ctx: Context, id: string) {
  requireAdmin(ctx);
  targetId(id);
  if (!await groupRecord(ctx, id)) missing();
  return json({ group_id: id, impact: await groupImpactData(ctx, id) });
}

export async function groupList(ctx: Context, url: URL) {
  requireAdmin(ctx);
  const q = field(url.searchParams.get('q') ?? '', '検索語', 80, 0);
  const status = url.searchParams.get('status');
  const active = status === null || status === '' ? null : statusFilter(status);
  const result = await rows<Row>(statement(ctx, `SELECT g.id,g.name,g.active,g.successor_id,g.version,
    (SELECT count(*) FROM memberships m WHERE m.group_id = g.id) AS member_count,
    (SELECT count(*) FROM tickets t WHERE t.group_id = g.id AND t.status IN ('open','pending')) AS open_ticket_count,
    (SELECT COALESCE(json_group_array(json_object('id',u.id,'name',u.name,'email',u.email,
      'department',u.department,'role',u.role,'active',u.active)),'[]')
      FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.group_id = g.id AND u.id <> 'system-scheduler') AS members_json
    FROM support_groups g JOIN users viewer ON viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1
    WHERE (? IS NULL OR g.active = ?) AND (? = '' OR instr(lower(g.name),lower(?)) > 0)
    ORDER BY g.active DESC,g.name LIMIT 101`, ctx.actor.id, active, active, q, q));
  const groups = result.slice(0, 100).map(mapGroup);
  return json({ groups, items: groups, truncated: result.length > 100 });
}

export async function groupRead(ctx: Context, id: string, url: URL) {
  requireAdmin(ctx);
  id = targetId(id);
  const record = await groupRecord(ctx, id);
  if (!record) missing();
  const q = field(url.searchParams.get('q') ?? '', '検索語', 80, 0);
  const [members, impact, candidates, successors] = await Promise.all([
    groupMembers(ctx, id),
    groupImpactData(ctx, id),
    rows<Row>(statement(ctx, `SELECT u.id,u.name,u.email,u.department,u.role,u.active FROM users u
      WHERE u.active = 1 AND (instr(lower(u.name),lower(?)) > 0 OR instr(lower(COALESCE(u.email,'')),lower(?)) > 0 OR ? = '')
      ORDER BY u.name LIMIT 101`, q, q, q)),
    rows<Row>(statement(ctx, `SELECT id,name,active FROM support_groups WHERE id != ? AND active = 1 ORDER BY name`, id)),
  ]);
  return json({
    group: mapGroup(record),
    members: members.map((member) => ({ ...member, active: Number(member.active) === 1 })),
    candidates: candidates.slice(0, 100)
      .map((candidate) => ({ ...candidate, active: Number(candidate.active) === 1 })),
    candidates_truncated: candidates.length > 100,
    impact,
    successors: successors.map((item) => ({ ...item, active: Number(item.active) === 1 })),
  });
}

export async function groupCreate(ctx: Context) {
  requireAdmin(ctx);
  const body = await jsonInput(ctx.request, ['name', 'title', 'active', 'status', 'member_ids', 'memberIds', 'members']);
  const nameInput = alias(body, ['name', 'title']);
  if (!nameInput.present) invalid('グループ名を入力してください。');
  const name = field(nameInput.value, 'グループ名', 80);
  const activeInput = alias(body, ['active', 'status']);
  const active = activeInput.present ? booleanValue(activeInput.value, '状態') : true;
  const memberInput = alias(body, ['member_ids', 'memberIds', 'members']);
  const memberIds = memberInput.present ? idList(memberInput.value, 'メンバー') : [];
  const input = [name, active, memberIds];
  const legacyInput = (target: string) => [target, name, active, memberIds];
  const replay = async (receipt: Awaited<ReturnType<typeof replayed>>) => {
    const row = receipt ? await groupRecord(ctx, receipt.targetId) : null;
    return json({ ...receipt, group: row ? mapGroup(row) : null });
  };
  const prior = await replayed(ctx, 'group.create', input, legacyInput);
  if (prior) return replay(prior);
  await activeUserStates(ctx, memberIds, new Set());
  const duplicate = await statement(ctx, `SELECT 1 FROM support_groups WHERE lower(name) = lower(?)`, name).first();
  if (duplicate) {
    const late = await replayed(ctx, 'group.create', input, legacyInput);
    if (late) return replay(late);
    throw new HttpError(409, 'NAME_TAKEN', 'このグループ名は登録済みです。');
  }
  const id = crypto.randomUUID();
  const detail = { after: { active, member_ids: memberIds }, changedFields: ['name'] };
  let result;
  try {
    result = await commit(ctx, {
      action: 'group.create', target: id, input,
      gate: `SELECT 1 FROM users viewer WHERE viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1
        AND NOT EXISTS (SELECT 1 FROM support_groups x WHERE lower(x.name) = lower(?))`,
      gateArgs: [ctx.actor.id, name],
      detail: '?', detailArgs: [JSON.stringify(detail)],
      write: (event) => [
        statement(ctx, `INSERT INTO support_groups(id,name,active,successor_id,version)
          SELECT ?,?,?,NULL,1 WHERE ${committed}`, id, name, active ? 1 : 0, event),
        ...memberIds.map((memberId) => statement(ctx, `INSERT INTO memberships(user_id,group_id)
          SELECT ?,? WHERE ${committed}`, memberId, id, event)),
      ],
    });
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) {
      const late = await replayed(ctx, 'group.create', input, legacyInput);
      if (late) return replay(late);
    }
    throw err;
  }
  const row = await groupRecord(ctx, result.targetId);
  return json({ ...result, group: row ? mapGroup(row) : null }, result.replay ? 200 : 201);
}

export async function groupUpdate(ctx: Context, id: string) {
  requireAdmin(ctx);
  id = targetId(id);
  const body = await jsonInput(ctx.request, ['version', 'name', 'title', 'active', 'status', 'member_ids', 'memberIds',
    'members', 'add_member_ids', 'remove_member_ids', 'successor_id', 'successorId']);
  const current = await groupRecord(ctx, id);
  if (!current) missing();
  const changes: Row = {};
  const nameInput = alias(body, ['name', 'title']);
  if (nameInput.present) changes.name = field(nameInput.value, 'グループ名', 80);
  const activeInput = alias(body, ['active', 'status']);
  if (activeInput.present) changes.active = booleanValue(activeInput.value, '状態') ? 1 : 0;
  const memberInput = alias(body, ['member_ids', 'memberIds', 'members']);
  const addInput = alias(body, ['add_member_ids']);
  const removeInput = alias(body, ['remove_member_ids']);
  const currentMembers = (await groupMembers(ctx, id)).map((member) => String(member.id));
  const add = addInput.present ? idList(addInput.value, 'メンバー') : [];
  const remove = removeInput.present ? idList(removeInput.value, 'メンバー') : [];
  let nextMembers = currentMembers;
  if (memberInput.present) nextMembers = idList(memberInput.value, 'メンバー');
  else nextMembers = [...new Set([...currentMembers.filter((member) => !remove.includes(member)), ...add])];
  const additions = nextMembers.filter((member) => !currentMembers.includes(member));
  const removals = currentMembers.filter((member) => !nextMembers.includes(member));
  const nextActive = changes.active === undefined ? Number(current.active) === 1 : changes.active === 1;
  const successorInput = alias(body, ['successor_id', 'successorId']);
  if (!nameInput.present && !activeInput.present && !memberInput.present
    && !addInput.present && !removeInput.present && !successorInput.present) {
    invalid('変更する項目を指定してください。');
  }
  const successorId = successorInput.present && successorInput.value !== null && successorInput.value !== ''
    ? field(successorInput.value, '引継ぎ先', 80) : null;
  const version = versionInput(body.version);
  const input = [id, version, changes.name ?? null, changes.active ?? null,
    memberInput.present ? nextMembers : null, addInput.present ? add : null,
    removeInput.present ? remove : null, successorId];
  const legacyInput = (target: string, detail: Record<string, unknown>) => {
    const before = detail.before as Record<string, unknown> | undefined;
    const after = detail.after as Record<string, unknown> | undefined;
    const beforeMembers = Array.isArray(before?.member_ids) ? before.member_ids.map(String) : null;
    const afterMembers = Array.isArray(after?.member_ids) ? after.member_ids.map(String) : null;
    let members = nextMembers;
    if (!memberInput.present && afterMembers) {
      if (addInput.present || removeInput.present) {
        const expectedAdd = afterMembers.filter((member) => !beforeMembers?.includes(member)).sort();
        const expectedRemove = beforeMembers?.filter((member) => !afterMembers.includes(member)).sort() ?? [];
        const same = (left: string[], right: string[]) =>
          left.length === right.length && left.every((member, index) => member === right[index]);
        if (same(expectedAdd, [...add].sort()) && same(expectedRemove, [...remove].sort())) {
          members = afterMembers;
        }
      } else {
        members = afterMembers;
      }
    }
    return [target, version, changes.name ?? null,
      changes.active ?? null, members, successorId];
  };
  const replayResult = async (receipt: NonNullable<Awaited<ReturnType<typeof replayed>>>) => {
    const [row, impact] = await Promise.all([groupRecord(ctx, id), groupImpactData(ctx, id)]);
    return json({ ...receipt, group: row ? mapGroup(row) : null, impact });
  };
  const prior = await replayed(ctx, 'group.update', input, legacyInput);
  if (prior) return replayResult(prior);
  await activeUserStates(ctx, additions, new Set(currentMembers));
  if (changes.name !== undefined && String(changes.name).toLowerCase() !== String(current.name).toLowerCase()) {
    const duplicate = await statement(ctx, `SELECT 1 FROM support_groups WHERE id != ? AND lower(name) = lower(?)`, id, String(changes.name)).first();
    if (duplicate) {
      const late = await replayed(ctx, 'group.update', input, legacyInput);
      if (late) return replayResult(late);
      throw new HttpError(409, 'NAME_TAKEN', 'このグループ名は登録済みです。');
    }
  }
  const impact = await groupImpactData(ctx, id);
  const deactivating = Number(current.active) === 1 && !nextActive;
  if (deactivating && impact.total > 0 && !successorId) {
    throw new HttpError(409, 'HANDOVER_REQUIRED', '引継ぎ先を指定してから無効化してください。');
  }
  let successor: Row | null = null;
  if (successorId) {
    if (!nextActive) {
      if (successorId === id) throw new HttpError(409, 'HANDOVER_INVALID', '引継ぎ先に本人は指定できません。');
      successor = await statement(ctx, `SELECT id,name FROM support_groups WHERE id = ? AND active = 1`, successorId)
        .first<Row>();
      if (!successor) throw new HttpError(409, 'HANDOVER_INVALID', '有効な引継ぎ先グループを指定してください。');
    } else {
      throw new HttpError(400, 'INVALID_INPUT', '引継ぎ先はグループ無効化時だけ指定できます。');
    }
  }
  const nextSuccessor = nextActive ? null
    : (successorInput.present ? successorId
      : (deactivating ? null : (current.successor_id ? String(current.successor_id) : null)));
  const noHandoverClause = deactivating && !successorId
    ? `AND NOT EXISTS (SELECT 1 FROM catalog_items i JOIN catalog_revisions v
        ON v.item_id = i.item_id AND v.revision = i.current_revision
        WHERE v.fulfillment_group_id = g.id)
      AND NOT EXISTS (SELECT 1 FROM catalog_requests r JOIN catalog_revisions v
        ON v.item_id = r.item_id AND v.revision = r.catalog_revision
        WHERE v.fulfillment_group_id = g.id AND r.state IN ('manager','owner','returned'))
      AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.group_id = g.id AND t.status IN ('open','pending'))
      AND NOT EXISTS (SELECT 1 FROM catalog_items i JOIN catalog_revisions v
        ON v.item_id = i.item_id AND v.revision = i.current_revision
        WHERE v.workflow_json IS NOT NULL AND EXISTS (
          SELECT 1 FROM json_each(v.workflow_json,'$.steps') j
          WHERE json_extract(j.value,'$.kind') = 'group'
            AND json_extract(j.value,'$.group_id') = g.id))
      AND NOT EXISTS (SELECT 1 FROM catalog_requests r
        WHERE r.state IN ('manager','owner','returned') AND r.route_json IS NOT NULL AND EXISTS (
          SELECT 1 FROM json_each(r.route_json,'$.steps') j
          WHERE (r.state = 'returned' OR CAST(j.key AS INTEGER) >= COALESCE(r.step_index,0))
            AND json_extract(j.value,'$.kind') = 'group'
            AND json_extract(j.value,'$.group_id') = g.id))`
    : '';
  const carrySources = new Map<string, {
    itemId: string; revision: number; fulfillmentGroupId: string;
    moveFulfillment: boolean; moveApproval: boolean;
  }>();
  const addCarrySource = (item: Row, moveFulfillment: boolean, moveApproval: boolean) => {
    const itemId = String(item.item_id);
    const revision = Number(item.revision);
    const existing = carrySources.get(itemId);
    if (existing) {
      if (existing.revision !== revision) {
        throw new HttpError(409, 'CONFLICT', '公開版が更新されています。最新の内容を確認してください。');
      }
      existing.moveFulfillment ||= moveFulfillment;
      existing.moveApproval ||= moveApproval;
      if (moveFulfillment) existing.fulfillmentGroupId = String(item.fulfillment_group_id);
      return;
    }
    carrySources.set(itemId, {
      itemId, revision, fulfillmentGroupId: String(item.fulfillment_group_id),
      moveFulfillment, moveApproval,
    });
  };
  if (successorId) {
    for (const item of impact.published_items.items) addCarrySource(item, true, false);
    for (const item of impact.approval_items.items) addCarrySource(item, false, true);
  }
  const movesApprovalGroup = [...carrySources.values()].some((source) => source.moveApproval);
  if (successorId && movesApprovalGroup) {
    const member = await statement(ctx, `SELECT 1 FROM memberships m
      JOIN users u ON u.id = m.user_id AND u.active = 1 AND u.role IN ('agent','admin')
      WHERE m.group_id = ? LIMIT 1`, successorId).first();
    if (!member) {
      throw new HttpError(409, 'HANDOVER_INVALID', '承認を引き継げる有効なメンバーが引継ぎ先グループにいません。');
    }
  }
  const detail = {
    before: { active: Number(current.active) === 1, member_ids: currentMembers },
    after: { active: nextActive, member_ids: nextMembers },
    handover: successorId ? { successor_id: successorId,
      published_items: impact.published_items.count,
      pending_requests: impact.pending_requests.count,
      unfinished_tickets: impact.unfinished_tickets.count,
      approval_items: impact.approval_items.count,
      pending_approvals: impact.pending_approvals.count } : null,
    ...(String(current.name) !== String(changes.name ?? current.name) ? { changedFields: ['name'] } : {}),
  };
  const carries = successorId
    ? await Promise.all([...carrySources.values()].map((source) => prepareCatalogRevisionCarry(ctx, {
      itemId: source.itemId,
      sourceRevision: source.revision,
      revision: source.revision + 1,
      fulfillmentGroupId: source.moveFulfillment ? successorId : source.fulfillmentGroupId,
      ...(source.moveApproval
        ? { approvalGroupHandover: { from: id, to: successorId } }
        : {}),
    })))
    : [];
  const result = await commit(ctx, {
    action: 'group.update', target: id,
    input,
    gate: `SELECT 1 FROM support_groups g
      JOIN users viewer ON viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1
      WHERE g.id = ? ${version === null ? '' : 'AND g.version = ?'}
      ${changes.name === undefined ? '' : 'AND NOT EXISTS (SELECT 1 FROM support_groups x WHERE x.id != g.id AND lower(x.name) = lower(?))'}
      ${successorId ? "AND EXISTS (SELECT 1 FROM support_groups x WHERE x.id = ? AND x.active = 1)" : ''}
      ${successorId && movesApprovalGroup ? `AND EXISTS (SELECT 1 FROM memberships m
        JOIN users u ON u.id = m.user_id AND u.active = 1 AND u.role IN ('agent','admin')
        WHERE m.group_id = ?)` : ''}
      ${[...carrySources.values()].map(() => 'AND EXISTS (SELECT 1 FROM catalog_items i WHERE i.item_id = ? AND i.current_revision = ?)').join(' ')}
      ${noHandoverClause}`,
    gateArgs: [ctx.actor.id, id, ...(version === null ? [] : [version]),
      ...(changes.name === undefined ? [] : [String(changes.name)]), ...(successorId ? [successorId] : []),
      ...(successorId && movesApprovalGroup ? [successorId] : []),
      ...[...carrySources.values()].flatMap((source) => [source.itemId, source.revision])],
    detail: '?', detailArgs: [JSON.stringify(detail)],
    write: (event, at) => {
      const statements = [
        statement(ctx, `UPDATE support_groups SET name = ?,active = ?,successor_id = ?,version = version + 1
          WHERE id = ? AND ${committed}`, changes.name === undefined ? String(current.name) : String(changes.name),
        nextActive ? 1 : 0, nextSuccessor, id, event),
      ];
      for (const member of removals) {
        statements.push(statement(ctx, `DELETE FROM memberships WHERE user_id = ? AND group_id = ? AND ${committed}`,
          member, id, event));
      }
      for (const member of additions) {
        statements.push(statement(ctx, `INSERT INTO memberships(user_id,group_id) SELECT ?,? WHERE ${committed}`,
          member, id, event));
      }
      if (successorId) {
        for (const carry of carries) {
          statements.push(catalogRevisionCarryStatement(ctx, event, at, carry));
          statements.push(statement(ctx, `UPDATE catalog_items SET current_revision = ?
            WHERE item_id = ? AND current_revision = ? AND ${committed}`,
          carry.revision, carry.itemId, carry.sourceRevision, event));
        }
        statements.push(statement(ctx, `UPDATE tickets SET group_id = ?,updated_at = ?,version = version + 1
          WHERE group_id = ? AND status IN ('open','pending') AND ${committed}`, successorId, at, id, event));
      }
      return statements;
    },
  });
  const [row, latest] = await Promise.all([groupRecord(ctx, id), groupImpactData(ctx, id)]);
  return json({ ...result, group: row ? mapGroup(row) : null, impact: latest });
}

function departmentSelect() {
  return `SELECT d.id,d.title,d.parent_id,d.head_user_id,d.version,
    p.title AS parent_name,h.name AS head_name,
    (SELECT count(*) FROM users u WHERE u.department = d.title) AS member_count,
    (SELECT count(*) FROM departments c WHERE c.parent_id = d.id) AS children_count
    FROM departments d LEFT JOIN departments p ON p.id = d.parent_id
    LEFT JOIN users h ON h.id = d.head_user_id`;
}

async function departmentRecord(ctx: Context, id: string) {
  return statement(ctx, `${departmentSelect()} WHERE d.id = ?`, id).first<Row>();
}

async function descendants(ctx: Context, id: string) {
  return rows<Row>(statement(ctx, `WITH RECURSIVE tree(id) AS (
    SELECT id FROM departments WHERE parent_id = ?
    UNION ALL SELECT d.id FROM departments d JOIN tree t ON d.parent_id = t.id
  ) SELECT id FROM tree`, id));
}

export async function departmentList(ctx: Context) {
  requireAdmin(ctx);
  const result = await rows<Row>(statement(ctx, `${departmentSelect()}
    JOIN users viewer ON viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1
    ORDER BY d.title`, ctx.actor.id));
  const departments = result.map(mapDepartment);
  return json({ departments, items: departments });
}

export async function departmentRead(ctx: Context, id: string) {
  requireAdmin(ctx);
  id = targetId(id);
  const record = await departmentRecord(ctx, id);
  if (!record) missing();
  const [members, children, ancestors] = await ctx.db.batch<Row>([
    statement(ctx, `SELECT id,name,email,department,job_title,role,active FROM users
      WHERE department = (SELECT title FROM departments WHERE id = ?) ORDER BY active DESC,name`, id),
    statement(ctx, `${departmentSelect()} WHERE d.parent_id = ? ORDER BY d.title`, id),
    statement(ctx, `WITH RECURSIVE tree(id,title,parent_id,depth) AS (
      SELECT id,title,parent_id,0 FROM departments WHERE id = ?
      UNION ALL SELECT d.id,d.title,d.parent_id,t.depth + 1 FROM departments d JOIN tree t ON d.id = t.parent_id
    ) SELECT id,title,parent_id FROM tree WHERE depth > 0 ORDER BY depth`, id),
  ]);
  return json({
    department: mapDepartment(record),
    members: members.results.map((member) => ({ ...member, active: Number(member.active) === 1 })),
    children: children.results.map(mapDepartment),
    ancestors: ancestors.results,
  });
}

export async function departmentCreate(ctx: Context) {
  requireAdmin(ctx);
  const body = await jsonInput(ctx.request, ['name', 'title', 'parent_id', 'parentId', 'parent',
    'head_user_id', 'headId', 'head']);
  const nameInput = alias(body, ['name', 'title']);
  if (!nameInput.present) invalid('部署名を入力してください。');
  const name = field(nameInput.value, '部署名', 80);
  const parentInput = alias(body, ['parent_id', 'parentId', 'parent']);
  const headInput = alias(body, ['head_user_id', 'headId', 'head']);
  let parentId: string | null = null;
  if (parentInput.present && parentInput.value !== null && parentInput.value !== '') {
    parentId = field(parentInput.value, '親部署', 80);
  }
  let headId: string | null = null;
  if (headInput.present && headInput.value !== null && headInput.value !== '') {
    headId = field(headInput.value, '部署長', 80);
  }
  const input = [name, parentId, headId];
  const legacyInput = (target: string) => [target, name, parentId, headId];
  const replay = async (receipt: Awaited<ReturnType<typeof replayed>>) => {
    const row = receipt ? await departmentRecord(ctx, receipt.targetId) : null;
    return json({ ...receipt, department: row ? mapDepartment(row) : null });
  };
  const prior = await replayed(ctx, 'department.create', input, legacyInput);
  if (prior) return replay(prior);
  if (parentId && !await statement(ctx, `SELECT 1 FROM departments WHERE id = ?`, parentId).first()) {
    invalid('親部署を確認してください。');
  }
  if (headId) {
    const head = await statement(ctx, `SELECT active FROM users WHERE id = ?`, headId).first<{ active: number }>();
    if (!head || Number(head.active) !== 1) invalid('部署長は有効なユーザーを指定してください。');
  }
  const duplicate = await statement(ctx, `SELECT 1 FROM departments WHERE lower(title) = lower(?)`, name).first();
  if (duplicate) {
    const late = await replayed(ctx, 'department.create', input, legacyInput);
    if (late) return replay(late);
    throw new HttpError(409, 'NAME_TAKEN', 'この部署名は登録済みです。');
  }
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  let result;
  try {
    result = await commit(ctx, {
      action: 'department.create', target: id,
      input,
      gate: `SELECT 1 FROM users viewer WHERE viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1
        AND NOT EXISTS (SELECT 1 FROM departments x WHERE lower(x.title) = lower(?))`,
      gateArgs: [ctx.actor.id, name],
      detail: '?',
      detailArgs: [JSON.stringify({
        after: { parent_id: parentId, head_user_id: headId }, changedFields: ['name'],
      })],
      write: (event) => [
        statement(ctx, `INSERT INTO departments(id,title,parent_id,head_user_id,version,created_at,updated_at)
          SELECT ?,?,?,?,1,?,? WHERE ${committed}`, id, name, parentId, headId, now, now, event),
      ],
    });
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) {
      const late = await replayed(ctx, 'department.create', input, legacyInput);
      if (late) return replay(late);
    }
    throw err;
  }
  const row = await departmentRecord(ctx, result.targetId);
  return json({ ...result, department: row ? mapDepartment(row) : null }, result.replay ? 200 : 201);
}

export async function departmentUpdate(ctx: Context, id: string) {
  requireAdmin(ctx);
  id = targetId(id);
  const body = await jsonInput(ctx.request, ['version', 'parent_id', 'parentId', 'parent',
    'head_user_id', 'headId', 'head']);
  const current = await departmentRecord(ctx, id);
  if (!current) missing();
  const parentInput = alias(body, ['parent_id', 'parentId', 'parent']);
  const headInput = alias(body, ['head_user_id', 'headId', 'head']);
  if (!parentInput.present && !headInput.present) invalid('変更する項目を指定してください。');
  let parentId: string | null = current.parent_id ? String(current.parent_id) : null;
  if (parentInput.present) {
    parentId = parentInput.value === null || parentInput.value === '' ? null : field(parentInput.value, '親部署', 80);
  }
  let headId: string | null = current.head_user_id ? String(current.head_user_id) : null;
  if (headInput.present) {
    headId = headInput.value === null || headInput.value === '' ? null : field(headInput.value, '部署長', 80);
  }
  const version = versionInput(body.version);
  const input = [id, version, parentInput.present ? parentId : null, headInput.present ? headId : null];
  const legacyInput = (target: string, detail: Record<string, unknown>) => {
    const after = detail.after as Record<string, unknown> | undefined;
    const parent = parentInput.present ? parentId
      : (after && 'parent_id' in after
        ? (after.parent_id === null ? null : String(after.parent_id)) : parentId);
    const head = headInput.present ? headId
      : (after && 'head_user_id' in after
        ? (after.head_user_id === null ? null : String(after.head_user_id)) : headId);
    return [target, version, parent, head];
  };
  const replayResult = async (receipt: NonNullable<Awaited<ReturnType<typeof replayed>>>) => {
    const row = await departmentRecord(ctx, id);
    return json({ ...receipt, department: row ? mapDepartment(row) : null });
  };
  const prior = await replayed(ctx, 'department.update', input, legacyInput);
  if (prior) return replayResult(prior);
  if (parentInput.present) {
    if (parentId === id) throw new HttpError(400, 'DEPARTMENT_CYCLE', '下位部署は親に指定できません。');
    if (parentId) {
      if (!await statement(ctx, `SELECT 1 FROM departments WHERE id = ?`, parentId).first()) invalid('親部署を確認してください。');
      if ((await descendants(ctx, id)).some((row) => String(row.id) === parentId)) {
        throw new HttpError(400, 'DEPARTMENT_CYCLE', '下位部署は親に指定できません。');
      }
    }
  }
  if (headInput.present && headId) {
    const head = await statement(ctx, `SELECT active FROM users WHERE id = ?`, headId).first<{ active: number }>();
    if (!head || Number(head.active) !== 1) invalid('部署長は有効なユーザーを指定してください。');
  }
  const cycleClause = parentInput.present && parentId
    ? `AND d.id != ? AND NOT EXISTS (WITH RECURSIVE tree(id) AS (
        SELECT id FROM departments WHERE parent_id = ?
        UNION ALL SELECT c.id FROM departments c JOIN tree t ON c.parent_id = t.id
      ) SELECT 1 FROM tree WHERE id = ?)`
    : '';
  const now = new Date().toISOString();
  let result;
  try {
    result = await commit(ctx, {
      action: 'department.update', target: id,
      input,
      gate: `SELECT 1 FROM departments d
        JOIN users viewer ON viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1
        WHERE d.id = ? ${version === null ? '' : 'AND d.version = ?'} ${cycleClause}`,
      gateArgs: [ctx.actor.id, id, ...(version === null ? [] : [version]),
        ...(cycleClause ? [parentId, id, parentId] : [])],
      detail: '?',
      detailArgs: [JSON.stringify({
        before: { parent_id: current.parent_id ?? null, head_user_id: current.head_user_id ?? null },
        after: { parent_id: parentId, head_user_id: headId },
      })],
      write: (event) => [
        statement(ctx, `UPDATE departments SET parent_id = ?,head_user_id = ?,updated_at = ?,version = version + 1
          WHERE id = ? AND ${committed}`, parentId, headId, now, id, event),
      ],
    });
  } catch (err) {
    if (databaseError(err, 'DEPARTMENT_CYCLE')) {
      throw new HttpError(400, 'DEPARTMENT_CYCLE', '下位部署は親に指定できません。');
    }
    throw err;
  }
  const row = await departmentRecord(ctx, id);
  return json({ ...result, department: row ? mapDepartment(row) : null });
}
