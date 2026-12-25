import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture } from '../local/assist-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { assistConfirmation, ticketDeadlines, ticketPanel } from '../public/views/tickets.js';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('only the owner can choose a follow-up, while the recorded result is visible to staff', () => {
  const owner = { id: 'requester', role: 'requester' };
  const agent = { id: 'agent', role: 'agent' };
  const follow = { replyId: 'abc', canRespond: true, outcome: null };
  const ticket = { id: 'a', number: 1, status: 'open', kind: 'incident', title: 'TypeScript', priority: 4,
    category: 'other', requester_id: owner.id, assist_followup: follow };
  const replies = [{ id: 'abc', auto_reply: true, author: 'SURF Assist', body: 'Steps' }];
  const render = (patch, user = owner) => ticketPanel({ ...ticket, ...patch }, replies, false, user);
  assert.match(render({}), /data-outcome="resolved".*data-outcome="unresolved"/s);
  const stale=render({assist_followup:{...follow,canResolve:false}});
  assert.match(stale,/再確認.*data-outcome="unresolved"/s);
  assert.doesNotMatch(stale,/data-outcome="resolved"/);
  assert.doesNotMatch(render({}, { ...owner, id: 'other' }), /data-assist-followup/);
  assert.doesNotMatch(render({ can_manage: true }, agent), /data-assist-followup/);
  for (const patch of [{ assist_followup: null }, { assist_followup: { ...follow, canRespond: false } }, { status: 'closed' }]) {
    assert.doesNotMatch(render(patch), /data-assist-followup/);
  }
  assert.match(assistConfirmation('unresolved'), /解決しなかったため、担当者の対応を希望します。/);
  assert.doesNotMatch(assistConfirmation('resolved'), /data-assist-public-text|data-assist-attempt/);
  assert.match(assistConfirmation('unresolved'), /data-assist-attempt/);
  for (const [outcome, handling, label] of [
    ['unresolved', 'helpdesk', /ヘルプデスクで受付済み/],
    ['unresolved', 'transferred', /担当グループに引き継ぎ済み/],
    ['resolved', 'resolved', /自動返信で解決/],
  ]) {
    const patch = { assist_followup: { ...follow, canRespond: false, outcome, handling, respondedAt: '2026-12-12T00:01:00Z' } };
    for (const html of [render(patch), render({ ...patch, can_manage: true }, agent)]) {
      assert.match(html, label);
      assert.match(html, /data-assist-response/);
      assert.doesNotMatch(html, /data-assist-followup/);
    }
  }
});

test('a self-resolved ticket has no human first response countdown', () => {
  const dueAt = '2026-12-12T01:00:00Z';
  const html = ticketDeadlines({ firstResponse: { status: 'not_applicable', dueAt }, resolution: { status: 'met', dueAt, completedAt: dueAt } });
  assert.doesNotMatch(html, /初回応答/);
  assert.match(html, /解決/);
});

