import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { publishContractors } from '../local/contractor-demo.mjs';
import { browser, ok, site } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';

const digest = (company, key) => createHash('sha256').update(company + ':' + key).digest('hex');

function client(company, name, changes = {}) {
  const key = 'surf_ext_v1_' + randomBytes(32).toString('hex');
  const grant = {
    company, client: name, source: 'monitor', purpose: 'monitoring', mode: 'machine',
    coverage: 'group', groups: ['helpdesk'], scopes: ['incident.read', 'request.read'],
    enabled: true, expiresAt: Date.now() + 3600000, ...changes,
  };
  return { key, config: { grant, perMinute: 100, keys: [{ digest: digest(company, key), expiresAt: grant.expiresAt }] } };
}

function reportClient(company, id) {
  const key = randomBytes(32).toString('hex');
  return {
    key,
    config: { company, id, digest: digest(company, key), perMinute: 100, expiresAt: Date.now() + 3600000 },
  };
}

async function setup(t) {
  const desk = client('alpha', 'desk');
  const lookup = client('alpha', 'lookup', {
    purpose: 'user-support', mode: 'delegated', viewerId: 'requester',
  });
  const summary = reportClient('alpha', 'sum-a');
  const s = await site(t, 'alpha', {
    intake: false, caseClients: [desk.config, lookup.config], reportClients: [summary.config],
  });
  const admin = await s.login('admin');
  return { s, admin };
}

const stopButton = (kind, target = '') =>
  `document.querySelector('[data-external-stop-row][data-kind="${kind}"][data-target="${target}"] [data-external-stop-set]')`;
const rowState = (kind, target = '') =>
  `document.querySelector('[data-external-stop-row][data-kind="${kind}"][data-target="${target}"] [data-external-stop-state]')?.textContent`;

// The result is reported first. The state and history are then read again, and
// the pressed switch gets the focus back once every switch is available.
const settled = (kind, target = '') =>
  `document.activeElement === ${stopButton(kind, target)} && !document.activeElement.disabled`;

