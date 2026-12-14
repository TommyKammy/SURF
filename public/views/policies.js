import { badge as ticketBadge, locale, number, escape as e, icon, options, t, time } from '../ui.js';
import { empty, errorSlot, header } from './common.js';

const label = key => e(t(key));
const states = {pending:'承認待ち',current:'現行',scheduled:'施行待ち',superseded:'旧版',expired:'期限切れ',
  withdrawn:'廃止',returned:'差し戻し',cancelled:'取下げ'};
const audiences = {staff:'担当者のみ',company:'全社',department:'指定部署',group:'指定チーム'};
const classifications = {internal:'社内限り',confidential:'機密'};
const permissions = {ai:'AI参照',external:'外部送信',reply:'自動返信'};
const badge = value => `<span class="badge ${value==='current'?'resolved':value==='pending'?'pending':'open'}"><i></i>${label(states[value])}</span>`;
const link = (href,key) => `<a class="button secondary" href="${e(href)}">${label(key)}</a>`;
const scope = item => label(audiences[item.audience])+(item.scope ? ' · '+e(item.scope) : '');
const version = item => `${e(item.code)} / ${label('版名')} ${e(item.edition)} / #${e(item.revision)}`;

export function catalogue(data,params,role,calendar) {
  const {items,more,engine,total,skipped}=data;
  const tabs = [['current','現行版'],['search','条文検索']];
  if (role!=='requester') tabs.push(['reviews','期限と見直し'],['impact','記事への影響'],['corrections','過去のAI回答'],['review','自分の承認待ち']);
  if (role==='admin') tabs.push(['manage','版管理']);
  const page = Number(params.get('page') ?? 1);
  const view = params.get('view') ?? 'current';
  const href = n => { const q=new URLSearchParams(params); q.set('page',n); return '#policies?'+q; };
  const action = role==='admin' ? `<a href="#policies/new" class="button primary">${icon('plus')}${label('規程を取り込む')}</a>` : '';
  return `${header('社内規程','施行日と有効期限は日本時間です。',action)}
    <nav class="tabs"><a href="#knowledge">${label('ナレッジ')}</a>${tabs.map(([key,name]) =>
      `<a href="#policies?view=${key}" ${view===key?'aria-current="page"':''}>${label(name)}</a>`).join('')}</nav>
    ${params.has('code')?`<div class="tools"><strong>${e(params.get('code'))}</strong>${link('#policies?view=manage','すべての規程')}</div>`:''}
    ${view==='links'?`<div class="detail-stack policy-impact">
      <div class="assist-row"><strong>${label('根拠の再確認')}</strong>${link('#policies?view=impact','記事への影響')}</div>
      <p class="muted">${label('記事の下書きで根拠を更新してください。')}</p>
      <section class="card">${items.length?`<ul class="article-links review-list">${items.map(i=>`<li><a href="#knowledge?id=${encodeURIComponent(i.id)}">
        <span><strong>${e(i.title)} · v${i.version}</strong><small>${e(i.codes)}</small></span></a></li>`).join('')}</ul>`:empty(t('再確認が必要な記事はありません。'))}</section>
    </div>`:view==='reviews'?calendar:view==='corrections'?corrections(items,total,skipped,params.get('history')==='1'):view==='impact'?impactReport(items,total,skipped,data.stale):view==='search'?searchResults(items,params,engine):`<section class="card">${items.length ? `<ul class="article-links">${items.map(item => `<li>
      <a href="#policies/${e(item.id)}?${e(params.toString())}"><span class="book-icon">${icon('book')}</span>
      <span><strong>${e(item.title)}</strong><small>${version(item)} · ${e(item.effective)} · ${scope(item)}</small></span>
      ${badge(item.status)}</a></li>`).join('')}</ul>` : empty(t('該当する規程はありません。'))}</section>`}
    <div class="form-actions">${page>1?link(href(page-1),'前へ'):''}${more?link(href(page+1),'次へ'):''}</div>`;
}

function picker(key,name,items,selected) {
  return `<label>${label(key)}<select name="${name}" required>${options(Object.fromEntries(items.map(i=>[i.id,i.name])),selected,t('選択してください'))}</select></label>`;
}

