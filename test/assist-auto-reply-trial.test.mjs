import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { client, settled } from '../local/assist-shadow-fixture.mjs';
import { publishPolicy } from '../local/assist-regulations-fixture.mjs';

async function setup(t) {
  let outbound = 0;
  let embeddings = 0;
  const app = await start({
    assist: { enabled: true, openai: 'test-only', 'opencode-go': 'test-only' },
    outboundService: () => { outbound += 1; return new Response(null, { status: 403 }); },
    embeddings: () => { embeddings += 1; return new Response(null, { status: 403 }); },
  });
  t.after(() => app.mf.dispose());
  const { api, request } = await client(app);
  return { app, api, request, db: app.db, calls: () => ({ outbound, embeddings }) };
}

async function publishArticle(api, fields = {}) {
  const { targetId } = await api('admin', 'articles', {
    title: 'TypeScript の初回ビルドで TS2307 が出る場合',
    body: 'プロジェクトのルートで npm ci を実行します。',
    category: 'IT/開発', visibility: 'company', publication: 'publish', ...fields,
  });
  return targetId;
}

async function configure(api, provider, articles) {
  const { version } = await api('admin', 'assist/auto-reply');
  return api('admin', 'assist/auto-reply', { version, provider, articles }, 'PUT');
}

const base = {
  kind: 'incident', category: 'other', priority: 4,
};
const payload = (articles, patch = {}) => ({
  title: 'TypeScript のビルドで TS2307 が発生します',
  description: 'サンプルの依存関係をまだ導入していません。手順を教えてください。',
  ...base, articles, ...patch,
});

test('trial API enforces admin authorization, company intake, input validation, old and stopped articles', async (t) => {
  const { app, api, request, db } = await setup(t);
  const articleId = await publishArticle(api);
  const article = { id: articleId, version: 1, keyword: 'TypeScript' };
  const config = await configure(api, 'local', [article]);
  assert.equal(config.provider, 'local');

  for (const who of ['requester', 'agent']) {
    assert.equal((await request(who, 'assist/auto-reply-trial', payload([article]), 'POST')).status, 403);
  }
  assert.equal((await request('admin', 'assist/auto-reply-trial', undefined, 'GET')).status, 404);
  const trial = await request('admin', 'assist/auto-reply-trial', payload([article]), 'POST');
  assert.equal(trial.status, 200, await trial.clone().text());
  const result = await trial.json();
  assert.equal(result.outcome, 'reply');
  assert.equal(result.reason, 'matched');
  assert.deepEqual(result.article, { id: articleId, version: 1, title: 'TypeScript の初回ビルドで TS2307 が出る場合' });
  assert.match(result.excerpt, /npm ci/);
  assert.equal('externalCheck' in result, false);
  assert.ok(Array.isArray(result.notes));
  assert.ok(result.notes.includes('consent_required'));
  assert.ok(result.notes.includes('department_scope'));

  const bad = [
    { ...payload([article]), title: 'x'.repeat(141) },
    { ...payload([article]), description: 'x'.repeat(8001) },
    { ...payload([article]), kind: 'unknown' },
    { ...payload([article]), category: 'unknown' },
    { ...payload([article]), priority: 0 },
    { ...payload([article]), priority: 5 },
    { ...payload([article]), priority: '4' },
    { ...payload([]), title: '   ' },
    { ...payload([article]), articles: Array.from({ length: 9 }, (_, i) => ({ id: articleId, version: 1, keyword: `Type${i}` })) },
    { ...payload([article, { ...article, keyword: 'Other' }]) },
    { ...payload([{ ...article, keyword: 'TS' }]) },
    { ...payload([{ ...article, keyword: '2307' }]) },
    { ...payload([{ ...article, keyword: 'x'.repeat(49) }]) },
    { ...payload([{ ...article, version: 2 }]) },
    { ...payload([{ ...article, keyword: 'Nonexistent' }]) },
  ];
  for (const body of bad) {
    const response = await request('admin', 'assist/auto-reply-trial', body, 'POST');
    assert.equal(response.status, 400, JSON.stringify(body));
  }

  // Department-only articles are not selectable company-wide trial articles.
  const dept = await publishArticle(api, { title: 'DeptTypeScript TS2307', body: '配布します。', visibility: 'department', department: '総務' });
  assert.equal((await request('admin', 'assist/auto-reply-trial',
    payload([{ id: dept, version: 1, keyword: 'DeptTypeScript' }]), 'POST')).status, 400);

  // A policy stop rejects the article before deciding.
  const stoppedId = await publishArticle(api, { title: 'StoppedTypeScript TS2307 手順', body: '手順です。' });
  await publishPolicy(api);
  const policyRow = await db.prepare('SELECT id FROM policy_versions LIMIT 1').first();
  await db.prepare(`INSERT INTO policy_reply_stops(article_id,version,policy_id,reason,stopped_at)
    VALUES (?,?,?,?,?)`).bind(stoppedId, 1, policyRow.id, 'removed', new Date().toISOString()).run();
  assert.equal((await request('admin', 'assist/auto-reply-trial',
    payload([{ id: stoppedId, version: 1, keyword: 'StoppedTypeScript' }]), 'POST')).status, 400);

  // Auditor grants forbid the endpoint.
  const grant = await api('admin', 'governance/auditors', { userId: 'admin', reason: '試行 API 監査' });
  assert.ok(grant);
  assert.equal((await request('admin', 'assist/auto-reply-trial', payload([article]), 'POST')).status, 403);

  // Company structured intake is a conflict (fresh database).
  const company = await start({ company: { id: 'alpha', mode: 'demo', intake: true } });
  try {
    const { api: companyApi, request: companyRequest } = await client(company);
    await companyApi('admin', 'articles', {
      title: 'TypeScript TS2307 手順', body: '手順です。', category: 'IT',
      visibility: 'company', publication: 'publish',
    });
    const response = await companyRequest('admin', 'assist/auto-reply-trial',
      payload([{ id: 'unknown', version: 1, keyword: 'TypeScript' }]), 'POST');
    assert.equal(response.status, 409);
  } finally {
    await company.mf.dispose();
  }
});

