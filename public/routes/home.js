import { api, state } from '../core.js';
import { loadTranslationPart, loadTranslations } from '../ui.js';

// Each role's home view is imported only for that role.
function today() {
  const from = new Date();
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setDate(to.getDate() + 1);
  return new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
}

export async function render() {
  const signal = state.signal;
  const staff = state.user.role !== 'requester';
  const [data, view] = await Promise.all([
    api(staff ? 'home/today?' + today() : 'home/portal', { signal }),
    import(staff ? '../views/today.js' : '../views/portal.js'),
    loadTranslationPart(staff ? 'today' : 'portal'),
  ]);
  return signal.aborted || signal !== state.signal ? null : staff ? view.today(data) : view.portal(data);
}

const portal = () => import('../views/portal-search.js');

// Staff counts band, after the page and not awaited (the shell keeps the
// page busy until mount returns), as in the ticket list.
export function mount() {
  const band = document.querySelector('#main .today-band'), { signal } = state;
  if (band) void api('tickets/views?groupId=' + encodeURIComponent(band.dataset.group), { signal }).then(({ views }) => {
    if (!signal.aborted) for (const slot of band.querySelectorAll('[data-view-count]')) slot.textContent = views[slot.dataset.viewCount] ?? '—';
  }, () => {});
}

export function input(event) {
  if (event.target.form?.id === 'portal-search') void portal().then((module) => module.search(event.target));
}

export async function submitForm(form, values) {
  if (form.id === 'portal-answer') return (await portal()).send(form, values);
  if (form.id === 'portal-search' && values.q?.trim()) location.hash = '#knowledge?' + new URLSearchParams({ q: values.q.trim() });
}

export async function action(name, button) {
  if (name === 'home-accept') return (await import('../views/today-accept.js')).accept(button);
  if (name === 'portal-answer' || name === 'outage-report') return (await portal())[name.slice(7)](button);
  if (name !== 'portal-ask') return false;
  await loadTranslations(['tickets']);
  if (!button.isConnected) return;
  const { openTicketDialog } = await import('./tickets.js');
  return openTicketDialog({ title: button.dataset.term });
}
