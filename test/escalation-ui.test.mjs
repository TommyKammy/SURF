import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import { escalationEditor, policyIssue } from '../public/views/escalation.js';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('escalation settings validate destinations and keep retired routes visible when switching off', () => {
  const data = { groups: [{ id: 'a', name: '<a>' }, { id: 'b', name: 'B' }], providers: ['openai'] };
  const first = { groupId:'a', keywords:['VPN'] };
  const check = (routes, provider = 'local') => policyIssue({ provider, routes }, data);
  assert.equal(check([first]), '');
  assert.ok(check([]));
  assert.ok(check([first, first]));
  assert.ok(check([first, { groupId:'b', keywords:['ｖｐｎ'] }]));
  for (const term of ['A', '!', '--', '🐱', 'a'.repeat(49)]) {
    assert.ok(check([{ groupId:'b', keywords:[term] }]));
  }
  assert.ok(check([{ groupId:'b', keywords:Array.from({length:13}, (_, i) => 'key' + i) }]));
  assert.ok(check([first], 'opencode-go'));
  const retired = { groupId:'retired', keywords:['</textarea>'] };
  assert.ok(check([retired]));
  assert.equal(check([retired], 'off'), '');
  const html = escalationEditor({ ...data, provider:'off', routes:[retired] });
  assert.match(html, /value="retired"/);
  assert.match(html, /&lt;a&gt;/);
  assert.match(html, /&lt;\/textarea&gt;/);
  assert.doesNotMatch(html, /name="followUp"[^>]*checked/);
  const paused = escalationEditor({ ...data, provider:'off', routes:[retired], followUp:true });
  assert.match(paused, /name="followUp"[^>]*checked/);
  assert.match(paused, /時間の経過だけでは転送しません/);
});

