import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  canvasGraphFromWorkflow,
  canvasNodeTypes,
  canvasWorkflowFromGraph,
  normalizeCanvasMetadata,
} from '../public/approval-canvas.js';
import { catalogDesignerPanelHtml } from '../public/catalog-designer.js';
import enWorkflows from '../public/locales/en-workflows.js';

const root = fileURLToPath(new URL('../', import.meta.url));

function workflow(overrides = {}) {
  return {
    schema: 'surf.catalog.workflow',
    schemaVersion: 1,
    revision: 4,
    template: 'multi',
    steps: [
      { key: 'manager', title: '上長承認', kind: 'manager' },
      { key: 'owner', title: '部門責任者承認', kind: 'fixed', approver_id: 'service-owner' },
      { key: 'helpdesk', title: 'ヘルプデスク承認', kind: 'group', group_id: 'helpdesk' },
    ],
    canvas: {
      version: 1,
      positions: {
        $start: { x: 10, y: 20 },
        manager: { x: 300, y: 20 },
        owner: { x: 560, y: 90 },
        helpdesk: { x: 820, y: 20 },
        $end: { x: 1080, y: 20 },
        obsolete: { x: 1, y: 2 },
      },
    },
    ...overrides,
  };
}

function stepNodes(graph) {
  return graph.nodes.filter((node) => node.type === 'surf.catalog.approval');
}

test('canonical SURF steps round trip through the canvas without losing logic or geometry', () => {
  const source = workflow();
  const graph = canvasGraphFromWorkflow(source, { itemId: 'device-refresh', title: '端末の追加貸与' });
  assert.equal(graph.nodes[0].type, 'surf.catalog.request');
  assert.equal(graph.nodes[graph.nodes.length - 1].type, 'surf.catalog.fulfillment');
  assert.deepEqual(stepNodes(graph).map((node) => node.parameters.key), ['manager', 'owner', 'helpdesk']);
  assert.equal(stepNodes(graph)[1].parameters.approver_id, 'service-owner');
  assert.equal(stepNodes(graph)[2].parameters.group_id, 'helpdesk');
  assert.deepEqual(stepNodes(graph)[1].position, { x: 560, y: 90 });

  const parsed = canvasWorkflowFromGraph(graph, source);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.workflow.steps, source.steps);
  assert.equal(parsed.workflow.revision, 4);
  assert.equal(parsed.workflow.template, 'multi');
  assert.deepEqual(parsed.workflow.canvas.positions, {
    $start: { x: 10, y: 20 },
    manager: { x: 300, y: 20 },
    owner: { x: 560, y: 90 },
    helpdesk: { x: 820, y: 20 },
    $end: { x: 1080, y: 20 },
  });
});

test('canvas node parameters list real approvers and active groups while preserving saved values', () => {
  const source = workflow({
    steps: [
      { key: 'owner', title: '部門責任者承認', kind: 'fixed', approver_id: 'service-owner' },
      { key: 'former-owner', title: '旧承認者', kind: 'fixed', approver_id: 'former-owner' },
      { key: 'helpdesk', title: 'ヘルプデスク承認', kind: 'group', group_id: 'helpdesk' },
      { key: 'archive', title: '旧グループ承認', kind: 'group', group_id: 'archive' },
    ],
  });
  const nodeTypes = canvasNodeTypes({
    users: [
      { id: 'service-owner', name: 'サービス責任者', department: '情シス', staff: true },
      { id: 'requester', name: '申請者', staff: false },
    ],
    groups: [
      { id: 'helpdesk', name: 'ヘルプデスク', active: true },
      { id: 'retired-group', name: '旧グループ', active: false },
    ],
  }, source);
  const step = nodeTypes.find((node) => node.type === 'surf.catalog.approval');
  const parameter = (name) => step.parameters.find((entry) => entry.name === name);
  const approvers = parameter('approver_id').options;
  const groups = parameter('group_id').options;

  assert.deepEqual(approvers[0], { label: '選択してください', value: '' });
  assert.deepEqual(approvers.find((option) => option.value === 'service-owner'), {
    label: 'サービス責任者 · 情シス', value: 'service-owner',
  });
  assert.equal(approvers.some((option) => option.value === 'requester'), false);
  assert.deepEqual(approvers.find((option) => option.value === 'former-owner'), {
    label: 'former-owner · 利用できない参照', value: 'former-owner',
  });
  assert.deepEqual(groups.find((option) => option.value === 'helpdesk'), {
    label: 'ヘルプデスク', value: 'helpdesk',
  });
  assert.equal(groups.some((option) => option.value === 'retired-group'), false);
  assert.deepEqual(groups.find((option) => option.value === 'archive'), {
    label: 'archive · 利用できない参照', value: 'archive',
  });
});

