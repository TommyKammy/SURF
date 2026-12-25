// Detect reads and actions while a hash navigation is still rendering.
// Active only when SURF_HASH_DELAY_MS is a positive number so normal runs keep
// the exact same CDP traffic.
import { appendFileSync } from 'node:fs';

const requestedDelay = Number(process.env.SURF_HASH_DELAY_MS || 0);
const HASH_DELAY = Number.isFinite(requestedDelay) && requestedDelay > 0 ? requestedDelay : 0;
export const staleDelayMs = HASH_DELAY;

const NAV_SOURCE = `(() => {
  if (window.__surfNav) return;
  let handled = location.href, running = 0, started = false, ends = 0, seq = 0, listening = false;
  const endsNow = () => window.__surfTrace?.renderEnds ?? 0;
  const done = () => { handled = location.href; seq += 1; };
  window.addEventListener('hashchange', () => { if (!listening) done(); });
  const add = window.addEventListener;
  window.addEventListener = function (type, fn, ...rest) {
    if (type !== 'hashchange' || typeof fn !== 'function') return add.call(this, type, fn, ...rest);
    listening = true; done();
    return add.call(this, type, function (event) {
      running += 1; started = false;
      setTimeout(async () => { started = true; ends = endsNow(); try { await fn.call(window, event); } finally { running -= 1; if (!running) done(); } }, ${HASH_DELAY});
    }, ...rest);
  };
  for (const name of ['replaceState', 'pushState']) {
    const native = history[name];
    history[name] = function (...args) { const r = native.apply(this, args); if (!running) done(); return r; };
  }
  window.__surfNav = { state: () => {
    if (!running && location.href === handled) return null;
    if (running && started && (endsNow() > ends || document.querySelector('dialog[open]'))) return null;
    return seq + ' ' + location.href;
  } };
})()`;

const contexts = new WeakMap();

function contextFor(cdp) {
  let context = contexts.get(cdp);
  if (!context) {
    context = { states: new Map(), failure: null };
    contexts.set(cdp, context);
  }
  return context;
}

function stateFor(context, sessionId) {
  const key = sessionId ?? '';
  let state = context.states.get(key);
  if (!state) {
    state = { candidate: null, polling: null };
    context.states.set(key, state);
  }
  return state;
}

function callerFrames(stack) {
  return [...String(stack || '').matchAll(/((?:test\/)?[\w.-]+\.mjs):(\d+)/g)]
    .map((match) => `${match[1]}:${match[2]}`)
    .filter((frame) => !/^(?:test\/)?(?:chrome|company-helpers|stale-screen)\.mjs:/.test(frame));
}

function captureStack() {
  const limit = Error.stackTraceLimit;
  if (typeof limit === 'number' && limit < 50) {
    Error.stackTraceLimit = 50;
    try {
      return new Error().stack;
    } finally {
      Error.stackTraceLimit = limit;
    }
  }
  return new Error().stack;
}

function urlFromState(value) {
  const text = String(value ?? '');
  const space = text.indexOf(' ');
  return space < 0 ? text : text.slice(space + 1);
}

function report(context, entry) {
  const logPath = process.env.SURF_STALE_LOG;
  const at = callerFrames(entry.stack);
  if (logPath) {
    appendFileSync(logPath, JSON.stringify({
      kind: entry.kind,
      at,
      expression: entry.expression,
      url: entry.url,
    }) + '\n');
    return null;
  }
  const where = at.length ? at.join(' < ') : 'unknown caller';
  const error = new Error(
    `stale screen ${entry.kind} during navigation at ${where}\n`
    + `  url: ${entry.url}\n`
    + `  expression: ${entry.expression}`,
  );
  error.name = 'StaleScreenError';
  context.failure ??= error;
  return error;
}

function flushCandidates(context) {
  for (const state of context.states.values()) {
    if (!state.candidate) continue;
    const entry = state.candidate;
    state.candidate = null;
    report(context, entry);
  }
}

export async function installStaleScreen(cdp, sessionId) {
  if (!HASH_DELAY) return;
  await cdp.raw('Page.addScriptToEvaluateOnNewDocument', { source: NAV_SOURCE }, sessionId);
  try {
    await cdp.raw('Runtime.evaluate', { expression: NAV_SOURCE }, sessionId);
  } catch {
    // The new-document script still covers the next document.
  }
}

export function instrumentStaleScreen(cdp) {
  if (!HASH_DELAY) return;
  const originalClose = cdp.close.bind(cdp);
  cdp.close = (...args) => {
    const result = originalClose(...args);
    flushCandidates(contextFor(cdp));
    return result;
  };
  cdp.send = async (method, params = {}, sessionId) => {
    if (method !== 'Runtime.evaluate' || params.contextId) return cdp.raw(method, params, sessionId);
    const context = contextFor(cdp);
    if (context.failure) throw context.failure;
    const state = stateFor(context, sessionId);
    const stack = captureStack();
    const expression = params.expression;
    if (state.candidate && state.candidate.expression !== expression) {
      const candidate = state.candidate;
      state.candidate = null;
      const error = report(context, candidate);
      if (error) throw error;
    }
    if (state.polling !== expression) state.polling = null;
    const readState = () => cdp.raw('Runtime.evaluate', {
      expression: 'window.__surfNav?.state() ?? null',
      returnByValue: true,
    }, sessionId).then((response) => response.result?.value ?? null, () => null);
    const before = await readState();
    const result = await cdp.raw(method, params, sessionId);
    const after = await readState();
    if (before && before === after) {
      const value = result.result?.value;
      const entry = {
        kind: result.result?.type === 'undefined' ? 'action' : value ? 'read' : 'falsy',
        expression,
        stack,
        url: urlFromState(before),
      };
      if (state.candidate?.expression === expression) state.polling = expression;
      if (entry.kind !== 'read') {
        state.candidate = state.polling === expression ? null : entry;
      } else {
        state.candidate = null;
        const error = report(context, entry);
        if (error) throw error;
      }
    } else {
      state.candidate = null;
    }
    return result;
  };
}

export function takeStaleFailure(cdp) {
  if (!HASH_DELAY) return null;
  const context = contexts.get(cdp);
  if (!context) return null;
  flushCandidates(context);
  const failure = context.failure;
  context.failure = null;
  return failure;
}
