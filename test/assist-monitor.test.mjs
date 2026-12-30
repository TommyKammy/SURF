import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { client, incident, route, settled } from '../local/assist-shadow-fixture.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import { simulated, setupMonitor, seedMonitor } from '../local/assist-monitor-fixture.mjs';

const review='assist/review-stop';
const wrong='assist/wrong-route';
const report='reports/monitor';
const cause={version:5,cause:'knowledge'};
const put='PUT';
async function worker(t,options={}) {
  const app=await start(options);
  t.after(()=>app.mf.dispose());
  return app;
}

test('automatic stop excludes unanswered tickets, requires admin review plus fresh approval and retains the audit record',async t=>{
  const app=await worker(t,simulated);
  const {api,request,report:read,approve,answer,create}=await seedMonitor(app);
  await app.db.prepare(`INSERT INTO assist_api_usage(request_id,purpose,provider,model,started_at,success,input,cached,output,usd)
    VALUES ('legacy-01','reply','openai','gpt-6.1-terra',?,1,1000,200,200,0.00181)`)
    .bind(new Date().toISOString()).run();
  const d=await read();
  assert.equal(d.version,5);
  assert.equal(d.mode,'shadow');
  assert.equal(d.needsApproval,1);
  assert.equal(d.stops.length,1);
  const [stop]=d.stops;
  assert.deepEqual([stop.reason,stop.affected,stop.denominator,stop.cause],['unresolved',2,5,null]);
  const reply=d.stats.find(s=>s.action==='answer');
  const moved=d.stats.find(s=>s.action==='transfer');
  assert.deepEqual([reply.total,reply.responded,reply.resolved,reply.reopened,reply.unresolved],[6,5,3,1,2]);
  assert.deepEqual([moved.total,moved.rerouted,moved.wrong],[3,1,0]);
  assert.equal(d.reserved,0);
  assert.equal(d.usage.length,1);
  assert.equal(d.usage[0].calls,1);
  assert.equal(d.usage[0].cached,200);
  assert.ok(Math.abs(d.usage[0].usd-0.00181)<1e-10);
  assert.ok(!JSON.stringify(d).includes(incident.description));
  for (const who of ['requester','agent']) {
    assert.equal((await request(who,report)).status,403);
    assert.equal((await request(who,review,cause,put)).status,403);
    assert.equal((await request(who,wrong,{version:5,ticketId:d.entries[0].id},put)).status,403);
  }
  const old={version:5,operation:'approve',caseId:answer};
  const resume={version:5,mode:'normal'};
  assert.equal((await request('admin','assist/mode',resume,put)).status,409);
  assert.equal((await request('admin','assist/scope',old,put)).status,409);
  assert.equal((await api('admin','reports/improvement')).candidates.length,0);
  assert.equal((await request('admin',review,{...cause,cause:'bad'},put)).status,400);
  const key=crypto.randomUUID();
  assert.equal((await api('admin',review,cause,put,key)).replay,false);
  assert.equal((await api('admin',review,cause,put,key)).replay,true);
  assert.equal((await request('admin',review,cause,put)).status,409);
  assert.equal((await request('admin','assist/mode',resume,put)).status,409);
  assert.equal((await request('admin','assist/scope',old,put)).status,409);
  const [fresh]=(await api('admin','reports/improvement')).candidates;
  assert.notEqual(fresh.id,answer);
  assert.equal(fresh.matched,1);
  await approve(5,fresh.id);
  const id=await create(incident,6);
  assert.equal((await api('requester','tickets/'+id)).replies.length,1);
  const after=await read();
  assert.equal(after.mode,'limited');
  assert.equal(after.needsApproval,0);
  assert.equal(after.stops[0].cause,'knowledge');
  assert.equal(after.stats.filter(s=>s.active).length,1);
  assert.equal(after.stats.find(s=>s.active).total,1);
  assert.equal(await app.db.prepare("SELECT count(*) n FROM operations WHERE action='automation.assist.review'").first('n'),1);
});

