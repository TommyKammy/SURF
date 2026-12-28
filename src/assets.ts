import {
  choice, conflict, deniedTarget, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing, uuid,
} from './http.js';
import type { AuditTarget } from './access-audit.js';
import {
  activeActor, commit, committed, manageAsset, rows, statement, visibleAsset, visibleAssetAs,
  visibleTicket, visibleTicketAs, type Context, type Value,
} from './store.js';
import { noteReadSql } from './audit-notes.js';
import { ticketParticipant } from './company.js';
import {expiryInbox} from './asset-expiry.js';
import {lifecycleDetail} from './asset-lifecycle.js';
import { unlockedAsset } from './equipment-loans.js';
import { visibleChange } from './changes.js';

export const assetCategories = ['device', 'software', 'service', 'network', 'other'] as const;
export const assetStatuses = ['in_use', 'in_stock', 'maintenance', 'retired'] as const;
export const assetCriticalities = ['low', 'medium', 'high'] as const;
export type AssetCategory = typeof assetCategories[number];
export type AssetStatus = typeof assetStatuses[number];
export type AssetCriticality = typeof assetCriticalities[number];

const statusAliases: Record<string, AssetStatus> = {
  in_use: 'in_use', '利用中': 'in_use', '稼働中': 'in_use', '貸与中': 'in_use',
  in_stock: 'in_stock', '在庫': 'in_stock', '登録済み': 'in_stock',
  maintenance: 'maintenance', '保守中': 'maintenance',
  retired: 'retired', '廃止': 'retired',
};
const categoryAliases: Record<string, AssetCategory> = {
  device: 'device', 'デバイス': 'device', '端末': 'device',
  software: 'software', 'ソフトウェア': 'software',
  service: 'service', 'サービス': 'service',
  network: 'network', 'ネットワーク': 'network',
  other: 'other', 'その他': 'other',
};

interface AssetRow {
  id: string;
  asset_tag: string;
  name: string;
  category: AssetCategory;
  status: AssetStatus;
  group_id: string;
  group_name: string;
  assigned_user_id: string | null;
  assignee: string | null;
  serial_number: string | null;
  location: string | null;
  notes: string | null;
  os: string | null;
  os_version: string | null;
  warranty_end: string | null;
  criticality: AssetCriticality | null;
  business_owner_id: string | null;
  business_owner_name?: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  can_manage?: number;
  equipment_kind?: string | null;
  former_device?: number;
  product?: string | null;
  asset_department?: string | null;
}

interface CombinedHistoryRow {
  id: string;
  kind: string;
  actor: string | null;
  from_status: AssetStatus | null;
  to_status: AssetStatus | null;
  from_user: string | null;
  to_user: string | null;
  native_detail: string | null;
  occurred_at: string;
  peer_id: string | null;
  peer_name: string | null;
  peer_tag: string | null;
  relation_type: string | null;
  direction: 'outgoing' | 'incoming' | null;
  change_id: string | null;
  change_number: number | null;
  change_title: string | null;
  change_action: string | null;
  note?: string | null;
}

interface TicketRow {
  id: string;
  number: number;
  kind: 'incident' | 'request';
  title: string;
  status: string;
  updated_at: string;
  requester?: string;
}

interface LinkRow extends TicketRow {
  linked_at: string;
}

const assetColumns = `a.id,a.asset_tag,a.name,a.category,a.status,a.group_id,g.name AS group_name,
  a.assigned_user_id,assigned.name AS assignee,a.serial_number,a.location,a.notes,
  a.version,a.created_at,a.updated_at`;
const assetAttributeColumns = `a.os,a.os_version,a.warranty_end,a.criticality,a.business_owner_id`;
const importAssetColumns = `${assetColumns},${assetAttributeColumns}`;
const detailAssetColumns = `${assetColumns},${assetAttributeColumns},
  business_owner.name AS business_owner_name`;
const assetJoins = `FROM assets a JOIN support_groups g ON g.id = a.group_id
  LEFT JOIN users assigned ON assigned.id = a.assigned_user_id JOIN users u ON ${activeActor}`;
const detailAssetJoins = `${assetJoins}
  LEFT JOIN users business_owner ON business_owner.id = a.business_owner_id`;

const importFields = [
  'assetTag', 'name', 'category', 'status', 'groupId', 'assignedUserId',
  'serialNumber', 'location', 'notes',
] as const;
type ImportField = typeof importFields[number];
const importLabels: Record<ImportField, string> = {
  assetTag: '資産ID', name: '名称', category: '分類', status: '状態',
  groupId: '担当グループ', assignedUserId: '利用者',
  serialNumber: 'シリアル番号', location: '設置場所', notes: '備考',
};
const headerAliases: Record<string, ImportField> = {
  assetid: 'assetTag', assettag: 'assetTag', tag: 'assetTag', '資産id': 'assetTag',
  '資産番号': 'assetTag', '管理番号': 'assetTag',
  name: 'name', '名称': 'name', '資産名': 'name',
  category: 'category', 'カテゴリ': 'category', '分類': 'category',
  status: 'status', '状態': 'status',
  groupid: 'groupId', group: 'groupId', 'グループ': 'groupId', '担当グループ': 'groupId',
  assigneduserid: 'assignedUserId', assignee: 'assignedUserId', user: 'assignedUserId',
  '利用者': 'assignedUserId', '担当者': 'assignedUserId', '割当先': 'assignedUserId',
  serialnumber: 'serialNumber', serial: 'serialNumber', 'シリアル': 'serialNumber',
  'シリアル番号': 'serialNumber', '製造番号': 'serialNumber',
  location: 'location', '場所': 'location', '設置場所': 'location',
  notes: 'notes', note: 'notes', '備考': 'notes', 'メモ': 'notes',
};

function text(value: unknown, label: string, max: number, min = 1): string {
  if (typeof value !== 'string') return invalid(`${label}を入力してください。`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max || trimmed.includes('\0')) {
    return invalid(`${label}は ${min}〜${max} 文字で入力してください。`);
  }
  return trimmed;
}

function optionalText(value: unknown, label: string, max: number): string | null {
  if (value === undefined || value === null || value === '') return null;
  return text(value, label, max);
}

function optionalCriticality(value: unknown): AssetCriticality | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return invalid('重要度を確認してください。');
  const trimmed = value.trim();
  if (trimmed === '') return null;
  return choice(trimmed, assetCriticalities);
}

function optionalDate(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return invalid(`${label}は YYYY-MM-DD 形式で入力してください。`);
  const date = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return invalid(`${label}は YYYY-MM-DD 形式で入力してください。`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) {
    return invalid(`${label}は実在する日付を入力してください。`);
  }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > lastDay) return invalid(`${label}は実在する日付を入力してください。`);
  return date;
}

function assetTag(value: unknown): string {
  const tag = text(value, '資産ID', 40);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag)) {
    return invalid('資産IDは英数字で始まり、英数字・ピリオド・ハイフン・アンダースコアだけを使用してください。');
  }
  return tag;
}

function nullableId(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  return text(value, label, 80);
}

async function allowedGroup(ctx: Context, groupId: string) {
  if (ctx.actor.role === 'admin') {
    return Boolean(await statement(ctx,
      'SELECT 1 FROM support_groups WHERE id = ? AND active = 1', groupId).first());
  }
  return Boolean(await statement(ctx, `SELECT 1 FROM users u
    JOIN memberships m ON m.user_id = u.id
    JOIN support_groups g ON g.id = m.group_id AND g.active = 1
    WHERE ${activeActor} AND m.group_id = ?`, ctx.actor.id, groupId).first());
}

async function activeUser(ctx: Context, id: string) {
  return Boolean(await statement(ctx, 'SELECT 1 FROM users WHERE id = ? AND active = 1', id).first());
}

const equipmentKinds = ['pc', 'mobile', 'peripheral'] as const;

// An assigned asset or a visible ticket can grant read access without
// authorizing access to the company's department reconciliation.
function ledgerSql(ctx: Context) {
  if (!ctx.company || ctx.actor.role === 'requester') return null;
  return {
    columns: ',ledger.equipment_kind,ledger.product,ledger.asset_department,ledger.user_department,ledger.ledger_issue,loan.state AS loan_state',
    join: `LEFT JOIN surf_loans loan ON loan.asset_id=a.id AND loan.state<>'withdrawn' AND ${manageAsset}
      LEFT JOIN surf_asset_ledger ledger ON ledger.asset_id=a.id AND ${manageAsset}`,
  };
}

function equipmentInput(value: unknown) {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['kind','product','department'].includes(key))) {
    return invalid('機器台帳の入力項目を確認してください。');
  }
  const data = value as Record<string,unknown>;
  return {
    kind: choice(data.kind, equipmentKinds),
    product: text(data.product, '製品名・型番', 160),
    department: text(data.department, '台帳上の部署', 120),
  };
}

function saveEquipment(ctx: Context, id: string, event: string, equipment: ReturnType<typeof equipmentInput>) {
  if (!equipment) return [];
  return [statement(ctx, `INSERT INTO surf_equipment(asset_id,kind,product,department)
    SELECT ?,?,?,? WHERE ${committed}
    ON CONFLICT(asset_id) DO UPDATE SET kind=excluded.kind,product=excluded.product,department=excluded.department`,
    id,equipment.kind,equipment.product,equipment.department,event)];
}

// Keep a pre-upgrade category change from exempting a device from disposal checks.
const formerDeviceColumn = `, CASE WHEN a.category<>'device' THEN EXISTS (
  SELECT 1 FROM operations o WHERE o.target_id=a.id AND o.action='asset.update'
    AND json_extract(o.detail,'$.changes.category.from')='device') ELSE 0 END AS former_device`;

async function assetFor(ctx: Context, id: string, editing = false) {
  const ledger = ledgerSql(ctx);
  const parent = ledger ? `, (SELECT t.id FROM tickets t WHERE t.id=loan.parent
    AND ${visibleTicket} AND ${ticketParticipant(true,'u.id')}) AS loan_parent` : '';
  return statement(ctx, `SELECT ${detailAssetColumns}, ${manageAsset} AS can_manage ${ledger?.columns ?? ''}${parent}${editing && ctx.company ? formerDeviceColumn : ''}
    ${detailAssetJoins} ${ledger ? ledger.join + ' AND ledger.asset_id=?' : ''}
    WHERE a.id = ? AND ${visibleAsset}`, ctx.actor.id, ...(ledger ? [id] : []), id).first<AssetRow>();
}

