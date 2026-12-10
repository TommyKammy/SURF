ALTER TABLE tickets ADD COLUMN kind TEXT NOT NULL DEFAULT 'incident' CHECK (kind IN ('incident','request'));
UPDATE tickets SET kind = 'request' WHERE id = 'c0000000-0000-4000-8000-000000000002';
ALTER TABLE users ADD COLUMN authz_version INTEGER NOT NULL DEFAULT 1 CHECK (authz_version > 0);

CREATE TRIGGER update_authz_on_user_change AFTER UPDATE OF role, department, active ON users
WHEN OLD.role IS NOT NEW.role OR OLD.department IS NOT NEW.department OR OLD.active IS NOT NEW.active
BEGIN UPDATE users SET authz_version = authz_version + 1 WHERE id = NEW.id; END;
CREATE TRIGGER update_authz_on_membership_insert AFTER INSERT ON memberships
BEGIN UPDATE users SET authz_version = authz_version + 1 WHERE id = NEW.user_id; END;
CREATE TRIGGER update_authz_on_membership_delete AFTER DELETE ON memberships
BEGIN UPDATE users SET authz_version = authz_version + 1 WHERE id = OLD.user_id; END;
CREATE TRIGGER update_authz_on_membership_update AFTER UPDATE ON memberships
BEGIN UPDATE users SET authz_version = authz_version + 1 WHERE id IN (OLD.user_id,NEW.user_id); END;