test('reopens count once per self-resolution and threshold is per grant, independent of sibling changes',async t=>{
  const app=await worker(t);
  const {api,create,respond,reopen,transfer,report:read}=await setupMonitor(app);
  const ids=[];
  for (let i=0;i<5;i++) {
    if (i===3) await api('admin','assist/scope',{version:4,operation:'revoke',caseId:transfer},put);
    const id=await create(incident,i<3?4:5);
    ids.push(id);
    await respond(id,'resolved');
  }
  await reopen(ids[0]);
  const path='tickets/'+ids[0];
  const {ticket}=await api('admin',path);
  await api('admin',path,{version:ticket.version,status:'resolved',category:'other',groupId:'helpdesk',
    assigneeId:null,impact:1,urgency:1,tags:''},'PATCH');
  await reopen(ids[0]);
  const before=await read();
  assert.equal(before.stats[0].reopened,1);
  assert.equal(before.mode,'limited');
  await reopen(ids[1]);
  const after=await read();
  assert.equal(after.stops[0].reason,'reopened');
  assert.equal(after.stops[0].denominator,5);
  assert.equal(after.mode,'shadow');
  assert.equal(await app.db.prepare('SELECT first_response_waived FROM ticket_sla WHERE ticket_id=?').bind(ids[1]).first('first_response_waived'),0);
});

test('manual group changes count once, separately from confirmed mistakes, including threshold at fifth transfer',async t=>{
  const app=await worker(t);
  const {create,move,report:read,api}=await setupMonitor(app);
  const a=await create(route,4);
  const b=await create(route,4);
  await move(a,'helpdesk');
  await move(a,'platform');
  await move(b,'helpdesk');
  for (let i=0;i<2;i++) await create(route,4);
  const before=await read();
  assert.equal(before.mode,'limited');
  assert.equal(before.stats[0].rerouted,2);
  assert.equal(before.stats[0].wrong,0);
  await create(route,4);
  const after=await read();
  assert.equal(after.stops[0].reason,'rerouted');
  assert.equal(after.stops[0].affected,2);
  assert.equal(after.stops[0].denominator,5);
  await api('admin',wrong,{version:5,ticketId:b},put);
  assert.equal((await read()).stops.length,1);
  assert.equal((await read()).stats[0].wrong,1);
});

test('one confirmed wrong team stops immediately and blocks new limited actions',{timeout:30000},async t=>{
  const app=await worker(t,simulated);
  const {create,api,request,report:read}=await setupMonitor(app);
  const ticketId=await create(route,4);
  const {targetId:id}=await api('requester','tickets',{...incident,limitedVersion:4,autoReply:'local'});
  await settled(app.db,id);
  assert.equal((await request('admin',wrong,{version:4,ticketId:id},put)).status,409);
  const responses=await Promise.all([1,2].map(()=>request('admin',wrong,{version:4,ticketId},put)));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  const after=await read();
  assert.equal(after.mode,'shadow');
  assert.equal(after.stops.length,1);
  assert.equal(after.stops[0].reason,'wrong');
  assert.equal(after.stops[0].affected,1);
  assert.equal((await request('requester','tickets',{...incident,limitedVersion:4,autoReply:'local'})).status,409);
});

test('metering separates unknown usage, failures, and actual calls without logging provider text',async t=>{
  let mode='normal';
  const app=await worker(t,{...simulated,outboundService:async req=>{
    if (mode==='fail') return new Response('provider confidential diagnostic',{status:503});
    const result=await simulated.outboundService(req);
    if (mode==='normal') return result;
    const body=await result.json();
    body.usage={prompt_tokens:10,completion_tokens:3,prompt_cache_hit_tokens:500};
    return Response.json(body);
  }});
  const {api}=await client(app);
  await api('admin','articles',{
    title:route.title.replace('BuildRunner','TypeScript'), body:'手順を実行します。', category:'IT/開発',
    visibility:'company', publication:'publish',
  });
  await approveAssist(api,'openai',['draft']);
  const wait=id=>app.db.prepare(`SELECT 1 FROM ticket_assist_runs WHERE ticket_id=? AND state<>'pending'`).bind(id).first();
  const draft=async patch=>{
    const {targetId:id}=await api('requester','tickets',{...incident,...patch,externalAssist:['openai']});
    for(let n=0;n<200&&!await wait(id);n++) await new Promise(r=>setTimeout(r,20));
    await api('agent','tickets/'+id+'/assist',{provider:'openai'});
  };
  mode='normal';
  await draft({});
  mode='invalid';
  await draft({title:'TypeScript の確認'});
  mode='fail';
  await draft({title:'TypeScript の失敗'});
  const {usage,reserved}=await api('admin','reports/monitor');
  assert.equal(reserved,3);
  assert.deepEqual([usage[0].calls,usage[0].failed,usage[0].unknown,usage[0].input,usage[0].output],[3,1,2,900,120]);
  const ledger=JSON.stringify((await app.db.prepare('SELECT * FROM assist_api_usage').all()).results);
  for (const secret of ['diagnostic','simulated-only',incident.title,'Synthetic suggestion']) assert.ok(!ledger.includes(secret));
});
