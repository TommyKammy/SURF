import { checkCancellation, checkDeadline, prepareAutomation,
  type AutomationDefinition, type AutomationPlan } from '../vendor/draflow-automation/index.mjs';
import { contractAuditorClear } from './asset-contracts.js';
import { incidentContract } from './draflow-catalog.js';
import { HttpError } from './http.js';
import { activeActor, actorSource, commit, committed, rows, statement, type Context } from './store.js';

type Job = {
  id:string; ticket_id:string; cycle:number; occurred:string; category:string; priority:number;
  definition:string; publisher:string; parent:string|null; parent_trace:string|null; exit_signal:string|null;
  current_cycle:number; state:string; version:number; current_category:string; current_priority:number; eligible:number;
};
const tables = `FROM surf_df_jobs j
  JOIN surf_df_publications p ON p.id=j.automation AND p.revision=j.revision
  JOIN tickets t ON t.id=j.ticket_id JOIN surf_incidents i ON i.ticket_id=t.id`;
const eligible = `t.status='open' AND t.merged_into_id IS NULL AND t.parent_ticket_id IS NULL
  AND t.group_id=j.group_id AND t.requester_id=j.requester AND j.requester<>p.publisher
  AND EXISTS (SELECT 1 FROM support_groups g WHERE g.id=t.group_id AND g.active=1)
  AND EXISTS (SELECT 1 FROM users r WHERE r.id=t.requester_id AND r.active=1)
  AND EXISTS (SELECT 1 FROM users u WHERE u.id=p.publisher AND u.active=1
    AND u.role='admin' AND u.authz_version=p.authz_version AND ${contractAuditorClear})`;

async function execute(ctx:Context,organization:string,job:Job,now:number) {
  const {catalog,rules} = await incidentContract();
  const definition:AutomationDefinition = JSON.parse(job.definition);
  const record = job.ticket_id;
  const eventId = record+':'+job.cycle;
  const prepared = await prepareAutomation({definition,catalog,rules},{
    organization,project:'SURF',eventId,parentRunId:job.parent,event:definition.event,occurredAt:Date.parse(job.occurred),
    fields:{record,category:job.category,priority:job.priority},
  },job.parent ? {runId:job.parent,trace:JSON.parse(job.parent_trace!)} : undefined);

  let status:string = prepared.status;
  let reason:string|null = 'reason' in prepared ? prepared.reason : null;
  let plan:AutomationPlan|undefined = 'plan' in prepared ? prepared.plan : undefined;
  if (prepared.status==='scheduled') {
    const {schedule} = prepared;
    plan = schedule.plan;
    if (job.exit_signal) {
      const {event,category,priority} = JSON.parse(job.exit_signal);
      const signal = checkCancellation(schedule,{event,entryId:eventId,fields:{record,category,priority}});
      status = signal.status==='canceled' ? 'canceled' : 'skipped';
      reason = status==='canceled' ? 'cancel_event' : 'entry_changed';
    } else if (job.cycle!==job.current_cycle || job.state!==definition.event) {
      status='skipped';
      reason='entry_changed';
    } else if (!job.eligible) {
      status='stopped';
      reason='authorization_or_target_changed';
    } else {
      const decision = checkDeadline(schedule,now,{entryId:eventId,
        fields:{record,category:job.current_category,priority:job.current_priority}});
      if (decision.status==='waiting') return false;
      status = decision.status==='ready' ? 'done' : decision.status;
      reason = 'reason' in decision ? decision.reason : null;
    }
  }
  const apply = status==='done' && plan?.status==='start' ? plan : null;
  // A conditional audit insert rechecks every mutable input to the decision.
  // A concurrent change loses this batch and the next scan evaluates afresh.
  const result = await commit(ctx,{
    inboundKey:['draflow',job.id],action:'draflow.run',target:record,
    input:[job.id,plan?.fingerprint ?? null,status,reason],
    gate:`SELECT 1 ${tables} WHERE j.id=? AND j.status='pending' AND t.version=?
      AND i.cycle=? AND i.state=? AND t.category=? AND t.priority=? AND (${eligible})=?
      AND EXISTS (SELECT 1 FROM ${actorSource(ctx)} WHERE ${activeActor} AND u.role='admin' AND ${contractAuditorClear})`,
    gateArgs:[job.id,job.version,job.current_cycle,job.state,job.current_category,job.current_priority,job.eligible,ctx.actor.id],
    detail:"json_object('automation',?,'revision',?,'publisher',?,'job',?,'status',?,'reason',?,'operation',?)",
    detailArgs:[definition.id,definition.revision,job.publisher,job.id,status,reason,definition.operation],
    write:(event,at) => {
      const writes = [statement(ctx,`UPDATE surf_df_jobs SET status=?,reason=?,operation=?,trace=?,op_id=?,fingerprint=?
        WHERE id=? AND ${committed}`,apply ? 'applying' : status,reason,event,plan ? JSON.stringify(plan.trace) : null,
      plan?.operationId ?? null,plan?.fingerprint ?? null,job.id,event)];
      if (!apply) return writes;
      // The state-entry trigger inherits only this transaction's applying job.
      writes.push(statement(ctx,`UPDATE tickets SET version=version+1,updated_at=? WHERE id=? AND ${committed}`,at,record,event));
      if (apply.operation==='notice') {
        // draflow_notice_replies links this public reply to the immutable
        // audit event by ID, independently of the publisher's display name.
        writes.push(statement(ctx,`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
          SELECT ?,?,?,'public',?,? WHERE ${committed}`,event,record,job.publisher,String(apply.input.body),at,event));
      } else if (apply.operation==='transition') {
        writes.push(statement(ctx,`UPDATE surf_incidents SET state=?,since=? WHERE ticket_id=? AND ${committed}`,
          String(apply.input.state),at,record,event));
      } else throw Error('Unsupported incident operation');
      writes.push(statement(ctx,`UPDATE surf_df_jobs SET status='done' WHERE id=? AND ${committed}`,job.id,event));
      return writes;
    },
  });
  return !result.replay;
}

