/**
 * Ticket automation rules (#automation, administrators only).
 *
 * The page edits one ordered draft rule set. Saving a rule replaces the whole
 * draft (PUT /automation/draft with the draft version), the trial is the
 * read-only GET /automation/preview, and publishing turns the draft into the
 * next immutable revision. Loaded only for #automation.
 */
import { api, notify, sessionExpired, setHash, setNavigationGuard, showDetail, showDetailError, state, submit, update } from '../core.js';
import { escape as e, getLanguage, number, time } from '../ui.js';
import { errorSlot, empty } from '../views/common.js';
import { approvedVersion, autoReplyPanel, autoReplyEditor, replyArticle, replyCopy, replyExcluded, replyFrom, replyIssue, replyOptions } from '../views/auto-reply.js';
import { escalationPanel, escalationCopy, escalationEditor, policyFrom, policyIssue, routeRow } from '../views/escalation.js';

const copy = {
  ja: {
    title: '自動化ルール',
    intro: '起票・更新・時間経過をきっかけに、担当の割り当てやラベル付けを自動で行います。上から順に評価し、下書きを試してから公開します。',
    add: 'ルールを追加', trial: '下書きを試す', publish: '下書きを公開',
    published: '公開中', none: 'なし', draft: '下書き', changed: '未公開の変更があります', same: '公開中の版と同じです',
    revision: '版 {n}', by: '{who}・{at}',
    rules: 'ルール（上から順に評価）', noRules: 'ルールはまだありません。「ルールを追加」から作成します。',
    disabled: '無効', stops: '一致したら停止',
    runs: '最近の適用', noRuns: '適用された記録はまだありません。',
    trialTitle: '試行結果（直近 {n} 件のチケット・書き込みなし）',
    trialNote: '各ルールは現在のチケットの値で判定します。前のルールの処理による変更は、後のルールの条件に反映されません。',
    trialNone: '一致するチケットはありません。', matched: '一致 {n} 件',
    ticket: 'チケット', rule: 'ルール', result: '結果', at: '日時', status: '状態', group: '担当グループ',
    name: '名前', enabled: '有効にする', trigger: 'きっかけ', stop: '一致したら、以降のルールを評価しない',
    conditions: '条件（すべてを満たすとき）', actions: '処理',
    categories: 'カテゴリ', kinds: '種別', priorities: '優先度', groups: '担当グループ', assigned: '担当者',
    statuses: '状態', keywords: '件名・本文のキーワード', keywordsHint: 'いずれかを含むとき。読点・カンマ・改行で区切ります（最大10件）。',
    departments: '依頼者の部署', idleMinutes: '更新がない時間（分）', idleHint: '最終更新からこの時間が過ぎた未解決チケットが対象です。同じ放置期間には1回だけ適用します。',
    anyHint: '何も選ばなければ条件にしません。',
    setGroup: '担当グループを変更', assign: '担当者の割り当て', assignee: '担当者', setPriority: '優先度を変更',
    labels: 'ラベルを付ける', note: '担当者向けメモ（適用記録に残ります）',
    keep: '変更しない',
    save: '下書きに保存', up: '上へ', down: '下へ', remove: '削除',
    saved: '下書きを保存しました。', removed: 'ルールを削除しました。', moved: '順番を変更しました。',
    publishedDone: '版 {n} を公開しました。', trialDone: '下書きを試しました。',
    newRule: '新しいルール', missing: 'このルールは下書きにありません。',
    adminOnly: '自動化ルールは管理者だけが設定できます。',
    revisions: '公開履歴', ruleCount: '{n} 件のルール',
    limits: 'ルールは最大 {rules} 件、1回の操作で1件のチケットに適用するのは最大 {applied} 件です。依頼者への自動返信は「一次回答の自動返信」で設定します。',
    limitsCompany: 'ルールは最大 {rules} 件、1回の操作で1件のチケットに適用するのは最大 {applied} 件です。',
    tabsLabel: '自動化の種別', tabRules: '起票・振り分けルール', tabDraflow: '状態待機・自動案内',
    guidePrefix: 'カテゴリ別初期ルートは「', guideSla: 'SLA・ルーティング (#sla)', guideMiddle: '」、定期タスクは「', guideSchedules: '定期起票 (#schedules)', guideSuffix: '」で設定します。',
    companyNoteTitle: 'AI 一次対応について',
    companyNote: '企業の構造化受付モードでは、AI による自動返信・エスカレーションは無効です。チケットの振り分けは「起票・振り分けルール」、状態に応じた自動案内や状態変更は「状態待機・自動案内」で設定してください。',
  },
  en: {
    title: 'Automation rules',
    intro: 'Assign, label and prioritise tickets automatically when they are created, updated or left idle. Rules run top to bottom; try the draft before publishing it.',
    add: 'Add rule', trial: 'Try draft', publish: 'Publish draft',
    published: 'Published', none: 'None', draft: 'Draft', changed: 'Unpublished changes', same: 'Same as the published revision',
    revision: 'Revision {n}', by: '{who} · {at}',
    rules: 'Rules (evaluated top to bottom)', noRules: 'No rules yet. Use "Add rule" to create one.',
    disabled: 'Disabled', stops: 'Stops on match',
    runs: 'Recent runs', noRuns: 'No rule has been applied yet.',
    trialTitle: 'Trial (latest {n} tickets, nothing written)',
    trialNote: 'Each rule is judged on the ticket as it is now. Changes an earlier rule would make are not reflected in later conditions.',
    trialNone: 'No ticket matches.', matched: '{n} matched',
    ticket: 'Ticket', rule: 'Rule', result: 'Result', at: 'Time', status: 'Status', group: 'Group',
    name: 'Name', enabled: 'Enabled', trigger: 'Trigger', stop: 'Stop evaluating later rules when this one matches',
    conditions: 'Conditions (all must match)', actions: 'Actions',
    categories: 'Category', kinds: 'Type', priorities: 'Priority', groups: 'Group', assigned: 'Assignee',
    statuses: 'Status', keywords: 'Keywords in subject or description', keywordsHint: 'Matches any. Separate with commas or new lines (up to 10).',
    departments: 'Requester department', idleMinutes: 'Minutes without an update', idleHint: 'Open tickets whose last update is older than this. Applied once per idle period.',
    anyHint: 'Leave empty to ignore.',
    setGroup: 'Change group', assign: 'Assignment', assignee: 'Assignee', setPriority: 'Change priority',
    labels: 'Add labels', note: 'Note for staff (kept on the run record)',
    keep: 'Keep',
    save: 'Save to draft', up: 'Move up', down: 'Move down', remove: 'Delete',
    saved: 'The draft was saved.', removed: 'The rule was deleted.', moved: 'The order was changed.',
    publishedDone: 'Revision {n} was published.', trialDone: 'The draft was tried.',
    newRule: 'New rule', missing: 'This rule is not in the draft.',
    adminOnly: 'Only administrators can configure automation rules.',
    revisions: 'Published revisions', ruleCount: '{n} rules',
    limits: 'Create up to {rules} rules. At most {applied} rules apply to one ticket per operation. Configure replies to requesters separately under Automatic first reply.',
    limitsCompany: 'Create up to {rules} rules. At most {applied} rules apply to one ticket per operation.',
    tabsLabel: 'Automation type', tabRules: 'Intake & routing rules', tabDraflow: 'State waits & auto guidance',
    guidePrefix: 'Set category routing in “', guideSla: 'SLA & routing (#sla)', guideMiddle: '”, and recurring tasks in “', guideSchedules: 'Scheduled tickets (#schedules)', guideSuffix: '”.',
    companyNoteTitle: 'About AI first response',
    companyNote: 'In company structured intake mode, AI automatic replies and escalation are disabled. Configure ticket routing with Intake & routing rules, and automatic notices or state changes after a wait with State waits & auto guidance.',
  },
};

