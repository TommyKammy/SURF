import { monitorReport, reviewStop, wrongRoute } from './assist-monitor.js';
import { editScope, improvementReport } from './assist-scope.js';
import { assistMode, shadowReport } from './assist-shadow.js';
import { policies } from './policies.js';
import { knowledgeGaps } from './assist-gaps.js';
import { knowledgeAssist } from './assist-knowledge.js';
import { assistReport } from './assist-report.js';
import { recordPolicyAnswer } from './assist-policy-question.js';
import { recordDialogue } from './assist-dialog.js';
import { recordOutcome } from './assist-followup.js';
import { autoReplySettings } from './assist-reply-policy.js';
import { assistProviders } from './assist-common.js';
import { escalationSettings, providerSettings } from './assist-policy.js';
import { assistRoute } from './assist.js';
import { attachmentRoute } from './attachments.js';
import { workflows } from './workflow-admin.js';
import { catalogList, catalogRead, requestAction, requestCreate, requestList, requestRead } from './catalog.js';
import { articleFeedback, articleList, articleRead, articleSave } from './articles.js';
import { changesRoute } from './changes.js';
import { departmentCreate, departmentList, departmentRead, departmentUpdate, directoryId,
  groupCreate, groupImpact, groupList, groupRead, groupUpdate, localAccounts, meLanguage, meProfile,
  meRead, meUpdate, userCreate, userImpact, userList, userRead, userUpdate } from './directory.js';
import { auditorGrantFor, auditorReadOnlyGate, governanceRoute } from './governance.js';
import { choice, forbidden, HttpError, json, jsonInput, missing, uuid, field } from './http.js';
import { unauthenticated, type Actor, type Env } from './identity.js';
import { chatEventRoute } from './integrations/chat.js';
import { integrationAnonymousRoute, integrationRoute } from './integrations/router.js';
import { home, homeMetrics, homePortal, homeRecent, homeToday } from './home.js';
import { moduleRoute } from './module-routes.js';
import { auditLog, report } from './reports.js';
import { restoreReportRoute } from './restore-report.js';
import { serviceOperationsRoute } from './service-operations-routes.js';
import type { Context } from './store.js';
import { replyCreate, ticketCreate, ticketDetail, ticketList, ticketListRevision, ticketOptions, ticketViewCounts, ticketReplyPage, ticketUpdate, viewTicket } from './tickets.js';

const staticFile = /^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:js|css|svg|png|ico|webmanifest|json|woff2?)$/;
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

