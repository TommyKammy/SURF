/**
 * Ticket automation rules (SMB operations automation, item 1).
 *
 * Administrators keep one ordered draft rule set, try it against recent
 * tickets without writing, and publish it as an immutable revision. A
 * published rule is "trigger -> conditions -> actions":
 *
 * - triggers: ticket created (web intake and inbound mail), ticket updated by
 *   staff (PATCH /tickets/:id), and ticket idle (the scheduled scan).
 * - conditions are a fixed set of fields, compiled to one SQL predicate over
 *   the ticket and its requester. Values are always bound parameters.
 * - actions set the group, assign (fixed / round robin / fewest open), set
 *   the priority, add labels and leave a staff-only note on the run record.
 *   Public replies are deliberately not an action.
 *
 * Rules run in the same D1 batch as the operation that triggered them, after
 * its own write, in rule order and against the ticket as earlier rules left
 * it. Every applied rule appends an automation_runs row tied to that
 * operation's event, so nothing is applied unless the operation committed.
 * Automation never re-triggers automation: rules are evaluated once per
 * operation, at most `maxAppliedPerTicket` rules apply to a ticket per
 * operation, and an idle rule applies once per idle period of a ticket.
 */
import { ticketParticipant } from './company.js';
import { conflict, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import { categories, statuses } from './domain.js';
import { absentAt, nowSql, oncallAt, standInAt } from './absences.js';
import {
  activeActor, actorSource, commit, committed, replayed, rows, staffTicket, statement, type Context, type Value,
} from './store.js';

export const triggers = ['ticket.created', 'ticket.updated', 'ticket.idle'] as const;
export type Trigger = typeof triggers[number];
const assignModes = ['none', 'fixed', 'round_robin', 'least_open', 'oncall'] as const;
type AssignMode = typeof assignModes[number];
const kinds = ['incident', 'request'] as const;
const assignedStates = ['any', 'unassigned', 'assigned'] as const;

export const maxRules = 40;
export const maxAppliedPerTicket = 10;
const scanLimit = 100;
const previewLimit = 50;
const minIdleMinutes = 5;
const maxIdleMinutes = 525_600;

// Priority is generated from impact x urgency. Setting a priority picks the
// smallest pair that produces it (see tickets.priority in 0001_core.sql).
export const priorityPairs: Record<number, readonly [number, number]> = {
  1: [3, 3], 2: [2, 2], 3: [1, 2], 4: [1, 1],
};

export interface RuleConditions {
  categories: string[];
  kinds: string[];
  priorities: number[];
  groupIds: string[];
  assigned: typeof assignedStates[number];
  statuses: string[];
  keywords: string[];
  departments: string[];
  idleMinutes: number | null;
}

export interface RuleActions {
  groupId: string | null;
  assign: AssignMode;
  assigneeId: string | null;
  priority: number | null;
  labelIds: string[];
  note: string;
}

export interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  trigger: Trigger;
  stop: boolean;
  conditions: RuleConditions;
  actions: RuleActions;
}

interface Loaded { revision: number; rules: Rule[] }

/** Facts known before the write, used only to skip rules that cannot match. */
export interface TicketFacts {
  category?: string;
  kind?: string;
  text?: string;
  department?: string | null;
}

type Db = { prepare(query: string): D1PreparedStatement };

const ruleId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function record(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid(`${label}を確認してください。`);
  return value as Record<string, unknown>;
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[], label: string) {
  if (Object.keys(value).some((key) => !keys.includes(key))) invalid(`${label}の項目を確認してください。`);
}

function list(value: unknown, label: string, max: number): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) return invalid(`${label}は最大${max}件です。`);
  return value;
}

function textList(value: unknown, label: string, max: number, maxLength: number): string[] {
  return [...new Set(list(value, label, max).map((entry) => field(entry, label, maxLength)))];
}

function choiceList<T extends string>(value: unknown, allowed: readonly T[], label: string): T[] {
  const values = list(value, label, allowed.length);
  if (values.some((entry) => !allowed.includes(entry as T))) invalid(`${label}の選択を確認してください。`);
  return [...new Set(values as T[])];
}

function flag(value: unknown, label: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') return invalid(`${label}は true/false で指定してください。`);
  return value;
}

