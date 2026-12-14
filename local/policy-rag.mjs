import { mkdir, writeFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { evaluateRag } from './policy-rag-run.mjs';

const report=await evaluateRag();
const root=new URL('../.local/',import.meta.url);
await mkdir(root,{recursive:true});
const temp=new URL(randomUUID()+'.tmp',root);
await writeFile(temp,JSON.stringify(report,null,2)+'\n',{mode:0o600,flag:'wx'});
await rename(temp,new URL('policy-rag.json',root));
console.table(report.rows.map(({id,kind,expected,actual,found,correct})=>({id,kind,expected,actual,found:found.join(', '),correct})));
console.log(report.summary);
console.log('.local/policy-rag.json');
if(report.summary.total!==report.summary.correct) process.exitCode=1;
