import {
  planTransition,
  validateStateDefinition,
  type StateDefinition,
  type TransitionDecision,
} from '@draflow/rules/state';
import { categories } from './domain.js';
import {
  choice,
  conflict,
  field,
  forbidden,
  HttpError,
  integer,
  invalid,
  json,
  jsonInput,
  missing,
  uuid,
} from './http.js';
import { commit, committed, rows, statement, type Context } from './store.js';

// ---------------------------------------------------------------------------
// Published/draft definition types
// ---------------------------------------------------------------------------

export type CatalogFieldType = 'text' | 'textarea' | 'select' | 'multiselect' | 'checkbox' | 'date' | 'number';
export type ConditionOperator = 'equals' | 'notEquals' | 'includes' | 'empty' | 'notEmpty';
export type ApprovalStepKind = 'fixed' | 'manager' | 'group';
export type CatalogAnswer = string | string[];

export interface FieldCondition {
  field: string;
  operator: ConditionOperator;
  value?: string;
}

export interface CatalogFormField {
  key: string;
  label: string;
  type: CatalogFieldType;
  required: boolean;
  description?: string;
  approvalOnly?: boolean;
  visibleWhen?: FieldCondition;
  maxLength?: number;
  options?: string[];
  maxSelections?: number;
  min?: number | string;
  max?: number | string;
}

export interface ApprovalStep {
  key: string;
  title: string;
  kind: ApprovalStepKind;
  approver_id?: string;
  group_id?: string;
}

export interface WorkflowCanvasPosition {
  x: number;
  y: number;
}

export interface WorkflowCanvas {
  version: 1;
  positions: Record<string, WorkflowCanvasPosition>;
}

export interface ApprovalWorkflow {
  schema: 'surf.catalog.workflow';
  schemaVersion: 1;
  revision: number;
  template: 'single' | 'multi';
  steps: ApprovalStep[];
  canvas?: WorkflowCanvas;
}

export interface CatalogDefinition {
  title: string;
  summary: string;
  category: typeof categories[number];
  fulfillment_group_id: string;
  fields: CatalogFormField[];
  workflow: ApprovalWorkflow;
}

export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}

export type Validation<T> = { ok: true; value: T; issues: [] } | { ok: false; value?: undefined; issues: ValidationIssue[] };

export interface DirectoryUser {
  id: string;
  name: string;
  role: 'requester' | 'agent' | 'admin';
  active: boolean;
  department: string | null;
  manager_id: string | null;
  manager_name: string | null;
}

export interface DirectoryGroup {
  id: string;
  name: string;
  active: boolean;
  member_ids: string[];
}

export interface Directory {
  users: Map<string, DirectoryUser>;
  groups: Map<string, DirectoryGroup>;
}

export interface ResolvedRouteStep {
  key: string;
  title: string;
  kind: ApprovalStepKind;
  approver_id: string;
  approver_name: string;
  candidates: Array<{ id: string; name: string }>;
}

export interface ResolvedRoute {
  ok: boolean;
  requester: { id: string; name: string };
  steps: ResolvedRouteStep[];
  decision_count: number;
  issues: ValidationIssue[];
}

export interface PublishedCatalog {
  item_id: string;
  revision: number;
  title: string;
  summary: string;
  category: typeof categories[number];
  fulfillment_group_id: string;
  fulfillment_group_name: string | null;
  workflow_revision: number;
  fields: CatalogFormField[];
  workflow: ApprovalWorkflow;
  state_definition: StateDefinition;
  workflow_digest: string;
  content_digest: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string | null;
  restored_from: number | null;
  legacy: boolean;
}

export interface DraftCatalog {
  item_id: string;
  version: number;
  base_revision: number | null;
  title: string;
  summary: string;
  category: typeof categories[number];
  fulfillment_group_id: string;
  fields: CatalogFormField[];
  workflow: ApprovalWorkflow;
  restored_from: number | null;
  updated_by: string;
  updated_by_name: string | null;
  created_at: string;
  updated_at: string;
}

interface RevisionRow {
  item_id: string;
  revision: number;
  title: string;
  summary: string;
  fields_json: string;
  form_json: string | null;
  workflow_json: string | null;
  state_definition_json: string | null;
  workflow_digest: string | null;
  content_digest: string | null;
  ticket_category: string;
  fulfillment_group_id: string;
  fulfillment_group_name: string | null;
  workflow_revision: number;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string | null;
  restored_from: number | null;
  approver_id?: string | null;
}

interface DraftRow {
  item_id: string;
  draft_version: number;
  base_revision: number | null;
  title: string;
  summary: string;
  ticket_category: string;
  fulfillment_group_id: string;
  fields_json: string;
  workflow_json: string;
  restored_from: number | null;
  updated_by: string;
  updated_by_name: string | null;
  created_at: string;
  updated_at: string;
}

const itemIdPattern = /^[a-z][a-z-]{1,39}$/;
const keyPattern = /^[a-z][a-zA-Z0-9]{0,39}$/;
const stepKeyPattern = /^[a-z][a-z0-9-]{0,39}$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const staffRoles = ['agent', 'admin'] as const;

export const catalogDesignerLimits = {
  fields: 20,
  steps: 5,
  title: 120,
  summary: 600,
  fieldLabel: 80,
  options: 50,
  optionLength: 80,
  textLength: 2000,
  description: 300,
  canvasCoordinate: 1_000_000,
} as const;

// ---------------------------------------------------------------------------
// Small value helpers
// ---------------------------------------------------------------------------