function parseRule(value: unknown, index: number): Rule {
  const label = `ルール${index + 1}`;
  const input = record(value, label);
  onlyKeys(input, ['id', 'name', 'enabled', 'trigger', 'stop', 'conditions', 'actions'], label);
  if (typeof input.id !== 'string' || !ruleId.test(input.id)) invalid(`${label}のIDを確認してください。`);
  const trigger = triggers.find((entry) => entry === input.trigger);
  if (!trigger) return invalid(`${label}のきっかけを選択してください。`);
  const conditionInput = record(input.conditions ?? {}, `${label}の条件`);
  onlyKeys(conditionInput, ['categories', 'kinds', 'priorities', 'groupIds', 'assigned', 'statuses',
    'keywords', 'departments', 'idleMinutes'], `${label}の条件`);
  const priorities = list(conditionInput.priorities, `${label}の優先度`, 4);
  if (priorities.some((entry) => typeof entry !== 'number' || !priorityPairs[entry])) {
    invalid(`${label}の優先度は P1〜P4 から選択してください。`);
  }
  const assigned = conditionInput.assigned === undefined
    ? 'any' : assignedStates.find((entry) => entry === conditionInput.assigned);
  if (!assigned) return invalid(`${label}の担当状態を確認してください。`);
  const ruleStatuses = choiceList(conditionInput.statuses, statuses, `${label}の状態`);
  let idleMinutes: number | null = null;
  if (trigger === 'ticket.idle') {
    if (conditionInput.idleMinutes === undefined || conditionInput.idleMinutes === null) {
      invalid(`${label}は更新がない時間（分）を指定してください。`);
    }
    if (typeof conditionInput.idleMinutes !== 'number' || !Number.isSafeInteger(conditionInput.idleMinutes)
      || conditionInput.idleMinutes < minIdleMinutes || conditionInput.idleMinutes > maxIdleMinutes) {
      invalid(`${label}の時間は ${minIdleMinutes}〜${maxIdleMinutes} 分で指定してください。`);
    }
    idleMinutes = conditionInput.idleMinutes as number;
    if (ruleStatuses.some((status) => status !== 'open' && status !== 'pending')) {
      invalid(`${label}の時間経過は未解決（対応中・保留）のチケットだけを対象にできます。`);
    }
  } else if (conditionInput.idleMinutes !== undefined && conditionInput.idleMinutes !== null) {
    invalid(`${label}の時間は「更新がないまま時間が経過」のときだけ指定できます。`);
  }
  if (trigger === 'ticket.created' && ruleStatuses.length) {
    invalid(`${label}の起票時は状態を条件にできません。`);
  }
  const conditions: RuleConditions = {
    categories: choiceList(conditionInput.categories, categories, `${label}のカテゴリ`),
    kinds: choiceList(conditionInput.kinds, kinds, `${label}の種別`),
    priorities: [...new Set(priorities as number[])].sort(),
    groupIds: textList(conditionInput.groupIds, `${label}の担当グループ`, 20, 80),
    assigned,
    statuses: ruleStatuses,
    keywords: textList(conditionInput.keywords, `${label}のキーワード`, 10, 40),
    departments: textList(conditionInput.departments, `${label}の部署`, 10, 80),
    idleMinutes,
  };

  const actionInput = record(input.actions ?? {}, `${label}の処理`);
  onlyKeys(actionInput, ['groupId', 'assign', 'assigneeId', 'priority', 'labelIds', 'note'], `${label}の処理`);
  const assign = actionInput.assign === undefined
    ? 'none' : assignModes.find((entry) => entry === actionInput.assign);
  if (!assign) return invalid(`${label}の割り当て方法を確認してください。`);
  const assigneeId = assign === 'fixed' ? field(actionInput.assigneeId, `${label}の担当者`, 80) : null;
  if (assign !== 'fixed' && actionInput.assigneeId !== undefined && actionInput.assigneeId !== null) {
    invalid(`${label}の担当者は「担当者を指定」のときだけ選択できます。`);
  }
  const priority = actionInput.priority === undefined || actionInput.priority === null
    ? null : integer(actionInput.priority, 1, 4);
  const note = actionInput.note === undefined ? '' : field(actionInput.note, `${label}のメモ`, 500, 0);
  const actions: RuleActions = {
    groupId: actionInput.groupId === undefined || actionInput.groupId === null
      ? null : field(actionInput.groupId, `${label}の担当グループ`, 80),
    assign,
    assigneeId,
    priority,
    labelIds: textList(actionInput.labelIds, `${label}のラベル`, 10, 80),
    note,
  };
  if (!actions.groupId && actions.assign === 'none' && actions.priority === null
    && actions.labelIds.length === 0 && actions.note === '') {
    invalid(`${label}の処理を1つ以上指定してください。`);
  }
  return {
    id: input.id as string,
    name: field(input.name, `${label}の名前`, 80),
    enabled: flag(input.enabled, `${label}の有効`, true),
    trigger,
    stop: flag(input.stop, `${label}の停止`, false),
    conditions,
    actions,
  };
}

export function parseRules(value: unknown): Rule[] {
  if (!Array.isArray(value)) return invalid('ルールを配列で指定してください。');
  if (value.length > maxRules) return invalid(`ルールは最大${maxRules}件です。`);
  const rules = value.map(parseRule);
  if (new Set(rules.map((rule) => rule.id)).size !== rules.length) invalid('ルールのIDが重複しています。');
  return rules;
}

function placeholders(count: number) {
  return Array.from({ length: count }, () => '?').join(',');
}

