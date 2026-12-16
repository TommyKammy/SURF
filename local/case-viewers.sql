-- Opt-in local delegation. Only a digest is kept. A new pairing supersedes
-- the previous one, and ending the issuing session removes the pairing.
CREATE TABLE surf_case_viewers (
  client_id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  session_hash TEXT NOT NULL REFERENCES local_sessions(token) ON DELETE CASCADE,
  authz_version INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL
);
ALTER TABLE surf_case_reads ADD COLUMN viewer_id TEXT REFERENCES users(id);
