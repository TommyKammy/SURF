#!/usr/bin/env node
// Build the pinned Nobita core + element snapshot into the local browser
// vendor bundle. This intentionally uses only the esbuild already installed by
// this SURF copy; no network access and no parent-repo writes are involved.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const cwd = path.resolve(here, '../..');
const upstream = path.join(here, 'upstream');
const outDir = path.join(cwd, 'public/vendor/nobita');
const outfile = path.join(outDir, 'nobita.js');
const commit = '0bf531ecb19c18d1414ec15b55e8b7d31df619aa';
const esbuildVersion = JSON.parse(
  await readFile(path.join(cwd, 'node_modules/esbuild/package.json'), 'utf8'),
).version;

const license = await readFile(path.join(here, 'LICENSE'), 'utf8');
const banner = `/*!
 * Nobita core + element browser bundle (local vendor)
 * Upstream: https://github.com/TommyKammy/Nobita at ${commit}
 * License: MIT
 *
${license.trim().split('\n').map((line) => ` * ${line}`.trimEnd()).join('\n')}
 */`;

const entry = `
export { createEditor, NobitaEditor } from '@nobita/element';
export { createDoc, docToJSON, markdownToBlocks, blocksToMarkdown } from '@nobita/core';
export { ja } from '@nobita/element/locales/ja';
`;

await mkdir(outDir, { recursive: true });
const result = await build({
  absWorkingDir: here,
  stdin: {
    contents: entry,
    resolveDir: here,
    sourcefile: 'nobita-entry.ts',
    loader: 'ts',
  },
  alias: {
    '@nobita/core': path.join(upstream, 'packages/core/src/index.ts'),
    '@nobita/element': path.join(upstream, 'packages/element/src/index.ts'),
    '@nobita/element/locales/ja': path.join(upstream, 'packages/element/src/locales/ja.ts'),
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  treeShaking: true,
  charset: 'utf8',
  legalComments: 'none',
  banner: { js: banner },
  outfile,
  metafile: true,
  logLevel: 'info',
});

const bytes = await readFile(outfile);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const manifest = {
  name: 'nobita-core-element-local-vendor',
  upstream: {
    repository: 'https://github.com/TommyKammy/Nobita',
    commit,
    packages: ['@nobita/core@0.1.0', '@nobita/element@0.1.0'],
    license: 'MIT',
    licenseFile: 'vendor/nobita/LICENSE',
    sourceSnapshot: 'vendor/nobita/upstream',
    sourceChecksums: 'vendor/nobita/upstream/SHA256SUMS',
  },
  build: {
    command: 'node vendor/nobita/build.mjs',
    tool: `esbuild ${esbuildVersion}`,
    entryExports: ['createEditor', 'NobitaEditor', 'createDoc', 'docToJSON', 'markdownToBlocks', 'blocksToMarkdown', 'ja'],
    conditions: ['browser', 'es2022'],
  },
  artifact: {
    path: 'public/vendor/nobita/nobita.js',
    sha256,
    bytes: bytes.length,
    inputs: Object.keys(result.metafile.inputs).sort(),
  },
};
await writeFile(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`built ${path.relative(cwd, outfile)} (${bytes.length} bytes, sha256 ${sha256})`);
