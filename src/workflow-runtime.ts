import { commitSubmission, type SubmissionContext } from './draft-submission.js';
import {
  compileWorkflowState,
  digestJson,
  fieldIsVisible,
  legacyFieldsProjection,
  loadDirectory,
  normalizeCatalogSubmission,
  normalizeFormFields,
  normalizeWorkflow,
  planWorkflowTransition,
  resolveWorkflowRoute,
  type ApprovalWorkflow,
  type CatalogAnswer,
  type CatalogFormField,
  type CompiledWorkflow,
  type Directory,
  type ResolvedRoute,
  type ResolvedRouteStep,
} from './catalog-publication.js';
import { validateStateDefinition, type StateDefinition } from '@draflow/rules/state';
import { loanLines } from './equipment-loans.js';
import { contractBinding, contractInput } from './contractor-work.js';
import { proxyTargets } from './incident-intake.js';
import { approvalIndependent, notPriorDecision, notRequestParty } from './request-access.js';
import { deskOperator, holdRequest, holdReturned, submissionInput, noManager, queueEntry, routingChoices, type QueueEntry } from './manager-routing.js';
import { catalogEffectiveApproverSql } from './catalog-approver.js';
import {
  choice,
  conflict,
  field,
  forbidden,
  HttpError,
  integer,
  invalid,
  json,
  jsonInput,
  missing,
  uuid,
} from './http.js';
import {
  commit,
  committed,
  replayed,
  rows,
  statement,
  visibleTicket,
  type Context,
  type Value,
} from './store.js';
import { insertTicket } from './tickets.js';
import { noteReadSql, noteWrite, reasonRecorded } from './audit-notes.js';
import { fulfillmentDetail, fulfillmentPlan, fulfillmentStatements } from './fulfillment.js';

// ---------------------------------------------------------------------------
// Wire types
// ---------------------------------------------------------------------------

interface RevisionRow {
  item_id: string;
  revision: number;
  title: string;
  summary: string;
  fields_json: string;
  form_json: string | null;
  workflow_json: string | null;
  state_definition_json: string | null;
  workflow_digest: string | null;
  content_digest: string | null;
  ticket_category: string;
  fulfillment_group_id: string;
  workflow_revision: number;
  restored_from: number | null;
}

interface RuntimeRequestRow {
  id: string;
  item_id: string;
  catalog_revision: number;
  requester_id: string;
  manager_id: string;
  owner_id: string;
  state: string;
  workflow_state: string | null;
  version: number;
  content_version: number;
  step_index: number | null;
  route_json: string | null;
  route_digest: string | null;
  ticket_id: string | null;
  created_at: string;
  updated_at: string;
  requester_name: string;
  title: string;
  summary: string;
  revision: number;
  restored_from: number | null;
  fields_json: string;
  form_json: string | null;
  workflow_json: string | null;
  state_definition_json: string | null;
  workflow_digest: string | null;
  content_digest: string | null;
  ticket_category: string;
  fulfillment_group_id: string;
  workflow_revision: number;
  answers_json: string;
  visible_ticket_id: string | null;
  visible_ticket_number: number | null;
}

interface RouteStep {
  key: string;
  title: string;
  kind: 'fixed' | 'manager' | 'group';
  approver_id: string;
  approver_name: string;
  group_id?: string;
  candidates: Array<{ id: string; name: string }>;
}

interface RouteSnapshot {
  schema: 'surf.catalog.route';
  schemaVersion: 1;
  workflow_revision: number;
  workflow_digest: string;
  content_digest: string | null;
  requester_id: string;
  resolved_at: string;
  steps: RouteStep[];
}

interface ParsedDefinition {
  fields: CatalogFormField[];
  workflow: ApprovalWorkflow;
  state: StateDefinition;
  workflowDigest: string;
  compiled: CompiledWorkflow;
}

interface EffectiveApprover {
  approver_id: string;
  authority: 'direct' | 'handover';
}

interface DecisionActor {
  actor_id: string;
  delegated_from: string | null;
  authority: 'direct' | 'delegate' | 'handover';
}

interface DelegationRow {
  id: string;
  delegator_id: string;
  delegator_name: string;
  delegate_id: string;
  delegate_name: string;
  starts_at: string;
  ends_at: string;
  reason: string;
  state: 'active' | 'cancelled';
  version: number;
  created_at: string;
  updated_at: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
}

const staffRoles = "('agent','admin')";
const nowExpression = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const decisionEvents = ['approve', 'reject', 'return'] as const;
const modeChoices = ['mine', 'approval', 'all'] as const;

// ---------------------------------------------------------------------------
// Shared parsing helpers
// ---------------------------------------------------------------------------

function parseJson(source: string, label: string): unknown {
  try {
    return JSON.parse(source);
  } catch {
    throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', `${label}を利用できません。`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function issueText(issues: Array<{ message: string }>) {
  return issues.map((entry) => entry.message).join(' ') || '公開された承認経路を解決できません。';
}

function activeStaff(user: { active: boolean; role: string } | undefined) {
  return Boolean(user && user.active && ['agent', 'admin'].includes(user.role));
}

export function isRuntimeRevision(row: { form_json?: string | null }) {
  return Boolean(row.form_json);
}

async function revisionRow(ctx: Context, itemId: string, revision: number) {
  return statement(ctx, `SELECT v.item_id,v.revision,v.title,v.summary,v.fields_json,v.form_json,
      v.workflow_json,v.state_definition_json,v.workflow_digest,v.content_digest,
      v.ticket_category,v.fulfillment_group_id,v.workflow_revision,v.restored_from
    FROM catalog_revisions v JOIN users u ON u.id = ? AND u.active = 1
    WHERE v.item_id = ? AND v.revision = ?`, ctx.actor.id, itemId, revision).first<RevisionRow>();
}

async function parseDefinition(row: RevisionRow): Promise<ParsedDefinition> {
  if (!row.form_json || !row.workflow_json) {
    throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '公開された申請フォームを利用できません。');
  }
  const forms = normalizeFormFields(parseJson(row.form_json, '公開フォーム'), { partial: false });
  if (!forms.ok) throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '公開フォームの定義を利用できません。');
  const workflows = normalizeWorkflow(parseJson(row.workflow_json, '承認経路'), { partial: false });
  if (!workflows.ok) throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '公開承認経路を利用できません。');
  let state: StateDefinition;
  if (row.state_definition_json) {
    const candidate = parseJson(row.state_definition_json, 'State 定義');
    const check = validateStateDefinition({
      definition: candidate as StateDefinition,
      contentDigest: row.workflow_digest ?? '',
      guards: [],
    });
    if (!check.ok) throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '公開承認経路の State 定義を利用できません。');
    state = candidate as StateDefinition;
  } else {
    const compiled = await compileWorkflowState(workflows.value, {
      item_id: row.item_id, title: row.title, revision: row.workflow_revision,
    });
    if (!compiled.validation.ok) {
      throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '公開承認経路の State 定義を検証できません。');
    }
    state = compiled.state_definition;
  }
  const actualDigest = await digestJson(state);
  if (row.workflow_digest && actualDigest !== row.workflow_digest) {
    throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '公開承認経路のダイジェストが一致しません。');
  }
  return {
    fields: forms.value,
    workflow: workflows.value,
    state,
    workflowDigest: actualDigest,
    compiled: {
      state_definition: state,
      workflow_digest: actualDigest,
      validation: { ok: true, warnings: [] },
    },
  };
}

function parseRoute(source: string | null): RouteSnapshot {
  if (!source) throw new HttpError(409, 'ROUTE_CHANGED', '承認経路を再確認してください。');
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw new HttpError(409, 'ROUTE_CHANGED', '承認経路を再確認してください。');
  }
  if (!isRecord(value) || !Array.isArray(value.steps) || value.steps.length < 1 || value.steps.length > 5 ||
      typeof value.workflow_revision !== 'number' || typeof value.workflow_digest !== 'string' ||
      typeof value.requester_id !== 'string' || typeof value.resolved_at !== 'string') {
    throw new HttpError(409, 'ROUTE_CHANGED', '承認経路を再確認してください。');
  }
  const steps: RouteStep[] = [];
  for (const entry of value.steps) {
    if (!isRecord(entry) || typeof entry.key !== 'string' || typeof entry.title !== 'string' ||
        !['fixed', 'manager', 'group'].includes(String(entry.kind)) ||
        typeof entry.approver_id !== 'string' || typeof entry.approver_name !== 'string' ||
        !Array.isArray(entry.candidates)) {
      throw new HttpError(409, 'ROUTE_CHANGED', '承認経路を再確認してください。');
    }
    steps.push({
      key: entry.key,
      title: entry.title,
      kind: entry.kind as RouteStep['kind'],
      approver_id: entry.approver_id,
      approver_name: entry.approver_name,
      ...(typeof entry.group_id === 'string' ? { group_id: entry.group_id } : {}),
      candidates: entry.candidates.filter((candidate): candidate is { id: string; name: string } =>
        isRecord(candidate) && typeof candidate.id === 'string' && typeof candidate.name === 'string')
        .map((candidate) => ({ id: candidate.id, name: candidate.name })),
    });
  }
  return {
    schema: 'surf.catalog.route',
    schemaVersion: 1,
    workflow_revision: value.workflow_revision,
    workflow_digest: value.workflow_digest,
    content_digest: typeof value.content_digest === 'string' ? value.content_digest : null,
    requester_id: value.requester_id,
    resolved_at: value.resolved_at,
    steps,
  };
}

