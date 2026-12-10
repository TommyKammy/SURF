import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

const deviceFields = ['os', 'osVersion', 'warrantyEnd'];
const serviceFields = ['criticality', 'businessOwnerId'];
const attributeFields = [...deviceFields, ...serviceFields];
const columns = {
  os: 'os',
  osVersion: 'os_version',
  warrantyEnd: 'warranty_end',
  criticality: 'criticality',
  businessOwnerId: 'business_owner_id',
};

let app;
let dir;
let origin;
let admin;
let agent;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-asset-attributes-'));
  app = await start({ persist: join(dir, 'db') });
  origin = app.url.origin;
  [admin, agent] = await Promise.all(['admin', 'agent'].map(login));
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

async function detail(id) {
  return (await body(await call('assets/' + id, admin))).asset;
}

async function create(overrides) {
  return body(await mutate('assets', admin, {
    name: '属性テスト資産',
    category: 'device',
    status: 'in_stock',
    groupId: 'helpdesk',
    ...overrides,
  }));
}

function patch(id, payload) {
  return mutate('assets/' + id, admin, payload, { method: 'PATCH' });
}

function assertValues(asset, expected) {
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(asset[key], value, key);
  }
}

function assertEmpty(asset, fields = attributeFields) {
  for (const field of fields) assert.equal(asset[columns[field]], null, field);
}

