// Operation-level checks: remove every authorization guard at once, and
// remove each authentication method's guard in turn.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import {
  MAX_TEST_TIMEOUT_MS, buildCopy, copyRepo, looksLikeLoadError, makeTempDir,
  parallelLimit, removeTempDir, runTestFile,
} from "./runner.mjs";
import { prepareOperationsCopy } from "./mutate.mjs";

export const AUTH_METHODS = [
  { auth: "session", id: "operations:auth:session", label: "画面のセッション" },
  { auth: "scim-key", id: "operations:auth:scim-key", label: "SCIMの鍵" },
  { auth: "scheduler-key", id: "operations:auth:scheduler-key", label: "定時の鍵" },
  { auth: "monitor-key", id: "operations:auth:monitor-key", label: "監視の鍵" },
  { auth: "report-key", id: "operations:auth:report-key", label: "集計用の鍵" },
  { auth: "external-key", id: "operations:auth:external-key", label: "外部クライアントの鍵" },
  { auth: "chat-signature", id: "operations:auth:chat-signature", label: "署名付きWebhook" },
  { auth: "mock-idp-assertion", id: "operations:auth:mock-idp-assertion", label: "模擬IdPのアサーション" },
  { auth: "mock-idp-session", id: "operations:auth:mock-idp-session", label: "模擬IdPの専用セッション" },
];

// Entrances used before anyone is identified: there is no credential to take away.
const WITHOUT_CREDENTIAL = ["none", "local-login", "oidc"];

/** Ways of authenticating that the operations use but nothing above removes. */
export function unknownAuthMethods(entries) {
  const known = new Set([...WITHOUT_CREDENTIAL, ...AUTH_METHODS.map((method) => method.auth)]);
  return [...new Set(entries.map((entry) => entry.auth))].filter((auth) => !known.has(auth));
}

export async function loadEntrypoints(root) {
  const built = await build({
    entryPoints: [join(root, "src/entrypoints.ts")],
    bundle: true, platform: "node", format: "esm", write: false,
  });
  const url = `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`;
  return (await import(url)).ENTRYPOINTS;
}

export async function loadExpected(root) {
  return import(`${pathToFileURL(join(root, "test/entrypoint-roles.expected.mjs")).href}?t=${Date.now()}`);
}

export function patchOperationsTest(copyRoot) {
  const path = join(copyRoot, "test/entrypoint-roles.test.mjs");
  let text = readFileSync(path, "utf8");
  const headerLine = "  const headers = { ...plan.headers };";
  if (!text.includes(headerLine)) throw new Error("entrypoint-roles.test.mjs の headers 行が見つからない");
  text = text.replace(headerLine,
    "  const headers = { ...plan.headers, ...(process.env.GUARDS_PROBE ? { 'x-guard-probe': process.env.GUARDS_PROBE } : {}) };");
  const loopStart = "    for (const entry of ENTRYPOINTS) {\n      const key = keyOf(entry);\n      const row = EXPECTED[key];\n      const deniedPeople = PEOPLE.filter((person) => {";
  if (!text.includes(loopStart)) throw new Error("entrypoint-roles.test.mjs の拒否確認のループが見つからない");
  text = text.replace(loopStart, `    for (const entry of ENTRYPOINTS) {
      const key = keyOf(entry);
      if (process.env.GUARDS_ONLY && !key.includes(process.env.GUARDS_ONLY)) continue;
      if (process.env.GUARDS_AUTH && entry.auth !== process.env.GUARDS_AUTH) continue;
      if (process.env.GUARDS_PART) {
        const [part, count] = process.env.GUARDS_PART.split('/').map(Number);
        if (ENTRYPOINTS.indexOf(entry) % count !== part) continue;
      }
      const row = EXPECTED[key];
      const deniedPeople = PEOPLE.filter((person) => {
        if (process.env.GUARDS_PEOPLE && !process.env.GUARDS_PEOPLE.split(',').includes(person)) return false;`);
  writeFileSync(path, text);
}

