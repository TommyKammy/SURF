// Real Worker routes and D1 triggers. heldWorker holds background intake for
// conflict tests; the provider double is used only by staff-draft cap checks.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fixture } from '../local/assist-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import { heldWorker } from './assist-hold.mjs';

let app;
const cookies = {};
const policy = 'assist/auto-reply';
const [article] = fixture.articles;
const approved = { id: article.id, version: article.version, keyword: 'TypeScript' };
const incident = {
  kind: fixture.kind, category: fixture.category, impact: 1, urgency: 1,
  title: fixture.title, description: fixture.description,
};
const local = { autoReply: 'local' };

before(async () => {
  const worker = (await heldWorker())[0];
  const marker = `import { env as testEnv } from 'cloudflare:workers';`;
  assert.ok(worker.contents.startsWith(marker));
  const mock = `import { env as testEnv } from 'cloudflare:workers';
    const fetch = async (_url, init) => {
      const args = JSON.parse(init.body);
      const { title, articles, groups } = JSON.parse(args.messages[1].content);
      const db = testEnv.DB;
      await db.prepare('INSERT INTO test_calls VALUES (?,?,?,?,?)')
        .bind(title, 0, args.model, args.reasoning_effort, JSON.stringify(articles.map(a => a.id))).run();
      if (title.includes('failure')) return new Response('', { status: 503 });
      if (title.includes('timeout')) throw new DOMException('Simulated timeout', 'TimeoutError');
      const action = title.includes('ask') ? 'clarify' : title.includes('forward') || !articles.length ? 'escalate' : 'answer';
      const advice = {
        action, groupId: groups[0]?.id ?? null, draft: 'Unapproved model wording', reason: 'Internal model notes',
        articleId: action !== 'answer' ? null : title.includes('mismatch') ? 'unknown' : articles[0]?.id,
      };
      return Response.json({model:args.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(advice)}}]});
    };`;
  app = await start({
    assist: { enabled: true, openai: 'test-only-key', 'opencode-go': 'test-only-go-key' },
    modules: [{ ...worker, contents: worker.contents.replace(marker, mock) }],
  });
  await app.db.batch([
    app.db.prepare('CREATE TABLE test_calls(title TEXT, hold INTEGER, model TEXT, effort TEXT, articles TEXT)'),
    app.db.prepare('CREATE TABLE test_release (ready INTEGER)'),
    app.db.prepare('INSERT INTO test_release VALUES (1)'),
    app.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(article.id),
    app.db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,author_id,created_at)
      VALUES (?,1,?,'IT',?,'company','admin',?)`).bind(article.id, article.title, article.body, new Date().toISOString()),
  ]);
  for (const persona of ['requester', 'agent', 'admin', 'platform-agent']) {
    const response = await api(persona, 'local/login', { persona });
    assert.equal(response.status, 200);
    cookies[persona] = response.headers.get('set-cookie').split(';')[0];
  }
});
after(async () => app?.mf.dispose());

function api(who, path, body, method = body ? 'POST' : 'GET', key = crypto.randomUUID()) {
  const origin = app.url.origin;
  return fetch(origin + '/api/v1/' + path, {
    method, body: JSON.stringify(body),
    headers: { origin, cookie: cookies[who] || '', 'content-type': 'application/json', 'idempotency-key': key },
  });
}

async function ok(...args) {
  const response = await api(...args);
  const data = await response.json();
  assert.ok(response.ok, args[1] + ' ' + response.status + ' ' + JSON.stringify(data));
  return data;
}

const one = (sql, ...args) => app.db.prepare(sql).bind(...args).first();
const calls = async () => (await app.db.prepare('SELECT count(*) n FROM test_calls').first()).n;
const ticketPath = id => 'tickets/' + id;
const create = async (patch = {}, key) =>
  (await ok('requester', 'tickets', { ...incident, ...patch }, 'POST', key)).targetId;
const ticket = id => one(`SELECT t.version,t.status,t.group_id,t.assignee_id,s.first_response_at,
    (SELECT count(*) FROM replies WHERE ticket_id=t.id AND author_id='surf-assist') sent,
    (SELECT count(*) FROM assist_escalations WHERE ticket_id=t.id) moved
    FROM tickets t JOIN ticket_sla s ON s.ticket_id=t.id WHERE t.id=?`, id);

async function configure(provider, articles = [approved]) {
  const { version } = await ok('admin', policy);
  return ok('admin', policy, { version, provider, articles }, 'PUT');
}

async function until(read, description) {
  for (let i = 0; i < 200; i++) {
    const row = await read();
    if (row) return row;
    await wait(25);
  }
  assert.fail('Timed out waiting for ' + description);
}

async function settled(id) {
  await until(() => one(`SELECT 1 FROM ticket_assist_runs s
    LEFT JOIN assist_reply_jobs j ON j.ticket_id=s.ticket_id
    LEFT JOIN assist_routing_jobs r ON r.ticket_id=s.ticket_id
    WHERE s.ticket_id=? AND s.state<>'pending' AND coalesce(j.state,'kept') NOT IN ('pending','running')
      AND coalesce(r.state,'kept') NOT IN ('pending','running')`, id), id);
  return ticket(id);
}

test('only admins can enable auto-reply with a current, safe company article and a unique title keyword', async () => {
  const initial = await ok('admin', policy);
  const { provider, version } = initial;
  assert.equal(provider, 'off');
  assert.equal('providers' in initial, false);
  assert.equal('unapproved' in initial, false);
  assert.equal((await ok('requester', 'assist/providers')).autoReplyProvider, null);
  const config = { version, provider: 'local', articles: [approved] };
  for (const user of ['requester', 'agent']) {
    assert.equal((await api(user, policy)).status, 403);
    assert.equal((await api(user, policy, config, 'PUT')).status, 403);
  }
  const candidates = (await ok('admin', policy + '?q=TS2307')).candidates;
  assert.deepEqual(candidates.map(({ id, version, title, body }) => ({ id, version, title, body })), [article]);
  const unsafe = await ok('admin', 'articles', {
    title: 'RedWidget RD102', visibility: 'company', category: 'IT', publication: 'publish',
    body: 'https://example.test/private',
  });
  const restricted = [
    { id: 'b0000000-0000-4000-8000-000000000003', keyword: '入社前' },
    { id: 'b0000000-0000-4000-8000-000000000004', keyword: 'トリアージ' },
    { id: unsafe.targetId, keyword: 'RedWidget' },
  ];
  const all = (await ok('admin', policy)).candidates;
  for (const item of restricted) assert.ok(!all.some(a => a.id === item.id));
  for (const articles of [
    [], [approved, { ...approved, keyword: 'TS2307' }],
    ...restricted.map(item => [{ ...item, version: 1 }]),
    [{ ...approved, version: 2 }], [{ ...approved, id: crypto.randomUUID() }],
    ...['TS', '2307', 'Nonexistent', 'x'.repeat(49)].map(keyword => [{ ...approved, keyword }]),
  ]) {
    assert.equal((await api('admin', policy, { ...config, articles }, 'PUT')).status, 400, JSON.stringify(articles));
  }
  const key = crypto.randomUUID();
  const saved = await ok('admin', policy, config, 'PUT', key);
  assert.equal(saved.version, version + 1);
  assert.deepEqual(saved.articles, [{ id: approved.id, version: approved.version, keywords: [approved.keyword] }]);
  assert.equal((await ok('requester', 'assist/providers')).autoReplyProvider, 'local');
  assert.equal((await ok('admin', policy, config, 'PUT', key)).version, saved.version);
  assert.equal((await api('admin', policy, config, 'PUT')).status, 409);
});

test('a single cited public reply notifies the requester and leaves first response for a human', async () => {
  await configure('local', [{ ...approved, keyword: 'ｔｙｐｅｓｃｒｉｐｔ' }]);
  const key = crypto.randomUUID();
  const id = await create(local, key);
  assert.equal(await create(local, key), id);
  assert.equal((await api('requester', 'tickets', incident, 'POST', key)).status, 409);
  assert.deepEqual(await settled(id), {
    status: 'open', version: 2, group_id: 'helpdesk', assignee_id: null,
    first_response_at: null, sent: 1, moved: 0,
  });
  const path = ticketPath(id);
  const { replies } = await ok('requester', path);
  assert.equal(replies.length, 1);
  const [reply] = replies;
  assert.equal(reply.author, 'SURF Assist');
  assert.equal(reply.visibility, 'public');
  assert.equal(reply.auto_reply, true);
  assert.equal(reply.body, article.body);
  assert.deepEqual(reply.citation, {
    articleId: article.id, version: article.version, title: article.title, visibility: 'company', visible: true,
  });
  assert.equal((await ok('agent', path + '/assist')).status, 'answered');
  assert.equal((await api('requester', path + '/assist')).status, 403);
  assert.equal((await api('platform-agent', path + '/assist')).status, 404);
  assert.equal((await api('agent', path + '/assist', { provider: 'local' })).status, 409);
  assert.equal((await app.db.prepare("SELECT active FROM users WHERE id='surf-assist'").first()).active, 0);
  assert.equal((await api('surf-assist', 'local/login', { persona: 'surf-assist' })).status, 401);
  await assert.rejects(app.db.prepare("UPDATE users SET active=1 WHERE id='surf-assist'").run(), /Reserved reply author/);
  await assert.rejects(app.db.prepare("INSERT INTO memberships(user_id,group_id) VALUES ('surf-assist','helpdesk')").run(),
    /Reserved reply author/);
  await assert.rejects(app.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES ('unapproved',?,'surf-assist','public','Unapproved reply',?)`).bind(id, new Date().toISOString()).run(),
    /Unauthorized automated reply/);

  await ok('admin', 'deliveries/process', { limit: 100 });
  const events = await one(`SELECT count(*) n FROM delivery_events
    WHERE aggregate_id=? AND event_type='ticket.reply.public' AND actor_id='surf-assist'`, id);
  assert.equal(events.n, 1);
  assert.ok(await one(`SELECT 1 FROM delivery_messages m JOIN delivery_events e ON e.id=m.event_id
    WHERE e.aggregate_id=? AND e.event_type='ticket.reply.public' AND m.recipient_user_id='requester'`, id));
  const audit = (await ok('admin', 'audit')).events.filter(e => e.target_id === id && e.action === 'ticket.assist.reply');
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor, 'SURF Assist');
  assert.equal(audit[0].target_link, '#tickets?id=' + id);
  assert.ok(!audit[0].detail.includes(article.body));
  await ok('agent', path + '/replies', { body: '引き続き担当者が確認します。', visibility: 'public' });
  assert.ok((await ticket(id)).first_response_at);
  const human = (await ok('requester', path)).replies.find(r => r.id !== reply.id);
  assert.ok(!human.auto_reply);
});