export async function scanDraflow(ctx:Context,organization:string) {
  const now = Date.now();
  // Take only the first pending operation for each live entry, before LIMIT.
  // Concurrent scans then compete for the same job. A conflict or a failed
  // notice cannot let a transition overtake it. Publications are append-only.
  const jobs = await rows<Job>(statement(ctx,`SELECT j.*,p.definition,p.publisher,parent.trace AS parent_trace,
    i.cycle AS current_cycle,i.state,t.version,t.category AS current_category,t.priority AS current_priority,
    (${eligible}) AS eligible ${tables} LEFT JOIN surf_df_jobs parent ON parent.id=j.parent
    WHERE j.status='pending' AND j.due<=?
      AND (j.exit_signal IS NOT NULL OR j.id=(
        SELECT next.id FROM surf_df_jobs next
        JOIN surf_df_publications pub ON pub.id=next.automation AND pub.revision=next.revision
        WHERE next.ticket_id=j.ticket_id AND next.cycle=j.cycle AND next.status='pending'
        ORDER BY next.due, CASE json_extract(pub.definition,'$.operation') WHEN 'notice' THEN 0 ELSE 1 END,
          pub.rowid LIMIT 1
      ))
    ORDER BY coalesce(j.last_failure_ms,j.due),j.id LIMIT 50`,now));
  const failed: string[] = [];
  let processed = 0;
  let failure: Error | undefined;
  for (const job of jobs) {
    try {
      if (await execute(ctx,organization,job,now)) processed++;
    } catch (error) {
      if (error instanceof HttpError && error.status===409) continue;
      if (error instanceof HttpError || !(error instanceof Error)) throw error;
      // Each job commits independently. Finish the other tickets but surface
      // the failure to the runner and leave the failed batch pending for retry.
      failed.push(job.id);
      failure ??= error;
    }
  }
  if (failure) {
    // Rotate only the failed heads across tickets. The inner query still
    // enforces the original order within each entry, even after a restart.
    // An overlapping scan may already have completed or cancelled a job.
    const guard = ctx.scheduler
      ? `EXISTS (SELECT 1 FROM surf_company c JOIN users su ON su.id='system-scheduler'
          WHERE c.singleton=1 AND c.company=? AND c.run=? AND ? > CAST(unixepoch('subsec')*1000 AS INTEGER))`
      : `EXISTS (SELECT 1 FROM local_sessions s JOIN users u ON u.id=s.user_id
          WHERE s.token=? AND s.expires_at>unixepoch() AND ${activeActor}
            AND u.authz_version=? AND u.role='admin' AND ${contractAuditorClear})`;
    const guardArgs = ctx.scheduler
      ? [ctx.company?.id ?? '', ctx.company?.run ?? '', ctx.scheduler.expiresAt]
      : [ctx.session, ctx.actor.id, ctx.actor.authz_version];
    await statement(ctx, `UPDATE surf_df_jobs SET last_failure_ms=max(coalesce(last_failure_ms,0),?)
      WHERE status='pending' AND id IN (SELECT value FROM json_each(?))
        AND ${guard}`,
      Math.max(now+1,Date.now()),JSON.stringify(failed),...guardArgs).run();
    throw failure;
  }
  return {processed,candidates:jobs.length};
}
