// Stage 2 SLA views. Rendering-only: app.js owns routes, fetches and
// idempotency. Every value returned by the API or entered by a user is escaped
// before it reaches innerHTML.
import { HOLIDAY_CSV_DOWNLOAD_URL, HOLIDAY_CSV_URL } from './holiday-csv.js';
import { escape as e, getLanguage, icon, number, options, time } from './ui.js';
import { errorSlot, empty } from './views/common.js';

const copy = {
  ja: {
    title: 'SLA・ルーティング',
    intro: '可視チケットの応答・解決期限、一時停止、警告履歴を確認します。管理者は営業日・休日とカテゴリ別ルートを更新できます。',
    openAlerts: '未確認の警告',
    overdue: '超過',
    escalation: 'エスカレーション',
    dueSoon: '期限前',
    alerts: 'SLA 警告',
    noAlerts: '現在の条件に該当する警告はありません。',
    latest: '最新の100件を表示しています。',
    state: '表示',
    open: '未確認',
    all: 'すべて',
    filter: '絞り込む',
    scan: 'アラートを再評価',
    scanDone: 'SLA アラートを再評価しました。',
    settings: 'SLA 設定',
    calendar: 'SLA カレンダー',
    calendarIntro: '営業時間・休日・通知のしきい値を更新します。変更は新しいチケットから適用されます。',
    businessDays: '営業曜日',
    start: '開始時刻',
    end: '終了時刻',
    holidays: '休日',
    holidaysHint: 'YYYY-MM-DD を1行に1件入力します。',
    holidayCsv: '内閣府 祝日CSVの取り込み',
    holidayCsvHint: '公式CSVを選択すると、入力済みの休日と重複を除いて統合します。内容を確認して保存してください。',
    holidayCsvOfficial: '内閣府「国民の祝日」公式サイト（外部リンク）',
    holidayCsvDownload: '公式CSV（syukujitsu.csv）',
    holidayCsvFile: 'CSVファイル',
    holidayCsvResult: '{file} から {added}件追加しました（重複 {duplicates}件、無効 {invalid}件）。内容を確認して保存してください。',
    holidayCsvInvalidLines: '無効な行: {lines}',
    holidayCsvEmpty: '取り込める祝日がありませんでした。日付の形式を確認してください。',
    holidayCsvReadError: 'CSVを読み取れませんでした。文字コードまたは形式を確認してください。',
    yearEndClosure: '年末年始（12/29〜1/3）を毎年休日にする',
    yearEndClosureHint: '有効にすると、このカレンダー改訂を参照する計算で12月29日から1月3日を毎年休日として扱います。',
    yearEndClosureValue: '年末年始の自動休日',
    enabled: '有効',
    disabled: '無効',
    alertLead: '期限前通知（分）',
    escalationAfter: 'エスカレーション猶予（分）',
    escalationGroup: 'エスカレーション先',
    none: 'なし',
    save: '保存',
    categoryRoutes: 'カテゴリ別ルート',
    routeIntro: '新規起票時にカテゴリから担当グループを決める基準です。',
    priorityPolicies: '優先度別目標',
    policyIntro: '優先度ごとの初回応答・解決目標（営業分）です。',
    category: 'カテゴリ',
    group: '担当グループ',
    active: '有効',
    inactive: '無効',
    version: '版',
    openTicket: 'チケットを開く',
    kind: '警告',
    target: '対象',
    ticket: 'チケット',
    due: '期限',
    remaining: '残り',
    overdueMinutes: '超過',
    createdAt: '検出',
    acknowledged: '確認済み',
    targetFirst: '初回応答',
    targetResolution: '解決',
    kindDueSoon: '期限前',
    kindOverdue: '超過',
    kindEscalation: 'エスカレーション',
    statusRunning: '対応中',
    statusPaused: '一時停止',
    statusOverdue: '超過',
    statusMet: '達成',
    statusMissed: '期限超過で完了',
    used: '経過',
    targetSuffix: '目標',
    pauseHistory: '一時停止履歴',
    noPauses: '一時停止はありません。',
    pauseNow: '停止中',
    alertHistory: '警告履歴',
    noAlertHistory: 'このチケットの警告はまだありません。',
    scanTicket: 'アラートを再評価',
    routeTicket: 'カテゴリルートを適用',
    routed: 'カテゴリ別ルートを適用しました。',
    alreadyRouted: 'すでにカテゴリ別ルートの担当グループです。',
    routeUnavailable: 'このカテゴリのルートは無効です。',
    updated: 'SLA 設定を更新しました。',
    readOnly: '設定の変更は管理者だけが行えます。',
    firstResponse: '初回応答',
    resolution: '解決',
    paused: '一時停止中',
    running: '対応中',
    completed: '完了',
    firstWaived: '依頼者が自己解決（対象外）',
    firstUnrecorded: '記録なし',
    guidanceWaived: '担当部門の案内で自動解決（対象外）',
    notResponded: '未応答',
    notResolved: '未解決',
    businessDaysValue: '営業日',
    holidaysValue: '休日',
    priority: '優先度',
    targetMinutes: '初回応答 / 解決（分）',
    policySaved: '優先度別目標を更新しました。',
    routeSaved: 'カテゴリ別ルートを更新しました。',
  },
  en: {
    title: 'SLA & routing',
    intro: 'Review response and resolution deadlines, pauses and alert history for tickets you can see. Administrators can update the business calendar and category routes.',
    openAlerts: 'Open alerts',
    overdue: 'Overdue',
    escalation: 'Escalation',
    dueSoon: 'Due soon',
    alerts: 'SLA alerts',
    noAlerts: 'No alerts match the current filter.',
    latest: 'Showing the latest 100.',
    state: 'View',
    open: 'Open',
    all: 'All',
    filter: 'Filter',
    scan: 'Rescan alerts',
    scanDone: 'SLA alerts were re-evaluated.',
    settings: 'SLA settings',
    calendar: 'SLA calendar',
    calendarIntro: 'Update business hours, holidays and notification thresholds. Changes apply to new tickets.',
    businessDays: 'Business days',
    start: 'Start time',
    end: 'End time',
    holidays: 'Holidays',
    holidaysHint: 'Enter one YYYY-MM-DD date per line.',
    holidayCsv: 'Import Cabinet Office holiday CSV',
    holidayCsvHint: 'Choose the official CSV to merge its dates with the holidays already entered. Review the result, then save.',
    holidayCsvOfficial: 'Cabinet Office national holidays (official site, external link)',
    holidayCsvDownload: 'Official CSV (syukujitsu.csv)',
    holidayCsvFile: 'CSV file',
    holidayCsvResult: 'Added {added} dates from {file} ({duplicates} duplicates, {invalid} invalid). Review the result, then save.',
    holidayCsvInvalidLines: 'Invalid lines: {lines}',
    holidayCsvEmpty: 'The CSV did not contain any importable holiday dates. Check the date format.',
    holidayCsvReadError: 'The CSV could not be read. Check its encoding and format.',
    yearEndClosure: 'Treat December 29 through January 3 as holidays every year',
    yearEndClosureHint: 'When enabled, calculations using this calendar revision treat December 29 through January 3 as holidays in every year.',
    yearEndClosureValue: 'Recurring year-end closure',
    enabled: 'Enabled',
    disabled: 'Disabled',
    alertLead: 'Due-soon lead (minutes)',
    escalationAfter: 'Escalation grace (minutes)',
    escalationGroup: 'Escalation group',
    none: 'None',
    save: 'Save',
    categoryRoutes: 'Category routes',
    routeIntro: 'The default assignment group for new tickets in each category.',
    priorityPolicies: 'Priority targets',
    policyIntro: 'First response and resolution targets in business minutes for each priority.',
    category: 'Category',
    group: 'Assignment group',
    active: 'Active',
    inactive: 'Inactive',
    version: 'Version',
    openTicket: 'Open ticket',
    kind: 'Alert',
    target: 'Target',
    ticket: 'Ticket',
    due: 'Due',
    remaining: 'Remaining',
    overdueMinutes: 'Overdue',
    createdAt: 'Detected',
    acknowledged: 'Acknowledged',
    targetFirst: 'First response',
    targetResolution: 'Resolution',
    kindDueSoon: 'Due soon',
    kindOverdue: 'Overdue',
    kindEscalation: 'Escalation',
    statusRunning: 'Running',
    statusPaused: 'Paused',
    statusOverdue: 'Overdue',
    statusMet: 'Met',
    statusMissed: 'Missed',
    used: 'Used',
    targetSuffix: 'target',
    pauseHistory: 'Pause history',
    noPauses: 'No pauses.',
    pauseNow: 'Paused now',
    alertHistory: 'Alert history',
    noAlertHistory: 'No alerts recorded for this ticket yet.',
    scanTicket: 'Rescan alerts',
    routeTicket: 'Apply category route',
    routed: 'Applied the category route.',
    alreadyRouted: 'Already assigned to the category route group.',
    routeUnavailable: 'The route for this category is inactive.',
    updated: 'SLA settings were updated.',
    readOnly: 'Only administrators can change these settings.',
    firstResponse: 'First response',
    resolution: 'Resolution',
    paused: 'Paused',
    running: 'Running',
    completed: 'Completed',
    firstWaived: 'Not applicable (self-resolved)',
    firstUnrecorded: 'Not recorded',
    guidanceWaived: 'Not applicable (department contact delivered)',
    notResponded: 'No response yet',
    notResolved: 'Not resolved',
    businessDaysValue: 'Business days',
    holidaysValue: 'Holidays',
    priority: 'Priority',
    targetMinutes: 'First response / resolution (minutes)',
    policySaved: 'Priority targets were updated.',
    routeSaved: 'The category route was updated.',
  },
};

