import { api, state, submit, update } from '../core.js';
import { escape as e, getLanguage, number, time } from '../ui.js';
import { header, empty, errorSlot } from './common.js';
import { reasons } from './assist-reasons.js';
import { table } from './assist-report.js';

const ja = {
  title:'シャドーモード', intro:'直近30日間の新規 Web チケットで、AI の判断と担当者の最初の対応を比較します。',
  current:'現在のモード', switch:'モードを変更', apply:'変更する', refresh:'更新', policies:'自動化ルール',
  limited:'限定運用', clear:'絞り込みを解除', shadow:'シャドー', normal:'通常', paused:'一時停止', saved:'モードを変更しました。',
  status:{limited:'管理者が承認した範囲だけ自動対応します。モードを変えると限定承認は解除されます。',shadow:'AI は判定だけを記録します。返信・転送は担当者が行います。',normal:'有効な設定に従い、AI が返信・転送を実行できます。',paused:'AI の自動返信・転送と新しい比較記録を停止しています。'},
  confirm:'通常に戻すと、設定に従って新規チケットに自動で返信・転送します。続けますか？',
  change:'切替時に処理中の自動対応は取り消します。未解決の既存案件も自動転送されなくなります。',
  disabled:'判定を始めるには、自動化ルールで返信または転送を設定してください。',
  local:'社内ルール', off:'無効', all:'すべて', matched:'一致', different:'相違', uncited:'引用なし',
  skipped:'対象外', failed:'判定失敗', waiting:'判定・対応待ち', answer:'返信', transfer:'転送', hold:'担当者に委ねる',
  compare:'チケット別の比較', ticket:'チケット', proposed:'AI の判断', actual:'担当者の初動', result:'比較結果',
  help:'比較の見方', explanation:'最初の公開返信か担当グループ変更まで AI 案を伏せます。返信は引用記事と版、転送は移管先の一致を確認します。引用なしの返信は比較できません。本文の正しさや解決を示す指標ではありません。',
  excluded:'設定や同意の条件を満たさない案件、判定中に状況が変わった案件などは対象外です。失敗にはタイムアウトを含みます。',
  previous:'前へ', next:'次へ', none:'この条件のチケットはありません。', filters:'比較結果で絞り込み',
};
const en = {
  title:'Shadow mode', intro:'Compare AI decisions with the first staff action on new web tickets from the last 30 days.',
  current:'Current mode', switch:'Change mode', apply:'Apply', refresh:'Refresh', policies:'Automation rules',
  limited:'Limited', clear:'Clear filter', shadow:'Shadow', normal:'Normal', paused:'Paused', saved:'Mode changed.',
  status:{limited:'Only approved scopes are automated. Switching modes clears these approvals.',shadow:'AI records decisions only. Staff send replies and transfer tickets.',normal:'AI can reply and transfer tickets under enabled policies.',paused:'Automatic replies, AI transfers and new comparisons are paused.'},
  confirm:'Returning to normal allows automatic replies and transfers on new tickets under the saved policies. Continue?',
  change:'Switching cancels pending automatic actions and disables automatic transfers for existing unresolved tickets.',
  disabled:'Configure a reply or transfer policy in Automation rules to start evaluating tickets.',
  local:'Local rules', off:'Off', all:'All', matched:'Matched', different:'Different', uncited:'No citation',
  skipped:'Excluded', failed:'Failed', waiting:'Waiting', answer:'Reply', transfer:'Transfer', hold:'Defer to staff',
  compare:'Ticket comparisons', ticket:'Ticket', proposed:'AI decision', actual:'First staff action', result:'Result',
  help:'How to read this report', explanation:'Predictions stay hidden until the first public staff reply or team change. Matches require the same article revision or destination team. Replies without a citation cannot be compared. A match says nothing about accuracy or resolution.',
  excluded:'Excluded tickets include those without applicable policies or consent and those that changed during evaluation. Failures include timeouts.',
  previous:'Previous', next:'Next', none:'No tickets match this filter.', filters:'Filter by comparison result',
};
const copy=()=>getLanguage()==='en'?en:ja;
const provider=(c,id)=>({openai:'OpenAI','opencode-go':'OpenCode Go',local:c.local})[id] ?? c.off;
const link=(result,page=1,reason='')=>`#reports?view=shadow&amp;result=${result}&amp;page=${page}${reason?'&amp;reason='+reason:''}`;

function settings(c,m) {
  return `<section class="card padded shadow-settings">
    <div><h2>${c.current}　${c[m.mode]}</h2><p>${c.status[m.mode]}</p>
      ${m.mode==='shadow' && m.routing==='off' && m.reply==='off'?`<p>${c.disabled}</p>`:''}
      ${m.needsApproval?`<p><a href="#reports?view=monitor">${c===en?'Review the automatic stop before reapproval':'自動停止の原因と再承認の手順を確認'}</a></p>`:''}
      <p class="muted">${c.answer} (${provider(c,m.reply)})　${c.transfer} (${provider(c,m.routing)})　<a href="#automation">${c.policies}</a></p></div>
    <form id="shadow-mode" class="filters">
      <input type="hidden" name="version" value="${e(m.version)}">
      <label>${c.switch}<select name="mode" required>
        <option value="">—</option>${['shadow','paused','normal'].filter(id=>id!==m.mode && !(m.needsApproval && id==='normal')).map(id=>
          `<option value="${id}">${c[id]}</option>`).join('')}
      </select></label>
      <button type="submit" class="button secondary">${c.apply}</button>${errorSlot}
    </form>
    <small class="muted">${c.change}</small>
  </section>`;
}

export function changeMode(form,values) {
  const c=copy();
  if (!form.isConnected || (values.mode==='normal' && !confirm(c.confirm))) return;
  return submit(form,'assist/mode','PUT',{version:Number(values.version),mode:values.mode},()=>update(c.saved));
}

function decision(c,row,ai) {
  const action=ai?row.ai:row.human;
  if (!action) return '—';
  const id=ai?row.articleId:row.citedId;
  const version=ai?row.revision:row.citedVersion;
  const source=id?`<a data-no-i18n href="#article/${encodeURIComponent(id)}?version=${e(version)}">${e(ai?row.article:row.cited)} v${e(version)}</a>`:c.uncited;
  const detail=action==='transfer'?e(ai?row.team:row.assigned):action==='answer'?source:'';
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
  const count=key=>counts[key==='all'?'total':key];
  const nav=reason?`<p>${labels[reason]} (${counts.different})　<a href="#reports?view=shadow">${c.clear}</a></p>`:`<nav class="tabs" aria-label="${c.filters}">${filters.map(key=>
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
    settings(c,mode)+`<details class="assist-method"><summary>${c.help}</summary><p>${c.explanation}</p><p>${c.excluded}</p></details>`+
    nav+(rows.length?table(c.compare,'',[c.ticket,c.proposed,c.actual,c.result],body,'shadow-cases'):empty(c.none))+pager;
}
