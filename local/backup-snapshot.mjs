// Local logical inspection and comparison for stage-5 restore verification.
//
// The backup payload is a byte copy of Miniflare's resourcePersistencePath so
// that D1 and R2 share one point in time. This module opens a *working copy* of
// that payload with real Miniflare, real D1 and a real R2 bucket, then records
// counts, row digests, attachment SHA-256 values, ACL/search results and the
// ticket/approval history needed by the admin restore report.
import { createHash } from 'node:crypto';
import { marker } from './company.mjs';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import {
  BackupError, REPORT_SCHEMA_VERSION, digestJson, sha256Hex,
} from './backup-common.mjs';

export const DEFAULT_D1_NAME = 'surf-local';
export const DEFAULT_R2_BUCKET = 'surf-attachments-local';
const PAGE_SIZE = 500;
const SEARCH_TERMS = ['VPN', 'アカウント', '会議室', 'DNS', 'プリンタ', 'ネットワーク', '更新'];

function quoteIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

async function allRows(db, sql, ...args) {
  const result = await db.prepare(sql).bind(...args).all();
  return result.results ?? [];
}

async function firstRow(db, sql, ...args) {
  return db.prepare(sql).bind(...args).first();
}

async function tableNames(db) {
  return (await allRows(db,
    `SELECT name FROM sqlite_master WHERE type = 'table'
     AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name`))
    .map((row) => row.name);
}

async function tableColumns(db, name) {
  return (await allRows(db, `PRAGMA table_info(${quoteIdent(name)})`))
    .map((row) => ({ name: row.name, pk: Number(row.pk) }));
}

function splitSchemaColumns(wanted, available) {
  const present = new Set(available ?? []);
  return {
    columns: wanted.filter((name) => present.has(name)),
    missing: wanted.filter((name) => !present.has(name)),
  };
}

async function selectSchemaRows(db, table, wanted, available, orderBy) {
  const { columns, missing } = splitSchemaColumns(wanted, available);
  if (columns.length === 0) return { rows: [], columns, missing };
  const rows = await allRows(db,
    `SELECT ${columns.map(quoteIdent).join(', ')} FROM ${quoteIdent(table)}
     ORDER BY ${orderBy}`);
  return {
    rows: rows.map((row) => Object.fromEntries(
      columns.map((name) => [name, row[name] ?? null]))),
    columns,
    missing,
  };
}

async function digestTable(db, name) {
  let columns;
  try {
    columns = await tableColumns(db, name);
  } catch (error) {
    throw new BackupError('TABLE_INSPECTION_FAILED',
      `テーブル ${name} の列情報を取得できませんでした。`, {
        table: name, cause: error instanceof Error ? error.message : String(error),
      });
  }
  const names = columns.map((column) => column.name);
  const primary = columns.filter((column) => column.pk > 0)
    .sort((a, b) => a.pk - b.pk).map((column) => column.name);
  const order = primary.length
    ? primary.map(quoteIdent).join(', ')
    : 'rowid';
  const hash = createHash('sha256');
  let offset = 0;
  let count = 0;
  for (;;) {
    const page = await allRows(db,
      `SELECT * FROM ${quoteIdent(name)} ORDER BY ${order} LIMIT ? OFFSET ?`,
      PAGE_SIZE, offset);
    for (const row of page) {
      hash.update(JSON.stringify(names.map((column) => row[column] ?? null)));
      hash.update('\n');
    }
    count += page.length;
    if (page.length < PAGE_SIZE) break;
    offset += page.length;
  }
  return { count, sha256: hash.digest('hex'), columns: names };
}

function quickCheck(result) {
  const values = (result.results ?? []).map((row) => Object.values(row)[0]);
  return { ok: values.length > 0 && values.every((value) => value === 'ok'), values };
}

