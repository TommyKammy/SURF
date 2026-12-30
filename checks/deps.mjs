// Check that package manifests agree with committed lockfiles offline and that CI uses npm ci.
// Usage: node checks/deps.mjs [repository-root]
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { finish, lineLookup, listFiles, listTrackedFiles, loadConfig } from "./lib.mjs";

const root = resolve(process.argv[2] ?? ".");
const config = await loadConfig(root);
const { lockfiles = [], forbiddenScopes = [], oldNameExceptions = [] } = config.dependencies ?? {};
const problems = [];
const report = (id, file, line, message) => problems.push(`${id} ${file}:${line}: ${message}`);

if (!lockfiles.length) report("C-00.config.deps", "checks/config.mjs", 1, "依存の lockfile の一覧がない");
if (!Array.isArray(forbiddenScopes) || !forbiddenScopes.length) {
  report("C-00.config.deps", "checks/config.mjs", 1, "入れてはいけない依存の範囲の一覧がない");
}
for (const entry of forbiddenScopes ?? []) {
  if (typeof entry?.scope !== "string" || !/^@[a-z0-9-]+$/i.test(entry.scope) || !String(entry?.reason ?? "").trim()) {
    report("C-00.config.deps", "checks/config.mjs", 1, "入れてはいけない依存の範囲に名前または理由がない");
  }
}
for (const entry of oldNameExceptions ?? []) {
  if (typeof entry?.path !== "string" || !entry.path || !String(entry?.reason ?? "").trim()) {
    report("C-00.config.deps", "checks/config.mjs", 1, "古い名前の例外にパスまたは理由がない");
  }
}
if (problems.length) { finish("deps", problems, ""); process.exit(1); }

const files = listFiles(root);
const tracked = new Set(listTrackedFiles(root));

function forbiddenScopeIn(value) {
  if (typeof value !== "string") return null;
  value = value.replace(/%[0-7][0-9a-f]/gi, (code) => decodeURIComponent(code));
  for (const entry of forbiddenScopes) {
    const scope = entry.scope;
    if (value === scope || value.includes(`${scope}/`)) return scope;
  }
  return null;
}
function scanForbidden(value, visit, path = []) {
  if (typeof value === "string") {
    const scope = forbiddenScopeIn(value);
    if (scope) visit(scope, path);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanForbidden(item, visit, [...path, index]));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    const scope = forbiddenScopeIn(key);
    if (scope) visit(scope, [...path, key]);
    scanForbidden(item, visit, [...path, key]);
  }
}
function lineOfText(text, needle) {
  const index = text.indexOf(needle);
  return index < 0 ? 1 : lineLookup(text)(index);
}
const forbiddenFiles = new Set();
function checkForbiddenJson(file, text, value) {
  const seen = new Set();
  scanForbidden(value, (scope) => {
    if (seen.has(scope)) return;
    seen.add(scope);
    forbiddenFiles.add(file);
    report("C-11a.forbidden-scope", file, lineOfText(text, scope), `入れてはいけない依存の範囲 ${scope} がある`);
  });
}
const workflows = files.filter((file) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file));
if (!workflows.length) report("C-00.config.workflows", ".github/workflows", 1, "調べる CI のワークフローが1件もない");

