// Temporary copies, child process cleanup and test execution for guard checks.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  applyFileEdits, editsForLocation, instrumentMarkers, patchStoreForCommit,
  restoreFiles,
} from "./mutate.mjs";
import { walkFiles } from "./source.mjs";

export const MIN_TEST_TIMEOUT_MS = 90_000;
export const MAX_TEST_TIMEOUT_MS = 600_000;

const activeChildren = new Set();
const activeDirs = new Set();
let cleanupInstalled = false;

function killChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try { child.kill("SIGTERM"); } catch { /* already gone */ }
  }
  const timer = setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try { process.kill(-child.pid, "SIGKILL"); } catch {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
    }
  }, 800);
  timer.unref?.();
}

export function cleanupAll() {
  for (const child of activeChildren) killChild(child);
  activeChildren.clear();
  for (const dir of activeDirs) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* best effort */ }
  }
  activeDirs.clear();
}

function groupAlive(pid) {
  try { process.kill(-pid, 0); return true; } catch { return false; }
}

let stopping = false;

/** Ask every child process group to stop, force the rest, then delete the copies they used. */
async function cleanupBeforeExit() {
  const pids = [...activeChildren].map((child) => child.pid).filter(Boolean);
  for (const child of activeChildren) killChild(child);
  const until = Date.now() + 3000;
  while (pids.some(groupAlive) && Date.now() < until) await new Promise((done) => setTimeout(done, 50));
  for (const pid of pids) {
    try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ }
  }
  cleanupAll();
}

export function installCleanup() {
  if (cleanupInstalled) return;
  cleanupInstalled = true;
  process.on("exit", cleanupAll);
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      cleanupBeforeExit().finally(() => process.exit(code));
    });
  }
}

export function makeTempDir(prefix = "surf-guards-") {
  installCleanup();
  const dir = mkdtempSync(join(tmpdir(), prefix));
  activeDirs.add(dir);
  return dir;
}

export function removeTempDir(dir) {
  activeDirs.delete(dir);
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* best effort */ }
}

export function runProcess(command, args, {
  cwd, env = process.env, timeoutMs = null, collect = true, abortOnFailure = false,
} = {}) {
  // After an interrupt nothing new may start: the copies are about to be deleted.
  if (stopping) return new Promise(() => {});
  return new Promise((resolveRun) => {
    const child = spawn(command, args, {
      cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true,
    });
    activeChildren.add(child);
    const stdout = [];
    const stderr = [];
    let timedOut = false;
    let failureAborted = false;
    let settled = false;
    let timer = null;
    let abortTimer = null;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (abortTimer) clearTimeout(abortTimer);
      activeChildren.delete(child);
      resolveRun(result);
    };
    const inspect = () => {
      if (!abortOnFailure || failureAborted) return;
      const tail = `${Buffer.concat(stdout).toString("utf8")}\n${Buffer.concat(stderr).toString("utf8")}`.slice(-8192);
      if (/(^|\n)\s*not ok \d+ - /.test(tail)) {
        failureAborted = true;
        abortTimer = setTimeout(() => killChild(child), 80);
        abortTimer.unref?.();
      }
    };
    child.stdout?.on("data", (chunk) => {
      if (collect) stdout.push(Buffer.from(chunk));
      inspect();
    });
    child.stderr?.on("data", (chunk) => {
      if (collect) stderr.push(Buffer.from(chunk));
      inspect();
    });
    child.once("error", (error) => settle({
      status: null, signal: null, timedOut, failureAborted, error,
      stdout: Buffer.concat(stdout).toString("utf8"),
      stderr: Buffer.concat(stderr).toString("utf8"),
    }));
    child.once("close", (code, signal) => settle({
      status: code, signal, timedOut, failureAborted,
      stdout: Buffer.concat(stdout).toString("utf8"),
      stderr: Buffer.concat(stderr).toString("utf8"),
    }));
    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        killChild(child);
        setTimeout(() => {
          if (!settled) {
            try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
          }
        }, 1000);
      }, timeoutMs);
    }
  });
}

/** Copy the working tree without dependency directories, then link node_modules. */
export function copyRepo(root, dest) {
  const files = walkFiles(root);
  for (const file of files) {
    const target = join(dest, file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(root, file), target);
  }
  const nodeModules = resolve(root, "node_modules");
  if (existsSync(nodeModules)) symlinkSync(nodeModules, join(dest, "node_modules"));
  const ocrModules = resolve(root, "local/policy-ocr/node_modules");
  if (existsSync(ocrModules) && existsSync(join(dest, "local/policy-ocr"))) {
    symlinkSync(ocrModules, join(dest, "local/policy-ocr/node_modules"));
  }
}

