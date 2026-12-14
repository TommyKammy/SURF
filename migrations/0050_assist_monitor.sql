-- New real actions in limited mode only. A grant survives edits to sibling
-- scopes, but revocation and re-approval begin a fresh cohort.
CREATE TABLE assist_watch_cases (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  grant_key TEXT NOT NULL,
  mode_version INTEGER NOT NULL REFERENCES assist_modes(version),
  action TEXT NOT NULL CHECK(action IN ('answer','transfer')),
  target TEXT NOT NULL,
  revision INTEGER,
  category TEXT NOT NULL,
  kind TEXT NOT NULL,
  acted_at TEXT NOT NULL
);
CREATE INDEX assist_watch_recent ON assist_watch_cases(acted_at DESC);
CREATE INDEX assist_watch_grant ON assist_watch_cases(grant_key,acted_at);
CREATE VIEW assist_watch_grants AS
  SELECT m.version,json_extract(x.value,'$.id') || '/' || coalesce(json_extract(x.value,'$.since'),0) AS grant_key,
    json_extract(x.value,'$.action') AS action,json_extract(x.value,'$.target') AS target,
    json_extract(x.value,'$.revision') AS revision,json_extract(x.value,'$.category') AS category,
    json_extract(x.value,'$.kind') AS kind
  FROM assist_modes m JOIN json_each(m.scopes) x WHERE m.scopes IS NOT NULL;

CREATE TRIGGER assist_watch_answer AFTER UPDATE OF state ON assist_reply_jobs
WHEN NEW.state='answered'
BEGIN
  INSERT INTO assist_watch_cases
    SELECT t.id,g.grant_key,g.version,g.action,g.target,g.revision,g.category,g.kind,NEW.finished_at
    FROM ticket_assist_runs s JOIN tickets t ON t.id=s.ticket_id JOIN assist_watch_grants g ON g.version=s.mode_version
    WHERE s.id=NEW.run_id AND g.action='answer' AND g.target=NEW.article_id AND g.revision=NEW.article_version
      AND g.category=t.category AND g.kind=t.kind;
END;
CREATE TRIGGER assist_watch_transfer AFTER UPDATE OF state ON assist_routing_jobs
WHEN NEW.state='transferred'
BEGIN
  INSERT INTO assist_watch_cases
    SELECT t.id,g.grant_key,g.version,g.action,g.target,g.revision,g.category,g.kind,e.created_at
    FROM ticket_assist_runs s JOIN tickets t ON t.id=s.ticket_id JOIN assist_watch_grants g ON g.version=s.mode_version
    JOIN assist_escalations e ON e.ticket_id=t.id AND e.followup_event IS NULL
    WHERE s.id=NEW.run_id AND g.action='transfer' AND g.target=e.to_group_id AND g.category=t.category AND g.kind=t.kind;
END;

CREATE TABLE assist_watch_signals (
  ticket_id TEXT NOT NULL REFERENCES assist_watch_cases(ticket_id),
  kind TEXT NOT NULL CHECK(kind IN ('sent','resolved','unresolved','reopened','rerouted','wrong')),
  occurred_at TEXT NOT NULL,
  event_id TEXT REFERENCES operations(event_id),
  PRIMARY KEY(ticket_id,kind)
);
CREATE TRIGGER assist_watch_sent AFTER INSERT ON assist_watch_cases
WHEN NEW.action='transfer'
BEGIN
  INSERT INTO assist_watch_signals VALUES(NEW.ticket_id,'sent',NEW.acted_at,NULL);
END;
CREATE TRIGGER assist_watch_response AFTER INSERT ON assist_reply_outcomes
WHEN EXISTS (SELECT 1 FROM assist_watch_cases WHERE ticket_id=NEW.ticket_id AND action='answer')
BEGIN
  INSERT INTO assist_watch_signals VALUES(NEW.ticket_id,NEW.outcome,NEW.responded_at,NEW.event_id);
END;
CREATE TRIGGER assist_watch_reopen AFTER INSERT ON ticket_sla_events
WHEN NEW.kind='reopened'
BEGIN
  INSERT INTO assist_watch_signals
    SELECT NEW.ticket_id,'reopened',NEW.occurred_at,NULL FROM assist_watch_signals r
    WHERE r.ticket_id=NEW.ticket_id AND r.kind='resolved' AND r.occurred_at<=NEW.occurred_at
      AND NOT EXISTS (SELECT 1 FROM assist_watch_signals WHERE ticket_id=NEW.ticket_id AND kind='reopened');
END;
-- A manual change of team is a review signal. Never infer an error from
-- assignment rules, a change of individual owner or a subsequent move back.
CREATE TRIGGER assist_watch_reroute AFTER INSERT ON operations
WHEN NEW.action='ticket.update' AND json_extract(NEW.detail,'$.fromGroup')<>json_extract(NEW.detail,'$.group')
BEGIN
  INSERT INTO assist_watch_signals
    SELECT c.ticket_id,'rerouted',NEW.occurred_at,NEW.event_id FROM assist_watch_cases c
    JOIN tickets t ON t.id=c.ticket_id JOIN users u ON u.id=NEW.actor_id
    WHERE c.ticket_id=NEW.target_id AND c.action='transfer' AND u.role IN ('agent','admin')
      AND u.active=1 AND t.requester_id<>u.id AND t.status IN ('open','pending')
      AND NOT EXISTS (SELECT 1 FROM assist_watch_signals WHERE ticket_id=NEW.target_id AND kind='rerouted');
END;

