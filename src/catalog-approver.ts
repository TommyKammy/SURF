/**
 * Single SQL definition for the effective approver of an extended catalog
 * request.
 *
 * The route snapshot is immutable and keeps the originally pinned approver.
 * catalog_approver_handovers stores successor snapshots keyed by that pinned
 * old_user_id, so every reader must resolve the newest row for the current
 * step. 0024 gives each handover event its own sequence; the rowid tie-breaker
 * keeps inbox, detail, attachments and delivery aligned even when events share
 * a timestamp. Keep the ordering here instead of copying a slightly different
 * query into each module.
 */
export function catalogEffectiveApproverSql(alias: string) {
  const pinned = `json_extract(${alias}.route_json,
    '$.steps[' || COALESCE(${alias}.step_index,0) || '].approver_id')`;
  return `COALESCE((
    SELECT h.successor_id FROM catalog_approver_handovers h
    WHERE h.request_id = ${alias}.id AND h.content_version = ${alias}.content_version
      AND h.step_index = ${alias}.step_index
      AND h.old_user_id = ${pinned}
    ORDER BY h.occurred_at DESC,h.rowid DESC LIMIT 1
  ), ${pinned})`;
}