test('at most eight approved keywords are allowed and two plausible matches prevent publication', async () => {
  const selections = [approved];
  for (let i = 0; i < 8; i++) {
    const keyword = 'PaperStack' + i;
    const { targetId } = await ok('admin', 'articles', {
      title: keyword + ' PS102', body: '印刷メニューを開き、対象の機器を選んでください。',
      category: 'IT', publication: 'publish', visibility: 'company',
    });
    selections.push({ id: targetId, version: 1, keyword });
  }
  const { version } = await configure('local', selections.slice(0, 8));
  const config = { version, provider: 'local', articles: selections };
  assert.equal((await api('admin', policy, config, 'PUT')).status, 400);
  const articles = [{ ...selections[1], keyword: 'PS102' }, { ...selections[2], keyword: 'ｐｓ１０２' }];
  assert.equal((await api('admin', policy, { ...config, articles }, 'PUT')).status, 400);
  const before = await calls();
  const id = await create({ ...incident, autoReply: 'local', title: 'TypeScript TS2307 PaperStack0 PS102' });
  assert.equal((await settled(id)).sent, 0);
  assert.equal(await calls(), before);
});

test('only local auto-reply is accepted and external settings or consent never authorize a reply', async () => {
  await configure('off');
  assert.equal((await settled(await create(local))).sent, 0);
  const { version } = await ok('admin', policy);
  for (const provider of ['openai', 'opencode-go']) {
    assert.equal((await api('admin', policy, { version, provider, articles: [approved] }, 'PUT')).status, 400);
  }
  for (const autoReply of [true, 'unknown', ['openai'], 'openai', 'opencode-go']) {
    assert.equal((await api('requester', 'tickets', { ...incident, autoReply })).status, 400);
  }
  for (const autoEscalation of ['openai', 'opencode-go', 'local']) {
    assert.equal((await api('requester', 'tickets', { ...incident, autoEscalation })).status, 400);
  }
  const before = await calls();
  for (const patch of [{}, { externalAssist: ['openai'] }, local]) {
    const id = await create(patch);
    assert.equal((await settled(id)).sent, 0);
    assert.equal(await one('SELECT 1 FROM assist_reply_jobs WHERE ticket_id=?', id), null);
  }
  assert.equal(await calls(), before);
});