function plain(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function own(value: unknown, key: string): unknown {
  return plain(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function issue(issues: ValidationIssue[], path: string, code: string, message: string) {
  issues.push({ path, code, message });
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]) {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function describeIssues(issues: ValidationIssue[]) {
  return issues.slice(0, 3).map((entry) => entry.message).join(' / ') || '設定内容を確認してください。';
}

function invalidCatalog(issues: ValidationIssue[]): never {
  throw new HttpError(400, 'INVALID_CATALOG', describeIssues(issues), { issues });
}

function operationConflict(message: string): never {
  throw new HttpError(409, 'CONFLICT', message);
}

async function operationHash(action: string, input: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([action, input])));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * A retry of a committed logical operation must return its receipt even after
 * the state it changed (draft version, current revision) has moved on. The
 * commit helper still protects the write; this check only recovers the receipt
 * before the handler rejects the now-stale precondition.
 */
async function existingOperation(ctx: Context, action: string, input: unknown) {
  const key = ctx.request.headers.get('idempotency-key');
  if (!key || !uuid.test(key)) return null;
  const row = await statement(ctx, `SELECT operation_id,target_id,request_hash FROM operations
    WHERE actor_id=? AND operation_id=?`, ctx.actor.id, key)
    .first<{ operation_id: string; target_id: string; request_hash: string }>();
  if (!row) return null;
  if (row.request_hash !== await operationHash(action, input)) {
    throw new HttpError(409, 'CONFLICT', '同じ操作IDで異なる内容が送信されました。');
  }
  return { operationId: row.operation_id, targetId: row.target_id, replay: true };
}

function requireAdmin(ctx: Context) {
  if (ctx.actor.role !== 'admin') forbidden();
}

export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Non-finite JSON number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map((entry) => canonicalJson(entry)).join(',') + ']';
  if (plain(value)) {
    return '{' + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  throw new Error('Unsupported JSON value');
}

export async function digestJson(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function isCatalogItemId(value: string) {
  return itemIdPattern.test(value);
}

// ---------------------------------------------------------------------------
// Form definition validation
// ---------------------------------------------------------------------------

const fieldTypes: CatalogFieldType[] = ['text', 'textarea', 'select', 'multiselect', 'checkbox', 'date', 'number'];
const conditionOperators: ConditionOperator[] = ['equals', 'notEquals', 'includes', 'empty', 'notEmpty'];

function validDate(value: string) {
  if (!datePattern.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function referenceConditionValue(
  condition: FieldCondition,
  referenced: CatalogFormField,
  path: string,
  issues: ValidationIssue[],
) {
  if (condition.operator === 'empty' || condition.operator === 'notEmpty') {
    if (condition.value !== undefined) {
      issue(issues, path + '/value', 'unexpected_value', '空判定の条件には値を指定できません。');
    }
    return;
  }
  const value = condition.value;
  if (typeof value !== 'string' || value.length > 200) {
    issue(issues, path + '/value', 'invalid_condition', '表示条件の比較値を確認してください。');
    return;
  }
  if (condition.operator === 'includes' && referenced.type !== 'multiselect') {
    issue(issues, path + '/operator', 'invalid_condition', '「含む」は複数選択の項目だけに指定できます。');
    return;
  }
  if (referenced.type === 'select' || referenced.type === 'multiselect') {
    if (!referenced.options?.includes(value)) {
      issue(issues, path + '/value', 'unknown_option', '表示条件の選択肢が項目の候補にありません。');
    }
  } else if (referenced.type === 'checkbox') {
    if (value !== 'true' && value !== 'false') {
      issue(issues, path + '/value', 'invalid_condition', 'チェック項目の条件は true / false で指定してください。');
    }
  } else if (referenced.type === 'number') {
    const number = Number(value);
    if (!Number.isFinite(number)) {
      issue(issues, path + '/value', 'invalid_condition', '数値項目の条件値が数値ではありません。');
    }
  } else if (referenced.type === 'date') {
    if (!validDate(value)) issue(issues, path + '/value', 'invalid_condition', '日付項目の条件値が日付ではありません。');
  }
}

function normalizeCondition(
  value: unknown,
  path: string,
  earlier: CatalogFormField[],
  issues: ValidationIssue[],
): FieldCondition | undefined {
  if (value === undefined || value === null) return undefined;
  if (!plain(value)) {
    issue(issues, path, 'invalid_type', '表示条件の形式を確認してください。');
    return undefined;
  }
  if (!hasOnlyKeys(value, ['field', 'operator', 'value'])) {
    issue(issues, path, 'unknown_property', '表示条件に未対応の項目があります。');
    return undefined;
  }
  const fieldKey = text(value.field);
  const operator = text(value.operator) as ConditionOperator | undefined;
  if (!fieldKey || !earlier.some((entry) => entry.key === fieldKey)) {
    issue(issues, path + '/field', 'invalid_reference', '表示条件は前の項目だけを参照できます。');
    return undefined;
  }
  if (!operator || !conditionOperators.includes(operator)) {
    issue(issues, path + '/operator', 'invalid_value', '表示条件の演算子を確認してください。');
    return undefined;
  }
  const condition: FieldCondition = { field: fieldKey, operator };
  if (value.value !== undefined) condition.value = String(value.value);
  const referenced = earlier.find((entry) => entry.key === fieldKey)!;
  referenceConditionValue(condition, referenced, path, issues);
  return condition;
}

function normalizeField(
  value: unknown,
  index: number,
  earlier: CatalogFormField[],
  issues: ValidationIssue[],
): CatalogFormField | undefined {
  const path = `/fields/${index}`;
  if (!plain(value)) {
    issue(issues, path, 'invalid_type', 'フォーム項目の形式を確認してください。');
    return undefined;
  }
  const type = text(value.type) as CatalogFieldType | undefined;
  if (!type || !fieldTypes.includes(type)) {
    issue(issues, path + '/type', 'invalid_value', '項目の型を確認してください。');
    return undefined;
  }
  const allowed = ['key', 'label', 'type', 'required', 'description', 'approvalOnly', 'visibleWhen'];
  if (type === 'text' || type === 'textarea') allowed.push('maxLength');
  if (type === 'select' || type === 'multiselect') allowed.push('options');
  if (type === 'multiselect') allowed.push('maxSelections');
  if (type === 'number' || type === 'date') allowed.push('min', 'max');
  if (!hasOnlyKeys(value, allowed)) {
    issue(issues, path, 'unknown_property', 'フォーム項目に未対応の項目があります。');
    return undefined;
  }
  const key = text(value.key);
  if (!key || !keyPattern.test(key) || ['constructor', 'prototype'].includes(key)) {
    issue(issues, path + '/key', 'invalid_key', '項目キーは英字で始まる英数字にしてください。');
    return undefined;
  }
  if (earlier.some((entry) => entry.key === key)) {
    issue(issues, path + '/key', 'duplicate_key', '同じ項目キーが重複しています。');
    return undefined;
  }
  const label = text(value.label)?.trim();
  if (!label || label.length > catalogDesignerLimits.fieldLabel) {
    issue(issues, path + '/label', 'invalid_value', '項目名は1〜80文字で入力してください。');
    return undefined;
  }
  if (typeof value.required !== 'boolean') {
    issue(issues, path + '/required', 'invalid_type', '必須の指定を確認してください。');
    return undefined;
  }
  const entry: CatalogFormField = { key, label, type, required: value.required };
  if (value.description !== undefined && value.description !== null) {
    const description = text(value.description)?.trim();
    if (description === undefined || description.length > catalogDesignerLimits.description) {
      issue(issues, path + '/description', 'invalid_value', '補足は300文字以内で入力してください。');
      return undefined;
    }
    if (description) entry.description = description;
  }
  if (value.approvalOnly !== undefined && value.approvalOnly !== null) {
    if (typeof value.approvalOnly !== 'boolean') {
      issue(issues, path + '/approvalOnly', 'invalid_type', '承認者限定の指定を確認してください。');
      return undefined;
    }
    if (value.approvalOnly) entry.approvalOnly = true;
  }
  const visibleWhen = normalizeCondition(value.visibleWhen, path + '/visibleWhen', earlier, issues);
  if (visibleWhen) entry.visibleWhen = visibleWhen;

  if (type === 'text' || type === 'textarea') {
    const maxLength = value.maxLength;
    if (typeof maxLength !== 'number' || !Number.isInteger(maxLength) ||
        maxLength < 1 || maxLength > catalogDesignerLimits.textLength) {
      issue(issues, path + '/maxLength', 'invalid_value', '文字数の上限は1〜2000で指定してください。');
      return undefined;
    }
    entry.maxLength = maxLength;
  } else if (type === 'select' || type === 'multiselect') {
    const options = value.options;
    if (!Array.isArray(options) || options.length < 1 || options.length > catalogDesignerLimits.options ||
        !options.every((option) => typeof option === 'string' &&
          option.trim() === option && option.length > 0 && option.length <= catalogDesignerLimits.optionLength) ||
        new Set(options).size !== options.length) {
      issue(issues, path + '/options', 'invalid_value', '選択肢は1〜50件の重複しない文字列で指定してください。');
      return undefined;
    }
    entry.options = [...options] as string[];
    if (type === 'multiselect') {
      const maxSelections = value.maxSelections;
      if (maxSelections !== undefined &&
          (typeof maxSelections !== 'number' || !Number.isInteger(maxSelections) ||
            maxSelections < 1 || maxSelections > options.length)) {
        issue(issues, path + '/maxSelections', 'invalid_value', '選択数の上限を確認してください。');
        return undefined;
      }
      if (maxSelections !== undefined) entry.maxSelections = maxSelections;
    }
  } else if (type === 'number') {
    for (const keyName of ['min', 'max'] as const) {
      const raw = value[keyName];
      if (raw === undefined || raw === null || raw === '') continue;
      if (typeof raw !== 'number' || !Number.isFinite(raw) || Math.abs(raw) > 1e12) {
        issue(issues, path + '/' + keyName, 'invalid_value', '数値の範囲を確認してください。');
        return undefined;
      }
      entry[keyName] = raw;
    }
    if (typeof entry.min === 'number' && typeof entry.max === 'number' && entry.min > entry.max) {
      issue(issues, path, 'invalid_range', '数値の最小値が最大値を超えています。');
      return undefined;
    }
  } else if (type === 'date') {
    for (const keyName of ['min', 'max'] as const) {
      const raw = value[keyName];
      if (raw === undefined || raw === null || raw === '') continue;
      if (typeof raw !== 'string' || !validDate(raw)) {
        issue(issues, path + '/' + keyName, 'invalid_value', '日付の範囲を確認してください。');
        return undefined;
      }
      entry[keyName] = raw;
    }
    if (typeof entry.min === 'string' && typeof entry.max === 'string' && entry.min > entry.max) {
      issue(issues, path, 'invalid_range', '日付の最小値が最大値を超えています。');
      return undefined;
    }
  }
  return entry;
}

export function normalizeFormFields(input: unknown, options: { partial?: boolean } = {}): Validation<CatalogFormField[]> {
  const issues: ValidationIssue[] = [];
  if (!Array.isArray(input)) {
    issue(issues, '/fields', 'invalid_type', 'フォーム項目を配列で指定してください。');
    return { ok: false, issues };
  }
  const partial = options.partial === true;
  if (input.length > catalogDesignerLimits.fields || (!partial && input.length < 1)) {
    issue(issues, '/fields', 'invalid_count', `フォーム項目は${partial ? '0' : '1'}〜${catalogDesignerLimits.fields}件で指定してください。`);
    return { ok: false, issues };
  }
  const fields: CatalogFormField[] = [];
  input.forEach((entry, index) => {
    const normalized = normalizeField(entry, index, fields, issues);
    if (normalized) fields.push(normalized);
  });
  return issues.length ? { ok: false, issues } : { ok: true, value: fields, issues: [] };
}

// ---------------------------------------------------------------------------
// Approval workflow validation
// ---------------------------------------------------------------------------

function normalizeStep(value: unknown, index: number, issues: ValidationIssue[]): ApprovalStep | undefined {
  const path = `/workflow/steps/${index}`;
  if (!plain(value)) {
    issue(issues, path, 'invalid_type', '承認段階の形式を確認してください。');
    return undefined;
  }
  if (!hasOnlyKeys(value, ['key', 'title', 'kind', 'approver_id', 'group_id'])) {
    issue(issues, path, 'unknown_property', '承認段階に未対応の項目があります。');
    return undefined;
  }
  const key = text(value.key);
  if (!key || !stepKeyPattern.test(key)) {
    issue(issues, path + '/key', 'invalid_key', '承認段階のキーを確認してください。');
    return undefined;
  }
  const title = text(value.title)?.trim();
  if (!title || title.length > catalogDesignerLimits.fieldLabel) {
    issue(issues, path + '/title', 'invalid_value', '承認段階の名前は1〜80文字で入力してください。');
    return undefined;
  }
  const kind = text(value.kind) as ApprovalStepKind | undefined;
  if (!kind || !['fixed', 'manager', 'group'].includes(kind)) {
    issue(issues, path + '/kind', 'invalid_value', '承認段階の種類を確認してください。');
    return undefined;
  }
  const step: ApprovalStep = { key, title, kind };
  if (kind === 'fixed') {
    const approver = text(value.approver_id);
    if (!approver || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(approver)) {
      issue(issues, path + '/approver_id', 'invalid_value', '指名する承認者を選択してください。');
      return undefined;
    }
    step.approver_id = approver;
    if (value.group_id !== undefined && value.group_id !== null) {
      issue(issues, path + '/group_id', 'unexpected_value', '指名承認にグループは指定できません。');
      return undefined;
    }
  } else if (kind === 'group') {
    const group = text(value.group_id);
    if (!group || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(group)) {
      issue(issues, path + '/group_id', 'invalid_value', '承認グループを選択してください。');
      return undefined;
    }
    step.group_id = group;
    if (value.approver_id !== undefined && value.approver_id !== null) {
      issue(issues, path + '/approver_id', 'unexpected_value', 'グループ承認に個人は指定できません。');
      return undefined;
    }
  } else if ((value.approver_id !== undefined && value.approver_id !== null) ||
      (value.group_id !== undefined && value.group_id !== null)) {
    issue(issues, path, 'unexpected_value', '上長承認に承認者やグループは指定できません。');
    return undefined;
  }
  return step;
}

const canvasAnchors = ['$start', '$end'] as const;

function normalizeCanvas(
  value: unknown,
  steps: ApprovalStep[],
  issues: ValidationIssue[],
): WorkflowCanvas | undefined {
  const path = '/workflow/canvas';
  if (!plain(value)) {
    issue(issues, path, 'invalid_type', 'キャンバスの配置情報をオブジェクトで指定してください。');
    return undefined;
  }
  if (!hasOnlyKeys(value, ['version', 'positions'])) {
    issue(issues, path, 'unknown_property', 'キャンバスの配置情報に未対応の項目があります。');
    return undefined;
  }
  if (value.version !== 1) {
    issue(issues, path + '/version', 'invalid_value', 'キャンバスの配置情報の版を確認してください。');
    return undefined;
  }
  if (!plain(value.positions)) {
    issue(issues, path + '/positions', 'invalid_type', 'キャンバスの位置情報をオブジェクトで指定してください。');
    return undefined;
  }
  // The workflow steps are authoritative. Positions left behind after a step is
  // removed or renamed are editor history, not an invalid list-mode edit.
  const allowed = new Set<string>([...steps.map((step) => step.key), ...canvasAnchors]);
  const positions: Record<string, WorkflowCanvasPosition> = {};
  for (const key of Object.keys(value.positions)) {
    if (!allowed.has(key)) continue;
    const entryPath = `${path}/positions/${key}`;
    const position = value.positions[key];
    if (!plain(position)) {
      issue(issues, entryPath, 'invalid_type', 'キャンバス上の位置をオブジェクトで指定してください。');
      continue;
    }
    if (!hasOnlyKeys(position, ['x', 'y'])) {
      issue(issues, entryPath, 'unknown_property', 'キャンバス上の位置に未対応の項目があります。');
      continue;
    }
    const valid = (coordinate: unknown) =>
      typeof coordinate === 'number' && Number.isFinite(coordinate) &&
      Math.abs(coordinate) <= catalogDesignerLimits.canvasCoordinate;
    if (!valid(position.x)) {
      issue(issues, entryPath + '/x', 'invalid_value', 'キャンバス上のX座標を確認してください。');
    }
    if (!valid(position.y)) {
      issue(issues, entryPath + '/y', 'invalid_value', 'キャンバス上のY座標を確認してください。');
    }
    if (valid(position.x) && valid(position.y)) {
      positions[key] = { x: position.x as number, y: position.y as number };
    }
  }
  return { version: 1, positions };
}

export function normalizeWorkflow(input: unknown, options: { partial?: boolean } = {}): Validation<ApprovalWorkflow> {
  const issues: ValidationIssue[] = [];
  if (!plain(input)) {
    issue(issues, '/workflow', 'invalid_type', '承認経路をオブジェクトで指定してください。');
    return { ok: false, issues };
  }
  if (!hasOnlyKeys(input, ['schema', 'schemaVersion', 'revision', 'template', 'steps', 'canvas'])) {
    issue(issues, '/workflow', 'unknown_property', '承認経路に未対応の項目があります。');
    return { ok: false, issues };
  }
  if (input.schema !== undefined && input.schema !== null && input.schema !== 'surf.catalog.workflow') {
    issue(issues, '/workflow/schema', 'invalid_value', '承認経路のスキーマを確認してください。');
  }
  if (input.schemaVersion !== undefined && input.schemaVersion !== null && input.schemaVersion !== 1) {
    issue(issues, '/workflow/schemaVersion', 'invalid_value', '承認経路のスキーマ版を確認してください。');
  }
  const partial = options.partial === true;
  const revision = input.revision === undefined || input.revision === null ? 0 : input.revision;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    issue(issues, '/workflow/revision', 'invalid_value', '承認経路の版を確認してください。');
  }
  if (!Array.isArray(input.steps)) {
    issue(issues, '/workflow/steps', 'invalid_type', '承認段階を配列で指定してください。');
    return { ok: false, issues };
  }
  if (input.steps.length > catalogDesignerLimits.steps ||
      (!partial && (input.steps.length < 1 || input.steps.length > catalogDesignerLimits.steps))) {
    issue(issues, '/workflow/steps', 'invalid_count', `承認段階は${partial ? '0' : '1'}〜${catalogDesignerLimits.steps}段で指定してください。`);
    return { ok: false, issues };
  }
  const steps: ApprovalStep[] = [];
  input.steps.forEach((entry, index) => {
    const normalized = normalizeStep(entry, index, issues);
    if (!normalized) return;
    if (steps.some((step) => step.key === normalized.key)) {
      issue(issues, `/workflow/steps/${index}/key`, 'duplicate_key', '承認段階のキーが重複しています。');
      return;
    }
    steps.push(normalized);
  });
  if (steps.filter((step) => step.kind === 'manager').length > 1) {
    issue(issues, '/workflow/steps', 'duplicate_approver', '上長承認の段階は1つだけ指定できます。');
  }
  const fixed = steps.filter((step) => step.kind === 'fixed').map((step) => step.approver_id!);
  if (new Set(fixed).size !== fixed.length) {
    issue(issues, '/workflow/steps', 'duplicate_approver', '同じ承認者を複数の段階に指定できません。');
  }
  const template = steps.length === 1 ? 'single' : 'multi';
  if (input.template !== undefined && input.template !== null && input.template !== template && steps.length > 0) {
    issue(issues, '/workflow/template', 'invalid_value', '承認段階と単段・多段の指定が一致しません。');
  }
  const canvas = input.canvas === undefined || input.canvas === null
    ? undefined
    : normalizeCanvas(input.canvas, steps, issues);
  if (issues.length) return { ok: false, issues };
  return {
    ok: true,
    value: {
      schema: 'surf.catalog.workflow',
      schemaVersion: 1,
      revision: revision as number,
      template,
      steps,
      ...(canvas === undefined ? {} : { canvas }),
    },
    issues: [],
  };
}

export function validateCatalogDefinition(input: unknown, options: { partial?: boolean } = {}): Validation<CatalogDefinition> {
  const issues: ValidationIssue[] = [];
  if (!plain(input)) {
    issue(issues, '/', 'invalid_type', 'カタログ定義の形式を確認してください。');
    return { ok: false, issues };
  }
  if (!hasOnlyKeys(input, [
    'title', 'summary', 'category', 'fulfillment_group_id', 'fields', 'workflow', 'restored_from',
  ])) {
    issue(issues, '/', 'unknown_property', 'カタログ定義に未対応の項目があります。');
  }
  const title = text(input.title)?.trim();
  if (!title || title.length > catalogDesignerLimits.title) {
    issue(issues, '/title', 'invalid_value', 'サービス名は1〜120文字で入力してください。');
  }
  const summary = text(input.summary)?.trim();
  if (!summary || summary.length > catalogDesignerLimits.summary) {
    issue(issues, '/summary', 'invalid_value', '説明は1〜600文字で入力してください。');
  }
  const category = text(input.category);
  if (!category || !categories.includes(category as typeof categories[number])) {
    issue(issues, '/category', 'invalid_value', '業務カテゴリを選択してください。');
  }
  const group = text(input.fulfillment_group_id);
  if (!group || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(group)) {
    issue(issues, '/fulfillment_group_id', 'invalid_value', '払い出し先グループを選択してください。');
  }
  const fields = normalizeFormFields(input.fields, options);
  if (!fields.ok) issues.push(...fields.issues);
  const workflow = normalizeWorkflow(input.workflow, options);
  if (!workflow.ok) issues.push(...workflow.issues);
  if (input.restored_from !== undefined && input.restored_from !== null) {
    if (typeof input.restored_from !== 'number' || !Number.isSafeInteger(input.restored_from) || input.restored_from < 1) {
      issue(issues, '/restored_from', 'invalid_value', '復元元の版を確認してください。');
    }
  }
  if (issues.length || !fields.ok || !workflow.ok) return { ok: false, issues };
  return {
    ok: true,
    value: {
      title: title!,
      summary: summary!,
      category: category as typeof categories[number],
      fulfillment_group_id: group!,
      fields: fields.value,
      workflow: workflow.value,
    },
    issues: [],
  };
}

// ---------------------------------------------------------------------------
// Answers, visibility and server-side normalization
// ---------------------------------------------------------------------------

function answerEmpty(answer: CatalogAnswer | undefined) {
  return answer === undefined || (Array.isArray(answer) ? answer.length === 0 : answer === '');
}

function matchesCondition(condition: FieldCondition, answers: Record<string, CatalogAnswer>) {
  const answer = answers[condition.field];
  if (condition.operator === 'empty') return answerEmpty(answer);
  if (condition.operator === 'notEmpty') return !answerEmpty(answer);
  if (condition.operator === 'includes') {
    return Array.isArray(answer) && condition.value !== undefined && answer.includes(condition.value);
  }
  const equal = Array.isArray(answer)
    ? answer.length === 1 && answer[0] === condition.value
    : answer === condition.value;
  return condition.operator === 'equals' ? equal : !equal;
}

export function fieldIsVisible(fieldEntry: CatalogFormField, answers: Record<string, CatalogAnswer>) {
  return !fieldEntry.visibleWhen || matchesCondition(fieldEntry.visibleWhen, answers);
}

function normalizeAnswer(fieldEntry: CatalogFormField, raw: unknown, issues: ValidationIssue[]) {
  const path = `/answers/${fieldEntry.key}`;
  const required = fieldEntry.required;
  if (fieldEntry.type === 'text' || fieldEntry.type === 'textarea') {
    if (raw === undefined || raw === null) {
      if (required) issue(issues, path, 'required', `${fieldEntry.label}を入力してください。`);
      return { ok: true, value: '' };
    }
    if (typeof raw !== 'string') {
      issue(issues, path, 'invalid_type', `${fieldEntry.label}を文字列で入力してください。`);
      return { ok: false };
    }
    const value = raw.trim();
    if (value.length < (required ? 1 : 0) || value.length > fieldEntry.maxLength!) {
      issue(issues, path, 'invalid_length', `${fieldEntry.label}は1〜${fieldEntry.maxLength}文字で入力してください。`);
      return { ok: false };
    }
    return { ok: true, value };
  }
  if (fieldEntry.type === 'select') {
    if (raw === undefined || raw === null || raw === '') {
      if (required) issue(issues, path, 'required', `${fieldEntry.label}を選択してください。`);
      return { ok: true, value: '' };
    }
    if (typeof raw !== 'string' || !fieldEntry.options!.includes(raw)) {
      issue(issues, path, 'unknown_option', `${fieldEntry.label}の選択肢を確認してください。`);
      return { ok: false };
    }
    return { ok: true, value: raw };
  }
  if (fieldEntry.type === 'multiselect') {
    if (raw === undefined || raw === null) {
      if (required) issue(issues, path, 'required', `${fieldEntry.label}を選択してください。`);
      return { ok: true, value: [] as string[] };
    }
    if (!Array.isArray(raw) || !raw.every((entry) => typeof entry === 'string')) {
      issue(issues, path, 'invalid_type', `${fieldEntry.label}の選択内容を確認してください。`);
      return { ok: false };
    }
    const selected = new Set(raw);
    if ([...selected].some((entry) => !fieldEntry.options!.includes(entry))) {
      issue(issues, path, 'unknown_option', `${fieldEntry.label}の選択肢を確認してください。`);
      return { ok: false };
    }
    const value = fieldEntry.options!.filter((entry) => selected.has(entry));
    if (required && value.length === 0) issue(issues, path, 'required', `${fieldEntry.label}を選択してください。`);
    if (fieldEntry.maxSelections !== undefined && value.length > fieldEntry.maxSelections) {
      issue(issues, path, 'too_many', `${fieldEntry.label}は${fieldEntry.maxSelections}件まで選択できます。`);
      return { ok: false };
    }
    return { ok: true, value };
  }
  if (fieldEntry.type === 'checkbox') {
    let value: string;
    if (raw === true || raw === 'true' || raw === '1' || raw === 'on') value = 'true';
    else if (raw === false || raw === 'false' || raw === '0' || raw === 'off' || raw === '' || raw === undefined || raw === null) value = 'false';
    else {
      issue(issues, path, 'invalid_type', `${fieldEntry.label}のチェック状態を確認してください。`);
      return { ok: false };
    }
    if (required && value !== 'true') issue(issues, path, 'required', `${fieldEntry.label}に同意してください。`);
    return { ok: true, value };
  }
  if (fieldEntry.type === 'date') {
    if (raw === undefined || raw === null || raw === '') {
      if (required) issue(issues, path, 'required', `${fieldEntry.label}を入力してください。`);
      return { ok: true, value: '' };
    }
    if (typeof raw !== 'string' || !validDate(raw)) {
      issue(issues, path, 'invalid_date', `${fieldEntry.label}に有効な日付を入力してください。`);
      return { ok: false };
    }
    if ((typeof fieldEntry.min === 'string' && raw < fieldEntry.min) ||
        (typeof fieldEntry.max === 'string' && raw > fieldEntry.max)) {
      issue(issues, path, 'out_of_range', `${fieldEntry.label}の日付が指定範囲外です。`);
      return { ok: false };
    }
    return { ok: true, value: raw };
  }
  if (raw === undefined || raw === null || raw === '') {
    if (required) issue(issues, path, 'required', `${fieldEntry.label}を入力してください。`);
    return { ok: true, value: '' };
  }
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    issue(issues, path, 'invalid_type', `${fieldEntry.label}を数値で入力してください。`);
    return { ok: false };
  }
  const source = String(raw).trim();
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(source)) {
    issue(issues, path, 'invalid_number', `${fieldEntry.label}を数値で入力してください。`);
    return { ok: false };
  }
  const number = Number(source);
  if (!Number.isFinite(number) || Math.abs(number) > 1e12) {
    issue(issues, path, 'invalid_number', `${fieldEntry.label}の数値を確認してください。`);
    return { ok: false };
  }
  if ((typeof fieldEntry.min === 'number' && number < fieldEntry.min) ||
      (typeof fieldEntry.max === 'number' && number > fieldEntry.max)) {
    issue(issues, path, 'out_of_range', `${fieldEntry.label}の数値が指定範囲外です。`);
    return { ok: false };
  }
  return { ok: true, value: String(number) };
}

export function normalizeCatalogSubmission(
  fields: CatalogFormField[],
  input: unknown,
): { ok: boolean; answers: Record<string, CatalogAnswer>; visible: string[]; hidden: string[]; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  const answers: Record<string, CatalogAnswer> = {};
  const visible: string[] = [];
  const hidden: string[] = [];
  if (!plain(input)) {
    issue(issues, '/answers', 'invalid_type', '申請内容の形式を確認してください。');
    return { ok: false, answers, visible, hidden, issues };
  }
  const known = new Set(fields.map((entry) => entry.key));
  for (const key of Object.keys(input)) {
    if (!known.has(key)) issue(issues, `/answers/${key}`, 'unknown_field', '申請フォームにない項目が含まれています。');
  }
  for (const entry of fields) {
    if (!fieldIsVisible(entry, answers)) {
      hidden.push(entry.key);
      continue;
    }
    visible.push(entry.key);
    const raw = Object.hasOwn(input, entry.key) ? input[entry.key] : undefined;
    const normalized = normalizeAnswer(entry, raw, issues);
    if (normalized.ok) answers[entry.key] = normalized.value as CatalogAnswer;
  }
  return { ok: issues.length === 0, answers, visible, hidden, issues };
}

// ---------------------------------------------------------------------------
// Directory and route resolution
// ---------------------------------------------------------------------------

function isStaff(user: DirectoryUser | undefined): user is DirectoryUser {
  return Boolean(user && user.active && (staffRoles as readonly string[]).includes(user.role));
}

export async function loadDirectory(ctx: Context): Promise<Directory> {
  const [userRows, groupRows, memberRows] = await Promise.all([
    rows<{ id: string; name: string; role: DirectoryUser['role']; active: number; department: string | null; manager_id: string | null; manager_name: string | null }>(
      statement(ctx, `SELECT u.id,u.name,u.role,u.active,u.department,u.manager_id,m.name AS manager_name
        FROM users u LEFT JOIN users m ON m.id = u.manager_id JOIN users viewer ON viewer.id = ? AND viewer.active = 1`,
      ctx.actor.id),
    ),
    rows<{ id: string; name: string; active: number }>(
      statement(ctx, `SELECT g.id,g.name,g.active FROM support_groups g
        JOIN users viewer ON viewer.id = ? AND viewer.active = 1`, ctx.actor.id),
    ),
    rows<{ group_id: string; user_id: string }>(
      statement(ctx, `SELECT m.group_id,m.user_id FROM memberships m
        JOIN users viewer ON viewer.id = ? AND viewer.active = 1`, ctx.actor.id),
    ),
  ]);
  const groups = new Map<string, DirectoryGroup>();
  for (const group of groupRows) {
    groups.set(group.id, { id: group.id, name: group.name, active: Number(group.active) === 1, member_ids: [] });
  }
  for (const membership of memberRows) groups.get(membership.group_id)?.member_ids.push(membership.user_id);
  const users = new Map<string, DirectoryUser>();
  for (const user of userRows) {
    users.set(user.id, {
      id: user.id,
      name: user.name,
      role: user.role,
      active: Number(user.active) === 1,
      department: user.department,
      manager_id: user.manager_id,
      manager_name: user.manager_name,
    });
  }
  return { users, groups };
}

function routeIssue(issues: ValidationIssue[], step: ApprovalStep, code: string, message: string) {
  issue(issues, `/workflow/steps/${step.key}`, code, message);
}

export function resolveWorkflowRoute(
  workflow: ApprovalWorkflow,
  requesterId: string,
  directory: Directory,
): ResolvedRoute {
  const issues: ValidationIssue[] = [];
  const requester = directory.users.get(requesterId);
  if (!requester || !requester.active) {
    return {
      ok: false,
      requester: { id: requesterId, name: requester?.name ?? requesterId },
      steps: [],
      decision_count: 0,
      issues: [{ path: '/requester', code: 'inactive', message: '申請者が有効ではありません。' }],
    };
  }
  if (workflow.steps.length === 0) {
    issues.push({ path: '/workflow/steps', code: 'no_steps', message: '承認段階がありません。' });
  }
  const used = new Set<string>([requester.id]);
  const steps: ResolvedRouteStep[] = [];
  for (const step of workflow.steps) {
    let candidates: DirectoryUser[] = [];
    if (step.kind === 'fixed') {
      const candidate = step.approver_id ? directory.users.get(step.approver_id) : undefined;
      if (candidate) candidates = [candidate];
    } else if (step.kind === 'manager') {
      const candidate = requester.manager_id ? directory.users.get(requester.manager_id) : undefined;
      if (!candidate) {
        routeIssue(issues, step, 'manager_missing', '申請者に有効な上長が設定されていません。');
        continue;
      }
      candidates = [candidate];
    } else {
      const group = step.group_id ? directory.groups.get(step.group_id) : undefined;
      if (!group || !group.active) {
        routeIssue(issues, step, 'group_inactive', '承認グループが有効ではありません。');
        continue;
      }
      candidates = group.member_ids
        .map((id) => directory.users.get(id))
        .filter(isStaff)
        .sort((a, b) => a.name.localeCompare(b.name, 'ja') || a.id.localeCompare(b.id));
    }
    const eligible = candidates.filter((candidate) => isStaff(candidate) && !used.has(candidate.id));
    if (eligible.length === 0) {
      const code = step.kind === 'manager' ? 'manager_unavailable' : step.kind === 'group' ? 'group_empty' : 'approver_unavailable';
      routeIssue(issues, step, code, step.kind === 'manager'
        ? '上長が本人・無効・または他の承認段階と重複しています。'
        : step.kind === 'group'
          ? '承認できるグループメンバーがいません。'
          : '指名承認者が本人・無効・または他の承認段階と重複しています。');
      continue;
    }
    const approver = eligible[0];
    used.add(approver.id);
    steps.push({
      key: step.key,
      title: step.title,
      kind: step.kind,
      approver_id: approver.id,
      approver_name: approver.name,
      candidates: eligible.map((candidate) => ({ id: candidate.id, name: candidate.name })),
    });
  }
  return {
    ok: issues.length === 0 && steps.length === workflow.steps.length,
    requester: { id: requester.id, name: requester.name },
    steps,
    decision_count: steps.length,
    issues,
  };
}

export interface RouteCoverage {
  total: number;
  resolved: number;
  unresolved: Array<{ id: string; name: string; reasons: string[] }>;
}

export function routeCoverage(workflow: ApprovalWorkflow, directory: Directory): RouteCoverage {
  const active = [...directory.users.values()].filter((user) => user.active)
    .sort((a, b) => a.name.localeCompare(b.name, 'ja') || a.id.localeCompare(b.id));
  const unresolved: RouteCoverage['unresolved'] = [];
  let resolved = 0;
  for (const user of active) {
    const route = resolveWorkflowRoute(workflow, user.id, directory);
    if (route.ok) resolved += 1;
    else unresolved.push({ id: user.id, name: user.name, reasons: route.issues.map((entry) => entry.message) });
  }
  return { total: active.length, resolved, unresolved };
}

// ---------------------------------------------------------------------------
// Draflow state compilation
// ---------------------------------------------------------------------------

export interface CompiledWorkflow {
  state_definition: StateDefinition;
  workflow_digest: string;
  validation: ReturnType<typeof validateStateDefinition>;
}

export async function compileWorkflowState(
  workflow: ApprovalWorkflow,
  options: { item_id: string; title: string; revision: number },
): Promise<CompiledWorkflow> {
  const stepStates = workflow.steps.map((_, index) => `step-${index}`);
  const transitions: StateDefinition['transitions'] = [];
  workflow.steps.forEach((_, index) => {
    const from = stepStates[index];
    const to = index + 1 < stepStates.length ? stepStates[index + 1] : 'approved';
    transitions.push({ from, event: 'approve', to });
    transitions.push({ from, event: 'return', to: 'returned' });
    transitions.push({ from, event: 'reject', to: 'rejected' });
    transitions.push({ from, event: 'cancel', to: 'cancelled' });
  });
  transitions.push({ from: 'returned', event: 'resubmit', to: stepStates[0] ?? 'approved' });
  transitions.push({ from: 'returned', event: 'cancel', to: 'cancelled' });
  const state_definition: StateDefinition = {
    schema: 'draflow.state',
    schemaVersion: 1,
    id: `surf-catalog-${options.item_id}-${options.revision}`,
    revision: options.revision,
    semanticsVersion: 'flat/1',
    title: `${options.title} の承認`,
    metadata: { item_id: options.item_id, template: workflow.template },
    initial: stepStates[0] ?? 'approved',
    states: [
      ...stepStates.map((id, index) => ({ id, title: workflow.steps[index]?.title ?? id })),
      { id: 'approved', terminal: true },
      { id: 'returned' },
      { id: 'rejected', terminal: true },
      { id: 'cancelled', terminal: true },
    ],
    transitions,
  };
  const workflow_digest = await digestJson(state_definition);
  const validation = validateStateDefinition({ definition: state_definition, contentDigest: workflow_digest, guards: [] });
  return { state_definition, workflow_digest, validation };
}

export function planWorkflowTransition(
  compiled: CompiledWorkflow,
  state: string,
  recordVersion: number,
  event: 'approve' | 'reject' | 'return' | 'resubmit' | 'cancel',
): TransitionDecision {
  return planTransition(
    { definition: compiled.state_definition, contentDigest: compiled.workflow_digest, guards: [] },
    { state, recordVersion },
    { type: event },
    { trace: 'none' },
  );
}

export function simulateApprovalPath(compiled: CompiledWorkflow) {
  let state = compiled.state_definition.initial;
  for (let index = 0; index < compiled.state_definition.transitions.filter((entry) => entry.event === 'approve').length; index += 1) {
    const plan = planWorkflowTransition(compiled, state, index, 'approve');
    if (plan.status !== 'planned') return { ok: false as const, state, plan };
    state = plan.to;
  }
  return { ok: true as const, state, decisions: compiled.state_definition.transitions.filter((entry) => entry.event === 'approve').length };
}

// ---------------------------------------------------------------------------
// Legacy compatibility projection
// ---------------------------------------------------------------------------

interface LegacyField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'select' | 'date';
  required: boolean;
  approvalOnly?: boolean;
  max?: number;
  options?: string[];
}

export function legacyFieldsProjection(fields: CatalogFormField[]): LegacyField[] {
  const projected: LegacyField[] = [];
  for (const entry of fields) {
    if (entry.visibleWhen) continue;
    if (entry.type === 'text' || entry.type === 'textarea') {
      projected.push({
        key: entry.key, label: entry.label, type: entry.type, required: entry.required,
        ...(entry.approvalOnly ? { approvalOnly: true } : {}),
        max: Math.min(entry.maxLength ?? 600, 600),
      });
    } else if (entry.type === 'select') {
      projected.push({
        key: entry.key, label: entry.label, type: 'select', required: entry.required,
        ...(entry.approvalOnly ? { approvalOnly: true } : {}),
        options: [...(entry.options ?? [])],
      });
    } else if (entry.type === 'date') {
      projected.push({
        key: entry.key, label: entry.label, type: 'date', required: entry.required,
        ...(entry.approvalOnly ? { approvalOnly: true } : {}),
      });
    } else if (entry.type === 'number') {
      projected.push({
        key: entry.key, label: entry.label, type: 'text', required: entry.required,
        ...(entry.approvalOnly ? { approvalOnly: true } : {}), max: 40,
      });
    } else if (entry.type === 'checkbox') {
      projected.push({
        key: entry.key, label: entry.label, type: 'text', required: false,
        ...(entry.approvalOnly ? { approvalOnly: true } : {}), max: 5,
      });
    } else {
      projected.push({
        key: entry.key, label: entry.label, type: 'text', required: entry.required,
        ...(entry.approvalOnly ? { approvalOnly: true } : {}), max: 600,
      });
    }
  }
  if (projected.length === 0) {
    return [{ key: 'details', label: '申請内容', type: 'textarea', required: true, max: 600 }];
  }
  return projected.slice(0, 10);
}

function parseJson(source: string, label: string): unknown {
  try {
    return JSON.parse(source);
  } catch {
    throw new HttpError(503, 'CATALOG_SCHEMA_UNAVAILABLE', `${label}を利用できません。`);
  }
}

function legacyWorkflow(row: RevisionRow): ApprovalWorkflow {
  const steps: ApprovalStep[] = [{ key: 'manager', title: '上長', kind: 'manager' }];
  if (row.approver_id) {
    steps.push({ key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: row.approver_id });
  }
  return {
    schema: 'surf.catalog.workflow',
    schemaVersion: 1,
    revision: row.workflow_revision,
    template: steps.length === 1 ? 'single' : 'multi',
    steps,
  };
}

function legacyFieldsToForm(input: unknown): unknown {
  if (!Array.isArray(input)) return input;
  return input.map((entry) => {
    if (!plain(entry)) return entry;
    const { max, ...rest } = entry;
    if ((rest.type === 'text' || rest.type === 'textarea') && typeof max === 'number') {
      return { ...rest, maxLength: max };
    }
    return rest;
  });
}

function parsePublishedFields(row: RevisionRow) {
  if (row.form_json) {
    const parsed = normalizeFormFields(parseJson(row.form_json, 'フォーム定義'), { partial: false });
    if (!parsed.ok) throw new HttpError(503, 'CATALOG_SCHEMA_UNAVAILABLE', '公開フォームの定義を利用できません。');
    return parsed.value;
  }
  const parsed = parseJson(row.fields_json, '旧フォーム定義');
  const normalized = normalizeFormFields(legacyFieldsToForm(parsed), { partial: false });
  if (!normalized.ok) throw new HttpError(503, 'CATALOG_SCHEMA_UNAVAILABLE', '旧フォームの定義を利用できません。');
  return normalized.value;
}

function parsePublishedWorkflow(row: RevisionRow): ApprovalWorkflow {
  if (!row.workflow_json) return legacyWorkflow(row);
  const parsed = normalizeWorkflow(parseJson(row.workflow_json, '承認経路'), { partial: false });
  if (!parsed.ok) throw new HttpError(503, 'CATALOG_SCHEMA_UNAVAILABLE', '公開承認経路を利用できません。');
  return parsed.value;
}

function mapDraftRow(row: DraftRow): DraftCatalog {
  const fields = normalizeFormFields(parseJson(row.fields_json, '下書きフォーム'), { partial: true });
  const workflow = normalizeWorkflow(parseJson(row.workflow_json, '下書き承認経路'), { partial: true });
  if (!fields.ok || !workflow.ok) throw new HttpError(503, 'CATALOG_SCHEMA_UNAVAILABLE', '下書きの定義を利用できません。');
  return {
    item_id: row.item_id,
    version: row.draft_version,
    base_revision: row.base_revision,
    title: row.title,
    summary: row.summary,
    category: row.ticket_category as typeof categories[number],
    fulfillment_group_id: row.fulfillment_group_id,
    fields: fields.value,
    workflow: workflow.value,
    restored_from: row.restored_from,
    updated_by: row.updated_by,
    updated_by_name: row.updated_by_name,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function loadPublished(ctx: Context, itemId: string, revision?: number): Promise<PublishedCatalog> {
  const row = revision === undefined
    ? await statement(ctx, `SELECT v.*,g.name AS fulfillment_group_name,creator.name AS created_by_name,o.approver_id
        FROM catalog_items i JOIN catalog_revisions v ON v.item_id=i.item_id AND v.revision=i.current_revision
        JOIN support_groups g ON g.id=v.fulfillment_group_id LEFT JOIN users creator ON creator.id=v.created_by
        LEFT JOIN catalog_owners o ON o.item_id=i.item_id
        JOIN users viewer ON viewer.id=? AND viewer.active=1 AND viewer.role='admin'
        WHERE i.item_id=?`, ctx.actor.id, itemId).first<RevisionRow>()
    : await statement(ctx, `SELECT v.*,g.name AS fulfillment_group_name,creator.name AS created_by_name,o.approver_id
        FROM catalog_revisions v JOIN support_groups g ON g.id=v.fulfillment_group_id
        LEFT JOIN users creator ON creator.id=v.created_by LEFT JOIN catalog_owners o ON o.item_id=v.item_id
        JOIN users viewer ON viewer.id=? AND viewer.active=1 AND viewer.role='admin'
        WHERE v.item_id=? AND v.revision=?`, ctx.actor.id, itemId, revision).first<RevisionRow>();
  if (!row) return missing();
  const fields = parsePublishedFields(row);
  const workflow = parsePublishedWorkflow(row);
  if (!row.state_definition_json) {
    const compiled = await compileWorkflowState(workflow, { item_id: itemId, title: row.title, revision: row.workflow_revision });
    return {
      item_id: itemId, revision: row.revision, title: row.title, summary: row.summary,
      category: row.ticket_category as typeof categories[number], fulfillment_group_id: row.fulfillment_group_id,
      fulfillment_group_name: row.fulfillment_group_name, workflow_revision: row.workflow_revision,
      fields, workflow, state_definition: compiled.state_definition, workflow_digest: row.workflow_digest ?? compiled.workflow_digest,
      content_digest: row.content_digest, created_by: row.created_by, created_by_name: row.created_by_name,
      created_at: row.created_at, restored_from: row.restored_from, legacy: !row.form_json,
    };
  }
  const state = parseJson(row.state_definition_json, 'State 定義') as StateDefinition;
  const check = validateStateDefinition({ definition: state, contentDigest: row.workflow_digest ?? '', guards: [] });
  if (!check.ok) throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '公開承認経路の State 定義を利用できません。');
  return {
    item_id: itemId, revision: row.revision, title: row.title, summary: row.summary,
    category: row.ticket_category as typeof categories[number], fulfillment_group_id: row.fulfillment_group_id,
    fulfillment_group_name: row.fulfillment_group_name, workflow_revision: row.workflow_revision,
    fields, workflow, state_definition: state, workflow_digest: row.workflow_digest!,
    content_digest: row.content_digest, created_by: row.created_by, created_by_name: row.created_by_name,
    created_at: row.created_at, restored_from: row.restored_from, legacy: !row.form_json,
  };
}

// ---------------------------------------------------------------------------
// Response shapes and diffs
// ---------------------------------------------------------------------------

function publicPublished(published: PublishedCatalog) {
  return {
    revision: published.revision,
    title: published.title,
    summary: published.summary,
    category: published.category,
    fulfillment_group_id: published.fulfillment_group_id,
    fulfillment_group_name: published.fulfillment_group_name,
    workflow_revision: published.workflow_revision,
    fields: published.fields,
    workflow: published.workflow,
    state_definition: published.state_definition,
    workflow_digest: published.workflow_digest,
    content_digest: published.content_digest,
    created_by: published.created_by,
    created_by_name: published.created_by_name,
    created_at: published.created_at,
    restored_from: published.restored_from,
    legacy: published.legacy,
  };
}

function publicDraft(draft: DraftCatalog) {
  return {
    version: draft.version,
    base_revision: draft.base_revision,
    title: draft.title,
    summary: draft.summary,
    category: draft.category,
    fulfillment_group_id: draft.fulfillment_group_id,
    fields: draft.fields,
    workflow: draft.workflow,
    restored_from: draft.restored_from,
    updated_by: draft.updated_by,
    updated_by_name: draft.updated_by_name,
    created_at: draft.created_at,
    updated_at: draft.updated_at,
  };
}

interface DefinitionView {
  title: string;
  summary: string;
  category: string;
  fulfillment_group_id: string;
  fields: CatalogFormField[];
  workflow: ApprovalWorkflow;
}

function definitionOf(published: PublishedCatalog): DefinitionView {
  return {
    title: published.title, summary: published.summary, category: published.category,
    fulfillment_group_id: published.fulfillment_group_id, fields: published.fields, workflow: published.workflow,
  };
}

function draftDefinition(draft: DraftCatalog): DefinitionView {
  return {
    title: draft.title, summary: draft.summary, category: draft.category,
    fulfillment_group_id: draft.fulfillment_group_id, fields: draft.fields, workflow: draft.workflow,
  };
}

export interface DefinitionChange {
  area: 'meta' | 'field' | 'workflow';
  change: 'added' | 'removed' | 'changed';
  key: string;
  label?: string;
  before?: unknown;
  after?: unknown;
}

function fieldComparable(entry: CatalogFormField) {
  return canonicalJson(entry);
}

function stepComparable(entry: ApprovalStep) {
  return canonicalJson(entry);
}

export function diffDefinitions(before: DefinitionView | null, after: DefinitionView): DefinitionChange[] {
  const changes: DefinitionChange[] = [];
  if (!before) {
    if (after.fields.length) changes.push({ area: 'field', change: 'added', key: '*', label: 'フォーム項目', after: after.fields.length });
    if (after.workflow.steps.length) changes.push({ area: 'workflow', change: 'added', key: '*', label: '承認段階', after: after.workflow.steps.length });
    return changes;
  }
  for (const key of ['title', 'summary', 'category', 'fulfillment_group_id'] as const) {
    if (canonicalJson(before[key]) !== canonicalJson(after[key])) {
      changes.push({ area: 'meta', change: 'changed', key, before: before[key], after: after[key] });
    }
  }
  const beforeFields = new Map(before.fields.map((entry) => [entry.key, entry]));
  const afterFields = new Map(after.fields.map((entry) => [entry.key, entry]));
  for (const [key, entry] of beforeFields) {
    const next = afterFields.get(key);
    if (!next) changes.push({ area: 'field', change: 'removed', key, label: entry.label, before: entry });
    else if (fieldComparable(entry) !== fieldComparable(next)) {
      changes.push({ area: 'field', change: 'changed', key, label: next.label, before: entry, after: next });
    }
  }
  for (const [key, entry] of afterFields) {
    if (!beforeFields.has(key)) changes.push({ area: 'field', change: 'added', key, label: entry.label, after: entry });
  }
  const beforeSteps = new Map(before.workflow.steps.map((entry) => [entry.key, entry]));
  const afterSteps = new Map(after.workflow.steps.map((entry) => [entry.key, entry]));
  for (const [key, entry] of beforeSteps) {
    const next = afterSteps.get(key);
    if (!next) changes.push({ area: 'workflow', change: 'removed', key, label: entry.title, before: entry });
    else if (stepComparable(entry) !== stepComparable(next)) {
      changes.push({ area: 'workflow', change: 'changed', key, label: next.title, before: entry, after: next });
    }
  }
  for (const [key, entry] of afterSteps) {
    if (!beforeSteps.has(key)) changes.push({ area: 'workflow', change: 'added', key, label: entry.title, after: entry });
  }
  if (before.workflow.template !== after.workflow.template) {
    changes.push({ area: 'workflow', change: 'changed', key: 'template', before: before.workflow.template, after: after.workflow.template });
  }
  return changes;
}

// ---------------------------------------------------------------------------
// D1 reads
// ---------------------------------------------------------------------------

async function currentRevision(ctx: Context, itemId: string) {
  return statement(ctx, `SELECT i.current_revision FROM catalog_items i JOIN users viewer
    ON viewer.id=? AND viewer.active=1 AND viewer.role='admin' WHERE i.item_id=?`, ctx.actor.id, itemId)
    .first<{ current_revision: number }>();
}

async function draftRow(ctx: Context, itemId: string) {
  return statement(ctx, `SELECT d.*,u.name AS updated_by_name FROM catalog_designer_drafts d
    JOIN users u ON u.id=d.updated_by JOIN users viewer ON viewer.id=? AND viewer.active=1 AND viewer.role='admin'
    WHERE d.item_id=?`, ctx.actor.id, itemId).first<DraftRow>();
}

async function revisionRow(ctx: Context, itemId: string, revision: number) {
  return statement(ctx, `SELECT v.*,g.name AS fulfillment_group_name,creator.name AS created_by_name,o.approver_id
    FROM catalog_revisions v JOIN support_groups g ON g.id=v.fulfillment_group_id
    LEFT JOIN users creator ON creator.id=v.created_by LEFT JOIN catalog_owners o ON o.item_id=v.item_id
    JOIN users viewer ON viewer.id=? AND viewer.active=1 AND viewer.role='admin'
    WHERE v.item_id=? AND v.revision=?`, ctx.actor.id, itemId, revision).first<RevisionRow>();
}

async function listRevisions(ctx: Context, itemId: string) {
  return rows<{ revision: number; title: string; created_at: string | null; created_by_name: string | null; restored_from: number | null; workflow_revision: number }>(
    statement(ctx, `SELECT v.revision,v.title,v.created_at,creator.name AS created_by_name,v.restored_from,v.workflow_revision
      FROM catalog_revisions v LEFT JOIN users creator ON creator.id=v.created_by
      JOIN users viewer ON viewer.id=? AND viewer.active=1 AND viewer.role='admin'
      WHERE v.item_id=? ORDER BY v.revision DESC LIMIT 100`, ctx.actor.id, itemId),
  );
}

async function validateReferences(ctx: Context, definition: CatalogDefinition): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  const directory = await loadDirectory(ctx);
  const group = directory.groups.get(definition.fulfillment_group_id);
  if (!group || !group.active) {
    issue(issues, '/fulfillment_group_id', 'group_inactive', '払い出し先グループが有効ではありません。');
  }
  definition.workflow.steps.forEach((step, index) => {
    if (step.kind === 'fixed') {
      const user = step.approver_id ? directory.users.get(step.approver_id) : undefined;
      if (!isStaff(user)) {
        issue(issues, `/workflow/steps/${index}/approver_id`, 'approver_unavailable', '指名承認者が無効、または承認できるロールではありません。');
      }
    } else if (step.kind === 'group') {
      const approvalGroup = step.group_id ? directory.groups.get(step.group_id) : undefined;
      if (!approvalGroup || !approvalGroup.active) {
        issue(issues, `/workflow/steps/${index}/group_id`, 'group_inactive', '承認グループが有効ではありません。');
      } else if (!approvalGroup.member_ids.some((id) => isStaff(directory.users.get(id)))) {
        issue(issues, `/workflow/steps/${index}/group_id`, 'group_empty', '承認グループに有効な承認者がいません。');
      }
    }
  });
  return issues;
}

function draftContent(body: Record<string, unknown>) {
  return validateCatalogDefinition({
    title: body.title,
    summary: body.summary,
    category: body.category ?? body.ticketCategory ?? body.ticket_category,
    fulfillment_group_id: body.fulfillmentGroupId ?? body.fulfillment_group_id,
    fields: body.fields,
    workflow: body.workflow,
    restored_from: body.restoredFrom ?? body.restored_from,
  }, { partial: true });
}

function requestedRevision(value: unknown) {
  return integer(value, 0, 2_147_483_647);
}

function draftVersionInput(value: unknown) {
  return integer(value, 0, 2_147_483_647);
}

function optionalRouteOwner(workflow: ApprovalWorkflow): string | null {
  const fixed = workflow.steps.filter((step) => step.kind === 'fixed');
  return fixed.length ? fixed[fixed.length - 1]!.approver_id! : null;
}

// ---------------------------------------------------------------------------
// Read handlers
// ---------------------------------------------------------------------------

export async function catalogDesignerList(ctx: Context, url: URL) {
  requireAdmin(ctx);
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 80);
  const pattern = '%' + q.toLowerCase() + '%';
  const published = await rows<{
    item_id: string; revision: number; title: string; summary: string; created_at: string | null;
    draft_version: number | null; draft_updated_at: string | null; draft_updated_by_name: string | null;
  }>(statement(ctx, `SELECT i.item_id,v.revision,v.title,v.summary,v.created_at,
      d.draft_version,d.updated_at AS draft_updated_at,du.name AS draft_updated_by_name
    FROM catalog_items i JOIN catalog_revisions v ON v.item_id=i.item_id AND v.revision=i.current_revision
    LEFT JOIN catalog_designer_drafts d ON d.item_id=i.item_id LEFT JOIN users du ON du.id=d.updated_by
    JOIN users viewer ON viewer.id=? AND viewer.active=1 AND viewer.role='admin'
    WHERE ?='' OR lower(v.title) LIKE ? OR lower(i.item_id) LIKE ?
    ORDER BY v.title,i.item_id LIMIT 101`, ctx.actor.id, q, pattern, pattern));
  const draftsOnly = await rows<{
    item_id: string; draft_version: number; title: string; summary: string; updated_at: string; draft_updated_by_name: string | null;
  }>(statement(ctx, `SELECT d.item_id,d.draft_version,d.title,d.summary,d.updated_at,du.name AS draft_updated_by_name
    FROM catalog_designer_drafts d LEFT JOIN users du ON du.id=d.updated_by
    JOIN users viewer ON viewer.id=? AND viewer.active=1 AND viewer.role='admin'
    WHERE NOT EXISTS (SELECT 1 FROM catalog_items i WHERE i.item_id=d.item_id)
      AND (?='' OR lower(d.title) LIKE ? OR lower(d.item_id) LIKE ?)
    ORDER BY d.title,d.item_id LIMIT 101`, ctx.actor.id, q, pattern, pattern));
  const map = new Map<string, unknown>();
  for (const row of published) {
    map.set(row.item_id, {
      item_id: row.item_id, title: row.title, summary: row.summary, revision: row.revision,
      published_at: row.created_at, draft_version: row.draft_version, draft_updated_at: row.draft_updated_at,
      draft_updated_by_name: row.draft_updated_by_name,
    });
  }
  for (const row of draftsOnly) {
    map.set(row.item_id, {
      item_id: row.item_id, title: row.title, summary: row.summary, revision: null, published_at: null,
      draft_version: row.draft_version, draft_updated_at: row.updated_at, draft_updated_by_name: row.draft_updated_by_name,
    });
  }
  const items = [...map.values()].sort((a, b) => {
    const left = String((a as { title: string }).title);
    const right = String((b as { title: string }).title);
    return left.localeCompare(right, 'ja');
  });
  return json({ items: items.slice(0, 100), truncated: published.length + draftsOnly.length > 100 });
}

