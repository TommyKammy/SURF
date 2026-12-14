import { seedGaps } from './assist-gaps-fixture.mjs';
import { start } from './runtime.mjs';

const app=await start({port:Number(process.env.SURF_PORT ?? 8810),outboundService:()=>new Response(null,{status:403})});
try {
  const {api}=await seedGaps(app);
  const {groups}=await api('agent','reports/gaps');
  console.log('SURF ナレッジ改善（合成事例、外部送信なし）');
  console.log('青木 直樹  '+app.url.origin+'/#reports?view=gaps');
  console.log(groups.map(g=>[g.terms,g.status,g.count]));
} catch(error) {
  await app.mf.dispose();
  throw error;
}
