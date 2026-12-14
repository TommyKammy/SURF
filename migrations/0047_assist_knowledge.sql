-- Only the original Web intake can grant this separate, optional purpose.
ALTER TABLE ticket_assist_runs ADD COLUMN knowledge_consent TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(knowledge_consent) AND json_type(knowledge_consent)='array');
CREATE TRIGGER assist_knowledge_consent_fixed BEFORE UPDATE OF knowledge_consent ON ticket_assist_runs
BEGIN SELECT RAISE(ABORT, 'Intake knowledge consent is immutable'); END;

-- The operation reserves a draft ID before a model is invoked. Only a ready
-- result has a draft. Never copy ticket text or model responses into the log.
CREATE TABLE assist_knowledge_runs (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES operations(event_id),
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  ticket_version INTEGER NOT NULL,
  reply_id TEXT NOT NULL REFERENCES replies(id),
  reason TEXT NOT NULL CHECK (reason IN ('unresolved','reopened','escalated','assisted')),
  mode TEXT NOT NULL CHECK (mode IN ('improve','new')),
  article_id TEXT,
  article_version INTEGER,
  provider TEXT NOT NULL CHECK (provider IN ('local','openai','opencode-go')),
  model TEXT NOT NULL,
  effort TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  state TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running','ready','failed','stale')),
  draft_id TEXT UNIQUE REFERENCES article_drafts(id),
  FOREIGN KEY(article_id,article_version) REFERENCES article_versions(article_id,version),
  CHECK ((mode='improve')=(article_id IS NOT NULL) AND (article_id IS NULL)=(article_version IS NULL)),
  CHECK ((state='running')=(finished_at IS NULL) AND (state='ready')=(draft_id IS NOT NULL))
);
CREATE UNIQUE INDEX assist_knowledge_once ON assist_knowledge_runs(ticket_id,reply_id)
  WHERE state IN ('running','ready');
CREATE INDEX assist_knowledge_meter ON assist_knowledge_runs(started_at) WHERE provider<>'local';
CREATE TRIGGER assist_knowledge_terminal BEFORE UPDATE ON assist_knowledge_runs
WHEN OLD.state<>'running'
BEGIN SELECT RAISE(ABORT, 'Completed knowledge run'); END;
CREATE TRIGGER assist_knowledge_no_delete BEFORE DELETE ON assist_knowledge_runs
BEGIN SELECT RAISE(ABORT, 'Permanent knowledge run'); END;

-- A reviewer can lose a race to another publication. Keep the historical
-- draft and reviews intact without blocking work on the new public version.
DROP INDEX article_draft_owner;
CREATE UNIQUE INDEX article_draft_owner ON article_drafts(article_id,author_id,base_version)
  WHERE article_id IS NOT NULL AND status != 'approved';