const triggerLabel = {
  ja: { 'ticket.created': '起票されたとき', 'ticket.updated': '担当者が更新したとき', 'ticket.idle': '更新がないまま時間が経過したとき' },
  en: { 'ticket.created': 'When a ticket is created', 'ticket.updated': 'When staff update a ticket', 'ticket.idle': 'When a ticket stays idle' },
};
const assignLabel = {
  ja: { none: '変更しない', fixed: '担当者を指定', round_robin: 'グループ内で順番に（ラウンドロビン）', least_open: '未解決件数の少ない人', oncall: 'グループの当番' },
  en: { none: 'Keep', fixed: 'Specific person', round_robin: 'Round robin within the group', least_open: 'Fewest open tickets', oncall: 'Group on-call' },
};
const assignedLabel = {
  ja: { any: '問わない', unassigned: '未割当', assigned: '割当済み' },
  en: { any: 'Any', unassigned: 'Unassigned', assigned: 'Assigned' },
};
const categoryLabel = {
  ja: { account: 'アカウント', device: 'デバイス', network: 'ネットワーク', software: 'ソフトウェア', other: 'その他' },
  en: { account: 'Account', device: 'Device', network: 'Network', software: 'Software', other: 'Other' },
};
const kindLabel = {
  ja: { incident: '障害・問い合わせ', request: 'サービス依頼' },
  en: { incident: 'Incident', request: 'Service request' },
};
const statusLabel = {
  ja: { open: '未対応', pending: '保留', resolved: '解決済み', closed: 'クローズ' },
  en: { open: 'Open', pending: 'Pending', resolved: 'Resolved', closed: 'Closed' },
};

const lang = () => (getLanguage() === 'en' ? 'en' : 'ja');
function l(key, values) {
  let value = copy[lang()][key] ?? copy.ja[key] ?? key;
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.split('{' + name + '}').join(String(replacement));
  return value;
}
const label = (table, key) => table[lang()][key] ?? key;

export function automationTabsHtml(active = 'rules', user = {}) {
  const draflow = Boolean(user.incident_intake);
  const link = (id, href, text) => `<a href="${href}"${id === active ? ' aria-current="page"' : ''}>${e(text)}</a>`;
  return `<nav class="tabs" aria-label="${e(l('tabsLabel'))}" data-automation-tabs>
    ${link('rules', '#automation', l('tabRules'))}
    ${draflow ? link('draflow', '#automation?view=draflow', l('tabDraflow')) : ''}
  </nav>`;
}

