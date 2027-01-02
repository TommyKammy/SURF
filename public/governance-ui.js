/**
 * Stage 5 governance UI parts.
 *
 * Import-safe ES module: no DOM work at import time. The shell can lazily
 * import it and call mountGovernance(container, { api, user }). It uses only
 * standard DOM and existing styles.css classes; no inline script or CDN.
 */

import { isEnglish, t } from './ui.js';

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

const MIN_REPORT_TIME = '1970-01-01T00:00:00.000Z';
const MAX_REPORT_TIME = '9999-12-31T23:59:59.999Z';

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
  const english = isEnglish();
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

function num(value) {
  return value === null || value === undefined || value === '' ? '—' : String(value);
}

function percent(value) {
  return value === null || value === undefined ? '—' : `${Number(value).toFixed(1)}%`;
}

function hours(value) {
  return value === null || value === undefined ? '—' : `${Number(value).toFixed(1)} 時間`;
}

function time(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return esc(value);
  return date.toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' });
}

function auditLink(link, label = '監査') {
  return link ? `<a class="button-link" href="${esc(link)}">${esc(label)}</a>` : '';
}

function metric(label, value, tone = 'blue') {
  return `<div class="metric card"><div class="metric-icon ${esc(tone)}">◇</div>
    <div><span>${esc(label)}</span><strong>${esc(value)}</strong></div></div>`;
}

function slaCard(label, target) {
  const denominator = Number(target?.denominator ?? 0);
  const met = Number(target?.met ?? 0);
  const zero = denominator === 0;
  return `<section class="card padded">
    <h3>${esc(label)}</h3>
    <div class="metrics">
      ${metric('達成 / 母数', `${met} / ${denominator}`, 'blue')}
      ${metric('達成率', zero ? '母数0件' : percent(target?.achievement_percent), 'mint')}
      ${metric('期限超過（未完了）', num(target?.breached_open), 'amber')}
      ${metric('期限内（未完了）', num(target?.open), 'violet')}
    </div>
    <p class="muted">${
      zero
        ? '対象期間に判定可能な期限がありません。0件を明示しています。'
        : `期限内 ${met} 件、期限超過で完了 ${num(target?.missed)} 件、未完了で超過 ${num(target?.breached_open)} 件。`
    }</p>
  </section>`;
}

export function renderOperationsReport(report) {
  const filters = report?.filters ?? {};
  const summary = report?.summary ?? {};
  const counts = report?.counts ?? {};
  const sla = report?.sla ?? summary.sla ?? {};
  const mttr = report?.mttr ?? summary.mttr ?? {};
  const achievement = (target) => Number(target?.denominator ?? 0) > 0
    ? `${Number(target?.achievement_percent ?? 0)}%` : '母数0件';
  const rows = (items) => items?.length
    ? `<ul class="category-chart">${items.map((entry) => `<li>
        <span>${esc(entry.category ?? entry.group_name ?? entry.assignee_name ?? entry.id ?? '未割当')}</span>
        <meter min="0" max="${Math.max(1, Number(entry.count ?? 0))}" value="${Number(entry.count ?? 0)}"></meter>
        <strong>${Number(entry.count ?? 0)} 件</strong>
        <small>解決 ${Number(entry.resolved_count ?? 0)} / SLA 初回 ${esc(achievement(entry.first_response))} · 解決 ${esc(achievement(entry.resolution))}</small>
      </li>`).join('')}</ul>`
    : '<p class="muted">該当する内訳はありません。</p>';
  const period = reportPeriod(filters);
  const subtitle = isEnglish()
    ? 'Current ticket permissions · Saved SLA snapshots'
    : '現在のチケット権限 · 保存済み SLA スナップショット';
  return `<section class="page-block" data-governance-report>
    <div class="page-heading"><div><h2>運用レポート</h2>
      <p>${esc(period)} · ${esc(subtitle)}</p></div></div>
    <div class="metrics">
      ${metric('対象件数', num(summary.target_count ?? counts.total), 'blue')}
      ${metric('解決件数', num(summary.resolved_count ?? counts.resolved_total), 'mint')}
      ${metric('未解決', num(summary.unresolved_count ?? counts.unresolved), 'amber')}
      ${metric('MTTR', hours(mttr.hours ?? counts.mttr_hours), 'violet')}
    </div>
    ${slaCard('初回応答 SLA', sla.first_response)}
    ${slaCard('解決 SLA', sla.resolution)}
    <section class="card padded"><h3>条件</h3>
      <p class="muted">担当グループ: ${esc(filters.group_id ?? 'すべて')} · 担当者: ${esc(filters.assignee_id ?? 'すべて')} · カテゴリ: ${esc(filters.category ?? 'すべて')}</p>
      ${filters.bounded_by_auditor_grant ? '<p class="operation-state needs-attention">監査権限のログ範囲に制限されています。</p>' : ''}
    </section>
    <section class="card padded"><h3>カテゴリ別</h3>${rows(report?.byCategory)}</section>
    <section class="card padded"><h3>担当グループ別</h3>${rows(report?.byGroup)}</section>
    <section class="card padded"><h3>担当者別</h3>${rows(report?.byAssignee)}</section>
  </section>`;
}

