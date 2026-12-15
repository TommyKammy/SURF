// Run from the SURF root after compiling the pinned upstream checkout.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const root = resolve(process.argv[2]);
const sha = 'a156be2338abdd69cd29d509820d1f16c32d1296';
if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() !== sha) throw Error('Unexpected Draflow revision');
const dest = 'vendor/draflow-automation';
copyFileSync(root + '/LICENSE', dest + '/LICENSE');
for (const [name, outfile] of [['automation', dest + '/index.mjs'], ['automation-editor', 'public/vendor/draflow-automation.js']]) {
  await build({ entryPoints: [root + '/packages/' + name + '/dist/index.js'], outfile,
    bundle: true, minify: true, format: 'esm', target: 'es2023', charset: 'utf8' });
}
// Keep the exact upstream types alongside the bundle, independent of SURF's approval rules.
for (const pkg of ['automation', 'rules', 'host-command']) {
  const dir = root + '/packages/' + pkg + '/dist/';
  const out = dest + (pkg === 'automation' ? '' : '/' + pkg);
  mkdirSync(out, {recursive:true});
  for (const file of readdirSync(dir).filter(f => f.endsWith('.d.ts'))) {
    const data = readFileSync(dir + file, 'utf8').replace(/\/\/# sourceMappingURL=.*/, '')
      .replaceAll("from '@draflow/", pkg === 'automation' ? "from './" : "from '../");
    writeFileSync(out + '/' + (pkg === 'automation' && file === 'index.d.ts' ? 'index.d.mts' : file), data);
  }
}
// host-command uses just two type exports from core.
mkdirSync(dest + '/core', {recursive:true});
for (const name of ['types','node']) {
  const file = name + '.d.ts';
  writeFileSync(dest + '/core/' + file, readFileSync(root + '/packages/core/dist/' + file, 'utf8')
    .replace(/\/\/# sourceMappingURL=.*/, ''));
}
writeFileSync(dest + '/core/index.d.ts',
  "export type { JsonObject } from './types.js';\nexport type { NodeType } from './node.js';\n");
// Allow only these three exact, static shadow DOM styles in the shell CSP.
function css(name) {
  return readFileSync(root + '/packages/automation-editor/dist/' + name + '.js', 'utf8')
    .match(/(?:const (?:styles|css) = |el\('style', '', )`([^`]+)`/)[1];
}
console.log([css('styles'), ...['trial','history'].map(name => css('dialog') + css(name))]
  .map(style => "'sha256-" + createHash('sha256').update(style).digest('base64') + "'").join(' '));
