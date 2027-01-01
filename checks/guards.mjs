#!/usr/bin/env node
// Remove authorization, audit and stop guards in a temporary copy and verify
// that the related tests fail. Also verify all entrypoint operations and
// authentication methods in one instrumented copy.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import config from "./guards/config.mjs";
import { collectAll, diffLocationLists } from "./guards/collect.mjs";
import {
  appendProgress, createWorkerPool, installCleanup, loadProgress, makeTempDir,
  removeTempDir, runMarkerTrace, runPlainBaseline, runSignature, startProgress,
  testFileList, testGroupOnWorker, testLocationOnWorker, writeJson,
} from "./guards/runner.mjs";
import { lineOf } from "./guards/source.mjs";
import { AUTH_METHODS, loadEntrypoints, unknownAuthMethods, runOperations } from "./guards/operations.mjs";
import { basisOf, isCurrent, startingResults } from "./guards/basis.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const resultsPath = join(here, "guards/results.json");
const sqlResultsPath = join(here, "guards/results.sql.json");
const statePath = join(here, "guards/.state.json");
const progressPath = join(here, "guards/.progress.jsonl");
const kindOrder = { authz: 0, audit: 1, stop: 2, operations: 3 };

function matchesOnly(loc, only) {
  if (!only) return true;
  return loc.id.includes(only) || String(loc.text ?? "").includes(only);
}

function parseArgs(argv) {
  const opts = {
    list: false, kind: null, only: null, newOnly: false, check: false,
    sql: false, resume: false, missed: false, recorded: false, shard: [1, 1],
  };
  for (const arg of argv) {
    if (arg === "--list") opts.list = true;
    else if (arg === "--new") opts.newOnly = true;
    else if (arg === "--check") opts.check = true;
    else if (arg === "--sql") opts.sql = true;
    else if (arg === "--resume") opts.resume = true;
    else if (arg === "--missed") opts.missed = true;
    else if (arg === "--recorded") opts.recorded = true;
    else if (arg.startsWith("--shard=")) {
      const [index, count] = arg.slice("--shard=".length).split("/").map(Number);
      if (!Number.isInteger(index) || !Number.isInteger(count) || index < 1 || index > count) {
        throw new Error(`--shard は 1/4 の形: ${arg}`);
      }
      opts.shard = [index, count];
    }
    else if (arg.startsWith("--kind=")) {
      const value = arg.slice("--kind=".length);
      if (!["authz", "audit", "stop", "operations"].includes(value)) {
        throw new Error(`--kind は authz|audit|stop|operations: ${value}`);
      }
      opts.kind = value;
    } else if (arg.startsWith("--only=")) opts.only = arg.slice("--only=".length);
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`不明な引数: ${arg}`);
  }
  if (opts.shard[1] > 1 && !opts.recorded) throw new Error("--shard は --recorded と一緒に使う");
  if (opts.recorded && (opts.list || opts.newOnly || opts.check || opts.sql || opts.resume || opts.missed)) {
    throw new Error("--recorded と一緒に使えるのは --shard・--kind・--only だけ");
  }
  return opts;
}

function usage() {
  console.log("使い方: node checks/guards.mjs [--list] [--kind=authz|audit|stop|operations] [--only=文字列] [--new] [--check] [--sql] [--resume] [--missed] | --recorded [--shard=1/4]");
}

function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; }
}

async function operationInventory(rootDir) {
  const entries = await loadEntrypoints(rootDir);
  const unknown = unknownAuthMethods(entries);
  if (unknown.length) throw new Error(`認証方法が checks/guards/operations.mjs の一覧にない: ${unknown.join("、")}`);
  const settings = createHash("sha256").update(JSON.stringify(config.operations ?? {})).digest("hex").slice(0, 12);
  const items = [
    ...entries.map((entry) => ({
      id: `${entry.method} ${entry.path}`, kind: "operations", subtype: "operation", auth: entry.auth,
    })),
    ...AUTH_METHODS.map((method) => ({
      id: method.id, kind: "operations", subtype: "auth", auth: method.auth, label: method.label,
    })),
  ];
  for (const item of items) item.basis = basisOf(item, null, settings);
  return items;
}

