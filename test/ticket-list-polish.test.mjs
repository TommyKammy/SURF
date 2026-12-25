// UX-6C: assignee initials, relative times and a one-row ticket toolbar.
// Unit checks pin the pure formatting/palette rules; Chrome checks the
// responsive toolbar, search/conditions, avatar updates and the shared clock.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { navigation, site } from './company-helpers.mjs';
import { TIMEOUT, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';
import { agoLabel, agoNote, agoTime, personAvatar } from '../public/views/people.js';
import * as ui from '../public/ui.js';

function withDocument(callback) {
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const previous = globalThis.document;
  if (!hadDocument) globalThis.document = { documentElement: { dataset: {}, lang: '' } };
  try {
    return callback();
  } finally {
    ui.setLanguage('ja');
    if (!hadDocument) delete globalThis.document;
    else globalThis.document = previous;
  }
}

function relativeTimeText(date) {
  return new Intl.DateTimeFormat('ja-JP', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo',
  }).format(date);
}

function luminance(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  const channels = [value >> 16 & 255, value >> 8 & 255, value & 255].map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(foreground, background) {
  const first = luminance(foreground);
  const second = luminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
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

test('person avatars use a fixed six-tone palette, safe initials and escape the name', () => {
  assert.equal(personAvatar(''), '');
  assert.equal(personAvatar('   '), '');
  assert.equal(personAvatar(null), '');
  assert.equal(personAvatar(undefined), '');

  assert.match(personAvatar('aoki'), /^<span class="person-avatar" data-tone="[0-5]" aria-hidden="true">A<\/span>$/);
  assert.match(personAvatar('佐藤 美咲'), />佐<\/span>$/);
  assert.match(personAvatar('😀 太郎'), />😀<\/span>$/);
  assert.doesNotMatch(personAvatar('😀 太郎'), /\uFFFD/);
  assert.match(personAvatar('𠮷野家'), />𠮷<\/span>$/);

  const escaped = personAvatar('<img src=x onerror=1>');
  assert.match(escaped, />&lt;<\/span>$/);
  assert.doesNotMatch(escaped, /<img/);
  assert.match(personAvatar('&'), />&amp;<\/span>$/);
  assert.match(personAvatar('"'), />&quot;<\/span>$/);
  assert.match(personAvatar("'"), />&#39;<\/span>$/);
  assert.doesNotMatch(escaped, /style=/);

  const names = Array.from({ length: 120 }, (_, index) => `担当者 ${String(index).padStart(3, '0')} ${String.fromCharCode(65 + index % 26)}`);
  const tones = new Set();
  for (const name of names) {
    const first = personAvatar(name);
    assert.equal(personAvatar(name), first, `stable ${name}`);
    const tone = /data-tone="([0-5])"/.exec(first)?.[1];
    assert.ok(tone !== undefined, name);
    tones.add(tone);
  }
  assert.deepEqual([...tones].sort(), ['0', '1', '2', '3', '4', '5']);
});

test('relative time boundaries and English singular/plural are exact', () => {
  const now = Date.parse('2026-06-15T12:00:00.000Z');
  const at = (offsetMs) => new Date(now - offsetMs).toISOString();
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  assert.equal(agoLabel(at(59_000), now), 'たった今');
  assert.equal(agoLabel(at(60_000), now), '1分前');
  assert.equal(agoLabel(at(59 * MIN), now), '59分前');
  assert.equal(agoLabel(at(60 * MIN), now), '1時間前');
  assert.equal(agoLabel(at(23 * HOUR + 59 * MIN), now), '23時間前');
  assert.equal(agoLabel(at(24 * HOUR), now), '1日前');
  assert.equal(agoLabel(at(6 * DAY + 23 * HOUR), now), '6日前');
  const weekIso = at(7 * DAY);
  assert.equal(agoLabel(weekIso, now), relativeTimeText(new Date(weekIso)));
  assert.equal(agoLabel(at(-5 * MIN), now), 'たった今');
  assert.equal(agoLabel('not-a-date', now), '—');
  assert.equal(agoLabel('', now), '—');
  assert.equal(agoLabel(undefined, now), '—');

  const recent = at(5 * MIN);
  const timeMarkup = agoTime(recent, now);
  assert.match(timeMarkup, new RegExp(`^<time datetime="${recent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" title="[^"]+" data-ago-time=`));
  assert.match(timeMarkup, />5分前<\/time>$/);
  assert.doesNotMatch(timeMarkup, /style=/);
  assert.match(agoNote(at(5 * MIN), now), /^ <span class="ago-note" data-ago-note="[^"]+">（5分前）<\/span>$/);
  assert.equal(agoNote(weekIso, now), '');
  assert.equal(agoTime('not-a-date', now), '—');

  withDocument(() => {
    ui.setLanguage('en');
    assert.equal(agoLabel(at(30_000), now), 'just now');
    assert.equal(agoLabel(at(-5 * MIN), now), 'just now');
    assert.equal(agoLabel(at(60_000), now), '1 min ago');
    assert.equal(agoLabel(at(5 * MIN), now), '5 min ago');
    assert.equal(agoLabel(at(HOUR), now), '1 hour ago');
    assert.equal(agoLabel(at(2 * HOUR), now), '2 hours ago');
    assert.equal(agoLabel(at(DAY), now), '1 day ago');
    assert.equal(agoLabel(at(3 * DAY), now), '3 days ago');
    const englishWeek = new Intl.DateTimeFormat('en-US', {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo',
    }).format(new Date(weekIso));
    assert.equal(agoLabel(weekIso, now), englishWeek);
    assert.equal(agoNote(at(5 * MIN), now).includes('(5 min ago)'), true);
  });
});

test('all avatar tones meet 4.5:1 in light and dark themes', async () => {
  const styles = await readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
  const darkStart = styles.indexOf(':root[data-theme="dark"]');
  assert.ok(darkStart > 0);
  const lightSection = styles.slice(0, darkStart);
  const darkSection = styles.slice(darkStart);
  const parseTones = (source) => {
    const tones = new Map();
    for (const match of source.matchAll(/--person-tone-(\d)-(bg|fg):\s*(#[0-9a-fA-F]{6})/g)) {
      const [, tone, kind, color] = match;
      tones.set(tone, { ...tones.get(tone), [kind]: color });
    }
    return tones;
  };
  const light = parseTones(lightSection);
  const dark = parseTones(darkSection);
  for (const [name, tones] of [['light', light], ['dark', dark]]) {
    assert.equal(tones.size, 6, name);
    for (const tone of ['0', '1', '2', '3', '4', '5']) {
      const { bg, fg } = tones.get(tone);
      assert.ok(bg && fg, `${name} tone ${tone}`);
      assert.ok(contrast(fg, bg) >= 4.5, `${name} tone ${tone} contrast ${contrast(fg, bg).toFixed(2)}`);
    }
  }
  for (const tone of ['0', '1', '2', '3', '4', '5']) {
    assert.match(styles, new RegExp(`\\.person-avatar\\[data-tone="${tone}"\\]`));
  }
});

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
        const value = await evaluate(expression);
        if (value) return value;
      } catch (error) { last = error; }
      await sleep(25);
    }
    throw new Error(`${label} timed out${last ? `: ${last.message}` : ''}\n${await describePage(evaluate)}`);
  };
  const setViewport = async (width, height = 900) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await until(`innerWidth === ${width} && innerHeight === ${height}`, `viewport ${width}x${height}`);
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
  const press = async (key, { code, vk } = {}) => {
    const keyCode = vk ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
    const eventCode = code ?? (key.length === 1 ? 'Key' + key.toUpperCase() : key);
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown', key, code: eventCode, windowsVirtualKeyCode: keyCode, text: key === 'Enter' ? '\r' : undefined,
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp', key, code: eventCode, windowsVirtualKeyCode: keyCode,
    });
  };
  const setInput = (selector, value) => evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    element.focus();
    element.value = ${JSON.stringify(value)};
    element.dispatchEvent(new Event('input', { bubbles: true }));
    return element.value;
  })()`);
  const setSelect = (selector, value) => evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    element.value = ${JSON.stringify(value)};
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return element.value;
  })()`);
  const measureToolbar = () => evaluate(`(() => {
    const bar = document.querySelector('#main .ticket-list-bar');
    const views = bar?.querySelector('.ticket-views');
    const form = bar?.querySelector('#filters');
    const search = form?.querySelector('.search-field');
    const toggle = form?.querySelector('.condition-toggle');
    const main = document.querySelector('#main');
    const box = (element) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        width: rect.width, height: rect.height, cx: (rect.left + rect.right) / 2, cy: (rect.top + rect.bottom) / 2 };
    };
    return {
      width: innerWidth,
      bar: box(bar), barWidth: bar?.clientWidth ?? 0,
      containerType: bar ? getComputedStyle(bar).containerType : '',
      views: box(views), form: box(form), search: box(search), toggle: box(toggle),
      docOverflow: document.documentElement.scrollWidth - innerWidth,
      mainOverflow: main.scrollWidth - main.clientWidth,
      hasChips: Boolean(main.querySelector('.condition-chips')),
    };
  })()`);
  const { go, rerender } = navigation({ evaluate, until: (expression) => until(expression, 'navigation') });
  return { evaluate, until, go, rerender, setViewport, login, click, press, setInput, setSelect, measureToolbar };
}

