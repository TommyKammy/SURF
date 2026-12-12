-- Satisfaction surveys and monthly reports (SMB operations, item 9).
--
-- The requester rates a resolved ticket once (1-5 and an optional comment).
-- Each month's report is fixed once on the 1st (JST) and mailed to the
-- recipients an administrator chose; the mail is kept in report_mailings
-- because delivery_events only accepts its fixed event types.

CREATE TABLE ticket_surveys (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  requester_id TEXT NOT NULL REFERENCES users(id),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '' CHECK (length(comment) <= 1000),
  -- The resolution the answer rates, and the ticket's group, assignee and
  -- category at the time of the answer.
  resolved_at TEXT NOT NULL,
  group_id TEXT NOT NULL REFERENCES support_groups(id),
  assignee_id TEXT REFERENCES users(id),
  category TEXT NOT NULL,
  answered_at TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE
);
CREATE INDEX ticket_surveys_answered ON ticket_surveys(answered_at);
CREATE INDEX ticket_surveys_resolved ON ticket_surveys(resolved_at);
CREATE TRIGGER ticket_survey_no_update BEFORE UPDATE ON ticket_surveys
BEGIN SELECT RAISE(ABORT, 'Append-only ticket surveys'); END;
CREATE TRIGGER ticket_survey_no_delete BEFORE DELETE ON ticket_surveys
BEGIN SELECT RAISE(ABORT, 'Append-only ticket surveys'); END;

-- Monthly reports are counted over tickets resolved in a month.
CREATE INDEX IF NOT EXISTS tickets_resolved_at ON tickets(resolved_at) WHERE resolved_at IS NOT NULL;

CREATE TABLE monthly_reports (
  month TEXT PRIMARY KEY NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  data TEXT NOT NULL CHECK (json_valid(data) AND json_type(data) = 'object'),
  mailed INTEGER NOT NULL CHECK (mailed >= 0),
  skipped INTEGER NOT NULL CHECK (skipped >= 0),
  automatic INTEGER NOT NULL CHECK (automatic IN (0,1)),
  generated_by TEXT NOT NULL REFERENCES users(id),
  generated_at TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE
);
CREATE TRIGGER monthly_report_no_update BEFORE UPDATE ON monthly_reports
BEGIN SELECT RAISE(ABORT, 'Monthly reports are fixed once'); END;
CREATE TRIGGER monthly_report_no_delete BEFORE DELETE ON monthly_reports
BEGIN SELECT RAISE(ABORT, 'Monthly reports are fixed once'); END;

CREATE TABLE report_recipients (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TRIGGER report_recipient_no_delete BEFORE DELETE ON report_recipients
BEGIN SELECT RAISE(ABORT, 'Report recipients are turned off, not deleted'); END;

-- The sent monthly report mail (a local mock, like delivery_sink).
CREATE TABLE report_mailings (
  month TEXT NOT NULL REFERENCES monthly_reports(month),
  user_id TEXT NOT NULL REFERENCES users(id),
  address TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (month, user_id)
);
CREATE TRIGGER report_mailing_no_update BEFORE UPDATE ON report_mailings
BEGIN SELECT RAISE(ABORT, 'Append-only report mailings'); END;
CREATE TRIGGER report_mailing_no_delete BEFORE DELETE ON report_mailings
BEGIN SELECT RAISE(ABORT, 'Append-only report mailings'); END;
