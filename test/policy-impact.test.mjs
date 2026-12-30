import assert from 'node:assert/strict';
import {test} from 'node:test';
import {start} from '../local/runtime.mjs';
import {seedImpact,routerFAQ,revised} from '../local/policy-impact-fixture.mjs';
import {publishPolicy,quote} from '../local/assist-regulations-fixture.mjs';

const impact='policies/impact';
const draftPath=id=>'desk/article-drafts/'+id;
const submit={version:1,reviewerId:'admin'};
const approve={version:2,decision:'approve'};
const choice=({id,token})=>({id,token});
async function setup(t,all=false){
  let calls=0;
  const app=await start({outboundService:()=>{calls++;return new Response(null,{status:403});}});
  t.after(async()=>{await app.mf.dispose();assert.equal(calls,0);});
  const tools=await seedImpact(app,all);
  const item=async id=>(await tools.api('agent',impact)).items.find(i=>i.id===(id??tools.article));
  const create=async()=>draftPath((await tools.api('agent',impact,choice(await item()))).targetId);
  return {...tools,db:app.db,item,create};
}

test('staff review exact and manual changes, published knowledge only changes after independent approval',async t=>{
  const {api,request,item,article,db,policy}=await setup(t,true);
  assert.equal((await request('requester',impact)).status,403);
  const list=await api('agent',impact);
  assert.equal(list.total,3);
  assert.deepEqual(await api('agent',impact+'?summary=1'),{total:3,skipped:0});
  assert.deepEqual(list.items.map(i=>i.findings[0].reason).sort(),['exception','limit','removed']);
  assert.equal(list.items.filter(i=>i.proposal).length,1);
  assert.ok(list.items.some(i=>i.findings[0].clause.includes('14日間')));
  const selected=await item();
  assert.deepEqual(selected.proposal,{from:'7日間',to:'14日間'});
  assert.equal((await request('requester',impact,choice(selected))).status,403);
  assert.equal((await request('agent',impact,{...choice(selected),body:'overwrite'})).status,400);
  const key=crypto.randomUUID();
  const recorded=await api('agent',impact,choice(selected),'POST',key);
  assert.equal((await api('agent',impact,choice(selected),'POST',key)).targetId,recorded.targetId);
  assert.equal((await request('agent',impact,choice(selected))).status,409);
  const path=draftPath(recorded.targetId);
  assert.equal((await item()).existing,recorded.targetId);
  const draft=(await api('agent',path)).draft;
  await assert.rejects(db.prepare("UPDATE policy_versions SET body='altered' WHERE id=?").bind(policy).run(),/immutable/);
  assert.equal(draft.body,routerFAQ.body.replace('7日間','14日間'));
  assert.equal(draft.impact.sources[0].article,'第十二条の二');
  assert.ok(!('previous' in draft.impact.sources[0]));
  assert.equal((await request('agent',path+'/submit',{...submit,reviewerId:'agent'})).status,400);
  await api('agent',path+'/submit',submit);
  assert.equal((await api('requester','articles/'+article)).article.body,routerFAQ.body);
  await api('admin',path+'/review',approve);
  const published=(await api('requester','articles/'+article)).article;
  assert.equal(published.version,2);
  assert.equal(published.body,draft.body);
  assert.equal(await item(),undefined);
  const manual=list.items.find(i=>i.findings[0].reason==='exception');
  const review=draftPath((await api('agent',impact,choice(manual))).targetId);
  assert.equal((await request('agent',review+'/submit',submit)).status,409);
  await api('agent',review,{version:1,body:'共用プリンターの利用には予約が必要です。受付設置分は除きます。'},'PATCH');
  await api('agent',review+'/submit',{...submit,version:2});
  await api('admin',review+'/review',{...approve,version:3});
  assert.equal(await item(manual.id),undefined);
});

