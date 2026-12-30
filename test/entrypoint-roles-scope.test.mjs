import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  createWorld, requestViaHttp, KEYS,
} from './entrypoint-roles.support.mjs';
import { EXPECTED, PEOPLE } from './entrypoint-roles.expected.mjs';
import { freshCorrectionFixture, freshTicket } from './entrypoint-roles.plans.mjs';

let world;
let fixtures;
let scopeEntries;

function scopeKey(entry) {
  return `${entry.method} ${entry.path}`;
}

async function getJson(person, path) {
  const response = await world.api(person, 'GET', '/api/v1/' + path);
  let data = null;
  try { data = JSON.parse(response.text); } catch { /* non-JSON */ }
  return { status: response.status, data, text: response.text };
}

function requireArray(value, label) {
  assert.ok(Array.isArray(value), `${label} must be an array`);
  return value;
}

function assertHasIds(ids, required, excluded, label) {
  for (const id of required) assert.ok(ids.includes(id), `${label}: missing visible ${id}`);
  for (const id of excluded) assert.ok(!ids.includes(id), `${label}: leaked invisible ${id}`);
}

before(async () => {
  // Load the endpoint table through the same helper used by the role tests.
  const { loadEntrypoints } = await import('./entrypoint-roles.support.mjs');
  const { ENTRYPOINTS } = await loadEntrypoints();
  scopeEntries = ENTRYPOINTS.filter((entry) => EXPECTED[scopeKey(entry)]?.scope);
  assert.equal(scopeEntries.length, 24, 'scope table covers every scoped entry');

  world = await createWorld();
  const db = world.companyApp.db;
  const now = new Date().toISOString();

  const otherTicketResponse = await world.api('other', 'POST', '/api/v1/tickets', {
    body: {
      title: 'SCOPE-OTHER-TICKET', description: 'scope sentinel other',
      topic: 'network', impact: 2, urgency: 2, intakeVersion: '1',
    },
  });
  assert.equal(otherTicketResponse.status, 201, `other ticket: ${otherTicketResponse.text}`);
  const otherTicketId = JSON.parse(otherTicketResponse.text).targetId;

  const otherRequestResponse = await world.api('other', 'POST', '/api/v1/requests', {
    body: {
      itemId: 'pc-loan', revision: 1,
      answers: {
        model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社',
        reason: 'SCOPE-OTHER-REQUEST',
      },
    },
  });
  assert.equal(otherRequestResponse.status, 201, `other request: ${otherRequestResponse.text}`);
  const otherRequestId = JSON.parse(otherRequestResponse.text).targetId;

  // Another approver owns this request, so the real approver must not see it.
  const savedManager = (await db.prepare("SELECT manager_id FROM users WHERE id = 'other'").first()).manager_id;
  await db.prepare("UPDATE users SET manager_id = 'platform-agent' WHERE id = 'other'").run();
  let otherApproverRequestId;
  try {
    const response = await world.api('other', 'POST', '/api/v1/requests', {
      body: {
        itemId: 'pc-loan', revision: 1,
        answers: {
          model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社',
          reason: 'SCOPE-OTHER-APPROVER-REQUEST',
        },
      },
    });
    assert.equal(response.status, 201, `other approver request: ${response.text}`);
    otherApproverRequestId = JSON.parse(response.text).targetId;
  } finally {
    await db.prepare("UPDATE users SET manager_id = ? WHERE id = 'other'")
      .bind(savedManager).run();
  }

  const proposalResponse = await world.api(null, 'POST', '/api/v1/external/incident-proposals', {
    headers: { authorization: 'Bearer ' + KEYS.external },
    body: {
      externalRef: 'scope-platform-' + randomUUID().slice(0, 8),
      title: 'SCOPE-PLATFORM-PROPOSAL', description: 'scope proposal',
      impact: 2, urgency: 2, topic: 'network', intakeVersion: '1',
    },
  });
  assert.equal(proposalResponse.status, 201, `platform proposal: ${proposalResponse.text}`);
  const platformProposalId = JSON.parse(proposalResponse.text).id;
  await db.prepare("UPDATE surf_incident_proposals SET group_id = 'platform' WHERE id = ?")
    .bind(platformProposalId).run();

  const corrHelpdesk = await freshCorrectionFixture(world);
  const corrPlatform = await freshCorrectionFixture(world);
  await db.prepare("UPDATE tickets SET group_id = 'platform' WHERE id = ?")
    .bind(corrPlatform.ticketId).run();

  const personIds = {
    owner: 'requester', other: 'other', agent: 'agent',
    outsider: 'platform-agent', admin: 'admin', auditor: 'auditor',
  };
  const assetByWho = {};
  for (const [who, userId] of Object.entries(personIds)) {
    const id = randomUUID();
    const tag = `SCOPE-${who.toUpperCase()}-${randomUUID().slice(0, 6)}`;
    const group = who === 'outsider' ? 'platform' : 'helpdesk';
    await db.batch([
      db.prepare(`INSERT INTO assets
        (id,asset_tag,name,category,status,group_id,assigned_user_id,serial_number,location,notes,created_at,updated_at)
        VALUES (?,?,?,'device','in_use',?,?,?,?,?,?,?)`).bind(
        id, tag, 'scope asset ' + who, group, userId, 'SN-' + tag, '東京', '', now, now),
      db.prepare(`INSERT INTO surf_equipment(asset_id,kind,product,department)
        VALUES (?,'pc','Fixture PC','IT')`).bind(id),
    ]);
    assetByWho[who] = id;
  }

  const openedCount = await world.api('admin', 'POST', '/api/v1/asset-review/open', {
    body: { title: 'SCOPE-COUNT' },
  });
  assert.equal(openedCount.status, 200, `open count: ${openedCount.text}`);

  const platformChangeResponse = await world.api('outsider', 'POST', '/api/v1/changes', {
    body: {
      title: 'SCOPE-PLATFORM-CHANGE', purpose: 'scope', impact: 'scope', risk: 'low',
      implementationPlan: 'plan', testPlan: 'test', backoutPlan: 'backout',
      plannedStart: new Date(Date.now() + 86_400_000).toISOString(),
      plannedEnd: new Date(Date.now() + 172_800_000).toISOString(),
      ticketId: world.ids.platformTicket, assetIds: [assetByWho.outsider],
      ownerId: 'platform-agent', approverId: 'admin', reviewerId: 'service-owner',
      reason: 'scope fixture',
    },
  });
  assert.equal(platformChangeResponse.status, 201, `platform change: ${platformChangeResponse.text}`);
  const platformChangeId = JSON.parse(platformChangeResponse.text).targetId;

  const platformReviewResponse = await world.api('admin', 'POST', '/api/v1/governance/reviews', {
    body: {
      title: 'SCOPE-PLATFORM-REVIEW', periodFrom: '2026-01-01T00:00:00.000Z',
      periodTo: '2026-02-01T00:00:00.000Z', supervisorId: 'platform-agent',
    },
  });
  assert.equal(platformReviewResponse.status, 201, `platform review: ${platformReviewResponse.text}`);
  const reviewBody = JSON.parse(platformReviewResponse.text);
  const platformReviewId = reviewBody.review?.id ?? reviewBody.targetId;

  const alertHelpdeskId = randomUUID();
  const alertPlatformId = randomUUID();
  await db.batch([
    db.prepare(`INSERT INTO ticket_sla_alerts
      (id,ticket_id,target,kind,due_at,created_at,group_id,remaining_minutes,overdue_minutes)
      VALUES (?,?,'first_response','overdue',?,?,'helpdesk',0,60)`).bind(
      alertHelpdeskId, world.ids.ticket, now, now),
    db.prepare(`INSERT INTO ticket_sla_alerts
      (id,ticket_id,target,kind,due_at,created_at,group_id,remaining_minutes,overdue_minutes)
      VALUES (?,?,'first_response','overdue',?,?,'platform',0,60)`).bind(
      alertPlatformId, world.ids.platformTicket, now, now),
  ]);

  const otherDeliveryId = randomUUID();
  const otherEventId = 'scope-delivery-' + randomUUID();
  await db.batch([
    db.prepare(`INSERT INTO delivery_events
      (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
      VALUES (?,'ticket.created','ticket',?,'requester','{}',?,?)`).bind(
      otherEventId, otherTicketId, 'scope-delivery:' + otherEventId, now),
    db.prepare(`INSERT INTO delivery_messages
      (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,target_label,
       dedupe_key,status,attempts,next_attempt_at,created_at,updated_at)
      VALUES (?,?,'email','other','別の依頼者','other@example.test','SCOPE-OTHER-DELIVERY','b',
        'ticket',?,'label',?,'failed',1,?,?,?)`).bind(
      otherDeliveryId, otherEventId, otherTicketId, 'scope-message:' + otherDeliveryId, now, now, now),
  ]);

  const otherJobResponse = await world.api('admin', 'POST', `/api/v1/tickets/${otherTicketId}/work-jobs`, {
    body: { kind: 'local_notice', summary: 'SCOPE-OTHER-JOB', payload: {} },
  });
  assert.equal(otherJobResponse.status, 201, `other job: ${otherJobResponse.text}`);
  const otherJobBody = JSON.parse(otherJobResponse.text);
  const otherJobId = otherJobBody.job?.id ?? otherJobBody.targetId;

  const monthlyHelpdeskTicket = await freshTicket(world, {
    requester: 'requester', group: 'helpdesk', assignee: 'agent', status: 'open', version: 1,
    title: 'SCOPE-MONTHLY-HELPDESK',
  });
  const monthlyPlatformTicket = await freshTicket(world, {
    requester: 'admin', group: 'platform', assignee: 'platform-agent', status: 'open', version: 1,
    title: 'SCOPE-MONTHLY-PLATFORM',
  });
  await db.prepare(
    "UPDATE tickets SET created_at='2000-01-15T00:00:00.000Z', updated_at='2000-01-15T00:00:00.000Z' WHERE id IN (?,?)",
  ).bind(monthlyHelpdeskTicket, monthlyPlatformTicket).run();
  const fixedMonth = await world.api('admin', 'POST', '/api/v1/reports/monthly', {
    body: { month: '2000-01' },
  });
  assert.equal(fixedMonth.status, 201, `fix month: ${fixedMonth.text}`);

  fixtures = {
    otherTicketId, otherRequestId, otherApproverRequestId, platformProposalId,
    corrHelpdeskId: corrHelpdesk.replyId, corrPlatformId: corrPlatform.replyId,
    assetByWho, platformChangeId, platformReviewId,
    alertHelpdeskId, alertPlatformId, otherDeliveryId, otherJobId,
  };
});

