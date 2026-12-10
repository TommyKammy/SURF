-- Stage 3 transactional outbox, simulated delivery, work execution and fixed
-- support proposals. Events are written by triggers in the same D1 batch as the
-- existing ticket/catalog operation. Fan-out only decides recipients and creates
-- idempotent delivery messages and never sends outside localhost.

CREATE TABLE delivery_events (
  id TEXT PRIMARY KEY NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'ticket.created','ticket.reply.public','ticket.status.changed','ticket.assignment.changed',
    'ticket.sla.alert',
    'catalog.requested','catalog.approval_required','catalog.approved','catalog.decided',
    'support.proposal.adopted','support.proposal.skipped','support.proposal.approved','support.proposal.executed',
    'work.job.requested','work.job.approved','work.job.rejected','work.job.started',
    'work.job.succeeded','work.job.failed'
  )),
  aggregate_type TEXT NOT NULL CHECK (aggregate_type IN ('ticket','catalog_request')),
  aggregate_id TEXT NOT NULL,
  actor_id TEXT REFERENCES users(id),
  payload TEXT NOT NULL CHECK (json_valid(payload) AND json_type(payload) = 'object'),
  dedupe_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE INDEX delivery_event_pending ON delivery_events(created_at, id);
CREATE INDEX delivery_event_aggregate ON delivery_events(aggregate_type, aggregate_id, created_at DESC);
CREATE TRIGGER delivery_event_no_update BEFORE UPDATE ON delivery_events BEGIN SELECT RAISE(ABORT, 'Append-only delivery events'); END;
CREATE TRIGGER delivery_event_no_delete BEFORE DELETE ON delivery_events BEGIN SELECT RAISE(ABORT, 'Append-only delivery events'); END;
-- One dispatch row means fan-out has inspected the event. Messages themselves
-- are deduplicated, so two consumers may inspect the same event concurrently.
CREATE TABLE delivery_event_dispatches ( event_id TEXT PRIMARY KEY NOT NULL REFERENCES delivery_events(id), dispatched_at TEXT NOT NULL, message_count INTEGER NOT NULL CHECK (message_count >= 0), consumer_id TEXT NOT NULL );
CREATE TRIGGER delivery_dispatch_no_update BEFORE UPDATE ON delivery_event_dispatches BEGIN SELECT RAISE(ABORT, 'Append-only delivery dispatches'); END;
CREATE TRIGGER delivery_dispatch_no_delete BEFORE DELETE ON delivery_event_dispatches BEGIN SELECT RAISE(ABORT, 'Append-only delivery dispatches'); END;
CREATE TABLE delivery_preferences ( user_id TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL CHECK (kind IN ( 'public_reply','status_change','approval_request','support_proposal','work_result','sla_alert' )), email INTEGER NOT NULL DEFAULT 1 CHECK (email IN (0,1)), slack INTEGER NOT NULL DEFAULT 1 CHECK (slack IN (0,1)), teams INTEGER NOT NULL DEFAULT 0 CHECK (teams IN (0,1)), version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0), updated_at TEXT NOT NULL, PRIMARY KEY (user_id, kind) );
-- Mock destinations. There is deliberately no SMTP/chat SDK: addresses are
-- local synthetic identifiers used by the delivery sink below.
CREATE TABLE delivery_destinations ( user_id TEXT NOT NULL REFERENCES users(id), channel TEXT NOT NULL CHECK (channel IN ('email','slack','teams')), address TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)), updated_at TEXT NOT NULL, PRIMARY KEY (user_id, channel) );
CREATE TABLE delivery_messages ( id TEXT PRIMARY KEY NOT NULL, event_id TEXT NOT NULL REFERENCES delivery_events(id), channel TEXT NOT NULL CHECK (channel IN ('email','slack','teams')), recipient_user_id TEXT NOT NULL REFERENCES users(id), recipient_name TEXT NOT NULL, address TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, target_type TEXT NOT NULL CHECK (target_type IN ('ticket','catalog_request')), target_id TEXT NOT NULL, target_label TEXT NOT NULL, dedupe_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','retry','delivered','failed')), attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0), next_attempt_at TEXT NOT NULL, lease_owner TEXT, lease_until TEXT, last_error TEXT, delivered_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL );
CREATE INDEX delivery_message_queue ON delivery_messages(status, next_attempt_at, id);
CREATE INDEX delivery_message_target ON delivery_messages(target_type, target_id, created_at DESC);
CREATE INDEX delivery_message_recipient ON delivery_messages(recipient_user_id, created_at DESC);
CREATE TABLE delivery_attempts ( id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT NOT NULL REFERENCES delivery_messages(id), attempt INTEGER NOT NULL CHECK (attempt >= 0), consumer_id TEXT NOT NULL, outcome TEXT NOT NULL CHECK (outcome IN ('delivered','retry','failed','requeued')), detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail) AND json_type(detail) = 'object'), occurred_at TEXT NOT NULL );
CREATE INDEX delivery_attempt_message ON delivery_attempts(message_id, id);
CREATE INDEX delivery_attempt_recent ON delivery_attempts(occurred_at DESC, id DESC);
CREATE TRIGGER delivery_attempt_no_update BEFORE UPDATE ON delivery_attempts BEGIN SELECT RAISE(ABORT, 'Append-only delivery attempts'); END;
CREATE TRIGGER delivery_attempt_no_delete BEFORE DELETE ON delivery_attempts BEGIN SELECT RAISE(ABORT, 'Append-only delivery attempts'); END;
-- Local sink for email/Slack/Teams simulation. The unique message id makes a
-- transport retry return the original receipt instead of sending twice.
CREATE TABLE delivery_sink ( id TEXT PRIMARY KEY NOT NULL, message_id TEXT NOT NULL UNIQUE REFERENCES delivery_messages(id), channel TEXT NOT NULL, address TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail) AND json_type(detail) = 'object'), created_at TEXT NOT NULL );
CREATE INDEX delivery_sink_recent ON delivery_sink(created_at DESC, id DESC);
INSERT OR IGNORE INTO delivery_destinations(user_id,channel,address,active,updated_at) SELECT id,'email',COALESCE(NULLIF(email,''),id || '@example.test'),1,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM users;
INSERT OR IGNORE INTO delivery_destinations(user_id,channel,address,active,updated_at) SELECT id,'slack','@' || id || '.slack.mock',1,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM users;
INSERT OR IGNORE INTO delivery_destinations(user_id,channel,address,active,updated_at) SELECT id,'teams','@' || id || '.teams.mock',1,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM users;
CREATE TRIGGER delivery_destination_init AFTER INSERT ON users BEGIN INSERT OR IGNORE INTO delivery_destinations(user_id,channel,address,active,updated_at) VALUES (NEW.id,'email',COALESCE(NULLIF(NEW.email,''),NEW.id || '@example.test'),1,strftime('%Y-%m-%dT%H:%M:%fZ','now')), (NEW.id,'slack','@' || NEW.id || '.slack.mock',1,strftime('%Y-%m-%dT%H:%M:%fZ','now')), (NEW.id,'teams','@' || NEW.id || '.teams.mock',1,strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
CREATE TABLE support_proposal_templates (
  id TEXT PRIMARY KEY NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('account','device','network','software','other')),
  title TEXT NOT NULL,
  advice TEXT NOT NULL,
  steps TEXT NOT NULL CHECK (json_valid(steps) AND json_type(steps) = 'array'),
  execution_kind TEXT NOT NULL DEFAULT 'local_guidance' CHECK (execution_kind = 'local_guidance'),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
);
INSERT INTO support_proposal_templates(id,category,title,advice,steps,execution_kind,active) VALUES
('vpn-check','network','VPN の確認手順を案内する','認証通知と端末時刻、VPN クライアントの版を順に確認します。',
 '["多要素認証の通知を受け取れるか確認する","端末の時刻を自動同期に設定する","VPN クライアントを最新版へ更新する","再接続しても失敗する場合は発生時刻を返信する"]','local_guidance',1),
