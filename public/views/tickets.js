import { badge, categories, escape as e, icon, kinds, levels, locale, number, options, statuses, t, time, transitions } from '../ui.js';
import { empty, errorSlot } from './common.js';
import { dueLabel } from './due.js';
import { isMerged, labelChips, mergeTarget, ticketRow, ticketTable } from './lists.js';

export { labelChips, ticketRow, ticketTable };

const field = (label, inner) => `<label>${e(t(label))}${inner}</label>`;
const select = (name, entries, value, placeholder) => `<select name="${name}">${options(entries, value, placeholder ? t(placeholder) : undefined)}</select>`;

let draftUser = null;

export function setDraftUser(user) {
  draftUser = user ? { id: user.id, name: user.name } : null;
}

function draftKey() {
  return draftUser ? `surf.desk.ticket.${draftUser.id}` : '';
}

export function readTicketDraft() {
  const key = draftKey();
  if (!key) return {};
  try {
    const stored = localStorage.getItem(key);
    const value = stored ? JSON.parse(stored) : null;
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function saveTicketDraft(form) {
  const key = draftKey();
  if (!key || form?.id !== 'create-ticket') return;
  const value = {};
  for (const name of ['kind', 'title', 'description', 'category', 'impact', 'urgency']) {
    const input = form.elements.namedItem(name);
    if (input) value[name] = input.value;
  }
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* tab-only */ }
}

export function clearTicketDraft() {
  const key = draftKey();
  if (!key) return;
  try { localStorage.removeItem(key); } catch { /* tab-only */ }
}

export function hasTicketDraft() {
  const draft = readTicketDraft();
  return Boolean(draft.title || draft.description);
}

// Saved views. Each one is a fixed list query; its tab count comes from
// GET /tickets/views, which applies the same rule as the list it opens.
const staffViews = [
  ['mine', '自分の担当', { queue: 'mine', due: 'any' }],
  ['unassigned', '未割当', { queue: 'unassigned', due: 'any' }],
  ['group', '担当グループ', { queue: 'group', due: 'any' }],
  ['overdue', '期限超過', { due: 'any', dueState: 'overdue' }],
  ['all', 'すべて', {}],
];
const requesterViews = [
  ['mine', '自分の申請', { queue: 'mine' }],
  ['all', 'すべて', {}],
];
const viewKeys = ['queue', 'due', 'dueState', 'dueWithin'];
const groupViews = new Set(['unassigned', 'group']);
const dueTargetNames = { first_response: '応答期限', resolution: '解決期限', any: '最も近い期限' };
const dueStateNames = { running: '期限内', due_soon: '期限間近', overdue: '期限超過', paused: '保留中' };
const priorityNames = { 1: 'P1', 2: 'P2', 3: 'P3', 4: 'P4' };

function viewList(role) {
  return role === 'requester' ? requesterViews : staffViews;
}

function queueNames(staff) {
  return staff
    ? { all: 'すべて', mine: '自分の担当', group: '担当グループ', unassigned: '未割当' }
    : { all: 'すべて', mine: '自分の申請' };
}

// The view whose query keys the URL has exactly; '' when the conditions were
// changed by hand. Other filters (status, priority, labels) stay as chips.
export function activeTicketView(params, role) {
  const current = Object.fromEntries(viewKeys.map((key) => [key, params.get(key) ?? '']));
  if (current.queue === 'all') current.queue = '';
  const found = viewList(role).find(([, , query]) => viewKeys.every((key) => (query[key] ?? '') === current[key]));
  return found ? found[0] : '';
}

function viewHref(key, context) {
  const entry = viewList(context.role).find(([name]) => name === key);
  const query = new URLSearchParams(entry ? entry[2] : {});
  if (groupViews.has(key) && context.groupId) query.set('groupId', context.groupId);
  return '#tickets' + (query.size ? '?' + query : '');
}

export function ticketViews(params, context = {}) {
  const active = activeTicketView(params, context.role);
  const hasGroups = (context.groups ?? []).length > 0;
  const groupName = (context.groups ?? []).find((group) => group.id === context.groupId)?.name ?? '';
  const tabs = viewList(context.role)
    .filter(([key]) => hasGroups || !groupViews.has(key))
    .map(([key, label]) => {
      const title = groupViews.has(key) && groupName ? ` title="${e(groupName)}"` : '';
      return `<a href="${e(viewHref(key, context))}" data-ticket-view="${key}"${title}${key === active ? ' aria-current="page"' : ''}>${e(t(label))}<span class="view-count" data-view-count="${key}"></span></a>`;
    });
  return `<nav class="ticket-views" aria-label="${e(t('保存済みビュー'))}">${tabs.join('')}</nav>`;
}

function chipValue(key, value, context) {
  const staff = context.role !== 'requester';
  const labels = context.labels ?? [];
  switch (key) {
    case 'queue': return queueNames(staff)[value] ?? value;
    case 'groupId': return (context.groups ?? []).find((group) => group.id === value)?.name ?? value;
    case 'status': return statuses[value] ?? value;
    case 'category': return categories[value] ?? value;
    case 'kind': return kinds[value] ?? value;
    case 'priority': return value.split(',').map((entry) => priorityNames[entry] ?? entry).join(', ');
    case 'due': return dueTargetNames[value] ?? value;
    case 'dueState': return value.split(',').map((entry) => t(dueStateNames[entry] ?? entry)).join(', ');
    case 'dueWithin': return `${value}${t('分以内')}`;
    case 'label':
      if (value === 'none') return 'ラベルなし';
      if (value === 'any') return 'ラベルあり';
      return labels.find((label) => label.id === value)?.name ?? value;
    default: return value;
  }
}

const chipFields = [
  ['queue', 'キュー'], ['groupId', '担当グループ'], ['status', 'ステータス'], ['category', 'カテゴリ'],
  ['kind', '受付種別'], ['priority', '優先度'], ['due', '期限'], ['dueState', '期限の状態'],
  ['dueWithin', '期限まで'], ['label', 'ラベル'],
];

// One removable chip per condition the current view does not already imply.
export function ticketConditions(params, context = {}) {
  const active = activeTicketView(params, context.role);
  const implied = new Set(active ? viewKeys : []);
  if (groupViews.has(active)) implied.add('groupId');
  const chips = [];
  for (const [key, label] of chipFields) {
    const value = params.get(key);
    if (!value || implied.has(key) || (key === 'queue' && value === 'all')) continue;
    const next = new URLSearchParams(params);
    for (const drop of [key, 'id', 'cursor']) next.delete(drop);
    const text = `${t(label)}: ${t(chipValue(key, value, context))}`;
    chips.push(`<a class="condition-chip" href="${e('#tickets' + (next.size ? '?' + next : ''))}" aria-label="${e(t('条件を外す'))}: ${e(text)}">${e(text)}${icon('close')}</a>`);
  }
  return chips;
}

export function ticketFilters(params, context = {}) {
  const staff = context.role !== 'requester';
  const groups = context.groups ?? [];
  const labels = context.labels ?? [];
  const groupNames = Object.fromEntries(groups.map((group) => [group.id, group.name]));
  const chips = ticketConditions(params, context);
  const active = activeTicketView(params, context.role);
  const reset = new URLSearchParams((active ? viewHref(active, context) : '#tickets').split('?')[1] ?? '');
  if (params.get('q')) reset.set('q', params.get('q'));
  const count = chips.length ? ` <span class="view-count">${chips.length}</span>` : '';
  return `<form id="filters" class="filters ticket-filters">
    ${field('検索', `<span class="search-field">${icon('search')}<input name="q" type="search" maxlength="80" value="${e(params.get('q'))}" placeholder="${e(t('件名またはチケット番号'))}" aria-label="${e(t('件名またはチケット番号'))}"></span>`)}
    <button class="button secondary" type="submit">${e(t('絞り込む'))}</button>
    <button class="button secondary condition-toggle" type="button" popovertarget="ticket-conditions" aria-haspopup="dialog">${icon('filter')}${e(t('条件'))}${count}</button>
    <div id="ticket-conditions" class="condition-pop" popover role="dialog" aria-label="${e(t('条件'))}">
      <div class="condition-grid">
        ${field('キュー', select('queue', queueNames(staff), context.queue ?? 'all'))}
        ${staff ? field('担当グループ', select('groupId', groupNames, context.groupId ?? '', 'すべてのグループ')) : ''}
        ${field('ステータス', select('status', statuses, params.get('status'), 'すべて'))}
        ${field('カテゴリ', select('category', categories, params.get('category'), 'すべて'))}
        ${field('受付種別', select('kind', kinds, params.get('kind'), 'すべて'))}
        ${field('優先度', select('priority', priorityNames, params.get('priority'), 'すべて'))}
        ${staff ? field('期限', select('due', dueTargetNames, params.get('due'), '指定なし')) : ''}
        ${staff ? field('期限の状態', select('dueState', dueStateNames, params.get('dueState'), 'すべて（未完了）')) : ''}
        ${staff ? field('ラベル', `<select name="label">
          <option value="">${e(t('すべて'))}</option>
          <option value="none" ${params.get('label') === 'none' ? 'selected' : ''}>${e(t('ラベルなし'))}</option>
          <option value="any" ${params.get('label') === 'any' ? 'selected' : ''}>${e(t('ラベルあり'))}</option>
          ${labels.map((label) => `<option value="${e(label.id)}" ${params.get('label') === label.id ? 'selected' : ''}>${e(label.name)}</option>`).join('')}
        </select>`) : ''}
      </div>
      <div class="condition-actions">
        <button class="button secondary" type="button" popovertarget="ticket-conditions" popovertargetaction="hide">${e(t('閉じる'))}</button>
        <button class="button primary" type="submit">${e(t('適用'))}</button>
      </div>
    </div>
  </form>${chips.length ? `<div class="condition-chips">${chips.join('')}<a class="condition-reset" href="${e('#tickets' + (reset.size ? '?' + reset : ''))}">${e(t('条件をすべて解除'))}</a></div>` : ''}`;
}

function effort(impact = 1, urgency = 1) {
  return `<div class="form-grid">${field('影響度', select('impact', levels, impact))}${field('緊急度', select('urgency', levels, urgency))}</div>`;
}

export function newTicketForm() {
  const draft = readTicketDraft();
  const impact = ['1', '2', '3'].includes(String(draft.impact)) ? String(draft.impact) : '2';
  const urgency = ['1', '2', '3'].includes(String(draft.urgency)) ? String(draft.urgency) : '2';
  return `<form id="create-ticket" class="form-stack">
    ${field('受付種別', select('kind', kinds, draft.kind ?? 'incident'))}
    ${field('件名', `<input name="title" required maxlength="140" value="${e(draft.title)}" placeholder="${e(t('例：社内 VPN に接続できない'))}">`)}
    ${field('詳細', `<textarea name="description" rows="5" required maxlength="8000" placeholder="${e(t('発生時刻、影響範囲、試したことを入力してください'))}">${e(draft.description)}</textarea>`)}
    <div id="suggestions" class="suggestions" aria-live="polite" hidden></div>
    ${field('カテゴリ', select('category', categories, draft.category ?? 'other'))}${effort(impact, urgency)}
    ${errorSlot}<div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button>
    <button class="button primary" type="submit">${e(t('チケットを送信'))}</button></div>
  </form>`;
}

function citationLink(reply) {
  if (!reply.citation) return '';
  if (!reply.citation.visible) return `<p class="muted">${e(t('引用された記事版は現在の権限では閲覧できません。'))}</p>`;
  return `<p><a class="ticket-label" href="#knowledge?id=${e(reply.citation.articleId)}&version=${e(reply.citation.version)}">
    ${icon('book')} ${e(t('引用'))}: ${e(reply.citation.title)} v${e(reply.citation.version)}</a></p>`;
}

export function citationOptions(articles = [], selected = null) {
  const entries = articles.map((article) => ({
    value: `${article.id}:${article.version}`,
    label: `${article.title} v${article.version}`,
  }));
  if (selected?.articleId && selected?.version) {
    const value = `${selected.articleId}:${selected.version}`;
    if (!entries.some((entry) => entry.value === value)) {
      entries.unshift({ value, label: `${selected.title ?? t('選択した記事')} v${selected.version}` });
    }
  }
  const current = selected?.articleId ? `${selected.articleId}:${selected.version}` : '';
  return `<option value="">${e(t('引用しない'))}</option>${entries.map((entry) =>
    `<option value="${e(entry.value)}" ${entry.value === current ? 'selected' : ''}>${e(entry.label)}</option>`).join('')}`;
}

// Status changes a staff reply can carry. Only the ones that move the ticket
// from its current state are offered.
function nextStatusOptions(ticket) {
  const entries = { '': '状態を変えない' };
  if (ticket.status === 'pending') entries.open = '未対応に戻す';
  else entries.pending = '保留にする';
  entries.resolved = '解決にする';
  return entries;
}

function replyForm(ticket, context) {
  const staff = context.user?.role !== 'requester';
  const draft = context.draft ?? {};
  const memo = staff && draft.visibility === 'private';
  const canMove = staff && ticket.can_manage && !['resolved', 'closed'].includes(ticket.status);
  const requester = ticket.requester ? `${t('依頼者')}（${ticket.requester}）` : t('依頼者');
  return `<form id="reply" class="form-stack reply-form">
      ${staff ? `<fieldset class="reply-mode" aria-label="${e(t('投稿の種類'))}">
        <label><input type="radio" name="visibility" value="public" ${memo ? '' : 'checked'}>${e(t('公開返信'))}</label>
        <label><input type="radio" name="visibility" value="private" ${memo ? 'checked' : ''}>${icon('lock')}${e(t('内部メモ'))}</label>
      </fieldset>` : ''}
      <label>${e(t('返信内容'))}
        <textarea name="body" required maxlength="8000" rows="4" data-submit-shortcut>${e(draft.body ?? '')}</textarea></label>
      ${staff ? `<div class="reply-tools"><button type="button" class="button secondary" data-action="reply-template-open">${icon('reply')} ${e(t('定型返信'))}</button>
        <small class="muted">${e(t('本文の行頭で「/」を入力しても検索できます'))}</small>
        <input type="hidden" name="templateId" value="${e(draft.templateId ?? '')}"></div>` : ''}
      ${staff ? `<p class="reply-audience" data-audience="public">${e(t('表示先'))}: ${e(requester)}</p>
      <p class="reply-audience" data-audience="private">${icon('lock')}${e(t('担当者と管理者だけに表示'))}</p>` : ''}
      ${errorSlot}
      <div class="reply-actions">
        ${staff ? `<label>${e(t('記事版を引用'))}<select name="citation" data-ticket-citation>${citationOptions(context.articles, context.citation)}</select></label>` : ''}
        ${canMove ? `<label>${e(t('送信後の状態'))}${select('nextStatus', nextStatusOptions(ticket), draft.nextStatus ?? '')}</label>` : ''}
        <span class="reply-send"><small class="muted">${e(t('⌘/Ctrl + Enter で送信'))}</small><button class="button primary">${e(t('送信'))}</button></span>
      </div>
    </form>`;
}

// The reply template picker. Results are buttons; the search field filters
// by title and text. Names of templates appear only on staff screens.
export function replyTemplatePicker() {
  return `<form id="reply-template-search" class="form-stack" role="search">
      <label>${e(t('定型返信を検索'))}<input name="q" type="search" maxlength="80" autocomplete="off"></label>
    </form>
    <div class="list reply-template-results" data-template-results aria-live="polite"><p class="muted">${e(t('読み込み中…'))}</p></div>`;
}

function templateScope(template) {
  if (template.scope === 'personal') return t('個人');
  if (template.scope === 'global') return t('全体');
  return `${t('グループ')}: ${template.groupName ?? template.groupId}`;
}

export function replyTemplateResults(templates) {
  if (!templates.length) return empty(t('一致する定型返信はありません。'));
  return templates.map((template) => `<button type="button" class="row operation-row" data-action="reply-template-pick" data-id="${e(template.id)}">
      <span class="normal" aria-hidden="true">${icon('reply')}</span>
      <span class="operation-info"><strong>${e(template.title)}</strong>
        <span class="operation-state">${e(templateScope(template))}</span>
        <small>${e(String(template.body).split('\n')[0].slice(0, 80))}</small></span>
    </button>`).join('');
}

function ticketConversation(ticket, replies, truncated, context = {}) {
  const merged = isMerged(ticket);
  return `<section class="card padded" data-ticket-conversation>
    <div class="conversation-heading"><h2>${e(t('会話'))}</h2>
      <button type="button" class="button secondary" data-action="ticket-timeline-toggle" aria-pressed="false">${e(t('タイムライン表示'))}</button>
    </div>
    <div data-ticket-conversation-list>
      ${replies.length ? `<ol class="conversation">${[...replies].reverse().map((reply) => `<li class="${reply.visibility === 'private' ? 'note' : ''}">
        <div><strong>${e(reply.author)}</strong> ${reply.visibility === 'private' ? `<span class="note-label">${icon('lock')} ${e(t('内部メモ'))}</span>` : ''}
          <span class="muted">${time(reply.created_at)}</span></div><p class="body-text">${e(reply.body)}</p>${citationLink(reply)}
      </li>`).join('')}</ol>` : empty(t('返信はまだありません。'))}
      ${truncated ? `<p class="muted">${e(t('最新の100件の会話を表示しています。'))}</p>` : ''}
    </div>
    <div data-ticket-conversation-timeline hidden></div>
    ${ticket.status === 'closed' || merged ? `<p class="muted">${e(t(merged ? '統合済みのチケットには返信できません。' : 'クローズ済みのチケットです。'))}</p>` : replyForm(ticket, context)}
  </section>`;
}

// One deadline in the action row, in the same words as the list column.
function deadlineItem(label, target, sla) {
  if (!target?.dueAt) return '';
  const soon = !target.completedAt && !sla.paused && target.status === 'running' &&
    Number(target.remainingMinutes) <= Number(sla.alertLeadMinutes);
  const { state, text } = dueLabel({ ...target, paused: sla.paused, soon });
  const when = target.completedAt ? time(target.completedAt) : time(target.dueAt);
  return `<span class="deadline-item" data-due="${state}"><small>${e(t(label))}</small><strong>${e(text)}</strong><small>${when}</small></span>`;
}

export function ticketDeadlines(sla) {
  if (!sla?.firstResponse || !sla?.resolution) return '';
  return deadlineItem('初回応答', sla.firstResponse, sla) + deadlineItem('解決', sla.resolution, sla);
}

// The line under the heading: state, priority, who has it, the deadlines and
// the next step, so the common decisions need no scrolling.
function actionBar(ticket, user) {
  const merged = isMerged(ticket);
  const staff = user?.role !== 'requester';
  const mine = ticket.requester_id === user?.id;
  const terminal = ['resolved', 'closed'].includes(ticket.status);
  const assignee = ticket.assignee
    ? `<span class="actionbar-assignee">${icon('user')}${e(ticket.assignee)}</span>`
    : `<span class="actionbar-assignee muted">${icon('user')}${e(t('未割当'))}</span>`;
  const buttons = [
    ticket.can_accept && !merged ? `<button class="button primary" type="button" data-action="accept-ticket">${e(t('引き受ける'))}</button>` : '',
    ticket.can_manage && !merged && !terminal ? `<button class="button secondary" type="button" data-action="resolve-ticket">${e(t('解決にする'))}</button>` : '',
    staff && ticket.can_manage && !merged ? `<button class="button secondary" type="button" data-action="manage-ticket">${e(t('編集'))}</button>` : '',
    mine && ticket.status === 'resolved' && !merged ? `<button class="button primary" type="button" data-action="confirm-ticket">${e(t('解決を確認'))}</button>` : '',
    mine && terminal && !merged ? `<button class="button secondary" type="button" data-action="reopen-ticket">${e(t('再開する'))}</button>` : '',
  ].join('');
  return `<div class="ticket-actionbar">
    <div class="actionbar-state">${badge(ticket.status)}<span class="priority p${e(ticket.priority)}">P${e(ticket.priority)}</span>${assignee}</div>
    ${staff ? `<div class="actionbar-deadlines" data-ticket-deadlines aria-live="polite"></div>` : ''}
    ${buttons ? `<div class="actionbar-buttons">${buttons}</div>` : ''}
  </div>`;
}

function tools(ticket) {
  const merged = isMerged(ticket);
  const terminal = ['resolved', 'closed'].includes(ticket.status);
  const items = [
    ticket.can_manage && !merged && terminal ? `<button class="button secondary" type="button" data-action="article-draft-ticket">${e(t('記事の下書きを作成'))}</button>` : '',
    ticket.can_manage && !merged ? `<button class="button secondary" type="button" data-action="merge-ticket">${e(t('重複を統合'))}</button>` : '',
  ].join('');
  return items ? `<div class="tools">${items}</div>` : '';
}

function ticketInformation(ticket, user) {
  const staff = user?.role !== 'requester';
  const merged = isMerged(ticket);
  return `<aside class="card padded details"><h2>${e(t('チケット情報'))}</h2>
    <dl>${staff ? `<dt>${e(t('担当グループ'))}</dt><dd>${e(ticket.group_name)}</dd>` : ''}<dt>${e(t('担当者'))}</dt><dd>${e(ticket.assignee ?? t('未割り当て'))}${staff && ticket.assignee_absence ? `<small class="muted assignee-away">${e(t('不在'))} 〜${time(ticket.assignee_absence.until)} · ${e(t('代理担当'))}: ${e(ticket.assignee_absence.standIn)}</small>` : ''}</dd>
      <dt>${e(t('依頼者'))}</dt><dd>${e(ticket.requester)}</dd><dt>${e(t('優先度'))}</dt><dd>P${e(ticket.priority)}</dd>
      <dt>${e(t('ラベル'))}</dt><dd class="detail-labels">${labelChips(ticket.labels)}
        ${staff && !merged ? `<button type="button" class="linkbtn" data-action="edit-labels">${e(t('編集'))}</button>` : ''}</dd>
      ${ticket.tags ? `<dt>${e(t('タグ'))}</dt><dd>${e(ticket.tags)}</dd>` : ''}
      ${staff ? outageRow(ticket, merged) : ''}
      ${staff && ticket.schedule_id ? `<dt>${e(t('定期起票'))}</dt><dd><a href="#schedules?id=${e(ticket.schedule_id)}">${e(ticket.schedule_name)}</a></dd>` : ''}
      ${staff && ticket.survey ? `<dt>${e(t('満足度'))}</dt><dd><span class="survey-score${ticket.survey.rating <= 2 ? ' low' : ''}">${e(ticket.survey.rating)}</span> ${e(t(surveyRatings[ticket.survey.rating]))}${ticket.survey.comment ? `<small class="muted survey-comment">${e(ticket.survey.comment)}</small>` : ''}</dd>` : ''}</dl>
    ${tools(ticket)}
  </aside>`;
}

// Outage announcements (src/outages.ts). Staff see the linked outage in the
// information panel and can link one; the requester sees a published
// outage's state, workaround and public updates on their ticket.
const outageStates = { investigating: '調査中', identified: '原因特定', monitoring: '経過観察', resolved: '解決済み' };

function outageRow(ticket, merged) {
  const outage = ticket.outage;
  if (outage) {
    return `<dt>${e(t('障害'))}</dt><dd><a href="#outages?id=${e(outage.id)}">${e(outage.title)}</a> · ${e(t(outageStates[outage.status]))}</dd>`;
  }
  if (!ticket.can_manage || merged) return '';
  return `<dt>${e(t('障害'))}</dt><dd data-outage-slot><button type="button" class="linkbtn" data-action="outage-link-open" data-ticket="${e(ticket.id)}">${e(t('紐付ける'))}</button>
    · <a href="#outages?id=new&from=${e(ticket.id)}">${e(t('障害を登録'))}</a></dd>`;
}

function outageSection(ticket, user) {
  const outage = ticket.outage;
  if (!outage || user?.role !== 'requester') return '';
  return `<section class="card padded outage-notice"><h2>${e(t('障害のお知らせ'))}：${e(outage.title)}</h2>
    <p><span class="badge ${outage.status === 'resolved' ? 'resolved' : 'pending'}"><i></i>${e(t(outageStates[outage.status]))}</span></p>
    ${outage.workaround && outage.status !== 'resolved' ? `<p class="body-text"><strong>${e(t('回避策'))}</strong>：${e(outage.workaround)}</p>` : ''}
    ${outage.updates?.length ? `<ol class="plain-list outage-timeline">${outage.updates.map((update) =>
      `<li><small class="muted">${time(update.postedAt)} · ${e(t(outageStates[update.status]))}</small><p class="body-text">${e(update.body)}</p></li>`).join('')}</ol>` : ''}
  </section>`;
}

// Satisfaction survey (src/surveys.ts): the requester rates a resolved ticket
// once, within 14 days of the resolution; staff see the answer in the panel.
const surveyRatings = { 1: 'とても不満', 2: '不満', 3: 'ふつう', 4: '満足', 5: 'とても満足' };

function surveySection(ticket, user) {
  if (user?.role === 'requester' || ticket.requester_id === user?.id) {
    if (ticket.survey && ticket.requester_id === user?.id) {
      return `<section class="card padded survey-card"><h2>${e(t('対応の満足度'))}</h2>
        <p><span class="survey-score${ticket.survey.rating <= 2 ? ' low' : ''}">${e(ticket.survey.rating)}</span> ${e(t(surveyRatings[ticket.survey.rating]))} · ${e(t('ご回答ありがとうございました。'))}</p>
        ${ticket.survey.comment ? `<p class="body-text">${e(ticket.survey.comment)}</p>` : ''}</section>`;
    }
    if (!ticket.can_answer_survey) return '';
    const closes = new Date(Date.parse(ticket.resolved_at) + 14 * 86_400_000).toISOString();
    return `<section class="card padded survey-card"><h2>${e(t('対応の満足度を教えてください'))}</h2>
      <p class="muted">${e(t('今後の改善に使います。回答は1回だけで、担当者が読みます。'))} ${e(t('回答期限'))} ${time(closes)}</p>
      <form id="ticket-survey" class="form-stack">
        <fieldset class="survey-scale"><legend>${e(t('満足度'))}</legend>
          ${[5, 4, 3, 2, 1].map((rating) => `<label><input type="radio" name="rating" value="${rating}" required> <span class="survey-score${rating <= 2 ? ' low' : ''}">${rating}</span> ${e(t(surveyRatings[rating]))}</label>`).join('')}
        </fieldset>
        <label>${e(t('コメント（任意）'))}<textarea name="comment" maxlength="1000" rows="3"></textarea></label>
        <div class="form-actions"><button class="button primary" type="submit">${e(t('回答する'))}</button></div>
      </form></section>`;
  }
  return '';
}

function mergeNotice(ticket) {
  if (!isMerged(ticket)) return '';
  const target = mergeTarget(ticket);
  if (!target) return `<div class="impact-box">${e(t('このチケットは統合済みです。'))}</div>`;
  const details = target.number === null || target.number === undefined
    ? e(t('このチケットは統合済みです。'))
    : `${e(t('このチケットは'))} ${number(target.number, ticket.kind)} ${e(t('に統合されました。'))}`;
  const link = target.id
    ? ` <a href="#tickets?id=${e(target.id)}" data-open="${e(target.id)}">${e(t('統合先を開く'))}</a>`
    : '';
  return `<div class="impact-box">${details}${link}</div>`;
}

// Onboarding/offboarding tasks (src/fulfillment.ts). The requester sees each
// task's title, state and due date on the parent; staff also see the group,
// assignee and a link, and on a task its parent, check and what blocks it.
const taskChecks = { asset_recall: '資産の回収', account_disabled: 'アカウントの停止', license_recall: 'ライセンスの回収' };

function jstToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function taskDue(dueOn, status) {
  const late = (status === 'open' || status === 'pending') && dueOn < jstToday();
  return `<span class="task-due${late ? ' late' : ''}">${e(t('期日'))} ${e(dueOn)}${late ? ` · ${e(t('期日超過'))}` : ''}</span>`;
}

function fulfillmentSection(ticket, user) {
  const info = ticket.fulfillment;
  if (!info) return '';
  const staff = user?.role !== 'requester';
  const parts = [];
  if (info.tasks?.length) {
    const summary = info.summary ?? { total: info.tasks.length, open: 0 };
    parts.push(`<section class="card padded task-progress"><h2>${e(t('作業の進捗'))}
        <span class="muted">${e(t('完了'))} ${e(summary.total - summary.open)} / ${e(summary.total)}</span></h2>
      ${staff && info.block ? `<div class="impact-box">${e(t(info.block.message))}</div>` : ''}
      <ol class="task-list">${info.tasks.map((task) => `<li class="task-item">
        <span class="task-title">${staff && task.id
          ? `<a href="#tickets?id=${e(task.id)}" data-open="${e(task.id)}">${e(task.title)}</a>`
          : e(task.title)}</span>
        ${badge(task.status)} ${taskDue(task.due_on, task.status)}
        ${staff ? `<small class="muted">${e(task.group ?? '')}${task.assignee ? ` · ${e(task.assignee)}` : ` · ${e(t('未割り当て'))}`}${task.check && task.check !== 'none' ? ` · ${e(t(taskChecks[task.check]))}` : ''}</small>` : ''}
      </li>`).join('')}</ol></section>`);
  }
  if (staff && info.task) {
    const task = info.task;
    const subject = task.subject;
    const checkState = task.check === 'asset_recall' && subject
      ? `${e(t('割り当て中の資産'))} ${e(subject.held_assets)} ${e(t('件'))}`
      : task.check === 'account_disabled' && subject
        ? e(t(subject.active ? '利用者は有効' : '利用者は無効'))
        : task.check === 'license_recall' && subject
          ? `${e(t('割り当て中の席'))} ${e(subject.held_seats)} ${e(t('件'))} · <a href="#licenses${subject.active ? '' : '?view=reclaim'}">${e(t('ライセンス台帳'))}</a>`
          : '';
    parts.push(`<section class="card padded task-progress"><h2>${e(t('入社・退職の作業'))}</h2>
      ${info.block ? `<div class="impact-box">${e(t(info.block.message))}</div>` : ''}
      <dl class="props">
        ${task.parent ? `<dt>${e(t('作業チケット'))}</dt><dd><a href="#tickets?id=${e(task.parent.id)}" data-open="${e(task.parent.id)}">${number(task.parent.number, 'request')} ${e(task.parent.title)}</a></dd>` : ''}
        <dt>${e(t('期日'))}</dt><dd>${taskDue(task.due_on, ticket.status)}</dd>
        ${subject ? `<dt>${e(t('対象者'))}</dt><dd>${e(subject.name)}（${e(subject.email)}）</dd>` : ''}
        ${task.check && task.check !== 'none' ? `<dt>${e(t('完了の確認'))}</dt><dd>${e(t(taskChecks[task.check]))}${checkState ? ` · ${checkState}` : ''}</dd>` : ''}
        <dt>${e(t('テンプレート'))}</dt><dd>v${e(task.template_revision)}</dd>
      </dl></section>`);
  }
  return parts.join('');
}

function ticketFlow(ticket, replies, truncated, user, context = {}) {
  return `<div class="detail-grid"><div class="detail-flow">
      ${actionBar(ticket, user)}
      <section class="card padded"><div class="detail-meta"><span>${e(t(categories[ticket.category]))}</span>${user?.role === 'requester' ? '' : `<span>${e(ticket.group_name)}</span>`}</div>
        ${mergeNotice(ticket)}
        <p class="body-text">${e(ticket.description)}</p><p class="muted">${e(ticket.requester)} · ${time(ticket.created_at)}</p>
      </section>
      ${fulfillmentSection(ticket, user)}
      ${outageSection(ticket, user)}
      ${surveySection(ticket, user)}
      ${ticketConversation(ticket, replies, truncated, { ...context, user })}
    </div>
    ${ticketInformation(ticket, user)}
  </div>`;
}

export function ticketView(ticket, replies, truncated, user, context = {}) {
  return `<a class="back" href="#tickets">‹ ${e(t('チケット一覧'))}</a>
    ${`<div class="page-heading"><div><h1>${e(ticket.title)}</h1><p>${number(ticket.number, ticket.kind)} · ${e(t(kinds[ticket.kind]))}</p></div></div>`}
    ${ticketFlow(ticket, replies, truncated, user, context)}`;
}

export function ticketPanel(ticket, replies, truncated, user, context = {}) {
  return ticketFlow(ticket, replies, truncated, user, context);
}

/** An agent's name in the assignee list (plain text), marked while they are away. */
export const agentLabel = (person) => person.absent_until
  ? `${person.name}（${t('不在')} 〜${new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' }).format(new Date(person.absent_until))}）`
  : person.name;

export function ticketManageForm(ticket, groups, agents) {
  const groupNames = Object.fromEntries(groups.map((group) => [group.id, group.name]));
  const agentOptions = Object.fromEntries(agents.filter((person) => person.group_id === ticket.group_id).map((person) => [person.id, agentLabel(person)]));
  return `<form id="manage-ticket" class="form-stack">
    <div class="form-grid">${field('ステータス', select('status', Object.fromEntries(transitions[ticket.status].map((state) => [state, statuses[state]])), ticket.status))}
    ${field('カテゴリ', select('category', categories, ticket.category))}</div>${effort(ticket.impact, ticket.urgency)}
    ${field('担当グループ', select('groupId', groupNames, ticket.group_id))}
    ${field('担当者', select('assigneeId', agentOptions, ticket.assignee_id, '未割り当て'))}
    ${field('タグ（カンマ区切り）', `<input name="tags" maxlength="160" value="${e(ticket.tags)}">`)}
    ${errorSlot}<div class="form-actions"><button class="button primary">${e(t('変更を保存'))}</button></div>
  </form>`;
}

export function ticketLabelsEditor(ticket, labels) {
  const selected = new Set((ticket.labels ?? []).map((label) => label.id));
  return `<form id="ticket-labels" class="form-stack">
    <label>${e(t('ラベルを検索'))}<input type="search" data-label-search autocomplete="off" placeholder="${e(t('名前で絞り込み'))}"></label>
    <fieldset class="check-list"><legend>${e(t('このチケットのラベル'))}</legend>
      ${labels.length ? labels.map((label) => `<label data-label-row data-label-name="${e(label.name.toLocaleLowerCase())}">
        <input type="checkbox" name="labelIds" value="${e(label.id)}" ${selected.has(label.id) ? 'checked' : ''}>
        ${labelChips([label])}
      </label>`).join('') : `<p class="muted">${e(t('利用できるラベルはありません。'))}</p>`}
    </fieldset>
    <div class="form-grid">
      ${field('新しいラベル名', `<input name="labelName" maxlength="32" placeholder="${e(t('既存名は再利用します'))}">`)}
      ${field('色', `<input name="labelColor" type="color" value="#467DB0">`)}
    </div>
    <p class="muted">${e(t('キャンセルした場合は、ラベルの作成・付与とも保存しません。'))}</p>
    ${errorSlot}<div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button>
      <button class="button primary">${e(t('保存'))}</button></div>
  </form>`;
}

export function ticketMergeForm(ticket, tickets) {
  const candidates = tickets.filter((entry) => entry.id !== ticket.id && !isMerged(entry));
  return `<form id="ticket-merge" class="form-stack">
    <p>${e(t('このチケットの返信・ラベルを、選択した統合先へ移します。'))}</p>
    <label>${e(t('統合先'))}<select name="targetId" required>
      <option value="">${e(t('選択してください'))}</option>
      ${candidates.map((entry) => `<option value="${e(entry.id)}">${number(entry.number, entry.kind)} ${e(entry.title)}</option>`).join('')}
    </select></label>
    ${errorSlot}<div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button>
      <button class="button primary">${e(t('統合内容を確認'))}</button></div>
  </form>`;
}

export function ticketMergePreview(preview) {
  const source = preview.source ?? preview.preview?.source ?? {};
  const target = preview.target ?? preview.preview?.target ?? {};
  const numberValue = (entry) => number(entry.number, entry.kind);
  return `<div class="form-stack">
    <p><strong>${e(numberValue(source))}</strong> → <strong>${e(numberValue(target))}</strong></p>
    <p>${e(t('返信'))} ${e(preview.replies?.total ?? 0)} ${e(t('件'))} · ${e(t('ラベル'))} ${e(preview.labels?.union?.length ?? 0)} ${e(t('件'))}</p>
    ${(preview.warnings ?? []).map((warning) => `<div class="impact-box">${e(t(warning.message))}</div>`).join('')}
    <p class="muted">${e(t('確定後も旧番号から統合先を追跡できます。'))}</p>
    <div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button>
      <button type="button" class="button primary" data-action="merge-confirm" ${preview.blocked ? 'disabled' : ''}>${e(t('統合を確定'))}</button></div>
    ${errorSlot}
  </div>`;
}

export function citationTargetForm(tickets) {
  return `<form id="citation-target" class="form-stack">
    <p class="muted">${e(t('引用する記事版を、返信するチケットへ引き継ぎます。'))}</p>
    <label>${e(t('チケット'))}<select name="ticketId" required>
      <option value="">${e(t('選択してください'))}</option>
      ${tickets.map((ticket) => `<option value="${e(ticket.id)}">${number(ticket.number, ticket.kind)} ${e(ticket.title)}</option>`).join('')}
    </select></label>
    ${errorSlot}<div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button>
      <button class="button primary">${e(t('返信フォームへ'))}</button></div>
  </form>`;
}
