// Synthetic, in-memory report demo. Publish, approve, reply and reopen through
// the normal Worker endpoints. No external model bindings or delivery runner.
import { seedAssistReport } from './assist-report-fixture.mjs';
import { start } from './runtime.mjs';

const { url: { origin }, mf } = await start({
  port: Number(process.env.SURF_PORT ?? 8802), assist: { enabled: false },
});

try {
  const { pendingId, ...totals } = await seedAssistReport(origin);
  console.log('佐藤 美咲  解決確認を試す ' + origin + '/#tickets?id=' + pendingId);
  const count = Object.values(totals).reduce((a, b) => a + b, 0);
  console.log('SURF AI 一次対応レポート（合成データ・停止時に消去・外部送信なし）');
  console.log('高橋 蓮  管理者のレポート ' + origin + '/#reports?view=assist');
  console.log('自動返信', count, '自己解決', totals.resolved, '再開', totals.reopened, '転送', totals.transferred,
    'ヘルプデスク受付', totals.helpdesk, '無回答', totals.unconfirmed);
} catch (error) {
  await mf.dispose();
  throw error;
}
