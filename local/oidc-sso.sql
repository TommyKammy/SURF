CREATE TABLE surf_oidc_states (
  state_hash TEXT PRIMARY KEY NOT NULL,
  binding_hash TEXT NOT NULL,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  return_to TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX surf_oidc_states_expiry ON surf_oidc_states(expires_at);
CREATE TABLE surf_oidc_sessions (
  token TEXT PRIMARY KEY NOT NULL
);
CREATE TRIGGER IF NOT EXISTS surf_clean_oidc_session AFTER DELETE ON local_sessions
BEGIN DELETE FROM surf_oidc_sessions WHERE token=OLD.token; END;
