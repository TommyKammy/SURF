// Run the checks against temporary copies with one violation at a time.
// Usage: node checks/samples.mjs [static|deps|secrets] [case-name-filter]
import { execFile, execFileSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFiles, listFiles, withTemp } from "./lib.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const files = listFiles(repoRoot);
const S = "static", D = "deps", X = "secrets";
const secretSampleFiles = new Set([
  ".gitignore",
  "checks/config.mjs",
  "src/case-viewers.ts", "src/scheduled.ts", "src/external-auth.ts", "src/monitoring.ts", "src/index.ts",
  "local/monitor-key.mjs", "local/monitor.mjs", "local/case-client.mjs", "local/scheduler-key.mjs", "local/case-mcp.mjs",
]);
const filesFor = {
  [S]: files.filter((file) => /^(src|local|public|checks)\//.test(file)
    || file === "package.json" || file === "local/policy-ocr/package.json"
    || file === "test/summary-transfer.test.mjs"
    || file === "test/attachments.test.mjs" || file === "test/cookies.test.mjs"
    || file === "test/environment.test.mjs" || file === "test/external-contract.test.mjs"
    || file === "test/restore-access.test.mjs" || file === "test/sla-cursor-isolation.test.mjs"
    || file === "test/sla-queue-coverage.test.mjs" || file === "test/ticket-sla.test.mjs"),
  [D]: files.filter((file) => file === "package.json" || file === "package-lock.json"
    || file.startsWith("local/policy-ocr/package") || file.startsWith(".github/workflows/")
    || file === "checks/config.mjs"),
  [X]: files.filter((file) => secretSampleFiles.has(file)),
};

const git = (dir, ...args) => execFileSync("git", [
  "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid",
  "-c", "commit.gpgsign=false", "-c", "tag.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args,
], { stdio: "ignore" });
const commit = (dir) => { git(dir, "add", "-A"); git(dir, "commit", "-qm", "sample"); };
const commitPaths = (message, ...paths) => (dir) => {
  git(dir, "add", "-A", "-f", "--", ...paths);
  git(dir, "commit", "-qm", message);
};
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
const track = (file, text) => (dir) => {
  write(file, text)(dir);
  execFileSync("git", ["-C", dir, "add", "-f", "--", file], { stdio: "ignore" });
};
const editJson = (file, change) => (dir) => {
  const target = join(dir, file);
  const value = JSON.parse(readFileSync(target, "utf8"));
  change(value);
  writeFileSync(target, JSON.stringify(value, null, 2) + "\n");
};
const remove = (file) => (dir) => rmSync(join(dir, file), { recursive: true, force: true });
const fakeSecretlint = (body) => (dir) => {
  const bin = join(dir, "node_modules", "secretlint", "bin", "secretlint.js");
  mkdirSync(dirname(bin), { recursive: true });
  writeFileSync(bin, body);
};
const fakeSecretlintFiles = (tail) => fakeSecretlint(`
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
const glob = process.argv[process.argv.length - 1];
const dir = dirname(glob);
const files = readdirSync(dir);
const results = files.map((name) => ({ filePath: join(dir, name), sourceContentType: 'text', messages: [] }));
${tail}
`);

// Build values at runtime so this file and the check outputs never contain them literally.
const importText = (spec) => ["imp", "ort ", JSON.stringify(spec), ";\n"].join("");
const dbUrl = ["post", "gres://", "marker-db-host.example.test/other"].join("");
const remoteFlag = ["--rem", "ote"].join("");
const remoteTrue = ["rem", "ote: true"].join("");
const remoteProxy = ["remote", "ProxyConnectionString"].join("");
const remoteBinds = ["remote", "Bindings"].join("");
const mixedMode = ["mixedMode", "ConnectionString"].join("");
const unshaped = ["n4Vb8QzL", "2xWc7RtY", "5mKd9HsJ", "3pFg6TaU"].join("");
const allowedPlaceholder = ["SECRET-VALUE-MUST", "-NOT-APPEAR-0123456789"].join("");
const secretInFile = (prefix = "") => `${prefix}CLIENT_SECRET=${unshaped}`;
const signingInFile = () => `SURF_ATTACHMENT_SIGNING_KEY=${unshaped}`;
const prefixValue = [
  "surf_job_v1_", "9f3a7c2e", "5b81d4f6", "a0c6e284",
  "7d1b3f59", "e6a2c480", "1f7b9d3e", "5c2a8460", "b7d1f9e3",
].join("");
const slackSuffix = ["YHF2", "sACE", "k5yy", "AiWR", "3rIR", "pff0"].join("");
const slackToken = ["xoxb-", "123456789012", "-", "987654321098", "-", slackSuffix].join("");
const pemBody = "MIjy1jlp9+Xdb69ne+3VjuYYd2usczkwA/8di2SJDjqQQV61PrLNaU7MWJpuDatfc7aeSGxYmgALMPGPaN/LczxtLwognmyurhRRCCkWuZgMXe8ZlHo54tFjSJ";
const pemText = ["-----BEGIN PRIVATE KEY-----", pemBody, "-----END PRIVATE KEY-----"].join("\n");
const sharedMarkers = [dbUrl, unshaped, prefixValue, slackToken, pemBody];