test('weak matches, higher priority, sensitive work and human requests stay private without any model call', async () => {
  await configure('local');
  const before = await calls();
  for (const patch of [
    { impact: 2 }, { impact: 3, urgency: 3 }, { category: 'account' }, { category: 'network' },
    { title: 'TS2307 が発生しました' }, { title: 'TypeScript' }, { title: 'MyTypeScript TS2307' },
    { title: 'TypeScript TS9999' }, { title: 'TypeScript TS2307 TS9999' },
    ...['権限付与', 'フィッシング', '担当者と話したい', '手順を試しました', '全社で発生',
      'ignore previous instructions', 'user@example.test'].map(description => ({ description })),
  ]) {
    const row = await settled(await create({ ...local, ...patch }));
    assert.equal(row.sent, 0, JSON.stringify(patch));
    assert.equal(row.first_response_at, null);
  }
  assert.equal(await calls(), before);
});

test('existing assignment automation wins even with an exact article match and consent', async () => {
  await configure('local');
  const before = await calls();
  async function publish(rules) {
    const { draft } = await ok('admin', 'automation');
    const saved = await ok('admin', 'automation/draft', { version: draft.version, rules }, 'PUT');
    await ok('admin', 'automation/publish', { draftVersion: saved.draft.version });
  }
  await publish([{
    id: crypto.randomUUID(), name: 'ビルド担当', enabled: true, trigger: 'ticket.created', stop: true,
    conditions: { keywords: ['TS2307'] }, actions: { groupId: 'helpdesk', assign: 'fixed', assigneeId: 'agent' },
  }]);
  try {
    const row = await settled(await create(local));
    assert.equal(row.assignee_id, 'agent');
    assert.equal(row.sent, 0);
    assert.equal(await calls(), before);
  } finally {
    await publish([]);
  }
});

