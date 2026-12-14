// Lazy-loaded by the policy editor and the synthetic benchmark. Callers must review every page before using the text.
import { uncertainWords } from './policy-ocr-checks.js';
import { getDocument, GlobalWorkerOptions, OPS, PermissionFlag } from '/policy-ocr/pdf/build/pdf.min.mjs';

const asset = path => new URL('/policy-ocr' + path, import.meta.url).href;
GlobalWorkerOptions.workerSrc = asset('/pdf/build/pdf.worker.min.mjs');
const images = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat,
  OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObject, OPS.paintImageMaskXObjectGroup, OPS.paintImageMaskXObjectRepeat]);

async function startOCR(errorHandler) {
  const { default: engine } = await import('/policy-ocr/ocr/tesseract.esm.min.js');
  return engine.createWorker(['jpn', 'eng'], engine.OEM.LSTM_ONLY, {
    workerPath: asset('/ocr/worker.min.js'), workerBlobURL: false, errorHandler,
    corePath: asset('/core'), langPath: asset('/lang'), cacheMethod: 'none',
  });
}

async function recognize(page, worker, dpi, signal) {
  const viewport = page.getViewport({ scale: dpi / 72 });
  const canvas = document.createElement('canvas');
  const width = Math.ceil(viewport.width), height = Math.ceil(viewport.height);
  if (!(width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 10_000_000)) {
    throw Error('描画サイズが範囲外です。');
  }
  try {
    canvas.width = width;
    canvas.height = height;
    await page.render({ canvas, viewport }).promise;
    signal.throwIfAborted();
    const { data } = await worker.recognize(canvas, {}, { text:true, tsv:true });
    return { text:data.text.trim(), uncertain:uncertainWords(data.tsv, width, height) };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function needsOCR(page, text) {
  if (!text || text.includes('�')) return true;
  const count = text.replace(/\s/gu, '').length;
  const { fnArray, argsArray } = await page.getOperatorList();
  return fnArray.some((op, i) => {
    if (!images.has(op)) return false;
    // Short headers and footers can be the only text above a scanned page.
    if (count < 32) return true;
    if (op !== OPS.paintImageXObject || count >= 160) return false;
    const [, width, height] = argsArray[i];
    return width >= 600 && height >= 600;
  });
}

// Each operation owns its PDF worker and can be cancelled independently.
async function withDocument(bytes, signal, run) {
  signal.throwIfAborted();
  if (!bytes.length || bytes.length > 4 * 1024 * 1024) throw Error('原本は4 MiB以内にしてください。');
  const task = getDocument({
    data: bytes, stopAtErrors: true, maxImageSize: 20_000_000,
    cMapUrl: asset('/pdf/cmaps/'), cMapPacked: true,
    standardFontDataUrl: asset('/pdf/standard_fonts/'), wasmUrl: asset('/pdf/wasm/'),
  });
  let worker, closed = false;
  let timer, fail;
  const interrupted = new Promise((_, reject) => { fail = reject; });
  const resetTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => fail(Error('PDFの処理がタイムアウトしました。')), 90000);
  };
  const abort = () => fail(signal.reason);
  signal.addEventListener('abort', abort, { once:true });
  resetTimer();
  async function read() {
    const pdf = await task.promise;
    if (pdf.numPages > 30) throw Error('自動抽出は30ページまでです。');
    const permissions = await pdf.getPermissions();
    if (permissions && !permissions.includes(PermissionFlag.COPY)) throw Error('コピー制限付きのPDFです。');
    const getWorker = async () => {
      if (!worker) {
        worker = await startOCR(() => fail(Error('OCRを開始できませんでした。')));
        if (closed) { await worker.terminate(); throw Error('OCR cancelled'); }
      }
      return worker;
    };
    const check = () => {
      signal.throwIfAborted();
      if (closed) throw Error('PDF closed');
      resetTimer();
    };
    check();
    return run(pdf, check, getWorker);
  }
  try {
    return await Promise.race([read(), interrupted]);
  } finally {
    closed = true;
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    await Promise.allSettled([worker?.terminate(), task.destroy()]);
  }
}

export async function renderOriginal(bytes, number, signal) {
  return withDocument(bytes, signal, async pdf => {
    const page = await pdf.getPage(number);
    const base = page.getViewport({ scale:1 });
    const scale = Math.min(1500/base.width, 2300/base.height);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({canvas, viewport}).promise;
    return canvas;
  });
}

export async function extract(bytes, dpi = 260, { signal = new AbortController().signal, progress = () => {}, onlyPage } = {}) {
  const start = performance.now();
  return withDocument(bytes, signal, async (pdf, check, getWorker) => {
    const pages = [];
    let size = 0, initMs = 0, worker;
    if (onlyPage !== undefined && (!Number.isInteger(onlyPage) || onlyPage < 1 || onlyPage > pdf.numPages)) {
      throw RangeError('Invalid page');
    }
    for (let number = onlyPage ?? 1; number <= (onlyPage ?? pdf.numPages); number++) {
      check();
      const started = performance.now();
      const page = await pdf.getPage(number);
      try {
        let text = '', uncertain = [], setup = 0;
        if (!onlyPage) {
          progress(number, pdf.numPages, 'text');
          const { items } = await page.getTextContent();
          text = items.map(item => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join('').trim();
        }
        const scan = onlyPage !== undefined || await needsOCR(page, text);
        if (scan) {
          check();
          progress(number, pdf.numPages, 'ocr');
          if (!worker) {
            const before = performance.now();
            worker = await getWorker();
            initMs = setup = performance.now() - before;
          }
          ({ text, uncertain } = await recognize(page, worker, dpi, signal));
        }
        size += (pages.length ? 2 : 0) + new TextEncoder().encode(text).byteLength;
        if (size > 400000) throw Error('本文は UTF-8 で400 KB以内にしてください。');
        pages.push({ number, method: scan ? 'ocr' : 'text', text, uncertain, empty: !text, ms: performance.now() - started - setup });
      } finally {
        page.cleanup();
      }
    }
    return { pages, initMs, totalMs: performance.now() - start };
  });
}
