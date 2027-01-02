import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ok, site, temporary } from './company-helpers.mjs';
import { publishAdditionalForms } from '../local/phase3-catalog.mjs';
import { publishContractors } from '../local/contractor-demo.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

async function getOk(s, path, cookie) {
  const response = await s.call(path, cookie);
  const data = await response.json();
  assert.ok(response.ok, `GET ${path}: ${response.status} ${JSON.stringify(data)}`);
  return data;
}

async function postOk(s, path, cookie, body, method, key) {
  const response = await s.call(path, cookie, body, method, key);
  const data = await response.json();
  assert.ok(response.ok, `${method ?? 'POST'} ${path}: ${response.status} ${JSON.stringify(data)}`);
  return data;
}

async function postNoBody(s, path, cookie, key = crypto.randomUUID()) {
  const response = await fetch(`${s.origin}/api/v1/${path}`, {
    method: 'POST',
    headers: {
      origin: s.origin, cookie, 'idempotency-key': key,
    },
  });
  const data = await response.json();
  assert.ok(response.ok, `POST ${path}: ${response.status} ${JSON.stringify(data)}`);
  return data;
}

async function latestEvent(s, action, targetId) {
  const row = await s.db.prepare(`SELECT event_id FROM operations
    WHERE action = ? AND target_id = ? ORDER BY occurred_at DESC,rowid DESC LIMIT 1`)
    .bind(action, targetId).first();
  assert.ok(row, `operation missing: ${action} ${targetId}`);
  return row.event_id;
}

async function businessContains(s, path, cookie, marker) {
  const data = await getOk(s, path, cookie);
  assert.ok(JSON.stringify(data).includes(marker), `${path} did not return business marker ${marker}`);
  return data;
}

