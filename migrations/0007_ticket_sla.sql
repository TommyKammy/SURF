-- Stage 2 SLA source of truth and ticket business integration.
-- Calendar revisions and priority targets are snapshotted onto each ticket so a
-- later policy change cannot silently rewrite an in-flight deadline.
ALTER TABLE tickets ADD COLUMN routing_source TEXT NOT NULL DEFAULT 'request'
  CHECK (routing_source IN ('request','category','catalog','manual'));

CREATE TABLE sla_calendar_revisions (
  revision INTEGER PRIMARY KEY NOT NULL CHECK (revision > 0),
  business_days TEXT NOT NULL CHECK (json_valid(business_days) AND json_type(business_days) = 'array'),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  holidays TEXT NOT NULL CHECK (json_valid(holidays) AND json_type(holidays) = 'array'),
  alert_lead_minutes INTEGER NOT NULL CHECK (alert_lead_minutes BETWEEN 0 AND 525600),
  escalation_after_minutes INTEGER NOT NULL CHECK (escalation_after_minutes BETWEEN 0 AND 525600),
  escalation_group_id TEXT REFERENCES support_groups(id),
  created_at TEXT NOT NULL,
  created_by TEXT REFERENCES users(id)
);
CREATE TABLE sla_calendar_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  current_revision INTEGER NOT NULL REFERENCES sla_calendar_revisions(revision),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id)
);
CREATE TRIGGER sla_calendar_revision_no_update BEFORE UPDATE ON sla_calendar_revisions
BEGIN SELECT RAISE(ABORT, 'Append-only SLA calendar revisions'); END;
CREATE TRIGGER sla_calendar_revision_no_delete BEFORE DELETE ON sla_calendar_revisions
BEGIN SELECT RAISE(ABORT, 'Append-only SLA calendar revisions'); END;

CREATE TABLE sla_policies (
  priority INTEGER PRIMARY KEY NOT NULL CHECK (priority BETWEEN 1 AND 999),
  first_response_minutes INTEGER NOT NULL CHECK (first_response_minutes BETWEEN 1 AND 525600),
  resolution_minutes INTEGER NOT NULL CHECK (resolution_minutes BETWEEN 1 AND 525600),
  policy_revision INTEGER NOT NULL DEFAULT 1 CHECK (policy_revision > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  updated_at TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id)
);

CREATE TABLE sla_category_routes (
  category TEXT PRIMARY KEY NOT NULL CHECK (category IN ('account','device','network','software','other')),
  group_id TEXT NOT NULL REFERENCES support_groups(id),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id)
);

CREATE TABLE ticket_sla (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  priority INTEGER NOT NULL CHECK (priority BETWEEN 1 AND 999),
  policy_revision INTEGER NOT NULL CHECK (policy_revision > 0),
  first_response_minutes INTEGER NOT NULL CHECK (first_response_minutes BETWEEN 1 AND 525600),
  resolution_minutes INTEGER NOT NULL CHECK (resolution_minutes BETWEEN 1 AND 525600),
  calendar_revision INTEGER NOT NULL REFERENCES sla_calendar_revisions(revision),
  alert_lead_minutes INTEGER NOT NULL CHECK (alert_lead_minutes BETWEEN 0 AND 525600),
  escalation_after_minutes INTEGER NOT NULL CHECK (escalation_after_minutes BETWEEN 0 AND 525600),
  escalation_group_id TEXT REFERENCES support_groups(id),
  first_response_at TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ticket_sla_open_work ON ticket_sla(resolved_at, first_response_at);
CREATE INDEX ticket_sla_calendar ON ticket_sla(calendar_revision);

CREATE TABLE ticket_sla_pauses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id TEXT NOT NULL REFERENCES ticket_sla(ticket_id),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  started_by TEXT REFERENCES users(id),
  ended_by TEXT REFERENCES users(id),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE UNIQUE INDEX ticket_sla_one_open_pause ON ticket_sla_pauses(ticket_id) WHERE ended_at IS NULL;
CREATE INDEX ticket_sla_pause_ticket ON ticket_sla_pauses(ticket_id, started_at);

CREATE TABLE ticket_sla_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  kind TEXT NOT NULL CHECK (kind IN ('first_response','resolved','reopened','paused','resumed','alerted','escalated')),
  target TEXT CHECK (target IN ('first_response','resolution')),
  occurred_at TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail)),
  UNIQUE (ticket_id, kind, target, occurred_at)
);
CREATE INDEX ticket_sla_event_recent ON ticket_sla_events(occurred_at DESC, id DESC);
CREATE UNIQUE INDEX ticket_sla_event_unique ON ticket_sla_events(ticket_id,kind,COALESCE(target,''),occurred_at);
CREATE TRIGGER ticket_sla_event_no_update BEFORE UPDATE ON ticket_sla_events
BEGIN SELECT RAISE(ABORT, 'Append-only ticket SLA events'); END;
CREATE TRIGGER ticket_sla_event_no_delete BEFORE DELETE ON ticket_sla_events
BEGIN SELECT RAISE(ABORT, 'Append-only ticket SLA events'); END;

