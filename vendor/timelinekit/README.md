# TimelineKit vendored browser bundle

This directory records how SURF's ticket detail gets the read-only
conversation timeline without adding an npm dependency.

## Origin

Release: [v0.5.1](https://github.com/TommyKammy/TimelineKit/releases/tag/v0.5.1)

- Upstream: <https://github.com/TommyKammy/TimelineKit>
- Pinned revision: `4f3e1981aa61fb4522462a0e99b44860e8bb704e`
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
- Current artifact: 131,150 bytes, SHA-256
  `a7d4e443f37e5fb6e96fbcf8537e3f1be589f93d4894e8a4e4798ac3f83e3295`.
- It is loaded with a dynamic `import()` only when the user first switches the
  ticket conversation to the timeline. It makes no network requests; the
  provider reads the already-authorized replies held in the page.
- The build script prints the byte count and SHA-256 after a rebuild; compare
  them with this record.

## Rebuild

```sh
git clone https://github.com/TommyKammy/TimelineKit.git /tmp/TimelineKit
git -C /tmp/TimelineKit checkout 4f3e1981aa61fb4522462a0e99b44860e8bb704e
node vendor/timelinekit/build.mjs /tmp/TimelineKit
```

The script uses the SURF development dependency `esbuild` (0.28.2) and refuses
a different upstream revision unless `ALLOW_OTHER_TIMELINEKIT_REVISION=1` is
set for an intentional review build.
