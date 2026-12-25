import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { client } from '../local/assist-shadow-fixture.mjs';
import { examples } from '../local/policy-language-run.mjs';
import { seedRag } from '../local/policy-rag-suite.mjs';
import { openCase } from '../local/assist-regulations-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('policy clarification in Japanese and English keeps the reply draft and sends only the confirmed quote to staff', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-policy-'));
  let app, cdp, chrome;
  try {
    app=await start();
    const {api}=await client(app);
    const {documents,cases}=examples('validation');
    await seedRag(api,documents.filter(([code])=>['STAY','CAM'].includes(code)));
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
    await wait(`!!document.querySelector('#create-ticket [name="policyQuestion"]')`);
    assert.equal(await read("document.querySelector('[name=policyQuestion]').checked"),false);
    await click('#create-ticket [name=policyQuestion]');
    const {kind,title,description}=cases[8];
    await read(`(() => {
      const f=document.querySelector('#create-ticket');
      for(const [name,value] of Object.entries(${JSON.stringify({title,description,kind,category:'other',impact:1,urgency:1})})) f.elements[name].value=value;
      f.requestSubmit();
    })()`);
    const layout=async()=>{
      for(const width of [1440,375,320]) {
        await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:830,deviceScaleFactor:1,mobile:false});
        await sleep(80);
        assert.ok(await read(`[document.documentElement,...document.querySelectorAll('[data-policy-question],.assist-row,.assist-row button')]
          .every(el=>el.scrollWidth<=el.clientWidth+1)`),'overflow at '+width);
      }
    };
    await wait("document.querySelector('#policy-topic')?.textContent.includes('ビデオカメラの返納場所')");
    const hash=await read('location.hash');
    assert.doesNotMatch(await read('document.body.innerText'),/映像室|撮影器具規程/);
    await layout();
    await read("document.querySelector('#reply [name=body]').value='返信の下書き'");
    await click('#policy-question [value=confirmed]');
    await wait("!!document.querySelector('[data-policy-question=confirmed]')");
    assert.equal(await read("document.querySelector('#reply [name=body]').value"),'返信の下書き');
    assert.doesNotMatch(await read('document.body.innerText'),/映像室|撮影器具規程/);
    await read("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    const second=await openCase(api,{title:cases[0].title,description:cases[0].description,policyQuestion:true});
    await read(`location.hash='#ticket/${second.id}'`);
    await wait("document.querySelector('#policy-topic')?.textContent.includes('Are you asking')");
    await layout();
    await click('#policy-question [value=human]');
    await wait("!!document.querySelector('[data-policy-question=human]')");
    assert.match(await read("document.querySelector('[data-policy-question]').innerText"),/Human help/);
    assert.equal((await api('requester',second.path)).replies.length,0);
    await read(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate',{url:origin+'/?agent=1'+hash});
    await wait("!!document.querySelector('[data-policy-question=confirmed]') && !!document.querySelector('[data-policy-source]')");
    assert.match(await read('document.body.innerText'),/映像室/);
    assert.ok(await read("!!document.querySelector('[data-assist-insert]')"));
    await layout();
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