function l(key, values) {
  const language = getLanguage() === 'en' ? 'en' : 'ja';
  let value = (copy[language] ?? copy.ja)[key] ?? copy.ja[key] ?? key;
  if (values) {
    for (const [name, replacement] of Object.entries(values)) {
      value = value.split('{' + name + '}').join(String(replacement));
    }
  }
  return value;
}

const categoryLabel = {
  account: 'アカウント', device: 'デバイス', network: 'ネットワーク',
  software: 'ソフトウェア', other: 'その他',
};
const categoryLabelEn = {
  account: 'Account', device: 'Device', network: 'Network', software: 'Software', other: 'Other',
};
const targetLabel = { first_response: 'targetFirst', resolution: 'targetResolution' };
const targetStatus = {
  running: 'statusRunning', paused: 'statusPaused', overdue: 'statusOverdue',
  met: 'statusMet', missed: 'statusMissed',
};
const alertKind = { due_soon: 'kindDueSoon', overdue: 'kindOverdue', escalation: 'kindEscalation' };
const alertTone = { due_soon: 'pending', overdue: 'open', escalation: 'rejected' };
const statusTone = { running: 'pending', paused: 'pending', overdue: 'open', met: 'resolved', missed: 'open' };
const weekdayLabels = ['日', '月', '火', '水', '木', '金', '土'];
const weekdayLabelsEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function weekday(value) {
  return (getLanguage() === 'en' ? weekdayLabelsEn : weekdayLabels)[Number(value)] ?? String(value);
}

