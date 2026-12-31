// Explicit, bounded, paid development smoke test. No ticket DB, no raw
// provider responses, no retries. Exercise a synthetic coding support case.
import { defaultModels, efforts, knowledgeDraft, providerAdvice } from '../src/assist-provider.ts';
import { assistConfig } from './assist-config.mjs';
import { fixture } from './assist-fixture.mjs';

let config;
try {
  config = assistConfig();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
const knowledge = process.argv[2] === '--knowledge';
const selected = process.argv[knowledge ? 3 : 2];
if (process.argv.length > (knowledge ? 4 : 3) || (selected && !Object.hasOwn(defaultModels, selected))) {
  throw new Error('Usage: npm run assist:trial -- [--knowledge] [openai|opencode-go]');
}
for (const provider of selected ? [selected] : Object.keys(defaultModels)) {
  const model = defaultModels[provider];
  const report = { provider, model, effort: efforts[provider] };
  const started = performance.now();
  try {
    if (!config[provider]) throw Error();
    const request = async (url, init) => {
      const response = await fetch(url, init);
      report.http = response.status;
      if (response.ok) {
        const data = await response.clone().json();
        report.modelConfirmed = data.model === model || data.model?.startsWith(model + '-') === true;
        if (Number.isInteger(data.usage?.total_tokens)) report.tokens = data.usage.total_tokens;
      }
      return response;
    };
    if (knowledge) {
      const { title, body } = fixture.articles[0];
      const draft = await knowledgeDraft(provider, config[provider], model, {
        mode: 'improve', article: { title, body },
        resolution: 'npm ci の前に、現在のディレクトリに package-lock.json があることを確認します。',
      }, request);
      report.action = 'improve';
      report.steps = /npm ci[\s\S]*npm run build/.test(draft.body);
      report.addition = draft.body.includes('package-lock.json');
      if (!report.addition) process.exitCode = 1;
    } else {
      const answer = await providerAdvice(provider, config[provider], model, fixture, request);
      report.action = answer.action;
      report.citation = answer.articleId === fixture.articles[0].id;
      report.team = answer.groupId === 'app';
      report.steps = /npm ci[\s\S]*npm run build/.test(answer.draft);
      if (!report.citation || !report.team) process.exitCode = 1;
    }
    report.valid = true;
    if (!report.modelConfirmed || !report.steps) process.exitCode = 1;
  } catch {
    report.valid = false;
    if (!config[provider]) report.error = 'MISSING_KEY';
    else if (!report.http) report.error = 'NETWORK_OR_TIMEOUT';
    else report.error = report.http === 200 ? 'INVALID_RESULT' : 'HTTP_ERROR';
    process.exitCode = 1;
  }
  console.log(JSON.stringify({ ...report, elapsedMs: Math.round(performance.now() - started) }));
}
