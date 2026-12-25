// UX-6A: floating detail panel interactions, unsaved input protection and
// responsive behaviour, verified in real Chrome.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { navigation, site } from './company-helpers.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

test('the detail panel floats, switches rows, guards unsaved input and keeps its scroll', {
  timeout: 300_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha');
  const origin = s.origin;
  const now = new Date().toISOString();
  const extra = [];
  const statements = [];
  for (let index = 0; index < 60; index += 1) {
    const id = `e6000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    extra.push(id);
    statements.push(s.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'requester', `一覧スクロール用 ${index}`, '詳細パネルの試験用チケットです。', 'other',
      2, 2, 'open', 'helpdesk', 'agent', '', now, now, null, 'incident',
    ));
  }
  await s.db.batch(statements);
  const profile = await (async () => {
    const { mkdtemp } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    return mkdtemp(join(tmpdir(), 'surf-detail-panel-chrome-'));
  })();
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });

    const evaluate = async (expression, awaitPromise = true) => {
      const response = await cdp.send('Runtime.evaluate', {
        expression, awaitPromise, returnByValue: true, userGesture: true,
      });
      if (response.exceptionDetails) {
        throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
      }
      return response.result?.value;
    };
    const until = async (expression, label) => {
      const deadline = Date.now() + TIMEOUT;
      let last = null;
      while (Date.now() < deadline) {
        try {
          const value = await evaluate(expression);
          if (value) return value;
        } catch (error) {
          last = error;
        }
        await sleep(25);
      }
      throw new Error(`${label} timed out: ${last?.message ?? ''}\n${await describePage(evaluate)}`);
    };
    const { go, rerender } = navigation({ evaluate, until: (expression) => until(expression, 'navigation') });
    const press = async (key, { code, vk, modifiers = 0, text } = {}) => {
      const keyCode = vk ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
      await cdp.send('Input.dispatchKeyEvent', {
        type: text ? 'keyDown' : 'rawKeyDown', key,
        code: code ?? (key.length === 1 ? 'Key' + key.toUpperCase() : key), windowsVirtualKeyCode: keyCode,
        modifiers, text,
      });
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp', key, code: code ?? (key.length === 1 ? 'Key' + key.toUpperCase() : key),
        windowsVirtualKeyCode: keyCode, modifiers,
      });
    };
    const escape = () => press('Escape', { code: 'Escape', vk: 27 });
    const enter = () => press('Enter', { code: 'Enter', vk: 13 });
    const slash = () => press('/', { code: 'Slash', vk: 191, text: '/' });
    const letter = (key) => press(key, { text: key });
    const setViewport = async (width, height = 900) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await until(`innerWidth === ${width}`, `viewport ${width}`);
    };
    const clickPoint = async (x, y) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    };
    const center = (selector) => evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    })()`);
    const clickSelector = async (selector) => {
      const point = await center(selector);
      assert.ok(point && point.width > 0 && point.height > 0, `visible target: ${selector}`);
      await clickPoint(point.x, point.y);
    };
    const clickJs = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const blankPoint = () => evaluate(`(() => {
      const main = document.querySelector('#main');
      const r = main.getBoundingClientRect();
      for (const [x, y] of [
        [r.left + 3, r.top + Math.min(160, r.height / 2)],
        [r.left + 3, r.bottom - 50],
        [document.querySelector('.topbar').getBoundingClientRect().left + 300, document.querySelector('.topbar').getBoundingClientRect().top + 4],
        [8, 300],
      ]) {
        const el = document.elementFromPoint(x, y);
        if (!el) continue;
        if (el.closest('a,button,input,select,textarea,label,summary,[role="button"],[data-open]')) continue;
        if (el.closest('#item-detail')) continue;
        if (y > innerHeight - 80) continue;
        return { x, y };
      }
      throw new Error('no blank point');
    })()`);
    const clickBlank = async () => {
      const point = await blankPoint();
      await clickPoint(point.x, point.y);
    };
    const typeInto = async (selector, text) => {
      await until(`!!document.querySelector(${JSON.stringify(selector)})?.offsetWidth`, selector);
      await evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        el.focus();
        el.select?.();
      })()`);
      await cdp.send('Input.insertText', { text });
    };
    const dialogState = () => evaluate(`({
      open: document.querySelector('#dialog').open,
      title: document.querySelector('#dialog #dialog-title')?.textContent ?? '',
      buttons: [...document.querySelectorAll('#dialog [data-detail-confirm]')].map((b) => b.textContent.trim()),
      active: document.activeElement?.textContent?.trim() ?? '',
    })`);
    const waitDialog = async (title, label) => {
      await until(`document.querySelector('#dialog').open &&
        document.querySelector('#dialog #dialog-title')?.textContent === ${JSON.stringify(title)}`,
        `${label} dialog`);
    };
    const settled = `!document.querySelector('#main').hasAttribute('aria-busy')`;
    const signIn = async (persona, hash) => {
      await evaluate(`fetch('/api/v1/local/login', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ persona: ${JSON.stringify(persona)} }) }).then((response) => response.status)`);
      await cdp.send('Page.navigate', { url: `${origin}/?as=${persona}${hash}` });
      await until(`document.readyState === 'complete' && ${settled} && document.querySelectorAll('#nav a').length > 0`, `${persona} ${hash}`);
    };
    const openTicketRow = async (id) => {
      await evaluate(`location.hash = '#tickets'`);
      await until(`${settled} && !!document.querySelector('#main [data-row-id="${id}"] [data-open]')`, 'ticket list');
      await clickJs(`#main [data-row-id="${id}"] [data-open]`);
      await until(`!document.querySelector('#item-detail').hidden && location.hash.includes('id=${id}')`, 'ticket detail');
    };

    await cdp.send('Page.navigate', { url: origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await setViewport(1440);
    await signIn('admin', '#tickets');

    // 1440: opening and closing the floating panel does not resize or reflow the list.
    const listGeometry = () => evaluate(`(() => {
      const main = document.querySelector('#main');
      const table = document.querySelector('#main .ticket-table table');
      const row = document.querySelector('#main [data-row-id]');
      const cells = row ? [...row.children].map((cell) => Math.round(cell.getBoundingClientRect().width * 10) / 10) : [];
      return {
        main: Math.round(main.getBoundingClientRect().width * 10) / 10,
        table: Math.round(table?.getBoundingClientRect().width * 10) / 10,
        row: Math.round(row?.getBoundingClientRect().height * 10) / 10,
        cells,
        columns: getComputedStyle(document.querySelector('.shell')).gridTemplateColumns,
      };
    })()`);
    const before = await listGeometry();
    const firstRow = await evaluate(`document.querySelector('#main [data-row-id]').dataset.rowId`);
    await clickJs(`#main [data-row-id="${firstRow}"] [data-open]`);
    await until(`!document.querySelector('#item-detail').hidden`, 'detail open');
    const during = await listGeometry();
    assert.deepEqual(during, before, 'opening the float must not change list geometry');
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('#item-detail')).animationName`), 'enter-detail');
    await until(`!document.querySelector('#item-detail').getAnimations().some((animation) => animation.playState === 'running')`, 'opening animation finished');
    const panelGeometry = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const r = panel.getBoundingClientRect();
      const style = getComputedStyle(panel);
      return { top: Math.round(r.top), right: Math.round(innerWidth - r.right), width: Math.round(r.width), position: style.position,
        radius: style.borderRadius, shadow: style.boxShadow, border: style.borderTopWidth, animation: style.animationName };
    })()`);
    assert.equal(panelGeometry.position, 'fixed');
    assert.equal(panelGeometry.top, 8);
    assert.equal(panelGeometry.right, 8);
    assert.equal(panelGeometry.width, Math.round(Math.min(810, 1440 * 0.54)));
    assert.notEqual(panelGeometry.radius, '0px');
    assert.notEqual(panelGeometry.shadow, 'none');
    assert.equal(panelGeometry.animation, 'enter-detail');

    // Blank outside click closes; dark mode still shows a boundary.
    await evaluate(`document.documentElement.dataset.theme = 'dark'`);
    const darkBorder = await evaluate(`getComputedStyle(document.querySelector('#item-detail')).borderTopColor`);
    assert.notEqual(darkBorder, 'rgb(25, 25, 30)');
    await clickBlank();
    await until(`document.querySelector('#item-detail').hidden`, 'outside click closes');
    assert.deepEqual(await listGeometry(), before, 'closing the float must not change list geometry');
    await evaluate(`document.documentElement.dataset.theme = 'light'`);

    // Row blank area opens and switches rows; switching does not replay the entrance animation.
    const rows = await evaluate(`[...document.querySelectorAll('#main [data-row-id]')].map((row) => row.dataset.rowId)`);
    await clickJs(`#main [data-row-id="${rows[0]}"] [data-open]`);
    await until(`location.hash.includes('id=${rows[0]}') && !document.querySelector('#item-detail').hidden`, 'first row detail');
    await sleep(240);
    const switchPoint = await evaluate(`(() => {
      const row = document.querySelector('#main [data-row-id="${rows[1]}"]');
      if (!row) return null;
      const rect = row.getBoundingClientRect();
      const panel = document.querySelector('#item-detail').getBoundingClientRect();
      const y = rect.top + rect.height / 2;
      for (let x = rect.left + 6; x < Math.min(rect.right, panel.left) - 4; x += 8) {
        const el = document.elementFromPoint(x, y);
        if (!el) continue;
        if (el.closest('a,button,input,select,textarea,label,summary,[role="button"],[data-open]')) continue;
        if (el.closest('#item-detail')) continue;
        if (el.closest('td,th')?.querySelector('input[type="checkbox"]')) continue;
        return { x, y, tag: el.tagName };
      }
      return null;
    })()`);
    assert.ok(switchPoint, 'row has a visible blank point');
    await clickPoint(switchPoint.x, switchPoint.y);
    await until(`location.hash.includes('id=${rows[1]}') && ${settled}`, 'row switch');
    await until(`document.querySelector('#main [data-row-id="${rows[1]}"]').classList.contains('selected')`, 'row selected');
    const animationsAfterSwitch = await evaluate(`document.querySelector('#item-detail').getAnimations().filter((animation) => animation.playState === 'running').length`);
    assert.equal(animationsAfterSwitch, 0, 'row switch must not replay the opening animation');

    // Filter input/popover interaction does not close the panel.
    await clickJs('#filters input[name="q"]');
    await cdp.send('Input.insertText', { text: 'VPN' });
    await sleep(80);
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), false);
    await evaluate(`document.querySelector('#filters input[name="q"]').value = ''`);
    await clickJs('#filters .condition-toggle');
    await until(`!!document.querySelector('#ticket-conditions:popover-open')`, 'condition popover open');
    const popPoint = await center('#ticket-conditions');
    await clickPoint(popPoint.x, popPoint.y);
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), false, 'inside popover keeps detail');
    await clickBlank();
    await until(`!document.querySelector('#ticket-conditions:popover-open')`, 'outside closes popover first');
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), false, 'closing a popover with outside click keeps detail');
    await clickBlank();
    await until(`document.querySelector('#item-detail').hidden`, 'next outside click closes detail');

    // Dragging a selection from inside the panel to outside does not close it.
    await clickJs(`#main [data-row-id="${rows[0]}"] [data-open]`);
    await until(`!document.querySelector('#item-detail').hidden && !!document.querySelector('#item-detail .body-text')`, 'detail for drag');
    const drag = await evaluate(`(() => {
      const target = document.querySelector('#item-detail .body-text') ?? document.querySelector('#item-detail h2');
      const r = target.getBoundingClientRect();
      const main = document.querySelector('#main').getBoundingClientRect();
      return { x1: Math.min(r.right - 4, r.left + 120), y1: r.top + 8, x2: main.left + 24, y2: main.top + 180 };
    })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: drag.x1, y: drag.y1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: drag.x1, y: drag.y1, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: (drag.x1 + drag.x2) / 2, y: (drag.y1 + drag.y2) / 2, buttons: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: drag.x2, y: drag.y2, buttons: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: drag.x2, y: drag.y2, button: 'left', clickCount: 1 });
    await sleep(100);
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), false, 'drag selection keeps panel');
    await escape();
    await until(`document.querySelector('#item-detail').hidden && !location.hash.includes('id=')`, 'Esc closes clean detail');

    // Absence new form: outside click -> shared dialog; Esc keeps editing; a second Esc cannot discard.
    await evaluate(`location.hash = '#absences?id=new'`);
    await until(`${settled} && !!document.querySelector('#absence-form')`, 'absence form');
    await typeInto('#absence-form [name="reason"]', '顧客訪問のため');
    assert.equal(await evaluate(`(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; })()`), true, 'beforeunload warns for unsaved input');
    await clickBlank();
    await waitDialog('未保存の変更があります', 'unsaved');
    const firstDialog = await dialogState();
    assert.deepEqual(firstDialog.buttons, ['編集を続ける', '破棄して閉じる']);
    assert.equal(firstDialog.active, '編集を続ける');
    await escape();
    await until(`!document.querySelector('#dialog').open`, 'Esc cancels confirm');
    assert.equal(await evaluate(`document.querySelector('#absence-form [name="reason"]').value`), '顧客訪問のため');
    assert.equal(await evaluate(`document.activeElement?.name`), 'reason', 'focus returns to the edited field');
    assert.match(await evaluate(`location.hash`), /^#absences\?id=new$/);
    await escape();
    await waitDialog('未保存の変更があります', 'second Esc confirm');
    await evaluate(`document.querySelector('#dialog').close()`);
    await until(`!document.querySelector('#dialog').open`, 'dialog closes on cancel');
    assert.equal(await evaluate(`document.querySelector('#absence-form [name="reason"]').value`), '顧客訪問のため');
    await clickBlank();
    await waitDialog('未保存の変更があります', 'continue confirm');
    await clickJs('#dialog [data-detail-confirm="continue"]');
    await until(`!document.querySelector('#dialog').open`, 'continue keeps editing');
    assert.equal(await evaluate(`document.querySelector('#absence-form [name="reason"]').value`), '顧客訪問のため');
    assert.equal(await evaluate(`location.hash`), '#absences?id=new');

    // Reverting to the initial value clears dirty; programmatic value changes alone do not warn.
    await evaluate(`(() => { const el = document.querySelector('#absence-form [name="reason"]'); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await evaluate(`location.hash = '#tickets'`);
    await until(`location.hash === '#tickets' && ${settled} && !!document.querySelector('#main .ticket-views')`, 'leave absence form');
    await evaluate(`location.hash = '#absences?id=new'`);
    await until(`location.hash === '#absences?id=new' && ${settled} && !!document.querySelector('#absence-form')`, 'absence form reset');
    await evaluate(`document.querySelector('#absence-form [name="reason"]').value = 'JSだけ'`);
    await clickBlank();
    await until(`document.querySelector('#item-detail').hidden`, 'JS-set value closes without warning');
    await evaluate(`location.hash = '#absences?id=new'`);
    await until(`${settled} && !!document.querySelector('#absence-form')`, 'absence form again');
    await typeInto('#absence-form [name="reason"]', '一時');
    await evaluate(`(() => { const el = document.querySelector('#absence-form [name="reason"]'); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await clickBlank();
    await until(`document.querySelector('#item-detail').hidden`, 'reverted value closes without warning');

    // Discard closes the panel and removes the id from the URL.
    await evaluate(`location.hash = '#absences?id=new'`);
    await until(`${settled} && !!document.querySelector('#absence-form')`, 'absence form discard');
    await typeInto('#absence-form [name="reason"]', '破棄する');
    await clickBlank();
    await waitDialog('未保存の変更があります', 'discard confirm');
    await clickJs('#dialog [data-detail-confirm="discard"]');
    await until(`document.querySelector('#item-detail').hidden && !location.hash.includes('id=')`, 'discard closes');
    assert.equal(await evaluate(`document.querySelector('#dialog').open`), false);

    // Slash closes via the guard, keeps editing on cancel, and focuses search on discard.
    await evaluate(`location.hash = '#absences?id=new'`);
    await until(`${settled} && !!document.querySelector('#absence-form')`, 'absence form slash');
    await typeInto('#absence-form [name="reason"]', 'スラッシュ確認');
    await evaluate(`document.activeElement?.blur()`);
    await slash();
    await waitDialog('未保存の変更があります', 'slash confirm');
    await clickJs('#dialog [data-detail-confirm="continue"]');
    await until(`!document.querySelector('#dialog').open`, 'slash continue');
    assert.equal(await evaluate(`location.hash`), '#absences?id=new');
    assert.equal(await evaluate(`document.querySelector('#absence-form [name="reason"]').value`), 'スラッシュ確認');
    assert.equal(await evaluate(`document.activeElement?.name`), 'reason');
    await clickBlank();
    await waitDialog('未保存の変更があります', 'slash discard confirm');
    await clickJs('#dialog [data-detail-confirm="discard"]');
    await until(`document.querySelector('#item-detail').hidden`, 'slash discard closes');

    // Successful save clears dirty and navigates without a confirmation.
    await evaluate(`location.hash = '#absences?id=new'`);
    await until(`${settled} && !!document.querySelector('#absence-form')`, 'absence form save');
    await typeInto('#absence-form [name="reason"]', '保存する理由');
    await rerender(() => clickJs('#absence-form .form-actions button'));
    await until(`location.hash.startsWith('#absences?id=') && !location.hash.endsWith('id=new') && ${settled}`, 'absence created');
    assert.equal(await evaluate(`document.querySelector('#dialog').open`), false, 'successful save shows no confirm');

    // Another row, J/K, sidebar navigation and browser Back all confirm; continuing preserves URL/value.
    await cdp.send('Page.navigate', { url: `${origin}/?as=admin&fresh=history#home` });
    await until(`document.readyState === 'complete' && ${settled} && location.hash === '#home' && !!document.querySelector('#main .today-band')`, 'home before history test');
    await evaluate(`location.hash = '#settings?id=PROFILE'`);
    await until(`${settled} && !!document.querySelector('#profile-form')`, 'profile form');
    await typeInto('#profile-form [name="job_title"]', '未保存の役職');
    const dirtyProfile = '未保存の役職';
    await clickJs('#main [data-row-id="LANG"]');
    await waitDialog('未保存の変更があります', 'row switch confirm');
    await clickJs('#dialog [data-detail-confirm="continue"]');
    await until(`!document.querySelector('#dialog').open`, 'continue row switch');
    assert.match(await evaluate(`location.hash`), /^#settings\?id=PROFILE$/);
    assert.equal(await evaluate(`document.querySelector('#profile-form [name="job_title"]').value`), dirtyProfile);
    assert.equal(await evaluate(`document.querySelector('#main [data-row-id="PROFILE"]').classList.contains('active')`), true);

    await evaluate(`document.activeElement?.blur()`);
    await letter('j');
    await waitDialog('未保存の変更があります', 'J confirm');
    await clickJs('#dialog [data-detail-confirm="continue"]');
    await until(`!document.querySelector('#dialog').open`, 'continue J');
    assert.match(await evaluate(`location.hash`), /^#settings\?id=PROFILE$/);
    assert.equal(await evaluate(`document.querySelector('#profile-form [name="job_title"]').value`), dirtyProfile);

    await clickSelector('#nav a[href="#tickets"]');
    await waitDialog('未保存の変更があります', 'sidebar confirm');
    await clickJs('#dialog [data-detail-confirm="continue"]');
    await until(`!document.querySelector('#dialog').open && location.hash === '#settings?id=PROFILE'`, 'continue sidebar');
    assert.equal(await evaluate(`document.querySelector('#profile-form [name="job_title"]').value`), dirtyProfile);

    // Save success from the profile form: no confirmation, value persisted.
    await clickJs('#profile-form .form-actions button.primary');
    await until(`document.querySelector('#toast').textContent.includes('プロフィールを保存しました') && ${settled}`, 'profile saved rerender');
    await sleep(150);
    assert.equal(await evaluate(`document.querySelector('#dialog').open`), false);
    assert.equal(await evaluate(`document.querySelector('#profile-form [name="job_title"]').value`), dirtyProfile);

    // Browser Back from a clean history entry also confirms and restores URL/value.
    await cdp.send('Page.navigate', { url: `${origin}/?as=admin&fresh=back#home` });
    await until(`document.readyState === 'complete' && ${settled} && location.hash === '#home' && !!document.querySelector('#main .today-band')`, 'home before back test');
    await evaluate(`location.hash = '#settings?id=PROFILE'`);
    await until(`${settled} && !!document.querySelector('#profile-form')`, 'profile for back');
    assert.equal(await evaluate(`document.querySelector('#profile-form [name="job_title"]').value`), dirtyProfile);
    await typeInto('#profile-form [name="job_title"]', '戻る確認の役職');
    await evaluate(`history.back()`);
    await waitDialog('未保存の変更があります', 'browser back confirm');
    await clickJs('#dialog [data-detail-confirm="continue"]');
    await until(`!document.querySelector('#dialog').open && location.hash === '#settings?id=PROFILE'`, 'continue back');
    assert.equal(await evaluate(`document.querySelector('#profile-form [name="job_title"]').value`), '戻る確認の役職');
    const savedTitle = dirtyProfile;
    await evaluate(`(() => { const el = document.querySelector('#profile-form [name="job_title"]'); el.value = ${JSON.stringify(savedTitle)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await escape();
    await until(`document.querySelector('#item-detail').hidden`, 'close profile after back test');

    // Popover Esc closes only the popover; IME Esc and toast clicks keep the panel.
    await evaluate(`location.hash = '#tickets?id=c0000000-0000-4000-8000-000000000001'`);
    await until(`${settled} && !!document.querySelector('#reply textarea[name="body"]')`, 'ticket for popover');
    await clickJs('#filters .condition-toggle');
    await until(`!!document.querySelector('#ticket-conditions:popover-open')`, 'popover open for Esc');
    await escape();
    await until(`!document.querySelector('#ticket-conditions:popover-open')`, 'Esc closes popover only');
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), false);
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true }))`);
    await sleep(80);
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), false, 'IME Escape keeps panel');
    await evaluate(`document.querySelector('#toast').textContent = '確認'; document.querySelector('#toast').click()`);
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), false, 'toast click keeps panel');
    await escape();
    await until(`document.querySelector('#item-detail').hidden`, 'close ticket after popover');

    // Reply body is kept in memory and excluded from the dirty warning.
    await evaluate(`location.hash = '#tickets?id=c0000000-0000-4000-8000-000000000001'`);
    await until(`${settled} && !!document.querySelector('#reply textarea[name="body"]')`, 'ticket reply');
    await typeInto('#reply textarea[name="body"]', '返信下書きの保持');
    await clickBlank();
    await until(`document.querySelector('#item-detail').hidden`, 'reply body closes without confirm');
    assert.equal(await evaluate(`document.querySelector('#dialog').open`), false);
    await clickJs(`#main [data-row-id="c0000000-0000-4000-8000-000000000001"] [data-open]`);
    await until(`!document.querySelector('#item-detail').hidden && !!document.querySelector('#reply textarea[name="body"]')`, 'reopen ticket');
    assert.equal(await evaluate(`document.querySelector('#reply textarea[name="body"]').value`), '返信下書きの保持');

    // Close and reopen to keep the list clean before scrolling.
    await escape();
    await until(`document.querySelector('#item-detail').hidden`, 'close ticket');

    // Scrolling the list while the floating panel is open and closing it must not jump back.
    await evaluate(`document.querySelector('#main').scrollTop = 260`);
    const openingScroll = await evaluate(`document.querySelector('#main').scrollTop`);
    assert.ok(openingScroll > 100, `list scrolled: ${openingScroll}`);
    await clickJs(`#main [data-row-id="${extra[5]}"] [data-open]`);
    await until(`!document.querySelector('#item-detail').hidden && location.hash.includes('id=${extra[5]}')`, 'scroll detail open');
    await evaluate(`document.querySelector('#main').scrollTop = 900`);
    const scrolledTop = await evaluate(`document.querySelector('#main').scrollTop`);
    assert.ok(scrolledTop > openingScroll + 200, `scrolled further: ${scrolledTop}`);
    await escape();
    await until(`document.querySelector('#item-detail').hidden`, 'close after scroll');
    assert.equal(await evaluate(`document.querySelector('#main').scrollTop`), scrolledTop, 'list stays where it was scrolled');

    // Outside/other checks: checkbox cell is excluded and does not open a row.
    const noOpenExcluded = await evaluate(`(() => {
      const row = document.querySelector('#main [data-row-id="${extra[0]}"]');
      row.scrollIntoView({ block: 'center' });
      const cell = row.querySelector('td.bulk-cell');
      const rect = cell.getBoundingClientRect();
      return { x: rect.left + 3, y: rect.top + rect.height / 2 };
    })()`);
    await clickPoint(noOpenExcluded.x, noOpenExcluded.y);
    await sleep(80);
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), true, 'checkbox cell does not open');

    // data-dirty marker inside the panel triggers the shared dialog.
    await evaluate(`location.hash = '#settings?id=PROFILE'`);
    await until(`${settled} && !!document.querySelector('#profile-form')`, 'profile for data-dirty');
    await evaluate(`document.querySelector('#profile-form').setAttribute('data-dirty', '')`);
    await clickBlank();
    await waitDialog('未保存の変更があります', 'data-dirty confirm');
    await clickJs('#dialog [data-detail-confirm="continue"]');
    await until(`!document.querySelector('#dialog').open`, 'data-dirty continue');
    assert.equal(await evaluate(`location.hash`), '#settings?id=PROFILE');
    await clickBlank();
    await waitDialog('未保存の変更があります', 'close X confirm');
    await clickJs('#dialog [data-action="close"]');
    await until(`!document.querySelector('#dialog').open`, 'close X keeps editing');
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), false);
    await clickBlank();
    await waitDialog('未保存の変更があります', 'backdrop confirm');
    await clickPoint(4, 4);
    await until(`!document.querySelector('#dialog').open`, 'backdrop keeps editing');
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), false);
    assert.equal(await evaluate(`location.hash`), '#settings?id=PROFILE');

    // If another shared dialog is open, use native confirm without replacing its content.
    await typeInto('#profile-form [name="job_title"]', '別ダイアログ中の変更');
    await evaluate(`(() => {
      window.__realConfirm = window.confirm;
      window.confirm = (message) => { window.__nativeConfirm = message; return false; };
    })()`);
    await evaluate(`import('/core.js').then((core) => core.openDialog('別のダイアログ', '<p id="dialog-keep">内容を保つ</p>'))`);
    await until(`document.querySelector('#dialog').open && document.querySelector('#dialog-title')?.textContent === '別のダイアログ'`, 'other dialog open');
    await clickJs('#item-detail [data-action="close-detail"]');
    await until(`typeof window.__nativeConfirm === 'string'`, 'native confirm used');
    assert.match(await evaluate(`window.__nativeConfirm`), /未保存/);
    assert.equal(await evaluate(`document.querySelector('#dialog').open`), true);
    assert.equal(await evaluate(`document.querySelector('#dialog-title').textContent`), '別のダイアログ');
    assert.equal(await evaluate(`document.querySelector('#dialog-keep')?.textContent`), '内容を保つ');
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), false);
    await evaluate(`document.querySelector('#dialog').close(); window.confirm = window.__realConfirm`);
    await until(`!document.querySelector('#dialog').open`, 'other dialog closes');
    const profileInitial = await evaluate(`document.querySelector('#profile-form [name="job_title"]').defaultValue`);
    await evaluate(`(() => { const el = document.querySelector('#profile-form [name="job_title"]'); el.value = ${JSON.stringify(profileInitial)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);

    // English confirmation text arrives without being part of the initial dictionary.
    await evaluate(`document.querySelector('#profile-form').removeAttribute('data-dirty')`);
    await evaluate(`import('/ui.js').then((ui) => ui.loadLanguage('en'))`);
    await evaluate(`document.querySelector('#profile-form').setAttribute('data-dirty', '')`);
    await clickBlank();
    await waitDialog('You have unsaved changes', 'English confirm');
    const english = await dialogState();
    assert.deepEqual(english.buttons, ['Keep editing', 'Discard and close']);
    await clickJs('#dialog [data-detail-confirm="continue"]');
    await until(`!document.querySelector('#dialog').open`, 'English continue');
    await evaluate(`import('/ui.js').then((ui) => ui.loadLanguage('ja'))`);

    // 1000px: same margins, radius and width calculation as before.
    await evaluate(`document.querySelector('#profile-form').removeAttribute('data-dirty')`);
    await escape();
    await until(`document.querySelector('#item-detail').hidden`, 'close settings');
    await setViewport(1000);
    await evaluate(`location.hash = '#absences?id=new'`);
    await until(`${settled} && !!document.querySelector('#absence-form')`, '1000 detail');
    await until(`!document.querySelector('#item-detail').getAnimations().some((animation) => animation.playState === 'running')`, '1000 animation done');
    const width1000 = await evaluate(`(() => {
      const r = document.querySelector('#item-detail').getBoundingClientRect();
      return { width: Math.round(r.width), top: Math.round(r.top), right: Math.round(innerWidth - r.right), radius: getComputedStyle(document.querySelector('#item-detail')).borderRadius };
    })()`);
    assert.deepEqual(width1000, { width: 600, top: 8, right: 8, radius: '14px' });
    await escape();
    await until(`document.querySelector('#item-detail').hidden`, 'close at 1000');

    // Reduced motion disables the animation.
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await go('#tickets');
    await until(`${settled} && !!document.querySelector('#main [data-row-id]')`, 'tickets reduced');
    await clickJs(`#main [data-row-id="${rows[0]}"] [data-open]`);
    await until(`!document.querySelector('#item-detail').hidden`, 'reduced detail');
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('#item-detail')).animationName`), 'none');
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

    // 390px: full-screen detail with Back; outside clicks do not close it.
    await setViewport(390, 844);
    await until(`innerWidth === 390`, '390 viewport');
    await sleep(300);
    const phone = await evaluate(`(() => {
      const r = document.querySelector('#item-detail').getBoundingClientRect();
      return { workspace: getComputedStyle(document.querySelector('.workspace')).display,
        width: Math.round(r.width), back: document.querySelector('#item-detail .back').innerText.trim(),
        position: getComputedStyle(document.querySelector('#item-detail')).position };
    })()`);
    assert.equal(phone.workspace, 'none');
    assert.equal(phone.width, 390);
    assert.equal(phone.back, '戻る');
    const phoneHit = await evaluate(`(() => { const el = document.elementFromPoint(10, 200); return { tag: el?.tagName, cls: el?.className, html: el?.outerHTML?.slice(0, 200), hidden: document.querySelector('#item-detail').hidden }; })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 200 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 10, y: 200, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 10, y: 200, button: 'left', clickCount: 1 });
    await sleep(120);
    const afterPhone = await evaluate(`({ hidden: document.querySelector('#item-detail').hidden, hash: location.hash, dialog: document.querySelector('#dialog').open })`);
    assert.equal(afterPhone.hidden, false, `phone outside click does not close ${JSON.stringify({ phoneHit, afterPhone })}`);
    await clickSelector('#item-detail .back');
    await until(`document.querySelector('#item-detail').hidden && !!document.querySelector('#main [data-row-id]')`, 'phone back');
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    if (profile) {
      const { rm } = await import('node:fs/promises');
      await rm(profile, { recursive: true, force: true });
    }
  }
});

