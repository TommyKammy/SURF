import assert from 'node:assert/strict';
import {test} from 'node:test';
import {start} from '../local/runtime.mjs';
import {seed,report,review,input} from '../local/reply-quality-fixture.mjs';
import {setupMonitor} from '../local/assist-monitor-fixture.mjs';
import {incident} from '../local/assist-shadow-fixture.mjs';
import {answer} from '../local/policy-followup-fixture.mjs';
import {setupReplySafety} from '../local/policy-reply-fixture.mjs';

async function worker(t) {
  let calls=0;
  const app=await start({outboundService:()=>{calls++;return new Response(null,{status:403});}});
  t.after(async()=>{await app.mf.dispose();assert.equal(calls,0);});
  return app;
}

test('normal alerts use answered and self-reported denominators independently, with stable version and clause links',async t=>{
  const app=await worker(t);
  const {read,api,request,id}=await seed(app);
  const view=await read();
  assert.deepEqual(view.totals,{minimum:5,percent:40,replies:12,responded:10,selfResolved:6,alerts:2});
  assert.deepEqual(view.counts,{pending:4,active:0,done:0});
  assert.deepEqual((await api('admin','reports/monitor')).normal,{alerts:2,pending:4,active:0});
  const [policy]=(await read('?source=policy')).signals;
  assert.deepEqual([policy.code,policy.ordinal,policy.requested,policy.reopened,policy.resolved,policy.reopenAlert],
    ['CAM',1,0,2,5,1]);
  const [article]=(await read('?source=article')).signals;
  assert.deepEqual([article.sourceId,article.revision,article.requested,article.responded,article.helpAlert],[id,1,2,5,1]);
  assert.equal((await read('?focus='+id+'/1/0')).entries.length,2);
  assert.equal((await read('?source=policy&focus='+id+'/1/0')).entries.length,0);
  assert.equal((await api('admin','assist/mode')).mode,'normal');
  assert.doesNotMatch(JSON.stringify(view),/映像室|7日間|requester_id|description|body/);
  await api('admin','articles/'+id,{title:'新しい手順',body:'最新版を確認します。',version:1,
    category:'IT',visibility:'company',publication:'publish'},'PATCH');
  assert.deepEqual((await read('?source=article')).signals[0],article);
  for(const bad of ['?stage=unknown','?page=0','?source=article&source=policy','?focus=bad','?extra=1'])
    assert.equal((await request('admin',report+bad)).status,400);
});

test('a review and confirmation are one-shot and audited without changing published content, metrics or ticket state',async t=>{
  const app=await worker(t);
  const {api,request,read,record}=await seed(app);
  const {entries:[a,b,c],totals}=await read();
  const before=await api('requester','tickets/'+a.ticketId);
  const key=crypto.randomUUID();
  const put=(data,token)=>request('admin',review,data,'PUT',token);
  assert.equal((await put(input(a,'corrected','active'))).status,409);
  assert.equal((await put({...input(a),replyId:b.replyId})).status,409);
  assert.equal((await put(input(a,'unlisted'))).status,400);
  assert.equal((await record(input(a),key)).replay,false);
  assert.equal((await record(input(a),key)).replay,true);
  assert.equal((await put(input(a,'expected'),key)).status,409);
  const {entries:[active]}=await read('?stage=active');
  assert.equal(active.cause,'content');
  assert.equal(active.reviewer,'高橋 蓮');
  const race=await Promise.all(['corrected','verified'].map(v=>put(input(active,v,'active'))));
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  await record(input(b,'expected'));
  assert.equal((await put(input(b,'verified','active'))).status,409);
  const done=await read('?stage=done');
  assert.deepEqual(done.counts,{pending:2,active:0,done:2});
  assert.ok(done.entries.some(r=>r.cause==='content' && ['verified','corrected'].includes(r.result)));
  assert.deepEqual(done.totals,totals);
  const after=await api('requester','tickets/'+a.ticketId);
  assert.deepEqual(after.replies,before.replies);
  assert.equal(after.ticket.version,before.ticket.version);
  assert.doesNotMatch(JSON.stringify(after),/ticket.assist.reply-review|reviewer/);
  const events=await app.db.prepare("SELECT count(*) AS n FROM operations WHERE action='ticket.assist.reply-review'").first('n');
  assert.equal(events,3);
  await assert.rejects(app.db.prepare('DELETE FROM assist_reply_reviews').run(),/Append-only review/);
  await api('agent','tickets/'+c.ticketId+'/replies',{body:'担当者が確認中です。',visibility:'private'});
  assert.equal((await put(input(c))).status,409);
});

test('staff, requesters, and an administrator under an audit grant cannot review or read normal cases',async t=>{
  const app=await worker(t);
  const {request,read}=await seed(app);
  const body=input((await read()).entries[0]);
  const denied=async actor=>{
    assert.equal((await request(actor,report)).status,403);
    assert.equal((await request(actor,review,body,'PUT')).status,403);
  };
  await denied('agent');
  await denied('requester');
  await app.db.prepare(`INSERT INTO governance_auditor_grants
    (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
    SELECT ?,'admin','agent',occurred_at,strftime('%FT%H:%M:%fZ','now','+1 hour'),occurred_at,
      strftime('%FT%H:%M:%fZ','now','+1 hour'),'test',event_id,occurred_at FROM operations LIMIT 1`)
    .bind(crypto.randomUUID()).run();
  await denied('admin');
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM assist_reply_reviews').first('n'),0);
});

test('low-volume signals remain unflagged, new pages keep outstanding work accessible and non-cases cannot be recorded',async t=>{
  const app=await worker(t);
  const {api,request,open}=await setupReplySafety(app);
  const read=(suffix='')=>api('admin',report+suffix);
  const tasks=[];
  for(let i=0;i<9;i++) {
    const row=await open();
    await answer(api,row,'unresolved');
    tasks.push(row.ticket.id);
    if(i===3) assert.equal((await read()).totals.alerts,0);
  }
  const a=await read(),b=await read('?page=2');
  assert.equal(a.more,true);
  assert.equal(b.more,false);
  assert.deepEqual([...a.entries,...b.entries].map(x=>x.ticketId).sort(),tasks.sort());
  const row=await open();
  const data={replyCount:1,ticketId:row.ticket.id,version:row.ticket.version,replyId:row.replies[0].id};
  assert.equal((await request('admin',review,input(data),'PUT')).status,409);
  const resolved=await answer(api,row,'resolved');
  assert.equal((await request('admin',review,input({...data,version:resolved.ticket.version}),'PUT')).status,409);
});

test('limited approvals and shadow runs never enter normal monitoring',async t=>{
  const app=await worker(t);
  const {api,create,respond}=await setupMonitor(app);
  await respond(await create(incident,4),'unresolved');
  const result=await api('admin',report);
  assert.deepEqual(result.signals,[]);
  assert.equal(result.totals.replies,0);
  assert.deepEqual(result.entries,[]);
  assert.equal((await api('admin','reports/monitor')).stats.some(s=>s.unresolved===1),true);
});
