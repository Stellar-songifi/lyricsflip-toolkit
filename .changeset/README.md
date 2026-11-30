# Changesets

Every change to a published package (`@lyricsflip-toolkit/sdk`, `@lyricsflip-toolkit/server`) needs
a changeset: run `npm run changeset`, pick the packages and bump type, and commit the file it writes.

To release:

1. On a branch, run `npm run version-packages`. It bumps the versions, writes each package's
   `CHANGELOG.md` and removes the consumed changesets. Merge that.
2. Tag the merge commit `v<anything>` (e.g. `v0.2.0`) and push the tag. The `publish` workflow builds,
   tests and publishes every package version that isn't on npm yet, with provenance.

The workflow needs an `NPM_TOKEN` repository secret allowed to publish to the `@lyricsflip-toolkit`
npm organisation.
