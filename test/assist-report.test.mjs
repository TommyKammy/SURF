// Use the actual intake, outcome, reopen and reporting routes in one
// disposable Worker. No provider bindings, persistent data or live delivery.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fixture } from '../local/assist-fixture.mjs';
import { start } from '../local/runtime.mjs';

const [article] = fixture.articles;
const currentTitle = 'TypeScript 初回ビルドの TS2307 を解決する';
const { title, description, category } = fixture;
const sample = { title, description, category, impact: 1, urgency: 1 };
const cookies = {};
const endpoint = 'reports/assist';
let app, articleId, desk, transferred, reopened;

function call(user, path, body, method = body ? 'POST' : 'GET', key = crypto.randomUUID()) {
  const { origin } = app.url;
  return fetch(origin + '/api/v1/' + path, {
    headers: { origin, cookie: cookies[user] ?? '', 'content-type': 'application/json', 'idempotency-key': key },
    body: JSON.stringify(body), method,
  });
}

async function ok(...args) {
  const result = await call(...args);
  const data = await result.json();
  assert.ok(result.ok, args[1] + ' HTTP ' + result.status + ' ' + JSON.stringify(data));
  return data;
}

const report = (query = '', user = 'admin') => ok(user, endpoint + query);

async function publish(version, title) {
  const body = { category: 'IT', visibility: 'company', publication: 'publish', title, body: article.body };
  if (version === 1) articleId = (await ok('admin', 'articles', body)).targetId;
  else await ok('admin', 'articles/' + articleId, { ...body, version: version - 1 }, 'PATCH');
  await ok('admin', 'assist/auto-reply', {
    version: (await ok('admin', 'assist/auto-reply')).version, provider: 'local', articles: [{ id: articleId, version, keyword: 'TypeScript' }],
  }, 'PUT');
}

async function answer(kind, outcome) {
  const { targetId: id } = await ok('requester', 'tickets', { ...sample, kind, autoReply: 'local' });
  const path = 'tickets/' + id;
  for (let i = 0; i < 120; i++) {
    const { ticket } = await ok('requester', path);
    if (ticket.assist_followup?.canRespond) {
      if (!outcome) return ticket;
      const input = { version: ticket.version, replyId: ticket.assist_followup.replyId, outcome };
      const key = crypto.randomUUID();
      const submit = () => ok('requester', path + '/assist/outcome', input, 'POST', key);
      const result = await submit();
      assert.equal((await submit()).replay, true);
      return result.ticket;
    }
    await wait(25);
  }
  assert.fail('Automatic reply was not published: ' + id);
}

async function resolveByStaff(ticket) {
  const path = 'tickets/' + ticket.id;
  await ok('agent', path, {
    version: ticket.version, status: 'resolved', category, impact: 1, urgency: 1,
    groupId: 'helpdesk', assigneeId: null, tags: '',
  }, 'PATCH');
  return (await ok('requester', path)).ticket;
}

before(async () => {
  app = await start();
  for (const persona of ['requester', 'admin', 'agent', 'platform-agent']) {
    const login = await call(persona, 'local/login', { persona });
    assert.equal(login.status, 200);
    cookies[persona] = login.headers.get('set-cookie').split(';')[0];
  }
  await publish(1, article.title);
  desk = await answer('incident', 'unresolved');
  await ok('admin', 'assist/escalation', {
    version: 1, followUp: true, provider: 'local', routes: [{ groupId: 'platform', keywords: ['TypeScript'] }],
  }, 'PUT');
  transferred = await answer('incident', 'unresolved');
  await answer('request', 'resolved');
  reopened = await answer('request', 'resolved');
  // The final status alone cannot prove a lasting resolution. Neither the
  // second reopen nor the repeated outcome POST may create another case.
  for (let i = 0; i < 2; i++) {
    const { ticket } = await ok('requester', 'tickets/' + reopened.id + '/resolution', {
      action: 'reopen', version: reopened.version,
    });
    reopened = await resolveByStaff(ticket);
  }

  await publish(2, currentTitle);
  await answer('request', 'resolved');
  await resolveByStaff(await answer('incident', null));
  // The same text in an ordinary reply is not an automatic answer.
  const { targetId: manual } = await ok('requester', 'tickets', sample);
  await ok('agent', 'tickets/' + manual + '/replies', { visibility: 'public', body: article.body });
  // A direct intake transfer without a published reply also stays outside
  // the report, even when the requester opted in to both workflows.
  const { targetId: direct } = await ok('requester', 'tickets', {
    ...sample, title: 'TypeScript の TS2307 が解決しない', autoReply: 'local',
    description: '公開記事の手順を試しましたが同じエラーが続きます。担当者に調査をお願いします。',
  });
  for (let i = 0; i < 120; i++) {
    const { ticket, replies } = await ok('requester', 'tickets/' + direct);
    if (ticket.group_id === 'platform') {
      assert.equal(replies.length, 0);
      return;
    }
    await wait(25);
  }
  assert.fail('Expected an intake transfer without a reply');
});
after(async () => app?.mf.dispose());

