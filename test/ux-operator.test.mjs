import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { browser, ok, site } from './company-helpers.mjs';
import { CHROME_BIN, TIMEOUT, chromeAvailable, sleep } from './chrome.mjs';
import { reportPeriod, renderOperationsReport } from '../public/governance-ui.js';
import { inboxPage } from '../public/routes/inbox.js';
import {
  bulkBar, bulkStatusOptions, externalAssistConsent, newTicketForm, quickManageForm,
  ticketDeadlines, ticketPanel, ticketTable,
} from '../public/views/tickets.js';
import enTickets from '../public/locales/en-tickets.js';

const priorities = [[4, 4, 3, 2], [4, 3, 2, 2], [3, 2, 2, 1], [2, 2, 1, 1]];

async function login(origin, persona) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200, persona);
  return response.headers.get('set-cookie').split(';')[0];
}

test('resolved and closed tickets without first_response_at stay out of active queues', async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  const origin = app.url.origin;
  const agent = await login(origin, 'agent');
  const now = new Date().toISOString();
  const ids = [];
  for (const [index, status] of [[1, 'resolved'], [2, 'closed']]) {
    const id = `c9000000-0000-4000-8000-00000000000${index}`;
    await app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'requester', `完了チケット ${index}`, '完了済みの回帰試験です。', 'other',
      2, 2, status, 'helpdesk', 'agent', '', '2026-11-01T00:00:00.000Z', now, now, 'incident',
    ).run();
    ids.push(id);
  }
  const sla = await app.db.prepare('SELECT ticket_id, first_response_at FROM ticket_sla WHERE ticket_id IN (?,?)')
    .bind(...ids).all();
  assert.equal(sla.results.length, 2);
  assert.ok(sla.results.every((row) => row.first_response_at === null));

  const call = (path) => fetch(origin + '/api/v1/' + path, { headers: { origin, cookie: agent } });
  const read = async (path) => {
    const response = await call(path);
    const body = await response.json();
    assert.ok(response.ok, `${path}: ${JSON.stringify(body)}`);
    return body;
  };
  const list = async (search) => {
    const tickets = [];
    let cursor = null;
    for (let page = 0; page < 10; page += 1) {
      const query = new URLSearchParams(search);
      if (cursor) query.set('cursor', cursor);
      const data = await read('tickets?' + query);
      tickets.push(...data.tickets);
      if (!data.nextCursor) return tickets;
      cursor = data.nextCursor;
    }
    assert.fail('ticket list did not end');
  };
  const home = await read('home/today');
  assert.equal(home.queue.tickets.some((ticket) => ids.includes(ticket.id)), false);
  const views = (await read('tickets/views?groupId=helpdesk')).views;
  assert.equal(home.queue.total, views.mine + views.unassigned);
  for (const search of [
    { queue: 'mine', due: 'any' },
    { queue: 'group', due: 'any', groupId: 'helpdesk' },
    { due: 'any', dueState: 'overdue' },
  ]) {
    const listed = await list(search);
    assert.equal(listed.some((ticket) => ids.includes(ticket.id)), false, JSON.stringify(search));
    assert.equal(views[search.queue === 'mine' ? 'mine' : search.queue === 'group' ? 'group' : 'overdue'], listed.length);
  }
});

test('additive label updates preserve concurrent labels and enforce limits and authorization', async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  const origin = app.url.origin;
  const agent = await login(origin, 'agent');
  const admin = await login(origin, 'admin');
  const requester = await login(origin, 'requester');
  const request = async (path, cookie, { body, method = 'GET', key = crypto.randomUUID() } = {}) => {
    const headers = { origin, cookie };
    if (method !== 'GET') headers['idempotency-key'] = key;
    if (body !== undefined) headers['content-type'] = 'application/json';
    return fetch(origin + '/api/v1/' + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
  const read = async (response) => ({ status: response.status, ok: response.ok, data: await response.json() });
  const createLabel = async (name) => {
    const result = await read(await request('desk/labels', admin, {
      method: 'POST', body: { name, color: '#467DB0' },
    }));
    assert.ok(result.ok, JSON.stringify(result.data));
    return result.data.label;
  };
  const labelsOf = async (id, cookie = agent) => (await read(await request('tickets/' + id, cookie)))
    .data.ticket.labels.map((label) => label.id).sort();

  const ticketId = 'c0000000-0000-4000-8000-000000000001';
  const labelA = await createLabel('同時追加A');
  const labelB = await createLabel('同時追加B');
  const detail = await read(await request('tickets/' + ticketId, agent));
  const version = detail.data.ticket.version;
  const before = await labelsOf(ticketId);

  const [first, second] = await Promise.all([
    read(await request('tickets/' + ticketId + '/labels', agent, {
      method: 'PATCH', body: { version, addLabelIds: [labelA.id] },
    })),
    read(await request('tickets/' + ticketId + '/labels', agent, {
      method: 'PATCH', body: { version, addLabelIds: [labelB.id] },
    })),
  ]);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(second.status, 200, JSON.stringify(second.data));
  const after = await labelsOf(ticketId);
  assert.deepEqual(after, [...before, labelA.id, labelB.id].sort());
  const audit = await app.db.prepare(`SELECT detail FROM operations
    WHERE target_id = ? AND action = 'ticket.labels'`).bind(ticketId).all();
  assert.ok(audit.results.some((row) => row.detail.includes(labelA.name) || row.detail.includes(labelB.name)));

  assert.equal((await read(await request('tickets/' + ticketId + '/labels', agent, {
    method: 'PATCH', body: { version, addLabelIds: [labelA.id], labelIds: [labelA.id] },
  }))).status, 400);
  assert.equal((await read(await request('tickets/' + ticketId + '/labels', agent, {
    method: 'PATCH', body: { version, addLabelIds: ['missing-label'] },
  }))).status, 400);
  assert.equal((await read(await request('tickets/' + ticketId + '/labels', requester, {
    method: 'PATCH', body: { version, addLabelIds: [labelA.id] },
  }))).status, 403);
  assert.equal((await read(await request('tickets/' + ticketId + '/labels', agent, {
    method: 'PATCH', body: { version: version + 1, addLabelIds: [labelA.id] },
  }))).status, 409);

  const replayKey = crypto.randomUUID();
  const labelC = await createLabel('冪等追加C');
  const firstAdd = await read(await request('tickets/' + ticketId + '/labels', agent, {
    method: 'PATCH', key: replayKey, body: { version, addLabelIds: [labelC.id] },
  }));
  const replayAdd = await read(await request('tickets/' + ticketId + '/labels', agent, {
    method: 'PATCH', key: replayKey, body: { version, addLabelIds: [labelC.id] },
  }));
  assert.equal(firstAdd.status, 200);
  assert.equal(replayAdd.status, 200);
  assert.equal(replayAdd.data.replay, true);

  // Two concurrent identical adds create one link and one audit event, and a
  // mixed add logs only the label that was actually newly added.
  const labelD = await createLabel('同時同一D');
  const auditCount = async () => (await app.db.prepare(`SELECT count(*) AS n FROM operations
    WHERE target_id = ? AND action = 'ticket.labels'`).bind(ticketId).first()).n;
  const beforeDup = await auditCount();
  const [dupA, dupB] = await Promise.all([
    read(await request('tickets/' + ticketId + '/labels', agent, {
      method: 'PATCH', body: { version, addLabelIds: [labelD.id] },
    })),
    read(await request('tickets/' + ticketId + '/labels', agent, {
      method: 'PATCH', body: { version, addLabelIds: [labelD.id] },
    })),
  ]);
  assert.equal(dupA.status, 200, JSON.stringify(dupA.data));
  assert.equal(dupB.status, 200, JSON.stringify(dupB.data));
  assert.equal((await app.db.prepare(`SELECT count(*) AS n FROM ticket_label_links
    WHERE ticket_id = ? AND label_id = ?`).bind(ticketId, labelD.id).first()).n, 1);
  assert.equal(await auditCount(), beforeDup + 1);
  const dupAudits = await app.db.prepare(`SELECT detail FROM operations
    WHERE target_id = ? AND action = 'ticket.labels'`).bind(ticketId).all();
  assert.equal(dupAudits.results.filter((row) => row.detail.includes(labelD.name)).length, 1);

  const labelE = await createLabel('混在追加E');
  const mixedAdd = await read(await request('tickets/' + ticketId + '/labels', agent, {
    method: 'PATCH', body: { version, addLabelIds: [labelA.id, labelE.id] },
  }));
  assert.equal(mixedAdd.status, 200, JSON.stringify(mixedAdd.data));
  const mixedAudit = await app.db.prepare(`SELECT detail FROM operations
    WHERE target_id = ? AND action = 'ticket.labels' ORDER BY rowid DESC LIMIT 1`).bind(ticketId).first();
  assert.ok(mixedAudit.detail.includes(labelE.name));
  assert.equal(mixedAudit.detail.includes(labelA.name), false);

  // A merged ticket is still refused cleanly.
  const mergedId = 'c0000000-0000-4000-8000-000000000004';
  const mergedDetail = await read(await request('tickets/' + mergedId, agent));
  await app.db.prepare('UPDATE tickets SET merged_into_id = ? WHERE id = ?').bind(ticketId, mergedId).run();
  assert.equal((await read(await request('tickets/' + mergedId + '/labels', agent, {
    method: 'PATCH', body: { version: mergedDetail.data.ticket.version, addLabelIds: [labelA.id] },
  }))).status, 409);

  // Capacity is 20 links per ticket. Sequential and concurrent additions
  // beyond the cap are refused with 400 without dropping existing labels.
  const extra = [];
  const statements = [];
  for (let index = 0; index < 22; index += 1) {
    const id = 'lab-extra-' + index;
    extra.push(id);
    statements.push(app.db.prepare(`INSERT INTO ticket_labels(id,name,color,created_by,created_at)
      VALUES (?,?,?,?,?)`).bind(id, '上限ラベル' + index, '#467DB0', 'admin', new Date().toISOString()));
  }
  await app.db.batch(statements);
  const capTicket = 'c0000000-0000-4000-8000-000000000002';
  const capVersion = (await read(await request('tickets/' + capTicket, agent))).data.ticket.version;
  assert.equal((await read(await request('tickets/' + capTicket + '/labels', agent, {
    method: 'PATCH', body: { version: capVersion, addLabelIds: extra.slice(0, 18) },
  }))).status, 200);
  assert.equal((await read(await request('tickets/' + capTicket + '/labels', agent, {
    method: 'PATCH', body: { version: capVersion, addLabelIds: [extra[18]] },
  }))).status, 200);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM ticket_label_links WHERE ticket_id = ?')
    .bind(capTicket).first()).n, 19);
  const [raceA, raceB] = await Promise.all([
    read(await request('tickets/' + capTicket + '/labels', agent, {
      method: 'PATCH', body: { version: capVersion, addLabelIds: [extra[19]] },
    })),
    read(await request('tickets/' + capTicket + '/labels', agent, {
      method: 'PATCH', body: { version: capVersion, addLabelIds: [extra[20]] },
    })),
  ]);
  assert.deepEqual([raceA.status, raceB.status].sort(), [200, 400]);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM ticket_label_links WHERE ticket_id = ?')
    .bind(capTicket).first()).n, 20);
  const capped = await read(await request('tickets/' + capTicket + '/labels', agent, {
    method: 'PATCH', body: { version: capVersion, addLabelIds: [extra[21]] },
  }));
  assert.equal(capped.status, 400);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM ticket_label_links WHERE ticket_id = ?')
    .bind(capTicket).first()).n, 20);
});

test('inline quick property form respects incident state, groups, priorities and requester visibility', () => {
  const ticket = {
    id: 'quick-one', number: 1, kind: 'incident', title: '属性更新', status: 'open', priority: 4,
    category: 'network', group_id: 'platform', group_name: 'プラットフォーム', assignee_id: null,
    assignee: null, requester: '佐藤 美咲', requester_id: 'requester', description: '本文',
    created_at: '2026-12-11T00:00:00.000Z', labels: [], can_manage: true, incident_state: 'open',
    impact: 2, urgency: 2, priorities,
  };
  const groups = [{ id: 'helpdesk', name: 'IT ヘルプデスク' }, { id: 'platform', name: 'プラットフォーム' }];
  const agents = [
    { id: 'agent', name: '青木 直樹', group_id: 'helpdesk' },
    { id: 'away', name: '山田 花子', group_id: 'platform', absent_until: '2026-12-31T00:00:00.000Z' },
  ];
  const html = quickManageForm(ticket, groups, agents);
  assert.match(html, /<form id="quick-manage-ticket"/);
  assert.match(html, /<select name="status"/);
  assert.match(html, /<select name="groupId"/);
  assert.match(html, /<option value="helpdesk" >IT ヘルプデスク<\/option>/);
  assert.match(html, /<option value="platform" selected>プラットフォーム<\/option>/);
  assert.match(html, /name="assigneeId"/);
  assert.match(html, /山田 花子（不在/);
  assert.match(html, /<option value="4" >緊急<\/option>/);
  assert.match(html, /data-quick-submit disabled/);
  const locked = quickManageForm({ ...ticket, status: 'resolved', incident_state: 'resolved' }, groups, agents);
  assert.match(locked, /<select name="groupId" disabled>/);
  assert.doesNotMatch(locked, /<option value="helpdesk"/);
  const standard = quickManageForm({ ...ticket, incident_state: undefined, status: 'open', priorities: undefined }, groups, agents);
  assert.match(standard, /<option value="pending" >保留<\/option>/);
  assert.doesNotMatch(standard, /<option value="4" >緊急<\/option>/);

  const base = { ...ticket, version: 1, merged: false };
  const staff = { id: 'admin', role: 'admin' };
  const panel = ticketPanel(base, [], false, staff, {});
  assert.match(panel, /id="quick-manage-ticket"[^>]*aria-busy="true"/);
  assert.match(panel, /data-assignment-loading="true"/);
  assert.match(panel, /<select name="status" disabled>/);
  assert.match(panel, /<select name="groupId" disabled>/);
  assert.match(panel, /data-action="manage-ticket"/);
  assert.doesNotMatch(ticketPanel({ ...base, can_manage: false }, [], false, { id: 'requester', role: 'requester' }, {}), /quick-manage-ticket/);
  assert.doesNotMatch(ticketPanel({ ...base, merged: true }, [], false, staff, {}), /quick-manage-ticket/);
});

