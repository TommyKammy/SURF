-- Administrator stops for external returns and sends.
-- The newest row for each (kind, target) is the current state. No row means
-- not stopped. Rows are immutable; a change appends a new version.
CREATE TABLE IF NOT EXISTS external_stops (
  version INTEGER PRIMARY KEY CHECK(version > 0),
  kind TEXT NOT NULL CHECK(kind IN ('return','case','summary','identity','email','slack','teams')),
  target TEXT NOT NULL,
  stopped INTEGER NOT NULL CHECK(stopped IN (0,1)),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  created_at TEXT NOT NULL,
  CHECK (
    (kind IN ('return','identity','email','slack','teams') AND target = '')
    OR (kind IN ('case','summary') AND length(target) BETWEEN 1 AND 80)
  )
);
CREATE INDEX IF NOT EXISTS external_stops_item ON external_stops(kind,target,version);
CREATE TRIGGER IF NOT EXISTS external_stop_fixed BEFORE UPDATE ON external_stops
BEGIN SELECT RAISE(ABORT,'Immutable external stop'); END;
CREATE TRIGGER IF NOT EXISTS external_stop_keep BEFORE DELETE ON external_stops
BEGIN SELECT RAISE(ABORT,'Permanent external stop'); END;

UPDATE governance_retention_policies
SET tables_json = json_insert(tables_json, '$[#]', 'external_stops')
WHERE id = 'settings'
  AND NOT EXISTS (SELECT 1 FROM json_each(tables_json) WHERE value = 'external_stops');
