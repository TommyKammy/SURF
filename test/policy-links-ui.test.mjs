import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {seedLinks} from '../local/policy-link-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('replace a stale policy clause in an article draft, verify a saved link and search from the admin editor', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-policy-'));
  let app, cdp, chrome;
  try {
    app=await start();
    const {origin}=app.url;
    const {api,id,next}=await seedLinks(app);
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
        const overflow=await read(`[...document.querySelectorAll('#main,.policy-impact,.impact-pair,.tabs,.review-list,.knowledge-links,[data-linked-clause],.knowledge-links .assist-row')]
          .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.scrollWidth,el.clientWidth])`);
        assert.deepEqual(overflow,[],'Overflow at '+width+' '+JSON.stringify(overflow));
      }
    };
    await cdp.send('Page.navigate',{url:origin});
    await wait(`!!document.querySelector('[data-action="login"][data-id="agent"]')`);
    await click('[data-action="login"][data-id="agent"]');
    await wait(`!!document.querySelector('#nav a[href="#knowledge"]')`);
    await read(`location.hash='#policies?view=impact'`);
    await wait(`!!document.querySelector('a[href="#policies?view=links&stale=1"]')`);
    await click('a[href="#policies?view=links&stale=1"]');
    await wait(`document.querySelector('.review-list')?.innerText.includes('TravelDesk')`);
    await click('a[href="#knowledge?id='+id+'"]');
    await wait(`document.querySelector('.article-panel')?.innerText.includes('根拠の再確認')`);
    await click('[data-action=draft-from-article]');
    await wait(`!!document.querySelector('.knowledge-links')`);
    assert.equal(await read("!!document.querySelector('#draft-submit')"),false);
    await click('[data-action=clause-remove]');
    await read(`document.querySelector('[data-clause-query]').value='総務課'`);
    await click('[data-action=clause-search]');
    await wait(`!!document.querySelector('[data-action=clause-add]')`);
    await click('[data-action=clause-add]');
    assert.ok(await read("document.querySelector('[data-action=clause-add]').disabled"));
    await fits();
    await read("document.querySelector('#draft-save').requestSubmit()");
    await wait("!!document.querySelector('#draft-submit')");
    const draft=await read("new URLSearchParams(location.hash.split('?')[1]).get('draft')");
    assert.equal((await api('agent','desk/article-drafts/'+draft)).draft.policyLinks[0].id,next);
    await read(`import('/ui.js').then(ui=>ui.loadLanguage('en'))`);
    await read(`document.documentElement.dataset.theme='dark';location.hash+='&lang=en'`);
    await wait(`document.querySelector('.knowledge-links')?.innerText.includes('Policy clauses')`);
    await fits();
    await read(`import('/core.js').then(({api})=>api('local/login',{method:'POST',payload:{persona:'admin'}}))`);
    await cdp.send('Page.navigate',{url:origin+'/?admin=1#knowledge'});
    await wait(`!!document.querySelector('[data-action=new-article]')`);
    await click('[data-action=new-article]');
    await wait(`!!document.querySelector('#dialog .knowledge-links')`);
    await read(`document.querySelector('#dialog .knowledge-links').open=true`);
    await click('#dialog [data-action=clause-search]');
    await wait(`!!document.querySelector('#dialog [data-action=clause-add]')`);
    await click('#dialog [data-action=clause-add]');
    assert.equal(await read("document.querySelectorAll('#dialog [data-linked-clause]').length"),1);
    await fits();
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
