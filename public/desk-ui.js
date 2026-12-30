/**
 * Stage 2 support desk / knowledge base UI.
 *
 * Dependency-free ES module. The shared application shell mounts it with:
 *   import { mountDesk } from './desk-ui.js';
 *   const desk = mountDesk(container, { user }); // remount after persona switch
 *
 * The UI only talks to the documented /api/v1 routes. Ticket form drafts are
 * kept per user in localStorage; article drafts are personal on the server.
 * TimeMachineKit is deliberately not imported here (plan only).
 */

import {
  createArticleSuggestionController, deskSuggestionTerm, isComposingInput,
} from './article-suggestions.js';
import { ticketDraftKey as userDraftKey } from './tickets-cache.js';

const STATUS = { open: '未対応', pending: '保留', resolved: '解決済み', closed: 'クローズ' };
const KIND = { incident: 'インシデント', request: 'リクエスト' };
const CATEGORY = { account: 'アカウント', device: '端末', network: 'ネットワーク', software: 'ソフトウェア', other: 'その他' };
const VISIBILITY = { company: '全社公開', department: '部署限定', staff: '担当者限定' };
const DRAFT_STATUS = { draft: '下書き', in_review: 'レビュー待ち', changes_requested: '差し戻し', approved: '公開済み' };
const COLORS = ['#467DB0', '#8063AC', '#428267', '#AE743B', '#B75560'];

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

const date = (value) => {
  if (!value) return '';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? esc(value) : parsed.toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' });
};

const number = (ticket) => `${ticket.kind === 'request' ? 'REQ' : 'INC'}-${String(ticket.number ?? '').padStart(4, '0')}`;
// The current API marks the source with `merged`; `merged_into` is only present
// when the viewer may still read the target. Accept the old target-only shape too.
const isMerged = (ticket) => Boolean(ticket?.merged || ticket?.merged_into);
const mergeTarget = (ticket) => {
  const target = ticket?.merged_into;
  return target && typeof target === 'object' && !Array.isArray(target) ? target : null;
};
const mergeSummary = (ticket) => {
  if (!isMerged(ticket)) return '';
  const target = mergeTarget(ticket);
  return target?.number == null ? ' · 統合済み' : ` · ${esc(number(target))} に統合`;
};
const textBody = (value) => esc(value).replace(/\r?\n/g, '<br>');
const option = (value, label, selected) => `<option value="${esc(value)}"${String(selected ?? '') === String(value) ? ' selected' : ''}>${esc(label)}</option>`;
const options = (entries, selected) => Object.entries(entries).map(([value, label]) => option(value, label, selected)).join('');

function statusBadge(status) {
  return `<span class="badge ${esc(status)}"><i></i>${esc(STATUS[status] ?? status)}</span>`;
}

function labelChips(labels) {
  if (!labels?.length) return '<span class="muted">ラベルなし</span>';
  return labels.map((label) => `<span class="ticket-label"><i data-label-color="${esc(label.color)}"></i>${esc(label.name)}</span>`).join('');
}

function draftBadge(status) {
  return `<span class="badge ${status === 'approved' ? 'resolved' : status === 'in_review' ? 'pending' : status === 'changes_requested' ? 'rejected' : 'open'}">${esc(DRAFT_STATUS[status] ?? status)}</span>`;
}

function errorLine(state) {
  if (!state.error) return '';
  return `<div class="form-error" role="alert">${esc(state.error)}</div>`;
}

function noticeLine(state) {
  if (!state.message) return '';
  return `<div class="impact-box" role="status">${esc(state.message)}</div>`;
}

