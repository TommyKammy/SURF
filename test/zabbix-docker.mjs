// Explicit opt-in Docker integration test for the Zabbix 7.0 LTS template.
// It starts only its own network and containers, publishes only loopback
// ports, uses a temporary SURF folder with synthetic data, and removes
// everything in finally. No notification is sent; only Zabbix problem states
// are checked.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';

const ZABBIX_SERVER_IMAGE = 'zabbix/zabbix-server-pgsql:ubuntu-7.0.33@sha256:026634ad5abe5ea16d37d367620c4089543a752d5264759f5d8512981b221678';
const ZABBIX_WEB_IMAGE = 'zabbix/zabbix-web-nginx-pgsql:ubuntu-7.0.33@sha256:00de16051541afdfbcae21ae805ecf5c1a4b30b8026f1a6482ab3b85b6229054';
const POSTGRES_IMAGE = 'postgres:17.12@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57';
const TEMPLATE_PATH = new URL('../docs/examples/zabbix/surf-template.json', import.meta.url);

const docker = (...args) => execFileSync('docker', args, {
  encoding: 'utf8', timeout: 20000, stdio: 'pipe',
}).trim();

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function portConflict(error) {
  const text = `${error?.code ?? ''} ${error?.message ?? ''} ${error?.stderr ?? ''} ${String(error)}`;
  return /EADDRINUSE|address already in use|port is already allocated|already allocated|failed to bind/i.test(text);
}

async function waitFor(check, timeout, failure) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() > deadline) {
      throw new Error(typeof failure === 'function' ? await failure(lastError) : failure);
    }
    await delay(250);
  }
}

const digestOf = (company, key) => createHash('sha256').update(company + ':' + key).digest('hex');

