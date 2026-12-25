import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { seedAssistKnowledge } from '../local/assist-knowledge-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import { draftPanel } from '../public/views/knowledge.js';
import { externalAssistConsent, ticketPanel } from '../public/views/tickets.js';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('article drafting needs a managed terminal ticket and has its own optional intake consent', () => {
  const user = { id: 'agent', role: 'agent' };
  const ticket = { id: 'test', status: 'resolved', can_manage: true, category: 'device' };
  const render = (patch, actor = user) => ticketPanel({ ...ticket, ...patch }, [], false, actor);
  assert.match(render({}), /data-knowledge-assist hidden/);
  assert.match(render({ status: 'closed' }), /data-knowledge-assist hidden/);
  for (const patch of [{ status:'open' }, { can_manage:false }, { merged:true }]) {
    assert.doesNotMatch(render(patch), /data-knowledge-assist/);
  }
  assert.doesNotMatch(render({}, { role:'requester' }), /data-knowledge-assist/);
  const intake = externalAssistConsent(['openai', 'opencode-go']);
  assert.match(intake, /name="knowledgeAssist" value="openai,opencode-go"/);
  assert.doesNotMatch(intake, /checked/);
  assert.doesNotMatch(externalAssistConsent(), /knowledgeAssist/);
  const draft = draftPanel({ status:'in_review', body:'steps', can_review:true,
    assist:{ provider:'openai', model:'<em>model</em>', reason:'escalated', mode:'new', ticketId:null } }, { user });
  assert.match(draft, /OpenAI \(&lt;em&gt;model&lt;\/em&gt;/);
  assert.doesNotMatch(draft, /#ticket\//);
});

test('staff preview only the selected evidence, recover a lost response and send a draft to a separate reviewer', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-knowledge-'));
  let app, cdp, chrome;
  try {
    // Fake credentials advertise availability. No provider call is made.
    app = await start({ assist: { enabled:true, openai:'test-only', 'opencode-go':'test-only' } });
    const { origin } = app.url;
    const approval = await client(app);
    await approveAssist(approval.api, 'openai', ['draft', 'knowledge']);
    await approveAssist(approval.api, 'opencode-go', ['knowledge']);
    const { helpdeskId, reopenedId } = await seedAssistKnowledge(origin);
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
      assert.fail(expression + ' timed out. ' + await read('document.body.innerText.slice(0,1300)') + '\n' + await describePage(read));
    }
    const click = selector => read(`document.querySelector('${selector}').click()`);
    const entry = '[data-knowledge-assist]:not([hidden])';
    const form = `document.querySelector('#dialog[open] #knowledge-assist')`;
    const submit = '#knowledge-assist [type="submit"]';
    const select = (name, value) => read(`${form}.elements.${name}.value='${value}';
      ${form}.elements.${name}.dispatchEvent(new Event('change'))`);
    const openPreview = async () => {
      await wait(`!!document.querySelector('[data-knowledge-assist]')`);
      await read(`document.querySelector('[data-knowledge-assist]').parentElement.scrollIntoView()`);
      await wait(`!!document.querySelector('${entry}')`);
      await click(entry);
      await wait(`!!${form}`);
    };
    const switchRole = async (persona, hash) => {
      await read(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({persona:'${persona}'})}).then(r=>r.status)`);
      await cdp.send('Page.navigate', { url:origin + '/?role=' + persona + hash });
      await wait(`location.search==='?role=${persona}' && !!document.querySelector('#nav a')`);
    };

    await cdp.send('Page.navigate', { url:origin });
    await wait(`!!document.querySelector('[data-action="login"][data-id="requester"]')`);
    await click('[data-action="login"][data-id="requester"]');
    await wait(`!!document.querySelector('#main [data-action="new-ticket"]')`);
    await click('#main [data-action="new-ticket"]');
    await wait(`!!document.querySelector('[name="knowledgeAssist"]')`);
    assert.equal(await read(`document.querySelector('[name="knowledgeAssist"]').checked`), false);
    await click('[name="knowledgeAssist"]');
    assert.equal(await read(`document.querySelector('[name="externalAssist"]').checked`), false);
    await click('[name="autoReply"]');
    await read(`(() => {
      const f = document.querySelector('#create-ticket');
      f.elements.title.value='複合機の両面印刷が選べません';
      f.elements.description.value='印刷画面に両面の項目が見つかりません。';
      f.elements.category.value='device';
      f.elements.impact.value=f.elements.urgency.value='1';
      f.requestSubmit();
    })()`);
    await wait(`location.hash.startsWith('#ticket/') && !!document.querySelector('[data-auto-reply]')`);
    const id = await read('location.hash.slice(8)');
    await switchRole('agent', '#home');
    await read(`import('/core.js').then(async ({api}) => {
      const path='tickets/${id}';
      const send = (payload, method='POST') => ({ method,payload,operation:crypto.randomUUID() });
      await api(path + '/replies', send({visibility:'public',body:'普通紙の設定を選んで両面印刷を有効にします。'}));
      const {ticket} = await api(path);
      await api(path, send({version:ticket.version, status:'resolved', category:ticket.category,
        impact:ticket.impact,urgency:ticket.urgency,groupId:ticket.group_id,assigneeId:ticket.assignee_id,tags:''},'PATCH'));
      location.hash='#ticket/${id}';
    })`);
    await openPreview();
    const button = `document.querySelector('${submit}')`;
    assert.equal(await read(`${form}.elements.provider.value`), 'local');
    await select('provider', 'openai');
    assert.equal(await read(`${button}.disabled`), true);
    await click('[name="externalConsent"]');
    assert.equal(await read(`${button}.disabled`), false);
    await select('provider', 'opencode-go');
    assert.equal(await read(`${button}.disabled`), true);
    assert.match(await read(`${form}.innerText`), /OpenCode Go/);
    await click('[name="externalConsent"]');
    await select('mode', 'new');
    assert.equal(await read(`${button}.disabled`), true);
    assert.doesNotMatch(await read(`${form}.innerText`), /複合機で両面印刷するには/);
    await click('#knowledge-assist [data-action="close"]');
    await read(`window.sent=[]; window.realFetch=window.fetch;
      window.fetch=async(url,init)=>{
        const response=await realFetch(url,init);
        if (url.endsWith('/assist/knowledge') && init.method==='POST') {
          sent.push({key:init.headers['idempotency-key'],payload:JSON.parse(init.body)});
          if (sent.length===1 && response.ok) throw Error('lost response');
        }
        return response;
      };
      location.hash='#tickets?id=${helpdeskId}'`);
    await wait(`!!document.querySelector('#item-detail [data-knowledge-assist]')`);
    await openPreview();
    assert.equal(await read(`${form}.elements.provider.length`), 1);
    assert.equal(await read(`${form}.elements.mode.value`), 'improve');
    const content = await read(`${form}.innerText`);
    assert.match(content, /普通紙/);
    assert.match(content, /複合機で両面印刷するには/);
    assert.doesNotMatch(content, /定例会|印刷画面に両面の項目/);
    await click(submit);
    await wait(`!!document.querySelector('#knowledge-assist .form-error:not([hidden])')`);
    await click('#knowledge-assist [data-action="close"]');
    await wait(`document.querySelector('${entry}')?.textContent==='作成した記事案を開く'`);
    await click(entry);
    await wait(`!!document.querySelector('#draft-submit') && !!document.querySelector('[data-draft-assist]')`);
    const draft = await read(`new URLSearchParams(location.hash.split('?')[1]).get('draft')`);
    assert.equal(await read(`document.querySelector('[data-draft-assist] a').hash`), '#ticket/' + helpdeskId);
    assert.match(await read(`document.querySelector('#draft-save [name="body"]').value`), /普通紙/);
    assert.equal(await read(`document.querySelector('#draft-save [name="visibility"]').value`), 'company');
    await read(`document.querySelector('#draft-submit [name="reviewerId"]').value='admin';
      document.querySelector('#draft-submit').requestSubmit()`);
    await wait(`!document.querySelector('#draft-submit') && document.querySelector('.draft-panel')?.innerText.includes('レビュー待ち')`);

    await read(`import('/ui.js').then(ui=>ui.loadLanguage('en'))`);
    await read(`document.documentElement.dataset.theme='dark'; location.hash='#ticket/${reopenedId}'`);
    await openPreview();
    assert.match(await read(`${form}.innerText`), /Resolved by support after reopening/);
    assert.equal(await read(`${form}.elements.mode.value`), 'new');
    for (const width of [1440, 768, 375, 320]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height:840, deviceScaleFactor:1, mobile:false });
      assert.ok(await read(`[...document.querySelectorAll('#dialog,#knowledge-assist,.assist-preview')]
        .every(el=>el.scrollWidth <= el.clientWidth+1)`), 'horizontal overflow at ' + width);
    }
    await click(submit);
    await wait(`!!document.querySelector('#draft-save') && !!document.querySelector('[data-draft-assist]')`);
    assert.match(await read(`document.querySelector('[data-draft-assist]').innerText`), /New article draft/);
    assert.equal(await read(`document.querySelector('#draft-save [name="visibility"]').value`), 'staff');
    assert.match(await read(`document.querySelector('#draft-save [name="body"]').value`), /短辺とじ/);
    const sent = await read('sent');
    assert.equal(sent.length, 2);
    for (const { key, payload } of sent) {
      assert.ok(key);
      assert.deepEqual(Object.keys(payload).sort(), ['externalConsent','mode','preview','provider','replyId','version']);
      assert.equal(payload.externalConsent, false);
      assert.equal(payload.provider, 'local');
    }
    await switchRole('admin', '#knowledge?mode=reviews&draft=' + draft);
    await wait(`!!document.querySelector('#draft-review') && !!document.querySelector('[data-draft-assist]')`);
    assert.match(await read(`document.querySelector('[data-draft-assist]').innerText`), /公開前に/);
    assert.match(await read(`document.querySelector('.draft-panel .markdown').innerText`), /普通紙/);
    assert.equal(await read(`!!document.querySelector('#draft-save')`), false);
    await click('[data-draft-assist] a');
    await wait(`!!document.querySelector('[data-action="article-draft-ticket"]')`);
    await read(`document.querySelector('[data-action="article-draft-ticket"]').scrollIntoView()`);
    await wait(`document.querySelector('.details .tools [role="status"]')?.textContent==='記事案を作成済み'`);
    assert.equal(await read(`!!document.querySelector('${entry}')`), false);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