export function createDeskApi(fetchImpl = globalThis.fetch) {
  return async function api(path, { method = 'GET', payload, operation, signal } = {}) {
    const headers = {};
    if (payload !== undefined) headers['content-type'] = 'application/json';
    if (method !== 'GET') headers['idempotency-key'] = operation ?? crypto.randomUUID();
    const response = await fetchImpl('/api/v1/' + path, {
      method,
      headers,
      cache: 'no-store',
      credentials: 'same-origin',
      signal,
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) {
      const error = new Error(data?.message ?? '処理を完了できませんでした。時間をおいてお試しください。');
      error.status = response.status;
      error.code = data?.code;
      throw error;
    }
    return data;
  };
}

export function mountDesk(root, { user, api, fetchImpl } = {}) {
  if (!root) throw new Error('mountDesk requires a container element.');
  const client = api ?? createDeskApi(fetchImpl ?? globalThis.fetch);
  const controller = new AbortController();
  const state = {
    user: user ?? null,
    tab: 'tickets',
    tickets: [],
    groups: [],
    labels: [],
    articles: [],
    reviewers: [],
    drafts: [],
    reviews: [],
    ticket: null,
    replies: [],
    article: null,
    draft: null,
    mergeCandidates: [],
    mergePreview: null,
    labelEditor: false,
    newTicketOpen: false,
    newTicket: { title: '', description: '', category: 'other', kind: 'incident', impact: 2, urgency: 2 },
    suggestions: [],
    suggestion: null,
    replyCitation: null,
    draftNew: false,
    articleQuery: '',
    filters: { q: '', status: '', label: '', queue: 'all', groupId: '' },
    message: '',
    error: '',
    loading: false,
  };
  let suggestionController = null;

  root.innerHTML = `
    <section class="desk-ui" data-desk-root>
      <nav class="tabs" role="tablist" aria-label="サポートデスク">
        <button type="button" role="tab" data-desk-tab="tickets">チケット</button>
        <button type="button" role="tab" data-desk-tab="knowledge">ナレッジ</button>
        <button type="button" role="tab" data-desk-tab="drafts">下書き</button>
        <button type="button" role="tab" data-desk-tab="reviews">レビュー</button>
      </nav>
      <div data-desk-panel><p class="loading">読み込み中…</p></div>
    </section>`;

  const panel = root.querySelector('[data-desk-panel]');
  const ticketDraftKey = () => userDraftKey(state.user);
  const readTicketDraft = () => {
    try {
      const stored = localStorage.getItem(ticketDraftKey());
      return stored ? { ...state.newTicket, ...JSON.parse(stored) } : state.newTicket;
    } catch { return state.newTicket; }
  };
  const saveTicketDraft = () => {
    try { localStorage.setItem(ticketDraftKey(), JSON.stringify(state.newTicket)); } catch { /* storage may be disabled */ }
  };
  const clearTicketDraft = () => {
    try { localStorage.removeItem(ticketDraftKey()); } catch { /* ignore */ }
    state.newTicket = { title: '', description: '', category: 'other', kind: 'incident', impact: 2, urgency: 2 };
  };

  function setError(error) {
    state.error = error instanceof Error ? error.message : String(error);
    state.message = '';
  }

  function clearNotice() {
    state.error = '';
    state.message = '';
  }

  async function init() {
    try {
      state.loading = true;
      render();
      if (!state.user) {
        const me = await client('me');
        state.user = me.user;
      }
      root.dataset.deskUser = state.user.id;
      state.newTicket = readTicketDraft();
      await Promise.all([loadGroups(), loadLabels(), loadArticles(), loadReviewers()]);
      await loadTickets();
    } catch (error) {
      setError(error);
    } finally {
      state.loading = false;
      render();
    }
  }

  async function loadGroups() {
    try {
      const data = await client('desk/queues');
      state.groups = data.groups ?? [];
      state.queueTotals = data.totals ?? null;
    } catch {
      state.groups = [];
    }
  }

  async function loadLabels() {
    if (state.user?.role === 'requester') { state.labels = []; return; }
    const data = await client('desk/labels');
    state.labels = data.labels ?? [];
  }

  async function loadArticles(query = state.articleQuery) {
    const data = await client('articles?' + new URLSearchParams({ q: query, category: '' }));
    state.articles = data.articles ?? [];
  }

  async function loadReviewers() {
    if (state.user?.role === 'requester') { state.reviewers = []; return; }
    try {
      const data = await client('desk/reviewers');
      state.reviewers = data.reviewers ?? [];
    } catch { state.reviewers = []; }
  }

  async function loadTickets() {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(state.filters)) {
      if (value !== '' && value !== null && value !== undefined) params.set(key, value);
    }
    const data = await client('tickets?' + params);
    state.tickets = data.tickets ?? [];
    state.truncated = Boolean(data.truncated);
  }

  async function loadTicket(id) {
    const data = await client('tickets/' + encodeURIComponent(id));
    state.ticket = data.ticket;
    state.replies = data.replies ?? [];
    state.mergePreview = null;
    state.labelEditor = false;
    state.replyCitation = null;
    return data;
  }

  async function loadDrafts() {
    const data = await client('desk/article-drafts');
    // Article-management drafts are opened in the main knowledge editor, not
    // this legacy personal-draft panel.
    state.drafts = (data.drafts ?? []).filter((draft) => draft.kind !== 'article');
  }

  async function loadReviews() {
    const data = await client('desk/article-reviews');
    state.reviews = data.drafts ?? [];
  }

  async function openDraft(id) {
    const data = await client('desk/article-drafts/' + encodeURIComponent(id));
    state.draft = data.draft;
    state.draftNew = false;
  }

  function paintLabelColors() {
    root.querySelectorAll('[data-label-color]').forEach((dot) => {
      dot.style.background = dot.dataset.labelColor;
    });
  }

  function render() {
    root.querySelectorAll('[data-desk-tab]').forEach((button) => {
      const active = button.dataset.deskTab === state.tab;
      button.setAttribute('aria-selected', String(active));
      button.classList.toggle('active', active);
    });
    if (state.loading && !state.user) {
      panel.innerHTML = '<p class="loading">読み込み中…</p>';
      return;
    }
    if (state.tab === 'tickets') panel.innerHTML = ticketView();
    else if (state.tab === 'knowledge') panel.innerHTML = knowledgeView();
    else if (state.tab === 'drafts') panel.innerHTML = draftsView();
    else panel.innerHTML = reviewsView();
    paintLabelColors();
  }

  function ticketView() {
    return `${noticeLine(state)}${errorLine(state)}
      <div class="heading"><h2>チケット</h2>
        <button type="button" class="button primary" data-desk-action="new-ticket">新規チケット</button></div>
      ${newTicketView()}
      <form class="filters" data-desk-form="ticket-filter">
        <label>検索<span class="search-field"><input name="q" type="search" maxlength="80"
          value="${esc(state.filters.q)}" placeholder="件名・受付番号"></span></label>
        <label>キュー<select name="queue">${options({ all: 'すべて', mine: '自分の担当', group: '担当グループ', unassigned: '未割当' }, state.filters.queue)}</select></label>
        <label>グループ<select name="groupId">${option('', 'すべて', state.filters.groupId)}${state.groups.map((group) => option(group.id, group.name, state.filters.groupId)).join('')}</select></label>
        <label>状態<select name="status">${option('', 'すべて', state.filters.status)}${options(STATUS, state.filters.status)}</select></label>
        <label>ラベル<select name="label">${option('', 'すべて', state.filters.label)}${option('none', 'ラベルなし', state.filters.label)}${option('any', 'ラベルあり', state.filters.label)}${state.labels.map((label) => option(label.id, label.name, state.filters.label)).join('')}</select></label>
        <button class="button secondary">絞り込む</button>
      </form>
      <div class="detail-grid">
        <section class="card">
          ${state.tickets.length ? `<div class="ticket-table"><table>
            <thead><tr><th>件名</th><th>ラベル</th><th>更新</th></tr></thead>
            <tbody>${state.tickets.map((ticket) => `<tr data-desk-ticket="${esc(ticket.id)}" class="${state.ticket?.id === ticket.id ? 'selected' : ''}">
              <td><button type="button" class="ticket-title" data-desk-ticket="${esc(ticket.id)}"><strong>${esc(ticket.title)}</strong> ${statusBadge(ticket.status)}
                <small>${esc(number(ticket))} · ${esc(ticket.group_name)} · ${esc(CATEGORY[ticket.category] ?? ticket.category)}${mergeSummary(ticket)}</small></button></td>
              <td class="row-labels">${labelChips(ticket.labels)}</td>
              <td class="date">${esc(date(ticket.updated_at))}</td>
            </tr>`).join('')}</tbody></table></div>${state.truncated ? '<p class="muted">先頭100件を表示しています。</p>' : ''}`
            : '<p class="empty">該当するチケットはありません。</p>'}
        </section>
        <aside class="detail-pane">${state.ticket ? ticketDetailView() : '<p class="empty">行を選ぶと詳細が開きます。</p>'}</aside>
      </div>`;
  }

  function newTicketView() {
    if (state.suggestion) {
      const article = state.suggestion;
      return `<section class="card padded"><div class="heading"><h2>${esc(article.title)}</h2>
        <button type="button" class="button secondary" data-desk-action="back-to-ticket">起票フォームに戻る</button></div>
        <p class="muted">${esc(article.category)} · v${esc(article.version)} · ${esc(VISIBILITY[article.visibility] ?? article.visibility)}</p>
        <div class="body-text">${textBody(article.body)}</div></section>`;
    }
    if (!state.newTicketOpen) return '';
    const ticket = state.newTicket;
    return `<section class="card padded"><h2>新規チケット</h2>
      <form class="form-stack" data-desk-form="create-ticket">
        ${errorLine(state)}
        <label>件名<input name="title" maxlength="140" required value="${esc(ticket.title)}"></label>
        <label>詳細<textarea name="description" maxlength="8000" rows="5" required>${esc(ticket.description)}</textarea></label>
        <div class="form-grid">
          <label>種別<select name="kind">${options(KIND, ticket.kind)}</select></label>
          <label>カテゴリ<select name="category">${options(CATEGORY, ticket.category)}</select></label>
          <label>影響度<select name="impact">${option(1, '1 小', ticket.impact)}${option(2, '2 中', ticket.impact)}${option(3, '3 大', ticket.impact)}</select></label>
          <label>緊急度<select name="urgency">${option(1, '1 低', ticket.urgency)}${option(2, '2 中', ticket.urgency)}${option(3, '3 高', ticket.urgency)}</select></label>
        </div>
        <div class="actions"><button type="button" class="button secondary" data-desk-action="cancel-ticket">キャンセル</button>
          <button class="button primary">起票する</button></div>
      </form>
      <div class="suggestions">${suggestionList()}</div>
    </section>`;
  }

  function ticketDetailView() {
    const ticket = state.ticket;
    const staff = state.user.role === 'admin' || state.user.role === 'agent';
    const mine = ticket.requester_id === state.user.id;
    const merged = isMerged(ticket);
    const target = mergeTarget(ticket);
    const mergeDetails = target?.number == null
      ? 'このチケットは統合済みです。'
      : `このチケットは ${esc(number(target))} に統合されました。`;
    const mergeLink = target?.id
      ? ` <button type="button" class="linkbtn" data-desk-ticket="${esc(target.id)}">統合先を開く</button>`
      : '';
    const mergeNotice = merged ? `<div class="impact-box">${mergeDetails}${mergeLink}</div>` : '';
    return `<section class="card padded detail">
      <div class="heading"><h2>${esc(ticket.title)}</h2>
        <button type="button" class="button secondary" data-desk-action="close-ticket">閉じる</button></div>
      <div class="detail-meta">${statusBadge(ticket.status)}<span class="priority p${esc(ticket.priority)}">P${esc(ticket.priority)}</span><span>${esc(number(ticket))}</span><span>${esc(ticket.group_name)}</span></div>
      ${mergeNotice}
      <dl class="props">
        <dt>依頼者</dt><dd>${esc(ticket.requester)}</dd>
        <dt>担当者</dt><dd>${esc(ticket.assignee ?? '未割り当て')}</dd>
        <dt>カテゴリ</dt><dd>${esc(CATEGORY[ticket.category] ?? ticket.category)}</dd>
        <dt>更新</dt><dd>${esc(date(ticket.updated_at))}</dd>
        <dt>ラベル</dt><dd class="detail-labels">${labelChips(ticket.labels)}
          ${staff && !merged ? '<button type="button" class="linkbtn" data-desk-action="edit-labels">編集</button>' : ''}</dd>
      </dl>
      <div class="tools">
        ${ticket.can_accept && !merged ? '<button type="button" class="button primary" data-desk-action="accept">引き受ける</button>' : ''}
        ${ticket.can_manage && !merged && !['resolved','closed'].includes(ticket.status) ? '<button type="button" class="button secondary" data-desk-action="resolve">解決にする</button>' : ''}
        ${mine && ticket.status === 'resolved' && !merged ? '<button type="button" class="button primary" data-desk-action="confirm">解決を確認</button>' : ''}
        ${mine && ['resolved','closed'].includes(ticket.status) && !merged ? '<button type="button" class="button secondary" data-desk-action="reopen">再開する</button>' : ''}
        ${ticket.can_manage && !merged && ['resolved','closed'].includes(ticket.status) ? '<button type="button" class="button secondary" data-desk-action="article-draft">記事の下書きを作成</button>' : ''}
        ${ticket.can_manage && !merged ? '<button type="button" class="button secondary" data-desk-action="merge">重複を統合</button>' : ''}
      </div>
      ${state.labelEditor ? labelEditorView() : ''}
      ${state.mergePreview ? mergePreviewView() : (state.mergeCandidates.length ? mergePickerView() : '')}
      ${merged ? '' : `<form class="form-stack" data-desk-form="reply">
        <label>返信<textarea name="body" maxlength="8000" rows="3" required></textarea></label>
        <div class="form-grid">
          ${staff ? `<label>投稿種別<select name="visibility">${option('public', '依頼者に公開', 'public')}${option('private', '非公開メモ', 'public')}</select></label>` : ''}
          <label>記事版を引用<select name="citation"><option value="">引用しない</option>
            ${state.replyCitation && !state.articles.some((article) => `${article.id}:${article.version}` === `${state.replyCitation.articleId}:${state.replyCitation.version}`)
              ? option(`${state.replyCitation.articleId}:${state.replyCitation.version}`, `${state.replyCitation.title} v${state.replyCitation.version}（固定版）`, `${state.replyCitation.articleId}:${state.replyCitation.version}`) : ''}
            ${state.articles.map((article) => option(`${article.id}:${article.version}`, `${article.title} v${article.version}`, state.replyCitation ? `${state.replyCitation.articleId}:${state.replyCitation.version}` : '')).join('')}</select></label>
        </div>
        <div class="actions"><button class="button primary">返信する</button></div>
      </form>`}
      <section class="conversation"><h3>会話</h3>
        ${state.replies.length ? state.replies.map((reply) => `<article class="operation-row">
          <div><strong>${esc(reply.author)}</strong> ${reply.visibility === 'private' ? '<span class="note-label">非公開メモ</span>' : ''}
            <time>${esc(date(reply.created_at))}</time>
            <div class="body-text">${textBody(reply.body)}</div>
            ${reply.citation ? (reply.citation.visible
              ? `<button type="button" class="ticket-label" data-desk-action="open-citation" data-article="${esc(reply.citation.articleId)}" data-version="${esc(reply.citation.version)}">引用: ${esc(reply.citation.title)} v${esc(reply.citation.version)}</button>`
              : '<span class="muted">引用版は閲覧できません。</span>') : ''}
          </div></article>`).join('') : '<p class="empty">返信はありません。</p>'}
      </section>
      <p class="muted">版 ${esc(ticket.version)} · 起票 ${esc(date(ticket.created_at))}</p>
    </section>`;
  }

  function labelEditorView() {
    const selected = new Set((state.ticket.labels ?? []).map((label) => label.id));
    return `<form class="card padded form-stack" data-desk-form="labels">
      <h3>ラベルを編集</h3>
      <label>ラベルを検索<input type="search" data-label-search autocomplete="off" placeholder="名前で絞り込み"></label>
      <fieldset class="check-list"><legend>このチケットのラベル</legend>
        ${state.labels.map((label) => `<label data-label-row data-label-name="${esc(label.name.toLocaleLowerCase())}"><input type="checkbox" name="labelIds" value="${esc(label.id)}"${selected.has(label.id) ? ' checked' : ''}>
          <span class="ticket-label"><i data-label-color="${esc(label.color)}"></i>${esc(label.name)}</span></label>`).join('') || '<p class="muted">ラベルがありません。</p>'}
      </fieldset>
      <div class="form-grid">
        <label>新しいラベル<input name="labelName" maxlength="32" placeholder="名前（既存名は再利用）"></label>
        <label>色<input name="labelColor" type="color" value="${COLORS[0]}"></label>
      </div>
      <div class="actions"><button type="button" class="button secondary" data-desk-action="cancel-labels">キャンセル</button>
        <button class="button primary">保存</button></div>
    </form>`;
  }

  function mergePickerView() {
    return `<form class="card padded form-stack" data-desk-form="merge-target">
      <h3>重複チケットの統合</h3>
      <label>統合先<select name="targetId">${state.mergeCandidates.map((ticket) => option(ticket.id, `${number(ticket)} ${ticket.title}`, state.mergeTargetId)).join('')}</select></label>
      <div class="actions"><button type="button" class="button secondary" data-desk-action="cancel-merge">キャンセル</button>
        <button class="button primary">統合内容を確認</button></div>
    </form>`;
  }

  function mergePreviewView() {
    const preview = state.mergePreview;
    return `<section class="card padded form-stack">
      <h3>統合の確認</h3>
      <p><strong>${esc(number(preview.source))}</strong> → <strong>${esc(number(preview.target))}</strong></p>
      <p>返信 ${esc(preview.replies.total)} 件、ラベル ${esc(preview.labels.union.length)} 件を統合先へ移します。</p>
      ${preview.warnings.map((warning) => `<div class="impact-box">${esc(warning.message)}</div>`).join('')}
      <div class="actions"><button type="button" class="button secondary" data-desk-action="cancel-merge">キャンセル</button>
        <button type="button" class="button primary" data-desk-action="merge-confirm"${preview.blocked ? ' disabled' : ''}>統合を確定</button></div>
    </section>`;
  }

  function knowledgeView() {
    if (state.article) {
      const article = state.article.article;
      return `${noticeLine(state)}${errorLine(state)}
        <div class="heading"><h2>${esc(article.title)}</h2>
          <button type="button" class="button secondary" data-desk-action="close-article">一覧へ戻る</button></div>
        <section class="card padded article">
          <p class="detail-meta">${esc(article.category)} · v${esc(article.version)} · ${esc(VISIBILITY[article.visibility] ?? article.visibility)}
            ${state.article.fixed ? ' · 固定版' : ''}</p>
          <div class="body-text">${textBody(article.body)}</div>
          ${state.user.role !== 'requester' ? `<div class="tools">
            <button type="button" class="button secondary" data-desk-action="cite-version" data-article="${esc(article.id)}" data-version="${esc(article.version)}" data-title="${esc(article.title)}">この版を返信に引用</button>
            <button type="button" class="button secondary" data-desk-action="draft-from-article" data-article="${esc(article.id)}">この記事の下書きを作成</button>
          </div>` : ''}
        </section>`;
    }
    return `${noticeLine(state)}${errorLine(state)}
      <form class="filters" data-desk-form="article-search">
        <label>検索<span class="search-field"><input name="q" type="search" maxlength="120" value="${esc(state.articleQuery)}" placeholder="記事を検索"></span></label>
        <button class="button secondary">検索</button>
      </form>
      <section class="card">${state.articles.length ? `<ul class="article-links">${state.articles.map((article) => `<li><button type="button" class="linkbtn" data-desk-article="${esc(article.id)}">
        <strong>${esc(article.title)}</strong><small>${esc(article.category)} · v${esc(article.version)}</small></button></li>`).join('')}</ul>`
        : '<p class="empty">該当する記事はありません。</p>'}</section>`;
  }

  function draftSource(draft) {
    return draft.source_ticket_id
      ? `<button type="button" class="linkbtn" data-desk-ticket="${esc(draft.source_ticket_id)}">#${esc(draft.source_number)} ${esc(draft.source_title ?? '')}</button>`
      : (draft.article_id ? `記事 ${esc(draft.article_id)}` : '新規記事');
  }

  function draftEditorView() {
    const draft = state.draft;
    const editable = ['draft','changes_requested'].includes(draft.status);
    return `${noticeLine(state)}${errorLine(state)}
      <div class="heading"><h2>${esc(draft.title)}</h2>
        <button type="button" class="button secondary" data-desk-action="close-draft">下書き一覧へ</button></div>
      <p>${draftBadge(draft.status)} · 作成者 ${esc(draft.author ?? '')} · ${draftSource(draft)}
        ${draft.reviewer ? ` · レビュー ${esc(draft.reviewer)}` : ''}${draft.stale ? ' · 公開版が更新されています' : ''}</p>
      ${draft.review_note ? `<div class="impact-box">レビュー: ${esc(draft.review_note)}</div>` : ''}
      <form class="card padded form-stack" data-desk-form="draft-save">
        <label>タイトル<input name="title" maxlength="140" value="${esc(draft.title)}"${editable ? '' : ' readonly'}></label>
        <label>カテゴリ<input name="category" maxlength="80" value="${esc(draft.category)}"${editable ? '' : ' readonly'}></label>
        <label>本文<textarea name="body" maxlength="10000" rows="12"${editable ? '' : ' readonly'}>${esc(draft.body)}</textarea></label>
        <div class="form-grid">
          <label>公開範囲<select name="visibility"${editable ? '' : ' disabled'}>${options(VISIBILITY, draft.visibility)}</select></label>
          <label>対象部署<input name="department" maxlength="80" value="${esc(draft.department ?? '')}"${editable ? '' : ' readonly'}></label>
        </div>
        ${editable ? `<div class="actions"><button class="button primary">下書きを保存</button></div>` : ''}
      </form>
      ${editable ? `<form class="card padded form-stack" data-desk-form="draft-submit">
        <h3>レビューを依頼</h3>
        <label>レビュー担当<select name="reviewerId">${state.reviewers.map((reviewer) => option(reviewer.id, `${reviewer.name}（${reviewer.department ?? ''}）`, draft.reviewer_id)).join('')}</select></label>
        <label>依頼メモ<textarea name="note" maxlength="2000" rows="2"></textarea></label>
        <div class="actions"><button class="button primary">レビューへ送る</button></div>
      </form>` : ''}
      ${draft.can_review ? `<form class="card padded form-stack" data-desk-form="review-decision">
        <h3>レビュー判断</h3>
        <label>判断<select name="decision">${option('approve', '承認して公開', 'approve')}${option('return', '差し戻す', 'return')}</select></label>
        <div class="form-grid">
          <label>公開範囲<select name="visibility">${options(VISIBILITY, draft.visibility)}</select></label>
          <label>対象部署<input name="department" maxlength="80" value="${esc(draft.department ?? '')}"></label>
        </div>
        <label>コメント<textarea name="note" maxlength="2000" rows="2"></textarea></label>
        <div class="actions"><button class="button primary">判断を保存</button></div>
      </form>` : ''}
      ${draft.status === 'approved' && draft.article_id ? `<p><button type="button" class="linkbtn" data-desk-action="open-published" data-article="${esc(draft.article_id)}" data-version="${esc(draft.published_version)}">公開版 v${esc(draft.published_version)} を開く</button></p>` : ''}`;
  }

  function draftsView() {
    if (state.draft) return draftEditorView();
    return `${noticeLine(state)}${errorLine(state)}
      <div class="heading"><h2>自分の下書き</h2><button type="button" class="button primary" data-desk-action="new-draft">新規下書き</button></div>
      ${state.draftNew ? newDraftView() : ''}
      <section class="card">${state.drafts.length ? `<ul class="article-links">${state.drafts.map((draft) => `<li>
        <button type="button" class="linkbtn" data-desk-draft="${esc(draft.id)}">
          <strong>${esc(draft.title)}</strong><small>${esc(DRAFT_STATUS[draft.status] ?? draft.status)} · ${draftSource(draft)} · v${esc(draft.version)}</small>
        </button></li>`).join('')}</ul>` : '<p class="empty">下書きはありません。</p>'}</section>`;
  }

  function newDraftView() {
    return `<form class="card padded form-stack" data-desk-form="draft-new">
      <h3>新規下書き</h3>
      <label>タイトル<input name="title" maxlength="140" required></label>
      <label>カテゴリ<input name="category" maxlength="80" required placeholder="IT/アカウント"></label>
      <label>本文<textarea name="body" maxlength="10000" rows="10" required></textarea></label>
      <div class="form-grid">
        <label>公開範囲<select name="visibility">${options(VISIBILITY, 'company')}</select></label>
        <label>対象部署<input name="department" maxlength="80"></label>
      </div>
      <div class="actions"><button type="button" class="button secondary" data-desk-action="cancel-new-draft">キャンセル</button>
        <button class="button primary">下書きを保存</button></div>
    </form>`;
  }

  function reviewsView() {
    if (state.draft) return draftEditorView();
    return `${noticeLine(state)}${errorLine(state)}
      <h2>レビュー待ち</h2>
      <section class="card">${state.reviews.length ? `<ul class="article-links">${state.reviews.map((draft) => `<li>
        <button type="button" class="linkbtn" data-desk-draft="${esc(draft.id)}">
          <strong>${esc(draft.title)}</strong><small>作成者 ${esc(draft.author ?? '')} · ${draftSource(draft)} · v${esc(draft.version)}</small>
        </button></li>`).join('')}</ul>` : '<p class="empty">レビュー待ちはありません。</p>'}</section>`;
  }

  async function switchTab(tab) {
    if (tab !== 'tickets' && state.newTicketOpen) resetSuggestions();
    state.tab = tab;
    state.message = '';
    state.error = '';
    state.article = null;
    state.draft = null;
    try {
      if (tab === 'tickets') await loadTickets();
      if (tab === 'knowledge') await loadArticles();
      if (tab === 'drafts') { await loadDrafts(); state.draftNew = false; }
      if (tab === 'reviews') { await loadReviews(); await loadReviewers(); }
    } catch (error) { setError(error); }
    render();
  }

  async function handleAction(action, target) {
    clearNotice();
    try {
      if (action === 'new-ticket') {
        resetSuggestions();
        state.newTicketOpen = true;
        render();
        return;
      }
      if (action === 'cite-version') {
        if (!state.ticket) { state.message = '先にチケットを選択してください。'; render(); return; }
        state.replyCitation = {
          articleId: target.dataset.article, version: Number(target.dataset.version), title: target.dataset.title,
        };
        state.tab = 'tickets';
        render();
        return;
      }
      if (action === 'cancel-ticket') {
        state.newTicketOpen = false;
        resetSuggestions();
        render();
        return;
      }
      if (action === 'back-to-ticket') { state.suggestion = null; render(); return; }
      if (action === 'close-ticket') { state.ticket = null; state.replies = []; state.mergePreview = null; state.labelEditor = false; render(); return; }
      if (action === 'edit-labels') { state.labelEditor = true; render(); return; }
      if (action === 'cancel-labels') { state.labelEditor = false; render(); return; }
      if (action === 'cancel-merge') { state.mergePreview = null; state.mergeCandidates = []; render(); return; }
      if (action === 'close-article') { state.article = null; render(); return; }
      if (action === 'close-draft') { state.draft = null; render(); return; }
      if (action === 'new-draft') { state.draftNew = true; render(); return; }
      if (action === 'cancel-new-draft') { state.draftNew = false; render(); return; }
      if (action === 'back-to-ticket') { state.suggestion = null; render(); return; }

      if (action === 'accept') {
        await client(`tickets/${encodeURIComponent(state.ticket.id)}/accept`, { method: 'POST' });
        await loadTicket(state.ticket.id);
        await loadTickets();
        state.message = 'チケットを引き受けました。';
      } else if (action === 'resolve') {
        const ticket = state.ticket;
        await client('tickets/' + encodeURIComponent(ticket.id), {
          method: 'PATCH',
          payload: {
            version: ticket.version, status: 'resolved', category: ticket.category,
            impact: ticket.impact, urgency: ticket.urgency, groupId: ticket.group_id,
            assigneeId: ticket.assignee_id, tags: ticket.tags,
          },
        });
        await loadTicket(ticket.id);
        await loadTickets();
        state.message = '解決済みにしました。依頼者の確認を待ちます。';
      } else if (action === 'confirm' || action === 'reopen') {
        const ticket = state.ticket;
        await client(`tickets/${encodeURIComponent(ticket.id)}/resolution`, {
          method: 'POST', payload: { action, version: ticket.version },
        });
        await loadTicket(ticket.id);
        await loadTickets();
        state.message = action === 'confirm' ? '解決を確認しました。' : 'チケットを再開しました。';
      } else if (action === 'article-draft') {
        const result = await client(`tickets/${encodeURIComponent(state.ticket.id)}/article-draft`, {
          method: 'POST', payload: {},
        });
        state.tab = 'drafts';
        await loadDrafts();
        await openDraft(result.draft.id);
        state.message = result.reused ? '既存の下書きを開きました。' : 'チケットから下書きを作成しました。';
      } else if (action === 'merge') {
        const data = await client('tickets?queue=all');
        state.mergeCandidates = (data.tickets ?? []).filter((ticket) => ticket.id !== state.ticket.id && !isMerged(ticket));
        state.mergePreview = null;
        const target = state.mergeCandidates[0];
        state.mergeTargetId = target?.id ?? '';
        render();
        return;
      } else if (action === 'open-citation') {
        const data = await client(`desk/articles/${encodeURIComponent(target.dataset.article)}/versions/${encodeURIComponent(target.dataset.version)}`);
        state.article = { article: data.article, fixed: true };
        state.tab = 'knowledge';
        render();
        return;
      } else if (action === 'open-published') {
        const data = await client('articles/' + encodeURIComponent(target.dataset.article));
        state.article = { article: data.article, fixed: false };
        state.tab = 'knowledge';
        render();
        return;
      } else if (action === 'draft-from-article') {
        const article = state.article.article;
        const result = await client('desk/article-drafts', {
          method: 'POST', payload: {
            articleId: article.id, title: article.title, category: article.category,
            body: article.body, visibility: article.visibility, department: article.department ?? '',
          },
        });
        state.tab = 'drafts';
        await loadDrafts();
        await openDraft(result.draft.id);
        state.message = result.reused ? '既存の下書きを開きました。' : '記事の下書きを作成しました。';
      } else if (action === 'merge-confirm') {
        const preview = state.mergePreview;
        const result = await client(`tickets/${encodeURIComponent(preview.source.id)}/merge`, {
          method: 'POST', payload: {
            targetId: preview.target.id,
            sourceVersion: preview.source.version,
            targetVersion: preview.target.version,
            reason: '重複チケットの統合',
          },
        });
        state.mergePreview = null;
        await loadTicket(result.target.ticket.id);
        await loadTickets();
        state.message = `統合しました。旧番号 ${esc(number(preview.source))} から追跡できます。`;
      }
      render();
    } catch (error) {
      setError(error);
      if (state.ticket) {
        try { await loadTicket(state.ticket.id); } catch { /* keep the error visible */ }
      }
      render();
    }
  }

  async function submitForm(form) {
    clearNotice();
    const values = Object.fromEntries(new FormData(form).entries());
    try {
      if (form.dataset.deskForm === 'ticket-filter') {
        state.filters = {
          q: String(values.q ?? ''), status: String(values.status ?? ''),
          label: String(values.label ?? ''), queue: String(values.queue ?? 'all'),
          groupId: String(values.groupId ?? ''),
        };
        if (['group','unassigned'].includes(state.filters.queue) && !state.filters.groupId) {
          throw new Error('担当グループのキューにはグループを選択してください。');
        }
        await loadTickets();
      } else if (form.dataset.deskForm === 'create-ticket') {
        const result = await client('tickets', {
          method: 'POST', payload: {
            title: values.title, description: values.description, category: values.category,
            kind: values.kind, impact: Number(values.impact), urgency: Number(values.urgency),
          },
        });
        clearTicketDraft();
        state.newTicketOpen = false;
        resetSuggestions();
        state.filters = { q: '', status: '', label: '', queue: 'all', groupId: '' };
        await loadTickets();
        await loadTicket(result.targetId);
        state.message = 'チケットを起票しました。';
      } else if (form.dataset.deskForm === 'reply') {
        const [articleId, articleVersion] = String(values.citation ?? '').split(':');
        const payload = { body: values.body, visibility: values.visibility ?? 'public' };
        if (articleId) { payload.articleId = articleId; payload.articleVersion = Number(articleVersion); }
        const result = await client(`tickets/${encodeURIComponent(state.ticket.id)}/replies`, { method: 'POST', payload });
        state.ticket = result.ticket;
        state.replies = result.replies ?? [];
        state.replyCitation = null;
        await loadTickets();
        state.message = '返信しました。';
      } else if (form.dataset.deskForm === 'labels') {
        const labelIds = new FormData(form).getAll('labelIds').map(String);
        const name = String(values.labelName ?? '').trim();
        const payload = {
          version: state.ticket.version,
          labelIds,
          newLabels: name ? [{ name, color: values.labelColor }] : [],
        };
        const result = await client(`tickets/${encodeURIComponent(state.ticket.id)}/labels`, { method: 'PATCH', payload });
        state.ticket.labels = result.labels;
        state.labelEditor = false;
        await loadLabels();
        await loadTickets();
        state.message = 'ラベルを保存しました。';
      } else if (form.dataset.deskForm === 'merge-target') {
        const preview = await client(`tickets/${encodeURIComponent(state.ticket.id)}/merge?` + new URLSearchParams({ targetId: values.targetId }));
        state.mergePreview = preview;
      } else if (form.dataset.deskForm === 'article-search') {
        state.articleQuery = String(values.q ?? '');
        await loadArticles(state.articleQuery);
      } else if (form.dataset.deskForm === 'draft-new') {
        const result = await client('desk/article-drafts', {
          method: 'POST', payload: {
            title: values.title, category: values.category, body: values.body,
            visibility: values.visibility, department: values.department ?? '',
          },
        });
        state.draftNew = false;
        await loadDrafts();
        await openDraft(result.draft.id);
        state.message = '下書きを保存しました。';
      } else if (form.dataset.deskForm === 'draft-save') {
        const result = await client('desk/article-drafts/' + encodeURIComponent(state.draft.id), {
          method: 'PATCH', payload: {
            version: state.draft.version, title: values.title, category: values.category,
            body: values.body, visibility: values.visibility, department: values.department ?? '',
          },
        });
        state.draft = result.draft;
        await loadDrafts();
        state.message = '下書きを保存しました。';
      } else if (form.dataset.deskForm === 'draft-submit') {
        const result = await client(`desk/article-drafts/${encodeURIComponent(state.draft.id)}/submit`, {
          method: 'POST', payload: {
            version: state.draft.version, reviewerId: values.reviewerId, note: values.note ?? '',
          },
        });
        state.draft = result.draft;
        await loadDrafts();
        state.message = 'レビューを依頼しました。';
      } else if (form.dataset.deskForm === 'review-decision') {
        const result = await client(`desk/article-drafts/${encodeURIComponent(state.draft.id)}/review`, {
          method: 'POST', payload: {
            version: state.draft.version, decision: values.decision, note: values.note ?? '',
            visibility: values.visibility, department: values.department ?? '',
          },
        });
        state.draft = result.draft;
        if (result.article) {
          state.message = `記事 v${result.article.version} を公開しました。`;
          state.draft = null;
          state.tab = 'knowledge';
          const article = await client('articles/' + encodeURIComponent(result.article.id)).catch(() => null);
          state.article = article ? { article: article.article, fixed: false } : null;
          await loadArticles();
        } else {
          await loadReviews();
        }
      }
      render();
    } catch (error) {
      setError(error);
      render();
    }
  }

  function suggestionList() {
    if (!state.suggestions.length) return '';
    return `<h3>関連するナレッジ</h3><ul class="article-links">${state.suggestions.map((article) => `<li>
      <button type="button" class="linkbtn" data-desk-suggestion="${esc(article.id)}">${esc(article.title)}
        <small>${esc(article.category)}</small></button></li>`).join('')}</ul>`;
  }

  function paintSuggestions() {
    const box = panel.querySelector('.suggestions');
    if (box) box.innerHTML = suggestionList();
  }

  function ensureSuggestionController() {
    if (!suggestionController) {
      suggestionController = createArticleSuggestionController({
        load: async (term, signal) => {
          const data = await client(
            'articles?' + new URLSearchParams({ mode: 'suggest', q: term, limit: '3' }),
            { signal },
          );
          return (data.articles ?? []).slice(0, 3);
        },
        render: (articles) => {
          state.suggestions = articles;
          paintSuggestions();
        },
        clear: () => {
          state.suggestions = [];
          paintSuggestions();
        },
      });
    }
    return suggestionController;
  }

  function scheduleSuggestions() {
    ensureSuggestionController().update(
      deskSuggestionTerm(state.newTicket.title, state.newTicket.description),
    );
  }

  function resetSuggestions() {
    suggestionController?.destroy();
    suggestionController = null;
    state.suggestions = [];
    paintSuggestions();
  }

  root.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-desk-tab]');
    if (tab) { switchTab(tab.dataset.deskTab); return; }
    const ticketLink = event.target.closest('[data-desk-ticket]');
    if (ticketLink) {
      event.preventDefault();
      loadTicket(ticketLink.dataset.deskTicket).then(() => { state.tab = 'tickets'; render(); }).catch((error) => { setError(error); render(); });
      return;
    }
    const suggestion = event.target.closest('[data-desk-suggestion]');
    if (suggestion) {
      client('articles/' + encodeURIComponent(suggestion.dataset.deskSuggestion)).then((data) => {
        state.suggestion = data.article; render();
      }).catch((error) => { setError(error); render(); });
      return;
    }
    const articleLink = event.target.closest('[data-desk-article]');
    if (articleLink) {
      client('articles/' + encodeURIComponent(articleLink.dataset.deskArticle)).then((data) => {
        state.article = { article: data.article, fixed: false }; render();
      }).catch((error) => { setError(error); render(); });
      return;
    }
    const draftLink = event.target.closest('[data-desk-draft]');
    if (draftLink) {
      openDraft(draftLink.dataset.deskDraft).then(() => render()).catch((error) => { setError(error); render(); });
      return;
    }
    const action = event.target.closest('[data-desk-action]');
    if (action) handleAction(action.dataset.deskAction, action);
  }, { signal: controller.signal });

  panel.addEventListener('submit', (event) => {
    const form = event.target.closest('form[data-desk-form]');
    if (!form) return;
    event.preventDefault();
    submitForm(form);
  }, { signal: controller.signal });

  panel.addEventListener('input', (event) => {
    if (event.target.matches('[data-label-search]')) {
      const term = event.target.value.trim().toLocaleLowerCase();
      panel.querySelectorAll('[data-label-row]').forEach((row) => {
        row.hidden = term !== '' && !row.dataset.labelName.includes(term);
      });
      return;
    }
    if (!state.newTicketOpen || isComposingInput(event)) return;
    if (!['title','description','category','kind','impact','urgency'].includes(event.target.name)) return;
    state.newTicket[event.target.name] = event.target.value;
    saveTicketDraft();
    if (['title','description'].includes(event.target.name)) scheduleSuggestions();
  }, { signal: controller.signal });

  panel.addEventListener('compositionend', (event) => {
    if (!state.newTicketOpen) return;
    if (!['title','description'].includes(event.target.name)) return;
    state.newTicket[event.target.name] = event.target.value;
    saveTicketDraft();
    scheduleSuggestions();
  }, { signal: controller.signal });

  panel.addEventListener('change', (event) => {
    if (!state.newTicketOpen) return;
    if (!['title','description','category','kind','impact','urgency'].includes(event.target.name)) return;
    state.newTicket[event.target.name] = event.target.value;
    saveTicketDraft();
  }, { signal: controller.signal });

  init();

  return {
    state,
    refresh: async () => {
      try {
        await loadTickets();
        if (state.ticket) await loadTicket(state.ticket.id);
      } catch (error) { setError(error); }
      render();
    },
    destroy: () => {
      resetSuggestions();
      controller.abort();
      root.innerHTML = '';
    },
  };
}

export const deskUiRoutes = Object.freeze([
  'GET /api/v1/desk/queues',
  'GET/POST /api/v1/desk/labels',
  'GET/PATCH /api/v1/tickets/:id/labels',
  'POST /api/v1/tickets/:id/accept',
  'POST /api/v1/tickets/:id/resolution',
  'GET/POST /api/v1/tickets/:id/merge',
  'GET/POST /api/v1/desk/article-drafts',
  'GET/PATCH /api/v1/desk/article-drafts/:id',
  'POST /api/v1/desk/article-drafts/:id/submit',
  'POST /api/v1/desk/article-drafts/:id/review',
  'GET /api/v1/desk/article-reviews',
  'GET /api/v1/desk/reviewers',
  'POST /api/v1/tickets/:id/article-draft',
  'GET /api/v1/desk/articles/:id/versions/:version',
]);
