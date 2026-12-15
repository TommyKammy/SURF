// Onboarding/offboarding task templates (SMB operations automation, item 4).
//
// A catalog item may carry a fulfillment template. When a request is finally
// approved, catalog.ts and workflow-runtime.ts create the work ticket as before
// and add fulfillmentStatements() to the same batch: one child task ticket per
// template task, its ticket_tasks row and, for an asset recall, links to the
// subject's assets. Child tasks are hidden from the requester by the shared
// visibility rule (tickets.parent_ticket_id) and their notices skip the
// requester; the parent ticket shows the requester each task's title, state
// and due date only.
//
// Resolution guards (taskResolutionGate) run in the ticket update batch: a
// parent cannot be resolved while a task is open, an asset recall while the
// subject still holds an asset, an account task while the subject is active.

import { absentAt, nowSql, oncallAt } from './absences.js';
import { ticketParticipant } from './company.js';
import { parseCatalogFields } from './catalog-schema.js';
import { forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import {
  addBusinessDays, createBusinessCalendar, jstDateKey, SlaConfigError, type BusinessCalendar,
} from './sla-calendar.js';
import { activeActor, commit, committed, rows, statement, staffTicketAs, type Context, type Value } from './store.js';
import { seatsHeldBy } from './licenses.js';

export const checkKinds = ['none', 'asset_recall', 'account_disabled', 'license_recall'] as const;
export type CheckKind = typeof checkKinds[number];

export interface TemplateTask {
  key: string;
  title: string;
  groupId: string;
  /** 'approval' or the key of a date field in the request form. */
  dueField: string;
  /** Business days from the base date; negative is before it. */
  dueOffset: number;
  check: CheckKind;
  note: string;
}

export interface FulfillmentTemplate {
  /** Key of a text field holding the subject's e-mail address, or null. */
  subjectField: string | null;
  tasks: TemplateTask[];
}

const maxTasks = 20;
const maxRecalledAssets = 100;
const taskKey = /^[a-z][a-z0-9-]{0,39}$/;

// ---------------------------------------------------------------------------
// Template validation
// ---------------------------------------------------------------------------

interface FieldInfo { key: string; label: string; type: string; approvalOnly?: boolean }

function parseStored(source: string): FulfillmentTemplate {
  const value = JSON.parse(source) as FulfillmentTemplate;
  return { subjectField: value.subjectField ?? null, tasks: Array.isArray(value.tasks) ? value.tasks : [] };
}

export function validateTemplate(input: Record<string, unknown>, fields: readonly FieldInfo[],
  groups: ReadonlySet<string>): FulfillmentTemplate {
  const issues: string[] = [];
  const subjectRaw = input.subjectField;
  let subjectField: string | null = null;
  if (subjectRaw !== null && subjectRaw !== undefined && subjectRaw !== '') {
    const found = typeof subjectRaw === 'string' ? fields.find((entry) => entry.key === subjectRaw) : undefined;
    if (!found || found.type !== 'text') issues.push('対象者の項目には、申請フォームの1行テキスト項目を選んでください。');
    else subjectField = found.key;
  }
  if (!Array.isArray(input.tasks)) return invalid('作業の一覧を入力してください。');
  if (input.tasks.length > maxTasks) return invalid(`作業は${maxTasks}件までです。`);
  const keys = new Set<string>();
  const tasks: TemplateTask[] = [];
  input.tasks.forEach((raw: unknown, index) => {
    const label = `${index + 1}件目`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      issues.push(`${label}の形式が正しくありません。`);
      return;
    }
    const entry = raw as Record<string, unknown>;
    const allowed = ['key', 'title', 'groupId', 'dueField', 'dueOffset', 'check', 'note'];
    if (Object.keys(entry).some((name) => !allowed.includes(name))) {
      issues.push(`${label}に不明な項目があります。`);
      return;
    }
    const key = typeof entry.key === 'string' ? entry.key : '';
    if (!taskKey.test(key)) issues.push(`${label}のキーは英小文字で始まる英小文字・数字・ハイフン40文字以内にしてください。`);
    else if (keys.has(key)) issues.push(`${label}のキー「${key}」が重複しています。`);
    keys.add(key);
    const title = typeof entry.title === 'string' ? entry.title.trim() : '';
    if (!title || title.length > 60) issues.push(`${label}の題名を60文字以内で入力してください。`);
    const groupId = typeof entry.groupId === 'string' ? entry.groupId : '';
    if (!groups.has(groupId)) issues.push(`${label}の担当グループが有効ではありません。`);
    const dueField = typeof entry.dueField === 'string' ? entry.dueField : '';
    if (dueField !== 'approval' && !fields.some((item) => item.key === dueField && item.type === 'date')) {
      issues.push(`${label}の期日の基準には、承認日か申請フォームの日付項目を選んでください。`);
    }
    const dueOffset = entry.dueOffset;
    if (typeof dueOffset !== 'number' || !Number.isInteger(dueOffset) || dueOffset < -60 || dueOffset > 60) {
      issues.push(`${label}の営業日数は -60〜60 の整数にしてください。`);
    }
    const check = entry.check === undefined ? 'none' : entry.check;
    if (!checkKinds.includes(check as CheckKind)) issues.push(`${label}の完了の確認が正しくありません。`);
    else if (check !== 'none' && !subjectField) {
      issues.push(`${label}の完了の確認には、対象者の項目が必要です。`);
    }
    const note = entry.note === undefined ? '' : entry.note;
    if (typeof note !== 'string' || note.length > 600) issues.push(`${label}の手順メモは600文字以内にしてください。`);
    tasks.push({
      key, title, groupId, dueField, dueOffset: Number(dueOffset), check: check as CheckKind,
      note: typeof note === 'string' ? note.trim() : '',
    });
  });
  if (issues.length) return invalid(issues.join('\n'));
  return { subjectField, tasks };
}

