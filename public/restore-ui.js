/**
 * Lazy-loaded admin view for stage-5 restore verification receipts.
 *
 * The module has no import-time DOM or network side effects. The shared shell
 * can either add it as a normal route module (it exports render()) or mount the
 * panel into an existing admin detail area:
 *
 *   const { mountRestoreReports } = await import('./restore-ui.js');
 *   mountRestoreReports(root, { user, signal, notify });
 *
 * The API contract is GET /api/v1/restore-reports and
 * GET /api/v1/restore-reports/{id}; the server enforces admin-only access.
 */
import { escape as e, t } from './ui.js';

const mounts = new WeakMap();

const statusLabels = {
  verified: '照合一致',
  failed: '照合失敗',
};

function number(value) {
  return Number.isFinite(Number(value)) ? String(Number(value)) : '—';
}

function bytes(value) {
  const size = Number(value);
  if (!Number.isFinite(size) || size < 0) return '—';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
  return `${(size / 1024 / 1024).toFixed(1)} MiB`;
}

function badge(status) {
  const tone = status === 'verified' ? 'resolved' : 'rejected';
  return `<span class="badge ${tone}"><i></i>${e(t(statusLabels[status] ?? status))}</span>`;
}

function checkRow(entry) {
  const tone = entry.status === 'pass' ? 'resolved' : entry.status === 'warning' ? 'pending' : 'rejected';
  const label = entry.status === 'pass' ? '一致' : entry.status === 'warning' ? '注意' : '不一致';
  return `<tr><td>${e(entry.label ?? entry.id ?? '')}</td>
    <td><span class="badge ${tone}"><i></i>${e(t(label))}</span></td>
    <td class="mono">${e(entry.id ?? '')}</td></tr>`;
}

function checksTable(checks = []) {
  return `<table class="restore-table"><thead><tr><th>${e(t('照合項目'))}</th><th>${e(t('結果'))}</th><th>${e(t('ID'))}</th></tr></thead>
    <tbody>${checks.map(checkRow).join('')}</tbody></table>`;
}

function countsTable(counts = {}) {
  const entries = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b, 'en'));
  return `<table class="restore-table"><thead><tr><th>${e(t('テーブル'))}</th><th>${e(t('件数'))}</th></tr></thead>
    <tbody>${entries.map(([name, count]) => `<tr><td class="mono">${e(name)}</td><td>${e(number(count))}</td></tr>`).join('')}</tbody></table>`;
}

function attachmentRows(attachments = {}) {
  const rows = attachments.rows ?? [];
  if (!rows.length) return `<p class="muted">${e(t('添付ファイルはありません。'))}</p>`;
  return `<table class="restore-table"><thead><tr><th>${e(t('ファイル'))}</th><th>${e(t('対象'))}</th><th>${e(t('状態'))}</th><th>${e(t('バイト'))}</th><th>SHA-256</th></tr></thead>
    <tbody>${rows.map((row) => `<tr>
      <td>${e(row.filename)}<br><small class="muted">${e(row.id)}</small></td>
      <td class="mono">${e(row.target_type)}/${e(row.target_id)}</td>
      <td>${e(row.status)}${row.bytes_match ? ` · ${e(t('一致'))}` : ` · ${e(t('不一致'))}`}</td>
      <td>${e(number(row.byte_size))}</td>
      <td class="mono">${e(row.sha256)}<br><small class="muted">${e(row.object_sha256 ?? '—')}</small></td>
    </tr>`).join('')}</tbody></table>`;
}

function aclTable(acl = {}) {
  const access = acl.ticket_access ?? [];
  if (!access.length) return `<p class="muted">${e(t('閲覧範囲の記録はありません。'))}</p>`;
  return `<table class="restore-table"><thead><tr><th>${e(t('利用者'))}</th><th>${e(t('ロール'))}</th><th>${e(t('参照可能チケット'))}</th></tr></thead>
    <tbody>${access.map((row) => `<tr><td class="mono">${e(row.user_id)}</td><td>${e(row.role)}</td><td>${e(number(row.count))}</td></tr>`).join('')}</tbody></table>`;
}

function searchTable(search = {}) {
  const queries = search.queries ?? [];
  if (!queries.length) return `<p class="muted">${e(t('検索結果の記録はありません。'))}</p>`;
  return `<table class="restore-table"><thead><tr><th>${e(t('検索語'))}</th><th>${e(t('チケット'))}</th><th>${e(t('公開記事'))}</th><th>${e(t('利用者別の参照件数'))}</th></tr></thead>
    <tbody>${queries.map((query) => `<tr>
      <td>${e(query.term)}</td><td>${e(number(query.tickets?.count))}</td><td>${e(number(query.articles?.length ?? 0))}</td>
      <td>${(query.visible_by_user ?? []).map((entry) => `${e(entry.user_id)}: ${e(number(entry.count))}`).join(', ') || '—'}</td>
    </tr>`).join('')}</tbody></table>`;
}

