-- A Draflow notice is delivered normally, but does not answer a user.
-- Fan-out and final delivery both recheck this same view.
DROP VIEW surf_pending_replies;
CREATE VIEW surf_pending_replies AS
SELECT i.ticket_id,i.since,r.id AS reply_id,r.created_at AS received_at
FROM surf_incidents i JOIN tickets t ON t.id=i.ticket_id
JOIN replies r ON r.id=(
  SELECT last.id FROM replies last
  WHERE last.ticket_id=i.ticket_id AND last.visibility='public'
  AND NOT EXISTS (SELECT 1 FROM draflow_notice_replies n WHERE n.reply_id=last.id)
  ORDER BY last.created_at DESC,last.rowid DESC LIMIT 1
)
WHERE i.state='replied' AND t.status='open' AND t.merged_into_id IS NULL
  AND r.author_id=t.requester_id
  AND EXISTS (SELECT 1 FROM surf_reply_policy WHERE enabled=1);