// ---------------------------------------------------------------------------
// Admin API
// ---------------------------------------------------------------------------

interface ItemRow {
  item_id: string;
  title: string;
  fields_json: string;
  revision: number | null;
  template_json: string | null;
  created_at: string | null;
  created_by_name: string | null;
}

function requireAdmin(ctx: Context) {
  if (ctx.actor.role !== 'admin') forbidden();
}

const latestTemplate = `(SELECT max(revision) FROM fulfillment_templates f WHERE f.item_id = i.item_id)`;

export async function fulfillmentTemplateList(ctx: Context) {
  requireAdmin(ctx);
  const items = await rows<ItemRow>(statement(ctx, `SELECT i.item_id,v.title,v.fields_json,
      f.revision,f.template_json,f.created_at,creator.name AS created_by_name
    FROM catalog_items i JOIN catalog_revisions v ON v.item_id = i.item_id AND v.revision = i.current_revision
    JOIN users u ON ${activeActor}
    LEFT JOIN fulfillment_templates f ON f.item_id = i.item_id AND f.revision = ${latestTemplate}
    LEFT JOIN users creator ON creator.id = f.created_by
    ORDER BY i.item_id`, ctx.actor.id));
  return json({
    items: items.map((row) => {
      const template = row.template_json ? parseStored(row.template_json) : null;
      return {
        item_id: row.item_id,
        title: row.title,
        revision: row.revision,
        task_count: template?.tasks.length ?? 0,
        checks: template ? [...new Set(template.tasks.map((task) => task.check).filter((kind) => kind !== 'none'))] : [],
        updated_at: row.created_at,
        updated_by: row.created_by_name,
      };
    }),
  });
}

async function activeGroups(ctx: Context) {
  return rows<{ id: string; name: string }>(statement(ctx,
    `SELECT id,name FROM support_groups WHERE active = 1 ORDER BY name`));
}

