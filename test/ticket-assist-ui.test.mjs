import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {combined,returnClause,extra,conflict,reservation} from '../local/policy-comparison-fixture.mjs';
import { openCase,publishPolicy,publishSteps,quote,steps,inquiry } from '../local/assist-regulations-fixture.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import { start } from '../local/runtime.mjs';
import { externalAssistConsent, ticketPanel } from '../public/views/tickets.js';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

const ticket = {
  id: 'one', number: 1, kind: 'incident', title: 'VPN', status: 'open', priority: 4, category: 'network',
  requester_id: 'requester', group_name: 'IT', requester: 'User', labels: [], can_manage: true,
};
const staff = { id: 'agent', role: 'agent' };

test('first-line suggestions are limited to staff managing unanswered tickets and external consent starts off', () => {
  assert.match(ticketPanel(ticket, [], false, staff), /data-ticket-assist hidden/);
  for (const patch of [
    { can_manage: false }, { status: 'resolved' }, { status: 'closed' }, { parent_ticket_id: 't' },
    { has_tasks: true }, { schedule_id: 's' }, { outage_id: 'o' },
  ]) assert.doesNotMatch(ticketPanel({ ...ticket, ...patch }, [], false, staff), /data-ticket-assist/);
  assert.doesNotMatch(ticketPanel(ticket, [], false, { role: 'requester' }), /data-ticket-assist/);
  assert.doesNotMatch(ticketPanel(ticket, [{ author: 'IT', body: 'x' }], false, staff), /data-ticket-assist/);
  assert.equal(externalAssistConsent([]), '');
  const optIn = externalAssistConsent(['openai', 'opencode-go']);
  assert.match(optIn, /OpenAI \/ OpenCode Go/);
  assert.match(optIn, /name="externalAssist" value="openai,opencode-go"/);
  assert.doesNotMatch(optIn, /checked/);
});

