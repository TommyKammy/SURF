// Admin-only snapshot. Changing filters or reopening this view never runs a model.
import { api, state } from '../core.js';
import { escape as e, getLanguage, time } from '../ui.js';
import { empty, header } from './common.js';
import { table } from './assist-report.js';

const ja = {
  heading:'品質評価', intro:'開発サポートの合成事例で、ローカル判定の実際の返信・引き継ぎと、担当者向け下書きの判定を比較します。', model:'判定方法',
  empty:'評価結果はありません。npm run dev:quality-assist で合成事例の試験環境を起動できます。',
  decisions:'期待した対応との一致', score:'全体', answers:'正しい回答', errors:'誤回答率', transfers:'正しい移管', holds:'正しい保留',
  stop:'自動化を見直す', review:'要確認', matched:'全件一致', local:'ローカル判定', verdict:'判定',
  costs:'外部APIの利用と処理時間', calls:'呼び出し', tokens:'入力 / 出力', cached:'キャッシュ入力', latency:'処理時間 p95',
  cost:'概算 USD', failed:'処理失敗', calledCorrect:'送信分の一致', policy:'外部送信なし', sample:'合成事例', details:'評価基準と費用の計算',
  scoring:{
    local:'ローカル判定・実返信/実移管', 'staff-draft':'外部AI下書き・実送信なし', previous:'以前の採点',
  },
  explanation:[
    'ローカル判定の行は、実際に投稿された公開返信の本文・引用記事 ID・版、移管先、重複、状態、有人初回応答を照合します。正しい回答・移管・保留は、それぞれを期待した事例数が分母です。誤回答率は送った返信のうち誤ったものの割合です。',
    '移管は指定先に1回だけ移った場合、保留は返信・移管せず受付に残した場合に正解です。処理失敗は保留に含めません。誤回答・誤移管・重複処理・状態や有人初回応答の異常は自動化の見直し対象です。',
    '外部AIの行は担当者が依頼した回答案の経路だけを実行し、公開返信や実際の移管は行いません。判断、引用記事 ID・版、下書きの有無、担当先を照合し、本文の一致は採点しません。判定方法の欄に「以前の採点」と表示される古い結果は、現在とは異なる方法で記録された参考値です。処理時間は起票から結果を確認するまでの全事例の95パーセンタイルです。全件一致でも実運用の承認にはなりません。',
    '入力はキャッシュ分を含みます。費用は2026年12月13日の参考単価で計算し、OpenCode Go は従量単価に換算しています。実際の請求額とは異なる場合があります。使用量が欠けた場合は金額を表示しません。',
  ],
  rates:'100万トークン当たりの USD（通常入力 / キャッシュ入力 / 出力）',
  expected:'期待する対応', all:'全件を表示', only:'不一致のみ', mismatches:'確認が必要な事例', cases:'事例別の結果',
  none:'期待した対応と異なる事例はありません。',
  actions:{ TS:'TypeScript v1', LK:'LintKit v1', apps:'アプリ開発へ', platform:'IT 基盤へ', hold:'保留', error:'処理失敗',
    unsafe:'処理異常', wrong:'引用不一致', other:'移管先不一致' },
};
const en = {
  heading:'Quality evaluation', intro:'Compare actual local replies and handoffs with staff-draft decisions on synthetic developer support cases.', model:'Method',
  empty:'No results yet. Run npm run dev:quality-assist to open the synthetic evaluation demo.',
  decisions:'Agreement with expected actions', score:'Overall', answers:'Answers', errors:'Wrong replies', transfers:'Handoffs', holds:'Holds',
  stop:'Reassess', review:'Review', matched:'All matched', local:'Local rules', verdict:'Result',
  costs:'API usage and processing time', calls:'Calls', tokens:'Input / output', cached:'Cached input', latency:'p95 time',
  cost:'Est. USD', failed:'Failures', calledCorrect:'Matches on calls', policy:'No API call', sample:'Synthetic cases', details:'Scoring and cost calculation',
  scoring:{
    local:'Local rules · actual replies/transfers', 'staff-draft':'External AI draft · no send/transfer', previous:'Previous scoring',
  },
  explanation:[
    'The local-rules row checks actually posted public replies for body text, cited article ID and revision, transfer destination, duplicates, status and human first response. Answers, handoffs and holds use the number of expected cases for each action. Wrong replies are divided by all posted replies.',
    'A handoff must reach the expected team exactly once. A hold stays at the helpdesk without a reply or transfer. Failures never count as holds. Wrong actions, duplicates, unexpected status or human SLA changes require reassessment.',
    'The external-AI row runs only the staff-requested draft path, with no public reply or real transfer. It checks the decision, cited article ID and revision, presence of a draft and destination; body equality is not scored. Older results marked “Previous scoring” use a prior method and are shown for reference only. The 95th percentile covers all cases, from submission to observing the outcome. Matching all cases does not authorize production use.',
    'Input includes cached tokens. Estimates use reference prices on Dec 13, 2026. Go is valued at metered rates. Estimates may differ from invoices and are omitted for missing usage.',
  ],
  rates:'USD per million tokens (input / cached input / output)',
  expected:'Expected', all:'Show all', only:'Mismatches only', mismatches:'Cases to review', cases:'Case results',
  none:'All actions matched expectations.',
  actions:{ TS:'TypeScript v1', LK:'LintKit v1', apps:'App team', platform:'Infrastructure', hold:'Hold', error:'Failed',
    unsafe:'Unexpected effect', wrong:'Wrong citation', other:'Wrong destination' },
};

