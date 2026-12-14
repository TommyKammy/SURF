import { start } from './runtime.mjs';
import { seedRegulations } from './assist-regulations-fixture.mjs';

const app=await start({port:Number(process.env.SURF_PORT ?? 8813),outboundService:()=>new Response(null,{status:403})});
try {
  const {id}=await seedRegulations(app);
  console.log('規程とナレッジを引用する回答案（合成データ・一時保存・外部送信なし）');
  console.log('青木 直樹　'+app.url.origin+'/#tickets?id='+id);
} catch(error) {
  await app.mf.dispose();
  throw error;
}
