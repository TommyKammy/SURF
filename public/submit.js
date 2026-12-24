import { api, sessionExpired, showError, state } from './core.js';

const submissions = new WeakMap();

export async function submit(form, path, method, payload, done, failed) {
  const signal = state.signal;
  const fingerprint = JSON.stringify([method,path,payload]);
  const attempt = submissions.get(form) ?? { keys:new Map() };
  if (attempt.running) return;
  const operation = attempt.keys.get(fingerprint) ?? crypto.randomUUID();
  attempt.keys.set(fingerprint,operation);
  attempt.running = true;
  submissions.set(form,attempt);
  const buttons = form.querySelectorAll('button');
  buttons.forEach((button) => { button.disabled = true; });
  form.setAttribute('aria-busy','true');
  const errorSlot = form.querySelector('.form-error');
  if (errorSlot) errorSlot.hidden = true;
  try {
    const data = await api(path, { method, payload, operation, signal });
    if (!signal.aborted && form.isConnected) {
      form.dispatchEvent(new Event('surf-saved'));
      await done(data);
    }
    submissions.delete(form);
    return data;
  } catch (error) {
    failed?.(error);
    if (!signal.aborted && error.status === 401) return sessionExpired();
    if (!signal.aborted && form.isConnected) showError(form,error);
  } finally {
    attempt.running = false;
    form.removeAttribute('aria-busy');
    buttons.forEach((button) => { button.disabled = false; });
  }
}
