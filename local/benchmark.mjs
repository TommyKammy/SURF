import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { arch, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { ARTICLE_TARGET, TICKET_TARGET, seedSyntheticData } from './fixtures.mjs';
import { start } from './runtime.mjs';

// WORK_PLAN.md 段階0: チケット1万件・記事1千件の合成DBで、
// 同一条件のウォームアップ後に一覧、キーワード検索、最終承認を各100回測る。
// 第1パスは dist/index.js 直起動の非計装HTTP、第2パスは別DBでD1のstatement数とrows_readを測る。
const ITERATIONS = 100;
const company = process.argv.includes('--company')
  ? {id:'benchmark',mode:'demo',approvers:['manager','service-owner']} : undefined;
const READ_WARMUP = 10;
const APPROVAL_WARMUP = 5;
const SEARCH_TERM = 'VPN';
const COMPATIBILITY_DATE = '2026-12-08';
const BENCH_REQUEST_HEADER = 'x-surf-bench-request';
const METRICS_PATH = '/__surf_bench/metrics';
const DIST_MODULE = new URL('../dist/index.js', import.meta.url);
const WRAPPER_MODULE = new URL('./benchmark-worker.mjs', import.meta.url);

let app;
let dir;
let origin;

function fail(message) {
  throw new Error(message);
}

function assert(condition, message) {
  if (!condition) fail(message);
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

function percentile(sorted, value) {
  // Nearest-rank percentile. p50/p95 are intentionally simple and reproducible.
  const rank = Math.ceil((value / 100) * sorted.length) - 1;
  return sorted[Math.max(0, rank)];
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const total = samples.reduce((sum, sample) => sum + sample, 0);
  return {
    iterations: samples.length,
    p50_ms: round(percentile(sorted, 50)),
    p95_ms: round(percentile(sorted, 95)),
    min_ms: round(sorted[0]),
    max_ms: round(sorted[sorted.length - 1]),
    mean_ms: round(total / samples.length),
  };
}

function summarizeCounts(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const total = samples.reduce((sum, sample) => sum + sample, 0);
  const frequencies = new Map();
  for (const sample of samples) frequencies.set(sample, (frequencies.get(sample) ?? 0) + 1);
  return {
    iterations: samples.length,
    total,
    min: sorted[0],
    p25: percentile(sorted, 25),
    p50: percentile(sorted, 50),
    p75: percentile(sorted, 75),
    p95: percentile(sorted, 95),
    max: sorted[sorted.length - 1],
    mean: round(total / samples.length),
    distinct: frequencies.size,
    frequencies: Object.fromEntries([...frequencies.entries()].sort((a, b) => a[0] - b[0])),
  };
}

function summarizeD1(statements, rowsRead) {
  assert(statements.length === ITERATIONS, `D1 statement 標本数が ${statements.length} 件です`);
  assert(rowsRead.length === ITERATIONS, `D1 rows_read 標本数が ${rowsRead.length} 件です`);
  assert(statements.every((value) => Number.isInteger(value) && value >= 1),
    'D1 statement 数に不正な値があります');
  assert(rowsRead.every((value) => Number.isInteger(value) && value >= 0),
    'D1 rows_read に不正な値があります');
  return {
    iterations: ITERATIONS,
    statements: summarizeCounts(statements),
    rows_read: summarizeCounts(rowsRead),
  };
}

async function packageVersion(name) {
  try {
    return JSON.parse(await readFile(new URL(`../node_modules/${name}/package.json`, import.meta.url), 'utf8')).version;
  } catch {
    return 'unknown';
  }
}

function api(path, { cookie, method = 'GET', body, key, benchId } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (benchId) headers[BENCH_REQUEST_HEADER] = benchId;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    headers['idempotency-key'] = key ?? crypto.randomUUID();
  }
  return fetch(origin + '/api/v1/' + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function readMetrics(id) {
  const response = await fetch(origin + METRICS_PATH + '?id=' + encodeURIComponent(id));
  const text = await response.text();
  assert(response.status === 200,
    `D1メトリクス取得 ${id}: status=${response.status} body=${text.slice(0, 300)}`);
  let metrics;
  try {
    metrics = JSON.parse(text);
  } catch {
    fail(`D1メトリクス取得 ${id}: JSON ではない応答`);
  }
  assert(metrics?.supported === true,
    `D1 meta.rows_read を実測できません: ${JSON.stringify(metrics)}`);
  assert(Number.isInteger(metrics.statements) && metrics.statements >= 1,
    `D1 statement 数が不正です: ${JSON.stringify(metrics)}`);
  assert(Number.isInteger(metrics.rows_read) && metrics.rows_read >= 0,
    `D1 rows_read が不正です: ${JSON.stringify(metrics)}`);
  return metrics;
}

async function invoke(path, options = {}, measure = false) {
  const benchId = measure ? crypto.randomUUID() : null;
  const started = performance.now();
  const response = await api(path, { ...options, benchId });
  const text = await response.text();
  const elapsed = performance.now() - started;
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      fail(`${path}: JSON ではない応答 (${response.status}): ${text.slice(0, 200)}`);
    }
  }
  const metrics = benchId === null ? null : await readMetrics(benchId);
  return { status: response.status, ok: response.ok, body, elapsed, metrics };
}

function describeFailure(label, result) {
  return `${label}: status=${result.status} body=${JSON.stringify(result.body).slice(0, 500)}`;
}

async function login(persona) {
  const response = await api('local/login', { method: 'POST', body: { persona } });
  const text = await response.text();
  assert(response.status === 200, `login(${persona}): status=${response.status} body=${text.slice(0, 200)}`);
  const cookie = response.headers.get('set-cookie');
  assert(cookie, `login(${persona}): set-cookie がありません`);
  return cookie.split(';')[0];
}

async function first(query, ...args) {
  return app.db.prepare(query).bind(...args).first();
}

async function ticketCount() {
  return (await first('SELECT count(*) AS n FROM tickets')).n;
}

function validateTicketList(result, expectedTotal) {
  assert(result.status === 200, describeFailure('ticket list', result));
  assert(Array.isArray(result.body?.tickets), 'ticket list: tickets 配列がありません');
  assert(result.body.tickets.length === Math.min(expectedTotal, 100),
    `ticket list: ${result.body.tickets.length} 件 (期待 ${Math.min(expectedTotal, 100)} 件)`);
  assert(result.body.truncated === (expectedTotal > 100), 'ticket list: truncated が件数境界と一致しません');
  assert(result.body.tickets.every((ticket) => ticket.id && Number.isInteger(ticket.number) && ticket.status),
    'ticket list: 必須項目が欠けた行があります');
}

function validateArticleSearch(result, expectedTotal) {
  assert(result.status === 200, describeFailure('article search', result));
  assert(Array.isArray(result.body?.articles), 'article search: articles 配列がありません');
  assert(result.body.articles.length === Math.min(expectedTotal, 60),
    `article search: ${result.body.articles.length} 件 (期待 ${Math.min(expectedTotal, 60)} 件)`);
  assert(result.body.truncated === (expectedTotal > 60), 'article search: truncated が件数境界と一致しません');
  assert(result.body.articles.every((article) => article.id && article.title), 'article search: 必須項目が欠けた行があります');
}

async function runReadScenario(path, expectedTotal, validate, cookie, measure = false) {
  for (let index = 0; index < READ_WARMUP; index += 1) {
    validate(await invoke(path, { cookie }, measure), expectedTotal);
  }
  const samples = [];
  const statements = [];
  const rowsRead = [];
  for (let index = 0; index < ITERATIONS; index += 1) {
    const result = await invoke(path, { cookie }, measure);
    validate(result, expectedTotal);
    if (measure) {
      statements.push(result.metrics.statements);
      rowsRead.push(result.metrics.rows_read);
    } else {
      samples.push(result.elapsed);
    }
  }
  return {
    latency: measure ? null : summarize(samples),
    d1: measure ? summarizeD1(statements, rowsRead) : null,
  };
}

async function createOwnerRequests(count, requesterCookie, managerCookie) {
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const create = await invoke('requests', {
      cookie: requesterCookie,
      method: 'POST',
      body: {
        itemId: 'pc-loan',
        revision: 1,
        answers: {
          model: 'Windows ノート',
          startDate: '2027-01-12',
          pickup: `ベンチ会場 ${index + 1}`,
          reason: `性能測定用の独立申請 ${index + 1}`,
        },
      },
    });
    assert(create.status === 201, describeFailure(`request create ${index + 1}`, create));
    assert(create.body?.replay === false, `request create ${index + 1}: replay=${create.body?.replay}`);
    const id = create.body?.targetId;
    assert(typeof id === 'string' && id, `request create ${index + 1}: targetId がありません`);
    const approval = await invoke(`requests/${id}/decision`, {
      cookie: managerCookie,
      method: 'POST',
      body: { version: 1, decision: 'approve', reason: '' },
    });
    assert(approval.status === 200, describeFailure(`manager approval ${index + 1}`, approval));
    assert(approval.body?.targetId === id, `manager approval ${index + 1}: targetId が一致しません`);
    assert(approval.body?.replay === false, `manager approval ${index + 1}: replay=${approval.body?.replay}`);
    ids.push(id);
  }
  const counts = await first(`SELECT count(*) AS total,
    sum(CASE WHEN state = 'owner' THEN 1 ELSE 0 END) AS owner,
    sum(CASE WHEN state = 'owner' AND ticket_id IS NULL THEN 1 ELSE 0 END) AS ready
    FROM catalog_requests`);
  assert(counts.total === count, `準備した申請が ${counts.total} 件で、期待 ${count} 件と一致しません`);
  assert(counts.owner === count, `最終承認待ちの申請が ${counts.owner} 件で、期待 ${count} 件と一致しません`);
  assert(counts.ready === count, `最終承認前に作業チケットがある申請が ${count - counts.ready} 件あります`);
  return ids;
}

