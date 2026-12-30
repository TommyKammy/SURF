// Browser checks for administrator approval of external AI destinations.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from '../local/assist-fixture.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import { start } from '../local/runtime.mjs';
import { browser } from './company-helpers.mjs';

const incident = {
  kind: fixture.kind, category: fixture.category, impact: 1, urgency: 1,
  title: fixture.title, description: fixture.description,
};

async function waitAssist(api, id) {
  for (let i = 0; i < 300; i++) {
    const data = await api('agent', 'tickets/' + id + '/assist');
    if (data.status !== 'pending' && data.routingNote !== 'pending') return data;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail('assist suggestion did not settle');
}

async function setup(t) {
  let outbound = 0;
  const app = await start({
    assist: { enabled: true, openai: 'test-only-key', 'opencode-go': 'test-only-key' },
    outboundService: () => { outbound++; return new Response(null, { status: 403 }); },
  });
  t.after(() => app.mf.dispose());
  const ctx = await client(app, ['platform-agent']);
  const [article] = fixture.articles;
  await ctx.api('admin', 'articles', {
    title: article.title, body: article.body, category: 'IT/開発', visibility: 'company', publication: 'publish',
  });
  const { targetId: id } = await ctx.api('requester', 'tickets', { ...incident, externalAssist: ['openai'] });
  await waitAssist(ctx.api, id);
  return { app, ctx, id, outbound: () => outbound };
}

async function revokeExternal(api, provider) {
  const current = await api('admin', 'assist/external');
  const items = Object.fromEntries(current.purposes.map(item => [item.id, [...item.items]]));
  return api('admin', 'assist/external', {
    version: current.version, provider, purposes: [], items,
  }, 'PUT');
}

async function uiLogin({ cdp, evaluate, until }, origin, persona) {
  await cdp.send('Page.navigate', { url: origin });
  await until(`!!document.querySelector('[data-action="login"][data-id="${persona}"]')`);
  await evaluate(`document.querySelector('[data-action="login"][data-id="${persona}"]').click()`);
  await until("!!document.querySelector('#nav a')");
}

const confirmAccept = () => {
  window.confirm = message => { window.externalConfirm = message; return true; };
};

test('administrator approves and revokes a purpose, the staff ticket shows the button and unapproved notice, and history remains', {
  timeout: 120_000,
}, async t => {
  const s = await setup(t);
  await browser(t, async ({ cdp, evaluate, until }) => {
    await uiLogin({ cdp, evaluate, until }, s.app.url.origin, 'admin');
    await evaluate("location.hash='#assist?view=external'");
    await until("location.hash==='#assist?view=external' && !!document.querySelector('[data-assist-external] [data-external-form]')");
    const tabs = await evaluate("[...document.querySelectorAll('[data-assist-tabs=\"primary\"] a')].map(a=>[a.getAttribute('href'),a.textContent.trim()])");
    const transfer = tabs.findIndex(([href]) => href === '#assist?view=transfer');
    const external = tabs.findIndex(([href]) => href === '#assist?view=external');
    assert.ok(transfer >= 0 && external === transfer + 1);
    assert.equal(tabs[external][1], '外部AI');

    const notice = await evaluate("document.querySelector('[data-external-notice]').innerText");
    assert.match(notice, /外部AIへは、ここで承認した送信先と目的にだけ送信します。起票者の同意と緊急停止の確認は、承認の後も続きます。/);
    assert.match(notice, /個人情報の一部は自動で伏せますが、完全ではありません。/);

    const card = `document.querySelector('[data-external-form][data-provider="openai"]')`;
    const initial = await evaluate(`${card}.innerText`);
    assert.match(initial, /未承認/);
    assert.match(initial, /OpenAI/);
    assert.match(initial, /api\.openai\.com/);
    assert.match(initial, /gpt-6\.1-terra/);
    assert.match(initial, /件名（140文字まで）/);
    assert.match(initial, /詳細（1,600文字まで）/);
    assert.match(initial, /候補の記事/);
    assert.equal(await evaluate(`${card}.querySelectorAll('input[name="purpose"]').length`), 3);
    assert.match(await evaluate("document.querySelector('[data-external-history-section]').innerText"), /承認の履歴はありません/);

    await evaluate(`(${confirmAccept})()`);
    await evaluate(`${card}.querySelector('input[name="purpose"][value="draft"]').click()`);
    await evaluate(`${card}.querySelector('[type="submit"]').click()`);
    await until("document.querySelector('[data-external-form][data-provider=\"openai\"]')?.innerText.includes('承認済み')");
    assert.match(await evaluate('window.externalConfirm'), /OpenAI/);
    assert.match(await evaluate('window.externalConfirm'), /api\.openai\.com/);
    assert.match(await evaluate('window.externalConfirm'), /担当者の回答案/);
    assert.match(await evaluate("document.querySelector('[data-external-form][data-provider=\"openai\"]').innerText"), /高橋 蓮/);
    assert.doesNotMatch(await evaluate("document.querySelector('[data-assist-external]').innerText"), /<time/);
    let history = await evaluate("[...document.querySelectorAll('[data-external-history]')].map(el=>el.innerText)");
    assert.equal(history.length, 1);
    assert.match(history[0], /高橋 蓮/);
    assert.match(history[0], /OpenAI/);
    assert.match(history[0], /担当者の回答案/);

    // Revoke through the screen; the approval disappears and the history keeps it.
    await evaluate("document.querySelector('[data-external-form][data-provider=\"openai\"] [data-external-revoke]').click()");
    await until("document.querySelector('[data-external-form][data-provider=\"openai\"]')?.innerText.includes('未承認')");
    assert.equal(await evaluate("document.querySelector('[data-external-form][data-provider=\"openai\"] [data-external-revoke]')"), null);
    history = await evaluate("[...document.querySelectorAll('[data-external-history]')].map(el=>el.innerText)");
    assert.equal(history.length, 2);
    assert.match(history[0], /取消/);
    assert.match(history[0], /OpenAI/);

    // Approve again through the API, then the staff side offers the external AI button.
    await approveAssist(s.ctx.api, 'openai', ['draft']);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: s.app.url.origin + '/?agent=1#tickets?id=' + s.id });
    await until("location.search==='?agent=1' && !!document.querySelector('[data-ticket-assist] [data-assist-provider=\"openai\"]')");
    assert.equal(await evaluate("!!document.querySelector('[data-ticket-assist] [data-assist-unapproved]')"), false);

    // Revoking while the panel is open rejects the action with the same notice as the stop.
    await revokeExternal(s.ctx.api, 'openai');
    await evaluate("window.confirm=()=>true; document.querySelector('[data-ticket-assist] [data-assist-provider=\"openai\"]').click()");
    await until("document.querySelector('#toast').textContent==='管理者が承認していないため、外部AIは使えません。'");
    await until("!!document.querySelector('[data-ticket-assist] [data-assist-unapproved]')");
    assert.equal(await evaluate("document.querySelector('[data-ticket-assist] [data-assist-unapproved]').textContent"),
      '管理者が承認していないため、外部AIは使えません。');
    assert.equal(await evaluate("document.querySelectorAll('[data-ticket-assist] [data-assist-provider]').length"), 0);
    assert.equal(s.outbound(), 0);

    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'admin'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: s.app.url.origin + '/?admin=2#assist?view=external' });
    await until("location.search==='?admin=2' && document.querySelector('[data-external-form][data-provider=\"openai\"]')?.innerText.includes('未承認')");
    history = await evaluate("[...document.querySelectorAll('[data-external-history]')].map(el=>el.innerText)");
    assert.equal(history.length, 4);
    assert.match(history[0], /取消/);
    assert.match(history[1], /担当者の回答案/);
    assert.match(history[1], /高橋 蓮/);
  });
  assert.equal(s.outbound(), 0);
});

