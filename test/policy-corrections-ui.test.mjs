import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {setupReplySafety} from '../local/policy-reply-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('review original replies, cancel confirmation, send one correction and record a staff-only decision', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-policy-'));
  let app, cdp, chrome;
  try {
    app=await start();
    const {origin}=app.url;
    const {api,open,change}=await setupReplySafety(app);
    await open();
    const incident=await open({kind:'incident'});
    await change();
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
        const overflow=await read(`[...document.querySelectorAll('#main,.policy-impact,.impact-pair,.tabs,.correction-item,.correction-action,.policy-correction')]
          .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.scrollWidth,el.clientWidth])`);
        assert.deepEqual(overflow,[],'Overflow at '+width+' '+JSON.stringify(overflow));
      }
    };
    await cdp.send('Page.navigate',{url:origin});
    await wait(`!!document.querySelector('[data-action="login"][data-id="agent"]')`);
    await click('[data-action="login"][data-id="agent"]');
    await wait(`!!document.querySelector('#nav a[href="#knowledge"]')`);
    await read(`location.hash='#policies'`);
    await wait(`!!document.querySelector('a[href="#policies?view=corrections"]')`);
    await click('a[href="#policies?view=corrections"]');
    const cards="document.querySelectorAll('.correction-item')";
    await wait(`${cards}.length===2`);
    await read(`document.querySelector('.correction-action').open=true`);
    await fits();
    assert.match(await read(`${cards}[0].innerText`),/施行日/);
    await read(`window.confirm=m=>{window.question=m;return false;};
      document.querySelector('[data-decision=send] textarea').value='貸出期限は14日間です。'`);
    await click('[data-decision=send] button');
    assert.match(await read('window.question'),/INC-.*佐藤 美咲[\s\S]*14日間/);
    assert.equal((await api('agent','policies/corrections')).total,2);
    await read('window.confirm=()=>true');
    await click('[data-decision=send] button');
    await wait(`${cards}.length===1`);
    assert.ok((await api('requester',incident.path)).replies.some(r=>r.body==='貸出期限は14日間です。'));
    await read(`import('/ui.js').then(ui=>ui.loadLanguage('en'))`);
    await read(`document.documentElement.dataset.theme='dark';location.hash='#policies?view=corrections&page=1'`);
    await wait(`document.querySelector('.policy-impact')?.innerText.includes('Replies to review')`);
    await read(`document.querySelector('[data-decision=skip]').parentElement.open=true;
      document.querySelector('[data-decision=skip] textarea').value='Returned before revision.'`);
    await fits();
    await click('[data-decision=skip] button');
    await wait(`${cards}.length===0 && !!document.querySelector('.policy-impact')`);
    await click('a[href="#policies?view=corrections&history=1"]');
    await wait(`${cards}.length===2`);
    const history=await read("document.querySelector('.policy-impact').innerText");
    assert.match(history,/Returned before revision/);
    assert.match(history,/Correction sent/);
    await fits();
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
