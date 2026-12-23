import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { client, configure, incident, route, seedAssistShadow, settled } from '../local/assist-shadow-fixture.mjs';

const report='reports/shadow';
const mode='assist/mode';
const shadow={...incident,shadowVersion:2,autoReply:'local'};

test('shadow records exact decisions without disclosing suggestions, publishing, transferring or starting human SLA',async t=>{
  const app=await start();
  t.after(()=>app.mf.dispose());
  const {api,request,ids,citation}=await seedAssistShadow(app);
  const {db}=app;
  for (const who of ['agent','requester']) {
    for (const path of [report,mode]) assert.equal((await request(who,path)).status,403);
    assert.equal((await request(who,mode,{version:2,mode:'normal'},'PUT')).status,403);
  }
  for (const query of ['?page=0','?result=invalid']) assert.equal((await request('admin',report+query)).status,400);
  const data=await api('admin',report);
  assert.deepEqual(data.counts,{total:6,matched:2,replyMatched:1,different:2,uncited:1,waiting:1,skipped:0,failed:0});
  const rows=ids.map(id=>data.rows.find(row=>row.id===id));
  assert.deepEqual(rows.map(r=>[r.ai,r.human,r.result]),[
    ['answer','answer','matched'],['transfer','transfer','matched'],['answer','answer','uncited'],
    ['transfer','answer','different'],['hold','answer','different'],[null,null,'waiting'],
  ]);
  assert.equal(rows[0].articleId,citation.articleId);
  assert.equal(rows[1].team,rows[1].assigned);
  assert.ok(rows[1].team);
  assert.equal(rows[5].provider,null);
  assert.equal(rows[5].articleId,null);
  assert.equal(rows[5].team,null);
  assert.ok(!JSON.stringify(data).includes(citation.body.split('\n')[0]));
  assert.equal((await api('admin',report+'?result=different')).rows.length,2);
  assert.equal((await api('admin',report+'?page=2')).rows.length,0);
  assert.equal(await db.prepare("SELECT 1 FROM replies WHERE author_id='surf-assist'").first(),null);
  assert.equal(await db.prepare('SELECT 1 FROM assist_escalations').first(),null);
  const id=ids[5], path='tickets/'+id;
  const job=await settled(db,id);
  assert.equal(job.reply,'shadow_answer');
  assert.deepEqual(await db.prepare(`SELECT t.version,t.group_id,t.status,s.first_response_at FROM tickets t
    JOIN ticket_sla s ON s.ticket_id=t.id WHERE t.id=?`).bind(id).first(),
    {version:1,group_id:'helpdesk',status:'open',first_response_at:null});
  assert.equal((await api('agent',path+'/assist')).status,'ineligible');
  assert.equal((await request('agent',path+'/assist',{provider:'local'})).status,409);
  assert.equal((await request('agent',path+'/replies',{...citation,assistId:job.id})).status,409);
  await api('agent',path+'/replies',{visibility:'private',body:'社内メモ'});
  await api('requester',path+'/replies',{visibility:'public',body:'追記です。'});
  assert.equal((await api('admin',report)).counts.waiting,1);
  await api('agent',path+'/replies',citation);
  await api('admin',path+'/replies',{visibility:'public',body:'追ってご連絡します。'});
  assert.equal((await api('admin',report)).counts.matched,3);
  assert.ok(await db.prepare('SELECT first_response_at FROM ticket_sla WHERE ticket_id=?').bind(id).first('first_response_at'));
});

test('mode changes require the current version, persist once and never turn observation consent into live consent',async t=>{
  const app=await start();
  t.after(()=>app.mf.dispose());
  const {api,request}=await client(app);
  const change=(version,modeName,key)=>api('admin',mode,{version,mode:modeName},'PUT',key);
  assert.equal((await api('admin',mode)).mode,'normal');
  const citation=await configure(api);
  assert.deepEqual((await api('requester','assist/providers')).shadow,{version:2,reply:'local',routing:'local'});
  assert.equal((await request('requester','tickets',{...incident,autoReply:'local'})).status,409);
  const {targetId:first}=await api('requester','tickets',shadow);
  await settled(app.db,first);
  const key=crypto.randomUUID();
  assert.equal((await change(2,'paused',key)).version,3);
  assert.equal((await change(2,'paused',key)).version,3);
  assert.equal((await request('admin',mode,{version:2,mode:'normal'},'PUT')).status,409);
  assert.equal((await request('requester','tickets',shadow)).status,409);
  const {targetId:paused}=await api('requester','tickets',route);
  assert.equal((await settled(app.db,paused)).routing,null);
  assert.equal((await change(3,'normal')).version,4);
  assert.equal((await request('requester','tickets',shadow)).status,409);
  assert.equal((await api('agent','tickets/'+first+'/assist')).suggestion,null);
  const {targetId:live}=await api('requester','tickets',{...incident,autoReply:'local'});
  await settled(app.db,live);
  assert.equal((await api('requester','tickets/'+live)).replies[0].citation.articleId,citation.articleId);
  assert.equal((await api('admin',report)).counts.total,1);
  assert.equal(await app.db.prepare("SELECT count(*) n FROM operations WHERE action='automation.assist.mode'").first('n'),3);
});

