import { t } from './ui.js';

// Route guidance arrives as lines so the server can explain several causes.
// Translate each line with the screen dictionary, then keep one readable
// sentence on the inline form error. Other failures keep their message.
export function requestFailed(error) {
  if (error?.code !== 'ROUTE_UNAVAILABLE') return;
  error.message = String(error.message ?? '').split('\n').map((line) => t(line)).join(' ');
}
