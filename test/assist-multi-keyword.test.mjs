import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';
import { client, settled } from '../local/assist-shadow-fixture.mjs';

let replyDecision;

before(async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../src/assist-auto-reply.ts', import.meta.url))],
    bundle: true, write: false, format: 'esm', target: 'es2023',
  });
  ({ replyDecision } = await import('data:text/javascript;base64,'
    + Buffer.from(bundle.outputFiles[0].contents).toString('base64')));
});

const ticket = (title, description = '') => ({
  id: 't1', version: 1, requester_id: 'requester', group_id: 'helpdesk', category: 'other',
  title, description, kind: 'incident', priority: 4, eligible: 1, assignee_id: null,
});

function decision(title, description, approvals) {
  const article = {
    id: 'target', version: 1, title: 'AlphaBeta PrinterGuide ResetTool',
    body: 'Run the documented steps.', score: 4,
  };
  return replyDecision(ticket(title, description), JSON.stringify(approvals), {
    decision: 'answer', articles: [article],
  });
}

test('multi-keyword matching is equivalent to one qualifying keyword and no other article match', () => {
  const keywords = ['AlphaBeta', 'PrinterGuide', 'ResetTool'];
  const subsets = [];
  for (let mask = 1; mask < 1 << keywords.length; mask++) {
    subsets.push(keywords.filter((_, index) => mask & (1 << index)));
  }
  const others = [[], ['DeltaBeta'], ['ZetaOther'], ['DeltaBeta', 'ZetaOther']];
  const titles = [
    'AlphaBeta PrinterGuide', 'PrinterGuide ResetTool', 'AlphaBeta ResetTool',
    'AlphaBeta PrinterGuide ResetTool', 'AlphaBeta', 'ResetTool',
    'DeltaBeta AlphaBeta', 'DeltaBeta PrinterGuide', 'ZetaOther AlphaBeta ResetTool',
    'DeltaBeta', 'NoMatch',
  ];
  const descriptions = ['', 'ZetaOther details', 'PrinterGuide details'];
  for (const title of titles) {
    for (const description of descriptions) {
      const text = (title + '\n' + description).toLowerCase();
      for (const selected of subsets) {
        for (const other of others) {
          const approvals = [
            { id: 'target', version: 1, keywords: selected },
            ...(other.length ? [{ id: 'other', version: 1, keywords: other }] : []),
          ];
          const result = decision(title, description, approvals);
          const qualifying = selected.some(keyword => {
            const single = decision(title, description, [
              { id: 'target', version: 1, keywords: [keyword] },
            ]);
            return single.outcome === 'reply' && single.reason === 'matched';
          });
          const otherMatches = other.some(keyword => text.includes(keyword.toLowerCase()));
          assert.equal(result.outcome === 'reply', qualifying && !otherMatches,
            JSON.stringify({ title, description, selected, other, result }));
        }
      }
      for (const keyword of keywords) {
        const legacy = decision(title, description, [
          { id: 'target', version: 1, keyword },
        ]);
        const current = decision(title, description, [
          { id: 'target', version: 1, keywords: [keyword] },
        ]);
        assert.deepEqual(current, legacy, JSON.stringify({ title, description, keyword }));
      }
    }
  }

  // Two keywords on one article are alternatives, never multiple articles.
  const same = decision('AlphaBeta PrinterGuide', '', [
    { id: 'target', version: 1, keywords: ['AlphaBeta', 'PrinterGuide'] },
  ]);
  assert.equal(same.outcome, 'reply');
  assert.equal(same.reason, 'matched');

  const otherArticle = decision('AlphaBeta DeltaBeta PrinterGuide', '', [
    { id: 'target', version: 1, keywords: ['AlphaBeta', 'PrinterGuide'] },
    { id: 'other', version: 1, keywords: ['DeltaBeta'] },
  ]);
  assert.equal(otherArticle.outcome, 'no_reply');
  assert.equal(otherArticle.reason, 'multiple_keywords');
});

