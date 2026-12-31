/**
 * Stage 5 audit governance screen in the normal shell.
 *
 * Lists auditor grants, access reviews, retention policy and restore
 * reconciliation from the real /api/v1/governance routes. The right detail
 * pane carries the review decision workflow. No sample rows are embedded.
 */
import { api, closeDetail, notify, setHash, showDetail, showDetailError, state, update } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, loadTranslationPart, t } from '../ui.js';
import { localizeOperations } from '../operations-labels.js';

const SNAPSHOT_TARGET_LIMIT = 200;
const activeRoles = ['agent', 'admin', 'requester'];

let uiPromise;
let externalModule = null;
let externalCleanup = null;
let unbind = null;
let currentOverview = null;
let currentReviewId = null;
let currentDetail = null;
let restoreFocusId = null;
const focusStorageKey = () => state.user?.company
  ? 'surf.governance.focusRow.' + JSON.stringify([state.user.company,state.user.id])
  : 'surf.governance.focusRow';

function rowFor(id) {
  if (!id) return null;
  return [...document.querySelectorAll('#main [data-row-id]')]
    .find((row) => row.dataset.rowId === String(id)) ?? null;
}

function focusRow(id) {
  const row = rowFor(id);
  const target = row?.querySelector('a, button, [tabindex]') ?? row;
  target?.focus({ preventScroll: true });
  return Boolean(target);
}

function markRowClosed(id) {
  const row = rowFor(id);
  if (!row) return;
  row.classList.remove('active');
  row.setAttribute('aria-expanded', 'false');
}

function rememberClosedReview(id) {
  if (!id) return;
  restoreFocusId = id;
  try { sessionStorage.setItem(focusStorageKey(), id); } catch { /* tab-only */ }
}

function clearFocusMemory() {
  restoreFocusId = null;
  try { sessionStorage.removeItem(focusStorageKey()); } catch { /* tab-only */ }
}

function takeFocusMemory() {
  let id = restoreFocusId;
  restoreFocusId = null;
  try {
    id ??= sessionStorage.getItem(focusStorageKey());
    sessionStorage.removeItem(focusStorageKey());
  } catch { /* tab-only */ }
  return id;
}

function governanceUi() {
  uiPromise ??= import('../governance-ui.js');
  return uiPromise;
}

function isAbort(error) {
  return state.signal.aborted || error?.name === 'AbortError';
}

function canManageGovernance() {
  return state.user?.role === 'admin' || Boolean(state.auditor?.granted);
}

/**
 * The snapshot command needs explicit target ids. Read the active directory by
 * role so the 100-row list default cannot hide a selectable person, then trim
 * to the API's 200-subject ceiling.
 */
async function loadSnapshotCandidates(signal) {
  const results = await Promise.all(activeRoles.map((role) =>
    api('users?status=active&role=' + role, { signal }).catch((error) => {
      if (isAbort(error)) throw error;
      return null;
    })));
  const people = new Map();
  let truncated = false;
  for (const data of results) {
    if (!data) continue;
    truncated ||= Boolean(data.truncated);
    for (const user of data.users ?? data.items ?? []) {
      if (!user?.id || user.active === false) continue;
      people.set(String(user.id), {
        id: String(user.id),
        name: user.name ?? String(user.id),
        role: user.role ?? '',
        department: user.department ?? '',
      });
    }
  }
  const candidates = [...people.values()]
    .sort((left, right) => left.name.localeCompare(right.name, 'ja')
      || left.id.localeCompare(right.id));
  return {
    candidates: candidates.slice(0, SNAPSHOT_TARGET_LIMIT),
    truncated: truncated || candidates.length > SNAPSHOT_TARGET_LIMIT,
    limit: SNAPSHOT_TARGET_LIMIT,
  };
}

function selectedSnapshotIds(scope, supervisorId) {
  const checked = [...scope.querySelectorAll('input[name="snapshotUserId"]:checked')];
  return [...new Set(checked.map((input) => input.value))]
    .filter((id) => id !== supervisorId);
}

