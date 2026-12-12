-- Scheduled tickets (SMB operations automation, item 7).
--
-- A schedule creates tickets for routine work so it does not depend on
-- someone remembering it. A recurring schedule creates one ticket per
-- occurrence (daily, weekly or monthly in JST, see src/recurrence.ts). A
-- renewal schedule creates one ticket per asset support/warranty contract or
-- SaaS license of its support group, a number of days before the contract
-- expires or the license renews. Schedules are deactivated, never deleted.

CREATE TABLE IF NOT EXISTS ticket_schedules (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  kind TEXT NOT NULL CHECK (kind IN ('recurring','renewal')),
  -- The ticket each run creates. {date}, {month} and, for renewals, {name}
  -- are filled in when it is created.
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  category TEXT NOT NULL CHECK (category IN ('account','device','network','software','other')),
  ticket_kind TEXT NOT NULL DEFAULT 'request' CHECK (ticket_kind IN ('incident','request')),
  impact INTEGER NOT NULL CHECK (impact BETWEEN 1 AND 3),
  urgency INTEGER NOT NULL CHECK (urgency BETWEEN 1 AND 3),
  group_id TEXT NOT NULL REFERENCES support_groups(id),
  assignee_id TEXT REFERENCES users(id),
  -- The requester of created tickets: whoever last saved the schedule.
  requester_id TEXT NOT NULL REFERENCES users(id),
  -- Recurring schedules.
  frequency TEXT CHECK (frequency IS NULL OR frequency IN ('daily','weekly','monthly')),
  every INTEGER CHECK (every IS NULL OR every BETWEEN 1 AND 30),
  weekdays INTEGER CHECK (weekdays IS NULL OR weekdays BETWEEN 1 AND 127),
  month_day INTEGER CHECK (month_day IS NULL OR month_day BETWEEN 0 AND 31),
  month_week INTEGER CHECK (month_week IS NULL OR month_week BETWEEN 1 AND 5),
  month_weekday INTEGER CHECK (month_weekday IS NULL OR month_weekday BETWEEN 0 AND 6),
  at_time TEXT CHECK (at_time IS NULL OR at_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  starts_on TEXT CHECK (starts_on IS NULL OR starts_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  skip_if_open INTEGER NOT NULL DEFAULT 1 CHECK (skip_if_open IN (0,1)),
  next_run_at TEXT,
  -- Renewal schedules.
  source TEXT CHECK (source IS NULL OR source IN ('asset_contract','saas_license')),
  lead_days INTEGER CHECK (lead_days IS NULL OR lead_days BETWEEN 1 AND 180),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  last_run_at TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (
    (kind = 'recurring' AND frequency IS NOT NULL AND every IS NOT NULL AND at_time IS NOT NULL
      AND starts_on IS NOT NULL AND source IS NULL AND lead_days IS NULL
      AND (frequency != 'weekly' OR weekdays IS NOT NULL)
      AND (frequency != 'monthly' OR (month_day IS NULL) != (month_week IS NULL AND month_weekday IS NULL)))
    OR (kind = 'renewal' AND source IS NOT NULL AND lead_days IS NOT NULL AND frequency IS NULL
      AND next_run_at IS NULL)
  )
);

-- The scan reads due recurring schedules and active renewal schedules.
CREATE INDEX IF NOT EXISTS ticket_schedule_due ON ticket_schedules(active, kind, next_run_at, id);
CREATE INDEX IF NOT EXISTS ticket_schedule_group ON ticket_schedules(group_id, active, name);

CREATE TRIGGER IF NOT EXISTS ticket_schedule_no_delete BEFORE DELETE ON ticket_schedules
BEGIN SELECT RAISE(ABORT, 'Schedules are deactivated, not deleted'); END;

-- One row per occurrence (recurring: the occurrence instant; renewal: the
-- source, its id and its date; a manual run: manual:<operation event>). The
-- unique key keeps two scans from creating the same ticket twice. Runs are
-- never changed except to record the ticket the run created.
CREATE TABLE IF NOT EXISTS ticket_schedule_runs (
  id TEXT PRIMARY KEY NOT NULL,
  schedule_id TEXT NOT NULL REFERENCES ticket_schedules(id),
  occurrence TEXT NOT NULL CHECK (length(occurrence) BETWEEN 1 AND 160),
  outcome TEXT NOT NULL CHECK (outcome IN ('created','skipped_open','requester_inactive','group_inactive')),
  ticket_id TEXT REFERENCES tickets(id),
  missed INTEGER NOT NULL DEFAULT 0 CHECK (missed >= 0),
  event_id TEXT NOT NULL,
  ran_at TEXT NOT NULL,
  UNIQUE (schedule_id, occurrence)
);
CREATE INDEX IF NOT EXISTS ticket_schedule_run_recent ON ticket_schedule_runs(schedule_id, ran_at DESC, id);
CREATE UNIQUE INDEX IF NOT EXISTS ticket_schedule_run_ticket ON ticket_schedule_runs(ticket_id) WHERE ticket_id IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS ticket_schedule_run_no_delete BEFORE DELETE ON ticket_schedule_runs
BEGIN SELECT RAISE(ABORT, 'Append-only'); END;
CREATE TRIGGER IF NOT EXISTS ticket_schedule_run_no_update BEFORE UPDATE ON ticket_schedule_runs
WHEN OLD.ticket_id IS NOT NULL OR NEW.id IS NOT OLD.id OR NEW.schedule_id IS NOT OLD.schedule_id
  OR NEW.occurrence IS NOT OLD.occurrence OR NEW.outcome IS NOT OLD.outcome OR NEW.missed IS NOT OLD.missed
  OR NEW.event_id IS NOT OLD.event_id OR NEW.ran_at IS NOT OLD.ran_at
BEGIN SELECT RAISE(ABORT, 'Append-only'); END;
