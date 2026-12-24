import { escape as e, icon, options, number, t, visibility } from '../ui.js';
import { markdown } from '../markdown.js';
import { empty, errorSlot, header } from './common.js';
import { articleLinks } from './lists.js';
import { conditionChips, listBar, listFilterForm, listTabs, searchField } from './list-bar.js';

export { articleLinks };

const field = (label, inner) => `<label>${e(t(label))}${inner}</label>`;
const select = (name, entries, value, placeholder) => `<select name="${name}">${options(entries, value, placeholder ? t(placeholder) : undefined)}</select>`;
const richEntry = () => `<div class="rich-entry" data-rich-entry>
  <button type="button" class="button secondary" data-action="rich-draft">${e(t('リッチ編集を開く'))}</button>
  <span class="muted">${e(t('保存形式は従来のMarkdownのままです。選択時だけ読み込みます。'))}</span>
</div>`;

const draftStatus = {
  draft: '下書き', in_review: 'レビュー待ち', changes_requested: '差し戻し', approved: '公開済み',
};

function draftBadge(status) {
  const kind = status === 'approved' ? 'resolved' : status === 'in_review' ? 'pending' : status === 'changes_requested' ? 'rejected' : 'open';
  return `<span class="badge ${kind}"><i></i>${e(t(draftStatus[status] ?? status))}</span>`;
}

function draftLinks(drafts, selectedId = '', reviewMode = false) {
  if (!drafts.length) return empty(t(reviewMode ? 'レビュー待ちの下書きはありません。' : '下書きはありません。'));
  const mode = reviewMode ? 'reviews' : 'drafts';
  return `<ul class="article-links draft-links">${drafts.map((draft) => {
    const articleDraft = draft.kind === 'article';
    const href = articleDraft
      ? `#edit/${e(draft.id)}`
      : `#knowledge?mode=${mode}&draft=${e(draft.id)}`;
    return `<li data-row-id="${e(draft.id)}" class="${draft.id === selectedId ? 'selected' : ''}">
    <a href="${href}">
      <span class="book-icon">${icon('book')}</span>
      <span><strong>${e(draft.title)}</strong>
        <small>${e(draft.category)} · ${e(t('版'))} ${e(draft.version)}${articleDraft ? ` · ${e(t('記事管理'))}` : ''}${articleDraft && !draft.published_version ? ` · ${e(t('未公開'))}` : ''}${articleDraft && draft.published_version ? ` · ${e(t('公開版'))} v${e(draft.published_version)}` : ''}${draft.reviewer ? ` · ${e(t('レビュー担当'))}: ${e(draft.reviewer)}` : ''}${draft.source_number ? ` · #${e(draft.source_number)}` : ''}</small></span>
      ${draftBadge(draft.status)}
    </a></li>`;
  }).join('')}</ul>`;
}

function knowledgeHref({ q = '', category = '', mode = 'published' } = {}) {
  const search = new URLSearchParams();
  if (q) search.set('q', q);
  if (category) search.set('category', category);
  if (mode && mode !== 'published') search.set('mode', mode);
  return '#knowledge' + (search.size ? '?' + search : '');
}

function modeHref(mode, params) {
  return knowledgeHref({ q: params.get('q') ?? '', category: params.get('category') ?? '', mode });
}

function articleManagementLinks(articles, selectedId = '') {
  if (!articles.length) return empty(t('該当する記事はありません。'));
  return `<ul class="article-links">${articles.map((article) => `<li data-row-id="${e(article.id)}" class="${article.id === selectedId ? 'selected' : ''}"><a href="#edit/${e(article.id)}"><span class="book-icon">${icon('book')}</span><span><strong>${e(article.title)}</strong>
    <small>${e(article.category)} · v${e(article.version)} · ${article.published_version === article.version ? e(t('公開中')) : e(t('下書き'))}${article.published_version && article.published_version !== article.version ? ' / v' + e(article.published_version) + ' ' + e(t('公開中')) : ''}</small></span>${icon('chevron')}</a></li>`).join('')}</ul>`;
}