test('trial matches actual ticket reply outcomes and distinguishes stable reasons without writes or external calls', async (t) => {
  const { app, api, request, db, calls } = await setup(t);
  const mainId = await publishArticle(api);
  const main = { id: mainId, version: 1, keyword: 'TypeScript' };

  async function actual(input, articles) {
    await configure(api, 'local', articles);
    const { priority = 4, ...ticket } = input;
    const { targetId } = await api('requester', 'tickets', {
      ...ticket, kind: input.kind ?? 'incident', category: input.category ?? 'other',
      impact: priority === 1 ? 3 : priority === 2 ? 2 : 1,
      urgency: priority === 1 ? 3 : priority === 2 ? 2 : priority === 3 ? 2 : 1,
      autoReply: 'local',
    });
    const row = await settled(db, targetId);
    const detail = await api('requester', 'tickets/' + targetId);
    return { replied: detail.replies.some(reply => reply.author === 'SURF Assist'), row };
  }
  async function publishSet(ids) {
    await db.prepare('UPDATE articles SET published_version=NULL WHERE published_version IS NOT NULL').run();
    for (const id of ids) {
      await db.prepare('UPDATE articles SET published_version=current_version WHERE id=?').bind(id).run();
    }
  }
  async function compare(input, articles, expectedReason, keepIds = articles.map(item => item.id)) {
    await publishSet(keepIds);
    const before = await snapshot(db);
    const beforeCalls = calls();
    const trialResponse = await request('admin', 'assist/auto-reply-trial', {
      kind: 'incident', category: 'other', priority: 4, ...input, articles,
    }, 'POST');
    assert.equal(trialResponse.status, 200, await trialResponse.clone().text());
    const trial = await trialResponse.json();
    assert.equal(JSON.stringify(await snapshot(db)), JSON.stringify(before), 'trial must not write');
    assert.deepEqual(calls(), beforeCalls, 'trial must not call external services');
    const real = await actual(input, articles);
    assert.equal(trial.outcome === 'reply', real.replied, JSON.stringify({ input, trial, real }));
    if (expectedReason) assert.equal(trial.reason, expectedReason, JSON.stringify(input));
    else assert.equal(trial.reason, 'matched');
    return trial;
  }

  const matched = await compare({
    title: 'TypeScript のビルドで TS2307 が発生します',
    description: 'サンプルの依存関係をまだ導入していません。手順を教えてください。',
  }, [main]);
  assert.match(matched.excerpt, /npm ci/);

  await compare({ title: 'TypeScript TS2307', description: '手順を教えてください。', priority: 3 }, [main], 'priority_not_p4');
  await compare({ title: 'TypeScript TS2307', description: '手順を教えてください。', category: 'account' }, [main], 'account_category');
  await compare({ title: 'TypeScript TS2307 解決済です', description: '手順を教えてください。' }, [main], 'restricted_reply');
  await compare({ title: 'TypeScript TS2307 担当者と話したい', description: '手順を教えてください。' }, [main], 'protected_human');
  await compare({ title: 'TypeScript TS2307', description: '手順を教えてください。', category: 'network' }, [main], 'category_route');
  await compare({ title: 'TypeScript TS2307 担当者と話したい', description: '手順を教えてください。', category: 'network' }, [main], 'category_route');

  // Creation-time automation rule.
  const rules = await api('admin', 'automation');
  const published = await api('admin', 'automation/draft', {
    version: rules.draft.version,
    rules: [{
      id: crypto.randomUUID(), name: '試行ルール', enabled: true, trigger: 'ticket.created', stop: true,
      conditions: { keywords: ['TS2307'] }, actions: { groupId: 'helpdesk', assign: 'fixed', assigneeId: 'agent' },
    }],
  }, 'PUT');
  await api('admin', 'automation/publish', { draftVersion: published.draft.version });
  try {
    const ruled = await compare({ title: 'TypeScript TS2307', description: '手順を教えてください。' }, [main], 'creation_rule');
    assert.ok(ruled.notes.includes('rules_exist'));
    await compare({ title: 'TypeScript TS2307 解決済です', description: '手順を教えてください。' }, [main], 'creation_rule');
  } finally {
    const clean = await api('admin', 'automation/draft', {
      version: (await api('admin', 'automation')).draft.version, rules: [],
    }, 'PUT');
    await api('admin', 'automation/publish', { draftVersion: clean.draft.version });
  }

  // No matching article.
  await compare({ title: 'UnknownTopicQwerty', description: 'Nothing matches this inquiry.' }, [main], 'article_not_found');

  // Keyword mismatch, multiple keywords and keyword absent from the subject.
  const widgetId = await publishArticle(api, { title: 'TypeScript TS2307 WidgetGuide 手順', body: '手順です。' });
  const widget = { id: widgetId, version: 1, keyword: 'WidgetGuide' };
  await compare({ title: 'TypeScript TS2307', description: '手順を教えてください。' }, [widget], 'keyword_mismatch');

  const alphaId = await publishArticle(api, { title: 'TypeScript TS2307 AlphaGuide', body: '手順です。' });
  const commonId = await publishArticle(api, { title: 'The Manual', body: 'Generic notes.' });
  await compare({ title: 'TypeScript TS2307 the build', description: '手順を教えてください。' }, [
    { id: alphaId, version: 1, keyword: 'TypeScript' },
    { id: commonId, version: 1, keyword: 'the' },
  ], 'multiple_keywords', [alphaId, commonId]);

  await compare({ title: 'TS2307 が発生します', description: 'TypeScript のビルド手順を教えてください。' }, [main], 'keyword_not_in_title');

  // Top ranked article differs from the selected article.
  const topId = await publishArticle(api, { title: 'TypeScript TS2307 AlphaGuide 手順', body: '手順です。' });
  const top = await compare({
    title: 'TypeScript TS2307 the build', description: '手順を教えてください。',
  }, [{ id: commonId, version: 1, keyword: 'the' }], 'top_article_mismatch', [topId, commonId]);
  assert.deepEqual(top.related, { id: topId, version: 1, title: 'TypeScript TS2307 AlphaGuide 手順' });
  assert.equal('body' in top.related, false);

  // Another title term is missing from the subject.
  const narrowId = await publishArticle(api, { title: 'WidgetMark 同期の確認手順', body: '手順です。' });
  await compare({
    title: 'WidgetMark で困っています', description: '対応を教えてください。',
  }, [{ id: narrowId, version: 1, keyword: 'WidgetMark' }], 'other_title_term_missing');

  // Error code mismatch.
  await compare({
    title: 'TypeScript TS9999', description: 'ビルド手順を教えてください。',
  }, [main], 'error_code_mismatch');

  // Competing article contains a search term.
  const competingId = await publishArticle(api, { title: 'OtherGuide 案内', body: 'TypeScript を確認します。' });
  const primaryId = await publishArticle(api, { title: 'TypeScript TS2307 手順', body: 'Short steps.' });
  const competing = await compare({
    title: 'TypeScript TS2307', description: '手順を教えてください。',
  }, [{ id: primaryId, version: 1, keyword: 'TypeScript' }], 'competing_article', [primaryId, competingId]);
  assert.deepEqual(competing.related, { id: competingId, version: 1, title: 'OtherGuide 案内' });
  assert.equal('body' in competing.related, false);

  // Article excerpt unavailable: an unselected top article with too many lines.
  const invalidBodyId = await publishArticle(api, {
    title: 'TypeScript TS2307 手順', body: '1\n2\n3\n4\n5\n6\n7',
  });
  const validId = await publishArticle(api, { title: 'OtherGuide 手順', body: '手順です。' });
  const excerpt = await compare({
    title: 'TypeScript TS2307 OtherGuide', description: '手順を教えてください。',
  }, [{ id: validId, version: 1, keyword: 'OtherGuide' }], 'excerpt_unavailable', [invalidBodyId, validId]);
  assert.deepEqual(excerpt.related, { id: invalidBodyId, version: 1, title: 'TypeScript TS2307 手順' });
  assert.equal('body' in excerpt.related, false);

  // A matching policy requires staff review, even when restricted wording exists.
  await publishPolicy(api);
  await compare({
    title: 'モバイルルーターの貸出について',
    description: '出張で使う予定です。何日間借りられますか。申込みの方法も教えてください。',
  }, [main], 'policy_review');
  await compare({
    title: 'モバイルルーターの貸出について',
    description: '出張で使う予定です。何日間借りられますか。申込みの方法も教えてください。解決済です。',
  }, [main], 'policy_review');

  // Any ranked company article stopped by a policy change aborts with a policy stop.
  const stoppedId = await publishArticle(api, { title: 'TypeScript TS2307 StoppedGuide', body: '手順です。' });
  const policyRow = await db.prepare('SELECT id FROM policy_versions LIMIT 1').first();
  await db.prepare(`INSERT INTO policy_reply_stops(article_id,version,policy_id,reason,stopped_at)
    VALUES (?,?,?,?,?)`).bind(stoppedId, 1, policyRow.id, 'removed', new Date().toISOString()).run();
  await compare({ title: 'TypeScript TS2307', description: '手順を教えてください。' }, [main], 'policy_stopped', [mainId, stoppedId]);

  // A stored external method is treated as off and still calls nothing.
  const current = await api('admin', 'assist/auto-reply');
  await db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
    .bind(current.version + 1, 'openai', JSON.stringify([main]), new Date().toISOString()).run();
  const before = calls();
  const external = await (await request('admin', 'assist/auto-reply-trial', payload([main]), 'POST')).json();
  assert.equal('externalCheck' in external, false);
  assert.deepEqual(calls(), before);
  assert.ok(external.notes.includes('provider_off'));
  assert.ok(!external.notes.includes('external_check'));
  assert.ok(external.notes.includes('embeddings_skipped'));

  // In Observe only the production run skips policy matching, so mark the difference.
  const mode = await api('admin', 'assist/mode');
  await api('admin', 'assist/mode', { version: mode.version, mode: 'shadow' }, 'PUT');
  const shadowPolicy = await (await request('admin', 'assist/auto-reply-trial', {
    kind: 'incident', category: 'other', priority: 4,
    title: 'モバイルルーターの貸出について',
    description: '出張で使う予定です。何日間借りられますか。申込みの方法も教えてください。',
    articles: [main],
  }, 'POST')).json();
  assert.equal(shadowPolicy.reason, 'policy_review');
  assert.ok(shadowPolicy.notes.includes('policy_not_checked_in_shadow'));

  // Provider off is reported by code, not by a Japanese sentence.
  await publishSet([mainId]);
  await configure(api, 'off', [main]);
  const off = await (await request('admin', 'assist/auto-reply-trial', payload([main]), 'POST')).json();
  assert.equal(off.reason, 'matched');
  assert.ok(off.notes.includes('provider_off'));
});