export async function buildCopy(copyRoot, root) {
  const esbuild = join(root, "node_modules/esbuild/bin/esbuild");
  const result = await runProcess(esbuild, [
    "src/index.ts", "--bundle", "--platform=browser", "--format=esm", "--target=es2023",
    "--minify", "--charset=utf8", "--tree-shaking=true", "--outfile=dist/index.js",
  ], { cwd: copyRoot, timeoutMs: MAX_TEST_TIMEOUT_MS });
  if (result.status !== 0) {
    throw new Error(`esbuild failed: ${(result.stderr || result.stdout).slice(-600)}`);
  }
}

export function testFileList(root) {
  const testDir = join(root, "test");
  const all = readdirSync(testDir).filter((name) => name.endsWith(".test.mjs")).sort();
  const selected = [];
  for (const name of all) {
    const source = readFileSync(join(testDir, name), "utf8");
    if (/local\/policy-ocr\/node_modules\/pdfjs-dist/.test(source)) continue;
    if (/docker/i.test(name)) continue;
    selected.push(`test/${name}`);
  }
  return selected;
}

export function looksLikeLoadError(output) {
  return /\bSyntaxError\b|MODULE_NOT_FOUND|ERR_UNKNOWN_FILE_EXTENSION|ERR_INVALID_MODULE_SPECIFIER|Transform failed|Build failed|Cannot find module|Cannot find package|does not provide an export|Unexpected token/.test(output);
}

/**
 * Only a named test that reported "not ok" is a failure. A file that could not
 * be loaded, or a process that ended without reporting a test, proves nothing.
 */
