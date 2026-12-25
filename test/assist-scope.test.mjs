import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { seedImprovement } from '../local/assist-improvement-fixture.mjs';
import { client, configure, incident, route, seedAssistShadow, settled } from '../local/assist-shadow-fixture.mjs';

const report='reports/improvement';
const scope='assist/scope';
const grant=(version,caseId,operation='approve')=>({version,operation,caseId});
async function create(app,api,body) {
  const {targetId:id}=await api('requester','tickets',body);
  const job=await settled(app.db,id);
  const {ticket,replies}=await api('requester','tickets/'+id);
  return {id,job,ticket,replies};
}

test('shadow analytics isolate gaps from safety and uncited cases, pin intake category, and protect waiting cases',async t=>{
  const app=await start();
  t.after(()=>app.mf.dispose());
  const {api,request,ids,citation}=await seedImprovement(app);
  const data=await api('admin',report);
  assert.deepEqual(data.categories,[
    {category:'device',matched:0,different:2,uncited:0},
    {category:'other',matched:2,different:2,uncited:1},
    {category:'software',matched:1,different:2,uncited:0},
  ]);
  assert.equal(data.articles.length,1);
  assert.equal(data.articles[0].id,citation.articleId);
  assert.equal(data.articles[0].matched,2);
  assert.equal(data.articles[0].uncited,1);
  assert.equal(data.candidates.length,3);
  assert.deepEqual(Object.fromEntries(data.reasons.map(r=>[r.reason,r.count])),
    {safety:1,action:1,missed:1,deferred:1,gap:2});
  for (const hidden of [incident.description,ids[5],citation.body.split('\n')[0]]) assert.ok(!JSON.stringify(data).includes(hidden));
  const gaps=await api('admin','reports/shadow?reason=gap');
  assert.equal(gaps.counts.total,2);
  assert.ok(gaps.rows.every(r=>r.reason==='gap' && r.ai==='hold' && r.human==='answer'));
  assert.equal((await request('admin','reports/shadow?reason=bogus')).status,400);
  const path='tickets/'+ids[6];
  const {ticket}=await api('admin',path);
  await api('admin',path,{version:ticket.version,status:'open',category:'software',impact:1,urgency:1,
    groupId:'helpdesk',assigneeId:null,tags:''},'PATCH');
  assert.deepEqual((await api('admin',report)).categories,data.categories);
  for (const who of ['requester','agent']) {
    assert.equal((await request(who,report)).status,403);
    assert.equal((await request(who,scope,grant(2,ids[0]),'PUT')).status,403);
  }
  for (const id of [ids[5],ids[2],ids[3],ids[4],crypto.randomUUID()]) {
    assert.equal((await request('admin',scope,grant(2,id),'PUT')).status,409);
  }
  assert.equal((await request('admin',scope,{...grant(2,ids[0]),target:'platform'},'PUT')).status,400);
  assert.equal((await api('admin',report)).mode,'shadow');
});

