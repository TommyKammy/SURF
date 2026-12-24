import { api, state, update } from '../core.js';
import { submit } from '../submit.js';
import { categories, escape as e, getLanguage, number, t, time } from '../ui.js';
import { empty, errorSlot, header } from './common.js';
import { table } from './assist-report.js';

const ja={
  normalReplies:'全対象の自動返信',inspect:'返信を確認する',
  workload:n=>`注意が必要な根拠 ${n.alerts}件　未確認 ${n.pending}件　改善中 ${n.active}件`,
  conversations:'追加質問の実績',subset:'対話後のみ',sessions:'対話開始',average:'平均質問数',waiting:'確認中',desk:'自動案内終了',
  self:'自己解決率',responded:'申告者の解決率',comparison:'合成事例の比較',method:'判定方法',matched:'正解と一致',reported:'解決申告',
  errors:'誤答 / 誤転送',extra:'余分 / 不足',callsHead:'API 回数',direct:'社内ルール・質問なし',local:'社内ルール・質問あり',
  simulated:'停止例のデータと分けて表示しています。解決申告はシナリオ上の設定です。余分 / 不足は想定した質問と異なる事例数です。p95 は利用者の入力待ちを除く起票から判定までの時間です。',
  live:'実 API 試験',offline:'社内判定のみ',
  definitions:'開始から30日以内の対話を集計します。平均は未回答の質問も含みます。自己解決率は対話後の自動返信数、申告者の解決率は結果の申告数を分母とし、再開分は解決から除きます。自動案内終了は自動返信・転送に至らなかった対話です。',
  separate:'全体と対話後の両方を承認範囲ごとに判定します。対話後の行は全体の内数です。',
  title:'運用品質',intro:'直近30日に限定運用で返信・転送したチケットを、承認範囲ごとに監視します。',
  demo:'運用例は合成事例です。使用量の欄には試験環境での模擬データを表示します。',refresh:'更新',
  normal:'全対象',shadow:'観測のみ',limited:'限定運用',paused:'停止',mode:'現在のモード',
  stopped:'限定運用を自動停止しました',history:'自動停止の履歴',cause:'確認した原因',save:'原因を記録',
  causes:{knowledge:'記事の不足・不整合',routing:'転送条件の不整合',policy:'対象範囲の設定',expected:'妥当な有人対応',unknown:'原因を特定できず'},
  next:'原因の記録後も自動対応は停止します。観測のみで停止後の一致事例を集め、改めて承認してください。',
  rollout:'AI と担当者の違いを開く',reviewed:'確認済み',saved:'原因を記録しました。自動対応は再開していません。',
  wrongSave:'誤転送を記録しました。',confirm:'誤転送と確認しましたか？ 記録は取り消せません。承認中の範囲なら限定運用全体を停止します。',
  stats:'承認範囲別の品質',scope:'処理と対象',activity:'実行数',pending:'未回答',unresolved:'未解決',reopened:'再オープン',
  rerouted:'再転送',wrong:'誤転送',answer:'返信',transfer:'転送',inactive:'承認終了',active:'承認中',request:'サービス依頼',incident:'障害・問い合わせ',
  rule:(n,p)=>`いずれかの指標で分母が${n}件以上かつ割合が${p}%以上になると、限定運用全体を停止して観測のみに戻します。誤転送は確認済みの1件で停止します。`,
  help:'集計方法と停止条件',detail:'未解決率の分母は解決確認に回答した件数、再オープン率は解決申告数、再転送率は自動転送数です。担当者によるグループ変更は1チケット1件です。再転送だけで誤転送とは判定しません。判定は新たな結果の記録時に行います。',
  usage:'外部 API の使用量',quota:'24時間の予約枠',model:'モデル',calls:'呼び出し',failed:'失敗',tokens:'入力 / 出力',cached:'キャッシュ入力',unknown:'使用量不明',cost:'参考額 (USD)',
  note:'Web での判定、回答案、記事案を含みます。予約枠は送信前の中止も含みます。参考額は使用量が分かる分だけを固定単価で換算しています。Go の契約枠や実際の請求額とは異なります。',
  cases:'未解決・再オープンと転送の確認',ticket:'チケット',result:'状況',action:'操作',flag:'誤転送を記録',previous:'前へ',nextPage:'次へ',
  none:'限定運用の実行記録はありません。',noUsage:'外部 API の呼び出し記録はありません。',noCases:'確認対象はありません。',
};
const en={
  normalReplies:'All-ticket replies',inspect:'Review replies',
  workload:n=>`Sources to check ${n.alerts} / To review ${n.pending} / In progress ${n.active}`,
  conversations:'Follow-up questions',subset:'After questions only',sessions:'Started',average:'Avg. questions',waiting:'In progress',desk:'Ended without action',
  self:'Self-resolution',responded:'Resolved among respondents',comparison:'Synthetic comparison',method:'Method',matched:'Matched',reported:'Reported resolved',
  errors:'Wrong reply / route',extra:'Extra / missing',callsHead:'API calls',direct:'Local (direct only)',local:'Local (with questions)',
  simulated:'Separate from the stop example. Outcomes are scripted. Extra / missing counts cases that deviated from the expected questions. The p95 excludes user think time.',
  live:'Live API trial',offline:'Local only',
  definitions:'Conversations started in the last 30 days. The average includes unanswered questions. Rates use automatic replies and reported outcomes respectively, excluding reopened cases from resolutions. Ended sessions had no automatic reply or transfer.',
  separate:'Each approval is checked both overall and after questions. The latter is a subset of the total.',
  title:'Operations quality',intro:'Monitor replies and transfers made under each limited approval in the last 30 days.',
  demo:'Synthetic demo with simulated API responses and token counts.',refresh:'Refresh',
  normal:'All tickets',shadow:'Observe only',limited:'Limited',paused:'Paused',mode:'Current mode',
  stopped:'Limited automation stopped automatically',history:'Automatic stops',cause:'Finding',save:'Record review',
  causes:{knowledge:'Article coverage or accuracy',routing:'Routing criteria',policy:'Scope settings',expected:'Appropriate human intervention',unknown:'Cause undetermined'},
  next:'Recording a finding keeps automation off. Collect a new match in Observe only and approve the scope again.',
  rollout:'Open AI vs staff differences',reviewed:'Reviewed',saved:'Review saved. Automatic actions remain off.',
  wrongSave:'Misroute recorded.',confirm:'Confirm a misroute? This cannot be undone. If the approval is current, all limited automation will stop.',
  stats:'Quality by approval',scope:'Action and target',activity:'Actions',pending:'Unanswered',unresolved:'Unresolved',reopened:'Reopened',
  rerouted:'Rerouted',wrong:'Misrouted',answer:'Reply',transfer:'Transfer',inactive:'Ended',active:'Approved',request:'Request',incident:'Incident',
  rule:(n,p)=>`A rate of ${p}% or more with at least ${n} observations, or a single confirmed misroute, stops all limited automation and restores Observe only.`,
  help:'Calculation and stop rules',detail:'The denominators are answered resolution checks, reported resolutions and automatic transfers, respectively. Manual team changes count once per ticket and do not imply a misroute. Evaluation runs when new results are recorded.',
  usage:'External API usage',quota:'24-hour reservations',model:'Model',calls:'Calls',failed:'Failed',tokens:'Input / output',cached:'Cached input',unknown:'Unknown usage',cost:'Est. USD',
  note:'Includes web decisions, draft replies and article drafts. Reservations include cancellations before dispatch. Estimated costs use fixed rates for known usage only. They do not reflect actual charges or Go plan usage.',
  cases:'Unresolved, reopened and transferred tickets',ticket:'Ticket',result:'Status',action:'Action',flag:'Confirm misroute',previous:'Previous',nextPage:'Next',
  none:'No actions recorded in limited mode.',noUsage:'No external calls recorded.',noCases:'No tickets to review.',
};
const copy=()=>getLanguage()==='en'?en:ja;
const link=r=>`<a href="#tickets?id=${encodeURIComponent(r.id)}">${e(number(r.number,r.kind))}</a>`;
const target=r=>`<span data-no-i18n>${e(r.label)}${r.revision?' v'+e(r.revision):''}</span>`;
const version=n=>`<input type="hidden" name="version" value="${e(n)}">`;
const frac=(n,d)=>d?`<span><strong>${Number((100*n/d).toFixed(1))}%</strong> <small class="muted">${n}/${d}</small></span>`:'—';

