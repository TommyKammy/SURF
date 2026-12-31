// Offline, bounded trial archives. Only process stopped, synthetic installations.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createBackup } from './backup.mjs';
import { restoreBackup } from './restore.mjs';
import { BackupError, safeJoin, scanTree, sha256Hex } from './backup-common.mjs';
import { runPrune } from './prune-common.mjs';
import { withPersistence, reportIsVerified } from './backup-snapshot.mjs';
import { companyOptions, checkCompany } from './company.mjs';
import { WeakSecretError, weakSecret } from '../src/secrets.ts';
import {
  applyAccessApply, buildAccessLedger, planAccessApply,
} from './restore-access.mjs';

const limit = 64 * 1024 * 1024;
const options = { flag:'wx', mode:0o600 };
// Only for writing a new archive. Archives already sealed with a weak key must
// stay readable, or a restore would become impossible.
function refuseWeakKeys(keys) {
  if (process.env.SURF_ENVIRONMENT === 'development') return;
  const weak = Object.keys(keys).filter((name) => typeof keys[name] === 'string' && weakSecret(keys[name]));
  if (weak.length) throw new WeakSecretError(weak);
}
function context(company, kind, key) {
  companyOptions({id:company});
  if (!['audit','backup'].includes(kind) || typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) {
    throw new Error('Expected audit or backup and a 32-byte SURF_VAULT_KEY in lowercase hex');
  }
  return { aad:Buffer.from('surf-vault-v1/' + company + '/' + kind), key:Buffer.from(key,'hex') };
}

async function temporary(action) {
  const root = await mkdtemp(join(tmpdir(),'surf-vault-'));
  try { return await action(root); }
  finally { await rm(root,{recursive:true,force:true}); }
}

const queries = {
  operations:'SELECT event_id,actor_id,action,target_id,correlation_id,occurred_at,policy_revision FROM operations',
  access:'SELECT * FROM access_events',
  reads:'SELECT id,actor_id,action,target_type,target_id,log_from,log_to,correlation_id,occurred_at FROM governance_access_events',
  api:'SELECT * FROM surf_report_reads',
  tickets:'SELECT id,requester_id FROM tickets',
  requests:'SELECT id,requester_id,ticket_id FROM catalog_requests',
  approvals:'SELECT request_id,content_version,step,actor_id,decision,event_id,decided_at FROM catalog_approvals',
  steps:'SELECT request_id,content_version,step_key,approver_id,actor_id,delegated_from,decision,event_id,decided_at FROM catalog_request_steps',
  changes:'SELECT change_id,actor_id,decision,event_id,decided_at FROM change_decisions',
  jobs:'SELECT id,ticket_id,created_by,approved_by,state,result_event_id,completed_at FROM delivery_work_jobs',
  execution:'SELECT job_id,kind,actor_id,occurred_at FROM delivery_work_job_events',
  deliveries:'SELECT id,target_id,recipient_user_id,status,attempts,delivered_at FROM delivery_messages',
};
async function auditRecords(db) {
  const policy = await db.prepare("SELECT retention_days,legal_status FROM governance_retention_policies WHERE id='audit'").first();
  if (!policy) throw new Error('Missing audit retention policy');
  const records = {};
  for (const [name,sql] of Object.entries(queries)) {
    records[name] = (await db.prepare(sql).all()).results;
  }
  if (await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='surf_case_reads'").first()) {
    records.caseAdmissions = (await db.prepare('SELECT * FROM surf_case_admissions').all()).results;
    records.caseReads = (await db.prepare('SELECT * FROM surf_case_reads').all()).results;
  }
  if (await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='surf_proposal_access'").first()) {
    records.proposalAccess = (await db.prepare('SELECT * FROM surf_proposal_access').all()).results;
    records.proposalReviews = (await db.prepare('SELECT * FROM surf_proposal_reviews').all()).results;
  }
  if (await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='surf_draft_access'").first()) {
    records.draftAccess = (await db.prepare('SELECT * FROM surf_draft_access').all()).results;
    records.draftDecisions = (await db.prepare(`SELECT id,client_id,source,item_id,revision,external_fields,
      initial_hash,created_at,expires_at,decision_event,review_id,submitted_revision,request_id FROM surf_request_drafts`).all()).results;
  }
  if (await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='surf_external_targets'").first()) {
    records.externalTargets = (await db.prepare('SELECT * FROM surf_external_targets').all()).results;
  }
  return {policy,records};
}

