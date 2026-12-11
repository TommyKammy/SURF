-- CMDB warranty / support contract renewals.
--
-- Contracts are additive records on an asset: one asset may hold any number of
-- warranty or support rows and the existing assets.warranty_end attribute is
-- deliberately left untouched for compatibility. Expiry is stored as a plain
-- calendar date so renewals can be ordered without timezone drift. The API
-- validates real calendar dates; the GLOB keeps direct writes in the expected
-- YYYY-MM-DD shape without changing existing asset rows.
CREATE TABLE IF NOT EXISTS asset_contracts (
  id TEXT PRIMARY KEY NOT NULL,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  kind TEXT NOT NULL CHECK (kind IN ('warranty','support')),
  name TEXT NOT NULL,
  contact TEXT NOT NULL,
  expires_on TEXT NOT NULL CHECK (
    expires_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
  ),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Detail reads and cross-CI ownership checks use (asset_id, id). The renewal
-- queue is ordered by expiry with the contract id as the deterministic tie
-- breaker, so a covering index keeps both the global and grouped slices bounded.
CREATE INDEX IF NOT EXISTS asset_contract_asset
  ON asset_contracts(asset_id, expires_on, id);
CREATE INDEX IF NOT EXISTS asset_contract_expiry
  ON asset_contracts(expires_on, id);
