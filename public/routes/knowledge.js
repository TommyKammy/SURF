import { api, hideDetail, notify, openDialog, sessionExpired, showDetail, showDetailError, state, update } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, getLanguage, t } from '../ui.js';
import { markdown } from '../markdown.js';
import * as view from '../views/knowledge.js';

let citationSource = null;
let richDraft = null;
let richDialog = null;
let richClose = null;
let listGeneration = 0;
let listState = null;

function releaseRichDraft() {
  richDraft?.destroy();
  richDraft = null;
}

function watchRichDialog(dialog, form) {
  if (richDialog) richDialog.removeEventListener('close', richClose);
  richDialog = dialog ?? null;
  richClose = null;
  if (!richDialog) return;
  const watched = richDialog;
  richClose = () => {
    if (richDraft?.form !== form || watched.open) return;
    releaseRichDraft();
  };
  watched.addEventListener('close', richClose);
}

export function openArticleDialog(article = {}, { notice = '', publishReturn = '' } = {}) {
  releaseRichDraft();
  openDialog(t('記事を作成'), view.articleEditor(article, { rich: true, notice, publishReturn }));
  mount();
}

function articleTemplate(name) {
  if (name !== 'auto-reply') return null;
  const template = view.autoReplyTemplate(getLanguage());
  return {
    article: {
      title: template.title,
      category: template.category,
      body: template.body,
      visibility: 'company',
    },
    notice: template.notice,
  };
}

function isAbort(error) {
  return state.signal.aborted || error?.name === 'AbortError';
}

function isAccessLost(error) {
  return [400, 401, 403, 404].includes(error?.status);
}

function clearAccessLostList(route, generation, key, user) {
  // The cookie can change in another tab while this continuation is in flight.
  // Clear this list only if it is still the one that issued the request, so a
  // late rejection cannot remove a newer session or another screen.
  if (state.loadingSession || state.signal.aborted || state.page !== route
    || !listState || listGeneration !== generation || listState.generation !== generation
    || state.user?.id !== user.id || listState.user !== user.id
    || listState.key !== key || listKey(state.params, listState.mode) !== key) return false;
  listGeneration += 1;
  listState = null;
  citationSource = null;
  releaseRichDraft();
  state.current = null;
  hideDetail();
  document.querySelector('[data-knowledge-list]')?.replaceChildren();
  void Promise.resolve(sessionExpired()).catch((error) => console.error(error));
  return true;
}

function staff() {
  return state.user?.role !== 'requester';
}

function searchParams(params) {
  const search = new URLSearchParams();
  for (const key of ['q', 'category']) if (params.get(key)) search.set(key, params.get(key));
  return search;
}

function knowledgeMode(params, admin, staffMember) {
  return params.get('mode') === 'edit' && admin ? 'edit'
    : params.get('mode') === 'drafts' && staffMember ? 'drafts'
      : params.get('mode') === 'reviews' && staffMember ? 'reviews'
        : 'published';
}

function listKey(params, mode) {
  return [mode, params.get('q') ?? '', params.get('category') ?? '',
    params.get('status') ?? '', params.get('articleId') ?? ''].join('\u0000');
}

function listPath(mode, params, cursor) {
  const search = searchParams(params);
  if (mode === 'edit') search.set('mode', 'edit');
  search.set('cursor', cursor);
  const base = mode === 'drafts' ? 'desk/article-drafts'
    : mode === 'reviews' ? 'desk/article-reviews' : 'articles';
  return base + '?' + search;
}

