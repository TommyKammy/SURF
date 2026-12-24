/**
 * DOM-free cache for the ticket list screen.
 *
 * The cache never decides visibility on its own. Callers must verify the
 * current authorization version with /me before reusing an entry, revalidate
 * a reused list against the revision returned with GET /tickets, and invalidate
 * list entries after a mutation. This module only keeps the navigation/list
 * payloads and patches summaries when a fresher ticket body has been read from
 * the API.
 */

const FILTER_IGNORED = new Set(['cursor', 'id', 'new', 'cite']);

function comparePairs(left, right) {
  if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
  if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
  return 0;
}

export function filterKey(search) {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search ?? '');
  return [...params.entries()]
    .filter(([key]) => !FILTER_IGNORED.has(key))
    .sort(comparePairs)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
}

export function ticketDraftKey(user) {
  if (!user) return '';
  if (user.company) return 'surf.company.ticket.' + JSON.stringify([user.company,user.id]);
  return 'surf.desk.ticket.' + user.id;
}

// /me exposes authz_version. The fallback keeps older payloads usable without
// silently treating a role, department or membership change as the same user.
export function authorizationKey(user) {
  if (!user) return '';
  const id = user.company ? JSON.stringify([user.company,user.id]) : user.id;
  if (user.authz_version !== undefined && user.authz_version !== null) {
    return `${id}|authz:${user.authz_version}`;
  }
  const groups = Array.isArray(user.groups)
    ? user.groups.map((group) => String(group?.id ?? group)).sort().join(',')
    : '';
  return `${id}|fallback:${user.role ?? ''}|${user.department ?? ''}|${user.active ?? ''}|${groups}`;
}

export function listKey(user, search) {
  return `${authorizationKey(user)}|${filterKey(search)}`;
}

// The server returns at most 100 rows per list page. A cache entry normally
// records its page boundaries in appendList, but inferring them here keeps
// entries created by older callers (or by tests) usable.
const inferredPageSize = 100;

function ticketRows(data) {
  return Array.isArray(data?.tickets) ? data.tickets : [];
}

function pageNextCursor(data) {
  return data && Object.hasOwn(data, 'nextCursor') ? (data.nextCursor ?? null) : null;
}

function inferredPages(data) {
  const rows = ticketRows(data);
  const nextCursor = pageNextCursor(data);
  if (!rows.length) return [{ cursor: null, count: 0, nextCursor }];
  const pages = [];
  for (let offset = 0; offset < rows.length; offset += inferredPageSize) {
    const count = Math.min(inferredPageSize, rows.length - offset);
    pages.push({
      cursor: null,
      count,
      nextCursor: offset + count >= rows.length ? nextCursor : null,
    });
  }
  return pages;
}

function normalizePages(value, data) {
  if (!Array.isArray(value) || value.length === 0) return inferredPages(data);
  return value.map((page) => ({
    cursor: page?.cursor ?? null,
    count: Number.isSafeInteger(page?.count) && page.count >= 0 ? page.count : 0,
    nextCursor: page && Object.hasOwn(page, 'nextCursor') ? (page.nextCursor ?? null) : null,
  }));
}

function ticketSummary(ticket) {
  const target = ticket?.merged_into && typeof ticket.merged_into === 'object' && !Array.isArray(ticket.merged_into)
    ? { id: ticket.merged_into.id ?? null, number: ticket.merged_into.number ?? null }
    : null;
  return {
    id: ticket.id,
    number: ticket.number,
    kind: ticket.kind,
    title: ticket.title,
    status: ticket.status,
    incident_state: ticket.incident_state ?? null,
    category: ticket.category,
    priority: ticket.priority,
    updated_at: ticket.updated_at,
    group_name: ticket.group_name,
    assignee: ticket.assignee ?? null,
    merged: Boolean(ticket.merged || target),
    merged_into: target,
    labels: Array.isArray(ticket.labels) ? ticket.labels : [],
  };
}