export function disposition(archive, now = Date.now(), hold = false) {
  const due = archive.createdAt + archive.policy.retention_days * 86400000;
  if (hold) return 'hold';
  if (now < due) return 'retain';
  return archive.policy.legal_status === 'confirmed' ? 'review' : 'pending-policy';
}

async function inspect(root, directory, company, audit = false, createdAt = Date.now()) {
  const copy = join(root,'inspection');
  await cp(join(directory,'data'),copy,{recursive:true});
  return withPersistence(copy,{},async ({db,r2}) => {
    await checkCompany(db,r2,{id:company});
    if (audit) {
      return {
        ...await auditRecords(db),
        accessLedger: await buildAccessLedger(db, { company, now: createdAt }),
      };
    }
  });
}

export async function seal({company, kind, key, source, output, now = Date.now()}) {
  refuseWeakKeys({SURF_VAULT_KEY:key});
  const config = context(company,kind,key);
  const path = join(await realpath(dirname(output)),basename(output));
  if (path.startsWith(await realpath(source) + sep)) throw new Error('Archive must be outside the source');
  const createdAt = now;
  return temporary(async root => {
    const destination = join(root,'snapshot');
    const { manifestSha256 } = await createBackup({source,destination,now:createdAt});
    const data = await inspect(root,destination,company,kind === 'audit',createdAt);
    const archive = {createdAt,manifestSha256,...data};
    if (kind === 'backup') {
      archive.files = [];
      let bytes = 0;
      for (const file of await scanTree(destination)) {
        bytes += file.size;
        if (bytes > limit) throw new Error('Local snapshot exceeds 64 MiB');
        const content = await readFile(safeJoin(destination,file.path));
        archive.files.push([file.path,content.toString('base64')]);
      }
    }
    const plain = Buffer.from(JSON.stringify(archive));
    if (plain.length > 2*limit) throw new Error('Archive exceeds local trial limit');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm',config.key,iv);
    cipher.setAAD(config.aad);
    const encrypted = Buffer.concat([iv,cipher.update(gzipSync(plain)),cipher.final(),cipher.getAuthTag()]);
    await writeFile(path,encrypted,options);
    return {company,kind,createdAt,manifestSha256,sha256:sha256Hex(encrypted)};
  });
}

async function archiveBytes(input) {
  const { size } = await stat(input);
  if (size < 29 || size > 2*limit+65536) throw new Error('Invalid archive size');
  return readFile(input);
}

export async function unseal({company, kind, key, input}) {
  return openArchive(context(company,kind,key),await archiveBytes(input));
}

function openArchive(config, bytes) {
  const cipher = createDecipheriv('aes-256-gcm',config.key,bytes.subarray(0,12));
  cipher.setAAD(config.aad);
  cipher.setAuthTag(bytes.subarray(-16));
  let compressed;
  try {
    compressed = Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]);
  } catch {
    throw new Error('Cannot authenticate archive for this company, purpose and key');
  }
  return JSON.parse(gunzipSync(compressed,{maxOutputLength:2*limit}).toString());
}

function authenticateReceipt(config, payload) {
  const {receiptKey,key} = config;
  if (typeof receiptKey !== 'string' || !/^[a-f0-9]{64}$/.test(receiptKey) || receiptKey === key) {
    throw new Error('Provide an independent SURF_RECEIPT_KEY');
  }
  return createHmac('sha256',Buffer.from(receiptKey,'hex')).update(JSON.stringify(payload)).digest();
}

async function retainedBytes(path,digest) {
  const file = await lstat(path);
  if (!file.isFile() || file.nlink !== 1) throw new Error('Expected independent retained copy');
  const bytes = await archiveBytes(path);
  if (sha256Hex(bytes)!==digest) throw new Error('Retained copy mismatch');
  return bytes;
}

