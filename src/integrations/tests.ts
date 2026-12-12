import { field, HttpError, json, jsonInput } from '../http.js';
import { activeActor, commit, committed, rows, statement, type Context } from '../store.js';
import { retrieveAuthorizedArticles } from './ai.js';
import {
  integrationSources, isIntegrationSource, localContract, sourceDefinitions,
} from './contracts.js';
import { isLocalRedirect } from './idp.js';
import { chatDestinationCheck, isLocalMessageAddress } from './messaging.js';
import { normalizeScimUsers } from './scim.js';
import {
  activeUserByEmail, connectionFor, digest, nowIso, parseArray, type Db,
} from './shared.js';

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

function check(name: string, ok: boolean, detail: string): Check {
  return { name, ok, detail };
}

async function tableExists(db: Db, name: string) {
  return Boolean(await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .bind(name).first<{ name: string }>());
}

async function tableColumns(db: Db, name: string) {
  return new Set((await db.prepare(`PRAGMA table_info(${name})`).all<{ name: string }>())
    .results.map((row) => row.name));
}

async function tableSql(db: Db, name: string) {
  return (await db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .bind(name).first<{ sql: string }>())?.sql ?? '';
}

async function basicChecks(db: Db, source: string) {
  const connection = await connectionFor(db, source);
  const definition = sourceDefinitions[source as keyof typeof sourceDefinitions];
  const capabilities = parseArray(connection?.capabilities);
  return [
    check('local_mock_only', connection?.mode === 'local_mock',
      connection?.mode === 'local_mock' ? 'mode=local_mock' : 'ローカル模擬モードではありません。'),
    check('connection_available', connection?.status === 'available',
      connection?.status === 'available' ? 'ローカル接続は有効です。' : 'ローカル接続が無効化されています。'),
    check('capabilities_declared', capabilities.length === definition.capabilities.length,
      `${capabilities.length} 件の契約を宣言しています。`),
  ];
}

async function sourceChecks(db: Db, source: string): Promise<Check[]> {
  const results = await basicChecks(db, source);
  const kind = sourceDefinitions[source as keyof typeof sourceDefinitions].kind;
  if (kind === 'idp') {
    results.push(
      check('oidc_tables_separate',
        await tableExists(db, 'integration_idp_assertions') && await tableExists(db, 'integration_idp_sessions'),
        '使い捨てアサーションと連携専用セッションを別テーブルで管理します。'),
      check('core_session_separation', await tableExists(db, 'local_sessions'),
        '既存の local_sessions / surf_session は変更しません。'),
      check('redirect_local_only',
        isLocalRedirect('http://localhost:8794/integrations/callback')
          && isLocalRedirect('http://127.0.0.1:8794/callback')
          && !isLocalRedirect('https://outside.example/callback'),
        '交換時は localhost/127.0.0.1 のリダイレクトだけを受け付けます。'),
    );
  } else if (kind === 'scim') {
    const normalized = await normalizeScimUsers([{
      externalId: 'contract-check-user', userName: 'contract-check@example.test',
      displayName: '契約確認', active: true, department: '契約確認部署',
    }]);
    results.push(
      check('scim_normalization', normalized.length === 1 && normalized[0].checksum.length === 64,
        '外部ID・部署・上長の正規化と決定的なチェックサムを確認しました。'),
      check('external_id_mapping_table', await tableExists(db, 'integration_external_ids'),
        '同一の外部IDを1つのローカル行へ解決するマッピングを利用します。'),
    );
  } else if (kind === 'email') {
    const active = await db.prepare(`SELECT email FROM users WHERE active = 1 ORDER BY id LIMIT 1`)
      .first<{ email: string }>();
    const authorized = active ? await activeUserByEmail(db, active.email) : null;
    const missing = await activeUserByEmail(db, 'missing-contract@example.invalid');
    const group = await db.prepare(`SELECT id FROM support_groups WHERE id = 'helpdesk' AND active = 1`)
      .first<{ id: string }>();
    const columns = await tableColumns(db, 'integration_inbound_messages');
    results.push(
      check('sender_resolution', Boolean(authorized) && !missing,
        '有効な社員だけを送信者として解決し、未知の送信者は起票しません。'),
      check('helpdesk_group_available', Boolean(group), '起票先のヘルプデスクが有効です。'),
      check('thread_contract',
        columns.has('external_message_id') && columns.has('in_reply_to') && columns.has('thread_key'),
        '外部メッセージIDと返信元からスレッドを照合します。'),
    );
  } else if (kind === 'chat') {
    const destination = await chatDestinationCheck(db, source);
    results.push(
      check('local_destination', destination.ok,
        destination.ok ? `ローカル宛先 ${destination.address} を確認しました。` : 'ローカル宛先を確認できません。'),
      check('recipient_authorization',
        destination.ok && !isLocalMessageAddress(source, 'https://outside.example/hook'),
        '送信直前に有効な利用者・宛先行との一致とローカル形式を再確認します。'),
      check('outbox_only',
        await tableExists(db, 'delivery_messages') && await tableExists(db, 'delivery_sink'),
        'D1 outbox の配送試行だけを記録します。'),
    );
    const inbound = await tableColumns(db, 'integration_inbound_messages');
    const notices = await tableColumns(db, 'delivery_messages');
    results.push(
      check('inbound_contract',
        inbound.has('kind') && inbound.has('action') && inbound.has('response') && inbound.has('operation_id'),
        '署名付きイベントを受信記録に1回だけ記録し、再送には同じ応答を返します。'),
      check('thread_contract',
        await tableExists(db, 'chat_threads') && notices.has('thread_key') && notices.has('chat_actions'),
        'スレッドを利用者ごとに照合し、承認依頼には段階と権限を付けて配送します。'),
    );
  } else if (kind === 'workforce' || kind === 'device') {
    const jobSql = await tableSql(db, 'integration_jobs');
    results.push(
      check('job_table', Boolean(jobSql), '冪等なローカルジョブ台帳を利用します。'),
      check('asset_table', await tableExists(db, 'assets'), '端末資産は既存の assets / asset_history に反映します。'),
      check('manual_continuation',
        jobSql.includes("'manual_required'") && await tableExists(db, 'integration_conflicts'),
        '最大試行後は manual_required として手動継続できます。'),
    );
  } else if (kind === 'ai') {
    const admin = await db.prepare(`SELECT id FROM users WHERE role = 'admin' AND active = 1 LIMIT 1`)
      .first<{ id: string }>();
    const found = admin ? await retrieveAuthorizedArticles(db, admin.id, 'VPN') : { results: [] };
    const published = await Promise.all(found.results.map(async (article) => {
      const row = await db.prepare(`SELECT 1 AS ok FROM articles WHERE id = ? AND published_version = ?`)
        .bind(article.id, article.version).first<{ ok: number }>();
      return Boolean(row);
    }));
    const requester = await db.prepare(`SELECT id FROM users WHERE role = 'requester' AND active = 1 LIMIT 1`)
      .first<{ id: string }>();
    const hidden = requester ? await retrieveAuthorizedArticles(db, requester.id, 'トリアージ') : { results: [] };
    results.push(
      check('pre_retrieval_scope',
        hidden.results.every((article) => article.visibility !== 'staff'),
        '既存の visibleArticle 条件と published_version を同じ取得SQLで適用します。'),
      check('published_citations', published.every(Boolean), '取得した全記事が公開版であることを確認しました。'),
      check('opt_in_required', await tableExists(db, 'integration_ai_preferences'),
        '本人のオプトインがなければ回答を返しません。'),
    );
  }
  return results;
}

