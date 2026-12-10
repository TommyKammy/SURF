import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const migrations = new URL('../migrations/', import.meta.url);

// Mount only the delivery route used by this test, so the upgrade checks do not
// depend on whichever shared dist bundle is being rebuilt by another stage.
const wrapperSource = `import base from ${JSON.stringify(root + 'src/index.ts')};
import { deliveryRoute } from ${JSON.stringify(root + 'src/delivery.ts')};
import { HttpError } from ${JSON.stringify(root + 'src/http.ts')};
import { unauthenticated } from ${JSON.stringify(root + 'src/identity.ts')};
const deliveredPath = (path) => path.startsWith('/api/v1/support-proposals')
  || /^\\/api\\/v1\\/tickets\\/[a-f0-9-]{36}\\/support-proposals(\\/|$)/.test(path);
const cookie = (request) => /(?:^|;\\s*)surf_session=([a-f\\d.-]{73})(?:;|$)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? '';
async function digest(token) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2,'0')).join('');
}
function actorFor(db, session) {
  return db.prepare(\`SELECT u.id,u.role,u.name,u.department,u.authz_version FROM local_sessions s
    JOIN users u ON u.id = s.user_id AND u.active = 1 WHERE s.token = ? AND s.expires_at > unixepoch()\`).bind(session).first();
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!deliveredPath(url.pathname)) return base.fetch(request, env);
    const db = env.DB.withSession('first-primary');
    const correlation = crypto.randomUUID();
    try {
      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
        throw new HttpError(403, 'ORIGIN_DENIED', '同じオリジンから送信してください。');
      }
      const session = await digest(cookie(request));
      const actor = await actorFor(db, session);
      if (!actor) throw unauthenticated();
      const response = await deliveryRoute({ db, actor, request, correlation, session }, url);
      if (response) return response;
      return base.fetch(request, env);
    } catch (err) {
      const error = err instanceof HttpError ? err : new HttpError(500, 'INTERNAL_ERROR', '処理を完了できませんでした。');
      return Response.json({ schemaVersion: 1, code: error.code, message: error.message, correlationId: correlation }, { status: error.status });
    }
  }
};`;

let workerBuild;
let workerDir;

async function launch(options) {
  if (!workerBuild) {
    workerBuild = (async () => {
      workerDir = await mkdtemp(join(tmpdir(), 'surf-proposal-history-worker-'));
      await writeFile(join(workerDir, 'wrapper.ts'), wrapperSource);
      const outfile = join(workerDir, 'worker.mjs');
      await build({
        entryPoints: [join(workerDir, 'wrapper.ts')], bundle: true, platform: 'neutral',
        format: 'esm', target: 'es2023', outfile,
      });
      return { modules: [{ type: 'ESModule', path: outfile }], modulesRoot: workerDir };
    })();
  }
  const worker = await workerBuild;
  return start({ ...options, modules: worker.modules, modulesRoot: worker.modulesRoot });
}

after(async () => {
  if (workerDir) await rm(workerDir, { recursive: true, force: true });
});
const compatVersion = '0018_proposal_history_compat.sql';
const early0009Backfill = `INSERT INTO support_proposal_events(proposal_id,ticket_id,kind,actor_id,reason,detail,occurred_at)
SELECT p.id,p.ticket_id,'proposed',p.created_by,'','{}',p.created_at FROM ticket_support_proposals p
WHERE NOT EXISTS (SELECT 1 FROM support_proposal_events e WHERE e.proposal_id = p.id);`;

async function migrationNames() {
  return (await readdir(migrations)).filter((file) => /^\d+_.+\.sql$/.test(file)).sort();
}

// Build an already-applied historical distribution from the current files. The
// early 0009 variant drops only the backfill that was appended later, which is
// exactly the state the supervisor reproduced: proposals already exist, but no
// creation events were recorded.
async function materialize(dir, { through = null, early0009 = false } = {}) {
  await mkdir(dir, { recursive: true });
  for (const file of await migrationNames()) {
    if (through && file > through) continue;
    let sql = await readFile(new URL(file, migrations), 'utf8');
    if (early0009 && file === '0009_delivery.sql') {
      assert.ok(sql.includes(early0009Backfill), '0009 should contain the later backfill');
      sql = sql.replace(early0009Backfill, '');
    }
    await writeFile(join(dir, file), sql);
  }
  return dir;
}

