# Nobita local vendor (KB personal drafts)

This directory contains the exact core + element sources used by the optional
rich editor in a personal KB draft. The SURF application still stores only the
existing Markdown `body`; Nobita is not added to the server or D1 schema.

## Origin

Release: [v0.1.0](https://github.com/TommyKammy/Nobita/releases/tag/v0.1.0)

- Upstream: <https://github.com/TommyKammy/Nobita>
- Commit: `a834d3b4c73e804751e0531b3e4a947e0310b5f4`
- Packages: `@nobita/core@0.1.0`, `@nobita/element@0.1.0`
- License: MIT, Copyright (c) 2026 Tomoaki Kawada
- License text: [`LICENSE`](./LICENSE), also embedded in the built bundle banner.
- Upstream source snapshot: [`upstream/`](./upstream)
- Snapshot checksums: [`upstream/SHA256SUMS`](./upstream/SHA256SUMS)

The snapshot is a byte-for-byte copy of `packages/core/src`,
`packages/element/src`, both package manifests and the upstream `LICENSE` at
the pinned commit. No source file was edited. The bundle is built from that
snapshot; it does not read the upstream /tmp checkout or the network.

## Build / reproduce

Run the build from the SURF repository using its installed esbuild.

```sh
node vendor/nobita/build.mjs
```

That writes:

- `public/vendor/nobita/nobita.js` — browser ESM bundle (element + core + Japanese dictionary)
- `public/vendor/nobita/manifest.json` — commit, tool version, input list, byte size and SHA-256

Current artifact: see `manifest.json` (`artifact.sha256`).

To refresh the snapshot from a clean upstream checkout:

```sh
git clone https://github.com/TommyKammy/Nobita.git /tmp/Nobita-vendor
git -C /tmp/Nobita-vendor checkout a834d3b4c73e804751e0531b3e4a947e0310b5f4
rm -rf vendor/nobita/upstream
mkdir -p vendor/nobita/upstream/packages/core vendor/nobita/upstream/packages/element
cp -a /tmp/Nobita-vendor/packages/core/src vendor/nobita/upstream/packages/core/
cp -a /tmp/Nobita-vendor/packages/core/package.json vendor/nobita/upstream/packages/core/
cp -a /tmp/Nobita-vendor/packages/element/src vendor/nobita/upstream/packages/element/
cp -a /tmp/Nobita-vendor/packages/element/package.json vendor/nobita/upstream/packages/element/
cp -a /tmp/Nobita-vendor/LICENSE vendor/nobita/upstream/LICENSE
cp -a /tmp/Nobita-vendor/LICENSE vendor/nobita/LICENSE
(cd vendor/nobita/upstream && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)
node vendor/nobita/build.mjs
```

## Public API surface used

Only package entry points are used by `public/nobita-draft.js`:

- `createEditor` from `@nobita/element`
- `createDoc`, `docToJSON`, `markdownToBlocks`, `blocksToMarkdown` from `@nobita/core`
- `ja` from `@nobita/element/locales/ja`

No internal editor modules, menus, block views or collaboration adapters are
imported. The bundle exposes those same public exports for the host.

## Integration safety policy

`public/nobita-draft.js` only opens the rich editor when the draft's Markdown
is already byte-stable through `markdownToBlocks` → `blocksToMarkdown`, after
aligning the single trailing LF added by the converter with the original
trailing-LF convention. Author blank lines, CRLF, HTML, merged table cells,
unsupported blocks/marks and other normalizing conversions are treated as
unsafe: the original textarea stays visible, no editor is created, and the
reasons are shown. Untouched originals are never rewritten. Rich-only edits
that cannot be represented in Markdown require an explicit confirmation before
the textarea is changed, and the existing D1 save/version/conflict path is
unchanged.

## CSP / browser notes

Nobita installs its shadow-root styles with `adoptedStyleSheets` when the
browser supports constructable stylesheets. SURF keeps
`style-src 'self'` unchanged. A Chrome headless smoke test with the production
CSP mounted the editor and reported zero `securitypolicyviolation` events; the
same smoke test verified that an unsafe draft left the textarea untouched and
showed only the refusal reasons.
The vendor does not load external fonts, scripts, images or CDNs. Host media
URLs are restricted to same-origin by the integration.

