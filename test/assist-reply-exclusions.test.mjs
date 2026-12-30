import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { publishPolicy, inquiry as policyInquiry } from '../local/assist-regulations-fixture.mjs';
import { autoReplyTemplate } from '../public/views/knowledge.js';
import { replyCopyFor } from '../public/views/auto-reply.js';

async function setup(t) {
  let outbound = 0;
  let embeddings = 0;
  const app = await start({
    assist: { enabled: true, openai: 'test-only' },
    outboundService: () => { outbound += 1; return new Response(null, { status: 403 }); },
    embeddings: () => { embeddings += 1; return new Response(null, { status: 403 }); },
  });
  t.after(() => app.mf.dispose());
  const { api, request } = await client(app);
  return { app, api, request, db: app.db, calls: () => ({ outbound, embeddings }) };
}

async function publish(api, fields = {}) {
  const { targetId } = await api('admin', 'articles', {
    title: 'ExclProbe 手順', body: '手順を実行します。', category: 'IT/テスト',
    visibility: 'company', publication: 'publish', ...fields,
  });
  return targetId;
}

test('auto-reply settings returns concrete issue lines and fixable flags without exposing body or secrets', async (t) => {
  const { api } = await setup(t);
  const cases = [];
  const add = async (title, body, expected) => {
    const id = await publish(api, { title, body });
    cases.push({ id, title, expected });
    return id;
  };
  const titleId = await add('ExclTitle Password 手順', '手順を実行します。', {
    reasons: ['restricted'], fixable: false,
    issue: { reasons: ['restricted'], where: 'title', text: 'ExclTitle Password 手順' },
  });
  await add('ExclBody DeviceRestart 手順', 'パスワードを確認してください。\n再起動します。', {
    reasons: ['restricted'], fixable: true,
    issue: { reasons: ['restricted'], where: 'body', text: 'パスワードを確認してください。' },
  });
  await add('ExclSecret DeviceRestart 手順', 'password: hunter2\n再起動します。', {
    reasons: ['restricted', 'unsafe'], fixable: true,
    issue: { reasons: ['restricted', 'unsafe'], where: 'body', text: '[redacted]' },
    absent: ['hunter2', 'password:'],
  });
  const longLine = '認証' + 'あ'.repeat(90);
  await add('ExclLongLine DeviceRestart 手順', `${longLine}\n再起動します。`, {
    reasons: ['restricted'], fixable: true, issueCount: 1, maxText: 80,
  });
  await add('ExclMany DeviceRestart 手順',
    'パスワードを確認 1\nパスワードを確認 2\nパスワードを確認 3\nパスワードを確認 4\n再起動します。', {
      reasons: ['restricted'], fixable: true, issueCount: 3, maxText: 80,
    });
  await add('ExclMultiLine DeviceRestart 手順', '<a\nhref="x">', {
    reasons: ['restricted', 'unsafe'], fixable: false, issueCount: 0,
  });
  await add('ExclTooLong DeviceRestart 手順', 'あ'.repeat(1201), {
    reasons: ['too_long'], fixable: true, issueCount: 0,
  });
  await add('ExclTooMany DeviceRestart 手順',
    ['行1', '行2', '行3', '行4', '行5', '行6', '行7'].join('\n'), {
      reasons: ['too_many_lines'], fixable: true, issueCount: 0,
    });
  await add('ExclFormat DeviceRestart 手順', '##見出し\n本文です。', {
    reasons: ['formatting'], fixable: true, issueCount: 0,
  });
  await add('ExclEmpty DeviceRestart 手順', '## 見出し', {
    reasons: ['empty'], fixable: true, issueCount: 0,
  });
  const restLines = ['内容1', '内容2', '内容3', '内容4', '内容5', '内容6', '内容7'];
  await add('ExclRestrictedLines DeviceRestart 手順',
    ['パスワードを確認', ...restLines].join('\n'), {
      reasons: ['restricted', 'too_many_lines'], fixable: false,
    });
  await add('ExclLongTitle Password 手順', 'あ'.repeat(1201), {
    reasons: ['too_long'], fixable: false,
    issue: { reasons: ['restricted'], where: 'title', text: 'ExclLongTitle Password 手順' },
  });
  await add('ExclOnlyIssue DeviceRestart 手順', 'パスワードを確認してください。', {
    reasons: ['restricted'], fixable: false,
  });

  for (const item of cases) {
    const data = await api('admin', 'assist/auto-reply?q=' + encodeURIComponent(item.title));
    const entry = data.excluded.find(row => row.id === item.id);
    assert.ok(entry, item.title + ' is excluded');
    assert.deepEqual(entry.reasons, item.expected.reasons, item.title);
    assert.equal(entry.fixable, item.expected.fixable, item.title);
    assert.equal('body' in entry, false, item.title + ' must not expose body');
    assert.ok(Array.isArray(entry.issues), item.title + ' issues array');
    if (item.expected.issue) {
      assert.ok(entry.issues.some(issue => JSON.stringify(issue.reasons) === JSON.stringify(item.expected.issue.reasons)
        && issue.where === item.expected.issue.where && issue.text === item.expected.issue.text), item.title);
    }
    if (item.expected.issueCount !== undefined) {
      assert.equal(entry.issues.length, item.expected.issueCount, item.title);
    }
    for (const issue of entry.issues) {
      assert.deepEqual(Object.keys(issue).sort(), ['reasons', 'text', 'where']);
      assert.ok(Array.isArray(issue.reasons) && issue.reasons.length > 0
        && issue.reasons.every(reason => reason === 'restricted' || reason === 'unsafe'), item.title);
      assert.ok(Array.from(issue.text).length <= (item.expected.maxText ?? 80), item.title + ' issue length');
      assert.ok(issue.where === 'title' || issue.where === 'body');
    }
    if (item.expected.absent) {
      const serialized = JSON.stringify(entry);
      for (const secret of item.expected.absent) assert.doesNotMatch(serialized, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
  }
  assert.equal(cases.some(item => item.id === titleId), true);
});

test('trial with no articles returns up to three suggestions without writes, external calls or non-company titles', async (t) => {
  const { api, request, db, calls } = await setup(t);
  const readyId = await publish(api, { title: 'SugReady Alpha', body: '手順を実行します。' });
  const notReadyId = await publish(api, { title: 'SugNotReady Beta', body: '手順を実行します。' });
  const unusableId = await publish(api, { title: 'SugUnusable Gamma', body: 'パスワードを確認してください。\n再起動します。' });
  await publish(api, {
    title: 'SugDept Hidden', body: '手順を実行します。', visibility: 'department', department: 'IT',
  });
  for (const suffix of ['One', 'Two', 'Three', 'Four']) {
    await publish(api, { title: 'SugMany ' + suffix, body: '手順を実行します。' });
  }
  const vpnId = await publish(api, { title: 'WidgetConnect に接続できないとき', body: '手順を実行します。' });

  const base = { kind: 'incident', category: 'other', priority: 4, articles: [] };
  const trial = (title, description = '状況を確認したいです。', patch = {}) =>
    request('admin', 'assist/auto-reply-trial', { ...base, title, description, ...patch }, 'POST');

  const bodyFor = async (...args) => {
    const response = await trial(...args);
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };

  for (const who of ['requester', 'agent']) {
    assert.equal((await request(who, 'assist/auto-reply-trial',
      { ...base, title: 'SugReady Alpha', description: '手順を教えてください。' }, 'POST')).status, 403);
  }
  assert.equal((await request('admin', 'assist/auto-reply-trial', undefined, 'GET')).status, 404);

  const ready = await bodyFor('SugReady Alpha');
  assert.equal(ready.outcome, 'no_reply');
  assert.equal(ready.reason, 'no_articles_selected');
  const readyItem = ready.suggestions.find(item => item.id === readyId);
  assert.deepEqual(readyItem, { id: readyId, version: 1, title: 'SugReady Alpha', status: 'ready', keyword: 'sugready', excerpt: '手順を実行します。' });
  assert.equal(ready.notes.includes('consent_required'), true);

  const notReady = await bodyFor('SugNotReady');
  const notReadyItem = notReady.suggestions.find(item => item.id === notReadyId);
  assert.equal(notReadyItem.status, 'not_ready');
  assert.ok(typeof notReadyItem.reason === 'string' && notReadyItem.reason.length > 0);
  assert.equal('keyword' in notReadyItem, false);

  const unusable = await bodyFor('SugUnusable Gamma');
  const unusableItem = unusable.suggestions.find(item => item.id === unusableId);
  assert.deepEqual(unusableItem.reasons, ['restricted']);
  assert.equal(unusableItem.status, 'unusable');
  assert.equal('keyword' in unusableItem, false);

  const dept = await bodyFor('SugDept Hidden');
  assert.equal(JSON.stringify(dept).includes('SugDept Hidden'), false);
  assert.equal(dept.suggestions.some(item => item.title.includes('SugDept')), false);

  const many = await bodyFor('SugMany');
  assert.ok(many.suggestions.length <= 3 && many.suggestions.length >= 1);
  assert.equal(many.suggestions.length, 3);

  // Entrance conditions keep their production order before suggestions.
  assert.equal((await bodyFor('SugReady Alpha', '手順を教えてください。', { priority: 3 })).reason, 'priority_not_p4');
  assert.equal((await bodyFor('SugReady Alpha', '手順を教えてください。', { category: 'account' })).reason, 'account_category');
  assert.equal((await bodyFor('SugReady Alpha 解決済です')).reason, 'restricted_reply');
  assert.equal((await bodyFor('SugReady Alpha', '手順を教えてください。', { category: 'network' })).reason, 'category_route');

  // Keyword candidate for a mixed kanji/kana title phrase comes from the new
  // title support, and selecting it makes the real replyDecision return matched.
  const settings = await api('admin', 'assist/auto-reply?q=WidgetConnect');
  const vpnCandidate = settings.candidates.find(item => item.id === vpnId);
  assert.ok(vpnCandidate.keywords.includes('接続できない'));
  const vpnTrial = await bodyFor('WidgetConnect に接続できない', '状況を確認したいです。', {
    articles: [{ id: vpnId, version: 1, keyword: '接続できない' }],
  });
  assert.equal(vpnTrial.outcome, 'reply');
  assert.equal(vpnTrial.reason, 'matched');
  assert.equal(vpnTrial.article.id, vpnId);

  // A matching policy is checked before suggestions.
  const policyId = await publishPolicy(api);
  const policyText = await bodyFor(`${policyInquiry.title}`, policyInquiry.description, {
    kind: policyInquiry.kind, category: policyInquiry.category, priority: 4,
  });
  assert.equal(policyText.reason, 'policy_review');

  // A stored external method is treated as off; the no-articles path still calls nothing.
  const currentPolicy = await api('admin', 'assist/auto-reply');
  await db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
    .bind(currentPolicy.version + 1, 'openai',
      JSON.stringify([{ id: readyId, version: 1, keyword: 'sugready' }]), new Date().toISOString()).run();

  // Read-only and external-call free for the whole no-articles path.
  const before = await snapshot(db);
  const beforeCalls = calls();
  const externalSuggest = await bodyFor('SugReady Alpha');
  assert.ok(externalSuggest.notes.includes('provider_off'));
  assert.ok(!externalSuggest.notes.includes('external_check'));
  for (const title of ['SugReady Alpha', 'SugNotReady', 'SugUnusable Gamma', 'SugDept Hidden']) {
    await bodyFor(title);
  }
  assert.equal(JSON.stringify(await snapshot(db)), JSON.stringify(before), 'trial suggestions must not write');
  assert.deepEqual(calls(), beforeCalls, 'trial suggestions must not call external services');

  // A policy stop is still decided before suggestions.
  await db.prepare(`INSERT INTO policy_reply_stops(article_id,version,policy_id,reason,stopped_at)
    VALUES (?,?,?,?,?)`).bind(readyId, 1, policyId, 'removed', new Date().toISOString()).run();
  assert.equal((await bodyFor('SugReady Alpha')).reason, 'policy_stopped');
});

test('suggestion and selected trials report competing related articles, hiding non-company titles', async (t) => {
  const { api, request } = await setup(t);
  const companyId = await publish(api, { title: 'CompeteReady Alpha', body: 'sharedterm を実行します。' });
  const otherId = await publish(api, { title: 'CompeteOther Beta', body: 'sharedterm を実行します。' });
  await publish(api, {
    title: 'SecretDeptTitle', body: 'sharedlimitterm を実行します。',
    visibility: 'department', department: 'IT',
  });
  const limitedTopId = await publish(api, { title: 'CompeteLimited Alpha2', body: 'sharedlimitterm を実行します。' });

  const base = { kind: 'incident', category: 'other', priority: 4 };
  const trial = (body) => request('admin', 'assist/auto-reply-trial', { ...base, ...body }, 'POST')
    .then(response => response.json());

  const suggestions = await trial({ title: 'CompeteReady Alpha', description: 'sharedterm', articles: [] });
  assert.equal(suggestions.reason, 'no_articles_selected');
  const competing = suggestions.suggestions.find(item => item.id === companyId);
  assert.equal(competing.status, 'not_ready');
  assert.equal(competing.reason, 'competing_article');
  assert.deepEqual(competing.related, { id: otherId, version: 1, title: 'CompeteOther Beta' });

  const limitedSuggestions = await trial({ title: 'CompeteLimited Alpha2', description: 'sharedlimitterm', articles: [] });
  const limitedItem = limitedSuggestions.suggestions.find(item => item.id === limitedTopId);
  assert.equal(limitedItem.status, 'not_ready');
  assert.equal(limitedItem.reason, 'competing_article');
  assert.equal(limitedItem.related.title, '閲覧範囲の限られた記事');
  assert.equal(JSON.stringify(limitedSuggestions).includes('SecretDeptTitle'), false);

  const selected = await trial({
    title: 'CompeteReady Alpha', description: 'sharedterm',
    articles: [{ id: companyId, version: 1, keyword: 'competeready' }],
  });
  assert.equal(selected.reason, 'competing_article');
  assert.deepEqual(selected.related, { id: otherId, version: 1, title: 'CompeteOther Beta' });

  const selectedLimited = await trial({
    title: 'CompeteLimited Alpha2', description: 'sharedlimitterm',
    articles: [{ id: limitedTopId, version: 1, keyword: 'competelimited' }],
  });
  assert.equal(selectedLimited.reason, 'competing_article');
  assert.equal(selectedLimited.related.title, '閲覧範囲の限られた記事');
  assert.equal(JSON.stringify(selectedLimited).includes('SecretDeptTitle'), false);
});

test('template with its first keyword and placeholder text returns a reply in Japanese and English', async (t) => {
  const { api, request } = await setup(t);
  for (const language of ['ja', 'en']) {
    const template = autoReplyTemplate(language);
    const copy = replyCopyFor(language);
    const { targetId: id } = await api('admin', 'articles', {
      title: template.title, category: template.category, body: template.body,
      visibility: 'company', publication: 'publish',
    });
    const settings = await api('admin', 'assist/auto-reply?article=' + encodeURIComponent(id));
    const candidate = settings.candidates.find(item => item.id === id);
    assert.ok(candidate, language + ' template must be eligible');
    assert.ok(candidate.keywords.length > 0, language + ' template needs a keyword');
    const keyword = candidate.keywords[0];
    const response = await request('admin', 'assist/auto-reply-trial', {
      kind: 'incident', category: 'other', priority: 4,
      title: copy.trialTitlePlaceholder, description: copy.trialDescriptionPlaceholder,
      articles: [{ id, version: 1, keyword }],
    }, 'POST');
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.outcome, 'reply', language + ' ' + JSON.stringify(result));
    assert.equal(result.reason, 'matched', language);
    assert.equal(result.article.id, id, language);
  }
});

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
