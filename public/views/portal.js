import { escape as e, icon, number, t } from '../ui.js';
import { newTicket } from './common.js';

// Requester home: search first, then the viewer's requests as next steps.
export const say = (key, name) => e(t(key).replace('{name}', name || t('担当者')));

const ticketSteps = ['受付', '対応中', '解決'];
const plan = {
  received: [ticketSteps, 0], working: [ticketSteps, 1], resolved: [ticketSteps, 2],
  answer: [['受付', 'あなたの回答', '解決'], 1],
  manager: [['申請', '上長承認', '責任者承認', '手配'], 1], owner: [['申請', '上長承認', '責任者承認', '手配'], 2],
  returned: [['差し戻し', '承認', '手配'], 0],
};
const words = {
  received: '受け付けました。担当者の割り当てを待っています。', working: '{name}が対応しています。',
  resolved: '解決しました。問題が続く場合は詳細から再開できます。',
  manager: '上長 {name}の承認を待っています。', owner: 'システム責任者 {name}の承認を待っています。',
  approval: '{name}の判断を待っています。', returned: '差し戻されました。内容を直して再申請してください。',
};

function next(item) {
  const step = item.next.step;
  if (step === 'answer') {
    return item.next.question
      ? `<b>${say('{name}からの質問', item.next.from)}</b>「${e(item.next.question)}」`
      : say('{name}があなたの回答を待っています。', item.next.from);
  }
  return (item.next.stage ? e(item.next.stage) + '：' : '') + say(words[step], item.next.from);
}

function steps(item) {
  const [labels, now] = plan[item.next.step] ?? [['申請', item.next.stage ?? '承認', '手配'], 1];
  return `<ol class="portal-steps" aria-label="${e(t('進み具合'))}">${labels.map((label, index) =>
    `<li${index === now ? ' aria-current="step"' : index < now ? ' class="done"' : ''}>${e(t(label))}</li>`).join('')}</ol>`;
}

function request(item) {
  const id = item.type === 'ticket' ? number(item.number, item.kind) : e(item.number);
  const act = item.next.step === 'answer'
    ? `<button type="button" class="button primary" data-action="portal-answer" data-id="${e(item.id)}">${e(t('回答する'))}</button>`
    : item.waiting ? `<a class="button primary" href="${e(item.link)}">${e(t('再申請する'))}</a>` : '';
  return `<li class="portal-request${item.waiting ? ' is-waiting' : ''}"><div>
      <a href="${e(item.link)}"><strong>${e(item.title)}</strong></a> <small>${id}</small>
      <p>${next(item)}</p>${steps(item)}</div>${act}</li>`;
}

const links = (list, href, sub) => list.map((row) =>
  `<li><a href="${href(row)}"><strong>${e(row.title)}</strong><small>${e(sub(row))}</small></a></li>`).join('');

// The outage banner module loads only while a published outage is shown.
export async function portal(data) {
  if (data.outages?.length) data.outageBanner = (await import('./outage-banner.js')).banner(data.outages);
  const items = data.items ?? [];
  return `<section class="portal-ask"><h1>${e(t('何にお困りですか？'))}</h1>
      <form id="portal-search" role="search"><label>${icon('search')}<input type="search" name="q" autocomplete="off"
        aria-label="${e(t('記事とサービスを検索'))}" placeholder="${e(t('例：VPN につながらない、PC を借りたい'))}"></label>${newTicket()}</form>
      <div class="portal-results" data-portal-results aria-live="polite"></div></section>
    ${data.outageBanner ?? ''}
    <div class="portal-grid"><section class="card"><div class="card-heading"><div><h2>${e(t('あなたの依頼'))}</h2>
        <p class="muted">${data.waiting ? say('{name} 件があなたの回答を待っています', String(data.waiting)) : e(t('回答が必要な依頼はありません'))}</p></div>
        <a href="#tickets">${e(t('すべて見る'))} ${icon('arrow')}</a></div>
      ${items.length ? `<ol class="portal-requests">${items.map(request).join('')}</ol>` : `<p class="muted padded-note">${e(t('進行中の依頼はありません。'))}</p>`}</section>
      <div class="portal-aside">
        <section class="card padded portal-links"><h2>${e(t('サービスを申請'))} <a href="#catalog">${e(t('すべて見る'))}</a></h2>
          <ul>${links(data.services ?? [], (row) => '#catalog?id=' + e(row.item_id), (row) => row.summary)}</ul></section>
        <section class="card padded portal-links"><h2>${e(t('新しい記事'))} <a href="#knowledge">${e(t('すべて見る'))}</a></h2>
          <ul>${links(data.articles ?? [], (row) => '#knowledge?id=' + e(row.id), (row) => row.category)}</ul></section>
      </div></div>`;
}
