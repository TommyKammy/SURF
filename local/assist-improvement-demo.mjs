import { start } from './runtime.mjs';
import { seedImprovement } from './assist-improvement-fixture.mjs';

const app=await start({port:Number(process.env.SURF_PORT ?? 8806),assist:{enabled:false}});
try {
  const {api}=await seedImprovement(app);
  const {reasons,categories}=await api('admin','reports/improvement');
  console.log('SURF AI と担当者の違いと限定運用（合成事例・外部AI無効）',reasons,categories);
  console.log('高橋 蓮  '+app.url.origin+'/#assist?view=improvement');
} catch (error) {
  await app.mf.dispose();
  throw error;
}