test('external stops screen stops once, confirms resume, handles conflicts and shows global notes', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async (t) => {
  const { s, admin } = await setup(t);
  await browser(t, async ({ cdp, evaluate, until, go, signIn }) => {
    // The switches stay unavailable until the state has been read again.
    const press = async (button, action = 'click') => {
      await until(`${button}?.disabled === false`);
      await evaluate(`${button}.${action}()`);
    };
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 1, mobile: false,
    });
    await cdp.send('Page.navigate', { url: s.origin });
    await signIn('admin');

    await go('#audit');
    await until("!!document.querySelector('#main .audit-list')");
    assert.equal(await evaluate("document.querySelectorAll('#main nav.tabs a').length"), 3);
    assert.equal(await evaluate("document.querySelector('#main nav.tabs a:nth-child(3)')?.getAttribute('href')"),
      '#governance?view=external');
    assert.match(await evaluate("document.querySelector('#main nav.tabs').innerText"),
      /監査ログ[\s\S]*権限棚卸し[\s\S]*外部との連携/);

    await evaluate("document.querySelector('#main nav.tabs a[href=\"#governance?view=external\"]').click()");
    await until("location.hash === '#governance?view=external' && !!document.querySelector('[data-external-stops]')");
    assert.equal(await evaluate("document.querySelectorAll('#main nav.tabs a').length"), 3);
    assert.equal(await evaluate("document.querySelector('#main nav.tabs a[aria-current=\"page\"]')?.getAttribute('href')"),
      '#governance?view=external');
    assert.match(await evaluate("document.querySelector('[data-external-stop-section=\"returns\"]').innerText"),
      /外部への返却すべて[\s\S]*個票・申請・候補・下書き（desk）[\s\S]*個票・申請・候補・下書き（lookup）[\s\S]*集計API（sum-a）/);
    assert.match(await evaluate("document.querySelector('[data-external-stop-section=\"sends\"]').innerText"),
      /ID管理サービス[\s\S]*メール通知[\s\S]*Slack 通知[\s\S]*Teams 通知/);
    assert.match(await evaluate("document.querySelector('[data-external-ai]').innerText"), /外部AI/);
    assert.equal(await evaluate("document.querySelector('[data-external-ai] a').getAttribute('href')"), '#assist');
    assert.match(await evaluate("document.querySelector('[data-external-stop-history]').innerText"),
      /変更の履歴はありません。/);

    // Stopping has no confirmation dialog and reports the result.
    await evaluate("window.__confirmCalls=0; window.confirm=()=>{window.__confirmCalls++; return false;}");
    await press(stopButton('email'));
    await until("document.querySelector('[data-external-stops-status]')?.textContent === '「メール通知」を停止しました。'");
    await until(settled('email'));
    assert.equal(await evaluate('window.__confirmCalls'), 0);
    assert.equal(await evaluate(rowState('email')), '停止中');
    assert.equal(await evaluate("document.querySelector('[data-external-stops-status]').getAttribute('role')"), 'status');
    assert.equal(await evaluate("document.querySelector('[data-external-stops-status]').getAttribute('aria-live')"), 'polite');
    assert.equal(await evaluate("document.activeElement?.hasAttribute('data-external-stop-set')"), true);
    assert.equal(await evaluate("document.activeElement?.dataset?.kind"), 'email');
    assert.equal(await evaluate("document.activeElement?.dataset?.target"), '');
    assert.equal(await evaluate(stopButton('email') + '.textContent'), '再開する');
    assert.equal(await s.db.prepare(
      "SELECT stopped FROM external_stops WHERE kind='email' AND target='' ORDER BY version DESC LIMIT 1",
    ).first('stopped'), 1);

    // Resuming requires confirmation; cancelling leaves the state stopped.
    await evaluate("window.__confirmCalls=0; window.__confirmMessage=''; window.confirm=(message)=>{window.__confirmCalls++; window.__confirmMessage=message; return false;}");
    await press(stopButton('email'));
    await until('window.__confirmCalls === 1');
    assert.equal(await evaluate('window.__confirmMessage'), '「メール通知」を再開します。よろしいですか？');
    assert.equal(await evaluate(rowState('email')), '停止中');
    assert.equal(await s.db.prepare(
      "SELECT stopped FROM external_stops WHERE kind='email' AND target='' ORDER BY version DESC LIMIT 1",
    ).first('stopped'), 1);
    await evaluate("window.confirm=()=>{window.__confirmCalls++; return true;}");
    await press(stopButton('email'));
    await until("document.querySelector('[data-external-stops-status]')?.textContent === '「メール通知」を再開しました。'");
    await until(settled('email'));
    assert.equal(await evaluate(rowState('email')), '動いています');
    assert.equal(await s.db.prepare(
      "SELECT stopped FROM external_stops WHERE kind='email' AND target='' ORDER BY version DESC LIMIT 1",
    ).first('stopped'), 0);

    // The global return stop marks destination rows without changing their own switch.
    await press(stopButton('return'));
    await until("document.querySelector('[data-external-stops-status]')?.textContent === '「外部への返却すべて」を停止しました。'");
    await until(settled('return'));
    await until("!!document.querySelector('[data-kind=\"case\"][data-target=\"desk\"] [data-global-stop-note]')");
    assert.equal(await evaluate("document.querySelector('[data-kind=\"case\"][data-target=\"desk\"] [data-global-stop-note]').textContent"),
      '全体の停止により止まっています');
    assert.equal(await evaluate("document.querySelector('[data-kind=\"summary\"][data-target=\"sum-a\"] [data-global-stop-note]').textContent"),
      '全体の停止により止まっています');
    assert.equal(await evaluate(rowState('case', 'desk')), '停止中');
    assert.equal(await evaluate(rowState('summary', 'sum-a')), '停止中');
    assert.equal(await evaluate(stopButton('case', 'desk') + '.textContent'), '停止する');

    // Enter activates a focused stop button.
    await press(stopButton('teams'), 'focus');
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', unmodifiedText: '\r',
      windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    });
    await until("document.querySelector('[data-external-stops-status]')?.textContent === '「Teams 通知」を停止しました。'");
    await until(settled('teams'));
    assert.equal(await evaluate(rowState('teams')), '停止中');

    // A stale screen reloads on conflict and keeps focus on the row.
    const raced = await s.call('governance/external-stops', admin, {
      version: 0, kind: 'slack', target: '', stopped: true,
    }, 'PUT');
    assert.equal(raced.status, 200, await raced.clone().text());
    await press(stopButton('slack'));
    await until("document.querySelector('[data-external-stops-status]')?.textContent === '別の人が先に変更しました。最新の状態を読み直しました。'");
    await until(settled('slack'));
    await until(rowState('slack') + " === '停止中'");
    assert.equal(await evaluate("document.activeElement?.dataset?.kind"), 'slack');
    assert.equal(await evaluate(stopButton('slack') + '.textContent'), '再開する');
    assert.equal(await evaluate("document.documentElement.scrollWidth <= 390"), true);
    const history = await evaluate("document.querySelector('[data-external-stop-history]').innerText");
    assert.match(history, /Slack 通知[\s\S]*Teams 通知[\s\S]*外部への返却すべて[\s\S]*メール通知/);
    assert.doesNotMatch(history, /\b(slack|teams|email|return)\b/);

    // While one change is being saved, every switch is visibly unavailable.
    await evaluate(`window.__fetch=window.fetch; window.fetch=(url,options)=>new Promise((resolve)=>{
      window.__release=()=>resolve(window.__fetch(url,options)); })`);
    await press(stopButton('summary', 'sum-a'));
    assert.equal(await evaluate("[...document.querySelectorAll('[data-external-stop-set]')].every((el) => el.disabled)"), true);
    assert.equal(await evaluate("document.querySelector('[data-external-stops-status]').textContent"), '処理しています…');
    await evaluate("window.fetch=window.__fetch; window.__release()");
    await until("document.querySelector('[data-external-stops-status]')?.textContent === '「集計API（sum-a）」を停止しました。'");
    await until("[...document.querySelectorAll('[data-external-stop-set]')].every((el) => !el.disabled)");

    // A saved change stays reported as saved when only the reload fails.
    await evaluate(`window.__fetch=window.fetch; window.fetch=(url,options)=>
      String(url?.url ?? url).includes('external-stops') && (options?.method ?? url?.method ?? 'GET') === 'GET'
        ? Promise.resolve(new Response('{}',{status:500,headers:{'content-type':'application/json'}}))
        : window.__fetch(url,options)`);
    await press(stopButton('identity'));
    await until("document.querySelector('[data-external-stops-status]')?.textContent === '「ID管理サービス」を停止しました。 最新の状態を読み込めませんでした。画面を開き直してください。'");
    assert.equal(await s.db.prepare(
      "SELECT stopped FROM external_stops WHERE kind='identity' ORDER BY version DESC LIMIT 1",
    ).first('stopped'), 1);

    assert.equal(await evaluate(rowState('identity')), '停止中');
    await until("document.activeElement?.dataset?.kind === 'identity'");
    assert.equal(await evaluate(stopButton('identity') + '.textContent'), '再開する');
    await until('!' + stopButton('identity') + '.disabled');
    await press(stopButton('identity'));
    await until("document.querySelector('[data-external-stops-status]')?.textContent.startsWith('「ID管理サービス」を再開しました。 ')");
    assert.equal(await evaluate(rowState('identity')), '動いています');
    assert.equal(await evaluate(stopButton('identity') + '.textContent'), '停止する');

    // An ended session goes to the sign-in screen.
    await evaluate(`window.fetch=(url,options)=>String(url?.url ?? url).includes('external-stops')
      ? Promise.resolve(new Response('{"code":"UNAUTHENTICATED"}',{status:401,headers:{'content-type':'application/json'}}))
      : window.__fetch(url,options)`);
    await until("!" + stopButton('case', 'desk') + '.disabled');
    await press(stopButton('case', 'desk'));
    await until("!document.querySelector('[data-external-stops]')");
  });
});

