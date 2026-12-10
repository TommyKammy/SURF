#!/usr/bin/env node
// Reproducible bundle of the official @draflow/element createWorkflowEditor API.
// The source is read from the pinned upstream checkout only after verifying the
// revision, tree, and all bundled source files against that commit. See
// README.md and provenance.json.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import esbuild from 'esbuild';

export const PINNED_REVISION = 'fe7a0184328546b2abe9289397d76e196dcf5480';
export const PINNED_TREE = '79d685753a328138370ae481c778e2a2578b9628';
export const ESBUILD_VERSION = '0.28.2';
export const UPSTREAM_REPOSITORY = 'https://github.com/TommyKammy/Draflow';
const ARTIFACT = 'public/vendor/draflow-editor.js';
const BANNER = '/*! Draflow workflow editor | MIT License | Copyright (c) 2026 Tomoaki Kawada | '
  + `upstream ${PINNED_REVISION} | ${UPSTREAM_REPOSITORY} */`;
const SOURCE_PACKAGES = ['packages/element', 'packages/core', 'packages/storage'];

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const artifactPath = join(repoRoot, ARTIFACT);
const provenancePath = join(here, 'provenance.json');
const licensePath = join(here, 'LICENSE');

const USAGE = [
  'Usage: node vendor/draflow-editor/build.mjs [--check] --upstream /path/to/Draflow',
  '   or: DRAFLOW_UPSTREAM=/path/to/Draflow node vendor/draflow-editor/build.mjs [--check]',
  '',
  'The upstream checkout must be the pinned Draflow revision. There is no default path.',
].join('\n');

function parseArgs(argv) {
  let check = false;
  let upstream = process.env.DRAFLOW_UPSTREAM || '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') check = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else if (arg === '--upstream') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`--upstream requires a checkout path\n\n${USAGE}`);
      }
      upstream = value;
      i += 1;
    } else if (arg.startsWith('--upstream=')) upstream = arg.slice('--upstream='.length);
    else throw new Error(`Unknown argument: ${arg}\n\n${USAGE}`);
  }
  if (!upstream) throw new Error(`No upstream checkout specified.\n\n${USAGE}`);
  return { check, upstream: resolve(upstream) };
}

