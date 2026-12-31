import { choice, conflict, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import { activeActor, commit, committed, replayed, rows, staffTicket, statement, type Context } from './store.js';
import { ticketParticipant, type Company } from './company.js';
import { noteReadSql, noteWrite, reasonRecorded } from './audit-notes.js';
import { externalStopped, notStoppedSinceSql, runningVersion, wasStoppedSince } from './external-stops.js';
import {
  executeOktaContractor,
  simulateContractor,
  type AccountState,
  type ContractorExecutionOutcome,
  type ContractorJobContext,
} from './contractor-provider.js';

export function contractorEnabled(company?: Company) {
  return Boolean(company?.contractorDemo || company?.oktaProvisioning);
}

export function contractBinding(company?: Company): { provider: 'okta' | 'mock'; binding: string } {
  const okta = company?.oktaProvisioning;
  if (!okta) return { provider: 'mock', binding: 'mock' };
  return {
    provider: 'okta',
    binding: JSON.stringify({
      baseUrl: okta.baseUrl,
      contractorGroupId: okta.contractorGroupId,
      loginDomain: okta.loginDomain,
    }),
  };
}

export function contractInput(ctx:Context,item:string,answers:Record<string,unknown>) {
  if (!contractorEnabled(ctx.company) || !['contract-start','contract-end'].includes(item)) return;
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
  provider:'okta'|'mock'; binding:string;
}

const canWork=`t.group_id='platform' AND t.merged_into_id IS NULL AND t.status IN ('open','pending')
  AND ${staffTicket} AND ${ticketParticipant(true,'u.id')} AND r.state='approved'
  AND r.ticket_id=t.id AND r.requester_id<>u.id AND EXISTS (SELECT 1 FROM users applicant
    WHERE applicant.id=r.requester_id AND applicant.active=1)`;

// A successful read-back also establishes intent, without mutating the
// provider. The mock mode preserves the original verified-only ordering. The
// Okta mode includes durable order, unconfirmed work and retryable work so a
// deleted or missing cache row cannot let an older ticket run out of order.
function latestTicketSql(okta: boolean) {
  if (!okta) {
    return `max(COALESCE(a.last_ticket,0),COALESCE((
      SELECT MAX(prior.number) FROM surf_contract_jobs verified
      JOIN tickets prior ON prior.id=verified.ticket_id
      WHERE verified.external_id=j.external_id AND verified.status='verified'),0))`;
  }
  return `max(COALESCE(a.last_ticket,0),COALESCE(o.last_ticket,0),COALESCE((
    SELECT MAX(prior.number) FROM surf_contract_jobs prior_job
    JOIN tickets prior ON prior.id=prior_job.ticket_id
    WHERE prior_job.external_id=j.external_id
      AND (prior_job.status IN ('verified','check')
        OR (prior_job.status='ready' AND prior_job.result='retry'))),0))`;
}

export async function contractWorkRecords(ctx:Context,ticketId:string) {
  return rows<{event_id:string;mode:string|null;result:string|null;occurred_at:string;
    actor_id:string;actor:string;reason:string|null}>(statement(ctx,`SELECT o.event_id,
      json_extract(o.detail,'$.mode') AS mode,json_extract(o.detail,'$.result') AS result,
      o.occurred_at,o.actor_id,actor.name AS actor,${noteReadSql('o','n','reason')} AS reason
    FROM operations o JOIN users actor ON actor.id=o.actor_id
    LEFT JOIN operation_notes n ON n.event_id=o.event_id
    WHERE o.target_id=? AND o.action='contract.work'
    ORDER BY o.occurred_at DESC,o.event_id DESC LIMIT 100`,ticketId));
}

export async function contractJob(ctx:Context,id:string) {
  if (!contractorEnabled(ctx.company) || ctx.actor.role==='requester') return null;
  const okta=Boolean(ctx.company?.oktaProvisioning);
  const orderJoin=okta?'LEFT JOIN surf_contract_order o ON o.external_id=j.external_id':'';
  return statement(ctx,`SELECT j.*,t.number,a.active,a.contractor_group,${latestTicketSql(okta)} AS last_ticket,
      COALESCE(a.version,0) AS provider_version,
      COALESCE(b.provider,'mock') AS provider,COALESCE(b.binding,'mock') AS binding
    FROM surf_contract_jobs j JOIN catalog_requests r ON r.id=j.request_id
    JOIN tickets t ON t.id=j.ticket_id JOIN users u ON ${activeActor}
    LEFT JOIN surf_mock_accounts a ON a.external_id=j.external_id
    ${orderJoin}
    LEFT JOIN surf_contract_bindings b ON b.ticket_id=j.ticket_id
    WHERE j.ticket_id=? AND ${canWork}`,ctx.actor.id,id).first<Job>();
}

function observed(job:Job):AccountState {
  if (!job.provider_version) return 'missing';
  return !job.active?'disabled':job.contractor_group?'active':'ungrouped';
}

async function contractAnswers(ctx:Context,requestId:string) {
  const row=await statement(ctx,`SELECT s.answers_json FROM catalog_requests r
    JOIN catalog_submissions s ON s.request_id=r.id AND s.content_version=r.content_version
    WHERE r.id=?`,requestId).first<{answers_json:string}>();
  if (!row) return undefined;
  try {
    const parsed:unknown=JSON.parse(row.answers_json);
    if (!parsed || typeof parsed!=='object' || Array.isArray(parsed)) return undefined;
    const values=parsed as Record<string,unknown>;
    const subject=typeof values.subject==='string'?values.subject:undefined;
    const dept=typeof values.dept==='string'?values.dept:undefined;
    if (subject===undefined && dept===undefined) return undefined;
    return {
      ...(subject===undefined?{}:{subject}),
      ...(dept===undefined?{}:{dept}),
    };
  } catch {
    return undefined;
  }
}

export async function runContract(ctx:Context,id:string) {
  if (!contractorEnabled(ctx.company)) return missing();
  if (ctx.actor.role==='requester') forbidden();
  const body=await jsonInput(ctx.request,['version','mode','fault','reason']);
  const version=integer(body.version,1,2147483647);
  const mode=choice(body.mode,['execute','reconcile','manual']);
  const fault=choice(body.fault??'none',['none','before','partial','lost']);
  const okta=ctx.company?.oktaProvisioning;
  if (okta && fault!=='none') invalid('処理条件を確認してください。');
  const reason=field(body.reason??'','手動対応の理由',400,mode==='manual'?1:0);
  const input=[id,version,mode,fault,reason];
  const replay=await replayed(ctx,'contract.work',input);
  if (replay) return json(replay);
  // A stop during this run counts even when it is resumed before the run ends.
  const startedAt=await runningVersion(ctx.db,'identity');
  if (startedAt===null) externalStopped(409);
  const stoppedMeanwhile=()=>wasStoppedSince(ctx.db,'identity','',startedAt);
  const running=notStoppedSinceSql('identity','',startedAt);
  const job=await contractJob(ctx,id);
  if (!job) return missing();
  if (job.version!==version || job.status==='verified') conflict();
  if (mode==='execute' && job.status!=='ready') conflict();
  if (mode==='reconcile' && !['check','manual'].includes(job.status)) conflict();
  if (mode==='manual' && !(job.status==='ready' && job.result==='retry')) conflict();
  const currentBinding=contractBinding(ctx.company);
  if (job.provider!==currentBinding.provider || job.binding!==currentBinding.binding) conflict();
  if (mode!=='execute' && fault!=='none' || fault==='partial' && job.kind!=='issue') invalid('処理条件を確認してください。');
  const answers=okta?await contractAnswers(ctx,job.request_id):undefined;
  const context:ContractorJobContext={
    externalId:job.external_id,kind:job.kind,number:job.number,lastTicket:job.last_ticket,
    cachedState:observed(job),...(answers?{answers}:{}),
  };
  let lockToken:string|null=null;
  let failure:unknown;
  let deadline:number|undefined;
  let recordedOrder=false;
  try {
    if (okta) {
      const token=crypto.randomUUID();
      const now=Date.now();
      const budgetMs=okta.timeoutMs*6;
      deadline=now+budgetMs;
      const expiresAt=deadline+5_000;
      recordedOrder=mode!=='reconcile'&&job.last_ticket<=job.number;
      const batch:D1PreparedStatement[]=[
        statement(ctx,`DELETE FROM surf_contract_locks WHERE external_id=? AND expires_at<=?`,
          job.external_id,now),
        statement(ctx,`INSERT OR IGNORE INTO surf_contract_locks(external_id,ticket_id,version,token,expires_at)
          SELECT j.external_id,j.ticket_id,j.version,?,?
          FROM surf_contract_jobs j JOIN catalog_requests r ON r.id=j.request_id
          JOIN tickets t ON t.id=j.ticket_id JOIN users u ON ${activeActor}
          LEFT JOIN surf_mock_accounts a ON a.external_id=j.external_id
          LEFT JOIN surf_contract_order o ON o.external_id=j.external_id
          WHERE j.ticket_id=? AND j.version=? AND j.status=? AND j.result=?
            AND COALESCE(a.version,0)=? AND ${latestTicketSql(true)}=? AND ${canWork}
            AND NOT EXISTS (SELECT 1 FROM surf_contract_locks l WHERE l.external_id=j.external_id)
          RETURNING token`,
          token,expiresAt,ctx.actor.id,id,version,job.status,job.result,job.provider_version,job.last_ticket),
      ];
      if (recordedOrder) {
        batch.push(
          statement(ctx,`INSERT INTO surf_contract_order(external_id,last_ticket)
            SELECT ?,? WHERE EXISTS (SELECT 1 FROM surf_contract_locks WHERE external_id=? AND token=?)
            ON CONFLICT(external_id) DO UPDATE SET last_ticket=max(last_ticket,excluded.last_ticket)`,
          job.external_id,job.number,job.external_id,token),
          statement(ctx,`UPDATE surf_contract_jobs SET status='check',result='unknown',updated_at=?
            WHERE ticket_id=? AND version=?
              AND EXISTS (SELECT 1 FROM surf_contract_locks WHERE external_id=? AND token=?)`,
          new Date(now).toISOString(),id,version,job.external_id,token),
        );
      }
      const locked=await ctx.db.batch(batch);
      if (locked[1]?.results?.length!==1) conflict();
      lockToken=token;
    }
    const watch={stopped:stoppedMeanwhile,sent:false};
    const outcome=okta
      ?await executeOktaContractor(okta,context,mode,deadline,watch)
      :simulateContractor(context,mode,fault);
    const expectedLastTicket=recordedOrder?Math.max(job.last_ticket,job.number):job.last_ticket;
    const expectedStatus=recordedOrder?'check':job.status;
    const expectedResult=recordedOrder?'unknown':job.result;
    const oktaLatest=latestTicketSql(Boolean(okta));
    const orderJoin=okta?'LEFT JOIN surf_contract_order o ON o.external_id=j.external_id':'';
    const save=(step:ContractorExecutionOutcome)=>commit(ctx,{
      action:'contract.work',target:id,input,
      gate:`SELECT 1 FROM surf_contract_jobs j JOIN catalog_requests r ON r.id=j.request_id
        JOIN tickets t ON t.id=j.ticket_id JOIN users u ON ${activeActor}
        LEFT JOIN surf_mock_accounts a ON a.external_id=j.external_id
        ${orderJoin}
        WHERE j.ticket_id=? AND j.version=? AND COALESCE(a.version,0)=? AND ${oktaLatest}=? AND ${canWork}
          AND j.status=? AND j.result=?
          ${okta?'AND EXISTS (SELECT 1 FROM surf_contract_locks l WHERE l.external_id=j.external_id AND l.token=? AND l.expires_at > ?)':''}
          ${step.stopped?'':'AND '+running.sql}`,
      gateArgs:[ctx.actor.id,id,version,job.provider_version,expectedLastTicket,expectedStatus,expectedResult,
        ...(okta&&lockToken?[lockToken,Date.now()]:[]),...(step.stopped?[]:running.args)],
      detail:`json_object('requestId',?,'mode',?,'fault',?,'result',?${step.stopped?",'stopped',json('true')":''}${reasonRecorded(reason)})`,
      detailArgs:[job.request_id,mode,fault,step.result],
      write:(event,at)=>{
        const writes:D1PreparedStatement[]=[];
        if (okta) {
          if (step.observedState==='missing') {
            writes.push(statement(ctx,`DELETE FROM surf_mock_accounts WHERE external_id=? AND ${committed}`,
              job.external_id,event));
          } else if (step.observedState==='active'||step.observedState==='ungrouped'||step.observedState==='disabled') {
            const state=step.observedState;
            writes.push(statement(ctx,`INSERT INTO surf_mock_accounts(external_id,active,contractor_group,version,last_ticket)
              SELECT ?,?,?,1,? WHERE ${committed}
              ON CONFLICT(external_id) DO UPDATE SET active=excluded.active,contractor_group=excluded.contractor_group,
                version=version+1,last_ticket=CASE WHEN ? THEN max(COALESCE(last_ticket,0), ?) ELSE COALESCE(last_ticket,0) END`,
              job.external_id,Number(state!=='disabled'),Number(state==='active'),
              step.recordTicket?job.number:0,event,step.recordTicket?1:0,job.number));
          }
        } else if (step.after!==step.before) {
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
        if (okta&&lockToken) {
          writes.push(statement(ctx,`DELETE FROM surf_contract_locks WHERE external_id=? AND token=? AND ${committed}`,
            job.external_id,lockToken,event));
        }
        writes.push(...noteWrite(ctx,event,at,reason));
        return writes;
      },
    });
    try {
      return json(await save(outcome));
    } catch (error) {
      if (!(error instanceof HttpError) || error.status!==409 || outcome.stopped || !await stoppedMeanwhile()) throw error;
      if (!okta) externalStopped(409);
      // Stopped before the result was saved: a person reconciles it after the resume.
      return json(await save({...outcome,status:'check',result:watch.sent?'unknown':'unreachable',stopped:true}));
    }
  } catch (error) {
    failure=error;
    throw error;
  } finally {
    if (lockToken) {
      try {
        await statement(ctx,`DELETE FROM surf_contract_locks WHERE external_id=? AND token=?`,
          job.external_id,lockToken).run();
      } catch (error) {
        if (failure===undefined) throw error;
      }
    }
  }
}
