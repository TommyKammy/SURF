import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

async function client(app) {
  const origin = app.url.origin;
  const cookies = {};
  async function call(who, path, body, key = crypto.randomUUID()) {
    return fetch(origin + '/api/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { origin, cookie: cookies[who] ?? '', 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify(body),
    });
  }
  for (const persona of ['admin', 'requester', 'agent']) {
    const response = await call(persona, 'local/login', { persona });
    cookies[persona] = response.headers.get('set-cookie').split(';')[0];
  }
  async function api(...args) {
    const response = await call(...args);
    const value = await response.json();
    assert.ok(response.ok, JSON.stringify(value));
    return value;
  }
  async function create(tag, extra = {}) {
    const created = await api('admin', 'assets', {
      assetTag: tag, name: 'ノートPC', category: 'device', status: 'in_stock',
      groupId: 'platform', serialNumber: 'SN-' + tag, ...extra,
    });
    return created.targetId;
  }
  return { call, api, create };
}

test('user assets reflect current assignments, scope, history and conflicting changes', async () => {
  const app = await start();
  try {
    const { api, call, create } = await client(app);
    const id = await create('PC-101', { notes: 'private notes' });
    await create('PC-102', { assignedUserId: 'agent' });
    await create('PC-103', { status: 'retired' });
    const path = 'assets/' + id + '/assignment';
    const candidates = 'assets/suggest?assignable=1';
    for (const who of ['requester', 'agent']) {
      assert.equal((await call(who, candidates)).status, 403);
      assert.equal((await call(who, 'users/requester')).status, 403);
    }
    const available = await api('admin', candidates);
    assert.deepEqual(available.assets.map(a => a.id), [id]);
    assert.equal((await api('admin', candidates + '&q=sn-pc-101')).assets[0].version, 1);
    assert.equal((await api('admin', candidates + '&q=absent')).assets.length, 0);
    const key = crypto.randomUUID();
    const body = { version: 1, userId: 'requester' };
    await api('admin', path, body, key);
    assert.equal((await api('admin', path, body, key)).replay, true);
    assert.equal((await call('admin', path, { ...body, userId: 'agent' })).status, 409);
    assert.equal((await call('requester', path, { version: 2, userId: null })).status, 403);
    assert.equal((await api('admin', candidates)).assets.length, 0);
    const detail = await api('admin', 'users/requester');
    assert.equal(detail.asset_count, 1);
    assert.equal(detail.assets[0].id, id);
    assert.equal(detail.assets[0].status, 'in_stock');
    assert.equal(detail.assets[0].version, 2);
    assert.equal('notes' in detail.assets[0], false);
    assert.equal((await api('admin', 'users')).users.find(u => u.id === 'requester').asset_count, 1);
    assert.deepEqual((await api('requester', 'assets?assigneeId=requester')).assets.map(a => a.id), [id]);
    assert.equal((await api('requester', 'assets?assigneeId=agent')).assets.length, 0);
    await api('admin', path, { version: 2, userId: null });
    assert.equal((await api('admin', 'users/requester')).asset_count, 0);
    assert.equal((await call('requester', 'assets/' + id)).status, 404);
    await app.db.prepare("UPDATE users SET active=0 WHERE id='requester'").run();
    assert.equal((await call('admin', path, { version: 3, userId: 'requester' })).status, 400);
    await api('admin', path, { version: 3, userId: 'agent' });
    assert.equal((await call('admin', path, { version: 2, userId: null })).status, 409);
    const updated = await api('admin', 'assets/' + id);
    assert.equal(updated.asset.assigned_user_id, 'agent');
    assert.equal(updated.history.filter(row => row.kind === 'assigned').length, 3);
    for (let i = 1; i <= 10; i++) await create('EXT-' + i, { assignedUserId: 'agent' });
    const many = await api('admin', 'users/agent');
    assert.equal(many.assets.length, 10);
    assert.equal(many.asset_count, 12);
    assert.equal((await api('admin', 'assets?assigneeId=agent')).assets.length, 12);
  } finally {
    await app.mf.dispose();
  }
});

