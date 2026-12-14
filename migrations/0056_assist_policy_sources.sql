-- Keep the original single-clause trigger for pre-existing and single citations.
CREATE TRIGGER assist_policy_sources_fixed BEFORE UPDATE OF body,body_sha256 ON policy_versions
WHEN EXISTS (
  SELECT 1 FROM ticket_assist_runs s JOIN json_each(s.policy_ref,'$.sources') source
  WHERE json_extract(source.value,'$.id')=OLD.id
)
BEGIN SELECT RAISE(ABORT,'Cited transcript is immutable'); END;
