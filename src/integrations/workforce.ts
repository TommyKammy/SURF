import { choice, conflict, field, HttpError, integer, invalid, json, jsonInput, onlyDeclaredKeys } from '../http.js';
import { activeActor, commit, committed, rows, statement, type Context } from '../store.js';
import { isJobKind, isWorkforceSource, jobKinds, jobPayloadKeys, localContract } from './contracts.js';
import {
  appendJobEvent, connectionFor, digest, nowIso, objectInput, openConflict, optionalText,
  parseObject, resolveConflicts, requireConnection, type Db,
} from './shared.js';

interface JobRow {
  id: string;
  source: string;
  kind: string;
  operation_key: string;
  request_hash: string;
  payload: string;
  external_id: string | null;
  state: string;
  attempts: number;
  max_attempts: number;
  next_attempt_at: string;
  last_error: string | null;
  result: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

function jobView(row: JobRow) {
  return {
    id: row.id,
    source: row.source,
    kind: row.kind,
    operationKey: row.operation_key,
    externalId: row.external_id,
    state: row.state,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    nextAttemptAt: row.next_attempt_at,
    lastError: row.last_error,
    payload: parseObject(row.payload),
    result: parseObject(row.result),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    manualRequired: row.state === 'manual_required',
  };
}

async function jobById(db: Db, id: string) {
  return db.prepare(`SELECT id,source,kind,operation_key,request_hash,payload,external_id,state,
    attempts,max_attempts,next_attempt_at,last_error,result,created_by,created_at,updated_at
    FROM integration_jobs WHERE id = ?`).bind(id).first<JobRow>();
}

function sourceAllowed(source: string) {
  return isWorkforceSource(source) || source === 'asset-sync';
}

export async function integrationJobCreate(ctx: Context, source: string) {
  if (ctx.actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  if (!sourceAllowed(source)) throw new HttpError(404, 'INTEGRATION_NOT_FOUND', '連携先を表示できません。');
  await requireConnection(ctx.db, source);
  const body = await jsonInput(ctx.request, ['operationKey', 'kind', 'payload', 'externalId', 'maxAttempts']);
  const operationKey = field(body.operationKey, '操作キー', 160);
  const kind = choice(body.kind, jobKinds);
  const payload = onlyDeclaredKeys(objectInput(body.payload, 'ジョブ入力'), jobPayloadKeys[kind]);
  const externalId = optionalText(body.externalId, '外部ID', 160);
  const maxAttempts = body.maxAttempts === undefined ? 3 : integer(body.maxAttempts, 1, 10);
  const requestHash = await digest(JSON.stringify([source, kind, operationKey, payload, externalId, maxAttempts]));
  const prior = await ctx.db.prepare(`SELECT id,source,kind,operation_key,request_hash,payload,external_id,state,
    attempts,max_attempts,next_attempt_at,last_error,result,created_by,created_at,updated_at
    FROM integration_jobs WHERE source = ? AND operation_key = ?`).bind(source, operationKey).first<JobRow>();
  if (prior) {
    if (prior.request_hash === requestHash) {
      return json({ ...localContract, replay: true, job: jobView(prior) });
    }
    return conflict();
  }
  const id = crypto.randomUUID();
  const now = nowIso();
  const result = await commit(ctx, {
    action: 'integration.job.create',
    target: id,
    input: [source, kind, operationKey, requestHash, payload, externalId, maxAttempts],
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role = 'admin'`,
    gateArgs: [ctx.actor.id],
    detail: "json_object('source',?,'kind',?)",
    detailArgs: [source, kind],
    write: (event) => [
      statement(ctx, `INSERT INTO integration_jobs
        (id,source,kind,operation_key,request_hash,payload,external_id,state,attempts,max_attempts,
         next_attempt_at,last_error,result,created_by,created_at,updated_at)
        SELECT ?,?,?,?,?,?,?, 'queued',0,?,?,NULL,'{}',?,?,? WHERE ${committed}`,
      id, source, kind, operationKey, requestHash, JSON.stringify(payload), externalId, maxAttempts,
      now, ctx.actor.id, now, now, event),
      statement(ctx, `INSERT INTO integration_job_events(job_id,kind,actor_id,detail,occurred_at)
        SELECT ?, 'created', ?, ?, ? WHERE ${committed}`,
      id, ctx.actor.id, JSON.stringify({ source, kind, operationKey }), now, event),
    ],
  });
  const job = await jobById(ctx.db, id);
  return json({ ...result, ...localContract, job: job ? jobView(job) : null }, result.replay ? 200 : 201);
}

class ManualJobError extends Error {}

async function resolveJobUser(db: Db, source: string, payload: Record<string, unknown>) {
  const localUserId = optionalText(payload.localUserId, 'ローカル利用者ID', 80);
  if (localUserId) {
    const user = await db.prepare('SELECT id,name,role,active FROM users WHERE id = ?')
      .bind(localUserId).first<{ id: string; name: string; role: string; active: number }>();
    if (user) return user;
  }
  const externalId = optionalText(payload.externalId, '外部ID', 160);
  if (externalId) {
    const mapping = await db.prepare(`SELECT local_id FROM integration_external_ids
      WHERE resource_type = 'user' AND external_id = ? AND source IN (?, ?)
      ORDER BY source = ? DESC LIMIT 1`).bind(
      externalId, source, `scim-${source}`, source,
    ).first<{ local_id: string }>();
    if (mapping) {
      const user = await db.prepare('SELECT id,name,role,active FROM users WHERE id = ?')
        .bind(mapping.local_id).first<{ id: string; name: string; role: string; active: number }>();
      if (user) return user;
    }
    const scim = await db.prepare(`SELECT id,name,role,active FROM users
      WHERE issuer = ? AND subject = ?`).bind(`urn:surf:scim:${source}`, externalId)
      .first<{ id: string; name: string; role: string; active: number }>();
    if (scim) return scim;
  }
  throw new ManualJobError('USER_NOT_SYNCED');
}

async function syncAsset(db: Db, ctx: Context, source: string, payload: Record<string, unknown>, now: string) {
  const externalId = optionalText(payload.externalId, '外部ID', 160) ?? optionalText(payload.assetId, '外部ID', 160);
  const assetTag = field(payload.assetTag, '資産ID', 40);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(assetTag)) invalid('資産IDの形式を確認してください。');
  const name = field(payload.name, '名称', 120);
  const category = choice(payload.category ?? 'device', ['device', 'software', 'service', 'network', 'other'] as const);
  const status = choice(payload.status ?? 'in_stock', ['in_use', 'in_stock', 'maintenance', 'retired'] as const);
  const groupId = field(payload.groupId ?? 'helpdesk', '担当グループ', 80);
  const serialNumber = optionalText(payload.serialNumber, 'シリアル番号', 120);
  const location = optionalText(payload.location, '設置場所', 120);
  const notes = optionalText(payload.notes, '備考', 500);
  const assignedEmail = optionalText(payload.assignedUserEmail, '利用者メール', 160);
  const group = await db.prepare('SELECT id FROM support_groups WHERE id = ? AND active = 1')
    .bind(groupId).first<{ id: string }>();
  if (!group) throw new ManualJobError('GROUP_NOT_FOUND');
  let assignedUserId: string | null = null;
  if (assignedEmail) {
    const user = await db.prepare('SELECT id FROM users WHERE lower(email) = lower(?) AND active = 1')
      .bind(assignedEmail).first<{ id: string }>();
    if (!user) throw new ManualJobError('ASSIGNEE_NOT_FOUND');
    assignedUserId = user.id;
  }
  let existing = externalId
    ? await db.prepare(`SELECT m.local_id AS id FROM integration_external_ids m
        WHERE m.source = ? AND m.resource_type = 'asset' AND m.external_id = ?`).bind(source, externalId)
      .first<{ id: string }>()
    : null;
  if (!existing) {
    existing = await db.prepare('SELECT id FROM assets WHERE asset_tag = ? COLLATE NOCASE').bind(assetTag)
      .first<{ id: string }>();
  }
  const checksum = await digest(JSON.stringify([
    source, externalId, assetTag, name, category, status, groupId, assignedUserId,
    serialNumber, location, notes,
  ]));
  let assetId: string;
  let action: 'created' | 'updated' | 'unchanged';
  if (!existing) {
    assetId = crypto.randomUUID();
    action = 'created';
    await db.batch([
      db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,assigned_user_id,
        serial_number,location,notes,version,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?)`).bind(
        assetId, assetTag, name, category, status, groupId, assignedUserId,
        serialNumber, location, notes, now, now,
      ),
      db.prepare(`INSERT INTO asset_history(id,asset_id,kind,actor_id,event_id,from_status,to_status,
        from_user_id,to_user_id,detail,occurred_at)
        VALUES (?,?,'created',?,NULL,NULL,?,NULL,?,?,?)`).bind(
        crypto.randomUUID(), assetId, ctx.actor.id, status, assignedUserId,
        JSON.stringify({ source, externalId, mode: 'local_mock' }), now,
      ),
    ]);
  } else {
    assetId = existing.id;
    const current = await db.prepare(`SELECT asset_tag,name,category,status,group_id,assigned_user_id,
      serial_number,location,notes FROM assets WHERE id = ?`).bind(assetId).first<Record<string, unknown>>();
    const changed = !current
      || String(current.asset_tag) !== assetTag
      || String(current.name) !== name
      || String(current.category) !== category
      || String(current.status) !== status
      || String(current.group_id) !== groupId
      || (current.assigned_user_id ?? null) !== assignedUserId
      || (current.serial_number ?? null) !== serialNumber
      || (current.location ?? null) !== location
      || (current.notes ?? null) !== notes;
    action = changed ? 'updated' : 'unchanged';
    if (changed && current) {
      await db.batch([
        db.prepare(`UPDATE assets SET asset_tag = ?,name = ?,category = ?,status = ?,group_id = ?,
          assigned_user_id = ?,serial_number = ?,location = ?,notes = ?,updated_at = ?,
          version = version + 1 WHERE id = ?`).bind(
          assetTag, name, category, status, groupId, assignedUserId, serialNumber, location, notes,
          now, assetId,
        ),
        db.prepare(`INSERT INTO asset_history(id,asset_id,kind,actor_id,event_id,from_status,to_status,
          from_user_id,to_user_id,detail,occurred_at)
          VALUES (?,?,?,?,NULL,?,?,?,?,?,?)`).bind(
          crypto.randomUUID(), assetId, String(current.status) === status ? 'updated' : 'status',
          ctx.actor.id, String(current.status), status, current.assigned_user_id ?? null, assignedUserId,
          JSON.stringify({ source, externalId, mode: 'local_mock', assetTag }), now,
        ),
      ]);
    }
  }
  if (externalId) {
    await db.prepare(`INSERT INTO integration_external_ids
      (source,resource_type,external_id,local_id,checksum,active,created_at,updated_at)
      VALUES (?, 'asset', ?, ?, ?, 1, ?, ?)
      ON CONFLICT(source,resource_type,external_id) DO UPDATE SET
        local_id = excluded.local_id,checksum = excluded.checksum,updated_at = excluded.updated_at`).bind(
      source, externalId, assetId, checksum, now, now,
    ).run();
  }
  return { assetId, assetTag, action, checksum };
}

