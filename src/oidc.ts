import { cookieHeader } from './cookies.js';
import { HttpError, json, missing } from './http.js';
import type { Company, OidcConfig } from './company.js';

const MAX_JSON_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 5000;
const DISCOVERY_TTL_MS = 5 * 60_000;
const JWKS_TTL_MS = 5 * 60_000;
const RETURN_TO = /^#[A-Za-z0-9/_?=&%-]{1,200}$/;

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
}

interface Jwk {
  kid?: unknown;
  kty?: unknown;
  n?: unknown;
  e?: unknown;
  use?: unknown;
  alg?: unknown;
}

interface Transaction {
  nonce: string;
  code_verifier: string;
  redirect_uri: string;
  return_to: string;
}

interface TokenResponse {
  idToken: string;
  accessToken?: string;
}

class UpstreamError extends Error {}

const discoveryCache = new Map<string, { value: Discovery; expiresAt: number }>();
const jwksCache = new Map<string, { keys: Jwk[]; expiresAt: number }>();

function b64url(bytes: Uint8Array) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function bytesFromB64url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) throw new Error('Invalid base64url');
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function encodeBasicCredential(clientId: string, clientSecret: string) {
  const form = (value: string) => new URLSearchParams([['v', value]]).toString().slice(2);
  const bytes = new TextEncoder().encode(`${form(clientId)}:${form(clientSecret)}`);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function randomValue(bytes = 32) {
  const random = new Uint8Array(bytes);
  crypto.getRandomValues(random);
  return b64url(random);
}

async function sha256Bytes(value: string) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
}

async function sha256Hex(value: string) {
  let result = '';
  for (const byte of await sha256Bytes(value)) result += byte.toString(16).padStart(2, '0');
  return result;
}

async function sha256B64url(value: string) {
  return b64url(await sha256Bytes(value));
}

async function readLimitedText(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > limit) throw new UpstreamError('Response too large');
    return text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new UpstreamError('Response too large');
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already cancelled */ }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

async function fetchLimited(url: string, init: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(url, { ...init, redirect: 'error', signal: controller.signal });
    } catch (error) {
      // Some runtimes gate the 'error' redirect mode behind a compatibility
      // flag. Keep the same no-follow guarantee by rejecting 3xx manually.
      if (!(error instanceof TypeError) || !String(error).includes('Invalid redirect')) throw error;
      response = await fetch(url, { ...init, redirect: 'manual', signal: controller.signal });
      if (response.status >= 300 && response.status < 400) throw new UpstreamError('Redirect refused');
    }
    const text = await readLimitedText(response, MAX_JSON_BYTES);
    return { status: response.status, ok: response.ok, text };
  } catch {
    throw new UpstreamError('OIDC upstream unavailable');
  } finally {
    clearTimeout(timer);
  }
}

function endpointUrl(value: unknown, issuer: URL, sameOrigin = true) {
  if (typeof value !== 'string' || value.length > 1000) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.username || url.password || url.hash) return null;
  const local = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && /^\d+$/.test(url.port);
  if (!(url.protocol === 'https:' || local) || (sameOrigin && url.origin !== issuer.origin)) return null;
  return url.toString();
}

function validateDiscovery(value: unknown, issuer: string): Discovery {
  const invalid = () => new HttpError(503, 'OIDC_DISCOVERY_INVALID', '認証プロバイダーの設定が不正です。');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const raw = value as Record<string, unknown>;
  if (raw.issuer !== issuer) throw invalid();
  let issuerUrl: URL;
  try { issuerUrl = new URL(issuer); } catch { throw invalid(); }
  const authorization = endpointUrl(raw.authorization_endpoint, issuerUrl);
  const token = endpointUrl(raw.token_endpoint, issuerUrl);
  const jwks = endpointUrl(raw.jwks_uri, issuerUrl);
  if (!authorization || !token || !jwks) throw invalid();
  let endSession: string | undefined;
  if (raw.end_session_endpoint !== undefined) {
    const endpoint = endpointUrl(raw.end_session_endpoint, issuerUrl);
    if (endpoint) endSession = endpoint;
  }
  return {
    issuer,
    authorization_endpoint: authorization,
    token_endpoint: token,
    jwks_uri: jwks,
    ...(endSession === undefined ? {} : { end_session_endpoint: endSession }),
  };
}

