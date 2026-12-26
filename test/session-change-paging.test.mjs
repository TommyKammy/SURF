import assert from 'node:assert/strict';
import { test } from 'node:test';

// The route modules import the browser shell at module load time. Match only
// the small DOM surface the shell and these two list screens touch.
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
    replaceChildren() { this.replaced = true; this.innerHTML = ''; },
    focus() {},
    classList: { add() {}, remove() {}, contains() { return false; } },
    dataset: {},
    style: {},
    hidden: false,
    isConnected: true,
    disabled: false,
    textContent: '',
    innerHTML: '',
    ...extra,
  };
}

const elements = new Map();
for (const selector of [
  '#main', '#nav', '#account', '#dialog', '#dialog-content', '#toast',
  '#shell', '#item-detail', '#crumb', '#theme-toggle',
]) elements.set(selector, element());
const ticketList = element();
const knowledgeList = element();
elements.set('#main [data-ticket-list]', ticketList);
elements.set('[data-knowledge-list]', knowledgeList);

globalThis.document = {
  querySelector(selector) {
    return elements.get(selector) ?? null;
  },
  querySelectorAll() { return []; },
  documentElement: { dataset: {}, style: {}, lang: 'ja' },
  title: '',
  addEventListener() {},
};
globalThis.window = {
  matchMedia() { return { matches: false, addEventListener() {} }; },
  addEventListener() {},
};
globalThis.location = { hash: '#tickets' };
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem() { return null; }, setItem() {} },
});
globalThis.BroadcastChannel = class {
  addEventListener() {}
  postMessage() {}
  close() {}
};
globalThis.CSS = { escape(value) { return String(value); } };

const core = await import('../public/core.js');
const tickets = await import('../public/routes/tickets.js');
const knowledge = await import('../public/routes/knowledge.js');

let handler = null;
let requests = [];
globalThis.fetch = async (url, options) => {
  const path = String(url).replace(/^\/api\/v1\//, '');
  requests.push(path);
  return handler(path, options);
};

function response(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
  };
}

let expired = 0;
core.setUnauthorizedHandler(async () => { expired += 1; });

function agent() {
  return {
    id: 'agent', name: 'Agent', role: 'agent', authz_version: 3,
    groups: [{ id: 'helpdesk', name: 'Helpdesk' }],
  };
}

function ticket(id, title) {
  return {
    id, number: 1, kind: 'incident', title, status: 'open', category: 'other',
    priority: 2, updated_at: '2026-12-10T00:00:00.000Z', group_name: 'Helpdesk',
    assignee: null, labels: [], merged: false, merged_into: null,
  };
}

function begin(user, page, hash) {
  core.state.user = user;
  core.state.page = page;
  core.state.pathId = '';
  core.state.params = new URLSearchParams(hash);
  core.state.lifecycle = new AbortController();
  core.state.current = null;
  core.state.detailRecordId = null;
  expired = 0;
  requests = [];
  ticketList.replaced = false;
  knowledgeList.replaced = false;
}

async function ticketListPage(user, hash) {
  begin(user, 'tickets', hash);
  handler = async (path) => {
    if (path === 'me') return response({ user });
    if (path.startsWith('desk/queues')) return response({ groups: [{ id: 'helpdesk', name: 'Helpdesk' }] });
    if (path.startsWith('desk/labels')) return response({ labels: [] });
    if (path.startsWith('tickets?')) {
      const query = new URLSearchParams(path.slice(path.indexOf('?') + 1));
      if (query.get('cursor') === 'ticket-next') {
        return response({
          tickets: [ticket('t2', 'QA-Queue qa-t-120')],
          truncated: true,
          nextCursor: 'ticket-next-2',
          revision: 'revision-1',
        });
      }
      return response({
        tickets: [ticket('t1', 'QA-Queue qa-t-000')],
        truncated: true,
        nextCursor: 'ticket-next',
        revision: 'revision-1',
      });
    }
    throw new Error('unexpected ' + path);
  };
  const html = await tickets.render();
  assert.match(html, /data-action="ticket-load-more"/);
}

async function knowledgeListPage(user, hash) {
  begin(user, 'knowledge', hash);
  handler = async (path) => {
    if (path.startsWith('desk/article-drafts?')) {
      return response({
        drafts: [{ id: 'd1', title: 'qa-d-1', category: 'IT', version: 1, status: 'draft', author_id: user.id }],
        nextCursor: 'knowledge-next',
      });
    }
    if (path.startsWith('desk/reviewers')) return response({ reviewers: [] });
    throw new Error('unexpected ' + path);
  };
  const html = await knowledge.render();
  assert.match(html, /data-action="load-more"/);
}