function check(actual, expected) {
  for (const [key, value] of Object.entries(expected)) assert.equal(actual[key], value, key);
}

test('only automatic replies form the cohort, with explicit outcomes and distinct reopens', async () => {
  const data = await report();
  assert.equal(Date.parse(data.filters.to) - Date.parse(data.filters.from), 29 * 86400000);
  check(data.total, {
    replies: 6, confirmed: 3, reopened: 1, selfResolved: 2, unconfirmed: 1,
    humanRequested: 2, helpdesk: 1, transferred: 1,
    selfResolutionRate: 33.3, handoffRate: 33.3, transferRate: 16.7, reopenRate: 33.3,
  });
  assert.equal(data.review.length, 3);
  for (const [ticket, handling] of [[desk, 'helpdesk'], [transferred, 'transferred'], [reopened, 'reopened']]) {
    check(data.review.find(row => row.ticketId === ticket.id), { handling, kind: ticket.kind, number: ticket.number });
  }
  assert.ok(!JSON.stringify(data).includes(description));
  assert.ok(!JSON.stringify(data).includes('npm ci'));
});

test('article metrics retain the version cited at posting even after republication', async () => {
  const { articles } = await report();
  assert.equal(articles.length, 2);
  check(articles.find(a => a.version === 1), {
    articleId, current: false, title: article.title, replies: 4, confirmed: 2,
    selfResolved: 1, reopened: 1, humanRequested: 2, selfResolutionRate: 25, reopenRate: 50,
  });
  check(articles.find(a => a.version === 2), {
    articleId, current: true, title: currentTitle, replies: 2, confirmed: 1,
    selfResolved: 1, unconfirmed: 1, selfResolutionRate: 50, reopenRate: 0,
  });
});

test('requesters are denied and staff see only their current group and visible publication', async () => {
  assert.equal((await call('anonymous', endpoint)).status, 401);
  assert.equal((await call('requester', endpoint)).status, 403);
  const helpdesk = await report('', 'agent');
  check(helpdesk.total, { replies: 5, transferred: 0, helpdesk: 1 });
  assert.ok(!JSON.stringify(helpdesk).includes(transferred.id));
  check(helpdesk.articles.find(row => row.current), { title: currentTitle, articleId, version: 2 });
  const platform = await report('', 'platform-agent');
  check(platform.total, { replies: 1, transferred: 1, transferRate: 100, helpdesk: 0 });
  assert.deepEqual(platform.review.map(item => item.ticketId), [transferred.id]);
  check(platform.articles[0], { articleId: null, title: null });
  for (const hidden of [desk.id, reopened.id, article.title, articleId]) assert.ok(!JSON.stringify(platform).includes(hidden));
});

test('kind and provider filters constrain every breakdown and an empty denominator is never 0%', async () => {
  const incidents = await report('?kind=incident&provider=local');
  check(incidents.total, { replies: 3, humanRequested: 2, handoffRate: 66.7, confirmed: 0, reopenRate: null });
  assert.equal(incidents.review.length, 2);
  assert.ok(incidents.review.every(item => item.kind === 'incident'));
  const requests = await report('?kind=request');
  check(requests.total, { replies: 3, confirmed: 3, selfResolutionRate: 66.7, transferRate: 0 });
  assert.equal(requests.articles.reduce((n, article) => n + article.replies, 0), 3);
  assert.deepEqual(requests.review.map(item => item.ticketId), [reopened.id]);
  const empty = await report('?provider=opencode-go');
  check(empty.total, { replies: 0, selfResolutionRate: null, handoffRate: null, transferRate: null, reopenRate: null });
  assert.deepEqual(empty.articles, []);
  assert.deepEqual(empty.review, []);
});

test('invalid date ranges and unsupported filters cannot silently broaden the report', async () => {
  for (const query of ['from=2023-02-29', 'to=2025-01-02T00:00:00Z', 'from=2025-01-02&to=2025-01-01',
    'from=2024-01-01&to=2025-01-01', 'provider=anything', 'kind=ticket', 'kind=request&kind=incident',
    'page=0', 'page=1.5', 'page=1000001', 'unrecognized=yes']) {
    assert.equal((await call('admin', endpoint + '?' + query)).status, 400, query);
  }
  assert.equal((await report('?from=2024-01-01&to=2024-12-31')).total.replies, 0);
});

