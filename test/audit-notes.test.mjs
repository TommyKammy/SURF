import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ok, site } from './company-helpers.mjs';
import { publishAdditionalForms } from '../local/phase3-catalog.mjs';
import { publishContractors } from '../local/contractor-demo.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

function marker(label) {
  return `監査対象外-${label}-${crypto.randomUUID().slice(0, 8)}`;
}

async function getOk(s, path, cookie) {
  const response = await s.call(path, cookie);
  const body = await response.json();
  assert.ok(response.ok, `GET ${path}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

async function postOk(s, path, cookie, body, method, key) {
  const response = await s.call(path, cookie, body, method, key);
  const data = await response.json();
  assert.ok(response.ok, `${method ?? 'POST'} ${path}: ${response.status} ${JSON.stringify(data)}`);
  return data;
}

async function latestEvent(s, action, targetId) {
  const row = await s.db.prepare(`SELECT event_id FROM operations
    WHERE action = ? AND target_id = ? ORDER BY occurred_at DESC,rowid DESC LIMIT 1`)
    .bind(action, targetId).first();
  assert.ok(row, `operation missing: ${action} ${targetId}`);
  return row.event_id;
}

async function assertBusinessContains(s, cookie, path, expected) {
  const data = await getOk(s, path, cookie);
  assert.ok(JSON.stringify(data).includes(expected),
    `${path} did not return the business text ${expected}`);
  return data;
}

async function assertAuditHidden(s, expected, eventId, targetId) {
  const operationRows = (await s.db.prepare('SELECT * FROM operations').all()).results;
  assert.equal(JSON.stringify(operationRows).includes(expected), false,
    `marker remained in operations: ${expected}`);
  return assertAuditRedacted(s, expected, eventId, targetId);
}

async function assertAuditRedacted(s, expected, eventId, targetId) {
  const all = await getOk(s, 'audit', s.admin);
  assert.equal(JSON.stringify(all).includes(expected), false, `marker in unfiltered audit: ${expected}`);
  if (targetId) {
    const byTarget = await getOk(s, `audit?q=${encodeURIComponent(targetId)}`, s.admin);
    assert.equal(JSON.stringify(byTarget).includes(expected), false, `marker in audit q=${targetId}`);
  }
  const byId = await getOk(s, `audit?id=${encodeURIComponent(eventId)}`, s.admin);
  assert.equal(JSON.stringify(byId).includes(expected), false, `marker in audit id=${eventId}`);
  const event = byId.events.find((entry) => entry.event_id === eventId);
  assert.ok(event, `audit event not found: ${eventId}`);
  const detail = JSON.parse(event.detail);
  assert.equal(detail.reasonRecorded, true, `reasonRecorded missing for ${event.action}`);
  for (const key of ['reason', 'note', 'summary', 'comment', 'priorNote']) {
    assert.equal(Object.hasOwn(detail, key), false, `${key} remained in audit detail for ${event.action}`);
  }
  return event;
}

async function assertReasonEmpty(s, eventId) {
  const row = await s.db.prepare('SELECT detail FROM operations WHERE event_id = ?').bind(eventId).first();
  assert.ok(row, `event missing: ${eventId}`);
  const detail = JSON.parse(row.detail);
  assert.equal(Object.hasOwn(detail, 'reasonRecorded'), false, 'empty reason must not set reasonRecorded');
  for (const key of ['reason', 'note', 'summary', 'comment', 'priorNote']) {
    assert.equal(Object.hasOwn(detail, key), false, `empty reason kept ${key}`);
  }
  const notes = await s.db.prepare('SELECT count(*) AS n FROM operation_notes WHERE event_id = ?')
    .bind(eventId).first('n');
  assert.equal(Number(notes), 0, 'empty reason must not create operation_notes');
}

async function createTicket(s, cookie, title) {
  const payload = s.intakeMode
    ? { title, description: '監査記録の確認用チケットです。', impact: 1, urgency: 1, intakeVersion: '1', topic: 'network' }
    : { title, description: '監査記録の確認用チケットです。', category: 'software', impact: 1, urgency: 1 };
  const data = await postOk(s, 'tickets', cookie, payload);
  return data.ticket.id;
}

async function publishRuntimeItem(s) {
  const { draft } = await postOk(s, 'catalog-designer', s.admin, {
    itemId: 'audit-runtime',
    title: '監査対象の申請',
    summary: '監査記録の確認用です。',
    category: 'other',
    fulfillmentGroupId: 'helpdesk',
    fields: [{ key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 }],
    workflow: {
      schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
      steps: [{ key: 'manager', title: '上長', kind: 'manager' }],
    },
  });
  await postOk(s, 'catalog-designer/audit-runtime/publish', s.admin, {
    draftVersion: draft.version, expectedRevision: 0,
  });
}

async function submitRuntime(s, answers = { note: '内容' }) {
  const data = await postOk(s, 'requests', s.requester, {
    itemId: 'audit-runtime', revision: 1, answers,
  });
  return data.targetId;
}

async function uploadPdf(s, ticketId, cookie, filename, body) {
  const response = await fetch(
    `${s.origin}/api/v1/tickets/${ticketId}/attachments?filename=${filename}.pdf&visibility=private`,
    {
      method: 'POST',
      headers: {
        origin: s.origin, cookie, 'content-type': 'application/pdf',
        'idempotency-key': crypto.randomUUID(),
      },
      body: `%PDF-1.7\n${body}\n%%EOF`,
    },
  );
  const data = await response.json();
  assert.ok(response.ok, `upload: ${response.status} ${JSON.stringify(data)}`);
  return data.targetId;
}

async function finishTicket(s, cookie, id) {
  const data = await getOk(s, `tickets/${id}`, cookie);
  const ticket = data.ticket;
  return postOk(s, `tickets/${id}`, cookie, {
    version: ticket.version, status: 'resolved', category: ticket.category,
    impact: ticket.impact, urgency: ticket.urgency, groupId: ticket.group_id,
    assigneeId: ticket.assignee_id, tags: ticket.tags ?? '',
  }, 'PATCH');
}

async function insertLegacyOperation(s, { action, targetId, detail, actor = 'agent', eventId = crypto.randomUUID() }) {
  const now = new Date().toISOString();
  await s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(eventId, actor, crypto.randomUUID(), action, targetId, 'legacy-hash',
      crypto.randomUUID(), now, JSON.stringify(detail)).run();
  return eventId;
}

test('human reasons are kept in business records and never in the audit stream', { timeout: 240_000 }, async (t) => {
  const s = await site(t, 'alpha', {
    approvers: ['manager'],
    managerAlternates: ['service-owner'],
  });
  Object.assign(s, await Promise.all(['admin', 'agent', 'requester', 'manager', 'service-owner', 'platform-agent']
    .map((persona) => s.login(persona))).then(([admin, agent, requester, manager, serviceOwner, platformAgent]) => ({
    admin, agent, requester, manager, serviceOwner, platformAgent,
  })));
  s.intakeMode = false;
  await publishRuntimeItem(s);

  await t.test('catalog decisions, cancellations, manual routing and delegations', async () => {
    const decisionMarker = marker('catalog-decision');
    const decided = await submitRuntime(s);
    await postOk(s, `requests/${decided}/decision`, s.manager, {
      version: 1, decision: 'approve', reason: decisionMarker,
    });
    await assertBusinessContains(s, s.requester, `requests/${decided}`, decisionMarker);
    await assertAuditHidden(s, decisionMarker, await latestEvent(s, 'catalog.decision', decided), decided);

    const emptyDecision = await submitRuntime(s);
    await postOk(s, `requests/${emptyDecision}/decision`, s.manager, {
      version: 1, decision: 'approve', reason: '',
    });
    await assertReasonEmpty(s, await latestEvent(s, 'catalog.decision', emptyDecision));

    const cancelMarker = marker('catalog-cancel');
    const cancelled = await submitRuntime(s);
    await postOk(s, `requests/${cancelled}/cancel`, s.requester, {
      version: 1, reason: cancelMarker,
    });
    await assertBusinessContains(s, s.requester, `requests/${cancelled}`, cancelMarker);
    await assertAuditHidden(s, cancelMarker, await latestEvent(s, 'catalog.cancel', cancelled), cancelled);

    const emptyCancel = await submitRuntime(s);
    await postOk(s, `requests/${emptyCancel}/cancel`, s.requester, { version: 1, reason: '' });
    await assertReasonEmpty(s, await latestEvent(s, 'catalog.cancel', emptyCancel));

    const returnMarker = marker('catalog-return');
    const returned = await submitRuntime(s);
    await postOk(s, `requests/${returned}/decision`, s.manager, {
      version: 1, decision: 'return', reason: returnMarker,
    });
    await assertBusinessContains(s, s.requester, `requests/${returned}`, returnMarker);
    await assertAuditHidden(s, returnMarker, await latestEvent(s, 'catalog.decision', returned), returned);
    await postOk(s, `requests/${returned}/resubmit`, s.requester, {
      version: 2, answers: { note: '修正した内容' },
    });
    await assertReasonEmpty(s, await latestEvent(s, 'catalog.resubmit', returned));

    await s.db.prepare("UPDATE users SET manager_id = NULL WHERE id = 'requester'").run();
    const heldCancelMarker = marker('held-cancel');
    const heldForCancel = await submitRuntime(s);
    await postOk(s, `requests/${heldForCancel}/cancel`, s.requester, {
      version: 1, reason: heldCancelMarker,
    });
    await assertBusinessContains(s, s.requester, `requests/${heldForCancel}`, heldCancelMarker);
    await assertAuditHidden(s, heldCancelMarker, await latestEvent(s, 'catalog.cancel', heldForCancel), heldForCancel);

    const heldForRoute = await submitRuntime(s);
    await s.db.prepare("UPDATE users SET manager_id = 'manager' WHERE id = 'requester'").run();
    const routeMarker = marker('manual-route');
    await postOk(s, `requests/${heldForRoute}/route`, s.agent, {
      version: 1, approverId: 'manager', reason: routeMarker,
    });
    await assertBusinessContains(s, s.admin, `requests/${heldForRoute}`, routeMarker);
    const requesterRoute = await getOk(s, `requests/${heldForRoute}`, s.requester);
    assert.equal(JSON.stringify(requesterRoute).includes(routeMarker), false,
      'manual route reason stays hidden from a requester');
    await assertAuditHidden(s, routeMarker, await latestEvent(s, 'catalog.route', heldForRoute), heldForRoute);

    const delegationMarker = marker('delegation-create');
    const delegationCancelMarker = marker('delegation-cancel');
    const createdDelegation = await postOk(s, 'approval-delegations', s.serviceOwner, {
      delegateId: 'agent',
      startsAt: new Date(Date.now() - 3600_000).toISOString(),
      endsAt: new Date(Date.now() + 3600_000).toISOString(),
      reason: delegationMarker,
    });
    await postOk(s, `approval-delegations/${createdDelegation.targetId}/cancel`, s.serviceOwner, {
      version: createdDelegation.delegation.version, reason: delegationCancelMarker,
    });
    await assertBusinessContains(s, s.serviceOwner, 'approval-delegations', delegationMarker);
    await assertBusinessContains(s, s.serviceOwner, 'approval-delegations', delegationCancelMarker);
    await assertAuditHidden(s, delegationMarker,
      await latestEvent(s, 'catalog.delegation.create', createdDelegation.targetId), createdDelegation.targetId);
    await assertAuditHidden(s, delegationCancelMarker,
      await latestEvent(s, 'catalog.delegation.cancel', createdDelegation.targetId), createdDelegation.targetId);
  });

  await t.test('governance reasons stay in their grant, revocation and review records', async () => {
    const snapshotMarker = marker('review-snapshot');
    const decisionMarker = marker('review-decision');
    const cancelMarker = marker('review-cancel');
    const review = await postOk(s, 'governance/reviews', s.admin, {
      title: '監査記録の棚卸し',
      periodFrom: new Date(Date.now() - 86400_000).toISOString(),
      periodTo: new Date(Date.now() + 86400_000).toISOString(),
      supervisorId: 'agent',
    });
    const reviewId = review.review.id;
    const snapshot = await postOk(s, `governance/reviews/${reviewId}/snapshot`, s.admin, {
      userIds: ['requester'], reason: snapshotMarker,
    });
    const subject = snapshot.subjects.find((entry) => entry.user_id === 'requester');
    const decided = await postOk(s, `governance/reviews/${reviewId}/decisions`, s.agent, {
      subjectId: subject.id, decision: 'retain', reason: decisionMarker,
    });
    await postOk(s, `governance/reviews/${reviewId}/cancel`, s.agent, {
      version: decided.review.version, reason: cancelMarker,
    });
    for (const value of [snapshotMarker, decisionMarker, cancelMarker]) {
      await assertBusinessContains(s, s.admin, `governance/reviews/${reviewId}`, value);
    }
    await assertAuditHidden(s, snapshotMarker,
      await latestEvent(s, 'governance.review.snapshot', reviewId), reviewId);
    await assertAuditHidden(s, decisionMarker,
      await latestEvent(s, 'governance.review.decision', reviewId), reviewId);
    await assertAuditHidden(s, cancelMarker,
      await latestEvent(s, 'governance.review.cancel', reviewId), reviewId);

    const grantMarker = marker('auditor-grant');
    const revokeMarker = marker('auditor-revoke');
    const granted = await postOk(s, 'governance/auditors', s.admin, {
      userId: 'platform-agent', reason: grantMarker,
      logFrom: '2020-01-01T00:00:00.000Z', logTo: '2999-01-01T00:00:00.000Z',
    });
    const revoked = await postOk(s, 'governance/auditors/platform-agent/revoke', s.admin, {
      reason: revokeMarker,
    });
    await assertBusinessContains(s, s.admin, 'governance/auditors', grantMarker);
    await assertBusinessContains(s, s.admin, 'governance/auditors', revokeMarker);
    await assertAuditHidden(s, grantMarker,
      await latestEvent(s, 'governance.auditor.grant', granted.grant.id), granted.grant.id);
    await assertAuditHidden(s, revokeMarker,
      await latestEvent(s, 'governance.auditor.revoke', granted.grant.id), granted.grant.id);
    assert.ok(revoked.event_id);
  });

  await t.test('article returns, ticket merges and support proposals keep their text', async () => {
    const draftMarker = marker('article-note');
    const created = await postOk(s, 'desk/article-drafts', s.agent, {
      title: '監査記録の記事案', category: 'IT/端末', body: '本文です。',
      visibility: 'company', department: '',
    });
    const draftId = created.draft.id;
    const submitted = await postOk(s, `desk/article-drafts/${draftId}/submit`, s.agent, {
      version: created.draft.version, reviewerId: 'platform-agent',
    });
    const returned = await postOk(s, `desk/article-drafts/${draftId}/review`, s.platformAgent, {
      version: submitted.draft.version, decision: 'return', note: draftMarker,
    });
    assert.equal(returned.draft.review_note, draftMarker);
    await assertBusinessContains(s, s.agent, `desk/article-drafts/${draftId}`, draftMarker);
    await assertAuditHidden(s, draftMarker, await latestEvent(s, 'article.draft.return', draftId), draftId);

    const sourceId = await createTicket(s, s.requester, '統合元の重複チケット');
    const targetId = await createTicket(s, s.requester, '統合先のチケット');
    const source = await getOk(s, `tickets/${sourceId}`, s.agent);
    const target = await getOk(s, `tickets/${targetId}`, s.agent);
    const mergeMarker = marker('ticket-merge');
    const mergeBody = {
      targetId, sourceVersion: source.ticket.version,
      targetVersion: target.ticket.version, reason: mergeMarker,
    };
    const mergeKey = crypto.randomUUID();
    await postOk(s, `tickets/${sourceId}/merge`, s.agent, mergeBody, 'POST', mergeKey);
    const replayed = await postOk(s, `tickets/${sourceId}/merge`, s.agent, mergeBody, 'POST', mergeKey);
    assert.equal(replayed.replay, true);
    assert.equal(replayed.receipt.reason, mergeMarker);
    assert.ok(JSON.stringify(replayed).includes(mergeMarker));
    const stored = await s.db.prepare('SELECT reason FROM ticket_merges WHERE source_ticket_id = ?')
      .bind(sourceId).first('reason');
    assert.equal(stored, mergeMarker);
    await assertAuditHidden(s, mergeMarker, await latestEvent(s, 'ticket.merge', sourceId), sourceId);

    const ticketId = await createTicket(s, s.requester, '支援提案の監査確認');
    const proposals = async () => (await getOk(s, `tickets/${ticketId}/support-proposals`, s.agent)).proposals;
    const [firstProposal] = await proposals();
    assert.ok(firstProposal);
    const adoptMarker = marker('proposal-adopt');
    await postOk(s, `support-proposals/${firstProposal.id}/adopt`, s.agent, {
      version: firstProposal.version, reason: adoptMarker,
    });
    const afterAdopt = (await proposals())[0];
    const approveMarker = marker('proposal-approve');
    await postOk(s, `support-proposals/${firstProposal.id}/approve`, s.admin, {
      version: afterAdopt.version, decision: 'approve', reason: approveMarker,
    });
    const afterApprove = (await proposals())[0];
    await postOk(s, `support-proposals/${firstProposal.id}/execute`, s.agent, {
      version: afterApprove.version,
    });
    await assertBusinessContains(s, s.agent, `tickets/${ticketId}/support-proposals`, adoptMarker);
    await assertBusinessContains(s, s.agent, `tickets/${ticketId}/support-proposals`, approveMarker);
    await assertAuditHidden(s, adoptMarker,
      await latestEvent(s, 'support.proposal.adopted', firstProposal.id), firstProposal.id);
    await assertAuditHidden(s, approveMarker,
      await latestEvent(s, 'support.proposal.approved', firstProposal.id), firstProposal.id);
    await assertReasonEmpty(s, await latestEvent(s, 'support.proposal.executed', firstProposal.id));

    const skipTicket = await createTicket(s, s.requester, '支援提案の見送り確認');
    const [skipProposal] = (await getOk(s, `tickets/${skipTicket}/support-proposals`, s.agent)).proposals;
    const skipMarker = marker('proposal-skip');
    await postOk(s, `support-proposals/${skipProposal.id}/skip`, s.agent, {
      version: skipProposal.version, reason: skipMarker,
    });
    await assertBusinessContains(s, s.agent, `tickets/${skipTicket}/support-proposals`, skipMarker);
    await assertAuditHidden(s, skipMarker,
      await latestEvent(s, 'support.proposal.skipped', skipProposal.id), skipProposal.id);
  });

  await t.test('work jobs, change reasons and inventory check notes use their records', async () => {
    const ticketId = await createTicket(s, s.requester, '作業票の監査確認');
    const summaryMarker = marker('work-summary');
    const created = await postOk(s, `tickets/${ticketId}/work-jobs`, s.agent, {
      kind: 'local_notice', summary: summaryMarker, payload: { note: '確認' },
    });
    const jobId = created.job.id;
    const approveMarker = marker('work-approve');
    await postOk(s, `work-jobs/${jobId}/approve`, s.admin, {
      version: created.job.version, decision: 'approve', reason: approveMarker,
    });
    await assertBusinessContains(s, s.admin, `work-jobs/${jobId}`, summaryMarker);
    await assertBusinessContains(s, s.admin, `work-jobs/${jobId}`, approveMarker);
    await assertAuditHidden(s, summaryMarker, await latestEvent(s, 'work.job.create', jobId), jobId);
    await assertAuditHidden(s, approveMarker, await latestEvent(s, 'work.job.approve', jobId), jobId);

    const changeTicket = await createTicket(s, s.requester, '変更管理の監査確認');
    const asset = await postOk(s, 'assets', s.admin, {
      assetTag: `AUDIT-CHG-${crypto.randomUUID().slice(0, 6)}`, name: '監査変更対象',
      category: 'other', status: 'in_stock', groupId: 'helpdesk', location: '東京',
    });
    const now = Date.now();
    const createMarker = marker('change-create');
    const editMarker = marker('change-edit');
    const decisionMarker = marker('change-decision');
    const backoutMarker = marker('change-backout');
    const createBody = {
      title: '監査確認の変更',
      purpose: '目的の確認', impact: '影響の確認', risk: 'low',
      implementationPlan: '手順', testPlan: '試験', backoutPlan: '切戻し',
      plannedStart: new Date(now - 60_000).toISOString(),
      plannedEnd: new Date(now + 3_600_000).toISOString(),
      ticketId: changeTicket, assetIds: [asset.targetId],
      ownerId: 'agent', approverId: 'service-owner', reviewerId: 'manager',
      reason: createMarker,
    };
    const createdChange = await postOk(s, 'changes', s.admin, createBody);
    const changeId = createdChange.targetId;
    let detail = await getOk(s, `changes/${changeId}`, s.admin);
    await postOk(s, `changes/${changeId}`, s.admin, {
      version: detail.change.version, title: '監査確認の変更（改）', reason: editMarker,
    }, 'PATCH');
    detail = await getOk(s, `changes/${changeId}`, s.admin);
    await postOk(s, `changes/${changeId}/submit`, s.admin, { version: detail.change.version });
    detail = await getOk(s, `changes/${changeId}`, s.admin);
    await postOk(s, `changes/${changeId}/decision`, s.serviceOwner, {
      version: detail.change.version, decision: 'approve', reason: decisionMarker,
      approvalId: detail.change.currentApprovalId, snapshotHash: detail.change.snapshotHash,
    });
    detail = await getOk(s, `changes/${changeId}`, s.admin);
    await postOk(s, `changes/${changeId}/schedule`, s.admin, {
      version: detail.change.version, approvalId: detail.change.currentApprovalId,
      snapshotHash: detail.change.snapshotHash, conflictIds: [],
    });
    detail = await getOk(s, `changes/${changeId}`, s.admin);
    await postOk(s, `changes/${changeId}/start`, s.admin, {
      version: detail.change.version, approvalId: detail.change.currentApprovalId,
      snapshotHash: detail.change.snapshotHash,
    });
    detail = await getOk(s, `changes/${changeId}`, s.admin);
    await postOk(s, `changes/${changeId}/result`, s.admin, {
      version: detail.change.version, approvalId: detail.change.currentApprovalId,
      snapshotHash: detail.change.snapshotHash, outcome: 'failed',
      summary: '実施結果', testResults: '試験結果', externalChanges: 0,
    });
    detail = await getOk(s, `changes/${changeId}`, s.admin);
    await postOk(s, `changes/${changeId}/backout`, s.admin, {
      version: detail.change.version, status: 'completed', summary: backoutMarker,
    });
    for (const value of [createMarker, editMarker, decisionMarker, backoutMarker]) {
      await assertBusinessContains(s, s.admin, `changes/${changeId}`, value);
    }
    for (const [action, value] of [
      ['change.create', createMarker], ['change.edit', editMarker],
      ['change.decision', decisionMarker], ['change.backout', backoutMarker],
    ]) {
      await assertAuditHidden(s, value, await latestEvent(s, action, changeId), changeId);
    }
    const changeAudit = await getOk(s, `changes/${changeId}/audit`, s.admin);
    for (const value of [createMarker, editMarker, decisionMarker, backoutMarker]) {
      assert.equal(JSON.stringify(changeAudit.audit).includes(value), false,
        `change audit detail leaked ${value}`);
    }

    const cancelMarker = marker('change-cancel');
    const second = await postOk(s, 'changes', s.admin, {
      ...createBody, title: '取消する変更', reason: '取消前の理由',
    });
    const secondId = second.targetId;
    await postOk(s, `changes/${secondId}/cancel`, s.admin, {
      version: 1, reason: cancelMarker,
    });
    await assertBusinessContains(s, s.admin, `changes/${secondId}`, cancelMarker);
    await assertAuditHidden(s, cancelMarker,
      await latestEvent(s, 'change.cancel', secondId), secondId);
    const cancelAudit = await getOk(s, `changes/${secondId}/audit`, s.admin);
    assert.equal(JSON.stringify(cancelAudit.audit).includes(cancelMarker), false);

    const inventoryAsset = await postOk(s, 'assets', s.admin, {
      assetTag: `AUDIT-INV-${crypto.randomUUID().slice(0, 6)}`, name: '棚卸対象端末',
      category: 'device', status: 'in_stock', groupId: 'helpdesk', location: '東京',
      equipment: { kind: 'pc', product: '確認用', department: 'IT' },
    });
    const campaign = await postOk(s, 'asset-review/open', s.admin, { title: '監査棚卸' });
    const campaignId = campaign.targetId;
    const inventory = await getOk(s, 'asset-review?section=inventory', s.admin);
    const row = inventory.items.find((entry) => entry.asset === inventoryAsset.targetId);
    assert.ok(row, 'inventory row missing');
    const noteMarker = marker('inventory-note');
    await postOk(s, 'asset-review/check', s.admin, {
      campaign: campaignId, asset: inventoryAsset.targetId, revision: row.revision,
      version: row.version, mode: 'verify', note: noteMarker,
    });
    await assertBusinessContains(s, s.admin, 'asset-review?section=inventory', noteMarker);
    await assertAuditHidden(s, noteMarker,
      await latestEvent(s, 'inventory.verify', inventoryAsset.targetId), inventoryAsset.targetId);
    const kept = await s.db.prepare('SELECT note FROM operation_notes WHERE event_id = ?')
      .bind(await latestEvent(s, 'inventory.verify', inventoryAsset.targetId)).first('note');
    assert.equal(kept, noteMarker, 'each inventory check keeps its own note');
    await postOk(s, 'asset-review/close', s.admin, { campaign: campaignId });
  });

  await t.test('empty reasons, rejected writes, replay and append-only notes', async () => {
    const changeTicket = await createTicket(s, s.requester, '取消理由の確認');
    const asset = await postOk(s, 'assets', s.admin, {
      assetTag: `AUDIT-EMPTY-${crypto.randomUUID().slice(0, 6)}`, name: '取消確認資産',
      category: 'other', status: 'in_stock', groupId: 'helpdesk', location: '東京',
    });
    const now = Date.now();
    const plan = {
      title: '空理由の変更', purpose: '目的', impact: '影響', risk: 'low',
      implementationPlan: '手順', testPlan: '試験', backoutPlan: '切戻し',
      plannedStart: new Date(now - 60_000).toISOString(),
      plannedEnd: new Date(now + 3_600_000).toISOString(),
      ticketId: changeTicket, assetIds: [asset.targetId],
      ownerId: 'agent', approverId: 'service-owner', reviewerId: 'manager',
    };
    const created = await postOk(s, 'changes', s.admin, { ...plan, reason: '' });
    await postOk(s, `changes/${created.targetId}/cancel`, s.admin, { version: 1, reason: '' });
    await assertReasonEmpty(s, await latestEvent(s, 'change.cancel', created.targetId));

    const retryMarker = marker('change-cancel-retry');
    const other = await postOk(s, 'changes', s.admin, { ...plan, title: '再送の変更', reason: '再送前' });
    const key = crypto.randomUUID();
    const failed = await s.call(`changes/${other.targetId}/cancel`, s.admin, {
      version: 2, reason: retryMarker,
    }, 'POST', key);
    assert.equal(failed.status, 409);
    assert.equal(Number(await s.db.prepare('SELECT count(*) AS n FROM operation_notes WHERE note = ?')
      .bind(retryMarker).first('n')), 0);
    await postOk(s, `changes/${other.targetId}/cancel`, s.admin, {
      version: 1, reason: retryMarker,
    }, 'POST', key);
    const replay = await postOk(s, `changes/${other.targetId}/cancel`, s.admin, {
      version: 1, reason: retryMarker,
    }, 'POST', key);
    assert.equal(replay.replay, true);
    assert.equal(Number(await s.db.prepare('SELECT count(*) AS n FROM operation_notes WHERE note = ?')
      .bind(retryMarker).first('n')), 1);
    const note = await s.db.prepare('SELECT note FROM operation_notes WHERE note = ?')
      .bind(retryMarker).first();
    assert.equal(note.note, retryMarker);
    await assert.rejects(
      s.db.prepare('UPDATE operation_notes SET note = ? WHERE note = ?').bind('changed', retryMarker).run(),
      /Append-only operation notes/,
    );
    await s.db.prepare('DELETE FROM operation_notes WHERE note = ?').bind(retryMarker).run();
    assert.equal(Number(await s.db.prepare('SELECT count(*) AS n FROM operation_notes WHERE note = ?')
      .bind(retryMarker).first('n')), 0);

    const auditDownMarker = marker('audit-down');
    const third = await postOk(s, 'changes', s.admin, { ...plan, title: '監査書込失敗', reason: '前' });
    await s.db.prepare(`CREATE TRIGGER test_block_operations BEFORE INSERT ON operations
      BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`).run();
    let blocked;
    try {
      blocked = await s.call(`changes/${third.targetId}/cancel`, s.admin, {
        version: 1, reason: auditDownMarker,
      });
    } finally {
      await s.db.prepare('DROP TRIGGER test_block_operations').run();
    }
    assert.equal(blocked.ok, false);
    assert.equal(Number(await s.db.prepare('SELECT count(*) AS n FROM operation_notes WHERE note = ?')
      .bind(auditDownMarker).first('n')), 0);
    assert.equal(Number(await s.db.prepare(`SELECT count(*) AS n FROM operations
      WHERE action = 'change.cancel' AND target_id = ?`).bind(third.targetId).first('n')), 0);
  });

  await t.test('old operations rows stay hidden from audit and still appear on business screens', async () => {
    const legacyAssetMarker = marker('legacy-asset');
    const asset = await postOk(s, 'assets', s.admin, {
      assetTag: `AUDIT-OLD-${crypto.randomUUID().slice(0, 6)}`, name: '旧形式の資産',
      category: 'device', status: 'in_use', groupId: 'helpdesk',
      assignedUserId: 'requester', location: '東京',
      equipment: { kind: 'pc', product: '旧形式', department: '総務' },
    });
    const assetEvent = await insertLegacyOperation(s, {
      action: 'asset.lifecycle.return', targetId: asset.targetId,
      detail: { assetId: asset.targetId, reason: legacyAssetMarker, location: '東京' },
    });
    const now = new Date().toISOString();
    await s.db.prepare(`INSERT INTO asset_history
      (id,asset_id,kind,actor_id,event_id,detail,occurred_at)
      VALUES (?,?,?,?,?,?,?)`)
      .bind(crypto.randomUUID(), asset.targetId, 'status', 'agent', assetEvent,
        JSON.stringify({ movement: 'return' }), now).run();
    await assertBusinessContains(s, s.agent, `assets/${asset.targetId}`, legacyAssetMarker);
    const requesterAsset = await getOk(s, `assets/${asset.targetId}`, s.requester);
    assert.equal(JSON.stringify(requesterAsset).includes(legacyAssetMarker), false,
      'requester must not receive a historical asset reason');
    await assertAuditRedacted(s, legacyAssetMarker, assetEvent, asset.targetId);

    const legacyRequestMarker = marker('legacy-request');
    const requestId = await submitRuntime(s);
    const requestEvent = await insertLegacyOperation(s, {
      action: 'catalog.cancel', targetId: requestId,
      detail: { from: 'routing', state: 'cancelled', reason: legacyRequestMarker },
    });
    await assertBusinessContains(s, s.requester, `requests/${requestId}`, legacyRequestMarker);
    await assertAuditRedacted(s, legacyRequestMarker, requestEvent, requestId);

    const legacyDismissMarker = marker('legacy-dismiss');
    const dismissAsset = await postOk(s, 'assets', s.admin, {
      assetTag: `AUDIT-DISMISS-${crypto.randomUUID().slice(0, 6)}`, name: '旧形式の異動',
      category: 'device', status: 'in_use', groupId: 'helpdesk',
      assignedUserId: 'requester', location: '東京',
      equipment: { kind: 'pc', product: '旧形式', department: '総務' },
    });
    const dismissEvent = await insertLegacyOperation(s, {
      action: 'inventory.dismiss', targetId: dismissAsset.targetId,
      detail: { move: 999, reason: legacyDismissMarker },
    });
    const before = JSON.stringify({
      tag: 'OLD', version: 1, holder: 'requester', location: '東京', department: '総務',
      group: 'helpdesk', status: 'in_use', kind: 'pc', product: '旧形式', serial: null,
      active: 1, personDept: '総務',
    });
    await s.db.prepare(`INSERT INTO surf_moves
      (asset,before_values,proposed,created,source,state,decision,resolved)
      VALUES (?,?,?,?,?,?,?,?)`)
      .bind(dismissAsset.targetId, before, before, now, 'manual', 'dismissed', dismissEvent, now).run();
    await assertBusinessContains(s, s.admin, 'asset-review?section=history', legacyDismissMarker);
    await assertAuditRedacted(s, legacyDismissMarker, dismissEvent, dismissAsset.targetId);

    const fixedSubmitEvent = await insertLegacyOperation(s, {
      action: 'catalog.submit', targetId: crypto.randomUUID(),
      detail: { item: 'audit-runtime', reason: 'manager_unavailable' },
    });
    const submitAudit = await getOk(s, `audit?id=${encodeURIComponent(fixedSubmitEvent)}`, s.admin);
    const submitDetail = JSON.parse(submitAudit.events.find((event) => event.event_id === fixedSubmitEvent).detail);
    assert.equal(submitDetail.reason, 'manager_unavailable');
    assert.equal(Object.hasOwn(submitDetail, 'reasonRecorded'), false);

    const fixedReleaseEvent = await insertLegacyOperation(s, {
      action: 'license.release', targetId: crypto.randomUUID(),
      detail: { seatId: 'seat', userId: 'requester', reason: 'returned', license: 'Test' },
    });
    const releaseAudit = await getOk(s, `audit?id=${encodeURIComponent(fixedReleaseEvent)}`, s.admin);
    const releaseDetail = JSON.parse(releaseAudit.events.find((event) => event.event_id === fixedReleaseEvent).detail);
    assert.equal(releaseDetail.reason, 'returned');
    assert.equal(Object.hasOwn(releaseDetail, 'reasonRecorded'), false);
  });
});

test('company assets, loans, inventory decisions and contract work keep reasons with business records', { timeout: 240_000 }, async (t) => {
  const s = await site(t, 'alpha', {
    contractorDemo: true,
    intake: true,
    approvers: ['manager'],
  });
  Object.assign(s, await Promise.all(['admin', 'agent', 'requester', 'manager', 'service-owner', 'platform-agent']
    .map((persona) => s.login(persona))).then(([admin, agent, requester, manager, serviceOwner, platformAgent]) => ({
    admin, agent, requester, manager, serviceOwner, platformAgent,
  })));
  s.intakeMode = true;
  await publishAdditionalForms((path, body, method) => s.call(path, s.admin, body, method).then(ok));
  await publishContractors((path, body, method) => s.call(path, s.admin, body, method).then(ok), { identity: true });

  const createAsset = async (tag, extra = {}) => (await postOk(s, 'assets', s.admin, {
    assetTag: tag, name: tag, category: 'device', groupId: 'helpdesk', location: '東京',
    equipment: { kind: 'pc', product: '確認用', department: 'IT' }, ...extra,
  })).targetId;

  await t.test('asset lifecycle reasons are returned only to asset managers', async () => {
    const original = await createAsset(`AUDIT-ORIG-${crypto.randomUUID().slice(0, 6)}`, {
      status: 'in_use', assignedUserId: 'requester', location: '東京',
      equipment: { kind: 'pc', product: '確認用', department: '総務' },
    });
    const spareTag = `AUDIT-SPARE-${crypto.randomUUID().slice(0, 6)}`;
    const spare = await createAsset(spareTag, { status: 'in_stock', location: '倉庫' });
    const lendMarker = marker('lifecycle-lend');
    const returnMarker = marker('lifecycle-return');
    const restockMarker = marker('lifecycle-restock');
    await postOk(s, `assets/${original}/lifecycle`, s.agent, {
      mode: 'lend', version: 1, reason: lendMarker, assetTag: spareTag, location: '東京',
    });
    const spareAfterLend = await getOk(s, `assets/${spare}`, s.agent);
    assert.ok(JSON.stringify(spareAfterLend).includes(lendMarker));
    const requesterAfterLend = await getOk(s, `assets/${spare}`, s.requester);
    assert.equal(JSON.stringify(requesterAfterLend).includes(lendMarker), false,
      'requester must not receive an asset reason');
    await assertAuditHidden(s, lendMarker,
      await latestEvent(s, 'asset.lifecycle.lend', original), original);

    await postOk(s, `assets/${spare}/lifecycle`, s.agent, {
      mode: 'return', version: 2, reason: returnMarker, location: '東京',
    });
    await assertBusinessContains(s, s.agent, `assets/${spare}`, returnMarker);
    await assertAuditHidden(s, returnMarker,
      await latestEvent(s, 'asset.lifecycle.return', spare), spare);

    await postOk(s, `assets/${spare}/lifecycle`, s.agent, {
      mode: 'restock', version: 3, reason: restockMarker, location: '倉庫',
    });
    await assertBusinessContains(s, s.agent, `assets/${spare}`, restockMarker);
    await assertAuditHidden(s, restockMarker,
      await latestEvent(s, 'asset.lifecycle.restock', spare), spare);

    const retireAsset = await createAsset(`AUDIT-RETIRE-${crypto.randomUUID().slice(0, 6)}`, {
      status: 'maintenance', location: '倉庫',
    });
    const ticketId = await createTicket(s, s.requester, '廃棄証明書の作業票');
    await postOk(s, `assets/${retireAsset}/tickets`, s.agent, { ticketId });
    const erase = await uploadPdf(s, ticketId, s.agent, 'erase', 'erase-proof');
    const disposal = await uploadPdf(s, ticketId, s.agent, 'disposal', 'disposal-proof');
    const retireMarker = marker('lifecycle-retire');
    await postOk(s, `assets/${retireAsset}/lifecycle`, s.agent, {
      mode: 'retire', version: 1, reason: retireMarker,
      erase, disposal, verified: true,
    });
    await assertBusinessContains(s, s.agent, `assets/${retireAsset}`, retireMarker);
    await assertAuditHidden(s, retireMarker,
      await latestEvent(s, 'asset.lifecycle.retire', retireAsset), retireAsset);
  });

  await t.test('equipment loan cancellation, recovery and withdrawal reasons use asset history', async () => {
    const order = async () => {
      const response = await postOk(s, 'requests', s.requester, {
        itemId: 'trial-laptop', revision: 1,
        answers: {
          subject: '対象者', phone: '000', device: 'Model A',
          start: '2030-01-01', delivery: '発送', address: '東京都千代田区1-1',
        },
      });
      await postOk(s, `requests/${response.targetId}/decision`, s.manager, {
        version: 1, decision: 'approve', reason: '',
      });
      const detail = await getOk(s, `requests/${response.targetId}`, s.requester);
      return detail.request.ticket.id;
    };
    const move = (parent, body, cookie = s.agent) => postOk(s,
      `tickets/${parent}/equipment`, cookie, { kind: 'pc', ...body });

    const cancelParent = await order();
    const cancelTag = `AUDIT-EQ-CANCEL-${crypto.randomUUID().slice(0, 5)}`;
    const cancelAsset = await createAsset(cancelTag, { status: 'in_stock', location: '倉庫' });
    await move(cancelParent, { mode: 'reserve', version: 1, assetTag: cancelTag });
    const cancelMarker = marker('equipment-cancel');
    await move(cancelParent, { mode: 'cancel', version: 2, reason: cancelMarker });
    await assertBusinessContains(s, s.agent, `assets/${cancelAsset}`, cancelMarker);
    await assertAuditHidden(s, cancelMarker,
      await latestEvent(s, 'equipment.cancel', cancelParent), cancelParent);

    const recoverParent = await order();
    const recoverTag = `AUDIT-EQ-RECOVER-${crypto.randomUUID().slice(0, 5)}`;
    const recoverAsset = await createAsset(recoverTag, { status: 'in_stock', location: '倉庫' });
    await move(recoverParent, { mode: 'reserve', version: 1, assetTag: recoverTag });
    await move(recoverParent, { mode: 'ship', version: 2 });
    const recoverMarker = marker('equipment-recover');
    await move(recoverParent, { mode: 'recover', version: 3, reason: recoverMarker });
    await assertBusinessContains(s, s.agent, `assets/${recoverAsset}`, recoverMarker);
    await assertAuditHidden(s, recoverMarker,
      await latestEvent(s, 'equipment.recover', recoverParent), recoverParent);

    const withdrawParent = await order();
    const withdrawTag = `AUDIT-EQ-WITHDRAW-${crypto.randomUUID().slice(0, 5)}`;
    const withdrawAsset = await createAsset(withdrawTag, { status: 'in_stock', location: '倉庫' });
    const tasks = Object.fromEntries((await s.db.prepare(
      'SELECT task_key,ticket_id FROM ticket_tasks WHERE parent_ticket_id = ?',
    ).bind(withdrawParent).all()).results.map((row) => [row.task_key, row.ticket_id]));
    await move(withdrawParent, { mode: 'reserve', version: 1, assetTag: withdrawTag });
    await finishTicket(s, s.agent, tasks.prepare);
    await move(withdrawParent, { mode: 'ship', version: 2 });
    await move(withdrawParent, { mode: 'receive', version: 3, location: '東京' }, s.requester);
    await finishTicket(s, s.agent, tasks.handoff);
    await finishTicket(s, s.agent, withdrawParent);
    const withdrawMarker = marker('equipment-withdraw');
    await move(withdrawParent, {
      mode: 'withdraw', version: 4, reason: withdrawMarker, location: '回収庫',
    });
    await assertBusinessContains(s, s.agent, `assets/${withdrawAsset}`, withdrawMarker);
    await assertAuditHidden(s, withdrawMarker,
      await latestEvent(s, 'equipment.withdraw', withdrawParent), withdrawParent);
  });

  await t.test('inventory apply and dismiss reasons stay in the managed asset views', async () => {
    const asset = await createAsset(`AUDIT-MOVE-${crypto.randomUUID().slice(0, 6)}`, {
      status: 'in_use', assignedUserId: 'requester', location: '東京',
      equipment: { kind: 'pc', product: '確認用', department: '総務' },
    });
    await postOk(s, 'asset-review/propose', s.admin, {
      tag: (await getOk(s, `assets/${asset}`, s.admin)).asset.asset_tag,
      holder: 'requester', group: 'helpdesk', location: '大阪',
    });
    const moves = await getOk(s, 'asset-review?section=moves', s.admin);
    const move = moves.items.find((entry) => entry.asset === asset);
    assert.ok(move);
    const applyMarker = marker('inventory-apply');
    await postOk(s, 'asset-review/decide', s.admin, {
      id: move.id, mode: 'apply', reason: applyMarker,
    });
    await assertBusinessContains(s, s.admin, `assets/${asset}`, applyMarker);
    const requesterAsset = await getOk(s, `assets/${asset}`, s.requester);
    assert.equal(JSON.stringify(requesterAsset).includes(applyMarker), false,
      'requester API must not contain an inventory reason');
    await assertAuditHidden(s, applyMarker,
      await latestEvent(s, 'inventory.apply', asset), asset);

    const dismissAsset = await createAsset(`AUDIT-DISMISS-${crypto.randomUUID().slice(0, 6)}`, {
      status: 'in_use', assignedUserId: 'requester', location: '東京',
      equipment: { kind: 'pc', product: '確認用', department: '総務' },
    });
    await postOk(s, 'asset-review/propose', s.admin, {
      tag: (await getOk(s, `assets/${dismissAsset}`, s.admin)).asset.asset_tag,
      holder: 'requester', group: 'helpdesk', location: '横浜',
    });
    const pending = await getOk(s, 'asset-review?section=moves', s.admin);
    const dismissMove = pending.items.find((entry) => entry.asset === dismissAsset);
    assert.ok(dismissMove);
    const dismissMarker = marker('inventory-dismiss');
    await postOk(s, 'asset-review/decide', s.admin, {
      id: dismissMove.id, mode: 'dismiss', reason: dismissMarker,
    });
    await assertBusinessContains(s, s.admin, 'asset-review?section=history', dismissMarker);
    await assertAuditHidden(s, dismissMarker,
      await latestEvent(s, 'inventory.dismiss', dismissAsset), dismissAsset);
  });

  await t.test('contract work records the manual reason for the handling staff only', async () => {
    const request = await postOk(s, 'requests', s.requester, {
      itemId: 'contract-start', revision: 1,
      answers: {
        subject: 'Synthetic', dept: 'Dept', supervisor: 'Test',
        start: '2028-01-01', end: '2028-05-01', pesv: true, target: 'employee-123',
      },
    });
    await postOk(s, `requests/${request.targetId}/decision`, s.manager, {
      version: 1, decision: 'approve', reason: '',
    });
    await postOk(s, `requests/${request.targetId}/decision`, s.platformAgent, {
      version: 2, decision: 'approve', reason: '',
    });
    const detail = await getOk(s, `requests/${request.targetId}`, s.requester);
    const ticketId = detail.request.ticket.id;
    const run = (version, mode, fault = 'none', reason = '') => postOk(s,
      `tickets/${ticketId}/contract-work`, s.platformAgent, { version, mode, fault, reason });
    await run(1, 'execute', 'partial');
    await run(2, 'reconcile');
    const manualMarker = marker('contract-manual');
    await run(3, 'manual', 'none', manualMarker);
    await assertBusinessContains(s, s.platformAgent, `tickets/${ticketId}`, manualMarker);
    const requesterTicket = await getOk(s, `tickets/${ticketId}`, s.requester);
    assert.equal(JSON.stringify(requesterTicket).includes(manualMarker), false);
    await assertAuditHidden(s, manualMarker,
      await latestEvent(s, 'contract.work', ticketId), ticketId);
  });
});

test('detail fields do not carry free-text keys outside fixed choices and aggregates', async () => {
  const files = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith('.ts')) files.push(path);
    }
  }
  await walk(join(root, 'src'));
  const keys = ['reason', 'note', 'summary', 'comment'];
  const allowed = [
    { file: 'src/manager-routing.ts', includes: 'manager_unavailable' },
    { file: 'src/licenses.ts', includes: "'reason'" },
    { file: 'src/draflow-runner.ts', includes: "'reason'" },
    { file: 'src/assist-knowledge.ts', includes: "'reason'" },
    { file: 'src/integrations/scim.ts', includes: "'summary'" },
  ];
  const forbidden = [];
  for (const file of files.sort()) {
    const source = await readFile(file, 'utf8');
    const relative = file.slice(root.length).replaceAll('\\', '/');
    const pattern = /\bdetail\s*:\s*(?=['"`?(])/g;
    let match;
    while ((match = pattern.exec(source))) {
      const snippet = source.slice(match.index, match.index + 420);
      const found = keys.filter((key) =>
        snippet.includes(`'${key}'`) || snippet.includes(`"${key}"`) ||
        new RegExp(`\\b${key}\\s*:`).test(snippet));
      for (const key of found) {
        const exception = allowed.find((entry) => entry.file === relative && snippet.includes(entry.includes));
        if (!exception) forbidden.push(`${relative}: ${key} :: ${snippet.replace(/\s+/g, ' ').slice(0, 180)}`);
      }
    }
  }
  assert.deepEqual(forbidden, []);
});
