// Shared module graph, syntax tree and file helpers for the guard checks.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, relative, resolve, sep } from "node:path";
import { parseSync } from "oxc-parser";

const SKIP_DIRS = new Set([
  "node_modules", ".git", ".local", ".wrangler", ".cloudflare", ".cf", ".mf",
  "backups", "coverage", ".secrets",
]);
const CODE = /\.(?:[mc]?[jt]s|[jt]sx)$/;

export const SOURCE_EXTENSIONS = ["ts", "tsx", "mts", "cts", "mjs", "cjs", "js", "jsx"];

export function isCode(file) {
  return CODE.test(file) && !file.endsWith(".d.ts");
}

export function rel(root, file) {
  return relative(root, file).split(sep).join("/");
}

/** Every regular file under root, excluding generated/dependency directories. */
export function walkFiles(root, sub = "") {
  const base = sub ? join(root, sub) : root;
  if (!existsSync(base)) return [];
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(join(dir, entry.name));
      } else if (entry.isFile()) {
        const full = join(dir, entry.name);
        out.push(rel(root, full));
      }
    }
  };
  walk(base);
  return out.sort();
}

/** Read a file relative to the project root. */
export function readProjectFile(root, file) {
  return readFileSync(join(root, file), "utf8");
}

export function oneLine(source) {
  return String(source).replace(/\s+/g, " ").trim().slice(0, 180);
}

export function normalizeText(source) {
  return String(source).replace(/\s+/g, " ").trim();
}

/** Walk a syntax tree with parent links and the nearest named function. */
export function walkAst(node, visit, parent = null, fn = "<top>") {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit, parent, fn);
    return;
  }
  if (typeof node.type !== "string") return;
  visit(node, parent, fn);
  let inner = fn;
  if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) {
    const named = node.id?.name
      ?? (parent?.type === "VariableDeclarator" && parent.id?.type === "Identifier" ? parent.id.name : null)
      ?? (parent?.type === "Property" && parent.key?.type === "Identifier" ? parent.key.name : null)
      ?? (parent?.type === "MethodDefinition" && parent.key?.type === "Identifier" ? parent.key.name : null);
    if (named) inner = named;
  }
  for (const key of Object.keys(node)) {
    if (key === "loc" || key === "range") continue;
    const child = node[key];
    if (child && typeof child === "object") walkAst(child, visit, node, inner);
  }
}

/** Names introduced by a binding pattern. */
export function patternNames(p) {
  if (!p) return [];
  if (p.type === "Identifier") return [p.name];
  if (p.type === "ObjectPattern") return p.properties.flatMap((x) => patternNames(x.value ?? x.argument));
  if (p.type === "ArrayPattern") return p.elements.flatMap(patternNames);
  if (p.type === "AssignmentPattern") return patternNames(p.left);
  if (p.type === "RestElement") return patternNames(p.argument);
  return [];
}

