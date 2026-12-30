// Static checks for database destinations, storage layers, and local data tools.
// Usage: node checks/static.mjs [repository-root]
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { parseSync, rawTransferSupported } from "oxc-parser";
import { finish, isStringLike, lineLookup, listFiles, loadConfig, nodeSource, stringPrefix, walkTypes } from "./lib.mjs";

const root = resolve(process.argv[2] ?? ".");
const parseOptions = { rawTransfer: rawTransferSupported() };
const config = await loadConfig(root);
const problems = [];
const report = (id, file, line, message) => problems.push(`${id} ${file}:${line}: ${message}`);

const files = listFiles(root);
const read = (file) => readFileSync(join(root, file), "utf8");
const isCode = (file) => /\.([mc]?[jt]s|[jt]sx)$/.test(file) && !file.endsWith(".d.ts");
const scopeFiles = files.filter((f) => /^(src|local|public|checks)\//.test(f) && !f.includes("/node_modules/"));
const codeFiles = scopeFiles.filter(isCode);
const testFiles = files.filter((f) => f.startsWith("test/") && !f.includes("/node_modules/"));
const rootScripts = files.filter((f) => !f.includes("/") && /\.([mc]?[jt]s|[jt]sx|sh)$/.test(f));
const packageFiles = ["package.json", "local/policy-ocr/package.json"].filter((f) => files.includes(f));
const localMjs = files.filter((f) => f.startsWith("local/") && f.endsWith(".mjs") && !f.includes("/node_modules/"));
const { connections, layers, localTouches } = config;
const KINDS = new Set(["保守", "復元", "DBの構造の変更", "合成データ・デモ", "読むだけ", "アプリの起動", "自分専用の記録（業務のDBではない）"]);

// ── Configuration mistakes. A silent typo must not make a check pass. ──
if (!files.some((f) => f.startsWith("src/") && isCode(f))) report("C-00.config.source-empty", "checks/config.mjs", 1, "調べるソースが1件もない");
if (!localMjs.length) report("C-00.config.local-empty", "checks/config.mjs", 1, "調べる local/**/*.mjs が1件もない");
if (problems.length) { finish("static", problems, ""); process.exit(1); }

const wrongPath = (path) => {
  if (!path || !existsSync(join(root, path))) report("C-00.config.path", "checks/config.mjs", 1, "一覧にあるパスが存在しない");
};
const needReason = (entry) => {
  if (!entry?.reason || !String(entry.reason).trim()) report("C-00.config.reason", "checks/config.mjs", 1, "許可に理由がない");
};
for (const entry of connections.driverUses) { wrongPath(entry.path); needReason(entry); if (!entry.module) report("C-00.config.value", "checks/config.mjs", 1, "DBにつなぐ部品に部品名がない"); }
for (const entry of connections.dependencies ?? []) {
  if (!["package.json", "local/policy-ocr/package.json"].includes(entry.package)) report("C-00.config.dependency", "checks/config.mjs", 1, "依存の一覧に知らない package.json がある");
  if (!entry.name || !entry.classification || !String(entry.reason ?? "").trim()) report("C-00.config.dependency", "checks/config.mjs", 1, "依存の分類または理由がない");
  if (entry.package && !existsSync(join(root, entry.package))) report("C-00.config.path", "checks/config.mjs", 1, "依存の分類にある package.json が存在しない");
}
for (const entry of connections.urls) needReason(entry);
for (const entry of connections.remoteCommands) { needReason(entry); if (!entry.command) report("C-00.config.value", "checks/config.mjs", 1, "remoteCommands のコマンドがない"); }
for (const entry of connections.wranglerFiles) { wrongPath(entry.path); needReason(entry); }
for (const entry of connections.miniflare.creators) { wrongPath(entry.path); needReason(entry); }
for (const entry of connections.miniflare.optionExceptions ?? []) { wrongPath(entry.path); needReason(entry); }
if (!connections.miniflare.d1Bindings?.length || !connections.miniflare.r2Bindings?.length) report("C-00.config.value", "checks/config.mjs", 1, "Miniflare の D1/R2 バインディング名がない");
for (const group of ["entry", "limited", "businessWriters", "envBindings"]) {
  for (const entry of layers[group]) {
    wrongPath(entry.path); needReason(entry);
    if (group === "limited" && (!Array.isArray(entry.writeTables) || !entry.writeTables.length)) report("C-00.config.value", "checks/config.mjs", 1, "表を限った層に書ける表がない");
    if (group === "envBindings" && (!Array.isArray(entry.bindings) || !entry.bindings.length)) report("C-00.config.value", "checks/config.mjs", 1, "環境バインディングの許可にバインディングがない");
  }
}
for (const entry of layers.limitedPrepareExceptions ?? []) { wrongPath(entry.path); needReason(entry); }
for (const entry of localTouches) {
  wrongPath(entry.path); needReason(entry);
  if (!KINDS.has(entry.kind)) report("C-00.config.value", "checks/config.mjs", 1, "local ファイルの種類が決めた種類にない");
}
for (const entry of config.secrets.allow ?? []) {
  if (!entry?.reason || !String(entry.reason).trim()) report("C-00.config.secret", "checks/config.mjs", 1, "秘密の許可に理由がない");
  if (!/^[a-f0-9]{64}$/.test(entry?.sha256 ?? "")) report("C-00.config.secret", "checks/config.mjs", 1, "秘密の許可に sha256 がない");
}
const keyPrefixes = new Set();
for (const entry of config.secrets.keyPrefixes ?? []) {
  if (typeof entry?.prefix !== "string" || !/^surf_[a-z0-9]+_v\d+_$/.test(entry.prefix)) report("C-00.config.prefix", "checks/config.mjs", 1, "鍵の接頭辞の形式が正しくない");
  if (!entry?.reason || !String(entry.reason).trim()) report("C-00.config.prefix", "checks/config.mjs", 1, "鍵の接頭辞に理由がない");
  if (keyPrefixes.has(entry?.prefix)) report("C-00.config.prefix", "checks/config.mjs", 1, "鍵の接頭辞が重複している");
  keyPrefixes.add(entry?.prefix);
}
for (const entry of config.secrets.localUrls ?? []) {
  if (!entry?.reason || !String(entry.reason).trim()) report("C-00.config.url", "checks/config.mjs", 1, "手元のDB URLの許可に理由がない");
}
const limitedPrepareExceptions = new Set((layers.limitedPrepareExceptions ?? []).map((entry) => entry.path).filter(Boolean));
if (problems.length) { finish("static", problems, ""); process.exit(1); }

function unwrapNode(node) {
  let current = node;
  while (current && ["ParenthesizedExpression", "TSAsExpression", "TSNonNullExpression", "TSTypeAssertion", "TSSatisfiesExpression"].includes(current.type)) {
    current = current.expression;
  }
  return current;
}
function isRegexNode(node) {
  const current = unwrapNode(node);
  return (current?.type === "Literal" && Boolean(current.regex))
    || (current?.type === "NewExpression" && current.callee?.type === "Identifier" && current.callee.name === "RegExp")
    || (current?.type === "CallExpression" && current.callee?.type === "Identifier" && current.callee.name === "RegExp");
}
function buildScopeInfo(program) {
  const root = { node: program, parent: null, start: program.start, end: program.end, bindings: new Map() };
  const scopes = [root];
  const reassignments = [];
  const makeBinding = (name, props = {}) => ({
    name, kind: "unknown", start: 0, init: null, isRegex: false,
    reassigned: false, assignments: [], importFrom: null, imported: null, ...props,
  });
  const declarePattern = (pattern, scope, props = {}) => {
    const current = unwrapNode(pattern);
    if (!current) return;
    if (current.type === "Identifier") {
      if (props.kind === "var") {
        const existing = scope.bindings.get(current.name);
        if (existing?.kind === "var") {
          existing.init = null;
          existing.isRegex = false;
          existing.start = Math.min(existing.start, props.start ?? current.start);
          return;
        }
      }
      scope.bindings.set(current.name, makeBinding(current.name, {
        kind: props.kind ?? "pattern",
        start: props.start ?? current.start,
        init: props.init ?? null,
        isRegex: props.isRegex ?? false,
        importFrom: props.importFrom ?? null,
        imported: props.imported ?? null,
      }));
      return;
    }
    if (current.type === "TSParameterProperty") {
      declarePattern(current.parameter, scope, props);
      return;
    }
    if (current.type === "AssignmentPattern") {
      declarePattern(current.left, scope, { ...props, init: null, isRegex: false });
      return;
    }
    if (current.type === "RestElement") {
      declarePattern(current.argument, scope, { ...props, init: null, isRegex: false });
      return;
    }
    if (current.type === "ObjectPattern" || current.type === "ArrayPattern") {
      const nested = { ...props, init: null, isRegex: false };
      for (const prop of current.properties ?? current.elements ?? []) {
        if (!prop) continue;
        if (prop.type === "Property") declarePattern(prop.value, scope, nested);
        else if (prop.type === "RestElement" || prop.type === "AssignmentPattern") declarePattern(prop, scope, nested);
        else if (prop.type !== "SpreadElement") declarePattern(prop, scope, nested);
      }
    }
  };
  const visit = (node, scope) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, scope);
      return;
    }
    if (typeof node.type !== "string") return;
    if (node.type === "AssignmentExpression" || node.type === "UpdateExpression"
      || ((node.type === "ForInStatement" || node.type === "ForOfStatement") && node.left?.type !== "VariableDeclaration")) {
      reassignments.push(node);
    }
    let current = scope;
    const childScope = (n) => {
      const next = { node: n, parent: current, start: n.start, end: n.end, bindings: new Map() };
      scopes.push(next);
      current = next;
      return next;
    };
    if (node.type === "FunctionDeclaration") {
      if (node.id?.type === "Identifier") {
        scope.bindings.set(node.id.name, makeBinding(node.id.name, {
          kind: "function", start: node.id.start ?? node.start,
        }));
      }
      const fn = childScope(node);
      for (const param of node.params ?? []) declarePattern(param, fn, { kind: "param", start: param.start });
      visit(node.params, fn);
      if (node.body) visit(node.body, fn);
      return;
    }
    if (node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") {
      const fn = childScope(node);
      for (const param of node.params ?? []) declarePattern(param, fn, { kind: "param", start: param.start });
      visit(node.params, fn);
      if (node.body) visit(node.body, fn);
      return;
    }
    if (node.type === "BlockStatement" || node.type === "StaticBlock") {
      const block = childScope(node);
      visit(node.body, block);
      return;
    }
    if (node.type === "CatchClause") {
      const catchScope = childScope(node);
      if (node.param) declarePattern(node.param, catchScope, { kind: "catch", start: node.param.start });
      visit(node.body, catchScope);
      return;
    }
    if (node.type === "ForStatement" || node.type === "ForInStatement" || node.type === "ForOfStatement") {
      const loop = childScope(node);
      for (const key in node) {
        if (key === "loc" || key === "range") continue;
        const child = node[key];
        if (child && typeof child === "object") visit(child, loop);
      }
      return;
    }
    if (node.type === "SwitchStatement") {
      const switchScope = childScope(node);
      for (const key in node) {
        if (key === "loc" || key === "range") continue;
        const child = node[key];
        if (child && typeof child === "object") visit(child, switchScope);
      }
      return;
    }
    if (node.type === "ClassDeclaration" && node.id?.type === "Identifier") {
      scope.bindings.set(node.id.name, makeBinding(node.id.name, { kind: "class", start: node.id.start ?? node.start }));
    }
    if (node.type === "ImportDeclaration") {
      for (const specifier of node.specifiers ?? []) {
        if (specifier.local?.type !== "Identifier") continue;
        const imported = specifier.type === "ImportSpecifier"
          ? (specifier.imported?.name ?? specifier.imported?.value ?? specifier.local.name)
          : specifier.type === "ImportDefaultSpecifier" ? "default" : null;
        scope.bindings.set(specifier.local.name, makeBinding(specifier.local.name, {
          kind: "import", start: specifier.local.start, isRegex: false,
          ...(imported && node.importKind !== "type" && specifier.importKind !== "type"
            ? { importFrom: node.source?.value, imported } : {}),
        }));
      }
      return;
    }
    if (node.type === "VariableDeclaration") {
      const kind = node.kind ?? "let";
      for (const declaration of node.declarations ?? []) {
        if (!declaration.id) continue;
        if (declaration.id.type === "Identifier") {
          const existing = scope.bindings.get(declaration.id.name);
          if (kind === "var" && existing?.kind === "var") {
            existing.init = null;
            existing.isRegex = false;
            existing.start = Math.min(existing.start, declaration.start ?? declaration.id.start);
          } else {
            scope.bindings.set(declaration.id.name, makeBinding(declaration.id.name, {
              kind, start: declaration.start ?? declaration.id.start,
              init: declaration.init ?? null, isRegex: isRegexNode(declaration.init),
            }));
          }
        } else {
          declarePattern(declaration.id, scope, { kind, start: declaration.start ?? declaration.id.start });
          visit(declaration.id, scope);
        }
        if (declaration.init) visit(declaration.init, scope);
      }
      return;
    }
    for (const key in node) {
      if (key === "loc" || key === "range") continue;
      const child = node[key];
      if (child && typeof child === "object") visit(child, current);
    }
  };
  visit(program, root);
  const patternIdentifiers = (pattern, output = []) => {
    const current = unwrapNode(pattern);
    if (!current) return output;
    if (current.type === "Identifier") output.push(current);
    else if (current.type === "AssignmentPattern") patternIdentifiers(current.left, output);
    else if (current.type === "RestElement") patternIdentifiers(current.argument, output);
    else if (current.type === "ObjectPattern" || current.type === "ArrayPattern") {
      for (const prop of current.properties ?? current.elements ?? []) {
        if (!prop) continue;
        if (prop.type === "Property") patternIdentifiers(prop.value, output);
        else if (prop.type !== "SpreadElement") patternIdentifiers(prop, output);
      }
    }
    return output;
  };
  const scopeAt = (offset) => {
    let best = root;
    for (const candidate of scopes) {
      if (candidate.start <= offset && offset < candidate.end
        && (candidate.end - candidate.start) <= (best.end - best.start)) best = candidate;
    }
    return best;
  };
  const bindingAtOffset = (name, offset) => {
    for (let candidate = scopeAt(offset); candidate; candidate = candidate.parent) {
      const binding = candidate.bindings.get(name);
      if (binding) return binding;
    }
    return null;
  };
  const markReassigned = (pattern, value, start) => {
    for (const identifier of patternIdentifiers(pattern)) {
      const binding = bindingAtOffset(identifier.name, identifier.start);
      if (!binding) continue;
      binding.reassigned = true;
      binding.assignments.push({ start, value });
    }
  };
  for (const node of reassignments) {
    if (node.type === "AssignmentExpression") {
      markReassigned(node.left, node.operator === "=" ? node.right : null, node.start);
    } else if (node.type === "UpdateExpression") {
      markReassigned(node.argument, null, node.start);
    } else {
      markReassigned(node.left, null, node.start);
    }
  }
  return { root, scopes };
}
function bindingAt(info, name, offset) {
  if (!info.scope) info.scope = buildScopeInfo(info.program);
  let best = info.scope.root;
  for (const scope of info.scope.scopes) {
    if (scope.start <= offset && offset < scope.end
      && (scope.end - scope.start) <= (best.end - best.start)) best = scope;
  }
  for (let scope = best; scope; scope = scope.parent) {
    const binding = scope.bindings.get(name);
    if (binding) return binding;
  }
  return null;
}
function resolveRegexBinding(info, identifier) {
  const binding = bindingAt(info, identifier.name, identifier.start);
  if (!binding) return false;
  if (binding.isRegex && !binding.reassigned) return true;
  if (!binding.importFrom || typeof binding.importFrom !== "string" || !binding.importFrom.startsWith(".")) return false;
  const base = normalize(join(dirname(info.file), binding.importFrom));
  const candidates = [
    base,
    base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx"),
    base.replace(/\.mjs$/, ".mts"), `${base}.ts`, `${base}.js`, `${base}.mjs`, join(base, "index.ts"),
  ];
  const target = candidates.find((candidate) => parsed.has(candidate));
  return target ? Boolean(exportRegex.get(target)?.get(binding.imported)) : false;
}

