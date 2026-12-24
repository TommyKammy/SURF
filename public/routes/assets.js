/**
 * Stage 4 asset / CMDB screen.
 *
 * The module is loaded only for #assets. assets-ui.js is imported lazily so the
 * first workspace paint (home) stays inside the 64 KiB browser budget. core.js
 * owns the shell, left navigation, right detail pane, URL/hash restoration and
 * the shared form/idempotency helpers.
 */
import { api, notify, openDialog, sessionExpired, setHash, showDetail, showDetailError, state, update } from '../core.js';
import { submit } from '../submit.js';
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
const userSearches = new WeakMap();
const attributeDrafts = new WeakMap();
const renewalLimit = 50;
const renewalMaxOffset = 1_000_000;
let contractState = emptyContractState();
let preserveContractsOnDispose = false;
function emptyRelationState(assetId = null) {
  return {
    assetId, relations: [], nextCursor: null, loaded: false, loading: false, error: null,
  };
}

function emptyContractState(assetId = null) {
  return {
    assetId, contracts: [], canManage: false, loaded: false, loading: false, error: null,
    offset: 0, limit: renewalLimit, truncated: false,
  };
}

function contractKey(id) {
  return `${id ?? ''}|${state.user?.id ?? ''}|${state.user?.authz_version ?? ''}`;
}

function contractStateFor(id) {
  if (contractState.assetId !== contractKey(id)) {
    contractState = emptyContractState(contractKey(id));
  }
  return contractState;
}

function contractViewAllowed() {
  const role = state.user?.role;
  return role === 'admin' || (role === 'agent' && !state.auditor?.granted);
}

function normalizeContract(raw, assetId) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id ?? '');
  const linkedAssetId = String(raw.assetId ?? raw.asset_id ?? assetId ?? '');
  if (!id || linkedAssetId !== assetId) return null;
  const version = Number(raw.version);
  return {
    id,
    assetId,
    kind: String(raw.kind ?? ''),
    name: String(raw.name ?? ''),
    contact: String(raw.contact ?? ''),
    expiresOn: String(raw.expiresOn ?? raw.expires_on ?? ''),
    version: Number.isFinite(version) ? version : 0,
  };
}

async function loadContracts(id, { signal = state.signal } = {}) {
  const key = contractKey(id);
  const target = contractStateFor(id);
  if (target.loading) return target;
  const offset = Number.isSafeInteger(target.offset) && target.offset >= 0
    && target.offset <= renewalMaxOffset ? target.offset : 0;
  target.loading = true;
  target.error = null;
  try {
    const query = new URLSearchParams({
      limit: String(renewalLimit),
      offset: String(offset),
    });
    const data = await api('assets/' + encodeURIComponent(id) + '/contracts?'
      + query.toString(), { signal });
    if (signal.aborted || target.assetId !== key) return contractState;
    const list = (Array.isArray(data?.contracts) ? data.contracts : [])
      .map((contract) => normalizeContract(contract, id))
      .filter(Boolean);
    target.offset = offset;
    target.limit = renewalLimit;
    if (typeof data?.truncated === 'boolean') {
      target.contracts = list;
      target.truncated = data.truncated;
    } else {
      // Older local builds return the whole per-asset list. Keep the same
      // paging contract by slicing that stable list in the browser.
      target.contracts = list.slice(offset, offset + renewalLimit);
      target.truncated = list.length > offset + renewalLimit;
    }
    target.canManage = data?.canManage === true || data?.canManage === 1;
    target.loaded = true;
  } catch (error) {
    if (isAbort(error)) throw error;
    if (error.status === 401) throw error;
    if (target.assetId === key) {
      target.contracts = [];
      target.canManage = false;
      target.loaded = true;
      target.truncated = false;
      target.error = error;
    }
  } finally {
    if (target.assetId === key) target.loading = false;
  }
  return target;
}

function refreshContractSection(asset) {
  if (!asset) return;
  const section = document.querySelector('[data-asset-contracts]');
  if (!section || !assetsUiModule) return;
  section.outerHTML = assetsUiModule.assetContractsPanel(asset, contractStateFor(asset.id));
  const target = document.querySelector('[data-asset-contracts] h3')
    ?? document.querySelector('[data-asset-contracts]');
  target?.focus?.({ preventScroll: true });
}

