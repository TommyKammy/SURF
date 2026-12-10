/**
 * CMDB relation edges between existing stage 4 assets.
 *
 * Relations are directed records. The API returns both incoming and outgoing
 * edges for an asset but applies the existing asset read rule to both endpoints
 * before anything reaches the response or the page cursor. Writes require the
 * source to be manageable and the target to be readable; hidden endpoints are
 * reported as missing so their ids are not disclosed.
 */
import {
  choice, forbidden, HttpError, invalid, json, jsonInput, missing, uuid,
} from './http.js';
import { decodePageCursor, encodePageCursor } from './page-cursor.js';
import {
  activeActor, commit, committed, manageAssetAs, replayed, rows, statement, visibleAssetAs,
  type Context, type Value,
} from './store.js';
import { visibleChange } from './changes.js';

export const assetRelationTypes = ['depends_on', 'runs_on', 'contains'] as const;
export type AssetRelationType = typeof assetRelationTypes[number];

const pageSize = 20;
const cursorInvalid = '関連の続きを取得できません。';

interface AssetRefRow {
  id: string;
  name: string;
  asset_tag: string;
  group_id: string;
  group_name: string;
  can_manage?: number;
  group_active?: number;
}

interface RelationRow {
  source_id: string;
  source_name: string;
  source_asset_tag: string;
  source_group_id: string;
  source_group_name: string;
  target_id: string;
  target_name: string;
  target_asset_tag: string;
  target_group_id: string;
  target_group_name: string;
  type: AssetRelationType;
}

interface RelationFilters {
  assetId: string;
}

interface RelationCursor extends RelationFilters {
  source: string;
  target: string;
  type: AssetRelationType;
  v: number;
  list: string;
  user: string;
  authz: number;
  filters: RelationFilters;
}

interface ImpactCursor {
  service: string;
  affected: string;
  type: AssetRelationType;
  v: number;
  list: string;
  user: string;
  authz: number;
  filters: ImpactFilters;
}

interface ImpactFilters {
  changeId: string;
}

interface ImpactRow {
  service_id: string;
  service_name: string;
  service_asset_tag: string;
  service_group_id: string;
  service_group_name: string;
  affected_id: string;
  affected_name: string;
  affected_asset_tag: string;
  type: AssetRelationType;
}

const assetColumns = `a.id,a.name,a.asset_tag,a.group_id,g.name AS group_name`;
const assetJoins = `FROM assets a JOIN support_groups g ON g.id = a.group_id
  JOIN users u ON ${activeActor}`;

function assetRef(row: AssetRefRow) {
  return {
    id: row.id,
    name: row.name,
    assetTag: row.asset_tag,
    groupId: row.group_id,
    groupName: row.group_name,
  };
}

function relationView(source: AssetRefRow, target: AssetRefRow, type: AssetRelationType) {
  return { source: assetRef(source), target: assetRef(target), type };
}

async function readableAsset(ctx: Context, id: string) {
  return statement(ctx, `SELECT ${assetColumns} ${assetJoins}
    WHERE a.id = ? AND ${visibleAssetAs('a')}`, ctx.actor.id, id).first<AssetRefRow>();
}

function relationBoundary(row: Record<string, unknown>) {
  return typeof row.source === 'string' && uuid.test(row.source)
    && typeof row.target === 'string' && uuid.test(row.target)
    && (assetRelationTypes as readonly string[]).includes(row.type as string);
}

function relationFilters(value: unknown): RelationFilters | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.assetId !== 'string' || !uuid.test(row.assetId)) return null;
  return { assetId: row.assetId };
}

function impactBoundary(row: Record<string, unknown>) {
  return typeof row.service === 'string' && uuid.test(row.service)
    && typeof row.affected === 'string' && uuid.test(row.affected)
    && (assetRelationTypes as readonly string[]).includes(row.type as string);
}

