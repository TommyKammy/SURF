import { start } from './runtime.mjs';
import { seedMonitor, simulated } from './assist-monitor-fixture.mjs';

const app=await start({port:Number(process.env.SURF_PORT ?? 8807),monitorDemo:true,...simulated});
try {
  await seedMonitor(app);
  console.log('SURF 運用品質（合成事例、応答とトークン数は模擬、外部通信なし）');
  console.log('高橋 蓮  '+app.url.origin+'/#reports?view=monitor');
} catch(error) {
  await app.mf.dispose();
  throw error;
}
