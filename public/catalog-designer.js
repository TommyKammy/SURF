// Stage 1b admin workflow/catalog designer.
// This module is intentionally self-contained and lazy-loadable. It talks only
// to /api/v1/catalog-designer and never mutates published revisions directly.
// The approval canvas graph adapter lives in ./approval-canvas.js and is loaded
// only when an administrator explicitly opens the visual editor.
import { categories as categoryNames, failure, getLanguage, roles, send, t } from './ui.js';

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
const itemIdPattern = /^[a-z][a-z-]{1,39}$/;
const reservedItemIds = new Set(['options', 'new', 'draft', 'publish', 'preview', 'validate', 'revisions', 'diff']);
const fieldKeyPattern = /^[a-z][a-zA-Z0-9]{0,39}$/;
const taskKeyPattern = /^[a-z][a-z0-9-]{0,39}$/;

function shortHash(text) {
  let hash = 5381;
  for (const char of String(text ?? '')) hash = ((hash * 33) ^ char.codePointAt(0)) >>> 0;
  return hash.toString(36).padStart(4, '0').slice(0, 5);
}

function uniqueKey(base, taken, maxLength, suffixSeparator = '') {
  const used = new Set((taken ?? []).map((entry) => String(entry ?? '')));
  const clean = String(base ?? '');
  if (!clean) return '';
  if (!used.has(clean) && clean.length <= maxLength) return clean;
  for (let index = 2; index < 10000; index += 1) {
    const suffix = suffixSeparator + index;
    const prefix = clean.slice(0, Math.max(0, maxLength - suffix.length)).replace(/[-_]+$/g, '');
    const candidate = (prefix || clean.slice(0, 1)) + suffix;
    if (!used.has(candidate) && candidate.length <= maxLength) return candidate;
  }
  return clean.slice(0, maxLength);
}

function letterSuffix(index) {
  let value = Math.max(1, index);
  let letters = '';
  while (value > 0) {
    value -= 1;
    letters = String.fromCharCode(97 + (value % 26)) + letters;
    value = Math.floor(value / 26);
  }
  return letters;
}

function uniqueItemId(base, taken) {
  const used = new Set((taken ?? []).map((entry) => String(entry ?? '')));
  const available = (candidate) => !used.has(candidate) && !reservedItemIds.has(candidate) && itemIdPattern.test(candidate);
  if (available(base)) return base;
  for (let index = 2; index < 10000; index += 1) {
    const suffix = '-' + letterSuffix(index);
    const prefix = base.slice(0, Math.max(1, 40 - suffix.length)).replace(/-+$/g, '');
    const candidate = prefix + suffix;
    if (available(candidate)) return candidate;
  }
  return base;
}

function itemSlugBase(title, maxLength = 40) {
  const parts = asciiParts(title)
    .map((part) => part.replace(/[^a-z]/g, ''))
    .filter(Boolean);
  if (!parts.length) return '';
  let slug = parts.join('-').slice(0, maxLength).replace(/^-+|-+$/g, '').replace(/-+$/g, '');
  if (!slug || !/^[a-z]/.test(slug)) return '';
  return slug;
}

function hashLetters(value) {
  return shortHash(value).replace(/[0-9]/g, (digit) => String.fromCharCode(97 + Number(digit)));
}

