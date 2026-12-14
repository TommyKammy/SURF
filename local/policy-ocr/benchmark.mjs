import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHROME_BIN, chromeAvailable, launchChrome, stopChrome, sleep } from '../../test/chrome.mjs';
import { fold, splitClauses } from '../../src/policy-clauses.ts';
import { server, requests, unexpected } from './fixture-server.mjs';
import { cases } from './fixtures.mjs';
import { joinJapanese, score } from './metrics.mjs';

const modelWarnings = new Set();
const median = samples => samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)];
const ms = n => Math.round(n);
function report(dpi, runs) {
  const rows = cases.map((sample, i) => {
    const pages = runs.map(run => run.pages[i]);
    const first = pages[0];
    for (const page of pages) {
      assert.equal(page.number, i + 1);
      assert.equal(page.method, sample.method);
      assert.equal(page.empty, !sample.lines.length);
      assert.equal(page.text, first.text, sample.name + ' 認識結果が試行ごとに異なります');
    }
    const result = score(sample, first.text);
    if (sample.method === 'text') assert.equal(result.errors, 0);
    if (process.argv.includes('--verbose')) console.log(sample.name, first.text);
    const heading = splitClauses(sample.lines.join('\n'))[0]?.article;
    const article = heading ? splitClauses(first.text)[0]?.article === heading : null;
    // Compare literal matches using the existing index normalization, without writing to the index.
    const hits = text => (sample.terms ?? []).filter(term => fold(text).includes(fold(term))).length;
    return { article, rawHits: hits(first.text), joinedHits: hits(joinJapanese(first.text)), page: sample.name, method: first.method, errors: result.errors, chars: result.chars,
      terms: result.terms, missed: result.missing.length, missing: result.missing.join(' / '), medianMs: ms(median(pages.map(p => p.ms))) };
  });
  console.log(dpi + ' dpi', '初期化(ms)', runs.map(run => ms(run.initMs)), '全体(ms)', runs.map(run => ms(run.totalMs)));
  console.table(rows);
  const scans = rows.filter(row => row.method === 'ocr' && row.chars);
  const sum = field => scans.reduce((n, row) => n + row[field], 0);
  console.log('OCR CER', sum('errors') + '/' + sum('chars'), (100 * sum('errors') / sum('chars')).toFixed(2) + '%',
    '重要語一致', (sum('terms') - sum('missed')) + '/' + sum('terms'));
  console.log('fold 後の重要語の部分一致数', sum('rawHits'), '日本語の空白調整後', sum('joinedHits'));
}

if (!chromeAvailable) throw Error('SURF_CHROME_BIN に Chrome の実行ファイルを指定してください。現在値 ' + CHROME_BIN);
await readFile(join(import.meta.dirname, 'node_modules/pdfjs-dist/package.json')).catch(() => {
  throw Error('先に npm ci --prefix local/policy-ocr --ignore-scripts --omit=optional を実行してください。');
});
const profile = await mkdtemp(join(tmpdir(), 'surf-ocr-'));
let chrome, cdp;
try {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  ({ chrome, cdp } = await launchChrome(profile));
  cdp.on('Network.requestWillBeSent', ({ request }) => {
    if (!request.url.startsWith(origin + '/') && !request.url.startsWith('data:')) unexpected.push(request.url.slice(0, 80));
  });
  cdp.on('Log.entryAdded', ({ entry }) => {
    if (entry.text.startsWith('Warning: Parameter not found: ')) {
      modelWarnings.add(entry.text);
      return;
    }
    if (entry.level === 'error') unexpected.push(entry.text.slice(0, 180));
  });
  async function evaluate(expression) {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('検証ページが読み込めません。')), 20000);
    cdp.on('Page.loadEventFired', () => { clearTimeout(timer); resolve(); });
  });
  await cdp.send('Page.navigate', { url: origin });
  await ready;
  await evaluate("import('/fixtures.mjs').then(m => m.prepare())");
  console.log((await cdp.send('Browser.getVersion')).product);
  async function print(pageRanges) {
    const { data } = await cdp.send('Page.printToPDF', { preferCSSPageSize: true, printBackground: true, pageRanges });
    await evaluate(`window.pdf = Uint8Array.from(atob('${data}'), c => c.charCodeAt(0)); pdf.length`);
    return data;
  }
  await print('1');
  const direct = await evaluate("import('/policy-pdf.js').then(m => m.extract(pdf.slice(), 180))");
  assert.equal(direct.pages.length, 1);
  assert.equal(score(cases[0], direct.pages[0].text).errors, 0);
  assert.equal(direct.initMs, 0);
  const isOCR = r => /^\/(ocr|core|lang)\//.test(r.path);
  assert.equal(requests.filter(isOCR).length, 0);
  await assert.rejects(evaluate("import('/policy-pdf.js').then(m => m.extract(new Uint8Array(4194305), 180))"), /4 MiB/);
  const data = await print('');
  if (process.argv.includes('--save-fixture')) {
    const { writeFile, mkdir } = await import('node:fs/promises');
    await mkdir('tmp/pdfs', { recursive: true });
    await writeFile('tmp/pdfs/ocr-fixture.pdf', Buffer.from(data, 'base64'), { flag: 'wx' });
  }
  console.log('合成PDF', Buffer.byteLength(data, 'base64'), 'bytes');
  for (const dpi of [180, 260]) {
    const runs = [];
    for (let i = 0; i < 3; i++) {
      // Poll for long CPU-bound runs without extending the shared CDP timeout.
      await evaluate(`window.result = null; import('/policy-pdf.js').then(m => m.extract(pdf.slice(), ${dpi}))
        .then(value => window.result = value, error => window.result = { error: String(error) }); true`);
      const deadline = Date.now() + 120000;
      let result;
      while (!(result = await evaluate('window.result'))) {
        assert.ok(Date.now() < deadline, 'OCR timeout ' + unexpected.join(' '));
        await sleep(100);
      }
      assert.ok(!result.error, result.error);
      assert.equal(result.pages.length, cases.length);
      runs.push(result);
    }
    report(dpi, runs);
  }
  if (modelWarnings.size) console.warn('言語モデルの未対応パラメーター', modelWarnings.size, '種類');
  assert.deepEqual(unexpected, []);
  const assets = new Map(requests.filter(isOCR).map(r => [r.path, r.bytes]));
  assert.ok(assets.has('/lang/jpn.traineddata.gz') && assets.has('/lang/eng.traineddata.gz'));
  console.log('OCR用ファイル合計', [...assets.values()].reduce((a, b) => a + b, 0), 'bytes / 想定外の通信 0');
} finally {
  cdp?.close();
  await stopChrome(chrome);
  server.close();
  await rm(profile, { recursive: true, force: true });
}