test('external stops screen uses English copy and fits at 390px in dark mode', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async (t) => {
  const { s } = await setup(t);
  await browser(t, async ({ cdp, evaluate, until, go, signIn }) => {
    // The switches stay unavailable until the state has been read again.
    const press = async (button, action = 'click') => {
      await until(`${button}?.disabled === false`);
      await evaluate(`${button}.${action}()`);
    };
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 1, mobile: false,
    });
    await cdp.send('Page.navigate', { url: s.origin });
    await signIn('admin');
    await evaluate("import('/ui.js').then(ui => ui.loadLanguage('en'))");
    await go('#governance?view=external');
    await until("!!document.querySelector('[data-external-stops]') && document.querySelector('#main').innerText.includes('External integrations')");
    assert.match(await evaluate("document.querySelector('#main nav.tabs').innerText"),
      /Access review[\s\S]*Audit log[\s\S]*External integrations/);
    assert.match(await evaluate("document.querySelector('[data-external-stops]').innerText"),
      /All external returns[\s\S]*Cases, requests, proposals and drafts \(desk\)[\s\S]*Summary API \(sum-a\)[\s\S]*Identity service[\s\S]*Email notifications[\s\S]*Teams notifications/);
    assert.match(await evaluate("document.querySelector('[data-external-ai]').innerText"), /External AI/);
    assert.equal(await evaluate("document.querySelector('[data-external-ai] a').textContent"), 'Open AI Operations');

    await evaluate("document.querySelector('#theme-toggle').click()");
    assert.equal(await evaluate("document.documentElement.dataset.theme"), 'dark');
    await press(stopButton('return'));
    await until("document.querySelector('[data-external-stops-status]')?.textContent === 'Stopped \"All external returns\".'");
    await until(settled('return'));
    await until("!!document.querySelector('[data-kind=\"case\"][data-target=\"desk\"] [data-global-stop-note]')");
    assert.equal(await evaluate("document.querySelector('[data-kind=\"case\"][data-target=\"desk\"] [data-global-stop-note]').textContent"),
      'Stopped by the all external returns stop');
    assert.equal(await evaluate(rowState('case', 'desk')), 'Stopped');
    assert.equal(await evaluate("document.documentElement.scrollWidth <= 390"), true);
    assert.equal(await evaluate("document.querySelector('[data-external-stops]').scrollWidth <= document.querySelector('[data-external-stops]').clientWidth + 1"), true);
    assert.equal(await evaluate("Array.from(document.querySelectorAll('[data-external-stops] *')).every((el) => el.scrollWidth <= el.clientWidth + 1)"), true);

    await evaluate("window.__confirmMessage=''; window.confirm=(message)=>{window.__confirmMessage=message; return false;}");
    await press(stopButton('return'));
    await until("window.__confirmMessage === 'Resume \"All external returns\"?'");
    assert.equal(await evaluate(rowState('return')), 'Stopped');
    await evaluate("window.confirm=()=>true");
    await press(stopButton('return'));
    await until("document.querySelector('[data-external-stops-status]')?.textContent === 'Resumed \"All external returns\".'");
    await until(settled('return'));
    assert.equal(await evaluate("!!document.querySelector('[data-global-stop-note]')"), false);
    assert.equal(await evaluate("document.querySelector('[data-external-stop-history]').innerText.includes('Stop')"), true);
    assert.equal(await evaluate("document.querySelector('[data-external-stop-history]').innerText.includes('Resume')"), true);
  });
});