export function automationGuideHtml() {
  return `<p class="automation-guide muted">${e(l('guidePrefix'))}<a href="#sla">${e(l('guideSla'))}</a>${e(l('guideMiddle'))}<a href="#schedules">${e(l('guideSchedules'))}</a>${e(l('guideSuffix'))}</p>`;
}

export function automationCompanyNoticeHtml() {
  return `<section class="card padded automation-company-note" data-automation-company-note>
    <h2>${e(l('companyNoteTitle'))}</h2>
    <p>${e(l('companyNote'))}</p>
  </section>`;
}

export function isCompanyIntakeUser(user) {
  return Boolean(user && user.company && user.incident_intake);
}

// The last trial is kept per draft version so a stale result is never shown
// after the draft changes.
let lastTrial = null;

function blankRule() {
  return {
    id: crypto.randomUUID(), name: '', enabled: true, trigger: 'ticket.created', stop: false,
    conditions: { categories: [], kinds: [], priorities: [], groupIds: [], assigned: 'any', statuses: [],
      keywords: [], departments: [], idleMinutes: null },
    actions: { groupId: null, assign: 'none', assigneeId: null, priority: null, labelIds: [], note: '' },
  };
}

function names(options) {
  return {
    groups: Object.fromEntries((options.groups ?? []).map((group) => [group.id, group.name])),
    agents: Object.fromEntries((options.agents ?? []).map((agent) => [agent.id, agent.name])),
    labels: Object.fromEntries((options.labels ?? []).map((item) => [item.id, item.name])),
  };
}

function summary(rule, named) {
  const c = rule.conditions;
  const parts = [];
  if (c.categories.length) parts.push(c.categories.map((key) => label(categoryLabel, key)).join('/'));
  if (c.kinds.length) parts.push(c.kinds.map((key) => label(kindLabel, key)).join('/'));
  if (c.priorities.length) parts.push(c.priorities.map((p) => 'P' + p).join('/'));
  if (c.groupIds.length) parts.push(c.groupIds.map((id) => named.groups[id] ?? id).join('/'));
  if (c.assigned !== 'any') parts.push(label(assignedLabel, c.assigned));
  if (c.statuses.length) parts.push(c.statuses.map((key) => label(statusLabel, key)).join('/'));
  if (c.keywords.length) parts.push('「' + c.keywords.join('・') + '」');
  if (c.departments.length) parts.push(c.departments.join('/'));
  if (c.idleMinutes) parts.push(c.idleMinutes + (lang() === 'en' ? ' min' : '分'));
  const a = rule.actions;
  const doing = [];
  if (a.groupId) doing.push('→ ' + (named.groups[a.groupId] ?? a.groupId));
  if (a.assign === 'fixed') doing.push(named.agents[a.assigneeId] ?? a.assigneeId);
  else if (a.assign !== 'none') doing.push(label(assignLabel, a.assign));
  if (a.priority) doing.push('P' + a.priority);
  if (a.labelIds.length) doing.push(a.labelIds.map((id) => '#' + (named.labels[id] ?? id)).join(' '));
  if (a.note) doing.push(lang() === 'en' ? 'note' : 'メモ');
  return (parts.length ? parts.join(' · ') : '—') + '  ⇒  ' + doing.join(' · ');
}

function ruleRow(rule, index, named, active) {
  const flags = [!rule.enabled ? l('disabled') : '', rule.stop ? l('stops') : ''].filter(Boolean);
  return `<button type="button" class="row operation-row${rule.id === active ? ' active' : ''}" data-open="${e(rule.id)}" data-row-id="${e(rule.id)}" aria-controls="item-detail">
    <span class="normal" aria-hidden="true">${index + 1}</span>
    <span class="operation-info"><strong>${e(rule.name)}</strong>
      <span class="operation-state">${e(label(triggerLabel, rule.trigger))}${flags.length ? ' · ' + e(flags.join(' · ')) : ''}</span>
      <small>${e(summary(rule, named))}</small></span>
  </button>`;
}

function runResult(run, named) {
  const parts = [];
  if (run.group_name) parts.push(run.group_name);
  parts.push(run.assignee_name ?? (lang() === 'en' ? 'Unassigned' : '未割当'));
  if (run.priority) parts.push('P' + run.priority);
  if (run.actions?.labelIds?.length) parts.push(run.actions.labelIds.map((id) => '#' + (named.labels[id] ?? id)).join(' '));
  return parts.join(' · ');
}

function runsCard(runs, named) {
  return `<section class="card"><div class="card-heading"><h2>${e(l('runs'))}</h2></div>
    ${runs.length ? `<div class="ticket-table"><table class="stack-table">
      <thead><tr><th scope="col">${e(l('at'))}</th><th scope="col">${e(l('ticket'))}</th><th scope="col">${e(l('rule'))}</th><th scope="col">${e(l('result'))}</th></tr></thead>
      <tbody>${runs.map((run) => `<tr>
        <td data-label="${e(l('at'))}">${time(run.created_at)}</td>
        <td><a href="#tickets?id=${e(run.ticket_id)}">${number(run.number)}</a><br><small>${e(run.title)}</small></td>
        <td data-label="${e(l('rule'))}">${e(run.rule_name)} <span class="muted">${e(l('revision', { n: run.revision }))}</span>${run.note ? `<br><small>${e(run.note)}</small>` : ''}</td>
        <td data-label="${e(l('result'))}">${e(runResult(run, named))}</td>
      </tr>`).join('')}</tbody></table></div>` : empty(l('noRuns'))}
  </section>`;
}

