/**
 * Stage 4 asset / CMDB screen.
 *
 * The module is loaded only for #assets. assets-ui.js is imported lazily so the
 * first workspace paint (home) stays inside the 64 KiB browser budget. core.js
 * owns the shell, left navigation, right detail pane, URL/hash restoration and
 * the shared form/idempotency helpers.
 */
import {
  api, notify, openDialog, sessionExpired, setHash, showDetail, showDetailError, state, submit, update,
} from '../core.js';
import { options as selectOptions, t } from '../ui.js';

let assetsUiPromise;
let assetsUiModule = null;
function assetsUi() {
  assetsUiPromise ??= import('../assets-ui.js').then((module) => {
    assetsUiModule = module;
    return module;
  }, (error) => {
    assetsUiPromise = null;
    throw error;
  });
  return assetsUiPromise;
}

let cmdbUiPromise;
let cmdbUiModule = null;
function cmdbUi() {
  cmdbUiPromise ??= import('../cmdb-ui.js').then((module) => {
    cmdbUiModule = module;
    return module;
  }, (error) => {
    cmdbUiPromise = null;
    throw error;
  });
  return cmdbUiPromise;
}

let optionsCache = {};
let currentDetail = null;
let importState = null;
let relationState = emptyRelationState();
let relationTargetSeq = 0;
let relationTargetTimer = null;
let relationTargetController = null;
let relationDialogAssetId = null;
let relationCloseBound = false;
let ownerSearchSeq = 0;
let ownerSearchTimer = null;
let ownerSearchController = null;
const attributeDrafts = new WeakMap();
function resetOwnerSearch() {
  ownerSearchSeq += 1;
  clearTimeout(ownerSearchTimer);
  ownerSearchTimer = null;
  ownerSearchController?.abort();
  ownerSearchController = null;
}

function emptyRelationState(assetId = null) {
  return {
    assetId, relations: [], nextCursor: null, loaded: false, loading: false, error: null,
  };
}

function isAbort(error) {
  return state.signal.aborted || error?.name === 'AbortError';
}

function relationKey(id) {
  return `${id ?? ''}|${state.user?.id ?? ''}|${state.user?.authz_version ?? ''}`;
}

function relationStateFor(id) {
  if (relationState.assetId !== relationKey(id)) {
    relationState = emptyRelationState(relationKey(id));
  }
  return relationState;
}

async function loadRelations(id, cursor = null, { append = false, signal = state.signal } = {}) {
  const target = relationStateFor(id);
  if (target.loading) return target;
  target.loading = true;
  target.error = null;
  const query = cursor ? '?cursor=' + encodeURIComponent(cursor) : '';
  try {
    const data = await api('assets/' + encodeURIComponent(id) + '/relations' + query, { signal });
    if (signal.aborted || relationState.assetId !== relationKey(id)) return relationState;
    const list = Array.isArray(data?.relations) ? data.relations
      : Array.isArray(data) ? data : [];
    target.relations = append ? [...target.relations, ...list] : list;
    target.nextCursor = data?.nextCursor ?? data?.next_cursor ?? null;
    target.loaded = true;
  } catch (error) {
    if (isAbort(error)) throw error;
    if (error.status === 401) throw error;
    if (relationState.assetId === relationKey(id)) {
      target.error = error;
      target.loaded = true;
    }
  } finally {
    if (relationState.assetId === relationKey(id)) target.loading = false;
  }
  return target;
}

async function relationsFor(id, signal) {
  // A detail render is also an ACL refresh point. Always take a fresh first
  // page instead of reusing a previous session's cached relation names.
  relationState = emptyRelationState(relationKey(id));
  return loadRelations(id, null, { signal });
}

function relationTargetsFrom(result) {
  return Array.isArray(result?.assets) ? result.assets : [];
}