test('administrator confirms live routing, preserves edits on conflict and stops transfers from mobile', {
  timeout: 120_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-escalation-ui-'));
  let app, cdp, chrome;
  try {
    // Fake availability only. No ticket creation or inference.
    app = await start({ assist:{ enabled:true, openai:'test-only' } });
    await approveAssist((await client(app)).api, 'openai', ['routing']);
    ({ cdp, chrome } = await launchChrome(profile));
    async function evaluate(expression) {
      const response = await cdp.send('Runtime.evaluate', {
        expression, awaitPromise:true, returnByValue:true, userGesture:true,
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
      assert.fail(expression + ' timed out. ' + await evaluate('document.body.innerText.slice(0,900)') + '\n' + await describePage(evaluate));
    }
    const query = 'document.querySelector("#escalation")';
    const read = () => evaluate(`fetch('/api/v1/assist/escalation').then(r => r.json())`);
    const mode = `${query}.querySelector('select[name=provider]')`;
    const followUp = `${query}.querySelector('input[name=followUp]')`;
    const setMode = value => evaluate(`${mode}.value='${value}'; ${mode}.dispatchEvent(new Event('input',{bubbles:true}))`);
    const save = `${query}.querySelector('form').requestSubmit()`;
    await cdp.send('Page.navigate', { url:app.url.origin });
    await wait(`!!document.querySelector('[data-action="login"][data-id="admin"]')`);
    await evaluate(`document.querySelector('[data-action="login"][data-id="admin"]').click()`);
    await wait(`!!document.querySelector('#nav a')`);
    await evaluate(`location.hash='#assist?view=transfer'`);
    await wait(`!!${mode}`);
    await evaluate(`${query}.open=true`);
    assert.equal((await read()).followUp, false);
    assert.equal(await evaluate(`${followUp}.checked`), false);
    await evaluate(`${followUp}.click()`);
    assert.equal(await evaluate(`${query}.hasAttribute('data-dirty')`), true);
    await evaluate(`${query}.querySelector('[data-add]').click()`);
    await setMode('openai');
    assert.match(await evaluate(`${query}.innerText`), /起票者/);
    await setMode('local');
    await evaluate(`(() => {
      const form = document.querySelector('#escalation-policy');
      form.elements.groupId.value='platform';
      form.elements.keywords.value='VPN、DNS';
      form.elements.keywords.dispatchEvent(new Event('input',{bubbles:true}));
      window.confirm = message => { window.question=message; return false; };
    })(); ${save}`);
    await wait("typeof window.question === 'string'");
    assert.match(await evaluate('window.question'), /自動転送/);
    assert.match(await evaluate('window.question'), /未解決.*外部AIを使わず/);
    assert.equal((await read()).followUp, false);
    assert.equal((await read()).provider, 'off');
    await evaluate("location.hash='#home'");
    await wait("location.hash==='#assist?view=transfer' && window.question.includes('破棄')");
    assert.equal(await evaluate(`${query}.querySelector('textarea').value`), 'VPN、DNS');
    // A lost response after commit must allow a retry without a second version.
    const version = (await read()).version;
    const locked = await evaluate(`window.confirm = () => true;
      const send = window.fetch;
      window.fetch = async (...args) => {
        const result = await send(...args);
        if (args[0] === '/api/v1/assist/escalation' && args[1]?.method === 'PUT') {
          window.fetch = send;
          throw new Error('response lost');
        }
        return result;
      };
      ${save}; ${followUp}.disabled`);
    assert.equal(locked, true);
    await wait(`${query}.innerText.includes('反映状況が不明')`);
    await evaluate(save);
    await wait(`!${query}.hasAttribute('data-dirty')`);
    const policy = await read();
    assert.equal(policy.version,version + 1);
    assert.equal(policy.provider,'local');
    assert.equal(policy.followUp, true);
    assert.equal(await evaluate(`${followUp}.checked`), true);
    assert.equal(policy.routes[0].groupId,'platform');
    assert.deepEqual(policy.routes[0].keywords.map(x => x.toUpperCase()), ['VPN','DNS']);
    // Another admin saves between load and submit.
    const status = await evaluate(`fetch('/api/v1/assist/escalation', { method:'PUT',
      headers:{'content-type':'application/json','idempotency-key':crypto.randomUUID()},
      body: JSON.stringify({ version:${policy.version},provider:'local',followUp:true,routes:[{groupId:'platform',keywords:['DNS']}] })
    }).then(r => r.status)`);
    assert.equal(status,200);
    await setMode('off');
    await evaluate(save);
    await wait(`!!${query}.querySelector('[data-reload]:not([hidden])')`);
    assert.match(await evaluate(`${query}.querySelector('textarea').value`), /vpn/i);
    await evaluate(`${query}.querySelector('[data-reload]').click()`);
    await wait(`${mode}.value === 'local'`);
    await evaluate(`import('/ui.js').then(ui => ui.loadLanguage('en'))`);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width:375, height:860, deviceScaleFactor:1, mobile:false });
    await evaluate(`location.hash='#assist?view=transfer&mobile=1'`);
    await wait(`!!${mode} && ${query}.innerText.includes('Automatic first-line')`);
    await evaluate(`${query}.open=true`);
    assert.match(await evaluate(`${query}.innerText`), /Waiting alone never triggers a transfer/);
    assert.match(await evaluate(`${query}.querySelector('summary').innerText`), /Follow-up transfers on/);
    assert.equal(await evaluate(`${query}.scrollWidth <= ${query}.clientWidth + 1`), true);
    await setMode('off');
    await evaluate(save);
    await wait(`!${query}.hasAttribute('data-dirty')`);
    assert.equal((await read()).provider,'off');
    assert.equal((await read()).followUp, true);
    assert.equal(await evaluate(`${followUp}.checked`), true);
    assert.doesNotMatch(await evaluate(`${query}.querySelector('summary').innerText`), /Follow-up transfers on/);
    await evaluate(`${followUp}.click(); ${save}`);
    await wait(`!${query}.hasAttribute('data-dirty')`);
    assert.equal((await read()).followUp, false);
    await evaluate(`window.confirm = message => { window.question = message; return false; };
      ${followUp}.click(); ${save}`);
    await wait("window.question?.includes('Transfers are off')");
    assert.match(await evaluate('window.question'), /Transfers are off.*without external AI/s);
    await setMode('openai');
    await evaluate(save);
    await wait("window.question?.includes('OpenAI')");
    assert.match(await evaluate('window.question'), /without external AI.*OpenAI/s);
    assert.equal((await read()).followUp, false);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive:true, force:true });
  }
});
