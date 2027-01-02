-- Issue #58: retention deletion state, pending files and conditional delete guards.
--
-- This migration is safe to re-run after a partial failure: tables use
-- IF NOT EXISTS, the singleton state row uses INSERT OR IGNORE and the
-- unconditional delete guards are dropped and recreated with the same names,
-- messages and timing plus the retention_expired row check.

CREATE TABLE IF NOT EXISTS retention_expired (
  table_name TEXT NOT NULL,
  row_key TEXT NOT NULL,
  PRIMARY KEY (table_name, row_key)
);
CREATE TABLE IF NOT EXISTS retention_checks (
  ok INTEGER NOT NULL CHECK(ok=1)
);
CREATE TABLE IF NOT EXISTS retention_state (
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
);
INSERT OR IGNORE INTO retention_state(singleton,updated_at)
  VALUES (1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
CREATE TABLE IF NOT EXISTS retention_files (
  object_key TEXT PRIMARY KEY NOT NULL,
  queued_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
  last_attempt_at TEXT,
  claim TEXT
);
CREATE TABLE IF NOT EXISTS retention_erased (
  user_id TEXT PRIMARY KEY NOT NULL,
  erased_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS retention_support_proposal_event_ticket
  ON support_proposal_events(ticket_id);

DROP TRIGGER IF EXISTS absence_handover_no_delete;
CREATE TRIGGER IF NOT EXISTS absence_handover_no_delete BEFORE DELETE ON absence_handovers
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='absence_handovers' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only absence handovers'); END;

DROP TRIGGER IF EXISTS no_access_event_delete;
CREATE TRIGGER IF NOT EXISTS no_access_event_delete BEFORE DELETE ON access_events
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='access_events' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only access events'); END;

DROP TRIGGER IF EXISTS agent_absence_no_delete;
CREATE TRIGGER IF NOT EXISTS agent_absence_no_delete BEFORE DELETE ON agent_absences
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='agent_absences' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Absences are cancelled, not deleted'); END;

DROP TRIGGER IF EXISTS article_review_no_delete;
CREATE TRIGGER IF NOT EXISTS article_review_no_delete BEFORE DELETE ON article_reviews
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='article_reviews' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only article reviews'); END;

DROP TRIGGER IF EXISTS asset_history_no_delete;
CREATE TRIGGER IF NOT EXISTS asset_history_no_delete BEFORE DELETE ON asset_history
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='asset_history' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only asset history'); END;

DROP TRIGGER IF EXISTS assist_api_usage_no_delete;
CREATE TRIGGER IF NOT EXISTS assist_api_usage_no_delete BEFORE DELETE ON assist_api_usage
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_api_usage' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;

DROP TRIGGER IF EXISTS assist_dialog_turn_keep;
CREATE TRIGGER IF NOT EXISTS assist_dialog_turn_keep BEFORE DELETE ON assist_dialog_turns
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_dialog_turns' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Immutable dialogue'); END;

DROP TRIGGER IF EXISTS assist_receipt_no_delete;
CREATE TRIGGER IF NOT EXISTS assist_receipt_no_delete BEFORE DELETE ON assist_escalation_receipts
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_escalation_receipts' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only transfer receipts'); END;

DROP TRIGGER IF EXISTS assist_escalation_no_delete;
CREATE TRIGGER IF NOT EXISTS assist_escalation_no_delete BEFORE DELETE ON assist_escalations
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_escalations' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only transfers'); END;

DROP TRIGGER IF EXISTS assist_external_approval_no_delete;
CREATE TRIGGER IF NOT EXISTS assist_external_approval_no_delete BEFORE DELETE ON assist_external_approvals
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_external_approvals' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only external approvals'); END;

DROP TRIGGER IF EXISTS assist_knowledge_no_delete;
CREATE TRIGGER IF NOT EXISTS assist_knowledge_no_delete BEFORE DELETE ON assist_knowledge_runs
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_knowledge_runs' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Permanent knowledge run'); END;

DROP TRIGGER IF EXISTS assist_mode_keep;
CREATE TRIGGER IF NOT EXISTS assist_mode_keep BEFORE DELETE ON assist_modes
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_modes' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Permanent Assist mode'); END;

