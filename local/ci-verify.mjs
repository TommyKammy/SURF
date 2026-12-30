#!/usr/bin/env node
// Fast static & provenance checks run in CI before executing test suites:
// 1. JS / MJS syntax checks for browser modules (public/) and tooling (local/, test/)
// 2. Migration filename conventions, monotonic ordering, and non-empty SQL
// 3. Vendor reproducibility (manifest, licenses, CSP hashes) and bundle safety scans
// 4. Test suite classification completeness (every test/*.test.mjs accounted for)

import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { classifyTests, shardFiles } from '../test/run-suite.mjs';

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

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

const VENDOR_OUTPUTS = [
  'public/vendor/draflow-editor.js',
  'public/vendor/draflow-automation.js',
  'public/vendor/nobita/nobita.js',
  'public/vendor/timemachinekit/timemachinekit.js',
];

async function checkVendorIntegrity() {
  // Rebuild every bundle in a temporary directory and compare manifest,
  // licenses, bytes, and the CSP style hashes without writing shipped files.
  await execFileAsync(process.execPath, ['vendor/build.mjs', '--check'], {
    cwd: repoRoot,
    env: process.env,
  });

  // Apply the bundle safety scan to all four browser outputs.
  const forbidden = [
    [/\bnew\s+Worker\b/, 'Worker'],
    [/\bworker_threads\b/, 'worker_threads'],
    [/\bimportScripts\b/, 'importScripts'],
    [/\bimport\.meta\b/, 'import.meta'],
    [/(?:^|[;\n])import\s*(?:[\w*{"']|\()/, 'module import'],
    [/sourceMappingURL/, 'sourceMappingURL'],
  ];
  for (const rel of VENDOR_OUTPUTS) {
    const text = readFileSync(join(repoRoot, rel), 'utf8');
    if (!text.startsWith('/*! ')) {
      throw new Error(`${rel} is missing the MIT/provenance banner`);
    }
    for (const [pattern, label] of forbidden) {
      if (pattern.test(text)) throw new Error(`${rel} contains forbidden ${label}`);
    }
  }

  console.log(`[ci-verify] Vendor integrity OK (${VENDOR_OUTPUTS.length} bundles rebuilt and scanned)`);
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
