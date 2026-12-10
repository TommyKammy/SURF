import { api, sessionExpired, state } from '../core.js';
import { home, homeMetrics, homeMetricsError } from '../views/home.js';

let pendingMetrics = null;

export async function render() {
  const signal = state.signal;
  // The summary is started together with the recent list, but only the recent
  // list gates the first paint. Keeping the settled result avoids an
  // unhandled rejection when the route is left before the summary finishes.
  const metrics = api('home/metrics', { signal }).then(
    (data) => ({ data }),
    (error) => ({ error }),
  );
  pendingMetrics = { signal, metrics };
  const recent = await api('home/recent', { signal });
  if (signal.aborted || signal !== state.signal) return null;
  return home(state.user, recent.tickets, recent.articles);
}

function applyMetrics(request) {
  if (request.signal.aborted || request.signal !== state.signal) return;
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
      container.outerHTML = homeMetricsError();
      return;
    }
    const counts = result.data?.counts;
    container.outerHTML = counts ? homeMetrics(counts) : homeMetricsError();
  }).catch((error) => {
    if (!request.signal.aborted) console.error(error);
  });
}

export function mount() {
  const request = pendingMetrics;
  pendingMetrics = null;
  if (request) applyMetrics(request);
}

export function dispose() {
  pendingMetrics = null;
}
