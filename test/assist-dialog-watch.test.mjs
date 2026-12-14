import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { limitedDialogue, seedDialogueWatch } from '../local/assist-dialog-watch.mjs';
import { dialogueClient, vague } from '../local/assist-dialog-fixture.mjs';
import { client, configure, incident, settled } from '../local/assist-shadow-fixture.mjs';
import { simulated, setupMonitor } from '../local/assist-monitor-fixture.mjs';
import { evaluate } from '../local/assist-quality-run.mjs';
import { comparison } from '../local/assist-dialog-comparison.mjs';
import { dialogueScores } from '../local/assist-dialog-suite.mjs';

async function worker(t,options={}) {
  const app=await start(options);
  t.after(()=>app.mf.dispose());
  return app;
}

test('dialogue-only failure rate stops the live scope while the combined rate is below threshold',async t=>{
  const app=await worker(t);
  const {api,request,report}=await seedDialogueWatch(app);
  const data=await report();
  assert.equal(data.mode,'shadow');
  assert.equal(data.stops.length,1);
  const [stop]=data.stops;
  assert.deepEqual([stop.dialogue,stop.affected,stop.denominator,stop.reason],[1,2,5,'unresolved']);
  assert.equal(data.stats.find(r=>r.action==='answer').responded,6);
  assert.equal(data.byDialogue.find(r=>r.action==='answer').responded,5);
  assert.deepEqual(data.dialogue,{started:8,questions:11,waiting:0,desk:1,transferred:1,wrong:0,
    answered:6,responded:5,resolved:3,reopened:0});
  assert.equal((await request('admin','assist/mode',{version:5,mode:'normal'},'PUT')).status,409);
  assert.equal((await request('agent','reports/monitor')).status,403);
  assert.equal((await request('requester','reports/monitor')).status,403);
  assert.equal((await api('requester','assist/providers')).dialogue,undefined);
  assert.ok(!JSON.stringify(data).includes('ジョブを再実行'));
});

test('legacy and out-of-scope approvals cannot start a dialogue, transfer grants cannot request questions',async t=>{
  const app=await worker(t);
  const {api,request,answer,transfer,report}=await setupMonitor(app);
  const create=async (version,extra={})=>{
    const {targetId:id}=await api('requester','tickets',{...vague,autoReply:'local',limitedVersion:version,...extra});
    await settled(app.db,id);
    assert.equal((await api('requester','tickets/'+id)).ticket.assist_dialog,undefined);
  };
  await create(4);
  const revoke=(version,caseId)=>api('admin','assist/scope',{version,caseId,operation:'revoke'},'PUT');
  await revoke(4,transfer);
  const grant=(version,caseId)=>({version,caseId,operation:'approve',dialogue:true});
  assert.equal((await request('admin','assist/scope',grant(5,transfer),'PUT')).status,400);
  await revoke(5,answer);
  const key=crypto.randomUUID();
  await api('admin','assist/scope',grant(6,answer),'PUT',key);
  assert.equal((await api('admin','assist/scope',grant(6,answer),'PUT',key)).replay,true);
  assert.equal((await request('admin','assist/scope',{version:6,caseId:answer,operation:'approve'},'PUT',key)).status,409);
  assert.equal((await api('requester','assist/providers')).dialogue,true);
  await create(7,{kind:'request'});
  await create(7,{category:'software'});
  await create(7,{dialogue:undefined});
  const {open,send}=dialogueClient(api,'local',7);
  const path=await open();
  assert.equal((await report()).dialogue.waiting,1);
  const result=await send(path,1,'BuildRunner',{action:'human'});
  assert.equal(result.ticket.group_id,'helpdesk');
  assert.equal((await report()).dialogue.transferred,0);
  const pending=await open();
  await revoke(7,answer);
  assert.equal((await request('requester',pending+'/assist/dialog',{version:1,step:1,answer:'TypeScript TS2307',action:'answer'})).status,409);
  assert.equal((await report()).dialogue.waiting,0);
});

