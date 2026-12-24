# Releasing izzy-ds

The owner's checklist for publishing izzy-ds to npm (spec §12). The release workflow is
`.github/workflows/release.yml`. It starts on a pushed `v*` tag and runs five jobs, of which none starts
unless `verify` passed:

- `verify` does nothing unless the tag is protected (`github.ref_protected`). It checks the version, that the tagged
  commit is on `main`, and that `ci.yml` passed on `main` for that exact commit.
- `native-android` builds what the package ships for Android (the two detekt rules JARs; the Gradle kit, as source; the
  pinned tool list) and hands it on as one archive. It can only read the repository. `pack` waits for it.
- `native-ios` does the same on a Mac for iOS (the Swift checker for both architectures, its rules, and the test kit, as
  source), and verifies there what only a Mac can: that the checker's signature holds and that both halves run. `pack`
  waits for it too, and takes only the checker with the digest it gave.
- `pack` builds, typechecks and tests the tagged commit, unpacks and checks the two native archives (a missing or
  incomplete one fails the release), writes and checks the native manifest, packs one tarball, checks what is in it,
  installs it into a scratch project and smoke-tests it, then hands the tarball and its sha256 to `publish`. It has
  no `id-token` and no environment.
- `publish` runs in the `npm-release` environment. It is the only job with `id-token: write` and `npm publish`, and it
  runs no code from the repository: no checkout, no install, no build. It downloads the tarball `pack` tested, checks
  its sha256 and publishes it with npm trusted publishing (OIDC), with no token.

Releases are plain releases only: a tag is `v<major>.<minor>.<patch>` with no leading zeros, and the version check
refuses a prerelease or build metadata.

## Before the first release

These are still open. Each must be settled before the first tag is pushed.

- **Not published yet.** Nothing has been released: izzy-ds is not on npm. Remove this item once the first version is on
  npm.
- **The publication route.** Today the kit is served from a local registry in the tests
  (`test/helpers/local-registry.ts`), and nothing reaches the public npm registry. Publishing to npm is the owner's
  decision. The repository is public, which the README's `npx skills add` and `claude plugin marketplace add` lines
  need.
- **The repository must stay public for provenance.** npm generates provenance only for a public package published by
  trusted publishing from a public repository; it is not supported for private repositories, even when the package is
  public. On GitHub Free, Pro and Team, an environment's required reviewers, and the setting that stops administrators
  from bypassing its rules, are available only for public repositories. The repository is public now, so both are
  available. Its visibility is the owner's switch.
