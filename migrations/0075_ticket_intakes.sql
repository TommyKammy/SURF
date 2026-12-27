-- Full structured-intake snapshot kept outside the audit detail. Older
-- tickets continue to read their snapshot from operations.detail.
CREATE TABLE ticket_intakes (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at TEXT NOT NULL
);