test('compact staff handoff restores the escaped title and terminal detail omits active response deadlines', async () => {
  const { staffHandoff } = await import('../public/views/assist-handoff.js');
  const html = staffHandoff({
    can_manage: true, title: '<VPN> & 接続', status: 'open', priority: 4, group_name: 'IT',
    category: 'network',
    assist_dialog: {
      state: 'human', reason: 'tried', turns: [],
      exchange: { guidance: 'Steps', lastSpeaker: 'requester' },
    },
  }, { role: 'agent' });
  assert.match(html, /相談内容/);
  assert.match(html, /&lt;VPN&gt; &amp; 接続/);
  assert.doesNotMatch(html, /<VPN>/);
  assert.match(html, /Steps/);

  const due = '2026-12-11T01:00:00.000Z';
  const sla = {
    paused: false, alertLeadMinutes: 60,
    firstResponse: {
      dueAt: due, status: 'overdue', completedAt: null, remainingMinutes: 0, overdueMinutes: 30,
    },
    resolution: {
      dueAt: '2026-12-11T09:00:00.000Z', status: 'met', completedAt: '2026-12-11T02:00:00.000Z',
      remainingMinutes: 0, overdueMinutes: 0,
    },
  };
  const terminal = ticketDeadlines(sla, 'resolved');
  assert.doesNotMatch(terminal, /初回応答/);
  assert.doesNotMatch(terminal, /data-due="overdue"/);
  assert.match(terminal, /解決/);
  assert.match(ticketDeadlines(sla), /初回応答/);
});