export async function fulfillmentTemplateRead(ctx: Context, itemId: string) {
  requireAdmin(ctx);
  const row = await statement(ctx, `SELECT i.item_id,v.title,v.fields_json,
      f.revision,f.template_json,f.created_at,creator.name AS created_by_name
    FROM catalog_items i JOIN catalog_revisions v ON v.item_id = i.item_id AND v.revision = i.current_revision
    JOIN users u ON ${activeActor}
    LEFT JOIN fulfillment_templates f ON f.item_id = i.item_id AND f.revision = ${latestTemplate}
    LEFT JOIN users creator ON creator.id = f.created_by
    WHERE i.item_id = ?`, ctx.actor.id, itemId).first<ItemRow>();
  if (!row) return missing();
  const [groups, history] = await Promise.all([
    activeGroups(ctx),
    rows<{ revision: number; created_at: string; created_by: string | null; task_count: number }>(statement(ctx,
      `SELECT f.revision,f.created_at,creator.name AS created_by,json_array_length(f.template_json,'$.tasks') AS task_count
      FROM fulfillment_templates f LEFT JOIN users creator ON creator.id = f.created_by
      WHERE f.item_id = ? ORDER BY f.revision DESC LIMIT 20`, itemId)),
  ]);
  const fields = parseCatalogFields(row.fields_json)
    .map((entry) => ({ key: entry.key, label: entry.label, type: entry.type }));
  const template = row.template_json ? parseStored(row.template_json) : null;
  return json({
    item: { item_id: row.item_id, title: row.title, fields },
    template: template ? {
      revision: row.revision, subjectField: template.subjectField, tasks: template.tasks,
      created_at: row.created_at, created_by: row.created_by_name,
    } : null,
    revision: row.revision ?? 0,
    groups,
    history,
  });
}