test('revisions and withdrawals invalidate proposals and in-flight reviews, recheck preserves user edits',async t=>{
  const {api,request,item,policy,create}=await setup(t);
  const old=await item();
  const next=await publishPolicy(api,{previousId:policy,edition:'3.0'},quote.replace('7日間','21日間'));
  assert.equal((await request('agent',impact,choice(old))).status,409);
  const path=await create();
  const edited='モバイルルーターの貸出は最長21日間。編集済みの手順です。';
  await api('agent',path,{version:1,body:edited},'PATCH');
  const current=await publishPolicy(api,{previousId:next,edition:'4.0'},revised);
  assert.equal((await request('agent',path+'/submit',{...submit,version:2})).status,409);
  assert.equal((await api('agent',path)).draft.impact.stale,true);
  const recheck=await item();
  assert.equal(recheck.refresh,true);
  assert.equal(draftPath((await api('agent',impact,choice(recheck))).targetId),path);
  assert.equal((await api('agent',path)).draft.body,edited);
  await api('agent',path,{version:3,body:edited.replace('21','14')},'PATCH');
  await api('agent',path+'/submit',{...submit,version:4});
  await api('admin','policies/'+current+'/decision',{outcome:'withdrawn',reason:'試験終了',expected:'approved'});
  assert.equal((await request('admin',path+'/review',{...approve,version:5})).status,409);
  assert.equal((await api('admin',path)).draft.impact.stale,true);
  assert.equal((await api('agent',impact)).total,0);
});

test('do not skip a restricted predecessor, expose limited articles or include future approvals',async t=>{
  const {api,policy,item}=await setup(t);
  for(const fields of [{visibility:'staff'},{visibility:'department',department:'総務'},{publication:'draft'}]) {
    await api('admin','articles',{...routerFAQ,...fields});
  }
  assert.equal((await api('admin',impact)).total,1);
  const scheduled=await publishPolicy(api,{previousId:policy,effective:'2099-01-01'},quote);
  assert.equal((await item()).findings[0].id,policy);
  const restricted=await publishPolicy(api,{previousId:scheduled,audience:'staff',classification:'confidential'},quote);
  assert.equal((await api('admin',impact)).total,0);
  const normal=await publishPolicy(api,{previousId:restricted},revised);
  assert.equal((await api('agent',impact)).total,0);
  await publishPolicy(api,{previousId:normal,ai:false},quote);
  assert.equal((await api('agent',impact)).total,0);
});

test('do not overwrite personal drafts or apply an old correction to an updated article',async t=>{
  const {api,request,item,article}=await setup(t);
  const old=await item();
  const {draft}=await api('agent','desk/article-drafts',{articleId:article,body:'個人下書きを維持'});
  assert.equal((await item()).existing,draft.id);
  assert.equal((await request('agent',impact,choice(await item()))).status,409);
  assert.equal((await api('agent',draftPath(draft.id))).draft.body,'個人下書きを維持');
  const admin=(await api('admin',impact)).items[0];
  assert.equal(admin.existing,null);
  await api('admin','articles/'+article,{...routerFAQ,version:1,body:routerFAQ.body.replace('7日間','14日間')},'PATCH');
  assert.equal((await request('agent',impact,choice(old))).status,409);
  assert.equal((await request('admin',impact,choice(admin))).status,409);
  assert.equal(await item(),undefined);
});

test('manual review for ambiguous numbers and conflicting clauses, hashes checked before delivery',async t=>{
  const {api,db,item,policy}=await setup(t);
  const {targetId}=await api('admin','articles',{...routerFAQ,body:'モバイルルーターは7日間貸出、3日前に予約します。'});
  assert.equal((await item(targetId)).proposal,null);
  const base=await publishPolicy(api,{code:'IT-009'},quote);
  await publishPolicy(api,{code:'IT-009',previousId:base},quote.replace('7日','4日'));
  assert.equal((await item()).findings.length,2);
  assert.equal((await item()).proposal,null);
  await db.prepare("UPDATE policy_versions SET body='changed' WHERE id=?").bind(policy).run();
  await assert.rejects(api('agent',impact),/POLICY_INTEGRITY/);
});
test('stored external auto-reply policy does not pause impact drafts', async t=>{
  const {db,article,item}=await setup(t,true);
  const version=await db.prepare('SELECT published_version FROM articles WHERE id=?').bind(article).first('published_version');
  const next=(await db.prepare('SELECT max(version) v FROM assist_reply_policies').first('v'))+1;
  const insert=(v,provider)=>db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at)
    VALUES (?,?,?,?)`).bind(v,provider,JSON.stringify([{id:article,version}]),new Date().toISOString()).run();
  await insert(next,'openai');
  assert.equal((await item()).replyPaused,false);
  await insert(next+1,'local');
  assert.equal((await item()).replyPaused,true);
});