function stops(c,d) {
  const pending=d.stops.find(s=>!s.cause);
  const reason=s=>`${s.dialogue?c.subset+'　':''}${c[s.reason]} ${s.affected}/${s.denominator}　${target(s)}　${link(s)}　${time(s.stoppedAt)}`;
  const history=d.stops.filter(s=>s.cause);
  return (pending?`<section class="card padded monitor-stop">
    <h2>${c.stopped}</h2><p>${reason(pending)}</p>
    <form class="filters assist-monitor">${version(pending.version)}
      <label>${c.cause}<select name="cause" required><option value="">—</option>
        ${Object.entries(c.causes).map(([key,name])=>`<option value="${key}">${name}</option>`).join('')}</select></label>
      <button class="button secondary" type="submit">${c.save}</button>${errorSlot}
    </form><p class="muted">${c.next}</p></section>`:'')+
    (history.length?`<details class="assist-method" ${d.needsApproval?'open':''}><summary>${c.history}</summary>
      ${history.map(s=>`<p>${reason(s)}　${c.reviewed}　${c.causes[s.cause]}</p>`).join('')}</details>`:'')+
    (d.needsApproval && !pending?`<p class="improvement-note">${c.next} <a href="#assist?view=improvement">${c.rollout}</a></p>`:'');
}