export function listItems(mode, items, selectedId = '', context = {}) {
  if (mode === 'drafts') return draftLinks(items ?? [], selectedId);
  if (mode === 'reviews') return draftLinks(items ?? [], selectedId, true);
  if (mode === 'edit') return articleManagementLinks(items ?? [], selectedId);
  return articleLinks(items ?? [], selectedId);
}

export function loadMoreButton(nextCursor) {
  if (!nextCursor) return '';
  return `<div class="list-more"><button type="button" class="button secondary" data-action="load-more" data-cursor="${e(nextCursor)}">${e(t('続きを表示'))}</button></div>`;
}

export function knowledge(params, articles, admin, edit, truncated, selectedId = '', context = {}) {
  const mode = context.mode ?? (edit ? 'edit' : 'published');
  const staff = context.staff === true;
  const tabs = [['published', '公開記事']];
  if (admin) tabs.push(['edit', '記事管理']);
  if (staff) tabs.push(['drafts', '下書き'], ['reviews', 'レビュー待ち']);
  const create = admin
    ? `<button class="button primary" data-action="new-article">${icon('plus')} ${e(t('記事を作成'))}</button>`
    : staff && mode === 'drafts'
      ? `<button class="button primary" data-action="new-draft">${icon('plus')} ${e(t('下書きを作成'))}</button>`
      : '';
  const items = mode === 'drafts' ? context.drafts ?? []
    : mode === 'reviews' ? context.reviews ?? []
      : articles;
  const list = listItems(mode, items, context.selectedDraftId || selectedId, context);
  const q = params.get('q') ?? '';
  const category = params.get('category') ?? '';
  const tabItems = tabs.map(([value, label]) => ({
    href: modeHref(value, params), label, current: mode === value,
  }));
  tabItems.push({ href: '#policies', label: '社内規程' });
  const chipItems = category
    ? [{ href: knowledgeHref({ q, mode }), text: `${t('カテゴリ')}: ${category}` }]
    : [];
  const filters = listFilterForm({
    id: 'kb-filters',
    search: searchField({
      value: q,
      maxlength: 120,
      placeholder: t('記事を検索'),
      label: t('記事を検索'),
    }),
    hidden: `<input type="hidden" name="mode" value="${e(mode)}">`,
    conditions: {
      id: 'kb-conditions',
      count: chipItems.length,
      fields: `<label>${e(t('カテゴリ'))}<input name="category" maxlength="80" value="${e(category)}" placeholder="${e(t('例：IT/ネットワーク'))}"></label>`,
    },
  });
  return `${header('ナレッジベース', 'IT に関する手順やよくある質問を検索できます。', create)}
    ${listBar({
      tabs: listTabs({ label: 'ナレッジ', items: tabItems }),
      form: filters,
      chips: conditionChips(chipItems, chipItems.length ? { href: knowledgeHref({ q, mode }) } : null),
    })}
    <section class="card">
      <div data-knowledge-list>${list}${loadMoreButton(context.nextCursor)}</div>
    </section>`;
}

function autoReplyLink(article, context) {
  if (!context.canAutoReply || article.visibility !== 'company') return '';
  if (context.fixed && article.version !== article.published_version) return '';
  return `<a class="button secondary" data-auto-reply-link href="#assist?view=reply&article=${encodeURIComponent(article.id)}">${e(t('自動返信に使う'))}</a>`;
}

function articleTools(article, context) {
  const autoReply = autoReplyLink(article, context);
  if (!context.staff) return `<div class="tools"><a class="button secondary" href="#tickets?new=1">${e(t('起票フォームへ'))}</a></div>`;
  return `<div class="tools">
    ${autoReply}
    <button type="button" class="button secondary" data-action="cite-version" data-article="${e(article.id)}" data-version="${e(article.version)}" data-title="${e(article.title)}">${e(t('この版を返信に引用'))}</button>
    <button type="button" class="button secondary" data-action="draft-from-article" data-article="${e(article.id)}">${e(t('この記事の下書きを作成'))}</button>
    <a class="button secondary" href="#tickets?new=1">${e(t('起票フォームへ'))}</a>
  </div>`;
}