function trialCard(trial) {
  const hits = trial.tickets.filter((ticket) => ticket.rules.length);
  return `<section class="card" data-automation-trial><div class="card-heading"><h2>${e(l('trialTitle', { n: trial.sample }))}</h2></div>
    <div class="padded"><p class="muted">${e(l('trialNote'))}</p>
      <p>${trial.rules.map((rule) => `<span class="badge${rule.matched ? ' pending' : ''}"><i></i>${e(rule.name)}: ${e(l('matched', { n: rule.matched }))}</span>`).join(' ')}</p></div>
    ${hits.length ? `<div class="ticket-table"><table class="stack-table">
      <thead><tr><th scope="col">${e(l('ticket'))}</th><th scope="col">${e(l('status'))}</th><th scope="col">${e(l('group'))}</th><th scope="col">${e(l('rule'))}</th></tr></thead>
      <tbody>${hits.map((ticket) => `<tr>
        <td><a href="#tickets?id=${e(ticket.id)}">${number(ticket.number, ticket.kind)}</a><br><small>${e(ticket.title)}</small></td>
        <td data-label="${e(l('status'))}">${e(label(statusLabel, ticket.status))} · P${e(ticket.priority)}</td>
        <td data-label="${e(l('group'))}">${e(ticket.group_name)}${ticket.assignee_name ? ' · ' + e(ticket.assignee_name) : ''}</td>
        <td data-label="${e(l('rule'))}">${ticket.rules.map((rule) => e(rule.name)).join(' → ')}</td>
      </tr>`).join('')}</tbody></table></div>` : empty(l('trialNone'))}
  </section>`;
}

function checks(name, entries, selected) {
  const chosen = new Set((selected ?? []).map(String));
  return `<div class="check-list">${Object.entries(entries).map(([value, text]) =>
    `<label><input type="checkbox" name="${e(name)}" value="${e(value)}"${chosen.has(String(value)) ? ' checked' : ''}> ${e(text)}</label>`).join('')}</div>`;
}

// Pairs keep their order; a plain object would list numeric keys first.
function select(name, entries, selected) {
  const pairs = Array.isArray(entries) ? entries : Object.entries(entries);
  return `<select name="${e(name)}">${pairs.map(([value, text]) =>
    `<option value="${e(value)}"${String(selected ?? '') === value ? ' selected' : ''}>${e(text)}</option>`).join('')}</select>`;
}

function ruleForm(rule, index, total, options, named, version) {
  const c = rule.conditions;
  const a = rule.actions;
  const agents = {};
  for (const agent of options.agents ?? []) agents[agent.id] ??= agent.name;
  const isNew = index < 0;
  return `<form id="automation-rule" class="form-stack" data-rule="${e(rule.id)}" data-version="${e(version)}">
    <label>${e(l('name'))}<input name="name" required maxlength="80" value="${e(rule.name)}"></label>
    <label>${e(l('trigger'))}${select('trigger', triggerLabel[lang()], rule.trigger)}</label>
    <label class="check"><input type="checkbox" name="enabled" value="true"${rule.enabled ? ' checked' : ''}> ${e(l('enabled'))}</label>
    <label class="check"><input type="checkbox" name="stop" value="true"${rule.stop ? ' checked' : ''}> ${e(l('stop'))}</label>
    <fieldset><legend>${e(l('conditions'))}</legend>
      <p class="muted">${e(l('anyHint'))}</p>
      <div class="form-grid">
        <div><span class="field-label">${e(l('categories'))}</span>${checks('categories', categoryLabel[lang()], c.categories)}</div>
        <div><span class="field-label">${e(l('kinds'))}</span>${checks('kinds', kindLabel[lang()], c.kinds)}</div>
        <div><span class="field-label">${e(l('priorities'))}</span>${checks('priorities', { 1: 'P1', 2: 'P2', 3: 'P3', 4: 'P4' }, c.priorities)}</div>
        <div><span class="field-label">${e(l('statuses'))}</span>${checks('statuses', statusLabel[lang()], c.statuses)}</div>
        <div><span class="field-label">${e(l('groups'))}</span>${checks('groupIds', named.groups, c.groupIds)}</div>
        <div><span class="field-label">${e(l('departments'))}</span>${checks('departments',
          Object.fromEntries([...new Set([...(options.departments ?? []), ...c.departments])].map((name) => [name, name])), c.departments)}</div>
      </div>
      <label>${e(l('assigned'))}${select('assigned', assignedLabel[lang()], c.assigned)}</label>
      <label>${e(l('keywords'))}<textarea name="keywords" rows="2" maxlength="500">${e(c.keywords.join(', '))}</textarea></label>
      <p class="muted">${e(l('keywordsHint'))}</p>
      <label>${e(l('idleMinutes'))}<input type="number" name="idleMinutes" min="5" max="525600" value="${e(c.idleMinutes ?? '')}"></label>
      <p class="muted">${e(l('idleHint'))}</p>
    </fieldset>
    <fieldset><legend>${e(l('actions'))}</legend>
      <div class="form-grid">
        <label>${e(l('setGroup'))}${select('groupId', [['', l('keep')], ...Object.entries(named.groups)], a.groupId ?? '')}</label>
        <label>${e(l('setPriority'))}${select('priority', [['', l('keep')], ['1', 'P1'], ['2', 'P2'], ['3', 'P3'], ['4', 'P4']], a.priority ?? '')}</label>
        <label>${e(l('assign'))}${select('assign', assignLabel[lang()], a.assign)}</label>
        <label>${e(l('assignee'))}${select('assigneeId', [['', '—'], ...Object.entries(agents)], a.assigneeId ?? '')}</label>
      </div>
      <div><span class="field-label">${e(l('labels'))}</span>${checks('labelIds', named.labels, a.labelIds)}</div>
      <label>${e(l('note'))}<textarea name="note" rows="2" maxlength="500">${e(a.note)}</textarea></label>
    </fieldset>
    ${errorSlot}
    <div class="form-actions">
      <button class="button primary">${e(l('save'))}</button>
      ${isNew ? '' : `<button class="button secondary" type="button" data-action="automation-move" data-id="${e(rule.id)}" data-step="-1"${index === 0 ? ' disabled' : ''}>${e(l('up'))}</button>
      <button class="button secondary" type="button" data-action="automation-move" data-id="${e(rule.id)}" data-step="1"${index === total - 1 ? ' disabled' : ''}>${e(l('down'))}</button>
      <button class="button secondary" type="button" data-action="automation-remove" data-id="${e(rule.id)}">${e(l('remove'))}</button>`}
    </div>
  </form>`;
}

