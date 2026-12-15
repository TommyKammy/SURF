-- Provider state is deliberately distinct from SURF users and memberships.
CREATE TABLE surf_mock_accounts (
  external_id TEXT PRIMARY KEY NOT NULL,
  active INTEGER NOT NULL CHECK(active IN (0,1)),
  contractor_group INTEGER NOT NULL CHECK(contractor_group IN (0,1) AND contractor_group<=active),
  version INTEGER NOT NULL CHECK(version>0),
  last_ticket INTEGER NOT NULL
);
CREATE TABLE surf_contract_jobs (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  request_id TEXT NOT NULL UNIQUE REFERENCES catalog_requests(id),
  external_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('issue','disable')),
  status TEXT NOT NULL DEFAULT 'ready' CHECK(status IN ('ready','check','manual','verified')),
  result TEXT NOT NULL DEFAULT 'pending',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE surf_contract_attempts (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES operations(event_id),
  ticket_id TEXT NOT NULL REFERENCES surf_contract_jobs(ticket_id),
  version INTEGER NOT NULL,
  before_state TEXT NOT NULL,
  after_state TEXT NOT NULL,
  result TEXT NOT NULL,
  UNIQUE(ticket_id,version)
);
CREATE INDEX surf_contract_identity ON surf_contract_jobs(external_id);

-- A predicted success is insufficient. Check the resulting account and
-- group together inside the same transaction as the verification record.
CREATE TRIGGER surf_contract_verify BEFORE UPDATE OF status ON surf_contract_jobs
WHEN NEW.status='verified' AND NOT EXISTS (
  SELECT 1 FROM surf_mock_accounts a WHERE a.external_id=NEW.external_id
    AND ((NEW.kind='issue' AND a.active=1 AND a.contractor_group=1)
      OR (NEW.kind='disable' AND a.active=0 AND a.contractor_group=0)))
BEGIN
  SELECT RAISE(ABORT,'Identity state mismatch');
END;
