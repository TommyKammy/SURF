#!/usr/bin/env node
// Register or promote the first administrator for a production data folder.
import { DatabaseSync } from 'node:sqlite';
import { readdir, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  BACKUP_FORMAT, BACKUP_MANIFEST_FILE, BackupError, RESTORE_PENDING_TABLE, canonicalJson,
  digestJson, ensureHomePath, isDirectory, pathExists, readJson, readRestorePendingMarker, sha256Hex,
} from './backup-common.mjs';
import { withDataCopy, withPersistence } from './backup-snapshot.mjs';
import { checkCompany, companyOptions } from './company.mjs';
import { companyFromEnv } from './company-env.mjs';
import { developmentSettings } from '../src/environment.ts';
import { WeakSecretError, weakSecrets } from '../src/secrets.ts';

export const FIRST_ADMIN_PLAN_FORMAT = 'surf-first-admin-plan';
export const FIRST_ADMIN_RESULT_FORMAT = 'surf-first-admin-result';

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const USAGE = '使い方: node local/first-admin.mjs plan --data <dir> --subject <id> --name <氏名> --email <mail> --executor <名前> --approver <名前> --reason <理由> | apply （同じ引数） --confirm <planのsha256>';
const PENDING_MESSAGE = '復元の適用待ちです。先に node local/restore-access.mjs plan と apply で権限の控えを適用してから実行してください。';
const PLAN_MISMATCH_MESSAGE = '計画が変わっています。plan を実行し直し、表示された plan_sha256 を --confirm に指定してください。';

function fail(code, message, details = undefined) {
  throw new BackupError(code, message, details);
}

function cleanText(value, label, max = Infinity) {
  if (typeof value !== 'string') fail('FIELD_REQUIRED', `${label}を指定してください。`);
  const text = value.trim();
  if (!text) fail('FIELD_REQUIRED', `${label}を指定してください。`);
  if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) {
    fail('FIELD_CONTROL', `${label}に制御文字は指定できません。`);
  }
  if (text.length > max) {
    fail('FIELD_TOO_LONG', `${label}は${max}文字以内で指定してください。`);
  }
  return text;
}

function cleanData(value) {
  if (typeof value !== 'string') fail('DATA_REQUIRED', '--data に保存先を指定してください。');
  const text = value.trim();
  if (!text) fail('DATA_REQUIRED', '--data に保存先を指定してください。');
  if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) {
    fail('FIELD_CONTROL', '保存先に制御文字は指定できません。');
  }
  return text;
}

function cleanEmail(value) {
  const mail = cleanText(value, 'メールアドレス', 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
    fail('EMAIL_INVALID', 'メールアドレスの形式を確認してください。');
  }
  return mail;
}

function normalizedPerson(value) {
  return value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
}

function checkOptionKeys(options, allowed) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    fail('OPTIONS_INVALID', '入力項目を確認してください。');
  }
  for (const key of Object.keys(options)) {
    if (!allowed.has(key)) fail('OPTION_UNKNOWN', `不明なオプションです: ${key}。${USAGE}`);
  }
}

async function normalizeCompanyInput(company) {
  if (company === undefined || company === null || company === '') {
    fail('COMPANY_REQUIRED', 'SURF_COMPANY_ID と会社の設定を指定してください。');
  }
  if (typeof company !== 'object' || Array.isArray(company)) {
    fail('COMPANY_INVALID', '会社と OIDC の設定が不正です。SURF_COMPANY_ID と SURF_OIDC を確認してください。');
  }
  let normalized;
  try {
    normalized = companyOptions(company);
  } catch {
    fail('COMPANY_INVALID', '会社と OIDC の設定が不正です。SURF_COMPANY_ID と SURF_OIDC を確認してください。');
  }
  if (!normalized.oidc) {
    fail('OIDC_REQUIRED', 'SURF_OIDC を指定して OIDC の設定を行ってください。');
  }
  // A server with these settings never starts in production, so an admin tied to
  // them could not sign in, and this command cannot be used a second time.
  const productionBindings = {
    SURF_ENVIRONMENT: 'production', SURF_COMPANY: JSON.stringify(normalized),
  };
  const blocked = developmentSettings(productionBindings);
  if (blocked.length) {
    fail('COMPANY_NOT_PRODUCTION',
      `本番環境では使えない設定があります（${blocked.join('、')}）。本番の起動と同じ設定を指定してください。`);
  }
  const weak = await weakSecrets(productionBindings, { companyOnly: true });
  if (weak.length) {
    fail('COMPANY_NOT_PRODUCTION', new WeakSecretError(weak).message);
  }
  return normalized;
}