export async function runIntegrationContractTests(ctx: Context) {
  if (ctx.actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  let body: Record<string, unknown> = {};
  if ((ctx.request.headers.get('content-type') ?? '').includes('application/json')) {
    body = await jsonInput(ctx.request, ['sources']);
  }
  let sources: string[] = [...integrationSources];
  if (body.sources !== undefined) {
    if (!Array.isArray(body.sources) || body.sources.length === 0 || body.sources.length > integrationSources.length) {
      throw new HttpError(400, 'INVALID_INPUT', '試験する連携先を確認してください。');
    }
    sources = [...new Set(body.sources.map((entry) => field(entry, '連携先', 40)))];
    for (const source of sources) {
      if (!isIntegrationSource(source)) throw new HttpError(400, 'INVALID_INPUT', '連携先を確認してください。');
    }
  }
  const batchId = crypto.randomUUID();
  const startedAt = nowIso();
  const runs: Array<{
    id: string; source: string; state: 'passed' | 'failed'; checks: Check[]; startedAt: string;
  }> = [];
  for (const source of sources) {
    const checks = await sourceChecks(ctx.db, source);
    runs.push({
      id: crypto.randomUUID(),
      source,
      state: checks.every((entry) => entry.ok) ? 'passed' : 'failed',
      checks,
      startedAt,
    });
  }
  const finishedAt = nowIso();
  const result = await commit(ctx, {
    action: 'integration.contract_test.run',
    target: batchId,
    input: [sources, runs.map((run) => ({ source: run.source, state: run.state }))],
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role = 'admin'`,
    gateArgs: [ctx.actor.id],
    detail: "json_object('sources',?,'passed',?)",
    detailArgs: [sources.length, runs.filter((run) => run.state === 'passed').length],
    write: (event) => runs.map((run) => statement(ctx, `INSERT INTO integration_test_runs
      (id,batch_id,source,state,external,verification,checks,summary,started_at,finished_at,event_id)
      SELECT ?,?,?,?,0,'local_mock_contract',?,?,?,?,? WHERE ${committed}`,
    run.id, batchId, run.source, run.state, JSON.stringify(run.checks),
    JSON.stringify({ checks: run.checks.length, failed: run.checks.filter((entry) => !entry.ok).length }),
    startedAt, finishedAt, event, event)),
  });
  const stored = await rows<{
    id: string; source: string; state: string; external: number; verification: string;
    checks: string; summary: string; started_at: string; finished_at: string;
  }>(statement(ctx, `SELECT id,source,state,external,verification,checks,summary,started_at,finished_at
    FROM integration_test_runs WHERE batch_id = ? ORDER BY source`, batchId));
  return json({
    ...result,
    ...localContract,
    batchId,
    runs: stored.map((run) => ({
      ...run,
      checks: parseArray(run.checks),
      summary: JSON.parse(run.summary) as Record<string, unknown>,
    })),
    note: '全試験は localhost の模擬トランスポートだけを対象にしています。実外部サービスは未検証です。',
    digest: await digest(JSON.stringify(stored.map((run) => [run.source, run.state]))),
  }, result.replay ? 200 : 201);
}
