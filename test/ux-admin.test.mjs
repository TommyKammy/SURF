import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  approverPickerVisibility,
  autoFieldKey,
  autoItemId,
  autoStepKey,
  autoTaskKey,
  catalogDesignerDetailHtml,
  catalogDesignerPanelHtml,
} from '../public/catalog-designer.js';
import enWorkflows from '../public/locales/en-workflows.js';
import { browser, ok, site } from './company-helpers.mjs';
import { chromeAvailable, sleep } from './chrome.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

function definition(overrides = {}) {
  return {
    item_id: 'device-refresh',
    title: '端末の追加貸与（配線）',
    summary: '通常の申請',
    category: 'device',
    fulfillment_group_id: 'helpdesk',
    fields: [{ key: 'reason', label: '申請理由', type: 'textarea', required: true, maxLength: 200 }],
    workflow: {
      schema: 'surf.catalog.workflow',
      schemaVersion: 1,
      template: 'multi',
      steps: [
        { key: 'manager', title: '上長承認', kind: 'manager' },
        { key: 'owner', title: '部門責任者承認', kind: 'fixed', approver_id: 'service-owner' },
        { key: 'helpdesk', title: 'ヘルプデスク承認', kind: 'group', group_id: 'helpdesk' },
      ],
    },
    ...overrides,
  };
}

function stubDom() {
  const element = () => ({
    addEventListener() {}, removeEventListener() {}, setAttribute() {}, removeAttribute() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    dataset: {}, style: {}, textContent: '', innerHTML: '', hidden: false,
  });
  const documentElement = element();
  const previous = {
    document: globalThis.document, window: globalThis.window, location: globalThis.location, fetch: globalThis.fetch,
    BroadcastChannel: globalThis.BroadcastChannel,
  };
  globalThis.document = {
    querySelector: () => element(), querySelectorAll: () => [],
    getElementById: () => null, addEventListener() {}, documentElement,
  };
  globalThis.window = {
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {}, removeEventListener() {}, confirm: () => false,
  };
  globalThis.location = { hash: '#home' };
  globalThis.BroadcastChannel = class { addEventListener() {} postMessage() {} close() {} };
  return () => {
    if (previous.document === undefined) delete globalThis.document; else globalThis.document = previous.document;
    if (previous.window === undefined) delete globalThis.window; else globalThis.window = previous.window;
    if (previous.location === undefined) delete globalThis.location; else globalThis.location = previous.location;
    if (previous.fetch === undefined) delete globalThis.fetch; else globalThis.fetch = previous.fetch;
    if (previous.BroadcastChannel === undefined) delete globalThis.BroadcastChannel; else globalThis.BroadcastChannel = previous.BroadcastChannel;
  };
}

function mockAutomationData() {
  return {
    draft: { version: 2, rules: [], changed: false },
    published: {
      revision: 1, rules: [{ id: 'rule-1', name: '既存ルール' }],
      publishedBy: '管理者', publishedAt: '2026-12-20T00:00:00.000Z',
    },
    options: { groups: [], agents: [], labels: [], departments: [] },
    runs: [],
    revisions: [],
    limits: { rules: 20, appliedPerTicket: 10 },
  };
}

async function seedCatalogItem(s, admin, itemId, options = {}) {
  const created = await ok(await s.call('catalog-designer', admin, {
    itemId,
    title: options.title ?? itemId,
    summary: options.summary ?? '回帰確認のサービスです。',
    category: 'other',
    fulfillmentGroupId: 'helpdesk',
    fields: options.fields ?? [{ key: 'note', label: '内容', type: 'text', required: false, maxLength: 120 }],
    workflow: options.workflow ?? {
      schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
      steps: [{ key: 'owner', title: '責任者', kind: 'fixed', approver_id: 'service-owner' }],
    },
  }));
  if (options.publish !== false) {
    await ok(await s.call('catalog-designer/' + itemId + '/publish', admin, {
      draftVersion: created.draft.version, expectedRevision: 0,
    }));
  }
  return created;
}

test('UX-2 catalog designer renders five tabs, key-aware pickers and advanced sections', () => {
  const detail = catalogDesignerDetailHtml({
    item_id: 'device-refresh',
    draft: { version: 3, base_revision: 2, ...definition() },
    published: { revision: 2, ...definition() },
    revisions: [],
    diff: [],
  }, {
    users: [
      { id: 'service-owner', name: 'サービス責任者', staff: true },
      { id: 'requester', name: '依頼者', staff: false, role: 'requester' },
    ],
    groups: [{ id: 'helpdesk', name: 'ヘルプデスク', active: true }],
    categories: ['device'],
  });
  assert.match(detail, /role="tablist"/);
  for (const name of ['basics', 'fields', 'approval', 'tasks', 'review']) {
    assert.match(detail, new RegExp(`data-designer-tab="${name}"`));
    assert.match(detail, new RegExp(`data-designer-panel="${name}"`));
  }
  assert.match(detail, /data-designer-panel="basics"(?![^>]*hidden)/);
  assert.match(detail, /data-designer-panel="fields"[^>]*hidden/);
  assert.match(detail, /data-designer-panel="approval"[^>]*hidden/);
  assert.match(detail, /data-designer-panel="tasks"[^>]*hidden/);
  assert.match(detail, /data-designer-panel="review"[^>]*hidden/);
  assert.match(detail, /詳細設定（サービスID）/);
  assert.match(detail, /詳細設定（キー・承認者限定・表示条件）/);
  assert.match(detail, /詳細設定（キー）/);
  assert.match(detail, /承認後の作業/);
  assert.match(detail, /ビジュアルエディタを開く/);
  assert.match(detail, /data-designer="open-canvas"/);
  assert.match(detail, /data-designer-preview-section/);
  assert.match(detail, /data-designer-diff/);
  assert.match(detail, /data-designer-diff-section/);
  assert.match(detail, /data-manual-key="false"/);
});

test('UX-2 designer opens advanced options when visibleWhen or approvalOnly is configured', () => {
  const html = catalogDesignerPanelHtml({
    item_id: 'conditional',
    draft: definition({
      fields: [
        { key: 'scope', label: '利用場所', type: 'select', required: true, options: ['社内', '社外'] },
        {
          key: 'location', label: '社外の利用場所', type: 'text', required: true, maxLength: 80,
          visibleWhen: { field: 'scope', operator: 'equals', value: '社外' },
        },
        { key: 'note', label: '承認者メモ', type: 'textarea', required: false, maxLength: 200, approvalOnly: true },
      ],
    }),
    published: null,
  }, {
    users: [], groups: [{ id: 'helpdesk', name: 'ヘルプデスク', active: true }], categories: ['device'],
  });
  const advanced = [...html.matchAll(/<details class="designer-advanced" data-designer-advanced="field"([^>]*)>/g)]
    .map((match) => match[1].includes('open'));
  assert.deepEqual(advanced, [false, true, true]);
  assert.match(html, /初版を公開すると、承認後に自動生成する作業タスクをここで設定できます。/);
});

test('UX-2 approval pickers are visible only for the matching step kind', () => {
  assert.deepEqual(approverPickerVisibility('manager'), { approver: false, group: false });
  assert.deepEqual(approverPickerVisibility('fixed'), { approver: true, group: false });
  assert.deepEqual(approverPickerVisibility('group'), { approver: false, group: true });
  const html = catalogDesignerPanelHtml({
    item_id: 'device-refresh',
    draft: definition(),
    published: definition(),
  }, {
    users: [{ id: 'service-owner', name: 'サービス責任者', staff: true }],
    groups: [{ id: 'helpdesk', name: 'ヘルプデスク', active: true }],
    categories: ['device'],
  });
  assert.equal((html.match(/data-step-picker="approver" hidden/g) ?? []).length, 2);
  assert.equal((html.match(/data-step-picker="group" hidden/g) ?? []).length, 2);
  assert.equal((html.match(/data-prop="approver_id" disabled/g) ?? []).length, 2);
  assert.equal((html.match(/data-prop="group_id" disabled/g) ?? []).length, 2);
});

test('UX-2 auto-generated service, field, step and task keys stay valid and unique', () => {
  assert.equal(autoItemId('Device Setup', []), 'device-setup');
  assert.match(autoItemId('Device Setup', ['device-setup']), /^[a-z][a-z-]{1,39}$/);
  assert.notEqual(autoItemId('Device Setup', ['device-setup']), 'device-setup');
  const japaneseId = autoItemId('端末の追加貸与', []);
  assert.match(japaneseId, /^[a-z][a-z-]{1,39}$/);
  assert.notEqual(japaneseId, autoItemId('経費の精算', []));

  assert.equal(autoFieldKey('Device type', []), 'deviceType');
  assert.equal(autoFieldKey('1st device', []), 'field1stDevice');
  assert.notEqual(autoFieldKey('Device type', ['deviceType']), 'deviceType');
  assert.equal(autoFieldKey('利用場所', []), '');

  assert.equal(autoStepKey('Manager Approval', []), 'manager-approval');
  assert.match(autoStepKey('Manager Approval', ['manager-approval']), /^[a-z][a-z0-9-]{0,39}$/);
  assert.notEqual(autoStepKey('Manager Approval', ['manager-approval']), 'manager-approval');
  assert.equal(autoStepKey('上長承認', []), '');

  assert.equal(autoTaskKey('Prep account', []), 'prep-account');
  assert.equal(autoTaskKey('', [], 'task'), 'task');
  assert.match(autoTaskKey('', ['task'], 'task'), /^[a-z][a-z0-9-]*$/);
  assert.notEqual(autoTaskKey('', ['task'], 'task'), 'task');
  assert.equal(autoTaskKey('利用者作成', [], 'task-2'), 'task-2');

  for (const reserved of ['options', 'new', 'draft', 'publish', 'preview', 'validate', 'revisions', 'diff']) {
    const generated = autoItemId(reserved[0].toUpperCase() + reserved.slice(1), []);
    assert.notEqual(generated, reserved);
    assert.match(generated, /^[a-z][a-z-]{1,39}$/);
    assert.ok(!['options', 'new', 'draft', 'publish', 'preview', 'validate', 'revisions', 'diff'].includes(generated));
  }
  const firstCollision = autoItemId('Options', []);
  const secondCollision = autoItemId('Options', [firstCollision]);
  assert.notEqual(secondCollision, firstCollision);
  assert.match(secondCollision, /^[a-z][a-z-]{1,39}$/);
});