DROP TRIGGER IF EXISTS assist_evaluation_keep;
CREATE TRIGGER IF NOT EXISTS assist_evaluation_keep BEFORE DELETE ON assist_reply_evaluations
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_reply_evaluations' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only evaluation'); END;

DROP TRIGGER IF EXISTS assist_reply_no_delete;
CREATE TRIGGER IF NOT EXISTS assist_reply_no_delete BEFORE DELETE ON assist_reply_jobs
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_reply_jobs' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Permanent reply job'); END;

DROP TRIGGER IF EXISTS assist_outcome_no_delete;
CREATE TRIGGER IF NOT EXISTS assist_outcome_no_delete BEFORE DELETE ON assist_reply_outcomes
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_reply_outcomes' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only reply outcomes'); END;

DROP TRIGGER IF EXISTS assist_reply_policy_no_delete;
CREATE TRIGGER IF NOT EXISTS assist_reply_policy_no_delete BEFORE DELETE ON assist_reply_policies
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_reply_policies' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only reply policies'); END;

DROP TRIGGER IF EXISTS assist_reply_reviews_keep;
CREATE TRIGGER IF NOT EXISTS assist_reply_reviews_keep BEFORE DELETE ON assist_reply_reviews
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_reply_reviews' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only review'); END;

DROP TRIGGER IF EXISTS assist_policy_no_delete;
CREATE TRIGGER IF NOT EXISTS assist_policy_no_delete BEFORE DELETE ON assist_routing_policies
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_routing_policies' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only routing policies'); END;

DROP TRIGGER IF EXISTS assist_shadow_keep;
CREATE TRIGGER IF NOT EXISTS assist_shadow_keep BEFORE DELETE ON assist_shadow_cases
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_shadow_cases' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Permanent observation'); END;

DROP TRIGGER IF EXISTS assist_watch_cases_no_delete;
CREATE TRIGGER IF NOT EXISTS assist_watch_cases_no_delete BEFORE DELETE ON assist_watch_cases
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_watch_cases' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;

DROP TRIGGER IF EXISTS assist_watch_reviews_no_delete;
CREATE TRIGGER IF NOT EXISTS assist_watch_reviews_no_delete BEFORE DELETE ON assist_watch_reviews
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_watch_reviews' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;

DROP TRIGGER IF EXISTS assist_watch_signals_no_delete;
CREATE TRIGGER IF NOT EXISTS assist_watch_signals_no_delete BEFORE DELETE ON assist_watch_signals
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_watch_signals' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;

DROP TRIGGER IF EXISTS assist_watch_stops_no_delete;
CREATE TRIGGER IF NOT EXISTS assist_watch_stops_no_delete BEFORE DELETE ON assist_watch_stops
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='assist_watch_stops' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;

DROP TRIGGER IF EXISTS attachment_no_delete;
CREATE TRIGGER IF NOT EXISTS attachment_no_delete BEFORE DELETE ON attachments
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='attachments' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only attachments'); END;

DROP TRIGGER IF EXISTS automation_revision_no_delete;
CREATE TRIGGER IF NOT EXISTS automation_revision_no_delete BEFORE DELETE ON automation_revisions
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='automation_revisions' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only automation revisions'); END;

DROP TRIGGER IF EXISTS automation_result_no_delete;
CREATE TRIGGER IF NOT EXISTS automation_result_no_delete BEFORE DELETE ON automation_run_results
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='automation_run_results' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only automation results'); END;

DROP TRIGGER IF EXISTS automation_run_no_delete;
CREATE TRIGGER IF NOT EXISTS automation_run_no_delete BEFORE DELETE ON automation_runs
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='automation_runs' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only automation runs'); END;

DROP TRIGGER IF EXISTS catalog_delegation_no_delete;
CREATE TRIGGER IF NOT EXISTS catalog_delegation_no_delete BEFORE DELETE ON catalog_approval_delegations
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='catalog_approval_delegations' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only approval delegations'); END;

DROP TRIGGER IF EXISTS catalog_approval_no_delete;
CREATE TRIGGER IF NOT EXISTS catalog_approval_no_delete BEFORE DELETE ON catalog_approvals
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='catalog_approvals' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only approval receipts'); END;

DROP TRIGGER IF EXISTS catalog_request_step_no_delete;
CREATE TRIGGER IF NOT EXISTS catalog_request_step_no_delete BEFORE DELETE ON catalog_request_steps
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='catalog_request_steps' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only request steps'); END;

