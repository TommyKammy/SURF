import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { start } from '../local/runtime.mjs';
import { approveAssist } from '../local/assist-approval.mjs';

let app;
const cookies = {};
const request = { kind: 'request', category: 'other', impact: 1, urgency: 1, title: 'VPNに接続できません', description: 'VPN の接続方法を教えてください。' };
const openai = { provider:'openai' };

before(async () => {
  // Shadow the bundled Worker's outgoing fetch, including error and race
  // scenarios. Do not contact any provider or load local credentials.
  const dist = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  const stub = `let outboundCount=0;
    const fetch=async(url,init)=>{
      const args=JSON.parse(init.body), input=JSON.parse(args.messages[1].content);
      if(input.title.includes('simulate-timeout')) return new Response('error',{status:503});
      if(input.title.includes('simulate-slow')) await new Promise(r=>setTimeout(r,400));
      const content={action:'answer',draft:'VPN を再起動してください。',articleId:input.articles[0].id,
        groupId:'platform',reason:'test-'+(++outboundCount)};
      return Response.json({model:args.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}]});
    };`;
  app = await start({ assist: { enabled: true, openai:'never-use-this-key' },
    modules: [{ type:'ESModule', path:dist, contents:stub + await readFile(dist,'utf8') }] });
  for (const persona of ['requester','agent','platform-agent','admin']) {
    const r=await api(persona,'local/login',{persona});
    cookies[persona]=r.headers.get('set-cookie').split(';')[0];
  }
  await approveAssist(ok, 'openai', ['draft'], { keyFirst: true });
});
after(async () => app?.mf.dispose());

function api(who, path, body, key = crypto.randomUUID(), method = body ? 'POST' : 'GET') {
  const origin = app.url.origin;
  return fetch(origin+'/api/v1/'+path, {
    method,
    headers: { origin, cookie:cookies[who] || '', 'content-type':'application/json', 'idempotency-key':key },
    body: JSON.stringify(body),
  });
}
async function ok(...args) {
  const response=await api(...args);
  const data=await response.json();
  assert.ok(response.ok, JSON.stringify(data));
  return data;
}
async function create(patch={}, key) {
  return 'tickets/'+(await ok('requester','tickets',{...request,...patch},key)).targetId;
}
async function ready(path,who='agent') {
  for(let i=0;i<100;i++){
    const data=await ok(who,path+'/assist');
    if(data.status!=='pending') return data;
    await wait(25);
  }
  assert.fail('pending');
}
function reply(s){
  return {body:s.draft,visibility:'public',assistId:s.id,articleId:s.article?.id,articleVersion:s.article?.version};
}
const one=(sql,...values)=>app.db.prepare(sql).bind(...values).first();

test('one Web creation reserves one private suggestion, including replay, with no SLA or assignment change',async()=>{
  const key=crypto.randomUUID();
  const path=await create({},key);
  assert.equal(await create({},key),path);
  const {suggestion:s,provider,availableProviders}=await ready(path);
  assert.equal(provider,'local');
  assert.equal(s.action,'answer');
  assert.equal(s.article.version,1);
  assert.equal(s.group.id,'platform');
  assert.doesNotMatch(s.draft,/起票|承認/);
  assert.deepEqual(availableProviders,[]);
  assert.equal((await api('requester',path+'/assist')).status,403);
  assert.equal((await api('platform-agent',path+'/assist')).status,404);
  assert.equal((await api('agent',path+'/assist',openai)).status,403);
  const detail=await ok('requester',path);
  assert.ok(!JSON.stringify(detail).includes(s.draft));
  assert.equal(detail.ticket.group_id,'helpdesk');
  assert.equal(detail.replies.length,0);
  assert.deepEqual(await one(`SELECT first_response_at,(SELECT count(*) FROM ticket_assist_runs a
    WHERE a.ticket_id=t.ticket_id) n FROM ticket_sla t WHERE t.ticket_id=?`,detail.ticket.id),{first_response_at:null,n:1});
  assert.equal((await ok('agent','tickets/c0000000-0000-4000-8000-000000000001/assist')).status,'ineligible');
});

