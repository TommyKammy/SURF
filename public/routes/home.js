import { api, sessionExpired, state } from '../core.js';
import { loadTranslationPart } from '../ui.js';

// Each role's home view is imported only for that role.
let pendingMetrics = null;
let requesterView = null;

function today() {
  const from = new Date();
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setDate(to.getDate() + 1);
  return new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
}

export async function render() {
  const signal = state.signal;
  if (state.user.role !== 'requester') {
    const [data, view] = await Promise.all([
      api('home/today?' + today(), { signal }), import('../views/today.js'), loadTranslationPart('today'),
    ]);
    return signal.aborted || signal !== state.signal ? null : view.today(data);
  }
  // Only the recent list gates the first paint; the settled summary result
  // avoids an unhandled rejection when the route is left early.
  const metrics = api('home/metrics', { signal }).then((data) => ({ data }), (error) => ({ error }));
  pendingMetrics = { signal, metrics };
  const [recent, view] = await Promise.all([api('home/recent', { signal }), import('../views/home.js')]);
  if (signal.aborted || signal !== state.signal) return null;
  requesterView = view;
  return view.home(state.user, recent.tickets, recent.articles);
}

function applyMetrics(request) {
  const view = requesterView;
  if (request.signal.aborted || request.signal !== state.signal || !view) return;
  void request.metrics.then((result) => {
    if (request.signal.aborted || request.signal !== state.signal) return;
    const container = document.querySelector('#main [data-home-metrics]');
    if (!container?.isConnected) return;
    if (result.error) {
      if (result.error.name === 'AbortError') return;
      if (result.error.status === 401) {
        if (!state.loadingSession) {
          void Promise.resolve(sessionExpired()).catch((error) => console.error(error));
        }
        return;
      }
      container.outerHTML = view.homeMetricsError();
      return;
    }
    const counts = result.data?.counts;
    container.outerHTML = counts ? view.homeMetrics(counts) : view.homeMetricsError();
  }).catch((error) => {
    if (!request.signal.aborted) console.error(error);
  });
}

export function action(name, button) {
  if (name !== 'home-accept') return false;
  return import('../views/today.js').then((view) => view.accept(button));
}

export function mount() {
  const request = pendingMetrics;
  pendingMetrics = null;
  if (request) applyMetrics(request);
}

export function dispose() {
  pendingMetrics = null;
}
