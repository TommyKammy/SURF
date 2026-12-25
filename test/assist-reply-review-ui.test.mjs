import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {seed} from '../local/reply-quality-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('normal-mode monitoring, filtering and two-step review work on desktop and mobile', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-monitor-'));
  let app, cdp, chrome;
  try {
    app=await start();
    const {read:summary}=await seed(app);
    const {origin}=app.url;
    ({ cdp, chrome } = await launchChrome(profile));
    async function read(expression) {
      const result = await cdp.send('Runtime.evaluate', { expression, returnByValue:true, awaitPromise:true, userGesture:true });
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    }
    async function wait(expression) {
      const deadline = Date.now() + Math.min(TIMEOUT,10000);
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
    await wait("!!document.querySelector('.normal-review a')");
    await click('.normal-review a');
    await wait("document.querySelectorAll('.reply-review').length===4");
    assert.equal(await read("document.querySelectorAll('.reply-signals .badge').length"),2);
    assert.match(await read("document.querySelector('.reply-signals').innerText"),/40%/);
    const layout=async()=>{
      for(const width of [1440,768,375,320]) {
        await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:860,deviceScaleFactor:1,mobile:false});
        await sleep(70);
        assert.deepEqual(await read(`[...document.querySelectorAll('#main,.ticket-table,td,th,.tabs,form.reply-review')]
          .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.innerText.slice(0,40),el.scrollWidth,el.clientWidth])`),[],'overflow '+width);
      }
    };
    await layout();
    await click('.reply-signals tbody tr:first-child td:last-child a');
    await wait("document.querySelectorAll('.reply-review').length===2");
    await read("window.confirm=()=>false;document.querySelector('.reply-review select').value='content'");
    await click('.reply-review button');
    await sleep(100);
    assert.equal((await summary()).counts.active,0);
    await read("window.confirm=()=>true");
    await click('.reply-review button');
    await wait("document.querySelectorAll('.reply-review').length===1");
    await click('a[href*="stage=active"]');
    await wait("!!document.querySelector('.reply-review option[value=verified]')");
    await read("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await read("document.documentElement.dataset.theme='dark'");
    await click('a[href*="stage=active"]');
    await wait("document.querySelector('h1')?.textContent==='All-ticket replies'");
    await layout();
    await read("document.querySelector('.reply-review select').value='verified'");
    await click('.reply-review button');
    await wait("!document.querySelector('.reply-review')");
    await wait(`!!document.querySelector('a[href*="stage=done"]')`);
    await click('a[href*="stage=done"]');
    await wait("document.querySelector('.reply-queue')?.innerText.includes('Verified')");
    assert.equal((await summary()).counts.done,1);
    await layout();
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