async function loadMore(button) {
  const { params, user } = state;
  const route = state.page;
  const cursor = button.dataset.cursor;
  if (!user || !listState || !cursor || cursor !== listState.nextCursor) return;
  if (listState.user !== user.id || listState.key !== listKey(params, listState.mode)) return;
  const generation = listState.generation;
  const key = listState.key;
  const mode = listState.mode;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    const data = await api(listPath(mode, params, cursor), { signal: state.signal });
    if (state.signal.aborted || state.loadingSession || state.page !== route || !listState ||
      listGeneration !== generation || listState.generation !== generation ||
      state.user?.id !== user.id || listState.key !== listKey(state.params, mode)) {
      return;
    }
    const items = mode === 'drafts' || mode === 'reviews'
      ? data.drafts ?? []
      : data.articles ?? [];
    listState.items.push(...items);
    listState.nextCursor = data.nextCursor ?? null;
    const host = document.querySelector('[data-knowledge-list]');
    if (host) {
      host.innerHTML = view.listItems(mode, listState.items, listState.selectedId, {})
        + view.loadMoreButton(listState.nextCursor);
    }
  } catch (error) {
    if (isAbort(error)) return;
    if (isAccessLost(error)) {
      clearAccessLostList(route, generation, key, user);
      return;
    }
    notify(error.message);
    if (button.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

async function reviewers(signal) {
  if (!staff()) return [];
  try {
    const data = await api('desk/reviewers', { signal });
    return data.reviewers ?? [];
  } catch (error) {
    if (isAbort(error) || error.status === 401) throw error;
    return [];
  }
}

async function articleDetail(id, version, signal) {
  if (version) {
    const data = await api(`desk/articles/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}`, { signal });
    return { article: data.article, fixed: true };
  }
  const data = await api('articles/' + encodeURIComponent(id), { signal });
  return { article: data.article, fixed: false };
}

async function draftDetail(id, signal) {
  return api('desk/article-drafts/' + encodeURIComponent(id), { signal });
}

function draftBody(body) {
  const original = state.current?.body;
  if (typeof original !== 'string') return body;
  if (body === original.replace(/\r\n?/g, '\n')) return original;
  if (original.includes('\r\n') && !/[\r\n]/.test(original.replace(/\r\n/g, ''))) return body.replace(/\n/g, '\r\n');
  return body;
}

export async function render() {
  const { params, page, pathId, signal, user } = state;
  const generation = ++listGeneration;
  listState = null;
  const admin = user.role === 'admin';
  const staffMember = staff();
  if (page === 'article') {
    const version = params.get('version');
    const data = await articleDetail(pathId ?? '', version, signal);
    if (signal.aborted) return null;
    const canAutoReply = admin && !state.auditor?.granted
      && !(state.user?.company && state.user?.incident_intake);
    state.current = data.article;
    return view.articleView(data.article, admin, { staff: staffMember, fixed: data.fixed, canAutoReply });
  }
  if (page === 'edit' && admin) {
    const search = new URLSearchParams({ mode:'edit' });
    if (params.has('version')) search.set('version', params.get('version'));
    const { article,revisions } = await api(`articles/${encodeURIComponent(pathId ?? '')}?${search}`, { signal });
    if (signal.aborted) return null;
    state.current = article;
    return `<a class="back" href="#knowledge?mode=edit">‹ ${e(t('記事管理'))}</a>` +
      `<div class="page-heading"><div><h1>${e(t('記事を編集'))}</h1><p>${e(t('公開版'))} ${article.published_version ? 'v' + e(article.published_version) : e(t('なし'))} · ${e(t('編集履歴'))} v${e(article.current_version)}</p></div></div>` +
      `<div class="detail-grid"><section class="card padded">${view.articleEditor(article, { rich: true })}</section><aside class="card padded details"><h2>${e(t('バージョン履歴'))}</h2>
      <ul class="history">${revisions.map((revision) => `<li><a href="#edit/${e(pathId)}?version=${e(revision.version)}">v${e(revision.version)}</a> ${e(revision.author)} · ${e(revision.created_at)}</li>`).join('')}</ul></aside></div>`;
  }
  if (page !== 'knowledge') return null;

  const mode = knowledgeMode(params, admin, staffMember);
  const listId = params.get('id');
  const draftId = params.get('draft');
  const version = params.get('version');
  const edit = mode === 'edit';
  const search = searchParams(params);
  if (edit) search.set('mode', 'edit');

  const listRequest = mode === 'drafts'
    ? api('desk/article-drafts' + (search.size ? '?' + search : ''), { signal })
    : mode === 'reviews'
      ? api('desk/article-reviews' + (search.size ? '?' + search : ''), { signal })
      : api('articles' + (search.size ? '?' + search : ''), { signal });
  const detailRequest = draftId
    ? draftDetail(draftId, signal).catch((error) => error)
    : listId
      ? articleDetail(listId, version, signal).catch((error) => error)
      : Promise.resolve(null);
  const reviewerRequest = reviewers(signal);
  const [list, detail, reviewerList] = await Promise.all([listRequest, detailRequest, reviewerRequest]);
  if (signal.aborted) return null;
  const selectedId = draftId ?? listId ?? '';
  const items = mode === 'drafts' || mode === 'reviews' ? list.drafts ?? [] : list.articles ?? [];
  listState = {
    generation,
    user: user.id,
    mode,
    key: listKey(params, mode),
    items: [...items],
    nextCursor: list.nextCursor ?? null,
    selectedId,
  };

  if (draftId) {
    if (detail instanceof Error) {
      if (detail.status === 401) throw detail;
      showDetailError({ label:'ナレッジ', id:draftId, title:t('下書き'), error:detail });
    } else if (detail) {
      state.current = detail.draft;
      showDetail({
        label:'ナレッジ', id: detail.draft.id, title: detail.draft.title,
        status: `<div class="detail-meta">${e(t('下書き'))}</div>`,
        body: view.draftPanel(detail.draft, {
          user,
          article: detail.article,
          reviewers: reviewerList,
        }),
      });
    }
  } else if (listId) {
    if (detail instanceof Error) {
      if (detail.status === 401) throw detail;
      showDetailError({ label:'ナレッジ', id:listId, title:t('ナレッジ'), error:detail });
    } else if (detail) {
      state.current = detail.article;
      const canAutoReply = admin && !state.auditor?.granted
        && !(state.user?.company && state.user?.incident_intake);
      showDetail({
        label:'ナレッジ', id: detail.article.id, ref:'', title: detail.article.title,
        body: view.articlePanel(detail.article, admin, { staff: staffMember, fixed: detail.fixed, canAutoReply }),
      });
    }
  }

  return view.knowledge(params, list.articles ?? [], admin, edit, list.truncated, listId ?? '', {
    mode,
    staff: staffMember,
    drafts: list.drafts ?? [],
    reviews: list.drafts ?? [],
    selectedDraftId: draftId ?? '',
    nextCursor: list.nextCursor ?? null,
  });
}

export async function action(name, button) {
  if (name === 'load-more') {
    await loadMore(button);
    return true;
  }
  if (name === 'new-draft') {
    openDialog(t('下書きを作成'), view.newDraftForm());
    mount();
    return true;
  }
  if (name === 'rich-draft') {
    const form = button.closest('form');
    if (!form || !['draft-save', 'save-article'].includes(form.id)) return true;
    if (form.id === 'save-article' && state.user?.role !== 'admin') {
      notify(t('権限がありません。'));
      return true;
    }
    const body = form.elements.namedItem('body');
    if (!body || typeof body.value !== 'string') return true;
    // A textarea normalizes CRLF to LF, so its value cannot reveal the stored
    // line endings. New articles in a dialog have no stored body to protect;
    // existing articles and personal drafts must keep their original CRLF.
    const creating = form.id === 'save-article' && Boolean(document.querySelector('#dialog')?.contains(form));
    if (!creating && state.current?.body?.includes('\r')) {
      notify(t('改行コードを保持するため、Markdownのまま編集してください。'));
      return true;
    }
    if (button.disabled) return true;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    try {
      const { mountNobitaDraft } = await import('../nobita-draft.js');
      if (state.signal.aborted || !form.isConnected || !button.isConnected) return true;
      releaseRichDraft();
      richDraft = mountNobitaDraft(form, { notify });
      watchRichDialog(form.closest('dialog'), form);
      button.disabled = false;
      button.removeAttribute('aria-busy');
    } catch (error) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (error.status === 401) throw error;
      notify(error.message ?? t('リッチ編集を読み込めませんでした。'));
    }
    return true;
  }
  if (name === 'cite-version') {
    button.disabled = true;
    try {
      const data = await api('tickets?queue=all', { signal: state.signal });
      citationSource = {
        articleId: button.dataset.article,
        version: Number(button.dataset.version),
        title: button.dataset.title ?? '',
      };
      openDialog(t('返信に引用'), view.citationTargetForm(data.tickets ?? []));
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
    } finally {
      button.disabled = false;
    }
    return true;
  }
  if (name === 'draft-from-article') {
    button.disabled = true;
    try {
      const result = await api('desk/article-drafts', {
        method: 'POST',
        payload: { articleId: button.dataset.article },
        operation: crypto.randomUUID(),
      });
      location.hash = '#knowledge?mode=drafts&draft=' + encodeURIComponent(result.draft.id);
      notify(t(result.reused ? '既存の下書きを開きました。' : '記事の下書きを作成しました。'));
    } catch (error) {
      button.disabled = false;
      if (error.status === 401) throw error;
      notify(error.message);
    }
    return true;
  }
  return false;
}

export function submitForm(form, values, formData) {
  if (form.id === 'kb-filters') {
    listGeneration += 1;
    listState = null;
    const search = new URLSearchParams();
    if (values.q) search.set('q', values.q);
    if (values.category) search.set('category', values.category);
    if (values.mode && values.mode !== 'published') search.set('mode', values.mode);
    location.hash = '#knowledge' + (search.size ? '?' + search : '');
    return true;
  }
  if (form.id === 'draft-create') {
    submit(form, 'desk/article-drafts', 'POST', {
      ...selectedClauses(form),
      title: values.title,
      category: values.category,
      body: values.body,
      visibility: values.visibility,
      department: values.visibility === 'department' ? values.department : '',
    }, async (result) => {
      document.querySelector('#dialog')?.close();
      location.hash = '#knowledge?mode=drafts&draft=' + encodeURIComponent(result.draft.id);
      notify(t('下書きを作成しました。'));
    });
    return true;
  }
  if (form.id === 'draft-save') {
    submit(form, 'desk/article-drafts/' + state.current.id, 'PATCH', {
      ...values,
      ...selectedClauses(form),
      body: draftBody(values.body),
      version: state.current.version,
      department: values.visibility === 'department' ? values.department : '',
    }, () => update(t('下書きを保存しました。')));
    return true;
  }
  if (form.id === 'draft-submit') {
    submit(form, 'desk/article-drafts/' + state.current.id + '/submit', 'POST', {
      version: state.current.version,
      reviewerId: values.reviewerId,
      note: values.note ?? '',
    }, () => update(t('レビューを依頼しました。')));
    return true;
  }
  if (form.id === 'draft-review') {
    submit(form, 'desk/article-drafts/' + state.current.id + '/review', 'POST', {
      version: state.current.version,
      decision: values.decision,
      note: values.note ?? '',
      visibility: values.visibility,
      department: values.visibility === 'department' ? values.department : '',
    }, async (result) => {
      if (values.decision === 'approve' && result.article?.id) {
        location.hash = '#knowledge?id=' + encodeURIComponent(result.article.id);
        notify(t('記事を公開しました。'));
      } else {
        await update(t('レビュー結果を保存しました。'));
      }
    });
    return true;
  }
  if (form.id === 'citation-target') {
    if (!citationSource) return true;
    const source = citationSource;
    citationSource = null;
    document.querySelector('#dialog')?.close();
    location.hash = '#tickets?id=' + encodeURIComponent(values.ticketId)
      + '&cite=' + encodeURIComponent(source.articleId + ':' + source.version);
    return true;
  }
  if (form.id === 'feedback') {
    submit(form,'articles/' + state.current.id + '/feedback','POST',{ version:state.current.version, helpful:values.helpful === 'yes' },
      () => update(t('フィードバックを保存しました。')));
    return true;
  }
  if (form.id === 'save-article') {
    const editing = !document.querySelector('#dialog')?.contains(form);
    const data = { ...values,...selectedClauses(form), publication: values.publication ?? 'draft' };
    if (editing) {
      data.version = state.current.current_version;
      data.body = draftBody(values.body);
    }
    submit(form,editing ? 'articles/' + state.current.id : 'articles',editing ? 'PATCH' : 'POST',data, async (outcome) => {
      const fromReply = form.dataset.publishReturn === 'article';
      const next = !editing && data.publication === 'publish' && fromReply
        ? '#article/' + outcome.targetId
        : '#edit/' + outcome.targetId;
      if (location.hash === next) await update(t('記事を保存しました。'));
      else location.hash = next;
    });
    return true;
  }
  return false;
}

export function input(event) {
  const form = event.target.form;
  if (['save-article', 'draft-save'].includes(form?.id) && event.target.name === 'body') {
    const preview = form.querySelector('#markdown-preview');
    if (preview) preview.innerHTML = markdown(event.target.value);
    return true;
  }
  return false;
}

export function change(event) {
  const form = event.target.form;
  if (!['save-article', 'draft-save', 'draft-review'].includes(form?.id) || event.target.name !== 'visibility') return false;
  const show = event.target.value === 'department';
  const row = form.querySelector('#department-row');
  if (row) row.hidden = !show;
  const department = form.elements.namedItem('department');
  if (department) department.required = show;
  return true;
}

export function dispose() {
  citationSource = null;
  listGeneration += 1;
  listState = null;
  releaseRichDraft();
  if (richDialog) richDialog.removeEventListener('close', richClose);
  richDialog = null;
  richClose = null;
}

// Editors can be opened over a different route. Bind only within their panel.
export function mount() {
  for(const panel of document.querySelectorAll('.knowledge-links:not([data-bound])')) {
    panel.dataset.bound='1';
    panel.addEventListener('click',event=>{
      const button=event.target.closest('[data-action^="clause-"]');
      if(!button) return;
      event.stopPropagation();
      void clauseAction(button.dataset.action,button);
    });
    panel.querySelector('[data-clause-query]').addEventListener('keydown',event=>{
      if(event.key!=='Enter' || event.isComposing) return;
      event.preventDefault();
      panel.querySelector('[data-action="clause-search"]').click();
    });
  }
  if (state.page === 'knowledge' && state.user?.role === 'admin' && state.params.get('mode') === 'edit') {
    const templateName = state.params.get('template');
    const blank = state.params.get('new') === '1';
    const template = templateName ? articleTemplate(templateName) : null;
    if (template || blank) {
      state.params.delete('template');
      state.params.delete('new');
      history.replaceState(null, '', '#knowledge?mode=edit');
      if (template) openArticleDialog(template.article, { notice: template.notice, publishReturn: 'article' });
      else openArticleDialog({}, { publishReturn: 'article' });
    }
  }
}

function selectedClauses(form) {
  const panel=form.querySelector('.knowledge-links');
  const historic=form.id==='save-article' && !form.closest('dialog') && state.current?.version!==state.current?.current_version;
  if(!panel || (!historic && !panel.hasAttribute('data-modified'))) return {};
  return {policyLinks:Array.from(panel.querySelectorAll('[data-linked-clause]'),({dataset:d})=>({
    id:d.current||d.id,ordinal:Number(d.position||d.ordinal),
  }))};
}

async function clauseAction(name,button) {
  const panel=button.closest('.knowledge-links');
  if(!panel) return;
  const list=panel.querySelector('[data-selected-clauses]');
  const results=panel.querySelector('[data-clause-results]');
  const query=panel.querySelector('[data-clause-query]');
  const refresh=()=>{
    const refs=Array.from(list.children,row=>row.dataset);
    panel.querySelector('[data-link-count]').textContent=refs.length;
    for(const add of results.querySelectorAll('[data-ref]')) {
      const r=JSON.parse(add.dataset.ref);
      add.disabled=refs.length>=8 || refs.some(d=>d.current===r.id && Number(d.position)===r.ordinal);
    }
  };
  if(name==='clause-search') {
    const page=Number(button.dataset.page||1);
    if(page===1) panel.dataset.query=query.value.trim();
    const request=crypto.randomUUID();
    results.dataset.request=request;
    results.textContent='…';
    try {
      const data=await api('policies/links?'+new URLSearchParams({q:panel.dataset.query,page}),{signal:state.signal});
      if(!panel.isConnected || results.dataset.request!==request) return;
      results.innerHTML=view.clauseResults(data.items,page,data.more);
      refresh();
    } catch(error) {
      if(panel.isConnected && results.dataset.request===request) results.textContent=error.message;
    }
    return;
  }
  if(name==='clause-add') {
    const r=JSON.parse(button.dataset.ref);
    list.insertAdjacentHTML('beforeend',view.linkedClause({...r,current:r},true));
  } else if(name==='clause-remove') {
    button.closest('[data-linked-clause]').remove();
  } else return;
  panel.dataset.modified='1';
  refresh();
  const other=panel.closest('.draft-panel')?.querySelector('#draft-submit');
  if(other) {
    other.querySelector('button').disabled=true;
    other.querySelector('h3').textContent=t('根拠を変更しました。先に下書きを保存してください。');
  }
}
