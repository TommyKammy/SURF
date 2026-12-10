// Stage 1b admin workflow/catalog designer.
// This module is intentionally self-contained and lazy-loadable. It talks only
// to /api/v1/catalog-designer and never mutates published revisions directly.
// The approval canvas graph adapter lives in ./approval-canvas.js and is loaded
// only when an administrator explicitly opens the visual editor.
import { categories as categoryNames, getLanguage, roles, t } from './ui.js';

const API = '/api/v1/catalog-designer';
const fieldTypes = [
  ['text', '短文'], ['textarea', '長文'], ['select', '単一選択'], ['multiselect', '複数選択'],
  ['checkbox', 'チェック'], ['date', '日付'], ['number', '数値'],
];
const operators = [
  ['equals', '等しい'], ['notEquals', '等しくない'], ['includes', '含む'], ['empty', '空'], ['notEmpty', '空でない'],
];
const templates = [['single', '単段承認'], ['multi', '多段承認']];
const canvasStartKey = '$start';
const canvasEndKey = '$end';
const canvasStepKeyPattern = /^[a-z][a-z0-9-]{0,39}$/;
const canvasCoordinateLimit = 1_000_000;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// Shared interface language: the Japanese source string is the dictionary key.
// Interpolated messages use {name} placeholders so word order can change.
function tr(template, values = {}) {
  let text = t(template);
  for (const [name, value] of Object.entries(values)) {
    text = text.split('{' + name + '}').join(String(value));
  }
  return text;
}

function hasJapanese(text) {
  return /[\u3040-\u30ff\u4e00-\u9faf]/.test(text);
}

function messageOf(value) {
  const text = String(value?.message ?? value ?? '');
  const translated = t(text);
  if (translated !== text) return translated;
  return getLanguage() === 'en' && hasJapanese(text) ? t('処理を完了できませんでした。') : text;
}

function issueText(entry) {
  const text = String(entry?.message ?? '');
  const translated = t(text);
  if (translated !== text) return translated;
  return getLanguage() === 'en' && hasJapanese(text) ? t('入力内容を確認してください。') : text;
}

function fieldTypeOptions(selected) {
  return fieldTypes.map(([value, label]) =>
    `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(t(label))}</option>`).join('');
}

function optionLines(values) {
  return (values ?? []).join('\n');
}

function readOptions(value) {
  return String(value ?? '').split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean).slice(0, 50);
}

function v(value) {
  return value === undefined || value === null ? '' : String(value);
}

function evaluateCondition(condition, answers) {
  if (!condition) return true;
  const answer = answers[condition.field];
  const empty = answer === undefined || (Array.isArray(answer) ? answer.length === 0 : answer === '');
  if (condition.operator === 'empty') return empty;
  if (condition.operator === 'notEmpty') return !empty;
  if (condition.operator === 'includes') return Array.isArray(answer) && answer.includes(condition.value);
  const equal = Array.isArray(answer)
    ? answer.length === 1 && answer[0] === condition.value
    : String(answer ?? '') === condition.value;
  return condition.operator === 'equals' ? equal : !equal;
}

function fieldVisible(field, answers) {
  return evaluateCondition(field.visibleWhen, answers);
}

// ---------------------------------------------------------------------------
// Approval canvas metadata
//
// Canvas positions are presentation only and travel in workflow.canvas. These
// read/trim helpers stay here because list/form mode must preserve metadata
// without loading the graph adapter. The graph conversion itself lives in
// ./approval-canvas.js.
// ---------------------------------------------------------------------------

function canvasRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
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

function canvasTheme() {
  const theme = document.documentElement.dataset.theme;
  if (theme === 'dark' || theme === 'light') return theme;
  return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light';
}

function fieldControl(field, value, prefix = 'field') {
  const name = `${prefix}-${field.key}`;
  const id = esc(name);
  const required = field.required ? ' required' : '';
  const marker = prefix === 'preview' ? ` data-preview-key="${esc(field.key)}"` : '';
  if (field.type === 'textarea') {
    return `<textarea id="${id}" name="${esc(name)}"${marker} rows="3" maxlength="${esc(field.maxLength ?? 2000)}"${required}>${esc(value ?? '')}</textarea>`;
  }
  if (field.type === 'select') {
    return `<select id="${id}" name="${esc(name)}"${marker}${required}><option value="">${esc(t('選択してください'))}</option>${(field.options ?? []).map((option) =>
      `<option value="${esc(option)}" ${option === value ? 'selected' : ''}>${esc(option)}</option>`).join('')}</select>`;
  }
  if (field.type === 'multiselect') {
    const selected = new Set(Array.isArray(value) ? value : []);
    return `<select id="${id}" name="${esc(name)}"${marker} multiple size="${Math.min((field.options ?? []).length || 1, 5)}"${required}>${(field.options ?? []).map((option) =>
      `<option value="${esc(option)}" ${selected.has(option) ? 'selected' : ''}>${esc(option)}</option>`).join('')}</select>`;
  }
  if (field.type === 'checkbox') {
    return `<input id="${id}" type="checkbox" name="${esc(name)}"${marker} ${value === 'true' || value === true ? 'checked' : ''}>`;
  }
  if (field.type === 'date') {
    return `<input id="${id}" type="date" name="${esc(name)}"${marker} value="${esc(value ?? '')}"${required}>`;
  }
  if (field.type === 'number') {
    return `<input id="${id}" type="number" name="${esc(name)}"${marker} value="${esc(value ?? '')}"${field.min !== undefined ? ` min="${esc(field.min)}"` : ''}${field.max !== undefined ? ` max="${esc(field.max)}"` : ''}${required}>`;
  }
  return `<input id="${id}" name="${esc(name)}"${marker} maxlength="${esc(field.maxLength ?? 2000)}" value="${esc(value ?? '')}"${required}>`;
}

let designerSheet = null;
let designerEpoch = 0;
function ensureStyles() {
  if (designerSheet) return;
  const css = `
    .designer-editor{container-type:inline-size;min-width:0;overflow-wrap:anywhere}
    .designer-editor .button{white-space:normal}
    .designer-heading{flex-wrap:wrap}
    .designer-heading .button{white-space:normal}
    .designer-toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:12px 0;min-width:0}
    .designer-toolbar .spacer{flex:1 1 auto}
    .designer-section{border-top:1px solid var(--ui-edge,#d8dce5);padding:18px 0;min-width:0}
    .designer-section:first-child{border-top:0}
    .designer-field{border:1px solid var(--ui-edge,#d8dce5);border-radius:8px;padding:12px;margin:10px 0;background:var(--ui-control,#fff);min-width:0}
    .designer-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:10px}
    @container (min-width:560px){.designer-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
    .designer-grid label,.designer-field label{display:grid;gap:4px;min-width:0;font-size:12px;color:var(--ui-muted,#5f6b7a)}
    .designer-grid input,.designer-grid select,.designer-field input,.designer-field select,.designer-field textarea{font:inherit;color:inherit;padding:7px 8px;border:1px solid var(--ui-edge,#c9d0db);border-radius:5px;background:var(--ui-control,#fff);max-width:100%;min-width:0}
    .designer-actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;margin-top:12px}
    .designer-chip{display:inline-block;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:600;background:var(--ui-neutral,#eef2fb);color:var(--ui-neutral-text,#273142);overflow-wrap:anywhere}
    .designer-chip.draft{background:var(--ui-attention,#fff4d6);color:var(--ui-attention-text,#6d4b00)}
    .designer-chip.published{background:color-mix(in srgb, var(--ui-done,#1b6448) 16%, var(--ui-canvas,#fff));color:var(--ui-done,#1b6448)}
    .designer-chip.unsaved{border:1px dashed currentColor;background:transparent;color:var(--ui-urgent,#a02839)}
    .designer-step{border-left:3px solid var(--ui-accent,#2855c7);padding:8px 12px;margin:8px 0;background:var(--ui-control,#fff);min-width:0}
    .designer-preview{border:1px dashed var(--ui-edge,#c9d0db);border-radius:8px;padding:12px;margin-top:12px;min-width:0}
    .designer-route{list-style:none;padding:0;margin:8px 0}
    .designer-route li{padding:6px 0;border-bottom:1px solid var(--ui-line,#e3e6ed);overflow-wrap:anywhere}
    .designer-diff-wrap{max-width:100%;overflow-x:auto}
    .designer-diff{width:100%;border-collapse:collapse;font-size:12px}
    .designer-diff th,.designer-diff td{text-align:left;padding:6px;border-bottom:1px solid var(--ui-line,#e3e6ed);vertical-align:top;overflow-wrap:anywhere}
    .designer-diff code{white-space:pre-wrap;overflow-wrap:anywhere}
    .designer-error{color:var(--ui-urgent,#a12a2a);font-size:12px;margin:6px 0;overflow-wrap:anywhere}
    .designer-message{font-size:12px;color:var(--ui-muted,#5f6b7a);margin:6px 0;overflow-wrap:anywhere}
    .designer-list .operation-row strong small{display:block}
    .designer-review{display:grid;gap:14px;container-type:inline-size}
    .designer-review h3{font-size:.9rem;margin:0 0 5px}
    .designer-review p,.designer-review li{overflow-wrap:anywhere}
    .designer-review ol{margin:0;padding-inline-start:1.35rem}
    .designer-dialog-actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;margin-top:14px}
    .designer-dialog-actions .button{white-space:normal}
    .designer-dialog-body{max-height:min(58vh,520px);overflow:auto;min-width:0;padding-right:2px}
    .designer-canvas-dialog{box-sizing:border-box;width:min(1480px,calc(100vw - 32px));height:min(920px,calc(100dvh - 32px));max-width:none;max-height:none;padding:0;border:0;border-radius:12px;background:var(--ui-canvas);color:var(--ui-text);box-shadow:var(--ui-shadow);overflow:hidden}
    .designer-canvas-dialog::backdrop{background:var(--ui-backdrop)}
    .designer-canvas-frame{display:flex;flex-direction:column;height:100%;min-width:0;min-height:0}
    .designer-canvas-head{display:flex;flex-wrap:wrap;align-items:flex-start;gap:10px;padding:16px 18px 10px;border-bottom:1px solid var(--ui-edge);background:var(--ui-sidebar)}
    .designer-canvas-head>div:first-child{flex:1 1 420px;min-width:0}
    .designer-canvas-head h2{margin:0 0 4px;font-size:18px}
    .designer-canvas-head p{margin:0;color:var(--ui-muted);font-size:12px;overflow-wrap:anywhere}
    .designer-canvas-head-actions{display:flex;align-items:center;gap:8px;margin-inline-start:auto}
    .designer-canvas-close{display:inline-grid;place-items:center;width:38px;height:38px;border-radius:6px;font-size:24px;line-height:1;color:var(--ui-text)}
    .designer-canvas-close:hover{background:var(--ui-hover)}
    .designer-canvas-body{display:flex;flex:1;flex-direction:column;min-width:0;min-height:0;padding:10px 14px 0}
    .designer-canvas-graph{position:relative;flex:1;min-width:0;min-height:340px;border:1px solid var(--ui-edge);border-radius:9px;overflow:hidden;background:var(--ui-canvas)}
    .designer-canvas-mount{display:block;width:100%;height:100%;min-height:340px;
      --draflow-background:var(--ui-canvas);--draflow-text:var(--ui-text);--draflow-accent:var(--ui-accent);
      --draflow-on-accent:var(--ui-on-primary);--draflow-border:var(--ui-edge);--draflow-border-strong:var(--ui-edge);
      --draflow-muted:var(--ui-muted);--draflow-edge:var(--ui-muted);--draflow-selection:var(--ui-accent);
      --draflow-font-family:inherit;--draflow-font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
    .designer-canvas-status{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-height:24px;font-size:12px;color:var(--ui-muted)}
    .designer-canvas-status strong{font-weight:600;color:var(--ui-text)}
    .designer-canvas-status[data-state="ok"]{color:var(--ui-done)}
    .designer-canvas-status[data-state="error"]{color:var(--ui-urgent)}
    .designer-canvas-errors{max-height:112px;overflow:auto;margin:6px 0 0;padding:8px 10px;border:1px solid color-mix(in srgb,var(--ui-urgent) 38%,var(--ui-edge));border-radius:7px;background:color-mix(in srgb,var(--ui-urgent) 7%,var(--ui-canvas));color:var(--ui-urgent);font-size:12px}
    .designer-canvas-errors ul{margin:0;padding-inline-start:1.2rem}
    .designer-canvas-errors li+li{margin-top:2px}
    .designer-canvas-foot{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:10px 18px 14px;border-top:1px solid var(--ui-edge);background:var(--ui-sidebar)}
    .designer-canvas-foot p{flex:1 1 420px;min-width:0;margin:0;color:var(--ui-muted);font-size:12px;overflow-wrap:anywhere}
    .designer-canvas-foot .designer-actions{margin:0;flex:0 1 auto}
    @media(max-width:760px){
      .designer-canvas-dialog{width:100vw;height:100dvh;border-radius:0}
      .designer-canvas-head{padding:12px 12px 8px}.designer-canvas-body{padding:8px 8px 0}
      .designer-canvas-graph,.designer-canvas-mount{min-height:280px}
      .designer-canvas-foot{padding:8px 12px 12px}.designer-canvas-foot .designer-actions{width:100%;justify-content:stretch}
      .designer-canvas-foot .button{flex:1 1 100%}
      .designer-actions{justify-content:stretch}.designer-dialog-actions .button{flex:1 1 100%}
    }
  `;
  if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in document) {
    try {
      designerSheet = new CSSStyleSheet();
      designerSheet.replaceSync(css);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, designerSheet];
      return;
    } catch { /* fall back to a style element */ }
  }
  const style = document.createElement('style');
  style.id = 'catalog-designer-style';
  style.textContent = css;
  document.head.append(style);
  designerSheet = style;
}

