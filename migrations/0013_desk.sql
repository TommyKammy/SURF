-- Stage 2 support desk and knowledge base.
-- Existing tickets/replies/articles keep their meaning. This migration adds
-- shared labels, duplicate merge tracking, fixed article-version citations on
-- replies, and per-user article drafts with a separate review receipt stream.

CREATE TABLE ticket_labels (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX ticket_label_name ON ticket_labels(lower(name));

CREATE TABLE ticket_label_links (
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  label_id TEXT NOT NULL REFERENCES ticket_labels(id),
  assigned_by TEXT REFERENCES users(id),
  assigned_at TEXT NOT NULL,
  PRIMARY KEY (ticket_id, label_id)
);
CREATE INDEX ticket_label_reverse ON ticket_label_links(label_id, ticket_id);

-- Shared labels are seeded once. Existing databases keep any labels already
-- created by staff and simply merge these well-known names.
INSERT OR IGNORE INTO ticket_labels(id,name,color,created_by,created_at) VALUES
  ('network','ネットワーク','#467db0',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('access','アクセス権','#8063ac',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('device','端末','#428267',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- A merged duplicate stays addressable by its old number. The source ticket is
-- closed and points at the surviving target; replies and labels move in the
-- same D1 batch. ticket_merges is an append-only audit trail of old numbers.
ALTER TABLE tickets ADD COLUMN merged_into_id TEXT REFERENCES tickets(id);
ALTER TABLE tickets ADD COLUMN merged_at TEXT;
CREATE INDEX ticket_merged_into ON tickets(merged_into_id);

-- Queue filters reuse the existing group/owner indexes. These two cover the
-- common "my assigned work" and status-filtered desk lists.
CREATE INDEX ticket_assignee ON tickets(assignee_id, status, updated_at DESC);
CREATE INDEX ticket_status ON tickets(status, updated_at DESC);

CREATE TABLE ticket_merges (
  source_ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  source_number INTEGER NOT NULL,
  target_ticket_id TEXT NOT NULL REFERENCES tickets(id),
  target_number INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  merged_by TEXT NOT NULL REFERENCES users(id),
  merged_at TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  CHECK (source_ticket_id != target_ticket_id)
);
CREATE INDEX ticket_merge_target ON ticket_merges(target_ticket_id, merged_at DESC);
CREATE TRIGGER ticket_merge_no_update BEFORE UPDATE ON ticket_merges
BEGIN SELECT RAISE(ABORT, 'Append-only ticket merges'); END;
CREATE TRIGGER ticket_merge_no_delete BEFORE DELETE ON ticket_merges
BEGIN SELECT RAISE(ABORT, 'Append-only ticket merges'); END;

-- A reply may pin one article version. The version stays readable through the
-- citation endpoint even after a newer version is published, subject to the
-- same audience rule as the pinned version.
ALTER TABLE replies ADD COLUMN article_id TEXT REFERENCES articles(id);
ALTER TABLE replies ADD COLUMN article_version INTEGER;
CREATE INDEX reply_article ON replies(article_id, article_version);

CREATE TABLE article_drafts (
  id TEXT PRIMARY KEY NOT NULL,
  article_id TEXT REFERENCES articles(id),
  author_id TEXT NOT NULL REFERENCES users(id),
  source_ticket_id TEXT REFERENCES tickets(id),
  reviewer_id TEXT REFERENCES users(id),
  base_version INTEGER NOT NULL DEFAULT 0 CHECK (base_version >= 0),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','changes_requested','approved')),
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  body TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('company','department','staff')),
  department TEXT,
  review_note TEXT,
  submitted_at TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((visibility = 'department' AND department IS NOT NULL) OR
         (visibility != 'department' AND department IS NULL)),
  CHECK (reviewer_id IS NULL OR reviewer_id != author_id)
);
CREATE UNIQUE INDEX article_draft_owner ON article_drafts(article_id, author_id)
  WHERE article_id IS NOT NULL AND status != 'approved';
CREATE INDEX article_draft_author ON article_drafts(author_id, updated_at DESC);
CREATE INDEX article_draft_reviewer ON article_drafts(reviewer_id, status, updated_at DESC);
CREATE INDEX article_draft_ticket ON article_drafts(source_ticket_id, author_id);

CREATE TABLE article_reviews (
  id TEXT PRIMARY KEY NOT NULL,
  draft_id TEXT NOT NULL REFERENCES article_drafts(id),
  draft_version INTEGER NOT NULL,
  reviewer_id TEXT NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL CHECK (decision IN ('approve','return')),
  note TEXT NOT NULL DEFAULT '',
  published_visibility TEXT CHECK (published_visibility IN ('company','department','staff')),
  published_department TEXT,
  published_version INTEGER,
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  decided_at TEXT NOT NULL,
  CHECK ((published_visibility = 'department' AND published_department IS NOT NULL) OR
         (published_visibility IS NULL) OR
         (published_visibility != 'department' AND published_department IS NULL))
);
CREATE INDEX article_review_draft ON article_reviews(draft_id, decided_at DESC);
CREATE TRIGGER article_review_no_update BEFORE UPDATE ON article_reviews
BEGIN SELECT RAISE(ABORT, 'Append-only article reviews'); END;
CREATE TRIGGER article_review_no_delete BEFORE DELETE ON article_reviews
BEGIN SELECT RAISE(ABORT, 'Append-only article reviews'); END;
