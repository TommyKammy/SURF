import {start} from './runtime.mjs';
import {setupReplySafety} from './policy-reply-fixture.mjs';

const app=await start({port:Number(process.env.SURF_PORT??8817),outboundService:()=>new Response(null,{status:403})});
try{
  const {change,open}=await setupReplySafety(app);
  await change();
  const held=await open();
  const answered=await open({title:'PaperDesk PD405',kind:'incident'});
  if(held.reply!=='policy_impact' || held.replies.length || answered.replies.length!==1)
    throw Error(JSON.stringify([held.reply,answered.reply]));
  console.log('規程改訂と自動返信の停止・復旧（合成データ・一時保存・外部送信なし）');
  console.log('青木 直樹　'+app.url.origin+'/#policies?view=impact');
  console.log('高橋 蓮　'+app.url.origin+'/#automation');
  console.log('停止対象　'+app.url.origin+'/#tickets?id='+held.ticket.id);
}catch(error){
  await app.mf.dispose();
  throw error;
}
