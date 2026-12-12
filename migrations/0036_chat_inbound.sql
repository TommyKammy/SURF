-- Slack / Teams intake, thread replies and approval actions (SMB operations
-- automation, item 3).
--
-- Chat events arrive as signed local mock events. They are recorded in the
-- same inbound log as e-mail, so the log gains the chat outcomes (article
-- suggestions, a requester's "solved" answer, an approval decision) and the
-- links an action needs. SQLite cannot widen a CHECK in place, so the
-- append-only table is copied into a new one; every existing row is kept.

DROP TRIGGER IF EXISTS integration_inbound_no_update;
DROP TRIGGER IF EXISTS integration_inbound_no_delete;

CREATE TABLE integration_inbound_messages_next (
  id TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL REFERENCES integration_connections(source),
  external_message_id TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  in_reply_to TEXT,
  sender TEXT NOT NULL,
  sender_user_id TEXT REFERENCES users(id),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  ticket_id TEXT REFERENCES tickets(id),
  reply_id TEXT REFERENCES replies(id),
  status TEXT NOT NULL CHECK (status IN (
    'ticket_created','reply_created','rejected','suggested','deflected','decision_recorded'
  )),
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  -- A chat message or a button press; e-mail rows are messages.
  kind TEXT NOT NULL DEFAULT 'message' CHECK (kind IN ('message','action')),
  action TEXT CHECK (action IS NULL OR action IN ('create_ticket','dismiss','approve','return')),
  catalog_request_id TEXT REFERENCES catalog_requests(id),
  delivery_message_id TEXT REFERENCES delivery_messages(id),
  -- The business operation the event became, as (sender_user_id, operation_id).
  operation_id TEXT,
  -- What the bot answered in the thread; a resent event gets the same answer.
  response TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(response)),
  UNIQUE (source, external_message_id)
);

INSERT INTO integration_inbound_messages_next
  (id,source,external_message_id,thread_key,in_reply_to,sender,sender_user_id,subject,body,
   request_hash,ticket_id,reply_id,status,reason,created_at)
SELECT id,source,external_message_id,thread_key,in_reply_to,sender,sender_user_id,subject,body,
  request_hash,ticket_id,reply_id,status,reason,created_at
FROM integration_inbound_messages;

DROP TABLE integration_inbound_messages;
ALTER TABLE integration_inbound_messages_next RENAME TO integration_inbound_messages;

CREATE INDEX integration_inbound_recent ON integration_inbound_messages(created_at DESC, id DESC);
CREATE INDEX integration_inbound_ticket ON integration_inbound_messages(ticket_id, created_at);
CREATE INDEX integration_inbound_thread ON integration_inbound_messages(source, thread_key, created_at);
-- A suggestion ends once: either one ticket or one "solved" answer, however
-- many times or from however many events the buttons are pressed.
CREATE UNIQUE INDEX integration_inbound_intake_outcome ON integration_inbound_messages(source, in_reply_to)
  WHERE kind = 'action' AND status IN ('ticket_created','deflected');
CREATE TRIGGER integration_inbound_no_update BEFORE UPDATE ON integration_inbound_messages
BEGIN SELECT RAISE(ABORT, 'Append-only inbound integration messages'); END;
CREATE TRIGGER integration_inbound_no_delete BEFORE DELETE ON integration_inbound_messages
BEGIN SELECT RAISE(ABORT, 'Append-only inbound integration messages'); END;

-- A chat thread belongs to one person's conversation with the bot. It is
-- opened either by the person's own message (intake) or by the first
-- notification about a ticket or a request (notice). A reply in a thread is
-- accepted only from the person the thread belongs to.
CREATE TABLE chat_threads (
  source TEXT NOT NULL CHECK (source IN ('slack','teams')) REFERENCES integration_connections(source),
  user_id TEXT NOT NULL REFERENCES users(id),
  thread_key TEXT NOT NULL CHECK (length(thread_key) BETWEEN 1 AND 200),
  target_type TEXT NOT NULL CHECK (target_type IN ('ticket','catalog_request')),
  target_id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('intake','notice')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (source, user_id, thread_key)
);
CREATE INDEX chat_threads_target ON chat_threads(source, user_id, target_type, target_id, created_at);

-- A chat notification names its thread, and an approval request carries the
-- buttons with the approval stage and the authority it was sent under.
ALTER TABLE delivery_messages ADD COLUMN thread_key TEXT;
ALTER TABLE delivery_messages ADD COLUMN chat_actions TEXT
  CHECK (chat_actions IS NULL OR json_valid(chat_actions));

UPDATE integration_connections
SET capabilities = '["chat.outbox","destination.authorization","retry","chat.inbound.ticket","chat.article.suggestions","chat.thread.reply","chat.approval.action","signature.verification"]',
  note = '署名付きのローカル模擬イベントだけを受け、通知はD1 outboxからローカル受信箱へだけ配送します。Slack APIは呼びません。',
  version = version + 1,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE source = 'slack';

UPDATE integration_connections
SET capabilities = '["chat.outbox","destination.authorization","retry","chat.inbound.ticket","chat.article.suggestions","chat.thread.reply","chat.approval.action","signature.verification"]',
  note = '署名付きのローカル模擬イベントだけを受け、通知はD1 outboxからローカル受信箱へだけ配送します。Teams APIは呼びません。',
  version = version + 1,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE source = 'teams';