async function count(app, table) {
  return Number(await app.db.prepare(`SELECT count(*) AS n FROM ${table}`).first('n'));
}

async function proposalRows(app) {
  return (await app.db.prepare(`SELECT id,ticket_id,template_id,state,created_by,created_at,updated_at,version
    FROM ticket_support_proposals ORDER BY id`).all()).results.map((row) => ({ ...row }));
}

async function eventRows(app) {
  return (await app.db.prepare(`SELECT id,proposal_id,ticket_id,kind,actor_id,reason,detail,occurred_at
    FROM support_proposal_events ORDER BY id`).all()).results.map((row) => ({ ...row }));
}

async function missingCreation(app) {
  return Number(await app.db.prepare(`SELECT count(*) AS n FROM ticket_support_proposals p
    WHERE NOT EXISTS (SELECT 1 FROM support_proposal_events e
      WHERE e.proposal_id = p.id AND e.kind = 'proposed')`).first('n'));
}

// Start a database that already ran 0009 without the appended backfill. The
// seed is applied after 0008, so 0009 migrates the six existing tickets exactly
// like the supervisor's old DB -> initial 0009 -> current version path.
async function earlyDatabase(dir) {
  const oldDir = await materialize(join(dir, 'migrations-through-0008'), {
    through: '0008_attachments.sql',
  });
  const initialDir = await materialize(join(dir, 'migrations-through-0009'), {
    through: '0009_delivery.sql',
    early0009: true,
  });
  const persist = join(dir, 'database');
  let app = await launch({ persist, migrationsDir: oldDir });
  try {
    assert.equal(await app.db.prepare(`SELECT name FROM sqlite_master
      WHERE type='table' AND name='ticket_support_proposals'`).first('name'), null);
    assert.equal(await count(app, 'tickets'), 6);
  } finally {
    await app.mf.dispose();
  }
  app = await launch({ persist, migrationsDir: initialDir });
  try {
    assert.equal(await count(app, 'ticket_support_proposals'), 6);
    assert.equal(await count(app, 'support_proposal_events'), 0);
    return { app, persist };
  } catch (error) {
    await app.mf.dispose();
    throw error;
  }
}

async function proposalHistory(app, ticketId, proposalId, persona = 'admin') {
  const origin = app.url.origin;
  const login = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona }),
  });
  assert.equal(login.status, 200, await login.clone().text());
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const response = await fetch(`${origin}/api/v1/tickets/${ticketId}/support-proposals`, {
    headers: { cookie },
  });
  const body = await response.json();
  assert.ok(response.ok, JSON.stringify(body));
  const proposal = body.proposals.find((entry) => entry.id === proposalId);
  assert.ok(proposal, `proposal ${proposalId} should be visible`);
  return proposal.history;
}

function assertCreationEvent(proposal, event) {
  assert.deepEqual({
    proposal_id: event.proposal_id,
    ticket_id: event.ticket_id,
    kind: event.kind,
    actor_id: event.actor_id,
    reason: event.reason,
    detail: event.detail,
    occurred_at: event.occurred_at,
  }, {
    proposal_id: proposal.id,
    ticket_id: proposal.ticket_id,
    kind: 'proposed',
    actor_id: proposal.created_by,
    reason: '',
    detail: '{}',
    occurred_at: proposal.created_at,
  });
}