export function createTicketCache({ now = () => Date.now(), ttl = 5 * 60_000, maxLists = 8 } = {}) {
  let activeUserId;
  let navigation = null;
  let generation = 0;
  const lists = new Map();

  const expired = (entry) => ttl > 0 && now() - entry.at > ttl;

  function dropExpired() {
    for (const [key, entry] of lists) {
      if (expired(entry)) lists.delete(key);
    }
  }

  return {
    get generation() {
      return generation;
    },

    // Account switches discard every payload. A re-login as the same account
    // keeps the cache, but callers still verify authz_version before reuse.
    activate(user) {
      const id = user?.id ?? '';
      if (activeUserId !== undefined && activeUserId !== id) {
        navigation = null;
        lists.clear();
        generation += 1;
      }
      activeUserId = id;
    },

    getNavigation(user) {
      if (!navigation || navigation.key !== authorizationKey(user)) return null;
      if (expired(navigation)) {
        navigation = null;
        return null;
      }
      return navigation.data;
    },

    setNavigation(user, data) {
      navigation = { key: authorizationKey(user), data, at: now() };
      return data;
    },

    invalidateNavigation() {
      navigation = null;
      generation += 1;
    },

    getList(user, search) {
      dropExpired();
      const entry = lists.get(listKey(user, search));
      return entry ? entry.data : null;
    },

    // Page boundaries are cache metadata, not part of the API payload. Keeping
    // them lets the route re-read exactly the pages the user expanded without
    // treating the first page's revision as the revision of the whole list.
    getListMeta(user, search) {
      dropExpired();
      const entry = lists.get(listKey(user, search));
      if (!entry) return null;
      const pages = normalizePages(entry.pages, entry.data);
      return {
        pageCount: pages.length,
        firstPageCount: pages[0]?.count ?? 0,
        nextCursor: pageNextCursor(entry.data),
        pages: pages.map((page) => ({ ...page })),
      };
    },

    hasMore(user, search) {
      return Boolean(this.getListMeta(user, search)?.nextCursor);
    },

    hasMultiplePages(user, search) {
      return Boolean((this.getListMeta(user, search)?.pageCount ?? 1) > 1);
    },

    setList(user, search, data, { pages } = {}) {
      const key = listKey(user, search);
      lists.set(key, {
        key,
        data,
        at: now(),
        pages: normalizePages(pages, data),
      });
      while (lists.size > maxLists) lists.delete(lists.keys().next().value);
      return data;
    },

    // Append one keyset page without rebuilding the earlier rows. The first
    // page's revision stays authoritative so a later detail selection still
    // validates the same filter set. Duplicate IDs are ignored defensively.
    appendList(user, search, data) {
      const key = listKey(user, search);
      const entry = lists.get(key);
      if (!entry) return this.setList(user, search, data);
      const previous = entry.data ?? {};
      const rows = Array.isArray(previous.tickets) ? previous.tickets : [];
      const seen = new Set(rows.map((ticket) => ticket.id));
      const additions = (Array.isArray(data?.tickets) ? data.tickets : [])
        .filter((ticket) => ticket && !seen.has(ticket.id));
      const requestCursor = pageNextCursor(previous);
      const nextCursor = pageNextCursor(data);
      const pages = normalizePages(entry.pages, previous);
      pages.push({
        cursor: requestCursor,
        count: ticketRows(data).length,
        nextCursor,
      });
      const merged = {
        ...previous,
        ...data,
        tickets: [...rows, ...additions],
        revision: previous.revision ?? data?.revision ?? null,
        nextCursor,
      };
      entry.data = merged;
      entry.pages = pages;
      entry.at = now();
      return merged;
    },

    invalidateLists() {
      lists.clear();
      generation += 1;
    },

    findTicket(id) {
      for (const entry of lists.values()) {
        const found = entry.data?.tickets?.find((ticket) => ticket.id === id);
        if (found) return found;
      }
      return null;
    },

    patchTicket(ticket) {
      let changed = false;
      const summary = ticketSummary(ticket);
      for (const entry of lists.values()) {
        const rows = entry.data?.tickets;
        if (!Array.isArray(rows)) continue;
        const index = rows.findIndex((row) => row.id === ticket.id);
        if (index < 0) continue;
        rows[index] = { ...rows[index], ...summary };
        changed = true;
      }
      return changed;
    },

    removeTicket(id) {
      let changed = false;
      for (const entry of lists.values()) {
        const rows = entry.data?.tickets;
        if (!Array.isArray(rows)) continue;
        const next = rows.filter((row) => row.id !== id);
        if (next.length !== rows.length) {
          entry.data.tickets = next;
          changed = true;
        }
      }
      return changed;
    },

    clear() {
      navigation = null;
      lists.clear();
      generation += 1;
    },
  };
}
