/**
 * Stage 6 local integration screen.
 *
 * The dashboard component (public/integrations-ui.js) is lazy-loaded here.
 * Every card, test result, delivery, job and simulated request comes from the
 * real /api/v1/integrations endpoints; no mock fixture is embedded in the
 * route. External services are never contacted by the UI.
 */
import {
  api, closeDetail, notify, showDetail, state, update,
} from '../core.js';
import { escape as e, t } from '../ui.js';
import { localizeOperations } from '../operations-labels.js';

let uiPromise;
let unbindMain = null;
let unbindDetail = null;
let currentData = null;
let currentSource = null;

function integrationsUi() {
  uiPromise ??= import('../integrations-ui.js');
  return uiPromise;
}

function isAbort(error) {
  return state.signal.aborted || error?.name === 'AbortError';
}

const chatSources = ['slack', 'teams'];

function sourceDetail(data, source, threads) {
  const jobs = (data.jobs ?? []).filter((job) => job.source === source.source);
  const inbound = (data.inbound ?? []).filter((row) => (row.source ?? 'email') === source.source);
  const chat = chatSources.includes(source.source);
  return `<section class="integration-detail-body" data-integration-detail="${e(source.source)}">
    <p class="muted">${e(t('一覧のカードと同じローカル契約を使用します。外部へは接続しません。'))}</p>
    ${sourceCards({ sources: [source] })}
    ${jobs.length ? jobsSection({ jobs }) : ''}
    ${inbound.length || chat ? inboundSection({ inbound, source: source.source }) : ''}
    ${chat ? threadsSection(threads) : ''}
  </section>`;
}

// The two helpers below intentionally reuse the public component functions.
// They are assigned lazily so the module stays import-safe.
let sourceCards = () => '';
let jobsSection = () => '';
let inboundSection = () => '';
let threadsSection = () => '';

async function decorate() {
  const ui = await integrationsUi();
  sourceCards = ui.renderSourceCards;
  jobsSection = ui.renderJobs;
  inboundSection = ui.renderInbound;
  threadsSection = ui.renderChatThreads;
}

export async function render() {
  const { params, signal } = state;
  let data;
  let ai = null;
  try {
    [data, ai] = await Promise.all([
      api('integrations', { signal }),
      api('integrations/ai/preferences', { signal }).catch((error) => {
        if (isAbort(error) || error.status === 401) throw error;
        return null;
      }),
    ]);
  } catch (error) {
    if (isAbort(error)) throw error;
    if (error.status === 401) throw error;
    if (error.status === 403) {
      return `<div class="card padded"><h1>${e(t('ローカル連携は管理者向けの画面です'))}</h1>
        <p>${e(t('ローカル連携の設定・監視・模擬試験は管理者のみ実行できます。'))}</p>
        <p><a href="#audit">${e(t('監査ログへ戻る'))}</a></p></div>`;
    }
    throw error;
  }
  if (signal.aborted) return null;
  await decorate();
  if (signal.aborted) return null;
  currentData = data;
  const sourceId = params.get('source');
  currentSource = sourceId ? (data.sources ?? []).find((source) => source.source === sourceId) : null;
  if (currentSource) {
    let threads = [];
    if (chatSources.includes(currentSource.source)) {
      threads = (await api(`integrations/chat/threads?source=${encodeURIComponent(currentSource.source)}`, { signal })).threads;
      if (signal.aborted) return null;
    }
    showDetail({
      label: t('ローカル連携'),
      id: currentSource.source,
      title: currentSource.label ?? currentSource.source,
      body: sourceDetail(data, currentSource, threads),
    });
  } else {
    closeDetail(false);
  }
  const ui = await integrationsUi();
  return ui.renderIntegrations(data, ai);
}

export async function mount() {
  unbindMain?.();
  unbindDetail?.();
  const ui = await integrationsUi();
  const refresh = () => update(t('ローカル連携の状態を更新しました。'));
  unbindMain = ui.bindIntegrationActions(document.querySelector('#main'), {
    api, notify, refresh,
  });
  if (currentSource) {
    unbindDetail = ui.bindIntegrationActions(document.querySelector('#item-detail'), {
      api, notify, refresh,
    });
  }
  localizeOperations(document.querySelector('#main'));
  localizeOperations(document.querySelector('#item-detail'));
}

export function dispose() {
  unbindMain?.();
  unbindDetail?.();
  unbindMain = null;
  unbindDetail = null;
  currentData = null;
  currentSource = null;
}

export const integrationsRoute = Object.freeze({
  hashes: ['#integrations', '#integrations?source='],
});