async function getDiscovery(oidc: OidcConfig) {
  const cached = discoveryCache.get(oidc.issuer);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const url = oidc.issuer.replace(/\/$/, '') + '/.well-known/openid-configuration';
  let response;
  try {
    response = await fetchLimited(url, { method: 'GET', headers: { accept: 'application/json' } });
  } catch {
    throw new HttpError(503, 'OIDC_UPSTREAM_UNAVAILABLE', '認証プロバイダーに接続できません。');
  }
  if (!response.ok) throw new HttpError(503, 'OIDC_UPSTREAM_UNAVAILABLE', '認証プロバイダーに接続できません。');
  let parsed: unknown;
  try { parsed = JSON.parse(response.text); } catch {
    throw new HttpError(503, 'OIDC_DISCOVERY_INVALID', '認証プロバイダーの設定が不正です。');
  }
  const discovery = validateDiscovery(parsed, oidc.issuer);
  discoveryCache.set(oidc.issuer, { value: discovery, expiresAt: Date.now() + DISCOVERY_TTL_MS });
  return discovery;
}

async function getJwks(jwksUri: string, force: boolean) {
  if (!force) {
    const cached = jwksCache.get(jwksUri);
    if (cached && cached.expiresAt > Date.now()) return cached.keys;
  }
  jwksCache.delete(jwksUri);
  let response;
  try {
    response = await fetchLimited(jwksUri, { method: 'GET', headers: { accept: 'application/json' } });
  } catch {
    throw new HttpError(503, 'OIDC_UPSTREAM_UNAVAILABLE', '認証プロバイダーの鍵を取得できません。');
  }
  if (!response.ok) throw new HttpError(503, 'OIDC_UPSTREAM_UNAVAILABLE', '認証プロバイダーの鍵を取得できません。');
  let body: unknown;
  try { body = JSON.parse(response.text); } catch {
    throw new HttpError(503, 'OIDC_JWKS_INVALID', '認証プロバイダーの鍵が不正です。');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      !Array.isArray((body as Record<string, unknown>).keys)) {
    throw new HttpError(503, 'OIDC_JWKS_INVALID', '認証プロバイダーの鍵が不正です。');
  }
  const keys = ((body as Record<string, unknown>).keys as unknown[])
    .filter(key => key && typeof key === 'object' && !Array.isArray(key)) as Jwk[];
  jwksCache.set(jwksUri, { keys, expiresAt: Date.now() + JWKS_TTL_MS });
  return keys;
}

function selectJwk(keys: Jwk[], kid: string) {
  return keys.find(key => key.kid === kid && key.kty === 'RSA' &&
    typeof key.n === 'string' && typeof key.e === 'string' &&
    (key.use === undefined || key.use === 'sig') &&
    (key.alg === undefined || key.alg === 'RS256'));
}

