// UX-6D: inbox, knowledge and reply templates share the ticket list's one-row
// search/conditions bar. Real Chrome checks layout, search/Enter, conditions,
// requesters, English, dark mode, keyboard focus and unsaved guards.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ok, site } from './company-helpers.mjs';
import { TIMEOUT, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

function browserHelpers(cdp) {
  const evaluate = async (expression) => {
    const response = await cdp.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, userGesture: true,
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
        if (await evaluate(expression)) return;
      } catch (error) { last = error; }
      await sleep(25);
    }
    const state = await evaluate(`({ hash: location.hash,
      busy: document.querySelector('#main')?.getAttribute('aria-busy') ?? null,
      text: document.querySelector('#main')?.innerText?.slice(0, 400) ?? '' })`).catch(() => null);
    throw new Error(`${label} timed out${last ? `: ${last.message}` : ''} ${JSON.stringify(state)}\n${await describePage(evaluate)}`);
  };
  const setViewport = async (width, height = 900) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await until(`innerWidth === ${width} && innerHeight === ${height}`, `viewport ${width}x${height}`);
    await evaluate(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
  };
  const login = (persona) => evaluate(`fetch('/api/v1/local/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ persona: ${JSON.stringify(persona)} })
  }).then((response) => response.status)`);
  const click = (selector) => evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return false;
    element.click();
    return true;
  })()`);
  const setInput = (selector, value) => evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return false;
    element.focus();
    element.value = ${JSON.stringify(value)};
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return element.value;
  })()`);
  const setSelect = (selector, value) => evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return false;
    element.value = ${JSON.stringify(value)};
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return element.value;
  })()`);
  const press = async (key, { code, vk, modifiers = 0 } = {}) => {
    const keyCode = vk ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
    const eventCode = code ?? (key.length === 1 ? 'Key' + key.toUpperCase() : key);
    await cdp.send('Input.dispatchKeyEvent', {
      type: key === 'Enter' ? 'keyDown' : 'rawKeyDown',
      key, code: eventCode, windowsVirtualKeyCode: keyCode, modifiers,
      text: key === 'Enter' ? '\r' : undefined,
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key, code: eventCode, windowsVirtualKeyCode: keyCode, modifiers,
    });
  };
  const measure = (selectors = []) => evaluate(`(() => {
    const selectors = ${JSON.stringify(selectors)};
    const box = (element) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        width: rect.width, height: rect.height, cx: (rect.left + rect.right) / 2, cy: (rect.top + rect.bottom) / 2 };
    };
    const elements = {};
    const overflow = {};
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      elements[selector] = box(element);
      overflow[selector] = element ? element.scrollWidth - element.clientWidth : null;
    }
    const main = document.querySelector('#main');
    const heading = document.querySelector('.template-heading');
    const style = heading ? getComputedStyle(heading) : null;
    return {
      innerWidth, innerHeight,
      docOverflow: document.documentElement.scrollWidth - innerWidth,
      mainOverflow: main ? main.scrollWidth - main.clientWidth : null,
      headingInnerWidth: heading ? heading.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) : null,
      elements, overflow,
    };
  })()`);
  const params = (key) => evaluate(`new URLSearchParams(location.hash.split('?')[1] ?? '').get(${JSON.stringify(key)})`);
  const buttonInfo = (selector) => evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return {
      tag: element.tagName, type: element.getAttribute('type'),
      ariaLabel: element.getAttribute('aria-label'), title: element.getAttribute('title'),
      text: element.innerText.trim(), width: rect.width, height: rect.height,
      tabIndex: element.tabIndex,
    };
  })()`);
  const beforeUnloadPrevented = () => evaluate(`(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })()`);
  return { evaluate, until, setViewport, login, click, setInput, setSelect, press, measure, params, buttonInfo, beforeUnloadPrevented };
}

function sameRow(first, second) {
  assert.ok(first && second, 'both boxes exist');
  return first.top < second.bottom - 1 && second.top < first.bottom - 1;
}

function stacked(first, second) {
  assert.ok(first && second, 'both boxes exist');
  return first.bottom <= second.top + 1;
}

function assertNoOverflow(measure, selectors, label) {
  assert.ok(measure.docOverflow <= 0, `${label}: document overflow ${measure.docOverflow}`);
  assert.ok(measure.mainOverflow <= 1, `${label}: main overflow ${measure.mainOverflow}`);
  for (const selector of selectors) {
    assert.ok(measure.overflow[selector] !== null, `${label}: missing ${selector}`);
    assert.ok(measure.overflow[selector] <= 1, `${label}: ${selector} overflow ${measure.overflow[selector]}`);
  }
}

