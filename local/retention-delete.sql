-- Company-local retention delete guards. Applied once after the company tables
-- exist; base-table guards are in migrations/0079_retention_delete.sql.

DROP TRIGGER IF EXISTS surf_case_slots_no_delete;
CREATE TRIGGER IF NOT EXISTS surf_case_slots_no_delete BEFORE DELETE ON surf_case_admissions
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='surf_case_admissions' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only case admissions'); END;

DROP TRIGGER IF EXISTS surf_case_reads_no_delete;
CREATE TRIGGER IF NOT EXISTS surf_case_reads_no_delete BEFORE DELETE ON surf_case_reads
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='surf_case_reads' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only case audit'); END;

DROP TRIGGER IF EXISTS surf_cert_keep;
CREATE TRIGGER IF NOT EXISTS surf_cert_keep BEFORE DELETE ON surf_certificates
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='surf_certificates' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Immutable certificate'); END;

DROP TRIGGER IF EXISTS surf_df_keep;
CREATE TRIGGER IF NOT EXISTS surf_df_keep BEFORE DELETE ON surf_df_publications
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='surf_df_publications' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Immutable automation'); END;

DROP TRIGGER IF EXISTS surf_draft_access_retain;
CREATE TRIGGER IF NOT EXISTS surf_draft_access_retain BEFORE DELETE ON surf_draft_access
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='surf_draft_access' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only draft access'); END;

DROP TRIGGER IF EXISTS surf_external_targets_no_delete;
CREATE TRIGGER IF NOT EXISTS surf_external_targets_no_delete BEFORE DELETE ON surf_external_targets
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='surf_external_targets' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only external targets'); END;

DROP TRIGGER IF EXISTS surf_followups_no_delete;
CREATE TRIGGER IF NOT EXISTS surf_followups_no_delete BEFORE DELETE ON surf_followups
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='surf_followups' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only follow-ups'); END;

DROP TRIGGER IF EXISTS surf_proposal_access_retain;
CREATE TRIGGER IF NOT EXISTS surf_proposal_access_retain BEFORE DELETE ON surf_proposal_access
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='surf_proposal_access' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only proposal access'); END;

DROP TRIGGER IF EXISTS surf_report_no_DELETE;
CREATE TRIGGER IF NOT EXISTS surf_report_no_DELETE BEFORE DELETE ON surf_report_reads
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='surf_report_reads' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Append-only report reads'); END;

DROP TRIGGER IF EXISTS surf_report_recovery_no_delete;
CREATE TRIGGER IF NOT EXISTS surf_report_recovery_no_delete BEFORE DELETE ON surf_report_recovery
WHEN NOT EXISTS (SELECT 1 FROM retention_expired e WHERE e.table_name='surf_report_recovery' AND e.row_key=CAST(OLD.rowid AS TEXT))
BEGIN SELECT RAISE(ABORT,'Fixed report recipients'); END;

-- Erasing a person clears the department, which is not a transfer: a move
-- waiting for a decision must stay as it is.
DROP TRIGGER IF EXISTS surf_move_on_directory;
CREATE TRIGGER surf_move_on_directory AFTER UPDATE OF department,active ON users
WHEN NEW.active<>OLD.active OR (NEW.department IS NOT OLD.department AND NEW.issuer<>'urn:surf:deleted')
BEGIN
  UPDATE surf_moves SET state='superseded',resolved=datetime('now')
    WHERE state='pending' AND asset IN (SELECT id FROM assets WHERE assigned_user_id=NEW.id);
  INSERT INTO surf_moves(asset,before_values,proposed,created,source)
    SELECT id,json_set(snapshot,'$.personDept',OLD.department,'$.active',OLD.active),
      json_object('holder',NEW.id,'department',NEW.department,'location',location,'group',group_id,
        'holderVersion',NEW.version,'active',NEW.active),datetime('now'),'directory'
    FROM surf_count_live WHERE holder=NEW.id AND category='device' AND status='in_use' AND kind IS NOT NULL;
END;

-- An automation that is off may still be being written. Saving it counts as use.
CREATE TRIGGER IF NOT EXISTS retention_ends_surf_df_drafts_edit
AFTER UPDATE OF draft ON surf_df_drafts
WHEN NEW.enabled = 0 AND NEW.draft IS NOT OLD.draft
BEGIN
  INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('surf_df_drafts',NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
-- Drafts that were edited while off before this trigger existed.
UPDATE retention_ends SET ended_at=(SELECT max(o.occurred_at) FROM operations o
    WHERE o.target_id=retention_ends.target_id AND o.action GLOB 'draflow.*')
  WHERE table_name='surf_df_drafts' AND ended_at<(SELECT max(o.occurred_at) FROM operations o
    WHERE o.target_id=retention_ends.target_id AND o.action GLOB 'draflow.*');
