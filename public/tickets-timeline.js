/**
 * Read-only conversation timeline for the ticket detail pane.
 *
 * TimeMachineKit itself is imported with a dynamic `import()` only when the user
 * first switches the conversation to the timeline. The first page is the
 * already-authorized reply slice returned with the ticket detail; older pages
 * come from the opaque server cursor, one 20-reply page per request.
 *
 * Posting stays in the existing SURF reply form. This timeline is read-only,
 * so TimeMachineKit never renders entry actions or its composer.
 */

import { t } from './ui.js';

export const TIMELINE_PAGE_SIZE = 20;
export const CITED_EVENT = 'comment.created.cited';
// Keep the DTO inside TimeMachineKit's plainTextBytesMax; the full authorized
// body still comes from the in-memory reply map through the custom renderer.
const PLAIN_TEXT_BYTES_MAX = 16 * 1024;
const PROVIDER_CODES = new Set([
  'ACCESS_DENIED', 'SESSION_EXPIRED', 'VIEW_CHANGED', 'CURSOR_EXPIRED',
  'RATE_LIMITED', 'UNAVAILABLE', 'CONTRACT_INVALID',
]);
// A cursor is opaque to the browser but bound to the signed-in viewer. A 400
// therefore means the stored cursor is no longer usable for this session, and
// the older pages must not be shown next to the previous viewer's entries.
const ACCESS_LOST_STATUSES = new Set([400, 401, 403, 404]);
const encoder = new TextEncoder();

function textBytes(value) {
  return encoder.encode(value).length;
}

export function replyBody(reply) {
  return String(reply?.body ?? '');
}

export function exceedsPlainTextLimit(reply) {
  return textBytes(replyBody(reply)) > PLAIN_TEXT_BYTES_MAX;
}

function abortError() {
  const error = new Error('The timeline read was aborted.');
  error.name = 'AbortError';
  return error;
}

function providerError(error, signal) {
  if (signal?.aborted || error?.name === 'AbortError') return abortError();
  if (error?.name === 'TimelineProviderError') return error;
  const hinted = typeof error?.code === 'string' && PROVIDER_CODES.has(error.code)
    ? error.code
    : null;
  const code = error?.status === 401 ? 'SESSION_EXPIRED'
    : error?.status === 403 ? 'ACCESS_DENIED'
      : error?.status === 410 ? 'CURSOR_EXPIRED'
        : error?.status === 429 ? 'RATE_LIMITED'
          : hinted ?? 'UNAVAILABLE';
  const wrapped = new Error(error?.message || t('履歴を読み込めませんでした。'));
  wrapped.name = 'TimelineProviderError';
  wrapped.code = code;
  if (Number.isSafeInteger(error?.retryAfterMs) && error.retryAfterMs >= 0) {
    wrapped.retryAfterMs = error.retryAfterMs;
  }
  return wrapped;
}

function contractError(message) {
  const error = new Error(message);
  error.name = 'TimelineProviderError';
  error.code = 'CONTRACT_INVALID';
  return error;
}

export function replyPagePath(ticketId, cursor) {
  return `tickets/${encodeURIComponent(String(ticketId))}/replies?cursor=${encodeURIComponent(String(cursor))}`;
}

export function entryFromReply(reply, scope, language) {
  const internal = reply.visibility === 'private';
  const body = replyBody(reply);
  const autoLabel = t(reply.auto_reply_source === 'draflow' ? '自動案内' : '自動返信');
  return {
    schemaVersion: 1,
    id: reply.id,
    projectionVersion: 1,
    scope,
    family: 'comment',
    eventType: reply.citation ? CITED_EVENT : 'comment.created',
    recordedAt: reply.created_at,
    audience: internal ? 'internal' : 'participants',
    actor: reply.auto_reply
      ? { kind: 'service', label: `${reply.author} · ${autoLabel}` }
      : { kind: 'user', label: String(reply.author ?? '') || '—' },
    summary: internal ? t('非公開メモ') : reply.auto_reply ? autoLabel : reply.citation ? t('引用付きの返信') : t('返信'),
    source: { name: 'surf' },
    contentState: 'visible',
    content: {
      kind: 'comment',
      body: {
        format: 'plain',
        text: exceedsPlainTextLimit(reply)
          ? (language === 'en' ? 'Long reply' : '長文の返信')
          : body,
      },
    },
  };
}