export function editor({reviewers,departments,groups},base) {
  const input = (key,name,max) => `<label>${label(key)}<input required maxlength="${max}" name="${name}"
    value="${e(base?.[name])}" ${base && name==='code'?'readonly':''}></label>`;
  const today = new Date(Date.now()+9*3600_000).toISOString().slice(0,10);
  return `${header(base?'改訂版を取り込む':'規程を取り込む','登録後は指定した担当者が原本と本文を照合します。',link('#policies?view=manage','版管理'))}
  <form id="policy-import" class="card padded form-stack policy-sheet" data-base="${e(base?.id)}">
    <div class="form-grid">${input('規程番号','code',48)}${input('版名','edition',40)}
      ${input('規程名','title',160)}${input('主管','owner',100)}
      <label>${label('施行日')}<input type="date" name="effective" required value="${today}"></label>
      <label>${label('有効期限（当日を含む・任意）')}<input type="date" name="expires"></label>
    </div>
    <fieldset><legend>${label('原本と本文')}</legend>
      <label>${label('原本（4 MiB以内）')}<input type="file" name="original" accept=".txt,.md,.pdf,.docx" required></label>
      <p class="muted">${label('PDFはブラウザ内で読み取り、画像ページにはOCRを使います。DOCXには本文ファイルを添付してください。TXT・MarkdownはUTF-8で保存してください。')}</p>
      <div class="policy-extract" hidden>
        <div class="tools">
          <strong role="status"></strong>
          <button type="button" class="button secondary" name="stopPdf">${label('抽出を中止')}</button>
        </div>
        <progress aria-label="${label('PDFの抽出状況')}"></progress>
        <p class="muted" data-pdf-note hidden></p>
      </div>
      <label hidden><span data-transcript-label>${label('抽出本文（UTF-8）')}</span><input type="file" name="transcript" accept=".txt" disabled>
        <span class="muted" data-pdf-help>${label('手元の本文ファイルを選ぶと、自動抽出した内容と編集内容を置き換えます。')}</span>
      </label>
      <details data-pdf-raw hidden><summary>${label('編集・空白調整前の抽出結果')}</summary>
        <pre class="body-text"></pre>
      </details>
      <label><span data-preview-label>${label('本文プレビュー（400 KB以内）')}</span><textarea name="preview" rows="7" readonly spellcheck="false"></textarea></label>
      <label class="check" hidden><input type="checkbox" name="pdfChecked" disabled>${label('原本と照合し、本文の抜け・数値・禁止事項を確認しました。')}</label>
    </fieldset>
    <div class="form-grid">
      <label>${label('機密区分')}<select name="classification">${options(classifications,base?.classification)}</select></label>
      <label>${label('公開範囲')}<select name="audience">${options(audiences,base?.audience)}</select></label>
      ${picker('指定部署','department',departments,base?.department_id)}
      ${picker('指定チーム','group',groups,base?.group_id)}
      ${picker('承認者','reviewer',reviewers)}
    </div>
    <fieldset><legend>${label('この版のAI利用許可')}</legend>
      <p class="muted">${label('AI参照を許可した社内限りの規程は端末内の意味検索に使います。全社公開の場合は担当者の回答案にも使います。')}</p>
      <p class="muted">${label('自動返信には承認後に管理者が条文ごとに設定する必要があります。')}</p>
      ${Object.entries(permissions).map(([key,name])=>`<label class="check"><input type="checkbox" name="${key}">${label(name)}</label>`).join('')}
    </fieldset>
    ${errorSlot}<div class="form-actions"><button class="button primary" type="submit" disabled>${label('承認を依頼')}</button></div>
  </form>`;
}

function decision(item) {
  const review = !!item.can_review;
  const cancel = !!item.can_manage && item.status==='pending';
  if (!review && !item.can_manage) return '';
  const reason = (key,action) => `<form class="form-stack policy-decision">
    <label>${label('理由')}<input name="reason" maxlength="500" required></label>${errorSlot}
    <div class="form-actions"><button name="outcome" value="${action}" class="button secondary">${label(key)}</button></div></form>`;
  return `<section class="card padded form-stack policy-sheet">
    ${review?`<form class="form-stack policy-decision">
      <label class="check"><input type="checkbox" required>${label('原本と本文、適用期間、公開範囲、利用許可を確認しました。')}</label>
      ${errorSlot}<div class="form-actions"><button name="outcome" value="approved" class="button primary">${label('承認する')}</button></div>
    </form>${reason('差し戻す','returned')}`:''}
    ${cancel ? reason('承認依頼を取り下げる','cancelled'):''}
    ${item.can_manage?`<details><summary>${label('規程を廃止')}</summary>
      <p>${label('全版の公開と審査を直ちに停止します。廃止は取り消せません。')}</p>
      ${reason('全版を廃止する','withdrawn')}</details>`:''}
  </section>`;
}