test('ticket continuation clears its list and detail when access is lost', async () => {
  await ticketListPage(agent(), 'queue=unassigned&groupId=helpdesk&q=QA-Queue');
  core.state.current = ticket('t1', 'QA-Queue qa-t-000');
  core.state.detailRecordId = 't1';
  handler = async (path) => {
    assert.match(path, /^tickets\?/);
    return response({ message: 'forbidden' }, 403);
  };

  await tickets.action('ticket-load-more', element());
  assert.equal(expired, 1);
  assert.equal(ticketList.replaced, true);
  assert.equal(core.state.current, null);
  assert.equal(core.state.detailRecordId, null);
});

test('knowledge continuation clears its list and draft original when access is lost', async () => {
  const user = { ...agent(), id: 'admin', role: 'admin' };
  await knowledgeListPage(user, 'mode=drafts&q=search');
  core.state.current = { id: 'd1', body: 'private original' };
  core.state.detailRecordId = 'd1';
  handler = async (path) => {
    assert.match(path, /^desk\/article-drafts\?/);
    return response({ message: 'forbidden' }, 403);
  };

  await knowledge.action('load-more', element({ dataset: { cursor: 'knowledge-next' } }));
  assert.equal(expired, 1);
  assert.equal(knowledgeList.replaced, true);
  assert.equal(core.state.current, null);
  assert.equal(core.state.detailRecordId, null);
});

test('a transient continuation failure keeps both lists retryable', async () => {
  await ticketListPage(agent(), 'queue=unassigned&groupId=helpdesk&q=QA-Queue');
  handler = async () => response({ message: 'temporary' }, 503);
  const ticketButton = element();
  await tickets.action('ticket-load-more', ticketButton);
  assert.equal(expired, 0);
  assert.equal(ticketList.replaced, false);
  assert.equal(ticketButton.disabled, false);
  assert.equal(ticketButton.hasAttribute('aria-busy'), false);

  await knowledgeListPage(agent(), 'mode=drafts&q=search');
  handler = async () => response({ message: 'temporary' }, 503);
  const knowledgeButton = element({ dataset: { cursor: 'knowledge-next' } });
  await knowledge.action('load-more', knowledgeButton);
  assert.equal(expired, 0);
  assert.equal(knowledgeList.replaced, false);
  assert.equal(knowledgeButton.disabled, false);
  assert.equal(knowledgeButton.hasAttribute('aria-busy'), false);
});

test('successful continuations re-read displayed pages with the next page', async () => {
  await ticketListPage(agent(), 'queue=unassigned&groupId=helpdesk&q=QA-Queue');
  requests = [];
  handler = async (path) => {
    assert.match(path, /^tickets\?/);
    const query = new URLSearchParams(path.slice(path.indexOf('?') + 1));
    if (query.get('cursor') === 'ticket-next') {
      return response({
        tickets: [ticket('t2', 'QA-Queue qa-t-120')],
        truncated: false,
        revision: 'revision-1',
      });
    }
    return response({
      tickets: [ticket('t1', 'QA-Queue qa-t-000')],
      truncated: true,
      nextCursor: 'ticket-next',
      revision: 'revision-1',
    });
  };
  await tickets.action('ticket-load-more', element());
  assert.equal(requests.length, 2);
  assert.doesNotMatch(requests[0], /cursor=/);
  assert.match(requests[1], /[?&]cursor=ticket-next(?:&|$)/);
  assert.match(ticketList.innerHTML, /qa-t-000/);
  assert.match(ticketList.innerHTML, /qa-t-120/);

  await knowledgeListPage(agent(), 'mode=drafts&q=search');
  requests = [];
  handler = async (path) => {
    assert.match(path, /^desk\/article-drafts\?/);
    return response({
      drafts: [{ id: 'd2', title: 'qa-d-2', category: 'IT', version: 1, status: 'draft', author_id: 'agent' }],
      nextCursor: null,
    });
  };
  await knowledge.action('load-more', element({ dataset: { cursor: 'knowledge-next' } }));
  assert.equal(requests.length, 1);
  assert.match(knowledgeList.innerHTML, /qa-d-2/);
});

test('a late continuation failure does not clear a different screen', async () => {
  await ticketListPage(agent(), 'queue=unassigned&groupId=helpdesk&q=QA-Queue');
  let release;
  let started;
  const requestStarted = new Promise((resolve) => { started = resolve; });
  handler = () => {
    started();
    return new Promise((resolve) => { release = resolve; });
  };
  const pending = tickets.action('ticket-load-more', element());
  await requestStarted;

  core.state.page = 'knowledge';
  const current = ticket('t1', 'QA-Queue qa-t-000');
  core.state.current = current;
  release(response({ message: 'forbidden' }, 403));
  await pending;

  assert.equal(expired, 0);
  assert.equal(ticketList.replaced, false);
  assert.equal(core.state.current, current);
});