const cases = [
  // ── static: benign and existing rules ──
  [S, null, null, "違反なし", () => {}],
  [S, null, null, "HTTP メソッドの DELETE は更新のSQLではない", append("src/index.ts", "export const sampleMethod = (method: string) => method === 'DELETE';")],
  [S, "C-01b.driver", "src/http.ts", "DB の部品を読み込む", append("src/http.ts", 'import "mongodb";'), { markers: ["mongodb"] }],
  [S, "C-01b.driver-dependency", "package.json", "root の package.json に DB の部品がある", editJson("package.json", (pkg) => { pkg.dependencies.pg = "8.0.0"; })],
  [S, "C-01b.driver-dependency", "local/policy-ocr/package.json", "policy-ocr の package.json に DB の部品がある", editJson("local/policy-ocr/package.json", (pkg) => { pkg.devDependencies.sqlite3 = "5.1.7"; })],
  [S, "C-01b.driver", "src/environment.ts", "許可していない場所で node:sqlite を使う", append("src/environment.ts", 'import "node:sqlite";')],
  [S, "C-01b.url", "src/http.ts", "コードに DB の接続先を書く", append("src/http.ts", `export const sampleUrl = "${dbUrl}";`), { markers: [dbUrl] }],
  [S, "C-01b.url", "checks/sample-url.mjs", "checks のコードに DB の接続先を書く", write("checks/sample-url.mjs", `export const sampleUrl = "${dbUrl}";\n`), { markers: [dbUrl] }],
  [S, "C-01b.remote", "local/sample-remote.mjs", "手元からクラウドの DB を変えるコマンドを書く", write("local/sample-remote.mjs", `export const sample = "wrangler d1 migrations apply DB ${remoteFlag}";\n`), { markers: ["wrangler d1 migrations apply DB"] }],
  [S, "C-01b.remote", "src/sample-remote.ts", "リモート接続の指定を書く", write("src/sample-remote.ts", `export const sample = { ${remoteTrue} };\n`), { markers: [remoteTrue] }],
  [S, "C-01b.remote", "local/sample-remote-option.mjs", "Miniflare のリモート接続先オプションを書く", write("local/sample-remote-option.mjs", `export const sample = { ${remoteProxy}: "http://127.0.0.1:1" };\n`), { markers: [remoteProxy] }],
  [S, "C-01b.remote", "local/sample-remote-option.mjs", "Miniflare のリモートバインディングを書く", write("local/sample-remote-option.mjs", `export const sample = { ${remoteBinds}: true };\n`), { markers: [remoteBinds] }],
  [S, "C-01b.remote", "local/sample-remote-option.mjs", "Miniflare の旧リモート接続オプションを書く", write("local/sample-remote-option.mjs", `export const sample = { ${mixedMode}: "http://127.0.0.1:1" };\n`), { markers: [mixedMode] }],
  [S, "C-01b.wrangler", "wrangler.toml", "wrangler の設定ファイルを置く", write("wrangler.toml", 'name = "sample"\n')],
  [S, "C-01b.miniflare", "local/sample-miniflare.mjs", "一覧にない場所で Miniflare を作る", write("local/sample-miniflare.mjs", 'import { Miniflare } from "miniflare";\nexport const sample = new Miniflare({});\n'), { markers: ["new Miniflare({})"] }],
  [S, "C-01b.miniflare-binding", "local/runtime.mjs", "Miniflare の D1 バインディング名を変える", edit("local/runtime.mjs", "d1Databases: { DB: 'surf-local' }", "d1Databases: { BAD: 'surf-local' }"), { markers: ["BAD: 'surf-local'"] }],
  [S, "C-01b.miniflare-binding", "local/backup-snapshot.mjs", "Miniflare の R2 バインディング名を変える", edit("local/backup-snapshot.mjs", "r2Buckets: { ATTACHMENTS: options.r2Bucket ?? DEFAULT_R2_BUCKET }", "r2Buckets: { BUCKET: options.r2Bucket ?? DEFAULT_R2_BUCKET }"), { markers: ["BUCKET: options.r2Bucket"] }],
  [S, "C-01b.miniflare-binding", "local/runtime.mjs", "Miniflare の条件式の両側を調べる", append("local/runtime.mjs", "const sampleConditionalFlag = false;\nexport const sampleConditionalMiniflare = () => new Miniflare(sampleConditionalFlag ? { d1Databases: { BAD: 'x' } } : { d1Databases: { DB: 'ok' } });"), { markers: ["BAD: 'x'"] }],
  [S, "C-01b.miniflare-binding", "local/runtime.mjs", "許可していない条件付きの展開を調べる", append("local/runtime.mjs", "const sampleLogicalFlag = false;\nexport const sampleLogicalMiniflare = () => new Miniflare({ ...(sampleLogicalFlag && { d1Databases: { BAD: 'x' } }), r2Buckets: { ATTACHMENTS: 'ok' } });"), { markers: ["BAD: 'x'"] }],
  [S, null, null, "Miniflare の展開による上書きは前の条件を消す", append("local/runtime.mjs", "const sampleOverrideFlag = false;\nexport const sampleOverrideMiniflare = () => new Miniflare({ ...(sampleOverrideFlag ? { d1Databases: { BAD: 'x' } } : {}), d1Databases: { DB: 'ok' }, r2Buckets: { ATTACHMENTS: 'ok' } });")],
  [S, null, null, "入口の層で Set の delete は R2 の更新ではない", append("src/index.ts", "export const sampleSetCollection = (filename: string) => { const files = new Set<string>(); files.delete(filename); };")],
  [S, null, null, "一覧にない local ファイルで Map の delete は R2 に触れない", write("local/sample-map-collection.mjs", "export const sample = (key) => { const store = new Map(); return store.delete(key); };\n")],
  [S, "C-02b.entry-r2", "src/index.ts", "名前が files でも R2 の delete なら止める", append("src/index.ts", "export const sampleNamedR2 = async (mf: any) => { const files = await mf.getR2Bucket('ATTACHMENTS'); return files.delete('x'); };"), { markers: ["files.delete('x')"] }],
  [S, "C-02b.entry-sql", "src/http.ts", "入口の層で更新のSQLを書く", append("src/http.ts", 'export const sampleSql = (db: any) => db.prepare("UPDATE tickets SET x = 1");'), { markers: ["UPDATE tickets SET x = 1"] }],
  [S, "C-02b.entry-sql", "src/http.ts", "入口の層で文字列連結の更新SQLを書く", append("src/http.ts", 'export const sampleSqlConcat = (db: any, table: string) => db.prepare("DELETE FROM " + table);'), { markers: ['"DELETE FROM " + table'] }],
  [S, "C-02b.entry-sql", "src/index.ts", "入口の層でテンプレートの更新SQLを書く", append("src/index.ts", "export const sampleSqlTemplate = (db: any, table: string) => db.prepare(`INSERT INTO ${table} VALUES (1)`);"), { markers: ["INSERT INTO ${table} VALUES (1)"] }],
  [S, "C-02b.entry-sql", "src/http.ts", "入口の層で WITH から始まる更新SQLを書く", append("src/http.ts", 'export const sampleCte = (db: any) => db.prepare("WITH x AS (SELECT 1) DELETE FROM tickets");'), { markers: ["WITH x AS (SELECT 1) DELETE FROM tickets"] }],
  [S, "C-02b.entry-call", "src/monitoring.ts", "入口の層で .batch() を呼ぶ", append("src/monitoring.ts", "export const sampleBatch = (db: any) => db.batch([]);"), { markers: ["db.batch([])"] }],
  [S, "C-02b.entry-call", "src/http.ts", "入口の層で .run() を呼ぶ", append("src/http.ts", 'export const sampleRun = (db: any) => db.prepare("SELECT 1").run();'), { markers: [".run()"] }],
  [S, "C-02b.entry-r2", "src/index.ts", "入口の層で R2 に put する", append("src/index.ts", "export const samplePut = (env: any) => env.ATTACHMENTS.put('x', 'y');"), { markers: ["env.ATTACHMENTS.put('x', 'y')"] }],
  [S, "C-02b.entry-r2", "src/index.ts", "入口の層で R2 から delete する", append("src/index.ts", "export const sampleDelete = (env: any) => env.ATTACHMENTS.delete('x');"), { markers: ["env.ATTACHMENTS.delete('x')"] }],
  [S, "C-02b.limited-table", "src/local-session.ts", "local-session が users を書く", append("src/local-session.ts", "export const sampleUpdate = (db: any) => db.prepare(\"UPDATE users SET role='admin'\").run();"), { markers: ["UPDATE users SET role='admin'"] }],
  [S, "C-02b.limited-table", "src/scheduled.ts", "scheduled が tickets を書く", append("src/scheduled.ts", "export const sampleDelete = (db: any) => db.prepare('DELETE FROM tickets').run();"), { markers: ["DELETE FROM tickets"] }],
  [S, "C-02b.env-binding", "src/http.ts", "許可しないファイルで env.DB に触れる", append("src/http.ts", "export const sampleDb = (env: any) => env.DB;"), { markers: ["env.DB"] }],
  [S, "C-02b.env-binding", "src/http.ts", "許可しないファイルで env.ATTACHMENTS に触れる", append("src/http.ts", "export const sampleAttachments = (env: any) => env.ATTACHMENTS;"), { markers: ["env.ATTACHMENTS"] }],
  [S, "C-02b.env-binding", "src/http.ts", "許可しないファイルで POLICY_EMBEDDINGS に触れる", append("src/http.ts", "export const sampleEmbeddings = (env: any) => env.POLICY_EMBEDDINGS;"), { markers: ["env.POLICY_EMBEDDINGS"] }],
  [S, "C-02b.env-dynamic", "src/http.ts", "env を実行時の名前で読む", append("src/http.ts", "export const sampleDynamicEnv = (env: any, key: string) => env[key];"), { markers: ["env[key]"] }],
  [S, "C-02b.dynamic-code", "src/http.ts", "eval を使う", append("src/http.ts", "export const sampleEval = (text: string) => eval(text);"), { markers: ["eval(text)"] }],
  [S, "C-02b.dynamic-code", "src/http.ts", "new Function を使う", append("src/http.ts", 'export const sampleFunction = new Function("return 1");'), { markers: ['new Function("return 1")'] }],
  [S, "C-02b.dynamic-code", "src/http.ts", "実行時に決まる import() を使う", append("src/http.ts", "export const sampleImport = (name: string) => import(name);"), { markers: ["import(name)"] }],
  [S, "C-02b.business-unlisted", "src/sample-business.ts", "一覧にない業務ファイルが更新のSQLを持つ", write("src/sample-business.ts", 'export const sample = (db: any) => db.prepare("UPDATE tickets SET x = 1");\n'), { markers: ["UPDATE tickets SET x = 1"] }],
  [S, "C-02b.public-import", "public/sample-server.js", "画面からサーバーのコードを読み込む", write("public/sample-server.js", importText("../src/index.ts")), { markers: ['"../src/index.ts"'] }],
  [S, "C-02b.public-import", "public/sample-local.js", "画面から local のコードを読み込む", write("public/sample-local.js", importText("../local/runtime.mjs")), { markers: ['"../local/runtime.mjs"'] }],
  [S, "C-02b.local-unlisted", "local/sample-touch.mjs", "一覧にない local ファイルが DB に触れる", write("local/sample-touch.mjs", 'export const sample = (db) => db.prepare("SELECT 1");\n'), { markers: ['db.prepare("SELECT 1")'] }],
  [S, "C-02b.local-read-sql", "local/assist-shadow-fixture.mjs", "読むだけの local ファイルに更新のSQLがある", append("local/assist-shadow-fixture.mjs", 'export const sampleUpdate = (db) => db.prepare("UPDATE tickets SET x = 1");'), { markers: ["UPDATE tickets SET x = 1"] }],
  [S, "C-00.config.path", "checks/config.mjs", "設定にあるパスが存在しない", remove("src/input-limits.ts")],
  [S, "C-02b.business-stale", "src/surveys.ts", "更新しないファイルが業務処理の一覧にある", write("src/surveys.ts", "export const sample = 1;\n")],
  [S, "C-00.config.reason", "checks/config.mjs", "許可に理由がない", edit("checks/config.mjs", 'reason: "入口の固定一覧と経路の照合"', 'reason: ""')],
  [S, "C-00.config.dependency", "checks/config.mjs", "依存の分類に理由がない", edit("checks/config.mjs", 'reason: "ドラフト編集とワークフローのルール検証に使う公開版の部品で、DB に接続しない"', 'reason: ""')],
  [S, "C-00.config.local-empty", "checks/config.mjs", "調べる local ファイルが0件", remove("local")],
  [S, "C-00.config.source-empty", "checks/config.mjs", "調べるソースが0件", remove("src")],
  [S, "C-00.config.value", "checks/config.mjs", "環境バインディングの許可が空", edit("checks/config.mjs", 'bindings: ["DB"], reason: "稼働確認と監視状態の照会で DB を読む"', 'bindings: [], reason: "稼働確認と監視状態の照会で DB を読む"')],
  [S, "C-00.config.secret", "checks/config.mjs", "秘密の許可に sha256 がない", edit("checks/config.mjs", 'sha256: "e914985a36f68810e1d9d70fd6a4a674b1232a98ee995dc5ca475d41180939e6"', 'sha256: "bad"')],
  [S, "C-00.config.prefix", "checks/config.mjs", "鍵の接頭辞の形式が正しくない", edit("checks/config.mjs", 'prefix: "surf_job_v1_"', 'prefix: "bad"')],
  [S, "C-00.config.url", "checks/config.mjs", "手元のDB URLの許可に理由がない", edit("checks/config.mjs", "localUrls: []", 'localUrls: [{ reason: "" }]')],
  [S, "C-00.parse", "src/http.ts", "構文エラーを解析できないと失敗する", append("src/http.ts", "export const sampleBroken = (")],
  [S, "C-01b.dependency-format", "package.json", "package.json として読めない", write("package.json", "{\n")],
  [S, "C-00.config.miniflare-empty", "checks/config.mjs", "Miniflare を作る場所が0件", (dir) => {
    for (const file of [
      "local/runtime.mjs", "local/backup-snapshot.mjs",
      "test/attachments.test.mjs", "test/cookies.test.mjs", "test/environment.test.mjs",
      "test/external-contract.test.mjs", "test/restore-access.test.mjs",
      "test/sla-cursor-isolation.test.mjs", "test/sla-queue-coverage.test.mjs", "test/ticket-sla.test.mjs",
    ]) write(file, "export {};\n")(dir);
  }],

  // ── static: Miniflare resolution and binding getters ──
  [S, "C-01b.miniflare-options", "local/runtime.mjs", "Miniflare の設定を静的に決められない", edit("local/runtime.mjs", "const mf = new Miniflare({ ...convertV4MiniflareOptions({", "const mf = new Miniflare({ ...buildOptions({"), { markers: ["new Miniflare({ ...buildOptions({"] }],
  [S, null, null, "同じファイルの定数から Miniflare の設定をたどる", append("local/runtime.mjs", "const sampleMiniflareOptions = convertV4MiniflareOptions({ ...(true ? { d1Databases: { DB: 'sample' } } : {}), r2Buckets: { ATTACHMENTS: 'sample' } });\nexport const sampleMiniflare = () => new Miniflare(sampleMiniflareOptions);")],
  [S, "C-01b.miniflare-options", "local/runtime.mjs", "決まらない設定に ?? で既定値を与えても通さない", append("local/runtime.mjs", "export const sampleDefaultOptions = (options) => new Miniflare(options ?? { d1Databases: { DB: 'surf-local' }, r2Buckets: { ATTACHMENTS: 'surf-local' } });"), { markers: ["options ??"] }],
  [S, "C-01b.miniflare-options", "local/runtime.mjs", "決まらない設定に || で既定値を与えても通さない", append("local/runtime.mjs", "export const sampleDefaultOptionsOr = (options) => new Miniflare(options || { d1Databases: { DB: 'surf-local' }, r2Buckets: { ATTACHMENTS: 'surf-local' } });"), { markers: ["options ||"] }],
  [S, "C-01b.miniflare-options", "local/runtime.mjs", "条件付きの展開の右側が決まらない設定は通さない", append("local/runtime.mjs", "export const sampleConditionalRight = (flag, options) => new Miniflare(flag && options);"), { markers: ["flag && options"] }],
  [S, null, null, "許可された条件付きの展開は通す", append("local/runtime.mjs", "const sampleAllowedFlag = false;\nexport const sampleAllowedConditional = () => new Miniflare({ ...(sampleAllowedFlag && { d1Databases: { DB: 'surf-local' }, r2Buckets: { ATTACHMENTS: 'surf-local' } }) });")],
  [S, "C-01b.miniflare-options", "local/runtime.mjs", "別の関数の同名定数を使わず引数の options は決まらない", append("local/runtime.mjs", "function sampleKnownOptions() { const options = { d1Databases: { DB: 'surf-local' }, r2Buckets: { ATTACHMENTS: 'surf-local' } }; return options; }\nexport const sampleShadowedOptions = (options) => new Miniflare(options);"), { markers: ["new Miniflare(options)"] }],
  [S, null, null, "内側の options 宣言が外側の定数を隠す", append("local/runtime.mjs", "const sampleOuterOptions = { d1Databases: { BAD: 'x' }, r2Buckets: { ATTACHMENTS: 'surf-local' } };\nexport const sampleInnerOptions = () => { const sampleOuterOptions = { d1Databases: { DB: 'surf-local' }, r2Buckets: { ATTACHMENTS: 'surf-local' } }; return new Miniflare(sampleOuterOptions); };")],
  [S, "C-01b.miniflare-options", "local/runtime.mjs", "let の options は決まらない", append("local/runtime.mjs", "export const sampleLetOptions = () => { let options = { d1Databases: { DB: 'surf-local' }, r2Buckets: { ATTACHMENTS: 'surf-local' } }; options = buildOptions(); return new Miniflare(options); };"), { markers: ["new Miniflare(options)"] }],
  [S, "C-01b.miniflare-fetch-unresolved", "src/sample-getter.ts", "取得するバインディング名が定数として決まらない", write("src/sample-getter.ts", "export const sampleGet = (mf: any, bindingName: string) => mf.getR2Bucket(bindingName);\n"), { markers: ["mf.getR2Bucket(bindingName)"] }],
  [S, "C-01b.miniflare-fetch-unresolved", "src/sample-getter.ts", "決まらない名前に ?? で既定値を与えても通さない", write("src/sample-getter.ts", "export const sampleGetDefault = (mf: any, options: any) => mf.getR2Bucket(options.binding ?? 'ATTACHMENTS');\n"), { markers: ["options.binding ??"] }],
  [S, "C-01b.miniflare-fetch-unresolved", "src/sample-getter.ts", "決まらない名前に || で既定値を与えても通さない", write("src/sample-getter.ts", "export const sampleGetDefaultOr = (mf: any, options: any) => mf.getR2Bucket(options.binding || 'ATTACHMENTS');\n"), { markers: ["options.binding ||"] }],
  [S, "C-01b.miniflare-fetch-unresolved", "src/sample-getter.ts", "名前の条件式の右側が決まらないと通さない", write("src/sample-getter.ts", "export const sampleGetAnd = (mf: any, flag: boolean, binding: string) => mf.getR2Bucket(flag && binding);\n"), { markers: ["flag && binding"] }],
  [S, "C-01b.miniflare-fetch-unresolved", "src/sample-getter.ts", "別の関数の同名定数を使わず引数の binding は決まらない", write("src/sample-getter.ts", "function sampleKnownBinding() { const binding = 'ATTACHMENTS'; return binding; }\nexport const sampleShadowedBinding = (mf: any, binding: string) => mf.getR2Bucket(binding);\n"), { markers: ["mf.getR2Bucket(binding)"] }],
  [S, null, null, "内側の binding 宣言が外側の定数を隠す", write("src/sample-getter.ts", "const sampleOuterBinding = 'OTHER';\nexport const sampleInnerBinding = (mf: any) => { const sampleOuterBinding = 'ATTACHMENTS'; return mf.getR2Bucket(sampleOuterBinding); };\n")],
  [S, "C-01b.miniflare-fetch-unresolved", "src/sample-getter.ts", "let の binding は決まらない", write("src/sample-getter.ts", "export const sampleLetBinding = (mf: any) => { let binding = 'ATTACHMENTS'; binding = makeBinding(); return mf.getR2Bucket(binding); };\n"), { markers: ["mf.getR2Bucket(binding)"] }],
  [S, "C-01b.miniflare-fetch-binding", "src/sample-getter.ts", "許可していないバインディングを取得する", write("src/sample-getter.ts", "export const sampleGet = (mf: any) => mf.getD1Database('OTHER');\n"), { markers: ["mf.getD1Database('OTHER')"] }],
  [S, "C-01b.miniflare-fetch-binding", "src/sample-getter.ts", "D1 と R2 以外のバインディングを取得する", write("src/sample-getter.ts", "export const sampleGet = (mf: any) => mf.getKVNamespace('CACHE');\n"), { markers: ["mf.getKVNamespace('CACHE')"] }],
  [S, null, null, "同じファイルの定数から取得するバインディング名をたどる", write("src/sample-getter.ts", "const sampleBinding = 'ATTACHMENTS';\nexport const sampleGet = (mf: any) => mf.getR2Bucket(sampleBinding);\n")],

  // ── static: dependency classification, test/ and root scripts ──
  [S, "C-01b.dependency", "package.json", "分類のない直接の依存を root に足す", editJson("package.json", (pkg) => { pkg.devDependencies["left-pad"] = "1.3.0"; }), { markers: ["left-pad"] }],
  [S, "C-01b.dependency", "local/policy-ocr/package.json", "分類のない直接の依存を policy-ocr に足す", editJson("local/policy-ocr/package.json", (pkg) => { pkg.devDependencies["left-pad"] = "1.3.0"; }), { markers: ["left-pad"] }],
  [S, null, null, "test/ では node:sqlite を使える", write("test/sample-sqlite.mjs", 'import { DatabaseSync } from "node:sqlite";\nexport const sample = DatabaseSync;\n')],
  [S, "C-01b.driver", "test/sample-driver.mjs", "test/ で許可していない DB の部品を読み込む", write("test/sample-driver.mjs", 'import "pg";\n')],
  [S, "C-01b.url", "test/sample-url.mjs", "test/ に DB の接続先を書く", write("test/sample-url.mjs", `export const sampleUrl = "${dbUrl}";\n`), { markers: [dbUrl] }],
  [S, "C-01b.driver", "sample-root.mjs", "ルート直下のスクリプトで DB の部品を読み込む", write("sample-root.mjs", 'import "sqlite3";\n')],
  [S, "C-01b.url", "sample-root-url.mjs", "ルート直下のスクリプトに DB の接続先を書く", write("sample-root-url.mjs", `export const sampleUrl = "${dbUrl}";\n`), { markers: [dbUrl] }],
  [S, "C-01b.driver", "sample-root-sqlite.mjs", "ルート直下のスクリプトで node:sqlite を使う", write("sample-root-sqlite.mjs", 'import "node:sqlite";\n')],
  [S, "C-01b.remote", "test/sample-remote.mjs", "test/ にクラウドへつなぐ指定を書く", write("test/sample-remote.mjs", `export const sample = "wrangler d1 migrations apply DB ${remoteFlag}";\n`), { markers: ["wrangler d1 migrations apply DB"] }],
  [S, "C-01b.remote", "sample-root-remote.mjs", "ルート直下のスクリプトにクラウドへつなぐ指定を書く", write("sample-root-remote.mjs", `export const sample = "wrangler d1 migrations apply DB ${remoteFlag}";\n`), { markers: ["wrangler d1 migrations apply DB"] }],
  [S, "C-01b.miniflare", "test/sample-miniflare.mjs", "test/ の一覧にない場所で Miniflare を作る", write("test/sample-miniflare.mjs", 'import { Miniflare } from "miniflare";\nexport const sample = new Miniflare({});\n'), { markers: ["new Miniflare({})"] }],
  [S, "C-01b.miniflare-fetch-binding", "sample-root-getter.mjs", "ルート直下のスクリプトで許可しないバインディングを取得する", write("sample-root-getter.mjs", "export const sampleGet = (mf) => mf.getR2Bucket('OTHER');\n"), { markers: ["mf.getR2Bucket('OTHER')"] }],

  // ── static: SQL comments, aliases, DDL, exec and env aliases ──
  [S, null, null, "SQL コメントの中の DELETE は更新ではない", append("src/http.ts", 'export const sampleCommentedSelect = (db: any) => db.prepare("/* DELETE FROM tickets */ SELECT 1");')],
  [S, "C-02b.entry-sql", "src/http.ts", "SQL コメントの後ろの更新を見つける", append("src/http.ts", 'export const sampleCommentWrite = (db: any) => db.prepare("-- note\\nUPDATE tickets SET x = 1");'), { markers: ["UPDATE tickets SET x = 1"] }],
  [S, "C-02b.entry-ddl", "src/http.ts", "入口の層で CREATE TABLE を書く", append("src/http.ts", 'export const sampleDdl = "CREATE TABLE sample (id TEXT)";'), { markers: ["CREATE TABLE sample (id TEXT)"] }],
  [S, "C-02b.entry-exec", "src/http.ts", "入口の層で .exec() を呼ぶ", append("src/http.ts", 'export const sampleExec = (db: any) => db.exec("SELECT 1");'), { markers: ['db.exec("SELECT 1")'] }],
  [S, null, null, "正規表現の .exec() は入口の層で通す", append("src/http.ts", "const samplePattern = /x/;\nexport const sampleRegexExec = (text: string) => samplePattern.exec(text);")],
  [S, "C-02b.entry-exec", "src/http.ts", "内側のスコープの引数が外側の正規表現名を隠す", append("src/http.ts", "const sampleShadowRegex = /x/;\nexport const sampleShadowExec = (sampleShadowRegex: any) => sampleShadowRegex.exec('SELECT 1');"), { markers: ["sampleShadowRegex.exec('SELECT 1')"] }],
  [S, "C-02b.entry-exec", "src/http.ts", "別ファイルの正規表現名を呼び出しの宣言と取り違えない", (dir) => {
    write("src/sample-regex-other.ts", "const sharedRegexName = /x/;\nexport const sampleOther = (text: string) => sharedRegexName.exec(text);\n")(dir);
    append("src/http.ts", "const sharedRegexName = { exec: (text: string) => text };\nexport const sampleCrossFileExec = (text: string) => sharedRegexName.exec(text);")(dir);
  }, { markers: ["sharedRegexName.exec(text)"] }],
  [S, null, null, "内側のスコープの正規表現宣言で .exec() を通す", append("src/http.ts", "const sampleInnerRegex = 'not-regex';\nexport const sampleInnerRegexExec = (text: string) => { const sampleInnerRegex = /x/; return sampleInnerRegex.exec(text); };")],
  [S, "C-02b.env-alias-db", "src/index.ts", "入口の層で env の別名から DB の run を呼ぶ", append("src/index.ts", "export const sampleDbAlias = (env: any) => { const { DB: database } = env; database.run('SELECT 1'); };"), { markers: ["database.run('SELECT 1')"] }],
  [S, "C-02b.env-alias-r2", "src/index.ts", "入口の層で env の別名から R2 の put を呼ぶ", append("src/index.ts", "export const sampleR2Alias = (env: any) => { const { ATTACHMENTS: files } = env; files.put('x', 'y'); };"), { markers: ["files.put('x', 'y')"] }],
  [S, "C-02b.env-alias-r2", "src/index.ts", "入口の層で env の別名から R2 の delete を呼ぶ", append("src/index.ts", "export const sampleR2AliasDelete = (env: any) => { const { ATTACHMENTS: files } = env; files.delete('x'); };"), { markers: ["files.delete('x')"] }],
  [S, "C-02b.limited-table", "src/local-session.ts", "表の別名付き UPDATE で users を書く", append("src/local-session.ts", "export const sampleAliasUpdate = (db: any) => db.prepare(\"UPDATE users AS u SET role='admin'\").run();"), { markers: ["UPDATE users AS u SET role='admin'"] }],
  [S, "C-02b.limited-ddl", "src/scheduled.ts", "表を限った層で ALTER TABLE を書く", append("src/scheduled.ts", 'export const sampleAlter = "ALTER TABLE tickets ADD COLUMN x TEXT";'), { markers: ["ALTER TABLE tickets ADD COLUMN x TEXT"] }],
  [S, "C-02b.limited-ddl", "src/local-session.ts", "表を限った層で DROP TABLE を書く", append("src/local-session.ts", 'export const sampleDrop = "DROP TABLE tickets";'), { markers: ["DROP TABLE tickets"] }],
  [S, "C-02b.limited-prepare", "src/scheduled.ts", "表を限った層で prepare の引数が引数になる", append("src/scheduled.ts", "export const samplePrepareArg = (db: any, sql: string) => db.prepare(sql);"), { markers: ["db.prepare(sql)"] }],
  [S, "C-02b.limited-prepare", "src/scheduled.ts", "表を限った層で prepare の引数が関数の戻り値になる", append("src/scheduled.ts", "export const samplePrepareReturn = (db: any) => db.prepare(makeSql());"), { markers: ["db.prepare(makeSql())"] }],
  [S, "C-02b.limited-prepare", "src/scheduled.ts", "表を限った層で prepare の引数がインポートになる", append("src/scheduled.ts", "import { samplePreparedSql } from './sample-sql.js';\nexport const samplePrepareImport = (db: any) => db.prepare(samplePreparedSql);"), { markers: ["db.prepare(samplePreparedSql)"] }],
  [S, null, null, "表を限った層で prepare の引数がその場の文字列と定数なら通す", append("src/scheduled.ts", 'const samplePrepared = "SELECT 1";\nexport const samplePrepareInline = (db: any) => db.prepare("SELECT 1");\nexport const samplePrepareConst = (db: any) => db.prepare(samplePrepared);')],
  [S, "C-02b.limited-exec", "src/scheduled.ts", "表を限った層で .exec() を呼ぶ", append("src/scheduled.ts", 'export const sampleExec = (db: any) => db.exec("SELECT 1");'), { markers: ['db.exec("SELECT 1")'] }],
  [S, "C-02b.limited-r2", "src/scheduled.ts", "表を限った層で引数の R2 に put する", append("src/scheduled.ts", "export const sampleLimitedR2Put = (bucket: any) => bucket.put('x', 'y');"), { markers: ["bucket.put('x', 'y')"] }],
  [S, "C-02b.limited-r2", "src/scheduled.ts", "表を限った層で引数の R2 から delete する", append("src/scheduled.ts", "export const sampleLimitedR2Delete = (bucket: any) => bucket.delete('x');"), { markers: ["bucket.delete('x')"] }],
  [S, "C-02b.entry-r2", "src/http.ts", "入口の層で R2Bucket 型の引数に put する", append("src/http.ts", "export async function sampleTypedPut(uploads: R2Bucket, key: string) { await uploads.put(key, 'x'); }"), { markers: ["uploads.put(key"] }],
  [S, "C-02b.limited-r2", "src/scheduled.ts", "表を限った層で R2Bucket 型の引数から delete する", append("src/scheduled.ts", "export const sampleTypedDelete = (archive: R2Bucket | undefined) => archive?.delete('x');"), { markers: ["archive?.delete"] }],
  [S, null, null, "R2 でない型の引数や、後から代入した Set の delete は通す", append("src/http.ts", "export function sampleTypedSet(uploads: Set<string>, name: string) { uploads.delete(name); let files: Set<string>; files = new Set(); files.delete(name); }")],
  [S, "C-02b.entry-r2", "src/http.ts", "Set から R2 に代入し直した変数の delete は止める", append("src/http.ts", "export function sampleReassignedR2(name: string, bucket: any) { let files: any = new Set(); files = bucket; files.delete(name); }"), { markers: ["files.delete(name)"] }],
  [S, null, null, "定数の表名でできた許可された更新は表を限った層で通す", append("src/local-session.ts", "const sampleTable = 'local_sessions';\nconst sampleTableSql = `DELETE FROM ${sampleTable} WHERE token = ?`;\nexport const sampleTableDelete = (db: any) => db.prepare(sampleTableSql);")],
  [S, "C-02b.limited-dynamic", "src/local-session.ts", "表を限った層で更新先を決められない", append("src/local-session.ts", 'export const sampleDynamicUpdate = (db: any) => db.prepare("UPDATE ? SET x = 1");'), { markers: ['"UPDATE ? SET x = 1"'] }],
  [S, "C-02b.limited-dynamic", "src/local-session.ts", "表を限った層で WITH の更新先を決められない", append("src/local-session.ts", 'export const sampleDynamicCte = (db: any) => db.prepare("WITH x AS (SELECT 1) UPDATE ? SET y = 1");'), { markers: ['"WITH x AS (SELECT 1) UPDATE ? SET y = 1"'] }],
  [S, "C-02b.limited-table", "src/local-session.ts", "定数をつないだ禁止の更新SQLを prepare に渡す", append("src/local-session.ts", "const sampleUpdateHead = 'UPDATE users';\nconst sampleUpdateSql = `${sampleUpdateHead} SET active = 0 WHERE id = ?`;\nexport const samplePreparedUpdate = (db: any) => db.prepare(sampleUpdateSql);"), { markers: ["sampleUpdateSql"] }],
  [S, "C-02b.limited-ddl", "src/scheduled.ts", "定数をつないだ DDL を prepare に渡す", append("src/scheduled.ts", "const sampleDdlHead = 'CREATE';\nconst sampleDdlSql = `${sampleDdlHead} TABLE sample (id TEXT)`;\nexport const samplePreparedDdl = (db: any) => db.prepare(sampleDdlSql);"), { markers: ["sampleDdlSql"] }],
  [S, "C-02b.limited-table", "src/local-session.ts", "prepare に渡した定数の SELECT で許可しない表を読む", append("src/local-session.ts", "const sampleReadTable = 'secret_samples';\nconst sampleReadSql = `SELECT * FROM ${sampleReadTable}`;\nexport const samplePreparedRead = (db: any) => db.prepare(sampleReadSql);"), { markers: ["sampleReadSql"] }],
  [S, null, null, "定数をつないだ許可された SQL は表を限った層で通す", append("src/local-session.ts", "const sampleAllowedHead = 'DELETE FROM local_sessions';\nconst sampleAllowedSql = `${sampleAllowedHead} WHERE token = ?`;\nexport const samplePreparedAllowed = (db: any) => db.prepare(sampleAllowedSql);")],
  [S, "C-02b.entry-sql", "src/http.ts", "入口の層で定数をつないだ更新SQLを prepare に渡す", append("src/http.ts", "const sampleEntryHead = 'UPDATE tickets';\nconst sampleEntrySql = `${sampleEntryHead} SET x = 1`;\nexport const sampleEntryPrepared = (db: any) => db.prepare(sampleEntrySql);"), { markers: ["sampleEntrySql"] }],
  [S, "C-02b.business-unlisted", "src/sample-business.ts", "一覧にない業務ファイルが定数をつないだ更新SQLを持つ", write("src/sample-business.ts", "const sampleBusinessHead = 'DELETE';\nconst sampleBusinessSql = `${sampleBusinessHead} FROM tickets`;\nexport const sampleBusinessPrepared = (db: any) => db.prepare(sampleBusinessSql);\n"), { markers: ["sampleBusinessSql"] }],
  [S, "C-02b.local-read-sql", "local/assist-shadow-fixture.mjs", "読むだけの local ファイルで定数をつないだ更新SQLを prepare に渡す", append("local/assist-shadow-fixture.mjs", "const sampleLocalHead = 'DELETE';\nconst sampleLocalSql = `${sampleLocalHead} FROM tickets`;\nexport const sampleLocalPrepared = (db) => db.prepare(sampleLocalSql);"), { markers: ["sampleLocalSql"] }],
  [S, "C-02b.limited-prepare", "src/scheduled.ts", "別の関数の同名定数を使わず引数の sql は決まらない", append("src/scheduled.ts", "function sampleKnownSql() { const sql = 'SELECT 1'; return sql; }\nexport const sampleShadowedPrepareArg = (db: any, sql: string) => db.prepare(sql);"), { markers: ["db.prepare(sql)"] }],
  [S, null, null, "内側の sql 宣言が外側の定数を隠す", append("src/scheduled.ts", "const sampleShadowedSql = makeSql();\nexport const sampleInnerShadowSql = (db: any) => { const sampleShadowedSql = 'SELECT 1'; return db.prepare(sampleShadowedSql); };")],
  [S, "C-02b.limited-prepare", "src/scheduled.ts", "let の sql は決まらない", append("src/scheduled.ts", "export const sampleLetPrepare = (db: any) => { let sql = 'SELECT 1'; sql = makeSql(); return db.prepare(sql); };"), { markers: ["db.prepare(sql)"] }],

  // ── static: local start() db, parameters, exec, put and delete ──
  [S, "C-02b.local-unlisted", "local/sample-start-db.mjs", "start() の戻り値の db に触れる local ファイル", write("local/sample-start-db.mjs", 'import { start } from "./runtime.mjs";\nexport async function sample() { const app = await start(); return app.db; }\n'), { markers: ["app.db"] }],
  [S, "C-02b.local-unlisted", "local/sample-param-app.mjs", "引数で受け取った app の db に触れる local ファイル", write("local/sample-param-app.mjs", 'export const sample = (app) => app.db;\n'), { markers: ["app.db"] }],
  [S, "C-02b.local-unlisted", "local/sample-start-destructure.mjs", "start() の戻り値を分割して db を取り出す", write("local/sample-start-destructure.mjs", 'import { start } from "./runtime.mjs";\nexport async function sample() { const { db } = await start(); return db; }\n'), { markers: ["const { db } = await start()"] }],
  [S, "C-02b.local-unlisted", "local/sample-param-exec.mjs", "引数の DB で .exec() を呼ぶ local ファイル", write("local/sample-param-exec.mjs", 'export const sample = (database) => database.exec("SELECT 1");\n'), { markers: ['database.exec("SELECT 1")'] }],
  [S, "C-02b.local-unlisted", "local/sample-param-r2-put.mjs", "引数の R2 で put を呼ぶ local ファイル", write("local/sample-param-r2-put.mjs", 'export const sample = (bucket) => bucket.put("x", "y");\n'), { markers: ['bucket.put("x", "y")'] }],
  [S, "C-02b.local-unlisted", "local/sample-param-r2-delete.mjs", "引数の R2 で delete を呼ぶ local ファイル", write("local/sample-param-r2-delete.mjs", 'export const sample = (bucket) => bucket.delete("z");\n'), { markers: ['bucket.delete("z")'] }],
  [S, "C-02b.local-read-exec", "local/assist-shadow-fixture.mjs", "読むだけの local ファイルで .exec() を呼ぶ", append("local/assist-shadow-fixture.mjs", 'export const sampleExec = (db) => db.exec("SELECT 1");'), { markers: ['db.exec("SELECT 1")'] }],
  [S, "C-02b.local-read-ddl", "local/assist-shadow-fixture.mjs", "読むだけの local ファイルに DDL がある", append("local/assist-shadow-fixture.mjs", 'export const sampleDdl = (db) => db.prepare("CREATE TABLE sample (id TEXT)");'), { markers: ["CREATE TABLE sample (id TEXT)"] }],
  [S, "C-02b.local-read-r2", "local/backup-snapshot.mjs", "読むだけの local ファイルで R2 に put する", append("local/backup-snapshot.mjs", 'export const sampleR2Put = (r2) => r2.put("x", "y");'), { markers: ['r2.put("x", "y")'] }],
  [S, "C-02b.local-read-r2", "local/backup-snapshot.mjs", "読むだけの local ファイルで R2 から delete する", append("local/backup-snapshot.mjs", 'export const sampleR2Delete = (r2) => r2.delete("z");'), { markers: ['r2.delete("z")'] }],
  [S, null, null, "読むだけの local ファイルの正規表現 .exec() は通す", append("local/assist-shadow-fixture.mjs", "const samplePattern = /x/;\nexport const sampleRegexExec = (text) => samplePattern.exec(text);")],
  [S, "C-02b.local-read-r2", "local/assist-shadow-fixture.mjs", "getR2Bucket() の戻り値の別名で put する", append("local/assist-shadow-fixture.mjs", 'export const sampleR2Return = async (mf) => { const r2AliasReturn = await mf.getR2Bucket("ATTACHMENTS"); return r2AliasReturn.put("x", "y"); };'), { markers: ['r2AliasReturn.put("x", "y")'] }],
  [S, "C-02b.local-read-r2", "local/assist-shadow-fixture.mjs", "代入した別名で delete する", append("local/assist-shadow-fixture.mjs", 'export const sampleR2Assign = async (mf) => { let r2AliasAssign; r2AliasAssign = await mf.getR2Bucket("ATTACHMENTS"); return r2AliasAssign.delete("x"); };'), { markers: ['r2AliasAssign.delete("x")'] }],
  [S, "C-02b.local-read-r2", "local/assist-shadow-fixture.mjs", "分割代入した別名で put する", append("local/assist-shadow-fixture.mjs", 'export const sampleR2Pattern = (env) => { const { ATTACHMENTS: r2AliasPattern } = env; return r2AliasPattern.put("x", "y"); };'), { markers: ['r2AliasPattern.put("x", "y")'] }],
  [S, "C-02b.local-read-r2", "local/assist-shadow-fixture.mjs", "引数で受け取った R2 の別名で delete する", append("local/assist-shadow-fixture.mjs", 'export const sampleR2Param = (storage) => storage.delete("x");'), { markers: ['storage.delete("x")'] }],
  [S, "C-02b.local-read-exec", "local/assist-shadow-fixture.mjs", "getD1Database() の戻り値の別名で exec する", append("local/assist-shadow-fixture.mjs", 'export const sampleDbReturn = async (mf) => { const dbAliasReturn = await mf.getD1Database("DB"); return dbAliasReturn.exec("SELECT 1"); };'), { markers: ['dbAliasReturn.exec("SELECT 1")'] }],
  [S, "C-02b.local-read-exec", "local/assist-shadow-fixture.mjs", "代入した DB の別名で exec する", append("local/assist-shadow-fixture.mjs", 'export const sampleDbAssign = async (mf) => { let dbAliasAssign; dbAliasAssign = await mf.getD1Database("DB"); return dbAliasAssign.exec("SELECT 1"); };'), { markers: ['dbAliasAssign.exec("SELECT 1")'] }],
  [S, "C-02b.local-read-exec", "local/assist-shadow-fixture.mjs", "分割代入した DB の別名で exec する", append("local/assist-shadow-fixture.mjs", 'export const sampleDbPattern = (env) => { const { DB: dbAliasPattern } = env; return dbAliasPattern.exec("SELECT 1"); };'), { markers: ['dbAliasPattern.exec("SELECT 1")'] }],
  [S, "C-02b.local-read-exec", "local/assist-shadow-fixture.mjs", "引数で受け取った DB の別名で exec する", append("local/assist-shadow-fixture.mjs", 'export const sampleDbParam = (database) => database.exec("SELECT 1");'), { markers: ['database.exec("SELECT 1")'] }],

  // ── deps ──
  [D, null, null, "違反なし", () => {}],
  [D, "C-11a.version-resolved", "package.json", "package.json の版が lockfile の解決版と違う", editJson("package-lock.json", (lock) => { lock.packages["node_modules/esbuild"].version = "0.0.1"; })],
  [D, "C-11a.version", "package.json", "root の依存に範囲指定を使う", (dir) => {
    editJson("package.json", (pkg) => { pkg.devDependencies.esbuild = "^0.28.2"; })(dir);
    editJson("package-lock.json", (lock) => { lock.packages[""].devDependencies.esbuild = "^0.28.2"; })(dir);
  }],
  [D, "C-11a.version-resolved", "local/policy-ocr/package.json", "policy-ocr の版が lockfile の解決版と違う", editJson("local/policy-ocr/package-lock.json", (lock) => { lock.packages["node_modules/pdfjs-dist"].version = "0.0.1"; })],
  [D, "C-11a.version", "local/policy-ocr/package.json", "policy-ocr の依存に範囲指定を使う", (dir) => {
    editJson("local/policy-ocr/package.json", (pkg) => { pkg.devDependencies["pdfjs-dist"] = "^6.5.438"; })(dir);
    editJson("local/policy-ocr/package-lock.json", (lock) => { lock.packages[""].devDependencies["pdfjs-dist"] = "^6.5.438"; })(dir);
  }],
  [D, "C-11a.deps", "package.json", "package.json の依存指定が lockfile のルートと違う", editJson("package-lock.json", (lock) => { lock.packages[""].devDependencies.esbuild = "0.0.2"; })],
  [D, null, null, "file: の直接の依存を通す", (dir) => {
    editJson("package.json", (pkg) => { pkg.dependencies["sample-file-pkg"] = "file:vendor/sample-pkg.tgz"; })(dir);
    editJson("package-lock.json", (lock) => {
      lock.packages[""].dependencies["sample-file-pkg"] = "file:vendor/sample-pkg.tgz";
      lock.packages["node_modules/sample-file-pkg"] = { version: "1.0.0", resolved: "file:vendor/sample-pkg.tgz" };
    })(dir);
  }],
  [D, "C-11a.forbidden-scope", "package.json", "入れてはいけない範囲を直接の依存に入れる", (dir) => {
    editJson("package.json", (pkg) => { pkg.devDependencies["@timelinekit/core"] = "0.5.1"; })(dir);
    editJson("package-lock.json", (lock) => {
      lock.packages[""].devDependencies["@timelinekit/core"] = "0.5.1";
      lock.packages["node_modules/@timelinekit/core"] = {
        version: "0.5.1",
        resolved: "https://registry.npmjs.org/@timelinekit/core/-/core-0.5.1.tgz",
        integrity: "sha512-sample",
      };
    })(dir);
  }, { paths: ["package-lock.json"] }],
  [D, "C-11a.forbidden-scope", "package-lock.json", "npm: の別名に古い範囲を使う", editJson("package-lock.json", (lock) => {
    lock.packages["node_modules/esbuild"].dependencies = { "sample-alias": "npm:@accesskit/core@1.0.0" };
  })],
  [D, "C-11a.forbidden-scope", "package-lock.json", "依存の依存に古い範囲がある", editJson("package-lock.json", (lock) => {
    lock.packages["node_modules/esbuild"].dependencies = { "@nobita/core": "0.1.1" };
  })],
  [D, "C-11a.forbidden-scope", "package.json", "overrides に古い範囲がある", editJson("package.json", (pkg) => {
    pkg.overrides = { "@timelinekit/core": "0.5.1" };
  })],
  [D, "C-11a.forbidden-scope", "package-lock.json", "lockfile の項目の name に古い範囲がある", editJson("package-lock.json", (lock) => {
    lock.packages["node_modules/esbuild"].name = "@accesskit/core";
  })],
  [D, "C-11a.forbidden-scope", "package-lock.json", "lockfile の resolved の URL に古い範囲がある", editJson("package-lock.json", (lock) => {
    lock.packages["node_modules/esbuild"].resolved = "https://registry.npmjs.org/@nobita/core/-/core-0.1.1.tgz";
  })],
  [D, "C-11a.forbidden-scope", "package-lock.json", "lockfile の resolved の URL に符号化した範囲がある", editJson("package-lock.json", (lock) => {
    lock.packages["node_modules/esbuild"].resolved = "https://registry.npmjs.org/%40%61ccesskit%2Fcore/-/core-1.0.0.tgz";
  })],
  [D, "C-11a.old-name", "src/sample-old-name.ts", "ソースの import に改名前の名前が残る", track("src/sample-old-name.ts", "import '@timelinekit/core';\n")],
  [D, "C-11a.old-name", "docs/sample-old-name.md", "文書に改名前の名前が残る", track("docs/sample-old-name.md", "以前は TimelineKit を使っていた。\n")],
  [D, null, null, "正しい @nobita-editor/ と Nobita は通る", track("src/sample-new-name.ts", "import '@nobita-editor/core';\nexport const name = 'Nobita';\n")],
  [D, "C-11a.lockfile", "package-lock.json", "root の lockfile がない", remove("package-lock.json")],
  [D, "C-11a.lockfile", "package-lock.json", "lockfile が Git に追跡されていない", (dir) => { execFileSync("git", ["-C", dir, "rm", "--cached", "-q", "package-lock.json"]); }],
  [D, "C-00.config.deps", "checks/config.mjs", "依存の lockfile の一覧がない", edit("checks/config.mjs", 'lockfiles: ["package-lock.json", "local/policy-ocr/package-lock.json"]', "lockfiles: []")],
  [D, "C-00.config.workflows", ".github/workflows", "調べる CI のワークフローが0件", remove(".github/workflows")],
  [D, "C-11a.workflow", ".github/workflows/sample.yml", "CI のワークフローで npm install を使う", write(".github/workflows/sample.yml", "jobs:\n  sample:\n    steps:\n      - run: npm install --no-audit\n")],
  [D, "C-11a.workflow", ".github/workflows/sample.yml", "CI のワークフローで npm i を使う", write(".github/workflows/sample.yml", "jobs:\n  sample:\n    steps:\n      - run: npm i --no-audit\n")],
  [D, "C-11a.workflow", ".github/workflows/sample.yml", "CI のワークフローで npm add を使う", write(".github/workflows/sample.yml", "jobs:\n  sample:\n    steps:\n      - run: npm add left-pad\n")],
  [D, "C-11a.workflow", ".github/workflows/sample.yml", "CI のワークフローで npm --prefix install を使う", write(".github/workflows/sample.yml", "jobs:\n  sample:\n    steps:\n      - run: npm --prefix local/policy-ocr install\n")],
  [D, "C-11a.workflow", ".github/workflows/sample.yml", "引用符つきの run で npm install を使う", write(".github/workflows/sample.yml", 'jobs:\n  sample:\n    steps:\n      - run: "npm install --no-audit"\n')],
  [D, "C-11a.workflow", ".github/workflows/sample.yml", "ステップ名の次の run で npm install を見つける", write(".github/workflows/sample.yml", "jobs:\n  sample:\n    steps:\n      - name: install\n        run: npm install --no-audit\n")],
  [D, "C-11a.workflow", ".github/workflows/sample.yml", "コメントつきの | ブロックの npm install を見つける", write(".github/workflows/sample.yml", "jobs:\n  sample:\n    steps:\n      - run: |\n          # install dependencies\n          npm install --no-audit\n")],
  [D, "C-11a.workflow", ".github/workflows/sample.yml", "開始行にコメントがある | ブロックの npm install を見つける", write(".github/workflows/sample.yml", "jobs:\n  sample:\n    steps:\n      - run: | # install dependencies\n          npm install --no-audit\n")],
  [D, "C-11a.workflow", ".github/workflows/sample.yml", "折り返す > ブロックの npm install を見つける", write(".github/workflows/sample.yml", "jobs:\n  sample:\n    steps:\n      - run: >\n          npm\n          install --no-audit\n")],
  [D, "C-11a.workflow", ".github/workflows/sample.yml", "|- ブロックの npm add を見つける", write(".github/workflows/sample.yml", "jobs:\n  sample:\n    steps:\n      - run: |-\n          npm add left-pad\n")],
  [D, "C-11a.workflow-yaml", ".github/workflows/sample.yml", "run が読めない YAML の形なら失敗する", write(".github/workflows/sample.yml", "jobs:\n  sample:\n    steps:\n      - run: [npm, install]\n")],
  [D, null, null, "CI のステップ名・コメント・echo の npm install は通す", write(".github/workflows/sample.yml", "name: npm install\njobs:\n  sample:\n    steps:\n      - name: npm install\n        run: |\n          # npm install\n          echo \"npm install\"\n          npm --prefix local/policy-ocr ci\n")],
  [D, null, null, "引用符つきの run の npm ci は通す", write(".github/workflows/sample.yml", "jobs:\n  sample:\n    steps:\n      - run: 'npm ci --no-audit'\n")],
  [D, null, null, "ワークフロー全体の defaults.run は実行コマンドとして扱わない", write(".github/workflows/sample.yml", "defaults:\n  run:\n    shell: bash\n    working-directory: local/policy-ocr\njobs:\n  sample:\n    steps:\n      - run: npm ci --no-audit\n")],
  [D, null, null, "ジョブの defaults.run は実行コマンドとして扱わない", write(".github/workflows/sample.yml", "jobs:\n  sample:\n    defaults:\n      run:\n        shell: bash\n        working-directory: local/policy-ocr\n    steps:\n      - run: npm ci --no-audit\n")],

  // ── secrets ──
  [X, null, null, "違反なし", commit],
  [X, "C-09a.value", "sample.env.txt", "形の決まらない秘密をファイルに書く", append("sample.env.txt", secretInFile()), { markers: [unshaped] }],
  [X, "C-09a.secretlint", "sample-slack.txt", "secretlint が形の決まった秘密を見つける", append("sample-slack.txt", slackToken), { rule: "@secretlint/secretlint-rule-slack", markers: [slackToken] }],
  [X, "C-09a.value", "sample-secret.txt", "形の決まらない秘密を書いて消し、履歴に残る", (dir) => {
    append("sample-secret.txt", secretInFile())(dir);
    commitPaths("sample", "sample-secret.txt")(dir);
    rmSync(join(dir, "sample-secret.txt"));
    commitPaths("sample", "sample-secret.txt")(dir);
  }, { markers: [unshaped] }],
  [X, "C-09a.value", "sample-large.txt", "2MiB を超える大きなファイルに書いて消した秘密を見つける", (dir) => {
    const padding = "x".repeat(2 * 1024 * 1024 + 1024);
    write("sample-large.txt", `${secretInFile()}\n${padding}\n`)(dir);
    commitPaths("sample", "sample-large.txt")(dir);
    rmSync(join(dir, "sample-large.txt"));
    commitPaths("sample", "sample-large.txt")(dir);
  }, { markers: [unshaped] }],
  [X, "C-09a.secretlint", "sample-secret.pem", "PEM の秘密鍵を書いて消し、履歴に残る", (dir) => {
    write("sample-secret.pem", `${pemText}\n`)(dir);
    commitPaths("sample", "sample-secret.pem")(dir);
    rmSync(join(dir, "sample-secret.pem"));
    commitPaths("sample", "sample-secret.pem")(dir);
  }, { rule: "@secretlint/secretlint-rule-privatekey", markers: [pemBody] }],
  [X, "C-09a.secretlint", ".git", "コミットのメッセージにある秘密を見つける", (dir) => {
    write("sample-base.txt", "base\n")(dir);
    git(dir, "add", "--", "sample-base.txt");
    git(dir, "commit", "-qm", `sample ${slackToken}`);
  }, { rule: "@secretlint/secretlint-rule-slack", markers: [slackToken] }],
  [X, "C-09a.secretlint", ".git", "注釈付きタグのメッセージにある秘密を見つける", (dir) => {
    commit(dir);
    git(dir, "tag", "--no-sign", "-a", "sample-tag", "-m", `sample ${slackToken}`);
  }, { rule: "@secretlint/secretlint-rule-slack", markers: [slackToken] }],
  [X, null, null, "秘密のない注釈付きタグは通す", (dir) => {
    commit(dir);
    git(dir, "tag", "--no-sign", "-a", "sample-tag", "-m", "sample release");
  }],
  [X, "C-09a.secretlint", "public/sample-secret.js", "画面に配るファイルに秘密を書く", write("public/sample-secret.js", `export const sample = ${JSON.stringify(slackToken)};\n`), { rule: "@secretlint/secretlint-rule-slack", markers: [slackToken] }],
  [X, "C-09a.value", "dist/index.js", "dist/index.js に秘密を書く", write("dist/index.js", `const sample = ${JSON.stringify(secretInFile())};\n`), { markers: [unshaped] }],
  [X, "C-09a.value", "sample-settings.txt", "署名用の鍵を設定の例に書く", append("sample-settings.txt", signingInFile()), { markers: [unshaped] }],
  [X, "C-09a.value", "sample-settings.txt", "署名用の鍵を書いて消し、履歴に残る", (dir) => {
    append("sample-settings.txt", signingInFile())(dir);
    commitPaths("sample", "sample-settings.txt")(dir);
    rmSync(join(dir, "sample-settings.txt"));
    commitPaths("sample", "sample-settings.txt")(dir);
  }, { markers: [unshaped] }],
  [X, "C-09a.value", "sample.json", "1行に並んだ項目の後ろの秘密を見つける", append("sample.json", `{"password":"x","clientSecret":"${unshaped}"}`), { markers: [unshaped] }],
  [X, null, null, "秘密に似た名前の部品名は通す", (dir) => { append("sample.json", '{"secretlint":"^11.2.5","tailwindcss":"^4.3.5"}')(dir); commitPaths("sample", "sample.json")(dir); }],
  [X, "C-09a.history", ".git", "Git の履歴が途中からしかない", (dir) => {
    write("sample-base.txt", "base\n")(dir);
    commitPaths("sample", "sample-base.txt")(dir);
    append("sample.txt", "x")(dir);
    commitPaths("sample", "sample.txt")(dir);
    writeFileSync(join(dir, ".git", "shallow"), execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }));
  }],
  [X, null, null, "公開されない手元だけの参照は調べない", (dir) => {
    write("sample-base.txt", "base\n")(dir);
    commitPaths("sample", "sample-base.txt")(dir);
    append("sample.txt", secretInFile())(dir);
    commitPaths("sample", "sample.txt")(dir);
    git(dir, "update-ref", "refs/local-tool/1", "HEAD");
    git(dir, "reset", "-q", "--hard", "HEAD~1");
  }, { markers: [unshaped] }],
  [X, "C-09a.value", "sample-line.txt", "許可した値と同じ行にある新しい秘密は見つける", append("sample-line.txt", `token=${allowedPlaceholder} clientSecret=${unshaped}`), { markers: [unshaped] }],
  [X, "C-09a.prefix", "sample-token.txt", "変数名のない鍵の形を見つける", append("sample-token.txt", prefixValue), { markers: [prefixValue] }],
  [X, "C-09a.prefix", "checks/config.mjs", "鍵の接頭辞の一覧が発行側のコードと食い違う", edit("checks/config.mjs", '      { prefix: "surf_view_v1_", reason: "本人確認の対象者の鍵" },\n', "")],
  [X, "C-09a.prefix", "checks/config.mjs", "鍵の接頭辞の一覧にコードにない接頭辞がある", edit("checks/config.mjs", '    keyPrefixes: [\n', '    keyPrefixes: [\n      { prefix: "surf_extra_v1_", reason: "sample" },\n')],
  [X, "C-09a.secretlint", "checks/secrets.mjs", "secretlint が動かない", (dir) => {
    const bin = join(dir, "node_modules", "secretlint", "bin", "secretlint.js");
    mkdirSync(dirname(bin), { recursive: true });
    writeFileSync(bin, "process.exitCode = 2;\n");
  }],
  [X, null, null, "完全な結果を返す secretlint は通す", fakeSecretlintFiles("process.stdout.write(JSON.stringify(results));\nprocess.exitCode = 0;")],
  [X, "C-09a.secretlint-missing", "checks/secrets.mjs", "secretlint が一部のファイルだけ返す", fakeSecretlintFiles("const sample = results.slice(0, Math.max(1, results.length - 1));\nprocess.stdout.write(JSON.stringify(sample));\nprocess.exitCode = 0;")],
  [X, "C-09a.secretlint-unknown", "checks/secrets.mjs", "secretlint が知らないファイルを返す", fakeSecretlintFiles("const sample = [{ filePath: '/unknown/secretlint-file.txt', sourceContentType: 'text', messages: [] }];\nprocess.stdout.write(JSON.stringify(sample));\nprocess.exitCode = 0;")],
  [X, "C-09a.secretlint-unknown", "checks/secrets.mjs", "secretlint が同じファイルを重複して返す", fakeSecretlintFiles("const sample = [...results, results[0]];\nprocess.stdout.write(JSON.stringify(sample));\nprocess.exitCode = 0;")],
  [X, "C-09a.secretlint-json", "checks/secrets.mjs", "secretlint の結果が JSON の一覧でない", fakeSecretlint("process.stdout.write('{}');\nprocess.exitCode = 0;\n")],
  [X, "C-09a.secretlint-json", "checks/secrets.mjs", "secretlint の結果が JSON として読めない", fakeSecretlint("process.stdout.write('[');\nprocess.exitCode = 0;\n")],
  [X, "C-09a.secretlint-json", "checks/secrets.mjs", "secretlint の結果の項目の形が違う", fakeSecretlintFiles("const sample = [{ ...results[0], messages: [{ ruleId: 'sample-rule' }] }];\nprocess.stdout.write(JSON.stringify(sample));\nprocess.exitCode = 0;")],
  [X, "C-09a.secretlint-status", "checks/secrets.mjs", "secretlint が診断なしで終了コード1を返す", fakeSecretlintFiles("process.stdout.write(JSON.stringify(results));\nprocess.exitCode = 1;")],
  [X, "C-09a.limit", "sample-long.txt", "1行が長すぎるファイルは調べられないので失敗する", append("sample-long.txt", "x".repeat(5_000_001)), { markers: [] }],
  [X, "C-09a.files", ".", "調べるファイルが0件", (dir) => {
    for (const file of files) rmSync(join(dir, file), { force: true });
  }],
];