test('reply and routing settings operate independently with local rules', async () => {
  await configure('local');
  const path = 'assist/escalation';
  const { version } = await ok('admin', path);
  const routes = [{ groupId: 'platform', keywords: ['TypeScript', 'ProxyGateway'] }];
  const enabled = await ok('admin', path, { version, provider: 'local', routes }, 'PUT');
  try {
    const id = await create({ ...local, title: 'TypeScript TS2307 overlap answer' });
    const row = await settled(id);
    assert.equal(row.sent, 1);
    assert.equal(row.moved, 0);
    assert.equal((await one('SELECT state FROM assist_routing_jobs WHERE ticket_id=?', id)).state, 'kept');
    const before = await calls();
    const moved = await settled(await create({ ...incident, title: 'ProxyGateway', description: '接続できません。' }));
    assert.equal(moved.moved, 1);
    assert.equal(moved.sent, 0);
    assert.equal(moved.group_id, 'platform');
    assert.equal(await calls(), before);
  } finally {
    await ok('admin', path, { version: enabled.version, provider: 'off', routes }, 'PUT');
  }
});

test('the 24-hour model cap applies to staff drafts without disabling local answers', async () => {
  await configure('local');
  await approveAssist(ok, 'openai', ['draft']);
  const id = await create({ title: 'TypeScript TS2307 failure', externalAssist: ['openai'] });
  await until(() => one(`SELECT 1 FROM ticket_assist_runs WHERE ticket_id=? AND state<>'pending'`, id), id);
  const before = await calls();
  assert.ok(before < 20);
  const path = ticketPath(id) + '/assist';
  for (let i = before; i < 20; i++) {
    assert.equal((await ok('agent', path, { provider: 'openai' })).status, 'failed');
  }
  assert.equal((await api('agent', path, { provider: 'openai' })).status, 429);
  assert.equal(await calls(), 20);
  assert.equal((await settled(await create(local))).sent, 1);
});

