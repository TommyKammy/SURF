-- Confirmed localhost requirement: the original default P1 target becomes
-- 120 minutes for the first response and 1440 minutes for resolution.
--
-- 0007 seeded the historical default (15/60). Upgrade only that untouched seed
-- so an administrator's custom P1 (values, revision or active flag) is kept as
-- is. P2-P4 remain proposal-stage defaults and are not changed here.
--
-- Existing ticket_sla snapshots intentionally stay as they are: tickets created
-- before this migration keep the target they were created with. New tickets get
-- the updated policy through the existing ticket_sla_init trigger.
UPDATE sla_policies
SET first_response_minutes = 120,
    resolution_minutes = 1440,
    policy_revision = policy_revision + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE priority = 1
  AND policy_revision = 1
  AND first_response_minutes = 15
  AND resolution_minutes = 60
  AND active = 1;