async function route(ctx: Context, url: URL, env: Env, afterCreate: (task: () => Promise<void>) => void) {
  // The auditor gate sits before every business router, including the
  // attachment and module mounts. Sign-in and sign-out are handled outside
  // route(), so those stay available to an auditor.
  await auditorReadOnlyGate(ctx);
  // attachmentRoute is async and owns only its exact paths. Awaiting it before
  // the existing dispatch keeps the current session/RBAC and hardening flow.
  const attachment = await attachmentRoute(ctx, env, url);
  if (attachment !== undefined) return attachment;
  const { method } = ctx.request;
  const path = url.pathname.slice('/api/v1/'.length).split('/');
  const [collection, id, action] = path;
  if (collection === 'policies') return policies(ctx, env.ATTACHMENTS, path, url,env.POLICY_EMBEDDINGS);
  if (path.length===2 && collection==='reports' && id==='gaps' && method==='GET') return knowledgeGaps(ctx);
  if (path.length===2 && collection==='reports' && id==='monitor' && method==='GET') return monitorReport(ctx,url,env.SURF_MONITOR_DEMO==='1',env.SURF_DIALOG_COMPARISON);
  if (path.length===2 && collection==='assist' && id==='review-stop' && method==='PUT') return reviewStop(ctx);
  if (path.length===2 && collection==='assist' && id==='wrong-route' && method==='PUT') return wrongRoute(ctx);
  if (path.length===2 && collection==='assist' && id==='scope' && method==='PUT') return editScope(ctx);
  if (path.length===2 && collection==='reports' && id==='improvement' && method==='GET') return improvementReport(ctx);
  if (path.length===2 && collection==='assist' && id==='mode') return assistMode(ctx);
  if (path.length===2 && collection==='reports' && id==='shadow' && method==='GET') return shadowReport(ctx,url);
  if (path.length === 2 && collection === 'reports' && id === 'assist-quality' && method === 'GET') {
    if (ctx.actor.role !== 'admin' || await auditorGrantFor(ctx.db, ctx.actor.id)) return forbidden();
    return json({ report: env.SURF_QUALITY_REPORT ? JSON.parse(env.SURF_QUALITY_REPORT) : null });
  }
  if (path.length === 2 && collection === 'reports' && id === 'assist' && method === 'GET') {
    return assistReport(ctx, url);
  }
  if (path.length === 2 && collection === 'assist' && id === 'providers' && method === 'GET') {
    return providerSettings(ctx, env);
  }
  if (path.length === 2 && collection === 'assist' && id === 'auto-reply') {
    return autoReplySettings(ctx, env, url);
  }
  if (path.length === 2 && collection === 'assist' && id === 'escalation') {
    return escalationSettings(ctx, env);
  }
  if (collection === 'tickets' && id && uuid.test(id) && action === 'assist') {
    if (path.length === 4 && path[3] === 'policy-question' && method === 'POST') {
      const result=await recordPolicyAnswer(ctx,id);
      return json({ ...result, ...await viewTicket(ctx,id,env) });
    }
    if (path.length === 4 && path[3] === 'knowledge') return knowledgeAssist(ctx, id, env);
    if (path.length === 4 && (path[3] === 'outcome' || path[3] === 'dialog') && method === 'POST') {
      const result = path[3] === 'dialog' ? await recordDialogue(ctx,id,env) : await recordOutcome(ctx, id);
      return json({ ...result, ...await viewTicket(ctx, id, env) });
    }
    return assistRoute(ctx, id, env, path);
  }
  if (path.length === 1) {
    if (collection === 'me' && method === 'GET') return meRead(ctx);
    if (collection === 'me' && method === 'PATCH') return meUpdate(ctx);
    if (collection === 'assignment-options' && method === 'GET') return ticketOptions(ctx);
    if (collection === 'reports' && method === 'GET') return report(ctx);
    if (collection === 'home' && method === 'GET') return home(ctx);
    if (collection === 'catalog' && method === 'GET') return catalogList(ctx);
    if (collection === 'requests' && method === 'GET') return requestList(ctx, url);
    if (collection === 'requests' && method === 'POST') return requestCreate(ctx);
    if (collection === 'workflows' && ['GET','POST'].includes(method)) return workflows(ctx);
    if (collection === 'audit' && method === 'GET') return auditLog(ctx);
    if (collection === 'tickets' && method === 'GET') return ticketList(ctx, url);
    if (collection === 'tickets' && method === 'POST') return ticketCreate(ctx, { env, afterCreate, providers: assistProviders(env) });
    if (collection === 'articles' && method === 'GET') return articleList(ctx, url);
    if (collection === 'articles' && method === 'POST') return articleSave(ctx);
    if (collection === 'users' && method === 'GET') return userList(ctx, url);
    if (collection === 'users' && method === 'POST') return userCreate(ctx);
    if (collection === 'groups' && method === 'GET') return groupList(ctx, url);
    if (collection === 'groups' && method === 'POST') return groupCreate(ctx);
    if (collection === 'departments' && method === 'GET') return departmentList(ctx);
    if (collection === 'departments' && method === 'POST') return departmentCreate(ctx);
  }
  if (path.length === 2 && collection === 'tickets' && id === 'revision' && method === 'GET') {
    return ticketListRevision(ctx, url);
  }
  if (path.length === 2 && collection === 'tickets' && id === 'views' && method === 'GET') {
    return ticketViewCounts(ctx, url);
  }
  if (path.length === 2 && collection === 'me') {
    if (id === 'profile' && method === 'PATCH') return meProfile(ctx);
    if (id === 'language' && method === 'PATCH') return meLanguage(ctx);
  }
  if (path.length === 2 && collection === 'home' && method === 'GET') {
    if (id === 'metrics') return homeMetrics(ctx);
    if (id === 'recent') return homeRecent(ctx);
    if (id === 'today') return homeToday(ctx, url);
    if (id === 'portal') return homePortal(ctx);
  }
  if (collection === 'catalog' && id && /^[a-z][a-z-]{1,39}$/.test(id) && path.length === 2 && method === 'GET') {
    return catalogRead(ctx, id);
  }
  if (id && directoryId.test(id) && path.length === 2) {
    if (collection === 'users' && method === 'GET') return userRead(ctx, id);
    if (collection === 'users' && method === 'PATCH') return userUpdate(ctx, id);
    if (collection === 'groups' && method === 'GET') return groupRead(ctx, id, url);
    if (collection === 'groups' && method === 'PATCH') return groupUpdate(ctx, id);
    if (collection === 'departments' && method === 'GET') return departmentRead(ctx, id);
    if (collection === 'departments' && method === 'PATCH') return departmentUpdate(ctx, id);
  }
  if (id && directoryId.test(id) && path.length === 3 && method === 'GET') {
    if (collection === 'users' && action === 'impact') return userImpact(ctx, id);
    if (collection === 'groups' && action === 'impact') return groupImpact(ctx, id);
  }
  if (id && uuid.test(id) && path.length === 2) {
    if (collection === 'requests' && method === 'GET') return requestRead(ctx, id);
    if (collection === 'tickets' && method === 'GET') return ticketDetail(ctx, id, env);
    if (collection === 'tickets' && method === 'PATCH') return ticketUpdate(ctx, id);
    if (collection === 'articles' && method === 'GET') return articleRead(ctx, id, url);
    if (collection === 'articles' && method === 'PATCH') return articleSave(ctx, id);
  }
  if (id && uuid.test(id) && path.length === 3 && method === 'GET' &&
    collection === 'tickets' && action === 'replies') {
    return ticketReplyPage(ctx, id, url, env);
  }
  if (id && uuid.test(id) && path.length === 3 && method === 'POST') {
    if (collection === 'requests' && (action === 'decision' || action === 'resubmit' || action === 'cancel')) {
      return requestAction(ctx, id, action);
    }
    if (collection === 'tickets' && action === 'replies') return replyCreate(ctx, id);
    if (collection === 'articles' && action === 'feedback') return articleFeedback(ctx, id);
  }
  // Stage 2-3 operations (desk, KB, labels, delivery/outbox, work jobs).
  const operations = await serviceOperationsRoute(ctx, url);
  if (operations !== undefined) return operations;
  // Stage 5 change management must run before moduleRoute because the latter
  // owns /assets/:id/... and /tickets/:id/... paths.
  const change = changesRoute(ctx, url);
  if (change !== undefined) return await change;
  const governance = governanceRoute(ctx, url);
  if (governance !== undefined) return await governance;
  const restore = await restoreReportRoute(ctx, url);
  if (restore !== undefined) return restore;
  // Stage 6 authenticated integrations sit beside the core dispatch and still
  // use the same actor/session/audit context.
  const integration = integrationRoute(ctx, url);
  if (integration !== undefined) return await integration;
  return moduleRoute(ctx, url) ?? missing();
}

