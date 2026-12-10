import { HttpError } from './http.js';
import type { Context } from './store.js';

// Page cursors never carry the session value that protects them. The current
// session digest is only HMAC key material, so a token from another session,
// user, authorization version or filter set cannot be made valid by editing
// the visible JSON payload.
const version = 1;
const maxPayloadBytes = 4096;
const maxTokenLength = 8192;
const maxSignatureLength = 64;
const maxFiltersLength = 2048;
const maxCachedKeys = 64;
const encoder = new TextEncoder();
const keys = new Map<string, Promise<CryptoKey>>();

export type CursorFilters = Record<string, unknown>;

function base64Url(bytes: Uint8Array) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(value: string, max: number) {
  if (!new RegExp(`^[A-Za-z0-9_-]{1,${max}}$`).test(value)) return null;
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(base64 + '==='.slice((base64.length + 3) % 4));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

function cursorKey(secret: string) {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new HttpError(500, 'PAGE_CURSOR_KEY_MISSING',
      'ページカーソルの鍵が設定されていません。');
  }
  let key = keys.get(secret);
  if (!key) {
    if (keys.size >= maxCachedKeys) {
      const oldest = keys.keys().next().value;
      if (oldest !== undefined) keys.delete(oldest);
    }
    key = crypto.subtle.importKey('raw',
      encoder.encode(`surf-page-cursor-v1:${secret}`),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    keys.set(secret, key);
  }
  return key;
}

// Filter order is fixed by each encoder/decoder pair, but canonicalizing keeps
// equality independent of property insertion order and rejects non-JSON data.
function canonical(value: unknown): string | null {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : null;
  if (Array.isArray(value)) {
    const parts = value.map(canonical);
    return parts.some((part) => part === null) ? null : `[${parts.join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    const keys = Object.keys(row).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const part = canonical(row[key]);
      if (part === null) return null;
      parts.push(`${JSON.stringify(key)}:${part}`);
    }
    return `{${parts.join(',')}}`;
  }
  return null;
}

function filtersMatch(left: unknown, right: unknown) {
  if (!left || typeof left !== 'object' || Array.isArray(left)) return false;
  const actual = canonical(left);
  const expected = canonical(right);
  return actual !== null && expected !== null &&
    actual.length <= maxFiltersLength && actual === expected;
}

export async function encodePageCursor(ctx: Context, list: string, filters: CursorFilters,
  boundary: Record<string, unknown>) {
  const payload = {
    ...boundary,
    v: version,
    list,
    user: ctx.actor.id,
    authz: ctx.actor.authz_version,
    filters,
  };
  const bytes = encoder.encode(JSON.stringify(payload));
  if (bytes.length > maxPayloadBytes) {
    throw new HttpError(500, 'PAGE_CURSOR_TOO_LARGE', 'ページカーソルを作成できません。');
  }
  const signature = new Uint8Array(await crypto.subtle.sign(
    'HMAC', await cursorKey(ctx.session), bytes));
  return base64Url(bytes) + '.' + base64Url(signature);
}

export async function decodePageCursor<T extends object>(
  ctx: Context, token: string, options: {
    list: string;
    validate: (row: Record<string, unknown>) => boolean;
    filters?: CursorFilters | ((row: T) => CursorFilters | null);
  },
): Promise<T | null> {
  if (typeof token !== 'string' || token.length < 3 || token.length > maxTokenLength) return null;
  const separator = token.indexOf('.');
  if (separator <= 0 || separator !== token.lastIndexOf('.')) return null;
  const payload = fromBase64Url(token.slice(0, separator), maxPayloadBytes);
  const signature = fromBase64Url(token.slice(separator + 1), maxSignatureLength);
  if (!payload || !signature || signature.length !== 32) return null;
  let valid = false;
  try {
    valid = await crypto.subtle.verify('HMAC', await cursorKey(ctx.session),
      signature, payload);
  } catch {
    return null;
  }
  if (!valid) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const row = parsed as Record<string, unknown>;
  if (row.v !== version || row.list !== options.list || row.user !== ctx.actor.id ||
    row.authz !== ctx.actor.authz_version || !options.validate(row)) return null;

  if (options.filters !== undefined) {
    const expected = typeof options.filters === 'function'
      ? options.filters(row as T)
      : options.filters;
    if (expected === null || !filtersMatch(row.filters, expected)) return null;
  }
  return row as T;
}