DROP TRIGGER IF EXISTS catalog_revision_no_delete;
CREATE TRIGGER IF NOT EXISTS catalog_revision_no_delete BEFORE DELETE ON catalog_revisions
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='catalog_revisions' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only catalog revisions'); END;

DROP TRIGGER IF EXISTS catalog_submission_no_delete;
CREATE TRIGGER IF NOT EXISTS catalog_submission_no_delete BEFORE DELETE ON catalog_submissions
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='catalog_submissions' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only request submissions'); END;

DROP TRIGGER IF EXISTS change_approval_no_delete;
CREATE TRIGGER IF NOT EXISTS change_approval_no_delete BEFORE DELETE ON change_approvals
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='change_approvals' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only change approvals'); END;

DROP TRIGGER IF EXISTS change_backout_no_delete;
CREATE TRIGGER IF NOT EXISTS change_backout_no_delete BEFORE DELETE ON change_backouts
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='change_backouts' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only change backouts'); END;

DROP TRIGGER IF EXISTS change_decision_no_delete;
CREATE TRIGGER IF NOT EXISTS change_decision_no_delete BEFORE DELETE ON change_decisions
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='change_decisions' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only change decisions'); END;

DROP TRIGGER IF EXISTS change_result_no_delete;
CREATE TRIGGER IF NOT EXISTS change_result_no_delete BEFORE DELETE ON change_results
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='change_results' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only change results'); END;

DROP TRIGGER IF EXISTS change_review_no_delete;
CREATE TRIGGER IF NOT EXISTS change_review_no_delete BEFORE DELETE ON change_reviews
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='change_reviews' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only change reviews'); END;

DROP TRIGGER IF EXISTS change_revision_no_delete;
CREATE TRIGGER IF NOT EXISTS change_revision_no_delete BEFORE DELETE ON change_revisions
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='change_revisions' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only change revisions'); END;

DROP TRIGGER IF EXISTS ci_change_activity_no_delete;
CREATE TRIGGER IF NOT EXISTS ci_change_activity_no_delete BEFORE DELETE ON ci_change_activity
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='ci_change_activity' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only CI change activity'); END;

DROP TRIGGER IF EXISTS delivery_attempt_no_delete;
CREATE TRIGGER IF NOT EXISTS delivery_attempt_no_delete BEFORE DELETE ON delivery_attempts
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='delivery_attempts' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only delivery attempts'); END;

DROP TRIGGER IF EXISTS delivery_dispatch_no_delete;
CREATE TRIGGER IF NOT EXISTS delivery_dispatch_no_delete BEFORE DELETE ON delivery_event_dispatches
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='delivery_event_dispatches' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only delivery dispatches'); END;

DROP TRIGGER IF EXISTS delivery_event_no_delete;
CREATE TRIGGER IF NOT EXISTS delivery_event_no_delete BEFORE DELETE ON delivery_events
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='delivery_events' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only delivery events'); END;

DROP TRIGGER IF EXISTS delivery_work_job_event_no_delete;
CREATE TRIGGER IF NOT EXISTS delivery_work_job_event_no_delete BEFORE DELETE ON delivery_work_job_events
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='delivery_work_job_events' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only work job events'); END;

DROP TRIGGER IF EXISTS external_stop_keep;
CREATE TRIGGER IF NOT EXISTS external_stop_keep BEFORE DELETE ON external_stops
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='external_stops' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Permanent external stop'); END;

DROP TRIGGER IF EXISTS fulfillment_template_no_delete;
CREATE TRIGGER IF NOT EXISTS fulfillment_template_no_delete BEFORE DELETE ON fulfillment_templates
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='fulfillment_templates' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only fulfillment templates'); END;

DROP TRIGGER IF EXISTS governance_access_no_delete;
CREATE TRIGGER IF NOT EXISTS governance_access_no_delete
BEFORE DELETE ON governance_access_events
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='governance_access_events' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only governance access evidence'); END;

DROP TRIGGER IF EXISTS governance_auditor_grant_no_delete;
CREATE TRIGGER IF NOT EXISTS governance_auditor_grant_no_delete
BEFORE DELETE ON governance_auditor_grants
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='governance_auditor_grants' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only auditor grants'); END;

