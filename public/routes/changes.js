/**
 * Stage 5 change management screen in the normal shell.
 *
 * The route is lazy-loaded from app.js. The heavier render/controller module
 * public/changes-ui.js is loaded only after this route is opened, and every
 * read/write goes through the normal /api/v1 changes routes with the current
 * session cookie. No mock records are embedded here.
 */
import { api, closeDetail, notify, openDialog, setHash, showDetail, showDetailError, state, update } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, t } from '../ui.js';
import { localizeOperations } from '../operations-labels.js';

let uiPromise;
let currentChanges = [];
let currentDetail = null;
let options = null;
let impactState = emptyImpactState();

function changesUi() {
  uiPromise ??= import('../changes-ui.js');
  return uiPromise;
}

let cmdbUiPromise;
function cmdbUi() {
  cmdbUiPromise ??= import('../cmdb-ui.js').then((module) => module, (error) => {
    cmdbUiPromise = null;
    throw error;
  });
  return cmdbUiPromise;
}

function isAbort(error) {
  return state.signal.aborted || error?.name === 'AbortError';
}

function emptyImpactState(changeId = null) {
  return {
    changeId, impacts: [], nextCursor: null, loaded: false, loading: false, error: null,
  };
}

function impactKey(id) {
  return `${id ?? ''}|${state.user?.id ?? ''}|${state.user?.authz_version ?? ''}`;
}

function impactStateFor(id) {
  if (impactState.changeId !== impactKey(id)) {
    impactState = emptyImpactState(impactKey(id));
  }
  return impactState;
}

async function loadImpacts(id, cursor = null, { append = false, signal = state.signal } = {}) {
  const target = impactStateFor(id);
  if (target.loading) return target;
  target.loading = true;
  target.error = null;
  const query = cursor ? '?cursor=' + encodeURIComponent(cursor) : '';
  try {
    const data = await api('changes/' + encodeURIComponent(id) + '/impacts' + query, { signal });
    if (signal.aborted || impactState.changeId !== impactKey(id)) return impactState;
    const list = Array.isArray(data?.impacts) ? data.impacts
      : Array.isArray(data) ? data : [];
    target.impacts = append ? [...target.impacts, ...list] : list;
    target.nextCursor = data?.nextCursor ?? data?.next_cursor ?? null;
    target.loaded = true;
  } catch (error) {
    if (isAbort(error)) throw error;
    if (error.status === 401) throw error;
    if (impactState.changeId === impactKey(id)) {
      target.error = error;
      target.loaded = true;
    }
  } finally {
    if (impactState.changeId === impactKey(id)) target.loading = false;
  }
  return target;
}

async function impactsFor(id, signal) {
  // Refresh both the saved change and its CI ACLs whenever the detail opens.
  impactState = emptyImpactState(impactKey(id));
  return loadImpacts(id, null, { signal });
}

async function refreshImpactSection() {
  const section = document.querySelector('[data-change-impacts]');
  if (!section) return;
  const cmdb = await cmdbUi();
  section.outerHTML = cmdb.changeImpactsPanel(impactState);
  const target = document.querySelector('[data-change-impacts] [data-action="change-impacts-more"]')
    ?? document.querySelector('[data-change-impacts] h3');
  target?.focus?.({ preventScroll: true });
}

function listQuery(params) {
  const search = new URLSearchParams();
  for (const key of ['q', 'state', 'ownerId']) {
    const value = params.get(key);
    if (value) search.set(key, value);
  }
  return search;
}

function tabHref(view, params) {
  const search = listQuery(params);
  if (view === 'inbox') search.set('view', 'inbox');
  return '#changes' + (search.size ? '?' + search : '');
}

function tabs(view, params) {
  return `<nav class="tabs" aria-label="${e(t('変更管理の表示'))}">
    <a href="${e(tabHref('list', params))}" ${view === 'list' ? 'aria-current="page"' : ''}>${e(t('変更一覧'))}</a>
    <a href="${e(tabHref('inbox', params))}" ${view === 'inbox' ? 'aria-current="page"' : ''}>${e(t('変更予定・作業受信箱'))}</a>
  </nav>`;
}

function assigneeName(inbox) {
  return inbox?.assignee?.name ?? state.user?.name ?? '';
}

function inboxQuery(params) {
  const search = new URLSearchParams();
  const assignee = params.get('assignee');
  if (assignee && state.user?.role === 'admin') search.set('assignee', assignee);
  return search;
}

