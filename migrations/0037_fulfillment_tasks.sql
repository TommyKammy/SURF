-- Onboarding and offboarding task templates (SMB operations automation, item 4).
--
-- A catalog item may carry a fulfillment template: tasks with a support group,
-- a due date counted in business days and an optional completion check. When
-- a request is finally approved, the work ticket is created as before and,
-- in the same batch, one child task ticket per template task. Templates are
-- append-only revisions; the revision used is recorded on every task.

-- The parent link lives on the ticket row itself so the shared visibility
-- rule can hide child tasks from the requester without a subquery.
ALTER TABLE tickets ADD COLUMN parent_ticket_id TEXT REFERENCES tickets(id);
CREATE INDEX IF NOT EXISTS tickets_by_parent ON tickets(parent_ticket_id, created_at)
  WHERE parent_ticket_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS fulfillment_templates (
  item_id TEXT NOT NULL REFERENCES catalog_items(item_id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  template_json TEXT NOT NULL CHECK (json_valid(template_json) AND json_type(template_json) = 'object'),
  -- NULL for the starter revisions written by this migration.
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (item_id, revision)
);
CREATE TRIGGER IF NOT EXISTS fulfillment_template_no_update BEFORE UPDATE ON fulfillment_templates
BEGIN SELECT RAISE(ABORT, 'Append-only fulfillment templates'); END;
CREATE TRIGGER IF NOT EXISTS fulfillment_template_no_delete BEFORE DELETE ON fulfillment_templates
BEGIN SELECT RAISE(ABORT, 'Append-only fulfillment templates'); END;

-- One row per child task ticket, written in the approval batch.
--   check_kind asset_recall: the task cannot be resolved while any asset is
--     still assigned to subject_user_id.
--   check_kind account_disabled: the task cannot be resolved while
--     subject_user_id is an active user.
CREATE TABLE IF NOT EXISTS ticket_tasks (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  parent_ticket_id TEXT NOT NULL REFERENCES tickets(id),
  request_id TEXT NOT NULL REFERENCES catalog_requests(id),
  template_item_id TEXT NOT NULL,
  template_revision INTEGER NOT NULL,
  task_key TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  title TEXT NOT NULL,
  due_on TEXT NOT NULL CHECK (date(due_on) IS due_on),
  check_kind TEXT NOT NULL DEFAULT 'none' CHECK (check_kind IN ('none','asset_recall','account_disabled')),
  subject_user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  UNIQUE (parent_ticket_id, task_key),
  CHECK (ticket_id != parent_ticket_id),
  CHECK (check_kind = 'none' OR subject_user_id IS NOT NULL),
  FOREIGN KEY (template_item_id, template_revision) REFERENCES fulfillment_templates(item_id, revision)
);
CREATE INDEX IF NOT EXISTS ticket_tasks_by_parent ON ticket_tasks(parent_ticket_id, position);
CREATE INDEX IF NOT EXISTS ticket_tasks_by_subject ON ticket_tasks(subject_user_id)
  WHERE subject_user_id IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS ticket_task_no_update BEFORE UPDATE ON ticket_tasks
BEGIN SELECT RAISE(ABORT, 'Append-only ticket tasks'); END;
CREATE TRIGGER IF NOT EXISTS ticket_task_no_delete BEFORE DELETE ON ticket_tasks
BEGIN SELECT RAISE(ABORT, 'Append-only ticket tasks'); END;

-- Starter catalog items and templates. Their approvers (catalog_owners) are
-- people, so the local seed assigns them (local/fulfillment-seed.sql).
INSERT INTO catalog_revisions (item_id,revision,title,summary,fields_json,ticket_category,fulfillment_group_id,workflow_revision) VALUES
('onboarding',1,'入社手続き','入社する人のアカウント・端末・初日の案内をまとめて手配します。',
 '[{"key":"name","label":"入社する人の氏名","type":"text","required":true,"max":80},{"key":"email","label":"予定メールアドレス","type":"text","required":true,"max":120},{"key":"startDate","label":"入社日","type":"date","required":true},{"key":"team","label":"配属チーム","type":"text","required":true,"max":80},{"key":"device","label":"端末","type":"select","required":true,"options":["Windows ノート","MacBook"]},{"key":"note","label":"補足","type":"textarea","required":false,"max":600}]',
 'account','helpdesk',1),
('offboarding',1,'退職手続き','退職する人のアカウント停止・資産の回収・ライセンスの解除をまとめて手配します。',
 '[{"key":"email","label":"退職する人のメールアドレス","type":"text","required":true,"max":120},{"key":"lastDay","label":"最終出社日","type":"date","required":true},{"key":"handover","label":"データの引継ぎ先と扱い","type":"textarea","required":true,"max":600},{"key":"reason","label":"申請理由","type":"textarea","required":false,"max":600,"approvalOnly":true}]',
 'account','helpdesk',1);
INSERT INTO catalog_items VALUES ('onboarding',1),('offboarding',1);

INSERT INTO fulfillment_templates (item_id,revision,template_json,created_by,created_at) VALUES
('onboarding',1,json('{"subjectField":null,"tasks":[
  {"key":"account","title":"アカウントの作成","groupId":"platform","dueField":"startDate","dueOffset":-3,"check":"none","note":"ID基盤にアカウントを作成し、メール・チャット・必要な SaaS を発行する。"},
  {"key":"device","title":"端末の準備","groupId":"helpdesk","dueField":"startDate","dueOffset":-2,"check":"none","note":"申請の端末をキッティングし、資産台帳で入社する人に割り当てる。"},
  {"key":"orientation","title":"初日の IT 案内","groupId":"helpdesk","dueField":"startDate","dueOffset":0,"check":"none","note":"初回ログイン・多要素認証の登録・問い合わせ方法を案内する。"}
]}'),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('offboarding',1,json('{"subjectField":"email","tasks":[
  {"key":"handover","title":"データの引継ぎ確認","groupId":"helpdesk","dueField":"lastDay","dueOffset":-2,"check":"none","note":"申請の引継ぎ先に、メール・共有ドライブの移管方法を確認する。"},
  {"key":"account","title":"アカウントの停止","groupId":"platform","dueField":"lastDay","dueOffset":0,"check":"account_disabled","note":"最終出社日の終業後に ID 基盤で停止する。SURF の利用者が無効になると完了できる。"},
  {"key":"assets","title":"資産の回収","groupId":"helpdesk","dueField":"lastDay","dueOffset":0,"check":"asset_recall","note":"紐付いた資産を回収し、資産台帳で割り当てを外す。すべて外れると完了できる。"},
  {"key":"licenses","title":"SaaS ライセンスの解除","groupId":"platform","dueField":"lastDay","dueOffset":1,"check":"none","note":"有償ライセンスの割り当てを外し、席数を戻す。"}
]}'),NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