/** Groups, staff and labels named by rules must exist and be usable now. */
async function checkReferences(ctx: Context, rules: Rule[]) {
  const groups = new Set<string>();
  const users = new Set<string>();
  const labels = new Set<string>();
  for (const rule of rules) {
    rule.conditions.groupIds.forEach((id) => groups.add(id));
    if (rule.actions.groupId) groups.add(rule.actions.groupId);
    if (rule.actions.assigneeId) users.add(rule.actions.assigneeId);
    rule.actions.labelIds.forEach((id) => labels.add(id));
  }
  const [groupRows, userRows, labelRows, memberRows] = await Promise.all([
    groups.size ? rows<{ id: string }>(statement(ctx, `SELECT id FROM support_groups
      WHERE active = 1 AND id IN (${placeholders(groups.size)})`, ...groups)) : [],
    users.size ? rows<{ id: string }>(statement(ctx, `SELECT id FROM users
      WHERE active = 1 AND role IN ('agent','admin') AND ${ticketParticipant(!!ctx.company,'users.id')} AND id IN (${placeholders(users.size)})`, ...users)) : [],
    labels.size ? rows<{ id: string }>(statement(ctx, `SELECT id FROM ticket_labels
      WHERE id IN (${placeholders(labels.size)})`, ...labels)) : [],
    users.size ? rows<{ user_id: string; group_id: string }>(statement(ctx, `SELECT m.user_id,m.group_id
      FROM memberships m JOIN support_groups g ON g.id = m.group_id AND g.active = 1
      WHERE m.user_id IN (${placeholders(users.size)})`, ...users)) : [],
  ]);
  const knownGroups = new Set(groupRows.map((row) => row.id));
  const knownUsers = new Set(userRows.map((row) => row.id));
  const knownLabels = new Set(labelRows.map((row) => row.id));
  rules.forEach((rule, index) => {
    const label = `ルール${index + 1}（${rule.name}）`;
    for (const id of [...rule.conditions.groupIds, ...(rule.actions.groupId ? [rule.actions.groupId] : [])]) {
      if (!knownGroups.has(id)) invalid(`${label}の担当グループが見つからないか無効です。`);
    }
    if (rule.actions.assigneeId) {
      if (!knownUsers.has(rule.actions.assigneeId)) invalid(`${label}の担当者が見つからないか無効です。`);
      const target = rule.actions.groupId;
      const member = memberRows.some((row) => row.user_id === rule.actions.assigneeId
        && (target === null || row.group_id === target));
      if (!member) invalid(`${label}の担当者が割り当て先グループに所属していません。`);
    }
    for (const id of rule.actions.labelIds) {
      if (!knownLabels.has(id)) invalid(`${label}のラベルが見つかりません。`);
    }
  });
}

interface Fragment { sql: string; args: Value[] }

function minutesAgo(now: string, minutes: number) {
  return new Date(Date.parse(now) - minutes * 60_000).toISOString();
}

/**
 * One SQL predicate over `t` (the ticket) and `requester`. Only whitelisted
 * columns appear in the SQL text; every value is a bound parameter.
 */
export function predicate(rule: Rule, now: string): Fragment {
  const parts: string[] = ['t.merged_into_id IS NULL'];
  const args: Value[] = [];
  const within = (column: string, values: readonly Value[]) => {
    if (!values.length) return;
    parts.push(`${column} IN (${placeholders(values.length)})`);
    args.push(...values);
  };
  const c = rule.conditions;
  within('t.category', c.categories);
  within('t.kind', c.kinds);
  within('t.priority', c.priorities);
  within('t.group_id', c.groupIds);
  within('requester.department', c.departments);
  if (rule.trigger === 'ticket.idle') {
    within('t.status', c.statuses.length ? c.statuses : ['open', 'pending']);
    parts.push('t.updated_at <= ?');
    args.push(minutesAgo(now, c.idleMinutes ?? maxIdleMinutes));
  } else {
    within('t.status', c.statuses);
  }
  if (c.assigned === 'unassigned') parts.push('t.assignee_id IS NULL');
  if (c.assigned === 'assigned') parts.push('t.assignee_id IS NOT NULL');
  if (c.keywords.length) {
    parts.push(`(${c.keywords.map(() =>
      `instr(lower(t.title || char(10) || t.description), lower(?)) > 0`).join(' OR ')})`);
    args.push(...c.keywords);
  }
  return { sql: parts.join(' AND '), args };
}

/** Skip rules that cannot match facts already known before the write. */
function mayMatch(rule: Rule, facts: TicketFacts) {
  const c = rule.conditions;
  if (facts.category !== undefined && c.categories.length && !c.categories.includes(facts.category)) return false;
  if (facts.kind !== undefined && c.kinds.length && !c.kinds.includes(facts.kind)) return false;
  if (facts.department !== undefined && c.departments.length
    && (facts.department === null || !c.departments.includes(facts.department))) return false;
  if (facts.text !== undefined && c.keywords.length) {
    const text = facts.text.toLowerCase();
    if (!c.keywords.some((keyword) => text.includes(keyword.toLowerCase()))) return false;
  }
  return true;
}

/** Open tickets counted per member for least-open assignment. */
export const leastOpenCap = 100;

const revisionCache = new Map<number, Rule[]>();

export async function loadPublished(db: Db): Promise<Loaded | null> {
  const row = await db.prepare(`SELECT r.revision,r.rules FROM automation_state s
    JOIN automation_revisions r ON r.revision = s.current_revision WHERE s.id = 1`)
    .first<{ revision: number; rules: string }>();
  if (!row) return null;
  let rules = revisionCache.get(row.revision);
  if (!rules) {
    rules = JSON.parse(row.rules) as Rule[];
    revisionCache.set(row.revision, rules);
  }
  return { revision: row.revision, rules };
}

/** Published rules for a trigger, or null when none can apply. */
export async function automationFor(db: Db, trigger: Trigger): Promise<Loaded | null> {
  const loaded = await loadPublished(db);
  if (!loaded) return null;
  const rules = loaded.rules.filter((rule) => rule.enabled && rule.trigger === trigger);
  return rules.length ? { revision: loaded.revision, rules } : null;
}

// Members who are absent now are not assigned (item 8).
const memberBase = (group: string, scoped:boolean) => `FROM memberships m
  JOIN users a ON a.id = m.user_id AND a.active = 1 AND a.role IN ('agent','admin')
  JOIN support_groups sg ON sg.id = m.group_id AND sg.active = 1
  WHERE m.group_id = ${group} AND ${ticketParticipant(scoped,'a.id')} AND NOT ${absentAt('m.user_id', nowSql)}`;

/**
 * The values one rule leaves on the ticket, computed from `t0` (the ticket as
 * the previous statement left it) in a single SELECT, so the assignee choice
 * is evaluated once per rule and only when the rule ran.
 */
