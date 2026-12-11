-- Stage 7: configuration-item activity projection.
--
-- GET /api/v1/assets/:id history is assembled from three append-only sources:
-- native asset_history rows, relation operations and change operations. This
-- migration owns only the durable change-to-CI lookup. It deliberately stores
-- no permissions: the read path applies the current visibleAssetAs rule to the
-- root and every relation peer, and the current visibleChange rule to changes.
--
-- Every committed change.* operation is projected onto the CIs that belonged to
-- the change at that event. The revision snapshot stored with the operation (or
-- the latest revision that already existed when a legacy operation occurred) is
-- used, never today's change_assets for an old event. A CI added by a later edit
-- therefore does not inherit earlier creation, approval or execution events.
--
-- A change.edit event is also projected onto the previous revision's CIs. Those
-- CIs were affected because the edit replaced them, so they receive the edit
-- event as their removal revision. Later lifecycle events are not projected back
-- onto removed CIs. The same snapshot-based semantics are used by the backfill
-- and by the triggers for new writes.
--
-- Writes use INSERT OR IGNORE, and the composite primary key is the retry and
-- concurrency boundary. Create/edit operations are audited before their links
-- and revision are written, so those mappings are appended by the revision
-- trigger. Lifecycle operations run after change_assets is current, so their
-- mapping is appended directly by the operations trigger.
CREATE TABLE IF NOT EXISTS ci_change_activity (
  asset_id TEXT NOT NULL REFERENCES assets(id),
  event_id TEXT NOT NULL REFERENCES operations(event_id),
  PRIMARY KEY (asset_id, event_id)
);
CREATE INDEX IF NOT EXISTS ci_change_activity_event ON ci_change_activity(event_id, asset_id);
CREATE TRIGGER IF NOT EXISTS ci_change_activity_no_update BEFORE UPDATE ON ci_change_activity
BEGIN SELECT RAISE(ABORT, 'Append-only CI change activity'); END;
CREATE TRIGGER IF NOT EXISTS ci_change_activity_no_delete BEFORE DELETE ON ci_change_activity
BEGIN SELECT RAISE(ABORT, 'Append-only CI change activity'); END;

-- The relation history is read directly from operations. The source side uses
-- target_id; the peer side uses the targetId stored in the request detail.
-- Both partial indexes keep the newest-first, event-id tiebreaker available for
-- the source and reverse lookups without scanning unrelated audit actions.
CREATE INDEX IF NOT EXISTS operation_relation_source
  ON operations(target_id, occurred_at DESC, event_id DESC)
  WHERE action IN ('asset.relation_create', 'asset.relation_unlink');
CREATE INDEX IF NOT EXISTS operation_relation_target
  ON operations(json_extract(detail, '$.targetId'), occurred_at DESC, event_id DESC)
  WHERE action IN ('asset.relation_create', 'asset.relation_unlink');

-- Backfill the target CIs for every already committed change operation. The
-- event-id match covers create/edit, where the operation and revision share the
-- event. The detail revision covers lifecycle operations. The time lookup is the
-- compatibility path for legacy rows such as change.cancel that do not carry a
-- revision. Missing/synthetic operations that never had a stored revision are
-- left unmapped rather than guessed from a later snapshot.
WITH change_events AS (
  SELECT o.event_id,o.target_id AS change_id,o.action,o.occurred_at,
    COALESCE(
      (SELECT event_revision.revision
        FROM change_revisions event_revision
        WHERE event_revision.change_id = o.target_id
          AND event_revision.event_id = o.event_id),
      (SELECT detail_revision.revision
        FROM change_revisions detail_revision
        WHERE detail_revision.change_id = o.target_id
          AND detail_revision.revision = CAST(json_extract(o.detail, '$.revision') AS INTEGER)),
      (SELECT timed_revision.revision
        FROM change_revisions timed_revision
        WHERE timed_revision.change_id = o.target_id
          AND timed_revision.created_at <= o.occurred_at
        ORDER BY timed_revision.revision DESC
        LIMIT 1)
    ) AS revision
  FROM operations o
  WHERE o.action LIKE 'change.%'
)
INSERT OR IGNORE INTO ci_change_activity(asset_id,event_id)
SELECT DISTINCT json_extract(entry.value, '$.id'),change_event.event_id
FROM change_events change_event
JOIN change_revisions revision
  ON revision.change_id = change_event.change_id
  AND revision.revision = change_event.revision