function updateSnapshotCount(scope) {
  const count = scope?.querySelector('[data-snapshot-count]');
  if (!count) return;
  const inputs = [...scope.querySelectorAll('input[name="snapshotUserId"]')];
  const checked = inputs.filter((input) => input.checked).length;
  count.textContent = String(checked);
  for (const input of inputs) {
    input.disabled = !input.checked && checked >= SNAPSHOT_TARGET_LIMIT;
  }
}

function iso(value) {
  if (!value) return undefined;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : value;
}

function reviewIdFrom(params, overview) {
  const id = params.get('id');
  if (id && overview?.reviews?.some((review) => review.id === id)) return id;
  return params.get('review') || null;
}

function canonicalizeReviewUrl(params, id) {
  if (!params.has('review')) return params;
  const canonical = new URLSearchParams(params);
  canonical.delete('review');
  if (id) canonical.set('id', id);
  const hash = '#governance' + (canonical.size ? '?' + canonical : '');
  if (location.hash !== hash) history.replaceState(null, '', hash);
  state.params = canonical;
  return canonical;
}

function pageLinks({ audit = true, view = 'governance' } = {}) {
  const externalLabel = document.documentElement.lang === 'en' ? 'External integrations' : '外部との連携';
  return `<nav class="tabs" aria-label="${e(t('監査画面の表示'))}">
    <a href="#governance"${view === 'governance' ? ' aria-current="page"' : ''}>${e(t('権限棚卸し'))}</a>
    ${audit ? `<a href="#audit"${view === 'audit' ? ' aria-current="page"' : ''}>${e(t('監査ログ'))}</a>` : ''}
    ${audit ? `<a href="#governance?view=external"${view === 'external' ? ' aria-current="page"' : ''}>${e(externalLabel)}</a>` : ''}
  </nav>`;
}

async function loadDetail(id, signal) {
  try {
    return await api('governance/reviews/' + encodeURIComponent(id), { signal });
  } catch (error) {
    if (isAbort(error)) throw error;
    return error;
  }
}

async function renderSupervisor(params, signal, ui) {
  const list = await api('governance/reviews', { signal });
  if (signal.aborted) return null;
  const overview = {
    reviews: list?.reviews ?? [],
    truncated: Boolean(list?.truncated),
  };
  currentOverview = overview;
  currentReviewId = reviewIdFrom(params, overview);
  canonicalizeReviewUrl(params, currentReviewId);
  if (currentReviewId) {
    const detail = await loadDetail(currentReviewId, signal);
    if (signal.aborted) return null;
    if (detail instanceof Error) {
      if (detail.status === 401) throw detail;
      currentDetail = null;
      showDetailError({ label: t('権限棚卸し'), id: currentReviewId, title: t('権限棚卸し'), error: detail });
    } else {
      currentDetail = detail;
      showDetail({
        label: t('権限棚卸し'),
        id: detail.review.id,
        title: detail.review.title,
        body: ui.renderAccessReview(detail),
      });
    }
  } else {
    currentDetail = null;
    closeDetail(false);
  }
  return pageLinks({ audit: false }) + ui.renderSupervisorReviews(overview, currentReviewId);
}