function resultForLocation(loc, prior) {
  const status = prior?.status ?? loc.status ?? "note";
  const base = {
    kind: loc.kind, id: loc.id, status,
    foundBy: prior?.foundBy ?? loc.foundBy ?? [],
  };
  if (prior?.sql ?? loc.sql) base.sql = true;
  const reason = prior?.reason ?? loc.reason;
  if (reason) base.reason = reason;
  for (const field of ["observed", "operations", "broken", "unchanged", "tests", "only500", "together"]) {
    if (prior?.[field] !== undefined) base[field] = prior[field];
  }
  return base;
}

function buildResults(collected, config, resultMap, inventory, opts) {
  const locations = [];
  const basis = new Map(currentPlaces(collected, inventory).map((place) => [`${place.kind}\0${place.id}`, place.basis]));
  let sqlCount = 0;
  for (const loc of collected.locations) {
    if (loc.kind === "operations") continue;
    if (loc.sql) {
      sqlCount += 1;
      continue;
    }
    const key = `${loc.kind}\0${loc.id}`;
    const prior = resultMap.get(key);
    if (loc.status === "exception") {
      locations.push({
        kind: loc.kind, id: loc.id, status: "exception", foundBy: [],
        reason: loc.reason,
      });
    } else if (loc.note || loc.mutationSkipped) {
      locations.push({
        kind: loc.kind, id: loc.id, status: "note", foundBy: [],
        reason: loc.note ?? "対象外",
      });
    } else if (prior) {
      locations.push(resultForLocation(loc, prior));
    } else {
      locations.push({
        kind: loc.kind, id: loc.id, status: "pending", foundBy: [],
        reason: "この実行では動かしていない",
      });
    }
  }
  for (const item of inventory) {
    const key = `${item.kind}\0${item.id}`;
    const prior = resultMap.get(key);
    if (prior) locations.push(resultForLocation(item, prior));
    else locations.push({
      kind: item.kind, id: item.id, status: "pending", foundBy: [],
      reason: "この実行では動かしていない",
    });
  }
  // A result kept from an earlier run keeps its own basis, or none: only a judgement made now has today's.
  for (const loc of locations) {
    const prior = resultMap.get(`${loc.kind}\0${loc.id}`);
    loc.basis = prior ? prior.basis : basis.get(`${loc.kind}\0${loc.id}`);
  }
  locations.sort((a, b) => {
    const ka = kindOrder[a.kind] ?? 9;
    const kb = kindOrder[b.kind] ?? 9;
    if (ka !== kb) return ka - kb;
    return a.id.localeCompare(b.id);
  });
  const summarize = (items) => {
    const count = (status) => items.filter((l) => l.status === status).length;
    const only500 = items.filter((l) => l.only500 || l.status === "error-500").length;
    return {
      targets: items.length,
      found: count("found"),
      exceptions: count("exception"),
      remaining: count("remaining"),
      timeout: count("timeout"),
      loadError: count("load-error"),
      errors: count("error"),
      pending: count("pending"),
      notes: count("note"),
      error500: only500,
    };
  };
  const summary = {};
  for (const kind of ["authz", "audit", "stop", "operations"]) {
    const items = locations.filter((l) => l.kind === kind);
    const base = summarize(items);
    if (kind === "authz") {
      summary[kind] = {
        ...base,
        sql: sqlCount,
        sqlChecked: Boolean(opts.sql),
      };
    } else {
      summary[kind] = base;
    }
  }
  const opsLocations = locations.filter((l) => l.kind === "operations");
  const authPrefix = "operations:auth:";
  const operations = {
    entries: opsLocations.filter((l) => !l.id.startsWith(authPrefix)).length,
    authMethods: opsLocations.filter((l) => l.id.startsWith(authPrefix)).map((l) => ({
      id: l.id, status: l.status,
      operations: l.operations ?? 0, broken: l.broken ?? 0,
      ...(l.reason ? { reason: l.reason } : {}),
    })),
    stillRefused: opsLocations.filter((l) => l.status === "remaining").map((l) => l.id),
    only500: opsLocations.filter((l) => (l.only500 || l.status === "error-500") && !l.id.startsWith(authPrefix))
      .map((l) => l.id),
  };
  return {
    summary,
    exceptions: locations.filter((l) => l.status === "exception").map((l) => ({ id: l.id, reason: l.reason })),
    together: (config.together ?? []).map((g) => ({ ids: g.ids, reason: g.reason })),
    excludedFiles: collected.excludedFiles,
    operations,
    locations,
  };
}