function parseJson(value: string) {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Native history keeps its stored row shape. Relation and change entries are
// projected from the append-only audit sources into small, stable payloads so
// raw operation details and unrelated CIs never reach the asset response.
function historyItem(entry: CombinedHistoryRow) {
  if (entry.kind === 'relation_add' || entry.kind === 'relation_remove') {
    return {
      id: entry.id,
      kind: entry.kind,
      actor: entry.actor,
      occurred_at: entry.occurred_at,
      detail: {
        peerId: entry.peer_id,
        peerName: entry.peer_name,
        peerTag: entry.peer_tag,
        type: entry.relation_type,
        direction: entry.direction,
      },
    };
  }
  if (entry.kind === 'change') {
    return {
      id: entry.id,
      kind: entry.kind,
      actor: entry.actor,
      occurred_at: entry.occurred_at,
      detail: {
        changeId: entry.change_id,
        number: Number(entry.change_number),
        title: entry.change_title,
        action: entry.change_action,
      },
    };
  }
  const detail = parseJson(entry.native_detail ?? '{}');
  return {
    id: entry.id,
    kind: entry.kind,
    actor: entry.actor,
    from_status: entry.from_status,
    to_status: entry.to_status,
    from_user: entry.from_user,
    to_user: entry.to_user,
    detail: entry.note ? { ...detail, reason: entry.note } : detail,
    occurred_at: entry.occurred_at,
  };
}

// Each source is bounded before the union so a busy source cannot force a
// global audit scan. The current asset/ticket/change ACL fragments are applied
// inside each branch before its ordering and limit; the final ordering repeats
// the same timestamp and deterministic event-id tiebreaker across all sources.
const assetHistorySql = `
WITH native_history AS (
  SELECT h.id,h.kind,actor.name AS actor,h.from_status,h.to_status,
    from_user.name AS from_user,to_user.name AS to_user,h.detail AS native_detail,
    h.occurred_at,NULL AS peer_id,NULL AS peer_name,NULL AS peer_tag,
    NULL AS relation_type,NULL AS direction,NULL AS change_id,NULL AS change_number,
    NULL AS change_title,NULL AS change_action,
    CASE WHEN ${manageAsset} THEN ${noteReadSql('o', 'n', 'reason')} END AS note
  FROM asset_history h JOIN assets a ON a.id = h.asset_id JOIN users u ON ${activeActor}
  LEFT JOIN users actor ON actor.id = h.actor_id
  LEFT JOIN users from_user ON from_user.id = h.from_user_id
  LEFT JOIN users to_user ON to_user.id = h.to_user_id
  LEFT JOIN operations o ON o.event_id = h.event_id
  LEFT JOIN operation_notes n ON n.event_id = h.event_id
  WHERE a.id = ? AND ${visibleAsset}
    AND (h.kind NOT IN ('ticket_link','ticket_unlink') OR EXISTS (
      SELECT 1 FROM tickets ticket
      WHERE ticket.id = json_extract(h.detail,'$.ticketId')
        AND ${visibleTicketAs('ticket')}
    ))
  ORDER BY h.occurred_at DESC,h.id DESC LIMIT 100
),
relation_out AS (
  SELECT o.event_id AS id,
    CASE o.action WHEN 'asset.relation_create' THEN 'relation_add' ELSE 'relation_remove' END AS kind,
    actor.name AS actor,NULL AS from_status,NULL AS to_status,NULL AS from_user,
    NULL AS to_user,NULL AS native_detail,o.occurred_at,
    peer.id AS peer_id,peer.name AS peer_name,peer.asset_tag AS peer_tag,
    json_extract(o.detail,'$.type') AS relation_type,'outgoing' AS direction,
    NULL AS change_id,NULL AS change_number,NULL AS change_title,NULL AS change_action,
    NULL AS note
  FROM operations o JOIN users u ON ${activeActor}
  JOIN users actor ON actor.id = o.actor_id
  JOIN assets root ON root.id = ? AND ${visibleAssetAs('root')}
  JOIN assets peer ON peer.id = json_extract(o.detail,'$.targetId')
    AND ${visibleAssetAs('peer')}
  WHERE o.target_id = ? AND o.action IN ('asset.relation_create','asset.relation_unlink')
  ORDER BY o.occurred_at DESC,o.event_id DESC LIMIT 100
),
relation_in AS (
  SELECT o.event_id AS id,
    CASE o.action WHEN 'asset.relation_create' THEN 'relation_add' ELSE 'relation_remove' END AS kind,
    actor.name AS actor,NULL AS from_status,NULL AS to_status,NULL AS from_user,
    NULL AS to_user,NULL AS native_detail,o.occurred_at,
    peer.id AS peer_id,peer.name AS peer_name,peer.asset_tag AS peer_tag,
    json_extract(o.detail,'$.type') AS relation_type,'incoming' AS direction,
    NULL AS change_id,NULL AS change_number,NULL AS change_title,NULL AS change_action,
    NULL AS note
  FROM operations o JOIN users u ON ${activeActor}
  JOIN users actor ON actor.id = o.actor_id
  JOIN assets root ON root.id = ? AND ${visibleAssetAs('root')}
  JOIN assets peer ON peer.id = o.target_id AND ${visibleAssetAs('peer')}
  WHERE json_extract(o.detail,'$.targetId') = ?
    AND o.action IN ('asset.relation_create','asset.relation_unlink')
  ORDER BY o.occurred_at DESC,o.event_id DESC LIMIT 100
),
change_history AS (
  SELECT activity.event_id AS id,'change' AS kind,actor.name AS actor,
    NULL AS from_status,NULL AS to_status,NULL AS from_user,NULL AS to_user,
    NULL AS native_detail,o.occurred_at,
    NULL AS peer_id,NULL AS peer_name,NULL AS peer_tag,NULL AS relation_type,NULL AS direction,
    c.id AS change_id,c.number AS change_number,c.title AS change_title,o.action AS change_action,
    NULL AS note
  FROM ci_change_activity activity
  JOIN operations o ON o.event_id = activity.event_id
  JOIN changes c ON c.id = o.target_id
  JOIN users u ON ${activeActor}
  JOIN users actor ON actor.id = o.actor_id
  JOIN assets root ON root.id = activity.asset_id AND ${visibleAssetAs('root')}
  WHERE activity.asset_id = ? AND o.action LIKE 'change.%' AND ${visibleChange}
  ORDER BY o.occurred_at DESC,o.event_id DESC LIMIT 100
)
SELECT * FROM (
  SELECT * FROM native_history
  UNION ALL SELECT * FROM relation_out
  UNION ALL SELECT * FROM relation_in
  UNION ALL SELECT * FROM change_history
)
ORDER BY occurred_at DESC,id DESC LIMIT 100`;

export async function assetList(ctx: Context, url: URL) {
  const term = field(url.searchParams.get('q') ?? '', '検索語', 80, 0);
  const statusValue = url.searchParams.get('status');
  const categoryValue = url.searchParams.get('category');
  const groupId = field(url.searchParams.get('groupId') ?? '', '担当グループ', 80, 0);
  const assigneeId = field(url.searchParams.get('assigneeId') ?? '', '利用者', 80, 0);
  const status = statusValue === null || statusValue === '' ? null : choice(statusValue, assetStatuses);
  const category = categoryValue === null || categoryValue === '' ? null : choice(categoryValue, assetCategories);
  const ledger = ledgerSql(ctx);
  const kind = url.searchParams.get('equipmentKind');
  const stock = url.searchParams.get('stock');
  if (stock && !ledger) return forbidden();
  if (stock) choice(stock,['available','reserved','shipped','received']);
  const review = url.searchParams.get('ledger');
  if ((kind || review) && !ledger) return forbidden();
  if (kind) choice(kind,equipmentKinds);
  if (review) choice(review,['review','department']);
  const result = await rows(statement(ctx, `SELECT ${assetColumns} ${ledger?.columns ?? ''}
    ${assetJoins} ${ledger?.join ?? ''}
    WHERE ${visibleAsset}
    AND (? IS NULL OR a.status = ?)
    AND (? IS NULL OR a.category = ?)
    AND (? = '' OR a.group_id = ?)
    ${assigneeId ? 'AND a.assigned_user_id = ?' : ''}
    ${kind ? 'AND ledger.equipment_kind = ?' : ''}
    ${stock==='available' ? `AND ledger.equipment_kind IS NOT NULL AND a.id IN (SELECT id FROM surf_free_equipment)` :
      stock ? 'AND loan.state=?' : ''}
    ${status==='in_stock' && ledger ? 'AND loan.asset_id IS NULL' : ''}
    ${review === 'review' ? 'AND ledger.ledger_issue IS NOT NULL' :
      review === 'department' ? "AND ledger.ledger_issue='department'" : ''}
    AND (? = '' OR instr(lower(a.name), lower(?)) > 0
      OR instr(lower(a.asset_tag), lower(?)) > 0
      OR instr(lower(coalesce(a.serial_number, '')), lower(?)) > 0
      OR instr(lower(coalesce(a.location, '')), lower(?)) > 0
      ${ledger ? `OR instr(lower(ledger.product),lower(?))>0
        OR instr(lower(ledger.asset_department),lower(?))>0` : ''})
    ORDER BY a.updated_at DESC, a.asset_tag LIMIT 101`, ctx.actor.id,
  status, status, category, category, groupId, groupId, ...(assigneeId ? [assigneeId] : []),
  ...(kind ? [kind] : []), ...(stock && stock!=='available' ? [stock] : []), term, term, term, term, term, ...(ledger ? [term,term] : [])));
  return json({ assets: result.slice(0, 100), truncated: result.length > 100, ...(ctx.company ? {assetReview:true} : {}) });
}

export async function assetSummary(ctx: Context) {
  const [counts, categories] = await ctx.db.batch([
    statement(ctx, `SELECT count(*) AS total,
      count(*) FILTER (WHERE a.status = 'in_use') AS in_use,
      count(*) FILTER (WHERE a.status = 'in_stock'${ctx.company ? ' AND loan.asset_id IS NULL' : ''}) AS in_stock,
      ${ctx.company ? `count(*) FILTER (WHERE loan.state='reserved') AS reserved,
      count(*) FILTER (WHERE loan.state='shipped') AS shipped,` : ''}
      count(*) FILTER (WHERE a.status = 'maintenance') AS maintenance,
      count(*) FILTER (WHERE a.status = 'retired') AS retired,
      count(*) FILTER (WHERE a.assigned_user_id IS NULL) AS unassigned,
      count(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM asset_tickets link JOIN tickets t ON t.id = link.ticket_id
        WHERE link.asset_id = a.id AND ${visibleTicket}
      )) AS linked
      FROM assets a JOIN users u ON ${activeActor}
      ${ctx.company ? "LEFT JOIN surf_loans loan ON loan.asset_id=a.id AND loan.state<>'withdrawn'" : ''}
      WHERE ${visibleAsset}`, ctx.actor.id),
    statement(ctx, `SELECT a.category, count(*) AS count FROM assets a JOIN users u ON ${activeActor}
      WHERE ${visibleAsset} GROUP BY a.category ORDER BY count DESC, a.category`, ctx.actor.id),
  ]);
  return json({ counts: counts.results[0], byCategory: categories.results, expiry:await expiryInbox(ctx) });
}

export async function assetSuggest(ctx: Context, url: URL) {
  const term = field(url.searchParams.get('q') ?? '', '検索語', 80, 0);
  if (url.searchParams.get('assignable') === '1') {
    if (ctx.actor.role !== 'admin') return forbidden();
    const matches = await rows(statement(ctx, `SELECT a.id,a.asset_tag,a.name,a.status,a.version,g.name AS group_name
      FROM assets a JOIN support_groups g ON g.id = a.group_id AND g.active = 1
      JOIN users u ON ${activeActor} AND u.role = 'admin'
      WHERE a.assigned_user_id IS NULL AND a.status <> 'retired'${unlockedAsset(ctx)}
        AND (? = '' OR instr(lower(a.name), lower(?)) > 0 OR instr(lower(a.asset_tag), lower(?)) > 0
          OR instr(lower(coalesce(a.serial_number, '')), lower(?)) > 0)
      ORDER BY a.updated_at DESC, a.asset_tag LIMIT 11`, ctx.actor.id, term, term, term, term));
    return json({ assets: matches.slice(0, 10), truncated: matches.length > 10 });
  }
  const ticketId = url.searchParams.get('ticketId');
  let ticket: TicketRow | null = null;
  if (ticketId !== null) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(ticketId)) {
      return invalid('チケットIDを確認してください。');
    }
    ticket = await statement(ctx, `SELECT t.id,t.number,t.kind,t.title,t.status,t.updated_at
      FROM tickets t JOIN users u ON ${activeActor} WHERE t.id = ? AND ${visibleTicket}`,
    ctx.actor.id, ticketId).first<TicketRow>();
    if (!ticket) return missing();
  }
  if (term === '') return json({ assets: [] });
  const args: Value[] = [ctx.actor.id, term, term, term];
  if (ticketId !== null) args.push(ticketId);
  const result = await rows(statement(ctx, `SELECT a.id,a.asset_tag,a.name,a.status,g.name AS group_name
    ${assetJoins}
    WHERE ${visibleAsset}
    AND (instr(lower(a.name), lower(?)) > 0 OR instr(lower(a.asset_tag), lower(?)) > 0
      OR instr(lower(coalesce(a.serial_number, '')), lower(?)) > 0)
    ${ticketId !== null ? `AND NOT EXISTS (SELECT 1 FROM asset_tickets link
      WHERE link.asset_id = a.id AND link.ticket_id = ?)` : ''}
    ORDER BY a.updated_at DESC, a.asset_tag LIMIT 11`, ...args));
  return json({ assets: result.slice(0, 10) });
}

