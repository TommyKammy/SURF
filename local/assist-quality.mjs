// The only live entry point. No dataset argument, no retries, no general
// proxy and no external model credentials in the disposable Worker.
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { endpoints } from '../src/assist-provider.ts';
import { sendTrial } from './assist-transport.mjs';
import { assistConfig } from './assist-config.mjs';
import { evaluate } from './assist-quality-run.mjs';
import { qualityReport } from './assist-quality-report.mjs';

const dialogue=process.argv[2]==='--dialogue';
const args=process.argv.slice(dialogue?3:2);
const live=args[0]==='--live';
if (args.length !== Number(live)) throw Error('Usage: npm run assist:quality [-- --dialogue] [-- --live]');
if (live && dialogue) throw Error('Dialogue evaluation uses local rules only');
const config = live ? assistConfig() : null;
if (live && (!config.openai || !config['opencode-go'])) throw Error('Both trial keys are required');
function transport(provider) {
  let remaining=18;
  return async (request, body) => {
    if (request.url!==endpoints[provider] || request.method!=='POST' || remaining--<=0) {
      return new Response(null,{status:403});
    }
    return sendTrial(provider,config[provider],body);
  };
}

const report={at:new Date().toISOString(),live,runs:[]};
if (dialogue) {
  report.baseline=(await evaluate('local',undefined,'direct')).summary;
  console.log(JSON.stringify({baseline:report.baseline}));
}
for (const provider of live && !dialogue ? ['local','openai','opencode-go'] : ['local']) {
  const run=await evaluate(provider,provider==='local' ? undefined : transport(provider),dialogue?'dialogue':'intake');
  report.runs.push(run);
  console.log(JSON.stringify({provider,...run.summary,exceptions:run.results.filter(r=>r.actual!==r.expected || String(r.planned)!==String(r.questions))}));
  if ((dialogue && (run.summary.unnecessary || run.summary.missing || run.summary.correct!==run.summary.total)) || run.summary.failures || run.summary.unsafe || run.summary.wrongAnswers || run.summary.wrongTransfers
    || run.summary.usd===null || (provider!=='local' && !run.summary.calls)) process.exitCode=1;
}
const root=new URL('../.local/',import.meta.url);
await mkdir(root,{recursive:true});
const filename=(dialogue?'assist-dialog':'assist-quality')+(live?'-live.json':'-local.json');
const temp=new URL(randomUUID()+'.tmp',root);
await writeFile(temp, JSON.stringify(dialogue?report:qualityReport(report),null,2)+'\n',{mode:0o600,flag:'wx'});
await rename(temp,new URL(filename,root));
console.log('Report: .local/'+filename);
