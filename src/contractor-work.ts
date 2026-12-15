import { choice, conflict, field, forbidden, integer, invalid, json, jsonInput, missing } from './http.js';
import { activeActor, commit, committed, replayed, staffTicket, statement, type Context } from './store.js';
import { ticketParticipant } from './company.js';

export function contractInput(ctx:Context,item:string,answers:Record<string,unknown>) {
  if (!ctx.company?.contractorDemo || !['contract-start','contract-end'].includes(item)) return;
  const target=field(answers.target,'対象ID',64).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(target)) invalid('対象IDは半角英数字と . _ - で指定してください。');
  if (item==='contract-start' && (answers.pesv!=='true' || String(answers.start)>String(answers.end)))
    invalid('PESV確認と利用期間を確認してください。');
  return {target,kind:item==='contract-start'?'issue':'disable'};
}

interface Job {
  ticket_id:string; request_id:string; external_id:string; kind:'issue'|'disable';
  status:'ready'|'check'|'manual'|'verified'; result:string; version:number; number:number;
  active:number|null; contractor_group:number|null; provider_version:number; last_ticket:number;
}

const canWork=`t.group_id='platform' AND t.merged_into_id IS NULL AND t.status IN ('open','pending')
  AND ${staffTicket} AND ${ticketParticipant(true,'u.id')} AND r.state='approved'
  AND r.ticket_id=t.id AND r.requester_id<>u.id AND EXISTS (SELECT 1 FROM users applicant
    WHERE applicant.id=r.requester_id AND applicant.active=1)`;

// A successful read-back also establishes intent, without mutating the
// provider. Include historical matches and recheck the order at commit.
const latestTicket=`max(COALESCE(a.last_ticket,0),COALESCE((
  SELECT MAX(prior.number) FROM surf_contract_jobs verified
  JOIN tickets prior ON prior.id=verified.ticket_id
  WHERE verified.external_id=j.external_id AND verified.status='verified'),0))`;

export async function contractJob(ctx:Context,id:string) {
  if (!ctx.company?.contractorDemo || ctx.actor.role==='requester') return null;
  return statement(ctx,`SELECT j.*,t.number,a.active,a.contractor_group,${latestTicket} AS last_ticket,
      COALESCE(a.version,0) AS provider_version
    FROM surf_contract_jobs j JOIN catalog_requests r ON r.id=j.request_id
    JOIN tickets t ON t.id=j.ticket_id JOIN users u ON ${activeActor}
    LEFT JOIN surf_mock_accounts a ON a.external_id=j.external_id
    WHERE j.ticket_id=? AND ${canWork}`,ctx.actor.id,id).first<Job>();
}

type State='missing'|'ungrouped'|'active'|'disabled';
function observed(job:Job):State {
  if (!job.provider_version) return 'missing';
  return !job.active?'disabled':job.contractor_group?'active':'ungrouped';
}

// This provider simulates an independent account and one contractor group.
// A lost reply deliberately leaves the job unverified, even if the provider
// committed the desired change. Reconciliation itself never mutates it.
function simulate(job:Job,mode:string,fault:string) {
  const before=observed(job);
  const desired=job.kind==='issue'?'active':'disabled';
  const outcome=(status:Job['status'],result:string,after:State=before)=>({before,after,status,result});
  if (job.last_ticket>job.number) return outcome('manual','superseded');
  if (before===desired) return outcome('verified','matched');
  if (before==='disabled' && job.kind==='issue') return outcome('manual','disabled');
  if (before==='missing' && job.kind==='disable') return outcome('manual','missing');
  if (mode==='reconcile') return outcome('ready','retry');
  if (fault==='before') return outcome('check','unreachable');
  if (fault==='partial') return outcome('check','group_pending','ungrouped');
  if (fault==='lost') return outcome('check','unknown',desired);
  return outcome('verified',mode==='manual'?'manual_match':'confirmed',desired);
}

export async function runContract(ctx:Context,id:string) {
  if (!ctx.company?.contractorDemo) return missing();
  if (ctx.actor.role==='requester') forbidden();
  const body=await jsonInput(ctx.request,['version','mode','fault','reason']);
  const version=integer(body.version,1,2147483647);
  const mode=choice(body.mode,['execute','reconcile','manual']);
  const fault=choice(body.fault??'none',['none','before','partial','lost']);
  const reason=field(body.reason??'','手動対応の理由',400,mode==='manual'?1:0);
  const input=[id,version,mode,fault,reason];
  const replay=await replayed(ctx,'contract.work',input);
  if (replay) return json(replay);
  const job=await contractJob(ctx,id);
  if (!job) return missing();
  if (job.version!==version || job.status==='verified') conflict();
  if (mode==='execute' && job.status!=='ready') conflict();
  if (mode==='reconcile' && !['check','manual'].includes(job.status)) conflict();
  if (mode==='manual' && !(job.status==='ready' && job.result==='retry')) conflict();
  if (mode!=='execute' && fault!=='none' || fault==='partial' && job.kind!=='issue') invalid('処理条件を確認してください。');
  const step=simulate(job,mode,fault);
  const result=await commit(ctx,{
    action:'contract.work',target:id,input,
    gate:`SELECT 1 FROM surf_contract_jobs j JOIN catalog_requests r ON r.id=j.request_id
      JOIN tickets t ON t.id=j.ticket_id JOIN users u ON ${activeActor}
      LEFT JOIN surf_mock_accounts a ON a.external_id=j.external_id
      WHERE j.ticket_id=? AND j.version=? AND COALESCE(a.version,0)=? AND ${latestTicket}=? AND ${canWork}`,
    gateArgs:[ctx.actor.id,id,version,job.provider_version,job.last_ticket],
    detail:"json_object('requestId',?,'mode',?,'fault',?,'result',?,'reason',?)",
    detailArgs:[job.request_id,mode,fault,step.result,reason],
    write:(event,at)=>{
      const writes:D1PreparedStatement[]=[];
      if (step.after!==step.before) {
        writes.push(statement(ctx,`INSERT INTO surf_mock_accounts(external_id,active,contractor_group,version,last_ticket)
          SELECT ?,?,?,1,? WHERE ${committed}
          ON CONFLICT(external_id) DO UPDATE SET active=excluded.active,contractor_group=excluded.contractor_group,
            version=version+1,last_ticket=excluded.last_ticket`,job.external_id,Number(step.after!=='disabled'),
          Number(step.after==='active'),job.number,event));
      }
      writes.push(statement(ctx,`INSERT INTO surf_contract_attempts SELECT ?,?,?,?,?,? WHERE ${committed}`,
        event,id,version,step.before,step.after,step.result,event));
      writes.push(statement(ctx,`UPDATE surf_contract_jobs SET status=?,result=?,version=version+1,updated_at=?
        WHERE ticket_id=? AND ${committed}`,step.status,step.result,at,id,event));
      if (['manual','check'].includes(step.status)) {
        const key='contract-alert:'+event;
        writes.push(statement(ctx,`INSERT INTO delivery_events
          (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
          SELECT ?,'work.job.failed','ticket',?,?,json_object('result',?),?,? WHERE ${committed}`,
          key,id,ctx.actor.id,step.result,key,at,event));
      }
      return writes;
    },
  });
  return json(result);
}