function paintRelationTargets(form, targets, { loading = false } = {}) {
  if (!form?.isConnected || !cmdbUiModule) return;
  const select = form.querySelector('[data-relation-targets]');
  if (select) {
    const selected = select.value;
    select.innerHTML = cmdbUiModule.relationTargetOptions(targets, form.dataset.id, selected, loading);
  }
  const status = form.querySelector('[data-relation-search-status]');
  if (status) {
    status.textContent = loading
      ? t('検索しています…')
      : targets.length ? t('候補を更新しました。') : t('選択できる資産がありません。');
  }
}

async function searchRelationTargets(form, query, seq, signal) {
  if (!form?.isConnected || relationDialogAssetId !== form.dataset.id) return;
  const controller = new AbortController();
  relationTargetController?.abort();
  relationTargetController = controller;
  try {
    const result = await api('assets' + (query ? '?q=' + encodeURIComponent(query) : ''), { signal: controller.signal });
    if (seq !== relationTargetSeq || !form.isConnected || relationDialogAssetId !== form.dataset.id) return;
    paintRelationTargets(form, relationTargetsFrom(result));
  } catch (error) {
    if (error?.name === 'AbortError' || controller.signal.aborted) return;
    if (error.status === 401) {
      await sessionExpired();
      return;
    }
    if (seq === relationTargetSeq) {
      const status = form.querySelector('[data-relation-search-status]');
      if (status) status.textContent = error.message;
    }
  }
}

async function openRelationDialog(asset) {
  const cmdb = await cmdbUi();
  const dialog = document.querySelector('#dialog');
  if (dialog && !relationCloseBound) {
    relationCloseBound = true;
    dialog.addEventListener?.('close', resetRelationSearch);
  }
  relationDialogAssetId = asset.id;
  relationTargetSeq += 1;
  clearTimeout(relationTargetTimer);
  relationTargetController?.abort();
  openDialog(t('関連を追加'), cmdb.relationForm(asset, { targets: [], loading: true }));
  const seq = relationTargetSeq;
  await searchRelationTargets(document.querySelector('#asset-relation-add'), '', seq, state.signal);
}

function resetRelationSearch() {
  relationTargetSeq += 1;
  clearTimeout(relationTargetTimer);
  relationTargetController?.abort();
  relationTargetController = null;
  relationDialogAssetId = null;
}

function ownerSearchStatus(form, message) {
  const status = form.querySelector?.('[data-owner-search-status]');
  if (status) status.textContent = message;
}

function currentAttributeDraft(form, category) {
  const draft = attributeDrafts.get(form) ?? {};
  let values = {};
  try {
    values = Object.fromEntries(new FormData(form));
  } catch {
    values = {};
  }
  for (const name of assetsUiModule.assetAttributeNames) {
    if (Object.prototype.hasOwnProperty.call(values, name)) draft[name] = values[name];
  }
  const owner = form.querySelector?.('[data-owner-select]');
  if (owner?.value) {
    draft.businessOwnerId = owner.value;
    const label = owner.selectedOptions?.[0]?.textContent?.trim();
    if (label) draft.business_owner_name = label;
  }
  draft.category = category || values.category || draft.category || '';
  attributeDrafts.set(form, draft);
  return draft;
}

function refreshAssetAttributes(form, ui, category) {
  resetOwnerSearch();
  const draft = currentAttributeDraft(form, category);
  const container = form.querySelector?.('[data-asset-attributes]');
  if (container) container.innerHTML = ui.assetAttributeFields(draft, optionsCache, draft.category);
}

function scheduleOwnerSearch(form, input) {
  const term = String(input.value ?? '').trim().slice(0, 80);
  const seq = ++ownerSearchSeq;
  clearTimeout(ownerSearchTimer);
  ownerSearchController?.abort();
  ownerSearchController = null;
  ownerSearchStatus(form, t('検索しています…'));
  ownerSearchTimer = setTimeout(() => {
    void searchBusinessOwners(form, term, seq);
  }, 250);
}

