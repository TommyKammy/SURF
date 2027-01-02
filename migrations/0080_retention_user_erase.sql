-- Issue #58 part 2: erased users cannot be reactivated or restored.
-- Same person can still be created as a new user with a new id and real IdP identity.
DROP TRIGGER IF EXISTS users_erased_no_reactivate;
CREATE TRIGGER IF NOT EXISTS users_erased_no_reactivate BEFORE UPDATE ON users
WHEN OLD.issuer = 'urn:surf:deleted' AND (
  NEW.active <> 0
  OR NEW.issuer <> 'urn:surf:deleted'
  OR NEW.subject <> OLD.id
  OR NEW.name <> '削除済みの利用者'
  OR NEW.email IS NOT NULL
  OR NEW.job_title IS NOT NULL
  OR NEW.department IS NOT NULL
  OR NEW.manager_id IS NOT NULL
  OR NEW.role <> OLD.role
)
BEGIN
  SELECT RAISE(ABORT, 'USER_ERASED');
END;