async function verifyApproval(id, beforeTickets, seenTicketIds) {
  const request = await first('SELECT state, ticket_id FROM catalog_requests WHERE id = ?', id);
  assert(request, `承認 ${id}: 申請が見つかりません`);
  assert(request.state === 'approved', `承認 ${id}: state=${request.state}`);
  assert(typeof request.ticket_id === 'string' && request.ticket_id, `承認 ${id}: ticket_id がありません`);
  assert(!seenTicketIds.has(request.ticket_id), `承認 ${id}: 作業チケット ${request.ticket_id} が重複しています`);
  seenTicketIds.add(request.ticket_id);
  const ticket = await first(`SELECT id, number, kind, status, group_id FROM tickets WHERE id = ?`, request.ticket_id);
  assert(ticket, `承認 ${id}: 作業チケット ${request.ticket_id} が存在しません`);
  assert(ticket.kind === 'request', `承認 ${id}: 作業チケットの kind=${ticket.kind}`);
  assert(ticket.status === 'open', `承認 ${id}: 作業チケットの status=${ticket.status}`);
  assert(ticket.group_id === 'helpdesk', `承認 ${id}: 作業チケットの group_id=${ticket.group_id}`);
  const afterTickets = await ticketCount();
  assert(afterTickets === beforeTickets + 1,
    `承認 ${id}: チケット件数が ${beforeTickets} → ${afterTickets} (期待 +1)`);
  return { ticketId: request.ticket_id, ticketNumber: ticket.number };
}