async function sha256Hex(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function uploadAttachment(s, cookie, ticketId, filename, bytes, contentType, key) {
  const query = new URLSearchParams({ filename, visibility: 'private' });
  const response = await fetch(`${s.origin}/api/v1/tickets/${ticketId}/attachments?${query}`, {
    method: 'POST',
    headers: {
      origin: s.origin, cookie, 'content-type': contentType, 'idempotency-key': key,
    },
    body: bytes,
  });
  const data = await response.json();
  return { response, data };
}

async function assertTablesHide(s, token) {
  const tables = [
    'operations', 'access_events', 'governance_access_events',
    'governance_auditor_grants', 'governance_auditor_revocations',
    'governance_review_events', 'governance_review_decisions',
    'governance_review_completions', 'surf_case_reads', 'surf_proposal_access',
    'surf_draft_access', 'surf_report_reads', 'surf_scim_requests',
  ];
  for (const table of tables) {
    const exists = await s.db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`)
      .bind(table).first();
    if (!exists) continue;
    const rows = (await s.db.prepare(`SELECT * FROM ${table}`).all()).results;
    assert.equal(JSON.stringify(rows).includes(token), false,
      `token leaked into audit table ${table}`);
  }
}

test('free text input never enters operations or audit APIs', { timeout: 240_000 }, async (t) => {
  const token = crypto.randomUUID().slice(0, 8);
  const marker = `山田 太郎-${token} taro.yamada+66-${token}@example.test 請求書-${token}.pdf`;
  const emailMarker = `taro.yamada+66-${token}@example.test`;
  const s = await site(t, 'alpha', {
    intake: true, contractorDemo: true, approvers: ['manager'], managerAlternates: ['service-owner'],
    proxies: { agent: ['requester'] }, catalogProxies: { agent: ['requester'] },
  });
  const [admin, agent, requester, manager, serviceOwner, platformAgent] = await Promise.all(
    ['admin', 'agent', 'requester', 'manager', 'service-owner', 'platform-agent']
      .map((persona) => s.login(persona)));
  await publishAdditionalForms((path, body, method) => s.call(path, admin, body, method).then(ok));
  await publishContractors((path, body, method) => s.call(path, admin, body, method).then(ok), { identity: true });

  // Ticket + attachments (accepted, replayed, rejected and re-inspected).
  const intake = await postOk(s, 'tickets', requester, {
    title: marker, description: marker, intakeVersion: '1', topic: 'network', impact: 2, urgency: 2,
  });
  const ticketId = intake.ticket.id;
  await businessContains(s, `tickets/${ticketId}`, requester, token);
  const uploadKey = crypto.randomUUID();
  const accepted = await uploadAttachment(s, agent, ticketId, marker,
    new TextEncoder().encode(`%PDF-1.7\n${marker}\n%%EOF`), 'application/pdf', uploadKey);
  assert.equal(accepted.response.status, 201, JSON.stringify(accepted.data));
  const attachmentId = accepted.data.attachment.id;
  assert.ok(await latestEvent(s, 'attachment.upload', attachmentId));
  const replay = await uploadAttachment(s, agent, ticketId, marker,
    new TextEncoder().encode(`%PDF-1.7\n${marker}\n%%EOF`), 'application/pdf', uploadKey);
  assert.equal(replay.response.status, 200, JSON.stringify(replay.data));
  assert.equal(replay.data.replay, true);
  await businessContains(s, `tickets/${ticketId}/attachments`, agent, token);
  const rejected = await uploadAttachment(s, agent, ticketId, marker,
    new TextEncoder().encode(`%PDF-1.7\n/JavaScript ${marker}\n%%EOF`), 'application/pdf',
    crypto.randomUUID());
  assert.equal(rejected.response.status, 201, JSON.stringify(rejected.data));
  assert.equal(rejected.data.attachment.status, 'rejected');
  await businessContains(s, `tickets/${ticketId}/attachments`, agent, token);
  const rejectedInspect = await fetch(
    `${s.origin}/api/v1/tickets/${ticketId}/attachments/${rejected.data.attachment.id}/inspect`,
    { method: 'POST', headers: { origin: s.origin, cookie: agent, 'idempotency-key': crypto.randomUUID() } },
  );
  assert.equal(rejectedInspect.status, 409);
  // A pending attachment kept in quarantine is approved through the inspect action.
  const pendingId = crypto.randomUUID();
  const pendingFilename = `${marker} pending`;
  const pendingBytes = new TextEncoder().encode('pending inspection body');
  const pendingHash = await sha256Hex(pendingBytes);
  const stagingKey = `quarantine/ticket/${ticketId}/${pendingId}`;
  const bucket = await s.mf.getR2Bucket('ATTACHMENTS');
  await bucket.put(stagingKey, pendingBytes, {
    sha256: pendingHash, httpMetadata: { contentType: 'text/plain' },
  });
  await s.db.prepare(`INSERT INTO attachments
    (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,staging_key,created_at)
    VALUES (?,'ticket',?,'agent',?,'text/plain',?,?,'private','pending',?,?)`)
    .bind(pendingId, ticketId, pendingFilename, pendingBytes.length, pendingHash, stagingKey,
      new Date().toISOString()).run();
  const inspected = await postNoBody(s, `tickets/${ticketId}/attachments/${pendingId}/inspect`, agent);
  assert.equal(inspected.attachment.status, 'approved');
  await businessContains(s, `tickets/${ticketId}/attachments`, agent, token);

  // Assets: create/update, lifecycle and inventory/review snapshots.
  const device = await postOk(s, 'assets', admin, {
    assetTag: `AUDIT-${token}`, name: marker, category: 'device', status: 'in_use',
    groupId: 'helpdesk', assignedUserId: 'requester', serialNumber: marker,
    location: marker, notes: marker,
    equipment: { kind: 'pc', product: marker, department: marker },
  });
  const deviceId = device.targetId;
  await businessContains(s, `assets/${deviceId}`, admin, token);
  const serviceAsset = await postOk(s, 'assets', admin, {
    assetTag: `AUDIT-SVC-${token}`, name: 'サービス資産', category: 'service', status: 'in_stock',
    groupId: 'helpdesk', location: '旧サービス場所', notes: '旧サービスメモ',
  });
  await postOk(s, `assets/${serviceAsset.targetId}`, admin, {
    version: 1, name: marker, location: marker, notes: marker,
    criticality: 'high', businessOwnerId: 'requester',
  }, 'PATCH');
  await businessContains(s, `assets/${serviceAsset.targetId}`, admin, token);
  const updateEvent = await latestEvent(s, 'asset.update', serviceAsset.targetId);
  const updateAudit = await getOk(s, `audit?id=${updateEvent}`, admin);
  const updateDetail = JSON.parse(updateAudit.events.find((event) => event.event_id === updateEvent).detail);
  assert.deepEqual(updateDetail.changes.name, { changed: true });
  assert.deepEqual(updateDetail.changes.location, { changed: true });
  assert.deepEqual(updateDetail.changes.notes, { changed: true });
  assert.equal(updateDetail.changes.criticality.from, null);
  assert.equal(updateDetail.changes.criticality.to, 'high');
  assert.equal(updateDetail.changes.businessOwnerId.to, 'requester');

  const lifecycleAsset = await postOk(s, 'assets', admin, {
    assetTag: `AUDIT-LIFE-${token}`, name: '返却対象', category: 'device', status: 'in_use',
    groupId: 'helpdesk', assignedUserId: 'requester', location: `旧-${token}`,
    equipment: { kind: 'pc', product: marker, department: marker },
  });
  await postOk(s, `assets/${lifecycleAsset.targetId}/lifecycle`, agent, {
    version: 1, mode: 'return', reason: marker, location: `${marker} 返却`,
  });
  await businessContains(s, `assets/${lifecycleAsset.targetId}`, agent, token);
  const lifecycleEvent = await latestEvent(s, 'asset.lifecycle.return', lifecycleAsset.targetId);
  const lifecycleAudit = JSON.parse((await getOk(s, `audit?id=${lifecycleEvent}`, admin))
    .events.find((event) => event.event_id === lifecycleEvent).detail);
  assert.equal(lifecycleAudit.locationChanged, true);

  // Inventory campaign title, check detail and review proposal/decision.
  const reviewAsset = await postOk(s, 'assets', admin, {
    assetTag: `AUDIT-REV-${token}`, name: marker, category: 'device', status: 'in_use',
    groupId: 'helpdesk', assignedUserId: 'requester', location: `棚卸旧-${token}`,
    equipment: { kind: 'pc', product: marker, department: marker },
  });
  await postOk(s, 'asset-review/propose', admin, {
    tag: `AUDIT-REV-${token}`, holder: 'requester', group: 'helpdesk',
    location: `${marker} 新場所`,
  });
  const moves = await getOk(s, 'asset-review?section=moves', admin);
  const move = moves.items.find((entry) => entry.asset === reviewAsset.targetId);
  assert.ok(move);
  const reviewEventId = crypto.randomUUID();
  await postOk(s, 'asset-review/decide', admin, {
    id: move.id, mode: 'apply', reason: marker,
  });
  await businessContains(s, `assets/${reviewAsset.targetId}`, admin, token);
  const inventoryAsset = await postOk(s, 'assets', admin, {
    assetTag: `AUDIT-INV-${token}`, name: marker, category: 'device', status: 'in_stock',
    groupId: 'helpdesk', location: marker,
    equipment: { kind: 'pc', product: marker, department: marker },
  });
  const campaign = await postOk(s, 'asset-review/open', admin, { title: marker });
  await businessContains(s, 'asset-review?section=inventory', admin, token);
  const inventory = await getOk(s, 'asset-review?section=inventory', admin);
  const countRow = inventory.items.find((entry) => entry.asset === inventoryAsset.targetId);
  assert.ok(countRow);
  await postOk(s, 'asset-review/check', admin, {
    campaign: campaign.targetId, asset: inventoryAsset.targetId, revision: countRow.revision,
    version: countRow.version, mode: 'verify', note: marker,
  });
  await businessContains(s, 'asset-review?section=inventory', admin, token);
  const countEvent = await latestEvent(s, 'inventory.verify', inventoryAsset.targetId);
  const countAudit = JSON.parse((await getOk(s, `audit?id=${countEvent}`, admin))
    .events.find((event) => event.event_id === countEvent).detail);
  assert.equal(countAudit.previous.tag, undefined);
  assert.equal(countAudit.current.location, undefined);
  void reviewEventId;

  // Licenses.
  const requesterUser = await getOk(s, 'users/requester', admin);
  const license = await postOk(s, 'licenses', admin, {
    name: marker, vendor: marker, groupId: 'helpdesk', seats: 2, costPerSeat: 100,
    billing: 'monthly', renewsOn: '2030-01-01', notes: marker,
  });
  const licenseId = license.targetId;
  await businessContains(s, `licenses/${licenseId}`, admin, token);
  const licenseAssign = await postOk(s, `licenses/${licenseId}/seats`, admin, {
    email: requesterUser.user.email,
  });
  await postOk(s, `licenses/${licenseId}/seats/${licenseAssign.seatId}/release`, admin, {
    reason: 'returned', note: marker,
  });

  // Outages and reply templates.
  const outage = await postOk(s, 'outages', agent, {
    title: marker, symptoms: marker, workaround: marker, published: true,
    groupId: 'helpdesk', category: 'network',
  });
  await businessContains(s, `outages/${outage.targetId}`, agent, token);
  const outageDetail = await getOk(s, `outages/${outage.targetId}`, agent);
  await postOk(s, `outages/${outage.targetId}`, agent, {
    version: outageDetail.outage.version, title: `${marker} 更新`, symptoms: marker,
    workaround: marker, published: true, groupId: 'helpdesk', category: 'network',
  }, 'PATCH');
  await businessContains(s, `outages/${outage.targetId}`, agent, token);

  const template = await postOk(s, 'reply-templates', agent, {
    scope: 'group', groupId: 'helpdesk', title: marker, body: marker,
  });
  const templateId = (await getOk(s, `reply-templates/${template.targetId}`, agent)).template.id;
  await businessContains(s, `reply-templates/${templateId}`, agent, token);
  await postOk(s, `reply-templates/${templateId}`, agent, {
    version: 1, title: `${marker} 更新`, body: marker,
  }, 'PATCH');
  await businessContains(s, `reply-templates/${templateId}`, agent, token);

  // Scheduled tickets.
  const jstDate = (offset = 0) => new Date(Date.now() + 9 * 3_600_000 + offset * 86_400_000)
    .toISOString().slice(0, 10);
  const scheduleBody = {
    name: marker, kind: 'recurring', title: marker, description: marker,
    category: 'software', ticketKind: 'request', impact: 3, urgency: 2,
    groupId: 'helpdesk', assigneeId: 'agent', active: true,
    frequency: 'daily', every: 1, time: '00:00', startsOn: jstDate(0), skipIfOpen: false,
  };
  const schedule = await postOk(s, 'schedules', agent, scheduleBody);
  const scheduleId = schedule.targetId;
  const scheduleView = await businessContains(s, `schedules/${scheduleId}`, agent, token);
  await postOk(s, `schedules/${scheduleId}`, agent, {
    ...scheduleBody, version: scheduleView.schedule.version, name: `${marker} 更新`,
  }, 'PATCH');
  await businessContains(s, `schedules/${scheduleId}`, agent, token);

  // Catalog draft, publication and runtime approval step title.
  const itemId = `audit-free-${crypto.randomUUID().replace(/[^a-f]/g, '').slice(0, 8)}`;
  const fields = [{ key: 'note', label: marker, type: 'text', required: true, maxLength: 120 }];
  const workflow = {
    schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
    steps: [{ key: 'manager', title: `上長-${token}`, kind: 'manager' }],
  };
  const catalogInput = {
    itemId, title: marker, summary: marker, category: 'other',
    fulfillmentGroupId: 'helpdesk', fields, workflow,
  };
  const { itemId: _itemId, ...catalogDraftFields } = catalogInput;
  const catalogDraft = await postOk(s, 'catalog-designer', admin, catalogInput);
  await businessContains(s, `catalog-designer/${itemId}`, admin, token);
  await postOk(s, `catalog-designer/${itemId}/draft`, admin, {
    version: catalogDraft.draft.version, ...catalogDraftFields, title: `${marker} 更新`,
  }, 'PUT');
  await postOk(s, `catalog-designer/${itemId}/publish`, admin, {
    draftVersion: catalogDraft.draft.version + 1, expectedRevision: 0,
  });
  const submitted = await postOk(s, 'requests', requester, {
    itemId, revision: 1, answers: { note: '内容' },
  });
  await postOk(s, `requests/${submitted.targetId}/decision`, manager, {
    version: 1, decision: 'approve', reason: '',
  });
  await businessContains(s, `requests/${submitted.targetId}`, requester, token);

  // Labels and ticket label changes (IDs, not names).
  const labelMarker = `監査-${token}`;
  const label = await postOk(s, 'desk/labels', agent, { name: labelMarker, color: '#467DB0' });
  const labelId = label.label.id;
  await businessContains(s, 'desk/labels', agent, token);
  await postOk(s, `tickets/${ticketId}/labels`, agent, {
    version: intake.ticket.version, addLabelIds: [labelId],
  }, 'PATCH');
  await businessContains(s, `tickets/${ticketId}`, agent, token);
  const labelAuditId = await latestEvent(s, 'ticket.labels', ticketId);
  const labelAudit = JSON.parse((await getOk(s, `audit?id=${labelAuditId}`, admin))
    .events.find((event) => event.event_id === labelAuditId).detail);
  assert.deepEqual(labelAudit.added, [labelId]);
  assert.deepEqual(labelAudit.removed, []);
  assert.deepEqual(labelAudit.created, []);
  const ticketAfterLabel = await getOk(s, `tickets/${ticketId}`, agent);
  const replacementLabelName = `置換-${token}`;
  await postOk(s, `tickets/${ticketId}/labels`, agent, {
    version: ticketAfterLabel.ticket.version,
    labelIds: [labelId],
    newLabels: [{ name: replacementLabelName, color: '#467DB0' }],
  }, 'PATCH');
  const replacementEvent = await latestEvent(s, 'ticket.labels', ticketId);
  const replacementDetail = JSON.parse((await getOk(s, `audit?id=${replacementEvent}`, admin))
    .events.find((event) => event.event_id === replacementEvent).detail);
  assert.ok(Array.isArray(replacementDetail.created) && replacementDetail.created.length === 1);
  assert.ok(replacementDetail.created.every((id) => typeof id === 'string' && id.startsWith('l-')));

  // Directory: departments, groups, users and the profile form.
  const department = await postOk(s, 'departments', admin, { name: marker });
  await businessContains(s, `departments/${department.targetId}`, admin, token);
  const group = await postOk(s, 'groups', admin, {
    name: marker, active: true, member_ids: ['agent'],
  });
  await businessContains(s, `groups/${group.targetId}`, admin, token);
  await postOk(s, `groups/${group.targetId}`, admin, {
    version: group.group.version, name: `${marker} 更新`,
  }, 'PATCH');
  await businessContains(s, `groups/${group.targetId}`, admin, token);
  const user = await postOk(s, 'users', admin, {
    name: marker, email: emailMarker, department: '総務', role: 'requester',
    job_title: marker, group_ids: ['helpdesk'],
  });
  const userId = user.targetId;
  await businessContains(s, `users/${userId}`, admin, token);
  const createdAuditId = await latestEvent(s, 'user.create', userId);
  const createdAudit = JSON.parse((await getOk(s, `audit?id=${createdAuditId}`, admin))
    .events.find((event) => event.event_id === createdAuditId).detail);
  assert.equal(createdAudit.after.name, undefined);
  assert.equal(createdAudit.after.email, undefined);
  assert.equal(createdAudit.after.job_title, undefined);
  assert.equal(createdAudit.after.department, '総務');
  assert.deepEqual(createdAudit.changedFields, ['name', 'email', 'job_title']);
  const updatedEmail = `taro.yamada+66-${token}-2@example.test`;
  const userBeforeUpdate = await getOk(s, `users/${userId}`, admin);
  await postOk(s, `users/${userId}`, admin, {
    version: userBeforeUpdate.user.version, name: `${marker} 更新`, email: updatedEmail,
    job_title: `${marker} 更新`,
  }, 'PATCH');
  await businessContains(s, `users/${userId}`, admin, token);
  const userUpdateId = await latestEvent(s, 'user.update', userId);
  const userUpdateAudit = JSON.parse((await getOk(s, `audit?id=${userUpdateId}`, admin))
    .events.find((event) => event.event_id === userUpdateId).detail);
  assert.equal(userUpdateAudit.before.name, undefined);
  assert.equal(userUpdateAudit.after.email, undefined);
  assert.equal(userUpdateAudit.before.department, '総務');
  assert.equal(userUpdateAudit.after.active, true);
  assert.ok(userUpdateAudit.changedFields.includes('name'));
  assert.ok(userUpdateAudit.changedFields.includes('email'));
  assert.ok(userUpdateAudit.changedFields.includes('job_title'));
  const me = await getOk(s, 'me', requester);
  await postOk(s, 'me/profile', requester, {
    version: me.user.version, email: `profile-${emailMarker}`, job_title: marker,
  }, 'PATCH');
  await businessContains(s, 'me', requester, token);
  const profileEvent = await latestEvent(s, 'profile.update', 'requester');
  const profileAudit = JSON.parse((await getOk(s, `audit?id=${profileEvent}`, admin))
    .events.find((event) => event.event_id === profileEvent).detail);
  assert.ok(profileAudit.changedFields.includes('email'));
  assert.ok(profileAudit.changedFields.includes('job_title'));
  assert.equal(profileAudit.before.email, undefined);
  assert.equal(profileAudit.after.job_title, undefined);

  // Equipment loan operation with marker asset ledger data.
  const order = async () => {
    const response = await postOk(s, 'requests', requester, {
      itemId: 'trial-laptop', revision: 1,
      answers: {
        subject: marker, phone: '000', device: 'Model A',
        start: '2030-01-01', delivery: '発送', address: marker,
      },
    });
    await postOk(s, `requests/${response.targetId}/decision`, manager, {
      version: 1, decision: 'approve', reason: '',
    });
    return (await getOk(s, `requests/${response.targetId}`, requester)).request.ticket.id;
  };
  const loanParent = await order();
  const loanTag = `AUDIT-LOAN-${token}`;
  const loanAsset = await postOk(s, 'assets', admin, {
    assetTag: loanTag, name: marker, category: 'device', status: 'in_stock',
    groupId: 'helpdesk', location: marker,
    equipment: { kind: 'pc', product: marker, department: marker },
  });
  await postOk(s, `tickets/${loanParent}/equipment`, agent, {
    kind: 'pc', mode: 'reserve', version: 1, assetTag: loanTag,
  });
  await postOk(s, `tickets/${loanParent}/equipment`, agent, {
    kind: 'pc', mode: 'cancel', version: 2, reason: marker,
  });
  await businessContains(s, `assets/${loanAsset.targetId}`, admin, token);
  const loanEvent = await latestEvent(s, 'equipment.cancel', loanParent);
  const loanAudit = JSON.parse((await getOk(s, `audit?id=${loanEvent}`, admin))
    .events.find((event) => event.event_id === loanEvent).detail);
  assert.equal(loanAudit.previousLocation, undefined);
  assert.equal(loanAudit.location, undefined);
  assert.equal(loanAudit.previousDepartment, undefined);
  assert.equal(typeof loanAudit.locationChanged, 'boolean');

  // Governance review title and search filter evidence.
  const review = await postOk(s, 'governance/reviews', admin, {
    title: marker,
    periodFrom: new Date(Date.now() - 86_400_000).toISOString(),
    periodTo: new Date(Date.now() + 86_400_000).toISOString(),
    supervisorId: 'agent',
  });
  await businessContains(s, `governance/reviews/${review.review.id}`, admin, token);
  await getOk(s, `governance/reviews?q=${encodeURIComponent(token)}`, admin);

  // A rejected write also leaves no body value in access_events.
  const denied = await s.call('users', agent, { name: marker, email: emailMarker });
  assert.equal(denied.status, 403);

  await assertTablesHide(s, token);

  const operations = (await s.db.prepare('SELECT * FROM operations ORDER BY occurred_at,event_id').all()).results;
  assert.ok(operations.length > 20);
  assert.equal(JSON.stringify(operations).includes(token), false, 'marker remained in operations');
  const audit = await getOk(s, 'audit', admin);
  assert.equal(JSON.stringify(audit).includes(token), false, 'marker in unfiltered audit');
  for (const event of operations) {
    const byId = await getOk(s, `audit?id=${encodeURIComponent(event.event_id)}`, admin);
    assert.equal(JSON.stringify(byId).includes(token), false,
      `marker in audit event ${event.event_id}`);
  }
  const targets = [...new Set(operations.map((event) => event.target_id).filter(Boolean))];
  for (const target of targets) {
    const byTarget = await getOk(s, `audit?q=${encodeURIComponent(target)}`, admin);
    assert.equal(JSON.stringify(byTarget).includes(token), false,
      `marker in audit target ${target}`);
  }
  const auditorGrant = await postOk(s, 'governance/auditors', admin, {
    userId: 'platform-agent', reason: '監査確認',
    logFrom: '2020-01-01T00:00:00.000Z', logTo: '2999-01-01T00:00:00.000Z',
  });
  assert.ok(auditorGrant.grant.id);
  const auditorAudit = await getOk(s, 'audit', platformAgent);
  assert.equal(auditorAudit.auditor.read_only, true);
  assert.equal(JSON.stringify(auditorAudit).includes(token), false, 'marker in auditor audit');
  await assertTablesHide(s, token);
});

test('audit links attachments by target_id and keeps changed field names', { timeout: 120_000 }, async (t) => {
  const s = await site(t, 'alpha', {});
  const [admin, agent, requester] = await Promise.all(['admin', 'agent', 'requester'].map((persona) => s.login(persona)));
  const ticket = await postOk(s, 'tickets', requester, {
    title: '添付の監査確認', description: '添付の確認用です。', category: 'other', impact: 1, urgency: 1,
  });
  const ticketId = ticket.ticket.id;
  const filename = `山田 太郎 taro.yamada@example.test 請求書-${crypto.randomUUID().slice(0, 6)}.pdf`;
  const uploaded = await uploadAttachment(s, agent, ticketId, filename,
    new TextEncoder().encode('%PDF-1.7\nbody\n%%EOF'), 'application/pdf', crypto.randomUUID());
  assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data));
  const attachmentId = uploaded.data.attachment.id;
  const eventId = await latestEvent(s, 'attachment.upload', attachmentId);
  const byId = await getOk(s, `audit?id=${eventId}`, admin);
  const event = byId.events.find((entry) => entry.event_id === eventId);
  assert.ok(event);
  assert.equal(event.target_id, attachmentId);
  const detail = JSON.parse(event.detail);
  assert.equal(detail.filename, undefined);
  assert.equal(detail.targetId, ticketId);
  assert.deepEqual(detail.redactedFields, undefined);
  const listed = await getOk(s, `tickets/${ticketId}/attachments`, agent);
  const attachment = listed.attachments.find((entry) => entry.id === attachmentId);
  assert.ok(attachment);
  assert.equal(attachment.filename, filename);

  const user = await postOk(s, 'users', admin, {
    name: '変更前 氏名', email: `before-${crypto.randomUUID().slice(0, 6)}@example.test`,
    role: 'requester',
  });
  const newEmail = `after-${crypto.randomUUID().slice(0, 6)}@example.test`;
  await postOk(s, `users/${user.targetId}`, admin, {
    version: 1, name: '変更後 氏名', email: newEmail, job_title: '新しい役職',
  }, 'PATCH');
  const userEventId = await latestEvent(s, 'user.update', user.targetId);
  const userEvent = (await getOk(s, `audit?id=${userEventId}`, admin))
    .events.find((entry) => entry.event_id === userEventId);
  const userDetail = JSON.parse(userEvent.detail);
  assert.deepEqual(userDetail.changedFields, ['name', 'email', 'job_title']);
  assert.equal(userDetail.before.name, undefined);
  assert.equal(userDetail.after.email, undefined);
  assert.equal(userDetail.before.department, null);
  assert.equal(userDetail.after.active, true);

  const asset = await postOk(s, 'assets', admin, {
    assetTag: `AUDIT-FIELD-${crypto.randomUUID().slice(0, 6)}`, name: '変更前の資産',
    category: 'other', status: 'in_stock', groupId: 'helpdesk',
  });
  await postOk(s, `assets/${asset.targetId}`, admin, {
    version: 1, name: '変更後の資産', location: '新しい設置場所', notes: '新しい備考',
    category: 'service', criticality: 'medium',
  }, 'PATCH');
  const assetEventId = await latestEvent(s, 'asset.update', asset.targetId);
  const assetEvent = (await getOk(s, `audit?id=${assetEventId}`, admin))
    .events.find((entry) => entry.event_id === assetEventId);
  const assetDetail = JSON.parse(assetEvent.detail);
  assert.deepEqual(assetDetail.changes.name, { changed: true });
  assert.deepEqual(assetDetail.changes.location, { changed: true });
  assert.deepEqual(assetDetail.changes.notes, { changed: true });
  assert.deepEqual(assetDetail.changes.category, { from: 'other', to: 'service' });
  assert.deepEqual(assetDetail.changes.criticality, { from: null, to: 'medium' });
});

test('legacy rows are redacted on read without rewriting stored rows', { timeout: 120_000 }, async (t) => {
  const s = await site(t, 'alpha', {});
  const admin = await s.login('admin');
  const marker = `山田 太郎 taro.yamada+66@example.test 請求書-${crypto.randomUUID().slice(0, 8)}.pdf`;
  const now = new Date().toISOString();
  const insert = async (action, detail, targetId = crypto.randomUUID()) => {
    const eventId = crypto.randomUUID();
    await s.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,?,?,'hash',?,?,?)`)
      .bind(eventId, crypto.randomUUID(), action, targetId, JSON.stringify(detail),
        crypto.randomUUID(), now).run();
    return { eventId, targetId };
  };
  const rows = [
    await insert('attachment.upload', { filename: marker, targetType: 'ticket', targetId: 't' }),
    await insert('asset.create', {
      assetTag: marker, name: marker, status: 'in_stock', group: 'helpdesk',
      equipment: { kind: 'pc', product: marker, department: marker },
    }),
    await insert('asset.update', {
      version: 2, fingerprint: 'patch-v1',
      changes: {
        name: { from: marker, to: marker },
        location: { from: marker, to: marker },
        notes: { from: marker, to: marker },
        category: { from: 'other', to: 'device' },
        status: { from: 'in_stock', to: 'in_use' },
      },
    }),
    await insert('asset.lifecycle.return', { assetId: 'asset-1', location: marker, holder: 'requester' }),
    await insert('equipment.withdraw', {
      assetId: 'asset-1', kind: 'pc', from: 'received', to: 'withdrawn',
      previousLocation: marker, location: marker, previousDepartment: marker,
      assignedDepartment: '総務',
    }),
    await insert('inventory.verify', {
      campaign: 'campaign-1', revision: 1, from: 'physical',
      previous: { tag: marker, location: marker, product: marker, serial: marker, department: marker, holder: 'requester', group: 'helpdesk', status: 'in_stock', kind: 'pc', active: 1, personDept: '総務', version: 1 },
      current: { tag: marker, location: marker, product: marker, serial: marker, department: marker, holder: 'requester', group: 'helpdesk', status: 'in_stock', kind: 'pc', active: 1, personDept: '総務', version: 1 },
    }),
    await insert('inventory.apply', {
      move: 7,
      before: { tag: marker, location: marker, product: marker, serial: marker, department: marker, holder: 'requester', group: 'helpdesk', status: 'in_use', kind: 'pc', active: 1, personDept: '総務', version: 1 },
      proposal: { holder: 'requester', department: '総務', location: marker, group: 'helpdesk', holderVersion: 1, active: 1 },
    }),
    await insert('label.create', { name: marker, color: '#467DB0' }),
    await insert('ticket.labels', { added: [marker], removed: [marker], created: [marker] }),
    await insert('user.update', {
      before: { name: marker, email: marker, department: '総務', job_title: marker, role: 'requester', active: true, manager_id: null, group_ids: ['helpdesk'] },
      after: { name: marker, email: marker, department: 'IT', job_title: marker, role: 'agent', active: true, manager_id: 'manager', group_ids: ['helpdesk'] },
    }),
    await insert('profile.update', {
      before: { name: marker, email: marker, job_title: marker, language: 'ja' },
      after: { name: marker, email: marker, job_title: marker, language: 'en' },
    }),
    await insert('group.update', {
      before: { name: marker, active: true, member_ids: ['agent'] },
      after: { name: marker, active: false, member_ids: ['agent', 'requester'] },
    }),
    await insert('department.create', { after: { name: marker, parent_id: null, head_user_id: null } }),
    await insert('governance.review.create', { reviewId: 'review-1', title: marker, periodFrom: now, periodTo: now, supervisorId: 'agent' }),
    await insert('license.create', { name: marker, group: 'helpdesk', seats: 2, costPerSeat: 100, billing: 'monthly', renewsOn: '2030-01-01' }),
    await insert('license.release', { seatId: 'seat-1', userId: 'requester', reason: 'returned', license: marker }),
    await insert('outage.create', { title: marker, group: 'helpdesk', published: 1, sourceTicketId: null }),
    await insert('reply_template.create', { scope: 'group', groupId: 'helpdesk', title: marker }),
    await insert('schedule.create', { name: marker, kind: 'recurring', group: 'helpdesk', nextRunAt: now }),
    await insert('integration.idp.assertion.issue', { issuer: 'urn:surf:local:idp', subject: marker, audience: marker, redirectUri: marker, expiresAt: 1 }),
    await insert('integration.job.create', { source: 'okta', kind: 'asset.sync', operationKey: marker, externalId: marker }),
    await insert('integration.scim.sync', { summary: JSON.stringify({ users: [{ externalId: marker, localId: 'user-1', action: 'created' }] }) }),
    await insert('integration.email.ticket.create', { source: 'email', externalMessageId: marker, category: 'other' }),
    await insert('user.first_admin', {
      mode: 'create', after: { name: marker, email: marker, role: 'admin', active: true },
      executor: marker, approver: marker, reasonRecorded: true,
    }),
    await insert('ticket.create', {
      status: 'open', group: 'helpdesk', kind: 'incident',
      intake: { topic: 'network', application: marker, contact: marker, path: ['ネットワーク'], version: '1' },
    }),
    await insert('catalog.submit', { item: 'pc-loan', reason: 'manager_unavailable' }),
    await insert('user.identity.update', {
      before: { issuer: 'https://idp.example.test', subject: 'sub-old' },
      after: { issuer: 'https://idp.example.test', subject: 'sub-new' },
      reasonRecorded: true,
    }),
    await insert('notification.preference.update', {
      before: [{ kind: 'email', email: true, slack: false, teams: false }],
      after: [{ kind: 'email', email: false, slack: true, teams: false }],
      name: marker, count: 2,
    }),
    await insert('unknown.free.text', {
      filename: marker, title: marker, name: marker, email: marker, job_title: marker,
      displayName: marker, label: marker, location: marker, product: marker, contact: marker,
      assetTag: marker, license: marker, subject: marker, body: marker, description: marker,
      text: marker, message: marker, notes: marker, query: marker, q: marker, error: marker,
      nested: { name: marker }, safeCount: 3, safeFlag: true,
    }),
    await insert('work.job.retry', {
      ticketId: 'ticket-1', jobId: 'job-1', previousError: marker, hadError: true,
    }),
    await insert('change.create', { changeId: 'change-1', approver: 'manager', reviewer: 'agent' }),
    await insert('ticket.labels', { added: marker, removed: '[]', created: '[]' }),
    await insert('automation.legacy', { ruleId: 'rule-1', ruleName: marker }),
  ];
  const storedBefore = (await s.db.prepare('SELECT * FROM operations ORDER BY event_id').all()).results;
  const allAudit = await getOk(s, 'audit', admin);
  assert.equal(JSON.stringify(allAudit).includes(marker), false, 'marker leaked in audit list');
  const byId = new Map();
  for (const row of rows) {
    const response = await getOk(s, `audit?id=${row.eventId}`, admin);
    assert.equal(JSON.stringify(response).includes(marker), false,
      `marker leaked in legacy audit event ${row.eventId}`);
    const event = response.events.find((entry) => entry.event_id === row.eventId);
    assert.ok(event, `legacy event missing: ${row.eventId}`);
    byId.set(row.eventId, JSON.parse(event.detail));
  }
  const storedAfter = (await s.db.prepare('SELECT * FROM operations ORDER BY event_id').all()).results;
  assert.deepEqual(storedAfter, storedBefore, 'audit read must not rewrite legacy rows');

  const details = rows.map((row) => byId.get(row.eventId));
  const eventOf = (index) => details[index];
  assert.ok(eventOf(0).redactedFields.includes('filename'));
  assert.equal(eventOf(1).assetTag, undefined);
  assert.equal(eventOf(1).equipment.product, undefined);
  assert.equal(eventOf(1).equipment.department, undefined);
  assert.deepEqual(eventOf(2).changes.name, { changed: true });
  assert.deepEqual(eventOf(2).changes.location, { changed: true });
  assert.deepEqual(eventOf(2).changes.category, { from: 'other', to: 'device' });
  assert.deepEqual(eventOf(2).changes.status, { from: 'in_stock', to: 'in_use' });
  assert.equal(eventOf(3).location, undefined);
  assert.equal(eventOf(4).previousLocation, undefined);
  assert.equal(eventOf(4).previousDepartment, undefined);
  assert.equal(eventOf(4).assignedDepartment, '総務');
  assert.equal(eventOf(5).previous.tag, undefined);
  assert.equal(eventOf(5).current.location, undefined);
  assert.equal(eventOf(5).previous.personDept, '総務');
  assert.equal(eventOf(6).before.location, undefined);
  assert.equal(eventOf(6).before.personDept, '総務');
  assert.equal(eventOf(6).proposal.location, undefined);
  assert.equal(eventOf(6).proposal.department, '総務');
  assert.equal(eventOf(7).name, undefined);
  assert.deepEqual(eventOf(8).added, []);
  assert.deepEqual(eventOf(8).removed, []);
  assert.deepEqual(eventOf(8).created, []);
  assert.ok(eventOf(8).redactedFields.includes('added'));
  assert.equal(eventOf(9).before.name, undefined);
  assert.equal(eventOf(9).after.email, undefined);
  assert.equal(eventOf(9).before.department, '総務');
  assert.equal(eventOf(9).after.department, 'IT');
  assert.equal(eventOf(9).before.group_ids[0], 'helpdesk');
  assert.equal(eventOf(10).before.language, 'ja');
  assert.equal(eventOf(10).after.language, 'en');
  assert.equal(eventOf(10).before.name, undefined);
  assert.equal(eventOf(11).before.name, undefined);
  assert.equal(eventOf(11).after.active, false);
  assert.deepEqual(eventOf(11).after.member_ids, ['agent', 'requester']);
  assert.equal(eventOf(12).after.name, undefined);
  assert.equal(eventOf(12).after.head_user_id, null);
  assert.equal(eventOf(13).title, undefined);
  assert.equal(eventOf(13).reviewId, 'review-1');
  assert.equal(eventOf(14).name, undefined);
  assert.equal(eventOf(15).license, undefined);
  assert.equal(eventOf(15).reason, 'returned');
  assert.equal(eventOf(15).seatId, 'seat-1');
  assert.equal(eventOf(16).title, undefined);
  assert.equal(eventOf(17).title, undefined);
  assert.equal(eventOf(18).name, undefined);
  assert.equal(eventOf(19).issuer, 'urn:surf:local:idp');
  assert.equal(eventOf(19).subject, undefined);
  assert.equal(eventOf(19).audience, undefined);
  assert.equal(eventOf(19).redirectUri, undefined);
  assert.equal(eventOf(20).operationKey, undefined);
  assert.equal(eventOf(20).externalId, undefined);
  assert.equal(eventOf(21).summary, undefined);
  assert.equal(eventOf(22).externalMessageId, undefined);
  assert.equal(eventOf(22).source, 'email');
  assert.equal(eventOf(23).after.name, undefined);
  assert.equal(eventOf(23).after.role, 'admin');
  assert.equal(eventOf(23).executor, undefined);
  assert.equal(eventOf(23).approver, undefined);
  assert.equal(eventOf(24).intake.application, undefined);
  assert.equal(eventOf(24).intake.contact, undefined);
  assert.equal(eventOf(24).intake.topic, 'network');
  assert.equal(eventOf(25).reason, 'manager_unavailable');
  assert.deepEqual(eventOf(26).before, { issuer: 'https://idp.example.test', subject: 'sub-old' });
  assert.deepEqual(eventOf(26).after, { issuer: 'https://idp.example.test', subject: 'sub-new' });
  assert.equal(eventOf(27).before[0].email, true);
  assert.equal(eventOf(27).after[0].email, false);
  assert.equal(eventOf(27).name, undefined);
  assert.equal(eventOf(27).count, 2);
  assert.equal(eventOf(28).filename, undefined);
  assert.equal(eventOf(28).query, undefined);
  assert.equal(eventOf(28).q, undefined);
  assert.equal(eventOf(28).error, undefined);
  assert.equal(eventOf(28).nested.name, undefined);
  assert.equal(eventOf(28).safeCount, 3);
  assert.equal(eventOf(28).safeFlag, true);
  assert.equal(eventOf(29).previousError, undefined);
  assert.equal(eventOf(29).hadError, true);
  assert.equal(eventOf(29).ticketId, 'ticket-1');
  assert.ok(eventOf(29).redactedFields.includes('previousError'));
  assert.equal(eventOf(30).approver, 'manager');
  assert.equal(eventOf(30).redactedFields, undefined);
  assert.equal(eventOf(31).added, undefined);
  assert.deepEqual(eventOf(31).removed, []);
  assert.equal(eventOf(32).ruleId, 'rule-1');
  assert.equal(eventOf(32).ruleName, undefined);
});

