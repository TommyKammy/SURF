import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixture } from '../local/assist-fixture.mjs';
import { entryFromReply } from '../public/tickets-timeline.js';
import { start } from '../local/runtime.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import { externalAssistConsent, ticketPanel } from '../public/views/tickets.js';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

const [article] = fixture.articles;

test('public auto-reply is a separate unchecked opt-in, including for local matching', () => {
  const available = ['openai', 'opencode-go'];
  const local = externalAssistConsent([], null, 'local');
  assert.match(local, /name="autoReply" value="local"/);
  assert.match(local, /条件に合う公開記事.*出典付き.*1回.*担当者/);
  assert.doesNotMatch(local, /P4 で条件|初回応答（SLA）/);
  assert.doesNotMatch(local, /checked|name="externalAssist"|name="autoEscalation"/);
  for (const provider of available) {
    const html = externalAssistConsent(available, 'openai', provider);
    assert.match(html, new RegExp(`name="autoReply" value="${provider}"`));
    assert.match(html, /マスク処理.*記事の抜粋.*テストデータ.*合計1回/);
    assert.match(html, /name="autoEscalation" value="openai"/);
    assert.match(html, /name="externalAssist" value="openai,opencode-go"/);
    assert.doesNotMatch(html, /checked/);
  }
  assert.doesNotMatch(externalAssistConsent(available, 'openai'), /name="autoReply"/);
  assert.doesNotMatch(externalAssistConsent([], null, 'opencode-go'), /name="autoReply"/);
});

test('automatic labels follow the server flag in both views and invite a follow-up only while applicable', () => {
  const ticket = {
    id: 'one', number: 1, kind: 'incident', title: 'TS2307', priority: 4, category: 'other', status: 'open',
    requester_id: 'requester', group_name: 'IT', requester: 'User',
  };
  const user = { id: 'requester', role: 'requester' };
  const reply = { author: 'SURF Assist', body: article.body, auto_reply: true, visibility: 'public' };
  const followup = { author: 'User', body: 'Thanks', visibility: 'public' };
  const visible = ticketPanel(ticket, [reply], false, user);
  assert.match(visible, /data-auto-reply>自動返信/);
  assert.match(visible, /下の返信欄から担当者/);
  const event = entryFromReply(reply, {}, 'ja');
  assert.equal(event.actor.kind, 'service');
  assert.match(event.actor.label, /SURF Assist.*自動返信/);
  assert.doesNotMatch(ticketPanel(ticket, [{ ...reply, auto_reply: false }], false, user), /data-auto-reply/);
  assert.doesNotMatch(ticketPanel(ticket, [followup, reply], false, user), /下の返信欄から担当者/);
  assert.doesNotMatch(ticketPanel({ ...ticket, status: 'closed' }, [reply], false, user), /下の返信欄から担当者/);
});