function clauseReplies(item) {
  if(!item.grants) return '';
  return `<section class="card padded form-stack policy-sheet" data-clause-replies>
    <h2>${label('条文ごとの自動返信')}</h2>
    <p class="muted">${label('依頼者が同意した場合に限り、通常モードの「その他」P4 で場所・期間の質問に原文と出典を1回だけ返信します。改訂後は再設定が必要です。')}</p>
    ${item.grants.length ? item.grants.map(g=>`<form class="form-stack clause-reply" data-ordinal="${g.ordinal}">
      <div class="assist-row"><h3>${e(g.topic)}</h3><strong>${label(g.enabled?'許可中':'停止中')}</strong></div>
      <p class="body-text policy-citation">${e(g.quote)}</p>
      ${!g.enabled?`<label class="check"><input type="checkbox" required autocomplete="off">${label('対象と例外を確認し、この条文だけで安全に回答できると判断しました。')}</label>`:''}
      ${errorSlot}
      <div class="form-actions"><button class="button ${g.enabled?'secondary':'primary'}" type="submit">${label(g.enabled?'この条文の自動返信を停止':'この条文の自動返信を許可')}</button></div>
    </form>`).join(''):`<p>${label('自動返信の条件に合う条文はありません。担当者が回答案を確認します。')}</p>`}
  </section>`;
}

export function detail(item,params,admin) {
  const source = item.source;
  const history = '#policies?view=manage&code='+encodeURIComponent(item.code);
  const back=new URLSearchParams(params);
  back.delete('clause');
  const prop = (key,value) => `<dt>${label(key)}</dt><dd>${value}</dd>`;
  return `<div class="tools">${link('#policies?'+back, item.clause && back.get('q')?'検索結果に戻る':'一覧に戻る')}${admin?link(history,'版履歴'):''}</div>
    <article class="card padded form-stack policy-sheet">
      <div class="page-heading"><div><h1>${e(item.title)}</h1><p>${version(item)}</p></div>${badge(item.status)}</div>
      <dl class="props">${prop('主管',e(item.owner))}
        ${prop('適用期間',e(item.effective)+' – '+e(item.expires ?? t('期限なし'))+' JST')}
        ${prop('公開範囲',label(classifications[item.classification])+' · '+scope(item))}
        ${prop('登録者',e(item.author)+' · '+time(item.created_at))}
        ${prop('承認者',e(item.reviewer)+(item.decided_at && item.outcome==='approved'?' · '+time(item.decided_at):''))}
        ${item.reason?prop('理由',e(item.reason)):''}${item.withdrawal_reason?prop('廃止理由',e(item.withdrawal_reason)):''}
        ${source?prop('この版のAI利用許可',Object.entries(permissions).filter(([k])=>source[k]).map(([,v])=>label(v)).join(' · ')||label('なし')):''}
      </dl>
      ${source?`<div><a download href="/api/v1/policies/${e(item.id)}/original">${label('原本を保存')} · ${e(source.filename)}</a>
        <p class="muted">SHA-256 · ${e(source.sha256)}</p>
        <p class="muted">${label('外部AIの利用には別途同意が必要です。自動返信の対象外は担当者が確認して送信します。')}</p></div>`:''}
      ${item.clause?`<div class="policy-citation"><strong>${label('引用元')}</strong> ${version(item)} / ${clauseName(item.clause)}</div>`:''}
      <div class="body-text">${transcript(item)}</div>
      ${item.can_manage && item.status!=='pending'?`<div class="form-actions">${link('#policies/new?base='+item.id,'改訂版を取り込む')}</div>`:''}
    </article>${admin?clauseReplies(item):''}${decision(item)}`;
}

function clauseName(part) {
  const name=[part.chapter,part.section,part.article,part.heading].filter(Boolean).map(e);
  if (!part.article && !part.heading) name.push(label('段落')+' '+e(part.ordinal));
  return name.join(' / ');
}

function transcript({clause,body}) {
  if (!clause) return e(body);
  return e(body.slice(0,clause.start))+`<mark id="policy-clause">${e(body.slice(clause.start,clause.end))}</mark>`+e(body.slice(clause.end));
}

