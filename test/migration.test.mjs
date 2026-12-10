import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { applyMigration, start } from '../local/runtime.mjs';
import { splitSqlStatements } from '../local/sql-statements.mjs';

const migrations = new URL('../migrations/', import.meta.url);
const migrationFiles = async () =>
  (await readdir(migrations)).filter((file) => /^\d+_.+\.sql$/.test(file)).sort();

// Keep startup tests independent of other stages' migrations/seeds, which may be
// edited in parallel. The Node SQLite test above still parses every current file.
const startupMigrations = [
  '0001_core.sql', '0002_request_and_policy.sql', '0003_service_catalog.sql',
  '0004_directory.sql', '0007_ticket_sla.sql', '0010_assets.sql',
];

async function isolatedMigrations(dir, files = startupMigrations) {
  const target = join(dir, 'migrations');
  await mkdir(target, { recursive: true });
  for (const file of files) {
    await copyFile(new URL(file, migrations), join(target, file));
  }
  return target;
}

test('splits statements independently of line endings and shared lines', () => {
  const parts = splitSqlStatements("CREATE TABLE a(x); INSERT INTO a VALUES (1);\r\nSELECT 2;\n");
  assert.deepEqual(parts, ['CREATE TABLE a(x)', 'INSERT INTO a VALUES (1)', 'SELECT 2']);
});

test('ignores semicolons inside strings, quoted identifiers and comments', () => {
  const parts = splitSqlStatements(`-- a leading ; comment
CREATE TABLE "a;b" ([c;d] TEXT DEFAULT ';');
/* a ; block ; comment */
INSERT INTO "a;b" VALUES ('it''s; fine'); -- trailing ;
`);
  assert.equal(parts.length, 2);
  assert.match(parts[0], /CREATE TABLE "a;b"/);
  assert.match(parts[1], /it''s; fine/);
});

test('keeps trigger BEGIN/END and internal CASE END together', () => {
  const parts = splitSqlStatements(`
CREATE TRIGGER t AFTER INSERT ON a
BEGIN
  UPDATE a SET x = CASE WHEN NEW.x = 1 THEN 'one;' ELSE 'two' END WHERE id = NEW.id;
  INSERT INTO log VALUES ('--not a comment;');
END;
CREATE TABLE b (x TEXT);
`);
  assert.equal(parts.length, 2);
  assert.match(parts[0], /^CREATE TRIGGER t/);
  assert.match(parts[0], /END$/);
  assert.match(parts[1], /^CREATE TABLE b/);

  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE a (id INTEGER PRIMARY KEY, x TEXT); CREATE TABLE log (x TEXT);');
    for (const part of parts) db.prepare(part);
  } finally {
    db.close();
  }
});

test('does not confuse BEGIN/END identifiers or CREATE TABLE trigger with triggers', () => {
  const parts = splitSqlStatements(`
CREATE TABLE trigger (x TEXT);
CREATE TABLE t (begin TEXT, end TEXT);
CREATE TRIGGER tr AFTER INSERT ON trigger WHEN NEW.begin = 'a'
BEGIN
  UPDATE t SET begin = NEW.x, end = CASE WHEN NEW.x = 'a' THEN 'b' ELSE 'c' END;
END;
CREATE TABLE src (x TEXT);
CREATE TRIGGER tr2 AFTER INSERT ON src WHEN NEW.x = 'a' BEGIN SELECT 1; END;
`);
  assert.equal(parts.length, 5);

  const db = new DatabaseSync(':memory:');
  try {
    for (const part of parts) db.exec(part);
  } finally {
    db.close();
  }
});

test('rejects incomplete statements, triggers, strings and comments', () => {
  assert.throws(
    () => splitSqlStatements('CREATE TABLE a (x); INSERT INTO a VALUES (1)'),
    /incomplete SQL statement/,
  );
  assert.throws(
    () => splitSqlStatements('CREATE TRIGGER t AFTER INSERT ON a BEGIN SELECT 1;'),
    /incomplete CREATE TRIGGER/,
  );
  assert.throws(
    () => splitSqlStatements("CREATE TABLE a (x TEXT DEFAULT 'unterminated);"),
    /unterminated ' quoted value/,
  );
  assert.throws(
    () => splitSqlStatements('CREATE TABLE a (x); /* unterminated'),
    /unterminated block comment/,
  );
  assert.throws(
    () => splitSqlStatements('CREATE TRIGGER t AFTER INSERT ON a;'),
    /semicolon before CREATE TRIGGER body/,
  );
  assert.deepEqual(splitSqlStatements('SELECT 1; -- trailing comment\n/* ok */'), ['SELECT 1']);
});

test('Node SQLite accepts every statement split from the current migrations', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    for (const file of await migrationFiles()) {
      const sql = await readFile(new URL(file, migrations), 'utf8');
      for (const part of splitSqlStatements(sql, file)) db.exec(part);
    }
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='ticket_sla_init'").get());
  } finally {
    db.close();
  }
});

