// Multi-page ticket list revalidation.
//
// The first-page revision cannot describe rows the reader expanded on later
// pages. These checks keep the client from reusing those rows after another
// session moves one of them out of the viewer's authorization.
import assert from 'node:assert/strict';
import { test } from 'node:test';

function element(label = '') {
  return {
    label,
    attrs: {},
    dataset: {},
    style: {},
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() {} },
    hidden: false,
    textContent: '',
    innerHTML: '',
    scrollTop: 0,
    isConnected: true,
    addEventListener() {},
    removeEventListener() {},
    setAttribute(key, value) { this.attrs[key] = String(value); },
    removeAttribute(key) { delete this.attrs[key]; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    contains(value) { return value === this; },
    replaceChildren() { this.innerHTML = ''; },
    insertAdjacentHTML() {},
    remove() {},
    focus() { document.activeElement = this; },
  };
}

const elements = new Map();
const listHost = element('list-host');
function getElement(selector) {
  if (selector === '#main [data-ticket-list]') return listHost;
  if (!elements.has(selector)) elements.set(selector, element(selector));
  return elements.get(selector);
}
globalThis.document = {
  activeElement: null,
  querySelector: getElement,
  querySelectorAll() { return []; },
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

const agent = {
  id: 'agent', name: 'Agent', role: 'agent', department: 'IT', authz_version: 3,
  groups: [{ id: 'helpdesk', name: 'Helpdesk' }],
};
const base = {
  number: 1, kind: 'incident', status: 'open', category: 'other', priority: 2,
  updated_at: '2026-12-10T00:00:00.000Z', group_name: 'IT', assignee: 'Agent',
  labels: [], merged: false, merged_into: null,
};
const row = (index) => ({ ...base, id: `t${index}`, number: index, title: `Ticket ${index}` });

let movedAway = false;
let failPageTwo = false;
let releasePageTwo = null;
let blockPageTwo = false;
const calls = [];

globalThis.fetch = async (input) => {
  const url = new URL(String(input), 'http://local');
  const path = url.pathname.replace(/^\/api\/v1\//, '');
  calls.push(path + (url.search || ''));
  const respond = (status, body) => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  });
  if (path === 'me') return respond(200, { user: agent });
  if (path === 'desk/queues') return respond(200, { groups: [{ id: 'helpdesk', name: 'Helpdesk' }] });
  if (path === 'desk/labels') return respond(200, { labels: [] });
  if (path === 'tickets') {
    if (url.searchParams.get('cursor') === 'page2') {
      if (failPageTwo) return respond(500, { message: 'temporary failure' });
      if (blockPageTwo) await new Promise((resolve) => { releasePageTwo = resolve; });
      return respond(200, {
        tickets: Array.from({ length: movedAway ? 9 : 10 }, (_, index) => row(101 + index)),
        truncated: false, nextCursor: null, queue: 'all', groupId: null, revision: 'page2',
      });
    }
    return respond(200, {
      tickets: Array.from({ length: 100 }, (_, index) => row(index + 1)),
      truncated: true, nextCursor: 'page2', queue: 'all', groupId: null, revision: 'page1',
    });
  }
  if (path === 'tickets/revision') return respond(200, { revision: 'page1' });
  if (path.startsWith('tickets/')) {
    const id = decodeURIComponent(path.slice('tickets/'.length));
    if (id === 't110' && movedAway) return respond(404, { message: 'not found' });
    const ticket = row(Number(id.slice(1)));
    return respond(200, {
      ticket: {
        ...ticket, description: 'detail', requester: 'Requester',
        created_at: ticket.updated_at, tags: '', impact: 3, urgency: 3, version: 1,
      },
      replies: [], truncated: false, conversationPage: null,
    });
  }
  return respond(200, {});
};

const route = await import('../public/routes/tickets.js');
const { state } = await import('../public/core.js');

test('a final null cursor is not replaced by the first page cursor', () => {
  const cached = { tickets: [row(1), row(2)], nextCursor: null, truncated: false, revision: 'r' };
  const firstPage = {
    tickets: [row(1)], nextCursor: 'first-page-cursor', truncated: true, revision: 'r',
  };
  const merged = route.mergeListPage(cached, firstPage);
  assert.equal(merged.nextCursor, null);
  assert.equal(merged.truncated, false);
  assert.deepEqual(merged.tickets.map((ticket) => ticket.id), ['t1', 't2']);
});

test('multi-page selection re-reads every expanded page and drops moved rows', async () => {
  state.user = agent;
  state.page = 'tickets';
  state.pathId = '';
  state.params = new URLSearchParams('queue=all');
  state.lifecycle = new AbortController();

  const html = await route.render();
  assert.match(html, /Ticket 1/);
  listHost.innerHTML = html;
  const button = { disabled: false, setAttribute() {}, removeAttribute() {}, focus() {} };
  await route.action('ticket-load-more', button);
  assert.match(listHost.innerHTML, /Ticket 110/);

  movedAway = true;
  blockPageTwo = true;
  state.params = new URLSearchParams('id=t109');
  const before = calls.length;
  const detail = route.openDetail('t109');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.doesNotMatch(listHost.innerHTML, /Ticket 110/);
  releasePageTwo();
  await detail;

  assert.doesNotMatch(listHost.innerHTML, /Ticket 110/);
  assert.match(listHost.innerHTML, /Ticket 109/);
  assert.doesNotMatch(listHost.innerHTML, /data-action="ticket-load-more"/);
  const freshCalls = calls.slice(before);
  assert.equal(freshCalls.filter((call) => call.startsWith('tickets/revision')).length, 0);
  assert.ok(freshCalls.some((call) => call.startsWith('tickets')));
  assert.ok(freshCalls.some((call) => call.includes('cursor=page2')));

  // Timers scheduled for the detail extras must not run after this test.
  state.lifecycle.abort();
  state.lifecycle = new AbortController();

  failPageTwo = true;
  state.params = new URLSearchParams('id=t108');
  await route.openDetail('t108');
  assert.match(listHost.innerHTML, /チケット一覧を確認できませんでした/);
  assert.doesNotMatch(listHost.innerHTML, /該当するチケットはありません/);
  state.lifecycle.abort();
});
