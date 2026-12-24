/**
 * Reply templates (#templates, agents and administrators).
 *
 * Lists the templates the viewer can read (personal, their groups', global),
 * edits one in the detail pane and, for administrators, lists group and
 * global templates unused for 90 days. Templates are inserted from the reply
 * box of a ticket; this page only manages them. Loaded only for #templates.
 */
import { api, notify, setHash, showDetail, showDetailError, state, update } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, getLanguage, icon, time } from '../ui.js';
import { markdown } from '../markdown.js';
import { empty } from '../views/common.js';
import { listFilterForm, searchField } from '../views/list-bar.js';
import { templateVariables, variableToken } from '../reply-template-vars.js';

const copy = {
  ja: {
    title: '定型返信',
    intro: 'よく使う返信文を登録し、チケットの返信欄から「/」またはボタンで挿入します。差し込み変数は挿入時に展開され、送信前に編集できます。自動では送信しません。',
    add: '定型返信を追加', search: '題名・本文で検索', find: '検索', clear: 'クリア',
    list: '定型返信', none: '定型返信はまだありません。「定型返信を追加」から作成します。', noMatch: '一致する定型返信はありません。',
    personal: '個人', group: 'グループ', global: '全体', scope: '範囲',
    scopeHint: '個人は自分だけ、グループ共有は所属者と管理者、全体は担当者全員が使えます。全体の返信は管理者だけが編集できます。',
    name: '題名', body: '本文（Markdown）', variables: '差し込み変数', variablesHint: 'ボタンで本文のカーソル位置に入ります。挿入時に、そのチケットの値に置き換わります。',
    nextStatus: '既定の送信後の状態', keep: '状態を変えない', open: '未対応に戻す', pending: '保留にする', resolved: '解決にする',
    citation: '記事版の引用（任意）', noCitation: '引用しない',
    citationHint: '挿入時に、依頼者が閲覧できない版や公開停止・更新された版は引用せず、理由を表示します。',
    preview: '本文のプレビュー（変数は展開前）',
    save: '保存', archive: 'アーカイブ', saved: '定型返信を保存しました。', archived: '定型返信をアーカイブしました。',
    archiveConfirm: 'この定型返信をアーカイブしますか？ 返信欄に表示されなくなります。',
    uses: '使用 {n} 回', lastUsed: '最終使用', never: '未使用', updated: '更新',
    readOnly: 'この定型返信は閲覧のみできます。',
    newTemplate: '新しい定型返信', missing: 'この定型返信は表示できません。',
    stale: '{days}日間使われていない定型返信', staleNote: 'グループ共有と全体の定型返信のうち、{days}日間使われていないもの（作成から{days}日未満は除く）です。個人の定型返信は含みません。',
    staleNone: '該当する定型返信はありません。',
    staffOnly: '定型返信は担当者と管理者だけが使えます。',
    limit: '最大 {n} 件まで表示しています。',
  },
  en: {
    title: 'Reply templates',
    intro: 'Save replies you use often and insert them from a ticket\'s reply box with "/" or the button. Variables are expanded when inserted and can be edited before sending. Templates are never sent automatically.',
    add: 'Add template', search: 'Search title and text', find: 'Search', clear: 'Clear',
    list: 'Templates', none: 'No templates yet. Create one with "Add template".', noMatch: 'No templates match.',
    personal: 'Personal', group: 'Group', global: 'Everyone', scope: 'Scope',
    scopeHint: 'Personal templates are yours only, group templates are shared with the group\'s members and administrators, and templates for everyone are available to all agents. Only administrators edit templates for everyone.',
    name: 'Title', body: 'Text (Markdown)', variables: 'Variables', variablesHint: 'The buttons add a variable at the cursor. It is replaced with the ticket\'s value when inserted.',
    nextStatus: 'Default status after sending', keep: 'Keep the status', open: 'Reopen', pending: 'Set to pending', resolved: 'Resolve',
    citation: 'Cite an article version (optional)', noCitation: 'No citation',
    citationHint: 'When inserted, a version the requester cannot read, an unpublished article or an outdated version is not cited, and the reason is shown.',
    preview: 'Preview (variables not expanded)',
    save: 'Save', archive: 'Archive', saved: 'Template saved.', archived: 'Template archived.',
    archiveConfirm: 'Archive this template? It will no longer appear in the reply box.',
    uses: 'Used {n} times', lastUsed: 'Last used', never: 'Never used', updated: 'Updated',
    readOnly: 'You can read this template but not edit it.',
    newTemplate: 'New template', missing: 'This template cannot be shown.',
    stale: 'Templates unused for {days} days', staleNote: 'Group and everyone templates not used for {days} days (templates created less than {days} days ago are excluded). Personal templates are not included.',
    staleNone: 'No templates to review.',
    staffOnly: 'Reply templates are available to agents and administrators.',
    limit: 'Showing up to {n} templates.',
  },
};

