import { cookieHeader } from '../cookies.js';
import { checkEntrypointInput } from '../entrypoint-input.js';
import type { Entrypoint } from '../entrypoints.js';
import { field, HttpError, integer, invalid, json, jsonInput } from '../http.js';
import { unauthenticated } from '../identity.js';
import { activeActor, commit, committed, statement, type Context } from '../store.js';
import { localContract } from './contracts.js';
import { activeUserByEmail, digest, emailInput, nowIso, type Db } from './shared.js';

export const idpIssuer = 'urn:surf:local:idp';
const sessionCookie = 'surf_integration_session';

export function isLocalRedirect(uri: string) {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(uri);
}

function localRedirect(value: unknown) {
  const uri = field(value, 'リダイレクト先', 300);
  if (!isLocalRedirect(uri)) {
    return invalid('リダイレクト先は localhost または 127.0.0.1 に限定してください。');
  }
  return uri;
}

function sessionToken(request: Request) {
  const cookie = new RegExp(`(?:^|;\\s*)${sessionCookie}=([A-Za-z0-9._-]{40,200})(?:;|$)`).exec(
    request.headers.get('cookie') ?? '',
  )?.[1];
  return cookie ?? request.headers.get('x-integration-session')?.trim() ?? '';
}

function sessionResponse(payload: Record<string, unknown>, token: string, maxAge: number) {
  const response = json(payload);
  response.headers.set('set-cookie', cookieHeader({
    name: sessionCookie, value: token, path: '/api/v1/integrations', sameSite: 'Strict', maxAge,
  }));
  return response;
}

export async function idpIssueAssertion(ctx: Context) {
  if (ctx.actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  const body = await jsonInput(ctx.request, [
    'subject', 'email', 'displayName', 'audience', 'nonce', 'redirectUri', 'ttlSeconds',
  ]);
  const subject = field(body.subject, '外部利用者ID', 200);
  const email = emailInput(body.email);
  const displayName = field(body.displayName, '表示名', 80);
  const audience = field(body.audience ?? 'surf-local', '対象システム', 120);
  const nonce = field(body.nonce, 'nonce', 200, 8);
  const redirectUri = localRedirect(body.redirectUri);
  const ttl = body.ttlSeconds === undefined ? 300 : integer(body.ttlSeconds, 60, 3600);
  const assertion = crypto.randomUUID() + '.' + crypto.randomUUID();
  const id = await digest(assertion);
  const now = nowIso();
  const expiresAt = Math.floor(Date.now() / 1000) + ttl;
  const result = await commit(ctx, {
    action: 'integration.idp.assertion.issue',
    target: id,
    input: [idpIssuer, subject, email, displayName, audience, nonce, redirectUri, expiresAt],
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role = 'admin'`,
    gateArgs: [ctx.actor.id],
    detail: "json_object('issuer',?,'expiresAt',?)",
    detailArgs: [idpIssuer, expiresAt],
    write: (event) => [
      statement(ctx, `INSERT INTO integration_idp_assertions
        (id,issuer,subject,audience,nonce,redirect_uri,email,display_name,expires_at,created_at)
        SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
      id, idpIssuer, subject, audience, nonce, redirectUri, email, displayName, expiresAt, now, event),
    ],
  });
  return json({
    ...result,
    ...localContract,
    assertion: result.replay ? null : assertion,
    expiresAt,
    issuer: idpIssuer,
    audience,
    redirectUri,
    replayNote: result.replay ? '再送時はアサーション値を再表示しません。' : undefined,
  }, result.replay ? 200 : 201);
}

export interface AssertionRow {
  id: string;
  issuer: string;
  subject: string;
  audience: string;
  nonce: string;
  redirect_uri: string;
  email: string;
  display_name: string;
  expires_at: number;
  consumed_at: string | null;
}