test('high-impact, privileged, prior attempts and human requests stay with staff, even with opt-in',async()=>{
  for(const patch of [{impact:2,urgency:2},{title:'権限を付与してほしい'},{title:'VPN は手順を試しました'},{title:'I want a human agent'}]) {
    const path=await create({kind:'incident',...patch,externalAssist:['openai']});
    const {suggestion,availableProviders}=await ready(path);
    assert.equal(suggestion.action,'escalate');
    assert.equal(suggestion.article,null);
    assert.deepEqual(availableProviders,[]);
    assert.equal((await api('agent',path+'/assist',openai)).status,403);
  }
});

test('explicit external review is scoped and replayed once, human reply requires a matching reference',async()=>{
  const path=await create({externalAssist:['openai']});
  const first=await ready(path);
  assert.deepEqual(first.availableProviders,['openai']);
  const key=crypto.randomUUID();
  const data=await ok('agent',path+'/assist',openai,key);
  assert.equal(data.model,'gpt-6.1-terra');
  assert.equal(data.effort,'low');
  const s=data.suggestion;
  assert.equal(s.reason,'test-1');
  assert.deepEqual(await ok('agent',path+'/assist',openai,key),data);
  assert.equal((await api('agent',path+'/replies',reply(first.suggestion))).status,409);
  assert.equal((await api('agent',path+'/replies',{body:'案内',visibility:'public',assistId:s.id})).status,409);
  const feedback={suggestionId:s.id,feedback:'helpful'};
  assert.equal((await ok('agent',path+'/assist/feedback',feedback)).suggestion.feedback,'helpful');
  const send=crypto.randomUUID();
  await ok('agent',path+'/replies',reply(s),send);
  assert.equal((await ok('agent',path+'/replies',reply(s),send)).replay,true);
  assert.equal((await api('agent',path+'/replies',reply(s))).status,409);
  assert.equal((await ready(path)).status,'ineligible');
  assert.deepEqual(await one('SELECT group_concat(feedback) history FROM ticket_assist_reviews WHERE run_id=?',s.id),{history:'helpful,used'});
});

test('a staff member cannot see a requester-only department article, retry uses shared scope',async()=>{
  const path=await create({title:'入社前',description:'入社前'});
  const s=await ready(path,'admin');
  assert.equal(s.suggestion.article.title,'入社前の社内アカウント準備');
  const denied=await ready(path);
  assert.equal(denied.status,'stale');
  assert.equal(denied.suggestion,null);
  const safe=await ok('agent',path+'/assist',{provider:'local'});
  assert.equal(safe.suggestion.article,null);
  assert.equal(safe.suggestion.action,'escalate');
});

test('publication changes, outages and private notes invalidate a displayed draft without a ticket version bump',async()=>{
  for(const type of ['unpublish','outage','note']){
    const path=await create();
    const s=(await ready(path)).suggestion;
    if(type==='unpublish') await app.db.prepare('UPDATE articles SET published_version=NULL WHERE id=?').bind(s.article.id).run();
    if(type==='note') await ok('agent',path+'/replies',{visibility:'private',body:'確認中'});
    if(type==='outage') await ok('admin','outages',{title:'VPN',category:'other',groupId:'helpdesk',
      symptoms:'障害',workaround:'',published:false,sourceTicketId:path.split('/')[1]});
    assert.equal((await ready(path)).suggestion,null);
    assert.equal((await api('agent',path+'/replies',reply(s))).status,409);
    if(type==='unpublish') await app.db.prepare('UPDATE articles SET published_version=1 WHERE id=?').bind(s.article.id).run();
  }
});

