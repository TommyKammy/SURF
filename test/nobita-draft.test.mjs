import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  analyzeMarkdown,
  analyzeRichDoc,
} from '../public/nobita-draft.js';
import {
  blocksToMarkdown,
  createDoc,
  markdownToBlocks,
} from '../public/vendor/nobita/nobita.js';
import { articleEditor, draftPanel, knowledge } from '../public/views/knowledge.js';

const root = fileURLToPath(new URL('../', import.meta.url));

test('the one LF added by blocksToMarkdown is aligned to the D1 body convention', () => {
  const withoutLf = '# 見出し\n本文です。';
  const withLf = `${withoutLf}\n`;
  const a = analyzeMarkdown(withoutLf);
  const b = analyzeMarkdown(withLf);
  assert.equal(a.normalized, withoutLf);
  assert.equal(a.safe, true);
  assert.equal(a.requiresConfirmation, false);
  assert.equal(b.normalized, withLf);
  assert.equal(b.safe, true);
  assert.equal(b.requiresConfirmation, false);
});

test('author blank lines and CRLF are not silently normalized', () => {
  const blankLine = '# 手順\n\n本文です。';
  const crlf = '# 手順\r\n本文です。\r\n';
  const a = analyzeMarkdown(blankLine);
  const b = analyzeMarkdown(crlf);
  assert.equal(blankLine, '# 手順\n\n本文です。');
  assert.equal(a.safe, false);
  assert.equal(a.byteStable, false);
  assert.equal(a.normalized, '# 手順\n本文です。');
  assert.equal(b.safe, false);
  assert.equal(b.byteStable, false);
  assert.equal(b.normalized, '# 手順\n本文です。\n');
});

test('neighbouring paragraphs, quotes, and tables stay separate after saving', () => {
  const table = '| a | b |\n| --- | --- |\n| 1 | 2 |';
  for (const [one, two] of [['一つ目', '二つ目'], ['> 一つ目', '> 二つ目'], [table, table], [table, '| 縦線 | から始まる段落 |']]) {
    const markdown = `${one}\n\n${two}\n`;
    const { blocks } = markdownToBlocks(markdown);
    assert.equal(blocks.length, 2);
    const analysis = analyzeRichDoc(createDoc({ title: '', blocks }));
    assert.equal(analysis.markdown, markdown);
    assert.equal(analysis.blocks.length, 2);
    assert.equal(analysis.safe, true);
    assert.equal(analyzeMarkdown(markdown).safe, true);
  }
});

test('text that would come back as other formatting needs a confirmation', () => {
  const paragraph = (text) => ({ ...markdownToBlocks('x').blocks[0], text: [{ text }] });
  const child = { ...markdownToBlocks('- 親').blocks[0], children: [paragraph('子の一'), paragraph('子の二')] };
  for (const block of [...['a ~~b~~ c', '# 見出しではない', '- 項目ではない', '---', '末尾の改行\n'].map(paragraph), child]) {
    const analysis = analyzeRichDoc(createDoc({ title: '', blocks: [paragraph('前'), block, paragraph('後')] }));
    assert.equal(analysis.safe, false, JSON.stringify(block.text));
    assert.equal(analysis.requiresConfirmation, true);
    assert.ok(analysis.reasons.includes('保存して読み直すと、段落の区切りや書式が変わります。'));
  }
  const kept = analyzeRichDoc(createDoc({ title: '', blocks: [paragraph('**太字**と[括弧] '), paragraph('')] }));
  assert.equal(kept.safe, true);
});

test('lines that already open in the editor get no added blank line', () => {
  for (const markdown of ['一行目\n二行目\n', '本文\n| 縦線から始まる行\n', '> 引用\n> 続き\n', '- 項目\n本文\n']) {
    const analysis = analyzeMarkdown(markdown);
    assert.equal(analysis.normalized, markdown);
    assert.equal(analysis.safe, true);
  }
});

test('HTML is reported as unsafe and never opened in the rich editor', () => {
  const analysis = analyzeMarkdown('<div>raw HTML</div>\n');
  assert.equal(analysis.safe, false);
  assert.equal(analysis.requiresConfirmation, true);
  assert.ok(analysis.reasons.some((reason) => reason.includes('HTML')));
});

test('a canonical Markdown body round-trips without a loss warning', () => {
  const markdown = '# 見出し\n本文です。\n- 箇条書き\n';
  const blocks = markdownToBlocks(markdown).blocks;
  const canonical = blocksToMarkdown(createDoc({ title: '', blocks }), { title: false });
  const analysis = analyzeMarkdown(canonical);
  assert.equal(analysis.byteStable, true);
  assert.equal(analysis.safe, true);
  assert.equal(analysis.requiresConfirmation, false);
  assert.equal(analysis.normalized, canonical);
});

test('rich-only constructs require an explicit Markdown conversion', () => {
  const blocks = markdownToBlocks('# 見出し\n本文\n').blocks;
  blocks[0].props.align = 'center';
  const analysis = analyzeRichDoc(createDoc({ title: '下書き', blocks }));
  assert.equal(analysis.safe, false);
  assert.equal(analysis.requiresConfirmation, true);
  assert.ok(analysis.lossReasons.some((reason) => reason.includes('文字揃え')));
});