test('external approval screen and settings notices work in English, dark mode and 390px, and agents have no tab', {
  timeout: 120_000,
}, async t => {
  const s = await setup(t);
  const now = new Date().toISOString();
  await s.app.db.batch([
    s.app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (2,'openai','[]',?)`).bind(now),
    s.app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (2,'openai','[]',?)`).bind(now),
  ]);
  await browser(t, async ({ cdp, evaluate, until }) => {
    await uiLogin({ cdp, evaluate, until }, s.app.url.origin, 'admin');
    await evaluate("location.hash='#assist?view=reply'");
    await until("!!document.querySelector('#auto-reply-policy [data-retired-note]')");
    let note = await evaluate("document.querySelector('#auto-reply-policy [data-retired-note]').innerText");
    assert.equal(note, '外部AIによる自動返信は使えません。ローカル判定を選ぶか、停止を保存してください。');
    assert.equal(await evaluate("document.querySelector('#auto-reply-policy select[name=provider]').value"), 'off');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#auto-reply-policy select[name=provider] option')].map(o=>o.value)"), ['off', 'local']);
    assert.equal(await evaluate("!!document.querySelector('#auto-reply-policy [data-unapproved-note]')"), false);

    await evaluate("location.hash='#assist?view=transfer'");
    await until("!!document.querySelector('#escalation-policy [data-retired-note]')");
    note = await evaluate("document.querySelector('#escalation-policy [data-retired-note]').innerText");
    assert.equal(note, '外部AIによる自動転送は使えません。ローカル判定を選ぶか、停止を保存してください。');
    assert.equal(await evaluate("document.querySelector('#escalation-policy select[name=provider]').value"), 'off');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#escalation-policy select[name=provider] option')].map(o=>o.value)"), ['off', 'local']);

    await evaluate("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await evaluate("document.documentElement.dataset.theme='dark'; location.hash='#assist?view=external&lang=en'");
    await until("location.hash.startsWith('#assist?view=external') && !!document.querySelector('[data-external-form]') && document.querySelector('#main h1')?.textContent==='External AI'");
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    const tabs = await evaluate("[...document.querySelectorAll('[data-assist-tabs=\"primary\"] a')].map(a=>a.textContent.trim())");
    assert.ok(tabs.includes('External AI'));
    const text = await evaluate("document.querySelector('#main').innerText");
    assert.doesNotMatch(text, /[\u3040-\u30ff\u3400-\u9fff]/);
    assert.match(text, /Not approved/);
    assert.match(text, /Save approval/);
    assert.match(text, /Approval history/);
    assert.match(text, /Staff reply draft/);
    assert.match(text, /Subject \(up to 140 characters\)/);
    assert.match(text, /personal information/i);
    assert.equal(await evaluate("document.querySelector('[data-external-status]').textContent"), 'Not approved');
    assert.equal(await evaluate("document.documentElement.scrollWidth <= 390"), true);
    assert.equal(await evaluate("document.querySelector('[data-assist-external]').scrollWidth <= document.querySelector('[data-assist-external]').clientWidth + 1"), true);
    assert.notEqual(await evaluate("getComputedStyle(document.body).backgroundColor"), 'rgb(255, 255, 255)');

    await evaluate("location.hash='#assist?view=reply&lang=en'");
    await until("!!document.querySelector('#auto-reply-policy [data-retired-note]') && document.querySelector('#main h1')?.textContent==='Automatic replies'");
    assert.equal(await evaluate("document.querySelector('#auto-reply-policy [data-retired-note]').innerText"),
      'External AI cannot be used for automatic replies. Choose local rules or save Off.');
    assert.equal(await evaluate("document.querySelector('#auto-reply-policy select[name=provider]').value"), 'off');
    await evaluate("document.querySelector('#auto-reply-policy [type=submit]').click()");
    await until("!document.querySelector('#auto-reply-policy [data-retired-note]')");
    assert.deepEqual(await evaluate("fetch('/api/v1/assist/auto-reply').then(r=>r.json()).then(d=>[d.version,d.provider,d.retired??false])"),
      [3, 'off', false]);
    assert.equal(await evaluate("document.querySelector('#auto-reply-policy select[name=provider]').value"), 'off');

    await evaluate("location.hash='#assist?view=transfer&lang=en'");
    await until("!!document.querySelector('#escalation-policy [data-retired-note]') && document.querySelector('#escalation-policy [data-retired-note]').textContent.startsWith('External AI')");
    assert.equal(await evaluate("document.querySelector('#escalation-policy [data-retired-note]').innerText"),
      'External AI cannot be used for automatic transfers. Choose local rules or save Off.');
    await evaluate("document.querySelector('#escalation-policy [type=submit]').click()");
    await until("!document.querySelector('#escalation-policy [data-retired-note]')");
    assert.deepEqual(await evaluate("fetch('/api/v1/assist/escalation').then(r=>r.json()).then(d=>[d.version,d.provider,d.retired??false])"),
      [3, 'off', false]);
    assert.equal(await evaluate("document.querySelector('#escalation-policy select[name=provider]').value"), 'off');

    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: s.app.url.origin + '/?agent=1#assist' });
    await until("location.search==='?agent=1' && !!document.querySelector('#main') && !document.querySelector('#main').hasAttribute('aria-busy')");
    assert.equal(await evaluate("!!document.querySelector('[data-assist-tabs=\"primary\"] a[href=\"#assist?view=external\"]')"), false);
    await evaluate("location.hash='#assist?view=external'");
    await until("document.querySelector('#main h1')?.textContent==='権限がありません。'");
    assert.equal(await evaluate("!!document.querySelector('[data-external-form]')"), false);
  });
  assert.equal(s.outbound(), 0);
});
