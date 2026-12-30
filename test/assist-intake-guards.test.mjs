import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fixture } from '../local/assist-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { approveAssist } from '../local/assist-approval.mjs';

let app;
const cookies = {};
const article = fixture.articles[0];
const autoReply = 'assist/auto-reply';
const escalation = 'assist/escalation';
const incident = {
  kind: 'incident', category: 'other', impact: 1, urgency: 1,
  title: 'TypeScript の初回ビルドで TS2307', description: fixture.description,
};
const routeIncident = {
  kind: 'incident', category: 'other', impact: 1, urgency: 1,
  title: 'BuildRunner で処理が進まない', description: 'ジョブが待機したままです。調査してください。',
};

before(async () => {
  app = await start({
    assist: { enabled: true, openai: 'test-only-key', 'opencode-go': 'test-only-go-key' },
    outboundService: () => { throw new Error('No external request is allowed'); },
  });
  await app.db.batch([
    app.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(article.id),
    app.db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,author_id,created_at)
      VALUES (?,1,?,'IT/開発',?,'company','admin',?)`)
      .bind(article.id, article.title, article.body, new Date().toISOString()),
  ]);
  for (const persona of ['requester', 'agent', 'admin', 'platform-agent']) {
    const response = await api(persona, 'local/login', { persona });
    assert.equal(response.status, 200);
    cookies[persona] = response.headers.get('set-cookie').split(';')[0];
  }
  await ok('admin', autoReply, {
    version: 1, provider: 'local', articles: [{ id: article.id, version: 1, keyword: 'TypeScript' }],
  }, 'PUT');
  await ok('admin', escalation, {
    version: 1, provider: 'local', routes: [{ groupId: 'platform', keywords: ['BuildRunner'] }],
  }, 'PUT');
});

after(async () => { await app?.mf.dispose(); });

function api(who, path, body, method = body ? 'POST' : 'GET', key = crypto.randomUUID()) {
  const origin = app.url.origin;
  return fetch(origin + '/api/v1/' + path, {
    method, body: JSON.stringify(body),
    headers: {
      origin, cookie: cookies[who] ?? '', 'content-type': 'application/json', 'idempotency-key': key,
    },
  });
}

async function ok(...args) {
  const response = await api(...args);
  const data = await response.json();
  assert.ok(response.ok, args[1] + ' ' + response.status + ' ' + JSON.stringify(data));
  return data;
}

const one = (sql, ...args) => app.db.prepare(sql).bind(...args).first();
const sqlText = value => "'" + String(value).replaceAll("'", "''") + "'";

async function settle(id) {
  for (let i = 0; i < 300; i++) {
    const row = await one(`SELECT s.state,
        j.state AS reply_state,j.outcome AS reply_outcome,
        r.state AS routing_state,r.outcome AS routing_outcome,
        (SELECT count(*) FROM replies WHERE ticket_id=s.ticket_id AND author_id='surf-assist') sent,
        (SELECT count(*) FROM assist_escalations WHERE ticket_id=s.ticket_id) moved
      FROM ticket_assist_runs s
      LEFT JOIN assist_reply_jobs j ON j.run_id=s.id
      LEFT JOIN assist_routing_jobs r ON r.run_id=s.id
      WHERE s.ticket_id=? ORDER BY s.rowid DESC LIMIT 1`, id);
    if (row && row.state !== 'pending'
      && !['pending', 'running'].includes(row.reply_state)
      && !['pending', 'running'].includes(row.routing_state)) return row;
    await wait(20);
  }
  assert.fail('assist intake did not settle for ' + id);
}

async function baseline(body) {
  const id = (await ok('requester', 'tickets', body)).targetId;
  return { id, row: await settle(id) };
}

const triggerName = marker => 'test_ready_' + marker.replaceAll(/[^a-zA-Z0-9]/g, '_');

async function guarded(marker, changes, body, during = async () => {}) {
  const trigger = triggerName(marker);
  await app.db.prepare(`CREATE TRIGGER ${trigger}
    AFTER UPDATE OF state ON ticket_assist_runs
    WHEN NEW.state='ready' AND EXISTS (SELECT 1 FROM tickets
      WHERE id=NEW.ticket_id AND title LIKE ${sqlText(marker + '%')})
    BEGIN ${changes} END`).run();
  try {
    const id = (await ok('requester', 'tickets', { ...body, title: marker + ' ' + body.title })).targetId;
    const row = await settle(id);
    await during();
    return { id, row };
  } finally {
    await app.db.prepare(`DROP TRIGGER ${trigger}`).run();
  }
}

async function snapshot(ticketId) {
  return JSON.stringify(await app.db.batch([
    app.db.prepare('SELECT * FROM tickets WHERE id=?').bind(ticketId),
    app.db.prepare('SELECT * FROM assist_reply_jobs WHERE ticket_id=?').bind(ticketId),
    app.db.prepare('SELECT * FROM assist_routing_jobs WHERE ticket_id=?').bind(ticketId),
    app.db.prepare('SELECT * FROM replies WHERE ticket_id=? ORDER BY id').bind(ticketId),
    app.db.prepare('SELECT count(*) n FROM operations'),
  ]));
}

test('changes committed after local decisions prevent automatic replies without blocking local intake', async () => {
  const reply = { ...incident, autoReply: 'local' };
  const plain = await baseline(reply);
  assert.deepEqual([plain.row.sent, plain.row.moved], [1, 0]);
  const routing = await baseline(routeIncident);
  assert.deepEqual([routing.row.sent, routing.row.moved], [0, 1]);

  const replyChanges = [
    ['public reply', `INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      VALUES(lower(hex(randomblob(16))),NEW.ticket_id,'agent','public','staff reply',strftime('%Y-%m-%dT%H:%M:%fZ','now'));`],
    ['assignment', `UPDATE tickets SET assignee_id='agent' WHERE id=NEW.ticket_id;`],
    ['policy save', `INSERT INTO assist_reply_policies(version,provider,articles,created_at)
      SELECT (SELECT max(version)+1 FROM assist_reply_policies),
        (SELECT provider FROM assist_reply_policies ORDER BY version DESC LIMIT 1),
        (SELECT articles FROM assist_reply_policies ORDER BY version DESC LIMIT 1),
        strftime('%Y-%m-%dT%H:%M:%fZ','now');`],
    ['emergency stop', `INSERT INTO assist_modes(version,mode,scopes,created_at)
      VALUES((SELECT max(version)+1 FROM assist_modes),'paused',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'));`],
  ];
  for (const [name, change] of replyChanges) {
    if (name === 'emergency stop') {
      // Restore after the guarded ticket settles so later cases start in normal mode.
      const marker = 'emergency-stop';
      const trigger = triggerName(marker);
      await app.db.prepare(`CREATE TRIGGER ${trigger}
        AFTER UPDATE OF state ON ticket_assist_runs
        WHEN NEW.state='ready' AND EXISTS (SELECT 1 FROM tickets
          WHERE id=NEW.ticket_id AND title LIKE ${sqlText(marker + '%')})
        BEGIN ${change} END`).run();
      try {
        const id = (await ok('requester', 'tickets', { ...reply, title: marker + ' ' + reply.title })).targetId;
        const row = await settle(id);
        assert.deepEqual([row.sent, row.moved, row.reply_state], [0, 0, 'kept'], name);
        await app.db.prepare(`INSERT INTO assist_modes(version,mode,scopes,created_at)
          VALUES((SELECT max(version)+1 FROM assist_modes),'normal',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).run();
      } finally {
        await app.db.prepare(`DROP TRIGGER ${trigger}`).run();
      }
      continue;
    }
    const marker = 'reply-' + name.replaceAll(' ', '-');
    const changed = await guarded(marker, change, reply);
    assert.deepEqual([changed.row.sent, changed.row.moved], [0, 0], name);
    assert.equal(changed.row.reply_state, 'kept', name);
    assert.equal((await one(`SELECT count(*) n FROM replies WHERE ticket_id=? AND visibility='public'
      AND author_id<>'surf-assist'`, changed.id)).n, name === 'public reply' ? 1 : 0, name);
  }

  // A publication revision before posting invalidates the old approved article.
  const revision = `INSERT INTO article_versions(article_id,version,title,category,body,visibility,author_id,created_at)
      SELECT article_id,(SELECT max(version)+1 FROM article_versions WHERE article_id=${sqlText(article.id)}),
        title,category,body,visibility,author_id,strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM article_versions WHERE article_id=${sqlText(article.id)} ORDER BY version DESC LIMIT 1;
    UPDATE articles SET current_version=current_version+1,published_version=published_version+1
      WHERE id=${sqlText(article.id)};`;
  const revised = await guarded('reply-article-revision', revision, reply);
  assert.deepEqual([revised.row.sent, revised.row.moved, revised.row.reply_state], [0, 0, 'kept']);
  await app.db.prepare('UPDATE articles SET current_version=1,published_version=1 WHERE id=?')
    .bind(article.id).run();
  const contentChange = `UPDATE article_versions SET body=body||char(10)||'合成の変更'
      WHERE article_id=${sqlText(article.id)} AND version=1;`;
  const changed = await guarded('reply-article-content', contentChange, reply);
  assert.deepEqual([changed.row.sent, changed.row.moved, changed.row.reply_state], [0, 0, 'kept']);
  await app.db.prepare(`UPDATE article_versions SET body=? WHERE article_id=? AND version=1`)
    .bind(article.body, article.id).run();

  const routeChanges = [
    ['public reply', replyChanges[0][1]],
    ['assignment', replyChanges[1][1]],
    ['routing save', `INSERT INTO assist_routing_policies(version,provider,routes,created_at)
      SELECT (SELECT max(version)+1 FROM assist_routing_policies),
        (SELECT provider FROM assist_routing_policies ORDER BY version DESC LIMIT 1),
        (SELECT routes FROM assist_routing_policies ORDER BY version DESC LIMIT 1),
        strftime('%Y-%m-%dT%H:%M:%fZ','now');`],
    ['emergency stop', replyChanges[3][1]],
  ];
  for (const [name, change] of routeChanges) {
    const marker = 'route-' + name.replaceAll(' ', '-');
    const trigger = triggerName(marker);
    await app.db.prepare(`CREATE TRIGGER ${trigger}
      AFTER UPDATE OF state ON ticket_assist_runs
      WHEN NEW.state='ready' AND EXISTS (SELECT 1 FROM tickets
        WHERE id=NEW.ticket_id AND title LIKE ${sqlText(marker + '%')})
      BEGIN ${change} END`).run();
    try {
      const id = (await ok('requester', 'tickets', { ...routeIncident, title: marker + ' ' + routeIncident.title })).targetId;
      const row = await settle(id);
      assert.deepEqual([row.sent, row.moved, row.routing_state], [0, 0, 'kept'], name);
      if (name === 'emergency stop') {
        await app.db.prepare(`INSERT INTO assist_modes(version,mode,scopes,created_at)
          VALUES((SELECT max(version)+1 FROM assist_modes),'normal',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).run();
      }
    } finally {
      await app.db.prepare(`DROP TRIGGER ${trigger}`).run();
    }
  }

  const now = () => new Date().toISOString();
  async function addLimited(includeAnswer, includeTransfer) {
    const replyVersion = (await one('SELECT max(version) v FROM assist_reply_policies')).v;
    const routingVersion = (await one('SELECT max(version) v FROM assist_routing_policies')).v;
    const scopes = [];
    if (includeAnswer) scopes.push({
      id: crypto.randomUUID(), category: 'other', kind: 'incident', action: 'answer',
      target: article.id, revision: 1, policy: replyVersion,
    });
    if (includeTransfer) scopes.push({
      id: crypto.randomUUID(), category: 'other', kind: 'incident', action: 'transfer',
      target: 'platform', policy: routingVersion,
    });
    const version = (await one('SELECT max(version) v FROM assist_modes')).v + 1;
    await app.db.prepare(`INSERT INTO assist_modes(version,mode,scopes,created_at) VALUES (?,?,?,?)`)
      .bind(version, scopes.length ? 'normal' : 'shadow', scopes.length ? JSON.stringify(scopes) : null, now())
      .run();
    return { version, scopes };
  }
  try {
    const limited = await addLimited(true, true);
    const replyOk = await settle((await ok('requester', 'tickets', {
      ...incident, title: 'limited-reply-ok ' + incident.title,
      autoReply: 'local', limitedVersion: limited.version,
    })).targetId);
    assert.deepEqual([replyOk.sent, replyOk.moved, replyOk.reply_state], [1, 0, 'answered']);
    const routeOk = await settle((await ok('requester', 'tickets', {
      ...routeIncident, title: 'limited-route-ok ' + routeIncident.title,
      autoReply: 'local', limitedVersion: limited.version,
    })).targetId);
    assert.deepEqual([routeOk.sent, routeOk.moved, routeOk.routing_state], [0, 1, 'transferred']);

    const replyMarker = 'limited-reply-revoke';
    const replyTrigger = triggerName(replyMarker);
    await app.db.prepare(`CREATE TRIGGER ${replyTrigger}
      AFTER UPDATE OF state ON ticket_assist_runs
      WHEN NEW.state='ready' AND EXISTS (SELECT 1 FROM tickets
        WHERE id=NEW.ticket_id AND title LIKE ${sqlText(replyMarker + '%')})
      BEGIN INSERT INTO assist_modes(version,mode,scopes,created_at)
        VALUES((SELECT max(version)+1 FROM assist_modes),'normal',${sqlText(JSON.stringify(limited.scopes.slice(1)))},
          strftime('%Y-%m-%dT%H:%M:%fZ','now')); END`).run();
    try {
      const id = (await ok('requester', 'tickets', {
        ...incident, title: replyMarker + ' ' + incident.title,
        autoReply: 'local', limitedVersion: limited.version,
      })).targetId;
      const row = await settle(id);
      assert.deepEqual([row.sent, row.moved, row.reply_state], [0, 0, 'kept']);
    } finally {
      await app.db.prepare(`DROP TRIGGER ${replyTrigger}`).run();
    }

    const routeLimited = await addLimited(true, true);
    const routeMarker = 'limited-route-revoke';
    const routeTrigger = triggerName(routeMarker);
    await app.db.prepare(`CREATE TRIGGER ${routeTrigger}
      AFTER UPDATE OF state ON ticket_assist_runs
      WHEN NEW.state='ready' AND EXISTS (SELECT 1 FROM tickets
        WHERE id=NEW.ticket_id AND title LIKE ${sqlText(routeMarker + '%')})
      BEGIN INSERT INTO assist_modes(version,mode,scopes,created_at)
        VALUES((SELECT max(version)+1 FROM assist_modes),'normal',${sqlText(JSON.stringify(routeLimited.scopes.slice(0, 1)))},
          strftime('%Y-%m-%dT%H:%M:%fZ','now')); END`).run();
    try {
      const id = (await ok('requester', 'tickets', {
        ...routeIncident, title: routeMarker + ' ' + routeIncident.title,
        autoReply: 'local', limitedVersion: routeLimited.version,
      })).targetId;
      const row = await settle(id);
      assert.deepEqual([row.sent, row.moved, row.routing_state], [0, 0, 'kept']);
    } finally {
      await app.db.prepare(`DROP TRIGGER ${routeTrigger}`).run();
    }
  } finally {
    await app.db.prepare(`INSERT INTO assist_modes(version,mode,scopes,created_at)
      VALUES((SELECT max(version)+1 FROM assist_modes),'normal',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).run();
  }
});

test('a staff reply while dialogue checking completes prevents the automatic reply', async () => {
  const create = async marker => (await ok('requester', 'tickets', {
    title: marker + ' 作業中にエラーが出ます', description: '初回の作業で先に進めません。',
    kind: 'incident', category: 'other', impact: 1, urgency: 1, autoReply: 'local', dialogue: true,
  })).targetId;
  const readyQuestion = async id => {
    for (let i = 0; i < 200; i++) {
      const view = await ok('requester', 'tickets/' + id);
      if (view.ticket.assist_dialog?.state === 'asking') return view;
      await wait(20);
    }
    assert.fail('dialogue did not ask');
  };
  const answer = (id, step, value) => ok('requester', 'tickets/' + id + '/assist/dialog', {
    version: 1, step, action: 'answer', answer: value,
  });
  const baselineId = await create('dialogue-baseline');
  await readyQuestion(baselineId);
  const first = await answer(baselineId, 1, 'TypeScript');
  assert.equal(first.ticket.assist_dialog.question, 'symptom');
  const baseline = await answer(baselineId, 2, 'TS2307');
  assert.equal(baseline.replies.length, 1);

  const marker = 'dialogue-staff-reply';
  const id = await create(marker);
  await readyQuestion(id);
  assert.equal((await answer(id, 1, 'TypeScript')).ticket.assist_dialog.question, 'symptom');
  await app.db.prepare(`CREATE TRIGGER test_dialog_staff_reply
    AFTER UPDATE OF state ON assist_dialogs
    WHEN NEW.state='checking' AND EXISTS (SELECT 1 FROM tickets
      WHERE id=NEW.ticket_id AND title LIKE ${sqlText(marker + '%')})
    BEGIN INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      VALUES(lower(hex(randomblob(16))),NEW.ticket_id,'agent','public','staff reply during dialogue',
        strftime('%Y-%m-%dT%H:%M:%fZ','now')); END`).run();
  try {
    const result = await answer(id, 2, 'TS2307');
    assert.equal(result.replies.filter(reply => reply.author === 'SURF Assist').length, 0);
    assert.equal(result.replies.filter(reply => reply.visibility === 'public' && reply.author !== 'SURF Assist').length, 1);
    assert.equal((await one("SELECT count(*) n FROM replies WHERE ticket_id=? AND author_id='surf-assist'", id)).n, 0);
    assert.equal((await one('SELECT state FROM assist_reply_jobs WHERE ticket_id=?', id)).state, 'kept');
  } finally {
    await app.db.prepare('DROP TRIGGER test_dialog_staff_reply').run();
  }
});
