#!/usr/bin/env node
// Verification for the checked-in artifact and its provenance. This does not
// need the upstream checkout and does not run the project test suite.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const PINNED_REVISION = 'fe7a0184328546b2abe9289397d76e196dcf5480';
const PINNED_TREE = '79d685753a328138370ae481c778e2a2578b9628';
const ESBUILD_VERSION = '0.28.2';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const artifactPath = join(repoRoot, 'public/vendor/draflow-editor.js');
const provenancePath = join(here, 'provenance.json');
const licensePath = join(here, 'LICENSE');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function scanBundle(text) {
  assert(text.startsWith('/*! Draflow workflow editor | MIT License |'),
    'Artifact is missing the MIT/provenance banner');
  assert(!/\bnew\s+Worker\b/.test(text), 'Artifact creates a Worker');
  assert(!/\bworker_threads\b/.test(text), 'Artifact references worker_threads');
  assert(!/\bimportScripts\b/.test(text), 'Artifact uses importScripts');
  assert(!/\bimport\.meta\b/.test(text), 'Artifact uses import.meta');
  assert(!/(?:^|[;\n])import\s*(?:[\w*{"']|\()/.test(text), 'Artifact contains a module import');
  assert(!/sourceMappingURL/.test(text), 'Artifact contains a sourceMappingURL');
}

const provenance = JSON.parse(readFileSync(provenancePath, 'utf8'));
const bytes = readFileSync(artifactPath);
const license = readFileSync(licensePath);
const text = bytes.toString('utf8');
const gzip = gzipSync(bytes, { level: 9 });

assert(provenance.artifact === 'public/vendor/draflow-editor.js', 'Unexpected artifact path');
assert(provenance.format === 'esm' && provenance.browser === true && provenance.minified === true,
  'Unexpected artifact format');
assert(JSON.stringify(provenance.exports) === JSON.stringify(['createWorkflowEditor']),
  'Unexpected declared exports');
assert(provenance.entry === 'packages/element/src/index.ts', 'Unexpected entry point');
assert(provenance.workspaceSources?.['@draflow/core'] === 'packages/core/src/index.ts',
  'Unexpected @draflow/core source');
assert(provenance.workspaceSources?.['@draflow/storage'] === 'packages/storage/src/index.ts',
  'Unexpected @draflow/storage source');
assert(provenance.resolutionCondition === 'draflow-source', 'Unexpected export condition');
assert(provenance.upstream?.revision === PINNED_REVISION, 'Unexpected upstream revision');
assert(provenance.upstream?.tree === PINNED_TREE, 'Unexpected upstream tree');
assert(provenance.upstream?.license === 'MIT', 'Artifact is not declared MIT');
assert(provenance.upstream?.source === 'verified source packages at pinned revision', 'Unexpected source verification');
assert(provenance.toolchain?.bundler === 'esbuild' && provenance.toolchain?.version === ESBUILD_VERSION,
  'Unexpected esbuild version');
assert(provenance.buildScript === 'vendor/draflow-editor/build.mjs', 'Unexpected build script');

assert(provenance.artifactSha256 === sha256(bytes), 'Artifact SHA-256 does not match provenance');
assert(provenance.bytes === bytes.length, 'Artifact byte count does not match provenance');
assert(provenance.gzipBytes === gzip.length, 'Gzip byte count does not match provenance');
assert(provenance.gzipSha256 === sha256(gzip), 'Gzip SHA-256 does not match provenance');
assert(provenance.licenseFile === 'vendor/draflow-editor/LICENSE', 'Unexpected license path');
assert(provenance.licenseSha256 === sha256(license), 'LICENSE SHA-256 does not match provenance');
assert(/^MIT License\n/.test(license.toString('utf8')), 'LICENSE is not MIT');

scanBundle(text);
const module = await import(`${pathToFileURL(artifactPath).href}?sha256=${provenance.artifactSha256}`);
assert(JSON.stringify(Object.keys(module)) === JSON.stringify(['createWorkflowEditor']),
  `Unexpected runtime exports: ${JSON.stringify(Object.keys(module))}`);
assert(typeof module.createWorkflowEditor === 'function', 'createWorkflowEditor is not a function');

console.log(`Verified ${provenance.artifact}`);
console.log(`upstream ${provenance.upstream.revision} (tree ${provenance.upstream.tree})`);
console.log(`sha256 ${provenance.artifactSha256}`);
console.log(`${provenance.bytes} bytes raw, ${provenance.gzipBytes} bytes gzip (sha256 ${provenance.gzipSha256})`);
console.log(`MIT license ${provenance.licenseSha256}`);
console.log('exports: createWorkflowEditor');
console.log('no module imports, Worker, CDN, or source map');