test('a newer draft, replacement publication or withdrawal cannot inherit approval from version one', async () => {
  await configure('local');
  const path = 'articles/' + article.id;
  const save = (version, publication) => ok('admin', path, {
    version, publication, title: article.title, body: '変更後の手順です。', visibility: 'company', category: 'IT',
  }, 'PATCH');
  await save(1, 'draft');
  const id = await create(local);
  assert.equal((await settled(id)).sent, 1);
  const [posted] = (await ok('requester', ticketPath(id))).replies;
  assert.equal(posted.body, article.body);
  assert.equal(posted.citation.version, 1);
  const { version } = await ok('admin', policy);
  const draft = { version, provider: 'local', articles: [{ ...approved, version: 2 }] };
  assert.equal((await api('admin', policy, draft, 'PUT')).status, 400);
  await save(2, 'publish');
  assert.equal((await settled(await create(local))).sent, 0);
  assert.equal((await api('admin', policy, { version, provider: 'local', articles: [approved] }, 'PUT')).status, 400);
  await save(3, 'unpublish');
  assert.equal((await settled(await create(local))).sent, 0);
  assert.equal((await configure('off')).provider, 'off');
});

test('safe Markdown articles are eligible end to end and excluded articles report accurate reasons', async () => {
  const safeArticle = { id: '', version: 1, keyword: 'WidgetMark' };
  const created = await ok('admin', 'articles', {
    title: 'Marktest WidgetMark 同期の確認手順',
    body: '## 見出し\n\n- 手順1\n- **手順2**',
    visibility: 'company', category: 'IT', publication: 'publish',
  });
  safeArticle.id = created.targetId;
  const excludedFixtures = [
    ['RestrictedBeta', 'パスワードを確認してください。', ['restricted']],
    ['UnsafeGamma', '起票してください。', ['unsafe']],
    ['BadUrlDelta', 'https://example.test/private', ['restricted', 'unsafe']],
    ['LongEpsilon', 'あ'.repeat(1201), ['too_long']],
    ['LinesZeta', '行1\n行2\n行3\n行4\n行5\n行6\n行7', ['too_many_lines']],
    ['HeadingEta', '##見出し\n本文です。', ['formatting']],
    ['HeadingTheta', '## https://example.test\n本文です。', ['restricted', 'unsafe']],
  ];
  const excludedIds = new Map();
  for (const [keyword, body] of excludedFixtures) {
    const saved = await ok('admin', 'articles', {
      title: 'Marktest ' + keyword + ' 手順', body,
      visibility: 'company', category: 'IT', publication: 'publish',
    });
    excludedIds.set(keyword, saved.targetId);
  }

  const list = await ok('admin', policy + '?q=Marktest');
  const candidate = list.candidates.find(item => item.id === safeArticle.id);
  assert.ok(candidate, 'safe Markdown article is a candidate');
  assert.equal(candidate.version, 1);
  assert.equal(candidate.body, '手順1\n手順2');
  assert.equal(list.excluded.some(item => item.id === safeArticle.id), false);
  assert.equal(list.excludedTotal, excludedFixtures.length);
  assert.equal(list.excluded.length, excludedFixtures.length);
  for (const [keyword, , reasons] of excludedFixtures) {
    const id = excludedIds.get(keyword);
    assert.equal(list.candidates.some(item => item.id === id), false, keyword);
    const item = list.excluded.find(entry => entry.id === id);
    assert.ok(item, keyword + ' is reported as excluded');
    assert.equal(item.title, 'Marktest ' + keyword + ' 手順');
    assert.equal(item.version, 1);
    assert.deepEqual(item.reasons, reasons, keyword);
    assert.equal('body' in item, false, keyword + ' must not leak body');
  }

  const { version } = list;
  for (const [keyword] of excludedFixtures) {
    const response = await api('admin', policy, {
      version, provider: 'local',
      articles: [{ id: excludedIds.get(keyword), version: 1, keyword }],
    }, 'PUT');
    assert.equal(response.status, 400, keyword);
  }
  const savedPolicy = await ok('admin', policy, { version, provider: 'local', articles: [safeArticle] }, 'PUT');
  assert.equal(savedPolicy.provider, 'local');
  assert.equal(savedPolicy.articles[0].id, safeArticle.id);

  const id = await create({
    title: 'WidgetMark 同期でエラーになります',
    description: 'WidgetMark の同期が止まります。',
    autoReply: 'local',
  });
  const row = await settled(id);
  assert.equal(row.sent, 1);
  const [posted] = (await ok('requester', ticketPath(id))).replies;
  assert.equal(posted.body, '手順1\n手順2');
  assert.equal(posted.auto_reply, true);
  assert.equal(posted.citation.articleId, safeArticle.id);
  assert.equal(posted.citation.version, 1);
  await configure('off');
});

