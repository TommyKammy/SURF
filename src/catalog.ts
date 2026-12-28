import { proxyTargets } from './incident-intake.js';
import { cancelHeld, queueList } from './manager-routing.js';
import { approvalInitial, approvalTransition, decisions, type RequestState } from './approval-state.js';
import { normalizeCatalogAnswers, parseCatalogFields } from './catalog-schema.js';
import { fulfillmentDetail, fulfillmentPlan, fulfillmentStatements } from './fulfillment.js';
import { choice, conflict, field, forbidden, HttpError, integer, json, jsonInput, missing } from './http.js';
import { activeActor, commit, committed, rows, statement, visibleTicket, type Context } from './store.js';
import { insertTicket } from './tickets.js';
import {
  bindsProxySubject,
  isRuntimeRevision,
  heldRequestRead,
  runtimeFormView,
  runtimeRequestAction,
  runtimeRequestCreate,
  runtimeRequestListData,
  runtimeRequestRead,
} from './workflow-runtime.js';

interface CatalogRevision {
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

interface RequestRow extends CatalogRevision {
  id: string;
  requester_id: string;
  requester_name: string;
  state: RequestState;
  version: number;
  content_version: number;
  updated_at: string;
  answers_json: string;
  own_request: number;
  can_decide: number;
  visible_ticket_id: string | null;
  visible_ticket_number: number | null;
}

interface ApprovalRow {
  step: 'manager' | 'owner';
  content_version: number;
  decision: typeof decisions[number];
  reason: string;
  decided_at: string;
  actor: string;
}

// The legacy gate and the explanation share these conditions so a rejected
// request never names a state the gate would have accepted.
const routeGuidance = {
  ownerMissing: 'このサービスの承認者が設定されていません。',
  ownerUnavailable: 'このサービスの承認者は、いま承認できない状態です。',
  managerMissing: 'あなたの上長が登録されていません。',
  managerUnavailable: 'あなたの上長は、いま承認できない状態です。',
  self: 'あなた自身が承認者になるため、申請できません。',
  same: '上長とサービスの承認者が同じ人のため、申請できません。',
  changed: '申請した時から承認者が変わったため、このまま再申請できません。取り消してから、新しく申請してください。',
  contact: '管理者に連絡してください。',
} as const;

function routeFailureMessage(issues: string[]) {
  if (issues.length === 0) return null;
  if (issues.length === 1 && issues[0] === routeGuidance.changed) return issues[0];
  return [...issues, routeGuidance.contact].join('\n');
}

// Runs only after commit() refused, so idempotent replays keep their receipt
// and a real revision change stays the generic conflict.
async function explainConflict(error: unknown, explain: () => Promise<string | null> | null): Promise<never> {
  const message = error instanceof HttpError && error.code === 'CONFLICT' ? await explain() : null;
  if (message) throw new HttpError(409, 'ROUTE_UNAVAILABLE', message);
  throw error;
}

function unavailableApprover(active: number | null, role: string | null) {
  return Number(active) !== 1 || !['agent', 'admin'].includes(role ?? '');
}

const managerAuthority = `(r.manager_id = u.id AND u.active = 1 AND u.role IN ('agent','admin'))`;
const ownerAuthority = `EXISTS (SELECT 1 FROM catalog_owners o
  WHERE o.item_id = r.item_id AND o.approver_id = u.id AND u.id = r.owner_id)`;
const staff = "u.role IN ('agent','admin')";
const decide = `(${staff} AND ((r.state = 'manager' AND ${managerAuthority})
  OR (r.state = 'owner' AND ${ownerAuthority})))`;
const visible = `(r.requester_id = u.id OR u.role = 'admin' OR (${staff} AND (
  ${managerAuthority} OR (${ownerAuthority} AND (r.state = 'owner' OR EXISTS (
    SELECT 1 FROM catalog_approvals a WHERE a.request_id = r.id AND a.content_version = r.content_version
    AND a.step = 'owner' AND a.actor_id = u.id
  )))
)))`;

function form(row: CatalogRevision) {
  return parseCatalogFields(row.fields_json);
}

export function catalogList(ctx: Context) {
  return rows(statement(ctx, `SELECT v.item_id,v.revision,v.title,v.summary,g.name AS fulfillment_group
    FROM catalog_items i JOIN catalog_revisions v ON v.item_id = i.item_id AND v.revision = i.current_revision
    JOIN support_groups g ON g.id = v.fulfillment_group_id AND g.active = 1 JOIN users u ON ${activeActor}
    ORDER BY v.item_id`, ctx.actor.id)).then((items) => json({ items }));
}

export async function catalogRead(ctx: Context, item: string) {
  const row = await currentCatalog(ctx, item);
  if (isRuntimeRevision(row)) {
    const view = await runtimeFormView(row);
    return json({ item: {
      item_id: row.item_id, revision: row.revision, title: row.title, summary: row.summary,
      targets: await proxyTargets(ctx,'catalog'), bind_subject:bindsProxySubject(ctx,item),
      fields: view.legacy_fields, form_fields: view.form_fields,
      workflow: view.workflow, workflow_revision: view.workflow_revision,
      workflow_digest: view.workflow_digest, content_digest: view.content_digest,
      restored_from: view.restored_from,
    } });
  }
  return json({ item: {
    item_id: row.item_id, revision: row.revision, title: row.title, summary: row.summary, fields: form(row),
  } });
}

async function currentCatalog(ctx: Context, item: string) {  const row = await statement(ctx, `SELECT v.item_id,v.revision,v.title,v.summary,v.fields_json,v.form_json,
    v.workflow_json,v.state_definition_json,v.workflow_digest,v.content_digest,v.restored_from,
    v.ticket_category,v.fulfillment_group_id,v.workflow_revision FROM catalog_items i
    JOIN catalog_revisions v ON v.item_id = i.item_id AND v.revision = i.current_revision
    JOIN support_groups g ON g.id = v.fulfillment_group_id AND g.active = 1
    JOIN users u ON ${activeActor} WHERE i.item_id = ?`, ctx.actor.id, item).first<CatalogRevision>();
  if (!row) return missing();
  return row;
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

const requestModes = ['mine','approval','all'] as const;

async function legacyRequestList(ctx: Context, mode: typeof requestModes[number]) {
  const records = await rows<Record<string, unknown>>(statement(ctx, `SELECT r.id,v.title,r.state,r.updated_at,requester.name AS requester_name,
      r.content_version
    FROM catalog_requests r JOIN catalog_revisions v ON v.item_id = r.item_id AND v.revision = r.catalog_revision
    JOIN users requester ON requester.id = r.requester_id JOIN users u ON ${activeActor}
    WHERE r.route_json IS NULL AND ${visible} AND (
      (? = 'mine' AND r.requester_id = u.id) OR (? = 'approval' AND ${decide}) OR (? = 'all' AND u.role = 'admin')
    ) ORDER BY r.updated_at DESC,r.id LIMIT 101`, ctx.actor.id, mode, mode, mode));
  return { requests: records.slice(0,100), truncated: records.length > 100 };
}

export async function requestList(ctx: Context, url: URL) {
  const requested=url.searchParams.get('mode') ?? 'mine';
  if(ctx.company && requested==='routing') {
    const {requests,canRoute}=await queueList(ctx,requested);
    return json({requests:requests.slice(0,100),truncated:requests.length>100,canRoute});
  }
  const mode = choice(requested, requestModes);
  // Old and extended publications run side by side; each query applies its own
  // visibility rule before the two bounded result sets are merged.
  const [legacy, extended, held] = await Promise.all([
    legacyRequestList(ctx, mode),
    runtimeRequestListData(ctx, url),
    queueList(ctx,mode),
  ]);
  const merged = [...legacy.requests, ...extended.requests, ...held.requests]
    .sort((left, right) => String(right.updated_at).localeCompare(String(left.updated_at)) ||
      String(left.id).localeCompare(String(right.id)));
  return json({
    requests: merged.slice(0, 100),
    ...(held.canRoute ? {canRoute:true} : {}),
    truncated: legacy.truncated || extended.truncated || merged.length > 100,
  });
}

async function requestSnapshot(ctx: Context, id: string) {
  const record = statement(ctx, `SELECT r.id,r.requester_id,r.state,r.version,r.content_version,r.updated_at,
    requester.name AS requester_name, s.answers_json,
    v.item_id,v.revision,v.title,v.summary,v.fields_json,v.ticket_category,v.fulfillment_group_id,v.workflow_revision,
    (r.requester_id = u.id) AS own_request, ${decide} AS can_decide,
    CASE WHEN ${visibleTicket} THEN t.id END AS visible_ticket_id,
    CASE WHEN ${visibleTicket} THEN t.number END AS visible_ticket_number
    FROM catalog_requests r
    JOIN catalog_revisions v ON v.item_id = r.item_id AND v.revision = r.catalog_revision
    JOIN catalog_submissions s ON s.request_id = r.id AND s.content_version = r.content_version
    JOIN users requester ON requester.id = r.requester_id
    LEFT JOIN tickets t ON t.id = r.ticket_id
    JOIN users u ON ${activeActor} WHERE r.id = ? AND ${visible}`, ctx.actor.id, id);
  const history = statement(ctx, `SELECT a.step,a.content_version,a.decision,a.reason,a.decided_at,actor.name AS actor
    FROM catalog_approvals a JOIN catalog_requests r ON r.id = a.request_id
    JOIN users actor ON actor.id = a.actor_id JOIN users u ON ${activeActor}
    WHERE r.id = ? AND ${visible} ORDER BY a.content_version DESC, a.decided_at DESC LIMIT 100`, ctx.actor.id, id);
  const [main, log] = await ctx.db.batch<RequestRow | ApprovalRow>([record, history]);
  const row = main.results[0];
  if (!row || !('requester_id' in row)) return missing();
  return { row, history: log.results.filter((entry): entry is ApprovalRow => 'step' in entry) };
}

async function requestKind(ctx: Context, id: string) {
  const marker = await statement(ctx, `SELECT route_json,workflow_state FROM catalog_requests WHERE id = ?`, id)
    .first<{ route_json: string | null; workflow_state: string | null }>();
  if (ctx.company && (!marker || marker.workflow_state==='routing')) return 'held';
  if (!marker) return missing();
  return marker.route_json ? 'runtime' : 'legacy';
}

export async function requestRead(ctx: Context, id: string) {
  const kind=await requestKind(ctx,id);
  if (kind!=='runtime' && new URL(ctx.request.url).searchParams.has('mail')) return missing();
  if (kind==='held') return heldRequestRead(ctx,id);
  if (kind==='runtime') return runtimeRequestRead(ctx,id);
  return legacyRequestRead(ctx, id);
}

async function legacyRequestRead(ctx: Context, id: string) {
  const { row, history } = await requestSnapshot(ctx, id);
  const current = await statement(ctx, `SELECT r.version FROM catalog_requests r JOIN users u ON ${activeActor}
    WHERE r.id = ? AND ${visible}`, ctx.actor.id, id).first<{ version: number }>();
  if (!current) return missing();
  if (current.version !== row.version) return conflict();
  return json({ request: {
    id: row.id, item_id: row.item_id, revision: row.revision, title: row.title,
    state: row.state, version: row.version, content_version: row.content_version, updated_at: row.updated_at,
    requester_name: row.requester_name, answers: JSON.parse(row.answers_json), fields: form(row),
    can_decide: Boolean(row.can_decide), approver_change_needed: false, own_request: Boolean(row.own_request),
    ticket: row.visible_ticket_id ? { id: row.visible_ticket_id, number: row.visible_ticket_number } : null,
  }, history });
}

async function createRouteIssues(ctx: Context, item: string, revision: number) {
  const row = await statement(ctx, `SELECT i.current_revision,
      o.item_id AS owner_item,o.approver_id,
      approver.id AS approver_user_id,approver.active AS approver_active,approver.role AS approver_role,
      requester.id AS requester_id,requester.manager_id,
      manager.id AS manager_user_id,manager.active AS manager_active,manager.role AS manager_role
    FROM catalog_items i
    LEFT JOIN catalog_owners o ON o.item_id = i.item_id
    LEFT JOIN users approver ON approver.id = o.approver_id
    LEFT JOIN users requester ON requester.id = ?
    LEFT JOIN users manager ON manager.id = requester.manager_id
    WHERE i.item_id = ?`, ctx.actor.id, item).first<{
    current_revision: number;
    owner_item: string | null;
    approver_id: string | null;
    approver_user_id: string | null;
    approver_active: number | null;
    approver_role: string | null;
    requester_id: string | null;
    manager_id: string | null;
    manager_user_id: string | null;
    manager_active: number | null;
    manager_role: string | null;
  }>();
  if (!row || row.current_revision !== revision || !row.requester_id) return null;
  const issues: string[] = [];
  if (!row.owner_item) issues.push(routeGuidance.ownerMissing);
  else if (!row.approver_user_id || unavailableApprover(row.approver_active, row.approver_role)) {
    issues.push(routeGuidance.ownerUnavailable);
  }
  if (!row.manager_id || !row.manager_user_id) issues.push(routeGuidance.managerMissing);
  else if (unavailableApprover(row.manager_active, row.manager_role)) {
    issues.push(routeGuidance.managerUnavailable);
  }
  if (row.manager_id === row.requester_id || row.approver_id === row.requester_id) {
    issues.push(routeGuidance.self);
  }
  if (row.manager_id && row.approver_id && row.manager_id === row.approver_id) {
    issues.push(routeGuidance.same);
  }
  return routeFailureMessage(issues);
}

export async function requestCreate(ctx: Context) {
  const input = await jsonInput(ctx.request, ['itemId','revision','answers','onBehalfOf']);
  const item = field(input.itemId, '申請種別', 40);
  const revision = integer(input.revision, 1, 2_147_483_647);
  // Resolve the submitted immutable revision so a retry still works after a new catalog publication.
  const row = await statement(ctx, `SELECT v.item_id,v.revision,v.title,v.summary,v.fields_json,v.form_json,
    v.workflow_json,v.state_definition_json,v.workflow_digest,v.content_digest,v.restored_from,
    v.ticket_category,v.fulfillment_group_id,v.workflow_revision FROM catalog_revisions v
    JOIN users u ON ${activeActor} WHERE v.item_id = ? AND v.revision = ?`, ctx.actor.id, item, revision)
    .first<CatalogRevision>();
  if (!row) return missing();
  // Extended publications are fail-closed on the runtime path. They never fall
  // back to approval-state.ts, which only understands workflow revision 1.
  if (isRuntimeRevision(row)) return runtimeRequestCreate(ctx, input);
  if ('onBehalfOf' in input) {
    if (ctx.actor.role === 'requester') forbidden();
    throw new HttpError(400,'INVALID_INPUT','この申請では代理申請を利用できません。');
  }
  const state = approvalInitial(row.workflow_revision);
  const answers = normalizeCatalogAnswers(input.answers, form(row));
  const id = crypto.randomUUID();
  const route = `FROM users requester JOIN catalog_owners o ON o.item_id = ?
    JOIN users manager ON manager.id = requester.manager_id AND manager.active = 1 AND manager.role IN ('agent','admin')
    JOIN users owner ON owner.id = o.approver_id AND owner.active = 1 AND owner.role IN ('agent','admin')
    WHERE requester.id = ? AND requester.active = 1
    AND manager.id != owner.id AND manager.id != requester.id AND owner.id != requester.id`;
  const result = await commit(ctx, {
    action: 'catalog.submit', target: id, input: [item, revision, answers],
    gate: `SELECT 1 FROM catalog_items i WHERE i.item_id = ? AND i.current_revision = ? AND EXISTS (SELECT 1 ${route})`,
    gateArgs: [item, revision, item, ctx.actor.id],
    detail: "json_object('item',?,'catalogRevision',?,'contentVersion',1,'workflowRevision',?,'state',?)",
    detailArgs: [item,revision,row.workflow_revision,state],
    write: (event, now) => [
      statement(ctx, `INSERT INTO catalog_requests
        (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,created_at,updated_at)
        SELECT ?,?,?,?,manager.id,o.approver_id,?,?,? ${route} AND ${committed}`,
      id,item,revision,ctx.actor.id,state,now,now,item,ctx.actor.id,event),
      addSubmission(ctx, event, now, id, 1, answers),
    ],
  }).catch((error) => explainConflict(error, () => createRouteIssues(ctx, item, revision)));
  return json(result, result.replay ? 200 : 201);
}

function addSubmission(ctx: Context, event: string, now: string, id: string, contentVersion: number, answers: Record<string,string>) {
  return statement(ctx, `INSERT INTO catalog_submissions (request_id,content_version,answers_json,submitted_at)
    SELECT ?,?,?,? WHERE ${committed}`, id,contentVersion,JSON.stringify(answers),now,event);
}

const routeStillAssigned = `EXISTS (SELECT 1 FROM users approver
  WHERE approver.id = r.manager_id AND approver.active = 1 AND approver.role IN ('agent','admin'))
  AND EXISTS (SELECT 1 FROM catalog_owners o JOIN users approver ON approver.id = o.approver_id
  WHERE o.item_id = r.item_id AND o.approver_id = r.owner_id AND approver.active = 1 AND approver.role IN ('agent','admin'))`;

async function resubmitRouteIssues(ctx: Context, id: string, snapshot: RequestRow) {
  const row = await statement(ctx, `SELECT r.item_id,r.version,r.content_version,r.state,
      r.requester_id,r.manager_id,r.owner_id,requester.manager_id AS current_manager_id,
      o.item_id AS owner_item,o.approver_id,
      approver.id AS approver_user_id,approver.active AS approver_active,approver.role AS approver_role,
      manager.id AS manager_user_id,manager.active AS manager_active,manager.role AS manager_role
    FROM catalog_requests r
    LEFT JOIN users requester ON requester.id = r.requester_id
    LEFT JOIN catalog_owners o ON o.item_id = r.item_id
    LEFT JOIN users approver ON approver.id = o.approver_id
    LEFT JOIN users manager ON manager.id = r.manager_id
    WHERE r.id = ?`, id).first<{
    item_id: string;
    version: number;
    content_version: number;
    state: RequestState;
    requester_id: string;
    manager_id: string;
    owner_id: string;
    current_manager_id: string | null;
    owner_item: string | null;
    approver_id: string | null;
    approver_user_id: string | null;
    approver_active: number | null;
    approver_role: string | null;
    manager_user_id: string | null;
    manager_active: number | null;
    manager_role: string | null;
  }>();
  if (!row || row.version !== snapshot.version || row.content_version !== snapshot.content_version ||
      row.state !== snapshot.state || row.requester_id !== ctx.actor.id) return null;
  const issues: string[] = [];
  let changed = false;
  if (!row.owner_item) issues.push(routeGuidance.ownerMissing);
  else {
    if (!row.approver_user_id || unavailableApprover(row.approver_active, row.approver_role)) {
      issues.push(routeGuidance.ownerUnavailable);
    }
    if (row.approver_id !== row.owner_id) changed = true;
  }
  if (!row.manager_id || !row.manager_user_id) issues.push(routeGuidance.managerMissing);
  else if (unavailableApprover(row.manager_active, row.manager_role)) {
    issues.push(routeGuidance.managerUnavailable);
  }
  // The legacy gate checks the requester's manager equality only in a
  // company-scoped environment, so the explanation must not widen it.
  if (ctx.company && row.current_manager_id !== row.manager_id) changed = true;
  if (changed) issues.push(routeGuidance.changed);
  return routeFailureMessage(issues);
}

export async function requestAction(ctx: Context, id: string, action: 'decision' | 'resubmit' | 'cancel') {
  const kind=await requestKind(ctx,id);
  if (kind==='held' && action==='resubmit') return runtimeRequestAction(ctx,id,action); // replay only
  if (kind==='held') return action==='cancel'?cancelHeld(ctx,id):missing();
  if (kind==='runtime') return runtimeRequestAction(ctx,id,action);
  return legacyRequestAction(ctx, id, action);
}

async function legacyRequestAction(ctx: Context, id: string, action: 'decision' | 'resubmit' | 'cancel') {
  const body = await jsonInput(ctx.request, action === 'decision' ? ['version','decision','reason'] :
    action === 'resubmit' ? ['version','answers'] : ['version']);
  const version = integer(body.version, 1, 2_147_483_647);
  const { row } = await requestSnapshot(ctx, id);
  const decision = action === 'decision' ? choice(body.decision, decisions) : null;
  const reason = decision ? field(body.reason ?? '', 'コメント', 600, decision === 'approve' ? 0 : 1) : '';
  const answers = action === 'resubmit' ? normalizeCatalogAnswers(body.answers, form(row)) : null;
  const authorized = decision ? row.can_decide : row.own_request;
  if (row.version === version && !authorized) {
    throw new HttpError(403, 'FORBIDDEN', 'この申請を操作する権限がありません。');
  }
  const plan = authorized && row.version === version
    ? await approvalTransition(row.workflow_revision, row.state, version, decision ?? (action === 'cancel' ? 'cancel' : 'resubmit'))
    : null;
  const ticketId = plan?.to === 'approved' ? crypto.randomUUID() : null;
  const ticketGroup = ticketId ? await activeFulfillmentGroup(ctx, row.fulfillment_group_id) : null;
  // An item with a fulfillment template gets its child tasks in this batch.
  const tasks = ticketId ? await fulfillmentPlan(ctx, {
    itemId: row.item_id, requestTitle: row.title, fields: form(row),
    answers: JSON.parse(row.answers_json) as Record<string, unknown>, at: new Date().toISOString(),
  }) : null;
  const contentVersion = row.content_version + (action === 'resubmit' ? 1 : 0);
  const result = await commit(ctx, {
    action: 'catalog.' + action, target: id, input: [id, version, decision, reason, answers],
    gate: plan ? `SELECT 1 FROM catalog_requests r JOIN users u ON ${activeActor}
      WHERE r.id = ? AND r.version = ? AND r.content_version = ? AND r.state = ?
      AND ${decision ? decide : 'r.requester_id = u.id'} ${action === 'resubmit' ? 'AND ' + routeStillAssigned + (ctx.company?' AND u.manager_id=r.manager_id':'') : ''}
      ${ticketId ? "AND EXISTS (SELECT 1 FROM catalog_approvals a WHERE a.request_id = r.id AND a.content_version = r.content_version AND a.step = 'manager' AND a.actor_id = r.manager_id AND a.decision = 'approve')" : ''}`
      : 'SELECT 1 WHERE 0',
    gateArgs: plan ? [ctx.actor.id,id,plan.expectedRecordVersion,row.content_version,plan.from] : [],
    detail: "json_object('catalogRevision',?,'contentVersion',?,'from',?,'state',?,'step',?,'decision',?,'workflowRevision',?,'workflowDigest',?,'transition',?,'workTicketId',?,'fulfillment',json(?))",
    detailArgs: [row.revision,contentVersion,row.state,plan?.to ?? null,decision ? row.state : null,
      decision,row.workflow_revision,plan?.evidence.definition.contentDigest ?? null, plan?.evidence.transition ?? null,ticketId,
      fulfillmentDetail(tasks)],
    write: (event, now) => {
      if (!plan) return [];
      const statements = [];
      if (decision) {
        statements.push(statement(ctx, `INSERT INTO catalog_approvals
          (request_id,content_version,step,actor_id,decision,reason,event_id,decided_at)
          SELECT ?,?,?,?,?,?,?,? WHERE ${committed}`, id,row.content_version,row.state,
        ctx.actor.id,decision,reason,event,now,event));
      }
      if (answers) statements.push(addSubmission(ctx,event,now,id,contentVersion,answers));
      if (ticketId) {
        const fields = JSON.parse(row.answers_json) as Record<string,string>;
        const lines = form(row).filter((entry) => !entry.approvalOnly && fields[entry.key])
          .map((entry) => `${entry.label}：${fields[entry.key]}`);
        statements.push(insertTicket(ctx,event,now,{
          id: ticketId, requester: row.requester_id, title: row.title, description: lines.join('\n'),
          category: row.ticket_category, impact: 1, urgency: 1, group: ticketGroup ?? row.fulfillment_group_id,
          kind: 'request', routingSource: 'catalog',
        }));
        if (tasks) statements.push(...fulfillmentStatements(ctx, event, now, tasks, {
          ticketId, requestId: id, requesterId: row.requester_id, category: row.ticket_category,
        }));
      }
      statements.push(statement(ctx, `UPDATE catalog_requests SET state = ?,version = version+1,
        content_version = ?,ticket_id = ?,updated_at = ? WHERE id = ? AND ${committed}`,
      plan.to,contentVersion,ticketId,now,id,event));
      return statements;
    },
  }).catch((error) => explainConflict(error, () =>
    action === 'resubmit' && plan ? resubmitRouteIssues(ctx, id, row) : null));
  return json(result);
}