CREATE TABLE ticket_sla_alerts (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  target TEXT NOT NULL CHECK (target IN ('first_response','resolution')),
  kind TEXT NOT NULL CHECK (kind IN ('due_soon','overdue','escalation')),
  due_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  group_id TEXT REFERENCES support_groups(id),
  escalation_group_id TEXT REFERENCES support_groups(id),
  remaining_minutes INTEGER NOT NULL DEFAULT 0 CHECK (remaining_minutes >= 0),
  overdue_minutes INTEGER NOT NULL DEFAULT 0 CHECK (overdue_minutes >= 0),
  acknowledged_at TEXT,
  acknowledged_by TEXT REFERENCES users(id),
  UNIQUE (ticket_id, target, kind, due_at)
);
CREATE INDEX ticket_sla_alert_recent ON ticket_sla_alerts(created_at DESC, id DESC);
CREATE INDEX ticket_sla_alert_ticket ON ticket_sla_alerts(ticket_id, created_at DESC);

INSERT INTO sla_calendar_revisions
  (revision,business_days,start_time,end_time,holidays,alert_lead_minutes,escalation_after_minutes,escalation_group_id,created_at,created_by)
VALUES
  (1,'[1,2,3,4,5]','09:00','17:30','[]',30,0,NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL);
INSERT INTO sla_calendar_state (id,current_revision,version,updated_at,updated_by)
VALUES (1,1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL);
INSERT INTO sla_policies
  (priority,first_response_minutes,resolution_minutes,policy_revision,active,updated_at,updated_by)
VALUES
  (1,15,60,1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL),
  (2,30,240,1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL),
  (3,60,480,1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL),
  (4,120,960,1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL);
INSERT INTO sla_category_routes (category,group_id,active,version,updated_at,updated_by) VALUES
  ('account','platform',1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL),
  ('device','helpdesk',1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL),
  ('network','platform',1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL),
  ('software','helpdesk',1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL),
  ('other','helpdesk',1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),NULL);

-- Existing databases: snapshot every ticket with the calendar/policy current at migration time.
INSERT OR IGNORE INTO ticket_sla
  (ticket_id,priority,policy_revision,first_response_minutes,resolution_minutes,calendar_revision,
   alert_lead_minutes,escalation_after_minutes,escalation_group_id,first_response_at,resolved_at,created_at,updated_at)
SELECT t.id,t.priority,p.policy_revision,p.first_response_minutes,p.resolution_minutes,c.revision,
  c.alert_lead_minutes,c.escalation_after_minutes,c.escalation_group_id,
  (SELECT min(r.created_at) FROM replies r JOIN users author ON author.id = r.author_id
    WHERE r.ticket_id = t.id AND r.visibility = 'public' AND author.role IN ('agent','admin')),
  t.resolved_at,t.created_at,t.updated_at
FROM tickets t
JOIN sla_policies p ON p.priority = t.priority AND p.active = 1
JOIN sla_calendar_state s ON s.id = 1
JOIN sla_calendar_revisions c ON c.revision = s.current_revision;
INSERT INTO ticket_sla_pauses (ticket_id,started_at)
SELECT t.id,t.updated_at FROM tickets t JOIN ticket_sla s ON s.ticket_id = t.id
WHERE t.status = 'pending'
  AND NOT EXISTS (SELECT 1 FROM ticket_sla_pauses p WHERE p.ticket_id = t.id AND p.ended_at IS NULL);

