import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  authorizationKey, createTicketCache, filterKey, listKey, ticketDraftKey,
} from '../public/tickets-cache.js';

const agent = { id: 'agent', role: 'agent', authz_version: 3, groups: [{ id: 'helpdesk' }] };

test('matching user IDs and revisions cannot share company draft or authorization keys', () => {
  for (const key of [authorizationKey, ticketDraftKey]) {
    assert.equal(new Set([agent,{...agent,company:'alpha'},{...agent,company:'bravo'}].map(key)).size,3);
  }
  assert.equal(ticketDraftKey(agent),'surf.desk.ticket.agent');
});

function listPayload(...tickets) {
  return { tickets, truncated: false, queue: 'all', groupId: null };
}

function ticket(id, overrides = {}) {
  return {
    id, number: 1, kind: 'incident', title: `Ticket ${id}`, status: 'open',
    category: 'other', priority: 2, updated_at: '2026-12-10T00:00:00.000Z',
    group_name: 'IT', assignee: 'Agent', labels: [], merged: false, merged_into: null,
    ...overrides,
  };
}

test('filter keys ignore detail-only parameters and canonicalize filter order', () => {
  assert.equal(
    filterKey(new URLSearchParams('status=open&q=VPN&id=ignored&new=1&cite=a:1')),
    filterKey(new URLSearchParams('q=VPN&status=open')),
  );
  assert.notEqual(
    listKey(agent, new URLSearchParams('status=open')),
    listKey({ ...agent, authz_version: 4 }, new URLSearchParams('status=open')),
  );
  assert.equal(authorizationKey(agent), 'agent|authz:3');
  assert.notEqual(
    authorizationKey({ id: 'agent', role: 'agent', groups: [{ id: 'helpdesk' }] }),
    authorizationKey({ id: 'agent', role: 'agent', groups: [] }),
  );
});

test('list and navigation caches are scoped to the authorization version', () => {
  let now = 1_000;
  const cache = createTicketCache({ now: () => now, ttl: 100 });
  const search = new URLSearchParams('queue=group&groupId=helpdesk');
  cache.setNavigation(agent, { groups: [{ id: 'helpdesk' }], labels: [] });
  cache.setList(agent, search, listPayload(ticket('a')));
  assert.ok(cache.getNavigation(agent));
  assert.deepEqual(cache.getList(agent, search).tickets.map((row) => row.id), ['a']);

  const changed = { ...agent, authz_version: 4 };
  assert.equal(cache.getNavigation(changed), null);
  assert.equal(cache.getList(changed, search), null);

  now += 101;
  assert.equal(cache.getNavigation(agent), null);
  assert.equal(cache.getList(agent, search), null);
});

test('detail reads patch list summaries, remove revoked rows, and mutations invalidate entries', () => {
  const cache = createTicketCache();
  const search = new URLSearchParams('status=open');
  cache.setList(agent, search, listPayload(ticket('a'), ticket('b')));
  const generation = cache.generation;

  const detail = ticket('a', {
    title: 'Updated title', status: 'pending', updated_at: '2026-12-10T01:00:00.000Z',
    labels: [{ id: 'l1', name: 'VIP', color: '#FF0000' }],
    merged: true, merged_into: { id: 'c', number: 9 },
  });
  assert.equal(cache.patchTicket(detail), true);
  const patched = cache.findTicket('a');
  assert.equal(patched.title, 'Updated title');
  assert.equal(patched.status, 'pending');
  assert.deepEqual(patched.labels.map((label) => label.name), ['VIP']);
  assert.deepEqual(patched.merged_into, { id: 'c', number: 9 });

  assert.equal(cache.removeTicket('b'), true);
  assert.equal(cache.findTicket('b'), null);
  assert.deepEqual(cache.getList(agent, search).tickets.map((row) => row.id), ['a']);

  cache.invalidateLists();
  assert.equal(cache.getList(agent, search), null);
  assert.ok(cache.generation > generation);
});

test('cursor pages append without duplicating and keep the first-page revision', () => {
  const cache = createTicketCache();
  const search = new URLSearchParams('due=first_response&priority=1');
  const cursorSearch = new URLSearchParams(search);
  cursorSearch.set('cursor', 'opaque');
  assert.equal(filterKey(search), filterKey(cursorSearch));

  const first = {
    ...listPayload(ticket('a'), ticket('b')),
    nextCursor: 'page-2',
    revision: 'first-revision',
  };
  cache.setList(agent, search, first);
  const second = {
    tickets: [ticket('b'), ticket('c')],
    truncated: false,
    queue: 'all',
    groupId: null,
    nextCursor: null,
    revision: 'second-page-revision',
  };
  const merged = cache.appendList(agent, cursorSearch, second);
  assert.deepEqual(merged.tickets.map((row) => row.id), ['a', 'b', 'c']);
  assert.equal(merged.nextCursor, null);
  assert.equal(merged.revision, 'first-revision');
  assert.deepEqual(cache.getList(agent, search).tickets.map((row) => row.id), ['a', 'b', 'c']);
  assert.equal(cache.getList(agent, cursorSearch).tickets.length, 3);
});

test('account switches discard cached data for the previous account', () => {
  const cache = createTicketCache();
  const search = new URLSearchParams();
  cache.activate(agent);
  cache.setList(agent, search, listPayload(ticket('a')));
  assert.ok(cache.getList(agent, search));

  cache.activate({ ...agent, id: 'platform-agent' });
  assert.equal(cache.getList(agent, search), null);
  assert.equal(cache.findTicket('a'), null);
});

test('appended pages keep their boundaries and a final null cursor', () => {
  const cache = createTicketCache();
  const search = new URLSearchParams('status=open');
  cache.setList(agent, search, {
    ...listPayload(ticket('a')), truncated: true, nextCursor: 'after-first',
  });
  assert.equal(cache.hasMultiplePages(agent, search), false);
  assert.equal(cache.hasMore(agent, search), true);

  cache.appendList(agent, search, {
    ...listPayload(ticket('b')), truncated: false, nextCursor: null,
  });
  const meta = cache.getListMeta(agent, search);
  assert.equal(meta.pageCount, 2);
  assert.equal(meta.firstPageCount, 1);
  assert.equal(meta.nextCursor, null);
  assert.deepEqual(meta.pages.map((page) => page.nextCursor), ['after-first', null]);
  assert.equal(cache.hasMore(agent, search), false);
  assert.equal(cache.hasMultiplePages(agent, search), true);
  assert.equal(cache.getList(agent, search).nextCursor, null);
});
