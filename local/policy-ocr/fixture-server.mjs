import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, extname } from 'node:path';
import { ocrAsset } from './assets.mjs';

const html = `<!doctype html><html lang="ja"><meta charset="utf-8">
<link rel="icon" href="data:,"><link rel="stylesheet" href="/font/400.css">
<style>
@page { size: A4; margin: 0 }
body { margin: 0; font: 13pt/25pt 'Noto Sans JP' }
section { height: 296mm; width: 209mm; break-after: page; position: relative;
  padding: 18mm; box-sizing: border-box }
img { position: absolute; inset: 0; width: 100%; height: 100% }
footer { position: absolute; bottom: 10mm; left: 50% }
</style><body></body></html>`;

function file(path) {
  if (['/policy-pdf.js', '/policy-ocr-checks.js'].includes(path)) return '../../public' + path;
  if (path === '/fixtures.mjs') return 'fixtures.mjs';
  if (/^\/font\/(400\.css|files\/[\w.-]+\.woff2?)$/.test(path)) return 'node_modules/@fontsource/noto-sans-jp' + path.slice(5);
}

const mime = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
export const requests = [], unexpected = [];
export const server = createServer(async (req, res) => {
  const path = req.url;
  try {
    assert.equal(req.method, 'GET');
    assert.equal(req.headers.host, server.address().address + ':' + server.address().port);
    if (path.startsWith('/policy-ocr/')) {
      const asset = await ocrAsset(new Request('http://127.0.0.1' + path));
      assert.ok(asset.ok);
      const body = Buffer.from(await asset.arrayBuffer());
      requests.push({ path:path.slice('/policy-ocr'.length), bytes:body.length });
      res.writeHead(200, Object.fromEntries(asset.headers)).end(body);
      return;
    }
    const body = path === '/' ? Buffer.from(html) : await readFile(join(import.meta.dirname, file(path)));
    res.writeHead(200, {
      'Content-Type': path === '/' ? 'text/html' : mime[extname(path)] ?? 'application/octet-stream',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'; font-src 'self' data:; img-src data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    });
    requests.push({ path, bytes: body.length });
    res.end(body);
  } catch {
    unexpected.push(path);
    res.writeHead(404).end();
  }
});