async function verifiedRoute(row: RuntimeRequestRow) {
  const route = parseRoute(row.route_json);
  const digest = await digestJson(route);
  if (!row.route_digest || digest !== row.route_digest || route.workflow_digest !== row.workflow_digest) {
    throw new HttpError(409, 'ROUTE_CHANGED', '承認経路が更新されています。最新の申請を確認してください。');
  }
  return route;
}

function routeForStorage(route: ResolvedRoute, workflow: ApprovalWorkflow, definition: ParsedDefinition,
  requesterId: string, resolvedAt: string): RouteSnapshot {
  return {
    schema: 'surf.catalog.route',
    schemaVersion: 1,
    workflow_revision: workflow.revision,
    workflow_digest: definition.workflowDigest,
    content_digest: null,
    requester_id: requesterId,
    resolved_at: resolvedAt,
    steps: route.steps.map((step, index) => ({
      key: step.key,
      title: step.title,
      kind: step.kind,
      approver_id: step.approver_id,
      approver_name: step.approver_name,
      ...(workflow.steps[index]?.group_id ? { group_id: workflow.steps[index]!.group_id! } : {}),
      candidates: step.candidates.map((candidate) => ({ id: candidate.id, name: candidate.name })),
    })),
  };
}

// ---------------------------------------------------------------------------
// Compatibility columns / old readers
// ---------------------------------------------------------------------------

async function workflowWithUserHandovers(ctx: Context, workflow: ApprovalWorkflow) {
  let changed = false;
  const steps: ApprovalWorkflow['steps'] = [];
  for (const step of workflow.steps) {
    if (step.kind !== 'fixed' || !step.approver_id) {
      steps.push(step);
      continue;
    }
    let current = step.approver_id;
    const seen = new Set([current]);
    for (let depth = 0; depth < 10; depth += 1) {
      const row = await statement(ctx, `SELECT successor_id FROM catalog_user_handovers
        WHERE old_user_id = ? ORDER BY occurred_at DESC,rowid DESC LIMIT 1`, current)
        .first<{ successor_id: string }>();
      if (!row || seen.has(row.successor_id)) break;
      current = row.successor_id;
      seen.add(current);
    }
    if (current === step.approver_id) {
      steps.push(step);
      continue;
    }
    const successor = await statement(ctx, `SELECT id FROM users
      WHERE id = ? AND active = 1 AND role IN ('agent','admin')`, current)
      .first<{ id: string }>();
    if (successor) {
      steps.push({ ...step, approver_id: current });
      changed = true;
    } else {
      steps.push(step);
    }
  }
  if (!changed) return workflow;
  const normalized = normalizeWorkflow({ ...workflow, steps }, { partial: false });
  if (!normalized.ok) {
    throw new HttpError(409, 'ROUTE_UNAVAILABLE', '承認者の引継ぎを公開経路へ反映できません。');
  }
  return normalized.value;
}

function compatibilityApprovers(route: ResolvedRoute, requesterId: string, directory: Directory) {
  const first = route.steps[0]!.approver_id;
  const last = route.steps[route.steps.length - 1]!.approver_id;
  if (first !== last) return { manager: first, owner: last };
  const requester = directory.users.get(requesterId);
  const ordered = [...directory.users.values()]
    .filter((user) => activeStaff(user) && user.id !== requesterId && user.id !== last)
    .sort((left, right) => {
      if (left.id === requester?.manager_id) return -1;
      if (right.id === requester?.manager_id) return 1;
      return left.name.localeCompare(right.name, 'ja') || left.id.localeCompare(right.id);
    });
  const manager = ordered[0]?.id;
  if (!manager) {
    throw new HttpError(409, 'ROUTE_UNAVAILABLE', '単段承認を旧形式の申請欄へ引き継げません。');
  }
  return { manager, owner: last };
}

function projectedState(state: string, stepIndex: number, kind?: RouteStep['kind']) {
  if (['approved', 'rejected', 'cancelled', 'returned'].includes(state)) {
    return state as 'approved' | 'rejected' | 'cancelled' | 'returned';
  }
  return stepIndex === 0 && kind === 'manager' ? 'manager' : 'owner';
}

function historyStep(index: number, kind: string) {
  return index === 0 && kind === 'manager' ? 'manager' : 'owner';
}

function routeAnswers(source: string) {
  const parsed = parseJson(source, '申請回答');
  if (!isRecord(parsed)) throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '申請回答を利用できません。');
  return parsed as Record<string, CatalogAnswer>;
}

function answerText(value: CatalogAnswer | undefined) {
  if (Array.isArray(value)) return value.join('、');
  return value ?? '';
}

function ticketDescription(fields: CatalogFormField[], answers: Record<string, CatalogAnswer>) {
  return fields.filter((entry) => !entry.approvalOnly)
    .map((entry) => ({ entry, value: answerText(answers[entry.key]) }))
    .filter(({ value }) => value !== '')
    .map(({ entry, value }) => `${entry.label}：${value}`)
    .join('\n');
}

async function activeFulfillmentGroup(ctx: Context, id: string) {
  let current = id;
  for (let depth = 0; depth < 10; depth += 1) {
    const row = await statement(ctx, `SELECT id,active,successor_id FROM support_groups WHERE id = ?`, current)
      .first<{ id: string; active: number; successor_id: string | null }>();
    if (!row || Number(row.active) === 1) return row?.id ?? current;
    if (!row.successor_id) return row.id;
    current = row.successor_id;
  }
  return current;
}

// ---------------------------------------------------------------------------
// Effective approver and delegated authority
// ---------------------------------------------------------------------------

function effectiveApproverSql(alias: string) {
  return catalogEffectiveApproverSql(alias);
}

function delegationSql(approver: string, actor: string) {
  return `EXISTS (SELECT 1 FROM catalog_approval_delegations d
    WHERE d.delegator_id = ${approver} AND d.delegate_id = ${actor}.id AND d.state = 'active'
      AND d.starts_at <= ${nowExpression} AND d.ends_at >= ${nowExpression})`;
}

async function effectiveApprover(ctx: Context, row: RuntimeRequestRow, route: RouteSnapshot):
  Promise<EffectiveApprover | null> {
  if (row.step_index === null || row.step_index < 0 || row.step_index >= route.steps.length) return null;
  const step = route.steps[row.step_index]!;
  const handover = await statement(ctx, `SELECT successor_id FROM catalog_approver_handovers
    WHERE request_id = ? AND content_version = ? AND step_index = ? AND old_user_id = ?
    ORDER BY occurred_at DESC,rowid DESC LIMIT 1`,
  row.id, row.content_version, row.step_index, step.approver_id).first<{ successor_id: string }>();
  const candidate = handover?.successor_id ?? step.approver_id;
  const user = await statement(ctx, `SELECT id,role,active FROM users WHERE id = ?`, candidate)
    .first<{ id: string; role: string; active: number }>();
  if (!user || Number(user.active) !== 1 || !['agent', 'admin'].includes(user.role)) return null;
  return { approver_id: user.id, authority: handover ? 'handover' : 'direct' };
}

async function runtimeVisible(ctx: Context, row: RuntimeRequestRow, route: RouteSnapshot) {
  if (row.requester_id === ctx.actor.id || ctx.actor.role === 'admin') return true;
  if (!['agent', 'admin'].includes(ctx.actor.role)) return false;
  const direct = await effectiveApprover(ctx, row, route);
  if (direct?.approver_id === ctx.actor.id) return true;
  if (direct) {
    const delegation = await statement(ctx, `SELECT 1 FROM catalog_approval_delegations
      WHERE delegator_id = ? AND delegate_id = ? AND state = 'active'
        AND starts_at <= ? AND ends_at >= ?`,
    direct.approver_id, ctx.actor.id, new Date().toISOString(), new Date().toISOString()).first();
    if (delegation) return true;
  }
  return Boolean(await statement(ctx, `SELECT 1 FROM catalog_request_steps
    WHERE request_id = ? AND content_version = ? AND (actor_id = ? OR delegated_from = ?) LIMIT 1`,
  row.id, row.content_version, ctx.actor.id, ctx.actor.id).first());
}

async function decisionActor(ctx: Context, row: RuntimeRequestRow, route: RouteSnapshot):
  Promise<DecisionActor | null> {
  if (!['agent', 'admin'].includes(ctx.actor.role)) return null;
  if (row.step_index === null || !row.workflow_state?.startsWith('step-')) return null;
  const direct = await effectiveApprover(ctx, row, route);
  if (!direct) return null;
  if (direct.approver_id === ctx.actor.id) {
    return { actor_id: ctx.actor.id, delegated_from: null, authority: direct.authority };
  }
  const delegation = await statement(ctx, `SELECT id FROM catalog_approval_delegations
    WHERE delegator_id = ? AND delegate_id = ? AND state = 'active'
      AND starts_at <= ? AND ends_at >= ?
    ORDER BY created_at DESC LIMIT 1`,
  direct.approver_id, ctx.actor.id, new Date().toISOString(), new Date().toISOString()).first();
  if (!delegation) return null;
  return { actor_id: ctx.actor.id, delegated_from: direct.approver_id, authority: 'delegate' };
}