export function classifyRun(result) {
  if (result.timedOut) return "timeout";
  if (result.status === 0) return "pass";
  const output = result.output ?? `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (failedTestNames(output).length) return "fail";
  return looksLikeLoadError(output) ? "load-error" : "crash";
}

const loadFailure = /MODULE_NOT_FOUND|Cannot find module|ERR_UNKNOWN_FILE_EXTENSION|ERR_INVALID_MODULE_SPECIFIER|does not provide an export/;

/**
 * Every named "not ok" in the TAP output, with the names of its parents: tests under
 * different parents can share a name. The line for the file itself is not a test.
 */
function failedReports(output) {
  const reports = [];
  const open = [];
  for (const part of String(output ?? "").split(/^(?=\s*(?:not ok|ok|# Subtest:?)\s)/m)) {
    const begun = part.match(/^( *)# Subtest: (.+?)\s*$/m);
    if (begun) open.splice(begun[1].length / 4, Infinity, begun[2]);
    const failed = part.match(/^( *)not ok \d+ - (.+?)\s*$/m);
    if (!failed || /(?:^|\/)[^/\s]+\.test\.mjs$/.test(failed[2])) continue;
    const path = JSON.stringify([...open.slice(0, failed[1].length / 4), failed[2]]);
    reports.push({ name: failed[2], path, text: part });
  }
  return reports;
}

/**
 * Tests, by full path, that failed by themselves. A parent that only repeats the result of
 * its subtests is not one, and a test that could not load a module proves nothing.
 */
export function failedTestNames(output) {
  return [...new Set(failedReports(output)
    .filter(({ text }) => !loadFailure.test(text) && !/^\s*failureType: 'subtestsFailed'/m.test(text))
    .map(({ path }) => path))];
}

function escapePattern(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const outputOf = (run) => run.output ?? `${run.stdout ?? ""}${run.stderr ?? ""}`;

/**
 * A failure counts only when the same named test fails again. The second run
 * targets the failed names; if that passes, the whole file is run once more,
 * because a test can depend on the ones before it.
 */
export async function confirmFailure(runOnce) {
  const first = await runOnce();
  const firstKind = classifyRun(first);
  if (firstKind !== "fail") return { found: false, outcome: firstKind };
  const names = failedTestNames(outputOf(first));
  const repeats = (run) => failedTestNames(outputOf(run)).some((name) => names.includes(name));
  // A subtest runs only when its parents are selected too, so every failed name is in the pattern.
  const selected = [...new Set(failedReports(outputOf(first)).map(({ name }) => name))];
  const pattern = selected.map(escapePattern).join("|");
  const attempts = [
    ["test-name-pattern", { extraArgs: [`--test-name-pattern=${pattern}`] }],
    ["file", {}],
  ];
  for (const [confirmedBy, options] of attempts) {
    const run = await runOnce(options);
    const kind = classifyRun(run);
    if (kind === "fail" && repeats(run)) return { found: true, outcome: "fail", confirmedBy };
    if (kind !== "pass" && kind !== "fail") return { found: false, outcome: kind, confirmedBy };
  }
  return { found: false, outcome: "flaky-pass", confirmedBy: "file" };
}

export function testEnv(extra = {}) {
  return {
    ...process.env,
    // Set when this runs inside a test: node --test would then skip every file and still exit 0.
    NODE_TEST_CONTEXT: undefined,
    SURF_ENVIRONMENT: "development",
    SURF_CHROME_BIN: process.env.SURF_CHROME_BIN
      ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    NO_COLOR: "1",
    ...extra,
  };
}

export async function runTestFile(copyRoot, file, {
  timeoutMs = MAX_TEST_TIMEOUT_MS, env = {}, extraArgs = [], abortOnFailure = false,
} = {}) {
  const started = Date.now();
  const result = await runProcess(process.execPath, [
    "--test", "--test-force-exit", "--test-reporter=tap", ...extraArgs, file,
  ], { cwd: copyRoot, env: testEnv(env), timeoutMs, abortOnFailure });
  return {
    ...result,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    durationMs: Date.now() - started,
  };
}

function parseMarkers(output, markerIndexToId) {
  const hits = new Set();
  for (const match of output.matchAll(/SURF_GUARD_HIT (\d+)/g)) {
    const id = markerIndexToId.get(Number(match[1]));
    if (id) hits.add(id);
  }
  return hits;
}

/** Upper limit for one test: four times its unmarked passing time, 90s..10min. */
export function testTimeoutMs(durationMs) {
  const duration = Number(durationMs);
  const base = Number.isFinite(duration) && duration > 0 ? duration : 0;
  return Math.min(MAX_TEST_TIMEOUT_MS, Math.max(MIN_TEST_TIMEOUT_MS, base * 4));
}

function failureReason(result) {
  const output = result.output ?? `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.timedOut) return "時間切れ";
  const lines = output.split("\n").map((line) => line.trim()).filter(Boolean);
  const interesting = lines.filter((line) => (
    /AssertionError|SyntaxError|TypeError|ReferenceError|RangeError|Error:|error:|ERR_|expected:|actual:|not ok \d+ - /.test(line)
    && !/^not ok \d+ - test\/[^ ]+\.test\.mjs$/.test(line)
    && !/^error: 'test failed'$/.test(line)
  ));
  const chosen = (interesting.length ? interesting.slice(0, 4) : lines.slice(-4)).join(" | ");
  return chosen.slice(0, 800) || `終了コード ${result.status}`;
}

/** Run every test in an unmarked copy to get pass/fail and passing durations. */
export async function runPlainBaseline({ root, files, workers, onProgress }) {
  const baseDir = makeTempDir("surf-guards-base-");
  try {
    const copyRoot = join(baseDir, "repo");
    mkdirSync(copyRoot, { recursive: true });
    copyRepo(root, copyRoot);
    await buildCopy(copyRoot, root);
    const queue = [...files];
    const records = [];
    const count = Math.max(1, Math.min(workers, files.length));
    const workersList = Array.from({ length: count }, async () => {
      for (;;) {
        const file = queue.shift();
        if (!file) return;
        const run = await runTestFile(copyRoot, file, { timeoutMs: MAX_TEST_TIMEOUT_MS });
        const ok = run.status === 0 && !run.timedOut;
        const record = {
          file, ok, status: run.status, timedOut: run.timedOut,
          durationMs: run.durationMs,
          ...(ok ? {} : { reason: failureReason(run) }),
        };
        records.push(record);
        onProgress?.(`[baseline] ${records.length}/${files.length} ${ok ? "OK" : run.timedOut ? "TIME" : "NG"} ${file} (${run.durationMs}ms)`);
      }
    });
    await Promise.all(workersList);
    records.sort((a, b) => a.file.localeCompare(b.file));
    return records;
  } finally {
    removeTempDir(baseDir);
  }
}

/**
 * Run every test with markers. Each worker has its own copy so local child
 * processes append to a fixed file inside that copy without losing attribution.
 */
