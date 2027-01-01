import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkTestClassification } from '../local/ci-verify.mjs';
import { classifyTests, parseTapSummary, shardFiles, shardTotalInWorkflow } from './run-suite.mjs';

test('classifyTests partitions every test/*.test.mjs file into core, browser, or ocr without overlap', () => {
  const groups = classifyTests();
  assert.ok(groups.core.includes('test/automation.test.mjs'));
  assert.ok(groups.core.includes('test/ci-runner.test.mjs'));
  assert.ok(groups.browser.includes('test/incident-transfer.test.mjs'));
  assert.ok(groups.ocr.includes('test/policy-ocr-assist.test.mjs'));
  assert.ok(groups.ocr.includes('test/policy-ocr-compare.test.mjs'));
  assert.ok(groups.ocr.includes('test/policy-ocr-ui.test.mjs'));

  const union = [...groups.core, ...groups.browser, ...groups.ocr];
  assert.equal(union.length, groups.all.length);
  assert.equal(new Set(union).size, groups.all.length);
});

test('shardFiles deterministically partitions files across shards without dropping or duplicating entries', () => {
  const groups = classifyTests();
  for (const [suite, total] of [['core', 4], ['browser', 4], ['ocr', 3]]) {
    const shards = Array.from({ length: total }, (_, idx) => shardFiles(groups[suite], idx + 1, total));
    for (const shard of shards) assert.ok(shard.length > 0, `${suite} shard empty`);
    assert.deepEqual(shards.flat().sort(), [...groups[suite]].sort());
  }
  assert.throws(() => shardFiles(groups.core, 0, 2));
  assert.throws(() => shardFiles(groups.core, 3, 2));
});

// A CI workflow with the two sharded suites, written out so each case changes one thing.
function workflowWith({
  name = 3, command = 3, matrix = ['        shard: [1, 2, 3]'], suite = 'core',
} = {}) {
  const job = (id, title, total, lines, tests, count) => [
    `  ${id}:`, `    name: ${title} (\${{ matrix.shard }}/${total})`, '    strategy:', '      matrix:', ...lines,
    '    steps:', `      - run: node test/run-suite.mjs ${tests} --shard=\${{ matrix.shard }}/${count} --forbid-skip`, '',
  ];
  return [
    'name: CI', 'jobs:',
    ...job('test-core', 'Core Tests', name, matrix, suite, command),
    ...job('test-browser', 'Browser E2E', 4, ['        shard: [1, 2, 3, 4]'], 'browser', 4),
  ].join('\n');
}

test('the CI workflow runs every shard of each suite', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.equal(shardTotalInWorkflow(workflow, 'core'), 4);
  assert.equal(shardTotalInWorkflow(workflow, 'browser'), 4);
  assert.doesNotThrow(() => checkTestClassification());
  for (const list of ['[1, 2, 3]', '[1,2,3]', '[3, 2, 1]']) {
    assert.equal(shardTotalInWorkflow(workflowWith({ matrix: [`        shard: ${list}`] }), 'core'), 3, list);
  }
  const spaced = workflowWith({ matrix: ['', '        # every shard', '        shard:  [1, 2, 3]  # three', ''] });
  assert.equal(shardTotalInWorkflow(spaced, 'core'), 3);
  assert.equal(shardTotalInWorkflow(spaced.replaceAll('\n', '\r\n'), 'core'), 3);
  assert.equal(shardTotalInWorkflow(workflowWith().replaceAll('{{ matrix.shard }}', '{{matrix.shard}}'), 'core'), 3);
});

test('verification fails when the shards in the CI workflow do not cover a suite', () => {
  const shard = '        shard: [1, 2, 3]';
  const cases = [
    ['a shard is missing', { matrix: ['        shard: [1, 2]'] }],
    ['a shard is repeated', { matrix: ['        shard: [1, 2, 2]'] }],
    ['a shard is excluded', { matrix: [shard, '        exclude:', '          - shard: 3'] }],
    ['a shard is excluded after a blank line', { matrix: [shard, '', '        exclude:', '          - shard: 3'] }],
    ['a shard is excluded after a comment', { matrix: [shard, '# note', '        exclude:', '          - shard: 3'] }],
    ['a shard is excluded first', { matrix: ['        exclude:', '          - shard: 3', shard] }],
    ['a shard is added', { matrix: [shard, '        include:', '          - shard: 4'] }],
    ['the command has another total', { command: 4 }],
    ['the name has another total', { name: 2 }],
    ['the suite is not run', { suite: 'ocr' }],
  ];
  assert.doesNotThrow(() => checkTestClassification(workflowWith()));
  for (const [label, change] of cases) {
    assert.throws(() => checkTestClassification(workflowWith(change)), /CI (?:shards|job) for core/, label);
  }
});

test('parseTapSummary extracts final counts and skipped test entries', () => {
  const tap = [
    'TAP version 13',
    'ok 1 - passes normally',
    'ok 2 - browser test # SKIP Chrome not found',
    '1..2',
    '# tests 2',
    '# suites 0',
    '# pass 1',
    '# fail 0',
    '# cancelled 0',
    '# skipped 1',
    '# todo 0',
    '# duration_ms 12.34',
  ].join('\n');

  const { summary, skippedLines } = parseTapSummary(tap);
  assert.deepEqual(summary, {
    tests: 2,
    suites: 0,
    pass: 1,
    fail: 0,
    cancelled: 0,
    skipped: 1,
    todo: 0,
  });
  assert.equal(skippedLines.length, 1);
  assert.match(skippedLines[0], /# SKIP/);
});