export function partitionEntries(entries, groups) {
  const count = Math.max(1, Math.trunc(groups));
  const buckets = Array.from({ length: count }, (_, index) => ({ index, items: [] }));
  entries.forEach((entry, index) => {
    buckets[index % count].items.push({ index, entry });
  });
  const seen = new Set();
  for (const bucket of buckets) {
    for (const item of bucket.items) {
      if (seen.has(item.index)) throw new Error(`操作の組が重複: ${item.index}`);
      seen.add(item.index);
    }
  }
  if (seen.size !== entries.length) throw new Error(`操作の組に漏れ: ${seen.size}/${entries.length}`);
  return buckets;
}

function parseFailureStatuses(output) {
  const status = new Map();
  const planErrors = new Map();
  for (const match of output.matchAll(/FAIL (.+?) \| (\w+) \| exp (\d+) \| act (\d+)/g)) {
    status.set(`${match[1]}|${match[2]}`, Number(match[4]));
  }
  for (const match of output.matchAll(/FAIL (.+?) \| (\w+) \| exp (\d+) \| plan error ([^\n]*)/g)) {
    planErrors.set(`${match[1]}|${match[2]}`, match[4]);
  }
  return { status, planErrors };
}

function operationReason(config, key) {
  const path = key.slice(key.indexOf(" ") + 1);
  for (const rule of config.operations?.reasons ?? []) {
    if (!rule?.reason) continue;
    if (rule.key && rule.key === key) return rule.reason;
    if (rule.prefix && path.startsWith(rule.prefix)) return rule.reason;
  }
  return null;
}

function unionGroups(...grouped) {
  const map = new Map();
  for (const items of grouped) {
    for (const [k, v] of items) map.set(k, v);
  }
  return map;
}

/** Count every operation of one authentication method individually. */
export function summarizeAuthMethod(entries, expected, statuses) {
  const perOperation = entries.map((entry) => {
    const key = `${entry.method} ${entry.path}`;
    const expectedNone = expected[key]?.none;
    const checked = typeof expectedNone === "number" && expectedNone >= 400;
    const actual = statuses.get(`${key}|none`) ?? expectedNone;
    const broken = checked && actual !== expectedNone;
    return { key, expected: expectedNone, actual, checked, broken };
  });
  const checked = perOperation.filter((item) => item.checked);
  const broken = checked.filter((item) => item.broken);
  const unchanged = checked.filter((item) => !item.broken);
  return {
    operations: checked.length,
    broken: broken.length,
    unchanged,
    perOperation,
    status: !checked.length ? "note" : unchanged.length ? "remaining" : "found",
  };
}

function publicExceptionReason() {
  return "認証も拒否もない公開入口";
}