test('terminal ticket SLA panel ignores an unrecorded first response and shows resolution met', async () => {
  const { slaPanel, renderTicketSla, ticketSlaPanel } = await import('../public/sla-ui.js');
  assert.equal(renderTicketSla, slaPanel);
  assert.equal(ticketSlaPanel, slaPanel);
  const sla = {
    ticketId: 't-sla-terminal', priority: 2, paused: false, alertLeadMinutes: 30,
    canManage: false, pendingPeriods: [],
    firstResponse: {
      dueAt: '2026-12-11T01:00:00.000Z', status: 'overdue', completedAt: null,
      remainingMinutes: 0, overdueMinutes: 30, targetMinutes: 30, usedMinutes: 60,
    },
    resolution: {
      dueAt: '2026-12-11T09:00:00.000Z', status: 'met', completedAt: '2026-12-11T02:00:00.000Z',
      remainingMinutes: 0, overdueMinutes: 0, targetMinutes: 240, usedMinutes: 120,
    },
  };
  for (const status of ['resolved', 'closed']) {
    const html = slaPanel(sla, [], { role: 'agent' }, false, status);
    assert.match(html, /data-sla-status="met"/);
    assert.match(html, /達成/);
    assert.match(html, /記録なし/);
    assert.doesNotMatch(html, /超過|Overdue/);
  }
  const active = slaPanel(sla, [], { role: 'agent' }, false, 'open');
  assert.match(active, /data-sla-status="overdue"/);
  assert.match(active, /超過/);
  const ui = await import('../public/ui.js');
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const previousDocument = globalThis.document;
  if (!hadDocument) globalThis.document = { documentElement: { dataset: {}, lang: '' } };
  try {
    ui.setLanguage('en');
    const english = slaPanel(sla, [], { role: 'agent' }, false, 'resolved');
    assert.match(english, /data-sla-status="met"/);
    assert.match(english, />Met</);
    assert.match(english, /Not recorded/);
    assert.doesNotMatch(english, /Overdue|Missed/);
  } finally {
    ui.setLanguage('ja');
    if (!hadDocument) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('terminal ticket SLA panel keeps a waived first response ahead of unrecorded', async () => {
  const { slaPanel } = await import('../public/sla-ui.js');
  const sla = {
    ticketId: 't-sla-waived', priority: 2, paused: false, alertLeadMinutes: 30,
    canManage: false, pendingPeriods: [],
    firstResponse: {
      dueAt: '2026-12-11T01:00:00.000Z', status: 'not_applicable', completedAt: null,
      remainingMinutes: 0, overdueMinutes: 0, targetMinutes: 30, usedMinutes: 60,
    },
    resolution: {
      dueAt: '2026-12-11T09:00:00.000Z', status: 'met', completedAt: '2026-12-11T02:00:00.000Z',
      remainingMinutes: 0, overdueMinutes: 0, targetMinutes: 240, usedMinutes: 120,
    },
  };
  for (const status of ['resolved', 'closed']) {
    const guided = slaPanel(sla, [], { role: 'agent' }, true, status);
    assert.match(guided, /data-sla-status="met"/);
    assert.match(guided, /担当部門の案内で自動解決（対象外）/);
    assert.doesNotMatch(guided, /記録なし|data-sla-status="overdue"/);
    const self = slaPanel(sla, [], { role: 'agent' }, false, status);
    assert.match(self, /data-sla-status="met"/);
    assert.match(self, /依頼者が自己解決（対象外）/);
    assert.doesNotMatch(self, /記録なし|data-sla-status="overdue"/);
  }
  const ui = await import('../public/ui.js');
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const previousDocument = globalThis.document;
  if (!hadDocument) globalThis.document = { documentElement: { dataset: {}, lang: '' } };
  try {
    ui.setLanguage('en');
    const english = slaPanel(sla, [], { role: 'agent' }, true, 'resolved');
    assert.match(english, /data-sla-status="met"/);
    assert.match(english, /Not applicable \(department contact delivered\)/);
    assert.doesNotMatch(english, /Not recorded|data-sla-status="overdue"/);
  } finally {
    ui.setLanguage('ja');
    if (!hadDocument) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('terminal ticket SLA panel shows a completed missed resolution as missed, not active overdue', async () => {
  const { slaPanel } = await import('../public/sla-ui.js');
  const sla = {
    ticketId: 't-sla-missed', priority: 2, paused: false, alertLeadMinutes: 30,
    canManage: false, pendingPeriods: [],
    firstResponse: {
      dueAt: '2026-12-11T01:00:00.000Z', status: 'met', completedAt: '2026-12-11T00:45:00.000Z',
      remainingMinutes: 15, overdueMinutes: 0, targetMinutes: 30, usedMinutes: 15,
    },
    resolution: {
      dueAt: '2026-12-11T09:00:00.000Z', status: 'missed', completedAt: '2026-12-11T10:00:00.000Z',
      remainingMinutes: 0, overdueMinutes: 60, targetMinutes: 240, usedMinutes: 300,
    },
  };
  for (const status of ['resolved', 'closed']) {
    const html = slaPanel(sla, [], { role: 'agent' }, false, status);
    assert.match(html, /data-sla-status="missed"/);
    assert.match(html, /期限超過で完了/);
    assert.doesNotMatch(html, /data-sla-status="overdue"/);
  }
  const active = slaPanel(sla, [], { role: 'agent' }, false, 'open');
  assert.match(active, /data-sla-status="overdue"/);
  const ui = await import('../public/ui.js');
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const previousDocument = globalThis.document;
  if (!hadDocument) globalThis.document = { documentElement: { dataset: {}, lang: '' } };
  try {
    ui.setLanguage('en');
    const english = slaPanel(sla, [], { role: 'agent' }, false, 'resolved');
    assert.match(english, /data-sla-status="missed"/);
    assert.match(english, />Missed</);
    assert.doesNotMatch(english, /data-sla-status="overdue"|>Overdue</);
  } finally {
    ui.setLanguage('ja');
    if (!hadDocument) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('staff list bulk markup offers selection, status and label controls for both intake modes', () => {
  const ticket = (id, title) => ({
    id, number: 1, kind: 'incident', title, status: 'open', category: 'other', priority: 2,
    updated_at: '2026-12-11T00:00:00.000Z', group_name: 'IT', assignee: null, labels: [], merged: false,
  });
  const html = ticketTable([ticket('a', 'A'), ticket('b', 'B')], false, '', { bulk: true, selectedIds: ['b'] });
  assert.match(html, /<th scope="col" class="bulk-column"><input type="checkbox" data-bulk-all aria-label="表示行をすべて選択"><\/th>/);
  assert.match(html, /<input type="checkbox" data-bulk-check="a" aria-label="選択: A">/);
  assert.match(html, /<input type="checkbox" data-bulk-check="b" aria-label="選択: B" checked>/);
  assert.ok(html.indexOf('data-bulk-check="a"') < html.indexOf('data-open="a"'));
  assert.doesNotMatch(ticketTable([ticket('a', 'A')], false, ''), /data-bulk-check|data-bulk-all/);
  const bar = bulkBar({ intake: false, labels: [{ id: 'l1', name: '重要' }] });
  assert.match(bar, /data-bulk-bar hidden/);
  assert.match(bar, /まとめて引き受ける/);
  assert.match(bar, /選択解除/);
  assert.match(bar, /data-bulk-status/);
  assert.match(bar, /<option value="open" >未対応<\/option>/);
  assert.match(bar, /data-bulk-label/);
  assert.match(bar, /<option value="l1" >重要<\/option>/);
  assert.match(bar, /data-action="bulk-status-apply">適用</);
  assert.match(bar, /data-action="bulk-label-add">追加</);
  const company = bulkBar({ intake: true, labels: [] });
  assert.match(company, /<option value="working" >対応中<\/option>/);
  assert.doesNotMatch(company, /<option value="open" >/);
  assert.deepEqual(Object.keys(bulkStatusOptions(false)), ['open', 'pending', 'resolved', 'closed']);
  assert.deepEqual(Object.keys(bulkStatusOptions(true)), ['working', 'waiting_user', 'waiting_vendor', 'resolved', 'closed']);
});

test('requester intake keeps subject first, uses plain auto-reply copy and inbox adds a sibling open link', () => {
  for (const guided of [false, true]) {
    const html = newTicketForm(null, guided);
    assert.ok(html.indexOf('name="title"') < html.indexOf('name="description"'));
    if (guided) assert.ok(html.indexOf('name="description"') < html.indexOf('data-intake-advice'));
  }
  const intakeHtml = newTicketForm({ version: '1', topics: [], applications: [], tree: {}, targets: [] }, true);
  assert.ok(intakeHtml.indexOf('name="title"') < intakeHtml.indexOf('name="description"'));
  assert.ok(intakeHtml.indexOf('name="description"') < intakeHtml.indexOf('data-intake-advice'));
  const consent = externalAssistConsent([], null, 'local');
  assert.match(consent, /対象の一般問い合わせ（P4・アカウント以外）で条件に合う公開記事がある場合のみ/);
  assert.match(consent, /その抜粋を出典付きで最大1回自動返信します。/);
  assert.match(consent, /チケットは閉じず、解決しない場合はそのまま担当者が対応します。/);
  assert.doesNotMatch(consent, /P4 で条件|初回応答（SLA）/);
  const englishConsent = Object.entries(enTickets)
    .find(([key]) => key.startsWith('対象の一般問い合わせ（P4・アカウント以外）'));
  assert.ok(englishConsent);
  assert.match(englishConsent[1], /eligible general P4 requests/);
  assert.match(englishConsent[1], /at most one automatic reply/);
  assert.match(englishConsent[1], /stays open/);

  const page = inboxPage({
    counts: { total: 1, unread: 1, action: 1, due: 0, overdue: 0 },
    matched: 1,
    items: [{
      id: 'ticket:one', type: 'ticket', targetId: 'one', number: 'INC-0001', title: 'VPN',
      state: 'open', work: 'assigned_work', actionRequired: true, unread: true, version: 1,
      updatedAt: new Date().toISOString(), dueAt: null, overdue: false, link: '#ticket/one',
    }],
  }, 'all', '');
  assert.match(page, /<div class="inbox-row">/);
  assert.match(page, /<button type="button" class="row operation-row" data-open="ticket:one" data-row-id="ticket:one" aria-controls="item-detail" aria-expanded="false">/);
  assert.match(page, /<\/button>\s*<a class="button secondary small inbox-open-link" href="#ticket\/one">開く<\/a>/);
});

test('operations report shows 全期間 and clean JST bounds instead of raw ISO timestamps', () => {
  const report = (filters) => ({
    filters,
    summary: { target_count: 0, resolved_count: 0, unresolved_count: 0 },
    counts: { total: 0, unresolved: 0, resolved_total: 0, mttr_hours: null },
    sla: {
      first_response: { met: 0, denominator: 0, achievement_percent: 0, breached_open: 0, open: 0 },
      resolution: { met: 0, denominator: 0, achievement_percent: 0, breached_open: 0, open: 0 },
    },
    mttr: { sample: 0, hours: null }, byCategory: [], byGroup: [], byAssignee: [],
  });
  const all = renderOperationsReport(report({
    from: '1970-01-01T00:00:00.000Z', to: '9999-12-31T23:59:59.999Z',
  }));
  assert.match(all, /全期間/);
  assert.doesNotMatch(all, /1970-01-01|9999-12-31/);
  const bounded = renderOperationsReport(report({
    from: '2026-12-01T00:00:00.000Z', to: '2026-12-23T14:59:59.999Z',
  }));
  assert.match(bounded, /2026\/12\/01 09:00 〜 2026\/12\/23 23:59/);
  assert.doesNotMatch(bounded, /\.000Z|\.999Z/);
  assert.match(renderOperationsReport(report({
    from: '1970-01-01T00:00:00.000Z', to: '2026-12-23T14:59:59.999Z',
  })), /〜 2026\/12\/23 23:59/);
  assert.match(renderOperationsReport(report({
    from: '2026-12-01T00:00:00.000Z', to: '9999-12-31T23:59:59.999Z',
  })), /2026\/12\/01 09:00 〜/);
  assert.equal(reportPeriod({ from: 'A', to: 'B' }), 'A 〜 B');
});

test('Chrome: inline quick properties, requester form order, hidden source, inbox link and report period', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', {
    intake: true, channelDemo: true, priorities, proxies: { agent: ['requester'] },
  });
  const requester = await s.login('requester');
  const admin = await s.login('admin');
  const created = await ok(await s.call('tickets', requester, {
    title: 'クイック属性の更新試験', description: '属性更新の試験です。', topic: 'network',
    impact: 2, urgency: 2, intakeVersion: '1',
  }));
  const ticketId = created.ticket.id;
  const before = await ok(await s.call('tickets/' + ticketId, admin));
  assert.equal(before.ticket.incident_state, 'open');
  assert.equal(before.ticket.group_id, 'helpdesk');
  assert.equal(before.ticket.assignee_id, null);
  assert.equal((await s.call('tickets/' + ticketId, requester, {
    version: before.ticket.version, status: 'open', category: 'network', impact: 2, urgency: 2,
    groupId: 'helpdesk', assigneeId: null, tags: '',
  }, 'PATCH')).status, 403);

  await browser(t, async ({ cdp, evaluate, until }) => {
    const click = async (selector) => {
      await until(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && !el.disabled && el.getClientRects().length > 0; })()`);
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    };
    const set = async (selector, value) => {
      await until(`!!document.querySelector(${JSON.stringify(selector)})`);
      await evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        el.value = ${JSON.stringify(value)};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    };
    const open = async (persona, hash) => {
      await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({persona:${JSON.stringify(persona)}})}).then(r=>r.status)`);
      await cdp.send('Page.navigate', { url: `${s.origin}/?as=${persona}#${hash}` });
      await until(`location.search==='?as=${persona}' && !!document.querySelector('#nav a')`);
    };
    const waitTicket = async (id, check) => {
      const deadline = Date.now() + TIMEOUT;
      while (Date.now() < deadline) {
        const detail = await ok(await s.call('tickets/' + id, admin));
        if (check(detail.ticket)) return detail.ticket;
        await sleep(50);
      }
      assert.fail('ticket state did not change');
    };

    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);

    // Admin: inline quick property editing on the ticket detail pane.
    await open('admin', `tickets?id=${ticketId}`);
    await until(`!!document.querySelector('#quick-manage-ticket [name=groupId] option[value="platform"]')`);
    assert.equal(await evaluate(`document.querySelector('#quick-manage-ticket [data-quick-submit]').disabled`), true);
    assert.equal(await evaluate(`!!document.querySelector('#quick-manage-ticket [name=impact] option[value="4"]')`), true);
    // Resolution without an assignee is refused by the server and shown inline.
    await set('#quick-manage-ticket [name=status]', 'resolved');
    await click('#quick-manage-ticket [data-quick-submit]');
    await until(`!!document.querySelector('#quick-manage-ticket .form-error:not([hidden])')`);
    assert.match(await evaluate(`document.querySelector('#quick-manage-ticket .form-error').innerText`), /担当者/);
    const refused = await waitTicket(ticketId, (ticket) => ticket.group_id === 'helpdesk' && ticket.assignee_id === null);
    assert.equal(refused.status, 'open');
    const initialVersion = Number(await evaluate(`document.querySelector('#quick-manage-ticket').dataset.version`));
    await set('#quick-manage-ticket [name=groupId]', 'platform');
    assert.equal(await evaluate(`document.querySelector('#quick-manage-ticket [data-move-notice]').hidden`), false);
    assert.equal(await evaluate(`document.querySelector('#quick-manage-ticket [name=status]').disabled`), true);
    assert.equal(await evaluate(`document.querySelector('#quick-manage-ticket [name=assigneeId]').disabled`), true);
    assert.equal(await evaluate(`document.querySelector('#quick-manage-ticket [name=assigneeId]').value`), '');
    assert.equal(await evaluate(`document.querySelector('#quick-manage-ticket [data-quick-submit]').disabled`), false);
    await click('#quick-manage-ticket [data-quick-submit]');
    await until(`Number(document.querySelector('#quick-manage-ticket')?.dataset.version) > ${initialVersion}`);
    const transferred = await waitTicket(ticketId, (ticket) =>
      ticket.group_id === 'platform' && ticket.assignee_id === null && ticket.incident_state === 'open');
    assert.equal(transferred.group_id, 'platform');
    assert.equal(transferred.assignee_id, null);
    assert.equal(transferred.incident_state, 'open');

    await until(`!!document.querySelector('#quick-manage-ticket [name=assigneeId] option[value="platform-agent"]')`);
    await set('#quick-manage-ticket [name=assigneeId]', 'platform-agent');
    await set('#quick-manage-ticket [name=status]', 'working');
    assert.equal(await evaluate(`document.querySelector('#quick-manage-ticket [data-quick-submit]').disabled`), false);
    const secondVersion = Number(await evaluate(`document.querySelector('#quick-manage-ticket').dataset.version`));
    await click('#quick-manage-ticket [data-quick-submit]');
    await until(`Number(document.querySelector('#quick-manage-ticket')?.dataset.version) > ${secondVersion}`);
    const working = await waitTicket(ticketId, (ticket) =>
      ticket.assignee_id === 'platform-agent' && ticket.incident_state === 'working');
    assert.equal(working.group_id, 'platform');
    assert.equal(working.impact, 2);

    // Priority (impact / urgency) edits use the same PATCH with a fresh version.
    await until(`!!document.querySelector('#quick-manage-ticket [name=impact] option[value="1"]')`);
    await set('#quick-manage-ticket [name=impact]', '1');
    await set('#quick-manage-ticket [name=urgency]', '1');
    const priorityVersion = Number(await evaluate(`document.querySelector('#quick-manage-ticket').dataset.version`));
    await click('#quick-manage-ticket [data-quick-submit]');
    await until(`Number(document.querySelector('#quick-manage-ticket')?.dataset.version) > ${priorityVersion}`);
    const reprioritized = await waitTicket(ticketId, (ticket) => ticket.impact === 1 && ticket.urgency === 1);
    assert.equal(reprioritized.status, 'open');
    const updates = await s.db.prepare(`SELECT count(*) AS n FROM operations
      WHERE target_id = ? AND action = 'ticket.update'`).bind(ticketId).first('n');
    assert.ok(updates >= 3, 'each inline update is audited');

    // A conflicting version is reported inline without changing the ticket.
    await s.db.prepare('UPDATE tickets SET version = version + 1 WHERE id = ?').bind(ticketId).run();
    await until(`!!document.querySelector('#quick-manage-ticket [name=impact] option[value="2"]')`);
    await set('#quick-manage-ticket [name=impact]', '2');
    await click('#quick-manage-ticket [data-quick-submit]');
    await until(`!!document.querySelector('#quick-manage-ticket .form-error:not([hidden])')`);
    assert.ok((await evaluate(`document.querySelector('#quick-manage-ticket .form-error').innerText`)).length > 0);
    const unchanged = (await ok(await s.call('tickets/' + ticketId, admin))).ticket;
    assert.equal(unchanged.impact, 1);
    assert.equal(unchanged.status, 'open');

    // Admin: reports show 全期間 instead of the raw sentinel ISO strings.
    await cdp.send('Page.navigate', { url: `${s.origin}/?as=admin#reports` });
    await until(`document.querySelector('#dialog')?.open && document.querySelector('#dialog-title')?.textContent === '未保存の変更があります'`, 'dirty quick edit confirm');
    await evaluate(`document.querySelector('#dialog [data-detail-confirm="discard"]')?.click()`);
    await until(`!!document.querySelector('[data-governance-report]')`);
    const reportText = await evaluate(`document.querySelector('#main').innerText`);
    assert.match(reportText, /全期間/);
    assert.doesNotMatch(reportText, /1970-01-01|9999-12-31/);

    // Requester cannot see quick manage controls.
    await open('requester', `ticket/${ticketId}`);
    await until(`!!document.querySelector('[data-ticket-conversation]')`);
    assert.equal(await evaluate(`!!document.querySelector('#quick-manage-ticket')`), false);

    // Requester new ticket form: subject before details, guidance follows details.
    await open('requester', 'tickets');
    await until(`!!document.querySelector('#main [data-action="new-ticket"]')`);
    await click('#main [data-action="new-ticket"]');
    await until(`!!document.querySelector('#dialog[open] #create-ticket')`);
    const requesterForm = await evaluate(`(() => {
      const form = document.querySelector('#create-ticket');
      const title = form.elements.namedItem('title');
      const description = form.elements.namedItem('description');
      const channel = form.elements.namedItem('channel');
      return {
        titleFirst: Boolean(title.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_FOLLOWING),
        guidanceAfter: description.closest('label').nextElementSibling?.matches('[data-intake-advice]') ?? false,
        channelVisible: Boolean(channel && !channel.parentElement.hidden && !channel.disabled),
      };
    })()`);
    assert.deepEqual(requesterForm, { titleFirst: true, guidanceAfter: true, channelVisible: true });
    await click('#create-ticket [data-action="close"]');
    await until(`!document.querySelector('#dialog')?.open`);

    // Staff proxy mode hides the disabled source selector until a target is chosen.
    await open('agent', 'tickets');
    await until(`!!document.querySelector('#main [data-action="new-ticket"]')`);
    await click('#main [data-action="new-ticket"]');
    await until(`!!document.querySelector('#dialog[open] #create-ticket [name="channel"]')`);
    const initialSource = await evaluate(`(() => {
      const channel = document.querySelector('#create-ticket [name="channel"]');
      return { hidden: channel.parentElement.hidden, disabled: channel.disabled, value: channel.value };
    })()`);
    assert.deepEqual(initialSource, { hidden: true, disabled: true, value: 'portal' });
    await set('#create-ticket [name="onBehalfOf"]', 'requester');
    await until(`!document.querySelector('#create-ticket [name="channel"]').parentElement.hidden &&
      !document.querySelector('#create-ticket [name="channel"]').disabled`);
    assert.equal(await evaluate(`document.querySelector('#create-ticket [name="channel"]').value`), 'portal');
    await set('#create-ticket [name="channel"]', 'phone');
    assert.equal(await evaluate(`document.querySelector('#create-ticket [name="channel"]').value`), 'phone');
    await set('#create-ticket [name="onBehalfOf"]', '');
    await until(`document.querySelector('#create-ticket [name="channel"]').parentElement.hidden`);
    await click('#create-ticket [data-action="close"]');
    await until(`!document.querySelector('#dialog')?.open`);

    // Inbox preview button stays and a sibling one-click link opens the target.
    await open('agent', 'inbox');
    await until(`!!document.querySelector('.approval-list .inbox-row')`);
    const inbox = await evaluate(`(() => {
      const row = document.querySelector('.approval-list .inbox-row');
      const button = row.querySelector('button[data-open][data-row-id][aria-controls="item-detail"]');
      const link = row.querySelector('a.inbox-open-link');
      return {
        hasButton: Boolean(button),
        nested: Boolean(link && button && (link.closest('button') || button.contains(link))),
        tag: link?.tagName,
        className: link?.className,
        text: link?.textContent,
        href: link?.getAttribute('href'),
      };
    })()`);
    assert.equal(inbox.hasButton, true);
    assert.equal(inbox.nested, false);
    assert.equal(inbox.tag, 'A');
    assert.equal(inbox.className, 'button secondary small inbox-open-link');
    assert.equal(inbox.text, '開く');
    assert.match(inbox.href, /^#(ticket|request|changes)/);
    await click('.approval-list .inbox-row button[data-open]');
    await until(`!document.querySelector('#item-detail').hidden && document.querySelector('#item-detail').innerText.includes('対象を開く')`);
    await click('.approval-list .inbox-row a.inbox-open-link');
    await until(`location.hash === ${JSON.stringify(inbox.href)}`);
  });
});

test('Chrome: delayed assignment-options populates the same quick form without losing edits or early submits', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const requester = await s.login('requester');
  const admin = await s.login('admin');
  const created = await ok(await s.call('tickets', requester, {
    title: '遅延オプションの試験', description: '代入オプションの遅延試験です。', topic: 'network',
    impact: 2, urgency: 2, intakeVersion: '1',
  }));
  const ticketId = created.ticket.id;
  const versionBefore = (await ok(await s.call('tickets/' + ticketId, admin))).ticket.version;
  await browser(t, async ({ cdp, evaluate, until }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'admin'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: `${s.origin}/?as=admin#home` });
    await until(`location.search==='?as=admin' && !!document.querySelector('#nav a')`);
    await evaluate(`(() => {
      window.__assignmentRequests = 0;
      window.__assignmentGate = new Promise((resolve) => { window.__releaseAssignment = resolve; });
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        if (String(url).includes('assignment-options')) {
          window.__assignmentRequests += 1;
          await window.__assignmentGate;
        }
        return real(url, init);
      };
    })()`);
    await evaluate(`location.hash = '#tickets?id=${ticketId}'`);
    await until(`!!document.querySelector('#quick-manage-ticket') && window.__assignmentRequests === 1`);
    const pending = await evaluate(`(() => {
      const form = document.querySelector('#quick-manage-ticket');
      window.__quickForm = form;
      const selects = [...form.querySelectorAll('select')];
      return {
        busy: form.getAttribute('aria-busy'),
        loading: form.hasAttribute('data-assignment-loading'),
        ready: form.dataset.assignmentReady ?? null,
        allDisabled: selects.length === 5 && selects.every((select) => select.disabled),
        submitDisabled: form.querySelector('[data-quick-submit]').disabled,
        ticketId: form.dataset.ticketId,
      };
    })()`);
    assert.deepEqual(pending, {
      busy: 'true', loading: true, ready: null, allDisabled: true,
      submitDisabled: true, ticketId,
    });
    // A programmatic submit before assignment resolves is ignored.
    await evaluate(`document.querySelector('#quick-manage-ticket').requestSubmit()`);
    await sleep(150);
    const beforeRelease = await ok(await s.call('tickets/' + ticketId, admin));
    assert.equal(beforeRelease.ticket.version, versionBefore);
    assert.equal(await s.db.prepare(`SELECT count(*) AS n FROM operations
      WHERE target_id = ? AND action = 'ticket.update'`).bind(ticketId).first('n'), 0);
    // An edit made while loading is preserved by the in-place population.
    await evaluate(`(() => {
      const impact = document.querySelector('#quick-manage-ticket [name="impact"]');
      impact.value = '1';
      impact.dispatchEvent(new Event('input', { bubbles: true }));
      impact.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await evaluate(`window.__releaseAssignment()`);
    await until(`document.querySelector('#quick-manage-ticket')?.dataset.assignmentReady === 'true' &&
      !!document.querySelector('#quick-manage-ticket [name=groupId] option[value="platform"]') &&
      !document.querySelector('#quick-manage-ticket').hasAttribute('aria-busy')`);
    const afterRelease = await evaluate(`(() => {
      const form = document.querySelector('#quick-manage-ticket');
      return {
        sameNode: window.__quickForm === form,
        impact: form.elements.impact.value,
        impactDisabled: form.elements.impact.disabled,
        statusDisabled: form.elements.status.disabled,
        groupDisabled: form.elements.groupId.disabled,
        submitDisabled: form.querySelector('[data-quick-submit]').disabled,
      };
    })()`);
    assert.equal(afterRelease.sameNode, true);
    assert.equal(afterRelease.impact, '1');
    assert.equal(afterRelease.impactDisabled, false);
    assert.equal(afterRelease.statusDisabled, false);
    assert.equal(afterRelease.groupDisabled, false);
    assert.equal(afterRelease.submitDisabled, false);
    await evaluate(`document.querySelector('#quick-manage-ticket [data-quick-submit]').click()`);
    await until(`Number(document.querySelector('#quick-manage-ticket')?.dataset.version) > ${versionBefore}`);
    const updated = (await ok(await s.call('tickets/' + ticketId, admin))).ticket;
    assert.equal(updated.impact, 1);
    assert.equal(updated.status, 'open');
  });
});

test('Chrome: page-2 bulk refresh keeps displayed pages and prunes invisible failed selections', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const now = new Date().toISOString();
  const ids = [];
  const statements = [];
  for (let index = 0; index < 105; index += 1) {
    const id = `c9200000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    ids.push(id);
    statements.push(s.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'requester', `ページ2 ${index}`, 'ページング一括試験です。', 'network', 2, 2,
      'open', 'helpdesk', null, '', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', null, 'incident',
    ));
  }
  await s.db.batch(statements);
  const pageA = ids[103];
  const pageB = ids[104];
  const numberA = await s.db.prepare('SELECT number FROM tickets WHERE id = ?').bind(pageA).first('number');
  const refA = 'INC-' + String(numberA).padStart(4, '0');

  await browser(t, async ({ cdp, evaluate, until }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', {
      url: `${s.origin}/?as=agent#tickets?queue=group&due=any&groupId=helpdesk`,
    });
    await until(`location.search==='?as=agent' && !!document.querySelector('[data-ticket-list]') &&
      !!document.querySelector('#main [data-action="ticket-load-more"]')`);
    await evaluate(`document.querySelector('#main [data-action="ticket-load-more"]').click()`);
    await until(`!!document.querySelector('[data-bulk-check="${pageA}"]') &&
      !!document.querySelector('[data-bulk-check="${pageB}"]') &&
      document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100`);
    // Expire the 5-minute list cache before the bulk refresh; the displayed
    // page count is remembered outside the cache so page 2 still reloads.
    await evaluate(`window.__realDateNow = Date.now; Date.now = () => window.__realDateNow() + 6 * 60 * 1000`);
    // Resolve pageA externally after the UI loaded it so the bulk accept fails
    // (409) and pageA disappears from the refreshed due list.
    await s.db.prepare(`UPDATE tickets SET status = 'resolved', resolved_at = ?, updated_at = ? WHERE id = ?`)
      .bind(now, now, pageA).run();
    await evaluate(`document.querySelector('[data-bulk-check="${pageA}"]').click()`);
    await evaluate(`document.querySelector('[data-bulk-check="${pageB}"]').click()`);
    await evaluate(`document.querySelector('[data-action="bulk-accept"]').click()`);
    await until(`document.querySelector('[data-bulk-result]')?.innerText.includes(${JSON.stringify(refA)}) &&
      document.querySelector('[data-bulk-result]')?.innerText.includes('1 件成功') &&
      document.querySelector('[data-bulk-result]')?.innerText.includes('1 件失敗')`);
    await evaluate(`Date.now = window.__realDateNow`);
    assert.equal(await evaluate(`!!document.querySelector('[data-bulk-check="${pageA}"]')`), false);
    assert.equal(await evaluate(`!!document.querySelector('[data-bulk-check="${pageB}"]')`), true);
    assert.equal(await evaluate(
      `document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100`), true);
    assert.equal(await evaluate(`document.querySelector('[data-bulk-bar]').hidden`), true);
    assert.equal((await s.db.prepare('SELECT assignee_id FROM tickets WHERE id = ?').bind(pageB).first()).assignee_id, 'agent');
    assert.equal(await evaluate(`[...document.querySelectorAll('#main [data-bulk-check]')].every((box) => !box.disabled)`), true);

    // Selecting another visible row must not resend the invisible failed ID.
    await evaluate(`(() => {
      window.__bulkUrls = [];
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        if (String(url).includes('/accept')) window.__bulkUrls.push(String(url));
        return real(url, init);
      };
    })()`);
    await evaluate(`document.querySelector('[data-bulk-check="${pageB}"]').click()`);
    await evaluate(`document.querySelector('[data-action="bulk-accept"]').click()`);
    await until(`document.querySelector('[data-bulk-result]')?.innerText.includes('0 件成功') &&
      document.querySelector('[data-bulk-result]')?.innerText.includes('1 件失敗')`);
    const urls = await evaluate(`window.__bulkUrls`);
    assert.equal(urls.some((url) => url.includes(pageA)), false);
    assert.equal(urls.some((url) => url.includes(pageB)), true);
  });
});