/** Create a cached module graph for one project root. */
export function createProject(root) {
  const files = walkFiles(root);
  const fileSet = new Set(files);
  const modules = new Map();
  const parseCache = new Map();

  function parse(file) {
    if (!parseCache.has(file)) {
      const text = fileSet.has(file) ? readProjectFile(root, file) : readFileSync(file, "utf8");
      parseCache.set(file, { text, program: parseSync(file, text).program });
    }
    return parseCache.get(file);
  }

  function moduleOf(file) {
    if (modules.has(file)) return modules.get(file);
    const { text, program } = parse(file);
    const m = {
      file, text, program,
      local: new Map(), imports: new Map(), exports: new Map(), stars: [],
    };
    modules.set(file, m);
    const declare = (d) => {
      if (d?.type === "VariableDeclaration") {
        return d.declarations.flatMap((v) => patternNames(v.id).map((n) => (m.local.set(n, v), n)));
      }
      if (d?.id && ["FunctionDeclaration", "ClassDeclaration"].includes(d.type)) {
        m.local.set(d.id.name, d);
        return [d.id.name];
      }
      return [];
    };
    for (const s of program.body) {
      if (s.importKind === "type" || s.exportKind === "type") continue;
      if (s.type === "ImportDeclaration") {
        for (const x of s.specifiers) {
          if (x.importKind === "type") continue;
          m.imports.set(x.local.name, {
            from: s.source.value,
            name: x.type === "ImportNamespaceSpecifier" ? "*"
              : x.type === "ImportDefaultSpecifier" ? "default" : x.imported.name ?? x.imported.value,
          });
        }
      } else if (s.type === "ExportNamedDeclaration") {
        for (const n of declare(s.declaration)) m.exports.set(n, { local: n });
        for (const x of s.specifiers) {
          const inner = x.local.name ?? x.local.value;
          m.exports.set(x.exported.name ?? x.exported.value,
            s.source ? { from: s.source.value, name: inner } : { local: inner });
        }
      } else if (s.type === "ExportAllDeclaration") {
        if (s.exported) m.exports.set(s.exported.name ?? s.exported.value, { from: s.source.value, name: "*" });
        else m.stars.push(s.source.value);
      } else if (s.type === "ExportDefaultDeclaration") {
        const [n] = declare(s.declaration);
        m.local.set("default", s.declaration);
        m.exports.set("default", { local: n ?? "default" });
      } else {
        declare(s);
      }
    }
    return m;
  }

  /** Resolve one import/export specifier to a project file, or null. */
  function target(fromFile, spec, lost) {
    if (typeof spec !== "string" || !spec.startsWith(".")) {
      if (typeof spec === "string" && /^(@\/|~\/?|#|\/)/.test(spec)) lost?.(fromFile, spec);
      return null;
    }
    let base = normalize(join(dirname(fromFile), spec)).split(sep).join("/");
    // The bundle is built from this entry. Read the source, not the output.
    if (base === "dist/index.js" && fileSet.has("src/index.ts")) base = "src/index.ts";
    const stem = base.replace(/\.[mc]?jsx?$/, "");
    const candidates = [
      base,
      ...SOURCE_EXTENSIONS.flatMap((e) => [`${stem}.${e}`, `${base}.${e}`, `${base}/index.${e}`]),
    ];
    const found = candidates.find((f) => fileSet.has(f));
    if (!found) {
      lost?.(fromFile, spec);
      return null;
    }
    return isCode(found) ? found : null;
  }

  /** Names used in a node, ignoring member property names and type positions. */
  function uses(node, name, member, dynamic) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) uses(item, name, member, dynamic);
      return;
    }
    const next = (...nodes) => {
      for (const item of nodes) uses(item, name, member, dynamic);
    };
    if (node.type === "Identifier") {
      name(node.name);
      return;
    }
    if (node.type === "ImportDeclaration" || (node.type === "ExportNamedDeclaration" && node.source)) return;
    if (node.type === "ImportExpression") {
      if (node.source?.type === "Literal" && typeof node.source.value === "string") dynamic(node.source.value);
      else dynamic(null);
      next(node.source);
      return;
    }
    if (node.type === "MemberExpression") {
      if (node.object.type === "Identifier" && !node.computed) {
        member(node.object.name, node.property.name ?? node.property.value);
        return;
      }
      next(node.object, ...(node.computed ? [node.property] : []));
      return;
    }
    if (["Property", "MethodDefinition", "PropertyDefinition"].includes(node.type)) {
      next(...(node.computed ? [node.key] : []), node.value, node.decorators);
      return;
    }
    if (node.type?.startsWith("TS")) {
      next(node.expression);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "range", "typeAnnotation", "returnType", "typeParameters", "typeArguments"].includes(key)) continue;
      next(value);
    }
  }

  /** Follow declarations reachable from entry files through imports. */
  function reach(entries, lost = () => {}, { skip = new Set(), exportLists = true } = {}) {
    const seen = new Set();
    const scannedModules = new Set();
    const scanImports = (m) => {
      if (scannedModules.has(m.file)) return;
      scannedModules.add(m.file);
      for (const stmt of m.program.body) {
        if (stmt.type === "ImportDeclaration" || stmt.type === "ExportAllDeclaration"
          || (stmt.type === "ExportNamedDeclaration" && stmt.source)) {
          const spec = stmt.source?.value;
          if (typeof spec !== "string") continue;
          const f = target(m.file, spec, lost);
          // Side-effect imports execute the module top level; named imports are
          // followed through their actual uses below.
          if (f && !skip.has(f) && stmt.type === "ImportDeclaration"
            && (!stmt.specifiers || stmt.specifiers.length === 0)) {
            enter(f, "*");
          }
        }
      }
    };
    const enter = (file, name) => {
      const key = `${file} ${name}`;
      if (seen.has(key)) return;
      const m = moduleOf(file);
      scanImports(m);
      const e = m.exports.get(name);
      if (name === "*") {
        seen.add(key);
        for (const n of m.exports.keys()) enter(file, n);
        for (const s of m.stars) {
          const f = target(file, s, lost);
          if (f && !skip.has(f)) enter(f, "*");
        }
      } else if (e?.from) {
        seen.add(key);
        const f = target(file, e.from, lost);
        if (f && !skip.has(f)) enter(f, e.name);
      } else if (e) {
        visit(m, e.local);
      } else {
        seen.add(key);
        for (const s of m.stars) {
          const f = target(file, s, lost);
          if (f && !skip.has(f)) enter(f, name);
        }
      }
    };
    const visit = (m, name) => {
      scanImports(m);
      const i = m.imports.get(name);
      if (i) {
        const f = target(m.file, i.from, lost);
        if (f && !skip.has(f)) enter(f, i.name);
        return;
      }
      const key = `${m.file} ${name}`;
      const node = m.local.get(name);
      if (node && !seen.has(key)) {
        seen.add(key);
        scan(m, node);
      }
    };
    const scan = (m, node) => {
      uses(node, (n) => visit(m, n), (o, p) => {
        const i = m.imports.get(o);
        if (i?.name !== "*") {
          visit(m, o);
          return;
        }
        const f = target(m.file, i.from, lost);
        if (f && !skip.has(f)) enter(f, p);
      }, (from) => {
        if (typeof from === "string") {
          const f = target(m.file, from, lost);
          if (f && !skip.has(f)) enter(f, "*");
        } else {
          lost(m.file, "import(…)");
        }
      });
    };
    for (const file of entries) {
      if (!fileSet.has(file)) continue;
      const m = moduleOf(file);
      // `export { name }` offers a function to another program; it is not a use here.
      scan(m, exportLists ? m.program.body : m.program.body.filter((stmt) =>
        !(stmt.type === "ExportNamedDeclaration" && !stmt.declaration)));
    }
    return seen;
  }

  return { root, files, fileSet, parse, moduleOf, target, uses, reach };
}

export function lineOf(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

export function existsIn(root, file) {
  try { return statSync(join(root, file)).isFile(); } catch { return false; }
}