test('UX-2 legacy workflow tab keeps its explanation banner and English dictionary covers new UI', async () => {
  const source = await readFile(join(root, 'public/routes/workflows.js'), 'utf8');
  assert.match(source, /class="info-banner legacy-info"/);
  const banner = '簡易設定（上長 → 責任者・担当グループのみ変更）です。フォーム項目や多段承認を設定する場合は「フォーム・承認経路」タブをご利用ください。';
  assert.ok(source.includes(`t('${banner}')`));
  for (const key of [
    banner,
    '基本情報', 'フォーム項目', '承認経路', '承認後の作業', 'プレビュー・履歴', '編集セクション',
    '詳細設定（サービスID）', '詳細設定（キー・承認者限定・表示条件）', '詳細設定（キー）',
    '英小文字とハイフン（2〜40文字）。新規作成時はサービス名から自動入力されます。',
    '初版を公開すると、承認後に自動生成する作業タスクをここで設定できます。',
    '承認後の作業を読み込んでいます…', '作業テンプレートを保存しました。',
    '作業 {index}', '題名', '担当グループ', '完了の確認', '確認なし',
    '資産の回収（対象者の資産がなくなると完了できる）',
    'アカウントの停止（対象者の利用者が無効になると完了できる）',
    'ライセンスの回収（対象者の SaaS の席がなくなると完了できる）',
    '期日の基準', '承認日', '営業日（前はマイナス）', '手順メモ', 'この作業を削除',
    '対象者のメールアドレスの項目', 'なし',
    '退職のように既存の利用者が対象の場合に選びます。承認時に一致する利用者がいないと承認できません。資産の回収・アカウントの停止の確認に必要です。',
    '承認されると、作業チケットの下に作業ごとの子タスクを作ります。子タスクは依頼者に表示されず、依頼者は作業チケットで題名・状態・期日だけを見ます。期日は SLA の営業日カレンダーで数えます。',
    '＋ 作業を追加', '保存（v{revision} として公開）', '版の履歴', '作業', '初期データ',
    'フォームに反映して下書き保存', '保存しています…', '保存に失敗しました',
    'キャンバス内の「実行」は安全な模擬実行（シミュレーション）のみで、実際の申請や処理は作成しません。',
    '承認後の作業の未保存の変更は、このまま移動すると破棄されます。保存する場合は「編集を続ける」を選び、承認後の作業タブから保存してください。',
  ]) {
    assert.equal(typeof enWorkflows[key], 'string', key);
    assert.ok(enWorkflows[key].length > 0, key);
    assert.notEqual(enWorkflows[key], key, key);
  }
  const designer = await readFile(join(root, 'public/catalog-designer.js'), 'utf8');
  assert.match(designer, /data-canvas-action="apply-save"/);
  assert.match(designer, /フォームに反映して下書き保存/);
  assert.match(designer, /安全な模擬実行/);
});

