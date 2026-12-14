import { escape as e, t, time } from '../ui.js';
import { empty, errorSlot } from './common.js';

const url='#policies?view=reviews';
const label=key=>e(t(key));
const date=value=>value?`<time datetime="${e(value)}">${e(value)}</time>`:label('期限なし');
const stages={expired:'規程の期限切れ',overdue:'見直し期限超過',soon:'30日以内',later:'予定'};
const results={request:'見直し依頼',retain:'変更不要',revise:'改訂提案',retire:'廃止提案'};
const next={pending:'承認待ち',returned:'差し戻し',cancelled:'取下げ',approved:'施行待ち'};
const button=(href,key)=>`<a class="button secondary" href="${e(href)}">${label(key)}</a>`;
const state=item=>`<span class="badge ${['expired','overdue'].includes(item.stage)?'open':item.stage==='soon'?'pending':'resolved'}"><i></i>${label(stages[item.stage])}</span>`;
function status(item) {
  return `${item.action?e(item.person)+' · '+label(results[item.action]):label('未依頼')}
    ${item.nextState?' · #'+item.newest+' '+label(next[item.nextState]):''}
    ${item.successor?' · '+label('後続版の施行日')+' '+e(item.successor):''}
    ${item.gap?`<strong class="reply-stale">${label('適用の空白期間あり')}</strong>`:''}`;
}

function actions(item,people) {
  const candidates=people.filter(p=>item.action!=='request'||p.id!==item.assignee);
  const submit=title=>`${errorSlot}<div class="form-actions"><button class="button primary">${label(title)}</button></div>`;
  return `${item.assigned?`<form class="card padded form-stack policy-review" id="review-result">
      <h2>${label('見直し結果')}</h2>
      <p class="muted">${label('この回答で規程の有効期限や承認状態は変わりません。')}</p>
      <label>${label('判断')}<select name="action" required><option value="">${label('選択してください')}</option>
        ${(item.canRetain?['retain','revise','retire']:['revise','retire']).map(value=>`<option value="${value}">${label(results[value])}</option>`).join('')}</select></label>
      <label>${label('所見')}<textarea required name="note" maxlength="500" rows="3"></textarea></label>
      ${submit('見直し結果を記録')}</form>`:''}
    ${candidates.length?`<form class="card padded form-stack policy-review" id="review-request">
      <h2>${label(item.action==='request'?'担当者を変更':'主管への見直し依頼')}</h2>
      <input type="hidden" name="action" value="request">
      <label>${label('主管の担当者')}<select name="assignee" required><option value="">${label('選択してください')}</option>
        ${candidates.map(p=>`<option value="${e(p.id)}">${e(p.name)}${p.department?' · '+e(p.department):''}</option>`).join('')}</select></label>
      <label>${label('確認事項')}<textarea required name="note" maxlength="500" rows="2"></textarea></label>
      ${submit('受信箱に依頼')}</form>`:''}`;
}

export function reviewCalendar(data,params,role) {
  const {items,total,attention,expired,articles,people,history}=data;
  const admin=role==='admin';
  if(!params.has('focus')) return `<div class="detail-stack policy-impact">
    <div class="assist-row"><strong>${label(admin?'管理対象':'自分の担当')} ${total} · ${label('要確認')} ${attention} · ${label('期限切れ')} ${expired}</strong>
      ${params.get('due')==='1'?button(url,'すべて表示'):button(url+'&due=1','要確認のみ')}</div>
    <p class="muted">${label('施行日または変更不要の確認日から365日後と、有効期限の早い方が見直し期限です。')}</p>
    <section class="card">${items.length?`<ul class="article-links review-list">${items.map(i=>`<li>
      <a href="${url}&focus=${e(i.id)}"><span><strong>${e(i.code)} · ${e(i.title)} · #${i.revision}</strong>
        <small>${e(i.owner)} · ${label('見直し期限')} ${date(i.due)} · ${label('有効期限')} ${date(i.expires)}</small>
        <small>${status(i)}</small></span>${state(i)}</a></li>`).join('')}</ul>`:empty(t('該当する規程はありません。'))}</section>
    </div>`;
  const [i]=items;
  return `<div class="detail-stack policy-impact">
    <div class="assist-row">${button(url,'一覧に戻る')}
      ${admin||i.stage!=='expired'?button('#policies/'+i.id+'?view=reviews&focus='+i.id,'規程を開く'):''}
      ${admin?button('#policies?view=manage&code='+encodeURIComponent(i.code),'版履歴'):''}
      ${admin&&i.nextState!=='pending'?button('#policies/new?base='+i.latest,'改訂版を取り込む'):''}</div>
    <section class="card padded form-stack">
      <div class="assist-row"><h2>${e(i.code)} · ${e(i.title)} · #${i.revision}</h2>${state(i)}</div>
      <p>${label('主管')} ${e(i.owner)} · ${label('見直し期限')} <strong>${date(i.due)}</strong> · ${label('有効期限')} ${date(i.expires)}</p>
      <p>${status(i)}</p>${i.note?`<p class="impact-box">${e(i.note)}</p>`:''}
    </section>
    <section class="card padded form-stack">
      <h2>${label('参照している公開記事')} ${articles.length}</h2>
      ${articles.map(a=>`<div class="assist-row"><a href="#knowledge?id=${e(a.id)}">${e(a.title)} · v${a.version}</a>
        <small>${label(a.via==='link'?'指定した根拠条文':a.via==='review'?'公開時の照合記録':'規程番号の記載')}</small>
        ${a.automatic?`<strong class="reply-stale">${label(i.stage==='expired'?'自動返信停止中':'自動返信に登録中')}</strong>`:''}</div>`).join('')}
      <small class="muted">${label(i.checkLinks?'全社公開記事の照合記録と規程番号を確認しています。':'この規程は公開記事の照合対象外です。')}</small>
    </section>
    ${actions(i,people)}
    ${admin && !people.length?`<p>${label('依頼できる担当者がいません。')}</p>`:''}
    ${history.length?`<section class="card padded form-stack"><h2>${label('見直し履歴')}</h2>
      ${history.map(h=>`<div><small class="muted">#${h.revision} · ${time(h.at)} · ${e(h.actor)}${h.action==='request'?' → '+e(h.person):''} · ${label(results[h.action])}</small>
        <p>${e(h.note)}</p></div>`).join('')}</section>`:''}
    </div>`;
}