async function approveFinal(id, ownerCookie, seenTicketIds, measure = false) {
  const beforeTickets = await ticketCount();
  const key = crypto.randomUUID();
  const result = await invoke(`requests/${id}/decision`, {
    cookie: ownerCookie,
    method: 'POST',
    body: { version: 2, decision: 'approve', reason: '' },
    key,
  }, measure);
  assert(result.status === 200, describeFailure(`final approval ${id}`, result));
  assert(result.body?.targetId === id, `最終承認 ${id}: targetId が一致しません`);
  assert(result.body?.operationId === key, `最終承認 ${id}: operationId が一致しません`);
  assert(result.body?.replay === false, `最終承認 ${id}: replay=${result.body?.replay}`);
  const verified = await verifyApproval(id, beforeTickets, seenTicketIds);
  return { ...verified, elapsed: result.elapsed, metrics: result.metrics };
}

async function runApprovals(ids, ownerCookie, measure = false) {
  const seenTicketIds = new Set();
  const beforeWarmupTickets = await ticketCount();
  for (let index = 0; index < APPROVAL_WARMUP; index += 1) {
    await approveFinal(ids[index], ownerCookie, seenTicketIds, measure);
  }
  const afterWarmupTickets = await ticketCount();
  assert(afterWarmupTickets === beforeWarmupTickets + APPROVAL_WARMUP,
    `承認ウォームアップのチケット増分が ${afterWarmupTickets - beforeWarmupTickets} 件です`);
  const samples = [];
  const statements = [];
  const rowsRead = [];
  const measured = [];
  for (let index = 0; index < ITERATIONS; index += 1) {
    const result = await approveFinal(ids[APPROVAL_WARMUP + index], ownerCookie, seenTicketIds, measure);
    if (measure) {
      statements.push(result.metrics.statements);
      rowsRead.push(result.metrics.rows_read);
    } else {
      samples.push(result.elapsed);
    }
    measured.push(result);
  }
  const afterMeasuredTickets = await ticketCount();
  assert(afterMeasuredTickets === afterWarmupTickets + ITERATIONS,
    `計測した最終承認のチケット増分が ${afterMeasuredTickets - afterWarmupTickets} 件です`);
  assert(new Set(measured.map((entry) => entry.ticketId)).size === ITERATIONS,
    '測定した最終承認の作業チケットが一意ではありません');
  return {
    latency: measure ? null : summarize(samples),
    d1: measure ? summarizeD1(statements, rowsRead) : null,
    seenTicketIds,
    measured,
    beforeWarmupTickets,
    afterWarmupTickets,
    afterMeasuredTickets,
  };
}