export async function fulfillmentTemplateSave(ctx: Context, itemId: string) {
  requireAdmin(ctx);
  const body = await jsonInput(ctx.request, ['revision', 'subjectField', 'tasks']);
  const expected = integer(body.revision, 0, 2_147_483_647);
  const item = await statement(ctx, `SELECT v.fields_json FROM catalog_items i
    JOIN catalog_revisions v ON v.item_id = i.item_id AND v.revision = i.current_revision
    WHERE i.item_id = ?`, itemId).first<{ fields_json: string }>();
  if (!item) return missing();
  const fields = parseCatalogFields(item.fields_json);
  const groups = new Set((await activeGroups(ctx)).map((group) => group.id));
  const template = validateTemplate(body, fields, groups);
  const revision = expected + 1;
  const stored = JSON.stringify(template);
  const groupIds = [...new Set(template.tasks.map((task) => task.groupId))];
  const result = await commit(ctx, {
    action: 'fulfillment.template.save', target: itemId, input: [itemId, expected, template],
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role = 'admin'
      AND EXISTS (SELECT 1 FROM catalog_items i WHERE i.item_id = ?)
      AND NOT EXISTS (SELECT 1 FROM fulfillment_templates f WHERE f.item_id = ? AND f.revision > ?)
      AND (SELECT count(*) FROM support_groups g WHERE g.active = 1
        AND g.id IN (SELECT value FROM json_each(?))) = ?`,
    gateArgs: [ctx.actor.id, itemId, itemId, expected, JSON.stringify(groupIds), groupIds.length],
    detail: "json_object('item',?,'revision',?,'tasks',?)",
    detailArgs: [itemId, revision, template.tasks.length],
    write: (event, now) => [statement(ctx, `INSERT INTO fulfillment_templates
      (item_id,revision,template_json,created_by,created_at) SELECT ?,?,?,?,? WHERE ${committed}`,
    itemId, revision, stored, ctx.actor.id, now, event)],
  });
  return json({ ...result, revision }, result.replay ? 200 : 201);
}

export function fulfillmentTemplateRoute(ctx: Context, path: string[]): Promise<Response> | undefined {
  const method = ctx.request.method;
  const [, item] = path;
  if (path.length === 1 && method === 'GET') return fulfillmentTemplateList(ctx);
  if (path.length !== 2 || !item || !/^[a-z][a-z-]{1,39}$/.test(item)) return undefined;
  if (method === 'GET') return fulfillmentTemplateRead(ctx, item);
  if (method === 'PUT') return fulfillmentTemplateSave(ctx, item);
  return undefined;
}

// ---------------------------------------------------------------------------
// Approval: plan and statements
// ---------------------------------------------------------------------------

export interface PlannedTask {
  id: string;
  key: string;
  position: number;
  title: string;
  taskTitle: string;
  groupId: string;
  dueOn: string;
  check: CheckKind;
  description: string;
}

export interface FulfillmentPlan {
  itemId: string;
  revision: number;
  subject: { id: string; name: string; email: string } | null;
  tasks: PlannedTask[];
  assets: Array<{ id: string; asset_tag: string; name: string }>;
}

async function businessCalendar(ctx: Context): Promise<BusinessCalendar> {
  const row = await statement(ctx, `SELECT r.business_days,r.start_time,r.end_time,r.holidays,r.year_end_closure
    FROM sla_calendar_state s JOIN sla_calendar_revisions r ON r.revision = s.current_revision
    WHERE s.id = 1`).first<{
    business_days: string; start_time: string; end_time: string; holidays: string; year_end_closure: number;
  }>();
  if (!row) return createBusinessCalendar();
  try {
    return createBusinessCalendar({
      businessDays: JSON.parse(row.business_days) as number[],
      start: row.start_time,
      end: row.end_time,
      holidays: JSON.parse(row.holidays) as string[],
      yearEndClosure: Boolean(row.year_end_closure),
    });
  } catch (error) {
    if (error instanceof SlaConfigError || error instanceof SyntaxError) {
      throw new HttpError(500, 'SLA_CONFIG_INVALID', 'SLA カレンダー設定が不正です。');
    }
    throw error;
  }
}

async function resolvedGroup(ctx: Context, id: string) {
  let current = id;
  for (let depth = 0; depth < 10; depth += 1) {
    const row = await statement(ctx, `SELECT id,active,successor_id FROM support_groups WHERE id = ?`, current)
      .first<{ id: string; active: number; successor_id: string | null }>();
    if (!row) return null;
    if (Number(row.active) === 1) return row.id;
    if (!row.successor_id) return null;
    current = row.successor_id;
  }
  return null;
}

const equipment=new Map([['pc','PC'],['mobile','モバイル'],['peripheral','周辺機器']]);

// Phase 3 pilot forms require the receipt's template. Outside the pilot,
// optional templates still use the latest revision at final approval.
export async function fulfillmentPlan(ctx: Context, input: {
  requestId?: string;
  itemId: string;
  requestTitle: string;
  fields: readonly FieldInfo[];
  answers: Record<string, unknown>;
  at: string;
}): Promise<FulfillmentPlan | null> {
  const pinned=ctx.company?.contractorDemo && input.itemId.startsWith('trial-') && input.requestId;
  const row = await statement(ctx, `SELECT revision,template_json FROM fulfillment_templates
    WHERE item_id = ? ${pinned ? 'AND revision=(SELECT revision FROM surf_fulfillment_pins WHERE request_id=?)' : ''}
    ORDER BY revision DESC LIMIT 1`, input.itemId, ...(pinned ? [pinned] : []))
    .first<{ revision: number; template_json: string }>();
  const template = row && parseStored(row.template_json);
  const starter=ctx.company?.contractorDemo && input.itemId==='trial-starter';
  const selected=input.answers.equipment;
  if ((pinned && !template?.tasks.length) || starter && (!Array.isArray(selected) || !selected.length ||
      selected.some(label=>!template?.tasks.some(task=>equipment.get(task.key)===label)))) {
    throw new HttpError(409,'TASKS_INCOMPLETE','受付時の作業テンプレートに必要な作業がありません。管理者に確認してください。');
  }
  if (!row || !template?.tasks.length) return null;
  const answer = (key: string) => {
    const value = input.answers[key];
    if (Array.isArray(value)) return value.filter((entry) => typeof entry === 'string').join('、');
    return typeof value === 'string' ? value.trim() : '';
  };

  let subject: FulfillmentPlan['subject'] = null;
  if (template.subjectField) {
    const email = answer(template.subjectField);
    const found = email ? await statement(ctx, `SELECT id,name,email FROM users WHERE lower(email) = lower(?)`, email)
      .first<{ id: string; name: string; email: string }>() : null;
    if (!found) {
      const label = input.fields.find((entry) => entry.key === template.subjectField)?.label ?? '対象者';
      throw new HttpError(409, 'SUBJECT_NOT_FOUND',
        `「${label}」の「${email || '（未入力）'}」に一致する利用者がいません。申請を差し戻して修正を依頼してください。`);
    }
    subject = found;
  }

  const calendar = await businessCalendar(ctx);
  const approvedOn = jstDateKey(input.at);
  const assets = subject && template.tasks.some((task) => task.check === 'asset_recall')
    ? await rows<{ id: string; asset_tag: string; name: string }>(statement(ctx,
      `SELECT id,asset_tag,name FROM assets WHERE assigned_user_id = ? ORDER BY asset_tag LIMIT ${maxRecalledAssets}`,
      subject.id))
    : [];
  const seats = subject && template.tasks.some((task) => task.check === 'license_recall')
    ? await seatsHeldBy(ctx, subject.id)
    : [];
  const details = input.fields
    .filter((entry) => !entry.approvalOnly && answer(entry.key))
    .map((entry) => `${entry.label}：${answer(entry.key)}`);

  const tasks: PlannedTask[] = [];
  for (const [position, task] of template.tasks.entries()) {
    if (starter && equipment.has(task.key)) {
      if (!Array.isArray(selected) || !selected.includes(equipment.get(task.key))) continue;
    }
    const groupId = await resolvedGroup(ctx, task.groupId);
    if (!groupId) {
      throw new HttpError(409, 'TASK_GROUP_UNAVAILABLE',
        `作業「${task.title}」の担当グループが有効ではありません。作業テンプレートを確認してください。`);
    }
    const base = task.dueField === 'approval' ? approvedOn : answer(task.dueField);
    const baseDate = /^\d{4}-\d{2}-\d{2}$/.test(base) ? base : approvedOn;
    let dueOn: string;
    try {
      dueOn = addBusinessDays(calendar, baseDate, task.dueOffset);
    } catch (error) {
      if (error instanceof SlaConfigError) dueOn = approvedOn;
      else throw error;
    }
    const lines = [`申請「${input.requestTitle}」の作業です。`];
    if (task.note) lines.push('', task.note);
    lines.push('', `期日：${dueOn}`);
    if (subject) lines.push(`対象者：${subject.name}（${subject.email}）`);
    if (task.check === 'asset_recall') {
      lines.push('', assets.length ? '回収する資産：' : '回収する資産：承認時点で対象者に割り当てられた資産はありません。');
      for (const asset of assets) lines.push(`- ${asset.asset_tag} ${asset.name}`);
    }
    if (task.check === 'account_disabled') lines.push('', '対象者の利用者が無効になると完了できます。');
    if (task.check === 'license_recall') {
      lines.push('', seats.length ? '解除するライセンス（承認時点）：' : '解除するライセンス：承認時点で対象者に割り当てられた席はありません。');
      for (const seat of seats) lines.push(`- ${seat.name}`);
      lines.push('', 'SaaS ライセンス台帳で対象者の席がすべて解除されると完了できます。');
    }
    if (details.length) lines.push('', ...details);
    tasks.push({
      id: crypto.randomUUID(), key: task.key, position, taskTitle: task.title,
      title: `${input.requestTitle}：${task.title}`.slice(0, 140),
      groupId, dueOn, check: task.check, description: lines.join('\n').slice(0, 8000),
    });
  }
  return { itemId: input.itemId, revision: row.revision, subject, tasks, assets };
}

// Resolve inside each ticket INSERT. A missing eligible agent leaves the
// ticket in the group queue. A configured on-call rotation has priority.
export function catalogAssignment(ctx:Context, group:string, item?:string) {
  if (!ctx.company?.contractorDemo || !item || !(item.startsWith('trial-') ||
      ['contract-start','contract-end'].includes(item))) return {sql:'NULL',args:[]};
  return {sql:`COALESCE(${oncallAt('?',nowSql,ticketParticipant(true,'ou.id'))},
    (SELECT a.id FROM memberships m JOIN users a ON a.id=m.user_id
      JOIN support_groups g ON g.id=m.group_id AND g.active=1
      WHERE m.group_id=? AND a.active=1 AND a.role='agent'
        AND ${ticketParticipant(true,'a.id')} AND NOT ${absentAt('a.id',nowSql)}
      ORDER BY (SELECT count(*) FROM tickets load WHERE load.assignee_id=a.id
        AND load.status IN ('open','pending')),a.id LIMIT 1))`,args:[group,group]};
}

/** Child task statements for the approval batch, after the parent ticket insert. */
export function fulfillmentStatements(ctx: Context, event: string, now: string, plan: FulfillmentPlan, parent: {
  ticketId: string; requestId: string; requesterId: string; category: string;
}) {
  const writes: D1PreparedStatement[] = [];
  for (const task of plan.tasks) {
    const assignment=catalogAssignment(ctx,task.groupId,plan.itemId);
    writes.push(statement(ctx, `INSERT INTO tickets
      (id, requester_id, title, description, category, impact, urgency, group_id, routing_source,
       created_at, updated_at, kind, parent_ticket_id, assignee_id)
      SELECT ?, ?, ?, ?, ?, 1, 1, ?, 'catalog', ?, ?, 'request', ?, ${assignment.sql} WHERE ${committed}`,
    task.id, parent.requesterId, task.title, task.description, parent.category, task.groupId,
    now, now, parent.ticketId, ...assignment.args, event));
    writes.push(statement(ctx, `INSERT INTO ticket_tasks
      (ticket_id,parent_ticket_id,request_id,template_item_id,template_revision,task_key,position,title,
       due_on,check_kind,subject_user_id,created_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
    task.id, parent.ticketId, parent.requestId, plan.itemId, plan.revision, task.key, task.position,
    task.taskTitle, task.dueOn, task.check, task.check === 'none' ? null : plan.subject?.id ?? null, now, event));
    if (task.check !== 'asset_recall' || !plan.subject) continue;
    for (const asset of plan.assets) {
      // Linked only while the asset is still the subject's in this batch.
      const still = `EXISTS (SELECT 1 FROM assets a WHERE a.id = ? AND a.assigned_user_id = ?)`;
      writes.push(statement(ctx, `INSERT OR IGNORE INTO asset_tickets (asset_id,ticket_id,linked_by,linked_at)
        SELECT ?,?,?,? WHERE ${committed} AND ${still}`,
      asset.id, task.id, ctx.actor.id, now, event, asset.id, plan.subject.id));
      writes.push(statement(ctx, `INSERT INTO asset_history
        (id,asset_id,kind,actor_id,event_id,from_status,to_status,from_user_id,to_user_id,detail,occurred_at)
        SELECT ?,?,'ticket_link',?,?,NULL,NULL,NULL,NULL,
          json_object('ticketId',?,'number',(SELECT number FROM tickets WHERE id = ?),'kind','request','title',?,
            'source','fulfillment'),?
        WHERE ${committed} AND ${still}`,
      crypto.randomUUID(), asset.id, ctx.actor.id, event, task.id, task.id, task.title, now, event,
      asset.id, plan.subject.id));
    }
  }
  return writes;
}

