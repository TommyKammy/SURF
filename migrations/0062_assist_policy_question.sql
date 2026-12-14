-- Null means no opt-in. The original intake may resolve its request once.
-- A requester decision is a separate, ready local run in the same batch as
-- the operation receipt. It never edits the original evidence or consent.
ALTER TABLE ticket_assist_runs ADD COLUMN policy_question TEXT
  CHECK(policy_question IS NULL OR (json_valid(policy_question) AND json_type(policy_question)='object'
    AND coalesce(json_extract(policy_question,'$.state'),'') IN ('requested','asking','confirmed','human')));
CREATE TRIGGER assist_policy_question_fixed BEFORE UPDATE OF policy_question ON ticket_assist_runs
WHEN OLD.state<>'pending' OR (OLD.policy_question IS NULL AND NEW.policy_question IS NOT NULL)
  OR (NEW.policy_question IS NOT NULL AND (NEW.state<>'ready' OR json_extract(NEW.policy_question,'$.state')<>'asking'))
BEGIN SELECT RAISE(ABORT,'Fixed policy question'); END;
