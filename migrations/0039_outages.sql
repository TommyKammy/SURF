-- Outage announcements and ticket links (SMB operations automation, item 6).
--
-- An outage is a support-side record of one incident affecting many people:
-- a public title, symptoms and workaround, a state, and whether it is shown
-- on the requester portal. Tickets from different requesters are linked to
-- it (one outage per ticket) instead of being merged, so each conversation
-- stays. An update posts one public reply to every linked open ticket and
-- may resolve them, in the same batch as the update.

CREATE TABLE IF NOT EXISTS outages (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  symptoms TEXT NOT NULL DEFAULT '' CHECK (length(symptoms) <= 2000),
  workaround TEXT NOT NULL DEFAULT '' CHECK (length(workaround) <= 2000),
  status TEXT NOT NULL CHECK (status IN ('investigating','identified','monitoring','resolved')),
  published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0,1)),
  group_id TEXT NOT NULL REFERENCES support_groups(id),
  category TEXT NOT NULL CHECK (category IN ('account','device','network','software','other')),
  source_ticket_id TEXT REFERENCES tickets(id),
  started_at TEXT NOT NULL,
  resolved_at TEXT,
  created_by TEXT NOT NULL REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((status = 'resolved') = (resolved_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS outages_active ON outages(status, published, updated_at DESC, id);
CREATE TRIGGER IF NOT EXISTS outage_no_delete BEFORE DELETE ON outages
BEGIN SELECT RAISE(ABORT, 'Outages are resolved, not deleted'); END;

-- The timeline. Each update records how many tickets it replied to and
-- resolved, counted in the same batch as those writes.
CREATE TABLE IF NOT EXISTS outage_updates (
  id TEXT PRIMARY KEY NOT NULL,
  outage_id TEXT NOT NULL REFERENCES outages(id),
  status TEXT NOT NULL CHECK (status IN ('investigating','identified','monitoring','resolved')),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  public INTEGER NOT NULL CHECK (public IN (0,1)),
  replied INTEGER NOT NULL DEFAULT 0 CHECK (replied >= 0),
  resolved INTEGER NOT NULL DEFAULT 0 CHECK (resolved >= 0),
  posted_by TEXT NOT NULL REFERENCES users(id),
  posted_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS outage_updates_by_outage ON outage_updates(outage_id, posted_at DESC, id);
CREATE TRIGGER IF NOT EXISTS outage_update_no_update BEFORE UPDATE ON outage_updates
BEGIN SELECT RAISE(ABORT, 'Append-only outage updates'); END;
CREATE TRIGGER IF NOT EXISTS outage_update_no_delete BEFORE DELETE ON outage_updates
BEGIN SELECT RAISE(ABORT, 'Append-only outage updates'); END;

-- One outage per ticket. Unlinking deletes the row; the operation log keeps
-- who linked and unlinked it.
CREATE TABLE IF NOT EXISTS outage_tickets (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  outage_id TEXT NOT NULL REFERENCES outages(id),
  source TEXT NOT NULL CHECK (source IN ('staff','requester')),
  linked_by TEXT NOT NULL REFERENCES users(id),
  linked_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS outage_tickets_by_outage ON outage_tickets(outage_id, linked_at, ticket_id);