async function importJwk(jwk: Jwk) {
  try {
    const key = { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true } as JsonWebKey;
    return await crypto.subtle.importKey('jwk', key,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  } catch {
    return null;
  }
}

function tokenFailure(code: string, message: string) {
  return new HttpError(401, code, message);
}

async function verifyIdToken(oidc: OidcConfig, discovery: Discovery, idToken: string,
  accessToken: string | undefined, nonce: string) {
  const parts = idToken.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1]) {
    throw tokenFailure('OIDC_TOKEN_ERROR', 'ID トークンの形式が不正です。');
  }
  let headerValue: unknown;
  try {
    headerValue = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytesFromB64url(parts[0])));
  } catch {
    throw tokenFailure('OIDC_TOKEN_ERROR', 'ID トークンのヘッダーが不正です。');
  }
  if (!headerValue || typeof headerValue !== 'object' || Array.isArray(headerValue)) {
    throw tokenFailure('OIDC_TOKEN_ERROR', 'ID トークンのヘッダーが不正です。');
  }
  const header = headerValue as Record<string, unknown>;
  if (header.alg !== 'RS256') {
    throw tokenFailure('OIDC_ALG_INVALID', 'ID トークンの署名方式は RS256 のみ許可します。');
  }
  if (typeof header.kid !== 'string' || !header.kid.length) {
    throw tokenFailure('OIDC_KEY_UNKNOWN', 'ID トークンの署名鍵を確認できません。');
  }
  const kid = header.kid;
  let keys = await getJwks(discovery.jwks_uri, false);
  let jwk = selectJwk(keys, kid);
  if (!jwk) {
    keys = await getJwks(discovery.jwks_uri, true);
    jwk = selectJwk(keys, kid);
  }
  if (!jwk) throw tokenFailure('OIDC_KEY_UNKNOWN', 'ID トークンの署名鍵を確認できません。');
  const key = await importJwk(jwk);
  if (!key) throw tokenFailure('OIDC_KEY_UNKNOWN', 'ID トークンの署名鍵を確認できません。');
  let signature: Uint8Array<ArrayBuffer>;
  try { signature = bytesFromB64url(parts[2]); } catch {
    throw tokenFailure('OIDC_SIGNATURE_INVALID', 'ID トークンの署名を検証できません。');
  }
  let valid = false;
  try {
    valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature,
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  } catch {
    valid = false;
  }
  if (!valid) throw tokenFailure('OIDC_SIGNATURE_INVALID', 'ID トークンの署名を検証できません。');
  let payloadValue: unknown;
  try {
    payloadValue = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytesFromB64url(parts[1])));
  } catch {
    throw tokenFailure('OIDC_TOKEN_ERROR', 'ID トークンの内容が不正です。');
  }
  if (!payloadValue || typeof payloadValue !== 'object' || Array.isArray(payloadValue)) {
    throw tokenFailure('OIDC_TOKEN_ERROR', 'ID トークンの内容が不正です。');
  }
  const claims = payloadValue as Record<string, unknown>;
  if (claims.iss !== oidc.issuer) {
    throw tokenFailure('OIDC_ISSUER_MISMATCH', 'ID トークンの発行者が一致しません。');
  }
  const aud = claims.aud;
  let audienceValid = false;
  if (typeof aud === 'string') {
    audienceValid = aud === oidc.clientId;
  } else if (Array.isArray(aud)) {
    audienceValid = aud.every(value => typeof value === 'string') && aud.includes(oidc.clientId);
    if (audienceValid && aud.length > 1) audienceValid = claims.azp === oidc.clientId;
  }
  if (!audienceValid) {
    throw tokenFailure('OIDC_AUDIENCE_MISMATCH', 'ID トークンの対象者が一致しません。');
  }
  const now = Date.now() / 1000;
  const skew = oidc.clockSkewSeconds;
  const exp = claims.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp) || !(now <= exp + skew)) {
    throw tokenFailure('OIDC_TOKEN_EXPIRED', 'ID トークンの有効期限が切れています。');
  }
  if (Object.hasOwn(claims, 'nbf')) {
    const nbf = claims.nbf;
    if (typeof nbf !== 'number' || !Number.isFinite(nbf) || !(nbf - skew <= now)) {
      throw tokenFailure('OIDC_TOKEN_NOT_YET_VALID', 'ID トークンはまだ有効ではありません。');
    }
  }
  if (Object.hasOwn(claims, 'iat')) {
    const iat = claims.iat;
    if (typeof iat !== 'number' || !Number.isFinite(iat) || !(iat - skew <= now)) {
      throw tokenFailure('OIDC_TOKEN_NOT_YET_VALID', 'ID トークンはまだ有効ではありません。');
    }
  }
  if (claims.nonce !== nonce) {
    throw tokenFailure('OIDC_NONCE_MISMATCH', 'ID トークンの nonce が一致しません。');
  }
  if (typeof accessToken === 'string' && claims.at_hash !== undefined) {
    const expected = b64url((await sha256Bytes(accessToken)).slice(0, 16));
    if (typeof claims.at_hash !== 'string' || claims.at_hash !== expected) {
      throw tokenFailure('OIDC_AT_HASH_MISMATCH', 'ID トークンの at_hash が一致しません。');
    }
  }
  if (oidc.requireMfa && !(Array.isArray(claims.amr) && claims.amr.includes('mfa'))) {
    throw tokenFailure('OIDC_MFA_REQUIRED', '多要素認証が必要です。');
  }
  if (oidc.requireVerifiedEmail &&
      !(typeof claims.email === 'string' && claims.email.includes('@') && claims.email_verified === true)) {
    throw tokenFailure('OIDC_EMAIL_UNVERIFIED', '確認済みのメールアドレスが必要です。');
  }
  if (oidc.tenantId !== undefined && claims.tid !== oidc.tenantId) {
    throw tokenFailure('OIDC_TENANT_MISMATCH', 'ID トークンのテナントが一致しません。');
  }
  if (oidc.subjectClaim === 'oid_tid') {
    if (typeof claims.oid !== 'string' || !claims.oid.length ||
        typeof claims.tid !== 'string' || !claims.tid.length) {
      throw tokenFailure('OIDC_SUBJECT_INVALID', 'ID トークンの利用者識別子が不正です。');
    }
    return `${claims.tid}:${claims.oid}`;
  }
  if (typeof claims.sub !== 'string' || !claims.sub.length) {
    throw tokenFailure('OIDC_SUBJECT_INVALID', 'ID トークンの利用者識別子が不正です。');
  }
  return claims.sub;
}