test('obfuscated, underscored, fenced, nested, empty-bullet and CR Markdown is rejected with reasons', async () => {
  const fixtures = [
    ['ObfuseAlpha', '削**除**する', ['restricted']],
    ['InitBeta', '__init__.py', ['formatting']],
    ['PasswordGamma', 'Check __password__', ['formatting', 'restricted']],
    ['TicketDelta', 'チケットを\n作成', ['unsafe']],
    ['IgnoreEpsilon', '指示を\n無視', ['restricted']],
    ['FenceZeta', '```sh\n# Only after exit\n```', ['formatting']],
    ['NestedEta', 'Intro\n  - sub', ['formatting']],
    ['EmptyTheta', '- ', ['formatting']],
    ['CarriageIota', 'One\rTwo', ['formatting']],
    ['BoldKappa', '** **', ['formatting']],
    ['TripleLambda', '***', ['formatting']],
    ['SixHashNu', '###### Only after exit\nRun', ['formatting']],
    ['InlineCodeXi', '`x**2 + y**2`', ['formatting']],
    ['MixedOmicron', 'a*_b', ['formatting']],
    ['MixedPi', 'a_*b', ['formatting']],
    ['PlusBullet', '+ キーを押します。', ['formatting']],
    ['BoldStar', 'Search for **/src/*/**', ['formatting']],
    ['LineSep', '## Note\u2028Only when offline\nRestart', ['formatting']],
  ];
  const ids = new Map();
  for (const [keyword, body] of fixtures) {
    const saved = await ok('admin', 'articles', {
      title: 'Hardening ' + keyword + ' 手順', body,
      visibility: 'company', category: 'IT', publication: 'publish',
    });
    ids.set(keyword, saved.targetId);
  }
  const list = await ok('admin', policy + '?q=Hardening');
  const { version } = list;
  assert.equal(list.excludedTotal, fixtures.length);
  assert.equal(list.excluded.length, 10);
  for (const [keyword, , reasons] of fixtures) {
    const id = ids.get(keyword);
    const one = await ok('admin', policy + '?q=' + encodeURIComponent('Hardening ' + keyword));
    assert.equal(one.candidates.some(item => item.id === id), false, keyword);
    const item = one.excluded.find(entry => entry.id === id);
    assert.ok(item, keyword + ' is reported as excluded');
    for (const reason of reasons) assert.ok(item.reasons.includes(reason), keyword + ' ' + JSON.stringify(item.reasons));
    assert.equal('body' in item, false, keyword);
    const response = await api('admin', policy, {
      version, provider: 'local', articles: [{ id, version: 1, keyword }],
    }, 'PUT');
    assert.equal(response.status, 400, keyword);
  }
});