function subjectFromInput(normalized, rawSubject) {
  const inputSubject = cleanText(rawSubject, '対象者の固有ID', 255);
  const oidc = normalized.oidc;
  if (oidc.subjectClaim === 'oid_tid') {
    if (!oidc.tenantId) {
      fail('OIDC_TENANT_REQUIRED', 'OIDC の tenantId を設定してください。tenantId なしでは oid の利用者を登録できません。');
    }
    if (inputSubject.includes(':')) {
      fail('SUBJECT_INVALID', '対象者の固有IDには oid だけを指定してください。コロン(:)は指定できません。');
    }
    return { issuer: oidc.issuer, subject: `${oidc.tenantId}:${inputSubject}`, inputSubject };
  }
  return { issuer: oidc.issuer, subject: inputSubject, inputSubject };
}

async function validateOptions(options, { apply: isApply }) {
  const allowed = new Set(isApply
    ? ['company', 'data', 'subject', 'name', 'email', 'executor', 'approver', 'reason',
      'confirm', 'hooks', 'now', 'd1Name', 'r2Bucket']
    : ['company', 'data', 'subject', 'name', 'email', 'executor', 'approver', 'reason',
      'now', 'd1Name', 'r2Bucket']);
  checkOptionKeys(options, allowed);
  const data = cleanData(options.data);
  const subjectRaw = options.subject;
  const inputName = cleanText(options.name, '氏名', 120);
  const email = cleanEmail(options.email);
  const executor = cleanText(options.executor, '実行者', 120);
  const approver = cleanText(options.approver, '承認者', 120);
  const reason = cleanText(options.reason, '理由', 1000);
  if (normalizedPerson(executor) === normalizedPerson(approver)) {
    fail('EXECUTOR_APPROVER_SAME', '実行者と承認者には別の人を指定してください。');
  }
  const normalized = await normalizeCompanyInput(options.company);
  const { issuer, subject } = subjectFromInput(normalized, subjectRaw);
  let confirm;
  let hooks = {};
  if (isApply) {
    confirm = typeof options.confirm === 'string' ? options.confirm.trim() : '';
    if (!/^[a-f0-9]{64}$/.test(confirm)) {
      fail('PLAN_CONFIRM_REQUIRED', 'apply には --confirm に plan の plan_sha256 を指定してください。');
    }
    if (options.hooks !== undefined) {
      if (!options.hooks || typeof options.hooks !== 'object' || Array.isArray(options.hooks)) {
        fail('HOOKS_INVALID', 'apply の hooks はオブジェクトで指定してください。');
      }
      for (const key of Object.keys(options.hooks)) {
        if (key !== 'beforeWrite') fail('OPTION_UNKNOWN', `不明な hooks です: ${key}`);
      }
      if (options.hooks.beforeWrite !== undefined && typeof options.hooks.beforeWrite !== 'function') {
        fail('HOOKS_INVALID', 'beforeWrite は関数で指定してください。');
      }
      hooks = options.hooks;
    }
  }
  const now = options.now === undefined ? Date.now() : Number(options.now);
  if (!Number.isFinite(now)) fail('OPTIONS_INVALID', '時刻の指定を確認してください。');
  for (const key of ['d1Name', 'r2Bucket']) {
    if (options[key] !== undefined && (typeof options[key] !== 'string' || !options[key])) {
      fail('OPTIONS_INVALID', `${key} を確認してください。`);
    }
  }
  return {
    dataRoot: resolve(ensureHomePath(data)),
    normalized,
    issuer,
    subject,
    inputName,
    email,
    executor,
    approver,
    reason,
    confirm,
    hooks,
    now,
    d1Name: options.d1Name,
    r2Bucket: options.r2Bucket,
  };
}

