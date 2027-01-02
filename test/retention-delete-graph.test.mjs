import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { build } from 'esbuild';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { site } from './company-helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const DAY = 86_400_000;
const OLD = '2019-01-01T00:00:00.000Z';

let mod;
async function loadModule() {
  if (mod) return mod;
  const result = await build({
    entryPoints: [join(root, 'src/retention.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false,
  });
  mod = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
  return mod;
}

function followRefs(follow, names) {
  if (!follow) return [];
  const prefix = follow.split(/[\s（(]/)[0] ?? '';
  return [...new Set(prefix.split('/').filter((name) => name !== 'retention_ends' && names.has(name)))];
}

async function tablesOf(db) {
  return (await db.prepare(
    "SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
  ).all()).results;
}

async function columnsOf(db, table) {
  return new Set((await db.prepare(`PRAGMA table_info("${table}")`).all()).results.map((row) => row.name));
}

before(async () => {
  await loadModule();
});

test('retention graph matches every foreign key and references existing table columns', async (t) => {
  const expiresAt = Date.now() + DAY;
  const s = await site(t, 'rt-del-graph', {
    scheduler: { keys: [{ digest: 'a'.repeat(64), expiresAt }] },
    scim: { provider: 'scim', keys: [{ digest: 'b'.repeat(64), expiresAt }], allowReactivation: true },
  });
  const tables = await tablesOf(s.db);
  const tableNames = new Set(tables.map((row) => row.name));
  const fkKeys = new Set();
  for (const { name } of tables) {
    const rows = (await s.db.prepare(`PRAGMA foreign_key_list("${name}")`).all()).results;
    const groups = new Map();
    for (const row of rows) {
      const id = String(row.id);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(row);
    }
    for (const group of groups.values()) {
      const ordered = group.sort((a, b) => Number(a.seq) - Number(b.seq));
      const key = JSON.stringify([
        name, ordered.map((row) => row.from), String(ordered[0].table),
        ordered.map((row) => row.to),
      ]);
      fkKeys.add(key);
    }
  }
  const graphKeys = new Map();
  for (const edge of mod.RETENTION_EDGES) {
    const key = JSON.stringify([edge.child, [...edge.columns], edge.parent, [...edge.parentColumns]]);
    if (!graphKeys.has(key)) graphKeys.set(key, []);
    graphKeys.get(key).push(edge);
    assert.ok(tableNames.has(edge.child), `missing child table ${edge.child}`);
    assert.ok(tableNames.has(edge.parent), `missing parent table ${edge.parent}`);
    assert.equal(edge.columns.length, edge.parentColumns.length);
    assert.ok(['own', 'hold'].includes(edge.mode));
  }
  for (const key of fkKeys) assert.ok(graphKeys.has(key), `missing foreign key ${key}`);
  const duplicates = [...graphKeys.entries()].filter(([, entries]) => entries.length > 1);
  assert.deepEqual(
    duplicates.map(([key]) => {
      const [child, columns, parent] = JSON.parse(key);
      return `${child}.${columns.join(',')}->${parent}`;
    }).sort(),
    [
      'surf_contract_jobs.ticket_id->tickets',
      'surf_loans.parent->tickets', 'surf_moves.asset->assets',
      'surf_substitutes.original->assets',
      'surf_substitutes.spare->assets',
      'ticket_schedule_runs.ticket_id->tickets',
    ],
  );
  for (const [key, entries] of duplicates) {
    assert.ok(entries.every((entry) => entry.when), `conditional duplicate lacks when: ${key}`);
  }
  // Columns on non-foreign-key references and conditional guards exist.
  const columnCache = new Map();
  for (const edge of mod.RETENTION_EDGES) {
    for (const table of [edge.child, edge.parent]) {
      if (!columnCache.has(table)) columnCache.set(table, await columnsOf(s.db, table));
    }
    const childColumns = columnCache.get(edge.child);
    const parentColumns = columnCache.get(edge.parent);
    for (const column of edge.columns) assert.ok(childColumns.has(column), `${edge.child}.${column}`);
    for (const column of edge.parentColumns) assert.ok(parentColumns.has(column), `${edge.parent}.${column}`);
  }
  const nonFk = [...graphKeys.keys()].filter((key) => !fkKeys.has(key));
  assert.ok(nonFk.length >= 30, `non-FK references: ${nonFk.length}`);
  assert.ok(nonFk.some((key) => key.includes('"attachments"') && key.includes('"tickets"')));
  assert.ok(nonFk.some((key) => key.includes('"automation_draft"') && key.includes('"automation_revisions"')));
  assert.ok(nonFk.some((key) => key.includes('"tickets"') && key.includes('"catalog_requests"')));
});

test('record tables kept while their source exists own that source and only become roots without it', async (t) => {
  const s = await site(t, 'rt-del-record-own', {
    scheduler: { keys: [{ digest: 'd'.repeat(64), expiresAt: Date.now() + DAY }] },
  });
  const tables = new Set((await tablesOf(s.db)).map((row) => row.name));
  const heldRecords = Object.entries(mod.TABLE_RETENTION)
    .filter(([, entry]) => entry.kind === 'record' && entry.follow?.includes('がある間は数えない'));
  assert.ok(heldRecords.length >= 8, `held record tables: ${heldRecords.length}`);
  assert.deepEqual(
    heldRecords.map(([table]) => table).sort(),
    [
      'chat_threads', 'delivery_events', 'delivery_messages', 'inbox_reads',
      'policy_review_reads', 'report_mailings', 'surf_count_mail', 'surf_expiry_mail',
    ],
  );
  const parts = mod.rootParts('record', OLD, { tables });
  for (const [table] of heldRecords) {
    const ownParents = mod.RETENTION_EDGES
      .filter((edge) => edge.child === table && edge.mode === 'own' && edge.parent !== 'users')
      .map((edge) => edge.parent);
    assert.ok(ownParents.length > 0, `${table} must own its source parent`);
    const part = parts.find((item) => item.tables?.includes(table));
    assert.ok(part, `${table} must have a record root query`);
    assert.match(part.sql, /\bNOT\b/i, `${table} must keep the parent-absent condition`);
    assert.ok(ownParents.every((parent) => part.sql.includes(parent)),
      `${table} root must check every own parent (${ownParents.join(', ')})`);
  }
});

test('follow children reach a root through own edges and every timed root has a query', async (t) => {
  const s = await site(t, 'rt-del-roots', {
    scheduler: { keys: [{ digest: 'c'.repeat(64), expiresAt: Date.now() + DAY }] },
  });
  const names = new Set(Object.keys(mod.TABLE_RETENTION));
  const ownByChild = new Map();
  for (const edge of mod.RETENTION_EDGES) {
    if (edge.mode !== 'own') continue;
    if (!ownByChild.has(edge.child)) ownByChild.set(edge.child, []);
    ownByChild.get(edge.child).push(edge.parent);
  }
  const rootTargets = new Set(Object.entries(mod.TABLE_RETENTION)
    .filter(([table, entry]) => !followRefs(entry.follow, names).length
      && !['system', 'current', 'temporary'].includes(entry.kind) && table !== 'users')
    .map(([table]) => table));
  // Current pointer tables can also be own parents.
  for (const [table, entry] of Object.entries(mod.TABLE_RETENTION)) {
    if (entry.kind === 'current' && !entry.follow) rootTargets.add(table);
  }
  for (const [table, entry] of Object.entries(mod.TABLE_RETENTION)) {
    if (['system', 'current', 'temporary'].includes(entry.kind)) continue;
    const refs = followRefs(entry.follow, names);
    if (!refs.length) continue;
    if (refs.every((ref) => ref === 'users')) {
      assert.ok(mod.RETENTION_EDGES.some((edge) =>
        edge.child === table && edge.parent === 'users' && edge.mode === 'hold'), table);
      continue;
    }
    const seen = new Set();
    const queue = [table];
    let reached = false;
    while (queue.length && !reached) {
      const current = queue.shift();
      if (rootTargets.has(current)) { reached = true; break; }
      for (const parent of ownByChild.get(current) ?? []) {
        if (!seen.has(parent)) { seen.add(parent); queue.push(parent); }
      }
    }
    assert.ok(reached, `${table} has no own path to a root`);
  }
  const tables = new Set((await tablesOf(s.db)).map((row) => row.name));
  for (const [table, entry] of Object.entries(mod.TABLE_RETENTION)) {
    if (['system', 'current', 'temporary'].includes(entry.kind)) continue;
    if (followRefs(entry.follow, names).length) continue;
    const parts = mod.rootParts(entry.kind, OLD, { tables });
    assert.ok(parts.some((part) => !part.tables || part.tables.includes(table)), `root query missing ${table}`);
  }
  const knowledge = mod.rootParts('knowledge', OLD, { tables });
  assert.ok(knowledge.some((part) => part.tables?.includes('articles')));
  assert.ok(knowledge.some((part) => part.tables?.includes('article_versions')));
  assert.ok(knowledge.some((part) => part.tables?.includes('policy_versions')));

  // The newly added time-rule roots are actually returned.
  const admin = await s.db.prepare("SELECT id FROM users WHERE id='admin'").first();
  assert.ok(admin);
  const op = crypto.randomUUID();
  await s.db.batch([
    s.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'test.setup','x','h','{}',?,?)`)
      .bind(op, crypto.randomUUID(), crypto.randomUUID(), new Date().toISOString()),
    s.db.prepare(`INSERT INTO catalog_approval_delegations
      (id,delegator_id,delegate_id,starts_at,ends_at,reason,state,version,created_at,updated_at,event_id)
      VALUES ('rt-del-delegation','admin','agent',?,?, 'r','active',1,?,?,?)`)
      .bind('2018-01-01T00:00:00.000Z', OLD, OLD, OLD, op),
    s.db.prepare(`INSERT INTO catalog_user_handovers(old_user_id,successor_id,occurred_at)
      VALUES ('requester','agent',?)`).bind(OLD),
  ]);
  const settingsRoots = await mod.expiredRoots(s.db, 'settings', OLD);
  assert.ok(settingsRoots.some((row) => row.table === 'catalog_approval_delegations' && row.id === 'rt-del-delegation'));
  const userRoots = await mod.expiredRoots(s.db, 'user', OLD);
  assert.ok(userRoots.some((row) => row.table === 'catalog_user_handovers'));
});