test('reply settings and trial accept new or legacy selections, validate every keyword, and always save keywords', async (t) => {
  const app = await start({ assist: { enabled: true, openai: 'test-only', 'opencode-go': 'test-only' } });
  t.after(() => app.mf.dispose());
  const { api, request } = await client(app);
  const publish = async (title) => (await api('admin', 'articles', {
    title, body: '手順を実行します。', category: 'IT/開発', visibility: 'company', publication: 'publish',
  })).targetId;
  const a1 = await publish('MultiAlpha SharedTool GuideTool');
  const a2 = await publish('MultiBeta SharedTool');
  let saved = await api('admin', 'assist/auto-reply', {
    version: (await api('admin', 'assist/auto-reply')).version,
    provider: 'local', articles: [{ id: a1, version: 1, keyword: 'MultiAlpha' }],
  }, 'PUT');
  const expectedLegacy = [{ id: a1, version: 1, keywords: ['MultiAlpha'] }];
  assert.deepEqual(saved.articles, expectedLegacy);
  assert.equal('keyword' in saved.articles[0], false);
  const storedLegacy = await app.db.prepare(
    'SELECT articles FROM assist_reply_policies ORDER BY version DESC LIMIT 1').first();
  assert.deepEqual(JSON.parse(storedLegacy.articles), expectedLegacy);

  saved = await api('admin', 'assist/auto-reply', {
    version: saved.version, provider: 'local',
    articles: [{ id: a1, version: 1, keywords: ['MultiAlpha', 'GuideTool'] }],
  }, 'PUT');
  assert.deepEqual(saved.articles, [{ id: a1, version: 1, keywords: ['MultiAlpha', 'GuideTool'] }]);
  assert.deepEqual((await api('admin', 'assist/auto-reply')).articles, saved.articles);
  const stored = await app.db.prepare(
    'SELECT articles FROM assist_reply_policies ORDER BY version DESC LIMIT 1').first();
  assert.deepEqual(JSON.parse(stored.articles), [{ id: a1, version: 1, keywords: ['MultiAlpha', 'GuideTool'] }]);

  const invalid = [
    [{ id: a1, version: 1, keywords: [] }],
    [{ id: a1, version: 1, keywords: Array.from({ length: 9 }, (_, i) => `GuideTool${i}`) }],
    [{ id: a1, version: 1, keywords: ['MultiAlpha', 'multialpha'] }],
    [{ id: a1, version: 1, keywords: ['MultiAlpha', 'ｍｕｌｔｉａｌｐｈａ'] }],
    [{ id: a1, version: 1, keywords: ['SharedTool'] }, { id: a2, version: 1, keywords: ['SharedTool'] }],
    [{ id: a1, version: 1, keywords: ['MultiAlpha', 'MultiBeta'] }],
    [{ id: a1, version: 1, keyword: 'MultiAlpha', keywords: ['MultiAlpha'] }],
    [{ id: a1, version: 1 }],
    [{ id: a1, version: 1, keywords: ['MultiAlpha'], extra: true }],
  ];
  for (const articles of invalid) {
    const put = await request('admin', 'assist/auto-reply', {
      version: saved.version, provider: 'local', articles,
    }, 'PUT');
    assert.equal(put.status, 400, JSON.stringify({ method: 'PUT', articles }));
    const trial = await request('admin', 'assist/auto-reply-trial', {
      title: 'MultiAlpha SharedTool GuideTool', description: '手順を教えてください。',
      kind: 'incident', category: 'other', priority: 4, articles,
    }, 'POST');
    assert.equal(trial.status, 400, JSON.stringify({ method: 'trial', articles }));
  }
  assert.deepEqual((await api('admin', 'assist/auto-reply')).articles, saved.articles);

  const trial = (body) => request('admin', 'assist/auto-reply-trial', {
    kind: 'incident', category: 'other', priority: 4,
    title: 'MultiAlpha GuideTool', description: 'Please explain the procedure.',
    ...body,
  }, 'POST');
  const multi = await trial({ articles: [{ id: a1, version: 1, keywords: ['MultiAlpha', 'GuideTool'] }] });
  assert.equal(multi.status, 200, await multi.clone().text());
  const multiResult = await multi.json();
  assert.equal(multiResult.outcome, 'reply', JSON.stringify(multiResult));
  assert.equal(multiResult.reason, 'matched');
  assert.equal(multiResult.article.id, a1);
  const legacy = await trial({ articles: [{ id: a1, version: 1, keyword: 'GuideTool' }] });
  assert.equal(legacy.status, 200, await legacy.clone().text());
  assert.equal((await legacy.json()).outcome, 'reply');
});