export async function assetOptions(ctx: Context, url: URL) {
  if (ctx.actor.role === 'requester') return forbidden();
  const term = field(url.searchParams.get('q') ?? '', '検索語', 80, 0);
  const groupQuery = ctx.actor.role === 'admin'
    ? `SELECT g.id,g.name FROM support_groups g JOIN users u ON ${activeActor}
      WHERE g.active = 1 ORDER BY g.name`
    : `SELECT g.id,g.name FROM support_groups g JOIN memberships m ON m.group_id = g.id
      JOIN users u ON ${activeActor} AND m.user_id = u.id
      WHERE g.active = 1 ORDER BY g.name`;
  const [groups, users] = await ctx.db.batch([
    statement(ctx, groupQuery, ctx.actor.id),
    statement(ctx, `SELECT id,name,department,role FROM users WHERE active = 1
      AND (? = '' OR instr(lower(name), lower(?)) > 0 OR instr(lower(id), lower(?)) > 0)
      ORDER BY name LIMIT 51`, term, term, term),
  ]);
  return json({
    groups: groups.results,
    users: users.results.slice(0, 50),
    categories: assetCategories,
    ...(ctx.company ? { equipmentLedger: true } : {}),
    statuses: assetStatuses,
    mappingFields: importFields.map((key) => ({ key, label: importLabels[key], required: key === 'assetTag' || key === 'name' })),
  });
}

export async function assetRead(ctx: Context, id: string) {
  const asset = await assetFor(ctx, id);
  if (!asset) return missing();
  const [history, tickets] = await ctx.db.batch<CombinedHistoryRow | LinkRow>([
    statement(ctx, assetHistorySql, ctx.actor.id, id,
      ctx.actor.id, id, id,
      ctx.actor.id, id, id,
      ctx.actor.id, id),
    statement(ctx, `SELECT t.id,t.number,t.kind,t.title,t.status,t.updated_at,link.linked_at,
      requester.name AS requester
      FROM asset_tickets link JOIN assets a ON a.id = link.asset_id
      JOIN tickets t ON t.id = link.ticket_id JOIN users u ON ${activeActor}
      JOIN users requester ON requester.id = t.requester_id
      WHERE a.id = ? AND ${visibleAsset} AND ${visibleTicket}
      ORDER BY link.linked_at DESC, t.number DESC LIMIT 100`, ctx.actor.id, id),
  ]);
  return json({
    asset: { ...asset, can_manage: Boolean(asset.can_manage),
      ...(ctx.company && asset.can_manage ? {companyContracts:true,
        lifecycle:asset.equipment_kind ? await lifecycleDetail(ctx,id) : undefined} : {}) },
    history: history.results.filter((entry): entry is CombinedHistoryRow => 'native_detail' in entry)
      .map(historyItem),
    tickets: tickets.results.filter((entry): entry is LinkRow => 'linked_at' in entry),
  });
}

interface AssetInput {
  assetTag: string;
  name: string;
  category: AssetCategory;
  status: AssetStatus;
  groupId: string;
  assignedUserId: string | null;
  serialNumber: string | null;
  location: string | null;
  notes: string | null;
  os: string | null;
  osVersion: string | null;
  warrantyEnd: string | null;
  criticality: AssetCriticality | null;
  businessOwnerId: string | null;
}

const attributeFields = ['os', 'osVersion', 'warrantyEnd', 'criticality', 'businessOwnerId'] as const;
type AttributeField = typeof attributeFields[number];
type AssetAttributes = Pick<AssetInput, AttributeField>;

function applicableFields(category: AssetCategory): AttributeField[] {
  if (category === 'device') return ['os', 'osVersion', 'warrantyEnd'];
  if (category === 'service') return ['criticality', 'businessOwnerId'];
  return [];
}

function checkAllowed(category: AssetCategory, attributes: Partial<AssetAttributes>) {
  const allowed = applicableFields(category);
  for (const key of attributeFields) {
    const value = attributes[key];
    if (value !== undefined && value !== null && !allowed.includes(key)) {
      invalid('このカテゴリでは指定できない属性があります。');
    }
  }
}

function emptyAttributes(): AssetAttributes {
  return {
    os: null, osVersion: null, warrantyEnd: null, criticality: null, businessOwnerId: null,
  };
}

function attributeInput(body: Record<string, unknown>): AssetAttributes {
  return {
    os: optionalText(body.os, 'OS', 120),
    osVersion: optionalText(body.osVersion, 'OSバージョン', 120),
    warrantyEnd: optionalDate(body.warrantyEnd, '保証期限'),
    criticality: optionalCriticality(body.criticality),
    businessOwnerId: nullableId(body.businessOwnerId, '業務責任者'),
  };
}

function inputFor(body: Record<string, unknown>, includeDefaults: boolean): AssetInput {
  const category = includeDefaults && body.category === undefined
    ? 'other' : choice(body.category, assetCategories);
  return {
    assetTag: assetTag(body.assetTag),
    name: text(body.name, '名称', 140),
    category,
    status: includeDefaults && body.status === undefined ? 'in_stock' : choice(body.status, assetStatuses),
    groupId: text(body.groupId, '担当グループ', 80),
    assignedUserId: nullableId(body.assignedUserId, '利用者'),
    serialNumber: optionalText(body.serialNumber, 'シリアル番号', 120),
    location: optionalText(body.location, '設置場所', 200),
    notes: optionalText(body.notes, '備考', 2000),
    ...attributeInput(body),
  };
}

const updateFields = ['name', 'category', 'status', 'groupId', 'assignedUserId',
  'serialNumber', 'location', 'notes', ...attributeFields] as const;
type UpdateField = typeof updateFields[number];
type UpdatePatch = Partial<Pick<AssetInput, UpdateField>>;

// PATCH keeps omitted fields, while an explicit null/empty string clears an
// optional value. The fingerprint is built from this normalized patch, not
// from the current row, so a retry remains stable after later edits.
function updatePatch(body: Record<string, unknown>): UpdatePatch {
  const patch: UpdatePatch = {};
  if (body.name !== undefined) patch.name = text(body.name, '名称', 140);
  if (body.category !== undefined) patch.category = choice(body.category, assetCategories);
  if (body.status !== undefined) patch.status = choice(body.status, assetStatuses);
  if (body.groupId !== undefined) patch.groupId = text(body.groupId, '担当グループ', 80);
  if (body.assignedUserId !== undefined) patch.assignedUserId = nullableId(body.assignedUserId, '利用者');
  if (body.serialNumber !== undefined) patch.serialNumber = optionalText(body.serialNumber, 'シリアル番号', 120);
  if (body.location !== undefined) patch.location = optionalText(body.location, '設置場所', 200);
  if (body.notes !== undefined) patch.notes = optionalText(body.notes, '備考', 2000);
  if (body.os !== undefined) patch.os = optionalText(body.os, 'OS', 120);
  if (body.osVersion !== undefined) patch.osVersion = optionalText(body.osVersion, 'OSバージョン', 120);
  if (body.warrantyEnd !== undefined) patch.warrantyEnd = optionalDate(body.warrantyEnd, '保証期限');
  if (body.criticality !== undefined) patch.criticality = optionalCriticality(body.criticality);
  if (body.businessOwnerId !== undefined) {
    patch.businessOwnerId = nullableId(body.businessOwnerId, '業務責任者');
  }
  return patch;
}