// ---------------------------------------------------------------------------
// Request creation
// ---------------------------------------------------------------------------

// Only server-side demo policy selects owners. Preserve the published workflow
// and digest. Bind the resolved identity in the request's route snapshot.
async function submissionWorkflow(ctx:Context,item:string,answers:Record<string,CatalogAnswer>,published:ApprovalWorkflow) {
  const workflow=await workflowWithUserHandovers(ctx,published);
  if (!ctx.company?.contractorDemo && !ctx.company?.oktaProvisioning) return workflow;
  const demo=Boolean(ctx.company.contractorDemo);
  if (demo && item==='trial-exception' && String(answers.start)>String(answers.end)) invalid('解除期間を確認してください。');
  contractInput(ctx,item,answers);
  if (!demo) return workflow;
  const shared=['trial-folder','trial-mailbox','trial-mailing-list'].includes(item);
  const policies=ctx.company.catalogOwners;
  const policy=policies && Object.hasOwn(policies,item) ? policies[item] : undefined;
  if (!shared && !policy) return workflow;
  const resource=shared ? String(answers.name) : '*';
  const owner=policy ? (Object.hasOwn(policy,resource) ? policy[resource] : null) : 'service-owner';
  const index=shared ? 0 : 1;
  const step=workflow.steps[index];
  if (!owner || (shared && answers.owner!==owner)) invalid('対象の名称と管理者IDを確認してください。');
  if (step?.kind!=='fixed' || step.title!==(shared?'入力管理者':'オーナー')) conflict();
  return {...workflow,steps:workflow.steps.map((s,i)=>i===index ? {...step,approver_id:owner} : s)};
}

export function bindsProxySubject(ctx:Context,item:string) {
  return !!ctx.company?.contractorDemo && item.startsWith('trial-') && item!=='trial-starter';
}

async function submittedBy(ctx:Context,id:string) {
  return statement(ctx,`SELECT o.actor_id,u.name,json_extract(o.detail,'$.draftId') draftId FROM operations o JOIN users u ON u.id=o.actor_id
    WHERE o.action='catalog.submit' AND o.target_id=?`,id).first<{actor_id:string;name:string;draftId:string|null}>();
}

export async function runtimeRequestCreate(ctx: SubmissionContext, input?: Record<string, unknown>) {
  input ??= await jsonInput(ctx.request, ['itemId', 'revision', 'answers', 'onBehalfOf']);
  const item = field(input.itemId, '申請種別', 40);
  const revision = integer(input.revision, 1, 2_147_483_647);
  const row = await revisionRow(ctx, item, revision);
  if (!row || !isRuntimeRevision(row)) return missing();
  const definition = await parseDefinition(row);
  const normalized = normalizeCatalogSubmission(definition.fields, input.answers);
  if (!normalized.ok) invalid(issueText(normalized.issues));
  const requester='onBehalfOf' in input ? field(input.onBehalfOf,'代理申請の対象者',80) : ctx.actor.id;
  if ('onBehalfOf' in input) {
    const target=(await proxyTargets(ctx,'catalog')).find(p=>p.id===requester);
    if (!target) forbidden();
    if (bindsProxySubject(ctx,item)) {
      normalized.answers.subject=target.name;
    }
  }
  const replay = await replayed(ctx, 'catalog.submit', submissionInput(ctx,item,revision,normalized.answers,requester));
  if (replay) return json(replay);
  const directory = await loadDirectory(ctx);
  const workflow = await submissionWorkflow(ctx,item,normalized.answers,definition.workflow);
  const route = resolveWorkflowRoute(workflow, requester, directory);
  if (!route.ok) {
    if (workflow.steps.some((step) => step.kind === 'fixed' && step.approver_id === ctx.actor.id)) {
      throw new HttpError(409, 'SELF_APPROVAL', '申請者本人を承認者に指定できません。');
    }
    if (ctx.company && route.issues.length && route.issues.every(i =>
        i.code === 'manager_missing' || i.code === 'manager_unavailable')) {
      return holdRequest(ctx,item,revision,normalized.answers,requester);
    }
    throw new HttpError(409, 'ROUTE_UNAVAILABLE', issueText(route.issues));
  }
  if (route.steps.some((step) => step.approver_id === ctx.actor.id)) {
    throw new HttpError(409, 'SELF_APPROVAL', '申請者本人を承認者に指定できません。');
  }
  return startApproval(ctx,row,definition,workflow,directory,route,normalized.answers,undefined,requester);
}

async function heldWorkflow(ctx:Context, entry:QueueEntry) {
  const row=await revisionRow(ctx,entry.item_id,entry.catalog_revision);
  if (!row) return missing();
  const definition=await parseDefinition(row);
  if (!entry.can_route) return {row,definition,choices:[]};
  const workflow=await submissionWorkflow(ctx,entry.item_id,routeAnswers(entry.answers_json),definition.workflow);
  const submitter=await submittedBy(ctx,entry.id);
  const directory=await loadDirectory(ctx);
  return {row,definition,workflow,directory,choices:routingChoices(ctx,entry.requester_id,workflow,directory)
    .filter(c=>!c.route.steps.some(step=>step.approver_id===submitter?.actor_id))};
}

export async function heldRequestRead(ctx:Context,id:string) {
  const entry=await queueEntry(ctx,id);
  if (!entry) return missing();
  const {definition,choices}=await heldWorkflow(ctx,entry);
  const own=entry.requester_id===ctx.actor.id;
  // The desk needs routing metadata, not the form contents.
  const answers=own ? routeAnswers(entry.answers_json) : {};
  const history=await operationHistory(ctx,id);
  return json({request:{
    id,title:entry.title,item_id:entry.item_id,revision:entry.catalog_revision,
    state:entry.state,version:entry.version,content_version:entry.content_version,
    requester_name:entry.requester_name,updated_at:entry.updated_at,own_request:own,
    fields:own?definition.fields.filter(f=>fieldIsVisible(f,answers)):[],answers,
    held:true,can_route:!!entry.can_route,alternates:choices.map(({id,name})=>({id,name})),
    can_decide:false,approver_change_needed:false,can_cancel:own && entry.state==='routing',ticket:null,
  },history});
}

export async function assignManager(ctx:Context,id:string) {
  if (!ctx.company) return missing();
  const body=await jsonInput(ctx.request,['version','approverId','reason']);
  const version=integer(body.version,1,2147483647);
  const approver=field(body.approverId,'承認者',80);
  const reason=field(body.reason,'依頼理由',600);
  const input=[id,version,approver,reason];
  const replay=await replayed(ctx,'catalog.route',input);
  if (replay) return json(replay);
  const entry=await queueEntry(ctx,id);
  if (!entry) return missing();
  if (!entry.can_route) forbidden();
  if (version!==entry.version || entry.state!=='routing') conflict();
  const {row,definition,workflow,directory,choices}=await heldWorkflow(ctx,entry);
  const selected=choices.find(c=>c.id===approver);
  if (!selected || !workflow || !directory) return conflict();
  return startApproval(ctx,row,definition,workflow,directory,selected.route,routeAnswers(entry.answers_json),
    {entry,approver,reason,input,restored:selected.restored});
}

