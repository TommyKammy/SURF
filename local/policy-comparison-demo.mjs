import {start} from './runtime.mjs';
import {seedComparison} from './policy-comparison-fixture.mjs';

const app=await start({port:Number(process.env.SURF_PORT ?? 8815),outboundService:()=>new Response(null,{status:403})});
try {
  const cases=await seedComparison(app);
  console.log('青木 直樹でログイン（合成チケット・一時保存・外部送信なし）');
  for(const [i,{id,suggestion:s}] of cases.entries()){
    if(s?.policies?.length!==2 || !!s.draft!==(i===0)) throw Error('Unexpected comparison '+i);
    console.log(s.reason,app.url.origin+'/#tickets?id='+id);
  }
} catch(error) {
  await app.mf.dispose();
  throw error;
}
