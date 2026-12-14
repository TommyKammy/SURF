import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reviewTerms, uncertainWords } from '../public/policy-ocr-checks.js';
import { cases } from '../local/policy-ocr/fixtures.mjs';
import { joinJapanese, score } from '../local/policy-ocr/metrics.mjs';
import { splitClauses } from '../src/policy-clauses.ts';

test('OCR reference terms occur in their own synthetic pages and page numbers are scored', () => {
  for (const sample of cases) {
    const body = sample.lines.join('\n');
    const reference = body + (sample.footer ?? '');
    assert.deepEqual(score(sample, reference).missing, [], sample.name);
    assert.equal(score(sample, body).errors, sample.footer?.length ?? 0);
  }
});

test('OCR scoring ignores whitespace and width but catches a single policy-changing character', () => {
  const sample = { lines: ['第12条 保存を禁止する。'], terms: ['第12条', '禁止する'] };
  const actual = '第 １２ 条 保存 を 茜 止 す る。';
  const result = score(sample, actual);
  assert.equal(result.errors, 1);
  assert.deepEqual(result.missing, ['禁止する']);
  assert.equal(splitClauses(actual)[0].article, '第12条');
  assert.equal(score(sample, '第 １２ 条 保存 を 禁 止 する。').errors, 0);
});

test('OCR term checks reject numeric substrings, dropped negations and inserted digits', () => {
  const sample = { lines: ['Section 2 Do not share. 30日'], terms: ['Section 2', 'Do not', '30日'] };
  const result = score(sample, 'Section 21 Do share. 130日');
  assert.deepEqual(result.missing, sample.terms);
  assert.equal(result.errors, 5);
  assert.equal(score({ lines: ['𠮷'] }, '').errors, 1);
});

test('the experimental space comparison preserves separate numbers, English words and line breaks', () => {
  assert.equal(joinJapanese('最長 7 日間 です 。'), '最長7日間です。');
  assert.deepEqual(reviewTerms('70日間').map(t=>t.text),['70日間']);
  assert.equal(splitClauses(joinJapanese('第 12 条 持 ち 出 し'))[0].article, '第12条');
  assert.equal(joinJapanese('保 存 し て は な ら な い\n30 日 以 内\n10 20 Do not'),
    '保存してはならない\n30日以内\n10 20 Do not');
});


test('word confidence flags stay in bounds, keep a zero score and exclude non-word rows', () => {
  const row = (level,confidence,x=20) => [level,1,1,1,1,1,x,50,10,20,confidence,'認証'].join('\t');
  const flags = uncertainWords([row(5,0),row(5,79.55),row(5,80),row(5,-1),row(4,40),
    row(5,5,99),row(5,1,-2),row(5,'')].join('\n'),100,200);
  assert.deepEqual(flags.map(f=>f.confidence),[0,79]);
  assert.deepEqual(flags[0],{text:'認証',confidence:0,x:0.2,y:0.25,w:0.1,h:0.1});
  assert.deepEqual(uncertainWords(null,1,1),[]);
});

test('review cues point at the current Japanese and English text including repeated numbers', () => {
  const text='📖 第十二条 ９０日 禁止する。30日未満にしてはならない。30日 Do not share. 12.5% 三十日';
  const terms=reviewTerms(text);
  assert.deepEqual(terms.map(t=>t.text),['第十二条','９０日','禁止する','30日','してはならない','30日','Do not','12.5%','三十日']);
  assert.deepEqual(terms.map(t=>text.slice(t.start,t.end)),terms.map(t=>t.text));
  assert.notEqual(terms[3].start,terms[5].start);
});
