import { api, state } from '../core.js';
import { escape as e, getLanguage, number, time } from '../ui.js';
import { header, empty } from './common.js';
import { reasons } from './assist-reasons.js';
import { table } from './assist-report.js';
import { assistCopy, assistState } from './assist-state.js';

const ja = {
  title:'観測結果', intro:'直近30日間の新規 Web チケットで、AI の判断と担当者の最初の対応を比較します。',
  current:'現在のモード', refresh:'更新', changeOnHome:'ホームでモードを変更',
  stopped:'限定運用は自動停止中です。原因を確認して再承認してください。',
  local:'社内ルール', off:'無効', all:'すべて', matched:'一致', different:'相違', uncited:'引用なし',
  skipped:'対象外', failed:'判定失敗', waiting:'判定・対応待ち', answer:'返信', transfer:'転送', hold:'担当者に委ねる',
  compare:'チケット別の比較', ticket:'チケット', proposed:'AI の判断', actual:'担当者の初動', result:'比較結果',
  help:'比較の見方', explanation:'最初の公開返信か担当グループ変更まで AI 案を伏せます。返信は引用記事と版、転送は移管先の一致を確認します。引用なしの返信は比較できません。本文の正しさや解決を示す指標ではありません。',
  excluded:'設定や同意の条件を満たさない案件、判定中に状況が変わった案件などは対象外です。失敗にはタイムアウトを含みます。',
  previous:'前へ', next:'次へ', none:'この条件のチケットはありません。', filters:'比較結果で絞り込み',
};
const en = {
  title:'Observation results', intro:'Compare AI decisions with the first staff action on new web tickets from the last 30 days.',
  current:'Current mode', refresh:'Refresh', changeOnHome:'Change mode on Home',
  stopped:'Limited automation is stopped automatically. Review the cause and approve again.',
  local:'Local rules', off:'Off', all:'All', matched:'Matched', different:'Different', uncited:'No citation',
  skipped:'Excluded', failed:'Failed', waiting:'Waiting', answer:'Reply', transfer:'Transfer', hold:'Defer to staff',
  compare:'Ticket comparisons', ticket:'Ticket', proposed:'AI decision', actual:'First staff action', result:'Result',
  help:'How to read this report', explanation:'Predictions stay hidden until the first public staff reply or team change. Matches require the same article revision or destination team. Replies without a citation cannot be compared. A match says nothing about accuracy or resolution.',
  excluded:'Excluded tickets include those without applicable policies or consent and those that changed during evaluation. Failures include timeouts.',
  previous:'Previous', next:'Next', none:'No tickets match this filter.', filters:'Filter by comparison result',
};
const copy=()=>getLanguage()==='en'?en:ja;
const provider=(c,id)=>({openai:'OpenAI','opencode-go':'OpenCode Go',local:c.local})[id] ?? c.off;
const link=(result,page=1,reason='')=>`#assist?view=shadow&amp;result=${result}&amp;page=${page}${reason?'&amp;reason='+reason:''}`;

function settings(c,m,stateInfo,shared) {
  return `<section class="card padded shadow-settings">
    <div><h2>${c.current}　<span data-assist-shadow-mode>${shared.mode[stateInfo.stage]}</span></h2>
      <p>${shared.effect[stateInfo.effect]}</p>
      ${stateInfo.reason?`<p class="copilot-caution" role="note" data-assist-shadow-reason>${shared.reason[stateInfo.reason]}</p>`:''}
      ${stateInfo.needsApproval?`<p class="copilot-caution" role="alert" data-assist-shadow-stop>${c.stopped}</p>`:''}
      <p><a class="button secondary" href="#assist">${c.changeOnHome}</a></p></div>
  </section>`;
}

function decision(c,row,ai) {
  const action=ai?row.ai:row.human;
  if (!action) return '—';
  const id=ai?row.articleId:row.citedId;
  const version=ai?row.revision:row.citedVersion;
  const source=id?`<a data-no-i18n href="#article/${encodeURIComponent(id)}?version=${e(version)}">${e(ai?row.article:row.cited)} v${e(version)}</a>`:c.uncited;
  const detail=action==='transfer'?`<span data-no-i18n>${e(ai?row.team:row.assigned)}</span>`:action==='answer'?source:'';
  return `<span>${c[action]}${ai?` (${provider(c,row.provider)})`:''}${detail?`<small>${detail}</small>`:''}</span>`;
}

export async function render(tabs) {
  const {signal,params}=state;
  const labels=reasons[getLanguage()==='en'?'en':'ja'];
  const reason=Object.hasOwn(labels,params.get('reason'))?params.get('reason'):'';
  const filters=['all','different','matched','uncited','waiting','skipped','failed'];
  const filter=reason?'different':filters.find(key=>key===params.get('result')) ?? 'all';
  const page=/^[1-9][0-9]{0,5}$/.test(params.get('page'))?Number(params.get('page')):1;
  const [mode,{counts,rows,limit}]=await Promise.all([api('assist/mode',{signal}),api(`reports/shadow?result=${filter}&page=${page}${reason?'&reason='+reason:''}`,{signal})]);
  if (signal.aborted) return null;
  const c=copy();
  const shared=assistCopy();
  const stateInfo=assistState(mode);
  const count=key=>counts[key==='all'?'total':key];
  const nav=reason?`<p>${labels[reason]} (${counts.different})　<a href="#assist?view=shadow">${c.clear}</a></p>`:`<nav class="tabs" aria-label="${c.filters}">${filters.map(key=>
    `<a href="${link(key)}"${filter===key?' aria-current="page"':''}>${c[key]} (${count(key)})</a>`).join('')}</nav>`;
  const pages=Math.max(1,Math.ceil(count(filter)/limit));
  const pager=pages>1 || page>1 ? `<div class="form-actions">
    ${page>1?`<a href="${link(filter,Math.min(pages,page-1),reason)}">${c.previous}</a>`:''}
    ${page} / ${pages} ${page<pages?`<a href="${link(filter,page+1,reason)}">${c.next}</a>`:''}</div>`:'';
  const body=rows.map(row=>{
    const tone={matched:'resolved',different:'rejected',failed:'rejected',waiting:'pending'}[row.result] ?? '';
    return [`<a href="#tickets?id=${encodeURIComponent(row.id)}">${e(number(row.number,row.kind))}</a><small class="muted">${time(row.createdAt)}</small>`,
      decision(c,row,true),decision(c,row,false),`<span><span class="badge ${tone}">${c[row.result]}</span>${row.reason?`<small class="muted">${labels[row.reason]}</small>`:''}</span>`];
  });
  return header(c.title,c.intro,`<button class="button secondary" data-action="shadow-refresh">${c.refresh}</button>`)+tabs+
    settings(c,mode,stateInfo,shared)+`<details class="assist-method"><summary>${c.help}</summary><p>${c.explanation}</p><p>${c.excluded}</p></details>`+
    nav+(rows.length?table(c.compare,'',[c.ticket,c.proposed,c.actual,c.result],body,'shadow-cases'):empty(c.none))+pager;
}
