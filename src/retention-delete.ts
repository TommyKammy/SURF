/**
 * Bounded retention deletion: plans directed ownership units, applies atomic
 * batches in dependency order, and deletes queued R2 objects after commit.
 */
import {
  activeActor, actorSource, commit, committed, statement,
  type Context, type Value,
} from './store.js';
import { HttpError } from './http.js';
import {
  TABLE_RETENTION, existingTables, rootPartsWithTables, notNamedInSettings, readDeletedCutoffs,
  type RetentionKind,
} from './retention.js';
import { RETENTION_EDGES, WITHOUT_ROWID_KEYS, type RetentionEdge } from './retention-graph.js';

export const RETENTION_DELETE_LIMITS = {
  batchRoots: 100,
  batchRows: 2000,
  leafBatchRoots: 500,
  fetchRoots: 1500,
  dayRows: 50000,
  dayRoots: 20000,
  dayMs: 20000,
  expandRoots: 2000,
  expandRows: 10000,
  r2Files: 500,
  queryValues: 100,
};

export interface DeletionResult {
  deleted: Record<string, number>;
  held: number;
  failed: number;
  files: { deleted: number; pending: number };
}

interface RootRef {
  kind: RetentionKind;
  table: string;
  rowKey: string;
  id: string;
  endedAt: string;
}

interface Group {
  rows: Map<string, Set<string>>;
  roots: Map<string, RootRef>;
}

interface Unit extends Group {
  deps: Set<Unit>;
  blocked: boolean;
  overLimit: boolean;
  traceRoots: Set<string>;
}

interface DeletionTask {
  group: Group;
  deps: Set<DeletionTask>;
}

interface Cursor {
  kind: RetentionKind;
  endedAt: string;
  table: string;
  id: string;
  rowKey: string;
}

interface ForeignKeyMeta {
  signatures: Set<string>;
  parentsByChild: Map<string, Set<string>>;
}

interface GraphOptions {
  tables: ReadonlySet<string>;
  cutoffs: Partial<Record<RetentionKind, string>>;
  ownByParent: Map<string, RetentionEdge[]>;
  holdByParent: Map<string, RetentionEdge[]>;
  ownByChild: Map<string, RetentionEdge[]>;
  rootKindByTable: Map<string, RetentionKind>;
  nonFkEdges: RetentionEdge[];
  foreignKeys: ForeignKeyMeta;
}

interface PlanningState {
  units: Set<Unit>;
  owner: Map<string, Unit>;
  rootCache: Map<string, RootRef | null>;
  heldRows: Map<string, Set<string>>;
  heldRoots: Set<string>;
  failedRows: Map<string, Set<string>>;
}

class ReplayError extends Error {}

function quoteId(value: string) {
  return '"' + value.replaceAll('"', '""') + '"';
}

function rowKeyExpr(alias: string, table: string) {
  const columns = WITHOUT_ROWID_KEYS[table];
  if (columns?.length) {
    return `json_array(${columns.map((column) => `${alias}.${quoteId(column)}`).join(',')})`;
  }
  return `CAST(${alias}.rowid AS TEXT)`;
}

function rowKeyNoAlias(table: string) {
  const columns = WITHOUT_ROWID_KEYS[table];
  if (columns?.length) {
    return `json_array(${columns.map((column) => quoteId(column)).join(',')})`;
  }
  return 'CAST(rowid AS TEXT)';
}

