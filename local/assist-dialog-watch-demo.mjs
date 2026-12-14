import { start } from './runtime.mjs';
import { seedDialogueWatch } from './assist-dialog-watch.mjs';
import { loadComparison } from './assist-dialog-comparison.mjs';

const dialogComparison=await loadComparison();
const app=await start({port:Number(process.env.SURF_PORT ?? 8809),dialogComparison,
  monitorDemo:true,outboundService:()=>new Response(null,{status:403})});
try {
  await seedDialogueWatch(app);
  console.log('SURF 対話の品質（合成事例・外部送信なし）');
  console.log('高橋 蓮  '+app.url.origin+'/#reports?view=monitor');
} catch(error) {
  await app.mf.dispose();
  throw error;
}