function historyTable(history = {}) {
  const tickets = history.tickets ?? {};
  const approvals = history.approvals ?? {};
  return `<div class="restore-history">
    <p>${e(t('チケット'))}: ${e(number(tickets.count))} · ${e(t('返信'))}: ${e(number(history.replies?.count))} · ${e(t('申請'))}: ${e(number(history.requests?.count))} · ${e(t('承認'))}: ${e(number(approvals.count))} · ${e(t('監査操作'))}: ${e(number(history.operations?.count))}</p>
    <p class="muted">${e(t('チケット番号'))}: ${e(tickets.number_range?.first ?? '—')} – ${e(tickets.number_range?.last ?? '—')}
      · ${e(t('承認履歴ダイジェスト'))}: <span class="mono">${e(approvals.rows_sha256 ?? '—')}</span></p>
    ${(approvals.rows ?? []).length ? `<table class="restore-table"><thead><tr><th>${e(t('申請'))}</th><th>${e(t('版'))}</th><th>${e(t('段階'))}</th><th>${e(t('判断'))}</th><th>${e(t('判断者'))}</th><th>${e(t('日時'))}</th></tr></thead>
      <tbody>${approvals.rows.slice(0, 50).map((row) => `<tr><td class="mono">${e(row.request_id)}</td><td>${e(row.content_version)}</td><td>${e(row.step)}</td><td>${e(row.decision)}</td><td>${e(row.actor_id)}</td><td>${e(row.decided_at)}</td></tr>`).join('')}</tbody></table>` : ''}
  </div>`;
}

export function restoreReportSummaryHtml(report) {
  const summary = report.summary ?? {};
  return `<div class="restore-summary">
    <p>${badge(report.status)} <strong>${e(report.label || report.backup_id)}</strong></p>
    <p class="muted">${e(t('復元日時'))}: ${e(report.generated_at)} · ${e(t('バックアップ'))}: ${e(report.backup_id)}</p>
    <div class="metrics compact">
      <div class="metric card"><div><span>${e(t('照合'))}</span><strong>${e(number(summary.passed))} / ${e(number((summary.passed ?? 0) + (summary.failed ?? 0)))}</strong></div></div>
      <div class="metric card"><div><span>${e(t('テーブル'))}</span><strong>${e(number(summary.table_count))}</strong></div></div>
      <div class="metric card"><div><span>${e(t('行'))}</span><strong>${e(number(summary.row_count))}</strong></div></div>
      <div class="metric card"><div><span>${e(t('添付'))}</span><strong>${e(number(summary.approved_attachment_count))} · ${e(bytes(summary.approved_attachment_bytes))}</strong></div></div>
    </div>
    <p class="muted">${e(t('許可済みバイト SHA-256 ダイジェスト'))}: <span class="mono">${e(summary.approved_sha256_digest ?? '—')}</span></p>
  </div>`;
}

export function restoreReportDetailHtml(report) {
  return `<div class="restore-report">
    ${restoreReportSummaryHtml(report)}
    <section class="section"><h3>${e(t('照合結果'))}</h3>${checksTable(report.checks)}</section>
    <section class="section"><h3>${e(t('テーブル件数'))}</h3>${countsTable(report.counts)}</section>
    <section class="section"><h3>${e(t('添付と SHA-256'))}</h3>${attachmentRows(report.attachments)}</section>
    <section class="section"><h3>${e(t('ACL・閲覧範囲'))}</h3>${aclTable(report.acl)}</section>
    <section class="section"><h3>${e(t('検索'))}</h3>${searchTable(report.search)}</section>
    <section class="section"><h3>${e(t('チケット・承認履歴'))}</h3>${historyTable(report.history)}</section>
  </div>`;
}

export function restoreReportListHtml(reports = [], selectedId = '') {
  if (!reports.length) {
    return `<div class="empty"><p>${e(t('復元照合の記録はありません。'))}</p></div>`;
  }
  return `<ul class="request-list restore-list">${reports.map((report) => {
    const selected = report.id === selectedId;
    return `<li class="${selected ? 'active' : ''}">
      <div><strong>${e(report.label || report.backup_id)}</strong> ${badge(report.status)}
        <small class="muted">${e(report.generated_at)} · ${e(number(report.summary?.passed))} ${e(t('件一致'))} · ${e(number(report.summary?.failed))} ${e(t('件不一致'))}</small></div>
      <div class="tools"><a class="button secondary" href="#restore?id=${e(report.id)}">${e(t('詳細'))}</a></div>
    </li>`;
  }).join('')}</ul>`;
}

