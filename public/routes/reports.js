/**
 * Stage 5 operations report screen.
 *
 * GET /api/v1/reports already returns the persisted SLA snapshot, MTTR and
 * category/group/assignee breakdowns. The reporting component is lazy-loaded
 * only for this route; the filter values are converted to ISO timestamps and
 * sent back through the normal HTTP API.
 */
import { api, closeDetail, notify, setHash, showDetail, state } from '../core.js';
import { categories, escape as e, getLanguage, t } from '../ui.js';
import { localizeOperations } from '../operations-labels.js';
import { header } from '../views/common.js';

const MIN_REPORT_TIME = '1970-01-01T00:00:00.000Z';
const MAX_REPORT_TIME = '9999-12-31T23:59:59.999Z';

let uiPromise;
let optionsPromise;
let monthlyPromise;

/** The monthly report view (src/surveys.ts), loaded only for #reports?view=monthly. */
function monthlyUi() {
  monthlyPromise ??= import('../views/monthly-report.js');
  return monthlyPromise;
}

function reportsTabs(view) {
  const tab = (name, href, label) => `<a href="${href}"${view === name ? ' aria-current="page"' : ''}>${e(t(label))}</a>`;
  const staff = ['admin','agent'].includes(state.user?.role);
  const monthly = state.user?.company && state.auditor?.granted ? '' : tab('monthly', '#reports?view=monthly', '月次レポート');
  const assist = staff ? tab('assist', '#reports?view=assist', 'AI 効果レポート') : '';
  const hub = staff && state.auditor?.granted === false ? `<a class="button secondary ai-hub-link" href="#assist">${e(t('AI 運用ハブ →'))}</a>` : '';
  return `<div class="reports-tabs"><nav class="tabs" aria-label="${e(t('レポート'))}">${tab('sla', '#reports', '期間の集計')}${monthly}${assist}</nav>${hub}</div>`;
}

function opsTabs(view) {
  const tab = (name, href, label) => `<a href="${href}"${view === name ? ' aria-current="page"' : ''}>${e(t(label))}</a>`;
  const admin = state.user?.role === 'admin';
  const staff = ['admin','agent'].includes(state.user?.role);
  if (state.user?.company && state.user?.incident_intake) {
    return `<nav class="tabs" aria-label="${e(t('AI 運用'))}">${
      tab('overview', '#assist', '概要・モード')
    }${staff ? tab('gaps', '#reports?view=gaps', 'ナレッジ改善') : ''}</nav>`;
  }
  return `<nav class="tabs" aria-label="${e(t('AI 運用'))}">${
    admin ? tab('overview', '#assist', '概要・モード') : ''
  }${admin ? tab('shadow', '#reports?view=shadow', 'シャドーモード') : ''}${
    admin ? tab('improvement', '#reports?view=improvement', '判断差と限定運用') : ''
  }${admin ? tab('monitor', '#reports?view=monitor', 'AI 運用品質') : ''}${
    admin ? tab('quality', '#reports?view=quality', 'AI 品質評価') : ''
  }${staff ? tab('gaps', '#reports?view=gaps', 'ナレッジ改善') : ''}</nav>`;
}

function reportUi() {
  uiPromise ??= import('../governance-ui.js');
  return uiPromise;
}

function isAbort(error) {
  return state.signal.aborted || error?.name === 'AbortError';
}

function localInput(value) {
  if (!value) return '';
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.getUTCFullYear() > 9000) return '';
  const pad = (number) => String(number).padStart(2, '0');
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}

function iso(value) {
  if (!value) return '';
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : '';
}

async function loadOptions(signal) {
  if (!optionsPromise) {
    optionsPromise = api('assignment-options', { signal }).catch((error) => {
      if (isAbort(error) || error.status === 401) throw error;
      return { groups: [], agents: [] };
    });
  }
  return optionsPromise;
}

function select(name, label, entries, selected, valueKey, labelKey) {
  return `<label>${e(t(label))}<select name="${e(name)}">
    <option value="">${e(t('すべて'))}</option>
    ${entries.map((entry) => `<option value="${e(entry[valueKey])}" ${String(entry[valueKey]) === String(selected) ? 'selected' : ''} data-no-i18n>${e(entry[labelKey] ?? entry[valueKey])}</option>`).join('')}
  </select></label>`;
}