JOIN json_each(revision.snapshot, '$.assets') entry
JOIN assets asset ON asset.id = json_extract(entry.value, '$.id');

-- Add the removal revision for the previous target set of every edit. This is
-- separate from the query above so an edit event reaches both its previous and
-- its new CIs. Re-linking the same CI is harmless because of the primary key.
WITH change_edits AS (
  SELECT o.event_id,o.target_id AS change_id,o.occurred_at,
    COALESCE(
      (SELECT event_revision.revision
        FROM change_revisions event_revision
        WHERE event_revision.change_id = o.target_id
          AND event_revision.event_id = o.event_id),
      (SELECT detail_revision.revision
        FROM change_revisions detail_revision
        WHERE detail_revision.change_id = o.target_id
          AND detail_revision.revision = CAST(json_extract(o.detail, '$.revision') AS INTEGER)),
      (SELECT timed_revision.revision
        FROM change_revisions timed_revision
        WHERE timed_revision.change_id = o.target_id
          AND timed_revision.created_at <= o.occurred_at
        ORDER BY timed_revision.revision DESC
        LIMIT 1)
    ) AS revision
  FROM operations o
  WHERE o.action = 'change.edit'
)
INSERT OR IGNORE INTO ci_change_activity(asset_id,event_id)
SELECT DISTINCT json_extract(entry.value, '$.id'),change_edit.event_id
FROM change_edits change_edit
JOIN change_revisions current_revision
  ON current_revision.change_id = change_edit.change_id
  AND current_revision.revision = change_edit.revision
JOIN change_revisions previous_revision
  ON previous_revision.change_id = change_edit.change_id
  AND previous_revision.revision = current_revision.revision - 1
JOIN json_each(previous_revision.snapshot, '$.assets') entry
JOIN assets asset ON asset.id = json_extract(entry.value, '$.id');

-- New create/edit revisions are appended after their change_assets rows, in the
-- same transaction as the operation. The previous revision is included so the
-- edit event also records the removal on the old target set.
CREATE TRIGGER IF NOT EXISTS ci_change_revision_activity AFTER INSERT ON change_revisions
BEGIN
  INSERT OR IGNORE INTO ci_change_activity(asset_id,event_id)
  SELECT json_extract(entry.value, '$.id'),NEW.event_id
  FROM json_each(NEW.snapshot, '$.assets') entry
  JOIN assets asset ON asset.id = json_extract(entry.value, '$.id');

  INSERT OR IGNORE INTO ci_change_activity(asset_id,event_id)
  SELECT json_extract(entry.value, '$.id'),NEW.event_id
  FROM change_revisions previous_revision
  JOIN json_each(previous_revision.snapshot, '$.assets') entry
  JOIN assets asset ON asset.id = json_extract(entry.value, '$.id')
  WHERE previous_revision.change_id = NEW.change_id
    AND previous_revision.revision = NEW.revision - 1;
END;

-- Lifecycle operations (submit, decision, schedule, start, result, backout,
-- review and cancel) are audited after change_assets already represents the
-- event-time target set. Create/edit are excluded because their links and
-- revision are written after the audit row and are handled above.
CREATE TRIGGER IF NOT EXISTS ci_change_operation_activity AFTER INSERT ON operations
WHEN NEW.action LIKE 'change.%'
  AND NEW.action NOT IN ('change.create', 'change.edit')
BEGIN
  INSERT OR IGNORE INTO ci_change_activity(asset_id,event_id)
  SELECT link.asset_id,NEW.event_id
  FROM change_assets link
  JOIN assets asset ON asset.id = link.asset_id
  WHERE link.change_id = NEW.target_id;
END;
