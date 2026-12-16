-- Company database only. Identity, initial fingerprint and receipt survive
-- expiry or disposal of the separate, unsubmitted answers.
CREATE TABLE surf_request_drafts (
  id TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL,
  client_id TEXT NOT NULL,
  external_ref TEXT NOT NULL,
  correlation_id TEXT UNIQUE NOT NULL,
  initial_hash TEXT NOT NULL,
  item_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  group_id TEXT NOT NULL REFERENCES support_groups(id),
  recipient_ref TEXT NOT NULL,
  recipient_id TEXT NOT NULL REFERENCES users(id),
  authz INTEGER NOT NULL,
  department TEXT NOT NULL,
  external_fields TEXT NOT NULL CHECK(json_valid(external_fields)),
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','submitted','discarded')),
  version INTEGER NOT NULL DEFAULT 1,
  decision_event TEXT UNIQUE REFERENCES operations(event_id),
  request_id TEXT UNIQUE,
  submitted_revision INTEGER,
  review_id TEXT REFERENCES operations(event_id),
  UNIQUE(source,external_ref),
  FOREIGN KEY(item_id,revision) REFERENCES catalog_revisions(item_id,revision),
  CHECK((state='draft')=(decision_event IS NULL)),
  CHECK((state='submitted')=(request_id IS NOT NULL)),
  CHECK((state='submitted')=(review_id IS NOT NULL))
);
CREATE INDEX surf_draft_inbox ON surf_request_drafts(recipient_id,state,created_at,id);
CREATE TABLE surf_draft_payloads (
  draft_id TEXT PRIMARY KEY NOT NULL REFERENCES surf_request_drafts(id),
  answers TEXT NOT NULL CHECK(json_valid(answers))
);
CREATE TABLE surf_draft_operations (
  client_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  draft_id TEXT NOT NULL REFERENCES surf_request_drafts(id),
  PRIMARY KEY(client_id,operation_id)
);
CREATE TABLE surf_draft_access (
  correlation_id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT,
  operation TEXT NOT NULL,
  draft_id TEXT REFERENCES surf_request_drafts(id),
  result TEXT NOT NULL,
  occurred_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX surf_draft_failures ON surf_draft_access(client_id,occurred_at);
CREATE TRIGGER surf_draft_access_immutable BEFORE UPDATE ON surf_draft_access
BEGIN SELECT RAISE(ABORT,'Append-only draft access'); END;
CREATE TRIGGER surf_draft_access_retain BEFORE DELETE ON surf_draft_access
BEGIN SELECT RAISE(ABORT,'Append-only draft access'); END;
CREATE TRIGGER surf_draft_reserve BEFORE INSERT ON surf_case_links
WHEN EXISTS (SELECT 1 FROM surf_request_drafts d WHERE d.source=NEW.source
  AND d.external_ref=NEW.external_ref AND (NEW.kind!='request' OR d.request_id IS NOT NEW.target_id))
BEGIN SELECT RAISE(ABORT,'Reserved draft reference'); END;
CREATE TRIGGER surf_draft_finish AFTER UPDATE OF state ON surf_request_drafts
WHEN NEW.state IN ('submitted','discarded')
BEGIN
  INSERT INTO surf_case_links(source,external_ref,kind,target_id)
  SELECT NEW.source,NEW.external_ref,'request',NEW.request_id WHERE NEW.state='submitted';
  DELETE FROM surf_draft_payloads WHERE draft_id=NEW.id;
END;