function impactFilters(value: unknown): ImpactFilters | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.changeId !== 'string' || !uuid.test(row.changeId)) return null;
  return { changeId: row.changeId };
}

export async function assetRelations(ctx: Context, id: string, url: URL) {
  const current = await readableAsset(ctx, id);
  if (!current) return missing();

  const rawCursor = url.searchParams.get('cursor');
  let cursor: RelationCursor | null = null;
  if (rawCursor !== null) {
    cursor = await decodePageCursor<RelationCursor>(ctx, rawCursor, {
      list: 'asset-relations',
      validate: (row) => relationBoundary(row) && relationFilters(row.filters) !== null,
      filters: (row) => {
        const stored = relationFilters(row.filters);
        return stored && stored.assetId === id ? { assetId: id } : null;
      },
    });
    if (!cursor) return invalid(cursorInvalid);
  }

  const where = [
    '(r.source_id = ? OR r.target_id = ?)',
    visibleAssetAs('s'),
    visibleAssetAs('d'),
  ];
  const args: Value[] = [ctx.actor.id, id, id];
  if (cursor) {
    where.push(`(r.source_id > ? OR (r.source_id = ? AND
      (r.target_id > ? OR (r.target_id = ? AND r.type > ?))))`);
    args.push(cursor.source, cursor.source, cursor.target, cursor.target, cursor.type);
  }
  args.push(pageSize + 1);
  const result = await rows<RelationRow>(statement(ctx, `SELECT
      r.source_id,s.name AS source_name,s.asset_tag AS source_asset_tag,
      s.group_id AS source_group_id,sg.name AS source_group_name,
      r.target_id,d.name AS target_name,d.asset_tag AS target_asset_tag,
      d.group_id AS target_group_id,dg.name AS target_group_name,r.type
    FROM asset_relations r
    JOIN assets s ON s.id = r.source_id
    JOIN support_groups sg ON sg.id = s.group_id
    JOIN assets d ON d.id = r.target_id
    JOIN support_groups dg ON dg.id = d.group_id
    JOIN users u ON ${activeActor}
    WHERE ${where.join(' AND ')}
    ORDER BY r.source_id,r.target_id,r.type LIMIT ?`, ...args));

  const visible = result.slice(0, pageSize);
  const relations = visible.map((row) => ({
    source: {
      id: row.source_id,
      name: row.source_name,
      assetTag: row.source_asset_tag,
      groupId: row.source_group_id,
      groupName: row.source_group_name,
    },
    target: {
      id: row.target_id,
      name: row.target_name,
      assetTag: row.target_asset_tag,
      groupId: row.target_group_id,
      groupName: row.target_group_name,
    },
    type: row.type,
  }));
  const nextCursor = result.length > pageSize && visible.length
    ? await encodePageCursor(ctx, 'asset-relations', { assetId: id }, {
      source: visible[visible.length - 1].source_id,
      target: visible[visible.length - 1].target_id,
      type: visible[visible.length - 1].type,
    })
    : null;
  return json({ relations, nextCursor });
}

async function relationInput(ctx: Context) {
  const body = await jsonInput(ctx.request, ['targetId', 'type']);
  const targetId = body.targetId;
  if (typeof targetId !== 'string' || !uuid.test(targetId)) {
    return invalid('関連先資産を確認してください。');
  }
  return { targetId, type: choice(body.type, assetRelationTypes) };
}

async function writeScope(ctx: Context, id: string, targetId: string) {
  const source = await statement(ctx, `SELECT ${assetColumns},g.active AS group_active,
    ${manageAssetAs('a')} AS can_manage ${assetJoins}
    WHERE a.id = ? AND ${visibleAssetAs('a')}`, ctx.actor.id, id).first<AssetRefRow>();
  if (!source) return missing();
  if (!source.can_manage) return forbidden();
  if (Number(source.group_active) !== 1) return forbidden();
  const target = await readableAsset(ctx, targetId);
  if (!target) return missing();
  return { source, target };
}