test('failure is retryable locally and concurrent staff activity suppresses late model output',async()=>{
  const failed=await create({externalAssist:['openai'],title:'VPN simulate-timeout'});
  await ready(failed);
  assert.equal((await ok('agent',failed+'/assist',openai)).status,'failed');
  assert.equal((await ok('agent',failed+'/assist',{provider:'local'})).status,'ready');
  const path=await create({externalAssist:['openai'],title:'VPN simulate-slow'});
  await ready(path);
  const pending=ok('agent',path+'/assist',openai);
  for(let i=0;i<50;i++){
    if((await ok('agent',path+'/assist')).status==='pending') break;
    await wait(10);
  }
  await ok('agent',path+'/replies',{visibility:'private',body:'有人対応'});
  assert.equal((await pending).status,'ineligible');
  const last=await one("SELECT state,draft FROM ticket_assist_runs WHERE ticket_id=? AND provider='openai'",path.split('/')[1]);
  assert.deepEqual(last,{state:'stale',draft:null});
});

test('claim supersedes an in-flight external review without spending another call or losing consent',async()=>{
  const path=await create({externalAssist:['openai'],title:'VPN simulate-slow'});
  const original=(await ready(path)).suggestion;
  const pending=ok('agent',path+'/assist',openai);
  for(let i=0;i<50;i++){
    if((await ok('agent',path+'/assist')).status==='pending') break;
    await wait(10);
  }
  const {ticket}=await ok('agent',path+'/accept',{});
  const next=await ready(path);
  assert.equal(next.provider,'local');
  assert.equal(next.suggestion.preparationVersion,ticket.version);
  assert.deepEqual(next.availableProviders,['openai']);
  assert.equal((await pending).suggestion.id,next.suggestion.id);
  assert.equal((await api('agent',path+'/replies',reply(original))).status,409);
  assert.deepEqual(await one(`SELECT count(*) n,max(state) state,max(draft) draft FROM ticket_assist_runs
    WHERE ticket_id=? AND provider<>'local'`,ticket.id),{n:1,state:'stale',draft:null});
  assert.deepEqual(await one('SELECT first_response_at FROM ticket_sla WHERE ticket_id=?',ticket.id),{first_response_at:null});
});

test('changing teams makes the previous private suggestion unavailable to both teams',async()=>{
  const path=await create();
  const s=(await ready(path)).suggestion;
  const {ticket}=await ok('agent',path);
  const origin=app.url.origin;
  const response=await fetch(origin+'/api/v1/'+path,{
    method:'PATCH',
    headers:{origin,'content-type':'application/json',cookie:cookies.admin,'idempotency-key':crypto.randomUUID()},
    body:JSON.stringify({version:ticket.version,status:'open',category:'other',impact:1,urgency:1,
      groupId:'platform',assigneeId:null,tags:''}),
  });
  assert.equal(response.status,200);
  assert.equal((await api('agent',path+'/assist')).status,404);
  assert.equal((await ready(path,'platform-agent')).status,'stale');
  assert.equal((await api('platform-agent',path+'/replies',reply(s))).status,409);
  const next=await ok('platform-agent',path+'/assist',{provider:'local'});
  assert.notEqual(next.suggestion.id,s.id);
});

test('malformed consent is rejected and daily provider cap still permits local recovery',async()=>{
  for(const externalAssist of [true,['unknown'],['opencode-go']]) {
    assert.equal((await api('requester','tickets',{...request,externalAssist})).status,400);
  }
  const path=await create({title:'VPN simulate-timeout',externalAssist:['openai']});
  await ready(path);
  const total=await app.db.prepare("SELECT count(*) n FROM ticket_assist_runs WHERE provider<>'local'").first();
  for(let i=total.n;i<20;i++) assert.equal((await ok('agent',path+'/assist',openai)).status,'failed');
  assert.equal((await api('agent',path+'/assist',openai)).status,429);
  assert.equal((await ok('agent',path+'/assist',{provider:'local'})).status,'ready');
});
