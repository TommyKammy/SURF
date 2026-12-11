import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeTicketView, ticketConditions, ticketFilters, ticketTable, ticketViews } from '../public/views/tickets.js';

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
  assert.match(html, /<th scope="col" class="due-column">期限<\/th>/);
  assert.match(html, /<td class="due-cell" data-due="overdue"><span class="due-time">超過 0:30<\/span>/);
  assert.match(html, /応答期限/);
  assert.match(html, /data-action="ticket-load-more"/);
  assert.match(html, /続きを読み込む/);
  assert.doesNotMatch(html, /先頭の100件を表示しています/);

  const legacy = ticketTable([ticket], true, '');
  assert.match(legacy, /先頭の100件を表示しています/);
  assert.doesNotMatch(legacy, /ticket-load-more/);
});

test('deadline cells say the state in words and draw the used share', () => {
  const at = (due) => ticketTable([{ ...ticket, due: { ...ticket.due, ...due } }]);
  const running = at({ status: 'running', remainingMinutes: 90, overdueMinutes: 0, targetMinutes: 240, usedMinutes: 150 });
  assert.match(running, /data-due="running"><span class="due-time">残り 1:30<\/span><progress max="100" value="63"/);
  const soon = at({ status: 'running', remainingMinutes: 20, soon: true, targetMinutes: 240, usedMinutes: 220 });
  assert.match(soon, /data-due="soon"><span class="due-time">残り 0:20/);
  const paused = at({ status: 'running', paused: true, remainingMinutes: 45, targetMinutes: 240, usedMinutes: 195 });
  assert.match(paused, /data-due="paused"><span class="due-time">停止中/);
  const met = at({ status: 'met', completedAt: '2026-12-10T00:30:00.000Z', targetMinutes: 240, usedMinutes: 30 });
  assert.match(met, /data-due="done"><span class="due-time">期限内に完了<\/span><small>/);
  const missing = ticketTable([{ ...ticket, due: { ...ticket.due, dueAt: '' } }]);
  assert.match(missing, /data-due="none"/);

  // The home summary and requester lists carry no deadlines and keep three columns.
  const plain = ticketTable([{ ...ticket, due: undefined }]);
  assert.doesNotMatch(plain, /due-cell|due-column/);
});

test('saved views mark the matching tab and keep the group in group views', () => {
  const context = { role: 'agent', groups: [{ id: 'helpdesk', name: 'IT ヘルプデスク' }], groupId: 'helpdesk' };
  assert.equal(activeTicketView(new URLSearchParams('queue=mine&due=any'), 'agent'), 'mine');
  assert.equal(activeTicketView(new URLSearchParams('queue=group&due=any&groupId=x&status=open'), 'agent'), 'group');
  assert.equal(activeTicketView(new URLSearchParams('due=any&dueState=overdue'), 'agent'), 'overdue');
  assert.equal(activeTicketView(new URLSearchParams('queue=all&priority=1'), 'agent'), 'all');
  assert.equal(activeTicketView(new URLSearchParams('queue=mine'), 'agent'), '');
  assert.equal(activeTicketView(new URLSearchParams('queue=mine'), 'requester'), 'mine');

  const html = ticketViews(new URLSearchParams('queue=unassigned&due=any'), context);
  assert.match(html, /href="#tickets\?queue=unassigned&amp;due=any&amp;groupId=helpdesk" data-ticket-view="unassigned" title="IT ヘルプデスク" aria-current="page"/);
  assert.match(html, /href="#tickets\?due=any&amp;dueState=overdue" data-ticket-view="overdue"/);
  assert.match(html, /href="#tickets" data-ticket-view="all"/);
  assert.match(html, /data-view-count="mine"/);

  const noGroups = ticketViews(new URLSearchParams(), { role: 'agent', groups: [] });
  assert.doesNotMatch(noGroups, /data-ticket-view="group"|data-ticket-view="unassigned"/);
  const requester = ticketViews(new URLSearchParams(), { role: 'requester' });
  assert.match(requester, /自分の申請/);
  assert.doesNotMatch(requester, /期限超過|未割当/);
});

test('conditions outside the view become removable chips', () => {
  const context = {
    role: 'agent', groups: [{ id: 'helpdesk', name: 'IT ヘルプデスク' }], groupId: 'helpdesk',
    labels: [{ id: 'l1', name: '要確認' }], queue: 'group',
  };
  const params = new URLSearchParams('queue=group&due=any&groupId=helpdesk&status=open&label=l1&id=abc&q=VPN');
  const chips = ticketConditions(params, context);
  assert.equal(chips.length, 2);
  assert.match(chips[0], /href="#tickets\?queue=group&amp;due=any&amp;groupId=helpdesk&amp;label=l1&amp;q=VPN"/);
  assert.match(chips[0], /ステータス: 未対応/);
  assert.match(chips[1], /ラベル: 要確認/);

  const custom = ticketConditions(new URLSearchParams('queue=mine&dueState=due_soon'), context);
  assert.equal(custom.length, 2);
  assert.match(custom.join(''), /キュー: 自分の担当/);
  assert.match(custom.join(''), /期限の状態: 期限間近/);

  const form = ticketFilters(params, context);
  assert.match(form, /popovertarget="ticket-conditions"/);
  assert.match(form, /<div id="ticket-conditions" class="condition-pop" popover/);
  assert.match(form, /条件<\/span>|条件 <span class="view-count">2<\/span>/);
  assert.match(form, /class="condition-reset" href="#tickets\?queue=group&amp;due=any&amp;groupId=helpdesk&amp;q=VPN"/);
  assert.doesNotMatch(ticketFilters(new URLSearchParams('queue=mine&due=any'), context), /condition-chips/);
});