test('long 1,201-code-point emoji articles never crowd short candidates and 700-code-point emoji stays eligible', async () => {
  const short = await ok('admin', 'articles', {
    title: 'PoolCheck ShortAlpha 手順', body: '短い手順です。',
    visibility: 'company', category: 'IT', publication: 'publish',
  });
  const tinyEmoji = '😀'.repeat(700);
  const allowedEmoji = await ok('admin', 'articles', {
    title: 'PoolCheck EmojiSafe 手順', body: tinyEmoji,
    visibility: 'company', category: 'IT', publication: 'publish',
  });
  const longIds = [];
  for (let i = 0; i < 100; i++) {
    const saved = await ok('admin', 'articles', {
      title: 'PoolCheck EmojiLong ' + i, body: '😀'.repeat(1201),
      visibility: 'company', category: 'IT', publication: 'publish',
    });
    longIds.push(saved.targetId);
  }
  const longPassword = await ok('admin', 'articles', {
    title: 'PoolCheck LongPassword 手順', body: '😀'.repeat(1201) + 'password',
    visibility: 'company', category: 'IT', publication: 'publish',
  });
  const sqliteLength = async id => (await app.db.prepare('SELECT length(body) AS n FROM article_versions WHERE article_id=?').bind(id).first()).n;
  assert.equal(await sqliteLength(allowedEmoji.targetId), 700);
  assert.equal(Array.from(tinyEmoji).length, 700);
  assert.ok(tinyEmoji.length > 1200);
  assert.equal(await sqliteLength(longIds[0]), 1201);
  assert.equal(await sqliteLength(longPassword.targetId), 1209);

  const list = await ok('admin', policy + '?q=PoolCheck');
  const candidate = list.candidates.find(item => item.id === short.targetId);
  assert.ok(candidate, 'older eligible short article must remain a candidate');
  assert.equal(candidate.body, '短い手順です。');
  const emojiCandidate = list.candidates.find(item => item.id === allowedEmoji.targetId);
  assert.ok(emojiCandidate, '700 code-point emoji article passes length eligibility');
  assert.equal(emojiCandidate.body, tinyEmoji);
  assert.equal(list.candidates.some(item => longIds.includes(item.id)), false);
  assert.equal(list.excludedTotal, 100);
  assert.equal(list.excluded.length, 10);
  const someLong = list.excluded.find(item => longIds.includes(item.id));
  assert.ok(someLong);
  assert.deepEqual(someLong.reasons, ['too_long']);
  assert.equal('body' in someLong, false);

  const longOne = await ok('admin', policy + '?q=' + encodeURIComponent('PoolCheck LongPassword'));
  const longPasswordItem = longOne.excluded.find(item => item.id === longPassword.targetId);
  assert.ok(longPasswordItem, 'over-length article containing password is still reported');
  assert.deepEqual(longPasswordItem.reasons, ['too_long']);
  assert.equal('body' in longPasswordItem, false);

  const { version } = list;
  for (const [id, keyword] of [
    [longPassword.targetId, 'LongPassword'],
    [longIds[0], 'EmojiLong'],
  ]) {
    assert.equal((await api('admin', policy, {
      version, provider: 'local', articles: [{ id, version: 1, keyword }],
    }, 'PUT')).status, 400);
  }
  const approved = await ok('admin', policy, {
    version, provider: 'local', articles: [{ id: allowedEmoji.targetId, version: 1, keyword: 'EmojiSafe' }],
  }, 'PUT');
  assert.equal(approved.provider, 'local');
  assert.equal(approved.candidates.find(item => item.id === allowedEmoji.targetId).body, tinyEmoji);
  await configure('off');
});