test('UX-2 automation renders unified tabs and hides dead-end AI panels in company intake mode', async () => {
  const restore = stubDom();
  try {
    globalThis.fetch = async () => new Response(JSON.stringify(mockAutomationData()), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
    const automation = await import('../public/routes/automation.js');
    const core = await import('../public/core.js');

    core.state.user = { role: 'admin', company: 'alpha', incident_intake: true };
    core.state.params = new URLSearchParams('');
    const companyHtml = await automation.render();
    assert.match(companyHtml, /<nav class="tabs" aria-label="自動化の種別"/);
    assert.match(companyHtml, /href="#automation" aria-current="page"[^>]*>起票・振り分けルール</);
    assert.match(companyHtml, /href="#automation\?view=draflow">状態待機・自動案内</);
    assert.match(companyHtml, /カテゴリ別初期ルートは「<a href="#sla">SLA・ルーティング \(#sla\)<\/a>」、定期タスクは「<a href="#schedules">定期起票 \(#schedules\)<\/a>」で設定します。/);
    assert.match(companyHtml, /data-automation-company-note/);
    assert.doesNotMatch(companyHtml, /id="escalation"|id="auto-reply"|id="assist-mode"|AI 一次対応のモード/);
    assert.doesNotMatch(companyHtml, /依頼者への自動返信は「一次回答の自動返信」で設定します。/);
    assert.match(companyHtml, /ルールは最大 20 件、1回の操作で1件のチケットに適用するのは最大 10 件です。/);

    core.state.user = { role: 'admin' };
    core.state.params = new URLSearchParams('');
    const standardHtml = await automation.render();
    assert.doesNotMatch(standardHtml, /id="escalation"|id="auto-reply"|id="assist-mode"/);
    assert.match(standardHtml, /data-automation-ai-guide/);
    assert.match(standardHtml, /href="#assist"/);
    assert.match(standardHtml, /AI の自動返信・自動転送は「<a href="#assist">AI 運用<\/a>」で設定します。/);
    assert.match(standardHtml, /依頼者への自動返信は「AI 運用」で設定します。/);
    assert.doesNotMatch(standardHtml, /data-automation-company-note/);
    assert.doesNotMatch(standardHtml, /href="#automation\?view=draflow"/);

    core.state.user = { role: 'admin', company: 'alpha', incident_intake: true };
    core.state.params = new URLSearchParams('view=draflow');
    const draflowHtml = await automation.render();
    assert.match(draflowHtml, /href="#automation\?view=draflow" aria-current="page"[^>]*>状態待機・自動案内</);
    assert.match(draflowHtml, /id="draflow"/);
    assert.doesNotMatch(draflowHtml, /id="escalation"|id="auto-reply"/);

    let fetches = 0;
    globalThis.fetch = async () => {
      fetches += 1;
      return new Response(JSON.stringify(mockAutomationData()), { status: 200 });
    };
    core.state.user = { role: 'admin', company: 'alpha', incident_intake: true };
    core.state.params = new URLSearchParams('');
    automation.mount();
    assert.equal(fetches, 0);
  } finally {
    restore();
  }
});

test('UX-2 Draflow layout renders clickable rule list with badges, selection and plain-language guide', async () => {
  const restore = stubDom();
  try {
    const draflow = await import('../public/views/draflow.js');
    const source = await readFile(join(root, 'public/views/draflow.js'), 'utf8');
    const id1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const id2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const id3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const data = {
      catalog: {
        events: [{ id: 'waiting_user', label: '対応待ち' }, { id: 'open', label: '未対応' }],
        operations: [{ id: 'notice', label: '公開案内' }, { id: 'transition', label: '状態変更' }],
      },
      list: [
        { id: id1, event: 'waiting_user', operation: 'notice', revision: 2, published: 1, enabled: 1 },
        { id: id2, event: 'open', operation: 'transition', revision: 1, published: 0, enabled: 0 },
        { id: id3, event: 'waiting_user', operation: 'transition', revision: 3, published: 2, enabled: 0 },
      ],
      draft: { id: id1, revision: 2, event: 'waiting_user', operation: 'notice' },
      published: [{ definition: { revision: 2 } }],
      restoredFrom: null,
      enabled: true,
      jobs: [],
    };
    const html = draflow.draflowLayout(data);
    assert.match(html, /data-draflow-list/);
    assert.match(html, /<select id="df-select">/);
    assert.match(html, new RegExp(`<option value="${id1}" selected>`));
    assert.match(html, /<option value="new">＋ 新しい自動化<\/option>/);
    assert.match(html, new RegExp(`data-draflow-rule="${id1}" aria-current="true"`));
    assert.match(html, new RegExp(`data-draflow-rule="${id2}" aria-current="false"`));
    assert.match(html, /対応待ち → 公開案内/);
    assert.match(html, /未対応 → 状態変更/);
    assert.match(html, /公開中/);
    assert.match(html, /未公開/);
    assert.match(html, /停止中/);
    assert.match(html, /v2/);
    assert.match(html, /＋ 新しい自動化/);
    assert.match(html, /チケットが指定の状態に入ってから一定時間後に、自動案内や状態変更を実行します。途中で返信などがあると自動で取り消されます。/);
    assert.match(html, /公開案内を状態変更より先に処理し、同じ種類なら開始時の版を公開した順に処理します。/);
    assert.match(html, /class="draflow-rule-item active"/);
    assert.match(source, /setHash\(url\(target\)\)/);
    assert.match(source, /data-draflow-list/);
  } finally {
    restore();
  }
});

test('UX-2 Draflow rule list shows published metadata and a draft-change marker', async () => {
  const restore = stubDom();
  try {
    const draflow = await import('../public/views/draflow.js');
    const id1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const id2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const id3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const data = {
      catalog: {
        events: [{ id: 'waiting_user', label: '対応待ち' }, { id: 'open', label: '未対応' }],
        operations: [{ id: 'notice', label: '公開案内' }, { id: 'transition', label: '状態変更' }],
      },
      list: [
        {
          id: id1, event: 'open', operation: 'transition', revision: 2, published: 1, enabled: 1,
          published_event: 'waiting_user', published_operation: 'notice', published_revision: 1, draft_changed: true,
        },
        {
          id: id2, event: 'open', operation: 'transition', revision: 3, published: 2, enabled: 0,
          published_event: 'open', published_operation: 'transition', published_revision: 2, draft_changed: false,
        },
        {
          id: id3, event: 'open', operation: 'transition', revision: 1, published: 0, enabled: 0,
          published_event: null, published_operation: null, published_revision: null, draft_changed: false,
        },
      ],
      draft: { id: id1, revision: 2, event: 'open', operation: 'transition' },
      published: [{ definition: { id: id1, revision: 1, event: 'waiting_user', operation: 'notice' } }],
      restoredFrom: null,
      enabled: true,
      jobs: [],
    };
    const html = draflow.draflowLayout(data);
    const start = html.indexOf(`data-draflow-rule="${id1}"`);
    const end = html.indexOf('</button>', start);
    const activeRow = html.slice(start, end);
    assert.match(activeRow, /対応待ち → 公開案内/);
    assert.doesNotMatch(activeRow, /未対応 → 状態変更/);
    assert.match(activeRow, /公開中 v1 · 下書き変更あり/);
    assert.match(html, /停止中 v2/);
    assert.match(html, /未公開/);
  } finally {
    restore();
  }
});

test('UX-2 Draflow API keeps latest published metadata separate from draft edits', async (t) => {
  const s = await site(t, 'alpha', { intake: true });
  const admin = await s.login('admin');
  const initial = await ok(await s.call('automation/draflow', admin));
  const base = initial.draft;
  const published = {
    ...base, event: 'open', wait: undefined, operation: 'notice',
    arguments: { body: { value: 'published notice' } },
  };
  await ok(await s.call('automation/draflow/publish', admin, { id: base.id, version: 0, definition: published }));
  const afterPublish = await ok(await s.call('automation/draflow?id=' + base.id, admin));
  const publishedRow = afterPublish.list.find((entry) => entry.id === base.id);
  assert.equal(publishedRow.published_revision, 1);
  assert.equal(publishedRow.published_event, 'open');
  assert.equal(publishedRow.published_operation, 'notice');
  assert.equal(publishedRow.draft_changed, false);

  const changed = {
    ...afterPublish.draft, revision: afterPublish.draft.revision,
    event: 'open', wait: undefined, operation: 'transition',
    arguments: { state: { value: 'working' } },
  };
  await ok(await s.call('automation/draflow/save', admin, {
    id: base.id, version: afterPublish.version, definition: changed,
  }));
  const afterDraft = await ok(await s.call('automation/draflow?id=' + base.id, admin));
  const changedRow = afterDraft.list.find((entry) => entry.id === base.id);
  assert.equal(changedRow.published_event, 'open');
  assert.equal(changedRow.published_operation, 'notice');
  assert.equal(changedRow.event, 'open');
  assert.equal(changedRow.operation, 'transition');
  assert.equal(changedRow.draft_changed, true);
});

test('Chrome: catalog designer tabs, auto keys, approval pickers, canvas apply-save, validation and tasks',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const setValue = async (selector, value, kind = 'input') => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) throw new Error('missing ${selector.replace(/'/g, '')}');
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event(${JSON.stringify(kind)}, { bubbles: true }));
          return true;
        })()`);
      };
      const setField = async (selector, value) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) throw new Error('missing field');
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`);
      };

      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows'");
      await clickVisible('[data-designer=new]');
      await until("!!document.querySelector('.designer-editor')");

      const tabNames = await evaluate("[...document.querySelectorAll('[data-designer-tab]')].map((tab) => tab.dataset.designerTab).join(',')");
      assert.equal(tabNames, 'basics,fields,approval,tasks,review');
      for (const name of ['fields', 'approval', 'tasks', 'review', 'basics']) {
        await clickVisible(`[data-designer-tab="${name}"]`);
        await until(`document.querySelector('[data-designer-panel="${name}"]')?.hidden === false`);
        assert.equal(await evaluate(`document.querySelector('[data-designer-tab="${name}"]').getAttribute('aria-selected')`), 'true');
        assert.equal(await evaluate("document.querySelector('[data-designer-editor-actions]').hidden"), name === 'tasks');
      }
      await clickVisible('[data-designer-tab="tasks"]');
      assert.ok((await evaluate("document.querySelector('[data-designer-panel=\"tasks\"]').innerText")).includes('初版を公開すると、承認後に自動生成する作業タスクをここで設定できます。'));

      await clickVisible('[data-designer-tab="basics"]');
      await setField('[data-designer-panel="basics"] [data-prop="title"]', 'Device Setup');
      await setField('[data-designer-panel="basics"] [data-prop="summary"]', 'Setup a new device for a joiner.');
      await until("document.querySelector('[data-designer-panel=\"basics\"] [data-prop=\"item_id\"]').value === 'device-setup'");
      assert.equal(await evaluate("document.querySelector('[data-designer-advanced=\"item-id\"] summary').textContent"), '詳細設定（サービスID）');

      await clickVisible('[data-designer-tab="fields"]');
      const fieldCount = await evaluate("document.querySelectorAll('[data-designer-fields] [data-field-index]').length");
      await clickVisible('[data-designer=add-field]');
      await until(`document.querySelectorAll('[data-designer-fields] [data-field-index]').length === ${fieldCount + 1}`);
      const generatedKey = await evaluate("document.querySelector('[data-designer-fields] [data-field-index]:last-child [data-prop=\"key\"]').value");
      assert.match(generatedKey, /^[a-z][a-zA-Z0-9]*$/);
      await setField('[data-designer-fields] [data-field-index]:last-child [data-prop="label"]', 'Device type');
      await until("document.querySelector('[data-designer-fields] [data-field-index]:last-child [data-prop=\"key\"]').value === 'deviceType'");
      const newField = '[data-designer-fields] [data-field-index]:last-child';
      await evaluate(`document.querySelector(${JSON.stringify(newField + ' details.designer-advanced')}).open = true`);
      await setField(`${newField} [data-prop="type"]`, 'select');
      await until(`!!document.querySelector('${newField} [data-prop="options"]')`);
      assert.equal(await evaluate(`document.querySelector('${newField} [data-prop="key"]').value`), 'deviceType');
      assert.equal(await evaluate(`document.querySelector('${newField} [data-prop="key"]').dataset.manualKey`), 'false');
      await setField(`${newField} [data-prop="options"]`, 'Laptop\nDesktop');
      await setField(`${newField} [data-prop="type"]`, 'multiselect');
      await until(`!!document.querySelector('${newField} [data-prop="maxSelections"]')`);
      await setField(`${newField} [data-prop="key"]`, 'customKey');
      await setField(`${newField} [data-prop="type"]`, 'select');
      await until(`!!document.querySelector('${newField} [data-prop="options"]')`);
      assert.equal(await evaluate(`document.querySelector('${newField} [data-prop="key"]').value`), 'customKey');
      assert.equal(await evaluate(`document.querySelector('${newField} [data-prop="key"]').dataset.manualKey`), 'true');
      assert.equal(await evaluate(`document.querySelector(${JSON.stringify(newField + ' details.designer-advanced')}).open`), true);
      await setField(`${newField} [data-prop="type"]`, 'number');
      await until(`!!document.querySelector('${newField} [data-prop="min"]')`);
      assert.equal(await evaluate(`document.querySelector('${newField} [data-prop="key"]').value`), 'customKey');
      assert.equal(await evaluate(`document.querySelector('${newField} [data-prop="key"]').dataset.manualKey`), 'true');
      assert.equal(await evaluate(`document.querySelector(${JSON.stringify(newField + ' details.designer-advanced')}).open`), true);
      await setField(`${newField} [data-prop="type"]`, 'text');
      await until(`!!document.querySelector('${newField} [data-prop="maxLength"]')`);
      await setField(`${newField} [data-prop="key"]`, 'deviceType');
      assert.equal(await evaluate(`document.querySelector('${newField} [data-prop="key"]').dataset.manualKey`), 'true');

      await clickVisible('[data-designer-tab="approval"]');
      const step = '[data-designer-steps] [data-step-index]';
      const pickerState = () => evaluate(`(() => {
        const node = document.querySelector('${step}');
        const approver = node.querySelector('[data-step-picker="approver"]');
        const group = node.querySelector('[data-step-picker="group"]');
        return {
          approverHidden: approver.hidden, groupHidden: group.hidden,
          approverDisabled: node.querySelector('[data-prop="approver_id"]').disabled,
          groupDisabled: node.querySelector('[data-prop="group_id"]').disabled,
        };
      })()`);
      assert.deepEqual(await pickerState(), {
        approverHidden: false, groupHidden: true, approverDisabled: false, groupDisabled: true,
      });
      await setField(`${step} [data-prop="kind"]`, 'manager');
      assert.deepEqual(await pickerState(), {
        approverHidden: true, groupHidden: true, approverDisabled: true, groupDisabled: true,
      });
      await setField(`${step} [data-prop="kind"]`, 'group');
      assert.deepEqual(await pickerState(), {
        approverHidden: true, groupHidden: false, approverDisabled: true, groupDisabled: false,
      });
      await setField(`${step} [data-prop="kind"]`, 'fixed');
      assert.deepEqual(await pickerState(), {
        approverHidden: false, groupHidden: true, approverDisabled: false, groupDisabled: true,
      });
      assert.match(await evaluate("document.querySelector('[data-designer-steps]').innerText"), /詳細設定（キー）/);

      await clickVisible('.designer-editor > .designer-toolbar [data-designer="open-canvas"]');
      await until("!!document.querySelector('[data-canvas-host]')");
      await until("!!document.querySelector('[data-designer=canvas-apply-save]') && !document.querySelector('[data-designer=canvas-apply-save]').disabled");
      assert.match(await evaluate("document.querySelector('.designer-canvas-dialog').innerText"), /安全な模擬実行/);
      await evaluate("document.querySelector('[data-designer=canvas-apply-save]').click()");
      await until("!document.querySelector('.designer-canvas-dialog')");
      const saved = await ok(await s.call('catalog-designer/device-setup', admin));
      assert.equal(saved.item.draft.fields.some((field) => field.key === 'deviceType' && field.label === 'Device type'), true);
      assert.ok(saved.item.draft.workflow.canvas?.positions);
      assert.equal(saved.item.draft.workflow.steps.length, 1);

      // Invalid label in the fields tab must switch from basics to fields and highlight/focus it.
      await clickVisible('[data-designer-tab="fields"]');
      const labelSelector = '[data-designer-fields] [data-field-index] [data-prop="label"]';
      await setField(labelSelector, '');
      await clickVisible('[data-designer-tab="basics"]');
      await until("document.querySelector('[data-designer-tab=\"basics\"]').getAttribute('aria-selected') === 'true'");
      await evaluate("document.querySelector('[data-designer-form=editor] button[type=submit]').click()");
      await until("document.querySelector('[data-designer-tab=\"fields\"]').getAttribute('aria-selected') === 'true' && document.querySelector('[data-designer-panel=\"fields\"]').hidden === false");
      const invalidState = await evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(labelSelector)});
        return {
          active: document.activeElement === el,
          aria: el.getAttribute('aria-invalid'),
          invalid: el.classList.contains('designer-invalid'),
          error: document.querySelector('[data-designer-error]').textContent,
        };
      })()`);
      assert.equal(invalidState.active, true);
      assert.equal(invalidState.aria, 'true');
      assert.equal(invalidState.invalid, true);
      assert.match(invalidState.error, /項目名/);
      await setField(labelSelector, '申請理由');

      // Publish so the tasks tab can load the fulfillment template editor.
      const draft = await ok(await s.call('catalog-designer/device-setup', admin));
      await ok(await s.call('catalog-designer/device-setup/publish', admin, {
        draftVersion: draft.item.draft.version, expectedRevision: 0,
      }));
      await cdp.send('Page.navigate', { url: s.origin + '/#workflows?id=device-setup' });
      await until("!!document.querySelector('.designer-editor')");
      await clickVisible('[data-designer-tab="tasks"]');
      await until("!!document.querySelector('[data-designer-form=tasks]')");

      await clickVisible('[data-designer=add-task]');
      await until("document.querySelectorAll('[data-designer-task-rows] [data-task-row]').length === 1");
      assert.equal(await evaluate("document.querySelector('[data-designer-task-rows] [data-task-row] legend').innerText.trim()"), '作業 1');
      const taskKey = await evaluate("document.querySelector('[data-designer-task-rows] [data-task-row] [data-name=\"key\"]').value");
      assert.match(taskKey, /^[a-z][a-z0-9-]*$/);
      await setField('[data-designer-task-rows] [data-task-row] [data-name="title"]', 'Prepare account');
      await until("document.querySelector('[data-designer-task-rows] [data-task-row] [data-name=\"key\"]').value === 'prepare-account'");
      await evaluate("document.querySelector('[data-designer-form=tasks] button[type=submit]').click()");
      await until("document.querySelector('[data-designer-form=tasks]')?.dataset.revision === '1'");
      const template = await ok(await s.call('fulfillment-templates/device-setup', admin));
      assert.equal(template.revision, 1);
      assert.equal(template.template.tasks.length, 1);
      assert.equal(template.template.tasks[0].key, 'prepare-account');
      assert.equal(template.template.tasks[0].title, 'Prepare account');

      // Unsaved task edits keep the shared dirty chip and trigger the leave guard.
      await setField('[data-designer-task-rows] [data-task-row] [data-name="title"]', 'Prepare account updated');
      await until("!!document.querySelector('[data-designer-unsaved]') && !document.querySelector('[data-designer-unsaved]').hidden");
      await evaluate("location.hash='#home'");
      await until("!!document.querySelector('[data-designer-choice=\"cancel\"]')");
      await evaluate("document.querySelector('[data-designer-choice=\"cancel\"]').click()");
      await until("location.hash.startsWith('#workflows') && !!document.querySelector('[data-designer-form=tasks]')");
      assert.equal(await evaluate("document.querySelector('[data-designer-task-rows] [data-task-row] [data-name=\"title\"]').value"), 'Prepare account updated');
    });
  });

test('Chrome: UX-2 task edits stay local across draft saves, publish, discard, restore and leave guard',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const setField = async (selector, value) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      };
      const fulfillmentPuts = [];
      cdp.on('Network.requestWillBeSent', ({ request }) => {
        if (request.method === 'PUT' && request.url.includes('/api/v1/fulfillment-templates/')) fulfillmentPuts.push(request.url);
      });
      await cdp.send('Network.enable');
      const beforeUnload = async () => evaluate(`(() => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      })()`);
      const seed = await ok(await s.call('catalog-designer', admin, {
        itemId: 'task-regression',
        title: '作業回帰',
        summary: '作業テンプレートの回帰確認です。',
        category: 'other',
        fulfillmentGroupId: 'helpdesk',
        fields: [{ key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 }],
        workflow: {
          schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
          steps: [{ key: 'owner', title: '責任者', kind: 'fixed', approver_id: 'service-owner' }],
        },
      }));
      await ok(await s.call('catalog-designer/task-regression/publish', admin, {
        draftVersion: seed.draft.version, expectedRevision: 0,
      }));
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows?id=task-regression'");
      await until("!!document.querySelector('.designer-editor')");
      await clickVisible('[data-designer-tab="tasks"]');
      await until("document.querySelector('[data-designer-form=tasks]')?.dataset.revision === '0'");
      assert.equal(await beforeUnload(), false);

      await clickVisible('[data-designer=add-task]');
      await until("document.querySelectorAll('[data-designer-task-rows] [data-task-row]').length === 1");
      assert.equal(await evaluate("document.querySelector('[data-designer-task-rows] [data-task-row] legend').innerText.trim()"), '作業 1');
      await setField('[data-designer-task-rows] [data-task-row] [data-name="title"]', 'Prepare account');
      await clickVisible('[data-designer=add-task]');
      await until("document.querySelectorAll('[data-designer-task-rows] [data-task-row]').length === 2");
      assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-designer-task-rows] [data-task-row] legend')].map((el) => el.innerText.trim())"), ['作業 1', '作業 2']);
      await setField('[data-designer-task-rows] [data-task-row]:last-child [data-name="title"]', 'Grant access');
      await clickVisible('[data-designer-task-rows] [data-task-row]:first-child [data-designer="remove-task"]');
      await until("document.querySelectorAll('[data-designer-task-rows] [data-task-row]').length === 1");
      assert.equal(await evaluate("document.querySelector('[data-designer-task-rows] [data-task-row] legend').innerText.trim()"), '作業 1');
      await evaluate("document.querySelector('[data-designer-form=tasks] button[type=submit]').click()");
      await until("document.querySelector('[data-designer-form=tasks]')?.dataset.revision === '1'");
      assert.equal(fulfillmentPuts.length, 1);
      const saveState = await ok(await s.call('fulfillment-templates/task-regression', admin));
      assert.equal(saveState.revision, 1);
      assert.equal(saveState.template.tasks[0].key, 'grant-access');
      assert.equal(await beforeUnload(), false);

      await setField('[data-designer-task-rows] [data-task-row] [data-name="title"]', 'Locked edit');
      await until("!!document.querySelector('[data-designer-unsaved]') && !document.querySelector('[data-designer-unsaved]').hidden");
      assert.equal(await beforeUnload(), true);

      await evaluate(`(() => {
        window.__realFetch = window.fetch;
        window.__heldStarted = false;
        window.fetch = async (...args) => {
          const [input, init] = args;
          const url = typeof input === 'string' ? input : input.url;
          const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
          if (method === 'PUT' && url.includes('/api/v1/fulfillment-templates/')) {
            window.__heldStarted = true;
            await new Promise((resolve) => { window.__releaseHeld = resolve; });
            return new Response(JSON.stringify({ message: '保存に失敗しました' }), { status: 500, headers: { 'content-type': 'application/json' } });
          }
          return window.__realFetch(...args);
        };
      })()`);
      await evaluate("document.querySelector('[data-designer-form=tasks] button[type=submit]').click()");
      await until("window.__heldStarted === true && document.querySelector('[data-designer-form=tasks]')?.getAttribute('aria-busy') === 'true'");
      assert.equal(await evaluate("[...document.querySelectorAll('[data-designer-form=tasks] input, [data-designer-form=tasks] select, [data-designer-form=tasks] textarea, [data-designer-form=tasks] button')].every((el) => el.disabled)"), true);
      await evaluate("window.__releaseHeld()");
      await until("document.querySelector('[data-designer-form=tasks]')?.getAttribute('aria-busy') !== 'true' && document.querySelector('[data-designer-tasks-error]')?.textContent.includes('保存に失敗しました')");
      assert.equal(await evaluate("document.querySelector('[data-designer-task-rows] [data-task-row] [data-name=\"title\"]').value"), 'Locked edit');
      assert.equal(await evaluate("[...document.querySelectorAll('[data-designer-form=tasks] input, [data-designer-form=tasks] select, [data-designer-form=tasks] textarea, [data-designer-form=tasks] button')].every((el) => !el.disabled)"), true);
      await evaluate("window.fetch = window.__realFetch; delete window.__realFetch; delete window.__releaseHeld;");
      const failedTemplate = await ok(await s.call('fulfillment-templates/task-regression', admin));
      assert.equal(failedTemplate.revision, 1);

      // Tasks-only leave guard warns about discarded task edits and never auto-publishes tasks.
      await evaluate("location.hash='#home'");
      await until("!!document.querySelector('[data-designer-tasks-discard-warning]')");
      assert.match(await evaluate("document.querySelector('[data-designer-tasks-discard-warning]').innerText"), /破棄/);
      await evaluate("document.querySelector('[data-designer-choice=\"cancel\"]').click()");
      await until("location.hash.startsWith('#workflows') && !!document.querySelector('[data-designer-form=tasks]')");

      // Catalog draft save must only save the draft and keep the live tasks DOM and dirty baseline.
      await setField('[data-designer-panel="basics"] [data-prop="title"]', '作業回帰 改');
      await evaluate("document.querySelector('[data-designer-form=tasks]').__preserveMarker = 'keep'; window.__taskFormRef = document.querySelector('[data-designer-form=tasks]')");
      await evaluate("document.querySelector('[data-designer-form=editor] button[type=submit]').click()");
      await until("document.querySelector('.designer-chip.draft')?.innerText.includes('下書き v1') && !!document.querySelector('[data-designer-form=tasks]')");
      assert.equal(await evaluate("document.querySelector('[data-designer-form=tasks]') === window.__taskFormRef"), true);
      assert.equal(await evaluate("document.querySelector('[data-designer-form=tasks]').__preserveMarker"), 'keep');
      assert.equal(await evaluate("document.querySelector('[data-designer-task-rows] [data-task-row] [data-name=\"title\"]').value"), 'Locked edit');
      assert.equal(await evaluate("!document.querySelector('[data-designer-unsaved]').hidden"), true);
      assert.equal(fulfillmentPuts.length, 1);
      assert.equal((await ok(await s.call('fulfillment-templates/task-regression', admin))).revision, 1);

      // Canvas apply-save also never touches the fulfillment template and preserves tasks DOM.
      await clickVisible('.designer-editor > .designer-toolbar [data-designer="open-canvas"]');
      await until("!!document.querySelector('[data-designer=canvas-apply-save]') && !document.querySelector('[data-designer=canvas-apply-save]').disabled");
      await evaluate("document.querySelector('[data-designer=canvas-apply-save]').click()");
      await until("!document.querySelector('.designer-canvas-dialog') && document.querySelector('.designer-chip.draft')?.innerText.includes('下書き v2')");
      assert.equal(await evaluate("document.querySelector('[data-designer-form=tasks]') === window.__taskFormRef"), true);
      assert.equal(await evaluate("document.querySelector('[data-designer-task-rows] [data-task-row] [data-name=\"title\"]').value"), 'Locked edit');
      assert.equal(fulfillmentPuts.length, 1);
      assert.equal((await ok(await s.call('fulfillment-templates/task-regression', admin))).revision, 1);

      // Publishing, discarding and restoring preserve unsaved task inputs and dirty baseline.
      await clickVisible('[data-designer="publish"]');
      await until("!!document.querySelector('[data-designer-choice=\"publish\"]')");
      await evaluate("document.querySelector('[data-designer-choice=\"publish\"]').click()");
      await until("document.querySelector('.designer-chip.published')?.innerText.includes('公開中 v2') && !!document.querySelector('[data-designer-form=tasks]')");
      assert.equal(await evaluate("document.querySelector('[data-designer-task-rows] [data-task-row] [data-name=\"title\"]').value"), 'Locked edit');
      assert.equal(await evaluate("!document.querySelector('[data-designer-unsaved]').hidden"), true);
      assert.equal(fulfillmentPuts.length, 1);

      await evaluate("document.querySelector('[data-designer-form=editor] button[type=submit]').click()");
      await until("document.querySelector('.designer-chip.draft')?.innerText.includes('下書き v1')");
      await evaluate("window.confirm = () => true");
      await clickVisible('[data-designer="discard"]');
      await until("!document.querySelector('.designer-chip.draft') && !!document.querySelector('[data-designer-form=tasks]')");
      assert.equal(await evaluate("document.querySelector('[data-designer-task-rows] [data-task-row] [data-name=\"title\"]').value"), 'Locked edit');
      assert.equal(await evaluate("!document.querySelector('[data-designer-unsaved]').hidden"), true);
      assert.equal(fulfillmentPuts.length, 1);

      await clickVisible('[data-designer-tab="review"]');
      await clickVisible('[data-designer="restore-draft"]');
      await until("document.querySelector('.designer-chip.draft')?.innerText.includes('下書き v1') && !!document.querySelector('[data-designer-form=tasks]')");
      assert.equal(await evaluate("document.querySelector('[data-designer-task-rows] [data-task-row] [data-name=\"title\"]').value"), 'Locked edit');
      assert.equal(await evaluate("!document.querySelector('[data-designer-unsaved]').hidden"), true);
      assert.equal(fulfillmentPuts.length, 1);

      // Leave dialog with both draft and task edits saves only the draft when asked.
      await setField('[data-designer-panel="basics"] [data-prop="summary"]', '説明を変更します。');
      await evaluate("location.hash='#home'");
      await until("!!document.querySelector('[data-designer-choice=\"save\"]') && !!document.querySelector('[data-designer-tasks-discard-warning]')");
      await evaluate("document.querySelector('[data-designer-choice=\"save\"]').click()");
      await until("location.hash === '#home'");
      const finalItem = await ok(await s.call('catalog-designer/task-regression', admin));
      assert.equal(finalItem.item.draft.summary, '説明を変更します。');
      const finalTemplate = await ok(await s.call('fulfillment-templates/task-regression', admin));
      assert.equal(finalTemplate.revision, 1);
      assert.equal(finalTemplate.template.tasks[0].title, 'Grant access');
      assert.equal(fulfillmentPuts.length, 1);
    });
  });

test('Chrome: UX-2 canvas apply-save locks during save and retries after an inline failure',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const setField = async (selector, value) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      };
      const pressEscape = async () => {
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
      };
      const detailVisible = () => evaluate("document.querySelector('#item-detail')?.hidden === false && document.querySelector('#item-detail .designer-editor')?.offsetWidth > 0");
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows'");
      await clickVisible('[data-designer=new]');
      await until("!!document.querySelector('.designer-editor')");
      await setField('[data-designer-panel="basics"] [data-prop="title"]', 'Canvas Retry');
      await setField('[data-designer-panel="basics"] [data-prop="summary"]', 'キャンバス保存の回帰確認です。');
      await clickVisible('.designer-editor > .designer-toolbar [data-designer="open-canvas"]');
      await until("!!document.querySelector('[data-designer=canvas-apply-save]') && !document.querySelector('[data-designer=canvas-apply-save]').disabled");
      await evaluate(`(() => {
        window.__realFetch = window.fetch;
        window.__canvasFetchStarted = false;
        window.fetch = async (...args) => {
          const [input, init] = args;
          const url = typeof input === 'string' ? input : input.url;
          const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
          if (method === 'POST' && url.endsWith('/api/v1/catalog-designer')) {
            window.__canvasFetchStarted = true;
            await new Promise((resolve) => { window.__releaseCanvasFetch = resolve; });
            return new Response(JSON.stringify({ message: '保存に失敗しました' }), { status: 500, headers: { 'content-type': 'application/json' } });
          }
          return window.__realFetch(...args);
        };
      })()`);
      await evaluate("document.querySelector('[data-designer=canvas-apply-save]').click()");
      await until("window.__canvasFetchStarted === true && document.querySelector('.designer-canvas-dialog')?.getAttribute('aria-busy') === 'true'");
      assert.equal(await evaluate("[...document.querySelectorAll('.designer-canvas-dialog [data-canvas-action]')].every((button) => button.disabled)"), true);
      assert.equal(await evaluate(`(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; })()`), true);
      await pressEscape();
      await sleep(120);
      assert.equal(await evaluate("!!document.querySelector('.designer-canvas-dialog') && document.querySelector('.designer-canvas-dialog').getAttribute('aria-busy') === 'true'"), true);
      assert.equal(await detailVisible(), true);
      await evaluate("window.__releaseCanvasFetch()");
      await until("document.querySelector('.designer-canvas-dialog')?.getAttribute('aria-busy') !== 'true' && document.querySelector('.designer-canvas-errors')?.innerText.includes('保存に失敗しました')");
      assert.equal(await evaluate("!!document.querySelector('[data-designer=canvas-apply-save]') && !document.querySelector('[data-designer=canvas-apply-save]').disabled"), true);
      assert.equal(await evaluate(`(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; })()`), true);
      assert.equal((await s.call('catalog-designer/canvas-retry', admin)).status, 404);
      await evaluate("window.__confirmCalls = 0; window.__confirmMessage = ''; window.confirm = (message) => { window.__confirmCalls += 1; window.__confirmMessage = message; return false; }");
      await pressEscape();
      await until("window.__confirmCalls === 1");
      assert.match(await evaluate("window.__confirmMessage"), /キャンバスの変更/);
      assert.equal(await evaluate("!!document.querySelector('.designer-canvas-dialog')"), true);
      assert.equal(await detailVisible(), true);
      await evaluate("window.fetch = window.__realFetch; delete window.__realFetch; delete window.__releaseCanvasFetch;");
      await clickVisible('[data-designer=canvas-apply-save]');
      await until("!document.querySelector('.designer-canvas-dialog')");
      const saved = await ok(await s.call('catalog-designer/canvas-retry', admin));
      assert.equal(saved.item.draft.title, 'Canvas Retry');
      // Escape on a clean canvas closes only the canvas, never the underlying catalog detail pane.
      await clickVisible('.designer-editor > .designer-toolbar [data-designer="open-canvas"]');
      await until("!!document.querySelector('.designer-canvas-dialog')");
      await pressEscape();
      await until("!document.querySelector('.designer-canvas-dialog')");
      assert.equal(await detailVisible(), true);
    });
  });

test('Chrome: UX-2 auto item ID avoids reserved slugs and retries a create conflict cleanly',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const setField = async (selector, value) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      };
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows'");
      await clickVisible('[data-designer=new]');
      await until("!!document.querySelector('.designer-editor')");
      await setField('[data-designer-panel="basics"] [data-prop="title"]', 'Options');
      await until("document.querySelector('[data-designer-panel=\"basics\"] [data-prop=\"item_id\"]').value === 'service-options'");
      await setField('[data-designer-panel="basics"] [data-prop="title"]', 'Collision');
      await until("document.querySelector('[data-designer-panel=\"basics\"] [data-prop=\"item_id\"]').value === 'collision'");
      await setField('[data-designer-panel="basics"] [data-prop="summary"]', '衝突時の回帰確認です。');
      await evaluate(`(() => {
        window.__realFetch = window.fetch;
        window.__createAttempts = 0;
        window.fetch = async (...args) => {
          const [input, init] = args;
          const url = typeof input === 'string' ? input : input.url;
          const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
          if (method === 'POST' && url.endsWith('/api/v1/catalog-designer')) {
            window.__createAttempts += 1;
            if (window.__createAttempts === 1) {
              return new Response(JSON.stringify({ code: 'CONFLICT', message: 'すでに使われています。' }), {
                status: 409, headers: { 'content-type': 'application/json' },
              });
            }
          }
          return window.__realFetch(...args);
        };
      })()`);
      await evaluate("document.querySelector('[data-designer-form=editor] button[type=submit]').click()");
      await until("window.__createAttempts === 2 && document.querySelector('.designer-chip.draft')?.innerText.includes('下書き v1')");
      const generatedId = await evaluate("document.querySelector('[data-designer-panel=\"basics\"] [data-prop=\"item_id\"]').value");
      assert.match(generatedId, /^[a-z][a-z-]{1,39}$/);
      assert.notEqual(generatedId, 'collision');
      const created = await ok(await s.call('catalog-designer/' + generatedId, admin));
      assert.equal(created.item.item_id, generatedId);
      await evaluate("window.fetch = window.__realFetch; delete window.__realFetch;");
    });
  });

test('Chrome: UX-2 validation errors switch tabs and focus visible controls across save, preview and publish',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    const seed = await ok(await s.call('catalog-designer', admin, {
      itemId: 'validation-item',
      title: '検証回帰',
      summary: '検証エラーの回帰確認です。',
      category: 'other',
      fulfillmentGroupId: 'helpdesk',
      fields: [{ key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 }],
      workflow: {
        schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
        steps: [{ key: 'owner', title: '責任者', kind: 'fixed', approver_id: 'service-owner' }],
      },
    }));
    await ok(await s.call('catalog-designer/validation-item/publish', admin, {
      draftVersion: seed.draft.version, expectedRevision: 0,
    }));
    const managerSeed = await ok(await s.call('catalog-designer', admin, {
      itemId: 'hidden-approver',
      title: '上長検証',
      summary: '非表示ピッカーの回帰確認です。',
      category: 'other',
      fulfillmentGroupId: 'helpdesk',
      fields: [{ key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 }],
      workflow: {
        schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
        steps: [{ key: 'manager', title: '上長', kind: 'manager' }],
      },
    }));
    await ok(await s.call('catalog-designer/hidden-approver/publish', admin, {
      draftVersion: managerSeed.draft.version, expectedRevision: 0,
    }));
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const setField = async (selector, value) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      };
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows?id=validation-item'");
      await until("!!document.querySelector('.designer-editor')");

      await clickVisible('[data-designer-tab="approval"]');
      await clickVisible('[data-designer=add-step]');
      await until("document.querySelectorAll('[data-designer-steps] [data-step-index]').length === 2");
      const firstApprover = await evaluate("document.querySelector('[data-designer-steps] [data-step-index=\"0\"] [data-prop=\"approver_id\"]').value");
      await setField('[data-designer-steps] [data-step-index="1"] [data-prop="kind"]', 'fixed');
      await setField('[data-designer-steps] [data-step-index="1"] [data-prop="approver_id"]', firstApprover);
      await clickVisible('[data-designer-tab="basics"]');
      await evaluate("document.querySelector('[data-designer-form=editor] button[type=submit]').click()");
      await until("document.querySelector('[data-designer-tab=\"approval\"]').getAttribute('aria-selected') === 'true' && document.querySelector('[data-designer-error]').textContent.includes('同じ承認者')");
      const saveFocus = await evaluate(`(() => {
        const el = document.activeElement;
        const step = el?.closest('[data-step-index]');
        return {
          index: step ? Number(step.dataset.stepIndex) : -1,
          prop: el?.getAttribute('data-prop'),
          visible: Boolean(el && !el.disabled && !el.closest('[hidden]') && el.offsetWidth > 0),
        };
      })()`);
      assert.equal(saveFocus.index, 1);
      assert.equal(saveFocus.visible, true);
      assert.ok(['approver_id', 'kind'].includes(saveFocus.prop));

      // Preview error by path selects the fields tab and focuses the label.
      await cdp.send('Page.reload');
      await until("document.readyState === 'complete'");
      await until("!!document.querySelector('.designer-editor') && document.querySelectorAll('[data-designer-steps] [data-step-index]').length === 1");
      await evaluate(`(() => {
        window.__realFetch = window.fetch;
        window.fetch = async (...args) => {
          const [input, init] = args;
          const url = typeof input === 'string' ? input : input.url;
          if (url.includes('/api/v1/catalog-designer/validation-item/preview')) {
            return new Response(JSON.stringify({
              code: 'INVALID_CATALOG', message: '項目名は1〜80文字で入力してください。',
              issues: [{ path: '/fields/0/label', code: 'invalid_value', message: '項目名は1〜80文字で入力してください。' }],
            }), { status: 400, headers: { 'content-type': 'application/json' } });
          }
          return window.__realFetch(...args);
        };
      })()`);
      await setField('[data-designer-panel="basics"] [data-prop="title"]', '検証回帰 改');
      await clickVisible('[data-designer="preview"]');
      await until("document.querySelector('[data-designer-tab=\"fields\"]').getAttribute('aria-selected') === 'true' && document.querySelector('[data-designer-error]').textContent.includes('項目名')");
      const previewFocus = await evaluate(`(() => {
        const el = document.activeElement;
        return { prop: el?.getAttribute('data-prop'), visible: Boolean(el && !el.closest('[hidden]') && el.offsetWidth > 0) };
      })()`);
      assert.equal(previewFocus.prop, 'label');
      assert.equal(previewFocus.visible, true);
      await evaluate("window.fetch = window.__realFetch; delete window.__realFetch;");

      // Publish error pointing to a hidden approver picker focuses the visible kind select.
      await evaluate("location.hash='#workflows?id=hidden-approver'");
      await until("document.querySelector('[data-designer-panel=\"basics\"] [data-prop=\"title\"]')?.value === '上長検証' && !!document.querySelector('.designer-editor')");
      await evaluate(`(() => {
        window.__realFetch = window.fetch;
        window.fetch = async (...args) => {
          const [input, init] = args;
          const url = typeof input === 'string' ? input : input.url;
          if (url.includes('/api/v1/catalog-designer/hidden-approver/publish')) {
            return new Response(JSON.stringify({
              code: 'INVALID_CATALOG', message: '指名承認者を選択してください。',
              issues: [{ path: '/workflow/steps/0/approver_id', code: 'invalid_value', message: '指名承認者を選択してください。' }],
            }), { status: 400, headers: { 'content-type': 'application/json' } });
          }
          return window.__realFetch(...args);
        };
      })()`);
      await setField('[data-designer-panel="basics"] [data-prop="title"]', '上長検証 改');
      await clickVisible('[data-designer="publish"]');
      await until("!!document.querySelector('[data-designer-choice=\"publish\"]')");
      await evaluate("document.querySelector('[data-designer-choice=\"publish\"]').click()");
      await until("document.querySelector('[data-designer-tab=\"approval\"]').getAttribute('aria-selected') === 'true' && document.querySelector('[data-designer-error]').textContent.includes('指名承認者')");
      const publishFocus = await evaluate(`(() => {
        const el = document.activeElement;
        return {
          prop: el?.getAttribute('data-prop'),
          visible: Boolean(el && !el.closest('[hidden]') && el.offsetWidth > 0),
          approverDisabled: document.querySelector('[data-designer-steps] [data-step-index] [data-prop="approver_id"]')?.disabled,
        };
      })()`);
      assert.equal(publishFocus.prop, 'kind');
      assert.equal(publishFocus.visible, true);
      assert.equal(publishFocus.approverDisabled, true);
      await evaluate("window.fetch = window.__realFetch; delete window.__realFetch;");
    });
  });

test('Chrome: UX-2 preview and diff switch to the review tab and focus their sections',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    const seed = await ok(await s.call('catalog-designer', admin, {
      itemId: 'review-switch',
      title: 'レビュー切替',
      summary: 'レビュータブ切替の回帰確認です。',
      category: 'other',
      fulfillmentGroupId: 'helpdesk',
      fields: [{ key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 }],
      workflow: {
        schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
        steps: [{ key: 'owner', title: '責任者', kind: 'fixed', approver_id: 'service-owner' }],
      },
    }));
    await ok(await s.call('catalog-designer/review-switch/publish', admin, {
      draftVersion: seed.draft.version, expectedRevision: 0,
    }));
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const setField = async (selector, value) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      };
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows?id=review-switch'");
      await until("!!document.querySelector('.designer-editor')");
      await setField('[data-designer-panel="basics"] [data-prop="title"]', 'レビュー切替 改');
      await evaluate("document.querySelector('[data-designer-form=editor] button[type=submit]').click()");
      await until("document.querySelector('.designer-chip.draft')?.innerText.includes('下書き v1')");

      await clickVisible('[data-designer="diff"]');
      await until("document.querySelector('[data-designer-tab=\"review\"]').getAttribute('aria-selected') === 'true' && document.activeElement === document.querySelector('[data-designer-diff-section]')");
      assert.equal(await evaluate("document.querySelector('[data-designer-diff-section]').offsetWidth > 0"), true);

      await clickVisible('[data-designer-tab="basics"]');
      await setField('[data-designer-panel="basics"] [data-prop="title"]', 'レビュー切替 改2');
      assert.equal(await evaluate(`(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; })()`), true);
      await clickVisible('[data-designer="preview"]');
      await until("document.querySelector('[data-designer-tab=\"review\"]').getAttribute('aria-selected') === 'true' && document.activeElement === document.querySelector('[data-designer-preview-section]')");
      assert.equal(await evaluate("document.querySelector('[data-designer-preview-section]').offsetWidth > 0"), true);
    });
  });

test('Chrome: company intake automation tabs, notice card, two Draflow rules, visual list and dirty guard',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha', { intake: true });
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const requests = [];
      cdp.on('Network.requestWillBeSent', ({ request }) => requests.push(request.url));
      await cdp.send('Network.enable');
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#automation'");
      await until("!!document.querySelector('[data-automation-tabs]') && document.querySelector('#main h1')?.innerText.includes('自動化ルール')");

      const tabs = await evaluate(`({
        label: document.querySelector('[data-automation-tabs]').getAttribute('aria-label'),
        links: [...document.querySelectorAll('[data-automation-tabs] a')].map((a) => ({
          href: a.getAttribute('href'), text: a.innerText, current: a.getAttribute('aria-current'),
        })),
        text: document.querySelector('#main').innerText,
      })`);
      assert.equal(tabs.label, '自動化の種別');
      assert.deepEqual(tabs.links.map((link) => [link.href, link.text, link.current]), [
        ['#automation', '起票・振り分けルール', 'page'],
        ['#automation?view=draflow', '状態待機・自動案内', null],
      ]);
      assert.ok(tabs.text.includes('カテゴリ別初期ルートは「SLA・ルーティング (#sla)」、定期タスクは「定期起票 (#schedules)」で設定します。'));
      assert.equal(await evaluate("!!document.querySelector('#escalation, #auto-reply, #assist-mode')"), false);
      assert.equal(await evaluate("[...document.querySelectorAll('#main *')].some((el) => el.children.length === 0 && el.textContent === 'AI 一次対応のモード')"), false);
      assert.equal(await evaluate("!!document.querySelector('[data-automation-ai-guide]')"), false);
      assert.equal(await evaluate("!!document.querySelector('[data-automation-company-note]')"), true);
      await sleep(250);
      assert.deepEqual(requests.filter((url) => /\/api\/v1\/assist\/(mode|escalation|auto-reply)/.test(url)), []);

      await clickVisible('[data-automation-tabs] a[href="#automation?view=draflow"]');
      await until("location.hash === '#automation?view=draflow' && !!document.querySelector('[data-draflow-list]') && !!document.querySelector('draflow-automation-editor')?.shadowRoot?.querySelector('textarea')");
      const draflowText = await evaluate("document.querySelector('#main').innerText");
      assert.match(draflowText, /公開案内を状態変更より先に処理.*公開した順/);
      assert.ok(draflowText.includes('チケットが指定の状態に入ってから一定時間後に、自動案内や状態変更を実行します。途中で返信などがあると自動で取り消されます。'));

      const shadowRoot = "document.querySelector('draflow-automation-editor')?.shadowRoot";
      const shadowButton = async (label) => {
        const expression = `Array.from(${shadowRoot}?.querySelectorAll('button') ?? []).find((button) => button.innerText === ${JSON.stringify(label)})`;
        await until(`!!${expression}?.offsetWidth`);
        await evaluate(`${expression}.click()`);
      };
      await evaluate("window.confirm = () => true");

      await shadowButton('下書きを保存');
      await until("location.hash.includes('&id=') && !location.hash.endsWith('=new') && !!document.querySelector('#df-select')");
      const rule1 = await evaluate("location.hash.split('&id=')[1]");
      await until("!!document.querySelector('#df-select') && document.querySelector('#df-select').value === " + JSON.stringify(rule1));
      await shadowButton('公開する');
      await until("document.querySelector('#df-version')?.innerText.includes('公開中 v1')");

      await clickVisible('[data-draflow-list] [data-draflow-rule="new"]');
      await until("location.hash.endsWith('id=new') && !!document.querySelector('draflow-automation-editor')?.shadowRoot?.querySelector('textarea')");
      await evaluate(`(() => {
        const textarea = ${shadowRoot}.querySelector('textarea');
        textarea.value = '2つ目の案内';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await shadowButton('下書きを保存');
      await until("location.hash.includes('&id=') && !location.hash.endsWith('=new')");
      const rule2 = await evaluate("location.hash.split('&id=')[1]");
      assert.notEqual(rule2, rule1);
      await shadowButton('公開する');
      await until("document.querySelector('[data-draflow-list] [data-draflow-rule][aria-current=\"true\"]')?.innerText.includes('公開中') && document.querySelectorAll('[data-draflow-list] [data-draflow-rule]:not([data-draflow-rule=\"new\"])').length === 2");

      const rules = await evaluate(`[...document.querySelectorAll('[data-draflow-list] [data-draflow-rule]:not([data-draflow-rule="new"])')].map((el) => ({
        id: el.dataset.draflowRule, current: el.getAttribute('aria-current'), active: el.classList.contains('active'), text: el.innerText,
      }))`);
      assert.equal(rules.length, 2);
      assert.ok(rules.every((rule) => rule.text.includes('→') && rule.text.includes('公開中') && /v\d+/.test(rule.text)), JSON.stringify(rules));
      assert.equal(rules.find((rule) => rule.id === rule2).current, 'true');
      assert.equal(rules.find((rule) => rule.id === rule2).active, true);

      await clickVisible(`[data-draflow-list] [data-draflow-rule="${rule1}"]`);
      await until(`location.hash.includes('id=${rule1}') && document.querySelector('#df-select')?.value === ${JSON.stringify(rule1)}`);
      assert.equal(await evaluate(`document.querySelector('[data-draflow-list] [data-draflow-rule="${rule1}"]').getAttribute('aria-current')`), 'true');

      await evaluate(`(() => {
        const select = document.querySelector('#df-select');
        select.value = ${JSON.stringify(rule2)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await until(`location.hash.includes('id=${rule2}') && document.querySelector('[data-draflow-list] [data-draflow-rule="${rule2}"]')?.getAttribute('aria-current') === 'true'`);

      await evaluate(`(() => {
        const textarea = ${shadowRoot}.querySelector('textarea');
        textarea.value = '未保存の変更';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await until("document.querySelector('#draflow').hasAttribute('data-dirty')");
      await evaluate(`window.__confirmCalls = 0; window.__confirmAnswer = false;
        window.confirm = (message) => { window.__confirmCalls += 1; window.__confirmMessage = message; return window.__confirmAnswer; }`);
      await evaluate(`document.querySelector('[data-draflow-list] [data-draflow-rule="${rule1}"]').click()`);
      await until("window.__confirmCalls === 1");
      await until(`location.hash.includes('id=${rule2}')`);
      assert.match(await evaluate("window.__confirmMessage"), /未保存の変更を破棄/);
      await evaluate("window.__confirmAnswer = true");
      await clickVisible(`[data-draflow-list] [data-draflow-rule="${rule1}"]`);
      await until(`location.hash.includes('id=${rule1}') && document.querySelector('#df-select')?.value === ${JSON.stringify(rule1)}`);
      assert.equal(await evaluate("document.querySelector('#draflow')?.hasAttribute('data-dirty')"), false);
    });
  });

test('Chrome: UX-2 create retry after failed refresh does not create a duplicate draft',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const setField = async (selector, value) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      };
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows'");
      await clickVisible('[data-designer=new]');
      await until("!!document.querySelector('.designer-editor')");
      await setField('[data-designer-panel="basics"] [data-prop="title"]', 'Create Retry');
      await setField('[data-designer-panel="basics"] [data-prop="summary"]', '作成後の再取得失敗の回帰確認です。');
      await evaluate(`(() => {
        window.__realFetch = window.fetch;
        window.__createPosts = 0;
        window.__draftPuts = 0;
        window.__getAttempts = 0;
        window.fetch = async (...args) => {
          const [input, init] = args;
          const url = typeof input === 'string' ? input : input.url;
          const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
          if (method === 'POST' && url.endsWith('/api/v1/catalog-designer')) window.__createPosts += 1;
          if (method === 'PUT' && url.includes('/api/v1/catalog-designer/create-retry/draft')) window.__draftPuts += 1;
          if (method === 'GET' && url.endsWith('/api/v1/catalog-designer/create-retry')) {
            window.__getAttempts += 1;
            if (window.__getAttempts === 1) {
              return new Response(JSON.stringify({ message: 'refresh failed' }), { status: 500, headers: { 'content-type': 'application/json' } });
            }
          }
          return window.__realFetch(...args);
        };
      })()`);
      await clickVisible('[data-designer-form="editor"] button[type="submit"]');
      await until("window.__createPosts === 1 && window.__getAttempts === 1 && document.querySelector('[data-designer-error]')?.textContent.includes('refresh failed')");
      const draftCount = async () => (await s.db.prepare("SELECT count(*) AS n FROM catalog_designer_drafts WHERE item_id LIKE 'create-retry%'").first()).n;
      assert.equal(await draftCount(), 1);
      assert.equal(await evaluate("document.querySelector('[data-designer-panel=\"basics\"] [data-prop=\"item_id\"]').value"), 'create-retry');
      assert.equal(await evaluate("document.querySelector('[data-designer-panel=\"basics\"] [data-prop=\"item_id\"]').readOnly"), true);
      await clickVisible('[data-designer-form="editor"] button[type="submit"]');
      await until("window.__getAttempts === 2 && document.querySelector('[data-designer-error]')?.textContent === '' && document.querySelector('.designer-chip.draft')?.innerText.includes('下書き v1')");
      assert.equal(await evaluate("window.__createPosts"), 1);
      assert.equal(await evaluate("window.__draftPuts"), 0);
      assert.equal(await draftCount(), 1);
      await evaluate("window.fetch = window.__realFetch; delete window.__realFetch;");
    });
  });

