// Exercise the normal intake, follow-up, staff resolution, generation,
// review and publication routes in one disposable, offline Worker.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { seedAssistKnowledge } from '../local/assist-knowledge-fixture.mjs';
import { start } from '../local/runtime.mjs';

const cookies = {};
let app, cases;
const path = id => 'tickets/' + id + '/assist/knowledge';
const drafts = 'desk/article-drafts/';
const hidden = /内部メモ|定例会|佐藤 美咲|印刷画面に両面の項目|資料で裏面だけ向き|翌朝に開くと/;

function call(user, endpoint, body, method = body ? 'POST' : 'GET', key = crypto.randomUUID()) {
  const { origin } = app.url;
  return fetch(origin + '/api/v1/' + endpoint, {
    method, body: JSON.stringify(body),
    headers: { cookie: cookies[user] ?? '', origin, 'content-type': 'application/json', 'idempotency-key': key },
  });
}

async function ok(...args) {
  const response = await call(...args);
  const data = await response.json();
  assert.ok(response.ok, args[1] + ' HTTP ' + response.status + ' ' + JSON.stringify(data));
  return data;
}

function generate({ version, replyId, preview }, mode) {
  return { version, replyId, preview, mode, provider: 'local', externalConsent: false };
}

before(async () => {
  app = await start({ assist: { enabled: false } });
  cases = await seedAssistKnowledge(app.url.origin);
  for (const persona of ['requester', 'agent', 'platform-agent', 'admin']) {
    const login = await call(persona, 'local/login', { persona });
    assert.equal(login.status, 200);
    cookies[persona] = login.headers.get('set-cookie').split(';')[0];
  }
});
after(async () => app?.mf.dispose());

test('only staff managing the ticket can preview or generate from a public resolution', async () => {
  const endpoint = path(cases.helpdeskId);
  const { candidate } = await ok('agent', endpoint);
  assert.equal(candidate.reason, 'unresolved');
  assert.equal(candidate.article.version, 1);
  assert.deepEqual(candidate.providers, []);
  assert.equal(candidate.draftId, null);
  assert.equal(candidate.busy, false);
  assert.match(candidate.resolution, /普通紙/);
  assert.doesNotMatch(JSON.stringify(candidate), hidden);
  const { replies } = await ok('agent', 'tickets/' + cases.helpdeskId);
  const note = replies.find(r => r.visibility === 'private');
  const reply = replies.find(r => r.id === candidate.replyId);
  assert.equal(reply.visibility, 'public');
  assert.equal(candidate.resolution, reply.body);
  assert.match(note.body, /内部メモ/);

  const input = generate(candidate, 'improve');
  for (const user of ['requester', 'platform-agent']) {
    for (const body of [undefined, input]) {
      const response = await call(user, endpoint, body);
      assert.ok([403, 404].includes(response.status));
      assert.ok(!(await response.text()).includes(candidate.resolution));
    }
  }
  assert.equal((await call('agent', endpoint, { ...input, replyId: note.id })).status, 409);
  assert.equal((await call('agent', endpoint, { ...input, resolution: note.body })).status, 400);
  assert.equal((await ok('agent', endpoint)).candidate.draftId, null);
});

async function resolve(agent, endpoint) {
  const { ticket } = await ok(agent, endpoint);
  await ok(agent, endpoint, {
    version: ticket.version, status: 'resolved', category: 'software', impact: 1, urgency: 1,
    groupId: ticket.group_id, assigneeId: ticket.assignee_id, tags: '',
  }, 'PATCH');
}

async function teamsCase(direct) {
  const { targetId } = await ok('requester', 'tickets', {
    kind: 'incident', category: 'software', impact: 1, urgency: 1, autoReply: 'local',
    title: 'Teams のマイクが声を拾いません',
    description: direct ? '案内された手順を試しましたが解決しません。担当者に調査をお願いします。'
      : '相手の声は聞こえますが、こちらの声が届きません。',
  });
  const endpoint = 'tickets/' + targetId;
  const agent = direct ? 'platform-agent' : 'agent';
  for (let i = 0; i < 120; i++) {
    const { ticket, replies } = await ok('requester', endpoint);
    if (direct ? ticket.group_id === 'platform' : replies[0]?.auto_reply) {
      if (direct) assert.equal(replies.length, 0);
      const body = '外付けマイクを使う場合は、本体のミュートスイッチを解除して入力レベルを確認してください。';
      await ok(agent, endpoint + '/replies', { visibility: 'public', body });
      await resolve(agent, endpoint);
      return targetId;
    }
    await wait(25);
  }
  assert.fail('Expected an automatic decision for ' + targetId);
}