function mergePatch(current: AssetRow, patch: UpdatePatch): AssetInput {
  return {
    assetTag: current.asset_tag,
    name: patch.name === undefined ? current.name : patch.name,
    category: patch.category === undefined ? current.category : patch.category,
    status: patch.status === undefined ? current.status : patch.status,
    groupId: patch.groupId === undefined ? current.group_id : patch.groupId,
    assignedUserId: patch.assignedUserId === undefined
      ? current.assigned_user_id : patch.assignedUserId,
    serialNumber: patch.serialNumber === undefined
      ? current.serial_number : patch.serialNumber,
    location: patch.location === undefined ? current.location : patch.location,
    notes: patch.notes === undefined ? current.notes : patch.notes,
    os: patch.os === undefined ? current.os : patch.os,
    osVersion: patch.osVersion === undefined ? current.os_version : patch.osVersion,
    warrantyEnd: patch.warrantyEnd === undefined ? current.warranty_end : patch.warrantyEnd,
    criticality: patch.criticality === undefined ? current.criticality : patch.criticality,
    businessOwnerId: patch.businessOwnerId === undefined
      ? current.business_owner_id : patch.businessOwnerId,
  };
}

function mergeUpdate(current: AssetRow, patch: UpdatePatch): AssetInput {
  const newCategory = patch.category === undefined ? current.category : patch.category;
  checkAllowed(newCategory, patch);
  const input = mergePatch(current, patch);
  if (current.category !== newCategory) {
    const allowed = applicableFields(newCategory);
    for (const key of attributeFields) {
      if (!allowed.includes(key)) input[key] = null;
    }
  }
  return input;
}

// Audit detail keeps values only for fixed choices, IDs and dates. Other
// changed fields retain only their name through {changed:true}.
const auditAssetChoiceFields = new Set([
  'category', 'status', 'groupId', 'assignedUserId', 'criticality',
  'businessOwnerId', 'warrantyEnd',
]);
function auditAssetChanges(changes: Record<string, { from: unknown; to: unknown }>) {
  const audit: Record<string, unknown> = {};
  for (const [key, change] of Object.entries(changes)) {
    audit[key] = auditAssetChoiceFields.has(key) ? change : { changed: true };
  }
  return audit;
}

function changesFor(current: AssetRow, input: AssetInput) {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const before: Record<string, unknown> = {
    name: current.name,
    category: current.category,
    status: current.status,
    groupId: current.group_id,
    assignedUserId: current.assigned_user_id,
    serialNumber: current.serial_number,
    location: current.location,
    notes: current.notes,
    os: current.os,
    osVersion: current.os_version,
    warrantyEnd: current.warranty_end,
    criticality: current.criticality,
    businessOwnerId: current.business_owner_id,
  };
  for (const key of updateFields) {
    if (before[key] !== input[key]) changes[key] = { from: before[key], to: input[key] };
  }
  return changes;
}

interface OperationReceipt {
  operation_id: string;
  target_id: string;
  request_hash: string;
  detail: string;
}

async function operationHash(action: string, input: unknown) {
  return digest(JSON.stringify([action, input]));
}

async function receiptFor(ctx: Context, action: string) {
  const operation = ctx.request.headers.get('idempotency-key');
  if (!operation || !uuid.test(operation)) return null;
  return statement(ctx, `SELECT operation_id,target_id,request_hash,detail FROM operations
    WHERE actor_id = ? AND operation_id = ? AND action = ?`,
  ctx.actor.id, operation, action).first<OperationReceipt>();
}

function receiptDetail(receipt: OperationReceipt) {
  try {
    const parsed: unknown = JSON.parse(receipt.detail);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function receiptVersion(detail: Record<string, unknown>) {
  const version = detail.version;
  return typeof version === 'number' && Number.isSafeInteger(version) && version > 0
    ? version : null;
}

function receiptChanges(detail: Record<string, unknown>) {
  let value: unknown = detail.changes;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, { from?: unknown; to?: unknown }>;
}

// Receipts written before the PATCH fingerprint was made state-independent
// stored a hash of the merged full row. Recreate that hash when the untouched
// fields still match, then accept the older receipt when its recorded change
// set exactly covers the retried patch. Later versions are never reverted.
async function legacyUpdateVersion(
  current: AssetRow, version: number, patch: UpdatePatch, receipt: OperationReceipt,
) {
  if (attributeFields.some((key) => patch[key] !== undefined)) return null;
  const detail = receiptDetail(receipt);
  const merged = mergePatch(current, patch);
  const legacyInput = [current.id, version, merged.name, merged.category, merged.status,
    merged.groupId, merged.assignedUserId, merged.serialNumber, merged.location, merged.notes];
  if (receipt.request_hash === await operationHash('asset.update', legacyInput)) {
    return receiptVersion(detail);
  }
  const resultVersion = receiptVersion(detail);
  if (resultVersion === null) return null;
  const changes = receiptChanges(detail);
  const acceptedVersion = Object.keys(changes).length ? resultVersion - 1 : resultVersion;
  if (version !== acceptedVersion) return null;
  for (const key of updateFields) {
    if (patch[key] === undefined) continue;
    const change = changes[key];
    if (!change || !('to' in change) || change.to !== patch[key]) return null;
  }
  return resultVersion;
}

async function priorOperation(ctx: Context, action: string) {
  const key = ctx.request.headers.get('idempotency-key');
  if (!key || !uuid.test(key)) return null;
  return statement(ctx, `SELECT event_id FROM operations
    WHERE actor_id = ? AND operation_id = ? AND action = ?`, ctx.actor.id, key, action)
    .first<{ event_id: string }>();
}

function historyStatement(ctx: Context, event: string, now: string, assetId: string, kind: string,
  detail: unknown, fromStatus: AssetStatus | null = null, toStatus: AssetStatus | null = null,
  fromUser: string | null = null, toUser: string | null = null) {
  return statement(ctx, `INSERT INTO asset_history
    (id,asset_id,kind,actor_id,event_id,from_status,to_status,from_user_id,to_user_id,detail,occurred_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
  crypto.randomUUID(), assetId, kind, ctx.actor.id, event, fromStatus, toStatus, fromUser, toUser,
  JSON.stringify(detail), now, event);
}

export async function assetCreate(ctx: Context) {
  if (ctx.actor.role === 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['assetTag', 'name', 'category', 'status', 'groupId',
    'assignedUserId', 'serialNumber', 'location', 'notes', ...attributeFields, ...(ctx.company ? ['equipment'] : [])]);
  const equipment = equipmentInput(body.equipment);
  const input = inputFor(body, true);
  if (ctx.company && input.category==='device' && input.status==='retired') invalid('機器の廃棄には証明書が必要です。');
  checkAllowed(input.category, input);
  if (equipment && (input.category !== 'device' || !input.location)) {
    return invalid('機器台帳には分類「端末」と設置場所が必要です。');
  }
  if (!await allowedGroup(ctx, input.groupId)) return forbidden();
  if (input.assignedUserId && !await activeUser(ctx, input.assignedUserId)) {
    return invalid('有効な利用者を選択してください。');
  }
  if (input.businessOwnerId && !await activeUser(ctx, input.businessOwnerId)) {
    return invalid('有効な業務責任者を選択してください。');
  }
  const attributesSupplied = attributeFields.some((key) => body[key] !== undefined);
  const createInput = [input.assetTag, input.name, input.category, input.status, input.groupId,
    input.assignedUserId, input.serialNumber, input.location, input.notes];
  if (attributesSupplied) {
    createInput.push(...attributeFields.map((key) => input[key]));
  }
  if (equipment) createInput.push(JSON.stringify(equipment));
  // The duplicate check belongs in the commit gate, not a separate read: a
  // retry of the same operation must reach the receipt lookup instead of
  // failing on the row created by the first attempt.
  const id = crypto.randomUUID();
  const result = await commit(ctx, {
    action: 'asset.create', target: id,
    input: createInput,
    gate: `SELECT 1 FROM users u WHERE ${activeActor}
      AND (u.role = 'admin' OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = ?))
      AND EXISTS (SELECT 1 FROM support_groups g WHERE g.id = ? AND g.active = 1)
      AND NOT EXISTS (SELECT 1 FROM assets existing WHERE lower(existing.asset_tag) = lower(?))
      AND (? IS NULL OR EXISTS (SELECT 1 FROM users assignee WHERE assignee.id = ? AND assignee.active = 1))
      AND (? IS NULL OR EXISTS (SELECT 1 FROM users owner WHERE owner.id = ? AND owner.active = 1))`,
    gateArgs: [ctx.actor.id, input.groupId, input.groupId, input.assetTag,
      input.assignedUserId, input.assignedUserId,
      input.businessOwnerId, input.businessOwnerId],
    detail: `json_object('status',?,'group',?,'assignee',?${equipment ? ",'equipment',json_object('kind',?)" : ''})`,
    detailArgs: [input.status, input.groupId, input.assignedUserId,
      ...(equipment ? [equipment.kind] : [])],
    write: (event, now) => [
      statement(ctx, `INSERT INTO assets
        (id,asset_tag,name,category,status,group_id,assigned_user_id,serial_number,location,notes,
          os,os_version,warranty_end,criticality,business_owner_id,created_at,updated_at)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
      id, input.assetTag, input.name, input.category, input.status, input.groupId,
      input.assignedUserId, input.serialNumber, input.location, input.notes,
      input.os, input.osVersion, input.warrantyEnd, input.criticality, input.businessOwnerId,
      now, now, event),
      ...saveEquipment(ctx,id,event,equipment),
      historyStatement(ctx, event, now, id, 'created', { source: 'manual' }),
    ],
  });
  return json(result, result.replay ? 200 : 201);
}

