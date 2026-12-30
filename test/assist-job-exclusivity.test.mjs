import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fixture } from '../local/assist-fixture.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { publish, toggle } from '../local/policy-auto-fixture.mjs';
import { start } from '../local/runtime.mjs';

const [article] = fixture.articles;
const baseIncident = {
  kind: fixture.kind, category: fixture.category, impact: 1, urgency: 1,
  title: fixture.title, description: fixture.description,
};
const sqlText = value => "'" + String(value).replaceAll("'", "''") + "'";

async function waitUntil(read, label) {
  for (let i = 0; i < 300; i++) {
    const value = await read();
    if (value) return value;
    await wait(20);
  }
  assert.fail('Timed out waiting for ' + label);
}

function triggerName(prefix, id) {
  return 'test_' + prefix + '_' + id.replaceAll(/[^a-zA-Z0-9]/g, '_');
}

test('retired external routing jobs do not block local replies while local actions stay exclusive', async t => {
  const app = await start();
  t.after(() => app.mf.dispose());
  const { api } = await client(app);
  const { targetId: articleId } = await api('admin', 'articles', {
    title: article.title, body: article.body, category: 'IT/開発',
    visibility: 'company', publication: 'publish',
  });
  const replyPolicy = await api('admin', 'assist/auto-reply', {
    version: 1, provider: 'local', articles: [{ id: articleId, version: 1, keyword: 'TypeScript' }],
  }, 'PUT');
  const now = new Date().toISOString();
  const routingBase = (await app.db.prepare('SELECT max(version) v FROM assist_routing_policies').first()).v;
  const localRouting = routingBase + 1;
  const externalRouting = routingBase + 2;
  const offRouting = routingBase + 3;
  const routes = JSON.stringify([{ groupId: 'platform', keywords: ['BuildRunner'] }]);
  await app.db.batch([
    app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(localRouting, 'local', routes, now),
    app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(externalRouting, 'openai', routes, now),
    app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(offRouting, 'off', routes, now),
  ]);
  const one = (sql, ...args) => app.db.prepare(sql).bind(...args).first();
  async function replyTicket(marker, triggerSql) {
    const trigger = triggerName('article', marker);
    if (triggerSql) {
      await app.db.prepare(`CREATE TRIGGER ${trigger} AFTER UPDATE OF state ON ticket_assist_runs
        WHEN NEW.state='ready' AND EXISTS (SELECT 1 FROM tickets
          WHERE id=NEW.ticket_id AND title LIKE ${sqlText(marker + '%')})
        BEGIN ${triggerSql} END`).run();
    }
    try {
      const { targetId: id } = await api('requester', 'tickets', {
        ...baseIncident, title: marker + ' ' + baseIncident.title, autoReply: 'local',
      });
      const job = await waitUntil(async () => {
        const row = await one('SELECT state,outcome FROM assist_reply_jobs WHERE ticket_id=?', id);
        return row && !['pending', 'running'].includes(row.state) ? row : null;
      }, 'reply job');
      const sent = (await one("SELECT count(*) n FROM replies WHERE ticket_id=? AND author_id='surf-assist'", id)).n;
      return { id, job, sent };
    } finally {
      if (triggerSql) await app.db.prepare(`DROP TRIGGER ${trigger}`).run();
    }
  }
  const baseline = await replyTicket('baseline');
  assert.equal(baseline.sent, 1, JSON.stringify(baseline.job));

  const routingJob = (version, consent, state, terminal = false) => `INSERT INTO assist_routing_jobs
    (ticket_id,run_id,policy_version,consent,state,outcome,finished_at)
    VALUES(NEW.ticket_id,NEW.id,${version},${consent},${sqlText(state)},
      ${terminal ? "'legacy'" : 'NULL'},${terminal ? "strftime('%Y-%m-%dT%H:%M:%fZ','now')" : 'NULL'});`;
  for (const [name, sql] of [
    ['external-policy-pending', routingJob(externalRouting, 'NULL', 'pending')],
    ['external-policy-running', routingJob(externalRouting, 'NULL', 'running')],
    ['external-policy-kept', routingJob(externalRouting, 'NULL', 'kept', true)],
    ['external-consent-kept', routingJob(localRouting, "'openai'", 'kept', true)],
  ]) {
    const result = await replyTicket(name, sql);
    assert.equal(result.sent, 1, name);
    assert.equal(result.job.state, 'answered', name);
  }
  for (const [name, sql] of [
    ['local-transferred', routingJob(localRouting, 'NULL', 'transferred', true)],
    ['local-running', routingJob(localRouting, 'NULL', 'running')],
  ]) {
    const result = await replyTicket(name, sql);
    assert.equal(result.sent, 0, name);
    assert.equal(result.job.state, 'kept', name);
  }

  // A recorded escalation blocks an otherwise eligible local reply.
  const escalationTrigger = triggerName('article', 'escalation');
  await app.db.prepare(`CREATE TRIGGER ${escalationTrigger} AFTER INSERT ON ticket_assist_runs
    WHEN EXISTS (SELECT 1 FROM tickets WHERE id=NEW.ticket_id AND title LIKE 'article-escalation%')
    BEGIN
      ${routingJob(localRouting, 'NULL', 'pending')}
      INSERT INTO assist_escalations(id,ticket_id,from_group_id,to_group_id,reason,created_at)
      VALUES('esc-'||NEW.ticket_id,NEW.ticket_id,'helpdesk','platform','recorded',
        strftime('%Y-%m-%dT%H:%M:%fZ','now'));
    END`).run();
  try {
    const { targetId: id } = await api('requester', 'tickets', {
      ...baseIncident, title: 'article-escalation ' + baseIncident.title, autoReply: 'local',
    });
    const job = await waitUntil(async () => {
      const row = await one('SELECT state FROM assist_reply_jobs WHERE ticket_id=?', id);
      return row && !['pending', 'running'].includes(row.state) ? row : null;
    }, 'blocked reply');
    assert.equal(job.state, 'kept');
    assert.equal((await one("SELECT count(*) n FROM replies WHERE ticket_id=? AND author_id='surf-assist'", id)).n, 0);
    assert.equal((await one('SELECT group_id FROM tickets WHERE id=?', id)).group_id, 'helpdesk');
  } finally {
    await app.db.prepare(`DROP TRIGGER ${escalationTrigger}`).run();
  }

});

