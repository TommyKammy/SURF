-- Scoped to one demo database. No inbound anonymous endpoints.
CREATE TABLE surf_channel_messages (
  channel TEXT NOT NULL CHECK(channel IN ('email','teams')),
  message_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  reply_to TEXT,
  event_id TEXT UNIQUE NOT NULL REFERENCES operations(event_id),
  PRIMARY KEY(channel,message_id)
);
CREATE INDEX surf_channel_ticket ON surf_channel_messages(ticket_id,user_id);
CREATE TABLE surf_notice_templates (
  event_type TEXT PRIMARY KEY NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL
);