test('ticket screens keep the entered application for new and older tickets', { timeout: 120_000 }, async (t) => {
  const s = await site(t, 'alpha', { intake: true });
  const [admin, requester] = await Promise.all(['admin', 'requester'].map((persona) => s.login(persona)));
  const application = `山田 太郎 専用ツール ${crypto.randomUUID().slice(0, 8)}`;
  const created = await postOk(s, 'tickets', requester, {
    title: '起動しない', description: '起動しない', intakeVersion: '1', topic: 'app', application, impact: 2, urgency: 2,
  });
  const id = created.ticket.id;
  const shown = async () => {
    const { intake } = (await getOk(s, `tickets/${id}`, requester)).ticket;
    return typeof intake === 'string' ? JSON.parse(intake) : intake;
  };
  const detail = async () => JSON.parse(await s.db.prepare(
    "SELECT detail FROM operations WHERE action = 'ticket.create' AND target_id = ?").bind(id).first('detail'));
  const saved = await shown();
  assert.equal(saved.application, application);
  const stored = await detail();
  assert.equal(JSON.stringify(stored).includes(application), false);
  assert.equal(stored.intake.topic, 'app');

  // Before ticket_intakes, the whole snapshot was in the audit detail.
  const trigger = await s.db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'no_operation_update'").first('sql');
  await s.db.batch([
    s.db.prepare('DROP TRIGGER no_operation_update'),
    s.db.prepare("UPDATE operations SET detail = ? WHERE action = 'ticket.create' AND target_id = ?")
      .bind(JSON.stringify({ ...stored, intake: saved }), id),
    s.db.prepare(trigger),
    s.db.prepare('DELETE FROM ticket_intakes WHERE ticket_id = ?').bind(id),
  ]);
  assert.deepEqual(await shown(), saved);
  const audit = await getOk(s, `audit?q=${id}`, admin);
  assert.ok(audit.events.some((event) => event.action === 'ticket.create'));
  assert.equal(JSON.stringify(audit).includes(application), false);
});

