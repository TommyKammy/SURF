-- Cross-stage ticket merge relation ledger.
--
-- Replies and labels are moved to the surviving ticket. Attachments keep their
-- original target_id because 0008 makes that key immutable; asset links stay on
-- the original ticket for the same reason. This ledger records what belonged to
-- the source at merge time so the merged target can project only the records
-- the current viewer could already read from the old number. Downloads and
-- signatures continue to use the original ticket target, not this ledger.

CREATE TABLE ticket_merge_relations (
  source_ticket_id TEXT NOT NULL REFERENCES tickets(id),
  target_ticket_id TEXT NOT NULL REFERENCES tickets(id),
  relation_type TEXT NOT NULL CHECK (relation_type IN ('reply','label','attachment','asset')),
  relation_id TEXT NOT NULL,
  disposition TEXT NOT NULL CHECK (disposition IN ('moved','retained')),
  event_id TEXT NOT NULL REFERENCES operations(event_id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (source_ticket_id, relation_type, relation_id)
);
CREATE INDEX ticket_merge_relation_target
  ON ticket_merge_relations(target_ticket_id, relation_type, relation_id);
CREATE INDEX ticket_merge_relation_source
  ON ticket_merge_relations(source_ticket_id, relation_type, relation_id);

CREATE TRIGGER ticket_merge_relation_no_update
BEFORE UPDATE ON ticket_merge_relations
BEGIN SELECT RAISE(ABORT, 'Append-only ticket merge relations'); END;
CREATE TRIGGER ticket_merge_relation_no_delete
BEFORE DELETE ON ticket_merge_relations
BEGIN SELECT RAISE(ABORT, 'Append-only ticket merge relations'); END;
