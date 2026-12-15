import assert from 'node:assert/strict';
import {start} from './runtime.mjs';
import {seed,input} from './reply-quality-fixture.mjs';

const demo=process.argv.includes('--demo');
let calls=0,keep=false;
const app=await start({port:demo?Number(process.env.SURF_PORT??8831):0,
  outboundService:()=>{calls++;return new Response(null,{status:403});}});
try {
  const {read,record,api}=await seed(app);
  const {entries,totals}=await read();
  assert.deepEqual(totals,{minimum:5,percent:40,replies:12,responded:10,selfResolved:6,alerts:2});
  await record(input(entries.find(e=>e.source==='article')));
  await record(input(entries.find(e=>e.source==='policy'),'expected'));
  const {counts}=await read();
  assert.deepEqual(counts,{pending:2,active:1,done:1});
  assert.equal((await api('admin','assist/mode')).mode,'normal');
  assert.equal(calls,0);
  console.log({totals,counts,calls});
  if(demo) console.log('合成事例・高橋 蓮',app.url.origin+'/#reports?view=monitor&scope=normal');
  keep=demo;
} finally {if(!keep) await app.mf.dispose();}