test('Chrome: UX-2 tasks schema options refresh after publishing catalog changes',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    await seedCatalogItem(s, admin, 'schema-tasks', {
      title: 'スキーマ更新',
      fields: [
        { key: 'oldText', label: 'Old text', type: 'text', required: false, maxLength: 120 },
        { key: 'oldDate', label: 'Old date', type: 'date', required: false },
      ],
    });
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const setField = async (selector, value) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      };
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows?id=schema-tasks'");
      await until("!!document.querySelector('.designer-editor')");
      await clickVisible('[data-designer-tab="tasks"]');
      await until("document.querySelector('[data-designer-form=tasks]')?.dataset.revision === '0'");
      await clickVisible('[data-designer=add-task]');
      await until("document.querySelectorAll('[data-designer-task-rows] [data-task-row]').length === 1");
      await setField('[data-designer-task-rows] [data-task-row] [data-name="title"]', 'Prepare');
      await setField('[data-designer-form=tasks] select[name="subjectField"]', 'oldText');
      await setField('[data-designer-task-rows] [data-task-row] [data-name="dueField"]', 'oldDate');
      await until("document.querySelector('[data-designer-form=tasks] select[name=\"subjectField\"]').value === 'oldText' && document.querySelector('[data-designer-task-rows] [data-task-row] [data-name=\"dueField\"]').value === 'oldDate'");

      await clickVisible('[data-designer-tab="fields"]');
      let fieldCount = await evaluate("document.querySelectorAll('[data-designer-fields] [data-field-index]').length");
      while (fieldCount > 0) {
        await clickVisible('[data-designer-fields] [data-field-index] [data-designer="remove-field"]');
        await until(`document.querySelectorAll('[data-designer-fields] [data-field-index]').length === ${fieldCount - 1}`);
        fieldCount -= 1;
      }
      await clickVisible('[data-designer=add-field]');
      await until("document.querySelectorAll('[data-designer-fields] [data-field-index]').length === 1");
      await setField('[data-designer-fields] [data-field-index]:last-child [data-prop="label"]', 'New text');
      await until("document.querySelector('[data-designer-fields] [data-field-index]:last-child [data-prop=\"key\"]').value === 'newText'");
      await clickVisible('[data-designer=add-field]');
      await until("document.querySelectorAll('[data-designer-fields] [data-field-index]').length === 2");
      await setField('[data-designer-fields] [data-field-index]:last-child [data-prop="type"]', 'date');
      await until("!!document.querySelector('[data-designer-fields] [data-field-index]:last-child [data-prop=\"min\"]')");
      await setField('[data-designer-fields] [data-field-index]:last-child [data-prop="label"]', 'New date');
      await until("document.querySelector('[data-designer-fields] [data-field-index]:last-child [data-prop=\"key\"]').value === 'newDate'");

      await clickVisible('[data-designer="publish"]');
      await until("!!document.querySelector('[data-designer-choice=\"publish\"]')");
      await evaluate("document.querySelector('[data-designer-choice=\"publish\"]').click()");
      await until("document.querySelector('.designer-chip.published')?.innerText.includes('公開中 v2') && !!document.querySelector('[data-designer-form=tasks]')");
      const state = await evaluate(`(() => {
        const subject = document.querySelector('[data-designer-form=tasks] select[name="subjectField"]');
        const row = document.querySelector('[data-designer-task-rows] [data-task-row]');
        const due = row?.querySelector('[data-name="dueField"]');
        const templateDue = document.querySelector('[data-designer-task-template]')?.content?.querySelector('[data-name="dueField"]');
        const optionText = (select, value) => [...(select?.options ?? [])].find((option) => option.value === value)?.textContent ?? '';
        return {
          subjectValue: subject.value,
          subjectNew: optionText(subject, 'newText'),
          subjectOld: optionText(subject, 'oldText'),
          dueValue: due.value,
          dueNew: optionText(due, 'newDate'),
          dueOld: optionText(due, 'oldDate'),
          templateNew: optionText(templateDue, 'newDate'),
          title: row.querySelector('[data-name="title"]').value,
          unsaved: !document.querySelector('[data-designer-unsaved]').hidden,
        };
      })()`);
      assert.equal(state.subjectValue, 'oldText');
      assert.equal(state.subjectNew, 'New text');
      assert.match(state.subjectOld, /利用できない参照/);
      assert.equal(state.dueValue, 'oldDate');
      assert.equal(state.dueNew, 'New date');
      assert.match(state.dueOld, /利用できない参照/);
      assert.equal(state.templateNew, 'New date');
      assert.equal(state.title, 'Prepare');
      assert.equal(state.unsaved, true);
    });
  });