function minutes(value) {
  const total = Math.max(0, Math.round(Number(value) || 0));
  if (total < 60) return `${total}${getLanguage() === 'en' ? ' min' : '分'}`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (getLanguage() === 'en') return rest ? `${hours}h ${rest}m` : `${hours}h`;
  return rest ? `${hours}時間${rest}分` : `${hours}時間`;
}

function labelCategory(value) {
  return getLanguage() === 'en'
    ? (categoryLabelEn[value] ?? String(value))
    : (categoryLabel[value] ?? String(value));
}

function metric(label, value, glyph, tone) {
  return `<div class="metric card"><div class="metric-icon ${tone}">${icon(glyph)}</div>
    <div><span>${e(label)}</span><strong>${e(value ?? 0)}</strong></div></div>`;
}

function statusBadge(status) {
  return `<span class="badge ${e(statusTone[status] ?? '')}"><i></i>${e(l(targetStatus[status] ?? status))}</span>`;
}

function targetState(target) {
  const pieces = [statusBadge(target.status)];
  if (target.status === 'overdue') pieces.push(`<span class="urgent">${e(l('overdueMinutes'))} ${e(minutes(target.overdueMinutes))}</span>`);
  else if (target.completedAt === null) pieces.push(`<span class="muted">${e(l('remaining'))} ${e(minutes(target.remainingMinutes))}</span>`);
  pieces.push(`<span class="muted">${e(l('used'))} ${e(minutes(target.usedMinutes))} / ${e(l('targetSuffix'))} ${e(minutes(target.targetMinutes))}</span>`);
  return pieces.join(' ');
}