export async function assetRelationCreate(ctx: Context, id: string) {
  const { targetId, type } = await relationInput(ctx);
  if (targetId === id) return invalid('同じ資産同士は関連付けできません。');
  const scope = await writeScope(ctx, id, targetId);
  const input = [id, targetId, type];
  const existing = await statement(ctx, `SELECT 1 FROM asset_relations
    WHERE source_id = ? AND target_id = ? AND type = ?`, id, targetId, type).first();
  const replay = await replayed(ctx, 'asset.relation_create', input);
  if (replay) {
    return json({
      ...replay, linked: true, changed: false, type,
      relation: relationView(scope.source, scope.target, type),
    });
  }
  if (existing) {
    return json({
      targetId: id, linked: true, changed: false, type,
      relation: relationView(scope.source, scope.target, type),
    });
  }
  let result;
  try {
    result = await commit(ctx, {
      action: 'asset.relation_create', target: id, input,
      gate: `SELECT 1 FROM assets s JOIN users u ON ${activeActor}
        JOIN support_groups g ON g.id = s.group_id AND g.active = 1
        JOIN assets d ON d.id = ?
        WHERE s.id = ? AND ${manageAssetAs('s')} AND ${visibleAssetAs('d')}
        AND ? <> ?
        AND NOT EXISTS (SELECT 1 FROM asset_relations r
          WHERE r.source_id = s.id AND r.target_id = d.id AND r.type = ?)`,
      gateArgs: [ctx.actor.id, targetId, id, id, targetId, type],
      detail: "json_object('targetId',?,'type',?)",
      detailArgs: [targetId, type],
      write: (event, now) => [statement(ctx, `INSERT OR IGNORE INTO asset_relations
        (source_id,target_id,type,created_by,created_at)
        SELECT ?,?,?,?,? WHERE ${committed}`, id, targetId, type, ctx.actor.id, now, event)],
    });
  } catch (error) {
    // Two concurrent first requests can both pass the pre-check. The second
    // commit then sees the edge in its gate; because the requested edge now
    // exists, return the same successful idempotent result instead of a
    // conflict. No second operation row is written by the losing request.
    if (error instanceof HttpError && error.status === 409) {
      const created = await statement(ctx, `SELECT 1 FROM asset_relations
        WHERE source_id = ? AND target_id = ? AND type = ?`, id, targetId, type).first();
      if (created) {
        return json({
          targetId: id, linked: true, changed: false, type,
          relation: relationView(scope.source, scope.target, type),
        });
      }
    }
    throw error;
  }
  return json({
    ...result, linked: true, changed: !result.replay, type,
    relation: relationView(scope.source, scope.target, type),
  }, result.replay ? 200 : 201);
}

export async function assetRelationUnlink(ctx: Context, id: string) {
  const { targetId, type } = await relationInput(ctx);
  if (targetId === id) return invalid('同じ資産同士の関連は解除できません。');
  const scope = await writeScope(ctx, id, targetId);
  const input = [id, targetId, type];
  const existing = await statement(ctx, `SELECT 1 FROM asset_relations
    WHERE source_id = ? AND target_id = ? AND type = ?`, id, targetId, type).first();
  const replay = await replayed(ctx, 'asset.relation_unlink', input);
  if (replay) {
    return json({
      ...replay, linked: false, changed: false, type,
      relation: relationView(scope.source, scope.target, type),
    });
  }
  if (!existing) return missing();
  const result = await commit(ctx, {
    action: 'asset.relation_unlink', target: id, input,
    gate: `SELECT 1 FROM assets s JOIN users u ON ${activeActor}
      JOIN support_groups g ON g.id = s.group_id AND g.active = 1
      JOIN assets d ON d.id = ?
      WHERE s.id = ? AND ${manageAssetAs('s')} AND ${visibleAssetAs('d')}
      AND EXISTS (SELECT 1 FROM asset_relations r
        WHERE r.source_id = s.id AND r.target_id = d.id AND r.type = ?)`,
    gateArgs: [ctx.actor.id, targetId, id, type],
    detail: "json_object('targetId',?,'type',?)",
    detailArgs: [targetId, type],
    write: (event) => [statement(ctx, `DELETE FROM asset_relations
      WHERE source_id = ? AND target_id = ? AND type = ? AND ${committed}`,
    id, targetId, type, event)],
  });
  return json({
    ...result, linked: false, changed: !result.replay, type,
    relation: relationView(scope.source, scope.target, type),
  });
}

