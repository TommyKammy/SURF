// Run the checks against temporary copies with one violation at a time.
// Usage: node checks/samples.mjs [static|deps|secrets] [case-name-filter]
import { execFile, execFileSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFiles, listFiles, withTemp } from "./lib.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const files = listFiles(repoRoot);
const S = "static", D = "deps", X = "secrets";
const filesFor = {
  [S]: files.filter((file) => /^(src|local|public|checks)\//.test(file)
    || file === "package.json" || file === "local/policy-ocr/package.json"),
  [D]: files.filter((file) => file === "package.json" || file === "package-lock.json"
    || file.startsWith("local/policy-ocr/package") || file.startsWith(".github/workflows/")
    || file === "checks/config.mjs"),
  [X]: files,
};

const git = (dir, ...args) => execFileSync("git", [
  "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid",
  "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
], { stdio: "ignore" });
const commit = (dir) => { git(dir, "add", "-A"); git(dir, "commit", "-qm", "sample"); };
const append = (file, text) => (dir) => {
  const target = join(dir, file);
  mkdirSync(dirname(target), { recursive: true });
  const before = existsSync(target) ? readFileSync(target, "utf8") : "";
  appendFileSync(target, `${before ? "\n" : ""}${text}\n`);
};
const write = (file, text) => (dir) => {
  const target = join(dir, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
};
const edit = (file, from, to) => (dir) => {
  const target = join(dir, file);
  const before = readFileSync(target, "utf8");
  const after = before.replace(from, to);
  if (before === after) throw new Error(`sample edit target not found: ${file} ${from}`);
  writeFileSync(target, after);
};
const editJson = (file, change) => (dir) => {
  const target = join(dir, file);
  const value = JSON.parse(readFileSync(target, "utf8"));
  change(value);
  writeFileSync(target, JSON.stringify(value, null, 2) + "\n");
};
const remove = (file) => (dir) => rmSync(join(dir, file), { recursive: true, force: true });

// Build values that would otherwise be caught when scanning this file itself.
const importText = (spec) => ["imp", "ort ", JSON.stringify(spec), ";\n"].join("");
const dbUrl = ["post", "gres://db.example.com/other"].join("");
const remoteFlag = ["--rem", "ote"].join("");
const remoteTrue = ["rem", "ote: true"].join("");
const remoteProxy = ["remote", "ProxyConnectionString"].join("");
const remoteBinds = ["remote", "Bindings"].join("");
const mixedMode = ["mixedMode", "ConnectionString"].join("");
const shaped = `AWS_ACCESS_KEY_ID=${["AKIA", "Z7QK3M5XW2RT9LBC"].join("")}\nAWS_SECRET_ACCESS_KEY=${["q8Rv2LxN5tYw", "Kp3ZsD7uHc9BfJ1mGa4EoT6iQeXy"].join("")}`;
const unshaped = ["n4Vb8QzL", "2xWc7RtY", "5mKd9HsJ", "3pFg6TaU"].join("");
const allowedPlaceholder = ["SECRET-VALUE-MUST", "-NOT-APPEAR-0123456789"].join("");
const secretInFile = (prefix = "") => `${prefix}CLIENT_SECRET=${unshaped}`;

const cases = [
  // ── static ──
  [S, null, "違反なし", () => {}],
  [S, null, "HTTP メソッドの DELETE は更新のSQLではない", append("src/index.ts", "export const sampleMethod = (method: string) => method === 'DELETE';")],
  [S, "C-01b", "DB の部品を読み込む", append("src/http.ts", 'import "mongodb";')],
  [S, "C-01b", "root の package.json に DB の部品がある", editJson("package.json", (pkg) => { pkg.dependencies.pg = "8.0.0"; })],
  [S, "C-01b", "policy-ocr の package.json に DB の部品がある", editJson("local/policy-ocr/package.json", (pkg) => { pkg.devDependencies.sqlite3 = "5.1.7"; })],
  [S, "C-01b", "許可していない場所で node:sqlite を使う", append("src/environment.ts", 'import "node:sqlite";')],
  [S, "C-01b", "コードに DB の接続先を書く", append("src/http.ts", `export const sampleUrl = "${dbUrl}";`)],
  [S, "C-01b", "checks のコードに DB の接続先を書く", write("checks/sample-url.mjs", `export const sampleUrl = "${dbUrl}";\n`)],
  [S, "C-01b", "手元からクラウドの DB を変えるコマンドを書く", write("local/sample-remote.mjs", `export const sample = "wrangler d1 migrations apply DB ${remoteFlag}";\n`)],
  [S, "C-01b", "リモート接続の指定を書く", write("src/sample-remote.ts", `export const sample = { ${remoteTrue} };\n`)],
  [S, "C-01b", "Miniflare のリモート接続先オプションを書く", write("local/sample-remote-option.mjs", `export const sample = { ${remoteProxy}: "http://127.0.0.1:1" };\n`)],
  [S, "C-01b", "Miniflare のリモートバインディングを書く", write("local/sample-remote-option.mjs", `export const sample = { ${remoteBinds}: true };\n`)],
  [S, "C-01b", "Miniflare の旧リモート接続オプションを書く", write("local/sample-remote-option.mjs", `export const sample = { ${mixedMode}: "http://127.0.0.1:1" };\n`)],
  [S, "C-01b", "wrangler の設定ファイルを置く", write("wrangler.toml", 'name = "sample"\n')],
  [S, "C-01b", "一覧にない場所で Miniflare を作る", write("local/sample-miniflare.mjs", 'import { Miniflare } from "miniflare";\nexport const sample = new Miniflare({});\n')],
  [S, "C-01b", "Miniflare の D1 バインディング名を変える", edit("local/runtime.mjs", "d1Databases: { DB: 'surf-local' }", "d1Databases: { BAD: 'surf-local' }")],
  [S, "C-01b", "Miniflare の R2 バインディング名を変える", edit("local/backup-snapshot.mjs", "r2Buckets: { ATTACHMENTS: options.r2Bucket ?? DEFAULT_R2_BUCKET }", "r2Buckets: { BUCKET: options.r2Bucket ?? DEFAULT_R2_BUCKET }")],
  [S, "C-02b", "入口の層で更新のSQLを書く", append("src/http.ts", 'export const sampleSql = (db: any) => db.prepare("UPDATE tickets SET x = 1");')],
  [S, "C-02b", "入口の層で文字列連結の更新SQLを書く", append("src/http.ts", 'export const sampleSqlConcat = (db: any, table: string) => db.prepare("DELETE FROM " + table);')],
  [S, "C-02b", "入口の層でテンプレートの更新SQLを書く", append("src/index.ts", "export const sampleSqlTemplate = (db: any, table: string) => db.prepare(`INSERT INTO ${table} VALUES (1)`);")],
  [S, "C-02b", "入口の層で WITH から始まる更新SQLを書く", append("src/http.ts", 'export const sampleCte = (db: any) => db.prepare("WITH x AS (SELECT 1) DELETE FROM tickets");')],
  [S, "C-02b", "入口の層で .batch() を呼ぶ", append("src/monitoring.ts", "export const sampleBatch = (db: any) => db.batch([]);")],
  [S, "C-02b", "入口の層で .run() を呼ぶ", append("src/http.ts", 'export const sampleRun = (db: any) => db.prepare("SELECT 1").run();')],
  [S, "C-02b", "入口の層で R2 に put する", append("src/index.ts", "export const samplePut = (env: any) => env.ATTACHMENTS.put('x', 'y');")],
  [S, "C-02b", "入口の層で R2 から delete する", append("src/index.ts", "export const sampleDelete = (env: any) => env.ATTACHMENTS.delete('x');")],
  [S, "C-02b", "local-session が users を書く", append("src/local-session.ts", "export const sampleUpdate = (db: any) => db.prepare(\"UPDATE users SET role='admin'\").run();")],
  [S, "C-02b", "scheduled が tickets を書く", append("src/scheduled.ts", "export const sampleDelete = (db: any) => db.prepare('DELETE FROM tickets').run();")],
  [S, "C-02b", "許可しないファイルで env.DB に触れる", append("src/http.ts", "export const sampleDb = (env: any) => env.DB;")],
  [S, "C-02b", "許可しないファイルで env.ATTACHMENTS に触れる", append("src/http.ts", "export const sampleAttachments = (env: any) => env.ATTACHMENTS;")],
  [S, "C-02b", "許可しないファイルで POLICY_EMBEDDINGS に触れる", append("src/http.ts", "export const sampleEmbeddings = (env: any) => env.POLICY_EMBEDDINGS;")],
  [S, "C-02b", "env を実行時の名前で読む", append("src/http.ts", "export const sampleDynamicEnv = (env: any, key: string) => env[key];")],
  [S, "C-02b", "eval を使う", append("src/http.ts", "export const sampleEval = (text: string) => eval(text);")],
  [S, "C-02b", "new Function を使う", append("src/http.ts", 'export const sampleFunction = new Function("return 1");')],
  [S, "C-02b", "実行時に決まる import() を使う", append("src/http.ts", "export const sampleImport = (name: string) => import(name);")],
  [S, "C-02b", "一覧にない業務ファイルが更新のSQLを持つ", write("src/sample-business.ts", 'export const sample = (db: any) => db.prepare("UPDATE tickets SET x = 1");\n')],
  [S, "C-02b", "画面からサーバーのコードを読み込む", write("public/sample-server.js", importText("../src/index.ts"))],
  [S, "C-02b", "画面から local のコードを読み込む", write("public/sample-local.js", importText("../local/runtime.mjs"))],
  [S, "C-02b", "一覧にない local ファイルが DB に触れる", write("local/sample-touch.mjs", 'export const sample = (db: any) => db.prepare("SELECT 1");\n')],
  [S, "C-02b", "読むだけの local ファイルに更新のSQLがある", append("local/assist-shadow-fixture.mjs", 'export const sampleUpdate = (db: any) => db.prepare("UPDATE tickets SET x = 1");')],
  [S, "設定", "設定にあるパスが存在しない", remove("src/input-limits.ts")],
  [S, "設定", "更新しないファイルが業務処理の一覧にある", write("src/surveys.ts", "export const sample = 1;\n")],
  [S, "設定", "許可に理由がない", edit("checks/config.mjs", 'reason: "入口の固定一覧と経路の照合"', 'reason: ""')],
  [S, "設定", "調べる local ファイルが0件", remove("local")],

  // ── deps ──
  [D, null, "違反なし", () => {}],
  [D, "C-11a", "package.json の版が lockfile と違う", editJson("package.json", (pkg) => { pkg.devDependencies.esbuild = "0.0.1"; })],
  [D, "C-11a", "root の lockfile がない", remove("package-lock.json")],
  [D, "C-11a", "policy-ocr の版が lockfile と違う", editJson("local/policy-ocr/package.json", (pkg) => { pkg.devDependencies["pdfjs-dist"] = "0.0.1"; })],
  [D, "C-11a", "lockfile が Git に追跡されていない", (dir) => { execFileSync("git", ["-C", dir, "rm", "--cached", "-q", "package-lock.json"]); }],
  [D, "C-11a", "CI のワークフローで npm install を使う", write(".github/workflows/sample.yml", "jobs:\n  sample:\n    steps:\n      - run: npm install --no-audit\n")],

  // ── secrets ──
  [X, null, "違反なし", commit],
  [X, "C-09a", "形の決まった秘密をファイルに書く", append("sample.env.txt", shaped)],
  [X, "C-09a", "形の決まらない秘密をファイルに書く", append("sample.env.txt", secretInFile())],
  [X, "C-09a", "形の決まった秘密を書いて消し、履歴に残る", (dir) => { append("sample-secret.txt", shaped)(dir); commit(dir); rmSync(join(dir, "sample-secret.txt")); commit(dir); }],
  [X, "C-09a", "形の決まらない秘密を書いて消し、履歴に残る", (dir) => { append("sample-secret.txt", secretInFile())(dir); commit(dir); rmSync(join(dir, "sample-secret.txt")); commit(dir); }],
  [X, "C-09a", "画面に配るファイルに秘密を書く", write("public/sample-secret.js", `export const sample = ${JSON.stringify(shaped)};\n`)],
  [X, "C-09a", "dist/index.js に秘密を書く", write("dist/index.js", `const sample = ${JSON.stringify(shaped)};\n`)],
  [X, "C-09a", "1行に並んだ項目の後ろの秘密を見つける", append("sample.json", `{"password":"x","clientSecret":"${unshaped}"}`)],
  [X, null, "秘密に似た名前の部品名は通す", (dir) => { append("sample.json", '{"secretlint":"^11.2.5","tailwindcss":"^4.3.5"}')(dir); commit(dir); }],
  [X, "C-09a", "Git の履歴が途中からしかない", (dir) => {
    commit(dir); append("sample.txt", "x")(dir); commit(dir);
    writeFileSync(join(dir, ".git", "shallow"), execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }));
  }],
  [X, null, "公開されない手元だけの参照は調べない", (dir) => {
    commit(dir); append("sample.txt", secretInFile())(dir); commit(dir);
    git(dir, "update-ref", "refs/local-tool/1", "HEAD"); git(dir, "reset", "-q", "--hard", "HEAD~1");
  }],
  [X, "C-09a", "許可した値と同じ行にある新しい秘密は見つける", append("sample-line.txt", `token=${allowedPlaceholder} clientSecret=${unshaped}`)],
  [X, "C-09a", "secretlint が動かない", (dir) => {
    const bin = join(dir, "node_modules", "secretlint", "bin", "secretlint.js");
    mkdirSync(dirname(bin), { recursive: true });
    writeFileSync(bin, "process.exit(2);\n");
  }],
  [X, "C-09a", "調べるファイルが0件", (dir) => {
    for (const file of files) rmSync(join(dir, file), { force: true });
  }],
];

