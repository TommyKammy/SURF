import { escape as e, t, time } from '../ui.js';

// Business minutes as h:mm, a countdown that does not round to days.
function clock(minutes) {
  const value = Math.max(0, Math.round(Number(minutes) || 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

function dueState(due) {
  if (due.completedAt) return 'done';
  if (due.status === 'overdue') return 'overdue';
  if (due.paused) return 'paused';
  return due.soon ? 'soon' : 'running';
}

// One deadline as a state and words, shared by lists, detail and home.
export function dueLabel(due) {
  const state = dueState(due);
  const text = {
    done: t(due.status === 'missed' ? '期限超過で完了' : '期限内に完了'),
    overdue: `${t('超過')} ${clock(due.overdueMinutes)}`,
    paused: t('停止中'),
    soon: `${t('残り')} ${clock(due.remainingMinutes)}`,
    running: `${t('残り')} ${clock(due.remainingMinutes)}`,
  }[state];
  return { state, text };
}

// Words carry the state; the bar of used target time only repeats them.
export function dueCell(ticket) {
  const due = ticket?.due;
  if (!due || typeof due !== 'object' || Array.isArray(due) || !due.dueAt) {
    return `<td class="due-cell" data-due="none"><span class="due-time muted">${e(t('期限なし'))}</span></td>`;
  }
  const { state, text } = dueLabel(due);
  const used = Number(due.usedMinutes);
  const total = Number(due.targetMinutes);
  const share = state === 'overdue' ? 100 : Math.min(100, Math.round((used / total) * 100));
  const bar = state !== 'done' && total > 0 && Number.isFinite(share)
    ? `<progress max="100" value="${share}" aria-hidden="true"></progress>` : '';
  const target = due.target === 'resolution' ? '解決期限' : '応答期限';
  return `<td class="due-cell" data-due="${state}"><span class="due-time">${e(text)}</span>${bar}<small>${e(t(target))} ${time(due.dueAt)}</small></td>`;
}

