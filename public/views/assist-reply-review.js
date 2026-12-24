import { api, state, update } from '../core.js';
import { submit } from '../submit.js';
import {escape as e,getLanguage,icon,number,time} from '../ui.js';
import {empty,errorSlot,header} from './common.js';
import {table} from './assist-report.js';

const ja={
  effect:'再評価・効果測定',
  title:'全対象の自動返信',intro:'記事と規程の版ごとに、有人対応の依頼と再オープンを確認します。',
  back:'運用品質に戻る',all:'すべて',article:'ナレッジ記事',policy:'社内規程',source:'返信の根拠',
  replies:'自動返信',responses:'結果の回答',resolved:'自己解決',alerts:'注意が必要な根拠',days:'直近30日',
  unknown:'未回答',excluding:'再オープンを除く',unit:'記事の版・規程の条文',signals:'根拠別の実績',requested:'有人希望率',
  reopened:'再オープン',rate:'再開率',notice:'注意',focus:'対象を絞る',queue:'返信の確認と改善',clear:'絞り込みを解除',
  explanation:'集計方法と注意の基準',rule:(n,p)=>`有人希望率は解決確認に回答した件数、再開率は解決申告数を分母とします。各分母が${n}件以上で割合が${p}%以上なら注意を表示します。未回答はどちらにも含めません。全対象は自動停止しません。`,
  workflow:'確認対象は全期間です。チケットと当時の根拠を確認し、見直しが必要な場合は改善後に結果を記録してください。記録だけでは記事・規程・転送設定は変わりません。',
  pending:'未確認',active:'改善中',done:'確認済み',previous:'前へ',next:'次へ',ticket:'チケット',outcome:'経緯',
  helpdesk:'ヘルプデスク受付',transferred:'チーム移管',finding:'判定',result:'改善結果',choose:'選択してください',
  expected:'妥当な有人対応',content:'根拠の見直し',scope:'適用条件の見直し',routing:'転送先の見直し',
  corrected:'修正を確認',suspended:'停止を確認',verified:'再検証して変更不要',record:'記録する',
  saved:'判定を記録しました。',completed:'確認結果を記録しました。',confirm:'この内容で記録しますか？ 記録は取り消せません。',
  none:'この条件の確認対象はありません。',noReplies:'該当する自動返信はありません。',focused:'根拠で絞り込み中',
};
const en={
  effect:'Re-evaluate',
  title:'All-ticket replies',intro:'Review requests for human help and reopened tickets by article revision or policy clause.',
  back:'Back to Operations quality',all:'All',article:'Articles',policy:'Policies',source:'Reply source',
  replies:'Replies',responses:'Outcomes reported',resolved:'Self-resolved',alerts:'Sources to check',days:'Last 30 days',
  unknown:'Unanswered',excluding:'Excludes reopened',unit:'Revisions or clauses',signals:'Source performance',requested:'Help requested',
  reopened:'Reopened',rate:'Reopen rate',notice:'Check',focus:'Filter reviews',queue:'Review and improve',clear:'Clear filter',
  explanation:'How the flags work',rule:(n,p)=>`Help requests use all reported outcomes. Reopenings use reported resolutions. A rate of at least ${p}% with at least ${n} observations is flagged. Unanswered replies are excluded. Flags do not stop automation in All tickets mode.`,
  workflow:'Reviews cover all dates. Check the ticket and its original source. If changes are needed, record the result after verifying them. Recording a finding leaves sources and routing unchanged.',
  pending:'To review',active:'In progress',done:'Reviewed',previous:'Previous',next:'Next',ticket:'Ticket',outcome:'Outcome',
  helpdesk:'Help desk',transferred:'Transferred',finding:'Finding',result:'Follow-up',choose:'Choose a finding',
  expected:'Appropriate handoff',content:'Review content',scope:'Review scope',routing:'Review routing',
  corrected:'Fix confirmed',suspended:'Suspension confirmed',verified:'Verified, no change needed',record:'Record',
  saved:'Finding recorded.',completed:'Review completed.',confirm:'Record this finding? This cannot be undone.',
  none:'No matching reviews.',noReplies:'No matching replies.',focused:'Filtered by source',
};
const copy=()=>getLanguage()==='en'?en:ja;
const key=r=>[r.sourceId,r.revision,r.ordinal].join('/');
const base='#assist?view=monitor&scope=normal';
export function source(r) {
  const policy=r.source==='policy';
  const url=policy?'#policies/'+encodeURIComponent(r.sourceId)+'?clause='+r.ordinal
    :'#article/'+encodeURIComponent(r.sourceId)+'?version='+r.revision;
  const detail=policy?`${e(r.code)} / ${e(r.edition)} (v${r.revision}) / #${r.ordinal}`:`v${r.revision}`;
  return `<a data-no-i18n href="${url}">${e(r.label)}</a><small class="muted">${detail}</small>`;
}

function stats(c,d) {
  const m=d.totals;
  const card=(name,n,hint,glyph,tone)=>`<div class="card metric"><div class="metric-icon ${tone}">${icon(glyph)}</div>
    <div><span>${name}</span><strong>${n}</strong><small class="muted">${hint}</small></div></div>`;
  return `<div class="metrics assist-metrics">
    ${card(c.replies,m.replies,c.days,'reply','blue')}
    ${card(c.responses,m.responded,c.unknown+' '+(m.replies-m.responded),'users','violet')}
    ${card(c.resolved,m.selfResolved,c.excluding,'check','mint')}
    ${card(c.alerts,m.alerts,c.unit,'repeat','amber')}</div>`;
}