export async function render() {
  const { params, signal, user } = state;
  if (user.role !== 'admin') {
    return `<div class="page-heading"><div><h1>${e(l('title'))}</h1><p>${e(l('adminOnly'))}</p></div></div>`;
  }
  if (user.incident_intake && params.get('view') === 'draflow') {
    return `${automationTabsHtml('draflow', user)}
      <div class="page-heading"><div><h1>${e(l('tabDraflow'))}</h1><p>ポータルのチケットが指定の状態に入ると、次回以降の実行時に処理します。</p></div></div>
      ${automationGuideHtml()}
      <div id="draflow" aria-live="polite">自動化を読み込んでいます…</div>`;
  }
  const companyIntake = isCompanyIntakeUser(user);
  const data = await api('automation', { signal });
  if (signal.aborted) return null;
  const { draft, published, options } = data;
  const named = names(options);
  const id = params.get('id');
  if (id) {
    const index = draft.rules.findIndex((rule) => rule.id === id);
    if (id === 'new') {
      const rule = blankRule();
      showDetail({ label: l('title'), id: 'new', ref: '', title: l('newRule'),
        body: ruleForm(rule, -1, draft.rules.length, options, named, draft.version) });
    } else if (index >= 0) {
      const rule = draft.rules[index];
      showDetail({ label: l('title'), id: rule.id, ref: '', title: rule.name,
        body: ruleForm(rule, index, draft.rules.length, options, named, draft.version) });
    } else {
      showDetailError({ label: l('title'), id, title: l('title'),
        error: Object.assign(new Error(l('missing')), { status: 404 }) });
    }
  }
  const trial = lastTrial?.version === draft.version ? lastTrial.result : null;
  const status = `<section class="card padded"><dl class="props">
      <dt>${e(l('published'))}</dt><dd>${published
        ? `${e(l('revision', { n: published.revision }))} · ${e(l('ruleCount', { n: published.rules.length }))} <span class="muted">${e(published.publishedBy)}・</span>${time(published.publishedAt)}`
        : e(l('none'))}</dd>
      <dt>${e(l('draft'))}</dt><dd>${e(l('ruleCount', { n: draft.rules.length }))} · <strong>${e(draft.changed ? l('changed') : published ? l('same') : l('none'))}</strong></dd>
    </dl><p class="muted">${e(l(companyIntake ? 'limitsCompany' : 'limits', { rules: data.limits.rules, applied: data.limits.appliedPerTicket }))}</p></section>`;
  const actions = `<div class="form-actions">
    <a class="button secondary" href="#automation?id=new" data-open="new">${e(l('add'))}</a>
    <button class="button secondary" type="button" data-action="automation-trial"${draft.rules.length ? '' : ' disabled'}>${e(l('trial'))}</button>
    <button class="button primary" type="button" data-action="automation-publish" data-version="${e(draft.version)}"${draft.changed ? '' : ' disabled'}>${e(l('publish'))}</button>
  </div>`;
  const revisions = (data.revisions ?? []).length
    ? `<section class="card padded"><h2>${e(l('revisions'))}</h2><ul class="article-links">${data.revisions.map((revision) =>
      `<li>${e(l('revision', { n: revision.revision }))} · ${e(l('ruleCount', { n: revision.rule_count }))} · <span class="muted">${e(revision.published_by)}・</span>${time(revision.published_at)}</li>`).join('')}</ul></section>`
    : '';
  const aiPanels = companyIntake
    ? automationCompanyNoticeHtml()
    : `<p class="muted"><a href="#reports?view=shadow">${getLanguage()==='en' ? 'AI first response mode' : 'AI 一次対応のモード'}</a> <strong id="assist-mode"></strong></p>
    ${escalationPanel()}
    ${autoReplyPanel()}`;
  return `${automationTabsHtml('rules', user)}
    <div class="page-heading"><div><h1>${e(l('title'))}</h1><p>${e(l('intro'))}</p></div>${actions}</div>
    ${automationGuideHtml()}
    ${status}
    <section class="card list"><div class="card-heading"><h2>${e(l('rules'))}</h2></div>
      ${draft.rules.length ? draft.rules.map((rule, index) => ruleRow(rule, index, named, id)).join('') : empty(l('noRules'))}
    </section>
    ${trial ? trialCard(trial) : ''}
    ${aiPanels}
    ${runsCard(data.runs ?? [], named)}
    ${revisions}`;
}

