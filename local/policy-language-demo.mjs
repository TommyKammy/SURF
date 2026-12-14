import { start } from './runtime.mjs';
import { client } from './assist-shadow-fixture.mjs';
import { openCase } from './assist-regulations-fixture.mjs';
import { seedRag } from './policy-rag-suite.mjs';
import { examples } from './policy-language-run.mjs';

const split=process.argv[2]??'validation';
if(!['development','validation'].includes(split)) throw Error('Use development or validation');
const app=await start({port:Number(process.env.SURF_PORT??8825),outboundService:()=>new Response(null,{status:403})});
try {
  const {api}=await client(app);
  const {documents,cases}=examples(split);
  await seedRag(api,documents);
  console.log('SURF 規程の回答確認（合成事例・一時保存・外部送信なし）');
  console.log('青木 直樹でログイン後、各チケットを開いてください。');
  for(const {id,kind,title,description} of cases) {
    const ticket=await openCase(api,{kind,title,description});
    console.log(id,title,app.url.origin+'/#tickets?id='+ticket.id);
  }
} catch(error) {
  await app.mf.dispose();
  throw error;
}
