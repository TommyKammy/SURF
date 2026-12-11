-- Stored SLA deadlines for counting without evaluating every open ticket.
--
-- For each ticket, the deadline of each target given its closed pending
-- periods. While a target is open and the ticket is not paused, that is the
-- deadline GET /tickets/:id/sla reports; while paused, the target is overdue
-- exactly when this deadline is not after the open pause's start. The
-- business calendar cannot be evaluated in SQL (triggers close pauses), so a
-- row is only trusted while `basis` still equals the inputs it was computed
-- from: calendar revision, target minutes, ticket creation time and the count
-- and latest end of closed pauses. A stale or missing row is recomputed by
-- the reader. The table is a cache: rows may be deleted at any time.
CREATE TABLE IF NOT EXISTS ticket_sla_due (
  ticket_id TEXT PRIMARY KEY NOT NULL,
  basis TEXT NOT NULL,
  first_response_due_at TEXT NOT NULL,
  resolution_due_at TEXT NOT NULL,
  computed_at TEXT NOT NULL
);