async function listSqliteFiles(dataRoot) {
  if (!await isDirectory(dataRoot)) {
    fail('DATA_MISSING', '保存先が見つかりません。正しい --data を指定してください。');
  }
  const dir = join(dataRoot, 'd1', 'miniflare-D1DatabaseObject');
  if (!await isDirectory(dir)) {
    fail('D1_STORAGE_MISSING', 'D1 の保存先が見つかりません。本番で起動した保存先の data を指定してください。');
  }
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      fail('D1_STORAGE_MISSING', 'D1 の保存先が見つかりません。本番で起動した保存先の data を指定してください。');
    }
    throw error;
  }
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sqlite') &&
      entry.name !== 'metadata.sqlite')
    .map((entry) => join(dir, entry.name))
    .sort();
  if (!files.length) {
    fail('D1_STORAGE_MISSING', 'D1 の保存先が見つかりません。本番で起動した保存先の data を指定してください。');
  }
  return files;
}

// Writing into a backup would change the evidence it is kept for.
async function assertNotBackup(dataRoot) {
  const manifest = join(dirname(await realpath(dataRoot)), BACKUP_MANIFEST_FILE);
  if (!await pathExists(manifest)) return;
  const format = await readJson(manifest).then((value) => value?.format, () => null);
  if (format === BACKUP_FORMAT) {
    fail('DATA_IS_BACKUP',
      'バックアップの data は変更できません。本番で使う保存先を --data に指定してください。');
  }
}

async function assertStorageReady(files) {
  for (const file of files) {
    const db = new DatabaseSync(file, { timeout: 0 });
    let locked = false;
    let damaged = false;
    try {
      try {
        db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN IMMEDIATE; ROLLBACK;');
        // Stop here on a damaged file: the runtime would print its own
        // diagnostics before the error this command reports.
        const check = db.prepare('PRAGMA quick_check(1)').get();
        damaged = check?.quick_check !== 'ok';
      } catch (error) {
        const message = String(error?.message ?? error);
        if (/database is locked/i.test(message)) locked = true;
        else if (/not a database|malformed/i.test(message)) damaged = true;
        else throw error;
      }
    } finally {
      db.close();
    }
    if (locked) {
      fail('SERVER_RUNNING', 'サーバーが動いています。先にサーバーを停止してから実行してください。');
    }
    if (damaged) {
      fail('DATA_DAMAGED',
        'D1 の保存先が壊れています。バックアップから復元した保存先を指定してください。');
    }
  }
}

async function assertNoPendingMarker(dataRoot) {
  let marker = null;
  try {
    marker = await readRestorePendingMarker(dataRoot);
  } catch (error) {
    if (error instanceof BackupError && error.code === 'RESTORE_PENDING_INVALID') {
      fail('RESTORE_PENDING', PENDING_MESSAGE);
    }
    throw error;
  }
  if (marker) fail('RESTORE_PENDING', PENDING_MESSAGE);
}

async function tableExists(db, name) {
  return Boolean(await db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
  ).bind(name).first());
}

let migrationFilesPromise;
async function migrationFiles() {
  if (!migrationFilesPromise) {
    migrationFilesPromise = readdir(MIGRATIONS_DIR).then((names) =>
      names.filter((name) => /^\d+_.+\.sql$/.test(name)).sort());
  }
  return migrationFilesPromise;
}