const lang = () => (getLanguage() === 'en' ? 'en' : 'ja');
function l(key, values) {
  let value = copy[lang()][key] ?? copy.ja[key] ?? key;
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.split('{' + name + '}').join(String(replacement));
  return value;
}

function scopeLabel(template) {
  if (template.scope === 'personal') return l('personal');
  if (template.scope === 'global') return l('global');
  return `${l('group')}: ${template.groupName ?? template.groupId}`;
}

function usage(template) {
  return `${e(l('uses', { n: template.uses }))} · ${template.lastUsedAt ? `${e(l('lastUsed'))} ${time(template.lastUsedAt)}` : e(l('never'))}`;
}

function templateRow(template, active) {
  return `<button type="button" class="row operation-row${active === template.id ? ' active' : ''}" data-open="${e(template.id)}" data-row-id="${e(template.id)}" aria-controls="item-detail">
    <span class="normal" aria-hidden="true">${icon(template.scope === 'personal' ? 'user' : template.scope === 'group' ? 'group' : 'users')}</span>
    <span class="operation-info"><strong>${e(template.title)}</strong>
      <span class="operation-state">${e(scopeLabel(template))}</span>
      <small>${usage(template)}</small></span>
  </button>`;
}

function option(value, text, selected) {
  return `<option value="${e(value)}"${value === selected ? ' selected' : ''}>${e(text)}</option>`;
}

function citationOptions(articles, template) {
  const current = template.article ? `${template.article.id}:${template.article.version}` : '';
  const entries = articles.map((article) => [`${article.id}:${article.version}`, `${article.title} v${article.version}`]);
  if (current && !entries.some(([value]) => value === current)) {
    entries.unshift([current, `${template.article.title ?? template.article.id} v${template.article.version}`]);
  }
  return option('', l('noCitation'), current) + entries.map(([value, text]) => option(value, text, current)).join('');
}

