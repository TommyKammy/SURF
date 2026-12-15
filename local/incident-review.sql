-- Preserve the immutable origin and link event. Resolve the destination
-- through any number of merges, including merges made before this upgrade.
-- Keep the indexed, unmerged path separate from the exceptional paths.
CREATE VIEW surf_current_links AS
WITH RECURSIVE moved(origin, destination, event_id) AS (
  SELECT o.target_id,t.merged_into_id,l.event_id
    FROM tickets t JOIN surf_ticket_links l ON l.first_id=t.id OR l.second_id=t.id
    JOIN operations o ON o.event_id=l.event_id
    WHERE t.merged_into_id IS NOT NULL AND o.target_id<>t.id
  UNION
  SELECT m.origin,t.merged_into_id,m.event_id
    FROM moved m JOIN tickets t ON t.id=m.destination WHERE t.merged_into_id IS NOT NULL
)
SELECT l.first_id,l.second_id,l.event_id,o.target_id AS origin,
       CASE WHEN l.first_id=o.target_id THEN l.second_id ELSE l.first_id END AS destination
  FROM surf_ticket_links l JOIN operations o ON o.event_id=l.event_id
  JOIN tickets a ON a.id=l.first_id JOIN tickets b ON b.id=l.second_id
  WHERE a.merged_into_id IS NULL AND b.merged_into_id IS NULL
UNION ALL
SELECT min(m.origin,m.destination),max(m.origin,m.destination),m.event_id,m.origin,m.destination
  FROM moved m JOIN tickets a ON a.id=m.origin JOIN tickets b ON b.id=m.destination
  WHERE a.merged_into_id IS NULL AND b.merged_into_id IS NULL AND m.origin<>m.destination;

-- Only the still-current guidance resolution is exempt. Never waive a
-- subsequent human resolution or rewrite a previously issued monthly report.
UPDATE ticket_sla SET first_response_waived=1
WHERE first_response_at IS NULL AND first_response_waived=0 AND resolved_at IS NOT NULL
  AND EXISTS (SELECT 1 FROM surf_incidents i JOIN delivery_messages m ON m.id=i.guidance_message
    WHERE i.ticket_id=ticket_sla.ticket_id AND m.status='delivered' AND m.delivered_at=ticket_sla.resolved_at);
