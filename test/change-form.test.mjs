import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeForm, changePanel, changeRequest } from '../public/changes-ui.js';

function inputValue(html, name) {
  const match = new RegExp(`<input[^>]*name="${name}"[^>]*value="([^"]*)"`).exec(html);
  return match?.[1];
}

test('change form falls back to saved snapshot plan fields and escapes them', () => {
  const change = {
    id: 'change-1',
    version: 4,
    title: 'Saved change',
    risk: 'medium',
    plannedStart: '2026-12-09T00:15:42.123Z',
    plannedEnd: '2026-12-09T01:15:42.456Z',
    snapshot: {
      purpose: '目的 <script>alert(1)</script>',
      impact: '影響 & 範囲',
      implementationPlan: '実施 <b>計画</b>',
      testPlan: 'テスト計画',
      backoutPlan: '切戻し計画',
    },
  };
  const html = changeForm(change, { assets: [], tickets: [], owners: [] }, false);
  assert.match(html, /目的 &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /影響 &amp; 範囲/);
  assert.match(html, /実施 &lt;b&gt;計画&lt;\/b&gt;/);
  assert.match(html, /テスト計画/);
  assert.match(html, /切戻し計画/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});

test('change detail shows every saved plan field, including purpose and impact', () => {
  const html = changePanel({
    id: 'change-1', title: '計画', state: 'planning', risk: 'low',
    snapshot: {
      purpose: '目的 <b>本文</b>', impact: '影響の本文', implementationPlan: '実施の本文',
      testPlan: 'テストの本文', backoutPlan: '切戻しの本文',
    },
  });
  assert.match(html, /<dt>目的<\/dt><dd>目的 &lt;b&gt;本文&lt;\/b&gt;<\/dd>/);
  for (const [label, text] of [['影響', '影響の本文'], ['実施計画', '実施の本文'], ['テスト計画', 'テストの本文'], ['切戻し計画', '切戻しの本文']]) {
    assert.ok(html.includes(`<dt>${label}</dt><dd>${text}</dd>`), label);
  }
});

test('flat form values still take precedence and create keeps its defaults', () => {
  const html = changeForm({
    title: 'Flat title',
    purpose: 'flat purpose',
    snapshot: { title: 'Snapshot title', purpose: 'snapshot purpose' },
  }, {}, false);
  assert.match(html, /value="Flat title"/);
  assert.match(html, />flat purpose<\/textarea>/);
  assert.doesNotMatch(html, /Snapshot title/);
  assert.doesNotMatch(html, /snapshot purpose/);

  const created = changeForm({}, {}, true);
  assert.match(created, /<option value="low" selected>低<\/option>/);
  assert.doesNotMatch(created, /Original/);
});

test('hidden change assets stay hidden while visible values are preserved', () => {
  const html = changeForm({
    id: 'change-2',
    version: 1,
    assets: [
      { id: 'visible-asset', assetTag: 'CI-1', name: 'Visible <CI>' },
      { id: 'hidden-asset', assetTag: 'CI-SECRET', name: 'Hidden CI', canOpen: false },
    ],
    snapshot: {
      assets: [{ id: 'snapshot-hidden', assetTag: 'SNAPSHOT-SECRET', name: 'Hidden snapshot CI' }],
    },
  }, {
    assets: [{ id: 'visible-asset', assetTag: 'CI-1', name: 'Visible <CI>' }],
  }, false);
  assert.match(html, /CI-1 · Visible &lt;CI&gt;/);
  assert.doesNotMatch(html, /CI-SECRET/);
  assert.doesNotMatch(html, /SNAPSHOT-SECRET/);
});

test('unchanged datetime fields keep their saved seconds and milliseconds', () => {
  const change = {
    id: 'change-3',
    version: 7,
    plannedStart: '2026-12-09T00:15:42.123Z',
    plannedEnd: '2026-12-09T01:15:42.456Z',
    snapshot: {},
  };
  const html = changeForm(change, {}, false);
  const startOriginal = inputValue(html, 'plannedStartOriginal');
  const endOriginal = inputValue(html, 'plannedEndOriginal');
  assert.equal(startOriginal, change.plannedStart);
  assert.equal(endOriginal, change.plannedEnd);

  const unchanged = changeRequest('edit', {
    plannedStart: inputValue(html, 'plannedStart'),
    plannedStartOriginal: startOriginal,
    plannedEnd: inputValue(html, 'plannedEnd'),
    plannedEndOriginal: endOriginal,
  }, { id: change.id, version: change.version });
  assert.equal(unchanged.payload.plannedStart, change.plannedStart);
  assert.equal(unchanged.payload.plannedEnd, change.plannedEnd);

  const changedStart = '2026-12-10T11:30';
  const moved = changeRequest('edit', {
    plannedStart: changedStart,
    plannedStartOriginal: startOriginal,
    plannedEnd: inputValue(html, 'plannedEnd'),
    plannedEndOriginal: endOriginal,
  }, { id: change.id, version: change.version });
  assert.equal(moved.payload.plannedStart, new Date(changedStart).toISOString());
  assert.equal(moved.payload.plannedEnd, change.plannedEnd);
});