test('direct escalation has no cited article and can only produce a new draft', async () => {
  const endpoint = path(await teamsCase(true));
  const { candidate } = await ok('platform-agent', endpoint);
  assert.equal(candidate.reason, 'escalated');
  assert.equal(candidate.article, null);
  assert.match(candidate.resolution, /ミュートスイッチ/);
  const invalid = await call('platform-agent', endpoint, generate(candidate, 'improve'));
  assert.ok([400, 409].includes(invalid.status));
  const { draftId } = await ok('platform-agent', endpoint, generate(candidate, 'new'));
  const { draft } = await ok('platform-agent', drafts + draftId);
  assert.equal(draft.assist.reason, 'escalated');
  assert.equal(draft.visibility, 'staff');
  assert.equal(draft.article_id, null);
});

test('human follow-up without requester feedback is distinguished from explicit failure', async () => {
  const id = await teamsCase(false);
  const endpoint = path(id);
  const { candidate } = await ok('agent', endpoint);
  assert.equal(candidate.reason, 'assisted');
  assert.equal(candidate.article.version, 2);
  assert.match(candidate.article.title, /Teams/);
  assert.match(candidate.resolution, /ミュートスイッチ/);

  // Resolving again with no newer public answer must not reuse a reply
  // from the failed cycle, even if an internal note was added.
  const ticket = 'tickets/' + id;
  await ok('requester', ticket + '/resolution', { action: 'reopen', version: candidate.version });
  await ok('agent', ticket + '/replies', { visibility: 'private', body: '再開後に追加で対応しました。' });
  await resolve('agent', ticket);
  assert.equal((await ok('agent', endpoint)).candidate, null);
});

test('a reopened case can become a separate, staff-only article after independent review', async () => {
  const endpoint = path(cases.reopenedId);
  const { candidate } = await ok('agent', endpoint);
  assert.equal(candidate.reason, 'reopened');
  assert.match(candidate.resolution, /短辺とじ/);
  const { draftId } = await ok('agent', endpoint, generate(candidate, 'new'));
  const detail = drafts + draftId;
  const { draft } = await ok('agent', detail);
  assert.equal(draft.article_id, null);
  assert.equal(draft.base_version, 0);
  assert.equal(draft.status, 'draft');
  assert.equal(draft.visibility, 'staff');
  assert.equal(draft.assist.mode, 'new');
  assert.match(draft.body, /短辺とじ/);
  assert.doesNotMatch(JSON.stringify(draft), hidden);
  assert.equal((await call('agent', 'articles/' + draftId)).status, 404);

  const edit = await ok('agent', detail, { version: draft.version, title: '横向きの資料を両面印刷する' }, 'PATCH');
  const submitted = await ok('agent', detail + '/submit', { version: edit.draft.version, reviewerId: 'admin' });
  const { article } = await ok('admin', detail + '/review', { version: submitted.draft.version, decision: 'approve' });
  assert.equal(article.visibility, 'staff');
  assert.equal(article.version, 1);
  assert.equal((await ok('agent', 'articles/' + article.id)).article.title, '横向きの資料を両面印刷する');
  assert.equal((await call('requester', 'articles/' + article.id)).status, 404);
});

