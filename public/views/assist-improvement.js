import { api, state, update } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, getLanguage, categories, t } from '../ui.js';
import { header, errorSlot, empty } from './common.js';
import { table } from './assist-report.js';
import { reasons } from './assist-reasons.js';

const ja = {
  title:'AI と担当者の違いと限定運用', intro:'直近30日の観測記録から、見直したい事例と自動対応の候補を確認します。',
  refresh:'更新', overview:'判断が分かれた理由', cases:'事例を確認', mode:'モード設定', shadow:'観測のみ', paused:'停止', normal:'全対象', limited:'限定運用',
  gap:'「ナレッジ不足の候補」は検索結果がなく、担当者も引用なしで返信した事例です。記事の有無や検索語を確認してください。',
  byCategory:'カテゴリ別の一致率', byArticle:'記事版別の一致率', category:'起票時カテゴリ', article:'AI が選んだ記事と版', unknown:'不明', rate:'一致率', difference:'相違', uncited:'引用なし',
  help:'一致率は一致件数を一致と相違の合計で割った値です。比較できない引用なし、未対応、失敗、対象外は分母から除きます。記事別は AI が返信を選んだ事例に限ります。',
  request:'サービス依頼', incident:'障害・問い合わせ', answer:'返信', transfer:'転送', local:'社内ルール',
  dialogue:'追加質問を許可', clarify:'依頼者の同意がある場合、最大2問の回答を使ってこの記事を再判定します。',
  grants:'承認済みの範囲', candidates:'限定運用の候補', scope:'種別とカテゴリ', target:'処理と対象', status:'状態', operation:'操作',
  allow:'承認する', remove:'撤回する', active:'承認済み', stale:'設定変更で無効', example:'一致事例', rule:'設定版',
  warning:'現行設定で一致した事例が1件以上ある範囲です。少数の一致は品質を保証しません。相違や引用なしの件数も確認してください。',
  effect:'承認すると限定運用に切り替わり、新規 Web チケットに実際の返信・転送を行います。範囲外と未解決申告は人が対応します。転送は承認先の全キーワードが対象です。新しい観測記録は停止します。',
  blocked:'承認を始めるには、ホームで観測のみに切り替えてください。',
  approve:'この範囲で実際の自動対応を有効にしますか？', revoke:'この承認を撤回しますか？',
  switch:'変更時に処理中の自動対応を中止します。最後の承認を撤回すると観測のみに戻ります。',
  done:'限定運用の設定を更新しました。', none:'比較できる事例はまだありません。', noCandidates:'新たに承認できる範囲はありません。',
};
const en = {
  title:'AI vs staff differences & limited rollout', intro:'Review differences and potential automation scopes from the last 30 days of observation records.',
  refresh:'Refresh', overview:'Why decisions differed', cases:'Review cases', mode:'Mode settings', shadow:'Observe only', paused:'Paused', normal:'All tickets', limited:'Limited',
  gap:'A possible knowledge gap means search returned no articles and staff replied without a citation. Check coverage and search terms.',
  byCategory:'Matches by category', byArticle:'Matches by article revision', category:'Intake category', article:'Article revision chosen by AI', unknown:'Unknown', rate:'Match rate', difference:'Different', uncited:'Uncited',
  help:'Match rate divides matches by matches plus differences. Uncited comparisons, pending, failed and excluded cases do not count. Article results cover proposed AI replies only.',
  request:'Service request', incident:'Incident', answer:'Reply', transfer:'Transfer', local:'Local rules',
  dialogue:'Allow follow-up questions', clarify:'With requester consent, use up to two answers to reassess this article.',
  grants:'Approved scopes', candidates:'Limited rollout candidates', scope:'Type and category', target:'Action and target', status:'Status', operation:'Action',
  allow:'Approve', remove:'Revoke', active:'Approved', stale:'Settings changed', example:'Matched case', rule:'Policy',
  warning:'Each scope has at least one match under the current policy. Small samples do not establish quality. Check differences and missing citations.',
  effect:'Approval starts live replies or transfers on new web tickets in the approved scopes. Staff handle other tickets and unresolved follow-ups. All configured keywords for the approved destination apply. New observation records stop.',
  blocked:'Switch to Observe only on Home to start approving scopes.',
  approve:'Enable real automatic actions for this scope?', revoke:'Revoke this scope?',
  switch:'Changes cancel pending automation. Revoking the last scope restores Observe only.',
  done:'Limited rollout updated.', none:'No comparable cases yet.', noCandidates:'No further scopes are eligible.',
};
const copy=()=>getLanguage()==='en'?en:ja;
const category=(c,id)=>id?e(t(categories[id])):c.unknown;
const article=(id,version,title)=>`<a data-no-i18n href="#article/${encodeURIComponent(id)}?version=${e(version)}">${e(title)} v${e(version)}</a>`;
function rate(row) {
  const n=row.matched+row.different;
  return n?`<span><strong>${Number((100*row.matched/n).toFixed(1))}%</strong> <small class="muted">(${row.matched}/${n})</small></span>`:'—';
}

