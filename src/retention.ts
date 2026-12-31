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

import type { Company } from './company.js';

export const DAY_MS = 86_400_000;
export const CLOCK_SKIP_DAYS = 35;
export const TEMPORARY_DELETE_LIMIT = 500;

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
  agent_absences: { kind: 'user', follow: 'coalesce(cancelled_at, ends_at)' },
  article_drafts: { kind: 'draft', follow: 'updated_at' },
  article_reviews: { kind: 'draft', follow: 'article_drafts' },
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
  assist_watch_reviews: { kind: 'settings', follow: '次の版の reviewed_at' },
  assist_watch_signals: { kind: 'ticket', follow: 'tickets' },
  assist_watch_stops: { kind: 'settings', follow: '次の版の stopped_at' },
  attachments: { kind: 'ticket', follow: 'tickets/catalog_requests' },
  automation_cursors: { kind: 'system', follow: null },
  automation_draft: { kind: 'draft', follow: 'updated_at' },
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
  catalog_user_handovers: { kind: 'user', follow: 'occurred_at' },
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
  governance_auditor_grants: { kind: 'audit', follow: 'created_at' },
  governance_auditor_revocations: { kind: 'audit', follow: 'created_at' },
  governance_restore_checks: { kind: 'audit', follow: 'checked_at' },
  governance_retention_policies: { kind: 'current', follow: null },
  governance_review_completions: { kind: 'audit', follow: 'completed_at' },
  governance_review_decisions: { kind: 'audit', follow: 'decided_at' },
  governance_review_events: { kind: 'audit', follow: 'occurred_at' },
  governance_review_subjects: { kind: 'audit', follow: 'created_at' },
  governance_reviews: { kind: 'audit', follow: 'created_at' },
  inbox_reads: { kind: 'record', follow: 'read_at（元のデータがある間は数えない）' },
  integration_ai_preferences: { kind: 'user', follow: 'users' },
  integration_ai_queries: { kind: 'record', follow: 'created_at' },
  integration_conflicts: { kind: 'record', follow: 'resolved_at（解決したものだけ）' },
  integration_connections: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
  integration_external_ids: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
  integration_idp_assertions: { kind: 'temporary', follow: 'expires_at' },
  integration_idp_sessions: { kind: 'temporary', follow: 'expires_at' },
  integration_inbound_messages: { kind: 'ticket', follow: 'tickets/catalog_requests' },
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
  retention_ends: { kind: 'system', follow: null },
  saas_license_assignments: { kind: 'asset', follow: 'saas_licenses' },
  saas_licenses: { kind: 'asset', follow: 'retention_ends（無効にした日）' },
  sla_calendar_revisions: { kind: 'settings', follow: '次の版の created_at' },
  sla_calendar_state: { kind: 'current', follow: null },
  sla_category_routes: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
  sla_policies: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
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
  surf_df_drafts: { kind: 'settings', follow: 'retention_ends（無効にした日）' },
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
  surf_intune_runs: { kind: 'record', follow: 'collected' },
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

interface SqlPart { sql: string; args: Value[] }
export interface RetentionQuery { sql: string; args: Value[] }
export interface ExpiredRoot { table: string; id: string; ended_at: string }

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