export async function runMarkerTrace({
  root, locations, files, workers, baselineByFile, onProgress,
}) {
  const traceBase = makeTempDir("surf-guards-trace-");
  try {
    const count = Math.max(1, Math.min(workers, files.length));
    const copies = [];
    for (let i = 0; i < count; i += 1) {
      const dir = join(traceBase, `w${i}`);
      mkdirSync(dir, { recursive: true });
      copyRepo(root, dir);
      const localTraceFile = join(dir, ".guards-trace-local.log");
      const { markerIndexToId } = instrumentMarkers(dir, locations, { localTraceFile });
      await buildCopy(dir, root);
      copies.push({ dir, localTraceFile, markerIndexToId, localOffset: 0 });
    }
    const queue = [...files];
    const records = [];
    const retry = [];
    const total = files.length;
    const traceOn = async (copy, waiting, retryLater) => {
      for (;;) {
        const file = waiting.shift();
        if (!file) return;
        const baseline = baselineByFile.get(file);
        const timeoutMs = baseline?.ok ? testTimeoutMs(baseline.durationMs) : MAX_TEST_TIMEOUT_MS;
        const run = await runTestFile(copy.dir, file, { timeoutMs });
        let appended = "";
        if (existsSync(copy.localTraceFile)) {
          const text = readFileSync(copy.localTraceFile);
          appended = text.subarray(Math.min(copy.localOffset, text.length)).toString("utf8");
          copy.localOffset = text.length;
        }
        const hits = parseMarkers(run.output, copy.markerIndexToId);
        for (const line of appended.split("\n")) {
          const id = copy.markerIndexToId.get(Number(line.trim()));
          if (id) hits.add(id);
        }
        const ok = run.status === 0 && !run.timedOut;
        if (!ok && baseline?.ok && retryLater) {
          retryLater.push(file);
          continue;
        }
        const record = {
          file, ok, status: run.status, timedOut: run.timedOut,
          durationMs: run.durationMs, hits: [...hits],
          ...(ok ? {} : { reason: failureReason(run) }),
        };
        records.push(record);
        onProgress?.(`[trace] ${records.length}/${total} ${ok ? "OK" : run.timedOut ? "TIME" : "NG"} ${file} (${run.durationMs}ms, ${hits.size}地点)`);
      }
    };
    await Promise.all(copies.map((copy) => traceOn(copy, queue, retry)));
    // A test that passes unmarked but failed here was probably crowded out: try it once more alone.
    await traceOn(copies[0], retry, null);
    records.sort((a, b) => a.file.localeCompare(b.file));
    return records;
  } finally {
    removeTempDir(traceBase);
  }
}

/** Everything a run can read: sources, tests, their helpers and expectations, settings and this tool. */
export function runSignature(root, locations) {
  const hash = createHash("sha256");
  for (const loc of locations) hash.update(`${loc.kind}\0${loc.id}\n`);
  for (const file of walkFiles(root)) {
    if (file.startsWith("dist/") || /^checks\/guards\/(?:results|\.)/.test(file)) continue;
    hash.update(`${file}\0`);
    hash.update(readFileSync(join(root, file)));
  }
  return hash.digest("hex");
}

/** Prepare a reusable mutation copy for one worker. It is built here, so an old dist/ cannot be used. */
export async function makeMutationCopy(root, baseDir, id) {
  const dest = join(baseDir, `w${id}`);
  mkdirSync(dest, { recursive: true });
  copyRepo(root, dest);
  patchStoreForCommit(dest);
  await buildCopy(dest, root);
  const baseDist = readFileSync(join(dest, "dist/index.js"));
  return { dir: dest, baseDist, root };
}

/** Create all worker copies up front so tasks can reuse them. */
export async function createWorkerPool(root, baseDir, count) {
  const size = Math.max(1, Math.trunc(Number(count) || 1));
  const pool = [];
  for (let index = 0; index < size; index += 1) pool.push(await makeMutationCopy(root, baseDir, index));
  return pool;
}

/** Apply edits, run action, restore, then verify the copy matches its original contents. */
export async function withWorkerEdits(worker, editMap, action) {
  const before = new Map();
  for (const file of editMap.keys()) {
    before.set(file, readFileSync(join(worker.dir, file), "utf8"));
  }
  const originals = applyFileEdits(worker.dir, editMap);
  try {
    return await action();
  } finally {
    restoreFiles(worker.dir, originals);
    writeFileSync(join(worker.dir, "dist/index.js"), worker.baseDist);
    for (const [file, text] of before) {
      const now = readFileSync(join(worker.dir, file), "utf8");
      if (now !== text) throw new Error(`写しが元に戻っていない: ${file}`);
    }
    const dist = readFileSync(join(worker.dir, "dist/index.js"));
    if (!dist.equals(worker.baseDist)) throw new Error("写しのビルド結果が元に戻っていない");
  }
}

