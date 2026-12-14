import { start } from './runtime.mjs';
import { client } from './assist-shadow-fixture.mjs';
import { openCase } from './assist-regulations-fixture.mjs';
import { scenarios, seedRag } from './policy-rag-suite.mjs';

const app=await start({port:Number(process.env.SURF_PORT??8824),outboundService:()=>new Response(null,{status:403})});
try {
  const {api}=await client(app);
  await seedRag(api);
  console.log('SURF 複数規程の確認（合成事例・一時保存・外部送信なし）');
  console.log('青木 直樹でログイン後、各チケットを開いてください。');
  for(const {id,kind,title,description} of scenarios) {
    if(!['A1','A2','C1','E2','S1','V1'].includes(id)) continue;
    const ticket=await openCase(api,{kind,title,description});
    console.log(id,title,app.url.origin+'/#tickets?id='+ticket.id);
  }
} catch(error) {
  await app.mf.dispose();
  throw error;
}