// ---------------------------------------------------------------------------
// Resolution guards
// ---------------------------------------------------------------------------

const openChildren = (alias: string) => `EXISTS (SELECT 1 FROM tickets child
  WHERE child.parent_ticket_id = ${alias}.id AND child.status IN ('open','pending')
  AND child.merged_into_id IS NULL)`;
const unmetCheck = (alias: string) => `EXISTS (SELECT 1 FROM ticket_tasks task WHERE task.ticket_id = ${alias}.id
  AND ((task.check_kind = 'asset_recall' AND EXISTS (
      SELECT 1 FROM assets held WHERE held.assigned_user_id = task.subject_user_id))
    OR (task.check_kind = 'account_disabled' AND EXISTS (
      SELECT 1 FROM users subject WHERE subject.id = task.subject_user_id AND subject.active = 1))
    OR (task.check_kind = 'license_recall' AND EXISTS (
      SELECT 1 FROM saas_license_assignments seat WHERE seat.user_id = task.subject_user_id
        AND seat.released_at IS NULL))))`;

// Older work tickets may already have been created with a partial template.
// Never infer completion from the remaining children alone.
export function equipmentGate(ctx:Context,alias:string) {
  if (!ctx.company?.contractorDemo) return '';
  return ` AND NOT EXISTS (
    SELECT 1 FROM catalog_requests cr
    JOIN catalog_submissions sub ON sub.request_id=cr.id AND sub.content_version=cr.content_version
    JOIN json_each(sub.answers_json,'$.equipment') selected
    WHERE cr.ticket_id=${alias}.id AND cr.item_id='trial-starter'
      AND NOT EXISTS (SELECT 1 FROM ticket_tasks task
        JOIN json_each('${JSON.stringify(Object.fromEntries(equipment))}') expected ON expected.key=task.task_key
        WHERE task.parent_ticket_id=cr.ticket_id AND task.request_id=cr.id AND expected.value=selected.value)
  )`;
}