async function startApproval(ctx:SubmissionContext,row:RevisionRow,definition:ParsedDefinition,workflow:ApprovalWorkflow,
  directory:Directory,route:ResolvedRoute,answers:Record<string,CatalogAnswer>,
  manual?:{entry:QueueEntry;approver:string;reason:string;input:unknown;restored:boolean},
  requester=manual?.entry.requester_id ?? ctx.actor.id) {
  const item=row.item_id, revision=row.revision;
  const compatibility = compatibilityApprovers(route, requester, directory);
  const now = new Date().toISOString();
  const snapshot = routeForStorage(route, workflow, definition, requester, now);
  snapshot.workflow_digest = definition.workflowDigest;
  snapshot.content_digest = row.content_digest;
  const routeDigest = await digestJson(snapshot);
  const routeJson = JSON.stringify(snapshot);
  const initial = definition.state.initial;
  if (!/^step-\d+$/.test(initial)) {
    throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '承認経路の初期状態を利用できません。');
  }
  const id = manual?.entry.id ?? crypto.randomUUID();
  const resume=manual && manual.entry.version>1;
  const contentVersion=resume ? manual.entry.content_version+1 : 1;
  const manager=route.steps.find(s=>s.kind==='manager');
  const checkManager=manual && !manual.restored ? noManager : 'p.manager_id=?';
  const result = await commitSubmission(ctx, {
    action: manual?'catalog.route':'catalog.submit', target: id,
    input: manual?.input ?? submissionInput(ctx,item,revision,answers,requester),
    gate: `SELECT 1 FROM catalog_revisions v JOIN users u ON u.id=? AND u.active=1
      JOIN users p ON p.id=? AND p.active=1
        ${!manual && requester!==ctx.actor.id ? "AND p.role='requester'" : ''}
      WHERE v.item_id = ? AND v.revision = ? AND v.form_json IS NOT NULL
      AND (SELECT COUNT(*) FROM json_each(?, '$.steps')) > 0
      AND NOT EXISTS (SELECT 1 FROM json_each(?, '$.steps') j
        LEFT JOIN users a ON a.id=json_extract(j.value, '$.approver_id')
        WHERE a.id IS NULL OR a.id=p.id OR a.active<>1 OR a.role NOT IN ('agent','admin'))
      ${manager ? 'AND '+checkManager : ''}
      ${manual ? `AND ${deskOperator} AND u.id<>p.id AND u.id<>?
        AND EXISTS (SELECT 1 FROM surf_manager_queue q WHERE q.id=? AND q.version=? AND q.state='routing'
          AND q.requester_id=p.id AND q.item_id=v.item_id AND q.catalog_revision=v.revision)` : ''}`,
    gateArgs: [ctx.actor.id, requester, item, revision, routeJson, routeJson,
      ...(manager && (!manual || manual.restored) ? [manager.approver_id] : []),
      ...(manual ? [manual.approver,id,manual.entry.version] : [])],
    detail: `json_object('item',?,'requesterId',?,'catalogRevision',?,'contentVersion',?,
      'workflowRevision',?,'workflowDigest',?,'contentDigest',?,'routeDigest',?,
      'steps',?,'state',?,'compatibilityOwner',?${manual?`,'from','routing','approverId',?${reasonRecorded(manual.reason)}`:''})`,
    detailArgs: [item, requester, revision, contentVersion, definition.workflow.revision, definition.workflowDigest,
      row.content_digest, routeDigest, snapshot.steps.length, initial, compatibility.owner,
      ...(manual ? [manual.approver] : [])],
    write: (event, at) => [
      // No step is active while the compatibility IDs change, so the
      // legacy handover triggers cannot manufacture a second assignment.
      ...(resume ? [
        statement(ctx,`UPDATE catalog_requests SET manager_id=?,owner_id=?
          WHERE id=? AND workflow_state='routing' AND ${committed}`,compatibility.manager,compatibility.owner,id,event),
        statement(ctx,`UPDATE catalog_requests SET state=?,workflow_state=?,route_json=?,route_digest=?,
          step_index=0,version=version+1,content_version=?,updated_at=?
          WHERE id=? AND workflow_state='routing' AND ${committed}`,
          projectedState(initial,0,route.steps[0]?.kind),initial,routeJson,routeDigest,contentVersion,at,id,event),
      ] : [statement(ctx, `INSERT INTO catalog_requests
        (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,workflow_state,
         route_json,route_digest,step_index,created_at,updated_at,version)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
      id, item, revision, requester, compatibility.manager, compatibility.owner,
      projectedState(initial, 0, route.steps[0]?.kind), initial, routeJson, routeDigest, 0, manual?.entry.created_at ?? at, at, manual?2:1, event)]),
      statement(ctx, `INSERT INTO catalog_submissions(request_id,content_version,answers_json,submitted_at)
        SELECT ?,?,?,? WHERE ${committed}`,
      id, contentVersion, JSON.stringify(answers), resume ? at : manual?.entry.created_at ?? at, event),
      ...(manual ? [statement(ctx,`UPDATE surf_manager_queue SET state='routed',updated_at=?,finish_event=?,
        approver_id=?,answers_json=NULL WHERE id=? AND ${committed}`,at,event,manual.approver,id,event)] : []),
      ...(manual ? noteWrite(ctx,event,at,manual.reason) : []),
    ],
  });
  return json(result, manual || result.replay ? 200 : 201);
}

// ---------------------------------------------------------------------------
// Request listing
// ---------------------------------------------------------------------------

export async function runtimeRequestListData(ctx: Context, url: URL) {
  const mode = choice(url.searchParams.get('mode') ?? 'mine', modeChoices);
  const delegated = delegationSql('c.approver_id', 'u');
  const independent = approvalIndependent('c', 'u.id', 'c.approver_id');
  const sql = `WITH candidate AS (
      SELECT r.id,r.item_id,r.requester_id,r.state,r.workflow_state,r.step_index,r.content_version,
        r.updated_at,${effectiveApproverSql('r')} AS approver_id,
        json_extract(r.route_json,'$.steps[' || COALESCE(r.step_index,0) || '].title') AS step_title,
        json_extract(r.route_json,'$.steps[' || COALESCE(r.step_index,0) || '].kind') AS step_kind,
        v.title,requester.name AS requester_name
      FROM catalog_requests r
      JOIN catalog_revisions v ON v.item_id = r.item_id AND v.revision = r.catalog_revision
      JOIN users requester ON requester.id = r.requester_id
      WHERE r.route_json IS NOT NULL AND r.workflow_state IS NOT 'routing'
    )
    SELECT c.id,c.title,c.state,c.workflow_state,c.step_index,c.content_version,c.updated_at,
      c.requester_name,c.step_title,c.step_kind,c.approver_id,
      ${ctx.company && mode==='approval' ? `(SELECT m.id FROM surf_current_approval_mail m
        WHERE m.target_id=c.id AND m.recipient_user_id=u.id) AS mail,` : ''}
      CASE WHEN c.workflow_state LIKE 'step-%' AND u.role IN ('agent','admin')
        AND c.requester_id != u.id AND ${independent} AND (c.approver_id = u.id OR ${delegated})
        THEN 1 ELSE 0 END AS can_decide
    FROM candidate c JOIN users u ON u.id = ? AND u.active = 1
    WHERE (
      c.requester_id = u.id OR u.role = 'admin'
      OR (u.role IN ('agent','admin') AND (
        (c.workflow_state LIKE 'step-%' AND (c.approver_id = u.id OR ${delegated}))
        OR EXISTS (SELECT 1 FROM catalog_request_steps s
          WHERE s.request_id = c.id AND s.content_version = c.content_version
            AND (s.actor_id = u.id OR s.delegated_from = u.id))
      ))
    )
    AND (
      (? = 'mine' AND c.requester_id = u.id)
      OR (? = 'approval' AND ${independent} AND c.workflow_state LIKE 'step-%' AND c.requester_id != u.id
        AND u.role IN ('agent','admin') AND (c.approver_id = u.id OR ${delegated}))
      OR (? = 'all' AND u.role = 'admin')
    )
    ORDER BY c.updated_at DESC,c.id LIMIT 101`;
  const records = await rows<Record<string, unknown>>(statement(ctx, sql, ctx.actor.id, mode, mode, mode));
  return { requests: records.slice(0, 100), truncated: records.length > 100 };
}

export async function runtimeRequestList(ctx: Context, url: URL) {
  return json(await runtimeRequestListData(ctx, url));
}

// ---------------------------------------------------------------------------
// Request detail and history
// ---------------------------------------------------------------------------

async function historyRows(ctx: Context, id: string) {
  return rows<{
    step_index: number;
    step_key: string;
    step_title: string;
    step_kind: string;
    content_version: number;
    decision: string;
    reason: string;
    decided_at: string;
    actor_id: string;
    actor: string;
    approver_id: string;
    delegated_from: string | null;
    delegated_from_name: string | null;
    authority: string;
  }>(statement(ctx, `SELECT s.step_index,s.step_key,s.step_title,s.step_kind,s.content_version,
      s.decision,s.reason,s.decided_at,s.actor_id,actor.name AS actor,s.approver_id,
      s.delegated_from,delegator.name AS delegated_from_name,s.authority
    FROM catalog_request_steps s
    JOIN users actor ON actor.id = s.actor_id
    LEFT JOIN users delegator ON delegator.id = s.delegated_from
    WHERE s.request_id = ? ORDER BY s.content_version DESC,s.step_index LIMIT 100`, id));
}

function historyItem(row: Awaited<ReturnType<typeof historyRows>>[number]) {
  return {
    step: historyStep(row.step_index, row.step_kind),
    step_index: row.step_index,
    step_key: row.step_key,
    step_title: row.step_title,
    step_kind: row.step_kind,
    content_version: row.content_version,
    decision: row.decision,
    reason: row.reason,
    decided_at: row.decided_at,
    actor: row.actor,
    actor_id: row.actor_id,
    approver_id: row.approver_id,
    delegated_from: row.delegated_from,
    delegated_from_name: row.delegated_from_name,
    delegated: row.authority === 'delegate',
    authority: row.authority,
  };
}

async function operationHistory(ctx: Context, id: string) {
  const records = await rows<{
    event_id: string; action: string; occurred_at: string; actor_id: string; actor: string;
    content_version: number | null; reason: string | null;
  }>(statement(ctx, `SELECT o.event_id,o.action,o.occurred_at,o.actor_id,actor.name AS actor,
      json_extract(o.detail,'$.contentVersion') AS content_version,
      ${noteReadSql('o', 'n', 'reason')} AS reason
    FROM operations o
    JOIN users actor ON actor.id = o.actor_id
    LEFT JOIN operation_notes n ON n.event_id = o.event_id
    WHERE o.target_id = ? AND o.action IN ('catalog.cancel','catalog.resubmit')
      AND EXISTS (SELECT 1 FROM users u WHERE u.id = ? AND u.active = 1)
    ORDER BY o.occurred_at DESC,o.event_id DESC LIMIT 100`, id, ctx.actor.id));
  return records.flatMap((row) => {
    const reason = typeof row.reason === 'string' ? row.reason.trim() : '';
    if (!reason) return [];
    if (row.action === 'catalog.resubmit' && reason === 'manager_unavailable') return [];
    return [{
      event_id: row.event_id,
      action: row.action,
      step: null,
      step_index: null,
      step_key: null,
      step_title: row.action === 'catalog.cancel' ? '申請の取消' : '再申請',
      step_kind: null,
      content_version: row.content_version,
      decision: null,
      reason,
      decided_at: row.occurred_at,
      actor: row.actor,
      actor_id: row.actor_id,
      approver_id: null,
      delegated_from: null,
      delegated_from_name: null,
      delegated: false,
      authority: '',
    }];
  });
}

async function checkMail(ctx:Context,id:string,mail:unknown) {
  if (!ctx.company || typeof mail!=='string' || !uuid.test(mail) ||
      !await statement(ctx,`SELECT 1 FROM surf_current_approval_mail
        WHERE id=? AND target_id=? AND recipient_user_id=?`,mail,id,ctx.actor.id).first()) {
    throw new HttpError(403,'MAIL_UNAVAILABLE','この承認メールは利用できません。承認待ち一覧を確認してください。');
  }
}

export async function runtimeRequestRead(ctx: Context, id: string) {
  const row = await statement(ctx, `SELECT r.id,r.item_id,r.catalog_revision,r.requester_id,r.manager_id,r.owner_id,
      r.state,r.workflow_state,r.version,r.content_version,r.step_index,r.route_json,r.route_digest,
      r.ticket_id,r.created_at,r.updated_at,requester.name AS requester_name,
      v.title,v.summary,v.revision,v.restored_from,v.fields_json,v.form_json,
      v.workflow_json,v.state_definition_json,
      v.workflow_digest,v.content_digest,v.ticket_category,v.fulfillment_group_id,v.workflow_revision,
      s.answers_json,
      CASE WHEN t.id IS NOT NULL AND ${visibleTicket} THEN t.id END AS visible_ticket_id,
      CASE WHEN t.id IS NOT NULL AND ${visibleTicket} THEN t.number END AS visible_ticket_number
    FROM catalog_requests r
    JOIN catalog_revisions v ON v.item_id = r.item_id AND v.revision = r.catalog_revision
    JOIN catalog_submissions s ON s.request_id = r.id AND s.content_version = r.content_version
    JOIN users requester ON requester.id = r.requester_id
    LEFT JOIN tickets t ON t.id = r.ticket_id
    JOIN users u ON u.id = ? AND u.active = 1
    WHERE r.id = ? AND r.route_json IS NOT NULL`, ctx.actor.id, id).first<RuntimeRequestRow>();
  if (!row) return missing();
  if (row.workflow_state==='routing') return missing();
  const route = await verifiedRoute(row);
  const definition = await parseDefinition(row);
  const history = await historyRows(ctx, id);
  const operationNotes = await operationHistory(ctx, id);
  const effective = await effectiveApprover(ctx, row, route);
  const delegated = effective && effective.approver_id !== ctx.actor.id &&
    ['agent', 'admin'].includes(ctx.actor.role)
    ? await statement(ctx, `SELECT reason FROM catalog_approval_delegations
        WHERE delegator_id = ? AND delegate_id = ? AND state = 'active'
          AND starts_at <= ? AND ends_at >= ?
        ORDER BY created_at DESC LIMIT 1`,
      effective.approver_id, ctx.actor.id, new Date().toISOString(), new Date().toISOString())
      .first<{ reason: string }>()
    : null;
  const pastActor = history.some((entry) => entry.content_version === row.content_version &&
    (entry.actor_id === ctx.actor.id || entry.delegated_from === ctx.actor.id));
  const submitted=await submittedBy(ctx,id);
  const proxy=submitted && submitted.actor_id!==row.requester_id ? submitted : null;
  if (proxy?.actor_id===ctx.actor.id && ctx.actor.role!=='admin') return missing();
  const independence = await statement(ctx, `SELECT
      ${approvalIndependent('r','viewer.id',effectiveApproverSql('r'))} AS viewer_ok,
      ${approvalIndependent('r',effectiveApproverSql('r'),effectiveApproverSql('r'))} AS approver_ok
    FROM catalog_requests r JOIN users viewer ON viewer.id = ? AND viewer.active = 1
    WHERE r.id = ?`, ctx.actor.id, id).first<{ viewer_ok: number | null; approver_ok: number | null }>();
  const visible = row.requester_id === ctx.actor.id || ctx.actor.role === 'admin' ||
    pastActor || Boolean(delegated) || effective?.approver_id === ctx.actor.id;
  if (!visible) return missing();
  const answers = routeAnswers(row.answers_json);
  const visibleKeys = new Set(definition.fields.filter((entry) => fieldIsVisible(entry, answers))
    .map((entry) => entry.key));
  const visibleFields = definition.fields.filter((entry) => visibleKeys.has(entry.key));
  const pending = Boolean(row.workflow_state?.startsWith('step-'));
  const canDecide = pending && Number(independence?.viewer_ok) === 1 &&
    ['agent', 'admin'].includes(ctx.actor.role) &&
    (Boolean(delegated) || effective?.approver_id === ctx.actor.id);
  // Nobody can decide this step while its approver is involved elsewhere.
  const approverChangeNeeded = pending && Boolean(effective) && Number(independence?.approver_ok) !== 1;
  const mail=new URL(ctx.request.url).searchParams.get('mail');
  if (mail!==null) {
    if (!canDecide) forbidden();
    await checkMail(ctx,id,mail);
  }
  const canCancel = row.requester_id === ctx.actor.id &&
    ['manager', 'owner', 'returned'].includes(row.state);
  const canResubmit = row.requester_id === ctx.actor.id && row.state === 'returned';
  const assignment=ctx.company ? await statement(ctx,`SELECT a.name AS approver,o.occurred_at AS at,
      u.name AS operator,${noteReadSql('o', 'n', 'reason')} AS reason
    FROM surf_manager_queue q JOIN operations o ON o.event_id=q.finish_event
    LEFT JOIN operation_notes n ON n.event_id=o.event_id
    JOIN users a ON a.id=q.approver_id JOIN users u ON u.id=o.actor_id
    WHERE q.id=? AND q.state='routed'`,id).first<{approver:string;at:string;operator:string;reason:string}>() : null;
  return json({
    request: {
      id: row.id,
      item_id: row.item_id,
      revision: row.catalog_revision,
      title: row.title,
      summary: row.summary,
      state: row.state,
      workflow_state: row.workflow_state,
      step_index: row.step_index,
      version: row.version,
      content_version: row.content_version,
      updated_at: row.updated_at,
      requester_id: row.requester_id,
      requester_name: row.requester_name,
      ...(proxy ? {submitted_by:proxy.name,bind_subject:bindsProxySubject(ctx,row.item_id)}
        : submitted?.draftId ? {bind_subject:true} : {}),
      ...(mail ? {mail} : {}),
      answers,
      fields: legacyFieldsProjection(visibleFields),
      form_fields: visibleFields,
      all_form_fields: definition.fields,
      visible_fields: [...visibleKeys],
      hidden_fields: definition.fields.filter((entry) => !visibleKeys.has(entry.key)).map((entry) => entry.key),
      workflow: definition.workflow,
      route: {
        workflow_revision: route.workflow_revision,
        workflow_digest: route.workflow_digest,
        content_digest: route.content_digest,
        decision_count: route.steps.length,
        steps: route.steps,
        current_index: row.step_index,
        current: row.step_index === null ? null : route.steps[row.step_index] ?? null,
        effective_approver_id: effective?.approver_id ?? null,
        authority: effective?.authority ?? null,
      },
      ...(assignment ? {manual_route:ctx.actor.role==='admin'?assignment:
        {approver:assignment.approver,at:assignment.at}} : {}),
      can_decide: canDecide,
      approver_change_needed: approverChangeNeeded,
      can_cancel: canCancel,
      can_resubmit: canResubmit,
      own_request: row.requester_id === ctx.actor.id,
      delegated_from: delegated ? effective?.approver_id ?? null : null,
      delegation_reason: delegated?.reason ?? null,
      ticket: row.visible_ticket_id
        ? { id: row.visible_ticket_id, number: row.visible_ticket_number }
        : null,
    },
    // Newest submission first; its cancellation follows its decisions.
    history: [...history.map(historyItem), ...operationNotes]
      .sort((a, b) => Number(b.content_version ?? 0) - Number(a.content_version ?? 0)),
  });
}

// ---------------------------------------------------------------------------
// Request actions: decision, return/reject, cancel, resubmit
// ---------------------------------------------------------------------------

function actionBody(ctx: Context, action: 'decision' | 'resubmit' | 'cancel') {
  return jsonInput(ctx.request, action === 'decision'
    ? ['version', 'decision', 'reason', 'mail']
    : action === 'resubmit'
      ? ['version', 'answers']
      : ['version', 'reason']);
}

async function runtimeRow(ctx: Context, id: string) {
  return statement(ctx, `SELECT r.id,r.item_id,r.catalog_revision,r.requester_id,r.manager_id,r.owner_id,
      r.state,r.workflow_state,r.version,r.content_version,r.step_index,r.route_json,r.route_digest,
      r.ticket_id,r.created_at,r.updated_at,requester.name AS requester_name,
      v.title,v.summary,v.revision,v.restored_from,v.fields_json,v.form_json,
      v.workflow_json,v.state_definition_json,
      v.workflow_digest,v.content_digest,v.ticket_category,v.fulfillment_group_id,v.workflow_revision,
      s.answers_json
    FROM catalog_requests r
    JOIN catalog_revisions v ON v.item_id = r.item_id AND v.revision = r.catalog_revision
    JOIN catalog_submissions s ON s.request_id = r.id AND s.content_version = r.content_version
    JOIN users requester ON requester.id = r.requester_id
    JOIN users u ON u.id = ? AND u.active = 1
    WHERE r.id = ? AND r.route_json IS NOT NULL`, ctx.actor.id, id).first<RuntimeRequestRow>();
}

export async function runtimeRequestAction(ctx: Context, id: string, action: 'decision' | 'resubmit' | 'cancel') {
  const body = await actionBody(ctx, action);
  const version = integer(body.version, 1, 2_147_483_647);
  const decision = action === 'decision' ? choice(body.decision, decisionEvents) : null;
  const reason = action === 'decision'
    ? field(body.reason ?? '', 'コメント', 600, decision === 'approve' ? 0 : 1)
    : action === 'cancel'
      ? field(body.reason ?? '', '取消理由', 600, 0)
      : '';
  const answersInput = action === 'resubmit' ? body.answers : null;
  const mail='mail' in body ? field(body.mail,'承認メール',36) : null;
  if (mail) {
    if (decision!=='approve' && decision!=='reject') invalid('メールからは承認または却下を選択してください。');
    await checkMail(ctx,id,mail);
  }
  const input = [id, version, decision, reason, answersInput,...(mail ? [mail] : [])];
  const replay = await replayed(ctx, 'catalog.' + action, input);
  if (replay) return json(replay);
  const row = await runtimeRow(ctx, id);
  if (!row || row.workflow_state==='routing') return missing();
  const route = await verifiedRoute(row);
  const definition = await parseDefinition(row);
  if (!await runtimeVisible(ctx, row, route)) return missing();
  let actor: DecisionActor | null = null;
  if (action === 'decision') {
    actor = await decisionActor(ctx, row, route);
    if (actor?.delegated_from) {
      const targets = ctx.auditTargets ?? [];
      if (!targets.some((entry) => entry.field === 'delegatedFrom' && entry.id === actor!.delegated_from)) {
        ctx.auditTargets = [...targets, { field: 'delegatedFrom', id: actor.delegated_from }];
      }
    }
  }
  const own = row.requester_id === ctx.actor.id;
  if (row.version !== version) conflict();

  let answers: Record<string, CatalogAnswer> | null = null;
  let nextRoute = route;
  let nextRouteJson = row.route_json!;
  let nextRouteDigest = row.route_digest!;
  let fixedSubject=false;
  let resubmitManager: string | null | undefined;

  if (action === 'decision') {
    if (!actor) forbidden();
    const independence = await statement(ctx, `SELECT
        ${notRequestParty('r','viewer.id',effectiveApproverSql('r'))} AS party_ok,
        ${notPriorDecision('r','viewer.id',effectiveApproverSql('r'))} AS prior_ok
      FROM catalog_requests r JOIN users viewer ON viewer.id = ? AND viewer.active = 1
      WHERE r.id = ?`, ctx.actor.id, id).first<{ party_ok: number | null; prior_ok: number | null }>();
    if (Number(independence?.party_ok) !== 1) {
      throw new HttpError(403, 'SELF_APPROVAL',
        '申請者または代理で提出した人が関わる承認はできません。承認者の変更を管理者に依頼してください。');
    }
    if (Number(independence?.prior_ok) !== 1) {
      throw new HttpError(403, 'APPROVER_NOT_INDEPENDENT',
        'この申請のほかの段階の判断に関わった人は、代理の場合も承認できません。承認者の変更を管理者に依頼してください。');
    }
    if (row.step_index === null || row.step_index < 0 || row.step_index >= route.steps.length ||
        row.workflow_state !== `step-${row.step_index}`) conflict();
  } else {
    if (!own) forbidden();
    if (action === 'cancel' && !['manager', 'owner', 'returned'].includes(row.state)) conflict();
    if (action === 'resubmit' && row.state !== 'returned') conflict();
    if (action === 'resubmit') {
      const submitted=await submittedBy(ctx,id);
      fixedSubject=!!submitted?.draftId || (!!submitted && submitted.actor_id!==row.requester_id && bindsProxySubject(ctx,row.item_id));
      const values=fixedSubject && answersInput && typeof answersInput==='object' && !Array.isArray(answersInput)
        ? {...answersInput,subject:row.requester_name} : answersInput;
      const normalized = normalizeCatalogSubmission(definition.fields, values);
      if (!normalized.ok) invalid(issueText(normalized.issues));
      answers = normalized.answers;
      if (fixedSubject && answers.subject!==row.requester_name) conflict();
      const directory = await loadDirectory(ctx);
      if (!['manager', 'owner', 'returned'].includes(row.state)) conflict();
      const workflow = await submissionWorkflow(ctx,row.item_id,answers,definition.workflow);
      let resolved = resolveWorkflowRoute(workflow, row.requester_id, directory);
      if (ctx.company && !resolved.ok && resolved.issues.every(i =>
          i.code==='manager_missing' || i.code==='manager_unavailable')) {
        // A return is a new content version, never an approval. Only reuse
        // the desk's explicit nomination if it is still eligible on this route.
        const prior=await statement(ctx,`SELECT approver_id FROM surf_manager_queue
          WHERE id=? AND state='routed' AND requester_id=?`,id,row.requester_id).first<{approver_id:string}>();
        const choice=prior && routingChoices(ctx,row.requester_id,workflow,directory)
          .find(c=>!c.restored && c.id===prior.approver_id);
        if (choice) {
          resolved=choice.route;
          resubmitManager=null;
        } else {
          return holdReturned(ctx,id,version,answers,input);
        }
      }
      if (ctx.company && resubmitManager===undefined) {
        resubmitManager=resolved.steps.find(s=>s.kind==='manager')?.approver_id;
      }
      if (!resolved.ok) throw new HttpError(409, 'ROUTE_UNAVAILABLE', issueText(resolved.issues));
      if (resolved.steps.some((step) => step.approver_id === row.requester_id || step.approver_id===submitted?.actor_id)) {
        throw new HttpError(409, 'SELF_APPROVAL', '申請者本人を承認者に指定できません。');
      }
      const now = new Date().toISOString();
      nextRoute = routeForStorage(resolved, workflow, definition, row.requester_id, now);
      nextRoute.content_digest = row.content_digest;
      nextRouteJson = JSON.stringify(nextRoute);
      nextRouteDigest = await digestJson(nextRoute);
    }
  }

  const eventName = decision ?? (action === 'cancel' ? 'cancel' : 'resubmit');
  const plan = planWorkflowTransition(definition.compiled, row.workflow_state!, version, eventName);
  if (plan.status === 'invalid') {
    throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '申請の承認定義を利用できません。');
  }
  if (plan.status !== 'planned') conflict();
  if (action === 'decision' && plan.from !== row.workflow_state) conflict();

  const contentVersion = row.content_version + (action === 'resubmit' ? 1 : 0);
  const match = /^step-(\d+)$/.exec(plan.to);
  const nextStepIndex = match ? Number(match[1]) : row.step_index ?? 0;
  const nextState = projectedState(plan.to, nextStepIndex,
    match ? route.steps[nextStepIndex]?.kind : undefined);
  const ticketId = plan.to === 'approved' ? crypto.randomUUID() : null;
  const ticketGroup = ticketId ? await activeFulfillmentGroup(ctx, row.fulfillment_group_id) : null;
  // An item with a fulfillment template gets its child tasks in this batch.
  const tasks = ticketId ? await fulfillmentPlan(ctx, {
    requestId: id, itemId: row.item_id, requestTitle: row.title, fields: definition.fields,
    answers: routeAnswers(row.answers_json) as Record<string, unknown>, at: new Date().toISOString(),
  }) : null;
  const step = row.step_index === null ? null : route.steps[row.step_index] ?? null;
  const loans=ticketId ? loanLines(ctx,row.item_id,ticketGroup,routeAnswers(row.answers_json).delivery,tasks) : [];
  const contractor=ticketId && contractInput(ctx,row.item_id,routeAnswers(row.answers_json));
  if (contractor && (ticketGroup!=='platform' || route.steps.length!==2 ||
      route.steps[0].kind!=='manager' || route.steps[1].approver_id!=='platform-agent')) conflict();
  const device=ticketId && ctx.company?.contractorDemo && row.item_id==='trial-custom-app'
    ? routeAnswers(row.answers_json) : null;
  const deployTask=tasks?.tasks.find(task=>task.key==='deploy' && task.groupId==='helpdesk');
  const checkTask=tasks?.tasks.find(task=>task.key==='verify' && task.groupId==='helpdesk');
  if (device && (!deployTask || !checkTask || ticketGroup!=='helpdesk' ||
      route.steps.length!==3 || route.steps[0].kind!=='manager' || route.steps[2].approver_id!=='platform-agent' ||
      typeof device.device!=='string' || typeof device.app!=='string')) conflict();
  const detailDecision = action === 'decision' ? decision : action;
  const gateBase = `SELECT 1 FROM catalog_requests r JOIN users viewer
    ON viewer.id = ? AND viewer.active = 1
    WHERE r.id = ? AND r.version = ? AND r.content_version = ? AND r.workflow_state = ?
      AND r.route_json IS NOT NULL`;
  const gate = action === 'decision'
    ? `${gateBase}
      AND r.step_index = ? AND r.requester_id != viewer.id AND viewer.role IN ('agent','admin')
      AND ${approvalIndependent('r', 'viewer.id', effectiveApproverSql('r'))}
      ${mail ? `AND EXISTS (SELECT 1 FROM surf_current_approval_mail m
        WHERE m.id=? AND m.target_id=r.id AND m.recipient_user_id=viewer.id)` : ''}
      AND (${effectiveApproverSql('r')} = viewer.id OR ${delegationSql(effectiveApproverSql('r'), 'viewer')})`
    : `${gateBase} AND r.requester_id = viewer.id${fixedSubject ? " AND viewer.name=?" : ""}${resubmitManager===undefined ? '' :
      resubmitManager===null ? ` AND EXISTS (SELECT 1 FROM users p WHERE p.id=viewer.id AND ${noManager})`
        : ' AND viewer.manager_id=?'}`;
  const gateArgs: Value[] = action === 'decision'
    ? [ctx.actor.id, id, version, row.content_version, row.workflow_state, row.step_index,...(mail ? [mail] : [])]
    : [ctx.actor.id, id, version, row.content_version, row.workflow_state,
      ...(fixedSubject ? [row.requester_name] : []),...(resubmitManager ? [resubmitManager] : [])];
  const result = await commit(ctx, {
    action: 'catalog.' + action, target: id, input,
    gate, gateArgs,
    detail: `json_object('item',?,'catalogRevision',?,'contentVersion',?,'from',?,'state',?,
      'workflowState',?,'stepIndex',?,'stepKey',?,'approverId',?,'actorId',?,
      'delegatedFrom',?, 'authority',?,'decision',?${reasonRecorded(reason)},'workflowRevision',?,
      'workflowDigest',?, 'routeDigest',?,'contentDigest',?,'transition',?,'workTicketId',?,'fulfillment',json(?))`,
    detailArgs: [row.item_id, row.catalog_revision, contentVersion, row.state, plan.to,
      plan.to, row.step_index, step?.key ?? null, step?.approver_id ?? null,
      ctx.actor.id, actor?.delegated_from ?? null, actor?.authority ?? null, detailDecision,
      definition.workflow.revision, definition.workflowDigest, nextRouteDigest, row.content_digest,
      plan.evidence.transition ?? null, ticketId, fulfillmentDetail(tasks)],
    write: (event, at) => {
      const writes = [];
      if (mail) writes.push(statement(ctx,`INSERT INTO surf_mail_decisions(message_id,event_id)
        SELECT ?,? WHERE ${committed}`,mail,event,event));
      if (action === 'decision' && step && actor) {
        writes.push(statement(ctx, `INSERT INTO catalog_request_steps
          (request_id,content_version,step_index,step_key,step_title,step_kind,approver_id,
           actor_id,delegated_from,authority,decision,reason,route_digest,workflow_digest,event_id,decided_at)
          SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
        id, row.content_version, row.step_index, step.key, step.title, step.kind, step.approver_id,
        actor.actor_id, actor.delegated_from, actor.authority, decision, reason, row.route_digest,
        definition.workflowDigest, event, at, event));
      }
      if (action === 'resubmit' && answers) {
        writes.push(statement(ctx, `INSERT INTO catalog_submissions
          (request_id,content_version,answers_json,submitted_at)
          SELECT ?,?,?,? WHERE ${committed}`,
        id, contentVersion, JSON.stringify(answers), at, event));
      }
      if (ticketId) {
        writes.push(insertTicket(ctx, event, at, {
          id: ticketId,
          requester: row.requester_id,
          title: row.title,
          description: ticketDescription(definition.fields, routeAnswers(row.answers_json)),
          category: row.ticket_category,
          impact: 1,
          urgency: 1,
          group: ticketGroup ?? row.fulfillment_group_id,
          kind: 'request',
          routingSource: 'catalog', catalogItem:row.item_id,
        }));
        if (tasks) writes.push(...fulfillmentStatements(ctx, event, at, tasks, {
          ticketId, requestId: id, requesterId: row.requester_id, category: row.ticket_category,
        }));
      }
      writes.push(statement(ctx, `UPDATE catalog_requests SET state = ?,workflow_state = ?,
        step_index = ?,version = version + 1,content_version = ?,route_json = ?,route_digest = ?,
        ticket_id = ?,updated_at = ? WHERE id = ? AND ${committed}`,
      nextState, plan.to, nextStepIndex, contentVersion, nextRouteJson, nextRouteDigest,
      ticketId ?? row.ticket_id, at, id, event));
      if (ticketId) for (const loan of loans) writes.push(statement(ctx,`INSERT INTO surf_loans
        (parent,request_id,kind,task,method,last_event,updated_at) SELECT ?,?,?,?,?,?,? WHERE ${committed}`,
        ticketId,id,loan.kind,loan.task,loan.method,event,at,event));
      if (device && ticketId && deployTask && checkTask) writes.push(statement(ctx,`INSERT INTO surf_device_jobs
        (parent,request_id,deploy_task,check_task,asset_tag,app) SELECT ?,?,?,?,?,? WHERE ${committed}`,
        ticketId,id,deployTask.id,checkTask.id,String(device.device),String(device.app),event));
      if (contractor && ticketId) {
        writes.push(statement(ctx,`INSERT INTO surf_contract_jobs
          (ticket_id,request_id,external_id,kind,updated_at) SELECT ?,?,?,?,? WHERE ${committed}`,
          ticketId,id,contractor.target,contractor.kind,at,event));
        const binding=contractBinding(ctx.company);
        writes.push(statement(ctx,`INSERT INTO surf_contract_bindings(ticket_id,provider,binding)
          SELECT ?,?,? WHERE ${committed}`,
          ticketId,binding.provider,binding.binding,event));
      }
      if (action !== 'decision') writes.push(...noteWrite(ctx,event,at,reason));
      return writes;
    },
  });
  return json(result);
}