// Keep the receipt outside the copy directory. Signing is independent of the
// vault key so a different, validly encrypted archive cannot replace this one.
export async function preserveAudit(config) {
  const {company,key,input,directory,receipt} = config;
  refuseWeakKeys({SURF_VAULT_KEY:key,SURF_RECEIPT_KEY:config.receiptKey});
  const target = await realpath(directory);
  const source = await realpath(input);
  const receiptDir = await realpath(dirname(receipt));
  if ([source,receiptDir].some(p => p===target || p.startsWith(target+sep))) {
    throw new Error('Separate the retained copy from source and receipt');
  }
  const bytes = await archiveBytes(input);
  const archive = openArchive(context(company,'audit',key),bytes);
  const digest = sha256Hex(bytes);
  const payload = {type:'surf.audit.receipt.v1',company,digest,createdAt:archive.createdAt,
    retainedAt:Date.now(),manifest:archive.manifestSha256};
  const mac = authenticateReceipt(config,payload).toString('hex');
  const path = join(target,digest+'.enc');
  try {
    await writeFile(path,bytes,{flag:'wx',mode:0o400});
  } catch (error) {
    if (error.code!=='EEXIST') throw error;
  }
  await retainedBytes(path,digest);
  await writeFile(receipt,JSON.stringify({payload,mac})+'\n',{flag:'wx',mode:0o400});
  return payload;
}

export async function verifyAuditCopy(config) {
  const {company,key,receipt,directory,hold=false} = config;
  if ((await stat(receipt)).size > 4096) throw new Error('Invalid receipt size');
  const {payload,mac} = JSON.parse(await readFile(receipt,'utf8'));
  if (payload?.type!=='surf.audit.receipt.v1' || payload.company!==company ||
      !/^[a-f0-9]{64}$/.test(payload.digest) || !/^[a-f0-9]{64}$/.test(mac) ||
      !timingSafeEqual(authenticateReceipt(config,payload),Buffer.from(mac,'hex'))) {
    throw new Error('Invalid audit receipt');
  }
  const bytes = await retainedBytes(join(directory,payload.digest+'.enc'),payload.digest);
  const archive = openArchive(context(company,'audit',key),bytes);
  const checkedAt = Date.now();
  const assessment = {type:'surf.audit.check.v1',company,digest:payload.digest,checkedAt,
    reviewAt:archive.createdAt+archive.policy.retention_days*86400000,
    legalStatus:archive.policy.legal_status,disposition:disposition(archive,checkedAt,hold)};
  if (config.output) {
    const mac = authenticateReceipt(config,assessment).toString('hex');
    await writeFile(config.output,JSON.stringify({payload:assessment,mac})+'\n',{flag:'wx',mode:0o400});
  }
  return assessment;
}

export async function planAuditAccess({company, key, input, data, actor, now = Date.now()}) {
  const archive = await unseal({company, kind:'audit', key, input});
  if (!archive.accessLedger) {
    throw new Error('この監査退避には権限の控えがありません。');
  }
  return planAccessApply({data, ledger: archive.accessLedger, actor, company, now});
}

export async function applyAuditAccess({company, key, input, data, actor, confirm, now = Date.now()}) {
  const archive = await unseal({company, kind:'audit', key, input});
  if (!archive.accessLedger) {
    throw new Error('この監査退避には権限の控えがありません。');
  }
  return applyAccessApply({data, ledger: archive.accessLedger, actor, confirm, company, now});
}

export async function recover({company, key, input, target}) {
  const started = Date.now();
  const archive = await unseal({company,kind:'backup',key,input});
  return temporary(async root => {
    const backup = join(root,'snapshot');
    for (const [path,encoded] of archive.files) {
      const file = safeJoin(backup,path);
      await mkdir(dirname(file),{recursive:true});
      await writeFile(file,Buffer.from(encoded,'base64'),options);
    }
    await inspect(root,backup,company);
    await mkdir(target,{mode:0o700});
    const {report,data,reportPath} = await restoreBackup({backup,target});
    if (!reportIsVerified(report) || report.manifest_sha256 !== archive.manifestSha256) {
      throw new Error('Restore checks failed. Keep target offline.');
    }
    await withPersistence(data,{},async ({db,r2}) => {
      await checkCompany(db,r2,{id:company});
      await db.batch([db.prepare('DELETE FROM local_sessions'),db.prepare('UPDATE surf_company SET run=NULL')]);
    });
    return {company,data,reportPath,summary:report.summary,elapsedMs:Date.now()-started,
      snapshotAgeAtStartMs:started-archive.createdAt};
  });
}

