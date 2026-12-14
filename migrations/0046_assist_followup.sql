-- Pin the optional local follow-up route at intake, independently of any
-- permission to call an external model. Older replies cannot be auto-routed.
ALTER TABLE assist_routing_policies ADD COLUMN follow_up INTEGER NOT NULL DEFAULT 0 CHECK (follow_up IN (0,1));
ALTER TABLE assist_reply_jobs ADD COLUMN followup_version INTEGER REFERENCES assist_routing_policies(version);
ALTER TABLE assist_escalations ADD COLUMN followup_event TEXT REFERENCES operations(event_id);
CREATE UNIQUE INDEX assist_followup_event ON assist_escalations(followup_event) WHERE followup_event IS NOT NULL;

CREATE TABLE assist_reply_outcomes (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES assist_reply_jobs(ticket_id),
  reply_id TEXT NOT NULL UNIQUE REFERENCES replies(id),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  outcome TEXT NOT NULL CHECK (outcome IN ('resolved','unresolved')),
  handling TEXT NOT NULL CHECK (handling IN ('resolved','transferred','helpdesk')),
  responded_at TEXT NOT NULL,
  CHECK ((outcome='resolved')=(handling='resolved'))
);
CREATE TRIGGER assist_outcome_immutable BEFORE UPDATE ON assist_reply_outcomes
BEGIN SELECT RAISE(ABORT, 'Append-only reply outcomes'); END;
CREATE TRIGGER assist_outcome_no_delete BEFORE DELETE ON assist_reply_outcomes
BEGIN SELECT RAISE(ABORT, 'Append-only reply outcomes'); END;

-- Self-service resolution never fabricates a staff response. Reopening
-- restores the original deadline, without starting a second SLA clock.
ALTER TABLE ticket_sla ADD COLUMN first_response_waived INTEGER NOT NULL DEFAULT 0 CHECK (first_response_waived IN (0,1));
CREATE TRIGGER assist_reopen_sla AFTER UPDATE OF resolved_at ON tickets
WHEN NEW.resolved_at IS NULL AND OLD.resolved_at IS NOT NULL
BEGIN
  UPDATE ticket_sla SET first_response_waived=0 WHERE ticket_id=NEW.id AND first_response_waived=1;
END;
