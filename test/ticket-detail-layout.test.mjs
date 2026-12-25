// UX-6B: fixed ticket detail heading, denser section order and responsive
// detail layout verified in real Chrome.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { site } from './company-helpers.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

const INCIDENT_ID = 'c0000000-0000-4000-8000-000000000006';

function helpers(cdp) {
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
    throw new Error(`${label} timed out: ${last?.message ?? ''}\n${await describePage(evaluate)}`);
  };
  const setViewport = async (width, height = 900) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await until(`innerWidth === ${width} && innerHeight === ${height}`, `viewport ${width}x${height}`);
  };
  const login = async (origin, persona) => {
    await evaluate(`fetch('/api/v1/local/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ persona: ${JSON.stringify(persona)} }) }).then((response) => response.status)`);
  };
  return { evaluate, until, setViewport, login };
}

test('ticket detail keeps a fixed heading, reordered dense sections and fits every width', {
  timeout: 300_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha');
  const origin = s.origin;
  const now = new Date().toISOString();
  const longTitle = '社内ネットワークの接続設定と認証エラーについて詳しく確認したいとても長い件名'.repeat(5);
  const longId = 'e6b00000-0000-4000-8000-000000000001';
  await s.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    longId, 'requester', longTitle, '長い件名の見出し確認用チケットです。', 'other',
    2, 2, 'open', 'helpdesk', 'agent', '', now, now, null, 'incident',
  ).run();
  const profile = await mkdtemp(join(tmpdir(), 'surf-ticket-detail-layout-'));
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const { evaluate, until, setViewport, login } = helpers(cdp);
    await cdp.send('Page.navigate', { url: origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await setViewport(1440, 900);
    await login(origin, 'admin');
    await cdp.send('Page.navigate', { url: `${origin}/?as=admin#tickets` });
    await until(`!document.querySelector('#main').hasAttribute('aria-busy') &&
      !!document.querySelector('#main [data-row-id="${INCIDENT_ID}"] [data-open]')`, 'ticket list');

    // Delay the SLA response to prove the fixed heading does not jump when
    // deadlines arrive.
    await evaluate(`(() => {
      window.__slaGate = new Promise((resolve) => { window.__releaseSla = resolve; });
      window.__realFetch = window.fetch;
      window.fetch = async (url, init) => {
        if (String(url).includes('/tickets/${INCIDENT_ID}/sla')) await window.__slaGate;
        return window.__realFetch(url, init);
      };
    })()`);
    await evaluate(`document.querySelector('#main [data-row-id="${INCIDENT_ID}"] [data-open]').click()`);
    await until(`!document.querySelector('#item-detail').hidden &&
      !!document.querySelector('#item-detail [data-ticket-deadlines]') &&
      !!document.querySelector('#item-detail [data-ticket-status-group]')`, 'detail open');
    const heightBeforeDeadlines = await evaluate(`Math.round(document.querySelector('#item-detail .detail-head').getBoundingClientRect().height)`);
    await evaluate(`window.__releaseSla()`);
    await until(`!!document.querySelector('#item-detail [data-ticket-deadlines] .deadline-item') &&
      !!document.querySelector('#item-detail [data-sla-ticket]')`, 'deadlines arrived');
    await until(`document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'quick form ready');
    await evaluate(`window.fetch = window.__realFetch`);
    const heightAfterDeadlines = await evaluate(`Math.round(document.querySelector('#item-detail .detail-head').getBoundingClientRect().height)`);
    assert.ok(Math.abs(heightAfterDeadlines - heightBeforeDeadlines) <= 2,
      `header height must not jump when deadlines arrive: ${heightBeforeDeadlines} -> ${heightAfterDeadlines}`);

    // Fixed heading content and focus.
    const header = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const head = panel.querySelector('.detail-head');
      const h2 = head.querySelector('h2');
      const status = head.querySelector('.detail-status .ticket-actionbar');
      const close = head.querySelector('[data-action="close-detail"]');
      return {
        kind: head.querySelector('.detail-kind').innerText.replace(/\\s+/g, ' ').trim(),
        title: h2.innerText,
        titleAttr: h2.title,
        h2Count: head.querySelectorAll('h2').length,
        statusInHead: Boolean(status),
        statusButtons: status ? status.querySelectorAll('[data-ticket-status]').length : 0,
        closeVisible: close.getBoundingClientRect().width > 0 && close.getBoundingClientRect().height > 0,
        focused: document.activeElement === h2,
        focusTag: document.activeElement?.tagName,
        slot: Boolean(panel.querySelector('.detail-body [data-ticket-info]')),
      };
    })()`);
    assert.match(header.kind, /チケット詳細/);
    assert.match(header.kind, /INC-0006/);
    assert.equal(header.title, '社内 DNS の設定を確認');
    assert.equal(header.titleAttr, header.title);
    assert.equal(header.h2Count, 1);
    assert.equal(header.statusInHead, true);
    assert.ok(header.statusButtons > 0);
    assert.equal(header.closeVisible, true);
    assert.equal(header.focused, true, `opening focuses the header h2 (${header.focusTag})`);
    assert.equal(header.slot, true);

    // At 1440x900, description, ticket information and conversation heading are
    // all visible without scrolling, and the reordered body is shorter.
    const layout = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const pr = panel.getBoundingClientRect();
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.top >= pr.top - 1 && r.top < pr.bottom && r.bottom <= pr.bottom + 1;
      };
      const description = panel.querySelector('[data-ticket-detail] .body-text');
      const info = panel.querySelector('[data-ticket-detail] [data-ticket-info]');
      const infoHeading = info.querySelector('h2');
      const conversation = panel.querySelector('[data-ticket-detail] [data-ticket-conversation]');
      const conversationHeading = conversation.querySelector('.conversation-heading h2');
      const flow = panel.querySelector('[data-ticket-detail]');
      const extras = panel.querySelector('[data-ticket-extras]');
      const children = [...flow.children];
      const order = [
        children.findIndex((el) => el.contains(description)),
        children.indexOf(info),
        children.indexOf(conversation),
      ];
      const attachments = extras.querySelector('[data-ticket-attachments]');
      const related = [...extras.querySelectorAll('h2')].find((el) => el.innerText.includes('関連資産'))?.closest('section');
      const sla = extras.querySelector('[data-sla-ticket]');
      const positions = [attachments, related, sla].map((el) => el ? (attachments.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 : false);
      const inDocumentOrder = (a, b) => Boolean(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
      return {
        scrollTop: panel.scrollTop,
        scrollHeight: panel.scrollHeight,
        descriptionVisible: visible(description),
        infoVisible: visible(infoHeading),
        conversationVisible: visible(conversationHeading),
        order,
        extrasAfterConversation: inDocumentOrder(flow, extras),
        extrasOrder: inDocumentOrder(attachments, related) && inDocumentOrder(related, sla),
        extraPositions: positions,
        flowChildren: children.map((el) => el.className),
      };
    })()`);
    assert.equal(layout.scrollTop, 0);
    assert.equal(layout.descriptionVisible, true, JSON.stringify(layout));
    assert.equal(layout.infoVisible, true, JSON.stringify(layout));
    assert.equal(layout.conversationVisible, true, JSON.stringify(layout));
    assert.ok(layout.order[0] < layout.order[1] && layout.order[1] < layout.order[2], JSON.stringify(layout.order));
    assert.equal(layout.extrasAfterConversation, true);
    assert.equal(layout.extrasOrder, true, JSON.stringify(layout));
    assert.ok(layout.scrollHeight < 2500, `panel is shorter than before: ${layout.scrollHeight}`);

    // Scrolling to the bottom keeps the reference, title, state/actions and close control visible.
    const fixed = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      panel.scrollTop = panel.scrollHeight;
      const pr = panel.getBoundingClientRect();
      const within = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top >= pr.top - 1 && r.bottom <= pr.bottom + 1;
      };
      const head = panel.querySelector('.detail-head');
      return {
        scrollTop: panel.scrollTop,
        ref: within(panel.querySelector('.detail-kind')),
        title: within(head.querySelector('h2')),
        status: within(panel.querySelector('.ticket-actionbar')),
        close: within(panel.querySelector('[data-action="close-detail"]')),
        kind: panel.querySelector('.detail-kind').innerText.replace(/\\s+/g, ' ').trim(),
      };
    })()`);
    assert.ok(fixed.scrollTop > 500, `panel scrolled: ${fixed.scrollTop}`);
    assert.equal(fixed.ref, true);
    assert.match(fixed.kind, /INC-0006/);
    assert.equal(fixed.title, true);
    assert.equal(fixed.status, true);
    assert.equal(fixed.close, true);

    // Widths: no sideways overflow; info switches columns by the panel's inner
    // width; quick selects stay in one or two rows when wide; phone moves the
    // action bar into the scrolling body and keeps only the one-line heading.
    for (const width of [1440, 1101, 1000, 390, 320]) {
      const height = width <= 720 ? 844 : 900;
      await setViewport(width, height);
      await until(width <= 720
        ? `document.querySelector('#item-detail .detail-status')?.parentElement?.classList.contains('detail-body')`
        : `document.querySelector('#item-detail .detail-status')?.parentElement?.classList.contains('detail-head')`, `status placement ${width}`);
      await sleep(60);
      const fit = await evaluate(`(() => {
        const panel = document.querySelector('#item-detail');
        const body = panel.querySelector('.detail-body');
        const flow = panel.querySelector('[data-ticket-detail]');
        const info = panel.querySelector('[data-ticket-info]');
        const dl = info.querySelector('dl');
        const columns = getComputedStyle(dl).gridTemplateColumns.trim().split(/\\s+/).length;
        const labelTops = [...document.querySelectorAll('#quick-manage-ticket .quick-manage-grid label')]
          .map((el) => Math.round(el.getBoundingClientRect().top));
        const rows = new Set(labelTops).size;
        const head = panel.querySelector('.detail-head');
        const titleRow = panel.querySelector('.detail-title-row');
        return {
          docOverflow: document.documentElement.scrollWidth - innerWidth,
          panelOverflow: panel.scrollWidth - panel.clientWidth,
          bodyOverflow: body.scrollWidth - body.clientWidth,
          flowWidth: Math.round(flow.getBoundingClientRect().width),
          columns,
          quickRows: rows,
          statusParent: panel.querySelector('.detail-status')?.parentElement?.className ?? '',
          kindLabel: panel.querySelector('.detail-kind b') ? getComputedStyle(panel.querySelector('.detail-kind b')).display : 'none',
          titleWhiteSpace: getComputedStyle(head.querySelector('h2')).whiteSpace,
          titleOverflow: getComputedStyle(head.querySelector('h2')).textOverflow,
          headerH: Math.round((${width} <= 720 ? titleRow : head).getBoundingClientRect().height),
          cap: Math.floor(innerHeight / 3),
        };
      })()`);
      assert.ok(fit.docOverflow <= 0, `${width}: page sideways overflow ${fit.docOverflow}`);
      assert.ok(fit.panelOverflow <= 1, `${width}: panel sideways overflow ${fit.panelOverflow}`);
      assert.ok(fit.bodyOverflow <= 1, `${width}: body sideways overflow ${fit.bodyOverflow}`);
      if (width <= 720) {
        assert.match(fit.statusParent, /detail-body/);
        assert.equal(fit.kindLabel, 'none');
        assert.equal(fit.titleWhiteSpace, 'nowrap');
        assert.equal(fit.titleOverflow, 'ellipsis');
        assert.ok(fit.headerH <= fit.cap, `${width}: fixed title height ${fit.headerH} exceeds ${fit.cap}`);
      } else {
        assert.match(fit.statusParent, /detail-head/);
        assert.ok(fit.headerH <= fit.cap, `${width}: fixed heading height ${fit.headerH} exceeds ${fit.cap}`);
        if (width >= 1000) assert.ok(fit.quickRows <= 2, `${width}: quick selects use ${fit.quickRows} rows`);
        if (fit.flowWidth >= 600) assert.equal(fit.columns, 2, `${width}: info columns at ${fit.flowWidth}`);
        else assert.equal(fit.columns, 1, `${width}: info columns at ${fit.flowWidth}`);
      }
    }
    await setViewport(1000, 900);
    await sleep(100);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('#item-detail [data-ticket-info] dl')).gridTemplateColumns.trim().split(/\\s+/).length`), 1);
    await setViewport(1440, 900);
    await sleep(100);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('#item-detail [data-ticket-info] dl')).gridTemplateColumns.trim().split(/\\s+/).length`), 2);

    // On phones the one-line heading stays fixed while the action bar scrolls
    // away with the body.
    await setViewport(390, 844);
    await until(`document.querySelector('#item-detail .detail-status')?.parentElement?.classList.contains('detail-body')`, 'phone status in body');
    const phoneScroll = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const status = panel.querySelector('.detail-status');
      panel.scrollTop = panel.scrollHeight;
      const pr = panel.getBoundingClientRect();
      const head = panel.querySelector('.detail-head').getBoundingClientRect();
      const h2 = panel.querySelector('.detail-head h2').getBoundingClientRect();
      const ref = panel.querySelector('.detail-kind .mono').getBoundingClientRect();
      const back = panel.querySelector('[data-action="close-detail"]').getBoundingClientRect();
      const sr = status.getBoundingClientRect();
      const within = (r) => r.width > 0 && r.height > 0 && r.top >= pr.top - 1 && r.bottom <= pr.bottom + 1;
      const result = {
        scrollTop: panel.scrollTop,
        head: within(head), h2: within(h2), ref: within(ref), back: within(back),
        statusScrolledAway: sr.bottom <= pr.top + 1,
        backLabel: panel.querySelector('.back').innerText.trim(),
        overflow: panel.scrollWidth - panel.clientWidth,
      };
      panel.scrollTop = 0;
      return result;
    })()`);
    assert.ok(phoneScroll.scrollTop > 500, JSON.stringify(phoneScroll));
    assert.equal(phoneScroll.head, true, JSON.stringify(phoneScroll));
    assert.equal(phoneScroll.h2, true, JSON.stringify(phoneScroll));
    assert.equal(phoneScroll.ref, true, JSON.stringify(phoneScroll));
    assert.equal(phoneScroll.back, true, JSON.stringify(phoneScroll));
    assert.equal(phoneScroll.statusScrolledAway, true, JSON.stringify(phoneScroll));
    assert.equal(phoneScroll.backLabel, '戻る');
    assert.ok(phoneScroll.overflow <= 1);
    await setViewport(390, 450);
    await sleep(80);
    const phoneLow = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      return {
        head: Math.round(panel.querySelector('.detail-head').getBoundingClientRect().height),
        cap: Math.floor(innerHeight / 3),
      };
    })()`);
    assert.ok(phoneLow.head <= phoneLow.cap, JSON.stringify(phoneLow));
    await setViewport(1440, 900);
    await evaluate(`document.querySelector('#item-detail').scrollTop = 0`);

    // Low viewport height keeps the fixed desktop heading inside one third.
    await setViewport(1440, 500);
    await sleep(100);
    const low = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      return {
        head: Math.round(panel.querySelector('.detail-head').getBoundingClientRect().height),
        cap: Math.floor(innerHeight / 3),
        overflow: panel.scrollWidth - panel.clientWidth,
      };
    })()`);
    assert.ok(low.head <= low.cap, `low height heading ${low.head} exceeds ${low.cap}`);
    assert.ok(low.overflow <= 1);
    await setViewport(1440, 900);

    // Long titles use two lines with the full title in the title attribute
    // on desktop and one ellipsised line on phones.
    await evaluate(`location.hash = '#tickets?id=${longId}'`);
    await until(`!document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail .detail-head h2')?.title === ${JSON.stringify(longTitle)}`, 'long title detail');
    await until(`document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'long quick form');
    const longDesktop = await evaluate(`(() => {
      const h2 = document.querySelector('#item-detail .detail-head h2');
      const style = getComputedStyle(h2);
      const rect = h2.getBoundingClientRect();
      return {
        title: h2.title,
        clamp: style.webkitLineClamp,
        height: rect.height,
        lineHeight: parseFloat(style.lineHeight),
        scrollHeight: h2.scrollHeight,
        clientHeight: h2.clientHeight,
        overflow: document.querySelector('#item-detail').scrollWidth - document.querySelector('#item-detail').clientWidth,
      };
    })()`);
    assert.equal(longDesktop.title, longTitle);
    assert.equal(longDesktop.clamp, '2');
    assert.ok(longDesktop.height <= longDesktop.lineHeight * 2 + 2, JSON.stringify(longDesktop));
    assert.ok(longDesktop.scrollHeight > longDesktop.clientHeight, JSON.stringify(longDesktop));
    assert.ok(longDesktop.overflow <= 1);
    await setViewport(390, 844);
    await until(`document.querySelector('#item-detail .detail-status')?.parentElement?.classList.contains('detail-body')`, 'long mobile status');
    const longPhone = await evaluate(`(() => {
      const h2 = document.querySelector('#item-detail .detail-head h2');
      const style = getComputedStyle(h2);
      const rect = h2.getBoundingClientRect();
      return {
        title: h2.title,
        whiteSpace: style.whiteSpace,
        textOverflow: style.textOverflow,
        height: rect.height,
        lineHeight: parseFloat(style.lineHeight),
        overflow: document.querySelector('#item-detail').scrollWidth - document.querySelector('#item-detail').clientWidth,
        bodyOverflow: document.body.scrollWidth - innerWidth,
      };
    })()`);
    assert.equal(longPhone.title, longTitle);
    assert.equal(longPhone.whiteSpace, 'nowrap');
    assert.equal(longPhone.textOverflow, 'ellipsis');
    assert.ok(longPhone.height <= longPhone.lineHeight + 2, JSON.stringify(longPhone));
    assert.ok(longPhone.overflow <= 1 && longPhone.bodyOverflow <= 0, JSON.stringify(longPhone));

    // English uses the shared heading and translated status controls.
    await setViewport(1440, 900);
    await evaluate(`import('/ui.js').then((ui) => ui.loadLanguage('en'))`);
    await evaluate(`location.hash = '#tickets'`);
    await until(`location.hash === '#tickets' && !document.querySelector('#main').hasAttribute('aria-busy') &&
      !!document.querySelector('#main [data-row-id="${INCIDENT_ID}"] [data-open]')`, 'English list');
    await evaluate(`document.querySelector('#main [data-row-id="${INCIDENT_ID}"] [data-open]').click()`);
    await until(`!document.querySelector('#item-detail').hidden &&
      !!document.querySelector('#item-detail [data-ticket-info]') &&
      !!document.querySelector('#item-detail [data-ticket-status-group]') &&
      document.querySelector('#item-detail .detail-kind')?.innerText.includes('Ticket details')`, 'English detail');
    const english = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      return {
        lang: document.documentElement.lang,
        kind: panel.querySelector('.detail-kind').innerText.replace(/\\s+/g, ' ').trim(),
        title: panel.querySelector('.detail-head h2').innerText,
        tags: [...panel.querySelectorAll('[data-ticket-status]')].map((b) => b.innerText),
        edit: panel.querySelector('[data-action="manage-ticket"]')?.innerText,
        overflow: panel.scrollWidth - panel.clientWidth,
      };
    })()`);
    assert.equal(english.lang, 'en');
    assert.match(english.kind, /Ticket details/);
    assert.match(english.kind, /INC-0006/);
    assert.equal(english.title, '社内 DNS の設定を確認');
    assert.ok(english.tags.some((tag) => tag === 'Open'));
    assert.ok(english.tags.some((tag) => tag === 'Pending'));
    assert.ok(english.tags.some((tag) => tag === 'Resolved'));
    assert.equal(english.edit, 'Edit');
    assert.ok(english.overflow <= 1);
    await evaluate(`import('/ui.js').then((ui) => ui.loadLanguage('ja'))`);

    // Full-screen ticket view keeps the action bar at the top of the body,
    // the same order, the existing cards and no sideways overflow.
    await evaluate(`location.hash = '#ticket/${INCIDENT_ID}'`);
    await until(`location.hash === '#ticket/${INCIDENT_ID}' && !document.querySelector('#main').hasAttribute('aria-busy') &&
      !!document.querySelector('#main [data-ticket-detail] [data-ticket-conversation]') &&
      !!document.querySelector('#main [data-ticket-extras] [data-sla-ticket]')`, 'full screen detail');
    const full = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const flow = main.querySelector('[data-ticket-detail]');
      const description = flow.querySelector('.body-text');
      const info = flow.querySelector('[data-ticket-info]');
      const conversation = flow.querySelector('[data-ticket-conversation]');
      const children = [...flow.children];
      const order = [
        children.findIndex((el) => el.contains(description)),
        children.indexOf(info),
        children.indexOf(conversation),
      ];
      const actionWrap = flow.querySelector('.ticket-actionbar-wrap');
      const card = [...flow.children].find((el) => el.matches('section.card'));
      const cs = card ? getComputedStyle(card) : null;
      const extras = main.querySelector('[data-ticket-extras]');
      return {
        detailHidden: document.querySelector('#item-detail').hidden,
        actionFirst: actionWrap?.parentElement === flow && flow.firstElementChild === actionWrap,
        order,
        extrasAfter: Boolean(flow.compareDocumentPosition(extras) & Node.DOCUMENT_POSITION_FOLLOWING),
        cardBorder: cs?.borderTopWidth,
        cardRadius: cs?.borderTopLeftRadius,
        cardBackground: cs?.backgroundColor,
        overflow: main.scrollWidth - main.clientWidth,
        docOverflow: document.documentElement.scrollWidth - innerWidth,
      };
    })()`);
    assert.equal(full.detailHidden, true);
    assert.equal(full.actionFirst, true);
    assert.ok(full.order[0] < full.order[1] && full.order[1] < full.order[2], JSON.stringify(full.order));
    assert.equal(full.extrasAfter, true);
    assert.notEqual(full.cardBorder, '0px');
    assert.notEqual(full.cardRadius, '0px');
    assert.notEqual(full.cardBackground, 'rgba(0, 0, 0, 0)');
    assert.ok(full.overflow <= 1 && full.docOverflow <= 0, JSON.stringify(full));
    for (const width of [1440, 1101, 1000, 390, 320]) {
      await setViewport(width, width <= 720 ? 844 : 900);
      await sleep(60);
      const overflow = await evaluate(`({
        main: document.querySelector('#main').scrollWidth - document.querySelector('#main').clientWidth,
        doc: document.documentElement.scrollWidth - innerWidth,
      })`);
      assert.ok(overflow.main <= 1 && overflow.doc <= 0, `full screen ${width}: ${JSON.stringify(overflow)}`);
    }
    await setViewport(1440, 900);
    await evaluate(`document.querySelector('#main [data-action="set-ticket-status"][data-status="pending"]').click()`);
    await until(`document.querySelector('#main [data-ticket-status="pending"]')?.getAttribute('aria-current') === 'true'`, 'full screen transition');
    const afterTransition = await evaluate(`(() => {
      const main = document.querySelector('#main');
      const flow = main.querySelector('[data-ticket-detail]');
      return {
        actionFirst: flow.firstElementChild?.matches('.ticket-actionbar-wrap'),
        toast: document.querySelector('#toast').textContent,
      };
    })()`);
    assert.equal(afterTransition.actionFirst, true);
    assert.match(afterTransition.toast, /更新|updated/i);
    await setViewport(390, 844);
    await sleep(100);
    assert.ok(await evaluate(`document.querySelector('#main').scrollWidth - document.querySelector('#main').clientWidth <= 1 &&
      document.documentElement.scrollWidth - innerWidth <= 0`), 'full screen phone overflow');
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('ticket status buttons, close confirmation, errors and drafts work for each role', {
  timeout: 300_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true });
  const origin = s.origin;
  const now = new Date().toISOString();
  const ids = {
    flow: 'e6c00000-0000-4000-8000-000000000001',
    dirty: 'e6c00000-0000-4000-8000-000000000002',
    conflict: 'e6c00000-0000-4000-8000-000000000003',
    view: 'e6c00000-0000-4000-8000-000000000004',
    resolved: 'e6c00000-0000-4000-8000-000000000005',
  };
  const titles = {
    [ids.flow]: '状態ボタンの試験',
    [ids.dirty]: '未保存の属性の試験',
    [ids.conflict]: '競合の試験',
    [ids.view]: '閲覧のみの試験',
    [ids.resolved]: 'クローズ確認の試験',
  };
  const statements = Object.entries(ids).map(([key, id]) => s.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, 'requester', titles[id], 'チケット詳細の操作試験です。', 'network',
    2, 2, key === 'resolved' ? 'resolved' : 'open', 'helpdesk', 'agent',
    '', now, now, key === 'resolved' ? now : null, 'incident',
  ));
  await s.db.batch(statements);
  const requesterCookie = await s.login('requester');
  const incidentResponse = await s.call('tickets', requesterCookie, {
    intakeVersion: '1', topic: 'network', title: 'インシデント状態の試験',
    description: 'インシデント状態のボタン確認です。', impact: 2, urgency: 2,
  });
  assert.equal(incidentResponse.status, 201);
  const incident = (await incidentResponse.json()).ticket;
  assert.equal(incident.incident_state, 'open');
  const profile = await mkdtemp(join(tmpdir(), 'surf-ticket-detail-actions-'));
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const { evaluate, until, setViewport } = helpers(cdp);
    await cdp.send('Page.navigate', { url: origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await setViewport(1440, 900);
    let scene = 0;
    const open = async (id, persona = 'admin', title = titles[id]) => {
      await evaluate(`fetch('/api/v1/local/login', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ persona: ${JSON.stringify(persona)} }) }).then((response) => response.status)`);
      scene += 1;
      await cdp.send('Page.navigate', { url: `${origin}/?scene=${scene}#tickets?id=${id}` });
      await until(`document.readyState === 'complete' && !document.querySelector('#main').hasAttribute('aria-busy') &&
        !document.querySelector('#item-detail').hidden &&
        document.querySelector('#item-detail .detail-head h2')?.innerText === ${JSON.stringify(title)} &&
        !!document.querySelector('#item-detail [data-ticket-info]') &&
        !!document.querySelector('#item-detail .ticket-actionbar')`, `open ${title}`);
    };
    const quickReady = () => until(`!document.querySelector('#quick-manage-ticket') ||
      document.querySelector('#quick-manage-ticket').dataset.assignmentReady === 'true'`, 'assignment ready');
    const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const statusValues = () => evaluate(`[...document.querySelectorAll('#item-detail [data-ticket-status]')].map((b) => b.dataset.ticketStatus)`);
    const choices = () => evaluate(`[...document.querySelectorAll('#item-detail [data-ticket-status]:not([disabled])')].map((b) => b.dataset.ticketStatus)`);
    // Measure once the panel has finished sliding in.
    const places = () => evaluate(`Promise.all(document.querySelector('#item-detail').getAnimations().map((a) => a.finished.catch(() => {})))
      .then(() => [...document.querySelectorAll('#item-detail [data-ticket-status]')].map((b) => {
        const box = b.getBoundingClientRect(); return [b.dataset.ticketStatus, Math.round(box.left), Math.round(box.top), Math.round(box.width)];
      }))`);
    // Order, left edge and width exactly; the row height may round by a pixel.
    const samePlaces = (now, before, message) => {
      assert.deepEqual(now.map(([state, left, , width]) => [state, left, width]),
        before.map(([state, left, , width]) => [state, left, width]), message);
      now.forEach(([state, , top], index) => assert.ok(Math.abs(top - before[index][2]) <= 1, `${message}: ${state}`));
    };
    const allStates = ['open', 'pending', 'resolved', 'closed'];
    const currentStatus = () => evaluate(`document.querySelector('#item-detail [data-ticket-status][aria-current="true"]')?.dataset.ticketStatus ?? ''`);
    const setQuickValue = async (name, value) => evaluate(`(() => {
      const el = document.querySelector('#quick-manage-ticket [name=${JSON.stringify(name)}]');
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);

    // One-click status changes, draft retention, list row refresh and focus.
    await open(ids.flow);
    await quickReady();
    assert.deepEqual(await statusValues(), allStates);
    assert.deepEqual(await choices(), ['pending', 'resolved']);
    const fixedPlaces = await places();
    assert.equal(await currentStatus(), 'open');
    assert.equal(await evaluate(`document.querySelector('#item-detail [data-ticket-status="open"]').disabled`), true);
    assert.equal(await evaluate(`[...document.querySelectorAll('#item-detail button')].some((b) => b.textContent.trim() === '解決にする')`), false);
    await evaluate(`(() => {
      const el = document.querySelector('#reply textarea[name="body"]');
      el.value = '状態変更でも残る下書き';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="pending"][aria-current="true"]') &&
      document.querySelector('#main [data-row-id="${ids.flow}"] .badge.pending') &&
      (document.activeElement?.matches('[data-ticket-status-group], .detail-head h2'))`, 'pending transition');
    samePlaces(await places(), fixedPlaces, 'buttons stay in place when pending');
    assert.deepEqual(await choices(), ['open', 'resolved']);
    assert.equal(await evaluate(`document.querySelector('#reply textarea[name="body"]').value`), '状態変更でも残る下書き');
    assert.equal(await evaluate(`document.querySelectorAll('#item-detail [data-ticket-status="pending"]').length`), 1);

    await click('#item-detail [data-action="set-ticket-status"][data-status="open"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="open"][aria-current="true"]')`, 'open transition');
    samePlaces(await places(), fixedPlaces, 'buttons stay in place when open again');
    assert.equal(await evaluate(`document.querySelector('#reply textarea[name="body"]').value`), '状態変更でも残る下書き');
    await click('#item-detail [data-action="resolve-ticket"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="resolved"][aria-current="true"]')`, 'resolved transition');
    await until(`!document.querySelector('#item-detail [data-action="resolve-ticket"]') &&
      document.querySelector('#main [data-row-id="${ids.flow}"] .badge.resolved')`, 'resolved button removed');
    samePlaces(await places(), fixedPlaces, 'buttons stay in place when resolved');
    assert.deepEqual(await choices(), ['open', 'closed']);
    assert.equal(await evaluate(`document.querySelector('#reply textarea[name="body"]').value`), '状態変更でも残る下書き');
    assert.equal((await s.db.prepare('SELECT status FROM tickets WHERE id=?').bind(ids.flow).first()).status, 'resolved');

    // Closing asks first, focuses Cancel, and leaves the ticket unchanged when cancelled.
    await click('#item-detail [data-action="close-ticket"]');
    await until(`document.querySelector('#dialog').open &&
      document.querySelector('#dialog-content').innerText.includes('再開できるのは依頼者だけです')`, 'close confirmation');
    assert.equal(await evaluate(`document.activeElement?.innerText.trim()`), 'キャンセル');
    assert.equal((await s.db.prepare('SELECT status FROM tickets WHERE id=?').bind(ids.flow).first()).status, 'resolved');
    await click('#dialog [data-action="close-ticket-cancel"]');
    await until(`!document.querySelector('#dialog').open`, 'close cancelled');
    assert.equal(await currentStatus(), 'resolved');
    assert.equal(await evaluate(`document.activeElement?.dataset.action`), 'close-ticket');
    await click('#item-detail [data-action="close-ticket"]');
    await until(`document.querySelector('#dialog').open`, 'close confirmation again');
    await click('#dialog [data-action="close-ticket-confirm"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="closed"][aria-current="true"]')`, 'closed transition');
    await until(`document.querySelector('#toast').textContent.includes('クローズしました')`, 'close message');
    samePlaces(await places(), fixedPlaces, 'buttons stay in place when closed');
    assert.deepEqual(await choices(), []);
    assert.equal((await s.db.prepare('SELECT status FROM tickets WHERE id=?').bind(ids.flow).first()).status, 'closed');

    // Unsaved quick attributes block a status press, keep the input and focus
    // the update button; the inline alert does not time out like a toast.
    await open(ids.dirty);
    await quickReady();
    assert.equal(await evaluate(`document.querySelector('#quick-manage-ticket [name=impact]').value`), '2');
    await setQuickValue('impact', '1');
    await evaluate(`(() => {
      window.__patches = 0;
      window.__realFetch = window.fetch;
      window.fetch = (url, init) => {
        if (String(url).includes('/tickets/${ids.dirty}') && init?.method === 'PATCH') window.__patches += 1;
        return window.__realFetch(url, init);
      };
    })()`);
    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`!document.querySelector('#item-detail [data-ticket-action-error]').hidden`, 'dirty guard');
    const dirtyAlert = await evaluate(`(() => {
      const slot = document.querySelector('#item-detail [data-ticket-action-error]');
      const submit = document.querySelector('#quick-manage-ticket [data-quick-submit]');
      return {
        role: slot.getAttribute('role'),
        text: slot.innerText,
        impact: document.querySelector('#quick-manage-ticket [name=impact]').value,
        focused: document.activeElement === submit,
        patches: window.__patches,
      };
    })()`);
    assert.deepEqual({ ...dirtyAlert, text: dirtyAlert.text.includes('先に属性を更新してください') }, {
      role: 'alert', text: true, impact: '1', focused: true, patches: 0,
    });
    assert.equal((await s.db.prepare('SELECT status FROM tickets WHERE id=?').bind(ids.dirty).first()).status, 'open');
    await sleep(3700);
    assert.equal(await evaluate(`document.querySelector('#item-detail [data-ticket-action-error]').hidden`), false, 'inline alert persists');
    assert.match(await evaluate(`document.querySelector('#item-detail [data-ticket-action-error]').innerText`), /先に属性を更新してください/);
    await setQuickValue('impact', '2');

    // CONFLICT shows Reload, disables stale actions and asks before reloading dirty attributes.
    await open(ids.conflict);
    await quickReady();
    await s.db.prepare('UPDATE tickets SET version = version + 1 WHERE id = ?').bind(ids.conflict).run();
    await evaluate(`(() => {
      window.__patches = 0;
      window.__realFetch = window.fetch;
      window.fetch = (url, init) => {
        if (String(url).includes('/tickets/${ids.conflict}') && init?.method === 'PATCH') window.__patches += 1;
        return window.__realFetch(url, init);
      };
    })()`);
    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`!document.querySelector('#item-detail [data-ticket-action-error]').hidden &&
      !!document.querySelector('#item-detail [data-action="reload-ticket"]')`, 'conflict error');
    const conflict = await evaluate(`(() => {
      const slot = document.querySelector('#item-detail [data-ticket-action-error]');
      return {
        role: slot.getAttribute('role'),
        text: slot.innerText,
        reload: slot.querySelector('[data-action="reload-ticket"]')?.innerText,
        disabled: [...document.querySelectorAll('#item-detail .ticket-actionbar button')].map((b) => b.disabled),
        patches: window.__patches,
        toast: document.querySelector('#toast').textContent,
      };
    })()`);
    assert.equal(conflict.role, 'alert');
    assert.match(conflict.text, /最新の状態/);
    assert.equal(conflict.reload, '読み直す');
    assert.ok(conflict.disabled.every(Boolean), JSON.stringify(conflict.disabled));
    assert.equal(conflict.patches, 1);
    assert.equal(conflict.toast, '');
    await evaluate(`document.querySelector('#item-detail .ticket-actionbar [data-action]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
    await sleep(120);
    assert.equal(await evaluate(`window.__patches`), 1, 'stale buttons cannot send the old version again');
    await setQuickValue('impact', '1');
    await click('#item-detail [data-action="reload-ticket"]');
    await until(`document.querySelector('#dialog').open &&
      document.querySelector('#dialog-title')?.textContent === '未保存の変更があります'`, 'reload unsaved dialog');
    const reloadDialog = await evaluate(`({
      buttons: [...document.querySelectorAll('#dialog [data-detail-confirm]')].map((b) => b.innerText),
      active: document.activeElement?.innerText,
    })`);
    assert.deepEqual(reloadDialog.buttons, ['編集を続ける', '破棄して閉じる']);
    assert.equal(reloadDialog.active, '編集を続ける');
    await click('#dialog [data-detail-confirm="continue"]');
    await until(`!document.querySelector('#dialog').open`, 'reload cancelled');
    assert.equal(await evaluate(`document.querySelector('#item-detail [data-ticket-action-error]').hidden`), false);
    assert.equal(await evaluate(`document.querySelector('#quick-manage-ticket [name=impact]').value`), '1');
    await click('#item-detail [data-action="reload-ticket"]');
    await until(`document.querySelector('#dialog').open`, 'reload unsaved dialog again');
    await click('#dialog [data-detail-confirm="discard"]');
    await until(`document.querySelector('#item-detail [data-ticket-action-error]')?.hidden === true &&
      !document.querySelector('#item-detail [data-action="reload-ticket"]') &&
      document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'reloaded after conflict');
    assert.equal(await evaluate(`document.querySelector('#quick-manage-ticket [name=impact]').value`), '2');
    assert.equal(await evaluate(`document.querySelector('#item-detail [data-action="set-ticket-status"][data-status="pending"]').disabled`), false);

    // Incident state choices come from incidentChoices(ticket); ASSIGNEE_REQUIRED
    // points at the assignee select.
    await open(incident.id, 'admin', 'インシデント状態の試験');
    await quickReady();
    // Awaiting review is set by the system, so it is a badge, not a button.
    assert.deepEqual(await statusValues(), ['working', 'waiting_user', 'waiting_vendor', 'resolved', 'closed']);
    assert.deepEqual(await choices(), ['working', 'waiting_user', 'waiting_vendor', 'resolved']);
    assert.match(await evaluate(`document.querySelector('#item-detail .actionbar-state [data-incident-state]').innerText`), /オープン/);
    const incidentPlaces = await places();
    await click('#item-detail [data-action="set-ticket-status"][data-status="working"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="working"][aria-current="true"]')?.innerText.includes('対応中')`, 'incident working');
    samePlaces(await places(), incidentPlaces, 'incident buttons stay in place');
    assert.equal(await s.db.prepare('SELECT state FROM surf_incidents WHERE ticket_id=?').bind(incident.id).first('state'), 'working');
    await click('#item-detail [data-action="resolve-ticket"]');
    await until(`!document.querySelector('#item-detail [data-ticket-action-error]').hidden &&
      !!document.querySelector('#item-detail [data-ticket-action-error] [data-action="focus-assignee"]')`, 'assignee required');
    const assigneeError = await evaluate(`(() => {
      const slot = document.querySelector('#item-detail [data-ticket-action-error]');
      return { role: slot.getAttribute('role'), text: slot.innerText, button: slot.querySelector('button')?.innerText };
    })()`);
    assert.equal(assigneeError.role, 'alert');
    assert.match(assigneeError.text, /担当者/);
    assert.equal(assigneeError.button, '担当者を選ぶ');
    await click('#item-detail [data-ticket-action-error] [data-action="focus-assignee"]');
    await until(`document.activeElement === document.querySelector('#quick-manage-ticket [name="assigneeId"]')`, 'focus assignee');
    const assigneeFocus = await evaluate(`(() => {
      const el = document.activeElement;
      const rect = el.getBoundingClientRect();
      return { form: el.form?.id, name: el.name, visible: rect.top >= 0 && rect.bottom <= innerHeight, disabled: el.disabled };
    })()`);
    assert.deepEqual(assigneeFocus, { form: 'quick-manage-ticket', name: 'assigneeId', visible: true, disabled: false });
    assert.equal(await s.db.prepare('SELECT state FROM surf_incidents WHERE ticket_id=?').bind(incident.id).first('state'), 'working');

    // Requesters and read-only staff see the badge, not status buttons.
    await open(ids.view, 'requester');
    const requesterState = await evaluate(`({
      group: Boolean(document.querySelector('#item-detail [data-ticket-status-group]')),
      buttons: document.querySelectorAll('#item-detail [data-ticket-status]').length,
      badge: document.querySelectorAll('#item-detail .actionbar-state .badge').length,
      labels: [...document.querySelectorAll('#item-detail [data-ticket-info] dt')].map((el) => el.innerText),
    })`);
    assert.equal(requesterState.group, false);
    assert.equal(requesterState.buttons, 0);
    assert.equal(requesterState.badge, 1);
    assert.ok(requesterState.labels.includes('担当者') && requesterState.labels.includes('依頼者') && requesterState.labels.includes('優先度'));
    assert.equal(requesterState.labels.includes('担当グループ'), false);
    const adminCookie = await s.login('admin');
    const granted = await s.call('governance/auditors', adminCookie, {
      userId: 'agent', reason: 'read only ticket detail test',
      logFrom: '2000-01-01T00:00:00.000Z', logTo: '2999-01-01T00:00:00.000Z',
    });
    assert.equal(granted.status, 201);
    await open(ids.view, 'agent');
    const readOnlyState = await evaluate(`({
      group: Boolean(document.querySelector('#item-detail [data-ticket-status-group]')),
      buttons: document.querySelectorAll('#item-detail [data-ticket-status]').length,
      badge: document.querySelectorAll('#item-detail .actionbar-state .badge').length,
      actions: document.querySelectorAll('#item-detail .actionbar-buttons button').length,
      quick: Boolean(document.querySelector('#quick-manage-ticket')),
      labels: [...document.querySelectorAll('#item-detail [data-ticket-info] dt')].map((el) => el.innerText),
    })`);
    assert.equal(readOnlyState.group, false);
    assert.equal(readOnlyState.buttons, 0);
    assert.equal(readOnlyState.badge, 1);
    // An auditor may not write, so no action that would only be refused.
    assert.equal(readOnlyState.actions, 0);
    assert.equal(readOnlyState.quick, false);
    assert.ok(readOnlyState.labels.includes('担当グループ') && readOnlyState.labels.includes('担当者') &&
      readOnlyState.labels.includes('依頼者') && readOnlyState.labels.includes('優先度'));

    // English new messages, dialog copy and error actions.
    await open(ids.resolved);
    await evaluate(`import('/ui.js').then((ui) => ui.loadLanguage('en'))`);
    await evaluate(`location.hash = '#tickets'`);
    await until(`location.hash === '#tickets' && !document.querySelector('#main').hasAttribute('aria-busy') &&
      !!document.querySelector('#main [data-row-id="${ids.resolved}"] [data-open]')`, 'English list');
    await evaluate(`location.hash = '#tickets?id=${ids.resolved}'`);
    await until(`!document.querySelector('#item-detail').hidden && document.querySelector('#item-detail .detail-head h2')?.innerText === ${JSON.stringify(titles[ids.resolved])} &&
      document.documentElement.lang === 'en' && !!document.querySelector('#item-detail [data-ticket-status-group]')`, 'English resolved detail');
    assert.deepEqual(await statusValues(), allStates);
    assert.deepEqual(await choices(), ['open', 'closed']);
    assert.equal(await evaluate(`document.querySelector('#item-detail [data-ticket-status="closed"]').innerText`), 'Closed');
    await click('#item-detail [data-action="close-ticket"]');
    await until(`document.querySelector('#dialog').open && document.querySelector('#dialog-content').innerText.includes('Only the requester can reopen')`, 'English close dialog');
    const englishDialog = await evaluate(`({
      active: document.activeElement?.innerText.trim(),
      content: document.querySelector('#dialog-content').innerText,
      buttons: [...document.querySelectorAll('#dialog [data-action^="close-ticket-"]')].map((b) => b.innerText),
    })`);
    assert.equal(englishDialog.active, 'Cancel');
    assert.deepEqual(englishDialog.buttons, ['Cancel', 'Close ticket']);
    await click('#dialog [data-action="close-ticket-cancel"]');
    await until(`!document.querySelector('#dialog').open`, 'English close cancel');

    await evaluate(`location.hash = '#tickets?id=${ids.conflict}'`);
    await until(`!document.querySelector('#item-detail').hidden && document.querySelector('#item-detail .detail-head h2')?.innerText === ${JSON.stringify(titles[ids.conflict])} &&
      document.documentElement.lang === 'en' && document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'English conflict detail');
    await s.db.prepare('UPDATE tickets SET version = version + 1 WHERE id = ?').bind(ids.conflict).run();
    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`!!document.querySelector('#item-detail [data-ticket-action-error] [data-action="reload-ticket"]')`, 'English conflict');
    const englishConflict = await evaluate(`(() => {
      const slot = document.querySelector('#item-detail [data-ticket-action-error]');
      return { button: slot.querySelector('button')?.innerText, text: slot.innerText };
    })()`);
    assert.equal(englishConflict.button, 'Reload');
    assert.match(englishConflict.text, /content|conflict/i);

    await evaluate(`location.hash = '#tickets?id=${ids.view}'`);
    await until(`!document.querySelector('#item-detail').hidden && document.querySelector('#item-detail .detail-head h2')?.innerText === ${JSON.stringify(titles[ids.view])} &&
      document.documentElement.lang === 'en' && document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'English dirty detail');
    await setQuickValue('impact', '1');
    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`!document.querySelector('#item-detail [data-ticket-action-error]').hidden`, 'English dirty guard');
    assert.match(await evaluate(`document.querySelector('#item-detail [data-ticket-action-error]').innerText`), /Update attributes first/);
    await setQuickValue('impact', '2');

    await evaluate(`location.hash = '#tickets?id=${incident.id}'`);
    await until(`!document.querySelector('#item-detail').hidden && document.querySelector('#item-detail .detail-head h2')?.innerText === 'インシデント状態の試験' &&
      document.documentElement.lang === 'en' && document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'English incident detail');
    await click('#item-detail [data-action="resolve-ticket"]');
    await until(`!!document.querySelector('#item-detail [data-ticket-action-error] [data-action="focus-assignee"]')`, 'English assignee error');
    assert.equal(await evaluate(`document.querySelector('#item-detail [data-ticket-action-error] [data-action="focus-assignee"]').innerText`), 'Choose assignee');
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    await rm(profile, { recursive: true, force: true });
  }
});