async function searchBusinessOwners(form, term, seq) {
  const controller = new AbortController();
  ownerSearchController?.abort();
  ownerSearchController = controller;
  try {
    const ui = await assetsUi();
    if (seq !== ownerSearchSeq || controller.signal.aborted || !form.isConnected) return;
    const query = term ? '?q=' + encodeURIComponent(term) : '';
    const result = await api('assets/options' + query, { signal: controller.signal });
    if (seq !== ownerSearchSeq || controller.signal.aborted || !form.isConnected) return;
    const select = form.querySelector?.('[data-owner-select]');
    if (!select) return;
    const selectedId = select.value;
    const selectedLabel = select.selectedOptions?.[0]?.textContent?.trim() ?? '';
    const users = Array.isArray(result?.users) ? result.users : [];
    select.innerHTML = selectOptions(
      ui.businessOwnerOptions(users, selectedId, selectedLabel), selectedId, t('未設定'),
    );
    ownerSearchStatus(form, term
      ? (users.length ? t('候補を更新しました。') : t('該当するユーザーはいません。'))
      : '');
  } catch (error) {
    if (error?.name === 'AbortError' || controller.signal.aborted || seq !== ownerSearchSeq) return;
    if (error.status === 401) {
      await sessionExpired();
      return;
    }
    ownerSearchStatus(form, error.message);
  } finally {
    if (ownerSearchController === controller) ownerSearchController = null;
  }
}

function refreshRelationSection(asset) {
  const section = document.querySelector('[data-asset-relations]');
  if (!section || !cmdbUiModule) return;
  section.outerHTML = cmdbUiModule.assetRelationsPanel(asset, relationState);
  const target = document.querySelector('[data-asset-relations] [data-action="asset-relations-more"]')
    ?? document.querySelector('[data-asset-relations] h3');
  target?.focus?.({ preventScroll: true });
}

function queryForList() {
  const search = new URLSearchParams();
  for (const key of ['q', 'status', 'category', 'groupId', 'assigneeId']) {
    if (state.params.get(key)) search.set(key, state.params.get(key));
  }
  return search;
}

function listHash() {
  const search = queryForList();
  return '#assets' + (search.size ? '?' + search : '');
}

async function loadOptions(signal) {
  if (state.user?.role === 'requester') {
    optionsCache = {};
    return optionsCache;
  }
  try {
    optionsCache = await api('assets/options', { signal });
  } catch (error) {
    if (isAbort(error)) throw error;
    if (error.status === 401) throw error;
    optionsCache = {};
  }
  return optionsCache;
}

async function detailFor(id, signal) {
  if (!id) return null;
  try {
    return await api('assets/' + encodeURIComponent(id), { signal });
  } catch (error) {
    if (isAbort(error)) throw error;
    return error;
  }
}

export async function render() {
  const { params, signal, user } = state;
  const id = state.page === 'asset' ? state.pathId : params.get('id');
  const search = queryForList();
  const [options, list, summary, detail] = await Promise.all([
    loadOptions(signal),
    api('assets' + (search.size ? '?' + search : ''), { signal }),
    api('assets/summary', { signal }),
    detailFor(id, signal),
  ]);
  if (signal.aborted) return null;
  let relations = null;
  let cmdb = null;
  if (id && detail && !(detail instanceof Error)) {
    try {
      relations = await relationsFor(id, signal);
    } catch (error) {
      if (isAbort(error)) throw error;
      if (error.status === 401) throw error;
    }
    if (signal.aborted) return null;
    cmdb = await cmdbUi();
  }
  if (signal.aborted) return null;
  const ui = await assetsUi();
  currentDetail = detail && !(detail instanceof Error) ? detail : null;
  if (id) {
    if (detail instanceof Error) {
      if (detail.status === 401) throw detail;
      showDetailError({ label: t('資産・CMDB'), id, title: t('資産詳細'), error: detail });
    } else {
      showDetail({
        label: t('資産・CMDB'),
        id: detail.asset.id,
        title: detail.asset.name,
        body: ui.assetPanel(detail.asset, detail.history, detail.tickets, options, user, relations,
          cmdb?.assetRelationsPanel),
      });
    }
  }
  return ui.assetsPage(id && !params.get('id')
    ? new URLSearchParams({ ...Object.fromEntries(params), id })
    : params, { ...list, ...summary, options }, user);
}