function git(upstream, args, options = {}) {
  return execFileSync('git', ['-C', upstream, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function sourceEntry(upstream, packageName) {
  const packageDir = join(upstream, 'packages', packageName);
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  const entry = manifest.exports?.['.']?.['draflow-source'];
  assert(typeof entry === 'string', `@draflow/${packageName} has no draflow-source export`);
  const absolute = resolve(packageDir, entry);
  assert(absolute.startsWith(packageDir + sep), `@draflow/${packageName} source entry escapes its package`);
  assert(existsSync(absolute), `@draflow/${packageName} source entry is missing: ${entry}`);
  return { file: relative(upstream, absolute).split(sep).join('/'), absolute };
}

function verifyUpstream(upstream) {
  assert(existsSync(upstream), `Upstream checkout not found: ${upstream}`);
  assert(git(upstream, ['rev-parse', '--is-inside-work-tree']).trim() === 'true',
    `Not a git checkout: ${upstream}`);
  const revision = git(upstream, ['rev-parse', 'HEAD']).trim();
  assert(revision === PINNED_REVISION,
    `Upstream HEAD is ${revision}, expected pinned revision ${PINNED_REVISION}`);
  const tree = git(upstream, ['rev-parse', 'HEAD^{tree}']).trim();
  assert(tree === PINNED_TREE,
    `Upstream tree is ${tree}, expected pinned tree ${PINNED_TREE}`);
  git(upstream, ['cat-file', '-e', `${PINNED_REVISION}^{commit}`]);
  const tracked = git(upstream, ['status', '--porcelain=v1', '--untracked-files=no']);
  assert(tracked === '', `Upstream tracked source is dirty:\n${tracked}`);
  const localSources = git(upstream,
    ['status', '--porcelain=v1', '--untracked-files=all', '--', ...SOURCE_PACKAGES]);
  assert(localSources === '',
    `Upstream editor source directories contain unchecked files:\n${localSources}`);
  const pinnedFiles = new Set(git(upstream,
    ['ls-tree', '-r', '--name-only', PINNED_REVISION, '--', ...SOURCE_PACKAGES])
    .trim().split('\n').filter(Boolean));
  return { revision, tree, pinnedFiles };
}

function resolveSources(upstream) {
  const element = sourceEntry(upstream, 'element');
  const core = sourceEntry(upstream, 'core');
  const storage = sourceEntry(upstream, 'storage');
  assert(element.file === 'packages/element/src/index.ts',
    `Unexpected element entry: ${element.file}`);
  assert(core.file === 'packages/core/src/index.ts', `Unexpected core entry: ${core.file}`);
  assert(storage.file === 'packages/storage/src/index.ts', `Unexpected storage entry: ${storage.file}`);
  return { element, core, storage };
}

function scanBundle(bytes) {
  const text = bytes.toString('utf8');
  assert(text.startsWith(BANNER), 'Artifact is missing the fixed MIT/provenance banner');
  assert(!/\bnew\s+Worker\b/.test(text), 'Artifact creates a Worker');
  assert(!/\bworker_threads\b/.test(text), 'Artifact references worker_threads');
  assert(!/\bimportScripts\b/.test(text), 'Artifact uses importScripts');
  assert(!/\bimport\.meta\b/.test(text), 'Artifact uses import.meta');
  assert(!/(?:^|[;\n])import\s*(?:[\w*{"']|\()/.test(text), 'Artifact contains a module import');
  assert(!/sourceMappingURL/.test(text), 'Artifact contains a sourceMappingURL');
  assert(/export\{/.test(text), 'Artifact has no ESM export');
  assert(/createWorkflowEditor/.test(text), 'Artifact does not mention createWorkflowEditor');
}

async function bundle(upstream) {
  assert(esbuild.version === ESBUILD_VERSION,
    `Local esbuild is ${esbuild.version}; this build is pinned to ${ESBUILD_VERSION}`);
  const upstreamState = verifyUpstream(upstream);
  const sources = resolveSources(upstream);
  const tempRoot = mkdtempSync(join(tmpdir(), 'draflow-editor-build-'));
  try {
    // Resolve the workspace packages through their package.json exports and the
    // public `draflow-source` condition. The links only point at the pinned
    // checkout; no upstream working file is copied into the build.
    const nodeModules = join(tempRoot, 'node_modules');
    const draflowModules = join(nodeModules, '@draflow');
    mkdirSync(draflowModules, { recursive: true });
    for (const packageName of ['core', 'storage']) {
      symlinkSync(join(upstream, 'packages', packageName), join(draflowModules, packageName), 'dir');
    }

    const output = join(tempRoot, 'draflow-editor.js');
    const result = await esbuild.build({
      absWorkingDir: upstream,
      entryPoints: [sources.element.absolute],
      outfile: output,
      bundle: true,
      platform: 'browser',
      format: 'esm',
      target: 'es2023',
      minify: true,
      charset: 'utf8',
      treeShaking: true,
      legalComments: 'none',
      conditions: ['draflow-source'],
      nodePaths: [nodeModules],
      banner: { js: BANNER },
      metafile: true,
      write: true,
      logLevel: 'silent',
    });

    const outputKey = Object.keys(result.metafile.outputs)
      .find(key => resolve(upstream, key) === output || key === output);
    assert(outputKey, 'esbuild metafile does not describe the artifact');
    const outputInfo = result.metafile.outputs[outputKey];
    assert(outputInfo.imports.length === 0, 'Artifact has external imports');
    assert(JSON.stringify(outputInfo.exports) === JSON.stringify(['createWorkflowEditor']),
      `Unexpected exports: ${JSON.stringify(outputInfo.exports)}`);

    const inputs = Object.keys(result.metafile.inputs).map(input => {
      const absolute = resolve(upstream, input);
      assert(absolute.startsWith(upstream + sep), `Input escaped the pinned checkout: ${input}`);
      const relativeInput = relative(upstream, absolute).split(sep).join('/');
      assert(SOURCE_PACKAGES.some(dir => relativeInput.startsWith(`${dir}/`)),
        `Input is outside the verified source packages: ${relativeInput}`);
      assert(upstreamState.pinnedFiles.has(relativeInput),
        `Input is not tracked at the pinned revision: ${relativeInput}`);
      return { absolute, relative: relativeInput };
    });
    // @draflow/storage is imported with `import type`, so it is resolved from
    // its public source entry but has no runtime input in the bundle.
    for (const expected of [sources.element, sources.core]) {
      assert(inputs.some(input => input.absolute === expected.absolute),
        `Missing source input: ${expected.file}`);
    }
    assert(!inputs.some(input => input.relative.split('/').includes('node_modules')),
      'Artifact depends on files outside the public upstream source entries');

    const bytes = readFileSync(output);
    scanBundle(bytes);
    const license = readFileSync(join(upstream, 'LICENSE'));
    assert(/^MIT License\n/.test(license.toString('utf8')), 'Upstream LICENSE is not MIT');
    const gzip = gzipSync(bytes, { level: 9 });

    const provenance = {
      artifact: ARTIFACT,
      format: 'esm',
      browser: true,
      minified: true,
      exports: ['createWorkflowEditor'],
      entry: sources.element.file,
      workspaceSources: {
        '@draflow/core': sources.core.file,
        '@draflow/storage': sources.storage.file,
      },
      resolutionCondition: 'draflow-source',
      upstream: {
        repository: UPSTREAM_REPOSITORY,
        revision: upstreamState.revision,
        tree: upstreamState.tree,
        source: 'verified source packages at pinned revision',
        license: 'MIT',
      },
      toolchain: {
        bundler: 'esbuild',
        version: ESBUILD_VERSION,
        target: 'es2023',
      },
      buildScript: 'vendor/draflow-editor/build.mjs',
      licenseFile: 'vendor/draflow-editor/LICENSE',
      licenseSha256: sha256(license),
      artifactSha256: sha256(bytes),
      bytes: bytes.length,
      gzipBytes: gzip.length,
      gzipSha256: sha256(gzip),
    };
    return {
      bytes,
      license,
      provenance,
      provenanceBytes: Buffer.from(`${JSON.stringify(provenance, null, 2)}\n`),
    };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

function summarize(provenance) {
  return [
    `artifact: ${provenance.artifact}`,
    `upstream: ${provenance.upstream.revision} (tree ${provenance.upstream.tree})`,
    `sha256: ${provenance.artifactSha256}`,
    `bytes: ${provenance.bytes}`,
    `gzip: ${provenance.gzipBytes} bytes (sha256 ${provenance.gzipSha256})`,
    `license: ${provenance.upstream.license} (${provenance.licenseFile})`,
  ].join('\n');
}

async function main() {
  const { check, upstream } = parseArgs(process.argv.slice(2));
  const built = await bundle(upstream);
  if (check) {
    assert(existsSync(artifactPath), `Artifact is missing: ${ARTIFACT}`);
    assert(readFileSync(artifactPath).equals(built.bytes),
      'Artifact is not reproducible from the pinned source');
    assert(existsSync(provenancePath), 'provenance.json is missing');
    assert(readFileSync(provenancePath).equals(built.provenanceBytes),
      'provenance.json does not match the reproducible build');
    assert(existsSync(licensePath) && readFileSync(licensePath).equals(built.license),
      'LICENSE does not match the pinned upstream license');
    console.log('Reproducible build check passed');
  } else {
    mkdirSync(dirname(artifactPath), { recursive: true });
    writeFileSync(artifactPath, built.bytes);
    writeFileSync(provenancePath, built.provenanceBytes);
    writeFileSync(licensePath, built.license);
    console.log('Built artifact');
  }
  console.log(summarize(built.provenance));
}

main().catch(error => {
  console.error(`Build failed: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
