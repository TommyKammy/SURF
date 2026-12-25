import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { seedGaps } from '../local/assist-gaps-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('knowledge gaps filter and preview current revisions, create a local draft and reopen it in the editor', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-gaps-'));
  let app, cdp, chrome;
  try {
    app=await start();
    const {steps}=await seedGaps(app);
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
    const report='#assist?view=gaps';
    await cdp.send('Page.navigate',{url:origin});
    await wait(`!!document.querySelector('[data-action="login"][data-id="agent"]')`);
    await click('[data-action="login"][data-id="agent"]');
    await wait(`!!document.querySelector('#nav a[href="#assist"]')`);
    await click('#nav a[href="#assist"]');
    await wait(`!!document.querySelector('.tabs a[href="${report}"]')`);
    await click(`.tabs a[href="${report}"]`);
    await wait(`document.querySelectorAll('.gap-cases tbody tr').length===3`);
    await click('.gap-cases summary');
    assert.match(await read(`document.querySelector('.gap-cases details').innerText`),/対話後に引き継ぎ/);
    await click('.gap-filters a[href$="status=ready"]');
    await wait(`document.querySelectorAll('.gap-cases tbody tr').length===2`);
    const form=`document.querySelector('#dialog[open] #knowledge-assist')`;
    await click('.gap-cases tr:last-child [data-action="gap-preview"]');
    await wait(`!!${form}`);
    assert.equal(await read(`${form}.elements.mode.value`),'improve');
    assert.match(await read(`${form}.innerText`),/複合機で両面印刷/);
    assert.doesNotMatch(await read(`${form}.innerText`),/内部メモ|定例会/);
    await click('#knowledge-assist [data-action="close"]');
    await read(`import('/ui.js').then(ui=>ui.loadLanguage('en'))`);
    await read(`document.documentElement.dataset.theme='dark';location.hash='${report}'`);
    await wait(`document.querySelector('#main h1')?.innerText==='Knowledge gaps'`);
    for (const width of [1440,768,375,320]) {
      await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:840,deviceScaleFactor:1,mobile:false});
      assert.ok(await read(`[...document.querySelectorAll('#main,.ticket-table,td,th,.tabs,.gap-filters')]
        .every(el=>el.scrollWidth<=el.clientWidth+1)`),'Overflow at '+width);
    }
    await click('.gap-cases [data-action="gap-preview"]');
    await wait(`!!${form}`);
    assert.equal(await read(`${form}.elements.mode.value`),'new');
    assert.equal(await read(`${form}.elements.provider.length`),1);
    assert.match(await read(`${form}.innerText`),/RoomBoard/);
    await click('#knowledge-assist [type="submit"]');
    await wait(`!!document.querySelector('#draft-save')`);
    assert.equal(await read(`document.querySelector('#draft-save [name="body"]').value`),steps);
    await read(`location.hash='${report}&status=draft'`);
    await wait(`document.querySelectorAll('.gap-cases tbody tr').length===1`);
    await click('.gap-cases a[href*="mode=drafts"]');
    await wait(`!!document.querySelector('#draft-save')`);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true, maxRetries:5, retryDelay:100 });
  }
});