function importPayload() {
  const mapping = {};
  for (const [key, value] of Object.entries(importState?.mapping ?? {})) {
    if (value !== '' && value !== undefined && value !== null) mapping[key] = Number(value);
  }
  const payload = {
    csv: importState?.csv ?? '',
    hasHeader: importState?.hasHeader === true,
  };
  if (Object.keys(mapping).length) payload.mapping = mapping;
  if (importState?.defaultGroupId) payload.defaultGroupId = importState.defaultGroupId;
  return payload;
}

function summaryMessage(summary) {
  if (!summary) return t('CSV 取込を確定しました。');
  return t('CSV 取込を確定しました。') + ` (${t('追加')} ${summary.create ?? 0} / ${t('更新')} ${summary.update ?? 0} / ${t('変更なし')} ${summary.unchanged ?? 0} / ${t('不正')} ${summary.invalid ?? 0})`;
}

async function assetFor(button) {
  if (currentDetail?.asset?.id === button.dataset.id) return currentDetail.asset;
  return (await api('assets/' + encodeURIComponent(button.dataset.id), { signal: state.signal })).asset;
}

export async function action(name, button) {
  const ui = await assetsUi();
  if (name === 'asset-relation-add') {
    const asset = await assetFor(button);
    await openRelationDialog(asset);
    return true;
  }
  if (name === 'asset-relations-more') {
    const id = currentDetail?.asset?.id;
    if (!id || relationState.assetId !== relationKey(id) || relationState.loading || !relationState.nextCursor) return true;
    button.disabled = true;
    try {
      await loadRelations(id, relationState.nextCursor, { append: true, signal: state.signal });
    } catch (error) {
      if (isAbort(error)) return true;
      if (error.status === 401) throw error;
      notify(error.message);
    }
    if (state.signal.aborted || currentDetail?.asset?.id !== id) return true;
    refreshRelationSection(currentDetail.asset);
    return true;
  }
  if (name === 'asset-relations-retry') {
    const id = button.dataset.id || currentDetail?.asset?.id;
    if (!id || currentDetail?.asset?.id !== id) return true;
    relationState = emptyRelationState(relationKey(id));
    button.disabled = true;
    try {
      await loadRelations(id, null, { signal: state.signal });
    } catch (error) {
      if (isAbort(error)) return true;
      if (error.status === 401) throw error;
      notify(error.message);
    }
    if (state.signal.aborted || currentDetail?.asset?.id !== id) return true;
    refreshRelationSection(currentDetail.asset);
    return true;
  }
  if (name === 'asset-relation-unlink') {
    const id = button.dataset.asset;
    const targetId = button.dataset.target;
    const type = button.dataset.type;
    if (!id || !targetId || !type) return true;
    button.disabled = true;
    const operation = button.dataset.operation || (button.dataset.operation = crypto.randomUUID());
    try {
      await api('assets/' + encodeURIComponent(id) + '/relations/unlink', {
        method: 'POST',
        payload: { targetId, type },
        operation,
        signal: state.signal,
      });
      relationState = emptyRelationState(relationKey(id));
      await update(t('関連を解除しました。'));
    } catch (error) {
      button.disabled = false;
      if (isAbort(error)) return true;
      if (error.status === 401) throw error;
      notify(error.message);
    }
    return true;
  }
  if (name === 'asset-create') {
    resetOwnerSearch();
    openDialog(t('資産を登録'), ui.assetForm({}, optionsCache, true));
    return true;
  }
  if (name === 'asset-edit') {
    const asset = await assetFor(button);
    resetOwnerSearch();
    openDialog(t('資産を編集'), ui.assetForm(asset, optionsCache, false));
    return true;
  }
  if (name === 'asset-assign') {
    const asset = await assetFor(button);
    openDialog(t('利用者を変更'), ui.assetAssignForm(asset, optionsCache));
    return true;
  }
  if (name === 'asset-link') {
    const asset = await assetFor(button);
    let tickets = [];
    try {
      const result = await api('tickets', { signal: state.signal });
      tickets = result.tickets ?? [];
    } catch (error) {
      if (error.status === 401) throw error;
    }
    openDialog(t('チケットに関連付け'), ui.assetLinkForm(asset, tickets));
    return true;
  }
  if (name === 'asset-import') {
    importState = { csv: '', hasHeader: true, mapping: {} };
    openDialog(t('資産 CSV 取込'), ui.assetImportForm(optionsCache, importState));
    return true;
  }
  if (name === 'asset-unlink') {
    button.disabled = true;
    try {
      await api('assets/' + encodeURIComponent(button.dataset.asset) + '/unlink', {
        method: 'POST',
        payload: { ticketId: button.dataset.ticket },
        operation: crypto.randomUUID(),
      });
      await update(t('関連付けを解除しました。'));
    } catch (error) {
      button.disabled = false;
      if (error.status === 401) throw error;
      notify(error.message);
    }
    return true;
  }
  if (name === 'asset-import-commit') {
    const form = button.closest('form') ?? document.querySelector('#asset-import');
    if (!form) return true;
    submit(form, 'assets/import', 'POST', importPayload(), async (result) => {
      dialogClose();
      await update(summaryMessage(result.summary));
    });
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

function dialogClose() {
  resetOwnerSearch();
  const dialog = document.querySelector('#dialog');
  if (dialog?.open) dialog.close();
}

function mappingFrom(values) {
  const mapping = {};
  for (const [key, value] of Object.entries(values)) {
    if (key.startsWith('map.') && value !== '' && value !== undefined) {
      mapping[key.slice(4)] = Number(value);
    }
  }
  return mapping;
}

export function submitForm(form, values) {
  if (form.id === 'asset-filters') {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) if (value) params.set(key, value);
    setHash('#assets' + (params.size ? '?' + params : ''));
    return true;
  }
  if (form.id === 'asset-relation-add') {
    const id = form.dataset.id;
    const targetId = String(values.targetId ?? '');
    const type = String(values.type ?? '');
    const validTypes = cmdbUiModule?.relationTypes ?? [];
    if (!id || !targetId || targetId === id || !validTypes.includes(type)) {
      const message = form.querySelector('.form-error');
      if (message) {
        message.textContent = targetId === id
          ? t('同じ資産同士は関連付けできません。')
          : !validTypes.includes(type) ? t('関連の種類を選択してください。') : t('対象資産を選択してください。');
        message.hidden = false;
      }
      return true;
    }
    submit(form, 'assets/' + encodeURIComponent(id) + '/relations', 'POST', { targetId, type }, async () => {
      dialogClose();
      resetRelationSearch();
      relationState = emptyRelationState(relationKey(id));
      await update(t('関連を追加しました。'));
    });
    return true;
  }
  if (form.id === 'asset-create') {
    const payload = {
      assetTag: values.assetTag,
      name: values.name,
      category: values.category,
      status: values.status,
      groupId: values.groupId,
      assignedUserId: values.assignedUserId || null,
      serialNumber: values.serialNumber || null,
      location: values.location || null,
      notes: values.notes || null,
      ...assetsUiModule.assetAttributePayload(values, values.category),
    };
    submit(form, 'assets', 'POST', payload, async (result) => {
      dialogClose();
      const target = '#assets?id=' + encodeURIComponent(result.targetId);
      if (location.hash === target) await update(t('資産を登録しました。'));
      else location.hash = target;
      notify(t('資産を登録しました。'));
    });
    return true;
  }
  if (form.id === 'asset-edit') {
    const payload = {
      name: values.name,
      category: values.category,
      status: values.status,
      groupId: values.groupId,
      assignedUserId: values.assignedUserId || null,
      serialNumber: values.serialNumber || null,
      location: values.location || null,
      notes: values.notes || null,
      ...assetsUiModule.assetAttributePayload(values, values.category),
      version: Number(form.dataset.version),
    };
    submit(form, 'assets/' + encodeURIComponent(form.dataset.id), 'PATCH', payload, async () => {
      dialogClose();
      await update(t('資産を更新しました。'));
    });
    return true;
  }
  if (form.id === 'asset-assign') {
    submit(form, 'assets/' + encodeURIComponent(form.dataset.id) + '/assignment', 'POST', {
      version: Number(form.dataset.version),
      userId: values.userId || null,
    }, async () => {
      dialogClose();
      await update(t('利用者を変更しました。'));
    });
    return true;
  }
  if (form.id === 'asset-link') {
    submit(form, 'assets/' + encodeURIComponent(form.dataset.id) + '/tickets', 'POST', {
      ticketId: values.ticketId,
    }, async () => {
      dialogClose();
      await update(t('資産を関連付けました。'));
    });
    return true;
  }
  if (form.id === 'asset-import') {
    importState = {
      csv: values.csv ?? '',
      hasHeader: values.hasHeader === 'true',
      defaultGroupId: values.defaultGroupId || '',
      mapping: mappingFrom(values),
    };
    const intent = values.intent === 'import' ? 'import' : 'preview';
    if (intent === 'preview') {
      submit(form, 'assets/import/preview', 'POST', importPayload(), async (preview) => {
        const ui = await assetsUi();
        openDialog(t('資産 CSV 取込'),
          ui.assetImportForm(optionsCache, importState) + ui.importPreview(preview, optionsCache));
      });
      return true;
    }
    submit(form, 'assets/import', 'POST', importPayload(), async (result) => {
      dialogClose();
      await update(summaryMessage(result.summary));
    });
    return true;
  }
  return false;
}

export function input(event) {
  const form = event.target.form;
  if (!form) return;
  if (form.id === 'asset-relation-add' && event.target.name === 'targetQuery') {
    if (event.isComposing || event.inputType === 'insertCompositionText') return;
    const query = String(event.target.value ?? '').trim().slice(0, 80);
    const seq = ++relationTargetSeq;
    clearTimeout(relationTargetTimer);
    relationTargetController?.abort();
    const status = form.querySelector('[data-relation-search-status]');
    if (status) status.textContent = t('検索しています…');
    relationTargetTimer = setTimeout(() => {
      void searchRelationTargets(form, query, seq);
    }, 200);
    return;
  }
  if (form.id !== 'asset-create' && form.id !== 'asset-edit') return;
  const ownerSearch = event.target.closest?.('[data-owner-search]')
    ?? (event.target.dataset?.ownerSearch !== undefined ? event.target : null);
  if (!ownerSearch) return;
  if (event.isComposing || event.inputType === 'insertCompositionText') return;
  scheduleOwnerSearch(form, event.target);
}

export function change(event) {
  const form = event.target.form;
  if (!form) return;
  if (form.id === 'asset-relation-add' && event.target.name === 'type' && cmdbUiModule) {
    const hint = form.querySelector('[data-relation-type-hint]');
    if (hint) hint.textContent = cmdbUiModule.relationTypeHint(event.target.value);
    return;
  }
  if ((form.id !== 'asset-create' && form.id !== 'asset-edit') || event.target.name !== 'category') return;
  const category = String(event.target.value ?? '');
  if (assetsUiModule) {
    refreshAssetAttributes(form, assetsUiModule, category);
    return;
  }
  resetOwnerSearch();
  void assetsUi().then((ui) => {
    if (form.isConnected) refreshAssetAttributes(form, ui, category);
  }).catch((error) => console.error(error));
}

export function dispose() {
  resetRelationSearch();
  resetOwnerSearch();
  relationState = emptyRelationState();
  currentDetail = null;
  importState = null;
}

export const assetUiRoutes = Object.freeze([
  'GET /api/v1/assets/:id/relations',
  'POST /api/v1/assets/:id/relations',
  'POST /api/v1/assets/:id/relations/unlink',
]);