test('external stops screen is read-only for a granted auditor', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async (t) => {
  const { s, admin } = await setup(t);
  const granted = await s.call('governance/auditors', admin, {
    userId: 'platform-agent', reason: 'Read-only screen check',
    logFrom: '2026-01-01T00:00:00.000Z', logTo: '2999-01-01T00:00:00.000Z',
  });
  assert.equal(granted.status, 201, await granted.clone().text());
  await browser(t, async ({ cdp, evaluate, until, go, signIn }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await signIn('platform-agent');
    await go('#governance?view=external');
    await until("!!document.querySelector('[data-external-stops]')");
    assert.equal(await evaluate("document.querySelector('[data-external-stops]').dataset.canEdit"), '0');
    assert.equal(await evaluate("document.querySelectorAll('[data-external-stop-set]').length"), 0);
    assert.match(await evaluate("document.querySelector('[data-external-stop-section=\"sends\"]').innerText"),
      /ID管理サービス[\s\S]*メール通知/);
  });
});

test('a supervisor without audit rights is not offered the external integrations tab', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async (t) => {
  const { s } = await setup(t);
  await browser(t, async ({ cdp, evaluate, until, go, signIn }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await signIn('manager');
    await go('#governance');
    await until("!!document.querySelector('#main nav.tabs')");
    assert.equal(await evaluate("document.querySelectorAll('#main nav.tabs a').length"), 1);
  });
});