// Compare every user table and its full contents. No table is written by a
// successful trial, including sessions, audit views and policy state.
async function snapshot(db) {
  const found = await db.prepare(`SELECT name FROM sqlite_master
    WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'
    ORDER BY name`).all();
  const result = {};
  for (const { name } of found.results) {
    const escaped = name.replaceAll('"', '""');
    result[name] = (await db.prepare(`SELECT * FROM "${escaped}"`).all()).results;
  }
  return result;
}

test('broken published creation rules fail the trial instead of returning a reply candidate', async (t) => {
  const { api, request, db } = await setup(t);
  const articleId = await publishArticle(api);
  const article = { id: articleId, version: 1, keyword: 'TypeScript' };
  await configure(api, 'local', [article]);
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`INSERT INTO automation_revisions(revision,rules,checksum,published_by,published_at,event_id)
      VALUES (?,?,?,?,?,?)`).bind(999, '[{"enabled":true,"trigger":"ticket.created"}]', 'broken', 'admin', now, 'broken-rule-event'),
    db.prepare('UPDATE automation_state SET current_revision=999,version=version+1,updated_at=? WHERE id=1').bind(now),
  ]);
  const response = await request('admin', 'assist/auto-reply-trial', payload([article]), 'POST');
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.notEqual(body.outcome, 'reply');
});

