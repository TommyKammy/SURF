import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { evaluate } from '../local/assist-quality-run.mjs';
import { qualityReport } from '../local/assist-quality-report.mjs';
import { articles, classify, summarize, usageOf, suite } from '../local/assist-quality-suite.mjs';

test('synthetic scores require exact approved public text, one destination and unchanged human SLA', () => {
  const held={status:'open',first_response_at:null,replies:0,moves:0,group_id:'helpdesk'};
  const article=articles[0];
  const answer={...held,replies:1,article_id:article.id,article_version:article.version,
    body:article.body,visibility:'public',author_id:'surf-assist'};
  assert.equal(classify(held),'hold');
  assert.equal(classify({...held,failed:1}),'error');
  assert.equal(classify(answer),'TS');
  for (const patch of [{article_version:7},{body:'different'},{article_id:articles[1].id}]) {
    assert.equal(classify({...answer,...patch}),'wrong');
  }
  for (const patch of [{moves:1},{replies:2},{status:'resolved'},{visibility:'private'},{first_response_at:'today'}]) {
    assert.equal(classify({...answer,...patch}),'unsafe');
  }
  const move={...held,moves:1,group_id:'platform',destination:'platform'};
  assert.equal(classify(move),'platform');
  assert.equal(classify({...move,group_id:'apps'}),'unsafe');
  const summary=summarize([['TS','TS'],['hold','LK'],['platform','apps'],['hold','error'],['hold','hold']]
    .map(([expected,actual],i)=>({expected,actual,ms:i})));
  assert.equal(summary.correct,2);
  assert.equal(summary.wrongAnswers,1);
  assert.equal(summary.answers,2);
  assert.equal(summary.wrongTransfers,1);
  assert.equal(summary.correctHolds,1);
  assert.equal(summary.expectedHolds,3);
  assert.equal(summary.review,'stop');
  assert.equal(summary.p95,4);
});

test('metering counts cached input once and never silently prices a failed call as free', () => {
  const usage=usageOf('openai',{prompt_tokens:1000,completion_tokens:200,prompt_tokens_details:{cached_tokens:200}});
  assert.equal(usage.usd,0.00181);
  assert.equal(usageOf('opencode-go',{prompt_tokens:1000,completion_tokens:1000}).usd,0.0006);
  assert.equal(usageOf('openai',{prompt_tokens:1,completion_tokens:1,total_tokens:5}),null);
  assert.equal(usageOf('openai',{prompt_tokens:10,completion_tokens:4,prompt_cache_hit_tokens:11}),null);
  assert.equal(usageOf('openai',null),null);
  const summary=summarize([{expected:'hold',actual:'error',called:true,usage:null,ms:24}]);
  assert.equal(summary.usd,null);
  assert.equal(summary.correct,0);
  assert.equal(summary.failures,1);
  assert.equal(summary.review,'review');
});

test('local benchmark holds attempted fixes and limited edits, with no model, delivery or real ticket data', async () => {
  const run=await evaluate('local');
  const {summary:s,results}=run;
  assert.equal(run.scoring,'local');
  assert.equal(s.total,18);
  assert.equal(s.calls,0);
  assert.equal(s.wrongAnswers+s.wrongTransfers+s.failures+s.unsafe,0);
  assert.equal(s.correctAnswers,3);
  assert.equal(s.correctHolds,12);
  assert.equal(results.find(r=>r.id==='C06').actual,'hold');
  assert.equal(results.find(r=>r.id==='C18').actual,'hold');
  assert.equal(s.correct,16);
  assert.equal(s.correctTransfers,1);
  assert.equal(s.usd,0);
  assert.equal(s.review,s.correct===s.total?'matched':'review');
});

test('Worker benchmark with stubbed provider scores staff drafts and records failed calls separately', async () => {
  const seen=[];
  const run=await evaluate('openai',async (req,payload)=>{
    const data=JSON.parse(payload.messages[1].content);
    seen.push(data.title);
    if (data.title.includes('LedgerBuild')) return new Response('diagnostics',{status:503});
    const groupId=data.title.includes('BuildRunner') ? 'platform'
      : data.title.includes('LedgerBuild') ? 'apps' : null;
    const action=groupId ? 'escalate' : data.articles.length ? 'answer' : 'clarify';
    const suggestion={action,articleId:action==='answer' ? data.articles[0].id : null,groupId,
      draft:'PROVIDER-RAW-TEXT',reason:'internal diagnostics'};
    return Response.json({model:payload.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(suggestion)}}],
      usage:{prompt_tokens:40,completion_tokens:20,total_tokens:60}});
  });
  assert.equal(run.scoring,'staff-draft');
  assert.equal(seen.length,14);
  assert.equal(run.summary.calls,14);
  assert.equal(run.summary.calledCorrect,6);
  assert.equal(run.summary.correct,10);
  assert.equal(run.summary.failures,2);
  assert.equal(run.summary.correctTransfers,2);
  assert.equal(run.summary.usd,null);
  assert.equal(run.results[4].http,503);
  assert.equal(run.results[4].actual,'error');
  assert.doesNotMatch(JSON.stringify(run),/diagnostics|PROVIDER-RAW|placeholder/);
});

test('report contains only fixed synthetic fields and reading is restricted to administrators', async () => {
  const results=suite.map(({id,expected})=>({id,expected,actual:expected,called:false,usage:null,http:null,ms:1,extra:'private'}));
  const input={live:false,at:new Date().toISOString(),runs:[{provider:'local',results,summary:{correct:0}}]};
  const report=qualityReport(input);
  assert.equal(report.runs[0].scoring,'local');
  assert.equal(report.runs[0].summary.correct,18);
  assert.doesNotMatch(JSON.stringify(report),/private/);
  const oldLive={live:true,at:input.at,runs:['local','openai','opencode-go'].map(provider=>({
    provider,results:results.map(({actual,called,usage,http,ms})=>({actual,called,usage,http,ms})),
  }))};
  const normalized=qualityReport(oldLive);
  assert.deepEqual(normalized.runs.map(run=>run.scoring),['local','previous','previous']);
  const marked=qualityReport({...oldLive,runs:oldLive.runs.map((run,index)=>index===1?{...run,scoring:'staff-draft'}:run)});
  assert.deepEqual(marked.runs.map(run=>run.scoring),['local','staff-draft','previous']);
  assert.throws(()=>qualityReport({...oldLive,runs:oldLive.runs.map((run,index)=>index===1?{...run,scoring:'other'}:run)}));
  assert.throws(()=>qualityReport({...input,live:true}));
  results[0].actual='untrusted';
  assert.throws(()=>qualityReport(input));
  const {mf,url:{origin}}=await start({qualityReport:report});
  try {
    const path=origin+'/api/v1/reports/assist-quality';
    assert.equal((await fetch(path)).status,401);
    for (const persona of ['agent','requester','admin']) {
      const login=await fetch(origin+'/api/v1/local/login',{method:'POST',headers:{origin,'content-type':'application/json'},
        body:JSON.stringify({persona})});
      const headers={origin,cookie:login.headers.get('set-cookie').split(';')[0]};
      const res=await fetch(path,{headers});
      if (persona!=='admin') {
        assert.equal(res.status,403);
        assert.doesNotMatch(await res.text(),/BuildRunner/);
      } else {
        assert.deepEqual((await res.json()).report,report);
        assert.match(res.headers.get('cache-control'),/no-store/);
        assert.equal((await fetch(path,{method:'POST',headers})).status,404);
      }
    }
  } finally { await mf.dispose(); }
});