export async function catalogDesignerOptions(ctx: Context) {
  requireAdmin(ctx);
  const directory = await loadDirectory(ctx);
  const users = [...directory.users.values()]
    .filter((user) => user.active)
    .sort((a, b) => a.name.localeCompare(b.name, 'ja') || a.id.localeCompare(b.id))
    .map((user) => ({
      id: user.id, name: user.name, role: user.role, department: user.department,
      manager_id: user.manager_id, manager_name: user.manager_name,
      staff: isStaff(user),
    }));
  const groups = [...directory.groups.values()]
    .sort((a, b) => a.name.localeCompare(b.name, 'ja') || a.id.localeCompare(b.id))
    .map((group) => ({
      id: group.id, name: group.name, active: group.active,
      member_count: group.member_ids.length,
      staff_count: group.member_ids.filter((id) => isStaff(directory.users.get(id))).length,
    }));
  return json({
    users,
    groups,
    categories,
    field_types: fieldTypes,
    conditions: conditionOperators,
    limits: catalogDesignerLimits,
  });
}

export async function catalogDesignerRead(ctx: Context, itemId: string) {
  requireAdmin(ctx);
  if (!isCatalogItemId(itemId)) return missing();
  const [current, draft] = await Promise.all([currentRevision(ctx, itemId), draftRow(ctx, itemId)]);
  if (!current && !draft) return missing();
  const published = current ? await loadPublished(ctx, itemId) : null;
  const draftValue = draft ? mapDraftRow(draft) : null;
  const revisions = current ? await listRevisions(ctx, itemId) : [];
  const diff = draftValue ? diffDefinitions(published ? definitionOf(published) : null, draftDefinition(draftValue)) : [];
  const coverage = published ? routeCoverage(published.workflow, await loadDirectory(ctx)) : null;
  return json({
    item: {
      item_id: itemId,
      published: published ? publicPublished(published) : null,
      draft: draftValue ? publicDraft(draftValue) : null,
      revisions,
      diff,
      coverage,
    },
  });
}

