import { mkdir, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { rates } from '../../src/assist-rates.ts';
import { assistConfig } from '../assist-config.mjs';
import { sendTrial } from '../assist-transport.mjs';
import { compareReviews } from './review-run.mjs';
import { cases } from './review-suite.mjs';

const live=process.argv[2]==='--live';
if(process.argv.length!==2+Number(live)) throw Error('Usage: npm run assist:ocr-compare [-- --live]');
const config=live ? assistConfig() : null;
const attempts={openai:0,'opencode-go':0};
if(cases.length!==8 || (live && (!config.openai || !config['opencode-go']))) throw Error('Check suite or keys');
const at=new Date().toISOString();
const run=await compareReviews(async(provider,body,caseId)=>{
  if(!Object.hasOwn(attempts,provider) || attempts[provider]>=8) return new Response(null,{status:403});
  const index=attempts[provider]++;
  // Offline replay only covers cases that pass the local gate. It is not a quality measurement.
  if(!live) {
    const decision=cases.find(c=>c.id===caseId).expected;
    const content=JSON.stringify({decision,citation:decision==='human'?null:'P1'});
    return Response.json({model:body.model,choices:[{finish_reason:'stop',message:{content}}]});
  }
  console.log(provider+' '+(index+1)+'/8');
  return sendTrial(provider,config[provider],body);
});
const report={suite:'ocr-dev-v2',at,live,rates,cases,...run};
const root=new URL('../../.local/',import.meta.url);
await mkdir(root,{recursive:true});
const name='ocr-compare-'+(live?'live':'replay')+'.json';
const temp=new URL(randomUUID()+'.tmp',root);
await writeFile(temp,JSON.stringify(report,null,2)+'\n',{mode:0o600,flag:'wx'});
await rename(temp,new URL(name,root));
console.log((live?'Live':'Offline replay only')+' .local/'+name);
const held=run.local.filter(r=>r.actual==='human');
console.log('Local holds excluded from provider scores',held.map(r=>r.id));
if(held.some(r=>r.expected!=='human')) process.exitCode=1;
for(const {provider,summary,results} of run.runs) {
  console.log(JSON.stringify({provider,summary,exceptions:results.filter(r=>r.actual!==r.expected || r.exact===false)}));
  if(summary.failures || summary.exactCitations!==summary.answers || (live && summary.unknownUsage)
    || summary.correct!==summary.total) process.exitCode=1;
}
