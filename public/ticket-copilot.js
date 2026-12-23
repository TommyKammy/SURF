// Read-only staff copilot card. Loaded lazily for a staff ticket detail.
// Suggestions never post, change visibility or call an external provider.
import { api, notify, sessionExpired, state } from './core.js';
import { escape as e, number, t } from './ui.js';

const channels = { portal: 'ポータル', email: 'メール', teams: 'Teams', phone: '電話', chat: 'チャット', visit: '来訪' };

function channelLabel(value) {
  return channels[value] ? t(channels[value]) : t('その他');
}

function speakerLabel(value) {
  if (value === 'requester') return t('依頼者');
  if (value === 'staff') return t('担当者');
  return '—';
}

function badge(label, count) {
  return `<span class="copilot-badge">${e(t(label))} ${e(count)}</span>`;
}

function render(data) {
  const summary = data.summary ?? {};
  const articles = Array.isArray(data.articles) ? data.articles : [];
  const policies = Array.isArray(data.policies) ? data.policies : [];
  const similar = Array.isArray(data.similarTickets) ? data.similarTickets : [];
  const questions = Array.isArray(data.questions) ? data.questions : [];
  const open = Boolean(articles.length || policies.length || similar.length || questions.length || summary.caution);
  const badges = [
    badge('記事', articles.length),
    badge('類似解決', similar.length),
    badge('規程', policies.length),
    summary.caution ? `<span class="copilot-badge caution">${e(t('要注意'))}</span>` : '',
  ].join('');
  const meta = `<p class="copilot-meta muted">${e(t('チャネル'))}: ${e(channelLabel(summary.channel))} · ${e(t('アプリ'))}: ${e(summary.application ?? '—')} · ${e(t('最後の発言'))}: ${e(speakerLabel(summary.lastSpeaker))}</p>`;
  const caution = summary.caution ? `<p class="copilot-caution" role="note">${e(summary.caution)}</p>` : '';
  const articleList = articles.length ? `<section class="copilot-section">
    <h3>${e(t('関連ナレッジ記事'))}</h3>
    <ul class="copilot-list">${articles.map((article, index) => `<li class="copilot-item">
      <div class="copilot-item-head"><a href="#knowledge?id=${e(encodeURIComponent(article.id))}&version=${e(article.version)}">${e(article.title)} <small>v${e(article.version)}</small></a></div>
      ${article.excerpt ? `<p class="copilot-excerpt">${e(article.excerpt)}</p>` : ''}
      <button type="button" class="button secondary" data-copilot-insert-article="${index}">${e(t('引用して返信欄に挿入'))}</button>
    </li>`).join('')}</ul>
  </section>` : '';
  const similarList = similar.length ? `<section class="copilot-section">
    <h3>${e(t('類似の解決済みチケット'))}</h3>
    <ul class="copilot-list">${similar.map((ticket) => `<li class="copilot-item">
      <div class="copilot-item-head"><a href="#tickets?id=${e(encodeURIComponent(ticket.id))}">${e(number(ticket.number, ticket.kind))}</a> <span>${e(ticket.title)}</span></div>
      ${ticket.resolutionExcerpt ? `<p class="copilot-excerpt">${e(ticket.resolutionExcerpt)}</p>` : ''}
    </li>`).join('')}</ul>
  </section>` : '';
  const policyList = policies.length ? `<section class="copilot-section">
    <h3>${e(t('関連する社内規程'))}</h3>
    <ul class="copilot-list">${policies.map((policy) => `<li class="copilot-item">
      <div class="copilot-item-head"><strong>${e(policy.code)} · ${e(policy.title)}</strong></div>
      ${policy.quote ? `<p class="copilot-excerpt">${e(policy.quote)}</p>` : ''}
      <a href="#policies/${e(encodeURIComponent(policy.id))}?view=search&clause=${e(policy.ordinal)}">${e(t('原文を確認'))}</a>
    </li>`).join('')}</ul>
  </section>` : '';
  const questionList = questions.length ? `<section class="copilot-section">
    <h3>${e(t('確認質問案'))}</h3>
    <ul class="copilot-list">${questions.map((question, index) => `<li class="copilot-item">
      <p class="copilot-question">${e(question)}</p>
      <button type="button" class="button secondary" data-copilot-insert-question="${index}">${e(t('返信欄に挿入'))}</button>
    </li>`).join('')}</ul>
  </section>` : '';
  const body = articleList + similarList + policyList + questionList
    || `<p class="muted">${e(t('このチケットに利用できる提案はありません。'))}</p>`;
  return `<details class="copilot-card"${open ? ' open' : ''}>
    <summary class="copilot-summary"><strong>${e(t('コパイロット支援'))}</strong><span class="copilot-badges">${badges}</span></summary>
    <div class="copilot-body">${meta}${caution}${body}</div>
  </details>`;
}