export async function catalogDesignerRevisions(ctx: Context, itemId: string) {
  requireAdmin(ctx);
  if (!isCatalogItemId(itemId)) return missing();
  const current = await currentRevision(ctx, itemId);
  if (!current) return missing();
  return json({ revisions: await listRevisions(ctx, itemId) });
}

export async function catalogDesignerRevision(ctx: Context, itemId: string, revision: number) {
  requireAdmin(ctx);
  if (!isCatalogItemId(itemId)) return missing();
  const published = await loadPublished(ctx, itemId, revision);
  return json({ revision: publicPublished(published) });
}

export async function catalogDesignerDiff(ctx: Context, itemId: string, url: URL) {
  requireAdmin(ctx);
  if (!isCatalogItemId(itemId)) return missing();
  const current = await currentRevision(ctx, itemId);
  if (!current) return missing();
  const draft = await draftRow(ctx, itemId);
  const from = url.searchParams.get('from') ?? 'published';
  const to = url.searchParams.get('to') ?? 'draft';
  async function load(side: string) {
    if (side === 'draft') return draft ? draftDefinition(mapDraftRow(draft)) : null;
    if (side === 'published') return definitionOf(await loadPublished(ctx, itemId));
    const revision = Number(side);
    if (!Number.isSafeInteger(revision) || revision < 1) invalid('比較する版を確認してください。');
    return definitionOf(await loadPublished(ctx, itemId, revision));
  }
  const [before, after] = await Promise.all([load(from), load(to)]);
  if (!after) return missing();
  return json({ changes: diffDefinitions(before, after) });
}