function keyCondition(alias: string, table: string) {
  if (WITHOUT_ROWID_KEYS[table]?.length) {
    return `${rowKeyExpr(alias, table)} IN (SELECT value FROM json_each(?))`;
  }
  return `${alias}.rowid IN (SELECT CAST(value AS INTEGER) FROM json_each(?))`;
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function rootIdentity(table: string, rowKey: string) {
  return table + '\u0000' + rowKey;
}

function addToMapSet(map: Map<string, Set<string>>, key: string, value: string) {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(value);
}

function hasUnavailableRow(state: {
  heldRows: Map<string, Set<string>>; failedRows: Map<string, Set<string>>;
}, table: string, rowKey: string) {
  return Boolean(state.heldRows.get(table)?.has(rowKey) || state.failedRows.get(table)?.has(rowKey));
}

function createUnit(root?: RootRef): Unit {
  const unit: Unit = {
    rows: new Map(), roots: new Map(), deps: new Set(),
    blocked: false, overLimit: false, traceRoots: new Set(),
  };
  if (root) addRoot(unit, root);
  return unit;
}

function followTables(follow: string | null, known: ReadonlyMap<string, unknown>) {
  if (!follow) return [];
  const prefix = follow.split(/[\s（(]/)[0] ?? '';
  if (!prefix) return [];
  return [...new Set(prefix.split('/').filter((token) => token !== 'retention_ends' && known.has(token)))];
}

function rootKindMap(): Map<string, RetentionKind> {
  const known = new Map(Object.entries(TABLE_RETENTION));
  const map = new Map<string, RetentionKind>();
  for (const [table, entry] of known) {
    if (table === 'users') continue;
    if (entry.kind === 'temporary' || entry.kind === 'system' || entry.kind === 'current') continue;
    if (!followTables(entry.follow, known).length) map.set(table, entry.kind);
  }
  // Unpublished articles are deleted together with all expired versions.
  map.set('articles', 'knowledge');
  return map;
}

function edgeSignature(edge: RetentionEdge) {
  return JSON.stringify([edge.child, [...edge.columns], edge.parent, [...edge.parentColumns]]);
}

async function loadForeignKeyMeta(
  ctx: Context, tables: ReadonlySet<string>,
): Promise<ForeignKeyMeta> {
  const children = [...new Set(RETENTION_EDGES
    .filter((edge) => tables.has(edge.child))
    .map((edge) => edge.child))].sort();
  const results = children.length
    ? await ctx.db.batch<{ id: number; seq: number; table: string; from: string; to: string }>(
      children.map((table) => ctx.db.prepare(`PRAGMA foreign_key_list(${quoteId(table)})`)))
    : [];
  const signatures = new Set<string>();
  const parentsByChild = new Map<string, Set<string>>();
  results.forEach((result, index) => {
    const child = children[index];
    const groups = new Map<string, Array<{ seq: number; table: string; from: string; to: string }>>();
    for (const row of result.results ?? []) {
      const id = String(row.id);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id)!.push({
        seq: Number(row.seq), table: String(row.table), from: String(row.from), to: String(row.to),
      });
    }
    for (const group of groups.values()) {
      const ordered = group.sort((a, b) => a.seq - b.seq);
      const signature = JSON.stringify([
        child, ordered.map((row) => row.from), ordered[0]?.table ?? '',
        ordered.map((row) => row.to),
      ]);
      signatures.add(signature);
      if (ordered[0]?.table && tables.has(ordered[0].table)) {
        if (!parentsByChild.has(child)) parentsByChild.set(child, new Set());
        parentsByChild.get(child)!.add(ordered[0].table);
      }
    }
  });
  return { signatures, parentsByChild };
}

function graphOptions(
  tables: ReadonlySet<string>,
  cutoffs: Partial<Record<RetentionKind, string>>,
  foreignKeys: ForeignKeyMeta,
): GraphOptions {
  const ownByParent = new Map<string, RetentionEdge[]>();
  const holdByParent = new Map<string, RetentionEdge[]>();
  const ownByChild = new Map<string, RetentionEdge[]>();
  const nonFkEdges: RetentionEdge[] = [];
  for (const edge of RETENTION_EDGES) {
    if (!tables.has(edge.child) || !tables.has(edge.parent)) continue;
    const byParent = edge.mode === 'own' ? ownByParent : holdByParent;
    if (!byParent.has(edge.parent)) byParent.set(edge.parent, []);
    byParent.get(edge.parent)!.push(edge);
    if (edge.mode === 'own') {
      if (!ownByChild.has(edge.child)) ownByChild.set(edge.child, []);
      ownByChild.get(edge.child)!.push(edge);
    }
    if (!foreignKeys.signatures.has(edgeSignature(edge))) nonFkEdges.push(edge);
  }
  return {
    tables, cutoffs, ownByParent, holdByParent, ownByChild,
    rootKindByTable: rootKindMap(), nonFkEdges, foreignKeys,
  };
}

async function batchQueries<T extends Record<string, unknown>>(ctx: Context, queries: RetentionQuery[]): Promise<T[]> {
  if (!queries.length) return [];
  const results = await ctx.db.batch<T>(queries.map((query) =>
    ctx.db.prepare(query.sql).bind(...query.args)));
  return results.flatMap((result) => (result.results ?? []) as T[]);
}

interface RetentionQuery { sql: string; args: Value[] }

function queryValueCount(query: RetentionQuery): number {
  let count = 0;
  for (const arg of query.args) {
    if (typeof arg === 'string') {
      try {
        const parsed = JSON.parse(arg) as unknown;
        if (Array.isArray(parsed)) {
          count += parsed.length;
          continue;
        }
      } catch { /* plain values count as one */ }
    }
    count += 1;
  }
  return count;
}

function combineQueries(branches: RetentionQuery[]): RetentionQuery[] {
  const maxBranches = 5;
  const groups = new Map<string, RetentionQuery[]>();
  for (const branch of branches) {
    const key = JSON.stringify(branch.args);
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(branch);
  }
  const combined: RetentionQuery[] = [];
  for (const list of groups.values()) {
    const first = list[0];
    const shareable = Boolean(first) && first.args.length === 1
      && list.every((branch) => branch.args.length === 1
        && branch.sql.split('json_each(?)').length === 2
        && (branch.sql.match(/\?/g)?.length ?? 0) === 1);
    if (shareable) {
      for (let index = 0; index < list.length; index += maxBranches) {
        const slice = list.slice(index, index + maxBranches);
        combined.push({
          sql: slice.map((branch) => branch.sql.replace('json_each(?)', 'json_each(?1)')).join(' UNION ALL '),
          args: [first.args[0]],
        });
      }
      continue;
    }
    let sqls: string[] = [];
    let args: Value[] = [];
    let values = 0;
    const flush = () => {
      if (!sqls.length) return;
      combined.push({ sql: sqls.join(' UNION ALL '), args });
      sqls = [];
      args = [];
      values = 0;
    };
    for (const branch of list) {
      const branchValues = queryValueCount(branch);
      if (sqls.length && (sqls.length >= maxBranches
        || values + branchValues > RETENTION_DELETE_LIMITS.queryValues)) flush();
      sqls.push(branch.sql);
      args.push(...branch.args);
      values += branchValues;
    }
    flush();
  }
  return combined;
}

function edgeMatch(edge: RetentionEdge) {
  return edge.columns.map((column, index) =>
    `c.${quoteId(column)}=p.${quoteId(edge.parentColumns[index] ?? '')}`).join(' AND ');
}

function addRow(group: Group, table: string, rowKey: string) {
  let rows = group.rows.get(table);
  if (!rows) {
    rows = new Set();
    group.rows.set(table, rows);
  }
  if (rows.has(rowKey)) return false;
  rows.add(rowKey);
  return true;
}

function addRoot(group: Group, root: RootRef) {
  addRow(group, root.table, root.rowKey);
  group.roots.set(rootIdentity(root.table, root.rowKey), root);
}

function mergeGroup(target: Group, source: Group) {
  for (const [table, keys] of source.rows) {
    for (const key of keys) addRow(target, table, key);
  }
  for (const [key, root] of source.roots) {
    if (!target.roots.has(key)) target.roots.set(key, root);
  }
}

function groupHasRow(group: Group, table: string, rowKey: string) {
  return group.rows.get(table)?.has(rowKey) ?? false;
}

function mergeUnit(target: Unit, source: Unit, units: Set<Unit>, owner: Map<string, Unit>) {
  if (target === source) return false;
  mergeGroup(target, source);
  for (const [table, keys] of source.rows) {
    for (const key of keys) owner.set(rootIdentity(table, key), target);
  }
  for (const root of source.traceRoots) target.traceRoots.add(root);
  target.blocked = target.blocked || source.blocked;
  target.overLimit = target.overLimit || source.overLimit;
  units.delete(source);
  return true;
}

async function findExpiredRootsForRows(
  ctx: Context, rows: Map<string, Set<string>>, options: GraphOptions,
): Promise<Map<string, RootRef>> {
  const queries: RetentionQuery[] = [];
  for (const [table, keys] of rows) {
    if (table === 'users' || !keys.size) continue;
    const kind = options.rootKindByTable.get(table);
    if (!kind) continue;
    const cutoff = options.cutoffs[kind];
    if (!cutoff) continue;
    const parts = rootPartsWithTables(kind, cutoff, { tables: options.tables })
      .filter((part) => !part.tables || part.tables.includes(table));
    for (const chunk of chunks([...keys], RETENTION_DELETE_LIMITS.queryValues)) {
      for (const part of parts) {
        queries.push({
          sql: `SELECT r.table_name AS table_name, r.id AS id, r.ended_at AS ended_at, r.row_key AS row_key
            FROM (${part.sql}) r
            WHERE r.table_name=? AND r.row_key IN (SELECT value FROM json_each(?))`,
          args: [...part.args, table, JSON.stringify(chunk)],
        });
      }
    }
  }
  const found = await batchQueries<{ table_name: string; id: string; ended_at: string; row_key: string }>(ctx, queries);
  const result = new Map<string, RootRef>();
  for (const row of found) {
    const table = String(row.table_name);
    if (table === 'users') continue;
    const rowKey = String(row.row_key);
    const kind = options.rootKindByTable.get(table);
    if (!kind) continue;
    result.set(rootIdentity(table, rowKey), {
      kind, table, rowKey,
      id: String(row.id),
      endedAt: String(row.ended_at),
    });
  }
  return result;
}

async function ensureRootCache(
  ctx: Context, rows: Map<string, Set<string>>, state: PlanningState, options: GraphOptions,
) {
  const missing = new Map<string, Set<string>>();
  for (const [table, keys] of rows) {
    if (table === 'users') continue;
    for (const key of keys) {
      const id = rootIdentity(table, key);
      if (state.rootCache.has(id)) continue;
      if (!missing.has(table)) missing.set(table, new Set());
      missing.get(table)!.add(key);
    }
  }
  if (!missing.size) return;
  const found = await findExpiredRootsForRows(ctx, missing, options);
  for (const [table, keys] of missing) {
    for (const key of keys) {
      const id = rootIdentity(table, key);
      state.rootCache.set(id, found.get(id) ?? null);
    }
  }
}

function markUnitHeld(unit: Unit, state: PlanningState) {
  for (const [identity, root] of unit.roots) {
    state.heldRoots.add(identity);
    void root;
  }
  for (const [table, keys] of unit.rows) {
    for (const key of keys) addToMapSet(state.heldRows, table, key);
  }
}

async function expandOwnAllUnits(
  ctx: Context, units: Set<Unit>, owner: Map<string, Unit>,
  processed: Map<string, Set<string>>, options: GraphOptions,
) {
  let changedAny = false;
  for (;;) {
    const freshByTable = new Map<string, string[]>();
    for (const unit of units) {
      for (const [table, keys] of unit.rows) {
        let seen = processed.get(table);
        if (!seen) {
          seen = new Set();
          processed.set(table, seen);
        }
        for (const key of keys) {
          if (seen.has(key)) continue;
          seen.add(key);
          if (!freshByTable.has(table)) freshByTable.set(table, []);
          freshByTable.get(table)!.push(key);
        }
      }
    }
    if (!freshByTable.size) break;
    const queries: RetentionQuery[] = [];
    for (const [table, keys] of freshByTable) {
      const edges = options.ownByParent.get(table) ?? [];
      if (!edges.length) continue;
      for (const edge of edges) {
        for (const chunk of chunks(keys, RETENTION_DELETE_LIMITS.queryValues)) {
          const where = edge.when ? ` AND (${edge.when})` : '';
          queries.push({
            sql: `SELECT DISTINCT '${table}' AS parent_table, ${rowKeyExpr('p', table)} AS parent_key,
                '${edge.child}' AS table_name, ${rowKeyExpr('c', edge.child)} AS row_key
              FROM ${quoteId(table)} p JOIN ${quoteId(edge.child)} c ON ${edgeMatch(edge)}
              WHERE ${keyCondition('p', table)}${where}`,
            args: [JSON.stringify(chunk)],
          });
        }
      }
    }
    if (!queries.length) break;
    const found = await batchQueries<{
      parent_table: string; parent_key: string; table_name: string; row_key: string;
    }>(ctx, combineQueries(queries));
    let changed = false;
    for (const row of found) {
      const parentUnit = owner.get(rootIdentity(String(row.parent_table), String(row.parent_key)));
      if (!parentUnit) continue;
      const table = String(row.table_name);
      const key = String(row.row_key);
      const identity = rootIdentity(table, key);
      const existing = owner.get(identity);
      if (existing && existing !== parentUnit) {
        mergeUnit(parentUnit, existing, units, owner);
        changed = true;
        changedAny = true;
        continue;
      }
      if (!groupHasRow(parentUnit, table, key)) {
        addRow(parentUnit, table, key);
        owner.set(identity, parentUnit);
        changed = true;
        changedAny = true;
      } else {
        owner.set(identity, parentUnit);
      }
    }
    if (!changed) break;
  }
  return changedAny;
}

async function holdScanAllUnits(
  ctx: Context, units: Set<Unit>, owner: Map<string, Unit>,
  options: GraphOptions, state: PlanningState,
) {
  for (const unit of units) unit.deps.clear();
  const keysByTable = new Map<string, Set<string>>();
  for (const unit of units) {
    for (const [table, keys] of unit.rows) {
      if (!keys.size) continue;
      if (!keysByTable.has(table)) keysByTable.set(table, new Set());
      for (const key of keys) keysByTable.get(table)!.add(key);
    }
  }
  const queries: RetentionQuery[] = [];
  for (const [table, keySet] of keysByTable) {
    const edges = options.holdByParent.get(table) ?? [];
    if (!edges.length) continue;
    const list = [...keySet];
    for (const edge of edges) {
      for (const chunk of chunks(list, RETENTION_DELETE_LIMITS.queryValues)) {
        const where = edge.when ? ` AND (${edge.when})` : '';
        queries.push({
          sql: `SELECT DISTINCT '${table}' AS parent_table, ${rowKeyExpr('p', table)} AS parent_key,
              '${edge.child}' AS table_name, ${rowKeyExpr('c', edge.child)} AS row_key
            FROM ${quoteId(table)} p JOIN ${quoteId(edge.child)} c ON ${edgeMatch(edge)}
            WHERE ${keyCondition('p', table)}${where}`,
          args: [JSON.stringify(chunk)],
        });
      }
    }
  }
  const found = await batchQueries<{
    parent_table: string; parent_key: string; table_name: string; row_key: string;
  }>(ctx, combineQueries(queries));
  const unresolved = new Map<Unit, Map<string, Set<string>>>();
  for (const row of found) {
    const parentUnit = owner.get(rootIdentity(String(row.parent_table), String(row.parent_key)));
    if (!parentUnit) continue;
    const table = String(row.table_name);
    const key = String(row.row_key);
    const childIdentity = rootIdentity(table, key);
    if (table === 'users' || hasUnavailableRow(state, table, key) || state.heldRoots.has(childIdentity)) {
      parentUnit.blocked = true;
      continue;
    }
    const childUnit = owner.get(childIdentity);
    if (childUnit) {
      if (childUnit !== parentUnit) parentUnit.deps.add(childUnit);
      continue;
    }
    let tableMap = unresolved.get(parentUnit);
    if (!tableMap) {
      tableMap = new Map();
      unresolved.set(parentUnit, tableMap);
    }
    if (!tableMap.has(table)) tableMap.set(table, new Set());
    tableMap.get(table)!.add(key);
  }
  return unresolved;
}

async function traceUnitReferrers(
  ctx: Context, unit: Unit, unresolved: Map<string, Set<string>>,
  state: PlanningState, options: GraphOptions,
): Promise<boolean> {
  if (unit.blocked || unit.overLimit) return false;
  const seenRows = new Set<string>();
  let frontier = new Map<string, Set<string>>();
  for (const [table, keys] of unresolved) {
    for (const key of keys) {
      if (table === 'users' || hasUnavailableRow(state, table, key)
        || state.heldRoots.has(rootIdentity(table, key))) {
        unit.blocked = true;
        return false;
      }
      const id = rootIdentity(table, key);
      if (seenRows.has(id)) continue;
      seenRows.add(id);
      if (seenRows.size > RETENTION_DELETE_LIMITS.expandRows) {
        unit.overLimit = true;
        return false;
      }
      addToMapSet(frontier, table, key);
    }
  }
  let added = false;
  while (frontier.size && !unit.blocked && !unit.overLimit) {
    await ensureRootCache(ctx, frontier, state, options);
    const parentQueryRows = new Map<string, Set<string>>();
    for (const [table, keys] of frontier) {
      for (const key of keys) {
        const identity = rootIdentity(table, key);
        const ownerUnit = state.owner.get(identity);
        if (ownerUnit) {
          if (ownerUnit !== unit) unit.deps.add(ownerUnit);
          continue;
        }
        if (table === 'users' || hasUnavailableRow(state, table, key)
          || state.heldRoots.has(identity)) {
          unit.blocked = true;
          break;
        }
        const root = state.rootCache.get(identity) ?? null;
        if (root) {
          if (root.table === 'users') {
            unit.blocked = true;
            break;
          }
          const rootId = rootIdentity(root.table, root.rowKey);
          if (hasUnavailableRow(state, root.table, root.rowKey) || state.heldRoots.has(rootId)) {
            unit.blocked = true;
            break;
          }
          let rootUnit = state.owner.get(rootId);
          if (rootUnit !== unit && !unit.traceRoots.has(rootId)) {
            if (unit.traceRoots.size >= RETENTION_DELETE_LIMITS.expandRoots) {
              unit.overLimit = true;
              break;
            }
            unit.traceRoots.add(rootId);
          }
          if (!rootUnit) {
            rootUnit = createUnit();
            addRoot(rootUnit, root);
            state.units.add(rootUnit);
            state.owner.set(rootId, rootUnit);
            added = true;
          }
          if (rootUnit !== unit) unit.deps.add(rootUnit);
          continue;
        }
        addToMapSet(parentQueryRows, table, key);
      }
      if (unit.blocked || unit.overLimit) break;
    }
    if (unit.blocked || unit.overLimit) break;
    if (!parentQueryRows.size) break;
    const queries: RetentionQuery[] = [];
    for (const [table, keys] of parentQueryRows) {
      for (const edge of options.ownByChild.get(table) ?? []) {
        for (const chunk of chunks([...keys], RETENTION_DELETE_LIMITS.queryValues)) {
          const where = edge.when ? ` AND (${edge.when})` : '';
          queries.push({
            sql: `SELECT DISTINCT '${table}' AS child_table, ${rowKeyExpr('c', table)} AS child_key,
                '${edge.parent}' AS parent_table, ${rowKeyExpr('p', edge.parent)} AS parent_key
              FROM ${quoteId(table)} c JOIN ${quoteId(edge.parent)} p ON ${edgeMatch(edge)}
              WHERE ${keyCondition('c', table)}${where}`,
            args: [JSON.stringify(chunk)],
          });
        }
      }
    }
    const found = queries.length ? await batchQueries<{
      child_table: string; child_key: string; parent_table: string; parent_key: string;
    }>(ctx, combineQueries(queries)) : [];
    const withParent = new Set<string>();
    const next = new Map<string, Set<string>>();
    for (const row of found) {
      const childTable = String(row.child_table);
      const childKey = String(row.child_key);
      withParent.add(rootIdentity(childTable, childKey));
      const parentTable = String(row.parent_table);
      const parentKey = String(row.parent_key);
      const parentId = rootIdentity(parentTable, parentKey);
      if (seenRows.has(parentId)) continue;
      seenRows.add(parentId);
      if (seenRows.size > RETENTION_DELETE_LIMITS.expandRows) {
        unit.overLimit = true;
        break;
      }
      addToMapSet(next, parentTable, parentKey);
    }
    if (unit.overLimit) break;
    for (const [table, keys] of parentQueryRows) {
      for (const key of keys) {
        if (!withParent.has(rootIdentity(table, key))) {
          unit.blocked = true;
          break;
        }
      }
      if (unit.blocked) break;
    }
    if (unit.blocked) break;
    frontier = next;
  }
  return added;
}

function traceRowsExceeded(unit: Unit, owner: Map<string, Unit>) {
  if (unit.traceRoots.size > RETENTION_DELETE_LIMITS.expandRoots) return true;
  let rows = 0;
  const counted = new Set<Unit>();
  for (const identity of unit.traceRoots) {
    const traced = owner.get(identity);
    if (!traced || traced === unit || counted.has(traced)) continue;
    counted.add(traced);
    for (const keys of traced.rows.values()) rows += keys.size;
    if (rows > RETENTION_DELETE_LIMITS.expandRows) return true;
  }
  return false;
}

function stronglyConnectedComponents(nodes: Unit[], deps: Map<Unit, Unit[]>): Unit[][] {
  const visited = new Set<Unit>();
  const order: Unit[] = [];
  for (const start of nodes) {
    if (visited.has(start)) continue;
    const stack: Array<[Unit, number]> = [[start, 0]];
    visited.add(start);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const [node, index] = frame;
      const list = deps.get(node) ?? [];
      if (index < list.length) {
        frame[1] += 1;
        const next = list[index];
        if (!visited.has(next)) {
          visited.add(next);
          stack.push([next, 0]);
        }
      } else {
        order.push(node);
        stack.pop();
      }
    }
  }
  const reverse = new Map<Unit, Unit[]>();
  for (const node of nodes) {
    for (const dep of deps.get(node) ?? []) {
      if (!reverse.has(dep)) reverse.set(dep, []);
      reverse.get(dep)!.push(node);
    }
  }
  const assigned = new Set<Unit>();
  const components: Unit[][] = [];
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const start = order[index];
    if (assigned.has(start)) continue;
    const component: Unit[] = [];
    const stack = [start];
    assigned.add(start);
    while (stack.length) {
      const node = stack.pop()!;
      component.push(node);
      for (const next of reverse.get(node) ?? []) {
        if (!assigned.has(next)) {
          assigned.add(next);
          stack.push(next);
        }
      }
    }
    components.push(component);
  }
  return components;
}

