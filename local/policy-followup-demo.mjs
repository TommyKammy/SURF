import assert from 'node:assert/strict';
import {start} from './runtime.mjs';
import {client} from './assist-shadow-fixture.mjs';
import {seed} from './policy-followup-fixture.mjs';

const demo=process.argv[2]==='--demo';
let calls=0,keep=false;
const app=await start({port:demo?Number(process.env.SURF_PORT??8828):0,
  outboundService:()=>{calls++;return new Response(null,{status:403});}});
try {
  const {api}=await client(app);
  const {cases}=await seed(api);
  const {total,policies}=await api('admin','reports/assist?source=policy');
  assert.equal(policies.length,2);
  assert.deepEqual(total,{replies:6,confirmed:2,selfResolved:1,reopened:1,transferred:1,helpdesk:1,
    humanRequested:2,unconfirmed:2,selfResolutionRate:16.7,handoffRate:33.3,transferRate:16.7,reopenRate:50});
  if(demo) console.log('一時データです。佐藤 美咲でチケット、高橋 蓮で実績と転送設定を確認できます。');
  for(const [index,{id,label}] of cases.entries()) {
    const {ticket}=await api('requester','tickets/'+id);
    const follow=ticket.assist_followup;
    assert.equal(follow.canRespond,index<2);
    assert.equal(follow.reopened,index===5);
    assert.equal(ticket.group_id,index===3?'platform':'helpdesk');
    assert.equal(ticket.status,index===2?'resolved':'open');
    console.log(label,demo?app.url.origin+'/#tickets?id='+id:'OK');
  }
  assert.equal(calls,0);
  console.log({total,calls});
  if(demo) {
    console.log('規程別の実績',app.url.origin+'/#reports?view=assist&source=policy');
    console.log('転送設定',app.url.origin+'/#automation');
  }
  keep=demo;
} finally {if(!keep) await app.mf.dispose();}