function buildSqlResults(collected, resultMap, opts) {
  const locations = [];
  for (const loc of collected.locations) {
    if (!(loc.kind === "authz" && loc.sql)) continue;
    const key = `${loc.kind}\0${loc.id}`;
    const prior = resultMap.get(key);
    if (prior) locations.push(resultForLocation(loc, prior));
    else if (opts.sql) {
      locations.push({
        kind: loc.kind, id: loc.id, status: "note", foundBy: [], sql: true,
        reason: "この実行では動かしていない",
      });
    } else {
      locations.push({
        kind: loc.kind, id: loc.id, status: "note", foundBy: [], sql: true,
        reason: "SQLの条件は既定では動かさない（--sqlで確認）",
      });
    }
  }
  return { sql: true, locations };
}

function statLine(label, s) {
  const extra = [
    s.timeout ? `時間切れ ${s.timeout}` : null,
    s.loadError ? `読み込み失敗 ${s.loadError}` : null,
    s.errors ? `エラー ${s.errors}` : null,
    s.error500 ? `500だけ ${s.error500}` : null,
    s.pending ? `未実行 ${s.pending}` : null,
    s.notes ? `注意 ${s.notes}` : null,
  ].filter(Boolean).join(", ");
  return `${label}: 対象 ${s.targets} / 見つけた ${s.found} / 例外 ${s.exceptions} / 残り ${s.remaining}${extra ? ` (${extra})` : ""}`;
}

function printSummary(results) {
  console.log("=== guards summary ===");
  for (const kind of ["authz", "audit", "stop", "operations"]) {
    const s = results.summary[kind];
    console.log(statLine(kind, s));
    if (kind === "authz") {
      console.log(`  SQL条件: ${s.sql}件${s.sqlChecked ? "（詳細は checks/guards/results.sql.json）" : "（--sqlで確認）"}`);
    }
  }
  if (results.operations.stillRefused.length) {
    console.log(`operations 拒否のまま: ${results.operations.stillRefused.length}件`);
    for (const id of results.operations.stillRefused) console.log(`  - ${id}`);
  }
  if (results.operations.only500.length) {
    console.log(`operations 500だけ: ${results.operations.only500.length}件`);
    for (const id of results.operations.only500) console.log(`  - ${id}`);
  }
  if (results.excludedFiles.length) console.log(`除外した開発者向けファイル: ${results.excludedFiles.length}件`);
}

function printMissed(results, collected) {
  const sourceByKey = new Map();
  for (const loc of collected.locations) {
    sourceByKey.set(`${loc.kind}\0${loc.id}`, loc);
  }
  const missed = results.locations.filter((loc) => loc.kind !== "operations" && loc.status === "remaining");
  const counts = { authz: 0, audit: 0, stop: 0 };
  console.log(`=== 見逃し ${missed.length}件 ===`);
  let index = 0;
  for (const loc of missed) {
    index += 1;
    const source = sourceByKey.get(`${loc.kind}\0${loc.id}`);
    const file = source?.file ?? "";
    let line = 0;
    if (source?.file && collected.project.fileSet.has(source.file)) {
      const text = collected.project.moduleOf(source.file).text;
      line = lineOf(text, source.start);
    }
    const fn = source?.fn ?? "";
    const condition = source?.text ?? "";
    if (counts[loc.kind] !== undefined) counts[loc.kind] += 1;
    const reason = loc.reason ?? ((loc.tests ?? 0) > 0 ? "通ったが失敗しない" : "どの試験でも条件が成り立たない");
    console.log(`${index}. [${loc.kind}] ${file}:${line} ${fn} | ${condition} | ${reason} | 通った試験 ${loc.tests ?? 0}件`);
  }
  console.log(`見逃しの内訳: authz ${counts.authz}件 / audit ${counts.audit}件 / stop ${counts.stop}件`);
}

