import assert from 'node:assert/strict';
import {start} from './runtime.mjs';
import {client} from './assist-shadow-fixture.mjs';
import {publish,toggle,open,camera,stay} from './policy-auto-fixture.mjs';

const demo=process.argv[2]==='--demo';
let calls=0,keep=false;
const app=await start({port:demo?Number(process.env.SURF_PORT??8827):0,
  outboundService:()=>{calls++;return new Response(null,{status:403});}});
try {
  const {api}=await client(app);
  const cam=await publish(api);
  const facility=await publish(api,stay,{code:'STAY',title:'宿泊施設規程'});
  await toggle(api,cam);
  await toggle(api,facility);
  const hotel={title:'ゲストハウスの利用期間',description:'期間を教えてください。',kind:'incident'};
  const scenarios=[
    ['返納場所',{},camera],
    ['利用期間',hotel,stay],
    ['時間外の質問',{description:'夜間でも返納できますか？'}],
    ['有人対応の希望',{description:'担当者に確認したいです。'}],
    ['誤字',{title:'ビデオカメレの返納場所'}],
    ['高優先度',{...hotel,urgency:3,impact:3}],
    ['複数の質問',{title:'ビデオカメラの返納場所と貸出期間'}],
    ['例外の確認',{...hotel,description:'夜勤者も同じ期間ですか？'}],
  ];
  if(demo) {
    console.log('合成事例・一時保存。佐藤 美咲でチケット、高橋 蓮で条文の設定を確認できます。');
    console.log('管理画面',app.url.origin+'/#policies/'+cam.id);
  }
  let answered=0;
  for(const [label,fields,expected] of scenarios) {
    const t=await open(api,fields);
    assert.equal(t.replies.length,expected?1:0,label);
    if(expected) {
      const policy=expected===camera?cam:facility;
      const reply=t.replies[0];
      assert.equal(reply.body,expected+'\n【'+policy.title+' / '+policy.code+' / 1.0 (#1) / '+expected.split('（')[0]+'】');
      assert.equal(reply.policySource.id,policy.id);
      assert.equal(reply.auto_reply,true);
      answered++;
    }
    assert.equal(t.ticket.status,'open');
    assert.equal(await app.db.prepare('SELECT first_response_at FROM ticket_sla WHERE ticket_id=?').bind(t.id).first('first_response_at'),null);
    console.log(label,expected?'自動返信':'保留',demo?app.url.origin+'/#tickets?id='+t.id:'');
  }
  assert.equal(calls,0);
  console.log({answered,held:scenarios.length-answered,calls});
  keep=demo;
} finally {if(!keep) await app.mf.dispose();}