function pickFor(a: RuleActions, scoped:boolean): Fragment {
  // G: the group after this rule. A changed group keeps the assignee only
  // when they are a member of it; an unchanged group keeps the assignee.
  const group: Fragment = a.groupId
    ? {
      sql: `(CASE WHEN EXISTS (SELECT 1 FROM support_groups g WHERE g.id = ? AND g.active = 1)
        THEN ? ELSE t0.group_id END)`,
      args: [a.groupId, a.groupId],
    }
    : { sql: 't0.group_id', args: [] };
  const isMember = (user: Fragment): Fragment => ({
    sql: `EXISTS (SELECT 1 ${memberBase(group.sql, scoped)} AND m.user_id = ${user.sql})`,
    args: [...group.args, ...user.args],
  });
  const kept: Fragment = a.groupId
    ? (() => {
      const member = isMember({ sql: 't0.assignee_id', args: [] });
      return {
        sql: `(CASE WHEN ${group.sql} = t0.group_id THEN t0.assignee_id
          WHEN t0.assignee_id IS NOT NULL AND ${member.sql} THEN t0.assignee_id ELSE NULL END)`,
        args: [...group.args, ...member.args],
      };
    })()
    : { sql: 't0.assignee_id', args: [] };
  let assignee: Fragment = kept;
  if (a.assign === 'fixed' && a.assigneeId) {
    // An absent assignee hands the ticket to their stand-in when the stand-in
    // is in the group; otherwise the rule leaves the assignee as it was.
    const member = isMember({ sql: '?', args: [a.assigneeId] });
    const standIn: Fragment = { sql: standInAt('?', nowSql), args: [a.assigneeId] };
    const standInMember = isMember(standIn);
    assignee = {
      sql: `(CASE WHEN ${member.sql} THEN ? WHEN ${standInMember.sql} THEN ${standIn.sql} ELSE ${kept.sql} END)`,
      args: [...member.args, a.assigneeId, ...standInMember.args, ...standIn.args, ...kept.args],
    };
  } else if (a.assign === 'oncall') {
    assignee = {
      sql: `COALESCE(${oncallAt(group.sql, nowSql, ticketParticipant(scoped,'ou.id'))}, ${kept.sql})`,
      args: [...group.args, ...kept.args],
    };
  } else if (a.assign === 'round_robin') {
    assignee = {
      sql: `COALESCE(
        (SELECT m.user_id ${memberBase(group.sql, scoped)} AND m.user_id > COALESCE(
          (SELECT c.last_user_id FROM automation_cursors c WHERE c.group_id = ${group.sql}), '')
          ORDER BY m.user_id LIMIT 1),
        (SELECT m.user_id ${memberBase(group.sql, scoped)} ORDER BY m.user_id LIMIT 1),
        ${kept.sql})`,
      args: [...group.args, ...group.args, ...group.args, ...kept.args],
    };
  } else if (a.assign === 'least_open') {
    // Merged tickets are closed, so the status filter alone is the open load
    // and the count is answered from the ticket_assignee index. The count
    // stops at leastOpenCap: members at the cap count as equally loaded, so
    // a create reads at most that many index entries per member.
    assignee = {
      sql: `COALESCE((SELECT m.user_id ${memberBase(group.sql, scoped)}
        ORDER BY (SELECT count(*) FROM (SELECT 1 FROM tickets x WHERE x.assignee_id = m.user_id
          AND x.status IN ('open','pending') LIMIT ${leastOpenCap})), m.user_id LIMIT 1),
        ${kept.sql})`,
      args: [...group.args, ...kept.args],
    };
  }
  const pair = a.priority === null ? null : priorityPairs[a.priority];
  const impact: Fragment = pair
    ? { sql: '(CASE WHEN t0.priority = ? THEN t0.impact ELSE ? END)', args: [a.priority, pair[0]] }
    : { sql: 't0.impact', args: [] };
  const urgency: Fragment = pair
    ? { sql: '(CASE WHEN t0.priority = ? THEN t0.urgency ELSE ? END)', args: [a.priority, pair[1]] }
    : { sql: 't0.urgency', args: [] };
  return {
    sql: `${group.sql} AS g, ${assignee.sql} AS a, ${impact.sql} AS i, ${urgency.sql} AS u`,
    args: [...group.args, ...assignee.args, ...impact.args, ...urgency.args],
  };
}

/**
 * The statements that apply one rule to one ticket. The run row is inserted
 * only when the operation committed, the ticket matches now, no earlier rule
 * of this operation stopped processing and the per-operation limit is not
 * reached; the field update requires that run row. Labels, SLA targets, the
 * round-robin position and the result snapshot follow once per ticket in
 * `ticketTail`, since no condition reads them.
 */
