/**
 * Shared intake helpers for article suggestions.
 *
 * The normal ticket dialog and the desk intake form build their search terms
 * differently, but both use the same debounce, Unicode length and request
 * lifecycle rules. Keeping this dependency-free lets either screen stay lazy
 * loaded without pulling in the other one.
 */

export const SUGGESTION_DELAY_TWO = 300;
export const SUGGESTION_DELAY_MANY = 200;

export function unicodeLength(value) {
  return Array.from(String(value ?? '')).length;
}

export function suggestionDelay(value) {
  const term = String(value ?? '').trim();
  const length = unicodeLength(term);
  if (length < 2) return null;
  return length === 2 ? SUGGESTION_DELAY_TWO : SUGGESTION_DELAY_MANY;
}

export function isComposingInput(event) {
  return Boolean(event?.isComposing) || event?.inputType === 'insertCompositionText';
}

// Existing intake semantics: prefer the title, otherwise use the description,
// and keep the server's 100-character intake bound.
export function intakeSuggestionTerm(title, description) {
  const value = String(title ?? '').trim() || String(description ?? '').trim();
  return value.slice(0, 100);
}

// Existing desk semantics: the body is part of the search term, so editing it
// can change the effective term even when the title stays the same.
export function deskSuggestionTerm(title, description) {
  return `${String(title ?? '')} ${String(description ?? '')}`.trim().slice(0, 120);
}

/**
 * Keep one suggestion request lifecycle per form.
 *
 * `update` is safe to call on every input event. The same effective term keeps
 * a displayed result, a pending timer or an in-flight request untouched.
 * A failed request may be retried by the next event with the same term. Every
 * result is checked against the current term and controller before rendering,
 * so a late response from an older term cannot replace newer suggestions.
 */
export function createArticleSuggestionController({
  load,
  render,
  clear,
  schedule = (callback, delay) => setTimeout(callback, delay),
  cancel = (timer) => clearTimeout(timer),
} = {}) {
  if (typeof load !== 'function' || typeof render !== 'function' || typeof clear !== 'function') {
    throw new TypeError('article suggestion controller requires load, render and clear callbacks');
  }

  let current = null;
  let disposed = false;

  function cancelTimer(entry) {
    if (entry.timer !== null) {
      cancel(entry.timer);
      entry.timer = null;
    }
  }

  function abort(entry) {
    cancelTimer(entry);
    if (entry.controller) {
      entry.controller.abort();
      entry.controller = null;
    }
  }

  function begin(entry) {
    cancelTimer(entry);
    const controller = new AbortController();
    entry.status = 'pending';
    entry.controller = controller;
    Promise.resolve()
      .then(() => load(entry.term, controller.signal))
      .then((articles) => {
        if (disposed || current !== entry || controller.signal.aborted) return;
        entry.controller = null;
        entry.status = 'done';
        entry.articles = Array.isArray(articles) ? articles : [];
        render(entry.articles, entry.term);
      }, () => {
        if (disposed || current !== entry || controller.signal.aborted) return;
        entry.controller = null;
        entry.status = 'failed';
      });
  }

  function scheduleEntry(entry) {
    const delay = suggestionDelay(entry.term);
    if (delay === null) return;
    entry.status = 'scheduled';
    entry.timer = schedule(() => {
      entry.timer = null;
      if (disposed || current !== entry) return;
      begin(entry);
    }, delay);
  }

  function update(value) {
    if (disposed) return;
    const term = String(value ?? '').trim();
    if (current && current.term === term) {
      if (current.status === 'failed') scheduleEntry(current);
      return;
    }
    if (current) {
      abort(current);
      current = null;
    }
    clear();
    if (suggestionDelay(term) === null) return;
    current = { term, status: 'idle', timer: null, controller: null, articles: null };
    scheduleEntry(current);
  }

  function reset() {
    if (current) {
      abort(current);
      current = null;
    }
    clear();
  }

  function destroy() {
    if (disposed) return;
    disposed = true;
    reset();
  }

  return {
    update,
    reset,
    destroy,
    get term() { return current?.term ?? ''; },
    get status() { return current?.status ?? 'idle'; },
  };
}