function searchResults(items,params,engine) {
  const mode=params.get('mode')==='keyword'?'keyword':'hybrid';
  const notes={
    keyword:'キーワードと同義語で検索しました。',
    domain:'キーワードとIT用語の意味から検索しました。',
    device:'キーワードと端末内の日本語モデルで検索しました。',
    limit:'意味検索の対象が2,500条を超えるため、キーワードで検索しました。',
  };
  const matches={semantic:'意味が近い候補',keyword:'キーワード一致',hybrid:'キーワードと意味が一致'};
  const query=params.get('q')?.trim();
  const form=`<form id="filters" class="filters policy-search">
    <input type="hidden" name="view" value="search">
    <label>${label('規程番号・規程名・条文')}
      <span class="search-field">${icon('search')}<input name="q" type="search" maxlength="120" required
        value="${e(query)}" placeholder="${label('例：なくした 窓口')}"></span>
    </label>
    <label>${label('検索方法')}<select name="mode">${options({hybrid:'キーワード＋意味',keyword:'キーワードのみ'},mode)}</select></label>
    <button class="button primary">${label('検索')}</button>
    ${query?link('#policies?view=search','クリア'):''}
  </form>`;
  const hint=`<p class="muted policy-search-hint">${label(query?notes[engine]:'現行版を検索します。質問文または空白区切りのキーワードを入力してください。')}</p>`;
  if (!query) return `<section class="card">${form}${hint}</section>`;
  if (!items.length) return `<section class="card">${form}${hint}${empty(t('一致する条文がありません。検索語を減らしてお試しください。'))}</section>`;
  return `<section class="card">${form}${hint}<ul class="article-links policy-hits">${items.map(item=>{
    const q=new URLSearchParams(params);
    q.set('clause',item.clause.ordinal);
    return `<li><a href="#policies/${e(item.id)}?${e(q.toString())}">
      <span class="book-icon">${icon('book')}</span>
      <span><small>${e(item.title)}（${version(item)}）</small>
        <strong>${clauseName(item.clause)}</strong>
        <small class="policy-match" data-match="${e(item.match)}">${label(matches[item.match])}</small>
        <span class="policy-excerpt">${e(item.excerpt)}</span>
        ${item.synonyms.length?`<small>${label('同義語で一致')}　${item.synonyms.map(e).join(' / ')}</small>`:''}
      </span>${icon('chevron')}</a></li>`;
  }).join('')}</ul></section>`;
}

const reasons={expiry:'規程の期限切れ',limit:'数値の相違',permission:'許可・必須条件の変更',exception:'例外条件の確認',
    removed:'旧条文の削除',wording:'引用・手順の確認'};
function impactReport(items,total,skipped,stale) {
  const findings=item=>item.findings.map(f=>{
    const url='#policies/'+encodeURIComponent(f.id)+'?view=impact'+(f.ordinal?'&clause='+f.ordinal:'');
    return `<div class="impact-finding">
      <div class="assist-row"><strong>${label(reasons[f.reason])}</strong>
        <a href="${e(url)}" target="_blank" rel="noopener noreferrer">${e(f.code)} · #${e(f.prior)} → #${e(f.revision)} · ${e(f.article)} ↗</a></div>
      <div class="impact-pair">
        <div><small class="muted">${label('公開記事の抜粋')}</small><p>${e(f.excerpt)}</p></div>
        <div><small class="muted">${label('現行規程の抜粋')}</small><p>${f.ordinal?e(f.clause):label('同じ番号の条文がありません。改番や廃止を原文で確認してください。')}</p></div>
      </div>
    </div>`;
  }).join('');
  const action=(item,i)=>{
    if(item.overflow) return `<small>${label('候補が多いため先頭20条を表示しています。記事管理で確認してください。')}</small>`;
    if(item.blocked) return `<small>${label('記事管理に未公開の版があります。')}</small>`;
    if(item.existing && !item.refresh) return link('#knowledge?mode=drafts&draft='+encodeURIComponent(item.existing),'自分の下書きを開く');
    return `<form class="policy-impact-draft" data-index="${i}">${errorSlot}
      <button class="button secondary">${label(item.refresh?'編集内容を保って再照合':item.proposal?'修正案を下書きにする':'下書きで見直す')}</button></form>`;
  };
  return `<div class="detail-stack policy-impact">
    <div class="assist-row"><strong>${label('見直し候補')}　${e(total)}</strong>
      <a class="button secondary" href="#policies?view=links&stale=1">${label('根拠の再確認')} ${e(stale??0)}</a>
      <span class="muted">${label('全社公開の記事を改訂前後の規程と照合しました。公開には別の担当者の承認が必要です。')}</span></div>
    ${skipped?`<p class="impact-box">${label('条番号を特定できず比較できなかった規程')}　${e(skipped)}</p>`:''}
    ${items.length?items.map((item,i)=>`<section class="card padded">
      <h2><a href="#knowledge?id=${e(encodeURIComponent(item.id))}">${e(item.title)}</a> <small class="muted">v${e(item.version)}</small></h2>
      ${item.replyPaused?`<p class="reply-stale" data-reply-paused>${label('この記事の自動返信は停止中です。修正版の公開後に管理者の再承認が必要です。')}</p>`:''}
      ${findings(item)}
      <div class="impact-actions">
        ${item.proposal?`<strong>${label('修正候補')}　<del>${e(item.proposal.from)}</del> → <ins>${e(item.proposal.to)}</ins></strong>`:
          `<small>${label('自動置換は行いません。原文を確認して記事を編集してください。')}</small>`}
        ${action(item,i)}
      </div>
    </section>`).join(''):empty(t('このページに見直し候補はありません。'))}
  </div>`;
}

