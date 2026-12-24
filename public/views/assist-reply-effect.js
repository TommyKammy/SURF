import { api, state, update } from '../core.js';
import { submit } from '../submit.js';
import {escape as e,getLanguage,number,time} from '../ui.js';
import {errorSlot,header} from './common.js';
import {table} from './assist-report.js';
import {source} from './assist-reply-review.js';

const ja={
  title:'再評価・効果測定',back:'確認一覧に戻る',ticket:'問い合わせを開く',
  intro:'元の問い合わせを現行版と再照合します。外部 AI への送信やチケットへの返信は行いません。',
  old:'返信当時の回答',now:'現行版の回答候補',enabled:'自動返信の許可あり',disabled:'自動返信の許可なし',
  trial:'当時のキーワードで仮に照合しました。',unchanged:'公開中の根拠に新しい版はありません。',
  unavailable:'現行版は未公開、利用停止中、または自動返信の対象外です。',
  held:'同じ根拠から安全に回答を一つに絞れないため、再評価を保留しました。',
  verdict:'回答候補の評価',better:'改善',same:'同等',worse:'悪化',choose:'評価を選択',record:'評価を記録',
  confirm:'この評価は取り消せません。記録しますか？',saved:'評価を記録しました。',rated:'この版は評価済みです。',
  note:'同じ返信と改訂版の組み合わせにつき1回記録できます。改善状況と自動返信の設定は変わりません。',
  stats:'全対象の実績',sample:'各版の直近30件まで',metric:'指標',before:'返信時の版',after:'現行版',diff:'差',
  self:'自己解決率',help:'有人希望率',reopen:'再開率',few:'件数不足',unknown:'未回答',period:'返信期間（日本時間）',
  limits:n=>`自己解決率は再開を除く解決件数を全返信数で割ります。有人希望率の分母は結果の回答数、再開率は解決申告数です。どちらかの分母が${n}件未満なら差を表示しません。対象者や期間が異なるため、差だけで改訂の効果は判断できません。`,
  history:'評価履歴',recent:'直近10件まで',version:'評価した版',reviewer:'評価者',at:'記録日時',
};
const en={
  title:'Re-evaluate a reply',back:'Back to reviews',ticket:'Open ticket',
  intro:'Check the original request against current sources locally. No external AI calls or replies are sent.',
  old:'Original reply',now:'Current candidate',enabled:'Approved for auto-reply',disabled:'No auto-reply approval',
  trial:'Tested with the original keywords.',unchanged:'No newer published revision.',
  unavailable:'The current revision is unpublished, suspended or ineligible for replies.',
  held:'Re-evaluation paused. A single safe answer from the same source could not be verified.',
  verdict:'Rate the candidate',better:'Better',same:'Same',worse:'Worse',choose:'Choose a rating',record:'Record rating',
  confirm:'Record this rating? It cannot be undone.',saved:'Rating recorded.',rated:'This revision has already been rated.',
  note:'One rating per reply and revision. Ratings leave the review status and auto-reply settings unchanged.',
  stats:'Observed outcomes in All tickets mode',sample:'Up to 30 latest replies per revision',metric:'Metric',before:'Original revision',
  after:'Current revision',diff:'Change',self:'Self-resolution',help:'Help requested',reopen:'Reopen rate',few:'Too few cases',
  unknown:'Unanswered',period:'Reply dates (JST)',
  limits:n=>`Self-resolution excludes reopened tickets and uses all replies. Help requests use reported outcomes. Reopenings use reported resolutions. Changes require both denominators to reach ${n}. Different dates and populations prevent causal conclusions.`,
  history:'Rating history',recent:'Up to 10 latest',version:'Revision rated',reviewer:'Reviewer',at:'Recorded',
};
const copy=()=>getLanguage()==='en'?en:ja;

function answer(c,d,r,current) {
  const reference=r?source({...r,source:d.source,code:d.code,sourceId:r.id,label:r.title}):'';
  const permission=current && r?`<p class="muted">${r.enabled?c.enabled:c.disabled}
    ${!r.enabled && d.source==='article'?c.trial:''}</p>`:'';
  return `<section class="card padded effect-answer"><h2>${current?c.now:c.old}</h2>
    ${r?`<div>${reference}</div><div class="body-text" data-no-i18n>${e(r.body)}</div>`:`<p>${c[d.status]}</p>`}${permission}</section>`;
}

function outcomes(c,d) {
  const a=d.before.metrics,b=d.after?.metrics;
  const pct=([n,total])=>100*n/total;
  const rate=v=>v?.[1]?`<span>${Number(pct(v).toFixed(1))}% <small>${v[0]} / ${v[1]}</small></span>`:'—';
  function difference(x,y) {
    if(!y) return '—';
    if(x[1]<d.minimum || y[1]<d.minimum) return c.few;
    const delta=Number((pct(y)-pct(x)).toFixed(1));
    return (delta>0?'+':'')+delta+' pt';
  }
  const rows=['self','help','reopen'].map(k=>[c[k],rate(a[k]),rate(b?.[k]),difference(a[k],b?.[k])]);
  const day=iso=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date(iso));
  const range=m=>m?.replies?[...new Set([day(m.firstAt),day(m.lastAt)])].join(' – '):'—';
  rows.push([c.unknown,a.unanswered,b?.unanswered??'—','—'],[c.period,range(a),range(b),'—']);
  return table(c.stats,c.sample,[c.metric,c.before,c.after,c.diff],rows,'shadow-cases monitor-stats')+
    `<p class="assist-method">${c.limits(d.minimum)}</p>`;
}

function judgement(c,d) {
  const history=d.history.length?table(c.history,c.recent,[c.version,c.verdict,c.reviewer,c.at],
    d.history.map(v=>['v'+v.revision+(v.ordinal?' / #'+v.ordinal:''),c[v.verdict],e(v.reviewer),time(v.at)]),'shadow-cases'):'';
  if(!d.preview) return (d.after?`<p>${c.rated}</p>`:'')+history;
  return `<form class="card padded reply-evaluation">
    <input type="hidden" name="replyId" value="${e(d.replyId)}"><input type="hidden" name="preview" value="${e(d.preview)}">
    <div class="assist-row"><label for="verdict">${c.verdict}</label>
    <select id="verdict" name="verdict" required><option value="">${c.choose}</option>
      ${['better','same','worse'].map(k=>`<option value="${k}">${c[k]}</option>`).join('')}</select>
    <button class="button primary">${c.record}</button></div><p class="assist-method">${c.note}</p>${errorSlot}</form>`+history;
}

export function record(form,values) {
  const c=copy();
  if(!form.isConnected || !confirm(c[values.verdict]+'\n'+c.confirm)) return;
  return submit(form,'assist/reply-evaluation','PUT',values,()=>update(c.saved));
}

export async function render(tabs) {
  const {signal,params}=state;
  const d=await api('reports/reply-effect?replyId='+encodeURIComponent(params.get('replyId')??''),{signal});
  if(signal.aborted) return null;
  const c=copy(),q=new URLSearchParams(params);
  q.set('scope','normal');
  q.delete('replyId');
  return header(c.title,c.intro,`<a class="button secondary" href="#assist?${e(q.toString())}">${c.back}</a>`)+tabs+
    `<div class="assist-row"><a href="#tickets?id=${e(d.ticketId)}">${c.ticket}　${e(number(d.number,d.kind))}</a></div>
    <div class="effect-answers">${answer(c,d,d.before,false)}${answer(c,d,d.after,true)}</div>`+
    outcomes(c,d)+judgement(c,d);
}