('account-check','account','アカウント発行条件を確認する','利用者・所属・利用期間を確認してからローカル模擬発行へ進みます。',
 '["対象者の所属と上長を確認する","必要な権限と利用終了日を確認する","重複アカウントがないか確認する","ローカル模擬結果をチケットへ記録する"]','local_guidance',1),
('device-check','device','端末の初期チェックを案内する','電源・接続・管理対象かを確認し、貸与または修理の手順を案内します。',
 '["電源とケーブル接続を確認する","管理対象端末か資産IDで確認する","代替端末の有無を確認する","ローカル模擬結果をチケットへ記録する"]','local_guidance',1),
('software-check','software','更新手順を案内する','現在版、配布経路、再起動の要否を確認します。',
 '["現在の版と配布経路を確認する","業務時間外の適用可否を確認する","再起動が必要か案内する","ローカル模擬結果をチケットへ記録する"]','local_guidance',1),
('general-check','other','初動トリアージを案内する','影響範囲と緊急度を確認し、担当グループ内の次操作を整理します。',
 '["影響範囲と緊急度を確認する","再現手順と期待する結果を整理する","関連する公開記事を確認する","ローカル模擬結果をチケットへ記録する"]','local_guidance',1);
CREATE TABLE ticket_support_proposals (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  template_id TEXT NOT NULL REFERENCES support_proposal_templates(id),
  state TEXT NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','adopted','skipped','approved','executed')),
  created_by TEXT REFERENCES users(id),
  adopted_by TEXT REFERENCES users(id),
  adopted_at TEXT,
  skipped_by TEXT REFERENCES users(id),
  skipped_at TEXT,
  decision_reason TEXT NOT NULL DEFAULT '',
  approved_by TEXT REFERENCES users(id),
  approved_at TEXT,
  approval_reason TEXT NOT NULL DEFAULT '',
  executed_by TEXT REFERENCES users(id),
  executed_at TEXT,
  execution_result TEXT CHECK (execution_result IS NULL OR (json_valid(execution_result) AND json_type(execution_result) = 'object')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((state = 'executed') = (executed_at IS NOT NULL)),
  CHECK (state != 'approved' OR approved_at IS NOT NULL),
  UNIQUE (ticket_id, template_id)
);
CREATE INDEX support_proposal_ticket ON ticket_support_proposals(ticket_id, state, created_at DESC);
CREATE INDEX support_proposal_queue ON ticket_support_proposals(state, updated_at, id);
CREATE TABLE support_proposal_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proposal_id TEXT NOT NULL REFERENCES ticket_support_proposals(id),
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  kind TEXT NOT NULL CHECK (kind IN ('proposed','adopted','skipped','approved','executed')),
  actor_id TEXT REFERENCES users(id),
  reason TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail) AND json_type(detail) = 'object'),
  occurred_at TEXT NOT NULL
);
CREATE INDEX support_proposal_event_proposal ON support_proposal_events(proposal_id, id);
CREATE TRIGGER support_proposal_event_no_update BEFORE UPDATE ON support_proposal_events BEGIN SELECT RAISE(ABORT, 'Append-only support proposal events'); END;
CREATE TRIGGER support_proposal_event_no_delete BEFORE DELETE ON support_proposal_events BEGIN SELECT RAISE(ABORT, 'Append-only support proposal events'); END;
CREATE TABLE support_proposal_runs ( id TEXT PRIMARY KEY NOT NULL, proposal_id TEXT NOT NULL REFERENCES ticket_support_proposals(id), ticket_id TEXT NOT NULL REFERENCES tickets(id), event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id), kind TEXT NOT NULL CHECK (kind = 'local_guidance'), result TEXT NOT NULL CHECK (json_valid(result) AND json_type(result) = 'object'), checksum TEXT NOT NULL, executed_by TEXT NOT NULL REFERENCES users(id), executed_at TEXT NOT NULL );
CREATE INDEX support_proposal_run_ticket ON support_proposal_runs(ticket_id, executed_at DESC);
CREATE TABLE delivery_work_jobs ( id TEXT PRIMARY KEY NOT NULL, ticket_id TEXT NOT NULL REFERENCES tickets(id), kind TEXT NOT NULL CHECK (kind IN ('account_provision','device_prepare','access_grant','local_notice')), summary TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload) AND json_type(payload) = 'object'), request_hash TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending_approval' CHECK (state IN ( 'pending_approval','approved','rejected','running','succeeded','failed','retry','cancelled' )), created_by TEXT NOT NULL REFERENCES users(id), approved_by TEXT REFERENCES users(id), approval_reason TEXT NOT NULL DEFAULT '', approved_at TEXT, attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0), max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20), next_attempt_at TEXT NOT NULL, lease_owner TEXT, lease_until TEXT, last_error TEXT, result_event_id TEXT NOT NULL UNIQUE, completed_at TEXT, version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, CHECK (state != 'approved' OR approved_at IS NOT NULL) );
CREATE UNIQUE INDEX delivery_work_job_dedupe ON delivery_work_jobs(ticket_id, kind, request_hash) WHERE state NOT IN ('rejected','cancelled');
CREATE INDEX delivery_work_job_queue ON delivery_work_jobs(state, next_attempt_at, id);
CREATE INDEX delivery_work_job_ticket ON delivery_work_jobs(ticket_id, created_at DESC);
CREATE TABLE delivery_work_job_events ( id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL REFERENCES delivery_work_jobs(id), kind TEXT NOT NULL CHECK (kind IN ('created','approved','rejected','started','succeeded','failed','retried')), actor_id TEXT REFERENCES users(id), detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail) AND json_type(detail) = 'object'), occurred_at TEXT NOT NULL );
CREATE INDEX delivery_work_job_event_job ON delivery_work_job_events(job_id, id);
CREATE TRIGGER delivery_work_job_event_no_update BEFORE UPDATE ON delivery_work_job_events BEGIN SELECT RAISE(ABORT, 'Append-only work job events'); END;
CREATE TRIGGER delivery_work_job_event_no_delete BEFORE DELETE ON delivery_work_job_events BEGIN SELECT RAISE(ABORT, 'Append-only work job events'); END;
CREATE TABLE delivery_work_job_results ( id TEXT PRIMARY KEY NOT NULL, job_id TEXT NOT NULL UNIQUE REFERENCES delivery_work_jobs(id), ticket_id TEXT NOT NULL REFERENCES tickets(id), event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id), kind TEXT NOT NULL, summary TEXT NOT NULL, result TEXT NOT NULL CHECK (json_valid(result) AND json_type(result) = 'object'), checksum TEXT NOT NULL, executed_by TEXT NOT NULL REFERENCES users(id), executed_at TEXT NOT NULL );
CREATE INDEX delivery_work_job_result_ticket ON delivery_work_job_results(ticket_id, executed_at DESC);
CREATE TRIGGER delivery_ticket_created AFTER INSERT ON tickets BEGIN INSERT OR IGNORE INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at) VALUES('ticket-created:' || NEW.id,'ticket.created','ticket',NEW.id,NEW.requester_id, json_object('ticketId',NEW.id,'number',NEW.number,'title',NEW.title,'status',NEW.status,'kind',NEW.kind,'groupId',NEW.group_id,'requesterId',NEW.requester_id,'assigneeId',NEW.assignee_id), 'ticket.created:' || NEW.id,NEW.created_at); END;
CREATE TRIGGER delivery_ticket_reply AFTER INSERT ON replies WHEN NEW.visibility = 'public' BEGIN INSERT OR IGNORE INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at) VALUES('ticket-reply:' || NEW.id,'ticket.reply.public','ticket',NEW.ticket_id,NEW.author_id, json_object('ticketId',NEW.ticket_id,'replyId',NEW.id,'authorId',NEW.author_id,'body',substr(NEW.body,1,280)), 'ticket.reply:' || NEW.id,NEW.created_at); END;
CREATE TRIGGER delivery_ticket_status AFTER UPDATE OF status ON tickets WHEN OLD.status IS NOT NEW.status BEGIN INSERT OR IGNORE INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at) VALUES('ticket-status:' || NEW.id || ':' || NEW.version,'ticket.status.changed','ticket',NEW.id,NULL, json_object('ticketId',NEW.id,'number',NEW.number,'title',NEW.title,'fromStatus',OLD.status,'status',NEW.status,'groupId',NEW.group_id,'requesterId',NEW.requester_id,'assigneeId',NEW.assignee_id), 'ticket.status:' || NEW.id || ':' || NEW.version,NEW.updated_at); END;
CREATE TRIGGER delivery_ticket_assignment AFTER UPDATE OF assignee_id,group_id ON tickets WHEN OLD.assignee_id IS NOT NEW.assignee_id OR OLD.group_id IS NOT NEW.group_id BEGIN INSERT OR IGNORE INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at) VALUES('ticket-assign:' || NEW.id || ':' || NEW.version,'ticket.assignment.changed','ticket',NEW.id,NULL, json_object('ticketId',NEW.id,'number',NEW.number,'title',NEW.title,'fromGroupId',OLD.group_id,'groupId',NEW.group_id,'fromAssigneeId',OLD.assignee_id,'assigneeId',NEW.assignee_id,'requesterId',NEW.requester_id), 'ticket.assignment:' || NEW.id || ':' || NEW.version,NEW.updated_at); END;
CREATE TRIGGER delivery_catalog_requested AFTER INSERT ON catalog_requests BEGIN INSERT OR IGNORE INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at) VALUES('catalog-requested:' || NEW.id,'catalog.requested','catalog_request',NEW.id,NEW.requester_id, json_object('requestId',NEW.id,'itemId',NEW.item_id,'catalogRevision',NEW.catalog_revision,'state',NEW.state,'requesterId',NEW.requester_id,'managerId',NEW.manager_id,'ownerId',NEW.owner_id), 'catalog.requested:' || NEW.id,NEW.created_at); END;
CREATE TRIGGER delivery_catalog_state AFTER UPDATE OF state ON catalog_requests WHEN OLD.state IS NOT NEW.state BEGIN INSERT OR IGNORE INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at) VALUES('catalog-state:' || NEW.id || ':' || NEW.version, CASE WHEN NEW.state = 'approved' THEN 'catalog.approved' WHEN NEW.state IN ('manager','owner') THEN 'catalog.approval_required' ELSE 'catalog.decided' END, 'catalog_request',NEW.id,NULL, json_object('requestId',NEW.id,'itemId',NEW.item_id,'catalogRevision',NEW.catalog_revision,'fromState',OLD.state,'state',NEW.state,'requesterId',NEW.requester_id,'managerId',NEW.manager_id,'ownerId',NEW.owner_id,'ticketId',NEW.ticket_id,'version',NEW.version), 'catalog.state:' || NEW.id || ':' || NEW.version,NEW.updated_at); END;
CREATE TRIGGER support_proposal_created AFTER INSERT ON tickets BEGIN INSERT OR IGNORE INTO ticket_support_proposals(id,ticket_id,template_id,state,created_at,updated_at,version) SELECT 'support:' || NEW.id,NEW.id,t.id,'proposed',NEW.created_at,NEW.created_at,1 FROM support_proposal_templates t WHERE t.active = 1 AND t.category = CASE WHEN instr(upper(NEW.title),'VPN') > 0 THEN 'network' ELSE NEW.category END ORDER BY t.id LIMIT 1; END;
INSERT OR IGNORE INTO ticket_support_proposals(id,ticket_id,template_id,state,created_at,updated_at,version)
SELECT 'support:' || t.id,t.id,tpl.id,'proposed',t.created_at,t.updated_at,1
FROM tickets t JOIN support_proposal_templates tpl
  ON tpl.category = CASE WHEN instr(upper(t.title),'VPN') > 0 THEN 'network' ELSE t.category END
  AND tpl.active = 1
