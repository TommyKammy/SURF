import { api, notify, showDetail, showDetailError, state } from '../core.js';
import { submit } from '../submit.js';
import { t } from '../ui.js';
import * as view from '../views/catalog.js';
import { requestFailed } from '../request-failure.js';
import { refreshRuntimeForm, runtimeRequestPayload } from '../workflow-runtime-ui.js';

export async function render() {
  const { params, pathId, signal } = state;
  if (pathId) {
    const { item } = await api('catalog/' + encodeURIComponent(pathId), { signal });
    if (signal.aborted) return null;
    state.current = item;
    return view.catalogForm(item);
  }
  const { items } = await api('catalog', { signal });
  const id = params.get('id');
  const detailRequest = id ? api('catalog/' + encodeURIComponent(id), { signal }).catch((error) => error) : null;
  const detail = detailRequest ? await detailRequest : null;
  if (signal.aborted) return null;
  if (id) {
    if (detail instanceof Error) {
      if (detail.status === 401) throw detail;
      showDetailError({ label:'サービスカタログ', id, title:t('サービスカタログ'), error:detail });
    } else {
      state.current = detail.item;
      showDetail({ label:'サービスカタログ', id: detail.item.item_id, title: detail.item.title, body: view.catalogPanel(detail.item) });
    }
  }
  return view.catalogPage(items,state.user?.request_drafts);
}

function runtimeForm(form) {
  return Boolean(form?.querySelector('[data-field-key]'));
}

function refresh(event) {
  const form = event.target.form;
  if (!form || form.id !== 'catalog-submit' || !runtimeForm(form)) return false;
  const subject=form.elements.namedItem('subject');
  if (state.current?.bind_subject && subject && event.target.name==='onBehalfOf') {
    const target=state.current.targets.find(p=>p.id===event.target.value);
    if (target && !subject.readOnly) subject.dataset.original=subject.value;
    subject.value=target?.name ?? subject.dataset.original ?? '';
    subject.readOnly=!!target;
  }
  refreshRuntimeForm(form);
  return true;
}

export function input(event) {
  return refresh(event);
}

export function change(event) {
  return refresh(event);
}

export function submitForm(form, values) {
  if (form.id !== 'catalog-submit') return false;
  const payload = runtimeForm(form)
    ? runtimeRequestPayload(form)
    : { itemId:state.current.item_id, revision:state.current.revision, answers:values };
  if (runtimeForm(form) && values.onBehalfOf) payload.onBehalfOf=values.onBehalfOf;
  submit(form,'requests','POST',payload, (result) => {
    if (payload.onBehalfOf) {
      location.hash='#catalog';
      notify('代理申請を受け付けました。受付番号 ' + result.targetId);
      return;
    }
    location.hash = '#request/' + result.targetId;
  }, requestFailed);
  return true;
}

export async function action(action,button) {
  if (action === 'request-drafts' && state.user?.request_drafts) {
    const {openDrafts} = await import('./request-drafts.js');
    if (button.isConnected && state.user?.request_drafts) openDrafts();
  }
}