async function closePass() {
  const errors = [];
  try {
    if (app?.mf) await app.mf.dispose();
  } catch (error) {
    errors.push('dispose: ' + (error instanceof Error ? error.message : String(error)));
  }
  app = null;
  try {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch (error) {
    errors.push('rm: ' + (error instanceof Error ? error.message : String(error)));
  }
  dir = null;
  origin = null;
  if (errors.length > 0) throw new Error('BENCHMARK_CLEANUP_ERROR ' + errors.join('; '));
}

async function setupPass(instrumented) {
  dir = await mkdtemp(join(tmpdir(), 'surf-benchmark-'));
  // Miniflare は modules の先頭をエントリとして扱うため、ラッパーを先に置く。
  const modules = instrumented ? [
    { type: 'ESModule', path: fileURLToPath(WRAPPER_MODULE) },
    { type: 'ESModule', path: fileURLToPath(DIST_MODULE) },
  ] : undefined;
  app = await start({ persist: dir, modules, company });
  origin = app.url.origin;

  await seedSyntheticData(app.db);
  try {
    await app.db.prepare('ANALYZE').run();
  } catch {
    // ANALYZE is an optimization only; its absence must not change benchmark correctness.
  }

  const totalTickets = (await first('SELECT count(*) AS n FROM tickets')).n;
  const totalArticles = (await first('SELECT count(*) AS n FROM articles')).n;
  const requesterTickets = (await first("SELECT count(*) AS n FROM tickets WHERE requester_id = 'requester'")).n;
  const searchCount = (await first(`SELECT count(*) AS n FROM articles a
    JOIN article_versions v ON v.article_id = a.id AND v.version = a.published_version
    JOIN users u ON u.id = ?
    WHERE (v.visibility = 'company'
      OR (v.visibility = 'department' AND v.department = u.department)
      OR (v.visibility = 'staff' AND u.role IN ('agent','admin'))
      OR u.role = 'admin')
    AND (instr(lower(v.title), lower(?)) > 0
      OR instr(lower(v.body), lower(?)) > 0
      OR instr(lower(v.category), lower(?)) > 0)`,
  'requester', SEARCH_TERM, SEARCH_TERM, SEARCH_TERM)).n;
  const adminTickets = (await first("SELECT count(*) AS n FROM tickets t JOIN users u ON u.id = 'admin'")).n;
  assert(totalTickets === TICKET_TARGET, `初期チケットが ${totalTickets} 件です`);
  assert(totalArticles === ARTICLE_TARGET, `初期記事が ${totalArticles} 件です`);
  assert(searchCount > 0, `検索語 ${SEARCH_TERM} に一致する公開記事がありません`);

  const [requesterCookie, managerCookie, ownerCookie, adminCookie] = await Promise.all(
    ['requester', 'manager', 'service-owner', 'admin'].map(login),
  );

  let d1Probe = null;
  if (instrumented) {
    const probe = await app.db.prepare('SELECT count(*) AS n FROM tickets').all();
    assert(typeof probe.meta?.rows_read === 'number' && Number.isFinite(probe.meta.rows_read) && probe.meta.rows_read >= 0,
      'Miniflare D1 が meta.rows_read を返しません');
    d1Probe = probe.meta.rows_read;
  }

  return {
    totalTickets,
    totalArticles,
    requesterTickets,
    searchCount,
    adminTickets,
    cookies: { requesterCookie, managerCookie, ownerCookie, adminCookie },
    d1Probe,
    directory: dir,
  };
}

function approvalSummary(approvals) {
  return {
    beforeWarmupTickets: approvals.beforeWarmupTickets,
    afterWarmupTickets: approvals.afterWarmupTickets,
    afterMeasuredTickets: approvals.afterMeasuredTickets,
    warmupTicketDelta: approvals.afterWarmupTickets - approvals.beforeWarmupTickets,
    measuredTicketDelta: approvals.afterMeasuredTickets - approvals.afterWarmupTickets,
  };
}

async function runTimingPass() {
  const setup = await setupPass(false);
  const list = await runReadScenario(
    'tickets', setup.adminTickets, (result) => validateTicketList(result, setup.adminTickets), setup.cookies.adminCookie,
  );
  const search = await runReadScenario(
    `articles?q=${encodeURIComponent(SEARCH_TERM)}`, setup.searchCount,
    (result) => validateArticleSearch(result, setup.searchCount), setup.cookies.requesterCookie,
  );
  const requestIds = await createOwnerRequests(
    ITERATIONS + APPROVAL_WARMUP, setup.cookies.requesterCookie, setup.cookies.managerCookie,
  );
  const approvals = await runApprovals(requestIds, setup.cookies.ownerCookie);
  const approvedCount = (await first("SELECT count(*) AS n FROM catalog_requests WHERE state = 'approved'")).n;
  assert(approvedCount === ITERATIONS + APPROVAL_WARMUP,
    `approved の申請が ${approvedCount} 件です`);
  return {
    data: {
      totalTickets: setup.totalTickets,
      totalArticles: setup.totalArticles,
      requesterTickets: setup.requesterTickets,
      searchCount: setup.searchCount,
      adminTickets: setup.adminTickets,
      directory: setup.directory,
    },
    list: list.latency,
    search: search.latency,
    approvals: approvals.latency,
    approvalMeta: approvalSummary(approvals),
    measured: approvals.measured,
  };
}

async function runInstrumentedPass() {
  const setup = await setupPass(true);
  const list = await runReadScenario(
    'tickets', setup.adminTickets, (result) => validateTicketList(result, setup.adminTickets),
    setup.cookies.adminCookie, true,
  );
  const search = await runReadScenario(
    `articles?q=${encodeURIComponent(SEARCH_TERM)}`, setup.searchCount,
    (result) => validateArticleSearch(result, setup.searchCount), setup.cookies.requesterCookie, true,
  );
  const requestIds = await createOwnerRequests(
    ITERATIONS + APPROVAL_WARMUP, setup.cookies.requesterCookie, setup.cookies.managerCookie,
  );
  const approvals = await runApprovals(requestIds, setup.cookies.ownerCookie, true);
  const approvedCount = (await first("SELECT count(*) AS n FROM catalog_requests WHERE state = 'approved'")).n;
  assert(approvedCount === ITERATIONS + APPROVAL_WARMUP,
    `approved の申請が ${approvedCount} 件です`);
  return {
    data: {
      totalTickets: setup.totalTickets,
      totalArticles: setup.totalArticles,
      requesterTickets: setup.requesterTickets,
      searchCount: setup.searchCount,
      adminTickets: setup.adminTickets,
      directory: setup.directory,
    },
    d1: {
      ticket_list: list.d1,
      article_search: search.d1,
      final_approval: approvals.d1,
    },
    approvalMeta: approvalSummary(approvals),
    measured: approvals.measured,
    probe: setup.d1Probe,
  };
}

function verificationOf(pass) {
  return {
    approvals: pass.measured.length,
    uniqueWorkTickets: new Set(pass.measured.map((entry) => entry.ticketId)).size,
    ticketsBeforeWarmup: pass.approvalMeta.beforeWarmupTickets,
    ticketsAfterWarmup: pass.approvalMeta.afterWarmupTickets,
    ticketsAfterMeasured: pass.approvalMeta.afterMeasuredTickets,
    measuredTicketDelta: pass.approvalMeta.measuredTicketDelta,
    warmupTicketDelta: pass.approvalMeta.warmupTicketDelta,
  };
}

function frequencyText(summary) {
  return Object.entries(summary.frequencies).map(([value, count]) => `${value}回×${count}`).join(', ');
}

function printD1Row(name, d1) {
  const s = d1.statements;
  const r = d1.rows_read;
  console.log(`${name}\t${d1.iterations}\t${s.total}\t${s.p50}\t${s.p95}\t${s.min}\t${s.max}\t${s.mean}\t${r.total}\t${r.p50}\t${r.p95}\t${r.min}\t${r.max}\t${r.mean}`);
}

async function main() {
  const distPath = new URL('../dist/index.js', import.meta.url);
  let dist;
  try {
    dist = { bytes: (await stat(distPath)).size, sha256: createHash('sha256').update(await readFile(distPath)).digest('hex') };
  } catch {
    fail('dist/index.js がありません。監督者によるビルド後に実行してください。');
  }

  const environment = {
    generated_at: new Date().toISOString(),
    node: process.version,
    platform: `${platform()} ${arch()}`,
    kernel: release(),
    cpu_model: cpus()[0]?.model ?? 'unknown',
    cpu_logical: cpus().length,
    memory_bytes: totalmem(),
    miniflare: await packageVersion('miniflare'),
    workerd: await packageVersion('workerd'),
    compatibility_date: COMPATIBILITY_DATE,
    dist_bytes: dist.bytes,
    dist_sha256: dist.sha256,
    transport: 'loopback HTTP (127.0.0.1)',
    persistence: 'temporary resourcePersistencePath',
    company: company?.id ?? null,
    concurrency: 1,
    passes: 2,
    instrumented_entry: 'local/benchmark-worker.mjs -> dist/index.js',
    d1_meta: 'Miniflare D1 meta.rows_read (SQLite cursor.rowsRead)',
  };
  const sqlite = { version: '未取得 (D1 authorizer が sqlite_version() を許可しない)' };

  const timing = await runTimingPass();
  await closePass();
  const instrumented = await runInstrumentedPass();
  await closePass();
  environment.d1_probe_rows_read = instrumented.probe;

  for (const key of ['totalTickets', 'totalArticles', 'requesterTickets', 'searchCount', 'adminTickets']) {
    assert(timing.data[key] === instrumented.data[key],
      `${key} が第1パス ${timing.data[key]} と第2パス ${instrumented.data[key]} で一致しません`);
  }
  const combinedMeasured = [...timing.measured, ...instrumented.measured];
  const combinedUnique = new Set(combinedMeasured.map((entry) => entry.ticketId)).size;
  assert(combinedUnique === combinedMeasured.length,
    `2パス合計の作業チケット ${combinedMeasured.length} 件が一意ではありません (${combinedUnique} 件)`);

  const boundaries = [
    '単一プロセス・単一 Worker・loopback HTTP・Miniflare ローカル D1 のみ。外部ネットワークなし',
    '同時実行 1。各シナリオ内は連続実行し、シナリオ間も直列',
    `第1パス（非計装）の一時ディレクトリ ${timing.data.directory} と第2パス（D1計装）の一時ディレクトリ ${instrumented.data.directory} のみを使用。既存 .local/data は不使用`,
    `各パスとも初期合成データ: チケット ${timing.data.totalTickets} 件、記事 ${timing.data.totalArticles} 件 (記事版 ${timing.data.totalArticles})`,
    `一覧: admin、GET /api/v1/tickets、更新日時降順、API 上限 100 件。可視件数 ${timing.data.adminTickets}`,
    `検索: requester、GET /api/v1/articles?q=${SEARCH_TERM}、公開版のみ、API 上限 60 件。一致 ${timing.data.searchCount} 件`,
    `最終承認: service-owner、POST /api/v1/requests/{id}/decision、version=2。独立申請 ${ITERATIONS + APPROVAL_WARMUP} 件のうち、ウォームアップ ${APPROVAL_WARMUP} 件を除く ${ITERATIONS} 件を計測`,
    '各承認の直後に DB で state=approved、ticket_id、作業チケット1件 (kind=request, status=open, group=helpdesk) とチケット総数 +1 を検証',
    'HTTP レイテンシは第1パスの非計装エントリ (dist/index.js) のみ。第2パスの D1 計装値とは分離し、第2パスのレイテンシは記録しない',
    'D1 計装は通常の dist Worker を local/benchmark-worker.mjs から呼び、env.DB/withSession/prepare/bind をリクエスト単位で包装。all/run/first/batch の meta.rows_read を集計。first は同一 SQL の all 1回で代替',
    'D1 statement 数は all/run/first の実行1回、batch は各要素を1件として数える。Miniflare 内部のトランザクション制御やメタ取得は含めない',
    'セットアップ、ログイン、DB検証クエリ、ウォームアップは D1 計装の集計対象外。SQL本文とバインド値は記録しない',
  ];

  const d1Scenarios = {
    ticket_list: instrumented.d1.ticket_list,
    article_search: instrumented.d1.article_search,
    final_approval: instrumented.d1.final_approval,
  };

  console.log('SURF 段階0 性能ベースライン');
  console.log('');
  console.log('[環境]');
  console.log(`- 日時: ${environment.generated_at}`);
  console.log(`- Node.js: ${environment.node}`);
  console.log(`- OS: ${environment.platform} / kernel ${environment.kernel}`);
  console.log(`- CPU: ${environment.cpu_model} (${environment.cpu_logical} logical)`);
  console.log(`- Memory: ${Math.round(environment.memory_bytes / 1024 / 1024)} MiB`);
  console.log(`- Miniflare: ${environment.miniflare} / workerd ${environment.workerd}`);
  console.log(`- SQLite: ${sqlite.version}`);
  console.log(`- Compatibility date: ${environment.compatibility_date}`);
  console.log(`- dist/index.js: ${environment.dist_bytes} B, sha256 ${environment.dist_sha256}`);
  console.log(`- D1 meta.rows_read probe: ${instrumented.probe} 行 (集計外の確認クエリ)`);
  console.log('');
  console.log('[境界]');
  for (const boundary of boundaries) console.log(`- ${boundary}`);
  console.log('');
  console.log('[データ]');
  console.log(`- tickets=${timing.data.totalTickets} (requester 可視 ${timing.data.requesterTickets})`);
  console.log(`- articles=${timing.data.totalArticles} / article_versions=${timing.data.totalArticles}`);
  console.log(`- 検索一致=${timing.data.searchCount} (${SEARCH_TERM})`);
  console.log(`- 第1パス承認: ウォームアップ前 tickets=${timing.approvalMeta.beforeWarmupTickets} / ウォームアップ後=${timing.approvalMeta.afterWarmupTickets} / 計測後=${timing.approvalMeta.afterMeasuredTickets}`);
  console.log(`- 第2パス承認: ウォームアップ前 tickets=${instrumented.approvalMeta.beforeWarmupTickets} / ウォームアップ後=${instrumented.approvalMeta.afterWarmupTickets} / 計測後=${instrumented.approvalMeta.afterMeasuredTickets}`);
  console.log('');
  console.log('[結果: 非計装HTTPレイテンシ (第1パス)]');
  console.log('scenario\titerations\tp50_ms\tp95_ms\tmin_ms\tmax_ms\tmean_ms');
  for (const [name, result] of [['ticket_list', timing.list], ['article_search', timing.search], ['final_approval', timing.approvals]]) {
    console.log(`${name}\t${result.iterations}\t${result.p50_ms}\t${result.p95_ms}\t${result.min_ms}\t${result.max_ms}\t${result.mean_ms}`);
  }
  console.log('');
  console.log('[結果: D1計装 (第2パス、別DB・別リクエスト)]');
  console.log('scenario\titerations\tstatements_total\tstatements_p50\tstatements_p95\tstatements_min\tstatements_max\tstatements_mean\trows_read_total\trows_read_p50\trows_read_p95\trows_read_min\trows_read_max\trows_read_mean');
  for (const [name, d1] of Object.entries(d1Scenarios)) printD1Row(name, d1);
  console.log('');
  console.log('[D1分布]');
  for (const [name, d1] of Object.entries(d1Scenarios)) {
    const s = d1.statements;
    const r = d1.rows_read;
    console.log(`- ${name}: statements/request {${frequencyText(s)}}; rows_read/request p25=${r.p25} p50=${r.p50} p75=${r.p75} p95=${r.p95}, distinct=${r.distinct}, total=${r.total} 行`);
  }
  console.log('- 単位: statements は実行回数、rows_read は行。total は100リクエストの合計、p50/p95 はリクエスト単位の nearest-rank 百分位');
  console.log('');
  console.log('[検証]');
  console.log(`- 第1パス: 一覧 ${ITERATIONS} 回すべて 200、${Math.min(timing.data.adminTickets, 100)} 件/頁、truncated=${timing.data.adminTickets > 100}`);
  console.log(`- 第1パス: 検索 ${ITERATIONS} 回すべて 200、${Math.min(timing.data.searchCount, 60)} 件/頁、truncated=${timing.data.searchCount > 60}`);
  console.log(`- 第1パス: 最終承認 ${ITERATIONS} 回すべて 200、replay=false、各1件の作業チケットを生成`);
  console.log(`- 第2パス: 一覧・検索・最終承認 各 ${ITERATIONS} 回すべて 200、各承認で作業チケット1件`);
  console.log(`- 第1パス測定の作業チケット ${timing.measured.length} 件、第2パス測定 ${instrumented.measured.length} 件、合計 ${combinedMeasured.length} 件はすべて一意`);
  console.log(`- 第1パス計測後チケット増分 ${timing.approvalMeta.measuredTicketDelta} 件、第2パス ${instrumented.approvalMeta.measuredTicketDelta} 件`);
  console.log('');
  console.log('[未計測]');
  console.log('- ブラウザ描画・JS実行時間: このHTTP/D1スクリプトでは未計測。実UIは local/benchmark-browser.mjs で計測');
  console.log('');
  console.log('[再現条件]');
  console.log('- 監督者が実施済みの build 後の dist/index.js を使用。本スクリプトはビルドしない');
  console.log('- 実行: node local/benchmark.mjs' + (company ? ' --company' : ''));
  console.log('- 2パス: 第1パスは dist/index.js を直接起動して非計装HTTPレイテンシを測定。第2パスは同じ初期データの別一時DBで local/benchmark-worker.mjs 経由のD1計装を測定');
  console.log('- ウォームアップ: 一覧・検索は各10回、最終承認は5件。計測は各シナリオ100回');
  console.log('- 百分位: nearest-rank (p50=ceil(0.50*n), p95=ceil(0.95*n))。レイテンシは HTTP 応答本文の読み取りまで');
  console.log('- D1 meta.rows_read の出所: Miniflare D1 の cursor.rowsRead (node_modules/miniflare/dist/src/workers/d1/database.worker.js)');
  console.log('');
  console.log('BENCHMARK_JSON ' + JSON.stringify({
    environment,
    boundaries,
    data: {
      tickets: timing.data.totalTickets,
      articles: timing.data.totalArticles,
      searchMatches: timing.data.searchCount,
      requesterTickets: timing.data.requesterTickets,
      adminTickets: timing.data.adminTickets,
    },
    warmup: { reads: READ_WARMUP, approvals: APPROVAL_WARMUP },
    iterations: ITERATIONS,
    results: {
      ticket_list: timing.list,
      article_search: timing.search,
      final_approval: timing.approvals,
    },
    d1: {
      source: {
        meta: 'Miniflare D1Result.meta.rows_read',
        implementation: 'node_modules/miniflare/dist/src/workers/d1/database.worker.js: rows_read = cursor.rowsRead',
        schema: 'node_modules/miniflare/dist/src/workers/d1/entry.worker.js: D1MetaSchema.rows_read',
      },
      probe_rows_read: instrumented.probe,
      units: {
        statements: 'statement executions per request; each batch item counts as one',
        rows_read: 'SQLite rows read per request from Miniflare D1 meta.rows_read',
      },
      scenarios: d1Scenarios,
    },
    verification: {
      timing: verificationOf(timing),
      instrumented: verificationOf(instrumented),
      combinedMeasuredWorkTickets: combinedMeasured.length,
      combinedUniqueWorkTickets: combinedUnique,
    },
    unmeasured: {
      browser: 'このHTTP/D1スクリプトではブラウザ描画・JS実行時間を計測しない。実UIは local/benchmark-browser.mjs',
    },
  }));
}

try {
  await main();
} catch (error) {
  console.error('BENCHMARK_FAILED: ' + (error instanceof Error ? error.message : String(error)));
  if (error instanceof Error && error.stack) console.error(error.stack);
  process.exitCode = 1;
} finally {
  try {
    await closePass();
  } catch (error) {
    console.error('BENCHMARK_CLEANUP_ERROR: ' + (error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  }
}
