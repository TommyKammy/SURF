// Build a local navigation page from operator-configured demo ports. No DB,
// credentials, cookies, network probes or query-string routing.
import { writeFile } from 'node:fs/promises';
import { companyOptions } from './company.mjs';

export function companyEntry(sites) {
  if (!Array.isArray(sites) || !sites.length) throw new Error('Expected company and port list');
  const ids = new Set();
  const ports = new Set();
  const links = sites.map(({id,port}) => {
    companyOptions({id});
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || ids.has(id) || ports.has(port)) {
      throw new Error('Invalid or duplicate company or port');
    }
    ids.add(id);
    ports.add(port);
    return `<li><a href="http://127.0.0.1:${port}/company/${id}" rel="noreferrer">${id} <small>ポート ${port}</small></a></li>`;
  });
  return `<!doctype html>
<html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>会社の選択 | SURF</title>
<style>body{font:16px/1.6 system-ui;color:#202833;background:#f4f7fb;margin:8vh auto;padding:1em;max-width:32em}
ul{padding:0;list-style:none}a{display:flex;justify-content:space-between;padding:1em;margin:.75em 0;background:white;
border:1px solid #ccd5e1;border-radius:10px;text-decoration:none;color:#154a8c;font-weight:600}
a:hover,a:focus-visible{outline:2px solid #154a8c}small{color:#46576b;font-weight:400}</style>
<main><strong>SURF　ローカル検証</strong><h1>利用する会社を選択</h1>
<p>各社の画面に移動します。移動先で会社名と利用者を確認してください。</p>
<ul>${links.join('')}</ul></main></html>`;
}

if (import.meta.main) {
  const [output,...args] = process.argv.slice(2);
  const sites = args.map(item => {
    const match = /^([a-z][a-z0-9-]+)=(\d+)$/.exec(item);
    if (!match) throw new Error('Expected company=port');
    return {id:match[1],port:Number(match[2])};
  });
  await writeFile(output,companyEntry(sites),{flag:'wx',mode:0o600});
}
