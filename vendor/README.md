# SURF embedded components

SURF installs the published npm packages below with exact versions. The browser
bundles are built only from their public package entry points; the
`draflow-source` and `nobita-source` export conditions are never used.

| Package | Version | Used by | License |
| --- | --- | --- | --- |
| `@draflow/rules` | 0.1.0 | Server rule validation in `src/workflow-runtime.ts` | MIT |
| `@draflow/automation` | 0.1.0 | Server automation runtime in `src/draflow*.ts` | MIT |
| `@draflow/element` | 0.1.0 | `public/vendor/draflow-editor.js` (`createWorkflowEditor`) | MIT |
| `@draflow/automation-editor` | 0.1.0 | `public/vendor/draflow-automation.js` (all exports) | MIT |
| `@nobita-editor/core` | 0.2.0 | `public/vendor/nobita/nobita.js` (document and Markdown conversion) | MIT |
| `@nobita-editor/element` | 0.2.0 | `public/vendor/nobita/nobita.js` (editor UI and `ja` dictionary) | MIT |
| `@timemachinekit/core` | 0.8.1 | `public/vendor/timemachinekit/timemachinekit.js` (timeline core and controller) | MIT |
| `@timemachinekit/element` | 0.8.1 | `public/vendor/timemachinekit/timemachinekit.js` (`createTimeline` and `ja` dictionary) | MIT |

The full upstream MIT license text for each component family is kept unchanged
in `public/vendor/licenses/draflow.txt`, `public/vendor/licenses/nobita.txt`, and
`public/vendor/licenses/timemachinekit.txt`.

## Browser outputs

| Output | Exports | Target |
| --- | --- | --- |
| `public/vendor/draflow-editor.js` | `createWorkflowEditor` | es2023 |
| `public/vendor/draflow-automation.js` | `defineAutomationEditor`, `openAutomationHistory`, `openAutomationTrial` | es2023 |
| `public/vendor/nobita/nobita.js` | `createEditor`, `NobitaEditor`, `createDoc`, `docToJSON`, `markdownToBlocks`, `blocksToMarkdown`, `ja` | es2022 |
| `public/vendor/timemachinekit/timemachinekit.js` | `createTimeline`, `ja` | es2022 |

Every output is a browser ESM bundle with esbuild (`bundle`, `minify`,
`charset: utf8`), no external imports, and no source map. Each file starts with a
banner containing the component name, version, MIT license, and copyright.
`vendor/manifest.json` records the esbuild version and, for each output, its
path, byte count, SHA-256, exported names, and the name, version, and lockfile
integrity of every bundled package (including transitive packages). The
TimeMachineKit output has one change from the published code: version 0.8.1 still
writes a mount attribute with the component's former name, and the build renames
it to `data-timemachinekit-mount`. The build stops if that attribute does not
appear exactly once, so the rename is reviewed at the next upgrade.

## Rebuild

```sh
npm ci
node vendor/build.mjs
```

Before building, the script checks that every expected package version matches
`package.json` and `package-lock.json`, that lockfile entries resolve from
`https://registry.npmjs.org/` and carry an integrity hash, and that the three
static CSP style hashes in `src/index.ts` match the published
`@draflow/automation-editor` styles.

## Verify

```sh
node vendor/build.mjs --check
npm run check
npm run ci:verify
```

`--check` rebuilds everything in a temporary directory without network access or
file writes, then requires every shipped bundle, `vendor/manifest.json`, and every
license file to match byte-for-byte. It also fails if the CSP style hashes do not
match.

## Upgrading a component

1. Change the exact version in `package.json` for the package and its related
   packages (`dependencies` for server packages, `devDependencies` for build
   inputs) and in `TARGETS` in `vendor/build.mjs`.
2. Install with `npm install -E --ignore-scripts <name>@<version>` for each
   package, keeping all other lockfile versions unchanged.
3. Read the package README and type declarations, then adjust the SURF caller
   and bundle exports if the public contract changed.
4. Run `node vendor/build.mjs` to regenerate the bundles, manifest, and licenses.
5. Run `node vendor/build.mjs --check`, `npm run build`, `npm run check`, and the
   related vendor, timeline, knowledge, and Draflow tests.