// Fixed instants avoid testing the machine's timezone or changing immutable
// history. This is a recorded synthetic job, not a call to an external API.
async function historicalReply() {
  const id = crypto.randomUUID();
  const run = crypto.randomUUID();
  const reply = crypto.randomUUID();
  const outcome = crypto.randomUUID();
  const created = '2022-12-31T14:59:59.999Z';
  const posted = '2022-12-31T15:00:00.000Z';   // Jan 1 00:00 JST
  const resolved = '2023-01-02T14:59:59.999Z'; // Jan 2 23:59:59.999 JST
  const again = '2023-01-02T15:00:00.000Z';    // Jan 3 00:00 JST
  const sql = (text, ...args) => app.db.prepare(text).bind(...args);
  const event = (eventId, action, at) => sql(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,'requester',?,?,?,'fixture','{}',?,?)`, eventId, eventId, action, id, eventId, at);
  await app.db.batch([
    event(run, 'ticket.create', created),
    sql(`INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,group_id,created_at,updated_at)
      VALUES (?,'requester',?,?,'other',1,1,'helpdesk',?,?)`, id, title, description, created, created),
    sql(`INSERT INTO ticket_assist_runs(id,ticket_id,ticket_version,provider,model,consent,state,created_at)
      VALUES (?,?,1,'local','local','[]','ready',?)`, run, id, created),
    sql(`INSERT INTO assist_reply_policies(version,provider,articles,created_at)
      VALUES (4,'openai',?,?)`, JSON.stringify([{ id: articleId, version: 1, keyword: 'TypeScript' }]), created),
    sql(`INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state,finished_at,article_id,article_version,reply_id)
      VALUES (?,?,4,'openai','answered',?,?,1,?)`, id, run, posted, articleId, reply),
    sql(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at,article_id,article_version)
      VALUES (?,?,'surf-assist','public',?,?,?,1)`, reply, id, article.body, posted, articleId),
    event(outcome, 'ticket.assist.outcome', resolved),
    sql(`INSERT INTO assist_reply_outcomes(ticket_id,reply_id,event_id,outcome,handling,responded_at)
      VALUES (?,?,?,'resolved','resolved',?)`, id, reply, outcome, resolved),
    sql("UPDATE tickets SET status='resolved',resolved_at=?,updated_at=?,version=3 WHERE id=?", resolved, resolved, id),
    sql("UPDATE tickets SET status='open',resolved_at=NULL,updated_at=?,version=4 WHERE id=?", again, id),
  ]);
  return { id, posted, resolved };
}

test('JST reply dates, end-of-day outcomes and auditor bounds never expose a later event', async () => {
  const ticket = await historicalReply();
  const start = '?from=2023-01-01&to=2023-01-0';
  assert.equal((await report('?from=2022-12-31&to=2022-12-31')).total.replies, 0);
  check((await report(start + '1')).total, { replies: 1, confirmed: 0, unconfirmed: 1, reopenRate: null });
  check((await report(start + '2')).total, { replies: 1, selfResolved: 1, reopened: 0, reopenRate: 0 });
  const later = await report(start + '3&provider=openai');
  check(later.total, { replies: 1, selfResolved: 0, reopened: 1, reopenRate: 100 });
  assert.equal(later.review[0].ticketId, ticket.id);
  assert.equal((await report(start + '3&provider=local')).total.replies, 0);
  assert.equal((await report('?from=2023-01-02&to=2023-01-03')).total.replies, 0);

  await ok('admin', 'governance/auditors', {
    userId: 'agent', logFrom: ticket.posted, logTo: ticket.resolved, reason: '一次対応の集計範囲を検証',
  });
  const limited = await report(start + '3', 'agent');
  check(limited.filters, { bounded: true, startsAt: ticket.posted, asOf: ticket.resolved });
  check(limited.total, { replies: 1, selfResolved: 1, reopened: 0, reopenRate: 0 });
  assert.deepEqual(limited.review, []);
  assert.equal((await report('', 'agent')).total.replies, 0);
  await ok('admin', 'governance/auditors/agent/revoke', { reason: '集計試験終了' });
  assert.equal((await report(start + '3', 'agent')).total.reopened, 1);
});

test('paging limits article rows, preserves totals, and shows only the latest eight distinct cases', async () => {
  const latest = [];
  for (let version = 3; version <= 13; version++) {
    await publish(version, currentTitle);
    latest.unshift((await answer('incident', 'unresolved')).id);
  }
  const first = await report();
  const second = await report('?page=2');
  const beyond = await report('?page=3');
  check(first, { page: 1, pageSize: 12, versions: 13, reviewLimit: 8 });
  check(first.total, { replies: 17, selfResolved: 2, transferred: 12, reopened: 1 });
  assert.deepEqual(first.review.map(row => row.ticketId), latest.slice(0, 8));
  // Most reopens + human requests first. Ties for the same article and
  // volume use the descending revision so rows cannot repeat across pages.
  assert.deepEqual(first.articles.map(row => row.version), [1, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  assert.deepEqual(second.articles.map(row => row.version), [2]);
  assert.deepEqual(beyond.articles, []);
  for (const page of [second, beyond]) {
    assert.deepEqual(page.total, first.total);
    assert.deepEqual(page.review, first.review);
  }
});
