#!/usr/bin/env node
// Export, plan and apply the authority ledger for restored data.
import { lstat, open, mkdir, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  BACKUP_FORMAT, BACKUP_MANIFEST_FILE, BACKUP_STATE_FILE, BackupError, RESTORE_FORMAT, RESTORE_PENDING_FILE,
  RESTORE_PENDING_TABLE, RESTORE_REPORT_FILE, RESTORE_STATE_FILE, canonicalJson, digestJson,
  ensureHomePath, isDirectory, pathExists, readJson, readRestorePendingMarker, sha256Hex,
  writeJsonAtomic,
} from './backup-common.mjs';
import { reportIsVerified, withDataCopy, withPersistence } from './backup-snapshot.mjs';
import { checkCompany, companyOptions } from './company.mjs';
import { runPrune } from './prune-common.mjs';
import { expiredRoots as retentionExpiredRoots } from '../dist/index.js';

export const ACCESS_LEDGER_FORMAT = 'surf-restore-access';
export const ACCESS_LEDGER_VERSION = 1;
export const ACCESS_PLAN_FORMAT = 'surf-restore-access-plan';
export const ACCESS_RESULT_FORMAT = 'surf-restore-access-result';
export const ACCESS_RESULT_FILE = 'restore-access.json';

export const DELETED_ROW_TABLES = Object.freeze({
  asset_relations: ['source_id', 'target_id', 'type'],
  asset_tickets: ['asset_id', 'ticket_id'],
  catalog_designer_drafts: ['item_id'],
  change_assets: ['change_id', 'asset_id'],
  outage_tickets: ['ticket_id'],
  surf_draft_payloads: ['draft_id'],
  surf_intune_results: ['observation'],
  surf_mock_accounts: ['external_id'],
  surf_ticket_links: ['first_id', 'second_id'],
  ticket_label_links: ['ticket_id', 'label_id'],
  operation_notes: ['event_id'],
});

export const RETAINED_TABLE_KEYS = Object.freeze({
  users: ['id'],
  tickets: ['id'],
  replies: ['id'],
  articles: ['id'],
  catalog_requests: ['id'],
  assets: ['id'],
  attachments: ['id'],
  policy_versions: ['id'],
});

export const STATE_TABLE_KEYS = Object.freeze([
  'users', 'support_groups', 'memberships', 'catalog_owners', 'catalog_managers',
  'catalog_approval_delegations', 'governance_auditor_grants',
  'governance_auditor_revocations',
  'assist_external_approvals', 'assist_modes', 'policy_withdrawals', 'articles_published',
  'assist_reply_policies', 'assist_routing_policies', 'assist_watch_stops',
  'external_stops', 'delivery_destinations',
  'integration_connections', 'integration_external_ids',
  'policy_reply_grants', 'policy_reply_stops',
  'agent_absences', 'report_recipients', 'integration_ai_preferences',
  'surf_request_drafts', 'surf_request_read_holds',
  'surf_scim_users', 'surf_scim_groups', 'surf_scim_group_members',
  'surf_request_read_releases',
]);

// New ledgers carry these snapshots. Older ledgers may omit the key and are
// handled as legacy ledgers by the checks that need each snapshot.
const OPTIONAL_STATE_TABLE_KEYS = Object.freeze(new Set([
  'external_stops', 'governance_auditor_grants', 'delivery_destinations',
  'integration_connections', 'integration_external_ids',
]));

// Decisions about automatic AI replies and transfers. They only ever grow, so a
// row found only in the ledger is a decision the restored data does not know.
const AUTOMATION_TABLES = Object.freeze({
  assist_reply_policies: ['version'],
  assist_routing_policies: ['version'],
  assist_watch_stops: ['version'],
  policy_reply_grants: ['seq'],
  policy_reply_stops: ['article_id', 'version'],
});

export const LOGIN_TABLES = Object.freeze([
  'local_sessions', 'surf_oidc_sessions', 'surf_oidc_states',
  'integration_idp_sessions', 'integration_idp_assertions', 'surf_case_viewers',
]);

export const EXCLUDED_DELETE_TABLES = Object.freeze({
  users: '利用者の行は保持削除の専用段階で参照を確かめて消す表。復元では控えの状態と照合する',
  report_recipients: '月次レポートの宛先として利用者の消去と復元の適用で状態に合わせて扱う表',
  surf_scim_users: 'SCIM の写しとして利用者の消去と復元の適用で扱う表',
  catalog_managers: '承認の担当として控えの状態に合わせて同期する表',
  catalog_owners: '承認の担当として控えの状態に合わせて同期する表',
  memberships: '所属として控えの状態に合わせて同期する表',
  local_sessions: 'ログイン情報として適用時に削除する表',
  surf_case_viewers: 'ログイン情報として適用時に削除する表',
  surf_oidc_sessions: 'ログイン情報として適用時に削除する表',
  surf_oidc_states: 'ログイン情報として適用時に削除する表',
  integration_idp_sessions: 'ログイン情報として適用時に削除し、期限切れを保持処理で消す表',
  integration_idp_assertions: 'ログイン情報として適用時に削除し、期限切れを保持処理で消す表',
  retention_checks: '保持期間の削除処理の途中で条件を確かめる一時表で、同じ処理の最後に消す表',
  retention_ends: '保持期間の数え始めを記録する内部台帳で、対象行の削除に合わせて消す表',
  retention_expired: '保持期間の削除処理の途中で使う削除対象の一時一覧で、同じ処理の最後に消す表',
  retention_files: 'R2 から消した添付・規程原本の待ち行列から、消し終えた行を除く表',
  retention_erased: '保持期間を過ぎて氏名などを消した利用者の内部記録で、利用者の行を消す時に合わせて消す表',
  retention_state: '保持削除の時計停止・続き位置・最後の削除と失敗・復元後の保留を持つ内部状態の表',
  surf_request_read_releases: '照会の再承認として控えに合わせて取消を適用する表',
  surf_scim_group_members: 'SCIMのグループ所属として控えに合わせて削除する表',
  surf_scim_groups: 'SCIMのグループとして控えに合わせて削除する表',
  surf_scim_gates: 'リクエスト内の排他制御で、処理と同時に削除する一時行の表',
  surf_scim_requests: '直近60秒の呼出回数枠で、時間とともに消える一時行の表',
  surf_contract_locks: '実行中の排他ロックで、処理終了時に削除する一時行の表',
  surf_app_contacts: '起動設定から毎回作り直す連絡先設定の表',
  surf_notice_templates: '起動設定から毎回作り直す通知文面の表',
  delivery_destinations: '定時の処理用の内部利用者の配送先を起動時に消す表',
});

export const DELETE_TABLE_POLICY = Object.freeze({
  ...Object.fromEntries(Object.keys(DELETED_ROW_TABLES).map((table) => [table, {
    kind: 'deleted', reason: '控えの残っている行だけを残し、復元先の余分な行を削除する表',
  }])),
  ...Object.fromEntries(Object.entries(EXCLUDED_DELETE_TABLES).map(([table, reason]) => [
    table, { kind: 'excluded', reason },
  ])),
});

function quoteIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

function nowIso(now) {
  return new Date(now).toISOString();
}

async function tableColumns(db, table) {
  const exists = await db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
  ).bind(table).first();
  if (!exists) return null;
  return (await db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all()).results
    .map((row) => row.name);
}

function rowsPlan(columnsMap, table, wanted, defaults, statements) {
  const columns = columnsMap.get(table);
  if (!columns) return { present: false, columns: [], rows: [] };
  const present = new Set(columns);
  const selected = wanted.filter((name) => present.has(name));
  let index = null;
  if (selected.length) {
    const order = selected.map(quoteIdent).join(', ');
    index = statements.length;
    statements.push(`SELECT ${selected.map(quoteIdent).join(', ')}
        FROM ${quoteIdent(table)} ORDER BY ${order}`);
  }
  return { present: true, columns, wanted, defaults, present, index };
}

function rowsResult(plan, results) {
  if (!plan.present) return { present: false, columns: [], rows: [] };
  const rows = plan.index === null ? [] : (results[plan.index]?.results ?? []).map((row) =>
    Object.fromEntries(plan.wanted.map((name) => {
      const value = plan.present.has(name) ? row[name] : (plan.defaults[name] ?? null);
      return [name, value ?? null];
    })));
  return { present: true, columns: plan.columns, rows };
}

function parseScope(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw !== 'string') return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

const STATE_TABLE_WANTED = Object.freeze({
  users: [['id', 'active', 'role', 'department', 'manager_id', 'issuer', 'subject'],
    { active: 1, manager_id: null }],
  support_groups: [['id', 'active', 'successor_id'], { active: 1, successor_id: null }],
  memberships: [['user_id', 'group_id'], {}],
  catalog_owners: [['item_id', 'approver_id'], {}],
  catalog_managers: [['user_id', 'approver_id'], {}],
  catalog_approval_delegations: [['id', 'state', 'ends_at', 'cancelled_at'], {}],
  governance_auditor_grants: [['id', 'user_id', 'expires_at', 'effective'], { expires_at: null, effective: 1 }],
  governance_auditor_revocations: [['grant_id', 'user_id', 'revoked_by', 'revoked_at'], {}],
  delivery_destinations: [['user_id', 'channel', 'active'], { active: 1 }],
  integration_connections: [['source', 'status'], { status: 'available' }],
  integration_external_ids: [['source', 'resource_type', 'external_id', 'active'], { active: 1 }],
  policy_withdrawals: [['code', 'version_id', 'actor_id', 'withdrawn_at'], {}],
  agent_absences: [['id', 'state'], {}],
  report_recipients: [['user_id', 'active'], {}],
  integration_ai_preferences: [['user_id', 'enabled'], {}],
  surf_request_drafts: [['id', 'state'], {}],
  surf_request_read_holds: [['request_id', 'requester_id', 'version'], {}],
  surf_scim_users: [['id', 'user_id', 'deleted_at', 'external_id'], {}],
  surf_scim_groups: [['id'], {}],
  surf_scim_group_members: [['group_id', 'scim_user_id'], {}],
  surf_request_read_releases: [['request_id', 'client', 'source', 'viewer', 'coverage', 'authz'], {}],
});

const RETENTION_LEDGER_KINDS = Object.freeze([
  'ticket', 'request', 'change', 'knowledge', 'asset',
  'settings', 'draft', 'user', 'audit', 'record',
]);

const RETENTION_ROOT_KINDS = Object.freeze({
  tickets: 'ticket',
  catalog_requests: 'request',
  assets: 'asset',
  articles: 'knowledge',
  policy_versions: 'knowledge',
});

function validateDeletedCutoffs(value, label = 'deleted_cutoffs') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BackupError('LEDGER_FORMAT', `控えの ${label} の形式が不正です。`);
  }
  for (const [kind, at] of Object.entries(value)) {
    if (!RETENTION_LEDGER_KINDS.includes(kind) ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at) ||
        !Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at) {
      throw new BackupError('LEDGER_FORMAT',
        `控えの ${label} の値が不正です。`, { kind });
    }
  }
  return value;
}

// Tables whose active state comes from the ledger. The day a row was turned off
// must come from the same place, or a row turned on and off again after the
// backup would count from the older day.
const RETENTION_ENDED_TABLES = Object.freeze([
  'users', 'support_groups', 'delivery_destinations', 'report_recipients', 'integration_external_ids',
]);

function validateRetentionEnded(value) {
  if (!Array.isArray(value) || value.some((row) => !Array.isArray(row) || row.length !== 3
      || !RETENTION_ENDED_TABLES.includes(row[0]) || typeof row[1] !== 'string' || !row[1]
      || typeof row[2] !== 'string' || !Number.isFinite(Date.parse(row[2])))) {
    throw new BackupError('LEDGER_FORMAT', '控えの終わりの日の形式が不正です。');
  }
  return value;
}

function ledgerDeletedCutoffs(ledger) {
  return ledger.retention?.deleted_cutoffs ?? {};
}

function retentionMissingRowChecker(ledger, restored) {
  const cutoffs = ledgerDeletedCutoffs(ledger);
  const retainedPolicyVersionIds = (ledger.remaining_ids.retained.policy_versions?.rows ?? [])
    .map((row) => String(row.id));
  const cache = new Map();
  const expiredSet = async (kind) => {
    if (!cache.has(kind)) {
      const cutoff = cutoffs[kind];
      try {
        const rows = cutoff ? await retentionExpiredRoots(restored.db, kind, cutoff, undefined,
          { retainedPolicyVersionIds }) : [];
        cache.set(kind, new Set(rows.map((row) => `${row.table}\u0000${row.id}`)));
      } catch {
        // An old schema that cannot be evaluated must keep the row rejected.
        cache.set(kind, new Set());
      }
    }
    return cache.get(kind);
  };
  const rootExpired = async (table, id) => {
    const expired = await expiredSet(RETENTION_ROOT_KINDS[table]);
    return expired.has(`${table}\u0000${String(id)}`);
  };
  const ledgerIds = new Map();
  for (const table of Object.keys(RETAINED_TABLE_KEYS)) {
    ledgerIds.set(table, new Set((ledger.remaining_ids.retained[table]?.rows ?? [])
      .map((row) => String(row.id))));
  }
  const childParent = async (table, id) => {
    try {
      if (table === 'replies') {
        const row = await restored.db.prepare(
          'SELECT ticket_id FROM replies WHERE id=?').bind(String(id)).first();
        return row ? { table: 'tickets', id: String(row.ticket_id) } : null;
      }
      if (table === 'attachments') {
        const row = await restored.db.prepare(
          'SELECT target_type,target_id FROM attachments WHERE id=?').bind(String(id)).first();
        const parentTable = row?.target_type === 'ticket' ? 'tickets'
          : row?.target_type === 'request' ? 'catalog_requests' : null;
        return parentTable ? { table: parentTable, id: String(row.target_id) } : null;
      }
    } catch {
      return null;
    }
    return null;
  };
  return async (table, row) => {
    const id = String(row.id);
    if (RETENTION_ROOT_KINDS[table]) return rootExpired(table, id);
    if (table === 'replies' || table === 'attachments') {
      const parent = await childParent(table, id);
      if (!parent) return false;
      if (ledgerIds.get(parent.table)?.has(parent.id)) return false;
      return rootExpired(parent.table, parent.id);
    }
    return false;
  };
}

function neededTables({ state, remaining, operations }) {
  const names = new Set();
  if (state) {
    for (const table of Object.keys(STATE_TABLE_WANTED)) names.add(table);
    names.add('assist_external_approvals');
    names.add('assist_modes');
    names.add('external_stops');
    names.add('articles');
    for (const table of Object.keys(AUTOMATION_TABLES)) names.add(table);
  }
  if (remaining) {
    for (const table of Object.keys(DELETED_ROW_TABLES)) names.add(table);
    for (const table of Object.keys(RETAINED_TABLE_KEYS)) names.add(table);
  }
  if (operations) names.add('operations');
  if (state && remaining && operations) for (const table of ['retention_state', 'retention_ends']) names.add(table);
  return [...names].sort();
}

async function loadAccessSchema(db, options) {
  const existing = new Set(((await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table'",
  ).all()).results ?? []).map((row) => row.name));
  const columns = new Map();
  for (const table of neededTables(options)) {
    if (!existing.has(table)) {
      columns.set(table, null);
      continue;
    }
    const rows = (await db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all()).results ?? [];
    columns.set(table, rows.map((row) => row.name));
  }
  return columns;
}