export function slices(report) {
  return [
    ...(report.byAssignee ?? []).map((row) => ({
      kind: 'assignee', id: 'assignee:' + (row.assignee_id ?? ''), label: row.assignee_name ?? t('未割当'), row,
      filter: row.assignee_id ? { assigneeId: row.assignee_id } : {},
    })),
    ...(report.byGroup ?? []).map((row) => ({
      kind: 'group', id: 'group:' + (row.group_id ?? ''), label: row.group_name ?? t('未割当'), row,
      filter: row.group_id ? { groupId: row.group_id } : {},
    })),
    ...(report.byCategory ?? []).map((row) => ({
      kind: 'category', id: 'category:' + (row.category ?? ''), label: t(categories[row.category] ?? row.category), row,
      filter: row.category ? { category: row.category } : {},
    })),
  ];
}

const reportFilterKeys = [['group_id', 'groupId'], ['assignee_id', 'assigneeId'], ['category', 'category']];

/**
 * Build the canonical report query from the filters the API actually applied.
 * The unassigned bucket has no query representation in GET /reports (an empty
 * assigneeId means "all"), so it deliberately has no drilldown link.
 */
export function sliceFilterHash(report, slice) {
  const selected = Object.entries(slice.filter ?? {}).find(([, value]) => value);
  if (!selected) return '';
  const search = new URLSearchParams();
  for (const key of ['from', 'to']) {
    const value = report.filters?.[key];
    if (!value || value === MIN_REPORT_TIME || value === MAX_REPORT_TIME) continue;
    search.set(key, value);
  }
  for (const [source, target] of reportFilterKeys) {
    const value = report.filters?.[source];
    if (value) search.set(target, value);
  }
  search.set(selected[0], selected[1]);
  return '#reports' + (search.size ? '?' + search : '');
}

function achievementText(target) {
  return Number(target?.denominator ?? 0) > 0
    ? `${Number(target?.achievement_percent ?? 0)}%`
    : t('母数0件');
}

function reportTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() > 9000) return String(value);
  const parts = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const pick = (type) => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('year')}/${pick('month')}/${pick('day')} ${pick('hour')}:${pick('minute')}`;
}

export function reportPeriod(filters = {}) {
  const from = filters?.from ?? '';
  const to = filters?.to ?? '';
  const english = getLanguage() === 'en';
  const openFrom = !from || from === MIN_REPORT_TIME;
  const openTo = !to || to === MAX_REPORT_TIME;
  if (openFrom && openTo) return english ? 'All time' : '全期間';
  const start = openFrom ? '' : reportTime(from);
  const end = openTo ? '' : reportTime(to);
  if (english) {
    if (openFrom) return `Until ${end}`;
    if (openTo) return `From ${start}`;
    return `${start} – ${end}`;
  }
  if (openFrom) return `〜 ${end}`;
  if (openTo) return `${start} 〜`;
  return `${start} 〜 ${end}`;
}

export function sliceDetail(report, slice) {
  const row = slice.row;
  const first = row.first_response ?? {};
  const resolution = row.resolution ?? {};
  const drilldown = sliceFilterHash(report, slice);
  return `<div class="report-slice">
    <p class="muted">${e(t('集計期間'))}: ${e(reportPeriod(report.filters))}</p>
    <dl class="props">
      <dt>${e(t('対象件数'))}</dt><dd>${e(row.count ?? row.target_count ?? 0)}</dd>
      <dt>${e(t('解決件数'))}</dt><dd>${e(row.resolved_count ?? 0)}</dd>
      <dt>${e(t('未解決'))}</dt><dd>${e(row.unresolved_count ?? 0)}</dd>
      <dt>${e(t('MTTR'))}</dt><dd>${row.mttr_hours == null ? '—' : e(row.mttr_hours) + ' ' + e(t('時間'))}</dd>
      <dt>${e(t('初回応答 SLA'))}</dt><dd>${e(first.met ?? 0)} / ${e(first.denominator ?? 0)} (${e(achievementText(first))})</dd>
      <dt>${e(t('解決 SLA'))}</dt><dd>${e(resolution.met ?? 0)} / ${e(resolution.denominator ?? 0)} (${e(achievementText(resolution))})</dd>
    </dl>
    ${drilldown ? `<a class="button secondary" href="${e(drilldown)}">${e(t('この条件で集計'))}</a>` : ''}
  </div>`;
}

export function sliceList(report) {
  const rows = slices(report);
  if (!rows.length) return '';
  return `<section class="card padded list"><h2>${e(t('担当・グループ・カテゴリ別の内訳'))}</h2>
    ${rows.map((slice) => `<button type="button" class="row operation-row" data-open="${e(slice.id)}" data-row-id="${e(slice.id)}">
      <span class="normal" aria-hidden="true">◇</span>
      <span class="operation-info"><strong>${e(slice.label)}</strong>
        <span class="operation-state">${e(slice.row.count ?? slice.row.target_count ?? 0)}${e(t('件'))}</span>
        <small>${e(t('初回応答'))} ${e(achievementText(slice.row.first_response))} · ${e(t('解決'))} ${e(achievementText(slice.row.resolution))} · ${e(t('MTTR'))} ${slice.row.mttr_hours == null ? '—' : e(slice.row.mttr_hours) + ' ' + e(t('時間'))}</small>
      </span></button>`).join('')}
  </section>`;
}

function filterForm(params, options) {
  return `<form id="report-filters" class="filters" aria-label="${e(t('レポートの条件'))}">
    <label>${e(t('開始'))}<input type="datetime-local" name="from" value="${e(localInput(params.get('from')))}"></label>
    <label>${e(t('終了'))}<input type="datetime-local" name="to" value="${e(localInput(params.get('to')))}"></label>
    ${select('groupId', '担当グループ', options.groups ?? [], params.get('groupId'), 'id', 'name')}
    ${select('assigneeId', '担当者', options.agents ?? [], params.get('assigneeId'), 'id', 'name')}
    <label>${e(t('カテゴリ'))}<select name="category"><option value="">${e(t('すべて'))}</option>
      ${Object.entries(categories).map(([key, label]) => `<option value="${e(key)}" ${params.get('category') === key ? 'selected' : ''}>${e(t(label))}</option>`).join('')}
    </select></label>
    <button class="button secondary" type="submit">${e(t('集計する'))}</button>
    <a class="button secondary" href="#reports">${e(t('条件を解除'))}</a>
  </form>`;
}

export async function render() {
  const { params, signal } = state;
  const companyIntake = Boolean(state.user?.company && state.user?.incident_intake);
  if (companyIntake && state.user?.role === 'admin' && !state.auditor?.granted
    && ['shadow', 'improvement', 'monitor', 'quality'].includes(params.get('view') ?? '')) {
    closeDetail(false);
    return header('AI 運用', '担当者コパイロットと自動対応の状態を確認します。') + opsTabs('overview') +
      `<section class="card padded" data-ai-company-notice>
        <h2>${e(t('自律自動返信・自動転送'))}</h2>
        <p>${e(t('会社別構造化受付モードでは自動返信・自動転送は無効です（担当者コパイロットが全チケットで動作します）。'))}</p>
        <p><a class="button secondary" href="#assist">${e(t('AI 運用に戻る'))}</a></p>
      </section>`;
  }
  if (params.get('view') === 'gaps' && ['admin','agent'].includes(state.user?.role) && !state.auditor?.granted) {
    closeDetail(false);
    const view = await import('../views/assist-gaps.js');
    if (signal.aborted) return null;
    return view.render(opsTabs('gaps'));
  }
  if (params.get('view') === 'monitor' && state.user?.role === 'admin' && !state.auditor?.granted) {
    closeDetail(false);
    const view = params.get('scope')==='effect' ? await import('../views/assist-reply-effect.js')
      : params.get('scope')==='normal' ? await import('../views/assist-reply-review.js')
      : await import('../views/assist-monitor.js');
    if (signal.aborted) return null;
    return view.render(opsTabs('monitor'));
  }
  if (params.get('view') === 'improvement' && state.user?.role === 'admin' && !state.auditor?.granted) {
    closeDetail(false);
    const view = await import('../views/assist-improvement.js');
    if (signal.aborted) return null;
    return view.render(opsTabs('improvement'));
  }
  if (params.get('view') === 'shadow' && state.user?.role === 'admin' && !state.auditor?.granted) {
    closeDetail(false);
    const shadow = await import('../views/assist-shadow.js');
    if (signal.aborted) return null;
    return shadow.render(opsTabs('shadow'));
  }
  if (params.get('view') === 'quality' && state.user?.role === 'admin' && !state.auditor?.granted) {
    closeDetail(false);
    const quality = await import('../views/assist-quality.js');
    if (signal.aborted) return null;
    return quality.render(opsTabs('quality'));
  }
  if (params.get('view') === 'assist' && ['admin','agent'].includes(state.user?.role)) {
    closeDetail(false);
    const assist = await import('../views/assist-report.js');
    if (signal.aborted) return null;
    return assist.render(reportsTabs('assist'));
  }
  if (params.get('view') === 'monthly') {
    closeDetail(false);
    const monthly = await monthlyUi();
    if (signal.aborted) return null;
    return monthly.render(reportsTabs('monthly'));
  }
  let options;
  try {
    options = await loadOptions(signal);
  } catch (error) {
    if (isAbort(error)) throw error;
    if (error.status === 401) throw error;
    options = { groups: [], agents: [] };
  }
  const search = new URLSearchParams();
  for (const key of ['from', 'to', 'groupId', 'assigneeId', 'category']) {
    if (params.get(key)) search.set(key, params.get(key));
  }
  let report;
  try {
    report = await api('reports' + (search.size ? '?' + search : ''), { signal });
  } catch (error) {
    if (isAbort(error)) throw error;
    if (error.status === 401) throw error;
    notify(error.message);
    return header('レポート', '閲覧できるチケットの集計です。') + filterForm(params, options);
  }
  if (signal.aborted) return null;
  const ui = await reportUi();
  if (signal.aborted) return null;
  const id = params.get('id');
  if (id) {
    const slice = slices(report).find((entry) => entry.id === id);
    if (slice) {
      showDetail({
        label: t('運用・レポート'),
        id: slice.id,
        title: slice.label,
        body: sliceDetail(report, slice),
      });
    } else {
      showDetail({
        label: t('運用・レポート'), id, title: t('集計の内訳'),
        body: `<div class="card padded"><p>${e(t('この内訳は現在の集計条件に含まれていません。'))}</p></div>`,
      });
    }
  } else {
    closeDetail(false);
  }
  return header('運用・レポート', 'SLA達成率、母数、平均解決時間を期間・担当グループ・担当者別に確認します。') +
    reportsTabs('sla') +
    filterForm(params, options) +
    (state.user?.company && ['agent','admin'].includes(state.user.role) && !state.auditor?.granted
      ? `<div class="filters">${['csv','details'].map((format, i) => {
          const query = new URLSearchParams(search);
          query.set('format', format);
          const labels = getLanguage() === 'en' ? ['Summary CSV','Ticket details CSV'] : ['集計CSV','チケット明細CSV'];
          return `<a class="button secondary" download href="/api/v1/reports?${e(query.toString())}">${labels[i]}</a>`;
        }).join('')}</div>` : '') +
    ui.renderOperationsReport(report) +
    sliceList(report);
}

export function submitForm(form, values) {
  if (form.classList.contains('reply-evaluation')) {
    void import('../views/assist-reply-effect.js').then(view => view.record(form,values));
    return true;
  }
  if (form.classList.contains('reply-review')) {
    void import('../views/assist-reply-review.js').then(view => view.record(form,values));
    return true;
  }
  if (form.classList.contains('assist-monitor')) {
    void import('../views/assist-monitor.js').then(view => view.review(form, values));
    return true;
  }
  if (form.classList.contains('assist-scope')) {
    void import('../views/assist-improvement.js').then(view => view.changeScope(form, values));
    return true;
  }
  if (form.id === 'shadow-mode') {
    void import('../views/assist-shadow.js').then(view => view.changeMode(form, values));
    return true;
  }
  if (form.id === 'assist-report-filters') {
    if (values.last30) {
      setHash('#reports?view=assist'+(values.source==='policy'?'&source=policy':''));
      return true;
    }
    const search = new URLSearchParams({ view:'assist' });
    for (const key of ['from','to','kind','provider','source']) if (values[key]) search.set(key, values[key]);
    setHash('#reports?' + search);
    return true;
  }
  if (form.id.startsWith('monthly-')) {
    void monthlyUi().then((monthly) => monthly.submitForm(form, values));
    return true;
  }
  if (form.id !== 'report-filters') return false;
  const search = new URLSearchParams();
  const from = iso(values.from);
  const to = iso(values.to);
  if (from) search.set('from', from);
  if (to) search.set('to', to);
  for (const key of ['groupId', 'assigneeId', 'category']) {
    if (values[key]) search.set(key, values[key]);
  }
  setHash('#reports' + (search.size ? '?' + search : ''));
  return true;
}

export async function action(name, button) {
  if (name === 'gap-preview') {
    const view = await import('../views/assist-gaps.js');
    await view.previewGap(button);
    return true;
  }
  if (name === 'shadow-refresh') {
    setHash(location.hash);
    return true;
  }
  if (!name.startsWith('monthly-')) return false;
  return (await monthlyUi()).action(name, button);
}

export function dispose() {
  optionsPromise = null;
}

export function mount() {
  localizeOperations(document.querySelector('#main'));
  localizeOperations(document.querySelector('#item-detail'));
}

export const reportsRoute = Object.freeze({
  hashes: ['#reports', '#reports?from=', '#reports?groupId=', '#reports?view=monthly', '#reports?view=assist', '#reports?view=gaps', '#reports?view=quality', '#reports?view=shadow', '#reports?view=improvement', '#reports?view=monitor'],
});