function uniqueReplies(replies) {
  const seen = new Set();
  return replies.filter((reply) => {
    if (!reply || typeof reply.id !== 'string' || seen.has(reply.id)) return false;
    seen.add(reply.id);
    return true;
  });
}

function selectEntries(entries, request) {
  const types = request?.filter?.eventTypes;
  return Array.isArray(types) && types.length
    ? entries.filter((entry) => types.includes(entry.eventType))
    : entries;
}

async function defaultLoadPage({ ticketId, cursor, signal }) {
  const { api } = await import('./core.js');
  return api(replyPagePath(ticketId, cursor), { signal });
}

/**
 * Provider backed by the detail response's first reply page and the opaque
 * server cursor for older pages. `loadPage` is injectable for UI tests.
 */
export function createReplyPager({
  ticketId,
  viewerKey,
  scope,
  replies = [],
  nextCursor = null,
  language = 'ja',
  pageSize = TIMELINE_PAGE_SIZE,
  loadPage = defaultLoadPage,
  onAccessLost = null,
}) {
  const viewId = `surf-ticket-${ticketId}`;
  const accessVersion = `${viewId}:${viewerKey}`;
  const initialReplies = (Array.isArray(replies) ? replies : []).slice(0, pageSize);
  const initialCursor = typeof nextCursor === 'string' && nextCursor.length > 0
    ? nextCursor
    : null;
  const repliesById = new Map();
  for (const reply of Array.isArray(replies) ? replies : []) {
    if (reply && typeof reply.id === 'string') repliesById.set(reply.id, reply);
  }
  const inFlight = new Map();
  let series = 0;

  function page(entries, cursor, request) {
    return {
      viewId,
      accessVersion,
      scope: request?.scope ?? scope,
      entries: selectEntries(entries, request),
      nextCursor: cursor,
      capabilities: { commentAudiences: [], maxCommentBytes: 0 },
    };
  }

  async function olderPage(request, cursor) {
    const requestSeries = series;
    const key = `${requestSeries}\u0000${cursor}`;
    let pending = inFlight.get(key);
    if (!pending) {
      pending = Promise.resolve().then(() => loadPage({
        ticketId,
        viewerKey,
        cursor,
        signal: request.signal,
      }));
      inFlight.set(key, pending);
      void pending.finally(() => {
        if (inFlight.get(key) === pending) inFlight.delete(key);
      }).catch(() => {});
    }
    let data;
    try {
      data = await pending;
    } catch (error) {
      if (!request.signal.aborted && ACCESS_LOST_STATUSES.has(error?.status)) {
        // The route clears the stale detail only when this mount is still
        // current; transient failures keep TimeMachineKit's normal retry path.
        try { onAccessLost?.(error); } catch (callbackError) { console.error(callbackError); }
      }
      throw providerError(error, request.signal);
    }
    if (request.signal.aborted || requestSeries !== series) throw abortError();
    if (!data || !Array.isArray(data.replies)) {
      throw contractError(t('履歴の応答を確認できませんでした。'));
    }
    const next = typeof data.nextCursor === 'string' && data.nextCursor.length > 0
      ? data.nextCursor
      : null;
    const fetched = uniqueReplies(data.replies);
    for (const reply of fetched) repliesById.set(reply.id, reply);
    return page(fetched.map((reply) => entryFromReply(reply, scope, language)), next, request);
  }

  return {
    repliesById,
    async list(request) {
      if (request.signal.aborted) throw abortError();
      if (request.cursor === undefined) {
        series += 1;
        const entries = initialReplies.map((reply) => entryFromReply(reply, scope, language));
        return page(entries, initialCursor, request);
      }
      if (typeof request.cursor !== 'string' || request.cursor.length === 0) {
        throw contractError(t('履歴のカーソルを確認できませんでした。'));
      }
      return olderPage(request, request.cursor);
    },
  };
}

