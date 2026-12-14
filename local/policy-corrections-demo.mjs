import {start} from './runtime.mjs';
import {setupReplySafety,repair} from './policy-reply-fixture.mjs';

const app=await start({port:Number(process.env.SURF_PORT??8818),outboundService:()=>new Response(null,{status:403})});
try {
  const {open,api,id,change}=await setupReplySafety(app);
  await open();
  await open({kind:'incident'});
  await open({title:'PaperDesk PD405'});
  await change();
  await open();
  await repair(api,id);
  const report=await api('agent','policies/corrections');
  if(report.total!==2) throw Error('Expected two previous replies: '+JSON.stringify(report));
  console.log('合成データ・一時保存・外部送信なし　青木 直樹　'+app.url.origin+'/#policies?view=corrections');
}catch(error){
  await app.mf.dispose();
  throw error;
}
