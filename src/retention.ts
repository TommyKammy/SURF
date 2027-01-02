/**
 * Retention catalog, expiring-root queries and the daily retention scan.
 *
 * The catalog in TABLE_RETENTION covers every table in the company DB (and the
 * single-company development DB). Default retention days live only in
 * governance_retention_policies; company overrides arrive through
 * SURF_RETENTION (validated in local/company.mjs).
 *
 * This first issue counts expired business/audit/record data and deletes only
 * expired temporary data. It never deletes business, audit or record rows.
 */
import { forbidden, HttpError, invalid, json, jsonInput } from './http.js';
import {
  actorSource, activeActor, commit, committed, statement,
  type Context, type Value,
} from './store.js';
import {
  pendingRetentionFiles, processQueuedFiles, runBusinessDeletion,
} from './retention-delete.js';

import type { Company, RetentionConfig } from './company.js';

export { RETENTION_DELETE_LIMITS } from './retention-delete.js';
export { RETENTION_EDGES, WITHOUT_ROWID_KEYS } from './retention-graph.js';

export const DAY_MS = 86_400_000;
export const CLOCK_SKIP_DAYS = 35;
export const TEMPORARY_DELETE_LIMIT = 500;
const TEMPORARY_OVERDUE_MS = 7 * 24 * 60 * 60 * 1000;

export const RETENTION_KINDS = [
  'ticket', 'request', 'change', 'knowledge', 'asset', 'settings',
  'draft', 'user', 'audit', 'record', 'temporary',
] as const;
export type RetentionKind = typeof RETENTION_KINDS[number];
export type TableRetentionKind = RetentionKind | 'system' | 'current';

export const COMPANY_RETENTION_KINDS = [
  'ticket', 'request', 'change', 'knowledge', 'asset', 'settings',
  'draft', 'user', 'audit', 'record',
] as const;
export type CompanyRetentionKind = typeof COMPANY_RETENTION_KINDS[number];

export interface TableRetention {
  readonly kind: TableRetentionKind;
  readonly follow: string | null;
}

// Every table's retention kind and parent/start rule. Root tables carry the
// rule that starts their retention clock; child tables name their parent table
// or the polymorphic parent pair. system/current carry null.
export const TABLE_RETENTION: Readonly<Record<string, TableRetention>> = Object.freeze({
  absence_handovers: { kind: 'user', follow: 'agent_absences' },
  access_events: { kind: 'audit', follow: 'occurred_at' },
  agent_absences: { kind: 'user', follow: 'coalesce(cancelled_at, ends_at)。担当の返却が済むまで数えない' },
  article_drafts: { kind: 'draft', follow: 'updated_at' },
  article_reviews: { kind: 'draft', follow: 'article_drafts' },
  article_version_checks: { kind: 'knowledge', follow: 'article_versions' },
  article_versions: { kind: 'knowledge', follow: 'retention_ends（公開を終えた日）。公開中の版は数えない' },
  articles: { kind: 'current', follow: null },
  asset_contracts: { kind: 'asset', follow: 'expires_on の日の終わり（日本時間）' },
  asset_history: { kind: 'audit', follow: 'occurred_at' },
  asset_relations: { kind: 'asset', follow: 'assets' },
  asset_tickets: { kind: 'asset', follow: 'assets' },
  assets: { kind: 'asset', follow: 'retention_ends（廃棄にした日）' },
  assist_api_usage: { kind: 'record', follow: 'started_at' },
  assist_dialog_turns: { kind: 'ticket', follow: 'tickets' },
  assist_dialogs: { kind: 'ticket', follow: 'tickets' },
  assist_escalation_receipts: { kind: 'ticket', follow: 'tickets' },
  assist_escalations: { kind: 'ticket', follow: 'tickets' },
  assist_external_approvals: { kind: 'settings', follow: '次の版の created_at' },
  assist_knowledge_runs: { kind: 'ticket', follow: 'tickets' },
  assist_modes: { kind: 'settings', follow: '次の版の created_at' },
  assist_publication_clock: { kind: 'current', follow: null },
  assist_reply_evaluations: { kind: 'ticket', follow: 'tickets' },
  assist_reply_jobs: { kind: 'ticket', follow: 'tickets' },
  assist_reply_outcomes: { kind: 'ticket', follow: 'tickets' },
  assist_reply_policies: { kind: 'settings', follow: '次の版の created_at' },
  assist_reply_reviews: { kind: 'ticket', follow: 'tickets' },
  assist_routing_jobs: { kind: 'ticket', follow: 'tickets' },
  assist_routing_policies: { kind: 'settings', follow: '次の版の created_at' },
  assist_shadow_cases: { kind: 'ticket', follow: 'tickets' },
  assist_watch_cases: { kind: 'ticket', follow: 'tickets' },
  assist_watch_reviews: { kind: 'settings', follow: 'assist_watch_stops' },
  assist_watch_signals: { kind: 'ticket', follow: 'tickets' },
  assist_watch_stops: { kind: 'settings', follow: '次の版の stopped_at（未確認の停止と最新の停止は残す）' },
  attachments: { kind: 'ticket', follow: 'tickets/catalog_requests' },
  automation_cursors: { kind: 'system', follow: null },
  automation_draft: { kind: 'current', follow: null },
  automation_revisions: { kind: 'settings', follow: '次の版の published_at' },
  automation_run_results: { kind: 'ticket', follow: 'automation_runs' },
  automation_runs: { kind: 'ticket', follow: 'tickets' },
  automation_state: { kind: 'current', follow: null },
  catalog_approval_delegations: { kind: 'settings', follow: 'coalesce(cancelled_at, ends_at)' },
  catalog_approvals: { kind: 'request', follow: 'catalog_requests' },
  catalog_approver_handovers: { kind: 'request', follow: 'catalog_requests' },
  catalog_designer_drafts: { kind: 'draft', follow: 'updated_at' },
  catalog_items: { kind: 'current', follow: null },
  catalog_managers: { kind: 'user', follow: 'users' },
  catalog_owners: { kind: 'settings', follow: 'catalog_items' },
  catalog_request_steps: { kind: 'request', follow: 'catalog_requests' },
  catalog_requests: { kind: 'request', follow: '却下・取消の updated_at。承認済みはチケットと同じ' },
  catalog_revisions: { kind: 'settings', follow: '次の版の created_at' },
  catalog_submissions: { kind: 'request', follow: 'catalog_requests' },
  catalog_user_handovers: { kind: 'user', follow: 'occurred_at（承認経路が前任者を指す間は、最新の引き継ぎを残す）' },
  change_approvals: { kind: 'change', follow: 'changes' },
  change_assets: { kind: 'change', follow: 'changes' },
  change_backouts: { kind: 'change', follow: 'changes' },
  change_decisions: { kind: 'change', follow: 'changes' },
  change_results: { kind: 'change', follow: 'changes' },
  change_reviews: { kind: 'change', follow: 'changes' },
  change_revisions: { kind: 'change', follow: 'changes' },
  changes: { kind: 'change', follow: 'finished_at。却下・取消は updated_at' },
  chat_threads: { kind: 'record', follow: 'created_at（元のデータがある間は数えない）' },
  ci_change_activity: { kind: 'audit', follow: 'operations' },
  delivery_attempts: { kind: 'record', follow: 'delivery_messages' },
  delivery_destinations: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
  delivery_event_dispatches: { kind: 'record', follow: 'delivery_events' },
  delivery_events: { kind: 'record', follow: 'created_at（元のデータがある間は数えない）' },
  delivery_messages: { kind: 'record', follow: 'delivered_at か updated_at（配送が終わったもの。元のデータがある間は数えない）' },
  delivery_preferences: { kind: 'user', follow: 'users' },
  delivery_sink: { kind: 'record', follow: 'delivery_messages' },
  delivery_work_job_events: { kind: 'ticket', follow: 'delivery_work_jobs' },
  delivery_work_job_results: { kind: 'ticket', follow: 'delivery_work_jobs' },
  delivery_work_jobs: { kind: 'ticket', follow: 'tickets' },
  departments: { kind: 'current', follow: null },
  external_stops: { kind: 'settings', follow: '次の版の created_at' },
  feedback: { kind: 'knowledge', follow: 'article_versions' },
  fulfillment_templates: { kind: 'settings', follow: '次の版の created_at' },
  governance_access_events: { kind: 'audit', follow: 'occurred_at' },
  governance_auditor_grants: { kind: 'audit', follow: '取消日時または expires_at（古い付与の終わりの最大値。有効な付与は残す）' },
  governance_auditor_revocations: { kind: 'audit', follow: 'governance_auditor_grants' },
  governance_restore_checks: { kind: 'audit', follow: 'checked_at' },
  governance_retention_policies: { kind: 'current', follow: null },
  governance_review_completions: { kind: 'audit', follow: 'governance_reviews' },
  governance_review_decisions: { kind: 'audit', follow: 'governance_reviews' },
  governance_review_events: { kind: 'audit', follow: 'governance_reviews' },
  governance_review_subjects: { kind: 'audit', follow: 'governance_reviews' },
  governance_reviews: { kind: 'audit', follow: '完了・取消の日（completed_at / 取消 updated_at）。未完了は数えない' },
  inbox_reads: { kind: 'record', follow: 'read_at（元のデータがある間は数えない）' },
  integration_ai_preferences: { kind: 'user', follow: 'users' },
  integration_ai_queries: { kind: 'record', follow: 'created_at' },
  integration_conflicts: { kind: 'record', follow: 'resolved_at（解決したものだけ）' },
  integration_connections: { kind: 'current', follow: null },
  integration_external_ids: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
  integration_idp_assertions: { kind: 'temporary', follow: 'expires_at' },
  integration_idp_sessions: { kind: 'temporary', follow: 'expires_at' },
  integration_inbound_messages: { kind: 'ticket', follow: 'tickets/catalog_requests（どれもない受信は created_at）' },
  integration_job_events: { kind: 'record', follow: 'integration_jobs' },
  integration_jobs: { kind: 'record', follow: 'updated_at（成功・失敗で終わったものだけ）' },
  integration_sync_runs: { kind: 'record', follow: 'finished_at' },
  integration_test_runs: { kind: 'record', follow: 'finished_at' },
  local_migrations: { kind: 'system', follow: null },
  local_sessions: { kind: 'temporary', follow: 'expires_at' },
  memberships: { kind: 'user', follow: 'users' },
  monthly_reports: { kind: 'draft', follow: 'generated_at' },
  oncall_rotations: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
  operation_notes: { kind: 'audit', follow: 'operations' },
  operations: { kind: 'audit', follow: 'occurred_at（残っている業務データが参照する間は数えない）' },
  outage_tickets: { kind: 'change', follow: 'outages' },
  outage_updates: { kind: 'change', follow: 'outages' },
  outages: { kind: 'change', follow: 'resolved_at' },
  policy_auto_jobs: { kind: 'ticket', follow: 'tickets' },
  policy_auto_outcomes: { kind: 'ticket', follow: 'tickets' },
  policy_clauses: { kind: 'knowledge', follow: 'policy_versions' },
  policy_corrections: { kind: 'knowledge', follow: 'replies' },
  policy_decisions: { kind: 'knowledge', follow: 'policy_versions' },
  policy_impact_drafts: { kind: 'draft', follow: 'article_drafts' },
  policy_reply_grants: { kind: 'knowledge', follow: 'policy_versions' },
  policy_reply_stops: { kind: 'knowledge', follow: 'article_versions' },
  policy_review_events: { kind: 'knowledge', follow: 'policy_versions' },
  policy_review_reads: { kind: 'record', follow: 'read_at（規程の版がある間は数えない）' },
  policy_versions: { kind: 'knowledge', follow: '取り下げ・却下の日、適用期限の終わり、次の承認版の適用開始のうち早い日' },
  policy_withdrawals: { kind: 'knowledge', follow: 'policy_versions' },
  replies: { kind: 'ticket', follow: 'tickets' },
  reply_template_uses: { kind: 'ticket', follow: 'tickets' },
  reply_templates: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
  report_mailings: { kind: 'record', follow: 'sent_at（月次レポートがある間は数えない）' },
  report_recipients: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
  restore_reports: { kind: 'audit', follow: 'generated_at' },
  retention_checks: { kind: 'system', follow: null },
  retention_ends: { kind: 'system', follow: null },
  retention_erased: { kind: 'system', follow: null },
  retention_expired: { kind: 'system', follow: null },
  retention_files: { kind: 'system', follow: null },
  retention_state: { kind: 'system', follow: null },
  saas_license_assignments: { kind: 'asset', follow: 'saas_licenses' },
  saas_licenses: { kind: 'asset', follow: 'retention_ends（無効にした日）' },
  sla_calendar_revisions: { kind: 'settings', follow: '次の版の created_at' },
  sla_calendar_state: { kind: 'current', follow: null },
  sla_category_routes: { kind: 'current', follow: null },
  sla_policies: { kind: 'current', follow: null },
  support_groups: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
  support_proposal_events: { kind: 'ticket', follow: 'tickets' },
  support_proposal_runs: { kind: 'ticket', follow: 'tickets' },
  support_proposal_templates: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
  surf_app_contacts: { kind: 'current', follow: null },
  surf_case_admissions: { kind: 'audit', follow: 'occurred_at' },
  surf_case_links: { kind: 'ticket', follow: 'tickets/catalog_requests' },
  surf_case_reads: { kind: 'audit', follow: 'occurred_at' },
  surf_case_viewers: { kind: 'temporary', follow: 'expires_at' },
  surf_catalog_owner_policy: { kind: 'current', follow: null },
  surf_certificates: { kind: 'asset', follow: 'assets' },
  surf_channel_messages: { kind: 'ticket', follow: 'tickets' },
  surf_company: { kind: 'system', follow: null },
  surf_contract_attempts: { kind: 'ticket', follow: 'surf_contract_jobs' },
  surf_contract_bindings: { kind: 'ticket', follow: 'surf_contract_jobs' },
  surf_contract_jobs: { kind: 'ticket', follow: 'tickets' },
  surf_contract_locks: { kind: 'temporary', follow: 'expires_at' },
  surf_contract_order: { kind: 'system', follow: null },
  surf_count_items: { kind: 'asset', follow: 'surf_counts' },
  surf_count_mail: { kind: 'record', follow: 'sent（棚卸しの対象がある間は数えない）' },
  surf_counts: { kind: 'asset', follow: 'closed（終わった棚卸しだけ）' },
  surf_device_attempts: { kind: 'ticket', follow: 'surf_device_jobs' },
  surf_device_jobs: { kind: 'ticket', follow: 'tickets' },
  surf_df_drafts: { kind: 'settings', follow: 'retention_ends（無効にした日。無効のまま編集した時は最後の編集日）' },
  surf_df_jobs: { kind: 'ticket', follow: 'tickets' },
  surf_df_publications: { kind: 'settings', follow: '次の版を公開した操作の日時' },
  surf_draft_access: { kind: 'audit', follow: 'occurred_at' },
  surf_draft_operations: { kind: 'draft', follow: 'surf_request_drafts' },
  surf_draft_payloads: { kind: 'temporary', follow: 'surf_request_drafts の expires_at' },
  surf_entra_bindings: { kind: 'user', follow: 'users' },
  surf_entra_runs: { kind: 'record', follow: 'applied_at' },
  surf_equipment: { kind: 'asset', follow: 'assets' },
  surf_expiry_mail: { kind: 'record', follow: 'sent_at（契約がある間は数えない）' },
  surf_external_targets: { kind: 'audit', follow: 'occurred_at' },
  surf_followups: { kind: 'ticket', follow: 'tickets' },
  surf_fulfillment_pins: { kind: 'request', follow: 'catalog_requests' },
  surf_incident_proposals: { kind: 'draft', follow: 'updated_at（判断が済んだものだけ）' },
  surf_incidents: { kind: 'ticket', follow: 'tickets' },
  surf_inspections: { kind: 'asset', follow: 'surf_count_items' },
  surf_intune_results: { kind: 'asset', follow: 'surf_intune_runs' },
  surf_intune_runs: { kind: 'record', follow: 'collected（最新の照合は残す）' },
  surf_ledger_exports: { kind: 'system', follow: null },
  surf_loan_moves: { kind: 'asset', follow: 'surf_loans' },
  surf_loans: { kind: 'asset', follow: 'tickets' },
  surf_mail_decisions: { kind: 'record', follow: 'delivery_messages' },
  surf_manager_queue: { kind: 'request', follow: 'catalog_requests' },
  surf_mock_accounts: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
  surf_mock_apps: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
  surf_mock_deployments: { kind: 'current', follow: null },
  surf_mock_devices: { kind: 'current', follow: null },
  surf_moves: { kind: 'asset', follow: 'assets' },
  surf_notice_templates: { kind: 'current', follow: null },
  surf_oidc_sessions: { kind: 'temporary', follow: 'local_sessions' },
  surf_oidc_states: { kind: 'temporary', follow: 'expires_at' },
  surf_owner_resets: { kind: 'request', follow: 'catalog_requests' },
  surf_proposal_access: { kind: 'audit', follow: 'occurred_at' },
  surf_proposal_operations: { kind: 'draft', follow: 'surf_incident_proposals' },
  surf_proposal_payloads: { kind: 'draft', follow: 'surf_incident_proposals' },
  surf_proposal_reviews: { kind: 'draft', follow: 'surf_incident_proposals' },
  surf_reply_policy: { kind: 'current', follow: null },
  surf_report_reads: { kind: 'audit', follow: 'occurred_at' },
  surf_report_recovery: { kind: 'draft', follow: 'monthly_reports' },
  surf_request_drafts: { kind: 'draft', follow: 'updated_at' },
  surf_request_read_holds: { kind: 'request', follow: 'catalog_requests' },
  surf_request_read_releases: { kind: 'request', follow: 'catalog_requests' },
  surf_restore_pending: { kind: 'system', follow: null },
  surf_routing_resets: { kind: 'request', follow: 'catalog_requests' },
  surf_scheduled_runs: { kind: 'system', follow: null },
  surf_scim_gates: { kind: 'system', follow: null },
  surf_scim_group_members: { kind: 'current', follow: null },
  surf_scim_groups: { kind: 'current', follow: null },
  surf_scim_requests: { kind: 'temporary', follow: 'occurred_at から60秒' },
  surf_scim_users: { kind: 'user', follow: 'users' },
  surf_substitutes: { kind: 'asset', follow: 'assets' },
  surf_ticket_links: { kind: 'ticket', follow: 'tickets' },
  ticket_assist_reviews: { kind: 'ticket', follow: 'tickets' },
  ticket_assist_runs: { kind: 'ticket', follow: 'tickets' },
  ticket_intakes: { kind: 'ticket', follow: 'tickets' },
  ticket_label_links: { kind: 'ticket', follow: 'tickets' },
  ticket_labels: { kind: 'settings', follow: 'created_at（使われていないものだけ）' },
  ticket_merge_relations: { kind: 'ticket', follow: 'tickets' },
  ticket_merges: { kind: 'ticket', follow: 'tickets' },
  ticket_schedule_runs: { kind: 'settings', follow: 'ticket_schedules' },
  ticket_schedules: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
  ticket_sla: { kind: 'ticket', follow: 'tickets' },
  ticket_sla_alerts: { kind: 'ticket', follow: 'tickets' },
  ticket_sla_due: { kind: 'ticket', follow: 'tickets' },
  ticket_sla_events: { kind: 'ticket', follow: 'tickets' },
  ticket_sla_pauses: { kind: 'ticket', follow: 'tickets' },
  ticket_sla_scan_cursors: { kind: 'system', follow: null },
  ticket_support_proposals: { kind: 'ticket', follow: 'tickets' },
  ticket_surveys: { kind: 'ticket', follow: 'tickets' },
  ticket_tasks: { kind: 'ticket', follow: 'tickets' },
  tickets: { kind: 'ticket', follow: 'resolved_at（親子・統合でつながる全部が終わった、最も遅い日）' },
  users: { kind: 'user', follow: 'retention_ends（無効にした日。復帰で消える）' },
});

