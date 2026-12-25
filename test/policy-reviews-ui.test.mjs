import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {seedReviews} from '../local/policy-review-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';
import { navigation } from './company-helpers.mjs';

test('assign policy review, open it from inbox and return advice in both languages', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-policy-'));
  let app, cdp, chrome;
  try {
    app=await start();
    const {origin}=app.url;
    const {api,soon,expired}=await seedReviews(app,false);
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
    const { go, rerender } = navigation({ evaluate: read, until: wait });
    const fits=async()=>{
      for (const width of [1440,1024,768,640,375,320]) {
        await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:840,deviceScaleFactor:1,mobile:false});
        const overflow=await read(`[...document.querySelectorAll('#main,.policy-impact,.impact-pair,.tabs,.review-list,.policy-review,.policy-review select')]
          .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.scrollWidth,el.clientWidth])`);
        assert.deepEqual(overflow,[],'Overflow at '+width+' '+JSON.stringify(overflow));
      }
    };
    await cdp.send('Page.navigate',{url:origin});
    await wait(`!!document.querySelector('[data-action="login"][data-id="admin"]')`);
    await click('[data-action="login"][data-id="admin"]');
    await wait(`!!document.querySelector('#nav a[href="#knowledge"]')`);
    await go('#policies');
    const tab='a[href="#policies?view=reviews"]';
    await wait(`document.querySelector('${tab}')?.innerText.includes('(3)')`);
    await rerender(() => click(tab));
    await wait(`document.querySelectorAll('.review-list li').length===3`);
    await fits();
    await rerender(() => click('a[href="#policies?view=reviews&focus='+expired+'"]'));
    await wait(`document.querySelector('.policy-impact')?.innerText.includes('TravelDesk')`);
    await fits();
    await go(`#policies?view=reviews&focus=${soon}`);
    await wait(`document.querySelector('.policy-impact')?.innerText.includes('IT-023')`);
    await rerender(() => read(`(() => {const f=document.querySelector('#review-request');f.elements.assignee.value='agent';
      f.elements.note.value='運用状況を確認';f.requestSubmit()})()`));
    await wait(`document.querySelector('.policy-impact')?.innerText.includes('見直し履歴')`);
    await read(`import('/core.js').then(({api})=>api('local/login',{method:'POST',payload:{persona:'agent'}}))`);
    await cdp.send('Page.navigate',{url:origin+'/?review=1#inbox'});
    await wait(`!!document.querySelector('[data-row-id="policy:${soon}"]')`);
    await rerender(() => click('[data-row-id="policy:'+soon+'"]'));
    await wait(`!!document.querySelector('a[href="#policies?view=reviews&focus=${soon}"]')`);
    await rerender(() => click('a[href="#policies?view=reviews&focus='+soon+'"]'));
    await wait(`!!document.querySelector('#review-result')`);
    assert.equal(await read(`!!document.querySelector('#review-result option[value=retain]')`),false);
    await fits();
    await read(`import('/ui.js').then(ui=>ui.loadLanguage('en'))`);
    await rerender(() => read(`document.documentElement.dataset.theme='dark';location.hash+='&page=1'`));
    await wait(`document.querySelector('#review-result')?.innerText.includes('Review result')`);
    await fits();
    await rerender(() => read(`(() => {const f=document.querySelector('#review-result');f.elements.action.value='revise';
      f.elements.note.value='Review complete.';f.requestSubmit()})()`));
    await wait(`document.querySelector('.policy-impact')?.innerText.includes('Revision proposed') && !document.querySelector('#review-result')`);
    assert.equal((await api('admin','policies/reviews?focus='+soon)).history[0].note,'Review complete.');
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