async function exchangeCode(oidc: OidcConfig, discovery: Discovery,
  code: string, verifier: string, redirectUri: string): Promise<TokenResponse> {
  const body = new URLSearchParams();
  body.set('grant_type', 'authorization_code');
  body.set('code', code);
  body.set('redirect_uri', redirectUri);
  body.set('client_id', oidc.clientId);
  body.set('code_verifier', verifier);
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  if (oidc.clientSecret !== undefined) {
    headers.authorization = `Basic ${encodeBasicCredential(oidc.clientId, oidc.clientSecret)}`;
  }
  let response;
  try {
    response = await fetchLimited(discovery.token_endpoint, {
      method: 'POST', headers, body: body.toString(),
    });
  } catch {
    throw new HttpError(503, 'OIDC_UPSTREAM_UNAVAILABLE', '認証プロバイダーに接続できません。');
  }
  if (response.status >= 500) {
    throw new HttpError(503, 'OIDC_UPSTREAM_UNAVAILABLE', '認証プロバイダーに接続できません。');
  }
  if (!response.ok) {
    throw new HttpError(401, 'OIDC_TOKEN_ERROR', '認証トークンを取得できません。');
  }
  let value: unknown;
  try { value = JSON.parse(response.text); } catch {
    throw new HttpError(401, 'OIDC_TOKEN_ERROR', '認証トークンを取得できません。');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(401, 'OIDC_TOKEN_ERROR', '認証トークンを取得できません。');
  }
  const data = value as Record<string, unknown>;
  if (data.error !== undefined || typeof data.id_token !== 'string' || !data.id_token) {
    throw new HttpError(401, 'OIDC_TOKEN_ERROR', '認証トークンを取得できません。');
  }
  return {
    idToken: data.id_token,
    ...(typeof data.access_token === 'string' ? { accessToken: data.access_token } : {}),
  };
}

function readCookie(request: Request, name: string) {
  const header = request.headers.get('cookie');
  if (!header) return '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return '';
}

function oidcJson(value: unknown, status: number) {
  const response = json(value, status);
  response.headers.set('cache-control', 'no-store');
  return response;
}

