-- Conversation pages read one ticket in (created_at DESC, id DESC) order and
-- filter private notes for requesters. reply_ticket already covers the staff
-- view; this companion index lets a requester fill each page from public rows
-- without scanning the private notes that sit between them.
CREATE INDEX reply_ticket_visibility ON replies(ticket_id, visibility, created_at DESC, id DESC);