/** Results that are missing, unfinished, or decided under other settings than today's. */
function unsettled(results, collected, inventory) {
  const recorded = new Map((results?.locations ?? []).map((l) => [`${l.kind}\0${l.id}`, l]));
  return currentPlaces(collected, inventory)
    .filter((place) => !isCurrent(recorded.get(`${place.kind}\0${place.id}`), place))
    .map((place) => recorded.get(`${place.kind}\0${place.id}`) ?? { kind: place.kind, id: place.id, status: "pending" });
}

function currentPlaces(collected, inventory) {
  return [...collected.locations.filter((l) => l.kind !== "operations" && !l.sql), ...inventory];
}

function hasFailures(results, sqlResults, opts, collected, inventory) {
  // A partial run is judged only by the places it was asked to run.
  const sources = new Map([...collected.locations, ...inventory].map((place) => [`${place.kind}\0${place.id}`, place]));
  const inScope = (loc) => (!opts.kind || loc.kind === opts.kind)
    && matchesOnly(sources.get(`${loc.kind}\0${loc.id}`) ?? loc, opts.only);
  if (unsettled(results, collected, inventory).some(inScope)) return true;
  return Boolean(opts.sql) && (sqlResults?.locations ?? []).some((loc) => (
    inScope(loc) && ["remaining", "timeout", "load-error", "error"].includes(loc.status)
  ));
}

function buildTasks(runnable, collected, config) {
  const groupByLoc = new Map();
  for (const group of config.together ?? []) {
    const ids = new Set(group._matched ?? []);
    for (const loc of runnable) if (ids.has(loc.id)) groupByLoc.set(loc.id, group);
  }
  const tasks = [];
  const seenGroups = new Set();
  for (const loc of runnable) {
    const group = groupByLoc.get(loc.id);
    if (group) {
      if (seenGroups.has(group)) continue;
      seenGroups.add(group);
      const members = collected.locations.filter((l) => !l.sql && group._matched.includes(l.id));
      tasks.push({ kind: "group", group, locations: members, extra: group._extra });
    } else {
      tasks.push({ kind: "single", locations: [loc] });
    }
  }
  return tasks;
}

function workerCountFromEnv() {
  const workers = Number(process.env.GUARDS_WORKERS);
  if (Number.isInteger(workers) && workers >= 1) return workers;
  return Math.max(1, Math.min(12, Math.floor(availableParallelism() / 2)));
}

/**
 * Break every place again, but run only the test recorded in results.json.
 * Nothing is written: a recorded test that no longer fails makes this run fail.
 */