function overallStatus(sla, terminal = false) {
  if (sla.paused) return 'paused';
  const firstNotApplicable = sla.firstResponse.status === 'not_applicable';
  const firstUnrecorded = terminal && !firstNotApplicable && sla.firstResponse.completedAt === null;
  const firstOverdue = !firstUnrecorded && !firstNotApplicable &&
    (sla.firstResponse.status === 'overdue' || sla.firstResponse.status === 'missed');
  const resolutionMissed = sla.resolution.status === 'missed' && sla.resolution.completedAt !== null;
  const resolutionOverdue = sla.resolution.status === 'overdue';
  if (terminal && resolutionMissed) return 'missed';
  if (firstOverdue || resolutionOverdue || resolutionMissed) return 'overdue';
  if ((firstUnrecorded || firstNotApplicable || sla.firstResponse.status === 'met') &&
      sla.resolution.status === 'met') return 'met';
  return 'running';
}

function alertRows(alerts) {
  if (!alerts.length) return empty(l('noAlertHistory'));
  return `<div class="ticket-table"><table class="stack-table">
    <thead><tr><th scope="col">${e(l('kind'))}</th><th scope="col">${e(l('target'))}</th><th scope="col">${e(l('due'))}</th><th scope="col">${e(l('remaining'))} / ${e(l('overdueMinutes'))}</th><th scope="col">${e(l('createdAt'))}</th></tr></thead>
    <tbody>${alerts.map((alert) => `<tr>
      <td data-label="${e(l('kind'))}"><span class="badge ${e(alertTone[alert.kind] ?? '')}"><i></i>${e(l(alertKind[alert.kind] ?? alert.kind))}</span></td>
      <td data-label="${e(l('target'))}">${e(l(targetLabel[alert.target] ?? alert.target))}</td>
      <td data-label="${e(l('due'))}">${time(alert.due_at)}</td>
      <td data-label="${e(l('remaining'))} / ${e(l('overdueMinutes'))}">${alert.kind === 'due_soon' ? e(minutes(alert.remaining_minutes)) : e(minutes(alert.overdue_minutes))}</td>
      <td data-label="${e(l('createdAt'))}">${time(alert.created_at)}${alert.acknowledged_at ? ` · <span class="muted">${e(l('acknowledged'))}</span>` : ''}</td>
    </tr>`).join('')}</tbody></table></div>`;
}

export function slaPanel(sla, alerts = [], user = {}, guided = false, ticketStatus = '') {
  if (!sla) return '';
  if (typeof guided === 'string' && !ticketStatus) {
    ticketStatus = guided;
    guided = false;
  }
  const staff = user.role !== 'requester';
  const statusName = typeof ticketStatus === 'string' ? ticketStatus : (ticketStatus?.status ?? '');
  const terminal = ['resolved', 'closed'].includes(statusName);
  const waived = sla.firstResponse.status === 'not_applicable';
  const firstUnrecorded = terminal && !waived && sla.firstResponse.completedAt === null;
  const overall = overallStatus(sla, terminal);
  const actions = staff ? `<div class="tools">
      <button class="button secondary" type="button" data-action="sla-scan-ticket" data-id="${e(sla.ticketId)}">${e(l('scanTicket'))}</button>
      ${sla.canManage ? `<button class="button secondary" type="button" data-action="sla-route-ticket" data-id="${e(sla.ticketId)}">${e(l('routeTicket'))}</button>` : ''}
    </div>` : '';
  const pauses = sla.pendingPeriods ?? [];
  const pauseBody = pauses.length
    ? `<section class="section"><h3>${e(l('pauseHistory'))}</h3><ol class="approval-history">${pauses.map((pause) => `<li><strong>${time(pause.startedAt)}</strong>
        → ${pause.endedAt ? time(pause.endedAt) : `<span class="urgent">${e(l('pauseNow'))}</span>`}</li>`).join('')}</ol></section>`
    : `<details class="section sla-diagnostic"><summary>${e(l('pauseHistory'))}</summary><p class="muted">${e(l('noPauses'))}</p></details>`;
  const alertSection = alerts.length
    ? `<section class="section"><h3>${e(l('alertHistory'))}</h3>${alertRows(alerts)}</section>`
    : `<details class="section sla-diagnostic"><summary>${e(l('alertHistory'))}</summary>${alertRows(alerts)}</details>`;
  const firstResponseLine = waived ? e(l(guided ? 'guidanceWaived' : 'firstWaived'))
    : firstUnrecorded ? e(l('firstUnrecorded'))
    : sla.firstResponse.completedAt ? time(sla.firstResponse.completedAt) : e(l('notResponded'));
  const firstResponseTarget = waived ? ''
    : firstUnrecorded
      ? `<dt>${e(l('targetFirst'))}</dt><dd><span class="muted">${e(l('firstUnrecorded'))}</span></dd>`
      : `<dt>${e(l('targetFirst'))}</dt><dd>${time(sla.firstResponse.dueAt)} ${targetState(sla.firstResponse)}</dd>`;
  return `<section class="card padded" data-sla-status="${e(overall)}" data-sla-ticket="${e(sla.ticketId)}">
    <h2>SLA</h2>
    <div class="detail-meta">${statusBadge(overall)}
      <span>P${e(sla.priority)}</span>
      <span>${e(l('firstResponse'))}: ${firstResponseLine}</span>
      <span>${e(l('resolution'))}: ${sla.resolution.completedAt ? time(sla.resolution.completedAt) : e(l('notResolved'))}</span>
    </div>
    <dl class="props">
      ${firstResponseTarget}
      <dt>${e(l('targetResolution'))}</dt><dd>${time(sla.resolution.dueAt)} ${targetState(sla.resolution)}</dd>
      <dt>${e(l('paused'))}</dt><dd>${sla.paused ? e(l('pauseNow')) : e(l('none'))}</dd>
      <dt>${e(l('alertLead'))}</dt><dd>${e(minutes(sla.alertLeadMinutes))}</dd>
    </dl>
    ${actions}
    ${pauseBody}
    ${alertSection}
  </section>`;
}