async function inspectDatabase(db) {
  const quick = quickCheck(await db.prepare('PRAGMA quick_check').all());
  const tables = {};
  const tableDigests = {};
  const columns = {};
  for (const name of await tableNames(db)) {
    const digest = await digestTable(db, name);
    tables[name] = digest.count;
    tableDigests[name] = digest.sha256;
    columns[name] = digest.columns;
  }
  const migrations = 'local_migrations' in tables
    ? (await allRows(db, 'SELECT version FROM local_migrations ORDER BY version')).map((row) => row.version)
    : [];
  return {
    quick_check: quick,
    migrations,
    tables,
    table_digests: tableDigests,
    columns,
    digest: digestJson({ tables, table_digests: tableDigests, migrations }),
  };
}

async function listObjects(r2) {
  const listed = [];
  let cursor;
  for (;;) {
    const page = await r2.list({ limit: 1000, ...(cursor ? { cursor } : {}) });
    listed.push(...(page.objects ?? []));
    if (!page.truncated) break;
    cursor = page.cursor;
    if (!cursor) break;
  }
  const objects = [];
  for (const entry of listed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    const object = await r2.get(entry.key);
    if (!object) {
      objects.push({ key: entry.key, size: entry.size, missing: true });
      continue;
    }
    const bytes = new Uint8Array(await object.arrayBuffer());
    objects.push({
      key: entry.key,
      size: bytes.byteLength,
      sha256: sha256Hex(bytes),
      etag: entry.etag ?? null,
      uploaded: entry.uploaded instanceof Date ? entry.uploaded.toISOString() : null,
    });
  }
  return objects;
}

