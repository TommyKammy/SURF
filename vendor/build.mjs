#!/usr/bin/env node
// Build the browser vendor bundles from the published npm package entries.
// Usage: node vendor/build.mjs [--check]
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const check = process.argv.includes('--check');
if (process.argv.slice(2).some((arg) => arg !== '--check')) {
  throw new Error('Usage: node vendor/build.mjs [--check]');
}

const TARGETS = [
  { name: '@draflow/rules', section: 'dependencies', version: '0.1.0' },
  { name: '@draflow/automation', section: 'dependencies', version: '0.1.0' },
  { name: '@draflow/element', section: 'devDependencies', version: '0.1.0' },
  { name: '@draflow/automation-editor', section: 'devDependencies', version: '0.1.0' },
  { name: '@nobita-editor/core', section: 'devDependencies', version: '0.2.0' },
  { name: '@nobita-editor/element', section: 'devDependencies', version: '0.2.0' },
  { name: '@timemachinekit/core', section: 'devDependencies', version: '0.8.1' },
  { name: '@timemachinekit/element', section: 'devDependencies', version: '0.8.1' },
];

const OUTPUTS = [
  {
    id: 'draflow-editor',
    path: 'public/vendor/draflow-editor.js',
    target: 'es2023',
    title: 'Draflow workflow editor',
    direct: ['@draflow/element'],
    entry: "export { createWorkflowEditor } from '@draflow/element';\n",
    exports: ['createWorkflowEditor'],
  },
  {
    id: 'draflow-automation',
    path: 'public/vendor/draflow-automation.js',
    target: 'es2023',
    title: 'Draflow automation editor',
    direct: ['@draflow/automation-editor'],
    entry: "export * from '@draflow/automation-editor';\n",
    exports: ['defineAutomationEditor', 'openAutomationHistory', 'openAutomationTrial'],
  },
  {
    id: 'nobita',
    path: 'public/vendor/nobita/nobita.js',
    target: 'es2022',
    title: 'Nobita editor',
    direct: ['@nobita-editor/element', '@nobita-editor/core'],
    entry: [
      "export { createEditor, NobitaEditor } from '@nobita-editor/element';",
      "export { createDoc, docToJSON, markdownToBlocks, blocksToMarkdown } from '@nobita-editor/core';",
      "export { ja } from '@nobita-editor/element/locales/ja';",
      '',
    ].join('\n'),
    exports: [
      'NobitaEditor', 'blocksToMarkdown', 'createDoc', 'createEditor',
      'docToJSON', 'ja', 'markdownToBlocks',
    ],
  },
  {
    id: 'timemachinekit',
    path: 'public/vendor/timemachinekit/timemachinekit.js',
    target: 'es2022',
    title: 'TimeMachineKit timeline',
    direct: ['@timemachinekit/element', '@timemachinekit/core'],
    entry: [
      "export { createTimeline } from '@timemachinekit/element';",
      "export { ja } from '@timemachinekit/element/locales/ja';",
      '',
    ].join('\n'),
    exports: ['createTimeline', 'ja'],
  },
];

const LICENSES = {
  draflow: '@draflow/element',
  nobita: '@nobita-editor/element',
  timemachinekit: '@timemachinekit/element',
};

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

function verifyTargets() {
  const pkg = readJson(join(repoRoot, 'package.json'));
  const lock = readJson(join(repoRoot, 'package-lock.json'));
  const rootLock = lock.packages?.[''];
  if (!rootLock) throw new Error('package-lock.json has no root package entry');
  for (const target of TARGETS) {
    const nodePath = join(repoRoot, 'node_modules', target.name, 'package.json');
    if (!existsSync(nodePath)) throw new Error(`Missing installed package: ${target.name}`);
    const installed = readJson(nodePath);
    const manifestVersion = pkg[target.section]?.[target.name];
    const rootVersion = rootLock[target.section]?.[target.name];
    const lockEntry = lock.packages?.[`node_modules/${target.name}`];
    if (installed.version !== target.version) {
      throw new Error(`${target.name} installed version ${installed.version} != ${target.version}`);
    }
    if (manifestVersion !== target.version) {
      throw new Error(`${target.name} package.json ${target.section} version ${manifestVersion} != ${target.version}`);
    }
    if (rootVersion !== target.version) {
      throw new Error(`${target.name} lockfile root version ${rootVersion} != ${target.version}`);
    }
    if (!lockEntry || lockEntry.version !== target.version) {
      throw new Error(`${target.name} lockfile resolved version ${lockEntry?.version} != ${target.version}`);
    }
    if (!lockEntry.resolved?.startsWith('https://registry.npmjs.org/')) {
      throw new Error(`${target.name} lockfile resolved URL is not the public registry`);
    }
    if (!lockEntry.integrity) {
      throw new Error(`${target.name} lockfile has no integrity`);
    }
  }
  return lock;
}