async function readAccessParts(db, columns, { state, remaining, operations, auditorAt }) {
  const statements = [];
  const statePlans = state ? {} : null;
  const deletedPlans = remaining ? {} : null;
  const retainedPlans = remaining ? {} : null;
  let auditorGrants = null;
  let externalApprovals = null;
  let modes = null;
  let stops = null;
  let articlePublished = null;
  let operationPlan = null;
  let retentionPlan = null;
  let endedPlan = null;

  if (state) {
    const addRows = (table) => {
      const [wanted, defaults] = STATE_TABLE_WANTED[table];
      statePlans[table] = rowsPlan(columns, table, wanted, defaults, statements);
    };
    for (const table of [
      'users', 'support_groups', 'memberships', 'catalog_owners', 'catalog_managers',
      'catalog_approval_delegations', 'governance_auditor_revocations',
    ]) addRows(table);

    const grantColumns = columns.get('governance_auditor_grants');
    if (grantColumns) {
      const fields = ['id', 'user_id', 'expires_at', 'effective'];
      const projections = fields.slice(0, 3).map((name) =>
        grantColumns.includes(name) ? `g.${name}` : `NULL AS ${name}`);
      // Only the newest grant of a person counts, even when it was revoked.
      projections.push(grantColumns.includes('granted_at')
        ? `NOT EXISTS (SELECT 1 FROM governance_auditor_grants n WHERE n.user_id=g.user_id
            AND (n.granted_at > g.granted_at OR (n.granted_at = g.granted_at AND n.id > g.id))) AS effective`
        : '1 AS effective');
      const where = [];
      const args = [];
      if (auditorAt !== undefined) {
        const revokeColumns = columns.get('governance_auditor_revocations');
        if (revokeColumns?.includes('grant_id')) {
          where.push('NOT EXISTS (SELECT 1 FROM governance_auditor_revocations r WHERE r.grant_id=g.id)');
        }
        if (grantColumns.includes('expires_at')) {
          where.push('g.expires_at > ?');
          args.push(auditorAt);
        }
        if (grantColumns.includes('granted_at')) {
          where.push('g.granted_at <= ?');
          args.push(auditorAt);
        }
      }
      const index = statements.length;
      statements.push({
        sql: `SELECT ${projections.join(',')} FROM governance_auditor_grants g
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
          ORDER BY ${grantColumns.includes('id') ? 'g.id' : 'g.rowid'}`,
        args,
      });
      auditorGrants = {
        present: true,
        columns: grantColumns.includes('expires_at') ? fields : ['id', 'user_id', 'effective'],
        wanted: fields,
        defaults: { expires_at: null },
        presentColumns: new Set([...grantColumns, 'effective']),
        index,
      };
    } else {
      auditorGrants = { present: false, columns: [], rows: [] };
    }

    const externalColumns = columns.get('assist_external_approvals');
    if (externalColumns) {
      const index = statements.length;
      statements.push(`SELECT a.version,a.provider,a.endpoint,a.model,a.scope,a.created_at
      FROM assist_external_approvals a
      WHERE a.version=(SELECT max(version) FROM assist_external_approvals b WHERE b.provider=a.provider)
      ORDER BY a.provider`);
      externalApprovals = { columns: externalColumns, index };
    } else {
      externalApprovals = { columns: null, index: null };
    }

    const modeColumns = columns.get('assist_modes');
    if (modeColumns) {
      const index = statements.length;
      statements.push('SELECT version,mode FROM assist_modes ORDER BY version DESC LIMIT 1');
      modes = { columns: modeColumns, index };
    } else {
      modes = { columns: null, index: null };
    }

    const stopColumns = columns.get('external_stops');
    if (stopColumns) {
      const index = statements.length;
      statements.push(`SELECT s.version,s.kind,s.target,s.stopped,s.created_at
      FROM external_stops s
      WHERE s.version=(SELECT max(x.version) FROM external_stops x WHERE x.kind=s.kind AND x.target=s.target)
      ORDER BY s.kind,s.target`);
      stops = { columns: stopColumns, index };
    } else {
      stops = { columns: null, index: null };
    }

    statePlans.policy_withdrawals = rowsPlan(columns, 'policy_withdrawals',
      ['code', 'version_id', 'actor_id', 'withdrawn_at'], {}, statements);

    const articleColumns = columns.get('articles');
    articlePublished = { columns: articleColumns, index: null };
    if (articleColumns?.includes('published_version')) {
      const index = statements.length;
      statements.push(`SELECT a.id,v.visibility,v.department
      FROM articles a JOIN article_versions v ON v.article_id=a.id AND v.version=a.published_version
      ORDER BY a.id`);
      articlePublished.index = index;
    }

    for (const [table, wanted] of Object.entries(AUTOMATION_TABLES)) {
      statePlans[table] = rowsPlan(columns, table, wanted, {}, statements);
    }
    for (const table of [
      'agent_absences', 'report_recipients', 'integration_ai_preferences',
      'delivery_destinations', 'integration_connections', 'integration_external_ids',
      'surf_request_drafts', 'surf_request_read_holds', 'surf_scim_users',
      'surf_scim_groups', 'surf_scim_group_members', 'surf_request_read_releases',
    ]) addRows(table);
  }

  if (remaining) {
    for (const [table, wanted] of Object.entries(DELETED_ROW_TABLES)) {
      deletedPlans[table] = rowsPlan(columns, table, wanted, {}, statements);
    }
    for (const [table, wanted] of Object.entries(RETAINED_TABLE_KEYS)) {
      retainedPlans[table] = rowsPlan(columns, table, wanted, {}, statements);
    }
  }

  if (operations) {
    const operationColumns = columns.get('operations');
    if (operationColumns) {
      const index = statements.length;
      statements.push('SELECT event_id,occurred_at FROM operations ORDER BY occurred_at,event_id');
      operationPlan = { index };
    } else {
      operationPlan = { index: null };
    }
    if (state && remaining) {
      const retentionColumns = columns.get('retention_state');
      // Only a database from before the table has no record. A table without the
      // column cannot say what was deleted.
      if (retentionColumns && !retentionColumns.includes('deleted_cutoffs')) {
        throw new BackupError('LEDGER_FORMAT', '保持削除の期限の記録を読み取れません。');
      }
      if (retentionColumns) {
        const index = statements.length;
        statements.push('SELECT deleted_cutoffs FROM retention_state WHERE singleton=1');
        retentionPlan = { index };
      } else {
        retentionPlan = { index: null };
      }
      if (columns.get('retention_ends')) {
        endedPlan = { index: statements.length };
        statements.push(`SELECT table_name,target_id,ended_at FROM retention_ends
          WHERE table_name IN (${RETENTION_ENDED_TABLES.map((table) => `'${table}'`).join(',')})
          ORDER BY table_name,target_id`);
      }
    }
  }

  const results = statements.length
    ? await db.batch(statements.map((entry) => typeof entry === 'string'
      ? db.prepare(entry) : db.prepare(entry.sql).bind(...entry.args)))
    : [];

  let tables = null;
  if (state) {
    tables = {};
    tables.users = rowsResult(statePlans.users, results);
    tables.support_groups = rowsResult(statePlans.support_groups, results);
    tables.memberships = rowsResult(statePlans.memberships, results);
    tables.catalog_owners = rowsResult(statePlans.catalog_owners, results);
    tables.catalog_managers = rowsResult(statePlans.catalog_managers, results);
    tables.catalog_approval_delegations = rowsResult(statePlans.catalog_approval_delegations, results);
    tables.governance_auditor_grants = auditorGrants.present
      ? {
        present: true,
        columns: auditorGrants.columns,
        rows: (results[auditorGrants.index]?.results ?? []).map((row) => ({
          id: row.id,
          user_id: row.user_id,
          expires_at: row.expires_at ?? null,
          effective: Number(row.effective),
        })),
      }
      : { present: false, columns: [], rows: [] };
    tables.governance_auditor_revocations = rowsResult(
      statePlans.governance_auditor_revocations, results,
    );

    if (!externalApprovals.columns) {
      tables.assist_external_approvals = { present: false, columns: [], rows: [] };
    } else {
      const rows = results[externalApprovals.index]?.results ?? [];
      tables.assist_external_approvals = {
        present: true,
        columns: externalApprovals.columns,
        rows: rows.map((row) => ({
          version: row.version,
          provider: row.provider,
          endpoint: row.endpoint,
          model: row.model,
          scope: parseScope(row.scope),
          created_at: row.created_at,
        })),
      };
    }

    if (!modes.columns) {
      tables.assist_modes = { present: false, columns: [], rows: [] };
    } else {
      const row = (results[modes.index]?.results ?? [])[0];
      tables.assist_modes = {
        present: true,
        columns: modes.columns,
        rows: row ? [{ version: row.version, mode: row.mode }] : [],
      };
    }

    if (!stops.columns) {
      tables.external_stops = { present: false, columns: [], rows: [] };
    } else {
      const rows = results[stops.index]?.results ?? [];
      tables.external_stops = {
        present: true,
        columns: stops.columns,
        rows: rows.map((row) => ({
          version: row.version, kind: row.kind, target: row.target,
          stopped: row.stopped, created_at: row.created_at,
        })),
      };
    }

    tables.policy_withdrawals = rowsResult(statePlans.policy_withdrawals, results);

    const articleRows = articlePublished.index === null
      ? []
      : (results[articlePublished.index]?.results ?? []).map((row) => ({
        id: row.id, visibility: row.visibility, department: row.department,
      }));
    tables.articles_published = {
      present: Boolean(articlePublished.columns),
      columns: articlePublished.columns ?? [],
      rows: articleRows,
    };

    for (const table of Object.keys(AUTOMATION_TABLES)) {
      tables[table] = rowsResult(statePlans[table], results);
    }
    tables.agent_absences = rowsResult(statePlans.agent_absences, results);
    tables.report_recipients = rowsResult(statePlans.report_recipients, results);
    tables.integration_ai_preferences = rowsResult(statePlans.integration_ai_preferences, results);
    tables.delivery_destinations = rowsResult(statePlans.delivery_destinations, results);
    tables.integration_connections = rowsResult(statePlans.integration_connections, results);
    tables.integration_external_ids = rowsResult(statePlans.integration_external_ids, results);
    tables.surf_request_drafts = rowsResult(statePlans.surf_request_drafts, results);
    tables.surf_request_read_holds = rowsResult(statePlans.surf_request_read_holds, results);
    tables.surf_scim_users = rowsResult(statePlans.surf_scim_users, results);
    tables.surf_scim_groups = rowsResult(statePlans.surf_scim_groups, results);
    tables.surf_scim_group_members = rowsResult(statePlans.surf_scim_group_members, results);
    tables.surf_request_read_releases = rowsResult(
      statePlans.surf_request_read_releases, results,
    );
  }

  const remainingIds = remaining ? { deleted: {}, retained: {} } : null;
  if (remaining) {
    for (const [table, plan] of Object.entries(deletedPlans)) {
      remainingIds.deleted[table] = rowsResult(plan, results);
    }
    for (const [table, plan] of Object.entries(retainedPlans)) {
      remainingIds.retained[table] = rowsResult(plan, results);
    }
  }

  const operationResult = operations
    ? (() => {
      if (operationPlan.index === null) {
        return { operation_ids: [], last_operation_at: null, entries: [] };
      }
      const rows = results[operationPlan.index]?.results ?? [];
      return {
        operation_ids: rows.map((row) => row.event_id),
        last_operation_at: rows.length ? rows[rows.length - 1].occurred_at : null,
        entries: rows.map((row) => ({
          event_id: String(row.event_id), occurred_at: String(row.occurred_at),
        })),
      };
    })()
    : null;

  let retention = { deleted_cutoffs: {} };
  if (retentionPlan?.index !== null && retentionPlan?.index !== undefined) {
    const row = results[retentionPlan.index]?.results?.[0];
    // An empty record would be taken as "nothing was ever deleted".
    let parsed;
    try {
      parsed = JSON.parse(row?.deleted_cutoffs ?? '');
    } catch {
      throw new BackupError('LEDGER_FORMAT', '保持削除の期限の記録を読み取れません。');
    }
    retention = {
      deleted_cutoffs: { ...validateDeletedCutoffs(parsed, 'retention_state.deleted_cutoffs') },
    };
  }
  if (endedPlan) {
    retention.ended = (results[endedPlan.index]?.results ?? [])
      .map((row) => [String(row.table_name), String(row.target_id), String(row.ended_at)]);
  }
  return { tables, remaining_ids: remainingIds, operations: operationResult, retention };
}

async function collectAccessParts(db, options) {
  const columns = await loadAccessSchema(db, options);
  return readAccessParts(db, columns, options);
}

async function collectStateTables(db) {
  return (await collectAccessParts(db, {
    state: true, remaining: false, operations: false,
  })).tables;
}

async function collectRemainingIds(db) {
  return (await collectAccessParts(db, {
    state: false, remaining: true, operations: false,
  })).remaining_ids;
}

async function collectOperations(db) {
  return (await collectAccessParts(db, {
    state: false, remaining: false, operations: true,
  })).operations;
}

export async function buildAccessLedger(db, { company = null, now } = {}) {
  const options = { state: true, remaining: true, operations: true };
  const columns = await loadAccessSchema(db, options);
  const createdAt = now === undefined ? Date.now() : now;
  const { tables, remaining_ids, operations, retention } = await readAccessParts(db, columns, {
    ...options, auditorAt: nowIso(createdAt),
  });
  const payload = {
    format: ACCESS_LEDGER_FORMAT,
    format_version: ACCESS_LEDGER_VERSION,
    company: company ?? null,
    created_at: nowIso(createdAt),
    last_operation_at: operations.last_operation_at,
    operation_ids: operations.operation_ids,
    tables,
    remaining_ids,
    retention,
  };
  return { ...payload, sha256: digestJson(payload) };
}

function ledgerEntry(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      typeof value.present !== 'boolean' || !Array.isArray(value.columns) ||
      !Array.isArray(value.rows)) {
    throw new BackupError('LEDGER_FORMAT', `控えの ${label} の形式が不正です。`);
  }
  for (const row of value.rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new BackupError('LEDGER_FORMAT', `控えの ${label} の行が不正です。`);
    }
  }
}

export function validateLedger(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BackupError('LEDGER_FORMAT', '権限の控えが読み取れません。');
  }
  if (raw.format !== ACCESS_LEDGER_FORMAT) {
    throw new BackupError('LEDGER_FORMAT', '権限の控えの形式が一致しません。');
  }
  if (raw.format_version !== ACCESS_LEDGER_VERSION) {
    throw new BackupError('LEDGER_FORMAT', '権限の控えの版が未対応です。');
  }
  if (typeof raw.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(raw.sha256)) {
    throw new BackupError('LEDGER_SHA256', '権限の控えの SHA-256 がありません。');
  }
  const { sha256: _digest, ...payload } = raw;
  if (digestJson(payload) !== raw.sha256) {
    throw new BackupError('LEDGER_SHA256', '権限の控えの内容が SHA-256 と一致しません。');
  }
  if (!(raw.company === null || typeof raw.company === 'string')) {
    throw new BackupError('LEDGER_FORMAT', '控えの会社IDが不正です。');
  }
  if (typeof raw.created_at !== 'string' || !Number.isFinite(Date.parse(raw.created_at))) {
    throw new BackupError('LEDGER_FORMAT', '控えの作成時刻が不正です。');
  }
  if (raw.last_operation_at !== null &&
      (typeof raw.last_operation_at !== 'string' || !Number.isFinite(Date.parse(raw.last_operation_at)))) {
    throw new BackupError('LEDGER_FORMAT', '控えの最終操作時刻が不正です。');
  }
  if (!Array.isArray(raw.operation_ids) || raw.operation_ids.some((id) => typeof id !== 'string')) {
    throw new BackupError('LEDGER_FORMAT', '控えの操作一覧が不正です。');
  }
  if (Object.hasOwn(raw, 'retention')) {
    if (!raw.retention ||
        Object.keys(raw.retention).some((key) => !['deleted_cutoffs', 'ended'].includes(key)) ||
        !Object.hasOwn(raw.retention, 'deleted_cutoffs')) {
      throw new BackupError('LEDGER_FORMAT', '控えの保持削除の形式が不正です。');
    }
    validateDeletedCutoffs(raw.retention.deleted_cutoffs);
    if (Object.hasOwn(raw.retention, 'ended')) validateRetentionEnded(raw.retention.ended);
  }
  if (!raw.tables || typeof raw.tables !== 'object' || Array.isArray(raw.tables)) {
    throw new BackupError('LEDGER_FORMAT', '控えに状態の表がありません。');
  }
  for (const table of STATE_TABLE_KEYS) {
    // Ledgers made before these tables existed do not have the key at all.
    if (OPTIONAL_STATE_TABLE_KEYS.has(table) && !(table in raw.tables)) continue;
    if (!(table in raw.tables)) {
      throw new BackupError('LEDGER_TABLE_MISSING', `控えに ${table} の表がありません。`, { table });
    }
    ledgerEntry(raw.tables[table], table);
  }
  if (!raw.remaining_ids || typeof raw.remaining_ids !== 'object' ||
      Array.isArray(raw.remaining_ids)) {
    throw new BackupError('LEDGER_FORMAT', '控えに残っているIDの一覧がありません。');
  }
  for (const [group, tableMap] of [
    ['deleted', DELETED_ROW_TABLES],
    ['retained', RETAINED_TABLE_KEYS],
  ]) {
    const map = raw.remaining_ids[group];
    if (!map || typeof map !== 'object' || Array.isArray(map)) {
      throw new BackupError('LEDGER_FORMAT', `控えの ${group} の一覧がありません。`);
    }
    for (const table of Object.keys(tableMap)) {
      if (!(table in map)) {
        throw new BackupError('LEDGER_TABLE_MISSING', `控えに ${table} の表がありません。`, { table });
      }
      ledgerEntry(map[table], table);
    }
  }
  return raw;
}

function parseLedgerText(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new BackupError('LEDGER_FORMAT', '権限の控えが有効な JSON ではありません。');
  }
  return validateLedger(value);
}

export async function readLedgerFile(path) {
  const resolved = resolve(ensureHomePath(path));
  if (!await pathExists(resolved)) {
    throw new BackupError('LEDGER_MISSING', `権限の控えが見つかりません: ${resolved}`);
  }
  return parseLedgerText(await readFile(resolved, 'utf8'));
}

function ledgerFrom(input) {
  if (typeof input === 'string') return readLedgerFile(input);
  return Promise.resolve(validateLedger(input));
}

// Automatic ledgers use this name, and only these are removed by the running server.
export const AUTO_LEDGER_PATTERN = /^auto-(\d{8}T\d{9}Z)\.json$/;
export const AUTO_LEDGER_TEMP_PATTERN = /^\.auto-\d{8}T\d{9}Z\.json\.tmp-[0-9a-f]{16}$/;

function insidePath(parent, child) {
  const base = resolve(parent);
  const target = resolve(child);
  if (base === sep) return target.startsWith(sep);
  return target === base || target.startsWith(base + sep);
}

async function resolveRealTarget(path) {
  let current = resolve(path);
  const tail = [];
  for (;;) {
    try {
      const real = await realpath(current);
      return tail.length ? join(real, ...tail.reverse()) : real;
    } catch (error) {
      if (error?.code === 'ELOOP') {
        throw new BackupError('OUTPUT_LINK_LOOP',
          '控えの保存先か取得元のシンボリックリンクが循環しています。');
      }
      if (!['ENOENT', 'ENOTDIR'].includes(error?.code)) throw error;
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      tail.push(basename(current));
      current = parent;
    }
  }
}

// The state file is written first and stays, so it also marks an unfinished backup.
// A manifest that cannot be read or parsed is never taken as "not a backup".
async function isBackupDirectory(dir) {
  const exists = async (name) => {
    try {
      return await pathExists(join(dir, name));
    } catch (error) {
      if (error?.code === 'ENOTDIR') return false;
      throw error;
    }
  };
  if (await exists(BACKUP_STATE_FILE)) return true;
  if (!await exists(BACKUP_MANIFEST_FILE)) return false;
  const text = await readFile(join(dir, BACKUP_MANIFEST_FILE), 'utf8');
  try {
    return JSON.parse(text)?.format === BACKUP_FORMAT;
  } catch {
    throw new BackupError('OUTPUT_BACKUP_UNKNOWN',
      '控えの保存先の近くに、壊れていて読めないバックアップの目録（manifest.json）があります。別の場所を指定してください。');
  }
}