async function request(path, { method = 'GET', body, operation } = {}) {
  const headers = { 'cache-control': 'no-store' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (operation) headers['idempotency-key'] = operation;
  const response = await fetch(API + path, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) {
    const error = new Error(data?.message ?? t('処理を完了できませんでした。'));
    error.status = response.status;
    error.code = data?.code;
    throw error;
  }
  return data;
}

function statusOf(item) {
  if (item.revision === null || item.revision === undefined) return t('未公開');
  return tr('公開 v{revision}', { revision: item.revision });
}

function listHtml(items, query = '', truncated = false) {
  const needle = query.toLowerCase();
  const source = Array.isArray(items) ? items : [];
  const visible = source.filter((item) =>
    `${item.title} ${item.item_id} ${item.summary}`.toLowerCase().includes(needle));
  return `<div class="page-heading designer-heading"><div><h1>${esc(t('フォーム・承認経路'))}</h1>
    <p>${esc(t('申請種別ごとにフォームと承認経路を下書きし、検証・差分・試行の後に新しい版として公開します。'))}</p></div>
    <button class="button primary" type="button" data-designer="new">${esc(t('＋ 新しいサービス'))}</button></div>
    <label class="filters"><span class="search">⌕ <input type="search" data-designer-search value="${esc(query)}" placeholder="${esc(t('サービス名・IDで検索'))}" aria-label="${esc(t('サービスを検索'))}"></span></label>
    ${truncated ? `<p class="designer-message">${esc(t('該当が100件を超えています。検索で絞り込んでください。'))}</p>` : ''}
    <section class="card padded list designer-list">${visible.length ? visible.map((item) => `<button type="button" class="row operation-row" data-designer="open" data-item-id="${esc(item.item_id)}" data-row-id="${esc(item.item_id)}">
      <span class="normal" aria-hidden="true">◇</span>
      <span class="operation-info"><strong>${esc(item.title)}</strong>
        <span class="operation-state">${esc(statusOf(item))}</span>
        <small class="mono">${esc(item.item_id)}${item.draft_version ? ` · ${esc(tr('下書き v{version}', { version: item.draft_version }))}` : ''}</small>
      </span></button>`).join('') : `<p class="empty">${esc(t('該当するサービスはありません。'))}</p>`}</section>`;
}

function optionSelect(entries, selected, placeholder) {
  return (placeholder ? `<option value="">${esc(t(placeholder))}</option>` : '') + entries.map(([value, label]) =>
    `<option value="${esc(value)}" ${String(selected ?? '') === String(value) ? 'selected' : ''}>${esc(label)}</option>`).join('');
}

function fieldEditor(field, index, fields) {
  const earlier = fields.slice(0, index);
  const condition = field.visibleWhen ?? null;
  const referenced = condition ? fields.find((entry) => entry.key === condition.field) : null;
  const optionChoices = referenced && (referenced.type === 'select' || referenced.type === 'multiselect')
    ? referenced.options ?? []
    : referenced?.type === 'checkbox' ? ['true', 'false'] : [];
  return `<fieldset class="designer-field" data-field-index="${index}">
    <div class="designer-toolbar"><strong>${esc(tr('項目 {index}', { index: index + 1 }))}</strong><span class="spacer"></span>
      <button class="button secondary" type="button" data-designer="move-field-up" aria-label="${esc(tr('項目 {index} を上へ移動', { index: index + 1 }))}">↑</button>
      <button class="button secondary" type="button" data-designer="move-field-down" aria-label="${esc(tr('項目 {index} を下へ移動', { index: index + 1 }))}">↓</button>
      <button class="button secondary" type="button" data-designer="remove-field">${esc(t('削除'))}</button></div>
    <div class="designer-grid">
      <label>${esc(t('キー'))}<input data-prop="key" value="${esc(field.key)}" maxlength="40" pattern="[a-z][a-zA-Z0-9]*" required></label>
      <label>${esc(t('項目名'))}<input data-prop="label" value="${esc(field.label)}" maxlength="80" required></label>
      <label>${esc(t('型'))}<select data-prop="type">${fieldTypeOptions(field.type)}</select></label>
      <label>${esc(t('必須'))}<select data-prop="required"><option value="false" ${!field.required ? 'selected' : ''}>${esc(t('任意'))}</option><option value="true" ${field.required ? 'selected' : ''}>${esc(t('必須'))}</option></select></label>
      <label>${esc(t('承認者限定'))}<select data-prop="approvalOnly"><option value="false" ${!field.approvalOnly ? 'selected' : ''}>${esc(t('いいえ'))}</option><option value="true" ${field.approvalOnly ? 'selected' : ''}>${esc(t('はい'))}</option></select></label>
    </div>
    <label>${esc(t('補足'))}<input data-prop="description" value="${esc(field.description ?? '')}" maxlength="300"></label>
    ${field.type === 'text' || field.type === 'textarea' ? `<label>${esc(t('最大文字数'))}<input data-prop="maxLength" type="number" min="1" max="2000" value="${esc(field.maxLength ?? 200)}"></label>` : ''}
    ${field.type === 'select' || field.type === 'multiselect' ? `<label>${esc(t('選択肢（改行または読点区切り）'))}<textarea data-prop="options" rows="3">${esc(optionLines(field.options))}</textarea></label>` : ''}
    ${field.type === 'multiselect' ? `<label>${esc(t('最大選択数'))}<input data-prop="maxSelections" type="number" min="1" max="50" value="${esc(field.maxSelections ?? '')}"></label>` : ''}
    ${field.type === 'number' || field.type === 'date' ? `<div class="designer-grid"><label>${esc(t('最小'))}<input data-prop="min" type="${field.type === 'number' ? 'number' : 'date'}" value="${esc(field.min ?? '')}"></label><label>${esc(t('最大'))}<input data-prop="max" type="${field.type === 'number' ? 'number' : 'date'}" value="${esc(field.max ?? '')}"></label></div>` : ''}
    <div class="designer-grid">
      <label>${esc(t('表示条件の項目'))}<select data-prop="conditionField"><option value="">${esc(t('常に表示'))}</option>${earlier.map((entry) =>
        `<option value="${esc(entry.key)}" ${condition?.field === entry.key ? 'selected' : ''}>${esc(entry.label)}</option>`).join('')}</select></label>
      <label>${esc(t('演算子'))}<select data-prop="conditionOperator">${operators.map(([value, label]) =>
        `<option value="${value}" ${condition?.operator === value ? 'selected' : ''}>${esc(t(label))}</option>`).join('')}</select></label>
      <label>${esc(t('比較値'))}${optionChoices.length ? `<select data-prop="conditionValue"><option value="">${esc(t('選択してください'))}</option>${optionChoices.map((option) =>
        `<option value="${esc(option)}" ${condition?.value === option ? 'selected' : ''}>${esc(option)}</option>`).join('')}</select>` : `<input data-prop="conditionValue" value="${esc(condition?.value ?? '')}" maxlength="200">`}</label>
    </div>
  </fieldset>`;
}

function withSelected(entries, selected) {
  if (!selected || entries.some(([value]) => String(value) === String(selected))) return entries;
  return [...entries, [selected, `${selected} · ${t('利用できない参照')}`]];
}

function stepEditor(step, index, options = {}) {
  const opts = options ?? {};
  const users = Array.isArray(opts.users) ? opts.users : [];
  const allGroups = Array.isArray(opts.groups) ? opts.groups : [];
  const staff = users.filter((user) => user.staff).map((user) => [user.id, `${user.name} · ${user.department ?? ''}`]);
  const groups = allGroups.filter((group) => group.active).map((group) => [group.id, group.name]);
  return `<fieldset class="designer-step" data-step-index="${index}">
    <div class="designer-toolbar"><strong>${esc(tr('承認段階 {index}', { index: index + 1 }))}</strong><span class="spacer"></span>
      <button class="button secondary" type="button" data-designer="move-step-up" aria-label="${esc(tr('承認段階 {index} を上へ移動', { index: index + 1 }))}">↑</button>
      <button class="button secondary" type="button" data-designer="move-step-down" aria-label="${esc(tr('承認段階 {index} を下へ移動', { index: index + 1 }))}">↓</button>
      <button class="button secondary" type="button" data-designer="remove-step">${esc(t('削除'))}</button></div>
    <div class="designer-grid">
      <label>${esc(t('キー'))}<input data-prop="key" value="${esc(step.key)}" maxlength="40" required></label>
      <label>${esc(t('段階名'))}<input data-prop="title" value="${esc(step.title)}" maxlength="80" required></label>
      <label>${esc(t('種類'))}<select data-prop="kind"><option value="fixed" ${step.kind === 'fixed' ? 'selected' : ''}>${esc(t('指名した責任者'))}</option><option value="manager" ${step.kind === 'manager' ? 'selected' : ''}>${esc(t('申請者の上長'))}</option><option value="group" ${step.kind === 'group' ? 'selected' : ''}>${esc(t('承認グループ'))}</option></select></label>
      <label>${esc(t('指名承認者'))}<select data-prop="approver_id">${optionSelect(withSelected(staff, step.approver_id), step.approver_id, '選択してください')}</select></label>
      <label>${esc(t('承認グループ'))}<select data-prop="group_id">${optionSelect(withSelected(groups, step.group_id), step.group_id, '選択してください')}</select></label>
    </div>
  </fieldset>`;
}

const diffAreaLabels = { meta: 'サービス情報', field: 'フォーム項目', workflow: '承認経路' };
const diffChangeLabels = { added: '新規', removed: '削除済み', changed: '変更' };
const metaLabels = {
  title: 'サービス名', summary: '説明', category: '業務カテゴリ',
  fulfillment_group_id: '払い出し先グループ', template: '承認方式',
};

function diffLabel(entry) {
  if (entry.label) return entry.label;
  return t(metaLabels[entry.key] ?? entry.key);
}

function diffHtml(changes) {
  if (!changes?.length) return `<p class="designer-message">${esc(t('公開版と下書きに差分はありません。'))}</p>`;
  return `<div class="designer-diff-wrap"><table class="designer-diff"><thead><tr><th>${esc(t('区分'))}</th><th>${esc(t('変更'))}</th><th>${esc(t('項目'))}</th><th>${esc(t('変更前'))}</th><th>${esc(t('変更後'))}</th></tr></thead><tbody>${changes.map((entry) =>
    `<tr><td>${esc(t(diffAreaLabels[entry.area] ?? entry.area))}</td><td>${esc(t(diffChangeLabels[entry.change] ?? entry.change))}</td><td>${esc(diffLabel(entry))}</td><td><code>${esc(JSON.stringify(entry.before ?? '').slice(0, 160))}</code></td><td><code>${esc(JSON.stringify(entry.after ?? '').slice(0, 160))}</code></td></tr>`).join('')}</tbody></table></div>`;
}

function revisionHtml(revisions) {
  if (!revisions?.length) return `<p class="designer-message">${esc(t('公開版はまだありません。'))}</p>`;
  return `<div class="designer-list">${revisions.map((entry) => `<div class="designer-step">
    <div class="designer-toolbar"><strong>v${esc(entry.revision)} · ${esc(entry.title)}</strong>
      <span class="designer-chip published">${esc(t('公開版'))}</span><span class="spacer"></span>
      <button class="button secondary" type="button" data-designer="restore-draft" data-revision="${esc(entry.revision)}">${esc(t('下書きに戻す'))}</button>
      <button class="button secondary" type="button" data-designer="restore-publish" data-revision="${esc(entry.revision)}">${esc(t('新しい版として公開'))}</button></div>
    <small>${esc(entry.created_by_name ?? t('不明'))} · ${esc(entry.created_at ?? '')}${entry.restored_from ? ` · ${esc(tr('v{revision} から復元', { revision: entry.restored_from }))}` : ''}</small>
  </div>`).join('')}</div>`;
}

function editorHtml(item, options = {}) {
  const value = item ?? {};
  const opts = options ?? {};
  const published = value.published;
  const draft = value.draft;
  const users = Array.isArray(opts.users) ? opts.users : [];
  const allGroups = Array.isArray(opts.groups) ? opts.groups : [];
  const categories = Array.isArray(opts.categories) ? opts.categories : [];
  const source = draft ?? published ?? {
    title: '', summary: '', category: 'other', fulfillment_group_id: allGroups.find((group) => group.active)?.id ?? '',
    fields: [{ key: 'reason', label: t('申請理由'), type: 'textarea', required: true, maxLength: 600 }],
    workflow: {
      schemaVersion: 1, template: 'single',
      steps: [{ key: 'owner', title: t('システム責任者'), kind: 'fixed', approver_id: users.find((user) => user.staff)?.id }],
    },
  };
  const fields = clone(source.fields ?? []);
  const steps = clone(source.workflow?.steps ?? []);
  const canvasMetadata = normalizeCanvasMetadata(source.workflow?.canvas);
  const canvasValue = canvasMetadata ? JSON.stringify(canvasMetadata) : '';
  const workflowRevision = Number.isSafeInteger(source.workflow?.revision) && source.workflow.revision >= 0
    ? source.workflow.revision
    : '';
  const categoryOptions = categories.map((category) => [category, t(categoryNames[category] ?? category)]);
  const groups = allGroups.filter((group) => group.active).map((group) => [group.id, group.name]);
  const requesters = users.map((user) => [user.id, `${user.name} · ${t(roles[user.role] ?? user.role)}`]);
  const defaultRequester = users.find((user) => user.role === 'requester')?.id
    ?? users.find((user) => !user.staff)?.id
    ?? users[0]?.id;
  return `<div class="designer-editor" data-item-id="${esc(value.item_id ?? '')}" data-draft-version="${esc(draft?.version ?? 0)}" data-base-revision="${esc(draft?.base_revision ?? published?.revision ?? '')}">
    <div class="designer-toolbar">
      <span class="designer-chip ${published ? 'published' : ''}">${published ? esc(tr('公開中 v{revision}', { revision: published.revision })) : esc(t('未公開'))}</span>
      ${draft ? `<span class="designer-chip draft">${esc(tr('下書き v{version}', { version: draft.version }))}${draft.restored_from ? ` · ${esc(tr('v{revision} から復元', { revision: draft.restored_from }))}` : ''}</span>` : ''}
      <span class="designer-chip unsaved" data-designer-unsaved hidden>${esc(t('未保存の変更'))}</span>
      <span class="spacer"></span>
      ${draft ? `<button class="button secondary" type="button" data-designer="discard" title="${esc(t('保存済みの下書きを削除します。公開版は残ります。'))}">${esc(t('下書きを削除'))}</button>` : ''}
      <button class="button secondary" type="button" data-designer="diff">${esc(t('変更差分'))}</button>
      <button class="button primary" type="button" data-designer="publish">${esc(published ? t('新しい版として公開') : t('初版を公開'))}</button>
    </div>
    <form data-designer-form="editor" novalidate>
      <input type="hidden" data-prop="canvas" value="${esc(canvasValue)}">
      <input type="hidden" data-prop="workflowRevision" value="${esc(workflowRevision)}">
      <section class="designer-section">
        <h2>${esc(t('サービス情報'))}</h2>
        <div class="designer-grid">
          <label>${esc(t('サービスID'))}<input data-prop="item_id" value="${esc(value.item_id ?? '')}" ${published || draft ? 'readonly' : ''} maxlength="40" pattern="[a-z][a-z-]{1,39}" required></label>
          <label>${esc(t('サービス名'))}<input data-prop="title" value="${esc(source.title)}" maxlength="120" required></label>
          <label>${esc(t('業務カテゴリ'))}<select data-prop="category">${optionSelect(categoryOptions, source.category)}</select></label>
          <label>${esc(t('払い出し先グループ'))}<select data-prop="fulfillment_group_id">${optionSelect(groups, source.fulfillment_group_id)}</select></label>
        </div>
        <label>${esc(t('説明'))}<textarea data-prop="summary" rows="2" maxlength="600" required>${esc(source.summary)}</textarea></label>
      </section>
      <section class="designer-section">
        <div class="designer-toolbar"><h2>${esc(t('フォーム項目'))}</h2><span class="spacer"></span>
          <button class="button secondary" type="button" data-designer="add-field">${esc(t('＋ 項目を追加'))}</button></div>
        <p class="designer-message">${esc(t('項目は上から順に表示します。表示条件は前の項目だけを参照でき、非表示になった回答は保存・必須判定されません。'))}</p>
        <div data-designer-fields>${fields.map((entry, index) => fieldEditor(entry, index, fields)).join('')}</div>
      </section>
      <section class="designer-section">
        <div class="designer-toolbar"><h2>${esc(t('承認経路'))}</h2><span class="spacer"></span>
          <button class="button secondary" type="button" data-designer="open-canvas" aria-haspopup="dialog">${esc(t('ビジュアルエディタを開く'))}</button>
          <button class="button secondary" type="button" data-designer="add-step">${esc(t('＋ 承認段階を追加'))}</button></div>
        <p class="designer-message">${esc(t('1段なら単段承認、2段以上なら多段承認です。各段階は1名が判断し、申請者本人と重複する承認者は公開前の試行で検出します。'))}</p>
        <p class="designer-message">${esc(t('キャンバスでは接続線が承認順です。ノードの位置は見た目だけに使われ、フォーム項目と表示条件はそのまま保持されます。'))}</p>
        <div data-designer-steps>${steps.map((entry, index) => stepEditor(entry, index, options)).join('')}</div>
      </section>
      <p class="designer-error" data-designer-error role="alert"></p>
      <div class="designer-actions">
        <button class="button secondary" type="submit">${esc(t('下書きを保存'))}</button>
        <button class="button primary" type="button" data-designer="preview">${esc(t('下書きを保存して試す'))}</button>
      </div>
    </form>
    <section class="designer-section" data-designer-preview-section>
      <h2>${esc(t('申請者別プレビュー'))}</h2>
      <p class="designer-message">${esc(t('申請は作成しません。依頼者を切り替え、条件分岐の両方を入力して経路と判断回数を確認できます。'))}</p>
      <form data-designer-form="preview" class="designer-preview">
        <div class="designer-grid"><label>${esc(t('試行する依頼者'))}<select data-preview-requester>${optionSelect(requesters, defaultRequester)}</select></label></div>
        <div data-preview-fields></div>
        <p class="designer-error" data-preview-error role="alert"></p>
        <div class="designer-actions"><button class="button primary" type="submit">${esc(t('入力を確認'))}</button></div>
        <div data-preview-result></div>
      </form>
    </section>
    <section class="designer-section"><h2>${esc(t('変更差分'))}</h2><div data-designer-diff>${diffHtml(item.diff)}</div></section>
    <section class="designer-section"><h2>${esc(t('公開履歴'))}</h2>${revisionHtml(item.revisions)}</section>
  </div>`;
}

function detailHtml(item, options = {}) {
  const value = item ?? {};
  const title = value.title || value.draft?.title || value.published?.title || t('新しいサービス');
  return `<header class="detail-bar"><span><b>${esc(t('フォーム・承認経路'))}</b></span>
    <button type="button" class="back" data-designer="close" aria-label="${esc(t('詳細を閉じる'))}" title="${esc(t('詳細を閉じる'))}">×</button></header>
    <div class="detail-body">${value.item_id ? `<small class="mono">${esc(value.item_id)}</small>` : ''}
      <h2 tabindex="-1">${esc(title)}</h2>
      ${editorHtml(item, options)}<div data-designer-reload></div></div>`;
}

function entryName(entries, id) {
  return (Array.isArray(entries) ? entries : []).find((entry) => String(entry.id) === String(id))?.name ?? '';
}

function stepSummary(step, index, users, groups) {
  const title = step.title || tr('承認段階 {index}', { index: index + 1 });
  const kind = step.kind === 'manager'
    ? t('申請者の上長')
    : step.kind === 'group'
      ? entryName(groups, step.group_id) || t('承認グループ')
      : entryName(users, step.approver_id) || t('指名承認者');
  return `${title} · ${kind}`;
}

function publishReviewHtml({ definition, changes, users = [], groups = [], published = null, draft = null } = {}) {
  const steps = definition?.workflow?.steps ?? [];
  const group = entryName(groups, definition?.fulfillment_group_id) || definition?.fulfillment_group_id || t('未選択');
  const revisionText = published?.revision
    ? tr('公開中 v{revision} から新しい版を作成します。', { revision: published.revision })
    : t('公開版はありません。初版として公開します。');
  return `<div class="designer-review">
    <section><h3>${esc(t('対象サービス'))}</h3>
      <p><strong>${esc(definition?.title || '')}</strong><br><small class="mono">${esc(definition?.item_id || '')}</small></p></section>
    <section><h3>${esc(t('公開する版'))}</h3>
      <p>${esc(revisionText)}${draft?.version ? `<br>${esc(tr('下書き v{version} を公開します。', { version: draft.version }))}` : ''}</p></section>
    <section><h3>${esc(t('承認段階'))}</h3>
      ${steps.length ? `<ol>${steps.map((step, index) =>
        `<li>${esc(stepSummary(step, index, users, groups))}</li>`).join('')}</ol>`
        : `<p>${esc(t('承認段階がありません。'))}</p>`}</section>
    <section><h3>${esc(t('払い出し先'))}</h3><p>${esc(group)}</p></section>
    <section><h3>${esc(t('変更差分'))}</h3>${diffHtml(changes)}</section>
  </div>`;
}

function collectEditor(form) {
  const root = form.closest('.designer-editor');
  const value = (scope, prop) => scope.querySelector(`[data-prop="${prop}"]`)?.value ?? '';
  const fields = [...form.querySelectorAll('[data-field-index]')].map((element) => {
    const type = value(element, 'type');
    const field = {
      key: value(element, 'key').trim(),
      label: value(element, 'label').trim(),
      type,
      required: value(element, 'required') === 'true',
      approvalOnly: value(element, 'approvalOnly') === 'true',
    };
    const description = value(element, 'description').trim();
    if (description) field.description = description;
    if (type === 'text' || type === 'textarea') field.maxLength = Number(value(element, 'maxLength') || 200);
    if (type === 'select' || type === 'multiselect') field.options = readOptions(value(element, 'options'));
    if (type === 'multiselect') {
      const maximum = value(element, 'maxSelections');
      if (maximum) field.maxSelections = Number(maximum);
    }
    if (type === 'number' || type === 'date') {
      const min = value(element, 'min');
      const max = value(element, 'max');
      if (min !== '') field.min = type === 'number' ? Number(min) : min;
      if (max !== '') field.max = type === 'number' ? Number(max) : max;
    }
    const conditionField = value(element, 'conditionField');
    if (conditionField) {
      const operator = value(element, 'conditionOperator') || 'equals';
      const condition = { field: conditionField, operator };
      if (operator !== 'empty' && operator !== 'notEmpty') condition.value = value(element, 'conditionValue');
      field.visibleWhen = condition;
    }
    return field;
  });
  const steps = [...form.querySelectorAll('[data-step-index]')].map((element) => {
    const kind = value(element, 'kind');
    const step = { key: value(element, 'key').trim(), title: value(element, 'title').trim(), kind };
    if (kind === 'fixed') step.approver_id = value(element, 'approver_id');
    if (kind === 'group') step.group_id = value(element, 'group_id');
    return step;
  });
  const workflow = {
    schema: 'surf.catalog.workflow',
    schemaVersion: 1,
    template: steps.length === 1 ? 'single' : 'multi',
    steps,
  };
  const revisionText = value(form, 'workflowRevision');
  const revision = Number(revisionText);
  if (revisionText !== '' && Number.isSafeInteger(revision) && revision >= 0) workflow.revision = revision;
  let canvas = null;
  const canvasText = value(form, 'canvas');
  if (canvasText) {
    try { canvas = normalizeCanvasMetadata(JSON.parse(canvasText)); } catch { canvas = null; }
  }
  const prunedCanvas = canvas ? pruneCanvasMetadata(canvas, steps) : null;
  if (prunedCanvas) workflow.canvas = prunedCanvas;
  return {
    item_id: value(root, 'item_id').trim(),
    title: value(form, 'title').trim(),
    summary: value(form, 'summary').trim(),
    category: value(form, 'category'),
    fulfillment_group_id: value(form, 'fulfillment_group_id'),
    fields,
    workflow,
  };
}

function previewAnswers(form) {
  const answers = {};
  for (const element of form.querySelectorAll('[data-preview-key]')) {
    const key = element.dataset.previewKey;
    if (element.multiple) answers[key] = [...element.selectedOptions].map((option) => option.value);
    else if (element.type === 'checkbox') answers[key] = element.checked ? 'true' : 'false';
    else answers[key] = element.value;
  }
  return answers;
}

function previewFieldsHtml(fields, answers) {
  return fields.filter((field) => fieldVisible(field, answers)).map((field) =>
    `<label class="designer-field"><span>${esc(field.label)}${field.required ? ` <span class="designer-chip">${esc(t('必須'))}</span>` : ''}</span>
      <span data-preview-wrap="${esc(field.key)}">${fieldControl(field, answers[field.key], 'preview')}</span>
      ${field.description ? `<small>${esc(field.description)}</small>` : ''}</label>`).join('');
}

function previewResultHtml(result) {
  if (!result) return '';
  const issues = result.validation.issues ?? [];
  return `<div class="designer-preview">
    <p><strong>${esc(result.validation.ok ? t('入力と承認経路を確認できました。') : t('確認が必要な項目があります。'))}</strong>
      ${esc(tr('申請件数は増えません（非表示 {hidden} 件、判断 {decisions} 回）。', { hidden: result.hidden_fields.length, decisions: result.decisions }))}</p>
    ${issues.length ? `<ul class="designer-error">${issues.map((entry) => `<li>${esc(issueText(entry))}（${esc(entry.path)}）</li>`).join('')}</ul>` : ''}
    ${result.route ? `<ol class="designer-route">${result.route.steps.map((step) =>
      `<li>${esc(step.title)} · ${esc(step.approver_name)}${step.kind === 'group' ? esc(t('（グループから指名）')) : ''}</li>`).join('')}</ol>` : ''}
    <details><summary>${esc(t('正規化された回答'))}</summary><pre>${esc(JSON.stringify(result.answers, null, 2))}</pre></details>
  </div>`;
}

export function startCatalogDesigner({
  main, detail, shell, notify = () => {}, user, initialItemId,
  dialog = null, dialogContent = null, openDialog = null, rememberLocation = () => {},
  setNavigationGuard = null,
} = {}) {
  ensureStyles();
  const mainEl = main ?? document.querySelector('#main');
  const detailEl = detail ?? document.querySelector('#item-detail');
  const shellEl = shell ?? document.querySelector('#shell');
  if (!mainEl || !detailEl || !shellEl) throw new Error('catalog designer requires the workspace shell');
  const dialogEl = dialog ?? document.querySelector('#dialog');
  const dialogBody = dialogContent ?? document.querySelector('#dialog-content');
  const showDialog = openDialog ?? ((title, content) => {
    if (!dialogEl || !dialogBody) return;
    dialogBody.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">${esc(title)}</h2></div>${content}`;
    if (!dialogEl.open) dialogEl.showModal();
  });
  const epoch = ++designerEpoch;
  detailEl.hidden = true;
  shellEl.classList.remove('reading');
  if (user && user.role !== 'admin') {
    mainEl.innerHTML = `<div class="card padded"><h1>${esc(t('権限がありません。'))}</h1><p>${esc(t('ワークフロー設定は管理者だけが操作できます。'))}</p></div>`;
    return { dispose() {}, reload: async () => {}, open: async () => {}, close: () => {} };
  }
  const controller = new AbortController();
  const signal = controller.signal;
  const isCurrent = () => epoch === designerEpoch && !signal.aborted;
  let options = null;
  let optionsRequest = null;
  let items = [];
  let truncated = false;
  let current = null;
  let query = '';
  let baseline = null;
  let leavePrompt = null;
  let activeDialog = null;
  let canvasSession = null;
  let canvasOpening = false;
  let listSeq = 0;
  let searchTimer = 0;
  let viewSerial = 0;
  const pendingOperations = new Map();

  function operationKey(scope, fingerprint) {
    const existing = pendingOperations.get(scope);
    if (existing && existing.fingerprint === fingerprint) return existing.key;
    const key = crypto.randomUUID();
    pendingOperations.set(scope, { key, fingerprint });
    return key;
  }

  function clearOperation(scope) {
    pendingOperations.delete(scope);
  }

  function clearOperationsFor(itemId) {
    if (!itemId) {
      pendingOperations.clear();
      return;
    }
    for (const scope of [...pendingOperations.keys()]) {
      if (scope.startsWith(itemId + ':')) pendingOperations.delete(scope);
    }
  }

  async function fetchOptions() {
    const data = await request('/options');
    if (!isCurrent()) return null;
    options = data;
    return data;
  }

  function ensureOptions() {
    if (options) return Promise.resolve(options);
    if (!optionsRequest) {
      optionsRequest = fetchOptions().finally(() => { optionsRequest = null; });
    }
    return optionsRequest;
  }

  function setEditorError(message) {
    const error = detailEl.querySelector('[data-designer-error]');
    if (error && !detailEl.hidden) error.textContent = message;
    else notify(message);
  }

  function failureText(failure) {
    const message = messageOf(failure);
    return failure?.status === 409
      ? `${message} ${t('入力内容は保持しています。最新の内容を確認するまで、この画面の入力は上書きされません。')}`
      : message;
  }

  function editorSnapshot() {
    const form = detailEl.querySelector('[data-designer-form="editor"]');
    return form ? JSON.stringify(collectEditor(form)) : null;
  }

  function hasUnsavedChanges() {
    if (!isCurrent() || detailEl.hidden || baseline === null) return false;
    const snapshot = editorSnapshot();
    return snapshot !== null && snapshot !== baseline;
  }

  function updateUnsavedChip() {
    const chip = detailEl.querySelector('[data-designer-unsaved]');
    if (chip) chip.hidden = !hasUnsavedChanges();
  }

  function setBaseline() {
    baseline = editorSnapshot();
    updateUnsavedChip();
  }

  function canvasCloseButton() {
    return detailEl.querySelector('[data-designer="open-canvas"]');
  }

  function closeCanvas({ restoreFocus = true } = {}) {
    const session = canvasSession;
    canvasOpening = false;
    if (!session) return;
    canvasSession = null;
    try { session.editor?.destroy?.(); } catch { /* the vendor editor is already gone */ }
    try { if (session.dialog.open) session.dialog.close(); } catch { /* dialog already closed */ }
    session.dialog.remove();
    const trigger = canvasCloseButton();
    if (trigger) {
      trigger.disabled = false;
      trigger.removeAttribute('aria-busy');
    }
    if (restoreFocus && isCurrent() && !detailEl.hidden) {
      requestAnimationFrame(() => canvasCloseButton()?.focus?.({ preventScroll: true }));
    }
  }

  function requestCloseCanvas() {
    const session = canvasSession;
    if (!session) return true;
    if (session.applied || !session.dirty) {
      closeCanvas();
      return true;
    }
    if (!window.confirm(t('キャンバスの変更はまだフォームに反映されていません。破棄して閉じますか？'))) return false;
    closeCanvas();
    return true;
  }

  async function openCanvas() {
    if (!isCurrent() || detailEl.hidden) return;
    if (canvasSession) {
      canvasSession.focus();
      return;
    }
    if (canvasOpening) return;
    const form = detailEl.querySelector('[data-designer-form="editor"]');
    if (!form) return;
    canvasOpening = true;
    const trigger = canvasCloseButton();
    if (trigger) {
      trigger.disabled = true;
      trigger.setAttribute('aria-busy', 'true');
    }
    const definition = collectEditor(form);
    const view = viewSerial;
    let createWorkflowEditor;
    let canvasGraphFromWorkflow;
    let canvasNodeTypes;
    let canvasWorkflowFromGraph;
    try {
      // The graph adapter and full editor are intentionally loaded only by this explicit click.
      const [canvasModule, vendorModule] = await Promise.all([
        import('./approval-canvas.js'),
        import('./vendor/draflow-editor.js'),
      ]);
      ({ canvasGraphFromWorkflow, canvasNodeTypes, canvasWorkflowFromGraph } = canvasModule);
      ({ createWorkflowEditor } = vendorModule);
    } catch {
      canvasOpening = false;
      if (trigger && isCurrent()) {
        trigger.disabled = false;
        trigger.removeAttribute('aria-busy');
      }
      if (isCurrent()) setEditorError(t('キャンバスを読み込めませんでした。管理者に確認してください。'));
      return;
    }
    if (!isCurrent() || view !== viewSerial || detailEl.hidden) {
      canvasOpening = false;
      if (trigger) {
        trigger.disabled = false;
        trigger.removeAttribute('aria-busy');
      }
      return;
    }
    if (typeof createWorkflowEditor !== 'function'
      || typeof canvasGraphFromWorkflow !== 'function'
      || typeof canvasNodeTypes !== 'function'
      || typeof canvasWorkflowFromGraph !== 'function') {
      canvasOpening = false;
      if (trigger) {
        trigger.disabled = false;
        trigger.removeAttribute('aria-busy');
      }
      setEditorError(t('キャンバスを読み込めませんでした。管理者に確認してください。'));
      return;
    }
    const initialGraph = canvasGraphFromWorkflow(definition.workflow, {
      itemId: definition.item_id, title: definition.title,
    });
    const nodeTypes = canvasNodeTypes(options ?? {}, definition.workflow);
    const dialog = document.createElement('dialog');
    dialog.className = 'designer-canvas-dialog';
    dialog.setAttribute('aria-labelledby', 'designer-canvas-title');
    dialog.innerHTML = `<div class="designer-canvas-frame">
      <header class="designer-canvas-head">
        <div><h2 id="designer-canvas-title" tabindex="-1">${esc(t('承認経路キャンバス'))}</h2>
          <p>${esc(t('申請から払い出しまでの承認順を、ノードと接続線で編集します。ノードの追加・変更・削除と、接続線による順序の変更ができます。'))}</p>
          <p>${esc(t('接続線を選択して「接続にノードを挿入」を使うと、経路の途中に承認段階を追加できます。'))}</p></div>
        <div class="designer-canvas-head-actions">
          <span class="designer-canvas-status" data-canvas-status role="status" aria-live="polite"></span>
          <button class="designer-canvas-close" type="button" data-canvas-action="close" aria-label="${esc(t('キャンバスを閉じる'))}" title="${esc(t('キャンバスを閉じる'))}">×</button>
        </div>
      </header>
      <div class="designer-canvas-body">
        <div class="designer-canvas-graph"><div class="designer-canvas-mount" data-canvas-host></div></div>
        <div class="designer-canvas-errors" data-canvas-errors role="alert" hidden></div>
      </div>
      <footer class="designer-canvas-foot">
        <p>${esc(t('キャンバスの編集は「フォームに反映」を押すまで下書きに保存されません。反映後に下書き保存・試行・公開してください。試行は申請を作成しません。'))}</p>
        <div class="designer-actions">
          <button class="button secondary" type="button" data-canvas-action="close">${esc(t('キャンバスを閉じる'))}</button>
          <button class="button primary" type="button" data-canvas-action="apply" disabled>${esc(t('フォームに反映'))}</button>
        </div>
      </footer>
    </div>`;
    document.body.append(dialog);
    const host = dialog.querySelector('[data-canvas-host]');
    const status = dialog.querySelector('[data-canvas-status]');
    const errors = dialog.querySelector('[data-canvas-errors]');
    const applyButton = dialog.querySelector('[data-canvas-action="apply"]');
    let latestGraph = initialGraph;
    const session = {
      dialog,
      editor: null,
      dirty: false,
      applied: false,
      focus: () => host?.shadowRoot?.querySelector('.canvas')?.focus?.({ preventScroll: true }),
    };
    const renderCanvasState = () => {
      const result = canvasWorkflowFromGraph(latestGraph, definition.workflow);
      if (result.ok) {
        status.textContent = tr('{count}段階 · 保存できます', { count: result.workflow.steps.length });
        status.dataset.state = 'ok';
        errors.hidden = true;
        errors.innerHTML = '';
        applyButton.disabled = false;
      } else {
        status.textContent = t('確認が必要です');
        status.dataset.state = 'error';
        errors.hidden = false;
        errors.innerHTML = `<ul>${result.issues.slice(0, 12).map((entry) => `<li>${esc(entry.message)}</li>`).join('')}</ul>`;
        applyButton.disabled = true;
      }
    };
    try {
      session.editor = createWorkflowEditor(host, {
        workflow: initialGraph,
        nodeTypes,
        locale: getLanguage() === 'en' ? 'en' : 'ja',
        theme: canvasTheme(),
        onChange(next) {
          latestGraph = next;
          session.dirty = true;
          renderCanvasState();
        },
      });
    } catch {
      canvasOpening = false;
      dialog.remove();
      if (trigger) {
        trigger.disabled = false;
        trigger.removeAttribute('aria-busy');
      }
      setEditorError(t('キャンバスを読み込めませんでした。管理者に確認してください。'));
      return;
    }
    canvasOpening = false;
    // Chrome can block the vendor's shadow <style> under style-src 'self'.
    // Its text is trusted, static CSS, so re-adopt it as a constructable sheet.
    try {
      const styleElement = host.shadowRoot.querySelector('style');
      const css = styleElement?.textContent;
      if (!css) throw new Error('Canvas editor styles are unavailable');
      if (!styleElement.sheet) {
        if (typeof CSSStyleSheet !== 'function') throw new Error('Constructable stylesheets are unavailable');
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        host.shadowRoot.adoptedStyleSheets = [...host.shadowRoot.adoptedStyleSheets, sheet];
      }
    } catch {
      try { session.editor?.destroy?.(); } catch { /* the vendor editor is already gone */ }
      dialog.remove();
      if (trigger) {
        trigger.disabled = false;
        trigger.removeAttribute('aria-busy');
      }
      setEditorError(getLanguage() === 'en'
        ? 'The canvas styles could not be loaded. Ask an administrator to check the content security policy.'
        : t('キャンバスのスタイルを読み込めませんでした。管理者に確認してください。'));
      return;
    }
    canvasSession = session;
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      requestCloseCanvas();
    });
    dialog.addEventListener('click', (event) => {
      const action = event.target.closest('[data-canvas-action]')?.dataset.canvasAction;
      if (!action) return;
      if (action === 'close') {
        requestCloseCanvas();
        return;
      }
      if (action !== 'apply' || !isCurrent() || view !== viewSerial) return;
      const result = canvasWorkflowFromGraph(session.editor.getWorkflow(), definition.workflow);
      if (!result.ok) {
        renderCanvasState();
        return;
      }
      const liveForm = detailEl.querySelector('[data-designer-form="editor"]');
      const container = liveForm?.querySelector('[data-designer-steps]');
      if (!liveForm || !container) return;
      container.innerHTML = result.workflow.steps.map((entry, index) => stepEditor(entry, index, options ?? {})).join('');
      const canvasInput = liveForm.querySelector('[data-prop="canvas"]');
      if (canvasInput) canvasInput.value = JSON.stringify(result.workflow.canvas);
      session.applied = true;
      session.dirty = false;
      updateUnsavedChip();
      notify(t('承認経路をフォームに反映しました。下書き保存・試行・公開に反映されます。'));
      closeCanvas();
    });
    renderCanvasState();
    dialog.showModal();
    requestAnimationFrame(() => {
      if (!canvasSession) return;
      try { session.editor.fitView(); } catch { /* initial layout is still usable */ }
      session.focus();
    });
  }

  function dialogActions(actions) {
    return `<div class="designer-dialog-actions">${actions.map((action) =>
      `<button type="button" class="button ${action.primary ? 'primary' : 'secondary'}" data-designer-choice="${esc(action.value)}">${esc(t(action.label))}</button>`).join('')}</div>`;
  }

  function openChoiceDialog({ title, body, actions, onChoice = null, focusValue = 'cancel' }) {
    if (!dialogEl || !dialogBody || activeDialog) return Promise.resolve('cancel');
    return new Promise((resolve) => {
      let settled = false;
      let busy = false;
      const cleanup = () => {
        dialogBody.removeEventListener('click', onClick);
        dialogEl.removeEventListener('close', onClose);
        activeDialog = null;
      };
      const finish = (choice) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (dialogEl.open) dialogEl.close();
        resolve(choice);
      };
      const enable = () => {
        dialogBody.querySelectorAll('[data-designer-choice]').forEach((button) => { button.disabled = false; });
      };
      const render = (message = '') => {
        showDialog(title, `<div class="designer-dialog-body">${body}</div>
          <p class="designer-error" data-designer-dialog-error role="alert"${message ? '' : ' hidden'}>${esc(message)}</p>
          ${dialogActions(actions)}`);
        requestAnimationFrame(() => {
          dialogBody.querySelector(`[data-designer-choice="${focusValue}"]`)?.focus?.();
        });
      };
      const onClose = () => {
        if (!dialogEl.open) finish('cancel');
      };
      const onClick = async (event) => {
        const button = event.target.closest('[data-designer-choice]');
        if (!button || !dialogBody.contains(button) || busy) return;
        event.preventDefault();
        const choice = button.dataset.designerChoice;
        if (choice === 'cancel') { finish('cancel'); return; }
        busy = true;
        dialogBody.querySelectorAll('[data-designer-choice]').forEach((entry) => { entry.disabled = true; });
        try {
          if (onChoice && await onChoice(choice) === false) {
            busy = false;
            enable();
            return;
          }
          finish(choice);
        } catch (failure) {
          busy = false;
          enable();
          const error = dialogBody.querySelector('[data-designer-dialog-error]');
          if (error) {
            error.hidden = false;
            error.textContent = failureText(failure);
          }
        }
      };
      activeDialog = { finish };
      dialogBody.addEventListener('click', onClick);
      dialogEl.addEventListener('close', onClose);
      render();
    });
  }

  function promptUnsavedChanges() {
    if (leavePrompt) return leavePrompt;
    leavePrompt = openChoiceDialog({
      title: t('未保存の変更があります'),
      body: `<p>${esc(t('未保存の変更があります。移動する前にどうしますか？'))}</p>
        <p class="muted">${esc(t('下書きを保存すると保存済みの下書きに反映されます。破棄するのはこの画面の未保存分だけで、既存の下書きは削除しません。'))}</p>`,
      actions: [
        { value: 'cancel', label: '編集を続ける' },
        { value: 'save', label: '下書きを保存' },
        { value: 'discard', label: '変更を破棄' },
      ],
      onChoice: async (choice) => {
        if (choice !== 'save') return true;
        await saveEditor({ silent: true, refresh: false });
        return true;
      },
    }).finally(() => { leavePrompt = null; });
    return leavePrompt;
  }

  function syncEditorChrome(item) {
    const root = detailEl.querySelector('.designer-editor');
    if (!root) return;
    root.dataset.itemId = item.item_id ?? '';
    root.dataset.draftVersion = item.draft?.version ?? 0;
    root.dataset.baseRevision = item.draft?.base_revision ?? item.published?.revision ?? '';
    const input = root.querySelector('[data-prop="item_id"]');
    if (input && item.item_id) {
      input.value = item.item_id;
      input.readOnly = true;
    }
    const toolbar = root.querySelector('.designer-toolbar');
    if (!toolbar) return;
    let draftChip = toolbar.querySelector('.designer-chip.draft');
    if (item.draft) {
      if (!draftChip) {
        draftChip = document.createElement('span');
        draftChip.className = 'designer-chip draft';
        const statusChip = toolbar.querySelector('.designer-chip');
        if (statusChip) statusChip.after(draftChip);
        else toolbar.prepend(draftChip);
      }
      draftChip.textContent = `${tr('下書き v{version}', { version: item.draft.version })}${item.draft.restored_from ? ` · ${tr('v{revision} から復元', { revision: item.draft.restored_from })}` : ''}`;
      if (!toolbar.querySelector('[data-designer="discard"]')) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button secondary';
        button.dataset.designer = 'discard';
        button.textContent = t('下書きを削除');
        button.title = t('保存済みの下書きを削除します。公開版は残ります。');
        const spacer = toolbar.querySelector('.spacer');
        if (spacer) spacer.after(button);
        else toolbar.append(button);
      }
    } else {
      draftChip?.remove();
      toolbar.querySelector('[data-designer="discard"]')?.remove();
    }
  }

  function showDetail(item) {
    if (!isCurrent()) return;
    current = item;
    detailEl.hidden = false;
    shellEl.classList.add('reading');
    detailEl.innerHTML = detailHtml(item, options ?? {});
    bindPreviewControls(detailEl);
    renderPreviewFields();
    setBaseline();
    requestAnimationFrame(() => {
      if (isCurrent()) detailEl.querySelector('h2')?.focus?.();
    });
  }

  function closeDetail({ restoreFocus = true, focusSearch = false } = {}) {
    closeCanvas({ restoreFocus: false });
    const itemId = current?.item_id || detailEl.querySelector('.designer-editor')?.dataset.itemId || '';
    viewSerial += 1;
    detailEl.hidden = true;
    shellEl.classList.remove('reading');
    current = null;
    baseline = null;
    leavePrompt = null;
    mainEl.querySelector('[data-designer="open"].active')?.classList.remove('active');
    try {
      const [route, query = ''] = location.hash.slice(1).split('?');
      if (route === 'workflows') {
        const params = new URLSearchParams(query);
        if (params.get('mode') !== 'legacy' && params.has('id')) {
          params.delete('id');
          const hash = '#workflows' + (params.size ? '?' + params : '');
          if (location.hash !== hash) {
            history.replaceState(null, '', hash);
            rememberLocation();
          }
        }
      }
    } catch { /* file URL */ }
    if (focusSearch) {
      mainEl.querySelector('[data-designer-search]')?.focus({ preventScroll: true });
      return;
    }
    if (!restoreFocus) return;
    const row = itemId
      ? [...mainEl.querySelectorAll('[data-item-id]')].find((entry) => entry.dataset.itemId === itemId)
      : null;
    (row ?? mainEl.querySelector('[data-designer-search]') ?? mainEl)?.focus?.({ preventScroll: true });
  }

  async function requestClose(options = {}) {
    if (!isCurrent() || detailEl.hidden) return true;
    if (canvasSession && !requestCloseCanvas()) return false;
    if (hasUnsavedChanges()) {
      const choice = await promptUnsavedChanges();
      if (choice === 'cancel') return false;
    }
    closeDetail(options);
    return true;
  }

  function renderList() {
    if (!isCurrent()) return;
    const active = document.activeElement;
    const searchFocused = Boolean(active?.matches?.('[data-designer-search]'));
    const selectionStart = searchFocused ? active.selectionStart : null;
    const selectionEnd = searchFocused ? active.selectionEnd : null;
    mainEl.innerHTML = listHtml(items, query, truncated);
    if (current?.item_id) {
      mainEl.querySelector(`[data-item-id="${CSS.escape(current.item_id)}"]`)?.classList.add('active');
    }
    if (searchFocused) {
      const input = mainEl.querySelector('[data-designer-search]');
      if (input) {
        input.focus({ preventScroll: true });
        if (selectionStart !== null && selectionStart !== undefined) {
          try { input.setSelectionRange(selectionStart, selectionEnd ?? selectionStart); } catch { /* search input */ }
        }
      }
    }
  }

  async function loadList() {
    const seq = ++listSeq;
    const data = await request(query ? '?q=' + encodeURIComponent(query) : '');
    if (!isCurrent() || seq !== listSeq) return;
    items = Array.isArray(data.items) ? data.items : [];
    truncated = Boolean(data.truncated);
    renderList();
  }

  function scheduleListSearch() {
    listSeq += 1;
    renderList();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      loadList().catch((failure) => {
        if (isCurrent()) notify(messageOf(failure));
      });
    }, 150);
  }

  async function openItem(itemId) {
    const view = ++viewSerial;
    const loadedOptions = await ensureOptions();
    if (!isCurrent() || view !== viewSerial || !loadedOptions) return null;
    const data = await request('/' + encodeURIComponent(itemId));
    if (!isCurrent() || view !== viewSerial) return null;
    showDetail(data.item);
    try {
      history.replaceState(null, '', '#workflows?id=' + encodeURIComponent(itemId));
      rememberLocation();
    } catch { /* file URL */ }
    return data.item;
  }

  async function requestOpenItem(itemId) {
    if (!isCurrent()) return;
    if (!detailEl.hidden && itemId === current?.item_id) return;
    if (hasUnsavedChanges()) {
      const choice = await promptUnsavedChanges();
      if (choice === 'cancel') return;
    }
    await openItem(itemId);
  }

  function renderPreviewFields() {
    if (!isCurrent() || !current) return;
    const form = detailEl.querySelector('[data-designer-form="preview"]');
    if (!form) return;
    const editor = detailEl.querySelector('[data-designer-form="editor"]');
    const definition = editor ? collectEditor(editor) : (current.draft ?? current.published);
    const answers = previewAnswers(form);
    const target = form.querySelector('[data-preview-fields]');
    if (target) target.innerHTML = previewFieldsHtml(definition?.fields ?? [], answers);
  }

  function bindPreviewControls(root) {
    const form = root.querySelector('[data-designer-form="preview"]');
    if (!form) return;
    const refresh = (event) => {
      if (!isCurrent()) return;
      if (!event.target.matches('select, input[type="checkbox"]')) return;
      if (!event.target.closest('[data-preview-key]')) return;
      renderPreviewFields();
      const result = root.querySelector('[data-preview-result]');
      if (result) result.innerHTML = '';
    };
    form.addEventListener('input', refresh);
    form.addEventListener('change', refresh);
  }

  async function reportConflict(itemId, failure) {
    if (!isCurrent()) return;
    // Conflict recovery deliberately keeps the editor DOM intact. Reloading
    // here would replace the admin's unsaved input with the other writer's
    // draft and make it impossible to recover what they typed.
    clearOperationsFor(itemId);
    if (itemId) {
      try { await loadList(); } catch { /* keep the editor usable */ }
    }
    if (!isCurrent()) return;
    setEditorError(failureText(failure));
  }

  async function saveEditor({ silent = false, refresh = true } = {}) {
    if (!isCurrent() || !current) return null;
    const view = viewSerial;
    const form = detailEl.querySelector('[data-designer-form="editor"]');
    if (!form) return null;
    const body = collectEditor(form);
    const itemId = body.item_id || current.item_id;
    delete body.item_id;
    if (!/^[a-z][a-z-]{1,39}$/.test(itemId)) throw new Error(t('サービスIDは英小文字とハイフンで2〜40文字にしてください。'));
    const creating = !(current.published || current.draft);
    const payload = creating
      ? { ...body, itemId }
      : {
          ...body,
          version: current.draft?.version ?? 0,
          baseRevision: current.draft?.base_revision ?? current.published?.revision ?? null,
          restoredFrom: current.draft?.restored_from ?? null,
        };
    const scope = itemId + ':save';
    const operation = operationKey(scope, JSON.stringify([creating ? 'POST' : 'PUT', itemId, payload]));
    try {
      if (creating) {
        await request('', { method: 'POST', operation, body: payload });
      } else {
        await request('/' + encodeURIComponent(itemId) + '/draft', {
          method: 'PUT', operation, body: payload,
        });
      }
    } catch (failure) {
      if (!isCurrent()) return null;
      if (failure.status === 409) {
        clearOperation(scope);
        await reportConflict(itemId, failure);
        failure.reported = true;
      }
      throw failure;
    }
    if (!isCurrent()) return null;
    clearOperation(scope);
    if (!silent) notify(t('下書きを保存しました。'));
    const refreshed = await request('/' + encodeURIComponent(itemId));
    if (!isCurrent()) return null;
    if (view === viewSerial) {
      current = refreshed.item;
      if (refresh) showDetail(current);
      else {
        syncEditorChrome(current);
        setBaseline();
        const heading = detailEl.querySelector('.detail-body > h2');
        if (heading) heading.textContent = current.title || current.draft?.title || current.published?.title || t('新しいサービス');
      }
    }
    try { await loadList(); } catch (failure) { if (isCurrent() && !silent) notify(messageOf(failure)); }
    return refreshed.item.draft;
  }

  async function preview() {
    if (!isCurrent() || !current) return;
    const view = viewSerial;
    try {
      const error = detailEl.querySelector('[data-designer-error]');
      if (error) error.textContent = '';
      const previewForm = detailEl.querySelector('[data-designer-form="preview"]');
      if (!previewForm) return;
      const requesterId = previewForm.querySelector('[data-preview-requester]')?.value;
      const answers = previewAnswers(previewForm);
      if (hasUnsavedChanges() || !current.draft) await saveEditor({ silent: true, refresh: false });
      if (!isCurrent() || view !== viewSerial || !current) return;
      const result = await request('/' + encodeURIComponent(current.item_id) + '/preview', {
        method: 'POST',
        body: { source: 'draft', requesterId, answers },
      });
      if (!isCurrent() || view !== viewSerial) return;
      const target = detailEl.querySelector('[data-preview-result]');
      if (target) target.innerHTML = previewResultHtml(result);
      const previewError = detailEl.querySelector('[data-preview-error]');
      if (previewError) previewError.textContent = result.validation.ok ? '' : t('入力内容を確認してください。');
    } catch (failure) {
      if (!isCurrent()) return;
      if (!failure.reported) setEditorError(failureText(failure));
    }
  }

  async function publish() {
    if (!isCurrent() || !current) return;
    const view = viewSerial;
    const itemId = current.item_id;
    try {
      const error = detailEl.querySelector('[data-designer-error]');
      if (error) error.textContent = '';
      const draft = hasUnsavedChanges() || !current.draft
        ? await saveEditor({ silent: true, refresh: false })
        : current.draft;
      if (!isCurrent() || view !== viewSerial || !current) return;
      if (!draft) throw new Error(t('先に下書きを保存してください。'));
      const form = detailEl.querySelector('[data-designer-form="editor"]');
      const definition = form ? collectEditor(form) : (current.draft ?? current.published);
      if (definition) definition.item_id = itemId;
      let changes = [];
      if (current.published) {
        const diff = await request('/' + encodeURIComponent(itemId) + '/diff?from=published&to=draft');
        if (!isCurrent() || view !== viewSerial) return;
        changes = diff.changes ?? [];
      }
      const choice = await openChoiceDialog({
        title: t('公開内容の確認'),
        body: publishReviewHtml({
          definition,
          changes,
          users: options?.users ?? [],
          groups: options?.groups ?? [],
          published: current.published,
          draft,
        }),
        actions: [
          { value: 'cancel', label: 'キャンセル' },
          { value: 'publish', label: 'この内容で公開', primary: true },
        ],
        focusValue: 'publish',
      });
      if (!isCurrent() || view !== viewSerial) return;
      if (choice !== 'publish') return;
      const body = { draftVersion: draft.version, expectedRevision: draft.base_revision ?? 0 };
      const scope = itemId + ':publish';
      const operation = operationKey(scope, JSON.stringify([itemId, body]));
      let result;
      try {
        result = await request('/' + encodeURIComponent(itemId) + '/publish', {
          method: 'POST', operation, body,
        });
      } catch (failure) {
        if (!isCurrent()) return;
        if (failure.status === 409) {
          clearOperation(scope);
          await reportConflict(itemId, failure);
          failure.reported = true;
        }
        throw failure;
      }
      if (!isCurrent()) return;
      clearOperation(scope);
      notify(result?.revision ? tr('公開しました（v{revision}）。', { revision: result.revision }) : t('公開しました。'));
      try { await loadList(); } catch (failure) { if (isCurrent()) notify(messageOf(failure)); }
      if (isCurrent() && view === viewSerial) await openItem(itemId);
    } catch (failure) {
      if (!isCurrent()) return;
      if (!failure.reported) setEditorError(failureText(failure));
    }
  }

  async function discard() {
    if (!isCurrent() || !current?.draft) return;
    const view = viewSerial;
    const itemId = current.item_id;
    const version = current.draft.version;
    if (!window.confirm(tr('保存済みの下書き v{version} を削除します。公開版は残ります。よろしいですか？', { version }))) return;
    const scope = itemId + ':discard';
    const operation = operationKey(scope, JSON.stringify([itemId, version]));
    try {
      await request('/' + encodeURIComponent(itemId) + '/draft', {
        method: 'DELETE', operation, body: { version },
      });
    } catch (failure) {
      if (!isCurrent()) return;
      if (failure.status === 409) {
        clearOperation(scope);
        await reportConflict(itemId, failure);
      } else {
        notify(messageOf(failure));
      }
      return;
    }
    if (!isCurrent()) return;
    clearOperation(scope);
    notify(t('保存済みの下書きを削除しました。'));
    try { await loadList(); } catch (failure) { if (isCurrent()) notify(messageOf(failure)); }
    if (!isCurrent() || view !== viewSerial) return;
    try {
      await openItem(itemId);
    } catch (failure) {
      if (!isCurrent()) return;
      if (failure.status === 404) closeDetail();
      else notify(messageOf(failure));
    }
  }

  async function diff() {
    if (!isCurrent() || !current) return;
    const itemId = current.item_id;
    try {
      const data = await request('/' + encodeURIComponent(itemId) + '/diff?from=published&to=draft');
      if (!isCurrent()) return;
      const target = detailEl.querySelector('[data-designer-diff]');
      if (target) target.innerHTML = diffHtml(data.changes);
    } catch (failure) {
      if (isCurrent()) notify(messageOf(failure));
    }
  }

  async function restore(revision, mode) {
    if (!isCurrent() || !current) return;
    const view = viewSerial;
    const itemId = current.item_id;
    if (mode === 'publish') {
      let definition;
      let changes = [];
      try {
        const data = await request('/' + encodeURIComponent(itemId) + '/revisions/' + encodeURIComponent(revision));
        const target = data.revision;
        definition = {
          item_id: itemId,
          title: target.title,
          summary: target.summary,
          category: target.category,
          fulfillment_group_id: target.fulfillment_group_id,
          fields: target.fields,
          workflow: target.workflow,
        };
        if (current.published) {
          const diff = await request('/' + encodeURIComponent(itemId) + '/diff?from=' +
            encodeURIComponent(current.published.revision) + '&to=' + encodeURIComponent(revision));
          changes = diff.changes ?? [];
        }
      } catch (failure) {
        if (isCurrent()) notify(failureText(failure));
        return;
      }
      if (!isCurrent() || view !== viewSerial) return;
      const choice = await openChoiceDialog({
        title: t('公開内容の確認'),
        body: publishReviewHtml({
          definition,
          changes,
          users: options?.users ?? [],
          groups: options?.groups ?? [],
          published: current.published,
          draft: null,
        }),
        actions: [
          { value: 'cancel', label: 'キャンセル' },
          { value: 'publish', label: 'この内容で公開', primary: true },
        ],
        focusValue: 'publish',
      });
      if (!isCurrent() || view !== viewSerial || choice !== 'publish') return;
    }
    const body = { revision: Number(revision), mode };
    if (mode === 'publish') body.expectedRevision = current.published?.revision ?? 0;
    else body.version = current.draft?.version ?? 0;
    const scope = itemId + ':restore:' + mode;
    const operation = operationKey(scope, JSON.stringify([itemId, body]));
    let result;
    try {
      result = await request('/' + encodeURIComponent(itemId) + '/restore', {
        method: 'POST', operation, body,
      });
    } catch (failure) {
      if (!isCurrent()) return;
      if (failure.status === 409) {
        clearOperation(scope);
        await reportConflict(itemId, failure);
      } else {
        notify(messageOf(failure));
      }
      return;
    }
    if (!isCurrent()) return;
    clearOperation(scope);
    notify(mode === 'publish'
      ? (result?.revision ? tr('v{revision} として公開しました。', { revision: result.revision }) : t('新しい版として公開しました。'))
      : t('公開版を下書きに戻しました。'));
    try { await loadList(); } catch (failure) { if (isCurrent()) notify(messageOf(failure)); }
    if (!isCurrent() || view !== viewSerial) return;
    try {
      await openItem(itemId);
    } catch (failure) {
      if (!isCurrent()) return;
      if (failure.status === 404) closeDetail();
      else notify(messageOf(failure));
    }
  }

  function mutateEditor(action) {
    if (!isCurrent()) return;
    const form = detailEl.querySelector('[data-designer-form="editor"]');
    if (!form) return;
    const editor = collectEditor(form);
    const fields = editor.fields;
    const steps = editor.workflow.steps;
    const fieldNode = action.element.closest('[data-field-index]');
    const stepNode = action.element.closest('[data-step-index]');
    if (fieldNode) {
      const index = Number(fieldNode.dataset.fieldIndex);
      if (action.name === 'remove-field') fields.splice(index, 1);
      if (action.name === 'move-field-up' && index > 0) [fields[index - 1], fields[index]] = [fields[index], fields[index - 1]];
      if (action.name === 'move-field-down' && index < fields.length - 1) [fields[index], fields[index + 1]] = [fields[index + 1], fields[index]];
    }
    if (stepNode) {
      const index = Number(stepNode.dataset.stepIndex);
      if (action.name === 'remove-step') steps.splice(index, 1);
      if (action.name === 'move-step-up' && index > 0) [steps[index - 1], steps[index]] = [steps[index], steps[index - 1]];
      if (action.name === 'move-step-down' && index < steps.length - 1) [steps[index], steps[index + 1]] = [steps[index + 1], steps[index]];
    }
    if (action.name === 'add-field') {
      const index = fields.length + 1;
      fields.push({ key: `field${index}`, label: tr('項目 {index}', { index }), type: 'text', required: false, maxLength: 200 });
    }
    if (action.name === 'add-step') {
      const index = steps.length + 1;
      const users = Array.isArray(options?.users) ? options.users : [];
      steps.push({ key: `step-${index}`, title: tr('承認段階 {index}', { index }), kind: 'fixed', approver_id: users.find((user) => user.staff)?.id });
    }
    const fieldContainer = form.querySelector('[data-designer-fields]');
    const stepContainer = form.querySelector('[data-designer-steps]');
    fieldContainer.innerHTML = fields.map((entry, i) => fieldEditor(entry, i, fields)).join('');
    stepContainer.innerHTML = steps.map((entry, i) => stepEditor(entry, i, options ?? {})).join('');
    renderPreviewFields();
    updateUnsavedChip();
  }

  async function requestNew() {
    if (!isCurrent()) return;
    if (hasUnsavedChanges()) {
      const choice = await promptUnsavedChanges();
      if (choice === 'cancel') return;
    }
    try {
      const loadedOptions = await ensureOptions();
      if (!isCurrent() || !loadedOptions) return;
      viewSerial += 1;
      clearOperationsFor('');
      current = { item_id: '', published: null, draft: null, revisions: [], diff: [] };
      showDetail(current);
      try {
        if (location.hash.startsWith('#workflows')) {
          history.replaceState(null, '', '#workflows');
          rememberLocation();
        }
      } catch { /* file URL */ }
    } catch (failure) {
      if (isCurrent()) notify(messageOf(failure));
    }
  }

  mainEl.addEventListener('click', async (event) => {
    if (!isCurrent()) return;
    const target = event.target.closest('[data-designer]');
    if (!target) return;
    const name = target.dataset.designer;
    if (name === 'open') {
      try { await requestOpenItem(target.dataset.itemId); } catch (failure) { if (isCurrent()) notify(messageOf(failure)); }
      return;
    }
    if (name === 'new') return requestNew();
  }, { signal });

  detailEl.addEventListener('click', (event) => {
    if (!isCurrent()) return;
    const target = event.target.closest('[data-designer]');
    if (!target) return;
    const name = target.dataset.designer;
    if (name === 'close') return requestClose({ restoreFocus: true });
    if (name === 'save') {
      return saveEditor().catch((failure) => {
        if (!isCurrent() || failure.reported) return;
        setEditorError(failureText(failure));
      });
    }
    if (name === 'preview') return preview();
    if (name === 'publish') return publish();
    if (name === 'open-canvas') return openCanvas();
    if (name === 'discard') return discard();
    if (name === 'diff') return diff();
    if (name === 'restore-draft') return restore(target.dataset.revision, 'draft');
    if (name === 'restore-publish') return restore(target.dataset.revision, 'publish');
    if (['add-field', 'remove-field', 'move-field-up', 'move-field-down', 'add-step', 'remove-step', 'move-step-up', 'move-step-down'].includes(name)) {
      return mutateEditor({ name, element: target });
    }
  }, { signal });

  detailEl.addEventListener('submit', async (event) => {
    if (!isCurrent()) return;
    const form = event.target.closest('[data-designer-form]');
    if (!form) return;
    event.preventDefault();
    if (form.dataset.designerForm === 'editor') {
      try {
        const error = detailEl.querySelector('[data-designer-error]');
        if (error) error.textContent = '';
        await saveEditor();
      } catch (failure) {
        if (!isCurrent() || failure.reported) return;
        setEditorError(failureText(failure));
      }
    } else if (form.dataset.designerForm === 'preview') {
      return preview();
    }
  }, { signal });

  mainEl.addEventListener('input', (event) => {
    if (!isCurrent()) return;
    if (event.target.matches('[data-designer-search]')) {
      query = event.target.value;
      scheduleListSearch();
    }
  }, { signal });

  const markEditorChanged = (event) => {
    if (!isCurrent()) return;
    if (event.target.closest('[data-designer-form="editor"]')) updateUnsavedChip();
  };
  detailEl.addEventListener('input', markEditorChanged, { signal });
  detailEl.addEventListener('change', markEditorChanged, { signal });

  document.addEventListener('keydown', (event) => {
    if (!isCurrent() || detailEl.hidden || document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      void requestClose({ restoreFocus: true });
      return;
    }
    if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
      event.preventDefault();
      void requestClose({ restoreFocus: false, focusSearch: true });
    }
  }, { signal });

  async function boot() {
    if (!isCurrent()) return;
    mainEl.innerHTML = `<div class="card padded"><p class="designer-message">${esc(t('ワークフロー設定を読み込んでいます…'))}</p></div>`;
    try {
      await ensureOptions();
      if (!isCurrent()) return;
      await loadList();
      if (!isCurrent()) return;
      let itemId = initialItemId;
      if (!itemId) itemId = new URLSearchParams(location.hash.split('?')[1] ?? '').get('id');
      if (itemId) {
        try { await openItem(itemId); } catch (failure) { if (isCurrent()) notify(messageOf(failure)); }
      }
    } catch (failure) {
      if (!isCurrent()) return;
      mainEl.innerHTML = `<div class="card padded"><h1>${esc(t('ワークフロー設定を表示できません'))}</h1><p role="alert">${esc(messageOf(failure))}</p></div>`;
    }
  }

  async function reload() {
    if (!isCurrent()) return;
    options = null;
    try {
      const loadedOptions = await ensureOptions();
      if (!isCurrent() || !loadedOptions) return;
      await loadList();
    } catch (failure) {
      if (isCurrent()) notify(messageOf(failure));
    }
  }

  const detachGuard = setNavigationGuard
    ? setNavigationGuard(async () => {
        if (canvasSession && !requestCloseCanvas()) return false;
        if (!hasUnsavedChanges()) return true;
        const choice = await promptUnsavedChanges();
        return choice === 'save' || choice === 'discard';
      })
    : null;

  boot();

  return {
    reload,
    open: openItem,
    close: (options) => closeDetail(options),
    requestClose,
    dispose() {
      controller.abort();
      detachGuard?.();
      if (epoch !== designerEpoch) return;
      designerEpoch += 1;
      clearTimeout(searchTimer);
      pendingOperations.clear();
      activeDialog?.finish('cancel');
      closeCanvas({ restoreFocus: false });
      detailEl.hidden = true;
      shellEl.classList.remove('reading');
      current = null;
      baseline = null;
    },
    get current() { return current; },
  };
}

export {
  listHtml as catalogDesignerListHtml,
  editorHtml as catalogDesignerPanelHtml,
  detailHtml as catalogDesignerDetailHtml,
  diffHtml as catalogDesignerDiffHtml,
  publishReviewHtml as catalogDesignerPublishReviewHtml,
};
