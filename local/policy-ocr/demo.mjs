import { start } from '../runtime.mjs';
import { seedOCR } from './assisted.mjs';

const app=await start({
  port:Number(process.env.SURF_PORT ?? 8823),
  outboundService:()=>new Response(null,{status:403}),
});
try {
  const {id,ticket}=await seedOCR(app);
  console.log('SURF OCR と一次回答（合成 PDF・一時保存・ローカル照合）');
  console.log('青木 直樹　未送信の一次回答案　'+app.url.origin+'/#tickets?id='+ticket.id);
  console.log('貸与端末運用規程　第12条　'+app.url.origin+'/#policies/'+id+'?view=search&clause=1');
} catch(error) {
  await app.mf.dispose();
  throw error;
}