function split(value) {
  return String(value ?? '').split(/[,、，\n]/).map((part) => part.trim()).filter(Boolean);
}

function ruleFrom(form, values, formData) {
  const num = (value) => (value === '' || value === undefined ? null : Number(value));
  return {
    id: form.dataset.rule,
    name: String(values.name ?? '').trim(),
    enabled: formData.getAll('enabled').length > 0,
    trigger: values.trigger,
    stop: formData.getAll('stop').length > 0,
    conditions: {
      categories: formData.getAll('categories'),
      kinds: formData.getAll('kinds'),
      priorities: formData.getAll('priorities').map(Number),
      groupIds: formData.getAll('groupIds'),
      assigned: values.assigned,
      statuses: formData.getAll('statuses'),
      keywords: split(values.keywords),
      departments: formData.getAll('departments'),
      idleMinutes: values.trigger === 'ticket.idle' ? num(values.idleMinutes) : null,
    },
    actions: {
      groupId: values.groupId || null,
      assign: values.assign,
      assigneeId: values.assign === 'fixed' ? (values.assigneeId || null) : null,
      priority: num(values.priority),
      labelIds: formData.getAll('labelIds'),
      note: String(values.note ?? '').trim(),
    },
  };
}

async function currentDraft() {
  return (await api('automation', { signal: state.signal })).draft;
}

export function submitForm(form, values, formData) {
  if (form.id !== 'automation-rule') return false;
  if (!canLeavePolicies()) return true;
  const rule = ruleFrom(form, values, formData);
  void (async () => {
    let draft;
    try {
      draft = await currentDraft();
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
      return;
    }
    const index = draft.rules.findIndex((entry) => entry.id === rule.id);
    const rules = index >= 0
      ? draft.rules.map((entry) => (entry.id === rule.id ? rule : entry))
      : [...draft.rules, rule];
    submit(form, 'automation/draft', 'PUT', { version: Number(form.dataset.version), rules }, async () => {
      lastTrial = null;
      await setHash('#automation?id=' + encodeURIComponent(rule.id));
      notify(l('saved'));
    });
  })();
  return true;
}

async function saveRules(transform, message) {
  const draft = await currentDraft();
  const rules = transform(draft.rules);
  await api('automation/draft', {
    method: 'PUT', operation: crypto.randomUUID(), payload: { version: draft.version, rules },
  });
  lastTrial = null;
  await update(message);
}

export async function action(name, button) {
  if (!name.startsWith('automation-')) return false;
  if (!canLeavePolicies()) return true;
  button.disabled = true;
  try {
    if (name === 'automation-trial') {
      const result = await api('automation/preview', { signal: state.signal });
      const draft = await currentDraft();
      lastTrial = { version: draft.version, result };
      await update(l('trialDone'));
    } else if (name === 'automation-publish') {
      const result = await api('automation/publish', {
        method: 'POST', operation: crypto.randomUUID(), payload: { draftVersion: Number(button.dataset.version) },
      });
      await update(l('publishedDone', { n: result.revision }));
    } else if (name === 'automation-move') {
      const step = Number(button.dataset.step);
      await saveRules((rules) => {
        const index = rules.findIndex((rule) => rule.id === button.dataset.id);
        const target = index + step;
        if (index < 0 || target < 0 || target >= rules.length) return rules;
        const next = [...rules];
        [next[index], next[target]] = [next[target], next[index]];
        return next;
      }, l('moved'));
    } else if (name === 'automation-remove') {
      await saveRules((rules) => rules.filter((rule) => rule.id !== button.dataset.id), l('removed'));
      await setHash('#automation');
    } else {
      return false;
    }
  } catch (error) {
    if (error.status === 401) throw error;
    notify(error.message);
  } finally {
    if (button.isConnected) button.disabled = false;
  }
  return true;
}

