import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  cp, mkdir, mkdtemp, rm, stat,
} from 'node:fs/promises';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { caseClientsFor, issueCaseClient } from '../local/case-client.mjs';
import { issueClient } from '../local/company-client.mjs';
import { companyEntry } from '../local/company-entry.mjs';
import { companyFromEnv } from '../local/company-env.mjs';
import { companyOptions } from '../local/company.mjs';
import { localEmbeddings } from '../local/policy-embeddings.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const caseClientScript = join(root, 'local/case-client.mjs');
const companyClientScript = join(root, 'local/company-client.mjs');
const companyEntryScript = join(root, 'local/company-entry.mjs');

function cleanEnv(extra = {}) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? '',
    LANG: process.env.LANG ?? 'en_US.UTF-8',
    ...extra,
  };
}

function runScript(script, args, env = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root, env: cleanEnv(env), encoding: 'utf8', timeout: 15000,
  });
}

async function tempDir(t, prefix = 'surf-options-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return dir;
}

function expectOptionsError(options, message) {
  assert.throws(() => companyOptions(options), (error) => {
    assert.equal(error.message, message);
    return true;
  });
}

const validGrant = (overrides = {}) => ({
  company: 'alpha',
  client: 'desk',
  source: 'monitor',
  purpose: 'monitoring',
  enabled: true,
  mode: 'machine',
  coverage: 'group',
  groups: ['helpdesk'],
  scopes: ['incident.read'],
  expiresAt: Date.now() + 3_600_000,
  ...overrides,
});

test('assist config propagates unreadable local environment file errors', async (t) => {
  const dir = await tempDir(t);
  await mkdir(join(dir, 'local'));
  await mkdir(join(dir, 'src'));
  await cp(join(root, 'local/assist-config.mjs'), join(dir, 'local/assist-config.mjs'));
  await cp(join(root, 'src/secrets.ts'), join(dir, 'src/secrets.ts'));
  await mkdir(join(dir, '.env.local'));
  const { assistConfig: copied } = await import(
    pathToFileURL(join(dir, 'local/assist-config.mjs')).href
  );
  assert.throws(() => copied(), (error) => {
    assert.equal(error.code, 'EISDIR');
    return true;
  });
});