test('Chrome: UX-2 tasks reload retries after a failed template load',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    await seedCatalogItem(s, admin, 'reload-tasks', { title: '再読込確認' });
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows?id=reload-tasks'");
      await until("!!document.querySelector('.designer-editor')");
      await evaluate(`(() => {
        window.__realFetch = window.fetch;
        window.__templateGets = 0;
        window.fetch = async (...args) => {
          const [input, init] = args;
          const url = typeof input === 'string' ? input : input.url;
          const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
          if (method === 'GET' && url.includes('/api/v1/fulfillment-templates/reload-tasks')) {
            window.__templateGets += 1;
            if (window.__templateGets === 1) {
              return new Response(JSON.stringify({ message: 'temporary failure' }), { status: 500, headers: { 'content-type': 'application/json' } });
            }
          }
          return window.__realFetch(...args);
        };
      })()`);
      await clickVisible('[data-designer-tab="tasks"]');
      await until("window.__templateGets === 1 && !!document.querySelector('[data-designer=reload-tasks]')");
      assert.equal(await evaluate("!!document.querySelector('[data-designer-form=tasks]')"), false);
      await clickVisible('[data-designer=reload-tasks]');
      await until("window.__templateGets === 2 && document.querySelector('[data-designer-form=tasks]')?.dataset.revision === '0'");
      assert.equal(await evaluate("!!document.querySelector('[data-designer=reload-tasks]')"), false);
      await evaluate("window.fetch = window.__realFetch; delete window.__realFetch;");
    });
  });

