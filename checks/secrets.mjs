// Check Git history, current files, public assets and dist/index.js for secrets.
// Usage: node checks/secrets.mjs [repository-root]
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync, rawTransferSupported } from "oxc-parser";
import { finish, git, lineLookup, listFiles, loadConfig, sha256, walkTypes, withTemp } from "./lib.mjs";

const root = resolve(process.argv[2] ?? ".");
const parseOptions = { rawTransfer: rawTransferSupported() };
const config = await loadConfig(root);
const { allow = [], localUrls = [], keyPrefixes = [] } = config.secrets ?? {};
const problems = [];
const report = (id, file, line, message) => problems.push(`${id} ${file}:${line}: ${message}`);

for (const entry of allow) {
  if (!entry || !/^[a-f0-9]{64}$/.test(entry.sha256 ?? "")) report("C-00.config.secret", "checks/config.mjs", 1, "秘密の許可に sha256 がない");
  if (!entry?.reason || !String(entry.reason).trim()) report("C-00.config.secret", "checks/config.mjs", 1, "秘密の許可に理由がない");
}
const configuredPrefixes = new Set();
for (const entry of keyPrefixes) {
  if (typeof entry?.prefix !== "string" || !/^surf_[a-z0-9]+_v\d+_$/.test(entry.prefix)) report("C-00.config.prefix", "checks/config.mjs", 1, "鍵の接頭辞の形式が正しくない");
  if (!entry?.reason || !String(entry.reason).trim()) report("C-00.config.prefix", "checks/config.mjs", 1, "鍵の接頭辞に理由がない");
  if (configuredPrefixes.has(entry?.prefix)) report("C-00.config.prefix", "checks/config.mjs", 1, "鍵の接頭辞が重複している");
  configuredPrefixes.add(entry?.prefix);
}
for (const entry of localUrls) {
  if (!entry?.reason || !String(entry.reason).trim()) report("C-00.config.url", "checks/config.mjs", 1, "手元のDB URLの許可に理由がない");
}
if (problems.length) { finish("secrets", problems, ""); process.exit(1); }

const current = listFiles(root);
const extras = [];
if (existsSync(join(root, "dist", "index.js"))) extras.push("dist/index.js");
const allCurrent = [...new Set([...current, ...extras])];
if (!allCurrent.length) {
  report("C-09a.files", ".", 1, "調べるファイルが1件もない");
  finish("secrets", problems, "");
  process.exit(1);
}

// One list for both the quick line test and the exact match, so the two cannot drift apart.
const SECRET_WORDS = "secret|passw(?:or)?d|passphrase|token|api[_-]?key|access[_-]?key|private[_-]?key|signing[_-]?key|credential";
const NAME = `[\\w.-]*(?:${SECRET_WORDS})[\\w.-]*`;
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
const objectFormat = git(root, "rev-parse", "--show-object-format").trim() === "sha256" ? "sha256" : "sha1";
const gitBlobOid = (buffer) => createHash(objectFormat)
  .update(`blob ${buffer.length}\0`).update(buffer).digest("hex");