// PATCH and CSV share the same rules, including devices that have not yet
// been enrolled in the equipment ledger. Both writes check the read version.
function deviceEditError(current: AssetRow, category: string, status: string) {
  if (current.category !== 'device' && !current.former_device) return null;
  if (current.former_device && category !== 'device') return '過去に端末として登録された資産です。分類を端末に戻してください。';
  if (category !== 'device') return '端末は他の分類に変更できません。';
  if (current.status === 'retired' && status !== current.status) return '廃止済みの端末は再利用できません。';
  if ((current.status === 'in_use' && status !== 'in_use') ||
      (current.status === 'maintenance' && status !== 'maintenance')) {
    return '端末の返却・点検は資産詳細から記録してください。未登録端末は先に機器台帳を補完してください。';
  }
  return null;
}

export async function assetUpdate(ctx: Context, id: string) {
  const current = await assetFor(ctx, id, true);
  if (!current) return missing();
  // Replays are authorized again. Losing the group membership (or the
  // session/authz version) must not expose an old receipt.
  if (!current.can_manage) return forbidden();
  const body = await jsonInput(ctx.request, ['version', 'name', 'category', 'status', 'groupId',
    'assignedUserId', 'serialNumber', 'location', 'notes', ...attributeFields, ...(ctx.company ? ['equipment'] : [])]);
  const equipment = equipmentInput(body.equipment);
  const version = integer(body.version, 1, 2_147_483_647);
  const patch = updatePatch(body);
  const fingerprint = [id, version, patch, ...(equipment ? [equipment] : [])];
  const hash = await operationHash('asset.update', fingerprint);
  const receipt = await receiptFor(ctx, 'asset.update');
  if (receipt) {
    if (receipt.target_id !== id) return conflict();
    if (receipt.request_hash === hash) {
      const detail = receiptDetail(receipt);
      return json({
        operationId: receipt.operation_id,
        targetId: receipt.target_id,
        replay: true,
        version: receiptVersion(detail) ?? current.version,
      });
    }
    // Receipts created with the stable patch fingerprint must reject every
    // different body, including one that only omits a field from the original
    // patch. Only older receipts go through the merged-row compatibility path.
    if (equipment || receiptDetail(receipt).fingerprint === 'patch-v1') return conflict();
    const legacyVersion = await legacyUpdateVersion(current, version, patch, receipt);
    if (legacyVersion !== null) {
      return json({
        operationId: receipt.operation_id,
        targetId: receipt.target_id,
        replay: true,
        version: legacyVersion,
      });
    }
    return conflict();
  }
  const input = mergeUpdate(current, patch);
  if (ctx.company && (input.category==='device' || current.category==='device') && input.status==='retired')
    invalid('資産詳細で消去・廃棄証明書を確認してください。');
  const transitionError = ctx.company && deviceEditError(current, input.category, input.status);
  if (transitionError) throw new HttpError(409, 'DEVICE_TRANSITION', transitionError);
  if ((equipment || current.equipment_kind) && (input.category !== 'device' || !input.location)) {
    return invalid('機器台帳には分類「端末」と設置場所が必要です。');
  }
  const ownerChanged = input.businessOwnerId !== current.business_owner_id;
  if (!await allowedGroup(ctx, input.groupId)) return forbidden();
  if (input.assignedUserId && !await activeUser(ctx, input.assignedUserId)) {
    return invalid('有効な利用者を選択してください。');
  }
  if (ownerChanged && input.businessOwnerId && !await activeUser(ctx, input.businessOwnerId)) {
    return invalid('有効な業務責任者を選択してください。');
  }
  const changes = changesFor(current, input);
  if (equipment) {
    const before = current.equipment_kind ? {
      kind: current.equipment_kind, product: current.product, department: current.asset_department,
    } : null;
    if (!before || equipment.kind !== before.kind || equipment.product !== before.product ||
        equipment.department !== before.department) changes.equipment = { from: before, to: equipment };
  }
  const changed = Object.keys(changes).length > 0;
  const nextVersion = changed ? current.version + 1 : current.version;
  const result = await commit(ctx, {
    action: 'asset.update', target: id,
    input: fingerprint,
    gate: `SELECT 1 FROM assets a JOIN users u ON ${activeActor}
      WHERE a.id = ? AND a.version = ? AND ${manageAsset}${unlockedAsset(ctx)}
      AND (u.role = 'admin' OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = ?))
      AND EXISTS (SELECT 1 FROM support_groups g WHERE g.id = ? AND g.active = 1)
      AND (? IS NULL OR EXISTS (SELECT 1 FROM users assignee WHERE assignee.id = ? AND assignee.active = 1))
      AND (? = 0 OR ? IS NULL OR EXISTS (
        SELECT 1 FROM users owner WHERE owner.id = ? AND owner.active = 1))`,
    gateArgs: [ctx.actor.id, id, version, input.groupId, input.groupId,
      input.assignedUserId, input.assignedUserId,
      ownerChanged ? 1 : 0, input.businessOwnerId, input.businessOwnerId],
    detail: "json_object('version',?,'changes',json(?),'fingerprint','patch-v1')",
    detailArgs: [nextVersion, JSON.stringify(auditAssetChanges(changes))],
    write: (event, now) => {
      if (!changed) return [];
      const writes = [statement(ctx, `UPDATE assets SET name = ?, category = ?, status = ?, group_id = ?,
        assigned_user_id = ?, serial_number = ?, location = ?, notes = ?,
        os = ?, os_version = ?, warranty_end = ?, criticality = ?, business_owner_id = ?,
        updated_at = ?, version = version + 1 WHERE id = ? AND version = ? AND ${committed}`,
      input.name, input.category, input.status, input.groupId, input.assignedUserId,
      input.serialNumber, input.location, input.notes,
      input.os, input.osVersion, input.warrantyEnd, input.criticality, input.businessOwnerId,
      now, id, version, event)];
      if (changes.equipment) writes.push(...saveEquipment(ctx,id,event,equipment));
      const changedStatus = changes.status ? { from: current.status, to: input.status } : null;
      const changedUser = changes.assignedUserId
        ? { from: current.assigned_user_id, to: input.assignedUserId } : null;
      const other = Object.keys(changes).filter((key) => key !== 'status' && key !== 'assignedUserId');
      if (changedStatus) {
        writes.push(historyStatement(ctx, event, now, id, 'status',
          changedStatus, current.status, input.status, null, null));
      }
      if (changedUser) {
        writes.push(historyStatement(ctx, event, now, id, 'assigned',
          changedUser, null, null, current.assigned_user_id, input.assignedUserId));
      }
      if (other.length) {
        writes.push(historyStatement(ctx, event, now, id, 'updated', { fields: other }));
      }
      return writes;
    },
  });
  let responseVersion = nextVersion;
  if (result.replay) {
    const stored = await receiptFor(ctx, 'asset.update');
    const detail = stored ? receiptDetail(stored) : {};
    responseVersion = receiptVersion(detail) ?? nextVersion;
  }
  return json({ ...result, version: responseVersion });
}

export async function assetAssign(ctx: Context, id: string) {
  const current = await assetFor(ctx, id);
  if (!current) return missing();
  if (!current.can_manage) return forbidden();
  const body = await jsonInput(ctx.request, ['version', 'userId']);
  const version = integer(body.version, 1, 2_147_483_647);
  const userId = nullableId(body.userId, '利用者');
  const fingerprint = [id, version, userId];
  const hash = await operationHash('asset.assign', fingerprint);
  const receipt = await receiptFor(ctx, 'asset.assign');
  if (receipt) {
    if (receipt.target_id !== id) return conflict();
    if (receipt.request_hash === hash) {
      const detail = receiptDetail(receipt);
      return json({
        operationId: receipt.operation_id,
        targetId: receipt.target_id,
        replay: true,
        version: receiptVersion(detail) ?? version + 1,
        changed: true,
      });
    }
    return conflict();
  }
  if (userId === current.assigned_user_id && version === current.version) {
    return json({ targetId: id, version: current.version, changed: false });
  }
  if (userId && !await activeUser(ctx, userId)) return invalid('有効な利用者を選択してください。');
  if (!await allowedGroup(ctx, current.group_id)) return forbidden();
  const nextVersion = version + 1;
  const result = await commit(ctx, {
    action: 'asset.assign', target: id, input: fingerprint,
    gate: `SELECT 1 FROM assets a JOIN users u ON ${activeActor}
      WHERE a.id = ? AND a.version = ? AND ${manageAsset}${unlockedAsset(ctx)}
      AND EXISTS (SELECT 1 FROM support_groups g WHERE g.id = a.group_id AND g.active = 1)
      AND (? IS NULL OR EXISTS (SELECT 1 FROM users assignee WHERE assignee.id = ? AND assignee.active = 1))`,
    gateArgs: [ctx.actor.id, id, version, userId, userId],
    detail: "json_object('from',?,'to',?,'version',?)",
    detailArgs: [current.assigned_user_id, userId, nextVersion],
    write: (event, now) => [
      statement(ctx, `UPDATE assets SET assigned_user_id = ?, updated_at = ?, version = version + 1
        WHERE id = ? AND version = ? AND ${committed}`, userId, now, id, version, event),
      historyStatement(ctx, event, now, id, 'assigned', { from: current.assigned_user_id, to: userId },
        null, null, current.assigned_user_id, userId),
    ],
  });
  let responseVersion = nextVersion;
  if (result.replay) {
    const stored = await receiptFor(ctx, 'asset.assign');
    const detail = stored ? receiptDetail(stored) : {};
    responseVersion = receiptVersion(detail) ?? nextVersion;
  }
  return json({ ...result, version: responseVersion, changed: true });
}

export async function assetLinkTicket(ctx: Context, id: string) {
  const asset = await assetFor(ctx, id);
  if (!asset) return missing();
  if (!asset.can_manage) return forbidden();
  const body = await jsonInput(ctx.request, ['ticketId']);
  const ticketId = field(body.ticketId, 'チケット', 36);
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(ticketId)) {
    return invalid('チケットIDを確認してください。');
  }
  const ticket = await statement(ctx, `SELECT t.id,t.number,t.kind,t.title,t.status,t.updated_at
    FROM tickets t JOIN users u ON ${activeActor} WHERE t.id = ? AND ${visibleTicket}`,
  ctx.actor.id, ticketId).first<TicketRow>();
  if (!ticket) return missing();
  const result = await commit(ctx, {
    action: 'asset.ticket_link', target: id, input: [id, ticketId],
    gate: `SELECT 1 FROM assets a JOIN users u ON ${activeActor} JOIN tickets t ON t.id = ?
      WHERE a.id = ? AND ${manageAsset} AND ${visibleTicket}
      AND NOT EXISTS (SELECT 1 FROM asset_tickets link WHERE link.asset_id = a.id AND link.ticket_id = t.id)`,
    gateArgs: [ctx.actor.id, ticketId, id],
    detail: "json_object('ticketId',?,'ticketNumber',?)",
    detailArgs: [ticketId, ticket.number],
    write: (event, now) => [
      statement(ctx, `INSERT INTO asset_tickets (asset_id,ticket_id,linked_by,linked_at)
        SELECT ?,?,?,? WHERE ${committed}`, id, ticketId, ctx.actor.id, now, event),
      historyStatement(ctx, event, now, id, 'ticket_link',
        { ticketId, number: ticket.number, kind: ticket.kind, title: ticket.title }),
    ],
  });
  return json({ ...result, linked: true }, result.replay ? 200 : 201);
}

