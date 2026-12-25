// Browser checks for the emergency stop display and local fallback.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from '../local/assist-fixture.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import enOperations from '../public/locales/en-operations.js';
import enTickets from '../public/locales/en-tickets.js';
import { browser } from './company-helpers.mjs';

const [article] = fixture.articles;
const incident = {
  kind: fixture.kind, category: fixture.category, impact: 1, urgency: 1,
  title: fixture.title, description: fixture.description,
};
const resolution = 'プロジェクトのルートで npm ci を実行し、npm run build で確認してください。';
const pausedMessage = '緊急停止中のため、外部AIは使えません。';
const pausedMessageEn = enTickets[pausedMessage];
const effectPausedJa = 'AI は依頼者への返信・転送を行いません。担当者の操作を含め、外部AIへの送信もすべて止めています。';
const effectPausedEn = 'AI does not reply to or transfer tickets for requesters. All requests to external AI, including those started by staff, are also stopped.';
const stopConfirmJa = '緊急停止します。自動の返信・振り分けと、担当者の操作を含む外部AIへの送信をすべて止めます。よろしいですか？';

async function setup(t, purposes = []) {
  let outbound = 0;
  const app = await start({
    assist: { enabled: true, openai: 'test-only-key', 'opencode-go': 'test-only-key' },
    outboundService: () => { outbound++; return new Response(null, { status: 403 }); },
  });
  t.after(() => app.mf.dispose());
  const ctx = await client(app);
  const { targetId: articleId } = await ctx.api('admin', 'articles', {
    title: article.title, body: article.body, category: 'IT/開発', visibility: 'company', publication: 'publish',
  });
  if (purposes.length) await approveAssist(ctx.api, 'openai', purposes);
  return { app, ctx, articleId, outbound: () => outbound };
}

async function setMode(s, mode) {
  const current = await s.ctx.api('admin', 'assist/mode');
  const saved = await s.ctx.api('admin', 'assist/mode', { version: current.version, mode }, 'PUT');
  assert.equal(saved.mode, mode);
}

async function createTicket(s, patch = {}) {
  const { targetId } = await s.ctx.api('requester', 'tickets', { ...incident, ...patch });
  return targetId;
}

