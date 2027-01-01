import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
import {
  cp, link, lstat, mkdir, mkdtemp, readdir, rm, stat,
  symlink, truncate, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { sha256Hex } from '../local/backup-common.mjs';
import {
  applyAuditAccess, planAuditAccess, preserveAudit, pruneVaultArchives, recover,
  seal, unseal, verifyAuditCopy,
} from '../local/company-vault.mjs';
import { start } from '../local/runtime.mjs';

const LIMIT = 64 * 1024 * 1024;
const root = fileURLToPath(new URL('../', import.meta.url));
const vaultScript = join(root, 'local/company-vault.mjs');
const VERIFIED_MESSAGE = 'Restore checks failed. Keep target offline.';

let baseDir;
let baselineSource;

function cleanEnv(extra = {}) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? '',
    LANG: process.env.LANG ?? 'en_US.UTF-8',
    SURF_ENVIRONMENT: 'development',
    ...extra,
  };
}

function runVaultCli(args, env = {}) {
  return spawnSync(process.execPath, [vaultScript, ...args], {
    cwd: root, env: cleanEnv(env), encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL',
  });
}

async function tempSub(t, prefix = 'surf-vault-case-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

async function copyBaseline(t) {
  const dir = await tempSub(t);
  const data = join(dir, 'data');
  await cp(baselineSource, data, { recursive: true });
  return { dir, data };
}

async function sqlitePath(data) {
  const dir = join(data, 'd1', 'miniflare-D1DatabaseObject');
  const entries = await readdir(dir);
  const name = entries.find((entry) => entry.endsWith('.sqlite') && entry !== 'metadata.sqlite');
  assert.ok(name, 'sqlite file exists');
  return join(dir, name);
}

function encryptArchive({ company, kind, key, archive, iv = randomBytes(12) }) {
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  cipher.setAAD(Buffer.from(`surf-vault-v1/${company}/${kind}`));
  const compressed = gzipSync(Buffer.from(JSON.stringify(archive)));
  return Buffer.concat([iv, cipher.update(compressed), cipher.final(), cipher.getAuthTag()]);
}

function auditArchive(overrides = {}) {
  return {
    createdAt: Date.now() - 1000,
    manifestSha256: 'a'.repeat(64),
    policy: { retention_days: 30, legal_status: 'confirmed' },
    records: {
      operations: [], access: [], reads: [], api: [], tickets: [], requests: [],
      approvals: [], steps: [], changes: [], jobs: [], execution: [], deliveries: [],
    },
    ...overrides,
  };
}

function signReceipt(receiptKey, payload) {
  return createHmac('sha256', Buffer.from(receiptKey, 'hex'))
    .update(JSON.stringify(payload)).digest('hex');
}

async function preparePreserve(t) {
  const dir = await tempSub(t);
  const key = 'a'.repeat(64);
  const bytes = encryptArchive({
    company: 'alpha', kind: 'audit', key, archive: auditArchive(),
  });
  const input = join(dir, 'audit.enc');
  await writeFile(input, bytes);
  const digest = sha256Hex(bytes);
  const target = join(dir, 'custody');
  await mkdir(target, { mode: 0o700 });
  const receipt = join(dir, 'receipt.json');
  return { dir, key, bytes, input, digest, target, receipt };
}

async function prepareVerify(t, {
  archive = auditArchive(), payloadChange = null, macChange = null,
} = {}) {
  const dir = await tempSub(t);
  const key = randomBytes(32).toString('hex');
  const receiptKey = randomBytes(32).toString('hex');
  const bytes = encryptArchive({ company: 'alpha', kind: 'audit', key, archive });
  const digest = sha256Hex(bytes);
  const directory = join(dir, 'custody');
  await mkdir(directory, { mode: 0o700 });
  await writeFile(join(directory, digest + '.enc'), bytes, { mode: 0o600 });
  let payload = {
    type: 'surf.audit.receipt.v1',
    company: 'alpha',
    digest,
    createdAt: archive.createdAt,
    retainedAt: Date.now(),
    manifest: archive.manifestSha256,
  };
  if (payloadChange) payload = payloadChange(payload);
  const mac = macChange ? macChange(payload, signReceipt(receiptKey, payload))
    : signReceipt(receiptKey, payload);
  const receipt = join(dir, 'receipt.json');
  await writeFile(receipt, JSON.stringify({ payload, mac }) + '\n');
  return { dir, key, receiptKey, directory, receipt, digest, payload };
}

before(async () => {
  baseDir = await mkdtemp(join(tmpdir(), 'surf-vault-guards-'));
  baselineSource = join(baseDir, 'source');
  const app = await start({
    environment: 'production', persist: baselineSource,
    company: { id: 'alpha', mode: 'locked' },
  });
  await app.mf.dispose();
});

after(async () => {
  if (baseDir) await rm(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('vault context requires a string key', async (t) => {
  const dir = await tempSub(t);
  const output = join(dir, 'out.enc');
  await assert.rejects(seal({
    company: 'alpha', kind: 'backup', key: new String('a'.repeat(64)),
    source: join(dir, 'missing-source'), output,
  }), (error) => {
    assert.equal(error.message, 'Expected audit or backup and a 32-byte SURF_VAULT_KEY in lowercase hex');
    return true;
  });
  await assert.rejects(stat(output), (error) => error.code === 'ENOENT');
});

test('audit archive seal requires an audit retention policy', async (t) => {
  const { dir, data } = await copyBaseline(t);
  const sqlite = await sqlitePath(data);
  const db = new DatabaseSync(sqlite);
  try {
    db.exec("DELETE FROM governance_retention_policies WHERE id='audit'");
  } finally {
    db.close();
  }
  const output = join(dir, 'audit.enc');
  const key = randomBytes(32).toString('hex');
  await assert.rejects(seal({ company: 'alpha', kind: 'audit', key, source: data, output }), (error) => {
    assert.equal(error.message, 'Missing audit retention policy');
    return true;
  });
  await assert.rejects(stat(output), (error) => error.code === 'ENOENT');
});

test('vault archive must be outside its source tree', async (t) => {
  const { data } = await copyBaseline(t);
  const output = join(data, 'inside.enc');
  const key = randomBytes(32).toString('hex');
  await assert.rejects(seal({ company: 'alpha', kind: 'backup', key, source: data, output }), (error) => {
    assert.equal(error.message, 'Archive must be outside the source');
    return true;
  });
  await assert.rejects(stat(output), (error) => error.code === 'ENOENT');
});

test('backup archive rejects snapshots larger than 64 MiB', async (t) => {
  const { dir, data } = await copyBaseline(t);
  const oversize = join(data, 'oversize.bin');
  await writeFile(oversize, '');
  await truncate(oversize, LIMIT + 1);
  const output = join(dir, 'large.enc');
  const key = randomBytes(32).toString('hex');
  await assert.rejects(seal({ company: 'alpha', kind: 'backup', key, source: data, output }), (error) => {
    assert.equal(error.message, 'Local snapshot exceeds 64 MiB');
    return true;
  });
  await assert.rejects(stat(output), (error) => error.code === 'ENOENT');
});

test('unseal rejects archives larger than the local size limit', async (t) => {
  const dir = await tempSub(t);
  const input = join(dir, 'huge.enc');
  await writeFile(input, '');
  await truncate(input, 2 * LIMIT + 65536 + 1);
  await assert.rejects(unseal({
    company: 'alpha', kind: 'backup', key: randomBytes(32).toString('hex'), input,
  }), (error) => {
    assert.equal(error.message, 'Invalid archive size');
    return true;
  });
});

test('audit receipt requires an independent hexadecimal receipt key', async (t) => {
  const rows = [
    ['non-string', new String('b'.repeat(64))],
    ['short string', 'short'],
  ];
  for (const [name, receiptKey] of rows) {
    const setup = await preparePreserve(t);
    await assert.rejects(preserveAudit({
      company: 'alpha', key: setup.key, input: setup.input,
      directory: setup.target, receipt: setup.receipt, receiptKey,
    }), (error) => {
      assert.equal(error.message, 'Provide an independent SURF_RECEIPT_KEY', name);
      return true;
    }, name);
    assert.deepEqual(await readdir(setup.target), [], name);
    await assert.rejects(stat(setup.receipt), (error) => error.code === 'ENOENT', name);
  }
});

test('retained audit copy rejects symbolic links and hard links', async (t) => {
  {
    const setup = await preparePreserve(t);
    const retained = join(setup.target, setup.digest + '.enc');
    await symlink(setup.input, retained);
    assert.equal((await lstat(retained)).nlink, 1);
    await assert.rejects(preserveAudit({
      company: 'alpha', key: setup.key, input: setup.input,
      directory: setup.target, receipt: setup.receipt, receiptKey: 'b'.repeat(64),
    }), (error) => {
      assert.equal(error.message, 'Expected independent retained copy');
      return true;
    });
    await assert.rejects(stat(setup.receipt), (error) => error.code === 'ENOENT');
  }
  {
    const setup = await preparePreserve(t);
    await link(setup.input, join(setup.target, setup.digest + '.enc'));
    assert.equal((await lstat(join(setup.target, setup.digest + '.enc'))).nlink, 2);
    await assert.rejects(preserveAudit({
      company: 'alpha', key: setup.key, input: setup.input,
      directory: setup.target, receipt: setup.receipt, receiptKey: 'b'.repeat(64),
    }), (error) => {
      assert.equal(error.message, 'Expected independent retained copy');
      return true;
    });
    await assert.rejects(stat(setup.receipt), (error) => error.code === 'ENOENT');
  }
});

test('retained audit copy reports a write failure when the target is not a directory', async (t) => {
  const setup = await preparePreserve(t);
  const blocked = join(setup.dir, 'blocked-target');
  await writeFile(blocked, 'plain file');
  await assert.rejects(preserveAudit({
    company: 'alpha', key: setup.key, input: setup.input,
    directory: blocked, receipt: setup.receipt, receiptKey: 'b'.repeat(64),
  }), (error) => {
    assert.equal(error.code, 'ENOTDIR');
    return true;
  });
  assert.equal((await lstat(blocked)).isFile(), true);
  await assert.rejects(stat(setup.receipt), (error) => error.code === 'ENOENT');
});

test('retained audit copy refuses a directory at the retained path', async (t) => {
  const setup = await preparePreserve(t);
  const retained = join(setup.target, setup.digest + '.enc');
  await mkdir(retained);
  await assert.rejects(preserveAudit({
    company: 'alpha', key: setup.key, input: setup.input,
    directory: setup.target, receipt: setup.receipt, receiptKey: 'b'.repeat(64),
  }), (error) => {
    assert.equal(error.message, 'Expected independent retained copy');
    return true;
  });
  assert.equal((await lstat(retained)).isDirectory(), true);
  await assert.rejects(stat(setup.receipt), (error) => error.code === 'ENOENT');
});

test('retained audit copy reports a storage failure as it is', async (t) => {
  const setup = await preparePreserve(t);
  const retained = setup.digest + '.enc';
  const original = fs.promises.writeFile;
  fs.promises.writeFile = async (path, ...rest) => {
    if (String(path).endsWith(retained)) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    return original.call(fs.promises, path, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(preserveAudit({
      company: 'alpha', key: setup.key, input: setup.input,
      directory: setup.target, receipt: setup.receipt, receiptKey: 'b'.repeat(64),
    }), { code: 'ENOSPC' });
  } finally {
    fs.promises.writeFile = original;
    syncBuiltinESMExports();
  }
  await assert.rejects(stat(setup.receipt), { code: 'ENOENT' });
});

test('audit copy verification rejects oversized receipts and invalid receipt fields', async (t) => {
  {
    const dir = await tempSub(t);
    const receipt = join(dir, 'receipt.json');
    await writeFile(receipt, 'x'.repeat(4097));
    const output = join(dir, 'check.json');
    await assert.rejects(verifyAuditCopy({
      company: 'alpha', key: randomBytes(32).toString('hex'), receiptKey: randomBytes(32).toString('hex'),
      receipt, directory: dir, output,
    }), (error) => {
      assert.equal(error.message, 'Invalid receipt size');
      return true;
    });
    await assert.rejects(stat(output), (error) => error.code === 'ENOENT');
  }
  {
    const setup = await prepareVerify(t, {
      payloadChange: (payload) => ({ ...payload, type: 'other.receipt' }),
    });
    const output = join(setup.dir, 'check.json');
    await assert.rejects(verifyAuditCopy({
      company: 'alpha', key: setup.key, receiptKey: setup.receiptKey,
      receipt: setup.receipt, directory: setup.directory, output,
    }), (error) => {
      assert.equal(error.message, 'Invalid audit receipt');
      return true;
    });
    await assert.rejects(stat(output), (error) => error.code === 'ENOENT');
  }
  {
    const setup = await prepareVerify(t, {
      payloadChange: (payload) => ({ ...payload, digest: 'not-a-digest' }),
    });
    await assert.rejects(verifyAuditCopy({
      company: 'alpha', key: setup.key, receiptKey: setup.receiptKey,
      receipt: setup.receipt, directory: setup.directory,
    }), (error) => {
      assert.equal(error.message, 'Invalid audit receipt');
      return true;
    });
  }
  {
    const setup = await prepareVerify(t, {
      macChange: (_payload, valid) => {
        assert.match(valid, /[a-f]/);
        return valid.toUpperCase();
      },
    });
    await assert.rejects(verifyAuditCopy({
      company: 'alpha', key: setup.key, receiptKey: setup.receiptKey,
      receipt: setup.receipt, directory: setup.directory,
    }), (error) => {
      assert.equal(error.message, 'Invalid audit receipt');
      return true;
    });
  }
});

test('audit access planning requires a saved access ledger', async (t) => {
  const dir = await tempSub(t);
  const key = randomBytes(32).toString('hex');
  const input = join(dir, 'audit.enc');
  await writeFile(input, encryptArchive({
    company: 'alpha', kind: 'audit', key, archive: auditArchive({ accessLedger: undefined }),
  }));
  const data = join(dir, 'no-data');
  await assert.rejects(planAuditAccess({
    company: 'alpha', key, input, data, actor: 'admin',
  }), (error) => {
    assert.equal(error.message, 'この監査退避には権限の控えがありません。');
    return true;
  });
  await assert.rejects(stat(data), (error) => error.code === 'ENOENT');
});

test('audit access apply requires a saved access ledger', async (t) => {
  const dir = await tempSub(t);
  const key = randomBytes(32).toString('hex');
  const input = join(dir, 'audit.enc');
  await writeFile(input, encryptArchive({
    company: 'alpha', kind: 'audit', key, archive: auditArchive({ accessLedger: undefined }),
  }));
  const data = join(dir, 'no-data');
  await assert.rejects(applyAuditAccess({
    company: 'alpha', key, input, data, actor: 'admin', confirm: 'a'.repeat(64),
  }), (error) => {
    assert.equal(error.message, 'この監査退避には権限の控えがありません。');
    return true;
  });
  await assert.rejects(stat(data), (error) => error.code === 'ENOENT');
});

test('recovery rejects a restored manifest that differs from the archive digest', async (t) => {
  const dir = await tempSub(t);
  const key = randomBytes(32).toString('hex');
  const backupFile = join(dir, 'fixture.enc');
  await seal({
    company: 'alpha', kind: 'backup', key, source: baselineSource, output: backupFile,
  });
  const archived = await unseal({ company: 'alpha', kind: 'backup', key, input: backupFile });
  const other = archived.manifestSha256 === 'f'.repeat(64) ? 'e'.repeat(64) : 'f'.repeat(64);
  const input = join(dir, 'tampered.enc');
  await writeFile(input, encryptArchive({
    company: 'alpha', kind: 'backup', key,
    archive: { ...archived, manifestSha256: other },
  }));
  const target = join(dir, 'restored');
  await assert.rejects(recover({ company: 'alpha', key, input, target }), (error) => {
    assert.equal(error.message, VERIFIED_MESSAGE);
    return true;
  });
});

test('vault prune excludes archives with invalid dates or kind-specific fields', async (t) => {
  const now = Date.now();
  const rows = [
    ['non-finite date', 'backup', { createdAt: 'not-a-number', manifestSha256: 'a'.repeat(64), files: [] }],
    ['zero date', 'backup', { createdAt: 0, manifestSha256: 'a'.repeat(64), files: [] }],
    ['audit without policy', 'audit', {
      createdAt: now - 1000, manifestSha256: 'a'.repeat(64),
      records: { operations: [] },
    }],
    ['audit without records', 'audit', {
      createdAt: now - 1000, manifestSha256: 'a'.repeat(64),
      policy: { retention_days: 30, legal_status: 'confirmed' },
    }],
    ['backup with non-array files', 'backup', {
      createdAt: now - 1000, manifestSha256: 'a'.repeat(64), files: {},
    }],
  ];
  for (const [name, kind, invalid] of rows) {
    const dir = await tempSub(t);
    const key = randomBytes(32).toString('hex');
    const good = kind === 'audit'
      ? auditArchive({ createdAt: now - 500 })
      : { createdAt: now - 500, manifestSha256: 'b'.repeat(64), files: [] };
    await writeFile(join(dir, 'good.enc'), encryptArchive({ company: 'alpha', kind, key, archive: good }));
    await writeFile(join(dir, 'bad.enc'), encryptArchive({ company: 'alpha', kind, key, archive: invalid }));
    const result = await pruneVaultArchives({ company: 'alpha', kind, key, dir, now });
    const excluded = result.excluded.find((item) => item.name === 'bad.enc');
    assert.equal(excluded?.reason, 'invalid-archive', name);
    assert.equal(result.delete.some((item) => item.name === 'bad.enc'), false, name);
    assert.equal(result.keep.some((item) => item.name === 'bad.enc'), false, name);
    await stat(join(dir, 'bad.enc'));
  }
});

test('audit archive accepts the size limit and refuses one byte over it', { timeout: 300_000 }, async (t) => {
  const key = randomBytes(32).toString('hex');
  const now = Date.parse('2026-01-01T00:00:00.000Z');
  const chunk = 8_000_000;
  const probePad = 1024;
  const rows = 16;
  const makeSource = async (padLength) => {
    const { dir, data } = await copyBaseline(t);
    const db = new DatabaseSync(await sqlitePath(data));
    try {
      db.exec('BEGIN');
      const insert = db.prepare(`INSERT INTO access_events
        (correlation_id,actor_id,action,reason_code,occurred_at)
        VALUES (?,NULL,'size.probe',?,'2026-01-01T00:00:00.000Z')`);
      for (let index = 0; index < rows; index += 1) {
        insert.run(`size-probe-${String(index).padStart(2, '0')}`, 'a'.repeat(chunk));
      }
      insert.run('size-probe-pad', 'a'.repeat(padLength));
      db.exec('COMMIT');
    } finally {
      db.close();
    }
    return { dir, data };
  };

  const probe = await makeSource(probePad);
  let probeArchive;
  let probeText;
  const probeOutput = join(probe.dir, 'probe.enc');
  await seal({ company: 'alpha', kind: 'audit', key, source: probe.data, output: probeOutput, now });
  probeArchive = await unseal({ company: 'alpha', kind: 'audit', key, input: probeOutput });
  assert.equal(probeArchive.records.access.length, rows + 1);
  assert.equal(probeArchive.records.access.find(
    (row) => row.correlation_id === 'size-probe-pad').reason_code.length, probePad);
  probeText = JSON.stringify(probeArchive);
  const probePlain = Buffer.byteLength(probeText);
  const exactPad = probePad + (2 * LIMIT - probePlain);
  assert.equal(probePlain + (exactPad - probePad), 2 * LIMIT);
  assert.ok(exactPad > probePad && exactPad < 10_000_000);
  probeArchive = null;
  probeText = null;
  await rm(probe.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

  const exactSource = await makeSource(exactPad);
  const exactOutput = join(exactSource.dir, 'exact.enc');
  const exact = await seal({
    company: 'alpha', kind: 'audit', key, source: exactSource.data, output: exactOutput, now,
  });
  assert.match(exact.sha256, /^[a-f0-9]{64}$/);
  const exactInfo = await stat(exactOutput);
  assert.equal(exactInfo.isFile(), true);
  assert.ok(exactInfo.size > 0);
  await rm(exactSource.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

  const overSource = await makeSource(exactPad + 1);
  const overOutput = join(overSource.dir, 'over.enc');
  await assert.rejects(seal({
    company: 'alpha', kind: 'audit', key, source: overSource.data, output: overOutput, now,
  }), (error) => {
    assert.equal(error.message, 'Archive exceeds local trial limit');
    return true;
  });
  await assert.rejects(stat(overOutput), (error) => error.code === 'ENOENT');
});

test('vault prune CLI rejects invalid arguments before touching archives', async (t) => {
  {
    const result = runVaultCli(['prune', 'bad']);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /BackupError: 不明な引数: bad/);
  }
  {
    const dir = await tempSub(t);
    const result = runVaultCli(['prune', '--kind', 'other', '--dir', dir], {
      SURF_COMPANY_ID: 'alpha', SURF_VAULT_KEY: 'a'.repeat(64),
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /BackupError: --kind audit または --kind backup を指定してください。/);
  }
  {
    const result = runVaultCli(['prune', '--kind', 'audit'], {
      SURF_COMPANY_ID: 'alpha', SURF_VAULT_KEY: 'short',
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /BackupError: --dir を指定してください。/);
  }
});