export function articleView(article, admin, context = {}) {
  return `<a class="back" href="#knowledge">‹ ${e(t('ナレッジ一覧'))}</a>
  ${header(e(article.title), `${e(article.category)} · ${e(t(visibility[article.visibility]))} · v${e(article.version)}${context.fixed ? ' · ' + e(t('固定版')) : ''}`,
    admin && !context.fixed ? `<a class="button secondary" href="#edit/${e(article.id)}">${e(t('記事を編集'))}</a>` : '')}
  <section class="card padded article">${articleTools(article, context)}${policyLinks(article.policyLinks)}<div class="markdown">${markdown(article.body)}</div>
    ${context.fixed ? '' : feedbackForm(article)}</section>`;
}

export function articlePanel(article, admin, context = {}) {
  return `<div class="article-panel">
    <p class="detail-meta">${e(article.category)} · ${e(t(visibility[article.visibility]))} · v${e(article.version)}${context.fixed ? ' · ' + e(t('固定版')) : ''}</p>
    ${admin && !context.fixed ? `<p><a class="button secondary" href="#edit/${e(article.id)}">${e(t('記事を編集'))}</a></p>` : ''}
    ${articleTools(article, context)}${policyLinks(article.policyLinks)}
    <div class="markdown">${markdown(article.body)}</div>
    ${context.fixed ? '' : feedbackForm(article)}
  </div>`;
}

function feedbackForm(article) {
  return `<form id="feedback" class="feedback"><strong>${e(t('この記事は役に立ちましたか？'))}</strong>
    <button name="helpful" value="yes" class="button secondary" aria-pressed="${article.helpful === 1}">${e(t('はい'))}</button>
    <button name="helpful" value="no" class="button secondary" aria-pressed="${article.helpful === 0}">${e(t('いいえ'))}</button>${errorSlot}</form>`;
}

function reviewerOptions(reviewers, selected) {
  return `<option value="">${e(t('選択してください'))}</option>${reviewers.map((reviewer) =>
    `<option value="${e(reviewer.id)}" ${reviewer.id === selected ? 'selected' : ''}>${e(reviewer.name)}（${e(reviewer.role === 'admin' ? t('管理者') : t('担当者'))}）</option>`).join('')}`;
}

export function knowledgeReason(reason) {
  return t({
    unresolved: '自動返信で解決せず、担当者に依頼',
    reopened: '再オープン後に担当者が解決',
    escalated: '担当グループに自動引き継ぎ',
    assisted: '担当者による解決',
  }[reason]);
}

function assistSource({ assist, base_version, status }) {
  if (!assist) return '';
  const label = assist.mode === 'improve' ? t('引用記事の改訂案') + ' (v' + base_version + ')' : t('新規記事案');
  const provider = { local: t('ローカル抽出'), openai: 'OpenAI', 'opencode-go': 'OpenCode Go' }[assist.provider];
  return `<section class="assist-preview knowledge-source" data-draft-assist>
    <div class="assist-row"><strong>SURF Assist / ${e(label)}</strong>
      ${assist.ticketId ? `<a href="#ticket/${e(encodeURIComponent(assist.ticketId))}">${e(t('起点チケット'))}</a>` : ''}
    </div>
    <span>${e(knowledgeReason(assist.reason))}</span>
    <small class="muted">${e(provider)} (${e(assist.model)})</small>
    ${status === 'approved' ? '' : `<p>${e(t('公開前に、手順の正しさ、個人情報の有無、公開範囲を確認してください。'))}</p>`}
  </section>`;
}

