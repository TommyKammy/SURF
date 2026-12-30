// Check Git history, current files, public assets and dist/index.js for secrets.
// Usage: node checks/secrets.mjs [repository-root]
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { finish, git, listFiles, loadConfig, sha256, withTemp } from "./lib.mjs";

const root = resolve(process.argv[2] ?? ".");
const config = await loadConfig(root);
const { allow = [], localUrls = [] } = config.secrets ?? {};
const problems = [];

for (const entry of allow) {
  if (!entry || !/^[a-f0-9]{64}$/.test(entry.sha256 ?? "")) {
    problems.push("設定 checks/config.mjs: 秘密の許可に sha256 がない");
  }
  if (!entry?.reason || !String(entry.reason).trim()) {
    problems.push("設定 checks/config.mjs: 秘密の許可に理由がない");
  }
}
if (problems.length) { finish("secrets", problems, ""); process.exit(1); }

const NAME = "[\\w.-]*(?:secret|passw(?:or)?d|passphrase|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)[\\w.-]*";
const quoted = new RegExp(`(${NAME})["'\`]?\\s*(?::\\s*string\\s*)?[:=]\\s*(["'\`])((?:(?!\\2)[\\x21-\\x7e]){12,})\\2`, "gi");
const bare = new RegExp(`(${NAME})["'\`]?\\s*[:=]\\s*([A-Za-z0-9+/_=~-]{16,})(?![\\w.(\\[])`, "gi");
const bearer = /(Bearer)\s+([A-Za-z0-9+/_=.~-]{20,})/g;
const entropy = (s) => {
  const n = {};
  for (const c of s) n[c] = (n[c] ?? 0) + 1;
  return -Object.values(n).reduce((a, k) => a + (k / s.length) * Math.log2(k / s.length), 0);
};
const looksRandom = (v) => /\d/.test(v) && /[A-Za-z]/.test(v)
  && !/\$\{|^https?:|^\w+:\/\/[^@]*$/.test(v) && entropy(v) >= 3.3;
const isName = (v) => v.split(/[_.:/-]/).length > 1
  && v.split(/[_.:/-]/).every((w) => /^([a-z]+|[A-Z]+|[A-Z][a-z]+)?\d{0,4}$/.test(w));
const allowed = (value) => allow.some((entry) => entry.sha256 === sha256(value));
const urlPattern = (entry) => entry instanceof RegExp ? entry : entry?.pattern instanceof RegExp ? entry.pattern : null;
const localUrl = (url) => localUrls.some((entry) => urlPattern(entry)?.test(url))
  && /^\w+:\/\/([^@/]*@)?(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?]|$)/i.test(url);
