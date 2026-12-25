import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { seedAssistReport } from '../local/assist-report-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('AI report links to the cited revision and case, filters, resets and stays readable on mobile', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-assist-report-'));
  let app, cdp, chrome;
  try {
    app = await start();
    const { origin } = app.url;
    await seedAssistReport(origin);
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
    const form = `document.querySelector('#assist-report-filters')`;
    const cards = `[...document.querySelectorAll('.assist-metrics strong')].map(x=>x.innerText)`;
    const report = '#assist?view=report';
    const open = async () => {
      await read(`location.hash='${report}'`);
      await wait(`${cards}[0]==='16 件'`);
    };
    await cdp.send('Page.navigate', { url:origin });
    await wait(`!!document.querySelector('[data-action="login"][data-id="admin"]')`);
    await click('[data-action="login"][data-id="admin"]');
    await wait(`!!document.querySelector('#nav a[href="#assist"]')`);
    await click('#nav a[href="#assist"]');
    await wait(`!!document.querySelector('.tabs a[href="${report}"]')`);
    await click(`.tabs a[href="${report}"]`);
    await wait(`!!document.querySelector('.assist-articles')`);
    assert.deepEqual(await read(cards), ['16 件','56.3%','18.8%','18.2%']);
    assert.equal(await read(`document.querySelectorAll('.assist-articles tbody tr').length`), 4);
    assert.equal(await read(`document.querySelectorAll('.assist-cases tbody tr').length`), 6);
    const first = '.assist-articles tbody a';
    assert.match(await read(`document.querySelector('${first}').hash`), /^#article\/.+\?version=1$/);
    await click(first);
    await wait(`location.hash.startsWith('#article/') && document.querySelector('#main').innerText.includes('会議中に「その他」')`);
    await open();
    await click('.assist-cases tbody a');
    await wait(`location.hash.startsWith('#tickets?id=') && !!document.querySelector('[data-assist-response]')`);
    await open();
    await read(`${form}.elements.kind.value='request'; ${form}.requestSubmit()`);
    await wait(`location.hash.includes('kind=request') && ${cards}[0]==='8 件'`);
    assert.deepEqual(await read(cards), ['8 件','87.5%','0%','0%']);
    await read(`${form}.elements.provider.value='openai'; ${form}.requestSubmit()`);
    await wait(`document.querySelector('#main').innerText.includes('この条件に該当する自動返信はありません')`);
    assert.equal(await read(cards + '.length'), 0);
    await read(`${form}.elements.from.value='2020-01-01'; ${form}.elements.to.value='2025-01-01'; ${form}.requestSubmit()`);
    await wait(`!!document.querySelector('#main [role="alert"]')`);
    await click('#assist-report-filters [name="last30"]');
    await wait(`${cards}[0]==='16 件'`);
    assert.equal(await read(form + '.elements.provider.value'), '');
    await read(`import('/ui.js').then(ui=>ui.loadLanguage('en'))`);
    await read(`document.documentElement.dataset.theme='dark'; ${form}.requestSubmit()`);
    await wait(`document.querySelector('#main h1')?.textContent==='Impact report'`);
    assert.deepEqual(await read(cards), ['16','56.3%','18.8%','18.2%']);
    await click('.assist-method summary');
    assert.match(await read(`document.querySelector('.assist-method').innerText`), /denominator/);
    for (const width of [1440, 768, 375, 320]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height:840, deviceScaleFactor:1, mobile:false });
      const fitting = await read(`[...document.querySelectorAll('#main,.ticket-table,.assist-rate,#assist-report-filters')]
        .every(el=>el.scrollWidth <= el.clientWidth+1)`);
      assert.ok(fitting, 'horizontal overflow at ' + width);
    }
    // A requester opening the bookmarked URL has no access to this tab.
    await read(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'requester'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url:origin + '/?requester=1#reports?view=assist' });
    await wait(`location.search==='?requester=1' && !!document.querySelector('#report-filters')`);
    assert.equal(await read(`!!document.querySelector('.assist-articles,.tabs a[href="#reports?view=assist"]')`), false);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
