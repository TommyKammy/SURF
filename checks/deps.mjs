// Check that package manifests agree with committed lockfiles offline and that CI uses npm ci.
// Usage: node checks/deps.mjs [repository-root]
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { finish, listFiles, listTrackedFiles, loadConfig } from "./lib.mjs";

const root = resolve(process.argv[2] ?? ".");
const config = await loadConfig(root);
const { lockfiles = [] } = config.dependencies ?? {};
const problems = [];
const report = (id, file, message) => problems.push(`${id} ${file}: ${message}`);

if (!lockfiles.length) report("設定", "checks/config.mjs", "依存の lockfile の一覧がない");
if (problems.length) { finish("deps", problems, ""); process.exit(1); }

const files = listFiles(root);
const tracked = new Set(listTrackedFiles(root));
const workflows = files.filter((file) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file));
if (!workflows.length) report("設定", ".github/workflows", "調べる CI のワークフローが1件もない");

const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function sameMap(a, b) {
  const aEntries = Object.entries(a ?? {}).sort(([x], [y]) => x.localeCompare(y));
  const bEntries = Object.entries(b ?? {}).sort(([x], [y]) => x.localeCompare(y));
  return JSON.stringify(aEntries) === JSON.stringify(bEntries);
}

for (const lockfile of lockfiles) {
  const lockPath = join(root, lockfile);
  const packagePath = join(dirname(lockPath), "package.json");
  const packageName = lockfile.includes("/") ? join(dirname(lockfile), "package.json").replace(/\\/g, "/") : "package.json";
  if (!existsSync(lockPath) || !tracked.has(lockfile)) {
    report("C-11a", lockfile, "lockfile がない、または Git に追跡されていない");
    continue;
  }
  if (!existsSync(packagePath)) {
    report("C-11a", packageName, "lockfile に対応する package.json がない");
    continue;
  }
  let pkg, lock;
  try { pkg = JSON.parse(readFileSync(packagePath, "utf8")); }
  catch { report("C-11a", packageName, "package.json として読めない"); continue; }
  try { lock = JSON.parse(readFileSync(lockPath, "utf8")); }
  catch { report("C-11a", lockfile, "lockfile として読めない"); continue; }
  const rootEntry = lock.packages?.[""];
  if (!rootEntry || typeof rootEntry !== "object") {
    report("C-11a", lockfile, "lockfile にルートの依存指定がない");
    continue;
  }
  for (const section of sections) {
    if (!sameMap(pkg[section], rootEntry[section])) {
      report("C-11a", packageName, `${section} の指定が ${lockfile} と食い違う`);
    }
    for (const [name, spec] of Object.entries(pkg[section] ?? {})) {
      const entry = lock.packages?.[`node_modules/${name}`];
      if (!entry) {
        report("C-11a", lockfile, `「${name}」の項目がない`);
        continue;
      }
      if (typeof spec !== "string") continue;
      if (spec.startsWith("file:")) {
        if (entry.resolved !== spec) report("C-11a", lockfile, `「${name}」の参照先が package.json と食い違う`);
      } else if (exactVersion.test(spec)) {
        if (entry.version !== spec) report("C-11a", lockfile, `「${name}」の版が package.json と食い違う`);
      }
    }
  }
}

for (const file of workflows) {
  const text = readFileSync(join(root, file), "utf8");
  for (const [index, line] of text.split("\n").entries()) {
    if (/\bnpm\s+install\b/.test(line)) report("C-11a", `${file}:${index + 1}`, "CI で npm install を使っている。npm ci だけを使う");
  }
}

finish("deps", problems, `lockfile${lockfiles.length}件、CI のワークフロー${workflows.length}件。C-11a`);
