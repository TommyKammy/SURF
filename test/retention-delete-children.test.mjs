import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { site } from './company-helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const DAY = 86_400_000;

async function loadModule() {
  const result = await build({
    entryPoints: [join(root, 'src/retention.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false,
  });
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
}

async function insertOp(db, when, id = crypto.randomUUID()) {
  await db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    id, 'admin', crypto.randomUUID(), 'test.setup', 'test', 'hash', '{}', crypto.randomUUID(), when,
  ).run();
  return id;
}

function ownDescendants(edges, root) {
  const byParent = new Map();
  for (const edge of edges) {
    if (edge.mode !== 'own') continue;
    if (!byParent.has(edge.parent)) byParent.set(edge.parent, []);
    byParent.get(edge.parent).push(edge.child);
  }
  const descendants = new Set();
  const queue = [root];
  while (queue.length) {
    const current = queue.shift();
    for (const child of byParent.get(current) ?? []) {
      if (descendants.has(child)) continue;
      descendants.add(child);
      queue.push(child);
    }
  }
  return descendants;
}

async function insertTicket(db, id, status, resolvedAt, updatedAt) {
  await db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
     created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, 'requester', 'child-' + id, 'detail', 'other', 1, 1, status, 'helpdesk', 'agent', '',
    resolvedAt ?? updatedAt, updatedAt, resolvedAt, 'incident',
  ).run();
}

async function seedShared(db, nowIso) {
  await insertTicket(db, 'perm-parent-ticket', 'open', null, nowIso);
  await db.prepare(`INSERT OR IGNORE INTO automation_revisions
    (revision,rules,checksum,published_by,published_at,event_id)
    VALUES (900,'[]','shared','admin',?,'automation-shared-event')`).bind(nowIso).run();
  const cat = await db.prepare('SELECT item_id,revision FROM catalog_revisions ORDER BY item_id,revision LIMIT 1').first();
  return { cat };
}

