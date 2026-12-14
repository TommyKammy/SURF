import { start } from './runtime.mjs';
import { seedAssistShadow } from './assist-shadow-fixture.mjs';

const app=await start({port:Number(process.env.SURF_PORT ?? 8805),assist:{enabled:false}});
try {
  const {api}=await seedAssistShadow(app);
  const {counts}=await api('admin','reports/shadow');
  console.log('SURF シャドーモード（合成事例・外部AI無効）',counts);
  console.log('高橋 蓮  '+app.url.origin+'/#reports?view=shadow');
} catch (error) {
  await app.mf.dispose();
  throw error;
}
