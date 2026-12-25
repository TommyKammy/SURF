import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { browser, ok, site } from './company-helpers.mjs';
import { CHROME_BIN, chromeAvailable, sleep } from './chrome.mjs';

async function standardSite(t) {
  const app = await start();
  t.after(() => app.mf.dispose());
  const origin = app.url.origin;
  function call(path, cookie, body, method = body ? 'POST' : 'GET', key = crypto.randomUUID()) {
    const headers = { origin };
    if (cookie) headers.cookie = cookie;
    if (body) {
      headers['content-type'] = 'application/json';
      headers['idempotency-key'] = key;
    }
    return fetch(origin + '/api/v1/' + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function login(persona) {
    const response = await call('local/login', null, { persona });
    assert.equal(response.status, 200, persona);
    return response.headers.get('set-cookie').split(';')[0];
  }
  return { ...app, origin, call, login };
}

async function publishArticle(s, admin, fields) {
  const response = await s.call('articles', admin, {
    category: 'IT/テスト', visibility: 'company', publication: 'publish', ...fields,
  });
  return (await ok(response)).targetId;
}

function policyPayload(code, title, body, extra = {}) {
  return {
    code, title, edition: '1.0', owner: '情報システム部', classification: 'internal', audience: 'company',
    effective: '2026-01-01', reviewer: 'agent', filename: code + '.md', ai: true,
    bytes: Buffer.from(body).toString('base64'), ...extra,
  };
}

async function publishPolicy(s, admin, reviewer, code, title, body, extra = {}) {
  const created = await ok(await s.call('policies', admin, policyPayload(code, title, body, extra)));
  const detail = await ok(await s.call('policies/' + created.targetId, admin));
  await ok(await s.call('policies/' + created.targetId + '/decision', reviewer, {
    outcome: 'approved', sha256: detail.source.sha256, bodySha256: detail.body_sha256,
  }));
  return created.targetId;
}

async function loginUi(evaluate, until, origin, persona = 'admin') {
  await evaluate(`location.href='${origin}'`);
  await until(`!!document.querySelector('[data-action="login"][data-id="${persona}"]')`);
  await evaluate(`document.querySelector('[data-action="login"][data-id="${persona}"]').click()`);
  await until("!!document.querySelector('#nav a')");
}

function navState() {
  return `(() => {
    const read = (level) => {
      const nav = document.querySelector('[data-assist-tabs="' + level + '"]');
      return nav ? [...nav.querySelectorAll('a')].map((a) => ({
        href: a.getAttribute('href'), text: a.textContent.trim(), current: a.getAttribute('aria-current'),
      })) : null;
    };
    const current = (level) => {
      const nav = document.querySelector('[data-assist-tabs="' + level + '"]');
      return nav ? [...nav.querySelectorAll('a[aria-current="page"]')].map((a) => a.textContent.trim()) : [];
    };
    return {
      primary: read('primary'), secondary: read('secondary'),
      primaryCurrent: current('primary'), secondaryCurrent: current('secondary'),
      sidebar: document.querySelector('#nav a[href="#assist"]')?.getAttribute('aria-current') ?? null,
    };
  })()`;
}

test('Chrome: AI Operations tabs, nested navigation, old URLs and back history', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  await browser(t, async ({ evaluate, until }) => {
    await loginUi(evaluate, until, s.origin, 'admin');
    await evaluate("location.hash='#assist'");
    await until("location.hash==='#assist' && !!document.querySelector('[data-assist-hub-copilot]')");
    let state = await evaluate(navState());
    assert.deepEqual(state.primary.map((x) => [x.href, x.text]), [
      ['#assist', 'ホーム'], ['#assist?view=reply', '自動返信'], ['#assist?view=transfer', '自動転送'],
      ['#assist?view=external', '外部AI'], ['#assist?view=shadow', '確認と改善'], ['#assist?view=report', '実績'],
    ]);
    assert.deepEqual(state.primaryCurrent, ['ホーム']);
    assert.equal(state.secondary, null);
    assert.equal(state.sidebar, 'page');

    await evaluate("document.querySelector('[data-assist-tabs=\"primary\"] a[href=\"#assist?view=reply\"]').click()");
    await until("location.hash==='#assist?view=reply' && !!document.querySelector('#auto-reply[open] #auto-reply-policy')");
    state = await evaluate(navState());
    assert.deepEqual(state.primaryCurrent, ['自動返信']);
    assert.equal(state.secondary, null);
    assert.equal(state.sidebar, 'page');
    assert.equal(await evaluate("!!document.querySelector('#escalation')"), false);
    assert.equal(await evaluate("!!document.querySelector('[data-assist-reply-policies] a[href=\"#policies\"]')"), true);

    await evaluate("document.querySelector('[data-assist-tabs=\"primary\"] a[href=\"#assist?view=transfer\"]').click()");
    await until("location.hash==='#assist?view=transfer' && !!document.querySelector('#escalation[open] #escalation-policy')");
    state = await evaluate(navState());
    assert.deepEqual(state.primaryCurrent, ['自動転送']);
    assert.equal(state.secondary, null);
    assert.equal(await evaluate("!!document.querySelector('#auto-reply')"), false);

    await evaluate("document.querySelector('[data-assist-tabs=\"primary\"] a[href=\"#assist?view=shadow\"]').click()");
    await until("location.hash==='#assist?view=shadow' && document.querySelector('#main h1')?.textContent==='観測結果' && !!document.querySelector('.shadow-settings')");
    state = await evaluate(navState());
    assert.deepEqual(state.primaryCurrent, ['確認と改善']);
    assert.deepEqual(state.secondary.map((x) => [x.href, x.text]), [
      ['#assist?view=shadow', '観測結果'], ['#assist?view=improvement', 'AI と担当者の違い'],
      ['#assist?view=monitor&scope=normal', '返信の確認'], ['#assist?view=gaps', 'ナレッジ改善'],
    ]);
    assert.deepEqual(state.secondaryCurrent, ['観測結果']);
    assert.equal(state.sidebar, 'page');

    await evaluate("document.querySelector('[data-assist-tabs=\"secondary\"] a[href=\"#assist?view=improvement\"]').click()");
    await until("location.hash==='#assist?view=improvement' && document.querySelector('#main h1')?.textContent.includes('AI と担当者の違い')");
    state = await evaluate(navState());
    assert.deepEqual(state.primaryCurrent, ['確認と改善']);
    assert.deepEqual(state.secondaryCurrent, ['AI と担当者の違い']);

    await evaluate("document.querySelector('[data-assist-tabs=\"secondary\"] a[href=\"#assist?view=monitor&scope=normal\"]').click()");
    await until("location.hash==='#assist?view=monitor&scope=normal' && document.querySelector('#main h1')?.textContent==='全対象の自動返信'");
    state = await evaluate(navState());
    assert.deepEqual(state.primaryCurrent, ['確認と改善']);
    assert.deepEqual(state.secondaryCurrent, ['返信の確認']);

    await evaluate("document.querySelector('[data-assist-tabs=\"secondary\"] a[href=\"#assist?view=gaps\"]').click()");
    await until("location.hash==='#assist?view=gaps' && !!document.querySelector('.gap-filters')");
    state = await evaluate(navState());
    assert.deepEqual(state.primaryCurrent, ['確認と改善']);
    assert.deepEqual(state.secondaryCurrent, ['ナレッジ改善']);

    await evaluate("document.querySelector('[data-assist-tabs=\"primary\"] a[href=\"#assist?view=report\"]').click()");
    await until("location.hash==='#assist?view=report' && document.querySelector('#main h1')?.textContent==='効果レポート'");
    state = await evaluate(navState());
    assert.deepEqual(state.primaryCurrent, ['実績']);
    assert.deepEqual(state.secondary.map((x) => [x.href, x.text]), [
      ['#assist?view=report', '効果レポート'], ['#assist?view=monitor', '運用品質'], ['#assist?view=quality', '品質評価'],
    ]);
    assert.deepEqual(state.secondaryCurrent, ['効果レポート']);

    await evaluate("document.querySelector('[data-assist-tabs=\"secondary\"] a[href=\"#assist?view=monitor\"]').click()");
    await until("location.hash==='#assist?view=monitor' && document.querySelector('#main h1')?.textContent==='運用品質'");
    state = await evaluate(navState());
    assert.deepEqual(state.primaryCurrent, ['実績']);
    assert.deepEqual(state.secondaryCurrent, ['運用品質']);

    await evaluate("document.querySelector('[data-assist-tabs=\"secondary\"] a[href=\"#assist?view=quality\"]').click()");
    await until("location.hash==='#assist?view=quality' && document.querySelector('#main h1')?.textContent==='品質評価'");
    state = await evaluate(navState());
    assert.deepEqual(state.primaryCurrent, ['実績']);
    assert.deepEqual(state.secondaryCurrent, ['品質評価']);
    assert.equal(state.sidebar, 'page');

    await evaluate(`(() => {
      window.__saw404 = false;
      const main = document.querySelector('#main');
      new MutationObserver(() => {
        if (main.innerText.includes('ページを表示できません')) window.__saw404 = true;
      }).observe(main, { childList: true, subtree: true, characterData: true });
    })()`);
    const redirects = [
      ['#reports?view=shadow&result=different&page=2&reason=gap', '#assist?view=shadow&result=different&page=2&reason=gap'],
      ['#reports?view=improvement&reason=gap&page=2', '#assist?view=improvement&reason=gap&page=2'],
      ['#reports?view=monitor&scope=normal&stage=active&page=2', '#assist?view=monitor&scope=normal&stage=active&page=2'],
      ['#reports?view=monitor&scope=effect&replyId=00000000-0000-4000-8000-000000000000', '#assist?view=monitor&scope=effect&replyId=00000000-0000-4000-8000-000000000000'],
      ['#reports?view=quality&cases=all', '#assist?view=quality&cases=all'],
      ['#reports?view=gaps&status=ready', '#assist?view=gaps&status=ready'],
      ['#assist?tab=gaps&status=ready', '#assist?view=gaps&status=ready'],
      ['#reports?view=assist&source=policy', '#assist?view=report&source=policy'],
    ];
    for (const [from, to] of redirects) {
      await evaluate(`location.hash=${JSON.stringify(from)}`);
      await until(`location.hash===${JSON.stringify(to)} && !document.querySelector('#main').hasAttribute('aria-busy')`);
    }
    assert.equal(await evaluate('window.__saw404'), false);

    await evaluate("location.hash='#assist?view=report'");
    await until("location.hash==='#assist?view=report' && document.querySelector('#main h1')?.textContent==='効果レポート'");
    await evaluate("location.hash='#reports?view=shadow&result=different&page=2&reason=gap'");
    await until("location.hash==='#assist?view=shadow&result=different&page=2&reason=gap' && document.querySelector('#main h1')?.textContent==='観測結果' && !!document.querySelector('.shadow-settings')");
    await evaluate('history.back()');
    await until("location.hash==='#assist?view=report' && document.querySelector('#main h1')?.textContent==='効果レポート'");
    assert.equal(await evaluate('window.__saw404'), false);
  });
});

test('Chrome: AI Operations permissions for agents, company intake and auditors', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  await browser(t, async ({ evaluate, until, cdp }) => {
    const requests = [];
    cdp.on('Network.requestWillBeSent', ({ request }) => requests.push(request.url));
    await cdp.send('Network.enable');
    await loginUi(evaluate, until, s.origin, 'agent');
    await evaluate("location.hash='#assist'");
    await until("location.hash==='#assist' && !!document.querySelector('[data-assist-hub-copilot]')");
    let state = await evaluate(navState());
    assert.deepEqual(state.primary.map((x) => [x.href, x.text]), [
      ['#assist', 'コパイロット'], ['#assist?view=gaps', 'ナレッジ改善'], ['#assist?view=report', '効果レポート'],
    ]);
    assert.deepEqual(state.primaryCurrent, ['コパイロット']);
    assert.equal(await evaluate("!!document.querySelector('#assist-hub-mode')"), false);
    await sleep(150);
    const adminApi = /\/api\/v1\/(assist\/(mode|auto-reply|escalation)|reports\/(shadow|improvement|monitor|quality|assist-quality))/;
    assert.deepEqual(requests.filter((url) => adminApi.test(url)), []);

    await evaluate("document.querySelector('[data-assist-tabs=\"primary\"] a[href=\"#assist?view=gaps\"]').click()");
    await until("location.hash==='#assist?view=gaps' && !!document.querySelector('.gap-filters')");
    state = await evaluate(navState());
    assert.deepEqual(state.primaryCurrent, ['ナレッジ改善']);
    assert.equal(state.secondary, null);

    await evaluate("document.querySelector('[data-assist-tabs=\"primary\"] a[href=\"#assist?view=report\"]').click()");
    await until("location.hash==='#assist?view=report' && document.querySelector('#main h1')?.textContent==='効果レポート'");
    state = await evaluate(navState());
    assert.deepEqual(state.primaryCurrent, ['効果レポート']);
    assert.equal(state.secondary, null);
    assert.deepEqual(requests.filter((url) => adminApi.test(url)), []);

    for (const view of ['reply', 'transfer', 'shadow', 'improvement', 'monitor', 'quality']) {
      await evaluate(`location.hash='#assist?view=${view}'`);
      await until(`location.hash==='#assist?view=${view}' && !document.querySelector('#main').hasAttribute('aria-busy') && document.querySelector('#main h1')?.textContent==='権限がありません。'`);
      assert.equal(await evaluate("!!document.querySelector('#assist-hub-mode,#shadow-mode,#auto-reply,#escalation,.monitor-stats,.quality-matrix')"), false);
    }
    await sleep(150);
    assert.deepEqual(requests.filter((url) => adminApi.test(url)), []);

    const company = await site(t, 'alpha', { intake: true });
    await cdp.send('Page.navigate', { url: company.origin });
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"admin\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"admin\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#assist\"]')");
    await evaluate("location.hash='#assist'");
    await until("location.hash==='#assist' && !!document.querySelector('[data-assist-hub-automation]')");
    state = await evaluate(navState());
    assert.deepEqual(state.primary.map((x) => [x.href, x.text]), [
      ['#assist', 'ホーム'], ['#assist?view=gaps', 'ナレッジ改善'], ['#assist?view=report', '効果レポート'],
    ]);
    assert.equal(await evaluate("!!document.querySelector('#assist-hub-mode')"), false);
    const companyRequests = [];
    cdp.on('Network.requestWillBeSent', ({ request }) => companyRequests.push(request.url));
    for (const view of ['reply', 'transfer', 'shadow', 'improvement', 'monitor', 'quality']) {
      await evaluate(`location.hash='#assist?view=${view}'`);
      await until(`location.hash==='#assist?view=${view}' && !!document.querySelector('[data-ai-company-notice]')`);
      assert.equal(await evaluate("document.querySelectorAll('#main .tabs a').length"), 3);
      assert.equal(await evaluate("!!document.querySelector('#assist-hub-mode,#shadow-mode,#auto-reply,#escalation,.monitor-stats,.quality-matrix')"), false);
    }
    await sleep(150);
    assert.deepEqual(companyRequests.filter((url) => adminApi.test(url)), []);

    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: company.origin + '/?agent=1#assist' });
    await until("location.search==='?agent=1' && !!document.querySelector('[data-assist-hub-copilot]')");
    state = await evaluate(navState());
    assert.deepEqual(state.primary.map((x) => [x.href, x.text]), [
      ['#assist', 'ホーム'], ['#assist?view=gaps', 'ナレッジ改善'], ['#assist?view=report', '効果レポート'],
    ]);
    await evaluate("location.hash='#assist?view=shadow'");
    await until("location.hash==='#assist?view=shadow' && !!document.querySelector('[data-ai-company-notice]')");
    assert.equal(await evaluate("!!document.querySelector('#shadow-mode')"), false);

    await cdp.send('Page.navigate', { url: s.origin });
    await until("!!document.querySelector('#nav a')");
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'requester'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: s.origin + '/?requester=1#reports?view=shadow' });
    await until("location.search==='?requester=1' && location.hash==='#reports?view=shadow' && !!document.querySelector('#report-filters')");
    assert.equal(await evaluate("!!document.querySelector('.shadow-cases,[data-assist-tabs]')"), false);

    const auditor = await standardSite(t);
    const admin = await auditor.login('admin');
    const grant = await auditor.call('governance/auditors', admin, { userId: 'admin', reason: 'AIメニュー監査試験' });
    assert.ok(grant.status === 200 || grant.status === 201, String(grant.status));
    await cdp.send('Page.navigate', { url: auditor.origin });
    await until("!!document.querySelector('[data-action=\"login\"][data-id=\"admin\"]')");
    await evaluate("document.querySelector('[data-action=\"login\"][data-id=\"admin\"]').click()");
    await until("!!document.querySelector('#nav a[href=\"#reports\"]')");
    await evaluate("location.hash='#assist'");
    await until("location.hash==='#assist' && document.querySelector('#main h1')?.textContent==='権限がありません。'");
    assert.equal(await evaluate("!!document.querySelector('[data-assist-tabs]')"), false);
    await evaluate("location.hash='#reports?view=assist&source=policy'");
    await until("location.hash==='#reports?view=assist&source=policy' && !!document.querySelector('.reports-tabs') && document.querySelector('#main h1')?.textContent==='効果レポート'");
    assert.equal(await evaluate("!!document.querySelector('.reports-tabs a[href=\"#reports?view=assist\"][aria-current=\"page\"]')"), true);
    assert.equal(await evaluate("!!document.querySelector('#nav a[href=\"#assist\"]')"), false);
  });
});

