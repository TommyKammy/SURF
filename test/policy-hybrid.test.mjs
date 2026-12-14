import assert from 'node:assert/strict';
import {test} from 'node:test';
import {start} from '../local/runtime.mjs';
import {seedHybrid,samples} from '../local/policy-hybrid-fixture.mjs';
import {openCase,publishPolicy,quote} from '../local/assist-regulations-fixture.mjs';

async function setup(t,embeddings) {
  let outbound=0;
  const app=await start({embeddings,outboundService:()=>{outbound++;return new Response(null,{status:403});}});
  t.after(async()=>{await app.mf.dispose();assert.equal(outbound,0);});
  const tools=await seedHybrid(app);
  const search=(q,mode='hybrid',who='requester')=>tools.api(who,'policies/search?'+new URLSearchParams({q,mode}));
  return {...tools,search};
}
const inquiry={title:samples[0][0],description:'出張の準備をしています。'};

test('portable concept vectors find paraphrases, preserve exact references and abstain on unrelated questions',async t=>{
  const {search,api}=await setup(t);
  for(const [q,article] of samples) {
    const result=await search(q);
    assert.equal(result.items[0]?.clause.article??null,article,q);
  }
  assert.deepEqual((await search(inquiry.title,'keyword')).items,[]);
  assert.equal((await search('貸出 期間')).items[0].match,'hybrid');
  assert.equal((await openCase(api,inquiry)).suggestion.policy.quote,quote);
});

test('only authorized current internal opt-in text reaches the encoder, even for staff',async t=>{
  const batches=[];
  const {api,search}=await setup(t,async req=>{
    const {documents}=await req.json();
    batches.push(documents.join(' '));
    return Response.json(documents.map(()=>0.4));
  });
  for(const [i,fields] of [{ai:false},{audience:'staff'},{audience:'staff',classification:'confidential'},
      {effective:'2099-01-01'}].entries()) {
    await publishPolicy(api,{code:'TEST-'+i,...fields},'第二条　確認記号'+i);
  }
  for (const q of ['第十六条','IT-001']) assert.equal((await search(q)).engine,'keyword');
  assert.equal((await search('確認記号0','keyword')).items.length,1);
  assert.equal(batches.length,0);
  assert.equal((await search(inquiry.title)).engine,'device');
  assert.match(batches[0],/ルーター/);
  assert.doesNotMatch(batches[0],/確認記号/);
  await search(inquiry.title,'hybrid','agent');
  assert.match(batches[1],/確認記号1/);
  assert.doesNotMatch(batches[1],/確認記号[023]/);
  const result=await openCase(api,inquiry);
  assert.doesNotMatch(batches[2],/確認記号/);
  assert.equal(result.suggestion.policy.semantic,true);
  assert.deepEqual(result.availableProviders,[]);
  assert.deepEqual((await api('requester',result.path)).replies,[]);
});

test('a dense-only result is for readers, never sufficient for drafting',async t=>{
  const {api,search}=await setup(t,async req=>Response.json((await req.json()).documents.map(d=>d.includes('複製')?0.56:0.32)));
  const title='外のディスクに移せますか';
  const {items}=await search(title);
  assert.equal(items[0].clause.article,'第十六条');
  assert.equal(items[0].match,'semantic');
  assert.equal((await openCase(api,{title,description:'詳細を教えてください。'})).suggestion.policy,undefined);
});

test('malformed or unavailable device scores fall back and tied, high-risk or off-title evidence is withheld',async t=>{
  let calls=0;
  const {search,api}=await setup(t,()=>++calls===1 ? Response.json([5]) : new Response(null,{status:503}));
  for(let n=0;n<2;n++){
    const result=await search(inquiry.title);
    assert.equal(result.engine,'domain');
    assert.equal(result.items[0].clause.article,'第十二条の二');
  }
  assert.equal(calls,2);
  const risk=await openCase(api,{title:samples[1][0],description:'今朝のことです。'});
  assert.equal(risk.suggestion.policy,undefined);
  assert.equal(calls,2);
  const offTitle=await openCase(api,{title:'社食の営業時間について',description:inquiry.title});
  assert.equal(offTitle.suggestion.policy,undefined);
  await publishPolicy(api,{code:'IT-002'});
  const tied=await openCase(api,inquiry);
  assert.equal(tied.suggestion.action,'escalate');
  assert.equal(tied.suggestion.draft,'');
  assert.equal(tied.suggestion.policy,undefined);
});

test('withdrawal during embedding removes the candidate and invalidates a prior suggestion', {timeout:15000},async t=>{
  let withdraw;
  const {api,id,search}=await setup(t,async req=>{
    const {documents}=await req.json();
    await withdraw?.();
    return Response.json(documents.map(()=>0.4));
  });
  const before=await openCase(api,inquiry);
  assert.equal(before.suggestion.policy.id,id);
  withdraw=()=>api('admin','policies/'+id+'/decision',{outcome:'withdrawn',expected:'approved',reason:'試験終了'});
  const result=await search(inquiry.title);
  assert.equal(result.engine,'device');
  assert.deepEqual(result.items,[]);
  assert.equal((await api('agent',before.path+'/assist')).status,'stale');
});

test('large collections keep keyword results and never choose an arbitrary prefix for device ranking',async t=>{
  let calls=0;
  const {search,api}=await setup(t,()=>{calls++;return new Response(null,{status:503});});
  const body=Array.from({length:500},(_,i)=>'第'+(100+i)+'条　備品の登録記録を保管する。').join('\n');
  await publishPolicy(api,{code:'EX-1'},body);
  assert.equal((await search('入力に関する質問')).engine,'domain');
  for(let i=2;i<=5;i++) await publishPolicy(api,{code:'EX-'+i},body);
  const result=await search('貸出 期間');
  assert.equal(result.engine,'limit');
  assert.equal(result.items[0].match,'keyword');
  assert.equal(calls,0);
});