export const renderTicketSla = slaPanel;
export const ticketSlaPanel = slaPanel;

function settingRow(id, title, subtitle) {
  return `<button type="button" class="row operation-row" data-open="${e(id)}" data-row-id="${e(id)}" aria-controls="item-detail">
    <span class="normal" aria-hidden="true">◇</span>
    <span class="operation-info"><strong>${e(title)}</strong><small>${e(subtitle)}</small></span>
  </button>`;
}

function filterForm(current) {
  return `<form id="sla-filters" class="filters">
    <label>${e(l('state'))}<select name="state">${options({ open: l('open'), all: l('all') }, current)}</select></label>
    <button class="button secondary" type="submit">${e(l('filter'))}</button>
  </form>`;
}

function alertsCard(alerts, truncated) {
  return `<section class="card">
    <div class="card-heading"><h2>${e(l('alerts'))}</h2></div>
    ${alerts.length ? `<div class="ticket-table"><table class="stack-table">
      <thead><tr><th scope="col">${e(l('kind'))}</th><th scope="col">${e(l('target'))}</th><th scope="col">${e(l('ticket'))}</th><th scope="col">${e(l('due'))}</th><th scope="col">${e(l('remaining'))} / ${e(l('overdueMinutes'))}</th><th scope="col">${e(l('createdAt'))}</th></tr></thead>
      <tbody>${alerts.map((alert) => `<tr>
        <td><span class="badge ${e(alertTone[alert.kind] ?? '')}"><i></i>${e(l(alertKind[alert.kind] ?? alert.kind))}</span></td>
        <td data-label="${e(l('target'))}">${e(l(targetLabel[alert.target] ?? alert.target))}</td>
        <td><a href="#tickets?id=${e(alert.ticket_id)}">${number(alert.number)}</a><br><small>${e(alert.title)}</small></td>
        <td data-label="${e(l('due'))}">${time(alert.due_at)}</td>
        <td data-label="${e(l('remaining'))} / ${e(l('overdueMinutes'))}">${alert.kind === 'due_soon' ? e(minutes(alert.remaining_minutes)) : e(minutes(alert.overdue_minutes))}</td>
        <td data-label="${e(l('createdAt'))}">${time(alert.created_at)}${alert.acknowledged_at ? ` · <span class="muted">${e(l('acknowledged'))}</span>` : ''}</td>
      </tr>`).join('')}</tbody></table></div>` : empty(l('noAlerts'))}
    ${truncated ? `<p class="muted limit">${e(l('latest'))}</p>` : ''}
  </section>`;
}