async function assertPrepared(db, r2, normalized) {
  if (await tableExists(db, RESTORE_PENDING_TABLE)) {
    fail('RESTORE_PENDING', PENDING_MESSAGE);
  }
  if (!await tableExists(db, 'local_migrations')) {
    fail('PRODUCTION_NOT_INITIALIZED',
      'この保存先は本番として起動された記録がありません。先に一度起動して停止し、本番のマイグレーションを適用してから実行してください。');
  }
  const production = await db.prepare(
    "SELECT 1 FROM local_migrations WHERE version='local-production-v1'",
  ).first();
  if (!production) {
    fail('PRODUCTION_NOT_INITIALIZED',
      'この保存先は本番として起動された記録がありません。先に一度起動して停止し、本番のマイグレーションを適用してから実行してください。');
  }
  const applied = new Set(((await db.prepare('SELECT version FROM local_migrations').all()).results ?? [])
    .map((row) => row.version));
  const missing = (await migrationFiles()).filter((file) => !applied.has(file));
  if (missing.length) {
    fail('MIGRATIONS_PENDING',
      '未適用のマイグレーションがあります。先に一度起動して停止し、マイグレーションを適用してから実行してください。');
  }
  try {
    await checkCompany(db, r2, { id: normalized.id });
  } catch {
    fail('COMPANY_MISMATCH',
      '会社の設定と保存先が一致しません。SURF_COMPANY_ID と保存先を確認してください。');
  }
}

function makePlan(ctx, mode, target) {
  const core = {
    format: FIRST_ADMIN_PLAN_FORMAT,
    company: ctx.normalized.id,
    mode,
    target,
    input_name: ctx.inputName,
    executor: ctx.executor,
    approver: ctx.approver,
    reason: ctx.reason,
    notice: [
      '実行者と承認者は、入力した名前をそのまま記録します。本人確認は行いません。',
      '登録後は、すぐに2人目の管理者を登録してください。',
    ],
  };
  return { ...core, plan_sha256: digestJson(core) };
}

async function replayResult(db, ctx) {
  if (!ctx.confirm) return null;
  const user = await db.prepare(`SELECT id,role,active FROM users
    WHERE issuer=? AND subject=?`).bind(ctx.issuer, ctx.subject).first();
  if (!user || Number(user.active) !== 1 || user.role !== 'admin') return null;
  const op = await db.prepare(`SELECT event_id,detail,occurred_at FROM operations
    WHERE action='user.first_admin' AND correlation_id=? AND target_id=?
    ORDER BY occurred_at DESC,event_id DESC LIMIT 1`)
    .bind(ctx.confirm, user.id).first();
  if (!op) return null;
  let detail = {};
  try { detail = JSON.parse(op.detail); } catch { detail = {}; }
  const mode = detail?.mode === 'create' || detail?.mode === 'promote' ? detail.mode : null;
  if (!mode) return null;
  return {
    format: FIRST_ADMIN_RESULT_FORMAT,
    user_id: user.id,
    event_id: op.event_id,
    mode,
    replay: true,
    plan_sha256: ctx.confirm,
    applied_at: op.occurred_at,
  };
}

