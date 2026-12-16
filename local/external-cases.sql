-- Company database only. A source may bind a reference once across both kinds.
-- Only trusted intake may create bindings. There is no HTTP write route.
CREATE TABLE surf_case_links (
  source TEXT NOT NULL,
  external_ref TEXT NOT NULL CHECK(length(external_ref) BETWEEN 1 AND 128
    AND external_ref NOT GLOB '*[^A-Za-z0-9_-]*'),
  kind TEXT NOT NULL CHECK(kind IN ('incident','request')),
  target_id TEXT NOT NULL,
  PRIMARY KEY(source,external_ref),
  UNIQUE(source,kind,target_id)
);

-- A quota slot is committed before attempting a read. Missing completion
-- records indicate an interrupted attempt, never a successful empty page.
CREATE TABLE surf_case_admissions (
  correlation_id TEXT NOT NULL PRIMARY KEY,
  client_id TEXT NOT NULL,
  occurred_at INTEGER NOT NULL
);
CREATE INDEX surf_case_window ON surf_case_admissions(client_id,occurred_at);

CREATE TABLE surf_case_reads (
  correlation_id TEXT NOT NULL PRIMARY KEY,
  company TEXT NOT NULL,
  client_id TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('incident','request')),
  operation TEXT NOT NULL CHECK(operation IN ('list','get')),
  result TEXT NOT NULL,
  returned INTEGER NOT NULL CHECK(returned BETWEEN 0 AND 50),
  occurred_at INTEGER NOT NULL
);
CREATE INDEX surf_case_failures ON surf_case_reads(result,occurred_at);
CREATE TRIGGER surf_case_reads_no_update BEFORE UPDATE ON surf_case_reads
BEGIN SELECT RAISE(ABORT,'Append-only case audit'); END;
CREATE TRIGGER surf_case_reads_no_delete BEFORE DELETE ON surf_case_reads
BEGIN SELECT RAISE(ABORT,'Append-only case audit'); END;
CREATE TRIGGER surf_case_slots_no_update BEFORE UPDATE ON surf_case_admissions
BEGIN SELECT RAISE(ABORT,'Append-only case admissions'); END;
CREATE TRIGGER surf_case_slots_no_delete BEFORE DELETE ON surf_case_admissions
BEGIN SELECT RAISE(ABORT,'Append-only case admissions'); END;

CREATE INDEX surf_case_submissions ON operations(target_id,actor_id) WHERE action='catalog.submit';
CREATE INDEX surf_case_ticket_order ON tickets(updated_at,id) WHERE kind='incident'
  AND parent_ticket_id IS NULL AND merged_into_id IS NULL AND assignee_id IS NOT NULL;
CREATE INDEX surf_case_request_order ON catalog_requests(updated_at,id);