async function inspectAttachments(db, r2, tables) {
  if (!('attachments' in tables)) {
    return {
      present: false,
      ok: true,
      rows: [],
      counts: { total: 0, approved: 0, pending: 0, rejected: 0, approved_bytes: 0 },
      missing_objects: [],
      mismatched_objects: [],
      orphan_targets: [],
      extra_objects: [],
      approved: [],
      approved_sha256_digest: digestJson([]),
      digest: digestJson({ present: false }),
    };
  }
  const sourceRows = await allRows(db, 'SELECT * FROM attachments ORDER BY id');
  const tickets = new Set((await allRows(db, 'SELECT id FROM tickets')).map((row) => row.id));
  const requests = 'catalog_requests' in tables
    ? new Set((await allRows(db, 'SELECT id FROM catalog_requests')).map((row) => row.id))
    : new Set();
  const objects = await listObjects(r2);
  const objectMap = new Map(objects.map((object) => [object.key, object]));
  const referenced = new Set();
  const rows = [];
  const missing = [];
  const mismatched = [];
  const orphanTargets = [];
  if ('surf_company' in tables) {
    const binding = await db.prepare('SELECT pair FROM surf_company WHERE singleton=1').first();
    referenced.add(marker);
    if (!binding || objectMap.get(marker)?.sha256 !== sha256Hex(binding.pair)) {
      mismatched.push({ status:'company', key:marker });
    }
  }

  for (const row of sourceRows) {
    // An approved row keeps its quarantine copy under staging_key while the
    // downloadable promoted bytes live under object_key. Both are explicit
    // references from the same attachment row, so neither is an orphan.
    for (const key of [row.object_key, row.staging_key]) {
      if (key) referenced.add(key);
    }
    const key = row.status === 'approved' ? row.object_key : row.staging_key;
    const object = key ? objectMap.get(key) : undefined;
    const targetExists = row.target_type === 'ticket'
      ? tickets.has(row.target_id)
      : row.target_type === 'request' ? requests.has(row.target_id) : false;
    const bytesMatch = Boolean(object && !object.missing &&
      object.size === row.byte_size && object.sha256 === row.sha256);
    const inspectedMatch = row.status !== 'approved' ||
      (row.inspected_sha256 === null || (object && object.sha256 === row.inspected_sha256)) &&
      (row.inspected_size === null || (object && object.size === row.inspected_size));
    const item = {
      id: row.id,
      target_type: row.target_type,
      target_id: row.target_id,
      uploader_id: row.uploader_id,
      filename: row.filename,
      content_type: row.content_type,
      byte_size: row.byte_size,
      sha256: row.sha256,
      visibility: row.visibility,
      status: row.status,
      staging_key: row.staging_key,
      object_key: row.object_key,
      target_exists: targetExists,
      object_key_checked: key ?? null,
      object_exists: Boolean(object && !object.missing),
      object_size: object?.size ?? null,
      object_sha256: object?.sha256 ?? null,
      bytes_match: bytesMatch,
      inspected_sha256: row.inspected_sha256,
      inspected_size: row.inspected_size,
      inspected_match: inspectedMatch,
    };
    rows.push(item);
    if (!targetExists) orphanTargets.push({ id: row.id, target_type: row.target_type, target_id: row.target_id });
    if (!object || object.missing) {
      missing.push({ id: row.id, status: row.status, key });
    } else if (!bytesMatch || !inspectedMatch) {
      mismatched.push({
        id: row.id, status: row.status, key,
        expected_size: row.byte_size, actual_size: object.size,
        expected_sha256: row.sha256, actual_sha256: object.sha256,
        inspected_sha256: row.inspected_sha256, inspected_match: inspectedMatch,
      });
    }
  }

  const approved = rows.filter((row) => row.status === 'approved');
  // Policy originals share R2 but are not ticket attachments. Include the
  // actual bytes in restore verification without exporting titles or text.
  if ('policy_versions' in tables) {
    const policies = await allRows(db, 'SELECT id,object_key,byte_size,sha256 FROM policy_versions ORDER BY id');
    for (const { id, object_key:key, byte_size, sha256 } of policies) {
      referenced.add(key);
      const object = objectMap.get(key);
      if (!object || object.missing) missing.push({id,status:'policy',key});
      else if (key !== 'policies/'+id || object.size !== byte_size || object.sha256 !== sha256) {
        mismatched.push({id,status:'policy',key,expected_size:byte_size,actual_size:object.size,
          expected_sha256:sha256,actual_sha256:object.sha256});
      }
    }
  }
  const extraObjects = objects.filter((object) => !referenced.has(object.key));
  const counts = {
    total: rows.length,
    approved: approved.length,
    pending: rows.filter((row) => row.status === 'pending').length,
    rejected: rows.filter((row) => row.status === 'rejected').length,
    approved_bytes: approved.reduce((sum, row) => sum + row.byte_size, 0),
    public: rows.filter((row) => row.visibility === 'public').length,
    private: rows.filter((row) => row.visibility === 'private').length,
  };
  const approvedSha256 = digestJson(approved.map((row) => ({
    id: row.id,
    target_type: row.target_type,
    target_id: row.target_id,
    filename: row.filename,
    byte_size: row.byte_size,
    sha256: row.sha256,
    object_sha256: row.object_sha256,
    bytes_match: row.bytes_match,
  })));
  return {
    present: true,
    ok: missing.length === 0 && mismatched.length === 0 && orphanTargets.length === 0,
    counts,
    rows,
    approved,
    missing_objects: missing,
    mismatched_objects: mismatched,
    orphan_targets: orphanTargets,
    extra_objects: extraObjects,
    approved_sha256_digest: approvedSha256,
    digest: digestJson({
      present: true,
      rows,
      missing_objects: missing,
      mismatched_objects: mismatched,
      orphan_targets: orphanTargets,
      extra_objects: extraObjects,
      approved_sha256_digest: approvedSha256,
    }),
  };
}

const ACL_COLUMNS = {
  users: ['id', 'role', 'active', 'department', 'manager_id', 'authz_version'],
  support_groups: ['id', 'active', 'successor_id'],
  memberships: ['user_id', 'group_id'],
  departments: ['id', 'title', 'parent_id', 'head_user_id'],
};

function userTicketPredicate({ groupActive = true } = {}) {
  const groupFilter = groupActive ? ' AND sg.active = 1' : '';
  return `(? = 'admin' OR t.requester_id = ? OR (? = 'agent' AND EXISTS (
    SELECT 1 FROM memberships m JOIN support_groups sg ON sg.id = m.group_id${groupFilter}
    WHERE m.user_id = ? AND m.group_id = t.group_id)))`;
}