export async function idpExchange(request: Request, db: Db, entry?: Entrypoint) {
  if (entry) await checkEntrypointInput(entry, request, new URL(request.url));
  const body = await jsonInput(request, ['assertion', 'nonce', 'redirectUri', 'audience']);
  const assertion = field(body.assertion, 'アサーション', 200);
  const nonce = field(body.nonce, 'nonce', 200, 8);
  const redirectUri = localRedirect(body.redirectUri);
  const audience = body.audience === undefined ? null : field(body.audience, '対象システム', 120);
  const id = await digest(assertion);
  const now = nowIso();
  const record = await db.prepare(`SELECT id,issuer,subject,audience,nonce,redirect_uri,email,display_name,
    expires_at,consumed_at FROM integration_idp_assertions WHERE id = ?`)
    .bind(id).first<AssertionRow>();
  if (!record || record.consumed_at !== null || record.expires_at <= Math.floor(Date.now() / 1000)) {
    throw new HttpError(401, 'IDP_ASSERTION_INVALID', 'アサーションを検証できません。');
  }
  if (record.nonce !== nonce || record.redirect_uri !== redirectUri
    || (audience !== null && record.audience !== audience)) {
    throw new HttpError(401, 'IDP_ASSERTION_INVALID', 'アサーションを検証できません。');
  }
  const localUser = await activeUserByEmail(db, record.email);
  if (localUser && Number(localUser.active) !== 1) {
    throw new HttpError(401, 'IDP_SUBJECT_REVOKED', '利用者が無効化されています。');
  }
  const consumed = await db.prepare(`UPDATE integration_idp_assertions SET consumed_at = ?
    WHERE id = ? AND consumed_at IS NULL AND expires_at > unixepoch()`)
    .bind(now, id).run();
  if (consumed.meta.changes !== 1) {
    throw new HttpError(401, 'IDP_ASSERTION_INVALID', 'アサーションを検証できません。');
  }
  const token = crypto.randomUUID() + '.' + crypto.randomUUID();
  const tokenHash = await digest(token);
  const expiresAt = Math.floor(Date.now() / 1000) + 28_800;
  await db.prepare(`INSERT INTO integration_idp_sessions
    (token_hash,assertion_id,issuer,subject,audience,email,display_name,expires_at,created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    tokenHash, record.id, record.issuer, record.subject, record.audience, record.email,
    record.display_name, expiresAt, now,
  ).run();
  return sessionResponse({
    ...localContract,
    authenticated: true,
    scope: 'integration',
    coreSession: false,
    separation: 'integration_session_only',
    identity: {
      issuer: record.issuer,
      subject: record.subject,
      audience: record.audience,
      email: record.email,
      displayName: record.display_name,
    },
    localUser: localUser ? {
      id: localUser.id, name: localUser.name, role: localUser.role,
      department: localUser.department, active: Number(localUser.active) === 1,
    } : null,
    expiresAt,
    message: '既存の surf_session とは別の連携専用セッションです。業務APIの認可には使用できません。',
  }, token, 28_800);
}

export async function idpReadSession(request: Request, db: Db, entry?: Entrypoint) {
  const token = sessionToken(request);
  if (!token) throw unauthenticated();
  const tokenHash = await digest(token);
  const now = Math.floor(Date.now() / 1000);
  const record = await db.prepare(`SELECT s.token_hash,s.issuer,s.subject,s.audience,s.email,s.display_name,
    s.expires_at,s.created_at,s.revoked_at FROM integration_idp_sessions s
    WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?`)
    .bind(tokenHash, now).first<{
      token_hash: string; issuer: string; subject: string; audience: string; email: string;
      display_name: string; expires_at: number; created_at: string; revoked_at: string | null;
    }>();
  if (!record) throw unauthenticated();
  const localUser = await activeUserByEmail(db, record.email);
  if (localUser && Number(localUser.active) !== 1) {
    await db.prepare('UPDATE integration_idp_sessions SET revoked_at = ? WHERE token_hash = ?')
      .bind(nowIso(), tokenHash).run();
    throw unauthenticated();
  }
  if (entry) await checkEntrypointInput(entry, request, new URL(request.url));
  return json({
    authenticated: true,
    ...localContract,
    scope: 'integration',
    coreSession: false,
    separation: 'integration_session_only',
    identity: {
      issuer: record.issuer,
      subject: record.subject,
      audience: record.audience,
      email: record.email,
      displayName: record.display_name,
    },
    localUser: localUser ? {
      id: localUser.id, name: localUser.name, role: localUser.role,
      department: localUser.department, active: Number(localUser.active) === 1,
    } : null,
    expiresAt: record.expires_at,
    createdAt: record.created_at,
  });
}

export async function idpRevoke(request: Request, db: Db, entry?: Entrypoint) {
  const token = sessionToken(request);
  if (!token) throw unauthenticated();
  if (entry) await checkEntrypointInput(entry, request, new URL(request.url));
  const tokenHash = await digest(token);
  await db.prepare(`UPDATE integration_idp_sessions SET revoked_at = ?
    WHERE token_hash = ? AND revoked_at IS NULL`).bind(nowIso(), tokenHash).run();
  const response = json({ ...localContract, revoked: true, coreSession: false });
  response.headers.set('set-cookie', cookieHeader({
    name: sessionCookie, value: '', path: '/api/v1/integrations', sameSite: 'Strict', maxAge: 0,
  }));
  return response;
}