function flattenDetail(data) {
  return {
    ...data.change,
    approvals: data.approvals ?? [],
    revisions: data.revisions ?? [],
    result: data.result ?? null,
    backouts: data.backouts ?? [],
    review: data.review ?? null,
    audit: data.audit ?? [],
    readiness: data.readiness ?? {},
  };
}

function accessNotice() {
  return `<div class="card padded"><h1>${e(t('変更管理は担当者向けの画面です'))}</h1>
    <p>${e(t('変更計画の閲覧・作成・承認はエージェントまたは管理者のみ実行できます。'))}</p>
    <p><a href="#tickets">${e(t('チケット一覧へ戻る'))}</a></p></div>`;
}

async function editChange(id) {
  const ui = await changesUi();
  options = await api('changes/options', { signal: state.signal });
  const data = await api('changes/' + encodeURIComponent(id), { signal: state.signal });
  currentDetail = data;
  openDialog(t('変更計画を編集'), ui.changeForm(data.change, options, false));
  localizeOperations(document.querySelector('#dialog-content'));
}

document.addEventListener('click', async (event) => {
  if (state.page !== 'changes') return;
  const open = event.target.closest('[data-change-open]');
  if (open && !open.hasAttribute('data-open')) {
    event.preventDefault();
    const search = new URLSearchParams(state.params);
    search.set('id', open.dataset.changeOpen);
    setHash('#changes?' + search);
    return;
  }
  const edit = event.target.closest('[data-change-edit]');
  if (edit) {
    event.preventDefault();
    try {
      await editChange(edit.dataset.changeEdit);
    } catch (error) {
      if (!isAbort(error)) notify(error.message);
    }
    return;
  }
  const audit = event.target.closest('[data-change-audit-event]');
  if (audit) {
    event.preventDefault();
    setHash('#audit?id=' + encodeURIComponent(audit.dataset.changeAuditEvent));
  }
});

export async function render() {
  const { params, signal, user } = state;
  if (!user) return null;
  if (user.role === 'requester') {
    closeDetail(false);
    return accessNotice();
  }
  const ui = await changesUi();
  const view = params.get('view') === 'inbox' ? 'inbox' : 'list';
  const id = params.get('id');
  const detailRequest = id
    ? api('changes/' + encodeURIComponent(id), { signal }).catch((error) => error)
    : null;
  let list;
  try {
    list = view === 'inbox'
      ? await api('changes/inbox' + (inboxQuery(params).size ? '?' + inboxQuery(params) : ''), { signal })
      : await api('changes' + (listQuery(params).size ? '?' + listQuery(params) : ''), { signal });
  } catch (error) {
    if (isAbort(error)) throw error;
    if (error.status === 401) throw error;
    if (error.status === 403) return accessNotice();
    throw error;
  }
  if (signal.aborted) return null;
  const detail = detailRequest ? await detailRequest : null;
  if (signal.aborted) return null;
  let impacts = null;
  let cmdb = null;
  if (id && detail && !(detail instanceof Error)) {
    try {
      impacts = await impactsFor(id, signal);
    } catch (error) {
      if (isAbort(error)) throw error;
      if (error.status === 401) throw error;
    }
    if (signal.aborted) return null;
    cmdb = await cmdbUi();
  }
  if (signal.aborted) return null;

  currentChanges = list.changes ?? [];
  currentDetail = detail && !(detail instanceof Error) ? detail : null;
  if (detail) {
    if (detail instanceof Error) {
      if (detail.status === 401) throw detail;
      showDetailError({ label: t('変更管理'), id, title: t('変更詳細'), error: detail });
    } else {
      showDetail({
        label: t('変更管理'),
        id: detail.change.id,
        title: detail.change.title,
        body: ui.changePanel(flattenDetail(detail), {
          error: '', impacts, impactsPanel: cmdb?.changeImpactsPanel,
        }, user),
      });
    }
  } else {
    closeDetail(false);
  }

  if (view === 'inbox') {
    const inbox = { ...list, selectedId: id ?? '', assignee: { ...(list.assignee ?? {}), name: assigneeName(list) } };
    return ui.changesHeading(user) + tabs(view, params) + ui.changeInboxPage(inbox, user, { heading: false });
  }
  return ui.changesHeading(user) + tabs(view, params) + ui.changesPage(params, {
    ...list,
    changes: list.changes ?? currentChanges,
    selectedId: id ?? '',
  }, user, { heading: false });
}