// ---------------------------------------------------------------------------
// Draft mutation handlers
// ---------------------------------------------------------------------------

export async function catalogDesignerCreate(ctx: Context) {
  requireAdmin(ctx);
  const body = await jsonInput(ctx.request, [
    'itemId', 'item_id', 'title', 'summary', 'category', 'ticketCategory', 'ticket_category',
    'fulfillmentGroupId', 'fulfillment_group_id', 'fields', 'workflow', 'restoredFrom', 'restored_from',
  ]);
  const itemId = field(body.itemId ?? body.item_id, 'サービスID', 40);
  if (!isCatalogItemId(itemId)) invalid('サービスIDは英小文字とハイフンで2〜40文字にしてください。');
  const content = draftContent(body);
  if (!content.ok) invalidCatalog(content.issues);
  const restoredFrom = body.restoredFrom ?? body.restored_from;
  const restore = restoredFrom === undefined || restoredFrom === null ? null : integer(restoredFrom, 1, 2_147_483_647);
  const input = [itemId, content.value, restore];
  const replay = await existingOperation(ctx, 'catalog.draft.create', input);
  if (replay) return json(replay);
  const references = await validateReferences(ctx, content.value);
  if (references.length) invalidCatalog(references);
  const result = await commit(ctx, {
    action: 'catalog.draft.create', target: itemId,
    input,
    gate: `SELECT 1 FROM users viewer WHERE viewer.id=? AND viewer.active=1 AND viewer.role='admin'
      AND NOT EXISTS (SELECT 1 FROM catalog_items i WHERE i.item_id=?)
      AND NOT EXISTS (SELECT 1 FROM catalog_designer_drafts d WHERE d.item_id=?)`,
    gateArgs: [ctx.actor.id, itemId, itemId],
    detail: `json_object('item',?,'draftVersion',1,'title',?,'fields',?,'steps',?,'restoredFrom',?)`,
    detailArgs: [itemId, content.value.title, content.value.fields.length, content.value.workflow.steps.length, restore],
    write: (event, now) => [statement(ctx, `INSERT INTO catalog_designer_drafts
      (item_id,draft_version,base_revision,title,summary,ticket_category,fulfillment_group_id,fields_json,workflow_json,
       restored_from,updated_by,created_at,updated_at)
      SELECT ?,1,NULL,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
    itemId, content.value.title, content.value.summary, content.value.category, content.value.fulfillment_group_id,
    JSON.stringify(content.value.fields), JSON.stringify(content.value.workflow), restore, ctx.actor.id, now, now, event)],
  });
  return json({
    ...result,
    draft: {
      item_id: itemId, version: 1, base_revision: null, title: content.value.title,
      summary: content.value.summary, category: content.value.category,
      fulfillment_group_id: content.value.fulfillment_group_id, fields: content.value.fields,
      workflow: content.value.workflow, restored_from: restore, updated_by: ctx.actor.id,
      updated_by_name: ctx.actor.name, created_at: null,
    },
  }, result.replay ? 200 : 201);
}

export async function catalogDesignerSaveDraft(ctx: Context, itemId: string) {
  requireAdmin(ctx);
  if (!isCatalogItemId(itemId)) return missing();
  const body = await jsonInput(ctx.request, [
    'version', 'baseRevision', 'base_revision', 'title', 'summary', 'category', 'ticketCategory', 'ticket_category',
    'fulfillmentGroupId', 'fulfillment_group_id', 'fields', 'workflow', 'restoredFrom', 'restored_from',
  ]);
  const version = draftVersionInput(body.version);
  const content = draftContent(body);
  if (!content.ok) invalidCatalog(content.issues);
  const suppliedBase = body.baseRevision ?? body.base_revision;
  const restoredRaw = body.restoredFrom ?? body.restored_from;
  const suppliedRestore = restoredRaw === undefined || restoredRaw === null
    ? null
    : integer(restoredRaw, 1, 2_147_483_647);
  const input = [itemId, version, suppliedBase ?? null, content.value, suppliedRestore];
  const replay = await existingOperation(ctx, 'catalog.draft.update', input);
  if (replay) return json(replay);
  const [current, existing] = await Promise.all([currentRevision(ctx, itemId), draftRow(ctx, itemId)]);
  if (!current && !existing) return missing();
  if (existing && version !== existing.draft_version) operationConflict('下書きが更新されています。最新の内容を読み直してください。');
  if (!existing && (version !== 0 || !current)) operationConflict('下書きが作成されています。最新の内容を読み直してください。');
  const baseRevision = existing ? existing.base_revision : current!.current_revision;
  if (suppliedBase !== undefined && suppliedBase !== null && suppliedBase !== baseRevision) {
    operationConflict('公開版が更新されています。最新の内容を読み直してください。');
  }
  const references = await validateReferences(ctx, content.value);
  if (references.length) invalidCatalog(references);
  const restore = suppliedRestore ?? existing?.restored_from ?? null;
  const nextVersion = (existing?.draft_version ?? 0) + 1;
  const result = await commit(ctx, {
    action: 'catalog.draft.update', target: itemId,
    input,
    gate: `SELECT 1 FROM users viewer WHERE viewer.id=? AND viewer.active=1 AND viewer.role='admin'
      AND (${existing
        ? `EXISTS (SELECT 1 FROM catalog_designer_drafts d WHERE d.item_id=? AND d.draft_version=?)`
        : `NOT EXISTS (SELECT 1 FROM catalog_designer_drafts d WHERE d.item_id=?)
           AND EXISTS (SELECT 1 FROM catalog_items i WHERE i.item_id=? AND i.current_revision=?)`})`,
    gateArgs: existing ? [ctx.actor.id, itemId, version] : [ctx.actor.id, itemId, itemId, baseRevision],
    detail: `json_object('item',?,'fromDraftVersion',?,'draftVersion',?,'baseRevision',?,'title',?,'fields',?,'steps',?,'restoredFrom',?)`,
    detailArgs: [itemId, existing?.draft_version ?? 0, nextVersion, baseRevision, content.value.title,
      content.value.fields.length, content.value.workflow.steps.length, restore],
    write: (event, now) => [existing
      ? statement(ctx, `UPDATE catalog_designer_drafts SET draft_version=?,title=?,summary=?,ticket_category=?,
          fulfillment_group_id=?,fields_json=?,workflow_json=?,restored_from=?,updated_by=?,updated_at=?
          WHERE item_id=? AND draft_version=? AND ${committed}`,
        nextVersion, content.value.title, content.value.summary, content.value.category,
        content.value.fulfillment_group_id, JSON.stringify(content.value.fields), JSON.stringify(content.value.workflow),
        restore, ctx.actor.id, now, itemId, version, event)
      : statement(ctx, `INSERT INTO catalog_designer_drafts
          (item_id,draft_version,base_revision,title,summary,ticket_category,fulfillment_group_id,fields_json,workflow_json,
           restored_from,updated_by,created_at,updated_at)
          SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
        itemId, nextVersion, baseRevision, content.value.title, content.value.summary, content.value.category,
        content.value.fulfillment_group_id, JSON.stringify(content.value.fields), JSON.stringify(content.value.workflow),
        restore, ctx.actor.id, now, now, event)],
  });
  return json({
    ...result,
    draft: {
      item_id: itemId, version: nextVersion, base_revision: baseRevision, title: content.value.title,
      summary: content.value.summary, category: content.value.category,
      fulfillment_group_id: content.value.fulfillment_group_id, fields: content.value.fields,
      workflow: content.value.workflow, restored_from: restore, updated_by: ctx.actor.id,
      updated_by_name: ctx.actor.name, created_at: existing?.created_at ?? null, updated_at: null,
    },
  });
}

