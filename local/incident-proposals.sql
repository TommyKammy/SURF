-- Each installation has its own company DB. A source reference outlives
-- credentials, HTTP operations, edits and pending content.
CREATE TABLE surf_incident_proposals (
  id TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL,
  external_ref TEXT NOT NULL,
  group_id TEXT NOT NULL REFERENCES support_groups(id),
  client_id TEXT NOT NULL,
  correlation_id TEXT UNIQUE NOT NULL,
  initial_hash TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','rejected','created')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  ticket_id TEXT UNIQUE REFERENCES tickets(id),
  decision_event TEXT UNIQUE REFERENCES operations(event_id),
  UNIQUE(source,external_ref),
  CHECK((state='created')=(ticket_id IS NOT NULL)),
  CHECK((state='pending')=(decision_event IS NULL))
);
CREATE INDEX surf_proposal_queue ON surf_incident_proposals(state,group_id,created_at,id);
CREATE TABLE surf_proposal_payloads (
  proposal_id TEXT PRIMARY KEY NOT NULL REFERENCES surf_incident_proposals(id),
  body TEXT NOT NULL CHECK(json_valid(body))
);
CREATE TABLE surf_proposal_operations (
  client_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL REFERENCES surf_incident_proposals(id),
  PRIMARY KEY(client_id,operation_id)
);
CREATE TABLE surf_proposal_access (
  correlation_id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT,
  operation TEXT NOT NULL,
  proposal_id TEXT REFERENCES surf_incident_proposals(id),
  result TEXT NOT NULL,
  occurred_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX surf_proposal_rejections ON surf_proposal_access(result,occurred_at);
CREATE TRIGGER surf_proposal_access_immutable BEFORE UPDATE ON surf_proposal_access
BEGIN SELECT RAISE(ABORT,'Append-only proposal access'); END;
CREATE TRIGGER surf_proposal_access_retain BEFORE DELETE ON surf_proposal_access
BEGIN SELECT RAISE(ABORT,'Append-only proposal access'); END;
CREATE TABLE surf_proposal_reviews (
  id TEXT PRIMARY KEY NOT NULL REFERENCES operations(event_id),
  proposal_id TEXT NOT NULL REFERENCES surf_incident_proposals(id),
  version INTEGER NOT NULL,
  input_hash TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  authz INTEGER NOT NULL,
  run TEXT NOT NULL,
  automation_revision INTEGER,
  group_version INTEGER NOT NULL,
  actor_version INTEGER NOT NULL,
  reviewed_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
-- Reserve the reference against other kinds even after rejection or expiry.
CREATE TRIGGER surf_proposal_reserve BEFORE INSERT ON surf_case_links
WHEN EXISTS (SELECT 1 FROM surf_incident_proposals p WHERE p.source=NEW.source
  AND p.external_ref=NEW.external_ref AND (NEW.kind!='incident' OR p.ticket_id IS NOT NEW.target_id))
BEGIN SELECT RAISE(ABORT,'Reserved external reference'); END;
CREATE TRIGGER surf_proposal_bind AFTER UPDATE OF ticket_id ON surf_incident_proposals
WHEN NEW.ticket_id IS NOT NULL
BEGIN
  INSERT INTO surf_case_links(source,external_ref,kind,target_id)
  VALUES(NEW.source,NEW.external_ref,'incident',NEW.ticket_id);
END;
