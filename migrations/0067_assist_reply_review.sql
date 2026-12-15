-- Keep the decision and the later confirmation separate and append-only.
-- The automatic reply is the stable identity across reopenings and edits.
CREATE TABLE assist_reply_reviews (
  reply_id TEXT NOT NULL REFERENCES replies(id),
  step INTEGER NOT NULL CHECK(step IN (1,2)),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  finding TEXT NOT NULL,
  PRIMARY KEY(reply_id,step),
  CHECK((step=1 AND finding IN ('expected','content','scope','routing')) OR
        (step=2 AND finding IN ('corrected','suspended','verified')))
);
CREATE TRIGGER assist_reply_review_next BEFORE INSERT ON assist_reply_reviews
WHEN NEW.step=2 AND NOT EXISTS (
  SELECT 1 FROM assist_reply_reviews WHERE reply_id=NEW.reply_id AND step=1 AND finding<>'expected')
BEGIN SELECT RAISE(ABORT,'No open improvement'); END;
CREATE TRIGGER assist_reply_reviews_fixed BEFORE UPDATE ON assist_reply_reviews
BEGIN SELECT RAISE(ABORT,'Append-only review'); END;
CREATE TRIGGER assist_reply_reviews_keep BEFORE DELETE ON assist_reply_reviews
BEGIN SELECT RAISE(ABORT,'Append-only review'); END;

-- Use the intake mode, not today's settings. Preserve the exact edition
-- and clause even after a later publication, withdrawal or grant change.
CREATE VIEW assist_normal_replies AS
WITH sent AS (
  SELECT j.ticket_id,j.reply_id,j.run_id,j.finished_at,'article' AS source,
    j.article_id AS source_id,j.article_version AS revision,0 AS ordinal,o.handling,o.responded_at
  FROM assist_reply_jobs j LEFT JOIN assist_reply_outcomes o ON o.ticket_id=j.ticket_id AND o.reply_id=j.reply_id
  WHERE j.state='answered'
  UNION ALL
  SELECT j.ticket_id,j.reply_id,j.run_id,j.finished_at,'policy',g.version_id,v.revision,g.ordinal,o.handling,o.responded_at
  FROM policy_auto_jobs j JOIN policy_reply_grants g ON g.seq=j.grant_seq
  JOIN policy_versions v ON v.id=g.version_id
  LEFT JOIN policy_auto_outcomes o ON o.ticket_id=j.ticket_id AND o.reply_id=j.reply_id
  WHERE j.state='answered'
)
SELECT x.*,CASE WHEN x.handling='resolved' THEN (
  SELECT min(e.occurred_at) FROM ticket_sla_events e WHERE e.ticket_id=x.ticket_id
    AND e.kind='reopened' AND e.occurred_at>=x.responded_at
) END AS reopened
FROM sent x JOIN ticket_assist_runs s ON s.id=x.run_id AND s.ticket_id=x.ticket_id
JOIN assist_modes m ON m.version=s.mode_version WHERE m.mode='normal' AND m.scopes IS NULL;

-- Do not age work out of the queue when it leaves the 30-day chart.
CREATE VIEW assist_reply_queue AS
SELECT x.*,a.finding AS cause,b.finding AS result,coalesce(b.event_id,a.event_id) AS last_event,
  CASE WHEN a.finding IS NULL THEN 'pending'
    WHEN a.finding='expected' OR b.finding IS NOT NULL THEN 'done' ELSE 'active' END AS stage
FROM assist_normal_replies x
LEFT JOIN assist_reply_reviews a ON a.reply_id=x.reply_id AND a.step=1
LEFT JOIN assist_reply_reviews b ON b.reply_id=x.reply_id AND b.step=2
WHERE x.handling IN ('helpdesk','transferred') OR x.reopened IS NOT NULL;

CREATE VIEW assist_reply_signals AS
WITH counts AS (
  SELECT source,source_id,revision,ordinal,count(*) AS replies,count(handling) AS responded,
    count(*) FILTER(WHERE handling IN ('helpdesk','transferred')) AS requested,
    count(*) FILTER(WHERE handling='resolved') AS resolved,count(reopened) AS reopened
  FROM assist_normal_replies WHERE finished_at BETWEEN strftime('%FT%H:%M:%fZ','now','-30 days')
    AND strftime('%FT%H:%M:%fZ','now')
  GROUP BY source,source_id,revision,ordinal
)
SELECT c.*,p.minimum,p.percent,
  (responded>=minimum AND requested*100>=responded*percent) AS help_alert,
  (resolved>=minimum AND reopened*100>=resolved*percent) AS reopen_alert
FROM counts c CROSS JOIN assist_watch_policy p;
