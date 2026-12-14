-- Retain the combined Phase 11 check. Also evaluate only those actions
-- preceded by a question, so successful direct answers cannot mask a regression.
CREATE INDEX assist_dialog_recent ON assist_dialogs(started_at);
ALTER TABLE assist_watch_stops ADD COLUMN dialogue INTEGER NOT NULL DEFAULT 0 CHECK(dialogue IN (0,1));

-- Recheck eligibility when displaying or submitting a question. A
-- withdrawn article must no longer support an open conversation.
CREATE VIEW assist_dialog_grants AS
  SELECT m.version,json_extract(x.value,'$.policy') AS policy,
    json_extract(x.value,'$.category') AS category,json_extract(x.value,'$.kind') AS kind
  FROM assist_modes m JOIN json_each(m.scopes) x
    JOIN articles a ON a.id=json_extract(x.value,'$.target')
    JOIN article_versions v ON v.article_id=a.id AND v.version=a.published_version
  WHERE json_extract(x.value,'$.action')='answer' AND json_extract(x.value,'$.dialogue')=1
    AND v.visibility='company' AND a.published_version=json_extract(x.value,'$.revision');

CREATE VIEW assist_dialog_stats AS
  SELECT c.grant_key,c.action,c.target,c.revision,c.category,c.kind,max(c.acted_at) AS latest,
    count(*) AS total,count(c.outcome) AS responded,count(*) FILTER (WHERE c.outcome='unresolved') AS unresolved,
    count(*) FILTER (WHERE c.outcome='resolved') AS resolved,count(c.reopened) AS reopened,
    count(c.rerouted) AS rerouted,count(c.wrong) AS wrong
  FROM assist_watch_recent_cases c JOIN assist_dialogs d ON d.ticket_id=c.ticket_id
  GROUP BY c.grant_key;

-- Both checks use the same stop record, review process and generation change.
-- Once either trigger returns to shadow, the other cannot insert a second stop.
CREATE TRIGGER assist_dialog_check AFTER INSERT ON assist_watch_signals
WHEN EXISTS (SELECT 1 FROM assist_dialogs WHERE ticket_id=NEW.ticket_id)
  AND (SELECT scopes FROM assist_modes ORDER BY version DESC LIMIT 1) IS NOT NULL
BEGIN
  INSERT INTO assist_watch_stops(version,ticket_id,reason,affected,denominator,stopped_at,dialogue)
  SELECT live.version+1,NEW.ticket_id,r.reason,r.bad,r.base,strftime('%Y-%m-%dT%H:%M:%fZ','now'),1
  FROM (
    SELECT s.grant_key,k.reason,
      CASE k.reason WHEN 'unresolved' THEN s.unresolved WHEN 'reopened' THEN s.reopened
        WHEN 'rerouted' THEN s.rerouted ELSE s.wrong END AS bad,
      CASE k.reason WHEN 'unresolved' THEN s.responded WHEN 'reopened' THEN s.resolved ELSE s.total END AS base
    FROM assist_dialog_stats s CROSS JOIN (
      SELECT 'unresolved' AS reason UNION ALL SELECT 'reopened' UNION ALL SELECT 'rerouted' UNION ALL SELECT 'wrong'
    ) k
    WHERE s.grant_key=(SELECT grant_key FROM assist_watch_recent_cases WHERE ticket_id=NEW.ticket_id)
  ) r JOIN assist_watch_grants live ON live.grant_key=r.grant_key AND live.version=(SELECT max(version) FROM assist_modes)
  CROSS JOIN assist_watch_policy p
  WHERE (r.reason='wrong' AND r.bad>0) OR (r.base>=p.minimum AND 100*r.bad>=p.percent*r.base)
  ORDER BY r.reason='wrong' DESC,r.reason=NEW.kind DESC,r.reason LIMIT 1;
END;