/** The edited files must still parse, so a later failure cannot be a broken edit. */
async function checkEditedFiles(worker, files) {
  if (files.some((file) => file.startsWith("src/"))) await buildCopy(worker.dir, worker.root);
  for (const file of files.filter((name) => name.endsWith(".mjs"))) {
    const result = await runProcess(process.execPath, ["--check", join(worker.dir, file)], {
      cwd: worker.dir, timeoutMs: MIN_TEST_TIMEOUT_MS,
    });
    if (result.status !== 0) throw new Error(`壊した後の構文が正しくない: ${file}`);
  }
}

/** Run the related tests until one fails twice. A run that proves nothing never hides the remaining tests. */
async function runCandidates(worker, tests, { baselineByFile, onTestStart }) {
  let flaky = false;
  const unclear = { timeout: [], "load-error": [], crash: [] };
  for (const file of tests) {
    onTestStart?.(file);
    const timeoutMs = testTimeoutMs(baselineByFile.get(file)?.durationMs);
    const outcome = await confirmFailure(({ extraArgs = [] } = {}) => (
      runTestFile(worker.dir, file, { timeoutMs, abortOnFailure: true, extraArgs })
    ));
    if (outcome.found) return { status: "found", foundBy: [file], confirmedBy: outcome.confirmedBy };
    if (unclear[outcome.outcome]) unclear[outcome.outcome].push(file);
    else if (outcome.outcome === "flaky-pass") flaky = true;
  }
  for (const [status, label] of [["timeout", "時間切れ"], ["load-error", "読み込めない"], ["crash", "試験の結果を出さずに終わった"]]) {
    if (unclear[status].length) {
      return {
        status: status === "crash" ? "error" : status, foundBy: [],
        reason: `${label}: ${unclear[status].join(", ")}`,
      };
    }
  }
  return {
    status: "remaining", foundBy: [],
    ...(flaky ? { reason: "一度だけ失敗した試験は数えない" } : {}),
  };
}

export async function testLocationOnWorker(worker, location, options) {
  const outcome = await testGroupOnWorker(worker, { locations: [location] }, options);
  return { id: location.id, ...outcome };
}

export async function testGroupOnWorker(worker, group, { tests, baselineByFile, onTestStart }) {
  const editMap = new Map();
  for (const loc of group.locations) {
    for (const [file, edits] of editsForLocation(loc)) {
      if (!editMap.has(file)) editMap.set(file, []);
      editMap.get(file).push(...edits);
    }
  }
  try {
    return await withWorkerEdits(worker, editMap, async () => {
      await checkEditedFiles(worker, [...editMap.keys()]);
      return runCandidates(worker, tests, { baselineByFile, onTestStart });
    });
  } catch (error) {
    return { status: "error", foundBy: [], reason: error.message };
  }
}

export function parallelLimit(items, limit, worker) {
  let at = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = at++;
      if (index >= items.length) return;
      await worker(items[index], index);
    }
  });
  return Promise.all(runners);
}

export function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value)}\n`);
}

export function appendJsonLine(path, value) {
  appendFileSync(path, `${JSON.stringify(value)}\n`);
}

export function readJsonLines(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
}

export function startProgress(path, signature) {
  writeFileSync(path, `${JSON.stringify({ signature })}\n`);
}

export function appendProgress(path, result) {
  const key = `${result.kind}\0${result.id}`;
  appendJsonLine(path, { at: Date.now(), key, result });
}

/** Only a finished result from exactly the same sources, tests and settings can be resumed. */
export function loadProgress(path, signature) {
  const completed = new Map();
  const [head, ...records] = readJsonLines(path);
  if (!head?.signature || head.signature !== signature) return completed;
  for (const record of records) {
    if (record?.key && ["found", "remaining", "exception", "note"].includes(record.result?.status)) {
      completed.set(record.key, record.result);
    }
  }
  return completed;
}

export function pendingLocations(locations, completed) {
  return locations.filter((loc) => !completed.has(`${loc.kind}\0${loc.id}`));
}
