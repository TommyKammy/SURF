-- Absences and on-call rotations (SMB item 8).
--
-- An absence names a stand-in for one agent over [starts_at, ends_at). While it
-- runs, ticket notices for the agent's tickets also reach the stand-in and the
-- automatic assignment skips the agent. With handover = 1 the periodic scan
-- moves the agent's open tickets to the stand-in at the start and returns the
-- ones still with the stand-in at the end (or when the absence is cancelled).
-- Cancelling keeps the row and its counts for the audit trail.
CREATE TABLE agent_absences (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  stand_in_id TEXT NOT NULL REFERENCES users(id),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  handover INTEGER NOT NULL DEFAULT 0 CHECK (handover IN (0,1)),
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','cancelled')),
  handed_over_at TEXT,
  moved INTEGER NOT NULL DEFAULT 0 CHECK (moved >= 0),
  returned_at TEXT,
  returned INTEGER NOT NULL DEFAULT 0 CHECK (returned >= 0),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  cancelled_at TEXT,
  cancelled_by TEXT REFERENCES users(id),
  cancel_event_id TEXT UNIQUE REFERENCES operations(event_id),
  CHECK (user_id != stand_in_id),
  CHECK (starts_at < ends_at),
  CHECK (handover = 1 OR (handed_over_at IS NULL AND returned_at IS NULL)),
  CHECK (returned_at IS NULL OR handed_over_at IS NOT NULL),
  CHECK ((state = 'active' AND cancelled_at IS NULL AND cancel_event_id IS NULL)
    OR (state = 'cancelled' AND cancelled_at IS NOT NULL AND cancel_event_id IS NOT NULL))
);
CREATE INDEX agent_absence_user ON agent_absences(user_id, state, ends_at, starts_at);
CREATE INDEX agent_absence_stand_in ON agent_absences(stand_in_id, state, ends_at, starts_at);
CREATE INDEX agent_absence_list ON agent_absences(state, ends_at, starts_at, id);
CREATE INDEX agent_absence_handover_due ON agent_absences(starts_at, id)
  WHERE handover = 1 AND state = 'active' AND handed_over_at IS NULL;
CREATE INDEX agent_absence_return_due ON agent_absences(ends_at, id)
  WHERE handed_over_at IS NOT NULL AND returned_at IS NULL;
CREATE TRIGGER agent_absence_no_delete BEFORE DELETE ON agent_absences
BEGIN SELECT RAISE(ABORT, 'Absences are cancelled, not deleted'); END;

-- One row per ticket an absence moved. The primary key keeps a ticket from
-- being moved twice by the same absence; returning only fills the return
-- columns once.
CREATE TABLE absence_handovers (
  absence_id TEXT NOT NULL REFERENCES agent_absences(id),
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  moved_at TEXT NOT NULL,
  moved_event_id TEXT NOT NULL REFERENCES operations(event_id),
  returned_at TEXT,
  returned_event_id TEXT REFERENCES operations(event_id),
  PRIMARY KEY (absence_id, ticket_id),
  CHECK ((returned_at IS NULL) = (returned_event_id IS NULL))
);
CREATE INDEX absence_handover_ticket ON absence_handovers(ticket_id, moved_at DESC);
CREATE TRIGGER absence_handover_no_delete BEFORE DELETE ON absence_handovers
BEGIN SELECT RAISE(ABORT, 'Append-only absence handovers'); END;
CREATE TRIGGER absence_handover_return_once BEFORE UPDATE ON absence_handovers
WHEN OLD.returned_at IS NOT NULL OR NEW.absence_id IS NOT OLD.absence_id OR NEW.ticket_id IS NOT OLD.ticket_id
  OR NEW.moved_at IS NOT OLD.moved_at OR NEW.moved_event_id IS NOT OLD.moved_event_id
BEGIN SELECT RAISE(ABORT, 'Append-only absence handovers'); END;

-- The on-call person of a group at time T is member_ids[k mod n], where k is
-- the number of whole shifts since starts_at; members who are absent, inactive
-- or no longer in the group are skipped in rotation order.
CREATE TABLE oncall_rotations (
  group_id TEXT PRIMARY KEY NOT NULL REFERENCES support_groups(id),
  member_ids TEXT NOT NULL CHECK (json_valid(member_ids) AND json_type(member_ids) = 'array'
    AND json_array_length(member_ids) BETWEEN 1 AND 20),
  shift_days INTEGER NOT NULL CHECK (shift_days BETWEEN 1 AND 28),
  starts_at TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TRIGGER oncall_rotation_no_delete BEFORE DELETE ON oncall_rotations
BEGIN SELECT RAISE(ABORT, 'On-call rotations are turned off, not deleted'); END;
