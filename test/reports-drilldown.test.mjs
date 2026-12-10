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