function templateForm(template, data, articles) {
  const isNew = !template.id;
  const scopeValue = template.scope === 'group' ? `group:${template.groupId}` : template.scope;
  const scopes = isNew
    ? `<label>${e(l('scope'))}<select name="scope" required>
        ${option('personal', l('personal'), scopeValue)}
        ${data.groups.map((group) => option(`group:${group.id}`, `${l('group')}: ${group.name}`, scopeValue)).join('')}
        ${data.canEditGlobal ? option('global', l('global'), scopeValue) : ''}
      </select><small class="muted">${e(l('scopeHint'))}</small></label>`
    : `<p><span class="muted">${e(l('scope'))}:</span> ${e(scopeLabel(template))}</p>`;
  return `<form id="reply-template" class="form-stack" data-id="${e(template.id ?? '')}" data-version="${e(template.version ?? '')}">
    ${scopes}
    <label>${e(l('name'))}<input name="title" required maxlength="80" value="${e(template.title ?? '')}"></label>
    <div><span class="field-label">${e(l('variables'))}</span>
      <div class="form-actions template-variables">${templateVariables.map((variable) =>
        `<button type="button" class="button secondary" data-action="template-variable" data-token="${e(variableToken(variable.key, lang()))}">${e(lang() === 'en' ? variable.labelEn : variable.labelJa)}</button>`).join('')}</div>
      <small class="muted">${e(l('variablesHint'))}</small></div>
    <label>${e(l('body'))}<textarea name="body" required maxlength="8000" rows="8" data-template-body>${e(template.body ?? '')}</textarea></label>
    <label>${e(l('nextStatus'))}<select name="nextStatus">
      ${option('', l('keep'), template.nextStatus ?? '')}
      ${['open', 'pending', 'resolved'].map((status) => option(status, l(status), template.nextStatus ?? '')).join('')}
    </select></label>
    <label>${e(l('citation'))}<select name="citation">${citationOptions(articles, template)}</select>
      <small class="muted">${e(l('citationHint'))}</small></label>
    <details><summary>${e(l('preview'))}</summary><div class="markdown" data-template-preview>${markdown(template.body ?? '')}</div></details>
    <p class="form-error" role="alert" hidden></p>
    <div class="form-actions">
      <button class="button primary">${e(l('save'))}</button>
      ${isNew ? '' : `<button type="button" class="button secondary" data-action="template-archive" data-id="${e(template.id)}" data-version="${e(template.version)}">${e(l('archive'))}</button>`}
    </div>
  </form>`;
}

function templateReadOnly(template) {
  return `<p class="muted">${e(l('readOnly'))}</p>
    <dl class="props"><dt>${e(l('scope'))}</dt><dd>${e(scopeLabel(template))}</dd>
      <dt>${e(l('nextStatus'))}</dt><dd>${e(l(template.nextStatus ?? 'keep'))}</dd>
      ${template.article ? `<dt>${e(l('citation'))}</dt><dd>${e(template.article.title ?? template.article.id)} v${e(template.article.version)}</dd>` : ''}
      <dt>${e(l('updated'))}</dt><dd>${template.updatedBy ? `${e(template.updatedBy)}・` : ''}${time(template.updatedAt)}</dd>
      <dt>${e(l('lastUsed'))}</dt><dd>${usage(template)}</dd></dl>
    <div class="card padded markdown">${markdown(template.body)}</div>`;
}

async function loadArticles(signal) {
  try {
    return (await api('articles', { signal })).articles ?? [];
  } catch (error) {
    if (error.status === 401) throw error;
    return [];
  }
}

