import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { client } from '../local/assist-shadow-fixture.mjs';
import { open } from '../local/policy-auto-fixture.mjs';
import { seed } from '../local/policy-followup-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';
import { navigation } from './company-helpers.mjs';

test('policy decisions, independent routing permission and revision report work on desktop and mobile', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-policy-'));
  let app, cdp, chrome;
  try {
    app=await start();
    const {api}=await client(app);
    const {cases:[a,b],cam}=await seed(api);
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

    await login('requester','#ticket/'+a.id,1);
    await wait("document.querySelector('#assist-question')?.innerText.includes('規程の案内')");
    await layout('.assist-followup,.assist-followup button');
    await read("document.querySelector('#reply textarea').value='下書き'");
    await click('[data-outcome=unresolved]');
    await click('[data-action=assist-outcome-cancel]');
    assert.equal(await read("document.querySelector('#reply textarea').value"),'下書き');
    assert.equal((await api('requester','tickets/'+a.id)).replies.length,1);
    await click('[data-outcome=unresolved]');
    await click('[data-action=assist-outcome-submit]');
    await wait("document.querySelector('[data-assist-response]')?.innerText.includes('引き継ぎ済み')");
    assert.equal((await api('requester','tickets/'+a.id)).ticket.group_id,'platform');
    await read("document.querySelector('#reply textarea').value=''");
    await read("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await go('#ticket/'+b.id);
    await wait("document.querySelector('#assist-question')?.innerText.includes('Did the policy answer')");
    await layout('.assist-followup,.assist-followup button');
    await click('[data-outcome=resolved]');
    await click('[data-action=assist-outcome-submit]');
    await wait("!!document.querySelector('#ticket-survey')");
    assert.equal((await api('requester','tickets/'+b.id)).ticket.status,'resolved');

    await login('admin','#assist?view=report&source=policy',2);
    await wait("document.querySelector('.assist-policies')?.innerText.includes('撮影器具規程')");
    assert.ok(await read("Array.from(document.querySelectorAll('.assist-policies a')).some(a=>a.hash==='#policies/"+cam.id+"')"));
    assert.match(await read("document.querySelector('.assist-policies').innerText"),/66.7%/);
    await layout('#assist-report-filters,.assist-policies');
    await read("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await rerender(() => read("document.querySelector('#assist-report-filters').requestSubmit()"));
    await wait("document.querySelector('.assist-policies')?.innerText.includes('Policy performance')");
    await layout('#assist-report-filters,.assist-policies');
    await rerender(() => click('#assist-report-filters [name=last30]'));
    await wait("location.hash==='#assist?view=report&source=policy' && !!document.querySelector('.assist-policies')");
    await go('#assist?view=transfer');
    await wait("!!document.querySelector('#escalation-policy [name=policyFollowUp]')");
    await read("document.querySelector('#escalation').open=true;window.confirm=()=>true");
    await layout('#escalation-policy');
    await click('#escalation-policy [name=policyFollowUp]');
    await read("document.querySelector('#escalation-policy').requestSubmit()");
    await wait("fetch('/api/v1/assist/escalation').then(r=>r.json()).then(data=>data.policyFollowUp===false)");
    assert.equal((await api('admin','assist/escalation')).followUp,false);

    // The requester may already have the confirmation open when a source changes.
    const stale=await open(api);
    await login('requester','#ticket/'+stale.id,3);
    await wait("!!document.querySelector('[data-outcome=resolved]')");
    await click('[data-outcome=resolved]');
    await api('admin','articles',{title:'ビデオカメラの返納場所',body:'総務課にご相談ください。',
      publication:'publish',visibility:'company',category:'IT/機材'});
    await click('[data-action=assist-outcome-submit]');
    await wait("document.querySelector('#assist-question')?.innerText.includes('再確認')");
    assert.equal(await read("!!document.querySelector('[data-outcome=resolved]')"),false);
    await layout('.assist-followup,.assist-followup button');
    await read("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await go('#tickets?id='+stale.id);
    await wait("document.querySelector('#assist-question')?.innerText.includes('needs review')");
    await layout('.assist-followup,.assist-followup button');
    await click('[data-outcome=unresolved]');
    await click('[data-action=assist-outcome-submit]');
    await wait("!!document.querySelector('[data-assist-response]')");
    assert.equal((await api('requester',stale.path)).ticket.assist_followup.handling,'helpdesk');
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile,{recursive:true,force:true});
  }
});
