import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markdown } from '../public/markdown.js';
import { analyzeMarkdown, analyzeRichDoc } from '../public/nobita-draft.js';
import { createDoc } from '../public/vendor/nobita/nobita.js';

test('only a bare fence at least as long as the opening fence ends a code block', () => {
  const body = ['手順', '```', '# 確認用', '````text', '- **例** <&>'];
  const source = ['- 一覧', '````text', ...body, '  `````  ', '', '注意事項'].join('\r\n');
  assert.equal(markdown(source),
    '<ul><li>一覧</li></ul><pre><code>手順\n```\n# 確認用\n````text\n- **例** &lt;&amp;&gt;</code></pre><p>注意事項</p>');
});

test('ordinary, empty and unclosed fenced blocks retain their boundaries', () => {
  assert.equal(markdown('```js\nx\n```\n```\n```\n````\n```\n# x'),
    '<pre><code>x</code></pre><pre><code></code></pre><pre><code>```\n# x</code></pre>');
});

test('inline code matches whole runs of the same length, including at the start of a line', () => {
  assert.equal(markdown('``A`B``'), '<p><code>A`B</code></p>');
  assert.equal(markdown('`A``B` and ``C`D``'), '<p><code>A``B</code> and <code>C`D</code></p>');
  assert.equal(markdown('``unfinished `ok`'), '<p>``unfinished <code>ok</code></p>');
  assert.equal(markdown('```a``b```\n次'), '<p><code>a``b</code></p><p>次</p>');
});

test('Nobita inline code round-trips delimiters of lengths 1–4 and significant spaces', () => {
  for (const value of ['AB', 'A`B', 'A``B', 'A```B', '`a', 'b`', '`', ' x ', '   ']) {
    const { blocks } = analyzeMarkdown('`abc`');
    blocks[0].text[0].text = value;
    const result = analyzeRichDoc(createDoc({ title: '', blocks }));
    assert.equal(result.safe, true, value);
    assert.equal(markdown(result.markdown), '<p><code>' + value + '</code></p>', value);
  }
});

test('code stays literal beside emphasis and inside headings and lists', () => {
  assert.equal(markdown('**太字****重要** **x * y**'),
    '<p><strong>太字</strong><strong>重要</strong> **x * y**</p>');
  assert.equal(markdown('**例 ``A`**B``** **未完'),
    '<p><strong>例 <code>A`**B</code></strong> **未完</p>');
  assert.equal(markdown('# **例** ``<a>`&**x**``\n1. `x` **次**'),
    '<h2><strong>例</strong> <code>&lt;a&gt;`&amp;**x**</code></h2><ol><li><code>x</code> <strong>次</strong></li></ol>');
});
