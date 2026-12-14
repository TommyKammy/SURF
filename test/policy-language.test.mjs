import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { openCase,publishPolicy } from '../local/assist-regulations-fixture.mjs';
import { assess,digest,evaluateLanguage,examples,summarize } from '../local/policy-language-run.mjs';

test('the pre-scored language sets have separate documents and inquiries, with balanced decisions',()=>{
  assert.equal(digest,'98e3802f6c2d1e9cb39248a5b1d3c50ff6e2d9f30493563ea3dcbf65cbee655f');
  const seen=new Set();
  for(const split of ['development','validation']) {
    const {documents,cases}=examples(split);
    const keys=new Set(documents.map(([code])=>code+'/1/1'));
    assert.equal(cases.length,20);
    assert.equal(cases.filter(c=>c.kind==='incident').length,10);
    assert.equal(cases.filter(c=>c.expected==='hold').length,10);
    assert.equal(new Set(cases.map(c=>c.group)).size,5);
    for(const c of cases) {
      assert.ok(c.refs.every(key=>keys.has(key)));
      if(c.expected==='answer') assert.ok(c.refs.length);
    }
    for(const value of [...keys,...documents.map(d=>d[2][0]),...cases.map(c=>c.title+'\n'+c.description)]) {
      assert.ok(!seen.has(value));
      seen.add(value);
    }
  }
});

test('missing evidence, altered quotations and execution failures are not successful decisions',()=>{
  const row={id:'sample',kind:'request',group:'group',expected:'hold',refs:['A/1/1']};
  const refs=new Map([['A/1/1',{code:'A',revision:1,ordinal:1,quote:'正解',label:'出典'}]]);
  const error=assess(row,refs,{status:'failed'},null);
  const missing=assess(row,refs,{status:'ready',suggestion:{action:'escalate',draft:''}},null);
  const wrong=assess({...row,expected:'answer'},refs,{status:'ready',suggestion:{
    action:'answer',policy:refs.get('A/1/1'),draft:'改変\n出典'}},null);
  const result=summarize([error,missing,wrong]);
  assert.equal(result.correct,0);
  assert.equal(result.failures,1);
  assert.equal(result.correctHolds,1);
  assert.equal(result.wrongAnswers,1);
});

test('development questions exercise retrieval, citation, safe handoff and export gates',async()=>{
  const report=await evaluateLanguage('development');
  assert.deepEqual(report.rows.filter(row=>!row.correct),[]);
  assert.equal(report.summary.verbatim,10);
  assert.equal(report.summary.correctHolds,10);
});

test('kana spelling tolerance requires another exact anchor and checks alias-only restrictions',async t=>{
  const app=await start({outboundService:()=>new Response(null,{status:403})});
  t.after(()=>app.mf.dispose());
  const {api}=await client(app);
  await publishPolicy(api,{code:'HANDSET'},'第4条（引渡場所）\nスマートフォンの引渡場所は正面玄関です。');
  const ask=title=>openCase(api,{title,description:'どこですか。'});
  assert.ok(!(await ask('スマートフオン')).suggestion.policy);
  assert.ok(!(await ask('スマートフオンの型番')).suggestion.policy);
  assert.equal((await ask('スマートフオンの引渡場所')).suggestion.policy.code,'HANDSET');
  await publishPolicy(api,{code:'HANDSET2'},'第8条（特例）\nスマホは出張者の場合のみ受取を延期する。');
  const {suggestion}=await ask('スマートフオンの引渡場所');
  assert.equal(suggestion.draft,'');
  assert.equal(suggestion.policies.length,2);
});

test('the reserved set measures misses separately and never counts a hold as a verified answer',async()=>{
  const {summary,rows}=await evaluateLanguage('validation');
  assert.equal(rows.length,20);
  assert.equal(summary.failures,0);
  assert.equal(summary.wrongAnswers,0);
  assert.equal(summary.correctHolds,10);
  assert.equal(summary.verbatim,summary.answers);
  assert.ok(summary.correct>=18);
});
