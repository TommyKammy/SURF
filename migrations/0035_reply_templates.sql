-- Reply templates (SMB operations automation, item 2).
--
-- Staff keep reusable reply texts in three scopes: personal (only the owner),
-- a support group (its members, and administrators who already see every
-- group's tickets) and global (every agent reads, only administrators edit).
-- A template is inserted into the reply box, its variables expanded on the
-- screen and edited before sending; it is never sent by itself. The reply
-- keeps no reference to the template, so the requester's API cannot show its
-- name or ID; reply_template_uses records the use against the reply instead.

CREATE TABLE IF NOT EXISTS reply_templates (
  id TEXT PRIMARY KEY NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('personal','group','global')),
  owner_id TEXT REFERENCES users(id),
  group_id TEXT REFERENCES support_groups(id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 8000),
  -- The status the reply box proposes after sending; the agent can change it.
  next_status TEXT CHECK (next_status IS NULL OR next_status IN ('open','pending','resolved')),
  article_id TEXT,
  article_version INTEGER,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL,
  CHECK ((scope = 'personal' AND owner_id IS NOT NULL AND group_id IS NULL)
    OR (scope = 'group' AND group_id IS NOT NULL AND owner_id IS NULL)
    OR (scope = 'global' AND owner_id IS NULL AND group_id IS NULL)),
  CHECK ((article_id IS NULL) = (article_version IS NULL)),
  FOREIGN KEY (article_id, article_version) REFERENCES article_versions(article_id, version)
);
CREATE INDEX IF NOT EXISTS reply_template_owner ON reply_templates(owner_id, active);
CREATE INDEX IF NOT EXISTS reply_template_group ON reply_templates(group_id, active);
CREATE INDEX IF NOT EXISTS reply_template_scope ON reply_templates(scope, active);

-- One row per reply sent from a template. Append-only.
CREATE TABLE IF NOT EXISTS reply_template_uses (
  reply_id TEXT PRIMARY KEY NOT NULL REFERENCES replies(id),
  template_id TEXT NOT NULL REFERENCES reply_templates(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  used_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reply_template_use_recent ON reply_template_uses(template_id, used_at);
CREATE TRIGGER IF NOT EXISTS reply_template_use_no_update BEFORE UPDATE ON reply_template_uses
BEGIN SELECT RAISE(ABORT, 'reply template uses are append-only'); END;
CREATE TRIGGER IF NOT EXISTS reply_template_use_no_delete BEFORE DELETE ON reply_template_uses
BEGIN SELECT RAISE(ABORT, 'reply template uses are append-only'); END;
