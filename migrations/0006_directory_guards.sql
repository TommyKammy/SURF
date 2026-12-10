-- Stage 1a integrity guards. Application checks return the friendly error; these
-- triggers keep the same invariants when two updates are committed concurrently.
-- User profile versions still follow membership changes. Support-group versions
-- are incremented once by the group API write, not by each membership row.
DROP TRIGGER IF EXISTS membership_user_version_insert;
DROP TRIGGER IF EXISTS membership_user_version_delete;
DROP TRIGGER IF EXISTS membership_user_version_update;
CREATE TRIGGER membership_user_version_insert AFTER INSERT ON memberships
BEGIN UPDATE users SET version = version + 1 WHERE id = NEW.user_id; END;
CREATE TRIGGER membership_user_version_delete AFTER DELETE ON memberships
BEGIN UPDATE users SET version = version + 1 WHERE id = OLD.user_id; END;
CREATE TRIGGER membership_user_version_update AFTER UPDATE ON memberships
BEGIN UPDATE users SET version = version + 1 WHERE id IN (OLD.user_id,NEW.user_id); END;

CREATE TRIGGER IF NOT EXISTS users_last_admin_guard BEFORE UPDATE OF role, active ON users
WHEN OLD.role = 'admin' AND OLD.active = 1 AND (NEW.role != 'admin' OR NEW.active != 1)
AND NOT EXISTS (SELECT 1 FROM users WHERE id != OLD.id AND role = 'admin' AND active = 1)
BEGIN SELECT RAISE(ABORT, 'LAST_ADMIN'); END;

CREATE TRIGGER IF NOT EXISTS departments_no_cycle BEFORE UPDATE OF parent_id ON departments
WHEN NEW.parent_id IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'DEPARTMENT_CYCLE') WHERE EXISTS (WITH RECURSIVE tree(id) AS (SELECT NEW.id UNION ALL SELECT d.id FROM departments d JOIN tree t ON d.parent_id = t.id) SELECT 1 FROM tree WHERE id = NEW.parent_id); END;