// Collect key prefixes used by issuing and verifying code, then compare with config.
const codePrefixLocations = new Map();
for (const file of listFiles(root).filter((f) => /^(src|local)\//.test(f) && /\.([mc]?[jt]s|[jt]sx)$/.test(f) && !f.endsWith(".d.ts") && !f.includes("/node_modules/"))) {
  const text = readFileSync(join(root, file), "utf8");
  const line = lineLookup(text);
  const { program } = parseSync(file, text, parseOptions);
  walkTypes(program, ["Literal", "TemplateElement"], (node) => {
    const values = [];
    if (node.type === "Literal" && typeof node.value === "string") values.push(node.value);
    else if (node.type === "Literal" && node.regex?.pattern) values.push(node.regex.pattern);
    else if (node.type === "TemplateElement" && typeof node.value?.cooked === "string") values.push(node.value.cooked);
    for (const value of values) {
      for (const match of value.matchAll(/surf_[a-z0-9]+_v\d+_/g)) {
        if (!codePrefixLocations.has(match[0])) codePrefixLocations.set(match[0], { file, line: line(node.start) });
      }
    }
  });
}
for (const prefix of codePrefixLocations.keys()) {
  if (!configuredPrefixes.has(prefix)) report("C-09a.prefix", "checks/config.mjs", 1, "鍵の接頭辞が発行・検証のコードにあるが一覧にない");
}
for (const prefix of configuredPrefixes) {
  if (!codePrefixLocations.has(prefix)) report("C-09a.prefix", "checks/config.mjs", 1, "鍵の接頭辞が発行・検証のコードにない");
}
const detectionPrefixes = [...new Set([...configuredPrefixes, ...codePrefixLocations.keys()])].filter((p) => p);
const prefixPattern = detectionPrefixes.length
  ? new RegExp(`(${detectionPrefixes.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})[A-Za-z0-9_-]{16,}`, "g")
  : null;

if (git(root, "rev-parse", "--is-shallow-repository").trim() === "true") {
  report("C-09a.history", ".git", 1, "Gitの履歴が途中からしかない。fetch-depth: 0 で全履歴を取得してから調べる");
}

const SECRET_WORD = new RegExp(SECRET_WORDS, "i");
function searchUnshaped(text, place) {
  const context = place.context ? `${place.context} ` : "";
  for (const [i, raw] of text.split("\n").entries()) {
    const fileLine = (place.lineNumber ?? 1) + i;
    if (raw.length > 5_000_000) {
      report("C-09a.limit", place.file, fileLine, "1行が長すぎて調べられない");
      continue;
    }
    if (SECRET_WORD.test(raw)) {
      const found = [
        ...[...raw.matchAll(quoted)].map((m) => [m[1], m[3]]),
        ...[...raw.matchAll(bare)].map((m) => [m[1], m[2]]),
      ];
      for (const [, value] of found) {
        if (!looksRandom(value) || isName(value) || allowed(value)) continue;
        report("C-09a.value", place.file, fileLine, `${context}秘密らしい値がある（sha256 ${sha256(value)}）`);
      }
    }
    if (raw.includes("Bearer")) {
      for (const match of raw.matchAll(bearer)) {
        const value = match[2];
        if (!looksRandom(value) || isName(value) || allowed(value)) continue;
        report("C-09a.value", place.file, fileLine, `${context}秘密らしい値がある（sha256 ${sha256(value)}）`);
      }
    }
    if (prefixPattern && detectionPrefixes.some((prefix) => raw.includes(prefix))) {
      for (const match of raw.matchAll(prefixPattern)) {
        const value = match[0];
        if (allowed(value)) continue;
        report("C-09a.prefix", place.file, fileLine, `${context}鍵の形の値がある（sha256 ${sha256(value)}）`);
      }
    }
  }
}

function currentPlace(file) {
  return { file, lineNumber: 1 };
}

await withTemp(async (work) => {
  const scan = join(work, "scan");
  mkdirSync(scan);
  const entries = [];
  const put = (display, content, extHint = ".txt", context = "") => {
    const index = entries.length;
    const name = `${index}${extname(extHint).slice(0, 12) || ".txt"}`;
    writeFileSync(join(scan, name), content);
    entries.push({ name, display, context, content: Buffer.isBuffer(content) ? null : content, binary: Buffer.isBuffer(content) });
    return name;
  };

  const currentOids = new Set();
  const currentData = new Map();
  for (const file of allCurrent) {
    const raw = readFileSync(join(root, file));
    currentOids.add(gitBlobOid(raw));
    currentData.set(file, raw);
  }

  let historyCommits = 0;
  let historyBlobs = 0;
  let historyBinary = 0;
  // Only a repository without any commit has no history to read.
  const refs = spawnSync("git", ["-C", root, "for-each-ref", "--count=1"], { encoding: "utf8" });
  const born = spawnSync("git", ["-C", root, "rev-parse", "--quiet", "--verify", "HEAD"], { encoding: "utf8" });
  const empty = refs.status === 0 && !refs.stdout.trim() && born.status === 1;
  const revList = (...args) => {
    if (empty) return [];
    try { return git(root, "rev-list", ...args, "HEAD", "--branches", "--tags", "--remotes").split("\n").filter(Boolean); }
    catch { report("C-09a.history", ".git", 1, "Gitの履歴を読めない"); return []; }
  };
  const commits = revList();
  if (commits.length) {
    const objects = revList("--objects");
    const oidPaths = new Map();
    const objectOids = [];
    const seen = new Set();
    for (const line of objects) {
      const split = line.indexOf(" ");
      const oid = split < 0 ? line : line.slice(0, split);
      const path = split < 0 ? "" : line.slice(split + 1);
      if (!seen.has(oid)) { seen.add(oid); objectOids.push(oid); if (path) oidPaths.set(oid, path); }
    }
    let checkOutput = "";
    if (objectOids.length) {
      const checked = spawnSync("git", ["-C", root, "cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], {
        input: `${objectOids.join("\n")}\n`, encoding: "utf8", maxBuffer: 1 << 28,
      });
      if (checked.status !== 0) report("C-09a.history", ".git", 1, "Gitのオブジェクトを調べられない");
      else checkOutput = checked.stdout;
    }
    const blobOids = [];
    const blobSizes = new Map();
    const objectTypes = new Map();
    const commitOids = new Set(commits);
    if (checkOutput) {
      let checkedCount = 0;
      for (const line of checkOutput.split("\n")) {
        if (!line) continue;
        checkedCount += 1;
        const [oid, type, sizeText] = line.split(" ");
        if (!oid || !type) {
          report("C-09a.history", ".git", 1, "Gitのオブジェクトを読めない");
          continue;
        }
        if (type === "missing" || !["commit", "blob", "tree", "tag"].includes(type)) {
          report("C-09a.history", ".git", 1, "Gitのオブジェクトを読めない");
          continue;
        }
        const size = Number(sizeText);
        if (!Number.isInteger(size) || size < 0) {
          report("C-09a.history", ".git", 1, "Gitのオブジェクトを読めない");
          continue;
        }
        objectTypes.set(oid, type);
        if (type === "commit" || type === "tag") commitOids.add(oid);
        if (type !== "blob") continue;
        if (currentOids.has(oid)) continue;
        blobOids.push(oid);
        blobSizes.set(oid, size);
      }
      if (checkedCount !== objectOids.length) {
        report("C-09a.history", ".git", 1, "Gitのオブジェクトを読めない");
      }
    }
    const inputOids = [...new Set([...blobOids, ...commitOids])];
    if (inputOids.length) {
      const BATCH_BYTES = 4 * 1024 * 1024;
      const groups = [];
      let group = [];
      let groupBytes = 0;
      for (const oid of inputOids) {
        const size = objectTypes.get(oid) === "blob" ? (blobSizes.get(oid) ?? 0) : 4096;
        if (group.length && groupBytes + size > BATCH_BYTES) {
          groups.push({ oids: group, bytes: groupBytes });
          group = [];
          groupBytes = 0;
        }
        group.push(oid);
        groupBytes += size;
      }
      if (group.length) groups.push({ oids: group, bytes: groupBytes });
      for (const currentGroup of groups) {
        const batch = spawnSync("git", ["-C", root, "cat-file", "--batch"], {
          input: `${currentGroup.oids.join("\n")}\n`,
          maxBuffer: Math.max(1 << 20, Math.ceil(currentGroup.bytes * 1.25) + currentGroup.oids.length * 256 + 65536),
        });
        if (batch.status !== 0 || batch.error) {
          report("C-09a.history", ".git", 1, "Gitの履歴の一部を読めない");
          continue;
        }
        const out = batch.stdout;
        let pos = 0;
        for (const oid of currentGroup.oids) {
          if (pos >= out.length) {
            report("C-09a.history", ".git", 1, "Gitの履歴の一部を読めない");
            break;
          }
          const newline = out.indexOf(10, pos);
          if (newline < 0) {
            report("C-09a.history", ".git", 1, "Gitの履歴の一部を読めない");
            break;
          }
          const header = out.subarray(pos, newline).toString("utf8");
          pos = newline + 1;
          const [got, type, sizeText] = header.split(" ");
          const size = Number(sizeText);
          if (got !== oid || !type || !Number.isInteger(size) || size < 0 || pos + size > out.length) {
            report("C-09a.history", ".git", 1, "Gitの履歴の一部を読めない");
            break;
          }
          const content = out.subarray(pos, pos + size);
          pos += size;
          if (out[pos] === 10) pos += 1;
          else if (pos === out.length && oid === currentGroup.oids.at(-1)) {
            // The final object still needs its record-separating newline.
            report("C-09a.history", ".git", 1, "Gitの履歴の一部を読めない");
            break;
          } else if (pos < out.length) {
            report("C-09a.history", ".git", 1, "Gitの履歴の一部を読めない");
            break;
          }
          if (type === "commit" || type === "tag") {
            // An annotated tag stores its message the same way as a commit.
            historyCommits += 1;
            const separator = content.indexOf("\n\n");
            const message = separator < 0 ? "" : maskLocal(content.subarray(separator + 2).toString("utf8"));
            const display = ".git";
            searchUnshaped(message, {
              file: display, lineNumber: 1, context: "履歴のコミット:",
            });
            put(display, message, ".txt", "履歴のコミット:");
          } else if (type === "blob") {
            historyBlobs += 1;
            const path = oidPaths.get(oid) || "(pathなし)";
            const context = "履歴のblob:";
            if (content.includes(0)) {
              historyBinary += 1;
              put(path, Buffer.from(content), path, context);
            } else {
              const text = maskLocal(content.toString("utf8"));
              searchUnshaped(text, { file: path, lineNumber: 1, context });
              put(path, text, path, context);
            }
          }
        }
      }
      if (historyCommits !== commitOids.size || historyBlobs !== blobOids.length) {
        report("C-09a.history", ".git", 1, "Gitの履歴の一部を読めない");
      }
    }
  }

  for (const file of allCurrent) {
    const raw = currentData.get(file);
    if (raw.includes(0)) {
      put(file, Buffer.from(raw), file);
      continue;
    }
    const text = maskLocal(raw.toString("utf8"));
    searchUnshaped(text, currentPlace(file));
    put(file, text, file);
  }

  const rc = join(work, "rc");
  mkdirSync(rc);
  writeFileSync(join(rc, "rc.json"), JSON.stringify({ rules: [{ id: "@secretlint/secretlint-rule-preset-recommend" }] }));
  writeFileSync(join(rc, "ignore"), "");
  const scriptRoot = fileURLToPath(new URL("..", import.meta.url));
  const bin = [
    join(root, "node_modules", "secretlint", "bin", "secretlint.js"),
    join(scriptRoot, "node_modules", "secretlint", "bin", "secretlint.js"),
  ].find((path) => existsSync(path));
  if (!bin) {
    report("C-09a.secretlint", "checks/secrets.mjs", 1, "secretlint が動かなかった");
  } else if (!entries.length) {
    // No files reached secretlint; the file checks above already failed.
  } else {
    const r = spawnSync(process.execPath, [
      bin, "--maskSecrets", "--no-gitignore", "--format", "json",
      "--secretlintrc", join(rc, "rc.json"), "--secretlintignore", join(rc, "ignore"),
      join(scan, "*"),
    ], { encoding: "utf8", maxBuffer: 1 << 30, cwd: scriptRoot });
    let results = null;
    let invalidJson = false;
    try { results = JSON.parse(r.stdout); }
    catch { invalidJson = true; }
    if (r.error || ![0, 1].includes(r.status)) {
      report("C-09a.secretlint", "checks/secrets.mjs", 1, "secretlint が動かなかった");
    } else if (invalidJson || !Array.isArray(results)) {
      report("C-09a.secretlint-json", "checks/secrets.mjs", 1, "secretlint の結果を JSON の一覧として読めない");
    } else {
      const expected = new Map(entries.map((entry) => [resolve(scan, entry.name), entry]));
      const seen = new Set();
      let malformed = false;
      let invalidFile = false;
      let diagnostics = 0;
      for (const item of results) {
        if (!item || typeof item !== "object" || typeof item.filePath !== "string" || !Array.isArray(item.messages)) {
          malformed = true;
          break;
        }
        const filePath = resolve(item.filePath);
        if (!expected.has(filePath) || seen.has(filePath)) {
          invalidFile = true;
          break;
        }
        seen.add(filePath);
        for (const message of item.messages) {
          if (!message || typeof message !== "object" || typeof message.ruleId !== "string"
            || typeof message.message !== "string" || !Array.isArray(message.range) || message.range.length !== 2
            || !Number.isInteger(message.loc?.start?.line) || message.loc.start.line < 1) {
            malformed = true;
            break;
          }
          diagnostics += 1;
        }
        if (malformed) break;
      }
      if (malformed) {
        report("C-09a.secretlint-json", "checks/secrets.mjs", 1, "secretlint の結果の形が正しくない");
      } else if (invalidFile) {
        report("C-09a.secretlint-unknown", "checks/secrets.mjs", 1, "secretlint が知らないファイルまたは重複したファイルを返した");
      } else if (seen.size !== expected.size) {
        report("C-09a.secretlint-missing", "checks/secrets.mjs", 1, "secretlint の結果に渡したファイルの一部がない");
      } else if (r.status === 1 && diagnostics === 0) {
        report("C-09a.secretlint-status", "checks/secrets.mjs", 1, "secretlint が診断なしで終了コード1を返した");
      } else {
        for (const { filePath, messages } of results) {
          const entry = expected.get(resolve(filePath));
          for (const message of messages) {
            const bytes = readFileSync(filePath);
            const range = message.range;
            let value = "";
            if (Array.isArray(range) && range.length === 2) {
              if (entry?.binary) value = bytes.subarray(range[0], range[1]).toString("utf8");
              else {
                const text = entry?.content ?? bytes.toString("utf8");
                value = text.slice(range[0], range[1]);
              }
            }
            const hash = value ? sha256(value) : "?";
            if (value && allowed(value)) continue;
            const display = entry?.display ?? relative(scan, filePath);
            const context = entry?.context ? `${entry.context} ` : "";
            report("C-09a.secretlint", display, message.loc.start.line, `${context}secretlint が見つけた（sha256 ${hash}、rule ${message.ruleId}）`);
          }
        }
      }
    }
  }
  const binaryText = historyBinary ? `（バイナリ${historyBinary}件はsecretlintのみ）` : "";
  finish("secrets", problems, `履歴はコミット${historyCommits}件・blob${historyBlobs}件${binaryText}、今のファイル${allCurrent.length}件、画面用${allCurrent.filter((f) => f.startsWith("public/")).length}件。C-09a`);
});
