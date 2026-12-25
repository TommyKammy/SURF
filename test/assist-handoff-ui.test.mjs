import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { start } from '../local/runtime.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import { externalAssistConsent, ticketPanel } from '../public/views/tickets.js';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('routing consent identifies the configured provider and is separate from manual drafts', () => {
  const available = ['openai', 'opencode-go'];
  for (const provider of available) {
    const html = externalAssistConsent(available, provider);
    assert.match(html, new RegExp(`name="autoEscalation" value="${provider}"`));
    assert.match(html, /name="externalAssist" value="openai,opencode-go"/);
    assert.doesNotMatch(html, /checked/);
  }
  assert.doesNotMatch(externalAssistConsent(available), /autoEscalation/);
  assert.doesNotMatch(externalAssistConsent(['openai'], 'opencode-go'), /autoEscalation/);
  const local = externalAssistConsent([], 'local');
  assert.match(local, /社内のルール/);
  assert.doesNotMatch(local, /checkbox/);
});

test('handoff history replaces first-line suggestions and stays private after replies and closure', () => {
  const ticket = {
    id: 'one', number: 1, kind: 'incident', title: 'DNS', priority: 4, category: 'other', has_handoff: true,
    requester_id: 'requester', group_name: 'IT', requester: 'User', labels: [], can_manage: true,
  };
  const agent = { id: 'agent', role: 'agent' };
  for (const status of ['open', 'pending', 'closed']) {
    const item = { ...ticket, status };
    const html = ticketPanel(item, status === 'open' ? [] : [{ author: 'IT', body: 'x' }], false, agent);
    assert.match(html, /data-ticket-handoff hidden/);
    assert.doesNotMatch(html, /data-ticket-assist/);
    assert.doesNotMatch(ticketPanel(item, [], false, { role: 'requester' }), /data-ticket-handoff/);
    assert.doesNotMatch(ticketPanel({ ...item, can_manage: false }, [], false, agent), /data-ticket-handoff/);
  }
});

