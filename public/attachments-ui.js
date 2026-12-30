/**
 * Lazy-loaded attachment panel for the ticket/request detail view.
 *
 * The shell should import this module only when a detail pane is opened:
 *   const { mountAttachments } = await import('./attachments-ui.js');
 *   mountAttachments(detailPane.querySelector('.detail-body'), {
 *     targetType: 'ticket', targetId: ticket.id, user, signal, notify,
 *   });
 *
 * Nothing runs at import time. mountAttachments() appends one section, keeps
 * its own event listeners for the lifetime of that section, and replaces any
 * previous mount on the same root.
 */
import { escape as e, failure, send, t } from './ui.js';

const mounts = new WeakMap();
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

const statusLabels = {
  pending: '検査待ち',
  approved: '取得可能',
  rejected: '拒否',
};
const holdLabels = {
  scanner_unavailable: '検査サービスを利用できないため保留しています。返信はそのまま行えます。',
  scanner_error: '検査処理でエラーが発生したため保留しています。再試行できます。',
  promotion_failed: '検査後の保存に失敗したため保留しています。再試行できます。',
  staging_missing: '隔離領域のファイルが見つかりません。再添付してください。',
  manual_review: '担当者による確認待ちです。',
};
const rejectionLabels = {
  signature_mismatch: 'ファイル形式と内容が一致しません。',
  invalid_utf8: 'テキストを UTF-8 として読み取れません。',
  binary_text: 'テキストにバイナリデータが含まれています。',
  malware_signature: '合成の検査で危険なパターンを検出しました。',
  active_pdf_content: 'PDF に実行可能な内容が含まれています。',
  staging_hash_mismatch: '隔離後のファイルが変更されたため破棄しました。',
  empty_file: '空のファイルです。',
  too_large: 'サイズ上限を超えています。',
};

function mergeSignals(...signals) {
  const list = signals.filter(Boolean);
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const signal of list) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', abort, { once: true });
  }
  controller.signal.addEventListener('abort', () => {
    for (const signal of list) signal.removeEventListener('abort', abort);
  }, { once: true });
  return controller.signal;
}