test('connection order, not node array order or positions, defines approval steps', () => {
  const source = workflow();
  const graph = canvasGraphFromWorkflow(source);
  graph.nodes.reverse();
  for (const [index, node] of graph.nodes.entries()) node.position = { x: index * 999, y: 700 - index };
  const parsed = canvasWorkflowFromGraph(graph, source);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.workflow.steps.map((step) => step.key), ['manager', 'owner', 'helpdesk']);
  assert.deepEqual(parsed.workflow.canvas.positions.manager, { x: 2997, y: 697 });
});

test('branches, cycles, disconnected nodes and unsupported nodes are rejected', () => {
  const source = workflow();
  const branch = canvasGraphFromWorkflow(source);
  const [start] = branch.nodes;
  const steps = stepNodes(branch);
  branch.connections.push({
    id: 'extra-branch', from: { node: start.id, port: 'main', index: 0 },
    to: { node: steps[1].id, port: 'main', index: 0 },
  });
  assert.equal(canvasWorkflowFromGraph(branch, source).ok, false);

  const cycle = canvasGraphFromWorkflow(source);
  const cycleSteps = stepNodes(cycle);
  cycle.connections.push({
    id: 'cycle', from: { node: cycleSteps[2].id, port: 'main', index: 0 },
    to: { node: cycleSteps[0].id, port: 'main', index: 0 },
  });
  assert.equal(canvasWorkflowFromGraph(cycle, source).ok, false);

  const disconnected = canvasGraphFromWorkflow(source);
  disconnected.connections = disconnected.connections.filter((edge) => edge.id !== 'surf-edge-2');
  assert.equal(canvasWorkflowFromGraph(disconnected, source).ok, false);

  const unsupported = canvasGraphFromWorkflow(source);
  stepNodes(unsupported)[1].type = 'draflow.if';
  assert.equal(canvasWorkflowFromGraph(unsupported, source).ok, false);

  const disabled = canvasGraphFromWorkflow(source);
  stepNodes(disabled)[0].disabled = true;
  assert.equal(canvasWorkflowFromGraph(disabled, source).ok, false);
});

test('sticky notes and pinned data are rejected until removed while empty annotations stay usable', () => {
  const source = workflow();
  const annotated = canvasGraphFromWorkflow(source);
  annotated.meta = {
    draflowEditor: {
      version: 1,
      notes: [{
        id: 'note-1', text: '確認用の付箋', color: 'yellow',
        x: 10, y: 10, width: 208, height: 128,
      }],
    },
  };
  const noteResult = canvasWorkflowFromGraph(annotated, source);
  assert.equal(noteResult.ok, false);
  assert.equal(noteResult.workflow, undefined);
  const noteIssue = noteResult.issues.find((entry) => entry.path === '/graph/meta/draflowEditor/notes');
  assert.ok(noteIssue);
  assert.match(noteIssue.message, /付箋/);
  assert.match(noteIssue.message, /削除/);
  assert.equal(typeof enWorkflows[noteIssue.message], 'string');
  assert.notEqual(enWorkflows[noteIssue.message], noteIssue.message);

  const emptyNotes = structuredClone(annotated);
  emptyNotes.meta.draflowEditor.notes = [];
  assert.equal(canvasWorkflowFromGraph(emptyNotes, source).ok, true);

  const emptyEditor = structuredClone(annotated);
  emptyEditor.meta.draflowEditor = { version: 1 };
  assert.equal(canvasWorkflowFromGraph(emptyEditor, source).ok, true);

  const pinned = canvasGraphFromWorkflow(source);
  pinned.pinData = { 'surf-step-1': [{ json: { approved: true } }] };
  const pinResult = canvasWorkflowFromGraph(pinned, source);
  assert.equal(pinResult.ok, false);
  const pinIssue = pinResult.issues.find((entry) => entry.path === '/graph/pinData');
  assert.ok(pinIssue);
  assert.match(pinIssue.message, /ピン留め/);
  assert.match(pinIssue.message, /解除/);
  assert.equal(typeof enWorkflows[pinIssue.message], 'string');
  assert.notEqual(enWorkflows[pinIssue.message], pinIssue.message);

  const noPins = canvasGraphFromWorkflow(source);
  noPins.pinData = {};
  assert.equal(canvasWorkflowFromGraph(noPins, source).ok, true);
});