// First-line policies take effect independently of draft publication. Each
// policy can fail or reload without replacing the other editor or its input.
function canLeavePolicies() {
  const designer = document.querySelector('#draflow');
  if (designer) return !designer.hasAttribute('aria-busy') &&
    (!designer.hasAttribute('data-dirty') || confirm('自動化の未保存の変更を破棄しますか？'));
  const hosts = document.querySelectorAll('#escalation, #auto-reply');
  const warnings = [];
  for (const host of hosts) {
    if (host.hasAttribute('aria-busy')) return false;
    if (host.hasAttribute('data-dirty')) warnings.push(host.id === 'escalation' ? escalationCopy().discard : replyCopy().discard);
  }
  return !warnings.length || confirm(warnings.join('\n'));
}

export function mount() {
  if (state.user.role !== 'admin') return;
  const { signal } = state;
  const unguard = setNavigationGuard(canLeavePolicies);
  signal.addEventListener('abort', unguard, { once: true });
  window.addEventListener('beforeunload', event => {
    if (document.querySelector('#escalation[data-dirty], #auto-reply[data-dirty], #draflow[data-dirty], #draflow[aria-busy]')) {
      event.preventDefault();
      event.returnValue = true;
    }
  }, { signal });
  const designer = document.getElementById('draflow');
  if (designer) return import('../views/draflow.js').then(m => m.mountDesigner(designer,signal));
  if (isCompanyIntakeUser(state.user)) return;
  void api('assist/mode',{signal}).then(({mode,needsApproval}) => {
    if (signal.aborted) return;
    const labels = getLanguage()==='en'
      ? {limited:'Limited (approved scopes only)', shadow:'Shadow (decisions only)', paused:'Paused', normal:'Apply saved policies'}
      : {limited:'限定運用（承認範囲のみ）', shadow:'シャドー（判定のみ）', paused:'一時停止中', normal:'通常（設定に従って実行）'};
    const label=document.getElementById('assist-mode');
    label.textContent = labels[mode];
    if (needsApproval) label.insertAdjacentHTML('afterend',` <a href="#reports?view=monitor">${getLanguage()==='en'?'Review automatic stop':'自動停止を確認'}</a>`);
  }).catch(() => {
    if (!signal.aborted) document.getElementById('assist-mode').textContent = getLanguage()==='en' ? 'Unknown' : '取得できませんでした';
  });
  mountPolicy('escalation', escalationCopy(), escalationEditor, policyFrom, policyIssue, bindEscalation);
  mountPolicy('auto-reply', replyCopy(), autoReplyEditor, replyFrom, replyIssue, bindAutoReply);
}

function bindEscalation({ form, data, c, changed }) {
  const list = form.querySelector('[data-destinations]');
  const add = form.querySelector('[data-add]');
  form.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove]');
    if (remove) {
      remove.closest('[data-destination]').remove();
      changed();
      add.focus();
    } else if (event.target === add) {
      list.insertAdjacentHTML('beforeend', routeRow(data.groups));
      changed();
      list.lastElementChild.querySelector('select').focus();
    }
  });
  return {
    sync(draft) { add.disabled = draft.routes.length >= Math.min(8, data.groups.length); },
    approve(draft) {
      if (draft.provider === 'off') {
        const enabling=(draft.followUp && !data.followUp) || (draft.policyFollowUp && !data.policyFollowUp);
        return !enabling || confirm(`${c.followUpStored}\n\n${c.followUpConfirm}`);
      }
      const names = draft.routes.map(route => data.groups.find(g => g.id === route.groupId).name);
      const followUp = draft.followUp || draft.policyFollowUp ? c.followUpConfirm + '\n\n' : '';
      return confirm(`${followUp}${c.confirm}\n\n${c[draft.provider]} → ${names.join(' / ')}`);
    },
  };
}

function bindAutoReply({ form, data, c, sync, changed, path, signal, problem, retry }) {
  const list = form.querySelector('[data-articles]');
  const excludedHost = form.querySelector('[data-excluded-host]');
  const search = form.querySelector('[data-search]');
  const add = form.querySelector('[data-add]');
  const { candidate, query } = form.elements;
  let choices = data.candidates;
  let searching = false;
  function refreshChoices() {
    candidate.innerHTML = replyOptions(choices, replyFrom(form).articles);
    changed();
  }
  query.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      search.click();
    }
  });
  search.addEventListener('click', async () => {
    searching = true;
    search.textContent = c.searching;
    sync();
    try {
      const result = await api(path + '?q=' + encodeURIComponent(query.value.trim()), { signal });
      if (!form.isConnected || signal.aborted) return;
      // A search must not adopt a newer policy version under an existing draft.
      if (result.version !== data.version) {
        retry.hidden = false;
        return problem(c.conflict);
      }
      choices = result.candidates;
      if (excludedHost) excludedHost.innerHTML = replyExcluded(result.excluded, result.excludedTotal, !result.candidates?.length);
      refreshChoices();
      candidate.focus();
    } catch (error) {
      if (!form.isConnected || signal.aborted) return;
      if (error.status === 401) return sessionExpired();
      problem(c.searchFailed);
    } finally {
      searching = false;
      search.textContent = c.searchButton;
      if (form.isConnected) sync();
    }
  });
  form.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove]');
    if (remove) {
      remove.closest('[data-article]').remove();
      refreshChoices();
      candidate.focus();
    } else if (event.target === add) {
      const selected = choices.find(a => a.id === candidate.value);
      if (!selected || selected.blocked) return;
      // Keep a selected excerpt even when a later search omits it.
      if (!approvedVersion(selected, data)) data.candidates.push(selected);
      list.insertAdjacentHTML('beforeend', replyArticle(selected, selected));
      refreshChoices();
      list.lastElementChild.querySelector('input').focus();
    }
  });
  return {
    sync(draft) {
      search.disabled = searching;
      add.disabled = searching || !candidate.value || draft.articles.length >= 8;
    },
    approve(draft) {
      const approved = draft.articles.filter(a => {
        if (draft.provider !== 'off') return true;
        return !data.articles.some(previous => previous.id === a.id && previous.version === a.version && previous.keyword === a.keyword);
      });
      if (!approved.length) return true;
      const titles = approved.map(a => `${approvedVersion(a, data).title} · v${a.version} · ${a.keyword}`);
      const question = draft.provider === 'off' ? c.approve : c.confirm;
      return confirm(`${question}\n\n${c[draft.provider]}\n${titles.join('\n')}`);
    },
  };
}