test('Zabbix 7.0 Docker: template import, stop/recover, scheduled stop, errors and delivery failure', { timeout: 600000 }, async (t) => {
  const startedAt = Date.now();
  try {
    docker('version', '--format', '{{.Server.Version}}');
  } catch (error) {
    assert.fail(`Docker が使えません: ${error?.stderr || error?.message || String(error)}`);
  }
  const contextHost = docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}');
  assert.ok(contextHost.startsWith('unix://') && !process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT,
    'Use a local Docker context with no endpoint overrides');

  const prefix = 'surf-i60-zabbix-' + randomBytes(4).toString('hex');
  const networkName = prefix + '-net';
  const dbName = prefix + '-db';
  const serverName = prefix + '-server';
  const webName = prefix + '-web';
  const dbPassword = randomBytes(12).toString('hex');
  let tempDir = '';
  let surf = null;
  let surfPort = 0;
  let hostId = 0;
  let groupId = 0;
  let auth = '';
  let rpcUrl = '';
  const created = { network: false, db: false, server: false, web: false };

  async function rpc(method, params = {}) {
    const response = await fetch(rpcUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(auth ? { authorization: 'Bearer ' + auth } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 }),
    });
    const body = await response.json();
    if (body.error) {
      throw new Error(`${method}: ${body.error.message} ${body.error.data ?? ''}`.trim());
    }
    return body.result;
  }

  try {
    // Own network and containers, names include the unique prefix.
    docker('network', 'create', networkName);
    created.network = true;

    docker('run', '-d', '--name', dbName, '--network', networkName,
      '-e', 'POSTGRES_USER=zabbix',
      '-e', `POSTGRES_PASSWORD=${dbPassword}`,
      '-e', 'POSTGRES_DB=zabbix',
      POSTGRES_IMAGE);
    created.db = true;
    await waitFor(() => {
      try {
        return docker('exec', dbName, 'pg_isready', '-U', 'zabbix', '-d', 'zabbix').includes('accepting connections');
      } catch {
        return false;
      }
    }, 60000, 'PostgreSQL が起動しませんでした');

    docker('run', '-d', '--name', serverName, '--network', networkName,
      '--add-host', 'host.docker.internal:host-gateway',
      '-e', `DB_SERVER_HOST=${dbName}`,
      '-e', 'POSTGRES_USER=zabbix',
      '-e', `POSTGRES_PASSWORD=${dbPassword}`,
      '-e', 'POSTGRES_DB=zabbix',
      '-e', 'ZBX_CACHEUPDATEFREQUENCY=1',
      ZABBIX_SERVER_IMAGE);
    created.server = true;

    const webPort = await freePort();
    docker('run', '-d', '--name', webName, '--network', networkName,
      '-e', `DB_SERVER_HOST=${dbName}`,
      '-e', 'POSTGRES_USER=zabbix',
      '-e', `POSTGRES_PASSWORD=${dbPassword}`,
      '-e', 'POSTGRES_DB=zabbix',
      '-e', `ZBX_SERVER_HOST=${serverName}`,
      '-e', 'ZBX_SERVER_PORT=10051',
      '-e', 'PHP_TZ=Asia/Tokyo',
      '-p', `127.0.0.1:${webPort}:8080`,
      ZABBIX_WEB_IMAGE);
    created.web = true;
    rpcUrl = `http://127.0.0.1:${webPort}/api_jsonrpc.php`;

    auth = await waitFor(async () => {
      const response = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0', method: 'user.login', params: { username: 'Admin', password: 'zabbix' }, id: 1,
        }),
      });
      const body = await response.json();
      return body.result ?? null;
    }, 180000, 'Zabbix の API にログインできませんでした');

    // No actual notifications: make sure all actions are disabled.
    const actions = await rpc('action.get', { output: ['actionid', 'name', 'status'] });
    for (const action of actions ?? []) {
      if (action.status === '0') {
        await rpc('action.update', { actionid: Number(action.actionid), status: 1 });
      }
    }

    // Start SURF with keys in a temporary synthetic folder, bound to loopback.
    tempDir = await mkdtemp(join(tmpdir(), 'surf-zabbix-docker-'));
    const persist = join(tempDir, 'data');
    const companyId = 'zabbix-test';
    const monitorKey = 'surf_mon_v1_' + randomBytes(32).toString('hex');
    const schedulerKey = 'surf_job_v1_' + randomBytes(32).toString('hex');
    const expiresAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
    const company = {
      id: companyId,
      mode: 'demo',
      scheduler: { keys: [{ digest: digestOf(companyId, schedulerKey), expiresAt }] },
      monitor: { keys: [{ digest: digestOf(companyId, monitorKey), expiresAt }] },
    };
    surfPort = await freePort();
    async function startSurf() {
      let lastError = null;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          return await start({ environment: 'development', port: surfPort, persist, company });
        } catch (error) {
          lastError = error;
          if (attempt < 4 && portConflict(error)) {
            await delay(200);
            continue;
          }
          throw error;
        }
      }
      throw lastError;
    }
    surf = await startSurf();
    t.diagnostic(`SURF http://127.0.0.1:${surfPort}, Zabbix web port ${webPort}`);

    async function scheduled(task, body = {}) {
      const response = await fetch(`http://127.0.0.1:${surfPort}/api/v1/scheduled/${task}`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + schedulerKey,
          'x-surf-runner-company': companyId,
          'content-type': 'application/json',
          'idempotency-key': randomUUID(),
        },
        body: JSON.stringify(body),
      });
      const text = await response.text();
      assert.equal(response.status, 200, `${task}: ${text}`);
      return JSON.parse(text);
    }

    const tasks = [
      'sla-alerts', 'automation', 'draflow', 'schedules',
      'absences', 'monthly-report', 'deliveries', 'retention',
    ];
    for (const task of tasks) {
      await scheduled(task, task === 'deliveries' ? { limit: 1 } : {});
    }

    // Import the template through the official Zabbix API.
    const source = await readFile(TEMPLATE_PATH, 'utf8');
    const imported = await rpc('configuration.import', {
      format: 'json',
      rules: {
        templates: { createMissing: true, updateExisting: true },
        template_groups: { createMissing: true },
        items: { createMissing: true, updateExisting: true },
        triggers: { createMissing: true, updateExisting: true },
        valueMaps: { createMissing: true, updateExisting: true },
      },
      source,
    });
    assert.equal(imported, true);
    const templates = await rpc('template.get', { output: ['templateid', 'name'], filter: { name: 'SURF Monitoring' } });
    assert.equal(templates.length, 1);
    const templateId = Number(templates[0].templateid);

    const group = await rpc('hostgroup.create', { name: prefix + '-group' });
    groupId = Number(group.groupids[0]);
    const host = await rpc('host.create', {
      host: prefix + '-host',
      name: prefix + '-host',
      groups: [{ groupid: groupId }],
      templates: [{ templateid: templateId }],
      macros: [
        { macro: '{$SURF.URL}', value: `http://host.docker.internal:${surfPort}` },
        { macro: '{$SURF.HOST}', value: `127.0.0.1:${surfPort}` },
        { macro: '{$SURF.COMPANY}', value: companyId },
        { macro: '{$SURF.MONITOR.KEY}', value: monitorKey, type: 1 },
        { macro: '{$SURF.POLL.INTERVAL}', value: '2s' },
        { macro: '{$SURF.SERVICE.PERIOD}', value: '5' },
        { macro: '{$SURF.SERVICE.NODATA}', value: '6' },
        { macro: '{$SURF.MONITOR.ACCESS.NODATA}', value: '6' },
        { macro: '{$SURF.RECOVERY.PERIOD}', value: '10' },
      ],
    });
    hostId = Number(host.hostids[0]);

    const names = {
      service: '停止・DBの異常',
      monitor: '監視の状態取得失敗',
      scheduled: '定時の処理の停止',
      errors: '内部エラーの増加',
      deliveries: '通知配送の滞留・失敗',
      workJobs: '承認済み作業の滞留',
      integrations: '外部連携の滞留・失敗',
      schedulerKey: '定時の鍵の期限',
      monitorKey: '監視の鍵の期限',
    };

    async function states() {
      const rows = await rpc('trigger.get', {
        output: ['triggerid', 'description', 'value', 'lastchange'],
        hostids: hostId,
      });
      return Object.fromEntries(rows.map((row) => [row.description, row.value === '1']));
    }

    async function itemSnapshot() {
      const rows = await rpc('item.get', {
        output: ['key_', 'lastvalue', 'state', 'error', 'lastclock', 'delay', 'status'],
        hostids: hostId,
      });
      return Object.fromEntries(rows.map((row) => [row.key_, row]));
    }

    async function problemNames() {
      const current = await states();
      return Object.entries(current).filter(([, value]) => value).map(([name]) => name).sort();
    }

    async function waitProblem(name, timeout = 45000) {
      await waitFor(async () => (await states())[name] === true, timeout, async () => {
        const rows = await rpc('trigger.get', {
          output: ['description', 'value', 'error'],
          hostids: hostId,
        });
        return `${name} が異常になりませんでした。problems=${JSON.stringify(await problemNames())} `
          + `errors=${JSON.stringify(rows.filter((row) => row.error))}`;
      });
      await delay(1500);
      assert.deepEqual(await problemNames(), [name]);
    }

    async function waitClear(timeout = 60000) {
      await waitFor(async () => (await problemNames()).length === 0, timeout, async () => {
        const snapshot = await itemSnapshot();
        const rows = await rpc('trigger.get', {
          output: ['description', 'value', 'error', 'lastchange'],
          hostids: hostId,
        });
        const problemRows = rows.filter((row) => row.value === '1' || row.error);
        return `異常が回復しませんでした。problems=${JSON.stringify(await problemNames())} `
          + `triggers=${JSON.stringify(problemRows)} `
          + `health=${snapshot['surf.health']?.lastvalue}/${snapshot['surf.health']?.state} `
          + `errors=${snapshot['surf.status.errors.count']?.lastvalue}/${snapshot['surf.status.errors.count']?.state}`;
      });
    }

    // Normal state: health is 1 and all nine triggers are OK.
    await waitFor(async () => {
      const snapshot = await itemSnapshot();
      return snapshot['surf.health']?.lastvalue === '1'
        && snapshot['surf.status.now']?.lastvalue
        && (await problemNames()).length === 0;
    }, 100000, async () => {
      const snapshot = await itemSnapshot();
      const interesting = Object.fromEntries(Object.entries(snapshot).filter(([key]) => [
        'surf.health', 'surf.status', 'surf.status.now', 'surf.status.schema_version',
        'surf.status.errors.count', 'surf.status.scheduled.sla_alerts.elapsed',
      ].includes(key)).map(([key, item]) => [key, `${item.lastvalue}|${item.state}|${item.error}`]));
      return `正常状態になりませんでした。problems=${JSON.stringify(await problemNames())} `
        + `items=${JSON.stringify(interesting)}`;
    });
    const initialStates = await states();
    assert.equal(Object.keys(initialStates).length, 9);

    // 1. Stop SURF -> service problem only (dependencies suppress others) -> restart -> recovery.
    await surf.mf.dispose();
    surf = null;
    await waitProblem(names.service, 90000);

    surf = await startSurf();
    await waitClear(60000);

    // 1b. SURF answers, but its database check fails (503).
    const run = await surf.db.prepare('SELECT run FROM surf_company WHERE singleton=1').first('run');
    await surf.db.prepare("UPDATE surf_company SET run='broken' WHERE singleton=1").run();
    assert.equal((await fetch(`http://127.0.0.1:${surfPort}/api/v1/health`)).status, 503);
    await waitProblem(names.service, 40000);
    await surf.db.prepare('UPDATE surf_company SET run=? WHERE singleton=1').bind(run).run();
    await waitClear(60000);

    // 1c. The health check works, but the status endpoint rejects the key.
    const macros = await rpc('usermacro.get', { output: ['hostmacroid', 'macro'], hostids: hostId });
    const keyMacro = macros.find((entry) => entry.macro === '{$SURF.MONITOR.KEY}').hostmacroid;
    await rpc('usermacro.update', { hostmacroid: keyMacro, value: 'surf_mon_v1_' + '0'.repeat(64) });
    await waitProblem(names.monitor, 40000);
    await rpc('usermacro.update', { hostmacroid: keyMacro, value: monitorKey });
    await waitClear(90000);

    // 2. Scheduled stop synthetic fault (retention is rewritten to an old success).
    const oldSuccess = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await surf.db.prepare("UPDATE surf_scheduled_runs SET succeeded_at = ? WHERE task = 'retention'")
      .bind(oldSuccess).run();
    const changedRow = await surf.db.prepare("SELECT succeeded_at FROM surf_scheduled_runs WHERE task = 'retention'").first();
    assert.equal(changedRow?.succeeded_at, oldSuccess);
    await waitProblem(names.scheduled, 40000);
    const retentionSecond = await scheduled('retention');
    assert.equal(retentionSecond.skipped, true, 'same-day retention call is skipped after recording success');
    const statusAfterRetention = await fetch(`http://127.0.0.1:${surfPort}/api/v1/monitoring/status`, {
      headers: {
        authorization: 'Bearer ' + monitorKey,
        'x-surf-runner-company': companyId,
      },
    }).then((response) => response.json());
    assert.ok(Date.parse(statusAfterRetention.scheduled.tasks.retention.lastSucceededAt) > Date.parse(oldSuccess));
    await waitClear(40000);

    // 3. Internal error increase synthetic fault.
    const correlationIds = [0, 1, 2, 3, 4].map(() => randomUUID());
    const nowIso = () => new Date().toISOString();
    await surf.db.batch(correlationIds.map((id) => surf.db.prepare(
      `INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
       VALUES (?,NULL,'test','INTERNAL_ERROR',?)`,
    ).bind(id, nowIso())));
    await waitProblem(names.errors, 30000);
    // Synthetic cleanup only: access_events is append-only in SURF itself.
    await surf.db.prepare('DROP TRIGGER no_access_event_delete').run();
    try {
      await surf.db.prepare(
        `DELETE FROM access_events WHERE correlation_id IN (${correlationIds.map(() => '?').join(',')})`,
      ).bind(...correlationIds).run();
    } finally {
      await surf.db.prepare(`CREATE TRIGGER no_access_event_delete BEFORE DELETE ON access_events
        BEGIN SELECT RAISE(ABORT, 'Append-only access events'); END`).run();
    }
    await waitClear(40000);

    // 4. Delivery failure synthetic fault.
    const eventId = randomUUID();
    const messageId = randomUUID();
    const ticketId = 'c0000000-0000-4000-8000-000000000060';
    const createdAt = nowIso();
    await surf.db.batch([
      surf.db.prepare(`INSERT INTO delivery_events
        (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
        VALUES (?,'ticket.created','ticket',?,'admin','{}',?,?)`)
        .bind(eventId, ticketId, `zabbix-docker-event:${eventId}`, createdAt),
      surf.db.prepare(`INSERT INTO delivery_messages
        (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,
         target_label,dedupe_key,status,attempts,next_attempt_at,lease_owner,lease_until,last_error,
         delivered_at,created_at,updated_at)
        VALUES (?,?,'email','requester','合成 宛先','zabbix-test@example.test','合成 件名','合成 本文',
          'ticket',?,'合成 対象',?,'failed',1,?,NULL,NULL,'合成 失敗',NULL,?,?)`)
        .bind(messageId, eventId, ticketId, `zabbix-docker-message:${messageId}`, createdAt, createdAt, createdAt),
    ]);
    await waitProblem(names.deliveries, 30000);
    // delivery_events is append-only; removing the failed message clears the count.
    await surf.db.prepare('DELETE FROM delivery_messages WHERE id = ?').bind(messageId).run();
    await waitClear(40000);

    t.diagnostic(`Zabbix確認完了 ${Math.round((Date.now() - startedAt) / 1000)}秒`);
  } finally {
    if (surf) {
      await surf.mf.dispose().catch(() => {});
    }
    for (const [flag, name] of [[created.web, webName], [created.server, serverName], [created.db, dbName]]) {
      if (flag) {
        try { docker('rm', '-f', '-v', name); } catch { /* already removed */ }
      }
    }
    if (created.network) {
      try { docker('network', 'rm', networkName); } catch { /* already removed */ }
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    }
  }
});