export async function catalogDesignerDiscardDraft(ctx: Context, itemId: string) {
  requireAdmin(ctx);
  if (!isCatalogItemId(itemId)) return missing();
  const body = await jsonInput(ctx.request, ['version']);
  const version = integer(body.version, 1, 2_147_483_647);
  const input = [itemId, version];
  const replay = await existingOperation(ctx, 'catalog.draft.delete', input);
  if (replay) return json(replay);
  const existing = await draftRow(ctx, itemId);
  if (!existing) return missing();
  if (existing.draft_version !== version) operationConflict('下書きが更新されています。最新の内容を読み直してください。');
  const result = await commit(ctx, {
    action: 'catalog.draft.delete', target: itemId, input,
    gate: `SELECT 1 FROM users viewer WHERE viewer.id=? AND viewer.active=1 AND viewer.role='admin'
      AND EXISTS (SELECT 1 FROM catalog_designer_drafts d WHERE d.item_id=? AND d.draft_version=?)`,
    gateArgs: [ctx.actor.id, itemId, version],
    detail: `json_object('item',?,'draftVersion',?,'title',?)`, detailArgs: [itemId, version, existing.title],
    write: (event) => [statement(ctx, `DELETE FROM catalog_designer_drafts
      WHERE item_id=? AND draft_version=? AND ${committed}`, itemId, version, event)],
  });
  return json(result);
}

