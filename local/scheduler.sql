INSERT INTO users(id,issuer,subject,name,role,department,active,email)
  VALUES ('system-scheduler','surf-system','scheduler','定時の処理','requester',NULL,0,NULL);
UPDATE users SET email = NULL, job_title = NULL, updated_at = NULL WHERE id = 'system-scheduler';
DELETE FROM delivery_destinations WHERE user_id = 'system-scheduler';

CREATE TRIGGER surf_scheduler_row_protect BEFORE UPDATE OF id, role, active, issuer, subject ON users
WHEN OLD.id = 'system-scheduler' AND (
  NEW.id IS NOT OLD.id OR NEW.role IS NOT OLD.role OR NEW.active IS NOT OLD.active
  OR NEW.issuer IS NOT OLD.issuer OR NEW.subject IS NOT OLD.subject
)
BEGIN
  SELECT RAISE(ABORT, 'system scheduler row is protected');
END;

CREATE TRIGGER surf_scheduler_row_delete BEFORE DELETE ON users
WHEN OLD.id = 'system-scheduler'
BEGIN
  SELECT RAISE(ABORT, 'system scheduler row is protected');
END;