function quality(c,d) {
  const subsets=new Map(d.byDialogue.map(r=>[r.grant_key,{...r,subset:true}]));
  const rows=d.stats.flatMap(r=>subsets.has(r.grant_key)?[r,subsets.get(r.grant_key)]:[r]).map(r=>{
    const reply=r.action==='answer';
    const label=r.subset?`<span class="muted">↳ ${c.subset}<small>${c[r.action]}　${target(r)}</small></span>`:`<span>${c[r.action]}　${target(r)}
      <small class="muted">${e(t(categories[r.category]))} / ${c[r.kind]} / ${r.active?c.active:c.inactive}</small></span>`;
    return [label,r.total,reply?r.total-r.responded:'—',frac(r.unresolved,r.responded),
      frac(r.reopened,r.resolved),reply?'—':frac(r.rerouted,r.total),reply?'—':r.wrong];
  });
  return (rows.length?table(c.stats,'',[c.scope,c.activity,c.pending,c.unresolved,c.reopened,c.rerouted,c.wrong],rows,
    'shadow-cases monitor-stats'):empty(c.none))+
    `<div class="improvement-note"><p>${c.rule(d.minimum,d.percent)} ${c.separate}</p>
      <details class="assist-method"><summary>${c.help}</summary><p>${c.detail}</p></details></div>`;
}

function dialogue(c,r) {
  if (!r.started) return '';
  const avg=Number((r.questions/r.started).toFixed(2));
  return table(c.conversations,'',[c.sessions,c.average,c.waiting,c.desk,c.transfer,c.self,c.responded],
    [[r.started,avg,r.waiting,r.desk,r.transferred,frac(r.resolved,r.answered),frac(r.resolved,r.responded)]],
    'shadow-cases monitor-dialogue')+`<p class="muted improvement-note">${c.definitions}</p>`;
}

