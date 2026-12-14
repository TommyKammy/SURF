-- Only the Web intake batch can enroll a ticket. A policy change, including
-- a stop followed by a restart, invalidates all previously enrolled work.
CREATE TABLE assist_routing_policies (
  version INTEGER PRIMARY KEY CHECK (version > 0),
  provider TEXT NOT NULL CHECK (provider IN ('off','local','openai','opencode-go')),
  routes TEXT NOT NULL CHECK (json_valid(routes) AND json_type(routes) = 'array'),
  event_id TEXT UNIQUE REFERENCES operations(event_id),
  created_at TEXT NOT NULL
);
INSERT INTO assist_routing_policies VALUES (1,'off','[]',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
CREATE TRIGGER assist_policy_immutable BEFORE UPDATE ON assist_routing_policies
BEGIN SELECT RAISE(ABORT, 'Append-only routing policies'); END;
CREATE TRIGGER assist_policy_no_delete BEFORE DELETE ON assist_routing_policies
BEGIN SELECT RAISE(ABORT, 'Append-only routing policies'); END;

CREATE TABLE assist_routing_jobs (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  run_id TEXT NOT NULL UNIQUE REFERENCES ticket_assist_runs(id),
  policy_version INTEGER NOT NULL REFERENCES assist_routing_policies(version),
  consent TEXT CHECK (consent IN ('openai','opencode-go')),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','running','kept','failed','transferred')),
  started_at TEXT,
  finished_at TEXT,
  decision TEXT,
  outcome TEXT,
  model TEXT,
  effort TEXT,
  evidence TEXT CHECK (json_valid(evidence))
);
CREATE INDEX assist_routing_meter ON assist_routing_jobs(started_at) WHERE consent IS NOT NULL;
CREATE TRIGGER assist_routing_terminal BEFORE UPDATE ON assist_routing_jobs
WHEN OLD.state IN ('failed','kept','transferred')
BEGIN SELECT RAISE(ABORT, 'Completed routing job'); END;

-- One immutable transfer record per ticket. The original create operation
-- is the correlation source, never the identity of an acting support user.
CREATE TABLE assist_escalations (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL UNIQUE REFERENCES assist_routing_jobs(ticket_id),
  from_group_id TEXT NOT NULL REFERENCES support_groups(id),
  to_group_id TEXT NOT NULL REFERENCES support_groups(id),
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (from_group_id='helpdesk' AND to_group_id<>from_group_id)
);
CREATE INDEX assist_escalations_recent ON assist_escalations(created_at DESC,id);
CREATE TRIGGER assist_escalation_immutable BEFORE UPDATE ON assist_escalations
BEGIN SELECT RAISE(ABORT, 'Append-only transfers'); END;
CREATE TRIGGER assist_escalation_no_delete BEFORE DELETE ON assist_escalations
BEGIN SELECT RAISE(ABORT, 'Append-only transfers'); END;

CREATE TABLE assist_escalation_receipts (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES assist_escalations(ticket_id),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id)
);
CREATE TRIGGER assist_receipt_immutable BEFORE UPDATE ON assist_escalation_receipts
BEGIN SELECT RAISE(ABORT, 'Append-only transfer receipts'); END;
CREATE TRIGGER assist_receipt_no_delete BEFORE DELETE ON assist_escalation_receipts
BEGIN SELECT RAISE(ABORT, 'Append-only transfer receipts'); END;