function taskStats(task: DeletionTask) {
  let rows = 0;
  for (const keys of task.group.rows.values()) rows += keys.size;
  return { roots: task.group.roots.size, rows };
}

function isLeafTask(task: DeletionTask, stats: { roots: number; rows: number }) {
  if (stats.rows !== stats.roots) return false;
  for (const root of task.group.roots.values()) {
    if (root.kind !== 'audit' && root.kind !== 'record') return false;
  }
  return true;
}

function scheduleDeletionTasks(tasks: DeletionTask[]): DeletionTask[][] {
  let pending = [...tasks];
  const scheduled = new Set<DeletionTask>();
  const batches: DeletionTask[][] = [];
  const stats = new Map<DeletionTask, { roots: number; rows: number }>();
  for (const task of tasks) stats.set(task, taskStats(task));
  while (pending.length) {
    const ready = pending.filter((task) =>
      [...task.deps].every((dep) => scheduled.has(dep)));
    if (!ready.length) throw new Error('Dependency cycle was not collapsed');
    const leafReady = ready.filter((task) => isLeafTask(task, stats.get(task)!));
    const useLeaf = leafReady.length > 0;
    const candidates = useLeaf ? leafReady : ready;
    const capRoots = useLeaf ? RETENTION_DELETE_LIMITS.leafBatchRoots : RETENTION_DELETE_LIMITS.batchRoots;
    let current: DeletionTask[] = [];
    let currentRoots = 0;
    let currentRows = 0;
    const flush = () => {
      if (!current.length) return;
      batches.push(current);
      for (const task of current) scheduled.add(task);
      current = [];
      currentRoots = 0;
      currentRows = 0;
    };
    for (const task of candidates) {
      const item = stats.get(task)!;
      if (item.roots > capRoots || item.rows > RETENTION_DELETE_LIMITS.batchRows) {
        flush();
        batches.push([task]);
        scheduled.add(task);
        continue;
      }
      if (current.length && (currentRoots + item.roots > capRoots
        || currentRows + item.rows > RETENTION_DELETE_LIMITS.batchRows)) flush();
      current.push(task);
      currentRoots += item.roots;
      currentRows += item.rows;
    }
    flush();
    pending = pending.filter((task) => !scheduled.has(task));
  }
  return batches;
}

function foreignKeyDeleteOrder(tables: Set<string>, meta: ForeignKeyMeta) {
  const list = [...tables].sort();
  const children = new Map<string, Set<string>>();
  for (const table of tables) children.set(table, new Set());
  for (const child of list) {
    for (const parent of meta.parentsByChild.get(child) ?? []) {
      if (!tables.has(parent) || parent === child) continue;
      // The articles <-> article_versions FKs are deferrable; immediate version
      // rows must still be deleted before the article pointer.
      if (child === 'articles' && parent === 'article_versions') continue;
      children.get(parent)!.add(child);
    }
  }
  const order: string[] = [];
  const visited = new Set<string>();
  const visit = (table: string) => {
    if (visited.has(table)) return;
    visited.add(table);
    for (const child of children.get(table) ?? []) visit(child);
    order.push(table);
  };
  for (const table of list) visit(table);
  return order;
}

function retentionTargetExpr(table: string): string | null {
  switch (table) {
    case 'article_versions': return "t.article_id || ':' || t.version";
    case 'assets': case 'saas_licenses': case 'support_groups':
    case 'reply_templates': case 'ticket_schedules': case 'support_proposal_templates':
      return 't.id';
    case 'delivery_destinations': return "t.user_id || ':' || t.channel";
    case 'report_recipients': return 't.user_id';
    case 'oncall_rotations': return 't.group_id';
    case 'integration_external_ids': return "t.source || ':' || t.resource_type || ':' || t.external_id";
    case 'surf_df_drafts': return 't.id';
    case 'surf_df_publications': return "t.id || ':' || t.revision";
    case 'surf_mock_accounts': return 't.external_id';
    case 'surf_mock_apps': return 't.app_id';
    default: return null;
  }
}

async function loadTargetIds(
  ctx: Context, rows: Map<string, Set<string>>, tables: ReadonlySet<string>,
) {
  const byTable = new Map<string, Set<string>>();
  const groupedQueries: Array<{ table: string; query: RetentionQuery }> = [];
  for (const [table, keys] of rows) {
    const expr = retentionTargetExpr(table);
    if (!expr || !tables.has(table) || !keys.size) continue;
    for (const chunk of chunks([...keys], RETENTION_DELETE_LIMITS.queryValues)) {
      groupedQueries.push({
        table,
        query: {
          sql: `SELECT DISTINCT ${expr} AS target_id FROM ${quoteId(table)} t
            WHERE ${keyCondition('t', table)}`,
          args: [JSON.stringify(chunk)],
        },
      });
    }
  }
  if (!groupedQueries.length) return byTable;
  const grouped = await ctx.db.batch<{ target_id: string }>(
    groupedQueries.map((item) => ctx.db.prepare(item.query.sql).bind(...item.query.args)));
  groupedQueries.forEach((item, i) => {
    if (!byTable.has(item.table)) byTable.set(item.table, new Set());
    for (const row of grouped[i]?.results ?? []) {
      if (row.target_id !== null && row.target_id !== undefined) {
        byTable.get(item.table)!.add(String(row.target_id));
      }
    }
  });
  return byTable;
}

/** Counts the distinct files of a batch inside its own commit, as the queue does. */
function fileCountSql(rows: Map<string, Set<string>>, tables: ReadonlySet<string>) {
  const branches: string[] = [];
  const args: Value[] = [];
  for (const [table, column] of [
    ['attachments', 'staging_key'], ['attachments', 'object_key'], ['policy_versions', 'object_key'],
  ] as const) {
    if (!rows.get(table)?.size || !tables.has(table)) continue;
    branches.push(`SELECT t.${column} AS object_key FROM ${table} t
      WHERE t.${column} IS NOT NULL AND ${keyCondition('t', table)}`);
    args.push(JSON.stringify([...rows.get(table)!]));
  }
  return branches.length
    ? { sql: `(SELECT count(*) FROM (${branches.join(' UNION ')}))`, args } : { sql: '0', args };
}

function queueFileKeysStatements(
  ctx: Context, plan: BatchPlan, options: GraphOptions, nowIso: string, event: string,
) {
  const branches: string[] = [];
  if (options.tables.has('attachments') && plan.rows.has('attachments')) {
    const condition = expiredRowLiteralCondition('a', 'attachments');
    branches.push(`SELECT a.staging_key AS object_key FROM attachments a
      WHERE a.staging_key IS NOT NULL AND ${condition}`);
    branches.push(`SELECT a.object_key AS object_key FROM attachments a
      WHERE a.object_key IS NOT NULL AND ${condition}`);
  }
  if (options.tables.has('policy_versions') && plan.rows.has('policy_versions')) {
    const condition = expiredRowLiteralCondition('p', 'policy_versions');
    branches.push(`SELECT p.object_key AS object_key FROM policy_versions p
      WHERE p.object_key IS NOT NULL AND ${condition}`);
  }
  if (!branches.length) return [];
  return [statement(ctx, `INSERT INTO retention_files
    (object_key,queued_at,attempts,last_attempt_at)
    SELECT object_key,?,0,NULL FROM (${branches.join(' UNION ')})
    WHERE ${committed}
    ON CONFLICT(object_key) DO UPDATE SET queued_at=min(queued_at, excluded.queued_at)`, nowIso, event)];
}

interface BatchPlan {
  groups: Group[];
  roots: RootRef[];
  rows: Map<string, Set<string>>;
  rootsByKind: Map<string, number>;
}

function summarizeBatch(groups: Group[]): BatchPlan {
  const rows = new Map<string, Set<string>>();
  const roots: RootRef[] = [];
  const rootSeen = new Set<string>();
  const rootsByKind = new Map<string, number>();
  for (const group of groups) {
    for (const [table, keys] of group.rows) {
      if (!rows.has(table)) rows.set(table, new Set());
      for (const key of keys) rows.get(table)!.add(key);
    }
    for (const root of group.roots.values()) {
      const identity = rootIdentity(root.table, root.rowKey);
      if (rootSeen.has(identity)) continue;
      rootSeen.add(identity);
      roots.push(root);
      rootsByKind.set(root.kind, (rootsByKind.get(root.kind) ?? 0) + 1);
    }
  }
  return { groups, roots, rows, rootsByKind };
}

const ROOT_MARKER_PREFIX = '#retention-root#';

function rootMarkerTable(table: string) {
  return ROOT_MARKER_PREFIX + table;
}

function retentionStateUpdate(ctx: Context, table: string, keys: Set<string>, event: string) {
  const statements: D1PreparedStatement[] = [];
  for (const chunk of chunks([...keys], RETENTION_DELETE_LIMITS.queryValues)) {
    statements.push(statement(ctx, `INSERT INTO retention_expired(table_name,row_key)
      SELECT json_extract(value,'$.t'),json_extract(value,'$.k')
      FROM json_each(?) WHERE ${committed}`,
    JSON.stringify(chunk.map((key) => ({ t: table, k: key }))), event));
  }
  return statements;
}

function retentionCutoffUpdate(
  kinds: Iterable<string>, cutoffs: Partial<Record<RetentionKind, string>>,
): { sql: string; args: Value[] } {
  const entries: Array<[string, string]> = [];
  for (const kind of new Set(kinds)) {
    const cutoff = cutoffs[kind as RetentionKind];
    if (cutoff) entries.push([kind, cutoff]);
  }
  if (!entries.length) return { sql: '', args: [] };
  const base = 'deleted_cutoffs';
  const fields: string[] = [];
  const args: Value[] = [];
  for (const [kind, cutoff] of entries.sort(([a], [b]) => a.localeCompare(b))) {
    fields.push(`'${kind}', CASE WHEN json_extract(${base}, '$.${kind}') IS NOT NULL
      AND json_extract(${base}, '$.${kind}') >= ? THEN json_extract(${base}, '$.${kind}') ELSE ? END`);
    args.push(cutoff, cutoff);
  }
  return {
    sql: `, deleted_cutoffs=json_patch(${base}, json_object(${fields.join(', ')}))`,
    args,
  };
}

function plannedRowCondition(alias: string, table: string) {
  return `${rowKeyExpr(alias, table)} IN
    (SELECT row_key FROM retention_expired WHERE table_name='${table}')`;
}

function ownRowUnconnectedCondition(table: string, plan: BatchPlan, options: GraphOptions) {
  const edges = (options.ownByChild.get(table) ?? [])
    .filter((edge) => options.tables.has(edge.parent) && plan.rows.has(edge.parent));
  const matches = edges.map((edge) => {
    const when = edge.when ? ` AND (${edge.when})` : '';
    return `EXISTS (
      SELECT 1 FROM ${quoteId(edge.parent)} p
      WHERE ${edgeMatch(edge)}
        AND ${plannedRowCondition('p', edge.parent)}${when}
    )`;
  });
  const connected = matches.length ? `(${matches.join(' OR ')})` : '0';
  return `NOT EXISTS (
    SELECT 1 FROM ${quoteId(table)} c
    WHERE ${plannedRowCondition('c', table)}
      AND NOT EXISTS (
        SELECT 1 FROM retention_expired r
        WHERE r.table_name='${rootMarkerTable(table)}' AND r.row_key=${rowKeyExpr('c', table)}
      )
      AND NOT ${connected}
  )`;
}

function expiredRowCondition(alias: string, table: string) {
  if (WITHOUT_ROWID_KEYS[table]?.length) {
    return `${rowKeyExpr(alias, table)} IN (SELECT row_key FROM retention_expired WHERE table_name=?)`;
  }
  return `${alias}.rowid IN (SELECT CAST(row_key AS INTEGER) FROM retention_expired WHERE table_name=?)`;
}

function expiredRowLiteralCondition(alias: string, table: string) {
  if (WITHOUT_ROWID_KEYS[table]?.length) {
    return `${rowKeyExpr(alias, table)} IN (SELECT row_key FROM retention_expired WHERE table_name='${table}')`;
  }
  return `${alias}.rowid IN (SELECT CAST(row_key AS INTEGER) FROM retention_expired WHERE table_name='${table}')`;
}

