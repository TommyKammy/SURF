import { api, dom, notify, openDialog, rememberLocation, setNavigationGuard, showDetail, state, update } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, options, t } from '../ui.js';
import { errorSlot, header } from '../views/common.js';

const DESIGNER = 'designer';
const LEGACY = 'legacy';
const MOUNT_ID = 'workflow-designer-mount';

let designer = null;
let designerMount = null;
let detachDesigner = null;
let routeEpoch = 0;

function designerHashActive() {
  const [route, query = ''] = (location.hash.slice(1) || 'home').split('?');
  const [page] = route.split('/');
  return page === 'workflows' && new URLSearchParams(query).get('mode') !== LEGACY;
}

function mode() {
  return state.params.get('mode') === LEGACY ? LEGACY : DESIGNER;
}

function tabs(selected, id = '') {
  const designerParams = new URLSearchParams();
  if (id) designerParams.set('id', id);
  const legacyParams = new URLSearchParams({ mode: LEGACY });
  if (id) legacyParams.set('id', id);
  return `<nav class="tabs workflow-mode" aria-label="${e(t('ワークフロー設定の表示'))}">
    <a href="#workflows${designerParams.size ? '?' + designerParams : ''}"${selected === DESIGNER ? ' aria-current="page"' : ''}>${e(t('フォーム・承認経路'))}</a>
    <a href="#workflows?${legacyParams}"${selected === LEGACY ? ' aria-current="page"' : ''}>${e(t('責任者・担当グループ'))}</a>
  </nav>`;
}

function disposeDesigner() {
  routeEpoch += 1;
  detachDesigner?.();
  detachDesigner = null;
  const current = designer;
  designer = null;
  designerMount = null;
  try { current?.dispose?.(); } catch { /* route is already gone */ }
}

export function dispose() {
  disposeDesigner();
}

function currentHashParams() {
  const [, query = ''] = location.hash.slice(1).split('?');
  return new URLSearchParams(query);
}

function syncDesignerHash() {
  if (state.page !== 'workflows' || currentHashParams().get('mode') === LEGACY) return;
  const params = currentHashParams();
  if (!params.has('id')) return;
  params.delete('id');
  const hash = '#workflows' + (params.size ? '?' + params : '');
  if (location.hash !== hash) {
    history.replaceState(null, '', hash);
    rememberLocation();
  }
}

export async function requestCloseDesigner(options = {}) {
  if (!designer?.requestClose) {
    designer?.close?.();
    syncDesignerHash();
    return true;
  }
  const closed = await designer.requestClose(options);
  if (closed) syncDesignerHash();
  return closed;
}

