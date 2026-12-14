-- Derived text for matching only. Citations always come from the approved body.
CREATE TABLE policy_clauses (
  version_id TEXT NOT NULL REFERENCES policy_versions(id),
  ordinal INTEGER NOT NULL CHECK (ordinal > 0),
  body_sha256 TEXT NOT NULL,
  heading TEXT NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY (version_id,ordinal)
) WITHOUT ROWID;
