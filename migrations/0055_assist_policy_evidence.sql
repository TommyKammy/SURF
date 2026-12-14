-- The existing article consent does not authorize sending policy excerpts.
ALTER TABLE ticket_assist_runs ADD COLUMN policy_consent INTEGER NOT NULL DEFAULT 0 CHECK(policy_consent IN (0,1));
ALTER TABLE ticket_assist_runs ADD COLUMN policy_ref TEXT
  CHECK(policy_ref IS NULL OR (json_valid(policy_ref) AND json_type(policy_ref)='object'));
CREATE TRIGGER assist_policy_consent_fixed BEFORE UPDATE OF policy_consent ON ticket_assist_runs
BEGIN SELECT RAISE(ABORT,'Policy consent is immutable'); END;
CREATE TRIGGER assist_policy_source_fixed BEFORE UPDATE OF policy_ref ON ticket_assist_runs
WHEN OLD.state<>'pending' OR (OLD.policy_ref IS NOT NULL AND OLD.policy_ref IS NOT NEW.policy_ref)
BEGIN SELECT RAISE(ABORT,'Policy citation is immutable'); END;

-- A policy transcript is versioned by inserting a new row. Keep the original
-- evidence immutable once used so a stale checksum cannot authorize a send.
CREATE TRIGGER assist_policy_transcript_fixed BEFORE UPDATE OF body,body_sha256 ON policy_versions
WHEN EXISTS (SELECT 1 FROM ticket_assist_runs s WHERE json_extract(s.policy_ref,'$.id')=OLD.id)
BEGIN SELECT RAISE(ABORT,'Cited transcript is immutable'); END;