test('Chrome: stale bulk selections are pruned on list re-render and before execution', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const requester = await s.login('requester');
  const makeTicket = async (title) => (await ok(await s.call('tickets', requester, {
    title, description: '選択枝の試験です。', topic: 'network', impact: 2, urgency: 2, intakeVersion: '1',
  }))).ticket.id;
  const tA = await makeTicket('選択そのA');
  const tB = await makeTicket('選択そのB');
  const tC = await makeTicket('選択そのC');
  const tD = await makeTicket('選択そのD');
  const now = new Date().toISOString();

  await browser(t, async ({ cdp, evaluate, until }) => {
    const select = async (id) => {
      await until(`!!document.querySelector('[data-bulk-check="${id}"]')`);
      await evaluate(`document.querySelector('[data-bulk-check="${id}"]').click()`);
    };
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', {
      url: `${s.origin}/?as=agent#tickets?queue=group&due=any&groupId=helpdesk`,
    });
    await until(`location.search==='?as=agent' && !!document.querySelector('[data-bulk-check="${tA}"]') &&
      !!document.querySelector('[data-bulk-check="${tB}"]') &&
      !!document.querySelector('[data-bulk-check="${tC}"]') &&
      !!document.querySelector('[data-bulk-check="${tD}"]')`);

    // A stale checked row removed from the DOM is intersected out immediately
    // before execution, so no request is sent for it.
    await evaluate(`(() => {
      window.__acceptCalls = [];
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        if (String(url).includes('/accept')) window.__acceptCalls.push(String(url));
        return real(url, init);
      };
    })()`);
    await select(tA);
    await select(tB);
    await evaluate(`document.querySelector('#main [data-ticket-list] [data-row-id="${tA}"]')?.remove()`);
    await evaluate(`document.querySelector('#main [data-action="bulk-accept"]').click()`);
    await until(`document.querySelector('[data-bulk-result]')?.innerText.includes('1 件を更新しました')`);
    const callsA = await evaluate(`window.__acceptCalls`);
    assert.equal(callsA.some((url) => url.includes(tA)), false);
    assert.equal(callsA.some((url) => url.includes(tB)), true);
    assert.equal((await s.db.prepare('SELECT assignee_id FROM tickets WHERE id = ?').bind(tA).first()).assignee_id, null);
    assert.equal((await s.db.prepare('SELECT assignee_id FROM tickets WHERE id = ?').bind(tB).first()).assignee_id, 'agent');
    await until(`!!document.querySelector('[data-bulk-check="${tA}"]') && !!document.querySelector('[data-bulk-check="${tC}"]') && !!document.querySelector('[data-bulk-check="${tD}"]')`);

    // A checked row that disappears on a background list revalidation is
    // pruned while another selected visible row stays selected; bulk controls
    // are refused while the list refresh is in flight.
    await select(tC);
    await select(tD);
    await s.db.prepare(`UPDATE tickets SET status = 'resolved', resolved_at = ?, updated_at = ? WHERE id = ?`)
      .bind(now, now, tD).run();
    await evaluate(`(() => {
      window.__acceptCalls = [];
      window.__listGateUsed = false;
      window.__listGate = new Promise((resolve) => { window.__releaseListGate = resolve; });
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        const text = String(url);
        if (text.includes('/accept')) window.__acceptCalls.push(text);
        if (!window.__listGateUsed && (text.includes('/api/v1/tickets?') || text.endsWith('/api/v1/tickets'))) {
          window.__listGateUsed = true;
          await window.__listGate;
        }
        return real(url, init);
      };
    })()`);
    await evaluate(`document.querySelector('#main [data-ticket-list] a[data-open="${tA}"]').click()`);
    await until(`window.__listGateUsed === true`);
    const duringRefresh = await evaluate(`(() => {
      const bar = document.querySelector('#main [data-bulk-bar]');
      return {
        hidden: bar.hidden,
        accept: bar.querySelector('[data-action="bulk-accept"]').disabled,
        status: bar.querySelector('[data-action="bulk-status-apply"]').disabled,
        label: bar.querySelector('[data-action="bulk-label-add"]').disabled,
      };
    })()`);
    assert.equal(duringRefresh.hidden, false);
    assert.equal(duringRefresh.accept, true);
    assert.equal(duringRefresh.status, true);
    assert.equal(duringRefresh.label, true);
    await evaluate(`document.querySelector('#main [data-action="bulk-accept"]').click()`);
    await evaluate(`window.__releaseListGate()`);
    await until(`!!document.querySelector('[data-bulk-check="${tC}"]') &&
      !document.querySelector('[data-bulk-check="${tD}"]') &&
      document.querySelector('[data-bulk-count]').innerText.includes('1 件選択中')`);
    assert.equal(await evaluate(`window.__acceptCalls.length`), 0);
    await evaluate(`document.querySelector('#item-detail [data-action="close-detail"]').click()`);
    await until(`document.querySelector('#item-detail').hidden`);
    await evaluate(`document.querySelector('#main [data-action="bulk-accept"]').click()`);
    await until(`document.querySelector('[data-bulk-result]')?.innerText.includes('1 件を更新しました')`);
    const callsC = await evaluate(`window.__acceptCalls`);
    assert.equal(callsC.some((url) => url.includes(tD)), false);
    assert.equal(callsC.some((url) => url.includes(tC)), true);
    assert.equal((await s.db.prepare('SELECT assignee_id FROM tickets WHERE id = ?').bind(tD).first()).assignee_id, null);
    assert.equal((await s.db.prepare('SELECT assignee_id FROM tickets WHERE id = ?').bind(tC).first()).assignee_id, 'agent');
  });
});

test('Chrome: aborting during post-bulk list reload skips view counts, detail reload and toasts', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const requester = await s.login('requester');
  const makeTicket = async (title) => (await ok(await s.call('tickets', requester, {
    title, description: '再読込中断の試験です。', topic: 'network', impact: 2, urgency: 2, intakeVersion: '1',
  }))).ticket.id;
  const t1 = await makeTicket('中断その1');
  const t2 = await makeTicket('中断その2');
  await browser(t, async ({ cdp, evaluate, until }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: `${s.origin}/?as=agent#home` });
    await until(`location.search==='?as=agent' && !!document.querySelector('#nav a')`);
    await evaluate(`(() => {
      window.__bulkStarted = false;
      window.__listGateUsed = false;
      window.__postReloadCalls = [];
      window.__listGate = new Promise((resolve) => { window.__releaseListGate = resolve; });
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        const text = String(url);
        if (text.includes('/accept')) window.__bulkStarted = true;
        if (window.__bulkStarted) {
          if (window.__listGateUsed) window.__postReloadCalls.push(text);
          else if (text.includes('/api/v1/tickets?') || text.endsWith('/api/v1/tickets')) {
            window.__listGateUsed = true;
            await window.__listGate;
          }
        }
        return real(url, init);
      };
    })()`);
    await evaluate(`location.hash = '#tickets?queue=group&due=any&groupId=helpdesk&id=${t1}'`);
    await until(`!!document.querySelector('[data-bulk-check="${t1}"]') &&
      !!document.querySelector('[data-bulk-check="${t2}"]') &&
      !document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail').innerText.includes('中断その1')`);
    await evaluate(`document.querySelector('[data-bulk-check="${t1}"]').click()`);
    await evaluate(`document.querySelector('[data-bulk-check="${t2}"]').click()`);
    await evaluate(`document.querySelector('[data-action="bulk-accept"]').click()`);
    await until(`window.__listGateUsed === true`);
    await evaluate(`location.hash = '#settings'`);
    await until(`location.hash === '#settings' && !document.querySelector('#main').hasAttribute('aria-busy')`);
    await evaluate(`window.__releaseListGate()`);
    await sleep(500);
    const calls = await evaluate(`window.__postReloadCalls`);
    assert.equal(calls.some((url) => url.includes('/api/v1/tickets/views')), false, JSON.stringify(calls));
    assert.equal(calls.some((url) => url.endsWith('/api/v1/tickets/' + t1)), false, JSON.stringify(calls));
    assert.equal(calls.some((url) => url.includes('/api/v1/tickets/revision')), false, JSON.stringify(calls));
    assert.doesNotMatch(await evaluate(`document.querySelector('#toast').textContent`), /更新しました|件成功/);
  });
});