function userRequestPredicate() {
  return `(? = 'admin' OR r.requester_id = ? OR (? = 'agent' AND (
    r.manager_id = ? OR r.owner_id = ?)))`;
}

async function inspectAcl(db, database, attachments) {
  const tables = database.tables ?? {};
  const columnMap = database.columns ?? {};
  const rowsByTable = {};
  const missingTables = [];
  const missingColumns = {};
  for (const [table, wanted] of Object.entries(ACL_COLUMNS)) {
    if (!(table in tables)) {
      rowsByTable[table] = [];
      missingTables.push(table);
      continue;
    }
    const orderBy = table === 'memberships' ? 'user_id, group_id' : 'id';
    const selected = await selectSchemaRows(db, table, wanted, columnMap[table], orderBy);
    rowsByTable[table] = selected.rows;
    if (selected.missing.length) missingColumns[table] = selected.missing;
  }
  const { users, support_groups: groups, memberships, departments } = rowsByTable;
  const groupActive = !(missingColumns.support_groups ?? []).includes('active');
  const activeUsers = users.filter((user) => Number(user.active) === 1);
  const ticketAccess = [];
  if ('tickets' in tables) {
    for (const user of activeUsers) {
      const predicate = userTicketPredicate({ groupActive });
      const count = await firstRow(db,
        `SELECT count(*) AS count FROM tickets t WHERE ${predicate}`,
        user.role, user.id, user.role, user.id);
      const ids = await allRows(db,
        `SELECT t.id FROM tickets t WHERE ${predicate} ORDER BY t.number LIMIT 20`,
        user.role, user.id, user.role, user.id);
      ticketAccess.push({
        user_id: user.id, role: user.role, count: Number(count?.count ?? 0),
        sample_ids: ids.map((row) => row.id),
      });
    }
  }
  const requestAccess = [];
  if ('catalog_requests' in tables) {
    for (const user of activeUsers) {
      const predicate = userRequestPredicate();
      const count = await firstRow(db,
        `SELECT count(*) AS count FROM catalog_requests r WHERE ${predicate}`,
        user.role, user.id, user.role, user.id, user.id);
      requestAccess.push({ user_id: user.id, role: user.role, count: Number(count?.count ?? 0) });
    }
  }
  const visibility = {
    public: attachments.counts?.public ?? 0,
    private: attachments.counts?.private ?? 0,
    by_status: {
      approved: attachments.counts?.approved ?? 0,
      pending: attachments.counts?.pending ?? 0,
      rejected: attachments.counts?.rejected ?? 0,
    },
  };
  return {
    users,
    groups,
    memberships,
    departments,
    ticket_access: ticketAccess,
    request_access: requestAccess,
    attachment_visibility: visibility,
    schema: {
      missing_tables: missingTables,
      missing_columns: missingColumns,
    },
    digest: digestJson({ users, groups, memberships, departments, ticketAccess, requestAccess, visibility }),
  };
}

