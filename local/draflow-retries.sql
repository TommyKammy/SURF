-- Keep the business deadline intact. A failed entry moves behind the other
-- tickets that were already due, while remaining eligible on the next scan.
ALTER TABLE surf_df_jobs ADD COLUMN last_failure_ms INTEGER;
CREATE INDEX surf_df_retry_order ON surf_df_jobs(coalesce(last_failure_ms,due),id)
  WHERE status='pending';
