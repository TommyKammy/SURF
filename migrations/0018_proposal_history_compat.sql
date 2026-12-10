-- Repair support proposal creation history for databases that were initialized
-- before the backfill was appended to 0009_delivery.sql. The migration ledger
-- skips files that were already applied, so editing 0009 cannot repair an
-- existing database.
--
-- This migration is append-only. It inserts only the missing 'proposed' event
-- for an existing proposal, using the proposal's own id, ticket, creator and
-- creation time. Existing adopted/skipped/approved/executed events are kept as
-- they are. A proposal that already has a 'proposed' event is left untouched,
-- so a fresh database, a restart, or a repeated application cannot duplicate
-- creation history.
INSERT INTO support_proposal_events(proposal_id,ticket_id,kind,actor_id,reason,detail,occurred_at)
SELECT p.id,p.ticket_id,'proposed',p.created_by,'','{}',p.created_at
FROM ticket_support_proposals p
WHERE NOT EXISTS (
  SELECT 1 FROM support_proposal_events e
  WHERE e.proposal_id = p.id AND e.kind = 'proposed'
)
ORDER BY p.created_at,p.id;
