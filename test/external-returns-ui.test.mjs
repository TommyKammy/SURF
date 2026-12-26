import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { start } from '../local/runtime.mjs';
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

async function setup(t) {
  const desk = client('alpha', 'desk', { purpose: 'monitoring' });
  const lookup = client('alpha', 'lookup', {
    purpose: 'user-support', mode: 'delegated', viewerId: 'requester',
  });
  const s = await site(t, 'alpha', { intake: true, caseClients: [desk.config, lookup.config] });
  const [requester, agent] = await Promise.all(['requester', 'agent'].map((persona) => s.login(persona)));
  const { ticket } = await ok(await s.call('tickets', requester, {
    title: 'UI case', description: 'UI body', impact: 2, urgency: 2, intakeVersion: '1', topic: 'network',
  }));
  await ok(await s.call('tickets/' + ticket.id + '/accept', agent, {}));
  const read = (c, proof) => fetch(s.origin + '/api/v1/external/incidents/' + ticket.id, {
    headers: { authorization: 'Bearer ' + c.key, ...(proof ? { 'x-surf-viewer': proof.token } : {}) },
  });
  assert.equal((await read(desk)).status, 200);
  const proof = await ok(await s.call('case-viewers', requester, {
    client: lookup.config.grant.client, action: 'issue',
  }));
  assert.equal((await read(lookup, proof)).status, 200);
  return { s, incidentId: ticket.id };
}

const submitSearch = (value) => `(() => {
  const form = document.querySelector('#external-returns-search');
  form.elements.target.value = ${JSON.stringify(value)};
  form.requestSubmit();
})()`;

test('audit screen searches external returns for a case ID in Japanese, English and at 390px', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async (t) => {
  const { s, incidentId } = await setup(t);
  await browser(t, async ({ cdp, evaluate, until, go }) => {
    const click = async (selector) => {
      await until(`!!document.querySelector(${JSON.stringify(selector)})`);
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    };
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 1, mobile: false,
    });
    await cdp.send('Page.navigate', { url: s.origin });
    await click('[data-action="login"][data-id="admin"]');
    await until("location.hash === '#home' && !document.querySelector('#account').hidden");
    await go('#audit');
    await until("!!document.querySelector('#main .audit-list') && !!document.querySelector('[data-external-returns]')");
    await click('[data-external-returns] > summary');
    assert.match(await evaluate("document.querySelector('#main').innerText"), /外部への返却を調べる/);

    // Error message for an invalid ID.
    await evaluate(submitSearch('not-a-uuid'));
    await until("!!document.querySelector('[data-external-returns-result] [role=alert]')");
    assert.match(await evaluate("document.querySelector('[data-external-returns-result]').innerText"),
      /案件IDの形が正しくありません。/);

    // Loading state held by pausing the request at the CDP layer.
    let release;
    const paused = new Promise((resolve) => {
      cdp.on('Fetch.requestPaused', (event) => {
        release = () => cdp.send('Fetch.continueRequest', { requestId: event.requestId });
        resolve();
      });
    });
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: '*/api/v1/governance/external-returns*', requestStage: 'Request' }],
    });
    await evaluate(submitSearch(incidentId));
    await paused;
    await until("!!document.querySelector('[data-external-returns-loading]')");
    assert.match(await evaluate("document.querySelector('[data-external-returns-result]').innerText"), /読み込み中…/);
    await release();
    await until("!!document.querySelector('[data-external-returns-result] table')");
    await cdp.send('Fetch.disable');

    const japanese = await evaluate("document.querySelector('[data-external-returns-result]').innerText");
    assert.match(japanese, /desk/);
    assert.match(japanese, /lookup/);
    assert.match(japanese, /監視/);
    assert.match(japanese, /利用者本人への状況の案内/);
    assert.match(japanese, /佐藤 美咲/);
    assert.match(japanese, /requester/);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
    assert.equal(await evaluate("document.querySelector('[data-external-returns]').scrollWidth <= document.querySelector('[data-external-returns]').clientWidth + 1"), true);
    assert.equal(await evaluate("Array.from(document.querySelectorAll('[data-external-returns] *')).every(el => el.scrollWidth <= el.clientWidth + 1)"), true);

    // Older records are appended page by page, and an ID pasted in capitals works.
    const many = randomUUID();
    await s.db.batch(Array.from({ length: 150 }, (_, i) => [randomUUID(), i]).flatMap(([id, i]) => [
      s.db.prepare(`INSERT INTO surf_case_reads
        (correlation_id,company,client_id,kind,operation,result,returned,occurred_at,purpose)
        VALUES (?,'alpha','desk','incident','list','OK',1,?,'monitoring')`).bind(id, 1700000000 + i),
      s.db.prepare('INSERT INTO surf_external_targets VALUES (?,?,?,?)').bind(id, 'incident', many, 1700000000 + i),
    ]));
    await evaluate(submitSearch(many.toUpperCase()));
    await until("document.querySelectorAll('[data-external-returns-result] tbody tr').length === 100");
    await click('#external-returns-more button');
    await until("document.querySelectorAll('[data-external-returns-result] tbody tr').length === 150");
    assert.equal(await evaluate("document.querySelector('#external-returns-more')"), null);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);

    // Zero result display in Japanese.
    await evaluate(submitSearch(randomUUID()));
    await until("!!document.querySelector('[data-external-returns-empty]')");
    assert.match(await evaluate("document.querySelector('[data-external-returns-result]').innerText"),
      /該当する返却の記録がありません。/);

    // Switch to English, reload the route so lazy dictionaries are loaded.
    await evaluate("import('/ui.js').then(ui => ui.loadLanguage('en'))");
    await go('#home');
    await go('#audit');
    await until("!!document.querySelector('[data-external-returns]') && document.querySelector('#main').innerText.includes('Inspect external returns')");
    await click('[data-external-returns] > summary');
    assert.match(await evaluate("document.querySelector('#main').innerText"), /Case ID/);
    await evaluate(submitSearch(incidentId));
    await until("!!document.querySelector('[data-external-returns-result] table')");
    const english = await evaluate("document.querySelector('[data-external-returns-result]').innerText");
    assert.match(english, /desk/);
    assert.match(english, /lookup/);
    assert.match(english, /Monitoring/);
    assert.match(english, /Status updates for the user/);
    assert.match(english, /佐藤 美咲/);
    assert.match(english, /requester/);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
    assert.equal(await evaluate("document.querySelector('[data-external-returns]').scrollWidth <= document.querySelector('[data-external-returns]').clientWidth + 1"), true);
    assert.equal(await evaluate("Array.from(document.querySelectorAll('[data-external-returns] *')).every(el => el.scrollWidth <= el.clientWidth + 1)"), true);

    await evaluate(submitSearch(randomUUID()));
    await until("!!document.querySelector('[data-external-returns-empty]')");
    assert.match(await evaluate("document.querySelector('[data-external-returns-result]').innerText"),
      /No external returns found\./);
  });
});

test('audit screen omits the external returns section when no company is configured', {
  skip: !chromeAvailable,
  timeout: 120_000,
}, async (t) => {
  const app = await start({});
  t.after(() => app.mf.dispose());
  await browser(t, async ({ cdp, evaluate, until, go, signIn }) => {
    await cdp.send('Page.navigate', { url: app.url.origin });
    await signIn('admin');
    await go('#audit');
    await until("!!document.querySelector('#main .audit-list')");
    assert.equal(await evaluate("!!document.querySelector('[data-external-returns]')"), false);
    assert.equal(await evaluate("document.querySelector('#main').innerText.includes('外部への返却を調べる')"), false);
  });
});
