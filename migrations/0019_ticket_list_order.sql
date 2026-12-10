-- Global/all ticket queue order. Every queue orders by
-- updated_at DESC, number DESC; requester and group queues already have
-- leading-column indexes with that order, but the admin/all queue had none.
-- This lets the list read only the requested page for the unfiltered admin
-- queue instead of scanning all tickets and sorting them in a temp B-tree.
CREATE INDEX ticket_list_order ON tickets(updated_at DESC, number DESC);
