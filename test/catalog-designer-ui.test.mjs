import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  catalogDesignerDetailHtml,
  catalogDesignerDiffHtml,
  catalogDesignerListHtml,
  catalogDesignerPanelHtml,
  catalogDesignerPublishReviewHtml,
} from '../public/catalog-designer.js';
import enWorkflows from '../public/locales/en-workflows.js';

const root = fileURLToPath(new URL('../', import.meta.url));

function item(overrides = {}) {
  return {
    item_id: 'device-refresh',
    title: '端末の追加貸与（配線）',
    summary: '通常の申請',
    revision: 2,
    draft_version: 3,
    ...overrides,
  };
}

function definition(overrides = {}) {
  return {
    item_id: 'device-refresh',
    title: '端末の追加貸与（配線）',
    summary: '通常の申請',
    category: 'device',
    fulfillment_group_id: 'helpdesk',
    fields: [{ key: 'reason', label: '申請理由', type: 'textarea', required: true }],
    workflow: {
      schema: 'surf.catalog.workflow',
      schemaVersion: 1,
      template: 'multi',
      steps: [
        { key: 'manager', title: '上長承認', kind: 'manager' },
        { key: 'owner', title: '部門責任者承認', kind: 'fixed', approver_id: 'service-owner' },
      ],
    },
    ...overrides,
  };
}

test('workflow tabs use business names and keep both compatible URLs', async () => {
  const source = await readFile(join(root, 'public/routes/workflows.js'), 'utf8');
  assert.match(source, /t\('フォーム・承認経路'\)/);
  assert.match(source, /t\('責任者・担当グループ'\)/);
  assert.match(source, /new URLSearchParams\(\{ mode: LEGACY \}\)/);
  assert.match(source, /URLSearchParams\(query\)\.get\('mode'\) !== LEGACY/);
  assert.match(source, /#workflows\?/);
  assert.doesNotMatch(source, /t\('新版デザイナー'\)/);
  assert.doesNotMatch(source, /t\('旧設定（責任者・担当先）'\)/);
  assert.equal(enWorkflows['フォーム・承認経路'], 'Form & approval route');
  assert.equal(enWorkflows['責任者・担当グループ'], 'Service owner & work group');
});

test('designer list keeps service links, version status and business heading', () => {
  const html = catalogDesignerListHtml([
    item(),
    item({ item_id: 'long-service', title: '長いサービス名'.repeat(20), revision: null, draft_version: null }),
  ], '');
  assert.match(html, /designer-heading/);
  assert.match(html, /フォーム・承認経路/);
  assert.match(html, /data-item-id="device-refresh"/);
  assert.match(html, /公開 v2/);
  assert.match(html, /下書き v3/);
  assert.match(html, /data-item-id="long-service"/);
  assert.match(html, /未公開/);
  assert.doesNotMatch(html, /新版デザイナー|旧設定/);
});

test('detail uses the shared detail chrome and marks unsaved changes separately', () => {
  const detail = catalogDesignerDetailHtml({
    item_id: 'device-refresh',
    draft: {
      version: 3,
      base_revision: 2,
      title: '端末の追加貸与（配線）',
      ...definition(),
    },
    published: { revision: 2, ...definition() },
    revisions: [],
    diff: [],
  }, {
    users: [{ id: 'service-owner', name: 'サービス責任者', staff: true }],
    groups: [{ id: 'helpdesk', name: 'ヘルプデスク', active: true }],
    categories: ['device'],
  });
  assert.match(detail, /class="detail-bar"/);
  assert.match(detail, /class="detail-body"/);
  assert.match(detail, /device-refresh/);
  assert.match(detail, /端末の追加貸与/);
  assert.match(detail, /data-designer-unsaved/);
  assert.match(detail, /未保存の変更/);
  assert.match(detail, /公開中 v2/);
  assert.match(detail, /下書き v3/);
  assert.match(detail, /data-designer="publish"/);
  assert.doesNotMatch(detail, /class="detail"/);
});

test('publication review shows service, diff, approval steps and fulfillment group', () => {
  const changes = [{
    area: 'meta', change: 'changed', key: 'title',
    label: 'サービス名', before: '旧名称', after: '新名称',
  }, {
    area: 'field', change: 'added', key: 'reason', label: '申請理由',
    before: null, after: { type: 'textarea' },
  }];
  const diff = catalogDesignerDiffHtml(changes);
  assert.match(diff, /designer-diff-wrap/);
  assert.match(diff, /変更前/);
  assert.match(diff, /変更後/);

  const review = catalogDesignerPublishReviewHtml({
    definition: definition(),
    changes,
    users: [{ id: 'service-owner', name: 'サービス責任者', staff: true }],
    groups: [{ id: 'helpdesk', name: 'ヘルプデスク', active: true }],
    published: { revision: 2 },
    draft: { version: 3 },
  });
  assert.match(review, /対象サービス/);
  assert.match(review, /device-refresh/);
  assert.match(review, /端末の追加貸与/);
  assert.match(review, /公開する版/);
  assert.match(review, /公開中 v2/);
  assert.match(review, /下書き v3/);
  assert.match(review, /承認段階/);
  assert.match(review, /上長承認 · 申請者の上長/);
  assert.match(review, /部門責任者承認 · サービス責任者/);
  assert.match(review, /払い出し先/);
  assert.match(review, /ヘルプデスク/);
  assert.match(review, /変更差分/);
  assert.match(review, /サービス名/);
});

test('English workflow dictionary covers protected editing and publication review', () => {
  for (const key of [
    '未保存の変更があります。移動する前にどうしますか？',
    '編集を続ける',
    '下書きを保存',
    '変更を破棄',
    'この内容で公開',
    '対象サービス',
    '公開する版',
    '承認段階',
    '払い出し先',
    '入力内容は保持しています。最新の内容を確認するまで、この画面の入力は上書きされません。',
  ]) {
    assert.equal(typeof enWorkflows[key], 'string', key);
    assert.ok(enWorkflows[key].length > 0, key);
    assert.notEqual(enWorkflows[key], key, key);
  }
});

test('editor keeps a live unsaved marker and keeps the saved-draft delete action explicit', () => {
  const html = catalogDesignerPanelHtml({
    item_id: 'device-refresh',
    draft: definition(),
    published: definition(),
    revisions: [],
    diff: [],
  }, {
    users: [{ id: 'service-owner', name: 'サービス責任者', staff: true }],
    groups: [{ id: 'helpdesk', name: 'ヘルプデスク', active: true }],
    categories: ['device'],
  });
  assert.match(html, /data-designer-unsaved/);
  assert.match(html, /data-designer="discard"/);
  assert.match(html, /下書きを削除/);
  assert.match(html, /公開版は残ります/);
  assert.match(html, /下書きを保存/);
  assert.match(html, /data-designer="preview"/);
});
