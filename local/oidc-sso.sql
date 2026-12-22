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