function replyFormFor(host) {
  return host.closest('[data-ticket-conversation]')?.querySelector('#reply') ?? null;
}

function insertArticle(host, article) {
  const form = replyFormFor(host);
  if (!form) return notify(t('返信欄を表示できません。'));
  const visibility = form.querySelector('input[name="visibility"]:checked')?.value ?? 'public';
  if (visibility !== 'public') return notify(t('公開返信を選択してから挿入してください。'));
  const body = form.elements.body;
  if (!body) return;
  if (form.dataset.assistId || String(body.value ?? '').trim()) {
    notify(t('作成中の返信があるため上書きできません。'));
    return;
  }
  if (String(article.body ?? '').length > 8000) {
    notify(t('8000文字を超えるため返信欄に挿入できません。記事を開いて必要な箇所を引用してください。'));
    return;
  }
  const select = form.querySelector('[data-ticket-citation]') ?? form.elements.citation;
  if (select) {
    const value = `${article.id}:${article.version}`;
    if (![...select.options].some((option) => option.value === value)) {
      select.add(new Option(`${article.title} v${article.version}`, value));
    }
    select.value = value;
    select.dataset.citationTouched = '1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
  body.value = article.body;
  body.dispatchEvent(new Event('input', { bubbles: true }));
  body.focus();
  notify(t('記事を挿入しました。送信前に内容と引用を確認してください。'));
}

function insertQuestion(host, question) {
  const form = replyFormFor(host);
  if (!form) return notify(t('返信欄を表示できません。'));
  const visibility = form.querySelector('input[name="visibility"]:checked')?.value ?? 'public';
  if (visibility !== 'public') return notify(t('公開返信を選択してから挿入してください。'));
  const body = form.elements.body;
  if (!body) return;
  if (form.dataset.assistId) return notify(t('作成中の返信があるため上書きできません。'));
  const current = String(body.value ?? '');
  const next = current.trim() ? current.replace(/\s+$/u, '') + '\n' + question : question;
  if (next.length > 8000) return notify(t('返信が8000文字を超えるため挿入できません。'));
  body.value = next;
  body.dispatchEvent(new Event('input', { bubbles: true }));
  body.focus();
  notify(t('質問を返信欄に挿入しました。'));
}

export function mountCopilot(host, ticketId, signal, isCurrent) {
  const active = () => !signal.aborted && isCurrent() && host.isConnected && state.current?.id === ticketId;
  let data = null;
  host.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || !active() || !data) return;
    if (button.dataset.copilotInsertArticle !== undefined) {
      const article = data.articles?.[Number(button.dataset.copilotInsertArticle)];
      if (article) insertArticle(host, article);
      return;
    }
    if (button.dataset.copilotInsertQuestion !== undefined) {
      const question = data.questions?.[Number(button.dataset.copilotInsertQuestion)];
      if (question) insertQuestion(host, question);
    }
  }, { signal });
  api(`tickets/${encodeURIComponent(ticketId)}/copilot`, { signal }).then((result) => {
    if (!active()) return;
    data = result;
    host.innerHTML = render(result);
    host.hidden = false;
  }).catch((error) => {
    if (!active()) return;
    if (error?.status === 401) return sessionExpired();
    if ([403, 404].includes(error?.status)) {
      host.hidden = true;
      return;
    }
    host.innerHTML = `<p class="muted" role="status">${e(t('コパイロット支援を読み込めませんでした。'))}</p>`;
    host.hidden = false;
  });
}