function decision(c,r,stage) {
  const review=r.cause?`<strong>${c[r.cause]}</strong>`:'';
  const history=r.reviewer?`<small class="muted">${e(r.reviewer)}　${time(r.reviewedAt)}</small>`:'';
  if(stage==='done') return review+(r.result?`<small>${c[r.result]}</small>`:'')+history;
  const options=stage==='pending'?['expected','content','scope','routing']:['corrected','suspended','verified'];
  const label=(stage==='pending'?c.finding:c.result)+' '+number(r.number,r.kind);
  return review+history+`<form class="reply-review">
    ${['ticketId','replyId','version','replyCount'].map(k=>`<input type="hidden" name="${k}" value="${e(r[k])}">`).join('')}
    <input type="hidden" name="stage" value="${stage}">
    <select name="finding" required aria-label="${e(label)}"><option value="">${c.choose}</option>
      ${options.map(k=>`<option value="${k}">${c[k]}</option>`).join('')}</select>
    <button class="button secondary" aria-label="${e(c.record+' '+label)}">${c.record}</button>${errorSlot}</form>`;
}

export function record(form,values) {
  const c=copy();
  if(!form.isConnected || !confirm(c[values.finding]+'\n'+c.confirm)) return;
  return submit(form,'assist/reply-review','PUT',{...values,version:Number(values.version),replyCount:Number(values.replyCount)},
    ()=>update(values.stage==='active'||values.finding==='expected'?c.completed:c.saved));
}

export async function render(tabs) {
  const {signal,params}=state;
  const q=new URLSearchParams();
  for(const k of ['stage','source','focus','page','sources']) if(params.has(k)) q.set(k,params.get(k));
  const d=await api('reports/reply-quality?'+q,{signal});
  if(signal.aborted) return null;
  const c=copy();
  const href=patch=>{
    const p=new URLSearchParams(q);
    for(const [k,v] of Object.entries(patch)) if(v==null) p.delete(k); else p.set(k,v);
    return e(base+(p.size?'&'+p:''));
  };
  const pager=(field,more)=>d[field]>1||more?`<div class="form-actions">
    ${d[field]>1?`<a href="${href({[field]:d[field]-1})}">${c.previous}</a>`:''} ${d[field]}
    ${more?`<a href="${href({[field]:d[field]+1})}">${c.next}</a>`:''}</div>`:'';
  const ratio=(n,total,flag)=>total?`<span>${Number((n*100/total).toFixed(1))}%</span>
    <small>${n} / ${total} ${flag?`<span class="badge pending">${c.notice}</span>`:''}</small>`:'—';
  const group=(keys,field,title)=>`<nav class="tabs" aria-label="${title}">${keys.map(k=>{
    const patch=field==='source'?{source:k,focus:null,sources:null,page:null}:{stage:k,page:null};
    return `<a href="${href(patch)}" ${d[field]===k?'aria-current="page"':''}>${c[k]}${field==='stage'?' '+d.counts[k]:''}</a>`;
  }).join('')}</nav>`;
  const signals=d.signals.map(r=>[source(r),r.replies,ratio(r.requested,r.responded,r.helpAlert),
    ratio(r.reopened,r.resolved,r.reopenAlert),
    `<a href="${href({focus:key(r),page:null,stage:null})}">${c.focus}</a>`]);
  const cases=d.entries.map(r=>[
    `<a href="#tickets?id=${e(r.ticketId)}">${e(number(r.number,r.kind))}</a><small class="muted">${time(r.occurredAt)}</small>
      <a href="#assist?view=monitor&amp;scope=effect&amp;replyId=${e(r.replyId)}${q.size?'&amp;'+e(q.toString()):''}">${c.effect}</a>`,
    source(r),c[r.handling],decision(c,r,d.stage)]);
  return header(c.title,c.intro,`<a class="button secondary" href="#assist?view=monitor">${c.back}</a>`)+tabs+
    group(['all','article','policy'],'source',c.source)+stats(c,d)+
    (signals.length?table(c.signals,c.days,[c.source,c.replies,c.requested,c.rate,c.queue],signals,'shadow-cases reply-signals'):empty(c.noReplies))+
    pager('sources',d.moreSources)+
    `<details class="assist-method"><summary>${c.explanation}</summary><p>${c.rule(d.totals.minimum,d.totals.percent)}</p></details>
    <div class="improvement-note"><h2>${c.queue}</h2><p>${c.workflow}</p></div>`+
    (d.focus?`<div class="assist-row">${c.focused} <a href="${href({focus:null,page:null})}">${c.clear}</a></div>`:'')+
    group(['pending','active','done'],'stage',c.queue)+
    (cases.length?table(c[d.stage],String(d.counts[d.stage]),[c.ticket,c.source,c.outcome,d.stage==='pending'?c.finding:c.result],
      cases,'shadow-cases reply-queue'):empty(c.none))+pager('page',d.more);
}
