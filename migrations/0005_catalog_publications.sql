-- Stage 1b: append-only catalog publication metadata, editable drafts, and the
-- request-side route snapshot columns the later execution worker will fill.
-- Existing catalog_revisions rows keep NULL extensions and keep using the
-- legacy two-step approval definition, so previously accepted requests are
-- unchanged.

ALTER TABLE catalog_revisions ADD COLUMN form_json TEXT;
ALTER TABLE catalog_revisions ADD COLUMN workflow_json TEXT;
ALTER TABLE catalog_revisions ADD COLUMN state_definition_json TEXT;
ALTER TABLE catalog_revisions ADD COLUMN workflow_digest TEXT;
ALTER TABLE catalog_revisions ADD COLUMN content_digest TEXT;
ALTER TABLE catalog_revisions ADD COLUMN created_by TEXT REFERENCES users(id);
ALTER TABLE catalog_revisions ADD COLUMN created_at TEXT;
ALTER TABLE catalog_revisions ADD COLUMN restored_from INTEGER;

ALTER TABLE catalog_requests ADD COLUMN route_json TEXT;
ALTER TABLE catalog_requests ADD COLUMN route_digest TEXT;
ALTER TABLE catalog_requests ADD COLUMN step_index INTEGER;

CREATE TABLE catalog_designer_drafts (
  item_id TEXT PRIMARY KEY NOT NULL,
  draft_version INTEGER NOT NULL CHECK (draft_version > 0),
  base_revision INTEGER CHECK (base_revision IS NULL OR base_revision > 0),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  ticket_category TEXT NOT NULL CHECK (ticket_category IN ('account','device','network','software','other')),
  fulfillment_group_id TEXT NOT NULL REFERENCES support_groups(id),
  fields_json TEXT NOT NULL CHECK (json_valid(fields_json) AND json_type(fields_json) = 'array'),
  workflow_json TEXT NOT NULL CHECK (json_valid(workflow_json) AND json_type(workflow_json) = 'object'),
  restored_from INTEGER,
  updated_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX catalog_drafts_by_update ON catalog_designer_drafts(updated_at DESC, item_id);
CREATE INDEX catalog_revisions_by_publication ON catalog_revisions(created_at DESC, item_id);
