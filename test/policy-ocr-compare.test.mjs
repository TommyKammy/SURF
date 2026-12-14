import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { chromeAvailable } from './chrome.mjs';
import { compareReviews, expectedRequest } from '../local/policy-ocr/review-run.mjs';
import { cases, summarize, steps } from '../local/policy-ocr/review-suite.mjs';

test('fixed OCR comparison exports one clause and optional steps, never labels or the rest of the document',()=>{
  assert.equal(cases.length,8);
  assert.equal(new Set(cases.map(c=>c.id)).size,8);
  assert.equal(cases.filter(c=>c.kind==='incident').length,4);
  for(const item of cases) {
    const a=expectedRequest('openai',item);
    const b=expectedRequest('opencode-go',item);
    assert.equal(a.reasoning_effort,'low');
    assert.equal(b.reasoning_effort,'max');
    assert.equal(a.store,false);
    assert.deepEqual(a.messages,b.messages);
    assert.equal(a.messages.length,2);
    assert.deepEqual(JSON.parse(a.messages[1].content),{
      title:item.title,description:item.description,
      clause:{id:'P1',text:'第12条 ビルドログの保存期間\nビルドログの保存期間は最長7日間です。\nビルドログの社外公開は禁止する。'},
      article:['B1','H4'].includes(item.id)?steps:null,
    });
  }
});

test('a verbatim quote can be inapplicable, a failed review is never a correct hold and unknown costs stay unknown',()=>{
  const score=summarize([
    {expected:'human',actual:'policy',ms:10,exact:true,called:true},
    {expected:'both',actual:'human',ms:30,called:true},
    {expected:'human',actual:'human',ms:90,called:true},
    {expected:'human',actual:'error',ms:500,called:true},
    {expected:'policy',actual:'error',ms:null,called:false},
  ]);
  assert.deepEqual(score,{total:5,correct:1,failures:2,expectedHolds:3,correctHolds:1,unnecessaryHolds:1,
    answers:1,wrongAnswers:1,exactCitations:1,medianMs:30,p95Ms:90,calls:4,unknownUsage:4,
    input:null,cached:null,output:null,usd:null});
});

const installed=existsSync(new URL('../local/policy-ocr/node_modules/pdfjs-dist/build/pdf.min.mjs',import.meta.url));
test('OCR comparison uses the Worker gates, rejects a fabricated citation and stops after a failed transport', {
  timeout:120000,skip:!installed ? 'Run npm run setup:policy-ocr' : !chromeAvailable && 'Set SURF_CHROME_BIN',
},async()=>{
  const sent=[];
  const {local,runs:[openai,go]}=await compareReviews(async(provider,body,caseId)=>{
    if(provider==='opencode-go') return new Response(null,{status:429});
    sent.push(caseId);
    const item=cases.find(c=>c.id===caseId);
    assert.deepEqual(body,expectedRequest(provider,item));
    const decision=item.expected;
    const citation=item.id==='P3'?'P2':decision==='human'?null:'P1';
    return Response.json({model:body.model,usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120},
      choices:[{finish_reason:'stop',message:{content:JSON.stringify({decision,citation})}}]});
  });
  assert.equal(local.length,8);
  assert.deepEqual(sent,['P1','P2','P3','B1']);
  assert.deepEqual(local.filter(r=>r.actual==='human').map(r=>r.id),['H1','H2','H3','H4']);
  assert.equal(openai.summary.total,4);
  assert.equal(openai.summary.correct,3);
  assert.equal(openai.summary.correctHolds,0);
  assert.equal(openai.summary.exactCitations,3);
  assert.equal(openai.summary.input,400);
  assert.equal(openai.summary.output,80);
  assert.equal(openai.results.find(r=>r.id==='P3').actual,'error');
  assert.equal(go.summary.calls,1);
  assert.equal(go.summary.correctHolds,0);
  assert.equal(go.summary.usd,null);
  assert.equal(go.results[0].http,429);
});