function packageNameForInput(input) {
  const parts = input.split('node_modules/');
  if (parts.length < 2) return null;
  // The lockfile lookup below uses top-level paths, so a nested second version must not pass.
  if (parts.length > 2) throw new Error(`Nested package copy is not supported: ${input}`);
  const rest = parts.at(-1);
  const segments = rest.split('/');
  if (segments[0]?.startsWith('@')) return segments.slice(0, 2).join('/');
  return segments[0] || null;
}

function componentFor(name, lock) {
  const lockEntry = lock.packages?.[`node_modules/${name}`];
  if (!lockEntry) throw new Error(`No lockfile entry for bundled package ${name}`);
  const installed = readJson(join(repoRoot, 'node_modules', name, 'package.json'));
  if (lockEntry.version !== installed.version) {
    throw new Error(`${name} lockfile version ${lockEntry.version} != installed ${installed.version}`);
  }
  if (!lockEntry.resolved?.startsWith('https://registry.npmjs.org/')) {
    throw new Error(`${name} lockfile resolved URL is not the public registry`);
  }
  if (!lockEntry.integrity) throw new Error(`${name} lockfile has no integrity`);
  return { name, version: installed.version, integrity: lockEntry.integrity };
}

function bannerFor(output, lock) {
  const components = [...new Set(output.direct)];
  const versions = components.map((name) => {
    const installed = readJson(join(repoRoot, 'node_modules', name, 'package.json'));
    return `${name}@${installed.version}`;
  });
  const license = readFileSync(join(repoRoot, 'node_modules', output.direct[0], 'LICENSE'), 'utf8');
  const copyright = license.split('\n').find((line) => line.startsWith('Copyright '));
  if (!copyright) throw new Error(`Missing copyright line for ${output.direct[0]}`);
  return `/*! ${output.title} | ${versions.join(' + ')} | MIT License | ${copyright} */`;
}

function verifyLicenses() {
  const result = new Map();
  for (const [family, primary] of Object.entries(LICENSES)) {
    const path = join(repoRoot, 'node_modules', primary, 'LICENSE');
    const bytes = readFileSync(path);
    if (!bytes.toString('utf8').startsWith('MIT License\n')) {
      throw new Error(`${primary} LICENSE is not MIT`);
    }
    result.set(`public/vendor/licenses/${family}.txt`, bytes);
  }
  return result;
}