async function resolvePlan(db, r2, ctx, { allowReplay }) {
  await assertPrepared(db, r2, ctx.normalized);
  if (allowReplay) {
    const replay = await replayResult(db, ctx);
    if (replay) return { replay };
  }
  const admin = await db.prepare(
    "SELECT id FROM users WHERE role='admin' AND active=1 LIMIT 1",
  ).first();
  if (admin) {
    fail('ACTIVE_ADMIN_EXISTS',
      '有効な管理者がすでに登録されています。このコマンドは最初の管理者を登録するときだけ使えます。');
  }
  const target = await db.prepare(`SELECT id,issuer,subject,name,email,role,active,version
    FROM users WHERE issuer=? AND subject=?`).bind(ctx.issuer, ctx.subject).first();
  if (target) {
    if (Number(target.active) !== 1) {
      fail('TARGET_INACTIVE', '対象の利用者が無効です。有効な利用者を対象にしてください。');
    }
    if (target.id === 'surf-assist') {
      fail('TARGET_PROTECTED', 'surf-assist は管理者に変更できません。別の利用者を指定してください。');
    }
    if (String(target.email ?? '').toLowerCase() !== ctx.email.toLowerCase()) {
      fail('EMAIL_MISMATCH',
        '登録済みのメールアドレスが --email と一致しません。登録済みのメールアドレスを確認してください。');
    }
    return {
      plan: makePlan(ctx, 'promote', {
        id: target.id,
        issuer: target.issuer,
        subject: target.subject,
        name: target.name,
        email: target.email,
        role: target.role,
        version: Number(target.version) || 1,
      }),
    };
  }
  if (ctx.normalized.scim?.linkOidc) {
    fail('SCIM_LINKED',
      'SCIM と OIDC を連携する会社では未登録の利用者を追加できません。先に SCIM で同期してから、その利用者の固有IDを指定してください。');
  }
  const duplicate = await db.prepare(
    'SELECT id FROM users WHERE lower(email)=lower(?) LIMIT 1',
  ).bind(ctx.email).first();
  if (duplicate) {
    fail('EMAIL_TAKEN',
      '同じメールアドレスの利用者がすでに登録されています。別のメールアドレスを指定するか、その利用者を対象にしてください。');
  }
  return {
    plan: makePlan(ctx, 'create', {
      issuer: ctx.issuer,
      subject: ctx.subject,
      name: ctx.inputName,
      email: ctx.email,
      role: null,
    }),
  };
}

