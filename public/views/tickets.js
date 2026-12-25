import { badge, categories, escape as e, icon, isEnglish, kinds, levels, locale, number, options, statuses, t, time, transitions } from '../ui.js';
import { empty, errorSlot } from './common.js';
import { attemptLabel, attemptPicker, staffHandoff } from './assist-handoff.js';
import { guidancePanel } from './intake-advice.js';
import { teamsNotice } from './teams-cases.js';
import { channelLabels, intakeSummary } from './incident-intake.js';
import { completionNote, incidentChoices, incidentFilters, ticketBadge } from './incident-status.js';
import { transferControls } from './ticket-transfer.js';
import { ticketDraftKey } from '../tickets-cache.js';
import { dialogueConsent, dialoguePanel, policyQuestionConsent, policyQuestionPanel } from './assist-dialog.js';
import { dueLabel } from './due.js';
import { isMerged, labelChips, mergeTarget, ticketRow, ticketTable } from './lists.js';
import { agoNote, personAvatar } from './people.js';
import {
  conditionChip, conditionChips, listBar, listFilterForm, listTabs, searchField,
} from './list-bar.js';

export { labelChips, ticketRow, ticketTable };

const field = (label, inner) => `<label>${e(t(label))}${inner}</label>`;
const select = (name, entries, value, placeholder) => `<select name="${name}">${options(entries, value, placeholder ? t(placeholder) : undefined)}</select>`;

function statusChoices(ticket) {
  return ticket.incident_state ? incidentChoices(ticket)
    : Object.fromEntries((transitions[ticket.status] ?? [ticket.status]).map((state) => [state, statuses[state]]));
}

let storageKey = '';

export function setDraftUser(user) {
  storageKey = ticketDraftKey(user);
}

export function readTicketDraft() {
  const key = storageKey;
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
  const key = storageKey;
  if (!key || form?.id !== 'create-ticket' || form.elements.onBehalfOf?.value) return;
  const value = {};
  for (const name of ['kind', 'title', 'description', 'category', 'impact', 'urgency',
    'intakeVersion','topic','application','otherApp','classification','subcategory','item']) {
    const input = form.elements.namedItem(name);
    if (input) value[name] = input.value;
  }
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* tab-only */ }
}

