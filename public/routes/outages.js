/**
 * Outage announcements (#outages).
 *
 * Staff list active and resolved outages, record one (optionally from a
 * ticket), link tickets and post updates; an update can reply to every
 * linked open ticket and resolve them. Requesters see published outages and
 * their public updates. Loaded only for #outages.
 */
import { api, notify, setHash, showDetail, showDetailError, state, update } from '../core.js';
import { submit } from '../submit.js';
import { badge, escape as e, getLanguage, icon, number, time } from '../ui.js';
import { empty } from '../views/common.js';

const copy = {
  ja: {
    title: '障害のお知らせ',
    intro: '多くの人に影響する障害を登録し、問い合わせチケットを紐付けます。経過の投稿で、紐付いた未解決のチケットへ同じ返信を一度に送り、解決時にはまとめて解決にできます。',
    publicIntro: '現在発生している障害と、その経過です。',
    add: '障害を登録', active: '対応中', resolved: '解決済み', none: '対応中の障害はありません。', noneResolved: '解決済みの障害はありません。',
    statuses: { investigating: '調査中', identified: '原因特定', monitoring: '経過観察', resolved: '解決' },
    published: 'ポータルに掲載', unpublished: '未掲載', linked: '紐付き {n} 件', openLinked: '未解決 {n} 件',
    name: '題名', symptoms: '症状（依頼者に表示）', workaround: '回避策（依頼者に表示）', group: '担当グループ', category: 'カテゴリ',
    publish: 'ポータルのホームに掲載する', save: '保存', create: '登録', created: '障害を登録しました。', saved: '障害を保存しました。',
    fromTicket: 'このチケットを最初の問い合わせとして紐付けます。',
    newOutage: '新しい障害', missing: 'この障害は表示できません。', readOnly: '担当グループの所属者と管理者だけが変更できます。',
    post: '経過を投稿', status: '状態', body: '経過', postPublic: '依頼者に公開する（掲載中ならポータルに表示）',
    reply: '紐付いた未解決のチケットに公開返信として送る', resolveTickets: '紐付いた未解決のチケットを解決にする',
    posted: '経過を投稿しました。', postedReply: '経過を投稿し、{replied} 件に返信しました。', postedResolve: '経過を投稿し、{replied} 件に返信、{resolved} 件を解決しました。',
    timeline: '経過', noUpdates: '経過はまだありません。', internal: '内部', replied: '返信 {n} 件', resolvedCount: '解決 {n} 件',
    tickets: '紐付いたチケット', noTickets: '紐付いたチケットはありません。', unlink: '外す', unlinked: '紐付けを外しました。',
    linkByNumber: 'チケット番号で紐付ける', ticketNumber: 'チケット番号（例：INC-0012）', link: '紐付ける', linkedDone: 'チケットを紐付けました。',
    notFound: 'その番号のチケットは見つかりません。', bySelf: '本人の報告', hidden: '（担当外）', merged: '統合済み',
    edit: '内容を編集', started: '発生', resolvedAt: '解決', updated: '更新',
    affected: '影響を受けています', reported: '報告済み（チケットを開く）', reportedDone: '報告を受け付けました。経過はこのチケットでお知らせします。',
    yourTicket: 'あなたのチケット',
  },
  en: {
    title: 'Outages',
    intro: 'Record an outage that affects many people and link the tickets about it. One update can send the same reply to every linked open ticket and, when it is fixed, resolve them all.',
    publicIntro: 'Current outages and their updates.',
    add: 'Record an outage', active: 'Active', resolved: 'Resolved', none: 'No active outages.', noneResolved: 'No resolved outages.',
    statuses: { investigating: 'Investigating', identified: 'Identified', monitoring: 'Monitoring', resolved: 'Resolved' },
    published: 'On the portal', unpublished: 'Not published', linked: '{n} linked', openLinked: '{n} open',
    name: 'Title', symptoms: 'Symptoms (shown to requesters)', workaround: 'Workaround (shown to requesters)', group: 'Support group', category: 'Category',
    publish: 'Show on the portal home', save: 'Save', create: 'Record', created: 'Outage recorded.', saved: 'Outage saved.',
    fromTicket: 'This ticket is linked as the first report.',
    newOutage: 'New outage', missing: 'This outage cannot be shown.', readOnly: 'Only members of the support group and administrators can change it.',
    post: 'Post an update', status: 'State', body: 'Update', postPublic: 'Public (shown on the portal when published)',
    reply: 'Send it as a public reply to every linked open ticket', resolveTickets: 'Resolve every linked open ticket',
    posted: 'Update posted.', postedReply: 'Update posted and sent to {replied} tickets.', postedResolve: 'Update posted: replied to {replied} and resolved {resolved} tickets.',
    timeline: 'Updates', noUpdates: 'No updates yet.', internal: 'Internal', replied: '{n} replied', resolvedCount: '{n} resolved',
    tickets: 'Linked tickets', noTickets: 'No linked tickets.', unlink: 'Unlink', unlinked: 'Ticket unlinked.',
    linkByNumber: 'Link a ticket by number', ticketNumber: 'Ticket number (e.g. INC-0012)', link: 'Link', linkedDone: 'Ticket linked.',
    notFound: 'No ticket has that number.', bySelf: 'Reported by the requester', hidden: '(another group)', merged: 'Merged',
    edit: 'Edit', started: 'Started', resolvedAt: 'Resolved', updated: 'Updated',
    affected: 'I am affected', reported: 'Reported (open your ticket)', reportedDone: 'Thanks. We will post updates on your ticket.',
    yourTicket: 'Your ticket',
  },
};

