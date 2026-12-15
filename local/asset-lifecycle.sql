-- A temporary handover never replaces the original loan or its requester.
CREATE TABLE surf_substitutes (
  issued TEXT PRIMARY KEY NOT NULL REFERENCES operations(event_id),
  original TEXT NOT NULL REFERENCES assets(id),
  spare TEXT NOT NULL REFERENCES assets(id) CHECK (original<>spare),
  holder TEXT NOT NULL REFERENCES users(id),
  returned TEXT UNIQUE REFERENCES operations(event_id)
);
CREATE UNIQUE INDEX surf_open_original ON surf_substitutes(original) WHERE returned IS NULL;
CREATE UNIQUE INDEX surf_open_spare ON surf_substitutes(spare) WHERE returned IS NULL;
CREATE VIEW surf_borrowed AS
  SELECT original AS id,spare AS related,'original' AS side FROM surf_substitutes WHERE returned IS NULL
  UNION ALL
  SELECT spare,original,'spare' FROM surf_substitutes WHERE returned IS NULL;

CREATE TABLE surf_certificates (
  asset_id TEXT NOT NULL REFERENCES assets(id),
  kind TEXT NOT NULL CHECK(kind IN ('erase','disposal')),
  attachment_id TEXT NOT NULL UNIQUE REFERENCES attachments(id),
  sha256 TEXT NOT NULL UNIQUE,
  event_id TEXT NOT NULL REFERENCES operations(event_id),
  PRIMARY KEY(asset_id,kind)
);
CREATE TRIGGER surf_cert_immutable BEFORE UPDATE ON surf_certificates
BEGIN SELECT RAISE(ABORT,'Immutable certificate'); END;
CREATE TRIGGER surf_cert_keep BEFORE DELETE ON surf_certificates
BEGIN SELECT RAISE(ABORT,'Immutable certificate'); END;

-- Extend the checked kind in the company's local migration batch. Keep all
-- contract IDs, content, row versions and indexes from migration 0032.
CREATE TABLE surf_contract_upgrade (
  id TEXT PRIMARY KEY NOT NULL,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  kind TEXT NOT NULL CHECK (kind IN ('warranty','support','lease')),
  name TEXT NOT NULL,
  contact TEXT NOT NULL,
  expires_on TEXT NOT NULL CHECK (
    expires_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  ),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO surf_contract_upgrade SELECT * FROM asset_contracts;
DROP TABLE asset_contracts;
ALTER TABLE surf_contract_upgrade RENAME TO asset_contracts;
CREATE INDEX asset_contract_asset ON asset_contracts(asset_id,expires_on,id);
CREATE INDEX asset_contract_expiry ON asset_contracts(expires_on,id);

-- Local email receipts. Do not use a ticket or a catalog ID as a fake asset.
CREATE TABLE surf_expiry_mail (
  contract_id TEXT NOT NULL REFERENCES asset_contracts(id),
  version INTEGER NOT NULL,
  recipient TEXT NOT NULL REFERENCES users(id),
  group_id TEXT NOT NULL REFERENCES support_groups(id),
  address TEXT NOT NULL,
  expires_on TEXT NOT NULL,
  event_id TEXT NOT NULL REFERENCES operations(event_id),
  sent_at TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY(contract_id,version,recipient,group_id)
);
CREATE INDEX surf_expiry_by_recipient ON surf_expiry_mail(recipient,sent_at DESC);
