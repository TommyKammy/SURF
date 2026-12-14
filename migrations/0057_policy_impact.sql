-- Evidence for an article correction is separate from public article content.
-- Source identifiers and digests only. Rechecks are recorded in operations.
CREATE TABLE policy_impact_drafts (
  draft_id TEXT PRIMARY KEY REFERENCES article_drafts(id),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  sources TEXT NOT NULL CHECK(json_valid(sources) AND json_type(sources)='array' AND json_array_length(sources)>0)
);

-- Resolve the latest effective approval and its predecessor before filtering
-- either on audience. The predecessor must have been effective when the
-- current edition took effect (possibly upon approval of a backdated rule).
CREATE VIEW policy_impact_pairs AS
  SELECT v.id,v.body_sha256 AS sha,old.id AS previous,old.body_sha256 AS old_sha
  FROM policy_versions v JOIN policy_decisions d ON d.version_id=v.id
  JOIN policy_versions old ON old.id=(
    SELECT p.id FROM policy_versions p JOIN policy_decisions pd ON pd.version_id=p.id
    WHERE p.code=v.code AND p.revision<v.revision AND pd.outcome='approved'
      AND p.effective<=max(v.effective,date(d.decided_at,'+9 hours'))
    ORDER BY p.revision DESC LIMIT 1)
  WHERE d.outcome='approved' AND v.effective<=date('now','+9 hours')
    AND (v.expires IS NULL OR v.expires>=date('now','+9 hours'))
    AND NOT EXISTS (SELECT 1 FROM policy_withdrawals w WHERE w.code=v.code)
    AND NOT EXISTS (SELECT 1 FROM policy_versions n JOIN policy_decisions nd ON nd.version_id=n.id
      WHERE n.code=v.code AND n.revision>v.revision AND nd.outcome='approved'
        AND n.effective<=date('now','+9 hours'))
    AND v.audience='company' AND v.classification='internal' AND v.allow_ai=1
    AND old.audience='company' AND old.classification='internal' AND old.allow_ai=1;

-- Prevent a transcript from being edited under an already checked digest.
CREATE TRIGGER policy_impact_transcript_fixed BEFORE UPDATE OF body,body_sha256 ON policy_versions
WHEN EXISTS (
  SELECT 1 FROM policy_impact_drafts i JOIN json_each(i.sources) ref
  WHERE OLD.id IN (json_extract(ref.value,'$.id'),json_extract(ref.value,'$.previous'))
)
BEGIN SELECT RAISE(ABORT,'Reviewed transcript is immutable'); END;
