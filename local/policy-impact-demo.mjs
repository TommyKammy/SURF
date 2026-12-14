import {start} from './runtime.mjs';
import {seedImpact} from './policy-impact-fixture.mjs';

const app=await start({port:Number(process.env.SURF_PORT??8816),outboundService:()=>new Response(null,{status:403})});
try {
  const {api}=await seedImpact(app);
  const report=await api('agent','policies/impact');
  if(report.total!==3) throw Error('Missing impact cases');
  console.log('青木 直樹で記事を見直し、高橋 蓮でレビュー（合成データ・一時保存・外部送信なし）');
  console.log(app.url.origin+'/#policies?view=impact');
} catch(error) {
  await app.mf.dispose();
  throw error;
}
