# Draflow Rules distribution

SURF uses the public `@draflow/rules/state` export from `@draflow/rules` 0.1.0, built from upstream commit [fe7a0184328546b2abe9289397d76e196dcf5480](https://github.com/TommyKammy/Draflow/tree/fe7a0184328546b2abe9289397d76e196dcf5480/packages/rules). The npm registry does not carry this distribution. The tarball includes the upstream MIT license and TypeScript source. No upstream source changes are included. The archive integrity is pinned in `package-lock.json`.

To rebuild for review, check out the pinned revision, compile `packages/rules/tsconfig.json` with TypeScript 7.0.2, copy the upstream `LICENSE` into `packages/rules/`, and run `npm pack ./packages/rules --ignore-scripts` from the upstream checkout. Review the package contents and rerun the SURF tests before replacing the archive or updating the lockfile.