function sameRow(first, second, tolerance = 12) {
  return Math.abs(first.cy - second.cy) <= tolerance
    && first.top < second.bottom && second.top < first.bottom;
}

function assertToolbarFits(measure, label) {
  assert.ok(measure.docOverflow <= 0, `${label}: document overflow ${measure.docOverflow}`);
  assert.ok(measure.mainOverflow <= 1, `${label}: main overflow ${measure.mainOverflow}`);
  assert.ok(measure.views && measure.form && measure.search && measure.toggle, `${label}: controls present`);
  assert.ok(sameRow(measure.search, measure.toggle, 4), `${label}: search and conditions share a row`);
  assert.ok(measure.search.right <= measure.toggle.left + 1, `${label}: search precedes conditions`);
  assert.ok(measure.form.width - measure.search.width - measure.toggle.width <= 11,
    `${label}: search fills the remaining row`);
}

function ticketId(index) {
  return `f6c00000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

async function insertTicket(s, id, overrides = {}) {
  const now = new Date().toISOString();
  const row = {
    requester_id: 'requester', title: `検索標本 ${id.slice(-2)}`, description: '一覧研磨の試験用チケットです。',
    category: 'other', impact: 2, urgency: 2, status: 'open', group_id: 'helpdesk', assignee_id: null,
    tags: '', created_at: now, updated_at: now, resolved_at: null, kind: 'incident', ...overrides,
  };
  await s.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, row.requester_id, row.title, row.description, row.category, row.impact, row.urgency,
    row.status, row.group_id, row.assignee_id, row.tags, row.created_at, row.updated_at,
    row.resolved_at, row.kind,
  ).run();
}

test('ticket list polish: avatars, relative times, one-row search/conditions and live updates', {
  timeout: 300_000,
}, async (t) => {
  const s = await site(t, 'alpha');
  const origin = s.origin;
  const now = Date.now();
  const recentCreated = new Date(now - 30 * 60_000).toISOString();
  const recentUpdated = new Date(now - 5 * 60_000).toISOString();
  const oldAt = new Date(now - 8 * 24 * 60 * 60_000).toISOString();

  const RECENT_ID = ticketId(1);
  const PENDING_ID = ticketId(2);
  const OLD_ID = ticketId(3);
  const ACCEPT_ID = ticketId(4);
  const TWIN_ASSIGNED_ID = ticketId(5);
  const TWIN_UNASSIGNED_ID = ticketId(6);
  const RECENT_TITLE = '検索標本 Alpha 更新';
  const OLD_TITLE = '検索標本 Gamma 古い更新';
  const ACCEPT_TITLE = '検索標本 Delta 引き受け';
  const TWIN_TITLE = '高さ比較の同じ件名';

  await insertTicket(s, RECENT_ID, {
    title: RECENT_TITLE, description: '説明の作成時刻に相対時刻を添えます。',
    assignee_id: 'agent', created_at: recentCreated, updated_at: recentUpdated,
  });
  await insertTicket(s, PENDING_ID, {
    title: '検索標本 Alpha 保留', status: 'pending', assignee_id: 'agent',
    created_at: recentCreated, updated_at: new Date(now - 4 * 60_000).toISOString(),
  });
  await insertTicket(s, OLD_ID, {
    title: OLD_TITLE, assignee_id: 'agent', created_at: oldAt, updated_at: oldAt,
  });
  await insertTicket(s, ACCEPT_ID, {
    title: ACCEPT_TITLE, assignee_id: null, created_at: recentCreated, updated_at: recentUpdated,
  });
  await insertTicket(s, TWIN_ASSIGNED_ID, {
    title: TWIN_TITLE, assignee_id: 'agent', created_at: recentCreated, updated_at: recentUpdated,
  });
  await insertTicket(s, TWIN_UNASSIGNED_ID, {
    title: TWIN_TITLE, assignee_id: null, created_at: recentCreated, updated_at: recentUpdated,
  });
  const filler = [];
  for (let index = 0; index < 24; index += 1) {
    const id = ticketId(100 + index);
    filler.push(id);
    await insertTicket(s, id, {
      title: `検索対象外の一覧行 ${String(index).padStart(2, '0')}`,
      assignee_id: 'agent',
      created_at: recentCreated,
      updated_at: new Date(now - (60 + index) * 60_000).toISOString(),
    });
  }
  assert.equal(filler.length, 24);
  await s.db.prepare(`INSERT INTO replies (id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,?,?,?)`).bind(
    'f6c10000-0000-4000-8000-000000000001', RECENT_ID, 'agent', 'public',
    '最近の返信です。', new Date(now - 10 * 60_000).toISOString(),
  ).run();
  await s.db.prepare(`INSERT INTO replies (id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,?,?,?)`).bind(
    'f6c10000-0000-4000-8000-000000000002', OLD_ID, 'agent', 'public',
    '古い返信です。', oldAt,
  ).run();

  const profile = await mkdtemp(join(tmpdir(), 'surf-ticket-list-polish-'));
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        window.__dateOffset = 0;
        const realNow = Date.now.bind(Date);
        Date.now = () => realNow() + window.__dateOffset;
        window.__intervals = [];
        const realSetInterval = window.setInterval.bind(window);
        window.setInterval = (fn, ms, ...args) => {
          const id = realSetInterval(fn, ms, ...args);
          window.__intervals.push({ fn, ms, id });
          return id;
        };
      })();`,
    });
    const { evaluate, until, go, rerender, setViewport, login, click, press, setInput, setSelect, measureToolbar } = browserHelpers(cdp);
    await cdp.send('Page.navigate', { url: origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await setViewport(1440, 900);
    await login('agent');
    await cdp.send('Page.navigate', { url: `${origin}/?as=agent#tickets` });
    await until(`document.readyState === 'complete' && !document.querySelector('#main').hasAttribute('aria-busy')
      && !!document.querySelector('#main [data-row-id="${RECENT_ID}"] [data-open]')
      && !!document.querySelector('#main .ticket-list-bar #filters')
      && document.querySelectorAll('#main [data-view-count]').length > 0`, 'agent list');

    // Structure: tabs, search and conditions share the toolbar; the card holds
    // only bulk controls and the list. No visible 検索 label or empty chips.
    const structure = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const bar = main.querySelector('.ticket-list-bar');
      const card = main.querySelector('.card');
      const form = bar.querySelector('#filters');
      const search = form.querySelector('.search-field');
      const submit = form.querySelector('.search-submit');
      const input = form.querySelector('input[name="q"]');
      const rect = submit.getBoundingClientRect();
      return {
        barViews: Boolean(bar.querySelector('.ticket-views')),
        barForm: Boolean(form),
        cardForm: Boolean(card.querySelector('#filters, .ticket-views, .condition-chips')),
        cardList: Boolean(card.querySelector('[data-ticket-list]')),
        cardBulk: Boolean(card.querySelector('[data-bulk-bar]')),
        chips: Boolean(main.querySelector('.condition-chips')),
        inputInsideLabel: Boolean(input.closest('label')),
        inputLabel: input.getAttribute('aria-label'),
        formRole: form.getAttribute('role'),
        formLabel: form.getAttribute('aria-label'),
        submitInsideSearch: submit.closest('.search-field') === search,
        submitType: submit.getAttribute('type'),
        submitLabel: submit.getAttribute('aria-label'),
        submitTitle: submit.title,
        submitWidth: rect.width,
        submitHeight: rect.height,
        submitTabIndex: submit.tabIndex,
        submitText: submit.innerText.trim(),
        focused: (() => { submit.focus(); return document.activeElement === submit; })(),
      };
    })()`);
    assert.equal(structure.barViews, true);
    assert.equal(structure.barForm, true);
    assert.equal(structure.cardForm, false);
    assert.equal(structure.cardList, true);
    assert.equal(structure.cardBulk, true);
    assert.equal(structure.chips, false);
    assert.equal(structure.inputInsideLabel, false);
    assert.equal(structure.inputLabel, '件名またはチケット番号');
    assert.equal(structure.formRole, 'search');
    assert.equal(structure.formLabel, '検索');
    assert.equal(structure.submitInsideSearch, true);
    assert.equal(structure.submitType, 'submit');
    assert.equal(structure.submitLabel, '検索');
    assert.equal(structure.submitTitle, '検索');
    assert.ok(structure.submitWidth >= 32 && structure.submitHeight >= 32, JSON.stringify(structure));
    assert.ok(structure.submitTabIndex >= 0);
    assert.equal(structure.submitText, '');
    assert.equal(structure.focused, true);

    const geometry = await measureToolbar();
    assert.equal(geometry.containerType, 'inline-size');
    assertToolbarFits(geometry, '1440');
    assert.ok(sameRow(geometry.views, geometry.form, 12), '1440: tabs and filters share a row');
    assert.ok(geometry.views.right <= geometry.form.left + 1, '1440: tabs sit left of filters');

    // Avatar on the list row is 18px, does not increase the row height and
    // stays on one line with the name. Relative updated time keeps the exact
    // datetime in title/datetime; 7+ days keeps the conventional date.
    const listDetails = await evaluate(`(() => {
      const row = (id) => {
        const line = document.querySelector('#main [data-row-id="' + id + '"]');
        const avatar = line?.querySelector('.ticket-assignee .person-avatar');
        const name = line?.querySelector('.ticket-assignee > span:last-child');
        const box = (element) => {
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          return { width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
        };
        const time = line?.querySelector('time[data-ago-time]');
        return {
          rowHeight: line?.getBoundingClientRect().height ?? 0,
          avatar: avatar ? {
            ...box(avatar), text: avatar.textContent, tone: avatar.dataset.tone,
            style: avatar.getAttribute('style'), hidden: avatar.getAttribute('aria-hidden'),
          } : null,
          name: name ? { ...box(name), text: name.textContent } : null,
          // Opacity multiplies down the tree and would undo the tone contrast.
          opacity: (() => {
            let value = 1;
            for (let node = line?.querySelector('.ticket-assignee > span:last-child'); node; node = node.parentElement) {
              value *= Number(getComputedStyle(node).opacity);
            }
            return value;
          })(),
          wrapperDisplay: line?.querySelector('.ticket-assignee') ? getComputedStyle(line.querySelector('.ticket-assignee')).display : '',
          time: time ? {
            text: time.textContent, datetime: time.getAttribute('datetime'), title: time.getAttribute('title'),
          } : null,
        };
      };
      return {
        recent: row(${JSON.stringify(RECENT_ID)}),
        old: row(${JSON.stringify(OLD_ID)}),
        twinAssigned: row(${JSON.stringify(TWIN_ASSIGNED_ID)}),
        twinUnassigned: row(${JSON.stringify(TWIN_UNASSIGNED_ID)}),
      };
    })()`);
    assert.equal(listDetails.recent.opacity, 1, 'the assignee is not dimmed');
    assert.ok(Math.abs(listDetails.twinAssigned.rowHeight - listDetails.twinUnassigned.rowHeight) <= 1,
      `twin row heights ${listDetails.twinAssigned.rowHeight} vs ${listDetails.twinUnassigned.rowHeight}`);
    assert.ok(listDetails.recent.avatar, 'assigned row shows an avatar');
    assert.equal(listDetails.recent.avatar.text, '青');
    assert.equal(listDetails.recent.avatar.hidden, 'true');
    assert.equal(listDetails.recent.avatar.style, null);
    assert.ok(listDetails.recent.avatar.width <= 18.5 && listDetails.recent.avatar.height <= 18.5,
      JSON.stringify(listDetails.recent.avatar));
    assert.equal(listDetails.recent.wrapperDisplay, 'inline-flex');
    assert.ok(listDetails.recent.name && listDetails.recent.avatar.right <= listDetails.recent.name.left + 1);
    assert.ok(Math.min(listDetails.recent.avatar.bottom, listDetails.recent.name.bottom)
      - Math.max(listDetails.recent.avatar.top, listDetails.recent.name.top) > 0,
    'avatar and name share the same line');
    assert.equal(listDetails.twinUnassigned.avatar, null);
    assert.match(listDetails.recent.time.text, /\d+分前$/);
    assert.equal(listDetails.recent.time.datetime, recentUpdated);
    assert.ok(listDetails.recent.time.title && listDetails.recent.time.title !== listDetails.recent.time.text);
    assert.equal(listDetails.old.time.datetime, oldAt);
    assert.equal(listDetails.old.time.text, listDetails.old.time.title);
    assert.doesNotMatch(listDetails.old.time.text, /分前|時間前|日前|たった今/);

    // Responsive widths: no sideways scroll; 390/320 stack tabs above one
    // search + conditions row; wide widths keep one toolbar row.
    for (const width of [768, 1000, 1101, 390, 320]) {
      await setViewport(width, width <= 720 ? 844 : 900);
      await sleep(60);
      const measure = await measureToolbar();
      assertToolbarFits(measure, `${width}px`);
      if (width <= 390) {
        assert.ok(measure.views.bottom <= measure.form.top + 1, `${width}: tabs first, filters second`);
        assert.ok(measure.search.width > measure.toggle.width, `${width}: search fills remaining width`);
      }
      if (width === 1000 || width === 1101) {
        assert.ok(sameRow(measure.views, measure.form, 12), `${width}: wide toolbar row`);
        assert.ok(measure.views.right <= measure.form.left + 1, `${width}: tabs left of filters`);
      }
    }
    await setViewport(390, 844);
    await sleep(60);
    let narrow = await measureToolbar();
    assert.ok(narrow.views.bottom <= narrow.form.top + 1, '390: tabs first');
    assertToolbarFits(narrow, '390: second row');
    assert.deepEqual(await evaluate(`(() => {
      const owner = document.querySelector('#main .ticket-table .ticket-assignee');
      return [getComputedStyle(owner.firstElementChild).display, owner.lastElementChild.getClientRects().length > 0];
    })()`), ['none', true], '390: only the name is shown so the row stays compact');
    await click('#filters .condition-toggle');
    await until(`!!document.querySelector('#ticket-conditions:popover-open')`, '390 condition popover');
    const popover = await evaluate(`(() => {
      const rect = document.querySelector('#ticket-conditions').getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height, innerWidth, innerHeight };
    })()`);
    assert.ok(popover.left >= -1 && popover.right <= popover.innerWidth + 1, JSON.stringify(popover));
    assert.ok(popover.bottom <= popover.innerHeight + 1 && popover.innerHeight - popover.bottom <= 16,
      `390: conditions popover is a bottom sheet ${JSON.stringify(popover)}`);
    await click('#ticket-conditions [popovertargetaction="hide"]');
    await until(`!document.querySelector('#ticket-conditions:popover-open')`, '390 close condition popover');

    await setViewport(1440, 900);
    await sleep(60);
    // Conditions: apply, chip above the card, search by button then Enter
    // keeps the condition, remove one chip and clear all keep q.
    await click('#filters .condition-toggle');
    await until(`!!document.querySelector('#ticket-conditions:popover-open')`, 'condition popover open');
    assert.equal(await setSelect('#ticket-conditions select[name="status"]', 'open'), 'open');
    await rerender(() => click('#ticket-conditions .condition-actions .button.primary'));
    await until(`location.hash.includes('status=open') && !document.querySelector('#main').hasAttribute('aria-busy')
      && !!document.querySelector('#main .condition-chips')`, 'status condition applied');
    const chipsApplied = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const bar = main.querySelector('.ticket-list-bar');
      const chips = main.querySelector('.condition-chips');
      const card = main.querySelector('.card');
      const toggle = main.querySelector('#filters .condition-toggle');
      return {
        text: chips?.innerText ?? '',
        chipCount: chips?.querySelectorAll('.condition-chip').length ?? 0,
        afterBar: bar.nextElementSibling === chips,
        beforeCard: chips.nextElementSibling === card,
        cardHasChips: Boolean(card.querySelector('.condition-chips')),
        toggleCount: toggle?.querySelector('.view-count')?.textContent ?? '',
      };
    })()`);
    assert.equal(chipsApplied.chipCount, 1);
    assert.match(chipsApplied.text, /ステータス: 未対応/);
    assert.match(chipsApplied.text, /条件をすべて解除/);
    assert.equal(chipsApplied.afterBar, true);
    assert.equal(chipsApplied.beforeCard, true);
    assert.equal(chipsApplied.cardHasChips, false);
    assert.equal(chipsApplied.toggleCount, '1');

    await setInput('#filters input[name="q"]', 'Alpha');
    await rerender(() => click('#filters .search-submit'));
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('q') === 'Alpha' && p.get('status') === 'open' && !document.querySelector('#main').hasAttribute('aria-busy')
        && document.querySelectorAll('#main [data-ticket-list] [data-row-id]').length === 1; })()`, 'click search keeps condition');
    let searched = await evaluate(`({
      recent: Boolean(document.querySelector('#main [data-row-id="${RECENT_ID}"]')),
      pending: Boolean(document.querySelector('#main [data-row-id="${PENDING_ID}"]')),
      chips: document.querySelector('#main .condition-chips')?.innerText ?? '',
    })`);
    assert.equal(searched.recent, true);
    assert.equal(searched.pending, false);
    assert.match(searched.chips, /ステータス: 未対応/);

    await setInput('#filters input[name="q"]', 'Gamma');
    await rerender(() => press('Enter', { code: 'Enter', vk: 13 }));
    await until(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return p.get('q') === 'Gamma' && p.get('status') === 'open' && !document.querySelector('#main').hasAttribute('aria-busy')
        && !!document.querySelector('#main [data-row-id="${OLD_ID}"]'); })()`, 'Enter search keeps condition');
    searched = await evaluate(`({
      oldRow: Boolean(document.querySelector('#main [data-row-id="${OLD_ID}"]')),
      recent: Boolean(document.querySelector('#main [data-row-id="${RECENT_ID}"]')),
      chips: document.querySelector('#main .condition-chips')?.innerText ?? '',
    })`);
    assert.equal(searched.oldRow, true);
    assert.equal(searched.recent, false);
    assert.match(searched.chips, /ステータス: 未対応/);

    // IME composition Enter leaves the current search alone.
    const hashBeforeComposition = await evaluate(`location.hash`);
    await evaluate(`(() => {
      const input = document.querySelector('#filters input[name="q"]');
      input.focus();
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
    })()`);
    await sleep(120);
    assert.equal(await evaluate(`location.hash`), hashBeforeComposition);

    await rerender(() => click('#main .condition-chip'));
    await until(`location.hash === '#tickets?queue=all&q=Gamma' || (() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? ''); return p.get('q') === 'Gamma' && !p.has('status'); })()`, 'remove one chip');
    await until(`!document.querySelector('#main .condition-chips') && !document.querySelector('#main').hasAttribute('aria-busy')`, 'chips removed');
    const afterChip = await evaluate(`(() => { const p = new URLSearchParams(location.hash.split('?')[1] ?? ''); return { q: p.get('q'), status: p.get('status'), recent: Boolean(document.querySelector('#main [data-row-id="${RECENT_ID}"]')) }; })()`);
    assert.equal(afterChip.q, 'Gamma');
    assert.equal(afterChip.status, null);
    assert.equal(afterChip.recent, false);

    await click('#filters .condition-toggle');
    await until(`!!document.querySelector('#ticket-conditions:popover-open')`, 'condition popover again');
    await setSelect('#ticket-conditions select[name="status"]', 'open');
    await rerender(() => click('#ticket-conditions .condition-actions .button.primary'));
    await until(`location.hash.includes('status=open') && !!document.querySelector('#main .condition-chips')`, 'condition renewed');
    await rerender(() => click('#main .condition-reset'));
    await until(`!document.querySelector('#main .condition-chips') && !document.querySelector('#main').hasAttribute('aria-busy')`, 'clear all conditions');
    const resetState = await evaluate(`(() => {
      const p = new URLSearchParams(location.hash.split('?')[1] ?? '');
      return { q: p.get('q'), status: p.get('status'),
        recent: Boolean(document.querySelector('#main [data-row-id="${RECENT_ID}"]')),
        pending: Boolean(document.querySelector('#main [data-row-id="${PENDING_ID}"]')) };
    })()`);
    assert.equal(resetState.q, 'Gamma');
    assert.equal(resetState.status, null);
    assert.equal(resetState.recent, false);

    // Open the recent ticket detail: avatar beside the assigned name in the
    // action row, conventional times plus the quiet relative parenthesis.
    await go('#tickets');
    await until(`location.hash === '#tickets' && !document.querySelector('#main').hasAttribute('aria-busy')
      && !!document.querySelector('#main [data-row-id="${RECENT_ID}"] [data-open]')`, 'clean list for detail');
    await click(`#main [data-row-id="${RECENT_ID}"] [data-open]`);
    await until(`!document.querySelector('#item-detail').hidden
      && document.querySelector('#item-detail .detail-head h2')?.innerText === ${JSON.stringify(RECENT_TITLE)}
      && document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'recent detail');
    const detailAvatar = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const avatar = panel.querySelector('.detail-head .actionbar-assignee .person-avatar');
      const listAvatar = document.querySelector('#main [data-row-id="${RECENT_ID}"] .ticket-assignee .person-avatar');
      const reply = panel.querySelector('[data-ticket-conversation] [data-conversation-history]');
      const overview = panel.querySelector('[data-ticket-section="overview"]');
      const replyTime = reply?.querySelector('time');
      const replyNote = reply?.querySelector('.ago-note');
      const overviewNote = overview?.querySelector('.ago-note');
      return {
        actionName: panel.querySelector('.detail-head .actionbar-assignee')?.innerText ?? '',
        avatar: avatar ? { text: avatar.textContent, tone: avatar.dataset.tone, hidden: avatar.getAttribute('aria-hidden'), style: avatar.getAttribute('style') } : null,
        listTone: listAvatar?.dataset.tone ?? '',
        replyTime: replyTime?.textContent ?? '',
        replyDatetime: replyTime?.getAttribute('datetime') ?? '',
        replyNote: replyNote?.textContent ?? '',
        overviewNote: overviewNote?.textContent ?? '',
        replyNoteAfterTime: Boolean(replyTime && replyNote && (replyTime.compareDocumentPosition(replyNote) & Node.DOCUMENT_POSITION_FOLLOWING)),
        overviewNoteAfterTime: Boolean(overview?.querySelector('time') && overviewNote
          && (overview.querySelector('time').compareDocumentPosition(overviewNote) & Node.DOCUMENT_POSITION_FOLLOWING)),
      };
    })()`);
    assert.match(detailAvatar.actionName, /青木 直樹/);
    assert.equal(detailAvatar.avatar?.text, '青');
    assert.equal(detailAvatar.avatar?.hidden, 'true');
    assert.equal(detailAvatar.avatar?.style, null);
    assert.equal(detailAvatar.avatar?.tone, detailAvatar.listTone);
    assert.match(detailAvatar.replyNote, /^（\d+分前）$/);
    assert.match(detailAvatar.overviewNote, /^（\d+分前）$/);
    assert.equal(detailAvatar.replyNoteAfterTime, true);
    assert.equal(detailAvatar.overviewNoteAfterTime, true);
    assert.ok(detailAvatar.replyDatetime);
    assert.ok(detailAvatar.replyTime.length > 0 && !detailAvatar.replyTime.startsWith('（'));

    // Live clock: the single interval callback updates only the text nodes,
    // without fetch, focus/scroll changes, DOM replacement or live regions.
    await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const main = document.querySelector('#main');
      const target = panel.querySelector('#reply textarea[name="body"]');
      target.focus();
      main.scrollTop = Math.min(200, Math.max(0, main.scrollHeight - main.clientHeight));
      panel.scrollTop = Math.min(120, Math.max(0, panel.scrollHeight - panel.clientHeight));
      const listTime = main.querySelector('[data-row-id="${RECENT_ID}"] time[data-ago-time]');
      const note = panel.querySelector('[data-ticket-conversation] .ago-note');
      const overviewNote = panel.querySelector('[data-ticket-section="overview"] .ago-note');
      window.__live = {
        listTime, note, overviewNote,
        listText: listTime?.textContent ?? '', noteText: note?.textContent ?? '', overviewText: overviewNote?.textContent ?? '',
        scrollMain: main.scrollTop, scrollPanel: panel.scrollTop, scrollEvents: 0, mutations: [],
      };
      main.addEventListener('scroll', () => { window.__live.scrollEvents += 1; });
      panel.addEventListener('scroll', () => { window.__live.scrollEvents += 1; });
      window.__mut = new MutationObserver((records) => {
        for (const record of records) {
          window.__live.mutations.push({ type: record.type, added: record.addedNodes.length, removed: record.removedNodes.length });
        }
      });
      for (const element of [listTime, note, overviewNote]) {
        if (element) window.__mut.observe(element, { childList: true, subtree: true, characterData: true });
      }
      window.__fetchCount = 0;
      const real = window.fetch;
      window.fetch = (...args) => { window.__fetchCount += 1; return real(...args); };
    })()`);
    await sleep(100);
    await evaluate(`(() => {
      const main = document.querySelector('#main');
      const panel = document.querySelector('#item-detail');
      window.__live.scrollMain = main.scrollTop;
      window.__live.scrollPanel = panel.scrollTop;
      window.__live.scrollEvents = 0;
      window.__live.mutations.length = 0;
    })()`);
    assert.equal(await evaluate(`window.__intervals.filter((entry) => entry.ms === 60000).length`), 1,
      'one shared 60-second timer');
    const unchangedTick = await evaluate(`(() => {
      window.__intervals.find((entry) => entry.ms === 60000).fn();
      return { mutations: window.__live.mutations.length, fetch: window.__fetchCount };
    })()`);
    assert.equal(unchangedTick.mutations, 0, 'unchanged labels are not written');
    assert.equal(unchangedTick.fetch, 0);

    const advancedTick = await evaluate(`(() => {
      window.__dateOffset += 10 * 60_000;
      window.__intervals.find((entry) => entry.ms === 60000).fn();
      const live = window.__live;
      return {
        listText: live.listTime.textContent, noteText: live.note.textContent, overviewText: live.overviewNote.textContent,
        sameList: live.listTime === document.querySelector('#main [data-row-id="${RECENT_ID}"] time[data-ago-time]'),
        sameNote: live.note === document.querySelector('#item-detail [data-ticket-conversation] .ago-note'),
        sameOverview: live.overviewNote === document.querySelector('#item-detail [data-ticket-section="overview"] .ago-note'),
        fetch: window.__fetchCount,
        active: document.activeElement?.tagName, activeName: document.activeElement?.name,
        scrollMain: document.querySelector('#main').scrollTop,
        scrollPanel: document.querySelector('#item-detail').scrollTop,
        scrollEvents: live.scrollEvents,
        listAriaLive: Boolean(live.listTime.closest('[aria-live]')),
        noteAriaLive: Boolean(live.note.closest('[aria-live]')),
      };
    })()`);
    await sleep(60);
    const liveMutations = await evaluate(`window.__live.mutations`);
    assert.notEqual(advancedTick.listText, await evaluate(`window.__live.listText`));
    assert.match(advancedTick.listText, /\d+分前$/);
    assert.match(advancedTick.noteText, /^（\d+分前）$/);
    assert.match(advancedTick.overviewText, /^（\d+分前）$/);
    assert.notEqual(advancedTick.noteText, await evaluate(`window.__live.noteText`));
    assert.notEqual(advancedTick.overviewText, await evaluate(`window.__live.overviewText`));
    assert.equal(advancedTick.sameList, true);
    assert.equal(advancedTick.sameNote, true);
    assert.equal(advancedTick.sameOverview, true);
    assert.equal(advancedTick.fetch, 0);
    assert.equal(advancedTick.active, 'TEXTAREA');
    assert.equal(advancedTick.activeName, 'body');
    assert.equal(advancedTick.scrollMain, await evaluate(`window.__live.scrollMain`));
    assert.equal(advancedTick.scrollPanel, await evaluate(`window.__live.scrollPanel`));
    assert.equal(advancedTick.scrollEvents, 0);
    assert.equal(advancedTick.listAriaLive, false);
    assert.equal(advancedTick.noteAriaLive, false);
    assert.ok(liveMutations.length >= 3, `mutations ${JSON.stringify(liveMutations)}`);
    assert.ok(liveMutations.every((record) => record.type === 'characterData' && record.added === 0 && record.removed === 0),
      JSON.stringify(liveMutations));

    // Hidden tabs do not update; becoming visible again catches up.
    const hidden = await evaluate(`(() => {
      window.__vis = 'hidden';
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__vis });
      window.__dateOffset += 5 * 60_000;
      const before = window.__live.listTime.textContent;
      window.__intervals.find((entry) => entry.ms === 60000).fn();
      return { before, after: window.__live.listTime.textContent };
    })()`);
    assert.equal(hidden.after, hidden.before);
    const visible = await evaluate(`(() => new Promise((resolve) => {
      window.__vis = 'visible';
      const before = window.__live.listTime.textContent;
      document.dispatchEvent(new Event('visibilitychange'));
      setTimeout(() => resolve({ before, after: window.__live.listTime.textContent }), 0);
    }))()`);
    assert.notEqual(visible.after, visible.before);
    assert.match(visible.after, /\d+分前$/);
    const restoredVisibility = await evaluate(`(() => { delete document.visibilityState; return document.visibilityState; })()`);
    assert.ok(['visible', 'hidden'].includes(restoredVisibility));

    // Crossing seven days switches the list back to the conventional date and
    // removes the detail parenthesis while keeping the time element.
    const weekly = await evaluate(`(() => {
      window.__dateOffset += 8 * 24 * 60 * 60_000;
      window.__intervals.find((entry) => entry.ms === 60000).fn();
      const live = window.__live;
      return {
        listText: live.listTime.textContent,
        title: live.listTime.getAttribute('title'),
        noteText: live.note.textContent,
        overviewText: live.overviewNote.textContent,
        connected: live.listTime.isConnected,
      };
    })()`);
    assert.equal(weekly.listText, weekly.title);
    assert.equal(weekly.noteText, '');
    assert.equal(weekly.overviewText, '');
    assert.equal(weekly.connected, true);
    await evaluate(`window.__dateOffset = 0`);

    // Old detail times keep only the conventional datetime, no parenthesis.
    await click('#item-detail [data-action="close-detail"]');
    await until(`document.querySelector('#item-detail').hidden`, 'close recent detail');
    await click(`#main [data-row-id="${OLD_ID}"] [data-open]`);
    await until(`!document.querySelector('#item-detail').hidden
      && document.querySelector('#item-detail .detail-head h2')?.innerText === ${JSON.stringify(OLD_TITLE)}`, 'old detail');
    const oldDetail = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      return {
        overviewNote: Boolean(panel.querySelector('[data-ticket-section="overview"] .ago-note')),
        replyNote: Boolean(panel.querySelector('[data-ticket-conversation] .ago-note')),
        replyTime: Boolean(panel.querySelector('[data-ticket-conversation] time')),
      };
    })()`);
    assert.equal(oldDetail.overviewNote, false);
    assert.equal(oldDetail.replyNote, false);
    assert.equal(oldDetail.replyTime, true);
    await click('#item-detail [data-action="close-detail"]');
    await until(`document.querySelector('#item-detail').hidden`, 'close old detail');

    // Opening the list/detail repeatedly does not create another timer.
    await go('#home');
    await until(`location.hash === '#home' && !document.querySelector('#main').hasAttribute('aria-busy')`, 'home');
    await go('#tickets');
    await until(`location.hash === '#tickets' && !document.querySelector('#main').hasAttribute('aria-busy')
      && !!document.querySelector('#main [data-row-id="${RECENT_ID}"]')`, 'list again');
    await click(`#main [data-row-id="${RECENT_ID}"] [data-open]`);
    await until(`!document.querySelector('#item-detail').hidden`, 'reopen detail');
    await click('#item-detail [data-action="close-detail"]');
    await until(`document.querySelector('#item-detail').hidden`, 'close reopen detail');
    assert.equal(await evaluate(`window.__intervals.filter((entry) => entry.ms === 60000).length`), 1,
      'one timer after repeated navigation');

    // Accepting a ticket changes its avatar in the list and the detail in place.
    const beforeAccept = await evaluate(`(() => {
      const row = document.querySelector('#main [data-row-id="${ACCEPT_ID}"]');
      return {
        rowAvatar: Boolean(row?.querySelector('.ticket-assignee .person-avatar')),
        rowText: row?.innerText ?? '',
      };
    })()`);
    assert.equal(beforeAccept.rowAvatar, false);
    await click(`#main [data-row-id="${ACCEPT_ID}"] [data-open]`);
    await until(`!document.querySelector('#item-detail').hidden
      && document.querySelector('#item-detail .detail-head h2')?.innerText === ${JSON.stringify(ACCEPT_TITLE)}
      && !!document.querySelector('#item-detail [data-action="accept-ticket"]')`, 'accept target detail');
    assert.equal(await evaluate(`Boolean(document.querySelector('#item-detail .actionbar-assignee .person-avatar'))`), false);
    assert.match(await evaluate(`document.querySelector('#item-detail .actionbar-assignee')?.innerText ?? ''`), /未割当/);
    await click('#item-detail [data-action="accept-ticket"]');
    await until(`(() => {
      const panel = document.querySelector('#item-detail');
      const action = panel.querySelector('.actionbar-assignee .person-avatar');
      const row = document.querySelector('#main [data-row-id="${ACCEPT_ID}"] .ticket-assignee .person-avatar');
      return action && row && panel.querySelector('.actionbar-assignee')?.innerText.includes('青木 直樹')
        && document.querySelector('#main [data-row-id="${ACCEPT_ID}"]')?.innerText.includes('青木 直樹')
        && !panel.querySelector('.ticket-actionbar').hasAttribute('data-busy');
    })()`, 'accepted in place');
    const accepted = await evaluate(`(() => {
      const detailAvatar = document.querySelector('#item-detail .actionbar-assignee .person-avatar');
      const rowAvatar = document.querySelector('#main [data-row-id="${ACCEPT_ID}"] .ticket-assignee .person-avatar');
      return {
        detailText: detailAvatar?.textContent, rowText: rowAvatar?.textContent,
        detailTone: detailAvatar?.dataset.tone, rowTone: rowAvatar?.dataset.tone,
        detailStyle: detailAvatar?.getAttribute('style'), rowStyle: rowAvatar?.getAttribute('style'),
      };
    })()`);
    assert.equal(accepted.detailText, '青');
    assert.equal(accepted.rowText, '青');
    assert.equal(accepted.detailTone, accepted.rowTone);
    assert.equal(accepted.detailStyle, null);
    assert.equal(accepted.rowStyle, null);
    await click('#item-detail [data-action="close-detail"]');
    await until(`document.querySelector('#item-detail').hidden`, 'close accepted detail');

    // Requester list: same toolbar/search layout, no bulk controls, and the
    // ticket information's text assignee carries the avatar.
    await login('requester');
    await cdp.send('Page.navigate', { url: `${origin}/?as=requester#tickets` });
    await until(`document.readyState === 'complete' && location.hash === '#tickets'
      && !document.querySelector('#main').hasAttribute('aria-busy')
      && !!document.querySelector('#main .ticket-list-bar #filters')`, 'requester list');
    const requesterList = await evaluate(`(() => {
      const main = document.querySelector('#main');
      return {
        bulk: Boolean(main.querySelector('[data-bulk-bar], [data-bulk-check]')),
        bar: Boolean(main.querySelector('.ticket-list-bar .ticket-views')),
        form: Boolean(main.querySelector('.ticket-list-bar #filters')),
        tabs: main.querySelectorAll('.ticket-views a').length,
      };
    })()`);
    assert.equal(requesterList.bulk, false);
    assert.equal(requesterList.bar, true);
    assert.equal(requesterList.form, true);
    assert.ok(requesterList.tabs >= 2);
    for (const width of [1440, 390, 320]) {
      await setViewport(width, width <= 720 ? 844 : 900);
      await sleep(60);
      const measure = await measureToolbar();
      assertToolbarFits(measure, `requester ${width}`);
      if (width <= 390) assert.ok(measure.views.bottom <= measure.form.top + 1, `requester ${width}: stacked`);
    }
    await setViewport(1440, 900);
    await sleep(60);
    await click('#main [data-row-id="c0000000-0000-4000-8000-000000000001"] [data-open]');
    await until(`!document.querySelector('#item-detail').hidden
      && !!document.querySelector('#item-detail [data-ticket-info] .ticket-assignee .person-avatar')`, 'requester detail info avatar');
    const infoAvatar = await evaluate(`(() => {
      const info = document.querySelector('#item-detail [data-ticket-info]');
      const avatar = info.querySelector('.ticket-assignee .person-avatar');
      const name = info.querySelector('.ticket-assignee > span:last-child');
      return {
        avatar: avatar?.textContent, tone: avatar?.dataset.tone, hidden: avatar?.getAttribute('aria-hidden'),
        style: avatar?.getAttribute('style'), name: name?.textContent,
        text: info.querySelector('.ticket-assignee')?.innerText ?? '',
        actionAvatar: Boolean(document.querySelector('#item-detail .detail-head .actionbar-assignee .person-avatar')),
      };
    })()`);
    assert.equal(infoAvatar.avatar, '青');
    assert.equal(infoAvatar.name, '青木 直樹');
    assert.match(infoAvatar.text, /青木 直樹/);
    assert.equal(infoAvatar.hidden, 'true');
    assert.equal(infoAvatar.style, null);
    assert.equal(infoAvatar.actionAvatar, true);

    // English + dark: toolbar copy, relative labels and contrast in both themes.
    await login('admin');
    await cdp.send('Page.navigate', { url: `${origin}/?as=admin#tickets` });
    await until(`document.readyState === 'complete' && location.hash === '#tickets'
      && !document.querySelector('#main').hasAttribute('aria-busy')
      && !!document.querySelector('#main .ticket-list-bar #filters')`, 'admin list');
    await evaluate(`import('/ui.js').then((module) => module.loadLanguage('en'))`);
    await go('#home');
    await until(`location.hash === '#home' && !document.querySelector('#main').hasAttribute('aria-busy')`, 'english home');
    await go('#tickets');
    await until(`location.hash === '#tickets' && !document.querySelector('#main').hasAttribute('aria-busy')
      && !!document.querySelector('#main .ticket-list-bar #filters')
      && document.querySelector('#filters .condition-toggle')?.innerText.includes('Conditions')`, 'english tickets');
    const english = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const form = main.querySelector('#filters');
      const recentTime = main.querySelector('[data-row-id="${RECENT_ID}"] time[data-ago-time]');
      return {
        formLabel: form.getAttribute('aria-label'),
        inputPlaceholder: form.querySelector('input[name="q"]')?.getAttribute('placeholder'),
        inputLabel: form.querySelector('input[name="q"]')?.getAttribute('aria-label'),
        submitLabel: form.querySelector('.search-submit')?.getAttribute('aria-label'),
        toggle: form.querySelector('.condition-toggle')?.innerText ?? '',
        tabs: main.querySelector('.ticket-views')?.innerText ?? '',
        timeText: recentTime?.textContent ?? '',
        timeTitle: recentTime?.getAttribute('title') ?? '',
      };
    })()`);
    assert.equal(english.formLabel, 'Search');
    assert.equal(english.inputPlaceholder, 'Subject or ticket number');
    assert.equal(english.inputLabel, 'Subject or ticket number');
    assert.equal(english.submitLabel, 'Search');
    assert.match(english.toggle, /Conditions/);
    assert.doesNotMatch(english.tabs, /[\u3040-\u30ff\u4e00-\u9faf]/);
    assert.match(english.timeText, /\d+ min ago$|just now$/);
    assert.ok(english.timeTitle.length > 0);
    await setViewport(1440, 900);
    await sleep(60);
    let englishGeometry = await measureToolbar();
    assertToolbarFits(englishGeometry, 'english 1440');
    assert.ok(sameRow(englishGeometry.views, englishGeometry.form), 'english wide row');
    await evaluate(`document.documentElement.dataset.theme = 'dark'`);
    const palette = await evaluate(`(() => {
      const sample = () => [0, 1, 2, 3, 4, 5].map((tone) => {
        const element = document.createElement('span');
        element.className = 'person-avatar';
        element.dataset.tone = String(tone);
        element.textContent = 'A';
        document.querySelector('#main').append(element);
        const style = getComputedStyle(element);
        const result = { tone, background: style.backgroundColor, color: style.color, inline: element.getAttribute('style') };
        element.remove();
        return result;
      });
      document.documentElement.dataset.theme = 'light';
      const light = sample();
      document.documentElement.dataset.theme = 'dark';
      const dark = sample();
      const actual = document.querySelector('#main .person-avatar');
      return {
        light, dark,
        actual: actual ? { background: getComputedStyle(actual).backgroundColor, color: getComputedStyle(actual).color, inline: actual.getAttribute('style') } : null,
      };
    })()`);
    for (const [theme, entries] of [['light', palette.light], ['dark', palette.dark]]) {
      assert.equal(entries.length, 6, theme);
      for (const entry of entries) {
        assert.equal(entry.inline, null);
        assert.ok(rgbContrast(entry.color, entry.background) >= 4.5,
          `${theme} tone ${entry.tone}: ${entry.color} on ${entry.background}`);
      }
    }
    assert.ok(palette.actual);
    assert.equal(palette.actual.inline, null);
    assert.ok(rgbContrast(palette.actual.color, palette.actual.background) >= 4.5);
    await setViewport(390, 844);
    await sleep(60);
    englishGeometry = await measureToolbar();
    assertToolbarFits(englishGeometry, 'english dark 390');
    assert.ok(englishGeometry.views.bottom <= englishGeometry.form.top + 1, 'english 390 stacked');
    await sleep(80);
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    await rm(profile, { recursive: true, force: true });
  }
});