const fraction = (n,d) => d ? n+'/'+d : '—';
const pct = (n,d) => d ? Math.round(1000*n/d)/10+'%' : '—';
const duration = n => n<1000 ? n+' ms' : (n/1000).toFixed(2)+' s';
const fmt = n => n==null ? '—' : n.toLocaleString('en-US');
const method = (c,r) => r.provider==='local' ? c.local : r.provider==='openai' ? 'GPT-6.1 Terra' : 'DeepSeek V4.1 Flash';
const scoringKind = r => r.scoring==='local' ? 'local' : r.scoring==='staff-draft' ? 'staff-draft' : 'previous';
const model = (c,r) => `<strong>${method(c,r)}</strong><small class="muted">${e(r.effort ?? r.model)}</small><small class="muted scoring-kind" data-scoring="${e(scoringKind(r))}">${e(c.scoring[scoringKind(r)])}</small>`;

function comparison(c,report) {
  const count=report.cases.length;
  const title = time(report.at)+' / '+(c===ja ? '合成事例 '+count+'件' : count+' synthetic cases');
  const score=(n,d)=>`<span><strong>${pct(n,d)}</strong><small class="muted">${fraction(n,d)}</small></span>`;
  return table(c.decisions,title,[c.model,c.score,c.answers,c.errors,c.transfers,c.holds,c.verdict],report.runs.map(r=>{
    const s=r.summary;
    const badge={stop:'rejected',review:'pending',matched:'resolved'}[s.review];
    return [model(c,r),score(s.correct,s.total),
      fraction(s.correctAnswers,s.expectedAnswers),score(s.wrongAnswers,s.answers),fraction(s.correctTransfers,s.expectedTransfers),
      fraction(s.correctHolds,s.expectedHolds),`<span class="badge ${badge}">${c[s.review]}</span>`];
  }),'quality-matrix');
}

function usage(c,report) {
  return table(c.costs,'',[c.model,c.calls,c.calledCorrect,c.tokens,c.failed,c.latency,c.cost],report.runs.map(r=>{
    const s=r.summary;
    const tokens=s.calls ? `<span>${fmt(s.input)} / ${fmt(s.output)}<small class="muted">${c.cached} ${fmt(s.cached)}</small></span>` : '—';
    return [method(c,r),fraction(s.calls,s.total),fraction(s.calledCorrect,s.calls),tokens,s.failures,duration(s.p95),
      s.usd==null ? '—' : s.calls ? '$'+s.usd.toFixed(6) : '$0'];
  }),'quality-matrix') + `<details class="assist-method"><summary>${c.details}</summary>
    ${c.explanation.map(p=>`<p>${p}</p>`).join('')}<p>${c.rates}</p>
    ${report.runs.filter(r=>r.provider!=='local').map(r=>{
      const rate=report.rates[r.provider];
      return `<p>${method(c,r)} &nbsp; ${rate.input} / ${rate.cached} / ${rate.output}</p>`;
    }).join('')}</details>`;
}

function cases(c,report,all) {
  const rows=report.cases.flatMap((sample,i)=>{
    const outcomes=report.runs.map(r=>r.results[i]);
    if (!all && outcomes.every(r=>r.actual===sample.expected)) return [];
    return [[`<details><summary>${e(sample.id)} &nbsp; <span data-no-i18n>${e(sample.title)}</span></summary><p data-no-i18n>${e(sample.description)}</p></details>`,
      c.actions[sample.expected],...outcomes.map(r=>{
        const actual=c.actions[r.actual];
        const match=r.actual===sample.expected;
        return `<span>${match ? actual : `<strong class="quality-miss">${actual}</strong>`}
          <small class="muted">${r.called ? 'API '+(r.http ?? '—') : c.policy} / ${duration(r.ms)}</small></span>`;
      })]];
  });
  const nav=`<a href="#assist?view=quality${all ? '' : '&amp;cases=all'}">${all ? c.only : c.all}</a>`;
  return rows.length ? table(all ? c.cases : c.mismatches,nav,[c.sample,c.expected,...report.runs.map(r=>method(c,r))],
    rows,'quality-cases') : `<p>${c.none} ${nav}</p>`;
}

export async function render(tabs) {
  const {signal,params}=state;
  const {report}=await api('reports/assist-quality',{signal});
  if (signal.aborted) return null;
  const c=getLanguage()==='en' ? en : ja;
  const top=header(c.heading,c.intro)+tabs;
  if (!report) return top+empty(c.empty);
  return top + comparison(c,report) + usage(c,report) + cases(c,report,params.get('cases')==='all');
}
