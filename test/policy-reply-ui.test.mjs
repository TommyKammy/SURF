import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

import {setupReplySafety,repair} from '../local/policy-reply-fixture.mjs';

test('admin sees policy hold in both languages and explicitly restores a reviewed article', {
  timeout:120000,skip:chromeAvailable?false:'Chrome missing',
},async()=>{
  const profile=await mkdtemp(join(tmpdir(),'surf-reply-safety-'));
  let app,cdp,chrome;
  try {
    app=await start();
    const {api,id,change,open}=await setupReplySafety(app);
    await change();
    ({ cdp, chrome } = await launchChrome(profile));
    async function evaluate(expression) {
      const r = await cdp.send('Runtime.evaluate', {
        expression, awaitPromise:true, returnByValue:true, userGesture:true,
      });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result?.value;
    }
    async function wait(expression) {
      const deadline = Date.now() + TIMEOUT;
      while (Date.now() < deadline) {
        if (await evaluate(expression).catch(() => false)) return;
        await sleep(40);
      }
      assert.fail(expression + ' timed out. ' + await evaluate('document.querySelector("#auto-reply")?.innerText') + '\n' + await describePage(evaluate));
    }
    const host = 'document.querySelector("#auto-reply")';
    const form = 'document.querySelector("#auto-reply-policy")';
    const read = () => evaluate("fetch('/api/v1/assist/auto-reply').then(r => r.json())");
    const set = (name, value) => evaluate(`(() => {
      const input = ${form}.elements.${name};
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input', { bubbles:true }));
    })()`);
    const click = selector => evaluate(`${form}.querySelector('${selector}').click()`);
    const save = () => evaluate(`${form}.requestSubmit()`);
    const saved = () => wait(`!${host}.hasAttribute('data-dirty')`);
    await cdp.send('Page.navigate', { url:app.url.origin });
    await wait(`!!document.querySelector('[data-action="login"][data-id="admin"]')`);
    await evaluate(`document.querySelector('[data-action="login"][data-id="admin"]').click()`);
    await wait("!!document.querySelector('#nav a')");
    await evaluate("location.hash='#assist?view=reply'");
    await wait(`!!${form}`);
    await evaluate(`${host}.open=true; window.confirm = message => { window.question = message; return false; }`);
    const fits=async()=>{
      for(const width of [1440,768,375,320]){
        await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:840,deviceScaleFactor:1,mobile:false});
        assert.ok(await evaluate(`[...document.querySelectorAll('#auto-reply,.reply-article,.reply-stale')].every(e=>e.scrollWidth<=e.clientWidth+1)`));
      }
    };
    await wait(`!!${form}.querySelector('[data-policy-hold]')`);
    assert.match(await evaluate(`${host}.innerText`),/規程による停止/);
    assert.equal(await evaluate(`${form}.querySelector('[data-policy-hold] a').getAttribute('href')`),'#policies?view=impact');
    await fits();
    await click('[data-remove]');
    await wait(`!${form}.querySelector('[data-article="${id}"]')`);
    await wait(`!!${form}.querySelector('[data-candidate][data-id="${id}"][data-state="unavailable"]')`);
    assert.equal(await evaluate(`${form}.querySelector('details.reply-unavailable').open`), false);
    assert.equal(await evaluate(`${form}.querySelector('[data-candidate][data-id="${id}"] [data-add]')`), null);
    const blockedText = await evaluate(`${form}.querySelector('[data-candidate][data-id="${id}"]').textContent`);
    assert.match(blockedText, /規程による停止|規程改訂/);
    await repair(api,id);
    await evaluate("window.confirm=()=>true;import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await evaluate("location.hash='#assist?view=reply&review=1'");
    await wait(`${form}?.querySelector('[data-policy-hold]')?.textContent.includes('Revised publication')`);
    await evaluate(`${host}.open=true`);
    await fits();
    await click('[data-remove]');
    await wait(`!!${form}.querySelector('[data-candidate][data-id="${id}"][data-state="available"] [data-add]')`);
    await evaluate(`${form}.querySelector('[data-candidate][data-id="${id}"] [data-add]').click()`);
    await evaluate(`(()=>{const k=${form}.querySelector('[data-article="${id}"] input');k.value='TravelDesk';k.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    assert.match(await evaluate(`${form}.querySelector('[data-article="${id}"] .reply-excerpt').textContent`),/14日間/);
    await save();
    await saved();
    assert.equal((await read()).suspended,0);
    assert.match((await open()).replies[0].body,/14日間/);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