function comparison(c,data) {
  if (!data) return '';
  const rows=data.rows.map(r=>[e(r.name==='local'||r.name==='direct'?c[r.name]:r.name),
    frac(r.correct,r.total),r.resolvedOverall,`${r.wrongAnswers} / ${r.wrongTransfers}`,
    r.name==='direct'?'—':`${r.unnecessary} / ${r.missing}`,r.calls,r.p95]);
  return table(c.comparison,`${data.live?c.live:c.offline}　${time(data.at)}`,
    [c.method,c.matched,c.reported,c.errors,c.extra,c.callsHead,'p95 (ms)'],rows,'shadow-cases monitor-comparison')+
    `<p class="muted improvement-note">${c.simulated}</p>`;
}

function usage(c,d) {
  const rows=d.usage.map(r=>[`<span>${r.provider==='openai'?'OpenAI':'OpenCode Go'}<small class="muted">${e(r.model)}</small></span>`,
    r.calls,r.failed,r.input==null?'—':`${r.input} / ${r.output}`,r.cached??'—',r.unknown,r.usd==null?'—':r.usd.toFixed(6)]);
  const quota=`${c.quota}　${d.reserved} / 20`;
  return (rows.length?table(c.usage,quota,[c.model,c.calls,c.failed,c.tokens,c.cached,c.unknown,c.cost],rows,'shadow-cases monitor-usage')
    :`<section class="card padded"><h2>${c.usage}</h2><p>${quota}</p><p class="muted">${c.noUsage}</p></section>`)+
    `<p class="muted improvement-note">${c.note}</p>`;
}

function cases(c,d) {
  const rows=d.entries.map(r=>{
    const flag=r.action==='transfer'&&!r.wrong?`<form class="assist-monitor">${version(d.version)}
      <input type="hidden" name="ticketId" value="${e(r.id)}">
      <button class="button secondary" type="submit" aria-label="${c.flag} ${e(number(r.number,r.kind))}">${c.flag}</button>${errorSlot}</form>`:'—';
    const status=r.wrong?c.wrong:r.rerouted?c.rerouted:r.reopened?c.reopened:r.outcome==='unresolved'?c.unresolved:c.transfer;
    return [`${link(r)}<small class="muted">${time(r.actedAt)}</small>`,target(r),status+(r.dialogue?`<small>${c.subset}</small>`:''),flag];
  });
  const page=(n,label)=>`<a href="#assist?view=monitor&amp;page=${n}">${label}</a>`;
  const pager=d.page>1||d.more?`<div class="form-actions">${d.page>1?page(d.page-1,c.previous):''} ${d.page} ${d.more?page(d.page+1,c.nextPage):''}</div>`:'';
  return (rows.length?table(c.cases,'',[c.ticket,c.scope,c.result,c.action],rows,'shadow-cases monitor-cases'):empty(c.noCases))+pager;
}

export function review(form,values) {
  const c=copy();
  const wrong=!!values.ticketId;
  if (!form.isConnected || (wrong&&!confirm(c.confirm))) return;
  return submit(form,wrong?'assist/wrong-route':'assist/review-stop','PUT',{...values,version:Number(values.version)},
    ()=>update(wrong?c.wrongSave:c.saved));
}

export async function render(tabs) {
  const {signal,params}=state;
  const page=/^[1-9][0-9]{0,5}$/.test(params.get('page'))?params.get('page'):1;
  const d=await api('reports/monitor?page='+page,{signal});
  if (signal.aborted) return null;
  const c=copy();
  return header(c.title,c.intro,`<button class="button secondary" data-action="shadow-refresh">${c.refresh}</button>`)+tabs+
    `<p class="improvement-note">${c.mode}　<a href="#assist?view=shadow">${c[d.mode]}</a>　${d.demo?c.demo:''}</p>`+
    stops(c,d)+`<section class="card padded assist-row normal-review">
      <div><h2>${c.normalReplies}</h2><p class="muted">${c.workload(d.normal)}</p></div>
      <a class="button secondary" href="#assist?view=monitor&scope=normal">${c.inspect}</a></section>`+
    dialogue(c,d.dialogue)+quality(c,d)+comparison(c,d.comparison)+usage(c,d)+cases(c,d);
}
