import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createWorld, KEYS } from './entrypoint-roles.support.mjs';

let world;

before(async () => {
  world = await createWorld();
});

after(async () => {
  if (world) await world.close();
});

for (const item of [
  {
    name: 'proposal',
    path: '/api/v1/external/incident-proposals?&',
    table: 'surf_incident_proposals',
    externalRef: 'query-separator-proposal-' + randomUUID(),
    body: {
      externalRef: null, title: 'Query separator proposal', description: 'Query separator detail',
      impact: 2, urgency: 2, topic: 'network', intakeVersion: '1',
    },
  },
  {
    name: 'draft',
    path: '/api/v1/external/request-drafts?&',
    table: 'surf_request_drafts',
    externalRef: 'query-separator-draft-' + randomUUID(),
    body: {
      externalRef: null, itemId: 'trial-laptop', revision: 1, recipientRef: 'r-001',
      answers: { device: 'model-A', delivery: '手渡し' },
    },
  },
]) {
  test(`external ${item.name} write refuses a query made only of separators after input validation`, async () => {
    const body = { ...item.body, externalRef: item.externalRef };
    const response = await world.api(null, 'POST', item.path, {
      headers: { authorization: 'Bearer ' + KEYS.external },
      body,
    });
    assert.equal(response.status, 403, `${response.status} ${response.text.slice(0, 200)}`);
    const parsed = JSON.parse(response.text);
    assert.equal(parsed.code, 'FORBIDDEN');
    const row = await world.companyApp.db.prepare(
      `SELECT 1 AS present FROM ${item.table} WHERE external_ref = ?`,
    ).bind(item.externalRef).first();
    assert.equal(row, null);
  });
}