test('desktop assignment, requester self-service and English mobile release', {
  skip: chromeAvailable ? false : 'Chrome not found at ' + CHROME_BIN, timeout: 100_000,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'surf-user-assets-'));
  let app, chrome, cdp;
  try {
    app = await start();
    const { api, create } = await client(app);
    const laptop = await create('PC-501', { name: '開発用ノートPC' });
    await create('DSP-041', { name: '外付けディスプレイ', assignedUserId: 'requester', status: 'in_use' });
    await create('PC-702', { name: '経理用PC', assignedUserId: 'agent' });
    await create('PC-509', { name: '共用ノートPC' });
    ({ chrome, cdp } = await launchChrome(profile));
    const errors = [];
    cdp.on('Runtime.exceptionThrown', e => errors.push(e.exceptionDetails.text));
    async function read(expression) {
      const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    }
    async function wait(expression) {
      const end = Date.now() + TIMEOUT;
      while (Date.now() < end) {
        if (await read(expression).catch(() => false)) return;
        await sleep(40);
      }
      assert.fail(expression + ' timed out: ' + await read('document.body.innerText.slice(-550)') + '\n' + await describePage(read));
    }
    async function click(selector) {
      const target = `document.querySelector(${JSON.stringify(selector)})`;
      await wait(`${target}?.offsetWidth && !${target}.disabled`);
      await read(`${target}.click()`);
    }
    const size = width => cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 880, deviceScaleFactor: 1, mobile: false });
    const login = async role => {
      await click(`[data-action="login"][data-id="${role}"]`);
      const home = role === 'admin' ? '.today-head' : '.help-heading';
      await wait(`location.hash === '#home' && document.querySelector('${home}') && !document.querySelector('#main').hasAttribute('aria-busy')`);
    };
    await size(1366);
    await cdp.send('Page.navigate', { url: app.url.origin });
    await login('admin');
    await read("location.hash = '#users?id=requester'");
    await click('[data-action="user-assign"]');
    await wait("document.querySelectorAll('.asset-choices label').length === 2");
    await read(`document.querySelector('#user-assignment input[type=search]').focus()`);
    await cdp.send('Input.insertText', { text: '501' });
    await wait("document.querySelectorAll('.asset-choices label').length === 1");
    await click(`.asset-choices input[value="${laptop}"]`);
    await click('#user-assignment [type=submit]');
    await wait("document.querySelectorAll('.user-assets li').length === 2 && !document.querySelector('dialog').open");
    assert.match(await read(`document.querySelector('[data-row-id="requester"]').innerText`), /利用資産 2/);
    await click(`.user-assets a[href*="${laptop}"]`);
    await click('#item-detail a[href="#users?id=requester"]');
    await wait("document.querySelectorAll('.user-assets li').length === 2");
    await click('#account');
    await login('requester');
    await size(375);
    await click('#account');
    await click('.account-actions a[href="#assets?assigneeId=requester"]');
    await wait("document.querySelectorAll('#main .operation-row').length === 2");
    assert.equal(await read("document.querySelector('#main h1').innerText"), '自分の資産');
    assert.doesNotMatch(await read("document.querySelector('#main').innerText"), /経理用PC|共用ノートPC/);
    await read("document.querySelector('#asset-filters input[name=q]').value='PC-501'");
    await click('#asset-filters [type=submit]');
    await wait("location.hash.includes('assigneeId=requester') && document.querySelectorAll('#main .operation-row').length === 1");
    await click('#main .operation-row');
    await wait("document.querySelector('#item-detail .props')");
    assert.equal(await read(`document.querySelectorAll('#item-detail a[href^="#users"],[data-action="asset-assign"]').length`), 0);
    await read("location.hash='#home'");
    await wait("document.querySelector('.help-heading')");
    await click('#account');
    await login('admin');
    await read("import('/ui.js').then(ui => ui.loadLanguage('en'))");
    await read("location.hash='#users?id=requester'");
    await wait("document.querySelector('.user-assets h3')?.textContent.includes('Assigned assets')");
    await click(`[data-action="user-release"][data-id="${laptop}"]`);
    assert.equal(await read("document.querySelector('#dialog-title').innerText"), 'Unassign asset');
    assert.ok(await read("document.querySelector('#dialog').scrollWidth <= document.querySelector('#dialog').clientWidth"));
    await click('#user-assignment [type=submit]');
    await wait("document.querySelectorAll('.user-assets li').length === 1 && !document.querySelector('dialog').open");
    assert.equal((await api('admin', 'assets/' + laptop)).asset.assigned_user_id, null);
    assert.equal((await api('requester', 'assets?assigneeId=requester')).assets.length, 1);
    // Names that sort before the original users force the 50-person selector to page out the requester.
    await app.db.prepare(`WITH RECURSIVE people(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM people WHERE i<51)
      INSERT INTO users(id,issuer,subject,name,role,email)
      SELECT 'test-'||i,'urn:surf:test','test-'||i,'A person '||i,'requester','test-'||i||'@example.test'
      FROM people`).run();
    await read(`location.hash='#assets?id=${laptop}'`);
    await click('[data-action="asset-assign"]');
    await wait("document.querySelector('#asset-assign [data-assignee-search]')");
    assert.equal(await read(`document.querySelector('#asset-assign option[value="requester"]')`), null);
    await read("document.querySelector('[data-assignee-search]').focus()");
    await cdp.send('Input.insertText', { text: 'requester' });
    await wait(`document.querySelector('#asset-assign option[value="requester"]')`);
    await read("document.querySelector('#asset-assign select').value='requester'");
    await click('#asset-assign button.primary');
    await wait(`!document.querySelector('dialog').open && document.querySelector('#item-detail a[href="#users?id=requester"]')`);
    assert.equal((await api('admin', 'users/requester')).asset_count, 2);
    assert.deepEqual(errors, []);
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    await rm(profile, { recursive: true, force: true });
  }
});
