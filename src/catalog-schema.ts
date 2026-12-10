import { field, HttpError, invalid } from './http.js';

type BaseField = { key: string; label: string; required: boolean; approvalOnly?: boolean };
export type FormField = BaseField & (
  { type: 'text' | 'textarea'; max: number } |
  { type: 'select'; options: string[] } |
  { type: 'date' }
);

function isFormField(value: unknown): value is FormField {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  const { key, label, type, required, approvalOnly, max, options } = entry;
  if (typeof key !== 'string' || !/^[a-z][a-zA-Z0-9]{0,39}$/.test(key) ||
      ['constructor','prototype'].includes(key) || typeof label !== 'string' || !label.trim() ||
      label.length > 80 || typeof required !== 'boolean' ||
      (approvalOnly !== undefined && typeof approvalOnly !== 'boolean')) return false;
  if (Object.keys(entry).some((name) =>
    !['key','label','type','required','approvalOnly'].includes(name) &&
    !(name === 'max' && (type === 'text' || type === 'textarea')) &&
    !(name === 'options' && type === 'select'))) return false;
  if (type === 'text' || type === 'textarea') return typeof max === 'number' && Number.isInteger(max) && max > 0 && max <= 600;
  if (type === 'select') return Array.isArray(options) && options.length > 0 && options.length <= 12 &&
    options.every((option) => typeof option === 'string' && option.trim() === option && option.length > 0 && option.length <= 80) &&
    new Set(options).size === options.length;
  return type === 'date';
}

export function parseCatalogFields(source: string): FormField[] {
  const fields: unknown = source.length <= 8192 ? JSON.parse(source) : null;
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > 10 || !fields.every(isFormField) ||
      new Set(fields.map((entry) => entry.key)).size !== fields.length) {
    throw new HttpError(503, 'CATALOG_SCHEMA_UNAVAILABLE', '申請フォームの定義を利用できません。');
  }
  return fields;
}

export function normalizeCatalogAnswers(input: unknown, fields: FormField[]) {
  if (input === null || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some((key) => !fields.some((entry) => entry.key === key))) {
    return invalid('申請フォームの入力項目を確認してください。');
  }
  const values = input as Record<string, unknown>;
  const result: Record<string, string> = {};
  for (const entry of fields) {
    const raw = Object.hasOwn(values, entry.key) ? values[entry.key] : '';
    const max = entry.type === 'text' || entry.type === 'textarea' ? entry.max : 80;
    const value = field(raw, entry.label, max, entry.required ? 1 : 0);
    if (value) {
      if (entry.type === 'select' && !entry.options.includes(value)) {
        return invalid(`${entry.label}の選択肢を確認してください。`);
      }
      if (entry.type === 'date') {
        const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + 'T00:00:00.000Z') : null;
        if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== value) {
          return invalid(`${entry.label}に有効な日付を入力してください。`);
        }
      }
    }
    result[entry.key] = value;
  }
  return result;
}