test('asset category attributes', async (t) => {
  await t.test('stores only the attributes that belong to the category', async () => {
    const device = await create({
      assetTag: 'ATTR-DEVICE-1',
      name: '属性付き端末',
      category: 'device',
      os: 'Windows 11 Pro',
      osVersion: '23H2',
      warrantyEnd: '2028-02-29',
    });
    let asset = await detail(device.targetId);
    assertValues(asset, {
      os: 'Windows 11 Pro',
      os_version: '23H2',
      warranty_end: '2028-02-29',
      criticality: null,
      business_owner_id: null,
    });

    const service = await create({
      assetTag: 'ATTR-SERVICE-1',
      name: '属性付きサービス',
      category: 'service',
      criticality: 'high',
      businessOwnerId: 'agent',
    });
    asset = await detail(service.targetId);
    assertValues(asset, {
      criticality: 'high',
      business_owner_id: 'agent',
      os: null,
      os_version: null,
      warranty_end: null,
    });
  });

  await t.test('rejects non-null attributes from the other category', async () => {
    const base = { name: '不正な属性', status: 'in_stock', groupId: 'helpdesk' };
    const invalid = [
      ['ATTR-BAD-DEVICE-CRITICALITY', 'device', { criticality: 'high' }],
      ['ATTR-BAD-DEVICE-OWNER', 'device', { businessOwnerId: 'agent' }],
      ['ATTR-BAD-SERVICE-OS', 'service', { os: 'Linux' }],
      ['ATTR-BAD-SERVICE-OS-VERSION', 'service', { osVersion: '6.8' }],
      ['ATTR-BAD-SERVICE-WARRANTY', 'service', { warrantyEnd: '2030-01-01' }],
    ];
    for (const [assetTag, category, extra] of invalid) {
      const response = await mutate('assets', admin, {
        ...base, assetTag, category, ...extra,
      });
      assert.equal(response.status, 400, assetTag);
    }
  });

  await t.test('partial updates retain matching attributes and reject wrong ones', async () => {
    const created = await create({
      assetTag: 'ATTR-PARTIAL-DEVICE',
      category: 'device',
      os: 'Windows 10',
      osVersion: '22H2',
      warrantyEnd: '2027-01-31',
    });
    const id = created.targetId;

    let updated = await body(await patch(id, { version: 1, os: 'Windows 11' }));
    assert.equal(updated.version, 2);
    let asset = await detail(id);
    assertValues(asset, {
      os: 'Windows 11',
      os_version: '22H2',
      warranty_end: '2027-01-31',
      criticality: null,
      business_owner_id: null,
    });

    assert.equal((await patch(id, { version: 2, criticality: 'high' })).status, 400);
    assert.equal((await patch(id, { version: 2, businessOwnerId: 'agent' })).status, 400);
    asset = await detail(id);
    assert.equal(asset.version, 2);
    assertValues(asset, {
      os: 'Windows 11',
      os_version: '22H2',
      warranty_end: '2027-01-31',
    });

    updated = await body(await patch(id, { version: 2, osVersion: null }));
    assert.equal(updated.version, 3);
    asset = await detail(id);
    assertValues(asset, {
      os: 'Windows 11',
      os_version: null,
      warranty_end: '2027-01-31',
    });

    const service = await create({
      assetTag: 'ATTR-PARTIAL-SERVICE',
      category: 'service',
      criticality: 'medium',
      businessOwnerId: 'agent',
    });
    const serviceId = service.targetId;
    updated = await body(await patch(serviceId, { version: 1, criticality: 'low' }));
    assert.equal(updated.version, 2);
    asset = await detail(serviceId);
    assertValues(asset, {
      criticality: 'low',
      business_owner_id: 'agent',
      os: null,
      os_version: null,
      warranty_end: null,
    });

    for (const extra of [
      { os: 'Linux' },
      { osVersion: '6.8' },
      { warrantyEnd: '2030-01-01' },
    ]) {
      assert.equal((await patch(serviceId, { version: 2, ...extra })).status, 400);
    }
    asset = await detail(serviceId);
    assert.equal(asset.version, 2);
    assertValues(asset, { criticality: 'low', business_owner_id: 'agent' });
  });

  await t.test('device and service transitions clear fields that no longer apply', async () => {
    const created = await create({
      assetTag: 'ATTR-SWITCH-1',
      category: 'device',
      os: 'Ubuntu',
      osVersion: '24.04',
      warrantyEnd: '2027-12-31',
    });
    const id = created.targetId;

    let updated = await body(await patch(id, {
      version: 1,
      category: 'service',
      criticality: 'high',
      businessOwnerId: 'agent',
    }));
    assert.equal(updated.version, 2);
    let asset = await detail(id);
    assertValues(asset, {
      category: 'service',
      criticality: 'high',
      business_owner_id: 'agent',
      os: null,
      os_version: null,
      warranty_end: null,
    });

    updated = await body(await patch(id, {
      version: 2,
      category: 'device',
      os: 'Debian',
      osVersion: '12',
      warrantyEnd: '2029-03-31',
    }));
    assert.equal(updated.version, 3);
    asset = await detail(id);
    assertValues(asset, {
      category: 'device',
      os: 'Debian',
      os_version: '12',
      warranty_end: '2029-03-31',
      criticality: null,
      business_owner_id: null,
    });
  });

  await t.test('CSV category changes clear fields and preserve same-category attributes', async () => {
    const created = await create({
      assetTag: 'ATTR-CSV-1',
      name: 'CSV 端末',
      category: 'device',
      os: 'macOS',
      osVersion: '15',
      warrantyEnd: '2029-06-30',
      notes: 'before',
    });
    const id = created.targetId;

    const sameCategory = 'assetTag,name,category,status,groupId,notes\n'
      + 'ATTR-CSV-1,CSV 端末,device,in_stock,helpdesk,after\n';
    const preview = await body(await mutate('assets/import/preview', admin,
      { csv: sameCategory, hasHeader: true }));
    assert.equal(preview.rows[0].action, 'update');
    assert.equal(deviceFields.some((field) =>
      preview.rows[0].changes.some((change) => change.field === field)), false);
    await body(await mutate('assets/import', admin, { csv: sameCategory, hasHeader: true }));
    let asset = await detail(id);
    assertValues(asset, {
      notes: 'after',
      os: 'macOS',
      os_version: '15',
      warranty_end: '2029-06-30',
    });

    const toService = 'assetTag,name,category,status,groupId,notes\n'
      + 'ATTR-CSV-1,CSV 端末,service,in_stock,helpdesk,service\n';
    await body(await mutate('assets/import', admin, { csv: toService, hasHeader: true }));
    asset = await detail(id);
    assertValues(asset, {
      category: 'service',
      notes: 'service',
      os: null,
      os_version: null,
      warranty_end: null,
    });

    const service = await create({
      assetTag: 'ATTR-CSV-2',
      name: 'CSV サービス',
      category: 'service',
      criticality: 'medium',
      businessOwnerId: 'agent',
    });
    const serviceId = service.targetId;
    const toDevice = 'assetTag,name,category,status,groupId,notes\n'
      + 'ATTR-CSV-2,CSV サービス,device,in_stock,helpdesk,device\n';
    await body(await mutate('assets/import', admin, { csv: toDevice, hasHeader: true }));
    asset = await detail(serviceId);
    assertValues(asset, {
      category: 'device',
      notes: 'device',
      criticality: null,
      business_owner_id: null,
    });
  });

  await t.test('legacy assets with empty attributes remain valid', async () => {
    const device = await create({
      assetTag: 'ATTR-LEGACY-DEVICE',
      category: 'device',
      criticality: null,
      businessOwnerId: '',
    });
    const id = device.targetId;
    let asset = await detail(id);
    assertEmpty(asset);

    const updated = await body(await patch(id, { version: 1, notes: 'legacy updated' }));
    assert.equal(updated.version, 2);
    asset = await detail(id);
    assertEmpty(asset);
    assert.equal(asset.notes, 'legacy updated');

    const service = await create({
      assetTag: 'ATTR-LEGACY-SERVICE',
      category: 'service',
      os: null,
      osVersion: '',
      warrantyEnd: null,
    });
    asset = await detail(service.targetId);
    assertEmpty(asset);
  });
});
