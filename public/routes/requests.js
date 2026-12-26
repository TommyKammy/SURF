import { api, notify, openDialog, showDetail, showDetailError, state, update } from '../core.js';
import { submit } from '../submit.js';
import { getLanguage, t } from '../ui.js';
import * as view from '../views/catalog.js';
import { requestFailed } from '../request-failure.js';
import { refreshRuntimeForm, runtimeRequestPayload } from '../workflow-runtime-ui.js';

let attachmentsUiPromise;
function attachmentsUi() {
  attachmentsUiPromise ??= import('../attachments-ui.js');
  return attachmentsUiPromise;
}

async function mountRequestAttachments(requestId, selector, signal) {
  const root = document.querySelector(selector + ' [data-request-attachments]');
  if (!root) return;
  try {
    const ui = await attachmentsUi();
    if (signal.aborted) return;
    await ui.mountRequestAttachments(root, requestId, { user: state.user, signal, notify });
  } catch (error) {
    if (signal.aborted || error?.name === 'AbortError') return;
    root.innerHTML = `<p class="form-error" role="alert">${t('添付ファイルを読み込めませんでした。')}</p>`;
  }
}

function scheduleRequestAttachments(requestId, selector, signal) {
  setTimeout(() => {
    if (signal.aborted) return;
    void mountRequestAttachments(requestId, selector, signal);
  }, 0);
}

export async function render() {
  const { params, page, pathId, signal, user } = state;
  if (page === 'request') {
    const mail=params.has('mail') ? '?mail='+encodeURIComponent(params.get('mail')) : '';
    const data = await api('requests/' + encodeURIComponent(pathId ?? '') + mail, { signal });
    if (signal.aborted) return null;
    state.current = data.request;
    if (data.request.held) return view.requestPage(data.request,data.history,params.get('from'));
    scheduleRequestAttachments(data.request.id, '#main', signal);
    return view.requestPage(data.request, data.history, params.get('from'))
      + '<div class="card padded" data-request-attachments></div>';
  }
  const mode = params.get('mode') ?? 'mine';
  const id = params.get('id');
  const detailRequest = id ? api('requests/' + encodeURIComponent(id), { signal }).catch((error) => error) : null;
  const [list, detail] = await Promise.all([api('requests?mode=' + encodeURIComponent(mode), { signal }), detailRequest]);
  if (signal.aborted) return null;
  if (id) {
    if (detail instanceof Error) {
      if (detail.status === 401) throw detail;
      showDetailError({ label:'申請詳細', id, title:t('申請詳細'), error:detail });
    } else {
      state.current = detail.request;
      showDetail({
        label:'申請詳細', id: detail.request.id, title: detail.request.title,
        status: `<div class="detail-meta">${view.statusBadge(detail.request.state)}</div>`,
        body: view.requestPanel(detail.request, detail.history) +
          (detail.request.held ? '' : '<div class="card padded" data-request-attachments></div>'),
      });
      if (!detail.request.held) await mountRequestAttachments(detail.request.id, '#item-detail', signal);
    }
  }
  return view.requestsList(list.requests, mode, user, list.truncated, id ?? '', list.canRoute);
}

export function action(name) {
  if (name !== 'cancel-request') return false;
  openDialog(t('申請を取り消す'), view.cancelForm());
  return true;
}

export function submitForm(form, values) {
  if (form.hasAttribute('data-read-review')) {
    const en=getLanguage()==='en';
    submit(form,'requests/' + state.current.id + '/read-review','POST',values,
      ()=>update(en?'External access updated.':'外部照会の設定を更新しました。'));
    return true;
  }
  if (form.id === 'catalog-route') {
    submit(form,'requests/' + state.current.id + '/route','POST',{version:state.current.version,...values},()=>{
      if (location.hash==='#requests?mode=routing') return update(t('承認を依頼しました。'));
      location.hash='#requests?mode=routing';
      notify(t('承認を依頼しました。'));
    });
    return true;
  }
  if (form.id === 'catalog-resubmit') {
    const answers = form.querySelector('[data-field-key]') ? runtimeRequestPayload(form).answers : values;
    submit(form,'requests/' + state.current.id + '/resubmit','POST',{ version:state.current.version, answers },
      () => update(t('修正した内容で再申請しました。')), requestFailed);
    return true;
  }
  if (form.id === 'catalog-decision') {
    if (state.current.mail) values.mail=state.current.mail;
    submit(form,'requests/' + state.current.id + '/decision','POST',{ version:state.current.version, ...values },
      () => {
        if (!values.mail) return update(t('判断を記録しました。'));
        location.hash='#requests?mode=approval';
        notify(t('判断を記録しました。'));
      });
    return true;
  }
  if (form.id === 'catalog-cancel') {
    submit(form,'requests/' + state.current.id + '/cancel','POST',{ version:state.current.version },
      () => update(t('申請を取り消しました。')));
    return true;
  }
  return false;
}

function refresh(event) {
  const form = event.target.form;
  if (!form || form.id !== 'catalog-resubmit' || !form.querySelector('[data-field-key]')) return false;
  refreshRuntimeForm(form);
  return true;
}

export function input(event) {
  return refresh(event);
}

export function change(event) {
  if (refresh(event)) return true;
  const form = event.target.form;
  if (form?.id !== 'catalog-decision' || event.target.name !== 'decision') return false;
  form.elements.reason.required = ['reject','return'].includes(event.target.value);
  return true;
}