export async function assetUnlinkTicket(ctx: Context, id: string) {
  const asset = await assetFor(ctx, id);
  if (!asset) return missing();
  if (!asset.can_manage) return forbidden();
  const body = await jsonInput(ctx.request, ['ticketId']);
  const ticketId = field(body.ticketId, 'チケット', 36);
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(ticketId)) {
    return invalid('チケットIDを確認してください。');
  }
  const linked = await statement(ctx, 'SELECT 1 FROM asset_tickets WHERE asset_id = ? AND ticket_id = ?', id, ticketId).first();
  // A retry of a successful unlink must still reach the receipt lookup, while
  // an unrelated request for a link that does not exist stays a 404.
  if (!linked && !await priorOperation(ctx, 'asset.ticket_unlink')) return missing();
  const result = await commit(ctx, {
    action: 'asset.ticket_unlink', target: id, input: [id, ticketId],
    gate: `SELECT 1 FROM assets a JOIN users u ON ${activeActor}
      WHERE a.id = ? AND ${manageAsset}
      AND EXISTS (SELECT 1 FROM asset_tickets link WHERE link.asset_id = a.id AND link.ticket_id = ?)`,
    gateArgs: [ctx.actor.id, id, ticketId],
    detail: "json_object('ticketId',?)", detailArgs: [ticketId],
    write: (event, now) => [
      statement(ctx, `DELETE FROM asset_tickets WHERE asset_id = ? AND ticket_id = ? AND ${committed}`,
        id, ticketId, event),
      historyStatement(ctx, event, now, id, 'ticket_unlink', { ticketId }),
    ],
  });
  return json({ ...result, linked: false });
}

export async function ticketAssets(ctx: Context, ticketId: string) {
  const ticket = await statement(ctx, `SELECT t.id,t.number,t.kind,t.title,t.status,t.updated_at
    FROM tickets t JOIN users u ON ${activeActor} WHERE t.id = ? AND ${visibleTicket}`,
  ctx.actor.id, ticketId).first<TicketRow>();
  if (!ticket) return missing();
  const assets = await rows(statement(ctx, `SELECT a.id,a.asset_tag,a.name,a.category,a.status,
    g.name AS group_name,assigned.name AS assignee,a.updated_at,link.linked_at
    FROM tickets t JOIN users u ON ${activeActor} JOIN asset_tickets link ON link.ticket_id = t.id
    JOIN assets a ON a.id = link.asset_id JOIN support_groups g ON g.id = a.group_id
    LEFT JOIN users assigned ON assigned.id = a.assigned_user_id
    WHERE t.id = ? AND ${visibleTicket} AND ${visibleAsset}
    ORDER BY link.linked_at DESC, a.asset_tag LIMIT 101`, ctx.actor.id, ticketId));
  return json({ ticket, assets: assets.slice(0, 100) });
}

// --- CSV import -----------------------------------------------------------

interface ParsedRow {
  line: number;
  values: string[];
  assetTag: string;
  name: string;
  category: AssetCategory;
  status: AssetStatus;
  groupCell: string;
  assigneeCell: string;
  serialNumber: string | null;
  location: string | null;
  notes: string | null;
  os: string | null;
  osVersion: string | null;
  warrantyEnd: string | null;
  criticality: AssetCriticality | null;
  businessOwnerId: string | null;
  errors: { field: string; message: string }[];
  action: 'create' | 'update' | 'unchanged' | 'invalid';
  assetId: string | null;
  groupId: string | null;
  assignedUserId: string | null;
  beforeStatus: AssetStatus | null;
  beforeAssignedUserId: string | null;
  beforeVersion: number | null;
  changes: { field: string; from: unknown; to: unknown }[];
}

interface PreparedImport {
  rows: ParsedRow[];
  writeRows: ParsedRow[];
  mapping: Partial<Record<ImportField, number>>;
  header: string[] | null;
  summary: { total: number; valid: number; invalid: number; create: number; update: number; unchanged: number };
  deniedTargets: AuditTarget[];
  denied: boolean;
}

const groupDeniedMessage = '担当グループは、有効で自分が管理できるグループを指定してください。';

export function parseCsv(source: string) {
  // Spreadsheet exports often start with a UTF-8 BOM; it is not part of the
  // first header or asset tag.
  const input = source.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          value += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        value += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(value);
      value = '';
    } else if (char === '\n') {
      row.push(value);
      rows.push(row);
      row = [];
      value = '';
    } else if (char !== '\r') {
      value += char;
    }
  }
  if (quoted) return invalid('CSV の引用符が閉じられていません。');
  if (value.length > 0 || row.length > 0) {
    row.push(value);
    rows.push(row);
  }
  return rows.filter((entry) => entry.some((cell) => cell.trim() !== ''));
}

function parseMapping(value: unknown): Partial<Record<ImportField, number>> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) return invalid('列対応を確認してください。');
  const mapping: Partial<Record<ImportField, number>> = {};
  const used = new Set<number>();
  for (const [key, raw] of Object.entries(value)) {
    if (!importFields.includes(key as ImportField)) return invalid('列対応の項目を確認してください。');
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0 || raw > 99) {
      return invalid('列番号を確認してください。');
    }
    if (used.has(raw)) return invalid('同じ列を複数の項目に対応付けないでください。');
    used.add(raw);
    mapping[key as ImportField] = raw;
  }
  return mapping;
}