test('an improvement is created once, reviewed separately and never inherits automatic reply approval', async () => {
  const endpoint = path(cases.helpdeskId);
  const { candidate } = await ok('agent', endpoint);
  const input = generate(candidate, 'improve');
  const key = crypto.randomUUID();
  const create = () => ok('agent', endpoint, input, 'POST', key);
  const { draftId } = await create();
  assert.ok(draftId);
  assert.equal((await create()).draftId, draftId);
  assert.equal((await call('agent', endpoint, { ...input, mode: 'new' }, 'POST', key)).status, 409);
  assert.equal((await call('agent', endpoint, input)).status, 409);
  assert.equal((await ok('agent', endpoint)).candidate.draftId, draftId);
  const audit = await app.db.prepare(`SELECT detail FROM operations
    WHERE action='article.draft.assist' AND target_id=?`).bind(draftId).all();
  assert.equal(audit.results.length, 1);
  assert.equal(JSON.parse(audit.results[0].detail).reason, 'unresolved');
  assert.doesNotMatch(audit.results[0].detail, /普通紙|複合機|内部メモ/);
  const detail = drafts + draftId;
  const { draft } = await ok('agent', detail);
  assert.equal(draft.status, 'draft');
  assert.equal(draft.author_id, 'agent');
  assert.equal(draft.assist.ticketId, cases.helpdeskId);
  assert.equal(draft.assist.provider, 'local');
  assert.equal(draft.assist.mode, 'improve');
  assert.equal(draft.assist.reason, 'unresolved');
  assert.equal(draft.article_id, candidate.article.id);
  assert.equal(draft.base_version, candidate.article.version);
  assert.equal(draft.visibility, 'company');
  assert.ok(draft.body.includes(candidate.article.body));
  assert.match(draft.body, /普通紙/);
  assert.doesNotMatch(JSON.stringify(draft), hidden);
  assert.equal((await call('admin', detail)).status, 404);
  assert.equal((await call('platform-agent', detail)).status, 404);
  assert.equal((await call('agent', detail + '/submit', { version: draft.version, reviewerId: 'agent' })).status, 400);

  const submitted = await ok('agent', detail + '/submit', { version: draft.version, reviewerId: 'platform-agent' });
  const review = await ok('platform-agent', detail);
  assert.equal(review.draft.can_review, true);
  assert.equal(review.draft.assist.ticketId, null);
  assert.ok(!JSON.stringify(review).includes(cases.helpdeskId));
  assert.doesNotMatch(JSON.stringify(review), hidden);
  const articlePath = 'articles/' + draft.article_id;
  assert.equal((await ok('requester', articlePath)).article.body, candidate.article.body);
  const approval = { version: submitted.draft.version, decision: 'approve' };
  assert.equal((await call('agent', detail + '/review', approval)).status, 404);
  const approved = await ok('platform-agent', detail + '/review', approval);
  assert.equal(approved.article.id, draft.article_id);
  assert.equal(approved.article.version, draft.base_version + 1);
  assert.equal((await ok('requester', articlePath)).article.body, draft.body);
  const policy = await ok('admin', 'assist/auto-reply');
  assert.equal(policy.articles.find(row => row.id === draft.article_id).version, draft.base_version);
  const { ticket } = await ok('agent', 'tickets/' + cases.helpdeskId);
  assert.equal(ticket.version, candidate.version);
  assert.equal(ticket.status, 'resolved');

  // Publishing alone must not enable automatic use. Re-approve the exact
  // new version, then prove a new request receives the additional step.
  async function ask() {
    const { targetId } = await ok('requester', 'tickets', {
      kind: 'incident', category: 'device', impact: 1, urgency: 1, autoReply: 'local',
      title: '複合機の両面印刷を選べません', description: '印刷画面に両面の項目が見つかりません。',
    });
    for (let i = 0; i < 120; i++) {
      const data = await ok('requester', 'tickets/' + targetId);
      if (!data.ticket.auto_reply_pending) return data.replies;
      await wait(25);
    }
    assert.fail('Automatic reply timed out');
  }
  assert.deepEqual(await ask(), []);
  const articles = policy.articles.map(row => row.id === draft.article_id
    ? { ...row, version: approved.article.version } : row);
  await ok('admin', 'assist/auto-reply', { provider:'local', version:policy.version, articles }, 'PUT');
  const replies = await ask();
  assert.equal(replies.length, 1);
  assert.ok(replies[0].auto_reply);
  assert.equal(replies[0].citation.version, approved.article.version);
  assert.match(replies[0].body, /普通紙/);
});

test('a second publication during review prevents overwriting the newer article', async () => {
  const endpoint = path(cases.platformId);
  const { candidate } = await ok('platform-agent', endpoint);
  assert.equal(candidate.reason, 'unresolved');
  assert.match(candidate.resolution, /ブラウザー版/);
  const { draftId } = await ok('platform-agent', endpoint, generate(candidate, 'improve'));
  const detail = drafts + draftId;
  const { draft } = await ok('platform-agent', detail);
  const submitted = await ok('platform-agent', detail + '/submit', { version: draft.version, reviewerId: 'admin' });
  const articlePath = 'articles/' + draft.article_id;
  const body = '開始曜日を選んでから保存し、予定表を再表示します。';
  await ok('admin', articlePath, {
    version: draft.base_version, publication: 'publish', title: draft.title, body, category: draft.category, visibility: 'company',
  }, 'PATCH');
  assert.equal((await ok('admin', detail)).draft.stale, true);
  const approval = { version: submitted.draft.version, decision: 'approve' };
  assert.equal((await call('admin', detail + '/review', approval)).status, 409);
  assert.equal((await ok('requester', articlePath)).article.body, body);
  const restart = () => ok('platform-agent', 'desk/article-drafts', { articleId: draft.article_id });
  const fresh = await restart();
  assert.notEqual(fresh.draft.id, draftId);
  assert.equal(fresh.draft.base_version, draft.base_version + 1);
  assert.equal(fresh.draft.body, body);
  assert.equal((await restart()).draft.id, fresh.draft.id);
  assert.equal((await ok('admin', detail)).draft.body, draft.body);
  const returned = await ok('admin', detail + '/review', { ...approval, decision: 'return' });
  assert.equal((await call('platform-agent', detail + '/submit',
    { version: returned.draft.version, reviewerId: 'admin' })).status, 409);
});
