import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

function element(extra = {}) {
  return {
    attributes: new Map(),
    addEventListener() {},
    removeEventListener() {},
    setAttribute(name, value) { this.attributes.set(name, String(value)); },
    removeAttribute(name) { this.attributes.delete(name); },
    hasAttribute(name) { return this.attributes.has(name); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    replaceChildren() { this.innerHTML = ''; },
    focus() { document.activeElement = this; },
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    dataset: {},
    style: {},
    hidden: false,
    isConnected: true,
    disabled: false,
    textContent: '',
    innerHTML: '',
    scrollTop: 0,
    ...extra,
  };
}

const elements = new Map();
const main = element({
  contains(value) {
    return value === main || value === listHost || listHost.contains(value)
      || value === bulkBar || value === bulkResult;
  },
});
const body = element();

let listRenders = 0;
let currentRows = [];
let currentBoxes = [];
let loadMoreButton = null;
let listChildren = new Set();
const listHost = element();
function parseList(html) {
  for (const old of listChildren) old._listChild = false;
  if (document.activeElement?._listChild) document.activeElement = body;
  currentRows = [];
  currentBoxes = [];
  loadMoreButton = null;
  listChildren = new Set();
  for (const match of html.matchAll(/<tr data-row-id="([^"]+)"/g)) {
    const id = match[1];
    const link = element({ dataset: { open: id } });
    const row = element({
      dataset: { rowId: id },
      querySelector(selector) { return selector === '[data-open]' ? link : null; },
    });
    row.link = link;
    for (const child of [row, link]) {
      child._listChild = true;
      listChildren.add(child);
    }
    currentRows.push(row);
  }
  for (const match of html.matchAll(/<input[^>]*data-bulk-check="([^"]+)"[^>]*>/g)) {
    const box = element({ dataset: { bulkCheck: match[1] }, checked: /\schecked/.test(match[0]) });
    box.matches = (selector) => selector.includes('data-bulk-check');
    box._listChild = true;
    listChildren.add(box);
    currentBoxes.push(box);
  }
  if (/data-action="ticket-load-more"/.test(html)) {
    loadMoreButton = element({ dataset: { action: 'ticket-load-more' } });
    loadMoreButton._listChild = true;
    listChildren.add(loadMoreButton);
  }
}
Object.defineProperty(listHost, 'innerHTML', {
  configurable: true,
  get() { return listHost._html ?? ''; },
  set(value) {
    listHost._html = String(value ?? '');
    listRenders += 1;
    parseList(listHost._html);
  },
});
listHost.contains = function contains(value) {
  return value === listHost || listChildren.has(value);
};
listHost.querySelectorAll = function querySelectorAll(selector) {
  if (selector === '[data-bulk-check]') return currentBoxes;
  if (selector === '[data-row-id]') return currentRows;
  return [];
};

const bulkCount = element();
const bulkBar = element({
  hidden: true,
  querySelector(selector) { return selector === '[data-bulk-count]' ? bulkCount : null; },
  querySelectorAll() { return []; },
});
const bulkResult = element({ hidden: true });

for (const selector of [
  '#main', '#nav', '#account', '#dialog', '#dialog-content', '#toast',
  '#shell', '#item-detail', '#crumb', '#theme-toggle',
]) elements.set(selector, element());
elements.set('#main', main);
elements.set('#item-detail', element({ hidden: true, dataset: {} }));

globalThis.document = {
  body,
  activeElement: body,
  querySelector(selector) {
    if (selector === '#main [data-ticket-list]') return listHost;
    if (selector === '#main [data-bulk-bar]') return bulkBar;
    if (selector === '#main [data-bulk-result]') return bulkResult;
    if (selector === '#main [data-bulk-all]') return null;
    if (selector === '#main [data-view-count]') return null;
    if (selector === '#main [data-ticket-pagination] [data-action="ticket-load-more"]') return loadMoreButton;
    if (selector === '#quick-manage-ticket') return null;
    return elements.get(selector) ?? null;
  },
  querySelectorAll(selector) {
    if (selector === '#main [data-row-id]' || selector === '#main [data-ticket-list] [data-row-id]') {
      return currentRows;
    }
    if (selector === '#main [data-ticket-list] [data-bulk-check]'
      || selector === '[data-bulk-check], [data-bulk-all]') return currentBoxes;
    return [];
  },
  createElement() { return element(); },
  documentElement: { dataset: {}, style: {}, lang: 'ja' },
  title: '',
  addEventListener() {},
  removeEventListener() {},
  visibilityState: 'visible',
};
globalThis.window = {
  matchMedia() { return { matches: false, addEventListener() {} }; },
  addEventListener() {},
  removeEventListener() {},
};
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem() { return null; }, setItem() {}, removeItem() {} },
});
globalThis.BroadcastChannel = class {
  addEventListener() {}
  postMessage() {}
  close() {}
};
globalThis.CSS = { escape(value) { return String(value); } };
globalThis.location = { hash: '' };
globalThis.history = { replaceState() {}, pushState() {} };

