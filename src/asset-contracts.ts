/**
 * CMDB warranty / support contracts and the renewal queue.
 *
 * A contract is a child of one asset. Detail reads are limited to staff (admin
 * or agent) and, for agents, to assets in one of their active responsible
 * groups. Writes use the shared commit gate so the asset ACL, active group and
 * contract version are checked in the same statement as the audit receipt.
 * Cross-asset contract ids are treated as missing, never as a writable row.
 *
 * Audit receipts intentionally contain only metadata (contract id, version,
 * changed flag and changed field names). Contract values belong to the live
 * contract row; keeping them out of operations.detail prevents the central
 * audit stream from becoming a second, less guarded copy of the contract.
 *
 * Detail pagination: GET /assets/:id/contracts accepts limit and offset, with
 * limit defaulting to 50 (1..100) and offset bounded at 0..1,000,000. Rows are
 * ordered by expiry and contract id before the slice. The response includes
 * truncated whenever another row exists after the returned page; agents only
 * see rows from an active responsible group, while admins see every group.
 */
import {
  choice, forbidden, integer, invalid, json, jsonInput, missing, uuid,
} from './http.js';
import { auditorGrantFor } from './governance.js';
import {
  activeActor, commit, committed, manageAssetAs, rows, statement, visibleAssetAs,
  type Context,
} from './store.js';

export const contractKinds = ['warranty', 'support', 'lease'] as const;
export type ContractKind = typeof contractKinds[number];

const contractLimitDefault = 50;
const contractLimitMax = 100;
const contractOffsetMax = 1_000_000;
const contractFields = ['kind', 'name', 'contact', 'expiresOn'] as const;

// The newest auditor grant is authoritative, exactly like auditorGrantFor:
// revoking a newer grant must not fall back to an older row. The grant check is
// embedded in content SELECTs and commit gates so an authorization change
// between the initial route check and the actual read/write cannot expose data.
export const contractAuditorClear = `NOT EXISTS (
  SELECT 1 FROM governance_auditor_grants ag
  LEFT JOIN governance_auditor_revocations ar ON ar.grant_id = ag.id
  WHERE ag.user_id = u.id
    AND ag.id = (SELECT latest.id FROM governance_auditor_grants latest
      WHERE latest.user_id = u.id
      ORDER BY latest.granted_at DESC,latest.id DESC LIMIT 1)
    AND ar.revoked_at IS NULL
    AND ag.granted_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
    AND ag.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
)`;

// Shared ACL for every contract-content read and mutation gate. Agents need an
// active responsible group; admins keep access to legacy inactive groups.
function contractAccessAs(asset: string, group: string) {
  return `(${manageAssetAs(asset)} AND (u.role = 'admin' OR ${group}.active = 1)
    AND ${contractAuditorClear})`;
}

interface ContractRow {
  id: string;
  asset_id: string;
  kind: ContractKind;
  name: string;
  contact: string;
  expires_on: string;
  version: number;
}

interface ContractAssetRow {
  id: string;
  group_id: string;
  group_active: number;
  can_manage: number;
}

interface ContractReceipt {
  operation_id: string;
  target_id: string;
  request_hash: string;
  detail: string;
}

interface ContractInput {
  kind: ContractKind;
  name: string;
  contact: string;
  expiresOn: string;
}

interface RenewalRow {
  id: string;
  asset_id: string;
  asset_tag: string;
  asset_name: string;
  group_id: string;
  group_name: string;
  kind: ContractKind;
  name: string;
  contact: string;
  expires_on: string;
  version: number;
}

function contractView(row: ContractRow) {
  return {
    id: row.id,
    assetId: row.asset_id,
    kind: row.kind,
    name: row.name,
    contact: row.contact,
    expiresOn: row.expires_on,
    version: row.version,
  };
}

function contractText(value: unknown, label: string, max: number) {
  if (typeof value !== 'string') return invalid(`${label}を入力してください。`);
  const text = value.trim();
  if (text.length < 1 || text.length > max || text.includes('\0')) {
    return invalid(`${label}は 1〜${max} 文字で入力してください。`);
  }
  return text;
}

// Strict calendar date: the API only accepts real dates in YYYY-MM-DD form.
// Leap years and month lengths are checked explicitly rather than delegated to
// Date parsing, which would silently normalize impossible days.
function calendarDate(value: unknown, label: string) {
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
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day > days[month - 1]) return invalid(`${label}は実在する日付を入力してください。`);
  return date;
}