test('catalog designer outside click goes through requestClose without bypassing its unsaved prompt', {
  timeout: 180_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha');
  const admin = await s.login('admin');
  const created = await s.call('catalog-designer', admin, {
    itemId: 'outside-close', title: '外側クリック確認', summary: '詳細パネルの試験用です。', category: 'other',
    fulfillmentGroupId: 'helpdesk', fields: [{ key: 'note', label: '内容', type: 'text', required: false, maxLength: 120 }],
    workflow: { schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
      steps: [{ key: 'owner', title: '責任者', kind: 'fixed', approver_id: 'service-owner' }] },
  });
  assert.equal(created.status, 201);
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const profile = await mkdtemp(join(tmpdir(), 'surf-designer-panel-chrome-'));
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const evaluate = async (expression) => {
      const response = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
      return response.result?.value;
    };
    const until = async (expression, label) => {
      const deadline = Date.now() + TIMEOUT;
      while (Date.now() < deadline) {
        if (await evaluate(expression).catch(() => false)) return;
        await sleep(25);
      }
      throw new Error(`${label} timed out\n${await describePage(evaluate)}`);
    };
    const clickBlank = async () => {
      const point = await evaluate(`(() => {
        const panel = document.querySelector('#item-detail').getBoundingClientRect();
        const main = document.querySelector('#main').getBoundingClientRect();
        for (let x = main.left + 4; x < Math.min(main.right, panel.left) - 4; x += 12) {
          for (let y = main.top + 40; y < innerHeight - 40; y += 20) {
            const el = document.elementFromPoint(x, y);
            if (!el || el.closest('#item-detail')) continue;
            if (el.closest('a,button,input,select,textarea,label,summary,[role="button"],[data-open]')) continue;
            if (!el.closest('#main')) continue;
            return { x, y };
          }
        }
        const sidebar = document.querySelector('#sidebar').getBoundingClientRect();
        for (let y = sidebar.top + 20; y < sidebar.bottom - 20; y += 15) {
          const el = document.elementFromPoint(sidebar.left + 3, y);
          if (el && !el.closest('a,button,input,select,textarea,label,summary,[role="button"]')) return { x: sidebar.left + 3, y };
        }
        return null;
      })()`);
      assert.ok(point, 'blank point for designer');
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    };
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await evaluate(`fetch('/api/v1/local/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ persona: 'admin' }) }).then((response) => response.status)`);
    await cdp.send('Page.navigate', { url: `${s.origin}/?as=admin#workflows` });
    await until(`location.hash === '#workflows' && !document.querySelector('#main').hasAttribute('aria-busy') &&
      !!document.querySelector('[data-designer="open"][data-item-id="outside-close"]')`, 'workflows list');
    await evaluate(`document.querySelector('[data-designer="open"][data-item-id="outside-close"]').click()`);
    await until(`!!document.querySelector('.designer-editor') && location.hash.includes('id=outside-close')`, 'designer open');
    const original = await evaluate(`document.querySelector('[data-prop="title"]').value`);
    await evaluate(`(() => {
      const el = document.querySelector('[data-prop="title"]');
      el.value = '未保存の変更';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(`!document.querySelector('[data-designer-unsaved]').hidden`, 'designer dirty');
    await clickBlank();
    await until(`document.querySelector('#dialog').open &&
      document.querySelector('#dialog #dialog-title')?.textContent === '未保存の変更があります'`, 'designer prompt');
    await evaluate(`document.querySelector('#dialog [data-designer-choice="cancel"]').click()`);
    await until(`!document.querySelector('#dialog').open`, 'designer cancel');
    assert.equal(await evaluate(`location.hash`), '#workflows?id=outside-close');
    assert.equal(await evaluate(`document.querySelector('[data-prop="title"]').value`), '未保存の変更');
    await evaluate(`(() => {
      const el = document.querySelector('[data-prop="title"]');
      el.value = ${JSON.stringify(original)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(`document.querySelector('[data-designer-unsaved]').hidden`, 'designer clean again');
    await clickBlank();
    await until(`document.querySelector('#item-detail').hidden && location.hash === '#workflows'`, 'designer outside closes');
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    if (profile) {
      const { rm } = await import('node:fs/promises');
      await rm(profile, { recursive: true, force: true });
    }
  }
});

test('when the detail panel module cannot load, closing still asks confirm and keeps the input on cancel', {
  timeout: 180_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const profile = await mkdtemp(join(tmpdir(), 'surf-detail-fallback-chrome-'));
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const evaluate = async (expression) => {
      const response = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
      return response.result?.value;
    };
    const until = async (expression, label) => {
      const deadline = Date.now() + TIMEOUT;
      while (Date.now() < deadline) {
        if (await evaluate(expression).catch(() => false)) return;
        await sleep(25);
      }
      throw new Error(`${label} timed out\n${await describePage(evaluate)}`);
    };
    await cdp.send('Network.setBlockedURLs', { urls: ['*detail-panel.js*'] });
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await evaluate(`fetch('/api/v1/local/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ persona: 'admin' }) }).then((response) => response.status)`);
    await cdp.send('Page.navigate', { url: `${s.origin}/?as=admin#absences?id=new` });
    await until(`location.hash === '#absences?id=new' && !document.querySelector('#main').hasAttribute('aria-busy') &&
      !!document.querySelector('#absence-form [name="reason"]')`, 'absence form without module');
    await evaluate(`(() => {
      window.__confirms = [];
      window.confirm = (message) => { window.__confirms.push(message); return window.__confirmResult; };
      window.__confirmResult = false;
      const el = document.querySelector('#absence-form [name="reason"]');
      el.focus();
      el.value = 'モジュール失敗時';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await evaluate(`document.querySelector('#item-detail [data-action="close-detail"]').click()`);
    await until(`window.__confirms.length === 1`, 'fallback confirm on close');
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), false);
    assert.equal(await evaluate(`document.querySelector('#absence-form [name="reason"]').value`), 'モジュール失敗時');
    assert.equal(await evaluate(`location.hash`), '#absences?id=new');
    await evaluate(`location.hash = '#home'`);
    await until(`window.__confirms.length === 2`, 'fallback confirm on hash navigation');
    await sleep(80);
    assert.equal(await evaluate(`location.hash`), '#absences?id=new');
    assert.equal(await evaluate(`document.querySelector('#absence-form [name="reason"]').value`), 'モジュール失敗時');
    await evaluate(`window.__confirmResult = true; document.querySelector('#item-detail [data-action="close-detail"]').click()`);
    await until(`document.querySelector('#item-detail').hidden && location.hash === '#absences'`, 'fallback close accepts');
    assert.equal(await evaluate(`window.__confirms.length`), 3);
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    if (profile) {
      const { rm } = await import('node:fs/promises');
      await rm(profile, { recursive: true, force: true });
    }
  }
});

test('rich editor unreflected edits warn, while list search inputs do not', {
  timeout: 180_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha');
  const agent = await s.login('agent');
  const draftResponse = await s.call('desk/article-drafts', agent, {
    title: 'リッチ編集の確認', category: 'IT/確認', body: '本文です。', visibility: 'company',
  });
  const draft = (await draftResponse.json()).draft;
  assert.ok(draft?.id);
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const profile = await mkdtemp(join(tmpdir(), 'surf-rich-panel-chrome-'));
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const evaluate = async (expression) => {
      const response = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
      return response.result?.value;
    };
    const until = async (expression, label) => {
      const deadline = Date.now() + TIMEOUT;
      while (Date.now() < deadline) {
        if (await evaluate(expression).catch(() => false)) return;
        await sleep(25);
      }
      throw new Error(`${label} timed out\n${await describePage(evaluate)}`);
    };
    const clickBlank = async () => {
      const point = await evaluate(`(() => {
        const main = document.querySelector('#main').getBoundingClientRect();
        for (const [x, y] of [[main.left + 3, main.top + 180], [main.left + 3, main.bottom - 50], [8, 300]]) {
          const el = document.elementFromPoint(x, y);
          if (!el || el.closest('#item-detail') || el.closest('a,button,input,select,textarea,label,summary,[role="button"],[data-open]')) continue;
          return { x, y };
        }
        return null;
      })()`);
      assert.ok(point, 'blank point');
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    };
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await evaluate(`fetch('/api/v1/local/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ persona: 'agent' }) }).then((response) => response.status)`);
    await cdp.send('Page.navigate', { url: `${s.origin}/?as=agent#knowledge?mode=drafts&draft=${draft.id}` });
    await until(`!document.querySelector('#main').hasAttribute('aria-busy') && !!document.querySelector('#draft-save [data-action="rich-draft"]')`, 'draft panel');
    await evaluate(`document.querySelector('#draft-save [data-action="rich-draft"]').click()`);
    await until(`!!document.querySelector('.nobita-draft [data-nobita-editor]')?.shadowRoot`, 'rich editor');
    await evaluate(`(() => {
      const body = document.querySelector('.nobita-draft [data-nobita-editor]').shadowRoot.querySelector('[role="textbox"][aria-multiline="true"]');
      body.focus();
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        if (walker.currentNode.data === '本文です。') {
          window.getSelection().collapse(walker.currentNode, 0);
          return;
        }
      }
      throw new Error('draft text not found');
    })()`);
    await cdp.send('Input.insertText', { text: '未反映の編集' });
    await until(`document.querySelector('.nobita-draft').hasAttribute('data-dirty')`, 'rich editor dirty');
    await clickBlank();
    await until(`document.querySelector('#dialog').open && document.querySelector('#dialog-title')?.textContent === '未保存の変更があります'`, 'rich editor unsaved dialog');
    await evaluate(`document.querySelector('#dialog [data-detail-confirm="continue"]').click()`);
    await until(`!document.querySelector('#dialog').open`, 'rich editor continue');
    assert.equal(await evaluate(`document.querySelector('#draft-save textarea[name="body"]').value`), '本文です。');
    assert.equal(await evaluate(`!!document.querySelector('.nobita-draft')`), true);
    assert.equal(await evaluate(`(() => {
      const host = document.querySelector('.nobita-draft [data-nobita-editor]');
      const active = host?.shadowRoot?.activeElement ?? document.activeElement;
      return Boolean(active && (active.isContentEditable || active.getAttribute?.('role') === 'textbox'));
    })()`), true, 'focus returns to the rich editor');

    await clickBlank();
    await until(`document.querySelector('#dialog').open && document.querySelector('#dialog-title')?.textContent === '未保存の変更があります'`, 'rich editor discard dialog');
    await evaluate(`document.querySelector('#dialog [data-detail-confirm="discard"]').click()`);
    await until(`document.querySelector('#item-detail').hidden`, 'rich editor discard closes');

    // License seat search (type=search/filter form) closes without a prompt.
    await evaluate(`location.hash = '#licenses?id=d0000000-0000-4000-8000-000000000004'`);
    await until(`!document.querySelector('#main').hasAttribute('aria-busy') && !!document.querySelector('#license-seat-search input')`, 'license detail');
    await evaluate(`document.querySelector('#license-seat-search input').focus()`);
    await cdp.send('Input.insertText', { text: 'search text' });
    await clickBlank();
    await until(`document.querySelector('#item-detail').hidden`, 'search input closes cleanly');
    assert.equal(await evaluate(`document.querySelector('#dialog').open`), false);
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    if (profile) {
      const { rm } = await import('node:fs/promises');
      await rm(profile, { recursive: true, force: true });
    }
  }
});