function ruleStatements(db: Db, input: {
  event: string; now: string; revision: number; rule: Rule; ticketId: string; trigger: Trigger;
  afterStop: boolean; limited: boolean; scoped:boolean;
}): D1PreparedStatement[] {
  const { event, now, revision, rule, ticketId, trigger, afterStop, limited } = input;
  const runId = crypto.randomUUID();
  const where = predicate(rule, now);
  const idle = trigger === 'ticket.idle';
  const plan = {
    groupId: rule.actions.groupId,
    assign: rule.actions.assign,
    assigneeId: rule.actions.assigneeId,
    priority: rule.actions.priority,
    labelIds: rule.actions.labelIds,
  };
  const statements: D1PreparedStatement[] = [
    db.prepare(`INSERT OR IGNORE INTO automation_runs
      (id,event_id,revision,rule_id,rule_name,ticket_id,trigger,basis,stop,actions,note,created_at)
      SELECT ?,?,?,?,?,t.id,?,${idle ? `'idle:' || t.updated_at` : '?'},?,?,?,?
      FROM tickets t JOIN users requester ON requester.id = t.requester_id
      WHERE t.id = ? AND ${committed} AND ${where.sql}
      ${afterStop ? `AND NOT EXISTS (SELECT 1 FROM automation_runs r
        WHERE r.event_id = ? AND r.ticket_id = t.id AND r.stop = 1)` : ''}
      ${limited ? `AND (SELECT count(*) FROM automation_runs r WHERE r.event_id = ? AND r.ticket_id = t.id) < ?` : ''}`)
      .bind(runId, event, revision, rule.id, rule.name, trigger, ...(idle ? [] : [event]),
        rule.stop ? 1 : 0, JSON.stringify(plan), rule.actions.note, now, ticketId, event, ...where.args,
        ...(afterStop ? [event] : []), ...(limited ? [event, maxAppliedPerTicket] : [])),
  ];
  const a = rule.actions;
  if (a.groupId || a.assign !== 'none' || a.priority !== null) {
    const pick = pickFor(a,input.scoped);
    // An idle rule must not reset the idle clock it is measuring, so it keeps
    // updated_at; version still moves for optimistic concurrency. A rule that
    // changes nothing does not move the version either.
    statements.push(db.prepare(`UPDATE tickets SET group_id = pick.g, assignee_id = pick.a,
      impact = pick.i, urgency = pick.u, version = tickets.version + 1,
      updated_at = ${idle ? 'tickets.updated_at' : '?'}
      FROM (SELECT ${pick.sql} FROM tickets t0
        WHERE t0.id = ? AND EXISTS (SELECT 1 FROM automation_runs WHERE id = ?)) AS pick
      WHERE tickets.id = ? AND (tickets.group_id IS NOT pick.g OR tickets.assignee_id IS NOT pick.a
        OR tickets.impact IS NOT pick.i OR tickets.urgency IS NOT pick.u)`)
      .bind(...(idle ? [] : [now]), ...pick.args, ticketId, runId, ticketId));
  }
  return statements;
}

/** Once per ticket, after its rules: the effects no condition depends on. */
function ticketTail(db: Db, input: {
  event: string; now: string; ticketId: string; trigger: Trigger; rules: Rule[];
}): D1PreparedStatement[] {
  const { event, now, ticketId, trigger, rules } = input;
  const statements: D1PreparedStatement[] = [];
  const runs = `automation_runs r WHERE r.event_id = ? AND r.ticket_id = ?`;
  if (rules.some((rule) => rule.actions.labelIds.length)) {
    statements.push(db.prepare(`INSERT OR IGNORE INTO ticket_label_links(ticket_id,label_id,assigned_by,assigned_at)
      SELECT DISTINCT r.ticket_id,l.id,NULL,? FROM automation_runs r
      JOIN json_each(r.actions,'$.labelIds') j JOIN ticket_labels l ON l.id = j.value
      WHERE r.event_id = ? AND r.ticket_id = ?`).bind(now, event, ticketId));
  }
  if (trigger === 'ticket.created' && rules.some((rule) => rule.actions.priority !== null)) {
    // A priority set at intake is the ticket's priority from the start, so
    // its SLA targets follow it. Later changes keep the creation-time SLA,
    // like a manual priority change.
    statements.push(db.prepare(`UPDATE ticket_sla SET
      (priority,policy_revision,first_response_minutes,resolution_minutes) = (
        SELECT p.priority,p.policy_revision,p.first_response_minutes,p.resolution_minutes
        FROM tickets t JOIN sla_policies p ON p.priority = t.priority AND p.active = 1 WHERE t.id = ?)
      WHERE ticket_id = ? AND first_response_at IS NULL
      AND priority IS NOT (SELECT priority FROM tickets WHERE id = ?)
      AND EXISTS (SELECT 1 FROM ${runs} AND json_extract(r.actions,'$.priority') IS NOT NULL)
      AND EXISTS (SELECT 1 FROM tickets t JOIN sla_policies p ON p.priority = t.priority AND p.active = 1
        WHERE t.id = ?)`).bind(ticketId, ticketId, ticketId, event, ticketId, ticketId));
  }
  if (rules.some((rule) => rule.actions.assign === 'round_robin')) {
    statements.push(db.prepare(`INSERT INTO automation_cursors(group_id,last_user_id,updated_at)
      SELECT t.group_id,t.assignee_id,? FROM tickets t WHERE t.id = ? AND t.assignee_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM ${runs} AND json_extract(r.actions,'$.assign') = 'round_robin')
      ON CONFLICT(group_id) DO UPDATE SET last_user_id = excluded.last_user_id, updated_at = excluded.updated_at`)
      .bind(now, ticketId, event, ticketId));
  }
  statements.push(db.prepare(`INSERT OR IGNORE INTO automation_run_results(run_id,group_id,assignee_id,priority,created_at)
    SELECT r.id,t.group_id,t.assignee_id,t.priority,? FROM automation_runs r JOIN tickets t ON t.id = r.ticket_id
    WHERE r.event_id = ? AND r.ticket_id = ?`).bind(now, event, ticketId));
  return statements;
}