test('shadow report replyMatched excludes transfer-only matches from the reply checklist count', async (t) => {
  const { api, db } = await setup(t);
  const mode = await api('admin', 'assist/mode');
  await api('admin', 'assist/mode', { version: mode.version, mode: 'shadow' }, 'PUT');
  const escalation = await api('admin', 'assist/escalation');
  await api('admin', 'assist/escalation', {
    version: escalation.version, provider: 'local', followUp: false, policyFollowUp: false,
    routes: [{ groupId: 'platform', keywords: ['BuildRunner'] }],
  }, 'PUT');
  const { targetId } = await api('requester', 'tickets', {
    title: 'BuildRunner で処理が進まない',
    description: 'ジョブが待機したままです。調査してください。',
    kind: 'incident', category: 'other', impact: 1, urgency: 1,
    shadowVersion: mode.version + 1,
  });
  await settled(db, targetId);
  const current = await api('admin', 'tickets/' + targetId);
  await api('admin', 'tickets/' + targetId, {
    version: current.ticket.version, status: current.ticket.status, category: current.ticket.category,
    impact: 1, urgency: 1, groupId: 'platform', assigneeId: null, tags: '',
  }, 'PATCH');
  const report = await api('admin', 'reports/shadow');
  assert.equal(report.counts.matched, 1);
  assert.equal(report.counts.replyMatched, 0);
});

