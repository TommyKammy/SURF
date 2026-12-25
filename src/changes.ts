/**
 * Stage 5 change management.
 *
 * The module is mounted by the shared router with:
 *   import { changesRoute } from './changes.js';
 *   ... return changesRoute(ctx, url) ?? moduleRoute(ctx, url) ?? missing();
 *
 * It owns no shell files and opens no external connection. Approval, execution,
 * backout and post-implementation review are record-only operations backed by
 * the existing D1 tables, operations audit stream and stage 4 assets.
 */
import {
  choice, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing, uuid,
} from './http.js';
import {
  activeActor, commit, committed, manageAsset, replayed, rows, statement, visibleAsset,
  visibleAssetAs, visibleTicket, type Context, type Value,
} from './store.js';
import { noteReadSql, noteWrite, reasonRecorded, redactAudit } from './audit-notes.js';

export const changeStates = [
  'draft', 'review', 'approved', 'rejected', 'scheduled', 'in_progress',
  'completed', 'failed', 'rolled_back', 'reviewed', 'cancelled',
] as const;
export type ChangeState = typeof changeStates[number];
export const changeRisks = ['low', 'medium', 'high'] as const;
export type ChangeRisk = typeof changeRisks[number];
const outcomes = ['completed', 'failed', 'rolled_back'] as const;
type Outcome = typeof outcomes[number];
const decisions = ['approve', 'reject'] as const;
const reviewDecisions = ['accepted', 'follow_up'] as const;
const backoutStates = ['completed', 'failed', 'partial'] as const;
type BackoutState = typeof backoutStates[number];

interface ChangeRow extends Record<string, unknown> {
  number: number;
  id: string;
  ticket_id: string;
  owner_id: string;
  approver_id: string;
  reviewer_id: string;
  created_by: string;
  created_event_id: string;
  state: ChangeState;
  version: number;
  revision: number;
  current_approval_id: string | null;
  title: string;
  purpose: string;
  impact: string;
  risk: ChangeRisk;
  implementation_plan: string;
  test_plan: string;
  backout_plan: string;
  planned_start: string;
  planned_end: string;
  snapshot_hash: string;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
  assets_json: string;
  owner_name: string;
  approver_name: string;
  reviewer_name: string;
  creator_name: string;
  ticket_number: number;
  ticket_title: string;
  ticket_status: string;
  ticket_kind: string;
  snapshot?: string;
}

interface SnapshotAsset {
  id: string;
  assetTag: string;
  name: string;
  status: string;
  version: number;
  groupId: string;
  groupName: string;
}

interface Snapshot {
  type: 'normal';
  title: string;
  purpose: string;
  impact: string;
  risk: ChangeRisk;
  implementationPlan: string;
  testPlan: string;
  backoutPlan: string;
  plannedStart: string;
  plannedEnd: string;
  ticket: { id: string; number: number; title: string };
  assets: SnapshotAsset[];
  owner: { id: string; name: string };
  approver: { id: string; name: string };
  reviewer: { id: string; name: string };
}

interface PlanFields {
  title: string;
  purpose: string;
  impact: string;
  risk: ChangeRisk;
  implementationPlan: string;
  testPlan: string;
  backoutPlan: string;
  plannedStart: string;
  plannedEnd: string;
  ticketId: string;
  assetIds: string[];
  ownerId: string;
  approverId: string;
  reviewerId: string;
}

interface ApprovalRow {
  id: string;
  change_id: string;
  revision: number;
  snapshot_hash: string;
  approver_id: string;
  approver_name: string;
  requested_by: string;
  expires_at: string;
  created_at: string;
  decision_id: string | null;
  decision: 'approve' | 'reject' | null;
  reason: string | null;
  actor_id: string | null;
  decided_at: string | null;
  decision_event_id: string | null;
}

interface ResultRow {
  id: string;
  change_id: string;
  revision: number;
  approval_id: string;
  snapshot_hash: string;
  outcome: Outcome;
  summary: string;
  test_results: string;
  backout_performed: number;
  backout_summary: string;
  external_changes: number;
  started_at: string;
  finished_at: string;
  actor_id: string;
  actor_name: string;
  event_id: string;
}

interface BackoutRow {
  id: string;
  change_id: string;
  result_id: string;
  status: BackoutState;
  summary: string;
  actor_id: string;
  actor_name: string;
  event_id: string;
  occurred_at: string;
}

interface ReviewRow {
  id: string;
  change_id: string;
  result_id: string;
  decision: 'accepted' | 'follow_up';
  root_cause: string;
  lessons: string;
  prevention: string;
  reviewer_id: string;
  reviewer_name: string;
  event_id: string;
  reviewed_at: string;
}

interface RevisionRow {
  change_id: string;
  revision: number;
  snapshot: string;
  snapshot_hash: string;
  reason: string;
  actor_id: string;
  actor_name: string;
  event_id: string;
  created_at: string;
}

interface ConflictRow {
  id: string;
  number: number;
  title: string;
  state: string;
  planned_start: string;
  planned_end: string;
  owner_name: string;
}

const statesSql = changeStates.map((state) => `'${state}'`).join(',');
const manageChange = `(u.role = 'admin' OR c.created_by = u.id OR c.owner_id = u.id)`;
const executeChange = `(u.role = 'admin' OR c.owner_id = u.id)`;
export const visibleChange = `(u.role IN ('agent','admin') AND (
  u.role = 'admin' OR c.created_by = u.id OR c.owner_id = u.id
  OR c.approver_id = u.id OR c.reviewer_id = u.id
  OR EXISTS (
    SELECT 1 FROM change_assets ca JOIN assets a ON a.id = ca.asset_id
    WHERE ca.change_id = c.id AND EXISTS (
      SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = a.group_id))))`;

const assetsJson = `COALESCE((SELECT json_group_array(json_object(
  'id',asset.id,'assetTag',asset.asset_tag,'name',asset.name,'status',asset.status,
  'version',asset.version,'groupId',asset.group_id,'groupName',asset.group_name))
  FROM (SELECT a.id,a.asset_tag,a.name,a.status,a.version,a.group_id,g.name AS group_name
    FROM change_assets ca JOIN assets a ON a.id = ca.asset_id
    JOIN support_groups g ON g.id = a.group_id
    WHERE ca.change_id = c.id AND ${visibleAssetAs('a')}
    ORDER BY a.asset_tag,a.id) asset),'[]')`;

const summaryColumns = `c.number,c.id,c.ticket_id,c.owner_id,c.approver_id,c.reviewer_id,c.created_by,
  c.state,c.version,c.revision,c.current_approval_id,c.title,c.purpose,c.impact,c.risk,
  c.implementation_plan,c.test_plan,c.backout_plan,c.planned_start,c.planned_end,c.snapshot_hash,
  c.started_at,c.finished_at,c.created_at,c.updated_at,
  owner.name AS owner_name,approver.name AS approver_name,reviewer.name AS reviewer_name,
  creator.name AS creator_name,t.number AS ticket_number,t.title AS ticket_title,
  t.status AS ticket_status,t.kind AS ticket_kind,${assetsJson} AS assets_json`;
const summaryJoins = `FROM changes c
  JOIN users u ON ${activeActor}
  JOIN users owner ON owner.id = c.owner_id
  JOIN users approver ON approver.id = c.approver_id
  JOIN users reviewer ON reviewer.id = c.reviewer_id
  JOIN users creator ON creator.id = c.created_by
  JOIN tickets t ON t.id = c.ticket_id`;

function changeNumber(value: number) {
  return `CHG-${String(value).padStart(6, '0')}`;
}

function parseJson(value: string | null | undefined, fallback: unknown) {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return fallback;
  }
}

function parseAssets(row: ChangeRow): SnapshotAsset[] {
  const value = parseJson(row.assets_json, []);
  return Array.isArray(value) ? value as SnapshotAsset[] : [];
}

function snapshotAssetIds(snapshot: Snapshot | null) {
  if (!snapshot || !Array.isArray(snapshot.assets)) return [] as string[];
  return snapshot.assets
    .map((asset) => asset?.id)
    .filter((id): id is string => typeof id === 'string');
}

// Historical revisions may reference targets that are no longer linked to the
// change, have moved to another group or were deleted. Resolve the current ACL
// for the whole bounded history in one query so a removed-but-readable target
// remains visible while a target the viewer cannot read stays hidden.
async function readableSnapshotAssets(ctx: Context, snapshots: Array<Snapshot | null>) {
  const ids = [...new Set(snapshots.flatMap(snapshotAssetIds))];
  if (!ids.length) return new Set<string>();
  if (ctx.actor.role === 'admin') return new Set(ids);
  const result = await rows<{ id: string }>(statement(ctx, `SELECT a.id
    FROM json_each(?) entry
    JOIN assets a ON a.id = entry.value
    JOIN users u ON ${activeActor}
    WHERE ${visibleAsset}`, JSON.stringify(ids), ctx.actor.id));
  return new Set(result.map((asset) => asset.id));
}

// A change can be visible through one target or through its owner/approver
// while another target belongs to a group the viewer cannot read. Only the
// readable target rows are returned, including from saved snapshots/revisions;
// hidden rows are removed rather than exposed as a "permission denied" row.
function redactSnapshot(snapshot: Snapshot | null, visible: Set<string>): Snapshot | null {
  if (!snapshot) return null;
  return { ...snapshot, assets: snapshot.assets.filter((asset) => visible.has(asset.id)) };
}

function summary(row: ChangeRow, actor: { id: string; role: string }) {
  const assets = parseAssets(row);
  return {
    id: row.id,
    number: changeNumber(row.number),
    title: row.title,
    state: row.state,
    version: row.version,
    revision: row.revision,
    risk: row.risk,
    plannedStart: row.planned_start,
    plannedEnd: row.planned_end,
    owner: { id: row.owner_id, name: row.owner_name },
    approver: { id: row.approver_id, name: row.approver_name },
    reviewer: { id: row.reviewer_id, name: row.reviewer_name },
    createdBy: { id: row.created_by, name: row.creator_name },
    ticket: {
      id: row.ticket_id,
      number: row.ticket_number,
      title: row.ticket_title,
      status: row.ticket_status,
      kind: row.ticket_kind,
    },
    assets,
    currentApprovalId: row.current_approval_id,
    snapshotHash: row.snapshot_hash,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    canManage: canManage(row, actor),
    canExecute: canExecute(row, actor),
    availableActions: availableActions(row, actor),
  };
}

function canManage(row: ChangeRow, actor: { id: string; role: string }) {
  return actor.role === 'admin' || row.created_by === actor.id || row.owner_id === actor.id;
}

function canExecute(row: ChangeRow, actor: { id: string; role: string }) {
  return actor.role === 'admin' || row.owner_id === actor.id;
}