const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function sameMap(a, b) {
  const aEntries = Object.entries(a ?? {}).sort(([x], [y]) => x.localeCompare(y));
  const bEntries = Object.entries(b ?? {}).sort(([x], [y]) => x.localeCompare(y));
  return JSON.stringify(aEntries) === JSON.stringify(bEntries);
}
function lineOfKey(text, key) {
  const line = lineLookup(text);
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^\\s*"${escaped}"\\s*:`, "m").exec(text);
  return match ? line(match.index) : 1;
}

for (const lockfile of lockfiles) {
  const lockPath = join(root, lockfile);
  const packagePath = join(dirname(lockPath), "package.json");
  const packageName = lockfile.includes("/") ? join(dirname(lockfile), "package.json").replace(/\\/g, "/") : "package.json";
  if (!existsSync(lockPath) || !tracked.has(lockfile)) {
    report("C-11a.lockfile", lockfile, 1, "lockfile がない、または Git に追跡されていない");
    continue;
  }
  if (!existsSync(packagePath)) {
    report("C-11a.lockfile", packageName, 1, "lockfile に対応する package.json がない");
    continue;
  }
  let pkg, lock;
  const packageText = readFileSync(packagePath, "utf8");
  try { pkg = JSON.parse(packageText); }
  catch { report("C-11a.deps", packageName, 1, "package.json として読めない"); continue; }
  const lockText = readFileSync(lockPath, "utf8");
  try { lock = JSON.parse(lockText); }
  catch { report("C-11a.deps", lockfile, 1, "lockfile として読めない"); continue; }
  checkForbiddenJson(lockfile, lockText, lock);
  const rootEntry = lock.packages?.[""];
  if (!rootEntry || typeof rootEntry !== "object") {
    report("C-11a.deps", lockfile, 1, "lockfile にルートの依存指定がない");
    continue;
  }
  for (const section of sections) {
    if (!sameMap(pkg[section], rootEntry[section])) {
      const names = new Set([...Object.keys(pkg[section] ?? {}), ...Object.keys(rootEntry[section] ?? {})]);
      let line = 1;
      for (const name of names) {
        if (pkg[section]?.[name] !== rootEntry[section]?.[name]) { line = lineOfKey(packageText, name); break; }
      }
      report("C-11a.deps", packageName, line, "依存の指定が lockfile と食い違う");
    }
    for (const [name, spec] of Object.entries(pkg[section] ?? {})) {
      const line = lineOfKey(packageText, name);
      if (typeof spec !== "string" || !(spec.startsWith("file:") || exactVersion.test(spec))) {
        report("C-11a.version", packageName, line, "直接の依存の版が固定されていない");
      }
      const entry = lock.packages?.[`node_modules/${name}`];
      if (!entry) {
        report("C-11a.deps", lockfile, 1, "直接の依存の項目が lockfile にない");
        continue;
      }
      if (typeof spec !== "string") continue;
      if (spec.startsWith("file:")) {
        if (entry.resolved !== spec) report("C-11a.version-resolved", lockfile, 1, "参照先が package.json と食い違う");
      } else if (exactVersion.test(spec)) {
        if (entry.version !== spec) report("C-11a.version-resolved", packageName, line, "解決した版が package.json と食い違う");
      }
    }
  }
}

for (const file of [...tracked].filter((name) => name === "package.json" || name.endsWith("/package.json")).sort()) {
  const path = join(root, file);
  if (!existsSync(path)) continue;
  const text = readFileSync(path, "utf8");
  let value;
  try { value = JSON.parse(text); }
  catch { report("C-11a.deps", file, 1, "package.json として読めない"); continue; }
  checkForbiddenJson(file, text, value);
}

const oldNamePatterns = [
  { name: "@timelinekit/", pattern: /@timelinekit\//i },
  { name: "@nobita/", pattern: /@nobita\// },
  { name: "timelinekit", pattern: /timelinekit/i },
];
function oldNameException(file) {
  return oldNameExceptions.some((entry) => entry.path.endsWith("/")
    ? file.startsWith(entry.path)
    : file === entry.path);
}
for (const file of [...tracked].sort()) {
  if (oldNameException(file) || forbiddenFiles.has(file)) continue;
  const path = join(root, file);
  if (!existsSync(path) || !statSync(path).isFile()) continue;
  const bytes = readFileSync(path);
  if (bytes.includes(0)) continue;
  const text = bytes.toString("utf8");
  for (const item of oldNamePatterns) {
    const match = item.pattern.exec(text);
    if (!match) continue;
    report("C-11a.old-name", file, lineLookup(text)(match.index), "改名前の名前が残っている");
    break;
  }
}

function shellSegments(line) {
  const segments = [];
  let tokens = [];
  let token = "";
  let quote = null;
  const flushToken = () => { if (token) { tokens.push(token); token = ""; } };
  const flushSegment = () => { flushToken(); if (tokens.length) segments.push(tokens); tokens = []; };
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else token += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; continue; }
    if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      flushSegment();
      while (i < line.length && line[i] !== "\n") i += 1;
      continue;
    }
    if (c === ";" || c === "\n") { flushSegment(); continue; }
    if ((c === "&" || c === "|") && line[i + 1] === c) { flushSegment(); i += 1; continue; }
    if (c === "|" || c === "&") { flushSegment(); continue; }
    if (/\s/.test(c)) { flushToken(); continue; }
    token += c;
  }
  flushSegment();
  return segments;
}
function parseQuotedScalar(raw) {
  const quote = raw[0];
  let value = "";
  let i = 1;
  const finish = (index) => {
    const rest = raw.slice(index).trim();
    if (rest && !rest.startsWith("#")) return null;
    return value;
  };
  if (quote === "'") {
    while (i < raw.length) {
      if (raw[i] === "'") {
        if (raw[i + 1] === "'") { value += "'"; i += 2; continue; }
        return finish(i + 1);
      }
      value += raw[i];
      i += 1;
    }
    return null;
  }
  const simple = {
    '"': '"', "\\": "\\", "/": "/", "n": "\n", "t": "\t", "r": "\r",
    "b": "\b", "f": "\f", "0": "\0", "a": "\x07", "v": "\v", "e": "\x1b",
    " ": " ", "N": "\u0085", "_": "\u00a0", "L": "\u2028", "P": "\u2029",
  };
  while (i < raw.length) {
    const c = raw[i];
    if (c === '"') return finish(i + 1);
    if (c === "\\") {
      i += 1;
      const escape = raw[i];
      if (escape in simple) { value += simple[escape]; i += 1; continue; }
      const hexLength = escape === "x" ? 2 : escape === "u" ? 4 : escape === "U" ? 8 : 0;
      if (!hexLength) return null;
      const hex = raw.slice(i + 1, i + 1 + hexLength);
      if (!new RegExp(`^[0-9a-fA-F]{${hexLength}}$`).test(hex)) return null;
      const code = Number.parseInt(hex, 16);
      if (code > 0x10ffff) return null;
      value += String.fromCodePoint(code);
      i += 1 + hexLength;
      continue;
    }
    value += c;
    i += 1;
  }
  return null;
}

function applyChomp(value, chomp) {
  const stripped = value.replace(/\n+$/, "");
  if (chomp === "-") return stripped;
  if (chomp === "+") return value;
  return stripped ? `${stripped}\n` : "";
}

function parseBlockScalar(lines, keyLine, keyIndent, header) {
  const head = header.trim();
  const comment = /\s+#/.exec(head);
  const indicator = (comment ? head.slice(0, comment.index) : head).trim();
  if (!indicator || !["|", ">"].includes(indicator[0])) return { error: true };
  let style = indicator[0];
  let chomp = "";
  let indentIndicator = 0;
  for (const char of indicator.slice(1)) {
    if ((char === "+" || char === "-") && !chomp) chomp = char;
    else if (/^[1-9]$/.test(char) && !indentIndicator) indentIndicator = Number(char);
    else return { error: true };
  }
  const raw = [];
  let next = keyLine + 1;
  while (next < lines.length) {
    const line = lines[next];
    if (!line.trim()) { raw.push({ line, indent: null }); next += 1; continue; }
    const indent = line.length - line.trimStart().length;
    if (indent <= keyIndent) break;
    raw.push({ line, indent });
    next += 1;
  }
  const firstContent = raw.find((item) => item.indent !== null);
  if (!firstContent) {
    if (indentIndicator) return { error: true };
    return { value: "", next };
  }
  const contentIndent = indentIndicator ? keyIndent + indentIndicator : firstContent.indent;
  if (raw.some((item) => item.indent !== null && item.indent < contentIndent)) return { error: true };
  const body = raw.map((item) => item.indent === null ? { text: "", more: false } : {
    text: item.line.slice(contentIndent),
    more: item.indent > contentIndent,
  });
  let value;
  if (style === "|") {
    value = body.map((item) => item.text).join("\n");
  } else {
    let folded = "";
    for (let index = 0; index < body.length; index += 1) {
      const current = body[index];
      const previous = body[index - 1];
      if (index === 0) folded = current.text;
      else if (current.text === "") folded += "\n";
      else if (previous.text === "") folded += current.text;
      else if (current.more || previous.more) folded += `\n${current.text}`;
      else folded += ` ${current.text}`;
    }
    value = folded;
  }
  value = applyChomp(value, chomp);
  return { value, next };
}

function parseRunValue(lines, index, keyIndent, rest) {
  const trimmed = rest.trim();
  if (trimmed.startsWith("|") || trimmed.startsWith(">")) {
    const block = parseBlockScalar(lines, index, keyIndent, trimmed);
    if (block.error) return { error: "run のブロックを読めない" };
    return { command: block.value, next: block.next };
  }
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const value = parseQuotedScalar(trimmed);
    if (value === null) return { error: "run の引用符を読めない" };
    return { command: value, next: index + 1 };
  }
  if (!trimmed || trimmed.startsWith("#")) return { error: "run の値がない" };
  if (/^[&*!,\[\]{}%@`]/.test(trimmed) || /^-[ \t]/.test(trimmed) || /^\?[ \t]/.test(trimmed)) {
    return { error: "run を文字列として読めない" };
  }
  let comment = -1;
  for (let cursor = 0; cursor < rest.length; cursor += 1) {
    if (rest[cursor] === "#" && (cursor === 0 || /\s/.test(rest[cursor - 1]))) { comment = cursor; break; }
  }
  let command = (comment < 0 ? rest : rest.slice(0, comment)).trim();
  if (!command) return { error: "run の値がない" };
  let next = index + 1;
  while (next < lines.length) {
    const continuation = lines[next];
    if (!continuation.trim()) { next += 1; continue; }
    const indent = continuation.length - continuation.trimStart().length;
    if (indent <= keyIndent) break;
    const text = continuation.trim();
    if (text.startsWith("#") || /^[A-Za-z0-9_.-]+\s*:\s*/.test(text)) return { error: "run の続きを読めない" };
    command += ` ${text}`;
    next += 1;
  }
  return { command, next };
}
function parseWorkflowKey(line) {
  const indent = line.length - line.trimStart().length;
  if (!line.trim() || line.trimStart().startsWith("#")) return null;
  const body = line.slice(indent);
  let dash = false;
  let contentStart = indent;
  let content = body;
  if (/^-(?:\s|$)/.test(body)) {
    dash = true;
    const afterDash = body.slice(1);
    if (!afterDash.trim()) return { indent, dash: true, dashOnly: true, key: null, rest: "", keyColumn: contentStart };
    const space = /^\s+/.exec(afterDash)?.[0].length ?? 0;
    contentStart = indent + 1 + space;
    content = body.slice(1 + space);
  }
  const match = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(content);
  if (!match) return { indent, dash, dashOnly: false, key: null, rest: "", keyColumn: contentStart };
  return { indent, dash, dashOnly: false, key: match[1], rest: match[2], keyColumn: contentStart };
}
function workflowRunLines(text) {
  const runs = [];
  const errors = [];
  const lines = text.split(/\r?\n/);
  let inJobs = false;
  let jobIndent = null;
  let propertyIndent = null;
  let stepsActive = false;
  let stepsDashIndent = null;
  let stepKeyIndent = null;
  const resetSteps = () => { stepsActive = false; stepsDashIndent = null; stepKeyIndent = null; };
  const resetJob = () => { jobIndent = null; propertyIndent = null; resetSteps(); };
  const isBlockHeader = (rest) => /^[|>]/.test(rest.trim());
  const skipBlock = (index, keyColumn, rest) => {
    const block = parseBlockScalar(lines, index, keyColumn, rest.trim());
    if (!block.error) return block.next;
    let next = index + 1;
    while (next < lines.length && (!lines[next].trim()
      || lines[next].length - lines[next].trimStart().length > keyColumn)) next += 1;
    return next;
  };
  const readRun = (index, keyColumn, rest) => {
    const outcome = parseRunValue(lines, index, keyColumn, rest);
    if (outcome.error) {
      errors.push({ line: index + 1, message: outcome.error });
      return false;
    }
    runs.push({ line: index + 1, command: outcome.command });
    return outcome.next;
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = parseWorkflowKey(lines[i]);
    if (!line) continue;
    if (line.indent === 0 && !line.dash) {
      if (line.key === "jobs") { inJobs = true; resetJob(); }
      else if (line.key) { inJobs = false; resetJob(); }
      continue;
    }
    if (!inJobs) continue;
    if (!line.dash && line.key && jobIndent === null && line.indent > 0) {
      jobIndent = line.indent;
      propertyIndent = null;
      resetSteps();
      continue;
    }
    if (!line.dash && line.key && jobIndent !== null && line.indent === jobIndent) {
      jobIndent = line.indent;
      propertyIndent = null;
      resetSteps();
      continue;
    }
    if (!line.dash && line.key && jobIndent !== null) {
      if (propertyIndent === null && line.indent > jobIndent) propertyIndent = line.indent;
      if (line.indent === propertyIndent) {
        if (line.key === "steps") {
          stepsActive = true;
          stepsDashIndent = null;
          stepKeyIndent = null;
        } else {
          resetSteps();
        }
        if (line.rest && isBlockHeader(line.rest)) i = skipBlock(i, line.keyColumn, line.rest) - 1;
        continue;
      }
    }
    if (!stepsActive) {
      if (line.rest && isBlockHeader(line.rest)) i = skipBlock(i, line.keyColumn, line.rest) - 1;
      continue;
    }
    if (line.dash) {
      if (stepsDashIndent === null) {
        if (line.indent < (propertyIndent ?? jobIndent ?? 0)) continue;
        stepsDashIndent = line.indent;
      }
      if (line.indent !== stepsDashIndent) {
        if (line.rest && isBlockHeader(line.rest)) i = skipBlock(i, line.keyColumn, line.rest) - 1;
        continue;
      }
      stepKeyIndent = null;
      if (!line.dashOnly && line.key) {
        stepKeyIndent = line.keyColumn;
        if (line.key === "run") {
          const next = readRun(i, line.keyColumn, line.rest);
          if (next !== false) i = next - 1;
          continue;
        }
      }
      if (line.rest && isBlockHeader(line.rest)) i = skipBlock(i, line.keyColumn, line.rest) - 1;
      continue;
    }
    if (line.indent <= (propertyIndent ?? Infinity)) {
      resetSteps();
      continue;
    }
    if (stepsDashIndent === null) {
      if (line.rest && isBlockHeader(line.rest)) i = skipBlock(i, line.keyColumn, line.rest) - 1;
      continue;
    }
    if (line.indent <= stepsDashIndent) {
      resetSteps();
      continue;
    }
    if (stepKeyIndent === null) stepKeyIndent = line.indent;
    if (line.indent === stepKeyIndent && line.key === "run") {
      const next = readRun(i, line.keyColumn, line.rest);
      if (next !== false) i = next - 1;
      continue;
    }
    if ((line.indent === stepKeyIndent || line.indent > stepKeyIndent) && line.rest && isBlockHeader(line.rest)) {
      i = skipBlock(i, line.keyColumn, line.rest) - 1;
    }
  }
  return { runs, errors };
}
function usesNpmInstall(command) {
  for (const tokens of shellSegments(command)) {
    let start = 0;
    while (start < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[start])) start += 1;
    if (start >= tokens.length) continue;
    if (!["npm", "command", "exec"].includes(tokens[start]) && !tokens[start].endsWith("/npm")) continue;
    if (tokens[start] === "command" || tokens[start] === "exec") {
      start += 1;
      while (start < tokens.length && tokens[start].startsWith("-")) start += 1;
      if (start >= tokens.length || (tokens[start] !== "npm" && !tokens[start].endsWith("/npm"))) continue;
    }
    let j = start + 1;
    while (j < tokens.length && tokens[j].startsWith("-")) {
      if (!tokens[j].includes("=") && ["--prefix", "-C", "--location", "--registry"].includes(tokens[j])) j += 1;
      j += 1;
    }
    const subcommand = tokens[j];
    if (["i", "install", "add"].includes(subcommand)) return true;
  }
  return false;
}

for (const file of workflows) {
  const text = readFileSync(join(root, file), "utf8");
  const parsed = workflowRunLines(text);
  for (const error of parsed.errors) {
    report("C-11a.workflow-yaml", file, error.line, "ワークフローの run を文字列として読めない");
  }
  for (const item of parsed.runs) {
    if (usesNpmInstall(item.command)) report("C-11a.workflow", file, item.line, "CI で npm の追加・導入コマンドを使っている。npm ci だけを使う");
  }
}

finish("deps", problems, `lockfile${lockfiles.length}件、CI のワークフロー${workflows.length}件。C-11a`);
