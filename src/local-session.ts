// Sign-in sessions for local development. Touches local_sessions and reads users only.
import { cookieHeader } from './cookies.js';
import { field, json, jsonInput } from './http.js';
import { unauthenticated, type Actor } from './identity.js';

export function sessionToken(request: Request, name: string) {
  const value = request.headers.get('cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(name + '='))?.slice(name.length + 1);
  return value && /^[a-f\d.-]{73}$/.test(value) ? value : '';
}

export async function sessionDigest(token: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function actorFor(db: D1DatabaseSession, session: string) {
  return db.prepare(`SELECT u.id,u.role,u.name,u.department,u.authz_version FROM local_sessions s
    JOIN users u ON u.id = s.user_id AND u.active = 1 WHERE s.token = ? AND s.expires_at > unixepoch()`)
    .bind(session).first<Actor>();
}

export async function login(request: Request, db: D1DatabaseSession, name: string) {
  const body = await jsonInput(request, ['persona']);
  const id = field(body.persona, 'アカウント', 80);
  const token = crypto.randomUUID() + '.' + crypto.randomUUID();
  const hash = await sessionDigest(token);
  const old = await sessionDigest(sessionToken(request, name));
  const result = await db.batch([
    db.prepare('DELETE FROM local_sessions WHERE expires_at <= unixepoch() OR token = ?').bind(old),
    db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at)
      SELECT ?,id,unixepoch() + 28800 FROM users WHERE id = ? AND issuer = 'urn:surf:local' AND active = 1`).bind(hash, id),
  ]);
  if (result[1].meta.changes !== 1) throw unauthenticated();
  const response = json({ ok: true });
  response.headers.set('set-cookie', cookieHeader({
    name, value: token, path: '/', sameSite: 'Strict', maxAge: 28800,
  }));
  return response;
}

export async function clearSession(db: D1DatabaseSession, session: string) {
  await db.prepare('DELETE FROM local_sessions WHERE token = ?').bind(session).run();
}