test('Chrome: a slower earlier view-count response cannot overwrite fresher post-bulk counts', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const requester = await s.login('requester');
  const makeTicket = async (title) => (await ok(await s.call('tickets', requester, {
    title, description: '件数順序の試験です。', topic: 'network', impact: 2, urgency: 2, intakeVersion: '1',
  }))).ticket.id;
  const t1 = await makeTicket('件数その1');
  const t2 = await makeTicket('件数その2');
  await browser(t, async ({ cdp, evaluate, until }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: `${s.origin}/?as=agent#home` });
    await until(`location.search==='?as=agent' && !!document.querySelector('#nav a')`);
    await evaluate(`(() => {
      window.__viewsDelayed = false;
      window.__viewsGate = new Promise((resolve) => { window.__releaseViews = resolve; });
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        const text = String(url);
        if (!window.__viewsDelayed && text.includes('/api/v1/tickets/views')) {
          window.__viewsDelayed = true;
          const response = await real(url, init);
          const body = await response.text();
          await window.__viewsGate;
          return new Response(body, { status: response.status, headers: response.headers });
        }
        return real(url, init);
      };
    })()`);
    await evaluate(`location.hash = '#tickets?queue=group&due=any&groupId=helpdesk'`);
    await until(`window.__viewsDelayed === true && !!document.querySelector('[data-bulk-check="${t1}"]') &&
      !!document.querySelector('[data-bulk-check="${t2}"]')`);
    await evaluate(`document.querySelector('[data-bulk-check="${t1}"]').click()`);
    await evaluate(`document.querySelector('[data-bulk-check="${t2}"]').click()`);
    await evaluate(`document.querySelector('[data-action="bulk-accept"]').click()`);
    await until(`document.querySelector('[data-bulk-result]')?.innerText.includes('2 件を更新しました')`);
    await until(`document.querySelector('#main [data-view-count="mine"]').textContent.trim() !== ''`);
    const fresh = await evaluate(`({
      mine: document.querySelector('#main [data-view-count="mine"]').textContent,
      unassigned: document.querySelector('#main [data-view-count="unassigned"]').textContent,
    })`);
    assert.ok(Number(fresh.mine) >= 2);
    await evaluate(`window.__releaseViews()`);
    await sleep(300);
    const afterStale = await evaluate(`({
      mine: document.querySelector('#main [data-view-count="mine"]').textContent,
      unassigned: document.querySelector('#main [data-view-count="unassigned"]').textContent,
    })`);
    assert.deepEqual(afterStale, fresh);
  });
});

test('Chrome: bulk accept, status change, label add and partial failure keep failed rows selected', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const requester = await s.login('requester');
  const admin = await s.login('admin');
  const existingLabel = (await ok(await s.call('desk/labels', admin, {
    name: '既存ラベル', color: '#467DB0',
  }))).label;
  const addLabel = (await ok(await s.call('desk/labels', admin, {
    name: '追加ラベル', color: '#428267',
  }))).label;
  const makeTicket = async (title) => (await ok(await s.call('tickets', requester, {
    title, description: '一括操作の試験です。', topic: 'network', impact: 2, urgency: 2, intakeVersion: '1',
  }))).ticket.id;
  const t1 = await makeTicket('一括その1');
  const t2 = await makeTicket('一括その2');
  const t3 = await makeTicket('一括その3');
  const t4 = await makeTicket('一括その4');
  const t5 = await makeTicket('一括その5');
  const detail1 = await ok(await s.call('tickets/' + t1, admin));
  await ok(await s.call('tickets/' + t1 + '/labels', admin, {
    version: detail1.ticket.version, labelIds: [existingLabel.id], newLabels: [],
  }, 'PATCH'));
  const ticketRow = (id) => s.db.prepare('SELECT status,assignee_id,group_id,version FROM tickets WHERE id=?')
    .bind(id).first();
  const incidentState = (id) => s.db.prepare('SELECT state FROM surf_incidents WHERE ticket_id=?')
    .bind(id).first('state');

  await browser(t, async ({ cdp, evaluate, until }) => {
    const click = async (selector) => {
      await until(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); return !!el && !el.disabled && el.getClientRects().length > 0; })()`);
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    };
    const set = async (selector, value) => {
      await until(`!!document.querySelector(${JSON.stringify(selector)})`);
      await evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        el.value = ${JSON.stringify(value)};
        el.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    };
    const selectRows = async (ids) => {
      for (const id of ids) {
        await until(`!!document.querySelector('[data-bulk-check="${id}"]')`);
        await evaluate(`document.querySelector('[data-bulk-check="${id}"]').click()`);
      }
    };

    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', {
      url: `${s.origin}/?as=agent#tickets?queue=group&due=any&groupId=helpdesk`,
    });
    await until(`location.search==='?as=agent' && !!document.querySelector('[data-ticket-list]') &&
      !!document.querySelector('[data-bulk-check="${t1}"]') &&
      !!document.querySelector('[data-bulk-check="${t2}"]') &&
      !!document.querySelector('[data-bulk-check="${t3}"]') &&
      !!document.querySelector('[data-bulk-check="${t4}"]') &&
      !!document.querySelector('[data-bulk-check="${t5}"]')`);
    await until(`!!document.querySelector('[data-bulk-label] option[value="${addLabel.id}"]')`);
    await until(`document.querySelector('#main [data-view-count="mine"]')?.textContent.trim() !== ''`);

    // Selecting a checkbox never opens the ticket row.
    await evaluate(`document.querySelector('[data-bulk-check="${t1}"]').click()`);
    assert.equal(await evaluate(`location.hash.includes('id=')`), false);
    assert.equal(await evaluate(`document.querySelector('[data-bulk-bar]').hidden`), false);
    assert.match(await evaluate(`document.querySelector('[data-bulk-count]').innerText`), /1 件選択中/);
    await click('[data-action="bulk-clear"]');
    assert.equal(await evaluate(`document.querySelector('[data-bulk-bar]').hidden`), true);

    // Open the detail pane for t1 so the bulk accept refreshes it in place.
    await click(`a[data-open="${t1}"]`);
    await until(`!document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail').innerText.includes('一括その1')`);
    const countsBefore = await evaluate(`({
      mine: Number(document.querySelector('#main [data-view-count="mine"]').textContent),
      unassigned: Number(document.querySelector('#main [data-view-count="unassigned"]').textContent),
    })`);

    // While a bulk request is in flight every checkbox and bulk control stays
    // locked; releasing the gate then refreshes counts and the open detail pane.
    await evaluate(`(() => {
      window.__bulkGateUsed = false;
      window.__bulkGate = new Promise((resolve) => { window.__releaseBulk = resolve; });
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        if (!window.__bulkGateUsed && String(url).includes('/accept')) {
          window.__bulkGateUsed = true;
          await window.__bulkGate;
        }
        return real(url, init);
      };
    })()`);
    await selectRows([t1, t2]);
    assert.match(await evaluate(`document.querySelector('[data-bulk-count]').innerText`), /2 件選択中/);
    await click('[data-action="bulk-accept"]');
    await until(`window.__bulkGateUsed === true`);
    const during = await evaluate(`(() => {
      const boxes = [...document.querySelectorAll('#main [data-bulk-check], #main [data-bulk-all]')];
      const bar = document.querySelector('#main [data-bulk-bar]');
      return {
        boxes: boxes.length,
        allDisabled: boxes.every((box) => box.disabled),
        ariaBusy: bar.getAttribute('aria-busy'),
        buttonsDisabled: [...bar.querySelectorAll('button, select')].every((control) => control.disabled),
      };
    })()`);
    assert.ok(during.boxes > 0);
    assert.equal(during.allDisabled, true);
    assert.equal(during.buttonsDisabled, true);
    assert.equal(during.ariaBusy, 'true');
    // Replacing a row from a detail fetch during the bulk run keeps the
    // replacement checkbox checked and disabled.
    await evaluate(`document.querySelector('#main [data-ticket-list] a[data-open="${t2}"]').click()`);
    await until(`!document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail').innerText.includes('一括その2') &&
      !!document.querySelector('[data-row-id="${t2}"] [data-bulk-check]')`);
    const replacedBox = await evaluate(`(() => {
      const box = document.querySelector('[data-row-id="${t2}"] [data-bulk-check]');
      return { checked: box.checked, disabled: box.disabled };
    })()`);
    assert.deepEqual(replacedBox, { checked: true, disabled: true });
    await evaluate(`window.__releaseBulk()`);
    await until(`document.querySelector('[data-bulk-result]')?.innerText.includes('2 件を更新しました')`);
    await evaluate(`window.fetch = window.__realFetch`);
    assert.equal((await ticketRow(t1)).assignee_id, 'agent');
    assert.equal((await ticketRow(t2)).assignee_id, 'agent');
    assert.equal(await evaluate(`document.querySelector('[data-bulk-bar]').hidden`), true);
    assert.equal(await evaluate(`document.querySelectorAll('[data-bulk-check]:checked').length`), 0);
    await until(`document.querySelector('#item-detail').innerText.includes('青木 直樹')`);
    await until(`Number(document.querySelector('#main [data-view-count="mine"]').textContent) === ${countsBefore.mine + 2} &&
      Number(document.querySelector('#main [data-view-count="unassigned"]').textContent) === ${countsBefore.unassigned - 2}`);
    await click('#item-detail [data-action="close-detail"]');
    await until(`document.querySelector('#item-detail').hidden`);

    // Bulk status change (company intake incident state).
    await selectRows([t1, t2]);
    await set('[data-bulk-bar] [data-bulk-status]', 'waiting_user');
    await click('[data-action="bulk-status-apply"]');
    await until(`document.querySelector('[data-bulk-result]')?.innerText.includes('2 件を更新しました')`);
    assert.equal(await incidentState(t1), 'waiting_user');
    assert.equal(await incidentState(t2), 'waiting_user');
    assert.equal(await evaluate(`document.querySelector('[data-bulk-bar]').hidden`), true);

    // Bulk label add merges with labels already on the ticket.
    await selectRows([t1, t2]);
    await set('[data-bulk-bar] [data-bulk-label]', addLabel.id);
    await click('[data-action="bulk-label-add"]');
    await until(`document.querySelector('[data-bulk-result]')?.innerText.includes('2 件を更新しました')`);
    const labels1 = (await ok(await s.call('tickets/' + t1, admin))).ticket.labels.map((label) => label.id).sort();
    const labels2 = (await ok(await s.call('tickets/' + t2, admin))).ticket.labels.map((label) => label.id).sort();
    assert.deepEqual(labels1, [existingLabel.id, addLabel.id].sort());
    assert.deepEqual(labels2, [addLabel.id]);
    assert.equal(await evaluate(`document.querySelector('[data-bulk-bar]').hidden`), true);

    // Partial failure: assigned t2 resolves; unassigned t3 is refused (409).
    await selectRows([t2, t3]);
    await set('[data-bulk-bar] [data-bulk-status]', 'resolved');
    await click('[data-action="bulk-status-apply"]');
    await until(`document.querySelector('[data-bulk-result]')?.innerText.includes('1 件成功') &&
      document.querySelector('[data-bulk-result]')?.innerText.includes('1 件失敗')`);
    const summary = await evaluate(`document.querySelector('[data-bulk-result]').innerText`);
    assert.match(summary, /1 件成功・1 件失敗/);
    assert.match(summary, /INC-\d{4}/);
    assert.match(summary, /担当者/);
    assert.equal((await ticketRow(t2)).status, 'resolved');
    assert.equal((await ticketRow(t3)).status, 'open');
    await until(`!!document.querySelector('[data-bulk-check="${t3}"]') &&
      document.querySelector('[data-bulk-check="${t3}"]').checked`);
    assert.equal(await evaluate(`document.querySelectorAll('[data-bulk-check]:checked').length`), 1);
    assert.match(await evaluate(`document.querySelector('[data-bulk-count]').innerText`), /1 件選択中/);

    // J/K stepping still opens a row through the existing data-open link.
    await evaluate(`document.activeElement?.blur(); document.body.focus();`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'j', code: 'KeyJ' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'j', code: 'KeyJ' });
    await until(`location.hash.includes('id=') && !document.querySelector('#item-detail').hidden`);

    // A view/filter change clears the selection.
    await cdp.send('Page.navigate', { url: `${s.origin}/?as=agent#tickets` });
    await until(`location.search==='?as=agent' && !!document.querySelector('[data-ticket-list]') &&
      document.querySelector('[data-bulk-bar]').hidden`);

    // Navigating during item #1 aborts the captured signal and stops all
    // remaining items from being sent on the new route's signal.
    await evaluate(`location.hash = '#tickets?queue=group&due=any&groupId=helpdesk'`);
    await until(`!!document.querySelector('[data-bulk-check="${t4}"]') &&
      !!document.querySelector('[data-bulk-check="${t5}"]')`);
    await evaluate(`(() => {
      window.__acceptCalls = [];
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        if (String(url).includes('/accept')) {
          window.__acceptCalls.push(String(url));
          if (window.__acceptCalls.length === 1) {
            await new Promise((resolve) => setTimeout(resolve, 300));
          }
        }
        return real(url, init);
      };
    })()`);
    await selectRows([t4, t5]);
    await click('[data-action="bulk-accept"]');
    await until(`window.__acceptCalls.length === 1`);
    await evaluate(`location.hash = '#home'`);
    await until(`location.hash === '#home' && !document.querySelector('#main').hasAttribute('aria-busy')`);
    await sleep(500);
    const abortedCalls = await evaluate(`window.__acceptCalls`);
    assert.equal(abortedCalls.length, 1);
    assert.ok(abortedCalls[0].includes(t4));
    assert.equal((await ticketRow(t5)).assignee_id, null);
    assert.doesNotMatch(await evaluate(`document.querySelector('#toast').textContent`), /更新しました/);

    // Resolved ticket detail shows the resolution completion and omits an
    // active overdue first-response badge when no first response exists.
    await cdp.send('Page.navigate', { url: `${s.origin}/?as=agent#ticket/${t2}` });
    await until(`location.search==='?as=agent' && !!document.querySelector('[data-ticket-deadlines] .deadline-item')`);
    const detailDeadlines = await evaluate(`document.querySelector('[data-ticket-deadlines]').innerText`);
    assert.match(detailDeadlines, /解決/);
    assert.doesNotMatch(detailDeadlines, /初回応答/);
    assert.equal(await evaluate(`!!document.querySelector('[data-ticket-deadlines] [data-due="overdue"]')`), false);
  });
});