function contractInput(body: Record<string, unknown>,ctx:Context): ContractInput {
  if (!ctx.company && body.kind==='lease') invalid('契約の種類を確認してください。');
  return {
    kind: choice(body.kind, contractKinds),
    name: contractText(body.name, '契約名', 160),
    contact: contractText(body.contact, '連絡先', 200),
    expiresOn: calendarDate(body.expiresOn, '契約期限'),
  };
}

async function requireContractStaff(ctx: Context) {
  if (ctx.actor.role !== 'admin' && ctx.actor.role !== 'agent') return forbidden();
  // Auditors are read-only across SURF, but contract data is deliberately not
  // part of their read surface either. Check the grant on every request so a
  // later grant/revocation takes effect without a new session.
  if (await auditorGrantFor(ctx.db, ctx.actor.id)) return forbidden();
}

async function contractAsset(ctx: Context, id: string) {
  return statement(ctx, `SELECT a.id,a.group_id,g.active AS group_active,
    ${manageAssetAs('a')} AS can_manage
    FROM assets a JOIN support_groups g ON g.id = a.group_id
    JOIN users u ON ${activeActor}
    WHERE a.id = ? AND ${visibleAssetAs('a')} AND ${contractAuditorClear}`,
  ctx.actor.id, id).first<ContractAssetRow>();
}

async function writableContractAsset(ctx: Context, id: string) {
  const asset = await contractAsset(ctx, id);
  if (!asset) return missing();
  if (!asset.can_manage) return forbidden();
  // Admins may also maintain legacy rows in an inactive group; agents need the
  // active responsible-group scope.
  if (ctx.actor.role !== 'admin' && Number(asset.group_active) !== 1) return forbidden();
  return asset;
}

function queryInteger(url: URL, key: string, fallback: number, min: number, max: number,
  label: string) {
  const raw = url.searchParams.get(key);
  if (raw === null || raw === '') return fallback;
  if (!/^(?:0|[1-9][0-9]*)$/.test(raw)) return invalid(`${label}を確認してください。`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return invalid(`${label}を確認してください。`);
  }
  return value;
}

async function contractReceipt(ctx: Context, action: string) {
  const operation = ctx.request.headers.get('idempotency-key');
  if (!operation || !uuid.test(operation)) return null;
  return statement(ctx, `SELECT operation_id,target_id,request_hash,detail FROM operations
    WHERE actor_id = ? AND operation_id = ? AND action = ?`,
  ctx.actor.id, operation, action).first<ContractReceipt>();
}

function receiptDetail(receipt: ContractReceipt | null) {
  if (!receipt) return null;
  try {
    const parsed: unknown = JSON.parse(receipt.detail);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function receiptVersion(detail: Record<string, unknown> | null, fallback: number) {
  const version = detail?.version;
  return typeof version === 'number' && Number.isSafeInteger(version) && version > 0
    ? version : fallback;
}

function receiptContractId(detail: Record<string, unknown> | null, fallback: string) {
  const id = detail?.contractId;
  return typeof id === 'string' && uuid.test(id) ? id : fallback;
}

function receiptChanges(detail: Record<string, unknown> | null) {
  let value: unknown = detail?.changes;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function receiptFields(detail: Record<string, unknown> | null) {
  let value: unknown = detail?.fields;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return []; }
  }
  return Array.isArray(value)
    ? value.filter((field): field is string => typeof field === 'string')
    : [];
}

function receiptChanged(detail: Record<string, unknown> | null) {
  const stored = detail?.changed;
  if (typeof stored === 'boolean') return stored;
  if (typeof stored === 'number') return stored !== 0;
  // Receipts written before the redacted detail used a changes object, while
  // redacted receipts record either the changed field names or a bool.
  return receiptFields(detail).length > 0 || Object.keys(receiptChanges(detail)).length > 0;
}

function changesFor(current: ContractRow, input: ContractInput) {
  const before: Record<string, unknown> = {
    kind: current.kind,
    name: current.name,
    contact: current.contact,
    expiresOn: current.expires_on,
  };
  const after: Record<string, unknown> = {
    kind: input.kind,
    name: input.name,
    contact: input.contact,
    expiresOn: input.expiresOn,
  };
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of contractFields) {
    if (before[key] !== after[key]) changes[key] = { from: before[key], to: after[key] };
  }
  return changes;
}

