import { start } from './runtime.mjs';
import { setupDialogue } from './assist-dialog-fixture.mjs';

const app=await start({port:Number(process.env.SURF_PORT ?? 8808)});
try {
  const {open,send}=await setupDialogue(app);
  const question=await open();
  const handoff=await open({kind:'request',title:'実行待ちから進みません'});
  await send(handoff,1,'BuildRunner',{tried:'ジョブの再実行'});
  console.log('SURF 対話型一次対応（合成事例、外部AIなし）');
  console.log('佐藤 美咲  '+app.url.origin+'/#'+question.replace('tickets/','ticket/'));
  console.log('高橋 蓮  '+app.url.origin+'/#'+handoff.replace('tickets/','ticket/'));
} catch(error) {
  await app.mf.dispose();
  throw error;
}
