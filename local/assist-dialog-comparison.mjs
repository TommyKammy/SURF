import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { models, efforts, summarize, usageOf } from './assist-quality-suite.mjs';
import { dialogueScores, scenarios } from './assist-dialog-suite.mjs';

// Project fixed names and numeric scores only. Neither the local report
// nor a provider can supply markup, case text or group names to the UI.
export function comparison({at,live,baseline,runs}) {
  const providers=live?['local','openai','opencode-go']:['local'];
  if (typeof live!=='boolean' || new Date(at).toISOString()!==at || providers.length!==runs.length)
    throw Error('Invalid dialogue evaluation');
  const line=(name,s)=>{
    const {total,correct,wrongAnswers,wrongTransfers,unnecessary,missing,resolvedOverall,calls,p95}=s;
    if (total!==scenarios.length || ![correct,wrongAnswers,wrongTransfers,unnecessary,missing,resolvedOverall,calls]
      .every(x=>Number.isSafeInteger(x)&&x>=0&&x<=total) || !Number.isSafeInteger(p95) || p95<0)
      throw Error('Invalid dialogue metrics');
    return {name,total,correct,wrongAnswers,wrongTransfers,unnecessary,missing,resolvedOverall,calls,p95};
  };
  const rows=[line('direct',baseline)];
  for(const [index,provider] of providers.entries()) {
    const run=runs[index];
    if (run.provider!==provider || run.model!==models[provider] || run.effort!==(efforts[provider]??null)
      || run.results.length!==scenarios.length) throw Error('Invalid dialogue model');
    const results=scenarios.map(({id,expected,questions,outcome},i)=>{
      const r=run.results[i];
      if (r.id!==id || r.expected!==expected || !isDeepStrictEqual(r.planned,questions)
        || !['TS','LK','platform','apps','hold','error','unsafe','wrong','other'].includes(r.actual)
        || r.outcome!==(r.actual===expected?outcome??null:null)
        || !Array.isArray(r.questions) || r.questions.length>2 || r.questions.some(q=>!['service','symptom'].includes(q))
        || typeof r.called!=='boolean' || (provider==='local' && r.called) || !Number.isSafeInteger(r.ms) || r.ms<0)
        throw Error('Invalid dialogue observation');
      const usage=r.called && r.usage?usageOf(provider,{prompt_tokens:r.usage.input,completion_tokens:r.usage.output,
        prompt_tokens_details:{cached_tokens:r.usage.cached}}):null;
      return {...r,usage};
    });
    const summary={...summarize(results),...dialogueScores(results)};
    if (!isDeepStrictEqual(summary,run.summary)) throw Error('Inconsistent dialogue metrics');
    rows.push(line(provider==='local'?provider:models[provider]+' · '+efforts[provider],summary));
  }
  return {at,live,rows};
}

export async function loadComparison() {
  for (const mode of ['live','local']) {
    try {
      const file=new URL('../.local/assist-dialog-'+mode+'.json',import.meta.url);
      const data=JSON.parse(await readFile(file,'utf8'));
      if (data.live===(mode==='live')) return comparison(data);
    } catch (error) {
      if (error.code!=='ENOENT') console.warn('Skipping invalid dialogue comparison');
    }
  }
  return null;
}
