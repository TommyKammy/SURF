-- Every activation and stop gets a new serial. The ticket pins the last
-- visible serial before its asynchronous search starts.
CREATE TABLE policy_reply_grants (
  seq INTEGER PRIMARY KEY,
  event_id TEXT UNIQUE NOT NULL REFERENCES operations(event_id),
  version_id TEXT NOT NULL REFERENCES policy_versions(id),
  ordinal INTEGER NOT NULL CHECK(ordinal>0),
  sha TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1))
);
CREATE INDEX policy_reply_grant_lookup ON policy_reply_grants(version_id,ordinal,seq DESC);
CREATE TRIGGER policy_reply_grants_keep BEFORE DELETE ON policy_reply_grants
BEGIN SELECT RAISE(ABORT,'Permanent clause decision'); END;
CREATE TRIGGER policy_reply_grants_fixed BEFORE UPDATE ON policy_reply_grants
BEGIN SELECT RAISE(ABORT,'Immutable clause decision'); END;
CREATE TRIGGER policy_granted_text_fixed BEFORE UPDATE OF body,body_sha256 ON policy_versions
WHEN EXISTS(SELECT 1 FROM policy_reply_grants WHERE version_id=OLD.id)
BEGIN SELECT RAISE(ABORT,'Immutable approved text'); END;

CREATE TABLE policy_auto_jobs (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  run_id TEXT NOT NULL UNIQUE REFERENCES ticket_assist_runs(id),
  ceiling INTEGER NOT NULL REFERENCES policy_reply_grants(seq),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','kept','answered')),
  grant_seq INTEGER REFERENCES policy_reply_grants(seq),
  reply_id TEXT UNIQUE REFERENCES replies(id) DEFERRABLE INITIALLY DEFERRED,
  finished_at TEXT,
  CHECK((state='answered')=(reply_id IS NOT NULL)),
  CHECK((state='answered')=(grant_seq IS NOT NULL)),
  CHECK((state='pending')=(finished_at IS NULL)),
  CHECK(grant_seq<=ceiling)
);
CREATE TRIGGER policy_auto_jobs_keep BEFORE DELETE ON policy_auto_jobs
BEGIN SELECT RAISE(ABORT,'Permanent policy reply'); END;
CREATE TRIGGER policy_auto_jobs_fixed BEFORE UPDATE ON policy_auto_jobs
WHEN OLD.state<>'pending' OR NEW.run_id<>OLD.run_id OR NEW.ticket_id<>OLD.ticket_id OR NEW.ceiling<>OLD.ceiling
BEGIN SELECT RAISE(ABORT,'Fixed policy reply'); END;

-- Retain the original article gate. Policy replies have no article and
-- must exactly equal the local, pinned clause plus its provenance.
DROP TRIGGER assist_reply_author;
CREATE TRIGGER assist_reply_author BEFORE INSERT ON replies
WHEN NEW.author_id='surf-assist' AND NOT (
  NEW.visibility='public' AND EXISTS(SELECT 1 FROM users u WHERE u.id=NEW.author_id
    AND u.issuer='urn:surf:system' AND u.active=0 AND u.role='requester') AND (
    EXISTS (SELECT 1 FROM assist_reply_jobs j
      WHERE j.reply_id=NEW.id AND j.ticket_id=NEW.ticket_id AND j.state='answered'
        AND j.article_id=NEW.article_id AND j.article_version=NEW.article_version)
    OR (NEW.article_id IS NULL AND NEW.article_version IS NULL AND EXISTS (
      SELECT 1 FROM policy_auto_jobs j JOIN ticket_assist_runs s ON s.id=j.run_id AND s.ticket_id=j.ticket_id
      JOIN policy_reply_grants g ON g.seq=j.grant_seq AND g.enabled=1
      WHERE j.reply_id=NEW.id AND j.ticket_id=NEW.ticket_id AND j.state='answered'
        AND s.provider='local' AND s.decision='answer' AND s.draft=NEW.body
        AND g.version_id=json_extract(s.policy_ref,'$.id') AND g.ordinal=json_extract(s.policy_ref,'$.ordinal')
        AND g.sha=json_extract(s.policy_ref,'$.sha')
        AND NEW.body=json_extract(s.policy_ref,'$.quote')||char(10)||json_extract(s.policy_ref,'$.label')
    ))
  )
)
BEGIN SELECT RAISE(ABORT, 'Unauthorized automated reply'); END;
