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

/** Walk a syntax tree, passing the closest parent node. */
export function walk(node, visit, parent = null) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) { for (const child of node) walk(child, visit, parent); return; }
  if (typeof node.type === "string") visit(node, parent);
  for (const [key, child] of Object.entries(node)) {
    if (key !== "loc" && key !== "range") walk(child, visit, node);
  }
}

export function nodeSource(text, node) {
  return text.slice(node.start, node.end);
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
