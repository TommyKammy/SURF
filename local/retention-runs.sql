-- Rebuild the scheduled-work success markers to allow the retention task.
-- Applied once for companies that configure SURF_SCHEDULER. Existing values
-- are preserved; the narrow error index on access_events is not touched.
CREATE TABLE surf_scheduled_runs_retention (
  task TEXT PRIMARY KEY NOT NULL CHECK(task IN (
    'sla-alerts','automation','draflow','schedules','absences',
    'monthly-report','deliveries','retention'
  )),
  succeeded_at TEXT NOT NULL,
  key_expires_at INTEGER NOT NULL
);

INSERT INTO surf_scheduled_runs_retention(task,succeeded_at,key_expires_at)
  SELECT task,succeeded_at,key_expires_at FROM surf_scheduled_runs;

DROP TABLE surf_scheduled_runs;

ALTER TABLE surf_scheduled_runs_retention RENAME TO surf_scheduled_runs;
