#!/usr/bin/env node
// Deterministic test suite classifier, LPT sharder, and strict runner for CI.
// Classifies every test/*.test.mjs into core, browser, or ocr without hardcoding
// file lists, and fails the run if any test is skipped or cancelled when
// --forbid-skip is enabled.

import { spawn } from 'node:child_process';
import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const testDir = join(repoRoot, 'test');
const ocrMarker = join(repoRoot, 'local/policy-ocr/node_modules/pdfjs-dist/build/pdf.min.mjs');

const SUITES = ['core', 'browser', 'ocr', 'all'];
const DEFAULT_CONCURRENCY = { core: 4, browser: 2, ocr: 1, all: 4, custom: 1 };

export function classifyTests() {
  const all = readdirSync(testDir)
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
    .map((name) => join('test', name));

  const core = [];
  const browser = [];
  const ocr = [];

  for (const rel of all) {
    const source = readFileSync(join(repoRoot, rel), 'utf8');
    if (/local\/policy-ocr\/node_modules\/pdfjs-dist/.test(source)) {
      ocr.push(rel);
    } else if (
      /from\s+['"]\.\/chrome\.mjs['"]/.test(source)
      || /import\s*\{[^}]*\bbrowser\b[^}]*\}\s*from\s*['"]\.\/company-helpers\.mjs['"]/.test(source)
    ) {
      browser.push(rel);
    } else {
      core.push(rel);
    }
  }

  const combined = [...core, ...browser, ...ocr];
  const unique = new Set(combined);
  if (combined.length !== all.length || unique.size !== all.length) {
    throw new Error(`Test classification mismatch: total=${all.length}, classified=${combined.length}, unique=${unique.size}`);
  }
  if (!core.length || !browser.length || !ocr.length) {
    throw new Error(`Unexpected empty test suite: core=${core.length}, browser=${browser.length}, ocr=${ocr.length}`);
  }

  return { all, core, browser, ocr };
}

export function shardFiles(files, index, total) {
  if (!Number.isInteger(total) || total < 1) {
    throw new Error(`Invalid shard total: ${total}`);
  }
  if (!Number.isInteger(index) || index < 1 || index > total) {
    throw new Error(`Invalid shard index ${index} for total ${total} (expected 1..${total})`);
  }
  if (total === 1) return [...files];

  const weighted = files
    .map((file) => ({ file, weight: statSync(join(repoRoot, file)).size }))
    .sort((a, b) => (b.weight - a.weight) || a.file.localeCompare(b.file));

  const buckets = Array.from({ length: total }, () => ({ weight: 0, files: [] }));
  for (const item of weighted) {
    let target = buckets[0];
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i].weight < target.weight) target = buckets[i];
    }
    target.files.push(item.file);
    target.weight += item.weight;
  }

  return buckets[index - 1].files.sort();
}