test('staff reviews a local draft, rates it and sends only edited public text with its citation', {
  timeout: 120_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-assist-ui-'));
  let app, cdp, chrome;
  try {
    // Fake credentials advertise availability only. External requests are
    // explicitly cancelled in the confirmation dialog.
    app = await start({ assist: { enabled: true, openai: 'test-only' } });
    await approveAssist((await client(app)).api, 'openai', ['draft']);
    ({ cdp, chrome } = await launchChrome(profile));
    const { origin } = app.url;
    async function evaluate(expression) {
      const response = await cdp.send('Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true, userGesture: true,
      });
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
      return response.result?.value;
    }
    async function wait(expression) {
      const deadline = Date.now() + TIMEOUT;
      while (Date.now() < deadline) {
        if (await evaluate(expression).catch(() => false)) return;
        await sleep(40);
      }
      const text = await evaluate('document.body.innerText.slice(0,900)');
      assert.fail(`${expression} timed out. ${text}\n${await describePage(evaluate)}`);
    }
    await cdp.send('Page.navigate', { url: origin });
    await wait(`!!document.querySelector('[data-action="login"][data-id="requester"]')`);
    await evaluate(`document.querySelector('[data-action="login"][data-id="requester"]').click()`);
    await wait(`!!document.querySelector('#main [data-action="new-ticket"]')`);
    for (const reopen of [false, true]) {
      await evaluate(`document.querySelector('#main [data-action="new-ticket"]').click()`);
      await wait(`!!document.querySelector('#dialog[open] [name="externalAssist"]')`);
      assert.equal(await evaluate(`document.querySelector('[name="externalAssist"]').checked`), false);
      await evaluate(`document.querySelector('[name="externalAssist"]').click()`);
      if (!reopen) await evaluate(`document.querySelector('#dialog').close()`);
    }
    await evaluate(`(() => {
      const form = document.querySelector('#create-ticket');
      const { title, description, category, impact, urgency } = form.elements;
      title.value = 'VPNに接続できません';
      description.value = 'VPNに接続できません。';
      category.value = 'network';
      impact.value = urgency.value = '1';
      form.requestSubmit();
    })()`);
    await wait(`location.hash.startsWith('#ticket/') && !!document.querySelector('#reply')`);
    const id = await evaluate('location.hash.slice(8)');
    assert.equal(await evaluate(`Boolean(document.querySelector('[data-ticket-assist]'))`), false);
    assert.equal(await evaluate(`performance.getEntriesByType('resource').some(r => r.name.endsWith('/ticket-assist.js'))`), false);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'platform-agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: `${origin}/?staff=1#home` });
    await wait(`location.search==='?staff=1' && !!document.querySelector('#nav a')`);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 820, deviceScaleFactor: 1, mobile: false });
    await evaluate(`import('/ui.js').then(ui => ui.loadLanguage('en'))`);
    await evaluate(`document.documentElement.dataset.theme='dark'; location.hash='#tickets?id=${id}'`);
    await wait(`!!document.querySelector('[data-assist-insert]')`);
    const assist = `document.querySelector('[data-ticket-assist]')`;
    assert.match(await evaluate(`${assist}.innerText`), /Insert into reply/);
    assert.equal(await evaluate(`${assist}.scrollWidth <= ${assist}.clientWidth + 1`), true);
    await evaluate(`window.confirm = message => { window.promptCopy = message; return false; };
      document.querySelector('[data-assist-provider="openai"]').click()`);
    assert.match(await evaluate('window.promptCopy'), /OpenAI/);
    await evaluate(`document.querySelector('[data-assist-feedback="helpful"]').click()`);
    await wait(`document.querySelector('[data-assist-feedback="helpful"]')?.getAttribute('aria-pressed') === 'true'`);
    const body = `document.querySelector('#reply textarea[name="body"]')`;
    const insert = `document.querySelector('[data-assist-insert]').click()`;
    await evaluate(`document.querySelector('[name="visibility"][value="private"]').click(); ${insert}`);
    assert.equal(await evaluate(`${body}.value`), '');
    await evaluate(`document.querySelector('[name="visibility"][value="public"]').click(); ${body}.value='draft'; ${insert}`);
    assert.equal(await evaluate(`${body}.value`), 'draft');
    await evaluate(`${body}.value=''; ${insert}`);
    const draft = await evaluate(`${assist}.querySelector('.assist-text').textContent`);
    assert.equal(await evaluate(`${body}.value`), draft);
    assert.match(await evaluate(`document.querySelector('[name="citation"]').value`), /:1$/);
    await evaluate(`${body}.value=''; ${body}.dispatchEvent(new Event('input',{bubbles:true}))`);
    assert.equal(await evaluate(`document.querySelector('#reply').hasAttribute('data-assist-id')`), false);
    assert.equal(await evaluate(`document.querySelector('[name="citation"]').disabled`), false);
    await evaluate(insert);
    assert.equal(await evaluate(`${body}.value`), draft);
    const replies = async () => (await app.db.prepare('SELECT body,article_version,visibility FROM replies WHERE ticket_id=?').bind(id).all()).results;
    assert.deepEqual(await replies(), []);
    await evaluate(`${body}.value+='!'; ${body}.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#reply').requestSubmit()`);
    await wait(`!!document.querySelector('[data-ticket-conversation] .conversation li') && !document.querySelector('[data-ticket-assist]')`);
    assert.deepEqual(await replies(), [{ body: draft + '!', article_version: 1, visibility: 'public' }]);
    const result = await app.db.prepare('SELECT provider,feedback FROM ticket_assist_runs JOIN ticket_assist_reviews ON run_id=id WHERE ticket_id=? ORDER BY ticket_assist_reviews.rowid')
      .bind(id).all();
    assert.deepEqual(result.results, [{ provider: 'local', feedback: 'helpful' }, { provider: 'local', feedback: 'edited' }]);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive: true, force: true });
  }
});

