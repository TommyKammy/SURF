import assert from 'node:assert/strict';
import {test} from 'node:test';
import {start} from '../local/runtime.mjs';
import {seed,comparison,evaluate,rating,revised} from '../local/reply-effect-fixture.mjs';
import {seed as baseline} from '../local/reply-quality-fixture.mjs';
import {setupDialogue} from '../local/assist-dialog-fixture.mjs';
import {fixture} from '../local/assist-fixture.mjs';
import {setupReplySafety} from '../local/policy-reply-fixture.mjs';
import {answer} from '../local/policy-followup-fixture.mjs';
import {toggle} from '../local/policy-auto-fixture.mjs';

async function worker(t) {
  let calls=0;
  const app=await start({outboundService:()=>{calls++;return new Response(null,{status:403});}});
  t.after(async()=>{await app.mf.dispose();assert.equal(calls,0);});
  return app;
}

test('replay uses the current revision of the same source and real normal replies, including unanswered outcomes',async t=>{
  const app=await worker(t);
  const {inspect,article,policy,cam,tickets,api,request,read}=await seed(app);
  const a=await inspect(article),p=await inspect(policy);
  assert.equal(a.before.body,tickets[0].replies[0].body);
  assert.equal(a.after.body,revised.body);
  assert.equal(a.before.id,a.after.id);
  assert.deepEqual([a.before.revision,a.after.revision],[1,2]);
  assert.deepEqual([p.before.ordinal,p.after.ordinal,p.after.id],[1,2,cam.id]);
  assert.match(p.before.body,/映像室/);
  assert.match(p.after.body,/放送室/);
  assert.equal(p.after.enabled,true);
  for(const {before,after,status} of [a,p]) {
    assert.equal(status,'matched');
    assert.deepEqual(before.metrics.self,[3,6]);
    assert.equal(before.metrics.unanswered,1);
    assert.deepEqual(after.metrics.self,[5,5]);
    assert.deepEqual(after.metrics.help,[0,5]);
    assert.deepEqual(after.metrics.reopen,[0,5]);
  }
  assert.deepEqual(a.before.metrics.help,[2,5]);
  assert.deepEqual(a.before.metrics.reopen,[0,3]);
  assert.deepEqual(p.before.metrics.reopen,[2,5]);
  const original=await read();
  const replies=(await api('requester','tickets/'+article.ticketId)).replies;
  const key=crypto.randomUUID();
  const post=(v,k)=>request('admin',evaluate,v,'PUT',k);
  assert.equal((await api('admin',evaluate,rating(a),'PUT',key)).replay,false);
  assert.equal((await api('admin',evaluate,rating(a),'PUT',key)).replay,true);
  assert.equal((await post(rating(a,'same'),key)).status,409);
  assert.equal((await post(rating(a))).status,409);
  assert.equal((await post({...rating(p),preview:a.preview})).status,409);
  const race=await Promise.all(['same','worse'].map(v=>post(rating(p,v))));
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  const saved=await inspect(article);
  assert.equal(saved.preview,null);
  assert.equal(saved.history[0].verdict,'better');
  assert.equal(saved.history[0].reviewer,'高橋 蓮');
  assert.deepEqual(await read(),original);
  assert.deepEqual((await api('requester','tickets/'+article.ticketId)).replies,
    replies);
  const logs=await app.db.prepare("SELECT * FROM operations WHERE action='ticket.assist.reply-evaluation'").all();
  assert.equal(logs.results.length,2);
  assert.doesNotMatch(JSON.stringify(logs),/TravelDesk|撮影|放送室|窓口/);
  await assert.rejects(app.db.prepare('DELETE FROM assist_reply_evaluations').run(),/Append-only evaluation/);
});

