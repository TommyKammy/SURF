-- A license edit and a seat list change have separate concurrency rules.
-- Counts alone miss swaps (e.g. one user disabled and another enabled).
ALTER TABLE saas_licenses ADD COLUMN seat_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE saas_licenses ADD COLUMN search_revision INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER saas_seat_added AFTER INSERT ON saas_license_assignments
WHEN NEW.released_at IS NULL
BEGIN
  UPDATE saas_licenses SET seat_revision=seat_revision+1 WHERE id=NEW.license_id;
END;

CREATE TRIGGER saas_seat_released AFTER UPDATE OF released_at ON saas_license_assignments
WHEN OLD.released_at IS NULL AND NEW.released_at IS NOT NULL
BEGIN
  UPDATE saas_licenses SET seat_revision=seat_revision+1 WHERE id=OLD.license_id;
END;

-- Renames and email changes affect filtering but not the unfiltered order.
CREATE TRIGGER saas_holder_changed AFTER UPDATE OF active,name,email ON users
WHEN NEW.active IS NOT OLD.active OR NEW.name IS NOT OLD.name OR NEW.email IS NOT OLD.email
BEGIN
  UPDATE saas_licenses SET seat_revision=seat_revision+(NEW.active IS NOT OLD.active),
    search_revision=search_revision+1
  WHERE id IN (SELECT license_id FROM saas_license_assignments WHERE user_id=NEW.id AND released_at IS NULL);
END;