// ---------------------------------------------------------------------------
// Delegations
// ---------------------------------------------------------------------------

function aliasInput(body: Record<string, unknown>, keys: string[]) {
  let found: unknown;
  let present = false;
  for (const key of keys) {
    if (body[key] === undefined) continue;
    if (present && JSON.stringify(found) !== JSON.stringify(body[key])) {
      invalid('同じ項目に異なる値が指定されています。');
    }
    found = body[key];
    present = true;
  }
  return { present, value: found };
}

function timestamp(value: unknown, label: string, edge: 'start' | 'end') {
  if (typeof value !== 'string') return invalid(`${label}を入力してください。`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const time = edge === 'start' ? 'T00:00:00.000Z' : 'T23:59:59.999Z';
    const parsed = new Date(value + time);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      return invalid(`${label}に有効な日時を入力してください。`);
    }
    return value + time;
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return invalid(`${label}に有効な日時を入力してください。`);
  return parsed.toISOString();
}

function delegationView(row: DelegationRow, viewer: string) {
  const now = new Date().toISOString();
  const effective = row.state === 'cancelled'
    ? 'cancelled'
    : row.starts_at > now ? 'scheduled'
      : row.ends_at < now ? 'expired' : 'active';
  return {
    id: row.id,
    delegator_id: row.delegator_id,
    delegator_name: row.delegator_name,
    delegate_id: row.delegate_id,
    delegate_name: row.delegate_name,
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    reason: row.reason,
    state: row.state,
    effective_state: effective,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
    can_cancel: row.delegator_id === viewer && row.state === 'active',
    as_delegate: row.delegate_id === viewer,
  };
}

