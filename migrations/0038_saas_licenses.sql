-- SaaS license ledger (SMB operations automation, item 5).
--
-- A license is a seat-based subscription: seats, cost per seat (yen, monthly
-- or annual) and a renewal date, kept by a support group. Seats are assigned
-- to users; an assignment is never deleted, only released, so the history of
-- who held a seat stays. The seat limit is counted in the assignment batch.

CREATE TABLE IF NOT EXISTS saas_licenses (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  vendor TEXT NOT NULL DEFAULT '' CHECK (length(vendor) <= 80),
  group_id TEXT NOT NULL REFERENCES support_groups(id),
  seats INTEGER NOT NULL CHECK (seats BETWEEN 0 AND 100000),
  cost_per_seat INTEGER NOT NULL CHECK (cost_per_seat BETWEEN 0 AND 10000000),
  billing TEXT NOT NULL CHECK (billing IN ('monthly','annual')),
  renews_on TEXT CHECK (renews_on IS NULL OR renews_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 600),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS saas_license_name ON saas_licenses(lower(name));
CREATE INDEX IF NOT EXISTS saas_license_renewal ON saas_licenses(active, renews_on, id);
CREATE TRIGGER IF NOT EXISTS saas_license_no_delete BEFORE DELETE ON saas_licenses
BEGIN SELECT RAISE(ABORT, 'Licenses are deactivated, not deleted'); END;

CREATE TABLE IF NOT EXISTS saas_license_assignments (
  id TEXT PRIMARY KEY NOT NULL,
  license_id TEXT NOT NULL REFERENCES saas_licenses(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  assigned_by TEXT REFERENCES users(id),
  assigned_at TEXT NOT NULL,
  released_at TEXT,
  released_by TEXT REFERENCES users(id),
  release_reason TEXT CHECK (release_reason IS NULL OR release_reason IN ('returned','offboarding','reassigned','other')),
  release_note TEXT NOT NULL DEFAULT '' CHECK (length(release_note) <= 200),
  CHECK ((released_at IS NULL) = (released_by IS NULL)),
  CHECK ((released_at IS NULL) = (release_reason IS NULL))
);
-- One active seat per user and license; released rows stay as history.
CREATE UNIQUE INDEX IF NOT EXISTS saas_seat_active ON saas_license_assignments(license_id, user_id)
  WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS saas_seat_by_user ON saas_license_assignments(user_id, license_id)
  WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS saas_seat_history ON saas_license_assignments(license_id, assigned_at DESC, id);
CREATE TRIGGER IF NOT EXISTS saas_seat_no_delete BEFORE DELETE ON saas_license_assignments
BEGIN SELECT RAISE(ABORT, 'Seat assignments are released, not deleted'); END;
-- The only update is the release of an active seat.
CREATE TRIGGER IF NOT EXISTS saas_seat_release_only BEFORE UPDATE ON saas_license_assignments
WHEN OLD.released_at IS NOT NULL OR NEW.released_at IS NULL
  OR NEW.id IS NOT OLD.id OR NEW.license_id IS NOT OLD.license_id OR NEW.user_id IS NOT OLD.user_id
  OR NEW.assigned_by IS NOT OLD.assigned_by OR NEW.assigned_at IS NOT OLD.assigned_at
BEGIN SELECT RAISE(ABORT, 'Seat assignments only record their release'); END;

-- Onboarding/offboarding tasks gain the license recall check: the task cannot
-- be resolved while the subject still holds a seat. ticket_tasks is rebuilt to
-- widen its CHECK; it is append-only and nothing references it.
CREATE TABLE ticket_tasks_0038 (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  parent_ticket_id TEXT NOT NULL REFERENCES tickets(id),
  request_id TEXT NOT NULL REFERENCES catalog_requests(id),
  template_item_id TEXT NOT NULL,
  template_revision INTEGER NOT NULL,
  task_key TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  title TEXT NOT NULL,
  due_on TEXT NOT NULL CHECK (date(due_on) IS due_on),
  check_kind TEXT NOT NULL DEFAULT 'none'
    CHECK (check_kind IN ('none','asset_recall','account_disabled','license_recall')),
  subject_user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (parent_ticket_id, task_key),
  CHECK (ticket_id != parent_ticket_id),
  CHECK (check_kind = 'none' OR subject_user_id IS NOT NULL),
  FOREIGN KEY (template_item_id, template_revision) REFERENCES fulfillment_templates(item_id, revision)
);
INSERT INTO ticket_tasks_0038 (ticket_id,parent_ticket_id,request_id,template_item_id,template_revision,
  task_key,position,title,due_on,check_kind,subject_user_id,created_at)
SELECT ticket_id,parent_ticket_id,request_id,template_item_id,template_revision,
  task_key,position,title,due_on,check_kind,subject_user_id,created_at FROM ticket_tasks;
DROP TABLE ticket_tasks;
ALTER TABLE ticket_tasks_0038 RENAME TO ticket_tasks;
CREATE INDEX IF NOT EXISTS ticket_tasks_by_parent ON ticket_tasks(parent_ticket_id, position);
CREATE INDEX IF NOT EXISTS ticket_tasks_by_subject ON ticket_tasks(subject_user_id)
  WHERE subject_user_id IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS ticket_task_no_update BEFORE UPDATE ON ticket_tasks
BEGIN SELECT RAISE(ABORT, 'Append-only ticket tasks'); END;
CREATE TRIGGER IF NOT EXISTS ticket_task_no_delete BEFORE DELETE ON ticket_tasks
BEGIN SELECT RAISE(ABORT, 'Append-only ticket tasks'); END;

-- The starter offboarding template uses the new check, unless an
-- administrator has already published a revision of their own.
INSERT INTO fulfillment_templates (item_id,revision,template_json,created_by,created_at)
SELECT 'offboarding',2,json_set(f.template_json,
    '$.tasks[3].check','license_recall',
    '$.tasks[3].note','割り当てられた SaaS ライセンスの席を台帳で解除する。すべて解除されると完了できる。'),
  NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM fulfillment_templates f
WHERE f.item_id = 'offboarding' AND f.revision = 1 AND f.created_by IS NULL
  AND json_extract(f.template_json,'$.tasks[3].key') = 'licenses'
  AND NOT EXISTS (SELECT 1 FROM fulfillment_templates later WHERE later.item_id = 'offboarding' AND later.revision > 1);
