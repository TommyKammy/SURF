import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyTests, parseTapSummary, shardFiles } from './run-suite.mjs';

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
  for (const [suite, total] of [['core', 2], ['browser', 4], ['ocr', 3]]) {
    const shards = Array.from({ length: total }, (_, idx) => shardFiles(groups[suite], idx + 1, total));
    for (const shard of shards) assert.ok(shard.length > 0, `${suite} shard empty`);
    assert.deepEqual(shards.flat().sort(), [...groups[suite]].sort());
  }
  assert.throws(() => shardFiles(groups.core, 0, 2));
  assert.throws(() => shardFiles(groups.core, 3, 2));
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