async function executeJob(ctx: Context, job: JobRow, now: string) {
  const payload = parseObject(job.payload);
  await requireConnection(ctx.db, job.source);
  if (payload.fail === true || payload.simulateFailure === true) throw new Error('LOCAL_MOCK_FAILURE');
  if (job.kind === 'asset.sync' || job.kind === 'device.sync') {
    const result = await syncAsset(ctx.db, ctx, job.source, payload, now);
    return { ...result, jobKind: job.kind };
  }
  if (job.kind === 'user.provision' || job.kind === 'user.deactivate') {
    const user = await resolveJobUser(ctx.db, job.source, payload);
    if (job.kind === 'user.deactivate' && Number(user.active) === 1 && user.role === 'admin') {
      const remaining = await ctx.db.prepare(`SELECT count(*) AS n FROM users
        WHERE id != ? AND active = 1 AND role = 'admin'`).bind(user.id).first<{ n: number }>();
      if (!remaining || remaining.n === 0) throw new ManualJobError('LAST_ADMIN');
    }
    const active = job.kind === 'user.provision' ? 1 : 0;
    await ctx.db.batch([
      ctx.db.prepare(`UPDATE users SET active = ?,updated_at = ?,version = version + 1 WHERE id = ?`)
        .bind(active, now, user.id),
      ...(active === 0 ? [ctx.db.prepare('DELETE FROM local_sessions WHERE user_id = ?').bind(user.id)] : []),
    ]);
    return { action: job.kind, userId: user.id, active: active === 1 };
  }
  if (job.kind === 'group.assign') {
    const user = await resolveJobUser(ctx.db, job.source, payload);
    const groupId = field(payload.groupId, '担当グループ', 80);
    const group = await ctx.db.prepare('SELECT id FROM support_groups WHERE id = ? AND active = 1')
      .bind(groupId).first<{ id: string }>();
    if (!group) throw new ManualJobError('GROUP_NOT_FOUND');
    const results = await ctx.db.batch<{ role: string; active: number; authz_version: number }>([
      ctx.db.prepare('SELECT role,active,authz_version FROM users WHERE id = ?').bind(ctx.actor.id),
      ctx.db.prepare(`INSERT INTO memberships(user_id,group_id) SELECT ?,? WHERE NOT EXISTS (
        SELECT 1 FROM memberships WHERE user_id = ? AND group_id = ?)`).bind(user.id, groupId, user.id, groupId),
      ctx.db.prepare(`UPDATE support_groups SET version = version + 1 WHERE id = ?`).bind(groupId),
      ctx.db.prepare('SELECT role,active,authz_version FROM users WHERE id = ?').bind(ctx.actor.id),
    ]);
    const before = results[0]?.results?.[0];
    const after = results[3]?.results?.[0];
    // The before row catches a permission change between commit() and this
    // batch, so only this transaction's own bump is carried to the actor.
    if (before && after
      && Number(before.authz_version) === Number(ctx.actor.authz_version)
      && Number(after.active) === 1 && after.role === ctx.actor.role) {
      ctx.actor.authz_version = Number(after.authz_version);
    }
    return { action: job.kind, userId: user.id, groupId };
  }
  throw new ManualJobError('JOB_KIND_NOT_SUPPORTED');
}