const maskLocal = (text) => text.replace(/\b(?:postgres(?:ql)?|mysql|mongodb|redis):\/\/[^\s"'`<>)]+/gi,
  (url) => localUrl(url) ? url.replace(/\/\/[^@/]*@/, "//") : url);

const current = listFiles(root);
const extras = [];
if (existsSync(join(root, "dist", "index.js"))) extras.push("dist/index.js");
const allCurrent = [...new Set([...current, ...extras])];
if (!allCurrent.length) problems.push("C-09a 設定: 調べるファイルが1件もない");

if (git(root, "rev-parse", "--is-shallow-repository").trim() === "true") {
  problems.push("C-09a 設定: Gitの履歴が途中からしかない。fetch-depth: 0 で全履歴を取得してから調べる");
}

function searchUnshaped(text, place) {
  let commit = "";
  let file = "";
  for (const [i, line] of text.split("\n").entries()) {
    if (place === null) {
      if (/^commit [0-9a-f]{40}/.test(line)) commit = line.slice(7, 19);
      else if (/^(\+\+\+|---) [ab]\//.test(line)) file = line.slice(6);
    }
    if (line.length > 5_000_000) {
      problems.push(`C-09a ${place ?? file}: 1行が長すぎて調べられない`);
      continue;
    }
    const found = [
      ...[...line.matchAll(quoted)].map((m) => [m[1], m[3]]),
      ...[...line.matchAll(bare)].map((m) => [m[1], m[2]]),
      ...[...line.matchAll(bearer)].map((m) => [m[1], m[2]]),
    ];
    for (const [name, value] of found) {
      if (!looksRandom(value) || isName(value) || allowed(value)) continue;
      const where = place === null ? `履歴 ${commit} ${file}` : `${place}:${i + 1}`;
      problems.push(`C-09a ${where}: 秘密らしい値がある（name ${name.slice(-40)}、sha256 ${sha256(value)}）`);
    }
  }
}

const scriptRoot = fileURLToPath(new URL("..", import.meta.url));

await withTemp(async (work) => {
  const entries = [];
  const put = (display, content, sourcePath = null) => {
    const index = entries.length;
    const ext = extname(display).slice(0, 12) || ".txt";
    const name = `${index}${ext}`;
    const target = join(work, name);
    if (sourcePath) cpSync(sourcePath, target);
    else writeFileSync(target, content);
    entries.push({ name, display, content });
    return target;
  };

  let history = "";
  const historyLines = [];
  const historyMeta = [];
  if (git(root, "rev-list", "--all", "--max-count=1").trim()) {
    // Branches, tags and fetched branches. Private refs of local tools are never published.
    history = maskLocal(git(root, "log", "HEAD", "--branches", "--tags", "--remotes", "-p", "--cc", "--no-color", "--no-ext-diff", "--no-textconv", "--text"));
  }
  searchUnshaped(history, null);
  if (history) {
    let commit = "";
    let file = "";
    for (const [i, raw] of history.split("\n").entries()) {
      if (/^commit [0-9a-f]{40}/.test(raw)) commit = raw.slice(7, 19);
      else if (/^(\+\+\+|---) [ab]\//.test(raw)) file = raw.slice(6);
      historyLines.push(raw.replace(/^[+-]{1,2}/, ""));
      historyMeta.push({ commit, file, sourceLine: i + 1 });
    }
    for (let i = 0; i < historyLines.length; i += 20_000) {
      const chunk = historyLines.slice(i, i + 20_050);
      const display = `Gitの履歴(${i + 1}-${i + chunk.length})`;
      const target = put(display, chunk.join("\n"));
      entries[entries.length - 1].historyStart = i;
    }
  }

  for (const file of allCurrent) {
    const raw = readFileSync(join(root, file));
    if (raw.includes(0)) {
      put(file, null, join(root, file));
      continue;
    }
    const text = maskLocal(raw.toString("utf8"));
    searchUnshaped(text, file);
    put(file, text);
  }

  const rc = join(work, "rc");
  mkdirSync(rc);
  writeFileSync(join(rc, "rc.json"), JSON.stringify({ rules: [{ id: "@secretlint/secretlint-rule-preset-recommend" }] }));
  writeFileSync(join(rc, "ignore"), "");
  const bin = [
    join(root, "node_modules", "secretlint", "bin", "secretlint.js"),
    join(scriptRoot, "node_modules", "secretlint", "bin", "secretlint.js"),
  ].find((path) => existsSync(path));
  if (!bin) {
    problems.push("C-09a secretlint: 動かなかった（secretlint が見つからない）");
  } else {
    const r = spawnSync(process.execPath, [
      bin, "--maskSecrets", "--no-gitignore", "--format", "json",
      "--secretlintrc", join(rc, "rc.json"), "--secretlintignore", join(rc, "ignore"),
      join(work, "*"),
    ], { encoding: "utf8", maxBuffer: 1 << 28, cwd: scriptRoot });
    let results;
    try { results = JSON.parse(r.stdout); }
    catch { results = null; }
    if (!Array.isArray(results) || r.error || (r.status !== 0 && !(r.status === 1 && results.length > 0))) {
      problems.push(`C-09a secretlint: 動かなかった（終了コード ${r.status ?? "-"}）`);
    } else if (!results.length) {
      problems.push("C-09a secretlint: 調べたファイルが0件");
    } else {
      for (const { filePath, messages } of results) {
        const tempName = relative(work, filePath);
        const entry = entries.find((item) => item.name === tempName);
        for (const message of messages ?? []) {
          const bytes = readFileSync(filePath);
          const range = message.range;
          let value = "";
          if (Array.isArray(range) && range.length === 2) {
            const text = entry?.content ?? bytes.toString("utf8");
            value = typeof text === "string" ? text.slice(range[0], range[1]) : "";
            if (entry?.content === null || entry?.content === undefined) value = bytes.subarray(range[0], range[1]).toString("utf8");
          }
          const hash = value ? sha256(value) : "?";
          if (value && allowed(value)) continue;
          let location;
          if (entry?.historyStart !== undefined) {
            const line = message.loc?.start?.line ?? 1;
            const meta = historyMeta[entry.historyStart + line - 1] ?? { commit: "", file: "" };
            location = `履歴 ${meta.commit} ${meta.file}:${meta.sourceLine ?? line}`;
          } else {
            location = `${entry?.display ?? relative(work, filePath)}:${message.loc?.start?.line ?? "?"}`;
          }
          problems.push(`C-09a ${location}: secretlint が見つけた（${message.ruleId ?? "unknown"}、sha256 ${hash}）`);
        }
      }
    }
  }
  finish("secrets", problems, `履歴${history ? "あり" : "なし"}、今のファイル${allCurrent.length}件、画面用${allCurrent.filter((f) => f.startsWith("public/")).length}件。C-09a`);
});
