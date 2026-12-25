import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seedGaps } from '../local/assist-gaps-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { approveAssist } from '../local/assist-approval.mjs';

const report='reports/gaps';
const source=id=>'tickets/'+id+'/assist/knowledge';
const drafts='desk/article-drafts/';
const sample=data=>data.groups.find(g=>g.terms.includes('RB410'));
const payload=({version,replyId,preview},mode='new')=>({version,replyId,preview,mode,provider:'local'});
async function setup(t) {
  let calls=0;
  const app=await start({assist:{enabled:true,openai:'test-only'},outboundService:()=>{calls++;return new Response(null,{status:403});}});
  t.after(async()=>{await app.mf.dispose();assert.equal(calls,0);});
  return {...await seedGaps(app),db:app.db};
}

test('matches a code across dialogue, fullwidth and title, and separates waiting, missing and cited guidance',async t=>{
  const {api,request,db,create,id,steps}=await setup(t);
  const initial=await api('agent',report);
  assert.deepEqual(initial.groups.map(g=>[g.status,g.count,g.resolutions]).sort(),
    [['improve',2,2],['new',3,1],['waiting',2,0]]);
  const g=sample(initial);
  assert.equal(g.proposed.id,id);
  assert.deepEqual(g.tickets.map(x=>x.signal).sort(),['dialogue','empty','empty']);
  assert.deepEqual(initial.groups.find(x=>x.status==='improve').tickets.map(x=>x.signal).sort(),['reopened','unresolved']);
  assert.ok(!JSON.stringify(initial).includes(steps));
  assert.doesNotMatch(JSON.stringify(initial),/内部専用|定例会|佐藤|予約の確定|紙の設定|短辺とじ/);
  assert.equal((await request('requester',report)).status,403);
  await create('予約 RB410',{category:'device'});
  await create('RB410 予約',{category:'account'});
  await create('RB410 予約',{impact:3,urgency:3});
  await create('RB410 予約',{description:'password: synthetic'});
  await create('RB410 予約',{description:'person@example.invalid'});
  await create('RB410 予約',{description:'佐藤 美咲の依頼'});
  await create('RB410 と RB411');
  const hidden=await create('RB410 予約',{});
  await db.prepare("UPDATE tickets SET group_id='platform' WHERE id=?").bind(hidden).run();
  assert.equal(sample(await api('agent',report)).count,3);
  await db.prepare("DELETE FROM memberships WHERE user_id='agent'").run();
  assert.deepEqual((await api('agent',report)).groups,[]);
  assert.equal((await request('agent',source(id))).status,404);
  assert.equal(sample(await api('admin',report)).count,3);
});

test('a recommendation yields one private draft from the public reply and becomes approved only on independent review',async t=>{
  const {api,request,id,steps}=await setup(t);
  const {proposed}=sample(await api('agent',report));
  const {candidate}=await api('agent',source(proposed.id));
  assert.equal(candidate.replyId,proposed.replyId);
  assert.deepEqual(candidate.providers,[]);
  const input=payload(candidate);
  assert.equal((await request('agent',source(id),{...input,provider:'openai',externalConsent:true})).status,403);
  const key=crypto.randomUUID();
  const {draftId}=await api('agent',source(id),input,'POST',key);
  assert.equal((await api('agent',source(id),input,'POST',key)).draftId,draftId);
  const own=sample(await api('agent',report));
  assert.deepEqual([own.draftId,own.status,own.proposed],[draftId,'draft',null]);
  const other=sample(await api('admin',report));
  assert.equal(other.status,'draft');
  assert.equal(other.draftId,null);
  assert.ok(!JSON.stringify(other).includes(draftId));
  const path=drafts+draftId;
  const {draft}=await api('agent',path);
  assert.equal(draft.body,steps);
  assert.equal(draft.visibility,'staff');
  assert.equal((await request('requester','articles/'+draftId)).status,404);
  assert.equal((await request('agent',path+'/submit',{version:1,reviewerId:'agent'})).status,400);
  const submitted=await api('agent',path+'/submit',{version:1,reviewerId:'admin'});
  assert.equal(sample(await api('agent',report)).status,'draft');
  await api('admin',path+'/review',{version:submitted.draft.version,decision:'approve',visibility:'company'});
  assert.equal(sample(await api('agent',report)).status,'approved');
  assert.equal((await api('requester','articles/'+draftId)).article.body,steps);
});

