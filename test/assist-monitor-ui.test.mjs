import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dialogueClient } from '../local/assist-dialog-fixture.mjs';
import { seedMonitor, simulated } from '../local/assist-monitor-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('monitor shows simulated cost, records review and requires reapproval before returning to limited mode', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-monitor-'));
  let app, cdp, chrome;
  try {
    app=await start({...simulated,monitorDemo:true});
    const {api}=await seedMonitor(app);
    await app.db.batch(Array.from({length:12},(_,i)=>app.db.prepare(`INSERT INTO assist_api_usage
      (request_id,purpose,provider,model,started_at,success,input,cached,output,usd)
      VALUES (?,?,?,?,?,1,900,100,120,?)`).bind('legacy-usage-'+i,'reply','openai','gpt-6.1-terra',
      new Date().toISOString(),0.001405)));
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
    const report='#assist?view=monitor';
    await cdp.send('Page.navigate',{url:origin});
    await wait(`!!document.querySelector('[data-action="login"][data-id="admin"]')`);
    await click('[data-action="login"][data-id="admin"]');
    await wait(`!!document.querySelector('#nav a[href="#assist"]')`);
    await click('#nav a[href="#assist"]');
    await wait(`!!document.querySelector('.tabs a[href="#assist?view=report"]')`);
    await click('.tabs a[href="#assist?view=report"]');
    await wait(`!!document.querySelector('.tabs a[href="${report}"]')`);
    await click(`.tabs a[href="${report}"]`);
    await wait(`!!document.querySelector('.monitor-stop form')`);
    assert.match(await read("document.querySelector('.monitor-stop').innerText"),/未解決 2\/5/);
    assert.match(await read("document.querySelector('.monitor-usage').innerText"),/0\.016860/);
    assert.match(await read("document.querySelector('#main').innerText"),/模擬データ/);
    await read(`window.confirm=()=>false`);
    await click('.monitor-cases button');
    await sleep(100);
    assert.equal((await api('admin','reports/monitor')).stats.find(s=>s.action==='transfer').wrong,0);
    await click('.tabs a[href="#assist?view=shadow"]');
    await wait(`document.querySelector('#main h1')?.textContent==='観測結果' && !!document.querySelector('.shadow-settings')`);
    assert.equal(await read(`!!document.querySelector('#shadow-mode')`),false);
    assert.equal(await read(`!!document.querySelector('.shadow-settings a[href="#assist"]')`),true);
    await click('.shadow-settings a[href="#assist"]');
    await wait(`location.hash==='#assist' && !!document.querySelector('#assist-hub-mode')`);
    assert.equal(await read(`!!document.querySelector('#assist-hub-mode option[value="normal"]')`),false);
    await click('.tabs a[href="#assist?view=report"]');
    await wait(`!!document.querySelector('.tabs a[href="${report}"]')`);
    await click(`.tabs a[href="${report}"]`);
    await wait(`!!document.querySelector('.monitor-stop form')`);
    await read(`document.querySelector('.monitor-stop select').value='knowledge'`);
    await click('.monitor-stop button');
    await wait(`!!document.querySelector('.improvement-note a[href="#assist?view=improvement"]')`);
    assert.equal((await api('admin','assist/mode')).mode,'shadow');
    await click('.improvement-note a[href="#assist?view=improvement"]');
    await wait(`document.querySelectorAll('.improvement-approve form').length===1`);
    await read(`window.confirm=()=>true`);
    assert.equal(await read(`document.querySelector('.improvement-approve [name="dialogue"]').checked`),false);
    await click('.improvement-approve [name="dialogue"]');
    await click('.improvement-approve button');
    await wait(`!!document.querySelector('.improvement-revoke')`);
    assert.equal((await api('admin','assist/mode')).mode,'limited');
    const provider=await api('requester','assist/providers');
    assert.equal(provider.dialogue,true);
    const {open,send}=dialogueClient(api,provider.limitedVersion);
    const path=await open();
    await send(path,1,'TypeScript');
    await send(path,2,'TS2307');
    await read(`import('/ui.js').then(ui=>ui.loadLanguage('en'))`);
    await read(`document.documentElement.dataset.theme='dark'`);
    await click('.tabs a[href="#assist?view=report"]');
    await wait(`!!document.querySelector('.tabs a[href="${report}"]')`);
    await click(`.tabs a[href="${report}"]`);
    await wait(`document.querySelector('#main h1')?.textContent==='Operations quality'`);
    assert.match(await read("document.querySelector('#main').innerText"),/Synthetic demo/);
    await wait(`!!document.querySelector('.monitor-dialogue')`);
    assert.match(await read("document.querySelector('.monitor-stats').innerText"),/After questions only/);
    assert.equal(await read("document.querySelector('.monitor-dialogue tbody td:nth-child(2)').textContent"),'2');
    for (const width of [1440,768,375,320]) {
      await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:840,deviceScaleFactor:1,mobile:false});
      assert.ok(await read(`[...document.querySelectorAll('#main,.ticket-table,td,th,.tabs')]
        .every(el=>el.scrollWidth<=el.clientWidth+1)`),'Overflow at '+width);
    }
    await read(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'requester'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url:origin + '/?requester=1#reports?view=monitor' });
    await wait(`location.search==='?requester=1' && !!document.querySelector('#report-filters')`);
    assert.equal(await read(`!!document.querySelector('.monitor-stats,.tabs a[href="#reports?view=monitor"]')`), false);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
