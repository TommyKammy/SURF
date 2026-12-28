import { recallParsedRequestBody, rememberParsedRequestBody } from './access-audit.js';
import { DEFAULT_JSON_BODY_LIMIT } from './input-limits.js';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: Record<string, unknown>) {
    super(message);
  }
}

/** A request named a top-level field outside the fixed input allowlist. */
export class UndefinedInputError extends HttpError {
  constructor() {
    super(400, 'INVALID_INPUT', '入力項目を確認してください。');
  }
}

/**
 * Use invalid() for malformed or missing input. Use deniedTarget() when the
 * input is well formed but names a target the actor may not use or see; both
 * return the same response, while deniedTarget() is recorded for audit.
 */
export function invalid(message: string): never {
  throw new HttpError(400, 'INVALID_INPUT', message);
}

/** A well-formed request was refused because its target is unavailable to the actor. */
export class DeniedTargetError extends HttpError {
  constructor(message: string) {
    super(400, 'INVALID_INPUT', message);
  }
}

export function deniedTarget(message: string): never {
  throw new DeniedTargetError(message);
}

export function missing(): never {
  throw new HttpError(404, 'NOT_FOUND', '対象を表示できません。');
}

export function forbidden(): never {
  throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
}

export function conflict(): never {
  throw new HttpError(409, 'CONFLICT', '内容が更新されたか、操作が競合しました。最新の状態を確認してください。');
}

export async function jsonInput(request: Request, keys: string[], limit = DEFAULT_JSON_BODY_LIMIT) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'UNSUPPORTED_FORMAT', 'JSON 形式で送信してください。');
  }
  let value = recallParsedRequestBody(request);
  if (value === undefined) {
    const reader = request.body?.getReader();
    if (!reader) return invalid('入力がありません。');
    const bytes = new Uint8Array(limit);
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (length + value.length > limit) {
          await reader.cancel().catch(() => {});
          throw new HttpError(413, 'BODY_TOO_LARGE', '入力サイズの上限を超えました。');
        }
        bytes.set(value, length);
        length += value.length;
      }
    } finally {
      reader.releaseLock();
    }
    try {
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
    } catch {
      return invalid('有効な JSON を入力してください。');
    }
    rememberParsedRequestBody(request, value);
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return invalid('入力項目を確認してください。');
  }
  if (Object.keys(value).some((key) => !keys.includes(key))) throw new UndefinedInputError();
  return value as Record<string, unknown>;
}

/** Nested objects follow the same rule as the top level: one undeclared name refuses the whole request. */
export function onlyDeclaredKeys<T extends Record<string, unknown>>(value: T, allowed: readonly string[]): T {
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw new UndefinedInputError();
  return value;
}

export function field(value: unknown, label: string, max: number, min = 1): string {
  if (typeof value !== 'string') return invalid(`${label}を入力してください。`);
  const text = value.trim();
  if (text.length < min || text.length > max || text.includes('\0')) {
    return invalid(`${label}は ${min}〜${max} 文字で入力してください。`);
  }
  return text;
}

export function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  const match = choices.find((item) => item === value);
  if (!match) return invalid('選択項目を確認してください。');
  return match;
}

export function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    return invalid('数値の範囲を確認してください。');
  }
  return value;
}

export function pageNumber(url: URL) {
  return integer(Number(url.searchParams.get('page') ?? 1), 1, Number.MAX_SAFE_INTEGER);
}

export function pageWindow(total: number, size: number, requested: number) {
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(requested, pages);
  return { page, pages, offset: (page - 1) * size };
}

export const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function json(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
  });
}
