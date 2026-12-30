import { api, confirmDetailFallback, dom, errorMessage, hideDetail, notify, openDialog, sessionExpired, showDetail, showDetailError, state, update } from '../core.js';
import { submit } from '../submit.js';
import {
  createArticleSuggestionController, intakeSuggestionTerm, isComposingInput,
} from '../article-suggestions.js';
import { authorizationKey, createTicketCache, filterKey, listKey } from '../tickets-cache.js';
import { categories, escape as e, getLanguage, locale, number, options, statuses, t, time } from '../ui.js';
import { expandTemplate } from '../reply-template-vars.js';
import { header, newTicket } from '../views/common.js';
import { articleLinks, articleEditor } from '../views/knowledge.js';
import * as view from '../views/tickets.js';
import { bindAdvice } from '../views/intake-advice.js';
import { acknowledgeTeamsReply, bindTeamsCases } from '../views/teams-cases.js';
import { bindIntake, bindClassification } from '../views/incident-intake.js';
import { withoutAgoLabels } from '../views/people.js';

let assetsUiPromise;
function assetsUi() {
  assetsUiPromise ??= import('../assets-ui.js');
  return assetsUiPromise;
}

let slaUiPromise;
function slaUi() {
  slaUiPromise ??= import('../sla-ui.js');
  return slaUiPromise;
}

let attachmentsUiPromise;
function attachmentsUi() {
  attachmentsUiPromise ??= import('../attachments-ui.js');
  return attachmentsUiPromise;
}

let deliveryUiPromise;
function deliveryUi() {
  deliveryUiPromise ??= import('../delivery-ui.js');
  return deliveryUiPromise;
}

let mergePreview = null;
let mergeCandidates = [];
let suggestionController = null;
let suggestionForm = null;
const cache = createTicketCache();
let detailRequest;
let detailSequence = 0;
let listRefreshTimer;
// Settles when the scheduled list refresh has finished or been dropped. The
// view counts read every open deadline and the local D1 serves one query at a
// time, so they are asked for only after the list.
let listRefreshIdle = Promise.resolve();
let endListRefresh = () => {};
let listRefreshController;
let listRefreshing = 0;
let listRefreshScheduled = false;
let listRevalidationSeq = 0;
let listRevalidationAbort = null;
let currentListQuery = null;
let viewCountQuery = null;
let currentViewCountQuery = null;
let viewCountsSeq = 0;
// The displayed page count outlives the short list cache TTL so post-bulk
// refreshes still re-fetch the pages the reader had expanded.
let displayedListKey = '';
let displayedListPages = 1;
let displayedTicketIndex = new Map();
// Unsent reply text per ticket. A status or priority change re-renders the
// detail pane, so the composer is rebuilt from here rather than lost. It lives
// only in this tab's memory.
const replyDrafts = new Map();
const replyDraftKey = (id) => JSON.stringify([authorizationKey(state.user), id]);
let teamsReplayKey = null;
let conversationData = null;
let conversationTimeline = null;
let timelineGeneration = 0;
let savedListPosition = null;
const citationLoads = new WeakMap();
// Where a picked reply template goes in the reply box: the ticket and the
// text range it replaces (the "/" that opened the picker, or the selection).
let templateInsertion = null;
let templatePickSeq = 0;
let templateSearchTimer = 0;
let templateSearchSeq = 0;
let detailListPosition = null;
const quickForms = new WeakMap();
const bulkSelected = new Set();
let bulkBusy = false;
let bulkRunToken = 0;
let staleAction = null;
let pendingClose = null;
// Set while the list reload after a bulk action is in flight, so opening a
// detail row on the same page does not abort that reload.
let postBulkRefresh = null;
const refreshSuperseded = Symbol('refresh-superseded');
let inlineRefreshAbort = null;
let inlineRefreshToken = 0;
const extrasAlerts = new WeakMap();
// Assist and copilot hosts that already have a controller. A status change can
// come before the first load gets to them; two controllers would overwrite
// what the agent is editing.
const mountedHosts = new WeakSet();

function failed(result) {
  return result instanceof Error;
}

function isAbort(error) {
  return state.signal.aborted || error?.name === 'AbortError';
}

function abortFailure() {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function listBusy() {
  return listRefreshing > 0 || listRefreshScheduled;
}

function resetDisplayedPagesIfChanged(user, search) {
  const key = listKey(user, search);
  if (key !== displayedListKey) {
    displayedListKey = key;
    displayedListPages = 1;
    displayedTicketIndex = new Map();
  }
}

function indexDisplayedTickets(tickets) {
  if (!Array.isArray(tickets)) return;
  displayedTicketIndex = new Map(tickets.filter(Boolean).map((ticket) => [ticket.id, ticket]));
}

function rememberDisplayedPages(user, search, pages) {
  const key = listKey(user, search);
  if (key !== displayedListKey) {
    displayedListKey = key;
    displayedListPages = 1;
  }
  displayedListPages = Math.max(1, Number(pages) || 1);
}

function activeDisplayedPages(user, search) {
  return listKey(user, search) === displayedListKey ? Math.max(1, displayedListPages) : 1;
}

function isAccessLost(error) {
  return [400, 401, 403, 404].includes(error?.status);
}

function clearAccessLostList(route, generation, query, expected) {
  // A continuation can outlive a cookie change made in another tab. Only the
  // still-current route, cache generation and filter may clear their own view;
  // a late rejection from a replaced list must not wipe the new session.
  if (state.loadingSession || state.signal.aborted || state.page !== route
    || currentListQuery !== query || cache.generation !== generation
    || filterKey(query.search) !== expected
    || authorizationKey(state.user) !== authorizationKey(query.user)) return false;
  cancelDetail();
  clearListRefresh();
  cache.clear();
  currentListQuery = null;
  savedListPosition = null;
  detailListPosition = null;
  state.current = null;
  hideDetail();
  document.querySelector('#main [data-ticket-list]')?.replaceChildren();
  void Promise.resolve(sessionExpired()).catch((error) => console.error(error));
  return true;
}

function staff() {
  return state.user?.role !== 'requester';
}

async function loadNavigation(signal) {
  if (!staff()) return { groups: [], labels: [] };
  const [queues, labels] = await Promise.all([
    api('desk/queues', { signal }).catch((error) => error),
    api('desk/labels', { signal }).catch((error) => error),
  ]);
  for (const result of [queues, labels]) {
    if (result instanceof Error && result.status === 401) throw result;
  }
  return {
    groups: queues instanceof Error ? [] : (queues.groups ?? []),
    labels: labels instanceof Error ? [] : (labels.labels ?? []),
  };
}

async function citationArticles(signal) {
  if (!staff()) return [];
  try {
    const data = await api('articles', { signal });
    return data.articles ?? [];
  } catch (error) {
    if (isAbort(error) || error.status === 401) throw error;
    // Definitive client responses mean there are no choices to show. Network
    // and server failures stay retryable so a transient failure is not
    // mistaken for an unavailable article.
    if ([400, 403, 404, 410].includes(error.status)) return [];
    throw error;
  }
}

async function citationFromParams(params, signal) {
  const raw = params.get('cite');
  if (!raw) return null;
  const [articleId, versionValue] = raw.split(':');
  const version = Number(versionValue);
  if (!articleId || !Number.isInteger(version) || version < 1) return null;
  try {
    const data = await api(`desk/articles/${encodeURIComponent(articleId)}/versions/${version}`, { signal });
    return { articleId, version, title: data.article?.title ?? '' };
  } catch (error) {
    if (isAbort(error) || error.status === 401) throw error;
    if ([400, 403, 404, 410].includes(error.status)) return null;
    throw error;
  }
}

async function detailContext(params, signal) {
  const [articles, citation] = await Promise.all([
    citationArticles(signal),
    citationFromParams(params, signal),
  ]);
  return { articles, citation };
}

function rememberConversation(ticket, replies, conversationPage, user) {
  for (const reply of replies || []) {
    if (reply.teamsReceipt) void acknowledgeTeamsReply(user,ticket.id,reply);
  }
  conversationData = {
    ticketId: ticket.id,
    replies: Array.isArray(replies) ? replies.slice(0, 100) : [],
    nextCursor: conversationPage?.nextCursor ?? null,
    viewerKey: authorizationKey(user),
    language: getLanguage(),
  };
}

function destroyConversationTimeline() {
  timelineGeneration += 1;
  try { conversationTimeline?.destroy(); } catch (error) { console.error(error); }
  conversationTimeline = null;
}

function resetConversation() {
  destroyConversationTimeline();
  conversationData = null;
}

function cancelInlineRefresh() {
  inlineRefreshToken += 1;
  inlineRefreshAbort?.abort();
  inlineRefreshAbort = null;
}

// Also called by the shell when Esc or back closes the pane, so a detail
// still loading cannot reopen it when its response arrives.
export function cancelDetail() {
  resetConversation();
  detailSequence += 1;
  detailRequest?.abort();
  detailRequest = null;
  cancelInlineRefresh();
}

function clearListRefresh() {
  if (listRefreshTimer) {
    clearTimeout(listRefreshTimer);
    listRefreshTimer = null;
  }
  listRefreshScheduled = false;
  listRefreshController?.abort();
  listRefreshController = null;
  endListRefresh();
}

async function verifyUser(signal) {
  let data;
  try {
    data = await api('me', { signal });
  } catch (error) {
    if (error.status === 401) cache.clear();
    throw error;
  }
  const current = data.user;
  if (!current) return null;
  if (authorizationKey(current) !== authorizationKey(state.user)) {
    cache.clear();
    sessionExpired();
    return null;
  }
  state.user = current;
  return current;
}

// Ticket reads return the actor they already authorized. Reusing that actor
// removes a second /me request from every detail open while still comparing
// authz_version before any cached row is trusted.
function adoptViewer(viewer) {
  if (!viewer) return null;
  if (authorizationKey(viewer) !== authorizationKey(state.user)) {
    cache.clear();
    sessionExpired();
    return null;
  }
  state.user = { ...state.user, ...viewer };
  return state.user;
}

function watchAuthorization(signal) {
  let checking = false;
  const check = async () => {
    if (checking || signal.aborted || document.visibilityState === 'hidden') return;
    checking = true;
    const previous = state.current;
    try {
      const viewer = await verifyUser(signal);
      // A handover can revoke access without changing the user's role or
      // memberships. Recheck both the open record and its visible links.
      if (!viewer?.incident_intake || !previous?.can_manage || previous !== state.current || signal.aborted) return;
      const {ticket} = await api('tickets/'+encodeURIComponent(previous.id),{signal});
      if (signal.aborted || previous !== state.current) return;
      if (!ticket.can_manage) return assignmentChanged(previous.id,true);
      if (ticket.group_id !== previous.group_id || ticket.assignee_id !== previous.assignee_id ||
          JSON.stringify(ticket.related) !== JSON.stringify(previous.related)) {
        cache.invalidateLists();
        await update(t('チケットを更新しました。'));
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401) sessionExpired();
      else if (previous?.can_manage && previous === state.current && [403,404].includes(error.status)) {
        assignmentChanged(previous.id,true);
      }
    } finally {
      checking = false;
    }
  };
  window.addEventListener('focus', check, { signal });
  document.addEventListener('visibilitychange', check, { signal });
}

function listQuery(params, navigation) {
  const queue = params.get('queue') ?? 'all';
  let groupId = params.get('groupId') ?? '';
  if (staff() && ['group', 'unassigned'].includes(queue) && !groupId) groupId = navigation.groups[0]?.id ?? '';
  const search = new URLSearchParams();
  for (const key of ['q', 'status', 'category', 'kind', 'priority', 'due', 'dueState', 'dueWithin', 'label']) {
    if (params.get(key)) search.set(key, params.get(key));
  }
  if (queue !== 'all') search.set('queue', queue);
  if (groupId) search.set('groupId', groupId);
  return { queue, groupId, search };
}

function extrasPlaceholder() {
  return `<div data-ticket-extras><p class="loading" role="status">${e(t('読み込み中…'))}</p></div>`;
}

function ticketRef(ticket) {
  return ticket && ticket.number != null ? number(ticket.number, ticket.kind) : '';
}

// Task information arrives beside the ticket in the detail payload.
function withTasks(detail) {
  if (!detail?.ticket) return detail;
  const info = { tasks: detail.tasks, summary: detail.task_summary, task: detail.task, block: detail.resolution_block };
  detail.ticket.fulfillment = info.tasks || info.task ? info : null;
  detail.ticket.outage = detail.outage ?? null;
  return detail;
}

function detailBody(ticket, replies, truncated, user, params, conversationPage) {
  rememberConversation(ticket, replies, conversationPage, user);
  return view.ticketPanel(ticket, replies, truncated, user, {
    articles: [], citation: null, auditor: Boolean(state.auditor?.granted),
    draft: replyDrafts.get(replyDraftKey(ticket.id)),
    hideActionBar: true,
  }) + extrasPlaceholder();
}

function detailStatus(ticket, user) {
  return view.ticketActionBar(ticket, user, { auditor: Boolean(state.auditor?.granted) });
}

function applyCitationContext(root, context, loadState) {
  const select = root?.querySelector('[data-ticket-citation]');
  if (!select || !context) return false;
  if (select.form?.dataset.assistId) return true; // do not replace the draft's pinned citation
  const previous = select.value;
  const previousLabel = select.selectedOptions[0]?.text ?? '';
  const requested = context.citation?.articleId && context.citation?.version
    ? `${context.citation.articleId}:${context.citation.version}`
    : '';
  select.innerHTML = view.citationOptions(context.articles, context.citation);
  // The first explicit load starts with the blank placeholder selected. Keep
  // the requested version unless the user has already chosen or cleared one.
  const keepCurrent = Boolean(loadState?.touched || select.dataset.citationTouched || previous);
  const desired = keepCurrent ? previous : requested;
  if (desired && ![...select.options].some((option) => option.value === desired)) {
    select.add(new Option(previousLabel || desired, desired));
  }
  if ([...select.options].some((option) => option.value === desired)) {
    select.value = desired;
  } else if (!keepCurrent && requested) {
    select.value = '';
  }
  return true;
}

// The article list is only needed when the reply form is actually used (or a
// citation was explicitly requested). Loading it on first focus keeps it out
// of the ordinary right-detail request set without removing the control.
function bindCitationContext(root, params, signal, isCurrent) {
  const select = root?.querySelector('[data-ticket-citation]');
  if (!select || select.dataset.citationBound) return;
  select.dataset.citationBound = '1';
  const loadState = {
    explicit: Boolean(params.get('cite')) && !select.form?.dataset.assistId
      && !select.dataset.citationTouched && !select.value,
    loaded: false,
    pending: null,
    touched: Boolean(select.dataset.citationTouched || select.value),
    load: null,
  };
  citationLoads.set(select, loadState);
  select.addEventListener('change', () => {
    loadState.touched = true;
    select.dataset.citationTouched = '1';
    saveReplyDraft(select.form);
  }, { signal });
  const load = () => {
    if (loadState.loaded) return Promise.resolve(true);
    if (loadState.pending) return loadState.pending;
    const request = detailContext(params, signal)
      .then((context) => {
        if (signal.aborted || !isCurrent() || !select.isConnected) return false;
        if (!applyCitationContext(root, context, loadState)) return false;
        loadState.loaded = true;
        return true;
      })
      .catch((error) => {
        if (!isAbort(error)) {
          if (error.status === 401) sessionExpired();
          else console.error(error);
        }
        return false;
      })
      .finally(() => {
        if (loadState.pending === request) loadState.pending = null;
      });
    loadState.pending = request;
    return request;
  };
  loadState.load = load;
  select.addEventListener('focus', load, { signal });
  select.addEventListener('pointerdown', load, { signal });
  if (loadState.explicit) void load();
}

function selectRow(id) {
  document.querySelectorAll('#main [data-row-id]').forEach((row) => {
    const selected = row.dataset.rowId === id;
    row.classList.toggle('selected', selected);
    const trigger = row.querySelector('[data-open]');
    if (trigger) trigger.setAttribute('aria-expanded', String(selected));
  });
}

function bulkBarEl() {
  return document.querySelector('#main [data-bulk-bar]');
}

function bulkTickets() {
  const query = currentListQuery;
  const list = query ? cache.getList(query.user, query.search) : null;
  return Array.isArray(list?.tickets) ? list.tickets : [];
}

function ticketForBulk(id) {
  return displayedTicketIndex.get(id)
    ?? bulkTickets().find((ticket) => ticket.id === id)
    ?? { id, number: null, kind: 'incident', title: id };
}

function bulkRef(ticket) {
  return ticket?.number != null ? number(ticket.number, ticket.kind) : String(ticket?.id ?? '');
}

function syncBulkUi() {
  const bar = bulkBarEl();
  if (!bar) return;
  const count = bulkSelected.size;
  bar.hidden = count === 0 && !bulkBusy;
  const countEl = bar.querySelector('[data-bulk-count]');
  if (countEl) countEl.textContent = t('{count} 件選択中').replace('{count}', String(count));
  const checkAll = document.querySelector('#main [data-bulk-all]');
  if (checkAll) {
    const visible = [...document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]')];
    const checkedCount = visible.filter((box) => bulkSelected.has(box.dataset.bulkCheck)).length;
    checkAll.checked = visible.length > 0 && checkedCount === visible.length;
    checkAll.indeterminate = checkedCount > 0 && checkedCount < visible.length;
  }
  const locked = bulkBusy || listBusy();
  for (const control of bar.querySelectorAll('select, button')) {
    control.disabled = locked || count === 0;
  }
  for (const box of document.querySelectorAll('[data-bulk-check], [data-bulk-all]')) {
    box.disabled = locked;
  }
  if (bulkBusy) bar.setAttribute('aria-busy', 'true');
  else bar.removeAttribute('aria-busy');
}

function setBulkResult(message, isError = false) {
  const slot = document.querySelector('#main [data-bulk-result]');
  if (!slot) return;
  slot.textContent = message ?? '';
  slot.hidden = !message;
  slot.classList.toggle('error', Boolean(isError));
}

function clearBulkSelection() {
  bulkSelected.clear();
  for (const box of document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]')) box.checked = false;
  syncBulkUi();
}

function handleBulkChange(event) {
  const target = event.target;
  if ((bulkBusy || listBusy()) && target?.matches?.('[data-bulk-all], [data-bulk-check]')) return true;
  if (target?.matches?.('[data-bulk-all]')) {
    const boxes = [...document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]')];
    for (const box of boxes) {
      if (target.checked) bulkSelected.add(box.dataset.bulkCheck);
      else bulkSelected.delete(box.dataset.bulkCheck);
      box.checked = target.checked;
    }
    syncBulkUi();
    return true;
  }
  if (target?.matches?.('[data-bulk-check]')) {
    const id = target.dataset.bulkCheck;
    if (target.checked) bulkSelected.add(id);
    else bulkSelected.delete(id);
    syncBulkUi();
    return true;
  }
  return false;
}

function visibleBulkIds() {
  return new Set([...document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]')]
    .map((box) => box.dataset.bulkCheck));
}

function pruneBulkSelection() {
  const visible = visibleBulkIds();
  for (const id of [...bulkSelected]) {
    if (!visible.has(id)) bulkSelected.delete(id);
  }
}

function pruneAndSyncBulkUi() {
  pruneBulkSelection();
  syncBulkUi();
}

function bulkStatusFor(ticket, value) {
  if (ticket.incident_state) return value;
  return ({ working: 'open', waiting_user: 'pending', waiting_vendor: 'pending' })[value] ?? value;
}

async function refreshAfterBulk(failedIds, success, successIds, signal, stillActive) {
  if (!stillActive() || signal.aborted) return false;
  const query = currentListQuery;
  if (!query) return true;
  const openId = state.detailRecordId;
  // Re-read the displayed pages instead of clearing the list cache so a
  // cursor/expanded page stays in place; failed IDs not visible after the
  // refresh are pruned below and never mutated by a later bulk action.
  clearListRefresh();
  let settleBulk;
  const done = new Promise((resolve) => { settleBulk = resolve; });
  const refresh = { key: listKey(query.user, query.search), done };
  const refreshStartSeq = listRevalidationSeq;
  postBulkRefresh = refresh;
  let refreshed = null;
  try {
    refreshed = await refreshList(query.user, query.search, signal, () => stillActive(), { throwAbort: true });
  } catch (error) {
    if (error?.name === 'AbortError' || signal.aborted || !stillActive()) return false;
    throw error;
  } finally {
    if (postBulkRefresh === refresh) postBulkRefresh = null;
    settleBulk();
  }
  if (!stillActive() || signal.aborted) return false;
  // A newer openDetail/revalidation owns the list now and may still have the
  // expanded pages hidden. Leave bulkSelected intact so its winning render can
  // reconcile selections once those rows are visible again.
  const superseded = refreshed === refreshSuperseded
    || listRevalidationSeq !== refreshStartSeq + 1;
  if (!superseded) {
    const visible = visibleBulkIds();
    bulkSelected.clear();
    for (const id of failedIds) {
      if (visible.has(id)) bulkSelected.add(id);
    }
    for (const box of document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]')) {
      box.checked = bulkSelected.has(box.dataset.bulkCheck);
    }
    syncBulkUi();
  }
  if (success > 0) {
    try {
      await refreshViewCounts(signal, true);
    } catch (error) {
      if (error?.name === 'AbortError' || signal.aborted || !stillActive()) return false;
      throw error;
    }
    if (!stillActive() || signal.aborted) return false;
    if (openId && successIds.includes(openId) && state.detailRecordId === openId) {
      await openDetail(openId);
      if (!stillActive() || signal.aborted) return false;
    }
  }
  return true;
}

