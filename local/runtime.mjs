import { ocrAsset } from './policy-ocr/assets.mjs';
import { localEmbeddings } from './policy-embeddings.mjs';
import { randomBytes } from 'node:crypto';
import { readdir, readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { indexClauses } from '../src/policy-clauses.ts';
import { runRestoreRetentionDeletion } from '../dist/index.js';
import { developmentSettings } from '../src/environment.ts';
import { WeakSecretError, weakSecrets } from '../src/secrets.ts';
import { splitSqlStatements } from './sql-statements.mjs';
import { checkCompany, companyOptions, upgradeCompany } from './company.mjs';
import {
  BACKUP_FORMAT, BACKUP_MANIFEST_FILE, RESTORE_PENDING_FILE, RESTORE_PENDING_TABLE, pathExists,
} from './backup-common.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function isApplied(db, version) {
  return !!(await db.prepare('SELECT version FROM local_migrations WHERE version = ?').bind(version).first());
}

// Refuse a persistence written by the other environment before any write.
async function checkStorageEnvironment(db, environment) {
  const hasLedger = await db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='local_migrations'",
  ).first();
  if (!hasLedger) return;
  if (environment === 'production') {
    const seed = await db.prepare(`SELECT version FROM local_migrations
      WHERE version IN ('local-seed-v1','local-catalog-seed-v1','local-fulfillment-seed-v1','local-license-seed-v1')
      LIMIT 1`).first();
    if (seed) {
      throw new Error('開発用の架空のデータが入った保存先は、本番環境で起動できません。本番では新しい保存先を指定してください。開発で使う場合は SURF_ENVIRONMENT=development を指定してください。');
    }
  } else if (environment === 'development') {
    if (await db.prepare("SELECT 1 FROM local_migrations WHERE version = 'local-production-v1'").first()) {
      throw new Error('本番環境で作った保存先は、開発環境で起動できません。架空の利用者が混ざるためです。SURF_ENVIRONMENT=production を指定するか、開発用の別の保存先を指定してください。');
    }
  }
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
  company: companyInput,
  environment = process.env.SURF_ENVIRONMENT,
  port = 0, persist = false, embeddings = false, modules, modulesRoot, assist, outboundService, qualityReport, monitorDemo=false, dialogComparison,
  migrationsDir = new URL('../migrations/', import.meta.url),
  chatSigningSecret = process.env.SURF_CHAT_SIGNING_SECRET,
} = {}) {
  let normalizedEnvironment;
  if (environment === undefined || environment === '') normalizedEnvironment = 'production';
  else if (environment === 'development' || environment === 'production') normalizedEnvironment = environment;
  else throw new Error('Invalid SURF_ENVIRONMENT');
  const company = companyInput === undefined ? undefined : companyOptions(companyInput);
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
  const bindings = {
    ...(monitorDemo && outboundService ? { SURF_MONITOR_DEMO:'1' } : {}),
    ...(monitorDemo && outboundService && dialogComparison ? { SURF_DIALOG_COMPARISON:JSON.stringify(dialogComparison) } : {}),
    ...(qualityReport ? { SURF_QUALITY_REPORT: JSON.stringify(qualityReport) } : {}),
    ...(company ? { SURF_COMPANY: JSON.stringify({...company,caseCursorSecret:randomBytes(32).toString('hex')}) } : persist ? { SURF_UNSCOPED_PERSISTENCE:'1' } : {}),
    ATTACHMENT_SIGNING_KEY: company ? randomBytes(32).toString('hex') : attachmentSigningKey,
    CHAT_SIGNING_SECRET: company ? randomBytes(32).toString('hex') : chatSecret,
    ...(assist?.enabled ? {
      OPENAI_API_KEY: assist.openai || '', OPENCODE_GO_API_KEY: assist['opencode-go'] || '',
    } : {}),
    SURF_ENVIRONMENT: normalizedEnvironment,
  };
  const blocked = developmentSettings(bindings);
  if (blocked.length) {
    throw new Error(`本番環境では開発用の設定を使えません（${blocked.join('、')}）。開発で使う場合は SURF_ENVIRONMENT=development を指定し、npm run dev などの開発用コマンドを使用してください。環境の宣言は docs/environments.md にあります。`);
  }
  const weak = await weakSecrets(bindings);
  if (weak.length) {
    throw new WeakSecretError(weak);
  }
  const persistPath = persist ? resolve(String(persist)) : null;
  if (persistPath) {
    if (await pathExists(join(persistPath, RESTORE_PENDING_FILE))) {
      throw new Error(`復元したデータは権限の控えを適用するまで起動できません。先に node local/restore-access.mjs plan --data ${persistPath} --ledger <控え> --actor <管理者ID> を実行し、表示された SHA-256 を --confirm に付けて node local/restore-access.mjs apply --data ${persistPath} --ledger <控え> --actor <管理者ID> --confirm <SHA-256> を実行してください。`);
    }
    const backupRoot = dirname(await pathExists(persistPath) ? await realpath(persistPath) : persistPath);
    const backupManifest = join(backupRoot, BACKUP_MANIFEST_FILE);
    if (await pathExists(backupManifest)) {
      let format = null;
      try {
        format = JSON.parse(await readFile(backupManifest, 'utf8'))?.format ?? null;
      } catch {
        format = null;
      }
      if (format === BACKUP_FORMAT) {
        throw new Error(`バックアップの data/ は直接起動できません。node local/restore.mjs --backup ${backupRoot} --target <新しい復元先> で復元してください。`);
      }
    }
  }
  const native=embeddings===true && process.platform==='darwin' ? localEmbeddings() : null;
  const vectorService=native?.service ?? (typeof embeddings==='function' ? embeddings : undefined);
  const mf = new Miniflare({ ...convertV4MiniflareOptions({
    ...(outboundService ? { outboundService } : {}),
    serviceBindings: { POLICY_OCR_ASSETS:ocrAsset, ...(vectorService ? {POLICY_EMBEDDINGS:vectorService} : {}) },
    host: '127.0.0.1',
    port,
    cf: false,
    compatibilityDate: '2026-12-08',
    compatibilityFlags: ['fetch_redirect_error'],
    modules: workerModules,
    modulesRoot: workerModulesRoot,
    d1Databases: { DB: 'surf-local' },
    // Without a persistence path Miniflare keeps this bucket for the lifetime
    // of the process. With one, D1 and R2 are stored side by side.
    r2Buckets: { ATTACHMENTS: 'surf-attachments-local' },
    bindings,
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
    const bucket = await mf.getR2Bucket('ATTACHMENTS');
    if (persistPath && await db.prepare(
      `SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`,
    ).bind(RESTORE_PENDING_TABLE).first()) {
      throw new Error(`復元したデータは権限の控えを適用するまで起動できません。先に node local/restore-access.mjs plan --data ${persistPath} --ledger <控え> --actor <管理者ID> を実行し、表示された SHA-256 を --confirm に付けて node local/restore-access.mjs apply --data ${persistPath} --ledger <控え> --actor <管理者ID> --confirm <SHA-256> を実行してください。`);
    }
    await checkStorageEnvironment(db, normalizedEnvironment);
    await checkCompany(db, bucket, company, {initialize:true});
    await db.prepare('CREATE TABLE IF NOT EXISTS local_migrations (version TEXT PRIMARY KEY NOT NULL)').run();
    if (normalizedEnvironment === 'production') {
      await db.prepare("INSERT OR IGNORE INTO local_migrations(version) VALUES ('local-production-v1')").run();
    }
    const migrationRoot = migrationsDir instanceof URL ? fileURLToPath(migrationsDir) : migrationsDir;
    for (const file of (await readdir(migrationRoot)).sort()) {
      if (/^\d+_.+\.sql$/.test(file)) await apply(db, join(migrationRoot, file), file);
    }
    if (await isApplied(db,'0054_policy_clauses.sql')) await backfillPolicyClauses(db);
    if (normalizedEnvironment === 'development') {
      await apply(db, new URL('./seed.sql', import.meta.url), 'local-seed-v1');
      await apply(db, new URL('./catalog-seed.sql', import.meta.url), 'local-catalog-seed-v1');
      await apply(db, new URL('./fulfillment-seed.sql', import.meta.url), 'local-fulfillment-seed-v1');
      // Startup tests may apply only some migrations; the ledger seed needs its tables.
      if (await db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'saas_license_assignments'").first()) {
        await apply(db, new URL('./license-seed.sql', import.meta.url), 'local-license-seed-v1');
      }
    }
    if (company) {
      await upgradeCompany(db);
      await apply(db, new URL('./access-ledger-exports.sql', import.meta.url), 'local-access-ledger-exports-v1');
      await apply(db, new URL('./oidc-sso.sql', import.meta.url), 'local-oidc-sso-v1');
      await apply(db, new URL('./scim-v2.sql', import.meta.url), 'local-scim-v2-v1');
      if (company.scheduler) {
        if (!await isApplied(db, 'local-scheduler-v1')) {
          if (await db.prepare("SELECT 1 FROM users WHERE id = 'system-scheduler'").first()) {
            throw new Error('system-scheduler の行が既に存在するため起動できません。定時の処理の行を確認してください。');
          }
          await apply(db, new URL('./scheduler.sql', import.meta.url), 'local-scheduler-v1');
        }
        if (!await db.prepare("SELECT 1 FROM users WHERE id = 'system-scheduler'").first()) {
          throw new Error('system-scheduler の行を確認できません。定時の処理の行を確認してください。');
        }
        await apply(db, new URL('./monitoring.sql', import.meta.url), 'local-monitoring-v1');
        await apply(db, new URL('./retention-runs.sql', import.meta.url), 'local-retention-runs-v1');
      }
      if (!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='surf_oidc_sessions'").first()) {
        await db.prepare('CREATE TABLE surf_oidc_sessions (token TEXT PRIMARY KEY NOT NULL)').run();
      }
      await apply(db, new URL('./incident-workflow.sql', import.meta.url), 'local-incident-workflow-v1');
      await apply(db, new URL('./incident-transfer.sql', import.meta.url), 'local-incident-transfer-v1');
      await apply(db, new URL('./incident-notices.sql', import.meta.url), 'local-incident-notices-v1');
      await apply(db, new URL('./incident-notices-v2.sql', import.meta.url), 'local-incident-notices-v2');
      await apply(db, new URL('./incident-closure.sql', import.meta.url), 'local-incident-closure-v1');
      await apply(db, new URL('./incident-guidance.sql', import.meta.url), 'local-incident-guidance-v1');
      await apply(db, new URL('./incident-review.sql', import.meta.url), 'local-incident-review-v1');
      await apply(db, new URL('./manager-routing.sql', import.meta.url), 'local-manager-routing-v1');
      await apply(db, new URL('./entra-sync.sql', import.meta.url), 'local-entra-sync-v1');
      await apply(db, new URL('./approval-mail.sql', import.meta.url), 'local-approval-mail-v1');
      await apply(db, new URL('./phase3-routing.sql', import.meta.url), 'local-phase3-routing-v1');
      await apply(db, new URL('./contractor-work.sql', import.meta.url), 'local-contract-work-v1');
      await apply(db, new URL('./okta-provisioning.sql', import.meta.url), 'local-okta-provisioning-v1');
      await apply(db, new URL('./channel-demo.sql', import.meta.url), 'local-channel-demo-v1');
      await apply(db, new URL('./asset-ledger.sql', import.meta.url), 'local-asset-ledger-v1');
      await apply(db, new URL('./equipment-loans.sql', import.meta.url), 'local-equipment-loans-v1');
      await apply(db, new URL('./asset-lifecycle.sql', import.meta.url), 'local-asset-lifecycle-v1');
      await apply(db, new URL('./device-work.sql', import.meta.url), 'local-device-work-v1');
      await apply(db, new URL('./asset-review.sql', import.meta.url), 'local-asset-review-v1');
      await apply(db, new URL('./asset-review-recheck.sql', import.meta.url), 'local-asset-review-recheck-v1');
      await apply(db, new URL('./report-recovery.sql', import.meta.url), 'local-report-recovery-v1');
      await apply(db, new URL('./draflow.sql', import.meta.url), 'local-draflow-v1');
      await apply(db, new URL('./draflow-retries.sql', import.meta.url), 'local-draflow-retries-v1');
      await apply(db, new URL('./external-cases.sql', import.meta.url), 'local-external-cases-v1');
      await apply(db, new URL('./case-viewers.sql', import.meta.url), 'local-case-viewers-v1');
      await apply(db, new URL('./incident-proposals.sql', import.meta.url), 'local-incident-proposals-v1');
      await apply(db, new URL('./request-drafts.sql', import.meta.url), 'local-request-drafts-v1');
      await apply(db, new URL('./request-read-holds.sql', import.meta.url), 'local-request-read-holds-v1');
      await apply(db, new URL('./external-returns.sql', import.meta.url), 'local-external-returns-v1');
      if (company.contractorDemo && company.mode==='demo' && company.managerAlternates.includes('alternate-manager')) {
        await applyMigration(db,'local-alternate-manager-v1',`
          INSERT INTO users(id,issuer,subject,name,role,department)
            VALUES ('alternate-manager','urn:surf:local','alternate-manager','代替上長','agent','総務');
        `);
      }
      if (company.contractorDemo) await apply(db, new URL('./device-seed.sql', import.meta.url), 'local-device-seed-v1');
      if (company.intake && (company.mode === 'demo' || company.oidc)) {
        await db.prepare(`INSERT OR IGNORE INTO support_groups(id,name) VALUES
          ('security','セキュリティ'),('app-lg','業務アプリ L&G'),('app-cs','業務アプリ CS')`).run();
      }
      if (company.intake && company.mode === 'demo') {
        await apply(db, new URL('./incident-seed.sql', import.meta.url), 'local-incident-intake-v1');
        await applyMigration(db, 'local-incident-colleague-v1', `
          INSERT INTO users(id,issuer,subject,name,role,department)
            VALUES ('desk-peer','urn:surf:local','desk-peer','ヘルプデスク副担当','agent','IT');
          INSERT INTO memberships(user_id,group_id) VALUES ('desk-peer','helpdesk');
        `);
      }
      const groups = [...new Set(company.caseClients.flatMap(c=>c.grant.enabled ? c.grant.groups : []))];
      if (groups.length && await db.prepare(`SELECT 1 FROM json_each(?) j
        WHERE NOT EXISTS (SELECT 1 FROM support_groups g WHERE g.id=j.value AND g.active=1) LIMIT 1`)
        .bind(JSON.stringify(groups)).first()) throw new Error('Unknown or inactive SURF case group');
      if (await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='retention_ends'").first()) {
        await apply(db, new URL('./retention-tables.sql', import.meta.url), 'local-retention-tables-v1');
        if (await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='retention_expired'").first()) {
          await apply(db, new URL('./retention-delete.sql', import.meta.url), 'local-retention-delete-v1');
        }
      }
      await db.batch([
        db.prepare("CREATE INDEX IF NOT EXISTS surf_intake_history ON operations(target_id) WHERE action='ticket.create'"),
        db.prepare(`CREATE TRIGGER IF NOT EXISTS surf_end_session AFTER UPDATE OF active,role ON users
          WHEN OLD.active <> NEW.active OR OLD.role <> NEW.role
          BEGIN DELETE FROM local_sessions WHERE user_id=NEW.id; END`),
        db.prepare(`CREATE TRIGGER IF NOT EXISTS surf_clean_oidc_session AFTER DELETE ON local_sessions
          BEGIN DELETE FROM surf_oidc_sessions WHERE token=OLD.token; END`),
        db.prepare('DELETE FROM local_sessions'),
        db.prepare('DELETE FROM surf_oidc_sessions'),
        db.prepare(`DELETE FROM surf_draft_payloads WHERE draft_id IN
          (SELECT id FROM surf_request_drafts WHERE expires_at<=CAST(unixepoch('subsec')*1000 AS INTEGER))`),
        ...(company.mode==='demo' || company.oidc ? [db.prepare('UPDATE surf_catalog_owner_policy SET owners=? WHERE singleton=1')
          .bind(JSON.stringify(company.catalogOwners))] : []),
        ...(company.mode==='demo' || company.oidc ? [db.prepare(`INSERT INTO surf_routing_resets(request_id,version,reason,occurred_at)
          SELECT id,version,'alternate',strftime('%FT%H:%M:%fZ','now') FROM surf_pending_managers
          WHERE manual=nominated AND registered IS NOT nominated
          AND nominated NOT IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(company.managerAlternates))] : []),
        db.prepare('DELETE FROM surf_notice_templates'),
        ...Object.entries(company.noticeTemplates).map(([event,copy])=>
          db.prepare('INSERT INTO surf_notice_templates VALUES(?,?,?)').bind(event,copy.subject,copy.body)),
        db.prepare('DELETE FROM surf_app_contacts'),
        ...Object.entries(company.contacts).map(([department,{email,owner}]) =>
          db.prepare('INSERT INTO surf_app_contacts(department,email,owner) VALUES(?,?,?)').bind(department,email,owner)),
        db.prepare('INSERT OR REPLACE INTO surf_reply_policy(singleton,enabled,approvers) VALUES(1,?,?)')
          .bind(Number(company.intake && (company.mode === 'demo' || Boolean(company.oidc))),JSON.stringify(company.approvers)),
        db.prepare('UPDATE surf_company SET run=? WHERE singleton=1 AND company=?').bind(company.run,company.id),
      ]);
      if (company.retention?.delete === true) {
        const hasRetentionState = await db.prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='retention_state'",
        ).first();
        if (hasRetentionState) {
          let pending;
          try {
            pending = await db.prepare(
              'SELECT restore_pending FROM retention_state WHERE singleton=1',
            ).first();
          } catch (error) {
            throw new Error('復元後の保持削除の状態を読み取れません。retention_state を確認してください。', { cause: error });
          }
          if ((pending?.restore_pending ?? null) === null) {
            throw new Error('復元後の保持削除の状態が見つかりません。retention_state を確認してください。');
          }
          if (Number(pending.restore_pending) === 1) {
            // Use the same bundled internal function as the Worker; no new HTTP entrypoint.
            await runRestoreRetentionDeletion({ db, company, bucket });
          }
        }
      }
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