let handler = null;
let requests = [];
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(String(input), 'http://local');
  const path = url.pathname.replace(/^\/api\/v1\//, '') + url.search;
  requests.push(path);
  return handler(path, options);
};

function response(bodyValue, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return bodyValue; },
  };
}

const core = await import('../public/core.js');
const route = await import('../public/routes/tickets.js');

let userSeq = 0;
function agent() {
  userSeq += 1;
  return {
    id: `agent-${userSeq}`, name: `Agent ${userSeq}`, role: 'agent', authz_version: 3,
    groups: [{ id: 'helpdesk', name: 'Helpdesk' }],
  };
}

function ticket(id, overrides = {}) {
  const digits = Number(String(id).replace(/\D/g, '')) || 1;
  return {
    id, number: digits, kind: 'incident', title: `Ticket ${id}`, status: 'open',
    category: 'other', priority: 2, updated_at: '2026-12-10T00:00:00.000Z',
    group_name: 'Helpdesk', assignee: null, labels: [], merged: false, merged_into: null,
    ...overrides,
  };
}

function detailResponse(user, id) {
  const row = ticket(id, {
    description: 'detail', requester: 'Requester', created_at: '2026-12-10T00:00:00.000Z',
    tags: '', impact: 3, urgency: 3, version: 1,
  });
  return response({ ticket: row, replies: [], truncated: false, conversationPage: null, viewer: user });
}

function servePages(url, pages, revision = 'rev1') {
  const cursor = url.searchParams.get('cursor');
  const match = cursor ? /^p(\d+)$/.exec(cursor) : null;
  const index = match ? Number(match[1]) - 1 : 0;
  const rows = pages[index] ?? [];
  const nextCursor = index + 1 < pages.length ? `p${index + 2}` : null;
  return response({
    tickets: rows,
    truncated: nextCursor !== null,
    nextCursor,
    revision,
  });
}

function makeHandler({ user, listPage, detail, revision }) {
  return async (path, options = {}) => {
    const url = new URL('http://local/' + path);
    const pathname = url.pathname.slice(1);
    if (pathname === 'me') return response({ user: core.state.user ?? user });
    if (pathname === 'desk/queues') return response({ groups: [{ id: 'helpdesk', name: 'Helpdesk' }] });
    if (pathname === 'desk/labels') return response({ labels: [] });
    if (pathname === 'tickets' && (!options.method || options.method === 'GET')) {
      return listPage
        ? listPage(url, options)
        : response({ tickets: [], truncated: false, nextCursor: null, revision: 'rev1' });
    }
    if (pathname === 'tickets/revision') {
      return revision ? revision(url, options) : response({ revision: 'rev1' });
    }
    if (pathname.startsWith('tickets/')) {
      if (pathname.endsWith('/sla/alerts')) return response({ alerts: [] });
      if (pathname.endsWith('/accept')) return response({ ok: true });
      const id = decodeURIComponent(pathname.slice('tickets/'.length).split('/')[0]);
      return detail ? detail(id, url, options) : detailResponse(user, id);
    }
    return response({});
  };
}

async function beginList(user, routeHandler, hash = 'queue=all') {
  clearTimeout(core.notify.timer);
  core.state.user = user;
  core.state.page = 'tickets';
  core.state.pathId = '';
  core.state.params = new URLSearchParams(hash);
  core.state.lifecycle = new AbortController();
  core.state.current = null;
  core.state.detailRecordId = null;
  core.state.loadingSession = false;
  document.activeElement = body;
  listHost.innerHTML = '';
  parseList('');
  listRenders = 0;
  requests = [];
  const toast = elements.get('#toast');
  toast.textContent = '';
  const detailPane = elements.get('#item-detail');
  detailPane.hidden = true;
  detailPane.innerHTML = '';
  delete detailPane.dataset.fallback;
  bulkResult.textContent = '';
  bulkResult.hidden = true;
  bulkBar.hidden = true;
  handler = routeHandler;
  const html = await route.render();
  listRenders = 0;
  requests = [];
  return html;
}