const lang = () => (getLanguage() === 'en' ? 'en' : 'ja');
function l(key, values) {
  let value = copy[lang()][key] ?? copy.ja[key] ?? key;
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.split('{' + name + '}').join(String(replacement));
  return value;
}
const statusText = (status) => l('statuses')[status] ?? status;
const statusTone = { investigating: 'open', identified: 'pending', monitoring: 'pending', resolved: 'resolved' };
const statusBadge = (status) => `<span class="badge ${statusTone[status] ?? ''}"><i></i>${e(statusText(status))}</span>`;
const categoryNames = { ja: { account: 'アカウント', device: '端末', network: 'ネットワーク', software: 'ソフトウェア', other: 'その他' },
  en: { account: 'Account', device: 'Device', network: 'Network', software: 'Software', other: 'Other' } };

function option(value, text, selected) {
  return `<option value="${e(value)}"${value === selected ? ' selected' : ''}>${e(text)}</option>`;
}

function outageRow(outage, active) {
  const facts = [l('linked', { n: outage.linked }), l('openLinked', { n: outage.openLinked })];
  return `<button type="button" class="row operation-row${active === outage.id ? ' active' : ''}" data-open="${e(outage.id)}" data-row-id="${e(outage.id)}" aria-controls="item-detail">
    <span class="normal" aria-hidden="true">${icon('alert')}</span>
    <span class="operation-info"><strong>${e(outage.title)}</strong>
      <span class="operation-state">${statusBadge(outage.status)} ${e(facts.join(' · '))}${outage.published ? ` · ${e(l('published'))}` : ''}</span>
      <small>${e(outage.groupName)} · ${e(l('started'))} ${time(outage.startedAt)}${outage.resolvedAt ? ` · ${e(l('resolvedAt'))} ${time(outage.resolvedAt)}` : ''}</small></span>
  </button>`;
}

function publicRow(outage, active) {
  return `<button type="button" class="row operation-row${active === outage.id ? ' active' : ''}" data-open="${e(outage.id)}" data-row-id="${e(outage.id)}" aria-controls="item-detail">
    <span class="normal" aria-hidden="true">${icon('alert')}</span>
    <span class="operation-info"><strong>${e(outage.title)}</strong>
      <span class="operation-state">${statusBadge(outage.status)}</span>
      <small>${e(l('started'))} ${time(outage.startedAt)}</small></span>
  </button>`;
}