function corrections(items,total,skipped,history) {
  const url='#policies?view=corrections';
  const format=new Intl.DateTimeFormat(locale(),{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Tokyo'});
  const day=iso=>e(format.format(new Date(iso)));
  const form=(i,send)=>`<details class="correction-action">
    <summary>${label(send?'訂正案内を作成':'訂正不要')}</summary>
    <form class="policy-correction form-stack" data-index="${i}" data-decision="${send?'send':'skip'}">
      <label>${label(send?'依頼者への公開返信':'理由（担当者のみ）')}
        <textarea required maxlength="${send?2000:500}" name="text" rows="3"></textarea></label>
      ${errorSlot}
      <div class="form-actions"><button class="button ${send?'primary':'secondary'}">${label(send?'内容を確認して送信':'理由を確認して記録')}</button></div>
    </form></details>`;
  const evidence=item=>item.findings.length?item.findings.map(f=>{
    const href='#policies/'+encodeURIComponent(f.id)+'?view=corrections'+(f.ordinal?'&clause='+f.ordinal:'');
    return `<div><small class="muted">${label('現行規程の抜粋')} · ${label(reasons[f.reason])} ·
      <a href="${e(href)}" target="_blank" rel="noopener noreferrer">${e(f.code)} · #${e(f.revision)} · ${e(f.article)} ↗</a>
      · ${label('施行日')} ${e(f.effective)}</small>
      <p>${f.ordinal?e(f.clause):label('同じ番号の条文がありません。改番や廃止を原文で確認してください。')}</p></div>`;
  }).join(''):`<p>${label(reasons[item.reason])} · ${label('停止履歴のみです。現行規程を確認してください。')}</p>`;
  return `<div class="detail-stack policy-impact">
    <div class="assist-row"><strong>${label(history?'判断履歴':'訂正の要否を確認')}　${e(total)}</strong>
      ${link(url+(history?'':'&history=1'),history?'未確認に戻る':'判断履歴')}</div>
    ${history?'':`<p class="muted">${label('回答当時の規程とその後のやり取りを確認してください。訂正案内は承認したチケットにだけ公開されます。')}</p>`}
    ${skipped?`<p class="impact-box">${label('条番号を特定できず比較できなかった規程')}　${e(skipped)}</p>`:''}
    ${items.map((item,i)=>`<section class="card padded correction-item">
      <div class="assist-row"><h2><a href="#tickets?id=${encodeURIComponent(item.ticket)}" target="_blank" rel="noopener noreferrer">${number(item.number,item.kind)} · ${e(item.title)} ↗</a></h2>
        ${ticketBadge(item.status)}</div>
      <small class="muted">${e(item.requester)} · ${day(item.posted)} · ${e(item.articleTitle)} v${e(item.edition)}
        · ${label('その後の公開返信')} ${e(item.later)}</small>
      <div class="impact-pair impact-finding">
        <div><small class="muted">${label('送信済みのAI回答')}${history?' · '+label(reasons[item.finding]):''}</small><p>${e(item.message)}</p></div>
        <div>${history?`<small class="muted">${label(item.decision==='send'?'訂正案内を送信済み':'訂正不要')} · ${e(item.reviewer)} · ${day(item.decided)}</small>
          <p>${e(item.correction??item.reason)}</p>`:evidence(item)}</div>
      </div>
      ${history?'':`<div class="correction-actions">
        ${item.canReply?form(i,true):`<small>${label(item.overflow?'候補が多いため先頭20条を表示しています。記事管理で確認してください。':'この画面からは送信できません。チケットと規程を確認してください。')}</small>`}
        ${form(i,false)}</div>`}
      </section>`).join('')||empty(t('このページに該当する回答はありません。'))}
  </div>`;
}
