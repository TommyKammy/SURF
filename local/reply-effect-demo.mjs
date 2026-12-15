import assert from 'node:assert/strict';
import {start} from './runtime.mjs';
import {seed} from './reply-effect-fixture.mjs';

const demo=process.argv.includes('--demo');
let calls=0,keep=false;
const app=await start({port:demo?Number(process.env.SURF_PORT??8832):0,
  outboundService:()=>{calls++;return new Response(null,{status:403});}});
try {
  const {inspect,article,policy}=await seed(app);
  const a=await inspect(article),p=await inspect(policy);
  assert.deepEqual(a.before.metrics.help,[2,5]);
  assert.deepEqual(a.after.metrics.help,[0,5]);
  assert.deepEqual(p.before.metrics.reopen,[2,5]);
  assert.deepEqual(p.after.metrics.reopen,[0,5]);
  assert.equal(calls,0);
  console.log({help:[a.before.metrics.help,a.after.metrics.help],reopen:[p.before.metrics.reopen,p.after.metrics.reopen],calls});
  if(demo) console.log('合成事例・高橋 蓮',app.url.origin+'/#reports?view=monitor&scope=normal&stage=active');
  keep=demo;
} finally {if(!keep) await app.mf.dispose();}