function notExpiredRowLiteralCondition(alias: string, table: string) {
  if (WITHOUT_ROWID_KEYS[table]?.length) {
    return `NOT EXISTS (SELECT 1 FROM retention_expired e
      WHERE e.table_name='${table}' AND e.row_key=${rowKeyExpr(alias, table)})`;
  }
  return `${alias}.rowid NOT IN (SELECT CAST(row_key AS INTEGER) FROM retention_expired WHERE table_name='${table}')`;
}

function nonFkCheckConditions(plan: BatchPlan, options: GraphOptions) {
  const conditions: string[] = [];
  for (const edge of options.nonFkEdges) {
    if (!plan.rows.get(edge.parent)?.size) continue;
    if (!options.tables.has(edge.child) || !options.tables.has(edge.parent)) continue;
    const where = edge.when ? ` AND (${edge.when})` : '';
    conditions.push(`NOT EXISTS (
      SELECT 1 FROM ${quoteId(edge.parent)} p JOIN ${quoteId(edge.child)} c ON ${edgeMatch(edge)}
      WHERE ${expiredRowLiteralCondition('p', edge.parent)}${where}
        AND ${notExpiredRowLiteralCondition('c', edge.child)}
    )`);
  }
  return conditions;
}

async function executeDeletionGroups(
  ctx: Context, plan: BatchPlan, tasks: DeletionTask[], options: GraphOptions,
  nowIso: string, day: string,
): Promise<{ deletedByKind: Map<string, number>; rows: number }> {
  const targetIds = await loadTargetIds(ctx, plan.rows, options.tables);
  const order = foreignKeyDeleteOrder(new Set(plan.rows.keys()), options.foreignKeys);
  const fields: string[] = [];
  const detailArgs: Value[] = [];
  for (const [kind, count] of [...plan.rootsByKind.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    fields.push(`'${kind}',?`);
    detailArgs.push(count);
  }
  const fileCount = fileCountSql(plan.rows, options.tables);
  fields.push(`'files',${fileCount.sql}`);
  detailArgs.push(...fileCount.args);
  const detail = `json_object(${fields.join(',')})`;
  const cutoffUpdate = retentionCutoffUpdate(plan.rootsByKind.keys(), options.cutoffs);
  const rootPlan = plan;
  const batchId = crypto.randomUUID();
  const operationId = `retention.delete:${batchId}`;
  const committedResult = await commit(ctx, {
    operationId,
    receiptInBatch: true,
    action: 'retention.delete',
    target: 'retention:delete',
    input: [day, batchId, tasks.length],
    now: nowIso,
    gate: `SELECT 1 FROM ${actorSource(ctx)} WHERE ${activeActor} AND u.role='admin'`,
    gateArgs: [ctx.actor.id],
    detail,
    detailArgs,
    write: (event, now) => {
      const statements: D1PreparedStatement[] = [];
      for (const [table, keys] of rootPlan.rows) {
        statements.push(...retentionStateUpdate(ctx, table, keys, event));
      }
      const rootsByTable = new Map<string, Set<string>>();
      for (const root of rootPlan.roots) {
        let keys = rootsByTable.get(root.table);
        if (!keys) {
          keys = new Set();
          rootsByTable.set(root.table, keys);
        }
        keys.add(root.rowKey);
      }
      for (const [table, keys] of rootsByTable) {
        statements.push(...retentionStateUpdate(ctx, rootMarkerTable(table), keys, event));
      }
      // Root rows must still be expired at commit time.
      const rootsByKindTable = new Map<string, Map<string, Set<string>>>();
      for (const root of rootPlan.roots) {
        if (!rootsByKindTable.has(root.kind)) rootsByKindTable.set(root.kind, new Map());
        const byTable = rootsByKindTable.get(root.kind)!;
        if (!byTable.has(root.table)) byTable.set(root.table, new Set());
        byTable.get(root.table)!.add(root.rowKey);
      }
      for (const [kind, byTable] of rootsByKindTable) {
        const cutoff = options.cutoffs[kind as RetentionKind];
        if (!cutoff) continue;
        const parts = rootPartsWithTables(kind as RetentionKind, cutoff, { tables: options.tables });
        for (const [table, keys] of byTable) {
          const relevant = parts.filter((part) => !part.tables || part.tables.includes(table));
          for (const chunk of chunks([...keys], RETENTION_DELETE_LIMITS.queryValues)) {
            const select = relevant.map((part) =>
              `SELECT r.row_key AS row_key FROM (${part.sql}) r
               WHERE r.table_name=? AND r.row_key IN (SELECT value FROM json_each(?))`).join(' UNION ALL ');
            if (!select) {
              statements.push(statement(ctx, `INSERT INTO retention_checks(ok)
                SELECT CASE WHEN 0 THEN 1 ELSE 0 END WHERE ${committed}`, event));
              continue;
            }
            const args: Value[] = [];
            for (const part of relevant) {
              args.push(...part.args, table, JSON.stringify(chunk));
            }
            statements.push(statement(ctx, `INSERT INTO retention_checks(ok)
              SELECT CASE WHEN (
                SELECT count(DISTINCT row_key) FROM (${select}) r
              ) = ? THEN 1 ELSE 0 END WHERE ${committed}`,
            ...args, chunk.length, event));
          }
        }
      }
      // Planned row counts must still match.
      for (const [table, keys] of rootPlan.rows) {
        statements.push(statement(ctx, `INSERT INTO retention_checks(ok)
          SELECT CASE WHEN (
            SELECT count(*) FROM ${quoteId(table)} t
            WHERE ${expiredRowCondition('t', table)}
          ) = ? THEN 1 ELSE 0 END WHERE ${committed}`,
        table, keys.size, event));
      }
      // Non-root rows must still be connected to a listed parent through an
      // ownership edge. Roots are only rechecked for expiry above.
      for (const [table, keys] of rootPlan.rows) {
        if (!options.tables.has(table)) continue;
        const rootCount = rootsByTable.get(table)?.size ?? 0;
        if (rootCount >= keys.size) continue;
        statements.push(statement(ctx, `INSERT INTO retention_checks(ok)
          SELECT CASE WHEN (${ownRowUnconnectedCondition(table, rootPlan, options)})
          THEN 1 ELSE 0 END WHERE ${committed}`, event));
      }
      // Non-foreign-key own/hold edges must have no unlisted referencing rows.
      const nonFkConditions = nonFkCheckConditions(rootPlan, options);
      if (nonFkConditions.length) {
        statements.push(statement(ctx, `INSERT INTO retention_checks(ok)
          SELECT CASE WHEN (${nonFkConditions.join(' AND ')}) THEN 1 ELSE 0 END
          WHERE ${committed}`, event));
      }
      // Queue R2 objects from the rows in this batch, not plan-time values.
      statements.push(...queueFileKeysStatements(ctx, rootPlan, options, now, event));
      // Delete children before parents.
      for (const table of order) {
        const condition = WITHOUT_ROWID_KEYS[table]?.length
          ? `${rowKeyNoAlias(table)} IN
              (SELECT row_key FROM retention_expired WHERE table_name=? AND ${committed})`
          : `rowid IN
              (SELECT CAST(row_key AS INTEGER) FROM retention_expired WHERE table_name=? AND ${committed})`;
        statements.push(statement(ctx, `DELETE FROM ${quoteId(table)} WHERE ${condition}`, table, event));
      }
      // Clear the matching retention_ends rows.
      for (const [table, keys] of targetIds) {
        for (const chunk of chunks([...keys], RETENTION_DELETE_LIMITS.queryValues)) {
          statements.push(statement(ctx, `DELETE FROM retention_ends
            WHERE table_name=? AND target_id IN (SELECT value FROM json_each(?)) AND ${committed}`,
          table, JSON.stringify(chunk), event));
        }
      }
      statements.push(statement(ctx, `DELETE FROM retention_expired WHERE ${committed}`, event));
      statements.push(statement(ctx, `DELETE FROM retention_checks WHERE ${committed}`, event));
      statements.push(statement(ctx, `UPDATE retention_state
        SET last_deleted_at=?, updated_at=?${cutoffUpdate.sql}
        WHERE singleton=1 AND ${committed}`,
      now, now, ...cutoffUpdate.args, event));
      return statements;
    },
  });
  if (committedResult.replay) throw new ReplayError();
  let rows = 0;
  for (const keys of plan.rows.values()) rows += keys.size;
  return { deletedByKind: plan.rootsByKind, rows };
}

interface TaskOutcome {
  succeeded: DeletionTask[];
  failed: DeletionTask[];
  unprocessed: DeletionTask[];
  deletedByKind: Map<string, number>;
  rows: number;
  failureCount: number;
  stopped: 'deadline' | 'auth' | null;
}

function emptyOutcome(): TaskOutcome {
  return {
    succeeded: [], failed: [], unprocessed: [], deletedByKind: new Map(),
    rows: 0, failureCount: 0, stopped: null,
  };
}

function mergeOutcomes(left: TaskOutcome, right: TaskOutcome): TaskOutcome {
  const deletedByKind = new Map(left.deletedByKind);
  for (const [key, value] of right.deletedByKind) {
    deletedByKind.set(key, (deletedByKind.get(key) ?? 0) + value);
  }
  return {
    succeeded: [...left.succeeded, ...right.succeeded],
    failed: [...left.failed, ...right.failed],
    unprocessed: [...left.unprocessed, ...right.unprocessed],
    deletedByKind,
    rows: left.rows + right.rows,
    failureCount: left.failureCount + right.failureCount,
    stopped: left.stopped ?? right.stopped,
  };
}

function logDeleteFailure() {
  console.error(JSON.stringify({ code: 'RETENTION_DELETE_FAILED' }));
}

async function runDeletionTasks(
  ctx: Context, tasks: DeletionTask[], options: GraphOptions,
  nowIso: string, day: string, started: number, dayMsLimit: number,
  allowOverDeadline = false,
): Promise<TaskOutcome> {
  if (!tasks.length) return emptyOutcome();
  if (!allowOverDeadline && Date.now() - started >= dayMsLimit) {
    return { ...emptyOutcome(), unprocessed: tasks, stopped: 'deadline' };
  }
  try {
    const plan = summarizeBatch(tasks.map((task) => task.group));
    const result = await executeDeletionGroups(ctx, plan, tasks, options, nowIso, day);
    return {
      succeeded: tasks, failed: [], unprocessed: [],
      deletedByKind: result.deletedByKind, rows: result.rows,
      failureCount: 0, stopped: null,
    };
  } catch (error) {
    if (error instanceof ReplayError) {
      logDeleteFailure();
      return { ...emptyOutcome(), failed: tasks, failureCount: 1 };
    }
    const status = typeof error === 'object' && error !== null && 'status' in error
      ? Number((error as { status?: unknown }).status) : NaN;
    if ((error instanceof HttpError || Number.isFinite(status)) && status === 409) {
      logDeleteFailure();
      return { ...emptyOutcome(), failed: tasks, failureCount: 1, stopped: 'auth' };
    }
    if (tasks.length > 1) {
      const middle = Math.ceil(tasks.length / 2);
      const left = await runDeletionTasks(
        ctx, tasks.slice(0, middle), options, nowIso, day, started, dayMsLimit, allowOverDeadline,
      );
      if (left.stopped) {
        const right = { ...emptyOutcome(), unprocessed: tasks.slice(middle), stopped: left.stopped };
        return mergeOutcomes(left, right);
      }
      const right = await runDeletionTasks(
        ctx, tasks.slice(middle), options, nowIso, day, started, dayMsLimit, allowOverDeadline,
      );
      return mergeOutcomes(left, right);
    }
    logDeleteFailure();
    return { ...emptyOutcome(), failed: tasks, failureCount: 1 };
  }
}

interface UserBatchResult {
  succeeded: string[];
  failed: string[];
  unprocessed: string[];
  stopped: 'deadline' | 'auth' | null;
}

function emptyUserBatch(): UserBatchResult {
  return { succeeded: [], failed: [], unprocessed: [], stopped: null };
}

async function runUserBatch(
  ctx: Context, ids: string[], started: number, dayMsLimit: number,
  action: (batch: string[]) => Promise<void>,
  allowOverDeadline = false,
): Promise<UserBatchResult> {
  if (!ids.length) return emptyUserBatch();
  if (!allowOverDeadline && Date.now() - started >= dayMsLimit) {
    return { ...emptyUserBatch(), unprocessed: [...ids], stopped: 'deadline' };
  }
  try {
    await action(ids);
    return { ...emptyUserBatch(), succeeded: [...ids] };
  } catch (error) {
    if (error instanceof ReplayError) {
      logDeleteFailure();
      return { ...emptyUserBatch(), failed: [...ids] };
    }
    const status = typeof error === 'object' && error !== null && 'status' in error
      ? Number((error as { status?: unknown }).status) : NaN;
    if ((error instanceof HttpError || Number.isFinite(status)) && status === 409) {
      logDeleteFailure();
      return { ...emptyUserBatch(), failed: [...ids], stopped: 'auth' };
    }
    if (ids.length > 1) {
      const middle = Math.ceil(ids.length / 2);
      const left = await runUserBatch(
        ctx, ids.slice(0, middle), started, dayMsLimit, action, allowOverDeadline,
      );
      if (left.stopped) {
        return {
          succeeded: left.succeeded,
          failed: left.failed,
          unprocessed: [...left.unprocessed, ...ids.slice(middle)],
          stopped: left.stopped,
        };
      }
      const right = await runUserBatch(
        ctx, ids.slice(middle), started, dayMsLimit, action, allowOverDeadline,
      );
      return {
        succeeded: [...left.succeeded, ...right.succeeded],
        failed: [...left.failed, ...right.failed],
        unprocessed: [...left.unprocessed, ...right.unprocessed],
        stopped: right.stopped,
      };
    }
    logDeleteFailure();
    return { ...emptyUserBatch(), failed: [...ids] };
  }
}

async function loadErasedUserIds(ctx: Context, ids: string[]) {
  const result = new Set<string>();
  if (!ids.length) return result;
  const queries: RetentionQuery[] = chunks(ids, RETENTION_DELETE_LIMITS.queryValues).map((chunk) => ({
    sql: `SELECT user_id FROM retention_erased WHERE user_id IN (SELECT value FROM json_each(?))`,
    args: [JSON.stringify(chunk)],
  }));
  const found = await batchQueries<{ user_id: string }>(ctx, queries);
  for (const row of found) result.add(String(row.user_id));
  return result;
}

async function loadUserAttachedCounts(
  ctx: Context, options: GraphOptions, ids: string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (!ids.length) return counts;
  const columns: Array<[string, string]> = [
    ['memberships', 'user_id'], ['catalog_managers', 'user_id'],
    ['delivery_preferences', 'user_id'], ['delivery_destinations', 'user_id'],
    ['report_recipients', 'user_id'], ['integration_ai_preferences', 'user_id'],
    ['surf_entra_bindings', 'user_id'], ['surf_scim_users', 'user_id'],
    ['surf_case_viewers', 'user_id'], ['local_sessions', 'user_id'],
  ];
  const queries: RetentionQuery[] = [];
  for (const part of chunks(ids, RETENTION_DELETE_LIMITS.queryValues)) {
    const idsJson = JSON.stringify(part);
    for (const [table, column] of columns) {
      if (!options.tables.has(table)) continue;
      queries.push({
        sql: `SELECT ${quoteId(column)} AS user_id, count(*) AS n
          FROM ${quoteId(table)}
          WHERE ${quoteId(column)} IN (SELECT value FROM json_each(?))
          GROUP BY ${quoteId(column)}`,
        args: [idsJson],
      });
    }
    if (options.tables.has('surf_scim_users')
      && options.tables.has('surf_scim_group_members')) {
      queries.push({
        sql: `SELECT su.user_id AS user_id, count(*) AS n
          FROM surf_scim_group_members gm
          JOIN surf_scim_users su ON su.id=gm.scim_user_id
          WHERE su.user_id IN (SELECT value FROM json_each(?))
          GROUP BY su.user_id`,
        args: [idsJson],
      });
    }
    if (options.tables.has('local_sessions') && options.tables.has('surf_oidc_sessions')) {
      queries.push({
        sql: `SELECT ls.user_id AS user_id, count(*) AS n
          FROM surf_oidc_sessions os
          JOIN local_sessions ls ON ls.token=os.token
          WHERE ls.user_id IN (SELECT value FROM json_each(?))
          GROUP BY ls.user_id`,
        args: [idsJson],
      });
    }
  }
  const found = await batchQueries<{ user_id: string; n: number }>(ctx, queries);
  for (const row of found) {
    const id = String(row.user_id);
    counts.set(id, (counts.get(id) ?? 0) + Number(row.n));
  }
  return counts;
}

async function referencedUserIds(ctx: Context, options: GraphOptions, ids: string[]) {
  const referenced = new Set<string>();
  if (!ids.length) return referenced;
  const edges = options.holdByParent.get('users') ?? [];
  const queries: RetentionQuery[] = [];
  for (const edge of edges) {
    const column = edge.columns[0];
    if (!column || !options.tables.has(edge.child)) continue;
    for (const chunk of chunks(ids, RETENTION_DELETE_LIMITS.queryValues)) {
      const where = edge.when ? ` AND (${edge.when})` : '';
      queries.push({
        sql: `SELECT DISTINCT c.${quoteId(column)} AS user_id
          FROM ${quoteId(edge.child)} c
          WHERE c.${quoteId(column)} IN (SELECT value FROM json_each(?))${where}`,
        args: [JSON.stringify(chunk)],
      });
    }
  }
  queries.push({
    sql: `SELECT r.value AS user_id FROM json_each(?) r
      WHERE NOT (${notNamedInSettings('users', 'r.value', options.tables)})`,
    args: [JSON.stringify(ids)],
  });
  const found = await batchQueries<{ user_id: string }>(ctx, combineQueries(queries));
  for (const row of found) {
    if (row.user_id !== null && row.user_id !== undefined) referenced.add(String(row.user_id));
  }
  return referenced;
}

async function fetchUserRoots(
  ctx: Context, cursor: Cursor | null, options: GraphOptions, cutoff: string, limit: number,
) {
  const parts = rootPartsWithTables('user', cutoff, { tables: options.tables })
    .filter((part) => part.tables?.includes('users'));
  if (!parts.length) return { roots: [] as RootRef[], exhausted: true };
  const useCursor = Boolean(cursor && cursor.table === 'users');
  const where = useCursor ? ' AND (r.ended_at,r.table_name,r.id,r.row_key) > (?,?,?,?)' : '';
  const queries: RetentionQuery[] = parts.map((part) => {
    const args: Value[] = [...part.args];
    if (useCursor && cursor) args.push(cursor.endedAt, cursor.table, cursor.id, cursor.rowKey);
    args.push(limit);
    return {
      sql: `SELECT r.table_name AS table_name, r.id AS id, r.ended_at AS ended_at, r.row_key AS row_key
        FROM (${part.sql}) r
        WHERE r.table_name='users' AND r.row_key IS NOT NULL${where}
        ORDER BY r.ended_at, r.table_name, r.id, r.row_key LIMIT ?`,
      args,
    };
  });
  const found = await batchQueries<{ table_name: string; id: string; ended_at: string; row_key: string }>(ctx, queries);
  const roots: RootRef[] = found.map((row) => ({
    kind: 'user' as const,
    table: String(row.table_name),
    rowKey: String(row.row_key),
    id: String(row.id),
    endedAt: String(row.ended_at),
  }));
  return { roots, exhausted: roots.length < limit };
}

function userGateCondition(ctx: Context) {
  return {
    sql: `SELECT 1 FROM ${actorSource(ctx)} WHERE ${activeActor} AND u.role='admin'`,
    args: [ctx.actor.id],
  };
}

async function commitUserErasure(
  ctx: Context, ids: string[], options: GraphOptions,
  nowIso: string, day: string,
) {
  const idsJson = JSON.stringify(ids);
  const cutoff = options.cutoffs.user ?? '';
  const cutoffUpdate = retentionCutoffUpdate(['user'], options.cutoffs);
  const batchId = crypto.randomUUID();
  const gate = userGateCondition(ctx);
  await commit(ctx, {
    operationId: `retention.delete:${batchId}`,
    receiptInBatch: true,
    action: 'retention.delete',
    target: 'retention:delete',
    input: [day, batchId, 'erasedUsers', ids.length],
    now: nowIso,
    gate: gate.sql,
    gateArgs: gate.args,
    detail: `json_object('erasedUsers', ?)`,
    detailArgs: [ids.length],
    write: (event, now) => {
      const statements: D1PreparedStatement[] = [];
      statements.push(statement(ctx, `INSERT INTO retention_checks(ok)
        SELECT CASE WHEN (
          SELECT count(*) FROM users u
          JOIN retention_ends re ON re.table_name='users' AND re.target_id=u.id
          WHERE u.id IN (SELECT value FROM json_each(?))
            AND u.active=0
            AND re.ended_at IS NOT NULL AND re.ended_at <= ?
            AND u.id NOT IN ('system-scheduler','surf-assist')
        ) = ? THEN 1 ELSE 0 END WHERE ${committed}`,
      idsJson, cutoff, ids.length, event));
      statements.push(statement(ctx, `UPDATE users
        SET name='削除済みの利用者', email=NULL, job_title=NULL, department=NULL, manager_id=NULL,
          issuer='urn:surf:deleted', subject=id, version=version+1, updated_at=?
        WHERE id IN (SELECT value FROM json_each(?))
          AND active=0 AND id NOT IN ('system-scheduler','surf-assist')
          AND NOT EXISTS (SELECT 1 FROM retention_erased e WHERE e.user_id=users.id)
          AND ${committed}`,
      now, idsJson, event));
      const deleteChild = (table: string, column = 'user_id') => {
        if (!options.tables.has(table)) return;
        statements.push(statement(ctx, `DELETE FROM ${quoteId(table)}
          WHERE ${quoteId(column)} IN (SELECT value FROM json_each(?)) AND ${committed}`,
        idsJson, event));
      };
      deleteChild('memberships');
      if (options.tables.has('catalog_managers')) {
        statements.push(statement(ctx, `DELETE FROM catalog_managers
          WHERE user_id IN (SELECT value FROM json_each(?)) AND ${committed}`,
        idsJson, event));
      }
      deleteChild('delivery_preferences');
      deleteChild('delivery_destinations');
      if (options.tables.has('report_recipients')) {
        statements.push(statement(ctx, `INSERT INTO retention_expired(table_name,row_key)
          SELECT 'report_recipients',CAST(rowid AS TEXT) FROM report_recipients
          WHERE user_id IN (SELECT value FROM json_each(?)) AND ${committed}`,
        idsJson, event));
        statements.push(statement(ctx, `DELETE FROM report_recipients
          WHERE user_id IN (SELECT value FROM json_each(?)) AND ${committed}`,
        idsJson, event));
      }
      deleteChild('integration_ai_preferences');
      deleteChild('surf_entra_bindings');
      if (options.tables.has('surf_scim_users')) {
        if (options.tables.has('surf_scim_group_members')) {
          statements.push(statement(ctx, `DELETE FROM surf_scim_group_members
            WHERE scim_user_id IN (SELECT id FROM surf_scim_users
              WHERE user_id IN (SELECT value FROM json_each(?))) AND ${committed}`,
          idsJson, event));
        }
        statements.push(statement(ctx, `DELETE FROM surf_scim_users
          WHERE user_id IN (SELECT value FROM json_each(?)) AND ${committed}`,
        idsJson, event));
      }
      deleteChild('surf_case_viewers');
      if (options.tables.has('surf_oidc_sessions')) {
        statements.push(statement(ctx, `DELETE FROM surf_oidc_sessions
          WHERE token IN (SELECT token FROM local_sessions
            WHERE user_id IN (SELECT value FROM json_each(?))) AND ${committed}`,
        idsJson, event));
      }
      statements.push(statement(ctx, `DELETE FROM local_sessions
        WHERE user_id IN (SELECT value FROM json_each(?)) AND ${committed}`,
      idsJson, event));
      statements.push(statement(ctx, `INSERT INTO retention_erased(user_id,erased_at)
        SELECT value,? FROM json_each(?) WHERE ${committed}
        ON CONFLICT(user_id) DO UPDATE SET erased_at=excluded.erased_at`,
      now, idsJson, event));
      statements.push(statement(ctx, `DELETE FROM retention_expired WHERE ${committed}`, event));
      statements.push(statement(ctx, `DELETE FROM retention_checks WHERE ${committed}`, event));
      statements.push(statement(ctx, `UPDATE retention_state
        SET last_deleted_at=?, updated_at=?${cutoffUpdate.sql}
        WHERE singleton=1 AND ${committed}`,
      now, now, ...cutoffUpdate.args, event));
      return statements;
    },
  });
}

async function commitUserRowDeletion(
  ctx: Context, ids: string[], options: GraphOptions,
  nowIso: string, day: string, erasedUserRows = 0,
) {
  const idsJson = JSON.stringify(ids);
  const cutoff = options.cutoffs.user ?? '';
  const cutoffUpdate = retentionCutoffUpdate(['user'], options.cutoffs);
  const batchId = crypto.randomUUID();
  const gate = userGateCondition(ctx);
  const erasedCount = Math.max(0, Math.min(ids.length, erasedUserRows));
  const userCount = ids.length - erasedCount;
  await commit(ctx, {
    operationId: `retention.delete:${batchId}`,
    receiptInBatch: true,
    action: 'retention.delete',
    target: 'retention:delete',
    input: [day, batchId, 'user', ids.length],
    now: nowIso,
    gate: gate.sql,
    gateArgs: gate.args,
    detail: "json_object('erasedUserRows', ?, 'user', ?)",
    detailArgs: [erasedCount, userCount],
    write: (event, now) => {
      const statements: D1PreparedStatement[] = [];
      statements.push(statement(ctx, `INSERT INTO retention_checks(ok)
        SELECT CASE WHEN (
          SELECT count(*) FROM users u
          JOIN retention_erased e ON e.user_id=u.id
          JOIN retention_ends re ON re.table_name='users' AND re.target_id=u.id
          WHERE u.id IN (SELECT value FROM json_each(?))
            AND u.active=0
            AND re.ended_at IS NOT NULL AND re.ended_at <= ?
        ) = ? THEN 1 ELSE 0 END WHERE ${committed}`,
      idsJson, cutoff, ids.length, event));
      const edges = (options.holdByParent.get('users') ?? [])
        .filter((edge) => edge.columns[0] && options.tables.has(edge.child));
      for (const edgeChunk of chunks(edges, 20)) {
        const conditions = edgeChunk.map((edge) => {
          const where = edge.when ? ` AND (${edge.when})` : '';
          return `NOT EXISTS (SELECT 1 FROM ${quoteId(edge.child)} c
            WHERE c.${quoteId(edge.columns[0])} IN (SELECT value FROM json_each(?))${where})`;
        });
        statements.push(statement(ctx, `INSERT INTO retention_checks(ok)
          SELECT CASE WHEN (${conditions.join(' AND ')}) THEN 1 ELSE 0 END
          WHERE ${committed}`,
        ...edgeChunk.map(() => idsJson), event));
      }
      statements.push(statement(ctx, `INSERT INTO retention_checks(ok)
        SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM json_each(?) r
          WHERE NOT (${notNamedInSettings('users', 'r.value', options.tables)})) THEN 1 ELSE 0 END WHERE ${committed}`,
      idsJson, event));
      statements.push(statement(ctx, `DELETE FROM users
        WHERE id IN (SELECT value FROM json_each(?)) AND ${committed}`,
      idsJson, event));
      statements.push(statement(ctx, `DELETE FROM retention_erased
        WHERE user_id IN (SELECT value FROM json_each(?)) AND ${committed}`,
      idsJson, event));
      statements.push(statement(ctx, `DELETE FROM retention_ends
        WHERE table_name='users' AND target_id IN (SELECT value FROM json_each(?)) AND ${committed}`,
      idsJson, event));
      statements.push(statement(ctx, `DELETE FROM retention_checks WHERE ${committed}`, event));
      statements.push(statement(ctx, `UPDATE retention_state
        SET last_deleted_at=?, updated_at=?${cutoffUpdate.sql}
        WHERE singleton=1 AND ${committed}`,
      now, now, ...cutoffUpdate.args, event));
      return statements;
    },
  });
}

async function runUserDeletionStage(
  ctx: Context, nowIso: string, day: string, opts: GraphOptions,
  counters: {
    started: number; dayRows: number; dayRootsProcessed: Set<string>;
    deleted: Map<string, number>; failed: number; lastFailedAt: string | null;
  },
  initialCursor: Cursor | null,
  limits: { dayRows: number; dayRoots: number; dayMs: number },
): Promise<{ cursor: Cursor | null; complete: boolean }> {
  const cutoff = opts.cutoffs.user;
  if (!cutoff) return { cursor: null, complete: true };
  let cursor = initialCursor;
  let complete = false;
  let userBatchesRun = 0;
  const erasedThisRun = new Set<string>();
  const recordRoot = (root: RootRef, extraRows = 0) => {
    const identity = rootIdentity(root.table, root.rowKey);
    if (counters.dayRootsProcessed.has(identity)) return;
    counters.dayRootsProcessed.add(identity);
    counters.dayRows += 1 + extraRows;
  };
  // The first user of a day may exceed the limits. Otherwise the other kinds, or
  // one user with very many rows, could keep every user waiting day after day.
  let firstDone = false;
  const limitReached = () => firstDone && ((counters.dayRows > 0 && counters.dayRows >= limits.dayRows)
    || counters.dayRootsProcessed.size >= limits.dayRoots);
  for (;;) {
    if (limitReached()) break;
    if (userBatchesRun > 0 && Date.now() - counters.started >= limits.dayMs) break;
    const remainingRoots = Math.max(1, limits.dayRoots - counters.dayRootsProcessed.size);
    const fetchLimit = Math.max(1, Math.min(RETENTION_DELETE_LIMITS.fetchRoots, remainingRoots));
    const fetched = await fetchUserRoots(ctx, cursor, opts, cutoff, fetchLimit);
    const roots = fetched.roots;
    if (!roots.length) {
      cursor = null;
      complete = true;
      break;
    }
    let processedCount = 0;
    let stopped = false;
    while (processedCount < roots.length) {
      if (userBatchesRun > 0 && Date.now() - counters.started >= limits.dayMs) {
        stopped = true; break;
      }
      if (limitReached()) { stopped = true; break; }
      const rowBudget = counters.dayRows > 0
        ? limits.dayRows - counters.dayRows
        : limits.dayRows;
      const rootBudget = Math.max(1, limits.dayRoots - counters.dayRootsProcessed.size);
      const candidateSize = Math.max(1, Math.min(
        RETENTION_DELETE_LIMITS.batchRoots, rootBudget, roots.length - processedCount,
      ));
      const candidatesChunk = roots.slice(processedCount, processedCount + candidateSize);
      const candidateIds = [...new Set(candidatesChunk.map((root) => root.id))];
      const erasedCandidate = await loadErasedUserIds(ctx, candidateIds);
      const attachedCandidate = await loadUserAttachedCounts(
        ctx, opts, candidateIds.filter((id) => !erasedCandidate.has(id)));
      let selectedCount = 0;
      let selectedRows = 0;
      for (const root of candidatesChunk) {
        const cost = 1 + (erasedCandidate.has(root.id)
          ? 0 : (attachedCandidate.get(root.id) ?? 0));
        if (selectedCount === 0) {
          if (firstDone && counters.dayRows > 0 && cost > rowBudget) break;
          selectedCount = 1;
          selectedRows = cost;
          if (cost > RETENTION_DELETE_LIMITS.batchRows
            || (counters.dayRows + cost > limits.dayRows)) break;
        } else {
          if (selectedRows + cost > RETENTION_DELETE_LIMITS.batchRows) break;
          if (counters.dayRows + selectedRows + cost > limits.dayRows) break;
          selectedCount += 1;
          selectedRows += cost;
        }
      }
      if (!selectedCount) { stopped = true; break; }
      const chunk = candidatesChunk.slice(0, selectedCount);
      const ids = [...new Set(chunk.map((root) => root.id))];
      const erasedBefore = new Set(ids.filter((id) => erasedCandidate.has(id)));
      const toErase = ids.filter((id) => !erasedBefore.has(id));
      const processed = new Set<string>();
      let chunkStopped: 'deadline' | 'auth' | null = null;
      const erasedOk = new Set(erasedBefore);
      const erasedNow = new Set<string>();
      if (toErase.length) {
        const allowOverDeadline = userBatchesRun === 0;
        if (allowOverDeadline) userBatchesRun += 1;
        const erase = await runUserBatch(ctx, toErase, counters.started, limits.dayMs,
          (batch) => commitUserErasure(ctx, batch, opts, nowIso, day), allowOverDeadline);
        for (const id of erase.succeeded) {
          erasedOk.add(id);
          erasedNow.add(id);
          erasedThisRun.add(id);
          counters.deleted.set('erasedUsers', (counters.deleted.get('erasedUsers') ?? 0) + 1);
        }
        for (const id of erase.failed) {
          processed.add(id);
          counters.failed += 1;
          counters.lastFailedAt = nowIso;
        }
        if (erase.stopped) chunkStopped = erase.stopped;
      }
      if (!chunkStopped) {
        const currentErased = await loadErasedUserIds(ctx, ids);
        let candidates: string[] = [];
        if (currentErased.size) {
          const existingQueries: RetentionQuery[] = chunks(
            ids.filter((id) => currentErased.has(id)), RETENTION_DELETE_LIMITS.queryValues,
          ).map((part) => ({
            sql: `SELECT id FROM users WHERE id IN (SELECT value FROM json_each(?))`,
            args: [JSON.stringify(part)],
          }));
          const existing = await batchQueries<{ id: string }>(ctx, existingQueries);
          candidates = [...new Set(existing.map((row) => String(row.id)))];
        }
        const referenced = candidates.length
          ? await referencedUserIds(ctx, opts, candidates) : new Set<string>();
        const deletable = candidates.filter((id) => !referenced.has(id));
        const deletionHandled = new Set<string>();
        if (deletable.length) {
          const allowOverDeadline = userBatchesRun === 0;
          if (allowOverDeadline) userBatchesRun += 1;
          const deleted = await runUserBatch(ctx, deletable, counters.started, limits.dayMs,
            (batch) => commitUserRowDeletion(
              ctx, batch, opts, nowIso, day,
              batch.filter((id) => erasedThisRun.has(id)).length,
            ), allowOverDeadline);
          for (const id of deleted.succeeded) {
            deletionHandled.add(id);
            const key = erasedThisRun.has(id) ? 'erasedUserRows' : 'user';
            counters.deleted.set(key, (counters.deleted.get(key) ?? 0) + 1);
          }
          for (const id of deleted.failed) {
            deletionHandled.add(id);
            counters.failed += 1;
            counters.lastFailedAt = nowIso;
          }
          if (deleted.stopped) chunkStopped = deleted.stopped;
        }
        for (const id of ids) {
          if (!erasedOk.has(id)) continue;
          if (!currentErased.has(id)) { processed.add(id); continue; }
          if (!candidates.includes(id)) { processed.add(id); continue; }
          if (referenced.has(id)) { processed.add(id); continue; }
          if (deletionHandled.has(id)) { processed.add(id); continue; }
          // Row deletion stopped before this user (deadline/auth): leave it for next run.
        }
      }
      let prefix = chunk.length;
      if (chunkStopped) {
        prefix = 0;
        for (let index = 0; index < chunk.length; index += 1) {
          if (!processed.has(chunk[index].id)) break;
          prefix = index + 1;
        }
      }
      for (let index = 0; index < prefix; index += 1) {
        const root = chunk[index];
        const extraRows = erasedNow.has(root.id)
          ? (attachedCandidate.get(root.id) ?? 0) : 0;
        recordRoot(root, extraRows);
      }
      processedCount += prefix;
      firstDone = true;
      if (chunkStopped || prefix < chunk.length) {
        stopped = true;
        break;
      }
    }
    if (stopped) {
      if (processedCount > 0) cursor = rootCursor(roots[processedCount - 1]);
      break;
    }
    if (fetched.exhausted) { cursor = null; complete = true; break; }
    cursor = rootCursor(roots[roots.length - 1]);
  }
  return { cursor, complete };
}

interface RootFetch {
  roots: RootRef[];
  cursor: Cursor | null;
  exhausted: boolean;
}

async function fetchRoots(
  ctx: Context, cursor: Cursor | null, nowIso: string,
  options: GraphOptions, kinds: readonly RetentionKind[], limit: number,
): Promise<RootFetch> {
  const startIndex = cursor ? Math.max(0, kinds.indexOf(cursor.kind)) : 0;
  let collected: RootRef[] = [];
  let totalBeforeLimit = 0;
  for (let kindIndex = startIndex; kindIndex < kinds.length; kindIndex += 1) {
    const kind = kinds[kindIndex];
    const cutoff = options.cutoffs[kind];
    if (!cutoff) continue;
    const parts = rootPartsWithTables(kind, cutoff, { tables: options.tables });
    const queries: RetentionQuery[] = [];
    const useCursor = cursor && cursor.kind === kind;
    const tuple = '(r.ended_at, r.table_name, r.id, r.row_key) > (?,?,?,?)';
    for (const part of parts) {
      const where = `${useCursor ? ` AND ${tuple}` : ''}`;
      const args: Value[] = [...part.args];
      if (useCursor) args.push(cursor.endedAt, cursor.table, cursor.id, cursor.rowKey);
      args.push(limit);
      queries.push({
        sql: `SELECT r.table_name AS table_name, r.id AS id, r.ended_at AS ended_at, r.row_key AS row_key
          FROM (${part.sql}) r
          WHERE r.row_key IS NOT NULL AND r.table_name <> 'users'${where}
          ORDER BY r.ended_at, r.table_name, r.id, r.row_key LIMIT ?`,
        args,
      });
    }
    if (!queries.length) continue;
    const found = await batchQueries<{
      table_name: string; id: string; ended_at: string; row_key: string;
    }>(ctx, queries);
    const roots: RootRef[] = found.map((row) => ({
      kind, table: String(row.table_name), rowKey: String(row.row_key),
      id: String(row.id), endedAt: String(row.ended_at),
    }));
    roots.sort((a, b) =>
      a.endedAt < b.endedAt ? -1 : a.endedAt > b.endedAt ? 1
        : a.table < b.table ? -1 : a.table > b.table ? 1
          : a.id < b.id ? -1 : a.id > b.id ? 1
            : a.rowKey < b.rowKey ? -1 : a.rowKey > b.rowKey ? 1 : 0);
    const unique: RootRef[] = [];
    const seen = new Set<string>();
    for (const root of roots) {
      const key = `${root.endedAt}\u0000${root.table}\u0000${root.id}\u0000${root.rowKey}`;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(root);
    }
    totalBeforeLimit += unique.length;
    collected.push(...unique);
    if (collected.length >= limit) break;
  }
  collected = collected.slice(0, limit);
  const exhausted = totalBeforeLimit < limit;
  const last = collected[collected.length - 1];
  const nextCursor = last ? {
    kind: last.kind, endedAt: last.endedAt, table: last.table, id: last.id, rowKey: last.rowKey,
  } : cursor;
  void nowIso;
  return { roots: collected, cursor: nextCursor, exhausted };
}

function cursorTuple(cursor: Cursor | null): string | null {
  return cursor ? JSON.stringify({
    kind: cursor.kind, endedAt: cursor.endedAt, table: cursor.table, id: cursor.id, rowKey: cursor.rowKey,
  }) : null;
}

function rootCursor(root: RootRef): Cursor {
  return {
    kind: root.kind, endedAt: root.endedAt, table: root.table, id: root.id, rowKey: root.rowKey,
  };
}

function fileReferencedSql(tables: ReadonlySet<string>) {
  const checks = [
    ...(tables.has('attachments')
      ? ['EXISTS (SELECT 1 FROM attachments WHERE staging_key=?1 OR object_key=?1)'] : []),
    ...(tables.has('policy_versions')
      ? ['EXISTS (SELECT 1 FROM policy_versions WHERE object_key=?1)'] : []),
  ];
  return checks.length ? `(${checks.join(' OR ')})` : '0';
}

/**
 * Takes the right to delete a queued key from R2. A key that a live row still
 * names only leaves the queue. Setting the claim in the same statement as the
 * check makes a writer that is still running fail (see FILE_RESERVED), so a row
 * can never name an object that was deleted here. A later claim replaces this one.
 */
async function claimUnusedFile(
  ctx: Context, key: string, tables: ReadonlySet<string>, nowIso: string,
) {
  const referenced = fileReferencedSql(tables);
  await statement(ctx, `DELETE FROM retention_files
    WHERE object_key=?1 AND ${referenced}`, key).run();
  const claim = crypto.randomUUID();
  return await statement(ctx, `UPDATE retention_files SET last_attempt_at=?2, claim=?3
    WHERE object_key=?1 AND NOT ${referenced} RETURNING object_key`, key, nowIso, claim).first()
    ? claim : null;
}

/**
 * Takes the key off the queue after its object was deleted. Another claim means
 * that the object may have been written again, so that attempt keeps the key.
 */
async function finishFile(ctx: Context, key: string, claim: string) {
  await statement(ctx, 'DELETE FROM retention_files WHERE object_key=? AND claim=?', key, claim).run();
}

const RESERVED_MS = 24 * 60 * 60 * 1000;
const FILE_TABLES: ReadonlySet<string> = new Set(['attachments', 'policy_versions']);

/** True while the reserved key may still be recorded. Takes the key as argument. */
export const FILE_RESERVED = `EXISTS (SELECT 1 FROM retention_files
  WHERE object_key=? AND claim IS NULL)`;

/**
 * Registers a key before its object is written, so no failure after that can
 * leave an object nobody knows about. Every attempt uses a key of its own. The
 * retention scan leaves the key alone for a day, while the attempt may run.
 * The statement that records the key must require FILE_RESERVED.
 */
export async function reserveFile(ctx: Context, key: string) {
  await statement(ctx, `INSERT INTO retention_files(object_key,queued_at,attempts,last_attempt_at)
    VALUES (?,?,0,NULL)`, key, new Date(Date.now() + RESERVED_MS).toISOString()).run();
}

/**
 * Ends an attempt: a recorded object keeps its bytes and leaves the queue, any
 * other object is deleted. What fails here is repeated by the retention scan.
 */
export async function settleFile(ctx: Context, bucket: R2Bucket, key: string) {
  try {
    const nowIso = new Date().toISOString();
    // The scan may have taken the key before this attempt wrote its object, so
    // one statement registers the key again and replaces the scan's claim.
    const referenced = fileReferencedSql(FILE_TABLES);
    const claim = crypto.randomUUID();
    await statement(ctx, `DELETE FROM retention_files
      WHERE object_key=?1 AND ${referenced}`, key).run();
    const claimed = await statement(ctx, `INSERT INTO retention_files
      (object_key,queued_at,attempts,last_attempt_at,claim)
      SELECT ?1,?2,0,?2,?3 WHERE NOT ${referenced}
      ON CONFLICT(object_key) DO UPDATE SET last_attempt_at=excluded.last_attempt_at, claim=excluded.claim
      RETURNING object_key`, key, nowIso, claim).first();
    if (!claimed) return;
    await bucket.delete(key);
    await finishFile(ctx, key, claim);
  } catch { /* the key stays queued */ }
}

/** Deletes queued files that no row names. Also runs where deletion is turned off. */
export async function processQueuedFiles(
  ctx: Context, bucket: R2Bucket | undefined, tables: ReadonlySet<string>, nowIso: string,
) {
  const rows = (await statement(ctx, `SELECT object_key FROM retention_files
    WHERE queued_at <= ? ORDER BY coalesce(last_attempt_at, queued_at) ASC, object_key ASC LIMIT ?`, nowIso, RETENTION_DELETE_LIMITS.r2Files)
    .all<{ object_key: string }>()).results ?? [];
  let deleted = 0;
  for (const row of rows) {
    const key = row.object_key;
    try {
      const claim = await claimUnusedFile(ctx, key, tables, nowIso);
      if (!claim || !bucket) continue;
      await bucket.delete(key);
      await finishFile(ctx, key, claim);
      deleted += 1;
    } catch {
      await statement(ctx, `UPDATE retention_files
        SET attempts=attempts+1, last_attempt_at=? WHERE object_key=?`, nowIso, key).run()
        .catch(logDeleteFailure);
    }
  }
  return { deleted, pending: await pendingRetentionFiles(ctx, nowIso) };
}

interface CursorBundle {
  generic: Cursor | null;
  user: Cursor | null;
}

function parseCursorBundle(raw: string | null): CursorBundle {
  if (!raw) return { generic: null, user: null };
  try {
    const parsed = JSON.parse(raw) as Partial<Cursor> & { phase?: string; users?: Cursor };
    if (parsed && typeof parsed.kind === 'string') {
      if (parsed.phase === 'users') return { generic: null, user: parsed as Cursor };
      if (parsed.phase === 'generic' && parsed.users && typeof parsed.users.kind === 'string') {
        return { generic: parsed as Cursor, user: parsed.users };
      }
      return { generic: parsed as Cursor, user: null };
    }
  } catch { /* ignore an unreadable cursor */ }
  return { generic: null, user: null };
}

function serializeCursorBundle(bundle: CursorBundle): string | null {
  if (!bundle.generic && !bundle.user) return null;
  if (!bundle.user) return cursorTuple(bundle.generic);
  if (!bundle.generic) return JSON.stringify({
    kind: bundle.user.kind, endedAt: bundle.user.endedAt, table: bundle.user.table,
    id: bundle.user.id, rowKey: bundle.user.rowKey, phase: 'users',
  });
  return JSON.stringify({
    kind: bundle.generic.kind, endedAt: bundle.generic.endedAt, table: bundle.generic.table,
    id: bundle.generic.id, rowKey: bundle.generic.rowKey, phase: 'generic',
    users: {
      kind: bundle.user.kind, endedAt: bundle.user.endedAt, table: bundle.user.table,
      id: bundle.user.id, rowKey: bundle.user.rowKey,
    },
  });
}

/** When each stage began its current lap over all rows, and when its last finished lap began. */
interface Lap { began?: string; done?: string }
type Laps = { generic: Lap; user: Lap };

function parseLaps(raw: string | null | undefined): Laps {
  const lap = (value: unknown): Lap => {
    const { began, done } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    return { ...(typeof began === 'string' ? { began } : {}), ...(typeof done === 'string' ? { done } : {}) };
  };
  try {
    const parsed = JSON.parse(raw ?? '{}') as Record<string, unknown> | null;
    return { generic: lap(parsed?.generic), user: lap(parsed?.user) };
  } catch { return { generic: {}, user: {} }; }
}

function nextLap(lap: Lap, resumed: boolean, complete: boolean, now: string): Lap {
  const began = resumed ? lap.began : now;
  return complete ? { ...(began ?? lap.done ? { done: began ?? lap.done } : {}) }
    : { ...(began ? { began } : {}), ...(lap.done ? { done: lap.done } : {}) };
}

async function readCursorBundle(ctx: Context): Promise<CursorBundle & { laps: Laps }> {
  const row = await statement(ctx, `SELECT scan_cursor,laps FROM retention_state WHERE singleton=1`)
    .first<{ scan_cursor: string | null; laps: string | null }>();
  return { ...parseCursorBundle(row?.scan_cursor ?? null), laps: parseLaps(row?.laps) };
}

export async function readScanCursor(ctx: Context): Promise<Cursor | null> {
  const row = await statement(ctx, `SELECT scan_cursor FROM retention_state WHERE singleton=1`)
    .first<{ scan_cursor: string | null }>();
  if (!row?.scan_cursor) return null;
  try {
    const parsed = JSON.parse(row.scan_cursor) as Partial<Cursor>;
    if (parsed && typeof parsed.kind === 'string') return parsed as Cursor;
  } catch { /* ignore an unreadable cursor */ }
  return null;
}

/** Files waiting for deletion. Keys of uploads still in progress do not count. */
export async function pendingRetentionFiles(ctx: Context, nowIso = new Date().toISOString()) {
  return Number((await statement(ctx, 'SELECT count(*) AS n FROM retention_files WHERE queued_at <= ?', nowIso)
    .first<{ n: number }>())?.n ?? 0);
}

export const DELETION_SCAN_KINDS: readonly RetentionKind[] = [
  'change', 'draft', 'request', 'ticket', 'asset', 'knowledge',
  'record', 'settings', 'user', 'audit',
];

export async function runBusinessDeletion(ctx: Context, options: {
  nowMs: number; nowIso: string; day: string;
  tables: ReadonlySet<string>;
  cutoffs: Partial<Record<RetentionKind, string>>;
  bucket?: R2Bucket;
  ignoreDailyLimits?: boolean;
}): Promise<DeletionResult> {
  const recorded = await statement(ctx, 'SELECT deleted_cutoffs FROM retention_state WHERE singleton=1')
    .first<{ deleted_cutoffs: string }>();
  if (!readDeletedCutoffs(recorded?.deleted_cutoffs)) {
    // Starting a new record would forget what a restore must delete again.
    console.error('retention deletion stopped: retention_state.deleted_cutoffs is not readable');
    await statement(ctx, `INSERT INTO retention_state(singleton,deleted_cutoffs,last_failed_at,updated_at)
      VALUES (1,'',?1,?1) ON CONFLICT(singleton) DO UPDATE SET last_failed_at=?1,updated_at=?1`, options.nowIso).run();
    return { deleted: {}, held: 0, failed: 1,
      files: await processQueuedFiles(ctx, options.bucket, options.tables, options.nowIso) };
  }
  const started = Date.now();
  const ignoreDailyLimits = options.ignoreDailyLimits === true;
  const limits = {
    dayRows: ignoreDailyLimits ? Number.POSITIVE_INFINITY : RETENTION_DELETE_LIMITS.dayRows,
    dayRoots: ignoreDailyLimits ? Number.POSITIVE_INFINITY : RETENTION_DELETE_LIMITS.dayRoots,
    dayMs: ignoreDailyLimits ? Number.POSITIVE_INFINITY : RETENTION_DELETE_LIMITS.dayMs,
  };
  const foreignKeys = await loadForeignKeyMeta(ctx, options.tables);
  const opts = graphOptions(options.tables, options.cutoffs, foreignKeys);
  const initialCursors = await readCursorBundle(ctx);
  let cursor = initialCursors.generic;
  let userCursor = initialCursors.user;
  let genericComplete = false;
  let genericBatchesRun = 0;
  let dayRows = 0;
  let failed = 0;
  let lastFailedAt: string | null = null;
  const deleted = new Map<string, number>();
  const dayRootsProcessed = new Set<string>();
  const heldRows = new Map<string, Set<string>>();
  const heldRoots = new Set<string>();
  const failedRows = new Map<string, Set<string>>();
  const failedRoots = new Set<string>();
  const processedRootIdentities = new Set<string>();
  const globalUnavailable = { heldRows, failedRows };

  const markHeldTask = (task: DeletionTask) => {
    for (const [identity, root] of task.group.roots) {
      heldRoots.add(identity);
      dayRootsProcessed.add(identity);
      void root;
    }
    for (const [table, keys] of task.group.rows) {
      for (const key of keys) addToMapSet(heldRows, table, key);
    }
  };

  while (true) {
    if (dayRows >= limits.dayRows && dayRows > 0) break;
    if (dayRootsProcessed.size >= limits.dayRoots) break;
    if (genericBatchesRun > 0 && Date.now() - started >= limits.dayMs) break;
    const remainingRoots = Math.max(1, limits.dayRoots - dayRootsProcessed.size);
    const fetchLimit = Math.max(1, Math.min(RETENTION_DELETE_LIMITS.fetchRoots, remainingRoots));
    const fetched = await fetchRoots(
      ctx, cursor, options.nowIso, opts, DELETION_SCAN_KINDS, fetchLimit);
    if (!fetched.roots.length) {
      // Nothing remains after the cursor: this generic pass is complete. Do not
      // restart from the beginning on the same day (held roots would consume the
      // budget again); the next day starts over and the user stage gets its turn.
      cursor = null;
      genericComplete = true;
      break;
    }
    const allRoots = fetched.roots;
    const state: PlanningState = {
      units: new Set(), owner: new Map(), rootCache: new Map(),
      heldRows, heldRoots, failedRows,
    };
    for (const root of allRoots) {
      if (root.table === 'users') continue;
      const identity = rootIdentity(root.table, root.rowKey);
      if (hasUnavailableRow(globalUnavailable, root.table, root.rowKey) || heldRoots.has(identity)) {
        heldRoots.add(identity);
        dayRootsProcessed.add(identity);
        continue;
      }
      if (failedRoots.has(identity)) {
        dayRootsProcessed.add(identity);
        continue;
      }
      let unit = state.owner.get(identity);
      if (!unit) {
        unit = createUnit();
        state.units.add(unit);
      }
      addRoot(unit, root);
      state.owner.set(identity, unit);
    }
    const processedOwn = new Map<string, Set<string>>();
    for (let pass = 0; pass < 128; pass += 1) {
      await expandOwnAllUnits(ctx, state.units, state.owner, processedOwn, opts);
      for (const unit of state.units) {
        if (!unit.overLimit && traceRowsExceeded(unit, state.owner)) unit.overLimit = true;
      }
      const unresolved = await holdScanAllUnits(ctx, state.units, state.owner, opts, state);
      let addedAny = false;
      for (const [unit, rows] of unresolved) {
        if (unit.blocked || unit.overLimit) continue;
        const added = await traceUnitReferrers(ctx, unit, rows, state, opts);
        if (added) addedAny = true;
      }
      for (const unit of state.units) {
        if (!unit.overLimit && traceRowsExceeded(unit, state.owner)) unit.overLimit = true;
      }
      if (!addedAny) break;
    }
    const reverse = new Map<Unit, Set<Unit>>();
    for (const unit of state.units) {
      for (const dep of unit.deps) {
        if (dep === unit || !state.units.has(dep)) continue;
        if (!reverse.has(dep)) reverse.set(dep, new Set());
        reverse.get(dep)!.add(unit);
      }
    }
    const heldUnits = new Set<Unit>();
    const queue: Unit[] = [];
    for (const unit of state.units) {
      if (unit.blocked || unit.overLimit) {
        heldUnits.add(unit);
        queue.push(unit);
      }
    }
    while (queue.length) {
      const held = queue.shift()!;
      for (const dependent of reverse.get(held) ?? []) {
        if (heldUnits.has(dependent)) continue;
        heldUnits.add(dependent);
        queue.push(dependent);
      }
    }
    for (const unit of heldUnits) {
      markUnitHeld(unit, state);
      for (const identity of unit.roots.keys()) dayRootsProcessed.add(identity);
    }
    const unheld = [...state.units].filter((unit) => !heldUnits.has(unit));
    const depsMap = new Map<Unit, Unit[]>();
    for (const unit of unheld) {
      depsMap.set(unit, [...unit.deps].filter((dep) => !heldUnits.has(dep) && state.units.has(dep)));
    }
    const components = stronglyConnectedComponents(unheld, depsMap);
    const tasks: DeletionTask[] = [];
    const taskByUnit = new Map<Unit, DeletionTask>();
    for (const component of components) {
      const group: Group = { rows: new Map(), roots: new Map() };
      for (const unit of component) mergeGroup(group, unit);
      const task: DeletionTask = { group, deps: new Set() };
      tasks.push(task);
      for (const unit of component) taskByUnit.set(unit, task);
    }
    for (const unit of unheld) {
      const task = taskByUnit.get(unit);
      if (!task) continue;
      for (const dep of unit.deps) {
        const depTask = taskByUnit.get(dep);
        if (depTask && depTask !== task) task.deps.add(depTask);
      }
    }
    const scheduledBatches = scheduleDeletionTasks(tasks);
    const succeededTasks = new Set<DeletionTask>();
    const failedTasks = new Set<DeletionTask>();
    const pendingBatches = [...scheduledBatches];
    let stoppedEarly = false;
    let unprocessedRoots: Set<string> | null = null;
    while (pendingBatches.length) {
      const batch = pendingBatches.shift()!;
      const runnable: DeletionTask[] = [];
      for (const task of batch) {
        const blockedByDependency = [...task.deps].some((dep) => !succeededTasks.has(dep));
        if (blockedByDependency) {
          markHeldTask(task);
          continue;
        }
        runnable.push(task);
      }
      if (!runnable.length) continue;
      if (genericBatchesRun > 0 && Date.now() - started >= limits.dayMs) {
        stoppedEarly = true;
        unprocessedRoots = new Set([
          ...runnable.flatMap((task) => [...task.group.roots.keys()]),
          ...pendingBatches.flatMap((group) => group.flatMap((task) => [...task.group.roots.keys()])),
        ]);
        break;
      }
      let batchRows = 0;
      let batchRoots = 0;
      for (const task of runnable) {
        const stats = taskStats(task);
        batchRows += stats.rows;
        batchRoots += stats.roots;
      }
      if (dayRows + batchRows > limits.dayRows) {
        if (runnable.length > 1) {
          const middle = Math.ceil(runnable.length / 2);
          pendingBatches.unshift(runnable.slice(0, middle), runnable.slice(middle));
          continue;
        }
        if (dayRows > 0) {
          stoppedEarly = true;
          unprocessedRoots = new Set([
            ...runnable.flatMap((task) => [...task.group.roots.keys()]),
            ...pendingBatches.flatMap((group) => group.flatMap((task) => [...task.group.roots.keys()])),
          ]);
          break;
        }
      }
      if (dayRootsProcessed.size + batchRoots > limits.dayRoots) {
        if (runnable.length > 1) {
          const middle = Math.ceil(runnable.length / 2);
          pendingBatches.unshift(runnable.slice(0, middle), runnable.slice(middle));
          continue;
        }
        if (dayRows > 0) {
          stoppedEarly = true;
          unprocessedRoots = new Set([
            ...runnable.flatMap((task) => [...task.group.roots.keys()]),
            ...pendingBatches.flatMap((group) => group.flatMap((task) => [...task.group.roots.keys()])),
          ]);
          break;
        }
      }
      const allowOverDeadline = genericBatchesRun === 0;
      if (allowOverDeadline) genericBatchesRun += 1;
      const outcome = await runDeletionTasks(
        ctx, runnable, opts, options.nowIso, options.day, started, limits.dayMs,
        allowOverDeadline);
      for (const task of outcome.succeeded) {
        succeededTasks.add(task);
        for (const identity of task.group.roots.keys()) {
          dayRootsProcessed.add(identity);
          processedRootIdentities.add(identity);
        }
      }
      for (const task of outcome.failed) {
        failedTasks.add(task);
        for (const identity of task.group.roots.keys()) {
          dayRootsProcessed.add(identity);
          processedRootIdentities.add(identity);
          failedRoots.add(identity);
        }
        for (const [table, keys] of task.group.rows) {
          for (const key of keys) addToMapSet(failedRows, table, key);
        }
      }
      for (const [kind, count] of outcome.deletedByKind) {
        deleted.set(kind, (deleted.get(kind) ?? 0) + count);
      }
      if (outcome.failureCount > 0) {
        failed += outcome.failureCount;
        lastFailedAt = options.nowIso;
      }
      dayRows += outcome.rows;
      if (outcome.stopped || outcome.unprocessed.length) {
        stoppedEarly = true;
        unprocessedRoots = new Set([
          ...outcome.unprocessed.flatMap((task) => [...task.group.roots.keys()]),
          ...pendingBatches.flatMap((group) => group.flatMap((task) => [...task.group.roots.keys()])),
        ]);
        break;
      }
    }
    for (const unit of state.units) {
      for (const root of unit.roots.values()) {
        const identity = rootIdentity(root.table, root.rowKey);
        if (processedRootIdentities.has(identity)) continue;
        const task = taskByUnit.get(unit);
        if (task && succeededTasks.has(task)) processedRootIdentities.add(identity);
      }
    }
    const processedRoots = new Set<string>();
    for (const root of allRoots) {
      const identity = rootIdentity(root.table, root.rowKey);
      if (processedRootIdentities.has(identity) || heldRoots.has(identity)) {
        processedRoots.add(identity);
        dayRootsProcessed.add(identity);
      }
    }
    const unprocessedInAll = allRoots.filter((root) =>
      !processedRoots.has(rootIdentity(root.table, root.rowKey)));
    let nextCursor: Cursor | null = cursor;
    const extraUnprocessed = Boolean(unprocessedRoots && [...unprocessedRoots].some((identity) =>
      !allRoots.some((root) => rootIdentity(root.table, root.rowKey) === identity)));
    if (stoppedEarly) {
      const firstUnprocessed = allRoots.findIndex((root) =>
        !processedRoots.has(rootIdentity(root.table, root.rowKey)));
      if (firstUnprocessed > 0) nextCursor = rootCursor(allRoots[firstUnprocessed - 1]);
      else if (firstUnprocessed === 0) nextCursor = cursor;
      else if (extraUnprocessed) nextCursor = cursor;
      else nextCursor = fetched.cursor;
      cursor = nextCursor;
      break;
    }
    if (unprocessedInAll.length) {
      const firstUnprocessed = allRoots.findIndex((root) =>
        !processedRoots.has(rootIdentity(root.table, root.rowKey)));
      if (firstUnprocessed > 0) nextCursor = rootCursor(allRoots[firstUnprocessed - 1]);
      cursor = nextCursor;
      break;
    }
    cursor = fetched.exhausted ? null : fetched.cursor;
    if (fetched.exhausted) { genericComplete = true; break; }
  }

  let usersComplete = true;
  if (opts.cutoffs.user) {
    const userCounters = {
      started, dayRows, dayRootsProcessed, deleted, failed, lastFailedAt,
    };
    const stage = await runUserDeletionStage(
      ctx, options.nowIso, options.day, opts, userCounters, userCursor, limits);
    userCursor = stage.cursor;
    usersComplete = stage.complete;
    dayRows = userCounters.dayRows;
    failed = userCounters.failed;
    lastFailedAt = userCounters.lastFailedAt;
  }

  // The mark is cleared when both stages finished a lap that began after the
  // last failure. Their laps may take different numbers of days.
  const laps: Laps = {
    generic: nextLap(initialCursors.laps.generic, Boolean(initialCursors.generic), genericComplete, options.nowIso),
    user: nextLap(initialCursors.laps.user, Boolean(initialCursors.user), usersComplete, options.nowIso),
  };
  const everything = !initialCursors.generic && !initialCursors.user && genericComplete && usersComplete;
  const clean = [laps.generic.done ?? '', laps.user.done ?? ''].sort()[0];
  try {
    await statement(ctx, `UPDATE retention_state
      SET scan_cursor=?, laps=?, updated_at=?,
        last_failed_at=CASE WHEN ? IS NOT NULL THEN ?
          WHEN ? OR last_failed_at < ? THEN NULL ELSE last_failed_at END
      WHERE singleton=1`,
    serializeCursorBundle({ generic: genericComplete ? null : cursor, user: userCursor }),
    JSON.stringify(laps), options.nowIso,
    lastFailedAt, lastFailedAt, Number(everything), clean).run();
  } catch { /* keep the 200 response even if the marker cannot be stored */ }
  const files = await processQueuedFiles(ctx, options.bucket, options.tables, options.nowIso);
  const deletedObj: Record<string, number> = {};
  for (const [kind, count] of deleted) deletedObj[kind] = count;
  return { deleted: deletedObj, held: heldRoots.size, failed, files };
}
