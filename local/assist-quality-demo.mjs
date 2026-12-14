import { start } from './runtime.mjs';
import { evaluate } from './assist-quality-run.mjs';
import { loadQualityReport, qualityReport } from './assist-quality-report.mjs';

const report=await loadQualityReport() ?? qualityReport({
  live:false, at:new Date().toISOString(), runs:[await evaluate('local')],
});
const {url}=await start({port:Number(process.env.SURF_PORT ?? 8804),qualityReport:report});
console.log('SURF 合成事例の評価結果（閲覧のみ・起動時の外部送信なし）');
console.log('高橋 蓮  '+url.origin+'/#reports?view=quality');