test('policy replies ignore retired routing and reply jobs while local conflicts still block', async t => {
  const app = await start();
  t.after(() => app.mf.dispose());
  const { api } = await client(app);
  const policy = await publish(api);
  await toggle(api, policy);
  const now = new Date().toISOString();
  const replyBase = (await app.db.prepare('SELECT max(version) v FROM assist_reply_policies').first()).v;
  const localReply = replyBase + 1;
  const routingBase = (await app.db.prepare('SELECT max(version) v FROM assist_routing_policies').first()).v;
  const localRouting = routingBase + 1;
  const externalRouting = routingBase + 2;
  const offRouting = routingBase + 3;
  await app.db.batch([
    app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
      .bind(localReply, 'local', '[]', now),
    app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(localRouting, 'local', '[]', now),
    app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(externalRouting, 'openai', '[]', now),
    app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(offRouting, 'off', '[]', now),
  ]);
  const one = (sql, ...args) => app.db.prepare(sql).bind(...args).first();
  async function policyReply(changes) {
    const trigger = crypto.randomUUID().replaceAll('-', '_');
    await app.db.prepare(`CREATE TRIGGER test_policy_${trigger} AFTER INSERT ON ticket_assist_runs
      BEGIN ${changes} END`).run();
    try {
      const { targetId: id } = await api('requester', 'tickets', {
        title: 'ビデオカメラの返納場所', description: 'どこですか？', category: 'other',
        kind: 'request', impact: 1, urgency: 1, policyAutoReply: true,
      });
      const job = await waitUntil(async () => {
        const row = await one('SELECT state FROM policy_auto_jobs WHERE ticket_id=?', id);
        return row && row.state !== 'pending' ? row : null;
      }, 'policy job');
      const sent = (await one("SELECT count(*) n FROM replies WHERE ticket_id=? AND author_id='surf-assist'", id)).n;
      const moved = (await one('SELECT count(*) n FROM assist_escalations WHERE ticket_id=?', id)).n;
      return { id, job, sent, moved };
    } finally {
      await app.db.prepare(`DROP TRIGGER test_policy_${trigger}`).run();
    }
  }
  const routingJob = (version, state, terminal = false) => `INSERT INTO assist_routing_jobs
    (ticket_id,run_id,policy_version,consent,state,outcome,finished_at)
    VALUES(NEW.ticket_id,NEW.id,${version},NULL,${sqlText(state)},
      ${terminal ? "'legacy'" : 'NULL'},${terminal ? "strftime('%Y-%m-%dT%H:%M:%fZ','now')" : 'NULL'});`;
  for (const [name, sql] of [
    ['pending', routingJob(externalRouting, 'pending')],
    ['running', routingJob(externalRouting, 'running')],
    ['kept', routingJob(externalRouting, 'kept', true)],
  ]) {
    const result = await policyReply(sql);
    assert.deepEqual([result.sent, result.job.state], [1, 'answered'], name);
  }
  const localConflict = await policyReply(routingJob(localRouting, 'transferred', true));
  assert.equal(localConflict.sent, 0);
  assert.equal(localConflict.job.state, 'kept');

  const retiredReply = `INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state)
    VALUES(NEW.ticket_id,NEW.id,${localReply},'openai','pending');`;
  const externalReply = await policyReply(retiredReply);
  assert.deepEqual([externalReply.sent, externalReply.job.state], [1, 'answered']);
  const localReplyConflict = await policyReply(`INSERT INTO assist_reply_jobs
    (ticket_id,run_id,policy_version,provider,state)
    VALUES(NEW.ticket_id,NEW.id,${localReply},'local','pending');`);
  assert.deepEqual([localReplyConflict.sent, localReplyConflict.job.state], [0, 'kept']);

  const escalationConflict = await policyReply(`${routingJob(localRouting, 'pending')}
    INSERT INTO assist_escalations(id,ticket_id,from_group_id,to_group_id,reason,created_at)
    VALUES('esc-'||NEW.ticket_id,NEW.ticket_id,'helpdesk','platform','recorded',
      strftime('%Y-%m-%dT%H:%M:%fZ','now'));`);
  assert.deepEqual([escalationConflict.sent, escalationConflict.job.state], [0, 'kept']);
});