test('fills creation history for a DB initialized with early 0009 and stays idempotent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-proposal-history-old-'));
  let app;
  let fresh;
  try {
    const early = await earlyDatabase(dir);
    const proposals = await proposalRows(early.app);
    assert.equal(proposals.length, 6);
    assert.equal(await missingCreation(early.app), 6);
    await early.app.mf.dispose();

    const currentDir = await materialize(join(dir, 'migrations-current'));
    app = await launch({ persist: early.persist, migrationsDir: currentDir });

    assert.equal(await count(app, 'ticket_support_proposals'), 6);
    assert.equal(await count(app, 'support_proposal_events'), 6);
    assert.equal(await missingCreation(app), 0);
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM local_migrations WHERE version = ?')
      .bind(compatVersion).first('n'), 1);
    assert.equal(await app.db.prepare(`SELECT count(*) AS n FROM local_migrations
      WHERE version = '0009_delivery.sql'`).first('n'), 1);

    const repaired = await eventRows(app);
    for (const proposal of proposals) {
      const events = repaired.filter((event) => event.proposal_id === proposal.id);
      assert.equal(events.length, 1);
      assertCreationEvent(proposal, events[0]);
    }

    await app.mf.dispose();
    app = await launch({ persist: early.persist, migrationsDir: currentDir });
    assert.deepEqual(await eventRows(app), repaired, 'restart must not duplicate or rewrite events');
    assert.equal(await missingCreation(app), 0);

    fresh = await launch({ persist: join(dir, 'fresh-database'), migrationsDir: currentDir });
    assert.equal(await count(fresh, 'ticket_support_proposals'), 6);
    assert.equal(await count(fresh, 'support_proposal_events'), 6);
    assert.equal(await missingCreation(fresh), 0);
    const freshProposals = await proposalRows(fresh);
    for (const proposal of freshProposals) {
      const events = (await eventRows(fresh)).filter((event) => event.proposal_id === proposal.id);
      assert.equal(events.length, 1);
      assertCreationEvent(proposal, events[0]);
    }
  } finally {
    await app?.mf.dispose();
    await fresh?.mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('adds the missing proposed event after adopted and approved events without changing them', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-proposal-history-approved-'));
  let app;
  try {
    const early = await earlyDatabase(dir);
    app = early.app;
    const proposals = await proposalRows(app);
    const proposal = proposals[0];
    const created = new Date(proposal.created_at).getTime();
    const adoptedAt = new Date(created + 60_000).toISOString();
    const approvedAt = new Date(created + 120_000).toISOString();
    await app.db.batch([
      app.db.prepare(`UPDATE ticket_support_proposals SET state = 'approved',
        adopted_by = 'agent',adopted_at = ?,approved_by = 'admin',approved_at = ?,
        decision_reason = '採用',approval_reason = '承認',version = 3,updated_at = ?
        WHERE id = ?`).bind(adoptedAt, approvedAt, approvedAt, proposal.id),
      app.db.prepare(`INSERT INTO support_proposal_events
        (proposal_id,ticket_id,kind,actor_id,reason,detail,occurred_at)
        VALUES (?,?, 'adopted','agent','採用','{"step":1}',?)`)
        .bind(proposal.id, proposal.ticket_id, adoptedAt),
      app.db.prepare(`INSERT INTO support_proposal_events
        (proposal_id,ticket_id,kind,actor_id,reason,detail,occurred_at)
        VALUES (?,?, 'approved','admin','承認','{"step":2}',?)`)
        .bind(proposal.id, proposal.ticket_id, approvedAt),
    ]);
    const before = await eventRows(app);
    const proposalBefore = (await proposalRows(app)).find((row) => row.id === proposal.id);
    assert.equal(before.length, 2);
    await app.mf.dispose();

    const currentDir = await materialize(join(dir, 'migrations-current'));
    app = await launch({ persist: early.persist, migrationsDir: currentDir });

    const after = await eventRows(app);
    assert.equal(after.length, proposals.length + 2);
    assert.equal(await missingCreation(app), 0);
    for (const event of before) {
      assert.deepEqual(after.find((row) => row.id === event.id), event);
    }
    const proposed = after.filter((event) => event.proposal_id === proposal.id && event.kind === 'proposed');
    assert.equal(proposed.length, 1);
    assertCreationEvent(proposalBefore, proposed[0]);
    assert.deepEqual((await proposalRows(app)).find((row) => row.id === proposal.id), proposalBefore);

    const history = await proposalHistory(app, proposal.ticket_id, proposal.id);
    assert.deepEqual(history.map((entry) => entry.kind), ['proposed', 'adopted', 'approved']);
    assert.deepEqual(history[0].detail, {});

    await app.mf.dispose();
    app = await launch({ persist: early.persist, migrationsDir: currentDir });
    assert.deepEqual(await eventRows(app), after);
    assert.deepEqual(
      (await proposalHistory(app, proposal.ticket_id, proposal.id)).map((entry) => entry.kind),
      ['proposed', 'adopted', 'approved'],
    );
  } finally {
    await app?.mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('keeps an existing proposed event and backfills only proposals without one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-proposal-history-existing-'));
  let app;
  try {
    const early = await earlyDatabase(dir);
    app = early.app;
    const proposals = await proposalRows(app);
    const withHistory = proposals[0];
    const occurredAt = new Date(new Date(withHistory.created_at).getTime() + 5_000).toISOString();
    await app.db.prepare(`INSERT INTO support_proposal_events
      (proposal_id,ticket_id,kind,actor_id,reason,detail,occurred_at)
      VALUES (?,?, 'proposed','admin','既存の作成履歴','{"legacy":true}',?)`)
      .bind(withHistory.id, withHistory.ticket_id, occurredAt).run();
    const [custom] = await eventRows(app);
    await app.mf.dispose();

    const currentDir = await materialize(join(dir, 'migrations-current'));
    app = await launch({ persist: early.persist, migrationsDir: currentDir });

    const after = await eventRows(app);
    assert.equal(after.length, proposals.length);
    assert.equal(await missingCreation(app), 0);
    assert.deepEqual(after.find((event) => event.proposal_id === withHistory.id), custom);
    assert.equal(after.filter((event) => event.proposal_id === withHistory.id).length, 1);
    for (const proposal of proposals.slice(1)) {
      const events = after.filter((event) => event.proposal_id === proposal.id);
      assert.equal(events.length, 1);
      assertCreationEvent(proposal, events[0]);
    }
  } finally {
    await app?.mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('restores before and after backups and reapplies the migration without duplicates', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-proposal-history-restore-'));
  let app;
  try {
    const early = await earlyDatabase(dir);
    const proposals = await proposalRows(early.app);
    await early.app.mf.dispose();

    const beforeBackup = join(dir, 'backup-before-0018');
    await cp(early.persist, beforeBackup, { recursive: true });
    const currentDir = await materialize(join(dir, 'migrations-current'));

    app = await launch({ persist: early.persist, migrationsDir: currentDir });
    const repaired = await eventRows(app);
    assert.equal(repaired.length, proposals.length);
    assert.equal(await missingCreation(app), 0);
    await app.mf.dispose();

    const afterBackup = join(dir, 'backup-after-0018');
    await cp(early.persist, afterBackup, { recursive: true });

    const restoredBefore = join(dir, 'restored-before-0018');
    await cp(beforeBackup, restoredBefore, { recursive: true });
    app = await launch({ persist: restoredBefore, migrationsDir: currentDir });
    assert.equal(await missingCreation(app), 0);
    assert.equal(await count(app, 'support_proposal_events'), proposals.length);
    const fromBefore = await eventRows(app);
    assert.deepEqual(fromBefore.map(({ id, ...event }) => event),
      repaired.map(({ id, ...event }) => event), 'restored pre-migration backup gets the same history');
    await app.mf.dispose();

    const restoredAfter = join(dir, 'restored-after-0018');
    await cp(afterBackup, restoredAfter, { recursive: true });
    app = await launch({ persist: restoredAfter, migrationsDir: currentDir });
    assert.deepEqual(await eventRows(app), repaired, 'restored post-migration backup is unchanged');

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      await app.db.prepare('DELETE FROM local_migrations WHERE version = ?').bind(compatVersion).run();
      await app.mf.dispose();
      app = await launch({ persist: restoredAfter, migrationsDir: currentDir });
      assert.equal(await count(app, 'support_proposal_events'), proposals.length,
        `reapply ${attempt} must not add events`);
      assert.equal(await missingCreation(app), 0);
      assert.deepEqual(await eventRows(app), repaired,
        `reapply ${attempt} must not rewrite raw audit rows`);
    }
  } finally {
    await app?.mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
