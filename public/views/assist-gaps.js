import { api, notify, sessionExpired, state, update } from '../core.js';
import { categories, escape as e, getLanguage, loadTranslations, number, t, time } from '../ui.js';
import { empty, header } from './common.js';
import { table } from './assist-report.js';

const ja={
  title:'ナレッジ改善', intro:'直近30日で繰り返された問い合わせから、記事の新規作成や改訂の候補を確認します。',
  refresh:'更新', all:'すべて', ready:'記事案を作成可能', draft:'作成中・審査中', approved:'承認済み',
  new:'新規記事案', improve:'引用記事の改訂案', waiting:'解決手順待ち', check:'記事を確認', outdated:'引用版が変更・非公開',
  topic:'共通する語句', evidence:'該当チケット', resolution:'解決手順あり', proposal:'改善候補', next:'次の操作',
  cases:'類似する問い合わせ', preview:'解決手順を確認', open:'下書きを開く', source:'作成元',
  signals:{empty:'記事が見つからず',unresolved:'未解決',reopened:'再オープン',dialogue:'対話後に引き継ぎ'},
  none:'条件に合う類似案件はありません。', changed:'状況が変わりました。候補を更新しました。', failed:'解決手順を取得できませんでした。',
  how:'候補の選び方', method:'担当範囲内で同じグループ・カテゴリ・引用版の案件を対象に、件名と追加回答でエラーコードまたは2語が一致するものをまとめます。未回答だけでは未解決に含めません。引用がない場合、直近の全社公開記事500件の題名に共通語がそろえば既存記事の確認を勧めます。',
  safety:'記事案は表示した作成元の公開返信1件を使います。社内での抽出が初期設定です。公開には別の担当者の承認が必要です。',
  limit:n=>`対象が多いため更新が新しい${n}件から集計しています。`,
  count:(n,m)=>`${n}件のチケット / ${m}候補`, tickets:n=>`${n}件を表示`,
};
const en={
  title:'Knowledge gaps',intro:'Review recurring issues from the last 30 days and decide where to add or revise guidance.',
  refresh:'Refresh',all:'All',ready:'Ready to draft',draft:'Draft or review',approved:'Approved',
  new:'New article',improve:'Revise cited article',waiting:'Awaiting resolution steps',check:'Check article',outdated:'Citation changed or withdrawn',
  topic:'Shared terms',evidence:'Tickets',resolution:'With steps',proposal:'Suggestion',next:'Next action',
  cases:'Recurring issues',preview:'Review steps',open:'Open draft',source:'Source',
  signals:{empty:'No article found',unresolved:'Unresolved',reopened:'Reopened',dialogue:'Handoff after questions'},
  none:'No recurring issues match this filter.',changed:'The source changed. Suggestions were refreshed.',failed:'Could not load resolution steps.',
  how:'How suggestions are selected',method:'Within your access, tickets with the same team, category and cited version are grouped by an error code or two shared terms in titles and clarification answers. Silence alone does not mean unresolved. Before proposing a new article, we check the latest 500 company-wide titles for the shared terms.',
  safety:'Only the indicated public staff reply is used for the draft. Extraction is local by default. A different reviewer must approve publication.',
  limit:n=>`Only the ${n} most recently updated matching tickets were scanned.`,
  count:(n,m)=>`${n} tickets / ${m} suggestions`,tickets:n=>`Show ${n} tickets`,
};
const copy=()=>getLanguage()==='en'?en:ja;
const ticketLink=r=>`<a href="#ticket/${encodeURIComponent(r.id)}">${e(number(r.number,r.kind))}</a>`;
function row(g,c) {
  const p=g.proposed;
  const source=g.tickets.find(r=>r.id===p?.id);
  const article=g.article;
  const label=article?`<small><a data-no-i18n href="#article/${encodeURIComponent(article.id)}?version=${article.version}">${e(article.title)} v${article.version}</a></small>`:'';
  const tickets=`<details><summary>${c.tickets(g.count)}</summary>
    ${g.tickets.map(r=>`<p>${ticketLink(r)} <small class="muted">${c.signals[r.signal]}</small></p>`).join('')}</details>`;
  const action=p?`<button class="button secondary" data-action="gap-preview" data-source="${e(JSON.stringify(p))}">${c.preview}</button>
      <small>${c.source}　${ticketLink(source)}</small>`
    :g.draftId?`<a href="#knowledge?mode=drafts&amp;draft=${encodeURIComponent(g.draftId)}">${c.open}</a>`:'—';
  return [`<span><strong data-no-i18n>${e(g.terms.join(' / '))}</strong><small>${e(t(categories[g.category]))}　<span data-no-i18n>${e(g.team)}</span></small>
    <small>${time(g.latest)}</small></span>`,tickets,`${g.resolutions} / ${g.count}`,
    `<span>${c[g.status]}${label}</span>`,`<div>${action}</div>`];
}