function rgbContrast(foreground, background) {
  const parse = (value) => {
    const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(value);
    assert.ok(match, `expected rgb colour, got ${value}`);
    return [Number(match[1]), Number(match[2]), Number(match[3])].map((channel) => {
      const normalized = channel / 255;
      return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
  };
  const first = parse(foreground);
  const second = parse(background);
  const one = 0.2126 * first[0] + 0.7152 * first[1] + 0.0722 * first[2];
  const two = 0.2126 * second[0] + 0.7152 * second[1] + 0.0722 * second[2];
  return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
}

test('list bars: inbox, knowledge and reply templates share the ticket list row', {
  timeout: 300_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  const adminCookie = await s.login('admin');
  const agentCookie = await s.login('agent');
  const globalTemplate = await ok(await s.call('reply-templates', adminCookie, {
    scope: 'global', title: '検索用 全体 Alpha', body: 'Alpha の本文です。',
  }));
  const personalTemplate = await ok(await s.call('reply-templates', agentCookie, {
    scope: 'personal', title: '検索用 個人 Beta', body: 'Beta の本文です。',
  }));
  const draft = await ok(await s.call('desk/article-drafts', agentCookie, {
    title: '詳細確認の下書き', category: 'IT/テスト', body: '未保存確認の試験本文です。', visibility: 'company',
  }));

  const profile = await mkdtemp(join(tmpdir(), 'surf-list-bars-'));
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const {
      evaluate, until, setViewport, login, click, setInput, setSelect, press, measure,
      params, buttonInfo, beforeUnloadPrevented,
    } = browserHelpers(cdp);

    const goto = async (persona, hash, ready, label) => {
      await login(persona);
      await cdp.send('Page.navigate', { url: `${s.origin}/?as=${persona}&screen=${encodeURIComponent(label)}#${hash}` });
      await until(`document.readyState === 'complete' && location.hash === '#${hash}'
        && !document.querySelector('#main').hasAttribute('aria-busy') && (${ready})`, label);
    };

    await cdp.send('Page.navigate', { url: s.origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await setViewport(1440, 900);
    await goto('admin', 'knowledge', `!!document.querySelector('#kb-filters') && !!document.querySelector('.ticket-list-bar')`, 'knowledge start');

    // Knowledge: shared search, conditions popover and card contents.
    const knowledgeStructure = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const bar = main.querySelector('.ticket-list-bar');
      const card = main.querySelector('section.card');
      const form = main.querySelector('#kb-filters');
      const pop = document.querySelector('#kb-conditions');
      const ids = [...main.querySelectorAll('[id]')].map((element) => element.id);
      const listHost = card.querySelector('[data-knowledge-list]');
      const opacity = (element) => {
        let value = 1;
        for (let node = element; node; node = node.parentElement) value *= Number(getComputedStyle(node).opacity);
        return value;
      };
      const listStyle = getComputedStyle(listHost);
      const tabs = [...main.querySelectorAll('.ticket-views a')].map((link) => ({
        text: link.innerText.trim(), current: link.getAttribute('aria-current') === 'page',
        href: link.getAttribute('href'), cls: link.closest('nav').className,
        navLabel: link.closest('nav').getAttribute('aria-label'),
      }));
      return {
        inBar: bar?.contains(form),
        inCard: Boolean(card?.querySelector('#kb-filters')),
        cardChildren: [...card.children].map((child) => child.matches('[data-knowledge-list]')),
        hostOverflow: listStyle.overflow,
        hostRadius: listStyle.borderRadius,
        cardRadius: getComputedStyle(card).borderRadius,
        rowOpacity: opacity(main.querySelector('[data-knowledge-list] .article-links a strong')),
        tabs,
        inputPlaceholder: form.querySelector('input[name="q"]').getAttribute('placeholder'),
        inputLabel: form.querySelector('input[name="q"]').getAttribute('aria-label'),
        categoryPlaceholder: pop.querySelector('input[name="category"]').getAttribute('placeholder'),
        categoryLabel: pop.querySelector('label').innerText.trim(),
        actions: [...pop.querySelectorAll('.condition-actions button')].map((button) => button.innerText.trim()),
        formRole: form.getAttribute('role'),
        formLabel: form.getAttribute('aria-label'),
        formClass: form.className,
        duplicateIds: ids.filter((id, index) => ids.indexOf(id) !== index),
      };
    })()`);
    assert.equal(knowledgeStructure.inBar, true);
    assert.equal(knowledgeStructure.inCard, false);
    assert.deepEqual(knowledgeStructure.cardChildren, [true]);
    assert.equal(knowledgeStructure.hostOverflow, 'clip');
    assert.equal(knowledgeStructure.hostRadius, knowledgeStructure.cardRadius);
    assert.equal(knowledgeStructure.rowOpacity, 1);
    assert.deepEqual(knowledgeStructure.tabs.map((tab) => tab.text), ['公開記事', '記事管理', '下書き', 'レビュー待ち', '社内規程']);
    assert.equal(knowledgeStructure.tabs.filter((tab) => tab.current).length, 1);
    assert.equal(knowledgeStructure.tabs[0].current, true);
    assert.equal(knowledgeStructure.tabs[0].cls, 'ticket-views');
    assert.equal(knowledgeStructure.tabs[0].navLabel, 'ナレッジ');
    assert.equal(knowledgeStructure.inputPlaceholder, '記事を検索');
    assert.equal(knowledgeStructure.inputLabel, '記事を検索');
    assert.equal(knowledgeStructure.categoryPlaceholder, '例：IT/ネットワーク');
    assert.equal(knowledgeStructure.categoryLabel, 'カテゴリ');
    assert.deepEqual(knowledgeStructure.actions, ['閉じる', '適用']);
    assert.equal(knowledgeStructure.formRole, 'search');
    assert.equal(knowledgeStructure.formLabel, '検索');
    assert.match(knowledgeStructure.formClass, /\bfilters\b/);
    assert.match(knowledgeStructure.formClass, /\bticket-filters\b/);
    assert.deepEqual(knowledgeStructure.duplicateIds, []);

    const knowledgeSubmit = await buttonInfo('#kb-filters .search-submit');
    assert.equal(knowledgeSubmit.type, 'submit');
    assert.equal(knowledgeSubmit.ariaLabel, '検索');
    assert.equal(knowledgeSubmit.title, '検索');
    assert.equal(knowledgeSubmit.text, '');
    assert.ok(knowledgeSubmit.width >= 32 && knowledgeSubmit.height >= 32);
    assert.ok(knowledgeSubmit.tabIndex >= 0);

    for (const width of [1440, 1101, 1000, 768, 390, 320]) {
      await setViewport(width, width <= 720 ? 844 : 900);
      const geometry = await measure(['#main', '.ticket-list-bar', '.ticket-list-row', '.ticket-views', '#kb-filters', '#kb-filters .search-field', '#kb-filters .condition-toggle']);
      assertNoOverflow(geometry, ['#main', '.ticket-list-bar', '.ticket-list-row', '.ticket-views', '#kb-filters', '#kb-filters .search-field'], `knowledge ${width}`);
      const views = geometry.elements['.ticket-views'];
      const form = geometry.elements['#kb-filters'];
      const search = geometry.elements['#kb-filters .search-field'];
      const toggle = geometry.elements['#kb-filters .condition-toggle'];
      if (width >= 1000) {
        assert.ok(sameRow(views, form), `knowledge ${width}: tabs and search share a row`);
        assert.ok(views.right <= form.left + 1, `knowledge ${width}: tabs precede search`);
      } else {
        assert.ok(stacked(views, form), `knowledge ${width}: tabs above search`);
      }
      assert.ok(sameRow(search, toggle), `knowledge ${width}: search and conditions share a row`);
      assert.ok(search.right <= toggle.left + 1, `knowledge ${width}: search precedes conditions`);
      assert.ok(search.width > 80, `knowledge ${width}: search has usable width`);
    }
    await setViewport(1440, 900);

    // Search by button keeps the tab; Enter adds a query while keeping the category.
    await setInput('#kb-filters input[name="q"]', 'VPN');
    await click('#kb-filters .search-submit');
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('q') === 'VPN' && !document.querySelector('#main').hasAttribute('aria-busy')
        && document.querySelector('#kb-filters input[name="q"]')?.value === 'VPN'
        && document.querySelector('#main [data-knowledge-list]')?.innerText.includes('VPN')
        && document.querySelector('.ticket-views a[aria-current="page"]')?.innerText.includes('公開記事')
        && new URLSearchParams(document.querySelector('.ticket-views a[href*="mode=drafts"]')?.hash.split('?')[1] ?? '').get('q') === 'VPN'; })()`, 'knowledge search button');

    await click('#kb-filters .condition-toggle');
    await until(`!!document.querySelector('#kb-conditions:popover-open')`, 'knowledge conditions open');
    await setInput('#kb-conditions input[name="category"]', 'IT/ネットワーク');
    await click('#kb-conditions .condition-actions .button.primary');
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('q') === 'VPN' && p.get('category') === 'IT/ネットワーク'
        && !document.querySelector('#main').hasAttribute('aria-busy')
        && !!document.querySelector('#main .condition-chips')
        && document.querySelector('#main .condition-chip')?.innerText.includes('カテゴリ: IT/ネットワーク')
        && document.querySelector('#kb-filters .condition-toggle .view-count')?.textContent === '1'
        && document.querySelector('#kb-filters input[name="q"]')?.value === 'VPN'; })()`, 'knowledge category apply');

    await setInput('#kb-filters input[name="q"]', 'VPN に');
    await press('Enter', { code: 'Enter', vk: 13 });
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('q') === 'VPN に' && p.get('category') === 'IT/ネットワーク'
        && !document.querySelector('#main').hasAttribute('aria-busy')
        && document.querySelector('#kb-filters input[name="q"]')?.value === 'VPN に'
        && document.querySelector('#main .condition-chip')?.innerText.includes('カテゴリ: IT/ネットワーク')
        && document.querySelector('#kb-filters input[name="category"]')?.value === 'IT/ネットワーク'
        && new URLSearchParams(document.querySelector('.ticket-views a[href*="mode=drafts"]')?.hash.split('?')[1] ?? '').get('q') === 'VPN に'; })()`, 'knowledge Enter keeps category');

    // Changing the tab keeps the search and category; removing the chip or clearing all keeps query and mode.
    await click('.ticket-views a[href*="mode=drafts"]');
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('mode') === 'drafts' && p.get('q') === 'VPN に' && p.get('category') === 'IT/ネットワーク'
        && !document.querySelector('#main').hasAttribute('aria-busy')
        && document.querySelector('.ticket-views a[aria-current="page"]')?.innerText.includes('下書き')
        && !!document.querySelector('#main .condition-chip'); })()`, 'knowledge tab keeps search');
    await click('#main .condition-chip');
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('mode') === 'drafts' && p.get('q') === 'VPN に' && !p.has('category')
        && !document.querySelector('#main').hasAttribute('aria-busy')
        && !document.querySelector('#main .condition-chips')
        && !document.querySelector('#kb-filters .condition-toggle .view-count')
        && document.querySelector('#kb-filters input[name="category"]')?.value === ''
        && document.querySelector('.ticket-views a[aria-current="page"]')?.innerText.includes('下書き'); })()`, 'knowledge chip remove');

    await click('#kb-filters .condition-toggle');
    await until(`!!document.querySelector('#kb-conditions:popover-open')`, 'knowledge conditions reopen');
    await setInput('#kb-conditions input[name="category"]', 'IT/アカウント');
    await click('#kb-conditions .condition-actions .button.primary');
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('mode') === 'drafts' && p.get('q') === 'VPN に' && p.get('category') === 'IT/アカウント'
        && !!document.querySelector('#main .condition-reset'); })()`, 'knowledge second category');
    await click('#main .condition-reset');
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('mode') === 'drafts' && p.get('q') === 'VPN に' && !p.has('category')
        && !document.querySelector('#main').hasAttribute('aria-busy')
        && !document.querySelector('#main .condition-chips')
        && document.querySelector('.ticket-views a[aria-current="page"]')?.innerText.includes('下書き'); })()`, 'knowledge clear all conditions');

    await click('.ticket-views a[href^="#knowledge"]:not([href*="mode="])');
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return !p.has('mode') && p.get('q') === 'VPN に' && !p.has('category')
        && !document.querySelector('#main').hasAttribute('aria-busy')
        && document.querySelector('.ticket-views a[aria-current="page"]')?.innerText.includes('公開記事'); })()`, 'knowledge back to published');

    // IME composition Enter does not submit the form.
    const hashBeforeComposition = await evaluate('location.hash');
    await evaluate(`(() => {
      const input = document.querySelector('#kb-filters input[name="q"]');
      input.focus();
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    })()`);
    await evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    assert.equal(await evaluate('location.hash'), hashBeforeComposition);

    // Keyboard focus: Shift+Tab reaches the search button, Tab continues to conditions.
    await evaluate(`document.querySelector('#kb-filters input[name="q"]').focus()`);
    await press('Tab', { code: 'Tab', vk: 9, modifiers: 8 });
    await until(`document.activeElement === document.querySelector('#kb-filters .search-submit')`, 'knowledge focus search button');
    let focusRing = await evaluate(`(() => { const style = getComputedStyle(document.activeElement);
      return { style: style.outlineStyle, width: parseFloat(style.outlineWidth), color: style.outlineColor }; })()`);
    assert.ok(['solid', 'auto'].includes(focusRing.style), `search button focus outline ${JSON.stringify(focusRing)}`);
    assert.ok(focusRing.width >= 2, `search button focus width ${JSON.stringify(focusRing)}`);
    await press('Tab', { code: 'Tab', vk: 9 });
    await until(`document.activeElement === document.querySelector('#kb-filters input[name="q"]')`, 'knowledge focus search input');
    await press('Tab', { code: 'Tab', vk: 9 });
    await until(`document.activeElement === document.querySelector('#kb-filters .condition-toggle')`, 'knowledge focus conditions');
    focusRing = await evaluate(`(() => { const style = getComputedStyle(document.activeElement);
      return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) }; })()`);
    assert.ok(['solid', 'auto'].includes(focusRing.style), `conditions focus outline ${JSON.stringify(focusRing)}`);
    assert.ok(focusRing.width >= 2, `conditions focus width ${JSON.stringify(focusRing)}`);

    // Unused reply-template card remains a plain card heading with no search inside.
    await goto('admin', 'templates', `!!document.querySelector('#template-filter')`, 'admin templates');
    const staleCard = await evaluate(`(() => {
      const cards = [...document.querySelectorAll('#main section.card.list')];
      const card = cards.find((entry) => entry.querySelector('.card-heading h2')?.innerText.includes('90日間使われていない定型返信'));
      if (!card) return null;
      const heading = card.querySelector('.card-heading');
      return {
        headingClass: heading.className,
        hasSearch: Boolean(heading.querySelector('form, #template-filter, .search-field')),
        title: heading.querySelector('h2').innerText.trim(),
      };
    })()`);
    assert.ok(staleCard, 'unused template card exists');
    assert.equal(staleCard.headingClass, 'card-heading');
    assert.equal(staleCard.hasSearch, false);
    assert.equal(staleCard.title, '90日間使われていない定型返信');

    // Inbox: counts stay, tabs and search share a row; searching keeps tab and resets page.
    await goto('agent', 'inbox?filter=unread&page=2', `!!document.querySelector('#filters')`, 'inbox page 2');
    const inboxStructure = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const form = main.querySelector('#filters');
      const bar = main.querySelector('.ticket-list-bar');
      const card = main.querySelector('.approval-list');
      const ids = [...main.querySelectorAll('[id]')].map((element) => element.id);
      const opacity = (element) => {
        let value = 1;
        for (let node = element; node; node = node.parentElement) value *= Number(getComputedStyle(node).opacity);
        return value;
      };
      return {
        metrics: main.querySelectorAll('.metrics .metric').length,
        inBar: bar?.contains(form),
        inCard: Boolean(form.closest('.card')),
        cardOverflow: getComputedStyle(card).overflow,
        cardRadius: getComputedStyle(card).borderRadius,
        hasRow: Boolean(card.querySelector('.inbox-row .operation-info small')),
        rowOpacity: opacity(card.querySelector('.inbox-row .operation-info small')),
        formClass: form.className,
        hiddenFilter: form.querySelector('input[name="filter"]')?.value,
        inputPlaceholder: form.querySelector('input[name="q"]')?.getAttribute('placeholder'),
        inputLabel: form.querySelector('input[name="q"]')?.getAttribute('aria-label'),
        submitText: form.querySelector('.search-submit')?.innerText.trim(),
        noFilterLabel: form.querySelectorAll('label').length === 0,
        noCondition: !form.querySelector('.condition-toggle'),
        tabs: [...main.querySelectorAll('.ticket-views a')].map((link) => link.innerText.trim()),
        tabNavLabel: main.querySelector('.ticket-views')?.getAttribute('aria-label'),
        activeTab: main.querySelector('.ticket-views a[aria-current="page"]')?.innerText.trim(),
        text: main.innerText.includes('絞り込む'),
        duplicateIds: ids.filter((id, index) => ids.indexOf(id) !== index),
      };
    })()`);
    assert.equal(inboxStructure.metrics, 4);
    assert.equal(inboxStructure.inBar, true);
    assert.equal(inboxStructure.inCard, false);
    assert.equal(inboxStructure.cardOverflow, 'hidden');
    assert.notEqual(inboxStructure.cardRadius, '0px');
    assert.equal(inboxStructure.hasRow, true);
    assert.equal(inboxStructure.rowOpacity, 1);
    assert.match(inboxStructure.formClass, /\bfilters\b/);
    assert.match(inboxStructure.formClass, /\bticket-filters\b/);
    assert.equal(inboxStructure.hiddenFilter, 'unread');
    assert.equal(inboxStructure.inputPlaceholder, '件名・番号で検索');
    assert.equal(inboxStructure.inputLabel, '件名・番号で検索');
    assert.equal(inboxStructure.submitText, '');
    assert.equal(inboxStructure.noFilterLabel, true);
    assert.equal(inboxStructure.noCondition, true);
    assert.deepEqual(inboxStructure.tabs, ['すべて', '新着', '対応待ち', '期限あり']);
    assert.equal(inboxStructure.tabNavLabel, '受信箱の表示');
    assert.equal(inboxStructure.activeTab, '新着');
    assert.equal(inboxStructure.text, false);
    assert.deepEqual(inboxStructure.duplicateIds, []);
    const inboxSubmit = await buttonInfo('#filters .search-submit');
    assert.equal(inboxSubmit.type, 'submit');
    assert.equal(inboxSubmit.ariaLabel, '検索');
    assert.ok(inboxSubmit.width >= 32 && inboxSubmit.height >= 32);

    await setInput('#filters input[name="q"]', 'VPN');
    await click('#filters .search-submit');
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('filter') === 'unread' && p.get('q') === 'VPN' && !p.has('page')
        && !document.querySelector('#main').hasAttribute('aria-busy')
        && document.querySelector('#filters input[name="q"]')?.value === 'VPN'
        && document.querySelector('.ticket-views a[aria-current="page"]')?.innerText.includes('新着')
        && new URLSearchParams(document.querySelector('.ticket-views a[href*="filter=action"]')?.hash.split('?')[1] ?? '').get('q') === 'VPN'; })()`, 'inbox search button keeps tab and resets page');
    await click('.ticket-views a[href*="filter=action"]');
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('filter') === 'action' && p.get('q') === 'VPN'
        && !document.querySelector('#main').hasAttribute('aria-busy')
        && document.querySelector('#filters input[name="q"]')?.value === 'VPN'
        && document.querySelector('.ticket-views a[aria-current="page"]')?.innerText.includes('対応待ち'); })()`, 'inbox tab keeps query');
    await setInput('#filters input[name="q"]', 'アカウント');
    await press('Enter', { code: 'Enter', vk: 13 });
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('filter') === 'action' && p.get('q') === 'アカウント'
        && !document.querySelector('#main').hasAttribute('aria-busy')
        && document.querySelector('#filters input[name="q"]')?.value === 'アカウント'
        && document.querySelector('.ticket-views a[aria-current="page"]')?.innerText.includes('対応待ち')
        && new URLSearchParams(document.querySelector('.ticket-views a[href*="filter=unread"]')?.hash.split('?')[1] ?? '').get('q') === 'アカウント'; })()`, 'inbox Enter keeps tab');

    for (const width of [1440, 1101, 1000, 768, 390, 320]) {
      await setViewport(width, width <= 720 ? 844 : 900);
      const geometry = await measure(['#main', '.ticket-list-bar', '.ticket-list-row', '.ticket-views', '#filters', '#filters .search-field']);
      assertNoOverflow(geometry, ['#main', '.ticket-list-bar', '.ticket-list-row', '.ticket-views', '#filters', '#filters .search-field'], `inbox ${width}`);
      const views = geometry.elements['.ticket-views'];
      const form = geometry.elements['#filters'];
      const search = geometry.elements['#filters .search-field'];
      if (width >= 1000) {
        assert.ok(sameRow(views, form), `inbox ${width}: tabs and search share a row`);
        assert.ok(views.right <= form.left + 1, `inbox ${width}: tabs precede search`);
      } else {
        assert.ok(stacked(views, form), `inbox ${width}: tabs above search`);
      }
      assert.ok(search.width > 80, `inbox ${width}: search has usable width`);
    }
    await setViewport(1440, 900);

    // Inbox row detail stays open while typing in the search and closes without an unsaved prompt.
    await goto('agent', 'inbox', `!!document.querySelector('.approval-list [data-open]')`, 'inbox clean');
    await click('.approval-list [data-open]');
    await until(`!document.querySelector('#item-detail').hidden`, 'inbox detail open');
    await setInput('#filters input[name="q"]', '検索中のメモ');
    assert.equal(await beforeUnloadPrevented(), false);
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), false);
    await click('#item-detail [data-action="close-detail"]');
    await until(`document.querySelector('#item-detail').hidden`, 'inbox detail close');
    assert.equal(await evaluate(`Boolean(document.querySelector('#dialog')?.open)`), false);

    // Reply templates: search sits in the card heading, clear appears next to it.
    await goto('agent', 'templates', `!!document.querySelector('#template-filter') && !!document.querySelector('.template-heading')`, 'templates start');
    const templateStructure = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const card = main.querySelector('section.card.list');
      const heading = card.querySelector('.card-heading');
      const form = heading.querySelector('#template-filter');
      const ids = [...main.querySelectorAll('[id]')].map((element) => element.id);
      const opacity = (element) => {
        let value = 1;
        for (let node = element; node; node = node.parentElement) value *= Number(getComputedStyle(node).opacity);
        return value;
      };
      return {
        headingClass: heading.className,
        headingTitle: heading.querySelector('h2')?.innerText.trim(),
        formInHeading: Boolean(form),
        formBelowHeading: Boolean(heading.nextElementSibling?.matches('#template-filter, .filters')),
        cardOverflow: getComputedStyle(card).overflow,
        cardRadius: getComputedStyle(card).borderRadius,
        rowOpacity: opacity(card.querySelector('[data-row-id] .operation-info strong')),
        placeholder: form.querySelector('input[name="q"]')?.getAttribute('placeholder'),
        label: form.querySelector('input[name="q"]')?.getAttribute('aria-label'),
        clear: Boolean(form.querySelector('a[href="#templates"]')),
        rows: [...card.querySelectorAll('[data-row-id]')].map((row) => row.innerText),
        duplicateIds: ids.filter((id, index) => ids.indexOf(id) !== index),
      };
    })()`);
    assert.match(templateStructure.headingClass, /\bcard-heading\b/);
    assert.match(templateStructure.headingClass, /\btemplate-heading\b/);
    assert.equal(templateStructure.headingTitle, '定型返信');
    assert.equal(templateStructure.formInHeading, true);
    assert.equal(templateStructure.formBelowHeading, false);
    assert.equal(templateStructure.cardOverflow, 'hidden');
    assert.notEqual(templateStructure.cardRadius, '0px');
    assert.equal(templateStructure.rowOpacity, 1);
    assert.equal(templateStructure.placeholder, '題名・本文で検索');
    assert.equal(templateStructure.label, '題名・本文で検索');
    assert.equal(templateStructure.clear, false);
    assert.ok(templateStructure.rows.some((text) => text.includes('Alpha')));
    assert.ok(templateStructure.rows.some((text) => text.includes('Beta')));
    assert.deepEqual(templateStructure.duplicateIds, []);
    const templateSubmit = await buttonInfo('#template-filter .search-submit');
    assert.equal(templateSubmit.type, 'submit');
    assert.equal(templateSubmit.ariaLabel, '検索');
    assert.equal(templateSubmit.title, '検索');
    assert.ok(templateSubmit.width >= 32 && templateSubmit.height >= 32);

    await setInput('#template-filter input[name="q"]', 'Alpha');
    await click('#template-filter .search-submit');
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('q') === 'Alpha' && !document.querySelector('#main').hasAttribute('aria-busy')
        && document.querySelectorAll('#main .card.list [data-row-id]').length === 1
        && document.querySelector('#main .card.list [data-row-id]')?.innerText.includes('Alpha')
        && document.querySelector('#template-filter a[href="#templates"]')?.innerText.trim() === 'クリア'; })()`, 'templates search button and clear');
    const clearAdjacent = await evaluate(`(() => {
      const search = document.querySelector('#template-filter .search-field').getBoundingClientRect();
      const clear = document.querySelector('#template-filter a[href="#templates"]').getBoundingClientRect();
      return { searchRight: search.right, clearLeft: clear.left, overlap: search.top < clear.bottom && clear.top < search.bottom };
    })()`);
    assert.ok(clearAdjacent.overlap && clearAdjacent.searchRight <= clearAdjacent.clearLeft + 1, JSON.stringify(clearAdjacent));
    await click('#template-filter a[href="#templates"]');
    await until(`location.hash === '#templates' && !document.querySelector('#main').hasAttribute('aria-busy')
      && document.querySelectorAll('#main .card.list [data-row-id]').length >= 2
      && !document.querySelector('#template-filter a[href="#templates"]')`, 'templates clear');
    await setInput('#template-filter input[name="q"]', 'Beta');
    await press('Enter', { code: 'Enter', vk: 13 });
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('q') === 'Beta' && !document.querySelector('#main').hasAttribute('aria-busy')
        && document.querySelectorAll('#main .card.list [data-row-id]').length === 1
        && document.querySelector('#main .card.list [data-row-id]')?.innerText.includes('Beta'); })()`, 'templates Enter search');

    for (const width of [1440, 1101, 1000, 768, 390, 320]) {
      await setViewport(width, width <= 720 ? 844 : 900);
      const geometry = await measure(['#main', '.template-heading', '.template-heading h2', '#template-filter', '#template-filter .search-field', '#template-filter a[href="#templates"]']);
      assertNoOverflow(geometry, ['#main', '.template-heading', '#template-filter', '#template-filter .search-field'], `templates ${width}`);
      const heading = geometry.elements['.template-heading'];
      const title = geometry.elements['.template-heading h2'];
      const form = geometry.elements['#template-filter'];
      const search = geometry.elements['#template-filter .search-field'];
      const clear = geometry.elements['#template-filter a[href="#templates"]'];
      assert.ok(heading && title && form && search && clear, `templates ${width}: controls present`);
      if (width >= 768) {
        assert.ok(sameRow(title, search), `templates ${width}: heading and search share a row`);
        assert.ok(title.right <= form.left + 1, `templates ${width}: search is right of the heading`);
        assert.ok(search.width <= 321, `templates ${width}: wide search stays near 320px (${search.width})`);
      } else {
        assert.ok(stacked(title, form), `templates ${width}: search wraps below heading`);
        assert.ok(Math.abs(form.width - geometry.headingInnerWidth) <= 1.5,
          `templates ${width}: wrapped search form is full width (${form.width} / ${geometry.headingInnerWidth})`);
        assert.ok(search.width > 80, `templates ${width}: wrapped search has usable width`);
      }
      assert.ok(sameRow(form, search), `templates ${width}: search stays in form row`);
      assert.ok(sameRow(search, clear), `templates ${width}: clear stays next to search`);
      assert.ok(search.right <= clear.left + 1, `templates ${width}: clear follows search`);
    }
    await setViewport(1440, 900);

    // Template detail + search input: no unsaved confirmation.
    await cdp.send('Page.navigate', { url: `${s.origin}/?as=agent&screen=template-detail#templates?id=${personalTemplate.targetId}` });
    await until(`document.readyState === 'complete' && !document.querySelector('#main').hasAttribute('aria-busy')
      && !!document.querySelector('#item-detail #reply-template') && !!document.querySelector('#template-filter')`, 'template detail');
    await setInput('#template-filter input[name="q"]', 'Alpha');
    assert.equal(await beforeUnloadPrevented(), false);
    await click('#item-detail [data-action="close-detail"]');
    await until(`document.querySelector('#item-detail').hidden`, 'template detail close');
    assert.equal(await evaluate(`Boolean(document.querySelector('#dialog')?.open)`), false);

    // Knowledge draft detail + search/category input: no unsaved confirmation.
    await cdp.send('Page.navigate', { url: `${s.origin}/?as=agent&screen=knowledge-detail#knowledge?mode=drafts&draft=${draft.draft.id}` });
    await until(`document.readyState === 'complete' && !document.querySelector('#main').hasAttribute('aria-busy')
      && !!document.querySelector('#item-detail #draft-save') && !!document.querySelector('#kb-filters')`, 'knowledge draft detail');
    await click('#kb-filters .condition-toggle');
    await until(`!!document.querySelector('#kb-conditions:popover-open')`, 'knowledge draft conditions open');
    await setInput('#kb-filters input[name="q"]', 'VPN');
    await setInput('#kb-conditions input[name="category"]', 'IT/ネットワーク');
    assert.equal(await beforeUnloadPrevented(), false);
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), false);
    await click('#item-detail [data-action="close-detail"]');
    await until(`document.querySelector('#item-detail').hidden`, 'knowledge detail close');
    assert.equal(await evaluate(`Boolean(document.querySelector('#dialog')?.open)`), false);

    // Ticket list still uses the same toolbar and classes.
    await goto('agent', 'tickets', `!!document.querySelector('.ticket-list-bar #filters') && document.querySelectorAll('.ticket-views a').length > 0`, 'ticket list');
    const ticketStructure = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const bar = main.querySelector('.ticket-list-bar');
      const form = bar.querySelector('#filters');
      return {
        views: bar.querySelector('.ticket-views')?.className,
        formClass: form.className,
        role: form.getAttribute('role'),
        label: form.getAttribute('aria-label'),
        placeholder: form.querySelector('input[name="q"]')?.getAttribute('placeholder'),
        submit: form.querySelector('.search-submit')?.getAttribute('type'),
        toggleText: form.querySelector('.condition-toggle')?.innerText.trim(),
        popoverId: form.querySelector('.condition-pop')?.id,
        tabs: main.querySelectorAll('.ticket-views a').length,
        chips: Boolean(main.querySelector('.condition-chips')),
      };
    })()`);
    assert.equal(ticketStructure.views, 'ticket-views');
    assert.equal(ticketStructure.formClass, 'filters ticket-filters');
    assert.equal(ticketStructure.role, 'search');
    assert.equal(ticketStructure.label, '検索');
    assert.equal(ticketStructure.placeholder, '件名またはチケット番号');
    assert.equal(ticketStructure.submit, 'submit');
    assert.equal(ticketStructure.toggleText, '条件');
    assert.equal(ticketStructure.popoverId, 'ticket-conditions');
    assert.ok(ticketStructure.tabs >= 5);
    assert.equal(ticketStructure.chips, false);
    const ticketLayout = await measure(['#main', '.ticket-list-bar', '.ticket-list-row', '.ticket-views', '#filters', '#filters .search-field', '#filters .condition-toggle']);
    assertNoOverflow(ticketLayout, ['#main', '.ticket-list-bar', '.ticket-list-row', '.ticket-views', '#filters', '#filters .search-field'], 'ticket 1440');
    assert.ok(sameRow(ticketLayout.elements['.ticket-views'], ticketLayout.elements['#filters']), 'ticket 1440: one row');
    assert.ok(sameRow(ticketLayout.elements['#filters .search-field'], ticketLayout.elements['#filters .condition-toggle']), 'ticket 1440: search + conditions');
    await click('#filters .condition-toggle');
    await until(`!!document.querySelector('#ticket-conditions:popover-open')`, 'ticket conditions open');
    await setSelect('#ticket-conditions select[name="status"]', 'open');
    await click('#ticket-conditions .condition-actions .button.primary');
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('status') === 'open' && !document.querySelector('#main').hasAttribute('aria-busy')
        && !!document.querySelector('#main .condition-chip')
        && document.querySelector('#main .condition-chip')?.innerText.includes('ステータス: 未対応'); })()`, 'ticket condition applies');
    for (const width of [390, 320]) {
      await setViewport(width, 844);
      const narrow = await measure(['#main', '.ticket-list-bar', '.ticket-list-row', '.ticket-views', '#filters', '#filters .search-field', '#filters .condition-toggle']);
      assertNoOverflow(narrow, ['#main', '.ticket-list-bar', '.ticket-list-row', '.ticket-views', '#filters', '#filters .search-field'], `ticket ${width}`);
      assert.ok(stacked(narrow.elements['.ticket-views'], narrow.elements['#filters']), `ticket ${width}: stacked`);
      assert.ok(sameRow(narrow.elements['#filters .search-field'], narrow.elements['#filters .condition-toggle']), `ticket ${width}: search + conditions one row`);
    }
    await setViewport(1440, 900);

    // Requester knowledge: two tabs, still laid out by the shared bar.
    await goto('requester', 'knowledge', `!!document.querySelector('#kb-filters')`, 'requester knowledge');
    const requesterKnowledge = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const tabs = [...main.querySelectorAll('.ticket-views a')];
      return {
        labels: tabs.map((link) => link.innerText.trim()),
        current: tabs.filter((link) => link.getAttribute('aria-current') === 'page').map((link) => link.innerText.trim()),
        rows: main.querySelectorAll('[data-knowledge-list] .article-links li').length,
        search: Boolean(main.querySelector('#kb-filters .search-submit')),
        conditions: Boolean(main.querySelector('#kb-filters .condition-toggle')),
      };
    })()`);
    assert.deepEqual(requesterKnowledge.labels, ['公開記事', '社内規程']);
    assert.deepEqual(requesterKnowledge.current, ['公開記事']);
    assert.ok(requesterKnowledge.rows > 0);
    assert.equal(requesterKnowledge.search, true);
    assert.equal(requesterKnowledge.conditions, true);
    for (const width of [1440, 390, 320]) {
      await setViewport(width, width <= 720 ? 844 : 900);
      const geometry = await measure(['#main', '.ticket-list-bar', '.ticket-list-row', '.ticket-views', '#kb-filters', '#kb-filters .search-field', '#kb-filters .condition-toggle']);
      assertNoOverflow(geometry, ['#main', '.ticket-list-bar', '.ticket-list-row', '.ticket-views', '#kb-filters', '#kb-filters .search-field'], `requester knowledge ${width}`);
      if (width === 1440) assert.ok(sameRow(geometry.elements['.ticket-views'], geometry.elements['#kb-filters']), 'requester knowledge 1440: one row');
      else {
        assert.ok(stacked(geometry.elements['.ticket-views'], geometry.elements['#kb-filters']), `requester knowledge ${width}: stacked`);
        assert.ok(sameRow(geometry.elements['#kb-filters .search-field'], geometry.elements['#kb-filters .condition-toggle']), `requester knowledge ${width}: search + conditions`);
      }
    }
    await setViewport(1440, 900);

    // English labels and dark theme across all three screens.
    await goto('agent', 'inbox', `!!document.querySelector('#filters')`, 'english inbox start');
    await evaluate(`import('/ui.js').then((ui) => ui.loadLanguage('en'))`);
    await evaluate(`location.hash = '#home'`);
    await until(`location.hash === '#home' && !document.querySelector('#main').hasAttribute('aria-busy') && !!document.querySelector('#nav a')`, 'english home before inbox');
    await evaluate(`location.hash = '#inbox'`);
    await until(`document.querySelector('#main h1')?.textContent === 'Inbox' && !document.querySelector('#main').hasAttribute('aria-busy') && !!document.querySelector('#filters')`, 'english inbox');
    const englishInboxInfo = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const input = main.querySelector('#filters input[name="q"]');
      return {
        tabs: [...main.querySelectorAll('.ticket-views a')].map((link) => link.innerText.trim()),
        placeholder: input?.getAttribute('placeholder'),
        label: input?.getAttribute('aria-label'),
        submit: main.querySelector('#filters .search-submit')?.getAttribute('aria-label'),
        text: main.innerText,
      };
    })()`);
    assert.deepEqual(englishInboxInfo.tabs, ['All', 'New', 'Action required', 'With deadline']);
    assert.equal(englishInboxInfo.placeholder, 'Search by subject or number');
    assert.equal(englishInboxInfo.label, 'Search by subject or number');
    assert.equal(englishInboxInfo.submit, 'Search');
    for (const word of ['条件', '適用', '閉じる', '条件をすべて解除', '条件を外す']) {
      assert.ok(!englishInboxInfo.text.includes(word), `english inbox contains ${word}`);
    }

    await evaluate(`location.hash = '#knowledge?category=' + encodeURIComponent('IT/ネットワーク')`);
    await until(`document.querySelector('#main h1')?.textContent === 'Knowledge base' && !document.querySelector('#main').hasAttribute('aria-busy')
      && !!document.querySelector('#kb-filters') && !!document.querySelector('#main .condition-chip')`, 'english knowledge');
    const englishKnowledge = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const form = main.querySelector('#kb-filters');
      return {
        tabs: [...main.querySelectorAll('.ticket-views a')].map((link) => link.innerText.trim()),
        placeholder: form.querySelector('input[name="q"]')?.getAttribute('placeholder'),
        inputLabel: form.querySelector('input[name="q"]')?.getAttribute('aria-label'),
        toggle: form.querySelector('.condition-toggle')?.innerText.trim(),
        chip: main.querySelector('.condition-chip')?.innerText.trim(),
        chipLabel: main.querySelector('.condition-chip')?.getAttribute('aria-label'),
        reset: main.querySelector('.condition-reset')?.innerText.trim(),
        text: main.innerText,
        attrs: [...main.querySelectorAll('[aria-label], [placeholder], [title]')]
          .map((element) => [element.getAttribute('aria-label'), element.getAttribute('placeholder'), element.getAttribute('title')].filter(Boolean).join(' '))
          .join(' '),
      };
    })()`);
    assert.deepEqual(englishKnowledge.tabs, ['Published articles', 'Draft', 'Waiting for review', 'Internal policies']);
    assert.equal(englishKnowledge.placeholder, 'Search articles');
    assert.equal(englishKnowledge.inputLabel, 'Search articles');
    assert.match(englishKnowledge.toggle, /Conditions/);
    assert.match(englishKnowledge.chip, /^Category: IT\/ネットワーク/);
    assert.match(englishKnowledge.chipLabel, /^Remove condition: /);
    assert.equal(englishKnowledge.reset, 'Clear all conditions');
    for (const word of ['条件', '適用', '閉じる', '条件をすべて解除', '条件を外す']) {
      assert.ok(!englishKnowledge.text.includes(word), `english knowledge contains ${word}`);
      assert.ok(!englishKnowledge.attrs.includes(word), `english knowledge attributes contain ${word}`);
    }
    await click('#kb-filters .condition-toggle');
    await until(`!!document.querySelector('#kb-conditions:popover-open')`, 'english knowledge conditions');
    const englishPopover = await evaluate(`(() => {
      const pop = document.querySelector('#kb-conditions');
      return {
        text: pop.innerText,
        label: pop.querySelector('label')?.innerText.trim(),
        placeholder: pop.querySelector('input[name="category"]')?.getAttribute('placeholder'),
        actions: [...pop.querySelectorAll('.condition-actions button')].map((button) => button.innerText.trim()),
      };
    })()`);
    assert.equal(englishPopover.label, 'Category');
    assert.equal(englishPopover.placeholder, 'e.g. IT/Network');
    assert.deepEqual(englishPopover.actions, ['Close', 'Apply']);
    for (const word of ['条件', '適用', '閉じる']) {
      assert.ok(!englishPopover.text.includes(word), `english popover contains ${word}`);
    }

    await evaluate(`location.hash = '#templates?q=Beta'`);
    await until(`document.querySelector('#main h1')?.textContent === 'Reply templates' && !document.querySelector('#main').hasAttribute('aria-busy')
      && !!document.querySelector('#template-filter')`, 'english templates');
    const englishTemplates = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const form = main.querySelector('#template-filter');
      const input = form.querySelector('input[name="q"]');
      return {
        placeholder: input?.getAttribute('placeholder'),
        label: input?.getAttribute('aria-label'),
        submit: form.querySelector('.search-submit')?.getAttribute('aria-label'),
        clear: form.querySelector('a[href="#templates"]')?.innerText.trim(),
        rows: main.querySelectorAll('.card.list [data-row-id]').length,
        text: main.innerText,
      };
    })()`);
    assert.equal(englishTemplates.placeholder, 'Search title and text');
    assert.equal(englishTemplates.label, 'Search title and text');
    assert.equal(englishTemplates.submit, 'Search');
    assert.equal(englishTemplates.clear, 'Clear');
    assert.equal(englishTemplates.rows, 1);
    for (const word of ['条件', '適用', '閉じる', '条件をすべて解除', '条件を外す', 'クリア']) {
      assert.ok(!englishTemplates.text.includes(word), `english templates contains ${word}`);
    }

    // Dark mode: no overflow and readable controls.
    await evaluate(`document.documentElement.dataset.theme = 'dark'`);
    const darkScreens = [
      ['inbox', '#inbox', `document.querySelector('#main h1')?.textContent === 'Inbox' && !!document.querySelector('#filters')`],
      ['knowledge', '#knowledge?category=' + encodeURIComponent('IT/ネットワーク'),
        `document.querySelector('#main h1')?.textContent === 'Knowledge base' && !!document.querySelector('#main .condition-chip')`],
      ['templates', '#templates?q=Beta', `document.querySelector('#main h1')?.textContent === 'Reply templates' && !!document.querySelector('#template-filter')`],
    ];
    for (const [name, hash, ready] of darkScreens) {
      await evaluate(`location.hash = ${JSON.stringify(hash)}`);
      await until(`!document.querySelector('#main').hasAttribute('aria-busy') && (${ready})`, `dark ${name}`);
      for (const width of [1440, 390, 320]) {
        await setViewport(width, width <= 720 ? 844 : 900);
        const geometry = await measure(['#main', '.ticket-list-bar', '.template-heading', '#filters', '#kb-filters', '#template-filter']);
        assert.ok(geometry.docOverflow <= 0, `dark ${name} ${width}: document overflow ${geometry.docOverflow}`);
        assert.ok(geometry.mainOverflow <= 1, `dark ${name} ${width}: main overflow ${geometry.mainOverflow}`);
      }
      const colors = await evaluate(`(() => {
        const selectors = ${JSON.stringify(name === 'inbox'
          ? ['#filters .search-field input', '.ticket-views a[aria-current="page"]']
          : name === 'knowledge'
            ? ['#kb-filters .search-field input', '#kb-filters .condition-toggle', '.ticket-views a[aria-current="page"]', '#main .condition-chip']
            : ['#template-filter .search-field input', '#template-filter a[href="#templates"]'])}
        return selectors.map((selector) => {
          const element = document.querySelector(selector);
          if (!element) return null;
          const style = getComputedStyle(element);
          return { selector, color: style.color, background: style.backgroundColor };
        }).filter(Boolean);
      })()`);
      assert.ok(colors.length > 0, `dark ${name}: sampled controls`);
      for (const entry of colors) {
        assert.ok(rgbContrast(entry.color, entry.background) >= 4.5,
          `dark ${name} ${entry.selector}: ${entry.color} on ${entry.background}`);
      }
    }
    await setViewport(1440, 900);
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    await rm(profile, { recursive: true, force: true });
  }
});
