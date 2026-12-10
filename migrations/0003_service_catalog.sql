CREATE TABLE catalog_revisions (
  item_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  fields_json TEXT NOT NULL CHECK (json_valid(fields_json) AND json_type(fields_json) = 'array'),
  ticket_category TEXT NOT NULL CHECK (ticket_category IN ('account','device','network','software','other')),
  fulfillment_group_id TEXT NOT NULL REFERENCES support_groups(id),
  workflow_revision INTEGER NOT NULL CHECK (workflow_revision > 0),
  PRIMARY KEY (item_id,revision)
);
CREATE TABLE catalog_items (
  item_id TEXT PRIMARY KEY NOT NULL,
  current_revision INTEGER NOT NULL,
  FOREIGN KEY (item_id,current_revision) REFERENCES catalog_revisions(item_id,revision)
);
CREATE TRIGGER catalog_revision_no_update BEFORE UPDATE ON catalog_revisions
BEGIN SELECT RAISE(ABORT, 'Append-only catalog revisions'); END;
CREATE TRIGGER catalog_revision_no_delete BEFORE DELETE ON catalog_revisions
BEGIN SELECT RAISE(ABORT, 'Append-only catalog revisions'); END;

CREATE TABLE catalog_managers (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id),
  approver_id TEXT NOT NULL REFERENCES users(id),
  CHECK (user_id != approver_id)
);
CREATE TABLE catalog_owners (
  item_id TEXT PRIMARY KEY NOT NULL REFERENCES catalog_items(item_id),
  approver_id TEXT NOT NULL REFERENCES users(id)
);

CREATE TABLE catalog_requests (
  id TEXT PRIMARY KEY NOT NULL,
  item_id TEXT NOT NULL,
  catalog_revision INTEGER NOT NULL,
  requester_id TEXT NOT NULL REFERENCES users(id),
  manager_id TEXT NOT NULL REFERENCES users(id),
  owner_id TEXT NOT NULL REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  content_version INTEGER NOT NULL DEFAULT 1 CHECK (content_version > 0 AND content_version <= version),
  state TEXT NOT NULL CHECK (state IN ('manager','owner','returned','approved','rejected','cancelled')),
  ticket_id TEXT UNIQUE REFERENCES tickets(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (requester_id != manager_id AND requester_id != owner_id AND manager_id != owner_id),
  CHECK ((state = 'approved') = (ticket_id IS NOT NULL)),
  FOREIGN KEY (item_id,catalog_revision) REFERENCES catalog_revisions(item_id,revision)
);
CREATE INDEX requests_by_requester ON catalog_requests(requester_id,updated_at DESC);
CREATE INDEX requests_by_manager ON catalog_requests(manager_id,state,updated_at DESC);
CREATE INDEX requests_by_owner ON catalog_requests(owner_id,state,updated_at DESC);
CREATE TABLE catalog_submissions (
  request_id TEXT NOT NULL REFERENCES catalog_requests(id),
  content_version INTEGER NOT NULL,
  answers_json TEXT NOT NULL CHECK (json_valid(answers_json) AND json_type(answers_json) = 'object'),
  submitted_at TEXT NOT NULL,
  PRIMARY KEY (request_id,content_version)
);
CREATE TRIGGER catalog_submission_no_update BEFORE UPDATE ON catalog_submissions
BEGIN SELECT RAISE(ABORT, 'Append-only request submissions'); END;
CREATE TRIGGER catalog_submission_no_delete BEFORE DELETE ON catalog_submissions
BEGIN SELECT RAISE(ABORT, 'Append-only request submissions'); END;

CREATE TABLE catalog_approvals (
  request_id TEXT NOT NULL,
  content_version INTEGER NOT NULL,
  step TEXT NOT NULL CHECK (step IN ('manager','owner')),
  actor_id TEXT NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject','return')),
  reason TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  decided_at TEXT NOT NULL,
  PRIMARY KEY (request_id,content_version,step),
  FOREIGN KEY (request_id,content_version) REFERENCES catalog_submissions(request_id,content_version)
);
CREATE TRIGGER catalog_approval_no_update BEFORE UPDATE ON catalog_approvals
BEGIN SELECT RAISE(ABORT, 'Append-only approval receipts'); END;
CREATE TRIGGER catalog_approval_no_delete BEFORE DELETE ON catalog_approvals
BEGIN SELECT RAISE(ABORT, 'Append-only approval receipts'); END;

INSERT INTO catalog_revisions VALUES
('pc-loan',1,'PC 貸与','新入社員向け・一時利用の業務端末を手配します。',
 '[{"key":"model","label":"希望機種","type":"select","required":true,"options":["Windows ノート","MacBook"]},{"key":"startDate","label":"利用開始日","type":"date","required":true},{"key":"pickup","label":"受け取り場所","type":"text","required":true,"max":80},{"key":"reason","label":"申請理由","type":"textarea","required":true,"max":600,"approvalOnly":true}]',
 'device','helpdesk',1),
('saas-account',1,'SaaS アカウント発行','業務で使用するクラウドサービスのアカウントを発行します。',
 '[{"key":"service","label":"サービス","type":"select","required":true,"options":["Google Workspace","Slack","Microsoft 365"]},{"key":"displayName","label":"アカウント表示名","type":"text","required":true,"max":80},{"key":"team","label":"配属チーム","type":"text","required":true,"max":80},{"key":"reason","label":"申請理由","type":"textarea","required":true,"max":600,"approvalOnly":true}]',
 'account','platform',1),
('access-grant',1,'システム権限の付与','業務システムに必要な権限を申請します。',
 '[{"key":"system","label":"対象システム","type":"select","required":true,"options":["社内ポータル","ドキュメント管理","レポート基盤"]},{"key":"access","label":"必要な権限","type":"select","required":true,"options":["閲覧","編集"]},{"key":"endDate","label":"利用終了日","type":"date","required":false},{"key":"reason","label":"申請理由","type":"textarea","required":true,"max":600,"approvalOnly":true}]',
 'account','platform',1);
INSERT INTO catalog_items VALUES ('pc-loan',1),('saas-account',1),('access-grant',1);

CREATE TRIGGER catalog_manager_insert AFTER INSERT ON catalog_managers
BEGIN UPDATE users SET authz_version = authz_version + 1 WHERE id = NEW.approver_id; END;
CREATE TRIGGER catalog_manager_update AFTER UPDATE ON catalog_managers
BEGIN UPDATE users SET authz_version = authz_version + 1 WHERE id IN (OLD.approver_id,NEW.approver_id); END;
CREATE TRIGGER catalog_manager_delete AFTER DELETE ON catalog_managers
BEGIN UPDATE users SET authz_version = authz_version + 1 WHERE id = OLD.approver_id; END;
CREATE TRIGGER catalog_owner_insert AFTER INSERT ON catalog_owners
BEGIN UPDATE users SET authz_version = authz_version + 1 WHERE id = NEW.approver_id; END;
CREATE TRIGGER catalog_owner_update AFTER UPDATE ON catalog_owners
BEGIN UPDATE users SET authz_version = authz_version + 1 WHERE id IN (OLD.approver_id,NEW.approver_id); END;
CREATE TRIGGER catalog_owner_delete AFTER DELETE ON catalog_owners
BEGIN UPDATE users SET authz_version = authz_version + 1 WHERE id = OLD.approver_id; END;