export async function runOperations({
  root, project, collected, config, only = null, onProgress,
}) {
  const entriesAll = await loadEntrypoints(root);
  const { EXPECTED, PEOPLE, FIXTURE_DENIED_CELLS } = await loadExpected(root);
  const entries = only ? entriesAll.filter((entry) => `${entry.method} ${entry.path}`.includes(only)) : entriesAll;
  const opsDir = makeTempDir("surf-guards-ops-");
  try {
    const copyRoot = join(opsDir, "repo");
    copyRepo(root, copyRoot);
    prepareOperationsCopy(copyRoot, project, collected);
    patchOperationsTest(copyRoot);
    await buildCopy(copyRoot, root);

    const groups = Number(process.env.GUARDS_OPERATION_GROUPS) || Number(config.operations?.groups) || 4;
    const buckets = partitionEntries(entries, groups);
    onProgress?.(`[operations] ${entries.length}件を${buckets.length}組に分けた（漏れなし）`);

    const runBucket = async (bucket) => {
      const run = await runTestFile(copyRoot, "test/entrypoint-roles.test.mjs", {
        timeoutMs: MAX_TEST_TIMEOUT_MS,
        env: {
          ...(only ? { GUARDS_ONLY: only } : {}),
          GUARDS_PROBE: "authz",
          GUARDS_PART: `${bucket.index}/${buckets.length}`,
        },
        extraArgs: ["--test-name-pattern=denied roles"],
      });
      const timedOut = run.timedOut;
      const loadError = !timedOut && looksLikeLoadError(run.output);
      return { bucket, output: run.output, timedOut, loadError };
    };
    const bucketRuns = new Array(buckets.length);
    await parallelLimit(buckets, buckets.length, async (bucket) => {
      bucketRuns[bucket.index] = await runBucket(bucket);
    });
    for (let index = 0; index < bucketRuns.length; index += 1) {
      if (!bucketRuns[index].timedOut) continue;
      onProgress?.(`[operations] 組 ${index + 1}/${buckets.length} を1組ずつ再試行`);
      bucketRuns[index] = await runBucket(buckets[index]);
    }
    await parallelLimit(buckets, buckets.length, async (bucket) => {
      const run = bucketRuns[bucket.index];
      if (run.timedOut) throw new Error(`operations group ${bucket.index} が時間切れ`);
      if (run.loadError) throw new Error(`operations group ${bucket.index} の読み込み失敗: ${run.output.slice(-400)}`);
      onProgress?.(`[operations] 組 ${bucket.index + 1}/${buckets.length} 完了`);
    });
    const parsed = unionGroups(...bucketRuns.map((run) => parseFailureStatuses(run.output).status));
    const planErrors = unionGroups(...bucketRuns.map((run) => parseFailureStatuses(run.output).planErrors));

    // Authentication methods: the method of a chosen operation is part of its judgement, and
    // a method is always judged with every operation that belongs to it.
    const methods = AUTH_METHODS.filter((m) => !only || m.id.includes(only) || m.auth.includes(only)
      || entriesAll.some((e) => e.auth === m.auth && `${e.method} ${e.path}`.includes(only)));
    const methodEntriesFor = (method) => entriesAll.filter((entry) => entry.auth === method.auth);
    const runMethod = async (method, methodEntries) => {
      if (!methodEntries.length) return { method, methodEntries, status: "note" };
      const run = await runTestFile(copyRoot, "test/entrypoint-roles.test.mjs", {
        timeoutMs: MAX_TEST_TIMEOUT_MS,
        env: {
          GUARDS_PROBE: `auth:${method.auth}`,
          GUARDS_AUTH: method.auth,
          GUARDS_PEOPLE: "none",
        },
        extraArgs: ["--test-name-pattern=denied roles"],
      });
      if (run.timedOut) return { method, methodEntries, status: "timeout", output: run.output };
      if (looksLikeLoadError(run.output)) return { method, methodEntries, status: "load-error", output: run.output };
      const { status } = parseFailureStatuses(run.output);
      return { method, methodEntries, status: "done", summary: summarizeAuthMethod(methodEntries, EXPECTED, status) };
    };
    const methodRuns = new Array(methods.length);
    await parallelLimit(methods, Math.min(4, Math.max(1, methods.length)), async (method, index) => {
      methodRuns[index] = await runMethod(method, methodEntriesFor(method));
    });
    for (let index = 0; index < methodRuns.length; index += 1) {
      if (methodRuns[index]?.status !== "timeout") continue;
      onProgress?.(`[operations] 認証 ${methodRuns[index].method.id} を1つずつ再試行`);
      methodRuns[index] = await runMethod(methodRuns[index].method, methodRuns[index].methodEntries);
    }
    const authOutcomes = methodRuns.map((outcome) => outcome);
    const authByKey = new Map();
    for (const outcome of authOutcomes) {
      if (outcome?.status !== "done") continue;
      for (const item of outcome.summary.perOperation) {
        if (authByKey.has(item.key)) continue;
        authByKey.set(item.key, { ...item, auth: outcome.method.auth, methodId: outcome.method.id });
      }
    }

    const locations = [];
    for (const entry of entriesAll) {
      const key = `${entry.method} ${entry.path}`;
      if (only && !key.includes(only)) continue;
      const row = EXPECTED[key];
      if (!row) {
        locations.push({
          id: key, kind: "operations", subtype: "operation", status: "error",
          foundBy: [], reason: "EXPECTED にない操作",
        });
        continue;
      }
      const denied = PEOPLE.filter((person) => person !== "none" && row[person] >= 400
        && !FIXTURE_DENIED_CELLS.includes(`${key}|${person}`));
      const authOutcome = authByKey.get(key);
      if (denied.length) {
        let hasPlanError = false;
        const actual = {};
        for (const person of denied) {
          if (planErrors.has(`${key}|${person}`)) hasPlanError = true;
          actual[person] = parsed.get(`${key}|${person}`) ?? row[person];
        }
        if (hasPlanError) {
          locations.push({
            id: key, kind: "operations", subtype: "operation", status: "error",
            foundBy: [], reason: "拒否確認の準備に失敗", observed: actual,
          });
          continue;
        }
        const flipped = denied.filter((person) => actual[person] !== row[person]);
        if (flipped.length) {
          const non500 = flipped.filter((person) => actual[person] !== 500);
          if (non500.length) {
            locations.push({
              id: key, kind: "operations", subtype: "operation", status: "found",
              foundBy: ["test/entrypoint-roles.test.mjs"],
            });
          } else {
            locations.push({
              id: key, kind: "operations", subtype: "operation", status: "found",
              foundBy: ["test/entrypoint-roles.test.mjs"], only500: true,
              reason: "認可の確認をすべて外すと500だけになった",
            });
          }
          continue;
        }
      }
      if (authOutcome?.checked && authOutcome.broken) {
        locations.push({
          id: key, kind: "operations", subtype: "operation", status: "found",
          foundBy: ["test/entrypoint-roles.test.mjs"],
          reason: "見つけた（認証方式の確認）",
        });
        continue;
      }
      const configured = operationReason(config, key);
      if (!denied.length) {
        if (configured) {
          locations.push({
            id: key, kind: "operations", subtype: "operation", status: "exception",
            foundBy: [], reason: configured,
          });
        } else if (["none", "local-login", "oidc"].includes(entry.auth)) {
          locations.push({
            id: key, kind: "operations", subtype: "operation", status: "exception",
            foundBy: [], reason: publicExceptionReason(),
          });
        } else if (authOutcome?.checked) {
          locations.push({
            id: key, kind: "operations", subtype: "operation", status: "remaining",
            foundBy: [], reason: "認証方式の確認でも期待が崩れない",
          });
        } else {
          locations.push({
            id: key, kind: "operations", subtype: "operation", status: "remaining",
            foundBy: [], reason: "確認できる認証方式がない",
          });
        }
        continue;
      }
      if (configured) {
        locations.push({
          id: key, kind: "operations", subtype: "operation", status: "exception",
          foundBy: [], reason: configured,
        });
      } else {
        locations.push({
          id: key, kind: "operations", subtype: "operation", status: "remaining",
          foundBy: [], reason: "認可の確認をすべて外しても拒否のまま",
        });
      }
    }

    const authLocations = [];
    for (const outcome of authOutcomes) {
      const { method } = outcome;
      if (outcome.status === "note") {
        authLocations.push({
          id: method.id, kind: "operations", subtype: "auth", status: "note",
          foundBy: [], reason: "対象の操作がない",
        });
        continue;
      }
      if (outcome.status === "timeout" || outcome.status === "load-error") {
        authLocations.push({
          id: method.id, kind: "operations", subtype: "auth", status: outcome.status,
          foundBy: [],
        });
        onProgress?.(`[operations] 認証 ${method.id} ${outcome.status === "timeout" ? "時間切れ" : "読み込み失敗"}`);
        continue;
      }
      const summary = outcome.summary;
      if (summary.status === "found") {
        authLocations.push({
          id: method.id, kind: "operations", subtype: "auth", status: "found",
          foundBy: ["test/entrypoint-roles.test.mjs"],
          operations: summary.operations, broken: summary.broken,
        });
      } else if (summary.status === "note") {
        authLocations.push({
          id: method.id, kind: "operations", subtype: "auth", status: "note",
          foundBy: [], operations: 0, broken: 0,
          reason: "認証なしの拒否を期待する操作がない",
        });
      } else {
        authLocations.push({
          id: method.id, kind: "operations", subtype: "auth", status: "remaining",
          foundBy: [], operations: summary.operations, broken: summary.broken,
          reason: `認証を外しても拒否のままの操作が${summary.unchanged.length}件ある`,
          unchanged: summary.unchanged.map((item) => item.key),
        });
      }
      onProgress?.(`[operations] 認証 ${method.id}: ${summary.status === "found" ? "OK" : summary.status === "note" ? "注意" : "NG"}（${summary.operations}操作）`);
    }
    authLocations.sort((a, b) => AUTH_METHODS.findIndex((m) => m.id === a.id) - AUTH_METHODS.findIndex((m) => m.id === b.id));
    locations.push(...authLocations);
    return {
      locations,
      groups: buckets.map((b) => b.items.length),
      authMethods: authLocations,
    };
  } finally {
    removeTempDir(opsDir);
  }
}