CREATE VIEW assist_watch_recent_cases AS
  SELECT c.*,r.kind AS outcome,p.occurred_at AS reopened,h.occurred_at AS rerouted,w.occurred_at AS wrong
  FROM assist_watch_cases c
    LEFT JOIN assist_watch_signals r ON r.ticket_id=c.ticket_id AND r.kind IN ('resolved','unresolved')
    LEFT JOIN assist_watch_signals p ON p.ticket_id=c.ticket_id AND p.kind='reopened'
    LEFT JOIN assist_watch_signals h ON h.ticket_id=c.ticket_id AND h.kind='rerouted'
    LEFT JOIN assist_watch_signals w ON w.ticket_id=c.ticket_id AND w.kind='wrong'
  WHERE c.acted_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days');

CREATE VIEW assist_watch_stats AS
  SELECT grant_key,action,target,revision,category,kind,max(acted_at) AS latest,
    count(*) AS total,count(outcome) AS responded,count(*) FILTER (WHERE outcome='unresolved') AS unresolved,
    count(*) FILTER (WHERE outcome='resolved') AS resolved,count(reopened) AS reopened,
    count(rerouted) AS rerouted,count(wrong) AS wrong
  FROM assist_watch_recent_cases GROUP BY grant_key;

CREATE VIEW assist_watch_policy AS SELECT 5 AS minimum,40 AS percent;
CREATE TABLE assist_watch_stops (
  version INTEGER PRIMARY KEY REFERENCES assist_modes(version) DEFERRABLE INITIALLY DEFERRED,
  ticket_id TEXT NOT NULL REFERENCES assist_watch_cases(ticket_id),
  reason TEXT NOT NULL CHECK(reason IN ('unresolved','reopened','rerouted','wrong')),
  affected INTEGER NOT NULL,
  denominator INTEGER NOT NULL,
  stopped_at TEXT NOT NULL
);
CREATE TABLE assist_watch_reviews (
  version INTEGER PRIMARY KEY REFERENCES assist_watch_stops(version),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  cause TEXT NOT NULL CHECK(cause IN ('knowledge','routing','policy','expected','unknown')),
  reviewed_at TEXT NOT NULL
);

-- Evaluate in the same write that produced the signal. Starting a new
-- generation immediately invalidates every pending automatic write.
CREATE TRIGGER assist_watch_check AFTER INSERT ON assist_watch_signals
WHEN (SELECT scopes FROM assist_modes ORDER BY version DESC LIMIT 1) IS NOT NULL
BEGIN
  INSERT INTO assist_watch_stops(version,ticket_id,reason,affected,denominator,stopped_at)
  SELECT live.version+1,NEW.ticket_id,r.reason,r.bad,r.base,strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM (
    SELECT s.grant_key,k.reason,
      CASE k.reason WHEN 'unresolved' THEN s.unresolved WHEN 'reopened' THEN s.reopened
        WHEN 'rerouted' THEN s.rerouted ELSE s.wrong END AS bad,
      CASE k.reason WHEN 'unresolved' THEN s.responded WHEN 'reopened' THEN s.resolved ELSE s.total END AS base
    FROM assist_watch_stats s CROSS JOIN (
      SELECT 'unresolved' AS reason UNION ALL SELECT 'reopened' UNION ALL SELECT 'rerouted' UNION ALL SELECT 'wrong'
    ) k
    WHERE s.grant_key=(SELECT grant_key FROM assist_watch_recent_cases WHERE ticket_id=NEW.ticket_id)
  ) r JOIN assist_watch_grants live ON live.grant_key=r.grant_key AND live.version=(SELECT max(version) FROM assist_modes)
  CROSS JOIN assist_watch_policy p
  WHERE (r.reason='wrong' AND r.bad>0) OR (r.base>=p.minimum AND 100*r.bad>=p.percent*r.base)
  ORDER BY r.reason='wrong' DESC,r.reason=NEW.kind DESC,r.reason LIMIT 1;
END;
CREATE TRIGGER assist_watch_fallback AFTER INSERT ON assist_watch_stops
BEGIN
  INSERT INTO assist_modes(version,mode,created_at) VALUES(NEW.version,'shadow',NEW.stopped_at);
END;

-- No prompt, response, key, ticket text or user identifier is retained.
CREATE TABLE assist_api_usage (
  request_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK(purpose IN ('reply','routing','draft','knowledge')),
  provider TEXT NOT NULL CHECK(provider IN ('openai','opencode-go')),
  model TEXT NOT NULL,
  started_at TEXT NOT NULL,
  success INTEGER NOT NULL CHECK(success IN (0,1)),
  input INTEGER, cached INTEGER, output INTEGER, usd REAL,
  PRIMARY KEY(request_id,purpose)
);
CREATE INDEX assist_usage_recent ON assist_api_usage(started_at DESC);
CREATE TRIGGER assist_watch_cases_no_update BEFORE UPDATE ON assist_watch_cases
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;
CREATE TRIGGER assist_watch_cases_no_delete BEFORE DELETE ON assist_watch_cases
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;
CREATE TRIGGER assist_watch_signals_no_update BEFORE UPDATE ON assist_watch_signals
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;
CREATE TRIGGER assist_watch_signals_no_delete BEFORE DELETE ON assist_watch_signals
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;
CREATE TRIGGER assist_watch_stops_no_update BEFORE UPDATE ON assist_watch_stops
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;
CREATE TRIGGER assist_watch_stops_no_delete BEFORE DELETE ON assist_watch_stops
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;
CREATE TRIGGER assist_watch_reviews_no_update BEFORE UPDATE ON assist_watch_reviews
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;
CREATE TRIGGER assist_watch_reviews_no_delete BEFORE DELETE ON assist_watch_reviews
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;
CREATE TRIGGER assist_api_usage_no_update BEFORE UPDATE ON assist_api_usage
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;
CREATE TRIGGER assist_api_usage_no_delete BEFORE DELETE ON assist_api_usage
BEGIN SELECT RAISE(ABORT,'Append-only monitoring record'); END;
