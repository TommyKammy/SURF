import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../local/runtime.mjs';
import { createBackup } from '../local/backup.mjs';
import { restoreBackup } from '../local/restore.mjs';
import { withPersistence } from '../local/backup-snapshot.mjs';
import { applyAccessApply, exportAccessLedger, planAccessApply } from '../local/restore-access.mjs';

export const DAY = 86_400_000;
export const OLD = '2019-01-01T00:00:00.000Z';

export async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'surf-retention-restore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export function companyConfig(id, extra = {}) {
  return {
    id, mode: 'demo',
    scheduler: { keys: [{ digest: 'a'.repeat(64), expiresAt: Date.now() + 30 * DAY }] },
    retention: { delete: true },
    ...extra,
  };
}

export async function seedSource(t, id, extra = {}, prepare = null) {
  const dir = await tempDir(t);
  const source = join(dir, 'source');
  const config = companyConfig(id, extra);
  const app = await start({ persist: source, company: config, environment: 'development' });
  if (prepare) await prepare(app);
  const ticketId = 'rt-restore-ticket';
  const attachmentId = 'rt-restore-attachment';
  const objectKey = 'approved/ticket/' + ticketId + '/' + attachmentId;
  const stagingKey = 'quarantine/ticket/' + ticketId + '/' + attachmentId;
  const bytes = new TextEncoder().encode('expired attachment body');
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    .map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const bucket = await app.mf.getR2Bucket('ATTACHMENTS');
  await bucket.put(objectKey, bytes);
  await app.db.batch([
    app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
       created_at,updated_at,resolved_at,kind)
      VALUES (?,'requester','expired ticket','detail','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
      .bind(ticketId, OLD, OLD, OLD),
    app.db.prepare(`INSERT INTO attachments
      (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,
       staging_key,object_key,inspected_sha256,inspected_size,scanner,created_at,inspected_at,promoted_at,version)
      VALUES (?,'ticket',?,'admin','file.txt','text/plain',?,?,'public','approved',?,?,?,?,'test',?,?,?,1)`)
      .bind(attachmentId, ticketId, bytes.length, digest, stagingKey, objectKey, digest, bytes.length, OLD, OLD, OLD),
  ]);
  const backup = join(dir, 'backup');
  const ledger = join(dir, 'ledger.json');
  await createBackup({ source, destination: backup, label: 'retention restore' });
  await exportAccessLedger({ source, out: ledger, company: id });
  await app.mf.dispose();
  return { dir, source, backup, ledger, config, ticketId, objectKey };
}

export async function restoreAndApply(fixture) {
  const target = join(fixture.dir, 'restored');
  await restoreBackup({ backup: fixture.backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: fixture.ledger, actor: 'admin', company: fixture.config.id };
  const plan = await planAccessApply(options);
  await applyAccessApply({ ...options, confirm: plan.plan_sha256 });
  return { target, data };
}

export async function readState(data) {
  return withPersistence(data, {}, async ({ db }) => {
    const state = await db.prepare('SELECT restore_pending, clock_blocked_at FROM retention_state WHERE singleton=1').first();
    const ticket = await db.prepare('SELECT 1 FROM tickets WHERE id=?').bind('rt-restore-ticket').first();
    const filesTable = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='retention_files'").first();
    const files = filesTable ? await db.prepare('SELECT count(*) AS n FROM retention_files').first() : { n: 0 };
    const ops = (await db.prepare("SELECT actor_id,detail FROM operations WHERE action='retention.delete'").all()).results;
    return { state, ticket, files: Number(files.n), ops };
  });
}

export async function backupWithUser(t, id, userId, prepare = null) {
  const old = new Date(Date.now() - 4000 * DAY).toISOString();
  const fixture = await seedSource(t, id, {}, async (app) => {
    await app.db.prepare(`INSERT INTO users
      (id,issuer,subject,name,role,department,email,job_title,active,manager_id,version,updated_at)
      VALUES (?,'urn:surf:local',?,'消す前の名前','agent','IT',?,'担当',1,'admin',1,?)`)
      .bind(userId, userId, userId + '@example.test', old).run();
    if (prepare) await prepare(app);
  });
  return { ...fixture, old };
}

export async function deleteSourceUser(source, userId) {
  await withPersistence(source, {}, async ({ db }) => {
    await db.batch([
      db.prepare('DELETE FROM delivery_destinations WHERE user_id=?').bind(userId),
      db.prepare('DELETE FROM delivery_preferences WHERE user_id=?').bind(userId),
      db.prepare('DELETE FROM users WHERE id=?').bind(userId),
    ]);
  });
}
