// Only static browser dependencies. No document bytes or package directories are served.
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

function file(path) {
  if (/^\/pdf\/(build\/pdf(\.worker)?\.min\.mjs|cmaps\/[\w-]+\.bcmap|standard_fonts\/[\w-]+\.(ttf|pfb)|wasm\/((jbig2|openjpeg)(\.wasm|_nowasm_fallback\.js)|qcms_bg\.wasm))$/.test(path)) {
    return 'pdfjs-dist' + path.slice(4);
  }
  if (/^\/ocr\/(worker|tesseract\.esm)\.min\.js$/.test(path)) return 'tesseract.js/dist' + path.slice(4);
  if (/^\/core\/tesseract-core(-(relaxed)?simd)?-lstm\.wasm\.js$/.test(path)) return 'tesseract.js-core' + path.slice(5);
  const lang = path.match(/^\/lang\/(jpn|eng)\.traineddata\.gz$/)?.[1];
  if (lang) return `@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`;
}

export async function ocrAsset(request) {
  const path = new URL(request.url).pathname;
  const name = path.startsWith('/policy-ocr/') && file(path.slice('/policy-ocr'.length));
  if (!name || !['GET','HEAD'].includes(request.method)) return new Response(null, { status: 404 });
  const mime = { '.mjs':'text/javascript', '.js':'text/javascript', '.wasm':'application/wasm' };
  const headers = {
    'content-type': mime[extname(name)] ?? 'application/octet-stream',
    'cross-origin-resource-policy': 'same-origin',
    'cache-control': 'private, max-age=3600',
  };
  if (path === '/policy-ocr/ocr/worker.min.js' || path === '/policy-ocr/pdf/build/pdf.worker.min.mjs') {
    headers['content-security-policy'] = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; frame-ancestors 'none'";
  }
  try {
    const bytes = await readFile(new URL('./node_modules/' + name, import.meta.url));
    return new Response(request.method === 'HEAD' ? null : bytes, { headers });
  } catch {
    return new Response(null, { status: 404 });
  }
}