async function inspectSearch(db, database) {
  const tables = database.tables ?? {};
  const schema = {
    missing_tables: ['tickets', 'users', 'articles', 'article_versions']
      .filter((name) => !(name in tables)),
  };
  if (!('tickets' in tables)) {
    return { terms: [], queries: [], schema, digest: digestJson({ terms: [], queries: [] }) };
  }
  const titleRows = await allRows(db,
    'SELECT title FROM tickets ORDER BY number LIMIT 12');
  const terms = [...new Set([
    ...SEARCH_TERMS,
    ...titleRows.map((row) => String(row.title ?? '').trim().slice(0, 12)).filter(Boolean),
  ])];
  const users = 'users' in tables
    ? (await allRows(db, `SELECT id, role FROM users WHERE active = 1 ORDER BY id LIMIT 20`))
    : [];
  const groupActive = (database.columns?.support_groups ?? []).includes('active');
  const queries = [];
  for (const term of terms) {
    const pattern = `%${term}%`;
    const ticketRows = await allRows(db,
      `SELECT id, number, title FROM tickets t
       WHERE t.title LIKE ? OR t.description LIKE ? OR t.tags LIKE ?
       ORDER BY t.number LIMIT 100`,
      pattern, pattern, pattern);
    const visible = [];
    for (const user of users) {
      const predicate = userTicketPredicate({ groupActive });
      const rows = await allRows(db,
        `SELECT t.id FROM tickets t
         WHERE (t.title LIKE ? OR t.description LIKE ? OR t.tags LIKE ?) AND ${predicate}
         ORDER BY t.number LIMIT 20`,
        pattern, pattern, pattern, user.role, user.id, user.role, user.id);
      visible.push({ user_id: user.id, count: rows.length, sample_ids: rows.map((row) => row.id) });
    }
    let articles = [];
    if ('articles' in tables && 'article_versions' in tables) {
      articles = (await allRows(db,
        `SELECT a.id, v.title FROM articles a
         JOIN article_versions v ON v.article_id = a.id AND v.version = a.published_version
         WHERE v.title LIKE ? OR v.body LIKE ? ORDER BY a.id LIMIT 100`,
        pattern, pattern)).map((row) => row.id);
    }
    queries.push({
      term,
      tickets: {
        count: ticketRows.length,
        ids: ticketRows.map((row) => row.id),
        numbers: ticketRows.map((row) => row.number),
      },
      visible_by_user: visible,
      articles,
    });
  }
  return { terms, queries, schema, digest: digestJson({ terms, queries }) };
}

async function groupedCounts(db, table, column) {
  return allRows(db, `SELECT ${quoteIdent(column)} AS value, count(*) AS count
    FROM ${quoteIdent(table)} GROUP BY ${quoteIdent(column)} ORDER BY ${quoteIdent(column)}`);
}

async function inspectHistory(db, tables, database) {
  const history = {};
  history.tickets = { count: database.tables.tickets ?? 0 };
  if ('tickets' in tables) {
    history.tickets.by_status = await groupedCounts(db, 'tickets', 'status');
    history.tickets.by_category = await groupedCounts(db, 'tickets', 'category');
    history.tickets.by_group = await groupedCounts(db, 'tickets', 'group_id');
    const range = await firstRow(db,
      'SELECT min(number) AS first_number, max(number) AS last_number FROM tickets');
    history.tickets.number_range = {
      first: range?.first_number ?? null, last: range?.last_number ?? null,
    };
    history.tickets.digest = database.table_digests.tickets;
  }
  history.replies = { count: database.tables.replies ?? 0 };
  if ('replies' in tables) {
    history.replies.by_visibility = await groupedCounts(db, 'replies', 'visibility');
    history.replies.digest = database.table_digests.replies;
  }
  history.requests = { count: database.tables.catalog_requests ?? 0 };
  if ('catalog_requests' in tables) {
    history.requests.by_state = await groupedCounts(db, 'catalog_requests', 'state');
    const linked = await firstRow(db,
      'SELECT count(*) AS count FROM catalog_requests WHERE ticket_id IS NOT NULL');
    history.requests.linked_tickets = Number(linked?.count ?? 0);
    history.requests.digest = database.table_digests.catalog_requests;
  }
  history.approvals = { count: database.tables.catalog_approvals ?? 0 };
  if ('catalog_approvals' in tables) {
    history.approvals.by_step = await groupedCounts(db, 'catalog_approvals', 'step');
    history.approvals.by_decision = await groupedCounts(db, 'catalog_approvals', 'decision');
    const approvals = await allRows(db,
      `SELECT request_id, content_version, step, actor_id, decision, reason, event_id, decided_at
       FROM catalog_approvals ORDER BY request_id, content_version, step`);
    history.approvals.rows = approvals;
    history.approvals.rows_sha256 = digestJson(approvals);
    history.approvals.digest = database.table_digests.catalog_approvals;
  }
  history.operations = { count: database.tables.operations ?? 0 };
  if ('operations' in tables) {
    history.operations.by_action = await allRows(db,
      `SELECT action, count(*) AS count FROM operations GROUP BY action ORDER BY action`);
    history.operations.digest = database.table_digests.operations;
  }
  history.merges = { count: database.tables.ticket_merges ?? 0 };
  if ('ticket_merges' in tables) {
    history.merges.digest = database.table_digests.ticket_merges;
  }
  history.assets = { count: database.tables.assets ?? 0 };
  if ('assets' in tables) {
    history.assets.by_status = await groupedCounts(db, 'assets', 'status');
    history.assets.digest = database.table_digests.assets;
  }
  history.digest = digestJson(history);
  history.schema = {
    missing_tables: ['tickets', 'replies', 'catalog_requests', 'catalog_approvals',
      'operations', 'ticket_merges', 'assets'].filter((name) => !(name in tables)),
  };
  return history;
}