export async function render() {
  const { params, signal, user } = state;
  if (user.role !== 'agent' && user.role !== 'admin') {
    return `<div class="page-heading"><div><h1>${e(l('title'))}</h1><p>${e(l('staffOnly'))}</p></div></div>`;
  }
  const q = params.get('q') ?? '';
  const id = params.get('id');
  const [data, stale, articles] = await Promise.all([
    api('reply-templates' + (q ? '?' + new URLSearchParams({ q }) : ''), { signal }),
    user.role === 'admin' ? api('reply-templates/stale', { signal }) : Promise.resolve(null),
    id ? loadArticles(signal) : Promise.resolve([]),
  ]);
  if (signal.aborted) return null;
  if (id === 'new') {
    showDetail({ label: l('title'), id: 'new', ref: '', title: l('newTemplate'),
      body: templateForm({ scope: 'personal', nextStatus: null, article: null }, data, articles) });
  } else if (id) {
    let template = data.templates.find((entry) => entry.id === id);
    if (!template) {
      try {
        template = (await api('reply-templates/' + encodeURIComponent(id), { signal })).template;
      } catch (error) {
        if (error.status === 401) throw error;
        template = null;
      }
    }
    if (signal.aborted) return null;
    if (template) {
      showDetail({ label: l('title'), id: template.id, ref: '', title: template.title,
        body: template.canEdit ? templateForm(template, data, articles) : templateReadOnly(template) });
    } else {
      showDetailError({ label: l('title'), id, title: l('title'),
        error: Object.assign(new Error(l('missing')), { status: 404 }) });
    }
  }
  const filter = listFilterForm({
    id: 'template-filter',
    className: 'template-filters',
    search: searchField({
      value: q,
      maxlength: 80,
      placeholder: l('search'),
      label: l('search'),
    }),
    after: q ? `<a class="button secondary" href="#templates">${e(l('clear'))}</a>` : '',
  });
  const staleCard = stale
    ? `<section class="card list"><div class="card-heading"><h2>${e(l('stale', { days: stale.staleDays }))}</h2></div>
        <p class="muted padded-note">${e(l('staleNote', { days: stale.staleDays }))}</p>
        ${stale.templates.length ? stale.templates.map((template) => templateRow(template, id)).join('') : empty(l('staleNone'))}
      </section>`
    : '';
  return `<div class="page-heading"><div><h1>${e(l('title'))}</h1><p>${e(l('intro'))}</p></div>
      <div class="form-actions"><a class="button primary" href="#templates?id=new" data-open="new">${e(l('add'))}</a></div></div>
    <section class="card list"><div class="card-heading template-heading"><h2>${e(l('list'))}</h2>${filter}</div>
      ${data.templates.length ? data.templates.map((template) => templateRow(template, id)).join('') : empty(l(q ? 'noMatch' : 'none'))}
      ${data.templates.length >= data.limit ? `<p class="muted padded-note">${e(l('limit', { n: data.limit }))}</p>` : ''}
    </section>
    ${staleCard}`;
}

function payload(values) {
  const [articleId, versionValue] = String(values.citation ?? '').split(':');
  const body = {
    title: values.title,
    body: values.body,
    nextStatus: values.nextStatus || null,
    articleId: articleId || null,
    articleVersion: articleId ? Number(versionValue) : null,
  };
  return body;
}

export function submitForm(form, values) {
  if (form.id === 'template-filter') {
    const q = String(values.q ?? '').trim();
    setHash('#templates' + (q ? '?' + new URLSearchParams({ q }) : ''));
    return true;
  }
  if (form.id !== 'reply-template') return false;
  const id = form.dataset.id;
  if (!id) {
    const scope = String(values.scope ?? 'personal');
    const [kind, groupId] = scope.split(':');
    submit(form, 'reply-templates', 'POST', { ...payload(values), scope: kind, groupId: kind === 'group' ? groupId : null },
      async (result) => {
        await setHash('#templates?id=' + encodeURIComponent(result.targetId));
        notify(l('saved'));
      });
    return true;
  }
  submit(form, 'reply-templates/' + encodeURIComponent(id), 'PATCH', { ...payload(values), version: Number(form.dataset.version) },
    () => update(l('saved')));
  return true;
}

export function input(event) {
  const form = event.target.form;
  if (form?.id !== 'reply-template' || !event.target.matches('[data-template-body]')) return false;
  const preview = form.querySelector('[data-template-preview]');
  if (preview) preview.innerHTML = markdown(event.target.value);
  return true;
}

export async function action(name, button) {
  if (name === 'template-variable') {
    const textarea = button.form?.querySelector('[data-template-body]') ?? document.querySelector('[data-template-body]');
    if (!textarea) return true;
    const token = button.dataset.token;
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? start;
    textarea.setRangeText(token, start, end, 'end');
    textarea.focus();
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  if (name !== 'template-archive') return false;
  if (!confirm(l('archiveConfirm'))) return true;
  button.disabled = true;
  try {
    await api('reply-templates/' + encodeURIComponent(button.dataset.id), {
      method: 'PATCH', operation: crypto.randomUUID(), payload: { version: Number(button.dataset.version), archived: true },
    });
    await setHash('#templates');
    notify(l('archived'));
  } catch (error) {
    if (error.status === 401) throw error;
    notify(error.message);
  } finally {
    if (button.isConnected) button.disabled = false;
  }
  return true;
}
