// Shared helpers for the repository checks.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseSync } from "oxc-parser";

export const sha256 = (value) => createHash("sha256").update(value).digest("hex");

export const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], {
  encoding: "utf8", maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "ignore"],
});

/** Load the copy's checks/config.mjs when it has one, otherwise this repository's. */
export async function loadConfig(root, fallback = new URL("./config.mjs", import.meta.url)) {
  const local = join(root, "checks", "config.mjs");
  const url = existsSync(local) ? pathToFileURL(local).href : fallback.href;
  return (await import(url)).default;
}

/** Tracked files plus untracked files that Git would add. */
export function listFiles(root) {
  try { git(root, "rev-parse", "--git-dir"); }
  catch {
    console.error(`設定 ${root}: Gitのリポジトリではない。履歴のない写しなら、git init と1回のコミットをしてから動かす`);
    process.exit(1);
  }
  return git(root, "ls-files", "-coz", "--exclude-standard").split("\0")
    .filter((f) => f && existsSync(join(root, f)) && statSync(join(root, f)).isFile());
}

/** Only files tracked in the Git index. */
export function listTrackedFiles(root) {
  return git(root, "ls-files", "-z").split("\0").filter(Boolean);
}

export function readJsonc(text) {
  const value = (n) => n.type === "ParenthesizedExpression" ? value(n.expression)
    : n.type === "ObjectExpression" ? Object.fromEntries(n.properties.map((p) => [p.key.value ?? p.key.name, value(p.value)]))
    : n.type === "ArrayExpression" ? n.elements.map(value)
    : n.value;
  return value(parseSync("config.ts", `(${text}\n)`).program.body[0].expression);
}

const walkCache = new WeakMap();
function collectNodes(root, parent, out, byType) {
  if (!root || typeof root !== "object") return;
  if (Array.isArray(root)) {
    for (let i = 0; i < root.length; i += 1) collectNodes(root[i], parent, out, byType);
    return;
  }
  if (typeof root.type !== "string") return;
  const entry = { node: root, parent };
  out.push(entry);
  const bucket = byType.get(root.type);
  if (bucket) bucket.push(entry);
  else byType.set(root.type, [entry]);
  for (const key in root) {
    if (key === "loc" || key === "range") continue;
    const child = root[key];
    if (child && typeof child === "object") collectNodes(child, root, out, byType);
  }
}
function cachedWalk(node) {
  let cache = walkCache.get(node);
  if (!cache) {
    const items = [];
    const byType = new Map();
    collectNodes(node, null, items, byType);
    cache = { items, byType };
    walkCache.set(node, cache);
  }
  return cache;
}

/** Walk a syntax tree, passing the closest parent node. */
export function walk(node, visit, parent = null) {
  if (!node || typeof node !== "object") return;
  if (parent === null) {
    const items = cachedWalk(node).items;
    for (let i = 0; i < items.length; i += 1) visit(items[i].node, items[i].parent);
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit, parent);
    return;
  }
  if (typeof node.type === "string") visit(node, parent);
  for (const key in node) {
    if (key === "loc" || key === "range") continue;
    const child = node[key];
    if (child && typeof child === "object") walk(child, visit, node);
  }
}

/** Walk only nodes whose type is in the list, still passing each parent. */
export function walkTypes(node, types, visit) {
  if (!node || typeof node !== "object") return;
  const cache = cachedWalk(node);
  for (const type of types) {
    const bucket = cache.byType.get(type);
    if (!bucket) continue;
    for (let i = 0; i < bucket.length; i += 1) visit(bucket[i].node, bucket[i].parent);
  }
}

export function nodeSource(text, node) {
  return text.slice(node.start, node.end);
}

/** Return a 1-based line number lookup for offsets in text. */
export function lineLookup(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return (offset) => {
    let low = 0, high = starts.length - 1;
    const target = Math.max(0, Number(offset) || 0);
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= target) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}

/** The constant prefix of a literal, template or `+` concatenation. Unknown parts become `?`. */
export function stringPrefix(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral") return node.quasis.map((q) => q.value.cooked ?? q.value.raw).join("?");
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = stringPrefix(node.left), right = stringPrefix(node.right);
    if (left === null && right === null) return null;
    return (left ?? "?") + (right ?? "?");
  }
  if (["ParenthesizedExpression", "TSAsExpression", "TSNonNullExpression", "TSTypeAssertion", "TSSatisfiesExpression"].includes(node.type)) {
    return stringPrefix(node.expression);
  }
  return null;
}

export function isStringLike(node) {
  return node?.type === "Literal" && typeof node.value === "string"
    || node?.type === "TemplateLiteral"
    || (node?.type === "BinaryExpression" && node.operator === "+" && (stringPrefix(node) !== null));
}

const activeTemps = new Set();
let cleanupInstalled = false;
function cleanupTemps() {
  for (const dir of activeTemps) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
  activeTemps.clear();
}
function installCleanup() {
  if (cleanupInstalled) return;
  cleanupInstalled = true;
  process.on("exit", cleanupTemps);
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    process.on(signal, () => { cleanupTemps(); process.exit(code); });
  }
}

/** Create a temporary directory and always remove it, including on interrupt. */
export async function withTemp(use) {
  installCleanup();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "checks-")));
  activeTemps.add(dir);
  try { return await use(dir); }
  finally {
    activeTemps.delete(dir);
    rmSync(dir, { recursive: true, force: true });
  }
}

export function copyFiles(from, files, to) {
  for (const f of files) {
    mkdirSync(dirname(join(to, f)), { recursive: true });
    cpSync(join(from, f), join(to, f));
  }
}

/** Print failures and set the exit status; print a summary on success. */
export function finish(name, problems, summary) {
  if (problems.length) {
    console.error([...new Set(problems)].join("\n"));
    process.exitCode = 1;
  } else {
    console.log(`${name}: OK（${summary}）`);
  }
}