const checkFilter = process.argv[2];
const nameFilter = process.argv[3];
const queue = cases.filter(([check, , name]) => (!checkFilter || check === checkFilter) && (!nameFilter || name.includes(nameFilter)));
const total = queue.length;
let failed = 0;
let next = 0;
let completed = 0;
const workers = Math.max(1, Math.min(3, availableParallelism() - 1));

await withTemp(async (base) => {
  const worker = async () => {
    for (;;) {
      const index = next++;
      if (index >= total) return;
      const [check, id, name, mutate] = queue[index];
      const dir = join(base, String(index + 1));
      mkdirSync(dir);
      try {
        copyFiles(repoRoot, filesFor[check] ?? files, dir);
        execFileSync("git", ["-C", dir, "init", "-q"]);
        if (check === D) git(dir, "add", "-A");
        mutate(dir);
        const result = await new Promise((done) => {
          execFile(process.execPath, [`checks/${check}.mjs`, dir], {
            cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 26, env: process.env,
          }, (error, stdout, stderr) => done({ status: error ? error.code ?? 1 : 0, stdout, stderr }));
        });
        const ok = id === null
          ? result.status === 0
          : result.status === 1 && result.stderr.split("\n").some((line) => line.startsWith(`${id} `));
        completed += 1;
        if (!ok) {
          failed += 1;
          console.error(`NG ${check} ${id ?? "-"}「${name}」 終了コード${result.status}\n${`${result.stdout}${result.stderr}`.slice(0, 800)}`);
        }
      } catch (error) {
        failed += 1;
        console.error(`NG ${check} ${id ?? "-"}「${name}」 実行できなかった\n${String(error?.message ?? error).slice(0, 500)}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(workers, total)) }, worker));
});

if (!total || !existsSync(join(repoRoot, "checks"))) failed++;
if (failed) process.exitCode = 1;
else console.log(`samples: OK（見本${total}件。違反の見本は、すべて検査が止めた）`);