function availableActions(row: ChangeRow, actor: { id: string; role: string }) {
  const actions: string[] = [];
  if (canManage(row, actor)) {
    if (row.state === 'draft') actions.push('submit');
    if (['draft', 'review', 'approved', 'rejected', 'scheduled'].includes(row.state)) {
      actions.push('edit', 'cancel');
    }
    if (row.state === 'approved') actions.push('schedule');
  }
  if (canExecute(row, actor)) {
    if (row.state === 'scheduled') actions.push('start');
    if (row.state === 'in_progress') actions.push('result');
    if (['completed', 'failed'].includes(row.state)) actions.push('backout');
  }
  if (row.state === 'review' && row.approver_id === actor.id
    && (actor.role === 'agent' || actor.role === 'admin')
    && row.created_by !== actor.id && row.owner_id !== actor.id) {
    actions.push('decision');
  }
  if (['completed', 'failed', 'rolled_back'].includes(row.state)
    && row.reviewer_id === actor.id && (actor.role === 'agent' || actor.role === 'admin')) {
    actions.push('review');
  }
  return actions;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

async function digestJson(value: unknown) {
  const bytes = new TextEncoder().encode(canonical(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function timeValue(value: unknown, label: string) {
  const text = field(value, label, 40);
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return invalid(`${label}に有効な日時を入力してください。`);
  return new Date(parsed).toISOString();
}

function uuidValue(value: unknown, label: string) {
  const text = field(value, label, 36);
  if (!uuid.test(text)) return invalid(`${label}を確認してください。`);
  return text;
}

function uuidList(value: unknown, label: string, max = 10) {
  if (!Array.isArray(value) || value.length < 1 || value.length > max) {
    return invalid(`${label}は1〜${max}件指定してください。`);
  }
  const ids = value.map((entry) => uuidValue(entry, label));
  if (new Set(ids).size !== ids.length) return invalid(`${label}に同じIDを複数指定できません。`);
  return ids;
}

function conflictIdList(value: unknown) {
  if (value === undefined) return [] as string[];
  if (!Array.isArray(value) || value.length > 100) return invalid('競合IDを確認してください。');
  const ids = value.map((entry) => uuidValue(entry, '競合ID'));
  if (new Set(ids).size !== ids.length) return invalid('競合IDを確認してください。');
  return ids.sort();
}

function planFields(body: Record<string, unknown>, includeDefaults = true): PlanFields {
  const plannedStart = timeValue(body.plannedStart, '実施予定の開始');
  const plannedEnd = timeValue(body.plannedEnd, '実施予定の終了');
  if (plannedStart >= plannedEnd) return invalid('実施予定の終了は開始より後にしてください。');
  return {
    title: field(body.title, '計画名', 160),
    purpose: field(body.purpose, '目的', 4000),
    impact: field(body.impact, '影響', 4000),
    risk: body.risk === undefined && includeDefaults ? 'low' : choice(body.risk, changeRisks),
    implementationPlan: field(body.implementationPlan, '実施計画', 8000),
    testPlan: field(body.testPlan, 'テスト計画', 8000),
    backoutPlan: field(body.backoutPlan, '切戻し計画', 8000),
    plannedStart,
    plannedEnd,
    ticketId: uuidValue(body.ticketId, '起点チケット'),
    assetIds: uuidList(body.assetIds, '対象資産'),
    ownerId: field(body.ownerId, '実施担当者', 80),
    approverId: field(body.approverId, '承認者', 80),
    reviewerId: field(body.reviewerId, '事後レビュー担当者', 80),
  };
}

function planFingerprint(fields: PlanFields) {
  return [
    fields.title, fields.purpose, fields.impact, fields.risk, fields.implementationPlan,
    fields.testPlan, fields.backoutPlan, fields.plannedStart, fields.plannedEnd,
    fields.ticketId, fields.assetIds, fields.ownerId, fields.approverId, fields.reviewerId,
  ];
}

function patchFields(body: Record<string, unknown>) {
  const patch: Partial<PlanFields> = {};
  if (body.title !== undefined) patch.title = field(body.title, '計画名', 160);
  if (body.purpose !== undefined) patch.purpose = field(body.purpose, '目的', 4000);
  if (body.impact !== undefined) patch.impact = field(body.impact, '影響', 4000);
  if (body.risk !== undefined) patch.risk = choice(body.risk, changeRisks);
  if (body.implementationPlan !== undefined) {
    patch.implementationPlan = field(body.implementationPlan, '実施計画', 8000);
  }
  if (body.testPlan !== undefined) patch.testPlan = field(body.testPlan, 'テスト計画', 8000);
  if (body.backoutPlan !== undefined) patch.backoutPlan = field(body.backoutPlan, '切戻し計画', 8000);
  if (body.plannedStart !== undefined) patch.plannedStart = timeValue(body.plannedStart, '実施予定の開始');
  if (body.plannedEnd !== undefined) patch.plannedEnd = timeValue(body.plannedEnd, '実施予定の終了');
  if (body.ticketId !== undefined) patch.ticketId = uuidValue(body.ticketId, '起点チケット');
  if (body.assetIds !== undefined) patch.assetIds = uuidList(body.assetIds, '対象資産');
  if (body.ownerId !== undefined) patch.ownerId = field(body.ownerId, '実施担当者', 80);
  if (body.approverId !== undefined) patch.approverId = field(body.approverId, '承認者', 80);
  if (body.reviewerId !== undefined) patch.reviewerId = field(body.reviewerId, '事後レビュー担当者', 80);
  return patch;
}

async function activeStaff(ctx: Context, id: string, label: string) {
  const member = await statement(ctx, `SELECT id,name,role FROM users
    WHERE id = ? AND active = 1 AND role IN ('agent','admin')`, id)
    .first<{ id: string; name: string; role: string }>();
  if (!member) return invalid(`${label}には有効な担当者または管理者を選択してください。`);
  return member;
}

function assertIndependent(ownerId: string, approverId: string, reviewerId: string, creatorId: string) {
  if (ownerId === approverId) return invalid('実施担当者と承認者は別の人物にしてください。');
  if (creatorId === approverId) return invalid('計画の作成者と承認者は別の人物にしてください。');
  if (ownerId === reviewerId) return invalid('実施担当者と事後レビュー担当者は別の人物にしてください。');
}

async function loadTicket(ctx: Context, id: string) {
  const ticket = await statement(ctx, `SELECT t.id,t.number,t.title,t.version,t.requester_id
    FROM tickets t JOIN users u ON ${activeActor}
    WHERE t.id = ? AND ${visibleTicket}`, ctx.actor.id, id)
    .first<{ id: string; number: number; title: string; version: number; requester_id: string }>();
  if (!ticket) return missing();
  return ticket;
}

async function loadAssets(ctx: Context, ids: string[], requireManage: boolean) {
  const placeholders = ids.map(() => '?').join(',');
  const result = await rows<SnapshotAsset & { can_manage: number }>(statement(ctx, `SELECT
    a.id,a.asset_tag AS assetTag,a.name,a.status,a.version,a.group_id AS groupId,
    g.name AS groupName,${manageAsset} AS can_manage
    FROM assets a JOIN support_groups g ON g.id = a.group_id
    JOIN users u ON ${activeActor}
    WHERE a.id IN (${placeholders}) AND ${visibleAsset}
    ORDER BY a.asset_tag,a.id`, ctx.actor.id, ...ids));
  if (result.length !== ids.length) return missing();
  if (result.some((asset) => asset.status === 'retired')) {
    return invalid('廃止した資産は変更の対象にできません。');
  }
  if (requireManage && result.some((asset) => !asset.can_manage)) {
    return forbidden();
  }
  return result;
}

async function manageableTargets(ctx: Context, ids: string[]) {
  if (ids.length === 0 || ctx.actor.role === 'admin') return true;
  const result = await rows<{ id: string }>(statement(ctx, `SELECT a.id
    FROM assets a JOIN users u ON ${activeActor}
    WHERE a.id IN (${ids.map(() => '?').join(',')}) AND ${manageAsset}`,
  ctx.actor.id, ...ids));
  return result.length === ids.length;
}

function sameIds(left: string[], right: string[]) {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.every((id, index) => id === sortedRight[index]);
}

async function buildSnapshot(ctx: Context, fields: PlanFields, creatorId = ctx.actor.id) {
  const [ticket, assets, owner, approver, reviewer] = await Promise.all([
    loadTicket(ctx, fields.ticketId),
    loadAssets(ctx, fields.assetIds, true),
    activeStaff(ctx, fields.ownerId, '実施担当者'),
    activeStaff(ctx, fields.approverId, '承認者'),
    activeStaff(ctx, fields.reviewerId, '事後レビュー担当者'),
  ]);
  assertIndependent(fields.ownerId, fields.approverId, fields.reviewerId, creatorId);
  const snapshot: Snapshot = {
    type: 'normal',
    title: fields.title,
    purpose: fields.purpose,
    impact: fields.impact,
    risk: fields.risk,
    implementationPlan: fields.implementationPlan,
    testPlan: fields.testPlan,
    backoutPlan: fields.backoutPlan,
    plannedStart: fields.plannedStart,
    plannedEnd: fields.plannedEnd,
    ticket: { id: ticket.id, number: ticket.number, title: ticket.title },
    assets: assets.map((asset) => ({
      id: asset.id,
      assetTag: asset.assetTag,
      name: asset.name,
      status: asset.status,
      version: asset.version,
      groupId: asset.groupId,
      groupName: asset.groupName,
    })),
    owner: { id: owner.id, name: owner.name },
    approver: { id: approver.id, name: approver.name },
    reviewer: { id: reviewer.id, name: reviewer.name },
  };
  return { snapshot, hash: await digestJson(snapshot), ticket, assets, owner, approver, reviewer };
}

function targetGate(snapshot: Snapshot) {
  const fingerprint = JSON.stringify(snapshot.assets.map((asset) => ({
    id: asset.id, version: asset.version,
  })));
  return {
    sql: `AND (SELECT count(*) FROM json_each(?) entry
        JOIN assets a ON a.id = json_extract(entry.value,'$.id')
        WHERE a.version = json_extract(entry.value,'$.version') AND a.status != 'retired') = ?
      AND EXISTS (SELECT 1 FROM tickets WHERE id = ? AND title = ?)`,
    args: [fingerprint, snapshot.assets.length, snapshot.ticket.id, snapshot.ticket.title] as Value[],
  };
}

function peopleGate(fields: PlanFields, creatorId: string) {
  return {
    sql: `AND EXISTS (SELECT 1 FROM users owner WHERE owner.id = ? AND owner.active = 1
        AND owner.role IN ('agent','admin'))
      AND EXISTS (SELECT 1 FROM users approver WHERE approver.id = ? AND approver.active = 1
        AND approver.role IN ('agent','admin'))
      AND EXISTS (SELECT 1 FROM users reviewer WHERE reviewer.id = ? AND reviewer.active = 1
        AND reviewer.role IN ('agent','admin'))
      AND ? <> ? AND ? <> ? AND ? <> ?`,
    args: [
      fields.ownerId, fields.approverId, fields.reviewerId,
      fields.approverId, fields.ownerId,
      creatorId, fields.approverId,
      fields.reviewerId, fields.ownerId,
    ] as Value[],
  };
}

function assetManageGate(assetIds: string[]) {
  const fingerprint = JSON.stringify(assetIds.map((id) => ({ id })));
  return {
    sql: `AND (u.role = 'admin' OR (SELECT count(*) FROM json_each(?) entry
      JOIN assets a ON a.id = json_extract(entry.value,'$.id')
      JOIN memberships m ON m.group_id = a.group_id AND m.user_id = u.id) = ?)`,
    args: [fingerprint, assetIds.length] as Value[],
  };
}

async function findChange(ctx: Context, id: string) {
  return statement(ctx, `SELECT ${summaryColumns} ${summaryJoins}
    WHERE c.id = ? AND ${visibleChange}`, ctx.actor.id, id).first<ChangeRow>();
}

async function findChangeWithRevision(ctx: Context, id: string) {
  return statement(ctx, `SELECT ${summaryColumns},revision.snapshot ${summaryJoins}
    JOIN change_revisions revision ON revision.change_id = c.id AND revision.revision = c.revision
    WHERE c.id = ? AND ${visibleChange}`, ctx.actor.id, id).first<ChangeRow>();
}

async function latestRevision(ctx: Context, changeId: string) {
  return statement(ctx, `SELECT change_id,revision,snapshot,snapshot_hash,reason,actor_id,
    event_id,created_at FROM change_revisions WHERE change_id = ?
    ORDER BY revision DESC LIMIT 1`, changeId).first<RevisionRow>();
}

async function currentApproval(ctx: Context, row: ChangeRow) {
  if (!row.current_approval_id) return null;
  return statement(ctx, `SELECT ap.id,ap.change_id,ap.revision,ap.snapshot_hash,ap.approver_id,
    approver.name AS approver_name,ap.requested_by,ap.expires_at,ap.created_at,
    d.id AS decision_id,d.decision,d.reason,d.actor_id,d.decided_at,
    d.event_id AS decision_event_id
    FROM change_approvals ap JOIN users approver ON approver.id = ap.approver_id
    LEFT JOIN change_decisions d ON d.approval_id = ap.id
    WHERE ap.id = ?`, row.current_approval_id).first<ApprovalRow>();
}

async function conflictsFor(ctx: Context, snapshot: Snapshot, excludeId: string) {
  if (!snapshot.assets.length) return [];
  const placeholders = snapshot.assets.map(() => '?').join(',');
  return rows<ConflictRow>(statement(ctx, `SELECT DISTINCT c.id,c.number,c.title,c.state,c.planned_start,
    c.planned_end,owner.name AS owner_name
    FROM change_assets ca JOIN changes c ON c.id = ca.change_id
    JOIN users owner ON owner.id = c.owner_id
    WHERE ca.asset_id IN (${placeholders}) AND c.id != ?
    AND c.state IN ('scheduled','in_progress')
    AND c.planned_start < ? AND c.planned_end > ?
    ORDER BY c.planned_start,c.number`,
  ...snapshot.assets.map((asset) => asset.id), excludeId, snapshot.plannedEnd, snapshot.plannedStart));
}

interface ReadinessIssue { code: string; message: string }

async function readiness(ctx: Context, row: ChangeRow, snapshot: Snapshot, approval: ApprovalRow | null) {
  const issues: ReadinessIssue[] = [];
  const now = new Date();
  const nowIso = now.toISOString();
  // Target versions gate the next approval/start. Once implementation is in
  // progress the result records what actually happened, including an asset that
  // changed during the work, so later states do not rewrite that evidence.
  if (['draft', 'review', 'approved', 'scheduled'].includes(row.state)) {
    const own = snapshot.assets.map((asset) => asset.id);
    const currentAssets = own.length ? await rows<{ id: string; version: number; status: string }>(
      statement(ctx, `SELECT id,version,status FROM assets WHERE id IN (${own.map(() => '?').join(',')})`,
        ...own)) : [];
    if (currentAssets.length !== snapshot.assets.length) {
      issues.push({ code: 'TARGET_CHANGED', message: '対象資産が見つかりません。計画を編集して再承認してください。' });
    } else {
      for (const asset of snapshot.assets) {
        const current = currentAssets.find((entry) => entry.id === asset.id);
        if (!current || current.version !== asset.version || current.status === 'retired') {
          issues.push({
            code: 'TARGET_CHANGED',
            message: '対象資産が計画作成後に変更されました。計画を編集して再承認してください。',
          });
          break;
        }
      }
    }
    const ticket = await statement(ctx, 'SELECT id,title FROM tickets WHERE id = ?', snapshot.ticket.id)
      .first<{ id: string; title: string }>();
    if (!ticket || ticket.title !== snapshot.ticket.title) {
      issues.push({ code: 'TARGET_CHANGED', message: '起点チケットが計画作成後に変更されました。計画を編集して再承認してください。' });
    }
    const people = await rows<{ id: string; role: string; active: number }>(statement(ctx,
      'SELECT id,role,active FROM users WHERE id IN (?,?,?)',
      snapshot.owner.id, snapshot.approver.id, snapshot.reviewer.id));
    const staff = (id: string) => {
      const person = people.find((entry) => entry.id === id);
      return person && Number(person.active) === 1 && ['agent', 'admin'].includes(person.role);
    };
    if (!staff(snapshot.owner.id)) {
      issues.push({ code: 'OWNER_INACTIVE', message: '実施担当者が現在有効ではありません。計画を編集してください。' });
    }
    if (!staff(snapshot.approver.id)) {
      issues.push({ code: 'APPROVER_INACTIVE', message: '承認者が現在有効ではありません。計画を編集してください。' });
    }
    if (!staff(snapshot.reviewer.id)) {
      issues.push({ code: 'REVIEWER_INACTIVE', message: '事後レビュー担当者が現在有効ではありません。計画を編集してください。' });
    }
    if (snapshot.approver.id === row.created_by || snapshot.approver.id === snapshot.owner.id) {
      issues.push({ code: 'APPROVER_NOT_INDEPENDENT', message: '作成者・実施担当者とは別の承認者が必要です。' });
    }
    if (snapshot.reviewer.id === snapshot.owner.id) {
      issues.push({ code: 'REVIEWER_NOT_INDEPENDENT', message: '実施担当者とは別の事後レビュー担当者が必要です。' });
    }
  }
  if (['review', 'approved', 'scheduled', 'in_progress', 'completed', 'failed', 'rolled_back'].includes(row.state)) {
    if (!approval || approval.change_id !== row.id || approval.revision !== row.revision
      || approval.snapshot_hash !== row.snapshot_hash) {
      issues.push({ code: 'APPROVAL_MISMATCH', message: '現在の計画と承認内容が一致しません。再承認してください。' });
    } else {
      if (row.state === 'review' && approval.decision) {
        issues.push({ code: 'ALREADY_DECIDED', message: 'この承認依頼は判断済みです。' });
      }
      if (row.state !== 'review' && approval.decision !== 'approve') {
        issues.push({ code: 'NOT_APPROVED', message: '有効な承認がありません。再承認してください。' });
      }
      if (['review', 'approved', 'scheduled'].includes(row.state) && approval.expires_at <= nowIso) {
        issues.push({ code: 'APPROVAL_EXPIRED', message: '承認の有効期限を過ぎています。計画を編集して再承認してください。' });
      }
    }
  }
  const conflicts = snapshot.assets.length ? await conflictsFor(ctx, snapshot, row.id) : [];
  return {
    issues,
    now: nowIso,
    withinWindow: snapshot.plannedStart <= nowIso && nowIso < snapshot.plannedEnd,
    conflicts: conflicts.map((conflict) => ({
      id: String(conflict.id),
      number: changeNumber(Number(conflict.number)),
      title: String(conflict.title),
      state: String(conflict.state),
      plannedStart: String(conflict.planned_start),
      plannedEnd: String(conflict.planned_end),
      owner: String(conflict.owner_name),
    })),
  };
}

async function operationRecord(ctx: Context) {
  const key = ctx.request.headers.get('idempotency-key');
  if (!key || !uuid.test(key)) return null;
  return statement(ctx, `SELECT event_id,detail FROM operations
    WHERE actor_id = ? AND operation_id = ?`, ctx.actor.id, key)
    .first<{ event_id: string; detail: string }>();
}

async function receiptResponse(
  ctx: Context, receipt: { operationId: string; targetId: string; replay: boolean },
  extra: Record<string, unknown> = {}, status = 200,
) {
  const row = await findChange(ctx, receipt.targetId);
  const operation = await operationRecord(ctx);
  const detail = parseJson(operation?.detail, {}) as Record<string, unknown>;
  const evidence: Record<string, unknown> = {};
  for (const key of ['approvalId', 'decisionId', 'resultId', 'reviewId', 'backoutId',
    'conflictIds', 'startedAt', 'outcome', 'decision']) {
    if (detail[key] !== undefined) evidence[key] = detail[key];
  }
  if (detail.status !== undefined) evidence.backoutStatus = detail.status;
  if (detail.expiresAt !== undefined) evidence.expiresAt = detail.expiresAt;
  return json({
    ...receipt,
    eventId: operation?.event_id ?? null,
    number: row ? changeNumber(row.number) : null,
    state: row?.state ?? null,
    version: row?.version ?? null,
    revision: row?.revision ?? null,
    ...evidence,
    ...extra,
  }, status);
}

async function changeDetailData(ctx: Context, row: ChangeRow) {
  const snapshot = parseJson(row.snapshot, null) as Snapshot | null;
  const approval = await currentApproval(ctx, row);
  const [approvals, revisions, results, backouts, reviews, audit, cancelled] = await Promise.all([
    rows<ApprovalRow>(statement(ctx, `SELECT ap.id,ap.change_id,ap.revision,ap.snapshot_hash,
      ap.approver_id,approver.name AS approver_name,ap.requested_by,ap.expires_at,ap.created_at,
      d.id AS decision_id,d.decision,d.reason,d.actor_id,d.decided_at,
      d.event_id AS decision_event_id
      FROM change_approvals ap JOIN users approver ON approver.id = ap.approver_id
      LEFT JOIN change_decisions d ON d.approval_id = ap.id
      WHERE ap.change_id = ? ORDER BY ap.revision DESC,ap.created_at DESC LIMIT 50`, row.id)),
    rows<RevisionRow>(statement(ctx, `SELECT revision.change_id,revision.revision,revision.snapshot,
      revision.snapshot_hash,revision.reason,revision.actor_id,actor.name AS actor_name,
      revision.event_id,revision.created_at
      FROM change_revisions revision JOIN users actor ON actor.id = revision.actor_id
      WHERE revision.change_id = ? ORDER BY revision.revision DESC LIMIT 50`, row.id)),
    statement(ctx, `SELECT result.id,result.change_id,result.revision,result.approval_id,
      result.snapshot_hash,result.outcome,result.summary,result.test_results,
      result.backout_performed,result.backout_summary,result.external_changes,
      result.started_at,result.finished_at,result.actor_id,actor.name AS actor_name,result.event_id
      FROM change_results result JOIN users actor ON actor.id = result.actor_id
      WHERE result.change_id = ?`, row.id).first<ResultRow>(),
    rows<BackoutRow>(statement(ctx, `SELECT backout.id,backout.change_id,backout.result_id,
      backout.status,backout.summary,backout.actor_id,actor.name AS actor_name,
      backout.event_id,backout.occurred_at
      FROM change_backouts backout JOIN users actor ON actor.id = backout.actor_id
      WHERE backout.change_id = ? ORDER BY backout.occurred_at DESC,backout.id DESC`, row.id)),
    statement(ctx, `SELECT review.id,review.change_id,review.result_id,review.decision,
      review.root_cause,review.lessons,review.prevention,review.reviewer_id,
      reviewer.name AS reviewer_name,review.event_id,review.reviewed_at
      FROM change_reviews review JOIN users reviewer ON reviewer.id = review.reviewer_id
      WHERE review.change_id = ?`, row.id).first<ReviewRow>(),
    rows<{ event_id: string; occurred_at: string; action: string; actor: string; detail: string }>(
      statement(ctx, `SELECT o.event_id,o.occurred_at,o.action,actor.name AS actor,o.detail
        FROM operations o JOIN users actor ON actor.id = o.actor_id
        WHERE o.target_id = ? AND o.action LIKE 'change.%'
        ORDER BY o.occurred_at DESC,o.event_id DESC LIMIT 200`, row.id)),
    statement(ctx, `SELECT ${noteReadSql('o', 'n', 'reason')} AS reason
      FROM operations o LEFT JOIN operation_notes n ON n.event_id = o.event_id
      WHERE o.target_id = ? AND o.action = 'change.cancel'
      ORDER BY o.occurred_at DESC,o.event_id DESC LIMIT 1`, row.id)
      .first<{ reason: string | null }>(),
  ]);
  // Parse every revision exactly once and reuse it for redaction and audit
  // counts. The revision query is bounded to the latest 50 plans.
  const parsedRevisions = revisions.map((entry) => ({
    ...entry,
    parsed: parseJson(entry.snapshot, null) as Snapshot | null,
  }));
  const ready = snapshot
    ? await readiness(ctx, row, snapshot, approval)
    : { issues: [{ code: 'SNAPSHOT_MISSING', message: '計画の版を確認できません。' }],
        now: new Date().toISOString(), withinWindow: false, conflicts: [] };
  const actions = availableActions(row, ctx.actor);
  if (results && results.actor_id === ctx.actor.id) {
    const at = actions.indexOf('review');
    if (at >= 0) actions.splice(at, 1);
  }
  const ticketCanOpen = Boolean(await statement(ctx, `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
    WHERE t.id = ? AND ${visibleTicket}`, ctx.actor.id, row.ticket_id).first());
  const readableAssets = parseAssets(row);
  const visibleSnapshotAssets = await readableSnapshotAssets(ctx, [
    snapshot,
    ...parsedRevisions.map((entry) => entry.parsed),
  ]);
  // assets_json is already filtered by the same rule, so these current rows are
  // readable and can share the historical visibility set without another query.
  for (const asset of readableAssets) visibleSnapshotAssets.add(asset.id);
  const safeSnapshot = redactSnapshot(snapshot, visibleSnapshotAssets);
  const revisionSnapshots = new Map(parsedRevisions.map((entry) => [entry.revision, entry.parsed]));
  const scopedAudit = ctx.actor.role !== 'admin';
  return {
    change: {
      ...summary(row, ctx.actor),
      cancelReason: row.state === 'cancelled' ? cancelled?.reason ?? null : null,
      snapshot: safeSnapshot,
      availableActions: actions,
      canReview: row.reviewer_id === ctx.actor.id && (ctx.actor.role === 'agent'
        || ctx.actor.role === 'admin') && (!results || results.actor_id !== ctx.actor.id),
      ticket: {
        id: row.ticket_id,
        number: row.ticket_number,
        title: row.ticket_title,
        status: row.ticket_status,
        kind: row.ticket_kind,
        canOpen: ticketCanOpen,
      },
      assets: readableAssets.map((asset) => ({ ...asset, canOpen: visibleSnapshotAssets.has(asset.id) })),
    },
    readiness: ready,
    approvals: approvals.map((entry) => ({
      ...entry,
      decision: entry.decision
        ? {
            id: entry.decision_id,
            decision: entry.decision,
            reason: entry.reason ?? '',
            actorId: entry.actor_id,
            decidedAt: entry.decided_at,
            eventId: entry.decision_event_id,
          }
        : null,
      isCurrent: entry.id === row.current_approval_id,
      canDecide: entry.id === row.current_approval_id && row.state === 'review'
        && entry.approver_id === ctx.actor.id
        && (ctx.actor.role === 'agent' || ctx.actor.role === 'admin')
        && row.created_by !== ctx.actor.id && row.owner_id !== ctx.actor.id,
    })),
    revisions: parsedRevisions.map(({ parsed, ...entry }) => ({
      ...entry,
      snapshot: redactSnapshot(parsed, visibleSnapshotAssets),
    })),
    result: results ? {
      ...results,
      backoutPerformed: Number(results.backout_performed) === 1,
    } : null,
    backouts,
    review: reviews,
    audit: audit.map((entry) => {
      const detail = redactAudit(entry.action, entry.detail);
      if (scopedAudit && detail.assetCount !== undefined) {
        const revision = revisionSnapshots.get(Number(detail.revision));
        if (revision) {
          detail.assetCount = snapshotAssetIds(revision)
            .filter((id) => visibleSnapshotAssets.has(id)).length;
        } else {
          // The event's revision is outside the bounded history window, so do
          // not expose the raw target count.
          delete detail.assetCount;
        }
      }
      return { ...entry, detail };
    }),
  };
}

export async function changeList(ctx: Context, url: URL) {
  if (ctx.actor.role === 'requester') return forbidden();
  const term = field(url.searchParams.get('q') ?? '', '検索語', 80, 0);
  const stateValue = url.searchParams.get('state');
  const state = stateValue === null || stateValue === '' ? null : choice(stateValue, changeStates);
  const ownerId = field(url.searchParams.get('ownerId') ?? '', '実施担当者', 80, 0);
  const approverId = field(url.searchParams.get('approverId') ?? '', '承認者', 80, 0);
  const reviewerId = field(url.searchParams.get('reviewerId') ?? '', '事後レビュー担当者', 80, 0);
  const assetValue = url.searchParams.get('assetId') ?? '';
  const ticketValue = url.searchParams.get('ticketId') ?? '';
  const assetId = assetValue === '' ? null : uuidValue(assetValue, '対象資産');
  const ticketId = ticketValue === '' ? null : uuidValue(ticketValue, '起点チケット');
  const fromValue = url.searchParams.get('from') ?? '';
  const toValue = url.searchParams.get('to') ?? '';
  const from = fromValue === '' ? null : timeValue(fromValue, '予定の開始');
  const to = toValue === '' ? null : timeValue(toValue, '予定の終了');
  const needsReview = url.searchParams.get('needsReview') === '1';
  const where = [visibleChange];
  const args: Value[] = [ctx.actor.id];
  if (state) { where.push('c.state = ?'); args.push(state); }
  if (ownerId) { where.push('c.owner_id = ?'); args.push(ownerId); }
  if (approverId) { where.push('c.approver_id = ?'); args.push(approverId); }
  if (reviewerId) { where.push('c.reviewer_id = ?'); args.push(reviewerId); }
  if (assetId) {
    where.push(`EXISTS (SELECT 1 FROM change_assets ca JOIN assets a ON a.id = ca.asset_id
      WHERE ca.change_id = c.id AND ca.asset_id = ? AND ${visibleAsset})`);
    args.push(assetId);
  }
  if (ticketId) { where.push('c.ticket_id = ?'); args.push(ticketId); }
  if (from) { where.push('c.planned_end >= ?'); args.push(from); }
  if (to) { where.push('c.planned_start <= ?'); args.push(to); }
  if (needsReview) {
    where.push(`c.state IN ('completed','failed','rolled_back')
      AND NOT EXISTS (SELECT 1 FROM change_reviews r WHERE r.change_id = c.id)`);
  }
  if (term !== '') {
    where.push(`(instr(lower(c.title),lower(?)) > 0 OR instr(lower(c.purpose),lower(?)) > 0
      OR CAST(c.number AS TEXT) = ? OR printf('CHG-%06d',c.number) = upper(?)
      OR CAST(t.number AS TEXT) = ?)`);
    args.push(term, term, term, term, term);
  }
  const [result, total] = await Promise.all([
    rows<ChangeRow>(statement(ctx, `SELECT ${summaryColumns} ${summaryJoins}
      WHERE ${where.join(' AND ')} ORDER BY c.updated_at DESC,c.number DESC LIMIT 101`, ...args)),
    statement(ctx, `SELECT count(*) AS n ${summaryJoins}
      WHERE ${where.join(' AND ')}`, ...args).first<{ n: number }>(),
  ]);
  return json({
    changes: result.slice(0, 100).map((row) => summary(row, ctx.actor)),
    total: Number(total?.n ?? 0),
    truncated: result.length > 100,
    canCreate: true,
  });
}

export async function changeOptions(ctx: Context, url: URL) {
  if (ctx.actor.role === 'requester') return forbidden();
  const term = field(url.searchParams.get('q') ?? '', '検索語', 80, 0);
  const [users, assets, tickets] = await Promise.all([
    rows(statement(ctx, `SELECT id,name,department,role FROM users
      WHERE active = 1 AND role IN ('agent','admin') ORDER BY name,id`)),
    rows<SnapshotAsset & { can_manage: number }>(statement(ctx, `SELECT
      a.id,a.asset_tag AS assetTag,a.name,a.status,a.version,a.group_id AS groupId,
      g.name AS groupName,${manageAsset} AS can_manage
      FROM assets a JOIN support_groups g ON g.id = a.group_id JOIN users u ON ${activeActor}
      WHERE a.status != 'retired' AND ${visibleAsset} AND ${manageAsset}
      AND (? = '' OR instr(lower(a.name),lower(?)) > 0 OR instr(lower(a.asset_tag),lower(?)) > 0)
      ORDER BY a.updated_at DESC,a.asset_tag LIMIT 101`, ctx.actor.id, term, term, term)),
    rows(statement(ctx, `SELECT t.id,t.number,t.title,t.status,t.kind,requester.name AS requester
      FROM tickets t JOIN users u ON ${activeActor} JOIN users requester ON requester.id = t.requester_id
      WHERE ${visibleTicket} AND (? = '' OR instr(lower(t.title),lower(?)) > 0 OR CAST(t.number AS TEXT) = ?)
      ORDER BY t.updated_at DESC,t.number DESC LIMIT 51`, ctx.actor.id, term, term, term)),
  ]);
  return json({
    owners: users,
    approvers: users,
    reviewers: users,
    assets: assets.slice(0, 100),
    tickets: tickets.slice(0, 50),
    states: changeStates,
    risks: changeRisks,
  });
}

export async function changeInbox(ctx: Context, url: URL) {
  if (ctx.actor.role === 'requester') return forbidden();
  const assigneeValue = field(url.searchParams.get('assignee') ?? '', '担当者', 80, 0);
  const assigneeId = assigneeValue || ctx.actor.id;
  if (assigneeId !== ctx.actor.id && ctx.actor.role !== 'admin') return forbidden();
  const assignee = await statement(ctx, `SELECT id,name,role FROM users WHERE id = ? AND active = 1`, assigneeId)
    .first<{ id: string; name: string; role: string }>();
  if (!assignee) return invalid('有効な担当者を指定してください。');
  const fromValue = url.searchParams.get('from') ?? '';
  const toValue = url.searchParams.get('to') ?? '';
  const from = fromValue === '' ? null : timeValue(fromValue, '予定の開始');
  const to = toValue === '' ? null : timeValue(toValue, '予定の終了');
  const where = [`(c.owner_id = ? OR c.approver_id = ? OR c.reviewer_id = ? OR c.created_by = ?)`, visibleChange];
  const args: Value[] = [assigneeId, assigneeId, assigneeId, assigneeId, ctx.actor.id];
  if (from) { where.push('c.planned_end >= ?'); args.push(from); }
  if (to) { where.push('c.planned_start <= ?'); args.push(to); }
  const result = await rows<ChangeRow>(statement(ctx, `SELECT ${summaryColumns} ${summaryJoins}
    WHERE ${where.join(' AND ')} ORDER BY c.planned_start,c.updated_at DESC LIMIT 201`, ...args));
  const assigneeActor = { id: assignee.id, role: assignee.role };
  const items = result.map((row) => ({ ...summary(row, assigneeActor), assignment: {
    owner: row.owner_id === assigneeId,
    approver: row.approver_id === assigneeId,
    reviewer: row.reviewer_id === assigneeId,
    creator: row.created_by === assigneeId,
  } }));
  const pending = items.filter((item) => item.state === 'review'
    && item.approver.id === assigneeId);
  const pendingIds = new Set(pending.map((item) => item.id));
  const schedule = items.filter((item) => ['review', 'approved', 'scheduled', 'in_progress'].includes(item.state)
    && !pendingIds.has(item.id)
    && (item.owner.id === assigneeId || item.approver.id === assigneeId
      || item.reviewer.id === assigneeId))
    .sort((left, right) => left.plannedStart.localeCompare(right.plannedStart));
  const reviewCandidates = items.filter((item) => ['completed', 'failed', 'rolled_back'].includes(item.state)
    && item.reviewer.id === assigneeId);
  const reviewerResults = reviewCandidates.length
    ? await rows<{ change_id: string; actor_id: string }>(statement(ctx, `SELECT change_id,actor_id
        FROM change_results WHERE change_id IN (${reviewCandidates.map(() => '?').join(',')})`,
        ...reviewCandidates.map((item) => item.id)))
    : [];
  const reviewQueue = reviewCandidates.filter((item) => {
    const recorded = reviewerResults.find((entry) => entry.change_id === item.id);
    return recorded !== undefined && recorded.actor_id !== assigneeId;
  });
  const drafts = items.filter((item) => ['draft', 'rejected'].includes(item.state)
    && (item.owner.id === assigneeId || item.createdBy.id === assigneeId));
  return json({
    assignee,
    asOf: new Date().toISOString(),
    counts: {
      pending: pending.length,
      schedule: schedule.length,
      review: reviewQueue.length,
      drafts: drafts.length,
    },
    pending,
    schedule,
    reviewQueue,
    drafts,
  });
}

export async function changeConflicts(ctx: Context, url: URL) {
  if (ctx.actor.role === 'requester') return forbidden();
  const from = timeValue(url.searchParams.get('from'), '予定の開始');
  const to = timeValue(url.searchParams.get('to'), '予定の終了');
  if (from >= to) return invalid('実施予定の終了は開始より後にしてください。');
  const assetIds = field(url.searchParams.get('assetIds') ?? '', '対象資産', 500, 0)
    .split(',').map((value) => value.trim()).filter(Boolean);
  if (!assetIds.length || assetIds.length > 10) return invalid('対象資産を1〜10件指定してください。');
  const uniqueAssets = [...new Set(assetIds)];
  if (uniqueAssets.length !== assetIds.length) return invalid('対象資産を確認してください。');
  await loadAssets(ctx, assetIds, false);
  const exclude = url.searchParams.get('excludeId') ?? '';
  const excludeId = exclude === '' ? null : uuidValue(exclude, '変更');
  const snap: Snapshot = {
    type: 'normal', title: '', purpose: '', impact: '', risk: 'low',
    implementationPlan: '', testPlan: '', backoutPlan: '',
    plannedStart: from, plannedEnd: to,
    ticket: { id: '', number: 0, title: '' },
    assets: assetIds.map((id) => ({
      id, assetTag: '', name: '', status: '', version: 0, groupId: '', groupName: '',
    })),
    owner: { id: '', name: '' }, approver: { id: '', name: '' }, reviewer: { id: '', name: '' },
  };
  const conflicts = await conflictsFor(ctx, snap, excludeId ?? '');
  return json({
    conflicts: conflicts.map((conflict) => ({
      id: conflict.id,
      number: changeNumber(Number(conflict.number)),
      title: conflict.title,
      state: conflict.state,
      plannedStart: conflict.planned_start,
      plannedEnd: conflict.planned_end,
      owner: conflict.owner_name,
    })),
  });
}

export async function changeCreate(ctx: Context) {
  if (ctx.actor.role === 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['title', 'purpose', 'impact', 'risk', 'implementationPlan',
    'testPlan', 'backoutPlan', 'plannedStart', 'plannedEnd', 'ticketId', 'assetIds',
    'ownerId', 'approverId', 'reviewerId', 'reason']);
  const fields = planFields(body);
  const reason = field(body.reason ?? '変更計画を作成', '理由', 500, 0) || '変更計画を作成';
  const input = [...planFingerprint(fields), reason];
  const replay = await replayed(ctx, 'change.create', input);
  if (replay) return receiptResponse(ctx, replay);
  const built = await buildSnapshot(ctx, fields);
  const id = crypto.randomUUID();
  const manage = assetManageGate(fields.assetIds);
  const target = targetGate(built.snapshot);
  const people = peopleGate(fields, ctx.actor.id);
  const gate = `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
    WHERE t.id = ? AND ${visibleTicket} AND u.role IN ('agent','admin')
    ${manage.sql} ${target.sql} ${people.sql}`;
  const result = await commit(ctx, {
    action: 'change.create',
    target: id,
    input,
    gate,
    gateArgs: [ctx.actor.id, fields.ticketId, ...manage.args, ...target.args, ...people.args],
    detail: `json_object('changeId',?,'state','draft','revision',1,'snapshotHash',?,
      'ticketId',?,'assetCount',?,'owner',?,'approver',?,'reviewer',?${reasonRecorded(reason)})`,
    detailArgs: [id, built.hash, fields.ticketId, fields.assetIds.length, fields.ownerId,
      fields.approverId, fields.reviewerId],
    write: (event, now) => [
      statement(ctx, `INSERT INTO changes
        (id,ticket_id,owner_id,approver_id,reviewer_id,created_by,created_event_id,state,
         version,revision,current_approval_id,title,purpose,impact,risk,implementation_plan,
         test_plan,backout_plan,planned_start,planned_end,snapshot_hash,created_at,updated_at)
        SELECT ?,?,?,?,?,?,?,'draft',1,1,NULL,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
      id, fields.ticketId, fields.ownerId, fields.approverId, fields.reviewerId, ctx.actor.id,
      event, fields.title, fields.purpose, fields.impact, fields.risk, fields.implementationPlan,
      fields.testPlan, fields.backoutPlan, fields.plannedStart, fields.plannedEnd, built.hash,
      now, now, event),
      ...built.snapshot.assets.map((asset) => statement(ctx, `INSERT INTO change_assets
        (change_id,asset_id,asset_version,linked_by,linked_at)
        SELECT ?,?,?,?,? WHERE ${committed}`,
      id, asset.id, asset.version, ctx.actor.id, now, event)),
      statement(ctx, `INSERT INTO change_revisions
        (change_id,revision,snapshot,snapshot_hash,reason,actor_id,event_id,created_at)
        SELECT ?,1,?,?,?,?,?,? WHERE ${committed}`,
      id, JSON.stringify(built.snapshot), built.hash, reason, ctx.actor.id, event, now, event),
    ],
  });
  return receiptResponse(ctx, result, { state: 'draft', revision: 1 }, result.replay ? 200 : 201);
}

export async function changeRead(ctx: Context, id: string) {
  const row = await findChangeWithRevision(ctx, id);
  if (!row) return missing();
  return json(await changeDetailData(ctx, row));
}

export async function changeAudit(ctx: Context, id: string) {
  const row = await findChangeWithRevision(ctx, id);
  if (!row) return missing();
  const detail = await changeDetailData(ctx, row);
  return json({
    change: detail.change,
    readiness: detail.readiness,
    approvals: detail.approvals,
    result: detail.result,
    backouts: detail.backouts,
    review: detail.review,
    audit: detail.audit,
  });
}

export async function changeEdit(ctx: Context, id: string) {
  if (ctx.actor.role === 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['version', 'title', 'purpose', 'impact', 'risk',
    'implementationPlan', 'testPlan', 'backoutPlan', 'plannedStart', 'plannedEnd', 'ticketId',
    'assetIds', 'ownerId', 'approverId', 'reviewerId', 'reason']);
  const version = integer(body.version, 1, 2_147_483_647);
  const patch = patchFields(body);
  const reason = field(body.reason ?? '計画を更新', '理由', 500, 0) || '計画を更新';
  const input = [id, version, patch, reason];
  const replay = await replayed(ctx, 'change.edit', input);
  if (replay) return receiptResponse(ctx, replay);
  const row = await findChangeWithRevision(ctx, id);
  if (!row) return missing();
  if (!canManage(row, ctx.actor)) return forbidden();
  if (!['draft', 'review', 'approved', 'rejected', 'scheduled'].includes(row.state)) return conflictState();
  if (row.version !== version) return conflictState();
  const old = parseJson(row.snapshot, null) as Snapshot | null;
  if (!old) throw new HttpError(409, 'SNAPSHOT_MISSING', '計画の版を確認できません。');
  const oldAssetIds = old.assets.map((asset) => asset.id);
  // A viewer may see the change but not every target. If an edit would replace
  // the target set while some existing targets are outside the caller's manage
  // scope, reject it generically. The existing hidden links stay untouched and
  // no hidden target metadata is echoed in the error.
  const changesTargets = patch.assetIds !== undefined
    && !sameIds(patch.assetIds, oldAssetIds);
  if (changesTargets && !await manageableTargets(ctx, oldAssetIds)) return forbidden();
  const fields: PlanFields = {
    title: patch.title ?? row.title,
    purpose: patch.purpose ?? row.purpose,
    impact: patch.impact ?? row.impact,
    risk: patch.risk ?? row.risk,
    implementationPlan: patch.implementationPlan ?? row.implementation_plan,
    testPlan: patch.testPlan ?? row.test_plan,
    backoutPlan: patch.backoutPlan ?? row.backout_plan,
    plannedStart: patch.plannedStart ?? row.planned_start,
    plannedEnd: patch.plannedEnd ?? row.planned_end,
    ticketId: patch.ticketId ?? row.ticket_id,
    assetIds: patch.assetIds ?? oldAssetIds,
    ownerId: patch.ownerId ?? row.owner_id,
    approverId: patch.approverId ?? row.approver_id,
    reviewerId: patch.reviewerId ?? row.reviewer_id,
  };
  if (fields.plannedStart >= fields.plannedEnd) return invalid('実施予定の終了は開始より後にしてください。');
  const built = await buildSnapshot(ctx, fields, row.created_by);
  if (built.hash === row.snapshot_hash) {
    return json({ targetId: id, changed: false, version: row.version, revision: row.revision, state: row.state });
  }
  const revision = row.revision + 1;
  const manage = assetManageGate(fields.assetIds);
  const oldManage = changesTargets ? assetManageGate(oldAssetIds) : null;
  const target = targetGate(built.snapshot);
  const people = peopleGate(fields, row.created_by);
  const gate = `SELECT 1 FROM changes c JOIN users u ON ${activeActor}
    WHERE c.id = ? AND c.version = ? AND c.state IN ('draft','review','approved','rejected','scheduled')
    AND ${manageChange} ${manage.sql}${oldManage ? ` ${oldManage.sql}` : ''}
    AND EXISTS (SELECT 1 FROM tickets t WHERE t.id = ? AND ${visibleTicket})
    ${target.sql} ${people.sql}`;
  const result = await commit(ctx, {
    action: 'change.edit',
    target: id,
    input,
    gate,
    gateArgs: [ctx.actor.id, id, version, ...manage.args, ...(oldManage?.args ?? []),
      fields.ticketId, ...target.args, ...people.args],
    detail: `json_object('changeId',?,'fromState',?,'state','draft','revision',?,
      'snapshotHash',?,'ticketId',?,'assetCount',?${reasonRecorded(reason)})`,
    detailArgs: [id, row.state, revision, built.hash, fields.ticketId, fields.assetIds.length],
    write: (event, now) => [
      statement(ctx, `UPDATE changes SET title = ?,purpose = ?,impact = ?,risk = ?,
        implementation_plan = ?,test_plan = ?,backout_plan = ?,planned_start = ?,planned_end = ?,
        ticket_id = ?,owner_id = ?,approver_id = ?,reviewer_id = ?,state = 'draft',
        revision = ?,current_approval_id = NULL,snapshot_hash = ?,updated_at = ?,version = version + 1
        WHERE id = ? AND ${committed}`,
      fields.title, fields.purpose, fields.impact, fields.risk, fields.implementationPlan,
      fields.testPlan, fields.backoutPlan, fields.plannedStart, fields.plannedEnd, fields.ticketId,
      fields.ownerId, fields.approverId, fields.reviewerId, revision, built.hash, now, id, event),
      statement(ctx, `DELETE FROM change_assets WHERE change_id = ? AND ${committed}`, id, event),
      ...built.snapshot.assets.map((asset) => statement(ctx, `INSERT INTO change_assets
        (change_id,asset_id,asset_version,linked_by,linked_at)
        SELECT ?,?,?,?,? WHERE ${committed}`,
      id, asset.id, asset.version, ctx.actor.id, now, event)),
      statement(ctx, `INSERT INTO change_revisions
        (change_id,revision,snapshot,snapshot_hash,reason,actor_id,event_id,created_at)
        SELECT ?,?,?,?,?,?,?,? WHERE ${committed}`,
      id, revision, JSON.stringify(built.snapshot), built.hash, reason, ctx.actor.id, event, now, event),
    ],
  });
  return receiptResponse(ctx, result, {
    state: 'draft', revision, approvalCleared: true,
  });
}

function conflictState(message = '現在の状態では操作できません。最新の内容を確認してください。'): never {
  throw new HttpError(409, 'CONFLICT', message);
}

function notReady(issues: ReadinessIssue[]): never {
  const code = issues.some((issue) => issue.code === 'TARGET_CHANGED')
    ? 'REAPPROVAL_REQUIRED' : 'PLAN_NOT_READY';
  throw new HttpError(409, code, issues.map((issue) => issue.message).join(' / '));
}

export async function changeSubmit(ctx: Context, id: string) {
  if (ctx.actor.role === 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['version']);
  const version = integer(body.version, 1, 2_147_483_647);
  const input = [id, version];
  const replay = await replayed(ctx, 'change.submit', input);
  if (replay) return receiptResponse(ctx, replay);
  const row = await findChangeWithRevision(ctx, id);
  if (!row) return missing();
  if (!canManage(row, ctx.actor)) return forbidden();
  if (row.state !== 'draft') return conflictState();
  if (row.version !== version) return conflictState();
  const snapshot = parseJson(row.snapshot, null) as Snapshot | null;
  if (!snapshot) throw new HttpError(409, 'SNAPSHOT_MISSING', '計画の版を確認できません。');
  if (snapshot.plannedEnd <= new Date().toISOString()) {
    return invalid('実施予定の終了が過去になっています。予定を見直してください。');
  }
  const approval = await currentApproval(ctx, row);
  const ready = await readiness(ctx, row, snapshot, approval);
  if (ready.issues.length) notReady(ready.issues);
  const approvalId = crypto.randomUUID();
  const target = targetGate(snapshot);
  const people = peopleGate({
    title: row.title, purpose: row.purpose, impact: row.impact, risk: row.risk,
    implementationPlan: row.implementation_plan, testPlan: row.test_plan, backoutPlan: row.backout_plan,
    plannedStart: row.planned_start, plannedEnd: row.planned_end, ticketId: row.ticket_id,
    assetIds: snapshot.assets.map((asset) => asset.id), ownerId: row.owner_id,
    approverId: row.approver_id, reviewerId: row.reviewer_id,
  }, row.created_by);
  const gate = `SELECT 1 FROM changes c JOIN users u ON ${activeActor}
    JOIN change_revisions revision ON revision.change_id = c.id AND revision.revision = c.revision
    WHERE c.id = ? AND c.version = ? AND c.state = 'draft' AND ${manageChange}
    AND c.snapshot_hash = revision.snapshot_hash
    ${target.sql} ${people.sql}
    AND NOT EXISTS (SELECT 1 FROM change_approvals ap
      WHERE ap.change_id = c.id AND ap.revision = c.revision)`;
  const result = await commit(ctx, {
    action: 'change.submit',
    target: id,
    input,
    gate,
    gateArgs: [ctx.actor.id, id, version, ...target.args, ...people.args],
    detail: `json_object('changeId',?,'state','review','revision',?,'snapshotHash',?,
      'approvalId',?,'approver',?,'expiresAt',?)`,
    detailArgs: [id, row.revision, row.snapshot_hash, approvalId, row.approver_id, snapshot.plannedEnd],
    write: (event, now) => [
      statement(ctx, `INSERT INTO change_approvals
        (id,change_id,revision,snapshot_hash,approver_id,requested_by,requested_event_id,expires_at,created_at)
        SELECT ?,?,?,?,?,?,?,?,? WHERE ${committed}`,
      approvalId, id, row.revision, row.snapshot_hash, row.approver_id, ctx.actor.id,
      event, snapshot.plannedEnd, now, event),
      statement(ctx, `UPDATE changes SET state = 'review',current_approval_id = ?,
        updated_at = ?,version = version + 1 WHERE id = ? AND ${committed}`,
      approvalId, now, id, event),
    ],
  });
  return receiptResponse(ctx, result, {
    state: 'review', approvalId, expiresAt: snapshot.plannedEnd,
  });
}

export async function changeDecision(ctx: Context, id: string) {
  if (ctx.actor.role === 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['version', 'decision', 'reason', 'approvalId', 'snapshotHash']);
  const version = integer(body.version, 1, 2_147_483_647);
  const decision = choice(body.decision, decisions);
  const reason = field(body.reason ?? '', '判断理由', 1000, decision === 'reject' ? 1 : 0);
  const approvalId = uuidValue(body.approvalId, '承認');
  const snapshotHash = field(body.snapshotHash, '計画ハッシュ', 64);
  if (!/^[a-f0-9]{64}$/.test(snapshotHash)) return invalid('計画ハッシュを確認してください。');
  const input = [id, version, decision, reason, approvalId, snapshotHash];
  const replay = await replayed(ctx, 'change.decision', input);
  if (replay) return receiptResponse(ctx, replay);
  const row = await findChangeWithRevision(ctx, id);
  if (!row) return missing();
  if (row.state !== 'review') return conflictState();
  if (row.version !== version) return conflictState();
  if (row.approver_id !== ctx.actor.id) return forbidden();
  if (row.created_by === ctx.actor.id || row.owner_id === ctx.actor.id) return forbidden();
  const approval = await currentApproval(ctx, row);
  if (!approval || approval.id !== approvalId || approval.revision !== row.revision
    || approval.snapshot_hash !== snapshotHash || approval.change_id !== row.id) {
    return conflictState('確認した承認内容が現在の計画と一致しません。');
  }
  if (approval.decision) return conflictState('この承認依頼は判断済みです。');
  if (approval.expires_at <= new Date().toISOString()) return conflictState('承認の有効期限を過ぎています。');
  const snapshot = parseJson(row.snapshot, null) as Snapshot | null;
  if (!snapshot) throw new HttpError(409, 'SNAPSHOT_MISSING', '計画の版を確認できません。');
  const ready = await readiness(ctx, row, snapshot, approval);
  if (decision === 'approve' && ready.issues.length) notReady(ready.issues);
  const decisionId = crypto.randomUUID();
  const target = targetGate(snapshot);
  const approveGate = decision === 'approve' ? target.sql : '';
  const gate = `SELECT 1 FROM changes c JOIN users u ON ${activeActor}
    JOIN change_approvals ap ON ap.id = c.current_approval_id AND ap.id = ?
      AND ap.change_id = c.id AND ap.revision = c.revision AND ap.snapshot_hash = c.snapshot_hash
    LEFT JOIN change_decisions decided ON decided.approval_id = ap.id
    WHERE c.id = ? AND c.version = ? AND c.state = 'review'
    AND ap.approver_id = ? AND decided.id IS NULL AND ap.expires_at > ?
    AND c.created_by != u.id AND c.owner_id != u.id
    AND u.role IN ('agent','admin')
    AND EXISTS (SELECT 1 FROM users approver WHERE approver.id = ap.approver_id
      AND approver.active = 1 AND approver.role IN ('agent','admin'))
    AND ap.snapshot_hash = ?
    ${approveGate}`;
  const result = await commit(ctx, {
    action: 'change.decision',
    target: id,
    input,
    gate,
    gateArgs: [ctx.actor.id, approvalId, id, version, ctx.actor.id, new Date().toISOString(),
      snapshotHash, ...(decision === 'approve' ? target.args : [])],
    detail: `json_object('changeId',?,'decisionId',?,'approvalId',?,'revision',?,
      'snapshotHash',?,'decision',?,'state',?${reasonRecorded(reason)})`,
    detailArgs: [id, decisionId, approvalId, row.revision, snapshotHash, decision,
      decision === 'approve' ? 'approved' : 'rejected'],
    write: (event, now) => [
      statement(ctx, `INSERT INTO change_decisions
        (id,approval_id,change_id,revision,decision,reason,actor_id,event_id,decided_at)
        SELECT ?,?,?,?,?,?,?,?,? WHERE ${committed}`,
      decisionId, approvalId, id, row.revision, decision, reason, ctx.actor.id, event, now, event),
      statement(ctx, `UPDATE changes SET state = ?,updated_at = ?,version = version + 1
        WHERE id = ? AND ${committed}`,
      decision === 'approve' ? 'approved' : 'rejected', now, id, event),
    ],
  });
  return receiptResponse(ctx, result, {
    decisionId,
    decision,
    state: decision === 'approve' ? 'approved' : 'rejected',
    decidedAt: new Date().toISOString(),
  });
}

export async function changeSchedule(ctx: Context, id: string) {
  if (ctx.actor.role === 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['version', 'approvalId', 'snapshotHash', 'conflictIds']);
  const version = integer(body.version, 1, 2_147_483_647);
  const approvalId = uuidValue(body.approvalId, '承認');
  const snapshotHash = field(body.snapshotHash, '計画ハッシュ', 64);
  if (!/^[a-f0-9]{64}$/.test(snapshotHash)) return invalid('計画ハッシュを確認してください。');
  const conflictIds = conflictIdList(body.conflictIds);
  const input = [id, version, approvalId, snapshotHash, conflictIds];
  const replay = await replayed(ctx, 'change.schedule', input);
  if (replay) return receiptResponse(ctx, replay);
  const row = await findChangeWithRevision(ctx, id);
  if (!row) return missing();
  if (!canManage(row, ctx.actor)) return forbidden();
  if (row.state !== 'approved') return conflictState();
  if (row.version !== version) return conflictState();
  const snapshot = parseJson(row.snapshot, null) as Snapshot | null;
  if (!snapshot) throw new HttpError(409, 'SNAPSHOT_MISSING', '計画の版を確認できません。');
  const approval = await currentApproval(ctx, row);
  if (!approval || approval.id !== approvalId || approval.snapshot_hash !== snapshotHash
    || approval.decision !== 'approve') return conflictState('有効な承認がありません。再承認してください。');
  if (approval.expires_at <= new Date().toISOString()) return conflictState('承認の有効期限を過ぎています。');
  const ready = await readiness(ctx, row, snapshot, approval);
  if (ready.issues.length) notReady(ready.issues);
  const currentConflicts = ready.conflicts.map((conflict) => conflict.id).sort();
  if (currentConflicts.join(',') !== conflictIds.join(',')) {
    return conflictState('予定の重複が変わりました。最新の競合一覧を確認してください。');
  }
  const target = targetGate(snapshot);
  const conflictGate = `AND NOT EXISTS (
    SELECT 1 FROM change_assets target
    JOIN change_assets other_asset ON other_asset.asset_id = target.asset_id
    JOIN changes conflict_change ON conflict_change.id = other_asset.change_id
    WHERE target.change_id = c.id AND conflict_change.id != c.id
    AND conflict_change.state IN ('scheduled','in_progress')
    AND conflict_change.planned_start < c.planned_end
    AND conflict_change.planned_end > c.planned_start
    ${conflictIds.length ? `AND conflict_change.id NOT IN (${conflictIds.map(() => '?').join(',')})` : ''})`;
  const gate = `SELECT 1 FROM changes c JOIN users u ON ${activeActor}
    JOIN change_approvals ap ON ap.id = c.current_approval_id AND ap.id = ?
      AND ap.change_id = c.id AND ap.revision = c.revision AND ap.snapshot_hash = c.snapshot_hash
    JOIN change_decisions decided ON decided.approval_id = ap.id AND decided.decision = 'approve'
    JOIN change_revisions revision ON revision.change_id = c.id AND revision.revision = c.revision
    WHERE c.id = ? AND c.version = ? AND c.state = 'approved' AND ${manageChange}
    AND c.snapshot_hash = ? AND revision.snapshot_hash = c.snapshot_hash
    AND ap.expires_at > ? ${target.sql} ${conflictGate}`;
  const result = await commit(ctx, {
    action: 'change.schedule',
    target: id,
    input,
    gate,
    gateArgs: [ctx.actor.id, approvalId, id, version, snapshotHash, new Date().toISOString(),
      ...target.args, ...conflictIds],
    detail: `json_object('changeId',?,'state','scheduled','revision',?,'snapshotHash',?,
      'approvalId',?,'conflictCount',?,'conflictIds',json(?))`,
    detailArgs: [id, row.revision, snapshotHash, approvalId, conflictIds.length,
      JSON.stringify(conflictIds)],
    write: (event, now) => [statement(ctx, `UPDATE changes SET state = 'scheduled',updated_at = ?,
      version = version + 1 WHERE id = ? AND ${committed}`, now, id, event)],
  });
  return receiptResponse(ctx, result, { state: 'scheduled', conflictIds });
}

export async function changeStart(ctx: Context, id: string) {
  if (ctx.actor.role === 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['version', 'approvalId', 'snapshotHash']);
  const version = integer(body.version, 1, 2_147_483_647);
  const approvalId = uuidValue(body.approvalId, '承認');
  const snapshotHash = field(body.snapshotHash, '計画ハッシュ', 64);
  if (!/^[a-f0-9]{64}$/.test(snapshotHash)) return invalid('計画ハッシュを確認してください。');
  const input = [id, version, approvalId, snapshotHash];
  const replay = await replayed(ctx, 'change.start', input);
  if (replay) return receiptResponse(ctx, replay);
  const row = await findChangeWithRevision(ctx, id);
  if (!row) return missing();
  if (!canExecute(row, ctx.actor)) return forbidden();
  if (row.state !== 'scheduled') return conflictState();
  if (row.version !== version) return conflictState();
  const snapshot = parseJson(row.snapshot, null) as Snapshot | null;
  if (!snapshot) throw new HttpError(409, 'SNAPSHOT_MISSING', '計画の版を確認できません。');
  const approval = await currentApproval(ctx, row);
  if (!approval || approval.id !== approvalId || approval.snapshot_hash !== snapshotHash
    || approval.decision !== 'approve') return conflictState('有効な承認がありません。再承認してください。');
  if (approval.expires_at <= new Date().toISOString()) return conflictState('承認の有効期限を過ぎています。');
  const ready = await readiness(ctx, row, snapshot, approval);
  if (ready.issues.length) notReady(ready.issues);
  if (!ready.withinWindow) return conflictState('実施予定の期間内だけ開始を記録できます。');
  const now = new Date().toISOString();
  const target = targetGate(snapshot);
  const gate = `SELECT 1 FROM changes c JOIN users u ON ${activeActor}
    JOIN change_approvals ap ON ap.id = c.current_approval_id AND ap.id = ?
      AND ap.change_id = c.id AND ap.revision = c.revision AND ap.snapshot_hash = c.snapshot_hash
    JOIN change_decisions decided ON decided.approval_id = ap.id AND decided.decision = 'approve'
    WHERE c.id = ? AND c.version = ? AND c.state = 'scheduled' AND ${executeChange}
    AND c.planned_start <= ? AND c.planned_end > ? AND ap.expires_at > ?
    ${target.sql}`;
  const result = await commit(ctx, {
    action: 'change.start',
    target: id,
    input,
    gate,
    gateArgs: [ctx.actor.id, approvalId, id, version, now, now, now, ...target.args],
    detail: `json_object('changeId',?,'state','in_progress','revision',?,'snapshotHash',?,
      'approvalId',?,'startedAt',?)`,
    detailArgs: [id, row.revision, snapshotHash, approvalId, now],
    write: (event, nowValue) => [statement(ctx, `UPDATE changes SET state = 'in_progress',
      started_at = ?,updated_at = ?,version = version + 1 WHERE id = ? AND ${committed}`,
    nowValue, nowValue, id, event)],
  });
  return receiptResponse(ctx, result, { state: 'in_progress', startedAt: now });
}

export async function changeResult(ctx: Context, id: string) {
  if (ctx.actor.role === 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['version', 'approvalId', 'snapshotHash', 'outcome',
    'summary', 'testResults', 'backoutSummary', 'externalChanges']);
  const version = integer(body.version, 1, 2_147_483_647);
  const approvalId = uuidValue(body.approvalId, '承認');
  const snapshotHash = field(body.snapshotHash, '計画ハッシュ', 64);
  if (!/^[a-f0-9]{64}$/.test(snapshotHash)) return invalid('計画ハッシュを確認してください。');
  const outcome = choice(body.outcome, outcomes);
  const message = field(body.summary, '実施結果', 4000);
  const testResults = field(body.testResults, 'テスト結果', 4000);
  const backoutSummary = field(body.backoutSummary ?? '', '切戻し結果', 4000, 0);
  const externalChanges = body.externalChanges === undefined
    ? 0 : integer(body.externalChanges, 0, 10000);
  if (outcome === 'rolled_back' && !backoutSummary) {
    return invalid('切戻しを実施した理由と結果を入力してください。');
  }
  const input = [id, version, approvalId, snapshotHash, outcome, message, testResults,
    backoutSummary, externalChanges];
  const replay = await replayed(ctx, 'change.result', input);
  if (replay) return receiptResponse(ctx, replay);
  const row = await findChangeWithRevision(ctx, id);
  if (!row) return missing();
  if (!canExecute(row, ctx.actor)) return forbidden();
  if (row.state !== 'in_progress') return conflictState();
  if (row.version !== version) return conflictState();
  const snapshot = parseJson(row.snapshot, null) as Snapshot | null;
  if (!snapshot) throw new HttpError(409, 'SNAPSHOT_MISSING', '計画の版を確認できません。');
  const approval = await currentApproval(ctx, row);
  if (!approval || approval.id !== approvalId || approval.snapshot_hash !== snapshotHash
    || approval.decision !== 'approve') return conflictState('有効な承認がありません。再承認してください。');
  const ready = await readiness(ctx, row, snapshot, approval);
  if (ready.issues.length) notReady(ready.issues);
  const resultId = crypto.randomUUID();
  const now = new Date().toISOString();
  // The result is evidence of what happened. It deliberately does not re-check
  // the asset version, because an asset can legitimately change during the
  // execution window; the planned target version was already enforced at
  // approval, scheduling and start.
  const gate = `SELECT 1 FROM changes c JOIN users u ON ${activeActor}
    JOIN change_approvals ap ON ap.id = c.current_approval_id AND ap.id = ?
      AND ap.change_id = c.id AND ap.revision = c.revision AND ap.snapshot_hash = c.snapshot_hash
    JOIN change_decisions decided ON decided.approval_id = ap.id AND decided.decision = 'approve'
    WHERE c.id = ? AND c.version = ? AND c.state = 'in_progress' AND ${executeChange}`;
  const state = outcome;
  const result = await commit(ctx, {
    action: 'change.result',
    target: id,
    input,
    gate,
    gateArgs: [ctx.actor.id, approvalId, id, version],
    detail: `json_object('changeId',?,'resultId',?,'revision',?,'snapshotHash',?,
      'approvalId',?,'outcome',?,'state',?,'externalChanges',?)`,
    detailArgs: [id, resultId, row.revision, snapshotHash, approvalId, outcome, state, externalChanges],
    write: (event, nowValue) => [
      statement(ctx, `INSERT INTO change_results
        (id,change_id,revision,approval_id,snapshot_hash,outcome,summary,test_results,
         backout_performed,backout_summary,external_changes,started_at,finished_at,actor_id,event_id)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
      resultId, id, row.revision, approvalId, snapshotHash, outcome, message, testResults,
      outcome === 'rolled_back' ? 1 : 0, backoutSummary, externalChanges,
      row.started_at ?? now, nowValue, ctx.actor.id, event, event),
      statement(ctx, `UPDATE changes SET state = ?,finished_at = ?,updated_at = ?,
        version = version + 1 WHERE id = ? AND ${committed}`,
      state, nowValue, nowValue, id, event),
    ],
  });
  return receiptResponse(ctx, result, { state, resultId, outcome });
}

export async function changeBackout(ctx: Context, id: string) {
  if (ctx.actor.role === 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['version', 'status', 'summary']);
  const version = integer(body.version, 1, 2_147_483_647);
  const status = choice(body.status, backoutStates);
  const summary = field(body.summary, '切戻し結果', 4000);
  const input = [id, version, status, summary];
  const replay = await replayed(ctx, 'change.backout', input);
  if (replay) return receiptResponse(ctx, replay);
  const row = await findChangeWithRevision(ctx, id);
  if (!row) return missing();
  if (!canExecute(row, ctx.actor)) return forbidden();
  if (!['completed', 'failed'].includes(row.state)) return conflictState();
  if (row.version !== version) return conflictState();
  const result = await statement(ctx, `SELECT id FROM change_results WHERE change_id = ?`, id)
    .first<{ id: string }>();
  if (!result) return conflictState('実施結果がありません。');
  const backoutId = crypto.randomUUID();
  const gate = `SELECT 1 FROM changes c JOIN users u ON ${activeActor}
    JOIN change_results result ON result.change_id = c.id
    WHERE c.id = ? AND c.version = ? AND c.state IN ('completed','failed') AND ${executeChange}
    AND NOT EXISTS (SELECT 1 FROM change_backouts backout WHERE backout.change_id = c.id)`;
  const ok = await commit(ctx, {
    action: 'change.backout',
    target: id,
    input,
    gate,
    gateArgs: [ctx.actor.id, id, version],
    detail: `json_object('changeId',?,'backoutId',?,'revision',?,'status',?${reasonRecorded(summary)})`,
    detailArgs: [id, backoutId, row.revision, status],
    write: (event, now) => [
      statement(ctx, `INSERT INTO change_backouts
        (id,change_id,result_id,status,summary,actor_id,event_id,occurred_at)
        SELECT ?,?,?,?,?,?,?,? WHERE ${committed}`,
      backoutId, id, result.id, status, summary, ctx.actor.id, event, now, event),
      statement(ctx, `UPDATE changes SET state = 'rolled_back',updated_at = ?,
        version = version + 1 WHERE id = ? AND ${committed}`, now, id, event),
    ],
  });
  return receiptResponse(ctx, ok, { state: 'rolled_back', backoutId, backoutStatus: status });
}

export async function changeReview(ctx: Context, id: string) {
  if (ctx.actor.role === 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['version', 'decision', 'rootCause', 'lessons', 'prevention']);
  const version = integer(body.version, 1, 2_147_483_647);
  const decision = choice(body.decision, reviewDecisions);
  const rootCause = field(body.rootCause, '原因', 4000);
  const lessons = field(body.lessons, '教訓', 4000);
  const prevention = field(body.prevention, '再発防止', 4000);
  const input = [id, version, decision, rootCause, lessons, prevention];
  const replay = await replayed(ctx, 'change.review', input);
  if (replay) return receiptResponse(ctx, replay);
  const row = await findChangeWithRevision(ctx, id);
  if (!row) return missing();
  if (!['completed', 'failed', 'rolled_back'].includes(row.state)) return conflictState();
  if (row.version !== version) return conflictState();
  if (row.reviewer_id !== ctx.actor.id) return forbidden();
  if (ctx.actor.role !== 'agent' && ctx.actor.role !== 'admin') return forbidden();
  const result = await statement(ctx, `SELECT id,actor_id,snapshot_hash FROM change_results
    WHERE change_id = ?`, id).first<{ id: string; actor_id: string; snapshot_hash: string }>();
  if (!result) return conflictState('実施結果がありません。');
  if (result.actor_id === ctx.actor.id) return forbidden();
  const reviewId = crypto.randomUUID();
  const gate = `SELECT 1 FROM changes c JOIN users u ON ${activeActor}
    JOIN change_results result ON result.change_id = c.id
    LEFT JOIN change_reviews review ON review.change_id = c.id
    WHERE c.id = ? AND c.version = ? AND c.state IN ('completed','failed','rolled_back')
    AND c.reviewer_id = ? AND review.id IS NULL AND result.actor_id != u.id
    AND u.role IN ('agent','admin')`;
  const ok = await commit(ctx, {
    action: 'change.review',
    target: id,
    input,
    gate,
    gateArgs: [ctx.actor.id, id, version, ctx.actor.id],
    detail: `json_object('changeId',?,'reviewId',?,'revision',?,'resultId',?,'decision',?,
      'reviewer',?,'state','reviewed')`,
    detailArgs: [id, reviewId, row.revision, result.id, decision, ctx.actor.id],
    write: (event, now) => [
      statement(ctx, `INSERT INTO change_reviews
        (id,change_id,result_id,decision,root_cause,lessons,prevention,reviewer_id,event_id,reviewed_at)
        SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
      reviewId, id, result.id, decision, rootCause, lessons, prevention, ctx.actor.id, event, now, event),
      statement(ctx, `UPDATE changes SET state = 'reviewed',updated_at = ?,
        version = version + 1 WHERE id = ? AND ${committed}`, now, id, event),
    ],
  });
  return receiptResponse(ctx, ok, { state: 'reviewed', reviewId, decision });
}

export async function changeCancel(ctx: Context, id: string) {
  if (ctx.actor.role === 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['version', 'reason']);
  const version = integer(body.version, 1, 2_147_483_647);
  const reason = field(body.reason ?? '', '取消理由', 500, 0);
  const input = [id, version, reason];
  const replay = await replayed(ctx, 'change.cancel', input);
  if (replay) return receiptResponse(ctx, replay);
  const row = await findChangeWithRevision(ctx, id);
  if (!row) return missing();
  if (!canManage(row, ctx.actor)) return forbidden();
  if (!['draft', 'review', 'approved', 'rejected', 'scheduled'].includes(row.state)) return conflictState();
  if (row.version !== version) return conflictState();
  const gate = `SELECT 1 FROM changes c JOIN users u ON ${activeActor}
    WHERE c.id = ? AND c.version = ? AND ${manageChange}
    AND c.state IN ('draft','review','approved','rejected','scheduled')`;
  const result = await commit(ctx, {
    action: 'change.cancel',
    target: id,
    input,
    gate,
    gateArgs: [ctx.actor.id, id, version],
    detail: `json_object('changeId',?,'fromState',?,'state','cancelled'${reasonRecorded(reason)})`,
    detailArgs: [id, row.state],
    write: (event, now) => [
      statement(ctx, `UPDATE changes SET state = 'cancelled',updated_at = ?,
        version = version + 1 WHERE id = ? AND ${committed}`, now, id, event),
      ...noteWrite(ctx, event, now, reason),
    ],
  });
  return receiptResponse(ctx, result, { state: 'cancelled' });
}

export async function ticketChanges(ctx: Context, ticketId: string) {
  const ticket = await statement(ctx, `SELECT t.id,t.number,t.title,t.status,t.kind,
    requester.name AS requester
    FROM tickets t JOIN users u ON ${activeActor} JOIN users requester ON requester.id = t.requester_id
    WHERE t.id = ? AND ${visibleTicket}`, ctx.actor.id, ticketId)
    .first<{ id: string; number: number; title: string; status: string; kind: string; requester: string }>();
  if (!ticket) return missing();
  if (ctx.actor.role === 'requester') {
    return json({ ticket, changes: [], canCreate: false });
  }
  const result = await rows<ChangeRow>(statement(ctx, `SELECT ${summaryColumns} ${summaryJoins}
    WHERE c.ticket_id = ? AND ${visibleChange}
    ORDER BY c.updated_at DESC,c.number DESC LIMIT 51`, ctx.actor.id, ticketId));
  return json({
    ticket,
    changes: result.slice(0, 50).map((row) => summary(row, ctx.actor)),
    canCreate: true,
  });
}

export async function assetChanges(ctx: Context, assetId: string) {
  const asset = await statement(ctx, `SELECT a.id,a.asset_tag AS assetTag,a.name,a.status,
    ${manageAsset} AS can_manage
    FROM assets a JOIN users u ON ${activeActor}
    WHERE a.id = ? AND ${visibleAsset}`, ctx.actor.id, assetId)
    .first<{ id: string; assetTag: string; name: string; status: string; can_manage: number }>();
  if (!asset) return missing();
  if (ctx.actor.role === 'requester') {
    return json({ asset: { ...asset, can_manage: false }, changes: [], canCreate: false });
  }
  const result = await rows<ChangeRow>(statement(ctx, `SELECT ${summaryColumns} ${summaryJoins}
    WHERE EXISTS (SELECT 1 FROM change_assets ca WHERE ca.change_id = c.id AND ca.asset_id = ?)
    AND ${visibleChange} ORDER BY c.updated_at DESC,c.number DESC LIMIT 51`, ctx.actor.id, assetId));
  return json({
    asset: { ...asset, can_manage: Boolean(asset.can_manage) },
    changes: result.slice(0, 50).map((row) => summary(row, ctx.actor)),
    canCreate: Boolean(asset.can_manage),
  });
}

const prefix = '/api/v1/';

export function changesRoute(ctx: Context, url: URL): Response | Promise<Response> | undefined {
  if (!url.pathname.startsWith(prefix)) return undefined;
  const path = url.pathname.slice(prefix.length).split('/');
  if (path.some((part) => part === '')) return undefined;
  const [collection, id, action] = path;
  const method = ctx.request.method;

  if (collection === 'changes') {
    if (path.length === 1) {
      if (method === 'GET') return changeList(ctx, url);
      if (method === 'POST') return changeCreate(ctx);
      return undefined;
    }
    if (path.length === 2 && method === 'GET') {
      if (id === 'options') return changeOptions(ctx, url);
      if (id === 'inbox') return changeInbox(ctx, url);
      if (id === 'conflicts') return changeConflicts(ctx, url);
    }
    if (path.length === 2 && id !== undefined && uuid.test(id)) {
      if (method === 'GET') return changeRead(ctx, id);
      if (method === 'PATCH') return changeEdit(ctx, id);
      return undefined;
    }
    if (path.length === 3 && id !== undefined && uuid.test(id) && method === 'POST') {
      if (action === 'submit') return changeSubmit(ctx, id);
      if (action === 'decision') return changeDecision(ctx, id);
      if (action === 'schedule') return changeSchedule(ctx, id);
      if (action === 'start') return changeStart(ctx, id);
      if (action === 'result') return changeResult(ctx, id);
      if (action === 'backout') return changeBackout(ctx, id);
      if (action === 'review') return changeReview(ctx, id);
      if (action === 'cancel') return changeCancel(ctx, id);
      return undefined;
    }
    if (path.length === 3 && id !== undefined && uuid.test(id) && action === 'audit'
      && method === 'GET') {
      return changeAudit(ctx, id);
    }
    return undefined;
  }

  if (collection === 'tickets' && path.length === 3 && id !== undefined && uuid.test(id)
    && action === 'changes' && method === 'GET') {
    return ticketChanges(ctx, id);
  }
  if (collection === 'assets' && path.length === 3 && id !== undefined && uuid.test(id)
    && action === 'changes' && method === 'GET') {
    return assetChanges(ctx, id);
  }
  return undefined;
}

export const changesApiRoutes = Object.freeze([
  'GET/POST /api/v1/changes',
  'GET /api/v1/changes/options',
  'GET /api/v1/changes/inbox',
  'GET /api/v1/changes/conflicts',
  'GET/PATCH /api/v1/changes/:id',
  'GET /api/v1/changes/:id/audit',
  'POST /api/v1/changes/:id/submit',
  'POST /api/v1/changes/:id/decision',
  'POST /api/v1/changes/:id/schedule',
  'POST /api/v1/changes/:id/start',
  'POST /api/v1/changes/:id/result',
  'POST /api/v1/changes/:id/backout',
  'POST /api/v1/changes/:id/review',
  'POST /api/v1/changes/:id/cancel',
  'GET /api/v1/tickets/:id/changes',
  'GET /api/v1/assets/:id/changes',
]);
