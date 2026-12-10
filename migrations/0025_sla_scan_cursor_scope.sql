-- Durable paging cursor for ticket SLA alert scans.
--
-- The SLA module used to create this table lazily from request code and pinned
-- every scan to one row (id = 'global'). A group-limited operator's manual scan
-- therefore moved the same cursor the full scheduler reads, skipping tickets
-- between the operator's last visible row and the end of their page.
--
-- Move the definition into the forward migration chain and allow one cursor per
-- view scope/assignee. Existing 'global' cursors are preserved. The table is
-- rebuilt so databases that already ran the lazy CREATE (with its
-- CHECK id = 'global') accept scoped ids as well. Running this file again on a
-- database that already has the widened table is a no-op in meaning.
CREATE TABLE IF NOT EXISTS ticket_sla_scan_cursors (
  id TEXT PRIMARY KEY NOT NULL,
  updated_at TEXT NOT NULL,
  ticket_id TEXT NOT NULL,
  changed_at TEXT NOT NULL
);

DROP TABLE IF EXISTS ticket_sla_scan_cursors_0025;
CREATE TABLE ticket_sla_scan_cursors_0025 (
  id TEXT PRIMARY KEY NOT NULL,
  updated_at TEXT NOT NULL,
  ticket_id TEXT NOT NULL,
  changed_at TEXT NOT NULL
);
INSERT INTO ticket_sla_scan_cursors_0025 (id,updated_at,ticket_id,changed_at)
SELECT id,updated_at,ticket_id,changed_at FROM ticket_sla_scan_cursors;
DROP TABLE ticket_sla_scan_cursors;
ALTER TABLE ticket_sla_scan_cursors_0025 RENAME TO ticket_sla_scan_cursors;