test('trial and production agree for a multi-keyword selection', async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  const { api, request } = await client(app);
  const { targetId: id } = await api('admin', 'articles', {
    title: 'ParityAlpha GuideTool', body: '手順を実行します。', category: 'IT/開発',
    visibility: 'company', publication: 'publish',
  });
  const saved = await api('admin', 'assist/auto-reply', {
    version: (await api('admin', 'assist/auto-reply')).version, provider: 'local',
    articles: [{ id, version: 1, keywords: ['ParityAlpha', 'GuideTool'] }],
  }, 'PUT');
  assert.equal(saved.provider, 'local');
  const input = { title: 'ParityAlpha GuideTool', description: '手順を教えてください。' };
  const trial = await (await request('admin', 'assist/auto-reply-trial', {
    ...input, kind: 'incident', category: 'other', priority: 4,
    articles: [{ id, version: 1, keywords: ['ParityAlpha', 'GuideTool'] }],
  }, 'POST')).json();
  assert.equal(trial.outcome, 'reply');
  const { targetId: replied } = await api('requester', 'tickets', {
    ...input, kind: 'incident', category: 'other', impact: 1, urgency: 1, autoReply: 'local',
  });
  await settled(app.db, replied);
  const result = await api('requester', 'tickets/' + replied);
  assert.equal(result.replies.length, 1);
  assert.equal(result.replies[0].auto_reply, true);
  assert.equal(result.replies[0].body, trial.excerpt);

  const missInput = { title: 'ParityAlpha', description: '手順を教えてください。' };
  const missTrial = await (await request('admin', 'assist/auto-reply-trial', {
    ...missInput, kind: 'incident', category: 'other', priority: 4,
    articles: [{ id, version: 1, keywords: ['ParityAlpha', 'GuideTool'] }],
  }, 'POST')).json();
  assert.equal(missTrial.outcome, 'no_reply');
  const { targetId: missed } = await api('requester', 'tickets', {
    ...missInput, kind: 'incident', category: 'other', impact: 1, urgency: 1, autoReply: 'local',
  });
  await settled(app.db, missed);
  assert.equal((await api('requester', 'tickets/' + missed)).replies.length, 0);
});

test('legacy stored keyword rows work for reads, replies, dialogue, follow-up and re-evaluation', async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  const { api } = await client(app);
  const { targetId: articleId } = await api('admin', 'articles', {
    title: 'LegacyTypeScript TS2307 対処手順', body: '手順を実行します。', category: 'IT/開発',
    visibility: 'company', publication: 'publish',
  });
  const legacy = JSON.stringify([{ id: articleId, version: 1, keyword: 'LegacyTypeScript' }]);
  await app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at)
    VALUES (2,'local',?,?)`).bind(legacy, new Date().toISOString()).run();

  const settings = await api('admin', 'assist/auto-reply');
  assert.deepEqual(settings.articles, [{ id: articleId, version: 1, keywords: ['LegacyTypeScript'] }]);
  assert.equal('keyword' in settings.articles[0], false);

  const escalation = await api('admin', 'assist/escalation');
  await api('admin', 'assist/escalation', {
    version: escalation.version, provider: 'local', followUp: true,
    routes: [{ groupId: 'platform', keywords: ['LegacyTypeScript'] }],
  }, 'PUT');

  const { targetId: ticketId } = await api('requester', 'tickets', {
    title: 'LegacyTypeScript で TS2307 が発生します', description: '手順を教えてください。',
    kind: 'incident', category: 'other', impact: 1, urgency: 1, autoReply: 'local',
  });
  await settled(app.db, ticketId);
  const detail = await api('requester', 'tickets/' + ticketId);
  assert.equal(detail.replies.length, 1);
  assert.equal(detail.replies[0].auto_reply, true);
  assert.equal(detail.replies[0].citation.articleId, articleId);
  assert.equal(detail.replies[0].body, '手順を実行します。');

  const { targetId: dialogId } = await api('requester', 'tickets', {
    title: 'LegacyTypeScript の動作相談', description: '状況を確認したいです。',
    kind: 'incident', category: 'other', impact: 1, urgency: 1, autoReply: 'local', dialogue: true,
  });
  let question;
  for (let i = 0; i < 120; i++) {
    const { ticket } = await api('requester', 'tickets/' + dialogId);
    if (ticket.assist_dialog) {
      question = ticket.assist_dialog.question;
      break;
    }
    await wait(25);
  }
  assert.equal(question, 'symptom');

  const outcome = await api('requester', 'tickets/' + ticketId + '/assist/outcome', {
    version: detail.ticket.version, replyId: detail.replies[0].id, outcome: 'unresolved',
  });
  assert.equal(outcome.ticket.group_id, 'platform');

  // Re-evaluation after a revision falls back to the legacy prior keywords.
  await api('admin', 'articles/' + articleId, {
    version: 1, title: 'LegacyTypeScript TS2307 対処手順', body: '更新後の手順を実行します。',
    category: 'IT/開発', visibility: 'company', publication: 'publish',
  }, 'PATCH');
  await app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at)
    VALUES (3,'local',?,?)`).bind('[]', new Date().toISOString()).run();
  const view = await api('admin', 'reports/reply-effect?replyId=' + detail.replies[0].id);
  assert.equal(view.status, 'matched');
  assert.equal(view.before.body, '手順を実行します。');
  assert.equal(view.after.revision, 2);
  assert.equal(view.after.body, '更新後の手順を実行します。');
  assert.equal(view.after.enabled, false);
});