test('unsupported node notes, execution settings and credentials are rejected rather than dropped', () => {
  const source = workflow();

  const noted = canvasGraphFromWorkflow(source);
  stepNodes(noted)[1].notes = '確認済み';
  const noteResult = canvasWorkflowFromGraph(noted, source);
  assert.equal(noteResult.ok, false);
  assert.ok(noteResult.issues.some((entry) => entry.path.endsWith('/notes') && /メモ/.test(entry.message)));

  const configured = canvasGraphFromWorkflow(source);
  stepNodes(configured)[1].settings = { retryOnFail: true, maxTries: 4 };
  const settingsResult = canvasWorkflowFromGraph(configured, source);
  assert.equal(settingsResult.ok, false);
  assert.ok(settingsResult.issues.some((entry) => entry.path.endsWith('/settings') && /実行設定/.test(entry.message)));

  const credentialled = canvasGraphFromWorkflow(source);
  stepNodes(credentialled)[1].credentials = { token: 'credential-1' };
  const credentialsResult = canvasWorkflowFromGraph(credentialled, source);
  assert.equal(credentialsResult.ok, false);
  assert.ok(credentialsResult.issues.some((entry) => entry.path.endsWith('/credentials') && /資格情報/.test(entry.message)));

  const defaults = canvasGraphFromWorkflow(source);
  stepNodes(defaults)[1].notes = '';
  stepNodes(defaults)[1].settings = { executeOnce: false, onError: 'stop' };
  stepNodes(defaults)[1].credentials = {};
  assert.equal(canvasWorkflowFromGraph(defaults, source).ok, true);
});

test('ambiguous or unsupported approval logic is rejected rather than silently dropped', () => {
  const source = workflow();
  const duplicate = canvasGraphFromWorkflow(source);
  stepNodes(duplicate)[1].parameters.key = 'manager';
  assert.equal(canvasWorkflowFromGraph(duplicate, source).ok, false);

  const missingApprover = canvasGraphFromWorkflow(source);
  delete stepNodes(missingApprover)[1].parameters.approver_id;
  assert.equal(canvasWorkflowFromGraph(missingApprover, source).ok, false);

  const twoManagers = canvasGraphFromWorkflow(source);
  stepNodes(twoManagers)[1].parameters = { key: 'owner', title: 'もう一人の上長', kind: 'manager' };
  assert.equal(canvasWorkflowFromGraph(twoManagers, source).ok, false);

  const repeatedApprover = canvasGraphFromWorkflow(source);
  stepNodes(repeatedApprover)[2].parameters = {
    key: 'helpdesk', title: '再度の責任者', kind: 'fixed', approver_id: 'service-owner',
  };
  assert.equal(canvasWorkflowFromGraph(repeatedApprover, source).ok, false);

  const noSteps = canvasGraphFromWorkflow(workflow({ steps: [], template: 'multi' }));
  assert.equal(canvasWorkflowFromGraph(noSteps, source).ok, false);

  const ports = canvasGraphFromWorkflow(source);
  ports.connections[0].to.port = 'error';
  assert.equal(canvasWorkflowFromGraph(ports, source).ok, false);
});

