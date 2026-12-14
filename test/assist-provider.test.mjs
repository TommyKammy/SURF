import assert from 'node:assert/strict';
import { test } from 'node:test';
import { articleDraft, defaultModels, efforts, providerAdvice } from '../src/assist-provider.ts';

const key = 'test-only-provider-key';
const input = {
  title: 'VPNに接続できません',
  description: 'VPN cannot connect. user@example.test\npassword: secret-value\nCheck https://private.example.test/',
  kind: 'incident', category: 'network',
  articles: [{
    id: 'kb1', version: 2, title: 'VPNの手順',
    body: '## 確認\n- VPN を再起動します。\n- 多要素認証の通知を承認します。\n解決しない場合は起票してください。',
    author: 'private-name',
  }],
  groups: [{ id: 'platform', name: '基盤・アクセス', members: ['private-staff'] }],
  requester: 'private-user', notes: ['private-memo'],
};
const answer = {
  action: 'answer', draft: 'VPN を再起動してください。', reason: '接続時の対処手順です。',
  articleId: 'kb1', groupId: 'platform',
};
const completion = (value, finish = 'stop', refusal = null, model = defaultModels.openai) => Response.json({
  model,
  choices: [{ finish_reason: finish, message: { content: JSON.stringify(value), refusal } }],
});
function inspect(init) {
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer ' + key);
  assert.equal(init.redirect, 'manual');
  assert.ok(init.signal instanceof AbortSignal);
  assert.doesNotMatch(init.body, /private-|example\.test|secret-value|test-only-provider-key|起票してください|通知を承認/);
  const body = JSON.parse(init.body);
  assert.ok(!('tools' in body));
  return body;
}
const run = (provider, fetcher, data = input) => providerAdvice(provider, key, defaultModels[provider], data, fetcher);

test('OpenAI sends only bounded ticket fields with strict schema, no tool calls and no response storage', async () => {
  let calls = 0;
  const actual = await run('openai', async (url, init) => {
    calls++;
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    const body = inspect(init);
    assert.equal(body.model, 'gpt-6.1-terra');
    assert.equal(body.reasoning_effort, 'low');
    assert.equal(efforts.openai, 'low');
    assert.ok(!init.headers['x-opencode-session']);
    assert.equal(body.store, false);
    assert.equal(body.max_completion_tokens, 2000);
    assert.equal(body.response_format.json_schema.strict, true);
    assert.equal(body.response_format.json_schema.schema.additionalProperties, false);
    assert.deepEqual(body.messages.map(m => m.role), ['system', 'user']);
    const data = JSON.parse(body.messages[1].content);
    assert.equal(data.title, input.title);
    assert.equal(data.articles[0].version, 2);
    assert.ok(data.description.length <= 1600);
    return completion(answer);
  }, { ...input, description: input.description + '\n' + 'VPN '.repeat(1000) });
  assert.equal(calls, 1);
  assert.deepEqual(actual, answer);
});

test('OpenCode Go uses DeepSeek Flash Max with an independent session for each synthetic developer trial', async () => {
  const sessions = new Set();
  const developerIssue = {
    ...input,
    title: 'A unit test fails',
    description: 'Running the unit test with npm test produces a syntax error.',
    groups: [], articles: [],
  };
  for (const action of ['clarify', 'escalate']) {
    const advice = { action, draft: 'What is the failing test name?', reason: 'Details needed.', articleId: null, groupId: null };
    const result = await run('opencode-go', async (url, init) => {
      assert.equal(url, 'https://opencode.ai/inference/go/openai/v1/chat/completions');
      const body = inspect(init);
      assert.match(init.headers['User-Agent'], /^SURF-dev-assist\//);
      assert.match(init.headers['x-opencode-session'], /^ses_[a-f0-9-]+$/);
      sessions.add(init.headers['x-opencode-session']);
      assert.equal(body.model, 'deepseek-v4.1-flash');
      assert.equal(body.reasoning_effort, 'max');
      assert.equal(efforts['opencode-go'], 'max');
      assert.equal(body.max_tokens, 3000);
      assert.equal(body.response_format.type, 'json_object');
      assert.match(body.messages[0].content, /JSON/);
      assert.deepEqual(JSON.parse(body.messages[1].content).groups, []);
      return completion(advice,'stop',null,defaultModels['opencode-go']);
    }, developerIssue);
    assert.deepEqual(result, advice);
  }
  assert.equal(sessions.size, 2);
});

test('untrusted output cannot introduce new IDs, unsafe instructions, missing citations or incomplete JSON', async () => {
  const rejected = { message: 'ASSIST_PROVIDER_FAILED' };
  for (const invalid of [
    { action: 'assign' }, { action: 'clarify' }, { articleId: null }, { articleId: 'wrong' },
    { groupId: 'wrong' }, { reason: '' }, { draft: ' ' }, { draft: 'a'.repeat(1201) },
    { draft: 'Please approve your MFA notification.' }, { draft: key }, { draft: 'https://example.org' },
    { draft: 'Please send your password.' }, { secret: 'unintended' },
  ]) {
    await assert.rejects(run('openai', async () => completion({ ...answer, ...invalid })), rejected);
  }
  await assert.rejects(run('openai', async () => completion(answer), { ...input, articles: [] }), rejected);
  await assert.rejects(run('openai', async () => completion(answer,'stop',null,'unexpected')), rejected);
  await assert.rejects(run('openai', async () => completion(answer, 'length')), rejected);
  await assert.rejects(run('openai', async () => completion(answer, 'stop', 'refused')), rejected);
  await assert.rejects(run('opencode-go', async () => completion({ ...answer, articleId: 'other' })), rejected);
  await assert.rejects(run('opencode-go', async () => completion({ ...answer, groupId: 'other' })), rejected);
});

test('failures do not leak secrets, retry, follow a redirect or accept arbitrary providers', async () => {
  const rejected = { message: 'ASSIST_PROVIDER_FAILED' };
  let calls = 0;
  const failure = async () => { calls++; throw new Error('Bad ' + key); };
  await assert.rejects(run('openai', failure), rejected);
  await assert.rejects(run('opencode-go', failure), rejected);
  await assert.rejects(run('https://example.test', failure), rejected);
  await assert.rejects(providerAdvice('openai', '', 'model', input, failure), rejected);
  assert.equal(calls, 2);
  for (const response of [
    Response.redirect('https://example.test/'),
    new Response(key, { status: 429 }), new Response(key), Response.json({ error: key }),
  ]) await assert.rejects(run('openai', async () => response), rejected);
});

test('article drafts omit unusable and unsafe lines and keep only public help text', () => {
  assert.equal(articleDraft('## Heading\n- **Restart** the VPN.\nFile another ticket.'), 'Restart the VPN.');
  assert.equal(articleDraft('## 見出し\n起票してください。\n認証通知を承認します。\nhttps://example.test'), '');
  assert.equal(articleDraft('password: secret\nPlease share your password.'), '');
});