test('legacy receipts replay with the same result', { timeout: 120_000 }, async (t) => {
  const s = await site(t, 'alpha', {});
  const admin = await s.login('admin');
  const digest = async (action, input) => {
    const bytes = await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(JSON.stringify([action, input])));
    return Buffer.from(bytes).toString('hex');
  };
  // Legacy asset.update receipt (full merged-row fingerprint).
  const asset = await postOk(s, 'assets', admin, {
    assetTag: 'LEGACY-1', name: 'legacy-old', category: 'device', status: 'in_stock',
    groupId: 'helpdesk',
  });
  const assetId = asset.targetId;
  const legacyKey = crypto.randomUUID();
  const legacyInput = [
    assetId, 1, 'legacy-new', 'device', 'in_stock', 'helpdesk', null, null, null, null,
  ];
  await s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    crypto.randomUUID(), 'admin', legacyKey, 'asset.update', assetId,
    await digest('asset.update', legacyInput), crypto.randomUUID(), new Date().toISOString(),
    JSON.stringify({
      version: 2,
      changes: { name: { from: 'legacy-old', to: 'legacy-new' } },
    }),
  ).run();
  await s.db.prepare(`UPDATE assets SET name = 'legacy-new', version = 2, updated_at = ? WHERE id = ?`)
    .bind(new Date().toISOString(), assetId).run();
  await postOk(s, `assets/${assetId}`, admin, {
    version: 2, notes: 'after-legacy',
  }, 'PATCH');
  const assetReplay = await postOk(s, `assets/${assetId}`, admin, {
    version: 1, name: 'legacy-new',
  }, 'PATCH', legacyKey);
  assert.equal(assetReplay.replay, true);
  assert.equal(assetReplay.version, 2);
  const savedAsset = await getOk(s, `assets/${assetId}`, admin);
  assert.equal(savedAsset.asset.name, 'legacy-new');
  assert.equal(savedAsset.asset.notes, 'after-legacy');
  const conflict = await s.call(`assets/${assetId}`, admin, {
    version: 1, name: 'legacy-other',
  }, 'PATCH', legacyKey);
  assert.equal(conflict.status, 409);

  // Legacy user.update receipt (old input without the newer department/group fields).
  const user = await postOk(s, 'users', admin, {
    name: '旧式 利用者', email: `legacy-${crypto.randomUUID().slice(0, 6)}@example.test`,
    role: 'requester',
  });
  const userId = user.targetId;
  const userKey = crypto.randomUUID();
  const userLegacyInput = [
    userId, 1, '旧式 更新', null, null, null, null, null, null, [], null,
  ];
  await s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    crypto.randomUUID(), 'admin', userKey, 'user.update', userId,
    await digest('user.update', userLegacyInput), crypto.randomUUID(), new Date().toISOString(),
    JSON.stringify({
      before: { name: '旧式 利用者', email: 'old', department: null, job_title: null, role: 'requester', active: true, manager_id: null, group_ids: [] },
      after: { name: '旧式 更新', email: 'old', department: null, job_title: null, role: 'requester', active: true, manager_id: null, group_ids: [] },
    }),
  ).run();
  await s.db.prepare(`UPDATE users SET name = '旧式 更新', version = 2 WHERE id = ?`).bind(userId).run();
  const userReplay = await postOk(s, `users/${userId}`, admin, {
    version: 1, name: '旧式 更新',
  }, 'PATCH', userKey);
  assert.equal(userReplay.replay, true);
  assert.equal(userReplay.user.name, '旧式 更新');
  const savedUser = await getOk(s, `users/${userId}`, admin);
  assert.equal(savedUser.user.name, '旧式 更新');
  assert.equal(savedUser.user.version, 2);
});