function renewalOffset(params = state.params) {
  const raw = params.get('offset');
  if (raw === null || raw === '') return 0;
  if (!/^(0|[1-9]\d*)$/.test(raw)) return 0;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 && value <= renewalMaxOffset ? value : 0;
}

function renewalHash({ groupId = '', offset = 0 } = {}) {
  const search = new URLSearchParams({ view: 'renewals' });
  if (groupId) search.set('groupId', groupId);
  if (offset > 0) search.set('offset', String(offset));
  return '#assets?' + search.toString();
}

function validDateText(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function formMessage(form, message) {
  const target = form.querySelector('.form-error');
  if (!target) return;
  target.textContent = message;
  target.hidden = false;
}

async function renewalsFor(params, signal) {
  const groupId = (params.get('groupId') ?? '').trim();
  const offset = renewalOffset(params);
  const search = new URLSearchParams();
  if (groupId) search.set('groupId', groupId);
  search.set('limit', String(renewalLimit));
  if (offset > 0) search.set('offset', String(offset));
  try {
    const data = await api('assets/renewals?' + search.toString(), { signal });
    return {
      renewals: Array.isArray(data?.renewals) ? data.renewals : [],
      truncated: Boolean(data?.truncated),
      offset,
      limit: renewalLimit,
    };
  } catch (error) {
    if (isAbort(error) || error.status === 401) throw error;
    return {
      renewals: [], truncated: false, offset, limit: renewalLimit, error,
    };
  }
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

function currentAttributeDraft(form, category) {
  const draft = attributeDrafts.get(form) ?? {};
  let values = {};
  try {
    values = Object.fromEntries(new FormData(form));
  } catch {
    values = {};
  }
  for (const name of [...assetsUiModule.assetAttributeNames,'equipmentKind','product','assetDepartment']) {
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
  const draft = currentAttributeDraft(form, category);
  const container = form.querySelector?.('[data-asset-attributes]');
  if (container) container.innerHTML = ui.assetAttributeFields(draft, optionsCache, draft.category);
}

// A service can have an owner and an assignee. Each search keeps its own
// pending request and preserves the selected user outside the first 50.
function scheduleUserSearch(form, input, kind) {
  const previous = userSearches.get(input);
  clearTimeout(previous?.timer);
  previous?.controller.abort();
  const controller = new AbortController();
  const signal = AbortSignal.any([state.signal, controller.signal]);
  const status = form.querySelector(`[data-${kind}-search-status]`);
  const select = form.querySelector(`[data-${kind}-select]`);
  if (!status || !select) return;
  const term = input.value.trim().slice(0, 80);
  status.textContent = t('検索しています…');
  const current = () => !signal.aborted && input.isConnected && form.closest('dialog')?.open;
  const timer = setTimeout(async () => {
    if (!current()) return;
    try {
      const { users } = await api('assets/options?' + new URLSearchParams({ q: term }), { signal });
      if (!current()) return;
      const id = select.value;
      const label = select.selectedOptions[0]?.textContent;
      const entries = kind === 'owner'
        ? assetsUiModule.businessOwnerOptions(users, id, label)
        : assetsUiModule.userChoices(users, { assigned_user_id: id, assignee: label });
      select.innerHTML = selectOptions(entries, id, select.options[0].textContent);
      status.textContent = term ? t(users.length ? '候補を更新しました。' : '該当するユーザーはいません。') : '';
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return sessionExpired();
      status.textContent = error.message;
    }
  }, 250);
  userSearches.set(input, { controller, timer });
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
  for (const key of ['q', 'status', 'category', 'groupId', 'assigneeId', 'equipmentKind', 'ledger', 'stock']) {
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
  if(params.get('view')==='inventory') {
    const admin=user.role==='admin';
    const section=admin?(params.get('section')||'inventory'):'mine';
    const query=new URLSearchParams({section,page:params.get('page')||'0',filter:params.get('filter')||'all'});
    const [ui,data]=await Promise.all([import('../asset-review.js'),api('asset-review'+
      (section==='mine'?'/mine':'?'+query),{signal})]);
    currentDetail=null;
    return signal.aborted?null:ui.reviewPage(data,section,admin);
  }
  const id = state.page === 'asset' ? state.pathId : params.get('id');
  const search = queryForList();
  const contractAccess = contractViewAllowed();
  const renewalView = contractAccess && params.get('view') === 'renewals';
  const [options, list, summary, detail, renewalData] = await Promise.all([
    loadOptions(signal),
    renewalView ? null : api('assets' + (search.size ? '?' + search : ''), { signal }),
    renewalView || search.has('assigneeId') ? null : api('assets/summary', { signal }),
    detailFor(id, signal),
    renewalView ? renewalsFor(params, signal) : null,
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
        body: ui.assetPanel(detail.asset, detail.history, detail.tickets, {
          ...(options ?? {}),
          contracts: contractAccess ? contractStateFor(id) : null,
          contractAccess,
        }, user, relations, cmdb?.assetRelationsPanel),
      });
    }
  }
  if (renewalView) {
    return ui.renewalsPage(params, {
      ...(renewalData ?? {}),
      options,
      contractAccess,
    }, user);
  }
  return ui.assetsPage(id && !params.get('id')
    ? new URLSearchParams({ ...Object.fromEntries(params), id })
    : params, { ...list, ...summary, options, contractAccess }, user);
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
  if (name === 'asset-contracts-load' || name === 'asset-contracts-retry'
    || name === 'asset-contracts-reload') {
    const id = currentDetail?.asset?.id;
    if (!id || !contractViewAllowed()) return true;
    if (button.dataset.id && button.dataset.id !== id) return true;
    if (contractStateFor(id).loading) return true;
    button.disabled = true;
    const task = loadContracts(id, { signal: state.signal });
    refreshContractSection(currentDetail.asset);
    try {
      await task;
    } catch (error) {
      if (isAbort(error)) return true;
      if (error.status === 401) throw error;
      notify(error.message);
    }
    if (state.signal.aborted || currentDetail?.asset?.id !== id) return true;
    refreshContractSection(currentDetail.asset);
    return true;
  }
  if (name === 'asset-contracts-prev' || name === 'asset-contracts-next') {
    const id = currentDetail?.asset?.id;
    if (!id || !contractViewAllowed()) return true;
    const target = contractStateFor(id);
    if (!target.loaded || target.loading) return true;
    const offset = Number(button.dataset.offset);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > renewalMaxOffset) return true;
    target.offset = offset;
    button.disabled = true;
    const task = loadContracts(id, { signal: state.signal });
    refreshContractSection(currentDetail.asset);
    try {
      await task;
    } catch (error) {
      if (isAbort(error)) return true;
      if (error.status === 401) throw error;
      notify(error.message);
    }
    if (state.signal.aborted || currentDetail?.asset?.id !== id) return true;
    refreshContractSection(currentDetail.asset);
    return true;
  }
  if (name === 'asset-contract-add') {
    const id = currentDetail?.asset?.id;
    if (!id || !contractViewAllowed() || !contractStateFor(id).canManage) return true;
    if (button.dataset.id && button.dataset.id !== id) return true;
    openDialog(currentDetail.asset.companyContracts ? ui.companyContractTitle(true) : t('保証・サポート契約を追加'),
      ui.assetContractForm(currentDetail.asset, {}, true));
    return true;
  }
  if (name === 'asset-contract-edit') {
    const id = currentDetail?.asset?.id;
    const contractId = button.dataset.contractId;
    if (!id || !contractId || !contractViewAllowed()) return true;
    if (button.dataset.asset && button.dataset.asset !== id) return true;
    const target = contractStateFor(id);
    if (!target.canManage) return true;
    const contract = target.contracts.find((entry) => entry.id === contractId
      && entry.assetId === id);
    if (!contract) return true;
    openDialog(currentDetail.asset.companyContracts ? ui.companyContractTitle(false) : t('保証・サポート契約を編集'),
      ui.assetContractForm(currentDetail.asset, contract, false));
    return true;
  }
  if (name === 'asset-renewals-prev' || name === 'asset-renewals-next') {
    if (!contractViewAllowed()) return true;
    const offset = Number(button.dataset.offset);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > renewalMaxOffset) return true;
    setHash(renewalHash({
      groupId: state.params.get('groupId') ?? '',
      offset,
    }));
    return true;
  }
  if (name === 'asset-renewals-retry') {
    if (!contractViewAllowed()) return true;
    void setHash(location.hash || renewalHash());
    return true;
  }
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
    openDialog(t('資産を登録'), ui.assetForm({}, optionsCache, true));
    return true;
  }
  if (name === 'asset-edit') {
    const asset = await assetFor(button);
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
  if(form.dataset?.review) {
    const path='asset-review/'+form.dataset.review;
    const payload={...values};
    for(const key of ['revision','version','id']) if(key in payload)payload[key]=Number(payload[key]);
    const send=()=>submit(form,path,'POST',payload,()=>update('処理結果を反映しました。'));
    if(form.dataset.review==='import'){
      const file=payload.file;
      delete payload.file;
      if(!file || file.size>6*1024*1024)formMessage(form,'CSVを6MB以内に分けてください。');
      else file.text().then(csv=>{
        if(!form.isConnected)return;
        payload.csv=csv;
        return send();
      }).catch(()=>formMessage(form,'CSVを読み込めません。'));
    } else send();
    return true;
  }
  if (form.dataset?.lifecycle) {
    submit(form,'assets/'+encodeURIComponent(form.dataset.id)+'/lifecycle','POST',{
      ...values,mode:form.dataset.lifecycle,version:Number(form.dataset.version),
      ...(form.dataset.lifecycle==='retire'?{verified:form.elements.verified.checked}:{}),
    },()=>update(t('資産を更新しました。')));
    return true;
  }
  if (form.id === 'asset-renewal-filters') {
    const groupId = String(values.groupId ?? '').trim();
    setHash(renewalHash({ groupId }));
    return true;
  }
  if (form.id === 'asset-contract-create' || form.id === 'asset-contract-edit') {
    const id = String(form.dataset.id ?? '');
    const creating = form.id === 'asset-contract-create';
    const contractId = String(form.dataset.contractId ?? '');
    const kind = String(values.kind ?? '');
    const name = String(values.name ?? '').trim();
    const contact = String(values.contact ?? '').trim();
    const expiresOn = String(values.expiresOn ?? '').trim();
    const version = Number(form.dataset.version);
    const validKinds = [...(assetsUiModule?.contractKinds ?? []),...(currentDetail?.asset?.companyContracts?['lease']:[])];
    if (!id || !validKinds.includes(kind) || !name || !contact || !validDateText(expiresOn)) {
      formMessage(form, t('契約の種類、名称、連絡先、期限を確認してください。'));
      return true;
    }
    if (!creating && (!contractId || !Number.isSafeInteger(version) || version < 1)) {
      formMessage(form, t('契約の版を確認してください。'));
      return true;
    }
    const payload = { kind, name, contact, expiresOn };
    if (!creating) payload.version = version;
    const path = 'assets/' + encodeURIComponent(id) + '/contracts'
      + (creating ? '' : '/' + encodeURIComponent(contractId));
    submit(form, path, creating ? 'POST' : 'PATCH', payload, async () => {
      dialogClose();
      try {
        await loadContracts(id, { signal: state.signal });
      } catch (error) {
        if (error.status === 401) throw error;
      }
      if (state.signal.aborted) return;
      preserveContractsOnDispose = true;
      await update(t(creating ? '契約を追加しました。' : '契約を更新しました。'));
    });
    return true;
  }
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
  if (!['asset-create', 'asset-edit', 'asset-assign'].includes(form.id)) return;
  if (event.isComposing || event.inputType === 'insertCompositionText') return;
  if (event.target.matches('[data-owner-search]')) scheduleUserSearch(form, event.target, 'owner');
  if (event.target.matches('[data-assignee-search]')) scheduleUserSearch(form, event.target, 'assignee');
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
  void assetsUi().then((ui) => {
    if (form.isConnected) refreshAssetAttributes(form, ui, category);
  }).catch((error) => console.error(error));
}

export function dispose() {
  resetRelationSearch();
  relationState = emptyRelationState();
  if (preserveContractsOnDispose) preserveContractsOnDispose = false;
  else contractState = emptyContractState();
  currentDetail = null;
  importState = null;
}

export const assetUiRoutes = Object.freeze([
  'GET /api/v1/assets/:id/relations',
  'POST /api/v1/assets/:id/relations',
  'POST /api/v1/assets/:id/relations/unlink',
  'GET /api/v1/assets/:id/contracts',
  'POST /api/v1/assets/:id/contracts',
  'PATCH /api/v1/assets/:id/contracts/:contractId',
  'GET /api/v1/assets/renewals',
]);