test('follow-up confirmation preserves drafts on cancel, replay, transfer and a competing human reply', {
  timeout: 120_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-assist-followup-ui-'));
  let app, cdp, chrome;
  try {
    app = await start();
    const { origin } = app.url;
    const [article] = fixture.articles;
    await app.db.batch([
      app.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(article.id),
      app.db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,author_id,created_at)
        VALUES (?,1,?,'IT',?,'company','admin',?)`).bind(article.id, article.title, article.body, new Date().toISOString()),
    ]);
    const headers = { origin, 'content-type': 'application/json' };
    const login = await fetch(origin + '/api/v1/local/login', {
      method: 'POST', headers, body: JSON.stringify({ persona: 'admin' }),
    });
    headers.cookie = login.headers.get('set-cookie').split(';')[0];
    async function send(path, body, method = 'POST') {
      const response = await fetch(origin + '/api/v1/' + path, {
        method, headers: { ...headers, 'idempotency-key': crypto.randomUUID() }, body: JSON.stringify(body),
      });
      assert.ok(response.ok, await response.text());
    }
    await send('assist/escalation', { version: 1, provider: 'local', followUp: true,
      routes: [{ groupId: 'platform', keywords: ['TypeScript'] }] }, 'PUT');
    await send('assist/auto-reply', { version: 1, provider: 'local',
      articles: [{ id: article.id, version: 1, keyword: 'TypeScript' }] }, 'PUT');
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
    const fields = { title: fixture.title, description: fixture.description, category: 'other',
      impact: 1, urgency: 1, kind: fixture.kind, autoReply: 'local' };
    const panel = `document.querySelector('[data-assist-followup]')`;
    const draft = `document.querySelector('#reply textarea')`;
    const click = selector => evaluate(`document.querySelector('${selector}').click()`);
    async function openTicket() {
      const id = await evaluate(`fetch('/api/v1/tickets',{method:'POST',headers:{
        'Content-Type':'application/json','idempotency-key':crypto.randomUUID()},
        body:JSON.stringify(${JSON.stringify(fields)})}).then(r=>r.json()).then(r=>r.targetId)`);
      await evaluate(`location.hash='#ticket/${id}'`);
      await wait(`!!${panel}`);
      assert.equal(await evaluate(`${panel}.scrollWidth <= ${panel}.clientWidth + 1`), true);
      assert.equal(await evaluate(`${draft}.value`), '');
      await evaluate(`${draft}.value = 'Unsent notes'; ${draft}.dispatchEvent(new Event('input',{bubbles:true}))`);
      return id;
    }

    const first = await openTicket();
    await click('[data-outcome="resolved"]');
    assert.match(await evaluate(`${panel}.innerText`), /クローズせず/);
    await click('[data-action="assist-outcome-cancel"]');
    assert.equal(await evaluate(`${draft}.value`), 'Unsent notes');
    assert.equal((await app.db.prepare('SELECT status FROM tickets WHERE id=?').bind(first).first()).status, 'open');
    // Simulate loss of the first successful response, after the Worker commits.
    await evaluate(`window.keysUsed=[]; window.realFetch=window.fetch;
      window.fetch = async (url,init) => {
        const result=await realFetch(url,init);
        if (url.endsWith('/assist/outcome')) {
          keysUsed.push(init.headers['idempotency-key']);
          if (keysUsed.length===1 && result.ok) throw Error('lost response');
        }
        return result;
      }; true`);
    await click('[data-outcome="resolved"]');
    const submit = '[data-action="assist-outcome-submit"]';
    await click(submit);
    await wait(`!!document.querySelector('[data-assist-confirm] .form-error:not([hidden])')`);
    await click(submit);
    await wait(`!!document.querySelector('#ticket-survey') && !!document.querySelector('[data-assist-response]')`);
    assert.equal(await evaluate('keysUsed.length===2 && !!keysUsed[0] && keysUsed[0]===keysUsed[1]'), true);
    assert.equal(await evaluate(`${draft}.value`), 'Unsent notes');
    assert.equal(await evaluate(`!!document.querySelector('[data-action="reopen-ticket"]')`), true);
    assert.equal(await evaluate(`document.querySelectorAll('.conversation li').length`), 1);
    // Opening an already answered ticket in a new document loads the
    // recorded outcome and normal survey without another set of controls.
    await cdp.send('Page.navigate', { url: `${origin}/?resolved=1#ticket/${first}` });
    await wait(`location.search==='?resolved=1' && !!document.querySelector('#ticket-survey')`);
    assert.match(await evaluate(`document.querySelector('[data-assist-response]').innerText`), /自動返信で解決/);
    assert.equal(await evaluate(`!!${panel}`), false);

    const close = '[data-action="confirm-ticket"]';
    assert.equal(await evaluate(`document.querySelector('${close}').textContent`), 'クローズする');
    await click(close);
    await wait(`!!document.querySelector('.ticket-actionbar .badge.closed')`);
    await click('[data-action="reopen-ticket"]');
    await wait(`!!document.querySelector('.ticket-actionbar .badge.open')`);
    assert.equal(await evaluate(`!!${panel}`), false);

    // A competing human reply invalidates the confirmation without posting a second reply.
    const stale = await openTicket();
    await click('[data-outcome="unresolved"]');
    await send(`tickets/${stale}/replies`, { body: 'A human reply', visibility: 'public' });
    await click(submit);
    await wait(`document.body.innerText.includes('A human reply')`);
    assert.equal(await evaluate(`!!document.querySelector('[data-assist-response]')`), false);
    assert.equal(await evaluate(`${draft}.value`), 'Unsent notes');

    await evaluate(`import('/ui.js').then(ui => ui.loadLanguage('en'))`);
    await evaluate(`document.documentElement.dataset.theme='dark'`);
    const second = await openTicket();
    await click('[data-outcome="unresolved"]');
    await evaluate(`(() => {
      const input=document.querySelector('[data-assist-attempt]');
      input.value='completed';
      input.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    const preview = await evaluate(`document.querySelector('[data-assist-public-text]').textContent`);
    assert.equal(preview, 'The issue is still unresolved. I would like help from a person.');
    await evaluate(`document.querySelector('${submit}').click(); document.querySelector('#reply').requestSubmit()`);
    await wait(`document.querySelector('[data-assist-response]')?.innerText.includes('Transferred')`);
    assert.equal(await evaluate(`${draft}.value`), 'Unsent notes');
    const replies = await app.db.prepare('SELECT body FROM replies WHERE ticket_id=? ORDER BY rowid').bind(second).all();
    assert.deepEqual(replies.results, [{ body: article.body }, { body: preview }]);
    const row = await app.db.prepare('SELECT group_id,status FROM tickets WHERE id=?').bind(second).first();
    assert.deepEqual(row, { group_id: 'platform', status: 'open' });
    await cdp.send('Page.navigate', { url: `${origin}/?transferred=1#tickets?id=${second}` });
    await wait(`location.search==='?transferred=1' && !!document.querySelector('[data-assist-response]')`);
    assert.equal(await evaluate(`!!document.querySelector('[data-ticket-handoff], [data-assist-followup]')`), false);
    assert.match(await evaluate(`document.querySelector('[data-assist-response]').innerText`), /担当グループに引き継ぎ済み/);
    assert.match(await evaluate(`document.querySelector('[data-assist-response]').innerText`), /最後まで試した/);
    assert.equal(await evaluate(`!!document.querySelector('[data-assist-brief]')`),false);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'platform-agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: `${origin}/?staff=1#tickets?id=${second}` });
    await wait(`!!document.querySelector('[data-ticket-handoff] [data-assist-accept]')`);
    await wait(`!!document.querySelector('[data-brief-deadlines] .deadline-item')`);
    const brief=await evaluate(`document.querySelector('[data-assist-brief]').innerText`);
    assert.match(brief,/最後まで試した/);
    assert.match(brief,/繰り返さず/);
    assert.match(brief,/初回応答/);
    assert.doesNotMatch(brief,/Unsent notes/);
    assert.match(await evaluate(`document.querySelector('[data-ticket-handoff]').innerText`), /自動返信では解決せず[\s\S]*依頼者の希望に基づく/);
    assert.match(await evaluate(`document.querySelector('.conversation').innerText`), /The issue is still unresolved/);
    assert.equal(await evaluate(`!!document.querySelector('[data-assist-response]') && !${panel}`), true);
    assert.equal(await evaluate(`${draft}.value`), '');
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive: true, force: true });
  }
});