/** Every statement for one ticket: its rules in order, then the tail. */
function ticketStatements(ctx: Context, input: {
  event: string; now: string; revision: number; ticketId: string; trigger: Trigger; rules: Rule[];
}): D1PreparedStatement[] {
  if (!input.rules.length) return [];
  const db=ctx.db;
  // The stop check is needed only after a rule that can stop, and the count
  // only once more rules than the limit could apply to this ticket.
  return [
    ...input.rules.flatMap((rule, index) => ruleStatements(db, {
      ...input, rule, scoped:!!ctx.company,
      afterStop: input.rules.slice(0, index).some((earlier) => earlier.stop),
      limited: index >= maxAppliedPerTicket,
    })),
    ...ticketTail(db, input),
  ];
}

/** Statements for a created or updated ticket, appended after its own write. */
export function automationStatements(ctx: Context, loaded: Loaded | null, input: {
  event: string; now: string; ticketId: string; trigger: Trigger; facts?: TicketFacts;
}): D1PreparedStatement[] {
  if (!loaded) return [];
  const rules = loaded.rules
    .filter((rule) => rule.enabled && rule.trigger === input.trigger && mayMatch(rule, input.facts ?? {}));
  return ticketStatements(ctx, { ...input, revision: loaded.revision, rules });
}