async function jsonApi(path, { method = 'GET', signal, operation } = {}) {
  const headers = {};
  if (operation) headers['idempotency-key'] = operation;
  const response = await send('/api/v1/' + path, {
    method, headers, signal, cache: 'no-store', credentials: 'same-origin',
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) {
    const error = new Error(failure(data?.message, response.status));
    error.status = response.status;
    error.code = data?.code;
    throw error;
  }
  return data;
}

function collection(targetType) {
  return targetType === 'request' ? 'requests' : 'tickets';
}

function basePath(data) {
  return `${collection(data.targetType)}/${encodeURIComponent(data.targetId)}/attachments`;
}

function bytesLabel(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

function fileTypeFor(file, policy) {
  const name = String(file.name ?? '').toLowerCase();
  const dot = name.lastIndexOf('.');
  const extension = dot >= 0 ? name.slice(dot) : '';
  const rules = policy?.allowed_types ?? [];
  const rule = rules.find((entry) => (entry.extensions ?? []).includes(extension));
  return rule ? { extension, contentType: rule.content_type } : null;
}

function validateFile(file, policy) {
  if (!file || !file.size) return { error: t('空のファイルは添付できません。') };
  if (file.size > (policy?.max_bytes ?? 0)) {
    return { error: `${t('ファイルサイズの上限は')} ${bytesLabel(policy.max_bytes)} ${t('です。')}` };
  }
  const type = fileTypeFor(file, policy);
  if (!type) {
    const allowed = (policy?.allowed_types ?? []).flatMap((entry) => entry.extensions ?? []).join(' ');
    return { error: `${t('添付できる形式は')} ${allowed} ${t('です。')}` };
  }
  return type;
}

function statusBadge(attachment) {
  const tone = attachment.status === 'approved' ? 'resolved'
    : attachment.status === 'rejected' ? 'rejected' : 'pending';
  return `<span class="badge ${tone}"><i></i>${e(t(statusLabels[attachment.status] ?? attachment.status))}</span>`;
}

function attachmentRow(attachment, data, user) {
  const labels = [];
  labels.push(`<span class="badge ${attachment.visibility === 'private' ? 'closed' : 'open'}">${e(t(attachment.visibility === 'private' ? '非公開' : '公開'))}</span>`);
  labels.push(statusBadge(attachment));
  const canRetry = !user?.approval_only && attachment.status === 'pending' &&
    (data.can_manage || attachment.uploader_id === user?.id);
  const note = attachment.status === 'rejected'
    ? (rejectionLabels[attachment.rejection_reason] ?? attachment.rejection_reason ?? '')
    : attachment.status === 'pending'
      ? (holdLabels[attachment.hold_reason] ?? '')
      : '';
  return `<li data-attachment-id="${e(attachment.id)}">
    <div><strong>${e(attachment.filename)}</strong> ${labels.join(' ')}
      <small class="muted">${e(bytesLabel(attachment.byte_size))} · ${e(attachment.uploader ?? '')} · ${e(attachment.created_at ?? '')}</small>
      ${note ? `<p class="muted">${e(t(note))}</p>` : ''}
    </div>
    <div class="tools">
      ${attachment.status === 'approved' ? `<button class="button secondary" type="button" data-attachment-download="${e(attachment.id)}">${e(t('ダウンロード'))}</button>` : ''}
      ${canRetry ? `<button class="button secondary" type="button" data-attachment-inspect="${e(attachment.id)}">${e(t('検査を再試行'))}</button>` : ''}
    </div>
  </li>`;
}

export function attachmentPanelHtml(data, user) {
  const policy = data.policy ?? {};
  const accept = (policy.allowed_types ?? []).flatMap((entry) => entry.extensions ?? []).join(',');
  const usage = data.usage ?? { count: 0, bytes: 0 };
  const canPrivate = Boolean(data.can_manage);
  return `<section class="section attachment-section" data-attachment-panel>
    <h3>${e(t('添付ファイル'))} <span class="muted">${e(usage.count ?? 0)} / ${e(policy.max_per_target ?? 0)} · ${e(bytesLabel(usage.bytes ?? 0))}</span></h3>
    <p class="muted">${e(t('隔離領域で検査し、合格した同じバイト列だけを取得できます。ダウンロードリンクは短時間で失効します。'))}</p>
    ${user?.approval_only ? '<p class="form-error" role="alert" hidden></p>' : `<form class="form-stack" data-attachment-upload>
      <label>${e(t('ローカルファイルを追加'))}
        <input type="file" name="file" accept="${e(accept)}" required>
      </label>
      ${canPrivate ? `<label>${e(t('公開範囲'))}
        <select name="visibility">
          <option value="public">${e(t('依頼者に公開する添付'))}</option>
          <option value="private">${e(t('担当者のみの非公開添付'))}</option>
        </select></label>` : `<input type="hidden" name="visibility" value="public">`}
      <p class="muted">${e(t('上限'))}: ${e(bytesLabel(policy.max_bytes ?? 0))} · ${e(t('形式'))}: ${e(accept)}</p>
      <p class="form-error" role="alert" hidden></p>
      <p class="muted" data-attachment-progress aria-live="polite"></p>
      <div class="form-actions"><button class="button secondary" type="submit">${e(t('添付する'))}</button></div>
    </form>`}
    ${(data.attachments ?? []).length
      ? `<ul class="request-list attachment-list">${data.attachments.map((attachment) => attachmentRow(attachment, data, user)).join('')}</ul>`
      : `<p class="empty">${e(t('添付ファイルはありません。'))}</p>`}
  </section>`;
}

function showError(panel, error) {
  const slot = panel.querySelector('.form-error');
  if (!slot) return;
  slot.textContent = error?.message ?? String(error);
  slot.hidden = false;
}

function clearError(panel) {
  const slot = panel.querySelector('.form-error');
  if (slot) {
    slot.textContent = '';
    slot.hidden = true;
  }
}

async function uploadFile(panel, data, file, visibility, signal) {
  const progress = panel.querySelector('[data-attachment-progress]');
  const target = fileTypeFor(file, data.policy);
  if (!target) throw new Error(t('添付できる形式ではありません。'));
  if (progress) progress.textContent = t('隔離領域へ送信しています…');
  const query = new URLSearchParams({ filename: file.name, visibility });
  const response = await send(`/api/v1/${basePath(data)}?${query}`, {
    method: 'POST',
    credentials: 'same-origin',
    signal,
    headers: {
      'content-type': target.contentType,
      'idempotency-key': crypto.randomUUID(),
    },
    body: file,
  });
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  if (!response.ok) {
    const error = new Error(failure(body?.message || (response.status ? '添付を保存できませんでした。' : ''), response.status));
    error.status = response.status;
    error.code = body?.code;
    throw error;
  }
  if (progress) {
    progress.textContent = body?.attachment?.status === 'approved'
      ? t('検査が完了しました。') : t('検査待ちとして保留しました。返信はそのまま行えます。');
  }
  return body;
}

export async function mountAttachments(root, context = {}) {
  if (!root) return null;
  const previous = mounts.get(root);
  previous?.controller.abort();
  previous?.panel?.remove();

  const controller = new AbortController();
  const signal = mergeSignals(context.signal, controller.signal);
  const targetType = context.targetType === 'request' ? 'request' : 'ticket';
  const targetId = context.targetId;
  if (!uuid.test(String(targetId ?? ''))) return null;

  const panel = document.createElement('section');
  panel.className = 'section attachment-section';
  panel.setAttribute('data-attachment-panel', '');
  root.append(panel);
  const state = {
    controller, panel, targetType, targetId,
    signal, user: context.user, notify: context.notify ?? (() => {}),
    refresh: null,
  };
  mounts.set(root, state);

  const data = {
    targetType, targetId,
    attachments: [], policy: {},
    usage: { count: 0, bytes: 0 },
    can_manage: Boolean(context.canManage),
  };
  const load = async () => {
    const current = await jsonApi(basePath(data), { signal });
    Object.assign(data, current, { targetType, targetId });
    if (signal.aborted) return;
    panel.innerHTML = attachmentPanelHtml(data, context.user);
    clearError(panel);
  };
  const refresh = async () => {
    try {
      await load();
    } catch (error) {
      if (signal.aborted) return;
      panel.innerHTML = `<section class="section attachment-section"><h3>${e(t('添付ファイル'))}</h3>
        <p class="form-error" role="alert">${e(error.message)}</p></section>`;
    }
  };
  state.refresh = refresh;

  const onClick = async (event) => {
    const download = event.target.closest('[data-attachment-download]');
    if (download) {
      event.preventDefault();
      download.disabled = true;
      try {
        const response = await jsonApi(`${basePath(data)}/${encodeURIComponent(download.dataset.attachmentDownload)}/download`, {
          method: 'POST', signal,
        });
        const anchor = document.createElement('a');
        anchor.href = response.download.url;
        anchor.download = response.download.attachment?.filename ?? '';
        anchor.rel = 'noopener';
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        state.notify(t('短時間有効なダウンロードを開始しました。'));
      } catch (error) {
        showError(panel, error);
        state.notify(error.message);
      } finally {
        download.disabled = false;
      }
      return;
    }
    const inspect = event.target.closest('[data-attachment-inspect]');
    if (inspect) {
      event.preventDefault();
      inspect.disabled = true;
      try {
        const response = await jsonApi(`${basePath(data)}/${encodeURIComponent(inspect.dataset.attachmentInspect)}/inspect`, {
          method: 'POST', operation: crypto.randomUUID(), signal,
        });
        state.notify(response.attachment?.status === 'approved'
          ? t('検査が完了しました。') : t('検査結果を更新しました。'));
        await refresh();
      } catch (error) {
        showError(panel, error);
        state.notify(error.message);
      } finally {
        inspect.disabled = false;
      }
    }
  };

  const onSubmit = async (event) => {
    const form = event.target.closest('[data-attachment-upload]');
    if (!form || !panel.contains(form)) return;
    event.preventDefault();
    event.stopPropagation();
    clearError(panel);
    const values = new FormData(form);
    const file = values.get('file');
    if (!(file instanceof File)) {
      showError(panel, new Error(t('ファイルを選択してください。')));
      return;
    }
    const checked = validateFile(file, data.policy);
    if (checked.error) {
      showError(panel, new Error(checked.error));
      return;
    }
    const button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      const result = await uploadFile(panel, data, file, String(values.get('visibility') ?? 'public'), signal);
      state.notify(result.attachment?.status === 'approved'
        ? t('添付ファイルを追加しました。') : t('添付ファイルを検査待ちとして追加しました。'));
      await refresh();
    } catch (error) {
      showError(panel, error);
      state.notify(error.message);
    } finally {
      if (button) button.disabled = false;
    }
  };

  const options = { signal };
  panel.addEventListener('click', onClick, options);
  panel.addEventListener('submit', onSubmit, options);
  await refresh();
  return {
    refresh,
    unmount: () => {
      controller.abort();
      panel.remove();
    },
  };
}

export function mountTicketAttachments(root, ticketId, context = {}) {
  return mountAttachments(root, { ...context, targetType: 'ticket', targetId: ticketId });
}

export function mountRequestAttachments(root, requestId, context = {}) {
  return mountAttachments(root, { ...context, targetType: 'request', targetId: requestId });
}

export function unmountAttachments(root) {
  const state = mounts.get(root);
  state?.controller.abort();
  state?.panel?.remove();
  mounts.delete(root);
}
