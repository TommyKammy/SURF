-- Scheduled-work success markers and a narrow partial index for monitoring.
-- Applied once for companies that configure SURF_SCHEDULER.
CREATE TABLE surf_scheduled_runs (
  task TEXT PRIMARY KEY NOT NULL CHECK(task IN (
    'sla-alerts','automation','draflow','schedules','absences','monthly-report','deliveries'
  )),
  succeeded_at TEXT NOT NULL,
  key_expires_at INTEGER NOT NULL
);

CREATE INDEX surf_access_internal_errors
  ON access_events(occurred_at)
  WHERE reason_code IN ('INTERNAL_ERROR','SCIM_INTERNAL_ERROR');
