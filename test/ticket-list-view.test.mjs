import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ticketFilters, ticketTable } from '../public/views/tickets.js';

const ticket = {
  id: 'c0000000-0000-4000-8000-000000000001',
  number: 1,
  kind: 'incident',
  title: '期限付きチケット',
  status: 'open',
  category: 'network',
  priority: 1,
  updated_at: '2026-12-10T00:00:00.000Z',
  group_name: 'IT ヘルプデスク',
  assignee: null,
  labels: [],
  merged: false,
  merged_into: null,
  due: {
    target: 'first_response',
    dueAt: '2026-12-10T01:00:00.000Z',
    status: 'overdue',
    remainingMinutes: 0,
    overdueMinutes: 30,
    completedAt: null,
    paused: false,
    soon: false,
  },
};

test('ticket filters keep existing keys and add priority and deadline filters', () => {
  const params = new URLSearchParams(
    'q=VPN&queue=unassigned&groupId=helpdesk&status=open&priority=1&due=first_response&dueState=overdue&label=none',
  );
  const html = ticketFilters(params, {
    role: 'agent',
    groups: [{ id: 'helpdesk', name: 'IT ヘルプデスク' }],
    labels: [],
    queue: 'unassigned',
    groupId: 'helpdesk',
  });
  for (const name of ['q', 'queue', 'groupId', 'status', 'category', 'kind', 'priority', 'due', 'dueState', 'label']) {
    assert.match(html, new RegExp(`name="${name}"`), name);
  }
  assert.match(html, /<option value="1" selected>P1<\/option>/);
  assert.match(html, /<option value="first_response" selected>応答期限<\/option>/);
  assert.match(html, /<option value="overdue" selected>期限超過<\/option>/);
  assert.match(html, /value="VPN"/);
});

test('ticket rows show the deadline and the next-page control uses the cursor', () => {
  const html = ticketTable([ticket], true, '', { nextCursor: 'opaque-page-2' });
  assert.match(html, /応答期限/);
  assert.match(html, /期限超過/);
  assert.match(html, /data-action="ticket-load-more"/);
  assert.match(html, /続きを読み込む/);
  assert.doesNotMatch(html, /先頭の100件を表示しています/);

  const legacy = ticketTable([ticket], true, '');
  assert.match(legacy, /先頭の100件を表示しています/);
  assert.doesNotMatch(legacy, /ticket-load-more/);
});
