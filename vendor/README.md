# SURF embedded components

| Component | Release | SURF integration |
| --- | --- | --- |
| TimelineKit | [v0.5.1](https://github.com/TommyKammy/TimelineKit/releases/tag/v0.5.1) | [Ticket conversation timeline](timelinekit/README.md) |
| Draflow | [v0.1.0 Developer Preview](https://github.com/TommyKammy/Draflow/releases/tag/v0.1.0) | [Approval canvas](draflow-editor/README.md), approval rules, [automation editor and runtime](draflow-automation/README.md) |
| Nobita | [v0.1.0](https://github.com/TommyKammy/Nobita/releases/tag/v0.1.0) | [Knowledge editor](nobita/README.md) |

## Draflow Rules distribution

SURF imports `@draflow/rules/state` from the official `draflow-rules-0.1.0.tgz` release asset.
The editor and automation bundles use the same [release revision](https://github.com/TommyKammy/Draflow/tree/028e57c57e24d353c4fbacc8ab1ecc95be6c8997).
The archive includes the MIT license, source and compiled package. Its SHA-256 is
`857e6205d311cdfdd7dfa71b21a7b9ef0b5491c7a345bf301ce22678a06969f0`.
The SHA-512 integrity in `package-lock.json` distinguishes this release from earlier local builds with the same package version.

To verify the archive, download the release as described in [Draflow Automation](draflow-automation/README.md)
and compare the verified asset with `vendor/draflow-rules-0.1.0.tgz`. After installing dependencies, run
`npm run build` and `node --test test/workflow-runtime.test.mjs test/catalog*.test.mjs test/draflow.test.mjs test/vendor-editors.test.mjs`.
