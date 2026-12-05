# Releasing izzy-ds

The owner's checklist for publishing izzy-ds to npm (spec §12). Nothing has been released yet: the repository is
private and the package is not on npm. The release workflow is `.github/workflows/release.yml`. It starts on a pushed
`v*` tag and runs three jobs, each needing the one before it:

- `verify` does nothing unless the tag is protected (`github.ref_protected`). It checks the version, that the tagged
  commit is on `main`, and that `ci.yml` passed on `main` for that exact commit.
- `pack` builds, typechecks and tests the tagged commit, writes and checks the native manifest, packs one tarball,
  checks what is in it, installs it into a scratch project and smoke-tests it, then hands the tarball and its sha256 to
  `publish`. It has no `id-token` and no environment.
- `publish` runs in the `npm-release` environment. It is the only job with `id-token: write` and `npm publish`, and it
  runs no code from the repository: no checkout, no install, no build. It downloads the tarball `pack` tested, checks
  its sha256 and publishes it with npm trusted publishing (OIDC), with no token.

Releases are plain releases only: a tag is `v<major>.<minor>.<patch>` with no leading zeros, and the version check
refuses a prerelease or build metadata.

## Before the first release

These are still open. Each must be settled before the first tag is pushed.

- **The publication route.** Today the kit is served from a local registry in the tests
  (`test/helpers/local-registry.ts`), and nothing reaches the public npm registry. Publishing to npm, and making the
  repository public, which the README's `npx skills add` and `claude plugin marketplace add` lines need, are the
  owner's decision.
- **The repository must be public before provenance can be promised.** npm generates provenance only for a public
  package published by trusted publishing from a public repository; it is not supported for private repositories, even
  when the package is public. On GitHub Free, Pro and Team, an environment's required reviewers, and the setting that
  stops administrators from bypassing its rules, are available only for public repositories. Making it public is the
  owner's switch.
- **The trust digest's scope** (PR #67). `izzy-ds trust` snapshots the kit's own files and every file of its resolved
  runtime dependency closure (option B in PR #67, about 1 s per `verifyTrust`). Options A and C are lighter and leave
  more unseen. The owner decides which ships before the hook calls it on every edit.
- **The plugin hook's trust model** (issue #72). The plugin ships the skill only, and `izzy-ds hook` is still a stub.
  The owner rules on who verifies before project-installed code is loaded, and Task 21 then builds the hook.
- **GitHub Actions' billing block.** No job has run since the block began, so `release.yml` has never run. `verify`
  fails closed while `ci.yml` has no successful run on `main` for the tagged commit, which is the case for every commit
  while the block lasts. The block must be lifted first.

## Once, before the first release

1. **Tag ruleset.** Settings → Rules → Rulesets → New tag ruleset, targeting tags matching `v*`, with "Restrict
   creations", "Restrict updates" and "Restrict deletions" on, and only the release owners in its bypass list. Only
   they can then create, move or delete a `v*` tag. The ruleset is also what makes `github.ref_protected` true; without
   it `verify` skips, and so does every job after it.
2. **Environment `npm-release`.** Settings → Environments → New environment:
   - required reviewers (the release owners), with "Prevent self-review" on, so whoever pushed the tag can't approve
     its publish;
   - "Deployment branches and tags": selected tags only, the pattern `v*`;
   - "Allow administrators to bypass configured protection rules" off.
3. **The first release by hand.** A trusted publisher can only be configured for a package that already exists on npm,
   so the first version is published by hand, in this order. Each step must pass before the next.
   1. Pick the commit on `main` and check that `ci.yml` passed on `main` for exactly that commit (the same query
      `verify` makes; it must print `success`):
      `gh api "repos/IZZY-Agency/izzy-ds/actions/workflows/ci.yml/runs?head_sha=<sha>&event=push&branch=main&per_page=1" --jq '.workflow_runs[0].conclusion'`
   2. In a clean clone checked out at that commit: `npm ci`, `npm run typecheck`, `npm run build`, `npm test`, then
      `node scripts/check-release-version.mjs v<version>`.
   3. `node scripts/write-native-manifest.mjs`, `node scripts/write-native-manifest.mjs --check`, then
      `npm pack --json --pack-destination <dir> > pack.json` and `node scripts/check-packed.mjs pack.json`. Inspect the
      tarball (`tar -tzf <dir>/izzy-ds-<version>.tgz`): `package/native-dist/manifest.json` is there and nothing outside
      `package.json`'s `files`.
   4. Push the tag `v<version>` on that commit. It starts `release.yml`. **Do not approve its `npm-release`
      deployment; cancel the run** (`gh run cancel <run id>`): no trusted publisher exists yet, so its `publish` job
      can't publish.
   5. Publish the inspected tarball by hand, with your two-factor challenge: `npm publish <dir>/izzy-ds-<version>.tgz`.
      This version has no provenance.
4. **Trusted publisher, when the second release is ready to tag.** On npmjs.com, in the package's settings, add the
   trusted publisher: GitHub Actions, owner `IZZY-Agency`, repository `izzy-ds`, workflow filename `release.yml`,
   environment `npm-release`. A new trusted publisher must complete its first publish within 2 days, or it expires and
   has to be deleted and created again, so add it only when the next tag is ready, and push that tag the same day.
   npm compares `package.json`'s `repository.url` with the repository the workflow runs in, exactly; it is
   `git+https://github.com/IZZY-Agency/izzy-ds.git`.
5. **Publishing access.** In the package's settings, set it to "Require two-factor authentication and disallow tokens".

## Every release

1. **Bump the version in four places, in one commit**, to `<version>`:
   - `package.json`'s `version` (with `package-lock.json`'s two root entries: `npm version <version> --no-git-tag-version`
     changes both and nothing else);
   - `compat.json`'s `izzyDs`;
   - `plugins/izzy-ds/.claude-plugin/plugin.json`'s `version`;
   - the `## Install` section of `README.md`: the `npx --prefix=/ izzy-ds@<version> init` command and the
     `claude plugin marketplace add IZZY-Agency/izzy-ds@v<version>` line. At the first release, also replace its
     first sentence, which says izzy-ds is not published yet.

   `node scripts/check-release-version.mjs v<version>` exits 1, naming each place left behind, unless all four agree
   with the tag.
