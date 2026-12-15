import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { setupDialogue,vague } from '../local/assist-dialog-fixture.mjs';
import { incident,settled } from '../local/assist-shadow-fixture.mjs';
import { simulated } from '../local/assist-monitor-fixture.mjs';

async function worker(t,provider='local',options={}) {
  const app=await start(options);
  t.after(()=>app.mf.dispose());
  return {...await setupDialogue(app,provider),db:app.db};
}

test('two clarifications select one approved version, preserve SLA and route unresolved using the dialogue',async t=>{
  const {api,open,send,db}=await worker(t);
  const path=await open();
  assert.equal((await api('requester',path)).ticket.assist_dialog.question,'service');
  const first=await send(path,1,'TypeScript');
  assert.equal(first.ticket.assist_dialog.question,'symptom');
  assert.equal(first.replies.length,0);
  const key=crypto.randomUUID();
  const result=await send(path,2,'TS2307',{},key);
  assert.equal(result.ticket.assist_dialog.state,'answered');
  assert.equal(result.replies.length,1);
  assert.match(result.replies[0].body,/npm ci/);
  assert.equal(result.ticket.assist_followup.canRespond,true);
  assert.equal((await send(path,2,'TS2307',{},key)).replay,true);
  const final=await api('requester',path+'/assist/outcome',{version:2,replyId:result.replies[0].id,outcome:'unresolved'});
  assert.equal(final.ticket.group_id,'platform');
  const staff=await api('admin',path);
  assert.deepEqual(staff.ticket.assist_dialog.turns.map(x=>x.answer),['TypeScript','TS2307']);
  assert.equal((await db.prepare('SELECT first_response_at FROM ticket_sla WHERE ticket_id=?').bind(final.ticket.id).first()).first_response_at,null);
});

test('no implicit enrollment, no shadow consent, direct answers skip questions and account cases stay human',async t=>{
  const {api,request,db}=await worker(t);
  const {dialogue,...plain}=vague;
  assert.equal((await request('requester','tickets',vague)).status,400);
  for(const data of [plain,{...vague,category:'account'},{...vague,impact:3,urgency:3},{...incident,dialogue:true}]){
    const {targetId:id}=await api('requester','tickets',{...data,autoReply:'local'});
    await settled(db,id);
    const record=await api('requester','tickets/'+id);
    assert.equal(record.ticket.assist_dialog,undefined);
    assert.equal(record.replies.length,data.title===incident.title?1:0);
  }
  await api('admin','assist/mode',{version:1,mode:'shadow'},'PUT');
  assert.equal((await request('requester','tickets',{...vague,autoReply:'local',shadowVersion:2})).status,400);
});

test('a single turn wins, stale, expired and staff-interrupted dialogues reject further submissions',async t=>{
  const {api,request,open,db}=await worker(t);
  const path=await open();
  const post=(path,role='requester',step=1)=>request(role,path+'/assist/dialog',{version:1,step,action:'answer',answer:'TypeScript'});
  assert.equal((await post(path,'agent')).status,403);
  assert.deepEqual((await Promise.all([post(path),post(path)])).map(r=>r.status).sort(),[200,409]);
  await api('agent',path+'/replies',{body:'staff only',visibility:'private'});
  const after=await api('requester',path);
  assert.equal(after.ticket.assist_dialog.state,'human');
  assert.ok(!JSON.stringify(after).includes('staff only'));
  assert.equal((await post(path,'requester',2)).status,409);
  const expired=await open();
  await db.prepare("UPDATE assist_dialogs SET started_at='2000-01-01T00:00:00Z' WHERE ticket_id=?").bind(expired.slice(8)).run();
  assert.equal((await post(expired)).status,409);
  const paused=await open();
  await api('admin','assist/mode',{version:1,mode:'paused'},'PUT');
  assert.equal((await post(paused)).status,409);
  assert.equal((await api('requester',paused)).ticket.assist_dialog.state,'human');
});