async function loadOptions() {
  if (!options) options = await api('changes/options', { signal: state.signal });
  return options;
}

export async function action(name, button) {
  if (name === 'change-impacts-more') {
    const id = currentDetail?.change?.id;
    if (!id || impactState.changeId !== impactKey(id) || impactState.loading || !impactState.nextCursor) return true;
    button.disabled = true;
    try {
      await loadImpacts(id, impactState.nextCursor, { append: true, signal: state.signal });
    } catch (error) {
      if (isAbort(error)) return true;
      if (error.status === 401) throw error;
      notify(error.message);
    }
    if (state.signal.aborted || currentDetail?.change?.id !== id) return true;
    await refreshImpactSection();
    return true;
  }
  if (name === 'change-impacts-retry') {
    const id = currentDetail?.change?.id;
    if (!id) return true;
    impactState = emptyImpactState(impactKey(id));
    button.disabled = true;
    try {
      await loadImpacts(id, null, { signal: state.signal });
    } catch (error) {
      if (isAbort(error)) return true;
      if (error.status === 401) throw error;
      notify(error.message);
    }
    if (state.signal.aborted || currentDetail?.change?.id !== id) return true;
    await refreshImpactSection();
    return true;
  }
  if (name === 'change-create') {
    const ui = await changesUi();
    try {
      const data = await loadOptions();
      const seed = {
        ...(button?.dataset.ticket ? { ticket: { id: button.dataset.ticket } } : {}),
        ...(button?.dataset.asset ? { assets: [{ id: button.dataset.asset }] } : {}),
      };
      openDialog(t('変更計画を作成'), ui.changeForm(seed, data, true));
      localizeOperations(document.querySelector('#dialog-content'));
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
    }
    return true;
  }
  if (name === 'change-close') {
    const { closeActiveDetail } = await import('../app.js');
    await closeActiveDetail(true);
    return true;
  }
  if (name === 'change-cancel-edit') {
    document.querySelector('#dialog')?.close();
    return true;
  }
  return false;
}

const messages = {
  create: '変更計画を作成しました。',
  edit: '計画を更新しました。再承認が必要です。',
  submit: '承認を依頼しました。',
  decision: '判断を記録しました。',
  schedule: '日程を確定しました。',
  start: '実施開始を記録しました。',
  result: '実施結果を保存しました。',
  backout: '切戻しを記録しました。',
  review: '事後レビューを保存しました。',
  cancel: '計画を取り消しました。',
};

export function submitForm(form, values, formData) {
  if (form.matches('[data-change-filters]')) {
    const search = new URLSearchParams();
    for (const key of ['q', 'state', 'ownerId']) {
      const value = String(values[key] ?? '').trim();
      if (value) search.set(key, value);
    }
    setHash('#changes' + (search.size ? '?' + search : ''));
    return true;
  }
  const type = form.dataset.changeForm;
  if (!type) return false;
  const payloadValues = { ...values };
  if (formData.has('assetIds')) payloadValues.assetIds = formData.getAll('assetIds');
  if (formData.has('conflictIds')) payloadValues.conflictIds = formData.getAll('conflictIds');
  const id = form.dataset.id || currentDetail?.change?.id;
  changesUi().then((ui) => {
    let request;
    try {
      request = ui.changeRequest(type, payloadValues, {
        id,
        version: form.dataset.version,
        approvalId: form.dataset.approval,
        snapshotHash: form.dataset.hash,
      });
    } catch (error) {
      notify(error.message);
      return;
    }
    submit(form, request.path, request.method, request.payload, async (result) => {
      if (type === 'create' || type === 'edit') {
        document.querySelector('#dialog')?.close();
        if (type === 'edit') impactState = emptyImpactState(impactKey(id));
        const target = '#changes?id=' + encodeURIComponent(result.targetId);
        if (location.hash === target) await update(messages[type]);
        else {
          location.hash = target;
          notify(messages[type]);
        }
        return;
      }
      await update(messages[type] ?? '操作を記録しました。');
    });
  });
  return true;
}

export function mount() {
  localizeOperations(document.querySelector('#main'));
  localizeOperations(document.querySelector('#item-detail'));
}

export function dispose() {
  options = null;
  currentChanges = [];
  currentDetail = null;
  impactState = emptyImpactState();
}

export const changesRoute = Object.freeze({
  hashes: ['#changes', '#changes?view=inbox', '#changes?id='],
});