2. Merge it to `main` and wait for that commit's `ci.yml` run to pass. The rendered and end-to-end tests run only in
   `ci.yml`'s `web` and `example-web` jobs; `pack` runs the default suite (`npm test`, which leaves out
   `*.slow.test.ts`).
3. Push the tag `v<version>` on that commit.
4. **Before approving the `npm-release` deployment**, the reviewer checks, for the run's commit:
   - it is on `main`: `git merge-base --is-ancestor <sha> origin/main` exits 0;
   - its `ci.yml` run on `main` passed (the query in step 3.1 above prints `success`);
   - `release.yml` at that commit is identical to `main`'s: `git diff --exit-code origin/main <sha> -- .github/workflows/release.yml`
     exits 0. A tag's own workflow can't be the authority over itself, so this check is the reviewer's, not the
     workflow's.
   - `verify` and `pack` passed in this run.

Release runs queue (`concurrency: queue: max`): a run that arrives while another release run is in progress waits,
in order, up to 100 pending runs, and no pending run is cancelled. Each run still needs its own approval.

## What the jobs do

**`verify`** (permissions `contents: read`, `actions: read`): checks out the tag with its history, runs
`scripts/check-release-version.mjs`, checks that the tagged commit is an ancestor of `origin/main`, and asks the
Actions API for `ci.yml`'s run on `main` for exactly that commit. Anything but `success`, including no run at all,
fails the job.

**Native jobs** (none in 0.1; Plans 5 and 6 add `native-ios` and `native-android`). Each one `needs: verify`, has
`permissions: { contents: read }` and no `id-token`, environment or `npm publish`, and never writes
`native-dist/manifest.json`. It fills `native-dist/<platform>/`, packs it with
`tar --format=ustar -cf native-<platform>.tar native-dist/<platform>` (`COPYFILE_DISABLE=1` before it on macOS, so
no AppleDouble files go in), and uploads that one file with `archive: false` and `if-no-files-found: error`. Its id is
added to `pack.needs`. `scripts/unpack-native.mjs` reads only POSIX ustar headers: a path longer than ustar's
prefix (155 bytes) and name (100 bytes) can't ship, and pax or GNU long-name headers are refused.

**`pack`** (permissions `contents: read`): checks out the tag, `npm ci`, typecheck, build, `npm test`; downloads every
`native-*.tar`, unpacks each through `scripts/unpack-native.mjs` (only regular files and folders under
`native-dist/<platform>/` for the platform in the archive's name; links, absolute paths, `..`, duplicates and any
other member type refused); writes `native-dist/manifest.json` and checks it; `npm pack`, then
`scripts/check-packed.mjs` (the manifest and every native file it lists are in the tarball, nothing outside
`package.json`'s `files`); installs the tarball into a scratch project with `--ignore-scripts` and checks that
`izzy-ds --version` prints the tag's version and that the kit's own reader accepts the installed manifest; uploads the
tarball and gives its sha256 as a job output.

**`publish`**: sets up Node with the npm registry and no cache, downloads the tarball by name, checks its sha256
against `pack`'s output, and runs `npm publish <tarball> --ignore-scripts`. npm reads `repository` from the
`package.json` inside the tarball.

The manifest is generated at release time and is never committed: `/native-dist` is in `.gitignore`, and
`native-dist` is in `package.json`'s `files`. With no native job yet, it is `{ "version": 1, "files": {} }`.