const parsed = new Map();
const parsedCode = [...new Set([...scopeFiles.filter(isCode), ...testFiles.filter(isCode), ...rootScripts.filter(isCode)])];
for (const file of parsedCode) {
  const text = read(file);
  const { program, errors } = parseSync(file, text, parseOptions);
  if (errors.length) report("C-00.parse", file, 1, "解析できないので、調べられない");
  const line = lineLookup(text);
  parsed.set(file, { file, text, program, line, scope: null });
}
const exportRegex = new Map();
for (const [file, info] of parsed) {
  const exported = new Map();
  for (const statement of info.program.body ?? []) {
    if (statement.type !== "ExportNamedDeclaration" || statement.declaration?.type !== "VariableDeclaration") continue;
    for (const declaration of statement.declaration.declarations ?? []) {
      if (declaration.id?.type === "Identifier" && declaration.init) {
        exported.set(declaration.id.name, isRegexNode(declaration.init));
      }
    }
  }
  exportRegex.set(file, exported);
}

// ── Database drivers in code and package manifests ──
const DRIVERS = [
  "pg", "postgres", "mysql", "mysql2", "mongodb", "mssql", "oracledb", "redis", "ioredis",
  "better-sqlite3", "sqlite3", "@libsql/client", "@neondatabase/serverless", "@planetscale/database",
  "node:sqlite", "bun:sqlite", "cloudflare:sockets",
];
const matchesDriver = (name, list) => list.some((d) => name === d || name.startsWith(d.endsWith("/") ? d : `${d}/`));
const isDriver = (name) => matchesDriver(name, DRIVERS);
const allowedDriver = (file, name) => connections.driverUses.some((entry) => entry.module === name
  && (entry.path.endsWith("/") ? file.startsWith(entry.path) : entry.path === file));

