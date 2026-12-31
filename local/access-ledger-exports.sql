CREATE TABLE IF NOT EXISTS surf_ledger_exports (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  exported_at TEXT NOT NULL
);