function rowIds() {
  return [...listHost.innerHTML.matchAll(/<tr data-row-id="([^"]+)"/g)].map((match) => match[1]);
}

function ticketListRequests() {
  return requests.filter((path) => path === 'tickets' || path.startsWith('tickets?'));
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

afterEach(() => {
  clearTimeout(core.notify.timer);
  core.state.lifecycle?.abort();
});

test('load more refreshes changed page-one deadlines and renders once', async () => {
  const user = agent();
  const dueOverdue = {
    target: 'first_response', dueAt: '2026-12-10T01:00:00.000Z', status: 'overdue',
    remainingMinutes: 0, overdueMinutes: 30, completedAt: null, paused: false, soon: false,
  };
  const dueMet = { ...dueOverdue, status: 'met', completedAt: '2026-12-10T00:30:00.000Z' };
  let replied = false;
  const handlerFor = makeHandler({
    user,
    listPage: (url) => servePages(url, [
      [ticket('t1', { due: replied ? dueMet : dueOverdue }), ticket('t2')],
      [ticket('t3', { due: dueOverdue })],
    ]),
  });
  const html = await beginList(user, handlerFor);
  assert.match(html, /data-action="ticket-load-more"/);
  listHost.innerHTML = '';
  listRenders = 0;

  replied = true;
  await route.action('ticket-load-more', element());

  assert.equal(listRenders, 1);
  const firstRow = /<tr data-row-id="t1"[\s\S]*?<\/tr>/.exec(listHost.innerHTML)?.[0] ?? '';
  assert.match(firstRow, /期限内に完了/);
  assert.doesNotMatch(firstRow, /超過/);
  assert.match(listHost.innerHTML, /<tr data-row-id="t3"/);
});

test('load more still fetches after the five-minute cache TTL', async () => {
  const realNow = Date.now;
  let offset = 0;
  Date.now = () => realNow() + offset;
  try {
    const user = agent();
    const handlerFor = makeHandler({
      user,
      listPage: (url) => servePages(url, [
        [ticket('t1'), ticket('t2')],
        [ticket('t3')],
      ]),
    });
    await beginList(user, handlerFor);
    listRenders = 0;
    offset = 6 * 60_000;

    await route.action('ticket-load-more', element());

    assert.equal(ticketListRequests().length, 2);
    assert.equal(listRenders, 1);
    assert.deepEqual(rowIds(), ['t1', 't2', 't3']);
  } finally {
    Date.now = realNow;
  }
});

test('two continuations reach the third page without duplicates in server order', async () => {
  const user = agent();
  const pages = [
    [ticket('t1'), ticket('t2')],
    [ticket('t3'), ticket('t4')],
    [ticket('t5')],
  ];
  const handlerFor = makeHandler({ user, listPage: (url) => servePages(url, pages) });
  await beginList(user, handlerFor);
  listRenders = 0;

  await route.action('ticket-load-more', element());
  assert.deepEqual(rowIds(), ['t1', 't2', 't3', 't4']);
  await route.action('ticket-load-more', element());

  assert.deepEqual(rowIds(), ['t1', 't2', 't3', 't4', 't5']);
  assert.equal(new Set(rowIds()).size, 5);
  assert.equal(listRenders, 2);
  assert.equal(ticketListRequests().length, 5);
});

test('a transient 503 keeps the list, restores paging, and retries successfully', async () => {
  const user = agent();
  let failList = false;
  const handlerFor = makeHandler({
    user,
    listPage: (url) => {
      if (failList) return response({ message: 'temporary' }, 503);
      if (url.searchParams.get('cursor') === 'p2') {
        return response({ tickets: [ticket('t3')], truncated: false, nextCursor: null, revision: 'rev1' });
      }
      return response({
        tickets: [ticket('t1'), ticket('t2')], truncated: true, nextCursor: 'p2', revision: 'rev1',
      });
    },
    revision: () => response({ revision: 'rev2' }),
    detail: (id) => detailResponse(user, id),
  });
  await beginList(user, handlerFor);
  listHost.innerHTML = 'ORIGINAL';
  listRenders = 0;
  requests = [];
  failList = true;
  const button = element();

  await route.action('ticket-load-more', button);

  assert.equal(listHost.innerHTML, 'ORIGINAL');
  assert.equal(listRenders, 0);
  assert.equal(button.disabled, false);
  assert.equal(button.hasAttribute('aria-busy'), false);
  assert.equal(elements.get('#toast').textContent, 'temporary');
  assert.equal(ticketListRequests().length, 1);

  failList = false;
  requests = [];
  await route.openDetail('t1');
  const afterFailure = ticketListRequests();
  assert.equal(afterFailure.length, 1);
  assert.doesNotMatch(afterFailure[0], /cursor=/);

  requests = [];
  await route.action('ticket-load-more', element());
  assert.equal(ticketListRequests().length, 2);
  assert.match(listHost.innerHTML, /<tr data-row-id="t3"/);
});

test('stale responses after screen, filter, or user changes leave the list untouched', async () => {
  for (const change of ['screen', 'filter', 'user']) {
    const user = agent();
    const pending = deferred();
    let startedResolve;
    const started = new Promise((resolve) => { startedResolve = resolve; });
    let deferNext = false;
    const handlerFor = makeHandler({
      user,
      listPage: (url) => {
        if (deferNext) {
          deferNext = false;
          startedResolve();
          return pending.promise;
        }
        return servePages(url, [[ticket('t1'), ticket('t2')], [ticket('t3')]]);
      },
    });
    await beginList(user, handlerFor);
    listHost.innerHTML = 'UNTOUCHED';
    listRenders = 0;
    requests = [];
    deferNext = true;
    const more = route.action('ticket-load-more', element());
    await started;

    if (change === 'screen') core.state.page = 'knowledge';
    else if (change === 'filter') {
      core.state.params = new URLSearchParams('queue=all&q=other');
      await route.render();
    } else core.state.user = { ...user, id: `${user.id}-other` };

    pending.resolve(response({
      tickets: [ticket(`stale-${change}`)], truncated: false, nextCursor: null, revision: 'rev1',
    }));
    await more;

    assert.equal(listHost.innerHTML, 'UNTOUCHED', change);
    assert.equal(listRenders, 0, change);
  }
});

test('a cache generation change during the response re-fetches the list', async () => {
  const user = agent();
  const pending = deferred();
  let startedResolve;
  const started = new Promise((resolve) => { startedResolve = resolve; });
  let deferNext = false;
  let pageTwoCalls = 0;
  const handlerFor = makeHandler({
    user,
    listPage: (url) => {
      const cursor = url.searchParams.get('cursor');
      if (deferNext) {
        deferNext = false;
        startedResolve();
        return pending.promise;
      }
      if (cursor === 'p2') {
        pageTwoCalls += 1;
        return response({
          tickets: [ticket('t3', { title: pageTwoCalls === 1 ? 'Stale 3' : 'Fresh 3' })],
          truncated: false, nextCursor: null, revision: 'rev1',
        });
      }
      if (pageTwoCalls === 0) {
        return response({
          tickets: [ticket('t1', { title: 'Stale 1' }), ticket('t2', { title: 'Stale 2' })],
          truncated: true, nextCursor: 'p2', revision: 'rev1',
        });
      }
      return response({
        tickets: [ticket('t1', { title: 'Fresh 1' }), ticket('t2', { title: 'Fresh 2' })],
        truncated: true, nextCursor: 'p2', revision: 'rev1',
      });
    },
  });
  await beginList(user, handlerFor);
  listRenders = 0;
  requests = [];
  deferNext = true;
  const more = route.action('ticket-load-more', element());
  await started;

  await route.action('sla-scan-ticket', element({ dataset: { id: 't1' } }));
  pending.resolve(response({
    tickets: [ticket('t1', { title: 'Stale 1' }), ticket('t2', { title: 'Stale 2' })],
    truncated: true, nextCursor: 'p2', revision: 'rev1',
  }));
  await more;

  assert.equal(listRenders, 1);
  assert.deepEqual(rowIds(), ['t1', 't2', 't3']);
  assert.match(listHost.innerHTML, /Fresh 1/);
  assert.match(listHost.innerHTML, /Fresh 2/);
  assert.match(listHost.innerHTML, /Fresh 3/);
  assert.doesNotMatch(listHost.innerHTML, /Stale/);
  assert.equal(ticketListRequests().length, 4);
});

test('opening a detail during the response keeps the last list with the next page', async () => {
  const user = agent();
  const pending = deferred();
  let startedResolve;
  const started = new Promise((resolve) => { startedResolve = resolve; });
  let deferNext = false;
  let fresh = false;
  const handlerFor = makeHandler({
    user,
    listPage: (url) => {
      const cursor = url.searchParams.get('cursor');
      if (deferNext) {
        deferNext = false;
        startedResolve();
        return pending.promise;
      }
      if (cursor === 'p2') {
        return response({
          tickets: [ticket('t3', { title: fresh ? 'Fresh page 2' : 'Old page 2' })],
          truncated: false, nextCursor: null, revision: 'rev1',
        });
      }
      if (fresh) {
        return response({
          tickets: [ticket('t1', { title: 'Fresh page 1' }), ticket('t2', { title: 'Fresh page 1b' })],
          truncated: true, nextCursor: 'p2', revision: 'rev1',
        });
      }
      return response({
        tickets: [ticket('t1'), ticket('t2')],
        truncated: true, nextCursor: 'p2', revision: 'rev1',
      });
    },
    detail: (id) => detailResponse(user, id),
  });
  await beginList(user, handlerFor);
  listHost.innerHTML = 'ORIGINAL';
  listRenders = 0;
  requests = [];
  deferNext = true;
  const more = route.action('ticket-load-more', element());
  await started;

  fresh = true;
  await route.openDetail('t1');
  assert.match(listHost.innerHTML, /Fresh page 1/);
  assert.match(listHost.innerHTML, /Fresh page 2/);
  const rendersAfterDetail = listRenders;

  pending.resolve(response({
    tickets: [ticket('t1', { title: 'Old page 1' }), ticket('t2', { title: 'Old page 1b' })],
    truncated: true, nextCursor: 'p2', revision: 'rev1',
  }));
  await more;

  assert.equal(listRenders, rendersAfterDetail);
  assert.deepEqual(rowIds(), ['t1', 't2', 't3']);
  assert.match(listHost.innerHTML, /Fresh page 2/);
  assert.doesNotMatch(listHost.innerHTML, /Old page 1/);
});

test('load more waits for an in-flight bulk refresh and keeps its result', async () => {
  const user = agent();
  const pages = [
    [ticket('t1'), ticket('t2')],
    [ticket('t3')],
  ];
  const pendingBulk = deferred();
  let bulkStartedResolve;
  const bulkStarted = new Promise((resolve) => { bulkStartedResolve = resolve; });
  let blockBulk = false;
  let bulkApplied = false;
  const handlerFor = makeHandler({
    user,
    listPage: (url) => {
      if (blockBulk && !url.searchParams.get('cursor')) {
        blockBulk = false;
        bulkStartedResolve();
        return pendingBulk.promise;
      }
      return servePages(url, bulkApplied
        ? [[{ ...pages[0][0], title: 'Bulk refreshed 1' }, pages[0][1]], pages[1]]
        : pages);
    },
  });
  await beginList(user, handlerFor);
  listHost.innerHTML = '<input type="checkbox" data-bulk-check="t1">';
  listRenders = 0;
  requests = [];
  route.change({
    target: {
      matches: (selector) => selector.includes('data-bulk-check'),
      dataset: { bulkCheck: 't1' },
      checked: true,
    },
  });
  blockBulk = true;
  const bulk = route.action('bulk-accept', element());
  await bulkStarted;

  const more = route.action('ticket-load-more', element());
  assert.equal(ticketListRequests().length, 1);

  bulkApplied = true;
  pendingBulk.resolve(response({
    tickets: [ticket('t1', { title: 'Bulk refreshed 1' }), ticket('t2')],
    truncated: true, nextCursor: 'p2', revision: 'rev1',
  }));
  await bulk;
  await more;

  assert.equal(ticketListRequests().length, 3);
  assert.deepEqual(rowIds(), ['t1', 't2', 't3']);
  assert.match(listHost.innerHTML, /Bulk refreshed 1/);
  assert.equal(bulkResult.hidden, false);
  assert.match(bulkResult.textContent, /1 件を更新しました/);
});

test('load more waits for an opening detail after the cache expired', async () => {
  const realNow = Date.now;
  let offset = 0;
  Date.now = () => realNow() + offset;
  try {
    const user = agent();
    const pending = deferred();
    const pages = [[ticket('t1'), ticket('t2')], [ticket('t3')], [ticket('t4')]];
    await beginList(user, makeHandler({
      user,
      listPage: (url) => servePages(url, pages),
      detail: async (id) => { await pending.promise; return detailResponse(user, id); },
    }));
    await route.action('ticket-load-more', element());
    offset = 6 * 60_000;
    const opening = route.openDetail('t1');
    const more = route.action('ticket-load-more', element());
    pending.resolve();
    await Promise.all([opening, more]);

    assert.equal(core.state.current?.id, 't1');
    assert.deepEqual(rowIds(), ['t1', 't2', 't3', 't4']);
  } finally {
    Date.now = realNow;
  }
});

test('focus skips a ticket inserted above and leaves focus outside the list alone', async () => {
  for (const outside of [false, true]) {
    const user = agent();
    let pages = [[ticket('t1'), ticket('t2')], [ticket('t3'), ticket('t4')]];
    await beginList(user, makeHandler({ user, listPage: (url) => servePages(url, pages) }));
    pages = [[ticket('t9'), ticket('t1')], [ticket('t2'), ticket('t3')]];
    const reply = element();
    if (outside) document.activeElement = reply;
    await route.action('ticket-load-more', element());
    assert.deepEqual(rowIds(), ['t9', 't1', 't2', 't3']);
    if (outside) assert.equal(document.activeElement, reply);
    else assert.equal(document.activeElement.dataset.open, 't3');
  }
});

test('focus starts at the first continuation row when a shown ticket left the list', async () => {
  const user = agent();
  let pages = [[ticket('t1'), ticket('t2')], [ticket('t3'), ticket('t4')]];
  await beginList(user, makeHandler({ user, listPage: (url) => servePages(url, pages) }));
  pages = [[ticket('t2'), ticket('t3')], [ticket('t4'), ticket('t5')]];
  await route.action('ticket-load-more', element());
  assert.equal(document.activeElement.dataset.open, 't3');
});

test('losing access after a cache change still clears the list', async () => {
  const user = agent();
  const pending = deferred();
  const started = deferred();
  let defer = false;
  await beginList(user, makeHandler({
    user,
    listPage: (url) => {
      if (!defer) return servePages(url, [[ticket('t1')], [ticket('t2')]]);
      started.resolve();
      return pending.promise;
    },
  }));
  listHost.innerHTML = 'PRIVATE';
  defer = true;
  const more = route.action('ticket-load-more', element());
  await started.promise;
  await route.action('sla-scan-ticket', element({ dataset: { id: 't1' } }));
  pending.resolve(response({ message: 'forbidden' }, 403));
  await more;
  assert.equal(listHost.innerHTML, '');
});

test('a failed load more puts back the background refresh it stopped', async () => {
  const user = agent();
  let detailChanged = false;
  let fail = false;
  await beginList(user, makeHandler({
    user,
    listPage: (url) => (fail
      ? response({ message: 'temporary' }, 503)
      : servePages(url, [[ticket('t1', { title: detailChanged ? 'Fresh 1' : 'Old 1' })], [ticket('t2')]])),
    detail: (id) => response({
      ticket: ticket(id, { description: '', requester: 'R', created_at: '2026-12-10T00:00:00.000Z',
        updated_at: '2026-12-10T01:00:00.000Z', tags: '', impact: 3, urgency: 3, version: 2 }),
      replies: [], truncated: false, conversationPage: null, viewer: user,
    }),
  }));
  // The detail is newer than the row, so opening it schedules a list refresh.
  await route.openDetail('t1');
  detailChanged = true;
  fail = true;
  requests = [];
  await route.action('ticket-load-more', element());
  assert.equal(ticketListRequests().length, 1);
  fail = false;
  for (let turn = 0; turn < 50 && !/Fresh 1/.test(listHost.innerHTML); turn += 1) {
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  assert.match(listHost.innerHTML, /Fresh 1/);
  assert.deepEqual(rowIds(), ['t1']);
});