- **The trust digest's scope** (PR #67). `izzy-ds trust` snapshots the kit's own files and every file of its resolved
  runtime dependency closure (option B in PR #67, about 1 s per `verifyTrust`). Options A and C are lighter and leave
  more unseen. The owner decides which ships before the hook calls it on every edit.
- **The plugin hook's trust model** (issue #72). The plugin ships the skill only, and `izzy-ds hook` is still a stub.
  The owner rules on who verifies before project-installed code is loaded, and Task 21 then builds the hook.
- **`release.yml` has never run.** GitHub Actions runs for this repository: on 2026-12-23 the jobs of `ci.yml` ran on
  every push and pull request, on Linux and on GitHub's Mac. But no `v*` tag has been pushed, so nothing of the release
  workflow itself has run yet; "What the first release proves" below lists what that leaves open.

## Once, before the first release

1. **Tag ruleset.** Settings → Rules → Rulesets → New tag ruleset, targeting tags matching `v*`, with "Restrict
   creations", "Restrict updates" and "Restrict deletions" on, and only the release owners in its bypass list. Only
   they can then create, move or delete a `v*` tag. The ruleset is also what makes `github.ref_protected` true; without
   it `verify` skips, and so does every job after it.
2. **Environment `npm-release`.** Settings → Environments → New environment:
   - required reviewers: the release owners;
   - "Prevent self-review": **on only while there are at least two release owners.** With it on, whoever starts a
     deployment can't approve it, even as a required reviewer, and the tag's pusher is the one who starts it; with
     administrators' bypass off as well, a single owner's run would wait with nobody able to approve it. So with one
     release owner, as today, leave it off. The rule then not in force is the second person: the owner who pushes a
     tag approves its own publish, so one person's account, or one person's mistake, is enough to publish a version,
     and the approval is a pause for the checklist in "Every release", not a second review. Turn it on as soon as a
     second release owner is added;
   - "Deployment branches and tags": selected tags only, the pattern `v*`;
   - "Allow administrators to bypass configured protection rules" off.
3. **The first release by hand.** A trusted publisher can only be configured for a package that already exists on npm,
   so the first version is published by hand, from the tarball the release workflow's `pack` job built and tested. It
   needs steps 1 and 2 done. In this order; each
   step must pass before the next, and where this list says "not confirmed", GitHub's documentation does not settle
   the step: if it fails, stop and do not publish anything else instead.
   1. Pick the commit on `main` and check that `ci.yml` passed on `main` for exactly that commit, with the query
      `verify` makes:
      `gh api "repos/IZZY-Agency/izzy-ds/actions/workflows/ci.yml/runs?head_sha=<sha>&event=push&branch=main&per_page=1" --jq '.workflow_runs[0] // {} | "\(.status // "none") \(.conclusion // "none")"'`
      It must print `completed success`. `none none` means there is no push run of `ci.yml` on `main` for that commit;
      `completed <conclusion>` means the run ended otherwise (`failure`, `cancelled`, …); any other first word is the
      status of a run that has not finished (`queued`, `in_progress`, …): wait and ask again. The query reads the
      first run the list returns, taken as the newest: GitHub's documentation does not state that list's order, so
      this rests on there being one push run of `ci.yml` per commit on `main` (a re-run is the same run, with a newer
      attempt).
   2. Push the tag `v<version>` on that commit. It starts `release.yml`. Wait until `verify` and `pack` have passed and
      `publish` is waiting for the `npm-release` deployment. **Do not approve it**: no trusted publisher exists yet.
      Note the run's id (`gh run list --workflow release.yml --limit 1`).
   3. Download the tarball `pack` uploaded, by its artifact id. A run that was started again can hold a tarball of each
      attempt under the same name, so a name does not say which one you get. `pack`'s last step writes the id into the
      job's summary, on the run's page: `izzy-ds-<version>.tgz`, the attempt that packed it, the artifact id and the
      sha256. The waiting `publish` uses the newest `pack`: with more than one line, take the one of the highest attempt (an
      attempt that ran only the failed jobs may show none; then look at the page of the attempt before it). Then
      `gh api repos/IZZY-Agency/izzy-ds/actions/artifacts/<id>/zip > <dir>/izzy-ds-<version>.tgz`. The artifact is
      the tarball itself, uploaded with `archive: false`, so its name is the file's name, and the endpoint gives the file
      and no zip, whatever its address says. `gh run download` can't fetch it: it expects a zip and stops with "not a
      valid zip file" (both observed on 2026-12-23 with a `native-ios.tar` of `ci.yml`). Not confirmed: that the summary
      can be read and an artifact downloaded while their run is still waiting on an environment. If either fails
      while the run waits, cancel the run first (step 6) and go on then: GitHub keeps a run's artifacts for the
      repository's retention period (90 days by default); that this holds for an artifact uploaded before the run was
      cancelled is not confirmed either.
   4. Check the tarball's sha256. `shasum -a 256 <dir>/izzy-ds-<version>.tgz` must print the sha256 of that line of the
      summary: `pack` took it right after `npm pack`, and checked just before the upload that the file still had it. The
      artifact's `digest`, the SHA-256 that `actions/upload-artifact` computed of what it uploaded, must be the same:
      `gh api repos/IZZY-Agency/izzy-ds/actions/artifacts/<id> --jq .digest`, with the same id, prints `sha256:<hex>`.
      The digest of an artifact uploaded with `archive: false` is the file's own sha256 (observed on 2026-12-23 with the
      same `native-ios.tar`); if any two of the three differ, stop.
   5. Inspect the tarball (`tar -tzf <dir>/izzy-ds-<version>.tgz`): `package/native-dist/manifest.json` is there and
      nothing outside `package.json`'s `files`.
   6. Cancel the run, so nobody can approve its `publish` later: `gh run cancel <run id>` (if step 3 did not already).
   7. Publish that file by hand, with your two-factor challenge:
      `npm publish <dir>/izzy-ds-<version>.tgz --ignore-scripts --registry https://registry.npmjs.org --tag latest`.
      This version has no provenance.
