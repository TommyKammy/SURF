// Approval canvas graph adapter.
//
// This module is intentionally loaded only after an administrator explicitly
// opens the visual editor. Keep it free of DOM setup and vendor imports so the
// pure graph helpers can be exercised independently.
import { t } from './ui.js';

const canvasStepType = 'surf.catalog.approval';
const canvasStartType = 'surf.catalog.request';
const canvasEndType = 'surf.catalog.fulfillment';
const canvasStartKey = '$start';
const canvasEndKey = '$end';
const canvasStepKeyPattern = /^[a-z][a-z0-9-]{0,39}$/;
const canvasReferencePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const canvasCoordinateLimit = 1_000_000;
const canvasStepLimit = 5;

// Shared interface language: the Japanese source string is the dictionary key.
// Interpolated messages use {name} placeholders so word order can change.
function tr(template, values = {}) {
  let text = t(template);
  for (const [name, value] of Object.entries(values)) {
    text = text.split('{' + name + '}').join(String(value));
  }
  return text;
}

function canvasRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function canvasHasEntries(value) {
  return canvasRecord(value) && Object.keys(value).length > 0;
}

function canvasNoteCount(graph) {
  const editor = canvasRecord(graph?.meta) && canvasRecord(graph.meta.draflowEditor)
    ? graph.meta.draflowEditor
    : null;
  if (!editor || editor.version !== 1 || !Array.isArray(editor.notes)) return 0;
  return editor.notes.length;
}

const canvasNodeSettingDefaults = {
  executeOnce: false,
  alwaysOutputData: false,
  retryOnFail: false,
  maxTries: 3,
  waitBetweenTries: 1000,
  onError: 'stop',
};

function canvasHasAuthoredSettings(settings) {
  if (!canvasRecord(settings)) return false;
  return Object.entries(settings).some(([name, value]) =>
    !Object.hasOwn(canvasNodeSettingDefaults, name) || value !== canvasNodeSettingDefaults[name]);
}

function canvasCoordinate(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > canvasCoordinateLimit) return undefined;
  return Math.round(value * 100) / 100;
}

export function normalizeCanvasMetadata(value) {
  if (!canvasRecord(value) || value.version !== 1 || !canvasRecord(value.positions)) return null;
  const positions = {};
  for (const [key, point] of Object.entries(value.positions)) {
    if (key !== canvasStartKey && key !== canvasEndKey && !canvasStepKeyPattern.test(key)) continue;
    if (!canvasRecord(point)) continue;
    const x = canvasCoordinate(point.x);
    const y = canvasCoordinate(point.y);
    if (x === undefined || y === undefined) continue;
    positions[key] = { x, y };
  }
  return { version: 1, positions };
}

export function pruneCanvasMetadata(canvas, steps) {
  const normalized = normalizeCanvasMetadata(canvas);
  if (!normalized) return null;
  const keys = new Set((Array.isArray(steps) ? steps : []).map((step) => step?.key).filter((key) => typeof key === 'string'));
  keys.add(canvasStartKey);
  keys.add(canvasEndKey);
  const positions = {};
  for (const [key, point] of Object.entries(normalized.positions)) {
    if (keys.has(key)) positions[key] = point;
  }
  return { version: 1, positions };
}

function canvasStepText(step, index) {
  const title = typeof step?.title === 'string' ? step.title.trim() : '';
  return title || tr('承認段階 {index}', { index: index + 1 });
}

function uniqueCanvasName(base, used) {
  const text = String(base ?? '').trim() || t('承認段階');
  let name = text.slice(0, 80);
  let suffix = 2;
  while (used.has(name)) {
    const tail = ` ${suffix++}`;
    name = text.slice(0, 80 - tail.length) + tail;
  }
  used.add(name);
  return name;
}

function canvasDefaultPoint(index) {
  return { x: 40 + index * 260, y: 120 };
}

function canvasText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function canvasGeneratedStepName(name) {
  const base = t('承認段階');
  const text = String(name ?? '');
  if (text === base || text === '承認段階') return true;
  for (const label of new Set([base, '承認段階'])) {
    if (!text.startsWith(label + ' ')) continue;
    if (/^\d+$/.test(text.slice(label.length + 1))) return true;
  }
  return false;
}