CREATE TRIGGER ticket_sla_init AFTER INSERT ON tickets BEGIN INSERT OR IGNORE INTO ticket_sla (ticket_id,priority,policy_revision,first_response_minutes,resolution_minutes,calendar_revision,alert_lead_minutes,escalation_after_minutes,escalation_group_id,first_response_at,resolved_at,created_at,updated_at) SELECT NEW.id,NEW.priority,p.policy_revision,p.first_response_minutes,p.resolution_minutes,c.revision,c.alert_lead_minutes,c.escalation_after_minutes,c.escalation_group_id,NULL,NEW.resolved_at,NEW.created_at,NEW.created_at FROM sla_calendar_state s JOIN sla_calendar_revisions c ON c.revision = s.current_revision JOIN sla_policies p ON p.priority = NEW.priority AND p.active = 1 WHERE s.id = 1; INSERT OR IGNORE INTO ticket_sla_pauses (ticket_id,started_at) SELECT NEW.id,NEW.updated_at WHERE NEW.status = 'pending' AND EXISTS (SELECT 1 FROM ticket_sla s WHERE s.ticket_id = NEW.id); END;
CREATE TRIGGER ticket_sla_first_response AFTER INSERT ON replies WHEN NEW.visibility = 'public' BEGIN UPDATE ticket_sla SET first_response_at = NEW.created_at, updated_at = NEW.created_at WHERE ticket_id = NEW.ticket_id AND first_response_at IS NULL AND EXISTS (SELECT 1 FROM tickets t JOIN users author ON author.id = NEW.author_id WHERE t.id = NEW.ticket_id AND author.active = 1 AND author.role IN ('agent','admin') AND (author.role = 'admin' OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = author.id AND m.group_id = t.group_id))); INSERT OR IGNORE INTO ticket_sla_events (ticket_id,kind,target,occurred_at,detail) SELECT NEW.ticket_id,'first_response','first_response',NEW.created_at,json_object('replyId',NEW.id) WHERE EXISTS (SELECT 1 FROM ticket_sla s WHERE s.ticket_id = NEW.ticket_id AND s.first_response_at = NEW.created_at) AND EXISTS (SELECT 1 FROM tickets t JOIN users author ON author.id = NEW.author_id WHERE t.id = NEW.ticket_id AND author.active = 1 AND author.role IN ('agent','admin') AND (author.role = 'admin' OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = author.id AND m.group_id = t.group_id))); END;
CREATE TRIGGER ticket_sla_requester_reply AFTER INSERT ON replies WHEN NEW.visibility = 'public' BEGIN UPDATE tickets SET status = 'open', updated_at = NEW.created_at WHERE id = NEW.ticket_id AND status = 'pending' AND requester_id = NEW.author_id; UPDATE ticket_sla_pauses SET ended_at = NEW.created_at WHERE ticket_id = NEW.ticket_id AND ended_at IS NULL AND EXISTS (SELECT 1 FROM tickets t WHERE t.id = NEW.ticket_id AND t.requester_id = NEW.author_id); INSERT OR IGNORE INTO ticket_sla_events (ticket_id,kind,occurred_at,detail) SELECT NEW.ticket_id,'resumed',NEW.created_at,json_object('replyId',NEW.id,'reason','requester_reply') WHERE EXISTS (SELECT 1 FROM tickets t WHERE t.id = NEW.ticket_id AND t.requester_id = NEW.author_id) AND EXISTS (SELECT 1 FROM ticket_sla_pauses p WHERE p.ticket_id = NEW.ticket_id AND p.ended_at = NEW.created_at); END;
CREATE TRIGGER ticket_sla_pause AFTER UPDATE OF status ON tickets WHEN NEW.status = 'pending' AND OLD.status <> 'pending' BEGIN INSERT OR IGNORE INTO ticket_sla_pauses (ticket_id,started_at) SELECT NEW.id,NEW.updated_at WHERE EXISTS (SELECT 1 FROM ticket_sla s WHERE s.ticket_id = NEW.id); INSERT OR IGNORE INTO ticket_sla_events (ticket_id,kind,occurred_at,detail) SELECT NEW.id,'paused',NEW.updated_at,json_object('from',OLD.status) WHERE EXISTS (SELECT 1 FROM ticket_sla_pauses p WHERE p.ticket_id = NEW.id AND p.started_at = NEW.updated_at); END;
CREATE TRIGGER ticket_sla_resume AFTER UPDATE OF status ON tickets WHEN OLD.status = 'pending' AND NEW.status <> 'pending' BEGIN UPDATE ticket_sla_pauses SET ended_at = NEW.updated_at WHERE ticket_id = NEW.id AND ended_at IS NULL; INSERT OR IGNORE INTO ticket_sla_events (ticket_id,kind,occurred_at,detail) SELECT NEW.id,'resumed',NEW.updated_at,json_object('to',NEW.status) WHERE EXISTS (SELECT 1 FROM ticket_sla_pauses p WHERE p.ticket_id = NEW.id AND p.ended_at = NEW.updated_at); END;
CREATE TRIGGER ticket_sla_resolution AFTER UPDATE OF status,resolved_at ON tickets WHEN OLD.resolved_at IS NOT NEW.resolved_at OR OLD.status IS NOT NEW.status BEGIN UPDATE ticket_sla SET resolved_at = NEW.resolved_at, updated_at = NEW.updated_at WHERE ticket_id = NEW.id; INSERT OR IGNORE INTO ticket_sla_events (ticket_id,kind,target,occurred_at,detail) SELECT NEW.id,'resolved','resolution',NEW.resolved_at,json_object('status',NEW.status) WHERE NEW.resolved_at IS NOT NULL AND OLD.resolved_at IS NULL; INSERT OR IGNORE INTO ticket_sla_events (ticket_id,kind,target,occurred_at,detail) SELECT NEW.id,'reopened','resolution',NEW.updated_at,json_object('status',NEW.status) WHERE NEW.resolved_at IS NULL AND OLD.resolved_at IS NOT NULL; END;