function breakdown(c,data) {
  const labels=reasons[c===en?'en':'ja'];
  const issues=data.reasons.map(({reason,count})=>
    `<a href="#assist?view=shadow&amp;reason=${reason}">${labels[reason]} <strong>${count}</strong></a>`).join('');
  const summary=issues?`<section class="card padded improvement-reasons"><h2>${c.overview}</h2>
    <nav aria-label="${c.cases}">${issues}</nav>${data.reasons.some(r=>r.reason==='gap')?`<p class="muted">${c.gap}</p>`:''}</section>`:'';
  const scores=(title,label,rows,first)=>rows.length?table(title,'',[label,c.rate,c.difference,c.uncited],
    rows.map(r=>[first(r),rate(r),r.different,r.uncited]),'improvement-scores'):'';
  return summary+scores(c.byCategory,c.category,data.categories,r=>category(c,r.category))+
    scores(c.byArticle,c.article,data.articles,r=>article(r.id,r.revision,r.title))+`<p class="muted improvement-note">${c.help}</p>`;
}

function scopes(c,data,approved) {
  const list=approved?data.grants:data.candidates;
  if (!list.length) return approved?'':`<p class="muted">${c.noCandidates}</p>`;
  const title=approved?c.grants:c.candidates;
  const operation=approved?'revoke':'approve';
  return table(title,'',[c.scope,c.target,approved?c.status:c.rate,c.operation],list.map(r=>{
    const match=`<a href="#tickets?id=${encodeURIComponent(r.id)}">${c.example}</a>`;
    const target=r.action==='answer'?article(r.target,r.revision,r.label):`<span data-no-i18n>${e(r.label)}</span>`;
    const provider=({local:c.local,openai:'OpenAI','opencode-go':'OpenCode Go'})[r.provider];
    const stats=approved?((r.active?c.active:c.stale)+(r.dialogue?`<small>${c.dialogue}</small>`:'')):`${rate(r)}<small>${c.difference} ${r.different} / ${c.uncited} ${r.uncited}</small>`;
    const comparison=approved?'':` / ${c.rate} ${r.matched}/${r.matched+r.different} / ${c.difference} ${r.different} / ${c.uncited} ${r.uncited}`;
    const detail=[c[r.kind],category(c,r.category),c[r.action],e(r.label)+(r.revision?' v'+r.revision:'')].join(' / ');
    return [`<span>${category(c,r.category)}<small>${c[r.kind]}</small></span>`,
      `<span>${c[r.action]}　${target}<small>${provider?provider+' / ':''}${c.rule} ${r.policy}　${match}</small></span>`,`<span>${stats}</span>`,
      `<form class="assist-scope" data-detail="${detail}${comparison}">
        <input type="hidden" name="caseId" value="${e(r.id)}"><input type="hidden" name="version" value="${data.version}">
        <input type="hidden" name="operation" value="${operation}">
        ${!approved && r.action==='answer'?`<label class="check"><input type="checkbox" name="dialogue" value="yes" autocomplete="off">${c.dialogue}</label>`:''}
        <button type="submit" class="button secondary" aria-label="${approved?c.remove:c.allow} ${detail}">${approved?c.remove:c.allow}</button>${errorSlot}</form>`];
  }),'shadow-cases improvement-'+operation);
}

export function changeScope(form,values) {
  const c=copy();
  if (values.dialogue) values.dialogue=true;
  const question=values.operation==='approve'?c.approve+'\n'+c.effect+(values.dialogue?'\n'+c.clarify:''):c.revoke;
  if (!form.isConnected || !confirm(question+'\n\n'+form.dataset.detail+'\n\n'+c.switch)) return;
  return submit(form,'assist/scope','PUT',{...values,version:Number(values.version)},()=>update(c.done));
}

export async function render(tabs) {
  const {signal}=state;
  const data=await api('reports/improvement',{signal});
  if (signal.aborted) return null;
  const c=copy();
  const canEdit=['shadow','limited'].includes(data.mode);
  const info=`<p class="improvement-note"><strong>${c[data.mode]}</strong>　<a href="#assist">${c.mode}</a></p>`;
  return header(c.title,c.intro,`<button class="button secondary" data-action="shadow-refresh">${c.refresh}</button>`)+tabs+info+
    (data.needsApproval?`<p><a href="#assist?view=monitor">${c===en?'Review the stop and collect new matches before approving again.':'自動停止の原因を確認し、停止後の一致事例で再承認してください。'}</a></p>`:'')+
    scopes(c,data,true)+(data.categories.length?breakdown(c,data):empty(c.none))+
    (canEdit?`<div class="improvement-note"><p>${c.warning}</p><p class="muted">${c.effect}</p></div>`+scopes(c,data,false)
      :`<p class="muted">${c.blocked}</p>`);
}