export async function render() {
  const { params, signal } = state;
  await loadTranslationPart('governance');
  const ui = await governanceUi();
  if (!canManageGovernance()) return renderSupervisor(params, signal, ui);
  if (params.get('view') === 'external') {
    currentReviewId = null;
    currentDetail = null;
    closeDetail(false);
    externalModule = await import('../views/external-stops.js');
    const body = await externalModule.render();
    if (signal.aborted) return null;
    return pageLinks({ view: 'external' }) + body;
  }
  externalModule = null;
  const overview = await api('governance', { signal });
  if (signal.aborted) return null;
  const [retention, restore] = await Promise.all([
    api('governance/retention', { signal }).catch((error) => {
      if (isAbort(error)) throw error;
      return null;
    }),
    api('governance/restore', { signal }).catch((error) => {
      if (isAbort(error)) throw error;
      return null;
    }),
  ]);
  if (signal.aborted) return null;
  currentOverview = { ...overview, latest_restore: restore?.latest ?? null };
  currentReviewId = reviewIdFrom(params, overview);
  canonicalizeReviewUrl(params, currentReviewId);
  let detail = null;
  if (currentReviewId) {
    detail = await loadDetail(currentReviewId, signal);
    if (signal.aborted) return null;
    if (detail instanceof Error) {
      if (detail.status === 401) throw detail;
      currentDetail = null;
      showDetailError({ label: t('権限棚卸し'), id: currentReviewId, title: t('権限棚卸し'), error: detail });
    } else {
      currentDetail = detail;
      const snapshot = detail.can?.snapshot
        ? await loadSnapshotCandidates(signal).catch((error) => {
          if (isAbort(error)) throw error;
          return null;
        })
        : null;
      if (signal.aborted) return null;
      showDetail({
        label: t('権限棚卸し'),
        id: detail.review.id,
        title: detail.review.title,
        body: ui.renderAccessReview(detail, snapshot ?? {}),
      });
    }
  } else {
    currentDetail = null;
    closeDetail(false);
  }
  const verify = restore?.latest?.report_id && overview.can?.verify_restore
    ? `<section class="card padded"><h3>${e(t('復元照合を記録'))}</h3>
        <p class="muted">${e(t('最新の復元レポートに対して、現在のD1の件数・ACL・履歴を再照合します。'))}</p>
        <button class="button secondary" type="button" data-governance-action="verify-restore" data-report="${e(restore.latest.report_id)}">${e(t('復元照合を再実行'))}</button></section>`
    : '';
  return pageLinks() +
    ui.renderGovernanceOverview(currentOverview, currentReviewId) +
    (retention ? ui.renderRetentionReport(retention) : '') +
    verify;
}

async function refresh(message) {
  await update(message);
}

async function click(event) {
  const close = event.target.closest('[data-action="close-detail"], [data-close-review]');
  if (close) {
    rememberClosedReview(currentReviewId);
    markRowClosed(currentReviewId);
    if (!close.hasAttribute('data-action')) {
      event.preventDefault();
      closeDetail(true);
      return;
    }
  }
  const open = event.target.closest('[data-open-review]');
  if (open && !open.hasAttribute('data-open')) {
    event.preventDefault();
    const params = new URLSearchParams(state.params);
    params.delete('review');
    params.set('id', open.dataset.openReview);
    setHash('#governance' + (params.size ? '?' + params : ''));
    return;
  }
  const revoke = event.target.closest('[data-revoke]');
  if (revoke) {
    event.preventDefault();
    try {
      await api('governance/auditors/' + encodeURIComponent(revoke.dataset.revoke) + '/revoke', {
        method: 'POST', payload: { reason: '画面から監査権限を取消' }, operation: crypto.randomUUID(),
      });
      await refresh(t('監査権限を取り消しました。'));
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
    }
    return;
  }
  const decision = event.target.closest('[data-decision]');
  if (decision && currentReviewId) {
    event.preventDefault();
    const kind = decision.dataset.decision;
    let reason = '';
    if (kind !== 'retain') {
      reason = globalThis.prompt?.(t('理由を入力してください。')) ?? '';
      if (!reason.trim()) return;
    }
    try {
      await api('governance/reviews/' + encodeURIComponent(currentReviewId) + '/decisions', {
        method: 'POST',
        payload: { subjectId: decision.dataset.subject, decision: kind, reason },
        operation: crypto.randomUUID(),
      });
      await refresh(t('棚卸しの判断を記録しました。'));
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
    }
    return;
  }
  const verify = event.target.closest('[data-governance-action="verify-restore"]');
  if (verify) {
    event.preventDefault();
    try {
      await api('governance/restore/verify', {
        method: 'POST',
        payload: { reportId: verify.dataset.report },
        operation: crypto.randomUUID(),
      });
      await refresh(t('復元照合を記録しました。'));
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
    }
    return;
  }
  const snapshot = event.target.closest('[data-snapshot]');
  if (snapshot && currentReviewId) {
    event.preventDefault();
    const form = snapshot.closest('[data-snapshot-form]');
    const supervisorId = currentDetail?.review?.supervisor_id;
    const userIds = selectedSnapshotIds(form ?? document, supervisorId);
    if (!userIds.length) {
      notify(t('在籍利用者を1名以上選択してください。'));
      return;
    }
    if (userIds.length > SNAPSHOT_TARGET_LIMIT) {
      notify(t('対象者は200名以内で選択してください。'));
      return;
    }
    try {
      await api('governance/reviews/' + encodeURIComponent(currentReviewId) + '/snapshot', {
        method: 'POST',
        payload: {
          userIds,
          reason: '画面から対象者をスナップショット',
        },
        operation: crypto.randomUUID(),
      });
      await refresh(t('選択した対象者をスナップショットしました。'));
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
    }
    return;
  }
  if (event.target.closest('[data-complete]') && currentReviewId) {
    event.preventDefault();
    try {
      await api('governance/reviews/' + encodeURIComponent(currentReviewId) + '/complete', {
        method: 'POST',
        payload: { version: currentDetail?.review?.version },
        operation: crypto.randomUUID(),
      });
      await refresh(t('未判断ゼロを確認して棚卸しを完了しました。'));
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
    }
    return;
  }
  if (event.target.closest('[data-cancel]') && currentReviewId) {
    event.preventDefault();
    try {
      await api('governance/reviews/' + encodeURIComponent(currentReviewId) + '/cancel', {
        method: 'POST', payload: { reason: '画面から取消' },
        operation: crypto.randomUUID(),
      });
      await refresh(t('棚卸しを取り消しました。'));
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
    }
  }
}

