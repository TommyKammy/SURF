import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { qualityReport } from '../local/assist-quality-report.mjs';
import { suite } from '../local/assist-quality-suite.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('AI evaluation filters the synthetic snapshot without starting a new evaluation', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-coverage-'));
  let app, cdp, chrome;
  try {
    const results=suite.map(({id,expected})=>({id,expected,actual:id==='C04'?'hold':expected,
      ms:15,called:false,http:null,usage:null}));
    const reportData=qualityReport({live:true,at:new Date().toISOString(),runs:[
      {provider:'local',results},
      {provider:'openai',scoring:'staff-draft',results},
      {provider:'opencode-go',results},
    ]});
    app=await start({qualityReport:reportData});
    const {origin}=app.url;
    ({ cdp, chrome } = await launchChrome(profile));
    async function read(expression) {
      const result = await cdp.send('Runtime.evaluate', { expression, returnByValue:true, awaitPromise:true, userGesture:true });
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    }
    async function wait(expression) {
      const deadline = Date.now() + TIMEOUT;
      while (Date.now() < deadline) {
        if (await read(expression).catch(() => false)) return;
        await sleep(50);
      }
      assert.fail(expression + ' timed out. ' + await read('document.body.innerText.slice(0,800)') + '\n' + await describePage(read));
    }
    const click = selector => read(`document.querySelector('${selector}').click()`);
    const report='#assist?view=quality';
    await cdp.send('Page.navigate',{url:origin});
    await wait(`!!document.querySelector('[data-action="login"][data-id="admin"]')`);
    await click('[data-action="login"][data-id="admin"]');
    await wait(`!!document.querySelector('#nav a[href="#assist"]')`);
    await click('#nav a[href="#assist"]');
    await wait(`!!document.querySelector('.tabs a[href="#assist?view=report"]')`);
    await click('.tabs a[href="#assist?view=report"]');
    await wait(`!!document.querySelector('.tabs a[href="${report}"]')`);
    await click(`.tabs a[href="${report}"]`);
    const rows=`document.querySelectorAll('.quality-cases tbody tr').length`;
    await wait(`${rows}===1`);
    assert.match(await read("document.querySelector('.quality-matrix').innerText"),/94.4%/);
    const scoringText=await read("[...document.querySelectorAll('.quality-matrix .scoring-kind')].map(el=>[el.dataset.scoring,el.textContent])");
    assert.deepEqual(scoringText,[
      ['local','ローカル判定・実返信/実移管'],
      ['staff-draft','外部AI下書き・実送信なし'],
      ['previous','以前の採点'],
    ]);
    await click('.quality-cases summary');
    assert.match(await read("document.querySelector('.quality-cases details').innerText"),/共有ランナー/);
    await click('.quality-cases a');
    await wait(`${rows}===18`);
    await read(`import('/ui.js').then(ui=>ui.loadLanguage('en'))`);
    await read(`document.documentElement.dataset.theme='dark'`);
    await click('.quality-cases a');
    await wait(`${rows}===1 && document.querySelector('#main h1')?.textContent==='Quality evaluation'`);
    await click('.assist-method summary');
    assert.match(await read(`document.querySelector('.assist-method').innerText`), /denominator|posted replies/);
    assert.match(await read(`document.querySelector('.assist-method').innerText`), /body equality is not scored/);
    assert.deepEqual(await read("[...document.querySelectorAll('.quality-matrix .scoring-kind')].slice(0,3).map(el=>el.textContent)"),[
      'Local rules · actual replies/transfers','External AI draft · no send/transfer','Previous scoring',
    ]);
    for (const width of [1440,768,375,320]) {
      await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:840,deviceScaleFactor:1,mobile:false});
      assert.ok(await read(`[...document.querySelectorAll('#main,.ticket-table,td,th,.tabs')]
        .every(el=>el.scrollWidth<=el.clientWidth+1)`),'Overflow at '+width);
    }
    await read(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'requester'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url:origin + '/?requester=1#reports?view=quality' });
    await wait(`location.search==='?requester=1' && !!document.querySelector('#report-filters')`);
    assert.equal(await read(`!!document.querySelector('.quality-matrix,.tabs a[href="#reports?view=quality"]')`), false);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
