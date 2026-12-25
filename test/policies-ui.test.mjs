import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { seedHybrid, samples } from '../local/policy-hybrid-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('policy upload, preview, independent approval and reading at phone and desktop widths', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-policy-'));
  let app, cdp, chrome;
  try {
    app=await start();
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
    const fits=async()=>{
      for (const width of [1440,1024,768,640,375,320]) {
        await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:840,deviceScaleFactor:1,mobile:false});
        const overflow=await read(`[...document.querySelectorAll('#main,.policy-sheet,.props,.form-grid,fieldset,.tabs,.ticket-views,.article-links,.body-text,.policy-search,.policy-citation')]
          .filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>[el.className,el.scrollWidth,el.clientWidth])`);
        assert.deepEqual(overflow,[],'Overflow at '+width+' '+JSON.stringify(overflow));
      }
    };
    await cdp.send('Page.navigate',{url:origin});
    await wait(`!!document.querySelector('[data-action="login"][data-id="admin"]')`);
    await click('[data-action="login"][data-id="admin"]');
    await wait(`!!document.querySelector('#nav a[href="#knowledge"]')`);
    await click('#nav a[href="#knowledge"]');
    await wait(`!!document.querySelector('.ticket-views a[href="#policies"]')`);
    await click('.ticket-views a[href="#policies"]');
    await wait(`!!document.querySelector('a[href="#policies/new"]')`);
    await click('a[href="#policies/new"]');
    await wait(`!!document.querySelector('#policy-import')`);
    await fits();
    await read(`(()=>{
      const f=document.querySelector('#policy-import').elements;
      const dt=new DataTransfer();
      dt.items.add(new File(['%PDF-1.7'], 'preview.pdf',{type:'application/pdf'}));
      f.original.files=dt.files;f.original.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    assert.ok(await read(`document.querySelector('[name=transcript]').required`));
    await fits();
    await read(`(()=>{
      const f=document.querySelector('#policy-import').elements;
      for(const [k,v] of Object.entries({code:'TEST-15',title:'情報管理規程',edition:'1',owner:'IT',reviewer:'agent',audience:'company'})) f[k].value=v;
      const dt=new DataTransfer();
      dt.items.add(new File(['第1条　総則\\n第2条　紛失\\n窓口 本文 <img src="bad">'], 'policy.md',{type:'text/markdown'}));
      f.original.files=dt.files;f.original.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await wait(`document.querySelector('[name=preview]')?.value.includes('本文')`);
    await click('#policy-import [type=submit]');
    await wait(`document.querySelector('.policy-sheet h1')?.innerText==='情報管理規程'`);
    assert.equal(await read(`document.querySelectorAll('.body-text img').length`),0);
    assert.equal(await read(`document.querySelectorAll('.props time').length`),1);
    await fits();
    const login=async(persona,hash)=>{
      await read(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({persona:'${persona}'})}).then(r=>r.ok)`);
      await cdp.send('Page.navigate',{url:origin+'/?login='+persona+hash});
    };
    await login('agent','#policies?view=review');
    await wait(`!!document.querySelector('.article-links a')`);
    await click('.article-links a');
    await wait(`!!document.querySelector('button[value=approved]')`);
    await fits();
    await click('.policy-decision input[type=checkbox]');
    await click('button[value=approved]');
    await wait(`!!document.querySelector('#main .empty')`);
    await login('requester','#policies');
    await wait(`!!document.querySelector('.article-links a')`);
    const findClause=async()=>{
      await click('.tabs a[href="#policies?view=search"]');
      await wait(`!!document.querySelector('.policy-search')`);
      await read(`document.querySelector('.policy-search [name=q]').value='なくした 窓口'`);
      await click('.policy-search button');
      await wait(`!!document.querySelector('.policy-hits a')`);
      assert.ok(await read(`document.querySelector('.policy-hits').innerText.includes('紛失')`));
      await fits();
      await click('.policy-hits a');
      await wait(`document.querySelector('#policy-clause')?.innerText.includes('窓口')`);
      assert.equal(await read(`document.querySelectorAll('#policy-clause img').length`),0);
      assert.ok(await read(`document.querySelector('.policy-citation').innerText.includes('第2条')`));
      await fits();
      await click('#main .tools a');
      await wait(`!!document.querySelector('.policy-hits a')`);
      assert.equal(await read(`document.querySelector('.policy-search [name=q]').value`),'なくした 窓口');
    };
    await findClause();
    await read(`import('/ui.js').then(ui=>ui.loadLanguage('en'))`);
    await read(`document.documentElement.dataset.theme='dark';location.hash='#policies?view=current'`);
    await wait(`document.querySelector('#main h1')?.innerText==='Internal policies'`);
    await fits();
    await findClause();
    await click('.policy-hits a');
    await wait(`document.querySelector('.body-text')?.innerText.includes('本文')`);
    assert.equal(await read(`document.querySelectorAll('.policy-decision,[download]').length`),0);
    assert.equal(await read(`document.querySelectorAll('.props time').length`),2);
    await fits();
    await seedHybrid(app);
    await read(`location.hash='#policies?view=search'`);
    await wait(`!!document.querySelector('.policy-search')`);
    await read(`document.querySelector('.policy-search [name=q]').value='${samples[4][0]}'`);
    await click('.policy-search button');
    await wait(`!!document.querySelector('.policy-hits [data-match=semantic]')`);
    assert.ok(await read(`document.querySelector('.policy-hits a').innerText.includes('第十六条')`));
    await fits();
    await click('.policy-hits a');
    await wait(`document.querySelector('#policy-clause')?.innerText.includes('複製')`);
    await click('#main .tools a');
    await wait(`!!document.querySelector('.policy-hits a')`);
    await read(`document.querySelector('.policy-search [name=mode]').value='keyword'`);
    await click('.policy-search button');
    await wait(`!!document.querySelector('#main .empty')`);
    assert.equal(await read(`document.querySelector('.policy-search [name=mode]').value`),'keyword');
    await fits();
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