test('Chrome: UX-2 preview definition errors route to tabs and requester issues stay in review',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    await seedCatalogItem(s, admin, 'preview-empty-fields', { title: '空項目' });
    await seedCatalogItem(s, admin, 'preview-empty-steps', { title: '空段階' });
    await seedCatalogItem(s, admin, 'preview-answers', {
      title: '回答確認',
      fields: [{ key: 'note', label: 'Note', type: 'text', required: true, maxLength: 120 }],
    });
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows?id=preview-empty-fields'");
      await until("!!document.querySelector('.designer-editor')");
      await clickVisible('[data-designer-tab="fields"]');
      await clickVisible('[data-designer-fields] [data-field-index] [data-designer="remove-field"]');
      await until("document.querySelectorAll('[data-designer-fields] [data-field-index]').length === 0");
      await clickVisible('[data-designer-tab="basics"]');
      await clickVisible('[data-designer="preview"]');
      await until("document.querySelector('[data-designer-tab=\"fields\"]').getAttribute('aria-selected') === 'true' && document.activeElement === document.querySelector('[data-designer=\"add-field\"]') && document.querySelector('[data-designer-error]').textContent.includes('フォーム項目')");
      assert.notEqual(await evaluate("document.querySelector('[data-designer-tab=\"review\"]').getAttribute('aria-selected')"), 'true');

      await evaluate("location.hash='#workflows?id=preview-empty-steps'");
      await until("document.querySelector('[data-designer-panel=\"basics\"] [data-prop=\"title\"]')?.value === '空段階' && document.querySelectorAll('[data-designer-steps] [data-step-index]').length === 1");
      await clickVisible('[data-designer-tab="approval"]');
      await clickVisible('[data-designer-steps] [data-step-index] [data-designer="remove-step"]');
      await until("document.querySelectorAll('[data-designer-steps] [data-step-index]').length === 0");
      await clickVisible('[data-designer-tab="basics"]');
      await clickVisible('[data-designer="preview"]');
      await until("document.querySelector('[data-designer-tab=\"approval\"]').getAttribute('aria-selected') === 'true' && document.activeElement === document.querySelector('[data-designer=\"add-step\"]') && document.querySelector('[data-designer-error]').textContent.includes('承認段階')");
      assert.notEqual(await evaluate("document.querySelector('[data-designer-tab=\"review\"]').getAttribute('aria-selected')"), 'true');

      await evaluate("location.hash='#workflows?id=preview-answers'");
      await until("document.querySelector('[data-designer-panel=\"basics\"] [data-prop=\"title\"]')?.value === '回答確認'");
      await clickVisible('[data-designer="preview"]');
      await until("document.querySelector('[data-designer-tab=\"review\"]').getAttribute('aria-selected') === 'true' && document.activeElement === document.querySelector('[data-designer-preview-section]')");
      assert.match(await evaluate("document.querySelector('[data-preview-result]').innerText"), /Note/);
      assert.equal(await evaluate("document.querySelector('[data-preview-error]').textContent"), '入力内容を確認してください。');
    });
  });

