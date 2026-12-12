-- Ticket automation rules (SMB operations automation, item 1).
--
-- The whole ordered rule set is versioned: administrators edit one draft,
-- try it against recent tickets without writing, then publish it as an
-- immutable revision. Rules run inside the same D1 batch as the ticket
-- create/update operation (or the scheduled idle scan) that triggered them.
-- automation_runs is the append-only record of every applied rule, tied to
-- the operation event that caused it; the audit log reads it as "自動化".

CREATE TABLE IF NOT EXISTS automation_draft (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  rules TEXT NOT NULL CHECK (json_valid(rules) AND json_type(rules) = 'array'),
  base_revision INTEGER NOT NULL DEFAULT 0 CHECK (base_revision >= 0),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS automation_revisions (
  revision INTEGER PRIMARY KEY NOT NULL CHECK (revision > 0),
  rules TEXT NOT NULL CHECK (json_valid(rules) AND json_type(rules) = 'array'),
  checksum TEXT NOT NULL,
  published_by TEXT NOT NULL REFERENCES users(id),
  published_at TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE
);
CREATE TRIGGER IF NOT EXISTS automation_revision_no_update BEFORE UPDATE ON automation_revisions
BEGIN SELECT RAISE(ABORT, 'Append-only automation revisions'); END;
CREATE TRIGGER IF NOT EXISTS automation_revision_no_delete BEFORE DELETE ON automation_revisions
BEGIN SELECT RAISE(ABORT, 'Append-only automation revisions'); END;

CREATE TABLE IF NOT EXISTS automation_state (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  current_revision INTEGER REFERENCES automation_revisions(revision),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at TEXT NOT NULL
);

-- Round-robin position per support group, shared by every rule that assigns
-- into that group so two rules cannot both start from the same member.
CREATE TABLE IF NOT EXISTS automation_cursors (
  group_id TEXT PRIMARY KEY NOT NULL REFERENCES support_groups(id),
  last_user_id TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL
);

-- basis makes a rule apply at most once per ticket per triggering operation,
-- and at most once per idle period ('idle:' || the ticket's updated_at).
CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL REFERENCES operations(event_id),
  revision INTEGER NOT NULL REFERENCES automation_revisions(revision),
  rule_id TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  trigger TEXT NOT NULL CHECK (trigger IN ('ticket.created','ticket.updated','ticket.idle')),
  basis TEXT NOT NULL,
  stop INTEGER NOT NULL CHECK (stop IN (0,1)),
  actions TEXT NOT NULL CHECK (json_valid(actions) AND json_type(actions) = 'object'),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (rule_id, ticket_id, basis)
);
CREATE INDEX IF NOT EXISTS automation_run_ticket ON automation_runs(ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS automation_run_event ON automation_runs(event_id, ticket_id);
CREATE INDEX IF NOT EXISTS automation_run_recent ON automation_runs(created_at DESC, id DESC);
CREATE TRIGGER IF NOT EXISTS automation_run_no_update BEFORE UPDATE ON automation_runs
BEGIN SELECT RAISE(ABORT, 'Append-only automation runs'); END;
CREATE TRIGGER IF NOT EXISTS automation_run_no_delete BEFORE DELETE ON automation_runs
BEGIN SELECT RAISE(ABORT, 'Append-only automation runs'); END;

-- What the ticket looked like once the operation's rules had run, so the
-- record shows the real outcome (for example no assignee when the group had
-- nobody). One statement per ticket writes it for every run of the operation.
CREATE TABLE IF NOT EXISTS automation_run_results (
  run_id TEXT PRIMARY KEY NOT NULL REFERENCES automation_runs(id),
  group_id TEXT NOT NULL,
  assignee_id TEXT,
  priority INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS automation_result_no_update BEFORE UPDATE ON automation_run_results
BEGIN SELECT RAISE(ABORT, 'Append-only automation results'); END;
CREATE TRIGGER IF NOT EXISTS automation_result_no_delete BEFORE DELETE ON automation_run_results
BEGIN SELECT RAISE(ABORT, 'Append-only automation results'); END;

-- Idle rules look for open work by group and last update.
CREATE INDEX IF NOT EXISTS ticket_status_group_updated ON tickets(status, group_id, updated_at);

INSERT OR IGNORE INTO automation_draft(id,rules,base_revision,version,updated_by,updated_at)
VALUES (1,'[]',0,1,NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT OR IGNORE INTO automation_state(id,current_revision,version,updated_at)
VALUES (1,NULL,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