test('attempts transfer by an eligible route, ambiguity stops after two questions, sensitive replies are withheld',async t=>{
  const {api,send,open,db}=await worker(t);
  const path=await open({kind:'request'});
  const moved=await send(path,1,'BuildRunner',{tried:'ジョブの再実行'});
  assert.equal(moved.ticket.group_id,'platform');
  assert.equal(moved.ticket.status,'open');
  assert.equal(moved.replies.length,0);
  assert.equal((await api('admin',path)).ticket.assist_dialog.turns[0].tried,'ジョブの再実行');
  const unclear=await open();
  await send(unclear,1,'SampleTool');
  const abstain=await send(unclear,2,'原因不明');
  assert.equal(abstain.ticket.group_id,'helpdesk');
  assert.equal(abstain.ticket.assist_dialog.reason,'uncertain');
  const secret=await open();
  const restricted=await send(secret,1,'TypeScript TS2307 password: synthetic-only');
  assert.equal(restricted.ticket.assist_dialog.reason,'restricted');
  assert.equal(restricted.ticket.group_id,'helpdesk');
  assert.equal(restricted.replies.length,0);
  const row=await db.prepare('SELECT answer,tried,detail FROM assist_dialog_turns JOIN operations USING(event_id) WHERE ticket_id=?').bind(secret.slice(8)).first();
  assert.equal(row.answer,'');
  assert.ok(!JSON.stringify(row).includes('synthetic-only'));
});

for (const provider of ['openai','opencode-go']) test(provider+' only confirms a complete citation once, with clarification context',async t=>{
  const calls=[];
  const {open,send}=await worker(t,provider,{...simulated,outboundService:async req=>{
    calls.push(JSON.parse((await req.clone().json()).messages[1].content));
    return simulated.outboundService(req);
  }});
  const path=await open();
  await send(path,1,'TypeScript');
  assert.equal(calls.length,0);
  const result=await send(path,2,'TS2307');
  assert.equal(calls.length,1);
  assert.match(calls[0].description,/TypeScript[\s\S]*TS2307/);
  assert.equal(result.ticket.assist_dialog.state,'answered');
  assert.match(result.replies[0].body,/npm ci/);
  const other=await open();
  await send(other,1,'TypeScript TS2307',{tried:'npm ci'});
  assert.equal(calls.length,1);
});

test('a staff reply while the simulated provider is checking blocks publication',async t=>{
  let intervene;
  const {api,open,send}=await worker(t,'openai',{...simulated,outboundService:async req=>{
    await intervene();
    return simulated.outboundService(req);
  }});
  const path=await open({title:'TypeScript で困っています'});
  intervene=()=>api('agent',path+'/replies',{body:'確認中です。',visibility:'public'});
  const result=await send(path,1,'TS2307');
  assert.equal(result.ticket.assist_dialog.state,'human');
  assert.deepEqual(result.replies.map(r=>r.body),['確認中です。']);
});

test('a replacement publication cannot inherit approval, and a revised policy cancels old turns',async t=>{
  const {api,send,open,id,request}=await worker(t);
  const path=await open({title:'TypeScript が動きません'});
  const stale=await open();
  await api('admin','articles/'+id,{version:1,publication:'publish',title:'TypeScript の初回ビルドで TS2307 が出る場合',
    body:'変更後の手順です。',visibility:'company',category:'IT'},'PATCH');
  const result=await send(path,1,'TS2307');
  assert.equal(result.replies.length,0);
  assert.equal(result.ticket.assist_dialog.state,'human');
  assert.equal(result.ticket.assist_dialog.turns.length,1);
  await api('admin','assist/auto-reply',{version:2,provider:'off',articles:[]},'PUT');
  assert.equal((await request('requester',stale+'/assist/dialog',
    {version:1,action:'answer',step:1,answer:'TypeScript TS2307'})).status,409);
});