test('assist config rejects weak production API keys', async (t) => {
  // A copy, so that the settings file of whoever runs the tests is never read.
  const dir = await mkdtemp(join(tmpdir(), 'surf-assist-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(join(root, 'local/assist-config.mjs'), join(dir, 'local/assist-config.mjs'));
  await cp(join(root, 'src/secrets.ts'), join(dir, 'src/secrets.ts'));
  const { assistConfig } = await import(pathToFileURL(join(dir, 'local/assist-config.mjs')).href);
  const names = ['SURF_ENVIRONMENT', 'OPENAI_API_KEY', 'OPENCODE_GO_API_KEY'];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    process.env.SURF_ENVIRONMENT = 'production';
    delete process.env.OPENCODE_GO_API_KEY;
    process.env.OPENAI_API_KEY = 'short-key';
    assert.throws(() => assistConfig(), (error) => {
      assert.equal(error.name, 'WeakSecretError');
      assert.deepEqual(error.names, ['OPENAI_API_KEY']);
      assert.match(error.message, /OPENAI_API_KEY/);
      return true;
    });
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
});

test('case clients report missing purpose for undefined, null and empty values', () => {
  const rows = [
    ['undefined', { purpose: undefined }, /目的（purpose）がありません/],
    ['null', { purpose: null }, /目的（purpose）がありません/],
    ['empty', { purpose: '' }, /目的（purpose）がありません/],
  ];
  for (const [name, change, pattern] of rows) {
    const grant = validGrant(change);
    assert.throws(
      () => caseClientsFor('alpha', [{ grant, perMinute: 5, keys: [] }]),
      (error) => {
        assert.match(error.message, pattern, name);
        assert.match(error.message, /クライアント「desk」/, name);
        return true;
      },
      name,
    );
  }
});

test('case client issuance rejects an expired grant without writing its token', async (t) => {
  const dir = await tempDir(t);
  const output = join(dir, 'expired.key');
  await assert.rejects(
    issueCaseClient(validGrant({ expiresAt: Date.now() - 1000 }), 5, output),
    (error) => {
      assert.equal(error.message, 'Expected a future expiration');
      return true;
    },
  );
  await assert.rejects(stat(output), (error) => error.code === 'ENOENT');
});

test('case client CLI rejects non-positive parsed expiration without writing', (t) => {
  const rows = [
    ['negative timestamp', '1960-01-01T00:00:00Z', /Use UTC YYYY-MM-DDTHH:MM:SSZ/],
    ['non-canonical date', '2099-02-30T00:00:00Z', /Use UTC YYYY-MM-DDTHH:MM:SSZ/],
  ];
  return (async () => {
    const dir = await tempDir(t);
    for (const [name, expiry, pattern] of rows) {
      const output = join(dir, name.replaceAll(' ', '-') + '.key');
      const result = runScript(caseClientScript, [
        'alpha', 'desk', 'monitor', 'group', 'helpdesk', 'incident.read',
        'monitoring', expiry, '5', output,
      ]);
      assert.equal(result.status, 1, `${name}: ${result.stderr}`);
      assert.match(result.stderr, pattern, name);
      assert.equal(result.stdout, '', name);
      await assert.rejects(stat(output), (error) => error.code === 'ENOENT', name);
    }
  })();
});

test('company client issuance validates safe and future expiration without writing', async (t) => {
  const dir = await tempDir(t);
  const rows = [
    ['not a safe integer', Number.MAX_SAFE_INTEGER + 1],
    ['already expired', 1],
  ];
  for (const [name, expiresAt] of rows) {
    const output = join(dir, name.replaceAll(' ', '-') + '.key');
    await assert.rejects(
      issueClient({ company: 'alpha', id: 'ops', expiresAt, perMinute: 5, output }),
      (error) => {
        assert.equal(error.message, 'Expected a future expiration');
        return true;
      },
      name,
    );
    await assert.rejects(stat(output), (error) => error.code === 'ENOENT', name);
  }
});

test('company client CLI rejects malformed and impossible expirations without writing', async (t) => {
  const dir = await tempDir(t);
  const rows = [
    ['format', '2099-01-01T00:00:00+00:00', /Use UTC YYYY-MM-DDTHH:MM:SSZ/],
    ['unparseable', '2099-13-01T00:00:00Z', /Invalid expiration/],
    ['non-canonical', '2099-02-30T00:00:00Z', /Invalid expiration/],
  ];
  for (const [name, expiry, pattern] of rows) {
    const output = join(dir, name + '.key');
    const result = runScript(companyClientScript, ['alpha', 'ops', expiry, '5', output]);
    assert.equal(result.status, 1, `${name}: ${result.stderr}`);
    assert.match(result.stderr, pattern, name);
    assert.equal(result.stdout, '', name);
    await assert.rejects(stat(output), (error) => error.code === 'ENOENT', name);
  }
});

test('company entry rejects invalid site lists and ports, and CLI rejects malformed entries', async (t) => {
  const rows = [
    ['not an array', { length: 1 }, 'Expected company and port list'],
    ['empty list', [], 'Expected company and port list'],
    ['non-integer port', [{ id: 'alpha', port: 8080.5 }], 'Invalid or duplicate company or port'],
    ['port below range', [{ id: 'alpha', port: 80 }], 'Invalid or duplicate company or port'],
    ['port above range', [{ id: 'alpha', port: 65536 }], 'Invalid or duplicate company or port'],
    ['duplicate port', [{ id: 'alpha', port: 8080 }, { id: 'bravo', port: 8080 }], 'Invalid or duplicate company or port'],
  ];
  for (const [name, sites, expected] of rows) {
    assert.throws(() => companyEntry(sites), (error) => {
      assert.equal(error.message, expected, name);
      return true;
    }, name);
  }
  const dir = await tempDir(t);
  const output = join(dir, 'entry.html');
  const result = runScript(companyEntryScript, [output, 'bad']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Expected company=port/);
  assert.doesNotMatch(result.stderr, /TypeError/);
  await assert.rejects(stat(output), (error) => error.code === 'ENOENT');
});

test('company environment parser treats absent optional monitor and retention values as unset', () => {
  let monitorReads = 0;
  const monitorEnv = {
    SURF_COMPANY_ID: 'alpha',
    get SURF_MONITOR() {
      monitorReads += 1;
      return monitorReads === 1 ? '{"keys":[{"digest":"' + 'a'.repeat(64) + '","expiresAt":1}]}' : undefined;
    },
  };
  const monitor = companyFromEnv(monitorEnv);
  assert.equal(monitor.company.monitor, undefined);
  assert.equal(monitorReads, 2);

  let retentionReads = 0;
  const retentionEnv = {
    SURF_COMPANY_ID: 'alpha',
    get SURF_RETENTION() {
      retentionReads += 1;
      return retentionReads === 1 ? '{"days":{"ticket":30}}' : undefined;
    },
  };
  const retention = companyFromEnv(retentionEnv);
  assert.equal(retention.company.retention, undefined);
  assert.equal(retentionReads, 2);
});

test('company options validate identity, mode and contractor demo flags', () => {
  const rows = [
    ['non-string id', { id: new String('alpha'), mode: 'locked' }, 'Invalid SURF company or mode'],
    ['invalid mode', { id: 'alpha', mode: 'other' }, 'Invalid SURF company or mode'],
    ['non-boolean contractor flag', { id: 'alpha', mode: 'demo', contractorDemo: 'yes' }, 'Invalid contractor demo'],
    ['contractor outside demo', { id: 'alpha', mode: 'locked', contractorDemo: true }, 'Invalid contractor demo'],
  ];
  for (const [name, options, expected] of rows) expectOptionsError(options, expected);
});

test('company options validate approver and manager alternate lists', () => {
  const rows = [
    ['approvers not array', { id: 'alpha', approvers: { every: () => true } }, 'Invalid SURF approver list'],
    ['approver invalid', { id: 'alpha', approvers: ['Bad'] }, 'Invalid SURF approver list'],
    ['approver non-string', { id: 'alpha', approvers: [3] }, 'Invalid SURF approver list'],
    ['alternates not array', {
      id: 'alpha',
      managerAlternates: { length: 0, some: () => false, [Symbol.iterator]: function* empty() {} },
    }, 'Invalid SURF manager alternates'],
    ['too many alternates', {
      id: 'alpha',
      managerAlternates: Array.from({ length: 51 }, (_, index) => 'a' + String(index + 1).padStart(2, '0')),
    }, 'Invalid SURF manager alternates'],
    ['alternate invalid', { id: 'alpha', managerAlternates: ['Bad'] }, 'Invalid SURF manager alternates'],
    ['alternate non-string', { id: 'alpha', managerAlternates: [7] }, 'Invalid SURF manager alternates'],
    ['duplicate alternate', { id: 'alpha', managerAlternates: ['alpha', 'alpha'] }, 'Invalid SURF manager alternates'],
  ];
  for (const [name, options, expected] of rows) expectOptionsError(options, expected);
});

test('company options validate intake, proxies, channel demo and notice templates', () => {
  const rows = [
    ['intake non-boolean', { id: 'alpha', intake: 'yes' }, 'Invalid SURF intake settings'],
    ['proxies null', { id: 'alpha', proxies: null }, 'Invalid SURF intake settings'],
    ['proxies non-object', { id: 'alpha', proxies: () => {} }, 'Invalid SURF intake settings'],
    ['proxies array', { id: 'alpha', proxies: [] }, 'Invalid SURF intake settings'],
    ['channel demo non-boolean', { id: 'alpha', channelDemo: 0 }, 'Invalid SURF channel demo'],
    ['channel demo locked', { id: 'alpha', mode: 'locked', intake: true, channelDemo: true }, 'Invalid SURF channel demo'],
    ['channel demo without intake', { id: 'alpha', mode: 'demo', intake: false, channelDemo: true }, 'Invalid SURF channel demo'],
    ['notice templates array', { id: 'alpha', noticeTemplates: [] }, 'Invalid SURF notification template'],
  ];
  for (const [name, options, expected] of rows) expectOptionsError(options, expected);
});

test('company options validate catalog proxies and owners', () => {
  const catalogRows = [
    ['catalog proxies array', { id: 'alpha', catalogProxies: [] }, 'Invalid SURF catalog proxies'],
    ['catalog proxy actor', { id: 'alpha', catalogProxies: { Bad: {} } }, 'Invalid SURF catalog proxies'],
    ['catalog proxy targets', { id: 'alpha', catalogProxies: { alpha: 'bravo' } }, 'Invalid SURF catalog proxies'],
    ['catalog proxy target count', {
      id: 'alpha',
      catalogProxies: { alpha: Array.from({ length: 51 }, (_, index) => 'c' + String(index + 1).padStart(2, '0')) },
    }, 'Invalid SURF catalog proxies'],
    ['catalog proxy target type', { id: 'alpha', catalogProxies: { alpha: [3] } }, 'Invalid SURF catalog proxies'],
    ['catalog proxy target id', { id: 'alpha', catalogProxies: { alpha: ['Bad'] } }, 'Invalid SURF catalog proxies'],
    ['catalog proxy self', { id: 'alpha', catalogProxies: { alpha: ['alpha'] } }, 'Invalid SURF catalog proxies'],
  ];
  for (const [name, options, expected] of catalogRows) expectOptionsError(options, expected);
  const ownerRows = [
    ['catalog owners array', { id: 'alpha', catalogOwners: [] }, 'Invalid SURF catalog owners'],
    ['owner without contractor demo', {
      id: 'alpha', mode: 'demo', contractorDemo: false, catalogOwners: { alpha: {} },
    }, 'Invalid SURF catalog owners'],
    ['owner item id', {
      id: 'alpha', mode: 'demo', contractorDemo: true, catalogOwners: { Bad: {} },
    }, 'Invalid SURF catalog owners'],
    ['owner resources type', {
      id: 'alpha', mode: 'demo', contractorDemo: true, catalogOwners: { alpha: [] },
    }, 'Invalid SURF catalog owners'],
    ['owner empty name', {
      id: 'alpha', mode: 'demo', contractorDemo: true, catalogOwners: { alpha: { ' ': 'owner' } },
    }, 'Invalid SURF catalog owners'],
    ['owner untrimmed name', {
      id: 'alpha', mode: 'demo', contractorDemo: true, catalogOwners: { alpha: { ' Owner': 'owner' } },
    }, 'Invalid SURF catalog owners'],
    ['owner long name', {
      id: 'alpha', mode: 'demo', contractorDemo: true, catalogOwners: { alpha: { ['n'.repeat(161)]: 'owner' } },
    }, 'Invalid SURF catalog owners'],
    ['owner id type', {
      id: 'alpha', mode: 'demo', contractorDemo: true, catalogOwners: { alpha: { Owner: 3 } },
    }, 'Invalid SURF catalog owners'],
    ['owner id format', {
      id: 'alpha', mode: 'demo', contractorDemo: true, catalogOwners: { alpha: { Owner: 'Bad' } },
    }, 'Invalid SURF catalog owners'],
  ];
  for (const [name, options, expected] of ownerRows) expectOptionsError(options, expected);
});

test('company options validate Entra ID mappings', () => {
  const many = Object.fromEntries(Array.from({ length: 101 }, (_, index) => [
    'k' + index, 'c' + index,
  ]));
  const rows = [
    ['entra links array', { id: 'alpha', entraLinks: [] }, 'Invalid SURF Entra ID mapping'],
    ['too many links', { id: 'alpha', entraLinks: many }, 'Invalid SURF Entra ID mapping'],
    ['link key format', { id: 'alpha', entraLinks: { Bad: 'alpha' } }, 'Invalid SURF Entra ID mapping'],
    ['link key length', { id: 'alpha', entraLinks: { ['a'.repeat(81)]: 'alpha' } }, 'Invalid SURF Entra ID mapping'],
    ['link id type', { id: 'alpha', entraLinks: { a: 3 } }, 'Invalid SURF Entra ID mapping'],
    ['link id format', { id: 'alpha', entraLinks: { a: 'Bad' } }, 'Invalid SURF Entra ID mapping'],
    ['duplicate link target', { id: 'alpha', entraLinks: { a: 'alpha', b: 'alpha' } }, 'Invalid SURF Entra ID mapping'],
  ];
  for (const [name, options, expected] of rows) expectOptionsError(options, expected);
});

test('company options validate intake contacts, classification tree and proposals', () => {
  const rows = [
    ['contacts array', { id: 'alpha', contacts: [] }, 'Invalid SURF intake contacts'],
    ['contacts without intake', {
      id: 'alpha',
      contacts: { '営業管理': { email: 'a@example.test', owner: 'owner' } },
    }, 'Invalid SURF intake contacts'],
    ['classification tree without intake', {
      id: 'alpha', intake: false, classificationTree: { Top: { Branch: ['Leaf'] } },
    }, 'Invalid SURF intake classification tree'],
    ['classification tree array', {
      id: 'alpha', intake: true, classificationTree: [{}],
    }, 'Invalid SURF intake classification tree'],
    ['proposal mode unknown', {
      id: 'alpha', intake: true, proposals: 'invalid',
    }, 'Invalid SURF_PROPOSAL_INTAKE'],
    ['proposal mode open without intake', { id: 'alpha', proposals: 'open' }, 'Invalid SURF_PROPOSAL_INTAKE'],
    ['proposal mode paused without intake', { id: 'alpha', proposals: 'paused' }, 'Invalid SURF_PROPOSAL_INTAKE'],
  ];
  const tree = {};
  const top = 'Top';
  tree[top] = {};
  for (let branch = 0; branch < 30; branch += 1) {
    const branchName = ('B' + String(branch).padStart(2, '0') + '-' + 'b'.repeat(60)).slice(0, 70);
    tree[top][branchName] = Array.from({ length: 10 }, (_, leaf) => (
      ('L' + String(branch).padStart(2, '0') + String(leaf) + '-' + 'c'.repeat(60)).slice(0, 75)
    ));
  }
  assert.ok(JSON.stringify(tree).length > 16384);
  rows.push(['classification tree too large', {
    id: 'alpha', intake: true, classificationTree: tree,
  }, 'Invalid SURF intake classification tree']);
  for (const [name, options, expected] of rows) expectOptionsError(options, expected);
});

const baseOkta = {
  baseUrl: 'https://okta.example.test',
  apiToken: 'a'.repeat(32),
  contractorGroupId: 'contractors',
  loginDomain: 'login.example.test',
};

test('Okta provisioning rejects credential-bearing base URLs', () => {
  expectOptionsError({
    id: 'alpha',
    oktaProvisioning: { ...baseOkta, baseUrl: 'https://:secret@okta.example.test' },
  }, 'Invalid SURF Okta provisioning settings');
});

const baseOidc = { provider: 'okta', issuer: 'https://idp.example.test', clientId: 'client' };

test('OIDC endpoint rejects non-string, oversized, whitespace, password and fragment values', () => {
  const rows = [
    ['non-string', new String('https://idp.example.test')],
    ['oversized', 'https://idp.example.test/' + 'a'.repeat(501)],
    ['whitespace', 'https://idp.example.test '],
    ['password', 'https://:secret@idp.example.test'],
    ['fragment', 'https://idp.example.test/#section'],
  ];
  for (const [name, issuer] of rows) {
    assert.throws(() => companyOptions({
      id: 'alpha',
      oidc: { ...baseOidc, issuer },
    }), (error) => {
      assert.equal(error.message, 'Invalid SURF OIDC settings', name);
      return true;
    }, name);
  }
});

test('embedding service rejects malformed encoder rows', async () => {
  const arrayLike = () => {
    const row = { length: 512, some: () => false };
    row[Symbol.iterator] = function* iterate() {
      for (let index = 0; index < 512; index += 1) yield 0;
    };
    for (let index = 0; index < 512; index += 1) row[index] = 0;
    return row;
  };
  const rows = [
    ['not array', arrayLike],
    ['short vector', () => Array(511).fill(0)],
    ['non-integer', () => {
      const row = Array(512).fill(0);
      row[0] = 1.5;
      return row;
    }],
    ['out of range', () => {
      const row = Array(512).fill(0);
      row[0] = 128;
      return row;
    }],
  ];
  let currentRow = () => Array(512).fill(0);
  class FakeChild extends EventEmitter {}
  const originalSpawn = childProcess.spawn;
  childProcess.spawn = () => {
    const child = new FakeChild();
    child.stdout = new PassThrough();
    child.stdin = new EventEmitter();
    child.kill = () => {};
    child.stdin.write = (chunk) => {
      const texts = JSON.parse(String(chunk));
      const vectors = texts.map(() => currentRow());
      queueMicrotask(() => child.stdout.write(JSON.stringify(vectors) + '\n'));
    };
    return child;
  };
  syncBuiltinESMExports();
  try {
    for (const [name, makeRow] of rows) {
      currentRow = makeRow;
      const embeddings = localEmbeddings();
      try {
        const response = await embeddings.service(new Request('http://local/embeddings', {
          method: 'POST',
          body: JSON.stringify({ query: 'query', documents: ['document'] }),
        }));
        assert.equal(response.status, 503, name);
        assert.equal(await response.text(), '', name);
      } finally {
        embeddings.close();
      }
    }
  } finally {
    childProcess.spawn = originalSpawn;
    syncBuiltinESMExports();
  }
});
