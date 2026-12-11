import { api, notify, sessionExpired, update } from '../core.js';
import { t } from '../ui.js';

// The server refuses anyone outside the ticket's group. A 409 means someone
// else accepted first: name them, then refresh.
export async function accept(button) {
  const id = encodeURIComponent(button.dataset.id);
  button.disabled = true;
  try {
    await api('tickets/' + id + '/accept', { method: 'POST', operation: crypto.randomUUID() });
    return update(t('チケットを引き受けました。'));
  } catch (error) {
    if (error.status === 401) return sessionExpired();
    if (error.status !== 409) {
      button.disabled = false;
      return notify(error.message);
    }
    const owner = (await api('tickets/' + id).catch(() => null))?.ticket?.assignee;
    return update(owner ? `${t('すでに担当者がいます')}: ${owner}` : error.message);
  }
}
