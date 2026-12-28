import { evaluateReply, replyEffect } from './assist-reply-effect.js';
import { replyQuality, reviewReply } from './assist-reply-review.js';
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
import { autoReplyTrial } from './assist-auto-reply-trial.js';
import { assistProviders } from './assist-common.js';
import { AssistPausedError } from './assist-usage.js';
import { ExternalNotApprovedError } from './assist-external.js';
import { externalApprovals } from './assist-external-route.js';
import { escalationSettings, providerSettings } from './assist-policy.js';
import { assistRoute } from './assist.js';
import { copilotRoute } from './copilot.js';
import { attachmentRoute } from './attachments.js';
import { workflows } from './workflow-admin.js';
import {assetReview} from './asset-review.js';
import {moveDevice} from './asset-lifecycle.js';
import { moveEquipment } from './equipment-loans.js';
import { runDevice } from './device-work.js';
import { runContract } from './contractor-work.js';
import { entraSync } from './entra-sync.js';
import { assignManager } from './workflow-runtime.js';
import { catalogList, catalogRead, requestAction, requestCreate, requestList, requestRead } from './catalog.js';
import { articleFeedback, articleList, articleRead, articleSave } from './articles.js';
import { changesRoute } from './changes.js';
import { departmentCreate, departmentList, departmentRead, departmentUpdate, directoryId,
  groupCreate, groupImpact, groupList, groupRead, groupUpdate, localAccounts, meLanguage, meProfile,
  meRead, meUpdate, userCreate, userIdentityUpdate, userImpact, userList, userRead, userUpdate } from './directory.js';
import { auditorGrantFor, auditorReadOnlyGate, governanceRoute } from './governance.js';
import { choice, DeniedTargetError, forbidden, HttpError, json, jsonInput, missing, uuid, field, UndefinedInputError } from './http.js';
import { unauthenticated, type Actor, type Env } from './identity.js';
import { withReadReview, decideReadReview } from './request-read-holds.js';
import { externalCases } from './external-cases.js';
import { externalProposals, proposalDesk } from './incident-proposals.js';
import { pairViewer } from './case-viewers.js';
import { externalDrafts, personalDrafts } from './request-drafts.js';
import { companyGate, draftPath, proposalPath, externalCasePath, externalSummary, restrictCompanyAccess, scimPath, scheduledPath, type Company } from './company.js';
import { monitoringRoute, healthRoute } from './monitoring.js';
import { scheduledRoute } from './scheduled.js';
import { oidcLogout, oidcRoute } from './oidc.js';
import { scimRoute } from './scim.js';
import { teamsCases } from './channel-demo.js';
import { incidentOptions } from './incident-intake.js';
import { chatEventRoute } from './integrations/chat.js';
import { integrationAnonymousRoute, integrationRoute } from './integrations/router.js';
import { home, homeMetrics, homePortal, homeRecent, homeToday } from './home.js';
import { moduleRoute } from './module-routes.js';
import { auditLog, report } from './reports.js';
import { restoreReportRoute } from './restore-report.js';
import { retentionScan } from './retention.js';
import { serviceOperationsRoute } from './service-operations-routes.js';
import type { Context } from './store.js';
import { channelReply, replyCreate, ticketCreate, ticketDetail, ticketList, ticketListRevision, ticketOptions, ticketViewCounts, ticketReplyPage, ticketUpdate, viewTicket } from './tickets.js';
import { developmentSettings } from './environment.js';
import { cookieHeader, relaxDevelopmentCookies } from './cookies.js';
import { describeAccess, recordRejectedAccess } from './access-audit.js';
import { checkEntrypointInput } from './entrypoint-input.js';
import { findEntrypoint, hasEntrypointPath, staticFile } from './entrypoints.js';
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

