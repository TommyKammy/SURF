-- Stage 6: external integration contracts that are exercised only through
-- localhost mock transports. No real OIDC/SCIM/email/chat/workforce/device or
-- AI endpoint is called, no signing key is created, and no external service is
-- represented as verified. D1 remains the source of truth; existing tickets,
-- users, authorization helpers and the delivery outbox stay canonical.

CREATE TABLE integration_connections (
  source TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('idp','scim','email','chat','workforce','device','ai')),
  display_name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'local_mock' CHECK (mode = 'local_mock'),
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','disabled')),
  capabilities TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(capabilities) AND json_type(capabilities) = 'array'),
  note TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at TEXT NOT NULL
);

INSERT INTO integration_connections(source,kind,display_name,mode,status,capabilities,note,version,updated_at) VALUES
('idp-oidc','idp','OIDC / IdP 境界','local_mock','available',
 '["oidc.assertion.issue","oidc.assertion.exchange","session.separation","access.revocation"]',
 'OIDCの署名検証・実IdP接続は未実装。ローカル発行の使い捨てアサーションだけで境界を検証します。',1,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('scim-okta','scim','Okta SCIM','local_mock','available',
 '["scim.user.sync","department.sync","manager.sync","deactivate","external-id.idempotency"]',
 '受信SCIMはローカル模擬投入のみ。実Oktaとは接続していません。',1,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('scim-entra','scim','Entra SCIM','local_mock','available',
 '["scim.user.sync","department.sync","manager.sync","deactivate","external-id.idempotency"]',
 '受信SCIMはローカル模擬投入のみ。実Entraとは接続していません。',1,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('email','email','受信メール','local_mock','available',
 '["mail.inbound.ticket","mail.thread.reply","sender.authorization","outbox.email"]',
 'ローカル模擬メールのみ。外部SMTP/IMAPへは送受信しません。',1,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('slack','chat','Slack','local_mock','available',
 '["chat.outbox","destination.authorization","retry"]',
 '通知はD1 outboxからローカル受信箱へだけ配送します。Slack APIは呼びません。',1,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('teams','chat','Microsoft Teams','local_mock','available',
 '["chat.outbox","destination.authorization","retry"]',
 '通知はD1 outboxからローカル受信箱へだけ配送します。Teams APIは呼びません。',1,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('okta','workforce','Okta ワークフォース','local_mock','available',
 '["job.provision","job.deactivate","job.group-assign","job.asset-sync","job.retry","job.manual-continuation"]',
 'Oktaの実ジョブは未検証。ローカルジョブの冪等実行と手動継続だけを提供します。',1,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('entra','workforce','Entra ワークフォース','local_mock','available',
 '["job.provision","job.deactivate","job.group-assign","job.asset-sync","job.retry","job.manual-continuation"]',
 'Entraの実ジョブは未検証。ローカルジョブの冪等実行と手動継続だけを提供します。',1,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('asset-sync','device','端末資産同期','local_mock','available',
 '["device.sync","asset.upsert","asset.history","external-id.idempotency"]',
 'MDM/端末管理の実接続は未検証。ローカル模擬レコードだけをD1資産へ反映します。',1,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('ai-kb','ai','ローカルKB検索・回答契約','local_mock','available',
 '["kb.authorized-retrieval","citation.published-version","user.opt-in"]',
 '生成AIサービスは未接続。取得前に既存KB認可で絞った抽出要約だけを返します。',1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- External IDs are opaque strings owned by the source. A repeated sync with
-- the same (source, resource_type, external_id) must resolve to one local row.
CREATE TABLE integration_external_ids (
  source TEXT NOT NULL REFERENCES integration_connections(source),
  resource_type TEXT NOT NULL CHECK (resource_type IN ('user','department','group','asset','ticket','thread','job')),
  external_id TEXT NOT NULL,
  local_id TEXT NOT NULL,
  checksum TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (source, resource_type, external_id),
  UNIQUE (source, resource_type, local_id)
);
CREATE INDEX integration_external_local ON integration_external_ids(source, resource_type, local_id);

CREATE TABLE integration_sync_runs (
  id TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL REFERENCES integration_connections(source),
  kind TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('succeeded','manual_required','failed')),
  summary TEXT NOT NULL CHECK (json_valid(summary) AND json_type(summary) = 'object'),
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  event_id TEXT REFERENCES operations(event_id)
);
CREATE INDEX integration_sync_recent ON integration_sync_runs(source, finished_at DESC, id DESC);
CREATE TRIGGER integration_sync_run_no_update BEFORE UPDATE ON integration_sync_runs
BEGIN SELECT RAISE(ABORT, 'Append-only integration sync runs'); END;
CREATE TRIGGER integration_sync_run_no_delete BEFORE DELETE ON integration_sync_runs
BEGIN SELECT RAISE(ABORT, 'Append-only integration sync runs'); END;

CREATE TABLE integration_test_runs (
  id TEXT PRIMARY KEY NOT NULL,
  batch_id TEXT NOT NULL,
  source TEXT NOT NULL REFERENCES integration_connections(source),
  state TEXT NOT NULL CHECK (state IN ('passed','failed')),
  external INTEGER NOT NULL DEFAULT 0 CHECK (external = 0),
  verification TEXT NOT NULL DEFAULT 'local_mock_contract',
  checks TEXT NOT NULL CHECK (json_valid(checks) AND json_type(checks) = 'array'),
  summary TEXT NOT NULL CHECK (json_valid(summary) AND json_type(summary) = 'object'),
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  event_id TEXT REFERENCES operations(event_id)
);
CREATE INDEX integration_test_batch ON integration_test_runs(batch_id, source);
CREATE INDEX integration_test_recent ON integration_test_runs(source, finished_at DESC, id DESC);
CREATE TRIGGER integration_test_run_no_update BEFORE UPDATE ON integration_test_runs
BEGIN SELECT RAISE(ABORT, 'Append-only integration test runs'); END;
CREATE TRIGGER integration_test_run_no_delete BEFORE DELETE ON integration_test_runs
BEGIN SELECT RAISE(ABORT, 'Append-only integration test runs'); END;

CREATE TABLE integration_inbound_messages (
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
  status TEXT NOT NULL CHECK (status IN ('ticket_created','reply_created','rejected')),
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (source, external_message_id)
);
CREATE INDEX integration_inbound_recent ON integration_inbound_messages(created_at DESC, id DESC);
CREATE INDEX integration_inbound_ticket ON integration_inbound_messages(ticket_id, created_at);
CREATE INDEX integration_inbound_thread ON integration_inbound_messages(source, thread_key, created_at);
CREATE TRIGGER integration_inbound_no_update BEFORE UPDATE ON integration_inbound_messages
BEGIN SELECT RAISE(ABORT, 'Append-only inbound integration messages'); END;
CREATE TRIGGER integration_inbound_no_delete BEFORE DELETE ON integration_inbound_messages
BEGIN SELECT RAISE(ABORT, 'Append-only inbound integration messages'); END;

CREATE TABLE integration_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL REFERENCES integration_connections(source),
  kind TEXT NOT NULL CHECK (kind IN (
    'user.provision','user.deactivate','group.assign','asset.sync','device.sync'
  )),
  operation_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload) AND json_type(payload) = 'object'),
  external_id TEXT,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN (
    'queued','running','retry','succeeded','failed','manual_required'
  )),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
  next_attempt_at TEXT NOT NULL,
  last_error TEXT,
  result TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(result) AND json_type(result) = 'object'),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (source, operation_key)
);
CREATE INDEX integration_job_queue ON integration_jobs(state, next_attempt_at, id);
CREATE INDEX integration_job_source ON integration_jobs(source, created_at DESC, id DESC);
CREATE INDEX integration_job_external ON integration_jobs(source, external_id);

CREATE TABLE integration_job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES integration_jobs(id),
  kind TEXT NOT NULL CHECK (kind IN ('created','started','succeeded','retry','failed','manual','requeued')),
  actor_id TEXT REFERENCES users(id),
  detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail) AND json_type(detail) = 'object'),
  occurred_at TEXT NOT NULL
);
CREATE INDEX integration_job_event_job ON integration_job_events(job_id, id);
CREATE TRIGGER integration_job_event_no_update BEFORE UPDATE ON integration_job_events
BEGIN SELECT RAISE(ABORT, 'Append-only integration job events'); END;
CREATE TRIGGER integration_job_event_no_delete BEFORE DELETE ON integration_job_events
BEGIN SELECT RAISE(ABORT, 'Append-only integration job events'); END;

CREATE TABLE integration_conflicts (
  id TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL REFERENCES integration_connections(source),
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','resolved')),
  detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail) AND json_type(detail) = 'object'),
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT REFERENCES users(id)
);
CREATE INDEX integration_conflict_open ON integration_conflicts(state, created_at DESC, id DESC);
CREATE INDEX integration_conflict_resource ON integration_conflicts(resource_type, resource_id);