test('Chrome: UX-2 review tab preview options follow edited field options',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    await seedCatalogItem(s, admin, 'preview-options', { title: '選択肢同期' });
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const setField = async (selector, value) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      };
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows?id=preview-options'");
      await until("!!document.querySelector('.designer-editor')");
      await clickVisible('[data-designer-tab="fields"]');
      await clickVisible('[data-designer=add-field]');
      await until("document.querySelectorAll('[data-designer-fields] [data-field-index]').length === 2");
      await setField('[data-designer-fields] [data-field-index]:last-child [data-prop="label"]', 'Choice');
      await until("document.querySelector('[data-designer-fields] [data-field-index]:last-child [data-prop=\"key\"]').value === 'choice'");
      await setField('[data-designer-fields] [data-field-index]:last-child [data-prop="type"]', 'select');
      await until("!!document.querySelector('[data-designer-fields] [data-field-index]:last-child [data-prop=\"options\"]')");
      await setField('[data-designer-fields] [data-field-index]:last-child [data-prop="options"]', 'Alpha\nBeta');
      await clickVisible('[data-designer-tab="review"]');
      await until("[...document.querySelectorAll('[data-preview-key=\"choice\"] option')].some((option) => option.value === 'Beta')");
      assert.equal(await evaluate("document.querySelector('[data-designer-editor-actions]').hidden"), false);
      await clickVisible('[data-designer-tab="fields"]');
      await setField('[data-designer-fields] [data-field-index]:last-child [data-prop="options"]', 'Alpha\nBeta\nGamma');
      await clickVisible('[data-designer-tab="review"]');
      await until("[...document.querySelectorAll('[data-preview-key=\"choice\"] option')].some((option) => option.value === 'Gamma')");
    });
  });

