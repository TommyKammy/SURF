import { api, openDialog, update } from '../core.js';
import { submit } from '../submit.js';
import { createArticleSuggestionController } from '../article-suggestions.js';
import { escape as e, icon, loadTranslations, t } from '../ui.js';

// Loaded on the first keystroke or action on the requester home, so the
// home's first paint carries none of it.
let controller = null;

// Hits are one list (the suggestion controller keeps arrays): articles first,
// then services, each tagged with what opening it does.
function results(target, hits, term) {
  target.innerHTML = `<ul class="portal-hits">${hits.map((hit) => hit.item_id
    ? `<li><a href="#catalog?id=${e(hit.item_id)}">${icon('inbox')}<span><strong>${e(hit.title)}</strong><small>${e(hit.summary)}</small></span><em>${e(t('申請する'))}</em></a></li>`
    : `<li><a href="#knowledge?id=${e(hit.id)}">${icon('book')}<span><strong>${e(hit.title)}</strong><small>${e(hit.category)}</small></span><em>${e(t('読む'))}</em></a></li>`).join('')}
    </ul><button type="button" class="portal-new" data-action="portal-ask" data-term="${e(term)}">${icon('plus')}
      <span>${hits.length ? e(t('解決しない場合は、')) : ''}${e(t('「{name}」について問い合わせる').replace('{name}', () => term))}</span>${icon('arrow')}</button>`;
}

export function search(input) {
  const target = input.closest('.portal-ask')?.querySelector('[data-portal-results]');
  if (!target) return;
  if (!controller || !document.contains(controller.target)) {
    controller?.destroy();
    let services = null;
    controller = createArticleSuggestionController({
      load: async (term, signal) => {
        const catalog = services ?? api('catalog', { signal }).then(data => data.items ?? []);
        const needle = term.toLowerCase();
        const [found, items] = await Promise.all([
          api('articles?' + new URLSearchParams({ q: term, mode: 'suggest', limit: '3' }), { signal }),
          catalog,
        ]);
        if (!signal.aborted) services = items;
        return [...(found.articles ?? []).slice(0, 3),
          ...items.filter((item) => `${item.title} ${item.summary}`.toLowerCase().includes(needle)).slice(0, 2)];
      },
      render: (found, term) => { if (target.isConnected) results(target, found, term); },
      clear: () => { if (target.isConnected) target.replaceChildren(); },
    });
    controller.target = target;
  }
  controller.update(input.value.slice(0, 100));
}

// "I am affected" on an outage banner (routes/outages.js reports it).
export async function report(button) {
  return (await import('../routes/outages.js')).action('outage-report', button);
}

export function answer(button) {
  const row = button.closest('.portal-request');
  openDialog(t('回答する'), `<form id="portal-answer" class="form-stack" data-id="${e(button.dataset.id)}">
    <p class="muted">${row?.querySelector('p')?.innerHTML ?? ''}</p>
    <label>${e(t('回答'))}<textarea name="body" rows="5" required maxlength="8000" data-submit-shortcut></textarea></label>
    <p class="form-error" role="alert" hidden></p>
    <div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button>
      <button class="button primary">${e(t('送信'))}</button></div></form>`);
}

export function send(form, values) {
  // As on ticket detail, an unchanged retry must reuse the original operation.
  return submit(form, 'tickets/' + encodeURIComponent(form.dataset.id) + '/replies', 'POST',
    { body: values.body, visibility: 'public' }, () => {
      form.closest('dialog')?.close();
      return update(t('回答を送信しました。'));
    });
}

export async function action(name, button) {
  if (!button.isConnected) return;
  if (name === 'topic-search') {
    const input = document.querySelector('#portal-search input');
    input.value = button.value;
    input.focus();
    input.dispatchEvent(new Event('input',{ bubbles: true }));
    return;
  }
  if (name === 'portal-answer') return answer(button);
  if (name === 'outage-report') return report(button);
  if (name !== 'portal-ask') return false;
  await loadTranslations(['tickets']);
  if (!button.isConnected) return;
  const { openTicketDialog } = await import('../routes/tickets.js');
  return openTicketDialog({ title: button.dataset.term });
}