export function clearTicketDraft() {
  const key = storageKey;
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

export function bulkStatusOptions(intake) {
  if (intake) {
    return {
      working: isEnglish() ? 'In progress' : '対応中',
      waiting_user: isEnglish() ? 'Waiting for requester' : 'ユーザー確認中',
      waiting_vendor: isEnglish() ? 'Waiting for vendor' : 'ベンダー確認中',
      resolved: isEnglish() ? 'Resolved' : '完結済み',
      closed: isEnglish() ? 'Closed' : 'クローズ済み',
    };
  }
  return { ...statuses };
}

export function bulkBar(context = {}) {
  const statusChoices = bulkStatusOptions(context.intake);
  const labels = context.labels ?? [];
  const labelChoices = Object.fromEntries(labels.map((label) => [label.id, label.name]));
  return `<div class="bulk-bar" data-bulk-bar hidden>
    <div class="bulk-row">
      <strong data-bulk-count>0 ${e(t('件選択中'))}</strong>
      <button type="button" class="button secondary small" data-action="bulk-clear">${e(t('選択解除'))}</button>
      <button type="button" class="button secondary small" data-action="bulk-accept">${e(t('まとめて引き受ける'))}</button>
    </div>
    <div class="bulk-row">
      <label>${e(t('ステータス変更'))}<select data-bulk-status>${options(statusChoices, '', t('変更しない'))}</select></label>
      <button type="button" class="button secondary small" data-action="bulk-status-apply">${e(t('適用'))}</button>
      <label>${e(t('ラベル追加'))}<select data-bulk-label>${options(labelChoices, '', t('ラベルを選択'))}</select></label>
      <button type="button" class="button secondary small" data-action="bulk-label-add">${e(t('追加'))}</button>
    </div>
  </div>`;
}

export function ticketViews(params, context = {}) {
  const active = activeTicketView(params, context.role);
  const hasGroups = (context.groups ?? []).length > 0;
  const groupName = (context.groups ?? []).find((group) => group.id === context.groupId)?.name ?? '';
  const items = viewList(context.role)
    .filter(([key]) => hasGroups || !groupViews.has(key))
    .map(([key, label]) => {
      const title = groupViews.has(key) && groupName ? ` title="${e(groupName)}"` : '';
      return {
        href: viewHref(key, context),
        label,
        current: key === active,
        attrs: ` data-ticket-view="${e(key)}"${title}`,
        countAttr: key,
      };
    });
  return listTabs({ label: '保存済みビュー', items });
}

function chipValue(key, value, context) {
  const staff = context.role !== 'requester';
  const labels = context.labels ?? [];
  switch (key) {
    case 'queue': return queueNames(staff)[value] ?? value;
    case 'groupId': return (context.groups ?? []).find((group) => group.id === value)?.name ?? value;
    case 'status': return statuses[value] ?? incidentFilters(!staff)[value] ?? value;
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
function ticketConditionItems(params, context = {}) {
  const active = activeTicketView(params, context.role);
  const implied = new Set(active ? viewKeys : []);
  if (groupViews.has(active)) implied.add('groupId');
  const items = [];
  for (const [key, label] of chipFields) {
    const value = params.get(key);
    if (!value || implied.has(key) || (key === 'queue' && value === 'all')) continue;
    const next = new URLSearchParams(params);
    for (const drop of [key, 'id', 'cursor']) next.delete(drop);
    const text = `${t(label)}: ${t(chipValue(key, value, context))}`;
    items.push({ href: '#tickets' + (next.size ? '?' + next : ''), text });
  }
  return items;
}

export function ticketConditions(params, context = {}) {
  return ticketConditionItems(params, context).map(conditionChip);
}

export function ticketFilterForm(params, context = {}) {
  const staff = context.role !== 'requester';
  const groups = context.groups ?? [];
  const labels = context.labels ?? [];
  const groupNames = Object.fromEntries(groups.map((group) => [group.id, group.name]));
  const fields = [
    field('キュー', select('queue', queueNames(staff), context.queue ?? 'all')),
    staff ? field('担当グループ', select('groupId', groupNames, context.groupId ?? '', 'すべてのグループ')) : '',
    field('ステータス', select('status', context.intake ? {...statuses,...incidentFilters(!staff)} : statuses, params.get('status'), 'すべて')),
    field('カテゴリ', select('category', categories, params.get('category'), 'すべて')),
    field('受付種別', select('kind', kinds, params.get('kind'), 'すべて')),
    field('優先度', select('priority', priorityNames, params.get('priority'), 'すべて')),
    staff ? field('期限', select('due', dueTargetNames, params.get('due'), '指定なし')) : '',
    staff ? field('期限の状態', select('dueState', dueStateNames, params.get('dueState'), 'すべて（未完了）')) : '',
    staff ? field('ラベル', `<select name="label">
          <option value="">${e(t('すべて'))}</option>
          <option value="none" ${params.get('label') === 'none' ? 'selected' : ''}>${e(t('ラベルなし'))}</option>
          <option value="any" ${params.get('label') === 'any' ? 'selected' : ''}>${e(t('ラベルあり'))}</option>
          ${labels.map((label) => `<option value="${e(label.id)}" ${params.get('label') === label.id ? 'selected' : ''}>${e(label.name)}</option>`).join('')}
        </select>`) : '',
  ].filter(Boolean).join('\n        ');
  return listFilterForm({
    id: 'filters',
    search: searchField({
      value: params.get('q') ?? '',
      placeholder: t('件名またはチケット番号'),
      label: t('件名またはチケット番号'),
      maxlength: 80,
    }),
    conditions: {
      id: 'ticket-conditions',
      count: ticketConditionItems(params, context).length,
      fields,
    },
  });
}

export function ticketConditionChips(params, context = {}) {
  const items = ticketConditionItems(params, context);
  if (!items.length) return '';
  const active = activeTicketView(params, context.role);
  const reset = new URLSearchParams((active ? viewHref(active, context) : '#tickets').split('?')[1] ?? '');
  if (params.get('q')) reset.set('q', params.get('q'));
  return conditionChips(items, { href: '#tickets' + (reset.size ? '?' + reset : '') });
}

export function ticketFilters(params, context = {}) {
  return ticketFilterForm(params, context) + ticketConditionChips(params, context);
}

export function ticketListControls(params, filterContext = {}, viewContext = filterContext) {
  return listBar({
    tabs: ticketViews(params, viewContext),
    form: ticketFilterForm(params, filterContext),
    chips: ticketConditionChips(params, filterContext),
  });
}

function effort(impact = 1, urgency = 1, matrix) {
  const choices = matrix ? {...levels,4:locale().startsWith('en') ? 'Urgent' : '緊急'} : levels;
  return `<div class="form-grid">${field('影響度', select('impact', choices, impact))}${field('緊急度', select('urgency', choices, urgency))}</div>`;
}

export function newTicketForm(intake = null, guided = false) {
  const draft = readTicketDraft();
  const values = intake?.priorities ? ['1','2','3','4'] : ['1','2','3'];
  const impact = values.includes(String(draft.impact)) ? String(draft.impact) : '2';
  const urgency = values.includes(String(draft.urgency)) ? String(draft.urgency) : '2';
  const description = field('詳細', `<textarea name="description" rows="5" required maxlength="8000" placeholder="${e(t('発生時刻、影響範囲、試したことを入力してください'))}">${e(draft.description)}</textarea>`);
  return `<form id="create-ticket" class="form-stack">
    ${intake ? `<div class="form-stack" data-intake><input type="hidden" name="intakeVersion" value="${e(intake.version)}"></div>` : ''}
    ${field('受付種別', select('kind', kinds, draft.kind ?? 'incident'))}
    ${field('件名', `<input name="title" required maxlength="140" value="${e(draft.title)}" placeholder="${e(t('例：社内 VPN に接続できない'))}">`)}
    ${description}
    ${guided ? guidancePanel() : ''}
    <div id="suggestions" class="suggestions" aria-live="polite" hidden></div>
    ${intake ? '' : field('カテゴリ', select('category', categories, draft.category ?? 'other'))}${effort(impact, urgency, intake?.priorities)}
    ${errorSlot}<div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button>
    <button class="button primary" type="submit">${e(t('チケットを送信'))}</button></div>
  </form>`;
}

export function externalAssistConsent(providers = [], autoProvider = null, autoReplyProvider = null, shadow = null, limitedVersion = null, dialogue = false, policyQuestion = false, policyAutoReply = false, options = {}) {
  const names = { openai: 'OpenAI', 'opencode-go': 'OpenCode Go' };
  const {
    policyProviders = providers, knowledgeProviders = providers,
    routingProviders = providers, replyProviders = providers,
    shadowReplyProviders = providers, shadowRoutingProviders = providers,
  } = options;
  const ids = Object.keys(names).filter(id => providers.includes(id));
  const policyIds = Object.keys(names).filter(id => policyProviders.includes(id));
  const knowledgeIds = Object.keys(names).filter(id => knowledgeProviders.includes(id));
  const routingIds = Object.keys(names).filter(id => routingProviders.includes(id));
  const replyIds = Object.keys(names).filter(id => replyProviders.includes(id));
  const shadowReplyIds = Object.keys(names).filter(id => shadowReplyProviders.includes(id));
  const shadowRoutingIds = Object.keys(names).filter(id => shadowRoutingProviders.includes(id));
  const consent = (name, value, label, note) => `<div class="assist-consent">
    <label class="check"><input type="checkbox" name="${name}" value="${e(value)}" autocomplete="off" aria-describedby="${name}-note">
      ${e(label)}</label><p class="muted" id="${name}-note">${e(note)}</p></div>`;
  // Consent applies to one operation on this submission. The draft stores
  // none of these fields, and each checkbox starts unchecked.
  let html = '';
  if (limitedVersion) html = `<input type="hidden" name="limitedVersion" value="${e(limitedVersion)}">
    <p class="muted">${e(t('AI の自動返信・転送は管理者が承認した範囲に限ります。'))}</p>`;
  if (shadow) {
    html = `<input type="hidden" name="shadowVersion" value="${e(shadow.version)}">
      <p class="muted">${e(t('AI の判断と担当者の対応を比較します。AI は返信も転送もしません。'))}</p>`;
    const disclosure = t('判定用にマスク処理した件名・詳細、カテゴリ、受付種別、公開記事の情報（抜粋・タイトル・ID・版）を送信します。転送判定には候補グループ名・ID も含みます。両方選んでも送信は1回までです。テストデータのみ入力してください。');
    if (shadow.reply === 'local') html += consent('autoReply', 'local', t('社内ルールで返信の可否を判定する（任意）'), t('外部AIに送信しません。'));
    if (shadowReplyIds.includes(shadow.reply)) html += consent('autoReply', shadow.reply,
      t('{provider} で返信の可否を判定する（任意）').replace('{provider}', names[shadow.reply]), disclosure);
    if (shadowRoutingIds.includes(shadow.routing)) html += consent('autoEscalation', shadow.routing,
      t('{provider} で転送先を判定する（任意）').replace('{provider}', names[shadow.routing]), disclosure);
  } else if (autoProvider === 'local') {
    html += `<p class="muted">${e(t('受付後、社内のルールで担当グループが自動で変わることがあります。'))}</p>`;
  } else if (routingIds.includes(autoProvider)) {
    html += consent('autoEscalation', autoProvider,
      t('受付時の自動振り分けに {provider} を使う（任意）').replace('{provider}', names[autoProvider]),
      t('このチケットの件名・詳細・カテゴリ・受付種別、公開記事の抜粋、担当候補のグループ名とIDを1回送信し、担当グループを変更する場合があります。振り分けだけでは自動返信しません。個人情報や機密情報は入力しないでください。'));
  }
  if (!shadow && (autoReplyProvider === 'local' || replyIds.includes(autoReplyProvider))) {
    const local = autoReplyProvider === 'local';
    const label = local ? t('社内ルールによる自動返信を受け取る（任意）')
      : t('{provider} の判定で自動返信を受け取る（任意）').replace('{provider}', names[autoReplyProvider]);
    const notes = [t('対象の一般問い合わせ（P4・アカウント以外）で条件に合う公開記事がある場合のみ、その抜粋を出典付きで最大1回自動返信します。チケットは閉じず、解決しない場合はそのまま担当者が対応します。')];
    if (!local) {
      notes.push(t('判定のため、マスク処理した件名・詳細、カテゴリ、受付種別、記事の抜粋・タイトル・ID・版を外部AIに送信します。テストデータのみ入力してください。'));
      if (routingIds.includes(autoProvider)) notes.push(t('自動振り分けと両方を選んでも、外部AIへの自動送信は合計1回までです。'));
    }
    html += consent('autoReply', autoReplyProvider, label, notes.join(' '));
    if (!limitedVersion || dialogue) html += dialogueConsent(autoReplyProvider);
  }
  if (policyAutoReply) html += consent('policyAutoReply','yes',t('規程の原文による自動返信を受け取る（任意）'),
    t('「その他」P4 の場所・期間の質問に、管理者が許可した条文と出典を1回だけ公開返信します。外部AIには送信せず、チケットは開いたままです。'));
  if (policyQuestion) html += policyQuestionConsent();
  if (ids.length) {
    const providerNames = ids.map(id => names[id]).join(' / ');
    if (!shadow) html += consent('externalAssist', ids.join(','),
      t('担当者の回答案に外部AIを使う（任意）'),
      t('担当者が回答案を作る際、件名・詳細・カテゴリ・受付種別・関連記事の抜粋・担当グループ名を {providers} に送信できます。個人情報や機密情報は入力しないでください。')
        .replace('{providers}', providerNames));
    if (!shadow && policyIds.length) html += `<div data-policy-consent hidden>${consent('policyAssist','1',
      t('規程の条文も外部AIで確認する（任意）'),
      t('担当者が確認したときだけ、外部送信を許可された全社公開の規程から1条を {providers} に送信できます。')
        .replace('{providers}',policyIds.map(id => names[id]).join(' / ')))}</div>`;
  }
  if (knowledgeIds.length) html += consent('knowledgeAssist', knowledgeIds.join(','),
    t('解決後の記事案に外部AIを使う（任意）'),
    t('担当者が確認した場合に限り、解決手順を伝えた公開返信と、改訂時は引用した全社公開記事を {providers} に送信できます。自動送信はしません。')
      .replace('{providers}', knowledgeIds.map(id => names[id]).join(' / ')));
  return html;
}

function citationLink(reply) {
  if (reply.policySource) {
    const {id,ordinal}=reply.policySource;
    return id ? `<p><a class="ticket-label" data-policy-link href="#policies/${encodeURIComponent(id)}?clause=${e(ordinal)}">${icon('book')} ${e(t('引用した条文を開く'))}</a></p>`
      : `<p class="muted">${e(t('返信時の条文です。現在の規程は担当者にご確認ください。'))}</p>`;
  }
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
export function ticketNextStatusOptions(ticket) {
  const entries = { '': '状態を変えない' };
  if (ticket.incident_state) return {...entries,...incidentChoices(ticket,true)};
  if (ticket.status === 'pending') entries.open = '未対応に戻す';
  else entries.pending = '保留にする';
  entries.resolved = '解決にする';
  return entries;
}

export function templateStatusNotice(status) {
  const label = { open: '未対応に戻す', pending: '保留にする', resolved: '解決にする' }[status];
  return label ? t('定型返信の「{status}」はこのチケットに適用できません。送信後の状態は「状態を変えない」です。')
    .replace('{status}', t(label)) : '';
}

export function ticketReplyForm(ticket, context) {
  const staff = context.user?.role !== 'requester';
  const draft = context.draft ?? {};
  const memo = staff && draft.visibility === 'private';
  const canMove = staff && ticket.can_manage && !['resolved', 'closed'].includes(ticket.status);
  const requester = ticket.requester ? `${t('依頼者')}（${ticket.requester}）` : t('依頼者');
  return `<form id="reply" class="form-stack reply-form"${staff && draft.assistId ? ` data-assist-id="${e(draft.assistId)}"` : ''}>
      ${staff ? `<fieldset class="reply-mode" aria-label="${e(t('投稿の種類'))}">
        <label><input type="radio" name="visibility" value="public" ${memo ? '' : 'checked'}>${e(t('公開返信'))}</label>
        <label><input type="radio" name="visibility" value="private" ${memo ? 'checked' : ''}>${icon('lock')}${e(t('内部メモ'))}</label>
      </fieldset>` : ''}
      ${!staff && ticket.channelThreads ? field('返信元',select('channel',{
        portal:'ポータル',...(ticket.channelThreads.refs.email?{email:'メール（模擬）'}:{}),
        ...(ticket.channelThreads.refs.teams?{teams:'Teams（模擬）'}:{})},'portal')) : ''}
      <label>${e(t('返信内容'))}
        <textarea name="body" required maxlength="8000" rows="4" data-submit-shortcut>${e(draft.body ?? '')}</textarea></label>
      ${staff ? `<small class="muted assist-hint">${e(t('回答案と引用の組み合わせを保持しています。選び直すには返信欄を空にしてください。'))}</small>` : ''}
      ${staff ? `<div class="reply-tools"><button type="button" class="button secondary" data-action="reply-template-open">${icon('reply')} ${e(t('定型返信'))}</button>
        <small class="muted">${e(t('本文の行頭で「/」を入力しても検索できます'))}</small>
        <input type="hidden" name="templateId" value="${e(draft.templateId ?? '')}"></div>` : ''}
      ${staff ? `<p class="reply-audience" data-audience="public">${e(t('表示先'))}: ${e(requester)}</p>
      <p class="reply-audience" data-audience="private">${icon('lock')}${e(t('担当者と管理者だけに表示'))}</p>` : ''}
      ${errorSlot}
      ${staff ? `<p class="muted" role="status" data-template-status="${e(draft.unavailableStatus ?? '')}"${draft.unavailableStatus ? '' : ' hidden'}>${e(templateStatusNotice(draft.unavailableStatus))}</p>` : ''}
      <div class="reply-actions">
        ${staff ? `<label>${e(t('記事版を引用'))}<select name="citation" data-ticket-citation${draft.assistId ? ' disabled' : ''}${draft.citationTouched || draft.citation ? ' data-citation-touched="1"' : ''}>${citationOptions(context.articles, draft.assistArticle ?? draft.citation ?? context.citation)}</select></label>` : ''}
        ${canMove ? `<label>${e(t('送信後の状態'))}${select('nextStatus', ticketNextStatusOptions(ticket), draft.nextStatus ?? '')}</label>` : ''}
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

function assistFollowup(ticket, user) {
  const follow = ticket.assist_followup;
  const owner = user?.role === 'requester' && user.id === ticket.requester_id;
  const staff = ['agent', 'admin'].includes(user?.role) && ticket.can_manage;
  if (!follow || (!owner && !staff)) return '';
  if (follow.outcome) {
    const label = follow.outcome === 'resolved' ? (follow.reopened ? '解決申告後に再オープン' : '自動返信で解決')
      : follow.handling === 'transferred' ? '未解決・担当グループに引き継ぎ済み'
        : '未解決・ヘルプデスクで受付済み';
    return `<div class="assist-row" data-assist-response>
      <span class="muted">${e(t('依頼者の回答'))}</span>
      <strong>${e(t(label))}</strong>
      ${owner && follow.attempt ? `<span>${e(attemptLabel(follow.attempt))}</span>` : ''}
      <small class="muted">${time(follow.respondedAt)}${agoNote(follow.respondedAt)}</small>
      ${owner && follow.outcome==='unresolved' && follow.attempt==='blocked' && !isMerged(ticket) && ['open','pending'].includes(ticket.status)
        ? `<button type="button" class="button secondary" data-action="assist-add-progress">${isEnglish()?'Add the step and screen message (optional)':'止まった手順と表示内容を追記（任意）'}</button>` : ''}
    </div>`;
  }
  if (!owner || follow.canRespond !== true || !follow.replyId || isMerged(ticket) || ['resolved', 'closed'].includes(ticket.status)) return '';
  const stale=follow.canResolve===false;
  return `<div class="assist-followup" data-assist-followup="${e(follow.replyId)}">
    <div data-assist-question>
      <div class="assist-row">
        <h3 id="assist-question">${e(t(stale?'回答の根拠を再確認する必要があります。担当者にご相談ください。':follow.policy?'規程の案内で解決しましたか？':'自動返信で解決しましたか？'))}</h3>
        <div class="assist-row" role="group" aria-labelledby="assist-question">
          ${stale?'':`<button type="button" class="button secondary" data-action="assist-outcome" data-outcome="resolved">
            ${icon('check')} ${e(t('解決した'))}</button>`}
          <button type="button" class="button secondary" data-action="assist-outcome" data-outcome="unresolved">
            ${icon('user')} ${e(t('担当者に依頼'))}</button>
        </div>
      </div>
      <p class="muted">${e(t('詳しい状況は下の返信欄から担当者に伝えられます。通常の返信はこの質問への回答にはなりません。'))}</p>
    </div>
    <div data-assist-confirm hidden></div>
  </div>`;
}

export function assistConfirmation(outcome) {
  const resolved = outcome === 'resolved';
  return `<h3 tabindex="-1">${e(t(resolved ? 'チケットを解決済みにしますか？' : '担当者に対応を依頼しますか？'))}</h3>
    ${resolved ? `<p>${e(t('自動返信で解決したことを記録します。チケットはクローズせず、再開できます。'))}</p>` :
      `<p>${e(t('次の文をあなたの名前で公開返信します。チケットは開いたまま、必要に応じて担当グループに引き継ぎます。'))}</p>
       <p class="assist-preview" data-assist-public-text>${e(t('解決しなかったため、担当者の対応を希望します。'))}</p>
       ${attemptPicker()}`}
    <p class="muted">${e(t('入力中の返信は下書きのまま残ります。外部AIへの送信はありません。'))}</p>
    ${errorSlot}
    <div class="assist-row">
      <button type="button" class="button secondary" data-action="assist-outcome-cancel">${e(t('キャンセル'))}</button>
      <button type="button" class="button primary" data-action="assist-outcome-submit">
        ${e(t(resolved ? '解決済みにする' : '公開返信して依頼する'))}</button>
    </div>`;
}

// Updating just the history keeps the live composer, selection and draft intact.
export function replyUnavailableNotice(ticket, user) {
  const merged = isMerged(ticket);
  if (!(ticket.status === 'closed' && !(ticket.incident_state && ticket.requester_id === user?.id)) && !merged) return '';
  return `<p class="muted" data-ticket-reply-unavailable>${e(t(merged ? '統合済みのチケットには返信できません。' : 'クローズ済みのチケットです。'))}</p>`;
}

export function conversationHistory(ticket, replies, truncated, user) {
  const requester = user?.role === 'requester';
  const pending = requester && ticket.auto_reply_pending;
  const followup = assistFollowup(ticket, user);
  const invite = !followup && requester && replies[0]?.auto_reply && replies[0].auto_reply_source !== 'draflow' && ticket.status !== 'closed' && !isMerged(ticket);
  return `${staffHandoff(ticket,user) || dialoguePanel(ticket,user)}${policyQuestionPanel(ticket,user)}<div data-ticket-conversation-list>
      ${replies.length ? `<ol class="conversation">${[...replies].reverse().map((reply) => `<li class="${reply.visibility === 'private' ? 'note' : ''}">
        <div${reply.auto_reply ? ' class="assist-row"' : ''}><strong>${e(reply.author)}</strong> ${reply.visibility === 'private' ? `<span class="note-label">${icon('lock')} ${e(t('内部メモ'))}</span>` : ''}
          ${reply.channel ? `<span class="ticket-label" data-reply-source>${e(channelLabels()[reply.channel])}</span>` : ''}
          ${reply.auto_reply ? `<span class="ticket-label" data-auto-reply>${e(t(reply.auto_reply_source === 'draflow' ? '自動案内' : '自動返信'))}</span>` : ''}
          <span class="muted">${time(reply.created_at)}${agoNote(reply.created_at)}</span></div><p class="body-text">${e(reply.body)}</p>${citationLink(reply)}
      </li>`).join('')}</ol>` : pending ? `<p class="muted" role="status">${e(t('自動返信の対象か確認しています。'))}</p>` : ticket.assist_dialog || ticket.policy_question ? '' : empty(t('返信はまだありません。'))}
      ${truncated ? `<p class="muted">${e(t('最新の100件の会話を表示しています。'))}</p>` : ''}
    </div>
    <div data-ticket-conversation-timeline hidden></div>
    ${followup}
    ${invite ? `<p class="muted">${e(t('解決しない場合は、下の返信欄から担当者にご相談ください。以降は自動返信を行いません。'))}</p>` : ''}`;
}

function ticketConversation(ticket, replies, truncated, context = {}) {
  const merged = isMerged(ticket);
  const staff = ['agent', 'admin'].includes(context.user?.role) && ticket.can_manage;
  const handoff = staff && ticket.has_handoff;
  const assist = staff && !ticket.assist_dialog && !handoff && !merged && !replies.length && ticket.status === 'open' && !ticket.parent_ticket_id &&
    !ticket.has_tasks && !ticket.schedule_id && !ticket.outage_id;
  const copilot = staff && !merged && !['resolved', 'closed'].includes(ticket.status) && !context.auditor;
  return `<section class="card padded" data-ticket-conversation>
    <div class="conversation-heading"><h2>${e(t('会話'))}</h2>
      <button type="button" class="button secondary" data-action="ticket-timeline-toggle" aria-pressed="false">${e(t('タイムライン表示'))}</button>
    </div>
    ${handoff ? '<section class="ticket-assist" data-ticket-handoff hidden aria-live="polite"></section>' : ''}
    <div data-conversation-history>${conversationHistory(ticket, replies, truncated, context.user)}</div>
    ${assist ? '<section class="ticket-assist" data-ticket-assist hidden aria-live="polite"></section>' : ''}
    ${copilot ? '<section class="ticket-copilot" data-ticket-copilot hidden aria-live="polite"></section>' : ''}
    ${replyUnavailableNotice(ticket, context.user) || ticketReplyForm(ticket, context)}
  </section>`;
}

// One deadline in the action row, in the same words as the list column.
function deadlineItem(label, target, sla) {
  if (!target?.dueAt || target.status === 'not_applicable') return '';
  const soon = !target.completedAt && !sla.paused && target.status === 'running' &&
    Number(target.remainingMinutes) <= Number(sla.alertLeadMinutes);
  const { state, text } = dueLabel({ ...target, paused: sla.paused, soon });
  const when = target.completedAt ? time(target.completedAt) : time(target.dueAt);
  return `<span class="deadline-item" data-due="${state}"><small>${e(t(label))}</small><strong>${e(text)}</strong><small>${when}</small></span>`;
}

export function ticketDeadlines(sla, status = '') {
  if (!sla?.firstResponse || !sla?.resolution) return '';
  const ticketStatus = typeof status === 'string' ? status : (status?.status ?? '');
  const terminal = ['resolved', 'closed'].includes(ticketStatus);
  const first = terminal && sla.firstResponse.completedAt === null
    ? '' : deadlineItem('初回応答', sla.firstResponse, sla);
  return first + deadlineItem('解決', sla.resolution, sla);
}

// The line under the heading: state, priority, who has it, the deadlines and
// the next step, so the common decisions need no scrolling.
export function ticketActionBar(ticket, user, context = {}) {
  const merged = isMerged(ticket);
  const staff = user?.role !== 'requester';
  const mine = ticket.requester_id === user?.id;
  const selfResolved = ticket.assist_followup?.outcome === 'resolved' &&
    ticket.assist_followup.respondedAt === ticket.resolved_at;
  const terminal = ['resolved', 'closed'].includes(ticket.status);
  const assignee = ticket.assignee
    ? `<span class="actionbar-assignee">${personAvatar(ticket.assignee)}${e(ticket.assignee)}</span>`
    : `<span class="actionbar-assignee muted">${icon('user')}${e(t('未割当'))}</span>`;
  const currentState = ticket.incident_state ?? ticket.status;
  // The server refuses every write while an auditor grant is active.
  const canSwitch = staff && ticket.can_manage && !merged && !context.auditor;
  // Every state keeps its own place, so a button never moves after a click.
  // States that cannot follow the current one stay visible but disabled.
  const slots = ticket.incident_state
    ? { ...incidentChoices({ incident_state: 'working' }), ...incidentChoices({ incident_state: 'resolved' }) }
    : Object.fromEntries(['open', 'pending', 'resolved', 'closed'].map((state) => [state, statuses[state]]));
  const allowed = canSwitch ? statusChoices(ticket) : {};
  const statusControl = canSwitch
    ? `<div class="status-switch" role="group" aria-label="${e(t('状態'))}" data-ticket-status-group tabindex="-1">${
      Object.entries(slots).map(([state, label]) => {
        const attrs = state === currentState ? ' aria-current="true" disabled'
          : !Object.hasOwn(allowed, state) ? ` disabled title="${e(t('現在の状態からは選べません'))}"`
            : state === 'resolved' ? ' data-action="resolve-ticket"'
              : state === 'closed' ? ' data-action="close-ticket"'
                : ` data-action="set-ticket-status" data-status="${e(state)}"`;
        return `<button type="button" class="button secondary actionbar-status" data-ticket-status="${e(state)}"${attrs}>${e(t(label))}</button>`;
      }).join('')
    }</div>${Object.hasOwn(slots, currentState) ? '' : ticketBadge(ticket)}`
    : ticketBadge(ticket);
  const buttons = [
    ticket.can_accept && !merged && !context.auditor ? `<button class="button primary" type="button" data-action="accept-ticket">${e(t('引き受ける'))}</button>` : '',
    canSwitch ? `<button class="button secondary" type="button" data-action="manage-ticket">${e(t('編集'))}</button>` : '',
    mine && ticket.status === 'resolved' && !merged ? `<button class="button primary" type="button" data-action="confirm-ticket">${e(t(selfResolved ? 'クローズする' : '解決を確認'))}</button>` : '',
    mine && terminal && !merged ? `<button class="button secondary" type="button" data-action="reopen-ticket">${e(t('再開する'))}</button>` : '',
  ].join('');
  return `<div class="ticket-actionbar-wrap">
    <div class="ticket-actionbar">
      <div class="actionbar-state">${statusControl}<span class="priority p${e(ticket.priority)}">P${e(ticket.priority)}</span>${assignee}</div>
      ${staff ? `<div class="actionbar-deadlines" data-ticket-deadlines aria-live="polite"></div>` : ''}
      ${buttons ? `<div class="actionbar-buttons">${buttons}</div>` : ''}
    </div>
    <div class="ticket-action-error" data-ticket-action-error role="alert" hidden></div>
  </div>`;
}

function tools(ticket, staff) {
  const merged = isMerged(ticket);
  const terminal = ['resolved', 'closed'].includes(ticket.status);
  const items = [
    staff && ticket.can_manage && !merged && terminal ? '<span data-knowledge-assist-slot><button class="button secondary" type="button" data-knowledge-assist hidden></button></span>' : '',
    ticket.can_manage && !merged && terminal ? `<button class="button secondary" type="button" data-action="article-draft-ticket">${e(t('記事の下書きを作成'))}</button>` : '',
    ticket.can_manage && !merged ? `<button class="button secondary" type="button" data-action="merge-ticket">${e(t('重複を統合'))}</button>` : '',
  ].join('');
  return items ? `<div class="tools" data-ticket-tools>${items}</div>` : '';
}

export function ticketInformation(ticket, user, context = {}) {
  const staff = user?.role !== 'requester';
  const merged = isMerged(ticket);
  const managing = staff && ticket.can_manage && !merged && !context.auditor;
  const absence = staff && ticket.assignee_absence
    ? `<small class="muted assignee-away">${e(t('不在'))} 〜${time(ticket.assignee_absence.until)} · ${e(t('代理担当'))}: ${e(ticket.assignee_absence.standIn)}</small>`
    : '';
  const rows = [];
  if (staff && !managing) rows.push(`<dt>${e(t('担当グループ'))}</dt><dd>${e(ticket.group_name)}</dd>`);
  const assigneeName = ticket.assignee
    ? `<span class="ticket-assignee">${personAvatar(ticket.assignee)}<span>${e(ticket.assignee)}</span></span>`
    : e(t('未割り当て'));
  if (!managing || absence) rows.push(`<dt>${e(t('担当者'))}</dt><dd>${managing ? '' : assigneeName}${absence}</dd>`);
  if (!managing) {
    rows.push(`<dt>${e(t('依頼者'))}</dt><dd>${e(ticket.requester)}</dd>`);
    rows.push(`<dt>${e(t('優先度'))}</dt><dd>P${e(ticket.priority)}</dd>`);
  }
  if (ticket.labels?.length || (staff && !merged)) rows.push(`<dt>${e(t('ラベル'))}</dt><dd class="detail-labels">${labelChips(ticket.labels)}
    ${staff && !merged ? `<button type="button" class="linkbtn" data-action="edit-labels">${e(t('編集'))}</button>` : ''}</dd>`);
  if (ticket.tags) rows.push(`<dt>${e(t('タグ'))}</dt><dd>${e(ticket.tags)}</dd>`);
  if (staff) rows.push(outageRow(ticket, merged));
  if (staff && ticket.schedule_id) rows.push(`<dt>${e(t('定期起票'))}</dt><dd><a href="#schedules?id=${e(ticket.schedule_id)}">${e(ticket.schedule_name)}</a></dd>`);
  if (staff && ticket.survey) {
    rows.push(`<dt>${e(t('満足度'))}</dt><dd><span class="survey-score${ticket.survey.rating <= 2 ? ' low' : ''}">${e(ticket.survey.rating)}</span> ${e(t(surveyRatings[ticket.survey.rating]))}${ticket.survey.comment ? `<small class="muted survey-comment">${e(ticket.survey.comment)}</small>` : ''}</dd>`);
  }
  return `<section class="card padded details ticket-info" data-ticket-info><h2>${e(t('チケット情報'))}</h2>
    <dl>${rows.filter(Boolean).join('')}</dl>
    ${managing ? `<section class="quick-manage-section" data-quick-manage>${quickManageForm(ticket, [], [], true)}</section>` : ''}
    ${tools(ticket, staff)}
    ${transferControls(ticket,user)}
  </section>`;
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
  return `<section class="card padded outage-notice" data-ticket-section="outage"><h2>${e(t('障害のお知らせ'))}：${e(outage.title)}</h2>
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
      return `<section class="card padded survey-card" data-ticket-section="survey"><h2>${e(t('対応の満足度'))}</h2>
        <p><span class="survey-score${ticket.survey.rating <= 2 ? ' low' : ''}">${e(ticket.survey.rating)}</span> ${e(t(surveyRatings[ticket.survey.rating]))} · ${e(t('ご回答ありがとうございました。'))}</p>
        ${ticket.survey.comment ? `<p class="body-text">${e(ticket.survey.comment)}</p>` : ''}</section>`;
    }
    if (!ticket.can_answer_survey) return '';
    const closes = new Date(Date.parse(ticket.resolved_at) + 14 * 86_400_000).toISOString();
    return `<section class="card padded survey-card" data-ticket-section="survey"><h2>${e(t('対応の満足度を教えてください'))}</h2>
      <p class="muted">${e(t('今後の改善に使います。回答は1回だけで、担当者が読みます。'))} ${e(t('回答期限'))} ${time(closes)}</p>
      ${user?.incident_intake ? `<p class="muted" data-survey-disclosure>${e(t('1〜2点の場合は管理者にも通知します。コメントは通知メールに含めません。'))}</p>` : ''}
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
    parts.push(`<section class="card padded task-progress" data-ticket-section="fulfillment"><h2>${e(t('作業の進捗'))}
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
    parts.push(`<section class="card padded task-progress" data-ticket-section="fulfillment"><h2>${e(t('承認後の作業'))}</h2>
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

function deviceWork(job) {
  if (!job) return '';
  const labels={new:'資産台帳と対象端末を照合してください。',ready:'端末と配布対象を確認しました。',
    blocked:'端末・使用者・アプリの登録を確認し、再照合してください。',waiting:'配布結果の確認待ちです。',
    unknown:'応答を受け取れませんでした。再配布の前に結果を照合してください。',
    failed:'配布に失敗しました。原因を確認して再試行してください。',
    mismatch:'配布結果と端末の状態が一致しません。再照合してください。',verified:'端末への反映を確認しました。'};
  const actions={inspect:'端末を照会',deploy:job.status==='failed'?'配布を再試行':'アプリを配布',check:'配布結果を照合'};
  const provider={none:'未配布',pending:'保留',failed:'失敗',installed:'配布済み'};
  return `<section class="card padded" data-device-job data-ticket-section="device">
    <h2>Intune アプリ配布（模擬）</h2>
    <p>${e(job.asset)} · ${e(job.app)}</p>
    ${job.os ? `<p>${e(job.os)} · ${e(job.serial)}</p>
      <p>配布 ${e(job.attempt)} 回 · サービス側 ${e(provider[job.provider])} · 端末側 ${job.installed?'反映済み':'未反映'}</p>` : ''}
    <strong>${e(labels[job.status])}</strong>
    ${job.action ? `<form id="device-work" class="form-stack" data-version="${e(job.version)}">
      <input type="hidden" name="mode" value="${e(job.action)}">
      ${job.action==='deploy'?field('模擬条件',select('fault',{
        none:'正常',pending:'配布保留',failed:'配布失敗',lost:'応答消失',lag:'端末への反映遅延'},'none')):''}
      ${errorSlot}<button class="button primary">${e(actions[job.action])}</button>
    </form>` : ''}
  </section>`;
}

function contractWork(ticket) {
  const job=ticket.contractJob;
  if (!job) return '';
  const okta=job.provider==='okta';
  const result={pending:'実行待ち',confirmed:'照合済み',matched:'既に反映済み',manual_match:'手動対応を照合済み',
    unreachable:'接続失敗',group_pending:'グループ未付与',unknown:'応答なし',retry:'照合済み・未反映',
    disabled:'無効なIDです。再発行には別のIDが必要です。',missing:'対象IDが見つかりません。',superseded:'後続の作業を確認してください。'};
  const modeLabels={execute:'実行',reconcile:'照合',manual:'手動対応'};
  const verify=job.status!=='ready';
  const records=Array.isArray(job.records)?job.records:[];
  return `<section class="card padded" data-contract-job data-ticket-section="contract">
    <h2>${e(t(okta?'委託者ID作業（Okta）':'委託者ID作業（模擬）'))}</h2>
    <p>${e(t(job.kind==='issue'?'発行・グループ付与':'無効化'))} · ${e(job.target)}</p>
    <strong>${e(t(result[job.result]))}</strong>
    ${records.length?`<ol class="approval-history" data-contract-records>${records.map(record=>`<li>
      <strong>${e(t(modeLabels[record.mode]??record.mode??''))}${record.result?` · ${e(t(result[record.result]??record.result))}`:''}</strong>
      <small>${e(record.actor)} · ${time(record.occurred_at)}</small>
      ${record.reason?`<p>${e(record.reason)}</p>`:''}
    </li>`).join('')}</ol>`:''}
    ${job.status==='verified'?'':`<form id="contract-work" class="form-stack" data-version="${e(job.version)}">
      ${verify?'<input type="hidden" name="mode" value="reconcile">':`
        ${field('処理',select('mode',job.result==='retry'?{execute:'再実行',manual:'手動対応'}:{execute:'実行'},'execute'))}
        ${okta?'':field('模擬条件',select('fault',{none:'正常',before:'接続失敗',lost:'応答なし',
          ...(job.kind==='issue'?{partial:'グループ未付与'}:{})},'none'))}
        ${job.result==='retry'?field('手動対応の理由','<input name="reason" maxlength="400">'):''}`}
      ${errorSlot}<button class="button primary">${e(t(verify?'処理結果を照合':'作業を実行'))}</button></form>`}
  </section>`;
}

const loanLabels={
  pc:'PC',mobile:'モバイル',peripheral:'周辺機器',waiting:'引当待ち',reserved:'予約済み',shipped:'輸送中',
  received:'受領済み・使用中',withdrawn:'運用離脱済み',reserve:'在庫を予約',ship:'発送を記録',
  cancel:'予約を取り消す',recover:'未着機器の回収を記録',receive:'受領を確認',withdraw:'回収して運用から外す',
};

function loanForm(line,mode) {
  const list='stock-'+line.kind;
  return `<form class="form-stack" data-loan="${mode}" data-kind="${line.kind}" data-version="${line.version}">
    ${mode==='reserve'?`<label>資産ID<input name="assetTag" list="${list}" maxlength="40" required autocomplete="off"></label>
      <datalist id="${list}">${line.stock.map(a=>`<option value="${e(a.asset_tag)}">${e(a.product)} · ${e(a.location)}</option>`).join('')}</datalist>
      <small class="muted">${line.stock.length?'同じ機器種別の在庫を最大25件表示します。資産IDを直接入力できます。':'引当可能な在庫がありません。資産台帳を確認してください。'}</small>`:''}
    ${['cancel','recover','withdraw'].includes(mode)?`<label>${mode==='cancel'?'取消理由':'現物の回収記録'}<input name="reason" required maxlength="400"></label>`:''}
    ${mode==='receive' || mode==='withdraw'?`<label>${mode==='receive'?'使用場所（拠点・フロア）':'回収後の保管場所'}<input name="location" required maxlength="200"></label>`:''}
    ${errorSlot}<div class="form-actions"><button class="button ${['cancel','recover','withdraw'].includes(mode)?'secondary':'primary'}">${loanLabels[mode]}</button></div>
  </form>`;
}

function loanSection(lines) {
  if (!lines?.length) return '';
  return `<section class="card padded" data-loans data-ticket-section="loans"><h2>機器貸与</h2>
    ${lines.map(line=>`<section class="section" data-equipment="${line.kind}">
      <h3>${loanLabels[line.kind]} · ${loanLabels[line.state]}</h3>
      <p>${e(line.method)}${line.tag?` · <span class="mono">${e(line.tag)}</span> · ${e(line.product)}`:''}</p>
      ${line.modes.includes('receive')?'<p>現物と資産IDが一致したら、受領を確認してください。</p>':''}
      ${line.modes.map(mode=>loanForm(line,mode)).join('')}
    </section>`).join('')}</section>`;
}

function overviewSection(ticket, user) {
  return `<section class="card padded" data-ticket-section="overview"><div class="detail-meta"><span>${e(t(categories[ticket.category]))}</span>${user?.role === 'requester' ? '' : `<span>${e(ticket.group_name)}</span>`}</div>
        ${intakeSummary(ticket.intake,ticket.classification,ticket.guidance_delivered)}
        ${teamsNotice(ticket)}
        ${completionNote(ticket,user?.incident_intake)}
        ${mergeNotice(ticket)}
        <p class="body-text">${e(ticket.description)}</p><p class="muted">${e(ticket.requester)} · ${time(ticket.created_at)}${agoNote(ticket.created_at)}</p>
      </section>`;
}

export function ticketStateSections(ticket, user) {
  return {
    overview: overviewSection(ticket, user),
    loans: loanSection(ticket.equipment),
    device: deviceWork(ticket.deviceJob),
    contract: contractWork(ticket),
    fulfillment: fulfillmentSection(ticket, user),
    outage: outageSection(ticket, user),
    survey: surveySection(ticket, user),
  };
}

function ticketFlow(ticket, replies, truncated, user, context = {}) {
  const sections = ticketStateSections(ticket, user);
  return `<div class="detail-flow ticket-detail" data-ticket-detail>
      ${context.hideActionBar ? '' : ticketActionBar(ticket, user, context)}
      ${sections.overview}
      ${ticketInformation(ticket, user, context)}
      ${sections.loans}
      ${sections.device}
      ${sections.contract}
      ${sections.fulfillment}
      ${sections.outage}
      ${sections.survey}
      ${ticketConversation(ticket, replies, truncated, { ...context, user })}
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
    <div class="form-grid">${field('ステータス', select('status', ticket.incident_state ? incidentChoices(ticket)
      : Object.fromEntries(transitions[ticket.status].map((state) => [state, statuses[state]])), ticket.incident_state ?? ticket.status))}
    ${field('カテゴリ', select('category', categories, ticket.category))}</div>${effort(ticket.impact, ticket.urgency, ticket.priorities)}
    ${field('担当グループ', select('groupId', ticket.incident_state && ['resolved','closed'].includes(ticket.status)
      ? {[ticket.group_id]:ticket.group_name} : groupNames, ticket.group_id))}
    ${ticket.incident_state ? `<small class="muted" data-move-notice hidden>${locale().startsWith('en') ?
      'The new team receives the ticket open and unassigned.' : 'グループを変更すると未割当のオープンに戻り、移管先で再受付します。'}</small>` : ''}
    ${field('担当者', select('assigneeId', agentOptions, ticket.assignee_id, '未割り当て'))}
    ${ticket.incident_state ? `<small class="muted">${locale().startsWith('en')
      ? 'To resolve or close, choose an assignee and category and complete all required work, linked targets and child tickets.'
      : '完結・クローズには担当者とカテゴリの指定、関連作業・関連先・子チケットの完了が必要です。'}</small>` : ''}
    ${field('タグ（カンマ区切り）', `<input name="tags" maxlength="160" value="${e(ticket.tags)}">`)}
    ${errorSlot}<div class="form-actions"><button class="button primary">${e(t('変更を保存'))}</button></div>
  </form>`;
}

export function quickManageForm(ticket, groups = [], agents = [], loading = false) {
  const groupNames = Object.fromEntries(groups.map((group) => [group.id, group.name]));
  if (!groupNames[ticket.group_id]) groupNames[ticket.group_id] = ticket.group_name;
  const groupAgents = agents.filter((person) => person.group_id === ticket.group_id);
  if (ticket.assignee_id && !groupAgents.some((person) => person.id === ticket.assignee_id)) {
    groupAgents.unshift({ id: ticket.assignee_id, name: ticket.assignee ?? ticket.assignee_id, group_id: ticket.group_id });
  }
  const agentOptions = Object.fromEntries(groupAgents.map((person) => [person.id, agentLabel(person)]));
  const statusChoices = ticket.incident_state ? incidentChoices(ticket)
    : Object.fromEntries((transitions[ticket.status] ?? [ticket.status]).map((state) => [state, statuses[state]]));
  const lockedGroup = Boolean(ticket.incident_state && ['resolved', 'closed'].includes(ticket.status));
  const priorities = ticket.priorities ? { ...levels, 4: locale().startsWith('en') ? 'Urgent' : '緊急' } : levels;
  const quickSelect = (name, entries, value, placeholder) =>
    `<select name="${name}"${loading ? ' disabled' : ''}>${options(entries, value, placeholder ? t(placeholder) : undefined)}</select>`;
  const groupSelect = `<select name="groupId"${loading || lockedGroup ? ' disabled' : ''}>${options(lockedGroup ? { [ticket.group_id]: ticket.group_name } : groupNames, ticket.group_id)}</select>`;
  return `<form id="quick-manage-ticket" class="form-stack quick-manage"${loading ? ' aria-busy="true" data-assignment-loading="true"' : ''} aria-label="${e(t('属性をすばやく更新'))}" data-ticket-id="${e(ticket.id)}" data-version="${e(ticket.version)}">
    <div class="form-grid quick-manage-grid">
      ${field('ステータス', quickSelect('status', statusChoices, ticket.incident_state ?? ticket.status))}
      ${field('担当グループ', groupSelect)}
      ${field('担当者', quickSelect('assigneeId', agentOptions, ticket.assignee_id, '未割り当て'))}
      ${field('影響度', quickSelect('impact', priorities, ticket.impact))}
      ${field('緊急度', quickSelect('urgency', priorities, ticket.urgency))}
    </div>
    ${ticket.incident_state ? `<small class="muted" data-move-notice hidden>${locale().startsWith('en') ?
      'The new team receives the ticket open and unassigned.' : 'グループを変更すると未割当のオープンに戻り、移管先で再受付します。'}</small>` : ''}
    ${errorSlot}<div class="form-actions quick-manage-actions"><button class="button primary" type="submit" data-quick-submit disabled>${e(t('属性を更新'))}</button></div>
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