function normalizeHeader(value: string) {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

function cellAt(values: string[], mapping: Partial<Record<ImportField, number>>, key: ImportField) {
  const index = mapping[key];
  return index === undefined ? undefined : (values[index] ?? '').trim();
}

function parseStatus(value: string, errors: ParsedRow['errors']): AssetStatus {
  if (value === '') return 'in_stock';
  const status = statusAliases[value.toLowerCase()] ?? statusAliases[value];
  if (!status) errors.push({ field: 'status', message: '状態を確認してください。' });
  return status ?? 'in_stock';
}

function parseCategory(value: string, errors: ParsedRow['errors']): AssetCategory {
  if (value === '') return 'other';
  const category = categoryAliases[value.toLowerCase()] ?? categoryAliases[value];
  if (!category) errors.push({ field: 'category', message: '分類を確認してください。' });
  return category ?? 'other';
}

async function prepareImport(ctx: Context, body: Record<string, unknown>): Promise<PreparedImport> {
  const csv = body.csv;
  if (typeof csv !== 'string') return invalid('CSV を入力してください。');
  if (csv.length > 40_000) return invalid('CSV は 40,000 文字以内にしてください。');
  if (csv.includes('\0')) return invalid('CSV に使用できない文字が含まれています。');
  if (body.hasHeader !== undefined && typeof body.hasHeader !== 'boolean') {
    return invalid('見出し行の指定を確認してください。');
  }
  const hasHeader = body.hasHeader === true;
  let mapping = parseMapping(body.mapping);
  let defaultGroupId: string | null = null;
  if (body.defaultGroupId !== undefined && body.defaultGroupId !== null && body.defaultGroupId !== '') {
    defaultGroupId = text(body.defaultGroupId, '既定の担当グループ', 80);
  }

  const csvRows = parseCsv(csv);
  if (csvRows.length === 0) return invalid('CSV にデータ行がありません。');
  const header = hasHeader ? csvRows[0].map((cell) => cell.trim()) : null;
  const dataRows = hasHeader ? csvRows.slice(1) : csvRows;
  if (dataRows.length === 0) return invalid('CSV にデータ行がありません。');
  if (dataRows.length > 500) return invalid('CSV は最大 500 行まで取り込めます。');

  if (header) {
    const auto: Partial<Record<ImportField, number>> = {};
    header.forEach((value, index) => {
      const key = headerAliases[normalizeHeader(value)];
      if (key && auto[key] === undefined) auto[key] = index;
    });
    mapping = { ...auto, ...mapping };
  } else if (Object.keys(mapping).length === 0) {
    mapping = { assetTag: 0, name: 1 };
  }
  if (mapping.assetTag === undefined || mapping.name === undefined) {
    return invalid('資産IDと名称の列を対応付けてください。');
  }

  const parsed: ParsedRow[] = dataRows.map((values, index) => {
    const errors: ParsedRow['errors'] = [];
    const tag = cellAt(values, mapping, 'assetTag') ?? '';
    const name = cellAt(values, mapping, 'name') ?? '';
    const categoryCell = cellAt(values, mapping, 'category') ?? '';
    const statusCell = cellAt(values, mapping, 'status') ?? '';
    const serialCell = cellAt(values, mapping, 'serialNumber') ?? '';
    const locationCell = cellAt(values, mapping, 'location') ?? '';
    const notesCell = cellAt(values, mapping, 'notes') ?? '';
    if (tag === '') errors.push({ field: 'assetTag', message: '資産IDを入力してください。' });
    else if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(tag)) {
      errors.push({ field: 'assetTag', message: '資産IDの形式を確認してください。' });
    }
    if (name === '') errors.push({ field: 'name', message: '名称を入力してください。' });
    else if (name.length > 140) errors.push({ field: 'name', message: '名称は 140 文字以内にしてください。' });
    if (serialCell.length > 120) errors.push({ field: 'serialNumber', message: 'シリアル番号は 120 文字以内にしてください。' });
    if (locationCell.length > 200) errors.push({ field: 'location', message: '設置場所は 200 文字以内にしてください。' });
    if (notesCell.length > 2000) errors.push({ field: 'notes', message: '備考は 2000 文字以内にしてください。' });
    return {
      line: index + (hasHeader ? 2 : 1),
      values,
      assetTag: tag,
      name,
      category: parseCategory(categoryCell, errors),
      status: parseStatus(statusCell, errors),
      groupCell: cellAt(values, mapping, 'groupId') ?? '',
      assigneeCell: cellAt(values, mapping, 'assignedUserId') ?? '',
      serialNumber: serialCell || null,
      location: locationCell || null,
      notes: notesCell || null,
      os: null,
      osVersion: null,
      warrantyEnd: null,
      criticality: null,
      businessOwnerId: null,
      errors,
      action: 'invalid',
      assetId: null,
      groupId: null,
      assignedUserId: null,
      beforeStatus: null,
      beforeAssignedUserId: null,
      beforeVersion: null,
      changes: [],
    };
  });

  const seen = new Set<string>();
  for (const row of parsed) {
    const key = row.assetTag.toLowerCase();
    if (key === '') continue;
    if (seen.has(key)) row.errors.push({ field: 'assetTag', message: 'CSV 内で資産IDが重複しています。' });
    seen.add(key);
  }

  // Resolve only the referenced tags/users. Passing the whole CSV as JSON
  // keeps the bind count constant instead of growing with the row count.
  const tagsJson = JSON.stringify([...new Set(parsed
    .map((row) => row.assetTag.toLowerCase()).filter(Boolean))]);
  const assigneesJson = JSON.stringify([...new Set(parsed
    .map((row) => row.assigneeCell).filter(Boolean))]);
  const groupStatement = statement(ctx, 'SELECT id,name,active FROM support_groups');
  const membershipStatement = ctx.actor.role === 'admin' ? null : statement(ctx,
    'SELECT group_id FROM memberships WHERE user_id = ?', ctx.actor.id);
  const userStatement = assigneesJson === '[]' ? null : statement(ctx, `SELECT id,name,active FROM users
    WHERE id IN (SELECT value FROM json_each(?))
      OR lower(name) IN (SELECT lower(value) FROM json_each(?))`, assigneesJson, assigneesJson);
  const existingStatement = tagsJson === '[]' ? null : statement(ctx, `SELECT ${importAssetColumns}, ${manageAsset} AS can_manage${ctx.company ? formerDeviceColumn : ''}
    ${assetJoins} WHERE lower(a.asset_tag) IN (SELECT lower(value) FROM json_each(?))`,
  ctx.actor.id, tagsJson);
  const batch = [groupStatement, membershipStatement, userStatement, existingStatement]
    .filter((entry): entry is D1PreparedStatement => entry !== null);
  const results = await ctx.db.batch(batch);
  let cursor = 0;
  const groupRows = results[cursor++].results as { id: string; name: string; active: number }[];
  const groupById = new Map(groupRows.map((group) => [group.id.toLowerCase(), group]));
  const groupByName = new Map(groupRows.map((group) => [group.name.toLowerCase(), group]));
  const manageable = new Set<string>();
  if (ctx.actor.role === 'admin') {
    for (const group of groupRows) manageable.add(group.id);
  } else {
    const memberships = results[cursor++].results as { group_id: string }[];
    for (const row of memberships) manageable.add(row.group_id);
  }
  const userRows = userStatement
    ? results[cursor++].results as { id: string; name: string; active: number }[] : [];
  const existingRows = existingStatement ? results[cursor++].results as AssetRow[] : [];
  if (defaultGroupId !== null) {
    const group = groupById.get(defaultGroupId.toLowerCase());
    if (!group || !group.active || !manageable.has(group.id)) {
      return deniedTarget('既定の担当グループを確認してください。');
    }
    defaultGroupId = group.id;
  }
  const userById = new Map(userRows.map((user) => [user.id, user]));
  const userByName = new Map<string, { id: string; active: number }[]>();
  for (const user of userRows) {
    const key = user.name.toLowerCase();
    const list = userByName.get(key) ?? [];
    list.push(user);
    userByName.set(key, list);
  }
  const existing = new Map(existingRows.map((row) => [row.asset_tag.toLowerCase(), row]));
  const deniedTargets: AuditTarget[] = [];
  const seenDenied = new Set<string>();
  let denied = false;
  const deny = (field: string, id: string, kind: AuditTarget['kind']) => {
    const key = `${field}\u0000${id}`;
    if (seenDenied.has(key)) return;
    seenDenied.add(key);
    deniedTargets.push({ field, id, kind });
  };

  for (const row of parsed) {
    if (row.errors.length) {
      row.action = 'invalid';
      continue;
    }
    const current = existing.get(row.assetTag.toLowerCase());
    let desiredGroupId: string | null = null;
    if (row.groupCell) {
      desiredGroupId = (groupById.get(row.groupCell.toLowerCase())
        ?? groupByName.get(row.groupCell.toLowerCase()))?.id ?? null;
    } else if (defaultGroupId !== null) {
      desiredGroupId = defaultGroupId;
    } else if (current) {
      desiredGroupId = current.group_id;
    } else if (manageable.size === 1) {
      desiredGroupId = [...manageable][0];
    }
    const desiredGroup = desiredGroupId ? groupById.get(desiredGroupId.toLowerCase()) : null;
    if (!desiredGroup) {
      if (row.groupCell) {
        row.errors.push({ field: 'groupId', message: groupDeniedMessage });
        denied = true;
      } else {
        row.errors.push({ field: 'groupId', message: '担当グループを指定してください。' });
      }
    } else if (!desiredGroup.active || !manageable.has(desiredGroup.id)) {
      row.errors.push({ field: 'groupId', message: groupDeniedMessage });
      denied = true;
      deny('groupId', desiredGroup.id, 'support_groups');
    }
    row.groupId = desiredGroup?.id ?? null;
    if (current && !current.can_manage) {
      row.errors.push({ field: 'assetTag', message: 'この資産IDは更新できません。' });
      denied = true;
      deny('assetId', current.id, 'uuid');
    }

    if (ctx.company && (current?.category==='device' || row.category==='device') &&
        (row.status==='retired' || current?.status==='retired')) {
      row.errors.push({field:'status',message:'端末の廃棄はCSVでは実行できません。'});
    } else if (ctx.company && current?.can_manage) {
      const error = deviceEditError(current, mapping.category === undefined ? current.category : row.category,
        mapping.status === undefined ? current.status : row.status);
      if (error) row.errors.push({field:'status',message:error});
    }
    if (row.assigneeCell) {
      const byId = userById.get(row.assigneeCell);
      const byName = userByName.get(row.assigneeCell.toLowerCase()) ?? [];
      const candidates = byId ? [byId] : byName;
      if (candidates.length === 0) {
        row.errors.push({ field: 'assignedUserId', message: '利用者を確認してください。' });
      } else if (candidates.length > 1) {
        row.errors.push({ field: 'assignedUserId', message: '同じ名前の利用者が複数います。IDで指定してください。' });
      } else if (!candidates[0].active) {
        row.errors.push({ field: 'assignedUserId', message: '有効な利用者ではありません。' });
      } else {
        row.assignedUserId = candidates[0].id;
      }
    }

    if (row.errors.length) {
      row.action = 'invalid';
      continue;
    }

    if (!current) {
      row.action = 'create';
      row.assignedUserId = row.assignedUserId ?? null;
      continue;
    }

    row.assetId = current.id;
    row.beforeStatus = current.status;
    row.beforeAssignedUserId = current.assigned_user_id;
    row.beforeVersion = current.version;
    const desiredCategory = mapping.category === undefined ? current.category : row.category;
    const desiredAttributes = current.category === desiredCategory
      ? {
          os: current.os,
          osVersion: current.os_version,
          warrantyEnd: current.warranty_end,
          criticality: current.criticality,
          businessOwnerId: current.business_owner_id,
        }
      : emptyAttributes();
    const desired = {
      name: row.name,
      category: desiredCategory,
      status: mapping.status === undefined ? current.status : row.status,
      groupId: row.groupId!,
      assignedUserId: mapping.assignedUserId === undefined ? current.assigned_user_id : row.assignedUserId,
      serialNumber: mapping.serialNumber === undefined ? current.serial_number : row.serialNumber,
      location: mapping.location === undefined ? current.location : row.location,
      notes: mapping.notes === undefined ? current.notes : row.notes,
      ...desiredAttributes,
    };
    row.category = desired.category;
    row.status = desired.status;
    row.assignedUserId = desired.assignedUserId;
    row.serialNumber = desired.serialNumber;
    row.location = desired.location;
    row.notes = desired.notes;
    row.os = desired.os;
    row.osVersion = desired.osVersion;
    row.warrantyEnd = desired.warrantyEnd;
    row.criticality = desired.criticality;
    row.businessOwnerId = desired.businessOwnerId;
    const before: Record<string, unknown> = {
      name: current.name, category: current.category, status: current.status,
      groupId: current.group_id, assignedUserId: current.assigned_user_id,
      serialNumber: current.serial_number, location: current.location, notes: current.notes,
      os: current.os, osVersion: current.os_version, warrantyEnd: current.warranty_end,
      criticality: current.criticality, businessOwnerId: current.business_owner_id,
    };
    for (const key of Object.keys(desired) as (keyof typeof desired)[]) {
      if (before[key] !== desired[key]) row.changes.push({ field: key, from: before[key], to: desired[key] });
    }
    row.action = row.changes.length ? 'update' : 'unchanged';
  }

  const writeRows = parsed.filter((row) => row.action === 'create' || row.action === 'update');
  const summary = {
    total: parsed.length,
    valid: parsed.filter((row) => row.action !== 'invalid').length,
    invalid: parsed.filter((row) => row.action === 'invalid').length,
    create: parsed.filter((row) => row.action === 'create').length,
    update: parsed.filter((row) => row.action === 'update').length,
    unchanged: parsed.filter((row) => row.action === 'unchanged').length,
  };
  return { rows: parsed, writeRows, mapping, header, summary, deniedTargets, denied };
}

function publicImport(prepared: PreparedImport) {
  return {
    header: prepared.header,
    mapping: prepared.mapping,
    summary: prepared.summary,
    rows: prepared.rows.map((row) => ({
      line: row.line, values: row.values, assetTag: row.assetTag, name: row.name,
      action: row.action, assetId: row.assetId, errors: row.errors, changes: row.changes,
    })),
  };
}

export async function assetImportPreview(ctx: Context) {
  if (ctx.actor.role === 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['csv', 'hasHeader', 'mapping', 'defaultGroupId']);
  const prepared = await prepareImport(ctx, body);
  if (prepared.denied) {
    ctx.auditTargets = [...(ctx.auditTargets ?? []), ...prepared.deniedTargets];
    ctx.auditDeniedTargets = true;
  }
  return json(publicImport(prepared));
}

