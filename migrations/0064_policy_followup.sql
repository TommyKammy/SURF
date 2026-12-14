-- Never extend existing article permissions to a policy quotation.
ALTER TABLE assist_routing_policies ADD COLUMN policy_follow_up INTEGER NOT NULL DEFAULT 0 CHECK(policy_follow_up IN (0,1));
ALTER TABLE policy_auto_jobs ADD COLUMN followup_version INTEGER REFERENCES assist_routing_policies(version);
CREATE TRIGGER policy_followup_pin BEFORE UPDATE OF followup_version ON policy_auto_jobs
BEGIN SELECT RAISE(ABORT,'Fixed policy follow-up'); END;
CREATE INDEX policy_auto_recent ON policy_auto_jobs(finished_at DESC) WHERE state='answered';

CREATE TABLE policy_auto_outcomes (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES policy_auto_jobs(ticket_id),
  reply_id TEXT NOT NULL UNIQUE REFERENCES replies(id),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  outcome TEXT NOT NULL CHECK(outcome IN ('resolved','unresolved')),
  handling TEXT NOT NULL CHECK(handling IN ('resolved','transferred','helpdesk')),
  responded_at TEXT NOT NULL,
  CHECK((outcome='resolved')=(handling='resolved'))
);
CREATE TRIGGER policy_outcome_source BEFORE INSERT ON policy_auto_outcomes
WHEN NOT EXISTS (SELECT 1 FROM policy_auto_jobs j WHERE j.ticket_id=NEW.ticket_id
  AND j.reply_id=NEW.reply_id AND j.state='answered')
BEGIN SELECT RAISE(ABORT,'Invalid policy outcome source'); END;
CREATE TRIGGER policy_outcome_fixed BEFORE UPDATE ON policy_auto_outcomes
BEGIN SELECT RAISE(ABORT,'Fixed policy outcome'); END;
CREATE TRIGGER policy_outcome_keep BEFORE DELETE ON policy_auto_outcomes
BEGIN SELECT RAISE(ABORT,'Permanent policy outcome'); END;