export async function pruneVaultArchives({
  company, kind, key, dir, days, apply = false, now = Date.now(), hooks = {},
} = {}) {
  const config = context(company, kind, key);
  return runPrune({
    dir,
    days: days === undefined ? (kind === 'audit' ? 1825 : 30) : days,
    apply,
    now,
    hooks,
    inspect: async (full, entry) => {
      if (!entry.isFile()) return { excluded: true, reason: 'not-file' };
      if (!entry.name.endsWith('.enc')) return { excluded: true, reason: 'not-archive' };
      let archive;
      try {
        archive = openArchive(config, await archiveBytes(full));
      } catch {
        return { excluded: true, reason: 'invalid-archive' };
      }
      const createdAt = Number(archive?.createdAt);
      if (!Number.isFinite(createdAt) || createdAt <= 0) {
        return { excluded: true, reason: 'invalid-archive' };
      }
      if (kind === 'audit' && (!archive.policy || !archive.records)) {
        return { excluded: true, reason: 'invalid-archive' };
      }
      if (kind === 'backup' && !Array.isArray(archive.files)) {
        return { excluded: true, reason: 'invalid-archive' };
      }
      return { createdAt, id: archive.manifestSha256 ?? null };
    },
  });
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const config = {company:process.env.SURF_COMPANY_ID,key:process.env.SURF_VAULT_KEY,receiptKey:process.env.SURF_RECEIPT_KEY};
  if (argv[0] === 'prune') {
    const options = {};
    for (let index = 1; index < argv.length; index += 1) {
      const argument = argv[index];
      if (!argument.startsWith('--')) throw new BackupError('ARGUMENT_INVALID', `不明な引数: ${argument}`);
      const key = argument.slice(2);
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) options[key] = true;
      else { options[key] = next; index += 1; }
    }
    if (typeof options.kind !== 'string' || !['audit', 'backup'].includes(options.kind)) {
      throw new BackupError('ARGUMENT_INVALID', '--kind audit または --kind backup を指定してください。');
    }
    if (typeof options.dir !== 'string') throw new BackupError('ARGUMENT_INVALID', '--dir を指定してください。');
    const result = await pruneVaultArchives({
      company: config.company, key: config.key, kind: options.kind, dir: options.dir,
      days: options.days === undefined ? undefined : options.days,
      apply: options.apply === true,
    });
    console.log(JSON.stringify(result, null, 2));
  } else {
  const [command,input,output,third,fourth] = argv;
  if (command === 'preserve-audit') console.log(await preserveAudit({...config,input,directory:output,receipt:third}));
  else if (command === 'verify-copy') console.log(await verifyAuditCopy({...config,directory:input,receipt:output,
    output:third,hold:process.env.SURF_AUDIT_HOLD==='1'}));
  else if (command === 'restore') console.log(await recover({...config,input,target:output}));
  else if (command === 'plan-access') console.log(JSON.stringify(await planAuditAccess({...config,input,
    data:output,actor:third}),null,2));
  else if (command === 'apply-access') console.log(JSON.stringify(await applyAuditAccess({...config,input,
    data:output,actor:third,confirm:fourth}),null,2));
  else if (command === 'verify-audit') {
    const archive = await unseal({...config,kind:'audit',input});
    console.log({createdAt:archive.createdAt,ledgerCreatedAt:archive.accessLedger?.created_at??null,
      policy:archive.policy,disposition:disposition(archive),
      counts:Object.fromEntries(Object.entries(archive.records).map(([k,v])=>[k,v.length]))});
  } else console.log(await seal({...config,kind:command,source:input,output}));
  }
}