export async function render(tabs) {
  const {signal,params}=state;
  const data=await api('reports/gaps',{signal});
  if (signal.aborted) return null;
  const c=copy();
  const filters=['all','ready','draft','approved'];
  const selected=filters.includes(params.get('status'))?params.get('status'):'all';
  const matches=(g,f)=>f==='all'||(f==='ready'?g.proposed:g.status===f);
  const groups=data.groups.filter(g=>matches(g,selected));
  const links=filters.map(f=>`<a class="button secondary" href="#assist?view=gaps&amp;status=${f}" ${f===selected?'aria-current="page"':''}>${c[f]} (${data.groups.filter(g=>matches(g,f)).length})</a>`);
  return header(c.title,c.intro,`<button class="button secondary" data-action="shadow-refresh">${c.refresh}</button>`)+tabs+
    `<nav class="gap-filters" aria-label="${c.cases}">${links.join('')}</nav>`+
    (data.truncated?`<p class="muted">${c.limit(data.limit)}</p>`:'')+
    (groups.length?table(c.cases,c.count(groups.reduce((n,g)=>n+g.count,0),groups.length),
      [c.topic,c.evidence,c.resolution,c.proposal,c.next],groups.map(g=>row(g,c)),'shadow-cases gap-cases'):empty(c.none))+
    `<div class="improvement-note"><p>${c.safety}</p><details class="assist-method"><summary>${c.how}</summary><p>${c.method}</p></details></div>`;
}

// Fetch only the selected resolution, under current permissions. Stop if
// the final reply or article version no longer matches the recommendation.
export async function previewGap(button) {
  const {signal}=state;
  const active=()=>button.isConnected&&!signal.aborted;
  if (!active()||button.disabled) return;
  button.disabled=true;
  const source=JSON.parse(button.dataset.source);
  const path='tickets/'+encodeURIComponent(source.id)+'/assist/knowledge';
  const reload=()=>active()&&update(copy().changed);
  try {
    const [current,assist]=await Promise.all([api('reports/gaps',{signal}),import('../assist-knowledge.js'),loadTranslations(['tickets'])]);
    if (!active()) return;
    if (!current.groups.some(g=>g.proposed?.id===source.id && g.proposed.replyId===source.replyId)) return reload();
    const {candidate}=await api(path,{signal});
    if (!active()) return;
    if (!candidate || candidate.busy || candidate.draftId || candidate.replyId!==source.replyId ||
      candidate.version!==source.version || (candidate.article?.id??null)!==source.articleId ||
      (candidate.article?.version??null)!==source.articleVersion) return reload();
    assist.preview(button,candidate,path,active,reload,reload);
  } catch (error) {
    if (!active()) return;
    if (error.status===401) return sessionExpired();
    if ([403,404].includes(error.status)) return reload();
    notify(copy().failed);
  } finally {
    button.disabled=false;
  }
}