after(async () => {
  if (world) await world.close();
});

const checkers = {
  'GET /api/v1/request-drafts': (person, data) => {
    const ids = requireArray(data.items, 'draft items').map((item) => item.id);
    if (person === 'owner') {
      assertHasIds(ids, [world.ids.requestDraft], [], 'request-drafts owner');
      return true;
    }
    assertHasIds(ids, [], [world.ids.requestDraft], 'request-drafts other');
    return false;
  },
  'GET /api/v1/incident-proposals': (person, data) => {
    const ids = requireArray(data.items, 'proposal items').map((item) => item.id);
    if (person === 'agent') {
      assertHasIds(ids, [world.ids.proposal], [fixtures.platformProposalId], 'proposals agent');
      return true;
    }
    if (person === 'outsider') {
      assertHasIds(ids, [fixtures.platformProposalId], [world.ids.proposal], 'proposals outsider');
      return true;
    }
    if (person === 'admin') {
      assertHasIds(ids, [world.ids.proposal, fixtures.platformProposalId], [], 'proposals admin');
      return true;
    }
    assertHasIds(ids, [], [world.ids.proposal, fixtures.platformProposalId], 'proposals auditor');
    return false;
  },
  'GET /api/v1/asset-review/mine': (person, data) => {
    const assets = requireArray(data.items, 'mine items').map((item) => item.asset);
    if (person === 'auditor') {
      assertHasIds(assets, [], Object.values(fixtures.assetByWho), 'mine auditor');
      return false;
    }
    const own = fixtures.assetByWho[person];
    assert.ok(own, `asset fixture for ${person}`);
    assertHasIds(
      assets,
      [own],
      Object.entries(fixtures.assetByWho).filter(([who]) => who !== person).map(([, id]) => id),
      `mine ${person}`,
    );
    return true;
  },
  'GET /api/v1/policies/corrections': (person, data) => {
    const ids = requireArray(data.items, 'correction items').map((item) => item.id);
    if (person === 'agent') {
      assertHasIds(ids, [fixtures.corrHelpdeskId], [fixtures.corrPlatformId], 'corrections agent');
      return true;
    }
    if (person === 'outsider') {
      assertHasIds(ids, [fixtures.corrPlatformId], [fixtures.corrHelpdeskId], 'corrections outsider');
      return true;
    }
    assertHasIds(ids, [fixtures.corrHelpdeskId, fixtures.corrPlatformId], [], 'corrections admin');
    return true;
  },
  'GET /api/v1/assignment-options': (person, data) => {
    const groups = requireArray(data.groups, 'assignment groups').map((item) => item.id);
    const agents = requireArray(data.agents, 'assignment agents').map((item) => item.id);
    if (person === 'agent') {
      assertHasIds(groups, ['helpdesk'], ['platform'], 'assignment agent groups');
      assert.ok(agents.includes('agent'));
      return true;
    }
    if (person === 'outsider') {
      assertHasIds(groups, ['platform'], ['helpdesk'], 'assignment outsider groups');
      assert.ok(agents.includes('platform-agent'));
      return true;
    }
    if (person === 'admin') {
      assertHasIds(groups, ['helpdesk', 'platform'], [], 'assignment admin groups');
      assert.ok(agents.length > 0);
      return true;
    }
    assert.equal(groups.length, 0, `assignment ${person} groups empty`);
    assert.equal(agents.length, 0, `assignment ${person} agents empty`);
    return false;
  },
  'GET /api/v1/reports': (person, data) => {
    const total = data.counts?.total;
    assert.equal(typeof total, 'number', 'report total');
    if (person === 'auditor') {
      assert.equal(total, 0, 'report auditor total');
      assert.equal(requireArray(data.byCategory, 'report byCategory').length, 0);
      return false;
    }
    assert.ok(total > 0, `report ${person} total must be positive`);
    assert.ok(requireArray(data.byCategory, 'report byCategory').length > 0);
    return true;
  },
  'GET /api/v1/home': (person, data) => {
    const total = data.counts?.total;
    const tickets = requireArray(data.tickets, 'home tickets').map((item) => item.id);
    if (person === 'auditor') {
      assert.equal(total, 0);
      assert.equal(tickets.length, 0);
      return false;
    }
    assert.ok(total > 0);
    if (person === 'owner') {
      assertHasIds(tickets, [world.ids.ticket], [fixtures.otherTicketId], 'home owner');
    } else if (person === 'other') {
      assertHasIds(tickets, [fixtures.otherTicketId], [world.ids.ticket], 'home other');
    } else if (person === 'agent') {
      assertHasIds(tickets, [world.ids.ticket], [world.ids.platformTicket], 'home agent');
    } else if (person === 'outsider') {
      assertHasIds(tickets, [world.ids.platformTicket], [world.ids.ticket], 'home outsider');
    } else {
      assertHasIds(tickets, [world.ids.ticket, world.ids.platformTicket], [], 'home admin');
    }
    return true;
  },
  'GET /api/v1/home/metrics': (person, data) => {
    const total = data.counts?.total;
    if (person === 'auditor') {
      assert.equal(total, 0);
      return false;
    }
    assert.ok(total > 0);
    return true;
  },
  'GET /api/v1/home/recent': (person, data) => {
    const tickets = requireArray(data.tickets, 'home recent tickets').map((item) => item.id);
    if (person === 'auditor') {
      assert.equal(tickets.length, 0);
      return false;
    }
    if (person === 'owner') {
      assertHasIds(tickets, [world.ids.ticket], [fixtures.otherTicketId], 'recent owner');
    } else if (person === 'other') {
      assertHasIds(tickets, [fixtures.otherTicketId], [world.ids.ticket], 'recent other');
    } else if (person === 'agent') {
      assertHasIds(tickets, [world.ids.ticket], [world.ids.platformTicket], 'recent agent');
    } else if (person === 'outsider') {
      assertHasIds(tickets, [world.ids.platformTicket], [world.ids.ticket], 'recent outsider');
    } else {
      assertHasIds(tickets, [world.ids.ticket, world.ids.platformTicket], [], 'recent admin');
    }
    return true;
  },
  'GET /api/v1/home/portal': (person, data) => {
    const ids = requireArray(data.items, 'portal items').map((item) => item.id ?? item.targetId);
    if (person === 'owner') {
      assertHasIds(ids, [world.ids.ticket], [fixtures.otherTicketId, fixtures.otherRequestId], 'portal owner');
      return true;
    }
    if (person === 'other') {
      assertHasIds(ids, [fixtures.otherTicketId, fixtures.otherRequestId],
        [world.ids.ticket, world.ids.request], 'portal other');
      return true;
    }
    if (person === 'admin') {
      assertHasIds(ids, [world.ids.platformTicket], [], 'portal admin');
      assert.ok(ids.length > 0);
      return true;
    }
    assertHasIds(ids, [], [world.ids.ticket, fixtures.otherTicketId, world.ids.request, fixtures.otherRequestId],
      `portal ${person}`);
    assert.equal(ids.length, 0);
    return false;
  },
  'GET /api/v1/requests': (person, data) => {
    const ids = requireArray(data.requests, 'request items').map((item) => item.id);
    if (person === 'owner') {
      assertHasIds(ids, [world.ids.request], [fixtures.otherRequestId], 'requests owner');
      return true;
    }
    if (person === 'other') {
      assertHasIds(ids, [fixtures.otherRequestId], [world.ids.request], 'requests other');
      return true;
    }
    if (person === 'approver') {
      assertHasIds(
        ids,
        [world.ids.request, fixtures.otherRequestId],
        [fixtures.otherApproverRequestId],
        'requests approver',
      );
      return true;
    }
    if (person === 'admin') {
      assertHasIds(ids, [world.ids.request, fixtures.otherRequestId, fixtures.otherApproverRequestId],
        [], 'requests admin');
      return true;
    }
    assertHasIds(ids, [], [world.ids.request, fixtures.otherRequestId], `requests ${person}`);
    assert.equal(ids.length, 0);
    return false;
  },
  'GET /api/v1/tickets': (person, data) => {
    const ids = requireArray(data.tickets, 'ticket items').map((item) => item.id);
    if (person === 'auditor') {
      assert.equal(ids.length, 0);
      return false;
    }
    if (person === 'owner') {
      assertHasIds(ids, [world.ids.ticket], [fixtures.otherTicketId, world.ids.platformTicket], 'tickets owner');
    } else if (person === 'other') {
      assertHasIds(ids, [fixtures.otherTicketId], [world.ids.ticket, world.ids.platformTicket], 'tickets other');
    } else if (person === 'agent') {
      assertHasIds(ids, [world.ids.ticket], [world.ids.platformTicket], 'tickets agent');
    } else if (person === 'outsider') {
      assertHasIds(ids, [world.ids.platformTicket], [world.ids.ticket], 'tickets outsider');
    } else {
      assertHasIds(ids, [world.ids.ticket, world.ids.platformTicket, fixtures.otherTicketId], [], 'tickets admin');
    }
    assert.ok(ids.length > 0);
    return true;
  },
  'GET /api/v1/tickets/revision': async (person, data) => {
    assert.match(data.revision, /^[0-9a-f]{64}$/);
    const baseline = await getJson(person, 'tickets');
    assert.equal(baseline.status, EXPECTED['GET /api/v1/tickets'][person], `revision baseline status ${person}`);
    assert.equal(data.revision, baseline.data.revision, `revision baseline ${person}`);
    return person !== 'auditor';
  },
  'GET /api/v1/tickets/views': async (person, data) => {
    const views = data.views;
    const baseline = await getJson(person, 'tickets');
    assert.equal(baseline.status, EXPECTED['GET /api/v1/tickets'][person], `views baseline status ${person}`);
    const count = requireArray(baseline.data.tickets, 'ticket items').length;
    assert.equal(views.all, count, `views all ${person}`);
    if (person === 'auditor') {
      assert.equal(views.all, 0);
      return false;
    }
    if (person === 'owner' || person === 'other') {
      assert.equal(views.mine, count);
      assert.ok(views.mine > 0);
    }
    assert.ok(views.all > 0);
    return true;
  },
  'GET /api/v1/teams-cases': (person, data) => {
    const ids = requireArray(data.cases, 'teams cases').map((item) => item.id);
    if (person === 'owner') {
      assertHasIds(ids, [world.ids.ticket], [fixtures.otherTicketId], 'teams-cases owner');
      return true;
    }
    assertHasIds(ids, [fixtures.otherTicketId], [world.ids.ticket], 'teams-cases other');
    return true;
  },
  'GET /api/v1/desk/queues': async (person, data) => {
    const groups = requireArray(data.groups, 'desk groups').map((item) => item.id);
    if (person === 'owner' || person === 'other') {
      assert.equal(groups.length, 0);
      const baseline = await getJson(person, 'tickets');
      assert.equal(baseline.status, EXPECTED['GET /api/v1/tickets'][person], `queues baseline status ${person}`);
      const count = requireArray(baseline.data.tickets, 'ticket items').length;
      assert.equal(data.totals.total, count);
      assert.ok(data.totals.total > 0);
      return true;
    }
    if (person === 'agent') {
      assertHasIds(groups, ['helpdesk'], ['platform'], 'desk agent groups');
      assert.ok(data.totals.total > 0);
      return true;
    }
    if (person === 'outsider') {
      assertHasIds(groups, ['platform'], ['helpdesk'], 'desk outsider groups');
      assert.ok(data.totals.total > 0);
      return true;
    }
    if (person === 'admin') {
      assertHasIds(groups, ['helpdesk', 'platform'], [], 'desk admin groups');
      assert.ok(data.totals.total > 0);
      return true;
    }
    assert.equal(groups.length, 0);
    assert.equal(data.totals.total, 0);
    return false;
  },
  'GET /api/v1/deliveries': (person, data) => {
    const ids = requireArray(data.messages, 'delivery messages').map((item) => item.id);
    if (person === 'owner') {
      assertHasIds(ids, [world.ids.delivery], [fixtures.otherDeliveryId], 'deliveries owner');
      return true;
    }
    if (person === 'other') {
      assertHasIds(ids, [fixtures.otherDeliveryId], [world.ids.delivery], 'deliveries other');
      return true;
    }
    if (person === 'agent') {
      assertHasIds(ids, [world.ids.delivery, fixtures.otherDeliveryId], [], 'deliveries agent');
      return true;
    }
    if (person === 'admin') {
      assertHasIds(ids, [world.ids.delivery, fixtures.otherDeliveryId], [], 'deliveries admin');
      return true;
    }
    assertHasIds(ids, [], [world.ids.delivery, fixtures.otherDeliveryId], `deliveries ${person}`);
    assert.equal(ids.length, 0);
    return false;
  },
  'GET /api/v1/work-jobs': (person, data) => {
    const ids = requireArray(data.jobs, 'work jobs').map((item) => item.id);
    if (person === 'owner') {
      assertHasIds(ids, [world.ids.workJob], [fixtures.otherJobId], 'work-jobs owner');
      return true;
    }
    if (person === 'other') {
      assertHasIds(ids, [fixtures.otherJobId], [world.ids.workJob], 'work-jobs other');
      return true;
    }
    if (person === 'agent' || person === 'admin') {
      assertHasIds(ids, [world.ids.workJob, fixtures.otherJobId], [], `work-jobs ${person}`);
      return true;
    }
    assertHasIds(ids, [], [world.ids.workJob, fixtures.otherJobId], `work-jobs ${person}`);
    assert.equal(ids.length, 0);
    return false;
  },
  'GET /api/v1/changes': (person, data) => {
    const ids = requireArray(data.changes, 'changes').map((item) => item.id);
    if (person === 'agent') {
      assertHasIds(ids, [world.ids.change], [fixtures.platformChangeId], 'changes agent');
      return true;
    }
    if (person === 'outsider') {
      assertHasIds(ids, [fixtures.platformChangeId], [world.ids.change], 'changes outsider');
      return true;
    }
    if (person === 'admin') {
      assertHasIds(ids, [world.ids.change, fixtures.platformChangeId], [], 'changes admin');
      return true;
    }
    assertHasIds(ids, [], [world.ids.change, fixtures.platformChangeId], 'changes auditor');
    assert.equal(ids.length, 0);
    return false;
  },
  'GET /api/v1/governance/reviews': (person, data) => {
    const ids = requireArray(data.reviews, 'reviews').map((item) => item.id);
    if (person === 'agent') {
      assertHasIds(ids, [world.ids.review], [fixtures.platformReviewId], 'reviews agent');
      return true;
    }
    if (person === 'outsider') {
      assertHasIds(ids, [fixtures.platformReviewId], [world.ids.review], 'reviews outsider');
      return true;
    }
    assertHasIds(ids, [world.ids.review, fixtures.platformReviewId], [], `reviews ${person}`);
    return true;
  },
  'GET /api/v1/reports/monthly': (person, data) => {
    assert.equal(data.month, '2000-01');
    assert.ok(requireArray(data.months, 'monthly months').includes('2000-01'));
    assert.equal(data.report?.month, '2000-01');
    assert.ok(requireArray(data.report?.byCategory, 'monthly byCategory').length > 0);
    assert.ok(data.fixed?.generatedAt, 'monthly fixed timestamp');
    if (person === 'admin') {
      assert.equal(data.scope, 'organization');
      assert.equal(data.report.created, 2);
      assert.equal(typeof data.fixed.generatedBy, 'string');
      assert.ok(data.fixed.generatedBy.length > 0);
    } else {
      assert.equal(data.scope, 'visible');
      assert.equal(data.report.created, 1);
      assert.equal(data.fixed.generatedBy, undefined);
    }
    return true;
  },
  'GET /api/v1/assets': (person, data) => {
    const ids = requireArray(data.assets, 'assets').map((item) => item.id);
    const all = Object.entries(fixtures.assetByWho);
    if (person === 'admin') {
      assertHasIds(ids, all.map(([, id]) => id), [], 'assets admin');
    } else if (person === 'agent') {
      const visible = all.filter(([who]) => who !== 'outsider').map(([, id]) => id);
      assertHasIds(ids, visible, [fixtures.assetByWho.outsider], 'assets agent');
    } else {
      const own = fixtures.assetByWho[person];
      assert.ok(own);
      assertHasIds(ids, [own], all.filter(([who]) => who !== person).map(([, id]) => id), `assets ${person}`);
    }
    assert.ok(ids.length > 0);
    return true;
  },
  'GET /api/v1/assets/summary': async (person, data) => {
    const total = data.counts?.total;
    const baseline = await getJson(person, 'assets');
    assert.equal(baseline.status, EXPECTED['GET /api/v1/assets'][person], `summary baseline status ${person}`);
    const count = requireArray(baseline.data.assets, 'assets').length;
    assert.equal(total, count, `summary total ${person}`);
    const categoryTotal = requireArray(data.byCategory, 'summary byCategory')
      .reduce((sum, row) => sum + row.count, 0);
    assert.equal(categoryTotal, total);
    assert.ok(total > 0);
    return true;
  },
  'GET /api/v1/sla/alerts': (person, data) => {
    const ids = requireArray(data.alerts, 'sla alerts').map((item) => item.id);
    const help = fixtures.alertHelpdeskId;
    const platform = fixtures.alertPlatformId;
    if (person === 'owner' || person === 'agent') {
      assertHasIds(ids, [help], [platform], `sla alerts ${person}`);
      return true;
    }
    if (person === 'outsider') {
      assertHasIds(ids, [platform], [help], 'sla alerts outsider');
      return true;
    }
    if (person === 'admin') {
      assertHasIds(ids, [help, platform], [], 'sla alerts admin');
      return true;
    }
    assertHasIds(ids, [], [help, platform], `sla alerts ${person}`);
    assert.equal(ids.length, 0);
    return false;
  },
};