test('approval limits actual actions by type, category and operation, rejects stale consent, supports revocation and replay',async t=>{
  const app=await start();
  t.after(()=>app.mf.dispose());
  const {api,request,ids,citation}=await seedAssistShadow(app);
  const key=crypto.randomUUID();
  const edit=(...args)=>api('admin',scope,grant(...args),'PUT');
  const check=async (body,version,reply='local')=>create(app,api,{...body,limitedVersion:version,autoReply:reply});
  assert.equal((await api('admin',scope,grant(2,ids[0]),'PUT',key)).replay,false);
  assert.equal((await api('admin',scope,grant(2,ids[0]),'PUT',key)).replay,true);
  assert.equal((await request('admin',scope,grant(2,ids[1]),'PUT',key)).status,409);
  assert.equal((await request('admin',scope,grant(3,ids[0]),'PUT')).status,409);
  assert.equal((await request('admin',scope,grant(2,ids[1]),'PUT')).status,409);
  assert.equal((await api('admin','assist/mode')).mode,'limited');
  assert.deepEqual(await api('requester','assist/providers'),{providers:[],policyProviders:[],knowledgeProviders:[],limitedVersion:3,autoProvider:null,autoReplyProvider:'local'});
  for (const invalid of [{shadowVersion:2},{limitedVersion:2},{},{limitedVersion:3,shadowVersion:2}]) {
    const res=await request('requester','tickets',{...incident,autoReply:'local',...invalid});
    assert.equal(res.status,invalid.limitedVersion && invalid.shadowVersion?400:409);
  }
  for (const body of [{...incident,kind:'request'},{...incident,category:'software'},route]) {
    const result=await check(body,3);
    assert.equal(result.replies.length,0);
    assert.equal(result.ticket.group_id,'helpdesk');
  }
  assert.equal((await create(app,api,{...incident,limitedVersion:3})).replies.length,0);
  const allowed=await check(incident,3);
  assert.equal(allowed.replies[0].citation.articleId,citation.articleId);
  assert.equal(await app.db.prepare('SELECT first_response_at FROM ticket_sla WHERE ticket_id=?').bind(allowed.id).first('first_response_at'),null);
  await edit(3,ids[1]);
  assert.equal((await api('admin',report)).grants.length,2);
  assert.equal((await check(route,4)).ticket.group_id,'platform');
  assert.equal((await check({...route,kind:'request'},4)).ticket.group_id,'helpdesk');
  assert.equal((await create(app,api,route)).ticket.group_id,'helpdesk');
  await edit(4,ids[0],'revoke');
  assert.equal((await check(incident,5)).replies.length,0);
  assert.equal((await check(route,5)).ticket.group_id,'platform');
  await edit(5,ids[1],'revoke');
  assert.equal((await api('admin',report)).mode,'shadow');
  assert.equal((await request('requester','tickets',{...incident,autoReply:'local',limitedVersion:5})).status,409);
  assert.equal(await app.db.prepare("SELECT count(*) n FROM operations WHERE action='automation.assist.scope'").first('n'),4);
  assert.equal((await api('admin','reports/shadow')).counts.total,6);
});

test('parallel approvals serialize and a new policy invalidates an old grant even with identical keywords',async t=>{
  const app=await start();
  t.after(()=>app.mf.dispose());
  const {api,request,ids,citation}=await seedAssistShadow(app);
  const responses=await Promise.all(ids.slice(0,2).map(id=>request('admin',scope,grant(2,id),'PUT')));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  await api('admin',scope,grant(3,ids[responses[0].ok?1:0]),'PUT');
  await api('admin','assist/auto-reply',{version:2,provider:'local',
    articles:[{id:citation.articleId,version:1,keyword:'TypeScript'}]},'PUT');
  await api('admin','assist/escalation',{version:2,provider:'local',
    routes:[{groupId:'platform',keywords:['BuildRunner']}],followUp:true},'PUT');
  const data=await api('admin',report);
  assert.equal(data.candidates.length,0);
  assert.ok(data.grants.every(g=>!g.active));
  for (const sample of [incident,route]) {
    const result=await create(app,api,{...sample,limitedVersion:4,autoReply:'local'});
    assert.equal(result.replies.length,0);
    assert.equal(result.ticket.group_id,'helpdesk');
  }
  await api('admin',scope,grant(4,ids[0],'revoke'),'PUT');
  assert.equal((await request('admin',scope,grant(5,ids[0]),'PUT')).status,409);
  await api('admin','assist/mode',{version:5,mode:'paused'},'PUT');
  assert.equal((await api('admin',report)).grants.length,0);
});

