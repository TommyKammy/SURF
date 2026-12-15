import assert from 'node:assert/strict';
import {test} from 'node:test';
import {start} from '../local/runtime.mjs';
import {client} from '../local/assist-shadow-fixture.mjs';
import {inquiry,setupReplySafety} from '../local/policy-reply-fixture.mjs';
import {openCase} from '../local/assist-regulations-fixture.mjs';
import {open,publish,camera} from '../local/policy-auto-fixture.mjs';
import {prepare,answer,input} from '../local/policy-followup-fixture.mjs';

async function setup(t) {
  let calls=0;
  const app=await start({assist:{enabled:true,openai:'mock-only'},
    outboundService:()=>{calls++;return new Response(null,{status:403});}});
  t.after(async()=>{await app.mf.dispose();assert.equal(calls,0);});
  return app;
}

test('a policy stop invalidates old and new staff drafts even without automatic reply consent',async t=>{
  const app=await setup(t);
  const {api,request,change}=await setupReplySafety(app);
  const fields={...inquiry,externalAssist:['openai']};
  const old=await openCase(api,fields);
  const {article,id,draft}=old.suggestion;
  assert.match(draft,/7日間/);
  await change();
  const fresh=await openCase(api,fields);
  for(const {path} of [old,fresh]) {
    const result=await api('agent',path+'/assist');
    assert.equal(result.suggestion,null);
    assert.deepEqual(result.availableProviders,[]);
    assert.equal((await request('agent',path+'/assist',{provider:'openai'})).status,403);
  }
  assert.equal((await request('agent',old.path+'/replies',{visibility:'public',body:draft,
    articleId:article.id,articleVersion:article.version,assistId:id})).status,409);
  assert.deepEqual((await api('requester',old.path)).replies,[]);
});

test('a stopped article drops out of the knowledge preview and a cached external request is rejected',async t=>{
  const app=await setup(t);
  const {api,request,change,open:ask}=await setupReplySafety(app);
  const row=await ask({knowledgeAssist:['openai']});
  await answer(api,row,'unresolved');
  await api('agent',row.path+'/replies',{visibility:'public',body:'貸出用の端末については窓口で確認してください。'});
  const {ticket}=await api('agent',row.path);
  await api('agent',row.path,{version:ticket.version,status:'resolved',category:ticket.category,
    groupId:'helpdesk',assigneeId:null,tags:'',impact:1,urgency:1},'PATCH');
  const url=row.path+'/assist/knowledge';
  const {candidate}=await api('agent',url);
  assert.match(candidate.article.body,/7日間/);
  await change();
  assert.equal((await api('agent',url)).candidate.article,null);
  const {version,replyId,preview}=candidate;
  assert.equal((await request('agent',url,{version,replyId,preview,mode:'improve',
    provider:'openai',externalConsent:true})).status,409);
});

async function deskOnly(app,api,request,row) {
  const current=(await api('requester',row.path)).ticket;
  assert.equal(current.assist_followup.canRespond,true);
  assert.equal(current.assist_followup.canResolve,false);
  assert.equal((await request('requester',row.path+'/assist/outcome',input(row,'resolved'))).status,409);
  const {ticket}=await answer(api,row,'unresolved');
  assert.equal(ticket.status,'open');
  assert.equal(ticket.assist_followup.handling,'helpdesk');
  assert.equal(ticket.group_id,'helpdesk');
  assert.deepEqual(await app.db.prepare('SELECT first_response_at,first_response_waived FROM ticket_sla WHERE ticket_id=?')
    .bind(ticket.id).first(),{first_response_at:null,first_response_waived:0});
}

test('stopped or newly contested articles no longer waive SLA or transfer a request',async t=>{
  const app=await setup(t);
  const {api,request,change,open:ask}=await setupReplySafety(app);
  await api('admin','assist/escalation',{version:1,provider:'local',followUp:true,
    routes:[{groupId:'platform',keywords:['TravelDesk','PaperDesk']}]},'PUT');
  const travel=await ask();
  const paper=await ask({title:'PaperDesk PD405'});
  await change();
  await deskOnly(app,api,request,travel);
  await api('admin','articles',{title:'PaperDesk PD405',body:'新しい窓口にお問い合わせください。',
    visibility:'company',publication:'publish',category:'IT/印刷'});
  await deskOnly(app,api,request,paper);
  assert.equal((await api('admin','reports/assist')).total.selfResolved,0);
});

test('follow-up rechecks other policies and new knowledge while allowing unrelated publication',async t=>{
  const app=await setup(t);
  const {api,request}=await client(app);
  await prepare(api);
  const ok=await open(api),a=await open(api),b=await open(api);
  const article=async title=>api('admin','articles',{title,body:'総務課にご相談ください。',
    visibility:'company',publication:'publish',category:'IT/機材'});
  await article('研修ホールの座席');
  assert.equal((await answer(api,ok,'resolved')).ticket.status,'resolved');
  const {targetId}=await article('ビデオカメラの返納場所');
  await deskOnly(app,api,request,a);
  await api('admin','articles/'+targetId,{version:1,title:'ビデオカメラの返納場所',body:'総務課にご相談ください。',
    visibility:'company',publication:'unpublish',category:'IT/機材'},'PATCH');
  assert.equal((await api('requester',b.path)).ticket.assist_followup.canResolve,true);
  await publish(api,camera.replaceAll('返納場所','返却場所').replace('映像室','放送室'),{code:'ALT',reply:false});
  await deskOnly(app,api,request,b);
});
