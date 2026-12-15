-- Only the local launcher writes this policy. Refresh on every start, including
-- when the same installation is restarted with intake switched off.
CREATE TABLE surf_reply_policy (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  approvers TEXT NOT NULL CHECK(json_valid(approvers))
);

-- The state alone is insufficient: a staff answer can precede a manual state
-- change. Resolve same-millisecond public replies by insertion order.
CREATE VIEW surf_pending_replies AS
SELECT i.ticket_id,i.since,r.id AS reply_id,r.created_at AS received_at
FROM surf_incidents i JOIN tickets t ON t.id=i.ticket_id
JOIN replies r ON r.id=(
  SELECT last.id FROM replies last
  WHERE last.ticket_id=i.ticket_id AND last.visibility='public'
  ORDER BY last.created_at DESC,last.rowid DESC LIMIT 1
)
WHERE i.state='replied' AND t.status='open' AND t.merged_into_id IS NULL
  AND r.author_id=t.requester_id
  AND EXISTS (SELECT 1 FROM surf_reply_policy WHERE enabled=1);