test('staff checks policy citation and consent, then sends the local answer with both sources', {
  timeout: 120_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-assist-ui-'));
  let app, cdp, chrome;
  try {
    // Fake credentials advertise availability only. External requests are
    // explicitly cancelled in the confirmation dialog.
    app = await start({ assist: { enabled: true, openai: 'test-only' } });
    const {api}=await client(app);
    await approveAssist(api, 'openai', ['draft', 'policy']);
    const version=await publishPolicy(api,{external:true});
    await publishSteps(api);
    ({ cdp, chrome } = await launchChrome(profile));
    const { origin } = app.url;
    async function evaluate(expression) {
      const response = await cdp.send('Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true, userGesture: true,
      });
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
      return response.result?.value;
    }
    async function wait(expression) {
      const deadline = Date.now() + TIMEOUT;
      while (Date.now() < deadline) {
        if (await evaluate(expression).catch(() => false)) return;
        await sleep(40);
      }
      const text = await evaluate('document.body.innerText.slice(0,900)');
      assert.fail(`${expression} timed out. ${text}\n${await describePage(evaluate)}`);
    }
    await cdp.send('Page.navigate', { url: origin });
    await wait(`!!document.querySelector('[data-action="login"][data-id="requester"]')`);
    await evaluate(`document.querySelector('[data-action="login"][data-id="requester"]').click()`);
    await wait(`!!document.querySelector('#main [data-action="new-ticket"]')`);
    await evaluate(`document.querySelector('#main [data-action="new-ticket"]').click()`);
    await wait(`!!document.querySelector('[name=policyAssist]')`);
    const f="document.querySelector('#create-ticket').elements";
    assert.ok(await evaluate(`${f}.policyAssist.closest('[data-policy-consent]').hidden`));
    await evaluate(`${f}.externalAssist.click(); ${f}.policyAssist.click(); ${f}.externalAssist.click()`);
    assert.equal(await evaluate(`${f}.policyAssist.checked`),false);
    await evaluate(`(() => {
      const f=${f};
      f.title.value=${JSON.stringify(inquiry.title)};
      f.description.value=${JSON.stringify(inquiry.description)};
      f.category.value='other';
      f.impact.value=f.urgency.value='1';
      f.externalAssist.click();
      f.policyAssist.click();
      f.title.form.requestSubmit();
    })()`);
    await wait(`location.hash.startsWith('#ticket/') && !!document.querySelector('#reply')`);
    const id=await evaluate('location.hash.slice(8)');
    assert.equal(await evaluate(`document.body.innerText.includes('貸与端末運用規程')`),false);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate',{url:origin+'/?agent=1#tickets?id='+id});
    await wait(`!!document.querySelector('[data-policy-source]')`);
    const source=await evaluate(`document.querySelector('[data-policy-source]').getAttribute('href')`);
    assert.equal(source,'#policies/'+version+'?view=search&clause=2');
    const fits=async()=>{
      for(const width of [1440,768,375,320]) {
        await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:840,deviceScaleFactor:1,mobile:false});
        assert.equal(await evaluate(`[...document.querySelectorAll('.ticket-assist,.assist-policy,.assist-text')].every(el=>el.scrollWidth<=el.clientWidth+1)`),true);
      }
    };
    await fits();
    await evaluate(`location.hash='${source}'`);
    await wait(`!!document.querySelector('#policy-clause')`);
    assert.equal(await evaluate(`document.querySelector('#policy-clause').textContent`),quote);
    await evaluate(`import('/ui.js').then(ui=>ui.loadLanguage('en'))`);
    await evaluate(`document.documentElement.dataset.theme='dark';location.hash='#tickets?id=${id}'`);
    await wait(`!!document.querySelector('[data-policy-source]')`);
    await fits();
    await evaluate(`window.confirm=message=>{window.preview=message;return false};
      document.querySelector('[data-assist-provider="openai"]').click()`);
    const preview=await evaluate('window.preview');
    assert.ok(preview.includes(quote) && preview.includes('OpenAI') && !preview.includes('保管場所'));
    await evaluate(`document.querySelector('[data-assist-insert]').click()`);
    const draft=await evaluate(`document.querySelector('#reply textarea[name=body]').value`);
    assert.ok(draft.includes(steps) && draft.includes(quote));
    assert.equal((await api('requester','tickets/'+id)).replies.length,0);
    await evaluate(`document.querySelector('#reply').requestSubmit()`);
    await wait(`!!document.querySelector('.conversation li') && !document.querySelector('[data-ticket-assist]')`);
    assert.equal((await api('requester','tickets/'+id)).replies[0].body,draft);
    await publishPolicy(api,extra,returnClause);
    const multi=await openCase(api,combined);
    await evaluate(`location.hash='#tickets?id=${multi.id}'`);
    await wait(`document.querySelectorAll('[data-policy-source]').length===2`);
    await fits();
    assert.equal(await evaluate(`document.querySelectorAll('[data-assist-provider]').length`),0);
    await evaluate(`document.querySelector('[data-assist-insert]').click()`);
    assert.equal(await evaluate(`document.querySelector('#reply [name=body]').value`),multi.suggestion.draft);
    await evaluate(`document.querySelector('#reply').requestSubmit()`);
    await wait(`!!document.querySelector('.conversation li') && !document.querySelector('[data-ticket-assist]')`);
    assert.equal((await api('requester',multi.path)).replies[0].body,multi.suggestion.draft);
    await publishPolicy(api,{code:'FAC-01'},reservation+'\n第六条（時間）\n会議室の予約は3時間まで。');
    const held=await openCase(api,conflict);
    await evaluate(`location.hash='#tickets?id=${held.id}'`);
    await wait(`document.querySelector('.assist-policy-warning')?.innerText.includes('Limits')`);
    assert.equal(await evaluate(`document.querySelectorAll('[data-policy-source]').length`),2);
    assert.equal(await evaluate(`!!document.querySelector('[data-assist-insert]')`),false);
    await fits();
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile,{recursive:true,force:true});
  }
});