async function runBulk(kind, value) {
  const signal = state.signal;
  const bar = bulkBarEl();
  if (bulkBusy || !bar || bulkSelected.size === 0 || signal.aborted || listBusy()) return true;
  pruneBulkSelection();
  syncBulkUi();
  if (bulkSelected.size === 0) return true;
  const token = ++bulkRunToken;
  const stillActive = () => token === bulkRunToken && !signal.aborted;
  const stopAborted = () => {
    if (token !== bulkRunToken) return;
    bulkBusy = false;
    const currentBar = bulkBarEl();
    if (currentBar) currentBar.removeAttribute('aria-busy');
    syncBulkUi();
  };
  const ids = [...bulkSelected];
  clearListRefresh();
  bulkBusy = true;
  bar.setAttribute('aria-busy', 'true');
  syncBulkUi();
  setBulkResult('');
  const failures = [];
  const successIds = [];
  let success = 0;
  try {
    for (const id of ids) {
      if (!stillActive()) return true;
      const item = ticketForBulk(id);
      try {
        if (kind === 'accept') {
          await api('tickets/' + encodeURIComponent(id) + '/accept', {
            method: 'POST', operation: crypto.randomUUID(), signal,
          });
        } else if (kind === 'status') {
          const detail = await api('tickets/' + encodeURIComponent(id), { signal });
          if (!stillActive()) return true;
          const ticket = detail?.ticket;
          if (!ticket) throw new Error(t('対象を表示できません。'));
          await api('tickets/' + encodeURIComponent(id), {
            method: 'PATCH', operation: crypto.randomUUID(), signal,
            payload: {
              version: ticket.version,
              status: bulkStatusFor(ticket, value),
              category: ticket.category,
              impact: Number(ticket.impact),
              urgency: Number(ticket.urgency),
              groupId: ticket.group_id,
              assigneeId: ticket.assignee_id ?? null,
              tags: ticket.tags ?? '',
            },
          });
        } else if (kind === 'label') {
          const detail = await api('tickets/' + encodeURIComponent(id), { signal });
          if (!stillActive()) return true;
          const ticket = detail?.ticket;
          if (!ticket) throw new Error(t('対象を表示できません。'));
          const currentIds = (ticket.labels ?? []).map((label) => label.id);
          if (!currentIds.includes(value)) {
            await api('tickets/' + encodeURIComponent(id) + '/labels', {
              method: 'PATCH', operation: crypto.randomUUID(), signal,
              payload: { version: ticket.version, addLabelIds: [value] },
            });
          }
        }
        if (!stillActive()) return true;
        success += 1;
        successIds.push(id);
      } catch (error) {
        if (!stillActive()) return true;
        if (error?.name === 'AbortError' || signal.aborted) {
          if (!signal.aborted && token === bulkRunToken) stopAborted();
          return true;
        }
        if (error.status === 401) throw error;
        failures.push({ id, ref: bulkRef(item), message: errorMessage(error) || error.message || String(error) });
      }
    }
  } catch (error) {
    if (!stillActive()) return true;
    if (error?.name === 'AbortError' || signal.aborted) {
      if (!signal.aborted && token === bulkRunToken) stopAborted();
      return true;
    }
    bulkBusy = false;
    const currentBar = bulkBarEl();
    if (currentBar) currentBar.removeAttribute('aria-busy');
    syncBulkUi();
    if (error.status === 401) return sessionExpired();
    throw error;
  }
  if (!stillActive()) return true;
  // Drop succeeded IDs before the reload awaits so an interaction during the
  // reload can never re-submit them.
  const succeededIds = new Set(successIds);
  for (const id of succeededIds) bulkSelected.delete(id);
  for (const box of document.querySelectorAll('#main [data-ticket-list] [data-bulk-check]')) {
    if (succeededIds.has(box.dataset.bulkCheck)) box.checked = false;
  }
  syncBulkUi();
  const failedIds = new Set(failures.map((entry) => entry.id));
  const refreshed = await refreshAfterBulk(failedIds, success, successIds, signal, stillActive);
  if (refreshed === false || !stillActive() || signal.aborted) {
    if (!signal.aborted && token === bulkRunToken) stopAborted();
    return true;
  }
  bulkBusy = false;
  const currentBar = bulkBarEl();
  if (currentBar) currentBar.removeAttribute('aria-busy');
  syncBulkUi();
  const summary = failures.length === 0
    ? t('{count} 件を更新しました').replace('{count}', String(success))
    : t('{ok} 件成功・{failed} 件失敗: {detail}')
        .replace('{ok}', String(success))
        .replace('{failed}', String(failures.length))
        .replace('{detail}', failures.map((entry) => `${entry.ref} (${entry.message})`).join(', '));
  setBulkResult(summary, failures.length > 0);
  notify(failures.length ? t('一部のチケットを更新できませんでした。') : summary);
  return true;
}

function quickInitial(ticket) {
  return {
    status: ticket.incident_state ?? ticket.status,
    groupId: ticket.group_id,
    assigneeId: ticket.assignee_id ?? '',
    impact: String(ticket.impact),
    urgency: String(ticket.urgency),
  };
}

function bindQuickForm(form, ticket, groups = [], agents = []) {
  if (!form) return;
  const existing = quickForms.get(form);
  quickForms.set(form, {
    ticket,
    groups,
    agents,
    initial: existing?.initial ?? quickInitial(ticket),
  });
  syncQuickForm(form);
}

function syncQuickForm(form) {
  const info = quickForms.get(form);
  if (!info) return;
  const submit = form.querySelector('[data-quick-submit]');
  if (!submit) return;
  const current = {
    status: form.elements.status?.value ?? '',
    groupId: form.elements.groupId?.value ?? '',
    assigneeId: form.elements.assigneeId?.value ?? '',
    impact: form.elements.impact?.value ?? '',
    urgency: form.elements.urgency?.value ?? '',
  };
  submit.disabled = Boolean(form.hasAttribute('aria-busy')) ||
    Object.keys(current).every((key) => current[key] === info.initial[key]);
}

function quickState(form) {
  const existing = quickForms.get(form);
  if (existing) return existing;
  const ticket = state.current;
  if (!ticket) return null;
  const info = { ticket, groups: [], agents: [], initial: quickInitial(ticket) };
  quickForms.set(form, info);
  return info;
}

// Populate the already mounted quick form in place so a delayed
// assignment-options response never replaces the form node, its handlers or
// edits the user made while it was loading.
function populateQuickAssignment(root, ticket, assignmentOptions) {
  const form = root?.querySelector('#quick-manage-ticket');
  if (!form || form.dataset.ticketId !== String(ticket.id)) return;
  const groups = assignmentOptions?.groups ?? [];
  const agents = assignmentOptions?.agents ?? [];
  const wasLoading = form.hasAttribute('data-assignment-loading');
  const current = {
    status: form.elements.status?.value ?? (ticket.incident_state ?? ticket.status),
    groupId: form.elements.groupId?.value || ticket.group_id,
    assigneeId: form.elements.assigneeId?.value ?? (ticket.assignee_id ?? ''),
    impact: form.elements.impact?.value ?? String(ticket.impact),
    urgency: form.elements.urgency?.value ?? String(ticket.urgency),
  };
  const lockedGroup = Boolean(ticket.incident_state && ['resolved', 'closed'].includes(ticket.status));
  const groupNames = Object.fromEntries(groups.map((group) => [group.id, group.name]));
  if (!groupNames[ticket.group_id]) groupNames[ticket.group_id] = ticket.group_name;
  const selectedGroup = !lockedGroup && Object.hasOwn(groupNames, current.groupId)
    ? current.groupId : ticket.group_id;
  if (form.elements.groupId) {
    form.elements.groupId.innerHTML = options(
      lockedGroup ? { [ticket.group_id]: ticket.group_name } : groupNames, selectedGroup,
    );
    form.elements.groupId.value = selectedGroup;
  }
  const moving = Boolean(ticket.incident_state && selectedGroup !== ticket.group_id);
  const groupAgents = agents.filter((person) => person.group_id === selectedGroup);
  if (ticket.assignee_id && selectedGroup === ticket.group_id &&
      !groupAgents.some((person) => person.id === ticket.assignee_id)) {
    groupAgents.unshift({ id: ticket.assignee_id, name: ticket.assignee ?? ticket.assignee_id, group_id: selectedGroup });
  }
  const agentOptions = Object.fromEntries(groupAgents.map((person) => [person.id, view.agentLabel(person)]));
  if (current.assigneeId && selectedGroup === ticket.group_id &&
      !Object.hasOwn(agentOptions, current.assigneeId) && ticket.assignee) {
    agentOptions[current.assigneeId] = ticket.assignee;
  }
  if (form.elements.assigneeId) {
    form.elements.assigneeId.innerHTML = options(agentOptions, '', t('未割り当て'));
    form.elements.assigneeId.value = !moving && current.assigneeId &&
      Object.hasOwn(agentOptions, current.assigneeId) ? current.assigneeId : '';
  }
  if (form.elements.status) form.elements.status.value = current.status;
  if (form.elements.impact) form.elements.impact.value = current.impact;
  if (form.elements.urgency) form.elements.urgency.value = current.urgency;
  quickForms.set(form, {
    ticket,
    groups,
    agents,
    initial: quickForms.get(form)?.initial ?? quickInitial(ticket),
  });
  const notice = form.querySelector('[data-move-notice]');
  if (notice) notice.hidden = !moving;
  if (wasLoading) {
    form.removeAttribute('aria-busy');
    form.removeAttribute('data-assignment-loading');
    form.dataset.assignmentReady = 'true';
  }
  if (form.elements.groupId) form.elements.groupId.disabled = lockedGroup;
  if (form.elements.status) form.elements.status.disabled = moving;
  if (form.elements.assigneeId) form.elements.assigneeId.disabled = moving;
  if (form.elements.impact) form.elements.impact.disabled = false;
  if (form.elements.urgency) form.elements.urgency.disabled = false;
  syncQuickForm(form);
}

function handleQuickChange(form, target) {
  if (form.hasAttribute('aria-busy')) return;
  const info = quickState(form);
  if (!info) return;
  const { ticket, agents } = info;
  if (target?.name === 'groupId' && form.elements.groupId) {
    const groupId = form.elements.groupId.value;
    const moving = Boolean(ticket.incident_state && groupId !== ticket.group_id);
    const notice = form.querySelector('[data-move-notice]');
    if (notice) notice.hidden = !moving;
    if (form.elements.assigneeId) {
      const optionsForGroup = Object.fromEntries(agents
        .filter((agent) => agent.group_id === groupId)
        .map((agent) => [agent.id, view.agentLabel(agent)]));
      form.elements.assigneeId.innerHTML = options(optionsForGroup, '', t('未割り当て'));
      form.elements.assigneeId.value = '';
      if (ticket.incident_state) form.elements.assigneeId.disabled = moving;
    }
    if (form.elements.status && ticket.incident_state) form.elements.status.disabled = moving;
  }
  syncQuickForm(form);
}

function replaceListItem(ticket) {
  const row = [...document.querySelectorAll('#main [data-row-id]')]
    .find((element) => element.dataset.rowId === ticket.id);
  if (!row) return;
  const selected = row.classList.contains('selected');
  const dueCell = row.querySelector('.due-cell');
  const bulk = Boolean(row.querySelector('[data-bulk-check]'));
  row.insertAdjacentHTML('beforebegin', view.ticketRow(ticket, selected ? ticket.id : '', {
    due: Boolean(dueCell), bulk, checked: bulk && bulkSelected.has(ticket.id),
  }));
  // A detail payload has no list deadline; keep the one the list computed.
  if (dueCell && !ticket.due) row.previousElementSibling?.querySelector('.due-cell')?.replaceWith(dueCell);
  row.remove();
  displayedTicketIndex.set(ticket.id, ticket);
  pruneAndSyncBulkUi();
}

function removeListItem(id) {
  const row = [...document.querySelectorAll('#main [data-row-id]')]
    .find((element) => element.dataset.rowId === id);
  if (!row) return;
  row.remove();
  displayedTicketIndex.delete(id);
  pruneAndSyncBulkUi();
}

function assignmentChanged(ticketId, accessLost) {
  // Assignment may have changed while this pane was polling. Re-read
  // the authenticated ticket/list before showing any old controls.
  cache.invalidateLists();
  if (accessLost) {
    replyDrafts.delete(replyDraftKey(ticketId));
    cancelDetail();
    state.current = null;
    const params = new URLSearchParams(state.page === 'tickets' ? state.params : '');
    params.delete('id');
    params.delete('cite');
    params.delete('new');
    history.replaceState(null, '', '#tickets' + (params.size ? '?' + params : ''));
  }
  void update(t(accessLost ? 'チケットの閲覧権限が変わりました。' : '担当グループが変更されました。'));
}

function showHandoffDeadlines(root) {
  const slot = root.querySelector('[data-brief-deadlines]');
  if (!slot) return;
  const deadlines = root.querySelector('[data-ticket-deadlines]');
  if (deadlines?.childElementCount) slot.replaceChildren(...Array.from(deadlines.children, item => item.cloneNode(true)));
  else slot.textContent = locale().startsWith('en') ? 'Deadline unavailable' : '期限を取得できません';
}