function calendarSummary(settings) {
  const days = (settings.business_days ?? []).map(weekday).join(' ');
  return `<dl class="props">
    <dt>${e(l('businessDaysValue'))}</dt><dd>${e(days)}</dd>
    <dt>${e(l('start'))} / ${e(l('end'))}</dt><dd>${e(settings.start)} – ${e(settings.end)}</dd>
    <dt>${e(l('holidaysValue'))}</dt><dd>${e((settings.holidays ?? []).join(', ') || l('none'))}</dd>
    <dt>${e(l('yearEndClosureValue'))}</dt><dd>${e(settings.year_end_closure ? l('enabled') : l('disabled'))}</dd>
    <dt>${e(l('alertLead'))}</dt><dd>${e(minutes(settings.alert_lead_minutes))}</dd>
    <dt>${e(l('escalationAfter'))}</dt><dd>${e(minutes(settings.escalation_after_minutes))}</dd>
  </dl>`;
}

export function slaPage(data, params, user = {}) {
  const open = data.openAlerts ?? [];
  const alerts = data.alerts ?? [];
  const settings = data.settings ?? {};
  const routes = settings.routes ?? [];
  const currentState = params.get('state') === 'all' ? 'all' : 'open';
  const counts = {
    open: open.length,
    overdue: open.filter((alert) => alert.kind === 'overdue').length,
    escalation: open.filter((alert) => alert.kind === 'escalation').length,
    dueSoon: open.filter((alert) => alert.kind === 'due_soon').length,
  };
  const actions = user.role !== 'requester'
    ? `<button class="button secondary" type="button" data-action="sla-scan">${e(l('scan'))}</button>` : '';
  const settingsBody = user.role === 'admin'
    ? `<section class="card padded list">
        <h2>${e(l('settings'))}</h2>
        ${settingRow('calendar', l('calendar'), (settings.business_days ?? []).map(weekday).join(' ') + ' · ' + (settings.start ?? '') + '–' + (settings.end ?? ''))}
        ${routes.map((route) => settingRow('route/' + route.category, l('categoryRoutes') + ' · ' + labelCategory(route.category), route.group_name + (route.active ? '' : ' · ' + l('inactive')))).join('')}
        ${settingRow('policies', l('priorityPolicies'), (settings.policies ?? []).map((policy) => 'P' + policy.priority).join(' '))}
      </section>`
    : `<section class="card padded"><h2>${e(l('settings'))}</h2>${calendarSummary(settings)}
        <p class="muted">${e(l('readOnly'))}</p></section>`;
  return `<div class="page-heading"><div><h1>${e(l('title'))}</h1><p>${e(l('intro'))}</p></div><div class="form-actions">${actions}</div></div>
    <div class="metrics">
      ${metric(l('openAlerts'), counts.open, 'inbox', 'blue')}
      ${metric(l('overdue'), counts.overdue, 'clock', 'amber')}
      ${metric(l('escalation'), counts.escalation, 'arrow', 'violet')}
      ${metric(l('dueSoon'), counts.dueSoon, 'check', 'mint')}
    </div>
    ${filterForm(currentState)}
    ${alertsCard(alerts, data.truncated)}
    ${settingsBody}`;
}