export const START_RULES: Readonly<Record<RetentionKind, string>> = Object.freeze({
  ticket: '解決した日。再開したら数え直す',
  request: '却下・取消の日、または作業（申請のチケット）が完了した日',
  change: '完了・中止・解決の日',
  knowledge: '公開・適用を終えた日。古い版は次の版に替わった日',
  asset: '廃棄・解約・無効の日',
  settings: '次の版に替わった日、または無効にした日',
  draft: '最後に更新した日、または確定した日',
  user: '無効にした日。復帰したら数え直す',
  audit: '記録した日',
  record: '記録した日（元のチケットなどがある間は一緒に残す）',
  temporary: '期限が切れた時',
});

export interface RetentionPolicyRow {
  id: string;
  label: string;
  retention_days: number;
  disposition: string;
  tables_json: string;
  basis: string;
  legal_status: string;
}

export function effectiveRetentionPolicy(
  row: RetentionPolicyRow, company?: Company,
): { defaultDays: number; configuredDays: number | null; days: number; source: 'default' | 'company' } {
  const defaultDays = Number(row.retention_days);
  const configured = row.id !== 'temporary'
    ? company?.retention?.days?.[row.id as CompanyRetentionKind]
    : undefined;
  const configuredDays = configured === undefined ? null : configured;
  return {
    defaultDays,
    configuredDays,
    days: configuredDays ?? defaultDays,
    source: configuredDays === null ? 'default' : 'company',
  };
}

interface SqlPart { sql: string; args: Value[]; tables?: string[] }
export interface RetentionQuery { sql: string; args: Value[] }
export interface ExpiredRoot {
  table: string;
  id: string;
  ended_at: string;
  row_key?: string;
}

function isoOf(value: string | number | Date) {
  const ms = value instanceof Date ? value.getTime()
    : typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ms)) throw new Error('Invalid retention cutoff');
  return new Date(ms).toISOString();
}

function jstDateStart(dateExpr: string) {
  return `strftime('%Y-%m-%dT%H:%M:%fZ',${dateExpr} || 'T00:00:00','-9 hours')`;
}

function jstDateEnd(dateExpr: string) {
  return `strftime('%Y-%m-%dT%H:%M:%fZ',${dateExpr} || 'T00:00:00','+1 day','-9 hours')`;
}

function countFromParts(parts: SqlPart[], alias = 'n'): RetentionQuery {
  if (!parts.length) return { sql: `SELECT 0 AS ${alias}`, args: [] };
  const terms = parts.map((part) => `(SELECT count(*) FROM (${part.sql}))`);
  return {
    sql: `SELECT (${terms.join(' + ')}) AS ${alias}`,
    args: parts.flatMap((part) => part.args),
  };
}

function ticketCtes() {
  return `WITH RECURSIVE
    edges(a,b) AS (
      SELECT id,parent_ticket_id FROM tickets WHERE parent_ticket_id IS NOT NULL
      UNION
      SELECT id,merged_into_id FROM tickets WHERE merged_into_id IS NOT NULL
    ),
    undirected(a,b) AS (
      SELECT a,b FROM edges UNION SELECT b,a FROM edges
    ),
    reach(root,node) AS (
      SELECT id,id FROM tickets
      UNION
      SELECT r.root,e.b FROM reach r JOIN undirected e ON e.a=r.node
    ),
    component_ok(root) AS (
      SELECT r.root FROM reach r JOIN tickets t ON t.id=r.node
      GROUP BY r.root
      HAVING sum(CASE WHEN t.status IN ('resolved','closed') THEN 0 ELSE 1 END)=0
    ),
    ticket_ends(root,ended_at) AS (
      SELECT r.root,max(COALESCE(t.resolved_at,t.updated_at))
      FROM reach r JOIN tickets t ON t.id=r.node
      JOIN component_ok ok ON ok.root=r.root
      WHERE t.status IN ('resolved','closed')
      GROUP BY r.root
    )`;
}