test('external shadow requires separate consent, counts calls, and discards late results across mode changes', {timeout:30000},async t=>{
  let calls=0,fail=false,block;
  const app=await start({assist:{enabled:true,openai:'test-only'},outboundService:async request=>{
    const args=await request.json();
    const {articles,groups}=JSON.parse(args.messages[1].content);
    calls++;
    if (fail) return new Response(null,{status:503});
    if (block) {block.started.resolve();await block.release.promise;}
    const abstain=calls===4;
    const advice={action:abstain?'clarify':groups.length?'escalate':'answer',
      articleId:abstain?null:articles[0]?.id??null,groupId:groups[0]?.id??null,
      draft:'Unsent draft',reason:'Unpublished reason'};
    return Response.json({model:args.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(advice)}}]});
  }});
  t.after(()=>app.mf.dispose());
  const {api}=await client(app);
  const citation=await configure(api,'openai');
  const consent={autoReply:'openai',autoEscalation:'openai',shadowVersion:2};
  const create=async body=>(await api('requester','tickets',body)).targetId;
  await settled(app.db,await create({...incident,shadowVersion:2,externalAssist:['openai']}));
  assert.equal(calls,0);
  const id=await create({...incident,...consent});
  assert.equal((await settled(app.db,id)).reply,'shadow_answer');
  assert.equal(calls,1);
  await api('agent','tickets/'+id+'/replies',citation);
  const row=(await api('admin',report+'?result=matched')).rows[0];
  assert.equal(row.provider,'openai');
  const transfer=await create({...route,...consent});
  assert.equal((await settled(app.db,transfer)).routing,'shadow_transfer');
  assert.equal((await api('requester','tickets/'+transfer)).ticket.group_id,'helpdesk');
  assert.equal(calls,2);
  fail=true;
  await settled(app.db,await create({...incident,...consent}));
  assert.equal((await api('admin',report)).counts.failed,1);
  fail=false;
  for (const sample of [incident,route]) {
    block={started:Promise.withResolvers(),release:Promise.withResolvers()};
    const pending=await create({...sample,...consent});
    await block.started.promise;
    try {
      await api('agent','tickets/'+pending+'/replies',citation);
    } finally {block.release.resolve();}
    const job=await settled(app.db,pending);
    assert.equal(sample===incident?job.reply:job.routing,'changed');
    assert.equal((await api('requester','tickets/'+pending)).replies.length,1);
  }
  for (const [version,body] of [[2,{...incident,...consent}],[3,{...incident,autoReply:'openai'}]]) {
    block={started:Promise.withResolvers(),release:Promise.withResolvers()};
    const pending=await create(body);
    await block.started.promise;
    try {
      await api('admin',mode,{version,mode:version===2?'normal':'shadow'},'PUT');
      if (version===3) await api('admin',mode,{version:4,mode:'normal'},'PUT');
    } finally {block.release.resolve();}
    assert.equal((await settled(app.db,pending)).reply,'changed');
    assert.equal((await api('requester','tickets/'+pending)).replies.length,0);
  }
  assert.equal((await api('admin',report)).counts.skipped,4);
  assert.equal(calls,7);
});

test('a different revision or destination is a mismatch even when the action is the same',async t=>{
  const app=await start();
  t.after(()=>app.mf.dispose());
  const {api}=await client(app);
  const citation=await configure(api);
  const {targetId:id}=await api('requester','tickets',shadow);
  assert.equal((await settled(app.db,id)).reply,'shadow_answer');
  await api('admin','articles/'+citation.articleId,{title:'TypeScript の TS2307 を解決する',version:1,
    body:citation.body+'\n依存関係も確認します。',category:'IT/開発',publication:'publish',visibility:'company'},'PATCH');
  await api('agent','tickets/'+id+'/replies',{...citation,articleVersion:2});
  await app.db.prepare("INSERT INTO support_groups(id,name) VALUES ('apps','アプリ開発')").run();
  const {targetId:other}=await api('requester','tickets',{...route,shadowVersion:2});
  assert.equal((await settled(app.db,other)).routing,'shadow_transfer');
  await api('admin','tickets/'+other,{version:1,status:'open',category:'other',impact:1,urgency:1,
    groupId:'apps',assigneeId:null,tags:''},'PATCH');
  const {rows}=await api('admin',report+'?result=different');
  assert.equal(rows.length,2);
  const answer=rows.find(row=>row.id===id);
  assert.equal(answer.revision,1);
  assert.equal(answer.citedVersion,2);
  const moved=rows.find(row=>row.id===other);
  assert.notEqual(moved.team,moved.assigned);
});

test('an unresolved live reply cannot transfer after switching to shadow, even after resuming',async t=>{
  const app=await start();
  t.after(()=>app.mf.dispose());
  const {api}=await client(app);
  await configure(api);
  await api('admin','assist/escalation',{version:2,provider:'local',followUp:true,
    routes:[{groupId:'platform',keywords:['TypeScript']}]},'PUT');
  await api('admin',mode,{version:2,mode:'normal'},'PUT');
  const {targetId:id}=await api('requester','tickets',{...incident,autoReply:'local'});
  await settled(app.db,id);
  const path='tickets/'+id;
  const {ticket,replies}=await api('requester',path);
  await api('admin',mode,{version:3,mode:'shadow'},'PUT');
  await api('admin',mode,{version:4,mode:'normal'},'PUT');
  const result=await api('requester',path+'/assist/outcome',{version:ticket.version,replyId:replies[0].id,outcome:'unresolved'});
  assert.equal(result.ticket.assist_followup.handling,'helpdesk');
  assert.equal(result.ticket.group_id,'helpdesk');
  assert.equal((await api('admin',report)).counts.total,0);
});