export function calendarForm(settings = {}, groups = []) {
  const days = new Set(settings.business_days ?? []);
  const groupMap = Object.fromEntries(groups.map((group) => [group.id, group.name]));
  const holidays = (settings.holidays ?? []).join('\n');
  return `<form id="sla-calendar" class="form-stack" data-version="${e(settings.version ?? 1)}">
    <p class="muted">${e(l('calendarIntro'))}</p>
    <fieldset><legend>${e(l('businessDays'))}</legend>
      <div class="check-list">${[1,2,3,4,5,6,0].map((day) => `<label><input type="checkbox" name="businessDays" value="${day}"${days.has(day) ? ' checked' : ''}> ${e(weekday(day))}</label>`).join('')}</div>
    </fieldset>
    <div class="form-grid">
      <label>${e(l('start'))}<input type="time" name="start" required value="${e(settings.start ?? '09:00')}"></label>
      <label>${e(l('end'))}<input type="time" name="end" required value="${e(settings.end ?? '17:30')}"></label>
    </div>
    <label>${e(l('holidays'))}<textarea name="holidays" rows="8" maxlength="200000" placeholder="${e(l('holidaysHint'))}">${e(holidays)}</textarea></label>
    <p class="muted">${e(l('holidaysHint'))}</p>
    <div class="holiday-import">
      <label for="sla-holiday-csv">${e(l('holidayCsvFile'))}
        <input id="sla-holiday-csv" type="file" name="holidayCsv" accept=".csv,text/csv">
      </label>
      <p class="muted">${e(l('holidayCsvHint'))}
        <a href="${e(HOLIDAY_CSV_URL)}" target="_blank" rel="noopener noreferrer">${e(l('holidayCsvOfficial'))}</a>
        · <a href="${e(HOLIDAY_CSV_DOWNLOAD_URL)}" target="_blank" rel="noopener noreferrer">${e(l('holidayCsvDownload'))}</a>
      </p>
      <p class="form-status" data-holiday-import-status role="status" hidden></p>
    </div>
    <label class="check"><input type="checkbox" name="yearEndClosure" value="true"${settings.year_end_closure ? ' checked' : ''}> ${e(l('yearEndClosure'))}</label>
    <p class="muted">${e(l('yearEndClosureHint'))}</p>
    <div class="form-grid">
      <label>${e(l('alertLead'))}<input type="number" name="alertLeadMinutes" min="0" max="525600" required value="${e(settings.alert_lead_minutes ?? 30)}"></label>
      <label>${e(l('escalationAfter'))}<input type="number" name="escalationAfterMinutes" min="0" max="525600" required value="${e(settings.escalation_after_minutes ?? 0)}"></label>
    </div>
    <label>${e(l('escalationGroup'))}<select name="escalationGroupId">${options(groupMap, settings.escalation_group_id ?? '', l('none'))}</select></label>
    ${errorSlot}<div class="form-actions"><button class="button primary">${e(l('save'))}</button></div>
  </form>`;
}

export function holidayImportMessage({ file = '', added = 0, duplicates = 0, invalid = [] } = {}) {
  const summary = l('holidayCsvResult', {
    file, added, duplicates, invalid: invalid.length,
  });
  if (!invalid.length) return summary;
  const lines = invalid.slice(0, 3).map((entry) => entry.line).join(', ');
  return summary + ' ' + l('holidayCsvInvalidLines', { lines });
}

export function holidayImportError(reason) {
  return l(reason === 'empty' ? 'holidayCsvEmpty' : 'holidayCsvReadError');
}

export function routeForm(route = {}, groups = []) {
  const groupMap = Object.fromEntries(groups.map((group) => [group.id, group.name]));
  return `<form id="sla-route" class="form-stack" data-category="${e(route.category ?? '')}" data-version="${e(route.version ?? 1)}">
    <h2>${e(l('categoryRoutes'))} · ${e(labelCategory(route.category ?? ''))}</h2>
    <p class="muted">${e(l('routeIntro'))}</p>
    <dl class="props"><dt>${e(l('category'))}</dt><dd>${e(labelCategory(route.category ?? ''))}</dd>
      <dt>${e(l('version'))}</dt><dd>${e(route.version ?? 1)}</dd></dl>
    <label>${e(l('group'))}<select name="groupId">${options(groupMap, route.group_id ?? '')}</select></label>
    <label class="check"><input type="checkbox" name="active" value="true"${route.active !== false ? ' checked' : ''}> ${e(l('active'))}</label>
    ${errorSlot}<div class="form-actions"><button class="button primary">${e(l('save'))}</button></div>
  </form>`;
}

export function policyForms(policies = []) {
  return `<div class="detail-stack">${policies.map((policy) => `<form id="sla-policy-${e(policy.priority)}" class="form-stack card padded" data-priority="${e(policy.priority)}" data-version="${e(policy.policy_revision ?? 1)}">
    <h2>${e(l('priority'))} P${e(policy.priority)}</h2>
    <p class="muted">${e(l('policyIntro'))}</p>
    <div class="form-grid">
      <label>${e(l('firstResponse'))}<input type="number" name="firstResponseMinutes" min="1" max="525600" required value="${e(policy.first_response_minutes)}"></label>
      <label>${e(l('resolution'))}<input type="number" name="resolutionMinutes" min="1" max="525600" required value="${e(policy.resolution_minutes)}"></label>
    </div>
    <label class="check"><input type="checkbox" name="active" value="true"${policy.active ? ' checked' : ''}> ${e(l('active'))}</label>
    ${errorSlot}<div class="form-actions"><button class="button primary">${e(l('save'))}</button></div>
  </form>`).join('')}</div>`;
}