4. **Trusted publisher, when the second release is ready to tag.** On npmjs.com, in the package's settings, add the
   trusted publisher: GitHub Actions, owner `IZZY-Agency`, repository `izzy-ds`, workflow filename `release.yml`,
   environment `npm-release`. Under "Allowed actions", allow direct publishing with `npm publish` (the `npm trust`
   command's `--allow-publish`): `npm stage publish` is always allowed, but `publish` runs `npm publish`, which a
   publisher allowed to stage only can't do. Leave `npm dist-tag` off; the workflow runs no `npm dist-tag`. npm
   recommends allowing staged publishing only, where a maintainer then approves each staged version with two-factor
   authentication; this workflow publishes directly, and moving it to staged publishing would be a change to
   `release.yml`. A new trusted publisher must complete its first publish within 2 days, or it expires and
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
   `ci.yml`: its `web` and `example-web` jobs, `android-kit`, `android-native` and `android-example` for Android, and
   `ios-checker`, `ios-testkit` and `macos-suites` for iOS, on GitHub's Mac. No job runs the iOS example's own rendered check, nor the generated tokens
   package's own tests on the simulator: on GitHub's current `xcode-27` image a booted simulator alone overloads the
   machine, so the first does not finish there and the second finishes only sometimes. Both are measured again once the
   image is fixed
   ([#192](https://github.com/IZZY-Agency/izzy-ds/issues/192)).
   A pull request may skip `ios-testkit` when it changes no file that job tests, but the run `verify` reads
   is the one of the tagged commit on `main`, where every job runs. GitHub sometimes gives a job no Mac ("The job was not
   acquired by Runner"); the run then ends without success and `verify` refuses the commit, so run the job again
   (`gh run rerun <run id> --failed`, the same run with a newer attempt) and release only when it is green. `pack` runs
   the default suite (`npm test`, which leaves out `*.slow.test.ts`).
3. Push the tag `v<version>` on that commit.
4. **Before approving the `npm-release` deployment**, the reviewer checks, for the run's commit:
   - it is on `main`: `git merge-base --is-ancestor <sha> origin/main` exits 0;
   - its `ci.yml` run on `main` passed: the query in step 3.1 above prints `completed success` (that step tells the
     other answers apart);
   - `release.yml` at that commit is identical to `main`'s: `git diff --exit-code origin/main <sha> -- .github/workflows/release.yml`
     exits 0. A tag's own workflow can't be the authority over itself, so this check is the reviewer's, not the
     workflow's.
   - `verify` and `pack` passed in this run.

Release runs queue (`concurrency: queue: max`): a run that arrives while another release run is in progress waits,
in order, up to 100 pending runs, and no pending run is cancelled. Each run still needs its own approval.

## What the jobs do

**`verify`** (permissions `contents: read`, `actions: read`; only on a tag with `github.ref_protected`): checks out the
tag with its history, runs `scripts/check-release-version.mjs`, checks that the tagged commit is an ancestor of
`origin/main`, and asks the Actions API for the newest push run of `ci.yml` on `main` for exactly that commit (the
query in "Once, before the first release", step 3.1). It passes only on `completed success`, and fails naming which of
the three other cases it met: no run, a run not finished (with its status), or a run that ended otherwise (with its
conclusion).

**Native jobs** (`native-android`, `native-ios`). Each one `needs: verify`, has
`permissions: { contents: read }` and no `id-token`, environment or `npm publish`, and never writes
`native-dist/manifest.json`. It fills `native-dist/<platform>/`, packs it with
`tar --format=ustar -cf native-<platform>.tar native-dist/<platform>` (`COPYFILE_DISABLE=1` before it on macOS, so
no AppleDouble files go in), and uploads that one file with `archive: false` and `if-no-files-found: error`.
`scripts/unpack-native.mjs` reads only POSIX ustar headers: a path longer than ustar's prefix (155 bytes) and name
(100 bytes) can't ship, and pax or GNU long-name headers are refused.

A native job brings three things to `pack`, which `test/repo/release.test.ts` holds together:

- its id in `pack.needs`;
- its platform on the `scripts/unpack-native.mjs` line, in alphabetical order;
- a step after that line and before the manifest, in the same order, that runs the platform's build script with
  `--check` (`node scripts/build-native-<platform>.mjs --check` or `scripts/build-native-<platform>.sh --check`). It is
  read-only, runs on Ubuntu, where `pack` runs, whatever system the build itself needs, and fails unless
  `native-dist/<platform>/` holds exactly the files the build writes; where the package ships a file to be executed, it
  checks that file's executable bit too.

Some of a payload may be impossible to verify on Ubuntu: a macOS binary's signature, or that both halves of a universal
binary run. Then the native job verifies that itself, on the system that can, before it packs the archive, and gives the
SHA-256 of each file it verified as a job output. `pack` compares those with the files it unpacked, before the manifest,
so what ships is what was verified. `native-android` has nothing only another system could verify: `pack` compares its
copied files with the checkout and checks that both JARs are there and not empty; `ci.yml`'s `android-native` job runs
the JARs of the same commit in detekt, and its `android-kit` job runs the kit's own tests.

For iOS the two halves prove different things:

- `native-ios`, on GitHub's Mac, proves of the checker it built that macOS accepts the signature of the arm64 half
  (`codesign --verify --architecture arm64`; the linker signs only that half, the one macOS refuses to run unsigned) and
  that each half starts and prints its version. The Mac is arm64, so the x86_64 half runs under Rosetta there, not on an
  Intel Mac. It gives the SHA-256 of that file as `checker_sha256`.
- `pack`, on Ubuntu, proves with `scripts/build-native-ios.sh --check` that the unpacked folder holds exactly the files
  a build writes, that the rules and the kit are the checkout's own bytes, and that the checker is executable, holds
  exactly the two architectures, a program for each, apart from each other, and has a whole signature container in its
  arm64 half. It can't tell whether that signature holds or whether the checker runs. So it then compares the checker's SHA-256 with `checker_sha256`,
  and a difference, or an output that is empty, fails the release.

`ci.yml`'s `ios-checker` job runs the same build, archive, unpack and check, and runs the checker once more after npm has
packed and installed it. It runs for every pull request, every push to
`main`, so for the commit a release is made of, every night and by hand.

**What the first release proves.** No native job and no `pack` has run on a tag yet. What no other run stands in for:
that the archives the native jobs upload reach `pack` through `actions/download-artifact` (`pattern: native-*.tar`,
`merge-multiple`) as the files they were, and that `native-ios`'s output reaches `pack`. Both fail closed: a missing
archive stops the unpacking, and an empty output stops the comparison.

**`pack`** (permissions `contents: read`): checks out the tag, `npm ci`, typecheck, build, `npm test`; downloads
every `native-*.tar`, unpacks each through `scripts/unpack-native.mjs` (exactly the archives of the platforms named,
a missing or another one refused; only regular files and folders under `native-dist/<platform>/` for the platform in
the archive's name; links, absolute paths, `..`, duplicates, two paths that differ only by case, any other member
type, a truncated archive, nonzero padding and data after the two end-of-archive blocks refused); checks each
platform's folder with its build script's `--check`; writes `native-dist/manifest.json` and checks it. Then
`npm pack`, and right after it takes the tarball's sha256. `scripts/check-packed.mjs` checks `npm pack`'s output: exactly
one tarball of this package at `package.json`'s version; the `bin` target, every `exports` target and at least one
file under each `files` entry in it; `native-dist/` holding exactly `manifest.json` and the files that manifest
lists; nothing outside `files` but what npm always packs (`package.json`, README and LICENSE files at the package
root); and no `publishConfig` in `package.json`. The smoke test installs the tarball into a scratch project with
`--ignore-scripts`, checks that `izzy-ds --version` prints the tag's version, and imports each `exports` entry that
needs no peer dependency (`eslint/editor`, `stylelint/editor`, `web/appearance`, `web/rendered`, `web/storybook`;
`./stylelint` imports its peer `stylelint`, which the scratch project doesn't install, and `./package.json` is not
imported); then the kit's own reader checks the installed manifest. Just before the upload, the tarball's sha256 is
checked again against the one taken after `npm pack`, which catches a later step changing the file by mistake (it
can't guard against the tagged commit's own code, which `pack` runs and which is the code being released). It
uploads the tarball as is (`archive: false`) and hands on three outputs: the tarball's name, its sha256 and the
artifact's id.

**`publish`** (environment `npm-release`; permissions `contents: read`, `id-token: write`): first checks `pack`'s
outputs: the tag is a plain release tag, the name is `izzy-ds-<version>.tgz` for that tag, the sha256 is 64 lower-case
hex digits and the artifact id is a number. It sets up Node with the npm registry and no cache, downloads the artifact
by that id, checks that the tarball is a regular file (not a link) and that its sha256 is `pack`'s, and runs
`npm publish <tarball> --ignore-scripts --registry https://registry.npmjs.org --tag latest`: explicit flags win over a
`publishConfig`, which `check-packed.mjs` refuses as well. npm reads `repository` from the `package.json` inside the
tarball.

The manifest is generated at release time and is never committed: `/native-dist` is in `.gitignore`, and
`native-dist` is in `package.json`'s `files`. It lists every file the native jobs built, with its digest.