function nextBackoff() {
  // Local contract retries are immediate so an operator can observe every
  // attempt in the same test/UI flow. Production adapters would choose a
  // delayed backoff after a separate approval.
  return new Date().toISOString();
}

export async function processIntegrationJobs(ctx: Context) {
  if (ctx.actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  const body = await jsonInput(ctx.request, ['limit', 'source']);
  const limit = body.limit === undefined ? 20 : integer(body.limit, 1, 100);
  const source = body.source === undefined ? null : field(body.source, '連携先', 40);
  if (source !== null && !sourceAllowed(source)) invalid('連携先を確認してください。');
  const now = nowIso();
  const result = await commit(ctx, {
    action: 'integration.job.process',
    target: 'integration:jobs',
    input: [limit, source],
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role = 'admin'`,
    gateArgs: [ctx.actor.id],
    detail: "json_object('limit',?,'source',?)", detailArgs: [limit, source],
    write: () => [],
  });
  const queue = await rows<JobRow>(ctx.db.prepare(`SELECT id,source,kind,operation_key,request_hash,
    payload,external_id,state,attempts,max_attempts,next_attempt_at,last_error,result,created_by,
    created_at,updated_at FROM integration_jobs
    WHERE state IN ('queued','retry') AND next_attempt_at <= ?
      AND (? IS NULL OR source = ?)
    ORDER BY next_attempt_at,id LIMIT ?`).bind(now, source, source, limit));
  let succeeded = 0;
  let retried = 0;
  let failed = 0;
  let manual = 0;
  const operatorPrincipal = `local_sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.user_id = ? AND s.expires_at > unixepoch()
      AND u.active = 1 AND u.role = 'admin' AND u.authz_version = ?`;
  for (const job of queue) {
    const claim = await ctx.db.prepare(`UPDATE integration_jobs SET state = 'running',updated_at = ?
      WHERE id = ? AND state IN ('queued','retry')
        AND EXISTS (SELECT 1 FROM ${operatorPrincipal})`)
      .bind(now, job.id, ctx.session, ctx.actor.id, ctx.actor.authz_version).run();
    if (claim.meta.changes !== 1) {
      const active = await ctx.db.prepare(`SELECT 1 FROM ${operatorPrincipal}`)
        .bind(ctx.session, ctx.actor.id, ctx.actor.authz_version).first();
      if (!active) break;
      continue;
    }
    const attempt = job.attempts + 1;
    try {
      const output = await executeJob(ctx, job, now);
      await ctx.db.batch([
        ctx.db.prepare(`UPDATE integration_jobs SET state = 'succeeded',attempts = ?,result = ?,
          last_error = NULL,updated_at = ? WHERE id = ? AND state = 'running'`).bind(
          attempt, JSON.stringify(output), now, job.id,
        ),
        ctx.db.prepare(`INSERT INTO integration_job_events(job_id,kind,actor_id,detail,occurred_at)
          VALUES (?,'succeeded',?,?,?)`).bind(
          job.id, ctx.actor.id, JSON.stringify(output), now,
        ),
      ]);
      await resolveConflicts(ctx.db, 'job', job.id, ctx.actor.id, now);
      succeeded += 1;
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
      const manualOnly = error instanceof ManualJobError;
      if (manualOnly || attempt >= job.max_attempts) {
        await ctx.db.batch([
          ctx.db.prepare(`UPDATE integration_jobs SET state = 'manual_required',attempts = ?,
            last_error = ?,updated_at = ? WHERE id = ? AND state = 'running'`).bind(
            attempt, message, now, job.id,
          ),
          ctx.db.prepare(`INSERT INTO integration_job_events(job_id,kind,actor_id,detail,occurred_at)
            VALUES (?,'manual',?,?,?)`).bind(
            job.id, ctx.actor.id, JSON.stringify({ error: message, attempt }), now,
          ),
        ]);
        await openConflict(ctx.db, job.source, 'job', job.id, message, {
          attempt, maxAttempts: job.max_attempts,
        }, now);
        manual += 1;
        if (attempt >= job.max_attempts) failed += 1;
      } else {
        await ctx.db.batch([
          ctx.db.prepare(`UPDATE integration_jobs SET state = 'retry',attempts = ?,
            next_attempt_at = ?,last_error = ?,updated_at = ? WHERE id = ? AND state = 'running'`).bind(
            attempt, nextBackoff(), message, now, job.id,
          ),
          ctx.db.prepare(`INSERT INTO integration_job_events(job_id,kind,actor_id,detail,occurred_at)
            VALUES (?,'retry',?,?,?)`).bind(
            job.id, ctx.actor.id, JSON.stringify({ error: message, attempt }), now,
          ),
        ]);
        retried += 1;
      }
    }
  }
  return json({
    ...result,
    ...localContract,
    jobs: { claimed: queue.length, succeeded, retried, failed, manual },
    manualContinuation: manual > 0
      ? '手動継続の対象を直し、再投入してから処理してください。'
      : null,
  });
}

export async function integrationJobRetry(ctx: Context, id: string) {
  if (ctx.actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  const body = await jsonInput(ctx.request, ['payload']);
  const current = await jobById(ctx.db, id);
  if (!current) throw new HttpError(404, 'NOT_FOUND', 'ジョブを表示できません。');
  if (!['retry', 'failed', 'manual_required'].includes(current.state)) return conflict();
  const payload = body.payload === undefined ? current.payload : JSON.stringify(onlyDeclaredKeys(
    objectInput(body.payload, 'ジョブ入力'), isJobKind(current.kind) ? jobPayloadKeys[current.kind] : []));
  const now = nowIso();
  const result = await commit(ctx, {
    action: 'integration.job.requeue',
    target: id,
    input: [id, current.state, payload],
    gate: `SELECT 1 FROM integration_jobs j JOIN users u ON ${activeActor}
      WHERE j.id = ? AND j.state IN ('retry','failed','manual_required') AND u.role = 'admin'`,
    gateArgs: [ctx.actor.id, id],
    detail: "json_object('fromState',?, 'attempts',?)",
    detailArgs: [current.state, current.attempts],
    write: (event) => [
      statement(ctx, `UPDATE integration_jobs SET state = 'queued',attempts = 0,payload = ?,
        next_attempt_at = ?,last_error = NULL,result = '{}',updated_at = ?
        WHERE id = ? AND state IN ('retry','failed','manual_required')
        AND EXISTS (SELECT 1 FROM operations WHERE event_id = ?)`,
      payload, now, now, id, event),
      statement(ctx, `INSERT INTO integration_job_events(job_id,kind,actor_id,detail,occurred_at)
        SELECT ?, 'requeued', ?, ?, ? WHERE EXISTS (SELECT 1 FROM operations WHERE event_id = ?)`,
      id, ctx.actor.id, JSON.stringify({ fromState: current.state }), now, event),
    ],
  });
  await resolveConflicts(ctx.db, 'job', id, ctx.actor.id, now);
  const job = await jobById(ctx.db, id);
  return json({ ...result, ...localContract, job: job ? jobView(job) : null, queued: !result.replay });
}

export async function integrationJobs(ctx: Context, url: URL) {
  if (ctx.actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  const source = url.searchParams.get('source') ?? '';
  const state = url.searchParams.get('state') ?? '';
  const records = await rows<JobRow>(statement(ctx, `SELECT id,source,kind,operation_key,request_hash,
    payload,external_id,state,attempts,max_attempts,next_attempt_at,last_error,result,created_by,
    created_at,updated_at FROM integration_jobs
    WHERE (? = '' OR source = ?) AND (? = '' OR state = ?)
    ORDER BY created_at DESC,id DESC LIMIT 101`, source, source, state, state));
  return json({
    ...localContract,
    jobs: records.slice(0, 100).map(jobView),
    truncated: records.length > 100,
  });
}

export async function integrationSourceStatus(db: Db, source: string) {
  const connection = await connectionFor(db, source);
  return {
    source,
    available: connection?.status === 'available' && connection?.mode === 'local_mock',
    mode: 'local_mock',
  };
}

export { ManualJobError };