test('canvas metadata is optional, bounded and pruned to real steps and anchors', () => {
  assert.equal(normalizeCanvasMetadata(undefined), null);
  assert.equal(normalizeCanvasMetadata({ version: 2, positions: {} }), null);
  assert.equal(normalizeCanvasMetadata({ version: 1, positions: [] }), null);
  const normalized = normalizeCanvasMetadata({
    version: 1,
    positions: {
      owner: { x: 12.345, y: -8 },
      $start: { x: 1, y: 2 },
      $end: { x: 3, y: 4 },
      bad_key: { x: 5, y: 6 },
      huge: { x: 2_000_000, y: 0 },
      nested: { x: 1 },
      __proto__: { x: 9, y: 9 },
    },
  });
  assert.deepEqual(normalized, {
    version: 1,
    positions: {
      owner: { x: 12.35, y: -8 },
      $start: { x: 1, y: 2 },
      $end: { x: 3, y: 4 },
    },
  });
});

test('designer exposes the canvas behind an explicit button and keeps metadata in the form', () => {
  const definition = {
    item_id: 'device-refresh',
    title: '端末の追加貸与',
    summary: '通常の申請',
    category: 'device',
    fulfillment_group_id: 'helpdesk',
    fields: [{ key: 'reason', label: '申請理由', type: 'textarea', required: true }],
    workflow: workflow(),
  };
  const html = catalogDesignerPanelHtml({
    item_id: 'device-refresh',
    draft: definition,
    published: definition,
    revisions: [],
    diff: [],
  }, {
    users: [{ id: 'service-owner', name: 'サービス責任者', staff: true }],
    groups: [{ id: 'helpdesk', name: 'ヘルプデスク', active: true }],
    categories: ['device'],
  });
  assert.match(html, /data-designer="open-canvas"/);
  assert.match(html, /ビジュアルエディタを開く/);
  assert.match(html, /data-prop="canvas"/);
  assert.match(html, /&quot;owner&quot;:\{&quot;x&quot;:560/);
  assert.match(html, /data-prop="workflowRevision"/);
  assert.match(html, /キャンバスでは接続線が承認順です/);
});

test('the canvas adapter and vendor editor are imported dynamically together only by the explicit canvas action', async () => {
  const designerSource = await readFile(new URL('../public/catalog-designer.js', import.meta.url), 'utf8');
  const adapterSource = await readFile(new URL('../public/approval-canvas.js', import.meta.url), 'utf8');
  assert.doesNotMatch(designerSource, /from\s+['"]\.\/approval-canvas\.js['"]/);
  assert.doesNotMatch(designerSource, /from\s+['"]\.\/vendor\//);
  assert.match(designerSource, /Promise\.all\(\[[\s\S]*?import\('\.\/approval-canvas\.js'\)[\s\S]*?import\('\.\/vendor\/draflow-editor\.js'\)[\s\S]*?\]\)/);
  assert.match(designerSource, /async function openCanvas\(\)/);
  assert.doesNotMatch(adapterSource, /from\s+['"]\.\/vendor\//);
});

test('English dictionary covers the approval canvas workflow', () => {
  for (const key of [
    'ビジュアルエディタを開く',
    '承認経路キャンバス',
    'フォームに反映',
    'キャンバスを閉じる',
    'サービス申請',
    '払い出し・完了',
    '承認経路をフォームに反映しました。下書き保存・試行・公開に反映されます。',
    '分岐や合流は使用できません。承認経路は1本の直線にしてください。',
    '接続されていないノード、または循環があります。すべてのノードを申請から払い出しまで1本につないでください。',
    '承認段階を1つ以上配置してください。',
    '承認段階は最大5段です。',
    'キャンバスに付箋があります。フォームに反映する前に付箋を削除してください。',
    'キャンバスにピン留めされたデータがあります。フォームに反映する前にピン留めを解除してください。',
    'ノードにメモが設定されています。フォームに反映する前にメモを削除してください。',
    'ノードに実行設定が指定されています。フォームに反映する前に実行設定を解除してください。',
    'ノードに資格情報が設定されています。フォームに反映する前に資格情報を削除してください。',
  ]) {
    assert.equal(typeof enWorkflows[key], 'string', key);
    assert.notEqual(enWorkflows[key], key, key);
  }
  assert.equal(enWorkflows['ビジュアルエディタを開く'], 'Open visual editor');
});
