/**
 * Work inbox screen (body ES module).
 *
 * The module follows the shared shell contract: app.js supplies the route,
 * core.js owns the persistent left navigation / right detail pane and the
 * responsive 375px reading mode. This file only renders the list and detail
 * from GET /api/v1/inbox and records a receipt with POST /api/v1/inbox/read.
 * core.js is imported lazily so the module can be inspected without a DOM.
 */
import { escape as e, icon, t, time } from '../ui.js';
import { empty, header, pager } from '../views/common.js';

const workLabel = {
  policy_review:'規程の見直し', policy_deadline:'規程の期限管理',
  own_request: '自分の申請',
  approval: '指名承認',
  assigned_work: '担当作業',
  group_work: '担当グループの作業',
  change_approval: '変更の承認',
  change_schedule: '変更予定',
  change_work: '変更作業',
  change_review: '変更の事後レビュー',
  change_draft: '変更計画の下書き',
  change_plan: '変更予定',
};

const stateLabel = {
  policy_expired:'規程の期限切れ', policy_requested:'見直し依頼', policy_due:'見直し時期',
  policy_revise:'改訂提案', policy_retire:'廃止提案',
  manager: '上長承認待ち',
  owner: '責任者承認待ち',
  returned: '差し戻し',
  open: '未対応',
  pending: '保留',
  draft: '計画中',
  review: '承認待ち',
  approved: '承認済み',
  scheduled: '日程確定',
  in_progress: '実施中',
  completed: '実施済み',
  failed: '実施失敗',
  rolled_back: '切戻し済み',
  reviewed: 'レビュー済み',
  cancelled: '取消',
};

const attention = /待ち|差し戻し|失敗|期限超過/;
let currentItems = [];

async function core() {
  return import('../core.js');
}

function queryFor(filter, q, page) {
  const params = new URLSearchParams();
  if (filter && filter !== 'all') params.set('filter', filter);
  if (q) params.set('q', q);
  if (page) params.set('page', page);
  return params.size ? '?' + params : '';
}

function countsMarkup(counts) {
  return `<div class="metrics" aria-label="${e(t('受信箱の件数'))}">
    <div class="metric card"><div class="metric-icon blue">${icon('inbox')}</div><div><span>${e(t('対象'))}</span><strong>${e(counts.total)}</strong></div></div>
    <div class="metric card"><div class="metric-icon violet">${icon('inbox')}</div><div><span>${e(t('新着'))}</span><strong>${e(counts.unread)}</strong></div></div>
    <div class="metric card"><div class="metric-icon amber">${icon('arrow')}</div><div><span>${e(t('対応待ち'))}</span><strong>${e(counts.action)}</strong></div></div>
    <div class="metric card"><div class="metric-icon ${counts.overdue ? 'amber' : 'mint'}">${icon('clock')}</div><div><span>${e(t('期限'))}</span><strong>${e(counts.due)}</strong>${counts.overdue ? `<small>${e(t('超過'))} ${e(counts.overdue)}</small>` : ''}</div></div>
  </div>`;
}

function deadline(item) {
  if (!item.dueAt) return '';
  return ` · <span class="${item.overdue ? 'urgent' : 'muted'}">${e(t(item.overdue ? '期限超過' : '期限'))} ${time(item.dueAt)}</span>`;
}

function row(item, selected) {
  const label = stateLabel[item.state] ?? item.state;
  const work = workLabel[item.work] ?? item.work;
  return `<div class="inbox-row${selected ? ' active' : ''}">
    <button type="button" class="row operation-row${selected ? ' active' : ''}" data-open="${e(item.id)}" data-row-id="${e(item.id)}" aria-controls="item-detail" aria-expanded="${selected}">
      <span class="${item.unread ? 'urgent' : 'normal'}" aria-hidden="true">${item.unread ? '●' : '◇'}</span>
      <span class="operation-info"><strong>${e(item.title)}</strong>
        <span class="operation-state${attention.test(label) || item.overdue ? ' needs-attention' : ''}">${e(t(label))}</span>
        <small><span class="mono">${e(item.number)}</span> · ${e(t(work))} · ${e(t(item.unread ? '新着' : '既読'))}${deadline(item)}</small>
      </span>
    </button>
    <a class="button secondary small inbox-open-link" href="${e(item.link)}">${e(t('開く'))}</a>
  </div>`;
}

export function inboxPage(data, filter, q, selectedId = '') {
  const tabs = [['all', 'すべて'], ['unread', '新着'], ['action', '対応待ち'], ['due', '期限あり']];
  const items = data.items ?? [];
  return header('受信箱', '自分の申請、指名承認、担当作業、変更予定を、権限のある対象だけから表示します。',
    `<a class="button secondary" href="#tickets">${e(t('チケット一覧'))}</a>`) +
    countsMarkup(data.counts ?? { total: 0, unread: 0, action: 0, due: 0, overdue: 0 }) +
    `<nav class="tabs" aria-label="${e(t('受信箱の表示'))}">${tabs.map(([value, label]) =>
      `<a href="#inbox${queryFor(value, q)}" ${filter === value ? 'aria-current="page"' : ''}>${e(t(label))}</a>`).join('')}</nav>
    <form id="filters" class="filters">
      <label>${e(t('検索'))}<span class="search-field">${icon('search')}<input name="q" type="search" maxlength="80" value="${e(q)}" placeholder="${e(t('件名・番号で検索'))}" aria-label="${e(t('件名・番号で検索'))}"></span></label>
      <input type="hidden" name="filter" value="${e(filter)}">
      <button class="button secondary" type="submit">${e(t('絞り込む'))}</button>
    </form>
    <p class="muted">${e(t('該当件数'))} ${e(data.matched ?? items.length)}</p>
    <section class="card padded list approval-list">
      ${items.length ? items.map((item) => row(item, item.id === selectedId)).join('') : empty(t('現在の受信箱に該当する業務はありません。'))}
    </section>
    ${pager(data, n => '#inbox'+queryFor(filter,q,n))}`;
}