for (const [file, info] of parsed) {
  const imports = [];
  walkTypes(info.program, ["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression", "CallExpression"], (node) => {
    if (["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration"].includes(node.type) && node.source && node.importKind !== "type" && node.exportKind !== "type") {
      imports.push({ name: node.source.value, start: node.start });
    }
    if (node.type === "ImportExpression" && node.source?.type === "Literal" && typeof node.source.value === "string") {
      imports.push({ name: node.source.value, start: node.start });
    }
    if (node.type === "CallExpression" && node.callee?.type === "Identifier" && node.callee.name === "require"
      && node.arguments[0]?.type === "Literal" && typeof node.arguments[0].value === "string") {
      imports.push({ name: node.arguments[0].value, start: node.start });
    }
  });
  for (const item of imports) {
    if (isDriver(item.name) && !allowedDriver(file, item.name)) {
      report("C-01b.driver", file, info.line(item.start), "許可していない、DBにつなぐ部品を読み込んでいる");
    }
  }
}

const dependencyConfig = new Map();
for (const entry of connections.dependencies ?? []) {
  const key = `${entry.package}\0${entry.name}`;
  if (dependencyConfig.has(key)) report("C-00.config.dependency", "checks/config.mjs", 1, "依存の分類が重複している");
  dependencyConfig.set(key, entry);
}
const dependencySections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
for (const file of packageFiles) {
  let pkg;
  try { pkg = JSON.parse(read(file)); }
  catch { report("C-01b.dependency-format", file, 1, "package.json として読めない"); continue; }
  const text = read(file);
  const line = lineLookup(text);
  const lineOfName = (name) => {
    const index = text.search(new RegExp(`^\\s*"${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s*:`, "m"));
    return index < 0 ? 1 : line(index + text.slice(index).search(/"([^"]+)"/));
  };
  const direct = new Set();
  for (const section of dependencySections) {
    for (const name of Object.keys(pkg[section] ?? {})) {
      direct.add(name);
      const at = lineOfName(name);
      if (isDriver(name)) {
        report("C-01b.driver-dependency", file, at, "DBにつながる部品が直接の依存にある");
      } else if (!dependencyConfig.has(`${file}\0${name}`)) {
        report("C-01b.dependency", file, at, "直接の依存が checks/config.mjs の分類にない");
      }
    }
  }
  for (const entry of connections.dependencies ?? []) {
    if (entry.package === file && !direct.has(entry.name)) {
      report("C-00.config.dependency", "checks/config.mjs", 1, "直接の依存にない項目が分類の一覧にある");
    }
  }
}

