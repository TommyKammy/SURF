import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { client } from '../local/assist-shadow-fixture.mjs';
import { publish,inquiry,camera } from '../local/policy-auto-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('admin enables and stops one clause, requester opts in and opens the exact policy in Japanese and English', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-policy-'));
  let app, cdp, chrome;
  try {
    app=await start();
    const {api}=await client(app);
    const p=await publish(api);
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
    async function login(persona,hash,n) {
      const status=await read(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({persona:'${persona}'})}).then(r=>r.status)`);
      assert.equal(status,200);
      await cdp.send('Page.navigate',{url:origin+'/?step='+n+hash});
      await wait("location.search==='?step="+n+"' && !!document.querySelector('#nav a')");
    }
    async function layout(selector) {
      for(const width of [1440,375,320]) {
        await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:false});
        await sleep(80);
        assert.ok(await read(`[document.documentElement,...document.querySelectorAll('${selector}')]
          .every(el=>el.scrollWidth<=el.clientWidth+1)`),'overflow at '+width+' on '+selector);
      }
    }
    await cdp.send('Page.navigate',{url:origin});
    await wait("!!document.querySelector('[data-action=login]')");
    const hash='#policies/'+p.id;
    await login('admin',hash,1);
    await wait("!!document.querySelector('.clause-reply input')");
    assert.match(await read("document.querySelector('.clause-reply').innerText"),/映像室/);
    assert.equal(await read("document.querySelector('.clause-reply').checkValidity()"),false);
    await layout('.clause-reply,.clause-reply button');
    await click('.clause-reply input');
    await click('.clause-reply button');
    await wait("document.querySelector('.clause-reply button')?.innerText.includes('停止')");
    await login('requester','#home',2);
    await wait("!!document.querySelector('#main [data-action=new-ticket]')");
    await click('#main [data-action=new-ticket]');
    await wait("!!document.querySelector('[name=policyAutoReply]')");
    assert.equal(await read("document.querySelector('[name=policyAutoReply]').checked"),false);
    await click('[name=policyQuestion]');
    await click('[name=policyAutoReply]');
    assert.ok(await read("document.querySelector('[name=policyQuestion]').disabled && !document.querySelector('[name=policyQuestion]').checked"));
    const {policyAutoReply,...fields}=inquiry;
    await read(`(() => {
      const f=document.querySelector('#create-ticket');
      for(const [name,value] of Object.entries(${JSON.stringify(fields)})) f.elements[name].value=value;
      f.requestSubmit();
    })()`);
    await wait("!!document.querySelector('[data-policy-link]')");
    const ticket=await read('location.hash');
    assert.equal(await read("document.querySelectorAll('[data-auto-reply]').length"),1);
    assert.ok(await read("document.querySelector('.conversation').innerText").then(text=>text.includes(camera)));
    await layout('.conversation,.conversation li');
    await click('[data-policy-link]');
    await wait("!!document.querySelector('#policy-clause')");
    assert.equal(await read("document.querySelector('#policy-clause').textContent"),camera);
    assert.equal(await read("!!document.querySelector('.clause-reply')"),false);
    await read("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await read('location.hash='+JSON.stringify(ticket));
    await wait("document.querySelector('[data-policy-link]')?.innerText.includes('View the quoted clause')");
    await layout('.conversation,.conversation li');
    await login('admin','#home',3);
    await read("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await read('location.hash='+JSON.stringify(hash));
    await wait("document.querySelector('.clause-reply button')?.innerText.includes('Stop replies')");
    await layout('.clause-reply,.clause-reply button');
    await click('.clause-reply button');
    await wait("!!document.querySelector('.clause-reply input')");
    assert.equal((await api('requester','assist/providers')).policyAutoReply,undefined);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile,{recursive:true,force:true});
  }
});