function mountPolicy(id, c, editor, read, validate, bind) {
  const host = document.getElementById(id);
  if (!host) return;
  const path = 'assist/' + id;
  const { signal } = state;
  const summary = host.querySelector('[data-current]');
  const body = host.querySelector('[data-policy]');

  function edit(data) {
    body.innerHTML = editor(data);
    const form = body.querySelector('form');
    const save = form.querySelector('[type="submit"]');
    const retry = form.querySelector('[data-reload]');
    const error = form.querySelector('.form-error');
    const initial = JSON.stringify(read(form));
    const current = form.elements.provider.selectedOptions[0].textContent
      + (data.suspended ? ' · ' + c.suspended + ' ' + data.suspended : '')
      + (data.provider !== 'off' && data.followUp === true ? ' / ' + c.followUpStatus : '')
      + (data.provider !== 'off' && data.policyFollowUp ? ' / ' + c.policyStatus : '');
    let last;
    const controls = bind({ form, data, c, sync, changed, path, signal, problem, retry });
    function changed() {
      // Keep conflict and uncertain-save notices until the user retries or
      // reloads. Other validation messages refer to the previous inputs.
      if (retry.hidden) error.hidden = true;
      sync();
    }
    function sync() {
      if (host.hasAttribute('aria-busy') && form.elements.provider.disabled) return;
      const draft = read(form);
      const dirty = JSON.stringify(draft) !== initial;
      host.toggleAttribute('data-dirty', dirty);
      summary.textContent = (retry.hidden ? current : c.check) + (dirty ? ' · ' + c.dirty : '');
      save.disabled = !dirty;
      controls.sync(draft);
      form.querySelector('.escalation-mode p').textContent = draft.provider === 'off' ? c.offNote
        : draft.provider === 'local' ? c.localNote : c.externalNote;
    }
    function problem(message) {
      error.hidden = false;
      error.textContent = message;
      error.tabIndex = -1;
      error.focus();
    }
    sync();
    form.addEventListener('input', changed);
    form.addEventListener('change', changed);
    retry.addEventListener('click', () => {
      if (!host.hasAttribute('data-dirty') || confirm(c.discard)) void load();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      event.stopPropagation();
      if (host.hasAttribute('aria-busy') || save.disabled) return;
      const draft = read(form);
      const issue = validate(draft, data);
      if (issue) return problem(issue);
      if (!controls.approve(draft)) return;
      const payload = { version: data.version, ...draft };
      const fingerprint = JSON.stringify(payload);
      if (last?.fingerprint !== fingerprint) last = { fingerprint, operation: crypto.randomUUID() };
      error.hidden = true;
      host.setAttribute('aria-busy', 'true');
      for (const control of form.elements) control.disabled = true;
      try {
        const result = await api(path, { method: 'PUT', payload, operation: last.operation, signal });
        if (signal.aborted) return;
        edit(result);
        host.querySelector('summary').focus({ preventScroll: true });
        notify(c.saved);
      } catch (err) {
        if (signal.aborted) return;
        if (err.status === 401) return sessionExpired();
        const unknown = !err.status || err.status >= 500;
        retry.hidden = !unknown && err.status !== 409 && err.status !== 400;
        problem(err.status === 409 ? c.conflict : unknown ? c.unknown
          : err.status === 400 && lang() === 'ja' ? err.message : c.saveError);
      } finally {
        host.removeAttribute('aria-busy');
        if (form.isConnected) {
          for (const control of form.elements) control.disabled = false;
          sync();
        }
      }
    });
  }

  async function load() {
    summary.textContent = c.loading;
    host.removeAttribute('data-dirty');
    body.replaceChildren();
    try {
      const data = await api(path, { signal });
      if (!signal.aborted) edit(data);
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401) return sessionExpired();
      summary.textContent = c.failed;
      body.innerHTML = `<div class="padded"><button type="button" class="button secondary">${c.retry}</button></div>`;
      body.querySelector('button').addEventListener('click', load, { once: true });
    }
  }
  void load();
}
