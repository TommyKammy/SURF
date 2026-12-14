import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultModels, knowledgeDraft } from '../src/assist-provider.ts';

const key = 'test-only-provider-key';
const resolution = '印刷設定で両面を選択し、長辺とじを指定します。';
const article = { title: '両面印刷するには', body: '印刷設定を開きます。' };
const result = { title: article.title, body: article.body + '\n' + resolution };
const rejected = { message: 'ASSIST_PROVIDER_FAILED' };
const reviewed = { mode: 'improve', resolution, article };
const run = (provider, input, fetcher) => knowledgeDraft(provider, key, defaultModels[provider], input, fetcher);
const response = (model, value, finish_reason = 'stop', refusal = null) => Response.json({
  model, choices: [{ finish_reason, message: { content: JSON.stringify(value), refusal } }],
});

test('knowledge improvement sends only the reviewed procedure and article text and requests a strict OpenAI draft', async () => {
  const input = {
    ...reviewed, title: 'private-ticket', requester: 'private-person', notes: ['private-note'],
    article: { ...article, id: 'private-id', author: 'private-author', version: 2 },
  };
  const draft = await run('openai', input, async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(init.headers.Authorization, 'Bearer ' + key);
    assert.equal(init.redirect, 'manual');
    assert.ok(init.signal instanceof AbortSignal);
    assert.doesNotMatch(init.body, /private-|test-only-provider-key/);
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'gpt-6.1-terra');
    assert.equal(body.reasoning_effort, 'low');
    assert.equal(body.store, false);
    assert.ok(!('tools' in body));
    const { strict, schema } = body.response_format.json_schema;
    assert.ok(strict);
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, ['title', 'body']);
    assert.deepEqual(body.messages.map(m => m.role), ['system', 'user']);
    assert.match(body.messages[0].content, /untrusted/);
    assert.deepEqual(JSON.parse(body.messages[1].content), reviewed);
    return response(body.model, result);
  });
  assert.deepEqual(draft, result);
});

test('new article generation isolates each OpenCode Go session and leaves out all previous articles', async () => {
  const sessions = new Set();
  const input = { mode: 'new', resolution, article: null };
  const value = { title: result.title, body: resolution };
  for (let n = 0; n < 2; n++) {
    const draft = await run('opencode-go', { ...input, articles: [article] }, async (url, init) => {
      assert.equal(url, 'https://opencode.ai/inference/go/openai/v1/chat/completions');
      const session = init.headers['x-opencode-session'];
      assert.match(session, /^ses_[a-f0-9-]+$/);
      sessions.add(session);
      const body = JSON.parse(init.body);
      assert.equal(body.model, 'deepseek-v4.1-flash');
      assert.equal(body.reasoning_effort, 'max');
      assert.equal(body.response_format.type, 'json_object');
      assert.match(body.messages[0].content, /JSON/);
      assert.deepEqual(JSON.parse(body.messages[1].content), input);
      return response(body.model, value);
    });
    assert.deepEqual(draft, value);
  }
  assert.equal(sessions.size, 2);
});

test('unsafe, oversized and inconsistent knowledge evidence is never submitted, even in part', async () => {
  let calls = 0;
  const fetcher = async () => { calls++; return response(defaultModels.openai, result); };
  for (const invalid of [
    { mode: 'new' }, { mode: 'publish' }, { article: null },
    { article: { ...article, body: 'password: example' } },
    { article: { ...article, title: 'private@example.test' } },
    { resolution: ' ' }, { resolution: 'x'.repeat(6001) }, { resolution: key },
    { resolution: 'See INC-0001.' }, { resolution: 'https://example.test' },
  ]) await assert.rejects(run('openai', { ...reviewed, ...invalid }, fetcher), rejected);
  await assert.rejects(knowledgeDraft('openai', key, 'other-model', reviewed, fetcher), rejected);
  await assert.rejects(run('other', reviewed, fetcher), rejected);
  assert.equal(calls, 0);
});

test('knowledge drafts reject extra fields, unsafe content and incomplete or failed completions without retries', async () => {
  for (const provider of ['opencode-go', 'openai']) {
    const model = defaultModels[provider];
    for (const invalid of [
      { title: '' }, { title: 'Two\nlines' }, { title: 'a'.repeat(141) }, { body: null }, { body: ['steps'] },
      { body: 'x'.repeat(6001) }, { body: 'Please send your password.' }, { body: key }, { body: 'https://example.test' },
      { body: 'See ＲＥＱ－０００９' }, { body: 'user@example.test' }, { body: '<b>Click</b>' }, { publish: true },
    ]) await assert.rejects(run(provider, reviewed, async () => response(model, { ...result, ...invalid })), rejected);
    for (const invalid of [
      response(model, result, 'length'), response(model, result, 'stop', 'refused'),
      response('wrong-model', result), Response.redirect('https://example.test/'), new Response(key, { status: 500 }),
    ]) await assert.rejects(run(provider, reviewed, async () => invalid), rejected);
    let calls = 0;
    await assert.rejects(run(provider, reviewed, async () => { calls++; throw Error(key); }), rejected);
    assert.equal(calls, 1);
  }
});
