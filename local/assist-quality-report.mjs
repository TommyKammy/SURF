import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { models, efforts, rates, suite, summarize, usageOf } from './assist-quality-suite.mjs';

function scoringOf(provider, scoring) {
  if (provider==='local') {
    if (scoring!==undefined && scoring!=='local') throw Error('Invalid scoring');
    return 'local';
  }
  if (scoring===undefined || scoring==='previous') return 'previous';
  if (scoring==='staff-draft') return 'staff-draft';
  throw Error('Invalid scoring');
}

// The local server accepts only this exact synthetic suite. Rebuild the
// public object instead of passing arbitrary JSON or model output through.
export function qualityReport({at,live,runs}) {
  if (typeof live!=='boolean' || new Date(at).toISOString()!==at) throw Error('Invalid run');
  const providers=live ? ['local','openai','opencode-go'] : ['local'];
  if (runs.length!==providers.length) throw Error('Incomplete evaluation');
  const cases=suite.map(({id,title,description,expected})=>({id,title,description,expected}));
  const safe=providers.map((provider,i)=>{
    const run=runs[i];
    if (run.provider!==provider || run.results.length!==cases.length) throw Error('Invalid comparison');
    const scoring=scoringOf(provider,run.scoring);
    const results=cases.map(({id,expected},index)=>{
      const {actual,called,usage,http,ms}=run.results[index];
      if (!['TS','LK','platform','apps','hold','error','unsafe','wrong','other'].includes(actual)
        || typeof called!=='boolean' || (provider==='local' && called) || !Number.isSafeInteger(ms) || ms<0
        || (http!==null && (!called || !Number.isInteger(http) || http<100 || http>599))) throw Error('Invalid observation');
      const counters=called && usage ? usageOf(provider,{prompt_tokens:usage.input,completion_tokens:usage.output,
        prompt_tokens_details:{cached_tokens:usage.cached}}) : null;
      return {id,expected,actual,called,usage:counters,http,ms};
    });
    return {provider,scoring,model:models[provider],effort:efforts[provider] ?? null,results,summary:summarize(results)};
  });
  return {suite:'dev-support-v1',at,live,rates,cases,runs:safe};
}

export async function loadQualityReport() {
  for (const name of ['live','local']) {
    const file=new URL('../.local/assist-quality-'+name+'.json',import.meta.url);
    try {
      const data=JSON.parse(await readFile(file,'utf8'));
      const report=qualityReport(data);
      const legacy={...report,runs:report.runs.map(({scoring,...run})=>run)};
      if (report.live===(name==='live') && (isDeepStrictEqual(data,report)||isDeepStrictEqual(data,legacy))) {
        return report;
      }
    } catch (error) {
      if (error.code==='ENOENT') continue;
    }
    console.warn('Ignoring an invalid or outdated SURF quality report.');
  }
  return null;
}