function subjectDecision(subject, canDecide) {
  const decision = subject.decision;
  if (decision) {
    return `<span class="operation-state">${esc(decision.decision)}</span>
      <small>${esc(decision.reason || '理由なし')} · ${esc(decision.reviewer_name ?? '')}</small>
      ${auditLink(decision.audit_link, '判断の監査')}`;
  }
  return canDecide
    ? `<span class="operation-state needs-attention">未判断</span>
      <button class="button small" type="button" data-decision="retain" data-subject="${esc(subject.id)}">維持</button>
      <button class="button small" type="button" data-decision="revoke" data-subject="${esc(subject.id)}">取消</button>
      <button class="button small" type="button" data-decision="follow_up" data-subject="${esc(subject.id)}">継続確認</button>`
    : '<span class="operation-state needs-attention">未判断</span>';
}

function reviewListRows(reviews, selectedId = '') {
  return reviews.length ? reviews.map((review) => {
    const selected = String(review.id) === String(selectedId);
    return `<button class="row operation-row${selected ? ' active' : ''}" type="button"
      data-open="${esc(review.id)}" data-open-review="${esc(review.id)}" data-row-id="${esc(review.id)}"
      aria-controls="item-detail" aria-expanded="${selected}">
    <span class="operation-info"><strong>${esc(review.title)}</strong>
      <span class="operation-state${Number(review.pending_count) ? ' needs-attention' : ''}">${esc(review.status)} · 未判断 ${Number(review.pending_count)}</span>
      <small>${esc(review.period_from)} 〜 ${esc(review.period_to)} · 監督 ${esc(review.supervisor_name ?? review.supervisor_id)}</small>
    </span></button>`;
  }).join('') : '<p class="muted">棚卸しはまだありません。</p>';
}

