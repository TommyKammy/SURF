import type { Entrypoint } from '../entrypoints.js';
import { uuid } from '../http.js';
import type { Context } from '../store.js';
import { aiPreferencesRead, aiPreferencesUpdate, aiSearch } from './ai.js';
import { integrationConnectionUpdate, integrationDashboard } from './dashboard.js';
import { chatThreads } from './chat.js';
import { inboundEmail } from './email.js';
import { idpExchange, idpIssueAssertion, idpReadSession, idpRevoke } from './idp.js';
import {
  integrationDeliveryRetry, integrationDeliveries, processIntegrationDelivery,
} from './messaging.js';
import { scimSync } from './scim.js';
import type { Db } from './shared.js';
import { runIntegrationContractTests } from './tests.js';
import {
  integrationJobCreate, integrationJobRetry, integrationJobs, processIntegrationJobs,
} from './workforce.js';

const prefix = '/api/v1/integrations';
export const sourcePattern = /^(?:idp-oidc|scim-okta|scim-entra|email|slack|teams|okta|entra|asset-sync|ai-kb)$/;

function rewritten(ctx: Context, body: Record<string, unknown>) {
  const headers = new Headers(ctx.request.headers);
  headers.set('content-type', 'application/json');
  return {
    ...ctx,
    request: new Request(ctx.request.url, {
      method: ctx.request.method,
      headers,
      body: JSON.stringify(body),
    }),
  };
}

/**
 * Authenticated integration routes. They deliberately sit beside the existing
 * core dispatcher so they can reuse the canonical actor/session authorization
 * without importing stage 6 into the current Worker entry until the final
 * wiring step is approved.
 */
export function integrationRoute(ctx: Context, url: URL): Response | Promise<Response> | undefined {
  if (!url.pathname.startsWith(prefix)) return undefined;
  const rest = url.pathname.slice(prefix.length);
  if (rest !== '' && !rest.startsWith('/')) return undefined;
  const parts = rest.split('/').filter(Boolean);
  const method = ctx.request.method;

  if (parts.length === 0 && method === 'GET') return integrationDashboard(ctx);

  if (parts.length === 2 && parts[0] === 'connections' && sourcePattern.test(parts[1]) && method === 'PATCH') {
    return integrationConnectionUpdate(ctx, parts[1]);
  }

  if (parts[0] === 'tests') {
    if (parts.length === 1 && method === 'POST') return runIntegrationContractTests(ctx);
    if (parts.length === 2 && sourcePattern.test(parts[1]) && method === 'POST') {
      return runIntegrationContractTests(rewritten(ctx, { sources: [parts[1]] }));
    }
    return undefined;
  }

  if (parts.length === 3 && parts[0] === 'scim' && sourcePattern.test(parts[1])
    && parts[2] === 'sync' && method === 'POST') {
    return scimSync(ctx, parts[1]);
  }

  if (parts.length === 2 && parts[0] === 'email' && parts[1] === 'inbound' && method === 'POST') {
    return inboundEmail(ctx);
  }

  if (parts.length === 2 && parts[0] === 'chat' && parts[1] === 'threads' && method === 'GET') {
    return chatThreads(ctx, url);
  }

  if (parts[0] === 'deliveries') {
    if (parts.length === 1 && method === 'GET') return integrationDeliveries(ctx, url);
    if (parts.length === 2 && parts[1] === 'process' && method === 'POST') return processIntegrationDelivery(ctx);
    if (parts.length === 3 && uuid.test(parts[1]) && parts[2] === 'retry' && method === 'POST') {
      return integrationDeliveryRetry(ctx, parts[1]);
    }
    return undefined;
  }

  if (parts.length === 1 && parts[0] === 'jobs') {
    if (method === 'GET') return integrationJobs(ctx, url);
    if (method === 'POST') return processIntegrationJobs(ctx);
    return undefined;
  }
  if (parts.length === 2 && parts[1] === 'jobs') {
    if (parts[0] === 'okta' || parts[0] === 'entra' || parts[0] === 'asset-sync') {
      if (method === 'POST') return integrationJobCreate(ctx, parts[0]);
      if (method === 'GET') {
        const next = new URL(url);
        next.searchParams.set('source', parts[0]);
        return integrationJobs(ctx, next);
      }
    }
    return undefined;
  }
  if (parts.length === 3 && parts[0] === 'jobs' && uuid.test(parts[1]) && parts[2] === 'retry'
    && method === 'POST') {
    return integrationJobRetry(ctx, parts[1]);
  }
  if (parts.length === 3 && ['okta', 'entra', 'asset-sync'].includes(parts[0])
    && parts[1] === 'jobs' && parts[2] === 'process' && method === 'POST') {
    return processIntegrationJobs(rewritten(ctx, { source: parts[0] }));
  }
  if (parts.length === 2 && parts[0] === 'jobs' && parts[1] === 'process' && method === 'POST') {
    return processIntegrationJobs(ctx);
  }

  if (parts.length === 2 && parts[0] === 'ai') {
    if (parts[1] === 'preferences' && method === 'GET') return aiPreferencesRead(ctx);
    if (parts[1] === 'preferences' && method === 'PATCH') return aiPreferencesUpdate(ctx);
    if (parts[1] === 'search' && method === 'POST') return aiSearch(ctx);
    return undefined;
  }

  if (parts.length === 2 && parts[0] === 'idp' && parts[1] === 'assertions' && method === 'POST') {
    return idpIssueAssertion(ctx);
  }

  return undefined;
}

/**
 * OIDC exchange and the integration-only session cookie are deliberately
 * routed without the existing surf_session actor. They never create or read a
 * core session, so an IdP callback cannot become a business-API login.
 */
export async function integrationAnonymousRoute(request: Request, db: Db, url: URL, entry?: Entrypoint) {
  if (!url.pathname.startsWith(prefix)) return undefined;
  const rest = url.pathname.slice(prefix.length);
  if (rest !== '' && !rest.startsWith('/')) return undefined;
  const parts = rest.split('/').filter(Boolean);
  const method = request.method;
  if (parts.length !== 2 || parts[0] !== 'idp') return undefined;
  if (parts[1] === 'exchange' && method === 'POST') {
    // Exchange has no core actor and cannot call fromRoute's session lookup.
    return idpExchange(request, db, entry);
  }
  if (parts[1] === 'session' && method === 'GET') return idpReadSession(request, db, entry);
  if (parts[1] === 'revoke' && method === 'POST') return idpRevoke(request, db, entry);
  return undefined;
}