test('settings candidates include up to five validated keywords and ID lookup finds focused articles', async (t) => {
  const { api, request } = await setup(t);
  const articleId = await publishArticle(api, { title: 'TypeScript の初回ビルドで TS2307 が出る場合' });
  const simpleId = await publishArticle(api, { title: 'WidgetMark 同期の確認手順', body: '手順です。' });
  const keywordlessId = await publishArticle(api, { title: 'TypeScript', body: '手順です。' });
  const settings = await api('admin', 'assist/auto-reply');
  const cand = settings.candidates.find(item => item.id === articleId);
  assert.ok(Array.isArray(cand.keywords));
  assert.ok(cand.keywords.length <= 5 && cand.keywords.length > 0);
  assert.ok(cand.keywords.includes('typescript'));
  for (const keyword of cand.keywords) {
    assert.ok(keyword.length >= 3 && keyword.length <= 48 && /\p{L}/u.test(keyword));
  }
  const simple = settings.candidates.find(item => item.id === simpleId);
  assert.ok(simple.keywords.includes('widgetmark'));
  const keywordless = settings.candidates.find(item => item.id === keywordlessId);
  assert.deepEqual(keywordless.keywords, []);

  const focused = await api('admin', 'assist/auto-reply?article=' + encodeURIComponent(simpleId));
  assert.equal(focused.focusArticle, simpleId);
  assert.ok(focused.candidates.some(item => item.id === simpleId));
  assert.equal((await request('admin', 'assist/auto-reply?article=' + 'x'.repeat(81))).status, 400);
});
