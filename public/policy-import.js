import { showError } from './core.js';
import { t } from './ui.js';

const drafts = new WeakMap();
const bodyLimit = 400000;
const fallback = '自動抽出できませんでした。UTF-8の本文ファイルを指定してください。';

function encode(bytes) {
  let binary = '';
  for (let i=0; i<bytes.length; i+=16384) binary += String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(binary);
}

function textError(text) {
  if (!text.trim()) return '本文が空です。';
  if (new TextEncoder().encode(text).byteLength > bodyLimit) return '本文は UTF-8 で400 KB以内にしてください。';
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text)) return '本文の制御文字を削除してください。';
}

export function importContent(form) {
  const draft = drafts.get(form);
  const f = form.elements;
  if (!draft?.content || draft.original !== f.original.files[0] || draft.transcript !== f.transcript.files[0]
    || (draft.auto && (!f.pdfChecked.checked || draft.review.pending()))) {
    showError(form, Error(t('本文プレビューを確認してください。')));
    return;
  }
  if (!draft.auto) return draft.content;
  const body = draft.review.body();
  const error = textError(body);
  if (error) { showError(form, Error(t(error))); return; }
  return { ...draft.content, body };
}

export function mountImport(form, routeSignal) {
  const f = form.elements;
  const panel = form.querySelector('.policy-extract');
  const status = panel.querySelector('[role=status]');
  const note = panel.querySelector('[data-pdf-note]');
  const progress = panel.querySelector('progress');
  const raw = form.querySelector('[data-pdf-raw]');
  const submit = form.querySelector('[type=submit]');
  const previewLabel = form.querySelector('[data-preview-label]');
  const originalLabel = previewLabel.textContent;
  const transcriptLabel = form.querySelector('[data-transcript-label]');
  const hint = form.querySelector('[data-pdf-help]');
  const errorSlot = form.querySelector('.form-error');
  const cancel = () => drafts.get(form)?.controller.abort();
  routeSignal.addEventListener('abort', cancel, { once:true });

  f.original.addEventListener('change', () => {
    f.transcript.value = '';
    prepare();
  });
  f.transcript.addEventListener('change', () => prepare());
  f.stopPdf.addEventListener('click', () => {
    cancel();
    status.textContent = t('抽出を中止しました。PDFを選び直すか、本文ファイルを指定してください。');
    f.stopPdf.hidden = progress.hidden = true;
  });
  async function prepare() {
    cancel();
    const original = f.original.files[0];
    const transcript = f.transcript.files[0];
    const companion = /\.(pdf|docx)$/i.test(original?.name);
    const pdf = /\.pdf$/i.test(original?.name);
    const auto = pdf && !transcript;
    const controller = new AbortController();
    const draft = { original, transcript, auto, controller };
    drafts.set(form, draft);
    const signal = controller.signal;
    const current = () => !signal.aborted && !routeSignal.aborted && form.isConnected;
    submit.disabled = true;
    f.transcript.required = companion;
    f.transcript.disabled = f.transcript.closest('label').hidden = !companion;
    hint.hidden = !pdf;
    transcriptLabel.textContent = t('抽出本文（UTF-8）');
    f.pdfChecked.checked = f.pdfChecked.required = false;
    f.pdfChecked.disabled = f.pdfChecked.closest('label').hidden = true;
    f.preview.value = '';
    f.preview.readOnly = true;
    previewLabel.textContent = originalLabel;
    raw.hidden = note.hidden = errorSlot.hidden = true;
    raw.open = false;
    raw.querySelector('pre').textContent = '';
    panel.hidden = progress.hidden = f.stopPdf.hidden = !auto;
    progress.removeAttribute('value');
    status.textContent = auto ? t('PDFを読み込んでいます…') : '';
    if (!original) return;
    const source = companion ? transcript : original;
    try {
      if (!original.size || original.size > 4*1024*1024 || source?.size > bodyLimit) {
        throw Error('ファイルが上限を超えています。');
      }
      if (!source && !auto) return;
      const bytes = new Uint8Array(await original.arrayBuffer());
      if (!current()) return;
      let body;
      if (auto) {
        const [{ extract }, { mountPageReview }] = await Promise.all([import('./policy-pdf.js'), import('./policy-page-review.js')]);
        if (!current()) return;
        // PDF.js transfers its input buffer. Keep the original intact for the approval request.
        const { pages } = await extract(bytes.slice(), 260, { signal, progress(number, count, method) {
          if (!current()) return;
          progress.max = count;
          progress.value = number - 1;
          status.textContent = t(method === 'ocr' ? '画像をOCRで読み取り中' : '文字を抽出中') + ' · ' + number + ' / ' + count;
        }});
        if (!current()) return;
        const scans = pages.filter(p => p.method === 'ocr').length;
        const empty = pages.filter(p => p.empty).map(p => p.number);
        status.textContent = t('初回抽出') + ' · ' + t('文字抽出') + ' ' + (pages.length-scans) + ' / OCR ' + scans;
        note.textContent = (empty.length ? t('読み取れなかったページ') + ' ' + empty.join(', ') + ' · ' : '')
          + t('画像の読み落としや誤認識がないか、原本と照合して本文を修正してください。');
        note.classList.toggle('policy-unreadable', !!empty.length);
        note.hidden = false;
        raw.querySelector('pre').textContent = pages.map(p => p.text).join('\n\n');
        raw.hidden = false;
        previewLabel.textContent = t('このページの本文（編集可）');
        draft.review = mountPageReview(form, bytes, pages, signal);
        f.preview.readOnly = false;
        f.pdfChecked.disabled = f.pdfChecked.closest('label').hidden = false;
        f.pdfChecked.required = true;
        transcriptLabel.textContent = t('別の本文ファイルを使う（UTF-8・任意）');
        f.transcript.required = false;
      } else {
        const input = companion ? await source.arrayBuffer() : bytes;
        if (!current()) return;
        body = new TextDecoder('utf-8', { fatal:true }).decode(input);
        if (!body.trim()) throw Error('本文が空です。');
      }
      if (!auto) f.preview.value = body;
      draft.content = { filename:original.name, bytes:encode(bytes), ...(companion && !auto ? { body } : {}) };
      submit.disabled = false;
    } catch (error) {
      if (!current()) return;
      if (auto) {
        const reason = ['自動抽出は30ページまでです。','コピー制限付きのPDFです。','描画サイズが範囲外です。',
          'ファイルが上限を超えています。','本文は UTF-8 で400 KB以内にしてください。','本文が空です。','PDFの処理がタイムアウトしました。'];
        status.textContent = (reason.includes(error.message) ? t(error.message) + ' ' : '') + t(fallback);
      } else {
        showError(form, Error(t(error instanceof TypeError ? 'UTF-8 の本文を指定してください。' : error.message)));
      }
    } finally {
      if (current()) f.stopPdf.hidden = progress.hidden = true;
    }
  }
}