export function tasksComplete(alias: string) {
  return `(NOT ${openChildren(alias)} AND NOT ${unmetCheck(alias)})`;
}

/**
 * Gate fragment for a status write: moving a ticket into resolved/closed from
 * an open state needs no open child task and a met completion check. Binds
 * the new status once.
 */
export function taskResolutionGate(alias = 't') {
  return `(? NOT IN ('resolved','closed') OR ${alias}.status IN ('resolved','closed')
    OR ${tasksComplete(alias)})`;
}

interface BlockRow {
  open_tasks: number;
  check_kind: CheckKind | null;
  held_assets: number;
  held_seats: number;
  subject_active: number | null;
  subject_name: string | null;
}

/** The reason a ticket cannot be resolved now, or null. */
export async function taskResolutionBlock(ctx: Context, ticketId: string) {
  if (ctx.company?.contractorDemo && !await statement(ctx,
    `SELECT 1 FROM tickets t WHERE t.id=?${equipmentGate(ctx,'t')}`,ticketId).first()) {
    return {code:'TASKS_INCOMPLETE',message:'選択した機器の作業が不足しています。管理者に確認してください。'};
  }
  const row = await statement(ctx, `SELECT
      (SELECT count(*) FROM tickets child WHERE child.parent_ticket_id = t.id
        AND child.status IN ('open','pending') AND child.merged_into_id IS NULL) AS open_tasks,
      task.check_kind,
      (SELECT count(*) FROM assets held WHERE held.assigned_user_id = task.subject_user_id) AS held_assets,
      (SELECT count(*) FROM saas_license_assignments seat WHERE seat.user_id = task.subject_user_id AND seat.released_at IS NULL) AS held_seats,
      subject.active AS subject_active, subject.name AS subject_name
    FROM tickets t LEFT JOIN ticket_tasks task ON task.ticket_id = t.id
    LEFT JOIN users subject ON subject.id = task.subject_user_id
    WHERE t.id = ?`, ticketId).first<BlockRow>();
  const block=blockReason(row);
  if (!block && ctx.company && await statement(ctx,
      'SELECT 1 FROM surf_pending_loans WHERE parent=? OR task=?',ticketId,ticketId).first()) {
    return {code:'EQUIPMENT_PENDING',message:'貸与機器の引当または受領確認が必要です。親票で確認してください。'};
  }
  return block;
}

