# Real reports

## Android Lint

`lint-agp-9.4.1.xml` is the XML report Android Lint (AGP 9.4.1, `by="lint 9.4.1"`) wrote for the kit's fixture build
(`native/android/kit/build/fixture-runs/lint-out/run-1/lint.xml`, 2026-12-08), never edited by hand except for one
substitution: the absolute path of the checkout it ran in was replaced by the placeholder `/CHECKOUT`. It occurs in the
one `location file`. Tests put a scratch repository's absolute path in its place.

## detekt SARIF

Written by the pinned detekt engines on 2026-12-08 (OpenJDK 21.0.13, macOS), never edited by hand except for one
substitution: the absolute path of the scratch repository the tools ran on was replaced by `/REPO` with
`sed 's|<scratch repository>|/REPO|g'` (it occurs in `file:///…` URIs and `originalUriBaseIds`). Tests put the
absolute path of `repo/` back in its place.

`repo/` is that repository, byte for byte: one file per path shape the reporters must keep (`Screen#1.kt`,
`Screen A.kt`, `Screen%20A.kt`, a subfolder `ui/sub/Nested.kt`, and `Clean.kt`, which has no finding).

The JARs came from `node dist/cli/index.js tools fetch android --all` (digests checked against
`native/android/external-tools.json`). `<cache>` below is that tools cache. `<R>` is the repository root.

| File | Command (cwd, then arguments to `java -jar`) |
| --- | --- |
| `detekt-v1-root-basepath.sarif` | cwd `<R>`: `<cache>/detekt-cli-1.23.8-all.jar --input android --base-path <R> --report sarif:<out>` |
| `detekt-v1-root-nobasepath.sarif` | cwd `<R>`: `<cache>/detekt-cli-1.23.8-all.jar --input android --report sarif:<out>` |
| `detekt-v1-sub-basepath.sarif` | cwd `<R>/android`: `<cache>/detekt-cli-1.23.8-all.jar --input app --base-path <R>/android --report sarif:<out>` |
| `detekt-v1-sub-nobasepath.sarif` | cwd `<R>/android`: `<cache>/detekt-cli-1.23.8-all.jar --input app --report sarif:<out>` |
| `detekt-v2-root-basepath.sarif` | cwd `<R>`: `<cache>/detekt-cli-2.0.0-alpha.6-all.jar --input android --plugins <cache>/detekt-0.6.8.jar:<cache>/common-detekt-0.6.8.jar --base-path <R> --report sarif:<out>` |
| `detekt-v2-root-nobasepath.sarif` | cwd `<R>`: `<cache>/detekt-cli-2.0.0-alpha.6-all.jar --input android --plugins <cache>/detekt-0.6.8.jar:<cache>/common-detekt-0.6.8.jar --report sarif:<out>` |
| `detekt-v2-sub-basepath.sarif` | cwd `<R>/android`: `<cache>/detekt-cli-2.0.0-alpha.6-all.jar --input app --plugins <cache>/detekt-0.6.8.jar:<cache>/common-detekt-0.6.8.jar --base-path <R>/android --report sarif:<out>` |
| `detekt-v2-sub-nobasepath.sarif` | cwd `<R>/android`: `<cache>/detekt-cli-2.0.0-alpha.6-all.jar --input app --plugins <cache>/detekt-0.6.8.jar:<cache>/common-detekt-0.6.8.jar --report sarif:<out>` |

The v1 runs carry no compose-rules pack: compose-rules 0.4.28 aborts detekt 1.23.8 with
`IllegalStateException … kotlin/coroutines/jvm/internal/SpillingKt` (`ComposablesKt.uiEmitterCount`), the stdlib clash
Plan 6 Task 15 Step 4 anticipates.

What they show:
- detekt 1.23.8 with `--base-path`: `uri` is the raw relative path (`#`, `%` and spaces written literally) with
  `uriBaseId: "%SRCROOT%"`, and the run declares `originalUriBaseIds["%SRCROOT%"]` as the base's `file:` URI.
- detekt 1.23.8 without it: `uri` is an absolute, percent-encoded `file:` URI (`Screen%231.kt`, `Screen%2520A.kt`);
  no base.
- detekt 2.0.0-alpha.6, with or without `--base-path`: the raw relative path with `uriBaseId: "%SRCROOT%"` and no
  `originalUriBaseIds`; the base is `--base-path`, else the working directory. Results carry no `level`.