export function renderAccessReview(detail, snapshot = {}) {
  const review = detail?.review ?? {};
  const subjects = detail?.subjects ?? [];
  const can = detail?.can ?? {};
  const pending = Number(detail?.pending_count ?? review.pending_count ?? 0);
  const limit = Number(snapshot.limit ?? 200);
  const existing = new Set(subjects.map((subject) => String(subject.user_id)));
  const candidates = (snapshot.candidates ?? []).filter((person) =>
    String(person.id) !== String(review.supervisor_id) && !existing.has(String(person.id)));
  return `<section class="page-block" data-governance-review>
    <div class="page-heading"><div><h2${review.title ? ' data-no-i18n' : ''}>${esc(review.title ?? '権限棚卸し')}</h2>
      <p>${esc(review.status ?? '')} · 対象 ${Number(review.subject_count ?? subjects.length)} 名 ·
        判断 ${Number(review.decision_count ?? 0)} 名 · 未判断 ${pending} 名</p></div>
      <button class="button" type="button" data-action="close-detail" data-close-review>一覧へ戻る</button></div>
    <section class="card padded">
      <dl><dt>対象期間</dt><dd>${esc(review.period_from)} 〜 ${esc(review.period_to)}</dd>
      <dt>独立した監督者</dt><dd>${esc(review.supervisor_name ?? review.supervisor_id)}</dd>
      <dt>作成監査</dt><dd>${auditLink(review.audit_link, '作成記録')}</dd></dl>
      ${pending > 0 ? `<p class="operation-state needs-attention">未判断が ${pending} 名あるため完了できません。</p>` : ''}
      <div class="button-row">
        ${can.complete ? '<button class="button primary" type="button" data-complete>未判断ゼロで完了</button>' : ''}
        ${can.cancel ? '<button class="button" type="button" data-cancel>棚卸しを取消</button>' : ''}
      </div>
    </section>
    ${can.snapshot ? `<section class="card padded" data-snapshot-form>
      <h3>棚卸し対象者</h3>
      <p class="muted">在籍中の利用者から対象者を選択してください（最大 ${limit} 名）。
        監督者本人と登録済みの対象者は選択できません。</p>
      ${snapshot.truncated ? `<p class="operation-state needs-attention">在籍利用者が多いため、選択肢は先頭 ${limit} 名まで表示しています。</p>` : ''}
      <fieldset class="check-list" aria-label="${esc('棚卸し対象者')}">
        ${candidates.length ? candidates.map((person) => `<label><input type="checkbox" name="snapshotUserId" value="${esc(person.id)}">
          <span><strong>${esc(person.name)}</strong>
          <small>${esc(person.role)} · ${esc(person.department || '部署なし')} · ${esc(person.id)}</small></span></label>`).join('')
          : '<p class="muted">選択できる在籍利用者がありません。</p>'}
      </fieldset>
      <p class="muted"><strong data-snapshot-count>0</strong> / ${limit} 名を選択中</p>
      <p class="form-error" role="alert" hidden></p>
      <button class="button primary" type="button" data-snapshot ${candidates.length ? '' : 'disabled'}>選択した対象者をスナップショット</button>
    </section>` : ''}
    <section class="card padded list">
      ${subjects.length ? subjects.map((subject) => `<div class="row" data-subject-row="${esc(subject.id)}">
        <span class="operation-info">
          <strong>${esc(subject.name ?? subject.user_id)}</strong>
          <span class="operation-state">${esc(subject.role)}${subject.active ? '' : ' · 無効'}</span>
          <small>所属: ${esc((subject.assignment?.groups ?? []).map((group) => group.name).join(', ') || 'なし')} ·
            管理項目: ${esc(subject.assignment?.owned_catalog_items ?? 0)} ·
            監査権限: ${subject.permissions?.auditor ? 'あり' : 'なし'}</small>
          <small>スナップショット ${esc(String(subject.snapshot_hash ?? '').slice(0, 12))}… ${auditLink(subject.audit_link, '記録')}</small>
          ${subjectDecision(subject, Boolean(can.decide))}
        </span>
      </div>`).join('') : '<p class="muted">対象者がまだスナップショットされていません。</p>'}
    </section>
  </section>`;
}

export function renderSupervisorReviews(data, selectedId = '') {
  const reviews = data?.reviews ?? [];
  return `<section class="page-block" data-supervisor-governance>
    <div class="page-heading"><div><h2>担当する権限棚卸し</h2>
      <p>自分が監督者に指名された棚卸しだけを表示します。対象者の判断と、未判断ゼロでの完了ができます。</p></div></div>
    <section class="card padded"><h3>権限棚卸し</h3>
      ${data?.truncated ? '<p class="operation-state needs-attention">表示件数が上限に達しています。</p>' : ''}
      <div class="list">${reviewListRows(reviews, selectedId)}</div>
    </section>
  </section>`;
}