export function canvasGraphFromWorkflow(workflow, context = {}) {
  const meta = canvasRecord(context) ? context : {};
  const steps = Array.isArray(workflow?.steps) ? workflow.steps.filter(canvasRecord) : [];
  const canvas = normalizeCanvasMetadata(workflow?.canvas);
  const positions = canvas?.positions ?? {};
  const point = (key, index) => {
    const saved = positions[key];
    return saved ? { x: saved.x, y: saved.y } : canvasDefaultPoint(index);
  };
  const nodes = [];
  const connections = [];
  const usedNames = new Set();
  const startId = 'surf-start';
  const endId = 'surf-end';
  nodes.push({
    id: startId, type: canvasStartType, typeVersion: 1,
    name: uniqueCanvasName(t('サービス申請'), usedNames),
    position: point(canvasStartKey, 0), parameters: {},
  });
  let previous = startId;
  steps.forEach((step, index) => {
    const id = 'surf-step-' + (index + 1);
    const key = typeof step.key === 'string' && step.key ? step.key : `step-${index + 1}`;
    const parameters = {
      key, title: canvasStepText(step, index), kind: step.kind ?? 'fixed',
    };
    if (typeof step.approver_id === 'string' && step.approver_id) parameters.approver_id = step.approver_id;
    if (typeof step.group_id === 'string' && step.group_id) parameters.group_id = step.group_id;
    nodes.push({
      id, type: canvasStepType, typeVersion: 1,
      name: uniqueCanvasName(canvasStepText(step, index), usedNames),
      position: point(key, index + 1), parameters,
    });
    connections.push({
      id: `surf-edge-${index + 1}`,
      from: { node: previous, port: 'main', index: 0 },
      to: { node: id, port: 'main', index: 0 },
    });
    previous = id;
  });
  nodes.push({
    id: endId, type: canvasEndType, typeVersion: 1,
    name: uniqueCanvasName(t('払い出し・完了'), usedNames),
    position: point(canvasEndKey, steps.length + 1), parameters: {},
  });
  connections.push({
    id: `surf-edge-${steps.length + 1}`,
    from: { node: previous, port: 'main', index: 0 },
    to: { node: endId, port: 'main', index: 0 },
  });
  return {
    schema: 'draflow/v1',
    id: 'surf-catalog-' + String(meta.itemId || 'workflow').replace(/[^a-z0-9-]/gi, '-').slice(0, 60),
    name: String(meta.title || t('承認経路')).slice(0, 120),
    nodes,
    connections,
    // The preview-only editor must never write execution data into SURF.
    settings: { saveExecutionData: 'none' },
  };
}

function canvasOptions(entries, selected, placeholderKey) {
  const options = [];
  const seen = new Set();
  const add = (value, label) => {
    const text = String(value ?? '');
    if (!text || seen.has(text)) return;
    seen.add(text);
    options.push({ label, value: text });
  };
  if (placeholderKey) options.push({ label: t(placeholderKey), value: '' });
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (Array.isArray(entry)) {
      const [id, label] = entry;
      add(id, label || id);
    } else {
      add(entry?.id, entry?.name || entry?.id);
    }
  }
  for (const value of Array.isArray(selected) ? selected : []) add(value, `${value} · ${t('利用できない参照')}`);
  return options;
}

export function canvasNodeTypes(options = {}, workflow = {}) {
  const opts = canvasRecord(options) ? options : {};
  const source = canvasRecord(workflow) ? workflow : {};
  const users = Array.isArray(opts.users) ? opts.users : [];
  const groups = Array.isArray(opts.groups) ? opts.groups : [];
  const steps = Array.isArray(source.steps) ? source.steps : [];
  const staff = users.filter((user) => user.staff).map((user) => [user.id, `${user.name} · ${user.department ?? ''}`]);
  const activeGroups = groups.filter((group) => group.active).map((group) => [group.id, group.name]);
  return [{
    type: canvasStartType,
    version: 1,
    meta: {
      label: t('サービス申請'), category: 'trigger', hidden: true, icon: 'bolt',
      description: t('申請フォームが送信される起点です。'),
    },
    ports: { inputs: [], outputs: [{ type: 'main' }] },
    parameters: [{ name: 'hint', type: 'notice', label: t('申請フォームが送信される起点です。'), noticeType: 'info' }],
  }, {
    type: canvasStepType,
    version: 1,
    meta: {
      label: t('承認段階'), category: 'human', icon: 'person',
      description: t('承認段階です。種類・承認者・グループをノードの詳細で設定します。'),
      tags: [t('承認'), t('承認者'), t('グループ')],
    },
    ports: { inputs: [{ type: 'main' }], outputs: [{ type: 'main' }] },
    parameters: [
      {
        name: 'key', type: 'string', label: t('キー'), literal: true, noExpression: true,
        placeholder: 'owner', description: t('承認段階のキーです。英小文字・数字・ハイフンで入力してください。'),
      },
      { name: 'title', type: 'string', label: t('段階名'), literal: true, noExpression: true, placeholder: t('承認段階') },
      {
        name: 'kind', type: 'select', label: t('種類'), default: 'fixed',
        options: [
          { label: t('指名した責任者'), value: 'fixed' },
          { label: t('申請者の上長'), value: 'manager' },
          { label: t('承認グループ'), value: 'group' },
        ],
      },
      {
        name: 'approver_id', type: 'select', label: t('指名承認者'),
        options: canvasOptions(staff, steps.filter((step) => step.kind === 'fixed').map((step) => step.approver_id), '選択してください'),
        displayOptions: { show: { kind: ['fixed'] } },
      },
      {
        name: 'group_id', type: 'select', label: t('承認グループ'),
        options: canvasOptions(activeGroups, steps.filter((step) => step.kind === 'group').map((step) => step.group_id), '選択してください'),
        displayOptions: { show: { kind: ['group'] } },
      },
    ],
  }, {
    type: canvasEndType,
    version: 1,
    meta: {
      label: t('払い出し・完了'), category: 'core', hidden: true, icon: 'check',
      description: t('承認後の払い出し・完了地点です。'),
    },
    ports: { inputs: [{ type: 'main' }], outputs: [] },
    parameters: [{ name: 'hint', type: 'notice', label: t('承認後の払い出し・完了地点です。'), noticeType: 'success' }],
  }];
}

