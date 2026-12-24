/**
 * Stage 2 SLA screen. Loaded only for #sla. It keeps the shared shell and
 * right-detail behaviour; sla-ui.js is imported lazily so the first workspace
 * paint never downloads the SLA forms or assets tables.
 */
import { api, notify, setHash, showDetail, showDetailError, state, update } from '../core.js';
import { submit } from '../submit.js';
import { mergeHolidayText, readHolidayCsvFile } from '../holiday-csv.js';
import { t } from '../ui.js';

let slaUiPromise;
function slaUi() {
  slaUiPromise ??= import('../sla-ui.js');
  return slaUiPromise;
}

function isAbort(error) {
  return state.signal.aborted || error?.name === 'AbortError';
}

async function settingsData(signal) {
  const result = await api('sla/settings', { signal });
  return {
    ...result.settings,
    policies: result.policies ?? [],
    routes: result.routes ?? [],
  };
}

function detailError(message) {
  return Object.assign(new Error(message), { status: 404 });
}

export async function render() {
  const { params, signal, user } = state;
  const viewState = params.get('state') === 'all' ? 'all' : 'open';
  const id = params.get('id');
  const groupRequest = user.role === 'admin'
    ? api('assignment-options', { signal }).catch((error) => isAbort(error) ? Promise.reject(error) : error)
    : Promise.resolve(null);
  const [open, view, settings, assignment] = await Promise.all([
    api('sla/alerts?state=open', { signal }),
    api('sla/alerts?state=' + viewState, { signal }),
    settingsData(signal),
    groupRequest,
  ]);
  if (signal.aborted) return null;
  if (assignment instanceof Error && assignment.status === 401) throw assignment;
  const groups = assignment instanceof Error ? [] : (assignment?.groups ?? []);
  const ui = await slaUi();

  if (id) {
    if (user.role !== 'admin') {
      showDetailError({
        label: t('SLA・ルーティング'), id, title: t('SLA 設定'),
        error: Object.assign(new Error(t('権限がありません。')), { status: 403 }),
      });
    } else if (id === 'calendar') {
      showDetail({
        label: t('SLA設定'), id, title: t('SLA カレンダー'),
        body: ui.calendarForm(settings, groups),
      });
    } else if (id === 'policies') {
      showDetail({
        label: t('SLA設定'), id, title: t('優先度別目標'),
        body: ui.policyForms(settings.policies),
      });
    } else if (id.startsWith('route/')) {
      const category = id.slice('route/'.length);
      const route = settings.routes.find((entry) => entry.category === category);
      if (route) {
        showDetail({
          label: t('SLA設定'), id, title: t('カテゴリ別ルート') + ' · ' + category,
          body: ui.routeForm(route, groups),
        });
      } else {
        showDetailError({ label: t('SLA設定'), id, title: t('カテゴリ別ルート'), error: detailError(t('対象を表示できません。')) });
      }
    } else {
      showDetailError({ label: t('SLA・ルーティング'), id, title: t('SLA 設定'), error: detailError(t('対象を表示できません。')) });
    }
  }

  return ui.slaPage({
    openAlerts: open.alerts ?? [],
    alerts: view.alerts ?? [],
    truncated: view.truncated,
    settings,
  }, params, user);
}

export async function action(name, button) {
  if (name !== 'sla-scan') return false;
  button.disabled = true;
  try {
    const result = await api('sla/alerts/scan', { method: 'POST', operation: crypto.randomUUID() });
    const count = result.alerts?.length ?? 0;
    await update(t('SLA アラートを再評価しました。') + ` (${count})`);
  } catch (error) {
    button.disabled = false;
    if (error.status === 401) throw error;
    notify(error.message);
  }
  return true;
}

export async function change(event) {
  const input = event.target;
  if (!input?.matches?.('input[type="file"][name="holidayCsv"]')) return;
  const form = input.form;
  if (!form || form.id !== 'sla-calendar') return;
  const file = input.files?.[0];
  if (!file) return;
  const ui = await slaUi();
  const status = form.querySelector('[data-holiday-import-status]');
  const show = (message, tone) => {
    if (!status) {
      notify(message);
      return;
    }
    status.hidden = false;
    status.dataset.tone = tone;
    status.textContent = message;
  };
  try {
    const parsed = await readHolidayCsvFile(file);
    if (!parsed.dates.length) {
      show(ui.holidayImportError('empty'), 'error');
      return;
    }
    const textarea = form.querySelector('textarea[name="holidays"]');
    if (!textarea) return;
    const merged = mergeHolidayText(textarea.value, parsed.dates);
    textarea.value = merged.value;
    show(ui.holidayImportMessage({
      file: file.name,
      added: merged.added,
      // parsed.dates is already deduplicated, so within-file duplicates and
      // duplicates against the current form are disjoint and can be summed.
      duplicates: parsed.duplicates + merged.duplicates,
      invalid: parsed.invalid,
    }), parsed.invalid.length ? 'warning' : 'success');
  } catch {
    show(ui.holidayImportError('read'), 'error');
  } finally {
    // Let the same file be selected again; the merge itself deduplicates.
    input.value = '';
  }
}

function splitLines(value) {
  return String(value ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

export function submitForm(form, values, formData) {
  if (form.id === 'sla-filters') {
    const params = new URLSearchParams();
    if (values.state === 'all') params.set('state', 'all');
    setHash('#sla' + (params.size ? '?' + params : ''));
    return true;
  }
  if (form.id === 'sla-calendar') {
    const businessDays = formData.getAll('businessDays').map((day) => Number(day));
    submit(form, 'sla/settings', 'PATCH', {
      version: Number(form.dataset.version),
      businessDays,
      start: values.start,
      end: values.end,
      holidays: splitLines(values.holidays),
      yearEndClosure: formData.getAll('yearEndClosure').length > 0,
      alertLeadMinutes: Number(values.alertLeadMinutes),
      escalationAfterMinutes: Number(values.escalationAfterMinutes),
      escalationGroupId: values.escalationGroupId || null,
    }, async () => {
      await update(t('SLA 設定を更新しました。'));
    });
    return true;
  }
  if (form.id === 'sla-route') {
    submit(form, 'sla/routes/' + encodeURIComponent(form.dataset.category), 'PATCH', {
      version: Number(form.dataset.version),
      groupId: values.groupId,
      active: values.active === 'true',
    }, async () => {
      await update(t('カテゴリ別ルートを更新しました。'));
    });
    return true;
  }
  if (form.id.startsWith('sla-policy-')) {
    submit(form, 'sla/policies/' + encodeURIComponent(form.dataset.priority), 'PATCH', {
      version: Number(form.dataset.version),
      firstResponseMinutes: Number(values.firstResponseMinutes),
      resolutionMinutes: Number(values.resolutionMinutes),
      active: values.active === 'true',
    }, async () => {
      await update(t('優先度別目標を更新しました。'));
    });
    return true;
  }
  return false;
}