// ---------------------------------------------------------------------------
// Preview / validation
// ---------------------------------------------------------------------------

interface PreviewSource {
  source: 'draft' | 'published';
  definition: DefinitionView;
  raw: CatalogDefinition;
  workflow_revision: number;
  base_revision: number | null;
  draft_version: number | null;
}

async function previewSource(ctx: Context, itemId: string, body: Record<string, unknown>): Promise<PreviewSource> {
  const requested = text(body.source);
  const version = body.version === undefined ? null : integer(body.version, 0, 2_147_483_647);
  if (requested === 'published') {
    const published = await loadPublished(ctx, itemId);
    return {
      source: 'published',
      definition: definitionOf(published),
      raw: {
        title: published.title, summary: published.summary, category: published.category,
        fulfillment_group_id: published.fulfillment_group_id, fields: published.fields, workflow: published.workflow,
      },
      workflow_revision: published.workflow_revision,
      base_revision: published.revision,
      draft_version: null,
    };
  }
  const draft = await draftRow(ctx, itemId);
  if (!draft) {
    if (requested === 'draft') return missing();
    const published = await loadPublished(ctx, itemId);
    return {
      source: 'published',
      definition: definitionOf(published),
      raw: {
        title: published.title, summary: published.summary, category: published.category,
        fulfillment_group_id: published.fulfillment_group_id, fields: published.fields, workflow: published.workflow,
      },
      workflow_revision: published.workflow_revision,
      base_revision: published.revision,
      draft_version: null,
    };
  }
  if (version !== null && version !== draft.draft_version) operationConflict('下書きが更新されています。最新の内容を読み直してください。');
  const mapped = mapDraftRow(draft);
  return {
    source: 'draft',
    definition: draftDefinition(mapped),
    raw: {
      title: mapped.title, summary: mapped.summary, category: mapped.category,
      fulfillment_group_id: mapped.fulfillment_group_id, fields: mapped.fields, workflow: mapped.workflow,
    },
    workflow_revision: (draft.base_revision ?? 0) + 1,
    base_revision: draft.base_revision,
    draft_version: draft.draft_version,
  };
}

function branchDrivers(fields: CatalogFormField[]) {
  const drivers = new Map<string, { key: string; label: string; type: CatalogFieldType; options: string[] }>();
  for (const entry of fields) {
    if (!entry.visibleWhen || drivers.has(entry.visibleWhen.field)) continue;
    const driver = fields.find((candidate) => candidate.key === entry.visibleWhen!.field);
    if (!driver) continue;
    drivers.set(driver.key, {
      key: driver.key,
      label: driver.label,
      type: driver.type,
      options: driver.type === 'checkbox' ? ['true', 'false'] : driver.options ?? [],
    });
  }
  return [...drivers.values()];
}

export async function catalogDesignerPreview(ctx: Context, itemId: string) {
  requireAdmin(ctx);
  if (!isCatalogItemId(itemId)) return missing();
  const body = await jsonInput(ctx.request, ['requesterId', 'requester_id', 'answers', 'source', 'version']);
  const requesterId = field(body.requesterId ?? body.requester_id, '試行する依頼者', 80);
  const source = await previewSource(ctx, itemId, body);
  const strict = validateCatalogDefinition(source.raw, { partial: false });
  const references = strict.ok ? await validateReferences(ctx, strict.value) : [];
  const issues = [...(strict.ok ? [] : strict.issues), ...references];
  const directory = await loadDirectory(ctx);
  const requester = directory.users.get(requesterId);
  if (!requester || !requester.active) return missing();
  if (!strict.ok || references.length) {
    return json({
      source: source.source,
      draft_version: source.draft_version,
      requester: { id: requester.id, name: requester.name },
      definition: source.definition,
      validation: { ok: false, issues },
      visible_fields: [],
      hidden_fields: [],
      answers: {},
      route: null,
      state: null,
      decisions: 0,
      branches: branchDrivers(source.definition.fields),
      side_effects: { requests: 0, tickets: 0, audit: 0 },
    });
  }
  const normalized = normalizeCatalogSubmission(strict.value.fields, body.answers ?? {});
  const route = resolveWorkflowRoute(strict.value.workflow, requesterId, directory);
  const compiled = await compileWorkflowState(strict.value.workflow, {
    item_id: itemId, title: strict.value.title, revision: Math.max(1, source.workflow_revision),
  });
  const path = compiled.validation.ok ? simulateApprovalPath(compiled) : null;
  const allIssues = [...normalized.issues, ...route.issues];
  if (!compiled.validation.ok) {
    allIssues.push({ path: '/workflow', code: 'invalid_state', message: '承認経路の State 定義を検証できません。' });
  }
  if (path && !path.ok) {
    allIssues.push({ path: '/workflow', code: 'unreachable_route', message: '承認経路を最後まで到達できません。' });
  }
  return json({
    source: source.source,
    draft_version: source.draft_version,
    requester: { id: requester.id, name: requester.name },
    definition: source.definition,
    validation: { ok: allIssues.length === 0, issues: allIssues },
    visible_fields: strict.value.fields.filter((entry) => fieldIsVisible(entry, normalized.answers)),
    hidden_fields: normalized.hidden,
    answers: normalized.answers,
    route: {
      ok: route.ok,
      steps: route.steps,
      decision_count: route.decision_count,
      issues: route.issues,
    },
    state: compiled.validation.ok ? {
      initial: compiled.state_definition.initial,
      final_after_approvals: path?.ok ? path.state : null,
      digest: compiled.workflow_digest,
      definition: compiled.state_definition,
    } : null,
    decisions: path?.ok ? path.decisions : 0,
    branches: branchDrivers(strict.value.fields),
    side_effects: { requests: 0, tickets: 0, audit: 0 },
  });
}

export async function catalogDesignerValidate(ctx: Context, itemId: string) {
  requireAdmin(ctx);
  if (!isCatalogItemId(itemId)) return missing();
  const body = await jsonInput(ctx.request, ['source', 'version']);
  const source = await previewSource(ctx, itemId, body);
  const strict = validateCatalogDefinition(source.raw, { partial: false });
  const references = strict.ok ? await validateReferences(ctx, strict.value) : [];
  const issues = [...(strict.ok ? [] : strict.issues), ...references];
  const directory = await loadDirectory(ctx);
  const coverage = strict.ok ? routeCoverage(strict.value.workflow, directory) : null;
  if (coverage && coverage.total > 0 && coverage.resolved === 0) {
    issues.push({ path: '/workflow', code: 'no_route', message: '有効な利用者の誰も承認経路を解決できません。' });
  }
  return json({
    source: source.source,
    draft_version: source.draft_version,
    definition: source.definition,
    validation: { ok: issues.length === 0, issues },
    coverage,
  });
}

// ---------------------------------------------------------------------------
// Publication
// ---------------------------------------------------------------------------

interface PublishInput {
  itemId: string;
  content: CatalogDefinition;
  draftVersion: number;
  baseRevision: number;
  revision: number;
  workflowRevision: number;
  restoredFrom: number | null;
  compiled: CompiledWorkflow;
  contentDigest: string;
}