function refreshAutoReply(root, ticket, signal, isCurrent) {
  const history = root.querySelector('[data-conversation-history]');
  const assist = root.querySelector('[data-ticket-assist]');
  const active = () => !signal.aborted && isCurrent() && history?.isConnected && state.current?.id === ticket.id;
  const delays = [1000, 2000, 4000, 8000, 12000, 15000, 20000];
  let timer;
  const schedule = () => {
    if (delays.length) timer = setTimeout(read, delays.shift());
    else {
      const status = root.querySelector('[data-ticket-conversation] [role="status"]');
      if (status) status.textContent = t('返信を確認するには、チケットを開き直してください。');
    }
  };
  async function read() {
    if (!active()) return;
    try {
      const data = await api('tickets/' + encodeURIComponent(ticket.id), { signal });
      if (!active() || !adoptViewer(data.viewer)) return;
      if (ticket.can_manage && !data.ticket.can_manage) return assignmentChanged(ticket.id, true);
      if ((data.ticket.auto_reply_pending || data.ticket.policy_question?.state==='pending') && !data.replies.length) return schedule();
      // A posted automatic reply increments the ticket version once. Do not
      // silently accept other concurrent edits into existing action controls.
      if (data.replies[0]?.auto_reply && data.ticket.version === ticket.version + 1) {
        ticket.version = data.ticket.version;
        ticket.updated_at = data.ticket.updated_at;
      }
      ticket.auto_reply_pending = false;
      ticket.assist_dialog = data.ticket.assist_dialog;
      ticket.policy_question = data.ticket.policy_question;
      ticket.assist_followup = data.ticket.assist_followup;
      cache.invalidateLists();
      rememberConversation(data.ticket, data.replies, data.conversationPage, state.user);
      // Leave the form in place, including any draft, selected citation or
      // text the user is still composing with an input method.
      const toggle = root.querySelector('[data-action="ticket-timeline-toggle"]');
      const timeline = conversationTimeline || toggle?.disabled;
      if (timeline) destroyConversationTimeline();
      history.innerHTML = view.conversationHistory(data.ticket, data.replies, data.truncated, state.user);
      showHandoffDeadlines(root);
      assist?.remove();
      if (timeline) void toggleConversationTimeline(toggle);
      if (data.replies.some(reply => reply.auto_reply)) notify(t('自動返信が届きました。'));
    } catch (error) {
      if (!active()) return;
      if (error.status === 401) return sessionExpired();
      if ([403, 404].includes(error.status)) return assignmentChanged(ticket.id, true);
      schedule();
    }
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  if (assist) void read();
  else schedule();
}

async function hydrateExtras(ticket, params, selector, signal, isCurrent) {
  const token = detailSequence;
  let extras = '';
  let sla;
  let assignment = null;
  let alerts = null;
  try {
    ({html:extras, sla, assignment, alerts} = await ticketExtras(ticket, signal));
  } catch (error) {
    if (isAbort(error)) return;
    if (error.status === 401) {
      sessionExpired();
      return;
    }
    extras = `<p class="form-error" role="alert">${e(t('処理を完了できませんでした。時間をおいてお試しください。'))}</p>`;
  }
  if (signal.aborted || !isCurrent() || token !== detailSequence || state.current?.id !== ticket.id) return;
  const root = document.querySelector(selector);
  if (!root) return;
  const host = root.querySelector('[data-ticket-extras]');
  if (host) {
    host.innerHTML = extras;
    if (Array.isArray(alerts)) extrasAlerts.set(host, alerts);
  }
  const liveTicket = state.current?.id === ticket.id ? state.current : ticket;
  populateQuickAssignment(root, liveTicket, assignment);
  const deadlines = root.querySelector('[data-ticket-deadlines]');
  if (deadlines) deadlines.innerHTML = sla ? view.ticketDeadlines(sla, liveTicket.status) : '';
  showHandoffDeadlines(root);
  // The status changed while these were loading: they may hold old deadlines.
  if (liveTicket.version !== ticket.version) {
    void refreshTicketExtrasSla(root, liveTicket, signal,
      () => isCurrent() && state.current?.id === ticket.id && state.current.version === liveTicket.version);
  }
  bindCitationContext(root, params, signal, isCurrent);
  const assist = root.querySelector('[data-ticket-assist], [data-ticket-handoff]');
  if (assist && !mountedHosts.has(assist)) void import('../ticket-assist.js').then(({ mountAssist }) => {
    if (signal.aborted || !isCurrent() || !assist.isConnected || mountedHosts.has(assist)) return;
    mountedHosts.add(assist);
    mountAssist(assist, ticket.id, signal, isCurrent, change => {
      if (change === 'answered') return refreshAutoReply(root, ticket, signal, isCurrent);
      assignmentChanged(ticket.id, change === 'lost');
    });
  }).catch((error) => { if (!signal.aborted) console.error(error); });
  const copilot = root.querySelector('[data-ticket-copilot]');
  if (copilot && !state.auditor?.granted) void import('../ticket-copilot.js').then(({ mountCopilot }) => {
    const active = () => !signal.aborted && isCurrent() && token === detailSequence
      && state.current?.id === ticket.id && copilot.isConnected;
    if (!active() || mountedHosts.has(copilot)) return;
    mountedHosts.add(copilot);
    mountCopilot(copilot, ticket.id, signal, active);
  }).catch((error) => { if (!signal.aborted) console.error(error); });
  // Requesters cannot access staff assistance. Poll the ordinary ticket
  // detail only while intake is checking a reply or an opted-in question.
  if (!staff() && (ticket.auto_reply_pending || ticket.policy_question?.state==='pending')) refreshAutoReply(root, ticket, signal, isCurrent);
  if (signal.aborted || !isCurrent()) return;
  await mountTicketIntegration(ticket, selector, signal, isCurrent);
}

function scheduleExtras(ticket, params, selector, signal, isCurrent) {
  setTimeout(() => {
    if (signal.aborted || !isCurrent()) return;
    void hydrateExtras(ticket, params, selector, signal, isCurrent);
  }, 0);
}

function listPath(search) {
  return 'tickets' + (search?.size ? '?' + search : '');
}

function revisionPath(search) {
  return 'tickets/revision' + (search?.size ? '?' + search : '');
}

export function mergeListPage(cached, data) {
  if (!cached) return data;
  if (cached.revision && data.revision && cached.revision !== data.revision) return data;
  const firstPage = Array.isArray(data?.tickets) ? data.tickets : [];
  const rows = Array.isArray(cached.tickets) ? cached.tickets : [];
  if (rows.length <= firstPage.length) return data;
  const seen = new Set(firstPage.map((ticket) => ticket.id));
  const extra = rows.filter((ticket) => ticket && !seen.has(ticket.id));
  if (!extra.length) return data;
  // A present null is the end of the list. Only an absent property may fall
  // back to the first page's cursor; ?? would silently restart pagination.
  const nextCursor = Object.hasOwn(cached, 'nextCursor')
    ? (cached.nextCursor ?? null)
    : (data.nextCursor ?? null);
  return {
    ...data,
    tickets: [...firstPage, ...extra],
    nextCursor,
    truncated: nextCursor !== null,
  };
}

function pageRequest(search, cursor) {
  const query = new URLSearchParams(search);
  if (cursor === null) query.delete('cursor');
  else query.set('cursor', cursor);
  return query;
}

function validationTarget(meta, cached, desiredPages = 1) {
  const loaded = Array.isArray(cached?.tickets) ? cached.tickets.length : 0;
  return {
    minPages: Math.max(1, meta?.pageCount ?? 1, desiredPages),
    minRows: Math.max(loaded, meta?.firstPageCount ?? 0),
  };
}

// Re-read from the first page with the current session and the same filter.
// The caller decides whether to replace the cache; this helper never turns a
// failed or malformed page into an empty successful list.
async function fetchListPages(search, signal, { minPages = 1, minRows = 0 } = {}) {
  const tickets = [];
  const pages = [];
  const seenIds = new Set();
  const seenCursors = new Set();
  let cursor = null;
  let first = null;
  for (;;) {
    const data = await api(listPath(pageRequest(search, cursor)), { signal });
    if (!data || !Array.isArray(data.tickets)) {
      const error = new Error(t('チケット一覧を確認できませんでした。再読み込みしてください。'));
      error.status = 502;
      throw error;
    }
    if (first === null) first = data;
    const pageRows = data.tickets;
    for (const ticket of pageRows) {
      if (!ticket || seenIds.has(ticket.id)) continue;
      seenIds.add(ticket.id);
      tickets.push(ticket);
    }
    const nextCursor = Object.hasOwn(data, 'nextCursor') ? (data.nextCursor ?? null) : null;
    pages.push({ cursor, count: pageRows.length, nextCursor });
    cursor = nextCursor;
    if (cursor === null) break;
    if (pages.length >= minPages && tickets.length >= minRows) break;
    if (seenCursors.has(cursor) || pages.length >= 1000) {
      const error = new Error(t('チケット一覧を確認できませんでした。再読み込みしてください。'));
      error.status = 502;
      throw error;
    }
    seenCursors.add(cursor);
  }
  return {
    data: { ...first, tickets, nextCursor: cursor, truncated: cursor !== null },
    pages,
  };
}

function listHost() {
  return document.querySelector('#main [data-ticket-list]');
}

function selectedListId() {
  // Closing the detail pane clears detailRecordId but leaves state.params
  // untouched on the same route; only a visible pane has an expanded row.
  if (dom.detailPane?.hidden) return '';
  return state.detailRecordId ?? '';
}

function captureListUi(user, search) {
  const active = document.activeElement;
  const focusRow = active?.closest?.('[data-row-id]');
  return {
    key: listKey(user, search),
    authz: authorizationKey(user),
    top: dom.main.scrollTop,
    focusId: focusRow?.dataset?.rowId ?? '',
    focusAction: active?.dataset?.action ?? '',
    hadListFocus: Boolean(active && dom.main.contains(active)),
  };
}

function restoreListUi(snapshot, user, search) {
  if (!snapshot) return;
  if (listKey(user, search) !== snapshot.key ||
    authorizationKey(user) !== snapshot.authz) return;
  dom.main.scrollTop = snapshot.top;
  // The detail pane owns focus while it is open. Background list refreshes
  // must not pull focus back to a row the reader already left.
  if (!snapshot.hadListFocus || state.detailRecordId) return;
  if (snapshot.focusId) {
    const row = [...document.querySelectorAll('#main [data-row-id]')]
      .find((element) => element.dataset.rowId === snapshot.focusId);
    const target = row?.querySelector('[data-open]');
    if (target) {
      target.focus({ preventScroll: true });
      return;
    }
  }
  if (snapshot.focusAction) {
    const target = document.querySelector(
      `#main [data-action="${CSS.escape(snapshot.focusAction)}"]`,
    );
    if (target) target.focus({ preventScroll: true });
  }
}

// The full-width list position cannot be reconstructed after the detail pane
// narrows the list and changes row wrapping. Keep the value taken at the click
// that opened the detail, separate from the scroll snapshots used while the
// pane is open, and put it back once closing the pane restores the full width.
function rememberDetailListPosition(user, search) {
  const key = listKey(user, search);
  const authz = authorizationKey(user);
  if (detailListPosition?.key === key && detailListPosition.authz === authz
    && dom.shell.classList.contains('reading')) return;
  detailListPosition = { key, authz, top: dom.main.scrollTop };
}

function matchingDetailTop(user, search) {
  if (!detailListPosition) return null;
  if (detailListPosition.key !== listKey(user, search)
    || detailListPosition.authz !== authorizationKey(user)) return null;
  return detailListPosition.top;
}

export function restoreDetailScroll() {
  const snapshot = detailListPosition;
  detailListPosition = null;
  if (!snapshot || state.page !== 'tickets' || !currentListQuery) return;
  if (listKey(currentListQuery.user, currentListQuery.search) !== snapshot.key
    || authorizationKey(state.user) !== snapshot.authz) return;
  dom.main.scrollTop = snapshot.top;
}

function renderListData(list, user, search, snapshot) {
  const host = listHost();
  if (!host) return;
  const nextCursor = list?.nextCursor ?? null;
  const selected = selectedListId();
  host.removeAttribute('aria-busy');
  host.innerHTML = view.ticketTable(
    Array.isArray(list?.tickets) ? list.tickets : [],
    Boolean(nextCursor || list?.truncated),
    selected,
    { nextCursor, bulk: user.role !== 'requester', selectedIds: [...bulkSelected] },
  );
  restoreListUi(snapshot, user, search);
  const meta = cache.getListMeta(user, search);
  if (meta) rememberDisplayedPages(user, search, meta.pageCount);
  indexDisplayedTickets(list?.tickets);
  pruneAndSyncBulkUi();
}

// Keep the first page, whose revision is still checked by the normal detail
// path, but remove every expanded page while a full re-read is in flight.
function hideUnvalidatedPages(user, search) {
  const host = listHost();
  if (!host) return null;
  const cached = cache.getList(user, search);
  const meta = cache.getListMeta(user, search);
  if (!cached || !meta || meta.pageCount <= 1) return null;
  const snapshot = captureListUi(user, search);
  const rows = Array.isArray(cached.tickets) ? cached.tickets : [];
  const firstPage = rows.slice(0, Math.max(0, meta.firstPageCount));
  host.setAttribute('aria-busy', 'true');
  host.innerHTML = (firstPage.length
    ? view.ticketTable(firstPage, false, selectedListId(), {
        bulk: user.role !== 'requester', selectedIds: [...bulkSelected],
      })
    : '') + `<p class="loading" role="status">${e(t('読み込み中…'))}</p>`;
  dom.main.scrollTop = snapshot.top;
  syncBulkUi();
  return snapshot;
}

function listUnavailable() {
  cache.invalidateLists();
  const host = document.querySelector('#main [data-ticket-list]');
  if (host) {
    host.removeAttribute('aria-busy');
    host.innerHTML = `<p class="form-error" role="alert">${e(t('チケット一覧を確認できませんでした。再読み込みしてください。'))}</p>`;
  }
  pruneAndSyncBulkUi();
}

function listLoading() {
  cache.invalidateLists();
  const host = document.querySelector('#main [data-ticket-list]');
  if (host) host.innerHTML = `<p class="loading" role="status">${e(t('読み込み中…'))}</p>`;
  syncBulkUi();
}

async function refreshList(user, search, signal, isCurrent, { throwAbort = false, quiet = false } = {}) {
  // A refresh is also a list revalidation generation: abort and supersede any
  // detail-triggered page revalidation so its late failure cannot touch the DOM.
  const revalidationSeq = ++listRevalidationSeq;
  listRevalidationAbort?.abort();
  listRevalidationAbort = null;
  const staleRevalidation = () => revalidationSeq !== listRevalidationSeq;
  listRefreshing += 1;
  syncBulkUi();
  const controller = new AbortController();
  listRefreshController = controller;
  const combined = AbortSignal.any([signal, controller.signal]);
  const cached = cache.getList(user, search);
  const meta = cached ? cache.getListMeta(user, search) : null;
  const desiredPages = activeDisplayedPages(user, search);
  const targetPages = Math.max(1, meta?.pageCount ?? 1, desiredPages);
  const multiPage = targetPages > 1;
  const validation = {
    minPages: targetPages,
    minRows: cached
      ? Math.max(Array.isArray(cached.tickets) ? cached.tickets.length : 0, meta?.firstPageCount ?? 0)
      : 0,
  };
  const snapshot = multiPage && cached && meta
    ? (quiet ? captureListUi(user, search) : hideUnvalidatedPages(user, search))
    : null;
  const generation = cache.generation;
  const abort = (error) => {
    if (error?.name === 'AbortError') return error;
    return abortFailure();
  };
  try {
    if (multiPage) {
      const result = await fetchListPages(search, combined, validation);
      if (signal.aborted || controller.signal.aborted) {
        if (throwAbort) throw abort();
        return null;
      }
      if (staleRevalidation()) return refreshSuperseded;
      if (generation !== cache.generation || !isCurrent()) return null;
      cache.setList(user, search, result.data, { pages: result.pages });
      rememberDisplayedPages(user, search, result.pages?.length ?? 1);
      renderListData(result.data, user, search, snapshot);
      return result.data;
    }

    const data = await api(listPath(search), { signal: combined });
    if (signal.aborted || controller.signal.aborted) {
      if (throwAbort) throw abort();
      return null;
    }
    if (staleRevalidation()) return refreshSuperseded;
    if (generation !== cache.generation || !isCurrent()) return null;
    const previous = cache.getList(user, search);
    const listSnapshot = previous && listHost() ? captureListUi(user, search) : null;
    const merged = mergeListPage(previous, data);
    cache.setList(user, search, merged);
    rememberDisplayedPages(user, search, 1);
    renderListData(merged, user, search, listSnapshot);
    return merged;
  } catch (error) {
    if (staleRevalidation()) return refreshSuperseded;
    if (error?.name === 'AbortError' || isAbort(error) || signal.aborted || controller.signal.aborted) {
      if (throwAbort) throw abort(error);
      return null;
    }
    if (error.status === 401) {
      cache.clear();
      sessionExpired();
      return null;
    }
    listUnavailable();
    return null;
  } finally {
    if (listRefreshController === controller) listRefreshController = null;
    listRefreshing = Math.max(0, listRefreshing - 1);
    syncBulkUi();
  }
}

function scheduleListRefresh(user, search, signal, isCurrent = () => true, options = {}) {
  if (!cache.getList(user, search)) return;
  clearListRefresh();
  const generation = cache.generation;
  let end;
  listRefreshIdle = new Promise((resolve) => { end = resolve; });
  endListRefresh = end;
  listRefreshScheduled = true;
  syncBulkUi();
  listRefreshTimer = setTimeout(() => {
    listRefreshTimer = null;
    listRefreshScheduled = false;
    if (signal.aborted || generation !== cache.generation || !isCurrent()) {
      syncBulkUi();
      return end();
    }
    syncBulkUi();
    void refreshList(user, search, signal,
      () => generation === cache.generation && isCurrent(), options).finally(end);
  }, 0);
}

function scheduleCurrentListRefresh(signal, isCurrent, options = {}) {
  if (!currentListQuery) return;
  scheduleListRefresh(currentListQuery.user, currentListQuery.search, signal, isCurrent, options);
}

function focusAfterLoadMore(tickets, previousIds) {
  const host = listHost();
  const active = document.activeElement;
  if (active && active !== document.body && active !== document.documentElement
    && !host?.contains?.(active)) return;
  const rows = Array.isArray(tickets) ? tickets : [];
  let targetId = '';
  if (rows.length) {
    let index = Math.min(previousIds.size, rows.length - 1);
    if (!previousIds.has(rows[index].id)) {
      while (index > 0 && !previousIds.has(rows[index - 1].id)) index -= 1;
      targetId = rows[index].id;
    } else {
      for (let next = index + 1; next < rows.length; next += 1) {
        if (!previousIds.has(rows[next].id)) {
          targetId = rows[next].id;
          break;
        }
      }
    }
  }
  if (targetId) {
    const target = [...document.querySelectorAll('#main [data-row-id]')]
      .find((element) => element.dataset.rowId === targetId)?.querySelector('[data-open]');
    if (target) {
      target.focus({ preventScroll: false });
      return;
    }
  }
  document.querySelector('#main [data-ticket-pagination] [data-action="ticket-load-more"]')?.focus();
}

async function loadMoreTickets(button) {
  const query = currentListQuery;
  if (!query) return true;
  const cached = cache.getList(query.user, query.search);
  if (cached && !cached.nextCursor) return true;
  const route = state.page;
  const expected = filterKey(query.search);
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  listRefreshing += 1;
  syncBulkUi();
  let shown = 1;
  let stopped = false;
  let generation = cache.generation;
  let seq = listRevalidationSeq;
  const restoreFailure = (error) => {
    rememberDisplayedPages(query.user, query.search, shown);
    button.disabled = false;
    button.removeAttribute('aria-busy');
    notify(error.message);
    if (stopped) scheduleCurrentListRefresh(state.signal, () => state.page === 'tickets', { quiet: true });
  };
  try {
    // Both reloads also carry work beyond the list (the bulk result, the open
    // detail), so wait for them rather than supersede them.
    while (postBulkRefresh || listRevalidationAbort) {
      await (postBulkRefresh ?? listRevalidationAbort).done;
      if (state.signal.aborted || state.page !== route
        || currentListQuery !== query || filterKey(query.search) !== expected
        || authorizationKey(state.user) !== authorizationKey(query.user)) return true;
    }
    const meta = cache.getListMeta(query.user, query.search);
    shown = Math.max(meta?.pageCount ?? 1, activeDisplayedPages(query.user, query.search));
    // Reserve the next page before the request so an overtaking revalidation
    // includes it too.
    rememberDisplayedPages(query.user, query.search, shown + 1);
    stopped = Boolean(listRefreshScheduled || listRefreshController);
    clearListRefresh();
    seq = ++listRevalidationSeq;
    generation = cache.generation;
    const stale = () => state.signal.aborted || state.loadingSession || state.page !== route
      || currentListQuery !== query || filterKey(query.search) !== expected
      || authorizationKey(state.user) !== authorizationKey(query.user)
      || seq !== listRevalidationSeq;
    const minRows = displayedTicketIndex.size;
    let result;
    for (let attempt = 1; ; attempt += 1) {
      result = await fetchListPages(query.search, state.signal, {
        minPages: shown + 1,
        minRows,
      });
      if (stale()) return true;
      if (cache.generation === generation) break;
      if (attempt >= 3) {
        restoreFailure(new Error(t('チケット一覧を確認できませんでした。再読み込みしてください。')));
        return true;
      }
      generation = cache.generation;
    }
    const snapshot = captureListUi(query.user, query.search);
    const previousIds = new Set(displayedTicketIndex.keys());
    cache.setList(query.user, query.search, result.data, { pages: result.pages });
    renderListData(result.data, query.user, query.search, snapshot);
    focusAfterLoadMore(result.data.tickets, previousIds);
  } catch (error) {
    if (isAbort(error)) return true;
    if (state.loadingSession || state.page !== route || currentListQuery !== query
      || filterKey(query.search) !== expected
      || authorizationKey(state.user) !== authorizationKey(query.user)
      || seq !== listRevalidationSeq) return true;
    if (isAccessLost(error)) {
      clearAccessLostList(route, cache.generation, query, expected);
      return true;
    }
    restoreFailure(error);
  } finally {
    listRefreshing = Math.max(0, listRefreshing - 1);
    syncBulkUi();
  }
  return true;
}

function mergeHistoryPanel(records) {
  const sources = Array.isArray(records?.sources) ? records.sources : [];
  if (!sources.length) return '';
  const items = sources.map((source) => {
    const original = source.original ?? {};
    const replies = source.replies ?? {};
    const attachments = Array.isArray(source.attachments?.items) ? source.attachments.items : [];
    const assets = Array.isArray(source.assets?.items) ? source.assets.items : [];
    const counts = [
      `${t('返信')} ${original.replies ?? replies.total ?? 0}`,
      `${t('ラベル')} ${original.labels ?? 0}`,
      `${t('添付')} ${original.attachments ?? attachments.length}`,
      `${t('資産')} ${original.assets ?? assets.length}`,
    ];
    if (replies.private !== null && replies.private !== undefined) {
      counts.push(`${t('非公開メモ')} ${replies.private}`);
    }
    const attachmentList = attachments.length
      ? `<ul class="article-links">${attachments.map((attachment) => `<li>
          <span><strong>${e(attachment.filename)}</strong>
          <small>${e(t(attachment.visibility === 'private' ? '非公開' : '公開'))}</small></span>
        </li>`).join('')}</ul>`
      : '';
    const assetList = assets.length
      ? `<ul class="article-links">${assets.map((asset) => `<li>
          <a href="#assets?id=${e(asset.id)}" data-open="${e(asset.id)}">
            <span><strong>${e(asset.name)}</strong><small class="mono">${e(asset.asset_tag)}</small></span>
          </a>
        </li>`).join('')}</ul>`
      : '';
    return `<li data-row-id="${e(source.id)}">
      <a href="#tickets?id=${e(source.id)}" data-open="${e(source.id)}">
        <strong>${e(number(source.number, source.kind))}</strong> ${e(source.title)}
      </a>
      <div class="detail-meta"><span class="badge ${e(source.status)}"><i></i>${e(t(statuses[source.status]))}</span>
        <span class="muted">${e(t('旧番号'))}</span></div>
      <p class="muted">${counts.map((count) => e(count)).join(' · ')}</p>
      ${attachmentList}${assetList}
    </li>`;
  });
  return `<section class="card padded" data-ticket-merge-history><h2>${e(t('統合履歴'))}</h2>
    <ul class="article-links">${items.join('')}</ul>
    <p class="muted">${e(t('旧番号から元の返信・引用・添付・資産を、現在の権限の範囲で確認できます。'))}</p>
  </section>`;
}

async function ticketExtras(ticket, signal) {
  const term = String(ticket.title ?? '').slice(0, 80);
  const suggestion = ticket.can_manage && state.user.role !== 'requester'
    ? api('assets/suggest?' + new URLSearchParams({ q: term, ticketId: ticket.id }), { signal })
      .catch((error) => error)
    : Promise.resolve(null);
  // Most tickets have no merge family. The detail payload says whether a
  // history exists, so ordinary reads skip the recursive merge-records query.
  const hasMergeHistory = Boolean(ticket.merged || ticket.has_merge_history);
  const mergeRecords = hasMergeHistory
    ? api('tickets/' + encodeURIComponent(ticket.id) + '/merge-records', { signal }).catch((error) => error)
    : Promise.resolve(null);
  const assignment = ticket.can_manage && staff() && !ticket.merged
    ? api('assignment-options', { signal }).catch((error) => error)
    : Promise.resolve(null);
  const [sla, alerts, linked, suggestions, assignmentOptions] = await Promise.all([
    api('tickets/' + encodeURIComponent(ticket.id) + '/sla', { signal }).catch((error) => error),
    api('sla/alerts?' + new URLSearchParams({ ticketId: ticket.id, state: 'all' }), { signal })
      .catch((error) => error),
    api('tickets/' + encodeURIComponent(ticket.id) + '/assets', { signal }).catch((error) => error),
    suggestion,
    assignment,
  ]);
  const merged = await mergeRecords;
  if (signal.aborted) return {};
  for (const result of [sla, alerts, linked, suggestions, merged, assignmentOptions]) {
    if (result instanceof Error && result.status === 401) throw result;
  }
  let html = '';
  html += `<div class="card padded ticket-attachment-host" data-ticket-attachments></div>`;
  if (!failed(linked)) {
    const ui = await assetsUi();
    html += ui.ticketAssetsPanel(ticket, linked.assets ?? []);
    if (!failed(suggestions) && suggestions) html += ui.assetSuggestions(ticket, suggestions.assets ?? []);
  }
  if (!failed(sla)) {
    const ui = await slaUi();
    const alertList = failed(alerts) ? [] : (alerts.alerts ?? []);
    html += ui.slaPanel(sla.sla, alertList, state.user, ticket.guidance_delivered, ticket.status);
  }
  if (hasMergeHistory && !failed(merged)) html += mergeHistoryPanel(merged);
  if (ticket.can_manage && staff()) {
    html += `<section class="card padded" data-ticket-delivery aria-label="${e(t('支援提案と作業実行'))}"></section>`;
    html += `<section class="card padded" data-ticket-automation hidden></section>`;
  }
  return {
    html, sla:failed(sla) ? null : sla.sla,
    assignment: failed(assignmentOptions) ? null : assignmentOptions,
    alerts: failed(alerts) ? null : (alerts.alerts ?? []),
  };
}

function mountWhenVisible(host, signal, isCurrent, run) {
  if (!host || signal.aborted || !isCurrent()) return;
  const start = () => {
    if (!signal.aborted && isCurrent() && host.isConnected) void run();
  };
  if (typeof IntersectionObserver !== 'function') {
    start();
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    start();
  }, { rootMargin: '160px' });
  observer.observe(host);
  signal.addEventListener('abort', () => observer.disconnect(), { once: true });
}