test('unapproved articles never reach the provider and revocation cancels an in-flight reply', {timeout:30000},async t=>{
  let calls=0;
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const app=await start({assist:{enabled:true,openai:'test-only'},outboundService:async request=>{
    const args=await request.json();
    const input=JSON.parse(args.messages[1].content);
    calls++;
    if (calls===2) {started.resolve();await release.promise;}
    const advice={action:'answer',articleId:input.articles[0]?.id,groupId:null,draft:'test',reason:'test'};
    return Response.json({model:args.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(advice)}}]});
  }});
  t.after(()=>app.mf.dispose());
  const {api}=await client(app);
  const citation=await configure(api,'openai');
  const {targetId:other}=await api('admin','articles',{title:'複合機で両面印刷するには',category:'IT/印刷',visibility:'company',
    publication:'publish',body:'印刷画面で両面印刷を選択してください。'});
  await api('admin','assist/auto-reply',{version:2,provider:'openai',articles:[
    {id:citation.articleId,version:1,keyword:'TypeScript'},{id:other,version:1,keyword:'複合機'}]},'PUT');
  const printer={...incident,title:'複合機の両面印刷',description:'片面印刷から切り替える方法を教えてください。',autoReply:'openai'};
  const control=await create(app,api,{...printer,shadowVersion:2});
  assert.equal(control.job.reply,'shadow_answer');
  calls=0;
  const first=await create(app,api,{...incident,shadowVersion:2,autoReply:'openai'});
  await api('agent','tickets/'+first.id+'/replies',citation);
  await api('admin',scope,grant(2,first.id),'PUT');
  assert.equal((await create(app,api,{...printer,limitedVersion:3})).replies.length,0);
  assert.equal(calls,1);
  const {targetId:id}=await api('requester','tickets',{...incident,autoReply:'openai',limitedVersion:3});
  await started.promise;
  try {await api('admin',scope,grant(3,first.id,'revoke'),'PUT');} finally {release.resolve();}
  await settled(app.db,id);
  assert.equal((await api('requester','tickets/'+id)).replies.length,0);
  assert.equal(calls,2);
});

test('a team approval does not enable another route under that policy or automatic follow-up transfers',async t=>{
  const app=await start();
  t.after(()=>app.mf.dispose());
  const {api}=await client(app);
  const citation=await configure(api);
  await app.db.batch([
    app.db.prepare("INSERT INTO support_groups(id,name) VALUES ('apps','アプリ開発')"),
    app.db.prepare("INSERT INTO memberships(user_id,group_id) VALUES ('agent','apps')"),
  ]);
  await api('admin','assist/escalation',{version:2,provider:'local',followUp:true,routes:[
    {groupId:'platform',keywords:['BuildRunner','TypeScript']},{groupId:'apps',keywords:['ExpensePortal']},
  ]},'PUT');
  const other={...route,title:'ExpensePortal の処理が止まります'};
  const example=await create(app,api,{...route,shadowVersion:2});
  const control=await create(app,api,{...other,shadowVersion:2});
  assert.equal(control.job.routing,'shadow_transfer');
  await api('admin','tickets/'+example.id,{version:1,status:'open',category:'other',impact:1,urgency:1,
    groupId:'platform',assigneeId:null,tags:''},'PATCH');
  const first=await create(app,api,{...incident,autoReply:'local',shadowVersion:2});
  await api('agent','tickets/'+first.id+'/replies',citation);
  await api('admin',scope,grant(2,example.id),'PUT');
  await api('admin',scope,grant(3,first.id),'PUT');
  assert.equal((await create(app,api,{...route,limitedVersion:4})).ticket.group_id,'platform');
  assert.equal((await create(app,api,{...other,limitedVersion:4})).ticket.group_id,'helpdesk');
  const live=await create(app,api,{...incident,autoReply:'local',limitedVersion:4});
  const unresolved=await api('requester','tickets/'+live.id+'/assist/outcome',
    {version:live.ticket.version,replyId:live.replies[0].id,outcome:'unresolved'});
  assert.equal(unresolved.ticket.assist_followup.handling,'helpdesk');
});