async function auditFailure(db: D1DatabaseSession, correlation: string,
  actorId: string | null, code: string) {
  try {
    await db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES (?,?, 'oidc.login',?,?)`).bind(correlation, actorId, code, new Date().toISOString()).run();
  } catch {
    // The response must not expose persistence details or fail open.
  }
}

function txCookieName(companyId: string) {
  return `surf_oidc_tx_${companyId}`;
}

function sessionCookieName(companyId: string) {
  return `surf_session_${companyId}`;
}

export function syncCookieName(companyId: string) {
  return `surf_sso_sync_${companyId}`;
}

function txCookie(companyId: string, value: string, maxAge: number) {
  return cookieHeader({
    name: txCookieName(companyId), value, path: '/api/v1/auth/sso', sameSite: 'Lax', maxAge,
  });
}

function sessionCookie(companyId: string, value: string, maxAge: number) {
  return cookieHeader({
    name: sessionCookieName(companyId), value, path: '/', sameSite: 'Strict', maxAge,
  });
}

function syncCookie(companyId: string, value: string, maxAge: number) {
  return cookieHeader({
    name: syncCookieName(companyId), value, path: '/', sameSite: 'Strict', maxAge,
  });
}

function parseReturnTo(url: URL) {
  const values = url.searchParams.getAll('returnTo');
  if (!values.length) return '#home';
  if (values.length > 1 || !RETURN_TO.test(values[0])) {
    throw new HttpError(400, 'INVALID_RETURN_TO', '戻り先を確認してください。');
  }
  return values[0];
}

async function startFlow(db: D1DatabaseSession, company: Company, url: URL,
  oidc: OidcConfig, discovery: Discovery, returnTo: string, correlation: string) {
  const state = randomValue(32);
  const nonce = randomValue(32);
  const verifier = randomValue(48);
  const binding = randomValue(32);
  const challenge = await sha256B64url(verifier);
  const redirectUri = `${url.origin}/api/v1/auth/sso/callback`;
  const now = new Date().toISOString();
  await db.batch([
    db.prepare('DELETE FROM surf_oidc_states WHERE expires_at <= unixepoch()'),
    db.prepare(`INSERT INTO surf_oidc_states
      (state_hash,binding_hash,nonce,code_verifier,redirect_uri,return_to,expires_at,consumed_at,created_at)
      VALUES (?,?,?,?,?,?,unixepoch()+300,NULL,?)`).bind(
      await sha256Hex(state), await sha256Hex(binding), nonce, verifier, redirectUri,
      returnTo, now),
    db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES (?,NULL,'oidc.start','STARTED',?)`).bind(correlation, now),
  ]);
  const authorize = new URL(discovery.authorization_endpoint);
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('client_id', oidc.clientId);
  authorize.searchParams.set('redirect_uri', redirectUri);
  authorize.searchParams.set('scope', oidc.scopes.join(' '));
  authorize.searchParams.set('state', state);
  authorize.searchParams.set('nonce', nonce);
  authorize.searchParams.set('code_challenge', challenge);
  authorize.searchParams.set('code_challenge_method', 'S256');
  return new Response(null, {
    status: 302,
    headers: {
      location: authorize.toString(),
      'set-cookie': txCookie(company.id, binding, 300),
      'cache-control': 'no-store',
    },
  });
}

async function callbackFlow(request: Request, db: D1DatabaseSession, company: Company,
  url: URL, oidc: OidcConfig, correlation: string) {
  const clearTx = txCookie(company.id, '', 0);
  let actorId: string | null = null;
  const fail = async (error: HttpError) => {
    await auditFailure(db, correlation, actorId, error.code);
    const response = oidcJson({
      schemaVersion: 1, code: error.code, message: error.message, correlationId: correlation,
    }, error.status);
    response.headers.append('set-cookie', clearTx);
    return response;
  };
  try {
    if (url.searchParams.has('error')) {
      const errorState = url.searchParams.get('state');
      const errorBinding = readCookie(request, txCookieName(company.id));
      if (errorState && errorBinding) {
        await db.prepare(`UPDATE surf_oidc_states SET consumed_at=?
          WHERE state_hash=? AND binding_hash=? AND consumed_at IS NULL`)
          .bind(new Date().toISOString(), await sha256Hex(errorState), await sha256Hex(errorBinding)).run();
      }
      throw new HttpError(401, 'OIDC_IDP_ERROR', '認証プロバイダーがサインインを拒否しました。');
    }
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const binding = readCookie(request, txCookieName(company.id));
    if (!state || !binding) {
      throw new HttpError(401, 'OIDC_STATE_INVALID', 'サインインの状態を確認できません。');
    }
    const tx = await db.prepare(`UPDATE surf_oidc_states SET consumed_at=?
      WHERE state_hash=? AND binding_hash=? AND consumed_at IS NULL AND expires_at > unixepoch()
      RETURNING nonce,code_verifier,redirect_uri,return_to`)
      .bind(new Date().toISOString(), await sha256Hex(state), await sha256Hex(binding))
      .first<Transaction>();
    if (!tx) throw new HttpError(401, 'OIDC_STATE_INVALID', 'サインインの状態を確認できません。');
    if (!code) throw new HttpError(401, 'OIDC_TOKEN_ERROR', '認証コードがありません。');
    const discovery = await getDiscovery(oidc);
    const tokens = await exchangeCode(oidc, discovery, code, tx.code_verifier, tx.redirect_uri);
    const subject = await verifyIdToken(oidc, discovery, tokens.idToken, tokens.accessToken, tx.nonce);
    const user = await db.prepare('SELECT id,active FROM users WHERE issuer=? AND subject=?')
      .bind(oidc.issuer, subject).first<{ id: string; active: number }>();
    if (!user) throw new HttpError(403, 'OIDC_SUBJECT_UNMAPPED', 'このアカウントは登録されていません。');
    actorId = user.id;
    if (Number(user.active) !== 1) {
      throw new HttpError(401, 'OIDC_SUBJECT_INACTIVE', 'このアカウントは無効です。');
    }
    const token = crypto.randomUUID() + '.' + crypto.randomUUID();
    const tokenHash = await sha256Hex(token);
    const oldSession = readCookie(request, sessionCookieName(company.id));
    const oldHash = /^[a-f\d.-]{73}$/.test(oldSession) ? await sha256Hex(oldSession) : '';
    const issuedAt = new Date().toISOString();
    const results = await db.batch([
      db.prepare('DELETE FROM local_sessions WHERE expires_at <= unixepoch() OR token = ?').bind(oldHash),
      db.prepare('DELETE FROM surf_oidc_sessions WHERE token = ?').bind(oldHash),
      db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at)
        SELECT ?,id,unixepoch()+28800 FROM users WHERE id=? AND issuer=? AND subject=? AND active=1`)
        .bind(tokenHash, user.id, oidc.issuer, subject),
      db.prepare(`INSERT INTO surf_oidc_sessions(token)
        SELECT ? WHERE EXISTS (SELECT 1 FROM local_sessions WHERE token=?)`).bind(tokenHash, tokenHash),
      db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
        SELECT ?,?, 'oidc.login','OK',? WHERE EXISTS (SELECT 1 FROM local_sessions WHERE token=?)`)
        .bind(correlation, user.id, issuedAt, tokenHash),
    ]);
    if (results[2]?.meta.changes !== 1 || results[3]?.meta.changes !== 1 || results[4]?.meta.changes !== 1) {
      throw new HttpError(401, 'OIDC_SUBJECT_INACTIVE', 'このアカウントは無効です。');
    }
    const response = new Response(null, {
      status: 303,
      headers: { location: '/' + tx.return_to, 'cache-control': 'no-store' },
    });
    response.headers.append('set-cookie', sessionCookie(company.id, token, 28800));
    response.headers.append('set-cookie', clearTx);
    response.headers.append('set-cookie', syncCookie(company.id, '1', 60));
    return response;
  } catch (error) {
    if (error instanceof HttpError) return fail(error);
    return fail(new HttpError(500, 'INTERNAL_ERROR', '処理を完了できませんでした。時間をおいてお試しください。'));
  }
}