function mountKnowledgeAssistHost(root, ticket, signal, isCurrent = () => true) {
  const knowledge = root?.querySelector('[data-knowledge-assist]');
  if (!knowledge) return;
  const host = knowledge.closest('[data-ticket-tools]') ?? knowledge.parentElement;
  mountWhenVisible(host, signal, isCurrent, async () => {
    try {
      const { mountKnowledgeAssist } = await import('../assist-knowledge.js');
      if (signal.aborted || !isCurrent() || !knowledge.isConnected) return;
      mountKnowledgeAssist(knowledge, ticket, signal, isCurrent, () => assignmentChanged(ticket.id, true));
    } catch (error) {
      if (!isAbort(error)) console.error(error);
    }
  });
}

async function mountTicketIntegration(ticket, selector, signal, isCurrent = () => true) {
  if (signal.aborted || !isCurrent()) return;
  const root = document.querySelector(selector);
  if (!root) return;
  mountKnowledgeAssistHost(root, ticket, signal, isCurrent);
  const attachmentHost = root.querySelector('[data-ticket-attachments]');
  if (attachmentHost) {
    // Attachments sit below the core conversation. Load them when the panel
    // approaches the viewport, not while the first screen is still painting.
    mountWhenVisible(attachmentHost, signal, isCurrent, async () => {
      try {
        const ui = await attachmentsUi();
        if (signal.aborted || !isCurrent() || !attachmentHost.isConnected) return;
        await ui.mountTicketAttachments(attachmentHost, ticket.id, {
          user: state.user,
          signal,
          notify,
          canManage: ticket.can_manage,
        });
      } catch (error) {
        if (!isAbort(error)) {
          attachmentHost.innerHTML = `<p class="form-error" role="alert">${e(t('添付ファイルを読み込めませんでした。'))}</p>`;
        }
      }
    });
  }
  const automationHost = root.querySelector('[data-ticket-automation]');
  if (automationHost && ticket.can_manage && staff()) {
    mountWhenVisible(automationHost.previousElementSibling ?? automationHost, signal, isCurrent, async () => {
      try {
        const data = await api('tickets/' + encodeURIComponent(ticket.id) + '/automation', { signal });
        if (signal.aborted || !isCurrent() || !automationHost.isConnected || !data.runs?.length) return;
        automationHost.innerHTML = automationPanel(data.runs);
        automationHost.hidden = false;
      } catch (error) {
        if (error?.status === 401) throw error;
      }
    });
  }
  const deliveryHost = root.querySelector('[data-ticket-delivery]');
  if (deliveryHost && ticket.can_manage && staff()) {
    mountWhenVisible(deliveryHost, signal, isCurrent, async () => {
      try {
        const ui = await deliveryUi();
        if (signal.aborted || !isCurrent() || !deliveryHost.isConnected) return;
        await ui.renderTicketDelivery(deliveryHost, ticket.id, {
          user: state.user,
          ...(state.auditorLoaded ? { auditor: state.auditor } : {}),
        });
      } catch (error) {
        if (!isAbort(error)) {
          deliveryHost.innerHTML = `<p class="form-error" role="alert">${e(t('支援提案と作業を読み込めませんでした。'))}</p>`;
        }
      }
    });
  }
}

// Applied automation rules, for staff. The panel stays hidden when no rule
// has touched the ticket, so ordinary tickets show nothing extra.
function automationPanel(runs) {
  const items = runs.map((run) => {
    const result = [run.group_name, run.assignee_name ?? t('未割当'), run.priority ? 'P' + run.priority : '']
      .filter(Boolean).join(' · ');
    return `<li><strong>${e(run.rule_name)}</strong> <span class="muted">${time(run.created_at)}</span>
      <br><small>${e(result)}</small>${run.note ? `<br><small>${e(run.note)}</small>` : ''}</li>`;
  });
  return `<h2>${e(t('自動化ルールの適用'))}</h2><ul class="article-links">${items.join('')}</ul>`;
}

function statusPayload(ticket, status) {
  return {
    version: ticket.version,
    status,
    category: ticket.category,
    impact: Number(ticket.impact),
    urgency: Number(ticket.urgency),
    groupId: ticket.group_id,
    assigneeId: ticket.assignee_id,
    tags: ticket.tags,
  };
}

function requestPayload() {
  return statusPayload(state.current, 'resolved');
}

function showTemplateStatus(form, unavailableStatus = '') {
  const notice = form.querySelector('[data-template-status]');
  if (!notice) return;
  notice.dataset.templateStatus = unavailableStatus;
  notice.textContent = view.templateStatusNotice(unavailableStatus);
  notice.hidden = !unavailableStatus;
}

function saveReplyDraft(form) {
  const id = state.current?.id;
  if (!id) return;
  const data = new FormData(form);
  const draft = {
    body: String(data.get('body') ?? ''),
    visibility: String(data.get('visibility') ?? 'public'),
    nextStatus: String(data.get('nextStatus') ?? ''),
    templateId: String(data.get('templateId') ?? ''),
    unavailableStatus: form.querySelector('[data-template-status]')?.dataset.templateStatus ?? '',
  };
  // Emptying the box drops the template, so the use is not counted for a
  // reply written from scratch.
  if (!draft.body && draft.templateId && form.elements.templateId) {
    form.elements.templateId.value = '';
    draft.templateId = '';
    draft.unavailableStatus = '';
    showTemplateStatus(form);
  }
  const select = form.querySelector('[data-ticket-citation]') ?? form.elements.citation;
  if (form.dataset.assistId) {
    if (draft.body) {
      draft.assistId = form.dataset.assistId;
      if (select?.value) {
        const [articleId, version] = select.value.split(':');
        draft.assistArticle = { articleId, version: Number(version), title: select.selectedOptions[0].text.replace(/ v\d+$/, '') };
      }
    } else {
      delete form.dataset.assistId;
      if (select) {
        select.disabled = false;
        select.value = '';
        const load = citationLoads.get(select);
        if (load) load.loaded = false;
      }
    }
  }
  const citationTouched = select?.dataset.citationTouched === '1' || Boolean(select?.value);
  if (citationTouched) draft.citationTouched = true;
  if (!form.dataset.assistId && select?.value) {
    const [articleId, version] = select.value.split(':');
    if (articleId && Number.isInteger(Number(version))) {
      draft.citation = {
        articleId, version: Number(version),
        title: (select.selectedOptions[0]?.text ?? '').replace(/ v\d+$/, ''),
      };
    }
  }
  if (!draft.body && draft.visibility === 'public' && !draft.nextStatus && !draft.citation && !draft.citationTouched) {
    replyDrafts.delete(replyDraftKey(id));
  } else replyDrafts.set(replyDraftKey(id), draft);
}

function clearSuggestions() {
  suggestionController?.destroy();
  suggestionController = null;
  suggestionForm = null;
}

function bindSuggestions(form) {
  clearSuggestions();
  suggestionForm = form;
  const target = form.querySelector('#suggestions');
  if (!target) return;
  suggestionController = createArticleSuggestionController({
    load: async (term, signal) => {
      const { articles } = await api(
        'articles?' + new URLSearchParams({ q: term, mode: 'suggest', limit: '3' }),
        { signal },
      );
      return (articles ?? []).slice(0, 3);
    },
    render: (articles) => {
      if (!form.isConnected) return;
      target.hidden = articles.length === 0;
      target.innerHTML = articles.length
        ? `<strong>${e(t('関連するナレッジ'))}</strong>` + articleLinks(articles)
        : '';
    },
    clear: () => {
      if (!target.isConnected) return;
      target.hidden = true;
      target.replaceChildren();
    },
  });
}

function updateSuggestions(form) {
  if (!form || form.id !== 'create-ticket') return;
  if (form !== suggestionForm || !suggestionController) bindSuggestions(form);
  suggestionController?.update(intakeSuggestionTerm(
    form.elements.namedItem('title')?.value,
    form.elements.namedItem('description')?.value,
  ));
}

// A search term from the requester home becomes the title, so the similar
// articles show at once and the rest of a saved draft is kept.
export async function openTicketDialog({ title = '' } = {}) {
  view.setDraftUser(state.user);
  clearSuggestions();
  let intake = null;
  if (state.user.incident_intake) {
    const {signal,user} = state;
    try {
      intake = await api('incident-options',{signal});
    } catch (error) {
      if (!signal.aborted && error.status === 401) sessionExpired();
      else if (!signal.aborted) notify(error.message);
      return;
    }
    if (signal.aborted || !state.user || authorizationKey(user) !== authorizationKey(state.user) || !intake) return;
  }
  openDialog(t('新規チケット'), view.newTicketForm(intake, !staff()));
  const form = dom.dialog.querySelector('#create-ticket');
  if (!form) return;
  const draft = view.readTicketDraft();
  if (intake) bindIntake(form,intake,draft,view.saveTicketDraft);
  // The delegated route handler loads asynchronously. Save the last edit
  // before closing the dialog can detach the form.
  form.addEventListener('input', () => view.saveTicketDraft(form));
  // Consent is per submission. Do not cache it in the ticket draft or
  // delay intake when provider availability cannot be read.
  if (!intake) void api('assist/providers').then(({ providers, policyProviders = providers, knowledgeProviders = providers, autoProvider, autoReplyProvider, shadow, limitedVersion, dialogue, policyQuestion, policyAutoReply }) => {
    if (form.isConnected && dom.dialog.open && !form.hasAttribute('aria-busy')) {
      const options = {
        policyProviders, knowledgeProviders,
        routingProviders: autoProvider && autoProvider !== 'local' ? [autoProvider] : [],
        replyProviders: autoReplyProvider && autoReplyProvider !== 'local' ? [autoReplyProvider] : [],
        shadowReplyProviders: shadow?.reply && shadow.reply !== 'local' ? [shadow.reply] : [],
        shadowRoutingProviders: shadow?.routing && shadow.routing !== 'local' ? [shadow.routing] : [],
      };
      form.querySelector('.form-error')?.insertAdjacentHTML('beforebegin', view.externalAssistConsent(providers, autoProvider, autoReplyProvider, shadow, limitedVersion, dialogue, policyQuestion, policyAutoReply, options));
      const policy = form.querySelector('[data-policy-consent]');
      if (policy) form.elements.externalAssist.addEventListener('change', () => {
        policy.hidden = !form.elements.externalAssist.checked;
        if (policy.hidden) form.elements.policyAssist.checked = false;
      });
      const question=form.querySelector('[data-policy-question-consent]');
      if(question) {
        const actions=[form.elements.autoReply,form.elements.autoEscalation].filter(Boolean);
        const direct=form.elements.policyAutoReply;
        const toggle=()=>{
          const automatic=actions.some(input=>input.checked);
          if(direct) {
            direct.closest('.assist-consent').hidden=direct.disabled=automatic;
            if(automatic) direct.checked=false;
          }
          question.hidden=form.elements.policyQuestion.disabled=automatic || !!direct?.checked;
          if(question.hidden) form.elements.policyQuestion.checked=false;
        };
        for(const input of actions) input.addEventListener('change',toggle);
        direct?.addEventListener('change',toggle);
        toggle();
      }
      const option = form.querySelector('[data-dialogue-consent]');
      if (option && !staff()) form.elements.autoReply.addEventListener('change', () => {
        option.hidden = form.elements.dialogue.disabled = !form.elements.autoReply.checked;
        if (option.hidden) form.elements.dialogue.checked = false;
      });
    }
  }).catch((error) => { if (error.status === 401 && form.isConnected) sessionExpired(); });
  bindSuggestions(form);
  const field = form.elements.namedItem('title');
  if (title.trim() && field) {
    field.value = title.trim().slice(0, Number(field.maxLength) > 0 ? Number(field.maxLength) : 200);
    view.saveTicketDraft(form);
    updateSuggestions(form);
    form.elements.namedItem('description')?.focus();
  }
  if (!staff()) bindAdvice(form,intake,draft);
  if (intake?.remote && intake.channelCompany && !staff()) {
    const {user,signal}=state;
    const identity=authorizationKey(user);
    const current=()=>!signal.aborted && form.isConnected && dom.dialog.open && authorizationKey(state.user)===identity;
    const open=id=>{
      if (!current()) return;
      dom.dialog.close();
      if (location.hash==='#ticket/'+id) return update('');
      location.hash='#ticket/'+id;
    };
    bindTeamsCases(form,{
      current,open,userId:user.id,
      async load() {
        const data=await api('teams-cases',{signal}).catch(error=>{
          if (error.status===401 && current()) sessionExpired();
          throw error;
        });
        if (data.company!==user.company || data.user!==user.id || data.authz!==user.authz_version) throw new Error();
        return data;
      },
      send:(payload,failed)=>submit(form,'channel-replies','POST',payload,result=>{
        if (!current() || !result?.targetId) return;
        view.clearTicketDraft();
        cache.invalidateLists();
        // Navigation clears toasts. Show the result on the destination page.
        teamsReplayKey = result.replay ? replyDraftKey(result.targetId) : null;
        return open(result.targetId);
      },failed),
    });
  }
}

dom.dialog.addEventListener('close', clearSuggestions);
dom.dialog.addEventListener('compositionend', (event) => {
  const form = event.target.form;
  if (form?.id !== 'create-ticket') return;
  view.saveTicketDraft(form);
  updateSuggestions(form);
});

function ticketActionHost(button) {
  return button?.closest?.('#item-detail') ?? document.querySelector('#main');
}

function ticketActionSlot(button) {
  return ticketActionHost(button)?.querySelector('[data-ticket-action-error]') ?? null;
}

function ticketActionError(error, button) {
  const slot = ticketActionSlot(button);
  const message = errorMessage(error);
  if (!slot) {
    notify(message);
    return;
  }
  slot.replaceChildren();
  const text = document.createElement('span');
  text.textContent = message;
  slot.append(text);
  const add = (actionName, label) => {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'button secondary';
    control.dataset.action = actionName;
    control.textContent = t(label);
    slot.append(control);
  };
  if (error?.code === 'CONFLICT') add('reload-ticket', '読み直す');
  else if (error?.code === 'ASSIGNEE_REQUIRED') add('focus-assignee', '担当者を選ぶ');
  slot.hidden = false;
}

function quickFormDirty() {
  const form = document.querySelector('#quick-manage-ticket');
  if (!form || form.dataset.ticketId !== String(state.current?.id)) return false;
  const info = quickForms.get(form) ?? quickState(form);
  if (!info) return false;
  const current = {
    status: form.elements.status?.value ?? '',
    groupId: form.elements.groupId?.value ?? '',
    assigneeId: form.elements.assigneeId?.value ?? '',
    impact: form.elements.impact?.value ?? '',
    urgency: form.elements.urgency?.value ?? '',
  };
  return Object.keys(current).some((key) => current[key] !== info.initial[key]);
}

function guardQuickForm(button) {
  if (!quickFormDirty()) return false;
  const slot = ticketActionSlot(button);
  if (slot) {
    slot.replaceChildren();
    const text = document.createElement('span');
    text.textContent = t('先に属性を更新してください');
    slot.append(text);
    slot.hidden = false;
  } else notify(t('先に属性を更新してください'));
  const submit = document.querySelector('#quick-manage-ticket [data-quick-submit]');
  submit?.scrollIntoView?.({ block: 'center' });
  submit?.focus({ preventScroll: true });
  return true;
}

function saveCurrentReplyDraft() {
  const form = (dom.detailPane && !dom.detailPane.hidden ? dom.detailPane.querySelector('#reply') : null)
    ?? document.querySelector('#main #reply');
  if (form) saveReplyDraft(form);
}

function focusAfterTicketAction(button, inPanel) {
  const host = inPanel ? dom.detailPane : dom.main;
  if (!host) return;
  const group = host.querySelector('[data-ticket-status-group]');
  if (group) {
    group.focus({ preventScroll: true });
    return;
  }
  const heading = host.querySelector(inPanel ? '.detail-head h2' : 'h1');
  if (heading?.tabIndex >= 0 || heading?.hasAttribute?.('tabindex')) heading.focus({ preventScroll: true });
  else host.focus?.({ preventScroll: true });
}

function htmlNodes(html) {
  const template = document.createElement('template');
  template.innerHTML = html ?? '';
  return [...template.content.childNodes];
}

function htmlElement(html) {
  const template = document.createElement('template');
  template.innerHTML = html ?? '';
  return template.content.firstElementChild;
}

function outerHtmlOfHtml(html) {
  return [...htmlNodes(html)].filter((node) => node.nodeType === 1).map((node) => node.outerHTML).join('');
}

function copyAttributes(target, source) {
  for (const attr of [...target.attributes]) {
    if (!source.hasAttribute(attr.name)) target.removeAttribute(attr.name);
  }
  for (const attr of [...source.attributes]) {
    if (target.getAttribute(attr.name) !== attr.value) target.setAttribute(attr.name, attr.value);
  }
}

