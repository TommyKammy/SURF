import { api, dom, errorMessage, hideDetail, notify, openDialog, sessionExpired, showDetail, showDetailError, state, submit, update } from '../core.js';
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
let currentListQuery = null;
let viewCountQuery = null;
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

function failed(result) {
  return result instanceof Error;
}

function isAbort(error) {
  return state.signal.aborted || error?.name === 'AbortError';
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

// Also called by the shell when Esc or back closes the pane, so a detail
// still loading cannot reopen it when its response arrives.
export function cancelDetail() {
  resetConversation();
  detailSequence += 1;
  detailRequest?.abort();
  detailRequest = null;
}

function clearListRefresh() {
  if (listRefreshTimer) {
    clearTimeout(listRefreshTimer);
    listRefreshTimer = null;
  }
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
  return view.ticketPanel(ticket, replies, truncated, user, { articles: [], citation: null, draft: replyDrafts.get(replyDraftKey(ticket.id)) })
    + extrasPlaceholder();
}

function applyCitationContext(root, context, loadState) {
  const select = root?.querySelector('[data-ticket-citation]');
  if (!select || !context) return false;
  if (select.form?.dataset.assistId) return true; // do not replace the draft's pinned citation
  const previous = select.value;
  const requested = context.citation?.articleId && context.citation?.version
    ? `${context.citation.articleId}:${context.citation.version}`
    : '';
  select.innerHTML = view.citationOptions(context.articles, context.citation);
  // The first explicit load starts with the blank placeholder selected. Keep
  // the requested version unless the user has already chosen or cleared one.
  const desired = loadState?.touched ? previous : requested || previous;
  if ([...select.options].some((option) => option.value === desired)) {
    select.value = desired;
  } else if (!loadState?.touched && requested) {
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
    explicit: Boolean(params.get('cite')) && !select.form?.dataset.assistId,
    loaded: false,
    pending: null,
    touched: false,
    load: null,
  };
  citationLoads.set(select, loadState);
  select.addEventListener('change', () => { loadState.touched = true; }, { signal });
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

function replaceListItem(ticket) {
  const row = [...document.querySelectorAll('#main [data-row-id]')]
    .find((element) => element.dataset.rowId === ticket.id);
  if (!row) return;
  const selected = row.classList.contains('selected');
  const dueCell = row.querySelector('.due-cell');
  row.insertAdjacentHTML('beforebegin', view.ticketRow(ticket, selected ? ticket.id : '', { due: Boolean(dueCell) }));
  // A detail payload has no list deadline; keep the one the list computed.
  if (dueCell && !ticket.due) row.previousElementSibling?.querySelector('.due-cell')?.replaceWith(dueCell);
  row.remove();
}

function removeListItem(id) {
  const row = [...document.querySelectorAll('#main [data-row-id]')]
    .find((element) => element.dataset.rowId === id);
  row?.remove();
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
  let extras = '';
  let sla;
  try {
    ({html:extras, sla} = await ticketExtras(ticket, signal));
  } catch (error) {
    if (isAbort(error)) return;
    if (error.status === 401) {
      sessionExpired();
      return;
    }
    extras = `<p class="form-error" role="alert">${e(t('処理を完了できませんでした。'))}</p>`;
  }
  if (signal.aborted || !isCurrent()) return;
  const root = document.querySelector(selector);
  if (!root) return;
  const host = root.querySelector('[data-ticket-extras]');
  if (host) host.innerHTML = extras;
  const deadlines = root.querySelector('[data-ticket-deadlines]');
  if (deadlines) deadlines.innerHTML = sla ? view.ticketDeadlines(sla) : '';
  showHandoffDeadlines(root);
  bindCitationContext(root, params, signal, isCurrent);
  const assist = root.querySelector('[data-ticket-assist], [data-ticket-handoff]');
  if (assist) void import('../ticket-assist.js').then(({ mountAssist }) => {
    if (signal.aborted || !isCurrent() || !assist.isConnected) return;
    mountAssist(assist, ticket.id, signal, isCurrent, change => {
      if (change === 'answered') return refreshAutoReply(root, ticket, signal, isCurrent);
      assignmentChanged(ticket.id, change === 'lost');
    });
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

function validationTarget(meta, cached) {
  const loaded = Array.isArray(cached?.tickets) ? cached.tickets.length : 0;
  return {
    minPages: Math.max(1, meta?.pageCount ?? 1),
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
  return state.params.get('id') ?? state.detailRecordId ?? '';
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
    { nextCursor },
  );
  restoreListUi(snapshot, user, search);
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
    ? view.ticketTable(firstPage, false, selectedListId())
    : '') + `<p class="loading" role="status">${e(t('読み込み中…'))}</p>`;
  dom.main.scrollTop = snapshot.top;
  return snapshot;
}

function listUnavailable() {
  cache.invalidateLists();
  const host = document.querySelector('#main [data-ticket-list]');
  if (host) host.innerHTML = `<p class="form-error" role="alert">${e(t('チケット一覧を確認できませんでした。再読み込みしてください。'))}</p>`;
}

function listLoading() {
  cache.invalidateLists();
  const host = document.querySelector('#main [data-ticket-list]');
  if (host) host.innerHTML = `<p class="loading" role="status">${e(t('読み込み中…'))}</p>`;
}

async function refreshList(user, search, signal, isCurrent) {
  const controller = new AbortController();
  listRefreshController = controller;
  const combined = AbortSignal.any([signal, controller.signal]);
  const cached = cache.getList(user, search);
  const meta = cached ? cache.getListMeta(user, search) : null;
  const multiPage = Boolean(cached && meta && meta.pageCount > 1);
  const snapshot = multiPage ? hideUnvalidatedPages(user, search) : null;
  const generation = cache.generation;
  try {
    if (multiPage) {
      const result = await fetchListPages(search, combined, validationTarget(meta, cached));
      if (signal.aborted || controller.signal.aborted ||
        generation !== cache.generation || !isCurrent()) return null;
      cache.setList(user, search, result.data, { pages: result.pages });
      renderListData(result.data, user, search, snapshot);
      return result.data;
    }

    const data = await api(listPath(search), { signal: combined });
    if (signal.aborted || controller.signal.aborted ||
      generation !== cache.generation || !isCurrent()) return null;
    const previous = cache.getList(user, search);
    const listSnapshot = previous && listHost() ? captureListUi(user, search) : null;
    const merged = mergeListPage(previous, data);
    cache.setList(user, search, merged);
    renderListData(merged, user, search, listSnapshot);
    return merged;
  } catch (error) {
    if (isAbort(error) || signal.aborted || controller.signal.aborted || !isCurrent()) return null;
    if (error.status === 401) {
      cache.clear();
      sessionExpired();
      return null;
    }
    listUnavailable();
    return null;
  } finally {
    if (listRefreshController === controller) listRefreshController = null;
  }
}

function scheduleListRefresh(user, search, signal, isCurrent = () => true) {
  if (!cache.getList(user, search)) return;
  clearListRefresh();
  const generation = cache.generation;
  let end;
  listRefreshIdle = new Promise((resolve) => { end = resolve; });
  endListRefresh = end;
  listRefreshTimer = setTimeout(() => {
    listRefreshTimer = null;
    if (signal.aborted || generation !== cache.generation || !isCurrent()) return end();
    void refreshList(user, search, signal,
      () => generation === cache.generation && isCurrent()).finally(end);
  }, 0);
}

function scheduleCurrentListRefresh(signal, isCurrent) {
  if (!currentListQuery) return;
  scheduleListRefresh(currentListQuery.user, currentListQuery.search, signal, isCurrent);
}

async function loadMoreTickets(button) {
  const query = currentListQuery;
  const cached = query ? cache.getList(query.user, query.search) : null;
  const cursor = cached?.nextCursor;
  if (!query || !cached || !cursor) return true;
  const route = state.page;
  const generation = cache.generation;
  const expected = filterKey(query.search);
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    const search = new URLSearchParams(query.search);
    search.set('cursor', cursor);
    const data = await api(listPath(search), { signal: state.signal });
    if (state.signal.aborted || state.loadingSession || state.page !== route
      || currentListQuery !== query || cache.generation !== generation
      || filterKey(query.search) !== expected) return true;
    const latest = cache.getList(query.user, query.search) ?? cached;
    const merged = cache.appendList(query.user, query.search, data);
    const previousIds = new Set((latest.tickets ?? []).map((ticket) => ticket.id));
    const appended = (data.tickets ?? []).filter((ticket) => !previousIds.has(ticket.id));
    const host = document.querySelector('#main [data-ticket-list]');
    if (host) {
      host.innerHTML = view.ticketTable(merged.tickets, merged.truncated, state.params.get('id') ?? '',
        { nextCursor: merged.nextCursor });
    }
    const first = appended[0]
      ? document.querySelector(`#main [data-row-id="${CSS.escape(appended[0].id)}"] [data-open]`)
      : null;
    if (first) first.focus({ preventScroll: false });
    else document.querySelector('#main [data-ticket-pagination] [data-action="ticket-load-more"]')?.focus();
  } catch (error) {
    if (isAbort(error)) return true;
    if (isAccessLost(error)) {
      clearAccessLostList(route, generation, query, expected);
      return true;
    }
    button.disabled = false;
    button.removeAttribute('aria-busy');
    notify(error.message);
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
  const [sla, alerts, linked, suggestions] = await Promise.all([
    api('tickets/' + encodeURIComponent(ticket.id) + '/sla', { signal }).catch((error) => error),
    api('sla/alerts?' + new URLSearchParams({ ticketId: ticket.id, state: 'all' }), { signal })
      .catch((error) => error),
    api('tickets/' + encodeURIComponent(ticket.id) + '/assets', { signal }).catch((error) => error),
    suggestion,
  ]);
  const merged = await mergeRecords;
  if (signal.aborted) return {};
  for (const result of [sla, alerts, linked, suggestions, merged]) {
    if (result instanceof Error && result.status === 401) throw result;
  }
  let html = '';
  if (!failed(sla)) {
    const ui = await slaUi();
    const alertList = failed(alerts) ? [] : (alerts.alerts ?? []);
    html += ui.slaPanel(sla.sla, alertList, state.user, ticket.guidance_delivered);
  }
  if (!failed(linked)) {
    const ui = await assetsUi();
    html += ui.ticketAssetsPanel(ticket, linked.assets ?? []);
    if (!failed(suggestions) && suggestions) html += ui.assetSuggestions(ticket, suggestions.assets ?? []);
  }
  if (hasMergeHistory && !failed(merged)) html += mergeHistoryPanel(merged);
  html += `<div class="card padded ticket-attachment-host" data-ticket-attachments></div>`;
  if (ticket.can_manage && staff()) {
    html += `<section class="card padded" data-ticket-delivery aria-label="${e(t('支援提案と作業実行'))}"></section>`;
    html += `<section class="card padded" data-ticket-automation hidden></section>`;
  }
  return { html, sla:failed(sla) ? null : sla.sla };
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

async function mountTicketIntegration(ticket, selector, signal, isCurrent = () => true) {
  if (signal.aborted || !isCurrent()) return;
  const root = document.querySelector(selector);
  if (!root) return;
  const knowledge = root.querySelector('[data-knowledge-assist]');
  if (knowledge) mountWhenVisible(knowledge.parentElement, signal, isCurrent, async () => {
    try {
      const { mountKnowledgeAssist } = await import('../assist-knowledge.js');
      if (signal.aborted || !isCurrent() || !knowledge.isConnected) return;
      mountKnowledgeAssist(knowledge, ticket, signal, isCurrent, () => assignmentChanged(ticket.id, true));
    } catch (error) {
      if (!isAbort(error)) console.error(error);
    }
  });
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
  if (form.dataset.assistId) {
    const select = form.elements.citation;
    if (draft.body) {
      draft.assistId = form.dataset.assistId;
      if (select.value) {
        const [articleId, version] = select.value.split(':');
        draft.assistArticle = { articleId, version: Number(version), title: select.selectedOptions[0].text.replace(/ v\d+$/, '') };
      }
    } else {
      delete form.dataset.assistId;
      select.disabled = false;
      select.value = '';
      const load = citationLoads.get(select);
      if (load) load.loaded = false;
    }
  }
  if (!draft.body && draft.visibility === 'public' && !draft.nextStatus) replyDrafts.delete(replyDraftKey(id));
  else replyDrafts.set(replyDraftKey(id), draft);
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
  if (!intake) void api('assist/providers').then(({ providers, autoProvider, autoReplyProvider, shadow, limitedVersion, dialogue, policyQuestion, policyAutoReply }) => {
    if (form.isConnected && dom.dialog.open && !form.hasAttribute('aria-busy')) {
      form.querySelector('.form-error')?.insertAdjacentHTML('beforebegin', view.externalAssistConsent(providers, autoProvider, autoReplyProvider, shadow, limitedVersion, dialogue, policyQuestion, policyAutoReply));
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

async function ticketAction(button, run, message) {
  if (button) button.disabled = true;
  try {
    await run();
    cache.invalidateLists();
    await update(message);
  } catch (error) {
    if (button) button.disabled = false;
    if (error.status === 401) throw error;
    notify(error.message);
  }
  return true;
}

async function renderTicketPage(params, pathId, signal, user) {
  const replayKey = teamsReplayKey;
  teamsReplayKey = null;
  const data = await api('tickets/' + encodeURIComponent(pathId ?? ''), { signal });
  if (signal.aborted) return null;
  const current = data.viewer ? adoptViewer(data.viewer) : await verifyUser(signal);
  if (signal.aborted || !current) return null;
  state.current = data.ticket;
  cache.patchTicket(data.ticket);
  rememberConversation(data.ticket, data.replies, data.conversationPage, current);
  if (replayKey === replyDraftKey(data.ticket.id)) notify(getLanguage()==='en'
    ? 'Your earlier reply was already posted. No new reply was added.'
    : '前回の返信は登録済みです。今回は新しい返信を追加していません。');
  const active = () => !signal.aborted && state.page === 'ticket' && state.pathId === pathId;
  scheduleExtras(data.ticket, params, '#main', signal, active);
  return view.ticketView(data.ticket, data.replies, data.truncated, current, {
    articles: [], citation: null, draft: replyDrafts.get(replyDraftKey(data.ticket.id)),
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
  viewCountQuery = { groupId: groupId || navigation.groups[0]?.id || '' };
  const actions = activeUser.incident_proposals && !state.auditor?.granted
    ? `<div class="form-actions"><button class="button secondary" data-action="incident-proposals">${locale().startsWith('en')?'Incident proposals':'起票候補'}</button>${newTicket()}</div>`
    : newTicket();
  return header('チケット', '受け付けた問い合わせと対応状況を確認できます。', actions) +
    view.ticketViews(params, { ...filterContext, groupId: groupId || navigation.groups[0]?.id || '' }) +
    `<section class="card">${view.ticketFilters(params, filterContext)}<div data-ticket-list>${view.ticketTable(list.tickets, list.truncated, selected, { nextCursor: list.nextCursor })}</div></section>`;
}

export async function render() {
  const { params, page, pathId, signal, user } = state;
  view.setDraftUser(user);
  cancelDetail();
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
  cache.activate(state.user);
  const sequence = ++detailSequence;
  detailRequest?.abort();
  clearListRefresh();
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
  const multiPage = Boolean(cachedList && cachedMeta && cachedMeta.pageCount > 1);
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
  const snapshot = listContext?.multiPage
    ? hideUnvalidatedPages(listContext.user, listContext.search)
    : null;
  const revisionRequest = listContext && !listContext.multiPage
    ? api(revisionPath(listContext.search), { signal }).catch((error) => error)
    : Promise.resolve(null);
  const pageListRequest = listContext?.multiPage
    ? fetchListPages(listContext.search, signal,
        validationTarget(listContext.meta, listContext.cached)).catch((error) => error)
    : Promise.resolve(null);
  try {
    const [detail, revision, pageList] = await Promise.all([
      api('tickets/' + encodeURIComponent(id), { signal }).catch((error) => error),
      revisionRequest,
      pageListRequest,
    ]);
    if (sequence !== detailSequence || signal.aborted) return true;
    for (const result of [detail, revision, pageList]) {
      if (result instanceof Error && result.status === 401) {
        cache.clear();
        sessionExpired();
        return true;
      }
    }
    // Successful detail reads carry the actor they just authorized, so the
    // second /me stays removed. A failed read has no viewer: re-check /me
    // before rendering the error, otherwise a list and private notes from a
    // previous session could survive beside a 404/403.
    const viewer = detail instanceof Error
      ? await verifyUser(signal)
      : detail.viewer ? adoptViewer(detail.viewer) : await verifyUser(signal);
    if (signal.aborted || !viewer) return true;
    if (currentListQuery) currentListQuery.user = viewer;

    const multiPageList = Boolean(listContext?.multiPage);
    const pageFailed = multiPageList && (!pageList || pageList instanceof Error);
    const revisionFailed = !multiPageList && Boolean(listContext) && revision instanceof Error;
    const revisionChanged = !multiPageList && Boolean(listContext) && !revisionFailed
      && (!revision?.revision || revision.revision !== listContext.revision);
    if (multiPageList) {
      if (pageFailed) listUnavailable();
      else cache.setList(state.user, listContext.search, pageList.data, { pages: pageList.pages });
    } else if (revisionFailed) {
      listUnavailable();
    } else if (revisionChanged) {
      listLoading();
    }

    if (detail instanceof Error) {
      if (detail.status === 404) {
        cache.removeTicket(id);
        removeListItem(id);
      }
      showDetailError({ label:'チケット詳細', id, ref:'', title:t('チケット詳細'), error:detail });
      if (!multiPageList && detail.status === 404 && !revisionFailed && !revisionChanged) {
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
        body: detailBody(detail.ticket, detail.replies, detail.truncated, viewer, state.params, detail.conversationPage),
      });
      const current = () => sequence === detailSequence && !signal.aborted
        && state.detailRecordId === detail.ticket.id;
      scheduleExtras(detail.ticket, state.params, '#item-detail', signal, current);
      if (!multiPageList && changed && !revisionFailed && !revisionChanged) {
        scheduleCurrentListRefresh(signal, () => sequence === detailSequence && !signal.aborted);
      }
    }
    if (multiPageList && !pageFailed) {
      renderListData(cache.getList(state.user, listContext.search),
        state.user, listContext.search, snapshot);
      if (!(detail instanceof Error && detail.status === 404)) selectRow(id);
    }
    if (!multiPageList && revisionChanged) {
      await refreshList(state.user, listContext.search, state.signal,
        () => !state.signal.aborted && state.page === 'tickets');
    }
    return true;
  } catch (error) {
    if (sequence !== detailSequence || isAbort(error)) return true;
    if (error.status === 401) {
      cache.clear();
      sessionExpired();
      return true;
    }
    showDetailError({ label:'チケット詳細', id, ref:'', title:t('チケット詳細'), error });
    return true;
  } finally {
    if (sequence === detailSequence) detailRequest = null;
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
    }), t('チケットを引き受けました。'));
  }
  if (name === 'resolve-ticket') {
    const ticket = state.current;
    return ticketAction(button, () => api('tickets/' + encodeURIComponent(ticket.id), {
      method: 'PATCH', payload: requestPayload(), operation: crypto.randomUUID(),
    }), t('解決済みにしました。依頼者の確認を待ちます。'));
  }
  if (name === 'confirm-ticket' || name === 'reopen-ticket') {
    const ticket = state.current;
    const resolution = name === 'confirm-ticket' ? 'confirm' : 'reopen';
    return ticketAction(button, () => api('tickets/' + encodeURIComponent(ticket.id) + '/resolution', {
      method: 'POST',
      payload: { action: resolution, version: ticket.version },
      operation: crypto.randomUUID(),
    }), t(resolution === 'confirm' ? 'チケットをクローズしました。' : 'チケットを再開しました。'));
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

export function input(event) {
  const form = event.target.form;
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
// and simply stay blank if the read fails or the page has moved on.
async function loadViewCounts(signal) {
  const query = viewCountQuery;
  viewCountQuery = null;
  if (!query || !document.querySelector('#main [data-view-count]')) return;
  await listRefreshIdle;
  if (signal.aborted) return;
  try {
    const data = await api('tickets/views' + (query.groupId ? '?' + new URLSearchParams(query) : ''), { signal });
    if (signal.aborted) return;
    for (const slot of document.querySelectorAll('#main [data-view-count]')) {
      const value = data?.views?.[slot.dataset.viewCount];
      slot.textContent = typeof value === 'number' ? String(value) : '';
    }
  } catch (error) {
    if (!isAbort(error)) console.warn(error);
  }
}

export function mount() {
  if (state.page === 'tickets') void loadViewCounts(state.signal);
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
  if (state.page === 'tickets' && currentListQuery) {
    savedListPosition = {
      key: listKey(currentListQuery.user, currentListQuery.search),
      top: matchingDetailTop(currentListQuery.user, currentListQuery.search) ?? dom.main.scrollTop,
      focusId: state.params.get('id') ?? state.detailRecordId ?? '',
    };
  }
  detailListPosition = null;
  clearSuggestions();
  cancelDetail();
  clearListRefresh();
  mergePreview = null;
  mergeCandidates = [];
}