function versionPart(
  table: string, timeColumn: string, keyColumn = 'version',
  idExpr = `CAST(v.${keyColumn} AS TEXT)`,
): SqlPart {
  return {
    sql: `SELECT '${table}' AS table_name, e.id AS id, e.ended_at AS ended_at FROM (
      SELECT ${idExpr} AS id,
        (SELECT n.${timeColumn} FROM ${table} n
          WHERE n.${keyColumn}=(SELECT min(x.${keyColumn}) FROM ${table} x
            WHERE x.${keyColumn}>v.${keyColumn})) AS ended_at
      FROM ${table} v
    ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    args: [],
  };
}

function activePart(table: string, idExpr: string, targetExpr: string, inactive: string): SqlPart {
  return {
    sql: `SELECT '${table}' AS table_name, e.id AS id, e.ended_at AS ended_at FROM (
      SELECT ${idExpr} AS id, re.ended_at AS ended_at
      FROM ${table} t JOIN retention_ends re
        ON re.table_name='${table}' AND re.target_id=${targetExpr}
      WHERE ${inactive}
    ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    args: [],
  };
}

function timePart(table: string, timeColumn: string, idExpr = 'id'): SqlPart {
  return {
    sql: `SELECT '${table}' AS table_name, ${idExpr} AS id, ${timeColumn} AS ended_at
      FROM ${table} WHERE ${timeColumn} <= ?`,
    args: [],
  };
}

function secondsPart(table: string, timeColumn: string, idExpr = 'id'): SqlPart {
  return {
    sql: `SELECT '${table}' AS table_name, ${idExpr} AS id,
        strftime('%Y-%m-%dT%H:%M:%fZ',${timeColumn},'unixepoch') AS ended_at
      FROM ${table} WHERE ${timeColumn} * 1000 <= ?`,
    args: [],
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
  for (const [table, column] of OPERATION_REFERENCES) {
    if (tables && !tables.has(table)) continue;
    if (!tables && COMPANY_OPTIONAL_TABLES.has(table)) continue;
    const kind = TABLE_RETENTION[table]?.kind;
    if (!kind || ['audit', 'temporary', 'system', 'current'].includes(kind)) continue;
    clauses.push(`NOT EXISTS (SELECT 1 FROM ${table} ref WHERE ref.${column}=o.event_id)`);
  }
  return clauses.length ? ' AND ' + balancedJoin(clauses, 'AND') : '';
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
  options: { tables?: ReadonlySet<string> } = {},
): SqlPart[] {
  const tables = options.tables;
  const cutoffIso = isoOf(cutoff);
  const cutoffMs = Date.parse(cutoffIso);
  const raw: SqlPart[] = [];
  const add = (part: { sql: string }, args: Value[] = [cutoffIso]) => raw.push({ sql: part.sql, args });
  const addMs = (part: { sql: string }, args: Value[] = [cutoffMs]) => raw.push({ sql: part.sql, args });

  if (kind === 'ticket') {
    add({
      sql: `${ticketCtes()}
        SELECT 'tickets' AS table_name, t.id AS id, te.ended_at AS ended_at
        FROM tickets t JOIN ticket_ends te ON te.root=t.id
        WHERE te.ended_at IS NOT NULL AND te.ended_at <= ?`,
    });
  } else if (kind === 'request') {
    raw.push({
      sql: `${ticketCtes()}
        SELECT 'catalog_requests' AS table_name, r.id AS id,
          CASE WHEN r.state IN ('rejected','cancelled') THEN r.updated_at ELSE te.ended_at END AS ended_at
        FROM catalog_requests r LEFT JOIN ticket_ends te ON te.root=r.ticket_id
        WHERE ((r.state IN ('rejected','cancelled') AND r.updated_at <= ?)
          OR (r.state='approved' AND te.ended_at IS NOT NULL AND te.ended_at <= ?))`,
      args: [cutoffIso, cutoffIso],
    });
  } else if (kind === 'change') {
    add({
      sql: `SELECT 'changes' AS table_name, e.id AS id, e.ended_at AS ended_at FROM (
        SELECT id, CASE WHEN state IN ('completed','failed','rolled_back','reviewed')
          THEN finished_at ELSE updated_at END AS ended_at
        FROM changes WHERE state IN ('completed','failed','rolled_back','reviewed','cancelled','rejected')
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    add({
      sql: `SELECT 'outages' AS table_name, id AS id, resolved_at AS ended_at
        FROM outages WHERE status='resolved' AND resolved_at IS NOT NULL AND resolved_at <= ?`,
    });
  } else if (kind === 'knowledge') {
    add({
      sql: `SELECT 'article_versions' AS table_name, e.id AS id, e.ended_at AS ended_at FROM (
        SELECT av.article_id || ':' || av.version AS id,
          CASE WHEN a.published_version IS NULL THEN
                 CASE WHEN re.ended_at IS NULL THEN av.created_at
                      WHEN re.ended_at < av.created_at THEN av.created_at
                      ELSE re.ended_at END
               ELSE re.ended_at END AS ended_at
        FROM article_versions av
        JOIN articles a ON a.id=av.article_id
        LEFT JOIN retention_ends re ON re.table_name='article_versions'
          AND re.target_id=av.article_id || ':' || av.version
        WHERE av.version IS NOT a.published_version
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    add({
      sql: `SELECT 'policy_versions' AS table_name, e.id AS id, e.ended_at AS ended_at FROM (
        SELECT v.id,
          CASE WHEN EXISTS (SELECT 1 FROM policy_withdrawals w WHERE w.version_id=v.id)
                 THEN (SELECT w.withdrawn_at FROM policy_withdrawals w WHERE w.version_id=v.id)
               WHEN (SELECT d.outcome FROM policy_decisions d WHERE d.version_id=v.id) IN ('returned','cancelled')
                 THEN (SELECT d.decided_at FROM policy_decisions d WHERE d.version_id=v.id)
               WHEN (SELECT d.outcome FROM policy_decisions d WHERE d.version_id=v.id)='approved' THEN
                 CASE WHEN v.expires IS NULL THEN (SELECT min(strftime('%Y-%m-%dT%H:%M:%fZ',n.effective || 'T00:00:00','-9 hours')) FROM policy_versions n JOIN policy_decisions nd ON nd.version_id=n.id AND nd.outcome='approved' WHERE n.code=v.code AND n.revision>v.revision)
                      WHEN (SELECT min(strftime('%Y-%m-%dT%H:%M:%fZ',n.effective || 'T00:00:00','-9 hours')) FROM policy_versions n JOIN policy_decisions nd ON nd.version_id=n.id AND nd.outcome='approved' WHERE n.code=v.code AND n.revision>v.revision) IS NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ',v.expires || 'T00:00:00','+1 day','-9 hours')
                      WHEN strftime('%Y-%m-%dT%H:%M:%fZ',v.expires || 'T00:00:00','+1 day','-9 hours') < (SELECT min(strftime('%Y-%m-%dT%H:%M:%fZ',n.effective || 'T00:00:00','-9 hours')) FROM policy_versions n JOIN policy_decisions nd ON nd.version_id=n.id AND nd.outcome='approved' WHERE n.code=v.code AND n.revision>v.revision) THEN strftime('%Y-%m-%dT%H:%M:%fZ',v.expires || 'T00:00:00','+1 day','-9 hours')
                      ELSE (SELECT min(strftime('%Y-%m-%dT%H:%M:%fZ',n.effective || 'T00:00:00','-9 hours')) FROM policy_versions n JOIN policy_decisions nd ON nd.version_id=n.id AND nd.outcome='approved' WHERE n.code=v.code AND n.revision>v.revision) END
               ELSE NULL END AS ended_at
        FROM policy_versions v
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
  } else if (kind === 'asset') {
    add({
      sql: `SELECT 'assets' AS table_name, e.id AS id, e.ended_at AS ended_at FROM (
        SELECT a.id, re.ended_at AS ended_at
        FROM assets a JOIN retention_ends re
          ON re.table_name='assets' AND re.target_id=a.id
        WHERE a.status='retired'
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    add({
      sql: `SELECT 'asset_contracts' AS table_name, e.id AS id, e.ended_at AS ended_at FROM (
        SELECT id,
          CASE WHEN expires_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
               THEN strftime('%Y-%m-%dT%H:%M:%fZ',expires_on || 'T00:00:00','+1 day','-9 hours') ELSE expires_on END AS ended_at
        FROM asset_contracts
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    add({
      sql: `SELECT 'saas_licenses' AS table_name, e.id AS id, e.ended_at AS ended_at FROM (
        SELECT l.id, re.ended_at AS ended_at
        FROM saas_licenses l JOIN retention_ends re
          ON re.table_name='saas_licenses' AND re.target_id=l.id
        WHERE l.active=0
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    if (tables?.has('surf_counts')) {
      add({
        sql: `SELECT 'surf_counts' AS table_name, id AS id, closed AS ended_at
          FROM surf_counts WHERE closed IS NOT NULL AND closed <= ?`,
      });
    }
  } else if (kind === 'settings') {
    for (const [table, timeColumn, keyColumn] of [
      ['assist_external_approvals', 'created_at', 'version'],
      ['assist_modes', 'created_at', 'version'],
      ['assist_reply_policies', 'created_at', 'version'],
      ['assist_routing_policies', 'created_at', 'version'],
      ['automation_revisions', 'published_at', 'revision'],
      ['sla_calendar_revisions', 'created_at', 'revision'],
      ['assist_watch_stops', 'stopped_at', 'version'],
      ['assist_watch_reviews', 'reviewed_at', 'version'],
    ] as const) {
      add(versionPart(table, timeColumn, keyColumn));
    }
    add({
      sql: `SELECT 'external_stops' AS table_name, e.id AS id, e.ended_at AS ended_at FROM (
        SELECT CAST(v.version AS TEXT) AS id,
          (SELECT n.created_at FROM external_stops n
            WHERE n.version=(SELECT min(x.version) FROM external_stops x
              WHERE x.kind=v.kind AND x.target=v.target AND x.version>v.version)) AS ended_at
        FROM external_stops v
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    add({
      sql: `SELECT 'catalog_revisions' AS table_name, e.id AS id, e.ended_at AS ended_at FROM (
        SELECT v.item_id || ':' || v.revision AS id,
          (SELECT n.created_at FROM catalog_revisions n
            WHERE n.item_id=v.item_id AND n.revision=(SELECT min(r.revision)
              FROM catalog_revisions r WHERE r.item_id=v.item_id AND r.revision>v.revision)) AS ended_at
        FROM catalog_revisions v
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    add({
      sql: `SELECT 'fulfillment_templates' AS table_name, e.id AS id, e.ended_at AS ended_at FROM (
        SELECT v.item_id || ':' || v.revision AS id,
          (SELECT n.created_at FROM fulfillment_templates n
            WHERE n.item_id=v.item_id AND n.revision=(SELECT min(r.revision)
              FROM fulfillment_templates r WHERE r.item_id=v.item_id AND r.revision>v.revision)) AS ended_at
        FROM fulfillment_templates v
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
    for (const part of [
      activePart('support_groups', 't.id', 't.id', 't.active=0'),
      activePart('reply_templates', 't.id', 't.id', 't.active=0'),
      activePart('ticket_schedules', 't.id', 't.id', 't.active=0'),
      activePart('delivery_destinations', "t.user_id || ':' || t.channel",
        "t.user_id || ':' || t.channel", 't.active=0'),
      activePart('report_recipients', 't.user_id', 't.user_id', 't.active=0'),
      activePart('oncall_rotations', 't.group_id', 't.group_id', 't.active=0'),
      activePart('support_proposal_templates', 't.id', 't.id', 't.active=0'),
      activePart('sla_category_routes', 't.category', 't.category', 't.active=0'),
      activePart('sla_policies', 'CAST(t.priority AS TEXT)', 'CAST(t.priority AS TEXT)', 't.active=0'),
      activePart('integration_connections', 't.source', 't.source', "t.status='disabled'"),
      activePart('integration_external_ids', "t.source || ':' || t.resource_type || ':' || t.external_id",
        "t.source || ':' || t.resource_type || ':' || t.external_id", 't.active=0'),
    ]) add(part);
    add({
      sql: `SELECT re.table_name AS table_name, re.target_id AS id, re.ended_at AS ended_at
        FROM retention_ends re WHERE re.table_name IN
          ('surf_df_drafts','surf_df_publications','surf_mock_accounts','surf_mock_apps')
          AND re.ended_at <= ?`,
    });
    add({
      sql: `SELECT 'ticket_labels' AS table_name, l.id AS id, l.created_at AS ended_at
        FROM ticket_labels l WHERE l.created_at <= ?
          AND NOT EXISTS (SELECT 1 FROM ticket_label_links x WHERE x.label_id=l.id)`,
    });
  } else if (kind === 'draft') {
    add(timePart('article_drafts', 'updated_at', 'id'));
    add(timePart('catalog_designer_drafts', 'updated_at', 'item_id'));
    add(timePart('automation_draft', 'updated_at', 'id'));
    add(timePart('monthly_reports', 'generated_at', 'month'));
    if (tables?.has('surf_request_drafts')) add(timePart('surf_request_drafts', 'updated_at', 'id'));
    if (tables?.has('surf_incident_proposals')) {
      add({
        sql: `SELECT 'surf_incident_proposals' AS table_name, id AS id, updated_at AS ended_at
          FROM surf_incident_proposals WHERE state <> 'pending' AND updated_at <= ?`,
      });
    }
  } else if (kind === 'user') {
    add({
      sql: `SELECT 'users' AS table_name, e.id AS id, e.ended_at AS ended_at FROM (
        SELECT u.id, re.ended_at AS ended_at
        FROM users u JOIN retention_ends re
          ON re.table_name='users' AND re.target_id=u.id
        WHERE u.active=0 AND u.id <> 'system-scheduler'
      ) e WHERE e.ended_at IS NOT NULL AND e.ended_at <= ?`,
    });
  } else if (kind === 'audit') {
    add({
      sql: `SELECT 'operations' AS table_name, o.event_id AS id, o.occurred_at AS ended_at
        FROM operations o WHERE o.occurred_at <= ?${operationReferenceExclusions(tables)}`,
    });
    for (const [table, timeColumn, idExpr] of [
      ['access_events', 'occurred_at', 'correlation_id'],
      ['governance_access_events', 'occurred_at', 'id'],
      ['governance_auditor_grants', 'created_at', 'id'],
      ['governance_auditor_revocations', 'created_at', 'id'],
      ['governance_reviews', 'created_at', 'id'],
      ['governance_review_subjects', 'created_at', 'id'],
      ['governance_review_decisions', 'decided_at', 'id'],
      ['governance_review_events', 'occurred_at', 'id'],
      ['governance_review_completions', 'completed_at', 'id'],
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
      sql: `SELECT 'integration_conflicts' AS table_name, id AS id, resolved_at AS ended_at
        FROM integration_conflicts WHERE state='resolved' AND resolved_at IS NOT NULL AND resolved_at <= ?`,
    });
    add({
      sql: `SELECT 'integration_jobs' AS table_name, id AS id, updated_at AS ended_at
        FROM integration_jobs WHERE state IN ('succeeded','failed') AND updated_at <= ?`,
    });
    add(timePart('integration_sync_runs', 'finished_at'));
    add(timePart('integration_test_runs', 'finished_at'));
    add({
      sql: `SELECT 'delivery_events' AS table_name, e.id AS id, e.created_at AS ended_at
        FROM delivery_events e
        WHERE e.created_at <= ? AND NOT ${targetExists('e.aggregate_type', 'e.aggregate_id')}`,
    });
    add({
      sql: `SELECT 'delivery_messages' AS table_name, m.id AS id,
          CASE WHEN m.status='delivered' THEN COALESCE(m.delivered_at,m.updated_at) ELSE m.updated_at END AS ended_at
        FROM delivery_messages m
        WHERE m.status IN ('delivered','failed')
          AND CASE WHEN m.status='delivered' THEN COALESCE(m.delivered_at,m.updated_at) ELSE m.updated_at END <= ?
          AND NOT ${targetExists('m.target_type', 'm.target_id')}`,
    });
    add({
      sql: `SELECT 'report_mailings' AS table_name, r.month || ':' || r.user_id AS id, r.sent_at AS ended_at
        FROM report_mailings r
        WHERE r.sent_at <= ?
          AND NOT EXISTS (SELECT 1 FROM monthly_reports m WHERE m.month=r.month)`,
    });
    add({
      sql: `SELECT 'inbox_reads' AS table_name, r.user_id || ':' || r.target_type || ':' || r.target_id AS id,
          r.read_at AS ended_at
        FROM inbox_reads r
        WHERE r.read_at <= ? AND NOT ${targetExists('r.target_type', 'r.target_id')}`,
    });
    add({
      sql: `SELECT 'policy_review_reads' AS table_name,
          r.user_id || ':' || r.version_id || ':' || r.seq AS id, r.read_at AS ended_at
        FROM policy_review_reads r
        WHERE r.read_at <= ?
          AND NOT EXISTS (SELECT 1 FROM policy_versions v WHERE v.id=r.version_id)`,
    });
    add({
      sql: `SELECT 'chat_threads' AS table_name,
          t.source || ':' || t.user_id || ':' || t.thread_key AS id, t.created_at AS ended_at
        FROM chat_threads t
        WHERE t.created_at <= ? AND NOT ${targetExists('t.target_type', 't.target_id')}`,
    });
    if (tables?.has('surf_expiry_mail')) {
      add({
        sql: `SELECT 'surf_expiry_mail' AS table_name,
            m.contract_id || ':' || m.version || ':' || m.recipient || ':' || m.group_id AS id,
            m.sent_at AS ended_at
          FROM surf_expiry_mail m
          WHERE m.sent_at <= ?
            AND NOT EXISTS (SELECT 1 FROM asset_contracts c WHERE c.id=m.contract_id)`,
      });
    }
    if (tables?.has('surf_count_mail')) {
      add({
        sql: `SELECT 'surf_count_mail' AS table_name,
            m.campaign || ':' || m.asset || ':' || m.revision || ':' || m.kind AS id,
            m.sent AS ended_at
          FROM surf_count_mail m
          WHERE m.sent <= ?
            AND NOT EXISTS (SELECT 1 FROM surf_count_items i
              WHERE i.campaign=m.campaign AND i.asset=m.asset)`,
      });
    }
    if (tables?.has('surf_intune_runs')) {
      add({
        sql: `SELECT 'surf_intune_runs' AS table_name, day AS id, collected AS ended_at
          FROM surf_intune_runs WHERE collected <= ?`,
      });
    }
    if (tables?.has('surf_entra_runs')) {
      add({
        sql: `SELECT 'surf_entra_runs' AS table_name, CAST(revision AS TEXT) AS id, applied_at AS ended_at
          FROM surf_entra_runs WHERE applied_at <= ?`,
      });
    }
  } else if (kind === 'temporary') {
    raw.push(...temporaryRootParts(cutoffMs, tables));
  }
  return raw;
}

export function expiredRootsQueries(
  kind: RetentionKind, cutoff: string,
  options: { tables?: ReadonlySet<string> } = {},
): RetentionQuery[] {
  return rootParts(kind, cutoff, options).map((part) => ({ sql: part.sql, args: part.args }));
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
): Promise<ExpiredRoot[]> {
  const available = tables ?? await existingTables(db);
  const queries = expiredRootsQueries(kind, cutoff, { tables: available });
  const results = queries.length
    ? await db.batch<ExpiredRoot & { table_name?: string }>(queries.map((query) =>
      db.prepare(query.sql).bind(...query.args)))
    : [];
  return results.flatMap((result) => (result.results ?? []).map((row) => ({
    table: String(row.table_name ?? row.table ?? ''),
    id: String(row.id),
    ended_at: String(row.ended_at),
  }))).sort((left, right) =>
    left.ended_at < right.ended_at ? -1 : left.ended_at > right.ended_at ? 1
      : left.table < right.table ? -1 : left.table > right.table ? 1
        : left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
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
  if (tables.has('integration_idp_sessions')) {
    sources.push({
      table: 'integration_idp_sessions', keyColumn: 'token_hash',
      targetSql: `SELECT token_hash FROM integration_idp_sessions
        WHERE expires_at * 1000 <= ? ORDER BY token_hash LIMIT ${limit}`,
      targetArgs: [nowMs],
    });
  }
  if (tables.has('integration_idp_assertions')) {
    sources.push({
      table: 'integration_idp_assertions', keyColumn: 'id',
      targetSql: `SELECT a.id FROM integration_idp_assertions a
        WHERE a.expires_at * 1000 <= ?
          AND NOT EXISTS (SELECT 1 FROM integration_idp_sessions s
            WHERE s.assertion_id=a.id AND s.expires_at * 1000 > ?)
        ORDER BY a.id LIMIT ${limit}`,
      targetArgs: [nowMs, nowMs],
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

export function temporaryCountedQuery(
  tables: ReadonlySet<string>, nowMs: number,
): RetentionQuery {
  return countFromParts(temporaryRootParts(nowMs, tables));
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

export async function retentionScan(
  ctx: Context, options: { now?: number | string | Date } = {},
) {
  if (ctx.actor.role !== 'admin') forbidden();
  await scanOptions(ctx);
  const nowMs = options.now === undefined ? Date.now()
    : options.now instanceof Date ? options.now.getTime()
      : typeof options.now === 'number' ? options.now : Date.parse(options.now);
  if (!Number.isFinite(nowMs)) throw new Error('Invalid retention time');
  const nowIso = new Date(nowMs).toISOString();
  const { day, start, end } = jstDayBounds(nowMs);

  const done = await statement(ctx, `SELECT occurred_at FROM operations
    WHERE action='retention.run' AND occurred_at >= ? AND occurred_at < ? AND occurred_at <= ?
    ORDER BY occurred_at DESC LIMIT 1`, start, end, nowIso).first<{ occurred_at: string }>();
  if (done) {
    return json({
      operationId: null, targetId: 'retention:scan', replay: false,
      evaluatedAt: nowIso, day, skipped: true, clockSkipped: false, counts: {},
    });
  }
  const previous = await statement(ctx, `SELECT occurred_at FROM operations
    WHERE action='retention.run' AND occurred_at <= ?
    ORDER BY occurred_at DESC LIMIT 1`, nowIso)
    .first<{ occurred_at: string }>();
  const clockSkipped = Boolean(previous
    && nowMs - Date.parse(previous.occurred_at) >= CLOCK_SKIP_DAYS * DAY_MS);

  const policyRows = (await statement(ctx, `SELECT id,label,retention_days,disposition,
    tables_json,basis,legal_status FROM governance_retention_policies ORDER BY id`)
    .all<RetentionPolicyRow>()).results ?? [];
  const tables = await existingTables(ctx.db);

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
      write: (event) => deleteSources.map((source) =>
        statement(ctx, `DELETE FROM ${source.table} WHERE ${source.keyColumn} IN (${source.targetSql}) AND ${committed}`,
          ...source.targetArgs, event)),
    });
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) {
      const exists = await statement(ctx, `SELECT 1 FROM operations
        WHERE action='retention.run' AND occurred_at >= ? AND occurred_at < ?
          AND occurred_at <= ? LIMIT 1`,
        start, end, nowIso).first();
      if (exists) {
        return json({
          operationId: null, targetId: 'retention:scan', replay: false,
          evaluatedAt: nowIso, day, skipped: true, clockSkipped: false, counts: {},
        });
      }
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
  return json({
    operationId: result.operationId,
    targetId: result.targetId,
    replay: result.replay,
    evaluatedAt: nowIso,
    day,
    skipped: false,
    clockSkipped,
    counts: perKind,
  });
}
