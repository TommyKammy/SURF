import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createWorld, requestViaHttp } from './entrypoint-roles.support.mjs';

let world;

before(async () => { world = await createWorld(); });
after(async () => { if (world) await world.close(); });

function call(person, method, path) {
  const headers = { cookie: world.cookies.company[person] };
  if (method !== 'GET' && method !== 'HEAD') {
    headers.origin = world.companyOrigin;
    headers['idempotency-key'] = randomUUID();
  }
  return requestViaHttp(world.companyOrigin, method, path, headers, undefined, world.keepAlive);
}

async function signedDownload(person, targetType, targetId, attachmentId) {
  const base = `/api/v1/${targetType === 'ticket' ? 'tickets' : 'requests'}/${targetId}`
    + `/attachments/${attachmentId}/download`;
  const unsigned = await call(person, 'GET', base);
  assert.equal(unsigned.status, 403, `unsigned ${targetType} download must be refused`);
  assert.equal(JSON.parse(unsigned.text).code, 'DOWNLOAD_TOKEN_INVALID');
  const signed = await call(person, 'POST', base);
  assert.equal(signed.status, 200, `sign ${targetType}: ${signed.text.slice(0, 160)}`);
  const url = JSON.parse(signed.text).download.url;
  const before = await call(person, 'GET', url);
  assert.equal(before.status, 200, `signed ${targetType} download before loss: ${before.text.slice(0, 120)}`);
  assert.equal(before.text, 'fixture');
  return { base, url };
}

test('ticket signed attachment download revalidates permission for the same session', async () => {
  const membership = await world.companyApp.db.prepare(
    "SELECT group_id FROM memberships WHERE user_id = 'agent' AND group_id = 'helpdesk'",
  ).first();
  assert.ok(membership, 'agent helpdesk membership fixture exists');
  try {
    const { url } = await signedDownload(
      'agent', 'ticket', world.ids.ticket, world.ids.ticketAttachment,
    );
    await world.companyApp.db.prepare(
      "DELETE FROM memberships WHERE user_id = 'agent' AND group_id = 'helpdesk'",
    ).run();
    const me = await call('agent', 'GET', '/api/v1/me');
    assert.equal(me.status, 200, 'session stays valid after membership loss');
    const denied = await call('agent', 'GET', url);
    assert.equal(denied.status, 404, `revoked ticket download: ${denied.text.slice(0, 160)}`);
    assert.equal(JSON.parse(denied.text).code, 'NOT_FOUND');
  } finally {
    await world.companyApp.db.prepare(
      "INSERT OR IGNORE INTO memberships(user_id, group_id) VALUES ('agent', 'helpdesk')",
    ).run();
  }
});

test('request signed attachment download revalidates permission for the same session', async () => {
  const row = await world.companyApp.db.prepare(
    'SELECT manager_id FROM catalog_requests WHERE id = ?', world.ids.request,
  ).bind(world.ids.request).first();
  assert.ok(row, 'request fixture exists');
  try {
    const { url } = await signedDownload(
      'approver', 'request', world.ids.request, world.ids.requestAttachment,
    );
    await world.companyApp.db.prepare(
      "UPDATE catalog_requests SET manager_id = 'agent' WHERE id = ?",
    ).bind(world.ids.request).run();
    const me = await call('approver', 'GET', '/api/v1/me');
    assert.equal(me.status, 200, 'session stays valid after request permission loss');
    const denied = await call('approver', 'GET', url);
    assert.equal(denied.status, 404, `revoked request download: ${denied.text.slice(0, 160)}`);
    assert.equal(JSON.parse(denied.text).code, 'NOT_FOUND');
  } finally {
    await world.companyApp.db.prepare(
      'UPDATE catalog_requests SET manager_id = ? WHERE id = ?',
    ).bind(row.manager_id, world.ids.request).run();
  }
});