async function seedChildren(db, ticketId, suffix, shared, nowIso, oldTime) {
  const id = (name) => `${name}-${suffix}`;
  const reply = id('reply');
  const request = crypto.randomUUID();
  const task = ticketId;
  const asset = id('asset');
  const article = id('article');
  const policy = id('policy');
  const schedule = id('schedule');
  const template = id('template');
  const proposalTemplate = id('proposal-template');
  const proposal = id('proposal');
  const dfDraft = id('df-draft');
  const op = async () => insertOp(db, nowIso);
  const ops = {
    dialogTurn: await op(), runDialog: await op(), runReply: await op(), runRouting: await op(),
    runShadow: await op(), runPolicy: await op(), escalationReceipt: await op(),
    mailDecision: await op(), workResult: await op(), loopEvent: await op(),
    assistKnowledge: await op(), replyOutcome: await op(), replyEval: await op(),
    replyReview: await op(), correction: await op(), grant: await op(), contractAttempt: await op(),
    deviceAttempt: await op(), loanEvent: await op(), loanMove: await op(), ticketLink: await op(),
    assistReview: await op(), chanEvent: await op(), inbound: await op(), mergeEvent: await op(),
    mergeRelation: await op(), proposalRun: await op(), followup: await op(), survey: await op(),
    scheduleEvent: await op(), autoRun: await op(), deliverySinkEvent: await op(),
    workCreateEvent: await op(), dfOp: await op(), scheduleEmbed: await op(), correctionEvent: await op(),
  };
  await db.prepare(`INSERT INTO catalog_requests
    (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,ticket_id,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    request, shared.cat.item_id, shared.cat.revision, 'requester', 'manager', 'service-owner',
    1, 1, 'rejected', null, oldTime, nowIso,
  ).run();
  await db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
    VALUES (?,?,?,'device','in_use','helpdesk',?,?)`)
    .bind(asset, 'CHILD-' + suffix.toUpperCase(), 'asset', oldTime, nowIso).run();
  await db.batch([
    db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(article),
    db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES (?,1,'child article','IT','body','company',NULL,'admin',?)`).bind(article, nowIso),
  ]);
  const source = 'slack';
  await db.prepare(`INSERT INTO reply_templates
    (id,scope,owner_id,group_id,title,body,active,created_by,created_at,updated_by,updated_at)
    VALUES (?,?,?,?,?,?,1,'admin',?,'admin',?)`).bind(
    template, 'global', null, null, 'tpl-' + suffix, 'body', oldTime, oldTime,
  ).run();
  await db.prepare(`INSERT INTO support_proposal_templates
    (id,category,title,advice,steps,execution_kind,active)
    VALUES (?,'other','tpl','advice','[]','local_guidance',1)`).bind(proposalTemplate).run();
  await db.prepare(`INSERT INTO ticket_schedules
    (id,name,kind,title,description,category,ticket_kind,impact,urgency,group_id,assignee_id,requester_id,
     frequency,every,at_time,starts_on,skip_if_open,next_run_at,active,created_by,version,created_at,updated_at)
    VALUES (?,?,'recurring',?,'','other','incident',1,1,'helpdesk',NULL,'requester',
      'daily',1,'09:00','2027-01-01',0,?,1,'admin',1,?,?)`).bind(
    schedule, 'schedule-' + suffix, 'title', nowIso, oldTime, nowIso,
  ).run();
  await db.prepare(`INSERT INTO ticket_tasks
    (ticket_id,parent_ticket_id,request_id,template_item_id,template_revision,task_key,position,title,
     due_on,check_kind,subject_user_id,created_at)
    VALUES (?,?,?,?,?,?,0,'task','2027-01-01','none',NULL,?)`).bind(
    ticketId, 'perm-parent-ticket', request, 'onboarding', 1, 'task-' + suffix, oldTime,
  ).run();
  await db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,'private','body',?)`).bind(reply, ticketId, 'admin', oldTime).run();

  const run = async (label) => {
    const runId = await op();
    await db.prepare(`INSERT INTO ticket_assist_runs
      (id,ticket_id,ticket_version,provider,model,consent,state,created_at)
      VALUES (?,?,1,'local','m','true','ready',?)`).bind(runId, ticketId, oldTime).run();
    return runId;
  };
  const dialogRun = await run('dialog');
  const replyRun = await run('reply');
  const routingRun = await run('routing');
  const shadowRun = await run('shadow');
  const policyRun = await run('policy');
  await db.prepare(`INSERT INTO assist_knowledge_runs
    (event_id,ticket_id,ticket_version,reply_id,reason,mode,provider,model,started_at,finished_at,state)
    VALUES (?,?,1,?,'assisted','new','local','m',?,?,'stale')`)
    .bind(ops.assistKnowledge, ticketId, reply, oldTime, oldTime).run();
  await db.prepare(`INSERT INTO asset_tickets(asset_id,ticket_id,linked_by,linked_at)
    VALUES (?,?,'admin',?)`).bind(asset, ticketId, oldTime).run();
  await db.prepare(`INSERT INTO assist_dialogs
    (ticket_id,run_id,question,step,state,started_at)
    VALUES (?,?,'service',1,'asking',?)`).bind(ticketId, dialogRun, oldTime).run();
  await db.prepare(`INSERT INTO assist_dialog_turns
    (event_id,ticket_id,step,question,answer,tried,created_at)
    VALUES (?,?,1,'service','a','t',?)`).bind(ops.dialogTurn, ticketId, oldTime).run();
  await db.prepare(`INSERT INTO assist_reply_jobs
    (ticket_id,run_id,policy_version,provider,state,finished_at,article_id,article_version,reply_id)
    VALUES (?,?,1,'local','answered',?,?,1,?)`)
    .bind(ticketId, replyRun, oldTime, article, reply).run();
  await db.prepare(`INSERT INTO assist_reply_outcomes
    (ticket_id,reply_id,event_id,outcome,handling,responded_at)
    VALUES (?,?,?,'resolved','resolved',?)`).bind(ticketId, reply, ops.replyOutcome, oldTime).run();
  await db.prepare(`INSERT INTO assist_reply_evaluations
    (reply_id,source,source_id,revision,ordinal,verdict,preview,event_id)
    VALUES (?,'article','x',1,0,'same',?,?)`).bind(reply, 'p'.repeat(64), ops.replyEval).run();
  await db.prepare(`INSERT INTO assist_reply_reviews(reply_id,step,event_id,finding)
    VALUES (?,1,?,'expected')`).bind(reply, ops.replyReview).run();
  await db.prepare(`INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,state)
    VALUES (?,?,1,'pending')`).bind(ticketId, routingRun).run();
  await db.prepare(`INSERT INTO assist_escalations
    (id,ticket_id,from_group_id,to_group_id,reason,created_at)
    VALUES (?,?,'helpdesk','platform','r',?)`).bind(id('esc'), ticketId, oldTime).run();
  await db.prepare(`INSERT INTO assist_escalation_receipts(ticket_id,event_id)
    VALUES (?,?)`).bind(ticketId, ops.escalationReceipt).run();
  await db.prepare(`INSERT INTO assist_shadow_cases(ticket_id,run_id,created_at)
    VALUES (?,?,?)`).bind(ticketId, shadowRun, oldTime).run();
  await db.prepare(`INSERT INTO assist_watch_cases
    (ticket_id,grant_key,mode_version,action,target,revision,category,kind,acted_at)
    VALUES (?,'g',1,'answer','x',1,'other','incident',?)`).bind(ticketId, oldTime).run();
  await db.prepare(`INSERT INTO assist_watch_signals(ticket_id,kind,occurred_at)
    VALUES (?,'sent',?)`).bind(ticketId, oldTime).run();
  await db.prepare(`INSERT INTO attachments
    (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,staging_key,created_at)
    VALUES (?,'ticket',?,'admin','a.txt','text/plain',1,?,'public','pending',?,?)`)
    .bind(id('att'), ticketId, 'a'.repeat(64), id('staging'), oldTime).run();
  await db.prepare(`INSERT INTO automation_runs
    (id,event_id,revision,rule_id,rule_name,ticket_id,trigger,basis,stop,actions,created_at)
    VALUES (?,?,900,?,'rule',?,'ticket.created','b',0,'{}',?)`)
    .bind(id('auto-run'), ops.autoRun, id('rule'), ticketId, oldTime).run();
  await db.prepare(`INSERT INTO automation_run_results(run_id,group_id,assignee_id,priority,created_at)
    VALUES (?, 'helpdesk', NULL, 4, ?)`).bind(id('auto-run'), oldTime).run();
  await db.prepare(`INSERT INTO chat_threads
    (source,user_id,thread_key,target_type,target_id,origin,created_at)
    VALUES (?,?,?,'ticket',?,'intake',?)`).bind(source, 'requester', id('thread'), ticketId, oldTime).run();
  const deliveryEvent = id('delivery-event');
  const message = id('message');
  await db.prepare(`INSERT INTO delivery_events
    (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
    VALUES (?,'ticket.created','ticket',?,'admin','{}',?,?)`)
    .bind(deliveryEvent, ticketId, id('dedupe'), oldTime).run();
  await db.prepare(`INSERT INTO delivery_event_dispatches
    (event_id,dispatched_at,message_count,consumer_id) VALUES (?,?,1,'test')`)
    .bind(deliveryEvent, oldTime).run();
  await db.prepare(`INSERT INTO delivery_messages
    (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,
     target_label,dedupe_key,status,attempts,next_attempt_at,delivered_at,created_at,updated_at)
    VALUES (?,?,'email','requester','Req','r@example.test','s','b','ticket',?,'t',?,'delivered',1,?,?,?,?)`)
    .bind(message, deliveryEvent, ticketId, id('msg-dedupe'), oldTime, oldTime, oldTime, oldTime).run();
  await db.prepare(`INSERT INTO delivery_attempts
    (message_id,attempt,consumer_id,outcome,detail,occurred_at) VALUES (?,1,'test','delivered','{}',?)`)
    .bind(message, oldTime).run();
  await db.prepare(`INSERT INTO delivery_sink
    (id,message_id,channel,address,subject,body,detail,created_at) VALUES (?,?,'email','r@example.test','s','b','{}',?)`)
    .bind(id('sink'), message, oldTime).run();
  await db.prepare(`INSERT INTO surf_mail_decisions(message_id,event_id) VALUES (?,?)`)
    .bind(message, ops.mailDecision).run();
  await db.prepare(`INSERT INTO delivery_work_jobs
    (id,ticket_id,kind,summary,payload,request_hash,state,created_by,next_attempt_at,result_event_id,created_at,updated_at)
    VALUES (?,?,'local_notice','s','{}',?,'pending_approval','admin',?,?,?,?)`)
    .bind(id('work-job'), ticketId, id('work-hash'), oldTime, id('result-event'), oldTime, oldTime).run();
  await db.prepare(`INSERT INTO delivery_work_job_events(job_id,kind,actor_id,detail,occurred_at)
    VALUES (?,'created','admin','{}',?)`).bind(id('work-job'), oldTime).run();
  await db.prepare(`INSERT INTO delivery_work_job_results
    (id,job_id,ticket_id,event_id,kind,summary,result,checksum,executed_by,executed_at)
    VALUES (?,?,?,?,'local_notice','s','{}','c','admin',?)`)
    .bind(id('work-result'), id('work-job'), ticketId, ops.workResult, oldTime).run();
  await db.prepare(`INSERT INTO inbox_reads
    (user_id,target_type,target_id,target_version,event_key,read_at)
    VALUES ('requester','ticket',?,1,'',?)`).bind(ticketId, oldTime).run();
  await db.prepare(`INSERT INTO policy_versions
    (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
     allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
     reviewer_id,created_at)
    VALUES (?,?,1,'e','title','owner','2099-01-01',NULL,'internal','company',NULL,NULL,0,0,0,'p.txt',?,1,?,?,?,?,?,?)`)
    .bind(policy, 'CHILD-' + suffix, id('policy-object'), 'b'.repeat(64), 'body', 'c'.repeat(64),
      'admin', 'manager', nowIso).run();
  await db.prepare(`INSERT INTO policy_reply_grants(seq,event_id,version_id,ordinal,sha,enabled)
    VALUES (?,?,?,1,?,1)`).bind(suffix === 'zqka' ? 8001 : 8002, ops.grant, policy, 'd'.repeat(64)).run();
  await db.prepare(`INSERT INTO integration_inbound_messages
    (id,source,external_message_id,thread_key,sender,sender_user_id,subject,body,request_hash,
     ticket_id,reply_id,status,created_at,catalog_request_id,delivery_message_id)
    VALUES (?,?,?,?,?,'admin','s','b','h',?,?,'ticket_created',?,?,?)`)
    .bind(id('inbound'), 'email', id('external'), id('inbound-thread'), 'sender', ticketId, reply,
      oldTime, request, message).run();
  await db.prepare(`INSERT INTO policy_auto_jobs
    (ticket_id,run_id,ceiling,state,grant_seq,reply_id,finished_at)
    VALUES (?,?,?,'answered',?,?,?)`)
    .bind(ticketId, policyRun, suffix === 'zqka' ? 8001 : 8002,
      suffix === 'zqka' ? 8001 : 8002, reply, oldTime).run();
  await db.prepare(`INSERT INTO policy_auto_outcomes
    (ticket_id,reply_id,event_id,outcome,handling,responded_at)
    VALUES (?,?,?,'resolved','resolved',?)`).bind(ticketId, reply, ops.replyOutcome, oldTime).run();
  await db.prepare(`INSERT INTO policy_corrections
    (original_id,event_id,decision,reason,sources) VALUES (?,?,'skip','r','[{"id":"x"}]')`)
    .bind(reply, ops.correction).run();
  await db.prepare(`INSERT INTO reply_template_uses(reply_id,template_id,user_id,ticket_id,used_at)
    VALUES (?,?,'admin',?,?)`).bind(reply, template, ticketId, oldTime).run();
  await db.prepare(`INSERT INTO ticket_support_proposals
    (id,ticket_id,template_id,state,created_by,created_at,updated_at)
    VALUES (?,?,?,'proposed','admin',?,?)`).bind(proposal, ticketId, proposalTemplate, oldTime, oldTime).run();
  await db.prepare(`INSERT INTO support_proposal_events
    (proposal_id,ticket_id,kind,actor_id,reason,detail,occurred_at)
    VALUES (?,?,'proposed','admin','','{}',?)`).bind(proposal, ticketId, oldTime).run();
  await db.prepare(`INSERT INTO support_proposal_runs
    (id,proposal_id,ticket_id,event_id,kind,result,checksum,executed_by,executed_at)
    VALUES (?,?,?,?,'local_guidance','{}','c','admin',?)`)
    .bind(id('proposal-run'), proposal, ticketId, ops.proposalRun, oldTime).run();
  await db.prepare(`INSERT INTO surf_case_links(source,external_ref,kind,target_id)
    VALUES (?,?,'incident',?)`).bind('test', id('case-ref'), ticketId).run();
  await db.prepare(`INSERT INTO surf_channel_messages(channel,message_id,user_id,ticket_id,event_id)
    VALUES ('email',?,'requester',?,?)`).bind(id('channel-msg'), ticketId, ops.chanEvent).run();
  await db.prepare(`INSERT INTO surf_contract_jobs
    (ticket_id,request_id,external_id,kind,status,updated_at)
    VALUES (?,?,?,'issue','ready',?)`).bind(ticketId, request, id('contract-ext'), oldTime).run();
  await db.prepare(`INSERT INTO surf_contract_attempts
    (event_id,ticket_id,version,before_state,after_state,result)
    VALUES (?,?,1,'a','b','r')`).bind(ops.contractAttempt, ticketId).run();
  await db.prepare(`INSERT INTO surf_contract_bindings(ticket_id,provider,binding)
    VALUES (?,'mock','bind')`).bind(ticketId).run();
  await db.prepare(`INSERT INTO surf_device_jobs
    (parent,request_id,deploy_task,check_task,asset_tag,app,status,last_event)
    VALUES (?,?,?,?,?,'app','new',?)`)
    .bind(ticketId, request, task, task, 'TAG-' + suffix, ops.deviceAttempt).run();
  await db.prepare(`INSERT INTO surf_device_attempts
    (event_id,parent,version,provider,installed,result)
    VALUES (?,?,1,'mock',0,'r')`).bind(ops.deviceAttempt, ticketId).run();
  await db.prepare(`INSERT INTO surf_df_drafts(id,version,draft,published,enabled)
    VALUES (?,1,'{}',1,1)`).bind(dfDraft).run();
  await db.prepare(`INSERT INTO surf_df_publications
    (id,revision,definition,publisher,authz_version,restored_from,operation)
    VALUES (?,1,'{}','admin',1,NULL,?)`).bind(dfDraft, ops.dfOp).run();
  await db.prepare(`INSERT INTO surf_df_jobs
    (id,ticket_id,cycle,automation,revision,occurred,category,priority,group_id,requester,due,status)
    VALUES (?,?,1,?,1,?,'other',4,'helpdesk','requester',0,'pending')`)
    .bind(id('df-job'), ticketId, dfDraft, oldTime).run();
  await db.prepare(`INSERT INTO surf_followups
    (id,ticket_id,cycle,since,version,action,operation,occurred_at)
    VALUES (?,?,1,?,1,'prompt',?,?)`).bind(id('followup'), ticketId, oldTime, ops.followup, oldTime).run();
  await db.prepare(`INSERT INTO surf_incidents(ticket_id,state,since)
    VALUES (?,'resolved',?)`).bind(ticketId, oldTime).run();
  await db.prepare(`INSERT INTO surf_loans
    (parent,request_id,kind,task,method,asset_id,state,version,last_event,updated_at)
    VALUES (?,?,'pc',?,'発送',NULL,'waiting',1,?,?)`)
    .bind(ticketId, request, task, ops.loanEvent, oldTime).run();
  await db.prepare(`INSERT INTO surf_loan_moves
    (event_id,parent,kind,asset_id,version,previous,state,occurred_at)
    VALUES (?,?,'pc',?,1,'waiting','waiting',?)`)
    .bind(ops.loanMove, ticketId, asset, oldTime).run();
  const first = ticketId < 'perm-parent-ticket' ? ticketId : 'perm-parent-ticket';
  const second = first === ticketId ? 'perm-parent-ticket' : ticketId;
  await db.prepare(`INSERT INTO surf_ticket_links(first_id,second_id,event_id)
    VALUES (?,?,?)`).bind(first, second, ops.ticketLink).run();
  const assistReviewEvent = id('assist-review');
  await insertOp(db, nowIso, assistReviewEvent);
  await db.prepare(`INSERT INTO ticket_assist_reviews(event_id,run_id,feedback)
    VALUES (?,?,'helpful')`).bind(assistReviewEvent, dialogRun).run();
  await db.prepare(`INSERT INTO ticket_intakes(ticket_id,snapshot_json,created_at)
    VALUES (?,'{}',?)`).bind(ticketId, oldTime).run();
  await db.prepare(`INSERT INTO ticket_label_links(ticket_id,label_id,assigned_by,assigned_at)
    VALUES (?,'network','admin',?)`).bind(ticketId, oldTime).run();
  await db.prepare(`INSERT INTO ticket_merge_relations
    (source_ticket_id,target_ticket_id,relation_type,relation_id,disposition,event_id,created_at)
    VALUES (?,'perm-parent-ticket','reply',?,'moved',?,?)`)
    .bind(ticketId, reply, ops.mergeRelation, oldTime).run();
  await db.prepare(`INSERT INTO ticket_merges
    (source_ticket_id,source_number,target_ticket_id,target_number,reason,merged_by,merged_at,event_id)
    VALUES (?,?,?,?,'','admin',?,?)`)
    .bind(ticketId, suffix === 'zqka' ? 101 : 102, 'perm-parent-ticket', 1, oldTime, ops.mergeEvent).run();
  await db.prepare(`INSERT INTO ticket_schedule_runs
    (id,schedule_id,occurrence,outcome,ticket_id,missed,event_id,ran_at)
    VALUES (?,?,?,'created',?,0,?,?)`)
    .bind(id('schedule-run'), schedule, id('occurrence'), ticketId, ops.scheduleEvent, oldTime).run();
  await db.prepare(`INSERT INTO ticket_sla
    (ticket_id,priority,policy_revision,first_response_minutes,resolution_minutes,calendar_revision,
     alert_lead_minutes,escalation_after_minutes,created_at,updated_at)
    VALUES (?,4,1,1,1,1,0,0,?,?) ON CONFLICT(ticket_id) DO NOTHING`).bind(ticketId, oldTime, oldTime).run();
  await db.prepare(`INSERT INTO ticket_sla_pauses(ticket_id,started_at,started_by)
    VALUES (?,?,'admin')`).bind(ticketId, oldTime).run();
  await db.prepare(`INSERT INTO ticket_sla_alerts
    (id,ticket_id,target,kind,due_at,created_at,group_id,remaining_minutes,overdue_minutes)
    VALUES (?,?,'first_response','due_soon',?,?,'helpdesk',0,0)`)
    .bind(id('alert'), ticketId, oldTime, oldTime).run();
  await db.prepare(`INSERT INTO ticket_sla_due
    (ticket_id,basis,first_response_due_at,resolution_due_at,computed_at)
    VALUES (?,?,?,?,?)`).bind(ticketId, 'test', oldTime, oldTime, oldTime).run();
  await db.prepare(`INSERT INTO ticket_sla_events
    (ticket_id,kind,target,occurred_at,detail)
    VALUES (?,'first_response','first_response',?,'{}')`).bind(ticketId, oldTime).run();
  await db.prepare(`INSERT INTO ticket_surveys
    (ticket_id,requester_id,rating,comment,resolved_at,group_id,assignee_id,category,answered_at,event_id)
    VALUES (?,'requester',5,'',?,'helpdesk','agent','other',?,?)`)
    .bind(ticketId, oldTime, oldTime, ops.survey).run();
}

test('deleting one expired ticket removes every child table row and leaves another ticket unchanged', async (t) => {
  const mod = await loadModule();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const oldTime = new Date(nowMs - 4000 * DAY).toISOString();
  const s = await site(t, 'rt-del-children', { retention: { delete: true } });
  const cookie = await s.login('admin');
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const session = createHash('sha256').update(token).digest('hex');
  await s.db.prepare('UPDATE local_sessions SET expires_at=? WHERE token=?').bind(4_102_444_800, session).run();
  const actor = await s.db.prepare("SELECT id,role,name,department,authz_version FROM users WHERE id='admin'").first();
  await insertOp(s.db, new Date(nowMs - 2 * DAY).toISOString());
  await s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES ('rt-del-children-prev','admin','rt-del-children-prev','retention.run','retention:scan','h','{}','c',?)`)
    .bind(new Date(nowMs - 2 * DAY).toISOString()).run();
  const shared = await seedShared(s.db, nowIso);
  const ticketA = 'child-ticket-zqka';
  const ticketB = 'child-ticket-zqkb';
  await insertTicket(s.db, ticketA, 'resolved', oldTime, oldTime);
  await insertTicket(s.db, ticketB, 'resolved', nowIso, nowIso);
  await seedChildren(s.db, ticketA, 'zqka', shared, nowIso, oldTime);
  await seedChildren(s.db, ticketB, 'zqkb', shared, nowIso, oldTime);

  const childTables = ownDescendants(mod.RETENTION_EDGES, 'tickets');
  assert.ok(childTables.size > 0);
  const allTables = (await s.db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
  ).all()).results.map((row) => row.name);
  const snapshot = async (needle) => {
    const result = {};
    for (const table of allTables) {
      const rows = (await s.db.prepare(`SELECT * FROM "${table}"`).all()).results
        .filter((row) => JSON.stringify(row).includes(needle))
        .map((row) => JSON.stringify(row)).sort();
      if (rows.length) result[table] = rows;
    }
    return result;
  };
  const beforeA = await snapshot('zqka');
  for (const table of childTables) {
    assert.ok((beforeA[table]?.length ?? 0) > 0, `fixture missing ${table}`);
  }
  const beforeB = await snapshot('zqkb');

  const request = new Request('http://127.0.0.1:8794/api/v1/retention/scan', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    body: '{}',
  });
  const response = await mod.retentionScan({
    db: s.db, actor, request, correlation: crypto.randomUUID(), session,
    company: { id: 'rt-del-children', mode: 'demo', retention: { delete: true } },
  }, { now: nowMs });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.deletion.state, 'ran');
  assert.equal(body.deletion.failed, 0, JSON.stringify(body.deletion));
  assert.equal(body.deletion.deleted.ticket, 1, JSON.stringify(body.deletion));
  assert.equal(await s.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(ticketA).first(), null);
  assert.ok(await s.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(ticketB).first());
  const afterB = await snapshot('zqkb');
  assert.deepEqual(afterB, beforeB);
  const leftoverA = await snapshot('zqka');
  for (const table of childTables) {
    assert.equal(leftoverA[table]?.length ?? 0, 0, `leftover in ${table}`);
  }
  assert.equal((await s.db.prepare('PRAGMA foreign_key_check').all()).results.length, 0);
  assert.equal((await s.db.prepare('PRAGMA quick_check').first()).quick_check, 'ok');
  assert.equal(Number((await s.db.prepare('SELECT count(*) AS n FROM retention_expired').first()).n), 0);
  assert.equal(Number((await s.db.prepare('SELECT count(*) AS n FROM retention_checks').first()).n), 0);
});