DROP TRIGGER IF EXISTS governance_auditor_revocation_no_delete;
CREATE TRIGGER IF NOT EXISTS governance_auditor_revocation_no_delete
BEFORE DELETE ON governance_auditor_revocations
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='governance_auditor_revocations' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only auditor revocations'); END;

DROP TRIGGER IF EXISTS governance_restore_check_no_delete;
CREATE TRIGGER IF NOT EXISTS governance_restore_check_no_delete
BEFORE DELETE ON governance_restore_checks
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='governance_restore_checks' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only restore comparison checks'); END;

DROP TRIGGER IF EXISTS governance_completion_no_delete;
CREATE TRIGGER IF NOT EXISTS governance_completion_no_delete
BEFORE DELETE ON governance_review_completions
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='governance_review_completions' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only governance completions'); END;

DROP TRIGGER IF EXISTS governance_decision_no_delete;
CREATE TRIGGER IF NOT EXISTS governance_decision_no_delete
BEFORE DELETE ON governance_review_decisions
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='governance_review_decisions' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only governance decisions'); END;

DROP TRIGGER IF EXISTS governance_review_event_no_delete;
CREATE TRIGGER IF NOT EXISTS governance_review_event_no_delete
BEFORE DELETE ON governance_review_events
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='governance_review_events' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only governance review events'); END;

DROP TRIGGER IF EXISTS governance_subject_no_delete;
CREATE TRIGGER IF NOT EXISTS governance_subject_no_delete
BEFORE DELETE ON governance_review_subjects
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='governance_review_subjects' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only governance subject snapshots'); END;

DROP TRIGGER IF EXISTS governance_review_no_delete;
CREATE TRIGGER IF NOT EXISTS governance_review_no_delete
BEFORE DELETE ON governance_reviews
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='governance_reviews' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Governance reviews cannot be deleted'); END;

DROP TRIGGER IF EXISTS integration_ai_query_no_delete;
CREATE TRIGGER IF NOT EXISTS integration_ai_query_no_delete BEFORE DELETE ON integration_ai_queries
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='integration_ai_queries' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only AI query receipts'); END;

DROP TRIGGER IF EXISTS integration_inbound_no_delete;
CREATE TRIGGER IF NOT EXISTS integration_inbound_no_delete BEFORE DELETE ON integration_inbound_messages
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='integration_inbound_messages' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only inbound integration messages'); END;

DROP TRIGGER IF EXISTS integration_job_event_no_delete;
CREATE TRIGGER IF NOT EXISTS integration_job_event_no_delete BEFORE DELETE ON integration_job_events
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='integration_job_events' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only integration job events'); END;

DROP TRIGGER IF EXISTS integration_sync_run_no_delete;
CREATE TRIGGER IF NOT EXISTS integration_sync_run_no_delete BEFORE DELETE ON integration_sync_runs
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='integration_sync_runs' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only integration sync runs'); END;

DROP TRIGGER IF EXISTS integration_test_run_no_delete;
CREATE TRIGGER IF NOT EXISTS integration_test_run_no_delete BEFORE DELETE ON integration_test_runs
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='integration_test_runs' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only integration test runs'); END;

DROP TRIGGER IF EXISTS monthly_report_no_delete;
CREATE TRIGGER IF NOT EXISTS monthly_report_no_delete BEFORE DELETE ON monthly_reports
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='monthly_reports' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Monthly reports are fixed once'); END;

DROP TRIGGER IF EXISTS oncall_rotation_no_delete;
CREATE TRIGGER IF NOT EXISTS oncall_rotation_no_delete BEFORE DELETE ON oncall_rotations
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='oncall_rotations' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'On-call rotations are turned off, not deleted'); END;

DROP TRIGGER IF EXISTS no_operation_delete;
CREATE TRIGGER IF NOT EXISTS no_operation_delete BEFORE DELETE ON operations
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='operations' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only operations'); END;

DROP TRIGGER IF EXISTS outage_update_no_delete;
CREATE TRIGGER IF NOT EXISTS outage_update_no_delete BEFORE DELETE ON outage_updates
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='outage_updates' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only outage updates'); END;

DROP TRIGGER IF EXISTS outage_no_delete;
CREATE TRIGGER IF NOT EXISTS outage_no_delete BEFORE DELETE ON outages
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='outages' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Outages are resolved, not deleted'); END;