// ── Database connection URLs ──
const DB_URL = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|libsql|sqlserver|sqlite):\/\/[^\s"'`<>)]*/gi;
const urlAllowed = (url) => connections.urls.some((entry) => entry.pattern instanceof RegExp && entry.pattern.test(url));
const urlScanFiles = [...new Set([...scopeFiles, ...testFiles, ...rootScripts, ...packageFiles])];
for (const file of urlScanFiles) {
  const text = read(file);
  if (text.includes("\0")) continue;
  const line = lineLookup(text);
  for (const match of text.matchAll(DB_URL)) {
    if (urlAllowed(match[0])) continue;
    report("C-01b.url", file, line(match.index), "許可していないDBの接続先が書かれている");
  }
}

// ── Remote-cloud switches and wrangler configuration files ──
const remoteFlag = new RegExp("(?:^|[\\s\"'`])--rem" + "ote(?![\\w-])", "m");
const remoteOptions = new RegExp("\\b(?:" + ["remote" + "ProxyConnectionString", "mixedMode" + "ConnectionString", "remote" + "Bindings"].join("|") + ")\\b");
const remoteTrue = new RegExp("\\brem" + "ote\\s*:\\s*true\\b");
for (const file of urlScanFiles) {
  const text = read(file);
  if (text.includes("\0")) continue;
  let rest = text;
  for (const entry of connections.remoteCommands) rest = rest.split(entry.command).join("");
  const match = rest.match(remoteFlag) ?? rest.match(remoteOptions) ?? rest.match(remoteTrue);
  if (match) report("C-01b.remote", file, lineLookup(text)(match.index), "手元からクラウドの資源につなぐ指定がある");
}
const allowedWrangler = new Set(connections.wranglerFiles.map((entry) => entry.path));
for (const file of files.filter((f) => /(^|\/)wrangler[^/]*\.(jsonc?|toml)$/.test(f))) {
  if (!allowedWrangler.has(file)) report("C-01b.wrangler", file, 1, "wrangler の設定ファイルは置かない");
}

// ── Miniflare creation sites, constant resolution and binding names ──
const miniflareNames = new Set(["Miniflare"]);
for (const info of parsed.values()) {
  walkTypes(info.program, ["ImportDeclaration"], (node) => {
    if (node.type === "ImportDeclaration" && node.source?.value === "miniflare") {
      for (const specifier of node.specifiers ?? []) {
        if (specifier.imported?.name === "Miniflare" || specifier.imported?.value === "Miniflare") miniflareNames.add(specifier.local.name);
      }
    }
  });
}
const miniflareExceptions = new Set((connections.miniflare.optionExceptions ?? []).map((entry) => entry.path).filter(Boolean));
function constInit(info, identifier) {
  const binding = bindingAt(info, identifier.name, identifier.start);
  if (!binding || binding.kind !== "const" || binding.reassigned || !binding.init) return null;
  return binding.init;
}
function resolveString(info, node, seen = new Set()) {
  const current = unwrapNode(node);
  if (!current) return null;
  if (current.type === "Literal" && typeof current.value === "string") return current.value;
  if (current.type === "TemplateLiteral") {
    let result = "";
    for (let index = 0; index < current.quasis.length; index += 1) {
      result += current.quasis[index]?.value?.cooked ?? "";
      if (index < current.expressions.length) {
        const value = resolveString(info, current.expressions[index], seen);
        if (value === null) return null;
        result += value;
      }
    }
    return result;
  }
  if (current.type === "BinaryExpression" && current.operator === "+") {
    const left = resolveString(info, current.left, seen);
    const right = resolveString(info, current.right, seen);
    return left === null || right === null ? null : left + right;
  }
  if (current.type === "Identifier") {
    const binding = bindingAt(info, current.name, current.start);
    if (!binding || seen.has(binding)) return null;
    const init = constInit(info, current);
    if (!init) return null;
    const next = new Set(seen); next.add(binding);
    return resolveString(info, init, next);
  }
  return null;
}
function resolveStringValues(info, node, seen = new Set()) {
  const current = unwrapNode(node);
  if (!current) return null;
  if (current.type === "ConditionalExpression") {
    const a = resolveStringValues(info, current.consequent, seen);
    const b = resolveStringValues(info, current.alternate, seen);
    if (!a || !b) return null;
    return [...a, ...b];
  }
  if (current.type === "LogicalExpression") {
    if (current.operator === "&&") return resolveStringValues(info, current.right, seen);
    if (current.operator !== "??" && current.operator !== "||") return null;
    const a = resolveStringValues(info, current.left, seen);
    const b = resolveStringValues(info, current.right, seen);
    if (!a || !b) return null;
    return [...a, ...b];
  }
  const value = resolveString(info, current, seen);
  return value === null ? null : [value];
}
function resolveObjects(info, node, seen = new Set()) {
  const current = unwrapNode(node);
  if (!current) return null;
  if (current.type === "Identifier") {
    const binding = bindingAt(info, current.name, current.start);
    if (!binding || seen.has(binding)) return null;
    const init = constInit(info, current);
    if (!init) return null;
    const next = new Set(seen); next.add(binding);
    return resolveObjects(info, init, next);
  }
  if (current.type === "ConditionalExpression") {
    const a = resolveObjects(info, current.consequent, seen);
    const b = resolveObjects(info, current.alternate, seen);
    if (!a || !b) return null;
    return [...a, ...b];
  }
  if (current.type === "LogicalExpression") {
    if (current.operator === "&&") {
      const b = resolveObjects(info, current.right, seen);
      if (!b) return null;
      return [new Map(), ...b];
    }
    if (current.operator !== "??" && current.operator !== "||") return null;
    const a = resolveObjects(info, current.left, seen);
    const b = resolveObjects(info, current.right, seen);
    if (!a || !b) return null;
    return [...a, ...b];
  }
  if (current.type === "CallExpression") {
    if (current.callee?.type === "Identifier" && current.callee.name === "convertV4MiniflareOptions" && current.arguments[0]) {
      return resolveObjects(info, current.arguments[0], seen);
    }
    return null;
  }
  if (current.type !== "ObjectExpression") return null;
  let results = [new Map()];
  for (const prop of current.properties) {
    if (prop.type === "SpreadElement") {
      const spreadAlternatives = resolveObjects(info, prop.argument, seen);
      if (!spreadAlternatives) return null;
      const next = [];
      for (const base of results) {
        for (const spread of spreadAlternatives) {
          const merged = new Map(base);
          for (const [key, value] of spread) merged.set(key, value);
          next.push(merged);
        }
      }
      results = next;
      continue;
    }
    if (prop.type !== "Property") return null;
    let key;
    if (prop.computed) {
      if (prop.key?.type !== "Literal" || typeof prop.key.value !== "string") return null;
      key = prop.key.value;
    } else {
      key = prop.key?.name ?? prop.key?.value;
    }
    if (typeof key !== "string") return null;
    for (const result of results) result.set(key, { node: prop.value, start: prop.start });
  }
  return results;
}
const miniflareCreators = connections.miniflare.creators;
const isMiniflareCreator = (file) => miniflareCreators.some((entry) => entry.path.endsWith("/")
  ? file.startsWith(entry.path) : entry.path === file);
let miniflareCount = 0;
const getterTargets = new Map([
  ["getD1Database", "d1"], ["getR2Bucket", "r2"],
  ["getKVNamespace", "other"], ["getDurableObjectNamespace", "other"], ["getQueueProducer", "other"],
  ["getSecretsStoreSecret", "other"], ["getSecretsStoreSecretAPI", "other"], ["getImagesBinding", "other"],
  ["getFlagshipBinding", "other"], ["getFlagshipBindingAPI", "other"], ["getStreamBinding", "other"],
  ["getHelloWorldBinding", "other"],
]);
for (const [file, info] of parsed) {
  walkTypes(info.program, ["NewExpression"], (node) => {
    if (node.type === "NewExpression" && node.callee?.type === "Identifier" && miniflareNames.has(node.callee.name)) {
      miniflareCount += 1;
      if (!isMiniflareCreator(file)) {
        report("C-01b.miniflare", file, info.line(node.start), "一覧にない場所で Miniflare を作っている");
      }
      const resolvedList = node.arguments[0] ? resolveObjects(info, node.arguments[0]) : null;
      if (!resolvedList) {
        if (!miniflareExceptions.has(file)) {
          report("C-01b.miniflare-options", file, info.line(node.start), "Miniflare の設定を静的に確認できない");
        }
        return;
      }
      for (const resolved of resolvedList) {
        for (const [key, target] of [["d1Databases", "d1"], ["r2Buckets", "r2"]]) {
          const binding = resolved.get(key);
          if (!binding) continue;
          const allowed = target === "d1" ? connections.miniflare.d1Bindings : connections.miniflare.r2Bindings;
          const nameSets = resolveObjects(info, binding.node);
          if (!nameSets) {
            report("C-01b.miniflare-options", file, info.line(binding.start), "Miniflare のバインディング名を静的に確認できない");
            continue;
          }
          for (const names of nameSets) {
            for (const [name, value] of names) {
              if (!allowed.includes(name)) {
                report("C-01b.miniflare-binding", file, info.line(value.start), "Miniflare に許可していないバインディング名がある");
              }
            }
          }
        }
      }
    }
  });
}
for (const [file, info] of parsed) {
  walkTypes(info.program, ["CallExpression"], (node) => {
    if (node.type !== "CallExpression" || node.callee?.type !== "MemberExpression") return;
    const method = node.callee.property?.name ?? node.callee.property?.value;
    if (!getterTargets.has(method)) return;
    const names = resolveStringValues(info, node.arguments[0]);
    if (names === null) {
      report("C-01b.miniflare-fetch-unresolved", file, info.line(node.start), "取得するバインディング名が定数として決まらない");
      return;
    }
    const target = getterTargets.get(method);
    const allowed = target === "d1" ? connections.miniflare.d1Bindings : target === "r2" ? connections.miniflare.r2Bindings : [];
    if (names.some((name) => !allowed.includes(name))) {
      report("C-01b.miniflare-fetch-binding", file, info.line(node.start), "許可していないバインディングを取得している");
    }
  });
}
if (!miniflareCount) report("C-00.config.miniflare-empty", "checks/config.mjs", 1, "Miniflare を作る場所が1件も見つからない");

// ── SQL helpers ──
function stripSqlComments(sql) {
  let result = "";
  let quote = null;
  for (let i = 0; i < sql.length; i += 1) {
    const c = sql[i], next = sql[i + 1];
    if (quote) {
      result += c;
      if (c === quote) {
        if (next === quote) { result += next; i += 1; }
        else quote = null;
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`") { quote = c; result += c; continue; }
    if (c === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") i += 1;
      result += "\n";
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) i += 1;
      i += 1;
      result += " ";
      continue;
    }
    result += c;
  }
  return result;
}
const WRITE_SQL = /^\s*(?:insert(?:\s+or\s+\w+)?\s+into|replace\s+into|merge\s+into|delete\s+from|update(?:\s+or\s+\w+)?\s+(?!set\b)[\w"`$?.]+(?:\s+(?:as\s+)?[A-Za-z_]\w*)?\s+set)\b/i;
const WRITE_ANYWHERE = /\b(?:insert(?:\s+or\s+\w+)?\s+into|replace\s+into|merge\s+into|delete\s+from|update(?:\s+or\s+\w+)?\s+(?!set\b)[\w"`$?.]+(?:\s+(?:as\s+)?[A-Za-z_]\w*)?\s+set)\b/i;
const DDL_SQL = /^\s*(?:create\s+(?:(?:temp|temporary|unique)\s+)*(?:virtual\s+)?(?:table|index|view|trigger)|alter\s+(?:table|view|index|trigger)|drop\s+(?:table|index|view|trigger))\b/i;
const writeTablesIn = (raw) => {
  const sql = stripSqlComments(raw);
  const names = [];
  const patterns = [
    /\binsert(?:\s+or\s+\w+)?\s+into\s+["`]?([A-Za-z_]\w*)/gi,
    /\breplace\s+into\s+["`]?([A-Za-z_]\w*)/gi,
    /\bmerge\s+into\s+["`]?([A-Za-z_]\w*)/gi,
    /\bdelete\s+from\s+["`]?([A-Za-z_]\w*)/gi,
    /\bupdate(?:\s+or\s+\w+)?\s+(?!set\b)["`]?([A-Za-z_]\w*)["`]?(?:\s+(?:as\s+)?[A-Za-z_]\w*)?\s+set\b/gi,
  ];
  for (const re of patterns) for (const match of sql.matchAll(re)) names.push(match[1]);
  return names;
};
const isWrite = (raw) => {
  const sql = stripSqlComments(raw);
  return WRITE_SQL.test(sql) || (/^\s*with\b/i.test(sql) && (writeTablesIn(sql).length > 0 || WRITE_ANYWHERE.test(sql)));
};
const isDdl = (raw) => DDL_SQL.test(stripSqlComments(raw));
const tablesIn = (raw) => {
  const sql = stripSqlComments(raw);
  const names = new Set();
  for (const match of sql.matchAll(/\b(?:from|join|into)\s+["`]?([A-Za-z_]\w*)/gi)) names.add(match[1]);
  for (const match of sql.matchAll(/\bdelete\s+from\s+["`]?([A-Za-z_]\w*)/gi)) names.add(match[1]);
  for (const match of sql.matchAll(/\bupdate(?:\s+or\s+\w+)?\s+(?!set\b)["`]?([A-Za-z_]\w*)/gi)) names.add(match[1]);
  return [...names];
};
const SQL_START = /^\s*(?:select|insert|update|delete|replace|with|merge|create|alter|drop)\b/i;

function sqlCandidates(info) {
  const found = [];
  walkTypes(info.program, ["Literal", "TemplateLiteral", "BinaryExpression"], (node, parent) => {
    if (!isStringLike(node) || stringPrefix(node) === null) return;
    if (parent?.type === "BinaryExpression" && parent.operator === "+" && stringPrefix(parent) !== null) return;
    if (parent?.type === "TemplateLiteral") return;
    // A constant expression is checked as the finished SQL, not as text with unknown parts.
    found.push({ value: resolveString(info, node) ?? stringPrefix(node), start: node.start });
  });
  return found;
}
function collectSqlEntries(info) {
  const entries = [];
  const candidateValues = new Set();
  for (const item of sqlCandidates(info)) {
    entries.push(item);
    candidateValues.add(item.value);
  }
  const resolvedValues = new Set();
  for (const node of collectPrepareCalls(info)) {
    const argument = node.arguments[0];
    if (!argument) continue;
    const value = resolveString(info, argument);
    if (value === null || candidateValues.has(value) || resolvedValues.has(value)) continue;
    resolvedValues.add(value);
    entries.push({ value, start: node.start });
  }
  return entries;
}
function callBaseName(node, text) {
  const current = unwrapNode(node);
  if (!current) return null;
  if (current.type === "Identifier") return current.name;
  if (current.type === "MemberExpression") {
    const prop = current.computed
      ? (current.property?.type === "Literal" ? String(current.property.value) : null)
      : (current.property?.name ?? current.property?.value);
    if (prop === null) return null;
    return callBaseName(current.object, text) ?? prop;
  }
  return null;
}
const DB_OBJECTS = new Set(["db", "database", "d1", "sqlite", "databaseSync", "session"]);
const R2_OBJECTS = new Set(["ATTACHMENTS", "attachments", "bucket", "r2", "r2Bucket", "objectStore", "storage", "store", "files"]);
function isStartCallNode(node) {
  let current = unwrapNode(node);
  while (current?.type === "AwaitExpression") current = unwrapNode(current.argument);
  return current?.type === "CallExpression" && current.callee?.type === "Identifier" && current.callee.name === "start";
}
function isEnvSource(source) {
  return /(^|[^A-Za-z0-9_$])env$/.test(source.trim());
}
function patternNames(pattern, names, keys = null) {
  const current = unwrapNode(pattern);
  if (!current) return;
  if (current.type === "Identifier") {
    names.add(current.name);
    return;
  }
  if (current.type === "AssignmentPattern") {
    patternNames(current.left, names, keys);
    return;
  }
  if (current.type === "ObjectPattern") {
    for (const prop of current.properties) {
      if (prop.type !== "Property") continue;
      const key = prop.key?.name ?? prop.key?.value;
      if (keys && !keys.has(key)) continue;
      patternNames(prop.value, names, keys);
    }
  }
}
function collectNameCandidates(info) {
  const declarators = [];
  const assignments = [];
  const params = [];
  walkTypes(info.program, ["VariableDeclarator", "AssignmentExpression", "FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"], (node) => {
    if (node.type === "VariableDeclarator" && node.id && node.init) declarators.push(node);
    if (node.type === "AssignmentExpression" && node.left && node.right) assignments.push(node);
    if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) {
      for (const param of node.params ?? []) params.push(unwrapNode(param));
    }
  });
  return { declarators, assignments, params };
}
function isCollectionConstructor(node) {
  const current = unwrapNode(node);
  return current?.type === "NewExpression" && current.callee?.type === "Identifier"
    && (current.callee.name === "Map" || current.callee.name === "Set");
}
function latestBindingValue(info, binding, at) {
  let latest = null;
  if (binding.init) latest = { start: binding.start, node: binding.init };
  for (const assignment of binding.assignments ?? []) {
    if (assignment.start < at && (!latest || assignment.start >= latest.start)) latest = { start: assignment.start, node: assignment.value };
  }
  return latest?.node ?? null;
}
function isCollectionExpression(info, node, seen = new Set()) {
  const current = unwrapNode(node);
  if (!current) return false;
  if (isCollectionConstructor(current)) return true;
  if (current.type === "Identifier") {
    const binding = bindingAt(info, current.name, current.start);
    if (!binding || seen.has(binding)) return false;
    const value = latestBindingValue(info, binding, current.start);
    if (!value) return false;
    const next = new Set(seen);
    next.add(binding);
    return isCollectionExpression(info, value, next);
  }
  if (current.type === "ConditionalExpression") {
    return isCollectionExpression(info, current.consequent, seen)
      && isCollectionExpression(info, current.alternate, seen);
  }
  return false;
}
function collectR2Names(info) {
  const names = new Set(R2_OBJECTS);
  const { declarators, assignments, params } = collectNameCandidates(info);
  const add = (name) => { if (name) names.add(name); };
  // An explicit R2Bucket type decides, whatever the name is.
  const typedR2 = (node) => node?.type === "Identifier" && node.typeAnnotation
    && /\bR2Bucket\b/.test(nodeSource(info.text, node.typeAnnotation));
  for (const node of declarators) if (typedR2(node.id)) add(node.id.name);
  for (const param of params) {
    const current = unwrapNode(param);
    const target = current?.type === "AssignmentPattern" ? current.left
      : current?.type === "TSParameterProperty" ? current.parameter : current;
    if (typedR2(target)) add(target.name);
    if (current?.type === "Identifier" && R2_OBJECTS.has(current.name)) add(current.name);
    if (current?.type === "AssignmentPattern" && current.left?.type === "Identifier" && R2_OBJECTS.has(current.left.name)) add(current.left.name);
    if (current?.type === "ObjectPattern") patternNames(current, names, new Set([...R2_OBJECTS, "ATTACHMENTS"]));
  }
  for (let pass = 0; pass < 4; pass += 1) {
    const before = names.size;
    for (const node of declarators) {
      if (isCollectionExpression(info, node.init)) continue;
      const source = nodeSource(info.text, unwrapNode(node.init)).trim();
      if (node.id?.type === "Identifier") {
        const last = source.split(/[.?]/).filter(Boolean).at(-1);
        if (/\bgetR2Bucket\s*\(/.test(source) || R2_OBJECTS.has(last) || /(^|\.)ATTACHMENTS$/.test(source) || names.has(source)) {
          add(node.id.name);
        }
      } else if (node.id?.type === "ObjectPattern") {
        patternNames(node.id, names, new Set([...R2_OBJECTS, "ATTACHMENTS"]));
      }
    }
    for (const node of assignments) {
      if (isCollectionExpression(info, node.right)) continue;
      const source = nodeSource(info.text, unwrapNode(node.right)).trim();
      if (node.left?.type === "Identifier") {
        const last = source.split(/[.?]/).filter(Boolean).at(-1);
        if (/\bgetR2Bucket\s*\(/.test(source) || R2_OBJECTS.has(last) || /(^|\.)ATTACHMENTS$/.test(source) || names.has(source)) {
          add(node.left.name);
        }
      } else if (node.left?.type === "ObjectPattern") {
        patternNames(node.left, names, new Set([...R2_OBJECTS, "ATTACHMENTS"]));
      }
    }
    if (names.size === before) break;
  }
  return names;
}
function collectDbNames(info) {
  const dbNames = new Set(DB_OBJECTS);
  const startResults = new Set();
  const { declarators, assignments, params } = collectNameCandidates(info);
  for (const node of declarators) {
    if (node.id?.type === "Identifier" && isStartCallNode(node.init)) startResults.add(node.id.name);
  }
  for (const node of assignments) {
    if (node.left?.type === "Identifier" && isStartCallNode(node.right)) startResults.add(node.left.name);
  }
  for (const param of params) {
    const current = unwrapNode(param);
    if (current?.type === "Identifier" && DB_OBJECTS.has(current.name)) dbNames.add(current.name);
    if (current?.type === "AssignmentPattern" && current.left?.type === "Identifier" && DB_OBJECTS.has(current.left.name)) dbNames.add(current.left.name);
    if (current?.type === "ObjectPattern") patternNames(current, dbNames, new Set([...DB_OBJECTS, "DB"]));
  }
  for (let pass = 0; pass < 4; pass += 1) {
    const before = dbNames.size;
    const beforeStart = startResults.size;
    for (const node of declarators) {
      const source = nodeSource(info.text, unwrapNode(node.init)).trim();
      if (node.id?.type === "Identifier") {
        if (isStartCallNode(node.init) || startResults.has(source)) {
          startResults.add(node.id.name);
          continue;
        }
        const member = /^([A-Za-z_$][\w$]*)\.db$/.exec(source);
        if (/\bgetD1Database\s*\(/.test(source)
          || (member && startResults.has(member[1])) || dbNames.has(source)) {
          dbNames.add(node.id.name);
        }
      } else if (node.id?.type === "ObjectPattern") {
        const member = /^([A-Za-z_$][\w$]*)\.db$/.exec(source);
        if (isStartCallNode(node.init) || startResults.has(source) || (member && startResults.has(member[1])) || isEnvSource(source)) {
          patternNames(node.id, dbNames, new Set(["db", "DB"]));
        }
      }
    }
    for (const node of assignments) {
      const source = nodeSource(info.text, unwrapNode(node.right)).trim();
      if (node.left?.type === "Identifier") {
        if (isStartCallNode(node.right) || startResults.has(source)) {
          startResults.add(node.left.name);
          continue;
        }
        const member = /^([A-Za-z_$][\w$]*)\.db$/.exec(source);
        if (/\bgetD1Database\s*\(/.test(source)
          || (member && startResults.has(member[1])) || dbNames.has(source)) {
          dbNames.add(node.left.name);
        }
      } else if (node.left?.type === "ObjectPattern") {
        const member = /^([A-Za-z_$][\w$]*)\.db$/.exec(source);
        if (isStartCallNode(node.right) || startResults.has(source) || (member && startResults.has(member[1])) || isEnvSource(source)) {
          patternNames(node.left, dbNames, new Set(["db", "DB"]));
        }
      }
    }
    if (dbNames.size === before && startResults.size === beforeStart) break;
  }
  return { dbNames, startResults };
}
function r2Writes(info, names = collectR2Names(info)) {
  const found = [];
  walkTypes(info.program, ["CallExpression"], (node) => {
    if (node.type !== "CallExpression" || node.callee?.type !== "MemberExpression") return;
    const method = node.callee.property?.name ?? node.callee.property?.value;
    if (method !== "put" && method !== "delete") return;
    const receiver = unwrapNode(node.callee.object);
    if (receiver?.type === "Identifier" && isCollectionExpression(info, receiver)) return;
    const object = nodeSource(info.text, node.callee.object);
    const last = object.split(/[.?]/).filter(Boolean).at(-1);
    if (names.has(last) || /(^|\.)ATTACHMENTS$/.test(object) || /\bgetR2Bucket\s*\(/.test(object)) {
      found.push({ start: node.start, method });
    }
  });
  return found;
}
function envAliases(info) {
  const aliases = new Map();
  const addPattern = (pattern) => {
    for (const prop of pattern.properties) {
      if (prop.type !== "Property") continue;
      const key = prop.key?.name ?? prop.key?.value;
      if (!["DB", "ATTACHMENTS", "POLICY_EMBEDDINGS"].includes(key)) continue;
      const value = prop.value?.type === "AssignmentPattern" ? prop.value.left : prop.value;
      if (value?.type === "Identifier") aliases.set(value.name, key);
    }
  };
  walkTypes(info.program, ["VariableDeclarator", "AssignmentExpression"], (node) => {
    if (node.type === "VariableDeclarator" && node.id?.type === "ObjectPattern" && node.init) {
      const init = nodeSource(info.text, unwrapNode(node.init));
      if (/(^|[^A-Za-z0-9_$])env$/.test(init)) addPattern(node.id);
    }
    if (node.type === "AssignmentExpression" && node.left?.type === "ObjectPattern" && node.right) {
      const right = nodeSource(info.text, unwrapNode(node.right));
      if (/(^|[^A-Za-z0-9_$])env$/.test(right)) addPattern(node.left);
    }
  });
  return aliases;
}
function isRegexExecObject(info, objectNode) {
  const object = unwrapNode(objectNode);
  if (object?.type === "Literal" && object.regex) return true;
  if (object?.type === "Identifier") return resolveRegexBinding(info, object);
  return false;
}
function nonRegexExecCalls(info) {
  const found = [];
  walkTypes(info.program, ["CallExpression"], (node) => {
    if (node.type !== "CallExpression" || node.callee?.type !== "MemberExpression") return;
    const method = node.callee.property?.name ?? node.callee.property?.value;
    if (method !== "exec") return;
    if (isRegexExecObject(info, node.callee.object)) return;
    found.push(node);
  });
  return found;
}
function collectPrepareCalls(info) {
  const found = [];
  walkTypes(info.program, ["CallExpression"], (node) => {
    if (node.type !== "CallExpression" || node.callee?.type !== "MemberExpression") return;
    const method = node.callee.property?.name ?? node.callee.property?.value;
    if (method === "prepare") found.push(node);
  });
  return found;
}
function dynamicCode(file, info) {
  walkTypes(info.program, ["CallExpression", "NewExpression", "ImportExpression"], (node) => {
    if ((node.type === "CallExpression" || node.type === "NewExpression") && node.callee?.type === "Identifier"
      && ["eval", "Function"].includes(node.callee.name)) {
      report("C-02b.dynamic-code", file, info.line(node.start), "文字列をコードとして実行している");
    }
    if (node.type === "ImportExpression" && node.source?.type !== "Literal") {
      report("C-02b.dynamic-code", file, info.line(node.start), "実行時に決まる import() を使っている");
    }
    if (node.type === "CallExpression" && node.callee?.type === "Identifier" && node.callee.name === "require"
      && node.arguments[0]?.type !== "Literal") {
      report("C-02b.dynamic-code", file, info.line(node.start), "実行時に決まる require() を使っている");
    }
  });
}

// ── Layer checks in src/ ──
const entryLayer = new Map(layers.entry.map((entry) => [entry.path, entry]));
const limitedLayer = new Map(layers.limited.map((entry) => [entry.path, entry]));
const businessLayer = new Map(layers.businessWriters.map((entry) => [entry.path, entry]));
const envBindings = new Map(layers.envBindings.map((entry) => [entry.path, entry]));
const BINDING_NAMES = ["DB", "ATTACHMENTS", "POLICY_EMBEDDINGS"];

for (const file of files.filter((f) => f.startsWith("src/") && isCode(f))) {
  const info = parsed.get(file);
  const entry = entryLayer.get(file);
  const limited = limitedLayer.get(file);
  const business = businessLayer.get(file);
  const sqls = collectSqlEntries(info);
  const writes = sqls.filter((item) => isWrite(item.value));
  const ddls = sqls.filter((item) => isDdl(item.value));
  const r2 = r2Writes(info);
  const aliases = envAliases(info);
  const execs = nonRegexExecCalls(info);
  const aliasDbStarts = new Set();
  const aliasR2Starts = new Set();
  if (entry || limited) {
    walkTypes(info.program, ["CallExpression"], (node) => {
      if (node.type !== "CallExpression" || node.callee?.type !== "MemberExpression") return;
      const method = node.callee.property?.name ?? node.callee.property?.value;
      if (!["put", "delete", "run", "batch", "exec"].includes(method)) return;
      const base = callBaseName(node.callee.object, info.text);
      const binding = aliases.get(base);
      if (!binding) return;
      if (binding === "ATTACHMENTS" && (method === "put" || method === "delete")) {
        aliasR2Starts.add(node.start);
        report("C-02b.env-alias-r2", file, info.line(node.start), "環境から取り出した R2 を更新している");
      } else if (binding === "DB" && ["run", "batch", "exec"].includes(method)) {
        aliasDbStarts.add(node.start);
        report("C-02b.env-alias-db", file, info.line(node.start), "環境から取り出した DB を更新している");
      }
    });
  }

  if (entry) {
    for (const item of writes) report("C-02b.entry-sql", file, info.line(item.start), "入口の層に更新のSQLがある");
    for (const item of ddls) report("C-02b.entry-ddl", file, info.line(item.start), "入口の層にDDLがある");
    for (const item of r2) {
      if (!aliasR2Starts.has(item.start)) report("C-02b.entry-r2", file, info.line(item.start), "入口の層で R2 を更新している");
    }
    walkTypes(info.program, ["CallExpression"], (node) => {
      if (node.type === "CallExpression" && node.callee?.type === "MemberExpression") {
        if (aliasDbStarts.has(node.start)) return;
        const method = node.callee.property?.name ?? node.callee.property?.value;
        if (method === "batch" || method === "run") report("C-02b.entry-call", file, info.line(node.start), "入口の層で DB の呼び出しを使っている");
      }
    });
    for (const call of execs) {
      if (!aliasDbStarts.has(call.start)) report("C-02b.entry-exec", file, info.line(call.start), "入口の層で .exec() を呼んでいる");
    }
  } else if (limited) {
    const allowedWrites = new Set(limited.writeTables);
    for (const item of writes) {
      const tables = writeTablesIn(item.value);
      if (!tables.length) report("C-02b.limited-dynamic", file, info.line(item.start), "更新先の表を静的に確認できない");
      for (const table of tables) {
        if (!allowedWrites.has(table)) report("C-02b.limited-table", file, info.line(item.start), "許可していない表に書いている");
      }
    }
    for (const item of ddls) report("C-02b.limited-ddl", file, info.line(item.start), "表を限った層にDDLがある");
    for (const call of execs) {
      if (!aliasDbStarts.has(call.start)) report("C-02b.limited-exec", file, info.line(call.start), "表を限った層で .exec() を呼んでいる");
    }
    for (const item of r2) {
      if (!aliasR2Starts.has(item.start)) report("C-02b.limited-r2", file, info.line(item.start), "表を限った層で R2 を更新している");
    }
    for (const node of collectPrepareCalls(info)) {
      if (limitedPrepareExceptions.has(file)) continue;
      const sql = node.arguments[0] ? resolveString(info, node.arguments[0]) : null;
      if (sql === null) report("C-02b.limited-prepare", file, info.line(node.start), "prepare() の SQL を静的に確認できない");
    }
    if (limited.readTables) {
      const allowedTables = new Set([...limited.writeTables, ...limited.readTables]);
      for (const item of sqls) {
        if (!SQL_START.test(stripSqlComments(item.value))) continue;
        for (const table of tablesIn(item.value)) {
          if (!allowedTables.has(table)) report("C-02b.limited-table", file, info.line(item.start), "許可していない表に触れている");
        }
      }
    }
  } else if (business) {
    if (!writes.length && !r2.length) report("C-02b.business-stale", file, 1, "更新のSQLも R2 の更新もないのに、業務処理の一覧にある");
  } else {
    for (const item of writes) report("C-02b.business-unlisted", file, info.line(item.start), "業務処理の層の一覧にないファイルに更新のSQLがある");
    for (const item of r2) report("C-02b.business-unlisted", file, info.line(item.start), "業務処理の層の一覧にないファイルで R2 を更新している");
  }

  const allowedBindings = envBindings.get(file)?.bindings ?? [];
  walkTypes(info.program, ["MemberExpression", "ObjectPattern"], (node) => {
    if (node.type === "MemberExpression") {
      const property = node.computed
        ? (node.property?.type === "Literal" ? node.property.value : null)
        : (node.property?.name ?? node.property?.value);
      if (node.computed && typeof property !== "string") {
        const object = nodeSource(info.text, node.object);
        if (/(^|[^A-Za-z0-9_$])env$/.test(object)) report("C-02b.env-dynamic", file, info.line(node.start), "env の項目を、実行時に決まる名前で読んでいる");
      } else if (BINDING_NAMES.includes(property) && !allowedBindings.includes(property)) {
        report("C-02b.env-binding", file, info.line(node.start), "許可していない環境バインディングに触れている");
      }
    }
    if (node.type === "ObjectPattern") {
      for (const prop of node.properties) {
        if (prop.type !== "Property") continue;
        const key = prop.key?.name ?? prop.key?.value;
        if (BINDING_NAMES.includes(key) && !allowedBindings.includes(key)) {
          report("C-02b.env-binding", file, info.line(node.start), "許可していない環境バインディングを取り出している");
        }
      }
    }
  });
}
for (const file of files.filter((f) => (f.startsWith("src/") || f.startsWith("local/")) && isCode(f) && !f.startsWith("local/policy-ocr/node_modules/"))) {
  dynamicCode(file, parsed.get(file));
}

// ── Public files must not load server or local modules ──
for (const file of files.filter((f) => f.startsWith("public/") && isCode(f))) {
  const info = parsed.get(file);
  const checkSpecifier = (spec, start) => {
    if (typeof spec !== "string") return;
    let target = spec;
    if (/^\.\.?\//.test(spec) || spec.startsWith("/")) {
      target = spec.startsWith("/") ? spec.slice(1) : normalize(join(dirname(file), spec));
    } else return;
    target = target.replace(/\\/g, "/");
    if (target === "src" || target.startsWith("src/") || target === "local" || target.startsWith("local/")) {
      report("C-02b.public-import", file, info.line(start), "画面のコードからサーバー・ローカルのコードを読み込んでいる");
    }
  };
  walkTypes(info.program, ["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression", "Literal"], (node) => {
    if (["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration"].includes(node.type) && node.source?.type === "Literal") {
      checkSpecifier(node.source.value, node.start);
    }
    if (node.type === "ImportExpression") {
      const stack = [node.source];
      while (stack.length) {
        const source = stack.pop();
        if (!source || typeof source !== "object") continue;
        if (source.type === "Literal" && typeof source.value === "string") checkSpecifier(source.value, node.start);
        else if (source.type === "ConditionalExpression") stack.push(source.consequent, source.alternate);
        else if (source.type === "TemplateLiteral" && source.expressions.length === 0) checkSpecifier(source.quasis[0]?.value?.cooked ?? "", node.start);
        else {
          walkTypes(source, ["Literal"], (child) => {
            if (child.type === "Literal" && typeof child.value === "string") checkSpecifier(child.value, node.start);
          });
        }
      }
    }
    if (node.type === "Literal" && typeof node.value === "string" && /^(?:\.\.?\/|\/)*(?:src|local)\//.test(node.value)) {
      checkSpecifier(node.value, node.start);
    }
  });
}

// ── Local scripts that touch DB/R2 ──
const allowedLocal = new Map(localTouches.map((entry) => [entry.path, entry]));
for (const file of localMjs) {
  const info = parsed.get(file);
  if (!info) continue;
  let touches = false;
  const { dbNames, startResults } = collectDbNames(info);
  const r2Names = collectR2Names(info);
  const isDbExecTarget = (objectNode) => {
    const source = nodeSource(info.text, unwrapNode(objectNode)).trim();
    const member = /^([A-Za-z_$][\w$]*)\.db$/.exec(source);
    if (member && startResults.has(member[1])) return true;
    if (/\bgetD1Database\s*\(/.test(source)) return true;
    const base = callBaseName(objectNode, info.text);
    return base !== null && dbNames.has(base);
  };
  walkTypes(info.program, ["ImportDeclaration", "ImportExpression", "CallExpression", "VariableDeclarator", "AssignmentExpression"], (node) => {
    if (node.type === "ImportDeclaration" && node.source?.value === "node:sqlite") touches = true;
    if (node.type === "ImportExpression" && node.source?.type === "Literal" && node.source.value === "node:sqlite") touches = true;
    if (node.type === "CallExpression") {
      const callee = node.callee;
      const member = callee?.type === "MemberExpression";
      const name = member ? (callee.property?.name ?? callee.property?.value)
        : callee?.type === "Identifier" ? callee.name : null;
      if (["getD1Database", "getR2Bucket"].includes(name) || (member && name === "prepare")) touches = true;
    }
    if (node.type === "VariableDeclarator" && node.init) {
      if (node.id?.type === "ObjectPattern") {
        const source = nodeSource(info.text, unwrapNode(node.init)).trim();
        const member = /^([A-Za-z_$][\w$]*)\.db$/.exec(source);
        if (isStartCallNode(node.init) || startResults.has(source) || (member && startResults.has(member[1]))) {
          if (node.id.properties.some((prop) => prop.type === "Property" && ["db", "DB"].includes(prop.key?.name ?? prop.key?.value))) touches = true;
        }
      }
    }
    if (node.type === "AssignmentExpression" && node.left?.type === "ObjectPattern" && node.right) {
      const source = nodeSource(info.text, unwrapNode(node.right)).trim();
      const member = /^([A-Za-z_$][\w$]*)\.db$/.exec(source);
      if (isStartCallNode(node.right) || startResults.has(source) || (member && startResults.has(member[1]))) {
        if (node.left.properties.some((prop) => prop.type === "Property" && ["db", "DB"].includes(prop.key?.name ?? prop.key?.value))) touches = true;
      }
    }
  });
  walkTypes(info.program, ["MemberExpression", "CallExpression"], (node) => {
    if (node.type === "MemberExpression" && node.property && !node.computed) {
      const prop = node.property.name ?? node.property.value;
      if (prop === "db") touches = true;
    }
    if (node.type !== "CallExpression" || node.callee?.type !== "MemberExpression") return;
    const method = node.callee.property?.name ?? node.callee.property?.value;
    if (method === "exec" && !isRegexExecObject(info, node.callee.object) && isDbExecTarget(node.callee.object)) touches = true;
  });
  const localR2Writes = r2Writes(info, r2Names);
  if (localR2Writes.length) touches = true;
  if (/\bd1\s+execute\b/.test(info.text)) touches = true;
  if (!touches) continue;
  const entry = allowedLocal.get(file);
  if (!entry) {
    report("C-02b.local-unlisted", file, 1, "DBやR2に触れる local ファイルが checks/config.mjs の一覧にない");
    continue;
  }
  if (entry.kind === "読むだけ") {
    const sqls = collectSqlEntries(info);
    for (const item of sqls) {
      if (isWrite(item.value)) report("C-02b.local-read-sql", file, info.line(item.start), "「読むだけ」の local ファイルに更新のSQLがある");
      if (isDdl(item.value)) report("C-02b.local-read-ddl", file, info.line(item.start), "「読むだけ」の local ファイルにDDLがある");
    }
    for (const call of nonRegexExecCalls(info)) {
      if (isDbExecTarget(call.callee.object)) report("C-02b.local-read-exec", file, info.line(call.start), "「読むだけ」の local ファイルで .exec() を呼んでいる");
    }
    for (const item of localR2Writes) report("C-02b.local-read-r2", file, info.line(item.start), "「読むだけ」の local ファイルで R2 を更新している");
  }
}

finish("static", problems, `ソース${codeFiles.length}件、Miniflare${miniflareCount}件、local ${localMjs.length}件。C-01b、C-02b`);