export function change(event) {
  const input = event.target.closest?.('input[name="snapshotUserId"]');
  if (!input) return false;
  updateSnapshotCount(input.closest('[data-snapshot-form]'));
  return true;
}

export async function mount() {
  unbind?.();
  const handler = (event) => { click(event).catch((error) => { if (!isAbort(error)) notify(error.message); }); };
  const keydown = (event) => {
    if (event.key !== 'Escape' || state.page !== 'governance') return;
    if (document.querySelector('#dialog')?.open) return;
    rememberClosedReview(currentReviewId);
    markRowClosed(currentReviewId);
  };
  document.querySelector('#main')?.addEventListener('click', handler);
  document.querySelector('#item-detail')?.addEventListener('click', handler);
  document.addEventListener('keydown', keydown);
  unbind = () => {
    document.querySelector('#main')?.removeEventListener('click', handler);
    document.querySelector('#item-detail')?.removeEventListener('click', handler);
    document.removeEventListener('keydown', keydown);
  };
  localizeOperations(document.querySelector('#main'));
  localizeOperations(document.querySelector('#item-detail'));
  if (externalModule && state.params.get('view') === 'external') {
    externalCleanup?.();
    externalCleanup = externalModule.mount(document.querySelector('#main'));
  }
  if (currentReviewId) {
    clearFocusMemory();
  } else {
    const id = takeFocusMemory();
    if (id) focusRow(id);
  }
}

export function dispose() {
  unbind?.();
  unbind = null;
  externalCleanup?.();
  externalCleanup = null;
  externalModule = null;
  const page = (location.hash.slice(1).split('?')[0] || 'home').split('/')[0];
  if (page !== 'governance') clearFocusMemory();
  currentReviewId = null;
  currentDetail = null;
}

export function submitForm(form, values) {
  if (form.matches('[data-grant-form]')) {
    submit(form, 'governance/auditors', 'POST', {
      userId: values.userId,
      logFrom: iso(values.logFrom),
      logTo: iso(values.logTo),
      expiresAt: iso(values.expiresAt),
      reason: values.reason,
    }, async () => {
      await update(t('監査権限を付与しました。'));
    });
    return true;
  }
  if (form.matches('[data-review-form]')) {
    submit(form, 'governance/reviews', 'POST', {
      title: values.title,
      periodFrom: iso(values.periodFrom),
      periodTo: iso(values.periodTo),
      supervisorId: values.supervisorId,
    }, async (detail) => {
      const id = detail?.review?.id;
      await update(t('棚卸しを作成しました。'));
      if (id) setHash('#governance?id=' + encodeURIComponent(id));
    });
    return true;
  }
  return false;
}

export const governanceRoute = Object.freeze({
  hashes: ['#governance', '#governance?review=', '#governance?id=', '#governance?view=external'],
});