function blockReason(row: BlockRow | null) {
  if (!row) return null;
  if (Number(row.open_tasks) > 0) {
    return { code: 'TASKS_OPEN', message: `未解決の作業が${row.open_tasks}件あります。すべての作業を解決してから解決してください。` };
  }
  if (row.check_kind === 'asset_recall' && Number(row.held_assets) > 0) {
    return { code: 'ASSETS_OUTSTANDING',
      message: `${row.subject_name ?? '対象者'}さんに割り当てられた資産が${row.held_assets}件残っています。資産台帳で割り当てを外してから解決してください。` };
  }
  if (row.check_kind === 'license_recall' && Number(row.held_seats) > 0) {
    return { code: 'LICENSES_OUTSTANDING',
      message: `${row.subject_name ?? '対象者'}さんに割り当てられた SaaS ライセンスの席が${row.held_seats}件残っています。ライセンス台帳で解除してから解決してください。` };
  }
  if (row.check_kind === 'account_disabled' && Number(row.subject_active) === 1) {
    return { code: 'ACCOUNT_ACTIVE',
      message: `${row.subject_name ?? '対象者'}さんの利用者がまだ有効です。ID 基盤で停止し、同期で無効になってから解決してください。` };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Ticket detail
// ---------------------------------------------------------------------------

interface ChildRow {
  id: string;
  number: number;
  title: string;
  task_title: string;
  status: string;
  due_on: string;
  check_kind: CheckKind;
  group_name: string;
  assignee: string | null;
  can_open: number;
}

/**
 * Task information for the ticket detail. A parent lists its tasks (the
 * requester sees title, state and due date only); a staff member reading a
 * task sees its parent, due date, check and what still blocks resolution.
 */
export async function ticketTaskDetail(ctx: Context, ticket: {
  id: string; parent_ticket_id?: unknown; has_tasks?: unknown; can_manage?: unknown;
}) {
  const staff = Boolean(ticket.can_manage);
  const out: Record<string, unknown> = {};
  const reads: D1PreparedStatement[] = [];
  if (Number(ticket.has_tasks) === 1) {
    reads.push(statement(ctx, `SELECT c.id,c.number,c.title,k.title AS task_title,c.status,k.due_on,k.check_kind,
        g.name AS group_name,assigned.name AS assignee,${staffTicketAs('c')} AS can_open
      FROM ticket_tasks k JOIN tickets c ON c.id = k.ticket_id JOIN support_groups g ON g.id = c.group_id
      LEFT JOIN users assigned ON assigned.id = c.assignee_id JOIN users u ON ${activeActor}
      WHERE k.parent_ticket_id = ? ORDER BY k.position`, ctx.actor.id, ticket.id));
  }
  const isTask = staff && typeof ticket.parent_ticket_id === 'string' && ticket.parent_ticket_id;
  if (isTask) {
    reads.push(statement(ctx, `SELECT k.title AS task_title,k.due_on,k.check_kind,k.template_revision,
        p.id AS parent_id,p.number AS parent_number,p.title AS parent_title,${staffTicketAs('p')} AS parent_visible,
        subject.id AS subject_id,subject.name AS subject_name,subject.email AS subject_email,
        subject.active AS subject_active,
        (SELECT count(*) FROM assets held WHERE held.assigned_user_id = k.subject_user_id) AS held_assets,
        (SELECT count(*) FROM saas_license_assignments seat WHERE seat.user_id = k.subject_user_id AND seat.released_at IS NULL) AS held_seats,
        0 AS open_tasks
      FROM ticket_tasks k JOIN tickets p ON p.id = k.parent_ticket_id
      LEFT JOIN users subject ON subject.id = k.subject_user_id JOIN users u ON ${activeActor}
      WHERE k.ticket_id = ?`, ctx.actor.id, ticket.id));
  }
  if (!reads.length) return out;
  const results = await ctx.db.batch<Record<string, unknown>>(reads);
  let next = 0;
  if (Number(ticket.has_tasks) === 1) {
    const children = results[next++].results as unknown as ChildRow[];
    const open = children.filter((child) => child.status === 'open' || child.status === 'pending').length;
    out.tasks = children.map((child) => staff ? {
      id: child.can_open ? child.id : null, number: child.can_open ? child.number : null,
      title: child.task_title, status: child.status, due_on: child.due_on, check: child.check_kind,
      group: child.group_name, assignee: child.assignee,
    } : { title: child.task_title, status: child.status, due_on: child.due_on });
    out.task_summary = { total: children.length, open };
    if (staff && open > 0) {
      out.resolution_block = blockReason({
        open_tasks: open, check_kind: null, held_assets: 0, held_seats: 0, subject_active: null, subject_name: null,
      });
    }
  }
  if (isTask) {
    const task = results[next]?.results[0] as Record<string, unknown> | undefined;
    if (task) {
      out.task = {
        title: task.task_title, due_on: task.due_on, check: task.check_kind,
        template_revision: task.template_revision,
        parent: task.parent_visible ? { id: task.parent_id, number: task.parent_number, title: task.parent_title } : null,
        subject: task.subject_id ? {
          name: task.subject_name, email: task.subject_email, active: Number(task.subject_active) === 1,
          held_assets: Number(task.held_assets), held_seats: Number(task.held_seats),
        } : null,
      };
      out.resolution_block = blockReason(task as unknown as BlockRow);
    }
  }
  return out;
}

export function fulfillmentDetail(plan: FulfillmentPlan | null): Value {
  return plan ? JSON.stringify({ revision: plan.revision, tasks: plan.tasks.map((task) => task.id) }) : null;
}