test('an approved direct article cannot consume another article’s dialogue permission or send its answers',async t=>{
  let calls=0;
  const app=await worker(t,{...simulated,outboundService:req=>{calls++;return simulated.outboundService(req);}});
  const {api}=await client(app);
  const citation=await configure(api,'openai');
  const title='複合機の両面印刷';
  const body='印刷画面で両面印刷を選択してください。';
  const {targetId:other}=await api('admin','articles',{title,body,category:'IT',visibility:'company',publication:'publish'});
  await api('admin','assist/auto-reply',{version:2,provider:'openai',articles:[
    {id:citation.articleId,version:1,keyword:'TypeScript'},{id:other,version:1,keyword:'複合機'}]},'PUT');
  const example=async (sample,reply)=>{
    const {targetId:id}=await api('requester','tickets',{...sample,shadowVersion:2,autoReply:'openai'});
    await settled(app.db,id);
    await api('agent','tickets/'+id+'/replies',reply);
    return id;
  };
  const id=await example(incident,citation);
  const printer=await example({...incident,title,description:'片面から切り替える方法を教えてください。'},
    {...citation,articleId:other,body});
  await api('admin','assist/scope',{version:2,caseId:id,operation:'approve',dialogue:true},'PUT');
  await api('admin','assist/scope',{version:3,caseId:printer,operation:'approve'},'PUT');
  const {open,send}=dialogueClient(api,'openai',4);
  const path=await open({title:'設定を教えてください',description:'片面から切り替える方法を教えてください。'});
  const result=await send(path,1,title);
  assert.equal(result.ticket.assist_dialog.state,'human');
  assert.equal(result.replies.length,0);
  assert.equal(calls,2);
});

test('withdrawing the last approved publication expires the open question before another turn',async t=>{
  const app=await worker(t);
  const {api,request,open,report}=await limitedDialogue(app);
  const path=await open();
  const {articles}=await api('admin','assist/auto-reply');
  await api('admin','articles/'+articles[0].id,{version:1,publication:'publish',title:'TypeScript の新しい手順',
    body:'更新後の手順です。',visibility:'company',category:'IT'},'PATCH');
  assert.equal((await api('requester',path)).ticket.assist_dialog.state,'human');
  assert.equal((await api('requester','assist/providers')).dialogue,undefined);
  assert.equal((await request('requester',path+'/assist/dialog',
    {version:1,step:1,answer:'TypeScript',action:'answer'})).status,409);
  assert.equal((await report()).dialogue.waiting,0);
});

test('one confirmed misroute stops an active dialogue, and repeated confirmation is idempotent',async t=>{
  const app=await worker(t);
  const {api,request,open,send,report,reopen,respond,clarify}=await limitedDialogue(app);
  const resolved=await clarify();
  await respond(resolved,'resolved');
  await reopen(resolved);
  const pending=await open();
  const transfer=await send(await open(),1,'BuildRunner',{action:'human'});
  const key=crypto.randomUUID();
  const flag=()=>api('admin','assist/wrong-route',{ticketId:transfer.targetId,version:4},'PUT',key);
  await flag();
  assert.equal((await flag()).replay,true);
  const d=await report();
  assert.equal(d.stops.length,1);
  assert.equal(d.stops[0].reason,'wrong');
  assert.equal(d.dialogue.reopened,1);
  assert.equal(d.dialogue.resolved,0);
  assert.equal(d.dialogue.wrong,1);
  assert.equal(d.dialogue.waiting,0);
  assert.equal((await request('requester',pending+'/assist/dialog',{version:1,step:1,action:'answer',answer:'TypeScript'})).status,409);
});

test('synthetic comparison scores each question and only sends six approved samples per external model',async()=>{
  const baseline=(await evaluate('local',undefined,'direct')).summary;
  const runs=[await evaluate('local',undefined,'dialogue')];
  for (const provider of ['openai','opencode-go']) runs.push(await evaluate(provider,(_,body)=>simulated.outboundService({json:async()=>body}),'dialogue'));
  assert.equal(baseline.correct,11);
  for(const run of runs) {
    const s=run.summary;
    assert.deepEqual([s.correct,s.total,s.sessions,s.questions,s.average,s.unnecessary,s.missing],[18,18,14,21,1.5,0,0]);
    assert.deepEqual([s.resolved,s.responded,s.unanswered,s.wrongTransfers,s.wrongAnswers],[3,4,1,0,0]);
    assert.equal(s.calls,run.provider==='local'?0:6);
  }
  const raw={at:new Date().toISOString(),baseline,runs,live:true};
  assert.equal(comparison(raw).rows.length,4);
  runs[0].results[0].questions=['symptom','service'];
  runs[0].results[1].questions=[];
  const s=dialogueScores(runs[0].results);
  assert.deepEqual([s.unnecessary,s.missing],[1,1]);
  assert.throws(()=>comparison(raw));
});
