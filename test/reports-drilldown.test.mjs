import assert from 'node:assert/strict';
import { test } from 'node:test';

// public/routes/reports.js imports the browser shell at module load time.
// These match the small part of the DOM the shell touches during import.
function element() {
  return {
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    removeAttribute() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    replaceChildren() {},
    focus() {},
    classList: { add() {}, remove() {}, contains() { return false; } },
    dataset: {},
    style: {},
    hidden: false,
    textContent: '',
    innerHTML: '',
  };
}

const elements = new Map();
globalThis.document = {
  querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector, element());
    return elements.get(selector);
  },
  querySelectorAll() { return []; },
  documentElement: { dataset: {}, style: {}, lang: 'ja' },
  title: '',
  addEventListener() {},
};
globalThis.window = {
  matchMedia() { return { matches: false, addEventListener() {} }; },
  addEventListener() {},
};
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem() { return null; }, setItem() {} },
});
// Keep the shell's session channel inert so the test process can exit.
globalThis.BroadcastChannel = class {
  addEventListener() {}
  postMessage() {}
  close() {}
};

const {
  sliceDetail, sliceFilterHash, sliceList, slices,
} = await import('../public/routes/reports.js');

function metrics(overrides = {}) {
  return {
    count: 1,
    resolved_count: 0,
    unresolved_count: 1,
    mttr_hours: null,
    first_response: { met: 0, denominator: 0, achievement_percent: 0 },
    resolution: { met: 0, denominator: 0, achievement_percent: 0 },
    ...overrides,
  };
}

function fixture() {
  return {
    filters: {
      from: '2020-01-01T00:00:00.000Z',
      to: '2029-01-01T00:00:00.000Z',
      group_id: 'helpdesk',
      assignee_id: null,
      category: 'device',
    },
    byAssignee: [
      { assignee_id: 'agent', assignee_name: '青木 直樹', ...metrics() },
      { assignee_id: null, assignee_name: null, ...metrics() },
    ],
    byGroup: [{ group_id: 'helpdesk', group_name: 'ヘルプデスク', ...metrics() }],
    byCategory: [{ category: 'device', ...metrics() }],
  };
}

function params(hash) {
  return new URLSearchParams(hash.slice(hash.indexOf('?') + 1));
}

test('drilldown keeps group, assignee, category and period', () => {
  const report = fixture();
  const assigned = slices(report).find((slice) => slice.kind === 'assignee' && slice.row.assignee_id === 'agent');
  const selected = params(sliceFilterHash(report, assigned));
  assert.equal(selected.get('from'), report.filters.from);
  assert.equal(selected.get('to'), report.filters.to);
  assert.equal(selected.get('groupId'), 'helpdesk');
  assert.equal(selected.get('assigneeId'), 'agent');
  assert.equal(selected.get('category'), 'device');

  const category = slices(report).find((slice) => slice.kind === 'category');
  const narrowed = params(sliceFilterHash(report, category));
  assert.equal(narrowed.get('groupId'), 'helpdesk');
  assert.equal(narrowed.get('category'), 'device');
  assert.equal(narrowed.has('assigneeId'), false);
});

