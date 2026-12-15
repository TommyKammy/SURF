-- Company DB only. One mutable next draft and immutable publications.
CREATE TABLE surf_df_drafts (
  id TEXT PRIMARY KEY NOT NULL,
  version INTEGER NOT NULL,
  draft TEXT NOT NULL CHECK(json_valid(draft)),
  published INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 0,
  restored_from INTEGER
);
CREATE TABLE surf_df_publications (
  id TEXT NOT NULL REFERENCES surf_df_drafts(id),
  revision INTEGER NOT NULL,
  definition TEXT NOT NULL CHECK(json_valid(definition)),
  publisher TEXT NOT NULL REFERENCES users(id),
  authz_version INTEGER NOT NULL,
  restored_from INTEGER,
  operation TEXT NOT NULL REFERENCES operations(event_id),
  PRIMARY KEY(id,revision)
);
CREATE TRIGGER surf_df_fixed BEFORE UPDATE ON surf_df_publications
BEGIN SELECT RAISE(ABORT,'Immutable automation'); END;
CREATE TRIGGER surf_df_keep BEFORE DELETE ON surf_df_publications
BEGIN SELECT RAISE(ABORT,'Immutable automation'); END;

-- Transactional outbox. Freeze the entry and its parent before other edits can
-- occur. Never reconstruct a historical event from today's ticket or draft.
CREATE TABLE surf_df_jobs (
  id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  cycle INTEGER NOT NULL,
  automation TEXT NOT NULL,
  revision INTEGER NOT NULL,
  parent TEXT REFERENCES surf_df_jobs(id),
  occurred TEXT NOT NULL,
  category TEXT NOT NULL,
  priority INTEGER NOT NULL,
  group_id TEXT,
  requester TEXT NOT NULL,
  due INTEGER NOT NULL,
  exit_signal TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  reason TEXT,
  trace TEXT,
  op_id TEXT UNIQUE,
  fingerprint TEXT,
  operation TEXT REFERENCES operations(event_id),
  UNIQUE(ticket_id,cycle,automation),
  FOREIGN KEY(automation,revision) REFERENCES surf_df_publications(id,revision)
);
CREATE INDEX surf_df_pending ON surf_df_jobs(due,id) WHERE status='pending';
CREATE INDEX surf_df_recent ON surf_df_jobs(automation,occurred DESC);
CREATE INDEX surf_df_applying ON surf_df_jobs(ticket_id) WHERE status='applying';

CREATE VIEW surf_df_entries AS
SELECT i.ticket_id,i.cycle,p.id AS automation,p.revision,
  (SELECT j.id FROM surf_df_jobs j WHERE j.ticket_id=t.id AND j.status='applying') AS parent,
  i.since,t.category,t.priority,t.group_id,t.requester_id,
  CAST(round(unixepoch(i.since,'subsec')*1000) AS INTEGER)
    + coalesce(json_extract(p.definition,'$.wait.afterMs'),0) AS due
FROM surf_incidents i JOIN tickets t ON t.id=i.ticket_id
JOIN surf_df_drafts d ON d.enabled=1
JOIN surf_df_publications p ON p.id=d.id AND p.revision=d.published
WHERE json_extract(p.definition,'$.event')=i.state AND t.merged_into_id IS NULL;
CREATE TRIGGER surf_df_start AFTER INSERT ON surf_incidents
BEGIN
  INSERT INTO surf_df_jobs(ticket_id,cycle,automation,revision,parent,occurred,category,priority,group_id,requester,due)
  SELECT * FROM surf_df_entries WHERE ticket_id=NEW.ticket_id;
END;
CREATE TRIGGER surf_df_change AFTER UPDATE OF cycle ON surf_incidents WHEN NEW.cycle<>OLD.cycle
BEGIN
  UPDATE surf_df_jobs SET due=0,exit_signal=json_object('event',NEW.state,
    'category',(SELECT category FROM tickets WHERE id=NEW.ticket_id),
    'priority',(SELECT priority FROM tickets WHERE id=NEW.ticket_id))
    WHERE ticket_id=OLD.ticket_id AND cycle=OLD.cycle AND status='pending';
  INSERT INTO surf_df_jobs(ticket_id,cycle,automation,revision,parent,occurred,category,priority,group_id,requester,due)
  SELECT * FROM surf_df_entries WHERE ticket_id=NEW.ticket_id;
END;