// A change impact is the direct edge service -> selected CI. The change read
// rule and both asset read rules are applied inside this query before LIMIT,
// so an inaccessible service or target can neither appear nor consume a page
// slot. Only one relation hop is joined: no transitive/recursive impacts.
export async function changeImpacts(ctx: Context, id: string, url: URL) {
  const rawCursor = url.searchParams.get('cursor');
  let cursor: ImpactCursor | null = null;
  if (rawCursor !== null) {
    cursor = await decodePageCursor<ImpactCursor>(ctx, rawCursor, {
      list: 'change-impacts',
      validate: (row) => impactBoundary(row) && impactFilters(row.filters) !== null,
      filters: (row) => {
        const stored = impactFilters(row.filters);
        return stored && stored.changeId === id ? { changeId: id } : null;
      },
    });
    if (!cursor) return invalid('影響の続きを取得できません。');
  }

  const change = await statement(ctx, `SELECT c.id FROM changes c JOIN users u ON ${activeActor}
    WHERE c.id = ? AND ${visibleChange}`, ctx.actor.id, id).first<{ id: string }>();
  if (!change) return missing();

  const where = [visibleChange, visibleAssetAs('src'), visibleAssetAs('dst'),
    "src.category = 'service'"];
  const args: Value[] = [ctx.actor.id, id];
  if (cursor) {
    where.push(`(src.id > ? OR (src.id = ? AND
      (dst.id > ? OR (dst.id = ? AND r.type > ?))))`);
    args.push(cursor.service, cursor.service, cursor.affected, cursor.affected, cursor.type);
  }
  args.push(pageSize + 1);
  const result = await rows<ImpactRow>(statement(ctx, `SELECT
      src.id AS service_id,src.name AS service_name,src.asset_tag AS service_asset_tag,
      src.group_id AS service_group_id,sg.name AS service_group_name,
      dst.id AS affected_id,dst.name AS affected_name,dst.asset_tag AS affected_asset_tag,
      r.type
    FROM changes c
    JOIN change_assets ca ON ca.change_id = c.id
    JOIN asset_relations r ON r.target_id = ca.asset_id
    JOIN assets src ON src.id = r.source_id
    JOIN assets dst ON dst.id = r.target_id
    JOIN support_groups sg ON sg.id = src.group_id
    JOIN users u ON ${activeActor}
    WHERE c.id = ? AND ${where.join(' AND ')}
    ORDER BY src.id,dst.id,r.type LIMIT ?`, ...args));

  const visible = result.slice(0, pageSize);
  const impacts = visible.map((row) => ({
    service: {
      id: row.service_id,
      name: row.service_name,
      assetTag: row.service_asset_tag,
      groupId: row.service_group_id,
      groupName: row.service_group_name,
    },
    affectedBy: {
      id: row.affected_id,
      name: row.affected_name,
      assetTag: row.affected_asset_tag,
    },
    type: row.type,
  }));
  const nextCursor = result.length > pageSize && visible.length
    ? await encodePageCursor(ctx, 'change-impacts', { changeId: id }, {
      service: visible[visible.length - 1].service_id,
      affected: visible[visible.length - 1].affected_id,
      type: visible[visible.length - 1].type,
    })
    : null;
  return json({ impacts, nextCursor });
}