/** The shard count a CI job uses for a suite. Every shard must run, and the job's name must agree. */
export function shardTotalInWorkflow(workflow, suite) {
  // Blank lines and comments mean nothing in YAML, so they must not end a block here either.
  const text = workflow.split(/\r?\n/).filter((line) => !/^\s*(?:#|$)/.test(line))
    .map((line) => `${line.replace(/\s+(?:#.*)?$/, '')}\n`).join('');
  const jobs = text.split(/^(?=  [\w-]+:\s*$)/m)
    .filter((job) => job.includes(`run-suite.mjs ${suite} `));
  if (jobs.length !== 1) throw new Error(`Expected one CI job for ${suite}, found ${jobs.length}`);
  const total = Number(/--shard=\$\{\{ *matrix\.shard *\}\}\/(\d+)\s/.exec(jobs[0])?.[1]);
  const named = Number(/^    name: +.*\(\$\{\{ *matrix\.shard *\}\}\/(\d+)\)$/m.exec(jobs[0])?.[1]);
  // Only a plain list is accepted: include and exclude would change which shards really run.
  const matrix = /^      matrix:\n((?: {8,}.*\n)+)/m.exec(jobs[0])?.[1] ?? '';
  const shards = (/^ +shard: +\[([\d, ]+)\]\s*$/.exec(matrix)?.[1].split(',').map(Number) ?? [])
    .sort((a, b) => a - b);
  const expected = Array.from({ length: total || 0 }, (_, index) => index + 1);
  if (!total || named !== total || JSON.stringify(shards) !== JSON.stringify(expected)) {
    throw new Error(`CI shards for ${suite} do not match: run ${shards.join(',')} of ${total}, named ${named}`);
  }
  return total;
}

/** The shards CI runs must form an exact partition of each suite. */
export function verifyShards(groups, workflow = readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf8')) {
  for (const name of ['core', 'browser']) {
    const total = shardTotalInWorkflow(workflow, name);
    const shards = Array.from({ length: total }, (_, idx) => shardFiles(groups[name], idx + 1, total));
    if (JSON.stringify(shards.flat().sort()) !== JSON.stringify([...groups[name]].sort())) {
      throw new Error(`Shard partition mismatch for ${name}/${total}`);
    }
  }
}

function parseArgs(argv) {
  const opts = {
    suite: null,
    files: [],
    shard: null,
    concurrency: null,
    forbidSkip: false,
    list: false,
    verifyClassification: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--forbid-skip') {
      opts.forbidSkip = true;
    } else if (arg === '--list') {
      opts.list = true;
    } else if (arg === '--verify-classification') {
      opts.verifyClassification = true;
    } else if (arg.startsWith('--shard=')) {
      const m = /^(\d+)\/(\d+)$/.exec(arg.slice('--shard='.length));
      if (!m) throw new Error(`Invalid --shard format: ${arg} (expected i/n)`);
      opts.shard = { index: Number(m[1]), total: Number(m[2]) };
    } else if (arg.startsWith('--concurrency=')) {
      const n = Number(arg.slice('--concurrency='.length));
      if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid --concurrency: ${arg}`);
      opts.concurrency = n;
    } else if (arg === '--files') {
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        opts.files.push(argv[++i]);
      }
      if (!opts.files.length) throw new Error('--files requires at least one file path');
    } else if (SUITES.includes(arg) && !opts.suite) {
      opts.suite = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (opts.suite && opts.files.length) {
    throw new Error('Specify either a suite name or --files, not both');
  }
  if (!opts.suite && !opts.files.length && !opts.verifyClassification) {
    throw new Error(`Specify a suite (${SUITES.join(', ')}) or --files <path...>`);
  }
  return opts;
}

function needsChrome(suite, files) {
  if (suite === 'browser' || suite === 'ocr' || suite === 'all') return true;
  if (suite === 'core') return false;
  return files.some((file) => {
    const source = readFileSync(join(repoRoot, file), 'utf8');
    return /from\s+['"]\.\/chrome\.mjs['"]/.test(source)
      || /import\s*\{[^}]*\bbrowser\b[^}]*\}\s*from\s*['"]\.\/company-helpers\.mjs['"]/.test(source);
  });
}

function needsOcr(suite, files) {
  if (suite === 'ocr' || suite === 'all') return true;
  if (suite === 'core' || suite === 'browser') return false;
  return files.some((file) => /local\/policy-ocr\/node_modules\/pdfjs-dist/.test(readFileSync(join(repoRoot, file), 'utf8')));
}

function verifyPrerequisites(suite, files) {
  if (needsChrome(suite, files)) {
    const chromeBin = process.env.SURF_CHROME_BIN ?? '/usr/bin/google-chrome';
    try {
      accessSync(chromeBin, constants.X_OK);
    } catch {
      throw new Error(
        `Chrome executable not found or not executable at "${chromeBin}". `
        + 'Set SURF_CHROME_BIN or install Google Chrome before running browser tests.',
      );
    }
  }
  if (needsOcr(suite, files) && !existsSync(ocrMarker)) {
    throw new Error('Policy OCR dependencies are missing. Run "npm run setup:policy-ocr" first.');
  }
}

export function parseTapSummary(tapText) {
  const lines = tapText.split(/\r?\n/);
  const summary = {};
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.trim()) continue;
    const m = /^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line);
    if (m) {
      summary[m[1]] = Number(m[2]);
    } else if (Object.keys(summary).length > 0) {
      break;
    }
  }
  const skippedLines = lines.filter((line) => /^(?:\s*)ok \d+ .*# SKIP\b/.test(line));
  return { summary, skippedLines };
}

function writeStepSummary({ label, fileCount, summary, durationSec, status }) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  const rows = [
    `### ${label}`,
    '',
    '| Status | Files | Tests | Pass | Fail | Skipped | Cancelled | Duration |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    `| ${status} | ${fileCount} | ${summary.tests ?? '-'} | ${summary.pass ?? '-'} | ${summary.fail ?? '-'} | ${summary.skipped ?? '-'} | ${summary.cancelled ?? '-'} | ${durationSec}s |`,
    '',
  ].join('\n');
  appendFileSync(summaryPath, rows, 'utf8');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const groups = classifyTests();

  if (opts.verifyClassification) {
    verifyShards(groups);
    console.log(
      `Test classification OK: total=${groups.all.length} `
      + `(core=${groups.core.length}, browser=${groups.browser.length}, ocr=${groups.ocr.length})`,
    );
    return;
  }

  let selected = opts.suite
    ? groups[opts.suite]
    : opts.files.map((p) => {
      const abs = resolve(repoRoot, p);
      if (!existsSync(abs)) throw new Error(`Test file not found: ${p}`);
      return relative(repoRoot, abs);
    });

  if (opts.shard) {
    selected = shardFiles(selected, opts.shard.index, opts.shard.total);
  }

  const label = [
    opts.suite ?? 'custom',
    opts.shard ? `shard ${opts.shard.index}/${opts.shard.total}` : null,
  ].filter(Boolean).join(' ');

  if (opts.list) {
    console.log(`# ${label} (${selected.length} files)`);
    for (const file of selected) console.log(file);
    return;
  }

  if (!selected.length) {
    throw new Error(`No test files selected for ${label}`);
  }

  if (opts.forbidSkip) {
    verifyPrerequisites(opts.suite ?? 'custom', selected);
  }

  const concurrency = opts.concurrency ?? DEFAULT_CONCURRENCY[opts.suite ?? 'custom'];
  const tapDir = mkdtempSync(join(tmpdir(), 'surf-ci-tap-'));
  const tapFile = join(tapDir, 'results.tap');
  const startedAt = Date.now();

  console.log(
    `[surf-ci] Running ${label}: ${selected.length} file(s), concurrency=${concurrency}, forbidSkip=${opts.forbidSkip}`,
  );

  let exitCode = 1;
  let tapText = '';
  try {
    exitCode = await new Promise((resolveExit, rejectExit) => {
      const child = spawn(
        process.execPath,
        [
          '--test',
          '--test-force-exit',
          `--test-concurrency=${concurrency}`,
          '--test-reporter=spec',
          '--test-reporter-destination=stdout',
          '--test-reporter=tap',
          `--test-reporter-destination=${tapFile}`,
          ...selected,
        ],
        { cwd: repoRoot, stdio: 'inherit', env: { ...process.env, SURF_ENVIRONMENT: 'development' } },
      );
      child.once('error', rejectExit);
      child.once('exit', (code, signal) => {
        if (signal) rejectExit(new Error(`node --test terminated by signal ${signal}`));
        else resolveExit(code ?? 1);
      });
    });
    if (existsSync(tapFile)) {
      tapText = readFileSync(tapFile, 'utf8');
    }
  } finally {
    rmSync(tapDir, { recursive: true, force: true });
  }

  const durationSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  const { summary, skippedLines } = parseTapSummary(tapText);
  const failures = [];

  if (exitCode !== 0) failures.push(`node --test exited with code ${exitCode}`);
  if (typeof summary.tests !== 'number' || summary.tests < 1) {
    failures.push('missing or zero test count in TAP summary');
  }
  if ((summary.fail ?? 0) > 0) failures.push(`${summary.fail} test(s) failed`);
  if ((summary.cancelled ?? 0) > 0) failures.push(`${summary.cancelled} test(s) cancelled`);
  if (opts.forbidSkip) {
    if ((summary.skipped ?? 0) > 0) failures.push(`${summary.skipped} test(s) skipped (--forbid-skip)`);
    if ((summary.todo ?? 0) > 0) failures.push(`${summary.todo} test(s) marked todo (--forbid-skip)`);
    if (typeof summary.tests === 'number' && summary.pass !== summary.tests) {
      failures.push(`pass count (${summary.pass}) !== total tests (${summary.tests})`);
    }
  }

  const status = failures.length ? 'FAIL' : 'PASS';
  writeStepSummary({ label, fileCount: selected.length, summary, durationSec, status });

  if (failures.length) {
    console.error(`[surf-ci] FAIL (${label}, ${durationSec}s): ${failures.join('; ')}`);
    if (skippedLines.length) {
      console.error('[surf-ci] Skipped test entries:');
      for (const line of skippedLines.slice(0, 20)) console.error('  ' + line.trim());
    }
    process.exit(1);
  }

  console.log(
    `[surf-ci] PASS (${label}, ${durationSec}s): `
    + `${summary.pass}/${summary.tests} passed, ${summary.skipped ?? 0} skipped across ${selected.length} file(s)`,
  );
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[surf-ci] ERROR: ${error.message}`);
    process.exit(1);
  });
}
