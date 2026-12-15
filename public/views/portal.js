import { escape as e, icon, number, t } from '../ui.js';
import { newTicket, pager, serviceGlyph } from './common.js';

// Requester home: search first, then the viewer's requests as next steps.
export const say = (key, name) => e(t(key).replace('{name}', () => name || t('担当者')));

const ticketSteps = ['受付', '対応中', '解決'];
const plan = {
  received: [ticketSteps, 0], working: [ticketSteps, 1], resolved: [ticketSteps, 2],
  answer: [['受付', 'あなたの回答', '解決'], 1],
  manager: [['申請', '上長承認', '責任者承認', '手配'], 1], owner: [['申請', '上長承認', '責任者承認', '手配'], 2],
  routing: [['申請', '窓口対応中', '承認', '手配'], 1],
  returned: [['差し戻し', '承認', '手配'], 0],
};
const words = {
  received: '受け付けました。担当者の割り当てを待っています。', working: '{name}が対応しています。',
  resolved: '解決しました。問題が続く場合は詳細から再開できます。',
  manager: '上長 {name}の承認を待っています。', owner: 'システム責任者 {name}の承認を待っています。',
  routing: '承認者を確認しています。今は操作不要です。',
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
      <a href="${e(item.link)}"><strong>${e(item.title)}</strong></a> <small>${item.next.step === 'routing' ? e(t('受付番号')) + ' ' : ''}${id}</small>
      <p>${next(item)}</p>${steps(item)}</div>${act}</li>`;
}

const leaf = category => category.split('/').pop() || category;

function topics(data) {
  const guides = data.topics ?? [], services = data.services ?? [];
  const card = (href, glyph, label, summary, action) => `<a class="card help-topic" href="${e(href)}">
    <span class="topic-icon">${icon(glyph)}</span>
    <span><strong>${e(label)}</strong><small>${e(summary)}</small><b>${action}${icon('chevron')}</b></span></a>`;
  const cards = guides.map(({ category, title, total }, i) => card(
    '#knowledge?' + new URLSearchParams({ category }), ['book', 'file', 'guide'][i],
    t('{name}のガイド').replace('{name}', () => leaf(category)), title,
    total === 1 ? e(t('記事 1 件')) : say('記事 {name} 件', String(total))));
  for (const s of services) cards.push(card('#catalog?id=' + encodeURIComponent(s.item_id),
    serviceGlyph(s.item_id), s.title, s.summary, e(t('申請する'))));
  return cards.length ? `<nav class="help-topics" aria-label="${e(t('ガイドとサービス'))}">${cards.join('')}</nav>`:'';
}

export async function portal(data, name) {
  const outage = data.outages?.length ? (await import('./outage-banner.js')).banner(data.outages) : '';
  const items = data.items ?? [], articles = data.articles ?? [];
  const terms = [...new Set([...(data.topics ?? []).map(a => leaf(a.category)),
    ...(data.services ?? []).map(s => s.title)])].filter(v => v && Array.from(v.trim()).length > 1 && v.length <= 20).slice(0, 5);
  return `<div class="page-heading help-heading">
      <div><h1>${e(t('ヘルプセンター'))}</h1><p>${e(t('記事を探す、サービスを申請する、依頼の進み具合を確認する。'))}</p></div>
      <div class="form-actions"><button class="button secondary" data-action="my-requests">${icon('tickets')}${data.waiting?say('要回答 {name} 件',String(data.waiting)):e(t('あなたの依頼'))}</button>${newTicket()}</div></div>
    ${outage}
    <section class="portal-ask"><h2>${name?say('{name}さん、何にお困りですか？',name):e(t('何にお困りですか？'))}</h2>
      <form id="portal-search" role="search"><label>${icon('search')}<input type="search" name="q" autocomplete="off" aria-keyshortcuts="/"
        aria-label="${e(t('記事とサービスを検索'))}" placeholder="${e(t('例：VPN につながらない、PC を借りたい'))}"><kbd>/</kbd></label></form>
      <div class="portal-results" data-portal-results aria-live="polite"></div>
      ${terms.length?`<div class="help-terms">${e(t('検索候補'))} ${terms.map(v=>`<button data-action="topic-search" value="${e(v)}">${e(v)}</button>`).join('')}</div>`:''}</section>
    ${topics(data)}
    <div class="portal-grid"><section class="card"><div class="card-heading"><div><h2 tabindex="-1">${e(t('あなたの依頼'))}</h2>
        <p class="muted">${data.waiting ? say('{name} 件があなたの回答を待っています', String(data.waiting)) : e(t('回答が必要な依頼はありません'))}</p></div>
        <a href="#tickets">${e(t('チケット一覧'))} ${icon('arrow')}</a></div>
      ${items.length ? `<ol class="portal-requests">${items.map(request).join('')}</ol>` : `<p class="muted padded-note">${e(t('進行中の依頼はありません。'))}</p>`}
      ${pager(data, n => '#home?page='+n)}</section>
      <div class="portal-aside">
        ${articles.length?`<section class="card padded portal-links"><h2>${e(t('新しい記事'))} <a href="#knowledge">${e(t('すべて見る'))}</a></h2>
          <ul>${articles.map(a=>`<li><a href="#knowledge?id=${e(a.id)}">${icon('file')}<span><strong>${e(a.title)}</strong><small>${e(a.category)}</small></span></a></li>`).join('')}</ul></section>`:''}
        <nav class="card portal-shortcuts">${[['catalog','grid','サービスを申請'],['requests','check','申請・承認'],['policies','guide','社内規程']].map(([id,glyph,label])=>
          `<a href="#${id}">${icon(glyph)}${e(t(label))}${icon('chevron')}</a>`).join('')}</nav>
      </div></div>`;
}
