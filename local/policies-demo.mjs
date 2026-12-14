import { start } from './runtime.mjs';
import { seedPolicies, seedPolicySearch } from './policies-fixture.mjs';

const ocr=process.argv.includes('--ocr');
const search=process.argv.includes('--search');
const app=await start({port:Number(process.env.SURF_PORT ?? (ocr?8821:search?8812:8811)),outboundService:()=>new Response(null,{status:403})});
try {
  await seedPolicies(app);
  if (ocr) console.log('高橋 蓮　PDFの取り込み　'+app.url.origin+'/#policies/new');
  if (search) {
    await seedPolicySearch(app);
    console.log('条文検索　'+app.url.origin+'/#policies?view=search');
    console.log('検索例　なくした 窓口 / スマホ 紛失 / MFA / 第十二条の二');
  }
  console.log('SURF 社内規程（合成事例・一時保存・外部送信なし）');
  console.log('佐藤 美咲　現行版　'+app.url.origin+'/#policies');
  console.log('青木 直樹　承認待ち　'+app.url.origin+'/#policies?view=review');
  console.log('高橋 蓮　版管理　'+app.url.origin+'/#policies?view=manage');
} catch(error) {
  await app.mf.dispose();
  throw error;
}