function publishWrites(ctx: Context, event: string, now: string, input: PublishInput) {
  const legacy = legacyFieldsProjection(input.content.fields);
  const owner = optionalRouteOwner(input.content.workflow);
  const statements = [
    statement(ctx, `INSERT INTO catalog_revisions
      (item_id,revision,title,summary,fields_json,ticket_category,fulfillment_group_id,workflow_revision,
       form_json,workflow_json,state_definition_json,workflow_digest,content_digest,created_by,created_at,restored_from)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
    input.itemId, input.revision, input.content.title, input.content.summary, JSON.stringify(legacy),
    input.content.category, input.content.fulfillment_group_id, input.workflowRevision,
    JSON.stringify(input.content.fields), JSON.stringify({ ...input.content.workflow, revision: input.workflowRevision }),
    JSON.stringify(input.compiled.state_definition), input.compiled.workflow_digest, input.contentDigest,
    ctx.actor.id, now, input.restoredFrom, event),
    statement(ctx, `INSERT INTO catalog_items(item_id,current_revision)
      SELECT ?,? WHERE ${committed} AND NOT EXISTS (SELECT 1 FROM catalog_items WHERE item_id=?)`,
    input.itemId, input.revision, event, input.itemId),
    statement(ctx, `UPDATE catalog_items SET current_revision=? WHERE item_id=? AND current_revision=? AND ${committed}`,
      input.revision, input.itemId, input.baseRevision, event),
  ];
  if (owner) {
    statements.push(statement(ctx, `INSERT INTO catalog_owners(item_id,approver_id)
      SELECT ?,? WHERE ${committed} AND EXISTS (SELECT 1 FROM catalog_items WHERE item_id=?)
      ON CONFLICT(item_id) DO UPDATE SET approver_id=excluded.approver_id`,
    input.itemId, owner, event, input.itemId));
  } else {
    statements.push(statement(ctx, `DELETE FROM catalog_owners WHERE item_id=? AND ${committed}`, input.itemId, event));
  }
  statements.push(statement(ctx, `DELETE FROM catalog_designer_drafts WHERE item_id=? AND draft_version=? AND ${committed}`,
    input.itemId, input.draftVersion, event));
  return statements;
}

export async function catalogDesignerPublish(ctx: Context, itemId: string) {
  requireAdmin(ctx);
  if (!isCatalogItemId(itemId)) return missing();
  const body = await jsonInput(ctx.request, ['draftVersion', 'draft_version', 'expectedRevision', 'expected_revision']);
  const draftVersion = integer(body.draftVersion ?? body.draft_version, 1, 2_147_483_647);
  const expectedRevision = integer(body.expectedRevision ?? body.expected_revision, 0, 2_147_483_647);
  const input = [itemId, draftVersion, expectedRevision];
  const replay = await existingOperation(ctx, 'catalog.publish', input);
  if (replay) return json(replay);
  const [current, draft] = await Promise.all([currentRevision(ctx, itemId), draftRow(ctx, itemId)]);
  if (!draft) {
    if (current) operationConflict('下書きがありません。公開版が更新されたか、下書きが破棄されています。');
    return missing();
  }
  if (draft.draft_version !== draftVersion) operationConflict('下書きが更新されています。最新の内容を読み直してください。');
  const currentRevisionValue = current?.current_revision ?? 0;
  if (currentRevisionValue !== expectedRevision) operationConflict('公開版が更新されています。最新の内容を読み直してください。');
  if ((draft.base_revision ?? 0) !== expectedRevision) operationConflict('下書きの基準版が公開版と一致しません。');
  const draftValue = mapDraftRow(draft);
  const content = validateCatalogDefinition(draftDefinition(draftValue), { partial: false });
  if (!content.ok) invalidCatalog(content.issues);
  const references = await validateReferences(ctx, content.value);
  if (references.length) invalidCatalog(references);
  const directory = await loadDirectory(ctx);
  const coverage = routeCoverage(content.value.workflow, directory);
  if (coverage.total > 0 && coverage.resolved === 0) {
    invalidCatalog([{ path: '/workflow', code: 'no_route', message: '有効な利用者の誰も承認経路を解決できません。' }]);
  }
  const revision = expectedRevision + 1;
  const workflowRevision = revision + 1;
  const compiled = await compileWorkflowState(content.value.workflow, {
    item_id: itemId, title: content.value.title, revision: workflowRevision,
  });
  if (!compiled.validation.ok) {
    invalidCatalog([{ path: '/workflow', code: 'invalid_state', message: '承認経路の State 定義を検証できません。' }]);
  }
  const contentDigest = await digestJson({
    title: content.value.title, summary: content.value.summary, category: content.value.category,
    fulfillment_group_id: content.value.fulfillment_group_id, fields: content.value.fields, workflow: content.value.workflow,
  });
  const restoredFrom = draft.restored_from;
  const result = await commit(ctx, {
    action: 'catalog.publish', target: itemId,
    input,
    gate: `SELECT 1 FROM users viewer WHERE viewer.id=? AND viewer.active=1 AND viewer.role='admin'
      AND EXISTS (SELECT 1 FROM catalog_designer_drafts d WHERE d.item_id=? AND d.draft_version=?
        AND ((d.base_revision IS NULL AND ?=0) OR d.base_revision=?))
      AND EXISTS (SELECT 1 FROM support_groups g WHERE g.id=? AND g.active=1)
      AND ((${expectedRevision}=0 AND NOT EXISTS (SELECT 1 FROM catalog_items i WHERE i.item_id=?))
        OR (${expectedRevision}>0 AND EXISTS (SELECT 1 FROM catalog_items i WHERE i.item_id=? AND i.current_revision=?)))`,
    gateArgs: [ctx.actor.id, itemId, draftVersion, expectedRevision, expectedRevision,
      content.value.fulfillment_group_id, itemId, itemId, expectedRevision],
    detail: `json_object('item',?,'fromRevision',?,'revision',?,'workflowRevision',?,'workflowDigest',?,
      'contentDigest',?,'draftVersion',?,'restoredFrom',?,'fields',?,'steps',?,'coverageResolved',?,'coverageTotal',?)`,
    detailArgs: [itemId, expectedRevision, revision, workflowRevision, compiled.workflow_digest, contentDigest,
      draftVersion, restoredFrom, content.value.fields.length, content.value.workflow.steps.length,
      coverage.resolved, coverage.total],
    write: (event, now) => publishWrites(ctx, event, now, {
      itemId, content: content.value, draftVersion, baseRevision: expectedRevision, revision,
      workflowRevision, restoredFrom, compiled, contentDigest,
    }),
  });
  return json({
    ...result,
    item_id: itemId,
    revision,
    workflow_revision: workflowRevision,
    workflow_digest: compiled.workflow_digest,
    content_digest: contentDigest,
    coverage,
  });
}

export async function catalogDesignerRestore(ctx: Context, itemId: string) {
  requireAdmin(ctx);
  if (!isCatalogItemId(itemId)) return missing();
  const body = await jsonInput(ctx.request, [
    'revision', 'mode', 'expectedRevision', 'expected_revision', 'version', 'draftVersion', 'draft_version',
  ]);
  const revision = integer(body.revision, 1, 2_147_483_647);
  const mode = body.mode === undefined ? 'draft' : choice(body.mode, ['draft', 'publish'] as const);
  const suppliedExpected = body.expectedRevision ?? body.expected_revision;
  const suppliedDraftVersion = body.version ?? body.draftVersion ?? body.draft_version;
  const input = [itemId, revision, mode, suppliedExpected ?? null, suppliedDraftVersion ?? null];
  const replay = await existingOperation(ctx, mode === 'publish' ? 'catalog.publish' : 'catalog.restore', input);
  if (replay) return json(replay);
  const source = await loadPublished(ctx, itemId, revision);
  const content = validateCatalogDefinition(definitionOf(source), { partial: false });
  if (!content.ok) invalidCatalog(content.issues);
  const references = await validateReferences(ctx, content.value);
  if (references.length) invalidCatalog(references);
  if (mode === 'draft') {
    const [current, existing] = await Promise.all([currentRevision(ctx, itemId), draftRow(ctx, itemId)]);
    if (!current) return missing();
    const supplied = body.version ?? body.draftVersion ?? body.draft_version;
    const version = supplied === undefined ? null : integer(supplied, 0, 2_147_483_647);
    if (existing && version !== null && version !== existing.draft_version) {
      operationConflict('下書きが更新されています。最新の内容を読み直してください。');
    }
    if (!existing && version !== null && version !== 0) operationConflict('下書きが作成されています。最新の内容を読み直してください。');
    const nextVersion = (existing?.draft_version ?? 0) + 1;
    const result = await commit(ctx, {
      action: 'catalog.restore', target: itemId, input,
      gate: `SELECT 1 FROM users viewer WHERE viewer.id=? AND viewer.active=1 AND viewer.role='admin'
        AND EXISTS (SELECT 1 FROM catalog_items i WHERE i.item_id=? AND i.current_revision=?)
        AND (${existing
          ? `EXISTS (SELECT 1 FROM catalog_designer_drafts d WHERE d.item_id=? AND d.draft_version=?)`
          : `NOT EXISTS (SELECT 1 FROM catalog_designer_drafts d WHERE d.item_id=?)`})`,
      gateArgs: existing
        ? [ctx.actor.id, itemId, current.current_revision, itemId, existing.draft_version]
        : [ctx.actor.id, itemId, current.current_revision, itemId],
      detail: `json_object('item',?,'restoredFrom',?,'mode','draft','draftVersion',?,'baseRevision',?)`,
      detailArgs: [itemId, revision, nextVersion, current.current_revision],
      write: (event, now) => [existing
        ? statement(ctx, `UPDATE catalog_designer_drafts SET draft_version=?,title=?,summary=?,ticket_category=?,
            fulfillment_group_id=?,fields_json=?,workflow_json=?,restored_from=?,updated_by=?,updated_at=?
            WHERE item_id=? AND draft_version=? AND ${committed}`,
          nextVersion, content.value.title, content.value.summary, content.value.category,
          content.value.fulfillment_group_id, JSON.stringify(content.value.fields), JSON.stringify(content.value.workflow),
          revision, ctx.actor.id, now, itemId, existing.draft_version, event)
        : statement(ctx, `INSERT INTO catalog_designer_drafts
            (item_id,draft_version,base_revision,title,summary,ticket_category,fulfillment_group_id,fields_json,workflow_json,
             restored_from,updated_by,created_at,updated_at)
            SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
          itemId, nextVersion, current.current_revision, content.value.title, content.value.summary, content.value.category,
          content.value.fulfillment_group_id, JSON.stringify(content.value.fields), JSON.stringify(content.value.workflow),
          revision, ctx.actor.id, now, now, event)],
    });
    return json({ ...result, item_id: itemId, draft_version: nextVersion, restored_from: revision });
  }

  const expectedRaw = body.expectedRevision ?? body.expected_revision;
  if (expectedRaw === undefined) invalid('復元後の公開には expectedRevision が必要です。');
  const expectedRevision = integer(expectedRaw, 0, 2_147_483_647);
  const current = await currentRevision(ctx, itemId);
  if (!current) return missing();
  if (current.current_revision !== expectedRevision) operationConflict('公開版が更新されています。最新の内容を読み直してください。');
  const directory = await loadDirectory(ctx);
  const coverage = routeCoverage(content.value.workflow, directory);
  if (coverage.total > 0 && coverage.resolved === 0) {
    invalidCatalog([{ path: '/workflow', code: 'no_route', message: '有効な利用者の誰も承認経路を解決できません。' }]);
  }
  const nextRevision = expectedRevision + 1;
  const workflowRevision = nextRevision + 1;
  const compiled = await compileWorkflowState(content.value.workflow, {
    item_id: itemId, title: content.value.title, revision: workflowRevision,
  });
  if (!compiled.validation.ok) {
    invalidCatalog([{ path: '/workflow', code: 'invalid_state', message: '承認経路の State 定義を検証できません。' }]);
  }
  const contentDigest = await digestJson({
    title: content.value.title, summary: content.value.summary, category: content.value.category,
    fulfillment_group_id: content.value.fulfillment_group_id, fields: content.value.fields, workflow: content.value.workflow,
  });
  const result = await commit(ctx, {
    action: 'catalog.publish', target: itemId,
    input,
    gate: `SELECT 1 FROM users viewer WHERE viewer.id=? AND viewer.active=1 AND viewer.role='admin'
      AND EXISTS (SELECT 1 FROM catalog_items i WHERE i.item_id=? AND i.current_revision=?)
      AND EXISTS (SELECT 1 FROM support_groups g WHERE g.id=? AND g.active=1)`,
    gateArgs: [ctx.actor.id, itemId, expectedRevision, content.value.fulfillment_group_id],
    detail: `json_object('item',?,'fromRevision',?,'revision',?,'workflowRevision',?,'workflowDigest',?,
      'contentDigest',?,'restoredFrom',?,'fields',?,'steps',?,'coverageResolved',?,'coverageTotal',?)`,
    detailArgs: [itemId, expectedRevision, nextRevision, workflowRevision, compiled.workflow_digest, contentDigest,
      revision, content.value.fields.length, content.value.workflow.steps.length, coverage.resolved, coverage.total],
    write: (event, now) => publishWrites(ctx, event, now, {
      itemId, content: content.value, draftVersion: 0, baseRevision: expectedRevision, revision: nextRevision,
      workflowRevision, restoredFrom: revision, compiled, contentDigest,
    }),
  });
  return json({
    ...result,
    item_id: itemId,
    revision: nextRevision,
    workflow_revision: workflowRevision,
    workflow_digest: compiled.workflow_digest,
    content_digest: contentDigest,
    restored_from: revision,
    coverage,
  });
}

// ---------------------------------------------------------------------------
// Router entry point
// ---------------------------------------------------------------------------

export async function catalogDesignerRoute(ctx: Context, url: URL): Promise<Response> {
  const rest = url.pathname.replace(/^\/api\/v1\/catalog-designer\/?/, '').split('/').filter(Boolean);
  const { method } = ctx.request;
  if (rest.length === 0) {
    if (method === 'GET') return catalogDesignerList(ctx, url);
    if (method === 'POST') return catalogDesignerCreate(ctx);
    return missing();
  }
  if (rest.length === 1 && rest[0] === 'options' && method === 'GET') return catalogDesignerOptions(ctx);
  const itemId = rest[0]!;
  if (!isCatalogItemId(itemId)) return missing();
  if (rest.length === 1 && method === 'GET') return catalogDesignerRead(ctx, itemId);
  if (rest.length === 2) {
    const action = rest[1];
    if (action === 'draft' && method === 'PUT') return catalogDesignerSaveDraft(ctx, itemId);
    if (action === 'draft' && method === 'DELETE') return catalogDesignerDiscardDraft(ctx, itemId);
    if (action === 'preview' && method === 'POST') return catalogDesignerPreview(ctx, itemId);
    if (action === 'validate' && method === 'POST') return catalogDesignerValidate(ctx, itemId);
    if (action === 'publish' && method === 'POST') return catalogDesignerPublish(ctx, itemId);
    if (action === 'restore' && method === 'POST') return catalogDesignerRestore(ctx, itemId);
    if (action === 'revisions' && method === 'GET') return catalogDesignerRevisions(ctx, itemId);
    if (action === 'diff' && method === 'GET') return catalogDesignerDiff(ctx, itemId, url);
  }
  if (rest.length === 3 && rest[1] === 'revisions' && method === 'GET') {
    const revision = Number(rest[2]);
    if (!Number.isSafeInteger(revision)) return missing();
    return catalogDesignerRevision(ctx, itemId, revision);
  }
  return missing();
}
