// UX-6B follow-up: changing a ticket status refreshes only the changed parts
// of the open detail (panel or full screen), without replacing the body,
// the reply composer or the surrounding list.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { navigation, site } from './company-helpers.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, describePage, launchChrome, sleep, stopChrome } from './chrome.mjs';

const FLOW_ID = 'e6d00000-0000-4000-8000-000000000001';
const OTHER_ID = 'e6d00000-0000-4000-8000-000000000002';
const LIST_TARGET = 'e6d00000-0000-4000-8000-000000000010';
const RESOLVED_ID = 'e6d00000-0000-4000-8000-000000000020';
const RESOLVED_FULL_ID = 'e6d00000-0000-4000-8000-000000000021';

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
      } catch (error) {
        last = error;
      }
      await sleep(25);
    }
    throw new Error(`${label} timed out: ${last?.message ?? ''}\n${await describePage(evaluate)}`);
  };
  const setViewport = async (width, height = 900) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await until(`innerWidth === ${width} && innerHeight === ${height}`, `viewport ${width}x${height}`);
  };
  const login = async (persona) => {
    await evaluate(`fetch('/api/v1/local/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ persona: ${JSON.stringify(persona)} }) }).then((response) => response.status)`);
  };
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const { go } = navigation({ evaluate, until: (expression) => until(expression, 'navigation') });
  return { evaluate, until, setViewport, login, click, go };
}

async function insertTicket(s, id, overrides = {}) {
  const now = new Date().toISOString();
  // One clock read for both times: a ticket resolved before it was created makes the list fail.
  const resolvedAt = overrides.status === 'resolved' ? now : null;
  const row = {
    id, requester_id: 'requester', title: `状態更新の試験 ${id.slice(-2)}`,
    description: '状態変更をその場で反映する試験用チケットです。', category: 'other',
    impact: 2, urgency: 2, status: 'open', group_id: 'helpdesk', assignee_id: 'agent',
    tags: '', created_at: now, updated_at: now, resolved_at: resolvedAt, kind: 'incident',
    ...overrides,
  };
  await s.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    row.id, row.requester_id, row.title, row.description, row.category, row.impact, row.urgency,
    row.status, row.group_id, row.assignee_id, row.tags, row.created_at, row.updated_at,
    row.resolved_at, row.kind,
  ).run();
}