function skipComment(source, index) {
  if (source.startsWith('//', index)) {
    const end = source.indexOf('\n', index + 2);
    return end < 0 ? source.length : end + 1;
  }
  if (source.startsWith('/*', index)) {
    const end = source.indexOf('*/', index + 2);
    return end < 0 ? source.length : end + 2;
  }
  return index;
}

function scanBalanced(source, index, open, close) {
  let depth = 0;
  for (let cursor = index; cursor < source.length;) {
    const char = source[cursor];
    const comment = skipComment(source, cursor);
    if (comment !== cursor) { cursor = comment; continue; }
    if (char === '\'' || char === '"') {
      cursor += 1;
      while (cursor < source.length) {
        if (source[cursor] === '\\') { cursor += 2; continue; }
        if (source[cursor] === char) { cursor += 1; break; }
        cursor += 1;
      }
      continue;
    }
    if (char === '`') {
      cursor += 1;
      while (cursor < source.length) {
        if (source[cursor] === '\\') { cursor += 2; continue; }
        if (source[cursor] === '$' && source[cursor + 1] === '{') {
          cursor = scanBalanced(source, cursor + 1, '{', '}');
          continue;
        }
        if (source[cursor] === '`') { cursor += 1; break; }
        cursor += 1;
      }
      continue;
    }
    if (char === open) depth += 1;
    if (char === close) {
      depth -= 1;
      if (depth === 0) return cursor + 1;
    }
    cursor += 1;
  }
  return source.length;
}