function deepActiveElement() {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

function isEditableFocus(element, bar) {
  if (!element || element === document.body || !element.isConnected) return false;
  if (bar?.contains(element)) return false;
  return Boolean(element.matches?.('input,textarea,select')
    || element.isContentEditable
    || element.getAttribute?.('contenteditable') === 'true'
    || element.getAttribute?.('role') === 'textbox');
}

function clearTicketActionError(host) {
  const slot = host?.querySelector('[data-ticket-action-error]');
  if (!slot) return;
  slot.hidden = true;
  slot.replaceChildren();
}

function showTicketReloadFailure(host, ticket) {
  staleAction = { id: ticket.id, version: ticket.version };
  const bar = host?.querySelector('.ticket-actionbar');
  if (bar) {
    for (const control of bar.querySelectorAll('button')) control.disabled = true;
  }
  const slot = host?.querySelector('[data-ticket-action-error]');
  const textValue = t('変更は保存しました。最新の内容を読み込めませんでした。');
  if (!slot) {
    notify(textValue);
    return;
  }
  slot.replaceChildren();
  const text = document.createElement('span');
  text.textContent = textValue;
  slot.append(text);
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.className = 'button secondary';
  reload.dataset.action = 'reload-ticket';
  reload.textContent = t('読み直す');
  slot.append(reload);
  slot.hidden = false;
}

function scrollAnchorKey(element) {
  if (!element) return '';
  if (element.hasAttribute('data-ticket-section')) return 'section:' + element.getAttribute('data-ticket-section');
  if (element.hasAttribute('data-ticket-info')) return 'info';
  if (element.hasAttribute('data-ticket-conversation')) return 'conversation';
  if (element.hasAttribute('data-ticket-extras')) return 'extras';
  return '';
}

function findScrollAnchor(container, key) {
  if (!container || !key) return null;
  if (key.startsWith('section:')) {
    return container.querySelector(`[data-ticket-section="${CSS.escape(key.slice(8))}"]`);
  }
  if (key === 'info') return container.querySelector('[data-ticket-info]');
  if (key === 'conversation') return container.querySelector('[data-ticket-conversation]');
  if (key === 'extras') return container.querySelector('[data-ticket-extras]');
  return null;
}

function captureScroll(container) {
  if (!container) return null;
  const top = container.scrollTop;
  const box = container.getBoundingClientRect();
  const candidates = container.querySelectorAll(
    '[data-ticket-section], [data-ticket-info], [data-ticket-conversation], [data-ticket-extras]',
  );
  for (const element of candidates) {
    const rect = element.getBoundingClientRect();
    if (rect.bottom > box.top + 1) {
      return { top, key: scrollAnchorKey(element), offset: rect.top - box.top };
    }
  }
  return { top, key: '', offset: 0 };
}

function restoreScroll(container, snapshot) {
  if (!container || !snapshot) return;
  container.scrollTop = snapshot.top;
  const anchor = findScrollAnchor(container, snapshot.key);
  if (!anchor) return;
  const box = container.getBoundingClientRect();
  const offset = anchor.getBoundingClientRect().top - box.top;
  const delta = offset - snapshot.offset;
  if (Math.abs(delta) > 0.5) container.scrollTop = Math.max(0, container.scrollTop + delta);
}

function ticketMerged(ticket) {
  return Boolean(ticket?.merged || ticket?.merged_into);
}

function updateTicketHeading(host, ticket, inPanel) {
  if (inPanel) {
    const title = host.querySelector('.detail-head h2');
    if (title) {
      if (title.textContent !== ticket.title) title.textContent = ticket.title;
      if (title.title !== ticket.title) title.title = ticket.title;
    }
    const ref = host.querySelector('.detail-head .detail-kind .mono');
    if (ref && ticket.number != null) {
      const label = number(ticket.number, ticket.kind);
      if (ref.textContent !== label) ref.textContent = label;
    }
  } else {
    const title = host.querySelector('.page-heading h1');
    if (title && title.textContent !== ticket.title) title.textContent = ticket.title;
  }
}

function syncActionBar(host, ticket, user, context) {
  const bar = host?.querySelector('.ticket-actionbar');
  if (!bar) return;
  const freshWrap = htmlElement(view.ticketActionBar(ticket, user, context));
  const freshBar = freshWrap?.querySelector('.ticket-actionbar');
  if (!freshBar) return;
  const oldState = bar.querySelector('.actionbar-state');
  const newState = freshBar.querySelector('.actionbar-state');
  if (oldState && newState) {
    const oldGroup = oldState.querySelector('[data-ticket-status-group]');
    const newGroup = newState.querySelector('[data-ticket-status-group]');
    if (oldGroup && newGroup) {
      const freshButtons = new Map([...newGroup.querySelectorAll('[data-ticket-status]')]
        .map((button) => [button.dataset.ticketStatus, button]));
      const oldButtons = [...oldGroup.querySelectorAll('[data-ticket-status]')];
      const sameKeys = oldButtons.length === freshButtons.size
        && oldButtons.every((button) => freshButtons.has(button.dataset.ticketStatus));
      if (sameKeys) {
        copyAttributes(oldGroup, newGroup);
        for (const oldButton of oldButtons) {
          const freshButton = freshButtons.get(oldButton.dataset.ticketStatus);
          copyAttributes(oldButton, freshButton);
          if (oldButton.textContent !== freshButton.textContent) oldButton.textContent = freshButton.textContent;
        }
      } else {
        oldGroup.replaceWith(newGroup);
      }
    } else if (oldGroup && !newGroup) {
      oldGroup.remove();
    } else if (!oldGroup && newGroup) {
      const anchor = oldState.querySelector(':scope > .badge, :scope > .priority, :scope > .actionbar-assignee');
      if (anchor) anchor.before(newGroup);
      else oldState.prepend(newGroup);
    }
    const oldBadges = [...oldState.querySelectorAll(':scope > .badge')];
    const newBadges = [...newState.querySelectorAll(':scope > .badge')];
    for (let index = 0; index < Math.max(oldBadges.length, newBadges.length); index += 1) {
      const oldBadge = oldBadges[index];
      const newBadge = newBadges[index];
      if (oldBadge && newBadge) {
        if (oldBadge.outerHTML !== newBadge.outerHTML) oldBadge.replaceWith(newBadge);
      } else if (oldBadge) {
        oldBadge.remove();
      } else if (newBadge) {
        const anchor = oldState.querySelector(':scope > .priority, :scope > .actionbar-assignee');
        if (anchor) anchor.before(newBadge);
        else oldState.append(newBadge);
      }
    }
    const oldPriority = oldState.querySelector('.priority');
    const newPriority = newState.querySelector('.priority');
    if (oldPriority && newPriority) {
      if (oldPriority.className !== newPriority.className) oldPriority.className = newPriority.className;
      if (oldPriority.textContent !== newPriority.textContent) oldPriority.textContent = newPriority.textContent;
    }
    const oldAssignee = oldState.querySelector('.actionbar-assignee');
    const newAssignee = newState.querySelector('.actionbar-assignee');
    if (oldAssignee && newAssignee && oldAssignee.outerHTML !== newAssignee.outerHTML) {
      oldAssignee.replaceWith(newAssignee);
    }
  }
  const oldButtons = bar.querySelector('.actionbar-buttons');
  const newButtons = freshBar.querySelector('.actionbar-buttons');
  if (newButtons) {
    if (!oldButtons) {
      const anchor = bar.querySelector('.actionbar-deadlines') ?? bar.querySelector('.actionbar-state');
      if (anchor) anchor.after(newButtons);
      else bar.append(newButtons);
    } else {
      const freshItems = [...newButtons.children];
      const oldItems = [...oldButtons.children];
      const used = new Set();
      for (const freshItem of freshItems) {
        const action = freshItem.getAttribute('data-action') ?? '';
        let match = oldItems.find((item) => !used.has(item)
          && (item.getAttribute('data-action') ?? '') === action);
        if (match) {
          used.add(match);
          copyAttributes(match, freshItem);
          if (match.innerHTML !== freshItem.innerHTML) match.innerHTML = freshItem.innerHTML;
        } else {
          match = freshItem;
        }
        oldButtons.append(match);
      }
      for (const item of oldItems) {
        if (!used.has(item) && item.parentElement === oldButtons) item.remove();
      }
    }
  } else if (oldButtons) {
    oldButtons.remove();
  }
}

function normalizedToolsHtml(info) {
  const tools = info?.querySelector('[data-ticket-tools]');
  if (!tools) return '';
  const clone = tools.cloneNode(true);
  for (const slot of clone.querySelectorAll('[data-knowledge-assist-slot]')) slot.replaceChildren();
  return clone.outerHTML;
}

function syncQuickFormForTicket(form, ticket) {
  if (!form || form.dataset.ticketId !== String(ticket.id)) return;
  const wasLoading = form.hasAttribute('data-assignment-loading') || form.hasAttribute('aria-busy');
  const stored = quickForms.get(form);
  const groups = stored?.groups ?? [];
  const agents = stored?.agents ?? [];
  const fresh = htmlElement(view.quickManageForm(ticket, groups, agents, false));
  if (!fresh) return;
  for (const name of ['status', 'groupId', 'assigneeId', 'impact', 'urgency']) {
    if (wasLoading && (name === 'groupId' || name === 'assigneeId')) continue;
    const oldSelect = form.elements.namedItem(name);
    const freshSelect = fresh.querySelector(`select[name="${name}"]`);
    if (!oldSelect || !freshSelect) continue;
    if (oldSelect.innerHTML !== freshSelect.innerHTML) oldSelect.innerHTML = freshSelect.innerHTML;
    copyAttributes(oldSelect, freshSelect);
    oldSelect.value = freshSelect.value;
  }
  const oldNotice = form.querySelector('[data-move-notice]');
  const freshNotice = fresh.querySelector('[data-move-notice]');
  if (oldNotice && freshNotice) oldNotice.hidden = freshNotice.hidden;
  form.dataset.version = String(ticket.version);
  form.dataset.ticketId = String(ticket.id);
  if (!wasLoading) {
    form.removeAttribute('aria-busy');
    form.removeAttribute('data-assignment-loading');
    form.dataset.assignmentReady = 'true';
  }
  const error = form.querySelector('.form-error');
  if (error) {
    error.hidden = true;
    error.textContent = '';
  }
  quickForms.set(form, { ticket, groups, agents, initial: quickInitial(ticket) });
  syncQuickForm(form);
}

function syncTicketInfo(host, ticket, user, context) {
  const info = host?.querySelector('[data-ticket-info]');
  if (!info) return;
  const freshInfo = htmlElement(view.ticketInformation(ticket, user, context));
  if (!freshInfo) return;
  const oldDl = info.querySelector('dl');
  const freshDl = freshInfo.querySelector('dl');
  if (oldDl && freshDl) {
    if (oldDl.outerHTML !== freshDl.outerHTML) oldDl.replaceWith(freshDl);
  } else if (!oldDl && freshDl) {
    info.prepend(freshDl);
  } else if (oldDl && !freshDl) {
    oldDl.remove();
  }
  const oldQuick = info.querySelector('[data-quick-manage]');
  const freshHasQuick = Boolean(freshInfo.querySelector('[data-quick-manage]'));
  if (oldQuick && !freshHasQuick) {
    oldQuick.remove();
  } else if (oldQuick) {
    syncQuickFormForTicket(oldQuick.querySelector('#quick-manage-ticket'), ticket);
  }
  const oldTools = info.querySelector('[data-ticket-tools]');
  const freshTools = freshInfo.querySelector('[data-ticket-tools]');
  if (normalizedToolsHtml(info) !== normalizedToolsHtml(freshInfo)) {
    if (oldTools && freshTools) {
      oldTools.replaceWith(freshTools);
    } else if (oldTools) {
      oldTools.remove();
    } else if (freshTools) {
      const anchor = info.querySelector('[data-quick-manage]') ?? info.querySelector('dl');
      if (anchor) anchor.after(freshTools);
      else info.append(freshTools);
    }
    if (freshTools?.querySelector('[data-knowledge-assist]')) {
      mountKnowledgeAssistHost(host, ticket, state.signal,
        () => host.isConnected && state.current?.id === ticket.id);
    }
  }
  const oldTransfer = [...info.querySelectorAll('[data-ticket-transfer]')];
  const freshTransfer = [...freshInfo.querySelectorAll('[data-ticket-transfer]')];
  const oldTransferHtml = oldTransfer.map((node) => node.outerHTML).join('');
  const freshTransferHtml = freshTransfer.map((node) => node.outerHTML).join('');
  if (oldTransferHtml !== freshTransferHtml) {
    if (oldTransfer.length) {
      const anchor = oldTransfer[0];
      for (const node of freshTransfer) anchor.before(node);
      for (const node of oldTransfer) node.remove();
    } else {
      for (const node of freshTransfer) info.append(node);
    }
  }
}

function syncTicketStateSections(flow, ticket, user) {
  if (!flow) return;
  const htmls = view.ticketStateSections(ticket, user);
  const actionbar = flow.querySelector(':scope > .ticket-actionbar-wrap');
  const info = flow.querySelector(':scope > [data-ticket-info]');
  const conversation = flow.querySelector(':scope > [data-ticket-conversation]');
  const syncKey = (key, html, afterNode) => {
    const existing = [...flow.querySelectorAll(`:scope > [data-ticket-section="${key}"]`)];
    const freshNodes = htmlNodes(html).filter((node) => node.nodeType === 1);
    const existingHtml = existing.map((node) => withoutAgoLabels(node.outerHTML)).join('');
    const freshHtml = freshNodes.map((node) => withoutAgoLabels(node.outerHTML)).join('');
    if (existingHtml === freshHtml) {
      return existing.length ? existing[existing.length - 1] : afterNode;
    }
    if (existing.length) {
      const anchor = existing[0];
      for (const node of freshNodes) anchor.before(node);
      for (const node of existing) node.remove();
    } else if (freshNodes.length) {
      if (afterNode && afterNode.parentNode === flow) {
        const reference = afterNode.nextSibling;
        for (const node of freshNodes) flow.insertBefore(node, reference);
      } else if (info && info.parentNode === flow) {
        const reference = info;
        for (const node of freshNodes) flow.insertBefore(node, reference);
      } else {
        const reference = conversation ?? flow.querySelector(':scope > [data-ticket-extras]') ?? null;
        for (const node of freshNodes) flow.insertBefore(node, reference);
      }
    }
    return freshNodes.length ? freshNodes[freshNodes.length - 1] : afterNode;
  };
  syncKey('overview', htmls.overview, actionbar ?? null);
  let after = info ?? actionbar ?? flow.firstElementChild ?? null;
  for (const key of ['loans', 'device', 'contract', 'fulfillment', 'outage', 'survey']) {
    after = syncKey(key, htmls[key], after);
  }
}

function updateReplyFormForTicket(form, ticket, user) {
  const staff = user?.role !== 'requester';
  const canMove = staff && ticket.can_manage && !['resolved', 'closed'].includes(ticket.status);
  const existing = form.querySelector('select[name="nextStatus"]');
  const label = existing?.closest('label') ?? null;
  if (!canMove) {
    if (label) label.remove();
    saveReplyDraft(form);
    return;
  }
  const entries = view.ticketNextStatusOptions(ticket);
  const draftNext = replyDrafts.get(replyDraftKey(ticket.id))?.nextStatus ?? '';
  const current = existing ? existing.value : draftNext;
  const value = Object.hasOwn(entries, current) ? current : '';
  if (existing) {
    const html = options(entries, value);
    if (existing.innerHTML !== html) existing.innerHTML = html;
    if (existing.value !== value) existing.value = value;
    saveReplyDraft(form);
    return;
  }
  const actions = form.querySelector('.reply-actions');
  if (!actions) return;
  const wrap = document.createElement('label');
  wrap.innerHTML = `${e(t('送信後の状態'))}<select name="nextStatus">${options(entries, value)}</select>`;
  const send = actions.querySelector('.reply-send');
  if (send) actions.insertBefore(wrap, send);
  else actions.append(wrap);
  saveReplyDraft(form);
}

function syncTicketConversation(host, ticket, data, previous) {
  const section = host?.querySelector('[data-ticket-conversation]');
  if (!section) return;
  const user = state.user;
  const auditor = Boolean(state.auditor?.granted);
  const oldReplies = conversationData?.ticketId === ticket.id ? conversationData.replies : null;
  const newReplies = Array.isArray(data.replies) ? data.replies : [];
  const history = section.querySelector('[data-conversation-history]');
  // The handoff summary and follow-up texts above and below the replies also
  // name the owner and the state, so compare what would be shown.
  const html = view.conversationHistory(ticket, newReplies, Boolean(data.truncated), user);
  const previousHtml = oldReplies ? view.conversationHistory(previous, oldReplies, Boolean(data.truncated), user) : null;
  if (history && (!oldReplies || withoutAgoLabels(previousHtml) !== withoutAgoLabels(html))) {
    const toggle = section.querySelector('[data-action="ticket-timeline-toggle"]');
    const timelineActive = Boolean(conversationTimeline);
    const timelinePending = Boolean(toggle?.disabled && !conversationTimeline);
    if (timelinePending) {
      destroyConversationTimeline();
      history.innerHTML = html;
      if (toggle) {
        toggle.disabled = false;
        toggle.setAttribute('aria-pressed', 'false');
        toggle.textContent = t('タイムライン表示');
      }
      void toggleConversationTimeline(toggle);
    } else if (timelineActive) {
      const oldHost = history.querySelector('[data-ticket-conversation-timeline]');
      if (oldHost) {
        const template = document.createElement('template');
        template.innerHTML = html;
        const freshHost = template.content.querySelector('[data-ticket-conversation-timeline]');
        const freshList = template.content.querySelector('[data-ticket-conversation-list]');
        if (freshHost) freshHost.replaceWith(oldHost);
        if (freshList) freshList.hidden = true;
        oldHost.hidden = false;
        if (toggle) {
          toggle.setAttribute('aria-pressed', 'true');
          toggle.textContent = t('標準表示に戻す');
        }
        history.replaceChildren(...template.content.childNodes);
      } else {
        history.innerHTML = html;
      }
    } else {
      history.innerHTML = html;
    }
    showHandoffDeadlines(host);
  }
  const merged = ticketMerged(ticket);
  const staffManager = ['agent', 'admin'].includes(user?.role) && ticket.can_manage;
  const handoff = staffManager && ticket.has_handoff;
  const assist = staffManager && !ticket.assist_dialog && !handoff && !merged && !newReplies.length
    && ticket.status === 'open' && !ticket.parent_ticket_id && !ticket.has_tasks
    && !ticket.schedule_id && !ticket.outage_id;
  const copilot = staffManager && !merged && !['resolved', 'closed'].includes(ticket.status) && !auditor;
  let handoffHost = section.querySelector('[data-ticket-handoff]');
  let assistHost = section.querySelector('[data-ticket-assist]');
  let copilotHost = section.querySelector('[data-ticket-copilot]');
  if (!handoff && handoffHost) {
    handoffHost.remove();
    handoffHost = null;
  }
  if (!assist && assistHost) {
    assistHost.remove();
    assistHost = null;
  }
  if (!copilot && copilotHost) {
    copilotHost.remove();
    copilotHost = null;
  }
  const heading = section.querySelector('.conversation-heading');
  const replyOrNotice = () => section.querySelector('#reply, [data-ticket-reply-unavailable]');
  const mountSignal = state.signal;
  const nodeCurrent = (node) => () => !mountSignal.aborted && host.isConnected
    && state.current?.id === ticket.id && node.isConnected;
  const mountAssistHost = (node) => {
    void import('../ticket-assist.js').then(({ mountAssist }) => {
      if (mountSignal.aborted || !host.isConnected || state.current?.id !== ticket.id || !node.isConnected
        || mountedHosts.has(node)) return;
      mountedHosts.add(node);
      mountAssist(node, ticket.id, mountSignal, nodeCurrent(node), (change) => {
        if (change === 'answered') return refreshAutoReply(host, ticket, mountSignal, nodeCurrent(node));
        assignmentChanged(ticket.id, change === 'lost');
      });
    }).catch((error) => { if (!mountSignal.aborted) console.error(error); });
  };
  const mountCopilotHost = (node) => {
    void import('../ticket-copilot.js').then(({ mountCopilot }) => {
      if (mountSignal.aborted || !host.isConnected || state.current?.id !== ticket.id || !node.isConnected
        || mountedHosts.has(node)) return;
      mountedHosts.add(node);
      mountCopilot(node, ticket.id, mountSignal, nodeCurrent(node));
    }).catch((error) => { if (!mountSignal.aborted) console.error(error); });
  };
  // Suggestions belong to one ticket version and assignee: read them again, but
  // leave the previous text in place until the answer arrives.
  const remountAssist = (node) => {
    // Not read yet: the first load will ask for the current version.
    if (!mountedHosts.has(node)) return node;
    const fresh = node.cloneNode(true);
    node.replaceWith(fresh);
    mountAssistHost(fresh);
    return fresh;
  };
  if (handoffHost) handoffHost = remountAssist(handoffHost);
  if (assistHost) assistHost = remountAssist(assistHost);
  if (handoff && !handoffHost) {
    handoffHost = htmlElement('<section class="ticket-assist" data-ticket-handoff hidden aria-live="polite"></section>');
    if (heading) heading.after(handoffHost);
    else section.prepend(handoffHost);
    mountAssistHost(handoffHost);
  }
  if (assist && !assistHost) {
    assistHost = htmlElement('<section class="ticket-assist" data-ticket-assist hidden aria-live="polite"></section>');
    const anchor = copilotHost ?? replyOrNotice() ?? null;
    if (anchor) section.insertBefore(assistHost, anchor);
    else section.append(assistHost);
    mountAssistHost(assistHost);
  }
  if (copilot && !copilotHost) {
    copilotHost = htmlElement('<section class="ticket-copilot" data-ticket-copilot hidden aria-live="polite"></section>');
    const anchor = replyOrNotice() ?? null;
    if (anchor) section.insertBefore(copilotHost, anchor);
    else section.append(copilotHost);
    mountCopilotHost(copilotHost);
  }
  const replyAllowed = !((ticket.status === 'closed'
    && !(ticket.incident_state && ticket.requester_id === user?.id)) || merged);
  let form = section.querySelector('#reply');
  const notice = section.querySelector('[data-ticket-reply-unavailable]');
  saveCurrentReplyDraft();
  if (replyAllowed) {
    if (form) {
      if (notice) notice.remove();
      updateReplyFormForTicket(form, ticket, user);
    } else {
      const draft = replyDrafts.get(replyDraftKey(ticket.id)) ?? {};
      const fresh = htmlElement(view.ticketReplyForm(ticket, { user, draft, articles: [], citation: null }));
      if (fresh) {
        if (notice) notice.replaceWith(fresh);
        else section.append(fresh);
        updateReplyFormForTicket(fresh, ticket, user);
        bindCitationContext(host, state.params, state.signal,
          () => host.isConnected && state.current?.id === ticket.id);
      }
    }
  } else {
    const html = view.replyUnavailableNotice(ticket, user);
    if (form) {
      const fresh = htmlElement(html);
      if (fresh) form.replaceWith(fresh);
      else form.remove();
    } else if (notice) {
      if (notice.outerHTML !== outerHtmlOfHtml(html)) {
        const fresh = htmlElement(html);
        if (fresh) notice.replaceWith(fresh);
        else notice.remove();
      }
    } else {
      const fresh = htmlElement(html);
      if (fresh) section.append(fresh);
    }
  }
  rememberConversation(ticket, newReplies, data.conversationPage, user);
}

async function refreshTicketExtrasSla(host, ticket, signal, isActive) {
  const extrasHost = host?.querySelector('[data-ticket-extras]');
  let alerts = extrasHost && extrasAlerts.has(extrasHost) ? extrasAlerts.get(extrasHost) : null;
  try {
    const slaResult = await api('tickets/' + encodeURIComponent(ticket.id) + '/sla', { signal })
      .catch((error) => error);
    if (signal.aborted || !isActive()) return;
    if (failed(slaResult) && slaResult.status === 401) {
      sessionExpired();
      return;
    }
    if (alerts === null) {
      const result = await api('sla/alerts?' + new URLSearchParams({ ticketId: ticket.id, state: 'all' }), { signal })
        .catch((error) => error);
      if (signal.aborted || !isActive()) return;
      if (failed(result)) {
        if (result.status === 401) {
          sessionExpired();
          return;
        }
      } else {
        alerts = result.alerts ?? [];
        if (extrasHost?.isConnected) extrasAlerts.set(extrasHost, alerts);
      }
    }
    if (failed(slaResult) || !slaResult?.sla) return;
    const ui = await slaUi();
    if (signal.aborted || !isActive()) return;
    const alertList = Array.isArray(alerts) ? alerts : [];
    const html = ui.slaPanel(slaResult.sla, alertList, state.user, ticket.guidance_delivered, ticket.status);
    if (extrasHost?.isConnected) {
      const current = extrasHost.querySelector('[data-sla-ticket]');
      const freshNodes = htmlNodes(html).filter((node) => node.nodeType === 1);
      const freshHtml = freshNodes.map((node) => node.outerHTML).join('');
      if (current) {
        if (current.outerHTML !== freshHtml) {
          const anchor = current;
          for (const node of freshNodes) anchor.before(node);
          current.remove();
        }
      } else if (freshNodes.length) {
        const anchor = extrasHost.querySelector('[data-ticket-merge-history], [data-ticket-delivery], [data-ticket-automation]');
        for (const node of freshNodes) {
          if (anchor) anchor.before(node);
          else extrasHost.append(node);
        }
      }
    }
    const deadlines = host?.querySelector('[data-ticket-deadlines]');
    if (deadlines) {
      const deadlineHtml = view.ticketDeadlines(slaResult.sla, ticket.status);
      const holder = document.createElement('div');
      holder.innerHTML = deadlineHtml;
      if (deadlines.innerHTML !== holder.innerHTML) deadlines.innerHTML = deadlineHtml;
    }
    showHandoffDeadlines(host);
  } catch (error) {
    if (!signal.aborted && isActive()) {
      if (error?.status === 401) sessionExpired();
      else console.error(error);
    }
  }
}

function updateListForTicket(ticket) {
  if (state.page !== 'tickets') {
    cache.invalidateLists();
    return;
  }
  if (!currentListQuery) return;
  const listHost = document.querySelector('#main [data-ticket-list]');
  if (!listHost) return;
  const top = dom.main.scrollTop;
  replaceListItem(cache.findTicket(ticket.id) ?? ticket);
  dom.main.scrollTop = top;
  // The server decides the deadline column, the order and whether the ticket
  // still belongs in a filtered list.
  scheduleCurrentListRefresh(state.signal, () => state.page === 'tickets', { quiet: true });
  if (document.querySelector('#main [data-view-count]')) {
    void refreshViewCounts(state.signal, false).catch(() => {});
  }
}

// The save went through but its ticket is no longer on screen (pane closed,
// another ticket opened, page left): the list still has to follow it.
function refreshListAfterLeaving(authKey) {
  if (authorizationKey(state.user) !== authKey) return;
  if (state.page === 'tickets' && currentListQuery) {
    scheduleCurrentListRefresh(state.signal, () => state.page === 'tickets', { quiet: true });
  } else cache.invalidateLists();
}

async function refreshTicketAfterStatus({ ticket, host, inPanel, detailSeq, lifecycleSignal, authKey }) {
  cancelInlineRefresh();
  const token = inlineRefreshToken;
  const controller = new AbortController();
  inlineRefreshAbort = controller;
  const signal = AbortSignal.any([lifecycleSignal, controller.signal]);
  const isActive = () => token === inlineRefreshToken
    && !signal.aborted && !lifecycleSignal.aborted && !state.signal.aborted
    && authorizationKey(state.user) === authKey
    && host?.isConnected && state.current?.id === ticket.id
    && (inPanel
      ? state.page === 'tickets' && !dom.detailPane.hidden && state.detailRecordId === ticket.id
        && detailSeq === detailSequence && dom.detailPane.contains(host)
      : state.page === 'ticket' && state.pathId === ticket.id
        && detailSeq === detailSequence && dom.main.contains(host));
  let data;
  try {
    data = await api('tickets/' + encodeURIComponent(ticket.id), { signal });
  } catch (error) {
    if (!isActive() || signal.aborted) return 'stale';
    if (error.status === 401) {
      sessionExpired();
      return 'session';
    }
    if (error.status === 403 || error.status === 404) {
      assignmentChanged(ticket.id, true);
      return 'lost';
    }
    showTicketReloadFailure(host, ticket);
    return 'reload-failed';
  }
  if (!isActive()) return 'stale';
  let viewer;
  try {
    viewer = data.viewer ? adoptViewer(data.viewer) : await verifyUser(signal);
  } catch (error) {
    if (!isActive()) return 'stale';
    if (error.status === 401) {
      sessionExpired();
      return 'session';
    }
    showTicketReloadFailure(host, ticket);
    return 'reload-failed';
  }
  if (!viewer || !isActive()) return 'stale';
  withTasks(data);
  const nextTicket = data.ticket;
  if (!nextTicket || nextTicket.id !== ticket.id) return 'stale';
  if (ticket.can_manage && !nextTicket.can_manage) {
    assignmentChanged(ticket.id, true);
    return 'lost';
  }
  if (authorizationKey(viewer) !== authKey) return 'stale';
  state.current = nextTicket;
  const scroll = captureScroll(host);
  try {
    const context = { auditor: Boolean(state.auditor?.granted) };
    updateTicketHeading(host, nextTicket, inPanel);
    syncActionBar(host, nextTicket, state.user, context);
    const flow = host.querySelector('[data-ticket-detail]');
    if (flow) {
      syncTicketStateSections(flow, nextTicket, state.user);
      syncTicketInfo(host, nextTicket, state.user, context);
      syncTicketConversation(host, nextTicket, data, ticket);
    }
  } finally {
    restoreScroll(host, scroll);
  }
  cache.patchTicket(nextTicket);
  updateListForTicket(nextTicket);
  void refreshTicketExtrasSla(host, nextTicket, signal, isActive);
  return 'ok';
}

async function ticketAction(button, run, message, { statusChange = false } = {}) {
  const ticket = state.current;
  if (!ticket) return true;
  const bar = button?.closest?.('.ticket-actionbar');
  if (bar?.dataset.busy === 'true') return true;
  if (staleAction && staleAction.id === ticket.id && staleAction.version === ticket.version) return true;
  if (statusChange && guardQuickForm(button)) return true;
  const inPanel = Boolean(dom.detailPane && !dom.detailPane.hidden && dom.detailPane.contains(button));
  const host = inPanel ? dom.detailPane : dom.main;
  const detailSeq = detailSequence;
  const lifecycleSignal = state.signal;
  const authKey = authorizationKey(state.user);
  const stillSameAction = () => !lifecycleSignal.aborted && !state.signal.aborted
    && authorizationKey(state.user) === authKey && host?.isConnected
    && state.current?.id === ticket.id
    && (inPanel
      ? state.page === 'tickets' && !dom.detailPane.hidden && state.detailRecordId === ticket.id
        && detailSeq === detailSequence && dom.detailPane.contains(host)
      : state.page === 'ticket' && state.pathId === ticket.id
        && detailSeq === detailSequence && dom.main.contains(host));
  const original = new Map();
  if (bar) {
    bar.dataset.busy = 'true';
    for (const control of bar.querySelectorAll('button')) {
      original.set(control, control.disabled);
      control.disabled = true;
    }
  }
  saveCurrentReplyDraft();
  try {
    await run();
    if (!stillSameAction()) {
      refreshListAfterLeaving(authKey);
      return true;
    }
    staleAction = null;
    saveCurrentReplyDraft();
    clearTicketActionError(host);
    const result = await refreshTicketAfterStatus({
      ticket, host, inPanel, detailSeq, lifecycleSignal, authKey,
    });
    if (result === 'session' || result === 'lost') return true;
    if (result !== 'ok') refreshListAfterLeaving(authKey);
    if (!stillSameAction() || result === 'stale') return true;
    notify(message);
    if ((result === 'ok' || result === 'reload-failed') && !isEditableFocus(deepActiveElement(), bar)) {
      focusAfterTicketAction(button, inPanel);
    }
  } catch (error) {
    if (!stillSameAction()) return true;
    if (bar?.isConnected) {
      const conflict = error?.code === 'CONFLICT';
      for (const [control, disabled] of original) {
        control.disabled = conflict ? true : disabled;
      }
      bar.removeAttribute('data-busy');
      if (conflict) staleAction = { id: ticket.id, version: ticket.version };
    }
    if (error?.status === 401) throw error;
    ticketActionError(error, button);
  } finally {
    if (bar?.isConnected) bar.removeAttribute('data-busy');
  }
  return true;
}

function changeTicketStatus(status, button, message) {
  const ticket = state.current;
  if (!ticket) return true;
  return ticketAction(button, () => api('tickets/' + encodeURIComponent(ticket.id), {
    method: 'PATCH', payload: statusPayload(state.current, status), operation: crypto.randomUUID(),
  }), message, { statusChange: true });
}

function ticketResolution(resolution, button, statusChange = false) {
  const ticket = state.current;
  if (!ticket) return true;
  return ticketAction(button, () => api('tickets/' + encodeURIComponent(ticket.id) + '/resolution', {
    method: 'POST',
    payload: { action: resolution, version: ticket.version },
    operation: crypto.randomUUID(),
  }), t(resolution === 'confirm' ? 'チケットをクローズしました。' : 'チケットを再開しました。'), { statusChange });
}

function openCloseConfirm(button) {
  const ticket = state.current;
  if (!ticket || pendingClose || dom.dialog.open) return true;
  if (guardQuickForm(button)) return true;
  pendingClose = { id: ticket.id, trigger: button };
  openDialog(t('チケットをクローズ'), `<div class="form-stack">
    <p>${e(t('クローズすると、担当者は状態を戻せません。再開できるのは依頼者だけです。'))}</p>
    <div class="form-actions">
      <button type="button" class="button secondary" data-action="close-ticket-cancel">${e(t('キャンセル'))}</button>
      <button type="button" class="button danger" data-action="close-ticket-confirm">${e(t('クローズする'))}</button>
    </div>
  </div>`);
  dom.dialogContent.querySelector('[data-action="close-ticket-cancel"]')?.focus();
  return true;
}

dom.dialog.addEventListener('close', () => {
  if (!pendingClose || dom.dialog.open) return;
  const trigger = pendingClose.trigger;
  pendingClose = null;
  if (trigger?.isConnected) trigger.focus({ preventScroll: true });
});

async function renderTicketPage(params, pathId, signal, user) {
  const replayKey = teamsReplayKey;
  teamsReplayKey = null;
  const data = await api('tickets/' + encodeURIComponent(pathId ?? ''), { signal });
  if (signal.aborted) return null;
  const current = data.viewer ? adoptViewer(data.viewer) : await verifyUser(signal);
  if (signal.aborted || !current) return null;
  withTasks(data);
  state.current = data.ticket;
  cache.patchTicket(data.ticket);
  rememberConversation(data.ticket, data.replies, data.conversationPage, current);
  if (replayKey === replyDraftKey(data.ticket.id)) notify(getLanguage()==='en'
    ? 'Your earlier reply was already posted. No new reply was added.'
    : '前回の返信は登録済みです。今回は新しい返信を追加していません。');
  const active = () => !signal.aborted && state.page === 'ticket' && state.pathId === pathId;
  scheduleExtras(data.ticket, params, '#main', signal, active);
  return view.ticketView(data.ticket, data.replies, data.truncated, current, {
    articles: [], citation: null, auditor: Boolean(state.auditor?.granted),
    draft: replyDrafts.get(replyDraftKey(data.ticket.id)),
  })
    + extrasPlaceholder();
}

async function renderListPage(params, signal, user) {
  let navigation;
  let verified = null;
  const cachedNavigation = cache.getNavigation(user);
  if (cachedNavigation) {
    verified = await verifyUser(signal);
    if (!verified || signal.aborted) return null;
    navigation = cachedNavigation;
  } else {
    navigation = await loadNavigation(signal);
    if (signal.aborted) return null;
    cache.setNavigation(user, navigation);
  }

  const { queue, groupId, search } = listQuery(params, navigation);
  const userNow = verified ?? user;
  let cachedList = cache.getList(userNow, search);
  const usedCache = Boolean(cachedList);
  if (cachedList && !verified) {
    verified = await verifyUser(signal);
    if (!verified || signal.aborted) return null;
    cachedList = cache.getList(verified, search);
  }
  const activeUser = verified ?? userNow;
  currentListQuery = { user: activeUser, search };
  resetDisplayedPagesIfChanged(activeUser, search);

  const cachedMeta = cachedList ? cache.getListMeta(activeUser, search) : null;
  const cachedMultiPage = Boolean(cachedList && cachedMeta && cachedMeta.pageCount > 1);
  let validatedList = false;
  const id = params.get('id');
  const detailPromise = id
    ? api('tickets/' + encodeURIComponent(id), { signal }).catch((error) => error)
    : null;
  const listPromise = cachedList
    ? cachedMultiPage
      ? fetchListPages(search, signal, validationTarget(cachedMeta, cachedList)).then((result) => {
          cache.setList(activeUser, search, result.data, { pages: result.pages });
          validatedList = true;
          return result.data;
        })
      : Promise.resolve(cachedList)
    : api('tickets' + (search.size ? '?' + search : ''), { signal });
  const [list, detail] = await Promise.all([listPromise, detailPromise]);
  if (signal.aborted) return null;
  if (!cachedList && !validatedList) cache.setList(activeUser, search, list);
  rememberDisplayedPages(activeUser, search, cache.getListMeta(activeUser, search)?.pageCount ?? 1);
  indexDisplayedTickets(list?.tickets);

  let detailVisible = false;
  if (id) {
    if (detail instanceof Error) {
      if (detail.status === 401) throw detail;
      if (detail.status === 404) {
        cache.removeTicket(id);
        removeListItem(id);
      }
      showDetailError({ label:'チケット詳細', id, ref:'', title:t('チケット詳細'), error:detail });
    } else {
      detailVisible = true;
      withTasks(detail);
      state.current = detail.ticket;
      const previous = cache.findTicket(id);
      const changed = Boolean(previous && previous.updated_at !== detail.ticket.updated_at);
      cache.patchTicket(detail.ticket);
      showDetail({
        label:'チケット詳細', id: detail.ticket.id, ref: ticketRef(detail.ticket), title: detail.ticket.title,
        status: detailStatus(detail.ticket, activeUser),
        body: detailBody(detail.ticket, detail.replies, detail.truncated, activeUser, params, detail.conversationPage),
      });
      const current = () => !signal.aborted && state.detailRecordId === detail.ticket.id;
      scheduleExtras(detail.ticket, params, '#item-detail', signal, current);
      if (usedCache && changed && !validatedList) {
        scheduleListRefresh(activeUser, search, signal, current);
      }
    }
  }
  if (cachedList && !validatedList) {
    scheduleListRefresh(activeUser, search, signal, () => !signal.aborted);
  }
  if (params.get('new')) {
    await openTicketDialog();
    const next = new URLSearchParams(params);
    next.delete('new');
    history.replaceState(null, '', '#tickets' + (next.size ? '?' + next : ''));
  }
  const selected = detailVisible ? id : '';
  const filterContext = { role: activeUser.role, intake: activeUser.incident_intake, groups: navigation.groups, labels: navigation.labels, queue, groupId };
  const bulkList = activeUser.role !== 'requester';
  currentViewCountQuery = { groupId: groupId || navigation.groups[0]?.id || '' };
  viewCountQuery = currentViewCountQuery;
  const actions = activeUser.incident_proposals && !state.auditor?.granted
    ? `<div class="form-actions"><button class="button secondary" data-action="incident-proposals">${locale().startsWith('en')?'Incident proposals':'起票候補'}</button>${newTicket()}</div>`
    : newTicket();
  return header('チケット', '受け付けた問い合わせと対応状況を確認できます。', actions) +
    view.ticketListControls(params, filterContext, { ...filterContext, groupId: groupId || navigation.groups[0]?.id || '' }) +
    `<section class="card">${bulkList ? view.bulkBar(filterContext) + '<p class="bulk-result" data-bulk-result role="status" hidden></p>' : ''}<div data-ticket-list>${view.ticketTable(list.tickets, list.truncated, selected, { nextCursor: list.nextCursor, bulk: bulkList, selectedIds: [...bulkSelected] })}</div></section>`;
}

export async function render() {
  const { params, page, pathId, signal, user } = state;
  bulkRunToken += 1;
  bulkSelected.clear();
  bulkBusy = false;
  viewCountsSeq += 1;
  currentViewCountQuery = null;
  listRevalidationSeq += 1;
  listRevalidationAbort?.abort();
  listRevalidationAbort = null;
  view.setDraftUser(user);
  cancelDetail();
  postBulkRefresh = null;
  clearListRefresh();
  currentListQuery = null;
  cache.activate(user);
  if (user) watchAuthorization(signal);
  if (page === 'ticket') return renderTicketPage(params, pathId, signal, user);
  return renderListPage(params, signal, user);
}

export async function openDetail(id) {
  if (!id || state.page !== 'tickets') return false;
  resetConversation();
  cancelInlineRefresh();
  cache.activate(state.user);
  const sequence = ++detailSequence;
  detailRequest?.abort();
  const listContextKey = currentListQuery
    ? listKey(currentListQuery.user, currentListQuery.search)
    : '';
  const samePostBulkRefresh = Boolean(listContextKey && postBulkRefresh?.key === listContextKey);
  // A post-bulk reload is already validating this list; opening a detail row
  // on the same page must not abort it.
  if (!samePostBulkRefresh) clearListRefresh();
  const controller = new AbortController();
  detailRequest = controller;
  const signal = AbortSignal.any([controller.signal, state.signal]);
  const previous = cache.findTicket(id);
  const cachedList = currentListQuery
    ? cache.getList(currentListQuery.user, currentListQuery.search)
    : null;
  const cachedMeta = cachedList
    ? cache.getListMeta(currentListQuery.user, currentListQuery.search)
    : null;
  const displayedPages = currentListQuery
    ? activeDisplayedPages(currentListQuery.user, currentListQuery.search)
    : 1;
  // The expanded page count outlives the 5-minute list cache TTL, so TTL
  // expiry must not downgrade ownership of the revalidation.
  const multiPage = Boolean(
    (cachedList && cachedMeta && cachedMeta.pageCount > 1) || displayedPages > 1
  );
  // The first page's revision cannot see an expanded page losing a row. For
  // a multi-page list, re-read every page the reader has displayed with the
  // current session and the same filter, then replace the cache.
  const listContext = currentListQuery
    ? {
        user: currentListQuery.user,
        search: currentListQuery.search,
        revision: cachedList?.revision ?? null,
        cached: cachedList,
        meta: cachedMeta,
        multiPage,
      }
    : null;
  if (listContext) rememberDetailListPosition(listContext.user, listContext.search);
  selectRow(id);
  showDetail({
    label:'チケット詳細', id, ref: ticketRef(previous), title: t('チケット詳細'),
    body: `<p class="loading" role="status">${e(t('読み込み中…'))}</p>`,
  });
  const multiPageList = Boolean(listContext?.multiPage);
  const revalidationSeq = multiPageList ? ++listRevalidationSeq : 0;
  let revalidationController = null;
  let settleRevalidation = () => {};
  let listSignal = state.signal;
  if (multiPageList) {
    listRevalidationAbort?.abort();
    revalidationController = new AbortController();
    revalidationController.done = new Promise((resolve) => { settleRevalidation = resolve; });
    listRevalidationAbort = revalidationController;
    listSignal = AbortSignal.any([state.signal, revalidationController.signal]);
  }
  const staleRevalidation = () => multiPageList && revalidationSeq !== listRevalidationSeq;
  let listLockAcquired = false;
  let snapshot = null;
  let pageListResult = null;
  let pageListReady = false;
  let listFinished = false;
  let listPageFailed = false;
  const finishListRevalidation = () => {
    if (!multiPageList || listFinished) return listPageFailed;
    listFinished = true;
    if (staleRevalidation()) {
      listPageFailed = true;
      return listPageFailed;
    }
    if (state.signal.aborted || state.loadingSession || !listContext || !currentListQuery
      || listKey(currentListQuery.user, currentListQuery.search)
        !== listKey(listContext.user, listContext.search)) {
      listPageFailed = true;
      return listPageFailed;
    }
    listPageFailed = !pageListReady || !pageListResult || pageListResult instanceof Error;
    if (listPageFailed) {
      listUnavailable();
      return listPageFailed;
    }
    cache.setList(state.user, listContext.search, pageListResult.data, { pages: pageListResult.pages });
    renderListData(cache.getList(state.user, listContext.search),
      state.user, listContext.search, snapshot);
    return listPageFailed;
  };
  try {
    if (staleRevalidation()) return true;
    if (multiPageList) {
      // Keep bulk actions locked while the expanded pages are hidden and
      // revalidated against the current session.
      listRefreshing += 1;
      listLockAcquired = true;
      syncBulkUi();
      snapshot = hideUnvalidatedPages(listContext.user, listContext.search);
    }
    const revisionRequest = listContext && !multiPageList && !samePostBulkRefresh
      ? api(revisionPath(listContext.search), { signal }).catch((error) => error)
      : Promise.resolve(null);
    // Expanded-page revalidation belongs to the list lifecycle, not the detail
    // pane: closing the pane cancels only its own detail fetch and still lets
    // the list restore its pages and bulk selection.
    const pageListRequest = listContext?.multiPage
      ? fetchListPages(listContext.search, listSignal,
          validationTarget(listContext.meta, listContext.cached, displayedPages)).catch((error) => error)
      : Promise.resolve(null);
    const [detail, revision, pageList] = await Promise.all([
      api('tickets/' + encodeURIComponent(id), { signal }).catch((error) => error),
      revisionRequest,
      pageListRequest,
    ]);
    pageListResult = pageList;
    pageListReady = true;
    if (staleRevalidation()) return true;
    if (state.signal.aborted) return true;
    for (const result of [detail, revision, pageList]) {
      if (result instanceof Error && result.status === 401) {
        cache.clear();
        sessionExpired();
        return true;
      }
    }
    if (sequence !== detailSequence || signal.aborted) {
      finishListRevalidation();
      return true;
    }
    // Successful detail reads carry the actor they just authorized, so the
    // second /me stays removed. A failed read has no viewer: re-check /me
    // before rendering the error, otherwise a list and private notes from a
    // previous session could survive beside a 404/403.
    const viewer = detail instanceof Error
      ? await verifyUser(signal)
      : detail.viewer ? adoptViewer(detail.viewer) : await verifyUser(signal);
    if (staleRevalidation() || signal.aborted || !viewer) return true;
    if (currentListQuery) currentListQuery.user = viewer;

    const pageFailed = multiPageList ? finishListRevalidation() : false;
    const revisionFailed = !multiPageList && Boolean(listContext) && !samePostBulkRefresh
      && revision instanceof Error;
    const revisionChanged = !multiPageList && Boolean(listContext) && !samePostBulkRefresh
      && !revisionFailed && (!revision?.revision || revision.revision !== listContext.revision);
    if (!multiPageList) {
      if (revisionFailed) listUnavailable();
      else if (revisionChanged) listLoading();
    }

    if (detail instanceof Error) {
      if (detail.status === 404) {
        cache.removeTicket(id);
        removeListItem(id);
      }
      showDetailError({ label:'チケット詳細', id, ref:'', title:t('チケット詳細'), error:detail });
      if (!multiPageList && detail.status === 404 && !revisionFailed && !revisionChanged
        && !samePostBulkRefresh) {
        scheduleCurrentListRefresh(signal, () => sequence === detailSequence && !signal.aborted);
      }
    } else {
      withTasks(detail);
      state.current = detail.ticket;
      const changed = Boolean(previous && previous.updated_at !== detail.ticket.updated_at);
      cache.patchTicket(detail.ticket);
      if (!multiPageList) {
        replaceListItem(cache.findTicket(detail.ticket.id) ?? detail.ticket);
        selectRow(id);
      }
      showDetail({
        label:'チケット詳細', id: detail.ticket.id, ref: ticketRef(detail.ticket), title: detail.ticket.title,
        status: detailStatus(detail.ticket, viewer),
        body: detailBody(detail.ticket, detail.replies, detail.truncated, viewer, state.params, detail.conversationPage),
      });
      const current = () => sequence === detailSequence && !signal.aborted
        && state.detailRecordId === detail.ticket.id;
      scheduleExtras(detail.ticket, state.params, '#item-detail', signal, current);
      if (!multiPageList && changed && !revisionFailed && !revisionChanged && !samePostBulkRefresh) {
        scheduleCurrentListRefresh(signal, () => sequence === detailSequence && !signal.aborted);
      }
    }
    if (multiPageList) {
      if (!pageFailed && !(detail instanceof Error && detail.status === 404)) selectRow(id);
    }
    if (!multiPageList && revisionChanged) {
      await refreshList(state.user, listContext.search, state.signal,
        () => !state.signal.aborted && state.page === 'tickets');
    }
    return true;
  } catch (error) {
    if (staleRevalidation() || sequence !== detailSequence || isAbort(error)) return true;
    if (error.status === 401) {
      cache.clear();
      sessionExpired();
      return true;
    }
    showDetailError({ label:'チケット詳細', id, ref:'', title:t('チケット詳細'), error });
    return true;
  } finally {
    try {
      if (multiPageList && pageListReady && !staleRevalidation()) finishListRevalidation();
    } finally {
      if (listLockAcquired) {
        listRefreshing = Math.max(0, listRefreshing - 1);
        syncBulkUi();
      }
      if (revalidationController && listRevalidationAbort === revalidationController) {
        listRevalidationAbort = null;
      }
      settleRevalidation();
      if (sequence === detailSequence) detailRequest = null;
    }
  }
}

function handleTimelineAccessLost(ticketId, generation) {
  // An older-page read can fail because the cookie changed while this detail
  // stayed open. Only the still-current mount may clear the pane: a late
  // rejection from a replaced timeline must not touch another row or session.
  if (generation !== timelineGeneration || state.loadingSession || state.signal.aborted
    || state.detailRecordId !== ticketId || state.current?.id !== ticketId) return;
  cancelDetail();
  cache.clear();
  state.current = null;
  hideDetail();
  sessionExpired();
}

async function toggleConversationTimeline(button) {
  const section = button.closest('[data-ticket-conversation]');
  const list = section?.querySelector('[data-ticket-conversation-list]');
  const host = section?.querySelector('[data-ticket-conversation-timeline]');
  if (!section || !list || !host) return true;
  if (conversationTimeline) {
    destroyConversationTimeline();
    host.hidden = true;
    host.replaceChildren();
    list.hidden = false;
    button.setAttribute('aria-pressed', 'false');
    button.textContent = t('タイムライン表示');
    return true;
  }
  if (!conversationData || conversationData.ticketId !== state.current?.id) return true;
  const generation = ++timelineGeneration;
  const data = conversationData;
  button.disabled = true;
  try {
    const { mountTicketTimeline } = await import('../tickets-timeline.js');
    if (generation !== timelineGeneration || !button.isConnected || !section.isConnected
      || state.current?.id !== data.ticketId) return true;
    host.hidden = false;
    const handle = await mountTicketTimeline(host, data, {
      onAccessLost: () => handleTimelineAccessLost(data.ticketId, generation),
    });
    if (generation !== timelineGeneration || !button.isConnected || !host.isConnected
      || state.current?.id !== data.ticketId) {
      handle.destroy();
      return true;
    }
    conversationTimeline = handle;
    list.hidden = true;
    button.setAttribute('aria-pressed', 'true');
    button.textContent = t('標準表示に戻す');
  } catch (error) {
    if (generation !== timelineGeneration) return true;
    console.error(error);
    host.hidden = true;
    host.replaceChildren();
    list.hidden = false;
    button.setAttribute('aria-pressed', 'false');
    button.textContent = t('タイムライン表示');
    notify(t('タイムラインを表示できませんでした。'));
  } finally {
    if (button.isConnected) button.disabled = false;
  }
  return true;
}

// Only the confirmation step posts an outcome. Keep the exact request on
// the current panel so a lost response can be retried without a second post.
const outcomeAttempts = new WeakMap();

async function respondToAssist(action, button) {
  const panel = button.closest('[data-assist-followup]');
  const { current: ticket, user, signal } = state;
  const follow = ticket?.assist_followup;
  if (!panel?.isConnected || panel.hasAttribute('aria-busy') || signal.aborted
    || user?.role !== 'requester' || ticket?.requester_id !== user.id
    || follow?.canRespond !== true || follow.outcome || follow.replyId !== panel.dataset.assistFollowup) return true;
  const form = panel.closest('[data-ticket-conversation]')?.querySelector('#reply');
  if (!form || form.hasAttribute('aria-busy')) return true;
  const question = panel.querySelector('[data-assist-question]');
  const review = panel.querySelector('[data-assist-confirm]');
  const previous = outcomeAttempts.get(panel);
  if (action === 'assist-outcome') {
    const { outcome } = button.dataset;
    if (question.hidden || !['resolved', 'unresolved'].includes(outcome)) return true;
    const payload = { version: ticket.version, replyId: follow.replyId, outcome };
    if (outcome === 'unresolved') payload.language = getLanguage();
    if (previous?.payload.outcome !== outcome) outcomeAttempts.set(panel, { payload, operation: crypto.randomUUID() });
    question.hidden = true;
    review.innerHTML = view.assistConfirmation(outcome);
    const progress = review.querySelector('[data-assist-attempt]');
    if (progress) {
      const attempt = outcomeAttempts.get(panel);
      progress.value = attempt.payload.attempt || '';
      progress.addEventListener('change', () => {
        const request = { ...payload };
        if (progress.value) request.attempt = progress.value;
        outcomeAttempts.set(panel, {payload:request, operation:crypto.randomUUID()});
      });
    }
    review.hidden = false;
    review.querySelector('h3').focus();
    return true;
  }
  if (review.hidden || !previous) return true;
  if (action === 'assist-outcome-cancel') {
    review.hidden = true;
    review.replaceChildren();
    question.hidden = false;
    question.querySelector(`[data-outcome="${previous.payload.outcome}"]`).focus();
    return true;
  }
  const current = () => !signal.aborted && state.current === ticket && panel.isConnected;
  const refresh = message => {
    saveReplyDraft(form);
    cache.invalidateLists();
    return update(t(message));
  };
  const errorSlot = review.querySelector('.form-error');
  const controls = [...review.querySelectorAll('button,select'), form.querySelector('.reply-send button')];
  errorSlot.hidden = true;
  controls.forEach(control => { control.disabled = true; });
  panel.setAttribute('aria-busy', 'true');
  try {
    await api(`tickets/${encodeURIComponent(ticket.id)}/assist/outcome`, { ...previous, method: 'POST', signal });
    if (current()) await refresh('自動返信への回答を記録しました。');
  } catch (error) {
    if (!current()) return true;
    if (error.status === 401) return sessionExpired();
    if ([403, 404, 409].includes(error.status)) {
      await refresh('チケットが更新されました。最新の内容をご確認ください。');
    } else {
      errorSlot.textContent = t('回答を記録できたか確認できませんでした。もう一度お試しください。');
      errorSlot.hidden = false;
    }
  } finally {
    panel.removeAttribute('aria-busy');
    controls.forEach(control => { control.disabled = false; });
  }
  return true;
}

export async function action(name, button) {
  if (['handover-ticket','related-ticket','unlink-ticket'].includes(name)) {
    const ticket = state.current;
    const {openTransfer} = await import('../ticket-transfer.js');
    if (ticket !== state.current || !button.isConnected) return true;
    await openTransfer(name,button,ticket,move=>{
      cache.invalidateLists();
      if (!move) return update(t('チケットを更新しました。'));
      replyDrafts.delete(replyDraftKey(ticket.id));
      cancelDetail();
      hideDetail();
      state.current = null;
      history.replaceState(null,'','#tickets');
      return update(t('担当グループが変更されました。'));
    });
    return true;
  }
  if (name==='assist-add-progress') {
    const input=document.querySelector('#reply textarea[name="body"]');
    if (input) {
      input.focus();
      notify(getLanguage()==='en'?'Omit passwords and confidential details from your reply.':'パスワードや機密情報を除いて返信してください。');
    }
    return true;
  }
  if (name === 'bulk-clear') {
    clearBulkSelection();
    setBulkResult('');
    return true;
  }
  if (['bulk-accept', 'bulk-status-apply', 'bulk-label-add'].includes(name)) {
    const bar = bulkBarEl();
    if (name === 'bulk-accept') return runBulk('accept');
    const status = bar?.querySelector('[data-bulk-status]')?.value ?? '';
    const label = bar?.querySelector('[data-bulk-label]')?.value ?? '';
    if (name === 'bulk-status-apply') {
      if (!status) {
        setBulkResult(t('ステータスを選択してください。'), true);
        return true;
      }
      return runBulk('status', status);
    }
    if (!label) {
      setBulkResult(t('ラベルを選択してください。'), true);
      return true;
    }
    return runBulk('label', label);
  }
  if (['assist-outcome', 'assist-outcome-cancel', 'assist-outcome-submit'].includes(name)) {
    return respondToAssist(name, button);
  }
  if (name === 'outage-link-open' || name === 'outage-link-confirm') return (await import('../outage-link.js')).action(name, button);
  if (name === 'reply-template-open') {
    const textarea = document.querySelector('#reply textarea[name="body"]');
    if (textarea) openTemplatePicker(textarea, false);
    return true;
  }
  if (name === 'reply-template-pick') {
    const selection = ++templatePickSeq;
    button.disabled = true;
    try {
      await pickTemplate(button.dataset.id, selection);
    } catch (error) {
      if (selection !== templatePickSeq) return true;
      if (error.status === 401) return sessionExpired();
      notify(error.message);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
    return true;
  }
  if (name === 'ticket-timeline-toggle') return toggleConversationTimeline(button);
  if (name === 'ticket-load-more') return loadMoreTickets(button);
  if (name === 'manage-ticket') {
    const signal = state.signal;
    const ticket = state.current;
    button.disabled = true;
    try {
      const [{groups,agents},config] = await Promise.all([
        api('assignment-options', { signal }),
        state.user.incident_intake && ticket.incident_state && ticket.intake ? api('incident-options',{signal}) : null,
      ]);
      if (signal.aborted || state.current !== ticket) return true;
      openDialog(t('チケットを編集'), view.ticketManageForm(ticket,groups,agents));
      const form = document.querySelector('#manage-ticket');
      if (config) bindClassification(form,config,ticket);
      form.elements.groupId.addEventListener('change', () => {
        const moving = Boolean(ticket.incident_state && form.elements.groupId.value !== ticket.group_id);
        const notice = form.querySelector('[data-move-notice]');
        if (notice) notice.hidden = !moving;
        form.elements.status.disabled = form.elements.assigneeId.disabled = moving;
        form.elements.assigneeId.innerHTML = options(Object.fromEntries(agents.filter((agent) =>
          agent.group_id === form.elements.groupId.value).map((agent) => [agent.id,view.agentLabel(agent)])), '', t('未割り当て'));
      });
    } catch (error) {
      if (!signal.aborted) notify(error.message);
    } finally {
      button.disabled = false;
    }
    return true;
  }
  if (name === 'draft-from-ticket') {
    openDialog(t('チケットから記事を作成'), articleEditor({
      title: state.current.title,
      category: 'IT/' + t(categories[state.current.category]),
      body: '## 概要\n\n## 解決手順\n\n## 確認事項',
    }));
    return true;
  }
  if (name === 'accept-ticket') {
    const ticket = state.current;
    return ticketAction(button, () => api('tickets/' + encodeURIComponent(ticket.id) + '/accept', {
      method: 'POST', operation: crypto.randomUUID(),
    }), t('チケットを引き受けました。'), { statusChange: true });
  }
  if (name === 'resolve-ticket') {
    const ticket = state.current;
    return ticketAction(button, () => api('tickets/' + encodeURIComponent(ticket.id), {
      method: 'PATCH', payload: requestPayload(), operation: crypto.randomUUID(),
    }), t('解決済みにしました。依頼者の確認を待ちます。'), { statusChange: true });
  }
  if (name === 'set-ticket-status') {
    const status = button?.dataset.status ?? '';
    if (!status) return true;
    return changeTicketStatus(status, button, t('チケットを更新しました。'));
  }
  if (name === 'close-ticket') return openCloseConfirm(button);
  // The requester can reopen a closed ticket, so confirming needs no warning.
  if (name === 'confirm-ticket') return ticketResolution('confirm', button, true);
  if (name === 'close-ticket-cancel') {
    const pending = pendingClose;
    pendingClose = null;
    dom.dialog.close();
    if (pending?.trigger?.isConnected) pending.trigger.focus({ preventScroll: true });
    return true;
  }
  if (name === 'close-ticket-confirm') {
    const pending = pendingClose;
    pendingClose = null;
    dom.dialog.close();
    if (!pending || state.current?.id !== pending.id || !pending.trigger?.isConnected) return true;
    return changeTicketStatus('closed', pending.trigger, t('チケットをクローズしました。'));
  }
  if (name === 'reopen-ticket') {
    return ticketResolution('reopen', button, true);
  }
  if (name === 'reload-ticket') {
    const ticket = state.current;
    if (!ticket || button?.dataset.busy === 'true') return true;
    if (button) {
      button.dataset.busy = 'true';
      button.disabled = true;
    }
    const quick = document.querySelector('#quick-manage-ticket');
    const markDirty = Boolean(quick && quickFormDirty() && !quick.hasAttribute('data-dirty'));
    if (markDirty) quick.setAttribute('data-dirty', '');
    try {
      let allowed = true;
      try {
        const panel = await import('../detail-panel.js');
        if (panel?.canLeave && (await panel.canLeave()) === false) allowed = false;
      } catch {
        allowed = confirmDetailFallback();
      }
      if (!allowed) return true;
      staleAction = null;
      if (dom.detailPane && !dom.detailPane.hidden && dom.detailPane.contains(button)) {
        await openDetail(ticket.id);
      } else {
        cache.invalidateLists();
        await update('');
      }
    } finally {
      if (markDirty && quick?.isConnected) quick.removeAttribute('data-dirty');
      if (button?.isConnected) {
        button.disabled = false;
        delete button.dataset.busy;
      }
    }
    return true;
  }
  if (name === 'focus-assignee') {
    const focusSelect = () => {
      const select = document.querySelector('#quick-manage-ticket [name="assigneeId"]');
      if (!select) return;
      select.scrollIntoView?.({ block: 'center' });
      select.focus({ preventScroll: true });
    };
    const form = document.querySelector('#quick-manage-ticket');
    const select = form?.querySelector('[name="assigneeId"]');
    if (select?.disabled && form?.hasAttribute('aria-busy')) {
      let tries = 0;
      const timer = setInterval(() => {
        const currentForm = document.querySelector('#quick-manage-ticket');
        const current = currentForm?.querySelector('[name="assigneeId"]');
        if (!current || currentForm.dataset.assignmentReady === 'true' || ++tries > 100) {
          clearInterval(timer);
          if (current) {
            current.scrollIntoView?.({ block: 'center' });
            current.focus({ preventScroll: true });
          }
        }
      }, 50);
      return true;
    }
    focusSelect();
    return true;
  }
  if (name === 'article-draft-ticket') {
    const ticket = state.current;
    button.disabled = true;
    try {
      const result = await api('tickets/' + encodeURIComponent(ticket.id) + '/article-draft', {
        method: 'POST', payload: {}, operation: crypto.randomUUID(),
      });
      location.hash = '#knowledge?mode=drafts&draft=' + encodeURIComponent(result.draft.id);
      notify(t(result.reused ? '既存の下書きを開きました。' : 'チケットから下書きを作成しました。'));
    } catch (error) {
      button.disabled = false;
      if (error.status === 401) throw error;
      notify(error.message);
    }
    return true;
  }
  if (name === 'edit-labels') {
    button.disabled = true;
    try {
      const data = await api('desk/labels', { signal: state.signal });
      openDialog(t('ラベルを編集'), view.ticketLabelsEditor(state.current, data.labels ?? []));
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
    } finally {
      button.disabled = false;
    }
    return true;
  }
  if (name === 'merge-ticket') {
    button.disabled = true;
    try {
      const data = await api('tickets?queue=all', { signal: state.signal });
      mergeCandidates = data.tickets ?? [];
      mergePreview = null;
      openDialog(t('重複チケットの統合'), view.ticketMergeForm(state.current, mergeCandidates));
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
    } finally {
      button.disabled = false;
    }
    return true;
  }
  if (name === 'merge-confirm') {
    if (!mergePreview) return true;
    button.disabled = true;
    try {
      const sourceId = mergePreview.source.id;
      const targetId = mergePreview.target.id;
      await api('tickets/' + encodeURIComponent(sourceId) + '/merge', {
        method: 'POST',
        payload: {
          targetId,
          sourceVersion: mergePreview.source.version,
          targetVersion: mergePreview.target.version,
          reason: '重複チケットの統合',
        },
        operation: crypto.randomUUID(),
      });
      mergePreview = null;
      cache.invalidateLists();
      document.querySelector('#dialog')?.close();
      location.hash = '#tickets?id=' + encodeURIComponent(targetId);
      notify(t('チケットを統合しました。旧番号からも追跡できます。'));
    } catch (error) {
      button.disabled = false;
      if (error.status === 401) throw error;
      const slot = document.querySelector('#dialog .form-error');
      if (slot) {
        slot.textContent = error.message;
        slot.hidden = false;
      } else {
        notify(error.message);
      }
    }
    return true;
  }
  if (name === 'sla-scan-ticket') {
    button.disabled = true;
    try {
      const result = await api('tickets/' + encodeURIComponent(button.dataset.id) + '/sla/alerts', {
        method: 'POST', operation: crypto.randomUUID(),
      });
      cache.invalidateLists();
      await update(t('SLA アラートを再評価しました。') + ` (${result.alerts?.length ?? 0})`);
    } catch (error) {
      button.disabled = false;
      if (error.status === 401) throw error;
      notify(error.message);
    }
    return true;
  }
  if (name === 'sla-route-ticket') {
    button.disabled = true;
    try {
      const result = await api('tickets/' + encodeURIComponent(button.dataset.id) + '/route', {
        method: 'POST', operation: crypto.randomUUID(),
      });
      const message = result.routed ? t('カテゴリ別ルートを適用しました。')
        : result.reason === 'catalog_destination' ? t('カタログで指定された担当グループを維持します。')
          : result.reason === 'already_routed' ? t('すでにカテゴリ別ルートの担当グループです。')
            : t('変更はありません。');
      cache.invalidateLists();
      await update(message);
    } catch (error) {
      button.disabled = false;
      if (error.status === 401) throw error;
      notify(error.message);
    }
    return true;
  }
  if (name === 'ticket-asset-link') {
    button.disabled = true;
    try {
      await api('assets/' + encodeURIComponent(button.dataset.asset) + '/tickets', {
        method: 'POST',
        payload: { ticketId: button.dataset.ticket },
        operation: crypto.randomUUID(),
      });
      cache.invalidateLists();
      await update(t('資産を関連付けました。'));
    } catch (error) {
      button.disabled = false;
      if (error.status === 401) throw error;
      notify(error.message);
    }
    return true;
  }
  return false;
}

async function replyCitation(form) {
  const select = form.querySelector('[data-ticket-citation]');
  if (!select) return { value: '' };
  let loadState = citationLoads.get(select);
  if (!loadState && state.params.get('cite')) {
    bindCitationContext(form, state.params, state.signal, () => form.isConnected);
    loadState = citationLoads.get(select);
  }
  if (!loadState) return { value: select.value };
  if (loadState.pending) await loadState.pending;
  if (loadState.explicit && !loadState.loaded && !loadState.touched) {
    await loadState.load();
  }
  if (state.signal.aborted || !form.isConnected) return null;
  if (loadState.explicit && !loadState.loaded && !loadState.touched) {
    return { failed: true, value: select.value };
  }
  return { value: select.value };
}

function openTemplatePicker(textarea, fromSlash) {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  templateInsertion = { ticketId: state.current?.id, start: fromSlash ? Math.max(0, start - 1) : start, end, slash: fromSlash };
  openDialog(t('定型返信を挿入'), view.replyTemplatePicker());
  document.querySelector('#reply-template-search [name="q"]')?.focus();
  void searchTemplates('');
}

async function searchTemplates(q) {
  const seq = ++templateSearchSeq;
  try {
    const data = await api('reply-templates' + (q ? '?' + new URLSearchParams({ q }) : ''), { signal: state.signal });
    const slot = document.querySelector('[data-template-results]');
    if (seq !== templateSearchSeq || !slot) return;
    slot.innerHTML = view.replyTemplateResults(data.templates ?? []);
  } catch (error) {
    if (state.signal.aborted) return;
    if (error.status === 401) return sessionExpired();
    const slot = document.querySelector('[data-template-results]');
    if (slot) slot.innerHTML = `<p role="alert">${e(error.message)}</p>`;
  }
}

const plainTime = (iso) => new Intl.DateTimeFormat(locale(), {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo',
}).format(new Date(iso));

const citationProblems = {
  unreadable: '引用する記事版を閲覧できないため、引用は付けませんでした。',
  withdrawn: '記事が公開停止されているため、引用は付けませんでした。',
  superseded: '記事の新しい版が公開されているため、引用は付けませんでした。必要なら記事版を選び直してください。',
  requester: '依頼者が閲覧できない記事版のため、公開返信には引用を付けませんでした。',
};

// Insert a template: expand its variables with this ticket's values and put
// the text in the reply box for the agent to edit. Nothing is sent here.
async function pickTemplate(id, selection) {
  const form = document.querySelector('#reply');
  const insertion = templateInsertion;
  const ticketId = state.current?.id;
  if (!form || !insertion || !ticketId || insertion.ticketId !== ticketId) {
    document.querySelector('#dialog')?.close();
    return;
  }
  const visibility = String(new FormData(form).get('visibility') ?? 'public');
  const data = await api(`reply-templates/${encodeURIComponent(id)}/insert?` +
    new URLSearchParams({ ticketId, visibility }), { signal: state.signal });
  // Several choices can be in flight in the same picker. Only the
  // latest click may edit the draft, set the status or close the dialog.
  if (selection !== templatePickSeq || !form.isConnected ||
      state.current?.id !== ticketId || templateInsertion !== insertion ||
      !document.querySelector('#dialog[open] #reply-template-search')) return;
  const { text, unknown } = expandTemplate(data.template.body, data.values, {
    number, time: plainTime, unassigned: t('未割当'), noDue: t('期限なし'),
  });
  const textarea = form.elements.body;
  let start = Math.min(insertion.start, textarea.value.length);
  let end = Math.min(Math.max(insertion.end, start), textarea.value.length);
  // The "/" is replaced only if it is still where it was typed.
  if (insertion.slash && textarea.value.slice(start, end) !== '/') start = end;
  textarea.setRangeText(text, start, end, 'end');
  form.elements.templateId.value = data.template.id;
  const next = form.elements.nextStatus;
  // A template replaces the previous selection. Legacy pending cannot tell
  // a requester wait from a vendor wait, which have different SLA clocks.
  const requested = data.template.nextStatus ?? '';
  const applicable = next && [...next.options].some(option => option.value === requested && !option.disabled);
  if (next) next.value = applicable ? requested : '';
  showTemplateStatus(form, applicable ? '' : requested);
  const messages = [];
  const select = form.querySelector('[data-ticket-citation]');
  if (data.citation && select && !form.dataset.assistId) {
    const value = `${data.citation.articleId}:${data.citation.version}`;
    if (![...select.options].some((entry) => entry.value === value)) {
      select.add(new Option(`${data.citation.title ?? ''} v${data.citation.version}`, value));
    }
    select.value = value;
    const loadState = citationLoads.get(select);
    if (loadState) loadState.touched = true;
  }
  if (data.citationProblem) messages.push(t(citationProblems[data.citationProblem] ?? citationProblems.unreadable));
  if (unknown.length) messages.push(t('次の差し込み変数は分からないため、そのまま残しました:') + ' ' + unknown.join(' '));
  templateInsertion = null;
  document.querySelector('#dialog')?.close();
  textarea.focus();
  saveReplyDraft(form);
  notify([t('定型返信を挿入しました。内容を確認してから送信してください。'), ...messages].join(' '));
}

export function submitForm(form, values, formData) {
  if(form.dataset?.loan) {
    submit(form,'tickets/'+state.current.id+'/equipment','POST',{
      ...values,kind:form.dataset.kind,mode:form.dataset.loan,version:Number(form.dataset.version),
    },()=>{cache.invalidateLists();return update(t('チケットを更新しました。'));});
    return true;
  }
  if(form.id==='device-work') {
    submit(form,'tickets/'+state.current.id+'/device-work','POST',{
      version:Number(form.dataset.version),mode:values.mode,fault:values.fault,
    },()=>{cache.invalidateLists();return update(t('チケットを更新しました。'));});
    return true;
  }
  if(form.id==='contract-work') {
    submit(form,'tickets/'+state.current.id+'/contract-work','POST',{
      version:Number(form.dataset.version),mode:values.mode,
      fault:values.mode==='manual'?'none':values.fault,reason:values.reason,
    },()=>{cache.invalidateLists();return update(t('チケットを更新しました。'));});
    return true;
  }
  if (form.id === 'policy-question') {
    const composer=document.getElementById('reply');
    if(composer) saveReplyDraft(composer);
    submit(form,'tickets/'+state.current.id+'/assist/policy-question','POST',{
      token:form.dataset.token,answer:values.answer,
    },()=>{ cache.invalidateLists(); return update(t('チケットを更新しました。')); });
    return true;
  }
  if (form.id === 'assist-dialog') {
    const composer = document.getElementById('reply');
    if (composer) saveReplyDraft(composer);
    submit(form,'tickets/' + state.current.id + '/assist/dialog','POST',{
      ...values, action:values.action || 'answer', version:state.current.version, step:Number(form.dataset.step),
    }, () => {
      cache.invalidateLists();
      return update(t('チケットを更新しました。'));
    });
    return true;
  }
  if (form.id === 'reply-template-search') {
    const first = document.querySelector('[data-template-results] [data-action="reply-template-pick"]');
    if (first) first.click();
    return true;
  }
  if (form.id === 'create-ticket') {
    if (!values.onBehalfOf) delete values.onBehalfOf;
    if (['email','teams'].includes(values.channel)) {
      values.channelCompany=form.dataset.company;
      values.messageId=form.dataset.messageId ??= crypto.randomUUID();
    }
    if (values.application === '__other__') values.application = values.otherApp;
    delete values.otherApp;
    if (values.policyAutoReply) values.policyAutoReply=true;
    if (values.policyQuestion) values.policyQuestion=true;
    if (values.dialogue) values.dialogue = true;
    if (values.limitedVersion) values.limitedVersion = Number(values.limitedVersion);
    if (values.shadowVersion) values.shadowVersion = Number(values.shadowVersion);
    if (values.externalAssist) values.externalAssist = values.externalAssist.split(',');
    if (values.policyAssist) values.policyAssist = true;
    if (values.knowledgeAssist) values.knowledgeAssist = values.knowledgeAssist.split(',');
    submit(form,'tickets','POST',{ ...values, impact:Number(values.impact), urgency:Number(values.urgency) }, (result) => {
      if (!values.onBehalfOf) view.clearTicketDraft();
      cache.invalidateLists();
      location.hash = '#ticket/' + result.targetId;
    });
    return true;
  }
  if (form.id === 'manage-ticket') {
    submit(form,'tickets/' + state.current.id,'PATCH',{
      ...values, status:values.status ?? 'open', version:state.current.version, impact:Number(values.impact), urgency:Number(values.urgency), assigneeId:values.assigneeId || null,
    }, () => {
      cache.invalidateLists();
      return update(t('チケットを更新しました。'));
    });
    return true;
  }
  if (form.id === 'quick-manage-ticket') {
    if (form.hasAttribute('aria-busy') || form.dataset.assignmentReady !== 'true') return true;
    const ticket = state.current;
    if (!ticket) return true;
    submit(form, 'tickets/' + encodeURIComponent(ticket.id), 'PATCH', {
      version: ticket.version,
      status: values.status ?? (ticket.incident_state ?? ticket.status),
      category: ticket.category,
      impact: Number(values.impact ?? ticket.impact),
      urgency: Number(values.urgency ?? ticket.urgency),
      groupId: values.groupId ?? ticket.group_id,
      assigneeId: values.assigneeId || null,
      tags: ticket.tags ?? '',
    }, () => {
      cache.invalidateLists();
      return update(t('チケットを更新しました。'));
    }, () => {
      setTimeout(() => { if (form.isConnected) syncQuickForm(form); }, 0);
    });
    return true;
  }
  if (form.id === 'reply') {
    void (async () => {
      const citation = await replyCitation(form);
      if (!citation || !form.isConnected || form.closest('[data-ticket-conversation]')?.querySelector('[data-assist-followup][aria-busy]')) return;
      if (citation.failed) {
        notify(t('引用する記事版を読み込めませんでした。'));
        return;
      }
      let payload = { body:values.body, visibility:values.visibility ?? 'public' };
      if (staff() && form.dataset.assistId) {
        if (payload.visibility!=='public') return notify(t('公開返信を選択してから挿入してください。'));
        payload.assistId = form.dataset.assistId;
      }
      if (staff() && values.templateId) payload = { ...payload, templateId: values.templateId };
      if (staff() && citation.value) {
        const [articleId, versionValue] = String(citation.value).split(':');
        const articleVersion = Number(versionValue);
        if (articleId && Number.isInteger(articleVersion)) payload = { ...payload, articleId, articleVersion };
      }
      const ticketId = state.current.id;
      const expectedVersion = state.current.version + (payload.visibility === 'public' ? 1 : 0);
      const draftKey = replyDraftKey(ticketId);
      const nextStatus = staff() ? String(values.nextStatus ?? '') : '';
      let path='tickets/' + ticketId + '/replies';
      if (['email','teams'].includes(values.channel)) {
        const thread=state.current.channelThreads;
        path='channel-replies';
        payload={body:values.body,channel:values.channel,channelCompany:thread.company,
          inReplyTo:thread.refs[values.channel],messageId:form.dataset.messageId ??= crypto.randomUUID()};
      }
      await submit(form,path,'POST',payload,
        async (data) => {
          replyDrafts.delete(draftKey);
          cache.invalidateLists();
          if (!nextStatus || !data?.ticket) return update(t('投稿しました。'));
          // Check both the version shown before posting and the original
          // receipt. PATCH still protects the interval after this response.
          if (data.replyVersion !== expectedVersion || data.ticket.version !== data.replyVersion) {
            return update(t('返信は保存されています。チケットが更新されたため状態を変更していません。最新の会話と状態を確認してください。'));
          }
          try {
            await api('tickets/' + encodeURIComponent(ticketId), {
              method: 'PATCH', payload: statusPayload(data.ticket, nextStatus), operation: crypto.randomUUID(),
            });
          } catch (error) {
            if (error.status === 401) return sessionExpired();
            return update(t('投稿しました。状態は変更できませんでした。') + ' ' + errorMessage(error));
          }
          return update(t('投稿して状態を変更しました。'));
        });
    })().catch((error) => {
      if (state.signal.aborted) return;
      if (error.status === 401) {
        sessionExpired();
        return;
      }
      notify(error.message);
    });
    return true;
  }
  if (form.id === 'ticket-survey') {
    submit(form, 'tickets/' + state.current.id + '/survey', 'POST', {
      rating: Number(values.rating), comment: String(values.comment ?? '').trim(),
    }, () => update(t('ご回答ありがとうございました。')));
    return true;
  }
  if (form.id === 'ticket-labels') {
    const labelIds = formData.getAll('labelIds').map(String);
    const newLabels = values.labelName
      ? [{ name: values.labelName, color: values.labelColor || '#467DB0' }]
      : [];
    submit(form,'tickets/' + state.current.id + '/labels','PATCH',{
      version: state.current.version, labelIds, newLabels,
    }, async () => {
      cache.invalidateLists();
      cache.invalidateNavigation();
      document.querySelector('#dialog')?.close();
      await update(t('ラベルを保存しました。'));
    });
    return true;
  }
  if (form.id === 'ticket-merge') {
    const button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    const errorSlot = form.querySelector('.form-error');
    if (errorSlot) errorSlot.hidden = true;
    api('tickets/' + encodeURIComponent(state.current.id) + '/merge?' + new URLSearchParams({ targetId: values.targetId }), { signal: state.signal })
      .then((preview) => {
        mergePreview = preview;
        openDialog(t('統合の確認'), view.ticketMergePreview(preview));
      })
      .catch((error) => {
        if (button) button.disabled = false;
        if (error.status === 401) return;
        if (errorSlot) {
          errorSlot.textContent = error.message;
          errorSlot.hidden = false;
        } else {
          notify(error.message);
        }
      });
    return true;
  }
  return false;
}

export function change(event) {
  const form = event.target.form;
  if (form?.id === 'quick-manage-ticket') {
    handleQuickChange(form, event.target);
    return true;
  }
  if (handleBulkChange(event)) return true;
  return false;
}

export function input(event) {
  const form = event.target.form;
  if (form?.id === 'quick-manage-ticket') {
    handleQuickChange(form, event.target);
    return true;
  }
  if (form?.id === 'reply') {
    const target = event.target;
    if (target.name === 'nextStatus') showTemplateStatus(form);
    // "/" typed at the start of a line opens the reply template picker.
    if (staff() && target.name === 'body' && event.inputType === 'insertText' && event.data === '/') {
      const caret = target.selectionStart ?? target.value.length;
      const before = target.value.slice(0, Math.max(0, caret - 1));
      if (before === '' || before.endsWith('\n')) openTemplatePicker(target, true);
    }
    saveReplyDraft(form);
    return true;
  }
  if (form?.id === 'reply-template-search') {
    clearTimeout(templateSearchTimer);
    const q = String(event.target.value ?? '').trim();
    templateSearchTimer = setTimeout(() => { void searchTemplates(q); }, 200);
    return true;
  }
  if (form?.id === 'create-ticket') {
    if (!['title','description'].includes(event.target.name) || isComposingInput(event)) return true;
    updateSuggestions(form);
    return true;
  }
  if (form?.id === 'ticket-labels' && event.target.matches('[data-label-search]')) {
    const term = event.target.value.trim().toLocaleLowerCase();
    form.querySelectorAll('[data-label-row]').forEach((row) => {
      row.hidden = Boolean(term) && !row.dataset.labelName.includes(term);
    });
    return true;
  }
  return false;
}

// Tab counts never hold up the list: they are read after the page is in place
// and simply stay blank if the read fails or the page has moved on. Every
// request takes a monotonic sequence number so a slow earlier response cannot
// overwrite a fresher count, for example after a bulk action.
async function fillViewCounts(query, signal, seq, throwAbort = false) {
  if (!query || signal.aborted || !document.querySelector('#main [data-view-count]')) return false;
  try {
    const data = await api('tickets/views' + (query.groupId ? '?' + new URLSearchParams(query) : ''), { signal });
    if (signal.aborted) {
      if (throwAbort) throw abortFailure();
      return false;
    }
    if (seq !== viewCountsSeq) return false;
    for (const slot of document.querySelectorAll('#main [data-view-count]')) {
      const value = data?.views?.[slot.dataset.viewCount];
      slot.textContent = typeof value === 'number' ? String(value) : '';
    }
    return true;
  } catch (error) {
    if (error?.name === 'AbortError' || signal.aborted) {
      if (throwAbort) throw error?.name === 'AbortError' ? error : abortFailure();
      return false;
    }
    console.warn(error);
    return false;
  }
}

async function loadViewCounts(signal) {
  const query = viewCountQuery;
  viewCountQuery = null;
  const seq = ++viewCountsSeq;
  if (!query || !document.querySelector('#main [data-view-count]')) return;
  await listRefreshIdle;
  if (signal.aborted || seq !== viewCountsSeq) return;
  await fillViewCounts(query, signal, seq);
}

async function refreshViewCounts(signal, throwAbort = true) {
  const seq = ++viewCountsSeq;
  await fillViewCounts(currentViewCountQuery, signal, seq, throwAbort);
}

export function mount() {
  if (state.page === 'tickets') void loadViewCounts(state.signal);
  const quick = document.querySelector('#quick-manage-ticket');
  if (quick && !quickForms.has(quick) && state.current?.id === quick.dataset.ticketId) {
    bindQuickForm(quick, state.current, [], []);
  }
  pruneAndSyncBulkUi();
  if (state.page !== 'tickets' || !savedListPosition || !currentListQuery) return;
  const key = listKey(currentListQuery.user, currentListQuery.search);
  if (key !== savedListPosition.key) {
    savedListPosition = null;
    return;
  }
  const { top, focusId } = savedListPosition;
  savedListPosition = null;
  dom.main.scrollTop = top;
  if (state.detailRecordId) {
    detailListPosition = {
      key,
      authz: authorizationKey(currentListQuery.user),
      top,
    };
  }
  if (!focusId) return;
  setTimeout(() => {
    if (state.page !== 'tickets' || state.detailRecordId || state.signal.aborted) return;
    const row = [...document.querySelectorAll('#main [data-row-id]')]
      .find((element) => element.dataset.rowId === focusId);
    row?.querySelector('[data-open]')?.focus({ preventScroll: true });
  }, 0);
}

export function dispose() {
  bulkRunToken += 1;
  bulkSelected.clear();
  bulkBusy = false;
  postBulkRefresh = null;
  listRevalidationSeq += 1;
  listRevalidationAbort?.abort();
  listRevalidationAbort = null;
  viewCountsSeq += 1;
  if (state.page === 'tickets' && currentListQuery) {
    savedListPosition = {
      key: listKey(currentListQuery.user, currentListQuery.search),
      top: matchingDetailTop(currentListQuery.user, currentListQuery.search) ?? dom.main.scrollTop,
      focusId: selectedListId(),
    };
  }
  detailListPosition = null;
  clearSuggestions();
  cancelDetail();
  clearListRefresh();
  mergePreview = null;
  mergeCandidates = [];
}