test('a ticket status change updates the panel in place and keeps drafts, scroll and controls', {
  timeout: 300_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha');
  const origin = s.origin;
  await insertTicket(s, FLOW_ID, { title: 'その場で状態を変えるチケット' });
  const agentCookie = await s.login('agent');
  const firstReply = await s.call(`tickets/${FLOW_ID}/replies`, agentCookie, {
    body: '最初の公開返信です。', visibility: 'public',
  });
  assert.equal(firstReply.status, 201);

  const profile = await mkdtemp(join(tmpdir(), 'surf-ticket-status-inplace-'));
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const { evaluate, until, setViewport, login, click } = helpers(cdp);
    await cdp.send('Page.navigate', { url: origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await setViewport(1440, 900);
    await login('admin');
    await cdp.send('Page.navigate', { url: `${origin}/?scene=1#tickets?id=${FLOW_ID}` });
    await until(`document.readyState === 'complete' && !document.querySelector('#main').hasAttribute('aria-busy') &&
      !document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail .detail-head h2')?.innerText === 'その場で状態を変えるチケット' &&
      document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true' &&
      !!document.querySelector('#item-detail [data-ticket-extras] [data-sla-ticket]') &&
      !!document.querySelector('#item-detail [data-ticket-copilot]:not([hidden])')`, 'detail ready');
    await until(`[...document.querySelectorAll('#item-detail [data-ticket-extras] section h2')]
      .some((h2) => h2.innerText.includes('関連資産'))`, 'related assets section');
    await until(`!!document.querySelector('#item-detail [data-ticket-attachments]')`, 'attachments host');
    await evaluate(`Promise.all(document.querySelector('#item-detail').getAnimations()
      .map((animation) => animation.finished.catch(() => {})))`);

    // Load and choose a citation once so the status changes must not reload it.
    await evaluate(`(() => {
      const select = document.querySelector('#reply [data-ticket-citation]');
      select.focus();
    })()`);
    await until(`document.querySelector('#reply [data-ticket-citation]')?.options.length > 1`, 'citation options');
    await evaluate(`(() => {
      const select = document.querySelector('#reply [data-ticket-citation]');
      select.value = select.options[1].value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      const next = document.querySelector('#reply select[name="nextStatus"]');
      next.value = 'pending';
      next.dispatchEvent(new Event('input', { bubbles: true }));
      const body = document.querySelector('#reply textarea[name="body"]');
      body.value = '状態を変えても残る下書き';
      body.dispatchEvent(new Event('input', { bubbles: true }));
      body.setSelectionRange(4, 7);
      body.blur();
      const memo = document.querySelector('#reply input[name="visibility"][value="private"]');
      memo.checked = true;
      memo.dispatchEvent(new Event('change', { bubbles: true }));
      const template = document.querySelector('#reply [name="templateId"]');
      template.value = 'template-keep';
      template.dispatchEvent(new Event('input', { bubbles: true }));
      document.activeElement?.blur?.();
      document.querySelector('#item-detail').scrollTop = 300;
    })()`);
    await sleep(100);
    assert.equal(await evaluate(`document.querySelector('#item-detail').scrollTop`), 300);

    await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const related = [...panel.querySelectorAll('[data-ticket-extras] section')]
        .find((section) => section.querySelector('h2')?.innerText.includes('関連資産'));
      window.__inplace = {
        body: panel.querySelector('.detail-body'),
        textarea: panel.querySelector('#reply textarea[name="body"]'),
        form: panel.querySelector('#reply'),
        attachments: panel.querySelector('[data-ticket-attachments]'),
        related,
        info: panel.querySelector('[data-ticket-info]'),
        citation: panel.querySelector('#reply [data-ticket-citation]'),
        nextStatus: panel.querySelector('#reply select[name="nextStatus"]'),
        privateRadio: panel.querySelector('#reply input[name="visibility"][value="private"]'),
        buttons: [...panel.querySelectorAll('[data-ticket-status]')],
        history: panel.querySelector('[data-conversation-history]'),
        historyHtml: panel.querySelector('[data-conversation-history]').innerHTML,
        copilot: panel.querySelector('[data-ticket-copilot]'),
        rects: [...panel.querySelectorAll('[data-ticket-status]')].map((button) => {
          const box = button.getBoundingClientRect();
          return [button.dataset.ticketStatus, Math.round(box.left), Math.round(box.top), Math.round(box.width)];
        }),
        height: panel.querySelector('.detail-body').getBoundingClientRect().height,
        deadlineHtml: panel.querySelector('[data-ticket-deadlines]')?.innerHTML ?? '',
      };
      window.__requests = [];
      window.__slaReached = false;
      window.__slaGate = {};
      window.__slaGate.promise = new Promise((resolve) => { window.__slaRelease = resolve; });
      window.__realFetch = window.fetch;
      window.fetch = async (input, init = {}) => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
        const method = String(init.method ?? 'GET').toUpperCase();
        window.__requests.push({ method, path: url.pathname + url.search });
        if (!window.__slaReached && method === 'GET' && url.pathname === '/api/v1/tickets/${FLOW_ID}/sla') {
          window.__slaReached = true;
          await window.__slaGate.promise;
        }
        return window.__realFetch(input, init);
      };
      window.__frames = [];
      window.__monitoring = true;
      const tick = () => {
        if (!window.__monitoring) return;
        const panel = document.querySelector('#item-detail');
        const body = window.__inplace.body;
        window.__frames.push({
          loading: panel ? panel.innerText.includes('読み込み中') : true,
          height: body?.isConnected ? body.getBoundingClientRect().height : 0,
          scrollTop: panel?.scrollTop ?? -1,
          sameBody: panel?.querySelector('.detail-body') === body,
        });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })()`);

    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="pending"][aria-current="true"]') &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy') &&
      document.querySelector('#toast').textContent.includes('チケットを更新しました')`, 'pending in place');
    const pendingState = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const refs = window.__inplace;
      const textarea = panel.querySelector('#reply textarea[name="body"]');
      const select = panel.querySelector('#reply select[name="nextStatus"]');
      const requests = window.__requests.slice();
      return {
        same: {
          body: panel.querySelector('.detail-body') === refs.body && refs.body.isConnected,
          textarea: textarea === refs.textarea && refs.textarea.isConnected,
          form: panel.querySelector('#reply') === refs.form && refs.form.isConnected,
          attachments: panel.querySelector('[data-ticket-attachments]') === refs.attachments &&
            refs.attachments.isConnected,
          related: [...panel.querySelectorAll('[data-ticket-extras] section')]
            .find((section) => section.querySelector('h2')?.innerText.includes('関連資産')) === refs.related &&
            refs.related.isConnected,
          info: panel.querySelector('[data-ticket-info]') === refs.info && refs.info.isConnected,
          citation: panel.querySelector('#reply [data-ticket-citation]') === refs.citation &&
            refs.citation.isConnected,
          nextStatus: select === refs.nextStatus,
          radio: panel.querySelector('#reply input[name="visibility"][value="private"]') === refs.privateRadio &&
            refs.privateRadio.checked,
          buttons: [...panel.querySelectorAll('[data-ticket-status]')]
            .every((button, index) => button === refs.buttons[index] && button.isConnected),
          history: panel.querySelector('[data-conversation-history]') === refs.history &&
            panel.querySelector('[data-conversation-history]').innerHTML === refs.historyHtml,
        },
        textarea: {
          value: textarea.value,
          start: textarea.selectionStart,
          end: textarea.selectionEnd,
        },
        citation: refs.citation.value,
        nextStatus: { value: select.value, pending: [...select.options].some((option) => option.value === 'pending'),
          open: [...select.options].some((option) => option.value === 'open') },
        template: panel.querySelector('#reply [name="templateId"]').value,
        scrollTop: panel.scrollTop,
        focusedGroup: document.activeElement === panel.querySelector('[data-ticket-status-group]'),
        rects: [...panel.querySelectorAll('[data-ticket-status]')].map((button) => {
          const box = button.getBoundingClientRect();
          return [button.dataset.ticketStatus, Math.round(box.left), Math.round(box.top), Math.round(box.width)];
        }),
        requests,
      };
    })()`);
    for (const [name, same] of Object.entries(pendingState.same)) {
      assert.equal(same, true, `pending kept ${name}`);
    }
    assert.deepEqual(pendingState.textarea, { value: '状態を変えても残る下書き', start: 4, end: 7 });
    assert.deepEqual(pendingState.nextStatus, { value: '', pending: false, open: true });
    assert.equal(pendingState.template, 'template-keep');
    assert.equal(pendingState.citation, await evaluate(`window.__inplace.citation.value`));
    assert.ok(pendingState.citation.length > 0);
    assert.equal(pendingState.focusedGroup, true);
    assert.ok(Math.abs(pendingState.scrollTop - 300) <= 1, `scrollTop ${pendingState.scrollTop}`);
    assert.deepEqual(pendingState.rects, await evaluate(`window.__inplace.rects`),
      'status buttons keep their positions');

    await until(`window.__slaReached === true`, 'SLA refresh gated');
    assert.equal(await evaluate(`document.querySelector('#item-detail [data-ticket-deadlines]').innerHTML ===
      window.__inplace.deadlineHtml`), true, 'old deadlines stay until SLA arrives');
    await evaluate(`window.__slaRelease()`);
    await until(`document.querySelector('#item-detail [data-ticket-deadlines]').innerHTML !==
      window.__inplace.deadlineHtml`, 'new deadlines arrive');
    const detailGets = pendingState.requests.filter((request) => request.method === 'GET'
      && request.path === `/api/v1/tickets/${FLOW_ID}`);
    assert.equal(detailGets.length, 1, JSON.stringify(pendingState.requests));
    assert.equal(pendingState.requests.filter((request) => request.method === 'PATCH').length, 1);
    assert.equal(pendingState.requests.some((request) => request.path.includes('assignment-options')), false);
    assert.equal(pendingState.requests.some((request) => request.path.includes('/assets')), false);
    assert.equal(pendingState.requests.some((request) => request.path.includes('/copilot')), false);
    assert.equal(pendingState.requests.some((request) => request.path.includes('/sla/alerts')), false);
    assert.equal(pendingState.requests.filter((request) => request.path === `/api/v1/tickets/${FLOW_ID}/sla`).length, 1);

    await click('#item-detail [data-action="set-ticket-status"][data-status="open"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="open"][aria-current="true"]') &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy') &&
      document.querySelector('#toast').textContent.includes('チケットを更新しました')`, 'open in place');
    const openState = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      return {
        textareaSame: panel.querySelector('#reply textarea[name="body"]') === window.__inplace.textarea,
        value: panel.querySelector('#reply textarea[name="body"]').value,
        scrollTop: panel.scrollTop,
        nextStatus: [...panel.querySelectorAll('#reply select[name="nextStatus"] option')]
          .map((option) => option.value),
        pendingSelected: panel.querySelector('#reply select[name="nextStatus"]').value,
        historySame: panel.querySelector('[data-conversation-history]').innerHTML ===
          window.__inplace.historyHtml,
      };
    })()`);
    assert.deepEqual(openState, {
      textareaSame: true,
      value: '状態を変えても残る下書き',
      scrollTop: 300,
      nextStatus: ['', 'pending', 'resolved'],
      pendingSelected: '',
      historySame: true,
    });

    await click('#item-detail [data-action="resolve-ticket"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="resolved"][aria-current="true"]') &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy') &&
      !!document.querySelector('#item-detail [data-action="article-draft-ticket"]') &&
      !document.querySelector('#item-detail [data-ticket-copilot]') &&
      document.querySelector('#toast').textContent.includes('解決済みにしました')`, 'resolved in place');
    const resolvedState = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      return {
        textareaSame: panel.querySelector('#reply textarea[name="body"]') === window.__inplace.textarea,
        value: panel.querySelector('#reply textarea[name="body"]').value,
        visibility: panel.querySelector('#reply input[name="visibility"]:checked')?.value,
        nextStatus: Boolean(panel.querySelector('#reply select[name="nextStatus"]')),
        bodySame: panel.querySelector('.detail-body') === window.__inplace.body &&
          window.__inplace.body.isConnected,
        attachmentsSame: panel.querySelector('[data-ticket-attachments]') === window.__inplace.attachments &&
          window.__inplace.attachments.isConnected,
        relatedSame: [...panel.querySelectorAll('[data-ticket-extras] section')]
          .find((section) => section.querySelector('h2')?.innerText.includes('関連資産')) ===
          window.__inplace.related && window.__inplace.related.isConnected,
        survey: [...panel.querySelectorAll('[data-ticket-section="survey"]')].length,
        scrollTop: panel.scrollTop,
      };
    })()`);
    assert.equal(resolvedState.textareaSame, true);
    assert.equal(resolvedState.value, '状態を変えても残る下書き');
    assert.equal(resolvedState.visibility, 'private');
    assert.equal(resolvedState.nextStatus, false);
    assert.equal(resolvedState.bodySame, true);
    assert.equal(resolvedState.attachmentsSame, true);
    assert.equal(resolvedState.relatedSame, true);
    assert.ok(Math.abs(resolvedState.scrollTop - 300) <= 1, `resolved scrollTop ${resolvedState.scrollTop}`);

    // Reopening through the open state installs a fresh copilot and removes
    // the terminal-only buttons while keeping the composer.
    const requestsBeforeReopen = await evaluate(`window.__requests.length`);
    await click('#item-detail [data-action="set-ticket-status"][data-status="open"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="open"][aria-current="true"]') &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy') &&
      !!document.querySelector('#item-detail [data-ticket-copilot]') &&
      !document.querySelector('#item-detail [data-action="article-draft-ticket"]')`, 'reopen in place');
    const reopened = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const requests = window.__requests.slice(${requestsBeforeReopen});
      return {
        textareaSame: panel.querySelector('#reply textarea[name="body"]') === window.__inplace.textarea,
        value: panel.querySelector('#reply textarea[name="body"]').value,
        copilotNew: panel.querySelector('[data-ticket-copilot]') !== window.__inplace.copilot,
        copilotFetched: requests.some((request) => request.path.includes('/copilot')),
        nextStatusBack: Boolean(panel.querySelector('#reply select[name="nextStatus"]')),
        nextStatusOptions: [...panel.querySelectorAll('#reply select[name="nextStatus"] option')]
          .map((option) => option.value),
        scrollTop: panel.scrollTop,
      };
    })()`);
    assert.equal(reopened.textareaSame, true);
    assert.equal(reopened.value, '状態を変えても残る下書き');
    assert.equal(reopened.copilotNew, true);
    assert.equal(reopened.copilotFetched, true);
    assert.equal(reopened.nextStatusBack, true);
    assert.deepEqual(reopened.nextStatusOptions, ['', 'pending', 'resolved']);
    assert.ok(Math.abs(reopened.scrollTop - 300) <= 1, `reopen scrollTop ${reopened.scrollTop}`);

    const frames = await evaluate(`(async () => {
      // Under load no frame may have been painted yet, which would leave nothing to compare.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.__monitoring = false;
      return window.__frames.slice();
    })()`);
    assert.ok(frames.length > 2, `frames captured: ${frames.length}`);
    assert.equal(frames.some((frame) => frame.loading), false, 'no loading text in any frame');
    assert.equal(frames.some((frame) => !frame.sameBody), false, 'detail body stayed mounted');
    const initialHeight = pendingState ? await evaluate(`window.__inplace.height`) : 0;
    const minHeight = Math.min(...frames.map((frame) => frame.height));
    assert.ok(minHeight > initialHeight * 0.5, `detail body height stayed stable: ${minHeight}/${initialHeight}`);
    const scrollValues = frames.map((frame) => frame.scrollTop);
    assert.ok(Math.min(...scrollValues) >= 298 && Math.max(...scrollValues) <= 302,
      `scroll stayed at 300: ${Math.min(...scrollValues)}..${Math.max(...scrollValues)}`);

    // The quick attributes form now uses the freshly fetched version and
    // saves without a 409 conflict.
    const beforeQuick = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const form = panel.querySelector('#quick-manage-ticket');
      const impact = form.querySelector('[name="impact"]');
      return { version: Number(form.dataset.version), impact: impact.value };
    })()`);
    const dbBefore = await s.db.prepare('SELECT version, impact FROM tickets WHERE id=?').bind(FLOW_ID).first();
    assert.equal(beforeQuick.version, dbBefore.version);
    await evaluate(`(() => {
      const form = document.querySelector('#quick-manage-ticket');
      const impact = form.querySelector('[name="impact"]');
      impact.value = ${JSON.stringify(String(Number(beforeQuick.impact) === 1 ? 2 : 1))};
      impact.dispatchEvent(new Event('input', { bubbles: true }));
      impact.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#toast').textContent = '';
      form.querySelector('[data-quick-submit]').click();
    })()`);
    await until(`document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true' &&
      document.querySelector('#toast').textContent.includes('チケットを更新しました')`, 'quick form saved');
    const afterQuick = await s.db.prepare('SELECT version, impact FROM tickets WHERE id=?').bind(FLOW_ID).first();
    assert.equal(Number(afterQuick.impact), Number(beforeQuick.impact) === 1 ? 2 : 1);
    assert.ok(afterQuick.version > dbBefore.version);
    assert.equal(await evaluate(`document.querySelector('#item-detail [data-ticket-action-error]')?.hidden ?? true`), true);

    // A status change right after that save still succeeds.
    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="pending"][aria-current="true"]') &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy')`, 'status after quick save');
    assert.equal((await s.db.prepare('SELECT status FROM tickets WHERE id=?').bind(FLOW_ID).first()).status, 'pending');
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('a reply added during a status refresh updates only the conversation history', {
  timeout: 300_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha');
  const origin = s.origin;
  await insertTicket(s, FLOW_ID, { title: '返信が増えるチケット' });
  const agentCookie = await s.login('agent');
  const firstReply = await s.call(`tickets/${FLOW_ID}/replies`, agentCookie, {
    body: '最初の返信です。', visibility: 'public',
  });
  assert.equal(firstReply.status, 201);
  const requesterCookie = await s.login('requester');
  const profile = await mkdtemp(join(tmpdir(), 'surf-ticket-status-reply-'));
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const { evaluate, until, setViewport, login, click } = helpers(cdp);
    await cdp.send('Page.navigate', { url: origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await setViewport(1440, 900);
    await login('admin');
    await cdp.send('Page.navigate', { url: `${origin}/?scene=1#tickets?id=${FLOW_ID}` });
    await until(`document.readyState === 'complete' && !document.querySelector('#main').hasAttribute('aria-busy') &&
      !document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail .detail-head h2')?.innerText === '返信が増えるチケット' &&
      document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true' &&
      !!document.querySelector('#item-detail [data-ticket-extras] [data-sla-ticket]')`, 'detail ready');
    await evaluate(`(() => {
      window.__gate = {};
      window.__gate.promise = new Promise((resolve) => { window.__release = resolve; });
      window.__reached = false;
      const real = window.fetch;
      window.fetch = async (input, init = {}) => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
        const method = String(init.method ?? 'GET').toUpperCase();
        if (!window.__reached && method === 'GET' && url.pathname === '/api/v1/tickets/${FLOW_ID}') {
          window.__reached = true;
          await window.__gate.promise;
        }
        return real(input, init);
      };
      window.__refs = {
        history: document.querySelector('#item-detail [data-conversation-history]'),
        section: document.querySelector('#item-detail [data-ticket-conversation]'),
        textarea: document.querySelector('#reply textarea[name="body"]'),
        body: document.querySelector('#item-detail .detail-body'),
      };
    })()`);
    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`window.__reached === true`, 'GET gated');
    const reply = await s.call(`tickets/${FLOW_ID}/replies`, requesterCookie, {
      body: '別の担当者の確認待ちです。', visibility: 'public',
    });
    assert.equal(reply.status, 201);
    await evaluate(`window.__release()`);
    await until(`!document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy') &&
      document.querySelector('#item-detail [data-conversation-history]').innerText.includes('別の担当者の確認待ちです。')`,
    'refresh with new reply');
    const state = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const refs = window.__refs;
      return {
        historySameNode: panel.querySelector('[data-conversation-history]') === refs.history &&
          refs.history.isConnected,
        sectionSame: panel.querySelector('[data-ticket-conversation]') === refs.section,
        textareaSame: panel.querySelector('#reply textarea[name="body"]') === refs.textarea,
        bodySame: panel.querySelector('.detail-body') === refs.body,
        oldReply: panel.querySelector('[data-conversation-history]').innerText.includes('最初の返信です。'),
        newReply: panel.querySelector('[data-conversation-history]').innerText.includes('別の担当者の確認待ちです。'),
        version: Number(panel.querySelector('#quick-manage-ticket')?.dataset.version ?? 0),
        current: panel.querySelector('[data-ticket-status][aria-current="true"]')?.dataset.ticketStatus,
      };
    })()`);
    assert.equal(state.historySameNode, true);
    assert.equal(state.sectionSame, true);
    assert.equal(state.textareaSame, true);
    assert.equal(state.bodySame, true);
    assert.equal(state.oldReply, true);
    assert.equal(state.newReply, true);
    const db = await s.db.prepare('SELECT version, status FROM tickets WHERE id=?').bind(FLOW_ID).first();
    assert.equal(state.version, db.version);
    assert.equal(state.current, db.status);
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('timeline state survives status changes and focus in another input is kept', {
  timeout: 300_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha');
  const origin = s.origin;
  const created = new Date(Date.now() - 120_000).toISOString();
  await insertTicket(s, FLOW_ID, {
    title: 'タイムラインのチケット', created_at: created, updated_at: created,
  });
  const base = Date.now() - 60_000;
  for (let index = 1; index <= 25; index += 1) {
    await s.db.prepare(`INSERT INTO replies
      (id,ticket_id,author_id,visibility,body,created_at) VALUES (?,?,?,?,?,?)`).bind(
      `e6e00000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      FLOW_ID, 'agent', 'public', `返信 ${String(index).padStart(2, '0')}`,
      new Date(base + index * 1000).toISOString(),
    ).run();
  }
  const profile = await mkdtemp(join(tmpdir(), 'surf-ticket-status-timeline-'));
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const { evaluate, until, setViewport, login, click } = helpers(cdp);
    await cdp.send('Page.navigate', { url: origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await setViewport(1440, 900);
    await login('admin');
    await cdp.send('Page.navigate', { url: `${origin}/?scene=1#tickets?id=${FLOW_ID}` });
    await until(`document.readyState === 'complete' && !document.querySelector('#main').hasAttribute('aria-busy') &&
      !document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail .detail-head h2')?.innerText === 'タイムラインのチケット' &&
      document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true' &&
      !!document.querySelector('#item-detail [data-ticket-conversation] [data-action="ticket-timeline-toggle"]')`,
    'detail ready');
    await click('#item-detail [data-action="ticket-timeline-toggle"]');
    await until(`!!document.querySelector('#item-detail [data-ticket-conversation-timeline] [data-timemachinekit-mount]')?.shadowRoot &&
      document.querySelector('#item-detail [data-action="ticket-timeline-toggle"]').getAttribute('aria-pressed') === 'true'`,
    'timeline mounted');
    await until(`(() => {
      const shadow = document.querySelector('#item-detail [data-ticket-conversation-timeline] [data-timemachinekit-mount]')?.shadowRoot;
      return !!shadow?.querySelector('button.load-older:not([hidden]):not([disabled])');
    })()`, 'timeline older button');
    await evaluate(`(() => {
      const shadow = document.querySelector('#item-detail [data-ticket-conversation-timeline] [data-timemachinekit-mount]').shadowRoot;
      shadow.querySelector('button.load-older').click();
    })()`);
    await until(`document.querySelector('#item-detail [data-ticket-conversation-timeline] [data-timemachinekit-mount]')
      ?.shadowRoot?.textContent.includes('返信 01')`, 'timeline older loaded');
    await evaluate(`(() => {
      const host = document.querySelector('#item-detail [data-ticket-conversation-timeline]');
      const mount = host.querySelector('[data-timemachinekit-mount]');
      window.__timelineRefs = {
        host,
        mount,
        shadow: mount.shadowRoot,
        textarea: document.querySelector('#reply textarea[name="body"]'),
        history: document.querySelector('#item-detail [data-conversation-history]'),
      };
    })()`);

    // A status change with no new reply leaves the timeline and its loaded
    // older page intact.
    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="pending"][aria-current="true"]') &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy')`, 'pending with timeline');
    const timelineAfter = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const refs = window.__timelineRefs;
      return {
        hostSame: panel.querySelector('[data-ticket-conversation-timeline]') === refs.host &&
          refs.host.isConnected,
        mountSame: panel.querySelector('[data-ticket-conversation-timeline] [data-timemachinekit-mount]') ===
          refs.mount && refs.mount.isConnected,
        shadowSame: refs.mount.shadowRoot === refs.shadow,
        olderStillThere: refs.mount.shadowRoot.textContent.includes('返信 01'),
        pressed: panel.querySelector('[data-action="ticket-timeline-toggle"]').getAttribute('aria-pressed'),
        historySame: panel.querySelector('[data-conversation-history]') === refs.history,
        textareaSame: panel.querySelector('#reply textarea[name="body"]') === refs.textarea,
      };
    })()`);
    assert.deepEqual(timelineAfter, {
      hostSame: true,
      mountSame: true,
      shadowSame: true,
      olderStillThere: true,
      pressed: 'true',
      historySame: true,
      textareaSame: true,
    });

    // Moving focus to another input while the refresh is in flight must not
    // steal focus back to the status group when it completes.
    await evaluate(`(() => {
      window.__focusGate = {};
      window.__focusGate.promise = new Promise((resolve) => { window.__focusRelease = resolve; });
      window.__focusReached = false;
      const real = window.fetch;
      window.fetch = async (input, init = {}) => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
        const method = String(init.method ?? 'GET').toUpperCase();
        if (!window.__focusReached && method === 'GET' && url.pathname === '/api/v1/tickets/${FLOW_ID}') {
          window.__focusReached = true;
          await window.__focusGate.promise;
        }
        return real(input, init);
      };
    })()`);
    await click('#item-detail [data-action="set-ticket-status"][data-status="open"]');
    await until(`window.__focusReached === true`, 'focus GET gated');
    await evaluate(`(() => {
      const body = document.querySelector('#reply textarea[name="body"]');
      body.focus();
      body.value = '処理中に入力した下書き';
      body.setSelectionRange(2, 4);
      body.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await evaluate(`window.__focusRelease()`);
    await until(`!document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy') &&
      document.querySelector('#item-detail [data-ticket-status="open"][aria-current="true"]')`, 'focus status open');
    const focused = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const body = panel.querySelector('#reply textarea[name="body"]');
      return {
        activeIsTextarea: document.activeElement === body,
        sameTextarea: body === window.__timelineRefs.textarea,
        value: body.value,
        start: body.selectionStart,
        end: body.selectionEnd,
        timelineSame: panel.querySelector('[data-ticket-conversation-timeline] [data-timemachinekit-mount]') ===
          window.__timelineRefs.mount && window.__timelineRefs.mount.isConnected,
      };
    })()`);
    assert.deepEqual(focused, {
      activeIsTextarea: true,
      sameTextarea: true,
      value: '処理中に入力した下書き',
      start: 2,
      end: 4,
      timelineSame: true,
    });
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('the list updates its row, filtered membership, scroll and view counts without loading', {
  timeout: 300_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha');
  const origin = s.origin;
  await insertTicket(s, LIST_TARGET, {
    title: '一覧で状態が変わるチケット', assignee_id: 'agent', created_at: new Date(Date.now() - 60_000).toISOString(),
  });
  await insertTicket(s, OTHER_ID, {
    title: '一覧で残る別のチケット', assignee_id: 'agent',
  });
  const now = new Date().toISOString();
  for (let index = 0; index < 14; index += 1) {
    await insertTicket(s, `e6d00000-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`, {
      title: `一覧スクロール用 ${index}`, assignee_id: 'agent', created_at: now, updated_at: now,
    });
  }
  const profile = await mkdtemp(join(tmpdir(), 'surf-ticket-status-list-'));
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const { evaluate, until, setViewport, login, click, go } = helpers(cdp);
    await cdp.send('Page.navigate', { url: origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await setViewport(1440, 900);
    await login('agent');
    await cdp.send('Page.navigate', { url: `${origin}/?scene=1#tickets` });
    await until(`document.readyState === 'complete' && !document.querySelector('#main').hasAttribute('aria-busy') &&
      !!document.querySelector('#main [data-row-id="${LIST_TARGET}"] [data-open]')`, 'list ready');
    await until(`document.querySelector('#main [data-view-count="mine"]')?.textContent.trim() !== ''`, 'view counts');
    const mineBefore = Number(await evaluate(`document.querySelector('#main [data-view-count="mine"]').textContent`));

    await evaluate(`document.querySelector('#main [data-row-id="${LIST_TARGET}"] [data-open]').click()`);
    await until(`!document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail .detail-head h2')?.innerText === '一覧で状態が変わるチケット' &&
      document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'target panel');
    await sleep(100);
    await evaluate(`(() => {
      const main = document.querySelector('#main');
      main.scrollTop = 140;
      window.__listRefs = {
        other: document.querySelector('#main [data-row-id="${OTHER_ID}"]'),
        target: document.querySelector('#main [data-row-id="${LIST_TARGET}"]'),
        rowCount: document.querySelectorAll('#main [data-ticket-list] tbody tr').length,
      };
      window.__listLoading = false;
      window.__observer = new MutationObserver(() => {
        if (document.querySelector('#main [data-ticket-list]')?.innerText.includes('読み込み中')) {
          window.__listLoading = true;
        }
      });
      window.__observer.observe(document.querySelector('#main [data-ticket-list]'), {
        childList: true, subtree: true, characterData: true,
      });
    })()`);
    const listTop = await evaluate(`document.querySelector('#main').scrollTop`);
    assert.ok(listTop > 0, `list scrolled: ${listTop}`);

    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="pending"][aria-current="true"]') &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy') &&
      document.querySelector('#main [data-row-id="${LIST_TARGET}"] .badge.pending')`, 'row pending');
    const afterPending = await evaluate(`(() => {
      const row = document.querySelector('#main [data-row-id="${LIST_TARGET}"]');
      return {
        otherKept: Boolean(document.querySelector('#main [data-row-id="${OTHER_ID}"]')),
        targetReplaced: row !== window.__listRefs.target,
        selected: row.classList.contains('selected'),
        expanded: row.querySelector('[data-open]').getAttribute('aria-expanded'),
        scrollTop: document.querySelector('#main').scrollTop,
        rows: document.querySelectorAll('#main [data-ticket-list] tbody tr').length,
        loading: window.__listLoading,
      };
    })()`);
    assert.equal(afterPending.otherKept, true);
    assert.equal(afterPending.targetReplaced, true);
    assert.equal(afterPending.selected, true);
    assert.equal(afterPending.expanded, 'true');
    assert.ok(Math.abs(afterPending.scrollTop - listTop) <= 2, `${afterPending.scrollTop} vs ${listTop}`);
    assert.equal(afterPending.rows, await evaluate(`window.__listRefs.rowCount`));
    assert.equal(afterPending.loading, false);

    await click('#item-detail [data-action="resolve-ticket"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="resolved"][aria-current="true"]') &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy') &&
      document.querySelector('#main [data-row-id="${LIST_TARGET}"] .badge.resolved')`, 'row resolved');
    // The deadline column comes from the server, not from the old row.
    await until(`document.querySelector('#main [data-row-id="${LIST_TARGET}"] .due-cell')?.innerText.includes('完了')`,
      'row deadline follows the status');
    await until(`Number(document.querySelector('#main [data-view-count="mine"]').textContent) === ${mineBefore - 1}`,
      'view count decremented');
    assert.equal(await evaluate(`window.__listLoading`), false);

    // A status-filtered list drops a row that no longer matches, revalidating
    // quietly without a loading message and keeping the scroll position.
    await go('#tickets?status=open');
    await until(`location.hash === '#tickets?status=open' &&
      !document.querySelector('#main').hasAttribute('aria-busy') &&
      !!document.querySelector('#main [data-ticket-list] [data-row-id="${OTHER_ID}"] [data-open]')`, 'filtered list');
    await evaluate(`document.querySelector('#main [data-row-id="${OTHER_ID}"] [data-open]').click()`);
    await until(`!document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail .detail-head h2')?.innerText === '一覧で残る別のチケット' &&
      document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'filtered panel');
    await sleep(100);
    await evaluate(`(() => {
      const main = document.querySelector('#main');
      main.scrollTop = 120;
      window.__filterScroll = main.scrollTop;
      window.__filterLoading = false;
      window.__filterObserver = new MutationObserver(() => {
        if (document.querySelector('#main [data-ticket-list]')?.innerText.includes('読み込み中')) {
          window.__filterLoading = true;
        }
      });
      window.__filterObserver.observe(document.querySelector('#main [data-ticket-list]'), {
        childList: true, subtree: true, characterData: true,
      });
    })()`);
    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`!document.querySelector('#main [data-ticket-list] [data-row-id="${OTHER_ID}"]') &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy') &&
      document.querySelector('#item-detail [data-ticket-status="pending"][aria-current="true"]')`, 'filtered row removed');
    const filtered = await evaluate(`({
      loading: window.__filterLoading,
      scrollTop: document.querySelector('#main').scrollTop,
      originalScroll: window.__filterScroll,
      rows: document.querySelectorAll('#main [data-ticket-list] tbody tr').length,
    })`);
    assert.equal(filtered.loading, false);
    assert.ok(filtered.rows > 0);
    assert.ok(Math.abs(filtered.scrollTop - filtered.originalScroll) <= 2,
      `filtered scroll ${filtered.scrollTop} vs ${filtered.originalScroll}`);

    // Returning to the open state puts the row back through the same quiet
    // list revalidation without showing a loading state.
    await click('#item-detail [data-action="set-ticket-status"][data-status="open"]');
    await until(`!!document.querySelector('#main [data-ticket-list] [data-row-id="${OTHER_ID}"] [data-open]') &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy') &&
      document.querySelector('#item-detail [data-ticket-status="open"][aria-current="true"]')`, 'filtered row restored');
    const restored = await evaluate(`({
      loading: window.__filterLoading,
      selected: document.querySelector('#main [data-row-id="${OTHER_ID}"]').classList.contains('selected'),
      scrollTop: document.querySelector('#main').scrollTop,
    })`);
    assert.equal(restored.loading, false);
    assert.equal(restored.selected, true);
    assert.ok(Math.abs(restored.scrollTop - filtered.originalScroll) <= 2,
      `restored scroll ${restored.scrollTop} vs ${filtered.originalScroll}`);
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('PATCH failure, GET failure and opening another ticket never overwrite the current screen', {
  timeout: 300_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha');
  const origin = s.origin;
  await insertTicket(s, FLOW_ID, { title: '失敗と競合のチケット' });
  await insertTicket(s, OTHER_ID, { title: '別のチケットへ移る' });
  const profile = await mkdtemp(join(tmpdir(), 'surf-ticket-status-failure-'));
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const { evaluate, until, setViewport, login, click } = helpers(cdp);
    await cdp.send('Page.navigate', { url: origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await setViewport(1440, 900);
    await login('admin');
    await cdp.send('Page.navigate', { url: `${origin}/?scene=1#tickets?id=${FLOW_ID}` });
    await until(`document.readyState === 'complete' && !document.querySelector('#main').hasAttribute('aria-busy') &&
      !document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail .detail-head h2')?.innerText === '失敗と競合のチケット' &&
      document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'detail ready');
    // PATCH failure restores the old state display and shows the existing alert.
    await evaluate(`(() => {
      const real = window.fetch;
      window.__failPatch = true;
      window.fetch = async (input, init = {}) => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
        const method = String(init.method ?? 'GET').toUpperCase();
        if (window.__failPatch && method === 'PATCH' && url.pathname === '/api/v1/tickets/${FLOW_ID}') {
          return new Response(JSON.stringify({ message: '一時的に保存できませんでした。' }),
            { status: 500, headers: { 'content-type': 'application/json' } });
        }
        return real(input, init);
      };
    })()`);
    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`!document.querySelector('#item-detail [data-ticket-action-error]').hidden &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy')`, 'PATCH failure alert');
    const patchFailure = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      return {
        current: panel.querySelector('[data-ticket-status][aria-current="true"]')?.dataset.ticketStatus,
        error: panel.querySelector('[data-ticket-action-error]').innerText,
        pendingDisabled: panel.querySelector('[data-ticket-status="pending"]').disabled,
        openDisabled: panel.querySelector('[data-ticket-status="open"]').disabled,
        toast: document.querySelector('#toast').textContent,
      };
    })()`);
    assert.equal(patchFailure.current, 'open');
    assert.match(patchFailure.error, /一時的に保存できませんでした|処理を完了できませんでした/);
    assert.equal(patchFailure.pendingDisabled, false);
    assert.equal(patchFailure.openDisabled, true);
    assert.equal((await s.db.prepare('SELECT status FROM tickets WHERE id=?').bind(FLOW_ID).first()).status, 'open');

    // GET detail failure after a successful PATCH: the save succeeded, the old
    // display stays, a reload action appears and stale actions are disabled.
    await evaluate(`(() => {
      window.__failPatch = false;
      window.__failGet = true;
      const real = window.fetch;
      window.fetch = async (input, init = {}) => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
        const method = String(init.method ?? 'GET').toUpperCase();
        if (window.__failGet && method === 'GET' && url.pathname === '/api/v1/tickets/${FLOW_ID}') {
          return new Response(JSON.stringify({ message: '読み込みに失敗しました。' }),
            { status: 500, headers: { 'content-type': 'application/json' } });
        }
        return real(input, init);
      };
    })()`);
    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`!document.querySelector('#item-detail [data-ticket-action-error]').hidden &&
      !!document.querySelector('#item-detail [data-ticket-action-error] [data-action="reload-ticket"]') &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy')`, 'GET failure alert');
    const getFailure = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const slot = panel.querySelector('[data-ticket-action-error]');
      return {
        text: slot.innerText,
        reload: slot.querySelector('[data-action="reload-ticket"]')?.innerText,
        current: panel.querySelector('[data-ticket-status][aria-current="true"]')?.dataset.ticketStatus,
        buttonsDisabled: [...panel.querySelectorAll('.ticket-actionbar button')].map((button) => button.disabled),
        toast: document.querySelector('#toast').textContent,
        requestCount: window.__requests?.length ?? 0,
      };
    })()`);
    assert.match(getFailure.text, /変更は保存しました。最新の内容を読み込めませんでした。/);
    assert.equal(getFailure.reload, '読み直す');
    assert.equal(getFailure.current, 'open');
    assert.ok(getFailure.buttonsDisabled.every(Boolean));
    assert.match(getFailure.toast, /チケットを更新しました/);
    assert.equal((await s.db.prepare('SELECT status FROM tickets WHERE id=?').bind(FLOW_ID).first()).status, 'pending');

    // Reloading from the alert reads the new state and clears the stale guard.
    await evaluate(`window.__failGet = false`);
    await click('#item-detail [data-ticket-action-error] [data-action="reload-ticket"]');
    await until(`!document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail [data-ticket-status="pending"][aria-current="true"]') &&
      document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true' &&
      document.querySelector('#item-detail [data-ticket-action-error]').hidden`, 'reload after GET failure');

    // While a refresh is in flight, opening another ticket discards the old
    // result instead of writing it into the new pane.
    await evaluate(`(() => {
      window.__raceGate = {};
      window.__raceGate.promise = new Promise((resolve) => { window.__raceRelease = resolve; });
      window.__raceReached = false;
      const real = window.fetch;
      window.fetch = async (input, init = {}) => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
        const method = String(init.method ?? 'GET').toUpperCase();
        if (!window.__raceReached && method === 'GET' && url.pathname === '/api/v1/tickets/${FLOW_ID}') {
          window.__raceReached = true;
          await window.__raceGate.promise;
        }
        return real(input, init);
      };
    })()`);
    await click('#item-detail [data-action="set-ticket-status"][data-status="open"]');
    await until(`window.__raceReached === true`, 'race GET gated');
    await evaluate(`document.querySelector('#main [data-row-id="${OTHER_ID}"] [data-open]').click()`);
    await until(`!document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail .detail-head h2')?.innerText === '別のチケットへ移る' &&
      document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'other ticket opened');
    await evaluate(`window.__raceRelease()`);
    await sleep(250);
    const race = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      return {
        title: panel.querySelector('.detail-head h2')?.innerText,
        current: panel.querySelector('[data-ticket-status][aria-current="true"]')?.dataset.ticketStatus,
        error: panel.querySelector('[data-ticket-action-error]').hidden,
        toast: document.querySelector('#toast').textContent,
        openPending: Boolean(panel.querySelector('#reply textarea[name="body"]')),
      };
    })()`);
    assert.equal(race.title, '別のチケットへ移る');
    assert.equal(race.current, 'open');
    assert.equal(race.error, true);
    assert.equal(race.openPending, true);

    // The save itself went through, so the row left behind must show it even
    // though the pane that asked for it is gone.
    const rowBadge = `document.querySelector('#main [data-row-id="${FLOW_ID}"]')?.innerText`;
    await until(`${rowBadge}?.includes('未対応')`, 'row follows the saved status after switching tickets');

    // Same when the pane is closed while the save is still on its way.
    await evaluate(`document.querySelector('#main [data-row-id="${FLOW_ID}"] [data-open]').click()`);
    await until(`document.querySelector('#item-detail .detail-head h2')?.innerText === '失敗と競合のチケット' &&
      document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'first ticket reopened');
    await evaluate(`(() => {
      window.__saveReached = false;
      const gate = new Promise((resolve) => { window.__saveRelease = resolve; });
      const real = window.fetch;
      window.fetch = async (input, init = {}) => {
        const response = await real(input, init);
        if (String(init.method ?? 'GET').toUpperCase() === 'PATCH') {
          window.__saveReached = true;
          await gate;
        }
        return response;
      };
    })()`);
    await click('#item-detail [data-action="set-ticket-status"][data-status="pending"]');
    await until(`window.__saveReached === true`, 'save gated');
    await evaluate(`document.querySelector('#item-detail .detail-head [data-action="close-detail"]').click()`);
    await until(`document.querySelector('#item-detail').hidden`, 'pane closed');
    await evaluate(`window.__saveRelease()`);
    await until(`${rowBadge}?.includes('保留')`, 'row follows the saved status after closing');
    assert.equal(await evaluate(`document.querySelector('#item-detail').hidden`), true);
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('full screen, incident state, 390px width and requester confirm/reopen stay in place', {
  timeout: 300_000,
  skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true });
  const origin = s.origin;
  await insertTicket(s, FLOW_ID, { title: '全画面の状態更新' });
  await insertTicket(s, RESOLVED_ID, {
    title: '依頼者が確認して再開する', status: 'resolved',
  });
  await insertTicket(s, RESOLVED_FULL_ID, {
    title: '全画面で依頼者が再開する', status: 'resolved',
  });
  const requesterCookie = await s.login('requester');
  const incidentResponse = await s.call('tickets', requesterCookie, {
    intakeVersion: '1', topic: 'network', title: 'インシデント状態のその場更新',
    description: 'インシデント状態の試験です。', impact: 2, urgency: 2,
  });
  assert.equal(incidentResponse.status, 201);
  const incidentId = (await incidentResponse.json()).ticket.id;
  const profile = await mkdtemp(join(tmpdir(), 'surf-ticket-status-modes-'));
  let chrome;
  let cdp;
  try {
    ({ chrome, cdp } = await launchChrome(profile));
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const { evaluate, until, setViewport, login, click, go } = helpers(cdp);
    await cdp.send('Page.navigate', { url: origin });
    await until(`document.readyState === 'complete'`, 'origin');
    await setViewport(1440, 900);
    await login('admin');

    // Full-screen ticket route keeps the flow, composer and scroll in place.
    await cdp.send('Page.navigate', { url: `${origin}/?scene=1#ticket/${FLOW_ID}` });
    await until(`document.readyState === 'complete' && !document.querySelector('#main').hasAttribute('aria-busy') &&
      !!document.querySelector('#main [data-ticket-detail] [data-ticket-conversation]') &&
      !!document.querySelector('#main [data-ticket-extras] [data-sla-ticket]') &&
      document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'full screen ready');
    await evaluate(`(() => {
      const main = document.querySelector('#main');
      const body = document.querySelector('#main #reply textarea[name="body"]');
      body.value = '全画面でも残る下書き';
      body.dispatchEvent(new Event('input', { bubbles: true }));
      main.scrollTop = 300;
      window.__fullRefs = {
        flow: document.querySelector('#main [data-ticket-detail]'),
        textarea: body,
        info: document.querySelector('#main [data-ticket-info]'),
      };
      window.__fullFrames = [];
      window.__fullMonitoring = true;
      const tick = () => {
        if (!window.__fullMonitoring) return;
        const main = document.querySelector('#main');
        const flow = window.__fullRefs.flow;
        window.__fullFrames.push({
          loading: main.innerText.includes('読み込み中'),
          scrollTop: main.scrollTop,
          height: flow?.isConnected ? flow.getBoundingClientRect().height : 0,
          sameFlow: document.querySelector('#main [data-ticket-detail]') === flow,
        });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })()`);
    await click('#main [data-action="set-ticket-status"][data-status="pending"]');
    await until(`document.querySelector('#main [data-ticket-status="pending"][aria-current="true"]') &&
      !document.querySelector('#main .ticket-actionbar').hasAttribute('data-busy') &&
      document.querySelector('#toast').textContent.includes('チケットを更新しました')`, 'full screen pending');
    const full = await evaluate(`(async () => {
      // Under load no frame may have been painted yet, which would leave nothing to compare.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.__fullMonitoring = false;
      const main = document.querySelector('#main');
      const frames = window.__fullFrames.slice();
      return {
        flowSame: main.querySelector('[data-ticket-detail]') === window.__fullRefs.flow &&
          window.__fullRefs.flow.isConnected,
        textareaSame: main.querySelector('#reply textarea[name="body"]') === window.__fullRefs.textarea,
        value: main.querySelector('#reply textarea[name="body"]').value,
        infoSame: main.querySelector('[data-ticket-info]') === window.__fullRefs.info,
        scrollTop: main.scrollTop,
        loadingFrames: frames.filter((frame) => frame.loading).length,
        flowFrames: frames.filter((frame) => !frame.sameFlow).length,
        minHeight: Math.min(...frames.map((frame) => frame.height)),
        minScroll: Math.min(...frames.map((frame) => frame.scrollTop)),
        maxScroll: Math.max(...frames.map((frame) => frame.scrollTop)),
      };
    })()`);
    assert.equal(full.flowSame, true);
    assert.equal(full.textareaSame, true);
    assert.equal(full.value, '全画面でも残る下書き');
    assert.equal(full.infoSame, true);
    assert.ok(Math.abs(full.scrollTop - 300) <= 1, `full scroll ${full.scrollTop}`);
    assert.equal(full.loadingFrames, 0);
    assert.equal(full.flowFrames, 0);
    assert.ok(full.minHeight > 400);
    assert.ok(full.minScroll >= 298 && full.maxScroll <= 302,
      `full scroll frames ${full.minScroll}..${full.maxScroll}`);

    // Incident state buttons stay in place and update the quick form choices.
    await go(`#tickets?id=${incidentId}`);
    await until(`!document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail .detail-head h2')?.innerText === 'インシデント状態のその場更新' &&
      document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'incident ready');
    assert.equal(await evaluate(`!!document.querySelector('#item-detail .actionbar-state [data-incident-state]')`), true);
    await evaluate(`window.__incidentButtons = [...document.querySelectorAll('#item-detail [data-ticket-status]')]`);
    await click('#item-detail [data-action="set-ticket-status"][data-status="working"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="working"][aria-current="true"]') &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy')`, 'incident working');
    const incident = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const buttons = [...panel.querySelectorAll('[data-ticket-status]')];
      return {
        buttonsSame: buttons.length === window.__incidentButtons.length &&
          buttons.every((button, index) => button === window.__incidentButtons[index] && button.isConnected),
        quickStatus: panel.querySelector('#quick-manage-ticket [name="status"]').value,
        quickVersion: Number(panel.querySelector('#quick-manage-ticket').dataset.version),
        loading: panel.innerText.includes('読み込み中'),
        staleBadge: Boolean(panel.querySelector('.actionbar-state [data-incident-state]')),
      };
    })()`);
    assert.equal(incident.buttonsSame, true);
    assert.equal(incident.quickStatus, 'working');
    assert.equal(incident.loading, false);
    assert.equal(incident.staleBadge, false);
    const incidentDb = await s.db.prepare(`SELECT t.version, i.state FROM tickets t
      JOIN surf_incidents i ON i.ticket_id=t.id WHERE t.id=?`).bind(incidentId).first();
    assert.equal(incident.quickVersion, incidentDb.version);
    assert.equal(incidentDb.state, 'working');

    // 390px phone width keeps the moved status area, composer and scroll.
    await setViewport(390, 844);
    await go(`#tickets?id=${FLOW_ID}`);
    await until(`!document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail .detail-head h2')?.innerText === '全画面の状態更新' &&
      document.querySelector('#item-detail .detail-status')?.parentElement?.classList.contains('detail-body') &&
      document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true'`, 'phone panel ready');
    await sleep(100);
    await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      panel.scrollTop = 300;
      window.__phoneRefs = {
        body: panel.querySelector('.detail-body'),
        textarea: panel.querySelector('#reply textarea[name="body"]'),
        status: panel.querySelector('.detail-status'),
        infoTop: panel.querySelector('[data-ticket-info]').getBoundingClientRect().top,
      };
    })()`);
    await click('#item-detail [data-action="set-ticket-status"][data-status="open"]');
    await until(`document.querySelector('#item-detail [data-ticket-status="open"][aria-current="true"]') &&
      !document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy')`, 'phone open');
    const phone = await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      return {
        bodySame: panel.querySelector('.detail-body') === window.__phoneRefs.body,
        textareaSame: panel.querySelector('#reply textarea[name="body"]') === window.__phoneRefs.textarea,
        statusSame: panel.querySelector('.detail-status') === window.__phoneRefs.status,
        statusInBody: panel.querySelector('.detail-status')?.parentElement?.classList.contains('detail-body'),
        scrollTop: panel.scrollTop,
        infoTop: panel.querySelector('[data-ticket-info]').getBoundingClientRect().top,
        loading: panel.innerText.includes('読み込み中'),
        overflow: panel.scrollWidth - panel.clientWidth,
        docOverflow: document.documentElement.scrollWidth - innerWidth,
      };
    })()`);
    assert.equal(phone.bodySame, true);
    assert.equal(phone.textareaSame, true);
    assert.equal(phone.statusSame, true);
    assert.equal(phone.statusInBody, true);
    assert.ok(phone.scrollTop >= 299 && phone.scrollTop <= 330, `phone scroll ${phone.scrollTop}`);
    assert.ok(Math.abs(phone.infoTop - await evaluate(`window.__phoneRefs.infoTop`)) <= 2,
      `phone visible content did not jump: ${phone.infoTop}`);
    assert.equal(phone.loading, false);
    assert.ok(phone.overflow <= 1 && phone.docOverflow <= 0, JSON.stringify(phone));

    // Requester confirms and reopens a resolved ticket; the draft returns.
    await setViewport(1440, 900);
    await login('requester');
    await cdp.send('Page.navigate', { url: `${origin}/?scene=2#tickets?id=${RESOLVED_ID}` });
    await until(`document.readyState === 'complete' && !document.querySelector('#main').hasAttribute('aria-busy') &&
      !document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail .detail-head h2')?.innerText === '依頼者が確認して再開する' &&
      !!document.querySelector('#item-detail [data-action="confirm-ticket"]') &&
      !!document.querySelector('#reply') &&
      !!document.querySelector('#item-detail [data-ticket-extras] [data-sla-ticket]') &&
      !document.querySelector('#item-detail .loading')`, 'requester resolved ready');
    await evaluate(`(() => {
      const panel = document.querySelector('#item-detail');
      const body = panel.querySelector('#reply textarea[name="body"]');
      body.value = '確認して再開しても残る下書き';
      body.dispatchEvent(new Event('input', { bubbles: true }));
      window.__requesterRefs = { body: panel.querySelector('.detail-body') };
    })()`);
    await click('#item-detail [data-action="confirm-ticket"]');
    await until(`!document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy') &&
      !!document.querySelector('#item-detail .actionbar-state .badge.closed') &&
      !document.querySelector('#item-detail #reply') &&
      !!document.querySelector('#item-detail [data-ticket-reply-unavailable]') &&
      !!document.querySelector('#item-detail [data-action="reopen-ticket"]')`, 'requester closed');
    assert.equal(await evaluate(`document.querySelector('#item-detail .detail-body') === window.__requesterRefs.body`), true);
    assert.equal(await evaluate(`document.querySelector('#item-detail').innerText.includes('読み込み中')`), false);
    await click('#item-detail [data-action="reopen-ticket"]');
    await until(`!document.querySelector('#item-detail .ticket-actionbar').hasAttribute('data-busy') &&
      !!document.querySelector('#item-detail .actionbar-state .badge.open') &&
      !!document.querySelector('#item-detail #reply') &&
      document.querySelector('#item-detail #reply textarea[name="body"]').value === '確認して再開しても残る下書き'`,
    'requester reopened');
    assert.equal(await evaluate(`document.querySelector('#item-detail .detail-body') === window.__requesterRefs.body`), true);
    assert.equal(await evaluate(`document.querySelector('#item-detail').innerText.includes('読み込み中')`), false);

    // The same requester actions in the full-screen route keep the flow node.
    await cdp.send('Page.navigate', { url: `${origin}/?scene=3#ticket/${RESOLVED_FULL_ID}` });
    await until(`document.readyState === 'complete' && !document.querySelector('#main').hasAttribute('aria-busy') &&
      document.querySelector('#main .page-heading h1')?.innerText === '全画面で依頼者が再開する' &&
      !!document.querySelector('#main [data-action="confirm-ticket"]') && !!document.querySelector('#main #reply') &&
      !!document.querySelector('#main [data-ticket-extras] [data-sla-ticket]') &&
      !document.querySelector('#main .loading')`,
    'full requester ready');
    await evaluate(`(() => {
      const main = document.querySelector('#main');
      const body = main.querySelector('#reply textarea[name="body"]');
      body.value = '全画面の再開でも戻る下書き';
      body.dispatchEvent(new Event('input', { bubbles: true }));
      window.__fullRequesterFlow = main.querySelector('[data-ticket-detail]');
    })()`);
    await click('#main [data-action="confirm-ticket"]');
    await until(`!document.querySelector('#main .ticket-actionbar').hasAttribute('data-busy') &&
      !!document.querySelector('#main .actionbar-state .badge.closed') &&
      !!document.querySelector('#main [data-ticket-reply-unavailable]') &&
      !!document.querySelector('#main [data-action="reopen-ticket"]')`, 'full requester closed');
    assert.equal(await evaluate(`document.querySelector('#main [data-ticket-detail]') === window.__fullRequesterFlow`), true);
    await click('#main [data-action="reopen-ticket"]');
    await until(`!document.querySelector('#main .ticket-actionbar').hasAttribute('data-busy') &&
      !!document.querySelector('#main .actionbar-state .badge.open') &&
      document.querySelector('#main #reply textarea[name="body"]')?.value === '全画面の再開でも戻る下書き'`,
    'full requester reopened');
    assert.equal(await evaluate(`document.querySelector('#main [data-ticket-detail]') === window.__fullRequesterFlow`), true);
    assert.equal(await evaluate(`document.querySelector('#main').innerText.includes('読み込み中')`), false);
  } finally {
    cdp?.close();
    await stopChrome(chrome);
    await s.close();
    await rm(profile, { recursive: true, force: true });
  }
});