function splitTopLevel(text) {
  const parts = [];
  let start = 0;
  let depth = 0;
  for (let cursor = 0; cursor < text.length;) {
    const char = text[cursor];
    const comment = skipComment(text, cursor);
    if (comment !== cursor) { cursor = comment; continue; }
    if (char === '\'' || char === '"' || char === '`') {
      if (char === '`') {
        // Short template literals in these argument lists contain no commas
        // except inside ${...}; skip the whole literal via scanBalanced-like walk.
        cursor += 1;
        while (cursor < text.length) {
          if (text[cursor] === '\\') { cursor += 2; continue; }
          if (text[cursor] === '$' && text[cursor + 1] === '{') {
            cursor = scanBalanced(text, cursor + 1, '{', '}');
            continue;
          }
          if (text[cursor] === '`') { cursor += 1; break; }
          cursor += 1;
        }
        continue;
      }
      cursor += 1;
      while (cursor < text.length) {
        if (text[cursor] === '\\') { cursor += 2; continue; }
        if (text[cursor] === char) { cursor += 1; break; }
        cursor += 1;
      }
      continue;
    }
    if ('([{'.includes(char)) depth += 1;
    else if (')]}'.includes(char)) depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, cursor));
      start = cursor + 1;
    }
    cursor += 1;
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function objectProperties(source) {
  const open = source.indexOf('{');
  if (open < 0) return null;
  const end = scanBalanced(source, open, '{', '}');
  if (end !== source.length) return null;
  const properties = new Map();
  for (const segment of splitTopLevel(source.slice(open + 1, end - 1))) {
    let colon = -1;
    let depth = 0;
    for (let cursor = 0; cursor < segment.length;) {
      const char = segment[cursor];
      if (char === '\'' || char === '"' || char === '`') {
        const quote = char;
        cursor += 1;
        while (cursor < segment.length) {
          if (segment[cursor] === '\\') { cursor += 2; continue; }
          if (segment[cursor] === quote) { cursor += 1; break; }
          cursor += 1;
        }
        continue;
      }
      if ('([{'.includes(char)) depth += 1;
      else if (')]}'.includes(char)) depth -= 1;
      else if (char === ':' && depth === 0) { colon = cursor; break; }
      cursor += 1;
    }
    if (colon < 0) {
      const key = segment.trim();
      if (/^[A-Za-z_$][\w$]*$/.test(key)) properties.set(key, key);
      continue;
    }
    let key = segment.slice(0, colon).trim();
    if ((key.startsWith('\'') && key.endsWith('\'')) ||
        (key.startsWith('"') && key.endsWith('"'))) key = key.slice(1, -1);
    properties.set(key, segment.slice(colon + 1).trim());
  }
  return properties;
}

function stripInterpolations(text) {
  let result = '';
  for (let cursor = 0; cursor < text.length;) {
    if (text[cursor] === '$' && text[cursor + 1] === '{') {
      cursor = scanBalanced(text, cursor + 1, '{', '}');
      result += '?';
      continue;
    }
    result += text[cursor];
    cursor += 1;
  }
  return result;
}

function sqlJsonKeys(sql) {
  const keys = [];
  const lower = sql.toLowerCase();
  let from = 0;
  while (true) {
    const at = lower.indexOf('json_object(', from);
    if (at < 0) break;
    const open = at + 'json_object'.length;
    // SQL literals are single-quoted and use doubled quotes as escapes.
    let cursor = open + 1;
    let depth = 1;
    while (cursor < sql.length && depth > 0) {
      if (sql[cursor] === '\'') {
        cursor += 1;
        while (cursor < sql.length) {
          if (sql[cursor] === '\'' && sql[cursor + 1] === '\'') { cursor += 2; continue; }
          if (sql[cursor] === '\'') { cursor += 1; break; }
          cursor += 1;
        }
        continue;
      }
      if (sql[cursor] === '(') depth += 1;
      else if (sql[cursor] === ')') depth -= 1;
      cursor += 1;
    }
    const args = splitTopLevel(sql.slice(open + 1, cursor - 1));
    for (let index = 0; index < args.length; index += 2) {
      const match = /^'((?:[^']|'')*)'$/.exec(args[index]);
      if (match) keys.push(match[1].replaceAll("''", "'"));
    }
    from = cursor;
  }
  const jsonSet = /json_set\s*\(/gi;
  let setMatch;
  while ((setMatch = jsonSet.exec(sql))) {
    const open = setMatch.index + setMatch[0].length - 1;
    let cursor = open + 1;
    let depth = 1;
    while (cursor < sql.length && depth > 0) {
      if (sql[cursor] === '\'') {
        cursor += 1;
        while (cursor < sql.length) {
          if (sql[cursor] === '\'' && sql[cursor + 1] === '\'') { cursor += 2; continue; }
          if (sql[cursor] === '\'') { cursor += 1; break; }
          cursor += 1;
        }
        continue;
      }
      if (sql[cursor] === '(') depth += 1;
      else if (sql[cursor] === ')') depth -= 1;
      cursor += 1;
    }
    for (const arg of splitTopLevel(sql.slice(open + 1, cursor - 1)).slice(1)) {
      const path = /^'\$\.([A-Za-z0-9_]+)'$/.exec(arg.trim());
      if (path) keys.push(path[1]);
    }
  }
  // JSON object literals passed as SQL text, e.g. '{"name":"x"}'.
  for (const match of sql.matchAll(/\{[^{}]*\}/g)) {
    for (const key of match[0].matchAll(/"([A-Za-z_][\w]*)"\s*:/g)) keys.push(key[1]);
  }
  return keys;
}