test('fresh Miniflare startup applies migrations and re-opening keeps the ledger', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-migration-test-'));
  const migrationsDir = await isolatedMigrations(dir);
  const persist = join(dir, 'db');
  let app;
  try {
    app = await start({ persist, migrationsDir });
    const applied = async () =>
      (await app.db.prepare('SELECT version FROM local_migrations ORDER BY version').all())
        .results.map((row) => row.version);

    const first = await applied();
    for (const file of startupMigrations) assert.ok(first.includes(file), file);
    assert.ok(first.includes('local-seed-v1'));
    assert.ok(first.includes('local-catalog-seed-v1'));
    for (const name of [
      'sla_calendar_revisions', 'sla_calendar_state', 'sla_policies', 'sla_category_routes',
      'ticket_sla', 'ticket_sla_pauses', 'ticket_sla_events', 'ticket_sla_alerts',
      'assets', 'asset_history', 'asset_tickets',
    ]) {
      const table = await app.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").bind(name).first();
      assert.equal(table?.name, name);
    }
    assert.equal(await app.db.prepare('PRAGMA quick_check').first('quick_check'), 'ok');
    const tickets = await app.db.prepare('SELECT count(*) AS n FROM tickets').first('n');
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM ticket_sla').first('n'), tickets);

    await app.mf.dispose();
    app = await start({ persist, migrationsDir });
    assert.deepEqual(await applied(), first);
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM users').first('n'), 6);
  } finally {
    await app?.mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('migrates an older already-applied database without changing its data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-migration-old-'));
  const oldMigrationsDir = await isolatedMigrations(join(dir, 'old'), [
    '0001_core.sql', '0002_request_and_policy.sql', '0003_service_catalog.sql', '0004_directory.sql',
  ]);
  const newMigrationsDir = await isolatedMigrations(join(dir, 'new'));
  const persist = join(dir, 'db');
  let app;
  try {
    app = await start({ persist, migrationsDir: oldMigrationsDir });
    const before = {
      users: await app.db.prepare('SELECT count(*) AS n FROM users').first('n'),
      tickets: await app.db.prepare('SELECT count(*) AS n FROM tickets').first('n'),
      articles: await app.db.prepare('SELECT count(*) AS n FROM articles').first('n'),
    };
    assert.equal(before.users, 6);
    assert.equal(before.tickets, 6);
    assert.equal(before.articles, 4);
    assert.equal(await app.db.prepare("SELECT name FROM sqlite_master WHERE name = 'ticket_sla'").first(), null);

    await app.mf.dispose();
    app = await start({ persist, migrationsDir: newMigrationsDir });
    assert.deepEqual({
      users: await app.db.prepare('SELECT count(*) AS n FROM users').first('n'),
      tickets: await app.db.prepare('SELECT count(*) AS n FROM tickets').first('n'),
      articles: await app.db.prepare('SELECT count(*) AS n FROM articles').first('n'),
    }, before);
    assert.ok(await app.db.prepare('SELECT version FROM local_migrations WHERE version = ?').bind('0007_ticket_sla.sql').first());
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM ticket_sla').first('n'), before.tickets);
    assert.equal(await app.db.prepare('PRAGMA quick_check').first('quick_check'), 'ok');
  } finally {
    await app?.mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('migration SQL and its ledger row commit or roll back together', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-migration-atomic-'));
  const migrationsDir = await isolatedMigrations(dir);
  const app = await start({ persist: join(dir, 'db'), migrationsDir });
  try {
    assert.equal(await applyMigration(
      app.db,
      '__test_commit__',
      'CREATE TABLE __test_commit (id INTEGER PRIMARY KEY); INSERT INTO __test_commit VALUES (1);',
      'commit test',
    ), true);
    assert.ok(await app.db.prepare('SELECT version FROM local_migrations WHERE version = ?').bind('__test_commit__').first());

    await assert.rejects(
      applyMigration(
        app.db,
        '__test_rollback__',
        'CREATE TABLE __test_half (id INTEGER PRIMARY KEY);\n' +
          'INSERT INTO __test_half VALUES (1);\n' +
          'INSERT INTO __test_missing VALUES (1);',
        'rollback test',
      ),
      /no such table/i,
    );
    assert.equal(await app.db.prepare("SELECT name FROM sqlite_master WHERE name = '__test_half'").first(), null);
    assert.equal(await app.db.prepare('SELECT version FROM local_migrations WHERE version = ?').bind('__test_rollback__').first(), null);

    await assert.rejects(
      applyMigration(
        app.db,
        '__test_incomplete__',
        'CREATE TABLE __test_incomplete (id INTEGER PRIMARY KEY);\nINSERT INTO __test_incomplete VALUES (1)',
        'incomplete test',
      ),
      /incomplete SQL statement/,
    );
    assert.equal(await app.db.prepare("SELECT name FROM sqlite_master WHERE name = '__test_incomplete'").first(), null);
    assert.equal(await app.db.prepare('SELECT version FROM local_migrations WHERE version = ?').bind('__test_incomplete__').first(), null);

    // An already-applied version is skipped even if its original file changed.
    assert.equal(await applyMigration(app.db, '__test_commit__', 'not valid SQL;', 'changed file'), false);
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM __test_commit').first('n'), 1);
  } finally {
    await app.mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