export function renderAuditorGrant(grant) {
  return `<div class="row" data-auditor="${esc(grant.user_id)}">
    <span class="operation-info"><strong>${esc(grant.user_name ?? grant.user_id)}</strong>
      <span class="operation-state${grant.active ? '' : ' needs-attention'}">${grant.active ? '監査中（読取専用）' : '無効'}</span>
      <small>${esc(grant.granted_at)} 〜 ${esc(grant.expires_at)} · ログ ${esc(grant.log_from)} 〜 ${esc(grant.log_to)}</small>
      ${grant.revoked_at ? `<small>取消: ${esc(grant.revoked_at)} ${esc(grant.revoke_reason ?? '')}</small>` : ''}
      ${grant.active ? `<button class="button small" type="button" data-revoke="${esc(grant.user_id)}">監査権限を取消</button>` : ''}
    </span>
  </div>`;
}

export function renderRetentionReport(retention) {
  const policies = retention?.policies ?? [];
  const mode = retention?.deletion_mode
    ?? 'daily_temporary';
  const modeText = {
    daily: '期限切れのデータを毎日削除します。',
    daily_temporary: '一時データだけを毎日削除します。ほかのデータは件数だけを表示します。',
    clock_blocked: '時計のずれで、一時データ以外の自動削除を止めています。時計と clockConfirmed の確認をしてください。',
  }[mode];
  const latestDeletedAt = retention?.latest_deleted_at ?? null;
  const latestDeletedCount = retention?.latest_deleted_count ?? null;
  const lastFailedAt = retention?.last_failed_at ?? null;
  const pendingFiles = Number(retention?.pending_files ?? 0);
  const problems = [];
  if (lastFailedAt) problems.push(`${t('最後の削除で失敗')}: ${time(lastFailedAt)}`);
  if (pendingFiles > 0) problems.push(`${t('R2 の削除待ち')}: ${pendingFiles}${t('件')}`);
  const problemLine = problems.length
    ? `<p class="operation-state needs-attention">${esc(problems.join(' · '))}</p>` : '';
  return `<section class="page-block" data-governance-retention data-deletion-mode="${esc(mode)}">
    <div class="page-heading"><div><h2>${esc(t('保持条件'))}</h2>
      <p>${esc(t(modeText))}</p>
      <p class="muted">${esc(t('最後に削除'))}: ${latestDeletedAt ? time(latestDeletedAt) : '—'} · ${latestDeletedCount === null ? esc(t('未計測')) : `${Number(latestDeletedCount)}${esc(t('件'))}`}</p>
      ${problemLine}</div></div>
    <section class="card padded list">
      ${policies.length ? policies.map((policy) => `<div class="row" data-retention-kind="${esc(policy.kind ?? policy.id)}">
        <span class="operation-info"><strong>${esc(t(policy.label))}</strong>
          <span class="operation-state">${Number(policy.retention_days)}${esc(t('日'))} · ${esc(policy.source === 'company' ? t('会社の設定') : t('既定'))}${policy.source === 'company' ? ` (${esc(t('既定'))} ${Number(policy.default_days)}${esc(t('日'))})` : ''}</span>
          <small>${esc(t('数え始める日'))}: ${esc(t(policy.start_rule ?? ''))}</small>
          <small>${esc(t('期限切れ'))}: ${policy.expired_count === null || policy.expired_count === undefined ? esc(t('未計測')) : `${Number(policy.expired_count)}${esc(t('件'))}`} · ${esc(t('最後に数えた日'))}: ${policy.last_counted_at ? time(policy.last_counted_at) : '—'} · ${esc(t('削除済み'))}: ${policy.deleted_count === null || policy.deleted_count === undefined ? esc(t('未計測')) : `${Number(policy.deleted_count)}${esc(t('件'))}`}</small>
          ${policy.automatic_deletion ? `<small>${esc(t('毎日の保持処理で削除されます。'))}</small>` : `<small>${esc(t('件数だけを表示します。'))}</small>`}
        </span>
      </div>`).join('') : `<p class="muted">${esc(t('保持方針がありません。'))}</p>`}
    </section>
    <section class="card padded"><h3>${esc(t('追記専用ガード'))}</h3>
      <ul>${(retention?.guards ?? []).map((guard) => `<li><span class="mono">${esc(guard.table)}</span>
        · ${esc(t('更新'))}: ${guard.update_blocked ? esc(t('拒否')) : esc(t('未確認'))} · ${esc(t('削除'))}: ${guard.delete_blocked ? esc(t('拒否')) : esc(t('未確認'))}</li>`).join('')}</ul>
    </section>
  </section>`;
}