function versionedPart(table: string, options: {
  timeColumn: string;
  keyColumn?: string;
  idExpr?: string;
  partition?: readonly string[];
  keep?: readonly string[];
}): SqlPart {
  const keyColumn = options.keyColumn ?? 'version';
  const idExpr = options.idExpr ?? `CAST(v.${keyColumn} AS TEXT)`;
  const partition = options.partition ?? [];
  const same = (left: string, right: string) => partition.length
    ? partition.map((column) => `${left}.${column} IS ${right}.${column}`).join(' AND ') + ' AND '
    : '';
  return {
    sql: `SELECT '${table}' AS table_name, e.id AS id, e.ended_at AS ended_at,
        e.row_key AS row_key FROM (
      SELECT ${idExpr} AS id,
        (SELECT n.${options.timeColumn} FROM ${table} n
          WHERE ${same('n', 'v')}n.${keyColumn}=(SELECT min(x.${keyColumn}) FROM ${table} x
            WHERE ${same('x', 'v')}x.${keyColumn}>v.${keyColumn})) AS ended_at,
        CAST(v.rowid AS TEXT) AS row_key
      FROM ${table} v${options.keep?.length ? ' WHERE NOT (' + options.keep.join(' OR ') + ')' : ''}
    ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    args: [],
    tables: [table],
  };
}

function activePart(table: string, idExpr: string, targetExpr: string, inactive: string): SqlPart {
  return {
    sql: `SELECT '${table}' AS table_name, e.id AS id, e.ended_at AS ended_at,
        e.row_key AS row_key FROM (
      SELECT ${idExpr} AS id, re.ended_at AS ended_at, CAST(t.rowid AS TEXT) AS row_key
      FROM ${table} t JOIN retention_ends re
        ON re.table_name='${table}' AND re.target_id=${targetExpr}
      WHERE ${inactive}
    ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    args: [],
    tables: [table],
  };
}

function timePart(table: string, timeColumn: string, idExpr = 'id'): SqlPart {
  return {
    sql: `SELECT '${table}' AS table_name, ${idExpr} AS id, t.${timeColumn} AS ended_at,
        CAST(t.rowid AS TEXT) AS row_key
      FROM ${table} t WHERE t.${timeColumn} <= ?`,
    args: [],
    tables: [table],
  };
}

function secondsPart(table: string, timeColumn: string, idExpr = 'id'): SqlPart {
  return {
    sql: `SELECT '${table}' AS table_name, ${idExpr} AS id,
        strftime('%Y-%m-%dT%H:%M:%fZ',${timeColumn},'unixepoch') AS ended_at,
        CAST(t.rowid AS TEXT) AS row_key
      FROM ${table} t WHERE ${timeColumn} * 1000 <= ?`,
    args: [],
    tables: [table],
  };
}

// Tables whose rows reference operations(event_id). Operations referenced by
// remaining non-audit business data are not counted as expired.
export const OPERATION_REFERENCES: ReadonlyArray<readonly [string, string]> = [
  ['absence_handovers', 'moved_event_id'], ['absence_handovers', 'returned_event_id'],
  ['agent_absences', 'event_id'], ['agent_absences', 'cancel_event_id'],
  ['article_reviews', 'event_id'], ['asset_history', 'event_id'],
  ['assist_dialog_turns', 'event_id'],
  ['assist_escalation_receipts', 'event_id'], ['assist_escalations', 'followup_event'],
  ['assist_external_approvals', 'event_id'], ['assist_knowledge_runs', 'event_id'],
  ['assist_modes', 'event_id'], ['assist_reply_evaluations', 'event_id'], ['external_stops', 'event_id'],
  ['assist_reply_outcomes', 'event_id'], ['assist_reply_policies', 'event_id'],
  ['assist_reply_reviews', 'event_id'], ['assist_routing_policies', 'event_id'],
  ['assist_shadow_cases', 'human_event'], ['assist_watch_reviews', 'event_id'],
  ['assist_watch_signals', 'event_id'], ['automation_runs', 'event_id'],
  ['catalog_approval_delegations', 'event_id'], ['catalog_approval_delegations', 'cancel_event_id'],
  ['catalog_approvals', 'event_id'], ['catalog_request_steps', 'event_id'],
  ['change_approvals', 'requested_event_id'], ['change_backouts', 'event_id'],
  ['change_decisions', 'event_id'], ['change_results', 'event_id'],
  ['change_reviews', 'event_id'], ['change_revisions', 'event_id'],
  ['changes', 'created_event_id'], ['ci_change_activity', 'event_id'],
  ['delivery_work_job_results', 'event_id'],
  ['governance_auditor_grants', 'event_id'], ['governance_auditor_revocations', 'event_id'],
  ['governance_restore_checks', 'event_id'], ['governance_review_completions', 'event_id'],
  ['governance_review_decisions', 'event_id'], ['governance_review_events', 'event_id'],
  ['governance_review_subjects', 'event_id'], ['governance_reviews', 'completed_event_id'],
  ['governance_reviews', 'created_event_id'], ['integration_sync_runs', 'event_id'],
  ['integration_test_runs', 'event_id'], ['operation_notes', 'event_id'],
  ['policy_auto_outcomes', 'event_id'], ['policy_corrections', 'event_id'],
  ['policy_impact_drafts', 'event_id'], ['policy_reply_grants', 'event_id'],
  ['policy_review_events', 'event_id'], ['support_proposal_runs', 'event_id'],
  ['ticket_assist_reviews', 'event_id'], ['ticket_assist_runs', 'id'],
  ['ticket_merge_relations', 'event_id'], ['ticket_merges', 'event_id'],
  ['surf_certificates', 'event_id'], ['surf_channel_messages', 'event_id'],
  ['surf_contract_attempts', 'event_id'], ['surf_count_items', 'last_event'],
  ['surf_count_mail', 'event_id'], ['surf_counts', 'created_by'], ['surf_counts', 'closed_by'],
  ['surf_device_attempts', 'event_id'], ['surf_device_jobs', 'last_event'],
  ['surf_df_jobs', 'operation'], ['surf_df_publications', 'operation'],
  ['surf_entra_runs', 'event_id'], ['surf_expiry_mail', 'event_id'],
  ['surf_followups', 'operation'], ['surf_incident_proposals', 'decision_event'],
  ['surf_intune_runs', 'event_id'],
  ['surf_inspections', 'event_id'], ['surf_intune_results', 'event_id'],
  ['surf_loan_moves', 'event_id'], ['surf_loans', 'last_event'],
  ['surf_mail_decisions', 'event_id'],
  ['surf_manager_queue', 'submit_event'], ['surf_manager_queue', 'finish_event'],
  ['surf_moves', 'decision'], ['surf_proposal_reviews', 'id'],
  ['surf_request_drafts', 'decision_event'], ['surf_request_drafts', 'review_id'],
  ['surf_request_read_releases', 'event_id'], ['surf_routing_resets', 'sync_event'],
  ['surf_substitutes', 'issued'], ['surf_substitutes', 'returned'],
  ['surf_ticket_links', 'event_id'],
];

// Operation references that are not declared foreign keys.
export const EXTRA_OPERATION_REFERENCES: ReadonlyArray<readonly [string, string]> = [
  ['automation_revisions', 'event_id'],
  ['delivery_work_jobs', 'result_event_id'],
  ['monthly_reports', 'event_id'],
  ['ticket_schedule_runs', 'event_id'],
  ['ticket_surveys', 'event_id'],
];

type ReferencedTable = 'users' | 'support_groups' | 'ticket_labels';

// Ids kept in JSON or in columns without a foreign key. Every text value of the
// JSON counts, so a new field cannot be missed; at worst a row stays longer.
const SETTING_REFERENCES: ReadonlyArray<{
  table: string; column: string; json?: true; parents: readonly ReferencedTable[];
}> = [
  { table: 'automation_draft', column: 'rules', json: true, parents: ['users', 'support_groups', 'ticket_labels'] },
  { table: 'automation_revisions', column: 'rules', json: true, parents: ['users', 'support_groups', 'ticket_labels'] },
  { table: 'automation_run_results', column: 'group_id', parents: ['support_groups'] },
  { table: 'automation_run_results', column: 'assignee_id', parents: ['users'] },
  { table: 'assist_routing_policies', column: 'routes', json: true, parents: ['support_groups'] },
  { table: 'catalog_designer_drafts', column: 'workflow_json', json: true, parents: ['users', 'support_groups'] },
  { table: 'catalog_requests', column: 'route_json', json: true, parents: ['users', 'support_groups'] },
  { table: 'catalog_revisions', column: 'workflow_json', json: true, parents: ['users', 'support_groups'] },
  { table: 'fulfillment_templates', column: 'template_json', json: true, parents: ['users', 'support_groups'] },
  { table: 'oncall_rotations', column: 'member_ids', json: true, parents: ['users'] },
  { table: 'surf_catalog_owner_policy', column: 'owners', json: true, parents: ['users'] },
  { table: 'surf_df_drafts', column: 'draft', json: true, parents: ['users', 'support_groups'] },
  { table: 'surf_df_jobs', column: 'group_id', parents: ['support_groups'] },
  { table: 'surf_df_jobs', column: 'requester', parents: ['users'] },
  { table: 'surf_df_publications', column: 'definition', json: true, parents: ['users', 'support_groups'] },
  { table: 'surf_intune_results', column: 'holder', parents: ['users'] },
  { table: 'surf_reply_policy', column: 'approvers', json: true, parents: ['users'] },
];

/** SQL condition: no remaining row names the id. One condition per source, as D1 limits compound SELECTs. */
export function notNamedInSettings(parent: ReferencedTable, id: string, tables: ReadonlySet<string> | undefined) {
  return balancedJoin(SETTING_REFERENCES
    .filter((ref) => ref.parents.includes(parent) && (tables ? tables.has(ref.table) : !ref.table.startsWith('surf_')))
    .map((ref) => `${id} NOT IN (${ref.json
      ? `SELECT j.atom FROM ${ref.table} s, json_tree(s.${ref.column}) j WHERE j.type='text'`
      : `SELECT s.${ref.column} FROM ${ref.table} s WHERE s.${ref.column} IS NOT NULL`})`), 'AND');
}

const COMPANY_OPTIONAL_TABLES = new Set([
  'surf_certificates', 'surf_channel_messages', 'surf_contract_attempts',
  'surf_count_items', 'surf_counts', 'surf_device_attempts', 'surf_device_jobs',
  'surf_df_jobs', 'surf_df_publications', 'surf_followups', 'surf_incident_proposals',
  'surf_inspections', 'surf_intune_results', 'surf_loan_moves', 'surf_loans',
  'surf_manager_queue', 'surf_moves', 'surf_proposal_reviews', 'surf_request_drafts',
  'surf_request_read_releases', 'surf_routing_resets', 'surf_substitutes',
  'surf_ticket_links',
]);

function balancedJoin(parts: string[], operator: string): string {
  let current = [...parts];
  while (current.length > 1) {
    const next: string[] = [];
    for (let index = 0; index < current.length; index += 2) {
      if (index + 1 < current.length) next.push(`(${current[index]} ${operator} ${current[index + 1]})`);
      else next.push(current[index]);
    }
    current = next;
  }
  return current[0] ?? '';
}

function operationReferenceExclusions(tables: ReadonlySet<string> | undefined) {
  const clauses: string[] = [];
  for (const [table, column] of [...OPERATION_REFERENCES, ...EXTRA_OPERATION_REFERENCES]) {
    if (tables && !tables.has(table)) continue;
    if (!tables && COMPANY_OPTIONAL_TABLES.has(table)) continue;
    const kind = TABLE_RETENTION[table]?.kind;
    if (!kind || ['audit', 'temporary', 'system', 'current'].includes(kind)) continue;
    clauses.push(`NOT EXISTS (SELECT 1 FROM ${table} ref WHERE ref.${column}=o.event_id)`);
  }
  // Who submitted a request, how a ticket was received and whether an asset used
  // to be a device are read from these operations by target, and decide what is
  // allowed. They stay as long as the row they are about.
  clauses.push(`NOT (o.action='ticket.create' AND EXISTS (SELECT 1 FROM tickets ref WHERE ref.id=o.target_id))`);
  clauses.push(`NOT (o.action='catalog.submit' AND (EXISTS (SELECT 1 FROM catalog_requests ref WHERE ref.id=o.target_id)
    ${tables?.has('surf_manager_queue') ? 'OR EXISTS (SELECT 1 FROM surf_manager_queue ref WHERE ref.id=o.target_id)' : ''}))`);
  clauses.push(`NOT (o.action='asset.update' AND json_extract(o.detail,'$.changes.category.from') IS 'device'
    AND EXISTS (SELECT 1 FROM assets ref WHERE ref.id=o.target_id))`);
  return ' AND ' + balancedJoin(clauses, 'AND');
}

function temporaryRootParts(cutoffMs: number, tables: ReadonlySet<string> | undefined): SqlPart[] {
  const parts: SqlPart[] = [];
  parts.push({
    sql: `SELECT 'local_sessions' AS table_name, token AS id,
        strftime('%Y-%m-%dT%H:%M:%fZ',expires_at,'unixepoch') AS ended_at
      FROM local_sessions WHERE expires_at * 1000 <= ?`,
    args: [cutoffMs],
  });
  if (!tables || tables.has('integration_idp_assertions')) {
    parts.push({
      sql: `SELECT 'integration_idp_assertions' AS table_name, a.id AS id,
          strftime('%Y-%m-%dT%H:%M:%fZ',a.expires_at,'unixepoch') AS ended_at
        FROM integration_idp_assertions a
        WHERE a.expires_at * 1000 <= ?
          AND NOT EXISTS (SELECT 1 FROM integration_idp_sessions s
            WHERE s.assertion_id=a.id AND s.expires_at * 1000 > ?)`,
      args: [cutoffMs, cutoffMs],
    });
  }
  if (!tables || tables.has('integration_idp_sessions')) {
    parts.push({
      sql: `SELECT 'integration_idp_sessions' AS table_name, token_hash AS id,
          strftime('%Y-%m-%dT%H:%M:%fZ',expires_at,'unixepoch') AS ended_at
        FROM integration_idp_sessions WHERE expires_at * 1000 <= ?`,
      args: [cutoffMs],
    });
  }
  if (tables?.has('surf_oidc_sessions')) {
    parts.push({
      sql: `SELECT 'surf_oidc_sessions' AS table_name, s.token AS id,
          strftime('%Y-%m-%dT%H:%M:%fZ',l.expires_at,'unixepoch') AS ended_at
        FROM surf_oidc_sessions s JOIN local_sessions l ON l.token=s.token
        WHERE l.expires_at * 1000 <= ?`,
      args: [cutoffMs],
    });
  }
  if (tables?.has('surf_oidc_states')) {
    parts.push({
      sql: `SELECT 'surf_oidc_states' AS table_name, state_hash AS id,
          strftime('%Y-%m-%dT%H:%M:%fZ',expires_at,'unixepoch') AS ended_at
        FROM surf_oidc_states WHERE expires_at * 1000 <= ?`,
      args: [cutoffMs],
    });
  }
  if (tables?.has('surf_scim_requests')) {
    parts.push({
      sql: `SELECT 'surf_scim_requests' AS table_name, id AS id,
          strftime('%Y-%m-%dT%H:%M:%fZ',occurred_at/1000.0,'unixepoch') AS ended_at
        FROM surf_scim_requests WHERE occurred_at <= ?`,
      args: [cutoffMs - 60_000],
    });
  }
  if (tables?.has('surf_contract_locks')) {
    parts.push({
      sql: `SELECT 'surf_contract_locks' AS table_name, external_id AS id,
          strftime('%Y-%m-%dT%H:%M:%fZ',expires_at/1000.0,'unixepoch') AS ended_at
        FROM surf_contract_locks WHERE expires_at <= ?`,
      args: [cutoffMs],
    });
  }
  if (tables?.has('surf_draft_payloads') && tables?.has('surf_request_drafts')) {
    parts.push({
      sql: `SELECT 'surf_draft_payloads' AS table_name, p.draft_id AS id,
          strftime('%Y-%m-%dT%H:%M:%fZ',d.expires_at/1000.0,'unixepoch') AS ended_at
        FROM surf_draft_payloads p JOIN surf_request_drafts d ON d.id=p.draft_id
        WHERE d.expires_at <= ?`,
      args: [cutoffMs],
    });
  }
  if (tables?.has('surf_case_viewers')) {
    parts.push({
      sql: `SELECT 'surf_case_viewers' AS table_name, client_id AS id,
          strftime('%Y-%m-%dT%H:%M:%fZ',expires_at/1000.0,'unixepoch') AS ended_at
        FROM surf_case_viewers
        WHERE expires_at <= ?
          OR session_hash IN (SELECT token FROM local_sessions WHERE expires_at * 1000 <= ?)`,
      args: [cutoffMs, cutoffMs],
    });
  }
  return parts;
}

export function rootParts(
  kind: RetentionKind, cutoff: string,
  options: {
    tables?: ReadonlySet<string>;
    retainedPolicyVersionIds?: readonly string[];
  } = {},
): SqlPart[] {
  const tables = options.tables;
  const cutoffIso = isoOf(cutoff);
  const cutoffMs = Date.parse(cutoffIso);
  const raw: SqlPart[] = [];
  const add = (part: { sql: string; tables?: string[]; args?: Value[] }, args: Value[] = [cutoffIso]) =>
    raw.push({ sql: part.sql, args, ...(part.tables ? { tables: part.tables } : {}) });
  const addMs = (part: { sql: string; tables?: string[]; args?: Value[] }, args: Value[] = [cutoffMs]) =>
    raw.push({ sql: part.sql, args, ...(part.tables ? { tables: part.tables } : {}) });
  const articleEndsCte = `WITH version_ends AS (
    SELECT av.article_id, av.version, av.rowid AS rk, a.published_version, a.current_version,
      CASE WHEN a.published_version IS NULL THEN
             CASE WHEN re.ended_at IS NULL THEN av.created_at
                  WHEN re.ended_at < av.created_at THEN av.created_at
                  ELSE re.ended_at END
           ELSE re.ended_at END AS ended_at
    FROM article_versions av
    JOIN articles a ON a.id=av.article_id
    LEFT JOIN retention_ends re ON re.table_name='article_versions'
      AND re.target_id=av.article_id || ':' || av.version
  )`;

  if (kind === 'ticket') {
    add({
      tables: ['tickets'],
      sql: `${ticketCtes()}
        SELECT 'tickets' AS table_name, t.id AS id, te.ended_at AS ended_at,
          CAST(t.rowid AS TEXT) AS row_key
        FROM tickets t JOIN ticket_ends te ON te.root=t.id
        WHERE te.ended_at IS NOT NULL AND te.ended_at <= ?`,
    });
    // Received messages that led to no ticket, reply or request. A question
    // whose suggestions have an outcome goes with that outcome.
    add({
      tables: ['integration_inbound_messages'],
      sql: `SELECT 'integration_inbound_messages' AS table_name, m.id AS id, m.created_at AS ended_at,
          CAST(m.rowid AS TEXT) AS row_key
        FROM integration_inbound_messages m
        WHERE m.ticket_id IS NULL AND m.reply_id IS NULL AND m.catalog_request_id IS NULL AND m.created_at <= ?
          AND NOT (m.status='suggested' AND EXISTS (SELECT 1 FROM integration_inbound_messages o
            WHERE o.source=m.source AND o.in_reply_to=m.id AND o.kind='action'
              AND o.status IN ('ticket_created','deflected')))`,
    });
  } else if (kind === 'request') {
    raw.push({
      tables: ['catalog_requests'],
      sql: `${ticketCtes()}
        SELECT 'catalog_requests' AS table_name, r.id AS id,
          CASE WHEN r.state IN ('rejected','cancelled') THEN r.updated_at ELSE te.ended_at END AS ended_at,
          CAST(r.rowid AS TEXT) AS row_key
        FROM catalog_requests r LEFT JOIN ticket_ends te ON te.root=r.ticket_id
        WHERE ((r.state IN ('rejected','cancelled') AND r.updated_at <= ?)
          OR (r.state='approved' AND te.ended_at IS NOT NULL AND te.ended_at <= ?))`,
      args: [cutoffIso, cutoffIso],
    });
    // A request cancelled before it got a manager exists only in this queue.
    if (tables?.has('surf_manager_queue')) {
      add({
        tables: ['surf_manager_queue'],
        sql: `SELECT 'surf_manager_queue' AS table_name, q.id AS id, q.updated_at AS ended_at,
            CAST(q.rowid AS TEXT) AS row_key
          FROM surf_manager_queue q WHERE q.state='cancelled' AND q.updated_at <= ?
            AND NOT EXISTS (SELECT 1 FROM catalog_requests r WHERE r.id=q.id)`,
      });
    }
  } else if (kind === 'change') {
    add({
      tables: ['changes'],
      sql: `SELECT 'changes' AS table_name, e.id AS id, e.ended_at AS ended_at,
          CAST(e.rk AS TEXT) AS row_key FROM (
        SELECT id, rowid AS rk,
          CASE WHEN state IN ('completed','failed','rolled_back','reviewed')
            THEN finished_at ELSE updated_at END AS ended_at
        FROM changes WHERE state IN ('completed','failed','rolled_back','reviewed','cancelled','rejected')
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    add({
      tables: ['outages'],
      sql: `SELECT 'outages' AS table_name, id AS id, resolved_at AS ended_at,
          CAST(rowid AS TEXT) AS row_key
        FROM outages WHERE status='resolved' AND resolved_at IS NOT NULL AND resolved_at <= ?`,
    });
  } else if (kind === 'knowledge') {
    add({
      tables: ['article_versions'],
      sql: `${articleEndsCte}
        SELECT 'article_versions' AS table_name,
          e.article_id || ':' || e.version AS id,
          e.ended_at AS ended_at,
          CAST(e.rk AS TEXT) AS row_key
        FROM version_ends e
        WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?
          AND e.version IS NOT e.published_version
          AND (e.version IS NOT e.current_version OR (
            e.published_version IS NULL
            AND NOT EXISTS (SELECT 1 FROM version_ends x
              WHERE x.article_id=e.article_id AND x.ended_at > ?)
          ))`,
    }, [cutoffIso, cutoffIso]);
    add({
      tables: ['articles'],
      sql: `${articleEndsCte}
        SELECT 'articles' AS table_name, a.id AS id, max(e.ended_at) AS ended_at,
          CAST(a.rowid AS TEXT) AS row_key
        FROM articles a JOIN version_ends e ON e.article_id=a.id
        WHERE a.published_version IS NULL
        GROUP BY a.id
        HAVING max(e.ended_at) IS NOT NULL AND max(e.ended_at) <= ?`,
    });
    const retainedPolicyIds = options.retainedPolicyVersionIds === undefined
      ? null : [...options.retainedPolicyVersionIds];
    const ledgerPolicyBlocker = (alias: string) => retainedPolicyIds === null ? '' :
      `AND (${alias}.id IN (SELECT value FROM json_each(?))
        OR ${alias}.ended_at IS NULL OR ${alias}.ended_at > ?)`;
    // An article cites clauses of the edition it was written from. A row missing
    // from the ledger was deleted after its citing articles had gone.
    const linkedPolicy = retainedPolicyIds !== null ? '' : `
          AND e.id NOT IN (
            SELECT json_extract(x.value,'$.id') FROM article_versions k JOIN json_each(k.policy_links) x
              WHERE k.policy_links<>'[]' AND json_extract(x.value,'$.id') IS NOT NULL
            UNION SELECT json_extract(x.value,'$.id') FROM article_drafts d JOIN json_each(d.policy_links) x
              WHERE d.policy_links<>'[]' AND json_extract(x.value,'$.id') IS NOT NULL
          )`;
    const policyArgs: Value[] = [cutoffIso, cutoffIso];
    if (retainedPolicyIds !== null) {
      policyArgs.push(JSON.stringify(retainedPolicyIds), cutoffIso,
        JSON.stringify(retainedPolicyIds), cutoffIso);
    }
    add({
      tables: ['policy_versions'],
      sql: `WITH policy_base AS (
        SELECT v.id, v.code, v.revision, v.rowid AS rk, v.expires,
          (SELECT d.outcome FROM policy_decisions d WHERE d.version_id=v.id) AS outcome,
          (SELECT w.withdrawn_at FROM policy_withdrawals w WHERE w.code=v.code) AS withdrawn_at
        FROM policy_versions v
      ),
      policy_own AS (
        SELECT v.id, v.code, v.revision, v.rk, v.expires, v.outcome, v.withdrawn_at,
          CASE
            WHEN v.outcome IN ('returned','cancelled')
              THEN (SELECT d.decided_at FROM policy_decisions d WHERE d.version_id=v.id)
            WHEN v.outcome='approved' THEN
              CASE WHEN v.expires IS NULL THEN (SELECT min(strftime('%Y-%m-%dT%H:%M:%fZ',n.effective || 'T00:00:00','-9 hours')) FROM policy_versions n JOIN policy_decisions nd ON nd.version_id=n.id AND nd.outcome='approved' WHERE n.code=v.code AND n.revision>v.revision)
                   WHEN (SELECT min(strftime('%Y-%m-%dT%H:%M:%fZ',n.effective || 'T00:00:00','-9 hours')) FROM policy_versions n JOIN policy_decisions nd ON nd.version_id=n.id AND nd.outcome='approved' WHERE n.code=v.code AND n.revision>v.revision) IS NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ',v.expires || 'T00:00:00','+1 day','-9 hours')
                   WHEN strftime('%Y-%m-%dT%H:%M:%fZ',v.expires || 'T00:00:00','+1 day','-9 hours') < (SELECT min(strftime('%Y-%m-%dT%H:%M:%fZ',n.effective || 'T00:00:00','-9 hours')) FROM policy_versions n JOIN policy_decisions nd ON nd.version_id=n.id AND nd.outcome='approved' WHERE n.code=v.code AND n.revision>v.revision) THEN strftime('%Y-%m-%dT%H:%M:%fZ',v.expires || 'T00:00:00','+1 day','-9 hours')
                   ELSE (SELECT min(strftime('%Y-%m-%dT%H:%M:%fZ',n.effective || 'T00:00:00','-9 hours')) FROM policy_versions n JOIN policy_decisions nd ON nd.version_id=n.id AND nd.outcome='approved' WHERE n.code=v.code AND n.revision>v.revision) END
            ELSE NULL
          END AS own_end
        FROM policy_base v
      ),
      policy_ends AS (
        SELECT id, code, revision, rk, expires, outcome, withdrawn_at,
          CASE
            WHEN withdrawn_at IS NULL THEN own_end
            WHEN own_end IS NULL THEN withdrawn_at
            WHEN withdrawn_at < own_end THEN withdrawn_at
            ELSE own_end
          END AS ended_at
        FROM policy_own
      )
      SELECT 'policy_versions' AS table_name, e.id AS id, e.ended_at AS ended_at,
          CAST(e.rk AS TEXT) AS row_key
        FROM policy_ends e
        WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?
          AND (
            e.revision < (SELECT max(x.revision) FROM policy_ends x WHERE x.code=e.code)
            OR NOT EXISTS (
              SELECT 1 FROM policy_ends x
              WHERE x.code=e.code AND x.revision <> e.revision
                AND (x.ended_at IS NULL OR x.ended_at > ?)
            )
          )
          AND (e.outcome IS NOT 'approved' OR NOT EXISTS (
            SELECT 1 FROM policy_ends older
            WHERE older.code=e.code AND older.revision < e.revision
              AND older.outcome='approved'
              AND NOT EXISTS (SELECT 1 FROM policy_withdrawals ow WHERE ow.code=older.code)
              AND (older.expires IS NULL OR older.expires >= date('now','+9 hours'))
              ${ledgerPolicyBlocker('older')}
          ))
          AND NOT EXISTS (
            SELECT 1 FROM policy_withdrawals w
            WHERE w.version_id=e.id
              AND EXISTS (
                SELECT 1 FROM policy_ends other
                WHERE other.code=e.code AND other.id<>e.id
                  ${ledgerPolicyBlocker('other')}
              )
          )${linkedPolicy}`,
    }, policyArgs);
  } else if (kind === 'asset') {
    add({
      tables: ['assets'],
      sql: `SELECT 'assets' AS table_name, e.id AS id, e.ended_at AS ended_at,
          CAST(e.rk AS TEXT) AS row_key FROM (
        SELECT a.id, a.rowid AS rk, re.ended_at AS ended_at
        FROM assets a JOIN retention_ends re
          ON re.table_name='assets' AND re.target_id=a.id
        WHERE a.status='retired'
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    add({
      tables: ['asset_contracts'],
      sql: `SELECT 'asset_contracts' AS table_name, e.id AS id, e.ended_at AS ended_at,
          CAST(e.rk AS TEXT) AS row_key FROM (
        SELECT id, rowid AS rk,
          CASE WHEN expires_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
               THEN strftime('%Y-%m-%dT%H:%M:%fZ',expires_on || 'T00:00:00','+1 day','-9 hours') ELSE expires_on END AS ended_at
        FROM asset_contracts
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    add({
      tables: ['saas_licenses'],
      sql: `SELECT 'saas_licenses' AS table_name, e.id AS id, e.ended_at AS ended_at,
          CAST(e.rk AS TEXT) AS row_key FROM (
        SELECT l.id, l.rowid AS rk, re.ended_at AS ended_at
        FROM saas_licenses l JOIN retention_ends re
          ON re.table_name='saas_licenses' AND re.target_id=l.id
        WHERE l.active=0
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    if (tables?.has('surf_counts')) {
      add({
        tables: ['surf_counts'],
        sql: `SELECT 'surf_counts' AS table_name, id AS id, closed AS ended_at,
            CAST(rowid AS TEXT) AS row_key
          FROM surf_counts WHERE closed IS NOT NULL AND closed <= ?`,
      });
    }
  } else if (kind === 'settings') {
    for (const part of [
      versionedPart('assist_external_approvals', {
        timeColumn: 'created_at', partition: ['provider'],
        keep: [`v.version=(SELECT max(x.version) FROM assist_external_approvals x WHERE x.provider=v.provider)`],
      }),
      versionedPart('assist_modes', {
        timeColumn: 'created_at',
        keep: [
          `v.version=(SELECT max(x.version) FROM assist_modes x)`,
          `v.scopes IS NOT NULL AND v.version=(SELECT max(x.version) FROM assist_modes x WHERE x.scopes IS NOT NULL)`,
        ],
      }),
      versionedPart('assist_reply_policies', {
        timeColumn: 'created_at',
        keep: [`v.version=(SELECT max(x.version) FROM assist_reply_policies x)`],
      }),
      versionedPart('assist_routing_policies', {
        timeColumn: 'created_at',
        keep: [`v.version=(SELECT max(x.version) FROM assist_routing_policies x)`],
      }),
      versionedPart('automation_revisions', {
        timeColumn: 'published_at', keyColumn: 'revision',
        keep: [
          `v.revision=(SELECT max(x.revision) FROM automation_revisions x)`,
          `v.revision=(SELECT current_revision FROM automation_state WHERE id=1)`,
        ],
      }),
      versionedPart('sla_calendar_revisions', {
        timeColumn: 'created_at', keyColumn: 'revision',
        keep: [
          `v.revision=(SELECT max(x.revision) FROM sla_calendar_revisions x)`,
          `v.revision=(SELECT current_revision FROM sla_calendar_state WHERE id=1)`,
        ],
      }),
      versionedPart('assist_watch_stops', {
        timeColumn: 'stopped_at',
        keep: [
          `v.version=(SELECT max(x.version) FROM assist_watch_stops x)`,
          `NOT EXISTS (SELECT 1 FROM assist_watch_reviews r WHERE r.version=v.version)`,
        ],
      }),
      versionedPart('external_stops', {
        timeColumn: 'created_at', partition: ['kind', 'target'],
      }),
      versionedPart('catalog_revisions', {
        timeColumn: 'created_at', keyColumn: 'revision', partition: ['item_id'],
        idExpr: `v.item_id || ':' || v.revision`,
        keep: [`v.revision=(SELECT current_revision FROM catalog_items WHERE item_id=v.item_id)`],
      }),
      versionedPart('fulfillment_templates', {
        timeColumn: 'created_at', keyColumn: 'revision', partition: ['item_id'],
        idExpr: `v.item_id || ':' || v.revision`,
      }),
      {
        tables: ['catalog_approval_delegations'],
        sql: `SELECT 'catalog_approval_delegations' AS table_name, id AS id,
            coalesce(cancelled_at, ends_at) AS ended_at, CAST(rowid AS TEXT) AS row_key
          FROM catalog_approval_delegations
          WHERE coalesce(cancelled_at, ends_at) <= ?`,
      },
    ]) add(part);
    for (const part of [
      activePart('support_groups', 't.id', 't.id', `t.active=0 AND ${notNamedInSettings('support_groups', 't.id', tables)}`),
      activePart('reply_templates', 't.id', 't.id', 't.active=0'),
      activePart('ticket_schedules', 't.id', 't.id', 't.active=0'),
      activePart('delivery_destinations', "t.user_id || ':' || t.channel",
        "t.user_id || ':' || t.channel", 't.active=0'),
      activePart('report_recipients', 't.user_id', 't.user_id', 't.active=0'),
      activePart('oncall_rotations', 't.group_id', 't.group_id', 't.active=0'),
      activePart('support_proposal_templates', 't.id', 't.id', 't.active=0'),
      activePart('integration_external_ids', "t.source || ':' || t.resource_type || ':' || t.external_id",
        "t.source || ':' || t.resource_type || ':' || t.external_id", 't.active=0'),
    ]) add(part);
    if (tables?.has('surf_df_drafts')) {
      add({
        tables: ['surf_df_drafts'],
        sql: `SELECT 'surf_df_drafts' AS table_name, re.target_id AS id, re.ended_at AS ended_at,
            CAST(d.rowid AS TEXT) AS row_key
          FROM retention_ends re JOIN surf_df_drafts d ON d.id=re.target_id
          WHERE re.table_name='surf_df_drafts' AND d.enabled=0 AND re.ended_at <= ?`,
      });
    }
    // The disabled row and its last ticket stop an older open job from issuing again.
    if (tables?.has('surf_mock_accounts')) {
      add({
        tables: ['surf_mock_accounts'],
        sql: `SELECT 'surf_mock_accounts' AS table_name, re.target_id AS id, re.ended_at AS ended_at,
            CAST(m.rowid AS TEXT) AS row_key
          FROM retention_ends re JOIN surf_mock_accounts m ON m.external_id=re.target_id
          WHERE re.table_name='surf_mock_accounts' AND m.active=0 AND re.ended_at <= ?
            ${tables.has('surf_contract_jobs') ? `AND NOT EXISTS (SELECT 1 FROM surf_contract_jobs j
              WHERE j.external_id=m.external_id AND j.status<>'verified')` : ''}`,
      });
    }
    if (tables?.has('surf_mock_apps')) {
      add({
        tables: ['surf_mock_apps'],
        sql: `SELECT 'surf_mock_apps' AS table_name, re.target_id AS id, re.ended_at AS ended_at,
            CAST(a.rowid AS TEXT) AS row_key
          FROM retention_ends re JOIN surf_mock_apps a ON a.app_id=re.target_id
          WHERE re.table_name='surf_mock_apps' AND a.enabled=0 AND re.ended_at <= ?`,
      });
    }
    if (tables?.has('surf_df_publications') && tables?.has('surf_df_drafts')) {
      add({
        tables: ['surf_df_publications'],
        sql: `SELECT 'surf_df_publications' AS table_name, re.target_id AS id, re.ended_at AS ended_at,
            CAST(p.rowid AS TEXT) AS row_key
          FROM retention_ends re JOIN surf_df_publications p ON p.id || ':' || p.revision = re.target_id
          WHERE re.table_name='surf_df_publications' AND re.ended_at <= ?
            AND p.revision < (SELECT max(x.revision) FROM surf_df_publications x WHERE x.id=p.id)
            AND NOT EXISTS (SELECT 1 FROM surf_df_drafts d WHERE d.id=p.id AND d.published=p.revision)`,
      });
    }
    if (tables?.has('ticket_labels')) {
      add({
        tables: ['ticket_labels'],
        sql: `SELECT 'ticket_labels' AS table_name, l.id AS id, l.created_at AS ended_at,
            CAST(l.rowid AS TEXT) AS row_key
          FROM ticket_labels l WHERE l.created_at <= ?
            AND NOT EXISTS (SELECT 1 FROM ticket_label_links x WHERE x.label_id=l.id)
            AND ${notNamedInSettings('ticket_labels', 'l.id', tables)}`,
      });
    }
  } else if (kind === 'draft') {
    add(timePart('article_drafts', 'updated_at', 'id'));
    add(timePart('catalog_designer_drafts', 'updated_at', 'item_id'));
    // The scheduled run still looks at the month due now (the previous month from
    // the 1st 09:00 JST, which is 00:00 UTC), and would fix and mail it again.
    add({
      tables: ['monthly_reports'],
      sql: `SELECT 'monthly_reports' AS table_name, t.month AS id, t.generated_at AS ended_at,
          CAST(t.rowid AS TEXT) AS row_key
        FROM monthly_reports t WHERE t.generated_at <= ?
          AND t.month < strftime('%Y-%m','now','start of month','-1 month')`,
    });
    if (tables?.has('surf_request_drafts')) add(timePart('surf_request_drafts', 'updated_at', 'id'));
    if (tables?.has('surf_incident_proposals')) {
      add({
        tables: ['surf_incident_proposals'],
        sql: `SELECT 'surf_incident_proposals' AS table_name, id AS id, updated_at AS ended_at,
            CAST(rowid AS TEXT) AS row_key
          FROM surf_incident_proposals WHERE state <> 'pending' AND updated_at <= ?`,
      });
    }
  } else if (kind === 'user') {
    add({
      tables: ['users'],
      sql: `SELECT 'users' AS table_name, e.id AS id, e.ended_at AS ended_at,
          CAST(e.rk AS TEXT) AS row_key FROM (
        SELECT u.id, u.rowid AS rk, re.ended_at AS ended_at
        FROM users u JOIN retention_ends re
          ON re.table_name='users' AND re.target_id=u.id
        WHERE u.active=0 AND u.id NOT IN ('system-scheduler','surf-assist')
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    add({
      tables: ['agent_absences'],
      sql: `SELECT 'agent_absences' AS table_name, id AS id,
          coalesce(cancelled_at, ends_at) AS ended_at, CAST(rowid AS TEXT) AS row_key
        FROM agent_absences WHERE coalesce(cancelled_at, ends_at) <= ?
          AND (handed_over_at IS NULL OR returned_at IS NOT NULL)`,
    });
    // A route that names someone who left is resolved through the newest
    // handover, so that row stays as long as a route names the person.
    add({
      tables: ['catalog_user_handovers'],
      sql: `SELECT 'catalog_user_handovers' AS table_name,
          h.old_user_id || ':' || h.successor_id || ':' || h.occurred_at AS id,
          h.occurred_at AS ended_at, CAST(h.rowid AS TEXT) AS row_key
        FROM catalog_user_handovers h WHERE h.occurred_at <= ?
          AND (EXISTS (SELECT 1 FROM catalog_user_handovers n WHERE n.old_user_id=h.old_user_id
              AND (n.occurred_at>h.occurred_at OR (n.occurred_at=h.occurred_at AND n.rowid>h.rowid)))
            OR (${notNamedInSettings('users', 'h.old_user_id', tables)}))`,
    });
  } else if (kind === 'audit') {
    add({
      tables: ['operations'],
      sql: `SELECT 'operations' AS table_name, o.event_id AS id, o.occurred_at AS ended_at,
          CAST(o.rowid AS TEXT) AS row_key
        FROM operations o WHERE o.occurred_at <= ?${operationReferenceExclusions(tables)}`,
    });
    add({
      tables: ['governance_auditor_grants'],
      sql: `WITH grant_ends AS (
        SELECT g.id, g.user_id, g.granted_at, g.rowid AS rk,
          coalesce((SELECT r.revoked_at FROM governance_auditor_revocations r
            WHERE r.grant_id=g.id), g.expires_at) AS own_end
        FROM governance_auditor_grants g
      )
      SELECT 'governance_auditor_grants' AS table_name, e.id AS id, e.ended_at AS ended_at,
          CAST(e.rk AS TEXT) AS row_key FROM (
        SELECT g.id, g.rk,
          max(g.own_end, coalesce((SELECT max(o.own_end) FROM grant_ends o
            WHERE o.user_id=g.user_id AND (o.granted_at<g.granted_at
              OR (o.granted_at=g.granted_at AND o.id<g.id))), g.own_end)) AS ended_at
        FROM grant_ends g
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    add({
      tables: ['governance_reviews'],
      sql: `SELECT 'governance_reviews' AS table_name, id AS id,
          CASE WHEN status='completed' THEN completed_at ELSE updated_at END AS ended_at,
          CAST(rowid AS TEXT) AS row_key
        FROM governance_reviews
        WHERE status IN ('completed','cancelled')
          AND CASE WHEN status='completed' THEN completed_at ELSE updated_at END <= ?`,
    });
    for (const [table, timeColumn, idExpr] of [
      ['access_events', 'occurred_at', 'correlation_id'],
      ['governance_access_events', 'occurred_at', 'id'],
      ['governance_restore_checks', 'checked_at', 'id'],
      ['restore_reports', 'generated_at', 'id'],
      ['asset_history', 'occurred_at', 'id'],
    ] as const) add(timePart(table, timeColumn, idExpr));
    if (tables?.has('surf_case_admissions')) {
      addMs(secondsPart('surf_case_admissions', 'occurred_at', 'correlation_id'));
    }
    if (tables?.has('surf_case_reads')) {
      addMs(secondsPart('surf_case_reads', 'occurred_at', 'correlation_id'));
    }
    if (tables?.has('surf_proposal_access')) {
      addMs(secondsPart('surf_proposal_access', 'occurred_at', 'correlation_id'));
    }
    if (tables?.has('surf_draft_access')) {
      addMs(secondsPart('surf_draft_access', 'occurred_at', 'correlation_id'));
    }
    if (tables?.has('surf_report_reads')) {
      addMs(secondsPart('surf_report_reads', 'occurred_at', 'id'));
    }
    if (tables?.has('surf_external_targets')) {
      addMs(secondsPart('surf_external_targets', 'occurred_at',
        "correlation_id || ':' || kind || ':' || target_id"));
    }
  } else if (kind === 'record') {
    const targetExists = (typeExpr: string, idExpr: string) => `(
      EXISTS (SELECT 1 FROM tickets target WHERE ${typeExpr}='ticket' AND target.id=${idExpr})
      OR EXISTS (SELECT 1 FROM catalog_requests target WHERE ${typeExpr}='catalog_request' AND target.id=${idExpr})
      OR EXISTS (SELECT 1 FROM changes target WHERE ${typeExpr}='change' AND target.id=${idExpr})
    )`;
    add(timePart('assist_api_usage', 'started_at', 'request_id'));
    add(timePart('integration_ai_queries', 'created_at'));
    // Integration rows have no original ticket, so they count from their own
    // record day. Children (job events, attempts, sink copies, dispatches and
    // mail decisions) follow their parent row and are not separate roots.
    add({
      tables: ['integration_conflicts'],
      sql: `SELECT 'integration_conflicts' AS table_name, id AS id, resolved_at AS ended_at,
          CAST(rowid AS TEXT) AS row_key
        FROM integration_conflicts WHERE state='resolved' AND resolved_at IS NOT NULL AND resolved_at <= ?`,
    });
    add({
      tables: ['integration_jobs'],
      sql: `SELECT 'integration_jobs' AS table_name, id AS id, updated_at AS ended_at,
          CAST(rowid AS TEXT) AS row_key
        FROM integration_jobs WHERE state IN ('succeeded','failed') AND updated_at <= ?`,
    });
    add(timePart('integration_sync_runs', 'finished_at'));
    add(timePart('integration_test_runs', 'finished_at'));
    add({
      tables: ['delivery_events'],
      sql: `SELECT 'delivery_events' AS table_name, e.id AS id, e.created_at AS ended_at,
          CAST(e.rowid AS TEXT) AS row_key
        FROM delivery_events e
        WHERE e.created_at <= ? AND NOT ${targetExists('e.aggregate_type', 'e.aggregate_id')}`,
    });
    add({
      tables: ['delivery_messages'],
      sql: `SELECT 'delivery_messages' AS table_name, m.id AS id,
          CASE WHEN m.status='delivered' THEN COALESCE(m.delivered_at,m.updated_at) ELSE m.updated_at END AS ended_at,
          CAST(m.rowid AS TEXT) AS row_key
        FROM delivery_messages m
        WHERE m.status IN ('delivered','failed')
          AND CASE WHEN m.status='delivered' THEN COALESCE(m.delivered_at,m.updated_at) ELSE m.updated_at END <= ?
          AND NOT ${targetExists('m.target_type', 'm.target_id')}`,
    });
    add({
      tables: ['report_mailings'],
      sql: `SELECT 'report_mailings' AS table_name, r.month || ':' || r.user_id AS id, r.sent_at AS ended_at,
          CAST(r.rowid AS TEXT) AS row_key
        FROM report_mailings r
        WHERE r.sent_at <= ?
          AND NOT EXISTS (SELECT 1 FROM monthly_reports m WHERE m.month=r.month)`,
    });
    add({
      tables: ['inbox_reads'],
      sql: `SELECT 'inbox_reads' AS table_name, r.user_id || ':' || r.target_type || ':' || r.target_id AS id,
          r.read_at AS ended_at, CAST(r.rowid AS TEXT) AS row_key
        FROM inbox_reads r
        WHERE r.read_at <= ? AND NOT ${targetExists('r.target_type', 'r.target_id')}
          ${tables?.has('surf_manager_queue') ? `AND NOT (r.target_type='catalog_request'
            AND EXISTS (SELECT 1 FROM surf_manager_queue q WHERE q.id=r.target_id))` : ''}`,
    });
    add({
      tables: ['policy_review_reads'],
      sql: `SELECT 'policy_review_reads' AS table_name,
          r.user_id || ':' || r.version_id || ':' || r.seq AS id, r.read_at AS ended_at,
          json_array(r.user_id, r.version_id, r.seq, r.event_key) AS row_key
        FROM policy_review_reads r
        WHERE r.read_at <= ?
          AND NOT EXISTS (SELECT 1 FROM policy_versions v WHERE v.id=r.version_id)`,
    });
    add({
      tables: ['chat_threads'],
      sql: `SELECT 'chat_threads' AS table_name,
          t.source || ':' || t.user_id || ':' || t.thread_key AS id, t.created_at AS ended_at,
          CAST(t.rowid AS TEXT) AS row_key
        FROM chat_threads t
        WHERE t.created_at <= ? AND NOT ${targetExists('t.target_type', 't.target_id')}`,
    });
    if (tables?.has('surf_expiry_mail')) {
      add({
        tables: ['surf_expiry_mail'],
        sql: `SELECT 'surf_expiry_mail' AS table_name,
            m.contract_id || ':' || m.version || ':' || m.recipient || ':' || m.group_id AS id,
            m.sent_at AS ended_at, CAST(m.rowid AS TEXT) AS row_key
          FROM surf_expiry_mail m
          WHERE m.sent_at <= ?
            AND NOT EXISTS (SELECT 1 FROM asset_contracts c WHERE c.id=m.contract_id)`,
      });
    }
    if (tables?.has('surf_count_mail')) {
      add({
        tables: ['surf_count_mail'],
        sql: `SELECT 'surf_count_mail' AS table_name,
            m.campaign || ':' || m.asset || ':' || m.revision || ':' || m.kind AS id,
            m.sent AS ended_at, CAST(m.rowid AS TEXT) AS row_key
          FROM surf_count_mail m
          WHERE m.sent <= ?
            AND NOT EXISTS (SELECT 1 FROM surf_count_items i
              WHERE i.campaign=m.campaign AND i.asset=m.asset)`,
      });
    }
    if (tables?.has('surf_intune_runs')) {
      add({
        tables: ['surf_intune_runs'],
        sql: `SELECT 'surf_intune_runs' AS table_name, day AS id, collected AS ended_at,
            CAST(rowid AS TEXT) AS row_key
          FROM surf_intune_runs WHERE collected <= ?
            AND day < (SELECT max(x.day) FROM surf_intune_runs x)`,
      });
    }
    if (tables?.has('surf_entra_runs')) {
      add({
        tables: ['surf_entra_runs'],
        sql: `SELECT 'surf_entra_runs' AS table_name, CAST(revision AS TEXT) AS id,
            applied_at AS ended_at, CAST(rowid AS TEXT) AS row_key
          FROM surf_entra_runs
          WHERE applied_at <= ?
            AND revision < (SELECT max(x.revision) FROM surf_entra_runs x)`,
      });
    }
  } else if (kind === 'temporary') {
    raw.push(...temporaryRootParts(cutoffMs, tables));
  }
  return raw;
}

export function expiredRootsQueries(
  kind: RetentionKind, cutoff: string,
  options: {
    tables?: ReadonlySet<string>;
    retainedPolicyVersionIds?: readonly string[];
  } = {},
): RetentionQuery[] {
  return rootParts(kind, cutoff, options).map((part) => ({ sql: part.sql, args: part.args }));
}

export function rootPartsWithTables(
  kind: RetentionKind, cutoff: string,
  options: { tables?: ReadonlySet<string> } = {},
): Array<{ sql: string; args: Value[]; tables?: string[] }> {
  return rootParts(kind, cutoff, options);
}

export async function existingTables(db: D1DatabaseSession): Promise<Set<string>> {
  const result = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
  ).all<{ name: string }>();
  return new Set((result.results ?? []).map((row) => row.name));
}

export async function expiredRoots(
  db: D1DatabaseSession, kind: RetentionKind, cutoff: string,
  tables?: ReadonlySet<string>,
  options: { retainedPolicyVersionIds?: readonly string[] } = {},
): Promise<ExpiredRoot[]> {
  const available = tables ?? await existingTables(db);
  const queries = expiredRootsQueries(kind, cutoff, { tables: available, ...options });
  const results = queries.length
    ? await db.batch<ExpiredRoot & { table_name?: string }>(queries.map((query) =>
      db.prepare(query.sql).bind(...query.args)))
    : [];
  return results.flatMap((result) => (result.results ?? []).map((row) => ({
    table: String(row.table_name ?? row.table ?? ''),
    id: String(row.id),
    ended_at: String(row.ended_at),
    ...(row.row_key === undefined ? {} : { row_key: String(row.row_key) }),
  }))).sort((left, right) =>
    left.ended_at < right.ended_at ? -1 : left.ended_at > right.ended_at ? 1
      : left.table < right.table ? -1 : left.table > right.table ? 1
        : left.id < right.id ? -1 : left.id > right.id ? 1
          : (left.row_key ?? '') < (right.row_key ?? '') ? -1
            : (left.row_key ?? '') > (right.row_key ?? '') ? 1 : 0);
}

interface TempDeleteSource {
  table: string;
  keyColumn: string;
  targetSql: string;
  targetArgs: Value[];
}

function tempDeleteSources(tables: ReadonlySet<string>, nowMs: number): TempDeleteSource[] {
  const limit = TEMPORARY_DELETE_LIMIT;
  const sources: TempDeleteSource[] = [];
  const localSubset = `SELECT token FROM local_sessions
    WHERE expires_at * 1000 <= ? ORDER BY token LIMIT ${limit}`;
  if (tables.has('surf_oidc_sessions')) {
    sources.push({
      table: 'surf_oidc_sessions', keyColumn: 'token',
      targetSql: `SELECT token FROM surf_oidc_sessions
        WHERE token IN (${localSubset}) ORDER BY token LIMIT ${limit}`,
      targetArgs: [nowMs],
    });
  }
  if (tables.has('surf_case_viewers')) {
    sources.push({
      table: 'surf_case_viewers', keyColumn: 'client_id',
      targetSql: `SELECT client_id FROM surf_case_viewers
        WHERE (expires_at <= ? OR session_hash IN (${localSubset}))
        ORDER BY client_id LIMIT ${limit}`,
      targetArgs: [nowMs, nowMs],
    });
  }
  sources.push({
    table: 'local_sessions', keyColumn: 'token',
    targetSql: `SELECT token FROM local_sessions
      WHERE expires_at * 1000 <= ? ORDER BY token LIMIT ${limit}`,
    targetArgs: [nowMs],
  });
  const idpSubset = `SELECT token_hash FROM integration_idp_sessions
    WHERE expires_at * 1000 <= ? ORDER BY token_hash LIMIT ${limit}`;
  // Only assertions whose sessions all go in this batch. They are listed before
  // the sessions, so the count and the deletion see the same rows; the batch
  // checks the foreign key at its end (see temporaryDeleteStatements).
  if (tables.has('integration_idp_assertions')) {
    sources.push({
      table: 'integration_idp_assertions', keyColumn: 'id',
      targetSql: `SELECT a.id FROM integration_idp_assertions a
        WHERE a.expires_at * 1000 <= ?
          AND NOT EXISTS (SELECT 1 FROM integration_idp_sessions s WHERE s.assertion_id=a.id
            AND s.token_hash NOT IN (${idpSubset}))
        ORDER BY a.id LIMIT ${limit}`,
      targetArgs: [nowMs, nowMs],
    });
  }
  if (tables.has('integration_idp_sessions')) {
    sources.push({
      table: 'integration_idp_sessions', keyColumn: 'token_hash',
      targetSql: idpSubset,
      targetArgs: [nowMs],
    });
  }
  if (tables.has('surf_oidc_states')) {
    sources.push({
      table: 'surf_oidc_states', keyColumn: 'state_hash',
      targetSql: `SELECT state_hash FROM surf_oidc_states
        WHERE expires_at * 1000 <= ? ORDER BY state_hash LIMIT ${limit}`,
      targetArgs: [nowMs],
    });
  }
  if (tables.has('surf_scim_requests')) {
    const cutoff = nowMs - 60_000;
    sources.push({
      table: 'surf_scim_requests', keyColumn: 'id',
      targetSql: `SELECT id FROM surf_scim_requests
        WHERE occurred_at <= ? ORDER BY id LIMIT ${limit}`,
      targetArgs: [cutoff],
    });
  }
  if (tables.has('surf_contract_locks')) {
    sources.push({
      table: 'surf_contract_locks', keyColumn: 'external_id',
      targetSql: `SELECT external_id FROM surf_contract_locks
        WHERE expires_at <= ? ORDER BY external_id LIMIT ${limit}`,
      targetArgs: [nowMs],
    });
  }
  if (tables.has('surf_draft_payloads') && tables.has('surf_request_drafts')) {
    sources.push({
      table: 'surf_draft_payloads', keyColumn: 'draft_id',
      targetSql: `SELECT p.draft_id FROM surf_draft_payloads p
        JOIN surf_request_drafts d ON d.id=p.draft_id
        WHERE d.expires_at <= ? ORDER BY p.draft_id LIMIT ${limit}`,
      targetArgs: [nowMs],
    });
  }
  return sources;
}

function temporaryDeleteStatements(ctx: Context, sources: TempDeleteSource[], event: string) {
  return [
    statement(ctx, 'PRAGMA defer_foreign_keys = on'),
    ...sources.map((source) => statement(ctx, `DELETE FROM ${source.table}
      WHERE ${source.keyColumn} IN (${source.targetSql}) AND ${committed}`, ...source.targetArgs, event)),
  ];
}

export function temporaryCountedQuery(
  tables: ReadonlySet<string>, nowMs: number,
): RetentionQuery {
  return countFromParts(temporaryRootParts(nowMs, tables));
}

async function deleteTemporaryBatch(
  ctx: Context, tables: ReadonlySet<string>, nowMs: number, nowIso: string, day: string,
): Promise<number> {
  const sources = tempDeleteSources(tables, nowMs);
  if (!sources.length) return 0;
  const terms = sources.map((source) =>
    `(SELECT count(*) FROM (${source.targetSql}))`);
  const deletedSql = terms.length ? terms.map((term) => `(${term})`).join(' + ') : '0';
  const deletedArgs: Value[] = [];
  for (const source of sources) deletedArgs.push(...source.targetArgs);
  const counted = await statement(ctx, `SELECT (${deletedSql}) AS n`, ...deletedArgs)
    .first<{ n: number }>();
  if (Number(counted?.n ?? 0) <= 0) return 0;
  const batchId = crypto.randomUUID();
  const result = await commit(ctx, {
    operationId: `retention.delete:${batchId}`,
    receiptInBatch: true,
    action: 'retention.delete',
    target: 'retention:delete',
    input: [day, batchId, 'temporary', sources.length],
    now: nowIso,
    gate: `SELECT 1 FROM ${actorSource(ctx)} WHERE ${activeActor} AND u.role='admin'`,
    gateArgs: [ctx.actor.id],
    detail: `json_object('temporary', ${deletedSql})`,
    detailArgs: deletedArgs,
    write: (event) => [
      ...temporaryDeleteStatements(ctx, sources, event),
      statement(ctx, `UPDATE retention_state SET last_deleted_at=?, updated_at=?
        WHERE singleton=1 AND ${committed}`, nowIso, nowIso, event),
    ],
  });
  const stored = await statement(ctx, `SELECT detail FROM operations
    WHERE actor_id=? AND operation_id=?`, ctx.actor.id, result.operationId)
    .first<{ detail: string }>();
  if (!stored) throw new Error('保持削除の一時データの記録を読み取れませんでした。');
  try {
    const parsed = JSON.parse(stored.detail) as { temporary?: unknown };
    return Number(parsed.temporary ?? 0);
  } catch {
    throw new Error('保持削除の一時データの記録を読み取れませんでした。');
  }
}

function jstDayBounds(ms: number) {
  const day = new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);
  const startMs = Date.parse(day + 'T00:00:00.000Z') - 9 * 3_600_000;
  return {
    day,
    start: new Date(startMs).toISOString(),
    end: new Date(startMs + DAY_MS).toISOString(),
  };
}

async function scanOptions(ctx: Context) {
  if (!(ctx.request.headers.get('content-type') ?? '').includes('application/json')) return { manual: true };
  const body = await jsonInput(ctx.request, ['automatic']);
  if (body.automatic !== undefined && typeof body.automatic !== 'boolean') {
    invalid('自動実行の指定を確認してください。');
  }
  return { manual: body.automatic !== true };
}

function validRetentionDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

interface RetentionClock {
  previous: { occurred_at: string } | null;
  clockSkipped: boolean;
  blockedAt: string | null;
  stateChange: 'none' | 'set' | 'clear';
  clockBlocked: boolean;
  confirmedClear: boolean;
}

async function retentionClock(
  ctx: Context, nowMs: number, day: string, retentionConfig: RetentionConfig | undefined,
): Promise<RetentionClock> {
  const previous = await statement(ctx, `SELECT occurred_at FROM operations
    WHERE action='retention.run' AND occurred_at <= ?
    ORDER BY occurred_at DESC LIMIT 1`, new Date(nowMs).toISOString())
    .first<{ occurred_at: string }>();
  const stateRow = await statement(ctx, `SELECT clock_blocked_at, clock_confirmed_at
    FROM retention_state WHERE singleton=1`)
    .first<{ clock_blocked_at: string | null; clock_confirmed_at: string | null }>();
  const confirmedAt = typeof stateRow?.clock_confirmed_at === 'string'
    && Number.isFinite(Date.parse(stateRow.clock_confirmed_at))
    && Date.parse(stateRow.clock_confirmed_at) <= nowMs
    ? stateRow.clock_confirmed_at : null;
  const clockBase = [previous?.occurred_at ?? null, confirmedAt]
    .filter((value): value is string => Boolean(value))
    .sort().at(-1) ?? null;
  const clockSkipped = Boolean(clockBase
    && nowMs - Date.parse(clockBase) >= CLOCK_SKIP_DAYS * DAY_MS);

  let blockedAt = stateRow?.clock_blocked_at ?? null;
  let stateChange: 'none' | 'set' | 'clear' = 'none';
  let clockBlocked = false;
  let confirmedClear = false;
  const confirmedValue = retentionConfig?.clockConfirmed;
  const confirmed = validRetentionDate(confirmedValue) ? confirmedValue : null;
  let clearedByConfirmation = false;
  if (blockedAt) {
    const blockedMs = Date.parse(blockedAt);
    if (Number.isFinite(blockedMs) && blockedMs > nowMs) {
      blockedAt = null;
      stateChange = 'clear';
    } else {
      const blockedDay = Number.isFinite(blockedMs) ? jstDayBounds(blockedMs).day : day;
      if (confirmed && confirmed >= blockedDay && confirmed <= day) {
        blockedAt = null;
        stateChange = 'clear';
        clearedByConfirmation = true;
        confirmedClear = true;
      } else {
        clockBlocked = true;
      }
    }
  }
  if (!clockBlocked && !blockedAt && clockSkipped && !clearedByConfirmation) {
    if (!(confirmed && confirmed >= day && confirmed <= day)) {
      blockedAt = new Date(nowMs).toISOString();
      stateChange = 'set';
      clockBlocked = true;
    } else {
      confirmedClear = true;
    }
  }
  return { previous, clockSkipped, blockedAt, stateChange, clockBlocked, confirmedClear };
}

export async function retentionScan(
  ctx: Context, options: { now?: number | string | Date; bucket?: R2Bucket } = {},
) {
  if (ctx.actor.role !== 'admin') forbidden();
  await scanOptions(ctx);
  const nowMs = options.now === undefined ? Date.now()
    : options.now instanceof Date ? options.now.getTime()
      : typeof options.now === 'number' ? options.now : Date.parse(options.now);
  if (!Number.isFinite(nowMs)) throw new Error('Invalid retention time');
  const nowIso = new Date(nowMs).toISOString();
  const { day, start, end } = jstDayBounds(nowMs);
  const retentionConfig = ctx.company?.retention;
  const deleteEnabled = retentionConfig?.delete === true;

  const skippedResponse = async (clockSkipped: boolean) => {
    let deletionState: 'off' | 'clock_blocked' | 'ran' = 'off';
    if (deleteEnabled) {
      const state = await statement(ctx, `SELECT clock_blocked_at FROM retention_state WHERE singleton=1`)
        .first<{ clock_blocked_at: string | null }>();
      deletionState = state?.clock_blocked_at ? 'clock_blocked' : 'ran';
    }
    return json({
      operationId: null, targetId: 'retention:scan', replay: false,
      evaluatedAt: nowIso, day, skipped: true, clockSkipped, counts: {},
      deletion: {
        state: deletionState, deleted: {}, held: 0, failed: 0,
        files: { deleted: 0, pending: await pendingRetentionFiles(ctx, nowIso) },
      },
    });
  };

  const done = await statement(ctx, `SELECT occurred_at FROM operations
    WHERE action='retention.run' AND occurred_at >= ? AND occurred_at < ? AND occurred_at <= ?
    ORDER BY occurred_at DESC LIMIT 1`, start, end, nowIso).first<{ occurred_at: string }>();
  if (done) return skippedResponse(false);
  const clock = await retentionClock(ctx, nowMs, day, retentionConfig);
  const { previous, clockSkipped, clockBlocked } = clock;
  let blockedAt = clock.blockedAt;
  const stateChange = clock.stateChange;

  const policyRows = (await statement(ctx, `SELECT id,label,retention_days,disposition,
    tables_json,basis,legal_status FROM governance_retention_policies ORDER BY id`)
    .all<RetentionPolicyRow>()).results ?? [];
  const tables = await existingTables(ctx.db);
  const cutoffs: Partial<Record<RetentionKind, string>> = {};

  const countStatements: D1PreparedStatement[] = [];
  const countKinds: RetentionKind[] = [];
  for (const kind of RETENTION_KINDS) {
    const row = policyRows.find((item) => item.id === kind);
    if (!row) continue;
    if (kind === 'temporary') {
      const query = temporaryCountedQuery(tables, nowMs);
      countStatements.push(statement(ctx, `SELECT ? AS kind, n FROM (${query.sql})`, kind, ...query.args));
    } else {
      const { days } = effectiveRetentionPolicy(row, ctx.company);
      const cutoff = new Date(nowMs - days * DAY_MS).toISOString();
      cutoffs[kind] = cutoff;
      const count = countFromParts(rootParts(kind, cutoff, { tables }));
      countStatements.push(statement(ctx, `SELECT ? AS kind, n FROM (${count.sql})`, kind, ...count.args));
    }
    countKinds.push(kind);
  }
  const counted: Record<string, number> = {};
  if (countStatements.length) {
    const result = await ctx.db.batch<{ kind: string; n: number }>(countStatements);
    countKinds.forEach((kind, index) => {
      counted[kind] = Number(result[index]?.results?.[0]?.n ?? 0);
    });
  }

  const deleteSources = clockSkipped ? [] : tempDeleteSources(tables, nowMs);
  const detailFields: string[] = [];
  const detailArgs: Value[] = [];
  for (const kind of RETENTION_KINDS) {
    if (kind === 'temporary') {
      const terms = deleteSources.map((source) =>
        `(SELECT count(*) FROM (${source.targetSql}))`);
      const deletedSql = terms.length ? terms.map((term) => `(${term})`).join(' + ') : '0';
      detailFields.push(`'temporary', json_object('counted', ?, 'deleted', ${deletedSql})`);
      detailArgs.push(Number(counted.temporary ?? 0));
      for (const source of deleteSources) detailArgs.push(...source.targetArgs);
    } else {
      detailFields.push(`'${kind}', json_object('counted', ?, 'deleted', ?)`);
      detailArgs.push(Number(counted[kind] ?? 0), 0);
    }
  }
  if (clockSkipped) detailFields.push(`'clockSkipped', json('true')`);
  const detailSql = `json_object(${detailFields.join(', ')})`;

  // Deletion counts are scalar subqueries in the operations INSERT, which is
  // the first statement in the same batch as the deletes. They evaluate the
  // same target selection as the DELETE statements before any row is removed.
  let result;
  try {
    result = await commit(ctx, {
      action: 'retention.run',
      target: 'retention:scan',
      input: [day],
      now: nowIso,
      gate: `SELECT 1 FROM ${actorSource(ctx)} WHERE ${activeActor} AND u.role='admin'
        AND NOT EXISTS (SELECT 1 FROM operations WHERE action='retention.run'
          AND occurred_at >= ? AND occurred_at < ? AND occurred_at <= ?)`,
      gateArgs: [ctx.actor.id, start, end, nowIso],
      detail: detailSql,
      detailArgs,
      write: (event) => [
        ...temporaryDeleteStatements(ctx, deleteSources, event),
        ...(stateChange === 'set'
          ? [statement(ctx, `UPDATE retention_state SET clock_blocked_at=?, updated_at=?
              WHERE singleton=1 AND ${committed}`, blockedAt, nowIso, event)]
          : stateChange === 'clear'
            ? [statement(ctx, `UPDATE retention_state SET clock_blocked_at=NULL,
                clock_confirmed_at=CASE WHEN ? THEN ? ELSE clock_confirmed_at END, updated_at=?
                WHERE singleton=1 AND ${committed}`,
              Number(clock.confirmedClear), nowIso, nowIso, event)]
            : clock.confirmedClear
              ? [statement(ctx, `UPDATE retention_state SET clock_confirmed_at=?, updated_at=?
                  WHERE singleton=1 AND ${committed}`, nowIso, nowIso, event)]
              : []),
      ],
    });
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) {
      const exists = await statement(ctx, `SELECT 1 FROM operations
        WHERE action='retention.run' AND occurred_at >= ? AND occurred_at < ?
          AND occurred_at <= ? LIMIT 1`,
        start, end, nowIso).first();
      if (exists) return skippedResponse(false);
    }
    throw error;
  }
  const stored = await statement(ctx, `SELECT detail FROM operations
    WHERE actor_id=? AND operation_id=?`, ctx.actor.id, result.operationId)
    .first<{ detail: string }>();
  const storedDetail = stored ? JSON.parse(stored.detail) as Record<string, unknown> : {};
  const perKind: Record<string, { counted: number; deleted: number }> = {};
  for (const kind of RETENTION_KINDS) {
    const entry = storedDetail[kind] && typeof storedDetail[kind] === 'object'
      ? storedDetail[kind] as { counted?: number; deleted?: number } : {};
    perKind[kind] = {
      counted: Number(entry.counted ?? 0),
      deleted: Number(entry.deleted ?? 0),
    };
  }

  // The scan removes a fixed number of temporary rows per table. Rows that have
  // been expired for a week go on the same day, so none reaches the 30-day cap.
  if (!clockSkipped) {
    const overdueMs = nowMs - TEMPORARY_OVERDUE_MS;
    for (;;) {
      const removed = await deleteTemporaryBatch(ctx, tables, overdueMs, nowIso, day);
      if (removed === 0) break;
      const entry = perKind.temporary;
      if (entry) entry.deleted += removed;
    }
  }

  let deletion: {
    state: 'off' | 'first_run' | 'clock_blocked' | 'ran';
    deleted: Record<string, number>;
    held: number;
    failed: number;
    files: { deleted: number; pending: number };
  };
  if (!deleteEnabled) {
    // Files that no row names are leftovers of failed uploads, not business data.
    // A wrong clock cannot harm here: a claimed key can no longer be recorded.
    deletion = {
      state: 'off', deleted: {}, held: 0, failed: 0,
      files: await processQueuedFiles(ctx, options.bucket, tables, nowIso),
    };
  } else if (clockBlocked) {
    deletion = {
      state: 'clock_blocked', deleted: {}, held: 0, failed: 0,
      files: { deleted: 0, pending: await pendingRetentionFiles(ctx, nowIso) },
    };
  } else if (!previous) {
    deletion = {
      state: 'first_run', deleted: {}, held: 0, failed: 0,
      files: { deleted: 0, pending: await pendingRetentionFiles(ctx, nowIso) },
    };
  } else {
    const outcome = await runBusinessDeletion(ctx, {
      nowMs, nowIso, day, tables, cutoffs, bucket: options.bucket,
    });
    deletion = {
      state: 'ran', deleted: outcome.deleted, held: outcome.held,
      failed: outcome.failed, files: outcome.files,
    };
  }

  return json({
    operationId: result.operationId,
    targetId: result.targetId,
    replay: result.replay,
    evaluatedAt: nowIso,
    day,
    skipped: false,
    clockSkipped,
    counts: perKind,
    deletion,
  });
}


export interface RestoreRetentionResult {
  skipped: boolean;
  cleared: boolean;
  rounds: number;
  deleted: Record<string, number>;
  files: { deleted: number; pending: number };
}

/** The cutoffs up to which rows were deleted, or null when the record is not readable. */
export function readDeletedCutoffs(raw: string | null | undefined) {
  let parsed: unknown;
  try { parsed = JSON.parse(raw ?? ''); } catch { parsed = null; }
  const entries = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? Object.entries(parsed) : null;
  // The access ledger accepts the same kinds and format (local/restore-access.mjs).
  if (!entries || entries.some(([kind, at]) => kind === 'temporary'
      || !RETENTION_KINDS.includes(kind as RetentionKind)
      || typeof at !== 'string' || !/^\d{4}-/.test(at) || !Number.isFinite(Date.parse(at))
      || new Date(at).toISOString() !== at)) return null;
  return Object.fromEntries(entries) as Partial<Record<RetentionKind, string>>;
}

function parseDeletedCutoffs(raw: string | undefined, nowIso: string) {
  const cutoffs = readDeletedCutoffs(raw);
  if (!cutoffs || Object.values(cutoffs).some((at) => at > nowIso)) {
    throw new Error('復元後の保持削除で、以前に削除した期限の記録（retention_state.deleted_cutoffs）を読み取れません。権限の控えの適用をやり直してください。');
  }
  return cutoffs;
}

/**
 * Internal startup step after an authority-ledger apply. It performs the
 * restored retention deletion without the daily limits and without an HTTP
 * entrypoint, using the existing internal actor and the same deletion SQL as
 * the daily scan. The caller stops startup when this throws.
 */
export async function runRestoreRetentionDeletion(input: {
  db: D1DatabaseSession;
  company: Company;
  bucket?: R2Bucket;
  now?: number;
}): Promise<RestoreRetentionResult> {
  const { db, company, bucket } = input;
  const nowMs = input.now === undefined ? Date.now() : input.now;
  if (!Number.isFinite(nowMs)) throw new Error('Invalid retention time');
  const nowIso = new Date(nowMs).toISOString();
  const { day } = jstDayBounds(nowMs);
  const empty: RestoreRetentionResult = {
    skipped: true, cleared: false, rounds: 0, deleted: {},
    files: { deleted: 0, pending: 0 },
  };
  const stateExists = await db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='retention_state'",
  ).first();
  if (!stateExists) return empty;
  const stateRow = await db.prepare(
    'SELECT restore_pending, clock_blocked_at FROM retention_state WHERE singleton=1',
  ).first<{ restore_pending: number; clock_blocked_at: string | null }>();
  if (!stateRow || Number(stateRow.restore_pending) !== 1) return empty;
  if (company.retention?.delete !== true) {
    let pending = 0;
    try {
      pending = await pendingRetentionFiles({ db } as Context);
    } catch { /* the restored schema may still be before the migration */ }
    return { ...empty, skipped: false, files: { deleted: 0, pending } };
  }

  // Without the recorded cutoffs, data deleted under a shorter period could
  // stay and the pass would still finish. Any read or format error stops here.
  const recordedCutoffs = parseDeletedCutoffs((await db.prepare(
    'SELECT deleted_cutoffs FROM retention_state WHERE singleton=1',
  ).first<{ deleted_cutoffs: string }>())?.deleted_cutoffs, nowIso);

  // Pick an existing internal actor: the protected scheduler row when present,
  // otherwise an existing active administrator with a short-lived internal
  // session that is removed before returning.
  const scheduler = await db.prepare(`SELECT authz_version FROM users
    WHERE id = 'system-scheduler'`).first<{ authz_version: number }>();
  const companyRow = await db.prepare(
    'SELECT company, run FROM surf_company WHERE singleton=1',
  ).first<{ company: string; run: string | null }>();
  const effectiveCompany: Company = company.run === undefined && companyRow
    ? { ...company, run: companyRow.run ?? '' } : company;
  let actor: Context['actor'];
  let ctx: Context;
  let temporarySession: string | null = null;
  const request = new Request('http://127.0.0.1/internal/retention-restore', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: '{}',
  });
  const makeContext = (actorValue: Context['actor'], session: string, schedulerCtx?: { expiresAt: number }): Context => ({
    db,
    actor: actorValue,
    request,
    correlation: crypto.randomUUID(),
    session,
    company: effectiveCompany,
    ...(schedulerCtx ? { scheduler: schedulerCtx } : {}),
  });
  if (scheduler && companyRow && companyRow.company === company.id && companyRow.run === effectiveCompany.run) {
    actor = {
      id: 'system-scheduler',
      role: 'admin',
      name: '定時の処理',
      department: null,
      authz_version: Number(scheduler.authz_version),
    };
    ctx = makeContext(actor, `scheduler:${crypto.randomUUID()}`, {
      expiresAt: nowMs + 24 * 60 * 60 * 1000,
    });
  } else {
    const admin = await db.prepare(`SELECT id, role, name, department, authz_version
      FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1`)
      .first<Context['actor']>();
    if (!admin) {
      throw new Error('復元後の保持削除を実行できる有効な管理者が見つかりません。');
    }
    temporarySession = crypto.randomUUID();
    await db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at)
      VALUES (?,?,?)`).bind(temporarySession, admin.id, 4_102_444_800).run();
    actor = {
      id: admin.id,
      role: admin.role,
      name: admin.name,
      department: admin.department,
      authz_version: Number(admin.authz_version),
    };
    ctx = makeContext(actor, temporarySession);
  }

  let rounds = 0;
  let deleted: Record<string, number> = {};
  let files = { deleted: 0, pending: 0 };
  try {
    const clock = await retentionClock(ctx, nowMs, day, company.retention);
    if (clock.stateChange === 'set') {
      await statement(ctx, `UPDATE retention_state SET clock_blocked_at=?, updated_at=?
        WHERE singleton=1`, clock.blockedAt, nowIso).run();
    }
    // A confirmation clears clock_blocked_at only with restore_pending in the
    // final success update, so a failed restart can retry with the same day.
    if (clock.clockBlocked) {
      const blockedMs = clock.blockedAt ? Date.parse(clock.blockedAt) : nowMs;
      const blockedDay = Number.isFinite(blockedMs) ? jstDayBounds(blockedMs).day : day;
      throw new Error(`復元後の保持削除は時計のずれで止まっています。時計を正しい日時に合わせ、会社設定 SURF_RETENTION の clockConfirmed に ${blockedDay} から ${day} までの日付（確認した日）を指定して起動し直してください。`);
    }

    await statement(ctx, `UPDATE retention_state SET scan_cursor=NULL WHERE singleton=1`).run();
    const policyRows = (await statement(ctx, `SELECT id,label,retention_days,disposition,
      tables_json,basis,legal_status FROM governance_retention_policies ORDER BY id`)
      .all<RetentionPolicyRow>()).results ?? [];
    const tables = await existingTables(db);
    const cutoffs: Partial<Record<RetentionKind, string>> = {};
    for (const kind of RETENTION_KINDS) {
      if (kind === 'temporary') continue;
      const row = policyRows.find((item) => item.id === kind);
      if (!row) continue;
      const { days } = effectiveRetentionPolicy(row, company);
      const configured = new Date(nowMs - days * DAY_MS).toISOString();
      const restored = recordedCutoffs[kind];
      cutoffs[kind] = restored && restored > configured ? restored : configured;
    }
    let temporaryDeleted = 0;
    for (;;) {
      const deletedTemporary = await deleteTemporaryBatch(
        ctx, tables, nowMs, nowIso, day);
      if (deletedTemporary === 0) break;
      temporaryDeleted += deletedTemporary;
    }
    if (temporaryDeleted > 0) deleted.temporary = temporaryDeleted;
    // No upload of the backup's time is still running, so its keys need no delay.
    await statement(ctx, 'UPDATE retention_files SET queued_at=? WHERE queued_at>?', nowIso, nowIso).run();
    let previousPending = await pendingRetentionFiles(ctx, nowIso);
    let failed = 0;
    for (;;) {
      const outcome = await runBusinessDeletion(ctx, {
        nowMs, nowIso, day, tables, cutoffs, bucket, ignoreDailyLimits: true,
      });
      rounds += 1;
      for (const [kind, count] of Object.entries(outcome.deleted)) {
        deleted[kind] = (deleted[kind] ?? 0) + count;
      }
      files = { deleted: files.deleted + outcome.files.deleted, pending: outcome.files.pending };
      failed += outcome.failed;
      const changed = Object.values(outcome.deleted).some((count) => count > 0)
        || outcome.files.deleted > 0
        || outcome.files.pending < previousPending;
      previousPending = outcome.files.pending;
      if (!changed) break;
    }
    if (files.pending > 0) {
      throw new Error(`復元後の保持削除で R2 の添付・規程原本を削除できませんでした（残り ${files.pending} 件）。R2 の保存先を確認し、起動し直してください。`);
    }
    if (failed > 0) {
      throw new Error('復元後の保持削除に失敗した処理があります。起動ログと retention_state を確認して起動し直してください。');
    }
    await statement(ctx, `UPDATE retention_state
      SET restore_pending=0, clock_blocked_at=NULL,
        clock_confirmed_at=CASE WHEN ? THEN ? ELSE clock_confirmed_at END,
        scan_cursor=NULL, updated_at=?
      WHERE singleton=1`, Number(clock.confirmedClear), nowIso, nowIso).run();
    return { skipped: false, cleared: true, rounds, deleted, files };
  } finally {
    if (temporarySession) {
      await db.prepare('DELETE FROM local_sessions WHERE token=?').bind(temporarySession).run().catch(() => {});
    }
  }
}
