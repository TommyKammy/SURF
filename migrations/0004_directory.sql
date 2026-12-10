ALTER TABLE users ADD COLUMN email TEXT;
ALTER TABLE users ADD COLUMN job_title TEXT;
ALTER TABLE users ADD COLUMN manager_id TEXT REFERENCES users(id);
ALTER TABLE users ADD COLUMN language TEXT NOT NULL DEFAULT 'ja' CHECK (language IN ('ja','en'));
ALTER TABLE users ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0);
ALTER TABLE users ADD COLUMN updated_at TEXT;

ALTER TABLE support_groups ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1));
ALTER TABLE support_groups ADD COLUMN successor_id TEXT REFERENCES support_groups(id);
ALTER TABLE support_groups ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0);

CREATE TABLE departments (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL UNIQUE,
  parent_id TEXT REFERENCES departments(id),
  head_user_id TEXT REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (id != parent_id)
);
CREATE INDEX department_parent ON departments(parent_id);
CREATE INDEX department_head ON departments(head_user_id);

-- Existing local databases: fill directory defaults before adding strict indexes.
UPDATE users SET email = id || '@example.test' WHERE email IS NULL;
UPDATE users SET job_title = CASE id
  WHEN 'requester' THEN '総務担当'
  WHEN 'agent' THEN 'サポート担当'
  WHEN 'platform-agent' THEN '基盤担当'
  WHEN 'admin' THEN 'IT 管理者'
  WHEN 'manager' THEN '総務部長'
  WHEN 'service-owner' THEN 'システム責任者'
  ELSE NULL END
  WHERE job_title IS NULL;
UPDATE users SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE updated_at IS NULL;
UPDATE users SET manager_id = (SELECT approver_id FROM catalog_managers m WHERE m.user_id = users.id)
  WHERE manager_id IS NULL AND EXISTS (SELECT 1 FROM catalog_managers m WHERE m.user_id = users.id);

INSERT OR IGNORE INTO departments(id,title,parent_id,head_user_id,version,created_at,updated_at) VALUES
('dept-hq','本社',NULL,NULL,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('dept-general','総務','dept-hq',NULL,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('dept-it','IT','dept-hq',NULL,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT OR IGNORE INTO departments(id,title,parent_id,head_user_id,version,created_at,updated_at)
SELECT 'dept-' || printf('%04d', row_number() OVER (ORDER BY src.title)), src.title, NULL, NULL, 1,
  strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM (SELECT DISTINCT department AS title FROM users WHERE department IS NOT NULL) src
WHERE NOT EXISTS (SELECT 1 FROM departments d WHERE d.title = src.title);
UPDATE departments SET head_user_id = 'manager' WHERE title = '総務' AND head_user_id IS NULL AND EXISTS (SELECT 1 FROM users WHERE id = 'manager' AND active = 1);
UPDATE departments SET head_user_id = 'service-owner' WHERE title = 'IT' AND head_user_id IS NULL AND EXISTS (SELECT 1 FROM users WHERE id = 'service-owner' AND active = 1);

CREATE UNIQUE INDEX users_email_unique ON users(lower(email));

-- Seed rows are inserted after all migrations, so defaults and the manager mapping are maintained by triggers.
CREATE TRIGGER user_directory_defaults AFTER INSERT ON users
BEGIN UPDATE users SET email = COALESCE(NEW.email, NEW.id || '@example.test'), job_title = COALESCE(NEW.job_title, CASE NEW.id WHEN 'requester' THEN '総務担当' WHEN 'agent' THEN 'サポート担当' WHEN 'platform-agent' THEN '基盤担当' WHEN 'admin' THEN 'IT 管理者' WHEN 'manager' THEN '総務部長' WHEN 'service-owner' THEN 'システム責任者' ELSE NULL END), updated_at = COALESCE(NEW.updated_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE id = NEW.id; UPDATE departments SET head_user_id = NEW.id, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE head_user_id IS NULL AND title = CASE NEW.id WHEN 'manager' THEN '総務' WHEN 'service-owner' THEN 'IT' ELSE NULL END; END;

CREATE TRIGGER catalog_manager_directory_insert AFTER INSERT ON catalog_managers
BEGIN UPDATE users SET manager_id = COALESCE(manager_id, NEW.approver_id) WHERE id = NEW.user_id; END;
CREATE TRIGGER catalog_manager_directory_update AFTER UPDATE ON catalog_managers
WHEN OLD.approver_id IS NOT NEW.approver_id
BEGIN UPDATE users SET manager_id = NEW.approver_id WHERE id = NEW.user_id AND manager_id = OLD.approver_id; END;
CREATE TRIGGER catalog_manager_directory_delete AFTER DELETE ON catalog_managers
BEGIN UPDATE users SET manager_id = NULL WHERE id = OLD.user_id AND manager_id = OLD.approver_id; END;

CREATE TRIGGER membership_user_version_insert AFTER INSERT ON memberships
BEGIN UPDATE users SET version = version + 1 WHERE id = NEW.user_id; END;
CREATE TRIGGER membership_user_version_delete AFTER DELETE ON memberships
BEGIN UPDATE users SET version = version + 1 WHERE id = OLD.user_id; END;
CREATE TRIGGER membership_user_version_update AFTER UPDATE ON memberships
BEGIN UPDATE users SET version = version + 1 WHERE id IN (OLD.user_id,NEW.user_id); END;
