-- Company database only. Existing audit rows keep purpose NULL ("not recorded").
-- No request body, subject, name, external reference value or key is stored.
ALTER TABLE surf_case_reads ADD COLUMN purpose TEXT;
ALTER TABLE surf_proposal_access ADD COLUMN purpose TEXT;
ALTER TABLE surf_draft_access ADD COLUMN purpose TEXT;
ALTER TABLE surf_report_reads ADD COLUMN purpose TEXT;

CREATE TABLE surf_external_targets (
  correlation_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('incident','request','proposal','draft')),
  target_id TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  PRIMARY KEY(correlation_id,kind,target_id)
);
CREATE INDEX surf_external_targets_target ON surf_external_targets(target_id);
CREATE TRIGGER surf_external_targets_no_update BEFORE UPDATE ON surf_external_targets
BEGIN SELECT RAISE(ABORT,'Append-only external targets'); END;
CREATE TRIGGER surf_external_targets_no_delete BEFORE DELETE ON surf_external_targets
BEGIN SELECT RAISE(ABORT,'Append-only external targets'); END;