async function contractRow(ctx: Context, assetId: string, contractId: string) {
  // Replays and mutation responses use the same ACL as ordinary detail reads.
  // If authorization changed after the receipt was written this returns no row,
  // and callers must not synthesize a contract from the request body.
  return statement(ctx, `SELECT c.id,c.asset_id,c.kind,c.name,c.contact,c.expires_on,c.version
    FROM asset_contracts c
    JOIN assets a ON a.id = c.asset_id
    JOIN support_groups g ON g.id = a.group_id
    JOIN users u ON ${activeActor}
    WHERE c.id = ? AND c.asset_id = ? AND ${contractAccessAs('a','g')}`,
  ctx.actor.id, contractId, assetId).first<ContractRow>();
}

export async function assetContracts(ctx: Context, id: string) {
  await requireContractStaff(ctx);
  const asset = await contractAsset(ctx, id);
  if (!asset) return missing();
  const activeGroup = Number(asset.group_active) === 1;
  // Agents only receive contract detail for an active group they are
  // responsible for, even when the asset is visible through an assignment or a
  // ticket. Admin may still read legacy rows in an inactive group.
  if (ctx.actor.role === 'agent' && (!asset.can_manage || !activeGroup)) return forbidden();
  const url = new URL(ctx.request.url);
  const limit = queryInteger(url, 'limit', contractLimitDefault, 1, contractLimitMax,
    '表示件数');
  const offset = queryInteger(url, 'offset', 0, 0, contractOffsetMax, '開始位置');

  const found = await rows<ContractRow>(statement(ctx, `SELECT
      c.id,c.asset_id,c.kind,c.name,c.contact,c.expires_on,c.version
    FROM asset_contracts c
    JOIN assets a ON a.id = c.asset_id
    JOIN support_groups g ON g.id = a.group_id
    JOIN users u ON ${activeActor}
    WHERE c.asset_id = ? AND ${contractAccessAs('a','g')}
    ORDER BY c.expires_on ASC,c.id ASC
    LIMIT ? OFFSET ?`,
  ctx.actor.id, id, limit + 1, offset));
  const visible = found.slice(0, limit);
  return json({
    contracts: visible.map(contractView),
    canManage: Boolean(asset.can_manage) && (ctx.actor.role === 'admin' || activeGroup),
    truncated: found.length > limit,
  });
}

export async function assetContractCreate(ctx: Context, id: string) {
  await requireContractStaff(ctx);
  await writableContractAsset(ctx, id);
  const body = await jsonInput(ctx.request, [...contractFields]);
  const input = contractInput(body,ctx);
  const contractId = crypto.randomUUID();
  const fingerprint = [id, input.kind, input.name, input.contact, input.expiresOn];
  const result = await commit(ctx, {
    action: 'asset.contract_create', target: id, input: fingerprint,
    gate: `SELECT 1 FROM assets a
      JOIN support_groups g ON g.id = a.group_id
      JOIN users u ON ${activeActor}
      WHERE a.id = ? AND ${contractAccessAs('a','g')}`,
    gateArgs: [ctx.actor.id, id],
    detail: "json_object('contractId',?,'version',1,'fields',json(?))",
    detailArgs: [contractId, JSON.stringify(contractFields)],
    write: (event, now) => [statement(ctx, `INSERT INTO asset_contracts
      (id,asset_id,kind,name,contact,expires_on,version,created_at,updated_at)
      SELECT ?,?,?,?,?,?,1,?,? WHERE ${committed}`,
    contractId, id, input.kind, input.name, input.contact, input.expiresOn, now, now, event)],
  });

  const detail = receiptDetail(await contractReceipt(ctx, 'asset.contract_create'));
  const savedId = receiptContractId(detail, contractId);
  const savedVersion = receiptVersion(detail, 1);
  const saved = await contractRow(ctx, id, savedId);
  // Never fall back to the request body: authorization may have changed after
  // the commit, and the audit receipt intentionally does not retain values.
  if (!saved) return forbidden();
  return json({
    ...result, contractId: savedId, version: savedVersion, contract: contractView(saved),
  }, result.replay ? 200 : 201);
}