test('Chrome: AI Operations home stages, unset state, mode confirmations and emergency stop', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  const [admin, agent] = await Promise.all([s.login('admin'), s.login('agent')]);
  const articleId = await publishArticle(s, admin, { title: 'StageTestAlpha 手順', body: '再起動して確認します。' });
  const policyId = await publishPolicy(s, admin, agent, 'UX5-001', '撮影器具規程',
    '第11条（返納場所）\nビデオカメラの返納場所は映像室とする。', { reply: true });
  await browser(t, async ({ evaluate, until }) => {
    await loginUi(evaluate, until, s.origin, 'admin');
    await evaluate("location.hash='#assist'");
    await until("location.hash==='#assist' && !!document.querySelector('[data-assist-hub-automation]')");
    const stageState = () => evaluate(`(() => ({
      stages: [...document.querySelectorAll('[data-assist-hub-stages] li')].map((li) => li.textContent.trim()),
      current: [...document.querySelectorAll('[data-assist-hub-stages] [aria-current="step"]')].map((li) => li.textContent.trim()),
      mode: document.querySelector('[data-assist-hub-mode]')?.textContent,
      status: document.querySelector('[data-assist-hub-status]')?.textContent,
      effect: document.querySelector('[data-assist-hub-effect]')?.textContent,
    }))()`);
    let state = await stageState();
    assert.deepEqual(state.stages, ['停止', '観測のみ', '限定運用', '全対象']);
    assert.deepEqual(state.current, []);
    assert.equal(state.mode, '未設定');
    assert.equal(state.status, '未設定');
    assert.match(state.effect, /設定されていない/);
    assert.equal(await evaluate(`(() => {
      const automation = document.querySelector('[data-assist-hub-automation]');
      const copilot = document.querySelector('[data-assist-hub-copilot]');
      return Boolean(automation.compareDocumentPosition(copilot) & Node.DOCUMENT_POSITION_FOLLOWING);
    })()`), true);
    assert.equal(await evaluate("!!document.querySelector('.assist-hub-heading .assist-hub-heading-actions [data-action=\"assist-hub-stop\"]')"), true);
    assert.equal(await evaluate("document.querySelector('[data-action=\"assist-hub-stop\"]').classList.contains('danger')"), true);
    assert.equal(await evaluate("document.querySelectorAll('[data-assist-hub-automation] > p:last-child a[href=\"#assist?view=reply\"]').length"), 0);

    const detail = await ok(await s.call('policies/' + policyId, admin));
    const grant = detail.grants.find((item) => item.ordinal === 1);
    await ok(await s.call('policies/' + policyId + '/auto-reply', admin, {
      sha: detail.body_sha256, seq: grant.seq, ordinal: 1, enabled: true,
    }));
    const reply = await ok(await s.call('assist/auto-reply', admin));
    await ok(await s.call('assist/auto-reply', admin, {
      version: reply.version, provider: 'local', articles: [{ id: articleId, version: 1, keyword: 'StageTestAlpha' }],
    }, 'PUT'));
    const escalation = await ok(await s.call('assist/escalation', admin));
    await ok(await s.call('assist/escalation', admin, {
      version: escalation.version, provider: 'local', followUp: false, policyFollowUp: false,
      routes: [{ groupId: 'platform', keywords: ['VPN'] }],
    }, 'PUT'));
    await evaluate("document.querySelector('[data-action=\"assist-hub-refresh\"]').click()");
    await until("document.querySelector('[data-assist-hub-mode]')?.textContent==='全対象'");
    state = await stageState();
    assert.deepEqual(state.current, ['全対象']);
    assert.equal(state.status, '全対象');

    // Configured reply/routing/policy are listed when returning to All tickets.
    await ok(await s.call('assist/mode', admin, { version: 1, mode: 'shadow' }, 'PUT'));
    await evaluate("document.querySelector('[data-action=\"assist-hub-refresh\"]').click()");
    await until("document.querySelector('[data-assist-hub-mode]')?.textContent==='観測のみ'");
    state = await stageState();
    assert.deepEqual(state.current, ['観測のみ']);
    assert.match(state.effect, /判定だけを記録/);
    await evaluate("window.confirm = message => { window.question = message; return false; }");
    await evaluate(`(() => { const f=document.querySelector('#assist-hub-mode'); f.elements.mode.value='normal'; f.requestSubmit(); })()`);
    await until("window.question?.includes('有効になる機能')");
    assert.match(await evaluate('window.question'), /自動一次返信/);
    assert.match(await evaluate('window.question'), /自動転送/);
    assert.match(await evaluate('window.question'), /規程による自動一次返信/);
    assert.equal((await ok(await s.call('assist/mode', admin))).mode, 'shadow');

    const now = new Date().toISOString();
    await s.db.prepare('INSERT INTO assist_modes(version,mode,scopes,created_at) VALUES (3,?,?,?)').bind(
      'normal',
      JSON.stringify([{ id: 'limited-scope', category: 'other', kind: 'incident', action: 'answer', target: articleId, revision: 1, policy: 2, since: 2 }]),
      now,
    ).run();
    await evaluate("document.querySelector('[data-action=\"assist-hub-refresh\"]').click()");
    await until("document.querySelector('[data-assist-hub-mode]')?.textContent==='限定運用'");
    state = await stageState();
    assert.deepEqual(state.current, ['限定運用']);
    await evaluate("window.confirm = message => { window.question = message; return false; }");
    await evaluate(`(() => { const f=document.querySelector('#assist-hub-mode'); f.elements.mode.value='shadow'; f.requestSubmit(); })()`);
    await until("window.question?.includes('限定運用の承認は解除されます')");
    assert.equal((await ok(await s.call('assist/mode', admin))).mode, 'limited');

    const ticket = crypto.randomUUID();
    await s.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      ticket, 'requester', '停止確認', '画面確認用です。', 'other', 1, 1, 'open', 'helpdesk', null, '', now, now,
    ).run();
    await s.db.prepare(`INSERT INTO assist_watch_cases
      (ticket_id,grant_key,mode_version,action,target,revision,category,kind,acted_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).bind(ticket, 'limited-scope/2', 3, 'answer', articleId, 1, 'other', 'incident', now).run();
    await s.db.prepare(`INSERT INTO assist_watch_stops(version,ticket_id,reason,affected,denominator,stopped_at)
      VALUES (?,?,?,?,?,?)`).bind(4, ticket, 'unresolved', 1, 2, now).run();
    await evaluate("document.querySelector('[data-action=\"assist-hub-refresh\"]').click()");
    await until("document.querySelector('[data-assist-hub-status]')?.textContent==='自動停止中'");
    state = await stageState();
    assert.deepEqual(state.current, ['観測のみ']);
    assert.match(await evaluate("document.querySelector('[data-assist-hub-stop]').innerText"), /自動停止中/);

    await s.db.prepare('INSERT INTO assist_modes(version,mode,scopes,created_at) VALUES (5,?,?,?)').bind(
      'normal',
      JSON.stringify([{ id: 'limited-scope-2', category: 'other', kind: 'incident', action: 'answer', target: articleId, revision: 1, policy: 2, since: 3 }]),
      now,
    ).run();
    await evaluate("document.querySelector('[data-action=\"assist-hub-refresh\"]').click()");
    await until("document.querySelector('[data-assist-hub-mode]')?.textContent==='限定運用'");
    await evaluate("window.confirm = () => false");
    await evaluate("document.querySelector('[data-action=\"assist-hub-stop\"]').click()");
    await sleep(100);
    assert.equal((await ok(await s.call('assist/mode', admin))).mode, 'limited');
    await evaluate("window.confirm = () => true");
    await evaluate("document.querySelector('[data-action=\"assist-hub-stop\"]').click()");
    await until("document.querySelector('[data-assist-hub-mode]')?.textContent==='停止'");
    assert.equal(await evaluate("!!document.querySelector('[data-action=\"assist-hub-stop\"]')"), false);
    assert.equal((await ok(await s.call('assist/mode', admin))).mode, 'paused');

    await ok(await s.call('assist/mode', admin, { version: 6, mode: 'normal' }, 'PUT'));
    await evaluate("document.querySelector('[data-action=\"assist-hub-refresh\"]').click()");
    await until("document.querySelector('[data-assist-hub-mode]')?.textContent==='全対象'");

    // A 409 on emergency stop reloads the latest mode and retries once.
    await evaluate(`(() => {
      window.__stopPutCount = 0;
      const real = window.__realFetch ?? window.fetch.bind(window);
      window.__realFetch = real;
      window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.endsWith('/api/v1/assist/mode') && (init.method ?? 'GET').toUpperCase() === 'PUT') {
          window.__stopPutCount += 1;
          if (window.__stopPutCount === 1) {
            return new Response(JSON.stringify({ code: 'CONFLICT', message: 'conflict' }),
              { status: 409, headers: { 'content-type': 'application/json' } });
          }
        }
        return real(input, init);
      };
    })()`);
    await evaluate("window.confirm = () => true");
    await evaluate("document.querySelector('[data-action=\"assist-hub-stop\"]').click()");
    await until("document.querySelector('[data-assist-hub-mode]')?.textContent==='停止'");
    assert.equal(await evaluate('window.__stopPutCount'), 2);
    assert.equal((await ok(await s.call('assist/mode', admin))).mode, 'paused');
    await evaluate("window.fetch = window.__realFetch");

    // If the retry also fails, the error is shown and the mode is unchanged.
    await ok(await s.call('assist/mode', admin, { version: 8, mode: 'normal' }, 'PUT'));
    await evaluate("document.querySelector('[data-action=\"assist-hub-refresh\"]').click()");
    await until("document.querySelector('[data-assist-hub-mode]')?.textContent==='全対象'");
    await evaluate(`(() => {
      window.__stopPutCount = 0;
      const real = window.__realFetch ?? window.fetch.bind(window);
      window.__realFetch = real;
      window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.endsWith('/api/v1/assist/mode') && (init.method ?? 'GET').toUpperCase() === 'PUT') {
          window.__stopPutCount += 1;
          return new Response(JSON.stringify({ code: 'CONFLICT', message: 'conflict' }),
            { status: 409, headers: { 'content-type': 'application/json' } });
        }
        return real(input, init);
      };
    })()`);
    await evaluate("window.confirm = () => true");
    await evaluate("document.querySelector('[data-action=\"assist-hub-stop\"]').click()");
    await until("!document.querySelector('[data-assist-hub-error]').hidden");
    assert.equal(await evaluate('window.__stopPutCount'), 2);
    assert.match(await evaluate("document.querySelector('[data-assist-hub-error]').textContent"), /他の操作でモードが変更されました/);
    assert.equal((await ok(await s.call('assist/mode', admin))).mode, 'normal');
    await evaluate("window.fetch = window.__realFetch");

    // If the conflicting operation already paused the mode, stop succeeds.
    await evaluate("document.querySelector('[data-action=\"assist-hub-refresh\"]').click()");
    await until("document.querySelector('[data-assist-hub-mode]')?.textContent==='全対象'");
    await evaluate(`(() => {
      window.__stopPutCount = 0;
      const real = window.__realFetch ?? window.fetch.bind(window);
      window.__realFetch = real;
      window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.endsWith('/api/v1/assist/mode') && (init.method ?? 'GET').toUpperCase() === 'PUT') {
          window.__stopPutCount += 1;
          if (window.__stopPutCount === 1) {
            await real(input, init);
            return new Response(JSON.stringify({ code: 'CONFLICT', message: 'conflict' }),
              { status: 409, headers: { 'content-type': 'application/json' } });
          }
        }
        return real(input, init);
      };
    })()`);
    await evaluate("window.confirm = () => true");
    await evaluate("document.querySelector('[data-action=\"assist-hub-stop\"]').click()");
    await until("document.querySelector('[data-assist-hub-mode]')?.textContent==='停止'");
    assert.equal(await evaluate('window.__stopPutCount'), 1);
    assert.equal((await ok(await s.call('assist/mode', admin))).mode, 'paused');
    await evaluate("window.fetch = window.__realFetch");
  });
});

test('Chrome: first-enable safety, mode failures and limited warnings', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  const admin = await s.login('admin');
  const articleId = await publishArticle(s, admin, { title: 'SafetyTestAlpha 手順', body: '再起動して確認します。' });
  await browser(t, async ({ evaluate, until }) => {
    await loginUi(evaluate, until, s.origin, 'admin');
    const openTransfer = async (tag) => {
      await evaluate(`location.hash='#assist?view=transfer&r=${tag}'`);
      await until("location.hash.startsWith('#assist?view=transfer') && !!document.querySelector('#escalation[open] #escalation-policy')");
    };
    const setProvider = (value) => evaluate(`(() => {
      const f = document.querySelector('#escalation-policy');
      f.elements.provider.value = ${JSON.stringify(value)};
      f.elements.provider.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const ensureRoute = () => evaluate(`(() => {
      const f = document.querySelector('#escalation-policy');
      if (!f.querySelector('[data-destination]')) f.querySelector('[data-add]').click();
      const row = f.querySelector('[data-destination]:last-child');
      row.querySelector('select').value = 'platform';
      row.querySelector('textarea').value = 'VPN';
      row.querySelector('textarea').dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const submit = () => evaluate("document.querySelector('#escalation-policy').requestSubmit()");
    const saved = () => until("!document.querySelector('#escalation').hasAttribute('data-dirty')");
    const installRecorder = () => evaluate(`(() => {
      window.__calls = [];
      window.__confirms = [];
      const real = window.__realFetch ?? window.fetch.bind(window);
      window.__realFetch = real;
      window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : input.url;
        const method = (init.method ?? 'GET').toUpperCase();
        if (url.includes('/api/v1/assist/')) {
          window.__calls.push({ url, method, body: init.body ? JSON.parse(init.body) : null, key: init.headers?.['idempotency-key'] ?? null });
        }
        return real(input, init);
      };
      window.confirm = (message) => { window.__confirms.push(message); return true; };
    })()`);
    const restoreFetch = () => evaluate("window.fetch = window.__realFetch");

    // First enable in normal mode switches to Observe only before saving settings.
    await openTransfer('first');
    await installRecorder();
    await setProvider('local');
    await ensureRoute();
    await submit();
    await saved();
    let calls = await evaluate('window.__calls');
    const modePut = calls.findIndex((c) => c.method === 'PUT' && c.url.endsWith('/api/v1/assist/mode'));
    const settingsPut = calls.findIndex((c) => c.method === 'PUT' && c.url.endsWith('/api/v1/assist/escalation'));
    assert.ok(modePut >= 0 && settingsPut > modePut, JSON.stringify(calls));
    assert.equal(calls[modePut].body.mode, 'shadow');
    assert.equal((await ok(await s.call('assist/mode', admin))).mode, 'shadow');
    const confirms = await evaluate('window.__confirms');
    assert.equal(confirms.length, 1);
    assert.ok(confirms[0].includes('まず観測のみで始まり、依頼者には返信・転送しない'));

    // Other active automation is called out in the same single confirmation; cancelling writes nothing.
    await ok(await s.call('assist/mode', admin, { version: 2, mode: 'normal' }, 'PUT'));
    const escalation = await ok(await s.call('assist/escalation', admin));
    await ok(await s.call('assist/escalation', admin, {
      version: escalation.version, provider: 'off', followUp: false, policyFollowUp: false, routes: escalation.routes,
    }, 'PUT'));
    const reply = await ok(await s.call('assist/auto-reply', admin));
    await ok(await s.call('assist/auto-reply', admin, {
      version: reply.version, provider: 'local', articles: [{ id: articleId, version: 1, keyword: 'SafetyTestAlpha' }],
    }, 'PUT'));
    await openTransfer('cancel');
    await installRecorder();
    await setProvider('local');
    await ensureRoute();
    await evaluate(`window.confirm = (message) => { window.__confirms.push(message); return false; }`);
    await submit();
    await until("window.__confirms.length >= 1");
    await sleep(150);
    calls = await evaluate('window.__calls');
    assert.equal(calls.some((c) => c.method === 'PUT' && (c.url.endsWith('/api/v1/assist/mode') || c.url.endsWith('/api/v1/assist/escalation'))), false);
    assert.match(await evaluate('window.__confirms[0]'), /自動一次返信/);
    assert.match(await evaluate('window.__confirms[0]'), /まず観測のみで始まり、依頼者には返信・転送しない/);
    assert.equal((await ok(await s.call('assist/mode', admin))).mode, 'normal');

    // A 409 on the mode switch prevents the settings PUT.
    await openTransfer('conflict');
    await evaluate(`(() => {
      window.__calls = [];
      window.__confirms = [];
      const real = window.__realFetch ?? window.fetch.bind(window);
      window.__realFetch = real;
      window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : input.url;
        const method = (init.method ?? 'GET').toUpperCase();
        if (url.includes('/api/v1/assist/')) window.__calls.push({ url, method, body: init.body ? JSON.parse(init.body) : null });
        if (url.endsWith('/api/v1/assist/mode') && method === 'PUT') {
          return new Response(JSON.stringify({ code: 'CONFLICT', message: 'conflict' }),
            { status: 409, headers: { 'content-type': 'application/json' } });
        }
        return real(input, init);
      };
      window.confirm = () => true;
    })()`);
    await setProvider('local');
    await ensureRoute();
    await submit();
    await until("!document.querySelector('#escalation-policy .form-error').hidden");
    calls = await evaluate('window.__calls');
    assert.equal(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/api/v1/assist/escalation')), false);
    assert.equal((await ok(await s.call('assist/mode', admin))).mode, 'normal');
    await restoreFetch();

    // Mode GET failure allows turning off but blocks enabling.
    await openTransfer('getfail');
    await evaluate(`(() => {
      window.__calls = [];
      window.__confirms = [];
      const real = window.__realFetch ?? window.fetch.bind(window);
      window.__realFetch = real;
      window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : input.url;
        const method = (init.method ?? 'GET').toUpperCase();
        if (url.includes('/api/v1/assist/')) window.__calls.push({ url, method, body: init.body ? JSON.parse(init.body) : null });
        if (url.endsWith('/api/v1/assist/mode') && method === 'GET') {
          return new Response(JSON.stringify({ message: 'failure' }),
            { status: 500, headers: { 'content-type': 'application/json' } });
        }
        return real(input, init);
      };
      window.confirm = () => true;
    })()`);
    await evaluate("document.querySelector('#escalation-policy [name=followUp]').click()");
    await submit();
    await saved();
    calls = await evaluate('window.__calls');
    assert.equal(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/api/v1/assist/escalation')), true);
    await openTransfer('getfail-enable');
    await evaluate(`(() => {
      window.__calls = [];
      window.__confirms = [];
      const real = window.__realFetch ?? window.fetch.bind(window);
      window.__realFetch = real;
      window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : input.url;
        const method = (init.method ?? 'GET').toUpperCase();
        if (url.includes('/api/v1/assist/')) window.__calls.push({ url, method, body: init.body ? JSON.parse(init.body) : null });
        if (url.endsWith('/api/v1/assist/mode') && method === 'GET') {
          return new Response(JSON.stringify({ message: 'failure' }),
            { status: 500, headers: { 'content-type': 'application/json' } });
        }
        return real(input, init);
      };
      window.confirm = () => true;
    })()`);
    await setProvider('local');
    await ensureRoute();
    await submit();
    await until("!document.querySelector('#escalation-policy .form-error').hidden");
    assert.match(await evaluate("document.querySelector('#escalation-policy .form-error').textContent"), /モードを確認できない/);
    calls = await evaluate('window.__calls');
    assert.equal(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/api/v1/assist/escalation')), false);
    await restoreFetch();

    // Limited mode warns before saving and guides to Home when this feature's approval is active.
    const now = new Date().toISOString();
    const beforeLimited = await ok(await s.call('assist/escalation', admin));
    const activeEscalation = await ok(await s.call('assist/escalation', admin, {
      version: beforeLimited.version, provider: 'local', followUp: false, policyFollowUp: false, routes: beforeLimited.routes,
    }, 'PUT'));
    const beforeMode = await ok(await s.call('assist/mode', admin));
    await s.db.prepare('INSERT INTO assist_modes(version,mode,scopes,created_at) VALUES (?,?,?,?)').bind(
      beforeMode.version + 1,
      'normal',
      JSON.stringify([{ id: 'limited-transfer', category: 'other', kind: 'incident', action: 'transfer', target: 'platform', policy: activeEscalation.version, since: 1 }]),
      now,
    ).run();
    await openTransfer('limited');
    await installRecorder();
    await setProvider('off');
    await evaluate(`window.confirm = (message) => { window.__confirms.push(message); return false; }`);
    await submit();
    await until("window.__confirms.length >= 1");
    assert.match(await evaluate('window.__confirms[0]'), /限定承認が外れます/);
    assert.match(await evaluate('window.__confirms[0]'), /ホームで観測のみに切り替えて一致事例を集める/);
    assert.match(await evaluate('window.__confirms[0]'), /他の機能の限定承認も解除されます/);
    await sleep(150);
    calls = await evaluate('window.__calls');
    assert.equal(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/api/v1/assist/escalation')), false);
    await evaluate("window.confirm = () => true");
    await submit();
    await saved();
    assert.equal(await evaluate("!!document.querySelector('[data-reapproval-guide] a[href=\"#assist\"]')"), true);
    assert.match(await evaluate("document.querySelector('[data-reapproval-guide]').innerText"), /ホームで観測のみに切り替え/);
    assert.match(await evaluate("document.querySelector('[data-reapproval-guide]').innerText"), /他の機能の限定承認も解除されます/);
    assert.equal((await ok(await s.call('assist/mode', admin))).mode, 'limited');
    await restoreFetch();

    // Retry after an uncertain settings save keeps the same key and does not switch mode twice.
    const limitedMode = await ok(await s.call('assist/mode', admin));
    await ok(await s.call('assist/mode', admin, { version: limitedMode.version, mode: 'normal' }, 'PUT'));
    await openTransfer('retry');
    await evaluate(`(() => {
      window.__calls = [];
      window.__confirms = [];
      const real = window.__realFetch ?? window.fetch.bind(window);
      window.__realFetch = real;
      window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : input.url;
        const method = (init.method ?? 'GET').toUpperCase();
        if (url.includes('/api/v1/assist/')) {
          window.__calls.push({ url, method, body: init.body ? JSON.parse(init.body) : null, key: init.headers?.['idempotency-key'] ?? null });
        }
        const response = await real(input, init);
        if (url.endsWith('/api/v1/assist/escalation') && method === 'PUT') {
          window.fetch = real;
          throw new Error('response lost');
        }
        return response;
      };
      window.confirm = () => true;
    })()`);
    await setProvider('local');
    await ensureRoute();
    await submit();
    await until("document.querySelector('#escalation-policy .form-error')?.textContent.includes('反映状況が不明')");
    calls = await evaluate('window.__calls');
    assert.equal(calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/api/v1/assist/mode')).length, 1);
    const firstKey = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/api/v1/assist/escalation')).key;
    assert.ok(firstKey);
    await evaluate(`(() => {
      const real = window.__realFetch ?? window.fetch.bind(window);
      window.__realFetch = real;
      window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : input.url;
        const method = (init.method ?? 'GET').toUpperCase();
        if (url.includes('/api/v1/assist/')) {
          window.__calls.push({ url, method, body: init.body ? JSON.parse(init.body) : null, key: init.headers?.['idempotency-key'] ?? null });
        }
        return real(input, init);
      };
    })()`);
    await submit();
    await saved();
    calls = await evaluate('window.__calls');
    assert.equal(calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/api/v1/assist/mode')).length, 1);
    const retryKeys = calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/api/v1/assist/escalation')).map((c) => c.key);
    assert.deepEqual(retryKeys, [firstKey, firstKey]);
    assert.equal((await ok(await s.call('assist/mode', admin))).mode, 'shadow');
  });
});

test('Chrome: shared state for policy-only shadow, limited mismatch and no policies API on home', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  const [admin, agent] = await Promise.all([s.login('admin'), s.login('agent')]);
  const articleId = await publishArticle(s, admin, { title: 'PolicyOnlyAlpha 手順', body: '再起動して確認します。' });
  const policyId = await publishPolicy(s, admin, agent, 'UX5-002', '撮影器具規程',
    '第11条（返納場所）\nビデオカメラの返納場所は映像室とする。', { reply: true });
  const detail = await ok(await s.call('policies/' + policyId, admin));
  const grant = detail.grants.find((item) => item.ordinal === 1);
  await ok(await s.call('policies/' + policyId + '/auto-reply', admin, {
    sha: detail.body_sha256, seq: grant.seq, ordinal: 1, enabled: true,
  }));
  await ok(await s.call('assist/mode', admin, { version: 1, mode: 'shadow' }, 'PUT'));
  assert.deepEqual((await ok(await s.call('assist/mode', admin))).ready, { reply: false, routing: false, policy: true });
  await browser(t, async ({ evaluate, until, cdp }) => {
    const requests = [];
    cdp.on('Network.requestWillBeSent', ({ request }) => requests.push(request.url));
    await cdp.send('Network.enable');
    await loginUi(evaluate, until, s.origin, 'admin');
    await evaluate("location.hash='#assist'");
    await until("location.hash==='#assist' && document.querySelector('[data-assist-hub-mode]')?.textContent==='観測のみ'");
    const home = await evaluate(`({
      mode: document.querySelector('[data-assist-hub-mode]').textContent,
      status: document.querySelector('[data-assist-hub-status]').textContent,
      current: [...document.querySelectorAll('[data-assist-hub-stages] [aria-current="step"]')].map((x) => x.textContent.trim()),
      effect: document.querySelector('[data-assist-hub-effect]').textContent,
    })`);
    assert.equal(home.mode, '観測のみ');
    assert.equal(home.status, '観測のみ');
    assert.deepEqual(home.current, ['観測のみ']);
    assert.match(home.effect, /規程による自動返信は観測対象外/);
    assert.match(home.effect, /全対象にすると規程返信が動作します/);
    assert.equal(requests.filter((url) => url.includes('/api/v1/policies')).length, 0);
    await evaluate("document.querySelector('[data-action=\"assist-hub-refresh\"]').click()");
    await until("document.querySelector('[data-assist-hub-mode]')?.textContent==='観測のみ' && !document.querySelector('#main').hasAttribute('aria-busy')");
    assert.equal(requests.filter((url) => url.includes('/api/v1/policies')).length, 0);
    await evaluate("location.hash='#assist?view=shadow'");
    await until("location.hash==='#assist?view=shadow' && document.querySelector('#main h1')?.textContent==='観測結果' && !!document.querySelector('.shadow-settings')");
    assert.equal(await evaluate("document.querySelector('[data-assist-shadow-mode]').textContent"), '観測のみ');
    assert.match(await evaluate("document.querySelector('.shadow-settings').innerText"), /規程による自動返信は観測対象外/);
    assert.equal(await evaluate("!!document.querySelector('#shadow-mode')"), false);
    assert.equal(await evaluate("!!document.querySelector('.shadow-settings a[href=\"#assist\"]')"), true);

    const reply = await ok(await s.call('assist/auto-reply', admin));
    await ok(await s.call('assist/auto-reply', admin, {
      version: reply.version, provider: 'local', articles: [{ id: articleId, version: 1, keyword: 'PolicyOnlyAlpha' }],
    }, 'PUT'));
    const now = new Date().toISOString();
    await s.db.prepare('INSERT INTO assist_modes(version,mode,scopes,created_at) VALUES (3,?,?,?)').bind(
      'normal',
      JSON.stringify([{ id: 'mismatch', category: 'other', kind: 'incident', action: 'answer', target: articleId, revision: 1, policy: 1, since: 2 }]),
      now,
    ).run();
    assert.deepEqual((await ok(await s.call('assist/mode', admin))).ready, { reply: true, routing: false, policy: true });
    await evaluate("location.hash='#assist'");
    await until("location.hash==='#assist' && document.querySelector('[data-assist-hub-mode]')?.textContent==='動作なし'");
    const mismatch = await evaluate(`({
      mode: document.querySelector('[data-assist-hub-mode]').textContent,
      status: document.querySelector('[data-assist-hub-status]').textContent,
      dataset: document.querySelector('[data-assist-hub-status]').dataset.assistHubStatus,
      current: [...document.querySelectorAll('[data-assist-hub-stages] [aria-current="step"]')].length,
      effect: document.querySelector('[data-assist-hub-effect]').textContent,
      note: document.querySelector('[data-assist-hub-inactive]').innerText,
    })`);
    assert.equal(mismatch.mode, '動作なし');
    assert.equal(mismatch.status, '動作なし');
    assert.equal(mismatch.dataset, 'inactive');
    assert.equal(mismatch.current, 0);
    assert.doesNotMatch(mismatch.effect, /設定されていない/);
    assert.match(mismatch.note, /限定運用の承認範囲に一致しないため動作していません/);
    assert.match(mismatch.note, /観測のみに切り替え/);
    assert.match(mismatch.note, /再承認/);
    assert.equal(requests.filter((url) => url.includes('/api/v1/policies')).length, 0);
    await evaluate("location.hash='#assist?view=shadow'");
    await until("location.hash==='#assist?view=shadow' && document.querySelector('#main h1')?.textContent==='観測結果' && !!document.querySelector('.shadow-settings')");
    assert.equal(await evaluate("document.querySelector('[data-assist-shadow-mode]').textContent"), '動作なし');
    assert.match(await evaluate("document.querySelector('.shadow-settings').innerText"), /限定運用の承認範囲に一致しないため動作していません/);
    assert.equal(await evaluate("!!document.querySelector('#shadow-mode')"), false);
  });
});

test('Chrome: unavailable saved provider to local first enable uses one confirmation and starts in Observe only', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  const admin = await s.login('admin');
  const articleId = await publishArticle(s, admin, { title: 'UnavailableAlpha 手順', body: '再起動して確認します。' });
  await s.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at)
    VALUES (2,'openai',?,?)`).bind(
    JSON.stringify([{ id: articleId, version: 1, keyword: 'UnavailableAlpha' }]),
    new Date().toISOString(),
  ).run();
  assert.equal((await ok(await s.call('assist/mode', admin))).ready.reply, false);
  await browser(t, async ({ evaluate, until }) => {
    await loginUi(evaluate, until, s.origin, 'admin');
    await evaluate("location.hash='#assist'");
    await until("location.hash==='#assist' && document.querySelector('[data-assist-hub-mode]')?.textContent==='未設定'");
    await evaluate("location.hash='#assist?view=reply'");
    await until("location.hash==='#assist?view=reply' && !!document.querySelector('#auto-reply[open] #auto-reply-policy')");
    await evaluate(`(() => {
      window.__calls = [];
      window.__confirms = [];
      const real = window.fetch.bind(window);
      window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : input.url;
        const method = (init.method ?? 'GET').toUpperCase();
        if (url.includes('/api/v1/assist/')) window.__calls.push({ url, method, body: init.body ? JSON.parse(init.body) : null });
        return real(input, init);
      };
      window.confirm = (message) => { window.__confirms.push(message); return true; };
      const f = document.querySelector('#auto-reply-policy');
      f.elements.provider.value = 'local';
      f.elements.provider.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await evaluate("document.querySelector('#auto-reply-policy').requestSubmit()");
    await until("!document.querySelector('#auto-reply').hasAttribute('data-dirty')");
    const calls = await evaluate('window.__calls');
    const modePut = calls.findIndex((c) => c.method === 'PUT' && c.url.endsWith('/api/v1/assist/mode'));
    const settingsPut = calls.findIndex((c) => c.method === 'PUT' && c.url.endsWith('/api/v1/assist/auto-reply'));
    assert.ok(modePut >= 0 && settingsPut > modePut, JSON.stringify(calls));
    assert.equal(calls[modePut].body.mode, 'shadow');
    const confirms = await evaluate('window.__confirms');
    assert.equal(confirms.length, 1);
    assert.match(confirms[0], /UnavailableAlpha/);
    assert.match(confirms[0], /ローカル/);
    assert.match(confirms[0], /まず観測のみで始まり、依頼者には返信・転送しない/);
    assert.equal((await ok(await s.call('assist/mode', admin))).mode, 'shadow');
  });
});

test('Chrome: requester old AI report URLs stay in reports', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  await browser(t, async ({ evaluate, until }) => {
    await loginUi(evaluate, until, s.origin, 'requester');
    for (const view of ['shadow', 'improvement', 'monitor', 'quality', 'assist']) {
      const hash = `#reports?view=${view}`;
      await evaluate(`location.hash=${JSON.stringify(hash)}`);
      await until(`location.hash===${JSON.stringify(hash)} && !!document.querySelector('#report-filters')`);
      assert.equal(await evaluate("!!document.querySelector('[data-assist-tabs],.shadow-cases,.improvement-reasons,.monitor-stats,.quality-matrix,.assist-articles')"), false);
    }
  });
});

