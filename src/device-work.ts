import { choice, conflict, forbidden, integer, invalid, json, jsonInput, missing } from './http.js';
import { activeActor, commit, committed, replayed, staffTicket, statement, type Context } from './store.js';
import { ticketParticipant } from './company.js';

type Status='new'|'ready'|'waiting'|'failed'|'unknown'|'mismatch'|'verified'|'blocked';
type Provider='none'|'pending'|'failed'|'installed';
interface Job {
  parent:string; request_id:string; status:Status; version:number; asset_tag:string; app:string;
  device_id:string|null; serial:string|null; os:string|null; app_id:string|null;
  binding:string|null; observed:string|null;
  provider:Provider; installed:number; revision:number; attempt:number;
}

export function deviceGate(alias:string) {
  return ` AND NOT EXISTS (SELECT 1 FROM surf_pending_devices dj
    WHERE ${alias}.id IN (dj.parent,dj.deploy_task,dj.check_task))`;
}

const workScope=`FROM surf_device_state j JOIN catalog_requests r ON r.id=j.request_id
  JOIN tickets t ON t.id IN (j.parent,j.deploy_task,j.check_task)
  JOIN tickets parent ON parent.id=j.parent JOIN users u ON ${activeActor}
  WHERE t.id=? AND t.group_id='helpdesk' AND parent.group_id=t.group_id
    AND parent.merged_into_id IS NULL AND t.merged_into_id IS NULL
    AND parent.status IN ('open','pending') AND t.status IN ('open','pending')
    AND r.requester_id<>u.id AND r.state='approved' AND r.ticket_id=parent.id
    AND ${staffTicket} AND ${ticketParticipant(true,'u.id')}`;

function current(ctx:Context,id:string) {
  return statement(ctx,`SELECT j.* ${workScope}`,ctx.actor.id,id).first<Job>();
}

function next(job:Job) {
  if (!job.observed || job.binding!==job.observed || job.status==='new' || job.status==='blocked') return 'inspect';
  if (job.status==='verified' && job.provider==='installed' && job.installed) return null;
  if ((job.status==='ready' || job.status==='failed') &&
      (job.provider==='none' || job.provider==='failed') && !job.installed) return 'deploy';
  return 'check';
}

export async function deviceJob(ctx:Context,id:string) {
  if (!ctx.company?.contractorDemo || ctx.actor.role==='requester') return;
  const job=await current(ctx,id);
  if (!job) return;
  const action=next(job);
  const visible=job.observed && job.observed===job.binding;
  return {asset:job.asset_tag,app:job.app,action,version:job.version,
    status:!visible && job.status!=='new' ? 'blocked' : job.status,
    ...(visible ? {os:job.os,serial:job.serial,attempt:job.attempt,
      provider:job.provider,installed:!!job.installed} : {})};
}

// The simulator owns provider and endpoint observations. A poll never creates
// another deployment. "lag" models a service success before device inventory.
function simulate(job:Job,mode:string,fault:string) {
  let {provider,installed,attempt}=job;
  let status:Status;
  if (!job.observed) status='blocked';
  else if (mode==='deploy') {
    attempt++;
    provider=fault==='failed' ? 'failed' : fault==='pending' ? 'pending' : 'installed';
    installed=Number(provider==='installed' && fault!=='lag');
    status=fault==='lost' ? 'unknown' : 'waiting';
  } else if (mode==='inspect') {
    status=provider==='none' ? 'ready' : 'waiting';
  } else {
    if (provider==='pending') provider='installed';
    else if (provider==='installed' && job.status==='mismatch') installed=1;
    status=provider==='failed' && !installed ? 'failed' :
      provider==='installed' && installed ? 'verified' : 'mismatch';
  }
  return {status,provider,installed,attempt};
}

export async function runDevice(ctx:Context,id:string) {
  if (!ctx.company?.contractorDemo) return missing();
  if (ctx.actor.role==='requester') forbidden();
  const body=await jsonInput(ctx.request,['version','mode','fault']);
  const version=integer(body.version,1,2147483647);
  const mode=choice(body.mode,['inspect','deploy','check']);
  const fault=choice(body.fault??'none',['none','pending','failed','lost','lag']);
  if (mode!=='deploy' && fault!=='none') invalid('模擬条件は配布時のみ指定できます。');
  const job=await current(ctx,id);
  if (!job) return missing();
  const input=[id,version,mode,fault];
  const replay=await replayed(ctx,'device.work',input);
  if (replay) return json(replay);
  if (version!==job.version || mode!==next(job)) conflict();
  const step=simulate(job,mode,fault);
  const result=await commit(ctx,{
    action:'device.work',target:id,input,
    gate:`SELECT 1 ${workScope} AND j.version=? AND j.revision=? AND j.observed IS ?
      AND j.provider=? AND j.installed=?`,
    gateArgs:[ctx.actor.id,id,version,job.revision,job.observed,job.provider,job.installed],
    detail:"json_object('requestId',?,'mode',?,'fault',?,'result',?,'attempt',?,'provider',?,'installed',?)",
    detailArgs:[job.request_id,mode,fault,step.status,step.attempt,step.provider,step.installed],
    write:event=>{
      const writes:D1PreparedStatement[]=[];
      if (step.attempt!==job.attempt || step.provider!==job.provider || step.installed!==job.installed) {
        writes.push(statement(ctx,`INSERT INTO surf_mock_deployments(device_id,app_id,provider,installed,attempt,revision)
          SELECT ?,?,?,?,?,1 WHERE ${committed}
          ON CONFLICT(device_id,app_id) DO UPDATE SET provider=excluded.provider,installed=excluded.installed,
            attempt=excluded.attempt,revision=revision+1`,
          job.device_id,job.app_id,step.provider,step.installed,step.attempt,event));
      }
      writes.push(statement(ctx,`INSERT INTO surf_device_attempts(event_id,parent,version,provider,installed,result)
        SELECT ?,?,?,?,?,? WHERE ${committed}`,event,job.parent,version,step.provider,step.installed,step.status,event));
      writes.push(statement(ctx,`UPDATE surf_device_jobs SET status=?,binding=?,version=version+1,last_event=?
        WHERE parent=? AND ${committed}`,step.status,job.observed,event,job.parent,event));
      return writes;
    },
  });
  return json(result);
}
