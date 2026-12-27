import {
  assetAssign, assetCreate, assetImport, assetImportPreview, assetLinkTicket, assetList, assetOptions,
  assetRead, assetSummary, assetSuggest, assetUnlinkTicket, assetUpdate, ticketAssets,
} from './assets.js';
import {
  assetContractCreate, assetContracts, assetContractUpdate, assetRenewals,
} from './asset-contracts.js';
import {
  assetRelationCreate, assetRelationUnlink, assetRelations, changeImpacts,
} from './cmdb.js';
import { draflowRoute } from './draflow.js';
import { automationRoute, ticketAutomationRuns } from './automation.js';
import { catalogDesignerRoute } from './catalog-publication.js';
import { categories } from './domain.js';
import { missing, uuid } from './http.js';
import { inboxRoute } from './inbox.js';
import type { Context } from './store.js';
import {
  routeTicketByCategory, ticketCategoryRouteRead, ticketSlaAlertScan, ticketSlaAlerts,
  ticketSlaPolicyUpdate, ticketSlaRead, ticketSlaRouteUpdate, ticketSlaSettingsRead,
  ticketSlaSettingsUpdate, ticketSlaTicketAlertScan,
} from './ticket-sla.js';
import { workflowRuntimeRoute } from './workflow-runtime.js';
import { replyTemplateRoute } from './reply-templates.js';
import { fulfillmentTemplateRoute } from './fulfillment.js';
import { licenseRoute } from './licenses.js';
import { outageRoute } from './outages.js';
import { scheduleRoute } from './schedules.js';
import { absenceRoute, oncallRoute } from './absences.js';
import { monthlyRoute, surveyAnswer } from './surveys.js';

const prefix = '/api/v1/';
export const slaPolicyNumberPattern = /^[1-9]\d{0,2}$/;

/**
 * Routes owned by the stage 2 SLA and stage 4 asset/CMDB modules. Kept apart
 * from the core dispatch table so both workstreams can be integrated without
 * changing the existing authorization, loopback, header or validation flow.
 */