async function waitAssist(s, id) {
  for (let i = 0; i < 300; i++) {
    const data = await s.ctx.api('agent', 'tickets/' + id + '/assist');
    if (data.status !== 'pending' && data.routingNote !== 'pending') return data;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail('assist suggestion did not settle');
}

async function resolvedKnowledgeTicket(s) {
  const { targetId } = await s.ctx.api('requester', 'tickets', { ...incident, knowledgeAssist: ['openai'] });
  const path = 'tickets/' + targetId;
  await s.ctx.api('agent', path + '/replies', { visibility: 'private', body: '内部メモは共有しない。' });
  await s.ctx.api('agent', path + '/replies', { visibility: 'public', body: resolution });
  const { ticket } = await s.ctx.api('agent', path);
  await s.ctx.api('agent', path, {
    version: ticket.version, status: 'resolved', category: ticket.category, impact: 1, urgency: 1,
    groupId: ticket.group_id, assigneeId: ticket.assignee_id, tags: '',
  }, 'PATCH');
  return targetId;
}

async function uiLogin({ cdp, evaluate, until }, origin, persona) {
  await cdp.send('Page.navigate', { url: origin });
  await until(`!!document.querySelector('[data-action="login"][data-id="${persona}"]')`);
  await evaluate(`document.querySelector('[data-action="login"][data-id="${persona}"]').click()`);
  await until("location.hash==='#home' && !document.querySelector('#account').hidden");
}

async function openKnowledge({ evaluate, until }, id) {
  await evaluate(`location.hash=${JSON.stringify('#tickets?id=' + id)}`);
  await until("!!document.querySelector('[data-knowledge-assist]')");
  await evaluate("document.querySelector('[data-knowledge-assist]').parentElement.scrollIntoView({ block: 'center' })");
  await until("!document.querySelector('[data-knowledge-assist]').hidden && document.querySelector('[data-knowledge-assist]').getClientRects().length > 0");
  await evaluate("document.querySelector('[data-knowledge-assist]').click()");
  await until("!!document.querySelector('#dialog[open] #knowledge-assist')");
}

const ticketHash = id => '#tickets?id=' + id;

test('ticket assist shows the paused state in Japanese and English at 390px and keeps local drafts usable', async (t) => {
  const s = await setup(t, ['draft']);
  const id = await createTicket(s, { externalAssist: ['openai'] });
  const ready = await waitAssist(s, id);
  assert.equal(ready.suggestion.article.id, s.articleId);
  await setMode(s, 'paused');
  await browser(t, async ({ cdp, evaluate, until }) => {
    await uiLogin({ cdp, evaluate, until }, s.app.url.origin, 'agent');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await evaluate(`location.hash=${JSON.stringify(ticketHash(id))}`);
    await until("!!document.querySelector('[data-ticket-assist] [data-assist-paused]') && !!document.querySelector('[data-assist-insert]')");
    const paused = `document.querySelector('[data-ticket-assist] [data-assist-paused]')`;
    assert.equal(await evaluate(`${paused}.getAttribute('role')`), 'status');
    assert.equal(await evaluate(`${paused}.textContent`), pausedMessage);
    assert.equal(await evaluate("document.querySelectorAll('[data-ticket-assist] [data-assist-provider]').length"), 0);
    assert.equal(await evaluate("document.querySelector('[data-ticket-assist]').scrollWidth <= document.querySelector('[data-ticket-assist]').clientWidth + 1"), true);
    const draft = await evaluate(`document.querySelector('[data-ticket-assist] .assist-text').textContent`);
    await evaluate("document.querySelector('#reply [name=\"visibility\"][value=\"public\"]').click(); document.querySelector('[data-assist-insert]').click()");
    assert.equal(await evaluate("document.querySelector('#reply textarea[name=body]').value"), draft);

    await evaluate("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await evaluate("location.hash='#home'");
    await until("location.hash==='#home' && !!document.querySelector('#main')");
    await evaluate(`location.hash=${JSON.stringify(ticketHash(id))}`);
    await until("!!document.querySelector('[data-ticket-assist] [data-assist-paused]')");
    assert.equal(await evaluate(`${paused}.textContent`), pausedMessageEn);
    assert.equal(await evaluate(`${paused}.getAttribute('role')`), 'status');
    assert.equal(await evaluate("document.querySelector('[data-ticket-assist]').scrollWidth <= document.querySelector('[data-ticket-assist]').clientWidth + 1"), true);
  });
  assert.equal(s.outbound(), 0);
});

test('ticket assist shows ASSIST_PAUSED when stopped after opening and reloads the panel', async (t) => {
  const s = await setup(t, ['draft']);
  const id = await createTicket(s, { externalAssist: ['openai'] });
  await waitAssist(s, id);
  await browser(t, async ({ cdp, evaluate, until }) => {
    await uiLogin({ cdp, evaluate, until }, s.app.url.origin, 'agent');
    await evaluate("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await evaluate(`location.hash=${JSON.stringify(ticketHash(id))}`);
    await until("!!document.querySelector('[data-ticket-assist] [data-assist-provider=\"openai\"]')");
    assert.equal(await evaluate("!!document.querySelector('[data-ticket-assist] [data-assist-paused]')"), false);
    await setMode(s, 'paused');
    await evaluate("window.confirm=()=>true; document.querySelector('[data-ticket-assist] [data-assist-provider=\"openai\"]').click()");
    await until(`document.querySelector('#toast').textContent===${JSON.stringify(pausedMessageEn)}`);
    await until("!!document.querySelector('[data-ticket-assist] [data-assist-paused]')");
    assert.equal(await evaluate("document.querySelector('[data-ticket-assist] [data-assist-paused]').textContent"), pausedMessageEn);
  });
  assert.equal(s.outbound(), 0);
});

test('knowledge drafting shows the paused state in Japanese and English at 390px and keeps local creation available', async (t) => {
  const s = await setup(t, ['knowledge']);
  const jaId = await resolvedKnowledgeTicket(s);
  const enId = await resolvedKnowledgeTicket(s);
  await setMode(s, 'paused');
  await browser(t, async ({ cdp, evaluate, until }) => {
    await uiLogin({ cdp, evaluate, until }, s.app.url.origin, 'agent');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await openKnowledge({ evaluate, until }, jaId);
    const note = `document.querySelector('#knowledge-assist [data-knowledge-paused]')`;
    await until(`!${note}.hidden`);
    assert.equal(await evaluate(`${note}.getAttribute('role')`), 'status');
    assert.equal(await evaluate(`${note}.textContent`), pausedMessage);
    assert.deepEqual(await evaluate("[...document.querySelector('#knowledge-assist [name=provider]').options].map(o=>o.value)"), ['local']);
    assert.equal(await evaluate("document.querySelector('#knowledge-assist').scrollWidth <= document.querySelector('#knowledge-assist').clientWidth + 1"), true);
    await evaluate("document.querySelector('#knowledge-assist [type=submit]').click()");
    await until("location.hash.startsWith('#knowledge?mode=drafts&draft=')");
    const drafts = await s.app.db.prepare("SELECT count(*) AS n FROM article_drafts WHERE author_id='agent'").first();
    assert.equal(drafts.n, 1);

    await evaluate("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await evaluate("location.hash='#home'");
    await until("location.hash==='#home' && !!document.querySelector('#main')");
    await openKnowledge({ evaluate, until }, enId);
    await until("!document.querySelector('#knowledge-assist [data-knowledge-paused]').hidden");
    assert.equal(await evaluate(`${note}.textContent`), pausedMessageEn);
    assert.equal(await evaluate(`${note}.getAttribute('role')`), 'status');
    assert.equal(await evaluate("document.querySelector('#knowledge-assist').scrollWidth <= document.querySelector('#knowledge-assist').clientWidth + 1"), true);
  });
  assert.equal(s.outbound(), 0);
});

test('knowledge drafting shows ASSIST_PAUSED after opening and returns to local input', async (t) => {
  const s = await setup(t, ['knowledge']);
  const id = await resolvedKnowledgeTicket(s);
  await browser(t, async ({ cdp, evaluate, until }) => {
    await uiLogin({ cdp, evaluate, until }, s.app.url.origin, 'agent');
    await evaluate("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await evaluate("location.hash='#home'");
    await until("location.hash==='#home' && !!document.querySelector('#main')");
    await openKnowledge({ evaluate, until }, id);
    assert.ok((await evaluate("document.querySelector('#knowledge-assist [name=provider]').value")) === 'local');
    await evaluate(`(() => { const f=document.querySelector('#knowledge-assist');
      f.elements.provider.value='openai'; f.elements.provider.dispatchEvent(new Event('change'));
      f.elements.externalConsent.click(); })()`);
    assert.equal(await evaluate("document.querySelector('#knowledge-assist [type=submit]').disabled"), false);
    await setMode(s, 'paused');
    await evaluate("document.querySelector('#knowledge-assist [type=submit]').click()");
    await until(`document.querySelector('#knowledge-assist .form-error:not([hidden])')?.textContent===${JSON.stringify(pausedMessageEn)}`);
    assert.equal(await evaluate("document.querySelector('#knowledge-assist [data-knowledge-paused]').hidden"), false);
    assert.equal(await evaluate("document.querySelector('#knowledge-assist [data-knowledge-paused]').textContent"), pausedMessageEn);
    assert.equal(await evaluate("document.querySelector('#knowledge-assist [name=provider]').disabled"), false);
    await evaluate(`(() => { const f=document.querySelector('#knowledge-assist');
      f.elements.provider.value='local'; f.elements.provider.dispatchEvent(new Event('change')); })()`);
    assert.equal(await evaluate("document.querySelector('#knowledge-assist [type=submit]').disabled"), false);
    await evaluate("document.querySelector('#knowledge-assist [type=submit]').click()");
    await until("location.hash.startsWith('#knowledge?mode=drafts&draft=')");
    assert.equal((await s.app.db.prepare("SELECT count(*) AS n FROM article_drafts WHERE author_id='agent'").first()).n, 1);
  });
  assert.equal(s.outbound(), 0);
});

test('AI Operations uses the complete stop confirmation and paused explanation in Japanese and English', async (t) => {
  const s = await setup(t);
  await browser(t, async ({ cdp, evaluate, until }) => {
    await uiLogin({ cdp, evaluate, until }, s.app.url.origin, 'admin');
    await evaluate("location.hash='#assist'");
    await until("!!document.querySelector('[data-assist-hub-automation]') && !!document.querySelector('[data-action=\"assist-hub-stop\"]')");
    await evaluate("window.confirm=message=>{window.confirmCopy=message;return false}; document.querySelector('[data-action=\"assist-hub-stop\"]').click()");
    await until("typeof window.confirmCopy==='string'");
    assert.equal(await evaluate('window.confirmCopy'), stopConfirmJa);

    await setMode(s, 'paused');
    await evaluate("location.hash='#tickets'");
    await until("location.hash==='#tickets' && !!document.querySelector('#main')");
    await evaluate("location.hash='#assist'");
    await until("!!document.querySelector('[data-assist-hub-effect]')");
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-effect]').textContent"), effectPausedJa);

    await evaluate("import('/ui.js').then(ui=>ui.loadLanguage('en'))");
    await evaluate("location.hash='#tickets'");
    await until("location.hash==='#tickets' && !!document.querySelector('#main')");
    await evaluate("location.hash='#assist'");
    await until("!!document.querySelector('[data-assist-hub-effect]')");
    assert.equal(await evaluate("document.querySelector('[data-assist-hub-effect]').textContent"), effectPausedEn);

    await setMode(s, 'normal');
    await evaluate("location.hash='#tickets'");
    await until("location.hash==='#tickets' && !!document.querySelector('#main')");
    await evaluate("location.hash='#assist'");
    await until("!!document.querySelector('[data-action=\"assist-hub-stop\"]')");
    await evaluate("window.confirmCopy=''; document.querySelector('[data-action=\"assist-hub-stop\"]').click()");
    await until("typeof window.confirmCopy==='string' && window.confirmCopy.length>0");
    assert.equal(await evaluate('window.confirmCopy'), enOperations[stopConfirmJa]);
  });
  assert.equal(s.outbound(), 0);
});
