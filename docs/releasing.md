# Releasing izzy-ds

The owner's checklist for publishing izzy-ds to npm (spec §12). Nothing has been released yet: the repository is
private and the package is not on npm. The release workflow is `.github/workflows/release.yml`. It starts on a pushed
`v*` tag, and its `verify` job does nothing unless the tag is protected (`github.ref_protected`). The `publish` job
runs in the `npm-release` environment. That job is the only place in the repository with `id-token: write` and
`npm publish`, and it publishes with npm trusted publishing (OIDC). It needs no token, and provenance comes with it
automatically.

## Before the first release

These are still open. Each must be settled before the first tag is pushed.

- **The publication route.** Today the kit is served from a local registry in the tests
  (`test/helpers/local-registry.ts`), and nothing reaches the public npm registry. Publishing to npm, and making the
  repository public, which the README's `npx skills add` and `claude plugin marketplace add` lines need, are the
  owner's decision.
- **The trust digest's scope** (PR #67). `izzy-ds trust` snapshots the kit's own files and every file of its resolved
  runtime dependency closure (option B in PR #67, about 1 s per `verifyTrust`). Options A and C are lighter and leave
  more unseen. The owner decides which ships before the hook calls it on every edit.
- **The plugin hook's trust model** (issue #72). The plugin ships the skill only, and `izzy-ds hook` is still a stub.
  The owner rules on who verifies before project-installed code is loaded, and Task 21 then builds the hook.
- **GitHub Actions' billing block.** No job has run since the block began, so `release.yml` has never run, and `ci.yml`
  has no green run to tag from (step 7). The block must be lifted first.

## Once, before the first release

1. Create the GitHub environment `npm-release` (Settings → Environments). Give it required reviewers, turn on
   "Prevent self-review", and under "Deployment branches and tags" limit deployments to tags matching `v*`.
2. Add a tag ruleset that protects `v*` (Settings → Rules → Rulesets, target: tags). Without it,
   `github.ref_protected` is false and the `verify` job skips, so nothing publishes.
3. Publish the first release by hand from a clean checkout of its tag (spec §12): `npm ci`, `npm run build`,
   `node scripts/write-native-manifest.mjs`, `node scripts/write-native-manifest.mjs --check`, then `npm publish`.
   A trusted publisher can only be configured on a package that already exists on npm.
4. On npmjs.com, add the trusted publisher to the package: owner `IZZY-Agency`, repository `izzy-ds`, workflow
   filename `release.yml`, environment `npm-release`. A new trusted publisher must complete its first publish within
   2 days, or it expires and has to be created again.
5. In the package's settings, set publishing access to "Require two-factor authentication and disallow tokens".

## Every release

6. Bump the version in `package.json`, `plugins/izzy-ds/.claude-plugin/plugin.json` and `README.md` together, in one
   commit. `node scripts/check-release-version.mjs v<version>` exits 1 unless all three agree with the tag.
7. Tag only a commit of `main` whose `ci.yml` run is green. The rendered and end-to-end tests run only in `ci.yml`'s
   `web` and `example-web` jobs, and the release workflow does not repeat them: its `verify` job runs the default
   suite only (`npm test`, which leaves out `*.slow.test.ts`). Check with `gh run list --commit <sha>`.
8. Push the tag `v<version>`. The workflow verifies it, waits for a reviewer's approval in `npm-release`, then builds,
   writes and checks `native-dist/manifest.json` and publishes.

## What the publish job does

In order: install, build, download every native artifact (`native-*.tar`, from Plans 5 and 6's `native-<platform>`
jobs; none in 0.1), unpack each into `native-dist/<platform>/`, write `native-dist/manifest.json`, check it, and
publish. The manifest is generated at release time and is never committed: `/native-dist` is in `.gitignore`, and
`native-dist` is in `package.json`'s `files`. With no native job yet, it is `{ "version": 1, "files": {} }`.