function objectLiteralKeys(text, keys) {
  for (let cursor = 0; cursor < text.length;) {
    const open = text.indexOf('{', cursor);
    if (open < 0) return;
    const end = scanBalanced(text, open, '{', '}');
    const block = text.slice(open + 1, end - 1);
    for (const segment of splitTopLevel(block)) {
      if (segment.startsWith('...')) {
        objectLiteralKeys(segment.slice(3), keys);
        continue;
      }
      let colon = -1;
      let depth = 0;
      for (let index = 0; index < segment.length;) {
        const char = segment[index];
        if (char === '\'' || char === '"' || char === '`') {
          const quote = char;
          index += 1;
          while (index < segment.length) {
            if (segment[index] === '\\') { index += 2; continue; }
            if (segment[index] === quote) { index += 1; break; }
            index += 1;
          }
          continue;
        }
        if ('([{'.includes(char)) depth += 1;
        else if (')]}'.includes(char)) depth -= 1;
        else if (char === ':' && depth === 0) { colon = index; break; }
        index += 1;
      }
      if (colon < 0) {
        const name = segment.trim();
        if (/^[A-Za-z_$][\w$]*$/.test(name)) keys.push(name);
        continue;
      }
      let name = segment.slice(0, colon).trim();
      if ((name.startsWith('\'') && name.endsWith('\'')) ||
          (name.startsWith('"') && name.endsWith('"'))) name = name.slice(1, -1);
      if (/^[A-Za-z_$][\w$]*$/.test(name)) keys.push(name);
      objectLiteralKeys(segment.slice(colon + 1), keys);
    }
    cursor = end;
  }
}

function jsonStringifyArguments(text) {
  const args = [];
  let from = 0;
  while (true) {
    const at = text.indexOf('JSON.stringify(', from);
    if (at < 0) break;
    const open = at + 'JSON.stringify'.length;
    const end = scanBalanced(text, open, '(', ')');
    args.push(text.slice(open + 1, end - 1).trim());
    from = end;
  }
  return args;
}

function singleLiteral(source) {
  const quote = source[0];
  if (!'\'"`'.includes(quote)) return null;
  let cursor = 1;
  while (cursor < source.length) {
    const char = source[cursor];
    if (char === '\\') { cursor += 2; continue; }
    if (quote === '`' && char === '$' && source[cursor + 1] === '{') {
      cursor = scanBalanced(source, cursor + 1, '{', '}');
      continue;
    }
    if (char === quote) return cursor === source.length - 1 ? source.slice(1, cursor) : null;
    cursor += 1;
  }
  return null;
}