test('ticket screen shows the stopped identity message in Japanese and English', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async (t) => {
  const target = 'employee-ui-stop';
  const issue = {
    itemId: 'contract-start', revision: 1,
    answers: {
      subject: 'Synthetic', end: '2028-05-01', target, supervisor: 'Test',
      dept: 'Dept', start: '2028-01-01', pesv: true,
    },
  };
  const s = await site(t, 'alpha', { contractorDemo: true, approvers: ['manager'] });
  const [admin, owner, platform, boss] = await Promise.all(
    ['admin', 'requester', 'platform-agent', 'manager'].map((persona) => s.login(persona)));
  await publishContractors((path, body) => s.call(path, admin, body).then(ok), { identity: true });
  const { targetId } = await ok(await s.call('requests', owner, issue));
  const requestPath = 'requests/' + targetId;
  await ok(await s.call(requestPath + '/decision', boss, { decision: 'approve', version: 1 }));
  await ok(await s.call(requestPath + '/decision', platform, { decision: 'approve', version: 2 }));
  const ticketId = (await ok(await s.call(requestPath, owner))).request.ticket.id;
  const stop = await s.call('governance/external-stops', admin, {
    version: 0, kind: 'identity', target: '', stopped: true,
  }, 'PUT');
  assert.equal(stop.status, 200, await stop.clone().text());

  await browser(t, async ({ cdp, evaluate, until, go, signIn }) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 1, mobile: false,
    });
    await cdp.send('Page.navigate', { url: s.origin });
    await signIn('platform-agent');
    await go('#tickets?id=' + ticketId);
    await until("!!document.querySelector('#contract-work')");
    await evaluate("document.querySelector('#contract-work button').click()");
    await until("document.querySelector('#contract-work .form-error')?.textContent === '管理者が外部との連携を停止しています。' && !document.querySelector('#contract-work .form-error').hidden");
    assert.equal(await evaluate("document.querySelector('#contract-work .form-error').getAttribute('role')"), 'alert');
    assert.equal(await evaluate("!!document.querySelector('#contract-work')"), true);

    await evaluate("import('/ui.js').then(ui => ui.loadLanguage('en'))");
    await go('#home');
    await until("location.hash === '#home' && !document.querySelector('#main').hasAttribute('aria-busy')");
    await go('#tickets?id=' + ticketId);
    await until("!!document.querySelector('#contract-work')");
    await evaluate("document.querySelector('#contract-work button').click()");
    await until("document.querySelector('#contract-work .form-error')?.textContent === 'An administrator has stopped external integration.' && !document.querySelector('#contract-work .form-error').hidden");
    assert.equal(await evaluate("document.querySelector('#contract-work .form-error').getAttribute('role')"), 'alert');
    assert.equal(await evaluate("document.documentElement.scrollWidth <= 390"), true);
  });
  assert.equal(await s.db.prepare(
    'SELECT count(*) AS n FROM surf_mock_accounts WHERE external_id=?',
  ).bind(target).first('n'), 0);
});