const delegationSelect = `SELECT d.id,d.delegator_id,delegator.name AS delegator_name,
    d.delegate_id,delegate.name AS delegate_name,d.starts_at,d.ends_at,d.reason,d.state,d.version,
    d.created_at,d.updated_at,d.cancelled_at,d.cancel_reason
  FROM catalog_approval_delegations d
  JOIN users delegator ON delegator.id = d.delegator_id
  JOIN users delegate ON delegate.id = d.delegate_id`;

async function delegationRows(ctx: Context, userId: string) {
  return rows<DelegationRow>(statement(ctx, `${delegationSelect}
    WHERE d.delegator_id = ? OR d.delegate_id = ?
    ORDER BY d.starts_at DESC,d.id`, userId, userId));
}

export async function approvalDelegationList(ctx: Context, url: URL) {
  const requested = url.searchParams.get('userId');
  let userId = ctx.actor.id;
  if (requested !== null && requested !== '') {
    if (ctx.actor.role !== 'admin') forbidden();
    userId = field(requested, '利用者', 80);
  }
  const [records, candidates] = await Promise.all([
    delegationRows(ctx, userId),
    statement(ctx, `SELECT id,name,role FROM users
      WHERE active = 1 AND role IN ('agent','admin') AND id != ? ORDER BY name`, userId)
      .all<{ id: string; name: string; role: string }>(),
  ]);
  return json({
    delegations: records.map((row) => delegationView(row, ctx.actor.id)),
    candidates: candidates.results,
  });
}