async function fetchJson(path, { signal, fetchImpl = fetch } = {}) {
  const response = await fetchImpl('/api/v1/' + path, {
    headers: { accept: 'application/json' },
    cache: 'no-store',
    credentials: 'same-origin',
    signal,
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) {
    const error = new Error(data?.message ?? t('復元照合を取得できませんでした。'));
    error.status = response.status;
    error.code = data?.code;
    throw error;
  }
  return data;
}

export async function loadRestoreReports({ signal, limit = 20, fetchImpl = fetch } = {}) {
  return fetchJson('restore-reports?' + new URLSearchParams({ limit: String(limit) }), {
    signal, fetchImpl,
  });
}

export async function loadRestoreReport(id, { signal, fetchImpl = fetch } = {}) {
  const data = await fetchJson('restore-reports/' + encodeURIComponent(id), { signal, fetchImpl });
  return data.report;
}

/**
 * Mount a self-contained list/detail panel. The returned controller can be
 * destroyed when the surrounding detail pane closes.
 */
export function mountRestoreReports(root, {
  user, signal, notify, fetchImpl = fetch, limit = 20,
} = {}) {
  const previous = mounts.get(root);
  previous?.destroy();
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const section = document.createElement('section');
  section.className = 'section restore-panel';
  section.innerHTML = `<h3>${e(t('バックアップと復元'))}</h3><p class="loading">${e(t('読み込み中'))}…</p>`;
  root.append(section);
  const cleanups = [];
  const handle = {
    element: section,
    refresh,
    destroy() {
      controller.abort();
      signal?.removeEventListener('abort', abort);
      for (const cleanup of cleanups) cleanup();
      section.remove();
      mounts.delete(root);
    },
  };
  mounts.set(root, handle);
  if (user && user.role !== 'admin') {
    section.innerHTML = `<h3>${e(t('バックアップと復元'))}</h3><p class="form-error" role="alert">${e(t('管理者だけが復元照合を表示できます。'))}</p>`;
    return handle;
  }

  async function refresh() {
    try {
      const { reports } = await loadRestoreReports({
        signal: controller.signal, fetchImpl, limit,
      });
      if (controller.signal.aborted) return;
      section.innerHTML = `<h3>${e(t('バックアップと復元'))} <span class="muted">${e(t('管理者のみ'))}</span></h3>
        <p class="muted">${e(t('別ディレクトリへ復元したD1とR2の件数・ACL・検索・チケット／承認履歴・許可済みバイトのSHA-256を照合した結果です。'))}</p>
        ${restoreReportListHtml(reports)}`;
      for (const link of section.querySelectorAll('a[href^="#restore?id="]')) {
        link.addEventListener('click', async (event) => {
          event.preventDefault();
          const id = new URL(link.href, location.href).searchParams.get('id');
          if (!id) return;
          const body = section.querySelector('.restore-report');
          if (body) body.remove();
          const holder = document.createElement('div');
          holder.className = 'restore-report';
          holder.innerHTML = `<p class="loading">${e(t('読み込み中'))}…</p>`;
          section.append(holder);
          try {
            const report = await loadRestoreReport(id, {
              signal: controller.signal, fetchImpl,
            });
            if (!controller.signal.aborted) holder.innerHTML = restoreReportDetailHtml(report);
          } catch (error) {
            if (!controller.signal.aborted) {
              holder.innerHTML = `<p class="form-error" role="alert">${e(error.message)}</p>`;
            }
          }
        }, { signal: controller.signal });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      section.innerHTML = `<h3>${e(t('バックアップと復元'))}</h3><p class="form-error" role="alert">${e(error.message)}</p>
        <div class="form-actions"><button type="button" class="button secondary" data-restore-retry>${e(t('再試行'))}</button></div>`;
      const retry = section.querySelector('[data-restore-retry]');
      if (retry) {
        const listener = () => refresh();
        retry.addEventListener('click', listener);
        cleanups.push(() => retry.removeEventListener('click', listener));
      }
      notify?.(error);
    }
  }

  void refresh();
  return handle;
}

export function unmountRestoreReports(root) {
  mounts.get(root)?.destroy();
}

/**
 * Optional route-module entry point. The integration workstream adds
 * `restore: () => import('./restore-ui.js')` to routeModules and `restore` to
 * adminPages in public/app.js; this file deliberately does not edit the shell.
 */
export async function render() {
  const { state, showDetail } = await import('./core.js');
  if (state.user?.role !== 'admin') return null;
  const { reports } = await loadRestoreReports({ signal: state.signal });
  if (state.signal.aborted) return null;
  const id = state.params.get('id') ?? '';
  let selected = reports.find((report) => report.id === id) ?? null;
  if (id && !selected) selected = await loadRestoreReport(id, { signal: state.signal }).catch(() => null);
  const html = `<div class="page-heading"><div><h1>${e(t('バックアップと復元'))}</h1>
    <p>${e(t('別ディレクトリへ復元したD1とR2の照合結果を確認します。'))}</p></div></div>
    <section class="card padded">${restoreReportListHtml(reports, id)}</section>`;
  if (selected) {
    showDetail({
      label: 'バックアップと復元',
      id: selected.id,
      title: selected.label || selected.backup_id,
      body: restoreReportDetailHtml(selected),
    });
  }
  return html;
}
