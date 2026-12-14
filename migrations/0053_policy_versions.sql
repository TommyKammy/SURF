-- A submission is a snapshot. Neither an approval nor a return edits it.
CREATE TABLE policy_versions (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  edition TEXT NOT NULL,
  title TEXT NOT NULL,
  owner TEXT NOT NULL,
  effective TEXT NOT NULL,
  expires TEXT CHECK (expires IS NULL OR expires >= effective),
  classification TEXT NOT NULL CHECK (classification IN ('internal','confidential')),
  audience TEXT NOT NULL CHECK (audience IN ('company','staff','department','group')),
  department_id TEXT REFERENCES departments(id),
  group_id TEXT REFERENCES support_groups(id),
  allow_ai INTEGER NOT NULL DEFAULT 0 CHECK (allow_ai IN (0,1)),
  allow_external INTEGER NOT NULL DEFAULT 0 CHECK (allow_external IN (0,1)),
  allow_reply INTEGER NOT NULL DEFAULT 0 CHECK (allow_reply IN (0,1)),
  filename TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  body TEXT NOT NULL,
  body_sha256 TEXT NOT NULL,
  author_id TEXT NOT NULL REFERENCES users(id),
  reviewer_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE(code,revision),
  CHECK (author_id <> reviewer_id),
  CHECK ((audience = 'department') = (department_id IS NOT NULL)),
  CHECK ((audience = 'group') = (group_id IS NOT NULL)),
  CHECK (classification = 'internal' OR (audience <> 'company' AND allow_external = 0 AND allow_reply = 0)),
  CHECK (allow_external <= allow_ai AND allow_reply <= allow_ai),
  CHECK (allow_reply = 0 OR audience = 'company')
);
CREATE INDEX policy_inbox ON policy_versions(reviewer_id,created_at);
CREATE TABLE policy_decisions (
  version_id TEXT PRIMARY KEY NOT NULL REFERENCES policy_versions(id),
  outcome TEXT NOT NULL CHECK (outcome IN ('approved','returned','cancelled')),
  actor_id TEXT NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  decided_at TEXT NOT NULL
);
-- Withdrawal applies to the entire document, including scheduled versions.
CREATE TABLE policy_withdrawals (
  code TEXT PRIMARY KEY NOT NULL,
  version_id TEXT NOT NULL REFERENCES policy_versions(id),
  actor_id TEXT NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  withdrawn_at TEXT NOT NULL
);
