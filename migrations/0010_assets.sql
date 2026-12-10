-- Stage 4: assets / CMDB.
-- Asset tags are the business key used by CSV imports; ids stay UUIDs so the
-- existing UUID route contract can be reused. Rows are never deleted by an
-- import, so assets outside the current CSV remain available.
CREATE TABLE assets (
  id TEXT PRIMARY KEY NOT NULL,
  asset_tag TEXT NOT NULL COLLATE NOCASE UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('device','software','service','network','other')),
  status TEXT NOT NULL DEFAULT 'in_stock' CHECK (status IN ('in_use','in_stock','maintenance','retired')),
  group_id TEXT NOT NULL REFERENCES support_groups(id),
  assigned_user_id TEXT REFERENCES users(id),
  serial_number TEXT,
  location TEXT,
  notes TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX asset_group ON assets(group_id, updated_at DESC);
CREATE INDEX asset_assignee ON assets(assigned_user_id, updated_at DESC);
CREATE INDEX asset_status ON assets(status, asset_tag);

CREATE TABLE asset_history (
  id TEXT PRIMARY KEY NOT NULL,
  asset_id TEXT NOT NULL REFERENCES assets(id),
  kind TEXT NOT NULL CHECK (kind IN ('created','updated','assigned','status','ticket_link','ticket_unlink','import')),
  actor_id TEXT NOT NULL REFERENCES users(id),
  event_id TEXT REFERENCES operations(event_id),
  from_status TEXT CHECK (from_status IS NULL OR from_status IN ('in_use','in_stock','maintenance','retired')),
  to_status TEXT CHECK (to_status IS NULL OR to_status IN ('in_use','in_stock','maintenance','retired')),
  from_user_id TEXT REFERENCES users(id),
  to_user_id TEXT REFERENCES users(id),
  detail TEXT NOT NULL CHECK (json_valid(detail) AND json_type(detail) = 'object'),
  occurred_at TEXT NOT NULL
);
CREATE INDEX asset_history_recent ON asset_history(asset_id, occurred_at DESC, id DESC);
CREATE TRIGGER asset_history_no_update BEFORE UPDATE ON asset_history
BEGIN SELECT RAISE(ABORT, 'Append-only asset history'); END;
CREATE TRIGGER asset_history_no_delete BEFORE DELETE ON asset_history
BEGIN SELECT RAISE(ABORT, 'Append-only asset history'); END;

CREATE TABLE asset_tickets (
  asset_id TEXT NOT NULL REFERENCES assets(id),
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  linked_by TEXT NOT NULL REFERENCES users(id),
  linked_at TEXT NOT NULL,
  PRIMARY KEY (asset_id, ticket_id)
);
CREATE INDEX asset_ticket_reverse ON asset_tickets(ticket_id, linked_at DESC);
