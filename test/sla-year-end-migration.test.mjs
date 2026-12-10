import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { splitSqlStatements } from '../local/sql-statements.mjs';

const migrations = new URL('../migrations/', import.meta.url);
const yearEndMigration = '0027_sla_calendar_year_end.sql';

async function applyFile(db, file) {
  const sql = await readFile(new URL(file, migrations), 'utf8');
  for (const part of splitSqlStatements(sql, file)) db.exec(part);
}

test('adds year-end closure to existing calendar revisions with the legacy default', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    for (const file of (await readdir(migrations)).filter((file) => /^\d+_.+\.sql$/.test(file)).sort()) {
      if (file >= yearEndMigration) break;
      await applyFile(db, file);
    }
    db.exec(`INSERT INTO sla_calendar_revisions
      (revision,business_days,start_time,end_time,holidays,alert_lead_minutes,
       escalation_after_minutes,escalation_group_id,created_at,created_by)
      VALUES (2,'[1,2,3,4,5]','09:00','17:30','["2026-12-29"]',30,0,NULL,
        '2026-12-09T00:00:00.000Z',NULL)`);

    await applyFile(db, yearEndMigration);

    const legacy = db.prepare(`SELECT revision,business_days,holidays,year_end_closure
      FROM sla_calendar_revisions WHERE revision = 2`).get();
    assert.deepEqual({ ...legacy }, {
      revision: 2,
      business_days: '[1,2,3,4,5]',
      holidays: '["2026-12-29"]',
      year_end_closure: 0,
    });
    const column = db.prepare('PRAGMA table_info(sla_calendar_revisions)').all()
      .find((entry) => entry.name === 'year_end_closure');
    assert.equal(column.notnull, 1);
    assert.equal(column.dflt_value, '0');

    db.exec(`INSERT INTO sla_calendar_revisions
      (revision,business_days,start_time,end_time,holidays,year_end_closure,alert_lead_minutes,
       escalation_after_minutes,escalation_group_id,created_at,created_by)
      VALUES (3,'[1,2,3,4,5]','09:00','17:30','[]',1,30,0,NULL,
        '2026-12-09T00:00:00.000Z',NULL)`);
    assert.equal(
      db.prepare('SELECT year_end_closure FROM sla_calendar_revisions WHERE revision = 3').get()
        .year_end_closure,
      1,
    );
    assert.throws(
      () => db.exec(`INSERT INTO sla_calendar_revisions
        (revision,business_days,start_time,end_time,holidays,year_end_closure,alert_lead_minutes,
         escalation_after_minutes,escalation_group_id,created_at,created_by)
        VALUES (4,'[1,2,3,4,5]','09:00','17:30','[]',2,30,0,NULL,
          '2026-12-09T00:00:00.000Z',NULL)`),
      /CHECK constraint failed/,
    );
  } finally {
    db.close();
  }
});