test('Chrome: bulk controls stay locked while a multi-page detail revalidation hides pages', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const ids = [];
  const statements = [];
  for (let index = 0; index < 105; index += 1) {
    const id = `c9300000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    ids.push(id);
    statements.push(s.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'requester', `再検証ページ ${index}`, '複数ページ詳細再検証の試験です。', 'network', 2, 2,
      'open', 'helpdesk', null, '', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', null, 'incident',
    ));
  }
  await s.db.batch(statements);
  const pageB = ids[104];

  await browser(t, async ({ cdp, evaluate, until }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', {
      url: `${s.origin}/?as=agent#tickets?queue=group&due=any&groupId=helpdesk`,
    });
    await until(`location.search==='?as=agent' && !!document.querySelector('[data-ticket-list]') &&
      !!document.querySelector('#main [data-action="ticket-load-more"]')`);
    await evaluate(`document.querySelector('#main [data-action="ticket-load-more"]').click()`);
    await until(`!!document.querySelector('[data-bulk-check="${pageB}"]') &&
      document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100`);
    const firstId = await evaluate(`document.querySelector('#main [data-ticket-list] [data-bulk-check]').dataset.bulkCheck`);
    await evaluate(`document.querySelector('[data-bulk-check="${firstId}"]').click()`);
    await evaluate(`document.querySelector('[data-bulk-check="${pageB}"]').click()`);
    await until(`document.querySelector('[data-bulk-count]').innerText.includes('2 件選択中')`);
    await evaluate(`(() => {
      window.__revalidationGateUsed = false;
      window.__acceptCalls = [];
      window.__revalidationGate = new Promise((resolve) => { window.__releaseRevalidationGate = resolve; });
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        const text = String(url);
        if (text.includes('/accept')) window.__acceptCalls.push(text);
        if (!window.__revalidationGateUsed
          && (text.includes('/api/v1/tickets?') || text.endsWith('/api/v1/tickets'))) {
          window.__revalidationGateUsed = true;
          await window.__revalidationGate;
        }
        return real(url, init);
      };
    })()`);
    await evaluate(`document.querySelector('#main [data-ticket-list] a[data-open="${firstId}"]').click()`);
    await until(`window.__revalidationGateUsed === true`);
    const during = await evaluate(`(() => {
      const bar = document.querySelector('#main [data-bulk-bar]');
      const boxes = [...document.querySelectorAll('#main [data-bulk-check], #main [data-bulk-all]')];
      return {
        pageBHidden: !document.querySelector('[data-bulk-check="${pageB}"]'),
        count: document.querySelector('[data-bulk-count]').innerText,
        barHidden: bar.hidden,
        controlsDisabled: [...bar.querySelectorAll('select, button')].every((control) => control.disabled),
        boxes: boxes.length,
        boxesDisabled: boxes.length > 8 && boxes.every((box) => box.disabled),
      };
    })()`);
    assert.equal(during.pageBHidden, true);
    assert.match(during.count, /2 件選択中/);
    assert.equal(during.barHidden, false);
    assert.equal(during.controlsDisabled, true);
    assert.equal(during.boxesDisabled, true);
    await evaluate(`document.querySelector('#main [data-action="bulk-accept"]').click()`);
    await evaluate(`window.__releaseRevalidationGate()`);
    await until(`!document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail').innerText.includes('再検証ページ')`);
    await until(`!!document.querySelector('[data-bulk-check="${pageB}"]') &&
      document.querySelector('[data-bulk-check="${pageB}"]').checked &&
      document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100 &&
      [...document.querySelectorAll('#main [data-bulk-check], #main [data-bulk-all]')].every((box) => !box.disabled)`);
    const after = await evaluate(`({
      count: document.querySelector('[data-bulk-count]').innerText,
      acceptCalls: window.__acceptCalls.length,
      buttonsEnabled: [...document.querySelectorAll('#main [data-bulk-bar] select, #main [data-bulk-bar] button')]
        .every((control) => !control.disabled),
    })`);
    assert.match(after.count, /2 件選択中/);
    assert.equal(after.acceptCalls, 0);
    assert.equal(after.buttonsEnabled, true);
  });
});

test('Chrome: opening a row during post-bulk reload keeps the reload and drops succeeded selection early', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const requester = await s.login('requester');
  const makeTicket = async (title) => (await ok(await s.call('tickets', requester, {
    title, description: '再読込詳細の試験です。', topic: 'network', impact: 2, urgency: 2, intakeVersion: '1',
  }))).ticket.id;
  const t1 = await makeTicket('再読込その1');
  const t2 = await makeTicket('再読込その2');
  const now = new Date().toISOString();
  await browser(t, async ({ cdp, evaluate, until }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', { url: `${s.origin}/?as=agent#home` });
    await until(`location.search==='?as=agent' && !!document.querySelector('#nav a')`);
    await evaluate(`(() => {
      window.__bulkStarted = false;
      window.__listGateUsed = false;
      window.__acceptCalls = [];
      window.__viewsCalls = 0;
      window.__listGate = new Promise((resolve) => { window.__releaseListGate = resolve; });
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        const text = String(url);
        if (text.includes('/accept')) {
          window.__acceptCalls.push(text);
          window.__bulkStarted = true;
        }
        if (text.includes('/api/v1/tickets/views')) window.__viewsCalls += 1;
        if (window.__bulkStarted && !window.__listGateUsed
          && (text.includes('/api/v1/tickets?') || text.endsWith('/api/v1/tickets'))) {
          window.__listGateUsed = true;
          await window.__listGate;
        }
        return real(url, init);
      };
    })()`);
    await evaluate(`location.hash = '#tickets?queue=group&due=any&groupId=helpdesk'`);
    await until(`!!document.querySelector('[data-bulk-check="${t1}"]') &&
      !!document.querySelector('[data-bulk-check="${t2}"]')`);
    await until(`document.querySelector('#main [data-view-count="mine"]')?.textContent.trim() !== ''`);
    const countsBefore = await evaluate(`({
      mine: Number(document.querySelector('#main [data-view-count="mine"]').textContent),
      unassigned: Number(document.querySelector('#main [data-view-count="unassigned"]').textContent),
    })`);
    // Resolve t1 externally after the list loaded so its bulk accept fails
    // while t2 succeeds.
    await s.db.prepare(`UPDATE tickets SET status = 'resolved', resolved_at = ?, updated_at = ? WHERE id = ?`)
      .bind(now, now, t1).run();
    await evaluate(`document.querySelector('[data-bulk-check="${t1}"]').click()`);
    await evaluate(`document.querySelector('[data-bulk-check="${t2}"]').click()`);
    await evaluate(`document.querySelector('[data-action="bulk-accept"]').click()`);
    await until(`window.__listGateUsed === true`);
    const during = await evaluate(`(() => {
      const bar = document.querySelector('#main [data-bulk-bar]');
      return {
        count: document.querySelector('[data-bulk-count]').innerText,
        first: document.querySelector('[data-bulk-check="${t1}"]')?.checked,
        second: document.querySelector('[data-bulk-check="${t2}"]')?.checked,
        controlsDisabled: [...bar.querySelectorAll('select, button')].every((control) => control.disabled),
        acceptCalls: window.__acceptCalls.length,
      };
    })()`);
    assert.match(during.count, /1 件選択中/);
    assert.equal(during.first, true);
    assert.equal(during.second, false);
    assert.equal(during.controlsDisabled, true);
    assert.equal(during.acceptCalls, 2);
    // Opening the succeeded row while the post-bulk reload is in flight must
    // not abort that reload through clearListRefresh().
    await evaluate(`document.querySelector('#main [data-ticket-list] a[data-open="${t2}"]').click()`);
    await until(`!document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail').innerText.includes('再読込その2')`);
    await evaluate(`window.__releaseListGate()`);
    await until(`document.querySelector('[data-bulk-result]')?.innerText.includes('1 件成功') &&
      document.querySelector('[data-bulk-result]')?.innerText.includes('1 件失敗')`);
    await evaluate(`window.fetch = window.__realFetch`);
    assert.equal(await evaluate(`window.__acceptCalls.length`), 2);
    assert.ok(await evaluate(`window.__viewsCalls`) >= 2);
    // t1 leaves the active queue once resolved and t2 leaves unassigned once
    // accepted, while only t2 joins the agent's assigned count.
    await until(`Number(document.querySelector('#main [data-view-count="mine"]').textContent) === ${countsBefore.mine + 1} &&
      Number(document.querySelector('#main [data-view-count="unassigned"]').textContent) === ${countsBefore.unassigned - 2}`);
    assert.equal(await evaluate(`!!document.querySelector('[data-bulk-check="${t1}"]')`), false);
    assert.equal(await evaluate(`!!document.querySelector('[data-bulk-check="${t2}"]')`), true);
    assert.equal(await evaluate(`document.querySelector('[data-bulk-bar]').hidden`), true);
    assert.equal(await evaluate(`document.querySelectorAll('[data-bulk-check]:checked').length`), 0);
    assert.equal(await evaluate(`!document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail').innerText.includes('再読込その2')`), true);
    assert.equal((await s.db.prepare('SELECT assignee_id FROM tickets WHERE id = ?').bind(t2).first()).assignee_id, 'agent');
  });
});

test('Chrome: closing the detail pane during expanded-page revalidation restores the list and bulk selection', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const ids = [];
  const statements = [];
  for (let index = 0; index < 105; index += 1) {
    const id = `c9400000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    ids.push(id);
    statements.push(s.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'requester', `閉じる再検証 ${index}`, '詳細を閉じた後の一覧再検証試験です。', 'network', 2, 2,
      'open', 'helpdesk', null, '', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', null, 'incident',
    ));
  }
  await s.db.batch(statements);
  const pageB = ids[104];

  await browser(t, async ({ cdp, evaluate, until }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', {
      url: `${s.origin}/?as=agent#tickets?queue=group&due=any&groupId=helpdesk`,
    });
    await until(`location.search==='?as=agent' && !!document.querySelector('[data-ticket-list]') &&
      !!document.querySelector('#main [data-action="ticket-load-more"]')`);
    await evaluate(`document.querySelector('#main [data-action="ticket-load-more"]').click()`);
    await until(`!!document.querySelector('[data-bulk-check="${pageB}"]') &&
      document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100`);
    const firstId = await evaluate(`document.querySelector('#main [data-ticket-list] [data-bulk-check]').dataset.bulkCheck`);
    await evaluate(`document.querySelector('[data-bulk-check="${firstId}"]').click()`);
    await evaluate(`document.querySelector('[data-bulk-check="${pageB}"]').click()`);
    await until(`document.querySelector('[data-bulk-count]').innerText.includes('2 件選択中')`);
    await evaluate(`(() => {
      window.__revalidationGateUsed = false;
      window.__acceptCalls = [];
      window.__revalidationGate = new Promise((resolve) => { window.__releaseRevalidationGate = resolve; });
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        const text = String(url);
        if (text.includes('/accept')) window.__acceptCalls.push(text);
        if (!window.__revalidationGateUsed
          && (text.includes('/api/v1/tickets?') || text.endsWith('/api/v1/tickets'))) {
          window.__revalidationGateUsed = true;
          await window.__revalidationGate;
        }
        return real(url, init);
      };
    })()`);
    await evaluate(`document.querySelector('#main [data-ticket-list] a[data-open="${firstId}"]').click()`);
    await until(`window.__revalidationGateUsed === true &&
      !!document.querySelector('#item-detail') && !document.querySelector('#item-detail').hidden`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    await until(`document.querySelector('#item-detail').hidden === true &&
      !location.hash.includes('id=')`);
    // The detail pane is closed, but its expanded-page list revalidation must
    // still be in flight with the list locked until it finishes.
    const during = await evaluate(`(() => {
      const host = document.querySelector('#main [data-ticket-list]');
      const bar = document.querySelector('#main [data-bulk-bar]');
      return {
        pageBHidden: !document.querySelector('[data-bulk-check="${pageB}"]'),
        busy: host.getAttribute('aria-busy'),
        controlsDisabled: [...bar.querySelectorAll('select, button')].every((control) => control.disabled),
      };
    })()`);
    assert.equal(during.pageBHidden, true);
    assert.equal(during.busy, 'true');
    assert.equal(during.controlsDisabled, true);
    await evaluate(`window.__releaseRevalidationGate()`);
    await until(`!!document.querySelector('[data-bulk-check="${pageB}"]') &&
      document.querySelector('[data-bulk-check="${pageB}"]').checked &&
      !!document.querySelector('[data-bulk-check="${firstId}"]') &&
      document.querySelector('[data-bulk-check="${firstId}"]').checked &&
      document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100 &&
      !document.querySelector('#main [data-ticket-list]').hasAttribute('aria-busy') &&
      document.querySelector('#item-detail').hidden &&
      [...document.querySelectorAll('#main [data-bulk-check], #main [data-bulk-all]')].every((box) => !box.disabled)`);
    const restored = await evaluate(`({
      count: document.querySelector('[data-bulk-count]').innerText,
      detailHidden: document.querySelector('#item-detail').hidden,
      buttonsEnabled: [...document.querySelectorAll('#main [data-bulk-bar] select, #main [data-bulk-bar] button')]
        .every((control) => !control.disabled),
    })`);
    assert.match(restored.count, /2 件選択中/);
    assert.equal(restored.detailHidden, true);
    assert.equal(restored.buttonsEnabled, true);
    const closedRow = await evaluate(`(() => {
      const row = document.querySelector('#main [data-row-id="${firstId}"]');
      const link = row?.querySelector('[data-open="${firstId}"]');
      return {
        selected: Boolean(row?.classList.contains('selected')),
        expanded: link?.getAttribute('aria-expanded'),
      };
    })()`);
    assert.deepEqual(closedRow, { selected: false, expanded: 'false' });
    await evaluate(`document.querySelector('#main [data-action="bulk-accept"]').click()`);
    await until(`document.querySelector('[data-bulk-result]')?.innerText.includes('2 件を更新しました')`);
    const calls = await evaluate(`window.__acceptCalls`);
    assert.equal(calls.length, 2);
    assert.ok(calls.some((url) => url.includes(firstId)));
    assert.ok(calls.some((url) => url.includes(pageB)));
    assert.equal((await s.db.prepare('SELECT assignee_id FROM tickets WHERE id = ?').bind(firstId).first()).assignee_id, 'agent');
    assert.equal((await s.db.prepare('SELECT assignee_id FROM tickets WHERE id = ?').bind(pageB).first()).assignee_id, 'agent');
  });
});