test('only the ticket owner can submit, and access to the summary follows the receiving team',async t=>{
  const app=await start();
  t.after(()=>app.mf.dispose());
  const {open,send,request}=await setupDialogue(app);
  const path=await open();
  await app.db.prepare("INSERT INTO users(id,issuer,subject,name,role) VALUES ('other','urn:surf:local','other','別の依頼者','requester')").run();
  const login=await request('other','local/login',{persona:'other'});
  const origin=app.url.origin;
  const headers={origin,cookie:login.headers.get('set-cookie').split(';')[0],'content-type':'application/json','idempotency-key':crypto.randomUUID()};
  const url=origin+'/api/v1/'+path;
  assert.equal((await fetch(url,{headers})).status,404);
  assert.equal((await fetch(url+'/assist/dialog',{method:'POST',headers,body:JSON.stringify(
    {version:1,step:1,action:'answer',answer:'TypeScript'})})).status,404);
  assert.equal((await request('agent',path)).status,200);
  await send(path,1,'BuildRunner',{action:'human'});
  assert.equal((await request('agent',path)).status,404);
});

test('a dialogue left at the desk notifies staff without repeating assignment notices or echoing input',async t=>{
  const {api,open,send,db}=await worker(t);
  const path=await open(),key=crypto.randomUUID();
  const ask=()=>send(path,1,'非公開の補足',{action:'human'},key);
  const {ticket,replies}=await ask();
  assert.equal((await ask()).replay,true);
  assert.equal(ticket.group_id,'helpdesk');
  assert.deepEqual(replies,[]);
  const moved=await send(await open(),1,'BuildRunner',{action:'human'});
  assert.equal(moved.ticket.group_id,'platform');
  await send(await open(),1,'TypeScript');
  await api('admin','deliveries/process',{limit:100});
  const {results}=await db.prepare(`SELECT e.aggregate_id,e.payload,m.recipient_user_id,m.subject,m.body
    FROM delivery_events e JOIN delivery_messages m ON m.event_id=e.id
    WHERE json_extract(e.payload,'$.assistState')='human' AND m.channel='email'`).all();
  assert.deepEqual(results.filter(m=>m.recipient_user_id==='agent').map(m=>m.aggregate_id),[ticket.id]);
  assert.ok(results.every(m=>m.aggregate_id===ticket.id && m.recipient_user_id!=='requester'));
  assert.doesNotMatch(JSON.stringify(results),/非公開の補足|BuildRunner|作業中/);
  assert.equal(await db.prepare('SELECT first_response_at FROM ticket_sla WHERE ticket_id=?').bind(ticket.id).first('first_response_at'),null);
});

test('human notices follow current ownership and the recipient’s channels and language',async t=>{
  const {api,open,send,db}=await worker(t);
  const path=await open();
  const {ticket}=await send(path,1,'',{action:'human'});
  await db.prepare("UPDATE users SET language='en' WHERE id='platform-agent'").run();
  await db.prepare(`INSERT INTO delivery_preferences(user_id,kind,email,slack,teams,updated_at)
    VALUES('platform-agent','status_change',0,0,1,datetime('now'))`).run();
  await api('admin',path,{version:ticket.version,status:'open',category:ticket.category,impact:1,urgency:1,
    groupId:'platform',assigneeId:null,tags:''},'PATCH');
  await api('admin','deliveries/process',{limit:100});
  const {results}=await db.prepare(`SELECT recipient_user_id,channel,subject FROM delivery_messages
    WHERE target_id=? AND event_id LIKE 'assist-human:%'`).bind(ticket.id).all();
  assert.ok(!results.some(m=>m.recipient_user_id==='agent'));
  const platform=results.filter(m=>m.recipient_user_id==='platform-agent');
  assert.deepEqual(platform.map(m=>m.channel),['teams']);
  assert.match(platform[0].subject,/Human support requested/);
  const listed=await api('agent','deliveries?targetId='+ticket.id);
  assert.ok(!listed.messages.some(m=>m.event_id.startsWith('assist-human:')));
});
