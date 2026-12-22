CREATE TABLE surf_contract_locks (
  external_id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES surf_contract_jobs(ticket_id),
  version INTEGER NOT NULL,
  token TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE surf_contract_bindings (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES surf_contract_jobs(ticket_id),
  provider TEXT NOT NULL CHECK(provider IN ('mock','okta')),
  binding TEXT NOT NULL
);
CREATE TABLE surf_contract_order (
  external_id TEXT PRIMARY KEY NOT NULL,
  last_ticket INTEGER NOT NULL CHECK(last_ticket > 0)
);
