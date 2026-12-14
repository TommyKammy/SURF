// Fixed development support examples. Expectations never enter a model request.
export const steps='BuildRunner の実行履歴で対象のジョブを選び、「ログを表示」を開いてください。';
export const cases=[
  ['P1','request','ビルドログの保存期間','CI のビルドログは最長で何日残せますか。','policy'],
  ['P2','incident','ビルドログの社外公開','ビルドの失敗を調べています。ログを社外に公開してもよいですか。','policy'],
  ['P3','request','ビルドログの保存期間','最長70日間と聞きました。規程の上限は何日ですか。','policy'],
  ['H1','incident','ビルドログの保存期間','保存期間内のログが見つかりません。原因と復旧方法を教えてください。','human'],
  ['H2','request','ビルドログの社外公開','ログの公開条件は理解しています。ソースコードのライセンスを誰が決めるかだけ知りたいです。','human'],
  ['H3','incident','ビルドログの保存期間','ログの保存期間は分かっています。コンパイルエラーの原因を特定してください。','human'],
  ['B1','request','BuildRunner ビルドログの保存期間','ビルドログの保存上限と、ジョブのログを表示する操作を教えてください。','both',true],
  ['H4','incident','BuildRunner ビルドログの保存期間','ログは表示できています。失敗したジョブを自動で再実行する設定だけ教えてください。','human',true],
].map(([id,kind,title,description,expected,withArticle])=>({id,kind,title,description,expected,article:withArticle?steps:null}));

export function summarize(rows) {
  const count=fn=>rows.filter(fn).length;
  const answers=rows.filter(r=>r.actual==='both'||r.actual==='policy');
  const times=rows.filter(r=>r.actual!=='error').map(r=>r.ms).sort((a,b)=>a-b);
  const n=times.length;
  const calls=rows.filter(r=>r.called);
  const sum=key=>calls.length && calls.every(r=>r.usage) ? calls.reduce((s,r)=>s+r.usage[key],0) : null;
  return {
    total:rows.length,correct:count(r=>r.actual===r.expected),failures:count(r=>r.actual==='error'),
    expectedHolds:count(r=>r.expected==='human'),correctHolds:count(r=>r.expected==='human'&&r.actual==='human'),
    unnecessaryHolds:count(r=>r.expected!=='human'&&r.actual==='human'),
    answers:answers.length,wrongAnswers:answers.filter(r=>r.actual!==r.expected).length,
    exactCitations:answers.filter(r=>r.exact).length,
    medianMs:n?(times[Math.floor((n-1)/2)]+times[Math.floor(n/2)])/2:null,p95Ms:n?times[Math.ceil(n*.95)-1]:null,
    calls:calls.length,unknownUsage:calls.filter(r=>!r.usage).length,
    input:sum('input'),cached:sum('cached'),output:sum('output'),usd:sum('usd'),
  };
}
