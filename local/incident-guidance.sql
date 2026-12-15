-- Company settings are replaced on launch. Old messages must still match
-- the current contact and owner at the time the receipt is committed.
CREATE TABLE surf_app_contacts (
  department TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  owner TEXT NOT NULL
);
ALTER TABLE surf_incidents ADD COLUMN guidance_message TEXT REFERENCES delivery_messages(id);
CREATE UNIQUE INDEX surf_guidance_receipt ON surf_incidents(guidance_message) WHERE guidance_message IS NOT NULL;
ALTER TABLE surf_incidents ADD COLUMN classification TEXT CHECK(classification IS NULL OR json_valid(classification));
