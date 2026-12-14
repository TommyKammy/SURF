import {start} from './runtime.mjs';
import {seedLinks,links} from './policy-link-fixture.mjs';

const app=await start({port:Number(process.env.SURF_PORT??8820),outboundService:()=>new Response(null,{status:403})});
try {
  const {api,id,next}=await seedLinks(app);
  const issues=await api('agent',links+'?stale=1');
  if(issues.items.length!==1||issues.items[0].id!==id)throw Error(JSON.stringify(issues));
  console.log('合成データ・一時保存・外部送信なし');
  console.log('青木 直樹　'+app.url.origin+'/#policies?view=links&stale=1');
  console.log('参照記事　'+app.url.origin+'/#knowledge?id='+id);
  console.log('高橋 蓮　'+app.url.origin+'/#policies?view=reviews&focus='+next);
}catch(error){
  await app.mf.dispose();
  throw error;
}