function deriveCanvasStepKey(node, used) {
  const tail = String(node?.id ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(-30);
  const base = ('step-' + (tail || 'new')).slice(0, 40);
  let key = base;
  for (let suffix = 2; used.has(key); suffix += 1) {
    const tailText = '-' + suffix;
    key = base.slice(0, 40 - tailText.length) + tailText;
  }
  return key;
}

function canvasIssue(issues, path, message) {
  issues.push({ path, message });
}

export function canvasWorkflowFromGraph(graph, baseWorkflow = {}) {
  const issues = [];
  if (!canvasRecord(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.connections)) {
    return { ok: false, issues: [{ path: '/graph', message: t('キャンバスの形式を確認してください。') }] };
  }
  if (canvasNoteCount(graph) > 0) {
    canvasIssue(issues, '/graph/meta/draflowEditor/notes', t('キャンバスに付箋があります。フォームに反映する前に付箋を削除してください。'));
  }
  if (canvasHasEntries(graph.pinData)) {
    canvasIssue(issues, '/graph/pinData', t('キャンバスにピン留めされたデータがあります。フォームに反映する前にピン留めを解除してください。'));
  }
  const byId = new Map();
  for (const node of graph.nodes) {
    if (!canvasRecord(node) || typeof node.id !== 'string' || !node.id) {
      canvasIssue(issues, '/graph/nodes', t('ノードの形式を確認してください。'));
      continue;
    }
    if (byId.has(node.id)) {
      canvasIssue(issues, '/graph/nodes', t('同じノードが重複しています。'));
      continue;
    }
    byId.set(node.id, node);
  }
  const baseGraph = canvasGraphFromWorkflow(canvasRecord(baseWorkflow) ? baseWorkflow : {});
  const baseNodes = new Map(baseGraph.nodes.map((node) => [node.id, node]));
  const baseAnchors = new Map(baseGraph.nodes
    .filter((node) => node.type === canvasStartType || node.type === canvasEndType)
    .map((node) => [node.type, node.name]));
  const starts = [];
  const ends = [];
  for (const node of byId.values()) {
    if (node.type === canvasStartType) starts.push(node);
    else if (node.type === canvasEndType) ends.push(node);
    else if (node.type !== canvasStepType) {
      canvasIssue(issues, `/graph/nodes/${node.id}`, tr('未対応のノード「{name}」があります。承認段階・申請・払い出しのノードだけを使用してください。', { name: node.name || node.type }));
    }
    if ((node.type === canvasStartType || node.type === canvasEndType)
      && baseAnchors.has(node.type)
      && canvasText(node.name) !== canvasText(baseAnchors.get(node.type))) {
      canvasIssue(issues, `/graph/nodes/${node.id}`, t('申請（起点）と払い出し（終点）のノード名は変更できません。元の名前に戻してください。'));
    }
    if (node.disabled === true) {
      canvasIssue(issues, `/graph/nodes/${node.id}`, t('無効化されたノードがあります。承認経路のノードは有効にしてください。'));
    }
    if (typeof node.notes === 'string' && node.notes.trim()) {
      canvasIssue(issues, `/graph/nodes/${node.id}/notes`, t('ノードにメモが設定されています。フォームに反映する前にメモを削除してください。'));
    }
    if (canvasHasAuthoredSettings(node.settings)) {
      canvasIssue(issues, `/graph/nodes/${node.id}/settings`, t('ノードに実行設定が指定されています。フォームに反映する前に実行設定を解除してください。'));
    }
    if (canvasHasEntries(node.credentials)) {
      canvasIssue(issues, `/graph/nodes/${node.id}/credentials`, t('ノードに資格情報が設定されています。フォームに反映する前に資格情報を削除してください。'));
    }
  }
  if (starts.length !== 1 || ends.length !== 1) {
    canvasIssue(issues, '/graph/nodes', t('申請（起点）と払い出し（終点）のノードがそれぞれ1つ必要です。'));
  }
  const outgoing = new Map([...byId.keys()].map((id) => [id, []]));
  const incoming = new Map([...byId.keys()].map((id) => [id, []]));
  const pairs = new Set();
  for (const edge of graph.connections) {
    if (!canvasRecord(edge) || !canvasRecord(edge.from) || !canvasRecord(edge.to)) {
      canvasIssue(issues, '/graph/connections', t('接続の形式を確認してください。'));
      continue;
    }
    const from = byId.get(edge.from.node);
    const to = byId.get(edge.to.node);
    if (!from || !to) {
      canvasIssue(issues, '/graph/connections', t('接続先のノードが見つかりません。'));
      continue;
    }
    if (edge.from.port !== 'main' || edge.from.index !== 0 || edge.to.port !== 'main' || edge.to.index !== 0) {
      canvasIssue(issues, '/graph/connections', t('接続は main ポートの0番だけを使用してください。'));
      continue;
    }
    const pair = edge.from.node + '>' + edge.to.node;
    if (pairs.has(pair)) {
      canvasIssue(issues, '/graph/connections', t('分岐や合流は使用できません。承認経路は1本の直線にしてください。'));
      continue;
    }
    pairs.add(pair);
    outgoing.get(edge.from.node)?.push(edge);
    incoming.get(edge.to.node)?.push(edge);
  }
  const start = starts.length === 1 ? starts[0] : undefined;
  const end = ends.length === 1 ? ends[0] : undefined;
  for (const node of byId.values()) {
    const inCount = incoming.get(node.id)?.length ?? 0;
    const outCount = outgoing.get(node.id)?.length ?? 0;
    if (node.type === canvasStartType) {
      if (inCount !== 0) canvasIssue(issues, `/graph/nodes/${node.id}`, t('申請（起点）に入力の接続はできません。'));
      if (outCount !== 1) canvasIssue(issues, `/graph/nodes/${node.id}`, t('分岐や合流は使用できません。承認経路は1本の直線にしてください。'));
    } else if (node.type === canvasEndType) {
      if (outCount !== 0) canvasIssue(issues, `/graph/nodes/${node.id}`, t('払い出し（終点）から出力の接続はできません。'));
      if (inCount !== 1) canvasIssue(issues, `/graph/nodes/${node.id}`, t('分岐や合流は使用できません。承認経路は1本の直線にしてください。'));
    } else if (node.type === canvasStepType) {
      if (inCount !== 1 || outCount !== 1) {
        canvasIssue(issues, `/graph/nodes/${node.id}`, t('分岐や合流は使用できません。承認経路は1本の直線にしてください。'));
      }
    }
  }
  const visited = [];
  const seen = new Set();
  let current = start?.id;
  while (current) {
    if (seen.has(current)) {
      canvasIssue(issues, '/graph/connections', t('接続されていないノード、または循環があります。すべてのノードを申請から払い出しまで1本につないでください。'));
      break;
    }
    seen.add(current);
    visited.push(current);
    if (current === end?.id) break;
    const next = outgoing.get(current) ?? [];
    current = next.length === 1 ? next[0].to.node : undefined;
  }
  if (start && end && (visited.length !== byId.size || visited[visited.length - 1] !== end.id)) {
    if (!issues.some((entry) => entry.message === t('接続されていないノード、または循環があります。すべてのノードを申請から払い出しまで1本につないでください。'))) {
      canvasIssue(issues, '/graph/connections', t('接続されていないノード、または循環があります。すべてのノードを申請から払い出しまで1本につないでください。'));
    }
  }
  const stepNodes = visited.filter((id) => byId.get(id)?.type === canvasStepType).map((id) => byId.get(id));
  if (start && end && stepNodes.length === 0) {
    canvasIssue(issues, '/workflow/steps', t('承認段階を1つ以上配置してください。'));
  }
  if (stepNodes.length > canvasStepLimit) {
    canvasIssue(issues, '/workflow/steps', t('承認段階は最大5段です。'));
  }
  const steps = [];
  const stepKeys = new Map();
  const keys = new Set();
  const fixedApprovers = new Set();
  let managers = 0;
  for (const node of stepNodes) {
    const parameters = canvasRecord(node.parameters) ? node.parameters : {};
    let key = typeof parameters.key === 'string' ? parameters.key.trim() : '';
    if (!key) {
      key = deriveCanvasStepKey(node, keys);
    }
    if (!canvasStepKeyPattern.test(key)) {
      canvasIssue(issues, `/workflow/steps/${steps.length}/key`, t('承認段階のキーを確認してください。'));
    } else if (keys.has(key)) {
      canvasIssue(issues, `/workflow/steps/${steps.length}/key`, t('承認段階のキーが重複しています。'));
    }
    keys.add(key);
    stepKeys.set(node.id, key);
    const nodeName = canvasText(node.name);
    const parameterTitle = canvasText(parameters.title);
    const originalNode = baseNodes.get(node.id);
    let title = nodeName || parameterTitle;
    if (originalNode) {
      const originalName = canvasText(originalNode.name);
      const originalTitle = canvasText(originalNode.parameters?.title);
      const nativeRenamed = Boolean(nodeName) && nodeName !== originalName;
      const parameterEdited = Boolean(parameterTitle) && parameterTitle !== originalTitle;
      if (nativeRenamed && parameterEdited && nodeName !== parameterTitle) {
        canvasIssue(issues, `/workflow/steps/${steps.length}/title`,
          tr('ノード名「{node}」と段階名「{title}」が異なります。ノード名か段階名のどちらかに合わせてください。',
            { node: nodeName, title: parameterTitle }));
      }
      title = nativeRenamed ? nodeName : (parameterTitle || nodeName);
    } else if (nodeName && parameterTitle && nodeName !== parameterTitle
      && canvasGeneratedStepName(nodeName) && !canvasGeneratedStepName(parameterTitle)) {
      // An explicit parameter title on a newly added step wins over the
      // editor-generated card label, while a custom card rename is preserved.
      title = parameterTitle;
    }
    if (!title || title.length > 80) {
      canvasIssue(issues, `/workflow/steps/${steps.length}/title`, t('承認段階の名前は1〜80文字で入力してください。'));
    }
    const kind = parameters.kind === undefined || parameters.kind === null || parameters.kind === ''
      ? 'fixed'
      : parameters.kind;
    if (!['fixed', 'manager', 'group'].includes(kind)) {
      canvasIssue(issues, `/workflow/steps/${steps.length}/kind`, t('承認段階の種類を確認してください。'));
      continue;
    }
    const step = { key, title, kind };
    if (kind === 'fixed') {
      const approver = typeof parameters.approver_id === 'string' ? parameters.approver_id.trim() : '';
      if (!approver || !canvasReferencePattern.test(approver)) {
        canvasIssue(issues, `/workflow/steps/${steps.length}/approver_id`, t('指名承認者を選択してください。'));
      } else {
        step.approver_id = approver;
        if (fixedApprovers.has(approver)) {
          canvasIssue(issues, '/workflow/steps', t('同じ承認者を複数の段階に指定できません。'));
        }
        fixedApprovers.add(approver);
      }
    } else if (kind === 'group') {
      const group = typeof parameters.group_id === 'string' ? parameters.group_id.trim() : '';
      if (!group || !canvasReferencePattern.test(group)) {
        canvasIssue(issues, `/workflow/steps/${steps.length}/group_id`, t('承認グループを選択してください。'));
      } else {
        step.group_id = group;
      }
    } else {
      managers += 1;
    }
    steps.push(step);
  }
  if (managers > 1) {
    canvasIssue(issues, '/workflow/steps', t('上長承認の段階は1つだけ指定できます。'));
  }
  const positions = {};
  for (const node of byId.values()) {
    const x = canvasCoordinate(node.position?.x);
    const y = canvasCoordinate(node.position?.y);
    if (x === undefined || y === undefined) continue;
    const key = node.type === canvasStartType ? canvasStartKey
      : node.type === canvasEndType ? canvasEndKey
        : stepKeys.get(node.id);
    if (key) positions[key] = { x, y };
  }
  if (issues.length) return { ok: false, issues };
  const workflow = {
    schema: 'surf.catalog.workflow',
    schemaVersion: 1,
    template: steps.length === 1 ? 'single' : 'multi',
    steps,
    canvas: { version: 1, positions },
  };
  if (Number.isSafeInteger(baseWorkflow?.revision) && baseWorkflow.revision >= 0) workflow.revision = baseWorkflow.revision;
  return { ok: true, workflow, issues: [] };
}