export function moduleRoute(ctx: Context, url: URL): Response | Promise<Response> | undefined {
  if (!url.pathname.startsWith(prefix)) return undefined;
  const path = url.pathname.slice(prefix.length).split('/');
  if (path.some((part) => part === '')) return undefined;
  const [collection, id, action, detail, subaction] = path;
  const method = ctx.request.method;

  // The designer router owns only the exact catalog-designer collection; its
  // own table rejects unknown subpaths and methods without widening the mount.
  if (collection === 'catalog-designer') return catalogDesignerRoute(ctx, url);

  // The inbox router owns GET /inbox and POST /inbox/read only. It projects
  // from the live ticket/catalog/change modules rather than a duplicate table.
  if (collection === 'inbox') return inboxRoute(ctx, url);

  // The workflow runtime router owns only the exact approval-delegations
  // collection; its own table rejects unknown subpaths and methods without
  // widening the mount.
  if (collection === 'approval-delegations') {
    return workflowRuntimeRoute(ctx, url).then((response) => response ?? missing());
  }

  // Ticket automation rules: GET /automation, PUT /automation/draft,
  // GET /automation/preview, POST /automation/publish and /automation/scan.
  if (collection === 'automation' && id === 'draflow') return draflowRoute(ctx, path);
  if (collection === 'automation') return automationRoute(ctx, url, path);

  // Reply templates: GET/POST /reply-templates, GET /reply-templates/stale,
  // GET/PATCH /reply-templates/:id and GET /reply-templates/:id/insert.
  if (collection === 'reply-templates') return replyTemplateRoute(ctx, url, path);

  // Onboarding/offboarding task templates (admin): GET /fulfillment-templates,
  // GET/PUT /fulfillment-templates/:itemId.
  if (collection === 'fulfillment-templates') return fulfillmentTemplateRoute(ctx, path);

  // SaaS license ledger: GET/POST /licenses, GET/PATCH /licenses/:id,
  // POST /licenses/:id/seats and /licenses/:id/seats/:seatId/release.
  if (collection === 'licenses') return licenseRoute(ctx, url, path) ?? missing();

  // Outage announcements: GET/POST /outages, GET/PATCH /outages/:id,
  // POST /outages/:id/updates, /tickets, /report and /tickets/:ticketId/unlink.
  if (collection === 'outages') return outageRoute(ctx, url, path) ?? missing();

  // Scheduled tickets: GET/POST /schedules, GET/PATCH /schedules/:id,
  // POST /schedules/:id/run and the periodic POST /schedules/scan.
  if (collection === 'schedules') return scheduleRoute(ctx, url, path) ?? missing();
  if (collection === 'absences') return absenceRoute(ctx, url, path) ?? missing();
  if (collection === 'oncall') return oncallRoute(ctx, path) ?? missing();

  // Satisfaction surveys and monthly reports: POST /tickets/:id/survey,
  // GET/POST /reports/monthly, POST /reports/monthly/scan and
  // GET/PUT /reports/monthly/recipients[/:userId].
  if (collection === 'tickets' && path.length === 3 && id !== undefined && uuid.test(id)
    && action === 'survey' && method === 'POST') {
    return surveyAnswer(ctx, id);
  }
  if (collection === 'reports') return monthlyRoute(ctx, url, path) ?? missing();

  if (collection === 'changes' && path.length === 3 && id !== undefined && uuid.test(id)
    && action === 'impacts' && method === 'GET') {
    return changeImpacts(ctx, id, url);
  }

  if (collection === 'assets') {
    if (path.length === 1) {
      if (method === 'GET') return assetList(ctx, url);
      if (method === 'POST') return assetCreate(ctx);
      return undefined;
    }
    if (path.length === 2 && id === 'summary' && method === 'GET') return assetSummary(ctx);
    if (path.length === 2 && id === 'options' && method === 'GET') return assetOptions(ctx, url);
    if (path.length === 2 && id === 'suggest' && method === 'GET') return assetSuggest(ctx, url);
    if (path.length === 2 && id === 'renewals' && method === 'GET') return assetRenewals(ctx, url);
    if (path.length === 2 && id === 'import' && method === 'POST') return assetImport(ctx);
    if (path.length === 3 && id === 'import' && action === 'preview' && method === 'POST') {
      return assetImportPreview(ctx);
    }
    if (path.length === 2 && id !== undefined && uuid.test(id)) {
      if (method === 'GET') return assetRead(ctx, id);
      if (method === 'PATCH') return assetUpdate(ctx, id);
      return undefined;
    }
    if (path.length === 3 && id !== undefined && uuid.test(id)) {
      if (action === 'contracts') {
        if (method === 'GET') return assetContracts(ctx, id);
        if (method === 'POST') return assetContractCreate(ctx, id);
      }
      if (action === 'relations') {
        if (method === 'GET') return assetRelations(ctx, id, url);
        if (method === 'POST') return assetRelationCreate(ctx, id);
        if (method === 'DELETE') return assetRelationUnlink(ctx, id);
      }
      if ((action === 'assign' || action === 'assignment') && method === 'POST') return assetAssign(ctx, id);
      if (action === 'tickets' && method === 'POST') return assetLinkTicket(ctx, id);
      if (action === 'unlink' && method === 'POST') return assetUnlinkTicket(ctx, id);
    }
    if (path.length === 4 && id !== undefined && uuid.test(id)
      && action === 'contracts' && detail !== undefined && uuid.test(detail)
      && method === 'PATCH') {
      return assetContractUpdate(ctx, id, detail);
    }
    if (path.length === 4 && id !== undefined && uuid.test(id)
      && action === 'relations' && detail === 'unlink' && method === 'POST') {
      return assetRelationUnlink(ctx, id);
    }
    if (path.length === 4 && id !== undefined && uuid.test(id)
      && action === 'tickets' && detail === 'unlink' && method === 'POST') {
      return assetUnlinkTicket(ctx, id);
    }
    return undefined;
  }

  if (collection === 'tickets' && id !== undefined && uuid.test(id)) {
    if (path.length === 3 && action === 'assets' && method === 'GET') return ticketAssets(ctx, id);
    if (path.length === 3 && action === 'sla' && method === 'GET') return ticketSlaRead(ctx, id);
    if (path.length === 3 && action === 'automation' && method === 'GET') return ticketAutomationRuns(ctx, id);
    if (path.length === 3 && action === 'route' && method === 'POST') return routeTicketByCategory(ctx, id);
    if (path.length === 3 && action === 'sla' && method === 'POST') {
      return ticketSlaTicketAlertScan(ctx, id);
    }
    if (path.length === 4 && action === 'sla' && detail === 'alerts' && method === 'POST') {
      return ticketSlaTicketAlertScan(ctx, id);
    }
    if (path.length === 5 && action === 'sla' && detail === 'alerts' && subaction === 'scan'
      && method === 'POST') {
      return ticketSlaTicketAlertScan(ctx, id);
    }
    return undefined;
  }

  if (collection === 'sla') {
    if (path.length === 2 && id === 'alerts' && method === 'GET') return ticketSlaAlerts(ctx, url);
    if (path.length === 3 && id === 'alerts' && action === 'scan' && method === 'POST') {
      return ticketSlaAlertScan(ctx);
    }
    if (path.length === 2 && id === 'settings') {
      if (method === 'GET') return ticketSlaSettingsRead(ctx);
      if (method === 'PATCH') return ticketSlaSettingsUpdate(ctx);
      return undefined;
    }
    if (path.length === 3 && id === 'policies' && action !== undefined && slaPolicyNumberPattern.test(action)
      && method === 'PATCH') {
      return ticketSlaPolicyUpdate(ctx, action);
    }
    if (path.length === 3 && id === 'routes' && action !== undefined
      && (categories as readonly string[]).includes(action)) {
      if (method === 'GET') return ticketCategoryRouteRead(ctx, action);
      if (method === 'PATCH') return ticketSlaRouteUpdate(ctx, action);
    }
    return undefined;
  }

  return undefined;
}
