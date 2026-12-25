import assert from 'node:assert/strict';
import {test} from 'node:test';
import {start} from '../local/runtime.mjs';
import {client} from '../local/assist-shadow-fixture.mjs';
import {open,publish,camera,toggle} from '../local/policy-auto-fixture.mjs';
import {prepare,seed,answer,input,routes,configure} from '../local/policy-followup-fixture.mjs';
import {approveAssist} from '../local/assist-approval.mjs';

const report='reports/assist?source=policy';
const endpoint=row=>row.path+'/assist/outcome';
async function setup(t) {
  let calls=0;
  const app=await start({assist:{enabled:true,openai:'placeholder'},
    outboundService:()=>{calls++;return new Response(null,{status:403});}});
  t.after(async()=>{await app.mf.dispose();assert.equal(calls,0);});
  const {api,request}=await client(app,['platform-agent']);
  await approveAssist(api,'openai',['routing']);
  const one=(sql,id)=>app.db.prepare(sql).bind(id).first();
  assert.equal((await api('admin','assist/escalation')).policyFollowUp,false);
  return {api,request,one,db:app.db};
}

test('policy report isolates articles, authorized groups, methods and reopened cases',async t=>{
  const {api,request}=await setup(t);
  const {cam,cases}=await seed(api);
  const data=await api('admin',report);
  assert.deepEqual(data.total,{replies:6,confirmed:2,selfResolved:1,reopened:1,transferred:1,helpdesk:1,
    humanRequested:2,unconfirmed:2,selfResolutionRate:16.7,handoffRate:33.3,transferRate:16.7,reopenRate:50});
  assert.equal(data.policies.length,2);
  assert.equal(data.policies.find(p=>p.policyId===cam.id).transferRate,33.3);
  assert.equal((await api('admin','reports/assist')).total.replies,0);
  assert.equal((await api('admin',report+'&provider=openai')).total.replies,0);
  assert.equal((await api('admin',report+'&kind=incident')).total.replies,3);
  assert.equal((await api('agent',report)).total.replies,5);
  const team=await api('platform-agent',report);
  assert.equal(team.total.replies,1);
  assert.equal(team.review[0].ticketId,cases[3].id);
  assert.equal((await request('requester',report)).status,403);
  assert.equal((await request('admin',report+'&source=article')).status,400);
  assert.equal((await request('admin','reports/assist?source=bogus')).status,400);
});

test('only explicit confirmation waives first response, reopening restores the original clock',async t=>{
  const {api,request,one}=await setup(t);
  await prepare(api);
  const row=await open(api);
  const sla=async()=>({...await one('SELECT first_response_waived,first_response_at FROM ticket_sla WHERE ticket_id=?',row.id),
    first_response_due_at:(await api('agent',row.path+'/sla')).sla.firstResponse.dueAt});
  const before=await sla();
  assert.equal(before.first_response_waived,0);
  assert.ok(before.first_response_due_at);
  assert.equal((await request('agent',endpoint(row),input(row,'resolved'))).status,403);
  const result=await answer(api,row,'resolved');
  assert.equal(result.ticket.status,'resolved');
  assert.equal(result.replies.length,1);
  assert.equal((await sla()).first_response_waived,1);
  await api('requester',row.path+'/resolution',{action:'reopen',version:result.ticket.version});
  assert.deepEqual(await sla(),before);
  const {ticket}=await api('requester',row.path);
  assert.equal(ticket.assist_followup.canRespond,false);
  assert.equal(ticket.assist_followup.reopened,true);
  assert.equal((await api('admin',report)).total.selfResolved,0);
});

test('unresolved transfers once locally, is delivered and can be accepted without satisfying SLA',async t=>{
  const {api,request,one}=await setup(t);
  await prepare(api);
  await configure(api,{provider:'openai'});
  const row=await open(api);
  const key=crypto.randomUUID();
  const submit=()=>api('requester',endpoint(row),{...input(row,'unresolved'),language:'en',attempt:'completed'},'POST',key);
  const result=await submit();
  assert.equal(result.ticket.assist_followup.handling,'transferred');
  assert.equal(result.ticket.assist_followup.attempt,'completed');
  assert.equal(result.ticket.assist_followup.exchange,undefined);
  const brief=(await api('platform-agent',row.path)).ticket.assist_followup;
  assert.equal(brief.attempt,'completed');
  assert.equal(brief.exchange.articleVersion,null);
  assert.ok(brief.exchange.guidance.length);
  assert.equal(brief.exchange.requesterReply,null);
  assert.equal(result.ticket.group_id,'platform');
  assert.equal((await submit()).replies.length,2);
  assert.ok(result.replies.some(r=>r.body.includes('help from a person')&&!r.auto_reply));
  assert.equal((await request('agent',row.path+'/assist')).status,404);
  const {handoff}=await api('platform-agent',row.path+'/assist');
  assert.equal(handoff.canAccept,true);
  assert.equal(handoff.provider,'local');
  await api('platform-agent',row.path+'/assist/accept',{});
  await api('admin','deliveries/process',{limit:100});
  assert.ok(await one(`SELECT 1 FROM delivery_events e JOIN delivery_messages m ON m.event_id=e.id
    WHERE e.aggregate_id=? AND e.event_type='ticket.assignment.changed' AND m.recipient_user_id='platform-agent'`,row.id));
  assert.deepEqual(await one('SELECT first_response_at,first_response_waived FROM ticket_sla WHERE ticket_id=?',row.id),
    {first_response_at:null,first_response_waived:0});
});

