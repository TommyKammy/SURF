-- Forward-only additions for databases that applied earlier revisions of 0006
-- and 0013 before these objects existed. Fresh databases already have every
-- object here, so the IF NOT EXISTS forms are no-ops.
--
-- The older 0006 also has a different catalog_approver_handovers primary key.
-- Repairing that existing table and its multi-handover triggers belongs to the
-- reserved 0021 handover-chain migration; this file must not rewrite it.

-- 0006 gained the global successor chain after some databases had already
-- applied the earlier 0006 runtime. The resolver reads this table directly, so
-- an absent table is a startup/approval failure rather than a data difference.
CREATE TABLE IF NOT EXISTS catalog_user_handovers (
  old_user_id TEXT NOT NULL REFERENCES users(id),
  successor_id TEXT NOT NULL REFERENCES users(id),
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (old_user_id, successor_id),
  CHECK (old_user_id != successor_id)
);
CREATE INDEX IF NOT EXISTS catalog_user_handover_successor
  ON catalog_user_handovers(successor_id, occurred_at DESC);

-- 0013 gained these desk-list indexes after two historical distributions had
-- already applied the earlier 0013. Keep the original column order and DESC
-- directions so upgraded and fresh databases share the same query plan.
CREATE INDEX IF NOT EXISTS ticket_assignee ON tickets(assignee_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS ticket_status ON tickets(status, updated_at DESC);