async function route(ctx: Context, url: URL, env: Env, afterCreate: (task: () => Promise<void>) => void) {
  // The auditor gate sits before every business router, including the
  // attachment and module mounts. Sign-in and sign-out are handled outside
  // route(), so those stay available to an auditor.
  await auditorReadOnlyGate(ctx);
  const listedEntry = findEntrypoint(ctx.request.method, url.pathname);
  if (!listedEntry) missing();
  await checkEntrypointInput(listedEntry, ctx.request, url);
  // attachmentRoute is async and owns only its exact paths. Awaiting it before
  // the existing dispatch keeps the current session/RBAC and hardening flow.
  const attachment = await attachmentRoute(ctx, env, url);
  if (attachment !== undefined) return attachment;
  const { method } = ctx.request;
  const path = url.pathname.slice('/api/v1/'.length).split('/');
  const [collection, id, action] = path;
  if (collection==='retention' && id==='scan' && path.length===2 && method==='POST' && !url.search)
    return retentionScan(ctx);
  if (collection==='case-viewers' && path.length===1 && method==='POST' && !url.search)
    return pairViewer(ctx);
  if (collection==='request-drafts' && ctx.company?.requestDrafts?.length && path.length<=3)
    return personalDrafts(ctx,path,url);
  if (collection==='incident-proposals' && path.length<=3 && ctx.company?.intake && ctx.company.proposals!=='off')
    return proposalDesk(ctx,path);
  if(collection==='asset-review' && path.length<=2)return assetReview(ctx,url,id);
  if (path.length===2 && collection==='directory-sync' && id==='entra' && method==='POST') return entraSync(ctx);
  if (collection === 'policies') return policies(ctx, env.ATTACHMENTS, path, url,env.POLICY_EMBEDDINGS);
  if (path.length===2 && collection==='reports' && id==='gaps' && method==='GET') return knowledgeGaps(ctx);
  if (path.length===2 && collection==='reports' && id==='reply-effect' && method==='GET') return replyEffect(ctx,url);
  if (path.length===2 && collection==='assist' && id==='reply-evaluation' && method==='PUT') return evaluateReply(ctx);
  if (path.length===2 && collection==='reports' && id==='reply-quality' && method==='GET') return replyQuality(ctx,url);
  if (path.length===2 && collection==='assist' && id==='reply-review' && method==='PUT') return reviewReply(ctx);
  if (path.length===2 && collection==='reports' && id==='monitor' && method==='GET') return monitorReport(ctx,url,env.SURF_MONITOR_DEMO==='1',env.SURF_DIALOG_COMPARISON);
  if (path.length===2 && collection==='assist' && id==='review-stop' && method==='PUT') return reviewStop(ctx);
  if (path.length===2 && collection==='assist' && id==='wrong-route' && method==='PUT') return wrongRoute(ctx);
  if (path.length===2 && collection==='assist' && id==='scope' && method==='PUT') return editScope(ctx);
  if (path.length===2 && collection==='reports' && id==='improvement' && method==='GET') return improvementReport(ctx);
  if (path.length===2 && collection==='assist' && id==='mode') return assistMode(ctx, env);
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
  if (path.length === 2 && collection === 'assist' && id === 'external') {
    return externalApprovals(ctx, env);
  }
  if (path.length === 2 && collection === 'assist' && id === 'auto-reply-trial') {
    return autoReplyTrial(ctx, env);
  }
  if (path.length === 2 && collection === 'assist' && id === 'auto-reply') {
    return autoReplySettings(ctx, env, url);
  }
  if (path.length === 2 && collection === 'assist' && id === 'escalation') {
    return escalationSettings(ctx, env);
  }
  if (collection === 'tickets' && action === 'copilot' && path.length === 3) {
    if (method !== 'GET') return missing();
    return copilotRoute(ctx, id);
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
    if (ctx.company?.intake && collection === 'incident-options' && method === 'GET') return incidentOptions(ctx);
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
    if (collection === 'teams-cases' && method === 'GET') return teamsCases(ctx);
    if (collection === 'channel-replies' && method === 'POST') return channelReply(ctx);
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
    if (id === 'portal') return homePortal(ctx, url);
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
  if (id && directoryId.test(id) && path.length === 3 && method === 'PUT' &&
      collection === 'users' && action === 'identity') {
    return userIdentityUpdate(ctx, id);
  }
  if (id && uuid.test(id) && path.length === 2) {
    if (collection === 'requests' && method === 'GET') return withReadReview(ctx,id,await requestRead(ctx,id));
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
    if (collection === 'assets' && action === 'lifecycle') return moveDevice(ctx,id,env);
    if (collection === 'tickets' && action === 'equipment') return moveEquipment(ctx,id);
    if (collection === 'tickets' && action === 'device-work') return runDevice(ctx,id);
    if (collection === 'tickets' && action === 'contract-work') return runContract(ctx,id);
    if (collection === 'requests' && action === 'read-review' && !url.search) return decideReadReview(ctx,id);
    if (collection === 'requests' && action === 'route') return assignManager(ctx,id);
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

function cookie(request: Request, name: string) {
  const value = request.headers.get('cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(name + '='))?.slice(name.length + 1);
  return value && /^[a-f\d.-]{73}$/.test(value) ? value : '';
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

async function login(request: Request, db: D1DatabaseSession, name: string) {
  const body = await jsonInput(request, ['persona']);
  const id = field(body.persona, 'アカウント', 80);
  const token = crypto.randomUUID() + '.' + crypto.randomUUID();
  const hash = await digest(token);
  const old = await digest(cookie(request, name));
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

function harden(response: Response, shell = false) {
  const hardened = new Response(response.body, response);
  // Only the app document needs to load the bundled Geist font.
  if (!hardened.headers.has('content-security-policy')) {
    hardened.headers.set('content-security-policy', shell ? policy.replace("style-src 'self'",
      // Static shadow styles of the pinned Draflow editor, trial and history.
      "style-src 'self' 'sha256-Zq5xgSvlFXN6UjiNOtZ4Ze3PZyrDrBb9mdL8gDAXDq4=' 'sha256-RngBbylgl1KnweQj80P/InU/1bNSKvMqLvyANabywEA=' 'sha256-acVLVtzCwIJE7av7xkU/Y2TF+8gyDa/hI9ufwCXxU8M='") + "; font-src 'self'" : policy);
  }
  hardened.headers.set('x-content-type-options', 'nosniff');
  hardened.headers.set('referrer-policy', 'no-referrer');
  return hardened;
}

export default {
  async fetch(request: Request, env: Env, execution: ExecutionContext): Promise<Response> {
    const response = await handleFetch(request, env, execution);
    // Development uses unencrypted http://127.0.0.1, where some browsers do
    // not store Secure cookies. Only the exact development setting removes
    // Secure; request URLs and forwarding headers are never consulted.
    return env.SURF_ENVIRONMENT === 'development' ? relaxDevelopmentCookies(response) : response;
  },
} satisfies ExportedHandler<Env>;

async function handleFetch(request: Request, env: Env, execution: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const host = request.headers.get('host');
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(url.host) ||
    (host !== null && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host))) return new Response(null, { status: 421 });
  if (developmentSettings(env).length > 0) {
    return harden(json({ code: 'ENVIRONMENT_NOT_ALLOWED', message: 'この環境では起動できない設定です。' }, 503));
  }
  // A scheduled-work credential is a machine boundary: it is refused on
  // every route except the dedicated scheduled paths, before any static,
  // login, SCIM or external handler can treat it as another identity.
  if (/^Bearer\s+surf_job_v1_/i.test(request.headers.get('authorization') ?? '')
      && !url.pathname.startsWith('/api/v1/scheduled/')) {
    const db = env.DB.withSession('first-primary');
    const correlation = crypto.randomUUID();
    const access = describeAccess(request.method, url.pathname);
    await recordRejectedAccess({
      db, correlation, actorId: null, action: access.action, operation: access.operation,
      request, reasonCode: 'FORBIDDEN', targetId: access.targetId, targetTable: access.targetTable,
      authenticated: false,
    });
    return harden(json({
      schemaVersion: 1, code: 'FORBIDDEN', message: 'この操作を実行できません。', correlationId: correlation,
    }, 403));
  }
  // A monitoring credential belongs only to the exact status entrypoint.
  // Refuse it everywhere else, including static files and health.
  if (/^Bearer\s+surf_mon_v1_/i.test(request.headers.get('authorization') ?? '')
      && !(request.method === 'GET' && url.pathname === '/api/v1/monitoring/status')) {
    const correlation = crypto.randomUUID();
    const access = describeAccess(request.method, url.pathname);
    try {
      const db = env.DB.withSession('first-primary');
      await recordRejectedAccess({
        db, correlation, actorId: null, action: access.action, operation: access.operation,
        request, reasonCode: 'FORBIDDEN', targetId: access.targetId, targetTable: access.targetTable,
        authenticated: false,
      });
    } catch {
      // The refusal is fixed and must not expose database details.
    }
    return harden(json({
      schemaVersion: 1, code: 'FORBIDDEN', message: 'この操作を実行できません。', correlationId: correlation,
    }, 403));
  }
  if (request.method === 'GET' && url.pathname === '/api/v1/health') {
    return harden(await healthRoute(env));
  }
  if (url.pathname.startsWith('/policy-ocr/')) {
    if (!env.POLICY_OCR_ASSETS || !['GET','HEAD'].includes(request.method)) return harden(new Response(null, {status:404}));
    // Never forward cookies, request bodies or query strings to the local file service.
    return harden(await env.POLICY_OCR_ASSETS.fetch(url.origin + url.pathname, { method:request.method }));
  }
  if ((url.pathname === '/' || staticFile.test(url.pathname)) && ['GET','HEAD'].includes(request.method)) {
    return harden(await env.ASSETS.fetch(request), url.pathname === '/');
  }
  const entry = request.method === 'GET' && url.pathname.startsWith('/company/');
  if (!entry && !url.pathname.startsWith('/api/v1/')) return harden(json({ code: 'NOT_FOUND' }, 404));
  const db = env.DB.withSession('first-primary');
  const correlation = crypto.randomUUID();
  let actor: Actor | null = null;
  let ctx: Context | undefined;
  try {
    const company: Company | undefined = env.SURF_COMPANY ? JSON.parse(env.SURF_COMPANY) : undefined;
    if (company) await companyGate(db, company, url.pathname);
    if (scheduledPath.test(url.pathname)) {
      return harden(await scheduledRoute(request, db, company, url, correlation));
    }
    if (request.method === 'GET' && url.pathname === '/api/v1/monitoring/status') {
      return harden(await monitoringRoute(request, db, company, url, correlation));
    }
    if (entry) {
      if (!company || url.pathname !== '/company/' + company.id || url.search) missing();
      return harden(new Response(null,{status:303,headers:{location:'/', 'cache-control':'no-store'}}));
    }
    const runner = request.headers.get('x-surf-runner-company');
    if (runner !== null && runner !== (company?.id ?? '-')) {
      throw new HttpError(403, 'RUNNER_COMPANY_MISMATCH', '自動処理の会社設定が一致しません。');
    }
    // The loopback listener can become reachable before launcher checks finish.
    if (!company && env.SURF_UNSCOPED_PERSISTENCE &&
        await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('surf_company','surf_restore_pending')").first()) {
      return harden(json({code:'COMPANY_NOT_READY'},503));
    }
    if (scimPath.test(url.pathname)) {
      if (!company?.scim) missing();
      return harden(await scimRoute(request, db, company, url, correlation, {
        find: findEntrypoint, hasPath: hasEntrypointPath,
      }));
    }
    if (request.headers.has('x-surf-viewer') && !externalCasePath.test(url.pathname)) forbidden();
    if (url.pathname === '/api/v1/external/summary') {
      return harden(await externalSummary(db, company, request, correlation,
        (method, pathname) => Boolean(findEntrypoint(method, pathname)),
        async (inputRequest, inputUrl) => {
          const entry = findEntrypoint(inputRequest.method, inputUrl.pathname);
          if (entry) await checkEntrypointInput(entry, inputRequest, inputUrl);
        }));
    }
    const draft = draftPath.exec(url.pathname);
    if (draft) {
      if (!company?.requestDrafts?.length || !company.caseClients?.some(c=>c.grant.enabled)) missing();
      return harden(await externalDrafts(db,company,request,correlation,draft[1],draft[2]));
    }
    const proposal = proposalPath.exec(url.pathname);
    if (proposal) {
      if (!company?.intake || company.proposals==='off' || !company.caseClients?.some(c=>c.grant.enabled)) missing();
      return harden(await externalProposals(db,company,request,correlation,proposal[1]));
    }
    const casePath = externalCasePath.exec(url.pathname);
    if (casePath) {
      if (!company?.caseClients?.some(c=>c.grant.enabled)) missing();
      return harden(await externalCases(db,company,request,correlation,casePath[1]==='incidents'?'incident':'request',casePath[2]));
    }
    // Even in demo mode a case credential cannot accompany a local login,
    // a second identity in a cookie, or an interactive business operation.
    if (/^Bearer\s+surf_ext_v1_/i.test(request.headers.get('authorization') ?? '')) forbidden();
    const name = company ? 'surf_session_' + company.id : 'surf_session';
    // A signed Slack / Teams mock event carries no cookie and no Origin; its
    // signature is checked before anything else is read.
    const listed = findEntrypoint(request.method, url.pathname);
    if (url.pathname.startsWith('/api/v1/auth/sso/') && !listed) missing();
    const chat = listed ? await chatEventRoute(request, env, db, url, correlation, listed) : undefined;
    if (chat !== undefined) return harden(chat);
    const oidc = listed ? await oidcRoute(request, db, company, url, correlation) : undefined;
    if (oidc !== undefined) return harden(oidc);
    if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
      throw new HttpError(403, 'ORIGIN_DENIED', '同じオリジンから送信してください。');
    }
    if (listed && url.pathname === '/api/v1/local/login' && request.method === 'POST') {
      await checkEntrypointInput(listed, request, url);
      return harden(await login(request, db, name));
    }
    if (listed && url.pathname === '/api/v1/local/accounts' && request.method === 'GET') {
      await checkEntrypointInput(listed, request, url);
      return harden(await localAccounts(db));
    }
    // The IdP callback/session boundary never reads or creates a core
    // surf_session. Keeping it before actor resolution prevents an
    // integration token from becoming a business-API login.
    const integrationAnonymous = listed ? await integrationAnonymousRoute(request, db, url, listed) : undefined;
    if (integrationAnonymous !== undefined) return harden(integrationAnonymous);
    const session = await digest(cookie(request, name));
    actor = await actorFor(db, session);
    if (!actor) throw unauthenticated();
    if (listed && url.pathname === '/api/v1/local/logout' && request.method === 'POST') {
      await checkEntrypointInput(listed, request, url);
      await db.prepare('DELETE FROM local_sessions WHERE token = ?').bind(session).run();
      const response = json({ ok: true });
      response.headers.set('set-cookie', cookieHeader({
        name, value: '', path: '/', sameSite: 'Strict', maxAge: 0,
      }));
      return harden(response);
    }
    if (listed && url.pathname === '/api/v1/auth/sso/logout' && request.method === 'POST') {
      await checkEntrypointInput(listed, request, url);
      return harden(await oidcLogout(db, company!, session, actor.id, correlation));
    }
    let postIntake: (() => Promise<void>) | undefined;
    if (company) restrictCompanyAccess(company, actor, url, request.method);
    ctx = { db, actor, request, correlation, session, company };
    const response = await route(ctx, url, env, task => { postIntake = task; });
    const current = await actorFor(db, session);
    if (!current || current.authz_version !== actor.authz_version) throw unauthenticated();
    // Let the receipt, detail and final auth check finish before any KB
    // scan competes with them on the same D1 session.
    if (postIntake) {
      if (execution) execution.waitUntil(postIntake());
      else await postIntake();
    }
    if (ctx.auditDeniedTargets) {
      const access = describeAccess(request.method, url.pathname);
      const target = ctx.auditTargetId;
      await recordRejectedAccess({
        db, correlation, actorId: actor.id, action: access.action,
        operation: access.operation, request, reasonCode: 'TARGET_NOT_ALLOWED',
        targetId: target ?? access.targetId,
        targetTable: target ? null : access.targetTable,
        authenticated: true, targets: ctx.auditTargets,
      });
    }
    return harden(response);
  } catch (err) {
    const error = err instanceof HttpError ? err
      : err instanceof AssistPausedError ? new HttpError(err.status, err.code, err.message)
      : err instanceof ExternalNotApprovedError ? new HttpError(err.status, err.code, err.message)
      : new HttpError(500, 'INTERNAL_ERROR', '処理を完了できませんでした。');
    const undefinedInput = err instanceof UndefinedInputError;
    const deniedTarget = err instanceof DeniedTargetError;
    if (undefinedInput || deniedTarget || [401,403,404,409,429,500].includes(error.status)) {
      const access = describeAccess(request.method, url.pathname);
      const target = ctx?.auditTargetId;
      await recordRejectedAccess({
        db, correlation, actorId: actor?.id ?? null, action: access.action,
        operation: access.operation, request,
        reasonCode: undefinedInput ? 'UNDEFINED_INPUT' : deniedTarget ? 'TARGET_NOT_ALLOWED' : error.code,
        targetId: target ?? access.targetId,
        targetTable: target ? null : access.targetTable,
        authenticated: actor !== null && error.status !== 401,
        targets: ctx?.auditTargets,
      });
    }
    if (error.status === 500) console.error(JSON.stringify({ correlation, code: error.code, errorType: err instanceof Error ? err.name : 'Unknown' }));
    const response = json({
      schemaVersion: 1, ...(error.details ?? {}), code: error.code, message: error.message, correlationId: correlation,
    }, error.status);
    if (error.status === 429) response.headers.set('retry-after','60');
    return harden(response);
  }
}