test('Chrome: overlapping detail revalidations keep the newer list when the older fails', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const ids = [];
  const statements = [];
  for (let index = 0; index < 105; index += 1) {
    const id = `c9500000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    ids.push(id);
    statements.push(s.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'requester', `重複再検証 ${index}`, '重なった一覧再検証の試験です。', 'network', 2, 2,
      'open', 'helpdesk', null, '', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', null, 'incident',
    ));
  }
  await s.db.batch(statements);
  const pageB = ids[104];

  await browser(t, async ({ cdp, evaluate, until }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', {
      url: `${s.origin}/?as=agent#tickets?queue=group&due=any&groupId=helpdesk`,
    });
    await until(`location.search==='?as=agent' && !!document.querySelector('[data-ticket-list]') &&
      !!document.querySelector('#main [data-action="ticket-load-more"]')`);
    await evaluate(`document.querySelector('#main [data-action="ticket-load-more"]').click()`);
    await until(`!!document.querySelector('[data-bulk-check="${pageB}"]') &&
      document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100`);
    const rowIds = await evaluate(`[...document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]')]
      .map((box) => box.dataset.bulkCheck)`);
    const firstId = rowIds[0];
    const secondId = rowIds[1];
    await evaluate(`document.querySelector('[data-bulk-check="${firstId}"]').click()`);
    await evaluate(`document.querySelector('[data-bulk-check="${pageB}"]').click()`);
    await until(`document.querySelector('[data-bulk-count]').innerText.includes('2 件選択中')`);
    await evaluate(`(() => {
      window.__listRequests = 0;
      window.__oldRevalidationStarted = false;
      window.__oldRevalidationReturned = false;
      window.__oldRevalidationSignal = null;
      window.__newRevalidationStarted = false;
      window.__oldRevalidationGate = new Promise((resolve) => { window.__releaseOldRevalidation = resolve; });
      window.__newRevalidationGate = new Promise((resolve) => { window.__releaseNewRevalidation = resolve; });
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        const text = String(url);
        if (text.includes('/api/v1/tickets?') || text.endsWith('/api/v1/tickets')) {
          window.__listRequests += 1;
          if (window.__listRequests === 1) {
            window.__oldRevalidationStarted = true;
            window.__oldRevalidationSignal = init?.signal ?? null;
            await window.__oldRevalidationGate;
            window.__oldRevalidationReturned = true;
            return new Response(JSON.stringify({ message: 'old revalidation failed' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          if (window.__listRequests === 2) {
            window.__newRevalidationStarted = true;
            await window.__newRevalidationGate;
          }
        }
        return real(url, init);
      };
    })()`);
    // Open and close the first row while its expanded-page revalidation is
    // still in flight.
    await evaluate(`document.querySelector('#main [data-ticket-list] a[data-open="${firstId}"]').click()`);
    await until(`window.__oldRevalidationStarted === true &&
      !!document.querySelector('#item-detail') && !document.querySelector('#item-detail').hidden`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    await until(`document.querySelector('#item-detail').hidden === true`);
    // Open and immediately close a second row; this newer revalidation must
    // abort the older fetch and supersede its generation.
    await evaluate(`document.querySelector('#main [data-ticket-list] a[data-open="${secondId}"]').click()`);
    await until(`window.__newRevalidationStarted === true &&
      window.__oldRevalidationSignal?.aborted === true`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    await until(`document.querySelector('#item-detail').hidden === true &&
      !location.hash.includes('id=')`);

    // Let the newer revalidation finish first. It must restore page 2 and
    // preserve the bulk selections without restoring a closed row as selected.
    await evaluate(`window.__releaseNewRevalidation()`);
    await until(`!!document.querySelector('[data-bulk-check="${pageB}"]') &&
      document.querySelector('[data-bulk-check="${pageB}"]').checked &&
      !!document.querySelector('[data-bulk-check="${firstId}"]') &&
      document.querySelector('[data-bulk-check="${firstId}"]').checked &&
      document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100 &&
      !document.querySelector('#main [data-ticket-list]').hasAttribute('aria-busy') &&
      document.querySelector('#item-detail').hidden`);
    const newer = await evaluate(`(() => {
      const row = document.querySelector('#main [data-row-id="${secondId}"]');
      const link = row?.querySelector('[data-open="${secondId}"]');
      return {
        oldReturned: window.__oldRevalidationReturned,
        count: document.querySelector('[data-bulk-count]').innerText,
        selected: Boolean(row?.classList.contains('selected')),
        expanded: link?.getAttribute('aria-expanded'),
      };
    })()`);
    assert.equal(newer.oldReturned, false);
    assert.match(newer.count, /2 件選択中/);
    assert.equal(newer.selected, false);
    assert.equal(newer.expanded, 'false');

    // The older fetch now returns 503. Because its generation is stale it must
    // not call listUnavailable or wipe the newer rows and selections.
    await evaluate(`window.__releaseOldRevalidation()`);
    await until(`window.__oldRevalidationReturned === true &&
      [...document.querySelectorAll('#main [data-bulk-check], #main [data-bulk-all]')].every((box) => !box.disabled)`);
    const finalState = await evaluate(`(() => {
      const host = document.querySelector('#main [data-ticket-list]');
      const bar = document.querySelector('#main [data-bulk-bar]');
      const row = document.querySelector('#main [data-row-id="${secondId}"]');
      const link = row?.querySelector('[data-open="${secondId}"]');
      return {
        error: host.innerText.includes('チケット一覧を確認できませんでした。'),
        pageB: !!document.querySelector('[data-bulk-check="${pageB}"]'),
        pageBChecked: document.querySelector('[data-bulk-check="${pageB}"]')?.checked,
        firstChecked: document.querySelector('[data-bulk-check="${firstId}"]')?.checked,
        boxes: document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length,
        count: document.querySelector('[data-bulk-count]').innerText,
        busy: host.hasAttribute('aria-busy'),
        boxesEnabled: [...document.querySelectorAll('#main [data-bulk-check], #main [data-bulk-all]')]
          .every((box) => !box.disabled),
        buttonsEnabled: [...bar.querySelectorAll('select, button')].every((control) => !control.disabled),
        detailHidden: document.querySelector('#item-detail').hidden,
        closedSelected: Boolean(row?.classList.contains('selected')),
        closedExpanded: link?.getAttribute('aria-expanded'),
      };
    })()`);
    assert.equal(finalState.error, false);
    assert.equal(finalState.pageB, true);
    assert.equal(finalState.pageBChecked, true);
    assert.equal(finalState.firstChecked, true);
    assert.ok(finalState.boxes > 100);
    assert.match(finalState.count, /2 件選択中/);
    assert.equal(finalState.busy, false);
    assert.equal(finalState.boxesEnabled, true);
    assert.equal(finalState.buttonsEnabled, true);
    assert.equal(finalState.detailHidden, true);
    assert.equal(finalState.closedSelected, false);
    assert.equal(finalState.closedExpanded, 'false');
  });
});

test('Chrome: TTL-expired detail revalidation still supersedes an older pending one', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const ids = [];
  const statements = [];
  for (let index = 0; index < 105; index += 1) {
    const id = `c9600000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    ids.push(id);
    statements.push(s.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'requester', `TTL再検証 ${index}`, 'TTL境界の一覧再検証試験です。', 'network', 2, 2,
      'open', 'helpdesk', null, '', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', null, 'incident',
    ));
  }
  await s.db.batch(statements);
  const pageB = ids[104];

  await browser(t, async ({ cdp, evaluate, until }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', {
      url: `${s.origin}/?as=agent#tickets?queue=group&due=any&groupId=helpdesk`,
    });
    await until(`location.search==='?as=agent' && !!document.querySelector('[data-ticket-list]') &&
      !!document.querySelector('#main [data-action="ticket-load-more"]')`);
    await evaluate(`document.querySelector('#main [data-action="ticket-load-more"]').click()`);
    await until(`!!document.querySelector('[data-bulk-check="${pageB}"]') &&
      document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100`);
    const rowIds = await evaluate(`[...document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]')]
      .map((box) => box.dataset.bulkCheck)`);
    const firstId = rowIds[0];
    const secondId = rowIds[1];
    const secondTitle = await evaluate(
      `document.querySelector('#main [data-row-id="${secondId}"] .ticket-subject strong').innerText`);
    await evaluate(`document.querySelector('[data-bulk-check="${firstId}"]').click()`);
    await evaluate(`document.querySelector('[data-bulk-check="${pageB}"]').click()`);
    await until(`document.querySelector('[data-bulk-count]').innerText.includes('2 件選択中')`);
    await evaluate(`(() => {
      window.__listRequests = 0;
      window.__oldStarted = false;
      window.__oldReturned = false;
      window.__oldSignal = null;
      window.__oldGate = new Promise((resolve) => { window.__releaseOldGate = resolve; });
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        const text = String(url);
        if (text.includes('/api/v1/tickets?') || text.endsWith('/api/v1/tickets')) {
          window.__listRequests += 1;
          if (!window.__oldStarted) {
            window.__oldStarted = true;
            window.__oldSignal = init?.signal ?? null;
            await window.__oldGate;
            window.__oldReturned = true;
            return new Response(JSON.stringify({ message: 'old TTL revalidation failed' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            });
          }
        }
        return real(url, init);
      };
    })()`);
    // Open and close A while the list cache is still valid.
    await evaluate(`document.querySelector('#main [data-ticket-list] a[data-open="${firstId}"]').click()`);
    await until(`window.__oldStarted === true &&
      !!document.querySelector('#item-detail') && !document.querySelector('#item-detail').hidden`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    await until(`document.querySelector('#item-detail').hidden === true`);
    // Expire the list cache TTL before opening B; the persisted displayed page
    // count must still make B own the revalidation and abort A.
    await evaluate(`window.__realDateNow = Date.now; Date.now = () => window.__realDateNow() + 6 * 60 * 1000`);
    await evaluate(`document.querySelector('#main [data-ticket-list] a[data-open="${secondId}"]').click()`);
    await until(`window.__oldSignal?.aborted === true &&
      !document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail').innerText.includes(${JSON.stringify(secondTitle)}) &&
      !!document.querySelector('[data-bulk-check="${pageB}"]') &&
      document.querySelector('[data-bulk-check="${pageB}"]').checked &&
      document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100 &&
      !document.querySelector('#main [data-ticket-list]').hasAttribute('aria-busy')`);
    await evaluate(`Date.now = window.__realDateNow`);
    const beforeOld = await evaluate(`({
      oldReturned: window.__oldReturned,
      listRequests: window.__listRequests,
    })`);
    assert.equal(beforeOld.oldReturned, false);
    assert.ok(beforeOld.listRequests >= 3);

    // A's late 503 arrives after B has restored the full list; it must be
    // ignored instead of wiping rows or selections.
    await evaluate(`window.__releaseOldGate()`);
    await until(`window.__oldReturned === true &&
      !document.querySelector('#main [data-ticket-list]').hasAttribute('aria-busy') &&
      [...document.querySelectorAll('#main [data-bulk-check], #main [data-bulk-all]')].every((box) => !box.disabled) &&
      [...document.querySelectorAll('#main [data-bulk-bar] select, #main [data-bulk-bar] button')]
        .every((control) => !control.disabled)`);
    const finalState = await evaluate(`(() => {
      const host = document.querySelector('#main [data-ticket-list]');
      return {
        error: host.innerText.includes('チケット一覧を確認できませんでした。'),
        pageB: !!document.querySelector('[data-bulk-check="${pageB}"]'),
        pageBChecked: document.querySelector('[data-bulk-check="${pageB}"]')?.checked,
        firstChecked: document.querySelector('[data-bulk-check="${firstId}"]')?.checked,
        boxes: document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length,
        count: document.querySelector('[data-bulk-count]').innerText,
        busy: host.hasAttribute('aria-busy'),
        detailVisible: !document.querySelector('#item-detail').hidden &&
          document.querySelector('#item-detail').innerText.includes(${JSON.stringify(secondTitle)}),
      };
    })()`);
    assert.equal(finalState.error, false);
    assert.equal(finalState.pageB, true);
    assert.equal(finalState.pageBChecked, true);
    assert.equal(finalState.firstChecked, true);
    assert.ok(finalState.boxes > 100);
    assert.match(finalState.count, /2 件選択中/);
    assert.equal(finalState.busy, false);
    assert.equal(finalState.detailVisible, true);
  });
});