function outageForm(outage, groups, from) {
  const isNew = !outage.id;
  return `<form id="outage-form" class="form-stack" data-id="${e(outage.id ?? '')}" data-version="${e(outage.version ?? '')}" data-from="${e(from ?? '')}">
    ${from ? `<p class="muted">${e(l('fromTicket'))}</p>` : ''}
    <label>${e(l('name'))}<input name="title" required maxlength="120" value="${e(outage.title ?? '')}"></label>
    <label>${e(l('symptoms'))}<textarea name="symptoms" maxlength="2000" rows="3">${e(outage.symptoms ?? '')}</textarea></label>
    <label>${e(l('workaround'))}<textarea name="workaround" maxlength="2000" rows="2">${e(outage.workaround ?? '')}</textarea></label>
    <div class="form-grid">
      <label>${e(l('group'))}<select name="groupId" required>${groups.map((group) => option(group.id, group.name, outage.groupId ?? '')).join('')}</select></label>
      <label>${e(l('category'))}<select name="category">${Object.entries(categoryNames[lang()]).map(([value, text]) => option(value, text, outage.category ?? 'software')).join('')}</select></label>
    </div>
    <label class="check"><input type="checkbox" name="published"${outage.published ? ' checked' : ''}> ${e(l('publish'))}</label>
    <p class="form-error" role="alert" hidden></p>
    <div class="form-actions"><button class="button primary">${e(l(isNew ? 'create' : 'save'))}</button></div>
  </form>`;
}

function postForm(outage) {
  return `<form id="outage-post" class="form-stack" data-id="${e(outage.id)}" data-version="${e(outage.version)}">
    <label>${e(l('status'))}<select name="status" data-outage-status>${Object.keys(copy.ja.statuses).map((status) => option(status, statusText(status), outage.status === 'resolved' ? 'resolved' : outage.status)).join('')}</select></label>
    <label>${e(l('body'))}<textarea name="body" required maxlength="4000" rows="3"></textarea></label>
    <label class="check"><input type="checkbox" name="public" checked> ${e(l('postPublic'))}</label>
    <label class="check"><input type="checkbox" name="replyToTickets"${outage.openLinked ? ' checked' : ''}> ${e(l('reply'))}（${e(l('openLinked', { n: outage.openLinked }))}）</label>
    <label class="check" data-resolve-option${outage.status === 'resolved' ? '' : ' hidden'}><input type="checkbox" name="resolveTickets"> ${e(l('resolveTickets'))}</label>
    <p class="form-error" role="alert" hidden></p>
    <div class="form-actions"><button class="button primary">${e(l('post'))}</button></div>
  </form>`;
}

function timeline(updates, staff) {
  if (!updates.length) return `<p class="muted">${e(l('noUpdates'))}</p>`;
  return `<ol class="plain-list outage-timeline">${updates.map((update) => `<li>
    <div>${statusBadge(update.status)} <small class="muted">${time(update.postedAt)}${staff && update.postedBy ? ` · ${e(update.postedBy)}` : ''}${staff && !update.public ? ` · ${e(l('internal'))}` : ''}${staff && update.replied ? ` · ${e(l('replied', { n: update.replied }))}` : ''}${staff && update.resolved ? ` · ${e(l('resolvedCount', { n: update.resolved }))}` : ''}</small></div>
    <p class="body-text">${e(update.body)}</p></li>`).join('')}</ol>`;
}

function ticketList(data) {
  const { outage, tickets } = data;
  const rows = tickets.length ? `<ul class="plain-list seat-list">${tickets.map((ticket) => `<li class="seat-row">
    <span><span class="seat-who">${ticket.canOpen ? `<a href="#tickets?id=${e(ticket.id)}">${number(ticket.number, ticket.kind)} ${e(ticket.title)}</a>` : `${number(ticket.number, ticket.kind)} ${e(l('hidden'))}`}
      ${badge(ticket.status)}</span>
      <small class="muted">${e(ticket.requester)} · ${e(ticket.group)}${ticket.source === 'requester' ? ` · ${e(l('bySelf'))}` : ''}${ticket.merged ? ` · ${e(l('merged'))}` : ''}</small></span>
    ${outage.canManage ? `<button type="button" class="button secondary" data-action="outage-unlink" data-outage="${e(outage.id)}" data-ticket="${e(ticket.id)}">${e(l('unlink'))}</button>` : ''}
  </li>`).join('')}</ul>` : `<p class="muted">${e(l('noTickets'))}</p>`;
  const link = outage.canManage ? `<form id="outage-link" class="filters" data-id="${e(outage.id)}">
      <label>${e(l('ticketNumber'))}<input name="number" required maxlength="12" autocomplete="off"></label>
      <button class="button secondary" type="submit">${e(l('link'))}</button>
      <p class="form-error" role="alert" hidden></p></form>` : '';
  return `${link}${rows}`;
}

