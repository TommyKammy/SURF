// Static checks for database destinations, storage layers, and local data tools.
// Usage: node checks/static.mjs [repository-root]
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { parseSync } from "oxc-parser";
import { finish, isStringLike, listFiles, loadConfig, nodeSource, stringPrefix, walk } from "./lib.mjs";

const root = resolve(process.argv[2] ?? ".");
const config = await loadConfig(root);
const problems = [];
const report = (id, file, message) => problems.push(`${id} ${file}: ${message}`);

const files = listFiles(root);
const read = (file) => readFileSync(join(root, file), "utf8");
const isCode = (file) => /\.([mc]?[jt]s|[jt]sx)$/.test(file) && !file.endsWith(".d.ts");
const scopeFiles = files.filter((f) => /^(src|local|public|checks)\//.test(f) && !f.includes("/node_modules/"));
const codeFiles = scopeFiles.filter(isCode);
const packageFiles = files.filter((f) => f === "package.json" || (f.startsWith("local/") && /(^|\/)package\.json$/.test(f) && !f.includes("/node_modules/")));
const scanFiles = [...new Set([...scopeFiles, ...packageFiles])];
const localMjs = files.filter((f) => f.startsWith("local/") && f.endsWith(".mjs") && !f.includes("/node_modules/"));
const { connections, layers, localTouches } = config;
const KINDS = new Set(["保守", "復元", "DBの構造の変更", "合成データ・デモ", "読むだけ", "アプリの起動", "自分専用の記録（業務のDBではない）"]);

// ── Configuration mistakes. A silent typo must not make a check pass. ──
const wrongPath = (path, label = path) => {
  if (!path || !existsSync(join(root, path))) report("設定", "checks/config.mjs", `「${label}」がない`);
};
const needReason = (entry, label) => {
  if (!entry?.reason || !String(entry.reason).trim()) report("設定", "checks/config.mjs", `「${label}」に理由がない`);
};
for (const entry of connections.driverUses) { wrongPath(entry.path); needReason(entry, entry.path); if (!entry.module) report("設定", "checks/config.mjs", `「${entry.path}」に部品名がない`); }
for (const entry of connections.urls) needReason(entry, String(entry.pattern ?? entry));
for (const entry of connections.hosts) needReason(entry, String(entry.value ?? entry));
for (const entry of connections.remoteCommands) { needReason(entry, entry.command ?? "remoteCommands"); if (!entry.command) report("設定", "checks/config.mjs", "remoteCommands のコマンドがない"); }
for (const entry of connections.wranglerFiles) { wrongPath(entry.path); needReason(entry, entry.path); }
for (const entry of connections.miniflare.creators) { wrongPath(entry.path); needReason(entry, entry.path); }
if (!connections.miniflare.d1Bindings?.length || !connections.miniflare.r2Bindings?.length) report("設定", "checks/config.mjs", "Miniflare の D1/R2 バインディング名がない");
for (const group of ["entry", "limited", "businessWriters", "envBindings"]) {
  for (const entry of layers[group]) {
    wrongPath(entry.path); needReason(entry, entry.path);
    if (group === "limited" && (!Array.isArray(entry.writeTables) || !entry.writeTables.length)) report("設定", "checks/config.mjs", `「${entry.path}」に書ける表がない`);
    if (group === "envBindings" && (!Array.isArray(entry.bindings) || !entry.bindings.length)) report("設定", "checks/config.mjs", `「${entry.path}」に許可したバインディングがない`);
  }
}
for (const entry of localTouches) {
  wrongPath(entry.path); needReason(entry, entry.path);
  if (!KINDS.has(entry.kind)) report("設定", "checks/config.mjs", `「${entry.path}」の種類「${entry.kind}」が決めた種類にない`);
}
for (const entry of config.secrets.allow) {
  if (!entry?.reason || !String(entry.reason).trim()) report("設定", "checks/config.mjs", `秘密の許可「${entry?.sha256 ?? "?"}」に理由がない`);
  if (!/^[a-f0-9]{64}$/.test(entry?.sha256 ?? "")) report("設定", "checks/config.mjs", "秘密の許可に sha256 がない");
}
if (!codeFiles.length) report("設定", "checks/config.mjs", "調べるソースが1件もない");
if (!localMjs.length) report("設定", "checks/config.mjs", "調べる local/**/*.mjs が1件もない");
if (problems.length) { finish("static", problems, ""); process.exit(1); }

const parsed = new Map();
for (const file of codeFiles) {
  const text = read(file);
  const { program, errors } = parseSync(file, text);
  if (errors.length) report("C-02b", file, "解析できないので、調べられない");
  parsed.set(file, { text, program });
}

// ── Database drivers in code and package manifests ──
const DRIVERS = [
  "pg", "postgres", "mysql", "mysql2", "mongodb", "mssql", "oracledb", "redis", "ioredis",
  "better-sqlite3", "sqlite3", "@libsql/client", "@neondatabase/serverless", "@planetscale/database",
  "node:sqlite", "bun:sqlite", "cloudflare:sockets",
];
const matchesDriver = (name, list) => list.some((d) => name === d || name.startsWith(d.endsWith("/") ? d : `${d}/`));
const isDriver = (name) => matchesDriver(name, DRIVERS);
const allowedDriver = (file, name) => connections.driverUses.some((entry) => entry.path === file && entry.module === name);

for (const [file, { program }] of parsed) {
  const imports = [];
  walk(program, (node) => {
    if (["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration"].includes(node.type) && node.source && node.importKind !== "type" && node.exportKind !== "type") {
      imports.push(node.source.value);
    }
    if (node.type === "ImportExpression" && node.source?.type === "Literal" && typeof node.source.value === "string") imports.push(node.source.value);
    if (node.type === "CallExpression" && node.callee?.type === "Identifier" && node.callee.name === "require"
      && node.arguments[0]?.type === "Literal" && typeof node.arguments[0].value === "string") imports.push(node.arguments[0].value);
  });
  for (const name of imports) {
    if (isDriver(name) && !allowedDriver(file, name)) {
      report("C-01b", file, `許可していない、DBにつなぐ部品「${name}」を読み込んでいる`);
    }
  }
}
for (const file of packageFiles) {
  let pkg;
  try { pkg = JSON.parse(read(file)); }
  catch { report("C-01b", file, "package.json として読めない"); continue; }
  for (const section of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    for (const name of Object.keys(pkg[section] ?? {})) {
      if (isDriver(name)) report("C-01b", file, `許可していない、DBにつなぐ部品「${name}」がある`);
    }
  }
}

// ── Database connection URLs ──
const DB_URL = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|libsql|sqlserver|sqlite):\/\/[^\s"'`<>)]*/gi;
const urlAllowed = (url) => connections.urls.some((entry) => entry.pattern instanceof RegExp && entry.pattern.test(url));
for (const file of scanFiles) {
  const text = read(file);
  if (text.includes("\0")) continue;
  for (const [url] of text.matchAll(DB_URL)) {
    if (urlAllowed(url)) continue;
    const safe = url.replace(/\/\/[^@/]*@/, "//…@").slice(0, 80);
    report("C-01b", file, `許可していないDBの接続先が書かれている（${safe}）`);
  }
}

// ── Remote-cloud switches and wrangler configuration files ──
const remoteFlag = new RegExp("(?:^|[\\s\"'`])--rem" + "ote(?![\\w-])", "m");
const remoteOptions = new RegExp("\\b(?:" + ["remote" + "ProxyConnectionString", "mixedMode" + "ConnectionString", "remote" + "Bindings"].join("|") + ")\\b");
const remoteTrue = new RegExp("\\brem" + "ote\\s*:\\s*true\\b");
for (const file of scanFiles) {
  const text = read(file);
  if (text.includes("\0")) continue;
  let rest = text;
  for (const entry of connections.remoteCommands) rest = rest.split(entry.command).join("");
  if (remoteFlag.test(rest) || remoteOptions.test(rest) || remoteTrue.test(rest)) {
    report("C-01b", file, "手元からクラウドの資源につなぐ指定がある");
  }
}
const wranglerFiles = files.filter((f) => /(^|\/)wrangler[^/]*\.(jsonc?|toml)$/.test(f));
const allowedWrangler = connections.wranglerFiles.map((entry) => entry.path).sort();
if (wranglerFiles.sort().join(",") !== allowedWrangler.join(",")) {
  report("C-01b", wranglerFiles.join("、") || "wrangler", `wrangler の設定ファイルは置かない（「${wranglerFiles.join("、") || "なし"}」）`);
}

// ── Miniflare creation sites and binding names ──
const miniflareCreators = new Map();
let miniflareCount = 0;
for (const [file, { program }] of parsed) {
  walk(program, (node) => {
    if (node.type !== "NewExpression" || node.callee?.type !== "Identifier" || node.callee.name !== "Miniflare") return;
    miniflareCount += 1;
    if (!connections.miniflare.creators.some((entry) => entry.path === file)) {
      report("C-01b", file, "一覧にない場所で Miniflare を作っている");
    }
    walk(node.arguments, (child) => {
      if (child.type === "Property") {
        const key = child.key?.name ?? child.key?.value;
        if (key === "d1Databases" || key === "r2Buckets") {
          const allowed = key === "d1Databases" ? connections.miniflare.d1Bindings : connections.miniflare.r2Bindings;
          if (child.value?.type !== "ObjectExpression") {
            report("C-01b", file, `Miniflare の ${key} のバインディング名を静的に確認できない`);
            return;
          }
          for (const prop of child.value.properties) {
            if (prop.type !== "Property") { report("C-01b", file, `Miniflare の ${key} に静的に確認できない項目がある`); continue; }
            const name = prop.key?.name ?? prop.key?.value;
            if (!allowed.includes(name)) report("C-01b", file, `Miniflare の ${key} に許可していないバインディング名「${name}」がある`);
          }
        }
      }
      if (child.type === "CallExpression" && child.callee?.type === "MemberExpression") {
        const method = child.callee.property?.name ?? child.callee.property?.value;
        if (method === "getD1Database" || method === "getR2Bucket") {
          const allowed = method === "getD1Database" ? connections.miniflare.d1Bindings : connections.miniflare.r2Bindings;
          const arg = child.arguments[0];
          if (arg?.type !== "Literal" || typeof arg.value !== "string") {
            report("C-01b", file, `${method} のバインディング名を静的に確認できない`);
          } else if (!allowed.includes(arg.value)) {
            report("C-01b", file, `${method} に許可していないバインディング名「${arg.value}」がある`);
          }
        }
      }
    });
    miniflareCreators.set(file, (miniflareCreators.get(file) ?? 0) + 1);
  });
}
if (!miniflareCount) report("設定", "checks/config.mjs", "Miniflare を作る場所が1件も見つからない");

// ── Layer checks in src/ ──
const WRITE_SQL = /^\s*(?:insert(?:\s+or\s+\w+)?\s+into|replace\s+into|merge\s+into|delete\s+from|update(?:\s+or\s+\w+)?\s+(?!set\b)[\w"`$?.]+\s+set)\b/i;
const CTE_WRITE = /^\s*with\b[\s\S]*\b(?:insert\s+(?:or\s+\w+\s+)?into|replace\s+into|delete\s+from|update\s+[\w"`$?.]+\s+set)\b/i;
const isWrite = (sql) => WRITE_SQL.test(sql) || CTE_WRITE.test(sql);
const SQL_START = /^\s*(?:select|insert|update|delete|replace|with|merge)\b/i;
const writeTablesIn = (sql) => {
  const names = [];
  const patterns = [
    /\binsert(?:\s+or\s+\w+)?\s+into\s+["`]?([A-Za-z_]\w*)/gi,
    /\breplace\s+into\s+["`]?([A-Za-z_]\w*)/gi,
    /\bmerge\s+into\s+["`]?([A-Za-z_]\w*)/gi,
    /\bdelete\s+from\s+["`]?([A-Za-z_]\w*)/gi,
    /\bupdate(?:\s+or\s+\w+)?\s+(?!set\b)["`]?([A-Za-z_]\w*)["`]?\s+set\b/gi,
  ];
  for (const re of patterns) for (const m of sql.matchAll(re)) names.push(m[1]);
  return names;
};
const tablesIn = (sql) => {
  const names = new Set();
  for (const m of sql.matchAll(/\b(?:from|join|into|update)\s+["`]?([A-Za-z_]\w*)/gi)) names.add(m[1]);
  for (const m of sql.matchAll(/\bdelete\s+from\s+["`]?([A-Za-z_]\w*)/gi)) names.add(m[1]);
  return [...names];
};
const entryLayer = new Map(layers.entry.map((entry) => [entry.path, entry]));
const limitedLayer = new Map(layers.limited.map((entry) => [entry.path, entry]));
const businessLayer = new Map(layers.businessWriters.map((entry) => [entry.path, entry]));
const envBindings = new Map(layers.envBindings.map((entry) => [entry.path, entry]));
const BINDING_NAMES = ["DB", "ATTACHMENTS", "POLICY_EMBEDDINGS"];
const R2_OBJECTS = new Set(["ATTACHMENTS", "attachments", "bucket", "r2"]);

function sqlCandidates(text, program) {
  const found = [];
  walk(program, (node, parent) => {
    if (!isStringLike(node) || stringPrefix(node) === null) return;
    if (parent?.type === "BinaryExpression" && parent.operator === "+" && stringPrefix(parent) !== null) return;
    if (parent?.type === "TemplateLiteral") return;
    found.push(stringPrefix(node));
  });
  return found;
}
function r2Writes(program, text) {
  const names = new Set(R2_OBJECTS);
  walk(program, (node) => {
    if (node.type !== "VariableDeclarator" || node.id?.type !== "Identifier" || !node.init) return;
    const init = nodeSource(text, node.init);
    const last = init.split(/[.?]/).filter(Boolean).at(-1);
    if (R2_OBJECTS.has(last) || /(^|\.)ATTACHMENTS$/.test(init)) names.add(node.id.name);
  });
  const found = [];
  walk(program, (node) => {
    if (node.type !== "CallExpression" || node.callee?.type !== "MemberExpression") return;
    const method = node.callee.property?.name ?? node.callee.property?.value;
    if (method !== "put" && method !== "delete") return;
    const object = nodeSource(text, node.callee.object);
    const last = object.split(/[.?]/).filter(Boolean).at(-1);
    if (names.has(last) || /(^|\.)ATTACHMENTS$/.test(object)) found.push(nodeSource(text, node));
  });
  return found;
}
function forbiddenDynamicCode(file, program) {
  walk(program, (node) => {
    if ((node.type === "CallExpression" || node.type === "NewExpression") && node.callee?.type === "Identifier"
      && ["eval", "Function"].includes(node.callee.name)) {
      report("C-02b", file, "文字列をコードとして実行している");
    }
    if (node.type === "ImportExpression" && node.source?.type !== "Literal") {
      report("C-02b", file, "実行時に決まる import() を使っている");
    }
    if (node.type === "CallExpression" && node.callee?.type === "Identifier" && node.callee.name === "require"
      && node.arguments[0]?.type !== "Literal") {
      report("C-02b", file, "実行時に決まる require() を使っている");
    }
  });
}

for (const file of files.filter((f) => f.startsWith("src/") && isCode(f))) {
  const { text, program } = parsed.get(file);
  const entry = entryLayer.get(file);
  const limited = limitedLayer.get(file);
  const business = businessLayer.get(file);
  const writes = sqlCandidates(text, program).filter(isWrite);
  const r2 = r2Writes(program, text);

  if (entry) {
    for (const sql of writes) report("C-02b", file, `入口の層に更新のSQLがある：${sql.trim().replace(/\s+/g, " ").slice(0, 60)}`);
    for (const call of r2) report("C-02b", file, `入口の層で R2 を更新している：${call.slice(0, 60)}`);
    walk(program, (node) => {
      if (node.type === "CallExpression" && node.callee?.type === "MemberExpression") {
        const method = node.callee.property?.name ?? node.callee.property?.value;
        if (method === "batch" || method === "run") report("C-02b", file, `入口の層で .${method}() を呼んでいる`);
      }
    });
  } else if (limited) {
    const allowedWrites = new Set(limited.writeTables);
    for (const sql of writes) {
      const tables = writeTablesIn(sql);
      if (!tables.length) report("C-02b", file, `${limited.reason}の更新先の表を静的に確認できない`);
      for (const table of tables) {
        if (!allowedWrites.has(table)) report("C-02b", file, `許可していない表「${table}」に書いている`);
      }
    }
    if (limited.readTables) {
      const allowedTables = new Set([...limited.writeTables, ...limited.readTables]);
      for (const sql of sqlCandidates(text, program)) {
        if (!SQL_START.test(sql)) continue;
        for (const table of tablesIn(sql)) {
          if (!allowedTables.has(table)) report("C-02b", file, `許可していない表「${table}」に触れている`);
        }
      }
    }
  } else if (business) {
    if (!writes.length && !r2.length) report("設定", file, "更新のSQLも R2 の更新もないのに、業務処理の一覧（businessWriters）にある");
  } else {
    for (const sql of writes) report("C-02b", file, `業務処理の層の一覧にないファイルに更新のSQLがある：${sql.trim().replace(/\s+/g, " ").slice(0, 60)}`);
    for (const call of r2) report("C-02b", file, `業務処理の層の一覧にないファイルで R2 を更新している：${call.slice(0, 60)}`);
  }

  // Dynamic environment binding access and dynamic code in application code.
  const allowedBindings = envBindings.get(file)?.bindings ?? [];
  walk(program, (node, parent) => {
    if (node.type === "MemberExpression") {
      const property = node.computed
        ? (node.property?.type === "Literal" ? node.property.value : null)
        : (node.property?.name ?? node.property?.value);
      if (node.computed && typeof property !== "string") {
        const object = nodeSource(text, node.object);
        if (/(^|[^A-Za-z0-9_$])env$/.test(object)) report("C-02b", file, "env の項目を、実行時に決まる名前で読んでいる");
      } else if (BINDING_NAMES.includes(property) && !allowedBindings.includes(property)) {
        report("C-02b", file, `許可していない環境バインディング「${property}」に触れている`);
      }
    }
    if (node.type === "ObjectPattern") {
      for (const prop of node.properties) {
        if (prop.type !== "Property") continue;
        const key = prop.key?.name ?? prop.key?.value;
        if (BINDING_NAMES.includes(key) && !allowedBindings.includes(key)) {
          report("C-02b", file, `許可していない環境バインディング「${key}」を取り出している`);
        }
      }
    }
  });
}
for (const file of files.filter((f) => (f.startsWith("src/") || f.startsWith("local/")) && isCode(f) && !f.startsWith("local/policy-ocr/node_modules/"))) {
  const { program } = parsed.get(file);
  forbiddenDynamicCode(file, program);
}

// ── Public files must not load server or local modules ──
for (const file of files.filter((f) => f.startsWith("public/") && isCode(f))) {
  const { text, program } = parsed.get(file);
  const checkSpecifier = (spec, node) => {
    if (typeof spec !== "string") return;
    let target = spec;
    if (/^\.\.?\//.test(spec) || spec.startsWith("/")) {
      target = spec.startsWith("/") ? spec.slice(1) : normalize(join(dirname(file), spec));
    } else return;
    target = target.replace(/\\/g, "/");
    if (target === "src" || target.startsWith("src/") || target === "local" || target.startsWith("local/")) {
      report("C-02b", file, `画面のコードからサーバー・ローカルのコード「${spec}」を読み込んでいる`);
    }
  };
  walk(program, (node) => {
    if (["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration"].includes(node.type) && node.source?.type === "Literal") {
      checkSpecifier(node.source.value, node);
    }
    if (node.type === "ImportExpression") {
      const stack = [node.source];
      while (stack.length) {
        const source = stack.pop();
        if (!source || typeof source !== "object") continue;
        if (source.type === "Literal" && typeof source.value === "string") checkSpecifier(source.value, node);
        else if (source.type === "ConditionalExpression") stack.push(source.consequent, source.alternate);
        else if (source.type === "TemplateLiteral" && source.expressions.length === 0) checkSpecifier(source.quasis[0]?.value?.cooked ?? "", node);
        else {
          walk(source, (child) => {
            if (child.type === "Literal" && typeof child.value === "string") checkSpecifier(child.value, node);
          });
        }
      }
    }
    if (node.type === "Literal" && typeof node.value === "string" && /^(?:\.\.?\/|\/)*(?:src|local)\//.test(node.value)) {
      checkSpecifier(node.value, node);
    }
  });
}

// ── Local scripts that touch DB/R2 ──
const allowedLocal = new Map(localTouches.map((entry) => [entry.path, entry]));
for (const file of localMjs) {
  const text = read(file);
  let touches = false;
  const { program } = parsed.get(file);
  if (program) {
    walk(program, (node) => {
      if (node.type === "ImportDeclaration" && node.source?.value === "node:sqlite") touches = true;
      if (node.type === "ImportExpression" && node.source?.type === "Literal" && node.source.value === "node:sqlite") touches = true;
      if (node.type === "CallExpression") {
        const callee = node.callee;
        const member = callee?.type === "MemberExpression";
        const name = member ? (callee.property?.name ?? callee.property?.value)
          : callee?.type === "Identifier" ? callee.name : null;
        if (["getD1Database", "getR2Bucket"].includes(name) || (member && name === "prepare")) touches = true;
      }
    });
  }
  if (/\bd1\s+execute\b/.test(text)) touches = true;
  if (!touches) continue;
  const entry = allowedLocal.get(file);
  if (!entry) {
    report("C-02b", file, "DBやR2に触れる local ファイルが checks/config.mjs の一覧にない");
    continue;
  }
  if (entry.kind === "読むだけ") {
    for (const sql of sqlCandidates(text, program)) {
      if (isWrite(sql)) report("C-02b", file, `「読むだけ」の local ファイルに更新のSQLがある：${sql.trim().replace(/\s+/g, " ").slice(0, 60)}`);
    }
    for (const call of r2Writes(program, text)) report("C-02b", file, `「読むだけ」の local ファイルで R2 を更新している：${call.slice(0, 60)}`);
  }
}

finish("static", problems, `ソース${codeFiles.length}件、Miniflare${miniflareCount}件、local ${localMjs.length}件。C-01b、C-02b`);
