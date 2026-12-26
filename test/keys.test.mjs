// Keyboard work (UI refinement H).
//
// ⌘K / Ctrl+K opens a "go to or search" palette over screens, actions,
// tickets, services and articles. Its code (keys.js) and its English labels
// load on first use, never with a screen. Suggestions are only what the
// person can reach: screens from their own navigation and records from the
// list APIs. In a list, J/K open the next/previous row and Esc returns focus
// to it; inside a text field J, K and / are typed, not taken.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';
import { navigation } from './company-helpers.mjs';

test('the palette and J/K reach only what the person can open', {
  timeout: 180_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async () => {
  let app;
  let dir;
  let profile;
  let chrome;
  let cdp;
  try {
    dir = await mkdtemp(join(tmpdir(), 'surf-keys-db-'));
    profile = await mkdtemp(join(tmpdir(), 'surf-keys-chrome-'));
    app = await start({ persist: dir });
    const origin = app.url.origin;
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

    async function evaluate(expression) {
      const response = await cdp.send('Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true, userGesture: true,
      });
      if (response.exceptionDetails) {
        throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
      }
      return response.result?.value;
    }

    async function waitFor(expression, label) {
      const deadline = Date.now() + TIMEOUT;
      while (Date.now() < deadline) {
        if (await evaluate(expression).catch(() => false)) return;
        await sleep(25);
      }
      const state = await evaluate(`({ hash: location.hash, dialog: document.querySelector('#dialog').open,
        options: [...document.querySelectorAll('#palette-list li')].map((item) => item.textContent.trim()),
        active: document.activeElement?.tagName + '#' + document.activeElement?.id })`).catch(() => null);
      throw new Error(`${label} timed out: ${JSON.stringify(state)}\n${await describePage(evaluate)}`);
    }

    const { rerender } = navigation({ evaluate, until: (expression) => waitFor(expression, 'navigation') });

    // A real key press: text keys type into a focused field.
    async function press(key, { code = 'Key' + key.toUpperCase(), vk = key.toUpperCase().charCodeAt(0), modifiers = 0, text } = {}) {
      await cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, text });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
    }
    const ctrlK = () => press('k', { modifiers: 2 });
    const enter = () => press('Enter', { code: 'Enter', vk: 13 });
    const escape = () => press('Escape', { code: 'Escape', vk: 27 });
    const letter = (key) => press(key, { text: key });

    const settled = `!document.querySelector('#main').hasAttribute('aria-busy')`;
    const loaded = (file) => `performance.getEntriesByType('resource').some((entry) => entry.name.endsWith('/${file}'))`;
    async function signIn(persona, hash = '#home') {
      await evaluate(`fetch('/api/v1/local/login', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ persona: ${JSON.stringify(persona)} }) }).then((response) => response.status)`);
      await cdp.send('Page.navigate', { url: `${origin}/?as=${persona}${hash}` });
      await waitFor(`document.readyState === 'complete' && ${settled} && document.querySelectorAll('#nav a').length > 0`, `${persona} ${hash}`);
    }
    async function openPalette(label) {
      await ctrlK();
      await waitFor(`document.querySelector('#dialog').open && document.activeElement?.id === 'palette-q'`, `${label} palette`);
    }
    async function query(text) {
      await evaluate(`document.querySelector('#palette-q').select()`);
      await cdp.send('Input.insertText', { text });
      await waitFor(`document.querySelector('#palette-status').textContent !== '' && !document.querySelector('#palette-status').textContent.includes('…')`, `search ${text}`);
    }
    const options = `[...document.querySelectorAll('#palette-list [role="option"]')].map((item) => item.querySelector('span').textContent)`;
    const groups = `[...document.querySelectorAll('#palette-list .palette-group')].map((item) => item.textContent)`;
    const rowId = `new URLSearchParams(location.hash.split('?')[1] ?? '').get('id')`;

    await cdp.send('Page.navigate', { url: origin + '/' });
    await waitFor(`document.readyState === 'complete'`, 'first page');
    await signIn('agent', '#tickets');
    assert.equal(await evaluate(loaded('keys.js')), false, 'keys.js is not part of a screen');
    assert.equal(await evaluate(loaded('locales/en-palette.js')), false);
    const rows = await evaluate(`[...document.querySelectorAll('#main [data-row-id]')].map((row) => row.dataset.rowId)`);
    assert.ok(rows.length >= 3, 'the agent list has rows');

    // Screens and actions with no query; the navigation decides the screens.
    await openPalette('agent');
    assert.deepEqual(await evaluate(groups), ['移動', '操作']);
    const agentScreens = await evaluate(`[...document.querySelectorAll('#nav a')].map((link) => link.textContent.trim())`);
    assert.deepEqual((await evaluate(options)).slice(0, agentScreens.length), agentScreens);
    assert.equal(await evaluate(`document.querySelector('#palette-q').getAttribute('aria-activedescendant')`), 'palette-0');

    // A ticket number finds the ticket; Enter opens it in the detail pane.
    await query('INC-0001');
    assert.equal(await evaluate(groups + `[0]`), 'チケット');
    assert.match(await evaluate(options + `[0]`), /^INC-0001　/);
    await enter();
    await waitFor(`!document.querySelector('#dialog').open && ${rowId} && !document.querySelector('#item-detail').hidden
      && document.querySelector('#item-detail .ticket-actionbar')`, 'open INC-0001');
    const opened = await evaluate(rowId);

    // J/K step through the list from the open row; Esc returns to its row.
    const first = rows.indexOf(opened);
    assert.ok(first >= 0 && first < rows.length - 1, 'INC-0001 has a next row');
    await letter('j');
    await waitFor(`${rowId} === ${JSON.stringify(rows[first + 1])} && document.querySelector('#item-detail .ticket-actionbar')`, 'J');
    await letter('k');
    await waitFor(`${rowId} === ${JSON.stringify(rows[first])} && document.querySelector('#item-detail .ticket-actionbar')`, 'K');
    await escape();
    await waitFor(`document.querySelector('#item-detail').hidden
      && document.activeElement?.closest('[data-row-id]')?.dataset.rowId === ${JSON.stringify(rows[first])}`, 'Esc to row');
    // From the focused row, J opens the one after it.
    await letter('j');
    await waitFor(`${rowId} === ${JSON.stringify(rows[first + 1])}`, 'J from the focused row');
    await escape();
    await waitFor(`document.querySelector('#item-detail').hidden`, 'Esc');

    // In a text field J, K and / are typed.
    await evaluate(`document.querySelector('#main input[type="search"]').focus()`);
    const before = await evaluate('location.hash');
    for (const key of ['j', 'k']) await letter(key);
    await press('/', { code: 'Slash', vk: 191, text: '/' });
    await sleep(300);
    assert.equal(await evaluate('location.hash'), before);
    assert.equal(await evaluate(`document.activeElement.value`), 'jk/');
    assert.equal(await evaluate(`document.querySelector('#dialog').open`), false);

    // Esc closes the palette and keeps the page; a screen opens by name.
    await evaluate(`document.activeElement.blur()`);
    await openPalette('agent again');
    await escape();
    await waitFor(`!document.querySelector('#dialog').open && !document.querySelector('.palette-dialog')`, 'Esc closes the palette');
    await openPalette('agent screens');
    await query('ナレッジ');
    await rerender(() => enter());
    await waitFor(`location.hash === '#knowledge' && ${settled}`, 'palette to knowledge');
    // An action opens its own dialog, with the query as the ticket title.
    await openPalette('agent action');
    await query('プリンタ');
    const action = (await evaluate(options)).indexOf('新規チケット');
    assert.ok(action >= 0);
    await evaluate(`document.querySelector('#palette-list [data-index="${action}"]').click()`);
    await waitFor(`document.querySelector('#dialog').open && document.querySelector('#dialog input[name="title"]')?.value === 'プリンタ'`, 'new ticket from the palette');
    await sleep(100);
    assert.equal(await evaluate(`document.querySelector('#dialog').className`), '');
    await escape();
    await waitFor(`!document.querySelector('#dialog').open`, 'close new ticket');

    // The requester sees only their own screens and tickets.
    const others = await evaluate(`fetch('/api/v1/tickets').then((response) => response.json()).then((data) => data.tickets)`);
    await signIn('requester');
    const own = await evaluate(`fetch('/api/v1/tickets').then((response) => response.json()).then((data) => data.tickets.map((ticket) => ticket.id))`);
    const hidden = others.find((ticket) => !own.includes(ticket.id));
    assert.ok(hidden, 'some agent ticket is not the requester\'s');
    await openPalette('requester');
    const requesterScreens = await evaluate(options);
    assert.ok(requesterScreens.includes('ナレッジ') && requesterScreens.includes('問い合わせる'));
    for (const name of ['受信箱', 'チケット', 'ユーザー管理', '監査ログ', '記事を作成']) {
      assert.ok(!requesterScreens.includes(name), `requester palette lists ${name}`);
    }
    await query(hidden.title);
    assert.ok(!(await evaluate(groups)).includes('チケット'), 'another person\'s ticket is not suggested');
    assert.match(await evaluate(options + `[0]`), /について問い合わせる$/);
    await escape();
    await waitFor(`!document.querySelector('#dialog').open`, 'requester Esc');

    // English labels arrive with the palette.
    await evaluate(`import('/ui.js').then((ui) => ui.loadLanguage('en')).then(() => import('/core.js')).then((core) => core.refreshChrome(core.state.page))`);
    assert.equal(await evaluate(`document.querySelector('.jump span').textContent`), 'Go to or search');
    await openPalette('english');
    assert.equal(await evaluate(`document.querySelector('#palette-q').placeholder`), 'Ticket number, screen, service, article or action');
    assert.deepEqual(await evaluate(groups), ['Go to', 'Actions']);
    assert.equal(await evaluate(loaded('locales/en-palette.js')), true);
    await escape();
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    if (profile) await rm(profile, { recursive: true, force: true });
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});