function staffDetail(data) {
  const { outage } = data;
  return `<dl class="props">
      <dt>${e(l('status'))}</dt><dd>${statusBadge(outage.status)} ${e(outage.published ? l('published') : l('unpublished'))}</dd>
      <dt>${e(l('group'))}</dt><dd>${e(outage.groupName)}</dd>
      <dt>${e(l('started'))}</dt><dd>${time(outage.startedAt)}${outage.createdBy ? ` · ${e(outage.createdBy)}` : ''}</dd>
      ${outage.resolvedAt ? `<dt>${e(l('resolvedAt'))}</dt><dd>${time(outage.resolvedAt)}</dd>` : ''}
      ${outage.symptoms ? `<dt>${e(l('symptoms'))}</dt><dd class="body-text">${e(outage.symptoms)}</dd>` : ''}
      ${outage.workaround ? `<dt>${e(l('workaround'))}</dt><dd class="body-text">${e(outage.workaround)}</dd>` : ''}
    </dl>
    ${outage.canManage ? `<h3>${e(l('post'))}</h3>${postForm(outage)}` : `<p class="muted">${e(l('readOnly'))}</p>`}
    <h3>${e(l('tickets'))}（${e(outage.linked)}）</h3>${ticketList(data)}
    <h3>${e(l('timeline'))}</h3>${timeline(data.updates, true)}
    ${outage.canManage ? `<details><summary>${e(l('edit'))}</summary>${outageForm(outage, data.groups)}</details>` : ''}`;
}

function publicDetail(data) {
  const { outage } = data;
  const reportedLink = data.reportedTicketId
    ? `<a class="button secondary" href="#tickets?id=${e(data.reportedTicketId)}">${e(l('reported'))}</a>`
    : outage.status !== 'resolved' ? `<button type="button" class="button primary" data-action="outage-report" data-id="${e(outage.id)}">${e(l('affected'))}</button>` : '';
  return `<dl class="props"><dt>${e(l('status'))}</dt><dd>${statusBadge(outage.status)}</dd>
      <dt>${e(l('started'))}</dt><dd>${time(outage.startedAt)}</dd>
      ${outage.symptoms ? `<dt>${e(l('symptoms'))}</dt><dd class="body-text">${e(outage.symptoms)}</dd>` : ''}
      ${outage.workaround ? `<dt>${e(l('workaround'))}</dt><dd class="body-text">${e(outage.workaround)}</dd>` : ''}</dl>
    <div class="form-actions">${reportedLink}</div>
    <h3>${e(l('timeline'))}</h3>${timeline(data.updates, false)}`;
}

export async function render() {
  const { params, signal, user } = state;
  const staff = user.role === 'agent' || user.role === 'admin';
  const view = params.get('view') === 'resolved' ? 'resolved' : 'active';
  const id = params.get('id');
  const data = await api('outages' + (staff ? '?' + new URLSearchParams({ view }) : ''), { signal });
  if (signal.aborted) return null;
  if (id === 'new' && staff) {
    showDetail({ label: l('title'), id: 'new', ref: '', title: l('newOutage'),
      body: outageForm({ category: 'software', published: true }, data.groups, params.get('from')) });
  } else if (id) {
    try {
      const detail = await api('outages/' + encodeURIComponent(id), { signal });
      if (signal.aborted) return null;
      showDetail({ label: l('title'), id, ref: '', title: detail.outage.title, body: staff ? staffDetail(detail) : publicDetail(detail) });
    } catch (error) {
      if (error.status === 401) throw error;
      showDetailError({ label: l('title'), id, title: l('title'), error: Object.assign(new Error(l('missing')), { status: error.status ?? 404 }) });
    }
  }
  if (!staff) {
    return `<div class="page-heading"><div><h1>${e(l('title'))}</h1><p>${e(l('publicIntro'))}</p></div></div>
      <section class="card list">${data.outages.length ? data.outages.map((outage) => publicRow(outage, id)).join('') : empty(l('none'))}</section>`;
  }
  const tab = (name) => `<a href="#outages${name === 'active' ? '' : '?view=' + name}"${view === name ? ' aria-current="page"' : ''}>${e(l(name))}</a>`;
  return `<div class="page-heading"><div><h1>${e(l('title'))}</h1><p>${e(l('intro'))}</p></div>
      ${data.groups.length ? `<div class="form-actions"><a class="button primary" href="#outages?id=new" data-open="new">${e(l('add'))}</a></div>` : ''}</div>
    <nav class="tabs" aria-label="${e(l('title'))}">${tab('active')}${tab('resolved')}</nav>
    <section class="card list"><div class="card-heading"><h2>${e(l(view))}</h2></div>
      ${data.outages.length ? data.outages.map((outage) => outageRow(outage, id)).join('') : empty(l(view === 'active' ? 'none' : 'noneResolved'))}
    </section>`;
}

