import {escape as e,time} from './ui.js';
import {empty,errorSlot} from './views/common.js';

const status={
  waiting:'本人回答待ち',physical:'現物確認待ち',reported:'差異あり',confirmed:'本人確認済み',
  verified:'現物確認済み',stale:'台帳変更あり',unregistered:'台帳未登録',inactive:'無効な使用者',
  department:'所属不一致',assignment:'割当不整合',location:'場所未登録',applied:'反映済み',
  dismissed:'見送り',superseded:'新しい異動あり',pending:'確認待ち',matched:'一致',unknown:'未登録端末',
  serial:'シリアル不一致・重複',unmanaged:'管理対象外',holder:'使用者・状態不一致',
  os:'OS不一致',missing:'未検出',status:'台帳状態要確認',
};
const label=value=>e(status[value]??value);
const url=(section,page=0,filter='all')=>'#assets?view=inventory&section='+section+'&page='+page+'&filter='+filter;
const assetLink=(id,tag)=>id?`<a href="#assets?id=${e(encodeURIComponent(id))}">${e(tag)}</a>`:e(tag);
const hidden=(data)=>Object.entries(data).map(([key,value])=>`<input type="hidden" name="${key}" value="${e(value)}">`).join('');
function form(action,data,fields,button,style='secondary'){
  return `<form class="form-stack" data-review="${action}">${hidden(data)}${fields}${errorSlot}
    <div class="form-actions"><button class="button ${style}">${button}</button></div></form>`;
}
const note=`<label>現物の確認結果・対応内容<input name="note" required maxlength="400"></label>`;
function personal(item) {
  const data={asset:item.asset,campaign:item.campaign,revision:item.revision};
  return `<section class="card padded"><h2>${e(item.asset_tag)} · ${e(item.location)}</h2>
    <p>${e(item.title)} ${item.mail==='reminder'?' · 再確認のお願い（模擬メール）':item.mail?' · 確認依頼（模擬メール）':''}</p>
    ${form('check',{...data,mode:'confirm'},'','使用中で、場所も一致しています','primary')}
    <details><summary>機器が手元にない・場所が違う</summary>
      ${form('check',{...data,mode:'report'},'<label>相違点<input name="note" required maxlength="400"></label>','差異を報告')}</details>
    </section>`;
}
function inventory(data) {
  const c=data.campaign;
  const start=form('open',{},'<label>棚卸名<input name="title" maxlength="100" required></label>','棚卸を開始','primary');
  if(!c)return `<section class="card padded"><p>現在の廃止済み以外の端末を対象にします。</p>${start}</section>`;
  const total=data.totals.reduce((n,r)=>n+r.n,0);
  const issues=data.totals.reduce((n,r)=>n+r.issues,0);
  const done=data.totals.filter(r=>['verified','confirmed'].includes(r.state)).reduce((n,r)=>n+r.n,0);
  const record={campaign:c.id};
  return `<section class="card padded"><h2>${e(c.title)} · ${c.closed?'確定済み':'実施中'}</h2>
    <p>${time(c.opened)} 開始 · 確認済み ${done} / ${total}件</p>
    <div class="form-actions">${['all','waiting','physical','reported','stale','issues'].map(key=>{
      const count=key==='all'?total:key==='issues'?issues:data.totals.find(r=>r.state===key)?.n??0;
      return `<a class="button ${data.filter===key?'primary':'secondary'}" href="${url('inventory',0,key)}">${key==='all'?'すべて':key==='issues'?'台帳要確認':label(key)} ${count}</a>`;
    }).join('')}</div>
    <p><a download href="/api/v1/asset-review/export?campaign=${e(encodeURIComponent(c.id))}">棚卸CSVを全件出力</a></p>
    ${data.archive.length?`<details><summary>確定済みの棚卸（直近50回）</summary>
      ${data.archive.map(entry=>`<p><a download href="/api/v1/asset-review/export?campaign=${e(encodeURIComponent(entry.id))}">${e(entry.title)} · ${time(entry.closed)} CSV</a></p>`).join('')}</details>`:''}
    ${c.closed?`<details><summary>次の棚卸</summary>${start}</details>`:`<details><summary>実査結果を取り込む</summary>
      <p>出力したCSVの「実査結果」に「一致」または「差異」、「実査メモ」に根拠を入力してください。未記入行は変更しません。本人回答待ちの行は差異のみ登録できます。使用中の機器は、差異の是正後に本人の再確認が必要です。</p>
      <p>未登録機器の補完は別ファイルで、実査結果に「補完」、機器種別に pc / mobile / peripheral、製品名・型番、部署、場所、実査メモを入力してください。登録後は再確認が必要です。</p>
      ${form('import',record,'<label>UTF-8 CSV<input type="file" name="file" accept=".csv" required></label>','結果を登録')}</details>
      <p>使用中の機器は本人の回答が必要です。差異を是正したら、現在の台帳で再確認を依頼してください。</p>
      ${total===done && !issues?form('close',record,'','棚卸を確定','primary'):'<p class="muted">全件の確認と台帳の是正が終わると確定できます。</p>'}`}
    </section>${data.items.map(row=>{
      const values={...record,asset:row.asset,revision:row.revision,version:row.version};
      return `<section class="card padded"><h3>${assetLink(row.asset,row.asset_tag)} · ${label(row.state)}</h3>
        <p>${e(row.holder||'未割当')} · ${e(row.location||'場所未登録')}${row.issue?' · '+label(row.issue):''}
        ${row.sent?' · 通知 '+time(row.sent):''}</p>
        ${row.note?`<p>${e(row.note)}</p>`:''}
        ${!c.closed && ['stale','reported'].includes(row.state)?form('check',{...values,mode:'refresh'},note,'現在の台帳で再確認を依頼'):''}
        ${!c.closed && !row.requires_holder && !row.issue && ['physical','reported'].includes(row.state)?form('check',{...values,mode:'verify'},note,'現物を照合して確定'):''}</section>`;
    }).join('')}`;
}
function transfers(data) {
  const fields=`<div class="form-grid"><label>資産ID<input name="tag" required maxlength="40"></label>
    <label>異動後の使用者ID<input name="holder" required maxlength="80"></label>
    <label>異動後の場所<input name="location" required maxlength="200"></label>
    <label>異動後の管理グループID<input name="group" required maxlength="80"></label></div>
    <small>部署は登録済みの使用者から取得します。候補を確認するまで台帳は変わりません。</small>`;
  const header=data.section==='moves'?`<section class="card padded"><details><summary>異動候補を登録</summary>
    ${form('propose',{},fields,'確認待ちに登録')}</details></section>`:'';
  return header+(data.items.length?data.items.map(m=>{
    const b=JSON.parse(m.before_values),p=JSON.parse(m.proposed);
    return `<section class="card padded"><h3>${assetLink(m.asset,b.tag)} · ${label(m.state)}</h3>
      <p>${m.source==='manual'?'手動登録':'人事情報の変更'} · ${time(m.created)}</p>
      <dl class="props">${[['holder','使用者'],['department','部署'],['location','場所'],['group','管理先']].map(([key,name])=>
        `<dt>${name}</dt><dd>${e(b[key]||'未設定')} → ${e(p[key]||'未確定')}</dd>`).join('')}</dl>
      ${m.state==='pending'?form('decide',{id:m.id},`<label>判断<select name="mode">
        ${p.active && p.department && p.location?'<option value="apply">台帳に反映</option>':''}
        <option value="dismiss">反映を見送る</option></select></label>
        <label>確認した根拠<input name="reason" required maxlength="400"></label>`,'判断を記録'):m.reason?`<p class="body-text">${e(m.reason)}</p>`:''}</section>`;
  }).join(''):empty('該当する異動はありません。'));
}
function devices(data){
  if(!data.intune)return empty('Intuneの模擬収集はカタログデモで利用できます。');
  return `<section class="card padded"><h2>Intune 照合（模擬）</h2>
    <p>毎日最初の配送処理で収集します。未検出でも台帳は変更しません。</p>
    ${data.latest?`<p>最終収集 ${time(data.latest.collected)}</p>`:''}
    <p>${data.results.map(r=>label(r.state)+' '+r.n+'件').join(' · ')}</p>
    ${form('collect',{},'','今すぐ収集')}</section>
    ${data.items.map(r=>`<section class="card padded"><h3>${assetLink(r.asset,r.tag)} · ${label(r.state)}</h3>
      <p>${e(r.serial||'—')} · ${e(r.device||'—')} · ${e(r.holder||'—')} · ${e(r.os||'—')}</p></section>`).join('')}`;
}

export function reviewPage(data,section,admin) {
  const tabs=admin?[['inventory','棚卸'],['moves','異動確認'],['history','異動履歴'],['intune','端末照合'],['mine','自分の回答']]:[];
  const page=data.page??0;
  return `<div class="page-heading"><div><h1>${admin?'棚卸・異動・端末照合':'自分の棚卸'}</h1></div>
    <a href="#assets">資産一覧に戻る</a></div><div class="form-actions">${tabs.map(([id,name])=>
    `<a class="button ${id===section?'primary':'secondary'}" href="${url(id)}">${name}${id==='moves'&&data.pending?' '+data.pending:''}</a>`).join('')}</div>
    <div class="form-stack" data-review-page>${section==='mine'?(data.items.map(personal).join('')||empty('回答待ちの機器はありません。')):
      section==='inventory'?inventory(data):section==='intune'?devices(data):transfers(data)}
    <div class="form-actions">${page?`<a href="${url(section,page-1,data.filter)}">前へ</a>`:''}
      ${data.more?`<a href="${url(section,page+1,data.filter)}">次へ</a>`:''}</div></div>`;
}