export function renderRestoreReconciliation(reconciliation) {
  if (!reconciliation) {
    return `<section class="card padded"><h3>復元後の照合</h3>
      <p class="muted">復元レポートがありません。localhost の restore CLI で別ディレクトリへ復元し、照合を記録してください。</p></section>`;
  }
  const checks = reconciliation.checks ?? [];
  return `<section class="page-block" data-governance-restore>
    <div class="page-heading"><div><h2>復元後の照合</h2>
      <p>${esc(reconciliation.status)} · ${esc(reconciliation.generated_at)} · ${esc(reconciliation.target_path)}</p></div></div>
    <section class="card padded list">
      ${checks.map((check) => `<div class="row"><span class="operation-info">
        <strong>${esc(check.label ?? check.id)}</strong>
        <span class="operation-state${check.status === 'fail' ? ' needs-attention' : ''}">${esc(check.status)}</span>
      </span></div>`).join('')}
    </section>
  </section>`;
}

export function renderGovernanceOverview(data, selectedId = '') {
  const auditor = data?.auditor ?? {};
  const can = data?.can ?? {};
  return `<section class="page-block" data-governance-overview>
    <div class="page-heading"><div><h2>監査・権限棚卸し</h2>
      <p>${auditor.granted
        ? `監査者として読取専用です。ログ範囲 ${esc(reportTime(auditor.log_from))} 〜 ${esc(reportTime(auditor.log_to))}`
        : '管理者として監査権限の付与、棚卸し、保持・復元照合を確認できます。'}</p></div></div>
    ${can.grant ? `<section class="card padded"><h3>監査権限を付与</h3>
      <form data-grant-form>
        <label>利用者ID<input name="userId" maxlength="80" required></label>
        <label>ログ開始<input name="logFrom" type="datetime-local"></label>
        <label>ログ終了<input name="logTo" type="datetime-local"></label>
        <label>有効期限<input name="expiresAt" type="datetime-local"></label>
        <label>理由<input name="reason" maxlength="500"></label>
        <p class="form-error" role="alert" hidden></p>
        <button class="button primary" type="submit">読取専用の監査権限を付与</button>
      </form></section>` : ''}
    <section class="card padded list"><h3>監査権限</h3>
      ${(data?.grants ?? []).length ? data.grants.map(renderAuditorGrant).join('') : '<p class="muted">監査権限はありません。</p>'}
    </section>
    <section class="card padded"><h3>権限棚卸し</h3>
      ${can.create_review ? `<form data-review-form>
        <label>棚卸し名<input name="title" maxlength="120" required></label>
        <label>対象期間の開始<input name="periodFrom" type="datetime-local" required></label>
        <label>対象期間の終了<input name="periodTo" type="datetime-local" required></label>
        <label>独立した監督者ID<input name="supervisorId" maxlength="80" required></label>
        <p class="form-error" role="alert" hidden></p>
        <button class="button primary" type="submit">棚卸しを作成</button>
      </form>` : ''}
      <div class="list">${reviewListRows(data?.reviews ?? [], selectedId)}</div>
    </section>
    ${renderRestoreReconciliation(data?.latest_restore ?? null)}
  </section>`;
}

async function operation(api, path, method, payload) {
  return api(path, { method, payload, operation: crypto.randomUUID() });
}

