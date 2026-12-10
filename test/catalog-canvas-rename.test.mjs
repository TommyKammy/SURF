import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canvasGraphFromWorkflow,
  canvasWorkflowFromGraph,
} from '../public/approval-canvas.js';
import enWorkflows from '../public/locales/en-workflows.js';

function workflow(overrides = {}) {
  return {
    schema: 'surf.catalog.workflow',
    schemaVersion: 1,
    revision: 3,
    template: 'multi',
    steps: [
      { key: 'manager', title: '上長承認', kind: 'manager' },
      { key: 'owner', title: '部門責任者承認', kind: 'fixed', approver_id: 'service-owner' },
    ],
    ...overrides,
  };
}

function stepNodes(graph) {
  return graph.nodes.filter((node) => node.type === 'surf.catalog.approval');
}

function parsedTitles(result) {
  assert.equal(result.ok, true, JSON.stringify(result.issues));
  return result.workflow.steps.map((step) => step.title);
}

function addStep(graph, node) {
  const end = graph.nodes.find((entry) => entry.type === 'surf.catalog.fulfillment');
  const endEdge = graph.connections.find((edge) => edge.to.node === end.id);
  graph.nodes.splice(graph.nodes.indexOf(end), 0, node);
  endEdge.to = { node: node.id, port: 'main', index: 0 };
  graph.connections.push({
    id: 'surf-edge-' + node.id,
    from: { node: node.id, port: 'main', index: 0 },
    to: { node: end.id, port: 'main', index: 0 },
  });
}

test('native Rename Node wins for an existing step with a non-empty parameter title', () => {
  const source = workflow();
  const graph = canvasGraphFromWorkflow(source);
  assert.equal(stepNodes(graph)[1].parameters.title, '部門責任者承認');

  stepNodes(graph)[1].name = 'ネイティブ改名';
  const parsed = canvasWorkflowFromGraph(graph, source);
  assert.deepEqual(parsedTitles(parsed), ['上長承認', 'ネイティブ改名']);

  const reopened = canvasGraphFromWorkflow(parsed.workflow);
  assert.deepEqual(parsedTitles(canvasWorkflowFromGraph(reopened, parsed.workflow)),
    ['上長承認', 'ネイティブ改名']);
});

test('parameter title edits still apply when the card name was not renamed', () => {
  const source = workflow();
  const graph = canvasGraphFromWorkflow(source);
  const node = stepNodes(graph)[1];
  const originalName = node.name;
  node.parameters.title = 'フォームで変更した段階名';

  const parsed = canvasWorkflowFromGraph(graph, source);
  assert.deepEqual(parsedTitles(parsed), ['上長承認', 'フォームで変更した段階名']);
  assert.equal(stepNodes(graph)[1].name, originalName);
});

test('duplicate old titles keep their unique rendered suffix through native rename and loopback', () => {
  const source = workflow({
    steps: [
      { key: 'manager', title: '同じ承認', kind: 'manager' },
      { key: 'helpdesk', title: '同じ承認', kind: 'group', group_id: 'helpdesk' },
    ],
  });
  const graph = canvasGraphFromWorkflow(source);
  assert.deepEqual(stepNodes(graph).map((node) => node.name), ['同じ承認', '同じ承認 2']);

  stepNodes(graph)[1].name = '二つ目の承認';
  const parsed = canvasWorkflowFromGraph(graph, source);
  assert.deepEqual(parsedTitles(parsed), ['同じ承認', '二つ目の承認']);

  const reopened = canvasGraphFromWorkflow(parsed.workflow);
  assert.deepEqual(stepNodes(reopened).map((node) => node.name), ['同じ承認', '二つ目の承認']);
  assert.deepEqual(parsedTitles(canvasWorkflowFromGraph(reopened, parsed.workflow)),
    ['同じ承認', '二つ目の承認']);

  stepNodes(reopened)[0].parameters.title = '一つ目をフォームで変更';
  const edited = canvasWorkflowFromGraph(reopened, parsed.workflow);
  assert.deepEqual(parsedTitles(edited), ['一つ目をフォームで変更', '二つ目の承認']);
});

test('custom names on new stages are not dropped by a non-empty parameter title', () => {
  const source = workflow();
  const graph = canvasGraphFromWorkflow(source);
  addStep(graph, {
    id: 'surf-step-new', type: 'surf.catalog.approval', typeVersion: 1,
    name: '新しい承認段階', position: { x: 900, y: 120 },
    parameters: { key: 'extra', title: 'パラメーター側の名前', kind: 'group', group_id: 'helpdesk' },
  });
  const parsed = canvasWorkflowFromGraph(graph, source);
  assert.deepEqual(parsedTitles(parsed), ['上長承認', '部門責任者承認', '新しい承認段階']);

  const parameterNamed = canvasGraphFromWorkflow(source);
  addStep(parameterNamed, {
    id: 'surf-step-parameter', type: 'surf.catalog.approval', typeVersion: 1,
    name: '承認段階 3', position: { x: 900, y: 200 },
    parameters: { key: 'parameter', title: 'パラメーターで命名', kind: 'group', group_id: 'helpdesk' },
  });
  assert.deepEqual(parsedTitles(canvasWorkflowFromGraph(parameterNamed, source)),
    ['上長承認', '部門責任者承認', 'パラメーターで命名']);
});

test('inconsistent native and parameter renames report an actionable validation issue', () => {
  const source = workflow();
  const graph = canvasGraphFromWorkflow(source);
  const node = stepNodes(graph)[1];
  node.name = 'ノード側の名前';
  node.parameters.title = '段階名側の名前';

  const result = canvasWorkflowFromGraph(graph, source);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((issue) => issue.path === '/workflow/steps/1/title'
    && issue.message.includes('ノード側の名前')
    && issue.message.includes('段階名側の名前')));
});

test('native renames of fixed start and end anchors are rejected explicitly', () => {
  for (const type of ['surf.catalog.request', 'surf.catalog.fulfillment']) {
    const source = workflow();
    const graph = canvasGraphFromWorkflow(source);
    const anchor = graph.nodes.find((node) => node.type === type);
    anchor.name = '変更した固定ノード名';
    const result = canvasWorkflowFromGraph(graph, source);
    assert.equal(result.ok, false, type);
    assert.ok(result.issues.some((issue) => issue.path === `/graph/nodes/${anchor.id}`
      && issue.message.includes('変更できません')), type);
  }
});

test('English dictionary covers the new rename validation messages', () => {
  for (const key of [
    'ノード名「{node}」と段階名「{title}」が異なります。ノード名か段階名のどちらかに合わせてください。',
    '申請（起点）と払い出し（終点）のノード名は変更できません。元の名前に戻してください。',
  ]) {
    assert.equal(typeof enWorkflows[key], 'string', key);
    assert.notEqual(enWorkflows[key], key, key);
  }
});