/**
 * Renders the full authorized body from the local map as a text node and adds
 * the citation when present. Short bodies and the normal 8,000-character case
 * return no handle, so TimeMachineKit keeps its standard preview and expansion.
 */
function replyRenderer(replies) {
  return {
    mount(target, entry) {
      const reply = replies.get(entry.id);
      if (!reply || (!reply.citation && !exceedsPlainTextLimit(reply))) return null;
      const body = document.createElement('p');
      body.className = 'body';
      body.textContent = replyBody(reply);
      target.append(body);
      const citation = reply.citation;
      if (citation) {
        const line = document.createElement('p');
        line.className = 'body';
        if (!citation.visible) {
          line.textContent = t('引用された記事版は現在の権限では閲覧できません。');
        } else if (citation.articleId && citation.version) {
          const link = document.createElement('a');
          link.href = `#knowledge?id=${encodeURIComponent(citation.articleId)}&version=${encodeURIComponent(citation.version)}`;
          link.textContent = `${t('引用')}: ${citation.title ?? ''} v${citation.version}`;
          line.append(link);
        } else {
          line.textContent = `${t('引用')}: ${citation.title ?? ''}`;
        }
        target.append(line);
      }
      return { destroy() {} };
    },
  };
}

let timeMachineKit;
function loadTimeMachineKit() {
  timeMachineKit ??= import('./vendor/timemachinekit/timemachinekit.js').catch((error) => {
    timeMachineKit = null;
    throw error;
  });
  return timeMachineKit;
}

/**
 * Mounts the read-only timeline. `conversation` must be the exact payload for
 * the current ticket and viewer; it is never supplemented by a detail refetch.
 */
export async function mountTicketTimeline(host, conversation, { onAccessLost = null } = {}) {
  const ticketId = String(conversation?.ticketId ?? '');
  const viewerKey = String(conversation?.viewerKey ?? '');
  if (!ticketId || !viewerKey) throw new TypeError('A ticket and viewer are required.');
  const language = conversation.language === 'en' ? 'en' : 'ja';
  const scope = { tenantId: 'surf', subject: { type: 'ticket', id: ticketId } };
  const replies = Array.isArray(conversation.replies)
    ? conversation.replies.slice(0, 100)
    : [];
  const pager = createReplyPager({
    ticketId,
    viewerKey,
    scope,
    replies,
    nextCursor: conversation.nextCursor,
    language,
    onAccessLost,
  });
  const { createTimeline, ja } = await loadTimeMachineKit();
  const renderer = replyRenderer(pager.repliesById);
  const labels = {
    'eventType.comment.created': t('返信'),
    [`eventType.${CITED_EVENT}`]: t('引用付きの返信'),
  };
  const dictionary = language === 'ja' ? { ...ja, ...labels } : labels;
  host.replaceChildren();
  const instance = createTimeline(host, {
    context: { scope, viewerKey },
    provider: pager,
    createSubmissionId: () => crypto.randomUUID(),
    readonly: true,
    pageSize: TIMELINE_PAGE_SIZE,
    dictionary,
    locale: language === 'ja' ? 'ja-JP' : 'en-US',
    timeZone: 'Asia/Tokyo',
    theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
    // Register both renderers up front so replies fetched later get the same
    // citation and oversized-body handling as the first page.
    renderers: {
      [CITED_EVENT]: renderer,
      'comment.created': renderer,
    },
  });
  return {
    controller: instance.controller,
    destroy() {
      instance.destroy();
      host.replaceChildren();
    },
  };
}
