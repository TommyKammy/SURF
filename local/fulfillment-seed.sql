-- Local approvers for the onboarding/offboarding catalog items added by
-- migrations/0037_fulfillment_tasks.sql (same service owner as the other
-- starter items in catalog-seed.sql). Startup tests that apply only some
-- migrations have neither the items nor this owner, so both are required.
INSERT OR IGNORE INTO catalog_owners (item_id,approver_id)
SELECT i.item_id,'service-owner' FROM catalog_items i
WHERE i.item_id IN ('onboarding','offboarding')
  AND EXISTS (SELECT 1 FROM users WHERE id = 'service-owner');
