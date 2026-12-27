-- Issue #58: retention catalog, ended-date records and the first-phase
-- retention scan support.
--
-- Default periods are stored only in governance_retention_policies. This
-- migration is safe to re-run after a partial failure: tables, indexes and
-- triggers use IF NOT EXISTS and backfills use INSERT OR IGNORE.

CREATE TABLE IF NOT EXISTS retention_ends (
  table_name TEXT NOT NULL,
  target_id TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  PRIMARY KEY (table_name, target_id)
);
CREATE INDEX IF NOT EXISTS retention_ends_due ON retention_ends(table_name, ended_at);
CREATE INDEX IF NOT EXISTS retention_run_day ON operations(occurred_at)
  WHERE action='retention.run';
CREATE INDEX IF NOT EXISTS retention_ticket_parent ON tickets(parent_ticket_id)
  WHERE parent_ticket_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS retention_ticket_merged ON tickets(merged_into_id)
  WHERE merged_into_id IS NOT NULL;

INSERT INTO governance_retention_policies
  (id,label,retention_days,disposition,tables_json,basis,legal_status,created_at,updated_at)
VALUES
  ('ticket','チケット・会話・添付',1825,'delete','["assist_dialog_turns","assist_dialogs","assist_escalation_receipts","assist_escalations","assist_knowledge_runs","assist_reply_evaluations","assist_reply_jobs","assist_reply_outcomes","assist_reply_reviews","assist_routing_jobs","assist_shadow_cases","assist_watch_cases","assist_watch_signals","attachments","automation_run_results","automation_runs","delivery_work_job_events","delivery_work_job_results","delivery_work_jobs","integration_inbound_messages","policy_auto_jobs","policy_auto_outcomes","replies","reply_template_uses","support_proposal_events","support_proposal_runs","surf_case_links","surf_channel_messages","surf_contract_attempts","surf_contract_bindings","surf_contract_jobs","surf_device_attempts","surf_device_jobs","surf_df_jobs","surf_followups","surf_incidents","surf_ticket_links","ticket_assist_reviews","ticket_assist_runs","ticket_intakes","ticket_label_links","ticket_merge_relations","ticket_merges","ticket_sla","ticket_sla_alerts","ticket_sla_due","ticket_sla_events","ticket_sla_pauses","ticket_support_proposals","ticket_surveys","ticket_tasks","tickets"]','2026-12-26 POの決定','provisional',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(id) DO UPDATE SET
  label=excluded.label, retention_days=excluded.retention_days,
  disposition=excluded.disposition, tables_json=excluded.tables_json,
  basis=excluded.basis, legal_status=excluded.legal_status,
  updated_at=excluded.updated_at;

INSERT INTO governance_retention_policies
  (id,label,retention_days,disposition,tables_json,basis,legal_status,created_at,updated_at)
VALUES
  ('request','申請と承認',1825,'delete','["catalog_approvals","catalog_approver_handovers","catalog_request_steps","catalog_requests","catalog_submissions","surf_fulfillment_pins","surf_manager_queue","surf_owner_resets","surf_request_read_holds","surf_request_read_releases","surf_routing_resets"]','2026-12-26 POの決定','provisional',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(id) DO UPDATE SET
  label=excluded.label, retention_days=excluded.retention_days,
  disposition=excluded.disposition, tables_json=excluded.tables_json,
  basis=excluded.basis, legal_status=excluded.legal_status,
  updated_at=excluded.updated_at;

INSERT INTO governance_retention_policies
  (id,label,retention_days,disposition,tables_json,basis,legal_status,created_at,updated_at)
VALUES
  ('change','変更管理・障害告知',1825,'delete','["change_approvals","change_assets","change_backouts","change_decisions","change_results","change_reviews","change_revisions","changes","outage_tickets","outage_updates","outages"]','2026-12-26 POの決定','provisional',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(id) DO UPDATE SET
  label=excluded.label, retention_days=excluded.retention_days,
  disposition=excluded.disposition, tables_json=excluded.tables_json,
  basis=excluded.basis, legal_status=excluded.legal_status,
  updated_at=excluded.updated_at;

INSERT INTO governance_retention_policies
  (id,label,retention_days,disposition,tables_json,basis,legal_status,created_at,updated_at)
VALUES
  ('knowledge','ナレッジ・規程の版',1825,'delete','["article_versions","feedback","policy_clauses","policy_corrections","policy_decisions","policy_reply_grants","policy_reply_stops","policy_review_events","policy_versions","policy_withdrawals"]','2026-12-26 POの決定','provisional',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(id) DO UPDATE SET
  label=excluded.label, retention_days=excluded.retention_days,
  disposition=excluded.disposition, tables_json=excluded.tables_json,
  basis=excluded.basis, legal_status=excluded.legal_status,
  updated_at=excluded.updated_at;

INSERT INTO governance_retention_policies
  (id,label,retention_days,disposition,tables_json,basis,legal_status,created_at,updated_at)
VALUES
  ('asset','資産・機器・契約・ライセンス・棚卸し',1825,'delete','["asset_contracts","asset_relations","asset_tickets","assets","saas_license_assignments","saas_licenses","surf_certificates","surf_count_items","surf_counts","surf_equipment","surf_inspections","surf_intune_results","surf_loan_moves","surf_loans","surf_moves","surf_substitutes"]','2026-12-26 POの決定','provisional',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(id) DO UPDATE SET
  label=excluded.label, retention_days=excluded.retention_days,
  disposition=excluded.disposition, tables_json=excluded.tables_json,
  basis=excluded.basis, legal_status=excluded.legal_status,
  updated_at=excluded.updated_at;

INSERT INTO governance_retention_policies
  (id,label,retention_days,disposition,tables_json,basis,legal_status,created_at,updated_at)
VALUES
  ('settings','設定・ひな形・自動化・カタログ・グループ等',1825,'delete','["assist_external_approvals","assist_modes","assist_reply_policies","assist_routing_policies","assist_watch_reviews","assist_watch_stops","automation_revisions","catalog_approval_delegations","catalog_owners","catalog_revisions","delivery_destinations","fulfillment_templates","integration_connections","integration_external_ids","oncall_rotations","reply_templates","report_recipients","sla_calendar_revisions","sla_category_routes","sla_policies","support_groups","support_proposal_templates","surf_df_drafts","surf_df_publications","surf_mock_accounts","surf_mock_apps","ticket_labels","ticket_schedule_runs","ticket_schedules"]','2026-12-26 POの決定','provisional',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(id) DO UPDATE SET
  label=excluded.label, retention_days=excluded.retention_days,
  disposition=excluded.disposition, tables_json=excluded.tables_json,
  basis=excluded.basis, legal_status=excluded.legal_status,
  updated_at=excluded.updated_at;

INSERT INTO governance_retention_policies
  (id,label,retention_days,disposition,tables_json,basis,legal_status,created_at,updated_at)
VALUES
  ('draft','下書き・確定した月次レポート',1825,'delete','["article_drafts","article_reviews","automation_draft","catalog_designer_drafts","monthly_reports","policy_impact_drafts","surf_draft_operations","surf_incident_proposals","surf_proposal_operations","surf_proposal_payloads","surf_proposal_reviews","surf_report_recovery","surf_request_drafts"]','2026-12-26 POの決定','provisional',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(id) DO UPDATE SET
  label=excluded.label, retention_days=excluded.retention_days,
  disposition=excluded.disposition, tables_json=excluded.tables_json,
  basis=excluded.basis, legal_status=excluded.legal_status,
  updated_at=excluded.updated_at;

INSERT INTO governance_retention_policies
  (id,label,retention_days,disposition,tables_json,basis,legal_status,created_at,updated_at)
VALUES
  ('user','利用者とその付属',1825,'delete','["absence_handovers","agent_absences","catalog_managers","catalog_user_handovers","delivery_preferences","integration_ai_preferences","memberships","surf_entra_bindings","surf_scim_users","users"]','2026-12-26 POの決定','provisional',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(id) DO UPDATE SET
  label=excluded.label, retention_days=excluded.retention_days,
  disposition=excluded.disposition, tables_json=excluded.tables_json,
  basis=excluded.basis, legal_status=excluded.legal_status,
  updated_at=excluded.updated_at;

INSERT INTO governance_retention_policies
  (id,label,retention_days,disposition,tables_json,basis,legal_status,created_at,updated_at)
VALUES
  ('audit','監査・照会・変更の履歴・権限棚卸し・復元照合',1825,'delete','["access_events","asset_history","ci_change_activity","governance_access_events","governance_auditor_grants","governance_auditor_revocations","governance_restore_checks","governance_review_completions","governance_review_decisions","governance_review_events","governance_review_subjects","governance_reviews","operation_notes","operations","restore_reports","surf_case_admissions","surf_case_reads","surf_draft_access","surf_external_targets","surf_proposal_access","surf_report_reads"]','2026-12-26 POの決定','provisional',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(id) DO UPDATE SET
  label=excluded.label, retention_days=excluded.retention_days,
  disposition=excluded.disposition, tables_json=excluded.tables_json,
  basis=excluded.basis, legal_status=excluded.legal_status,
  updated_at=excluded.updated_at;

INSERT INTO governance_retention_policies
  (id,label,retention_days,disposition,tables_json,basis,legal_status,created_at,updated_at)
VALUES
  ('record','送信・取り込み・AI利用の記録',1825,'delete','["assist_api_usage","chat_threads","delivery_attempts","delivery_event_dispatches","delivery_events","delivery_messages","delivery_sink","inbox_reads","integration_ai_queries","integration_conflicts","integration_job_events","integration_jobs","integration_sync_runs","integration_test_runs","policy_review_reads","report_mailings","surf_count_mail","surf_entra_runs","surf_expiry_mail","surf_intune_runs","surf_mail_decisions"]','2026-12-26 POの決定','provisional',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(id) DO UPDATE SET
  label=excluded.label, retention_days=excluded.retention_days,
  disposition=excluded.disposition, tables_json=excluded.tables_json,
  basis=excluded.basis, legal_status=excluded.legal_status,
  updated_at=excluded.updated_at;

INSERT INTO governance_retention_policies
  (id,label,retention_days,disposition,tables_json,basis,legal_status,created_at,updated_at)
VALUES
  ('temporary','ログイン状態・回数制限・ロックなど一時データ',30,'delete','["integration_idp_assertions","integration_idp_sessions","local_sessions","surf_case_viewers","surf_contract_locks","surf_draft_payloads","surf_oidc_sessions","surf_oidc_states","surf_scim_requests"]','2026-12-26 POの決定','provisional',strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(id) DO UPDATE SET
  label=excluded.label, retention_days=excluded.retention_days,
  disposition=excluded.disposition, tables_json=excluded.tables_json,
  basis=excluded.basis, legal_status=excluded.legal_status,
  updated_at=excluded.updated_at;

DELETE FROM governance_retention_policies WHERE id NOT IN ('ticket','request','change','knowledge','asset','settings','draft','user','audit','record','temporary');

-- Users: active 1 -> 0 records the day; 0 -> 1 clears it. Inserting an inactive
-- row records the day as well. The scheduler's protected row is excluded.
CREATE TRIGGER IF NOT EXISTS retention_ends_user_deactivate
AFTER UPDATE OF active ON users
WHEN OLD.active = 1 AND NEW.active = 0 AND NEW.id <> 'system-scheduler'
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('users',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_user_reactivate
AFTER UPDATE OF active ON users
WHEN OLD.active = 0 AND NEW.active = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='users' AND target_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_user_insert
AFTER INSERT ON users
WHEN NEW.active = 0 AND NEW.id <> 'system-scheduler'
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('users',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_user_delete
AFTER DELETE ON users
BEGIN
  DELETE FROM retention_ends WHERE table_name='users' AND target_id=OLD.id;
END;

-- SaaS licenses are asset data.
CREATE TRIGGER IF NOT EXISTS retention_ends_saas_license_deactivate
AFTER UPDATE OF active ON saas_licenses
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('saas_licenses',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_saas_license_reactivate
AFTER UPDATE OF active ON saas_licenses
WHEN OLD.active = 0 AND NEW.active = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='saas_licenses' AND target_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_saas_license_insert
AFTER INSERT ON saas_licenses
WHEN NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('saas_licenses',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_saas_license_delete
AFTER DELETE ON saas_licenses
BEGIN
  DELETE FROM retention_ends WHERE table_name='saas_licenses' AND target_id=OLD.id;
END;

-- Assets: status retired.
CREATE TRIGGER IF NOT EXISTS retention_ends_asset_retire
AFTER UPDATE OF status ON assets
WHEN OLD.status <> 'retired' AND NEW.status = 'retired'
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('assets',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_asset_restore
AFTER UPDATE OF status ON assets
WHEN OLD.status = 'retired' AND NEW.status <> 'retired'
BEGIN
  DELETE FROM retention_ends WHERE table_name='assets' AND target_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_asset_insert
AFTER INSERT ON assets
WHEN NEW.status = 'retired'
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('assets',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_asset_delete
AFTER DELETE ON assets
BEGIN
  DELETE FROM retention_ends WHERE table_name='assets' AND target_id=OLD.id;
END;

-- Articles: the published version never expires. A version ends when its
-- publication is replaced or stopped. An article without a published version
-- ends every version at max(created_at, recorded end), or created_at alone.
CREATE TRIGGER IF NOT EXISTS retention_ends_article_version_insert
AFTER INSERT ON article_versions
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'article_versions', NEW.article_id || ':' || NEW.version, NEW.created_at
  WHERE EXISTS (SELECT 1 FROM articles a WHERE a.id=NEW.article_id AND a.published_version IS NULL)
    AND NOT EXISTS (SELECT 1 FROM articles a WHERE a.id=NEW.article_id AND a.published_version=NEW.version);
  DELETE FROM retention_ends
  WHERE table_name='article_versions' AND target_id=NEW.article_id || ':' || NEW.version
    AND EXISTS (SELECT 1 FROM articles a WHERE a.id=NEW.article_id AND a.published_version=NEW.version);
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_article_unpublish
AFTER UPDATE OF published_version ON articles
WHEN OLD.published_version IS NOT NULL AND NEW.published_version IS NULL
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('article_versions',OLD.id || ':' || OLD.published_version,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
    SELECT 'article_versions',av.article_id || ':' || av.version,
      strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM article_versions av WHERE av.article_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_article_replace
AFTER UPDATE OF published_version ON articles
WHEN NEW.published_version IS NOT NULL
  AND (OLD.published_version IS NULL OR OLD.published_version <> NEW.published_version)
BEGIN
  DELETE FROM retention_ends WHERE table_name='article_versions'
    AND target_id=NEW.id || ':' || NEW.published_version;
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    SELECT 'article_versions',OLD.id || ':' || OLD.published_version,
      strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE OLD.published_version IS NOT NULL;
  -- Versions passed over without ever being published end here as well.
  INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
    SELECT 'article_versions',av.article_id || ':' || av.version,
      strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM article_versions av WHERE av.article_id=NEW.id AND av.version < NEW.published_version;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_article_delete
AFTER DELETE ON articles
BEGIN
  DELETE FROM retention_ends WHERE table_name='article_versions'
    AND substr(target_id,1,length(OLD.id)+1) = OLD.id || ':';
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_support_groups_deactivate
AFTER UPDATE OF active ON support_groups
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('support_groups',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_support_groups_reactivate
AFTER UPDATE OF active ON support_groups
WHEN OLD.active = 0 AND NEW.active = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='support_groups' AND target_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_support_groups_insert
AFTER INSERT ON support_groups
WHEN NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('support_groups',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_support_groups_delete
AFTER DELETE ON support_groups
BEGIN
  DELETE FROM retention_ends WHERE table_name='support_groups' AND target_id=OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_reply_templates_deactivate
AFTER UPDATE OF active ON reply_templates
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('reply_templates',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_reply_templates_reactivate
AFTER UPDATE OF active ON reply_templates
WHEN OLD.active = 0 AND NEW.active = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='reply_templates' AND target_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_reply_templates_insert
AFTER INSERT ON reply_templates
WHEN NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('reply_templates',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_reply_templates_delete
AFTER DELETE ON reply_templates
BEGIN
  DELETE FROM retention_ends WHERE table_name='reply_templates' AND target_id=OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_ticket_schedules_deactivate
AFTER UPDATE OF active ON ticket_schedules
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('ticket_schedules',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_ticket_schedules_reactivate
AFTER UPDATE OF active ON ticket_schedules
WHEN OLD.active = 0 AND NEW.active = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='ticket_schedules' AND target_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_ticket_schedules_insert
AFTER INSERT ON ticket_schedules
WHEN NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('ticket_schedules',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_ticket_schedules_delete
AFTER DELETE ON ticket_schedules
BEGIN
  DELETE FROM retention_ends WHERE table_name='ticket_schedules' AND target_id=OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_delivery_destinations_deactivate
AFTER UPDATE OF active ON delivery_destinations
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('delivery_destinations',NEW.user_id || ':' || NEW.channel,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_delivery_destinations_reactivate
AFTER UPDATE OF active ON delivery_destinations
WHEN OLD.active = 0 AND NEW.active = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='delivery_destinations' AND target_id=NEW.user_id || ':' || NEW.channel;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_delivery_destinations_insert
AFTER INSERT ON delivery_destinations
WHEN NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('delivery_destinations',NEW.user_id || ':' || NEW.channel,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_delivery_destinations_delete
AFTER DELETE ON delivery_destinations
BEGIN
  DELETE FROM retention_ends WHERE table_name='delivery_destinations' AND target_id=OLD.user_id || ':' || OLD.channel;
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_report_recipients_deactivate
AFTER UPDATE OF active ON report_recipients
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('report_recipients',NEW.user_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_report_recipients_reactivate
AFTER UPDATE OF active ON report_recipients
WHEN OLD.active = 0 AND NEW.active = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='report_recipients' AND target_id=NEW.user_id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_report_recipients_insert
AFTER INSERT ON report_recipients
WHEN NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('report_recipients',NEW.user_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_report_recipients_delete
AFTER DELETE ON report_recipients
BEGIN
  DELETE FROM retention_ends WHERE table_name='report_recipients' AND target_id=OLD.user_id;
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_oncall_rotations_deactivate
AFTER UPDATE OF active ON oncall_rotations
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('oncall_rotations',NEW.group_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_oncall_rotations_reactivate
AFTER UPDATE OF active ON oncall_rotations
WHEN OLD.active = 0 AND NEW.active = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='oncall_rotations' AND target_id=NEW.group_id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_oncall_rotations_insert
AFTER INSERT ON oncall_rotations
WHEN NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('oncall_rotations',NEW.group_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_oncall_rotations_delete
AFTER DELETE ON oncall_rotations
BEGIN
  DELETE FROM retention_ends WHERE table_name='oncall_rotations' AND target_id=OLD.group_id;
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_support_proposal_templates_deactivate
AFTER UPDATE OF active ON support_proposal_templates
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('support_proposal_templates',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_support_proposal_templates_reactivate
AFTER UPDATE OF active ON support_proposal_templates
WHEN OLD.active = 0 AND NEW.active = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='support_proposal_templates' AND target_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_support_proposal_templates_insert
AFTER INSERT ON support_proposal_templates
WHEN NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('support_proposal_templates',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_support_proposal_templates_delete
AFTER DELETE ON support_proposal_templates
BEGIN
  DELETE FROM retention_ends WHERE table_name='support_proposal_templates' AND target_id=OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_sla_category_routes_deactivate
AFTER UPDATE OF active ON sla_category_routes
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('sla_category_routes',NEW.category,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_sla_category_routes_reactivate
AFTER UPDATE OF active ON sla_category_routes
WHEN OLD.active = 0 AND NEW.active = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='sla_category_routes' AND target_id=NEW.category;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_sla_category_routes_insert
AFTER INSERT ON sla_category_routes
WHEN NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('sla_category_routes',NEW.category,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_sla_category_routes_delete
AFTER DELETE ON sla_category_routes
BEGIN
  DELETE FROM retention_ends WHERE table_name='sla_category_routes' AND target_id=OLD.category;
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_sla_policies_deactivate
AFTER UPDATE OF active ON sla_policies
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('sla_policies',CAST(NEW.priority AS TEXT),strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_sla_policies_reactivate
AFTER UPDATE OF active ON sla_policies
WHEN OLD.active = 0 AND NEW.active = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='sla_policies' AND target_id=CAST(NEW.priority AS TEXT);
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_sla_policies_insert
AFTER INSERT ON sla_policies
WHEN NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('sla_policies',CAST(NEW.priority AS TEXT),strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_sla_policies_delete
AFTER DELETE ON sla_policies
BEGIN
  DELETE FROM retention_ends WHERE table_name='sla_policies' AND target_id=CAST(OLD.priority AS TEXT);
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_integration_external_ids_deactivate
AFTER UPDATE OF active ON integration_external_ids
WHEN OLD.active = 1 AND NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('integration_external_ids',NEW.source || ':' || NEW.resource_type || ':' || NEW.external_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_integration_external_ids_reactivate
AFTER UPDATE OF active ON integration_external_ids
WHEN OLD.active = 0 AND NEW.active = 1
BEGIN
  DELETE FROM retention_ends WHERE table_name='integration_external_ids' AND target_id=NEW.source || ':' || NEW.resource_type || ':' || NEW.external_id;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_integration_external_ids_insert
AFTER INSERT ON integration_external_ids
WHEN NEW.active = 0
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('integration_external_ids',NEW.source || ':' || NEW.resource_type || ':' || NEW.external_id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_integration_external_ids_delete
AFTER DELETE ON integration_external_ids
BEGIN
  DELETE FROM retention_ends WHERE table_name='integration_external_ids' AND target_id=OLD.source || ':' || OLD.resource_type || ':' || OLD.external_id;
END;

CREATE TRIGGER IF NOT EXISTS retention_ends_integration_connections_disable
AFTER UPDATE OF status ON integration_connections
WHEN OLD.status <> 'disabled' AND NEW.status = 'disabled'
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('integration_connections',NEW.source,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_integration_connections_enable
AFTER UPDATE OF status ON integration_connections
WHEN OLD.status = 'disabled' AND NEW.status <> 'disabled'
BEGIN
  DELETE FROM retention_ends WHERE table_name='integration_connections' AND target_id=NEW.source;
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_integration_connections_insert
AFTER INSERT ON integration_connections
WHEN NEW.status = 'disabled'
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('integration_connections',NEW.source,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS retention_ends_integration_connections_delete
AFTER DELETE ON integration_connections
BEGIN
  DELETE FROM retention_ends WHERE table_name='integration_connections' AND target_id=OLD.source;
END;

-- Existing inactive rows count from the migration time (do not expire early).
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'users',id,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM users
  WHERE active = 0 AND id <> 'system-scheduler';
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'saas_licenses',id,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM saas_licenses WHERE active = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'assets',id,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM assets WHERE status = 'retired';
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'article_versions',av.article_id || ':' || av.version,
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM article_versions av JOIN articles a ON a.id=av.article_id
  WHERE av.version IS NOT a.published_version
    AND (a.published_version IS NULL OR av.version < a.published_version);
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'support_groups',t.id,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM support_groups t WHERE t.active = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'reply_templates',t.id,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM reply_templates t WHERE t.active = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'ticket_schedules',t.id,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM ticket_schedules t WHERE t.active = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'delivery_destinations',t.user_id || ':' || t.channel,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM delivery_destinations t WHERE t.active = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'report_recipients',t.user_id,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM report_recipients t WHERE t.active = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'oncall_rotations',t.group_id,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM oncall_rotations t WHERE t.active = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'support_proposal_templates',t.id,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM support_proposal_templates t WHERE t.active = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'sla_category_routes',t.category,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM sla_category_routes t WHERE t.active = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'sla_policies',CAST(t.priority AS TEXT),strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM sla_policies t WHERE t.active = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'integration_external_ids',t.source || ':' || t.resource_type || ':' || t.external_id,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM integration_external_ids t WHERE t.active = 0;
INSERT OR IGNORE INTO retention_ends(table_name,target_id,ended_at)
  SELECT 'integration_connections',source,strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM integration_connections WHERE status = 'disabled';