export function mountGovernance(container, options = {}) {
  const api = options.api;
  const notify = options.notify ?? (() => {});
  const state = { overview: null, detail: null, busy: false, destroyed: false };
  const render = () => {
    if (state.destroyed) return;
    container.innerHTML = state.detail
      ? renderAccessReview(state.detail)
      : renderGovernanceOverview(state.overview ?? {});
    const error = container.querySelector('.form-error');
    if (error && state.error) {
      error.textContent = state.error;
      error.hidden = false;
    }
  };
  const load = async (reviewId = null) => {
    if (!api) throw new Error('API function is required');
    state.busy = true;
    try {
      if (reviewId) state.detail = await api(`governance/reviews/${reviewId}`);
      else {
        state.overview = await api('governance');
        state.detail = null;
      }
      state.error = null;
    } finally {
      state.busy = false;
      render();
    }
  };
  const onClick = async (event) => {
    const open = event.target.closest('[data-open-review]');
    if (open) return load(open.dataset.openReview);
    if (event.target.closest('[data-close-review]')) {
      state.detail = null;
      return render();
    }
    const revoke = event.target.closest('[data-revoke]');
    if (revoke) {
      try {
        await operation(api, `governance/auditors/${revoke.dataset.revoke}/revoke`,
          'POST', { reason: '画面から監査権限を取消' });
        notify('監査権限を取り消しました。');
        return load();
      } catch (error) {
        state.error = error.message;
        return render();
      }
    }
    const decision = event.target.closest('[data-decision]');
    if (decision) {
      const kind = decision.dataset.decision;
      let reason = '';
      if (kind !== 'retain') {
        reason = (options.prompt ?? globalThis.prompt)?.('理由を入力してください。') ?? '';
        if (!reason.trim()) return;
      }
      try {
        await operation(api, `governance/reviews/${state.detail.review.id}/decisions`,
          'POST', { subjectId: decision.dataset.subject, decision: kind, reason });
        return load(state.detail.review.id);
      } catch (error) {
        state.error = error.message;
        return render();
      }
    }
    if (event.target.closest('[data-snapshot]')) {
      try {
        await operation(api, `governance/reviews/${state.detail.review.id}/snapshot`,
          'POST', { reason: '画面から対象者をスナップショット' });
        return load(state.detail.review.id);
      } catch (error) {
        state.error = error.message;
        return render();
      }
    }
    if (event.target.closest('[data-complete]')) {
      try {
        await operation(api, `governance/reviews/${state.detail.review.id}/complete`,
          'POST', { version: state.detail.review.version });
        notify('未判断ゼロを確認して棚卸しを完了しました。');
        return load(state.detail.review.id);
      } catch (error) {
        state.error = error.message;
        return render();
      }
    }
    if (event.target.closest('[data-cancel]')) {
      try {
        await operation(api, `governance/reviews/${state.detail.review.id}/cancel`,
          'POST', { version: state.detail.review.version, reason: '画面から取消' });
        return load(state.detail.review.id);
      } catch (error) {
        state.error = error.message;
        return render();
      }
    }
  };
  const onSubmit = async (event) => {
    const grantForm = event.target.closest('[data-grant-form]');
    const reviewForm = event.target.closest('[data-review-form]');
    if (!grantForm && !reviewForm) return;
    event.preventDefault();
    const form = grantForm ?? reviewForm;
    const values = Object.fromEntries(new FormData(form).entries());
    try {
      if (grantForm) {
        await operation(api, 'governance/auditors', 'POST', values);
        notify('監査権限を付与しました。');
        return load();
      }
      await operation(api, 'governance/reviews', 'POST', values);
      notify('棚卸しを作成しました。');
      return load();
    } catch (error) {
      state.error = error.message;
      render();
    }
  };
  const click = (event) => onClick(event);
  const submit = (event) => onSubmit(event);
  container.addEventListener('click', click);
  container.addEventListener('submit', submit);
  render();
  load().catch((error) => {
    state.error = error.message;
    render();
  });
  return {
    state,
    refresh: () => load(state.detail?.review?.id ?? null),
    close: () => { state.detail = null; render(); },
    destroy: () => {
      state.destroyed = true;
      container.removeEventListener('click', click);
      container.removeEventListener('submit', submit);
      container.replaceChildren();
    },
  };
}