async function runRecorded(opts, collected, inventory) {
  const existing = readJson(resultsPath, null);
  const recorded = new Map((existing?.locations ?? []).map((l) => [`${l.kind}\0${l.id}`, l]));
  const problems = [];
  const [shard, shards] = opts.shard;
  if ((!opts.kind || opts.kind === "operations") && shard === 1) {
    const info = await runOperations({
      root, project: collected.project, collected, config, only: opts.only,
      onProgress: (line) => console.log(line),
    });
    for (const loc of info.locations) {
      if (!["found", "exception", "note"].includes(loc.status)) problems.push(`operations ${loc.id}（${loc.status}）`);
    }
    console.log(`[recorded] 操作と認証方法 ${info.locations.length}件（全体 ${inventory.length}件）`);
  }
  const runnable = collected.locations.filter((loc) => (
    loc.kind !== "operations" && !loc.sql && !loc.note && !loc.mutationSkipped && loc.status !== "exception"
    && (!opts.kind || loc.kind === opts.kind) && matchesOnly(loc, opts.only)
  ));
  const testsOf = (task) => [...new Set(task.locations.flatMap(
    (loc) => recorded.get(`${loc.kind}\0${loc.id}`)?.foundBy ?? [],
  ))];
  const tasks = [];
  for (const task of buildTasks(runnable, collected, config)) {
    const results = task.locations.map((loc) => recorded.get(`${loc.kind}\0${loc.id}`));
    const current = results.every((result, index) => isCurrent(result, task.locations[index]));
    if (current && testsOf(task).length) tasks.push(task);
    else if (shard === 1) problems.push(`${task.locations.map((l) => l.id).join(" + ")}（今の設定で確かめた記録がない）`);
  }
  // Places noticed by the same test are neighbours, so few tests need a plain run in more than one shard.
  tasks.sort((a, b) => testsOf(a)[0].localeCompare(testsOf(b)[0]));
  const mine = tasks.slice(
    Math.floor(tasks.length * (shard - 1) / shards), Math.floor(tasks.length * shard / shards),
  );
  const files = [...new Set(mine.flatMap(testsOf))].sort();
  const workers = workerCountFromEnv();
  let found = 0;
  if (mine.length) {
    const baseline = await runPlainBaseline({
      root, files, workers,
      onProgress: (line) => console.log(line),
    });
    const baselineByFile = new Map(baseline.map((record) => [record.file, record]));
    for (const record of baseline) if (!record.ok) problems.push(`${record.file}（壊す前から失敗する: ${record.reason}）`);
    const mutationBase = makeTempDir("surf-guards-mut-");
    try {
      const pool = await createWorkerPool(root, mutationBase, Math.min(workers, mine.length));
      const queue = [...mine];
      await Promise.all(pool.map(async (worker) => {
        for (;;) {
          const task = queue.shift();
          if (!task) return;
          const tests = testsOf(task).filter((file) => baselineByFile.get(file)?.ok);
          const label = task.locations.map((l) => l.id).join(" + ");
          const outcome = tests.length
            ? await testGroupOnWorker(worker, { locations: [...task.locations, ...(task.extra ?? [])] }, { tests, baselineByFile })
            : { status: "not-run" };
          if (outcome.status === "found") found += 1;
          else problems.push(`${label}（${outcome.reason ?? outcome.status}）`);
          console.log(`${outcome.status === "found" ? "OK" : "NG"} ${label}`);
        }
      }));
    } finally {
      removeTempDir(mutationBase);
    }
  }
  console.log(`[recorded] ${shard}/${shards}: 壊した ${mine.length}（組は1と数える） / 記録した試験が失敗した ${found} / 問題 ${problems.length}`);
  for (const problem of problems) console.error(`NG ${problem}`);
  if (problems.length) process.exitCode = 1;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { usage(); return; }
  installCleanup();
  config._runSql = opts.sql;
  const collected = collectAll(root, config);
  const inventory = await operationInventory(root);
  const groupOf = new Map((config.together ?? []).flatMap((group) => (group._matched ?? []).map((id) => [id, group])));
  for (const loc of collected.locations) if (loc.kind !== "operations") loc.basis = basisOf(loc, groupOf.get(loc.id));
  const basisByKey = new Map([...collected.locations, ...inventory].map((l) => [`${l.kind}\0${l.id}`, l.basis]));

  if (opts.list) {
    for (const problem of collected.problems) console.log(`問題: ${problem}`);
    const all = [
      ...collected.locations.filter((l) => l.kind !== "operations")
        .map((l) => ({ kind: l.kind, id: l.id, sql: Boolean(l.sql) })),
      ...inventory.map((item) => ({ kind: item.kind, id: item.id })),
    ];
    for (const item of all) console.log(`${item.kind} ${item.sql ? "[sql] " : ""}${item.id}`);
    const counts = {};
    for (const item of all) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    console.log(`合計: ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(" ")}`);
    if (collected.problems.length) process.exitCode = 1;
    return;
  }

  if (opts.check) {
    const existing = readJson(resultsPath, null);
    if (!existing || !Array.isArray(existing.locations)) {
      console.error("results.json がない、または locations がない");
      process.exitCode = 1;
      return;
    }
    const current = [
      ...collected.locations.filter((l) => l.kind !== "operations" && !l.sql).map((l) => `${l.kind}\0${l.id}`),
      ...inventory.map((l) => `${l.kind}\0${l.id}`),
    ];
    const { added, removed } = diffLocationLists(current, existing.locations);
    const currentSql = collected.locations.filter((l) => l.kind === "authz" && l.sql).length;
    const sqlChanged = existing.summary?.authz?.sql !== undefined
      && existing.summary.authz.sql !== currentSql;
    for (const p of collected.problems) console.log(`問題: ${p}`);
    if (added.length) {
      console.log(`増えた場所: ${added.length}件`);
      for (const id of added) console.log(`  + ${id}`);
    }
    if (removed.length) {
      console.log(`減った場所: ${removed.length}件`);
      for (const id of removed) console.log(`  - ${id}`);
    }
    if (sqlChanged) console.log(`SQL条件の数: ${existing.summary.authz.sql} -> ${currentSql}`);
    const open = unsettled(existing, collected, inventory).filter((loc) => !added.includes(`${loc.kind}\0${loc.id}`) && !added.includes(`${loc.kind} ${loc.id}`));
    if (open.length) {
      console.log(`確かめ終わっていない場所: ${open.length}件`);
      for (const loc of open) console.log(`  ! ${loc.kind} ${loc.id}（${loc.status}）`);
    }
    if (added.length || removed.length || sqlChanged || open.length || collected.problems.length) {
      console.error("guards: --check NG（results.json が今のコードと合わない。npm run check:guards -- --new で確かめる）");
      process.exitCode = 1;
    } else {
      console.log(`guards: --check OK（${current.length}か所、SQL条件 ${currentSql}件）`);
    }
    return;
  }

  if (opts.missed && !opts.kind && !opts.only && !opts.resume && !opts.newOnly && !opts.sql) {
    const existing = readJson(resultsPath, null);
    if (!existing || !Array.isArray(existing.locations)) {
      console.error("results.json がない、または locations がない");
      process.exitCode = 1;
      return;
    }
    printMissed(existing, collected);
    return;
  }

  if (collected.problems.length) {
    for (const problem of collected.problems) console.error(`問題: ${problem}`);
    console.error("guards: 設定または収集に問題がある");
    process.exitCode = 1;
    return;
  }

  if (opts.recorded) {
    await runRecorded(opts, collected, inventory);
    return;
  }

  const existing = readJson(resultsPath, null);
  const state = readJson(statePath, { marker: null });
  const signature = runSignature(root, collected.locations);
  const progress = opts.resume ? loadProgress(progressPath, signature) : new Map();
  if (opts.resume) console.log(`[resume] 同じ内容で終わっている ${progress.size}件を使う`);
  if (!progress.size) startProgress(progressPath, signature);
  const resultMap = startingResults(existing, progress, opts);
  const setResult = (loc, result) => {
    const key = `${loc.kind}\0${loc.id}`;
    const judged = { ...result, basis: basisByKey.get(key) };
    resultMap.set(key, judged);
    progress.set(key, judged);
    appendProgress(progressPath, judged);
  };
  for (const loc of collected.locations) {
    if (loc.kind === "operations" || loc.sql) continue;
    const key = `${loc.kind}\0${loc.id}`;
    if (loc.status === "exception") {
      resultMap.set(key, {
        kind: loc.kind, id: loc.id, status: "exception", foundBy: [], basis: loc.basis,
        reason: loc.reason,
      });
    } else if (loc.note || loc.mutationSkipped) {
      resultMap.set(key, {
        kind: loc.kind, id: loc.id, status: "note", foundBy: [], basis: loc.basis,
        reason: loc.note ?? "対象外",
      });
    }
  }

  const wantOps = !opts.kind || opts.kind === "operations";
  if (wantOps) {
    const selectedOps = opts.only ? inventory.filter((item) => item.id.includes(opts.only)) : inventory;
    if (opts.only && !selectedOps.length) {
      // No operation matches this --only filter; keep prior operation results.
    } else {
      const reuseOps = (opts.resume || opts.newOnly)
        && selectedOps.every((item) => isCurrent((opts.newOnly ? resultMap : progress).get(`${item.kind}\0${item.id}`), item));
      if (reuseOps) {
        console.log("[operations] 既存の結果を使う");
      } else {
        const opsInfo = await runOperations({
          root, project: collected.project, collected, config,
          only: opts.only,
          onProgress: (line) => console.log(line),
        });
        for (const loc of opsInfo.locations) {
          setResult(loc, loc);
        }
      }
    }
  }

  const previous = new Map((existing?.locations ?? []).map((l) => [`${l.kind}\0${l.id}`, l]));
  const runnable = [];
  for (const loc of collected.locations) {
    if (loc.kind === "operations") continue;
    if (opts.kind && opts.kind !== "operations" && loc.kind !== opts.kind) continue;
    if (opts.kind === "operations") continue;
    if (!matchesOnly(loc, opts.only)) continue;
    if (loc.status === "exception" || (loc.sql && !opts.sql) || loc.note || loc.mutationSkipped) continue;
    const key = `${loc.kind}\0${loc.id}`;
    if (opts.newOnly && isCurrent(previous.get(key), loc)) continue;
    if (opts.resume && progress.has(key)) continue;
    runnable.push(loc);
  }

  const workers = workerCountFromEnv();

  const tasks = buildTasks(runnable, collected, config);

  let sqlResults = null;
  const writeAll = () => {
    const results = buildResults(collected, config, resultMap, inventory, opts);
    writeJson(resultsPath, results);
    if (opts.sql) {
      sqlResults = buildSqlResults(collected, resultMap, opts);
      writeJson(sqlResultsPath, sqlResults);
    }
    return results;
  };

  if (tasks.length) {
    const files = testFileList(root);
    const markerSignature = `${signature}:markers-v2`;
    let baseline = null;
    if (state.baselineSignature === signature && Array.isArray(state.baseline)) {
      baseline = state.baseline;
    } else if (state.signature === signature && Array.isArray(state.marker?.tests)) {
      baseline = state.marker.tests;
    }
    let traceMarker = null;
    if (state.markerSignature === markerSignature && state.marker?.trace && !state.marker?.tests) {
      traceMarker = state.marker;
    }
    if (baseline && traceMarker) {
      console.log("[trace] 同じ内容の基線と印の記録を使う");
    } else {
      if (baseline) {
        console.log("[trace] 同じ内容の印なしの結果を使う");
      } else {
        console.log(`[trace] 印なしで全試験を動かす（${workers}並列）`);
        baseline = await runPlainBaseline({
          root, files, workers,
          onProgress: (line) => console.log(line),
        });
        const passed = baseline.filter((record) => record.ok).length;
        console.log(`[trace] 印なしの結果: ${passed}/${baseline.length}ファイルが通過`);
        writeJson(statePath, { baselineSignature: signature, baseline });
      }
      if (!traceMarker) {
        const baselineByFile = new Map(baseline.map((record) => [record.file, record]));
        console.log(`[trace] 印を入れた写しで全試験を動かす（${workers}並列）`);
        const traceRecords = await runMarkerTrace({
          root, locations: collected.locations, files, workers, baselineByFile,
          onProgress: (line) => console.log(line),
        });
        const hits = {};
        for (const record of traceRecords) {
          for (const id of record.hits) {
            if (!hits[id]) hits[id] = [];
            hits[id].push(record.file);
          }
        }
        const failures = traceRecords.filter((record) => !record.ok)
          .map((record) => ({ file: record.file, reason: record.reason ?? "失敗", status: record.status, timedOut: record.timedOut }));
        for (const failure of failures) {
          console.log(`[trace] 印入りで落ちた試験: ${failure.file}（${failure.reason}）`);
        }
        traceMarker = {
          trace: traceRecords.map(({ hits: _hits, ...record }) => record),
          hits,
          failures,
        };
        writeJson(statePath, { baselineSignature: signature, baseline, markerSignature, marker: traceMarker });
        console.log(`[trace] 完了: 印なし ${baseline.filter((record) => record.ok).length}/${baseline.length}、印入りで落ちた ${failures.length}ファイル、${Object.keys(hits).length}地点を確認`);
      }
    }
    const marker = { ...traceMarker, tests: baseline };
    const baselineByFile = new Map((marker.tests ?? []).map((t) => [t.file, t]));
    const hitsById = marker.hits ?? {};
    const mutationBase = makeTempDir("surf-guards-mut-");
    try {
      const workerCount = Math.max(1, Math.min(workers, tasks.length));
      const pool = await createWorkerPool(root, mutationBase, workerCount);
      console.log(`[run] 作業用の写しを${workerCount}個用意し、使い回す`);
      const runTask = async (task, worker) => {
        // The test that noticed this place last time is the most likely one to notice it again.
        const last = new Set(task.locations.flatMap((loc) => previous.get(`${loc.kind}\0${loc.id}`)?.foundBy ?? []));
        const tests = [...new Set([...(task.group?.tests ?? []), ...[...task.locations, ...(task.extra ?? [])].flatMap((loc) => hitsById[loc.id] ?? [])])]
          .filter((file) => baselineByFile.get(file)?.ok)
          .sort((a, b) => Number(last.has(b)) - Number(last.has(a)) || (baselineByFile.get(a)?.durationMs ?? 1e9) - (baselineByFile.get(b)?.durationMs ?? 1e9) || a.localeCompare(b));
        if (!tests.length) {
          for (const loc of task.locations) {
            const result = {
              kind: loc.kind, id: loc.id, status: "remaining", foundBy: [],
              reason: "どの試験でも条件が成り立たない", tests: 0,
            };
            setResult(loc, result);
          }
          console.log(`見逃し ${task.locations.map((l) => l.id).join(" + ")}（どの試験でも条件が成り立たない）`);
          return { status: "remaining" };
        }
        if (task.kind === "group") {
          const outcome = await testGroupOnWorker(worker, {
            locations: [...task.locations, ...task.extra],
          }, { tests, baselineByFile });
          for (const loc of task.locations) {
            const result = {
              kind: loc.kind, id: loc.id, status: outcome.status,
              foundBy: outcome.foundBy ?? [], together: true,
            };
            if (outcome.status === "remaining") {
              result.reason = "通ったが失敗しない";
              result.tests = tests.length;
            } else if (outcome.reason) {
              result.reason = outcome.reason;
            }
            setResult(loc, result);
          }
          console.log(`${outcome.status === "found" ? "OK" : "NG"} 組 ${task.locations.map((l) => l.id).join(" + ")}${outcome.foundBy?.length ? ` -> ${outcome.foundBy[0]}` : ""}`);
          return outcome;
        }
        const loc = task.locations[0];
        const outcome = await testLocationOnWorker(worker, loc, { tests, baselineByFile });
        const result = {
          kind: loc.kind, id: loc.id, status: outcome.status,
          foundBy: outcome.foundBy ?? [],
        };
        if (outcome.status === "remaining") {
          result.reason = "通ったが失敗しない";
          result.tests = tests.length;
        } else if (outcome.reason) {
          result.reason = outcome.reason;
        }
        setResult(loc, result);
        const mark = outcome.status === "found" ? "OK"
          : outcome.status === "remaining" ? "NG" : outcome.status.toUpperCase();
        console.log(`${mark} ${loc.kind} ${loc.id}${outcome.foundBy?.length ? ` -> ${outcome.foundBy[0]}` : outcome.status === "remaining" ? "（見逃し）" : ` (${outcome.status})`}`);
        return outcome;
      };
      const queue = [...tasks];
      const timedOutTasks = [];
      await Promise.all(pool.map(async (worker) => {
        for (;;) {
          const task = queue.shift();
          if (!task) return;
          const outcome = await runTask(task, worker);
          if (outcome?.status === "timeout") timedOutTasks.push(task);
        }
      }));
      for (const task of timedOutTasks) {
        console.log(`[retry] 時間切れの場所を1つずつ再試行: ${task.locations.map((l) => l.id).join(" + ")}`);
        await runTask(task, pool[0]);
      }
      const finalResults = writeAll();
      printSummary(finalResults);
      if (opts.missed) printMissed(finalResults, collected);
      if (existsSync(progressPath)) rmSync(progressPath, { force: true });
      if (hasFailures(finalResults, sqlResults, opts, collected, inventory)) process.exitCode = 1;
    } finally {
      removeTempDir(mutationBase);
    }
    return;
  }

  const results = writeAll();
  printSummary(results);
  if (opts.missed) printMissed(results, collected);
  if (existsSync(progressPath)) rmSync(progressPath, { force: true });
  if (hasFailures(results, sqlResults, opts, collected, inventory)) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`guards: ${error.message}`);
  process.exitCode = 1;
});
