import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {ok,site} from './company-helpers.mjs';

// Inject a clock only into the server function. The public route never accepts
// a timestamp. Use the actual local DB, session, commit and delivery code.
const bundle=await build({entryPoints:[fileURLToPath(new URL('../src/delivery.ts',import.meta.url))],
  bundle:true,format:'esm',write:false,platform:'node',target:'es2023'});
export const {deliveryProcess,processDeliveryMessages,fanoutDeliveryEvents}=await import('data:text/javascript;base64,'+
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

export async function fixture(t,{persist=false,assigned=true,approvers=[],ticketId,company='alpha',intake=true}={}) {
  const s=await site(t,company,{intake,approvers},persist);
  const [owner,agent,admin]=await Promise.all(['requester','agent','admin'].map(s.login));
  const id=ticketId ?? (await ok(await s.call('tickets',owner,{
    title:'Portal follow up',description:'Demo',topic:'network',impact:2,urgency:2,intakeVersion:'1',
  }))).ticket.id;
  const path='tickets/'+id;
  if (!ticketId && assigned) await ok(await s.call(path+'/accept',agent,{}));
  const reply=(actor=owner,visibility='public',key=crypto.randomUUID())=>
    s.call(path+'/replies',actor,{visibility,body:'Test reply '+visibility},'POST',key).then(ok);
  const read=async ()=>(await ok(await s.call(path,admin))).ticket;
  const actor=await s.db.prepare("SELECT id,role,authz_version FROM users WHERE id='admin'").first();
  const session=await s.db.prepare("SELECT token FROM local_sessions WHERE user_id='admin'").first('token');
  const tick=async (now,key=crypto.randomUUID(),limit=100,beforeCommit)=>{
    const request=new Request(s.origin+'/api/v1/deliveries/process',{method:'POST',
      headers:{'content-type':'application/json','idempotency-key':key},body:JSON.stringify({automatic:true,limit})});
    // Interleave a real API request after candidate selection, immediately
    // before the first transactional batch. Subsequent batches run normally.
    const db=beforeCommit ? {
      prepare:sql=>s.db.prepare(sql),
      batch:async statements=>{
        const run=beforeCommit;
        beforeCommit=null;
        if (run) await run();
        return s.db.batch(statements);
      },
    } : s.db;
    return ok(await deliveryProcess({db,actor,session,company:{intake,approvers},request,correlation:crypto.randomUUID()},now));
  };
  const notices=async (daily=true)=>(await s.db.prepare(`SELECT m.*,s.body AS sent,e.payload FROM delivery_messages m
    JOIN delivery_events e ON e.id=m.event_id LEFT JOIN delivery_sink s ON s.message_id=m.id
    WHERE m.target_id=? AND m.event_id LIKE ? ORDER BY m.created_at,m.channel,m.recipient_user_id`)
    .bind(id,daily?'incident-reminder:%':'ticket-reply:%').all()).results;
  const drain=()=>s.call('deliveries/process',admin,{automatic:true,limit:100}).then(ok);
  return {...s,id,path,agent,admin,owner,reply,read,tick,drain,notices};
}
