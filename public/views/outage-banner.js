// Published outages on the requester home (src/outages.ts): state, the latest
// public update, the workaround and either "I am affected" or a link to the
// viewer's report. Loaded only while at least one outage is shown.
import { escape as e, getLanguage, icon } from '../ui.js';

const copy = {
  ja: { title: '障害のお知らせ', workaround: '回避策', affected: '影響を受けています', reported: '報告済み（チケットを開く）',
    states: { investigating: '調査中', identified: '原因特定', monitoring: '経過観察', resolved: '解決済み' } },
  en: { title: 'Outages', workaround: 'Workaround', affected: 'I am affected', reported: 'Reported (open your ticket)',
    states: { investigating: 'Investigating', identified: 'Identified', monitoring: 'Monitoring', resolved: 'Resolved' } },
};

export function banner(rows) {
  const l = copy[getLanguage() === 'en' ? 'en' : 'ja'];
  return `<section class="portal-outages" aria-label="${e(l.title)}">${rows.map((row) => {
    const done = row.status === 'resolved';
    const next = row.reportedTicketId
      ? `<a href="#tickets?id=${e(row.reportedTicketId)}">${e(l.reported)}</a>`
      : done ? '' : `<button type="button" class="button secondary" data-action="outage-report" data-id="${e(row.id)}">${e(l.affected)}</button>`;
    return `<article class="card padded outage-banner${done ? ' done' : ''}">
      <h2>${icon('alert')} <a href="#outages?id=${e(row.id)}">${e(row.title)}</a> <span class="badge ${done ? 'resolved' : 'pending'}"><i></i>${e(l.states[row.status] ?? row.status)}</span></h2>
      ${row.latest ? `<p>${e(row.latest.body)}</p>` : row.symptoms ? `<p>${e(row.symptoms)}</p>` : ''}
      ${row.workaround && !done ? `<p><strong>${e(l.workaround)}</strong>：${e(row.workaround)}</p>` : ''}
      ${next}
    </article>`;
  }).join('')}</section>`;
}
