import {start} from './runtime.mjs';
import {seedReviews,path,focus} from './policy-review-fixture.mjs';

const app=await start({port:Number(process.env.SURF_PORT??8819),outboundService:()=>new Response(null,{status:403})});
try {
  const {api,expired}=await seedReviews(app);
  const list=await api('admin',path);
  if(list.attention!==3 || (await api('admin',focus(expired))).articles.length!==1) throw Error(JSON.stringify(list));
  console.log('規程の期限と見直し（合成データ・一時保存・外部送信なし）');
  console.log('高橋 蓮　'+app.url.origin+'/#policies?view=reviews');
  console.log('青木 直樹　'+app.url.origin+'/#inbox');
}catch(error){
  await app.mf.dispose();
  throw error;
}