function asciiParts(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function slugBase(text, maxLength = 40) {
  const parts = asciiParts(text);
  if (!parts.length) return '';
  let slug = parts.join('-').replace(/^-+|-+$/g, '').slice(0, maxLength).replace(/-+$/g, '');
  if (!slug) return '';
  if (!/^[a-z]/.test(slug)) slug = ('service-' + slug).slice(0, maxLength).replace(/-+$/g, '');
  return slug;
}

export function autoItemId(title, taken = []) {
  let base = itemSlugBase(title, 40);
  if (!base || base.length < 2) {
    base = 'service-' + hashLetters(title);
    if (base.length < 2) base = 'service';
  }
  base = base.slice(0, 40).replace(/-+$/g, '');
  if (base.length < 2) base = 'service-' + hashLetters(title || 'service');
  if (!/^[a-z]/.test(base)) base = 'service-' + base;
  base = base.replace(/[^a-z-]/g, '').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  if (base.length < 2) base = 'service-' + hashLetters(title || 'service');
  if (reservedItemIds.has(base)) {
    base = ('service-' + base).slice(0, 40).replace(/-+$/g, '');
    if (base.length < 2 || reservedItemIds.has(base)) base = 'service-' + hashLetters(title || base);
  }
  return uniqueItemId(base, taken);
}

export function autoFieldKey(label, taken = []) {
  const parts = asciiParts(label);
  if (!parts.length) return '';
  let base = parts[0] + parts.slice(1).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('');
  base = base.replace(/[^a-zA-Z0-9]/g, '');
  if (!base) return '';
  if (!/^[a-z]/.test(base)) base = 'field' + base;
  base = base.slice(0, 40);
  if (['constructor', 'prototype'].includes(base)) base += 'Field';
  if (!fieldKeyPattern.test(base)) return '';
  return uniqueKey(base, taken, 40, '');
}

export function autoStepKey(title, taken = []) {
  const base = slugBase(title, 40);
  if (!base || !canvasStepKeyPattern.test(base)) return '';
  return uniqueKey(base, taken, 40, '-');
}

export function autoTaskKey(title, taken = [], fallback = 'task') {
  let base = slugBase(title, 40);
  if (!base || !taskKeyPattern.test(base)) {
    base = String(fallback ?? '').trim().toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    if (!base || !/^[a-z]/.test(base)) base = 'task';
  }
  if (!taskKeyPattern.test(base)) base = 'task';
  return uniqueKey(base, taken, 40, '-');
}

export function approverPickerVisibility(kind) {
  return { approver: kind === 'fixed', group: kind === 'group' };
}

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
  return getLanguage() === 'en' && hasJapanese(text) ? 'The action could not be completed.' : text;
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
    .designer-tabs{display:flex;flex-wrap:wrap;gap:4px;border-bottom:1px solid var(--ui-edge,#d8dce5);margin:12px 0 4px}
    .designer-tabs [role="tab"]{display:inline-flex;align-items:center;min-height:38px;padding:6px 12px;border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;color:var(--ui-muted,#5f6b7a);font:inherit;font-size:13px;font-weight:600;cursor:pointer;white-space:normal}
    .designer-tabs [role="tab"]:hover{color:var(--ui-text,#2b2b2b)}
    .designer-tabs [role="tab"][aria-selected="true"]{color:var(--ui-accent-text,#2855c7);border-bottom-color:var(--ui-accent,#2855c7);font-weight:700}
    .designer-panel[hidden]{display:none}
    .designer-advanced{border:1px solid var(--ui-line,#e3e6ed);border-radius:8px;padding:8px 10px;margin:8px 0;background:var(--ui-sidebar,#f8f9fb);min-width:0}
    .designer-advanced>summary{cursor:pointer;color:var(--ui-muted,#5f6b7a);font-size:12px;font-weight:600;outline-offset:3px}
    .designer-advanced[open]>summary{margin-bottom:8px}
    .designer-hint{display:block;font-weight:400;font-size:11px;color:var(--ui-muted,#5f6b7a)}
    .designer-invalid, .designer-has-error input:invalid{outline:2px solid var(--ui-urgent,#a12a2a);outline-offset:1px}
    .designer-field.designer-field-invalid,.designer-step.designer-step-invalid{border-color:var(--ui-urgent,#a12a2a);box-shadow:0 0 0 2px color-mix(in srgb,var(--ui-urgent,#a12a2a) 18%,transparent)}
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
    .designer-warning{margin:8px 0;padding:8px 10px;border:1px solid color-mix(in srgb,var(--ui-attention-text,#6d4b00) 35%,var(--ui-edge,#d8dce5));border-radius:7px;background:var(--ui-attention,#fff4d6);color:var(--ui-attention-text,#6d4b00);font-size:12px;overflow-wrap:anywhere}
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
    .designer-canvas-notes{flex:1 1 420px;min-width:0}
    .designer-canvas-foot p{flex:1 1 420px;min-width:0;margin:0;color:var(--ui-muted);font-size:12px;overflow-wrap:anywhere}
    .designer-canvas-notes p{flex:none;margin:0 0 2px}
    .designer-canvas-errors p{margin:0}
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

// Errors keep the server's own text: it is matched to find the field, and
// messageOf() translates it for display.
async function request(path, { method = 'GET', body, operation, signal } = {}) {
  const headers = { 'cache-control': 'no-store' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (operation) headers['idempotency-key'] = operation;
  const response = await send(API + path, {
    method,
    headers,
    credentials: 'same-origin',
    signal,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) {
    const error = new Error(data?.message || failure('', response.status));
    error.status = response.status;
    error.code = data?.code;
    if (Array.isArray(data?.issues)) error.issues = data.issues;
    if (data?.path !== undefined) error.path = data.path;
    throw error;
  }
  return data;
}

async function fulfillmentRequest(path, { method = 'GET', body, operation, signal } = {}) {
  const headers = { 'cache-control': 'no-store' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (operation) headers['idempotency-key'] = operation;
  const response = await send('/api/v1/fulfillment-templates' + path, {
    method,
    headers,
    credentials: 'same-origin',
    signal,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) {
    const error = new Error(data?.message || failure('', response.status));
    error.status = response.status;
    error.code = data?.code;
    if (Array.isArray(data?.issues)) error.issues = data.issues;
    if (data?.path !== undefined) error.path = data.path;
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

function fieldEditor(field, index, fields, options = {}) {
  const earlier = fields.slice(0, index);
  const condition = field.visibleWhen ?? null;
  const referenced = condition ? fields.find((entry) => entry.key === condition.field) : null;
  const optionChoices = referenced && (referenced.type === 'select' || referenced.type === 'multiselect')
    ? referenced.options ?? []
    : referenced?.type === 'checkbox' ? ['true', 'false'] : [];
  const advancedOpen = options.advancedOpen === undefined
    ? Boolean(condition || field.approvalOnly)
    : options.advancedOpen !== false;
  const keyManual = options.keyManual === true;
  const keyAuto = options.keyAuto === true && !keyManual;
  return `<fieldset class="designer-field" data-field-index="${index}">
    <div class="designer-toolbar"><strong>${esc(tr('項目 {index}', { index: index + 1 }))}</strong><span class="spacer"></span>
      <button class="button secondary" type="button" data-designer="move-field-up" aria-label="${esc(tr('項目 {index} を上へ移動', { index: index + 1 }))}">↑</button>
      <button class="button secondary" type="button" data-designer="move-field-down" aria-label="${esc(tr('項目 {index} を下へ移動', { index: index + 1 }))}">↓</button>
      <button class="button secondary" type="button" data-designer="remove-field">${esc(t('削除'))}</button></div>
    <div class="designer-grid">
      <label>${esc(t('項目名'))}<input data-prop="label" value="${esc(field.label)}" maxlength="80" required></label>
      <label>${esc(t('型'))}<select data-prop="type">${fieldTypeOptions(field.type)}</select></label>
      <label>${esc(t('必須'))}<select data-prop="required"><option value="false" ${!field.required ? 'selected' : ''}>${esc(t('任意'))}</option><option value="true" ${field.required ? 'selected' : ''}>${esc(t('必須'))}</option></select></label>
    </div>
    <label>${esc(t('補足'))}<input data-prop="description" value="${esc(field.description ?? '')}" maxlength="300"></label>
    ${field.type === 'text' || field.type === 'textarea' ? `<label>${esc(t('最大文字数'))}<input data-prop="maxLength" type="number" min="1" max="2000" value="${esc(field.maxLength ?? 200)}"></label>` : ''}
    ${field.type === 'select' || field.type === 'multiselect' ? `<label>${esc(t('選択肢（改行または読点区切り）'))}<textarea data-prop="options" rows="3">${esc(optionLines(field.options))}</textarea></label>` : ''}
    ${field.type === 'multiselect' ? `<label>${esc(t('最大選択数'))}<input data-prop="maxSelections" type="number" min="1" max="50" value="${esc(field.maxSelections ?? '')}"></label>` : ''}
    ${field.type === 'number' || field.type === 'date' ? `<div class="designer-grid"><label>${esc(t('最小'))}<input data-prop="min" type="${field.type === 'number' ? 'number' : 'date'}" value="${esc(field.min ?? '')}"></label><label>${esc(t('最大'))}<input data-prop="max" type="${field.type === 'number' ? 'number' : 'date'}" value="${esc(field.max ?? '')}"></label></div>` : ''}
    <details class="designer-advanced" data-designer-advanced="field"${advancedOpen ? ' open' : ''}>
      <summary>${esc(t('詳細設定（キー・承認者限定・表示条件）'))}</summary>
      <div class="designer-grid">
        <label>${esc(t('キー'))}<input data-prop="key" value="${esc(field.key)}" maxlength="40" pattern="[a-z][a-zA-Z0-9]*" data-auto="${keyAuto ? 'true' : 'false'}" data-manual-key="${keyManual ? 'true' : 'false'}" required></label>
        <label>${esc(t('承認者限定'))}<select data-prop="approvalOnly"><option value="false" ${!field.approvalOnly ? 'selected' : ''}>${esc(t('いいえ'))}</option><option value="true" ${field.approvalOnly ? 'selected' : ''}>${esc(t('はい'))}</option></select></label>
      </div>
      <div class="designer-grid">
        <label>${esc(t('表示条件の項目'))}<select data-prop="conditionField"><option value="">${esc(t('常に表示'))}</option>${earlier.map((entry) =>
          `<option value="${esc(entry.key)}" ${condition?.field === entry.key ? 'selected' : ''}>${esc(entry.label)}</option>`).join('')}</select></label>
        <label>${esc(t('演算子'))}<select data-prop="conditionOperator">${operators.map(([value, label]) =>
          `<option value="${value}" ${condition?.operator === value ? 'selected' : ''}>${esc(t(label))}</option>`).join('')}</select></label>
        <label>${esc(t('比較値'))}${optionChoices.length ? `<select data-prop="conditionValue"><option value="">${esc(t('選択してください'))}</option>${optionChoices.map((option) =>
          `<option value="${esc(option)}" ${condition?.value === option ? 'selected' : ''}>${esc(option)}</option>`).join('')}</select>` : `<input data-prop="conditionValue" value="${esc(condition?.value ?? '')}" maxlength="200">`}</label>
      </div>
    </details>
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
  const pickers = approverPickerVisibility(step.kind);
  const keyAuto = opts.keyAuto === true;
  return `<fieldset class="designer-step" data-step-index="${index}">
    <div class="designer-toolbar"><strong>${esc(tr('承認段階 {index}', { index: index + 1 }))}</strong><span class="spacer"></span>
      <button class="button secondary" type="button" data-designer="move-step-up" aria-label="${esc(tr('承認段階 {index} を上へ移動', { index: index + 1 }))}">↑</button>
      <button class="button secondary" type="button" data-designer="move-step-down" aria-label="${esc(tr('承認段階 {index} を下へ移動', { index: index + 1 }))}">↓</button>
      <button class="button secondary" type="button" data-designer="remove-step">${esc(t('削除'))}</button></div>
    <div class="designer-grid">
      <label>${esc(t('段階名'))}<input data-prop="title" value="${esc(step.title)}" maxlength="80" required></label>
      <label>${esc(t('種類'))}<select data-prop="kind"><option value="fixed" ${step.kind === 'fixed' ? 'selected' : ''}>${esc(t('指名した責任者'))}</option><option value="manager" ${step.kind === 'manager' ? 'selected' : ''}>${esc(t('申請者の上長'))}</option><option value="group" ${step.kind === 'group' ? 'selected' : ''}>${esc(t('承認グループ'))}</option></select></label>
      <label data-step-picker="approver"${pickers.approver ? '' : ' hidden'}>${esc(t('指名承認者'))}<select data-prop="approver_id"${pickers.approver ? '' : ' disabled'}>${optionSelect(withSelected(staff, step.approver_id), step.approver_id, '選択してください')}</select></label>
      <label data-step-picker="group"${pickers.group ? '' : ' hidden'}>${esc(t('承認グループ'))}<select data-prop="group_id"${pickers.group ? '' : ' disabled'}>${optionSelect(withSelected(groups, step.group_id), step.group_id, '選択してください')}</select></label>
    </div>
    <details class="designer-advanced" data-designer-advanced="step">
      <summary>${esc(t('詳細設定（キー）'))}</summary>
      <label>${esc(t('キー'))}<input data-prop="key" value="${esc(step.key)}" maxlength="40" pattern="[a-z][a-z0-9-]{0,39}" data-auto="${keyAuto ? 'true' : 'false'}" required></label>
    </details>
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
  const sectionTabs = [
    ['basics', '基本情報'],
    ['fields', 'フォーム項目'],
    ['approval', '承認経路'],
    ['tasks', '承認後の作業'],
    ['review', 'プレビュー・履歴'],
  ];
  const activeTab = sectionTabs.some(([name]) => name === opts.activeTab) ? opts.activeTab : 'basics';
  const panelHidden = (name) => (name === activeTab ? '' : ' hidden');
  const existing = Boolean(value.item_id || published || draft);
  const tasksPanel = published
    ? `<p class="designer-message">${esc(t('承認後の作業を読み込んでいます…'))}</p>`
    : `<p class="designer-message" data-designer-tasks-empty>${esc(t('初版を公開すると、承認後に自動生成する作業タスクをここで設定できます。'))}</p>`;
  return `<div class="designer-editor" data-item-id="${esc(value.item_id ?? '')}" data-draft-version="${esc(draft?.version ?? 0)}" data-base-revision="${esc(draft?.base_revision ?? published?.revision ?? '')}" data-active-tab="${esc(activeTab)}">
    <div class="designer-toolbar">
      <span class="designer-chip ${published ? 'published' : ''}">${published ? esc(tr('公開中 v{revision}', { revision: published.revision })) : esc(t('未公開'))}</span>
      ${draft ? `<span class="designer-chip draft">${esc(tr('下書き v{version}', { version: draft.version }))}${draft.restored_from ? ` · ${esc(tr('v{revision} から復元', { revision: draft.restored_from }))}` : ''}</span>` : ''}
      <span class="designer-chip unsaved" data-designer-unsaved hidden>${esc(t('未保存の変更'))}</span>
      <span class="spacer"></span>
      <button class="button secondary" type="button" data-designer="open-canvas" aria-haspopup="dialog">${esc(t('ビジュアルエディタを開く'))}</button>
      ${draft ? `<button class="button secondary" type="button" data-designer="discard" title="${esc(t('保存済みの下書きを削除します。公開版は残ります。'))}">${esc(t('下書きを削除'))}</button>` : ''}
      <button class="button secondary" type="button" data-designer="diff">${esc(t('変更差分'))}</button>
      <button class="button primary" type="button" data-designer="publish">${esc(published ? t('新しい版として公開') : t('初版を公開'))}</button>
    </div>
    <div class="designer-tabs" role="tablist" aria-label="${esc(t('編集セクション'))}">
      ${sectionTabs.map(([name, label]) => `<button type="button" role="tab" id="designer-tab-${name}" data-designer-tab="${name}" aria-controls="designer-panel-${name}" aria-selected="${name === activeTab ? 'true' : 'false'}" tabindex="${name === activeTab ? '0' : '-1'}">${esc(t(label))}</button>`).join('')}
    </div>
    <form data-designer-form="editor" novalidate>
      <input type="hidden" data-prop="canvas" value="${esc(canvasValue)}">
      <input type="hidden" data-prop="workflowRevision" value="${esc(workflowRevision)}">
      <section class="designer-section designer-panel" id="designer-panel-basics" role="tabpanel" aria-labelledby="designer-tab-basics" data-designer-panel="basics"${panelHidden('basics')}>
        <h2>${esc(t('基本情報'))}</h2>
        <div class="designer-grid">
          <label>${esc(t('サービス名'))}<input data-prop="title" value="${esc(source.title)}" maxlength="120" required></label>
          <label>${esc(t('業務カテゴリ'))}<select data-prop="category">${optionSelect(categoryOptions, source.category)}</select></label>
          <label>${esc(t('払い出し先グループ'))}<select data-prop="fulfillment_group_id">${optionSelect(groups, source.fulfillment_group_id)}</select></label>
        </div>
        <label>${esc(t('説明'))}<textarea data-prop="summary" rows="2" maxlength="600" required>${esc(source.summary)}</textarea></label>
        <details class="designer-advanced" data-designer-advanced="item-id">
          <summary>${esc(t('詳細設定（サービスID）'))}</summary>
          <label>${esc(t('サービスID'))}<input data-prop="item_id" value="${esc(value.item_id ?? '')}" ${published || draft ? 'readonly' : ''} maxlength="40" pattern="[a-z][a-z-]{1,39}" data-auto="${existing ? 'false' : 'true'}" required></label>
          <small class="designer-hint">${esc(t('英小文字とハイフン（2〜40文字）。新規作成時はサービス名から自動入力されます。'))}</small>
        </details>
      </section>
      <section class="designer-section designer-panel" id="designer-panel-fields" role="tabpanel" aria-labelledby="designer-tab-fields" data-designer-panel="fields"${panelHidden('fields')}>
        <div class="designer-toolbar"><h2>${esc(t('フォーム項目'))}</h2><span class="spacer"></span>
          <button class="button secondary" type="button" data-designer="add-field">${esc(t('＋ 項目を追加'))}</button></div>
        <p class="designer-message">${esc(t('項目は上から順に表示します。表示条件は前の項目だけを参照でき、非表示になった回答は保存・必須判定されません。'))}</p>
        <div data-designer-fields>${fields.map((entry, index) => fieldEditor(entry, index, fields)).join('')}</div>
      </section>
      <section class="designer-section designer-panel" id="designer-panel-approval" role="tabpanel" aria-labelledby="designer-tab-approval" data-designer-panel="approval"${panelHidden('approval')}>
        <div class="designer-toolbar"><h2>${esc(t('承認経路'))}</h2><span class="spacer"></span>
          <button class="button primary" type="button" data-designer="open-canvas" aria-haspopup="dialog">${esc(t('ビジュアルエディタを開く'))}</button>
          <button class="button secondary" type="button" data-designer="add-step">${esc(t('＋ 承認段階を追加'))}</button></div>
        <p class="designer-message">${esc(t('1段なら単段承認、2段以上なら多段承認です。各段階は1名が判断し、申請者本人と重複する承認者は公開前の試行で検出します。'))}</p>
        <p class="designer-message">${esc(t('キャンバスでは接続線が承認順です。ノードの位置は見た目だけに使われ、フォーム項目と表示条件はそのまま保持されます。'))}</p>
        <div data-designer-steps>${steps.map((entry, index) => stepEditor(entry, index, options)).join('')}</div>
      </section>
      <p class="designer-error" data-designer-error role="alert" tabindex="-1"></p>
      <div class="designer-actions" data-designer-editor-actions${activeTab === 'tasks' ? ' hidden' : ''}>
        <button class="button secondary" type="submit">${esc(t('下書きを保存'))}</button>
        <button class="button primary" type="button" data-designer="preview">${esc(t('下書きを保存して試す'))}</button>
      </div>
    </form>
    <section class="designer-section designer-panel" id="designer-panel-tasks" role="tabpanel" aria-labelledby="designer-tab-tasks" data-designer-panel="tasks"${panelHidden('tasks')}>
      <h2>${esc(t('承認後の作業'))}</h2>
      <div data-designer-tasks data-designer-tasks-item="${esc(value.item_id ?? '')}">${tasksPanel}</div>
    </section>
    <section class="designer-section designer-panel" id="designer-panel-review" role="tabpanel" aria-labelledby="designer-tab-review" data-designer-panel="review"${panelHidden('review')}>
      <section class="designer-section" data-designer-preview-section tabindex="-1">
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
      <section class="designer-section" data-designer-diff-section tabindex="-1"><h2>${esc(t('変更差分'))}</h2><div data-designer-diff>${diffHtml(item.diff)}</div></section>
      <section class="designer-section"><h2>${esc(t('公開履歴'))}</h2>${revisionHtml(item.revisions)}</section>
    </section>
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

const taskCheckLabels = [
  ['none', '確認なし'],
  ['asset_recall', '資産の回収（対象者の資産がなくなると完了できる）'],
  ['account_disabled', 'アカウントの停止（対象者の利用者が無効になると完了できる）'],
  ['license_recall', 'ライセンスの回収（対象者の SaaS の席がなくなると完了できる）'],
];

function designerTaskRow(task, data, index, options = {}) {
  const dates = data.item.fields.filter((field) => field.type === 'date');
  const keyAuto = options.keyAuto === true;
  return `<fieldset class="designer-field designer-task-row" data-task-row>
    <legend>${esc(t('作業'))} <span data-task-number>${index + 1}</span></legend>
    <div class="designer-grid">
      <label>${esc(t('題名'))}<input data-name="title" required maxlength="60" value="${esc(task.title ?? '')}"></label>
      <label>${esc(t('担当グループ'))}<select data-name="groupId" required>
        ${(data.groups ?? []).map((group) => `<option value="${esc(group.id)}"${group.id === (task.groupId ?? '') ? ' selected' : ''}>${esc(group.name)}</option>`).join('')}
      </select></label>
      <label>${esc(t('完了の確認'))}<select data-name="check">
        ${taskCheckLabels.map(([value, label]) => `<option value="${esc(value)}"${value === (task.check ?? 'none') ? ' selected' : ''}>${esc(t(label))}</option>`).join('')}
      </select></label>
      <label>${esc(t('期日の基準'))}<select data-name="dueField">
        <option value="approval"${(task.dueField ?? 'approval') === 'approval' ? ' selected' : ''}>${esc(t('承認日'))}</option>
        ${dates.map((field) => `<option value="${esc(field.key)}"${field.key === (task.dueField ?? '') ? ' selected' : ''}>${esc(field.label)}</option>`).join('')}
      </select></label>
      <label>${esc(t('営業日（前はマイナス）'))}<input data-name="dueOffset" type="number" min="-60" max="60" step="1" value="${esc(task.dueOffset ?? 0)}"></label>
    </div>
    <label>${esc(t('手順メモ'))}<textarea data-name="note" maxlength="600" rows="2">${esc(task.note ?? '')}</textarea></label>
    <details class="designer-advanced" data-designer-advanced="task">
      <summary>${esc(t('詳細設定（キー）'))}</summary>
      <label>${esc(t('キー'))}<input data-name="key" maxlength="40" pattern="[a-z][a-z0-9-]{0,39}" data-auto="${keyAuto ? 'true' : 'false'}" value="${esc(task.key ?? '')}"></label>
    </details>
    <div class="designer-actions"><button type="button" class="button secondary" data-designer="remove-task">${esc(t('この作業を削除'))}</button></div>
  </fieldset>`;
}

function tasksFormHtml(data) {
  const template = data.template ?? { subjectField: null, tasks: [] };
  const texts = data.item.fields.filter((field) => field.type === 'text');
  const nextRevision = Number(data.revision ?? 0) + 1;
  const history = Array.isArray(data.history) ? data.history : [];
  return `<form data-designer-form="tasks" class="designer-tasks-form" data-item="${esc(data.item.item_id)}" data-revision="${esc(data.revision ?? 0)}" novalidate>
    <p class="designer-message">${esc(t('承認されると、作業チケットの下に作業ごとの子タスクを作ります。子タスクは依頼者に表示されず、依頼者は作業チケットで題名・状態・期日だけを見ます。期日は SLA の営業日カレンダーで数えます。'))}</p>
    <label>${esc(t('対象者のメールアドレスの項目'))}<select name="subjectField">
      <option value=""${template.subjectField ? '' : ' selected'}>${esc(t('なし'))}</option>
      ${texts.map((field) => `<option value="${esc(field.key)}"${field.key === template.subjectField ? ' selected' : ''}>${esc(field.label)}</option>`).join('')}
    </select><small class="designer-hint">${esc(t('退職のように既存の利用者が対象の場合に選びます。承認時に一致する利用者がいないと承認できません。資産の回収・アカウントの停止の確認に必要です。'))}</small></label>
    <div data-designer-task-rows>${(template.tasks ?? []).map((task, index) => designerTaskRow(task, data, index)).join('')}</div>
    <template data-designer-task-template>${designerTaskRow({ dueField: 'approval', dueOffset: 0, check: 'none', groupId: data.groups?.[0]?.id }, data, 0, { keyAuto: true })}</template>
    <div class="designer-actions"><button type="button" class="button secondary" data-designer="add-task">${esc(t('＋ 作業を追加'))}</button></div>
    <p class="designer-error" data-designer-tasks-error role="alert"></p>
    <div class="designer-actions"><button class="button primary" type="submit">${esc(tr('保存（v{revision} として公開）', { revision: nextRevision }))}</button></div>
    ${history.length ? `<details class="designer-advanced" data-designer-task-history><summary>${esc(t('版の履歴'))}</summary><ul class="designer-route">${history.map((entry) =>
      `<li>v${esc(entry.revision)} · ${esc(t('作業'))} ${esc(entry.task_count)} · ${esc(entry.created_by ?? t('初期データ'))} · ${esc(entry.created_at ?? '')}</li>`).join('')}</ul></details>` : ''}
  </form>`;
}

function collectTasks(form) {
  const tasks = [...form.querySelectorAll('[data-designer-task-rows] [data-task-row]')].map((row) => {
    const value = (name) => row.querySelector(`[data-name="${name}"]`)?.value ?? '';
    return {
      key: value('key').trim(),
      title: value('title').trim(),
      groupId: value('groupId'),
      dueField: value('dueField'),
      dueOffset: Number(value('dueOffset')),
      check: value('check'),
      note: value('note'),
    };
  });
  return {
    subjectField: form.querySelector('[name="subjectField"]')?.value || null,
    tasks,
  };
}

function syncTasksSchemaFields(panel, fields) {
  const source = Array.isArray(fields) ? fields : [];
  const texts = source.filter((field) => field?.type === 'text');
  const dates = source.filter((field) => field?.type === 'date');
  const unavailable = (key) => `${key} · ${t('利用できない参照')}`;
  const subject = panel.querySelector('select[name="subjectField"]');
  if (subject) {
    const current = subject.value;
    const entries = texts.map((field) => [field.key, field.label ?? field.key]);
    if (current && !texts.some((field) => field.key === current)) entries.push([current, unavailable(current)]);
    subject.innerHTML = `<option value=""${current ? '' : ' selected'}>${esc(t('なし'))}</option>` +
      entries.map(([value, label]) =>
        `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(label)}</option>`).join('');
    subject.value = current;
  }
  const applyDueField = (select) => {
    if (!select) return;
    const current = select.value || 'approval';
    const entries = dates.map((field) => [field.key, field.label ?? field.key]);
    if (current !== 'approval' && !dates.some((field) => field.key === current)) {
      entries.push([current, unavailable(current)]);
    }
    select.innerHTML = `<option value="approval"${current === 'approval' ? ' selected' : ''}>${esc(t('承認日'))}</option>` +
      entries.map(([value, label]) =>
        `<option value="${esc(value)}"${value === current ? ' selected' : ''}>${esc(label)}</option>`).join('');
    select.value = current;
  };
  for (const row of panel.querySelectorAll('[data-designer-task-rows] [data-task-row]')) {
    applyDueField(row.querySelector('[data-name="dueField"]'));
  }
  const template = panel.querySelector('[data-designer-task-template]');
  if (template?.content) applyDueField(template.content.querySelector('[data-name="dueField"]'));
}

function fieldFromElement(element) {
  const value = (prop) => element.querySelector(`[data-prop="${prop}"]`)?.value ?? '';
  const type = value('type');
  const field = {
    key: value('key').trim(),
    label: value('label').trim(),
    type,
    required: value('required') === 'true',
    approvalOnly: value('approvalOnly') === 'true',
  };
  const description = value('description').trim();
  if (description) field.description = description;
  if (type === 'text' || type === 'textarea') field.maxLength = Number(value('maxLength') || 200);
  if (type === 'select' || type === 'multiselect') field.options = readOptions(value('options'));
  if (type === 'multiselect') {
    const maximum = value('maxSelections');
    if (maximum) field.maxSelections = Number(maximum);
  }
  if (type === 'number' || type === 'date') {
    const min = value('min');
    const max = value('max');
    if (min !== '') field.min = type === 'number' ? Number(min) : min;
    if (max !== '') field.max = type === 'number' ? Number(max) : max;
  }
  const conditionField = value('conditionField');
  if (conditionField) {
    const operator = value('conditionOperator') || 'equals';
    const condition = { field: conditionField, operator };
    if (operator !== 'empty' && operator !== 'notEmpty') condition.value = value('conditionValue');
    field.visibleWhen = condition;
  }
  return field;
}

function collectEditor(form) {
  const root = form.closest('.designer-editor');
  const value = (scope, prop) => scope.querySelector(`[data-prop="${prop}"]`)?.value ?? '';
  const fields = [...form.querySelectorAll('[data-field-index]')].map(fieldFromElement);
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
  let activeTab = 'basics';
  let tasksToken = 0;
  let tasksAbort = null;
  let tasksBaseline = null;
  let tasksData = null;
  let tasksSaving = false;
  let createdDraftPending = null;
  let savingDraft = false;
  let draftSavePromise = null;
  const draftBusyControls = new Map();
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

  function tasksSnapshot() {
    const form = detailEl.querySelector('[data-designer-form="tasks"]');
    return form ? JSON.stringify(collectTasks(form)) : null;
  }

  function editorDirty() {
    if (baseline === null) return false;
    const snapshot = editorSnapshot();
    return snapshot !== null && snapshot !== baseline;
  }

  function tasksDirty() {
    if (tasksBaseline === null) return false;
    const snapshot = tasksSnapshot();
    return snapshot !== null && snapshot !== tasksBaseline;
  }

  function hasUnsavedChanges() {
    if (!isCurrent() || detailEl.hidden) return false;
    return editorDirty() || tasksDirty();
  }

  function canvasHasUnsavedChanges() {
    const session = canvasSession;
    return Boolean(session && (session.saving || (session.dirty && !session.applied)));
  }

  function updateUnsavedChip() {
    const chip = detailEl.querySelector('[data-designer-unsaved]');
    if (chip) chip.hidden = !hasUnsavedChanges();
  }

  function setBaseline() {
    baseline = editorSnapshot();
    updateUnsavedChip();
  }

  function resetTasksSession() {
    tasksToken += 1;
    try { tasksAbort?.abort(); } catch { /* already settled */ }
    tasksAbort = null;
    tasksData = null;
    tasksBaseline = null;
  }

  function activateTab(name, { focus = false } = {}) {
    const root = detailEl.querySelector('.designer-editor');
    if (!root) return;
    const tabs = [...root.querySelectorAll('[data-designer-tab]')];
    if (!tabs.some((tab) => tab.dataset.designerTab === name)) return;
    activeTab = name;
    root.dataset.activeTab = name;
    for (const tab of tabs) {
      const selected = tab.dataset.designerTab === name;
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.tabIndex = selected ? 0 : -1;
      if (selected && focus) tab.focus({ preventScroll: true });
    }
    for (const panel of root.querySelectorAll('[data-designer-panel]')) {
      panel.hidden = panel.dataset.designerPanel !== name;
    }
    const editorActions = root.querySelector('[data-designer-editor-actions]');
    if (editorActions) editorActions.hidden = name === 'tasks';
    if (name === 'tasks') void loadTasks();
    if (name === 'review') renderPreviewFields();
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
    if (session.saving) return false;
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
        <div class="designer-canvas-notes">
          <p>${esc(t('キャンバスの編集は「フォームに反映」を押すまで下書きに保存されません。反映後に下書き保存・試行・公開してください。試行は申請を作成しません。'))}</p>
          <p>${esc(t('キャンバス内の「実行」は安全な模擬実行（シミュレーション）のみで、実際の申請や処理は作成しません。'))}</p>
        </div>
        <div class="designer-actions">
          <button class="button secondary" type="button" data-canvas-action="close">${esc(t('キャンバスを閉じる'))}</button>
          <button class="button secondary" type="button" data-canvas-action="apply" disabled>${esc(t('フォームに反映'))}</button>
          <button class="button primary" type="button" data-canvas-action="apply-save" data-designer="canvas-apply-save" disabled>${esc(t('フォームに反映して下書き保存'))}</button>
        </div>
      </footer>
    </div>`;
    document.body.append(dialog);
    const host = dialog.querySelector('[data-canvas-host]');
    const status = dialog.querySelector('[data-canvas-status]');
    const errors = dialog.querySelector('[data-canvas-errors]');
    const applyButton = dialog.querySelector('[data-canvas-action="apply"]');
    const applySaveButton = dialog.querySelector('[data-canvas-action="apply-save"]');
    let latestGraph = initialGraph;
    const session = {
      dialog,
      editor: null,
      dirty: false,
      applied: false,
      saving: false,
      focus: () => host?.shadowRoot?.querySelector('.canvas')?.focus?.({ preventScroll: true }),
    };
    const renderCanvasState = () => {
      if (session.saving) return;
      const result = canvasWorkflowFromGraph(latestGraph, definition.workflow);
      if (result.ok) {
        status.textContent = tr('{count}段階 · 保存できます', { count: result.workflow.steps.length });
        status.dataset.state = 'ok';
        errors.hidden = true;
        errors.innerHTML = '';
        applyButton.disabled = false;
        applySaveButton.disabled = false;
      } else {
        status.textContent = t('確認が必要です');
        status.dataset.state = 'error';
        errors.hidden = false;
        errors.innerHTML = `<ul>${result.issues.slice(0, 12).map((entry) => `<li>${esc(entry.message)}</li>`).join('')}</ul>`;
        applyButton.disabled = true;
        applySaveButton.disabled = true;
      }
    };
    const setCanvasSaving = (saving) => {
      session.saving = saving;
      if (saving) dialog.setAttribute('aria-busy', 'true');
      else dialog.removeAttribute('aria-busy');
      try { session.editor?.setPresentation?.({ readonly: saving }); } catch { /* canvas editor is read-only */ }
      for (const button of dialog.querySelectorAll('[data-canvas-action]')) {
        if (button === applyButton || button === applySaveButton) {
          if (saving) button.disabled = true;
        } else {
          button.disabled = saving;
        }
      }
      if (!saving) renderCanvasState();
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
          session.applied = false;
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
      event.stopImmediatePropagation();
      requestCloseCanvas();
    }, true);
    dialog.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      requestCloseCanvas();
    }, true);
    dialog.addEventListener('click', async (event) => {
      const action = event.target.closest('[data-canvas-action]')?.dataset.canvasAction;
      if (!action) return;
      if (action === 'close') {
        requestCloseCanvas();
        return;
      }
      if (!['apply', 'apply-save'].includes(action) || !isCurrent() || view !== viewSerial || session.saving) return;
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
      updateUnsavedChip();
      if (action === 'apply') {
        notify(t('承認経路をフォームに反映しました。下書き保存・試行・公開に反映されます。'));
        closeCanvas();
        return;
      }
      setCanvasSaving(true);
      status.textContent = t('保存しています…');
      status.dataset.state = '';
      errors.hidden = true;
      errors.innerHTML = '';
      try {
        await saveEditor();
        if (canvasSession !== session) return;
        session.applied = true;
        session.dirty = false;
        session.saving = false;
        closeCanvas();
      } catch (failure) {
        if (canvasSession !== session) return;
        session.applied = false;
        session.dirty = true;
        setCanvasSaving(false);
        if (!isCurrent()) {
          closeCanvas({ restoreFocus: false });
          return;
        }
        status.textContent = t('保存に失敗しました');
        status.dataset.state = 'error';
        errors.hidden = false;
        errors.innerHTML = `<p>${esc(failureText(failure))}</p>`;
        const latest = canvasWorkflowFromGraph(session.editor.getWorkflow(), definition.workflow);
        applyButton.disabled = !latest.ok;
        applySaveButton.disabled = !latest.ok;
      }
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

  function clearEditorInvalid(root = detailEl) {
    root.querySelectorAll('.designer-invalid').forEach((element) => element.classList.remove('designer-invalid'));
    root.querySelectorAll('[aria-invalid="true"]').forEach((element) => element.removeAttribute('aria-invalid'));
    root.querySelectorAll('.designer-field-invalid').forEach((element) => element.classList.remove('designer-field-invalid'));
    root.querySelectorAll('.designer-step-invalid').forEach((element) => element.classList.remove('designer-step-invalid'));
  }

  function openAncestors(element) {
    let details = element?.closest?.('details');
    while (details) {
      details.open = true;
      details = details.parentElement?.closest?.('details');
    }
  }

  function isUsableControl(element) {
    if (!element || element.disabled || element.hidden || element.type === 'hidden') return false;
    if (element.closest?.('[hidden], template')) return false;
    return typeof element.focus === 'function';
  }

  function firstUsableControl(scope) {
    if (!scope) return null;
    for (const element of scope.querySelectorAll('input:not([type="hidden"]), select, textarea')) {
      openAncestors(element);
      if (isUsableControl(element)) return element;
    }
    return null;
  }

  function highlightEditorIssue(issue) {
    clearEditorInvalid();
    if (!issue?.element) return;
    issue.element.classList.add('designer-invalid');
    issue.element.setAttribute('aria-invalid', 'true');
    issue.container?.classList.add(issue.kind === 'step' ? 'designer-step-invalid' : 'designer-field-invalid');
  }

  function showEditorIssue(issue, options = {}) {
    if (!issue) return;
    if (issue.tab && activeTab !== issue.tab) activateTab(issue.tab);
    let element = issue.element;
    openAncestors(element);
    if (!isUsableControl(element)) {
      let fallback = issue.fallback;
      openAncestors(fallback);
      if (!isUsableControl(fallback)) fallback = null;
      if (!fallback) fallback = firstUsableControl(issue.container);
      if (!fallback) {
        const panel = detailEl.querySelector(`[data-designer-panel="${issue.tab ?? activeTab}"]`)
          ?? detailEl.querySelector('.designer-editor');
        fallback = firstUsableControl(panel);
      }
      element = fallback ?? null;
      if (element) openAncestors(element);
    }
    const container = element?.closest?.('[data-field-index], [data-step-index]') ?? issue.container ?? null;
    const kind = container ? (container.matches?.('[data-step-index]') ? 'step' : 'field') : issue.kind;
    const resolved = { ...issue, element, container, kind };
    highlightEditorIssue(resolved);
    setEditorError(options.message ?? issue.message ?? '');
    const target = element ?? detailEl.querySelector('[data-designer-error]');
    target?.focus?.({ preventScroll: true });
    element?.scrollIntoView?.({ block: 'nearest' });
  }

  function rerenderFieldCard(fieldset) {
    const form = fieldset?.closest('[data-designer-form="editor"]');
    if (!form) return;
    const nodes = [...form.querySelectorAll('[data-designer-fields] [data-field-index]')];
    const index = nodes.indexOf(fieldset);
    if (index < 0) return;
    const fields = nodes.map(fieldFromElement);
    const current = fields[index];
    if (!current) return;
    const keyInput = fieldset.querySelector('[data-prop="key"]');
    const keyManual = keyInput?.dataset.manualKey === 'true';
    const keyAuto = !keyManual && keyInput?.dataset.auto === 'true';
    const details = fieldset.querySelector('details.designer-advanced');
    const advancedOpen = details ? details.open : undefined;
    const holder = document.createElement('div');
    holder.innerHTML = fieldEditor(current, index, fields, { keyAuto, keyManual, advancedOpen });
    const fresh = holder.firstElementChild;
    if (!fresh) return;
    fieldset.replaceWith(fresh);
    renderPreviewFields();
    updateUnsavedChip();
    fresh.querySelector('[data-prop="type"]')?.focus?.({ preventScroll: true });
  }

  function validateEditorForm(form) {
    const root = form?.closest('.designer-editor');
    if (!form || !root) return null;
    const basics = root.querySelector('[data-designer-panel="basics"]') ?? root;
    const itemIdInput = form.querySelector('[data-prop="item_id"]');
    const itemId = itemIdInput?.value.trim() ?? '';
    if (!itemIdPattern.test(itemId)) {
      return { element: itemIdInput, message: t('サービスIDは英小文字とハイフンで2〜40文字にしてください。'), tab: 'basics' };
    }
    const titleInput = basics.querySelector('[data-prop="title"]');
    const title = titleInput?.value.trim() ?? '';
    if (!title || title.length > 120) {
      return { element: titleInput, message: t('サービス名は1〜120文字で入力してください。'), tab: 'basics' };
    }
    const summaryInput = basics.querySelector('[data-prop="summary"]');
    const summary = summaryInput?.value.trim() ?? '';
    if (!summary || summary.length > 600) {
      return { element: summaryInput, message: t('説明は1〜600文字で入力してください。'), tab: 'basics' };
    }
    const fieldKeys = new Set();
    for (const node of form.querySelectorAll('[data-designer-fields] [data-field-index]')) {
      const keyInput = node.querySelector('[data-prop="key"]');
      const key = keyInput?.value.trim() ?? '';
      const issue = (element, message) => ({ element, message, tab: 'fields', container: node, kind: 'field' });
      if (!fieldKeyPattern.test(key) || ['constructor', 'prototype'].includes(key)) {
        return issue(keyInput, t('項目キーは英字で始まる英数字にしてください。'));
      }
      if (fieldKeys.has(key)) return issue(keyInput, t('同じ項目キーが重複しています。'));
      fieldKeys.add(key);
      const labelInput = node.querySelector('[data-prop="label"]');
      const label = labelInput?.value.trim() ?? '';
      if (!label || label.length > 80) return issue(labelInput, t('項目名は1〜80文字で入力してください。'));
      const type = node.querySelector('[data-prop="type"]')?.value ?? '';
      if (type === 'text' || type === 'textarea') {
        const maxInput = node.querySelector('[data-prop="maxLength"]');
        const maximum = Number(maxInput?.value || 200);
        if (!Number.isInteger(maximum) || maximum < 1 || maximum > 2000) {
          return issue(maxInput, t('文字数の上限は1〜2000で指定してください。'));
        }
      }
      if (type === 'select' || type === 'multiselect') {
        const optionsInput = node.querySelector('[data-prop="options"]');
        const options = readOptions(optionsInput?.value ?? '');
        if (!options.length || options.length > 50 || new Set(options).size !== options.length) {
          return issue(optionsInput, t('選択肢は1〜50件の重複しない文字列で指定してください。'));
        }
      }
    }
    for (const node of form.querySelectorAll('[data-designer-steps] [data-step-index]')) {
      const keyInput = node.querySelector('[data-prop="key"]');
      const key = keyInput?.value.trim() ?? '';
      const issue = (element, message) => ({ element, message, tab: 'approval', container: node, kind: 'step' });
      if (!canvasStepKeyPattern.test(key)) return issue(keyInput, t('承認段階のキーを確認してください。'));
      const titleInput = node.querySelector('[data-prop="title"]');
      const stepTitle = titleInput?.value.trim() ?? '';
      if (!stepTitle || stepTitle.length > 80) return issue(titleInput, t('承認段階の名前は1〜80文字で入力してください。'));
      const kind = node.querySelector('[data-prop="kind"]')?.value ?? '';
      if (kind === 'fixed') {
        const approver = node.querySelector('[data-prop="approver_id"]');
        if (!approver?.value) return issue(approver, t('指名する承認者を選択してください。'));
      } else if (kind === 'group') {
        const group = node.querySelector('[data-prop="group_id"]');
        if (!group?.value) return issue(group, t('承認グループを選択してください。'));
      }
    }
    return null;
  }

  function addFieldButton() {
    return detailEl.querySelector('[data-designer-panel="fields"] [data-designer="add-field"]');
  }

  function addStepButton() {
    return detailEl.querySelector('[data-designer-panel="approval"] [data-designer="add-step"]');
  }

  function mapIssuePath(form, path) {
    const text = String(path ?? '');
    let match;
    if ((match = /^\/fields\/(\d+)(?:\/([^/]+))?/.exec(text))) {
      const index = Number(match[1]);
      const sub = match[2] ?? '';
      const node = form.querySelector(`[data-designer-fields] [data-field-index="${index}"]`);
      if (!node) return { tab: 'fields', element: addFieldButton(), fallback: addFieldButton() };
      const selectors = {
        key: '[data-prop="key"]', label: '[data-prop="label"]', type: '[data-prop="type"]',
        required: '[data-prop="required"]', description: '[data-prop="description"]',
        approvalOnly: '[data-prop="approvalOnly"]', maxLength: '[data-prop="maxLength"]',
        options: '[data-prop="options"]', maxSelections: '[data-prop="maxSelections"]',
        min: '[data-prop="min"]', max: '[data-prop="max"]',
      };
      const selector = sub === 'visibleWhen' ? '[data-prop="conditionField"]' : (selectors[sub] ?? '[data-prop="label"]');
      return {
        tab: 'fields', container: node, kind: 'field',
        element: node.querySelector(selector),
        fallback: node.querySelector('[data-prop="label"]') ?? firstUsableControl(node),
      };
    }
    if ((match = /^\/workflow\/steps\/(\d+)(?:\/([^/]+))?/.exec(text))) {
      const index = Number(match[1]);
      const sub = match[2] ?? '';
      const node = form.querySelector(`[data-designer-steps] [data-step-index="${index}"]`);
      if (!node) return { tab: 'approval', element: addStepButton(), fallback: addStepButton() };
      const selectors = {
        key: '[data-prop="key"]', title: '[data-prop="title"]', kind: '[data-prop="kind"]',
        approver_id: '[data-prop="approver_id"]', group_id: '[data-prop="group_id"]',
      };
      const element = node.querySelector(selectors[sub] ?? '[data-prop="title"]');
      return {
        tab: 'approval', container: node, kind: 'step', element,
        fallback: node.querySelector('[data-prop="kind"]') ?? node.querySelector('[data-prop="title"]'),
      };
    }
    if (/^\/workflow/.test(text)) {
      const first = form.querySelector('[data-designer-steps] [data-step-index]');
      return {
        tab: 'approval', container: first, kind: 'step',
        element: first?.querySelector('[data-prop="title"]') ?? first?.querySelector('[data-prop="kind"]')
          ?? addStepButton(),
        fallback: addStepButton(),
      };
    }
    if ((match = /^\/(title|summary|item_id|category|fulfillment_group_id|restored_from)(?:\/|$)/.exec(text))) {
      const map = {
        title: '[data-prop="title"]', summary: '[data-prop="summary"]', item_id: '[data-prop="item_id"]',
        category: '[data-prop="category"]', fulfillment_group_id: '[data-prop="fulfillment_group_id"]',
        restored_from: '[data-prop="title"]',
      };
      const panel = detailEl.querySelector('[data-designer-panel="basics"]');
      return { tab: 'basics', element: panel?.querySelector(map[match[1]]) ?? null };
    }
    if (/^\/fields\/?$/.test(text)) {
      const first = form.querySelector('[data-designer-fields] [data-field-index]');
      return {
        tab: 'fields', container: first, kind: 'field',
        element: first?.querySelector('[data-prop="label"]') ?? addFieldButton(),
        fallback: addFieldButton(),
      };
    }
    return null;
  }

  function resolveMessageIssue(form, message) {
    const text = String(message ?? '');
    if (!text) return null;
    const steps = [...form.querySelectorAll('[data-designer-steps] [data-step-index]')];
    const fields = [...form.querySelectorAll('[data-designer-fields] [data-field-index]')];
    const basics = detailEl.querySelector('[data-designer-panel="basics"]');
    const stepIssue = (target, selector = '[data-prop="kind"]') => ({
      tab: 'approval', container: target, kind: 'step',
      element: target?.querySelector(selector) ?? (target ? undefined : addStepButton()),
      fallback: target?.querySelector('[data-prop="kind"]') ?? target?.querySelector('[data-prop="title"]') ?? addStepButton(),
    });
    const fieldIssue = (target, selector = '[data-prop="label"]') => ({
      tab: 'fields', container: target, kind: 'field',
      element: target?.querySelector(selector) ?? (target ? undefined : addFieldButton()),
      fallback: target?.querySelector('[data-prop="label"]') ?? addFieldButton() ?? firstUsableControl(target),
    });
    if (/上長承認の段階は1つだけ|上長承認|申請者に有効な上長/.test(text)) {
      const managers = steps.filter((step) => step.querySelector('[data-prop="kind"]')?.value === 'manager');
      return stepIssue(managers[1] ?? managers[0] ?? steps[0], '[data-prop="kind"]');
    }
    if (/同じ承認者を複数/.test(text)) {
      const fixed = steps.filter((step) => step.querySelector('[data-prop="kind"]')?.value === 'fixed');
      const seen = new Map();
      let duplicate = null;
      for (const step of fixed) {
        const value = step.querySelector('[data-prop="approver_id"]')?.value ?? '';
        if (!value) continue;
        if (seen.has(value)) { duplicate = step; break; }
        seen.set(value, step);
      }
      const target = duplicate ?? fixed[1] ?? fixed[0] ?? steps[0];
      return stepIssue(target, '[data-prop="approver_id"]');
    }
    if (/指名承認者|指名する承認者|上長が本人/.test(text)) {
      const fixed = steps.filter((step) => step.querySelector('[data-prop="kind"]')?.value === 'fixed');
      const target = fixed.find((step) => !step.querySelector('[data-prop="approver_id"]')?.value) ?? fixed[0] ?? steps[0];
      return stepIssue(target, '[data-prop="approver_id"]');
    }
    if (/承認グループ/.test(text)) {
      const groups = steps.filter((step) => step.querySelector('[data-prop="kind"]')?.value === 'group');
      const target = groups.find((step) => !step.querySelector('[data-prop="group_id"]')?.value) ?? groups[0] ?? steps[0];
      return stepIssue(target, '[data-prop="group_id"]');
    }
    if (/承認段階のキーが重複/.test(text)) {
      const seen = new Map();
      let duplicate = null;
      for (const step of steps) {
        const input = step.querySelector('[data-prop="key"]');
        const value = input?.value.trim() ?? '';
        if (seen.has(value)) { duplicate = step; break; }
        seen.set(value, step);
      }
      return stepIssue(duplicate ?? steps[0], '[data-prop="key"]');
    }
    if (/承認段階のキー/.test(text)) return stepIssue(steps[0], '[data-prop="key"]');
    if (/承認段階の名前/.test(text)) return stepIssue(steps[0], '[data-prop="title"]');
    if (/承認段階の種類/.test(text)) return stepIssue(steps[0], '[data-prop="kind"]');
    if (/承認段階|承認経路/.test(text)) return stepIssue(steps[0], '[data-prop="title"]');
    if (/サービスID/.test(text)) {
      return { tab: 'basics', element: basics?.querySelector('[data-prop="item_id"]') ?? null };
    }
    if (/サービス名/.test(text)) {
      return { tab: 'basics', element: basics?.querySelector('[data-prop="title"]') ?? null };
    }
    if (/説明|要約/.test(text)) {
      return { tab: 'basics', element: basics?.querySelector('[data-prop="summary"]') ?? null };
    }
    if (/業務カテゴリ/.test(text)) {
      return { tab: 'basics', element: basics?.querySelector('[data-prop="category"]') ?? null };
    }
    if (/払い出し先/.test(text)) {
      return { tab: 'basics', element: basics?.querySelector('[data-prop="fulfillment_group_id"]') ?? null };
    }
    if (/項目キー/.test(text)) {
      const target = fields.find((node) => {
        const key = node.querySelector('[data-prop="key"]')?.value.trim() ?? '';
        return !fieldKeyPattern.test(key) || fields.some((other) => other !== node && (other.querySelector('[data-prop="key"]')?.value.trim() ?? '') === key);
      }) ?? fields[0];
      return fieldIssue(target, '[data-prop="key"]');
    }
    if (/項目名/.test(text)) {
      const target = fields.find((node) => !(node.querySelector('[data-prop="label"]')?.value.trim() ?? '')) ?? fields[0];
      return fieldIssue(target, '[data-prop="label"]');
    }
    if (/補足/.test(text)) return fieldIssue(fields[0], '[data-prop="description"]');
    if (/文字数の上限/.test(text)) {
      const target = fields.find((node) => ['text', 'textarea'].includes(node.querySelector('[data-prop="type"]')?.value)) ?? fields[0];
      return fieldIssue(target, '[data-prop="maxLength"]');
    }
    if (/選択肢/.test(text)) {
      const target = fields.find((node) => ['select', 'multiselect'].includes(node.querySelector('[data-prop="type"]')?.value)) ?? fields[0];
      return fieldIssue(target, '[data-prop="options"]');
    }
    if (/選択数/.test(text)) return fieldIssue(fields[0], '[data-prop="maxSelections"]');
    if (/表示条件/.test(text)) return fieldIssue(fields[0], '[data-prop="conditionField"]');
    if (/項目の型|フォーム項目|必須|数値|日付/.test(text)) {
      const target = fields[0];
      return fieldIssue(target, '[data-prop="type"]');
    }
    return null;
  }

  function revealPreviewDefinitionIssues(form, issues) {
    if (!form || !Array.isArray(issues) || !issues.length) return false;
    for (const entry of issues) {
      const path = String(entry?.path ?? '');
      if (/^\/(?:answers|requester)(?:\/|$)/.test(path)) continue;
      const mapped = mapIssuePath(form, path)
        ?? resolveMessageIssue(form, String(entry?.message ?? ''));
      if (mapped) {
        showEditorIssue(mapped, { message: issueText(entry) || mapped.message || t('入力内容を確認してください。') });
        return true;
      }
    }
    const fallback = resolveMessageIssue(form, issues.map((entry) => entry?.message ?? '').join(' / '));
    if (fallback) {
      showEditorIssue(fallback, { message: t('入力内容を確認してください。') });
      return true;
    }
    return false;
  }

  function revealEditorFailure(form, failure) {
    if (!form) return false;
    const text = String(failure?.message ?? '');
    const issues = Array.isArray(failure?.issues)
      ? failure.issues
      : (failure?.path !== undefined ? [{ path: failure.path, message: text }] : []);
    const messageIssue = resolveMessageIssue(form, text);
    let issue = null;
    for (const entry of issues) {
      const path = String(entry?.path ?? '');
      const pathIssue = mapIssuePath(form, path);
      if (!pathIssue) continue;
      issue = /^\/workflow(\/steps)?$/.test(path) && messageIssue ? messageIssue : pathIssue;
      break;
    }
    if (!issue) issue = messageIssue;
    if (!issue) return false;
    showEditorIssue(issue, { message: failureText(failure) });
    return true;
  }

  function syncStepKind(node) {
    if (!node) return;
    const kind = node.querySelector('[data-prop="kind"]')?.value ?? '';
    const visibility = approverPickerVisibility(kind);
    for (const [picker, visible] of [['approver', visibility.approver], ['group', visibility.group]]) {
      const field = node.querySelector(`[data-step-picker="${picker}"]`);
      if (!field) continue;
      field.hidden = !visible;
      const select = field.querySelector('select');
      if (select) select.disabled = !visible;
    }
  }

  function tasksError(message) {
    const error = detailEl.querySelector('[data-designer-tasks-error]');
    if (error) {
      error.textContent = message;
      if (message) error.focus?.();
    }
  }

  async function loadTasks({ force = false } = {}) {
    if (!isCurrent() || detailEl.hidden || !current) return;
    const itemId = current.item_id;
    if (!itemId || !current.published) return;
    const container = detailEl.querySelector('[data-designer-tasks]');
    if (!container) return;
    if (!force && container.querySelector('[data-designer-form="tasks"]')) return;
    const token = ++tasksToken;
    try { tasksAbort?.abort(); } catch { /* already settled */ }
    const abort = new AbortController();
    tasksAbort = abort;
    tasksBaseline = null;
    container.innerHTML = `<p class="designer-message">${esc(t('承認後の作業を読み込んでいます…'))}</p>`;
    try {
      const data = await fulfillmentRequest('/' + encodeURIComponent(itemId), { signal: abort.signal });
      if (!isCurrent() || token !== tasksToken || current?.item_id !== itemId) return;
      tasksData = data;
      container.innerHTML = tasksFormHtml(data);
      tasksBaseline = tasksSnapshot();
      updateUnsavedChip();
    } catch (failure) {
      if (failure?.name === 'AbortError') return;
      if (!isCurrent() || token !== tasksToken || current?.item_id !== itemId) return;
      container.innerHTML = `<p class="designer-error" role="alert">${esc(messageOf(failure))}</p>
        <div class="designer-actions"><button type="button" class="button secondary" data-designer="reload-tasks">${esc(t('再読み込み'))}</button></div>`;
    }
  }

  function ensureTaskKeys(form) {
    const rows = [...form.querySelectorAll('[data-designer-task-rows] [data-task-row]')];
    const keyInputs = rows.map((row) => row.querySelector('[data-name="key"]'));
    for (let index = 0; index < rows.length; index += 1) {
      const input = keyInputs[index];
      if (!input) continue;
      if (input.value.trim()) continue;
      const others = keyInputs.filter((_, other) => other !== index)
        .map((entry) => entry?.value.trim() ?? '').filter(Boolean);
      const title = rows[index].querySelector('[data-name="title"]')?.value ?? '';
      input.value = autoTaskKey(title, others, 'task');
      input.dataset.auto = 'true';
    }
  }

  async function saveTasks({ silent = false, refresh = true } = {}) {
    if (!isCurrent() || !current || tasksSaving) return null;
    const view = viewSerial;
    const form = detailEl.querySelector('[data-designer-form="tasks"]');
    if (!form) return null;
    const itemId = form.dataset.item || current.item_id;
    if (!itemId) return null;
    tasksSaving = true;
    tasksError('');
    ensureTaskKeys(form);
    const body = { revision: Number(form.dataset.revision ?? 0), ...collectTasks(form) };
    const scope = itemId + ':tasks';
    const operation = operationKey(scope, JSON.stringify(['PUT', itemId, body]));
    form.setAttribute('aria-busy', 'true');
    const controls = [...form.querySelectorAll('input, select, textarea, button')];
    const disabledBefore = controls.map((control) => control.disabled);
    controls.forEach((control) => { control.disabled = true; });
    let result;
    try {
      try {
        result = await fulfillmentRequest('/' + encodeURIComponent(itemId), {
          method: 'PUT', operation, body, signal,
        });
      } catch (failure) {
        if (!isCurrent()) return null;
        if (failure.status === 409) {
          clearOperation(scope);
          await reportConflict(itemId, failure);
          failure.reported = true;
        }
        throw failure;
      }
      if (!isCurrent() || view !== viewSerial) return null;
      clearOperation(scope);
      if (!silent) notify(t('作業テンプレートを保存しました。'));
      if (refresh) {
        await loadTasks({ force: true });
      } else {
        form.dataset.revision = String(result?.revision ?? (Number(form.dataset.revision ?? 0) + 1));
        tasksBaseline = tasksSnapshot();
        updateUnsavedChip();
      }
      return result;
    } finally {
      tasksSaving = false;
      if (form.isConnected) {
        form.removeAttribute('aria-busy');
        controls.forEach((control, index) => { control.disabled = disabledBefore[index]; });
      }
    }
  }

  function promptUnsavedChanges() {
    if (leavePrompt) return leavePrompt;
    const dirtyEditor = editorDirty();
    const dirtyTasks = tasksDirty();
    const taskWarning = dirtyTasks
      ? `<p class="designer-warning" data-designer-tasks-discard-warning role="note">${esc(t('承認後の作業の未保存の変更は、このまま移動すると破棄されます。保存する場合は「編集を続ける」を選び、承認後の作業タブから保存してください。'))}</p>`
      : '';
    const actions = [
      { value: 'cancel', label: '編集を続ける' },
      { value: 'save', label: '下書きを保存' },
      { value: 'discard', label: '変更を破棄' },
    ];
    leavePrompt = openChoiceDialog({
      title: t('未保存の変更があります'),
      body: `<p>${esc(t('未保存の変更があります。移動する前にどうしますか？'))}</p>
        ${taskWarning}
        <p class="muted">${esc(t('下書きを保存すると保存済みの下書きに反映されます。破棄するのはこの画面の未保存分だけで、既存の下書きは削除しません。'))}</p>`,
      actions,
      onChoice: async (choice) => {
        if (choice !== 'save') return true;
        if (dirtyEditor) await saveEditor({ silent: true, refresh: false });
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
      input.dataset.auto = 'false';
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

  function showDetail(item, { preserveTasks = false } = {}) {
    if (!isCurrent()) return;
    const previousId = current?.item_id || detailEl.querySelector('.designer-editor')?.dataset.itemId || '';
    let liveTasks = null;
    let keptBaseline = null;
    let keptData = null;
    if (preserveTasks && previousId && previousId === (item?.item_id ?? '')) {
      const panel = detailEl.querySelector('[data-designer-tasks]');
      if (panel?.querySelector('[data-designer-form="tasks"]')) {
        liveTasks = panel;
        keptBaseline = tasksBaseline;
        keptData = tasksData;
        liveTasks.remove();
      }
    }
    if (liveTasks) {
      tasksToken += 1;
      try { tasksAbort?.abort(); } catch { /* already settled */ }
      tasksAbort = null;
    } else {
      resetTasksSession();
    }
    current = item;
    detailEl.hidden = false;
    shellEl.classList.add('reading');
    detailEl.innerHTML = detailHtml(item, { ...(options ?? {}), activeTab });
    if (liveTasks) {
      const placeholder = detailEl.querySelector('[data-designer-tasks]');
      if (placeholder) placeholder.replaceWith(liveTasks);
      const schemaFields = item.published?.fields ?? item.draft?.fields ?? [];
      syncTasksSchemaFields(liveTasks, schemaFields);
      tasksData = keptData
        ? { ...keptData, item: { ...(keptData.item ?? {}), fields: schemaFields.map(({ key, label, type }) => ({ key, label, type })) } }
        : null;
      tasksBaseline = keptBaseline;
    }
    if (savingDraft) applyDraftBusyState();
    bindPreviewControls(detailEl);
    renderPreviewFields();
    setBaseline();
    if (!liveTasks && activeTab === 'tasks') void loadTasks();
    requestAnimationFrame(() => {
      if (isCurrent()) detailEl.querySelector('h2')?.focus?.();
    });
  }

  function closeDetail({ restoreFocus = true, focusSearch = false } = {}) {
    closeCanvas({ restoreFocus: false });
    resetTasksSession();
    activeTab = 'basics';
    const itemId = current?.item_id || detailEl.querySelector('.designer-editor')?.dataset.itemId || '';
    viewSerial += 1;
    detailEl.hidden = true;
    shellEl.classList.remove('reading');
    current = null;
    baseline = null;
    createdDraftPending = null;
    clearOperationsFor('');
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

  async function openItem(itemId, { preserveTasks = false } = {}) {
    const view = ++viewSerial;
    createdDraftPending = null;
    clearOperationsFor('');
    const loadedOptions = await ensureOptions();
    if (!isCurrent() || view !== viewSerial || !loadedOptions) return null;
    const data = await request('/' + encodeURIComponent(itemId));
    if (!isCurrent() || view !== viewSerial) return null;
    const sameItem = preserveTasks && Boolean(current?.item_id) && current.item_id === itemId;
    if (!sameItem) activeTab = 'basics';
    showDetail(data.item, { preserveTasks: sameItem });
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

  function applyDraftBusyState() {
    const root = detailEl.querySelector('.designer-editor');
    if (!root) return;
    const form = root.querySelector('[data-designer-form="editor"]');
    const actions = root.querySelector('[data-designer-editor-actions]');
    form?.setAttribute('aria-busy', 'true');
    actions?.setAttribute('aria-busy', 'true');
    const buttons = new Set([
      ...root.querySelectorAll('[data-designer-editor-actions] button'),
      ...root.querySelectorAll('[data-designer="publish"], [data-designer="preview"]'),
    ]);
    for (const button of buttons) {
      if (!draftBusyControls.has(button)) {
        draftBusyControls.set(button, {
          disabled: button.disabled,
          ariaBusy: button.getAttribute('aria-busy'),
        });
      }
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    }
  }

  function clearDraftBusyState() {
    for (const [button, previous] of draftBusyControls) {
      if (!button.isConnected) continue;
      button.disabled = previous.disabled;
      if (previous.ariaBusy === null) button.removeAttribute('aria-busy');
      else button.setAttribute('aria-busy', previous.ariaBusy);
    }
    draftBusyControls.clear();
    for (const element of detailEl.querySelectorAll('[data-designer-form="editor"][aria-busy="true"], [data-designer-editor-actions][aria-busy="true"]')) {
      element.removeAttribute('aria-busy');
    }
  }

  async function saveEditor(options = {}) {
    if (!isCurrent() || !current) return null;
    if (savingDraft) return draftSavePromise ?? null;
    savingDraft = true;
    applyDraftBusyState();
    draftSavePromise = performSaveEditor(options).finally(() => {
      savingDraft = false;
      draftSavePromise = null;
      clearDraftBusyState();
    });
    return draftSavePromise;
  }

  async function performSaveEditor({ silent = false, refresh = true } = {}) {
    if (!isCurrent() || !current) return null;
    const serial = viewSerial;
    const form = detailEl.querySelector('[data-designer-form="editor"]');
    if (!form) return null;
    const creating = !(current.published || current.draft);
    const itemIdInput = form.querySelector('[data-prop="item_id"]');
    const titleInput = form.querySelector('[data-designer-panel="basics"] [data-prop="title"]');
    clearEditorInvalid(detailEl);
    if (creating && itemIdInput && !itemIdInput.readOnly && !itemIdInput.value.trim()) {
      itemIdInput.value = autoItemId(titleInput?.value ?? '', items.map((entry) => entry.item_id));
      itemIdInput.dataset.auto = 'true';
    }
    const issue = validateEditorForm(form);
    if (issue) {
      showEditorIssue(issue);
      const failure = new Error(issue.message ?? t('入力内容を確認してください。'));
      failure.reported = true;
      throw failure;
    }
    const body = collectEditor(form);
    let itemId = body.item_id || current.item_id;
    delete body.item_id;
    if (!itemIdPattern.test(itemId)) {
      showEditorIssue({
        element: itemIdInput, tab: 'basics',
        message: t('サービスIDは英小文字とハイフンで2〜40文字にしてください。'),
      });
      const failure = new Error(t('サービスIDは英小文字とハイフンで2〜40文字にしてください。'));
      failure.reported = true;
      throw failure;
    }
    const autoIdUntouched = creating && Boolean(itemIdInput) && !itemIdInput.readOnly
      && itemIdInput.dataset.auto !== 'false';
    const takenIds = new Set(items.map((entry) => entry.item_id).filter(Boolean));
    const failSave = async (failure, targetId, failedScope) => {
      if (!isCurrent()) return;
      if (failure.status === 409) {
        clearOperation(failedScope);
        await reportConflict(targetId, failure);
        failure.reported = true;
      } else if ((failure.status === 400 || Array.isArray(failure.issues)) && revealEditorFailure(form, failure)) {
        failure.reported = true;
      }
      throw failure;
    };
    let scope = itemId + ':save';
    let conflictRetries = 0;
    let createdWriteSucceeded = false;
    if (createdDraftPending
      && createdDraftPending.itemId === itemId
      && current?.item_id === itemId
      && createdDraftPending.bodyFingerprint === JSON.stringify(body)) {
      createdWriteSucceeded = true;
      scope = itemId + ':save';
    }
    for (;;) {
      if (createdWriteSucceeded) break;
      const payload = creating
        ? { ...body, itemId }
        : {
            ...body,
            version: current.draft?.version ?? 0,
            baseRevision: current.draft?.base_revision ?? current.published?.revision ?? null,
            restoredFrom: current.draft?.restored_from ?? null,
          };
      const operation = operationKey(scope, JSON.stringify([creating ? 'POST' : 'PUT', itemId, payload]));
      try {
        let result;
        if (creating) {
          result = await request('', { method: 'POST', operation, body: payload });
          if (!isCurrent() || serial !== viewSerial) {
            clearOperation(scope);
            return null;
          }
          const created = result?.draft && typeof result.draft === 'object'
            ? { ...result.draft, item_id: result.draft.item_id ?? itemId }
            : {
                item_id: itemId, version: 1, base_revision: null, title: body.title, summary: body.summary,
                category: body.category, fulfillment_group_id: body.fulfillment_group_id,
                fields: body.fields, workflow: body.workflow,
              };
          current = { ...(current ?? {}), item_id: itemId, published: current?.published ?? null, draft: created };
          createdDraftPending = { itemId, bodyFingerprint: JSON.stringify(body) };
          if (itemIdInput) {
            itemIdInput.value = itemId;
            itemIdInput.readOnly = true;
            itemIdInput.dataset.auto = 'false';
          }
          syncEditorChrome(current);
        } else {
          await request('/' + encodeURIComponent(itemId) + '/draft', {
            method: 'PUT', operation, body: payload,
          });
          if (!isCurrent() || serial !== viewSerial) {
            clearOperation(scope);
            return null;
          }
        }
        break;
      } catch (failure) {
        if (!isCurrent() || serial !== viewSerial) {
          clearOperation(scope);
          return null;
        }
        if (creating && autoIdUntouched && failure.status === 409 && conflictRetries < 4) {
          clearOperation(scope);
          takenIds.add(itemId);
          itemId = autoItemId(titleInput?.value ?? '', [...takenIds]);
          if (itemIdInput) {
            itemIdInput.value = itemId;
            itemIdInput.dataset.auto = 'true';
          }
          scope = itemId + ':save';
          conflictRetries += 1;
          continue;
        }
        await failSave(failure, itemId, scope);
      }
    }
    if (!isCurrent() || serial !== viewSerial) {
      clearOperation(scope);
      return null;
    }
    if (!silent) notify(t('下書きを保存しました。'));
    let refreshed;
    try {
      refreshed = await request('/' + encodeURIComponent(itemId));
    } catch (failure) {
      if (!isCurrent() || serial !== viewSerial) {
        clearOperation(scope);
        return null;
      }
      throw failure;
    }
    if (!isCurrent()) return null;
    if (serial !== viewSerial) {
      clearOperation(scope);
      return null;
    }
    clearOperation(scope);
    createdDraftPending = null;
    current = refreshed.item;
    if (refresh) {
      showDetail(current, { preserveTasks: true });
    } else {
      syncEditorChrome(current);
      setBaseline();
      const heading = detailEl.querySelector('.detail-body > h2');
      if (heading) heading.textContent = current.title || current.draft?.title || current.published?.title || t('新しいサービス');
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
      if (editorDirty() || !current.draft) await saveEditor({ silent: true, refresh: false });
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
      const issues = Array.isArray(result.validation?.issues) ? result.validation.issues : [];
      const definitionIssues = issues.filter((entry) => !/^\/(?:answers|requester)(?:\/|$)/.test(String(entry?.path ?? '')));
      if (!result.validation.ok && definitionIssues.length) {
        const form = detailEl.querySelector('[data-designer-form="editor"]');
        if (revealPreviewDefinitionIssues(form, definitionIssues)) return;
        setEditorError(definitionIssues.map((entry) => issueText(entry)).filter(Boolean).join(' / ') || t('入力内容を確認してください。'));
        return;
      }
      activateTab('review');
      const section = detailEl.querySelector('[data-designer-preview-section]');
      section?.scrollIntoView?.({ block: 'nearest' });
      section?.focus?.({ preventScroll: true });
    } catch (failure) {
      if (!isCurrent()) return;
      const form = detailEl.querySelector('[data-designer-form="editor"]');
      if (!failure.reported && (failure.status === 400 || Array.isArray(failure.issues)) && form && revealEditorFailure(form, failure)) {
        failure.reported = true;
      }
      if (!failure.reported) setEditorError(failureText(failure));
    }
  }

  async function publish() {
    if (!isCurrent() || !current) return;
    const view = viewSerial;
    let itemId = current.item_id;
    try {
      const error = detailEl.querySelector('[data-designer-error]');
      if (error) error.textContent = '';
      const draft = editorDirty() || !current.draft
        ? await saveEditor({ silent: true, refresh: false })
        : current.draft;
      if (!isCurrent() || view !== viewSerial || !current) return;
      if (!draft) throw new Error(t('先に下書きを保存してください。'));
      itemId = current.item_id || itemId;
      if (!itemId || !itemIdPattern.test(itemId)) throw new Error(t('先に下書きを保存してください。'));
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
      if (isCurrent() && view === viewSerial) await openItem(itemId, { preserveTasks: true });
    } catch (failure) {
      if (!isCurrent()) return;
      if (!failure.reported) {
        const form = detailEl.querySelector('[data-designer-form="editor"]');
        if ((failure.status === 400 || Array.isArray(failure.issues)) && form && revealEditorFailure(form, failure)) {
          failure.reported = true;
        } else {
          setEditorError(failureText(failure));
        }
      }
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
      await openItem(itemId, { preserveTasks: true });
    } catch (failure) {
      if (!isCurrent()) return;
      if (failure.status === 404) closeDetail();
      else notify(messageOf(failure));
    }
  }

  async function diff() {
    if (!isCurrent() || !current) return;
    const view = viewSerial;
    const itemId = current.item_id;
    try {
      const data = await request('/' + encodeURIComponent(itemId) + '/diff?from=published&to=draft');
      if (!isCurrent() || view !== viewSerial || current?.item_id !== itemId) return;
      const target = detailEl.querySelector('[data-designer-diff]');
      if (target) target.innerHTML = diffHtml(data.changes);
      activateTab('review');
      const section = detailEl.querySelector('[data-designer-diff-section]');
      section?.scrollIntoView?.({ block: 'nearest' });
      section?.focus?.({ preventScroll: true });
    } catch (failure) {
      if (isCurrent() && view === viewSerial && current?.item_id === itemId) notify(messageOf(failure));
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
      await openItem(itemId, { preserveTasks: true });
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
    const fieldAuto = [...form.querySelectorAll('[data-designer-fields] [data-field-index]')]
      .map((node) => node.querySelector('[data-prop="key"]')?.dataset.auto === 'true');
    const fieldManual = [...form.querySelectorAll('[data-designer-fields] [data-field-index]')]
      .map((node) => node.querySelector('[data-prop="key"]')?.dataset.manualKey === 'true');
    const stepAuto = [...form.querySelectorAll('[data-designer-steps] [data-step-index]')]
      .map((node) => node.querySelector('[data-prop="key"]')?.dataset.auto === 'true');
    const editor = collectEditor(form);
    const fields = editor.fields;
    const steps = editor.workflow.steps;
    const fieldNode = action.element.closest('[data-field-index]');
    const stepNode = action.element.closest('[data-step-index]');
    if (fieldNode) {
      const index = Number(fieldNode.dataset.fieldIndex);
      if (action.name === 'remove-field') {
        fields.splice(index, 1);
        fieldAuto.splice(index, 1);
        fieldManual.splice(index, 1);
      }
      if (action.name === 'move-field-up' && index > 0) {
        [fields[index - 1], fields[index]] = [fields[index], fields[index - 1]];
        [fieldAuto[index - 1], fieldAuto[index]] = [fieldAuto[index], fieldAuto[index - 1]];
        [fieldManual[index - 1], fieldManual[index]] = [fieldManual[index], fieldManual[index - 1]];
      }
      if (action.name === 'move-field-down' && index < fields.length - 1) {
        [fields[index], fields[index + 1]] = [fields[index + 1], fields[index]];
        [fieldAuto[index], fieldAuto[index + 1]] = [fieldAuto[index + 1], fieldAuto[index]];
        [fieldManual[index], fieldManual[index + 1]] = [fieldManual[index + 1], fieldManual[index]];
      }
    }
    if (stepNode) {
      const index = Number(stepNode.dataset.stepIndex);
      if (action.name === 'remove-step') { steps.splice(index, 1); stepAuto.splice(index, 1); }
      if (action.name === 'move-step-up' && index > 0) {
        [steps[index - 1], steps[index]] = [steps[index], steps[index - 1]];
        [stepAuto[index - 1], stepAuto[index]] = [stepAuto[index], stepAuto[index - 1]];
      }
      if (action.name === 'move-step-down' && index < steps.length - 1) {
        [steps[index], steps[index + 1]] = [steps[index + 1], steps[index]];
        [stepAuto[index], stepAuto[index + 1]] = [stepAuto[index + 1], stepAuto[index]];
      }
    }
    if (action.name === 'add-field') {
      const taken = new Set(fields.map((entry) => entry.key));
      let number = fields.length + 1;
      let key = `field${number}`;
      while (taken.has(key)) { number += 1; key = `field${number}`; }
      fields.push({ key, label: tr('項目 {index}', { index: number }), type: 'text', required: false, maxLength: 200 });
      fieldAuto.push(true);
      fieldManual.push(false);
    }
    if (action.name === 'add-step') {
      const taken = new Set(steps.map((entry) => entry.key));
      let number = steps.length + 1;
      let key = `step-${number}`;
      while (taken.has(key)) { number += 1; key = `step-${number}`; }
      const users = Array.isArray(options?.users) ? options.users : [];
      steps.push({ key, title: tr('承認段階 {index}', { index: number }), kind: 'fixed', approver_id: users.find((user) => user.staff)?.id });
      stepAuto.push(true);
    }
    const fieldContainer = form.querySelector('[data-designer-fields]');
    const stepContainer = form.querySelector('[data-designer-steps]');
    fieldContainer.innerHTML = fields.map((entry, i) => fieldEditor(entry, i, fields, {
      keyAuto: Boolean(fieldAuto[i]), keyManual: Boolean(fieldManual[i]),
    })).join('');
    stepContainer.innerHTML = steps.map((entry, i) => stepEditor(entry, i, { ...(options ?? {}), keyAuto: Boolean(stepAuto[i]) })).join('');
    renderPreviewFields();
    updateUnsavedChip();
  }

  function mutateTasks(name, element) {
    if (!isCurrent() || tasksSaving) return;
    if (name === 'reload-tasks') {
      tasksBaseline = null;
      tasksData = null;
      void loadTasks({ force: true });
      return;
    }
    const form = detailEl.querySelector('[data-designer-form="tasks"]');
    if (!form) return;
    if (name === 'add-task') {
      const template = form.querySelector('[data-designer-task-template]');
      const container = form.querySelector('[data-designer-task-rows]');
      if (!template || !container) return;
      const existing = [...container.querySelectorAll('[data-task-row] [data-name="key"]')]
        .map((input) => input.value.trim()).filter(Boolean);
      const row = template.content.firstElementChild?.cloneNode(true);
      if (!row) return;
      const keyInput = row.querySelector('[data-name="key"]');
      if (keyInput) {
        keyInput.value = autoTaskKey('', existing, 'task');
        keyInput.dataset.auto = 'true';
      }
      container.append(row);
      const rows = [...container.querySelectorAll('[data-task-row]')];
      rows.forEach((entry, index) => {
        const number = entry.querySelector('[data-task-number]');
        if (number) number.textContent = String(index + 1);
      });
      row.querySelector('[data-name="title"]')?.focus();
      updateUnsavedChip();
      return;
    }
    if (name === 'remove-task') {
      element.closest('[data-task-row]')?.remove();
      const rows = [...form.querySelectorAll('[data-designer-task-rows] [data-task-row]')];
      rows.forEach((entry, index) => {
        const number = entry.querySelector('[data-task-number]');
        if (number) number.textContent = String(index + 1);
      });
      updateUnsavedChip();
      return;
    }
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
      createdDraftPending = null;
      activeTab = 'basics';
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
    const tabTarget = event.target.closest('[data-designer-tab]');
    if (tabTarget && detailEl.contains(tabTarget)) {
      event.preventDefault();
      activateTab(tabTarget.dataset.designerTab);
      return;
    }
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
    if (['add-task', 'remove-task', 'reload-tasks'].includes(name)) {
      return mutateTasks(name, target);
    }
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
    } else if (form.dataset.designerForm === 'tasks') {
      try {
        tasksError('');
        await saveTasks();
      } catch (failure) {
        if (!isCurrent()) return;
        tasksError(failureText(failure));
      }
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
    const target = event.target;
    if (!target?.matches) return;
    if (!target.closest('[data-designer-form="editor"], [data-designer-form="tasks"]')) return;
    if (target.matches('[data-prop="item_id"]')) target.dataset.auto = 'false';
    if (target.matches('[data-designer-form="editor"] [data-prop="key"]')
      && target.closest('[data-field-index], [data-step-index]')) {
      target.dataset.auto = 'false';
      target.dataset.manualKey = 'true';
    }
    if (target.matches('[data-designer-form="tasks"] [data-name="key"]')) target.dataset.auto = 'false';
    const step = target.closest('[data-step-index]');
    if (step && target.matches('[data-prop="title"]')) {
      const keyInput = step.querySelector('[data-prop="key"]');
      if (keyInput?.dataset.auto === 'true') {
        const others = [...step.parentElement.querySelectorAll('[data-step-index]')]
          .filter((node) => node !== step)
          .map((node) => node.querySelector('[data-prop="key"]')?.value.trim() ?? '')
          .filter(Boolean);
        const generated = autoStepKey(target.value, others);
        if (generated) keyInput.value = generated;
      }
    }
    const field = target.closest('[data-field-index]');
    if (field && target.matches('[data-prop="label"]')) {
      const keyInput = field.querySelector('[data-prop="key"]');
      if (keyInput?.dataset.auto === 'true') {
        const others = [...field.parentElement.querySelectorAll('[data-field-index]')]
          .filter((node) => node !== field)
          .map((node) => node.querySelector('[data-prop="key"]')?.value.trim() ?? '')
          .filter(Boolean);
        const generated = autoFieldKey(target.value, others);
        if (generated) {
          keyInput.value = generated;
          keyInput.dataset.auto = 'true';
          keyInput.dataset.manualKey = 'false';
        }
      }
    }
    if (target.matches('[data-designer-panel="basics"] [data-prop="title"]')) {
      const form = target.closest('[data-designer-form="editor"]');
      const idInput = form?.querySelector('[data-prop="item_id"]');
      if (idInput && !idInput.readOnly && idInput.dataset.auto !== 'false') {
        idInput.value = autoItemId(target.value, items.map((entry) => entry.item_id));
        idInput.dataset.auto = 'true';
      }
    }
    const taskRow = target.closest('[data-designer-form="tasks"] [data-task-row]');
    if (taskRow && target.matches('[data-name="title"]')) {
      const keyInput = taskRow.querySelector('[data-name="key"]');
      if (keyInput && (keyInput.dataset.auto === 'true' || !keyInput.value.trim())) {
        const others = [...taskRow.parentElement.querySelectorAll('[data-task-row] [data-name="key"]')]
          .filter((node) => node !== keyInput)
          .map((node) => node.value.trim())
          .filter(Boolean);
        const generated = autoTaskKey(target.value, others, keyInput.value.trim() || 'task');
        if (generated) {
          keyInput.value = generated;
          keyInput.dataset.auto = 'true';
        }
      }
    }
    if (event.type === 'change' && target.matches('[data-step-index] [data-prop="kind"]')) {
      syncStepKind(target.closest('[data-step-index]'));
    }
    if (event.type === 'change' && target.matches('[data-designer-form="editor"] [data-field-index] [data-prop="type"]')) {
      rerenderFieldCard(target.closest('[data-field-index]'));
      return;
    }
    if (target.closest('[data-designer-fields]')) renderPreviewFields();
    updateUnsavedChip();
  };
  detailEl.addEventListener('input', markEditorChanged, { signal });
  detailEl.addEventListener('change', markEditorChanged, { signal });

  detailEl.addEventListener('keydown', (event) => {
    if (!isCurrent()) return;
    const tab = event.target.closest?.('[data-designer-tab]');
    if (!tab || !detailEl.contains(tab)) return;
    const tabs = [...detailEl.querySelectorAll('[data-designer-tab]')];
    const index = tabs.indexOf(tab);
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    event.preventDefault();
    activateTab(tabs[next].dataset.designerTab, { focus: true });
  }, { signal });

  document.addEventListener('keydown', (event) => {
    if (!isCurrent() || detailEl.hidden || document.querySelector('dialog[open]')) return;
    if (event.isComposing || document.querySelector(':popover-open')) return;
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

  window.addEventListener('keydown', (event) => {
    if (!isCurrent() || event.key !== 'Escape' || !canvasSession) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    requestCloseCanvas();
  }, { signal, capture: true });

  window.addEventListener('beforeunload', (event) => {
    if (!isCurrent()) return;
    if (detailEl.hidden && !canvasSession) return;
    if (!editorDirty() && !tasksDirty() && !canvasHasUnsavedChanges()) return;
    event.preventDefault();
    event.returnValue = true;
  }, { signal });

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
      clearDraftBusyState();
      resetTasksSession();
      activeTab = 'basics';
      detailEl.hidden = true;
      shellEl.classList.remove('reading');
      current = null;
      baseline = null;
      createdDraftPending = null;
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