async function sha256(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function requireAdmin(ctx: Context) {
  if (ctx.actor.role !== 'admin') forbidden();
}

interface DraftRow { rules: string; base_revision: number; version: number; updated_at: string; updated_by: string | null }

async function readDraft(ctx: Context) {
  const row = await statement(ctx, `SELECT d.rules,d.base_revision,d.version,d.updated_at,u.name AS updated_by
    FROM automation_draft d LEFT JOIN users u ON u.id = d.updated_by WHERE d.id = 1`).first<DraftRow>();
  if (!row) throw new HttpError(500, 'AUTOMATION_CONFIG_MISSING', '自動化の設定がありません。');
  return row;
}

async function automationOptions(ctx: Context) {
  const [groups, agents, labels, departments] = await ctx.db.batch([
    statement(ctx, `SELECT id,name FROM support_groups WHERE active = 1 ORDER BY name`),
    statement(ctx, `SELECT a.id,a.name,m.group_id FROM memberships m
      JOIN users a ON a.id = m.user_id AND a.active = 1 AND a.role IN ('agent','admin')
      JOIN support_groups g ON g.id = m.group_id AND g.active = 1
      WHERE ${ticketParticipant(!!ctx.company,'a.id')} ORDER BY a.name,m.group_id`),
    statement(ctx, `SELECT id,name,color FROM ticket_labels ORDER BY name`),
    statement(ctx, `SELECT DISTINCT department FROM users WHERE active = 1 AND department IS NOT NULL
      AND department != '' ORDER BY department`),
  ]);
  return {
    groups: groups.results,
    agents: agents.results,
    labels: labels.results,
    departments: (departments.results as Array<{ department: string }>).map((row) => row.department),
  };
}

async function recentRuns(ctx: Context, limit: number, ticketId?: string) {
  const filter = ticketId ? 'WHERE r.ticket_id = ?' : '';
  const args: Value[] = ticketId ? [ticketId, limit] : [limit];
  return rows<Record<string, unknown>>(statement(ctx, `SELECT r.id,r.revision,r.rule_id,r.rule_name,r.trigger,
    r.ticket_id,t.number,t.title,r.actions,r.note,r.created_at,res.group_id,g.name AS group_name,
    res.assignee_id,a.name AS assignee_name,res.priority
    FROM automation_runs r JOIN tickets t ON t.id = r.ticket_id
    LEFT JOIN automation_run_results res ON res.run_id = r.id
    LEFT JOIN support_groups g ON g.id = res.group_id
    LEFT JOIN users a ON a.id = res.assignee_id
    ${filter} ORDER BY r.created_at DESC,r.id DESC LIMIT ?`, ...args));
}

function runView(row: Record<string, unknown>) {
  let actions: unknown = {};
  try { actions = JSON.parse(String(row.actions)); } catch { /* keep empty */ }
  return { ...row, actions };
}

export async function automationRead(ctx: Context) {
  requireAdmin(ctx);
  const [draft, published, revisions, options, runs] = await Promise.all([
    readDraft(ctx),
    statement(ctx, `SELECT r.revision,r.rules,r.checksum,r.published_at,u.name AS published_by
      FROM automation_state s JOIN automation_revisions r ON r.revision = s.current_revision
      JOIN users u ON u.id = r.published_by WHERE s.id = 1`)
      .first<{ revision: number; rules: string; checksum: string; published_at: string; published_by: string }>(),
    rows<Record<string, unknown>>(statement(ctx, `SELECT r.revision,r.published_at,u.name AS published_by,
      json_array_length(r.rules) AS rule_count FROM automation_revisions r JOIN users u ON u.id = r.published_by
      ORDER BY r.revision DESC LIMIT 10`)),
    automationOptions(ctx),
    recentRuns(ctx, 30),
  ]);
  const draftRules = JSON.parse(draft.rules) as Rule[];
  return json({
    draft: {
      rules: draftRules,
      version: draft.version,
      baseRevision: draft.base_revision,
      updatedAt: draft.updated_at,
      updatedBy: draft.updated_by,
      changed: published ? draft.rules !== published.rules : draftRules.length > 0,
    },
    published: published ? {
      revision: published.revision,
      rules: JSON.parse(published.rules) as Rule[],
      publishedAt: published.published_at,
      publishedBy: published.published_by,
    } : null,
    revisions,
    options,
    runs: runs.map(runView),
    limits: { rules: maxRules, appliedPerTicket: maxAppliedPerTicket, idleMinutes: [minIdleMinutes, maxIdleMinutes] },
  });
}

export async function automationDraftUpdate(ctx: Context) {
  requireAdmin(ctx);
  const body = await jsonInput(ctx.request, ['version', 'rules']);
  const version = integer(body.version, 1, 2_147_483_647);
  const rules = parseRules(body.rules);
  const text = JSON.stringify(rules);
  const replay = await replayed(ctx, 'automation.draft.update', [version, text]);
  if (replay) return json({ ...replay, ...await draftPayload(ctx) });
  await checkReferences(ctx, rules);
  const result = await commit(ctx, {
    action: 'automation.draft.update', target: 'automation:draft', input: [version, text],
    gate: `SELECT 1 FROM users u JOIN automation_draft d ON d.id = 1
      WHERE ${activeActor} AND u.role = 'admin' AND d.version = ?`,
    gateArgs: [ctx.actor.id, version],
    detail: "json_object('fromVersion',?,'rules',?)",
    detailArgs: [version, rules.length],
    write: (event, now) => [statement(ctx, `UPDATE automation_draft SET rules = ?,version = version + 1,
      updated_by = ?,updated_at = ? WHERE id = 1 AND ${committed}`, text, ctx.actor.id, now, event)],
  });
  return json({ ...result, ...await draftPayload(ctx) });
}

async function draftPayload(ctx: Context) {
  const draft = await readDraft(ctx);
  return { draft: { rules: JSON.parse(draft.rules), version: draft.version, baseRevision: draft.base_revision,
    updatedAt: draft.updated_at, updatedBy: draft.updated_by } };
}

export async function automationPublish(ctx: Context) {
  requireAdmin(ctx);
  const body = await jsonInput(ctx.request, ['draftVersion']);
  const draftVersion = integer(body.draftVersion, 1, 2_147_483_647);
  const replay = await replayed(ctx, 'automation.publish', [draftVersion]);
  if (replay) return json(replay);
  const draft = await readDraft(ctx);
  if (draft.version !== draftVersion) return conflict();
  const rules = parseRules(JSON.parse(draft.rules));
  await checkReferences(ctx, rules);
  const text = JSON.stringify(rules);
  const checksum = await sha256(text);
  const current = await statement(ctx, `SELECT r.checksum FROM automation_state s
    JOIN automation_revisions r ON r.revision = s.current_revision WHERE s.id = 1`).first<{ checksum: string }>();
  if (current?.checksum === checksum) return invalid('下書きは公開中の版と同じです。');
  const latest = await statement(ctx, 'SELECT COALESCE(max(revision),0) AS revision FROM automation_revisions')
    .first<{ revision: number }>();
  const revision = (latest?.revision ?? 0) + 1;
  const result = await commit(ctx, {
    action: 'automation.publish', target: 'automation:rules', input: [draftVersion],
    gate: `SELECT 1 FROM users u JOIN automation_draft d ON d.id = 1
      WHERE ${activeActor} AND u.role = 'admin' AND d.version = ? AND d.rules = ?
      AND NOT EXISTS (SELECT 1 FROM automation_revisions WHERE revision = ?)`,
    gateArgs: [ctx.actor.id, draftVersion, draft.rules, revision],
    detail: "json_object('revision',?,'rules',?,'checksum',?)",
    detailArgs: [revision, rules.length, checksum],
    write: (event, now) => [
      statement(ctx, `INSERT INTO automation_revisions(revision,rules,checksum,published_by,published_at,event_id)
        SELECT ?,?,?,?,?,? WHERE ${committed}`, revision, text, checksum, ctx.actor.id, now, event, event),
      statement(ctx, `UPDATE automation_state SET current_revision = ?,version = version + 1,updated_at = ?
        WHERE id = 1 AND ${committed}`, revision, now, event),
      statement(ctx, `UPDATE automation_draft SET base_revision = ?,rules = ? WHERE id = 1 AND ${committed}`,
        revision, text, event),
    ],
  });
  return json({ ...result, revision }, result.replay ? 200 : 201);
}

/**
 * Read-only trial of the draft (or the published set) against the most
 * recently updated tickets. Each rule is judged on the ticket as it is now;
 * changes an earlier rule would make are not applied to later conditions.
 */
export async function automationPreview(ctx: Context, url: URL) {
  requireAdmin(ctx);
  const source = url.searchParams.get('source') === 'published' ? 'published' : 'draft';
  const now = new Date().toISOString();
  let rules: Rule[];
  if (source === 'published') {
    rules = (await loadPublished(ctx.db))?.rules ?? [];
  } else {
    rules = parseRules(JSON.parse((await readDraft(ctx)).rules));
  }
  const tickets = await rows<{ id: string; number: number; title: string; status: string; kind: string;
    group_name: string; assignee_name: string | null; priority: number; updated_at: string }>(statement(ctx,
    `SELECT t.id,t.number,t.title,t.status,t.kind,g.name AS group_name,a.name AS assignee_name,t.priority,t.updated_at
    FROM tickets t JOIN support_groups g ON g.id = t.group_id LEFT JOIN users a ON a.id = t.assignee_id
    WHERE t.merged_into_id IS NULL ORDER BY t.updated_at DESC,t.number DESC LIMIT ?`, previewLimit));
  const enabled = rules.filter((rule) => rule.enabled);
  const matches = new Map<string, string[]>();
  if (tickets.length && enabled.length) {
    const ids = tickets.map((ticket) => ticket.id);
    const results = await ctx.db.batch(enabled.map((rule) => {
      const where = predicate(rule, now);
      return statement(ctx, `SELECT t.id FROM tickets t JOIN users requester ON requester.id = t.requester_id
        WHERE t.id IN (${placeholders(ids.length)}) AND ${where.sql}`, ...ids, ...where.args);
    }));
    results.forEach((result, index) => {
      for (const row of result.results as Array<{ id: string }>) {
        const list = matches.get(row.id) ?? [];
        list.push(enabled[index].id);
        matches.set(row.id, list);
      }
    });
  }
  const byId = new Map(enabled.map((rule) => [rule.id, rule]));
  const ruleCounts = new Map<string, number>();
  const rows_ = tickets.map((ticket) => {
    const applied: string[] = [];
    for (const id of matches.get(ticket.id) ?? []) {
      if (applied.length >= maxAppliedPerTicket) break;
      applied.push(id);
      ruleCounts.set(id, (ruleCounts.get(id) ?? 0) + 1);
      if (byId.get(id)?.stop) break;
    }
    return { ...ticket, rules: applied.map((id) => ({ id, name: byId.get(id)?.name ?? id,
      trigger: byId.get(id)?.trigger })) };
  });
  return json({
    source,
    evaluatedAt: now,
    sample: tickets.length,
    tickets: rows_,
    rules: rules.map((rule) => ({ id: rule.id, name: rule.name, enabled: rule.enabled, trigger: rule.trigger,
      matched: ruleCounts.get(rule.id) ?? 0 })),
  });
}

async function scanOptions(ctx: Context) {
  if (!(ctx.request.headers.get('content-type') ?? '').includes('application/json')) return { manual: true };
  const body = await jsonInput(ctx.request, ['automatic']);
  if (body.automatic !== undefined && typeof body.automatic !== 'boolean') invalid('自動実行の指定を確認してください。');
  return { manual: body.automatic !== true };
}

/** Scheduled evaluation of idle rules. An empty automatic tick writes nothing. */
export async function automationScan(ctx: Context, nowOverride?: string) {
  requireAdmin(ctx);
  const { manual } = await scanOptions(ctx);
  const replay = await replayed(ctx, 'automation.scan', []);
  if (replay) return json({ ...replay, applied: 0 });
  const now = nowOverride ?? new Date().toISOString();
  const loaded = await automationFor(ctx.db, 'ticket.idle');
  const pairs: Array<{ rule: Rule; ticketId: string }> = [];
  if (loaded) {
    for (const rule of loaded.rules) {
      if (pairs.length >= scanLimit) break;
      const where = predicate(rule, now);
      const found = await rows<{ id: string }>(statement(ctx, `SELECT t.id FROM tickets t
        JOIN users requester ON requester.id = t.requester_id
        WHERE ${where.sql} AND NOT EXISTS (SELECT 1 FROM automation_runs r
          WHERE r.rule_id = ? AND r.ticket_id = t.id AND r.basis = 'idle:' || t.updated_at)
        ORDER BY t.updated_at,t.id LIMIT ?`, ...where.args, rule.id, scanLimit - pairs.length));
      for (const row of found) pairs.push({ rule, ticketId: row.id });
    }
  }
  if (!pairs.length && !manual) {
    return json({ operationId: null, targetId: 'automation:idle', replay: false, evaluatedAt: now, applied: 0 });
  }
  // Per ticket, rules keep their published order so "stop" means the same
  // thing as at create/update time.
  const order = new Map(loaded?.rules.map((rule, index) => [rule.id, index]) ?? []);
  const byTicket = new Map<string, Rule[]>();
  for (const { rule, ticketId } of pairs) byTicket.set(ticketId, [...(byTicket.get(ticketId) ?? []), rule]);
  for (const rules of byTicket.values()) rules.sort((left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0));
  let eventId = '';
  const result = await commit(ctx, {
    action: 'automation.scan', target: 'automation:idle', input: [],
    gate: `SELECT 1 FROM ${actorSource(ctx)} WHERE ${activeActor} AND u.role = 'admin'`,
    gateArgs: [ctx.actor.id],
    detail: "json_object('candidates',?,'revision',?)",
    detailArgs: [pairs.length, loaded?.revision ?? null],
    write: (event) => {
      eventId = event;
      return [...byTicket].flatMap(([ticketId, rules]) => ticketStatements(ctx, {
        event, now, revision: loaded!.revision, rules, ticketId, trigger: 'ticket.idle',
      }));
    },
  });
  const applied = await statement(ctx, 'SELECT count(*) AS n FROM automation_runs WHERE event_id = ?', eventId)
    .first<{ n: number }>();
  return json({ ...result, evaluatedAt: now, candidates: pairs.length, applied: applied?.n ?? 0 });
}

/** Applied rules for one ticket, for staff who can manage it. */
export async function ticketAutomationRuns(ctx: Context, ticketId: string) {
  const allowed = await statement(ctx, `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
    WHERE t.id = ? AND ${staffTicket}`, ctx.actor.id, ticketId).first();
  if (!allowed) return missing();
  const runs = await recentRuns(ctx, 50, ticketId);
  return json({ runs: runs.map(runView) });
}

export function automationRoute(ctx: Context, url: URL, path: string[]): Promise<Response> | undefined {
  const method = ctx.request.method;
  const [, part] = path;
  if (path.length === 1 && method === 'GET') return automationRead(ctx);
  if (path.length !== 2) return undefined;
  if (part === 'draft' && method === 'PUT') return automationDraftUpdate(ctx);
  if (part === 'publish' && method === 'POST') return automationPublish(ctx);
  if (part === 'preview' && method === 'GET') return automationPreview(ctx, url);
  if (part === 'scan' && method === 'POST') return automationScan(ctx);
  return undefined;
}