test('unassigned breakdown does not link to a different all-ticket filter', () => {
  const report = fixture();
  const unassigned = slices(report).find((slice) => slice.kind === 'assignee' && !slice.row.assignee_id);
  assert.deepEqual(unassigned.filter, {});
  assert.equal(sliceFilterHash(report, unassigned), '');
  const detail = sliceDetail(report, unassigned);
  assert.doesNotMatch(detail, /この条件で集計/);
  assert.doesNotMatch(detail, /href="#reports/);
});

test('zero-denominator breakdowns show 母数0件 instead of 0%', () => {
  const row = { category: 'other', ...metrics() };
  const detail = sliceDetail({ filters: {} }, {
    kind: 'category', id: 'category:other', label: 'その他', row, filter: { category: 'other' },
  });
  assert.match(detail, /母数0件/);
  assert.doesNotMatch(detail, /0%/);

  const list = sliceList({ byCategory: [row], byGroup: [], byAssignee: [] });
  assert.match(list, /初回応答 母数0件/);
  assert.match(list, /解決 母数0件/);
  assert.doesNotMatch(list, /初回応答 0%/);
  assert.doesNotMatch(list, /解決 0%/);
});

test('drilldown detail shows 全期間 and JST bounds instead of raw filter timestamps', () => {
  const slice = slices(fixture())[0];
  const all = sliceDetail({
    filters: { from: '1970-01-01T00:00:00.000Z', to: '9999-12-31T23:59:59.999Z' },
  }, slice);
  assert.match(all, /全期間/);
  assert.doesNotMatch(all, /1970-01-01|9999-12-31/);
  const bounded = sliceDetail({
    filters: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-23T14:59:59.999Z' },
  }, slice);
  const periodLine = bounded.slice(0, bounded.indexOf('</p>') + 4);
  assert.match(periodLine, /2026\/12\/01 09:00 〜 2026\/12\/23 23:59/);
  assert.doesNotMatch(periodLine, /\.000Z|\.999Z/);
  const tail = sliceDetail({
    filters: { from: '1970-01-01T00:00:00.000Z', to: '2026-12-23T14:59:59.999Z' },
  }, slice);
  assert.match(tail, /〜 2026\/12\/23 23:59/);
});

test('English operations report period header contains zero Japanese characters', async () => {
  const ui = await import('../public/ui.js');
  const governance = await import('../public/governance-ui.js');
  const japanese = /[\u3000-\u30ff\u4e00-\u9fff\uff00-\uffef]/;
  ui.setLanguage('en');
  try {
    const periods = [
      { from: '1970-01-01T00:00:00.000Z', to: '9999-12-31T23:59:59.999Z', label: 'All time' },
      { from: '2026-12-01T00:00:00.000Z', to: '9999-12-31T23:59:59.999Z', fromOnly: true },
      { from: '1970-01-01T00:00:00.000Z', to: '2026-12-23T14:59:59.999Z', toOnly: true },
      { from: '2026-12-01T00:00:00.000Z', to: '2026-12-23T14:59:59.999Z', both: true },
    ];
    for (const entry of periods) {
      const filters = { from: entry.from, to: entry.to };
      const period = governance.reportPeriod(filters);
      assert.doesNotMatch(period, japanese, period);
      if (entry.label) assert.equal(period, entry.label);
      if (entry.fromOnly) assert.match(period, /^From 2026\/12\/01 09:00$/);
      if (entry.toOnly) assert.match(period, /^Until 2026\/12\/23 23:59$/);
      if (entry.both) assert.match(period, /^2026\/12\/01 09:00 – 2026\/12\/23 23:59$/);
      const html = governance.renderOperationsReport({
        filters,
        summary: { target_count: 0, resolved_count: 0, unresolved_count: 0 },
        counts: { total: 0, unresolved: 0, resolved_total: 0, mttr_hours: null },
        sla: {
          first_response: { met: 0, denominator: 0, achievement_percent: 0, breached_open: 0, open: 0 },
          resolution: { met: 0, denominator: 0, achievement_percent: 0, breached_open: 0, open: 0 },
        },
        mttr: { sample: 0, hours: null }, byCategory: [], byGroup: [], byAssignee: [],
      });
      const header = /<p>([^<]*)<\/p>/.exec(html)?.[1] ?? '';
      assert.match(header, /Current ticket permissions · Saved SLA snapshots/);
      assert.doesNotMatch(header, japanese, header);
      assert.equal(header, `${period} · Current ticket permissions · Saved SLA snapshots`);
    }
  } finally {
    ui.setLanguage('ja');
  }
});

test('operations report rows also preserve the zero-denominator meaning', async () => {
  const ui = await import('../public/governance-ui.js');
  const html = ui.renderOperationsReport({
    filters: { from: 'A', to: 'B' },
    summary: { target_count: 1, resolved_count: 0, unresolved_count: 1 },
    counts: { total: 1, unresolved: 1, resolved_total: 0, mttr_hours: null },
    sla: {
      first_response: { met: 1, denominator: 1, achievement_percent: 100, breached_open: 0, open: 0 },
      resolution: { met: 1, denominator: 1, achievement_percent: 100, breached_open: 0, open: 0 },
    },
    mttr: { sample: 0, hours: null },
    byCategory: [{ category: 'other', ...metrics() }],
    byGroup: [],
    byAssignee: [],
  });
  assert.match(html, /SLA 初回 母数0件/);
  assert.match(html, /解決 母数0件/);
  assert.doesNotMatch(html, /SLA 初回 0%/);
  assert.doesNotMatch(html, /解決 0%/);
});