test('unapproved matches are only hypothetical and stale articles, grants, withdrawals or notes invalidate a preview',async t=>{
  const app=await worker(t);
  const {api,request,article,policy,cam,inspect}=await seed(app,false);
  const put=preview=>request('admin',evaluate,rating(preview),'PUT');
  const a=await inspect(article),p=await inspect(policy);
  for(const view of [a,p]){
    assert.equal(view.after.enabled,false);
    assert.deepEqual(view.after.metrics.self,[0,0]);
    assert.equal(view.after.metrics.firstAt,null);
  }
  await api('agent','tickets/'+article.ticketId+'/replies',{body:'非公開の作業メモ',visibility:'private'});
  assert.equal((await put(a)).status,409);
  const fresh=await inspect(article);
  assert.doesNotMatch(JSON.stringify(fresh),/非公開の作業メモ/);
  assert.equal(fresh.after.body,a.after.body);
  assert.equal((await put(fresh)).status,200);
  await toggle(api,cam,true,2);
  assert.equal((await put(p)).status,409);
  const approved=await inspect(policy);
  assert.equal(approved.after.enabled,true);
  await api('admin','policies/'+cam.id+'/decision',{outcome:'withdrawn',expected:'approved',reason:'合成試験'});
  assert.equal((await put(approved)).status,409);
  assert.equal((await inspect(policy)).after,null);
  await api('admin','articles/'+article.sourceId,{...revised,version:2,body:revised.body+'\n場所は本館です。'},'PATCH');
  const next=await inspect(article);
  assert.equal(next.after.revision,3);
  assert.equal(next.history[0].revision,2);
  await api('admin','articles',{...revised,version:undefined,title:'TravelDesk Guide 追加の手順'});
  assert.equal((await put(next)).status,409);
  assert.equal((await inspect(article)).status,'held');
});

test('re-evaluation includes clarification answers and drops a revision outside the requester audience',async t=>{
  const app=await worker(t);
  const {api,id,open,send}=await setupDialogue(app);
  const path=await open();
  await send(path,1,'TypeScript');
  const row=await send(path,2,'TS2307');
  await answer(api,{...row,path},'unresolved');
  const {title,body}=fixture.articles[0];
  const publish=(version,visibility)=>api('admin','articles/'+id,{version,visibility,title,body:body+'\n再度ビルドします。',
    category:'IT',publication:'publish'},'PATCH');
  const inspect=()=>api('admin',comparison+row.replies[0].id);
  await publish(1,'company');
  assert.match((await inspect()).after.body,/再度ビルド/);
  await publish(2,'staff');
  assert.equal((await inspect()).status,'unavailable');
  assert.equal((await inspect()).preview,null);
});

test('the latest 30 replies are sampled separately from the original ticket and the review queue',async t=>{
  const app=await worker(t);
  const {api,open}=await setupReplySafety(app);
  const original=await open();
  await answer(api,original,'unresolved');
  for(let i=0;i<30;i++) await open();
  const {before}=await api('admin',comparison+original.replies[0].id);
  assert.deepEqual(before.metrics.help,[0,0]);
  assert.deepEqual(before.metrics.self,[0,30]);
  assert.equal(before.metrics.unanswered,30);
});

test('comparison is restricted to admins without audit grants, valid review cases and changed sources',async t=>{
  const app=await worker(t);
  const {api,request,read,tickets}=await baseline(app);
  const {entries}=await read();
  for(const entry of entries) {
    const data=await api('admin',comparison+entry.replyId);
    assert.equal(data.status,'unchanged');
    assert.equal(data.preview,null);
    assert.equal(data.after,null);
  }
  const {replyId}=entries[0];
  const data={replyId,preview:'0'.repeat(64),verdict:'same'};
  assert.equal((await request('admin',comparison+tickets[5].replies[0].id)).status,404);
  assert.equal((await request('admin',comparison+replyId+'&extra=1')).status,400);
  assert.equal((await request('admin',evaluate,data,'PUT')).status,409);
  assert.equal((await request('admin',evaluate,{...data,verdict:'unknown'},'PUT')).status,400);
  const denied=async actor=>{
    assert.equal((await request(actor,comparison+replyId)).status,403);
    assert.equal((await request(actor,evaluate,data,'PUT')).status,403);
  };
  await denied('agent');
  await denied('requester');
  await app.db.prepare(`INSERT INTO governance_auditor_grants
    (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
    SELECT ?,'admin','agent',occurred_at,strftime('%FT%H:%M:%fZ','now','+1 hour'),occurred_at,
      strftime('%FT%H:%M:%fZ','now','+1 hour'),'test',event_id,occurred_at FROM operations LIMIT 1`)
    .bind(crypto.randomUUID()).run();
  await denied('admin');
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM assist_reply_evaluations').first('n'),0);
});