async function digest(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function summaryFromDetail(detail: Record<string, unknown>) {
  if (typeof detail.total !== 'number' || typeof detail.invalid !== 'number') return null;
  return {
    total: detail.total,
    valid: detail.total - detail.invalid,
    invalid: detail.invalid,
    create: Number(detail.create ?? 0),
    update: Number(detail.update ?? 0),
    unchanged: Number(detail.unchanged ?? 0),
  };
}

function receiptGroups(detail: Record<string, unknown>) {
  let value: unknown = detail.groups;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) return null;
  return value as string[];
}

async function importGroupsAllowed(ctx: Context, groups: string[]) {
  if (groups.length === 0) return ctx.actor.role === 'admin' || ctx.actor.role === 'agent';
  const payload = JSON.stringify([...new Set(groups)]);
  const found = await statement(ctx, `SELECT 1 FROM users u
    WHERE u.id = ? AND u.active = 1
    AND (u.role = 'admin' OR NOT EXISTS (
      SELECT 1 FROM json_each(?) j WHERE NOT EXISTS (
        SELECT 1 FROM memberships m JOIN support_groups g
          ON g.id = m.group_id AND g.active = 1
        WHERE m.user_id = u.id AND m.group_id = j.value
      )))
    AND NOT EXISTS (
      SELECT 1 FROM json_each(?) j JOIN support_groups g
        ON g.id = j.value
      WHERE g.active != 1
    )`, ctx.actor.id, payload, payload).first();
  return Boolean(found);
}

export async function assetImport(ctx: Context) {
  if (ctx.actor.role === 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['csv', 'hasHeader', 'mapping', 'defaultGroupId']);
  const prepared = await prepareImport(ctx, body);
  const input = [String(body.csv), body.hasHeader === true, prepared.mapping,
    body.defaultGroupId ?? null];
  const hash = await operationHash('asset.import', input);
  const preparedGroups = [...new Set(prepared.rows
    .map((row) => row.groupId)
    .filter((groupId): groupId is string => groupId !== null))];
  const receipt = await receiptFor(ctx, 'asset.import');
  if (receipt) {
    const detail = receiptDetail(receipt);
    const groups = receiptGroups(detail) ?? preparedGroups;
    // A replay is still an access to the import receipt, so the actor's
    // current group membership and the group's enabled state are checked.
    if (!await importGroupsAllowed(ctx, groups)) return forbidden();
    if (receipt.request_hash !== hash) return conflict();
    const summary = summaryFromDetail(detail) ?? prepared.summary;
    return json({
      operationId: receipt.operation_id,
      targetId: receipt.target_id,
      replay: true,
      summary,
      skipped: summary.invalid,
    });
  }
  if (prepared.summary.valid === 0) {
    if (prepared.denied) {
      ctx.auditTargets = [...(ctx.auditTargets ?? []), ...prepared.deniedTargets];
      return deniedTarget('取り込める行がありません。プレビューで不正な行を修正してください。');
    }
    return invalid('取り込める行がありません。プレビューで不正な行を修正してください。');
  }
  const hashReceipt = await digest(String(body.csv));
  const importId = crypto.randomUUID();
  const gateRows = JSON.stringify(prepared.rows
    .filter((row) => row.action !== 'invalid')
    .map((row) => ({
      tag: row.assetTag,
      group_id: row.groupId,
      new_asset: row.action === 'create' ? 1 : 0,
      write_row: row.action === 'create' || row.action === 'update' ? 1 : 0,
      id: row.assetId,
      version: row.beforeVersion,
    })));
  const gate = `WITH import_row AS (
      SELECT json_extract(value,'$.tag') AS tag,
        json_extract(value,'$.group_id') AS group_id,
        json_extract(value,'$.new_asset') AS new_asset,
        json_extract(value,'$.write_row') AS write_row,
        json_extract(value,'$.id') AS asset_id,
        json_extract(value,'$.version') AS expected_version
      FROM json_each(?)
    )
    SELECT 1 FROM users u WHERE u.id = ? AND u.active = 1
    AND (u.role = 'admin' OR NOT EXISTS (
      SELECT 1 FROM import_row i WHERE NOT EXISTS (
        SELECT 1 FROM memberships m JOIN support_groups g
          ON g.id = m.group_id AND g.active = 1
        WHERE m.user_id = u.id AND m.group_id = i.group_id
      )))
    AND NOT EXISTS (
      SELECT 1 FROM import_row i JOIN support_groups g ON g.id = i.group_id
      WHERE g.active != 1
    )
    AND NOT EXISTS (
      SELECT 1 FROM import_row i JOIN assets a ON lower(a.asset_tag) = lower(i.tag)
      WHERE i.new_asset = 1
    )
    AND NOT EXISTS (
      SELECT 1 FROM import_row i
      WHERE i.write_row = 1 AND i.new_asset = 0 AND NOT EXISTS (
        SELECT 1 FROM assets a WHERE a.id = i.asset_id AND a.version = i.expected_version${unlockedAsset(ctx)}
      )
    )`;
  const result = await commit(ctx, {
    action: 'asset.import', target: importId,
    input,
    gate, gateArgs: [gateRows, ctx.actor.id],
    detail: "json_object('contentHash',?,'total',?,'create',?,'update',?,'unchanged',?,'invalid',?,'groups',json(?))",
    detailArgs: [hashReceipt, prepared.summary.total, prepared.summary.create,
      prepared.summary.update, prepared.summary.unchanged, prepared.summary.invalid,
      JSON.stringify(preparedGroups)],
    write: (event, now) => {
      if (!prepared.writeRows.length) return [];
      const rows = prepared.writeRows.map((row) => ({
        action: row.action,
        id: row.action === 'create' ? crypto.randomUUID() : row.assetId,
        assetTag: row.assetTag,
        name: row.name,
        category: row.category,
        status: row.status,
        groupId: row.groupId,
        assignedUserId: row.assignedUserId,
        serialNumber: row.serialNumber,
        location: row.location,
        notes: row.notes,
        os: row.os,
        osVersion: row.osVersion,
        warrantyEnd: row.warrantyEnd,
        criticality: row.criticality,
        businessOwnerId: row.businessOwnerId,
        expectedVersion: row.beforeVersion,
        beforeStatus: row.beforeStatus,
        beforeAssignedUserId: row.beforeAssignedUserId,
        changes: row.changes,
      }));
      const writes: D1PreparedStatement[] = [];
      const rowsJson = JSON.stringify(rows);
      writes.push(statement(ctx, `INSERT INTO assets
        (id,asset_tag,name,category,status,group_id,assigned_user_id,serial_number,location,notes,created_at,updated_at)
        SELECT json_extract(value,'$.id'),json_extract(value,'$.assetTag'),json_extract(value,'$.name'),
          json_extract(value,'$.category'),json_extract(value,'$.status'),json_extract(value,'$.groupId'),
          json_extract(value,'$.assignedUserId'),json_extract(value,'$.serialNumber'),
          json_extract(value,'$.location'),json_extract(value,'$.notes'),?,?
        FROM json_each(?) WHERE json_extract(value,'$.action') = 'create' AND ${committed}`,
      now, now, rowsJson, event));
      writes.push(statement(ctx, `UPDATE assets AS a SET
        name = json_extract(j.value,'$.name'),
        category = json_extract(j.value,'$.category'),
        status = json_extract(j.value,'$.status'),
        group_id = json_extract(j.value,'$.groupId'),
        assigned_user_id = json_extract(j.value,'$.assignedUserId'),
        serial_number = json_extract(j.value,'$.serialNumber'),
        location = json_extract(j.value,'$.location'),
        notes = json_extract(j.value,'$.notes'),
        os = json_extract(j.value,'$.os'),
        os_version = json_extract(j.value,'$.osVersion'),
        warranty_end = json_extract(j.value,'$.warrantyEnd'),
        criticality = json_extract(j.value,'$.criticality'),
        business_owner_id = json_extract(j.value,'$.businessOwnerId'),
        updated_at = ?,
        version = a.version + 1
        FROM json_each(?) AS j
        WHERE a.id = json_extract(j.value,'$.id')
          AND json_extract(j.value,'$.action') = 'update'
          AND a.version = json_extract(j.value,'$.expectedVersion')
          AND ${committed}`,
      now, rowsJson, event));
      const historyJson = JSON.stringify(rows.map((row) => ({
        id: crypto.randomUUID(),
        assetId: row.id,
        kind: row.action === 'create' ? 'created' : 'import',
        fromStatus: row.action === 'update' ? row.beforeStatus : null,
        toStatus: row.action === 'update' ? row.status : null,
        fromUser: row.action === 'update' ? row.beforeAssignedUserId : null,
        toUser: row.action === 'update' ? row.assignedUserId : null,
        detail: row.action === 'create'
          ? { source: 'csv', importId }
          : { importId, changes: row.changes },
      })));
      writes.push(statement(ctx, `INSERT INTO asset_history
        (id,asset_id,kind,actor_id,event_id,from_status,to_status,from_user_id,to_user_id,detail,occurred_at)
        SELECT json_extract(value,'$.id'),json_extract(value,'$.assetId'),
          json_extract(value,'$.kind'),?,?,
          json_extract(value,'$.fromStatus'),json_extract(value,'$.toStatus'),
          json_extract(value,'$.fromUser'),json_extract(value,'$.toUser'),
          json_extract(value,'$.detail'),?
        FROM json_each(?) WHERE ${committed}`,
      ctx.actor.id, event, now, historyJson, event));
      return writes;
    },
  });
  if (result.replay) {
    const stored = await receiptFor(ctx, 'asset.import');
    const detail = stored ? receiptDetail(stored) : {};
    const summary = summaryFromDetail(detail) ?? prepared.summary;
    return json({ ...result, summary, skipped: summary.invalid });
  }
  if (prepared.denied) {
    ctx.auditTargets = [...(ctx.auditTargets ?? []), ...prepared.deniedTargets];
    ctx.auditDeniedTargets = true;
  }
  return json({ ...result, summary: prepared.summary, skipped: prepared.summary.invalid });
}

// Contract handlers live beside the asset boundary but in their own module so
// the existing asset_history/CI activity sources are not widened.
export {
  assetContractCreate, assetContracts, assetContractUpdate, assetRenewals,
} from './asset-contracts.js';
