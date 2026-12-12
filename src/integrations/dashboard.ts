import { choice, HttpError, json, jsonInput } from '../http.js';
import { activeActor, commit, committed, statement, type Context } from '../store.js';
import { aiUsageSummary } from './ai.js';
import {
  integrationSources, isIntegrationSource, localContract, sourceDefinitions,
} from './contracts.js';
import { parseArray, parseObject } from './shared.js';

export async function integrationDashboard(ctx: Context) {
  if (ctx.actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  const [connections, tests, syncs, inbound, jobs, deliveryCounts, deliveries, conflicts, ai, idp] =
    await ctx.db.batch<Record<string, unknown>>([
      statement(ctx, `SELECT source,kind,display_name,mode,status,capabilities,note,version,updated_at
        FROM integration_connections ORDER BY source`),
      statement(ctx, `SELECT id,source,state,external,verification,checks,summary,started_at,finished_at
        FROM integration_test_runs ORDER BY finished_at DESC,id DESC LIMIT 100`),
      statement(ctx, `SELECT id,source,kind,state,summary,started_at,finished_at
        FROM integration_sync_runs ORDER BY finished_at DESC,id DESC LIMIT 20`),
      statement(ctx, `SELECT id,source,kind,action,external_message_id,thread_key,sender,sender_user_id,subject,
        ticket_id,reply_id,catalog_request_id,status,reason,created_at FROM integration_inbound_messages
        ORDER BY created_at DESC,id DESC LIMIT 20`),
      statement(ctx, `SELECT id,source,kind,operation_key,external_id,state,attempts,max_attempts,
        next_attempt_at,last_error,result,created_at,updated_at FROM integration_jobs
        ORDER BY created_at DESC,id DESC LIMIT 20`),
      statement(ctx, `SELECT status,channel,count(*) AS n FROM delivery_messages
        GROUP BY status,channel ORDER BY status,channel`),
      statement(ctx, `SELECT id,channel,recipient_name,address,subject,status,attempts,last_error,
        delivered_at,created_at,target_type,target_id FROM delivery_messages
        ORDER BY created_at DESC,id DESC LIMIT 20`),
      statement(ctx, `SELECT id,source,resource_type,resource_id,reason,state,detail,created_at
        FROM integration_conflicts WHERE state = 'open' ORDER BY created_at DESC,id DESC LIMIT 20`),
      statement(ctx, `SELECT
        (SELECT count(*) FROM integration_ai_queries) AS queries,
        (SELECT count(*) FROM integration_ai_preferences WHERE enabled = 1) AS opt_in_users,
        (SELECT count(*) FROM integration_ai_queries WHERE created_at >= datetime('now','-1 day')) AS recent_queries`),
      statement(ctx, `SELECT
        (SELECT count(*) FROM integration_idp_assertions) AS assertions,
        (SELECT count(*) FROM integration_idp_assertions WHERE consumed_at IS NOT NULL) AS consumed,
        (SELECT count(*) FROM integration_idp_sessions WHERE revoked_at IS NULL AND expires_at > unixepoch()) AS sessions`),
    ]);
  const lastTests = new Map<string, Record<string, unknown>>();
  for (const test of tests.results) {
    if (!lastTests.has(String(test.source))) lastTests.set(String(test.source), test);
  }
  return json({
    ...localContract,
    sources: integrationSources.map((source) => {
      const connection = connections.results.find((row) => row.source === source);
      const last = lastTests.get(source);
      return {
        source,
        ...sourceDefinitions[source],
        mode: 'local_mock',
        status: connection?.status ?? 'disabled',
        version: connection?.version ?? 0,
        updatedAt: connection?.updated_at ?? null,
        lastTest: last ? {
          id: last.id,
          state: last.state,
          external: Number(last.external) === 1,
          verification: last.verification,
          checks: parseArray(String(last.checks ?? '[]')),
          summary: parseObject(String(last.summary ?? '{}')),
          finishedAt: last.finished_at,
        } : null,
      };
    }),
    syncs: syncs.results.map((run) => ({
      ...run,
      summary: parseObject(String(run.summary ?? '{}')),
    })),
    inbound: inbound.results.map((message) => ({
      ...message,
      status: message.status,
    })),
    jobs: jobs.results.map((job) => ({
      ...job,
      result: parseObject(String(job.result ?? '{}')),
      manualRequired: job.state === 'manual_required',
    })),
    deliveries: {
      counts: deliveryCounts.results,
      recent: deliveries.results,
    },
    manual: conflicts.results.map((conflict) => ({
      ...conflict,
      detail: parseObject(String(conflict.detail ?? '{}')),
    })),
    ai: {
      recentQueries: ai.results[0]?.recent_queries ?? 0,
      ...(await aiUsageSummary(ctx.db)),
    },
    idp: idp.results[0] ?? { assertions: 0, consumed: 0, sessions: 0 },
    summary: {
      openManual: conflicts.results.length,
      pendingJobs: jobs.results.filter((job) => ['queued', 'retry', 'manual_required'].includes(String(job.state))).length,
      rejectedInbound: inbound.results.filter((message) => message.status === 'rejected').length,
    },
  });
}

export async function integrationConnectionUpdate(ctx: Context, source: string) {
  if (ctx.actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  if (!isIntegrationSource(source)) throw new HttpError(404, 'INTEGRATION_NOT_FOUND', '連携先を表示できません。');
  const body = await jsonInput(ctx.request, ['status']);
  const status = choice(body.status, ['available', 'disabled'] as const);
  const current = await statement(ctx, `SELECT source,status,version FROM integration_connections WHERE source = ?`,
    source).first<{ source: string; status: string; version: number }>();
  if (!current) throw new HttpError(404, 'INTEGRATION_NOT_FOUND', '連携先を表示できません。');
  const result = await commit(ctx, {
    action: 'integration.connection.update',
    target: source,
    input: [source, status],
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role = 'admin'`,
    gateArgs: [ctx.actor.id],
    detail: "json_object('source',?,'from',?,'to',?)",
    detailArgs: [source, current.status, status],
    write: (event, now) => [
      statement(ctx, `UPDATE integration_connections SET status = ?,version = version + 1,updated_at = ?
        WHERE source = ? AND ${committed}`, status, now, source, event),
    ],
  });
  const row = await statement(ctx, `SELECT source,kind,display_name,mode,status,capabilities,note,version,updated_at
    FROM integration_connections WHERE source = ?`, source).first<Record<string, unknown>>();
  return json({
    ...result,
    ...localContract,
    connection: row ? { ...row, capabilities: parseArray(String(row.capabilities ?? '[]')) } : null,
  });
}