DROP TRIGGER IF EXISTS policy_auto_jobs_keep;
CREATE TRIGGER IF NOT EXISTS policy_auto_jobs_keep BEFORE DELETE ON policy_auto_jobs
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='policy_auto_jobs' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Permanent policy reply'); END;

DROP TRIGGER IF EXISTS policy_outcome_keep;
CREATE TRIGGER IF NOT EXISTS policy_outcome_keep BEFORE DELETE ON policy_auto_outcomes
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='policy_auto_outcomes' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Permanent policy outcome'); END;

DROP TRIGGER IF EXISTS policy_correction_keep;
CREATE TRIGGER IF NOT EXISTS policy_correction_keep BEFORE DELETE ON policy_corrections
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='policy_corrections' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Permanent correction'); END;

DROP TRIGGER IF EXISTS policy_reply_grants_keep;
CREATE TRIGGER IF NOT EXISTS policy_reply_grants_keep BEFORE DELETE ON policy_reply_grants
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='policy_reply_grants' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Permanent clause decision'); END;

DROP TRIGGER IF EXISTS policy_reply_stop_keep;
CREATE TRIGGER IF NOT EXISTS policy_reply_stop_keep BEFORE DELETE ON policy_reply_stops
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='policy_reply_stops' AND e.row_key=json_array(OLD.article_id,OLD.version))
BEGIN SELECT RAISE(ABORT,'Permanent policy stop'); END;

DROP TRIGGER IF EXISTS policy_review_keep;
CREATE TRIGGER IF NOT EXISTS policy_review_keep BEFORE DELETE ON policy_review_events
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='policy_review_events' AND e.row_key=json_array(OLD.version_id,OLD.seq))
BEGIN SELECT RAISE(ABORT,'Permanent policy review'); END;

DROP TRIGGER IF EXISTS reply_template_use_no_delete;
CREATE TRIGGER IF NOT EXISTS reply_template_use_no_delete BEFORE DELETE ON reply_template_uses
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='reply_template_uses' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'reply template uses are append-only'); END;

DROP TRIGGER IF EXISTS report_mailing_no_delete;
CREATE TRIGGER IF NOT EXISTS report_mailing_no_delete BEFORE DELETE ON report_mailings
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='report_mailings' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only report mailings'); END;

DROP TRIGGER IF EXISTS report_recipient_no_delete;
CREATE TRIGGER IF NOT EXISTS report_recipient_no_delete BEFORE DELETE ON report_recipients
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='report_recipients' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Report recipients are turned off, not deleted'); END;

DROP TRIGGER IF EXISTS restore_report_no_delete;
CREATE TRIGGER IF NOT EXISTS restore_report_no_delete BEFORE DELETE ON restore_reports
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='restore_reports' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only restore reports'); END;

DROP TRIGGER IF EXISTS saas_seat_no_delete;
CREATE TRIGGER IF NOT EXISTS saas_seat_no_delete BEFORE DELETE ON saas_license_assignments
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='saas_license_assignments' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Seat assignments are released, not deleted'); END;

DROP TRIGGER IF EXISTS saas_license_no_delete;
CREATE TRIGGER IF NOT EXISTS saas_license_no_delete BEFORE DELETE ON saas_licenses
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='saas_licenses' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Licenses are deactivated, not deleted'); END;

DROP TRIGGER IF EXISTS sla_calendar_revision_no_delete;
CREATE TRIGGER IF NOT EXISTS sla_calendar_revision_no_delete BEFORE DELETE ON sla_calendar_revisions
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='sla_calendar_revisions' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only SLA calendar revisions'); END;

DROP TRIGGER IF EXISTS support_proposal_event_no_delete;
CREATE TRIGGER IF NOT EXISTS support_proposal_event_no_delete BEFORE DELETE ON support_proposal_events
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='support_proposal_events' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only support proposal events'); END;

DROP TRIGGER IF EXISTS ticket_assist_review_no_delete;
CREATE TRIGGER IF NOT EXISTS ticket_assist_review_no_delete BEFORE DELETE ON ticket_assist_reviews
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='ticket_assist_reviews' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only assist reviews'); END;

DROP TRIGGER IF EXISTS ticket_merge_relation_no_delete;
CREATE TRIGGER IF NOT EXISTS ticket_merge_relation_no_delete
BEFORE DELETE ON ticket_merge_relations
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='ticket_merge_relations' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only ticket merge relations'); END;

