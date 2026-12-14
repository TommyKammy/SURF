import { ocrAsset } from './policy-ocr/assets.mjs';
import { localEmbeddings } from './policy-embeddings.mjs';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { indexClauses } from '../src/policy-clauses.ts';
import { splitSqlStatements } from './sql-statements.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function isApplied(db, version) {
  return !!(await db.prepare('SELECT version FROM local_migrations WHERE version = ?').bind(version).first());
}

// The ledger row is the last statement in the same D1 batch as the migration,
// so either the whole migration and its ledger row commit or neither does.
export async function applyMigration(db, version, sql, source = version) {
  if (await isApplied(db, version)) return false;
  // Parse before opening the batch: an incomplete file must not reach D1 at all.
  const parts = splitSqlStatements(sql, source);
  await db.batch([
    ...parts.map((part) => db.prepare(part)),
    db.prepare('INSERT INTO local_migrations(version) VALUES (?)').bind(version),
  ]);
  return true;
}

async function apply(db, file, version) {
  if (await isApplied(db, version)) return false;
  const sql = await readFile(file, 'utf8');
  return applyMigration(db, version, sql, version);
}

export async function start({
  port = 0, persist = false, embeddings = false, modules, modulesRoot, assist, outboundService, qualityReport, monitorDemo=false, dialogComparison,
  migrationsDir = new URL('../migrations/', import.meta.url),
  chatSigningSecret = process.env.SURF_CHAT_SIGNING_SECRET,
} = {}) {
  const workerModules = modules ?? [{ type: 'ESModule', path: root + 'dist/index.js' }];
  const workerModulesRoot = modulesRoot ?? (modules === undefined ? root + 'dist' : root);
  // Localhost-only signing material. By default it is random for each process
  // and is never written to D1, R2, or the persistence directory. An explicit
  // value is only for a local process that must accept an existing link.
  const attachmentSigningKey = process.env.SURF_ATTACHMENT_SIGNING_KEY ??
    randomBytes(32).toString('hex');
  // The Slack / Teams mock events are signed with this secret. Like the
  // attachment key it is random for each process unless it is given, so only
  // a local sender started with the same SURF_CHAT_SIGNING_SECRET can sign.
  const chatSecret = chatSigningSecret || randomBytes(32).toString('hex');
  const native=embeddings===true && process.platform==='darwin' ? localEmbeddings() : null;
  const vectorService=native?.service ?? (typeof embeddings==='function' ? embeddings : undefined);
  const mf = new Miniflare({ ...convertV4MiniflareOptions({
    ...(outboundService ? { outboundService } : {}),
    serviceBindings: { POLICY_OCR_ASSETS:ocrAsset, ...(vectorService ? {POLICY_EMBEDDINGS:vectorService} : {}) },
    host: '127.0.0.1',
    port,
    cf: false,
    compatibilityDate: '2026-12-08',
    modules: workerModules,
    modulesRoot: workerModulesRoot,
    d1Databases: { DB: 'surf-local' },
    // Without a persistence path Miniflare keeps this bucket for the lifetime
    // of the process. With one, D1 and R2 are stored side by side.
    r2Buckets: { ATTACHMENTS: 'surf-attachments-local' },
    bindings: {
      ...(monitorDemo && outboundService ? { SURF_MONITOR_DEMO:'1' } : {}),
      ...(monitorDemo && outboundService && dialogComparison ? { SURF_DIALOG_COMPARISON:JSON.stringify(dialogComparison) } : {}),
      ...(qualityReport ? { SURF_QUALITY_REPORT: JSON.stringify(qualityReport) } : {}),
      ATTACHMENT_SIGNING_KEY: attachmentSigningKey, CHAT_SIGNING_SECRET: chatSecret,
      ...(assist?.enabled ? {
        OPENAI_API_KEY: assist.openai || '', OPENCODE_GO_API_KEY: assist['opencode-go'] || '',
      } : {}),
    },
    resourcePersistencePath: persist || undefined,
    assets: {
      directory: root + 'public',
      binding: 'ASSETS',
      run_worker_first: true,
      routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
    },
  }), telemetry: { enabled: false }, enableDevRegistry: false });
  try {
    const db = await mf.getD1Database('DB');
    await db.prepare('CREATE TABLE IF NOT EXISTS local_migrations (version TEXT PRIMARY KEY NOT NULL)').run();
    const migrationRoot = migrationsDir instanceof URL ? fileURLToPath(migrationsDir) : migrationsDir;
    for (const file of (await readdir(migrationRoot)).sort()) {
      if (/^\d+_.+\.sql$/.test(file)) await apply(db, join(migrationRoot, file), file);
    }
    if (await isApplied(db,'0054_policy_clauses.sql')) await backfillPolicyClauses(db);
    await apply(db, new URL('./seed.sql', import.meta.url), 'local-seed-v1');
    await apply(db, new URL('./catalog-seed.sql', import.meta.url), 'local-catalog-seed-v1');
    await apply(db, new URL('./fulfillment-seed.sql', import.meta.url), 'local-fulfillment-seed-v1');
    // Startup tests may apply only some migrations; the ledger seed needs its tables.
    if (await db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'saas_license_assignments'").first()) {
      await apply(db, new URL('./license-seed.sql', import.meta.url), 'local-license-seed-v1');
    }
    if (native) {
      const dispose=mf.dispose.bind(mf);
      mf.dispose=async()=>{native.close();await dispose();};
    }
    return { mf, db, url: await mf.ready };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}

// Only pre-index approvals need work. Each version is atomic and restartable.
// Never take a new checksum as evidence that an altered transcript was approved.
export async function backfillPolicyClauses(db) {
  let after='';
  for (;;) {
    const {results}=await db.prepare(`SELECT v.id,v.title,v.body,v.body_sha256 FROM policy_versions v
      JOIN policy_decisions d ON d.version_id=v.id AND d.outcome='approved'
      WHERE v.id>? AND NOT EXISTS (SELECT 1 FROM policy_clauses c WHERE c.version_id=v.id)
      ORDER BY v.id LIMIT 4`).bind(after).all();
    for (const row of results) {
      after=row.id;
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(row.body));
      if (Buffer.from(digest).toString('hex')!==row.body_sha256) {
        console.warn('Policy transcript checksum mismatch, skipped indexing',row.id);
        continue;
      }
      const queries=indexClauses(db,row.id,row.body_sha256,row.body,row.title);
      if (queries.length) await db.batch(queries);
    }
    if (results.length<4) return;
  }
}
