-- Optional category attributes for PC (device) and service assets.
-- Nullable additions keep existing rows and callers valid. Categories without
-- these attributes store NULL and are cleared only when the category changes.
ALTER TABLE assets ADD COLUMN os TEXT;
ALTER TABLE assets ADD COLUMN os_version TEXT;
ALTER TABLE assets ADD COLUMN warranty_end TEXT;
ALTER TABLE assets ADD COLUMN criticality TEXT
  CHECK (criticality IS NULL OR criticality IN ('low','medium','high'));
ALTER TABLE assets ADD COLUMN business_owner_id TEXT REFERENCES users(id);
