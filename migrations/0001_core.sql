CREATE TABLE support_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE
);
INSERT INTO support_groups VALUES ('helpdesk','IT ヘルプデスク'), ('platform','基盤・アクセス');

CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('requester','agent','admin')),
  department TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  UNIQUE (issuer, subject)
);

CREATE TABLE memberships (
  user_id TEXT NOT NULL REFERENCES users(id),
  group_id TEXT NOT NULL REFERENCES support_groups(id),
  PRIMARY KEY (user_id, group_id)
);

CREATE TABLE tickets (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  requester_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('account','device','network','software','other')),
  impact INTEGER NOT NULL CHECK (impact BETWEEN 1 AND 3),
  urgency INTEGER NOT NULL CHECK (urgency BETWEEN 1 AND 3),
  priority INTEGER GENERATED ALWAYS AS (
    CASE WHEN impact * urgency >= 9 THEN 1 WHEN impact * urgency >= 4 THEN 2
         WHEN impact * urgency >= 2 THEN 3 ELSE 4 END
  ) STORED,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending','resolved','closed')),
  group_id TEXT NOT NULL REFERENCES support_groups(id),
  assignee_id TEXT REFERENCES users(id),
  tags TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
);
CREATE INDEX ticket_owner ON tickets(requester_id, updated_at DESC, number DESC);
CREATE INDEX ticket_group ON tickets(group_id, updated_at DESC, number DESC);

CREATE TABLE replies (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  author_id TEXT NOT NULL REFERENCES users(id),
  visibility TEXT NOT NULL CHECK (visibility IN ('public','private')),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX reply_ticket ON replies(ticket_id, created_at DESC, id DESC);

CREATE TABLE articles (
  id TEXT PRIMARY KEY NOT NULL,
  current_version INTEGER NOT NULL CHECK (current_version > 0),
  published_version INTEGER,
  FOREIGN KEY (id, current_version) REFERENCES article_versions(article_id, version) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (id, published_version) REFERENCES article_versions(article_id, version) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE article_versions (
  article_id TEXT NOT NULL REFERENCES articles(id),
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  body TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('company','department','staff')),
  department TEXT,
  author_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  CHECK ((visibility = 'department' AND department IS NOT NULL) OR
         (visibility != 'department' AND department IS NULL)),
  PRIMARY KEY (article_id, version)
);
CREATE TABLE feedback (
  article_id TEXT NOT NULL,
  article_version INTEGER NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  helpful INTEGER NOT NULL CHECK (helpful IN (0,1)),
  PRIMARY KEY (article_id, article_version, user_id),
  FOREIGN KEY (article_id, article_version) REFERENCES article_versions(article_id, version)
);

-- Successful operations are both replay receipts and committed audit evidence.
CREATE TABLE operations (
  event_id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  operation_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  detail TEXT NOT NULL CHECK (json_valid(detail)),
  correlation_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  policy_revision INTEGER NOT NULL DEFAULT 1 CHECK (policy_revision = 1),
  UNIQUE (actor_id, operation_id)
);
CREATE INDEX operation_recent ON operations(occurred_at DESC, event_id DESC);
CREATE TRIGGER no_operation_update BEFORE UPDATE ON operations
BEGIN SELECT RAISE(ABORT, 'Append-only operations'); END;
CREATE TRIGGER no_operation_delete BEFORE DELETE ON operations
BEGIN SELECT RAISE(ABORT, 'Append-only operations'); END;

CREATE TABLE access_events (
  correlation_id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT REFERENCES users(id),
  action TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  policy_revision INTEGER NOT NULL DEFAULT 1 CHECK (policy_revision = 1)
);
CREATE TRIGGER no_access_event_update BEFORE UPDATE ON access_events
BEGIN SELECT RAISE(ABORT, 'Append-only access events'); END;
CREATE TRIGGER no_access_event_delete BEFORE DELETE ON access_events
BEGIN SELECT RAISE(ABORT, 'Append-only access events'); END;

CREATE TABLE local_sessions (
  token TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);