function verifyCspHashes() {
  const dir = join(repoRoot, 'node_modules', '@draflow', 'automation-editor', 'dist');
  const css = (name) => {
    const text = readFileSync(join(dir, `${name}.js`), 'utf8');
    const match = text.match(/(?:const (?:styles|css) = |el\('style', '', )`([^`]+)`/);
    if (!match) throw new Error(`Cannot read static style from ${name}.js`);
    return match[1];
  };
  const hashes = [css('styles'), ...['trial', 'history'].map((name) => css('dialog') + css(name))]
    .map((style) => `'sha256-${createHash('sha256').update(style).digest('base64')}'`);
  const index = readFileSync(join(repoRoot, 'src', 'index.ts'), 'utf8');
  if (!hashes.every((hash) => index.includes(hash))) {
    throw new Error('CSP style hashes in src/index.ts do not match @draflow/automation-editor');
  }
  return hashes;
}

// The published element still emits the pre-rename mount marker. Rename it in
// the output so the browser and tests use the current TimeMachineKit name.
const LEGACY_MOUNT_MARKER = 'data-timeline' + 'kit-mount';
const CURRENT_MOUNT_MARKER = 'data-timemachinekit-mount';

async function bundle(output, lock, tempDir) {
  const outfile = join(tempDir, `${output.id}.js`);
  const result = await build({
    absWorkingDir: repoRoot,
    stdin: {
      contents: output.entry,
      resolveDir: repoRoot,
      sourcefile: `vendor-entry-${output.id}.js`,
      loader: 'js',
    },
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: output.target,
    minify: true,
    charset: 'utf8',
    treeShaking: true,
    legalComments: 'none',
    banner: { js: bannerFor(output, lock) },
    metafile: true,
    write: true,
    logLevel: 'silent',
  });
  const outputKey = Object.keys(result.metafile.outputs)
    .find((key) => resolve(repoRoot, key) === outfile || key === outfile);
  if (!outputKey) throw new Error(`Missing metafile output for ${output.path}`);
  const info = result.metafile.outputs[outputKey];
  if (info.imports.length !== 0) throw new Error(`${output.path} has external imports`);
  const actualExports = [...info.exports].sort();
  if (JSON.stringify(actualExports) !== JSON.stringify([...output.exports].sort())) {
    throw new Error(`${output.path} exports ${JSON.stringify(actualExports)} != ${JSON.stringify(output.exports)}`);
  }

  let bytes = readFileSync(outfile);
  if (output.id === 'timemachinekit') {
    const parts = bytes.toString('utf8').split(LEGACY_MOUNT_MARKER);
    if (parts.length !== 2) {
      throw new Error(`${output.path} has ${parts.length - 1} old mount markers, expected 1; review the rename in vendor/build.mjs`);
    }
    bytes = Buffer.from(parts.join(CURRENT_MOUNT_MARKER));
    const oldName = ['timeline', 'kit'].join('');
    if (bytes.toString('utf8').toLowerCase().includes(oldName)) {
      throw new Error(`${output.path} still contains the old component name`);
    }
  }
  const text = bytes.toString('utf8');
  if (!text.startsWith('/*! ') || !text.includes('MIT License') || !text.includes('Copyright (c)')) {
    throw new Error(`${output.path} is missing the banner`);
  }

  const names = new Set();
  for (const input of Object.keys(result.metafile.inputs)) {
    if (input.includes('/src/') || input.startsWith('src/')) {
      throw new Error(`${output.path} used a source entry: ${input}`);
    }
    const name = packageNameForInput(input);
    if (name) names.add(name);
  }
  if (!names.size) throw new Error(`${output.path} has no node_modules inputs`);
  const components = [...names].sort().map((name) => componentFor(name, lock));

  return {
    bytes,
    manifest: {
      path: output.path,
      bytes: bytes.length,
      sha256: sha256(bytes),
      exports: actualExports,
      components,
    },
  };
}

async function buildAll(lock, tempDir) {
  const outputs = [];
  for (const output of OUTPUTS) {
    outputs.push(await bundle(output, lock, tempDir));
  }
  const manifest = {
    esbuild: (await import('esbuild')).version,
    outputs: outputs.map((item) => item.manifest),
  };
  return {
    manifest: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
    files: new Map([
      ...outputs.map((item) => [item.manifest.path, item.bytes]),
      ['vendor/manifest.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)],
      ...verifyLicenses(),
    ]),
  };
}

async function main() {
  const lock = verifyTargets();
  const hashes = verifyCspHashes();
  const tempDir = mkdtempSync(join(tmpdir(), 'surf-vendor-build-'));
  try {
    const built = await buildAll(lock, tempDir);
    if (check) {
      for (const [path, bytes] of built.files) {
        const target = join(repoRoot, path);
        if (!existsSync(target)) throw new Error(`Missing shipped file: ${path}`);
        if (!readFileSync(target).equals(bytes)) {
          throw new Error(`Shipped file differs from the reproducible build: ${path}`);
        }
      }
      console.log(`Vendor build check passed (${built.files.size} files, CSP hashes ${hashes.length})`);
    } else {
      for (const [path, bytes] of built.files) {
        const target = join(repoRoot, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, bytes);
      }
      console.log(`Built vendor bundles (${built.files.size} files)`);
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`Vendor build failed: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