export async function approvalDelegationOptions(ctx: Context) {
  const result = await statement(ctx, `SELECT id,name,role FROM users
    WHERE active = 1 AND role IN ('agent','admin') AND id != ?
    ORDER BY name,id`, ctx.actor.id).all<{ id: string; name: string; role: string }>();
  const existing = await delegationRows(ctx, ctx.actor.id);
  return json({
    candidates: result.results,
    delegations: existing.map((row) => delegationView(row, ctx.actor.id)),
  });
}

export async function approvalDelegationCreate(ctx: Context) {
  const body = await jsonInput(ctx.request, [
    'delegateId', 'delegate_id', 'startsAt', 'starts_at', 'endsAt', 'ends_at',
    'start', 'end', 'reason',
  ]);
  const delegateValue = aliasInput(body, ['delegateId', 'delegate_id']);
  const startValue = aliasInput(body, ['startsAt', 'starts_at', 'start']);
  const endValue = aliasInput(body, ['endsAt', 'ends_at', 'end']);
  if (!delegateValue.present || !startValue.present || !endValue.present) {
    return invalid('代理者と期間を指定してください。');
  }
  const delegateId = field(delegateValue.value, '代理者', 80);
  const startsAt = timestamp(startValue.value, '開始日時', 'start');
  const endsAt = timestamp(endValue.value, '終了日時', 'end');
  if (startsAt >= endsAt) return invalid('終了日時は開始日時より後にしてください。');
  if (Date.parse(endsAt) - Date.parse(startsAt) > 366 * 24 * 60 * 60 * 1000) {
    return invalid('委任期間は366日以内にしてください。');
  }
  const reason = field(body.reason ?? '', '委任理由', 600);
  const input = [delegateId, startsAt, endsAt, reason];
  const replay = await replayed(ctx, 'catalog.delegation.create', input);
  if (replay) return json(replay, 200);
  if (delegateId === ctx.actor.id) {
    throw new HttpError(409, 'DELEGATION_INVALID', '本人を代理者に指定できません。');
  }
  const [actor, delegate] = await Promise.all([
    statement(ctx, `SELECT id,role,active FROM users WHERE id = ?`, ctx.actor.id)
      .first<{ id: string; role: string; active: number }>(),
    statement(ctx, `SELECT id,role,active FROM users WHERE id = ?`, delegateId)
      .first<{ id: string; role: string; active: number }>(),
  ]);
  if (!actor || Number(actor.active) !== 1 || !['agent', 'admin'].includes(actor.role)) {
    forbidden();
  }
  if (!delegate || Number(delegate.active) !== 1 || !['agent', 'admin'].includes(delegate.role)) {
    throw new HttpError(409, 'DELEGATION_INVALID', '代理者は有効なエージェントまたは管理者を指定してください。');
  }
  const overlap = await statement(ctx, `SELECT 1 FROM catalog_approval_delegations
    WHERE delegator_id = ? AND state = 'active' AND starts_at < ? AND ends_at > ?`,
  ctx.actor.id, endsAt, startsAt).first();
  if (overlap) {
    throw new HttpError(409, 'DELEGATION_OVERLAP', '同じ期間に有効な代理承認が設定されています。');
  }
  const id = crypto.randomUUID();
  const result = await commit(ctx, {
    action: 'catalog.delegation.create', target: id, input,
    gate: `SELECT 1 FROM users a JOIN users d ON d.id = ? AND d.active = 1 AND d.role IN ('agent','admin')
      WHERE a.id = ? AND a.active = 1 AND a.role IN ('agent','admin') AND a.id != d.id
      AND NOT EXISTS (SELECT 1 FROM catalog_approval_delegations x
        WHERE x.delegator_id = a.id AND x.state = 'active' AND x.starts_at < ? AND x.ends_at > ?)`,
    gateArgs: [delegateId, ctx.actor.id, endsAt, startsAt],
    detail: `json_object('delegatorId',?,'delegateId',?,'startsAt',?,'endsAt',?${reasonRecorded(reason)})`,
    detailArgs: [ctx.actor.id, delegateId, startsAt, endsAt],
    write: (event, at) => [statement(ctx, `INSERT INTO catalog_approval_delegations
      (id,delegator_id,delegate_id,starts_at,ends_at,reason,state,version,created_at,updated_at,event_id)
      SELECT ?,?,?,?,?,?,'active',1,?,?,? WHERE ${committed}`,
    id, ctx.actor.id, delegateId, startsAt, endsAt, reason, at, at, event, event)],
  });
  const record = await statement(ctx, `${delegationSelect} WHERE d.id = ?`, id)
    .first<DelegationRow>();
  return json({ ...result, delegation: record ? delegationView(record, ctx.actor.id) : null },
    result.replay ? 200 : 201);
}