async function assertOutsideBackupAt(start, includeSelf) {
  let current = includeSelf ? resolve(start) : dirname(resolve(start));
  for (;;) {
    if (await isBackupDirectory(current)) {
      throw new BackupError('OUTPUT_IN_BACKUP',
        '権限の控えはバックアップのディレクトリの中に書けません。');
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

export async function assertLedgerLocation({ source, path, directory = false } = {}) {
  if (!source) throw new BackupError('SOURCE_REQUIRED', '控えの取得元を指定してください。');
  if (!path) throw new BackupError('OUTPUT_REQUIRED', '控えの保存先を指定してください。');
  const sourcePath = resolve(ensureHomePath(source));
  const targetPath = resolve(ensureHomePath(path));
  const realSource = await resolveRealTarget(sourcePath);
  const realTarget = await resolveRealTarget(targetPath);
  if (insidePath(sourcePath, targetPath) || insidePath(realSource, realTarget)) {
    throw new BackupError('OUTPUT_IN_SOURCE',
      '権限の控えは取得元のデータの中に書けません。');
  }
  await assertOutsideBackupAt(targetPath, directory);
  if (realTarget !== targetPath) await assertOutsideBackupAt(realTarget, directory);
}

export async function assertNoBackupChildren(dirPath) {
  const resolved = resolve(ensureHomePath(dirPath));
  let info;
  try {
    info = await lstat(resolved);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  if (!info.isDirectory() || info.isSymbolicLink()) return;
  let entries;
  try {
    entries = await readdir(resolved, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (await isBackupDirectory(join(resolved, entry.name))) {
      throw new BackupError('OUTPUT_BACKUP_PARENT',
        '権限の控えはバックアップを置いているフォルダの直下には書けません。');
    }
  }
}

export async function exportAccessLedger({
  source, out, company, now = Date.now(), d1Name, r2Bucket,
} = {}) {
  if (!source) throw new BackupError('SOURCE_REQUIRED', '控えの取得元を指定してください。');
  if (!out) throw new BackupError('OUTPUT_REQUIRED', '控えの保存先を指定してください。');
  const sourceRoot = resolve(ensureHomePath(source));
  const outPath = resolve(ensureHomePath(out));
  if (!await isDirectory(sourceRoot)) {
    throw new BackupError('SOURCE_MISSING', `控えの取得元が見つかりません: ${sourceRoot}`);
  }
  if ([AUTO_LEDGER_PATTERN, AUTO_LEDGER_TEMP_PATTERN].some((item) => item.test(basename(outPath)))) {
    throw new BackupError('OUTPUT_NAME_RESERVED',
      'auto-<時刻>.json は自動の控えの名前です。別の名前を指定してください。');
  }
  await assertLedgerLocation({ source: sourceRoot, path: outPath, directory: false });
  if (await pathExists(join(sourceRoot, RESTORE_PENDING_FILE))) {
    throw new BackupError('SOURCE_PENDING',
      '保留中のデータからはバックアップも権限の控えも作れません。');
  }
  let normalizedCompany = null;
  if (company !== undefined && company !== null && company !== '') {
    normalizedCompany = companyOptions({ id: String(company) }).id;
  }
  const ledger = await withDataCopy(sourceRoot, { d1Name, r2Bucket }, async ({ db, r2 }) => {
    if (await tableColumns(db, RESTORE_PENDING_TABLE)) {
      throw new BackupError('SOURCE_PENDING',
        '保留中のデータからはバックアップも権限の控えも作れません。');
    }
    const companyTable = await tableColumns(db, 'surf_company');
    if (companyTable) {
      if (!normalizedCompany) {
        throw new BackupError('COMPANY_REQUIRED',
          '会社別のデータには SURF_COMPANY_ID を指定してください。');
      }
      await checkCompany(db, r2, { id: normalizedCompany });
    } else {
      if (normalizedCompany) await checkCompany(db, r2, { id: normalizedCompany });
      else await checkCompany(db, r2, undefined);
    }
    // The time from before the copy, so the ledger never looks newer than its data.
    return buildAccessLedger(db, { company: normalizedCompany, now });
  });
  await mkdir(dirname(outPath), { recursive: true });
  const body = JSON.stringify(ledger, null, 2) + '\n';
  const handle = await open(outPath, 'wx', 0o600);
  try {
    await handle.writeFile(body, 'utf8');
    await handle.sync();
  } catch (error) {
    await handle.close();
    await rm(outPath, { force: true });
    throw error;
  }
  await handle.close();
  return {
    ok: true,
    out: outPath,
    sha256: ledger.sha256,
    created_at: ledger.created_at,
    company: ledger.company,
    operation_count: ledger.operation_ids.length,
  };
}

/** A read hold of a request made after the backup would have nothing to protect. */
function requestIsRestored(aux, hold) {
  return !aux.requestIds || aux.requestIds.has(hold.request_id);
}

async function inspectAux(db) {
  const aux = { personalTables: [] };
  for (const table of PERSONAL_TABLES) {
    if (await tableColumns(db, table)) aux.personalTables.push(table);
  }
  aux.erasedPersonalRows = [];
  if ((await tableColumns(db, 'users'))?.includes('issuer')) {
    for (const table of aux.personalTables) {
      const rows = (await db.prepare(`SELECT DISTINCT user_id FROM ${quoteIdent(table)}
        WHERE user_id IN (SELECT id FROM users WHERE issuer=?) ORDER BY user_id`)
        .bind(ERASED_USER_ISSUER).all()).results ?? [];
      for (const row of rows) aux.erasedPersonalRows.push({ table, user_id: row.user_id });
    }
  }

  const companyColumns = await tableColumns(db, 'surf_company');
  if (companyColumns) {
    const row = await db.prepare(
      'SELECT company FROM surf_company WHERE singleton=1').first();
    aux.dataCompany = row?.company ?? null;
  } else {
    aux.dataCompany = null;
  }

  const pendingColumns = await tableColumns(db, RESTORE_PENDING_TABLE);
  aux.pendingTablePresent = Boolean(pendingColumns);
  aux.pendingRow = null;
  if (pendingColumns) {
    aux.pendingRow = await db.prepare(
      `SELECT backup_id,backup_created_at,manifest_sha256 FROM ${RESTORE_PENDING_TABLE}
       WHERE singleton=1`).first() ?? null;
  }

  aux.catalogItemIds = new Set();
  if (await tableColumns(db, 'catalog_items')) {
    for (const row of (await db.prepare('SELECT item_id FROM catalog_items').all()).results ?? []) {
      aux.catalogItemIds.add(row.item_id);
    }
  }

  // Requests without a manager exist only in the second table.
  aux.requestIds = null;
  if (await tableColumns(db, 'catalog_requests')) {
    aux.requestIds = new Set();
    for (const table of ['catalog_requests', 'surf_manager_queue']) {
      if (!await tableColumns(db, table)) continue;
      for (const row of (await db.prepare(`SELECT id FROM ${table}`).all()).results ?? []) {
        aux.requestIds.add(row.id);
      }
    }
  }

  aux.auditorGrants = new Map();
  if (await tableColumns(db, 'governance_auditor_grants')) {
    for (const row of (await db.prepare(
      'SELECT id,user_id FROM governance_auditor_grants').all()).results ?? []) {
      aux.auditorGrants.set(row.id, row.user_id);
    }
  }

  aux.policyVersionsById = new Map();
  aux.policyVersionsByCode = new Map();
  if (await tableColumns(db, 'policy_versions')) {
    const rows = (await db.prepare(`SELECT id,code,revision FROM policy_versions
      ORDER BY code,revision,id`).all()).results ?? [];
    for (const row of rows) {
      aux.policyVersionsById.set(row.id, row);
      aux.policyVersionsByCode.set(row.code, row);
    }
  }

  aux.loginTables = [];
  aux.loginCounts = {};
  for (const table of LOGIN_TABLES) {
    if (!await tableColumns(db, table)) continue;
    aux.loginTables.push(table);
    const row = await db.prepare(`SELECT count(*) AS n FROM ${quoteIdent(table)}`).first();
    aux.loginCounts[table] = Number(row?.n ?? 0);
  }

  aux.unresolvedAssignees = [];
  if (await tableColumns(db, 'tickets')) {
    aux.unresolvedAssignees = (await db.prepare(
      `SELECT id,assignee_id FROM tickets
       WHERE assignee_id IS NOT NULL AND status IN ('open','pending')
       ORDER BY id`).all()).results ?? [];
  }

  aux.externalMaxVersion = 0;
  if (await tableColumns(db, 'assist_external_approvals')) {
    const row = await db.prepare(
      'SELECT coalesce(max(version),0) AS version FROM assist_external_approvals').first();
    aux.externalMaxVersion = Number(row?.version ?? 0);
  }
  aux.assistMaxVersion = 0;
  if (await tableColumns(db, 'assist_modes')) {
    const row = await db.prepare(
      'SELECT coalesce(max(version),0) AS version FROM assist_modes').first();
    aux.assistMaxVersion = Number(row?.version ?? 0);
  }
  aux.externalStopMaxVersion = 0;
  if (await tableColumns(db, 'external_stops')) {
    const row = await db.prepare(
      'SELECT coalesce(max(version),0) AS version FROM external_stops').first();
    aux.externalStopMaxVersion = Number(row?.version ?? 0);
  }
  return aux;
}

async function inspectRestored(db, r2, expectedCompany) {
  const parts = await collectAccessParts(db, {
    state: true, remaining: true, operations: true,
  });
  const state = {
    tables: parts.tables,
    remaining_ids: parts.remaining_ids,
  };
  const operations = parts.operations;
  const aux = await inspectAux(db);
  const company = aux.dataCompany;
  await checkCompany(db, r2, company ? { id: company } : undefined);
  if (expectedCompany !== undefined && expectedCompany !== null &&
      expectedCompany !== company) {
    throw new BackupError('RESTORE_ACCESS_COMPANY_MISMATCH',
      '権限の控えと復元先の会社が一致しません。', {
        expected: expectedCompany, actual: company,
      });
  }
  return { state, operations, aux, company, db };
}

function assertTableLedger(ledgerTable, restoredTable, name) {
  if (!ledgerTable || typeof ledgerTable.present !== 'boolean') {
    throw new BackupError('LEDGER_TABLE_MISSING',
      `控えに ${name} の表がありません。`, { table: name });
  }
  if (restoredTable?.present && !ledgerTable.present) {
    throw new BackupError('LEDGER_TABLE_MISSING',
      `控えに ${name} の表がありません。`, { table: name });
  }
  // A table the restored version does not have yet holds nothing to revoke.
}

function assertAllTables(ledger, restored) {
  for (const table of STATE_TABLE_KEYS) {
    // Older ledgers predate these snapshots and remain readable.
    if (OPTIONAL_STATE_TABLE_KEYS.has(table) &&
        !(ledger.tables && Object.hasOwn(ledger.tables, table))) continue;
    assertTableLedger(ledger.tables[table], restored.state.tables[table], table);
  }
  for (const table of Object.keys(DELETED_ROW_TABLES)) {
    assertTableLedger(ledger.remaining_ids.deleted[table],
      restored.state.remaining_ids.deleted[table], table);
  }
  for (const table of Object.keys(RETAINED_TABLE_KEYS)) {
    assertTableLedger(ledger.remaining_ids.retained[table],
      restored.state.remaining_ids.retained[table], table);
  }
}

function keyOf(row, columns) {
  return JSON.stringify(columns.map((name) => row[name] ?? null));
}

function rowKeyValues(row, columns) {
  return Object.fromEntries(columns.map((name) => [name, row[name] ?? null]));
}

function sortByKey(rows, columns) {
  return [...rows].sort((a, b) => {
    const ka = keyOf(a, columns);
    const kb = keyOf(b, columns);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

function keyStringList(rows, columns = ['id']) {
  return sortByKey(rows, columns).map((row) => columns.length === 1
    ? String(row[columns[0]] ?? '')
    : columns.map((name) => String(row[name] ?? '')).join(':'));
}

const IDENTITY_CONFLICT_MESSAGE = '控えにない利用者が、控えの利用者と同じログインの紐付けを持っています。バックアップより後に作った控えを指定してください。';

const ERASED_USER_NAME = '削除済みの利用者';
const ERASED_USER_ISSUER = 'urn:surf:deleted';
const ERASED_USER_ENDED_AT = '1970-01-01T00:00:00.000Z';
// Tables with an address or an outside id of one person. Erasing the person
// deletes these rows, so applying the ledger does the same.
const PERSONAL_TABLES = Object.freeze([
  'delivery_destinations', 'delivery_preferences', 'surf_entra_bindings',
]);

const PROTECTED_USER_IDS = new Set(['system-scheduler', 'surf-assist']);

function erasedUserAssignments(columns, id) {
  const set = [];
  const values = [];
  if (columns.has('name')) {
    set.push('name = ?');
    values.push(ERASED_USER_NAME);
  }
  for (const column of ['email', 'job_title', 'department', 'manager_id']) {
    if (columns.has(column)) set.push(`${column} = NULL`);
  }
  if (columns.has('issuer')) {
    set.push('issuer = ?');
    values.push(ERASED_USER_ISSUER);
  }
  if (columns.has('subject')) {
    set.push('subject = ?');
    values.push(id);
  }
  return { set, values };
}

function ledgerTracksIdentity(ledger) {
  const table = ledger?.tables?.users;
  if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows)) return false;
  return table.columns.includes('issuer') && table.columns.includes('subject') &&
    table.rows.every((row) => row && typeof row === 'object' &&
      typeof row.issuer === 'string' && typeof row.subject === 'string');
}

// SCIM derives the login identity from external_id on every update, so an old
// value here would bring the old identity back at the next synchronization.
function ledgerTracksScimExternal(ledger) {
  return ledger.tables.surf_scim_users.rows.every((row) => Object.hasOwn(row, 'external_id'));
}

function ledgerTracksExternalStops(ledger) {
  const table = ledger?.tables?.external_stops;
  return table?.present === true && Array.isArray(table.rows);
}

function ledgerTracksStateTable(ledger, table) {
  return Boolean(ledger?.tables && Object.hasOwn(ledger.tables, table));
}

function ledgerTracksActiveAuditorGrants(ledger) {
  return ledgerTracksStateTable(ledger, 'governance_auditor_grants');
}

// Grants that would give auditor access here although the ledger does not say
// so. `removed` marks a grant the ledger no longer carries at all.
function auditorGrantsToRevoke(ledger, state, now) {
  if (!ledgerTracksActiveAuditorGrants(ledger)) return [];
  const recorded = new Map(ledger.tables.governance_auditor_grants.rows.map((row) => [row.id, row]));
  return sortByKey(state.tables.governance_auditor_grants?.rows ?? [], ['id']).flatMap((grant) => {
    if (grantExpired(grant, now)) return [];
    const row = recorded.get(grant.id);
    if (!row) return [{ ...grant, removed: true }];
    const same = row.user_id === grant.user_id && row.expires_at === grant.expires_at;
    if (same && (Number(row.effective) === 1 || Number(grant.effective) !== 1)) return [];
    return [{ ...grant, removed: false }];
  });
}

// Only purposes approved for the same destination and the same items count.
function sharedPurposes(ledgerRow, restoredRow) {
  if (!ledgerRow || !restoredRow || ledgerRow.endpoint !== restoredRow.endpoint ||
      ledgerRow.model !== restoredRow.model) return {};
  const current = parseScope(ledgerRow.scope);
  return Object.fromEntries(Object.entries(parseScope(restoredRow.scope))
    .filter(([purpose, items]) => purpose in current &&
      canonicalJson(items) === canonicalJson(current[purpose])));
}

function latestMode(tables) {
  return tables.assist_modes.rows[0] ?? null;
}

// Automatic replies and transfers stop unless the restored data already knows
// every decision recorded in the ledger. An administrator resumes them.
function automationMustStop(ledger, state) {
  const mode = latestMode(ledger.tables);
  if (mode && (mode.mode === 'paused' ||
      Number(mode.version) > Number(latestMode(state.tables)?.version ?? 0))) return true;
  return Object.entries(AUTOMATION_TABLES).some(([table, columns]) => {
    const known = new Set(state.tables[table].rows.map((row) => keyOf(row, columns)));
    return ledger.tables[table].rows.some((row) => !known.has(keyOf(row, columns)));
  });
}

function articlesToUnpublish(ledger, state) {
  const allowed = new Set(ledger.tables.articles_published.rows
    .map((row) => keyOf(row, ['id', 'visibility', 'department'])));
  return state.tables.articles_published.rows
    .filter((row) => !allowed.has(keyOf(row, ['id', 'visibility', 'department'])));
}

const RELEASE_COLUMNS = ['request_id', 'client', 'source', 'viewer', 'coverage', 'authz'];

// Rows in the restored data that the ledger records as turned off or no longer
// carries. A row removed by retention must not become active again on restore.
function turnedOff(ledger, state, table, key, on) {
  const ledgerMap = new Map(ledger.tables[table].rows.map((row) => [row[key], row]));
  return state.tables[table].rows.filter((row) =>
    on(row) && (!ledgerMap.has(row[key]) || !on(ledgerMap.get(row[key]))));
}
const turnedOffAbsences = (ledger, state) =>
  turnedOff(ledger, state, 'agent_absences', 'id', (row) => row.state === 'active');
const turnedOffRecipients = (ledger, state) =>
  turnedOff(ledger, state, 'report_recipients', 'user_id', (row) => Number(row.active) === 1);
const turnedOffPreferences = (ledger, state) =>
  turnedOff(ledger, state, 'integration_ai_preferences', 'user_id', (row) => Number(row.enabled) === 1);

// A tracked row the ledger no longer carries was removed by retention, so its
// period had already ended by that cutoff. Dating it now would keep it longer.
function removedRowEnd(ledger, kind, now) {
  const cutoff = ledgerDeletedCutoffs(ledger)[kind];
  return cutoff && Date.parse(cutoff) <= now ? cutoff : nowIso(now);
}

const grantExpired = (grant, now) =>
  typeof grant.expires_at === 'string' && Date.parse(grant.expires_at) <= now;

function turnedOffDestinations(ledger, state) {
  if (!ledgerTracksStateTable(ledger, 'delivery_destinations')) return [];
  const keyOfDestination = (row) => keyOf(row, ['user_id', 'channel']);
  const active = new Set(ledger.tables.delivery_destinations.rows
    .filter((row) => Number(row.active) === 1).map(keyOfDestination));
  return state.tables.delivery_destinations.rows.filter((row) =>
    Number(row.active) === 1 && !active.has(keyOfDestination(row)));
}

function turnedOffConnections(ledger, state) {
  if (!ledgerTracksStateTable(ledger, 'integration_connections')) return [];
  const available = new Set(ledger.tables.integration_connections.rows
    .filter((row) => row.status === 'available').map((row) => row.source));
  return state.tables.integration_connections.rows.filter((row) =>
    row.status === 'available' && !available.has(row.source));
}

function turnedOffExternalIds(ledger, state) {
  if (!ledgerTracksStateTable(ledger, 'integration_external_ids')) return [];
  const keyOfExternalId = (row) => keyOf(row, ['source', 'resource_type', 'external_id']);
  const active = new Set(ledger.tables.integration_external_ids.rows
    .filter((row) => Number(row.active) === 1).map(keyOfExternalId));
  return state.tables.integration_external_ids.rows.filter((row) =>
    Number(row.active) === 1 && !active.has(keyOfExternalId(row)));
}

// Users and groups created after the backup are not recreated. An approver,
// manager or successor that does not exist here is left empty, never replaced.
function resolveReferences(ledger, state) {
  const users = new Set(state.tables.users.rows.map((row) => row.id));
  const groups = new Set(state.tables.support_groups.rows.map((row) => row.id));
  const unresolved = [];
  const clear = (table, key, field, known) => ledger.tables[table].rows.map((row) => {
    if (row[field] === null || row[field] === undefined || known.has(row[field])) return row;
    if (state.tables[table].rows.some((item) => item[key] === row[key])) {
      unresolved.push({ table, id: row[key], missing: row[field] });
    }
    return { ...row, [field]: null };
  });
  const replace = (table, rows) => ({ ...ledger.tables[table], rows });
  return {
    unresolved,
    ledger: { ...ledger, tables: { ...ledger.tables,
      users: replace('users', clear('users', 'id', 'manager_id', users)),
      support_groups: replace('support_groups', clear('support_groups', 'id', 'successor_id', groups)),
      catalog_owners: replace('catalog_owners',
        clear('catalog_owners', 'item_id', 'approver_id', users).filter((row) => row.approver_id !== null)),
      catalog_managers: replace('catalog_managers',
        clear('catalog_managers', 'user_id', 'approver_id', users).filter((row) => row.approver_id !== null)),
    } },
  };
}

async function analyzeState({ ledger: recorded, restored, actor, backup, now }) {
  assertAllTables(recorded, restored);
  const { ledger, unresolved } = resolveReferences(recorded, restored.state);
  const aux = restored.aux;
  const state = restored.state;
  const retentionAllowed = retentionMissingRowChecker(ledger, restored);
  const backupCreated = Date.parse(backup.backup_created_at);
  const ledgerCreated = Date.parse(ledger.created_at);
  if (!Number.isFinite(backupCreated) || ledgerCreated < backupCreated) {
    throw new BackupError('RESTORE_ACCESS_LEDGER_OLD',
      '権限の控えの作成時刻がバックアップの作成時刻より前です。');
  }
  const retentionCutoffs = ledgerDeletedCutoffs(ledger);
  if (!ledgerTracksActiveAuditorGrants(ledger) && retentionCutoffs.audit) {
    throw new BackupError('RESTORE_ACCESS_LEDGER_OLD',
      '権限の控えに監査権限の付与の記録がなく、監査の保持削除の期限があるため、有効な付与を判定できません。');
  }
  const ledgerOperationIds = new Set(ledger.operation_ids);
  const missingOperationIds = [];
  const retentionDeletedOperations = [];
  for (const entry of restored.operations.entries) {
    if (ledgerOperationIds.has(entry.event_id)) continue;
    if (retentionCutoffs.audit && entry.occurred_at <= retentionCutoffs.audit) {
      retentionDeletedOperations.push(entry.event_id);
    } else {
      missingOperationIds.push(entry.event_id);
    }
  }
  if (missingOperationIds.length) {
    throw new BackupError('RESTORE_ACCESS_LINEAGE',
      '復元先の操作履歴が権限の控えに含まれていません。同じ系統の控えではありません。', {
        missing: missingOperationIds.slice(0, 20), count: missingOperationIds.length,
      });
  }

  const restoredUsersTable = state.tables.users;
  const ledgerUsersTable = ledger.tables.users;
  const restoredUsers = restoredUsersTable.rows;
  const ledgerUsers = ledgerUsersTable.rows;
  const restoredUserIds = new Set(restoredUsers.map((row) => row.id));
  const ledgerUserMap = new Map(ledgerUsers.map((row) => [row.id, row]));
  const identityTracked = ledgerTracksIdentity(ledger);
  const actorRow = ledgerUserMap.get(actor);
  if (!actorRow || Number(actorRow.active) !== 1 || actorRow.role !== 'admin' ||
      !restoredUserIds.has(actor)) {
    throw new BackupError('RESTORE_ACCESS_ACTOR',
      '実行者は控えで有効な管理者で、復元先にも存在する必要があります。', { actor });
  }
  const remainingAdmins = restoredUsers.filter((row) => {
    const target = ledgerUserMap.get(row.id);
    return target && Number(target.active) === 1 && target.role === 'admin';
  });
  if (!remainingAdmins.length) {
    throw new BackupError('RESTORE_ACCESS_NO_ADMIN',
      '適用後に有効な管理者が1名以上残る必要があります。');
  }

  const actions = {
    userUpdates: [],
    userDeactivations: [],
    userIdentitiesUpdated: [],
    userErasedRestored: [],
    usersOnlyInLedger: ledgerUsers.filter((row) => !restoredUserIds.has(row.id)),
    groupUpdates: [],
    groupsOnlyInLedger: [],
    membershipsRemoved: [],
    membershipsAdded: [],
    ownersRemoved: [],
    ownersUpserted: [],
    managersRemoved: [],
    managersUpserted: [],
    delegationsCancelled: [],
    auditorRevocationsAdded: [],
    destinationsStopped: [],
    connectionsDisabled: [],
    externalIdsDisabled: [],
    externalApprovals: [],
    assistPause: null,
    externalStops: [],
    policyWithdrawals: [],
    articlesUnpublished: [],
    draftsDiscarded: [],
    holdsUpserted: [],
    scimUsersErased: [],
    scimUsersUpdated: [],
    scimExternalUpdated: [],
    scimGroupsRemoved: [],
    scimMembersRemoved: [],
    releasesRemoved: [],
    deletedRows: {},
    retentionDeletedOperations,
    retentionDeletedRows: {},
    unassignedTickets: [],
    loginTables: [...aux.loginTables],
    personalTables: [...aux.personalTables],
  };

  const restoredColumns = new Set(restoredUsersTable.columns);
  const ledgerColumns = new Set(ledgerUsersTable.columns);
  const inactiveResultUsers = new Set();
  for (const restoredUser of restoredUsers) {
    const target = ledgerUserMap.get(restoredUser.id);
    if (!target) {
      inactiveResultUsers.add(restoredUser.id);
      if (Number(restoredUser.active) !== 0) {
        actions.userDeactivations.push({ id: restoredUser.id });
      }
      if (identityTracked && ledgerCreated >= backupCreated
          && !PROTECTED_USER_IDS.has(restoredUser.id)) {
        actions.userErasedRestored.push({ id: restoredUser.id });
      }
      continue;
    }
    const changes = {};
    if (Number(target.active) !== Number(restoredUser.active)) {
      changes.active = Number(target.active) ? 1 : 0;
    }
    if (target.role !== restoredUser.role) changes.role = target.role;
    if ((target.department ?? null) !== (restoredUser.department ?? null)) {
      changes.department = target.department ?? null;
    }
    if (restoredColumns.has('manager_id') && ledgerColumns.has('manager_id') &&
        (target.manager_id ?? null) !== (restoredUser.manager_id ?? null)) {
      changes.manager_id = target.manager_id ?? null;
    }
    if (identityTracked && restoredColumns.has('issuer') && restoredColumns.has('subject') &&
        restoredUser.id !== 'surf-assist' &&
        (target.issuer !== restoredUser.issuer || target.subject !== restoredUser.subject)) {
      actions.userIdentitiesUpdated.push({
        id: restoredUser.id, issuer: target.issuer, subject: target.subject,
      });
      changes.issuer = target.issuer;
      changes.subject = target.subject;
    }
    if (Number(target.active) !== 1) inactiveResultUsers.add(restoredUser.id);
    if (Object.keys(changes).length) {
      actions.userUpdates.push({
        id: restoredUser.id, changes,
        targetActive: Number(target.active) ? 1 : 0,
        targetRole: target.role,
      });
      if (changes.active === 0) actions.userDeactivations.push({ id: restoredUser.id });
    }
  }
  if (identityTracked) {
    const targetIdentities = new Set();
    for (const row of actions.userIdentitiesUpdated) {
      const key = `${row.issuer}\u0000${row.subject}`;
      if (targetIdentities.has(key)) {
        throw new BackupError('RESTORE_ACCESS_IDENTITY_CONFLICT',
          '控えの利用者に同じログインの紐付けが重複しています。');
      }
      targetIdentities.add(key);
    }
    // Erased people give up their login link before the others are updated.
    const erased = new Set(actions.userErasedRestored.map((row) => row.id));
    for (const row of restoredUsers) {
      if (ledgerUserMap.has(row.id) || erased.has(row.id)) continue;
      if (targetIdentities.has(`${row.issuer}\u0000${row.subject}`)) {
        throw new BackupError('RESTORE_ACCESS_IDENTITY_CONFLICT',
          IDENTITY_CONFLICT_MESSAGE);
      }
    }
  }
  const seenDeactivation = new Set();
  actions.userDeactivations = actions.userDeactivations.filter((row) => {
    if (seenDeactivation.has(row.id)) return false;
    seenDeactivation.add(row.id);
    return true;
  });

  const restoredGroups = state.tables.support_groups.rows;
  const ledgerGroups = ledger.tables.support_groups.rows;
  const restoredGroupIds = new Set(restoredGroups.map((row) => row.id));
  const ledgerGroupMap = new Map(ledgerGroups.map((row) => [row.id, row]));
  const restoredGroupColumns = new Set(state.tables.support_groups.columns);
  const ledgerGroupColumns = new Set(ledger.tables.support_groups.columns);
  for (const restoredGroup of restoredGroups) {
    const target = ledgerGroupMap.get(restoredGroup.id);
    const changes = {};
    if (!target) {
      if (restoredGroupColumns.has('active') && Number(restoredGroup.active) !== 0) {
        changes.active = 0;
      }
      if (restoredGroupColumns.has('successor_id') && restoredGroup.successor_id !== null) {
        changes.successor_id = null;
      }
    } else {
      if (restoredGroupColumns.has('active') && ledgerGroupColumns.has('active') &&
          Number(target.active) !== Number(restoredGroup.active)) {
        changes.active = Number(target.active) ? 1 : 0;
      }
      if (restoredGroupColumns.has('successor_id') && ledgerGroupColumns.has('successor_id') &&
          (target.successor_id ?? null) !== (restoredGroup.successor_id ?? null)) {
        changes.successor_id = target.successor_id ?? null;
      }
    }
    if (Object.keys(changes).length) actions.groupUpdates.push({ id: restoredGroup.id, changes });
  }
  actions.groupsOnlyInLedger = ledgerGroups.filter((row) => !restoredGroupIds.has(row.id));

  const restoredMemberships = state.tables.memberships.rows;
  const ledgerMemberships = ledger.tables.memberships.rows;
  const restoredMembershipMap = new Map(restoredMemberships.map((row) => [keyOf(row, ['user_id', 'group_id']), row]));
  const ledgerMembershipKeys = new Set(ledgerMemberships.map((row) => keyOf(row, ['user_id', 'group_id'])));
  for (const row of sortByKey(restoredMemberships, ['user_id', 'group_id'])) {
    if (!ledgerMembershipKeys.has(keyOf(row, ['user_id', 'group_id']))) {
      actions.membershipsRemoved.push({ user_id: row.user_id, group_id: row.group_id });
    }
  }
  for (const row of sortByKey(ledgerMemberships, ['user_id', 'group_id'])) {
    if (restoredMembershipMap.has(keyOf(row, ['user_id', 'group_id']))) continue;
    if (!restoredUserIds.has(row.user_id) || !restoredGroupIds.has(row.group_id)) continue;
    actions.membershipsAdded.push({ user_id: row.user_id, group_id: row.group_id });
  }

  const restoredOwners = state.tables.catalog_owners.rows;
  const ledgerOwners = ledger.tables.catalog_owners.rows;
  const restoredOwnerMap = new Map(restoredOwners.map((row) => [row.item_id, row.approver_id]));
  const ledgerOwnerMap = new Map(ledgerOwners.map((row) => [row.item_id, row.approver_id]));
  for (const row of sortByKey(restoredOwners, ['item_id'])) {
    if (!ledgerOwnerMap.has(row.item_id)) actions.ownersRemoved.push({ item_id: row.item_id });
  }
  for (const row of sortByKey(ledgerOwners, ['item_id'])) {
    if (!aux.catalogItemIds.has(row.item_id)) continue;
    if (restoredOwnerMap.get(row.item_id) !== row.approver_id) {
      actions.ownersUpserted.push({ item_id: row.item_id, approver_id: row.approver_id });
    }
  }

  const restoredManagers = state.tables.catalog_managers.rows;
  const ledgerManagers = ledger.tables.catalog_managers.rows;
  const restoredManagerMap = new Map(restoredManagers.map((row) => [row.user_id, row.approver_id]));
  const ledgerManagerMap = new Map(ledgerManagers.map((row) => [row.user_id, row.approver_id]));
  for (const row of sortByKey(restoredManagers, ['user_id'])) {
    if (!ledgerManagerMap.has(row.user_id)) actions.managersRemoved.push({ user_id: row.user_id });
  }
  for (const row of sortByKey(ledgerManagers, ['user_id'])) {
    if (!restoredUserIds.has(row.user_id)) continue;
    if (restoredManagerMap.get(row.user_id) !== row.approver_id) {
      actions.managersUpserted.push({
        user_id: row.user_id, approver_id: row.approver_id,
      });
    }
  }

  const ledgerDelegations = new Map(
    ledger.tables.catalog_approval_delegations.rows.map((row) => [row.id, row]));
  for (const row of sortByKey(ledger.tables.catalog_approval_delegations.rows, ['id'])) {
    if (!['active', 'cancelled'].includes(row.state)) {
      throw new BackupError('LEDGER_FORMAT', '控えの委任の状態が不正です。');
    }
  }
  for (const row of sortByKey(state.tables.catalog_approval_delegations.rows, ['id'])) {
    if (row.state !== 'active') continue;
    const recorded = ledgerDelegations.get(row.id);
    if (recorded?.state !== 'active') {
      const ends = [
        recorded ? recorded.cancelled_at : removedRowEnd(ledger, 'settings', now), row.ends_at,
      ].filter((at) => typeof at === 'string' && Date.parse(at) <= now)
        .sort((left, right) => Date.parse(left) - Date.parse(right));
      actions.delegationsCancelled.push({ id: row.id, cancelled_at: ends[0] ?? nowIso(now) });
    }
  }

  const restoredRevocations = new Set(
    state.tables.governance_auditor_revocations.rows.map((row) => row.grant_id));
  const plannedRevocations = new Set(restoredRevocations);
  for (const row of sortByKey(ledger.tables.governance_auditor_revocations.rows, ['grant_id'])) {
    if (plannedRevocations.has(row.grant_id)) continue;
    if (!aux.auditorGrants.has(row.grant_id)) continue;
    const grantUser = aux.auditorGrants.get(row.grant_id);
    const userId = typeof row.user_id === 'string' && restoredUserIds.has(row.user_id)
      ? row.user_id : grantUser;
    if (!restoredUserIds.has(userId)) continue;
    const revokedBy = typeof row.revoked_by === 'string' && restoredUserIds.has(row.revoked_by)
      ? row.revoked_by : actor;
    actions.auditorRevocationsAdded.push({
      grant_id: row.grant_id,
      user_id: userId,
      revoked_by: revokedBy,
      revoked_at: row.revoked_at,
    });
    plannedRevocations.add(row.grant_id);
  }
  for (const grant of auditorGrantsToRevoke(ledger, state, now)) {
    if (plannedRevocations.has(grant.id) || !restoredUserIds.has(grant.user_id)) continue;
    actions.auditorRevocationsAdded.push({
      grant_id: grant.id,
      user_id: grant.user_id,
      revoked_by: actor,
      revoked_at: grant.removed ? removedRowEnd(ledger, 'audit', now) : nowIso(now),
    });
    plannedRevocations.add(grant.id);
  }

  const ledgerApprovals = new Map(
    ledger.tables.assist_external_approvals.rows.map((row) => [row.provider, row]));
  const restoredApprovals = new Map(
    state.tables.assist_external_approvals.rows.map((row) => [row.provider, row]));
  let nextExternalVersion = aux.externalMaxVersion;
  for (const [provider, row] of restoredApprovals) {
    const before = Object.keys(parseScope(row.scope));
    const scope = sharedPurposes(ledgerApprovals.get(provider), row);
    const purposes = Object.keys(scope);
    if (purposes.length === before.length) continue;
    nextExternalVersion += 1;
    actions.externalApprovals.push({
      version: nextExternalVersion, provider, endpoint: row.endpoint, model: row.model,
      purposes, scope,
    });
  }

  if (automationMustStop(ledger, state)) {
    if (!state.tables.assist_modes.present) {
      throw new BackupError('RESTORE_SCHEMA_MISMATCH',
        '復元先に AI の停止を記録する表がないため、控えの停止を反映できません。', { table: 'assist_modes' });
    }
    if (latestMode(state.tables)?.mode !== 'paused') {
      actions.assistPause = { version: aux.assistMaxVersion + 1 };
    }
  }
  const ledgerStops = ledgerTracksExternalStops(ledger) ? ledger.tables.external_stops.rows : [];
  const restoredStops = new Map((state.tables.external_stops?.rows ?? [])
    .map((row) => [`${row.kind}\0${row.target}`, Number(row.stopped) === 1]));
  let nextStopVersion = Math.max(
    Number(aux.externalStopMaxVersion ?? 0),
    ...ledgerStops.map((row) => Number(row.version) || 0),
  );
  for (const row of sortByKey(ledgerStops.filter((item) => Number(item.stopped) === 1), ['kind', 'target'])) {
    if (restoredStops.get(`${row.kind}\0${row.target}`) === true) continue;
    nextStopVersion += 1;
    actions.externalStops.push({
      version: nextStopVersion, kind: String(row.kind), target: String(row.target),
    });
  }
  if (actions.externalStops.length && !state.tables.external_stops?.present) {
    throw new BackupError('RESTORE_SCHEMA_MISMATCH',
      '復元先に外部の停止を記録する表がないため、控えの停止を反映できません。', { table: 'external_stops' });
  }
  actions.absencesCancelled = turnedOffAbsences(ledger, state).map((row) => ({ id: row.id }));
  actions.recipientsStopped = turnedOffRecipients(ledger, state).map((row) => ({ user_id: row.user_id }));
  actions.preferencesStopped = turnedOffPreferences(ledger, state).map((row) => ({ user_id: row.user_id }));
  actions.destinationsStopped = turnedOffDestinations(ledger, state)
    .map((row) => ({ user_id: row.user_id, channel: row.channel }));
  actions.connectionsDisabled = turnedOffConnections(ledger, state)
    .map((row) => ({ source: row.source }));
  actions.externalIdsDisabled = turnedOffExternalIds(ledger, state)
    .map((row) => ({ source: row.source, resource_type: row.resource_type, external_id: row.external_id }));

  const restoredWithdrawals = new Map(
    state.tables.policy_withdrawals.rows.map((row) => [row.code, row]));
  for (const row of sortByKey(ledger.tables.policy_withdrawals.rows, ['code'])) {
    if (restoredWithdrawals.has(row.code)) continue;
    let version = aux.policyVersionsById.get(row.version_id) ?? null;
    if (!version) version = aux.policyVersionsByCode.get(row.code) ?? null;
    if (!version) continue;
    const actorId = typeof row.actor_id === 'string' && restoredUserIds.has(row.actor_id)
      ? row.actor_id : actor;
    actions.policyWithdrawals.push({
      code: row.code,
      version_id: version.id,
      actor_id: actorId,
      withdrawn_at: row.withdrawn_at,
    });
  }

  actions.articlesUnpublished = articlesToUnpublish(ledger, state).map((row) => ({ id: row.id }));

  const restoredDrafts = new Map(
    state.tables.surf_request_drafts.rows.map((row) => [row.id, row.state]));
  for (const row of sortByKey(ledger.tables.surf_request_drafts.rows, ['id'])) {
    if (row.state === 'discarded' && restoredDrafts.get(row.id) === 'draft') {
      actions.draftsDiscarded.push({ id: row.id });
    }
  }

  const restoredHolds = new Map(
    state.tables.surf_request_read_holds.rows.map((row) => [row.request_id, row]));
  for (const row of sortByKey(ledger.tables.surf_request_read_holds.rows, ['request_id'])) {
    if (!restoredUserIds.has(row.requester_id) || !requestIsRestored(aux, row)) continue;
    const current = restoredHolds.get(row.request_id);
    if (!current || current.requester_id !== row.requester_id ||
        Number(current.version) < Number(row.version)) {
      actions.holdsUpserted.push({
        request_id: row.request_id,
        requester_id: row.requester_id,
        version: Number(row.version) || 1,
      });
    }
  }

  const restoredScimUsers = new Map(
    state.tables.surf_scim_users.rows.map((row) => [row.id, row]));
  for (const row of sortByKey(ledger.tables.surf_scim_users.rows, ['id'])) {
    if (row.deleted_at === null || row.deleted_at === undefined) continue;
    const current = restoredScimUsers.get(row.id);
    if (!current || current.deleted_at !== null) continue;
    actions.scimUsersUpdated.push({ id: row.id, deleted_at: row.deleted_at });
  }
  // The synchronized copy of an erased person holds their name and login id.
  const erasedPeople = new Set([...actions.userErasedRestored, ...actions.userIdentitiesUpdated
    .filter((row) => row.issuer === ERASED_USER_ISSUER)].map((row) => row.id));
  const recordedScimIds = new Set(ledger.tables.surf_scim_users.rows.map((row) => row.id));
  actions.scimUsersErased = sortByKey(state.tables.surf_scim_users.rows, ['id'])
    .filter((row) => erasedPeople.has(row.user_id) && !recordedScimIds.has(row.id))
    .map((row) => ({ id: row.id }));
  if (ledgerTracksScimExternal(ledger)) {
    const erasedScimIds = new Set(actions.scimUsersErased.map((row) => row.id));
    const heldElsewhere = new Set(state.tables.surf_scim_users.rows
      .filter((row) => !erasedScimIds.has(row.id) && !recordedScimIds.has(row.id) && row.deleted_at === null && row.external_id !== null)
      .map((row) => row.external_id));
    for (const row of sortByKey(ledger.tables.surf_scim_users.rows, ['id'])) {
      const current = restoredScimUsers.get(row.id);
      if (!current || (current.external_id ?? null) === (row.external_id ?? null)) continue;
      if (row.deleted_at === null && heldElsewhere.has(row.external_id)) {
        throw new BackupError('RESTORE_ACCESS_IDENTITY_CONFLICT', IDENTITY_CONFLICT_MESSAGE);
      }
      actions.scimExternalUpdated.push({ id: row.id, external_id: row.external_id ?? null });
    }
  }

  const restoredScimGroups = new Set(state.tables.surf_scim_groups.rows.map((row) => row.id));
  const ledgerScimGroups = new Set(ledger.tables.surf_scim_groups.rows.map((row) => row.id));
  for (const id of [...restoredScimGroups].sort()) {
    if (!ledgerScimGroups.has(id)) actions.scimGroupsRemoved.push({ id });
  }
  const removedGroupIds = new Set(actions.scimGroupsRemoved.map((row) => row.id));
  const restoredScimMembers = state.tables.surf_scim_group_members.rows;
  const ledgerScimMemberKeys = new Set(
    ledger.tables.surf_scim_group_members.rows
      .map((row) => keyOf(row, ['group_id', 'scim_user_id'])));
  for (const row of sortByKey(restoredScimMembers, ['group_id', 'scim_user_id'])) {
    if (!ledgerScimMemberKeys.has(keyOf(row, ['group_id', 'scim_user_id']))) {
      actions.scimMembersRemoved.push({
        group_id: row.group_id,
        scim_user_id: row.scim_user_id,
        viaGroupRemoval: removedGroupIds.has(row.group_id),
      });
    }
  }

  const restoredReleases = state.tables.surf_request_read_releases.rows;
  const ledgerReleaseKeys = new Set(ledger.tables.surf_request_read_releases.rows
    .map((row) => keyOf(row, RELEASE_COLUMNS)));
  for (const row of sortByKey(restoredReleases, ['request_id', 'client'])) {
    if (!ledgerReleaseKeys.has(keyOf(row, RELEASE_COLUMNS))) {
      actions.releasesRemoved.push({ request_id: row.request_id, client: row.client });
    }
  }

  for (const [table, columns] of Object.entries(DELETED_ROW_TABLES)) {
    const restoredRows = state.remaining_ids.deleted[table]?.rows ?? [];
    const ledgerKeys = new Set(
      (ledger.remaining_ids.deleted[table]?.rows ?? []).map((row) => keyOf(row, columns)));
    const extras = [];
    for (const row of sortByKey(restoredRows, columns)) {
      if (!ledgerKeys.has(keyOf(row, columns))) {
        extras.push(rowKeyValues(row, columns));
      }
    }
    if (extras.length) actions.deletedRows[table] = extras;
  }

  for (const [table, columns] of Object.entries(RETAINED_TABLE_KEYS)) {
    if (table === 'users') continue;
    const restoredRows = state.remaining_ids.retained[table]?.rows ?? [];
    const ledgerKeys = new Set(
      (ledger.remaining_ids.retained[table]?.rows ?? []).map((row) => keyOf(row, columns)));
    const missing = restoredRows.filter((row) => !ledgerKeys.has(keyOf(row, columns)));
    const disallowed = [];
    const allowed = [];
    for (const row of missing) {
      if (await retentionAllowed(table, row)) {
        allowed.push(rowKeyValues(row, columns));
      } else {
        disallowed.push(row);
      }
    }
    if (disallowed.length) {
      throw new BackupError('RESTORE_ACCESS_RETAINED_DATA_MISSING',
        `控えにない ${table} のデータが復元先にあります。バックアップが保持期間より古い可能性があります。`, {
          table, ids: keyStringList(disallowed, columns), count: disallowed.length,
        });
    }
    if (allowed.length) {
      actions.retentionDeletedRows[table] = sortByKey(allowed, columns);
    }
  }

  // Newer editions are not in the restored data. Only their IDs are known.
  const restoredPolicies = new Set(state.remaining_ids.retained.policy_versions.rows.map((row) => row.id));
  const policiesOnlyInLedger = ledger.remaining_ids.retained.policy_versions.rows
    .filter((row) => !restoredPolicies.has(row.id));

  for (const row of aux.unresolvedAssignees) {
    if (inactiveResultUsers.has(row.assignee_id)) {
      actions.unassignedTickets.push({ id: row.id, assignee_id: row.assignee_id });
    }
  }

  const deletedCounts = Object.fromEntries(
    Object.entries(actions.deletedRows).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([table, rows]) => [table, rows.length]));
  const counts = {
    users_updated: actions.userUpdates.length,
    users_deactivated: actions.userDeactivations.length,
    users_only_in_ledger: actions.usersOnlyInLedger.length,
    user_identities_updated: actions.userIdentitiesUpdated.length,
    groups_updated: actions.groupUpdates.length,
    memberships_removed: actions.membershipsRemoved.length,
    memberships_added: actions.membershipsAdded.length,
    catalog_owners_changed: actions.ownersRemoved.length + actions.ownersUpserted.length,
    catalog_managers_changed: actions.managersRemoved.length + actions.managersUpserted.length,
    delegations_cancelled: actions.delegationsCancelled.length,
    auditor_revocations_added: actions.auditorRevocationsAdded.length,
    delivery_destinations_stopped: actions.destinationsStopped.length,
    integration_connections_disabled: actions.connectionsDisabled.length,
    integration_external_ids_disabled: actions.externalIdsDisabled.length,
    external_approvals_changed: actions.externalApprovals.length,
    assist_paused: actions.assistPause ? 1 : 0,
    external_stops_added: actions.externalStops.length,
    absences_cancelled: actions.absencesCancelled.length,
    report_recipients_stopped: actions.recipientsStopped.length,
    ai_preferences_stopped: actions.preferencesStopped.length,
    unresolved_references: unresolved.length,
    policy_versions_only_in_ledger: policiesOnlyInLedger.length,
    policy_withdrawals_added: actions.policyWithdrawals.length,
    articles_unpublished: actions.articlesUnpublished.length,
    drafts_discarded: actions.draftsDiscarded.length,
    read_holds_changed: actions.holdsUpserted.length,
    scim_users_updated: actions.scimUsersUpdated.length,
    scim_users_erased: actions.scimUsersErased.length,
    scim_external_ids_updated: actions.scimExternalUpdated.length,
    scim_groups_removed: actions.scimGroupsRemoved.length,
    scim_group_members_removed: actions.scimMembersRemoved.length,
    read_releases_removed: actions.releasesRemoved.length,
    unassigned_tickets: actions.unassignedTickets.length,
    deleted_rows: deletedCounts,
    retention_deleted_operations: actions.retentionDeletedOperations.length,
    retention_deleted_rows: Object.fromEntries(
      Object.entries(actions.retentionDeletedRows).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([table, rows]) => [table, rows.length])),
    login_rows_removed: Object.values(aux.loginCounts).reduce((sum, value) => sum + value, 0),
  };
  const target_ids = {
    deactivate_users: keyStringList(actions.userDeactivations, ['id']),
    changed_users: keyStringList(actions.userUpdates, ['id']),
    changed_user_identities: keyStringList(actions.userIdentitiesUpdated, ['id']),
    only_in_ledger_users: keyStringList(actions.usersOnlyInLedger, ['id']),
    changed_groups: keyStringList(actions.groupUpdates, ['id']),
    only_in_ledger_groups: keyStringList(actions.groupsOnlyInLedger, ['id']),
    memberships_removed: sortByKey(actions.membershipsRemoved, ['user_id', 'group_id']),
    memberships_added: sortByKey(actions.membershipsAdded, ['user_id', 'group_id']),
    catalog_owners: sortByKey([...actions.ownersRemoved, ...actions.ownersUpserted], ['item_id']),
    catalog_managers: sortByKey([...actions.managersRemoved, ...actions.managersUpserted], ['user_id'])
      .map(({ user_id, approver_id }) => (approver_id ? { user_id, approver_id } : { user_id })),
    delegations_cancelled: keyStringList(actions.delegationsCancelled, ['id']),
    auditor_revocations_added: keyStringList(actions.auditorRevocationsAdded, ['grant_id']),
    delivery_destinations_stopped: sortByKey(actions.destinationsStopped, ['user_id', 'channel'])
      .map((row) => ({ user_id: row.user_id, channel: row.channel })),
    integration_connections_disabled: keyStringList(actions.connectionsDisabled, ['source']),
    integration_external_ids_disabled: sortByKey(actions.externalIdsDisabled,
      ['source', 'resource_type', 'external_id'])
      .map((row) => ({
        source: row.source, resource_type: row.resource_type, external_id: row.external_id,
      })),
    external_approvals: actions.externalApprovals
      .map((row) => ({ provider: row.provider, purposes: [...row.purposes] })),
    external_stops: actions.externalStops.map((row) => ({ kind: row.kind, target: row.target })),
    absences_cancelled: keyStringList(actions.absencesCancelled, ['id']),
    report_recipients_stopped: keyStringList(actions.recipientsStopped, ['user_id']),
    ai_preferences_stopped: keyStringList(actions.preferencesStopped, ['user_id']),
    unresolved_references: sortByKey(unresolved, ['table', 'id']),
    policy_versions_only_in_ledger: keyStringList(policiesOnlyInLedger, ['id']),
    policy_withdrawals: keyStringList(actions.policyWithdrawals, ['code']),
    articles_unpublished: keyStringList(actions.articlesUnpublished, ['id']),
    drafts_discarded: keyStringList(actions.draftsDiscarded, ['id']),
    read_holds_changed: keyStringList(actions.holdsUpserted, ['request_id']),
    scim_users_updated: keyStringList(actions.scimUsersUpdated, ['id']),
    scim_users_erased: keyStringList(actions.scimUsersErased, ['id']),
    scim_external_ids_updated: keyStringList(actions.scimExternalUpdated, ['id']),
    scim_groups_removed: keyStringList(actions.scimGroupsRemoved, ['id']),
    scim_group_members_removed: sortByKey(actions.scimMembersRemoved, ['group_id', 'scim_user_id'])
      .map((row) => ({ group_id: row.group_id, scim_user_id: row.scim_user_id })),
    read_releases_removed: sortByKey(actions.releasesRemoved, ['request_id', 'client']),
    unassigned_tickets: keyStringList(actions.unassignedTickets, ['id']),
    deleted_rows: Object.fromEntries(
      Object.entries(actions.deletedRows).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    retention_deleted_operations: [...actions.retentionDeletedOperations].sort(),
    retention_deleted_rows: Object.fromEntries(
      Object.entries(actions.retentionDeletedRows).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([table, rows]) => [table, sortByKey(rows, RETAINED_TABLE_KEYS[table])])),
  };
  const core = {
    format: ACCESS_PLAN_FORMAT,
    format_version: 1,
    company: ledger.company,
    backup_id: backup.backup_id,
    backup_created_at: backup.backup_created_at,
    manifest_sha256: backup.manifest_sha256,
    ledger_sha256: ledger.sha256,
    ledger_created_at: ledger.created_at,
    actor,
    identity_checked: identityTracked,
    ...(identityTracked ? {} : {
      identity_note: 'この控えには紐付けがないため、紐付けは確認できない',
    }),
    counts,
    target_ids,
  };
  const planSha256 = digestJson(core);
  const to = nowIso(now);
  const duration = Math.max(0, Date.parse(to) - Date.parse(ledger.created_at));
  const plan = {
    ...core,
    blank_period: {
      from: ledger.created_at,
      to,
      duration_ms: duration,
      duration_days: Math.floor(duration / 86400000),
    },
    plan_sha256: planSha256,
  };
  return { plan, actions, ledger };
}

async function readRestoreMetadata(dataRoot) {
  const targetRoot = dirname(dataRoot);
  const statePath = join(targetRoot, RESTORE_STATE_FILE);
  const reportPath = join(targetRoot, RESTORE_REPORT_FILE);
  if (!await pathExists(statePath)) {
    throw new BackupError('RESTORE_STATE_MISSING',
      '復元の状態ファイルが見つかりません。復元先の data を指定してください。');
  }
  if (!await pathExists(reportPath)) {
    throw new BackupError('RESTORE_REPORT_MISSING', '復元照合レポートが見つかりません。');
  }
  const state = await readJson(statePath);
  const reportBytes = await readFile(reportPath);
  let report;
  try {
    report = JSON.parse(reportBytes.toString('utf8'));
  } catch {
    throw new BackupError('RESTORE_REPORT_INVALID', '復元照合レポートを読み取れません。');
  }
  if (state.format !== RESTORE_FORMAT || state.status !== 'complete' ||
      state.phase !== 'complete') {
    throw new BackupError('RESTORE_NOT_COMPLETE', '復元と照合が完了していません。');
  }
  if (!reportIsVerified(report)) {
    throw new BackupError('RESTORE_VERIFY_FAILED', '復元の照合に成功していません。');
  }
  if (state.report_sha256 && state.report_sha256 !== sha256Hex(reportBytes)) {
    throw new BackupError('RESTORE_REPORT_INVALID', '復元照合レポートのハッシュが一致しません。');
  }
  if (state.report_id && report.id !== state.report_id) {
    throw new BackupError('RESTORE_REPORT_INVALID', '復元照合レポートの ID が一致しません。');
  }
  if (state.backup_id !== report.backup_id ||
      (state.backup_manifest_sha256 && state.backup_manifest_sha256 !== report.manifest_sha256)) {
    throw new BackupError('RESTORE_REPORT_INVALID', '復元の状態と照合レポートが一致しません。');
  }
  if (typeof report.source_created_at !== 'string' ||
      !Number.isFinite(Date.parse(report.source_created_at))) {
    throw new BackupError('RESTORE_REPORT_INVALID', 'バックアップの作成時刻がありません。');
  }
  return { targetRoot, state, report };
}

function assertMarkerFields(marker, meta) {
  const expected = {
    backup_id: meta.report.backup_id,
    backup_created_at: meta.report.source_created_at,
    manifest_sha256: meta.report.manifest_sha256,
  };
  for (const field of ['backup_id', 'backup_created_at', 'manifest_sha256']) {
    if (marker[field] !== expected[field]) {
      throw new BackupError('RESTORE_PENDING_MISMATCH',
        '保留の印ファイルと復元情報が一致しません。', { field });
    }
  }
  return expected;
}

function assertMarkerMatches({ meta, marker, restored }) {
  if (!marker) {
    throw new BackupError('RESTORE_PENDING_MISSING',
      '復元の保留の印ファイルがありません。');
  }
  if (!restored.aux.pendingTablePresent || !restored.aux.pendingRow) {
    throw new BackupError('RESTORE_PENDING_MISMATCH',
      '復元先の D1 に保留の印がありません。');
  }
  const expected = assertMarkerFields(marker, meta);
  for (const field of ['backup_id', 'backup_created_at', 'manifest_sha256']) {
    if (restored.aux.pendingRow[field] !== expected[field]) {
      throw new BackupError('RESTORE_PENDING_MISMATCH',
        '保留の印ファイルと D1 の印、復元情報が一致しません。', { field });
    }
  }
}

function assertCompanyMatch({ ledger, restored, expectedCompany }) {
  if (ledger.company !== restored.company) {
    throw new BackupError('RESTORE_ACCESS_COMPANY_MISMATCH',
      '権限の控えと復元先の会社が一致しません。', {
        ledger: ledger.company, data: restored.company,
      });
  }
  if (expectedCompany !== undefined && expectedCompany !== null &&
      String(expectedCompany) !== String(restored.company)) {
    throw new BackupError('RESTORE_ACCESS_COMPANY_MISMATCH',
      '指定した会社と復元先の会社が一致しません。', {
        expected: expectedCompany, data: restored.company,
      });
  }
}

function backupFromMeta(meta) {
  return {
    backup_id: meta.report.backup_id,
    backup_created_at: meta.report.source_created_at,
    manifest_sha256: meta.report.manifest_sha256,
  };
}

async function inspectCopy(dataRoot, options, callback) {
  return withDataCopy(dataRoot, {
    d1Name: options.d1Name, r2Bucket: options.r2Bucket,
  }, async ({ db, r2 }) => callback(db, r2));
}

export async function planAccessApply({
  data, ledger, actor, company, now = Date.now(), d1Name, r2Bucket,
} = {}) {
  if (!data) throw new BackupError('DATA_REQUIRED', '復元先の data を指定してください。');
  if (!ledger) throw new BackupError('LEDGER_REQUIRED', '権限の控えを指定してください。');
  if (!actor || typeof actor !== 'string') {
    throw new BackupError('ACTOR_REQUIRED', '管理者のIDを指定してください。');
  }
  const dataRoot = resolve(ensureHomePath(data));
  if (!await isDirectory(dataRoot)) {
    throw new BackupError('DATA_MISSING', `復元先の data が見つかりません: ${dataRoot}`);
  }
  const normalizedLedger = await ledgerFrom(ledger);
  const meta = await readRestoreMetadata(dataRoot);
  const marker = await readRestorePendingMarker(dataRoot);
  const expectedCompany = company === undefined || company === null || company === ''
    ? undefined : String(company);
  return inspectCopy(dataRoot, { d1Name, r2Bucket }, async (db, r2) => {
    const restored = await inspectRestored(db, r2, expectedCompany);
    assertMarkerMatches({ meta, marker, restored });
    assertCompanyMatch({ ledger: normalizedLedger, restored, expectedCompany });
    const backup = backupFromMeta(meta);
    const analysis = await analyzeState({
      ledger: normalizedLedger, restored, actor, backup,
      now,
    });
    return analysis.plan;
  });
}

function operationStatement(db, {
  eventId, actor, action, target, detail, now, operationId, correlationId,
}) {
  const body = canonicalJson({ action, target, detail });
  return db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    eventId, actor, operationId, action, target,
    sha256Hex(body), JSON.stringify(detail ?? {}), correlationId, now,
  );
}

// A backup from before retention deletion records clearing the department of an
// erased person as a transfer. Use the current trigger for the apply as well.
async function erasureTriggers(db) {
  const row = await db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='surf_move_on_directory'").first();
  if (!row || String(row.sql).includes(ERASED_USER_ISSUER)) return [];
  const source = await readFile(new URL('./retention-delete.sql', import.meta.url), 'utf8');
  const create = /CREATE TRIGGER surf_move_on_directory[\s\S]*?\nEND;/.exec(source)[0];
  return [db.prepare('DROP TRIGGER surf_move_on_directory'), db.prepare(create)];
}

function buildApplyStatements(db, {
  analysis, actor, backup, now, hasRetentionEnds = false,
}) {
  const { plan, actions, ledger } = analysis;
  const statements = [];
  if (!hasRetentionEnds) {
    // Old backups may not have the retention table yet. Their restored
    // triggers reference it, so create it before any row updates.
    statements.push(db.prepare(`CREATE TABLE IF NOT EXISTS retention_ends (
      table_name TEXT NOT NULL,
      target_id TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      PRIMARY KEY (table_name, target_id)
    )`));
  }
  const nowText = nowIso(now);
  const mainEventId = crypto.randomUUID();
  const mainDetail = {
    counts: plan.counts,
    ledger_sha256: ledger.sha256,
    ledger_created_at: ledger.created_at,
    backup_id: backup.backup_id,
  };
  function newEvent(action, target, detail = {}) {
    const eventId = crypto.randomUUID();
    statements.push(operationStatement(db, {
      eventId, actor, action, target, detail, now: nowText,
      operationId: crypto.randomUUID(), correlationId: plan.plan_sha256,
    }));
    return eventId;
  }
  // Main audit row carries only the counts, ledger digest/time and backup id.
  statements.push(operationStatement(db, {
    eventId: mainEventId, actor, action: 'restore.access.apply', target: backup.backup_id,
    detail: mainDetail, now: nowText, operationId: crypto.randomUUID(),
    correlationId: plan.plan_sha256,
  }));

  const restoredTables = analysis.restoredTables;
  const restoredColumns = (table) => new Set(restoredTables[table]?.columns ?? []);

  for (const item of actions.auditorRevocationsAdded) {
    const eventId = newEvent('restore.access.auditor.revoke', item.grant_id, {});
    statements.push(db.prepare(`INSERT INTO governance_auditor_revocations
      (id,grant_id,user_id,revoked_by,revoked_at,reason,event_id,created_at)
      VALUES (?,?,?,?,?,?,?,?)`).bind(
      crypto.randomUUID(), item.grant_id, item.user_id, item.revoked_by,
      item.revoked_at, '', eventId, nowText,
    ));
  }

  for (const item of actions.externalApprovals) {
    const eventId = newEvent('restore.access.external.approval', item.provider, {
      purposes: item.purposes,
    });
    statements.push(db.prepare(`INSERT INTO assist_external_approvals
      (version,provider,endpoint,model,scope,event_id,created_at)
      VALUES (?,?,?,?,?,?,?)`).bind(
      item.version, item.provider, item.endpoint, item.model,
      JSON.stringify(item.scope), eventId, nowText,
    ));
  }

  if (actions.assistPause) {
    const eventId = newEvent('restore.access.assist.pause', 'assist-mode', {});
    statements.push(db.prepare(`INSERT INTO assist_modes(version,mode,scopes,event_id,created_at)
      VALUES (?,?,?,?,?)`).bind(
      actions.assistPause.version, 'paused', null, eventId, nowText,
    ));
  }

  for (const item of actions.externalStops) {
    const eventId = newEvent('restore.access.external.stop',
      item.kind + (item.target ? ':' + item.target : ''), { kind: item.kind, target: item.target });
    statements.push(db.prepare(`INSERT INTO external_stops(version,kind,target,stopped,event_id,created_at)
      VALUES (?,?,?,?,?,?)`).bind(
      item.version, item.kind, item.target, 1, eventId, nowText,
    ));
  }

  for (const item of actions.delegationsCancelled) {
    const eventId = newEvent('restore.access.delegation.cancel', item.id, {});
    statements.push(db.prepare(`UPDATE catalog_approval_delegations SET
      state='cancelled',cancelled_at=?,cancel_reason=?,cancel_event_id=?,
      version=version+1,updated_at=? WHERE id=? AND state='active'`).bind(
      item.cancelled_at ?? nowText, '', eventId, nowText, item.id,
    ));
  }

  for (const row of actions.policyWithdrawals) {
    statements.push(db.prepare(`INSERT INTO policy_withdrawals
      (code,version_id,actor_id,reason,withdrawn_at) VALUES (?,?,?,?,?)`).bind(
      row.code, row.version_id, row.actor_id, '', row.withdrawn_at,
    ));
  }

  for (const row of actions.articlesUnpublished) {
    statements.push(db.prepare(`UPDATE articles SET published_version=NULL
      WHERE id=? AND published_version IS NOT NULL`).bind(row.id));
  }

  for (const row of actions.draftsDiscarded) {
    const eventId = newEvent('restore.access.draft.discard', row.id, {});
    const cols = restoredColumns('surf_request_drafts');
    const set = ["state='discarded'", 'decision_event=?'];
    const values = [eventId];
    if (cols.has('version')) set.push('version=version+1');
    if (cols.has('updated_at')) {
      set.push('updated_at=?');
      values.push(nowText);
    }
    statements.push(db.prepare(`UPDATE surf_request_drafts SET ${set.join(', ')}
      WHERE id=? AND state='draft'`).bind(...values, row.id));
  }

  for (const row of actions.absencesCancelled) {
    const eventId = newEvent('restore.access.absence.cancel', row.id, {});
    statements.push(db.prepare(`UPDATE agent_absences SET state='cancelled',cancelled_at=?,
      cancelled_by=?,cancel_event_id=?,version=version+1,updated_at=?
      WHERE id=? AND state='active'`).bind(
      ledger.tables.agent_absences.rows.some((item) => item.id === row.id)
        ? nowText : removedRowEnd(ledger, 'user', now), actor, eventId, nowText, row.id));
  }
  for (const row of actions.recipientsStopped) {
    statements.push(db.prepare(`UPDATE report_recipients SET active=0,version=version+1,
      updated_by=?,updated_at=? WHERE user_id=? AND active=1`).bind(actor, nowText, row.user_id));
  }
  for (const row of actions.preferencesStopped) {
    statements.push(db.prepare(`UPDATE integration_ai_preferences SET enabled=0,updated_at=?
      WHERE user_id=? AND enabled=1`).bind(nowText, row.user_id));
  }
  for (const row of actions.destinationsStopped) {
    const cols = restoredColumns('delivery_destinations');
    const set = ['active=0'];
    const values = [];
    if (cols.has('updated_at')) {
      set.push('updated_at=?');
      values.push(nowText);
    }
    statements.push(db.prepare(`UPDATE delivery_destinations SET ${set.join(', ')}
      WHERE user_id=? AND channel=? AND active=1`).bind(...values, row.user_id, row.channel));
  }
  for (const row of actions.connectionsDisabled) {
    const cols = restoredColumns('integration_connections');
    const set = ["status='disabled'"];
    const values = [];
    if (cols.has('version')) set.push('version=version+1');
    if (cols.has('updated_at')) {
      set.push('updated_at=?');
      values.push(nowText);
    }
    statements.push(db.prepare(`UPDATE integration_connections SET ${set.join(', ')}
      WHERE source=? AND status='available'`).bind(...values, row.source));
  }
  for (const row of actions.externalIdsDisabled) {
    const cols = restoredColumns('integration_external_ids');
    const set = ['active=0'];
    const values = [];
    if (cols.has('updated_at')) {
      set.push('updated_at=?');
      values.push(nowText);
    }
    statements.push(db.prepare(`UPDATE integration_external_ids SET ${set.join(', ')}
      WHERE source=? AND resource_type=? AND external_id=? AND active=1`)
      .bind(...values, row.source, row.resource_type, row.external_id));
  }

  for (const row of actions.scimUsersErased) {
    statements.push(db.prepare('DELETE FROM surf_scim_group_members WHERE scim_user_id=?').bind(row.id));
    statements.push(db.prepare('DELETE FROM surf_scim_users WHERE id=?').bind(row.id));
  }
  for (const row of actions.scimUsersUpdated) {
    const cols = restoredColumns('surf_scim_users');
    if (cols.has('updated_at')) {
      statements.push(db.prepare(`UPDATE surf_scim_users SET deleted_at=?,updated_at=?
        WHERE id=? AND deleted_at IS NULL`).bind(row.deleted_at, nowText, row.id));
    } else {
      statements.push(db.prepare(`UPDATE surf_scim_users SET deleted_at=?
        WHERE id=? AND deleted_at IS NULL`).bind(row.deleted_at, row.id));
    }
  }
  // Clear first: external_id is unique, and two users may have swapped values.
  for (const row of actions.scimExternalUpdated) {
    statements.push(db.prepare('UPDATE surf_scim_users SET external_id=NULL WHERE id=?').bind(row.id));
  }
  for (const row of actions.scimExternalUpdated) {
    statements.push(db.prepare('UPDATE surf_scim_users SET external_id=? WHERE id=?')
      .bind(row.external_id, row.id));
  }
  for (const row of actions.scimMembersRemoved) {
    if (row.viaGroupRemoval) continue;
    statements.push(db.prepare(`DELETE FROM surf_scim_group_members
      WHERE group_id=? AND scim_user_id=?`).bind(row.group_id, row.scim_user_id));
  }
  for (const row of actions.scimGroupsRemoved) {
    statements.push(db.prepare('DELETE FROM surf_scim_group_members WHERE group_id=?').bind(row.id));
    statements.push(db.prepare('DELETE FROM surf_scim_groups WHERE id=?').bind(row.id));
  }
  for (const row of actions.releasesRemoved) {
    statements.push(db.prepare(`DELETE FROM surf_request_read_releases
      WHERE request_id=? AND client=?`).bind(row.request_id, row.client));
  }

  for (const [table, rows] of Object.entries(actions.deletedRows)) {
    const columns = DELETED_ROW_TABLES[table];
    for (const row of rows) {
      const where = columns.map((name) => `${quoteIdent(name)}=?`).join(' AND ');
      statements.push(db.prepare(`DELETE FROM ${quoteIdent(table)} WHERE ${where}`)
        .bind(...columns.map((name) => row[name])));
    }
  }

  // Triggers on this table also change users.manager_id, so set the recorded
  // manager again after them.
  for (const row of actions.managersRemoved) {
    statements.push(db.prepare('DELETE FROM catalog_managers WHERE user_id=?').bind(row.user_id));
  }
  for (const row of actions.managersUpserted) {
    statements.push(db.prepare(`INSERT INTO catalog_managers(user_id,approver_id) VALUES (?,?)
      ON CONFLICT(user_id) DO UPDATE SET approver_id=excluded.approver_id`)
      .bind(row.user_id, row.approver_id));
  }
  if (restoredColumns('users').has('manager_id')) {
    const managers = new Map(ledger.tables.users.rows.map((row) => [row.id, row.manager_id ?? null]));
    for (const { user_id: id } of [...actions.managersRemoved, ...actions.managersUpserted]) {
      if (!managers.has(id)) continue;
      statements.push(db.prepare('UPDATE users SET manager_id=? WHERE id=? AND manager_id IS NOT ?')
        .bind(managers.get(id), id, managers.get(id)));
    }
  }
  for (const row of actions.ownersRemoved) {
    statements.push(db.prepare('DELETE FROM catalog_owners WHERE item_id=?').bind(row.item_id));
  }
  for (const row of actions.ownersUpserted) {
    statements.push(db.prepare(`INSERT INTO catalog_owners(item_id,approver_id) VALUES (?,?)
      ON CONFLICT(item_id) DO UPDATE SET approver_id=excluded.approver_id`)
      .bind(row.item_id, row.approver_id));
  }
  for (const row of actions.membershipsRemoved) {
    statements.push(db.prepare('DELETE FROM memberships WHERE user_id=? AND group_id=?')
      .bind(row.user_id, row.group_id));
  }
  for (const row of actions.membershipsAdded) {
    statements.push(db.prepare('INSERT OR IGNORE INTO memberships(user_id,group_id) VALUES (?,?)')
      .bind(row.user_id, row.group_id));
  }

  const groupColumns = restoredColumns('support_groups');
  for (const row of actions.groupUpdates) {
    const fields = [];
    const values = [];
    if ('active' in row.changes && groupColumns.has('active')) {
      fields.push('active=?');
      values.push(row.changes.active);
    }
    if ('successor_id' in row.changes && groupColumns.has('successor_id')) {
      fields.push('successor_id=?');
      values.push(row.changes.successor_id);
    }
    if (fields.length) {
      if (groupColumns.has('version')) fields.push('version=version+1');
      statements.push(db.prepare(`UPDATE support_groups SET ${fields.join(', ')} WHERE id=?`)
        .bind(...values, row.id));
    }
  }

  const userColumns = restoredColumns('users');
  const erasedRestored = actions.userErasedRestored
    .filter((row) => !PROTECTED_USER_IDS.has(row.id))
    .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const erasedRestoredIds = new Set(erasedRestored.map((row) => row.id));
  // The department of these people is cleared together with the identity below,
  // because on its own it would be recorded as a transfer.
  const becomingErased = new Set(actions.userIdentitiesUpdated
    .filter((row) => row.issuer === ERASED_USER_ISSUER).map((row) => row.id));
  const userStatements = [];
  const promotions = [];
  const ordinary = [];
  const deactivations = [];
  for (const row of actions.userUpdates) {
    const set = [];
    const values = [];
    for (const field of ['active', 'role', 'department', 'manager_id']) {
      if (field === 'department' && becomingErased.has(row.id)) continue;
      if (field in row.changes && userColumns.has(field)) {
        set.push(`${field}=?`);
        values.push(row.changes[field]);
      }
    }
    if (!set.length) continue;
    if (userColumns.has('updated_at')) {
      set.push('updated_at=?');
      values.push(nowText);
    }
    if (userColumns.has('version')) set.push('version=version+1');
    const statement = db.prepare(`UPDATE users SET ${set.join(', ')} WHERE id=?`)
      .bind(...values, row.id);
    const target = { row, statement };
    if (row.targetRole === 'admin' && row.targetActive === 1) promotions.push(target);
    else if (row.changes.active === 0 ||
      (row.changes.role && row.changes.role !== 'admin')) deactivations.push(target);
    else ordinary.push(target);
  }
  for (const row of actions.userDeactivations) {
    if (erasedRestoredIds.has(row.id)) continue;
    if (actions.userUpdates.some((item) => item.id === row.id && item.changes.active === 0)) continue;
    const set = ['active=0'];
    const values = [];
    if (userColumns.has('updated_at')) {
      set.push('updated_at=?');
      values.push(nowText);
    }
    if (userColumns.has('version')) set.push('version=version+1');
    deactivations.push({
      row: { id: row.id, changes: { active: 0 } },
      statement: db.prepare(`UPDATE users SET ${set.join(', ')} WHERE id=?`)
        .bind(...values, row.id),
    });
  }
  userStatements.push(...promotions.map((item) => item.statement));
  userStatements.push(...ordinary.map((item) => item.statement));
  userStatements.push(...deactivations.map((item) => item.statement));
  for (const row of erasedRestored) {
    const assignments = erasedUserAssignments(userColumns, row.id);
    const set = [...(userColumns.has('active') ? ['active = 0'] : []), ...assignments.set];
    const values = [...assignments.values];
    if (userColumns.has('updated_at')) {
      set.push('updated_at = ?');
      values.push(nowText);
    }
    if (userColumns.has('version')) set.push('version = version + 1');
    userStatements.push(db.prepare(`UPDATE users SET ${set.join(', ')} WHERE id = ?`)
      .bind(...values, row.id));
  }
  statements.push(...userStatements);

  const identityUpdates = actions.userIdentitiesUpdated
    .filter((row) => row.id !== 'surf-assist')
    .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const erasedIds = new Set(erasedRestored.map((row) => row.id));
  if (identityUpdates.length && userColumns.has('issuer') && userColumns.has('subject')) {
    // UNIQUE(issuer, subject) may form swaps or cycles. Move every changed
    // row to a non-overlapping temporary pair before writing the final pairs.
    const used = new Set();
    for (const row of analysis.restoredTables?.users?.rows ?? []) {
      if (typeof row.issuer === 'string' && typeof row.subject === 'string') {
        used.add(`${row.issuer}\u0000${row.subject}`);
      }
    }
    for (const row of identityUpdates) used.add(`${row.issuer}\u0000${row.subject}`);
    const temporary = identityUpdates.map((row) => {
      let issuer;
      let subject;
      do {
        issuer = `urn:surf:restore-temp:${crypto.randomUUID()}`;
        subject = crypto.randomUUID();
      } while (used.has(`${issuer}\u0000${subject}`));
      used.add(`${issuer}\u0000${subject}`);
      return { id: row.id, issuer, subject };
    });
    for (const row of temporary) {
      statements.push(db.prepare('UPDATE users SET issuer = ?, subject = ? WHERE id = ?')
        .bind(row.issuer, row.subject, row.id));
    }
    for (const row of identityUpdates) {
      // The ledger says this person was erased after the backup: use the same
      // erased shape as retention deletion, and let startup deletion finish.
      const erased = row.issuer === ERASED_USER_ISSUER;
      const set = [];
      const values = [];
      if (erased) {
        const assignments = erasedUserAssignments(userColumns, row.id);
        set.push(...assignments.set);
        values.push(...assignments.values);
        erasedIds.add(row.id);
      } else {
        set.push('issuer = ?', 'subject = ?');
        values.push(row.issuer, row.subject);
      }
      if (userColumns.has('updated_at')) {
        set.push('updated_at = ?');
        values.push(nowText);
      }
      if (userColumns.has('version')) set.push('version = version + 1');
      statements.push(db.prepare(`UPDATE users SET ${set.join(', ')} WHERE id = ?`)
        .bind(...values, row.id));
    }
  }
  if (userColumns.has('issuer')) {
    for (const table of actions.personalTables) {
      statements.push(db.prepare(`DELETE FROM ${quoteIdent(table)}
        WHERE user_id IN (SELECT id FROM users WHERE issuer=?)`).bind(ERASED_USER_ISSUER));
    }
  }
  // The state above is the ledger's, so the day it began is too. Without that
  // record the ledger's own time is used: later than the truth, never earlier.
  const ended = ledger.retention?.ended;
  if (ended) {
    for (let index = 0; index < ended.length; index += 2000) {
      statements.push(db.prepare(`UPDATE retention_ends SET ended_at=x.at
        FROM (SELECT json_extract(value,'$[0]') AS name,json_extract(value,'$[1]') AS id,
          json_extract(value,'$[2]') AS at FROM json_each(?)) x
        WHERE retention_ends.table_name=x.name AND retention_ends.target_id=x.id`)
        .bind(JSON.stringify(ended.slice(index, index + 2000))));
    }
  } else {
    statements.push(db.prepare(`UPDATE retention_ends SET ended_at=?1 WHERE ended_at<?1
      AND table_name IN (SELECT value FROM json_each(?2))`)
      .bind(nowIso(Date.parse(ledger.created_at)), JSON.stringify(RETENTION_ENDED_TABLES)));
  }
  if (erasedIds.size) {
    for (const id of [...erasedIds].sort()) {
      statements.push(db.prepare(`INSERT INTO retention_ends(table_name,target_id,ended_at)
        VALUES ('users',?,?)
        ON CONFLICT(table_name,target_id) DO UPDATE SET ended_at=excluded.ended_at`)
        .bind(id, ERASED_USER_ENDED_AT));
    }
  }

  // Rows turned off above because retention had removed them keep their old end.
  const rowsRemoved = (table, rows, key) => {
    const kept = new Set((ledger.tables[table]?.rows ?? []).map(key));
    return rows.map(key).filter((id) => !kept.has(id)).map((id) => [table, id]);
  };
  for (const [table, id] of [
    ...rowsRemoved('support_groups',
      actions.groupUpdates.filter((row) => row.changes.active === 0), (row) => row.id),
    ...rowsRemoved('delivery_destinations',
      actions.destinationsStopped.filter((row) => !erasedIds.has(row.user_id)),
      (row) => `${row.user_id}:${row.channel}`),
    ...rowsRemoved('report_recipients', actions.recipientsStopped, (row) => row.user_id),
    ...rowsRemoved('integration_connections', actions.connectionsDisabled, (row) => row.source),
    ...rowsRemoved('integration_external_ids', actions.externalIdsDisabled,
      (row) => `${row.source}:${row.resource_type}:${row.external_id}`),
  ]) {
    statements.push(db.prepare(`INSERT INTO retention_ends(table_name,target_id,ended_at)
      VALUES (?,?,?)
      ON CONFLICT(table_name,target_id) DO UPDATE SET ended_at=excluded.ended_at`)
      .bind(table, id, removedRowEnd(ledger, 'settings', now)));
  }

  // After the user rows: a department change adds holds of its own.
  for (const row of actions.holdsUpserted) {
    statements.push(db.prepare(`INSERT INTO surf_request_read_holds
      (request_id,requester_id,version) VALUES (?,?,?)
      ON CONFLICT(request_id) DO UPDATE SET
        requester_id=excluded.requester_id,version=max(version,excluded.version)`)
      .bind(row.request_id, row.requester_id, row.version));
  }

  for (const row of actions.unassignedTickets) {
    const ticketColumns = restoredColumns('tickets');
    const set = ['assignee_id=NULL'];
    const values = [];
    if (ticketColumns.has('updated_at')) {
      set.push('updated_at=?');
      values.push(nowText);
    }
    if (ticketColumns.has('version')) set.push('version=version+1');
    statements.push(db.prepare(`UPDATE tickets SET ${set.join(', ')}
      WHERE id=? AND assignee_id=? AND status IN ('open','pending')`)
      .bind(...values, row.id, row.assignee_id));
  }

  const loginPresent = new Set(actions.loginTables);
  const loginOrder = [
    'surf_case_viewers', 'local_sessions', 'surf_oidc_sessions', 'surf_oidc_states',
    'integration_idp_sessions', 'integration_idp_assertions',
  ];
  for (const table of loginOrder) {
    if (loginPresent.has(table)) {
      statements.push(db.prepare(`DELETE FROM ${quoteIdent(table)}`));
    }
  }

  // Restored data must run the retention deletion once before serving, even
  // when the backup predates the retention state table. The migration keeps an
  // existing table, so this must have the same columns as in 0079.
  statements.push(db.prepare(`CREATE TABLE IF NOT EXISTS retention_state (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    clock_blocked_at TEXT,
    scan_cursor TEXT,
    laps TEXT,
    last_deleted_at TEXT,
    last_failed_at TEXT,
    deleted_cutoffs TEXT NOT NULL DEFAULT '{}',
    clock_confirmed_at TEXT,
    restore_pending INTEGER NOT NULL DEFAULT 0 CHECK(restore_pending IN (0,1)),
    updated_at TEXT NOT NULL
  )`));
  statements.push(db.prepare(`INSERT OR IGNORE INTO retention_state(singleton,updated_at)
    VALUES (1,?)`).bind(nowText));
  const ledgerCutoffs = Object.entries(ledger.retention?.deleted_cutoffs ?? {})
    .sort(([left], [right]) => left.localeCompare(right));
  if (ledgerCutoffs.length) {
    const base = 'deleted_cutoffs';
    const fields = [];
    const args = [];
    for (const [kind, at] of ledgerCutoffs) {
      fields.push(`'${kind}', CASE WHEN json_extract(${base}, '$.${kind}') IS NOT NULL
        AND json_extract(${base}, '$.${kind}') >= ? THEN json_extract(${base}, '$.${kind}') ELSE ? END`);
      args.push(at, at);
    }
    statements.push(db.prepare(`UPDATE retention_state
      SET deleted_cutoffs=json_patch(${base}, json_object(${fields.join(',')})), updated_at=?
      WHERE singleton=1`).bind(...args, nowText));
  }
  statements.push(db.prepare(`UPDATE retention_state
    SET restore_pending=1,updated_at=? WHERE singleton=1`).bind(nowText));
  statements.push(db.prepare(`DROP TABLE IF EXISTS ${RESTORE_PENDING_TABLE}`));
  return { statements, mainEventId };
}

async function verifyAppliedState({ ledger: recorded, restored, actor }) {
  const { ledger } = resolveReferences(recorded, restored.state);
  const aux = restored.aux;
  const state = restored.state;
  const retentionAllowed = retentionMissingRowChecker(ledger, restored);
  const problems = [];
  const fail = (code, details) => problems.push({ code, ...details });
  if (restored.company !== ledger.company) fail('company', { expected: ledger.company, actual: restored.company });

  const ledgerUsers = new Map(ledger.tables.users.rows.map((row) => [row.id, row]));
  const restoredUsersTable = state.tables.users;
  const restoredUserIds = new Set(restoredUsersTable.rows.map((row) => row.id));
  const columns = new Set(restoredUsersTable.columns);
  const identityTracked = ledgerTracksIdentity(ledger);
  for (const row of restoredUsersTable.rows) {
    const target = ledgerUsers.get(row.id);
    if (!target) {
      if (Number(row.active) !== 0) fail('user_not_deactivated', { id: row.id });
      continue;
    }
    if (Number(row.active) !== Number(target.active)) fail('user_active', { id: row.id });
    if (row.role !== target.role) fail('user_role', { id: row.id });
    if ((row.department ?? null) !== (target.department ?? null)) fail('user_department', { id: row.id });
    if (columns.has('manager_id') &&
        (row.manager_id ?? null) !== (target.manager_id ?? null)) {
      fail('user_manager', { id: row.id });
    }
    if (identityTracked && row.id !== 'surf-assist' &&
        columns.has('issuer') && columns.has('subject') &&
        (row.issuer !== target.issuer || row.subject !== target.subject)) {
      fail('user_identity', { id: row.id });
    }
  }
  if (!restoredUserIds.has(actor) || !ledgerUsers.has(actor)) fail('actor', { actor });
  if (!restoredUsersTable.rows.some((row) => {
    const target = ledgerUsers.get(row.id);
    return target && Number(target.active) === 1 && target.role === 'admin';
  })) fail('no_active_admin');

  const ledgerGroups = new Map(ledger.tables.support_groups.rows.map((row) => [row.id, row]));
  const restoredGroups = state.tables.support_groups;
  const restoredGroupColumns = new Set(restoredGroups.columns);
  const restoredGroupIds = new Set(restoredGroups.rows.map((row) => row.id));
  for (const row of restoredGroups.rows) {
    const target = ledgerGroups.get(row.id);
    if (!target) {
      if (restoredGroupColumns.has('active') && Number(row.active) !== 0) {
        fail('group_not_deactivated', { id: row.id });
      }
      continue;
    }
    if (restoredGroupColumns.has('active') &&
        Number(row.active) !== Number(target.active)) fail('group_active', { id: row.id });
    if (restoredGroupColumns.has('successor_id') &&
        (row.successor_id ?? null) !== (target.successor_id ?? null)) fail('group_successor', { id: row.id });
  }

  const expectedMemberships = new Set();
  for (const row of ledger.tables.memberships.rows) {
    if (restoredUserIds.has(row.user_id) && restoredGroupIds.has(row.group_id)) {
      expectedMemberships.add(keyOf(row, ['user_id', 'group_id']));
    }
  }
  const actualMemberships = new Set(state.tables.memberships.rows
    .map((row) => keyOf(row, ['user_id', 'group_id'])));
  if (expectedMemberships.size !== actualMemberships.size ||
      [...expectedMemberships].some((key) => !actualMemberships.has(key))) {
    fail('memberships');
  }

  const expectedOwners = new Map();
  for (const row of ledger.tables.catalog_owners.rows) {
    if (aux.catalogItemIds.has(row.item_id)) expectedOwners.set(row.item_id, row.approver_id);
  }
  const actualOwners = new Map(state.tables.catalog_owners.rows
    .map((row) => [row.item_id, row.approver_id]));
  if (expectedOwners.size !== actualOwners.size ||
      [...expectedOwners].some(([id, value]) => actualOwners.get(id) !== value)) {
    fail('catalog_owners');
  }
  const expectedManagers = new Map();
  for (const row of ledger.tables.catalog_managers.rows) {
    if (restoredUserIds.has(row.user_id)) expectedManagers.set(row.user_id, row.approver_id);
  }
  const actualManagers = new Map(state.tables.catalog_managers.rows
    .map((row) => [row.user_id, row.approver_id]));
  if (expectedManagers.size !== actualManagers.size ||
      [...expectedManagers].some(([id, value]) => actualManagers.get(id) !== value)) {
    fail('catalog_managers');
  }

  const ledgerDelegations = new Map(
    ledger.tables.catalog_approval_delegations.rows.map((row) => [row.id, row.state]));
  for (const row of state.tables.catalog_approval_delegations.rows) {
    if (row.state === 'active' && ledgerDelegations.get(row.id) !== 'active') {
      fail('delegation', { id: row.id });
    }
  }

  const restoredRevocations = new Set(
    state.tables.governance_auditor_revocations.rows.map((row) => row.grant_id));
  const ledgerRevocationGrants = new Set(
    ledger.tables.governance_auditor_revocations.rows.map((row) => row.grant_id));
  for (const row of ledger.tables.governance_auditor_revocations.rows) {
    if (aux.auditorGrants.has(row.grant_id) && !restoredRevocations.has(row.grant_id)) {
      fail('auditor_revocation', { grant_id: row.grant_id });
    }
  }
  for (const grant of auditorGrantsToRevoke(ledger, state, Date.now())) {
    if (ledgerRevocationGrants.has(grant.id) || !restoredUserIds.has(grant.user_id)) continue;
    if (!restoredRevocations.has(grant.id)) fail('auditor_revocation', { grant_id: grant.id });
  }
  if (!ledgerTracksActiveAuditorGrants(ledger) && ledgerDeletedCutoffs(ledger).audit) {
    fail('auditor_grants_unknown');
  }

  const ledgerApprovals = new Map(
    ledger.tables.assist_external_approvals.rows.map((row) => [row.provider, row]));
  const restoredApprovals = new Map(
    state.tables.assist_external_approvals.rows.map((row) => [row.provider, row]));
  for (const [provider, row] of restoredApprovals) {
    const actual = Object.keys(parseScope(row.scope));
    if (actual.length !== Object.keys(sharedPurposes(ledgerApprovals.get(provider), row)).length) {
      fail('external_approval', { provider, actual });
    }
  }
  if (automationMustStop(ledger, state) && latestMode(state.tables)?.mode !== 'paused') {
    fail('assist_pause');
  }
  if (ledgerTracksExternalStops(ledger)) {
    const restoredStops = new Map((state.tables.external_stops?.rows ?? [])
      .map((row) => [`${row.kind}\0${row.target}`, Number(row.stopped) === 1]));
    for (const row of ledger.tables.external_stops.rows) {
      if (Number(row.stopped) === 1 && restoredStops.get(`${row.kind}\0${row.target}`) !== true) {
        fail('external_stop', { kind: row.kind, target: row.target });
      }
    }
  }
  for (const row of turnedOffAbsences(ledger, state)) fail('absence', { id: row.id });
  for (const row of turnedOffRecipients(ledger, state)) fail('report_recipient', { id: row.user_id });
  for (const row of turnedOffPreferences(ledger, state)) fail('ai_preference', { id: row.user_id });
  for (const row of turnedOffDestinations(ledger, state)) {
    fail('delivery_destination', { user_id: row.user_id, channel: row.channel });
  }
  for (const row of turnedOffConnections(ledger, state)) {
    fail('integration_connection', { source: row.source });
  }
  for (const row of turnedOffExternalIds(ledger, state)) {
    fail('integration_external_id', {
      source: row.source, resource_type: row.resource_type, external_id: row.external_id,
    });
  }

  const restoredWithdrawals = new Set(state.tables.policy_withdrawals.rows.map((row) => row.code));
  for (const row of ledger.tables.policy_withdrawals.rows) {
    const version = aux.policyVersionsById.get(row.version_id) ??
      aux.policyVersionsByCode.get(row.code) ?? null;
    if (version && !restoredWithdrawals.has(row.code)) {
      fail('policy_withdrawal', { code: row.code });
    }
  }
  for (const row of articlesToUnpublish(ledger, state)) fail('article_published', { id: row.id });

  const restoredDrafts = new Map(
    state.tables.surf_request_drafts.rows.map((row) => [row.id, row.state]));
  for (const row of ledger.tables.surf_request_drafts.rows) {
    if (row.state === 'discarded' && restoredDrafts.has(row.id) &&
        restoredDrafts.get(row.id) !== 'discarded') {
      fail('draft_discarded', { id: row.id });
    }
  }

  const restoredHolds = new Map(
    state.tables.surf_request_read_holds.rows.map((row) => [row.request_id, row]));
  for (const row of ledger.tables.surf_request_read_holds.rows) {
    const current = restoredHolds.get(row.request_id);
    if (restoredUserIds.has(row.requester_id) && requestIsRestored(aux, row) && (!current ||
        current.requester_id !== row.requester_id ||
        Number(current.version) < Number(row.version))) {
      fail('read_hold', { request_id: row.request_id });
    }
  }

  const restoredScimUsers = new Map(
    state.tables.surf_scim_users.rows.map((row) => [row.id, row]));
  const erasedPeople = new Set(state.tables.users.rows
    .filter((row) => row.issuer === ERASED_USER_ISSUER).map((row) => row.id));
  const ledgerScimIds = new Set(ledger.tables.surf_scim_users.rows.map((row) => row.id));
  for (const row of state.tables.surf_scim_users.rows) {
    if (erasedPeople.has(row.user_id) && !ledgerScimIds.has(row.id)) {
      fail('scim_user_erased', { id: row.id });
    }
  }
  for (const row of aux.erasedPersonalRows) fail('personal_row_erased', row);
  if (ledgerTracksScimExternal(ledger)) {
    const actualScimUsers = new Map(state.tables.surf_scim_users.rows.map((row) => [row.id, row]));
    for (const row of ledger.tables.surf_scim_users.rows) {
      const current = actualScimUsers.get(row.id);
      if (current && (current.external_id ?? null) !== (row.external_id ?? null)) {
        fail('scim_external_id', { id: row.id });
      }
    }
  }
  for (const row of ledger.tables.surf_scim_users.rows) {
    if (row.deleted_at !== null && row.deleted_at !== undefined &&
        restoredScimUsers.has(row.id) && restoredScimUsers.get(row.id).deleted_at === null) {
      fail('scim_user_deleted_at', { id: row.id });
    }
  }
  const ledgerScimGroups = new Set(ledger.tables.surf_scim_groups.rows.map((row) => row.id));
  for (const row of state.tables.surf_scim_groups.rows) {
    if (!ledgerScimGroups.has(row.id)) fail('scim_group', { id: row.id });
  }
  const ledgerScimMembers = new Set(ledger.tables.surf_scim_group_members.rows
    .map((row) => keyOf(row, ['group_id', 'scim_user_id'])));
  for (const row of state.tables.surf_scim_group_members.rows) {
    if (!ledgerScimMembers.has(keyOf(row, ['group_id', 'scim_user_id']))) {
      fail('scim_member', { group_id: row.group_id, scim_user_id: row.scim_user_id });
    }
  }
  const ledgerReleases = new Set(ledger.tables.surf_request_read_releases.rows
    .map((row) => keyOf(row, RELEASE_COLUMNS)));
  for (const row of state.tables.surf_request_read_releases.rows) {
    if (!ledgerReleases.has(keyOf(row, RELEASE_COLUMNS))) {
      fail('read_release', { request_id: row.request_id, client: row.client });
    }
  }

  for (const [table, columns] of Object.entries(DELETED_ROW_TABLES)) {
    const ledgerKeys = new Set(
      (ledger.remaining_ids.deleted[table]?.rows ?? []).map((row) => keyOf(row, columns)));
    for (const row of state.remaining_ids.deleted[table]?.rows ?? []) {
      if (!ledgerKeys.has(keyOf(row, columns))) fail('deleted_row', { table, key: keyOf(row, columns) });
    }
  }
  for (const [table, columns] of Object.entries(RETAINED_TABLE_KEYS)) {
    if (table === 'users') continue;
    const ledgerKeys = new Set(
      (ledger.remaining_ids.retained[table]?.rows ?? []).map((row) => keyOf(row, columns)));
    for (const row of state.remaining_ids.retained[table]?.rows ?? []) {
      if (!ledgerKeys.has(keyOf(row, columns)) &&
          !await retentionAllowed(table, row)) {
        fail('retained_row', { table, key: keyOf(row, columns) });
      }
    }
  }
  const remainingLoginRows = Object.fromEntries(
    Object.entries(aux.loginCounts).filter(([, count]) => count > 0));
  if (Object.keys(remainingLoginRows).length) {
    fail('login_rows', { tables: remainingLoginRows });
  }
  if (aux.pendingTablePresent) fail('pending_table');
  if (problems.length) {
    throw new BackupError('RESTORE_ACCESS_VERIFY_FAILED',
      '適用後の状態が権限の控えと一致しません。', { problems: problems.slice(0, 50) });
  }
  return true;
}

// The apply batch records the plan it applied as the correlation ID.
function appliedOperation(db, ledger, backup) {
  return db.prepare(`SELECT event_id,actor_id,detail,correlation_id,occurred_at FROM operations
    WHERE action='restore.access.apply' ORDER BY occurred_at DESC,event_id DESC LIMIT 1`)
    .first().then((row) => {
      if (!row) return null;
      let detail;
      try { detail = JSON.parse(row.detail); } catch { return null; }
      if (detail?.ledger_sha256 !== ledger.sha256 ||
          detail?.backup_id !== backup.backup_id) return null;
      return { ...row, parsed: detail };
    });
}

function resultPathFor(dataRoot) {
  return join(dirname(dataRoot), ACCESS_RESULT_FILE);
}

function makeResult({ ledger, backup, actor, confirm, detail, appliedAt, now, targetIds }) {
  const to = nowIso(now);
  const from = ledger.created_at;
  return {
    format: ACCESS_RESULT_FORMAT,
    format_version: 1,
    ok: true,
    applied_at: appliedAt,
    company: ledger.company,
    backup_id: backup.backup_id,
    manifest_sha256: backup.manifest_sha256,
    ledger_sha256: ledger.sha256,
    ledger_created_at: ledger.created_at,
    actor,
    plan_sha256: confirm,
    blank_period: {
      from,
      to,
      duration_ms: Math.max(0, Date.parse(to) - Date.parse(from)),
      duration_days: Math.floor(Math.max(0, Date.parse(to) - Date.parse(from)) / 86400000),
    },
    counts: detail?.counts ?? {},
    target_ids: targetIds ?? {},
  };
}

export async function applyAccessApply({
  data, ledger, actor, confirm, company, now = Date.now(), d1Name, r2Bucket, hooks = {},
} = {}) {
  if (!data) throw new BackupError('DATA_REQUIRED', '復元先の data を指定してください。');
  if (!ledger) throw new BackupError('LEDGER_REQUIRED', '権限の控えを指定してください。');
  if (!actor || typeof actor !== 'string') {
    throw new BackupError('ACTOR_REQUIRED', '管理者のIDを指定してください。');
  }
  if (!confirm || !/^[a-f0-9]{64}$/.test(confirm)) {
    throw new BackupError('PLAN_CONFIRM_REQUIRED',
      '計画の SHA-256 を --confirm に指定してください。');
  }
  const dataRoot = resolve(ensureHomePath(data));
  if (!await isDirectory(dataRoot)) {
    throw new BackupError('DATA_MISSING', `復元先の data が見つかりません: ${dataRoot}`);
  }
  const normalizedLedger = await ledgerFrom(ledger);
  const normalizedCompany = company === undefined || company === null || company === ''
    ? undefined : String(company);
  const meta = await readRestoreMetadata(dataRoot);
  const backup = backupFromMeta(meta);
  const marker = await readRestorePendingMarker(dataRoot);
  const expectedCompany = normalizedCompany;

  const runApplyBatch = async (db, restored, analysis) => {
    const built = buildApplyStatements(db, {
      analysis: { ...analysis, restoredTables: {
        ...restored.state.tables,
        tickets: restored.state.remaining_ids.retained.tickets,
      } },
      actor, backup, now,
      hasRetentionEnds: Boolean(await db.prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='retention_ends'").first()),
    });
    const triggers = await erasureTriggers(db);
    try {
      await db.batch([...triggers, ...built.statements]);
    } catch (error) {
      if (String(error).includes('USER_ERASED')) {
        throw new BackupError('USER_ERASED',
          '削除済みの利用者は復元できません。控えの状態を確認してください。');
      }
      throw error;
    }
    return built;
  };

  const precheck = await inspectCopy(dataRoot, { d1Name, r2Bucket }, async (db, r2) => {
    const restored = await inspectRestored(db, r2, expectedCompany);
    assertCompanyMatch({ ledger: normalizedLedger, restored, expectedCompany });
    const applied = await appliedOperation(db, normalizedLedger, backup);
    const hasPending = Boolean(restored.aux.pendingTablePresent);
    if (!marker && !hasPending) {
      if (!applied) {
        throw new BackupError('RESTORE_ACCESS_NOT_PENDING',
          'この復元先は権限の控えの適用待ちではありません。');
      }
      await verifyAppliedState({ ledger: normalizedLedger, restored, actor });
      return { mode: 'complete', restored, applied };
    }
    if (marker && !hasPending) {
      if (!applied) {
        throw new BackupError('RESTORE_PENDING_MISMATCH',
          'D1 に保留の印がありません。');
      }
      assertMarkerFields(marker, meta);
      await verifyAppliedState({ ledger: normalizedLedger, restored, actor });
      return { mode: 'finish', restored, applied };
    }
    if (!marker && hasPending) {
      throw new BackupError('RESTORE_PENDING_MISMATCH',
        '保留の印ファイルがありません。');
    }
    assertMarkerMatches({ meta, marker, restored });
    const analysis = await analyzeState({
      ledger: normalizedLedger, restored, actor, backup,
      now,
    });
    if (analysis.plan.plan_sha256 !== confirm) {
      throw new BackupError('RESTORE_ACCESS_PLAN_MISMATCH',
        '計画が変わっています。plan を実行し直し、表示された SHA-256 を指定してください。', {
          expected: analysis.plan.plan_sha256, received: confirm,
        });
    }
    // Rehearse on this copy, so a batch that cannot reach the recorded state is
    // refused before the restored data changes.
    await runApplyBatch(db, restored, analysis);
    await verifyAppliedState({
      ledger: normalizedLedger, restored: await inspectRestored(db, r2, expectedCompany), actor,
    });
    return { mode: 'apply', restored, analysis };
  });

  if (precheck.mode === 'finish' || precheck.mode === 'complete') {
    const { applied } = precheck;
    if (applied.correlation_id !== confirm) {
      throw new BackupError('RESTORE_ACCESS_PLAN_MISMATCH',
        '適用した計画の SHA-256 と一致しません。', {
          expected: applied.correlation_id, received: confirm,
        });
    }
    const resultPath = resultPathFor(dataRoot);
    let result = null;
    if (await pathExists(resultPath)) {
      try {
        result = await readJson(resultPath);
      } catch {
        result = null;
      }
    }
    if (result && result.plan_sha256 && result.plan_sha256 !== confirm) {
      throw new BackupError('RESTORE_ACCESS_PLAN_MISMATCH',
        '計画の SHA-256 が一致しません。', {
          expected: result.plan_sha256, received: confirm,
        });
    }
    if (!result) {
      // Rebuilt from the record of the apply, not from this retry.
      result = makeResult({
        ledger: normalizedLedger, backup, actor: applied.actor_id, confirm, detail: applied.parsed,
        appliedAt: applied.occurred_at, now: Date.parse(applied.occurred_at),
      });
      await writeJsonAtomic(resultPath, result);
    }
    if (precheck.mode === 'finish') {
      await rm(join(dataRoot, RESTORE_PENDING_FILE), { force: true });
    }
    return { ...result, finished_only: precheck.mode === 'finish', replay: precheck.mode === 'complete' };
  }

  const nowText = nowIso(now);
  const appliedResult = await withPersistence(dataRoot, {
    d1Name, r2Bucket,
  }, async ({ db, r2 }) => {
    const restored = await inspectRestored(db, r2, expectedCompany);
    assertMarkerMatches({ meta, marker, restored });
    const analysis = await analyzeState({
      ledger: normalizedLedger, restored, actor, backup,
      now,
    });
    if (analysis.plan.plan_sha256 !== confirm) {
      throw new BackupError('RESTORE_ACCESS_PLAN_MISMATCH',
        '計画が変わっています。plan を実行し直し、表示された SHA-256 を指定してください。', {
          expected: analysis.plan.plan_sha256, received: confirm,
        });
    }
    const built = await runApplyBatch(db, restored, analysis);
    return {
      ok: true,
      event_id: built.mainEventId,
      counts: analysis.plan.counts,
      target_ids: analysis.plan.target_ids,
      plan_sha256: analysis.plan.plan_sha256,
    };
  });

  if (hooks.afterBatch) await hooks.afterBatch({ appliedResult });

  await inspectCopy(dataRoot, { d1Name, r2Bucket }, async (db, r2) => {
    const restored = await inspectRestored(db, r2, expectedCompany);
    if (restored.aux.pendingTablePresent) {
      throw new BackupError('RESTORE_ACCESS_VERIFY_FAILED',
        '適用後に保留の印が残っています。');
    }
    await verifyAppliedState({ ledger: normalizedLedger, restored, actor });
  });

  const result = makeResult({
    ledger: normalizedLedger, backup, actor, confirm, detail: appliedResult,
    appliedAt: nowText, now, targetIds: appliedResult.target_ids,
  });
  await writeJsonAtomic(resultPathFor(dataRoot), result);
  if (hooks.beforeMarkerRemoval) await hooks.beforeMarkerRemoval({ result });
  await rm(join(dataRoot, RESTORE_PENDING_FILE), { force: true });
  return { ...result, applied_event_id: appliedResult.event_id };
}

export async function pruneAccessLedgers({
  dir, days = 30, apply = false, now = Date.now(), hooks = {},
} = {}) {
  return runPrune({
    dir, days, apply, now, hooks,
    inspect: async (full, entry) => {
      if (!entry.isFile()) return { excluded: true, reason: 'not-file' };
      if (!entry.name.endsWith('.json')) return { excluded: true, reason: 'not-json' };
      try {
        const raw = JSON.parse(await readFile(full, 'utf8'));
        validateLedger(raw);
        const createdAt = Date.parse(raw.created_at);
        if (!Number.isFinite(createdAt)) return { excluded: true, reason: 'invalid-date' };
        return { createdAt, id: raw.sha256 };
      } catch {
        return { excluded: true, reason: 'ledger-invalid' };
      }
    },
  });
}

function parseCli(argv) {
  const command = argv[0] && !argv[0].startsWith('-') ? argv[0] : null;
  const start = command ? 1 : 0;
  const options = {};
  for (let index = start; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith('--')) {
      throw new BackupError('ARGUMENT_INVALID', `不明な引数: ${argument}`);
    }
    const key = argument.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) options[key] = true;
    else {
      options[key] = next;
      index += 1;
    }
  }
  return { command, options };
}

function isMain(importMetaUrl) {
  const entry = process.argv[1];
  return Boolean(entry) && importMetaUrl === pathToFileURL(resolve(entry)).href;
}

async function main() {
  const { command, options } = parseCli(process.argv.slice(2));
  const company = process.env.SURF_COMPANY_ID === undefined ? undefined : process.env.SURF_COMPANY_ID;
  const common = (value, label) => {
    if (!value || value === true) {
      throw new BackupError('ARGUMENT_REQUIRED', `${label} を指定してください。`);
    }
    return value;
  };
  if (command === 'export') {
    const result = await exportAccessLedger({
      source: common(options.source, '--source'),
      out: common(options.out, '--out'),
      company,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'plan') {
    const result = await planAccessApply({
      data: common(options.data, '--data'),
      ledger: common(options.ledger, '--ledger'),
      actor: common(options.actor, '--actor'),
      company,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'apply') {
    const result = await applyAccessApply({
      data: common(options.data, '--data'),
      ledger: common(options.ledger, '--ledger'),
      actor: common(options.actor, '--actor'),
      confirm: common(options.confirm, '--confirm'),
      company,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'prune') {
    const result = await pruneAccessLedgers({
      dir: common(options.dir, '--dir'),
      days: options.days === undefined ? 30 : options.days,
      apply: options.apply === true,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  throw new BackupError('COMMAND_INVALID',
    '使い方: node local/restore-access.mjs export --source <data> --out <file> | plan --data <data> --ledger <file> --actor <id> | apply --data <data> --ledger <file> --actor <id> --confirm <sha256> | prune --dir <dir> [--days 30] [--apply]');
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    const code = error instanceof BackupError ? error.code : 'INTERNAL_ERROR';
    console.error(JSON.stringify({
      ok: false, code, message: error.message, details: error.details ?? null,
    }, null, 2));
    process.exitCode = 1;
  });
}

export { BackupError };