test('Chrome: unsaved leave guard, English labels and 390px layout', {
  timeout: 120_000, skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN,
}, async (t) => {
  const s = await standardSite(t);
  await browser(t, async ({ evaluate, until, cdp }) => {
    await loginUi(evaluate, until, s.origin, 'admin');
    await evaluate("location.hash='#assist?view=reply'");
    await until("location.hash==='#assist?view=reply' && !!document.querySelector('#auto-reply[open] #auto-reply-policy')");
    await evaluate(`(() => {
      const f = document.querySelector('#auto-reply-policy');
      f.elements.provider.value = 'local';
      f.elements.provider.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    assert.equal(await evaluate("document.querySelector('#auto-reply').hasAttribute('data-dirty')"), true);
    assert.equal(await evaluate(`(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; })()`), true);
    await evaluate("window.confirm = message => { window.question = message; return false; }");
    await evaluate("location.hash='#home'");
    await until("location.hash==='#assist?view=reply' && window.question?.includes('破棄')");
    await evaluate("window.confirm = () => true");
    await evaluate("location.hash='#home'");
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=\"new-ticket\"]')");

    await evaluate("import('/ui.js').then(ui => ui.loadLanguage('en'))");
    const views = [
      ['#assist', 'AI Operations'],
      ['#assist?view=reply', 'Automatic replies'],
      ['#assist?view=transfer', 'Automatic transfers'],
      ['#assist?view=shadow', 'Observation results'],
      ['#assist?view=improvement', 'AI vs staff differences'],
      ['#assist?view=monitor&scope=normal', 'All-ticket replies'],
      ['#assist?view=gaps', 'Knowledge gaps'],
      ['#assist?view=report', 'Impact report'],
      ['#assist?view=monitor', 'Operations quality'],
      ['#assist?view=quality', 'Quality evaluation'],
    ];
    for (const [hash, heading] of views) {
      await evaluate(`location.hash=${JSON.stringify(hash)}`);
      await until(`location.hash===${JSON.stringify(hash)} && !document.querySelector('#main').hasAttribute('aria-busy') && document.querySelector('#main h1')?.textContent.includes(${JSON.stringify(heading)})`);
      const leftover = await evaluate(`(() => {
        const clone = document.querySelector('#main').cloneNode(true);
        clone.querySelectorAll('[data-no-i18n], option, .body-text').forEach((el) => el.remove());
        return clone.innerText.match(/[\\u3040-\\u30ff\\u3400-\\u9fff]/g)?.slice(0, 20) ?? [];
      })()`);
      assert.deepEqual(leftover, [], hash + ' left Japanese labels: ' + leftover.join(''));
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
      await sleep(60);
      const overflow = await evaluate(`[...document.querySelectorAll('#main,.ticket-table,td,th,.tabs')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className || el.tagName)`);
      assert.deepEqual(overflow, [], hash + ' overflow at 390px');
      assert.ok(await evaluate('document.documentElement.scrollWidth <= 390'), hash + ' document overflow');
    }
  });
});