test('operations writes never add free-text keys (static)', async () => {
  const files = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith('.ts')) files.push(path);
    }
  }
  await walk(join(root, 'src'));
  for (const name of await readdir(join(root, 'local'))) {
    if (name.endsWith('.mjs')) files.push(join(root, 'local', name));
  }
  const suspicious = new Set([
    'filename', 'title', 'name', 'email', 'job_title', 'displayName', 'label',
    'location', 'product', 'contact', 'assetTag', 'license', 'subject', 'body',
    'description', 'text', 'message', 'notes', 'application', 'address', 'phone',
    'executor', 'approver', 'audience', 'redirectUri', 'externalId', 'operationKey',
    'serial', 'serialNumber', 'tag', 'vendor', 'query', 'q', 'error', 'previousError',
    'cause',
  ]);
  // Every other key must be listed here, so a new audit key always needs a
  // decision. List only IDs, fixed choices, hashes, counts, dates and booleans
  // (department is kept for the read-hold trigger; see README).
  const known = new Set(`
    action active actorId added after alertLeadMinutes answer approvalId approverId articleId articles
    assetCount assetId assets assignedDepartment assignee assigneeId attachmentId attachments attempt attempts
    authority automatic automation backoutId baseRevision baseVersion before billing body_sha256
    businessDays byteSize campaign candidates catalogRevision category certificatesVerified changeId changed
    changedFields changes channel checkCount checksum citedReplies client color conflictCount conflictIds
    contentDigest contentHash contentType contentVersion contractId correctionOf costPerSeat count coverage
    coverageResolved coverageTotal create created current deactivated decision decisionCount decisionId
    delegateId delegatedFrom delegatorId department departmentChanged disabled draftId draftReview
    draftVersion effort enabled end endpoint endsAt escalationAfterMinutes escalationGroupId eventId
    expiresAt external externalChanges fault feedback fields finding fingerprint followUp followupCandidates
    format from fromActive fromAssignee fromBilling fromCostPerSeat fromDraftVersion fromGroup fromPublished
    fromRenewsOn fromRevision fromSeats fromState fromStatus fromVersion fulfillment grantId group groupId
    groups hadError handover hash head_user_id holder holidays impact inputHash installed intake invalid
    issueEventId issuer item job jobId kind labels language lastTicket limit locationChanged logFrom logTo mailed
    maxAttempts memberIds mode model month move nextRunAt occurrence operation ordinal otherAssetId outageId
    outcome owner parent_id passed periodFrom periodTo policyFollowUp previous previousLink previousStatus
    priorities priority privateAttachments privateNote privateReplies productChanged proposal proposalId
    provider public publicReplies publication published publisher rating reason refreshed rejected relatedId
    reminderDay removed renewsOn replied replies replyId reportId requestId requesterId resolved
    restoredFrom result resultChecksum resultId resultSha256 return reviewId reviewer reviewerId revision
    routeDigest routeVersion routingSource rows rules runs scope seatId seats sequence serialChanged sha sha256
    shiftDays skipped slaProfile snapshotHash source sourceId sourceNumber sourceTicketId sources stage
    stagingKey standInId start started startedAt startsAt state status step stepIndex stepKey steps
    subjectCount subjectId suggestionId summaryHash supervisorId tagChanged tagsChanged target targetId
    targetNumber targetType tasks ticketId ticketNumber titleChanged to total transition type unchanged
    unknownAssignee unknownGroup update updateId updated urgency user userId verdict version viewer visibility
    erasedUsers erasedUserRows temporary warnings withheld workTicketId workflowDigest workflowRevision workflowState yearEndClosure
  `.trim().split(/\s+/));
  const seenKnown = new Set();
  // Literal exceptions are keyed by file, action (when static), key and reason.
  const allowed = [
    {
      file: 'src/assist-monitor.ts', action: 'automation.assist.review', key: 'cause',
      reason: 'fixed choice enum knowledge|routing|policy|expected|unknown',
    },
    {
      file: 'src/changes.ts', action: 'change.create', key: 'approver',
      reason: 'approver user ID under the existing field name',
    },
    {
      file: 'src/changes.ts', action: 'change.submit', key: 'approver',
      reason: 'approver user ID under the existing field name',
    },
  ];
  // Dynamic JSON.stringify(variable) detail expressions cannot be key-scanned
  // statically. Every one is listed with the builder that sanitizes it and the
  // runtime test that exercises it.
  const dynamicExceptions = [
    {
      file: 'src/retention.ts', action: 'retention.run',
      pattern: 'detail: detailSql, detailArgs: detailArgs',
      reason: 'fixed retention kinds with counted/deleted numbers only; covered by test/retention-lifecycle.test.mjs',
    },
    {
      file: 'src/retention-delete.ts', action: 'retention.delete',
      pattern: 'detail: detail, detailArgs: detailArgs',
      reason: 'fixed retention kind counts and files count only; covered by test/retention-delete.test.mjs',
    },
    {
      file: 'src/directory.ts', action: 'user.create',
      pattern: "detail: '?', detailArgs: [JSON.stringify(detail)]",
      reason: 'detail is built with only department/role/active/manager/group ids/external_id; covered by free text runtime test',
    },
    {
      file: 'src/directory.ts', action: 'user.update',
      pattern: "detail: '?', detailArgs: [JSON.stringify(detail)]",
      reason: 'before/after are reduced to department/role/active/manager/group ids/external_id by auditDirectoryUser; covered by free text runtime test',
    },
    {
      file: 'src/directory.ts', action: 'user.identity.update',
      pattern: "detail: '?', detailArgs: [JSON.stringify(detail)]",
      reason: 'only issuer/subject IDs and reasonRecorded boolean; covered by test/user-identity.test.mjs',
    },
    {
      file: 'src/directory.ts', action: 'group.create',
      pattern: "detail: '?', detailArgs: [JSON.stringify(detail)]",
      reason: 'only active boolean, member ids and changed field names; covered by free text runtime test',
    },
    {
      file: 'src/directory.ts', action: 'group.update',
      pattern: "detail: '?', detailArgs: [JSON.stringify(detail)]",
      reason: 'before/after are reduced by auditDirectoryGroup to active/member ids; covered by free text runtime test',
    },
  ];
  const dynamicAllowed = new Map(dynamicExceptions.map((entry) =>
    [`${entry.file}|${entry.action}|${entry.pattern}`, entry]));
  const dynamicCommits = [
    {
      file: 'src/draft-submission.ts', pattern: 'command',
      reason: 'commitSubmission passes the already inspected caller command through when no draft is attached; covered by catalog submission tests',
    },
    {
      file: 'src/surveys.ts', pattern: 'version === null ?',
      reason: 'both branches write only active boolean and version number; covered by survey tests',
    },
  ];
  const seenDynamicCommits = new Set();
  const seenDynamic = new Set();
  const seenExceptions = new Set();
  let writes = 0;
  let exportWrites = 0;
  const directInserts = [];
  let mailWrites = 0;
  const problems = [];
  const recordDynamic = (relative, action, detail, detailArgs) => {
    const dynamicPattern = `detail: ${detail}, detailArgs: ${detailArgs ?? ''}`.replace(/\s+/g, ' ');
    const key = `${relative}|${action}|${dynamicPattern}`;
    if (!dynamicAllowed.has(key)) problems.push(`${relative} ${action}: unlisted dynamic detail ${dynamicPattern}`);
    else seenDynamic.add(key);
  };
  const inspectKeys = (relative, action, keys) => {
    for (const key of keys) {
      if (!suspicious.has(key)) {
        if (known.has(key)) seenKnown.add(key);
        else problems.push(`${relative} ${action}: unclassified audit key ${key}; confirm it never holds free text, then add it to known`);
        continue;
      }
      const exception = allowed.find((entry) =>
        entry.file === relative && entry.key === key && (!entry.action || entry.action === action));
      if (exception) seenExceptions.add(`${relative}|${action || '*'}|${key}`);
      else problems.push(`${relative} ${action}: free-text key ${key} in operations detail`);
    }
  };
  const inspectStringifyArgs = (relative, action, text) => {
    const args = jsonStringifyArguments(text);
    let dynamic = false;
    for (const arg of args) {
      if (!arg.startsWith('{')) {
        dynamic = true;
        continue;
      }
      const keys = [];
      objectLiteralKeys(arg, keys);
      inspectKeys(relative, action, keys);
    }
    return { hasArgs: args.length > 0, dynamic };
  };
  for (const file of files.sort()) {
    const source = await readFile(file, 'utf8');
    const relative = file.slice(root.length).replaceAll('\\', '/');
    if (relative === 'src/store.ts') {
      // The shared writer inserts command.detail from every commit() caller.
      directInserts.push({ file: relative, pattern: 'INSERT INTO operations' });
      continue;
    }
    // Direct operation inserts outside commit() are listed for runtime coverage.
    const insertPattern = /\bINSERT(?: OR [A-Z]+)? INTO operations\b/g;
    let insertMatch;
    while ((insertMatch = insertPattern.exec(source))) {
      directInserts.push({ file: relative, pattern: source.slice(insertMatch.index - 30, insertMatch.index + 180) });
    }
    // The mail receiver passes its detail object to its own operation writer.
    if (relative === 'src/integrations/email.ts') {
      for (const match of source.matchAll(/\bawait operationStatement\(/g)) {
        const open = match.index + match[0].length - 1;
        const args = splitTopLevel(source.slice(open + 1, scanBalanced(source, open, '(', ')') - 1));
        const action = args.find((arg) => arg.startsWith("'integration.email."));
        const detail = args.find((arg) => arg.startsWith('{'));
        if (!action || !detail) { problems.push(`${relative}: unreadable operationStatement call`); continue; }
        const keys = [];
        objectLiteralKeys(detail, keys);
        inspectKeys(relative, action.slice(1, -1), keys);
        mailWrites += 1;
      }
    }
    const callPattern = /\bcommit\s*\(/g;
    let callMatch;
    while ((callMatch = callPattern.exec(source))) {
      const before = source.slice(Math.max(0, callMatch.index - 30), callMatch.index);
      if (/\bfunction\s+$/.test(before)) continue;
      const open = callMatch.index + callMatch[0].lastIndexOf('(');
      const end = scanBalanced(source, open, '(', ')');
      const args = splitTopLevel(source.slice(open + 1, end - 1));
      if (args.length < 2) continue;
      const command = objectProperties(args[1]);
      if (!command) {
        const pattern = args[1].replace(/\s+/g, ' ');
        const exception = dynamicCommits.find((entry) =>
          entry.file === relative && pattern.startsWith(entry.pattern));
        if (exception) seenDynamicCommits.add(`${relative}|${exception.pattern}`);
        else problems.push(`${relative}: unlisted dynamic commit ${pattern.slice(0, 120)}`);
        continue;
      }
      writes += 1;
      const actionRaw = command.get('action') ?? '';
      const actionMatch = /^['"`]([^'"`$]+)['"`]$/.exec(actionRaw);
      let action = actionMatch ? actionMatch[1] : actionRaw.replace(/\s+/g, ' ').slice(0, 80);
      if (!actionMatch && /^[A-Za-z_$][\w$]*$/.test(actionRaw)) {
        const declared = new RegExp(
          `\\b(?:const|let)\\s+${actionRaw.replaceAll('$', '\\$')}\\s*=\\s*(['"\`])([^'"\`$]+)\\1`).exec(source);
        if (declared) action = declared[2];
      }
      const detailRaw = command.get('detail');
      if (detailRaw === undefined) continue;
      const detail = detailRaw.trim();
      const detailArgs = command.get('detailArgs') ?? '';
      const literal = singleLiteral(detail);
      if (literal !== null) {
        if (literal.trim() === '?' || literal.trim() === '') {
          const result = inspectStringifyArgs(relative, action, detailArgs);
          if (result.dynamic || !result.hasArgs) recordDynamic(relative, action, detail, detailArgs);
          continue;
        }
        const keys = sqlJsonKeys(stripInterpolations(literal));
        inspectKeys(relative, action, keys);
        if (keys.length === 0 && !literal.includes('json_object') && !literal.includes('json_set')) {
          recordDynamic(relative, action, detail, detailArgs);
        }
        continue;
      }
      if (detail.startsWith('{')) {
        const props = objectProperties(detail);
        if (props) {
          inspectKeys(relative, action, [...props.keys()]);
          continue;
        }
      }
      const keys = sqlJsonKeys(stripInterpolations(detail));
      inspectKeys(relative, action, keys);
      const stringify = inspectStringifyArgs(relative, action, detailArgs);
      if (stringify.dynamic || (keys.length === 0 && !stringify.hasArgs)) {
        recordDynamic(relative, action, detail, detailArgs);
      } else if (keys.length === 0 && !detail.includes('json_object') && !detail.includes('json_set')) {
        recordDynamic(relative, action, detail, detailArgs);
      }
    }
    const exportPattern = /\brecordExport\s*\(/g;
    let exportMatch;
    while ((exportMatch = exportPattern.exec(source))) {
      const before = source.slice(Math.max(0, exportMatch.index - 30), exportMatch.index);
      if (/\bfunction\s+$/.test(before)) continue;
      const open = exportMatch.index + exportMatch[0].lastIndexOf('(');
      const end = scanBalanced(source, open, '(', ')');
      const args = splitTopLevel(source.slice(open + 1, end - 1));
      if (args.length < 2) continue;
      const command = objectProperties(args[1]);
      if (!command) { problems.push(`${relative}: unreadable recordExport call`); continue; }
      const actionRaw = command.get('action') ?? '';
      const actionMatch = /^['"`]([^'"`$]+)['"`]$/.exec(actionRaw);
      const action = actionMatch ? actionMatch[1] : actionRaw;
      const detailRaw = command.get('detail');
      if (detailRaw === undefined) continue;
      const detail = detailRaw.trim();
      if (!detail.startsWith('{')) {
        problems.push(`${relative} ${action}: unreadable recordExport detail ${detail.slice(0, 80)}`);
        continue;
      }
      const keys = [];
      objectLiteralKeys(detail, keys);
      inspectKeys(relative, action, keys);
      exportWrites += 1;
    }
  }
  for (const key of known) {
    if (!seenKnown.has(key)) problems.push(`stale known audit key: ${key}`);
  }
  for (const entry of dynamicCommits) {
    if (!seenDynamicCommits.has(`${entry.file}|${entry.pattern}`)) {
      problems.push(`stale dynamic commit exception: ${entry.file} ${entry.pattern}`);
    }
  }
  for (const [key, entry] of dynamicAllowed) {
    if (!seenDynamic.has(key)) problems.push(`stale dynamic exception: ${entry.file} ${entry.action} ${entry.pattern}`);
  }
  for (const exception of allowed) {
    const key = `${exception.file}|${exception.action || '*'}|${exception.key}`;
    if (!seenExceptions.has(key)) problems.push(`stale exception: ${exception.file} ${exception.key}`);
  }
  // Direct operation inserts are allowed only at these sites, each with
  // runtime coverage elsewhere in the suite.
  const directCoverage = [
    { file: 'src/store.ts', reason: 'shared commit writer; covered by every runtime audit test' },
    { file: 'src/integrations/email.ts', reason: 'fixed source/category/replyId only; keys are checked above' },
    { file: 'src/delivery.ts', reason: 'fixed jobId/ticketId/checksum/boolean/mode only; covered by test/delivery.test.mjs' },
    { file: 'local/first-admin.mjs', reason: 'plan detail without name/email/executor; covered by test/first-admin.test.mjs' },
    { file: 'local/restore-access.mjs', reason: 'fixed counts, digests, backup ids and purposes; covered by test/restore-access.test.mjs' },
    { file: 'src/export-audit.ts', reason: 'single export audit writer; fixed detail keys are checked above and covered by test/export-audit.test.mjs' },
  ];
  const directFiles = new Set(directInserts.map((entry) => entry.file));
  for (const file of directFiles) {
    if (!directCoverage.some((entry) => entry.file === file)) {
      problems.push(`unlisted direct operations insert: ${file}`);
    }
  }
  for (const entry of directCoverage) {
    if (!directFiles.has(entry.file)) problems.push(`stale direct insert coverage: ${entry.file}`);
  }
  assert.equal(mailWrites, 2);
  assert.ok(writes > 20, `expected many operations writes, found ${writes}`);
  assert.ok(exportWrites >= 6, `expected export operations writes, found ${exportWrites}`);
  assert.equal(directInserts.length >= 4, true, 'expected direct operations inserts');
  assert.deepEqual([...new Set(problems)], []);
});
