import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {seedImpact} from '../local/policy-impact-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('staff can inspect a policy revision, create a prefilled draft and send it for independent review', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-policy-'));
  let app, cdp, chrome;
  try {
    app=await start();
    const {origin}=app.url;
    const {api,article}=await seedImpact(app);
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
    const fits=async()=>{
      for (const width of [1440,1024,768,640,375,320]) {
        await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:840,deviceScaleFactor:1,mobile:false});
        const overflow=await read(`[...document.querySelectorAll('#main,.policy-impact,.impact-pair,.impact-actions,.tabs,.draft-panel,.knowledge-source')]
          .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.scrollWidth,el.clientWidth])`);
        assert.deepEqual(overflow,[],'Overflow at '+width+' '+JSON.stringify(overflow));
      }
    };
    await cdp.send('Page.navigate',{url:origin});
    await wait(`!!document.querySelector('[data-action="login"][data-id="agent"]')`);
    await click('[data-action="login"][data-id="agent"]');
    await wait(`!!document.querySelector('#nav a[href="#knowledge"]')`);
    await read(`location.hash='#policies'`);
    await wait(`document.querySelector('a[href="#policies?view=impact"]')?.innerText.includes('(3)')`);
    await click('a[href="#policies?view=impact"]');
    await wait(`document.querySelectorAll('.impact-finding').length===3`);
    assert.equal(await read(`document.querySelector('.impact-actions ins').innerText`),'14日間');
    await fits();
    await read(`import('/ui.js').then(ui=>ui.loadLanguage('en'))`);
    await read(`document.documentElement.dataset.theme='dark';location.hash='#policies?view=impact&page=1'`);
    await wait(`document.querySelector('.policy-impact')?.innerText.includes('Suggested change')`);
    await fits();
    await read(`document.querySelector('.impact-actions ins').closest('.impact-actions').querySelector('button').click()`);
    await wait(`!!document.querySelector('[data-policy-impact]')`);
    assert.ok(await read(`document.querySelector('#draft-save [name=body]').value.includes('14日間')`));
    assert.match(await read(`document.querySelector('[data-policy-impact] a[target]').getAttribute('href')`),/clause=2/);
    await fits();
    await read(`document.querySelector('#draft-submit [name=reviewerId]').value='admin';document.querySelector('#draft-submit').requestSubmit()`);
    await wait(`!document.querySelector('#draft-submit') && !!document.querySelector('[data-policy-impact]')`);
    assert.match((await api('requester','articles/'+article)).article.body,/7日間/);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