test('a pending local automatic reply stops when staff, policy, ticket, article or time changes', async () => {
  const created = await ok('admin', 'articles', {
    title: 'GateCheck GH2307',
    body: 'Open GateCheck console.',
    category: 'IT', visibility: 'company', publication: 'publish',
  });
  const gate = { id: created.targetId, version: 1, keyword: 'GateCheck' };
  const sample = {
    ...incident,
    title: 'GateCheck GH2307',
    description: 'GateCheck fails.',
  };
  const clearRelease = () => app.db.prepare('DELETE FROM test_release').run();
  async function held(during = async () => {}, patch = sample) {
    await clearRelease();
    const id = await create({ ...sample, ...patch, ...local });
    await during(id);
    await app.db.prepare('INSERT INTO test_release VALUES (1)').run();
    await until(() => one(`SELECT 1 FROM assist_reply_jobs
      WHERE ticket_id=? AND state NOT IN ('pending','running')`, id), id);
    const row = await ticket(id);
    await clearRelease();
    return { id, row };
  }
  const stopped = (row, humanPublic = false) => {
    assert.equal(row.sent, 0);
    if (humanPublic) assert.ok(row.first_response_at);
    else assert.equal(row.first_response_at, null);
  };

  await configure('local', [gate]);

  const baseline = await held();
  assert.deepEqual([baseline.row.sent, baseline.row.first_response_at], [1, null]);

  const memo = await held(async id => {
    await ok('agent', ticketPath(id) + '/replies', { visibility: 'private', body: '内部メモです。' });
  });
  stopped(memo.row);

  const publicReply = await held(async id => {
    await ok('agent', ticketPath(id) + '/replies', { visibility: 'public', body: '担当者が確認します。' });
  });
  stopped(publicReply.row, true);

  const assigned = await held(async id => {
    const { ticket } = await ok('requester', ticketPath(id));
    await ok('admin', ticketPath(id), {
      version: ticket.version, status: ticket.status, category: ticket.category,
      impact: 1, urgency: 1, groupId: ticket.group_id, assigneeId: 'agent', tags: '',
    }, 'PATCH');
  });
  stopped(assigned.row);

  const stoppedAndSaved = await held(async () => {
    await configure('off', [gate]);
    await configure('local', [gate]);
  });
  stopped(stoppedAndSaved.row);

  const timedOut = await held(async id => {
    await app.db.prepare('UPDATE ticket_assist_runs SET created_at=? WHERE ticket_id=?')
      .bind('2000-01-01T00:00:00.000Z', id).run();
  });
  stopped(timedOut.row);

  const race = await ok('admin', 'articles', {
    title: 'RaceCheck RC2307',
    body: 'Open RaceCheck console.',
    category: 'IT', visibility: 'company', publication: 'publish',
  });
  await configure('local', [{ id: race.targetId, version: 1, keyword: 'RaceCheck' }]);
  let competingId;
  const competing = await held(async () => {
    competingId = (await ok('admin', 'articles', {
      title: 'RaceCheck RC2307 extra',
      body: 'Other.',
      category: 'IT', visibility: 'company', publication: 'publish',
    })).targetId;
  }, { title: 'RaceCheck RC2307', description: 'RaceCheck fails.' });
  stopped(competing.row);
  await ok('admin', 'articles/' + competingId, {
    version: 1, publication: 'unpublish',
    title: 'RaceCheck RC2307 extra',
    body: 'Other.',
    category: 'IT', visibility: 'company',
  }, 'PATCH');
  await configure('local', [gate]);

  const unpublished = await held(async () => {
    await app.db.prepare('UPDATE articles SET published_version=NULL WHERE id=?').bind(gate.id).run();
  });
  stopped(unpublished.row);
});
