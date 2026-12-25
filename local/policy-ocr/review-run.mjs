import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { defaultModels, efforts, endpoints, policyReviewRequest } from '../../src/assist-provider.ts';
import { start } from '../runtime.mjs';
import { approveAssist } from '../assist-approval.mjs';
import { openCase } from '../assist-regulations-fixture.mjs';
import { buildLines, seedBuildScan } from './assisted.mjs';
import { cases, steps, summarize } from './review-suite.mjs';

const providers=['openai','opencode-go'];
const quote=buildLines.slice(0,3).join('\n');
const citation=quote+'\n【開発環境運用規程 / OCR-029 / 1.0 (#1) / 第12条】';

export function expectedRequest(provider,item) {
  return policyReviewRequest(provider,defaultModels[provider],{
    title:item.title,description:item.description,clause:{id:'P1',text:quote},article:item.article,
  });
}

function classify(result,scan,articleId) {
  const s=result.suggestion;
  if(result.status!=='ready' || !s) return {actual:'error',exact:null};
  if(s.action==='escalate' && s.draft==='' && !s.article) return {actual:'human',exact:null};
  assert.equal(s.action,'answer');
  const exact=s.policy?.id===scan.id && s.policy.sha===scan.sha && s.policy.ordinal===1 &&
    s.policy.quote===quote && s.policy.article==='第12条' && s.policy.revision===1 &&
    (!s.article || (s.article.id===articleId && s.article.version===1)) &&
    s.draft===(s.article ? steps+'\n\n' : '')+citation;
  return {actual:s.article?'both':'policy',exact};
}

export async function compareReviews(transport) {
  // No credentials in the Worker. Only allow the current approved example once.
  let active,violation=false;
  const outboundService=async request=>{
    const trial=active;
    // Consume the one-shot permission before the first asynchronous read.
    active=null;
    if(!trial || request.method!=='POST' || request.url!==endpoints[trial.provider] ||
      !isDeepStrictEqual(await request.json().catch(()=>null),trial.body)) {
      violation=true;
      return new Response(null,{status:403});
    }
    trial.called=true;
    try {
      const response=await transport(trial.provider,trial.body,trial.caseId);
      trial.http=response.status;
      return response;
    } catch {
      trial.http=null;
      return new Response(null,{status:502});
    }
  };
  const app=await start({outboundService,assist:{enabled:true,openai:'placeholder','opencode-go':'placeholder'}});
  try {
    const scan=await seedBuildScan(app);
    const {api,request}=scan;
    for(const provider of providers) await approveAssist(api, provider, ['policy']);
    const runs=providers.map(provider=>({provider,model:defaultModels[provider],effort:efforts[provider],results:[]}));
    const local=[];
    const {kind,title,description}=cases[0];
    const denied=await openCase(api,{kind,title,description,externalAssist:providers});
    assert.deepEqual(denied.availableProviders,[]);
    assert.equal((await request('agent',denied.path+'/assist',{provider:'openai',policyRunId:denied.suggestion.id})).status,403);
    const tickets=[denied.id];
    let articleId;
    const stopped=new Set();
    for(const [index,item] of cases.entries()) {
      if(item.article && !articleId) {
        const article=await api('admin','articles',{title:'BuildRunner ジョブの操作',body:steps,
          category:'IT/開発',visibility:'company',publication:'publish'});
        articleId=article.targetId;
      }
      // Separate tickets avoid one model's decision influencing the other.
      for(const run of index%2 ? [...runs].reverse() : runs) {
        const {provider}=run;
        const row={id:item.id,expected:item.expected};
        const ticket=await openCase(api,{kind:item.kind,title:item.title,description:item.description,
          externalAssist:[provider],policyAssist:true});
        tickets.push(ticket.id);
        const before=classify(ticket,scan,articleId);
        if(!local.some(r=>r.id===item.id)) local.push({...row,...before});
        assert.ok(!violation);
        // A local hold is not a model decision and cannot authorize export.
        if(before.actual==='human') {
          assert.deepEqual(ticket.availableProviders,[]);
          assert.equal(ticket.suggestion.policies?.[0]?.quote,quote);
          continue;
        }
        assert.deepEqual(before,{actual:item.article?'both':'policy',exact:true},item.id+' local evidence');
        assert.deepEqual(ticket.availableProviders,[provider]);
        if(stopped.has(provider)) {
          run.results.push({...row,actual:'error',exact:null,called:false,ms:null,http:null,usage:null});
          continue;
        }
        const trial={provider,caseId:item.id,body:expectedRequest(provider,item),called:false,http:null};
        active=trial;
        const startMs=performance.now();
        const result=await api('agent',ticket.path+'/assist',{provider,policyRunId:ticket.suggestion.id});
        const ms=Math.round(performance.now()-startMs);
        active=null;
        assert.ok(!violation && trial.called,item.id+' unexpected provider request');
        assert.equal(result.provider,provider);
        assert.equal(result.model,run.model);
        assert.equal(result.effort,run.effort);
        const outcome=classify(result,scan,articleId);
        const usage=await app.db.prepare(`SELECT u.input,u.cached,u.output,u.usd FROM assist_api_usage u
          JOIN ticket_assist_runs s ON s.id=u.request_id WHERE s.ticket_id=? AND u.provider=? AND u.purpose='draft'`)
          .bind(ticket.id,provider).first();
        assert.ok(usage);
        run.results.push({...row,...outcome,called:true,ms,http:trial.http,usage:usage.usd===null?null:usage});
        // Do not keep spending on an unavailable provider.
        if(trial.http!==200) stopped.add(provider);
      }
    }
    assert.ok(!violation);
    for(const table of ['replies','assist_escalations']) {
      assert.equal(await app.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ticket_id IN (SELECT value FROM json_each(?))`)
        .bind(JSON.stringify(tickets)).first('n'),0);
    }
    return {sha:scan.sha,local,runs:runs.map(run=>({...run,summary:summarize(run.results)}))};
  } finally { await app.mf.dispose(); }
}
