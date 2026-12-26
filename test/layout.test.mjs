// Layout by screen width (UI refinement G).
//
// Above 1100px the side navigation is full and the detail is a third column;
// from 721 to 1100px the navigation is a 60px icon rail and the detail is a
// sheet over the list; up to 720px there are bottom tabs, a menu drawer with
// the full navigation, and the detail replaces the list with "back". At every
// width no screen scrolls sideways, every menu (administration included) can
// be reached, and Esc or "back" puts focus on the row that was opened. 720px
// is what a 1440px window shows at 200% zoom.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';
import { navigation } from './company-helpers.mjs';

test('every width keeps all menus reachable, no sideways scroll and focus on the row', {
  timeout: 300_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async () => {
  let app;
  let dir;
  let profile;
  let chrome;
  let cdp;
  try {
    dir = await mkdtemp(join(tmpdir(), 'surf-layout-db-'));
    profile = await mkdtemp(join(tmpdir(), 'surf-layout-chrome-'));
    app = await start({ persist: dir });
    const origin = app.url.origin;
    ({ chrome, cdp } = await launchChrome(profile));
    // Headless pages otherwise lack window focus and may drop key events.
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });

    async function escape() {
      for (const type of ['rawKeyDown', 'keyUp']) {
        await cdp.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      }
    }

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
      const state = await evaluate(`({ hash: location.hash, detail: !document.querySelector('#item-detail').hidden,
        active: document.activeElement?.tagName + '.' + document.activeElement?.className,
        row: document.activeElement?.closest('[data-row-id]')?.dataset.rowId ?? null })`).catch(() => null);
      throw new Error(`${label} timed out: ${JSON.stringify(state)}\n${await describePage(evaluate)}`);
    }

    const { go, rerender } = navigation({ evaluate, until: (expression) => waitFor(expression, 'navigation') });
    const settled = `!document.querySelector('#main').hasAttribute('aria-busy')`;
    async function size(width, height = 900) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await waitFor(`innerWidth === ${width}`, `width ${width}`);
    }

    async function signIn(persona) {
      await evaluate(`fetch('/api/v1/local/login', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ persona: ${JSON.stringify(persona)} }) }).then((response) => response.status)`);
      await cdp.send('Page.navigate', { url: `${origin}/?as=${persona}#home` });
      await waitFor(`document.readyState === 'complete' && ${settled} && document.querySelectorAll('#nav a').length > 0`,
        `${persona} home`);
    }

    // Every navigation target, opened through the shell itself, must fit.
    async function sweep(label) {
      const pages = await evaluate(`[...document.querySelectorAll('#nav a')].map((link) => link.getAttribute('href')).concat('#settings')`);
      for (const hash of pages) {
        if (await evaluate('location.hash') !== hash) await go(hash);
        await waitFor(`location.hash === ${JSON.stringify(hash)} && ${settled}`, `${label} ${hash}`);
        await sleep(150);
        if (hash !== '#settings') {
          const selection = await evaluate(`document.querySelector('#nav a[aria-current="page"]')?.closest('details:not([open])') ?
            null : document.querySelector('#nav a[aria-current="page"]')?.hash`);
          assert.equal(selection,hash,label);
        }
        const over = await evaluate(`({ page: document.documentElement.scrollWidth - innerWidth,
          main: document.querySelector('#main').scrollWidth - document.querySelector('#main').clientWidth })`);
        assert.ok(over.page <= 0 && over.main <= 1, `${label} ${hash} scrolls sideways: ${JSON.stringify(over)}`);
        // Check actual distances so stacked margins, touching panels and
        // clipped rows cannot pass just because the page itself fits.
        const issues = await evaluate(`(() => {
          const errors = [];
          const gap = innerWidth <= 760 ? 12 : 16;
          for (const parent of document.querySelectorAll('#main, #workflow-designer-mount, #main .page-block')) {
            const children = [...parent.children].filter(el => el.getBoundingClientRect().height);
            for (let i = 1; i < children.length; i++) {
              const current = children[i], previous = children[i - 1];
              const distance = current.getBoundingClientRect().top - previous.getBoundingClientRect().bottom;
              if (Math.abs(distance - gap) > 1) errors.push([previous.className, current.className, distance]);
            }
          }
          for (const row of document.querySelectorAll('#main .operation-info, #main .ticket-views')) {
            if (row.scrollWidth > row.clientWidth + 1 || row.clientHeight < 20) errors.push(row.className);
          }
          return errors;
        })()`);
        assert.deepEqual(issues, [], `${label} ${hash} section spacing or clipped content: ${JSON.stringify(issues)}`);
      }
      return pages;
    }

    // Open each parent through its control before checking its children.
    async function reachable(label, phone) {
      if (phone) {
        // A route that just rendered may still move focus to #main.
        await sleep(500);
        await evaluate(`document.querySelector('#tabbar [data-action="menu"]').click()`);
        await waitFor(`document.querySelector('#shell').classList.contains('menu-open') &&
          document.activeElement === document.querySelector('#nav a')`, `${label} menu`);
        await sleep(400); // the drawer slides in
      }
      const hidden = await evaluate(`[...document.querySelectorAll('#nav summary, #nav a')].filter((link) => {
        const group = link.closest('details');
        if (group && !group.open && link.matches('a')) return true;
        link.scrollIntoView({ block: 'nearest' });
        const box = link.getBoundingClientRect();
        const style = getComputedStyle(document.querySelector('#sidebar'));
        if (link.matches('summary') && !group.open) link.click();
        return style.visibility === 'hidden' || box.width < 20 || box.height < 20 || box.left < 0 || box.right > innerWidth + 1 ||
          box.top < 0 || box.bottom > innerHeight + 1 || !link.textContent.trim();
      }).map((link) => link.title)`);
      assert.deepEqual(hidden, [], `${label} unreachable menus`);
      if (phone) {
        await escape();
        await waitFor(`!document.querySelector('#shell').classList.contains('menu-open') &&
          document.activeElement?.dataset.action === 'menu'`, `${label} menu closes to its button`);
      }
    }

    // Open the third ticket row, then leave by Esc or by the back button.
    async function focusReturns(label, how) {
      if (await evaluate('location.hash') !== '#tickets') await go('#tickets');
      await waitFor(`location.hash === '#tickets' && ${settled} && document.querySelectorAll('#main [data-open]').length > 2`, `${label} list`);
      const id = await evaluate(`(() => { const link = document.querySelectorAll('#main [data-open]')[2]; link.click(); return link.dataset.open; })()`);
      await waitFor(`!document.querySelector('#item-detail').hidden && document.querySelector('#item-detail h2')`, `${label} detail`);
      const layout = await evaluate(`({ position: getComputedStyle(document.querySelector('#item-detail')).position,
        list: getComputedStyle(document.querySelector('.workspace')).display,
        back: document.querySelector('#item-detail .back').innerText.trim() })`);
      if (how === 'escape') {
        await escape();
      } else {
        await evaluate(`document.querySelector('#item-detail .back').click()`);
      }
      await waitFor(`document.querySelector('#item-detail').hidden &&
        document.activeElement?.closest('[data-row-id]')?.dataset.rowId === ${JSON.stringify(id)}`, `${label} ${how} focus`);
      return layout;
    }

    await cdp.send('Page.navigate', { url: origin });
    await waitFor(`document.readyState === 'complete'`, 'first page');
    await signIn('admin');
    // The staff home's counts band arrives after the page, from the same
    // GET /tickets/views the ticket list tabs use.
    await waitFor(`[...document.querySelectorAll('#main .today-band [data-view-count]')].every((slot) => /^\\d+$/.test(slot.textContent))`, 'home counts');
    const band = await evaluate(`Object.fromEntries([...document.querySelectorAll('#main .today-band [data-view-count]')].map((slot) => [slot.dataset.viewCount, Number(slot.textContent)]))`);
    const views = await evaluate(`fetch('/api/v1/tickets/views?groupId=' + encodeURIComponent(document.querySelector('#main .today-band').dataset.group)).then((response) => response.json()).then((data) => data.views)`);
    for (const [key, value] of Object.entries(band)) assert.equal(value, views[key], key);

    const hierarchy = () => evaluate(`[...document.querySelectorAll('#nav > a, #nav > details')].map(row=>
      row.hash || [...row.querySelectorAll('a')].map(link=>link.hash))`);
    const primary = ['#home','#inbox','#tickets','#requests','#knowledge','#reports'];
    const tickets = ['#templates','#schedules','#absences','#sla'];
    const assets = ['#assets','#licenses'], changes = ['#changes','#outages'];
    const audit = ['#audit','#governance'];
    await size(1280,768);
    assert.deepEqual(await hierarchy(),[...primary,tickets,['#catalog','#workflows','#fulfillment'],assets,changes,
      ['#automation','#integrations'],['#users','#groups','#departments'],audit]);
    assert.equal(await evaluate(`document.querySelector('#nav details[open]')===null &&
      document.querySelector('#nav').scrollHeight<=document.querySelector('#nav').clientHeight`),true);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('#tabbar a')].map(a=>a.hash)`),primary.slice(0,4));

    // Keyboard selection opens only the requested branch. Direct links to a
    // child must open the same branch on the next render.
    await size(850);
    await evaluate(`document.querySelector('#nav summary').focus()`);
    for (const type of ['keyDown','keyUp']) {
      await cdp.send('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',text:type==='keyDown'?'\r':'',windowsVirtualKeyCode:13});
    }
    await waitFor(`document.querySelector('#nav details[open] a')?.hash==='#templates'`,'open ticket operations');
    assert.ok(await evaluate(`(() => {
      const label = document.querySelector('#nav summary span').getBoundingClientRect();
      return label.width > 40 && !!document.elementFromPoint(label.right - 4, label.top + label.height / 2)?.closest('#nav summary');
    })()`), 'expanded labels are visible above the workspace');
    await evaluate(`document.querySelector('#nav details:has([href="#assets"]) summary').click()`);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('#nav details[open]')].map(d=>d.querySelector('a').hash)`),['#assets']);
    await rerender(() => evaluate(`document.querySelector('#nav a[href="#licenses"]').click()`));
    await waitFor(`document.querySelector('#nav details[open] [aria-current]')?.hash==='#licenses' && ${settled}`,'select license');
    await size(375);
    await evaluate(`document.querySelector('#tabbar [data-action=menu]').click()`);
    await waitFor(`document.activeElement?.hash==='#licenses'`,'drawer focuses current child');
    await evaluate(`document.querySelector('#nav details:has([href="#audit"]) summary').click()`);
    await rerender(() => evaluate(`document.querySelector('#nav details[open] [href="#audit"]').click()`));
    await waitFor(`!document.querySelector('.menu-open') && location.hash==='#audit' && ${settled}`,'drawer selection');

    for (const width of [1440, 1024, 768, 720, 375]) {
      const phone = width <= 720;
      await size(width, width === 720 ? 450 : 900);
      const pages = await sweep(`ja ${width}`);
      assert.ok(pages.includes('#audit') && pages.includes('#users'), 'administration menus are listed');
      await reachable(`ja ${width}`, phone);
      const rail = await evaluate(`({ side: document.querySelector('#sidebar').getBoundingClientRect().width,
        tabs: getComputedStyle(document.querySelector('#tabbar')).display })`);
      if (width === 1440) assert.ok(rail.side > 150 && rail.tabs === 'none', JSON.stringify(rail));
      if (width === 1024 || width === 768) assert.ok(rail.side === 60 && rail.tabs === 'none', JSON.stringify(rail));
      if (phone) assert.equal(rail.tabs, 'flex');
      const layout = await focusReturns(`${width}`, width % 2 ? 'back' : 'escape');
      if (width === 1024 || width === 768) assert.equal(layout.position, 'fixed', 'detail is a sheet');
      if (phone) {
        assert.equal(layout.list, 'none', 'detail replaces the list');
        assert.equal(layout.back, '戻る');
        await focusReturns(`${width} escape`, 'escape');
      }
    }

    await evaluate(`import('/ui.js').then((ui) => ui.loadLanguage('en'))`);
    await evaluate(`document.documentElement.dataset.theme = 'dark'`);
    await size(1280,768);
    await go('#home');
    await waitFor(`document.querySelector('#nav a')?.title==='Home' && ${settled}`,'English navigation');
    assert.equal(await evaluate(`document.querySelector('#nav').scrollHeight<=document.querySelector('#nav').clientHeight`),true);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('#nav a,#nav summary')]
      .filter(el=>/[ぁ-んァ-ヶ一-龯]/.test(el.title)).map(el=>el.title)`),[]);
    for (const width of [1101, 1024, 375]) {
      await size(width);
      await sweep(`en dark ${width}`);
      await reachable(`en dark ${width}`, width <= 720);
    }
    assert.equal(await evaluate(`document.querySelector('#item-detail .back')?.innerText ?? 'Back'`), 'Back');

    await evaluate(`import('/ui.js').then((ui) => ui.loadLanguage('ja'))`);
    await signIn('requester');
    await size(375);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('#tabbar > *')].map((item) => item.getAttribute('href') ?? item.dataset.action)`),
      ['#home', '#catalog', '#knowledge', 'menu']);
    assert.deepEqual(await hierarchy(),['#home','#catalog','#knowledge']);
    await sweep('requester 375');
    await reachable('requester 375', true);
    await size(1280);
    await signIn('agent');
    const agentMenu=[...primary,tickets,'#catalog',assets,changes];
    assert.deepEqual(await hierarchy(),[...agentMenu,'#governance']);
    await signIn('admin');
    const grant = await evaluate(`fetch('/api/v1/governance/auditors',{method:'POST',
      headers:{'content-type':'application/json','idempotency-key':crypto.randomUUID()},
      body:JSON.stringify({userId:'agent',reason:'Navigation test',logFrom:'2000-01-01T00:00:00.000Z',
        logTo:'2999-01-01T00:00:00.000Z'})}).then(r=>r.status)`);
    assert.equal(grant,201);
    await signIn('agent');
    assert.deepEqual(await hierarchy(),[...agentMenu,audit]);
  } finally {
    await cdp?.close();
    await stopChrome(chrome);
    await app?.mf.dispose();
    if (profile) await rm(profile, { recursive: true, force: true });
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});
