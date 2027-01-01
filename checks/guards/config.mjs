// Configuration and exceptions for the guard checks.
import { except, together } from "./exceptions.mjs";

export default {
  // Locations that are intentionally excluded from one-by-one mutation.
  // Each entry needs a reason and one exact ID.
  except,

  // Groups of locations that only fail when removed together.
  // Each entry needs exact ids, the other guards (with) and a reason. When the other
  // guard keeps the place from being reached at all, tests names the files to run.
  together,

  authz: {
    // Responses whose refusal status cannot be decided statically.
    // Each entry names a file and text, with a reason.
    unresolved: [],

    // Refusals that only report an absent route, with a reason.
    notGuards: [
      {
        file: "src/asset-review.ts",
        text: "missing()",
        reason: "入口の振り分けの既定で、経路がない時の404",
      },
      {
        file: "src/catalog-publication.ts",
        text: "missing()",
        reason: "入口の振り分けの既定で、経路がない時の404",
      },
      {
        file: "src/draflow.ts",
        text: "missing()",
        reason: "入口の振り分けの既定で、経路がない時の404",
      },
      {
        file: "src/index.ts",
        text: "missing()",
        reason: "入口の振り分けの既定で、経路がない時の404",
      },
      {
        file: "src/module-routes.ts",
        text: "missing()",
        reason: "入口の振り分けの既定で、経路がない時の404",
      },
      {
        file: "src/oidc.ts",
        text: "missing()",
        reason: "入口の振り分けの既定で、経路がない時の404",
      },
      {
        file: "src/policies.ts",
        text: "missing()",
        reason: "入口の振り分けの既定で、経路がない時の404",
      },
      {
        file: "src/scheduled.ts",
        text: "forbidden()",
        reason: "入口の確認で経路を絞った後の既定分岐",
      },
      {
        file: "src/scim.ts",
        text: "notFound()",
        reason: "SCIMの経路の形式が不正または一致しない時の404",
      },
    ],
  },

  stop: {
    // Developer-only tools are excluded and reported with these reasons.
    excluded: [
      { pattern: "local/*-demo.mjs", reason: "開発者向けのデモ用の道具" },
      { pattern: "local/*demo.mjs", reason: "開発者向けのデモ用の道具" },
      { pattern: "local/*-fixture.mjs", reason: "開発者向けの固定データの道具" },
      { pattern: "local/fixtures.mjs", reason: "開発者向けの固定データの道具" },
      { pattern: "local/policies-fixture.mjs", reason: "開発者向けの固定データの道具" },
      { pattern: "local/phase3-catalog.mjs", reason: "開発者向けの固定データの道具" },
      { pattern: "local/benchmark*.mjs", reason: "開発者向けの計測用の道具" },
      { pattern: "local/assist-*-suite.mjs", reason: "開発者向けの評価用の道具" },
      { pattern: "local/assist-quality*.mjs", reason: "開発者向けの評価用の道具" },
      { pattern: "local/assist-trial.mjs", reason: "開発者向けの評価用の道具" },
      { pattern: "local/assist-dialog-watch.mjs", reason: "開発者向けの評価用の道具" },
      { pattern: "local/assist-dialog-comparison.mjs", reason: "開発者向けの評価用の道具" },
      { pattern: "local/assist-transport.mjs", reason: "開発者向けの評価用の道具" },
      { pattern: "local/policy-ocr/**", reason: "開発者向けのOCR評価・固定データの道具" },
      { pattern: "local/policy-language*.mjs", reason: "開発者向けの評価用の道具" },
      { pattern: "local/policy-rag*.mjs", reason: "開発者向けの評価用の道具" },
      { pattern: "local/policy-question.mjs", reason: "開発者向けの評価用の道具" },
      { pattern: "local/policy-hybrid.mjs", reason: "開発者向けの評価用の道具" },
      { pattern: "local/chat-drill.mjs", reason: "開発者向けの動作確認用の道具" },
      { pattern: "local/company-drill.mjs", reason: "開発者向けの動作確認用の道具" },
      { pattern: "local/contractor-demo.mjs", reason: "開発者向けのデモ用の道具" },
      { pattern: "local/monitor-receiver.mjs", reason: "開発者向けの試験用の受け口" },
      { pattern: "local/monitor.mjs", reason: "開発者向けの監視の見本" },
      { pattern: "local/workload.mjs", reason: "開発者向けの計測用の道具" },
      { pattern: "local/ci-verify.mjs", reason: "開発者向けの静的検査の道具" },
      { pattern: "local/case-mcp.mjs", reason: "利用者向けのMCP常駐サーバーで、停止条件を順に確かめる道具ではない" },
    ],
  },

  operations: {
    // Number of parallel groups for the entrypoint role test.
    groups: 4,
    // Public paths that cannot run in this test environment and have no guard.
    reasons: [
      {
        prefix: "/policy-ocr/",
        reason: "この試験環境にローカルOCR資産がないため404になる経路（認可の確認なし）",
      },
    ],
  },
};