test('article revision is pinned, and a replaced citation cannot silently turn into a new draft',async t=>{
  const {api,request}=await setup(t);
  const group=(await api('agent',report)).groups.find(g=>g.status==='improve');
  const {article,proposed}=group;
  const {candidate}=await api('agent',source(proposed.id));
  const input=payload(candidate,'improve');
  await api('admin','articles/'+article.id,{version:1,publication:'publish',title:'新しい記事の題名',
    category:'IT',body:'新しい記事の内容です。',visibility:'company'},'PATCH');
  const changed=(await api('agent',report)).groups.find(g=>g.status==='outdated');
  assert.equal(changed.article,null);
  assert.equal(changed.proposed,null);
  assert.equal((await request('agent',source(proposed.id),input)).status,409);
});

test('reopening drops stale steps, and old cases no longer contribute to cluster size',async t=>{
  const {api,request,id,db,extra,resolve}=await setup(t);
  const {candidate}=await api('agent',source(id));
  await api('requester','tickets/'+id+'/resolution',{action:'reopen',version:candidate.version});
  assert.equal((await request('agent',source(id),payload(candidate))).status,409);
  assert.equal(sample(await api('agent',report)).status,'waiting');
  await resolve(id,'予約ボタンを押す前に password: synthetic を入力します。');
  assert.equal(sample(await api('agent',report)).status,'waiting');
  await db.prepare("UPDATE tickets SET updated_at='2000-01-01T00:00:00Z' WHERE id IN (?,?)").bind(id,extra).run();
  assert.equal(sample(await api('agent',report)),undefined);
});

test('new guidance is checked against published company titles without leaking staff-only or draft articles',async t=>{
  const {api}=await setup(t);
  const publish=(title,visibility,publication)=>api('admin','articles',{
    title,category:'IT',visibility,publication,body:'作業時の確認ポイントです。',
  });
  await publish('RB410 担当者用の内部手順','staff','publish');
  await publish('RB410 未公開手順','company','draft');
  await publish('RB4100 別のコード','company','publish');
  const initial=await api('agent',report);
  assert.equal(sample(initial).status,'new');
  assert.doesNotMatch(JSON.stringify(initial),/内部手順|未公開手順|別のコード/);
  const {targetId}=await publish('RoomBoard の ＲＢ４１０ を解消する','company','publish');
  const g=sample(await api('agent',report));
  assert.equal(g.status,'check');
  assert.equal(g.article.id,targetId);
  assert.equal(g.proposed,null);
});

test('both external draft options use only one explicitly consented public resolution',async t=>{
  const sent=[];
  const app=await start({assist:{enabled:true,openai:'fake-openai','opencode-go':'fake-go'},
    outboundService:async req=>{
      const args=await req.json();
      const content=JSON.parse(args.messages[1].content);
      sent.push(content);
      return Response.json({model:args.model,choices:[{finish_reason:'stop',message:{
        content:JSON.stringify({title:'共有端末の表示を戻す',body:content.resolution})}}]});
    }});
  t.after(()=>app.mf.dispose());
  const {create,resolve,api,request}=await seedGaps(app);
  await approveAssist(api, 'openai', ['knowledge']);
  await approveAssist(api, 'opencode-go', ['knowledge']);
  for(const [provider,code] of [['openai','PD801'],['opencode-go','PD802']]) {
    await create(code+' 同じ症状の別チケット');
    const id=await create(code+' 作業用の共有端末',{knowledgeAssist:[provider]});
    const steps='表示がずれた場合は倍率を標準に戻し、ウィンドウを開き直します。';
    await resolve(id,steps);
    const group=(await api('agent',report)).groups.find(g=>g.terms.includes(code));
    assert.equal(group.proposed.id,id);
    const {candidate}=await api('agent',source(id));
    assert.deepEqual(candidate.providers,[provider]);
    const input={...payload(candidate),provider};
    const before=sent.length;
    assert.equal((await request('agent',source(id),input)).status,403);
    assert.equal(sent.length,before);
    const {draftId}=await api('agent',source(id),{...input,externalConsent:true});
    assert.equal(sent.length,before+1);
    assert.deepEqual(sent.at(-1),{mode:'new',resolution:steps,article:null});
    assert.equal((await api('agent',drafts+draftId)).draft.status,'draft');
  }
});
