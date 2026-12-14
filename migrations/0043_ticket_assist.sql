-- A run is a private recommendation only. Its ID is the event of the Web
-- creation or explicitly requested refresh. Consent is fixed at intake.
CREATE TABLE ticket_assist_runs (
  id TEXT PRIMARY KEY NOT NULL REFERENCES operations(event_id),
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  ticket_version INTEGER NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('local','openai','opencode-go')),
  model TEXT NOT NULL,
  effort TEXT,
  consent TEXT NOT NULL CHECK(json_valid(consent)),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','ready','failed','stale')),
  created_at TEXT NOT NULL,
  finished_at TEXT,
  decision TEXT CHECK(decision IN ('answer','clarify','escalate')),
  draft TEXT,
  reason TEXT,
  group_id TEXT REFERENCES support_groups(id),
  article_id TEXT,
  article_version INTEGER,
  evidence TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(evidence)),
  FOREIGN KEY(article_id,article_version) REFERENCES article_versions(article_id,version)
);
CREATE INDEX ticket_assist_latest ON ticket_assist_runs(ticket_id);
CREATE INDEX ticket_assist_meter ON ticket_assist_runs(created_at) WHERE provider <> 'local';

CREATE TABLE ticket_assist_reviews (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES operations(event_id),
  run_id TEXT NOT NULL REFERENCES ticket_assist_runs(id),
  feedback TEXT NOT NULL CHECK(feedback IN ('helpful','incorrect','wrong_group','used','edited'))
);
CREATE INDEX ticket_assist_reviews_run ON ticket_assist_reviews(run_id);
CREATE TRIGGER ticket_assist_review_immutable BEFORE UPDATE ON ticket_assist_reviews
BEGIN SELECT RAISE(ABORT, 'Append-only assist reviews'); END;
CREATE TRIGGER ticket_assist_review_no_delete BEFORE DELETE ON ticket_assist_reviews
BEGIN SELECT RAISE(ABORT, 'Append-only assist reviews'); END;