test('scope lists include visible targets and exclude invisible ones', async () => {
  assert.deepEqual(
    Object.keys(checkers).sort(),
    scopeEntries.map(scopeKey).sort(),
    'scope checkers must cover every scope entry',
  );
  const reports = {};
  const homeCounts = {};
  const failures = [];
  for (const entry of scopeEntries) {
    const key = scopeKey(entry);
    const row = EXPECTED[key];
    const checker = checkers[key];
    let visibleAssertions = 0;
    for (const person of PEOPLE) {
      if (person === 'none' || typeof row[person] !== 'number' || row[person] >= 400) continue;
      let path = key.slice('GET /api/v1/'.length);
      if (key === 'GET /api/v1/requests') {
        path += person === 'admin' ? '?mode=all' : person === 'approver' ? '?mode=approval' : '';
      } else if (key === 'GET /api/v1/reports/monthly') {
        path += '?month=2000-01';
      }
      try {
        const response = await getJson(person, path);
        assert.equal(response.status, row[person], `${key} | ${person} | status ${response.status}`);
        assert.ok(response.data && typeof response.data === 'object', `${key} | ${person} | JSON body`);
        if (key === 'GET /api/v1/reports') reports[person] = response.data.counts.total;
        if (key === 'GET /api/v1/home') homeCounts[person] = response.data.counts.total;
        if (await checker(person, response.data)) visibleAssertions += 1;
      } catch (error) {
        failures.push(`${key} | ${person} | ${error.message}`);
      }
    }
    if (!visibleAssertions) failures.push(`${key} | no non-empty visible assertion`);
    assert.ok(visibleAssertions > 0, `${key} | empty-list-only scope check`);
  }
  // Cross-person aggregate ordering proves visible sets are scoped, not global.
  if (reports.admin <= reports.agent || reports.admin <= reports.outsider
    || reports.agent <= 0 || reports.outsider <= 0 || reports.owner <= 0 || reports.other <= 0) {
    failures.push(`report aggregates not scoped: ${JSON.stringify(reports)}`);
  }
  if (homeCounts.admin <= homeCounts.agent || homeCounts.admin <= homeCounts.outsider
    || homeCounts.owner <= 0 || homeCounts.other <= 0 || homeCounts.auditor !== 0) {
    failures.push(`home aggregates not scoped: ${JSON.stringify(homeCounts)}`);
  }
  assert.equal(failures.length, 0, failures.join('\n'));
});

