import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {seed} from '../local/reply-effect-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('revision comparisons and one-shot ratings work on desktop and mobile', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-monitor-'));
  let app, cdp, chrome;
  try {
    app=await start();
    const {read:summary,article,policy,inspect}=await seed(app);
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
    const layout=async()=>{
      for(const width of [1440,768,375,320]) {
        await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:860,deviceScaleFactor:1,mobile:false});
        await sleep(70);
        assert.deepEqual(await read(`[...document.querySelectorAll('#main,.ticket-table,td,th,.tabs,.reply-evaluation,.effect-answer,.effect-answers')]
          .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.innerText.slice(0,40),el.scrollWidth,el.clientWidth])`),[],'overflow '+width);
      }
    };

    await wait("!!document.querySelector('.reply-queue')");
    await click('.tabs a[href*="stage=active"]');
    const open=async r=>{
      const link='a[href*="replyId='+r.replyId+'"]';
      await wait("!!document.querySelector('"+link+"')");
      await click(link);
      await wait("!!document.querySelector('.reply-evaluation')");
      await layout();
    };
    await open(article);
    const content=()=>read("document.querySelector('#main').innerText");
    assert.match(await content(),/件数不足/);
    assert.match(await content(),/-40 pt/);
    assert.match(await content(),/貸出番号/);
    await read("window.confirm=()=>false;document.querySelector('#verdict').value='better'");
    await click('.reply-evaluation button');
    assert.equal((await inspect(article)).history.length,0);
    await read("window.confirm=()=>true");
    await click('.reply-evaluation button');
    await wait("document.querySelector('#main').innerText.includes('評価済み')");
    assert.equal((await inspect(article)).history[0].verdict,'better');
    assert.equal((await summary()).counts.active,2);
    await layout();
    await read("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await read("document.documentElement.dataset.theme='dark'");
    await click('a.button[href*="scope=normal"]');
    await wait("document.querySelector('h1')?.textContent==='All-ticket replies'");
    assert.equal(await read("document.querySelectorAll('.reply-review').length"),2);
    await open(policy);
    assert.match(await content(),/Original reply/);
    assert.match(await content(),/映像室/);
    assert.match(await content(),/放送室/);
    assert.match(await content(),/-40 pt/);
    assert.equal(await read("document.querySelector('.effect-answer:last-child a').hash"),'#policies/'+(await inspect(policy)).after.id+'?clause=2');
    await read("document.querySelector('#verdict').value='same'");
    await click('.reply-evaluation button');
    await wait("document.querySelector('#main').innerText.includes('Rating history')");
    await layout();
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
