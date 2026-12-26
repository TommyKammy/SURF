import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { incident, seedAssistShadow, settled } from '../local/assist-shadow-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';
import { navigation } from './company-helpers.mjs';

test('shadow dashboard filters, mode controls and requester consent stay separate', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-shadow-'));
  let app, cdp, chrome;
  try {
    app=await start();
    const {api}=await seedAssistShadow(app);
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
    const report='#assist?view=shadow';
    await cdp.send('Page.navigate',{url:origin});
    await wait(`!!document.querySelector('[data-action="login"][data-id="admin"]')`);
    await click('[data-action="login"][data-id="admin"]');
    await wait(`!!document.querySelector('#nav a[href="#assist"]')`);
    await rerender(() => click('#nav a[href="#assist"]'));
    await wait(`!!document.querySelector('.tabs a[href="${report}"]')`);
    await rerender(() => click(`.tabs a[href="${report}"]`));
    const rows=`document.querySelectorAll('.shadow-cases tbody tr').length`;
    await wait(`${rows}===6`);
    await rerender(() => click('.tabs a[href*="result=different"]'));
    await wait(`${rows}===2`);
    assert.match(await read("document.querySelector('.shadow-cases').innerText"),/基盤・アクセス/);
    await read(`import('/ui.js').then(ui=>ui.loadLanguage('en'))`);
    await read(`document.documentElement.dataset.theme='dark'`);
    await rerender(() => click('.tabs a[href*="result=all"]'));
    await wait(`${rows}===6 && document.querySelector('#main h1')?.textContent==='Observation results'`);
    assert.equal(await read("!!document.querySelector('#shadow-mode')"), false);
    assert.equal(await read("!!document.querySelector('.shadow-settings a[href=\"#assist\"]')"), true);
    await rerender(() => read(`document.querySelector('.shadow-settings a[href="#assist"]').click()`));
    await wait(`location.hash==='#assist' && !!document.querySelector('#assist-hub-mode')`);
    await read(`window.confirm=()=>false;document.querySelector('#assist-hub-mode select').value='normal'`);
    await click('#assist-hub-mode button');
    await sleep(100);
    assert.equal((await api('admin','assist/mode')).mode,'shadow');
    for (const [name,version] of [['paused',3],['shadow',4]]) {
      await read(`document.querySelector('#assist-hub-mode select').value='${name}'`);
      await click('#assist-hub-mode button');
      await wait(`document.querySelector('#assist-hub-mode input')?.value==='${version}'`);
      assert.equal((await api('admin','assist/mode')).mode,name);
    }
    for (const width of [1440,768,375,320]) {
      await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:840,deviceScaleFactor:1,mobile:false});
      assert.ok(await read(`[...document.querySelectorAll('#main,.ticket-table,td,th,.tabs')]
        .every(el=>el.scrollWidth<=el.clientWidth+1)`),'Overflow at '+width);
    }
    await read(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'requester'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url:origin + '/?requester=1#reports?view=shadow' });
    await wait(`location.search==='?requester=1' && !!document.querySelector('#report-filters')`);
    assert.equal(await read(`!!document.querySelector('.shadow-cases,.tabs a[href="#reports?view=shadow"]')`), false);
    await go('#home');
    await wait(`!!document.querySelector('#main [data-action="new-ticket"]')`);
    await click('#main [data-action="new-ticket"]');
    await wait(`!!document.querySelector('#create-ticket input[name="shadowVersion"]')`);
    assert.equal(await read(`document.querySelectorAll('#create-ticket input:checked').length`),0);
    assert.match(await read("document.querySelector('#create-ticket').innerText"),/neither reply|返信も転送もしません/);
    await click('#create-ticket [name="autoReply"]');
    await rerender(() => read(`(() => {
      const f=document.querySelector('#create-ticket');
      for(const [name,value] of Object.entries(${JSON.stringify(incident)})) f.elements[name].value=value;
      f.requestSubmit();
    })()`));
    await wait(`location.hash.startsWith('#ticket/')`);
    const id=await read('location.hash.slice(8)');
    assert.equal((await settled(app.db,id)).reply,'shadow_answer');
    assert.equal((await api('requester','tickets/'+id)).replies.length,0);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
