import { mkdir, writeFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { evaluateLanguage } from './policy-language-run.mjs';

const [selected,...extra]=process.argv.slice(2);
if(extra.length || (selected && !['development','validation'].includes(selected)))
  throw Error('Usage: npm run assist:policy-language [-- development|validation]');
const root=new URL('../.local/',import.meta.url);
await mkdir(root,{recursive:true});
for(const split of selected?[selected]:['development','validation']) {
  const report=await evaluateLanguage(split);
  const temp=new URL(randomUUID()+'.tmp',root);
  await writeFile(temp,JSON.stringify({...report,at:new Date().toISOString()},null,2)+'\n',{mode:0o600,flag:'wx'});
  await rename(temp,new URL('policy-language-'+split+'.json',root));
  console.log(split,report.summary);
  for(const r of report.rows.filter(r=>!r.correct)) console.log(r.id,r.group,r.expected,r.wanted,'=>',r.actual,r.found,r.issue);
  if(report.summary.failures || report.summary.wrongAnswers) process.exitCode=1;
}