test('requester opts into routing only and receiving staff acknowledge after a memo without sending a reply', {
  timeout: 120_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-handoff-ui-'));
  let app, cdp, chrome;
  try {
    // Shadow the Worker’s model transport. No provider connection or API key is used.
    const path = fileURLToPath(new URL('../dist/index.js', import.meta.url));
    const stub = `import { env as testEnv } from 'cloudflare:workers';
      const fetch = async (url, init) => {
        for (let i = 0; i < 200; i++) {
          if (await testEnv.DB.prepare('SELECT 1 FROM test_release').first()) break;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        return Response.json({
          model: JSON.parse(init.body).model,
          choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
            action: 'escalate', groupId: 'platform', articleId: null, draft: 'Unsent draft', reason: 'Private reason',
          }) } }],
        });
      };`;
    app = await start({
      assist: { enabled: true, openai: 'test-only' },
      modules: [{ type: 'ESModule', path, contents: stub + await readFile(path, 'utf8') }],
    });
    await app.db.prepare('CREATE TABLE test_release (ready INTEGER)').run();
    await approveAssist((await client(app)).api, 'openai', ['draft', 'routing']);
    const { origin } = app.url;
    const headers = { origin, 'content-type': 'application/json' };
    const login = await fetch(origin + '/api/v1/local/login', {
      method: 'POST', headers, body: JSON.stringify({ persona: 'admin' }),
    });
    headers.cookie = login.headers.get('set-cookie').split(';')[0];
    const policy = origin + '/api/v1/assist/escalation';
    const { version } = await (await fetch(policy, { headers })).json();
    const configured = await fetch(policy, {
      method: 'PUT', headers: { ...headers, 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ version, provider: 'openai', routes: [{ groupId: 'platform', keywords: ['ProxyGateway'] }] }),
    });
    assert.ok(configured.ok, await configured.text());

    ({ cdp, chrome } = await launchChrome(profile));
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
      assert.fail(`${expression} timed out. ${await evaluate('document.body.innerText.slice(0,900)')}\n${await describePage(evaluate)}`);
    }
    await cdp.send('Page.navigate', { url: origin });
    await wait(`!!document.querySelector('[data-action="login"][data-id="requester"]')`);
    await evaluate(`document.querySelector('[data-action="login"][data-id="requester"]').click()`);
    await wait(`!!document.querySelector('#main [data-action="new-ticket"]')`);
    for (const reopen of [false, true]) {
      await evaluate(`document.querySelector('#main [data-action="new-ticket"]').click()`);
      await wait(`!!document.querySelector('#dialog[open] [name="autoEscalation"]')`);
      assert.equal(await evaluate(`document.querySelectorAll('#create-ticket input:checked').length`), 0);
      await evaluate(`document.querySelector('[name="autoEscalation"]').click()`);
      assert.equal(await evaluate(`document.querySelector('[name="externalAssist"]').checked`), false);
      if (!reopen) await evaluate(`document.querySelector('#dialog').close()`);
    }
    await evaluate(`(() => {
      const form = document.querySelector('#create-ticket');
      const { title, description, category, impact, urgency } = form.elements;
      title.value = 'ProxyGateway';
      description.value = 'Connection failed';
      category.value = 'other';
      impact.value = urgency.value = '1';
      form.requestSubmit();
    })()`);
    await wait(`location.hash.startsWith('#ticket/') && !!document.querySelector('#reply')`);
    const id = await evaluate('location.hash.slice(8)');
    const state = () => app.db.prepare(`SELECT group_id, assignee_id, (SELECT count(*) FROM replies WHERE ticket_id=t.id) replies
      FROM tickets t WHERE id=?`).bind(id).first();
    assert.equal(await evaluate(`Boolean(document.querySelector('[data-ticket-handoff], [data-ticket-assist]'))`), false);
    async function switchUser(persona, route) {
      await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({persona:'${persona}'})}).then(r=>r.status)`);
      await cdp.send('Page.navigate', { url: `${origin}/?staff=${persona}#${route}` });
      await wait(`location.search==='?staff=${persona}' && !!document.querySelector('#nav a')`);
    }
    // An open help desk pane must close if the ticket moves outside its scope.
    await switchUser('agent', `tickets?id=${id}`);
    await wait(`document.querySelector('[data-ticket-assist]')?.innerText.includes('担当グループを確認')`);
    assert.equal(await evaluate(`Boolean(document.querySelector('[data-assist-insert]'))`), false);
    await app.db.prepare('INSERT INTO test_release VALUES (1)').run();
    await wait(`location.hash === '#tickets' && !!document.querySelector('[data-ticket-list]')`);
    assert.equal(await evaluate(`Boolean(document.querySelector('#reply, [data-row-id="${id}"]'))`), false);
    assert.deepEqual(await state(), { group_id: 'platform', assignee_id: null, replies: 0 });
    const memo = await fetch(`${origin}/api/v1/tickets/${id}/replies`, {
      method: 'POST', headers: { ...headers, 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ visibility: 'private', body: 'Investigating' }),
    });
    assert.ok(memo.ok, await memo.text());
    await switchUser('platform-agent', 'home');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 820, deviceScaleFactor: 1, mobile: false });
    await evaluate(`import('/ui.js').then(ui => ui.loadLanguage('en'))`);
    await evaluate(`document.documentElement.dataset.theme='dark'; location.hash='#tickets?id=${id}'`);
    await wait(`!!document.querySelector('[data-assist-accept]')`);
    const panel = `document.querySelector('[data-ticket-handoff]')`;
    assert.match(await evaluate(`${panel}.innerText`), /Acknowledge handoff/);
    assert.match(await evaluate(`${panel}.innerText`), /OpenAI/);
    assert.doesNotMatch(await evaluate(`${panel}.innerText`), /Unsent draft|Private reason/);
    assert.equal(await evaluate(`${panel}.scrollWidth <= ${panel}.clientWidth + 1`), true);
    await evaluate(`document.querySelector('[data-assist-accept]').click()`);
    await wait(`${panel}.innerText.includes('Acknowledged')`);
    assert.equal(await evaluate(`Boolean(document.querySelector('[data-assist-accept]'))`), false);
    assert.deepEqual(await state(), { group_id: 'platform', assignee_id: null, replies: 1 });
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive: true, force: true });
  }
});
