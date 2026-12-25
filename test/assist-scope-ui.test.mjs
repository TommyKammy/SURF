import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { seedImprovement } from '../local/assist-improvement-fixture.mjs';
import { incident, settled } from '../local/assist-shadow-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';
import { navigation } from './company-helpers.mjs';

test('review drills into gaps and confirms a limited scope before enabling live intake', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-improvement-'));
  let app, cdp, chrome;
  try {
    app=await start();
    const {api}=await seedImprovement(app);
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
    const { go, rerender } = navigation({ evaluate: read, until: wait });
    const report='#assist?view=improvement';
    await cdp.send('Page.navigate',{url:origin});
    await wait(`!!document.querySelector('[data-action="login"][data-id="admin"]')`);
    await click('[data-action="login"][data-id="admin"]');
    await wait(`!!document.querySelector('#nav a[href="#assist"]')`);
    await rerender(() => click('#nav a[href="#assist"]'));
    await wait(`!!document.querySelector('.tabs a[href="#assist?view=shadow"]')`);
    await rerender(() => click('.tabs a[href="#assist?view=shadow"]'));
    await wait(`!!document.querySelector('.tabs a[href="${report}"]')`);
    await rerender(() => click(`.tabs a[href="${report}"]`));
    const proposals=`document.querySelectorAll('.improvement-approve form').length`;
    await wait(`${proposals}===3`);
    await rerender(() => click('.improvement-reasons a[href*="reason=gap"]'));
    await wait(`document.querySelectorAll('.shadow-cases tbody tr').length===2`);
    assert.match(await read("document.querySelector('.shadow-cases').innerText"),/ナレッジ不足/);
    await rerender(() => click(`.tabs a[href="${report}"]`));
    await wait(`${proposals}===3`);
    await read(`window.confirm=()=>false`);
    await click('.improvement-approve button');
    await sleep(100);
    assert.equal((await api('admin','assist/mode')).mode,'shadow');
    await read(`window.confirm=()=>true`);
    await click('.improvement-approve button');
    await wait(`${proposals}===2 && !!document.querySelector('.improvement-revoke')`);
    assert.equal((await api('admin','assist/mode')).mode,'limited');
    await click('.improvement-revoke button');
    await wait(`${proposals}===3`);
    assert.equal((await api('admin','assist/mode')).mode,'shadow');
    await read(`import('/ui.js').then(ui=>ui.loadLanguage('en'))`);
    await read(`document.documentElement.dataset.theme='dark'`);
    await click('.improvement-approve button');
    await wait(`${proposals}===2 && document.querySelector('#main h1')?.textContent==='AI vs staff differences & limited rollout'`);
    for (const width of [1440,768,375,320]) {
      await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:840,deviceScaleFactor:1,mobile:false});
      assert.ok(await read(`[...document.querySelectorAll('#main,.ticket-table,td,th,.tabs')]
        .every(el=>el.scrollWidth<=el.clientWidth+1)`),'Overflow at '+width);
    }
    await read(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'requester'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url:origin + '/?requester=1#reports?view=improvement' });
    await wait(`location.search==='?requester=1' && !!document.querySelector('#report-filters')`);
    assert.equal(await read(`!!document.querySelector('.improvement-reasons,.tabs a[href="#reports?view=improvement"]')`), false);
    await go('#home');
    await wait(`!!document.querySelector('#main [data-action="new-ticket"]')`);
    await click('#main [data-action="new-ticket"]');
    await wait(`!!document.querySelector('#create-ticket input[name="limitedVersion"]')`);
    assert.equal(await read(`document.querySelectorAll('#create-ticket input:checked').length`),0);
    assert.match(await read("document.querySelector('#create-ticket').innerText"),/limited to|承認した範囲/);
    await click('#create-ticket [name="autoReply"]');
    await rerender(() => read(`(() => {
      const f=document.querySelector('#create-ticket');
      for(const [name,value] of Object.entries(${JSON.stringify(incident)})) f.elements[name].value=value;
      f.requestSubmit();
    })()`));
    await wait(`location.hash.startsWith('#ticket/')`);
    const id=await read('location.hash.slice(8)');
    assert.equal((await settled(app.db,id)).reply,'approved');
    assert.equal((await api('requester','tickets/'+id)).replies.length,1);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
