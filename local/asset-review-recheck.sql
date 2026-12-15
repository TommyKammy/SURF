-- A comparison of current values cannot detect a department or activation
-- change that was subsequently reversed. Invalidate only open counts.
ALTER TABLE surf_count_items ADD COLUMN needs_refresh INTEGER NOT NULL DEFAULT 0
  CHECK(needs_refresh IN (0,1));

-- For open counts from before this migration, a recorded directory move
-- since opening makes the prior check uncertain. Never edit a closed count.
CREATE INDEX surf_directory_move_history ON surf_moves(asset,created) WHERE source='directory';
UPDATE surf_count_items AS i SET needs_refresh=1,revision=revision+1
WHERE EXISTS (SELECT 1 FROM surf_counts c JOIN surf_moves m ON m.asset=i.asset
  WHERE c.id=i.campaign AND c.closed IS NULL AND m.source='directory'
    AND m.created >= datetime(c.opened));

CREATE TRIGGER surf_count_directory_changed AFTER UPDATE OF department,active ON users
WHEN NEW.department IS NOT OLD.department OR NEW.active<>OLD.active
BEGIN
  UPDATE surf_count_items SET needs_refresh=1,revision=revision+1
    WHERE campaign IN (SELECT id FROM surf_counts WHERE closed IS NULL)
      AND asset IN (SELECT id FROM assets WHERE assigned_user_id=NEW.id);
END;

-- A legacy administrator verification cannot replace a holder's response.
-- The manager must restart the check against the current asset version.
DROP VIEW surf_count_review;
CREATE VIEW surf_count_review AS
SELECT i.*,c.closed,
  CASE WHEN c.closed IS NULL THEN v.asset_tag ELSE json_extract(i.expected,'$.tag') END AS asset_tag,
  CASE WHEN c.closed IS NULL THEN v.holder ELSE json_extract(i.expected,'$.holder') END AS holder,
  CASE WHEN c.closed IS NULL THEN v.location ELSE json_extract(i.expected,'$.location') END AS location,
  CASE WHEN c.closed IS NULL THEN v.issue END AS issue,
  CASE WHEN c.closed IS NULL THEN v.snapshot ELSE i.expected END AS snapshot,v.initial,
  CASE WHEN c.closed IS NULL AND (i.needs_refresh=1 OR i.expected<>v.snapshot
    OR (v.initial='waiting' AND i.status IN ('physical','verified'))) THEN 'stale'
    ELSE i.status END AS state
FROM surf_count_items i JOIN surf_counts c ON c.id=i.campaign JOIN surf_count_live v ON v.id=i.asset;

-- Pre-upgrade PATCH operations may have reclassified devices before retirement.
CREATE INDEX surf_former_device ON operations(target_id)
  WHERE action='asset.update' AND json_extract(detail,'$.changes.category.from')='device';
