# Draflow editor bundle

`public/vendor/draflow-editor.js` is the official Draflow workflow editor,
built unchanged from upstream commit
[`fe7a0184328546b2abe9289397d76e196dcf5480`](https://github.com/TommyKammy/Draflow/tree/fe7a0184328546b2abe9289397d76e196dcf5480)
(tree `79d685753a328138370ae481c778e2a2578b9628`).

The bundle is a single minified browser ESM with exactly one runtime export:

```js
import { createWorkflowEditor } from './vendor/draflow-editor.js';

const editor = createWorkflowEditor(host, {
  workflow,   // plain Workflow object
  nodeTypes,  // custom NodeType objects
});
```

The host owns the standard/custom node set. No standard nodes are bundled.
This is the official `packages/element/src/index.ts` function API; the
`packages/element/src/define.ts` custom-element entry is not included, so
importing the bundle does not register `draflow-editor`. Workspace imports
resolve through the upstream `draflow-source` export condition:
`packages/core/src/index.ts` is bundled, while the type-only
`packages/storage/src/index.ts` import is erased at runtime.

## Artifact

| Property | Value |
| --- | --- |
| Path | `public/vendor/draflow-editor.js` |
| Format | Browser ESM, minified, ES2023 target |
| Export | `createWorkflowEditor` (named, function) |
| SHA-256 | `c47d32799944426bf7e7738736e15277f4cc59be155881e8a2c8a6f9d1c73ad9` |
| Raw bytes | `242841` |
| Gzip bytes | `77488` (zlib level 9) |
| Gzip SHA-256 | `c72db6db7d631f78ec01a75d5f613701b80a37b05bba279ecaeedc8a85081875` |
| License | MIT, see `vendor/draflow-editor/LICENSE` |

The artifact has no external/module imports, no CDN request, no Worker or
`worker_threads` reference, and no source map. The fixed banner records the
upstream revision and MIT license. Machine-readable provenance and all hashes
are in `vendor/draflow-editor/provenance.json`.

## Reproducible build

Use the repository's existing local esbuild (`0.28.2`); do not install another
copy. Node 24 or newer and `git` are required. No runtime or tool dependency is
added, and `package.json` is not modified.

The build requires the pinned upstream checkout and has no default path. Pass it
with `--upstream /path/to/Draflow` or the `DRAFLOW_UPSTREAM` environment
variable (the command-line option wins when both are set). Run `--help` for
usage.

```sh
node vendor/draflow-editor/build.mjs --upstream /path/to/Draflow
node vendor/draflow-editor/build.mjs --check --upstream /path/to/Draflow

DRAFLOW_UPSTREAM=/path/to/Draflow node vendor/draflow-editor/build.mjs --check
node vendor/draflow-editor/verify.mjs
```

The build reads that checkout read-only and writes only the artifact,
`provenance.json`, and `LICENSE` under `vendor/draflow-editor/`.

Before bundling, the script verifies:

- `HEAD` is exactly the pinned revision and its tree is exactly the pinned tree.
- The tracked upstream tree is clean.
- `packages/element`, `packages/core`, and `packages/storage` contain no
  untracked or modified files.
- Every esbuild input is inside those packages and is tracked at the pinned
  revision, so an unchecked file cannot enter the bundle.
- The upstream root `LICENSE` is MIT and is copied byte-for-byte.

It then bundles `packages/element/src/index.ts` with esbuild, asserts that the
result has no external imports and exactly the `createWorkflowEditor` export,
and computes the raw/gzip sizes and SHA-256 values. `--check` rebuilds from the
pinned source and fails unless the checked-in artifact, provenance, and license
are byte-identical. `verify.mjs` checks the artifact and metadata without
needing the upstream checkout.

## License

Draflow is MIT licensed. The upstream license text is preserved verbatim in
[`LICENSE`](./LICENSE), and the artifact banner carries the copyright and
license notice.
