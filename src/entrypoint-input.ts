import { rememberParsedRequestBody } from './access-audit.js';
import { isExcludedAuth, type AuditedEntrypoint, type Entrypoint } from './entrypoints.js';
import { HttpError, invalid, UndefinedInputError } from './http.js';
import { entryBodyLimit } from './input-limits.js';

export interface EntrypointInputOptions {
  /** Raw JSON text already read for signature verification (signed webhook). */
  rawBody?: string;
}

/**
 * Reject query parameter names and JSON top-level field names that the entry
 * does not define. A parsed body is remembered so the handler's jsonInput can
 * reuse it without consuming the Request stream twice.
 */
export async function checkEntrypointInput(
  entry: Entrypoint, request: Request, url: URL, options: EntrypointInputOptions = {},
): Promise<Record<string, unknown> | undefined> {
  if (isExcludedAuth(entry.auth)) return undefined;
  const audited = entry as AuditedEntrypoint;
  for (const key of url.searchParams.keys()) {
    if (!audited.query.includes(key)) throw new UndefinedInputError();
  }
  const bodyFields = Array.isArray(audited.body) ? audited.body : [];
  const mediaType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  // The body is the file itself; its type and size are the handler's to check.
  if (audited.body === 'bytes') return undefined;
  let raw = options.rawBody;
  if (raw === undefined) {
    if (request.body === null) {
      if (mediaType === 'application/json' && bodyFields.length === 0) {
        rememberParsedRequestBody(request, {});
      }
      return undefined;
    }
    if (mediaType !== 'application/json') {
      // Some runtimes expose an empty stream for a bodyless POST. Treat it as
      // no body so optional-body handlers keep working, but reject real bytes.
      const reader = request.body.getReader();
      let hasBody = false;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value.length > 0) { hasBody = true; break; }
        }
        if (hasBody) await reader.cancel().catch(() => {});
      } finally {
        reader.releaseLock();
      }
      if (!hasBody) return undefined;
      throw new HttpError(415, 'UNSUPPORTED_FORMAT', 'JSON 形式で送信してください。');
    }
    const limit = entryBodyLimit(audited.method, audited.path);
    const reader = request.body.getReader();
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
      raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    } catch {
      return invalid('有効な JSON を入力してください。');
    }
  }
  if (raw.length === 0) {
    if (bodyFields.length === 0) {
      rememberParsedRequestBody(request, {});
      return undefined;
    }
    return invalid('有効な JSON を入力してください。');
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return invalid('有効な JSON を入力してください。');
  }
  rememberParsedRequestBody(request, value);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return invalid('入力項目を確認してください。');
  }
  if (Object.keys(value).some((key) => !bodyFields.includes(key))) throw new UndefinedInputError();
  return value as Record<string, unknown>;
}
