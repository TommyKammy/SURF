import { describeAccess, recordRejectedAccess } from './access-audit.js';
import type { Company } from './company.js';
import { json } from './http.js';

export interface CredentialKey {
  digest: string;
  expiresAt: number;
}

export interface CredentialAuthSettings {
  keys: readonly CredentialKey[];
  tokenPattern: RegExp;
  action: string;
  invalidCode: string;
  limitCode: string;
  invalidMessage: string;
  limitMessage: string;
}

export type CredentialAuthResult =
  | { ok: true; expiresAt: number }
  | { ok: false; response: Response };

async function failure(
  db: D1DatabaseSession, correlation: string, request: Request,
  settings: CredentialAuthSettings,
) {
  const access = describeAccess(request.method, new URL(request.url).pathname);
  const result = await recordRejectedAccess({
    db, correlation, actorId: null, action: settings.action, operation: access.operation,
    request, reasonCode: settings.invalidCode, targetId: null, targetTable: null,
    uuidOnly: true, authenticated: false,
    rateLimit: { invalidCode: settings.invalidCode, limitCode: settings.limitCode },
  });
  const limited = result.limited;
  const response = json({
    schemaVersion: 1, correlationId: correlation,
    code: limited ? settings.limitCode : settings.invalidCode,
    message: limited ? settings.limitMessage : settings.invalidMessage,
  }, limited ? 429 : 401);
  if (limited) response.headers.set('retry-after', '60');
  return response;
}

export async function authenticateCredential(
  db: D1DatabaseSession, company: Company, request: Request, correlation: string,
  settings: CredentialAuthSettings,
): Promise<CredentialAuthResult> {
  const reject = async () => ({
    ok: false as const,
    response: await failure(db, correlation, request, settings),
  });
  if (request.headers.has('cookie')) return reject();
  const authorization = request.headers.get('authorization') ?? '';
  const scheme = /^Bearer\s+([\x21-\x7E]+)$/i.exec(authorization);
  const supplied = scheme && settings.tokenPattern.test(scheme[1]!) ? scheme[1]! : '';
  if (!supplied) return reject();
  const hash = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(company.id + ':' + supplied),
  );
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual(a: ArrayBuffer, b: Uint8Array): boolean };
  const now = Date.now();
  let expiresAt: number | null = null;
  for (const key of settings.keys) {
    const expected = Uint8Array.from(key.digest.match(/../g)!, (pair) => parseInt(pair, 16));
    if (subtle.timingSafeEqual(hash, expected) && key.expiresAt > now) expiresAt = key.expiresAt;
  }
  if (expiresAt === null || request.headers.get('x-surf-runner-company') !== company.id) return reject();
  return { ok: true, expiresAt };
}
