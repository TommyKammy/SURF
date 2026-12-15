/**
 * Stage 2 desk module entry point.
 *
 * src/index.ts (owned by the shell integration workstream) only needs:
 *   import { deskRoute } from './desk.js';
 *   ... return deskRoute(ctx, url) ?? moduleRoute(ctx, url) ?? missing();
 * All existing /tickets and /articles routes stay in place; ticketList and
 * viewTicket expose the label, queue, merge and citation fields added here.
 */
import { uuid } from './http.js';
import { handoverOptions, handover, relatedCandidates, updateRelation } from './ticket-transfer.js';
import type { Context } from './store.js';
import { articleDraftFromTicket, articleVersionRead, draftList, draftRead, draftReview,
  draftSave, draftSubmit, reviewQueue, reviewerOptions } from './desk-articles.js';
import { labelCreate, labelList, ticketLabelsUpdate } from './desk-labels.js';
import { ticketMergeRecords } from './desk-merge-records.js';
import { deskQueues, mergeConfirm, mergePreview, ticketAccept, ticketResolution } from './desk-tickets.js';

export { articleDraftFromTicket, articleVersionRead, draftList, draftRead, draftReview,
  draftSave, draftSubmit, reviewQueue, reviewerOptions } from './desk-articles.js';
export { labelColor, labelCreate, labelIdFor, labelList, ticketLabelsUpdate } from './desk-labels.js';
export { ticketMergeRecords } from './desk-merge-records.js';
export { deskQueues, mergeConfirm, mergePreview, ticketAccept, ticketResolution } from './desk-tickets.js';

const prefix = '/api/v1/';

export function deskRoute(ctx: Context, url: URL): Response | Promise<Response> | undefined {
  if (!url.pathname.startsWith(prefix)) return undefined;
  const path = url.pathname.slice(prefix.length).split('/');
  if (path.some((part) => part === '')) return undefined;
  const [collection, id, action, detail, subaction] = path;
  const method = ctx.request.method;

  if (collection === 'desk') {
    if (path.length === 2 && id === 'queues' && method === 'GET') return deskQueues(ctx);
    if (path.length === 2 && id === 'labels') {
      if (method === 'GET') return labelList(ctx);
      if (method === 'POST') return labelCreate(ctx);
      return undefined;
    }
    if (path.length === 2 && id === 'article-drafts') {
      if (method === 'GET') return draftList(ctx, url);
      if (method === 'POST') return draftSave(ctx);
      return undefined;
    }
    if (path.length === 2 && id === 'article-reviews' && method === 'GET') return reviewQueue(ctx, url);
    if (path.length === 2 && id === 'reviewers' && method === 'GET') return reviewerOptions(ctx);
    if (path.length === 3 && id === 'article-drafts' && action !== undefined && uuid.test(action)) {
      if (method === 'GET') return draftRead(ctx, action);
      if (method === 'PATCH') return draftSave(ctx, action);
      return undefined;
    }
    if (path.length === 4 && id === 'article-drafts' && action !== undefined && uuid.test(action)) {
      if (detail === 'submit' && method === 'POST') return draftSubmit(ctx, action);
      if (detail === 'review' && method === 'POST') return draftReview(ctx, action);
      return undefined;
    }
    if (path.length === 3 && id === 'article-reviews' && action !== undefined && uuid.test(action)
      && method === 'POST') {
      return draftReview(ctx, action);
    }
    if (path.length === 5 && id === 'articles' && action !== undefined
      && detail === 'versions' && subaction !== undefined && method === 'GET') {
      return articleVersionRead(ctx, action, subaction);
    }
    return undefined;
  }

  if (collection === 'tickets' && id !== undefined && uuid.test(id)) {
    if (ctx.company?.intake && path.length === 3) {
      if (action === 'handover' && method === 'GET') return handoverOptions(ctx,id);
      if (action === 'handover' && method === 'POST') return handover(ctx,id);
      if (action === 'related' && method === 'GET') return relatedCandidates(ctx,id,url);
      if (action === 'related' && method === 'POST') return updateRelation(ctx,id,false);
      if (action === 'related' && method === 'DELETE') return updateRelation(ctx,id,true);
    }
    if (path.length === 3 && action === 'accept' && method === 'POST') return ticketAccept(ctx, id);
    if (path.length === 3 && action === 'resolution' && method === 'POST') return ticketResolution(ctx, id);
    if (path.length === 3 && action === 'labels' && method === 'PATCH') return ticketLabelsUpdate(ctx, id);
    if (path.length === 3 && action === 'merge-records' && method === 'GET') return ticketMergeRecords(ctx, id);
    if (path.length === 3 && action === 'merge') {
      if (method === 'GET') return mergePreview(ctx, id, url);
      if (method === 'POST') return mergeConfirm(ctx, id);
      return undefined;
    }
    if (path.length === 3 && action === 'article-draft' && method === 'POST') {
      return articleDraftFromTicket(ctx, id);
    }
  }
  return undefined;
}
