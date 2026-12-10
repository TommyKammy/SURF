import { escape as e, icon, t } from '../ui.js';
import { metrics, newTicket } from './common.js';
import { articleLinks, ticketTable } from './lists.js';

const pendingCounts = { open: '—', pending: '—', resolved: '—', mttr_hours: null };

function pendingMetrics() {
  return `<div data-home-metrics aria-busy="true">
    ${metrics(pendingCounts)}
    <p class="loading" role="status">${e(t('読み込み中…'))}</p>
  </div>`;
}

export function homeMetrics(counts) {
  return metrics(counts);
}

export function homeMetricsError() {
  return metrics(pendingCounts) +
    `<p class="form-error" role="alert">${e(t('処理を完了できませんでした。'))}</p>`;
}

export function home(user, tickets, articles, counts) {
  return `<section class="hero"><div class="hero-content">
    <div class="hero-tag"><i></i> ${e(t('IT サポート'))}</div>
    <h1>${e(user.role === 'requester' ? t('IT サポートへようこそ') : t('サポートダッシュボード'))}</h1>
    <p>${e(user.role === 'requester' ? t('困りごとの相談から、依頼の進捗確認まで。') : t('受付状況と最近のチケットを確認できます。'))}</p>
    ${newTicket()}
  </div><div class="hero-art" aria-hidden="true"></div></section>
  ${counts ? metrics(counts) : pendingMetrics()}
  <div class="dashboard-grid">
    <section class="card"><div class="card-heading"><h2>${e(t('最近のチケット'))}</h2><a href="#tickets">${e(t('一覧を見る'))} ${icon('arrow')}</a></div>${ticketTable(tickets.slice(0,6))}</section>
    <section class="card knowledge-card"><div class="card-heading"><h2>${e(t('ナレッジ'))}</h2></div>${articleLinks(articles.slice(0,4))}
      <a class="card-footer" href="#knowledge">${e(t('ナレッジを検索'))} ${icon('arrow')}</a></section>
  </div>`;
}
