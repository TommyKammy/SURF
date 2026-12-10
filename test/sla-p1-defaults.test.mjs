import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { splitSqlStatements } from '../local/sql-statements.mjs';

const migrations = new URL('../migrations/', import.meta.url);
const p1Migration = '0026_sla_p1_defaults.sql';
const oldTicket = '90000000-0000-4000-8000-000000000001';
const newTicket = '90000000-0000-4000-8000-000000000002';

async function applyFile(db, file) {
  const sql = await readFile(new URL(file, migrations), 'utf8');
  for (const part of splitSqlStatements(sql, file)) db.exec(part);
}

async function existingDatabase() {
  const db = new DatabaseSync(':memory:');
  for (const file of (await readdir(migrations)).filter((file) => /^\d+_.+\.sql$/.test(file)).sort()) {
    if (file >= p1Migration) break;
    await applyFile(db, file);
  }
  db.exec(`INSERT INTO users (id,issuer,subject,name,role,department) VALUES
    ('requester','urn:surf:local','requester','佐藤 美咲','requester','総務'),
    ('admin','urn:surf:local','admin','高橋 蓮','admin','IT');`);
  return db;
}

function insertP1Ticket(db, id, title) {
  db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, 'requester', title, 'P1 default regression fixture.', 'other', 3, 3, 'open',
    'helpdesk', null, '', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', null, 'incident',
  );
}

function snapshot(db, ticketId) {
  return { ...db.prepare(`SELECT priority,policy_revision,first_response_minutes,resolution_minutes
    FROM ticket_sla WHERE ticket_id = ?`).get(ticketId) };
}

function policies(db) {
  return db.prepare(`SELECT priority,first_response_minutes,resolution_minutes,
    policy_revision,active FROM sla_policies ORDER BY priority`).all().map((row) => ({ ...row }));
}

test('upgrades the untouched default P1 while preserving existing ticket snapshots', async () => {
  const db = await existingDatabase();
  try {
    insertP1Ticket(db, oldTicket, 'Migration 前の P1');
    const oldSnapshot = snapshot(db, oldTicket);
    assert.deepEqual(oldSnapshot, {
      priority: 1, policy_revision: 1, first_response_minutes: 15, resolution_minutes: 60,
    });

    await applyFile(db, p1Migration);

    assert.deepEqual(policies(db), [
      { priority: 1, first_response_minutes: 120, resolution_minutes: 1440, policy_revision: 2, active: 1 },
      { priority: 2, first_response_minutes: 30, resolution_minutes: 240, policy_revision: 1, active: 1 },
      { priority: 3, first_response_minutes: 60, resolution_minutes: 480, policy_revision: 1, active: 1 },
      { priority: 4, first_response_minutes: 120, resolution_minutes: 960, policy_revision: 1, active: 1 },
    ]);
    assert.deepEqual(snapshot(db, oldTicket), oldSnapshot,
      'an existing ticket keeps its original SLA snapshot');

    insertP1Ticket(db, newTicket, 'Migration 後の P1');
    assert.deepEqual(snapshot(db, newTicket), {
      priority: 1, policy_revision: 2, first_response_minutes: 120, resolution_minutes: 1440,
    });

    const beforeReapply = policies(db);
    await applyFile(db, p1Migration);
    assert.deepEqual(policies(db), beforeReapply, 'reapplying the migration is a no-op');
    assert.deepEqual(snapshot(db, oldTicket), oldSnapshot);
  } finally {
    db.close();
  }
});

test('leaves a custom P1 unchanged, including its revision and existing snapshots', async () => {
  const db = await existingDatabase();
  try {
    db.exec(`UPDATE sla_policies
      SET first_response_minutes = 45,resolution_minutes = 300,policy_revision = 4,
        updated_at = '2026-12-05T00:00:00.000Z',updated_by = 'admin'
      WHERE priority = 1`);
    insertP1Ticket(db, oldTicket, 'カスタム P1 の既存チケット');
    const customPolicies = policies(db);
    const oldSnapshot = snapshot(db, oldTicket);

    await applyFile(db, p1Migration);

    assert.deepEqual(policies(db), customPolicies);
    assert.deepEqual(snapshot(db, oldTicket), oldSnapshot);

    insertP1Ticket(db, newTicket, 'カスタム P1 の新規チケット');
    assert.deepEqual(snapshot(db, newTicket), {
      priority: 1, policy_revision: 4, first_response_minutes: 45, resolution_minutes: 300,
    });
  } finally {
    db.close();
  }
});

test('does not mistake a revised P1 for the original default when values match 0007', async () => {
  const db = await existingDatabase();
  try {
    db.exec(`UPDATE sla_policies
      SET policy_revision = 3,updated_at = '2026-12-05T00:00:00.000Z',updated_by = 'admin'
      WHERE priority = 1`);
    const before = policies(db);

    await applyFile(db, p1Migration);

    assert.deepEqual(policies(db), before);
  } finally {
    db.close();
  }
});