test('aggregates stay unchanged when invisible assets or tickets are added', async () => {
  const people = ['owner', 'other', 'agent', 'outsider', 'admin', 'auditor'];
  const summary = async (person) => (await getJson(person, 'assets/summary')).data;
  const homeMetric = async (person) => (await getJson(person, 'home/metrics')).data.counts;
  const reportMetric = async (person) => (await getJson(person, 'reports')).data.counts;

  const beforeSummary = Object.fromEntries(await Promise.all(
    people.map(async (person) => [person, await summary(person)]),
  ));
  const beforeHome = Object.fromEntries(await Promise.all(
    people.map(async (person) => [person, await homeMetric(person)]),
  ));
  const beforeReports = Object.fromEntries(await Promise.all(
    people.map(async (person) => [person, await reportMetric(person)]),
  ));

  const platformAsset = await world.api('admin', 'POST', '/api/v1/assets', {
    body: {
      assetTag: 'SCOPE-INVIS-PLATFORM', name: 'invisible platform asset',
      category: 'device', status: 'in_stock', groupId: 'platform',
    },
  });
  assert.equal(platformAsset.status, 201, `platform asset: ${platformAsset.text}`);
  const helpdeskAsset = await world.api('admin', 'POST', '/api/v1/assets', {
    body: {
      assetTag: 'SCOPE-INVIS-HELPDESK', name: 'invisible helpdesk asset',
      category: 'device', status: 'in_stock', groupId: 'helpdesk',
    },
  });
  assert.equal(helpdeskAsset.status, 201, `helpdesk asset: ${helpdeskAsset.text}`);

  const summaryDelta = {
    owner: 0, other: 0, agent: 1, outsider: 1, admin: 2, auditor: 0,
  };
  for (const person of people) {
    const after = await summary(person);
    assert.equal(
      after.counts.total,
      beforeSummary[person].counts.total + summaryDelta[person],
      `assets/summary delta ${person}`,
    );
    if (summaryDelta[person] === 0) {
      assert.deepEqual(after.byCategory, beforeSummary[person].byCategory, `assets/summary categories ${person}`);
      assert.deepEqual(after.counts, beforeSummary[person].counts, `assets/summary counts ${person}`);
    }
    const list = await getJson(person, 'assets');
    assert.equal(after.counts.total, list.data.assets.length, `summary/list count ${person}`);
  }

  const invisibleTicketId = await freshTicket(world, {
    requester: 'admin', group: 'platform', assignee: 'platform-agent',
    status: 'open', version: 1, title: 'SCOPE-INVIS-TICKET',
  });
  for (const person of people) {
    const homeAfter = await homeMetric(person);
    const reportAfter = await reportMetric(person);
    const delta = person === 'outsider' || person === 'admin' ? 1 : 0;
    assert.equal(
      homeAfter.total,
      beforeHome[person].total + delta,
      `home/metrics delta ${person}`,
    );
    assert.equal(
      reportAfter.total,
      beforeReports[person].total + delta,
      `reports delta ${person}`,
    );
  }
  const hiddenList = await getJson('admin', 'home/recent');
  assert.ok(hiddenList.data.tickets.some((item) => item.id === invisibleTicketId), 'admin sees sentinel ticket');
  const hiddenOwner = await getJson('owner', 'home/recent');
  assert.ok(!hiddenOwner.data.tickets.some((item) => item.id === invisibleTicketId), 'owner cannot see sentinel');
});
