-- A limited generation is a normal run with an explicit, nonempty allowlist.
-- Leaving limited mode creates a new generation, never mutating prior grants.
ALTER TABLE assist_modes ADD COLUMN scopes TEXT CHECK(scopes IS NULL OR
  (mode='normal' AND json_valid(scopes) AND json_type(scopes)='array' AND json_array_length(scopes)>0));
ALTER TABLE ticket_assist_runs ADD COLUMN intake_category TEXT;
ALTER TABLE ticket_assist_runs ADD COLUMN search_status TEXT CHECK(search_status IN ('blocked','empty','found'));

-- Historical edits record the new category only. Avoid guessing the original.
UPDATE ticket_assist_runs AS s SET intake_category=(SELECT category FROM tickets WHERE id=s.ticket_id)
WHERE EXISTS (SELECT 1 FROM assist_shadow_cases c WHERE c.run_id=s.id)
  AND NOT EXISTS (SELECT 1 FROM operations o WHERE o.target_id=s.ticket_id AND o.action='ticket.update');
CREATE TRIGGER assist_category_fixed BEFORE UPDATE OF intake_category ON ticket_assist_runs
BEGIN SELECT RAISE(ABORT,'Fixed intake category'); END;

-- Both dashboards and the authorization gate use the same 30-day population.

CREATE VIEW assist_shadow_decisions AS
WITH cases AS (
    SELECT c.ticket_id AS id,c.created_at AS at,t.number,t.kind,c.human_event,s.mode_version,s.intake_category AS category,
      j.outcome AS replyReason,g.outcome AS routeReason,s.search_status,
      j.policy_version AS replyPolicy,g.policy_version AS routePolicy,
      CASE WHEN j.started_at IS NOT NULL AND j.provider<>'local' THEN j.provider
        WHEN g.started_at IS NOT NULL AND g.consent IS NOT NULL THEN g.consent ELSE 'local' END AS provider,
      CASE WHEN t.merged_into_id IS NOT NULL OR s.state='stale' OR (j.run_id IS NULL AND g.run_id IS NULL)
          OR j.outcome IN ('changed','changed_or_limit') OR g.outcome IN ('changed','guard_or_limit')
          THEN 'skipped'
        WHEN s.state='failed' OR j.state='failed' OR g.state='failed' THEN 'failed'
        WHEN s.state='pending' OR j.state IN ('pending','running') OR g.state IN ('pending','running')
          THEN CASE WHEN c.created_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now','-60 seconds') THEN 'failed' ELSE 'waiting' END
        WHEN c.human_event IS NULL THEN 'waiting'
        WHEN j.outcome='shadow_answer' THEN 'answer'
        WHEN g.outcome='shadow_transfer' THEN 'transfer'
        ELSE 'hold' END AS ai,
      CASE h.action WHEN 'ticket.reply' THEN 'answer' WHEN 'ticket.update' THEN 'transfer' END AS human,
      g.shadow_group_id AS team, json_extract(h.detail,'$.group') AS assigned,
      j.article_id AS article,j.article_version AS revision,
      json_extract(h.detail,'$.articleId') AS cited,json_extract(h.detail,'$.articleVersion') AS citedVersion
    FROM assist_shadow_cases c JOIN tickets t ON t.id=c.ticket_id
    JOIN ticket_assist_runs s ON s.id=c.run_id
    LEFT JOIN assist_reply_jobs j ON j.run_id=c.run_id
    LEFT JOIN assist_routing_jobs g ON g.run_id=c.run_id
    LEFT JOIN operations h ON h.event_id=c.human_event
    WHERE c.created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')
  ), compared AS (
    SELECT *,CASE WHEN ai IN ('waiting','failed','skipped') THEN ai
      WHEN ai='answer' AND human='answer' AND cited IS NULL THEN 'uncited'
      WHEN ai='answer' AND human='answer' AND article=cited AND revision=citedVersion THEN 'matched'
      WHEN ai='transfer' AND human='transfer' AND team=assigned THEN 'matched'
      ELSE 'different' END AS result FROM cases
  )
  SELECT *,CASE
    WHEN result<>'different' THEN NULL
    WHEN ai='answer' AND human='answer' THEN CASE WHEN article=cited THEN 'revision' ELSE 'article' END
    WHEN ai='transfer' AND human='transfer' THEN 'team'
    WHEN ai<>'hold' THEN 'action'
    WHEN search_status='blocked' OR replyReason='restricted' OR routeReason='protected' THEN 'safety'
    WHEN replyReason='not_confirmed' OR routeReason='destination_mismatch' THEN 'declined'
    WHEN human='answer' AND search_status='empty' AND cited IS NULL THEN 'gap'
    WHEN human='answer' AND cited IS NOT NULL THEN 'missed'
    WHEN human='transfer' AND routeReason IN ('unmatched','ambiguous') THEN 'routing'
    WHEN replyReason='insufficient_evidence' THEN 'evidence'
    ELSE 'deferred' END AS reason,
    CASE ai WHEN 'answer' THEN replyPolicy WHEN 'transfer' THEN routePolicy END AS policy,
    CASE ai WHEN 'answer' THEN article WHEN 'transfer' THEN team END AS target
  FROM compared;
