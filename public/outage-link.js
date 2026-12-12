// Linking a ticket to an outage from the ticket detail (#tickets). Loaded on
// first use: the active outages are fetched only when the control opens.
import { api, notify, update } from './core.js';
import { escape as e, t } from './ui.js';

export async function action(name, button) {
  if (name === 'outage-link-open') {
    const slot = button.closest('[data-outage-slot]');
    if (!slot) return true;
    button.disabled = true;
    try {
      const { outages } = await api('outages?view=active');
      const choices = outages.filter((outage) => outage.canManage);
      slot.innerHTML = choices.length
        ? `<span class="outage-pick"><select data-outage-choice aria-label="${e(t('障害'))}">${choices.map((outage) =>
            `<option value="${e(outage.id)}">${e(outage.title)}</option>`).join('')}</select>
          <button type="button" class="linkbtn" data-action="outage-link-confirm" data-ticket="${e(button.dataset.ticket)}">${e(t('紐付ける'))}</button></span>`
        : `${e(t('対応中の障害はありません。'))} <a href="#outages?id=new&from=${e(button.dataset.ticket)}">${e(t('障害を登録'))}</a>`;
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
      button.disabled = false;
    }
    return true;
  }
  if (name === 'outage-link-confirm') {
    const select = button.closest('[data-outage-slot]')?.querySelector('[data-outage-choice]');
    if (!select) return true;
    button.disabled = true;
    try {
      await api(`outages/${encodeURIComponent(select.value)}/tickets`, {
        method: 'POST', operation: crypto.randomUUID(), payload: { ticketId: button.dataset.ticket },
      });
      await update(t('障害に紐付けました。'));
    } catch (error) {
      if (error.status === 401) throw error;
      notify(error.message);
      if (button.isConnected) button.disabled = false;
    }
    return true;
  }
  return false;
}