export async function oidcRoute(request: Request, db: D1DatabaseSession, company: Company | undefined,
  url: URL, correlation: string): Promise<Response | undefined> {
  if (!url.pathname.startsWith('/api/v1/auth/sso/')) return undefined;
  if (!company?.oidc) missing();
  const oidc = company.oidc;
  if (url.pathname === '/api/v1/auth/sso/logout') {
    if (request.method !== 'POST') missing();
    return undefined;
  }
  if (request.method !== 'GET') missing();
  if (url.pathname === '/api/v1/auth/sso/status') {
    return oidcJson({
      enabled: true,
      provider: oidc.provider,
      localLoginDisabled: company.mode === 'locked' || oidc.disableLocalLogin === true,
      startUrl: '/api/v1/auth/sso/start',
    }, 200);
  }
  if (url.pathname === '/api/v1/auth/sso/start') {
    const returnTo = parseReturnTo(url);
    const discovery = await getDiscovery(oidc);
    return startFlow(db, company, url, oidc, discovery, returnTo, correlation);
  }
  if (url.pathname === '/api/v1/auth/sso/callback') {
    return callbackFlow(request, db, company, url, oidc, correlation);
  }
  missing();
}

export async function oidcLogout(db: D1DatabaseSession, company: Company, session: string,
  actorId: string, correlation: string) {
  if (!company.oidc) missing();
  await db.batch([
    db.prepare('DELETE FROM local_sessions WHERE token = ?').bind(session),
    db.prepare('DELETE FROM surf_oidc_sessions WHERE token = ?').bind(session),
    db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES (?,?, 'oidc.logout','OK',?)`).bind(correlation, actorId, new Date().toISOString()),
  ]);
  let endSessionUrl: string | null = null;
  try {
    const discovery = await getDiscovery(company.oidc);
    endSessionUrl = discovery.end_session_endpoint ?? null;
  } catch {
    endSessionUrl = null;
  }
  const response = oidcJson({ ok: true, endSessionUrl }, 200);
  response.headers.append('set-cookie', sessionCookie(company.id, '', 0));
  response.headers.append('set-cookie', syncCookie(company.id, '', 0));
  return response;
}