DROP TRIGGER IF EXISTS ticket_merge_no_delete;
CREATE TRIGGER IF NOT EXISTS ticket_merge_no_delete BEFORE DELETE ON ticket_merges
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='ticket_merges' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only ticket merges'); END;

DROP TRIGGER IF EXISTS ticket_schedule_run_no_delete;
CREATE TRIGGER IF NOT EXISTS ticket_schedule_run_no_delete BEFORE DELETE ON ticket_schedule_runs
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='ticket_schedule_runs' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only'); END;

DROP TRIGGER IF EXISTS ticket_schedule_no_delete;
CREATE TRIGGER IF NOT EXISTS ticket_schedule_no_delete BEFORE DELETE ON ticket_schedules
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='ticket_schedules' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Schedules are deactivated, not deleted'); END;

DROP TRIGGER IF EXISTS ticket_sla_event_no_delete;
CREATE TRIGGER IF NOT EXISTS ticket_sla_event_no_delete BEFORE DELETE ON ticket_sla_events
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='ticket_sla_events' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only ticket SLA events'); END;

DROP TRIGGER IF EXISTS ticket_survey_no_delete;
CREATE TRIGGER IF NOT EXISTS ticket_survey_no_delete BEFORE DELETE ON ticket_surveys
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='ticket_surveys' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only ticket surveys'); END;

DROP TRIGGER IF EXISTS ticket_task_no_delete;
CREATE TRIGGER IF NOT EXISTS ticket_task_no_delete BEFORE DELETE ON ticket_tasks
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='ticket_tasks' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT, 'Append-only ticket tasks'); END;

-- A draft can be deleted long before the edition it became. Keep only what the
-- edition still needs: that someone else approved it, and the policy sources it
-- was checked against. The row goes with the edition.
CREATE TABLE IF NOT EXISTS article_version_checks (
  article_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  reviewed INTEGER NOT NULL DEFAULT 0 CHECK(reviewed IN (0,1)),
  sources TEXT CHECK(sources IS NULL OR (json_valid(sources) AND json_type(sources)='array')),
  PRIMARY KEY (article_id, version),
  FOREIGN KEY (article_id, version) REFERENCES article_versions(article_id, version) ON DELETE CASCADE
);

CREATE TRIGGER IF NOT EXISTS article_review_keep_check BEFORE DELETE ON article_reviews
WHEN OLD.decision='approve' AND OLD.published_version IS NOT NULL
BEGIN
  INSERT INTO article_version_checks(article_id,version,reviewed,sources)
    SELECT k.article_id,k.version,d.author_id<>OLD.reviewer_id,
      (SELECT i.sources FROM policy_impact_drafts i WHERE i.draft_id=d.id)
    FROM article_drafts d JOIN article_versions k ON k.article_id=d.article_id AND k.version=OLD.published_version
    WHERE d.id=OLD.draft_id
    ON CONFLICT(article_id,version) DO UPDATE SET reviewed=max(reviewed,excluded.reviewed),
      sources=coalesce(excluded.sources,sources);
END;

CREATE TRIGGER IF NOT EXISTS policy_impact_draft_keep_check BEFORE DELETE ON policy_impact_drafts
BEGIN
  INSERT INTO article_version_checks(article_id,version,reviewed,sources)
    SELECT k.article_id,k.version,0,OLD.sources
    FROM article_drafts d JOIN article_reviews r ON r.draft_id=d.id AND r.decision='approve'
    JOIN article_versions k ON k.article_id=d.article_id AND k.version=r.published_version
    WHERE d.id=OLD.draft_id
    ON CONFLICT(article_id,version) DO UPDATE SET sources=excluded.sources;
END;

UPDATE governance_retention_policies SET tables_json=json_insert(tables_json,'$[#]','article_version_checks')
  WHERE id='knowledge' AND tables_json NOT LIKE '%"article_version_checks"%';

-- These rows are fixed slots that the screens can only update, never create
-- again. They hold the current setting and are not deleted.
UPDATE governance_retention_policies SET tables_json=(
    SELECT json_group_array(value) FROM json_each(tables_json)
    WHERE value NOT IN ('automation_draft','integration_connections','sla_category_routes','sla_policies'))
  WHERE id IN ('draft','settings');
