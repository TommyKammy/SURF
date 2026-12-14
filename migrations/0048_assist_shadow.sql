-- A generation change invalidates queued work even after switching back.
CREATE TABLE assist_modes (
  version INTEGER PRIMARY KEY CHECK(version>0),
  mode TEXT NOT NULL CHECK(mode IN ('normal','shadow','paused')),
  event_id TEXT UNIQUE REFERENCES operations(event_id),
  created_at TEXT NOT NULL
);
INSERT INTO assist_modes VALUES(1,'normal',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
CREATE TRIGGER assist_mode_fixed BEFORE UPDATE ON assist_modes
BEGIN SELECT RAISE(ABORT,'Immutable Assist mode'); END;
CREATE TRIGGER assist_mode_keep BEFORE DELETE ON assist_modes
BEGIN SELECT RAISE(ABORT,'Permanent Assist mode'); END;

ALTER TABLE ticket_assist_runs ADD COLUMN mode_version INTEGER NOT NULL DEFAULT 1;
CREATE TRIGGER assist_mode_pin BEFORE UPDATE OF mode_version ON ticket_assist_runs
BEGIN SELECT RAISE(ABORT,'Fixed intake mode'); END;
ALTER TABLE assist_routing_jobs ADD COLUMN shadow_group_id TEXT REFERENCES support_groups(id);

-- Capture the first real decision at write time, not the current assignee
-- or a reply whose author may have changed roles since then.
CREATE TABLE assist_shadow_cases (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  run_id TEXT NOT NULL UNIQUE REFERENCES ticket_assist_runs(id),
  created_at TEXT NOT NULL,
  human_event TEXT UNIQUE REFERENCES operations(event_id)
);
CREATE INDEX assist_shadow_recent ON assist_shadow_cases(created_at DESC,ticket_id);
CREATE TRIGGER assist_shadow_enrol AFTER INSERT ON ticket_assist_runs
WHEN EXISTS (SELECT 1 FROM assist_modes p JOIN operations o ON o.event_id=NEW.id
  WHERE p.version=NEW.mode_version AND p.mode='shadow' AND o.action='ticket.create')
BEGIN
  INSERT INTO assist_shadow_cases(ticket_id,run_id,created_at) VALUES(NEW.ticket_id,NEW.id,NEW.created_at);
END;
CREATE TRIGGER assist_shadow_observe AFTER INSERT ON operations
WHEN (NEW.action='ticket.reply' AND json_extract(NEW.detail,'$.visibility')='public')
  OR (NEW.action='ticket.update' AND json_extract(NEW.detail,'$.fromGroup')<>json_extract(NEW.detail,'$.group'))
BEGIN
  UPDATE assist_shadow_cases SET human_event=NEW.event_id
    WHERE ticket_id=NEW.target_id AND human_event IS NULL AND EXISTS (
      SELECT 1 FROM tickets t JOIN users u ON u.id=NEW.actor_id AND u.active=1
      WHERE t.id=NEW.target_id AND t.requester_id<>u.id
        AND (u.role='admin' OR (u.role='agent' AND EXISTS (
          SELECT 1 FROM memberships m JOIN support_groups g ON g.id=m.group_id
          WHERE m.user_id=u.id AND m.group_id=t.group_id AND g.active=1))));
END;
CREATE TRIGGER assist_shadow_fixed BEFORE UPDATE ON assist_shadow_cases
WHEN OLD.human_event IS NOT NULL OR NEW.run_id<>OLD.run_id OR NEW.ticket_id<>OLD.ticket_id OR NEW.created_at<>OLD.created_at
BEGIN SELECT RAISE(ABORT,'Immutable first staff decision'); END;
CREATE TRIGGER assist_shadow_keep BEFORE DELETE ON assist_shadow_cases
BEGIN SELECT RAISE(ABORT,'Permanent observation'); END;
CREATE TRIGGER assist_shadow_no_answer BEFORE UPDATE OF state ON assist_reply_jobs
WHEN NEW.state='answered' AND EXISTS (SELECT 1 FROM assist_shadow_cases WHERE ticket_id=NEW.ticket_id)
BEGIN SELECT RAISE(ABORT,'Shadow cannot post'); END;
CREATE TRIGGER assist_shadow_no_transfer BEFORE INSERT ON assist_escalations
WHEN EXISTS (SELECT 1 FROM assist_shadow_cases WHERE ticket_id=NEW.ticket_id)
BEGIN SELECT RAISE(ABORT,'Shadow cannot transfer'); END;
