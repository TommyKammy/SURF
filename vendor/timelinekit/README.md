# TimelineKit vendored browser bundle

This directory records how SURF's ticket detail gets the read-only
conversation timeline without adding an npm dependency.

## Origin

- Upstream: <https://github.com/TommyKammy/TimelineKit>
- Pinned revision: `c6474ddcd1315f4c4aefc330a5298e052a757c59`
- License: MIT (see `public/vendor/timelinekit/LICENSE`)
- Used public surface: `createTimeline` from `@timelinekit/element` and the
  `ja` dictionary from `@timelinekit/element/locales/ja`.

The upstream tree is used unmodified. The bundle is built directly from
`packages/element/src/index.ts` and `packages/element/src/locales/ja.ts`; the
workspace-only `@timelinekit/core` imports are resolved to the same checkout's
`packages/core/src` by esbuild aliases. No `node_modules` install in the
TimelineKit checkout is required.

## Artifact

- `public/vendor/timelinekit/timelinekit.js`
- Format: browser ESM, minified, no external imports, no third-party runtime
  dependencies.
- Current artifact: 130,974 bytes, SHA-256
  `9aa8c0dba56ae950fbb146188d61181139e77f60fd486822b0793ff7b6326032`.
- It is loaded with a dynamic `import()` only when the user first switches the
  ticket conversation to the timeline. It makes no network requests; the
  provider reads the already-authorized replies held in the page.
- The build script prints the byte count and SHA-256 after a rebuild; compare
  them with this record.

## Rebuild

```sh
git clone https://github.com/TommyKammy/TimelineKit.git /tmp/TimelineKit
git -C /tmp/TimelineKit checkout c6474ddcd1315f4c4aefc330a5298e052a757c59
node vendor/timelinekit/build.mjs /tmp/TimelineKit
```

The script uses the SURF development dependency `esbuild` (0.28.2) and refuses
a different upstream revision unless `ALLOW_OTHER_TIMELINEKIT_REVISION=1` is
set for an intentional review build.