test('Chrome: UX-2 stale diff response never overwrites another item',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    await seedCatalogItem(s, admin, 'diff-a', { title: 'diff-a' });
    await seedCatalogItem(s, admin, 'diff-b', { title: 'diff-b' });
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const setField = async (selector, value) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      };
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows?id=diff-a'");
      await until("!!document.querySelector('.designer-editor')");
      await setField('[data-designer-panel="basics"] [data-prop="title"]', 'A draft');
      await clickVisible('[data-designer-form="editor"] button[type="submit"]');
      await until("document.querySelector('.designer-chip.draft')?.innerText.includes('下書き v1')");
      await evaluate(`(() => {
        window.__realFetch = window.fetch;
        window.__diffStarted = false;
        window.fetch = async (...args) => {
          const [input, init] = args;
          const url = typeof input === 'string' ? input : input.url;
          if (url.includes('/api/v1/catalog-designer/diff-a/diff')) {
            window.__diffStarted = true;
            return new Promise((resolve) => {
              window.__releaseDiff = () => resolve(new Response(JSON.stringify({
                changes: [{ area: 'meta', change: 'changed', key: 'title', label: 'A ONLY', before: 'a', after: 'b' }],
              }), { status: 200, headers: { 'content-type': 'application/json' } }));
            });
          }
          return window.__realFetch(...args);
        };
      })()`);
      await clickVisible('[data-designer="diff"]');
      await until("window.__diffStarted === true");
      await evaluate("location.hash='#workflows?id=diff-b'");
      await until("document.querySelector('[data-designer-panel=\"basics\"] [data-prop=\"title\"]')?.value === 'diff-b' && document.querySelector('.designer-editor')?.dataset.itemId === 'diff-b'");
      await evaluate("window.__releaseDiff()");
      await sleep(150);
      assert.doesNotMatch(await evaluate("document.querySelector('[data-designer-diff]').innerText"), /A ONLY/);
      assert.equal(await evaluate("document.querySelector('[data-designer-tab=\"basics\"]').getAttribute('aria-selected')"), 'true');
      await evaluate("window.fetch = window.__realFetch; delete window.__realFetch; delete window.__releaseDiff;");
    });
  });

test('Chrome: UX-2 first publish on an unsaved new item resolves its item ID first',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const setField = async (selector, value) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      };
      const requests = [];
      cdp.on('Network.requestWillBeSent', ({ request }) => requests.push(request.url));
      await cdp.send('Network.enable');
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows'");
      await clickVisible('[data-designer=new]');
      await until("!!document.querySelector('.designer-editor')");
      await setField('[data-designer-panel="basics"] [data-prop="title"]', 'Direct Publish');
      await setField('[data-designer-panel="basics"] [data-prop="summary"]', '未保存のまま初版公開する回帰確認です。');
      await clickVisible('[data-designer="publish"]');
      await until("!!document.querySelector('[data-designer-choice=\"publish\"]')");
      const reviewText = await evaluate("document.querySelector('#dialog-content').innerText");
      assert.match(reviewText, /Direct Publish/);
      assert.match(reviewText, /direct-publish/);
      await evaluate("document.querySelector('[data-designer-choice=\"publish\"]').click()");
      await until("document.querySelector('.designer-chip.published')?.innerText.includes('公開中 v1') && document.querySelector('.detail-body > h2')?.innerText.includes('Direct Publish')");
      assert.equal(requests.some((url) => /\/api\/v1\/catalog-designer\/publish$/.test(url) || url.includes('/api/v1/catalog-designer//publish')), false);
      const published = await ok(await s.call('catalog-designer/direct-publish', admin));
      assert.equal(published.item.published.revision, 1);
      assert.equal(published.item.item_id, 'direct-publish');
    });
  });

test('Chrome: UX-2 slow create for A finishing after switching to B never overwrites B',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    await seedCatalogItem(s, admin, 'item-b', { title: 'Item B' });
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const setField = async (selector, value) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      };
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows'");
      await clickVisible('[data-designer=new]');
      await until("!!document.querySelector('.designer-editor')");
      await setField('[data-designer-panel="basics"] [data-prop="title"]', 'Item A');
      await setField('[data-designer-panel="basics"] [data-prop="summary"]', 'A の作成確認です。');
      await evaluate(`(() => {
        window.__realFetch = window.fetch;
        window.__createStarted = false;
        window.fetch = async (...args) => {
          const [input, init] = args;
          const url = typeof input === 'string' ? input : input.url;
          const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
          if (method === 'POST' && url.endsWith('/api/v1/catalog-designer')) {
            window.__createStarted = true;
            await new Promise((resolve) => { window.__releaseCreate = resolve; });
            return window.__realFetch(...args);
          }
          return window.__realFetch(...args);
        };
      })()`);
      await clickVisible('[data-designer-form="editor"] button[type="submit"]');
      await until("window.__createStarted === true");
      await evaluate("location.hash='#workflows?id=item-b'");
      await until("!!document.querySelector('[data-designer-choice=\"discard\"]')");
      await evaluate("document.querySelector('[data-designer-choice=\"discard\"]').click()");
      await until("document.querySelector('[data-designer-panel=\"basics\"] [data-prop=\"title\"]')?.value === 'Item B' && document.querySelector('.designer-editor')?.dataset.itemId === 'item-b'");
      assert.equal(await evaluate("document.querySelector('.designer-editor').dataset.draftVersion"), '0');
      assert.equal(await evaluate("document.querySelector('[data-designer-panel=\"basics\"] [data-prop=\"item_id\"]').value"), 'item-b');
      await evaluate("window.__releaseCreate()");
      await sleep(250);
      const state = await evaluate(`({
        itemId: document.querySelector('.designer-editor')?.dataset.itemId,
        draftVersion: document.querySelector('.designer-editor')?.dataset.draftVersion,
        inputId: document.querySelector('[data-designer-panel="basics"] [data-prop="item_id"]')?.value,
        title: document.querySelector('.detail-body > h2')?.innerText,
        saveDisabled: document.querySelector('[data-designer-editor-actions] button[type="submit"]')?.disabled,
      })`);
      assert.equal(state.itemId, 'item-b');
      assert.equal(state.draftVersion, '0');
      assert.equal(state.inputId, 'item-b');
      assert.match(state.title, /Item B/);
      assert.equal(state.saveDisabled, false);
      const created = await ok(await s.call('catalog-designer/item-a', admin));
      assert.equal(created.item.item_id, 'item-a');
      await evaluate("window.fetch = window.__realFetch; delete window.__realFetch; delete window.__releaseCreate;");
    });
  });

test('Chrome: UX-2 concurrent save during in-flight create is serialized with no duplicate create',
  { skip: !chromeAvailable }, async (t) => {
    const s = await site(t, 'alpha');
    const admin = await s.login('admin');
    await browser(t, async ({ cdp, evaluate, until }) => {
      const clickVisible = async (selector) => {
        const node = `document.querySelector(${JSON.stringify(selector)})`;
        await until(`(() => { const el = ${node}; if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.disabled; })()`);
        await evaluate(`${node}.click()`);
      };
      const setField = async (selector, value) => {
        await evaluate(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
      };
      await cdp.send('Page.navigate', { url: s.origin });
      await until("!!document.querySelector('[data-action=login][data-id=admin]')");
      await evaluate("document.querySelector('[data-action=login][data-id=admin]').click()");
      await until("location.hash==='#home'");
      await evaluate("location.hash='#workflows'");
      await clickVisible('[data-designer=new]');
      await until("!!document.querySelector('.designer-editor')");
      await setField('[data-designer-panel="basics"] [data-prop="title"]', 'One Create');
      await setField('[data-designer-panel="basics"] [data-prop="summary"]', '直列化の回帰確認です。');
      await evaluate(`(() => {
        window.__realFetch = window.fetch;
        window.__createPosts = 0;
        window.__draftPuts = 0;
        window.__createStarted = false;
        window.__getStarted = false;
        window.fetch = async (...args) => {
          const [input, init] = args;
          const url = typeof input === 'string' ? input : input.url;
          const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
          if (method === 'POST' && url.endsWith('/api/v1/catalog-designer')) {
            window.__createPosts += 1;
            window.__createStarted = true;
            await new Promise((resolve) => { window.__releaseCreate = resolve; });
            return window.__realFetch(...args);
          }
          if (method === 'PUT' && url.includes('/api/v1/catalog-designer/one-create/draft')) {
            window.__draftPuts += 1;
          }
          if (method === 'GET' && url.endsWith('/api/v1/catalog-designer/one-create')) {
            if (!window.__getStarted) {
              window.__getStarted = true;
              await new Promise((resolve) => { window.__releaseGet = resolve; });
            }
          }
          return window.__realFetch(...args);
        };
      })()`);
      await clickVisible('[data-designer-form="editor"] button[type="submit"]');
      await until("window.__createStarted === true");
      const busy = await evaluate(`({
        form: document.querySelector('[data-designer-form="editor"]').getAttribute('aria-busy'),
        disabled: [...document.querySelectorAll('[data-designer-editor-actions] button, [data-designer="publish"], [data-designer="preview"]')].every((button) => button.disabled),
        aria: [...document.querySelectorAll('[data-designer-editor-actions] button, [data-designer="publish"], [data-designer="preview"]')].every((button) => button.getAttribute('aria-busy') === 'true'),
      })`);
      assert.deepEqual(busy, { form: 'true', disabled: true, aria: true });
      await evaluate("document.querySelector('[data-designer-form=\"editor\"]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
      await evaluate("document.querySelector('[data-designer-form=\"editor\"] button[type=\"submit\"]').click()");
      assert.equal(await evaluate("window.__createPosts"), 1);
      await evaluate("window.__releaseCreate()");
      await until("window.__getStarted === true");
      assert.equal(await evaluate("document.querySelector('[data-designer-form=\"editor\"]').getAttribute('aria-busy')"), 'true');
      await evaluate("document.querySelector('[data-designer-form=\"editor\"]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))");
      assert.equal(await evaluate("window.__createPosts"), 1);
      assert.equal(await evaluate("window.__draftPuts"), 0);
      await evaluate("window.__releaseGet()");
      await until("document.querySelector('.designer-chip.draft')?.innerText.includes('下書き v1') && document.querySelector('[data-designer-form=\"editor\"]').getAttribute('aria-busy') === null");
      assert.equal(await evaluate("window.__createPosts"), 1);
      assert.equal(await evaluate("window.__draftPuts"), 0);
      const drafts = (await s.db.prepare("SELECT count(*) AS n FROM catalog_designer_drafts WHERE item_id LIKE 'one-create%'").first()).n;
      assert.equal(drafts, 1);
      assert.equal(await evaluate("document.querySelector('[data-designer-panel=\"basics\"] [data-prop=\"item_id\"]').value"), 'one-create');
      await evaluate("window.fetch = window.__realFetch; delete window.__realFetch; delete window.__releaseCreate; delete window.__releaseGet;");
    });
  });
