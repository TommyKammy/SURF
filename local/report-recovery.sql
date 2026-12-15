-- Only recipients skipped during the original fix are eligible. Never infer
-- them from today's list for older months. Preserve the original mail text.
CREATE TABLE surf_report_recovery (
  month TEXT PRIMARY KEY REFERENCES monthly_reports(month),
  skipped TEXT NOT NULL CHECK(json_valid(skipped)),
  subject TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE TRIGGER surf_report_recovery_no_update BEFORE UPDATE ON surf_report_recovery
BEGIN SELECT RAISE(ABORT,'Fixed report recipients'); END;
CREATE TRIGGER surf_report_recovery_no_delete BEFORE DELETE ON surf_report_recovery
BEGIN SELECT RAISE(ABORT,'Fixed report recipients'); END;

CREATE VIEW surf_report_retryable AS
SELECT f.month,r.user_id,d.address,f.subject,f.body
FROM surf_report_recovery f JOIN json_each(f.skipped) j
JOIN report_recipients r ON r.user_id=json_extract(j.value,'$.id')
  AND r.version=json_extract(j.value,'$.version') AND r.active=1
JOIN users u ON u.id=r.user_id AND u.active=1 AND u.authz_version=json_extract(j.value,'$.authz')
JOIN surf_destinations d ON d.user_id=r.user_id AND d.channel='email' AND d.active=1
WHERE NOT EXISTS (SELECT 1 FROM report_mailings m WHERE m.month=f.month AND m.user_id=r.user_id);
