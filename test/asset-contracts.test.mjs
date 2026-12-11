import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

let app;
let dir;
let origin;
let admin;
let agent;
let platformAgent;
let requester;
const ids = {};

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-asset-contracts-'));
  app = await start({ persist: join(dir, 'db') });
  origin = app.url.origin;
  [admin, agent, platformAgent, requester] = await Promise.all(
    ['admin', 'agent', 'platform-agent', 'requester'].map(login),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function call(path, cookie, payload, { method, key } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (payload !== undefined) headers['content-type'] = 'application/json';
  if (key) headers['idempotency-key'] = key;
  return fetch(origin + '/api/v1/' + path, {
    method: method ?? (payload === undefined ? 'GET' : 'POST'),
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

function mutate(path, cookie, payload, options = {}) {
  return call(path, cookie, payload, { key: crypto.randomUUID(), ...options });
}

function patch(path, cookie, payload, options = {}) {
  return mutate(path, cookie, payload, { method: 'PATCH', ...options });
}

async function body(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function login(persona) {
  const response = await call('local/login', null, { persona }, { method: 'POST' });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function count(sql, ...args) {
  return Number((await app.db.prepare(sql).bind(...args).first())?.n ?? 0);
}

async function createAsset(tag, groupId, assignedUserId = null, name = tag) {
  return (await body(await mutate('assets', admin, {
    assetTag: tag, name, category: 'device', status: 'in_use', groupId, assignedUserId,
  }))).targetId;
}

function contractPayload(overrides = {}) {
  return {
    kind: 'warranty',
    name: 'メーカー保証',
    contact: 'ベンダー窓口',
    expiresOn: '2027-04-30',
    ...overrides,
  };
}

async function createContract(assetId, overrides = {}, cookie = admin, options = {}) {
  return mutate(`assets/${assetId}/contracts`, cookie, contractPayload(overrides), options);
}

test('asset warranty and support contracts', async (t) => {
  await t.test('migration is additive and the renewal indexes exist', async () => {
    const table = await app.db.prepare(`SELECT sql FROM sqlite_master
      WHERE type = 'table' AND name = 'asset_contracts'`).first();
    assert.ok(table?.sql);
    assert.match(table.sql, /expires_on/);
    const indexes = (await app.db.prepare(`SELECT name FROM sqlite_master
      WHERE type = 'index' AND tbl_name = 'asset_contracts'
      AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY name`).all()).results
      .map((row) => row.name);
    assert.deepEqual(indexes, ['asset_contract_asset', 'asset_contract_expiry']);
    assert.equal(await count(`SELECT count(*) AS n FROM local_migrations
      WHERE version = '0032_asset_contracts.sql'`), 1);
  });

  await t.test('prepares assets in managed, assigned-only and hidden scopes', async () => {
    ids.helpdesk = await createAsset('CONTRACT-HD', 'helpdesk', 'requester', '契約端末');
    ids.assignedOnly = await createAsset('CONTRACT-ASSIGNED', 'platform', 'agent',
      '割当のみ端末');
    ids.platform = await createAsset('CONTRACT-PLATFORM', 'platform', null, '基盤端末');
    assert.equal(ids.helpdesk.length, 36);
  });

  await t.test('validates writes, requires idempotency and keeps cross-group rows hidden', async () => {
    const key = crypto.randomUUID();
    const first = await createContract(ids.helpdesk, {}, admin, { key });
    assert.equal(first.status, 201);
    const created = await body(first);
    assert.equal(created.replay, false);
    assert.equal(created.contract.assetId, ids.helpdesk);
    assert.equal(created.contract.version, 1);
    assert.equal(created.contractId, created.contract.id);
    assert.equal(await count('SELECT count(*) AS n FROM asset_contracts WHERE asset_id = ?',
      ids.helpdesk), 1);
    assert.equal(await count(`SELECT count(*) AS n FROM operations
      WHERE action = 'asset.contract_create' AND target_id = ?`, ids.helpdesk), 1);
    const audit = await app.db.prepare(`SELECT detail FROM operations
      WHERE action = 'asset.contract_create' AND target_id = ?`).bind(ids.helpdesk).first();
    const auditText = String(audit?.detail ?? '');
    assert.equal(auditText.includes('メーカー保証'), false, 'audit keeps field names only');
    assert.equal(auditText.includes('ベンダー窓口'), false);
    assert.equal(auditText.includes('2027-04-30'), false);
    assert.equal(await count('SELECT count(*) AS n FROM asset_history WHERE asset_id = ?',
      ids.helpdesk), 1, 'contract writes do not alter native CI activity');

    const replay = await createContract(ids.helpdesk, {}, admin, { key });
    assert.equal(replay.status, 200);
    const replayed = await body(replay);
    assert.equal(replayed.replay, true);
    assert.equal(replayed.contractId, created.contractId);
    assert.equal(await count('SELECT count(*) AS n FROM asset_contracts WHERE asset_id = ?',
      ids.helpdesk), 1);
    assert.equal((await createContract(ids.helpdesk, { name: 'changed' }, admin, { key })).status, 409);
    assert.equal((await call(`assets/${ids.helpdesk}/contracts`, admin,
      contractPayload())).status, 400);

    for (const [bodyValue, label] of [
      [{ kind: 'insurance' }, 'kind'],
      [{ name: '' }, 'empty name'],
      [{ contact: '' }, 'empty contact'],
      [{ expiresOn: '2027-02-29' }, 'non-leap day'],
      [{ expiresOn: '2026-04-31' }, 'short month'],
      [{ expiresOn: '2026-13-01' }, 'month'],
      [{ expiresOn: '2026-00-10' }, 'zero month'],
      [{ expiresOn: '2026-01-00' }, 'zero day'],
      [{ expiresOn: '2026-1-01' }, 'format'],
      [{ expiresOn: '2026-01-01T00:00:00Z' }, 'timestamp'],
    ]) {
      const response = await createContract(ids.helpdesk, bodyValue);
      assert.equal(response.status, 400, label);
    }
    assert.equal((await createContract(ids.helpdesk, { unexpected: true })).status, 400);
    assert.equal((await createContract(ids.helpdesk, {}, requester)).status, 403);
    assert.equal((await createContract(ids.assignedOnly, {}, agent)).status, 403,
      'assignment alone does not grant contract write scope');
    assert.equal((await createContract(ids.platform, {}, agent)).status, 404);
    assert.equal((await createContract(ids.platform, {}, platformAgent)).status, 201);
  });

  await t.test('reads contract detail only for admins and responsible agents', async () => {
    const adminView = await body(await call(`assets/${ids.helpdesk}/contracts`, admin));
    assert.equal(adminView.canManage, true);
    assert.equal(adminView.contracts.length, 1);
    assert.deepEqual(Object.keys(adminView.contracts[0]).sort(), [
      'assetId', 'contact', 'expiresOn', 'id', 'kind', 'name', 'version',
    ]);
    assert.equal(adminView.contracts[0].assetId, ids.helpdesk);
    assert.equal(adminView.contracts[0].expiresOn, '2027-04-30');

    const agentView = await body(await call(`assets/${ids.helpdesk}/contracts`, agent));
    assert.equal(agentView.canManage, true);
    assert.equal(agentView.contracts.length, 1);

    const assignedOnly = await call(`assets/${ids.assignedOnly}/contracts`, agent);
    assert.equal(assignedOnly.status, 403);
    assert.equal(JSON.stringify(await assignedOnly.json()).includes('メーカー保証'), false);
    assert.equal((await call(`assets/${ids.helpdesk}/contracts`, requester)).status, 403);
    assert.equal((await call(`assets/${ids.helpdesk}/contracts`, platformAgent)).status, 404);
    assert.equal((await call('assets/not-an-id/contracts', admin)).status, 404);
  });

  await t.test('pages contract detail with a bounded default and stable expiry order', async () => {
    ids.detailPage = await createAsset('CONTRACT-PAGE', 'helpdesk', null, 'ページ端末');
    const statements = Array.from({ length: 55 }, (_, index) => {
      const expiresOn = index < 3
        ? `2020-02-0${index + 1}`
        : `2032-02-${String((index % 28) + 1).padStart(2, '0')}`;
      return app.db.prepare(`INSERT INTO asset_contracts
        (id,asset_id,kind,name,contact,expires_on,version,created_at,updated_at)
        VALUES (?,?,?,?,?,?,1,?,?)`).bind(
        crypto.randomUUID(), ids.detailPage, index % 2 ? 'support' : 'warranty',
        `契約ページ ${index}`, `page-${index}@example.test`, expiresOn,
        '2026-12-11T00:00:00.000Z', '2026-12-11T00:00:00.000Z');
    });
    await app.db.batch(statements);

    const first = await body(await call(`assets/${ids.detailPage}/contracts`, admin));
    assert.equal(first.contracts.length, 50);
    assert.equal(first.truncated, true);
    assert.equal(first.contracts[0].expiresOn, '2020-02-01');
    assert.equal(first.contracts[1].expiresOn, '2020-02-02');
    for (let index = 1; index < first.contracts.length; index += 1) {
      const previous = first.contracts[index - 1];
      const current = first.contracts[index];
      assert.ok(previous.expiresOn <= current.expiresOn);
      if (previous.expiresOn === current.expiresOn) assert.ok(previous.id < current.id);
    }
    const second = await body(await call(
      `assets/${ids.detailPage}/contracts?limit=10&offset=50`, admin));
    assert.equal(second.contracts.length, 5);
    assert.equal(second.truncated, false);
    assert.equal(new Set([...first.contracts, ...second.contracts].map((row) => row.id)).size, 55);
    assert.equal((await call(`assets/${ids.detailPage}/contracts?limit=0`, admin)).status, 400);
    assert.equal((await call(`assets/${ids.detailPage}/contracts?offset=-1`, admin)).status, 400);
    assert.equal((await call(`assets/${ids.detailPage}/contracts?limit=101`, admin)).status, 400);
  });

  await t.test('auditors do not receive contract detail or renewals', async () => {
    const at = new Date();
    const event = crypto.randomUUID();
    await app.db.batch([
      app.db.prepare(`INSERT INTO operations
        (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
        VALUES (?,?,?,?,?,?,?,?,'{}')`).bind(
        event, 'admin', crypto.randomUUID(), 'governance.auditor_grant', 'requester',
        'a'.repeat(64), crypto.randomUUID(), at.toISOString()),
      app.db.prepare(`INSERT INTO governance_auditor_grants
        (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(
        crypto.randomUUID(), 'requester', 'admin', at.toISOString(),
        new Date(Date.now() + 3_600_000).toISOString(),
        '1970-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z', 'test', event,
        at.toISOString()),
    ]);
    assert.equal((await call(`assets/${ids.helpdesk}/contracts`, requester)).status, 403);
    assert.equal((await call('assets/renewals', requester)).status, 403);
    assert.equal((await createContract(ids.helpdesk, {}, requester)).status, 403);
  });

  await t.test('updates atomically, replays without reverting and refuses mixed ids', async () => {
    const created = await body(await createContract(ids.helpdesk, {
      kind: 'support', name: 'サポート契約', contact: 'support@example.test',
      expiresOn: '2028-02-29',
    }));
    const contractId = created.contractId;
    const key = crypto.randomUUID();
    const updatedResponse = await patch(`assets/${ids.helpdesk}/contracts/${contractId}`, admin, {
      version: 1, kind: 'support', name: 'サポート契約 更新',
      contact: 'support2@example.test', expiresOn: '2028-03-31',
    }, { key });
    assert.equal(updatedResponse.status, 200);
    const updated = await body(updatedResponse);
    assert.equal(updated.version, 2);
    assert.equal(updated.changed, true);
    assert.equal(updated.contract.name, 'サポート契約 更新');
    assert.equal(updated.contract.expiresOn, '2028-03-31');

    const later = await body(await patch(`assets/${ids.helpdesk}/contracts/${contractId}`, admin, {
      version: 2, kind: 'support', name: 'サポート契約 再更新',
      contact: 'support3@example.test', expiresOn: '2028-04-30',
    }));
    assert.equal(later.version, 3);

    const replay = await patch(`assets/${ids.helpdesk}/contracts/${contractId}`, admin, {
      version: 1, kind: 'support', name: 'サポート契約 更新',
      contact: 'support2@example.test', expiresOn: '2028-03-31',
    }, { key });
    assert.equal(replay.status, 200);
    const replayed = await body(replay);
    assert.equal(replayed.replay, true);
    assert.equal(replayed.version, 2);
    const row = await app.db.prepare(`SELECT name,contact,expires_on,version
      FROM asset_contracts WHERE id = ?`).bind(contractId).first();
    assert.deepEqual({ ...row }, {
      name: 'サポート契約 再更新', contact: 'support3@example.test',
      expires_on: '2028-04-30', version: 3,
    });

    assert.equal((await patch(`assets/${ids.helpdesk}/contracts/${contractId}`, admin, {
      version: 1, kind: 'support', name: 'stale',
      contact: 'stale@example.test', expiresOn: '2028-03-31',
    }, { key })).status, 409);
    assert.equal((await patch(`assets/${ids.helpdesk}/contracts/${contractId}`, admin, {
      version: 3, kind: 'support', name: 'missing contact',
      expiresOn: '2028-03-31',
    })).status, 400);
    assert.equal((await patch(`assets/${ids.helpdesk}/contracts/${contractId}`, admin, {
      version: 3, kind: 'support', name: 'bad date',
      contact: 'date@example.test', expiresOn: '2029-02-29',
    })).status, 400);

    const platformContract = await body(await call(`assets/${ids.platform}/contracts`, admin));
    const foreignId = platformContract.contracts[0].id;
    const mixed = await patch(`assets/${ids.helpdesk}/contracts/${foreignId}`, admin, {
      version: 1, kind: 'warranty', name: '乗っ取り',
      contact: 'invalid@example.test', expiresOn: '2030-01-01',
    });
    assert.equal(mixed.status, 404);
    const foreign = await app.db.prepare(`SELECT asset_id,name,version
      FROM asset_contracts WHERE id = ?`).bind(foreignId).first();
    assert.equal(foreign.asset_id, ids.platform);
    assert.equal(foreign.name, 'メーカー保証');
    assert.equal(foreign.version, 1);

    assert.equal((await patch(`assets/${ids.assignedOnly}/contracts/${contractId}`, agent, {
      version: 3, kind: 'support', name: 'out of scope',
      contact: 'out@example.test', expiresOn: '2028-03-31',
    })).status, 403);
    assert.equal((await patch(`assets/${ids.helpdesk}/contracts/${contractId}`, requester, {
      version: 3, kind: 'support', name: 'requester',
      contact: 'req@example.test', expiresOn: '2028-03-31',
    })).status, 403);
    assert.equal(await count(`SELECT count(*) AS n FROM operations
      WHERE action = 'asset.contract_update' AND target_id = ?`, ids.helpdesk), 2);
  });

  await t.test('lists renewals with scope, expired rows, stable ties and bounded paging', async () => {
    // A dedicated group keeps the pagination assertions independent of rows
    // created by the other cases in this file.
    await app.db.prepare(`INSERT INTO support_groups(id,name) VALUES ('renewals','更新担当')`).run();
    await app.db.prepare(`INSERT INTO memberships(user_id,group_id) VALUES ('agent','renewals'),('platform-agent','renewals')`).run();
    const many = [];
    for (let index = 0; index < 55; index += 1) {
      const assetId = await createAsset(`RENEW-${String(index).padStart(2, '0')}`, 'renewals',
        'agent', `更新端末 ${index}`);
      many.push(assetId);
      if (index === 0) ids.renewalAsset = assetId;
      const expiresOn = index < 2
        ? `2020-01-0${index + 1}`
        : index === 2 ? '2027-01-15' : `2030-01-${String((index % 28) + 1).padStart(2, '0')}`;
      assert.equal((await createContract(assetId, {
        kind: index % 2 === 0 ? 'warranty' : 'support',
        name: `更新契約 ${String(index).padStart(2, '0')}`,
        contact: `vendor-${index}@example.test`,
        expiresOn,
      }, platformAgent)).status, 201);
    }

    const first = await body(await call('assets/renewals?groupId=renewals', admin));
    assert.equal(first.renewals.length, 50);
    assert.equal(first.truncated, true);
    assert.equal(first.renewals[0].expiresOn, '2020-01-01');
    assert.equal(first.renewals[1].expiresOn, '2020-01-02');
    assert.ok(first.renewals.some((row) => row.expiresOn < '2026-01-01'),
      'expired contracts remain in the follow-up queue');
    assert.deepEqual(Object.keys(first.renewals[0]).sort(), [
      'assetId', 'assetName', 'assetTag', 'contact', 'expiresOn', 'groupId',
      'groupName', 'id', 'kind', 'name', 'version',
    ]);
    for (let index = 1; index < first.renewals.length; index += 1) {
      const previous = first.renewals[index - 1];
      const current = first.renewals[index];
      assert.ok(previous.expiresOn <= current.expiresOn);
      if (previous.expiresOn === current.expiresOn) {
        assert.ok(previous.id < current.id, 'ties use the contract id');
      }
    }

    const second = await body(await call(
      'assets/renewals?groupId=renewals&limit=10&offset=50', admin));
    assert.equal(second.renewals.length, 5);
    assert.equal(second.truncated, false);
    assert.equal(new Set([...first.renewals, ...second.renewals].map((row) => row.id)).size, 55);
    const offset = await body(await call(
      'assets/renewals?groupId=renewals&limit=2&offset=2', admin));
    assert.deepEqual(offset.renewals, first.renewals.slice(2, 4));
    const stable = await body(await call('assets/renewals?groupId=renewals', admin));
    assert.deepEqual(stable.renewals, first.renewals);

    const scoped = await body(await call('assets/renewals?groupId=renewals', agent));
    assert.equal(scoped.renewals.length, 50);
    assert.equal(scoped.renewals.every((row) => row.groupId === 'renewals'), true);
    const helpdesk = await body(await call('assets/renewals?groupId=helpdesk', agent));
    assert.ok(helpdesk.renewals.length > 0);
    assert.ok(helpdesk.renewals.every((row) => row.groupId === 'helpdesk'));
    assert.deepEqual((await body(await call('assets/renewals?groupId=platform', agent))).renewals,
      [], 'agents do not receive assigned-only or foreign group rows');
    const platform = await body(await call('assets/renewals?groupId=platform', platformAgent));
    assert.ok(platform.renewals.every((row) => row.groupId === 'platform'));
    assert.ok(platform.renewals.some((row) => row.assetId === ids.platform));

    for (const query of [
      'assets/renewals?limit=0',
      'assets/renewals?limit=101',
      'assets/renewals?limit=1.5',
      'assets/renewals?limit=abc',
      'assets/renewals?offset=-1',
      'assets/renewals?offset=1000001',
      'assets/renewals?offset=1.5',
    ]) {
      assert.equal((await call(query, admin)).status, 400, query);
    }
    assert.equal((await call('assets/renewals', requester)).status, 403);
    assert.equal((await call('assets/renewals', platformAgent)).status, 200);
  });

  await t.test('losing membership immediately removes detail and renewal scope', async () => {
    await app.db.prepare(`DELETE FROM memberships WHERE group_id = 'renewals'
      AND user_id IN ('agent','platform-agent')`).run();
    assert.equal((await call(`assets/${ids.renewalAsset}/contracts`, agent)).status, 403);
    const renewals = await body(await call('assets/renewals?groupId=renewals', agent));
    assert.deepEqual(renewals.renewals, []);
    const platformRenewals = await body(await call('assets/renewals?groupId=renewals', platformAgent));
    assert.deepEqual(platformRenewals.renewals, []);
  });
});
