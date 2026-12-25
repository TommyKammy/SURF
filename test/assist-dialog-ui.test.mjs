import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setupDialogue, vague } from '../local/assist-dialog-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('requester opts into clarification, keeps reply draft and can reach staff without typing', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-dialog-'));
  let app, cdp, chrome;
  try {
    app=await start();
    const {api,open}=await setupDialogue(app);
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
    await cdp.send('Page.navigate',{url:origin});
    await wait(`!!document.querySelector('[data-action="login"][data-id="requester"]')`);
    await click('[data-action="login"][data-id="requester"]');
    await wait(`!!document.querySelector('#main [data-action="new-ticket"]')`);
    await click('#main [data-action="new-ticket"]');
    await wait(`!!document.querySelector('#create-ticket [name="dialogue"]:disabled')`);
    await click('#create-ticket [name="autoReply"]');
    await click('#create-ticket [name="dialogue"]');
    await click('#create-ticket [name="autoReply"]');
    assert.equal(await read(`document.querySelector('[name="dialogue"]').checked`),false);
    await click('#create-ticket [name="autoReply"]');
    await click('#create-ticket [name="dialogue"]');
    const {dialogue,...fields}=vague;
    await read(`(() => {
      const f=document.querySelector('#create-ticket');
      for(const [name,value] of Object.entries(${JSON.stringify(fields)})) f.elements[name].value=value;
      f.requestSubmit();
    })()`);
    await wait(`!!document.querySelector('#assist-dialog[data-step="1"]')`);
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:375,height:812,deviceScaleFactor:1,mobile:false});
    await read(`document.querySelector('#reply [name="body"]').value="返信の下書き"`);
    await read(`document.querySelector('#assist-dialog [name="answer"]').value="TypeScript"`);
    await click('#assist-dialog [value="answer"]');
    await wait(`!!document.querySelector('#assist-dialog[data-step="2"]')`);
    assert.equal(await read(`document.querySelector('#reply [name="body"]').value`),'返信の下書き');
    assert.equal(await read('document.documentElement.scrollWidth'),375);
    assert.ok(await read(`document.querySelector('.assist-dialogue').getBoundingClientRect().top -
      document.querySelector('.conversation-heading').getBoundingClientRect().bottom >= 12`));
    await read(`document.querySelector('#assist-dialog [name="answer"]').value="TS2307"`);
    await click('#assist-dialog [value="answer"]');
    await wait(`!!document.querySelector('[data-auto-reply]')`);
    assert.match(await read(`document.querySelector('.assist-dialogue').innerText`),/TS2307/);
    const second=await open();
    await read(`location.hash='#ticket/${second.slice(8)}'`);
    await wait(`!!document.querySelector('#assist-dialog')`);
    await click('#assist-dialog [value="human"]');
    await wait(`document.querySelector('.assist-dialogue').innerText.includes('担当者への相談')`);
    assert.equal((await api('requester',second)).ticket.assist_dialog.reason,'requested');
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