export async function approvalDelegationCancel(ctx: Context, id: string) {
  if (!uuid.test(id)) return missing();
  const current = await statement(ctx, `SELECT id,delegator_id,delegate_id,state,version
    FROM catalog_approval_delegations WHERE id = ?`, id).first<{
      id: string; delegator_id: string; delegate_id: string; state: string; version: number;
    }>();
  if (!current) return missing();
  const isDelegator = current.delegator_id === ctx.actor.id;
  const isDelegate = current.delegate_id === ctx.actor.id;
  const isAdmin = ctx.actor.role === 'admin';
  if (!isDelegator && !isDelegate && !isAdmin) return missing();
  const body = await jsonInput(ctx.request, ['version', 'reason']);
  const version = body.version === undefined ? null : integer(body.version, 1, 2_147_483_647);
  const reason = field(body.reason ?? '', '取消理由', 600, 0);
  if (!isDelegator && !isAdmin) forbidden();
  const input = [id, version, reason];
  const replay = await replayed(ctx, 'catalog.delegation.cancel', input);
  if (replay) return json(replay);
  if (current.state !== 'active') conflict();
  if (version !== null && current.version !== version) conflict();
  const delegate = await statement(ctx, `SELECT delegate_id FROM catalog_approval_delegations WHERE id = ?`, id)
    .first<{ delegate_id: string }>();
  const at = new Date().toISOString();
  const result = await commit(ctx, {
    action: 'catalog.delegation.cancel', target: id, input,
    gate: `SELECT 1 FROM catalog_approval_delegations d JOIN users a ON a.id = ? AND a.active = 1
      WHERE d.id = ? AND d.state = 'active' AND (d.delegator_id = a.id OR a.role = 'admin')
      ${version === null ? '' : 'AND d.version = ?'}`,
    gateArgs: version === null ? [ctx.actor.id, id] : [ctx.actor.id, id, version],
    detail: `json_object('delegatorId',?,'delegateId',?,'from','active','state','cancelled'${reasonRecorded(reason)})`,
    detailArgs: [current.delegator_id, delegate?.delegate_id ?? null],
    write: (event, at) => [statement(ctx, `UPDATE catalog_approval_delegations SET state = 'cancelled',
      version = version + 1,updated_at = ?,cancelled_at = ?,cancel_reason = ?,cancel_event_id = ?
      WHERE id = ? AND ${committed}`, at, at, reason, event, id, event)],
  });
  const record = await statement(ctx, `${delegationSelect} WHERE d.id = ?`, id)
    .first<DelegationRow>();
  return json({ ...result, delegation: record ? delegationView(record, ctx.actor.id) : null });
}

// ---------------------------------------------------------------------------
// HTTP route owned by this module
// ---------------------------------------------------------------------------

export async function workflowRuntimeRoute(ctx: Context, url: URL): Promise<Response | undefined> {
  const prefix = '/api/v1/';
  if (!url.pathname.startsWith(prefix)) return undefined;
  const path = url.pathname.slice(prefix.length).split('/');
  if (path.some((part) => part === '')) return undefined;
  const [collection, id, action] = path;
  if (!['approval-delegations', 'delegations'].includes(collection ?? '')) return undefined;
  const method = ctx.request.method;
  if (path.length === 1) {
    if (method === 'GET') return approvalDelegationList(ctx, url);
    if (method === 'POST') return approvalDelegationCreate(ctx);
    return undefined;
  }
  if (path.length === 2 && id === 'options' && method === 'GET') return approvalDelegationOptions(ctx);
  if (path.length === 3 && id && action === 'cancel' && method === 'POST') {
    return approvalDelegationCancel(ctx, id);
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Read helpers used by the legacy catalog entry points
// ---------------------------------------------------------------------------

export interface RuntimeFormView {
  fields: CatalogFormField[];
  form_fields: CatalogFormField[];
  legacy_fields: ReturnType<typeof legacyFieldsProjection>;
  workflow: ApprovalWorkflow;
  workflow_revision: number;
  workflow_digest: string;
  content_digest: string | null;
  restored_from: number | null;
  runtime: true;
}

export async function runtimeFormView(row: RevisionRow): Promise<RuntimeFormView> {
  const definition = await parseDefinition(row);
  const visible = definition.fields;
  return {
    fields: visible,
    form_fields: visible,
    legacy_fields: legacyFieldsProjection(visible),
    workflow: definition.workflow,
    workflow_revision: row.workflow_revision,
    workflow_digest: definition.workflowDigest,
    content_digest: row.content_digest,
    restored_from: row.restored_from,
    runtime: true,
  };
}

export async function runtimeRequestMarker(ctx: Context, id: string) {
  const row = await statement(ctx, `SELECT route_json FROM catalog_requests WHERE id = ?`, id)
    .first<{ route_json: string | null }>();
  return Boolean(row?.route_json);
}

export async function runtimeRevisionMarker(ctx: Context, itemId: string, revision: number) {
  const row = await statement(ctx, `SELECT form_json FROM catalog_revisions
    WHERE item_id = ? AND revision = ?`, itemId, revision).first<{ form_json: string | null }>();
  return Boolean(row?.form_json);
}