-- Local simulation of an OIDC assertion exchange. The assertion is an opaque
-- server-issued value; no signature key is created and no token from a real
-- IdP is accepted. The resulting session is deliberately separate from
-- local_sessions / surf_session.
CREATE TABLE integration_idp_assertions (
  id TEXT PRIMARY KEY NOT NULL,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  audience TEXT NOT NULL,
  nonce TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX integration_idp_assertion_expiry ON integration_idp_assertions(expires_at, consumed_at);

CREATE TABLE integration_idp_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  assertion_id TEXT NOT NULL REFERENCES integration_idp_assertions(id),
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  audience TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX integration_idp_session_expiry ON integration_idp_sessions(expires_at, revoked_at);

CREATE TABLE integration_ai_preferences (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  updated_at TEXT NOT NULL
);

CREATE TABLE integration_ai_queries (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  query TEXT NOT NULL,
  answer TEXT,
  citations TEXT NOT NULL CHECK (json_valid(citations) AND json_type(citations) = 'array'),
  result_count INTEGER NOT NULL CHECK (result_count >= 0),
  scope TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX integration_ai_query_user ON integration_ai_queries(user_id, created_at DESC, id DESC);
CREATE TRIGGER integration_ai_query_no_update BEFORE UPDATE ON integration_ai_queries
BEGIN SELECT RAISE(ABORT, 'Append-only AI query receipts'); END;
CREATE TRIGGER integration_ai_query_no_delete BEFORE DELETE ON integration_ai_queries
BEGIN SELECT RAISE(ABORT, 'Append-only AI query receipts'); END;