test('staff brief preserves clarification history, respects restricted input and separates follow-up states',async()=>{
  const {staffHandoff}=await import('../public/views/assist-handoff.js');
  const user={role:'agent'};
  const ticket={can_manage:true,group_name:'Support',title:'Trouble',status:'open',priority:4};
  const turns=[{question:'service',answer:'App <X>',tried:'Restart'}];
  const dialog={state:'human',reason:'tried',turns};
  const show=(patch)=>staffHandoff({...ticket,...patch},user);
  const history=show({assist_dialog:dialog});
  assert.match(history,/App &lt;X&gt;/);
  assert.match(history,/Restart/);
  assert.match(history,/繰り返さず/);
  assert.match(show({assist_dialog:{...dialog,reason:'restricted',turns:[]}}),/保存されなかった/);
  assert.equal(show({assist_dialog:dialog,can_manage:false}),'');
  assert.equal(show({assist_dialog:dialog,merged:true}),'');
  assert.equal(staffHandoff({...ticket,assist_dialog:dialog},{role:'requester'}),'');
  const exchange={guidance:'Original steps',articleVersion:4};
  const view=(result,patch)=>show({assist_followup:{exchange,...result},...patch});
  assert.match(view({}),/結果の申告なし/);
  assert.match(view({outcome:'resolved',reopened:true}),/再オープン.*再開の理由/s);
  assert.match(view({outcome:'unresolved',attempt:'not_started'}),/まだ試していない.*始める前/s);
  assert.match(view({outcome:'unresolved',attempt:'blocked'},{priority:1}),/影響範囲と初動/);
  assert.match(view({outcome:'unresolved'},{title:'権限の付与'}),/本人確認/);
  assert.match(view({exchange:{...exchange,requesterReply:'追加情報',lastSpeaker:'requester'}}),/結果未申告.*追加情報/s);
  assert.doesNotMatch(view({outcome:'resolved'},{status:'resolved'}),/data-brief-next|data-brief-deadlines/);
});