const checkFilter = process.argv[2];
const nameFilter = process.argv[3];
const queue = cases.filter(([check, , , name]) => (!checkFilter || check === checkFilter) && (!nameFilter || name.includes(nameFilter)));
const total = queue.length;
let failed = 0;
let next = 0;
let completed = 0;
const workers = Math.max(1, Math.min(4, availableParallelism() - 1));

function diagnosticLine(line) {
  const match = /^(\S+) ([^:]+):(\d+): (.*)$/.exec(line);
  return match ? { id: match[1], path: match[2], line: Number(match[3]), message: match[4] } : null;
}

await withTemp(async (base) => {
  const worker = async () => {
    for (;;) {
      const index = next++;
      if (index >= total) return;
      const [check, id, path, name, mutate, extra = {}] = queue[index];
      const markers = [...new Set([...(extra.markers ?? []), ...sharedMarkers])];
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
        const output = `${result.stdout}\n${result.stderr}`;
        const marker = markers.find((value) => value && output.includes(value));
        let ok = false;
        let reason = "";
        if (marker) {
          reason = "出力に目印の値が出ている";
        } else if (id === null) {
          ok = result.status === 0;
          if (!ok) reason = `終了コード${result.status}`;
        } else {
          const lines = result.stderr.split("\n").filter(Boolean);
          const parsed = lines.map(diagnosticLine);
          const expectedPaths = new Set([path, ...(extra.paths ?? [])]);
          const matching = parsed.some((item) => item && item.id === id && expectedPaths.has(item.path)
            && (!extra.rule || item.message.includes(`rule ${extra.rule}`)));
          const unexpected = parsed.some((item) => !item || item.id !== id || !expectedPaths.has(item.path)
            || (extra.rule && !item.message.includes(`rule ${extra.rule}`)));
          ok = result.status === 1 && parsed.length > 0 && matching && !unexpected;
          if (!ok) reason = `終了コード${result.status}`;
        }
        completed += 1;
        if (!ok) {
          failed += 1;
          let safe = `${result.stdout}${result.stderr}`;
          for (const value of markers) if (value) safe = safe.split(value).join("<marker>");
          console.error(`NG ${check} ${id ?? "-"} ${path ?? "-"}「${name}」 ${reason}\n${safe.slice(0, 800)}`);
        }
      } catch (error) {
        completed += 1;
        failed += 1;
        let message = String(error?.message ?? error);
        for (const value of markers) if (value) message = message.split(value).join("<marker>");
        console.error(`NG ${check} ${id ?? "-"} ${path ?? "-"}「${name}」 実行できなかった\n${message.slice(0, 500)}`);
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