function buildStatements(db, plan, ctx) {
  const nowText = new Date(ctx.now).toISOString();
  const userId = plan.mode === 'promote' ? plan.target.id : crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const detail = {
    mode: plan.mode,
    ...(plan.mode === 'promote' ? { before: plan.target.role } : {}),
    after: {
      role: 'admin',
      active: true,
    },
    ...(plan.mode === 'create' ? { changedFields: ['name', 'email'] } : {}),
    reasonRecorded: true,
  };
  const statements = [];
  if (plan.mode === 'create') {
    statements.push(db.prepare(`INSERT INTO users
      (id,issuer,subject,name,role,department,active,email,job_title,manager_id,language,version,updated_at)
      SELECT ?,?,?,?,'admin',NULL,1,?,NULL,NULL,'ja',1,?
      WHERE NOT EXISTS (SELECT 1 FROM users WHERE role='admin' AND active=1)`).bind(
      userId, plan.target.issuer, plan.target.subject, plan.target.name,
      plan.target.email, nowText,
    ));
  } else {
    statements.push(db.prepare(`UPDATE users SET role='admin',version=version+1,updated_at=?
      WHERE id=? AND version=? AND active=1
        AND NOT EXISTS (SELECT 1 FROM users WHERE role='admin' AND active=1)`).bind(
      nowText, userId, plan.target.version,
    ));
  }
  const requestHash = sha256Hex(canonicalJson({
    action: 'user.first_admin', target: userId, detail,
  }));
  statements.push(db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,(SELECT id FROM users WHERE id=? AND role='admin' AND active=1),?,?,?,?,?,?,?)`).bind(
    eventId, userId, crypto.randomUUID(), 'user.first_admin', userId, requestHash,
    JSON.stringify(detail), plan.plan_sha256, nowText,
  ));
  statements.push(db.prepare(`INSERT INTO operation_notes(event_id,note,created_at)
    VALUES (?,?,?)`).bind(eventId, applicationNote(plan), nowText));
  return { statements, userId, eventId, nowText };
}

// The names stay with the reason, outside the append-only audit detail.
function applicationNote(plan) {
  return `${plan.reason}\n実行者: ${plan.executor}\n承認者: ${plan.approver}`;
}

function verifyApplied(db, plan, built) {
  const failVerify = () => fail('APPLY_VERIFY_FAILED',
    '更新後の状態を確認できませんでした。保存先の状態を確認してください。');
  return (async () => {
    const user = await db.prepare(`SELECT id,issuer,subject,name,email,role,active,version
      FROM users WHERE id=?`).bind(built.userId).first();
    if (!user || user.issuer !== plan.target.issuer || user.subject !== plan.target.subject ||
        user.name !== plan.target.name || String(user.email ?? '').toLowerCase() !==
          plan.target.email.toLowerCase() || user.role !== 'admin' || Number(user.active) !== 1) {
      failVerify();
    }
    if (plan.mode === 'promote' && Number(user.version) !== plan.target.version + 1) failVerify();
    if (plan.mode === 'create' && Number(user.version) !== 1) failVerify();
    const op = await db.prepare(`SELECT event_id,actor_id,target_id,action,detail,correlation_id,occurred_at
      FROM operations WHERE event_id=?`).bind(built.eventId).first();
    if (!op || op.actor_id !== built.userId || op.target_id !== built.userId ||
        op.action !== 'user.first_admin' || op.correlation_id !== plan.plan_sha256 ||
        op.occurred_at !== built.nowText) {
      failVerify();
    }
    let detail;
    try { detail = JSON.parse(op.detail); } catch { failVerify(); }
    if (detail?.mode !== plan.mode ||
        detail?.after?.role !== 'admin' || detail?.after?.active !== true ||
        detail?.reasonRecorded !== true ||
        (plan.mode === 'promote' && detail?.before !== plan.target.role) ||
        (plan.mode === 'create' && (!Array.isArray(detail?.changedFields) ||
          detail.changedFields.join(',') !== 'name,email'))) {
      failVerify();
    }
    const note = await db.prepare('SELECT note FROM operation_notes WHERE event_id=?')
      .bind(built.eventId).first();
    if (!note || note.note !== applicationNote(plan)) failVerify();
  })();
}

export async function planFirstAdmin(options = {}) {
  const ctx = await validateOptions(options, { apply: false });
  const files = await listSqliteFiles(ctx.dataRoot);
  await assertNotBackup(ctx.dataRoot);
  await assertStorageReady(files);
  await assertNoPendingMarker(ctx.dataRoot);
  return withDataCopy(ctx.dataRoot, {
    d1Name: ctx.d1Name, r2Bucket: ctx.r2Bucket,
  }, async ({ db, r2 }) => {
    const resolved = await resolvePlan(db, r2, ctx, { allowReplay: false });
    return resolved.plan;
  });
}

export async function applyFirstAdmin(options = {}) {
  const ctx = await validateOptions(options, { apply: true });
  const files = await listSqliteFiles(ctx.dataRoot);
  await assertNotBackup(ctx.dataRoot);
  await assertStorageReady(files);
  await assertNoPendingMarker(ctx.dataRoot);
  const precheck = await withDataCopy(ctx.dataRoot, {
    d1Name: ctx.d1Name, r2Bucket: ctx.r2Bucket,
  }, async ({ db, r2 }) => {
    const resolved = await resolvePlan(db, r2, ctx, { allowReplay: true });
    if (resolved.replay) return { replay: resolved.replay };
    const { plan } = resolved;
    if (plan.plan_sha256 !== ctx.confirm) {
      fail('PLAN_MISMATCH', PLAN_MISMATCH_MESSAGE, {
        expected: plan.plan_sha256, received: ctx.confirm,
      });
    }
    const built = buildStatements(db, plan, ctx);
    try {
      await db.batch(built.statements);
    } catch {
      fail('REHEARSAL_FAILED', '予行に失敗しました。保存先の状態を確認し、plan からやり直してください。');
    }
    await verifyApplied(db, plan, built);
    return { plan };
  });
  if (precheck.replay) return precheck.replay;
  if (ctx.hooks.beforeWrite) await ctx.hooks.beforeWrite({ plan: precheck.plan });
  await assertStorageReady(await listSqliteFiles(ctx.dataRoot));
  await assertNoPendingMarker(ctx.dataRoot);
  return withPersistence(ctx.dataRoot, {
    d1Name: ctx.d1Name, r2Bucket: ctx.r2Bucket,
  }, async ({ db, r2 }) => {
    const resolved = await resolvePlan(db, r2, ctx, { allowReplay: true });
    if (resolved.replay) return resolved.replay;
    const { plan } = resolved;
    if (plan.plan_sha256 !== ctx.confirm) {
      fail('PLAN_MISMATCH', PLAN_MISMATCH_MESSAGE, {
        expected: plan.plan_sha256, received: ctx.confirm,
      });
    }
    const built = buildStatements(db, plan, ctx);
    try {
      await db.batch(built.statements);
    } catch {
      fail('APPLY_FAILED',
        '保存先の更新に失敗しました。状態を確認し、必要なら plan からやり直してください。');
    }
    await verifyApplied(db, plan, built);
    return {
      format: FIRST_ADMIN_RESULT_FORMAT,
      user_id: built.userId,
      event_id: built.eventId,
      mode: plan.mode,
      replay: false,
      plan_sha256: plan.plan_sha256,
      applied_at: built.nowText,
    };
  });
}

function parseCli(argv) {
  if (!argv.length) fail('COMMAND_INVALID', USAGE);
  const command = argv[0];
  if (command !== 'plan' && command !== 'apply') fail('COMMAND_INVALID', USAGE);
  const allowed = new Set(command === 'plan'
    ? ['data', 'subject', 'name', 'email', 'executor', 'approver', 'reason']
    : ['data', 'subject', 'name', 'email', 'executor', 'approver', 'reason', 'confirm']);
  const options = {};
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (typeof argument !== 'string' || !argument.startsWith('--') || argument.length === 2) {
      fail('OPTION_UNKNOWN', `不明な引数があります。${USAGE}`);
    }
    const key = argument.slice(2);
    if (!allowed.has(key)) {
      fail('OPTION_UNKNOWN', `不明なオプションです: --${key}。${USAGE}`);
    }
    if (Object.hasOwn(options, key)) {
      fail('OPTION_DUPLICATE', `同じオプションが重複しています: --${key}`);
    }
    const next = argv[index + 1];
    if (next === undefined || (typeof next === 'string' && next.startsWith('--'))) {
      fail('ARGUMENT_REQUIRED', `--${key} の値を指定してください。`);
    }
    options[key] = next;
    index += 1;
  }
  return { command, options };
}

function isMain(importMetaUrl) {
  const entry = process.argv[1];
  return Boolean(entry) && importMetaUrl === pathToFileURL(resolve(entry)).href;
}

async function main() {
  const { command, options } = parseCli(process.argv.slice(2));
  let envCompany;
  try {
    ({ company: envCompany } = companyFromEnv(process.env));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === 'SURF_COMPANY_ID is required for company settings') {
      fail('COMPANY_REQUIRED', 'SURF_COMPANY_ID を指定して会社の設定を行ってください。');
    }
    fail('COMPANY_INVALID',
      '会社と OIDC の環境変数の設定が不正です。SURF_COMPANY_ID と SURF_OIDC を確認してください。');
  }
  const common = {
    company: envCompany,
    data: options.data,
    subject: options.subject,
    name: options.name,
    email: options.email,
    executor: options.executor,
    approver: options.approver,
    reason: options.reason,
  };
  if (command === 'plan') {
    const result = await planFirstAdmin(common);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const result = await applyFirstAdmin({ ...common, confirm: options.confirm });
  console.log(JSON.stringify(result, null, 2));
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    const known = error instanceof BackupError;
    const code = known ? error.code : 'INTERNAL_ERROR';
    const message = known ? error.message : '処理を完了できませんでした。';
    console.error(JSON.stringify({
      ok: false,
      code,
      message,
      details: known ? (error.details ?? null) : null,
    }, null, 2));
    process.exitCode = 1;
  });
}

export { BackupError };