// Ticket numbers are shared by both kinds; a prefix must match the kind.
async function ticketByNumber(value) {
  const match = /^(?:(INC|REQ)-?)?0*(\d{1,7})$/.exec(String(value ?? '').trim().toUpperCase());
  if (!match) return null;
  const found = await api('tickets?' + new URLSearchParams({ q: match[2] }));
  return found.tickets.find((ticket) => Number(ticket.number) === Number(match[2])
    && (!match[1] || (ticket.kind === 'request' ? 'REQ' : 'INC') === match[1])) ?? null;
}

export function submitForm(form, values) {
  if (form.id === 'outage-form') {
    const id = form.dataset.id;
    const payload = {
      title: String(values.title ?? '').trim(), symptoms: values.symptoms ?? '', workaround: values.workaround ?? '',
      groupId: values.groupId, category: values.category, published: Boolean(form.querySelector('[name="published"]')?.checked),
    };
    if (!id) {
      submit(form, 'outages', 'POST', { ...payload, sourceTicketId: form.dataset.from || null }, async (result) => {
        await setHash('#outages?id=' + encodeURIComponent(result.targetId));
        notify(l('created'));
      });
    } else {
      submit(form, 'outages/' + encodeURIComponent(id), 'PATCH', { ...payload, version: Number(form.dataset.version) }, () => update(l('saved')));
    }
    return true;
  }
  if (form.id === 'outage-post') {
    const checked = (name) => Boolean(form.querySelector(`[name="${name}"]`)?.checked);
    const status = values.status;
    const isPublic = checked('public');
    submit(form, `outages/${encodeURIComponent(form.dataset.id)}/updates`, 'POST', {
      version: Number(form.dataset.version), status, body: values.body, public: isPublic,
      replyToTickets: isPublic && checked('replyToTickets'), resolveTickets: status === 'resolved' && checked('resolveTickets'),
    }, (result) => update(l(result.resolved ? 'postedResolve' : result.replied ? 'postedReply' : 'posted', result)));
    return true;
  }
  if (form.id === 'outage-link') {
    const errorSlot = form.querySelector('.form-error');
    void ticketByNumber(values.number).then((ticket) => {
      if (!ticket) {
        if (errorSlot) { errorSlot.textContent = l('notFound'); errorSlot.hidden = false; }
        return;
      }
      submit(form, `outages/${encodeURIComponent(form.dataset.id)}/tickets`, 'POST', { ticketId: ticket.id }, () => update(l('linkedDone')));
    }, (error) => notify(error.message));
    return true;
  }
  return false;
}

export function change(event) {
  const select = event.target;
  if (!select.matches?.('[data-outage-status]')) return false;
  const option = select.form?.querySelector('[data-resolve-option]');
  if (option) option.hidden = select.value !== 'resolved';
  return true;
}

export async function action(name, button) {
  if (name === 'outage-unlink') {
    button.disabled = true;
    try {
      await api(`outages/${encodeURIComponent(button.dataset.outage)}/tickets/${encodeURIComponent(button.dataset.ticket)}/unlink`, {
        method: 'POST', operation: crypto.randomUUID(), payload: {},
      });
      await update(l('unlinked'));
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
    return true;
  }
  if (name === 'outage-report') {
    button.disabled = true;
    try {
      const result = await api(`outages/${encodeURIComponent(button.dataset.id)}/report`, {
        method: 'POST', operation: crypto.randomUUID(), payload: {},
      });
      await setHash('#tickets?id=' + encodeURIComponent(result.targetId));
      notify(l('reportedDone'));
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
    return true;
  }
  return false;
}
