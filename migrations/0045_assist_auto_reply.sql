-- Approval applies to a specific published version. Stopping and re-enabling
-- cannot revive a previously queued ticket, even with identical settings.
CREATE TABLE assist_reply_policies (
  version INTEGER PRIMARY KEY CHECK (version > 0),
  provider TEXT NOT NULL CHECK (provider IN ('off','local','openai','opencode-go')),
  articles TEXT NOT NULL CHECK (json_valid(articles) AND json_type(articles)='array'),
  event_id TEXT UNIQUE REFERENCES operations(event_id),
  created_at TEXT NOT NULL
);
INSERT INTO assist_reply_policies VALUES (1,'off','[]',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
CREATE TRIGGER assist_reply_policy_immutable BEFORE UPDATE ON assist_reply_policies
BEGIN SELECT RAISE(ABORT, 'Append-only reply policies'); END;
CREATE TRIGGER assist_reply_policy_no_delete BEFORE DELETE ON assist_reply_policies
BEGIN SELECT RAISE(ABORT, 'Append-only reply policies'); END;

-- Only an explicit matching Web submission inserts a job. The provider is
-- the recorded consent. A successful job is also the immutable audit record.
CREATE TABLE assist_reply_jobs (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  run_id TEXT NOT NULL UNIQUE REFERENCES ticket_assist_runs(id),
  policy_version INTEGER NOT NULL REFERENCES assist_reply_policies(version),
  provider TEXT NOT NULL CHECK (provider IN ('local','openai','opencode-go')),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','running','kept','failed','answered')),
  outcome TEXT,
  model TEXT,
  effort TEXT,
  started_at TEXT,
  finished_at TEXT,
  article_id TEXT,
  article_version INTEGER,
  reply_id TEXT UNIQUE REFERENCES replies(id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (article_id,article_version) REFERENCES article_versions(article_id,version),
  CHECK ((state='answered') = (reply_id IS NOT NULL)),
  CHECK (state<>'answered' OR (finished_at IS NOT NULL AND article_id IS NOT NULL AND article_version IS NOT NULL))
);
CREATE INDEX assist_reply_meter ON assist_reply_jobs(started_at) WHERE provider<>'local';
CREATE INDEX assist_reply_recent ON assist_reply_jobs(finished_at DESC) WHERE state='answered';
CREATE TRIGGER assist_reply_terminal BEFORE UPDATE ON assist_reply_jobs
WHEN OLD.state IN ('kept','failed','answered')
BEGIN SELECT RAISE(ABORT, 'Completed reply job'); END;
CREATE TRIGGER assist_reply_no_delete BEFORE DELETE ON assist_reply_jobs
BEGIN SELECT RAISE(ABORT, 'Permanent reply job'); END;

-- The author is created lazily with the first posted reply. It can never
-- sign in, receive assignments, count as a human responder or join a team.
CREATE TRIGGER assist_author_protect BEFORE UPDATE OF id,issuer,subject,role,name,active ON users
WHEN OLD.id='surf-assist'
BEGIN SELECT RAISE(ABORT, 'Reserved reply author'); END;
CREATE TRIGGER assist_author_membership BEFORE INSERT ON memberships WHEN NEW.user_id='surf-assist'
BEGIN SELECT RAISE(ABORT, 'Reserved reply author'); END;
CREATE TRIGGER assist_reply_author BEFORE INSERT ON replies
WHEN NEW.author_id='surf-assist' AND NOT EXISTS (
  SELECT 1 FROM assist_reply_jobs j JOIN users u ON u.id=NEW.author_id
  WHERE j.reply_id=NEW.id AND j.ticket_id=NEW.ticket_id AND j.state='answered'
    AND j.article_id=NEW.article_id AND j.article_version=NEW.article_version
    AND NEW.visibility='public' AND u.issuer='urn:surf:system' AND u.active=0 AND u.role='requester'
)
BEGIN SELECT RAISE(ABORT, 'Unauthorized automated reply'); END;