function bindDesignerKeys(mount) {
  const onKeyDown = (event) => {
    if (!designer || dom.detailPane.hidden) return;
    const openDialog = document.querySelector('dialog[open]');
    if (openDialog) {
      if (event.key === 'Escape' && openDialog.classList.contains('designer-canvas-dialog')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        openDialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      }
      return;
    }
    if (event.isComposing || document.querySelector(':popover-open')) return;
    const editable = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)
      || document.activeElement?.isContentEditable;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      void requestCloseDesigner({ restoreFocus: true });
      return;
    }
    if (event.key === '/' && !editable) {
      event.preventDefault();
      event.stopImmediatePropagation();
      void requestCloseDesigner({ restoreFocus: false, focusSearch: true })
        .then((closed) => {
          if (closed) mount.querySelector('[data-designer-search]')?.focus();
        });
    }
  };
  const onDetailClick = (event) => {
    if (!event.target.closest?.('[data-designer="close"]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void requestCloseDesigner({ restoreFocus: true });
  };
  window.addEventListener('keydown', onKeyDown, true);
  dom.detailPane.addEventListener('click', onDetailClick, true);
  detachDesigner = () => {
    window.removeEventListener('keydown', onKeyDown, true);
    dom.detailPane.removeEventListener('click', onDetailClick, true);
  };
}

async function renderDesigner() {
  disposeDesigner();
  const epoch = routeEpoch;
  const id = state.params.get('id') || state.pathId || '';
  dom.main.innerHTML = `${tabs(DESIGNER, id)}<div id="${MOUNT_ID}" tabindex="-1"></div>`;
  const mount = dom.main.querySelector('#' + MOUNT_ID);
  const module = await import('../catalog-designer.js');
  if (state.signal.aborted || epoch !== routeEpoch || !designerHashActive()) return undefined;
  designerMount = mount;
  designer = module.startCatalogDesigner({
    main: mount,
    detail: dom.detailPane,
    shell: dom.shell,
    notify,
    user: state.user,
    initialItemId: id || undefined,
    dialog: dom.dialog,
    dialogContent: dom.dialogContent,
    openDialog,
    rememberLocation,
    setNavigationGuard,
  });
  bindDesignerKeys(mount);
  // The designer writes its own list/detail into the mount; app.js must not
  // replace the workspace with a string render.
  return undefined;
}

function legacyApproverIssue(item, people) {
  if (item.runtime) return null;
  if (!item.approver_id) return '承認者が未設定';
  if (!Object.hasOwn(people, item.approver_id)) return '承認者の変更が必要';
  return null;
}

function hasOwnerChoice(item, people) {
  return item.approver_id != null && Object.hasOwn(people, item.approver_id);
}

async function renderLegacy() {
  disposeDesigner();
  const data = await api('workflows', { signal: state.signal });
  if (state.signal.aborted) return null;
  const id = state.params.get('id');
  const people = Object.fromEntries(data.people.map((person) => [person.id, person.name]));
  const html = tabs(LEGACY, id) +
    `<p class="info-banner legacy-info" role="note">${e(t('簡易設定（上長 → 責任者・担当グループのみ変更）です。フォーム項目や多段承認を設定する場合は「フォーム・承認経路」タブをご利用ください。'))}</p>` +
    header(t('責任者・担当グループ'), t('上長 → システム責任者の順で承認し、指定グループへ作業チケットを発行します。')) +
    `<p class="muted">${e(t('責任者は進行中・差し戻し中の申請がある間は変更できません。担当グループの変更は新規申請から適用されます。'))}</p>
    <section class="card padded list approval-list">${data.items.map((item) => {
      const issue = legacyApproverIssue(item, people);
      return `<button type="button" class="row operation-row${item.item_id === id ? ' active' : ''}" data-open="${e(item.item_id)}" data-row-id="${e(item.item_id)}">
      <span class="normal" aria-hidden="true">◇</span><span class="operation-info"><strong>${e(item.title)}</strong><span class="operation-state${issue ? ' needs-attention' : ''}">${issue ? `${e(t(issue))} · ` : ''}v${e(item.revision)}</span><small class="mono">${e(item.item_id)}</small></span></button>`;
    }).join('')}</section>`;
  if (id) {
    const item = data.items.find((entry) => entry.item_id === id);
    if (item) showDetail({ label:t('責任者・担当グループ'), id:item.item_id, title:item.title, body:workflowPanel(item, data, people) });
  }
  return html;
}

export async function render() {
  return mode() === LEGACY ? renderLegacy() : renderDesigner();
}

function workflowPanel(item, data, people) {
  const groups = Object.fromEntries(data.groups.map((group) => [group.id, group.name]));
  const ownerKnown = hasOwnerChoice(item, people);
  const ownerOptions = options(people, item.approver_id,
    ownerKnown ? undefined : t('承認者を選んでください'));
  return `<form class="workflow-config form-stack" data-item="${e(item.item_id)}" data-version="${e(item.revision)}">
    <p class="muted">${e(t('責任者は進行中・差し戻し中の申請がある間は変更できません。担当グループの変更は新規申請から適用されます。'))}</p>
    <label>${e(t('システム責任者'))}<select name="owner"${ownerKnown ? '' : ' required'}>${ownerOptions}</select></label>
    <label>${e(t('担当グループ'))}<select name="group">${options(groups,item.fulfillment_group_id)}</select></label>
    ${errorSlot}<button class="button primary">${e(t('設定を新しい版として公開'))}</button></form>`;
}

export function submitForm(form, values) {
  if (!form.matches('.workflow-config')) return false;
  submit(form,'workflows','POST',{ ...values, item:form.dataset.item, version:Number(form.dataset.version) },
    () => update(t('設定を公開しました。')));
  return true;
}