test('merged table cells and database blocks are not round-trippable', () => {
  const tableBlocks = markdownToBlocks('| a | b |\n| --- | --- |\n| 1 | 2 |\n').blocks;
  const table = tableBlocks[0].props.table;
  table.rows[0].cells[table.columns[0].id].colspan = 2;
  const tableAnalysis = analyzeRichDoc(createDoc({ title: '表', blocks: tableBlocks }));
  assert.equal(tableAnalysis.requiresConfirmation, true);
  assert.ok(tableAnalysis.lossReasons.some((reason) => reason.includes('セル結合')));

  const dbBlocks = markdownToBlocks('前書き\n').blocks;
  dbBlocks.push({ id: 'db-block', type: 'database', text: [], props: {}, children: [] });
  const dbAnalysis = analyzeRichDoc(createDoc({ title: 'DB', blocks: dbBlocks }));
  assert.equal(dbAnalysis.requiresConfirmation, true);
  assert.ok(dbAnalysis.lossReasons.some((reason) => reason.includes('データベース')));
});

test('the article editor exposes the lazy rich entry immediately before the body', () => {
  const html = articleEditor({
    id: 'article-1',
    title: '手順',
    category: 'IT/アカウント',
    body: '# 見出し\n本文です。\n',
    visibility: 'company',
    current_version: 3,
    published_version: 2,
  }, { rich: true });
  assert.match(html, /<form id="save-article"/);
  assert.match(html, /<textarea name="body"[^>]*># 見出し\n本文です。\n<\/textarea>/);
  assert.match(html, /data-rich-entry/);
  assert.match(html, /data-action="rich-draft"/);
  assert.ok(html.indexOf('data-rich-entry') < html.indexOf('<textarea name="body"'));
  assert.match(html, /id="markdown-preview"/);
  assert.match(html, /name="publication" value="publish"/);

  const newArticle = articleEditor({}, { rich: true });
  assert.match(newArticle, /data-rich-entry/);
  assert.ok(newArticle.indexOf('data-rich-entry') < newArticle.indexOf('<textarea name="body"'));
});

test('the personal draft editor places the rich entry immediately before the body too', () => {
  const html = draftPanel({
    id: 'draft-1',
    author_id: 'agent',
    status: 'draft',
    title: '手順',
    category: 'IT/アカウント',
    body: '# 見出し\n本文です。\n',
    visibility: 'company',
    department: null,
    version: 1,
  }, { user: { id: 'agent' }, reviewers: [] });
  assert.match(html, /<form id="draft-save"/);
  assert.match(html, /data-rich-entry/);
  assert.ok(html.indexOf('data-rich-entry') < html.indexOf('<textarea name="body"'));
});

test('the admin draft tab links article-management drafts to the article editor', () => {
  const html = knowledge(new URLSearchParams('mode=drafts'), [], true, false, false, '', {
    mode: 'drafts',
    staff: true,
    drafts: [
      { id: 'personal-draft', title: '個人下書き', category: 'IT', version: 1, status: 'draft' },
      { id: 'article-2', kind: 'article', title: '新しい下書き版', category: 'IT', version: 2, published_version: 1, status: 'draft' },
      { id: 'article-1', kind: 'article', title: '未公開記事', category: 'IT', version: 1, published_version: null, status: 'draft' },
    ],
  });
  assert.match(html, /href="#knowledge\?mode=drafts&draft=personal-draft"/);
  assert.doesNotMatch(html, /mode=drafts&draft=article-/);
  assert.match(html, /href="#edit\/article-2"/);
  assert.match(html, /href="#edit\/article-1"/);
  assert.match(html, /公開版 v1<\/small>/);
  assert.match(html, /記事管理 · 未公開<\/small>/);
});

test('the local vendor is the published MIT bundle', async () => {
  const manifest = JSON.parse(await readFile(`${root}vendor/manifest.json`, 'utf8'));
  const license = await readFile(`${root}public/vendor/licenses/nobita.txt`, 'utf8');
  const artifact = await readFile(`${root}public/vendor/nobita/nobita.js`);
  const sha256 = createHash('sha256').update(artifact).digest('hex');
  const output = manifest.outputs.find((item) => item.path === 'public/vendor/nobita/nobita.js');
  assert.ok(output);
  assert.equal(manifest.esbuild, '0.28.2');
  assert.equal(output.sha256, sha256);
  assert.equal(output.bytes, artifact.length);
  assert.deepEqual(output.exports, [
    'NobitaEditor',
    'blocksToMarkdown',
    'createDoc',
    'createEditor',
    'docToJSON',
    'ja',
    'markdownToBlocks',
  ]);
  assert.deepEqual(output.components.map((item) => `${item.name}@${item.version}`), [
    '@nobita-editor/core@0.2.0',
    '@nobita-editor/element@0.2.0',
  ]);
  assert.ok(output.components.every((item) => item.integrity.startsWith('sha512-')));
  assert.match(license, /MIT License/);
  assert.match(license, /Copyright \(c\) 2026 Tomoaki Kawada/);
});

test('the lazy client imports only the local vendor bundle', async () => {
  const source = await readFile(`${root}public/nobita-draft.js`, 'utf8');
  assert.match(source, /from '\.\/vendor\/nobita\/nobita\.js'/);
  assert.doesNotMatch(source, /https?:\/\//);
});
