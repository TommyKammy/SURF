-- Recurring year-end closure (December 29 through January 3) for SLA calendars.
-- Existing calendar revisions keep their behaviour because the column defaults
-- to 0; enabling the rule creates a new append-only calendar revision.
ALTER TABLE sla_calendar_revisions ADD COLUMN year_end_closure INTEGER NOT NULL
  DEFAULT 0 CHECK (year_end_closure IN (0,1));
