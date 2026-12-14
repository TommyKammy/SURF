import { seedAssistKnowledge } from './assist-knowledge-fixture.mjs';
import { start } from './runtime.mjs';

const { url: { origin }, mf } = await start({
  port: Number(process.env.SURF_PORT ?? 8803), assist: { enabled: false },
});

try {
  const { helpdeskId, reopenedId, platformId } = await seedAssistKnowledge(origin);
  console.log('SURF ナレッジ改善（合成データ・停止時に消去・外部送信なし）');
  console.log('青木 直樹  有人対応で解決 ' + origin + '/#tickets?id=' + helpdeskId);
  console.log('青木 直樹  再オープン後に解決 ' + origin + '/#tickets?id=' + reopenedId);
  console.log('杉山 遥  基盤チームへの移管後に解決 ' + origin + '/#tickets?id=' + platformId);
  console.log('高橋 蓮  AI 一次対応のレポート ' + origin + '/#reports?view=assist');
} catch (error) {
  await mf.dispose();
  throw error;
}
