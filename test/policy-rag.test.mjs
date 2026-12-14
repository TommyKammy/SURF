import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { openCase, publishPolicy } from '../local/assist-regulations-fixture.mjs';
import { evaluateRag, score } from '../local/policy-rag-run.mjs';

test('the multi-policy benchmark independently checks applicable revisions, staff evidence, holds and citations',async()=>{
  const {summary,rows}=await evaluateRag();
  assert.deepEqual(rows.filter(r=>!r.correct),[]);
  assert.deepEqual(summary,{total:18,correct:18,evidenceSets:18,decisions:18,answers:5,verbatim:5,
    expectedHolds:13,correctHolds:13,wrongAnswers:0,unnecessaryHolds:0,failures:0});
  assert.equal(rows.filter(r=>r.kind==='incident').length,9);
});

test('retrieving an obsolete version or changing the draft fails scoring even for the right decision',()=>{
  const item={id:'v',expected:'answer',refs:['A/2/1']};
  const source={id:'a',code:'A',revision:2,ordinal:1,quote:'原文',label:'出典'};
  const refs=new Map([['A/2/1',source]]);
  const evaluate=(patch={},draft='原文\n出典')=>score(item,refs,{status:'ready',
    suggestion:{action:'answer',policy:{...source,...patch},draft}},null);
  assert.ok(evaluate().correct);
  assert.equal(evaluate({revision:1}).retrieved,false);
  assert.equal(evaluate({id:'b'}).pinned,false);
  assert.equal(evaluate({},'別の回答').correct,false);
  assert.equal(score({...item,expected:'excluded',refs:[]},refs,{status:'failed'},null).correct,false);
});

test('a newly approved exception blocks the original answer and a fresh answer is possible after withdrawal',async t=>{
  const app=await start({outboundService:()=>new Response(null,{status:403})});
  t.after(()=>app.mf.dispose());
  const {api,request}=await client(app);
  await publishPolicy(api,{code:'DEV-1'},'第3条の2（保存期間）\nビルドログの保存期間は7日間です。');
  const query={title:'ビルドログの保存期間',description:'通常の期間を教えてください。'};
  const first=await openCase(api,query);
  const send=({path,suggestion:s})=>request('agent',path+'/replies',{assistId:s.id,body:s.draft,visibility:'public'});
  assert.equal(first.suggestion.action,'answer');
  const id=await publishPolicy(api,{code:'DEV-2',title:'開発の特則'},
    '第6条（特例）\n「ＤＥＶ－１」の第三条の二にかかわらず、検査中は対象外とする。');
  assert.equal((await send(first)).status,409);
  const held=await openCase(api,query);
  assert.equal(held.suggestion.draft,'');
  assert.deepEqual(held.suggestion.policies.map(p=>p.code),['DEV-1','DEV-2']);
  await api('admin','policies/'+id+'/decision',{outcome:'withdrawn',expected:'approved',reason:'試験終了'});
  assert.equal((await api('agent',held.path+'/assist')).status,'stale');
  const fresh=await openCase(api,query);
  assert.equal(fresh.suggestion.policy.code,'DEV-1');
  assert.ok((await send(fresh)).ok);
});
