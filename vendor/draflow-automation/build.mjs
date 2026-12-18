// Build from the official Draflow v0.1.0 release archives, without running install scripts.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, readdirSync, mkdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const dest = 'vendor/draflow-automation';
if (!process.argv[2]) throw Error('Usage: node vendor/draflow-automation/build.mjs RELEASE_DIR');
const release = resolve(process.argv[2]);
const hash = data => createHash('sha256').update(data).digest('hex');
const sums = readFileSync(resolve(release, 'SHA256SUMS'));
if (hash(sums) !== '4927228ef9e1825949eeb03e29845725fc933ad01fad42b2e69ac6bffbbaea94') {
  throw Error('Expected Draflow v0.1.0 release checksums');
}
const scratch = mkdtempSync(resolve(tmpdir(), 'surf-draflow-'));
try {
  const packages = resolve(scratch, 'node_modules/@draflow');
  for (const pkg of ['core','rules','host-command','rule-designer','automation','automation-editor']) {
    const name = `draflow-${pkg}-0.1.0.tgz`;
    const archive = readFileSync(resolve(release, name));
    if (!sums.toString().split('\n').includes(hash(archive)+'  '+name)) throw Error('Unexpected archive: '+name);
    if (pkg==='rules' && !archive.equals(readFileSync('vendor/'+name))) throw Error('Update the SURF Rules archive first');
    const target = resolve(packages, pkg);
    mkdirSync(target, {recursive:true});
    execFileSync('tar', ['-xzf', '-', '--strip-components=1', '-C', target], {input:archive});
  }
  await bundle(packages);
} finally {
  rmSync(scratch, {recursive:true, force:true});
}

async function bundle(packages) {
  copyFileSync(packages + '/automation/LICENSE', dest + '/LICENSE');
  for (const [name, outfile] of [['automation', dest + '/index.mjs'], ['automation-editor', 'public/vendor/draflow-automation.js']]) {
    await build({ entryPoints: [packages + '/' + name + '/dist/index.js'], outfile,
      bundle: true, minify: true, format: 'esm', target: 'es2023', charset: 'utf8' });
  }
  // Only the main automation entry is bundled. The separate conformance subpath is unused.
  for (const pkg of ['automation', 'rules', 'host-command']) {
    const dir = packages + '/' + pkg + '/dist/';
    const out = dest + (pkg === 'automation' ? '' : '/' + pkg);
    mkdirSync(out, {recursive:true});
    for (const file of readdirSync(dir).filter(f => f.endsWith('.d.ts') && f !== 'conformance.d.ts')) {
      const data = readFileSync(dir + file, 'utf8').replace(/\/\/# sourceMappingURL=.*/, '')
        .replaceAll("from '@draflow/", pkg === 'automation' ? "from './" : "from '../");
      writeFileSync(out + '/' + (pkg === 'automation' && file === 'index.d.ts' ? 'index.d.mts' : file), data);
    }
  }
  // host-command uses just two type exports from core.
  mkdirSync(dest + '/core', {recursive:true});
  for (const name of ['types','node']) {
    const file = name + '.d.ts';
    writeFileSync(dest + '/core/' + file, readFileSync(packages + '/core/dist/' + file, 'utf8')
      .replace(/\/\/# sourceMappingURL=.*/, ''));
  }
  writeFileSync(dest + '/core/index.d.ts',
    "export type { JsonObject } from './types.js';\nexport type { NodeType } from './node.js';\n");
  // Allow only these three exact, static shadow DOM styles in the shell CSP.
  function css(name) {
    return readFileSync(packages + '/automation-editor/dist/' + name + '.js', 'utf8')
      .match(/(?:const (?:styles|css) = |el\('style', '', )`([^`]+)`/)[1];
  }
  console.log([css('styles'), ...['trial','history'].map(name => css('dialog') + css(name))]
    .map(style => "'sha256-" + createHash('sha256').update(style).digest('base64') + "'").join(' '));
}