test('article-only permission, later settings, ambiguous destinations and absence retain the desk',async t=>{
  const {api,db}=await setup(t);
  await db.batch([
    db.prepare("INSERT INTO support_groups(id,name) VALUES ('apps','開発')"),
    db.prepare("INSERT INTO memberships(user_id,group_id) VALUES ('agent','apps')"),
  ]);
  await prepare(api);
  for(const state of ['article','changed','ambiguous','absent']) {
    await configure(api,state==='article'?{followUp:true,policyFollowUp:false}:state==='ambiguous'
      ?{routes:[...routes,{groupId:'apps',keywords:['返納場所']}]}:{});
    const row=await open(api);
    if(state==='changed'||state==='article') await configure(api);
    if(state==='absent') await api('platform-agent','absences',{standInId:'agent',
      startsAt:new Date(Date.now()-60000).toISOString(),endsAt:new Date(Date.now()+3600000).toISOString()});
    const {ticket}=await answer(api,row,'unresolved');
    assert.equal(ticket.assist_followup.handling,'helpdesk',state);
    assert.equal(ticket.group_id,'helpdesk',state);
  }
});

test('revocation, reactivation, revision or withdrawal cannot revive a stale confirmation or transfer',async t=>{
  const {api,request}=await setup(t);
  const {cam}=await prepare(api);
  const stale=async row=>{
    const {ticket}=await api('requester',row.path);
    assert.equal(ticket.assist_followup.canResolve,false);
    assert.equal((await request('requester',endpoint(row),input(row,'resolved'))).status,409);
    assert.equal((await answer(api,row,'unresolved')).ticket.assist_followup.handling,'helpdesk');
  };
  const old=await open(api);
  await toggle(api,await api('admin','policies/'+cam.id),false);
  await toggle(api,await api('admin','policies/'+cam.id));
  await stale(old);
  const first=await open(api);
  const next=await publish(api,camera.replace('映像室','資料室'),{previousId:cam.id,edition:'2.0'});
  await stale(first);
  await toggle(api,next);
  const second=await open(api);
  await api('admin','policies/'+next.id+'/decision',{outcome:'withdrawn',expected:'approved',reason:'合成試験'});
  await stale(second);
  const {policies}=await api('admin',report);
  assert.deepEqual(policies.map(p=>[p.policyId,p.replies,p.version]),[[cam.id,2,1],[next.id,1,2]]);
  const agent=await api('agent',report);
  assert.ok(agent.policies.every(p=>p.policyId===null&&p.title===null&&p.code===null));
  assert.ok(!JSON.stringify(agent).includes('撮影器具規程'));
});

test('foreign reply, staff intervention and concurrent conflicting decisions cannot duplicate outcomes',async t=>{
  const {api,request}=await setup(t);
  await prepare(api);
  const a=await open(api),b=await open(api);
  assert.equal((await request('requester',endpoint(a),input(b,'resolved'))).status,409);
  await api('agent',a.path+'/replies',{body:'確認中です',visibility:'private'});
  assert.equal((await api('requester',a.path)).ticket.assist_followup.canRespond,false);
  assert.equal((await request('requester',endpoint(a),input(a,'unresolved'))).status,409);
  const races=await Promise.all(['resolved','unresolved'].map(x=>request('requester',endpoint(b),input(b,x))));
  assert.equal(races.filter(r=>r.ok).length,1);
  assert.equal(races.filter(r=>r.status===409).length,1);
  const {total}=await api('admin',report);
  assert.equal(total.selfResolved+total.humanRequested,1);
  assert.equal(total.unconfirmed,1);
});

test('a past SLA window keeps self-resolution until the exact reopening, even after a later staff resolution',async t=>{
  const {api,db}=await setup(t);
  await prepare(api);
  const row=await open(api);
  const {ticket}=await answer(api,row,'resolved');
  const {ticket:again}=await api('requester',row.path+'/resolution',{action:'reopen',version:ticket.version});
  await api('agent',row.path+'/replies',{visibility:'public',body:'対応しました。'});
  const {ticket:now}=await api('agent',row.path);
  await api('agent',row.path,{version:now.version,status:'resolved',category:now.category,impact:1,urgency:1,
    groupId:'helpdesk',assigneeId:null,tags:''},'PATCH');
  const asOf=to=>api('agent','reports?from='+ticket.created_at+'&to='+to);
  const past=await asOf(ticket.resolved_at);
  assert.deepEqual(past.skipped,[]);
  assert.equal(past.sla.first_response.eligible,0);
  assert.equal(past.summary.resolved_in_period_count,1);
  assert.equal(past.counts.resolved,1);
  assert.equal(past.mttr.sample,1);
  for(const dim of [past.byGroup,past.byCategory,past.byAssignee]) assert.equal(dim[0].first_response.eligible,0);
  for(const time of [ticket.created_at,again.updated_at]) {
    const report=await asOf(time);
    assert.equal(report.counts.open,1);
    assert.equal(report.sla.first_response.eligible,1);
    assert.equal(report.mttr.sample,0);
  }
  const current=await api('agent','reports?from='+ticket.created_at);
  assert.equal(current.sla.first_response.eligible,1);
  assert.equal(current.mttr.sample,1);
  assert.equal(await db.prepare('SELECT first_response_waived FROM ticket_sla WHERE ticket_id=?').bind(row.id).first('first_response_waived'),0);
});