export function draftPanel(draft, context = {}) {
  const user = context.user;
  const editable = draft.author_id === user?.id && ['draft', 'changes_requested'].includes(draft.status);
  const article = context.article;
  const source = draft.source_ticket_id
    ? `<p>${e(t('起点チケット'))}: <a href="#ticket/${e(draft.source_ticket_id)}">#${e(draft.source_number ?? '')} ${e(draft.source_title ?? '')}</a></p>`
    : '';
  const impact = draft.impact;
  const staleLinks=draft.policyLinks?.some(ref=>!ref.current);
  const reference = impact ? `<section class="assist-preview knowledge-source" data-policy-impact>
    <a href="#policies?view=impact">${e(t('規程改訂による見直し'))}</a>
    ${impact.stale ? e(t('規程が変更されたため公開できません。見直し候補を再確認してください。')) :
      impact.sources.map(s=>`<a href="#policies/${e(s.id)}?view=impact${s.ordinal?'&amp;clause='+s.ordinal:''}" target="_blank" rel="noopener noreferrer">${e(s.code)} · #${e(s.revision)} · ${e(s.article)} ↗</a>`).join('')}
    ${editable && !impact.stale ? `<small>${e(t('公開記事と異なる本文を保存してからレビューを依頼してください。'))}</small>` : ''}
  </section>` : '';
  const restart = draft.stale && draft.status !== 'approved';
  const current = draft.published_version && draft.published_version === draft.current_version;
  const stale = restart ? `<div class="impact-box">
    <p>${e(t('元の記事が変更されたため、この案は公開できません。'))}</p>
    ${current && draft.author_id === user?.id ? `<button type="button" class="button secondary"
      data-action="draft-from-article" data-article="${e(draft.article_id)}">${e(t('最新の公開版から下書きを作成'))}</button>` : ''}
  </div>` : '';
  const metadata = `<p class="detail-meta">${draftBadge(draft.status)}<span>${e(draft.category)}</span><span>${e(t('版'))} ${e(draft.version)}</span>${draft.reviewer ? `<span>${e(t('レビュー担当'))}: ${e(draft.reviewer)}</span>` : ''}</p>`;
  const content = editable
    ? `<form id="draft-save" class="form-stack">
        ${field('タイトル', `<input name="title" maxlength="140" required value="${e(draft.title)}">`)}
        <div class="form-grid">
          ${field('カテゴリ', `<input name="category" maxlength="80" required value="${e(draft.category)}" placeholder="${e(t('例：IT/アカウント'))}">`)}
          ${field('公開範囲', select('visibility', visibility, draft.visibility))}
        </div>
        <label id="department-row" ${draft.visibility !== 'department' ? 'hidden' : ''}>${e(t('対象部署'))}<input name="department" maxlength="80" value="${e(draft.department ?? '')}" placeholder="${e(t('例：総務'))}"></label>
        ${policyLinks(draft.policyLinks,true)}
        ${richEntry()}
        ${field('本文（Markdown）', `<textarea name="body" maxlength="10000" rows="12" required>${e(draft.body)}</textarea>`)}
        <details><summary>${e(t('プレビュー'))}</summary><div id="markdown-preview" class="markdown">${markdown(draft.body)}</div></details>
        ${errorSlot}<div class="form-actions"><button class="button primary">${e(t('下書きを保存'))}</button></div>
      </form>`
    : `<section class="card padded"><h3>${e(draft.title)}</h3><div class="markdown">${markdown(draft.body)}</div></section>`;
  const submit = editable && !restart && !impact?.stale && !staleLinks ? `<form id="draft-submit" class="form-stack">
      <h3>${e(t('レビューを依頼'))}</h3>
      <label>${e(t('レビュー担当'))}<select name="reviewerId" required>${reviewerOptions(context.reviewers ?? [], draft.reviewer_id)}</select></label>
      ${field('依頼メモ', `<textarea name="note" rows="3" maxlength="2000">${e(draft.review_note ?? '')}</textarea>`)}
      ${errorSlot}<div class="form-actions"><button class="button primary">${e(t('レビューを依頼'))}</button></div>
    </form>` : '';
  const review = draft.can_review ? `<form id="draft-review" class="form-stack">
      <h3>${e(t('レビュー'))}</h3>
      <label>${e(t('判断'))}<select name="decision" required><option value="">${e(t('選択してください'))}</option>
        ${restart || impact?.stale || staleLinks ? '' : `<option value="approve">${e(t('承認して公開'))}</option>`}<option value="return">${e(t('差し戻し'))}</option></select></label>
      ${field('レビューコメント', `<textarea name="note" rows="3" maxlength="2000">${e(draft.review_note ?? '')}</textarea>`)}
      <div class="form-grid">
        ${field('公開範囲', select('visibility', visibility, draft.visibility))}
        ${field('対象部署', `<input name="department" maxlength="80" value="${e(draft.department ?? '')}" placeholder="${e(t('例：総務'))}">`)}
      </div>
      ${errorSlot}<div class="form-actions"><button class="button primary">${e(t('判断を確定'))}</button></div>
    </form>` : '';
  const published = draft.status === 'approved' && article
    ? `<p><a class="button secondary" href="#knowledge?id=${e(article.id)}">${e(t('公開版を開く'))}</a></p>`
    : '';
  return `<div class="draft-panel">${metadata}${stale}${reference}${source}${assistSource(draft)}${editable?'':policyLinks(draft.policyLinks)}${content}${submit}${review}${published}</div>`;
}

export function newDraftForm() {
  return `<form id="draft-create" class="form-stack">
    ${field('タイトル', '<input name="title" maxlength="140" required>')}
    <div class="form-grid">
      ${field('カテゴリ', `<input name="category" maxlength="80" required placeholder="${e(t('例：IT/アカウント'))}">`)}
      ${field('公開範囲', select('visibility', visibility, 'company'))}
    </div>
    <label id="department-row" hidden>${e(t('対象部署'))}<input name="department" maxlength="80" placeholder="${e(t('例：総務'))}"></label>
    ${policyLinks([],true)}
    ${field('本文（Markdown）', '<textarea name="body" maxlength="10000" rows="10" required></textarea>')}
    ${errorSlot}<div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button>
      <button class="button primary">${e(t('下書きを作成'))}</button></div>
  </form>`;
}

export function citationTargetForm(tickets) {
  return `<form id="citation-target" class="form-stack">
    <p class="muted">${e(t('引用する記事版を、返信するチケットへ引き継ぎます。'))}</p>
    <label>${e(t('チケット'))}<select name="ticketId" required>
      <option value="">${e(t('選択してください'))}</option>
      ${tickets.map((ticket) => `<option value="${e(ticket.id)}">${number(ticket.number, ticket.kind)} ${e(ticket.title)}</option>`).join('')}
    </select></label>
    ${errorSlot}<div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button>
      <button class="button primary">${e(t('返信フォームへ'))}</button></div>
  </form>`;
}

export function autoReplyTemplate(language = 'ja') {
  if (language === 'en') {
    return {
      title: 'Printer out of paper troubleshooting',
      category: 'IT/Devices',
      body: '- Open the paper tray and load paper.\n- Close the tray completely, then resume printing.',
      notice: 'This is a sample. Replace it with your own procedure before publishing.',
    };
  }
  return {
    title: 'プリンター 用紙切れの対処手順',
    category: 'IT/機器',
    body: '- 用紙トレイを開けて用紙を補充します。\n- トレイを奥まで閉じて、印刷を再開します。',
    notice: '例文です。自社の手順に書き換えてから公開してください。',
  };
}

export function articleEditor(article = {}, { rich = true, notice = '', publishReturn = '' } = {}) {
  return `<form id="save-article" class="form-stack"${publishReturn ? ` data-publish-return="${e(publishReturn)}"` : ''}>
    ${notice ? `<p class="muted" data-article-template-notice role="note">${e(notice)}</p>` : ''}
    ${field('タイトル', `<input name="title" maxlength="140" required value="${e(article.title)}">`)}
    <div class="form-grid">
      ${field('カテゴリ', `<input name="category" maxlength="80" required value="${e(article.category)}" placeholder="${e(t('例：IT/アカウント'))}">`)}
      ${field('公開範囲', select('visibility', visibility, article.visibility ?? 'company'))}
    </div>
    <label id="department-row" ${article.visibility !== 'department' ? 'hidden' : ''}>${e(t('対象部署'))}<input name="department" maxlength="80" value="${e(article.department)}" placeholder="${e(t('例：総務'))}"></label>
    ${policyLinks(article.policyLinks,true)}
    ${rich ? richEntry() : ''}
    ${field('本文（Markdown）', `<textarea name="body" maxlength="10000" rows="12" required>${e(article.body)}</textarea>`)}
    <details><summary>${e(t('プレビュー'))}</summary><div id="markdown-preview" class="markdown">${markdown(article.body ?? '')}</div></details>
    ${errorSlot}<div class="form-actions">
      ${article.published_version ? `<button name="publication" value="unpublish" class="button secondary">${e(t('公開を取り下げる'))}</button>` : ''}
      <button name="publication" value="draft" class="button secondary">${e(t('下書き保存'))}</button>
      <button name="publication" value="publish" class="button primary">${e(t('公開する'))}</button>
    </div>
  </form>`;
}

function clauseAnchor(ref) {
  const source=ref.current;
  const tag=e(ref.code)+' · #'+e(ref.revision)+' · '+(ref.article?e(ref.article):e(t('段落'))+' '+e(ref.ordinal));
  if(!source) return `<span class="reply-stale">${tag} · ${e(t('根拠の再確認が必要です。'))}</span>`;
  const url='#policies/'+encodeURIComponent(source.id)+'?clause='+source.ordinal;
  return `<a href="${e(url)}" target="_blank" rel="noopener noreferrer">${tag}${ref.id===source.id?'':' → #'+e(source.revision)} · ${e(source.title)} ↗</a>`;
}

export function linkedClause(ref,editable) {
  return `<div class="assist-row" data-linked-clause data-id="${e(ref.id)}" data-ordinal="${e(ref.ordinal)}"
    data-current="${e(ref.current?.id)}" data-position="${e(ref.current?.ordinal)}">
    ${clauseAnchor(ref)}
    ${editable?`<button type="button" class="button secondary" data-action="clause-remove">${e(t('紐付けを解除'))}</button>`:''}</div>`;
}

function policyLinks(refs=[],editable=false) {
  if(!editable && !refs.length) return '';
  const title=e(t('根拠条文'))+' · <span data-link-count>'+refs.length+'</span>';
  const list=`<div data-selected-clauses>${refs.map(r=>linkedClause(r,editable)).join('')}</div>`;
  if(!editable) return `<section class="assist-preview knowledge-source"><strong>${title}</strong>${list}</section>`;
  return `<details class="knowledge-links" ${refs.length?'open':''}><summary>${title}</summary>
    ${list}
    <small class="muted">${e(t('全社公開・社内限りでAI参照を許可した現行規程から8条まで。根拠は担当者だけに表示されます。'))}</small>
    <div class="assist-row"><label>${e(t('規程番号・規程名・本文'))}<input type="search" maxlength="100" data-clause-query></label>
      <button type="button" class="button secondary" data-action="clause-search">${e(t('条文を検索'))}</button></div>
    <div data-clause-results aria-live="polite"></div></details>`;
}

export function clauseResults(items,page,more) {
  const nav=(p,key)=>`<button class="button secondary" type="button" data-action="clause-search" data-page="${p}">${e(t(key))}</button>`;
  return items.length?items.map(r=>`<div class="impact-finding">
      <div class="assist-row">${clauseAnchor({...r,current:r})}<button type="button" class="button secondary" data-action="clause-add"
        data-ref="${e(JSON.stringify(r))}">${e(t('紐付ける'))}</button></div>
      <p>${e(r.excerpt)}</p></div>`).join('')+`<div class="assist-row">${page>1?nav(page-1,'前へ'):''}${more?nav(page+1,'次へ'):''}</div>`
    :e(t('該当する条文はありません。'));
}