test('Chrome: older revalidation finishing first keeps aria-busy and lock until the newer succeeds', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const ids = [];
  const statements = [];
  for (let index = 0; index < 105; index += 1) {
    const id = `c9700000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    ids.push(id);
    statements.push(s.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'requester', `順序再検証 ${index}`, '古い再検証が先に失敗する試験です。', 'network', 2, 2,
      'open', 'helpdesk', null, '', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', null, 'incident',
    ));
  }
  await s.db.batch(statements);
  const pageB = ids[104];

  await browser(t, async ({ cdp, evaluate, until }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', {
      url: `${s.origin}/?as=agent#tickets?queue=group&due=any&groupId=helpdesk`,
    });
    await until(`location.search==='?as=agent' && !!document.querySelector('[data-ticket-list]') &&
      !!document.querySelector('#main [data-action="ticket-load-more"]')`);
    await evaluate(`document.querySelector('#main [data-action="ticket-load-more"]').click()`);
    await until(`!!document.querySelector('[data-bulk-check="${pageB}"]') &&
      document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100`);
    const rowIds = await evaluate(`[...document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]')]
      .map((box) => box.dataset.bulkCheck)`);
    const firstId = rowIds[0];
    const secondId = rowIds[1];
    await evaluate(`document.querySelector('[data-bulk-check="${firstId}"]').click()`);
    await evaluate(`document.querySelector('[data-bulk-check="${pageB}"]').click()`);
    await until(`document.querySelector('[data-bulk-count]').innerText.includes('2 件選択中')`);
    await evaluate(`(() => {
      window.__listRequests = 0;
      window.__oldStarted = false;
      window.__oldReturned = false;
      window.__oldSignal = null;
      window.__newStarted = false;
      window.__newReturned = false;
      window.__oldGate = new Promise((resolve) => { window.__releaseOldGate = resolve; });
      window.__newGate = new Promise((resolve) => { window.__releaseNewGate = resolve; });
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        const text = String(url);
        if (text.includes('/api/v1/tickets?') || text.endsWith('/api/v1/tickets')) {
          window.__listRequests += 1;
          if (window.__listRequests === 1) {
            window.__oldStarted = true;
            window.__oldSignal = init?.signal ?? null;
            await window.__oldGate;
            window.__oldReturned = true;
            return new Response(JSON.stringify({ message: 'old revalidation failed first' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          if (window.__listRequests === 2) {
            window.__newStarted = true;
            await window.__newGate;
            window.__newReturned = true;
          }
        }
        return real(url, init);
      };
    })()`);
    await evaluate(`document.querySelector('#main [data-ticket-list] a[data-open="${firstId}"]').click()`);
    await until(`window.__oldStarted === true &&
      !!document.querySelector('#item-detail') && !document.querySelector('#item-detail').hidden`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    await until(`document.querySelector('#item-detail').hidden === true`);
    await evaluate(`document.querySelector('#main [data-ticket-list] a[data-open="${secondId}"]').click()`);
    await until(`window.__newStarted === true &&
      window.__oldSignal?.aborted === true`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' });
    await until(`document.querySelector('#item-detail').hidden === true &&
      !location.hash.includes('id=')`);

    // Fail the older revalidation while the newer one is still in flight.
    await evaluate(`window.__releaseOldGate()`);
    await sleep(300);
    const during = await evaluate(`(() => {
      const host = document.querySelector('#main [data-ticket-list]');
      const bar = document.querySelector('#main [data-bulk-bar]');
      return {
        oldReturned: window.__oldReturned,
        newReturned: window.__newReturned,
        busy: host.getAttribute('aria-busy'),
        error: host.innerText.includes('チケット一覧を確認できませんでした。'),
        pageBHidden: !document.querySelector('[data-bulk-check="${pageB}"]'),
        count: document.querySelector('[data-bulk-count]').innerText,
        controlsDisabled: [...bar.querySelectorAll('select, button')].every((control) => control.disabled),
      };
    })()`);
    assert.equal(during.oldReturned, true);
    assert.equal(during.newReturned, false);
    assert.equal(during.busy, 'true');
    assert.equal(during.error, false);
    assert.equal(during.pageBHidden, true);
    assert.match(during.count, /2 件選択中/);
    assert.equal(during.controlsDisabled, true);

    // Only when the newer revalidation succeeds may rows, aria-busy and bulk
    // controls be restored.
    await evaluate(`window.__releaseNewGate()`);
    await until(`!!document.querySelector('[data-bulk-check="${pageB}"]') &&
      document.querySelector('[data-bulk-check="${pageB}"]').checked &&
      !!document.querySelector('[data-bulk-check="${firstId}"]') &&
      document.querySelector('[data-bulk-check="${firstId}"]').checked &&
      document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100 &&
      !document.querySelector('#main [data-ticket-list]').hasAttribute('aria-busy') &&
      document.querySelector('#item-detail').hidden &&
      [...document.querySelectorAll('#main [data-bulk-check], #main [data-bulk-all]')].every((box) => !box.disabled)`);
    const finalState = await evaluate(`(() => {
      const host = document.querySelector('#main [data-ticket-list]');
      const bar = document.querySelector('#main [data-bulk-bar]');
      const row = document.querySelector('#main [data-row-id="${secondId}"]');
      const link = row?.querySelector('[data-open="${secondId}"]');
      return {
        newReturned: window.__newReturned,
        error: host.innerText.includes('チケット一覧を確認できませんでした。'),
        count: document.querySelector('[data-bulk-count]').innerText,
        busy: host.hasAttribute('aria-busy'),
        boxesEnabled: [...document.querySelectorAll('#main [data-bulk-check], #main [data-bulk-all]')]
          .every((box) => !box.disabled),
        buttonsEnabled: [...bar.querySelectorAll('select, button')].every((control) => !control.disabled),
        closedSelected: Boolean(row?.classList.contains('selected')),
        closedExpanded: link?.getAttribute('aria-expanded'),
      };
    })()`);
    assert.equal(finalState.newReturned, true);
    assert.equal(finalState.error, false);
    assert.match(finalState.count, /2 件選択中/);
    assert.equal(finalState.busy, false);
    assert.equal(finalState.boxesEnabled, true);
    assert.equal(finalState.buttonsEnabled, true);
    assert.equal(finalState.closedSelected, false);
    assert.equal(finalState.closedExpanded, 'false');
  });
});

test('Chrome: superseded post-bulk refresh keeps failed page-2 selection until new detail revalidation restores it', {
  timeout: 240_000, skip: chromeAvailable ? false : `Chrome not found at ${CHROME_BIN}`,
}, async (t) => {
  const s = await site(t, 'alpha', { intake: true, priorities });
  const ids = [];
  const statements = [];
  for (let index = 0; index < 105; index += 1) {
    const id = `c9800000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    ids.push(id);
    statements.push(s.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, 'requester', `一括再検証 ${index}`, '一括後の再検証が重なる試験です。', 'network', 2, 2,
      'open', 'helpdesk', null, '', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', null, 'incident',
    ));
  }
  await s.db.batch(statements);
  const pageB = ids[104];

  await browser(t, async ({ cdp, evaluate, until }) => {
    await cdp.send('Page.navigate', { url: s.origin });
    await until(`!!document.querySelector('[data-action="login"]')`);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({persona:'agent'})}).then(r=>r.status)`);
    await cdp.send('Page.navigate', {
      url: `${s.origin}/?as=agent#tickets?queue=group&due=any&groupId=helpdesk`,
    });
    await until(`location.search==='?as=agent' && !!document.querySelector('[data-ticket-list]') &&
      !!document.querySelector('#main [data-action="ticket-load-more"]')`);
    await evaluate(`document.querySelector('#main [data-action="ticket-load-more"]').click()`);
    await until(`!!document.querySelector('[data-bulk-check="${pageB}"]') &&
      document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100`);
    const rowIds = await evaluate(`[...document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]')]
      .map((box) => box.dataset.bulkCheck)`);
    const firstId = rowIds[0];
    const secondId = rowIds[1];
    const secondTitle = await evaluate(
      `document.querySelector('#main [data-row-id="${secondId}"] .ticket-subject strong').innerText`);
    await evaluate(`document.querySelector('[data-bulk-check="${firstId}"]').click()`);
    await evaluate(`document.querySelector('[data-bulk-check="${pageB}"]').click()`);
    await until(`document.querySelector('[data-bulk-count]').innerText.includes('2 件選択中')`);
    // Preassign page B so its bulk accept fails without removing it from the
    // active list: the failed page-2 row must stay selected through a refresh.
    await s.db.prepare(`UPDATE tickets SET assignee_id = 'agent' WHERE id = ?`).bind(pageB).run();
    await evaluate(`(() => {
      window.__listRequests = 0;
      window.__postBulkStarted = false;
      window.__postBulkReturned = false;
      window.__detailStarted = false;
      window.__detailGateReturned = false;
      window.__postBulkGate = new Promise((resolve) => { window.__releasePostBulkGate = resolve; });
      window.__detailGate = new Promise((resolve) => { window.__releaseDetailGate = resolve; });
      const real = window.fetch;
      window.__realFetch = real;
      window.fetch = async (url, init) => {
        const text = String(url);
        if (text.includes('/api/v1/tickets?') || text.endsWith('/api/v1/tickets')) {
          window.__listRequests += 1;
          if (window.__listRequests === 1) {
            window.__postBulkStarted = true;
            await window.__postBulkGate;
            window.__postBulkReturned = true;
            return new Response(JSON.stringify({ message: 'post-bulk refresh failed' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          if (window.__listRequests === 2) {
            window.__detailStarted = true;
            await window.__detailGate;
            window.__detailGateReturned = true;
          }
        }
        return real(url, init);
      };
    })()`);
    await evaluate(`document.querySelector('#main [data-action="bulk-accept"]').click()`);
    await until(`window.__postBulkStarted === true`);
    // Open another row while the post-bulk refresh is in flight; the newer
    // multi-page detail revalidation supersedes that refresh.
    await evaluate(`document.querySelector('#main [data-ticket-list] a[data-open="${secondId}"]').click()`);
    await until(`window.__detailStarted === true`);
    await evaluate(`window.__releasePostBulkGate()`);
    await until(`window.__postBulkReturned === true &&
      document.querySelector('[data-bulk-result]')?.innerText.includes('1 件成功') &&
      document.querySelector('[data-bulk-result]')?.innerText.includes('1 件失敗')`);
    const during = await evaluate(`(() => {
      const bar = document.querySelector('#main [data-bulk-bar]');
      return {
        detailGateReturned: window.__detailGateReturned,
        pageBHidden: !document.querySelector('[data-bulk-check="${pageB}"]'),
        count: document.querySelector('[data-bulk-count]').innerText,
        barHidden: bar.hidden,
        busy: document.querySelector('#main [data-ticket-list]').getAttribute('aria-busy'),
      };
    })()`);
    assert.equal(during.detailGateReturned, false);
    assert.equal(during.pageBHidden, true);
    assert.match(during.count, /1 件選択中/);
    assert.equal(during.barHidden, false);
    assert.equal(during.busy, 'true');

    // Let the newer detail revalidation finish and restore page 2.
    await evaluate(`window.__releaseDetailGate()`);
    await until(`!!document.querySelector('[data-bulk-check="${pageB}"]') &&
      document.querySelector('[data-bulk-check="${pageB}"]').checked &&
      !!document.querySelector('[data-bulk-check="${firstId}"]') &&
      !document.querySelector('[data-bulk-check="${firstId}"]').checked &&
      document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]').length > 100 &&
      !document.querySelector('#main [data-ticket-list]').hasAttribute('aria-busy') &&
      !document.querySelector('#item-detail').hidden &&
      document.querySelector('#item-detail').innerText.includes(${JSON.stringify(secondTitle)})`);
    const finalState = await evaluate(`(() => {
      const host = document.querySelector('#main [data-ticket-list]');
      const bar = document.querySelector('#main [data-bulk-bar]');
      return {
        error: host.innerText.includes('チケット一覧を確認できませんでした。'),
        count: document.querySelector('[data-bulk-count]').innerText,
        barHidden: bar.hidden,
        boxesEnabled: [...document.querySelectorAll('#main [data-bulk-check], #main [data-bulk-all]')]
          .every((box) => !box.disabled),
        buttonsEnabled: [...bar.querySelectorAll('select, button')].every((control) => !control.disabled),
        busy: host.hasAttribute('aria-busy'),
      };
    })()`);
    assert.equal(finalState.error, false);
    assert.match(finalState.count, /1 件選択中/);
    assert.equal(finalState.barHidden, false);
    assert.equal(finalState.boxesEnabled, true);
    assert.equal(finalState.buttonsEnabled, true);
    assert.equal(finalState.busy, false);
  });
});