function section(title, body) {
  return `<section class="section"><h3>${e(t(title))}</h3>${body}</section>`;
}

function props(item) {
  const owner = item.owner ? `<dt>${e(t('実施担当'))}</dt><dd>${e(item.owner.name)}</dd>` : '';
  const approver = item.approver ? `<dt>${e(t('承認者'))}</dt><dd>${e(item.approver.name)}</dd>` : '';
  const delegated = item.delegatedFrom ? `<dt>${e(t('代理元'))}</dt><dd>${e(item.delegatedFrom.name)}</dd>` : '';
  const step = item.stepTitle ? `<dt>${e(t('承認段階'))}</dt><dd>${e(item.stepTitle)}</dd>` : '';
  const reviewer = item.reviewer ? `<dt>${e(t('事後レビュー'))}</dt><dd>${e(item.reviewer.name)}</dd>` : '';
  const assignee = item.assignee ? `<dt>${e(t('担当者'))}</dt><dd>${e(item.assignee.name)}</dd>` : '';
  const group = item.group ? `<dt>${e(t('担当グループ'))}</dt><dd>${e(item.group.name)}</dd>` : '';
  const requester = item.requester ? `<dt>${e(t('依頼者'))}</dt><dd>${e(item.requester.name)}</dd>` : '';
  const ticket = item.ticket
    ? `<dt>${e(t('起点チケット'))}</dt><dd><a href="#ticket/${e(item.ticket.id)}">${e((item.ticket.kind === 'request' ? 'REQ-' : 'INC-') + String(item.ticket.number).padStart(4, '0'))} ${e(item.ticket.title)}</a></dd>`
    : '';
  return `<dl class="props">${requester}${owner}${approver}${delegated}${step}${reviewer}${assignee}${group}${ticket}</dl>`;
}

export function inboxPanel(item) {
  const label = stateLabel[item.state] ?? item.state;
  const work = workLabel[item.work] ?? item.work;
  return `<p class="detail-meta"><span class="badge ${e(item.state)}"><i></i>${e(t(label))}</span>
      <span>${e(t(work))}</span><span>${e(t(item.unread ? '新着' : '既読'))}</span>
      ${item.dueAt ? `<span class="${item.overdue ? 'urgent' : ''}">${e(t(item.overdue ? '期限超過' : '期限'))} ${time(item.dueAt)}</span>` : ''}</p>
    ${props(item)}
    ${section('この業務について', `<p>${e(t('対象の権限と現在の所属は、詳細を開くたびに本体APIで再確認されます。'))}</p>
      <p><a class="button secondary" href="${e(item.link)}">${e(t('対象を開く'))}</a>
      ${item.unread ? `<button class="button primary" type="button" data-action="inbox-read" data-id="${e(item.id)}">${e(t('既読にする'))}</button>` : ''}</p>`)}`;
}

function notFoundHtml() {
  return `<div class="card padded"><h1>${e(t('受信箱の対象を表示できません'))}</h1>
    <p>${e(t('対象が更新されたか、現在の権限では表示できません。'))}</p><a href="#inbox">${e(t('受信箱に戻る'))}</a></div>`;
}

export async function render() {
  const { api, showDetail, showDetailError, state } = await core();
  const { params, signal } = state;
  const filter = params.get('filter') ?? 'all';
  const q = params.get('q') ?? '';
  let data;
  try {
    data = await api('inbox' + queryFor(filter, q, params.get('page')), { signal });
  } catch (error) {
    if (signal.aborted) return null;
    if (error.status === 401) throw error;
    return notFoundHtml();
  }
  if (signal.aborted) return null;
  currentItems = data.items ?? [];
  const id = params.get('id');
  if (id) {
    const item = currentItems.find((entry) => entry.id === id || entry.targetId === id);
    if (!item) {
      showDetailError({ label:'受信箱', id, title:t('受信箱'), error:Object.assign(new Error(t('対象を表示できません。')), { status: 404 }) });
    } else {
      showDetail({ label:'受信箱', id: item.number, title: item.title, body: inboxPanel(item) });
    }
  }
  return inboxPage(data, filter, q, id ?? '');
}

export async function action(name, button) {
  if (name !== 'inbox-read') return false;
  const item = currentItems.find((entry) => entry.id === button.dataset.id);
  if (!item) return true;
  const { api, closeDetail, notify, state, update } = await core();
  const { signal } = state;
  button.disabled = true;
  try {
    await api('inbox/read', {
      method: 'POST',
      payload: { targetType: item.type, targetId: item.targetId, targetVersion: item.version },
    });
    if (signal.aborted) return;
    // Reading removes a row from the unread filter and may move it off this page.
    if (state.params.get('filter') === 'unread' || document.querySelector('#main .ticket-pagination')) closeDetail(false);
    await update(t('既読にしました。'));
  } catch (error) {
    button.disabled = false;
    if (error.status === 401) throw error;
    notify(error.message);
  }
  return true;
}

export function submitForm() {
  return false;
}

export function change() {
  return false;
}

export const inboxUiRoutes = Object.freeze(['#inbox', '#inbox?filter=', '#inbox?id=']);