export async function assetContractUpdate(ctx: Context, id: string, contractId: string) {
  await requireContractStaff(ctx);
  await writableContractAsset(ctx, id);
  const current = await contractRow(ctx, id, contractId);
  // A contract that belongs to another asset is indistinguishable from a
  // missing contract on this asset; it is never updated through a mixed URL.
  if (!current) return missing();
  const body = await jsonInput(ctx.request, ['version', ...contractFields]);
  const version = integer(body.version, 1, 2_147_483_647);
  const input = contractInput(body,ctx);
  const changes = changesFor(current, input);
  const changedFields = Object.keys(changes);
  const changed = changedFields.length > 0;
  const nextVersion = changed ? current.version + 1 : current.version;
  const fingerprint = [id, contractId, version,
    input.kind, input.name, input.contact, input.expiresOn];

  const result = await commit(ctx, {
    action: 'asset.contract_update', target: id, input: fingerprint,
    gate: `SELECT 1 FROM asset_contracts c
      JOIN assets a ON a.id = c.asset_id
      JOIN support_groups g ON g.id = a.group_id
      JOIN users u ON ${activeActor}
      WHERE c.id = ? AND c.asset_id = ? AND c.version = ?
        AND a.id = ? AND ${contractAccessAs('a','g')}`,
    gateArgs: [ctx.actor.id, contractId, id, version, id],
    detail: "json_object('contractId',?,'version',?,'changed',json(?),'fields',json(?))",
    detailArgs: [contractId, nextVersion, changed ? 'true' : 'false',
      JSON.stringify(changedFields)],
    write: (event, now) => changed ? [statement(ctx, `UPDATE asset_contracts SET
        kind = ?, name = ?, contact = ?, expires_on = ?, updated_at = ?,
        version = version + 1
      WHERE id = ? AND asset_id = ? AND version = ? AND ${committed}`,
    input.kind, input.name, input.contact, input.expiresOn, now,
    contractId, id, version, event)] : [],
  });

  const detail = receiptDetail(await contractReceipt(ctx, 'asset.contract_update'));
  const savedVersion = receiptVersion(detail, nextVersion);
  const savedChanged = result.replay ? receiptChanged(detail) : changed;
  const saved = await contractRow(ctx, id, contractId);
  // Do not reconstruct the contract from the request after an authorization
  // change; the response must be sourced from a row the current actor may read.
  if (!saved) return forbidden();
  return json({
    ...result,
    contractId,
    version: savedVersion,
    changed: savedChanged,
    contract: contractView(saved),
  });
}

export async function assetRenewals(ctx: Context, url: URL) {
  await requireContractStaff(ctx);
  const rawGroup = url.searchParams.get('groupId');
  const groupId = rawGroup === null || rawGroup === ''
    ? null
    : queryIntegerRawGroup(rawGroup);
  const limit = queryInteger(url, 'limit', contractLimitDefault, 1, contractLimitMax,
    '表示件数');
  const offset = queryInteger(url, 'offset', 0, 0, contractOffsetMax, '開始位置');

  const where = [contractAccessAs('a','g')];
  const args: (string | number)[] = [ctx.actor.id];
  if (groupId !== null) {
    where.push('a.group_id = ?');
    args.push(groupId);
  }
  args.push(limit + 1, offset);

  // The ACL is part of this query before LIMIT/OFFSET, so unauthorized rows
  // neither consume page slots nor affect the truncated flag.
  const found = await rows<RenewalRow>(statement(ctx, `SELECT
      c.id,c.asset_id,a.asset_tag,a.name AS asset_name,a.group_id,
      g.name AS group_name,c.kind,c.name,c.contact,c.expires_on,c.version
    FROM asset_contracts c
    JOIN assets a ON a.id = c.asset_id
    JOIN support_groups g ON g.id = a.group_id
    JOIN users u ON ${activeActor}
    WHERE ${where.join(' AND ')}
    ORDER BY c.expires_on ASC,c.id ASC
    LIMIT ? OFFSET ?`, ...args));
  const visible = found.slice(0, limit);
  return json({
    renewals: visible.map((row) => ({
      id: row.id,
      assetId: row.asset_id,
      assetTag: row.asset_tag,
      assetName: row.asset_name,
      groupId: row.group_id,
      groupName: row.group_name,
      kind: row.kind,
      name: row.name,
      contact: row.contact,
      expiresOn: row.expires_on,
      version: row.version,
    })),
    truncated: found.length > limit,
  });
}

function queryIntegerRawGroup(raw: string) {
  const group = raw.trim();
  if (group.length < 1 || group.length > 80 || group.includes('\0')) {
    return invalid('担当グループを確認してください。');
  }
  return group;
}