export async function snapshotPersistence(db, r2) {
  const database = await inspectDatabase(db);
  const attachments = await inspectAttachments(db, r2, database.tables);
  const acl = await inspectAcl(db, database, attachments);
  const search = await inspectSearch(db, database);
  const history = await inspectHistory(db, database.tables, database);
  return { database, attachments, acl, search, history };
}

/**
 * Open a *working copy* of a Miniflare persistence directory. The canonical
 * backup/restore payload is never opened read-write by this helper.
 */
export async function withPersistence(dataDir, options, callback) {
  const temporary = await mkdtemp(join(tmpdir(), 'surf-snapshot-'));
  const worker = join(temporary, 'worker.mjs');
  await writeFile(worker, 'export default { fetch() { return new Response("ok"); } };\n');
  const mf = new Miniflare({ ...convertV4MiniflareOptions({
    compatibilityDate: options.compatibilityDate ?? '2026-12-08',
    modules: [{ type: 'ESModule', path: worker }],
    modulesRoot: temporary,
    d1Databases: { DB: options.d1Name ?? DEFAULT_D1_NAME },
    r2Buckets: { ATTACHMENTS: options.r2Bucket ?? DEFAULT_R2_BUCKET },
    resourcePersistencePath: dataDir,
  }), telemetry: { enabled: false }, enableDevRegistry: false });
  try {
    const db = await mf.getD1Database('DB');
    const r2 = await mf.getR2Bucket('ATTACHMENTS');
    return await callback({ mf, db, r2 });
  } finally {
    await mf.dispose();
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function withDataCopy(dataDir, options, callback) {
  const work = await mkdtemp(join(tmpdir(), 'surf-inspect-'));
  const copy = join(work, 'data');
  try {
    await cp(dataDir, copy, { recursive: true });
    return await withPersistence(copy, options, callback);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function inspectDataDirectory(dataDir, options = {}) {
  return withDataCopy(dataDir, options, async ({ db, r2 }) =>
    snapshotPersistence(db, r2));
}

function equalJson(a, b) {
  return digestJson(a) === digestJson(b);
}

// Manifests written before approved staging copies were treated as explicit
// references may list the same staging_key as both a row reference and an
// extra object. Normalize those legacy entries by the exact key references in
// the snapshot so an existing backup remains restorable while truly orphaned
// objects still differ.
function attachmentInventoryDigest(attachments = {}) {
  if (attachments.present !== true) return digestJson({ present: false });
  const referenced = new Set();
  for (const row of attachments.rows ?? []) {
    if (row.object_key) referenced.add(row.object_key);
    if (row.staging_key) referenced.add(row.staging_key);
  }
  return digestJson({
    present: true,
    rows: attachments.rows ?? [],
    missing_objects: attachments.missing_objects ?? [],
    mismatched_objects: attachments.mismatched_objects ?? [],
    orphan_targets: attachments.orphan_targets ?? [],
    extra_objects: (attachments.extra_objects ?? [])
      .filter((object) => !referenced.has(object.key)),
    approved_sha256_digest: attachments.approved_sha256_digest ?? null,
  });
}

function check(id, label, ok, details = undefined, severity = 'fail') {
  return { id, label, status: ok ? 'pass' : severity, ...(details === undefined ? {} : { details }) };
}

export function compareSnapshots(expected, actual) {
  const checks = [];
  const expectedDatabase = expected.database ?? {};
  const actualDatabase = actual.database ?? {};
  checks.push(check('database.quick_check', 'SQLite quick_check',
    expectedDatabase.quick_check?.ok === true && actualDatabase.quick_check?.ok === true,
    { expected: expectedDatabase.quick_check, actual: actualDatabase.quick_check }));

  const expectedTables = expectedDatabase.tables ?? {};
  const actualTables = actualDatabase.tables ?? {};
  const tableDiffs = [];
  for (const name of new Set([...Object.keys(expectedTables), ...Object.keys(actualTables)])) {
    if (expectedTables[name] !== actualTables[name]) {
      tableDiffs.push({ table: name, expected: expectedTables[name] ?? null, actual: actualTables[name] ?? null });
    }
  }
  checks.push(check('database.tables', 'D1 のテーブル件数', tableDiffs.length === 0, tableDiffs));

  const expectedDigests = expectedDatabase.table_digests ?? {};
  const actualDigests = actualDatabase.table_digests ?? {};
  const digestDiffs = [];
  for (const name of new Set([...Object.keys(expectedDigests), ...Object.keys(actualDigests)])) {
    if (expectedDigests[name] !== actualDigests[name]) {
      digestDiffs.push({ table: name, expected: expectedDigests[name] ?? null, actual: actualDigests[name] ?? null });
    }
  }
  checks.push(check('database.digests', 'D1 の行ダイジェスト', digestDiffs.length === 0, digestDiffs));
  checks.push(check('database.migrations', '適用済みマイグレーション',
    equalJson(expectedDatabase.migrations ?? [], actualDatabase.migrations ?? []),
    { expected: expectedDatabase.migrations, actual: actualDatabase.migrations }));

  const expectedAttachments = expected.attachments ?? {};
  const actualAttachments = actual.attachments ?? {};
  checks.push(check('attachments.source_integrity', 'バックアップ元の添付整合性',
    expectedAttachments.ok === true,
    { missing: expectedAttachments.missing_objects, mismatched: expectedAttachments.mismatched_objects,
      orphan_targets: expectedAttachments.orphan_targets }));
  checks.push(check('attachments.targets', '添付の対象チケット／申請',
    (actualAttachments.orphan_targets ?? []).length === 0,
    actualAttachments.orphan_targets));
  checks.push(check('attachments.approved_sha256', '許可済みバイトの SHA-256',
    (actualAttachments.missing_objects ?? []).length === 0 &&
    (actualAttachments.mismatched_objects ?? []).length === 0 &&
    actualAttachments.ok === true,
    { missing: actualAttachments.missing_objects, mismatched: actualAttachments.mismatched_objects,
      approved_sha256_digest: actualAttachments.approved_sha256_digest }));
  checks.push(check('attachments.staging', '隔離領域の保留バイト',
    (actualAttachments.rows ?? []).filter((row) => row.status === 'pending' && !row.object_exists).length === 0,
    (actualAttachments.rows ?? []).filter((row) => row.status === 'pending' && !row.object_exists)));
  checks.push(check('attachments.inventory', '添付メタデータと R2 の照合',
    attachmentInventoryDigest(expectedAttachments) === attachmentInventoryDigest(actualAttachments),
    {
      expected: attachmentInventoryDigest(expectedAttachments),
      actual: attachmentInventoryDigest(actualAttachments),
    }));
  if ((actualAttachments.extra_objects ?? []).length) {
    checks.push(check('attachments.extra_objects', '未参照の R2 オブジェクト',
      false, actualAttachments.extra_objects, 'warning'));
  }

  const expectedAcl = expected.acl ?? {};
  const actualAcl = actual.acl ?? {};
  checks.push(check('acl', '利用者・所属・閲覧範囲',
    expectedAcl.digest === actualAcl.digest &&
    equalJson(expectedAcl.users ?? [], actualAcl.users ?? []) &&
    equalJson(expectedAcl.memberships ?? [], actualAcl.memberships ?? []) &&
    equalJson(expectedAcl.groups ?? [], actualAcl.groups ?? []) &&
    equalJson(expectedAcl.ticket_access ?? [], actualAcl.ticket_access ?? []),
    {
      expected: expectedAcl.digest, actual: actualAcl.digest,
      ticket_access: actualAcl.ticket_access,
    }));

  const expectedSearch = expected.search ?? {};
  const actualSearch = actual.search ?? {};
  checks.push(check('search', 'チケット／公開記事の検索結果',
    expectedSearch.digest === actualSearch.digest,
    { expected: expectedSearch.digest, actual: actualSearch.digest,
      terms: actualSearch.terms }));

  const expectedHistory = expected.history ?? {};
  const actualHistory = actual.history ?? {};
  checks.push(check('history', 'チケット・申請・承認履歴',
    expectedHistory.digest === actualHistory.digest &&
    equalJson(expectedHistory.tickets?.number_range, actualHistory.tickets?.number_range) &&
    expectedHistory.approvals?.rows_sha256 === actualHistory.approvals?.rows_sha256,
    {
      expected: expectedHistory.digest, actual: actualHistory.digest,
      tickets: actualHistory.tickets,
      approvals: {
        count: actualHistory.approvals?.count ?? 0,
        rows_sha256: actualHistory.approvals?.rows_sha256 ?? null,
      },
    }));

  const failed = checks.filter((item) => item.status === 'fail');
  const warnings = checks.filter((item) => item.status === 'warning');
  const passed = checks.filter((item) => item.status === 'pass');
  const tables = actualDatabase.tables ?? {};
  const rowCount = Object.values(tables).reduce((sum, count) => sum + Number(count ?? 0), 0);
  const summary = {
    status: failed.length ? 'failed' : 'verified',
    passed: passed.length,
    failed: failed.length,
    warnings: warnings.length,
    table_count: Object.keys(tables).length,
    row_count: rowCount,
    attachment_count: actualAttachments.counts?.total ?? 0,
    approved_attachment_count: actualAttachments.counts?.approved ?? 0,
    approved_attachment_bytes: actualAttachments.counts?.approved_bytes ?? 0,
    approved_sha256_digest: actualAttachments.approved_sha256_digest ?? null,
    ticket_count: actualHistory.tickets?.count ?? 0,
    approval_count: actualHistory.approvals?.count ?? 0,
    acl_digest: actualAcl.digest ?? null,
    search_digest: actualSearch.digest ?? null,
    history_digest: actualHistory.digest ?? null,
  };
  return { status: summary.status, checks, summary, expected, actual };
}

export function buildRestoreReport({
  manifest, manifestSha256, targetPath, reportId, generatedAt, comparison,
  schemaApplied = false,
}) {
  const actual = comparison.actual;
  return {
    id: reportId,
    backup_id: manifest.backup_id,
    label: manifest.label ?? null,
    status: comparison.status,
    generated_at: generatedAt,
    restored_at: generatedAt,
    source_created_at: manifest.created_at,
    format_version: manifest.format_version,
    schema_version: REPORT_SCHEMA_VERSION,
    target_path: targetPath,
    source: manifest.source ?? {},
    manifest_sha256: manifestSha256,
    payload_sha256: manifest.integrity.payload_tree_sha256,
    source_tree_sha256: manifest.integrity.source_tree_sha256,
    summary: { ...comparison.summary, schema_applied: schemaApplied },
    checks: comparison.checks,
    database: actual.database,
    counts: actual.database?.tables ?? {},
    attachments: actual.attachments,
    acl: actual.acl,
    search: actual.search,
    history: actual.history,
  };
}

export function reportIsVerified(report) {
  return report?.status === 'verified' && report?.summary?.failed === 0;
}

export { BackupError };