test('automatic replies refresh in place for both the requester and staff without losing a draft', {
  timeout: 120_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-auto-reply-ui-'));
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
            action: 'answer', groupId: null, articleId: '${article.id}', draft: 'Unsent draft', reason: 'Private reason',
          }) } }],
        });
      };`;
    app = await start({
      assist: { enabled: true, openai: 'test-only' },
      modules: [{ type: 'ESModule', path, contents: stub + await readFile(path, 'utf8') }],
    });
    await app.db.batch([
      app.db.prepare('CREATE TABLE test_release (ready INTEGER)'),
      app.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(article.id),
      app.db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,author_id,created_at)
        VALUES (?,1,?,'IT',?,'company','admin',?)`).bind(article.id, article.title, article.body, new Date().toISOString()),
    ]);
    const { origin } = app.url;
    await approveAssist((await client(app)).api, 'openai', ['draft', 'reply']);
    const headers = { origin, 'content-type': 'application/json' };
    const login = await fetch(origin + '/api/v1/local/login', {
      method: 'POST', headers, body: JSON.stringify({ persona: 'admin' }),
    });
    headers.cookie = login.headers.get('set-cookie').split(';')[0];
    const policy = origin + '/api/v1/assist/auto-reply';
    const { version } = await (await fetch(policy, { headers })).json();
    const configured = await fetch(policy, {
      method: 'PUT', headers: { ...headers, 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ version, provider: 'openai', articles: [{ id: article.id, version: 1, keyword: 'TypeScript' }] }),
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
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 820, deviceScaleFactor: 1, mobile: false });
    for (const reopen of [false, true]) {
      await evaluate(`document.querySelector('#main [data-action="new-ticket"]').click()`);
      await wait(`!!document.querySelector('#dialog[open] [name="autoReply"]')`);
      assert.equal(await evaluate(`document.querySelector('[name="autoReply"]').checked`), false);
      await evaluate(`document.querySelector('[name="autoReply"]').click()`);
      assert.equal(await evaluate(`document.querySelector('[name="externalAssist"]').checked`), false);
      if (!reopen) await evaluate(`document.querySelector('#dialog').close()`);
    }
    const fields = { title: fixture.title, description: fixture.description, category: 'other', impact: 1, urgency: 1, kind: fixture.kind };
    await evaluate(`(() => {
      const form = document.querySelector('#create-ticket');
      for (const [key, value] of Object.entries(${JSON.stringify(fields)})) form.elements.namedItem(key).value = value;
      form.requestSubmit();
    })()`);
    await wait(`location.hash.startsWith('#ticket/') && document.body.innerText.includes('自動返信の対象か')`);
    const id = await evaluate('location.hash.slice(8)');
    const draft = `document.querySelector('#reply textarea')`;
    async function releaseAndCheck(text) {
      await evaluate(`window.composer = ${draft}; composer.value = '${text}'; composer.dispatchEvent(new Event('input',{bubbles:true})); composer.focus()`);
      await app.db.prepare('INSERT INTO test_release VALUES (1)').run();
      await wait(`!!document.querySelector('[data-auto-reply]')`);
      assert.equal(await evaluate(`window.composer === ${draft} && composer.value === '${text}'`), true);
      const list = `document.querySelector('[data-ticket-conversation-list]')`;
      assert.equal(await evaluate(`${list}.querySelector('.body-text').textContent`), article.body);
      assert.equal(await evaluate(`${list}.querySelector('a').hash`), `#knowledge?id=${article.id}&version=1`);
      assert.doesNotMatch(await evaluate(`${list}.innerText`), /Unsent draft|Private reason/);
      assert.equal(await evaluate(`${list}.scrollWidth <= ${list}.clientWidth + 1`), true);
    }
    await releaseAndCheck('Need help');
    assert.match(await evaluate('document.body.innerText'), /下の返信欄から担当者/);
    assert.equal(await evaluate(`performance.getEntriesByType('resource').some(r=>r.name.endsWith('/ticket-assist.js'))`), false);
    await evaluate(`document.querySelector('#reply').requestSubmit()`);
    await wait(`document.querySelectorAll('.conversation li').length===2`);
    assert.doesNotMatch(await evaluate('document.body.innerText'), /下の返信欄から担当者/);
    const rows = await app.db.prepare('SELECT author_id,visibility FROM replies WHERE ticket_id=? ORDER BY rowid').bind(id).all();
    assert.deepEqual(rows.results, [{ author_id: 'surf-assist', visibility: 'public' }, { author_id: 'requester', visibility: 'public' }]);

    // Staff opened the second ticket before its automatic reply landed.
    await app.db.prepare('DELETE FROM test_release').run();
    const second = await evaluate(`fetch('/api/v1/tickets',{method:'POST',headers:{
      'Content-Type':'application/json','idempotency-key':crypto.randomUUID()},
      body:JSON.stringify(${JSON.stringify({ ...fields, autoReply: 'openai' })})}).then(r=>r.json()).then(r=>r.targetId)`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: `${origin}/?staff=1#home` });
    await wait(`location.search==='?staff=1' && !!document.querySelector('#nav a')`);
    await evaluate(`import('/ui.js').then(ui => ui.loadLanguage('en'))`);
    await evaluate(`document.documentElement.dataset.theme='dark'; location.hash='#tickets?id=${second}'`);
    await wait(`document.querySelector('[data-ticket-assist]')?.innerText.includes('Checking eligibility')`);
    await evaluate(`document.querySelector('[name="visibility"][value="private"]').click()`);
    await releaseAndCheck('Internal draft');
    assert.equal(await evaluate(`document.querySelector('[name="visibility"][value="private"]').checked`), true);
    assert.equal(await evaluate(`document.querySelector('[data-auto-reply]').textContent`), 'Automatic reply');
    assert.equal(await evaluate(`Boolean(document.querySelector('[data-ticket-assist]'))`), false);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive: true, force: true });
  }
});
