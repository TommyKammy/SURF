-- Each row replaces the approved scope for one external provider at the
-- recorded endpoint, model and purpose items. An empty object revokes it.
CREATE TABLE assist_external_approvals (
  version INTEGER PRIMARY KEY CHECK (version > 0),
  provider TEXT NOT NULL CHECK (provider IN ('openai','opencode-go')),
  endpoint TEXT NOT NULL,
  model TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (json_valid(scope) AND json_type(scope) = 'object'),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  created_at TEXT NOT NULL
);
CREATE INDEX assist_external_approval_provider ON assist_external_approvals(provider, version DESC);
CREATE TRIGGER assist_external_approval_immutable BEFORE UPDATE ON assist_external_approvals
BEGIN SELECT RAISE(ABORT, 'Append-only external approvals'); END;
CREATE TRIGGER assist_external_approval_no_delete BEFORE DELETE ON assist_external_approvals
BEGIN SELECT RAISE(ABORT, 'Append-only external approvals'); END;
