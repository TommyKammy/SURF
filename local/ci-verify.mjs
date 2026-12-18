#!/usr/bin/env node
// Fast static & provenance checks run in CI before executing test suites:
// 1. JS / MJS syntax checks for browser modules (public/) and tooling (local/, test/)
// 2. Migration filename conventions, monotonic ordering, and non-empty SQL
// 3. Embedded vendor integrity (Draflow editor provenance, Nobita checksums & manifest, licenses)
// 4. Test suite classification completeness (every test/*.test.mjs accounted for)

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { classifyTests, shardFiles } from '../test/run-suite.mjs';

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function collectFiles(rootDir, { ext, skipDirs = new Set() }) {
  const results = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (skipDirs.has(relative(repoRoot, full)) || entry.name === 'node_modules') continue;
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(ext)) {
        results.push(full);
      }
    }
  };
  walk(rootDir);
  return results.sort();
}

async function checkJsSyntax() {
  const files = [
    ...collectFiles(join(repoRoot, 'public'), { ext: '.js', skipDirs: new Set(['public/vendor']) }),
    ...collectFiles(join(repoRoot, 'local'), { ext: '.mjs' }),
    ...collectFiles(join(repoRoot, 'test'), { ext: '.mjs' }),
  ];

  const failures = [];
  const concurrency = 8;
  let cursor = 0;

  async function worker() {
    while (cursor < files.length) {
      const file = files[cursor++];
      try {
        await execFileAsync(process.execPath, ['--check', file], { cwd: repoRoot });
      } catch (error) {
        failures.push(`${relative(repoRoot, file)}: ${(error.stderr || error.message).trim()}`);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  if (failures.length) {
    throw new Error(`JS/MJS syntax check failed:\n${failures.join('\n')}`);
  }
  console.log(`[ci-verify] JS/MJS syntax OK (${files.length} files)`);
}

function checkMigrations() {
  const dir = join(repoRoot, 'migrations');
  const files = readdirSync(dir).sort();
  if (!files.length) throw new Error('migrations/ is empty');

  const seenNumbers = new Map();
  let maxNumber = 0;

  for (const name of files) {
    const match = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(name);
    if (!match) {
      throw new Error(`Migration filename violates NNNN_snake_case.sql: ${name}`);
    }
    const num = Number(match[1]);
    if (num < 1) throw new Error(`Migration number must be >= 1: ${name}`);
    const full = join(dir, name);
    const content = readFileSync(full, 'utf8').trim();
    if (!content) throw new Error(`Migration file is empty: ${name}`);

    // Historical pair 0006_approval_runtime.sql + 0006_directory_guards.sql is allowed;
    // forbid any duplicate numbers from 0007 onward or unexpected duplicates elsewhere.
    const existing = seenNumbers.get(num) ?? [];
    if (existing.length > 0 && !(num === 6 && existing.length === 1)) {
      throw new Error(`Duplicate migration number ${match[1]}: ${[...existing, name].join(', ')}`);
    }
    existing.push(name);
    seenNumbers.set(num, existing);
    if (num > maxNumber) maxNumber = num;
  }

  for (let n = 1; n <= maxNumber; n++) {
    if (!seenNumbers.has(n)) {
      throw new Error(`Missing migration sequence number: ${String(n).padStart(4, '0')}`);
    }
  }

  console.log(`[ci-verify] Migrations OK (${files.length} files, 0001..${String(maxNumber).padStart(4, '0')})`);
}

async function checkDraflowEditorProvenance() {
  const provenancePath = join(repoRoot, 'vendor/draflow-editor/provenance.json');
  const provenance = JSON.parse(readFileSync(provenancePath, 'utf8'));
  const artifactPath = join(repoRoot, provenance.artifact);
  const licensePath = join(repoRoot, provenance.licenseFile);
  const bytes = readFileSync(artifactPath);
  const license = readFileSync(licensePath);
  const text = bytes.toString('utf8');

  if (provenance.artifact !== 'public/vendor/draflow-editor.js') {
    throw new Error(`Unexpected Draflow artifact path: ${provenance.artifact}`);
  }
  if (provenance.artifactSha256 !== sha256(bytes)) {
    throw new Error('Draflow artifact SHA-256 does not match provenance');
  }
  if (provenance.bytes !== bytes.length) {
    throw new Error(`Draflow artifact byte count mismatch: expected ${provenance.bytes}, got ${bytes.length}`);
  }
  if (provenance.licenseSha256 !== sha256(license) || !/^MIT License\n/.test(license.toString('utf8'))) {
    throw new Error('Draflow LICENSE checksum or MIT header mismatch');
  }
  if (!text.startsWith('/*! Draflow workflow editor | MIT License |')) {
    throw new Error('Draflow artifact is missing MIT/provenance banner');
  }
  for (const [pattern, label] of [
    [/\bnew\s+Worker\b/, 'Worker'],
    [/\bworker_threads\b/, 'worker_threads'],
    [/\bimportScripts\b/, 'importScripts'],
    [/\bimport\.meta\b/, 'import.meta'],
    [/(?:^|[;\n])import\s*(?:[\w*{"']|\()/, 'module import'],
    [/sourceMappingURL/, 'sourceMappingURL'],
  ]) {
    if (pattern.test(text)) throw new Error(`Draflow artifact contains forbidden ${label}`);
  }
  const mod = await import(`${pathToFileURL(artifactPath).href}?sha256=${provenance.artifactSha256}`);
  if (JSON.stringify(Object.keys(mod)) !== JSON.stringify(provenance.exports)) {
    throw new Error(`Unexpected Draflow exports: ${JSON.stringify(Object.keys(mod))}`);
  }
  if (typeof mod.createWorkflowEditor !== 'function') {
    throw new Error('Draflow createWorkflowEditor export is not a function');
  }
}

async function checkVendorIntegrity() {
  // 1. Draflow editor provenance, raw SHA-256, license, bundle safety scan, and exports
  // (cross-platform: avoids host zlib gzipSync byte differences between macOS and Linux).
  await checkDraflowEditorProvenance();

  // 2. Nobita upstream source snapshot SHA256SUMS.
  const nobitaUpstreamDir = join(repoRoot, 'vendor/nobita/upstream');
  const sumsText = readFileSync(join(nobitaUpstreamDir, 'SHA256SUMS'), 'utf8');
  let checkedSums = 0;
  for (const rawLine of sumsText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([0-9a-f]{64})\s+\.?\/?(.+)$/.exec(line);
    if (!match) throw new Error(`Malformed SHA256SUMS line: ${line}`);
    const [, expectedHash, relPath] = match;
    const target = join(nobitaUpstreamDir, relPath);
    if (!existsSync(target)) throw new Error(`Missing Nobita upstream file: ${relPath}`);
    const actualHash = sha256(readFileSync(target));
    if (actualHash !== expectedHash) {
      throw new Error(`Nobita upstream checksum mismatch for ${relPath}`);
    }
    checkedSums++;
  }
  if (checkedSums === 0) throw new Error('Nobita SHA256SUMS has no entries');

  // 3. Nobita built bundle manifest check.
  const manifestPath = join(repoRoot, 'public/vendor/nobita/manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const artifactPath = join(repoRoot, manifest.artifact.path);
  const artifactBytes = readFileSync(artifactPath);
  if (artifactBytes.length !== manifest.artifact.bytes) {
    throw new Error(
      `Nobita bundle byte mismatch: expected ${manifest.artifact.bytes}, got ${artifactBytes.length}`,
    );
  }
  const artifactHash = sha256(artifactBytes);
  if (artifactHash !== manifest.artifact.sha256) {
    throw new Error(
      `Nobita bundle SHA-256 mismatch: expected ${manifest.artifact.sha256}, got ${artifactHash}`,
    );
  }

  // 4. Required vendored artifacts & licenses exist and are non-empty.
  const requiredFiles = [
    'vendor/draflow-rules-0.1.0.tgz',
    'vendor/draflow-automation/index.mjs',
    'vendor/draflow-automation/LICENSE',
    'vendor/draflow-editor/LICENSE',
    'vendor/nobita/LICENSE',
    'public/vendor/draflow-automation.js',
    'public/vendor/draflow-editor.js',
    'public/vendor/nobita/nobita.js',
    'public/vendor/timelinekit/timelinekit.js',
    'public/vendor/timelinekit/LICENSE',
  ];
  for (const rel of requiredFiles) {
    const abs = join(repoRoot, rel);
    if (!existsSync(abs) || statSync(abs).size === 0) {
      throw new Error(`Missing or empty vendored asset: ${rel}`);
    }
  }

  console.log(`[ci-verify] Vendor integrity OK (Draflow verified, Nobita ${checkedSums} source files + bundle verified)`);
}

function checkTestClassification() {
  const groups = classifyTests();
  for (const [suite, total] of [['core', 2], ['browser', 4]]) {
    const combined = Array.from(
      { length: total },
      (_, idx) => shardFiles(groups[suite], idx + 1, total),
    ).flat().sort();
    const expected = [...groups[suite]].sort();
    if (JSON.stringify(combined) !== JSON.stringify(expected)) {
      throw new Error(`Sharding partition check failed for ${suite}/${total}`);
    }
  }
  console.log(
    `[ci-verify] Test classification OK (total=${groups.all.length}: `
    + `core=${groups.core.length}, browser=${groups.browser.length}, ocr=${groups.ocr.length})`,
  );
}

async function main() {
  await checkJsSyntax();
  checkMigrations();
  await checkVendorIntegrity();
  checkTestClassification();
  console.log('[ci-verify] All static and integrity checks passed.');
}

main().catch((error) => {
  console.error(`[ci-verify] ERROR: ${error.message}`);
  process.exit(1);
});