ORDER BY t.id,tpl.id;
CREATE TRIGGER support_proposal_history AFTER INSERT ON ticket_support_proposals BEGIN INSERT INTO support_proposal_events(proposal_id,ticket_id,kind,actor_id,reason,detail,occurred_at) VALUES(NEW.id,NEW.ticket_id,'proposed',NEW.created_by,'','{}',NEW.created_at); END;
INSERT INTO support_proposal_events(proposal_id,ticket_id,kind,actor_id,reason,detail,occurred_at)
SELECT p.id,p.ticket_id,'proposed',p.created_by,'','{}',p.created_at FROM ticket_support_proposals p
WHERE NOT EXISTS (SELECT 1 FROM support_proposal_events e WHERE e.proposal_id = p.id);
CREATE TRIGGER support_proposal_state AFTER UPDATE OF state ON ticket_support_proposals WHEN OLD.state IS NOT NEW.state BEGIN INSERT OR IGNORE INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at) VALUES('support-state:' || NEW.id || ':' || NEW.version,'support.proposal.' || NEW.state,'ticket',NEW.ticket_id, COALESCE(NEW.executed_by,NEW.approved_by,NEW.adopted_by,NEW.skipped_by), json_object('proposalId',NEW.id,'ticketId',NEW.ticket_id,'templateId',NEW.template_id,'fromState',OLD.state,'state',NEW.state,'version',NEW.version), 'support.state:' || NEW.id || ':' || NEW.version,NEW.updated_at); END;
CREATE TRIGGER delivery_work_job_created AFTER INSERT ON delivery_work_jobs BEGIN INSERT OR IGNORE INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at) VALUES('work-job:' || NEW.id,'work.job.requested','ticket',NEW.ticket_id,NEW.created_by, json_object('jobId',NEW.id,'ticketId',NEW.ticket_id,'kind',NEW.kind,'summary',NEW.summary,'state',NEW.state,'createdBy',NEW.created_by), 'work.job.requested:' || NEW.id,NEW.created_at); INSERT INTO delivery_work_job_events(job_id,kind,actor_id,detail,occurred_at) VALUES(NEW.id,'created',NEW.created_by,json_object('kind',NEW.kind),NEW.created_at); END;
CREATE TRIGGER delivery_work_job_state AFTER UPDATE OF state ON delivery_work_jobs WHEN OLD.state IS NOT NEW.state BEGIN INSERT OR IGNORE INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at) VALUES('work-state:' || NEW.id || ':' || NEW.version, CASE NEW.state WHEN 'approved' THEN 'work.job.approved' WHEN 'rejected' THEN 'work.job.rejected' WHEN 'running' THEN 'work.job.started' WHEN 'succeeded' THEN 'work.job.succeeded' WHEN 'failed' THEN 'work.job.failed' WHEN 'retry' THEN 'work.job.failed' ELSE 'work.job.requested' END, 'ticket',NEW.ticket_id,COALESCE(NEW.approved_by,NEW.created_by), json_object('jobId',NEW.id,'ticketId',NEW.ticket_id,'kind',NEW.kind,'summary',NEW.summary,'fromState',OLD.state,'state',NEW.state,'version',NEW.version,'attempts',NEW.attempts,'error',NEW.last_error), 'work.job.state:' || NEW.id || ':' || NEW.version,NEW.updated_at); END;

CREATE TRIGGER delivery_sla_alert AFTER INSERT ON ticket_sla_alerts
BEGIN INSERT OR IGNORE INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at) VALUES('sla-alert:' || NEW.id,'ticket.sla.alert','ticket',NEW.ticket_id,NULL,json_object('ticketId',NEW.ticket_id,'alertId',NEW.id,'target',NEW.target,'kind',NEW.kind,'dueAt',NEW.due_at,'remainingMinutes',NEW.remaining_minutes,'overdueMinutes',NEW.overdue_minutes,'groupId',NEW.group_id),'ticket.sla.alert:' || NEW.id,NEW.created_at); END;