function cookie(request: Request) {
  return /(?:^|;\s*)surf_session=([a-f\d.-]{73})(?:;|$)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? '';
}

async function digest(token: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2,'0')).join('');
}

function actorFor(db: D1DatabaseSession, session: string) {
  return db.prepare(`SELECT u.id,u.role,u.name,u.department,u.authz_version FROM local_sessions s
    JOIN users u ON u.id = s.user_id AND u.active = 1 WHERE s.token = ? AND s.expires_at > unixepoch()`)
    .bind(session).first<Actor>();
}

async function login(request: Request, db: D1DatabaseSession) {
  const body = await jsonInput(request, ['persona']);
  const id = field(body.persona, 'アカウント', 80);
  const token = crypto.randomUUID() + '.' + crypto.randomUUID();
  const hash = await digest(token);
  const old = await digest(cookie(request));
  const result = await db.batch([
    db.prepare('DELETE FROM local_sessions WHERE expires_at <= unixepoch() OR token = ?').bind(old),
    db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at)
      SELECT ?,id,unixepoch() + 28800 FROM users WHERE id = ? AND issuer = 'urn:surf:local' AND active = 1`).bind(hash, id),
  ]);
  if (result[1].meta.changes !== 1) throw unauthenticated();
  const response = json({ ok: true });
  response.headers.set('set-cookie', `surf_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800`);
  return response;
}

function harden(response: Response) {
  const hardened = new Response(response.body, response);
  // Attachment downloads set a stricter sandbox policy; every other response
  // keeps the shared worker policy.
  if (!hardened.headers.has('content-security-policy')) {
    hardened.headers.set('content-security-policy', policy);
  }
  hardened.headers.set('x-content-type-options', 'nosniff');
  hardened.headers.set('referrer-policy', 'no-referrer');
  return hardened;
}

export default {
  async fetch(request: Request, env: Env, execution: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const host = request.headers.get('host');
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(url.host) ||
      (host !== null && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host))) return new Response(null, { status: 421 });
    if (url.pathname.startsWith('/policy-ocr/')) {
      if (!env.POLICY_OCR_ASSETS || !['GET','HEAD'].includes(request.method)) return harden(new Response(null, {status:404}));
      // Never forward cookies, request bodies or query strings to the local file service.
      return harden(await env.POLICY_OCR_ASSETS.fetch(url.origin + url.pathname, { method:request.method }));
    }
    if ((url.pathname === '/' || staticFile.test(url.pathname)) && ['GET','HEAD'].includes(request.method)) {
      return harden(await env.ASSETS.fetch(request));
    }
    if (!url.pathname.startsWith('/api/v1/')) return harden(json({ code: 'NOT_FOUND' }, 404));
    const db = env.DB.withSession('first-primary');
    const correlation = crypto.randomUUID();
    let actor: Actor | null = null;
    try {
      // A signed Slack / Teams mock event carries no cookie and no Origin; its
      // signature is checked before anything else is read.
      const chat = await chatEventRoute(request, env, db, url, correlation);
      if (chat !== undefined) return harden(chat);
      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
        throw new HttpError(403, 'ORIGIN_DENIED', '同じオリジンから送信してください。');
      }
      if (url.pathname === '/api/v1/local/login' && request.method === 'POST') return harden(await login(request, db));
      if (url.pathname === '/api/v1/local/accounts' && request.method === 'GET') return harden(await localAccounts(db));
      // The IdP callback/session boundary never reads or creates a core
      // surf_session. Keeping it before actor resolution prevents an
      // integration token from becoming a business-API login.
      const integrationAnonymous = await integrationAnonymousRoute(request, db, url);
      if (integrationAnonymous !== undefined) return harden(integrationAnonymous);
      const session = await digest(cookie(request));
      actor = await actorFor(db, session);
      if (!actor) throw unauthenticated();
      if (url.pathname === '/api/v1/local/logout' && request.method === 'POST') {
        await db.prepare('DELETE FROM local_sessions WHERE token = ?').bind(session).run();
        const response = json({ ok: true });
        response.headers.set('set-cookie', 'surf_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
        return harden(response);
      }
      let postIntake: (() => Promise<void>) | undefined;
      const response = await route({ db, actor, request, correlation, session }, url, env, task => { postIntake = task; });
      const current = await actorFor(db, session);
      if (!current || current.authz_version !== actor.authz_version) throw unauthenticated();
      // Let the receipt, detail and final auth check finish before any KB
      // scan competes with them on the same D1 session.
      if (postIntake) {
        if (execution) execution.waitUntil(postIntake());
        else await postIntake();
      }
      return harden(response);
    } catch (err) {
      const error = err instanceof HttpError ? err : new HttpError(500, 'INTERNAL_ERROR', '処理を完了できませんでした。');
      if ([401,403,404,409,500].includes(error.status)) {
        const action = url.pathname.split('/')[3];
        try {
          await db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
            VALUES (?,?,?,?,?)`).bind(correlation, actor?.id ?? null, action, error.code, new Date().toISOString()).run();
        } catch {
          console.error(JSON.stringify({ correlation, code: 'AUDIT_WRITE_FAILED' }));
        }
      }
      if (error.status === 500) console.error(JSON.stringify({ correlation, code: error.code, errorType: err instanceof Error ? err.name : 'Unknown' }));
      return harden(json({ schemaVersion: 1, code: error.code, message: error.message, correlationId: correlation }, error.status));
    }
  },
} satisfies ExportedHandler<Env>;
