# Plan 6 — Android adapter and Compose example Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the `android` adapter (Compose token output, detekt and Lint source rules, Roborazzi and ATF rendered checks, adoption scan, install steps), its prebuilt detekt rule JARs and Gradle test kit, and a Compose IZZY example that passes `izzy-ds check` at `strict`.

**Architecture:** The TypeScript side is a Plan 0 `Adapter` in `src/adapters/android/`. It drives three things:
- detekt-cli with the izzy-ds rule JARs. This is the only tool in the edit tier, and it never starts Gradle.
- Gradle Lint.
- Gradle test runs that write one JSON result per rendered unit.

The Kotlin side lives in `native/android/`:
- `rules-core/` is detekt-agnostic rule source. It reaches PSI types only through typealiases, and is compiled once per engine.
- `detekt-v1` (detekt 1.23.8) and `detekt-v2` (detekt 2.0.0-alpha.6) are the engine wrappers. A file that v1's Kotlin 2.0.21 parser cannot read is re-checked by v2.
- `kit` is a Gradle plugin, `agency.izzy.ds.android`, plus Kotlin sources it injects into the app's debug, test and androidTest source sets: the gallery, the Roborazzi preview tester and the ATF collectors.

The example in `examples/izzy/android/` consumes the kit the way users do, from an installed copy in `examples/izzy/.izzy-ds/android/`.

**Tech Stack:** TypeScript (Plan 0 stack), Style Dictionary 5.7.1 through Plan 1's harness, fast-xml-parser 5.11.2, Kotlin 2.4.21, detekt 1.23.8 and 2.0.0-alpha.6, AGP 9.4.1, Gradle 9.7.1, Compose BOM 2026.09.00, Robolectric 4.17, Roborazzi 1.77.0, ComposablePreviewScanner 0.9.3, ATF 4.1.1, JDK 21.

**Spec:** `docs/design/2026-10-26-izzy-ds-design.md` (§5.4 Android row, §6.3, §7.1, §7.4, §10, §12). Plan 0: `docs/plans/2026-10-26-plan-0-foundations.md`.

## Global Constraints

### Plan 0 contracts consumed here
- Use Plan 0's names and types unchanged.
  - Android registry names are `Ds<Group>.<camel>`, taken from `platformNames(...).android`.
  - Paths are repo-relative POSIX.
  - Writes go through `safe-fs`.
  - Generated code goes through `escape.ts` (`kotlinIdentifier`, `kotlinString`, `xmlText`, `xmlAttr`, `yamlScalar`).
- Detect CI only with Plan 0's `isCI()` from `src/core/env.ts`.
- `toolVersions` returns `Record<string, string | null>`, with a key for every pinned tool the adapter drives.
  - `null` means the tool is not installed.
  - `java` is reported as its major version.
- The package's own files are reached only through Plan 0's `packageRoot()`, and native files only through `verifiedNativePath()` (`src/core/package-root.ts`, `src/core/native.ts`). No module here resolves the package from `import.meta.url` itself.
- **Options are split.**
  - Token generation reads only `config.outputOptions.android` (`androidOutputOptionsSchema`, Plan 0 `Adapter.outputOptionsSchema`): the Material role maps, the generated theme's `brands`, `packageName`, `appearanceMode`, `prAppearances` and `spGroups`. They are read in a home, where `generate` runs, so they can't live in a per-app block.
  - Per-app settings live in `platforms.android.options` (`androidOptionsSchema`), including `brands`, the brands this app ships, which narrows the rendered matrix.
  - Both schemas parse `{}` with every default, so `init` and `adopt` can plan without a design mapping.

### Generated token output
- Generated Android files go under `dist/android/` in the home, and never to `dist/registry.json`.
  - Token Kotlin goes to `dist/android/kotlin/<package path>/`.
  - The theme bridge goes to `dist/android/kotlin/agency/izzy/ds/generated/`.
  - The render matrix goes to `dist/android/izzy-ds-render-matrix.json`.
  - The resolved Material role mapping goes to `dist/android/izzy-ds-material-roles.json`, so an app reads it without the home's config.
- Every reader resolves them through Plan 0's `homeLayout(config).registryRoot` (Task 1 `androidDistDir`): `dist/android/…` in a home, `.izzy-ds/home/dist/android/…` in a consumer. There is no `outputDir` option.
- Output is deterministic:
  - no timestamps (Style Dictionary's `fileHeaderTimestamp` stays off);
  - tokens are sorted by name;
  - token `$description`/`comment` text never reaches Kotlin, because `compose/object` pastes `token.comment` raw into `/** */`.
- Only UI tokens are emitted (Plan 1 `isUiToken`).
- Supported DTCG types are `color`, `dimension`, `number`, `duration`, `cubicBezier`, `fontFamily`, `fontWeight` and `typography`. Any other type on a UI token is a build error that names the token.
- Units:
  - `dimension` `px` → `dp` 1:1, and `rem` → `dp` × 16.
  - Dimensions in `outputOptions.android.spGroups` (default `["font"]`), and the `fontSize`/`letterSpacing` of `typography` tokens, become `sp` by the same rule.
  - `lineHeight` → `.em`.
  - `duration` → integer milliseconds; a non-integral value is an error.
- **Fonts come from the app.** The home's output never imports an app's `R` class or names a font resource.
  - Each distinct custom (non-generic) family that the theme's typography tokens use becomes one property of a generated `data class DsFonts`, e.g. `Space Grotesk` → `spaceGrotesk: FontFamily`.
  - The app builds `DsFonts` from its own `R.font` resources, using the generated helpers `dsVariableFontFamily`/`dsStaticFontFamily` with `DsFontWeights`. It passes the result as `DsTheme(fonts = …)` or provides it through `LocalDsFonts`.
  - `LocalDsFonts` has no default fonts. With no provider and no argument, `DsTheme` throws an `IllegalStateException` that names `DsFonts` and `LocalDsFonts`, and it never falls back to a system font.
  - Generic first families (`sans-serif`, `serif`, `monospace`, `system-ui`) map to `FontFamily.SansSerif`/`Serif`/`Monospace`/`Default` and need nothing from the app. A theme with no custom family gets a property-less `class DsFonts`, and `DsTheme` then defaults to `DsFonts()`.
- Material 3 roles: each of `colorScheme`, `typography` and `shapes` is `'auto'` (the default) or an explicit role → token map. `'auto'` maps roles from the kit's standard semantic token names (Task 1 `M3_AUTO_SOURCES`). Every candidate chain ends with a required standard name, so a set holding only Plan 0's 12 required names maps every role. A role that maps to no UI token of the right type fails the build with one error listing every such role. `generate` never invents a value and never falls back to Material's baseline colours.

### detekt engines
- Two engines.

  | Engine | detekt | Kotlin parser | PSI packages | Rules JAR |
  |---|---|---|---|---|
  | v1 | 1.23.8 | 2.0.21, `kotlin-compiler-embeddable` | `org.jetbrains.kotlin.com.intellij.psi` | `native-dist/android/izzy-ds-detekt-rules-v1.jar` |
  | v2 | 2.0.0-alpha.6 | 2.4.10, `kotlin-compiler` | `com.intellij.psi` | `native-dist/android/izzy-ds-detekt-rules-v2.jar` |

- `rules-core` never imports `io.gitlab.arturbosch.detekt`, `dev.detekt` or any `com.intellij` package. It uses PSI only through `agency.izzy.ds.rules.psi` typealiases, which each engine supplies.
- Neither JAR bundles `kotlin/`, `com/intellij/`, `io/gitlab/` or `dev/detekt/` classes.
- Kotlin compile settings, both on Kotlin 2.4.21 with `jvmTarget` 17:
  - v1: `apiVersion`/`languageVersion` `2.0`.
  - v2: `2.4`.
- Engine routing:
  - Every Kotlin file goes to v1.
  - A file v1 reports as `DsUnparsableSource` goes to v2.
  - A file both engines report as unparsable is a `not-run` unit. It is a visible coverage gap that `doctor` lists, never an `error`.
  - Each source unit's `detail` names the engine that checked it.
- JDK: pinned to major **21**, which both engines run on (1.23.8 crashes on JDK 25, detekt#9772). The pin is `compat.json` `java: "21"`, and CI uses Temurin 21.

### External tools
- The pinned list is `native/android/external-tools.json`. It is bundled into the CLI and copied to `native-dist/android/external-tools.json`, which `native-dist/manifest.json` covers. Task 11's resolver in Plan 0's `trustExecutables` gives Plan 3's trust store each cached JAR with its pinned digest as `expected`, so it is verified before a hook runs it.
- Only `izzy-ds tools fetch android` downloads them, into the per-user cache. `check` never downloads, and re-verifies size and SHA-256 before every run.

  | id | engine | version | Maven Central path (under `https://repo1.maven.org/maven2/`) | bytes | sha256 |
  |---|---|---|---|---|---|
  | `detekt-cli` | v1 | 1.23.8 | `io/gitlab/arturbosch/detekt/detekt-cli/1.23.8/detekt-cli-1.23.8-all.jar` | 69922269 | `3afe89a11120303c73c9bdda3d8fe558dd9070a6937d27819ddc04b275381245` |
  | `detekt-cli` | v2 | 2.0.0-alpha.6 | `dev/detekt/detekt-cli/2.0.0-alpha.6/detekt-cli-2.0.0-alpha.6-all.jar` | 84733979 | `d46ca62ea4d62769b5d5c3ba94d49fa9b80ba11c7dba74ddb6df7fcc2c19c5fd` |
  | `compose-rules-detekt` (optional) | v1 | 0.4.28 | `io/nlopez/compose/rules/detekt/0.4.28/detekt-0.4.28.jar` | 66436 | `3ebb866359b8ec9ba06e45eb27b1b88ee84dab7b052c3ddef57a0e5d12433fb5` |
  | `compose-rules-common-detekt` (optional) | v1 | 0.4.28 | `io/nlopez/compose/rules/common-detekt/0.4.28/common-detekt-0.4.28.jar` | 345958 | `8d9bcb6ec7ea4837f613fb4d7b3bafbafcfbd2048236e10b87ee04ea1c986bc4` |
  | `compose-rules-detekt` (optional) | v2 | 0.6.8 | `io/nlopez/compose/rules/detekt/0.6.8/detekt-0.6.8.jar` | 334137 | `9119e4517f673bac3f511a489bbb073479dbd5bddd044b331547a9e3b07339fb` |
  | `compose-rules-common-detekt` (optional) | v2 | 0.6.8 | `io/nlopez/compose/rules/common-detekt/0.6.8/common-detekt-0.6.8.jar` | 380012 | `888287c94182ce4e87553b386ed2bfd785a385865f05a6fcab31e517256e92f3` |

### Android toolchain pins
- AGP 9.4.1, with built-in Kotlin. Never apply `org.jetbrains.kotlin.android`.
- Gradle 9.7.1, distribution `sha256` `acd53f1edaf02f1a8ff99879f8a34b302661a057d9b063ae9e35b552f804d20a`.
- KGP 2.4.21 on the root buildscript classpath, plus `org.jetbrains.kotlin.plugin.compose` 2.4.21.
- Compose BOM 2026.09.00 (ui 1.12.1, material3 1.4.0).
- compileSdk 37, targetSdk 37, minSdk 26 (variable fonts need API 26).
- activity-compose 1.13.0, appcompat 1.8.0, core-ktx 1.19.1, junit 4.13.2.
- androidx.test: `ext:junit` 1.3.0, `runner` 1.7.0, `services:test-services` 1.6.0.
- Robolectric 4.17, running SDK 35.
- Roborazzi 1.77.0, ComposablePreviewScanner 0.9.3, ATF 4.1.1 (Google Maven), compose-lint-checks 1.6.1.
- Emulator: API 35, `google_apis`, `x86_64`.

### Baselines and suppressions
- Tools never apply baselines.
  - detekt runs without `--baseline`.
  - Lint runs with `-Pizzyds.lint=true` (the kit forces `lint.baseline = null`) and `-Pandroid.experimental.lint.defaultBaselineConvention=false`.
  - A `LintBaseline` issue in the Lint report is an `error`.
- Neither tool can ignore inline suppressions, so the adapter reports every marker itself.
- Suppression reasons: none of detekt, Lint, Kotlin or Android XML has a native reason syntax, so a reason is `// izzy-ds: <reason>` in Kotlin, or `<!-- izzy-ds: <reason> -->` in XML. It goes on the same line or on the line directly above.

### Rendered units
- Ids come only from Plan 2's `renderedUnitId('android', component, state, config, check)`, with `check` either `screenshot` or `a11y`.
- Every rendered `Finding.render` carries the full `RenderConfig` and `check`.
- Both checks are faithful only in the pinned CI environment: Linux goldens, and the API 35 emulator. Every rendered unit carries `requires: 'ci-environment'`.
  - Outside CI, each unit is `not-run` with `requires`. Its `detail` gives the local JVM result.
  - A state with no preview, or no gallery entry, is a real gap. It is `not-run` **without** `requires`, everywhere.
- Matrix: the full spec §7.1 matrix.

  | Tier | Brand | Appearance | Direction, text size and locale |
  |---|---|---|---|
  | PR | default | `light`, `dark` | ltr × {default, largest} in the source locale; rtl × {default, largest} in `ar-XB`; `en-XA` at default size |
  | Nightly | every brand the app ships, `platforms.android.options.brands` (default: every brand of the generated theme, `outputOptions.android.brands`, which defaults to all resolver brands) | every resolver appearance, including `high-contrast` and `dark-high-contrast` when defined (without a dark one, high contrast in dark mode falls back to `dark`) | the PR combinations, plus every real locale × {default, largest} |

  `default` text size is fontScale 1.0, and `largest` is 2.0 (Android 14's maximum).
- Custom interactive elements get `Modifier.minimumInteractiveComponentSize()` (material3 ≥ 1.1). ATF `TouchTargetSizeCheck` verifies 48 dp.
- Where a component sets a minimum target size itself (`defaultMinSize`, `sizeIn`), it uses `DsSize.targetAndroid`, from the token `size.target.android` (48px → `48.dp`) that Plan 4 adds. A raw `48.dp` is a `DsRawValue` finding.

### Finding rule ids
- `android/ds-token-use`, `android/ds-raw-value`, `android/ds-hardcoded-text`
- `android/compose-rules.<Id>`, `android/lint.<Id>`, `android/inline-suppression`
- `android/screenshot-changed`, `android/screenshot-missing-golden`
- `android/a11y.<Check>`

### Example content and assets
- Copy comes only from izzy.agency commit `b078e5c0d93ff3f1ab3dd4ccf4278a8d1e6ed1c7`:
  - `src/i18n/{en,fr}.json` and `src/content/services/{en,fr}.json`;
  - the `EN`/`FR` labels in `src/components/LangSwitcher.astro`.
- **Claude's calls, pending IZZY's confirmation:**
  - The services list shows **all 16** services, including 004 "n8n AI Automation" and 005 "AI Visibility Audit". The no-third-parties rule is about client names, and naming tools IZZY works with is factual.
  - Case studies, testimonials and the client ticker (`caseStudies.*`, `testimonials.*`, `ticker.*`) are never used, because they name clients.
  - The CTA "Book a Scoping Call" (`hero.ctaPrimary`) opens the contact page, not the booking calendar: EN `https://izzy.agency/en/contact/`, FR `https://izzy.agency/fr/contactez-nous/` (both verified 200 by the coordinator).
  - The empty state uses the site's real 404 copy.
  - If impeccable's `overused-font` fires on Android, record exactly one baseline acceptance, with reason `Claude (pending IZZY confirmation): Space Grotesk is IZZY's brand typeface`. Android keeps the brand fonts through the Material 3 type scale.
- Test inputs that aren't real copy live only in test code, with a `// test input` comment.
- Fonts are OFL-1.1, not IZZY brand assets. The example uses the shared files Plan 4 creates in `examples/izzy/fonts/`: Space Grotesk and JetBrains Mono variable TTFs and their OFL texts, from google/fonts at `e7db6ca603fd4862010383ff17ffd6cc4ffac1c0`, each pinned by SHA-256 in `examples/izzy/fonts/fonts.lock.json`. Android's resource naming needs lowercase file names, so Task 18 copies the two TTFs into `res/font/` after checking each against the lock. It downloads nothing, and it keeps no second OFL copy.

### GitHub Actions pins

| Action | Tag | Commit |
|---|---|---|
| `actions/checkout` | v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| `actions/setup-node` | v7.1.0 | `949feb2413d6458794dcd2491c4babbbce0c15c1` |
| `actions/setup-java` | v6.0.1 | `de7274f081f381c8f8158605e0321c36c376e2e6` |
| `gradle/actions` | v6.4.0 | `3f5f9adaf7d9fecd50b5935e54106014257a94e6` |
| `ReactiveCircus/android-emulator-runner` | v2.38.0 | `a421e43855164a8197daf9d8d40fe71c6996bb0d` |
| `actions/upload-artifact` | v7.0.2 | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` |

## Review Focus

1. **Kotlin that detekt 1.23.8's parser cannot read**: newer syntax, or a real syntax error. People expect:
   - the file re-checked by detekt 2.0;
   - a visible `not-run` if neither engine parses it;
   - never an `error` that blocks a modern project, and never a silent pass.

   Tests: Tasks 8, 12 and 16.
2. **Tool reports with absolute, `file://`, macOS-realpath (`/private/var` vs `/var`) or backslash paths, and paths outside the repo.** People expect repo-relative POSIX findings, and an `error` for anything outside the repo. Tests: Task 5.
3. **Token names that are Kotlin keywords, or that collide or turn into non-identifiers after camel-casing.** People expect compilable backticked names or a build error naming the token, with the detekt allowlist matching backticked uses. Tests: Tasks 3 and 13.
4. **Token sets other than one brand × light/dark**: two brands, a brand the app doesn't ship, `high-contrast`, a dark-only set, a group that varies by permutation, a custom font family the app hasn't supplied. People expect a matrix of exactly what exists and ships, loud generation errors, and a clear error, never a silent system font, when `DsFonts` is missing. Tests: Tasks 3, 4, 9 and 23.
5. **Crashed or partial rendered runs**, a CI run with no booted emulator, or a pseudo-locale that silently isn't applied. People expect `error`, never `pass`. A local run must never claim CI-only coverage. Tests: Tasks 9, 22 and 24.

## Corrections to spec §7.4 / §12 found while planning (verified 2026-10-26)

- **compose-rules:** 0.6.8 targets detekt 2.0.0-alpha.6. The last release for detekt 1.23.8 is **0.4.28**. This plan uses 0.4.28 on v1 and 0.6.8 on v2.
- **detekt Gradle plugin:** the 1.23.8 plugin does not work with AGP 9's built-in Kotlin (detekt#8320), and Compose 1.12 requires AGP 9.
  - So `izzy-ds check` always runs **detekt-cli**.
  - `detektPlugins` is wired only into projects that already apply a detekt Gradle plugin (`io.gitlab.arturbosch.detekt` gets the v1 JAR, `dev.detekt` gets v2).
- **detekt 1.23.8 runtime:** it parses with Kotlin 2.0.21 and crashes on JDK 25.
- **detekt 2.0.0-alpha.6 differs from 1.23.8:**
  - It builds on the unshaded `kotlin-compiler` 2.4.10 (`com.intellij.psi`) instead of `kotlin-compiler-embeddable` (`org.jetbrains.kotlin.com.intellij.psi`), so one rules binary cannot serve both engines.
  - `--input` is split by the platform path separator, not `,`.
  - Report ids are `checkstyle|html|md|sarif`.
  - `maxIssues` is replaced by `--fail-on-severity`.
  - Exit codes are the same (0 ok, 1 unexpected, 2 issues, 3 config). SARIF rule ids are the same (`detekt.<ruleSetId>.<id>`).
- **`roborazzi-accessibility-check`:** it only prints its results and throws; the result list is `internal`. On the JVM, izzy-ds calls ATF's `AccessibilityValidator` directly, with the same `Build.FINGERPRINT` spoof that module uses.
- **Roborazzi preview SDK:** the preview generator defaults to SDK 33, and ATF needs 34 or higher, so the kit sets SDK 35.
- **ATF result capture:** ATF 4.1.1's `AccessibilityValidator.addCheckListener` receives every result, and `setThrowExceptionFor(null)` disables throwing. That is the "result handler" route; Task 20 confirms it on a device.
- **`@Preview` limits:** it has no brand, high-contrast or layout-direction parameter. Brand and appearance come from a generated theme bridge, and RTL comes from the locale.
- **Distribution:** the detekt-cli `-all` JARs are 70 MB and 85 MB, so they are fetched by an approved plan step, with digests pinned in the package (coordinator decision), not shipped inside it.
- **Lint:** AGP 9.3 deprecated `xmlReport`/`xmlOutput`, and reports now always go to `build/reports/lint-results-<variant>.xml`. The standalone `lint` CLI refuses Gradle projects.

## Streams and seams

**Streams.** Streams A, B and C run in parallel.
- **Stream A (TypeScript):** Tasks 1–11.
  - Tasks 3–4 need Plan 1's `runStyleDictionary`.
  - Task 9 needs Plan 2's `renderedUnitId`.
- **Stream B (Kotlin rules):** Tasks 12–16.
- **Stream C (kit and example):** Tasks 17–26.
  - Task 17 can start at once.
  - Task 18 onwards needs Plan 1's `izzy-ds build` and Plan 4's IZZY tokens and fonts.

**Task order.**
- **Task 18's `build` needs Task 11** (adapter registration) merged. `build` reaches the Android output only through the adapter registered in Plan 0's `adapters` array.
- **Task 11** needs Plan 3 Task 6 (`ciInstallSteps(pm, packageDir?)`, `ACTION_PINS`, `workflowHygieneProblems`) on main, because the generated workflow is built from them.
- **Task 27 (CI) comes last.**
- **Example merge order: Plan 4 → Plan 5 → Plan 6.** Tasks 18–26 rebase on Plan 5's merged example. Task 26 re-attests every spec this plan edits, last, so Plan 6's attestations are the final ones.

**Shared files** (trivial conflicts expected):
- `src/adapters/index.ts`, `src/core/trust-executables.ts` (one entry), `src/cli/program.ts`, `compat.json`, `package.json` scripts.
- `examples/izzy/.izzy-ds/config.json` and `examples/izzy/specs/**` (Plan 4's files; this plan adds `android` keys only).
- `.github/workflows/ci.yml` (Plan 0) and `.github/workflows/release.yml` (Plan 3; this plan adds one job and one `publish.needs` entry).

**Consumed from other plans:**
- **Plan 0:**
  - `isCI()` (`src/core/env.ts`).
  - `PlanStep` `{ kind: 'set-platform-config'; platform; patch }`, and `create.source` on kit files copied from the package.
  - `InstallContext.packageManager`.
  - `CheckUnitResult.requires?: 'ci-environment'`.
  - `PlatformConfig.components`, `galleries` and `translations`.
  - `config.outputs`, `config.outputOptions`, `config.packageDir` and `Adapter.outputOptionsSchema`.
  - `STANDARD_TOKENS` (`src/core/standard-tokens.ts`, Task 7), the only names `'auto'` role mapping may use.
  - `toolVersions` → `Record<string, string | null>`.
  - `homeLayout` (`registryRoot`), `packageRoot()`, `verifiedNativePath()`, `loadNativeManifest()`, and the `trustExecutables` registry with `TrustedExecutable` and `TrustExecutableResolver` (Task 9).
- **Plan 1:**
  - `runStyleDictionary(tokens: ReadonlyMap<string, ResolvedToken>, platform: PlatformConfig /* SD platform config */, hooks?: Hooks): Promise<GeneratedFile[]>`.
  - `isUiToken(token)` and `HarnessError`, from `src/tokens/style-dictionary.ts`.
  - `FONT_WEIGHT_ALIASES`, from `src/tokens/dtcg.ts` (Plan 1 Task 2).
  - Actions never run. `generate` is called only when `android ∈ config.outputs`.
- **Plan 2:**
  - `renderedUnitId(platform, component, state, config, check?)` and `parseRenderedUnitId(unit)` → `{ platform, component, state, configKey, check? } | null`, from `src/check/units.ts`.
  - `izzy-ds check --platform <p…> --tier <t> --json`. `--json` is a boolean that prints the report to stdout, so a file is written by redirection.
  - Reason-less `Finding.suppression` fails.
  - Coverage counts any unit of a (component, state).
  - `izzy-ds attest`. For specs covering web, iOS and Android, `--commands` must be `harden audit audit.native polish audit audit.native`.
- **Plan 3:**
  - Applies `create`, `integrate`, `set-platform-config` and `run` steps. The tools step is its allowlist form `['izzy-ds','tools','fetch','android']`.
  - `ciInstallSteps(pm, packageDir?)` from `src/lifecycle/ci/workflow.ts` (Task 6), which Task 11's generated workflow uses.
  - Its trust store verifies `native-dist/manifest.json`, including `native-dist/android/external-tools.json`, and digests every path the `trustExecutables` resolvers return.
  - Provides `scripts/write-native-manifest.mjs` (Plan 3 Task 20; contract in Plan 5 Task 4):
    - it hashes every file under `native-dist/` except the manifest;
    - keys are `native-dist/<rel>`, and values are `sha256:<hex>`;
    - `--check` exits 1 on mismatch.
  - Its hook calls `runCheck` at tier `edit`. That runs only `java -jar <cache>/detekt-cli-1.23.8-all.jar … --plugins <package>/native-dist/android/izzy-ds-detekt-rules-v1.jar`, plus the v2 pair for files v1 cannot parse. It never runs Gradle.
  - Owns `release.yml`. Task 27 adds only the `native-android` job, which follows Plan 3 Task 20's native-job contract, and one `publish.needs` entry. Plan 3's publish job downloads every `native-*.tar`, unpacks it, writes `native-dist/manifest.json` and checks it.
  - Its run allowlist refuses an adapter step that installs `izzy-ds`, so no Android step does.
- **Plan 4:** the IZZY tokens, which use the standard semantic names Task 1's `'auto'` mapping reads; `size.target.android` (48px); `examples/izzy/fonts/` with `fonts.lock.json`; and the example specs, including `specs/patterns/empty-state.md`.
- **Plan 5:** merges its example before this plan's (merge order above).

---

### Task 1: Options, Material 3 roles and detection

**Files:**
- Create: `src/adapters/android/m3-roles.ts`, `src/adapters/android/options.ts`, `src/adapters/android/detect.ts`
- Test: `test/adapters/android/options.test.ts`, `test/adapters/android/m3-roles.test.ts`, `test/adapters/android/detect.test.ts`
- Fixtures: `test/fixtures/android/detect/{compose-app,jvm-only,empty}/`

**Interfaces:**
- Consumes: `Config`, `ConfigError` (Plan 0 `config.ts`); `homeLayout` (Plan 0 `layout.ts`); `DtcgType`; `readTextSafe`; `STANDARD_TOKENS` (Plan 0 `standard-tokens.ts`, used only by the test).
- Produces:

```ts
// m3-roles.ts — from the material3 1.4.0 sources: lightColorScheme(...), Typography(...), Shapes(...) public constructors
export const M3_COLOR_ROLES: readonly [ /* 48 roles, primary … onTertiaryFixedVariant, in lightColorScheme order */ ];
export const M3_TYPE_ROLES: readonly ['displayLarge','displayMedium','displaySmall','headlineLarge','headlineMedium','headlineSmall',
  'titleLarge','titleMedium','titleSmall','bodyLarge','bodyMedium','bodySmall','labelLarge','labelMedium','labelSmall'];
export const M3_SHAPE_ROLES: readonly ['extraSmall','small','medium','large','extraLarge'];
export type M3ColorRole = typeof M3_COLOR_ROLES[number];   // likewise M3TypeRole, M3ShapeRole
export type RoleMap<R extends string> = 'auto' | Record<R, string>;
export interface M3Mapping { colorScheme: Record<M3ColorRole, string>; typography: Record<M3TypeRole, string>; shapes: Record<M3ShapeRole, string> }
export const M3_AUTO_SOURCES: { colorScheme: Record<M3ColorRole, readonly string[]>; typography: Record<M3TypeRole, readonly string[]>; shapes: Record<M3ShapeRole, readonly string[]> };
export class M3MappingError extends Error { readonly roles: string[] }   // e.g. 'colorScheme.outline'; the message names each role, what was tried, and outputOptions.android
export function resolveM3Mapping(maps: { colorScheme: RoleMap<M3ColorRole>; typography: RoleMap<M3TypeRole>; shapes: RoleMap<M3ShapeRole> },
  uiTokens: ReadonlyMap<string, DtcgType>): M3Mapping;                   // throws one M3MappingError listing every role it cannot map

// options.ts
export interface AndroidOutputOptions {   // outputOptions.android — token generation, read in a home; nothing here names an app resource
  packageName: string;                // generated package; segments /^[a-z][a-z0-9_]*$/, no Kotlin keywords;
                                      // default 'agency.izzy.ds.tokens' (the kit's namespace, like the bridge's agency.izzy.ds.generated)
  colorScheme: RoleMap<M3ColorRole>;  // default 'auto'
  typography: RoleMap<M3TypeRole>;    // default 'auto'
  shapes: RoleMap<M3ShapeRole>;       // default 'auto'
  brands?: string[];                  // brands the generated theme contains; min 1, unique; default = every resolver brand
  prAppearances: string[];            // default ['light', 'dark']
  appearanceMode: Record<string, 'light' | 'dark'>;  // default { light:'light', dark:'dark', 'high-contrast':'light', 'dark-high-contrast':'dark' }
  spGroups: string[];                 // default ['font']
}
export interface AndroidOptions {         // platforms.android.options — per-app settings
  gradleRoot: string;                 // repo-relative dir holding gradlew; default '.'
  module: string;                     // default ':app'
  variant: string;                    // default 'debug'
  brands?: string[];                  // brands this app ships, for the rendered matrix; min 1, unique; default = every brand of the generated theme
  composeRules: boolean;              // default false
  composeLints: boolean;              // default false
  a11yFailOn: 'error' | 'warning';    // default 'warning'
  javaHome?: string;
  timeouts: { detektSeconds: number; gradleMinutes: number };   // default { 120, 45 }
}
export const androidOptionsSchema: ZodType<AndroidOptions>;              // z.strictObject
export const androidOutputOptionsSchema: ZodType<AndroidOutputOptions>;  // z.strictObject
export function androidOptionsFrom(config: Config): AndroidOptions;              // ConfigError field 'platforms.android.options.<zod path>'
export function androidOutputOptionsFrom(config: Config): AndroidOutputOptions;  // parses outputOptions.android ?? {}; ConfigError field 'outputOptions.android.<zod path>'
export const ANDROID_DIST = 'dist/android';
export function androidDistDir(config: Pick<Config, 'role'>): string;   // posix.join(homeLayout(config).registryRoot, ANDROID_DIST)

// detect.ts
export function findGradleRoot(root: string): Promise<string | null>;  // dir with settings.gradle(.kts), depth ≤ 2, skipping node_modules, .git, .izzy-ds, build
export function detectAndroid(root: string): Promise<boolean>;         // read-only
```

**`'auto'` sources (`M3_AUTO_SOURCES`).** Every candidate is a name from Plan 0's standard vocabulary, `STANDARD_TOKENS` (`src/core/standard-tokens.ts`, Plan 0 Task 7), or a `.lg`/`.md`/`.sm` child of a standard `typography.*` name, which that table allows. Plan 3's foundations templates scaffold these names, and Plan 4's IZZY tokens follow them. For each role, the first candidate that is a UI token of the right type wins. That type is `color` for colour roles, `typography` for type roles and `dimension` for shapes. Every chain ends with a **required** `STANDARD_TOKENS` name: colour roles with one of `color.text.default`, `color.text.on-action`, `color.surface.page`, `color.action.primary`, `color.border.control` or `color.status.error`, type roles with `typography.body`, and shape roles with `radius.control`. So `'auto'` maps every role from the required names alone, and the optional names only refine it.

| Material roles | Candidates, in order |
|---|---|
| `primary`, `primaryFixed`, `primaryFixedDim`, `inversePrimary`, `surfaceTint` | `color.action.primary` |
| `secondary`, `secondaryFixed`, `secondaryFixedDim` | `color.action.secondary`, `color.action.primary` |
| `tertiary`, `tertiaryFixed`, `tertiaryFixedDim` | `color.action.tertiary`, `color.action.primary` |
| `onPrimary`, `onSecondary`, `onTertiary`, `on{Primary,Secondary,Tertiary}Fixed`, `on{Primary,Secondary,Tertiary}FixedVariant`, `onError`, `onErrorContainer` | `color.text.on-action` |
| `background`, `surface`, `surfaceDim`, `surfaceBright`, `surfaceContainerLowest`, `surfaceContainerLow`, `inverseOnSurface`, `scrim` | `color.surface.default`, `color.surface.page` |
| `surfaceContainer`, `surfaceContainerHigh`, `surfaceContainerHighest`, `surfaceVariant`, `{primary,secondary,tertiary}Container` | `color.surface.raised`, `color.surface.default`, `color.surface.page` |
| `onBackground`, `onSurface`, `inverseSurface`, `on{Primary,Secondary,Tertiary}Container` | `color.text.default` |
| `onSurfaceVariant` | `color.text.muted`, `color.text.default` |
| `outline` | `color.border.control` |
| `outlineVariant` | `color.border.divider`, `color.border.default`, `color.border.control` |
| `error`, `errorContainer` | `color.status.error` |
| type role `<group><Size>` (`Large`/`Medium`/`Small` → `lg`/`md`/`sm`) | for each name `n` in the group's chain, `typography.<n>.<size>` then `typography.<n>`. Chains: display → `display`, `headline`, `title`, `body`; headline → `headline`, `title`, `body`; title → `title`, `body`; body → `body`; label → `label`, `body`. Every chain's last candidate is `typography.body` |
| `extraSmall`, `small` | `radius.xs` / `radius.sm`, then `radius.control` |
| `medium`, `large`, `extraLarge` | `radius.md` / `radius.lg` / `radius.xl`, then `radius.surface`, then `radius.control` |

An explicit map is checked the same way: an entry naming a missing token, or a token of the wrong type, is listed in the same `M3MappingError`.

- [ ] **Step 1: Write the failing tests**

`m3-roles.test.ts`. Token maps are test inputs, except the IZZY names, which are Plan 4's real names.
- `has the 48 material3 1.4.0 colour roles`: `toHaveLength(48)`, and the last role is `'onTertiaryFixedVariant'`. `M3_AUTO_SOURCES` has an entry for every colour, type and shape role.
- `every 'auto' candidate is standard`: each candidate is a `STANDARD_TOKENS` name of the role's type, or a `.lg`/`.md`/`.sm` child of a standard `typography.*` name. Every chain's last candidate is a `STANDARD_TOKENS` entry with `required: true`.
- `the required names alone map every role`: a token set built from `STANDARD_TOKENS.filter(t => t.required)` (name → type; the 12 required names and nothing else) resolves without an `M3MappingError`, and every colour, type and shape role maps to one of those names. Among them: `colorScheme.surfaceContainerHigh === 'color.surface.page'`, `colorScheme.outlineVariant === 'color.border.control'`, `colorScheme.onSurfaceVariant === 'color.text.default'`, `typography.displayLarge === 'typography.body'`, `typography.labelSmall === 'typography.body'` and `shapes.extraLarge === 'radius.control'`.
- `'auto' maps IZZY's names`: the 13 semantic colours of Plan 4 Task 18, `typography.{title,body,label,eyebrow}` and `radius.{control,surface}` give:
  - `colorScheme.surfaceContainerHigh === 'color.surface.raised'`, `colorScheme.background === 'color.surface.page'`, `colorScheme.outline === 'color.border.control'`, `colorScheme.onSurfaceVariant === 'color.text.muted'`;
  - `typography.displayLarge === 'typography.title'`, `typography.bodyMedium === 'typography.body'`;
  - `shapes.extraSmall === 'radius.control'`, `shapes.extraLarge === 'radius.surface'`.
- `prefers the more specific name`: with `typography.body.lg` also present, `bodyLarge === 'typography.body.lg'` and `bodyMedium === 'typography.body'`.
- `lists every unmappable role and never falls back`: the IZZY set without `color.border.control`, `color.status.error` and every `radius.*` token throws one `M3MappingError`. Its `roles`, sorted, deep-equal `['colorScheme.error','colorScheme.errorContainer','colorScheme.outline','shapes.extraLarge','shapes.extraSmall','shapes.large','shapes.medium','shapes.small']`, and its message contains `color.status.error` and `outputOptions.android`.
- `an explicit map is checked`: `colorScheme.primary` mapped to a missing token, and `shapes.small` mapped to a colour token, are both listed.

`options.test.ts`. Build explicit maps by mapping every role to one token name, e.g. `Object.fromEntries(M3_COLOR_ROLES.map(r => [r, 'color.text.default']))`.
- `minimal options get every default`: `androidOptionsSchema.parse({})` and `androidOutputOptionsSchema.parse({})` deep-equal the defaults in Interfaces, and `colorScheme`, `typography` and `shapes` are `'auto'`.
- Error cases, each naming its field:
  - an explicit `colorScheme` missing `surfaceDim` → `ConfigError.field === 'outputOptions.android.colorScheme.surfaceDim'`;
  - `rClass` and `fonts` keys in `outputOptions.android` are rejected as unknown, because fonts come from the app's `DsFonts`;
  - `packageName 'agency.object'`, and `brands: []` in either block, are rejected;
  - an `outputDir` key is rejected as unknown in both blocks, because token output always lives at `androidDistDir`;
  - a `colorScheme` key in `platforms.android.options` is rejected as unknown, because it belongs in `outputOptions.android`.
- `androidDistDir` is `'dist/android'` for roles `home` and `both`, and `'.izzy-ds/home/dist/android'` for `consumer`.

`detect.test.ts`:
- `compose-app`: `android/settings.gradle.kts`, an app using `alias(libs.plugins.android.application)`, and a catalog with `id = "com.android.application"`.
  - `detectAndroid` → `true`
  - `findGradleRoot` → `'android'`
- `jvm-only` → `false`.
- `empty` → `false` / `null`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/options.test.ts test/adapters/android/m3-roles.test.ts test/adapters/android/detect.test.ts`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement**

`detectAndroid` returns true when a Gradle root exists and any `*.gradle(.kts)` or `gradle/libs.versions.toml` under it names `com.android.application` or `com.android.library`. A comment in `m3-roles.ts` names `material3-android-1.4.0-sources.jar` `ColorScheme.kt`.

- [ ] **Step 4: Run them to verify they pass**

Run: the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/android/m3-roles.ts src/adapters/android/options.ts src/adapters/android/detect.ts test/adapters/android test/fixtures/android/detect
git commit -m "feat(android): add split adapter options, auto Material 3 role mapping and detection"
```

### Task 2: Compose value transforms

**Files:**
- Create: `src/adapters/android/tokens/transforms.ts`
- Test: `test/adapters/android/transforms.test.ts`

**Interfaces:**
- Consumes: `platformNames`; Plan 1 `runStyleDictionary`, and Plan 1's `FONT_WEIGHT_ALIASES` (`src/tokens/dtcg.ts`, the DTCG 2025.10 fontWeight table), which `izzy-ds/android/font-weight` imports. This plan doesn't define its own copy.
- Produces:

```ts
export class TokenValueError extends Error { readonly token: string }
export function formatKotlinNumber(n: number): string;      // finite only; 16 → '16', 0.5 → '0.5'; never exponent form
export function dimensionPx(token: string, value: unknown, basePx: number): number;  // {value, unit:'px'|'rem'} or legacy 'Npx'/'Nrem'
export function durationMs(token: string, value: unknown): number;                   // {value, unit:'ms'|'s'}; integral ms
export const ANDROID_TRANSFORMS: readonly string[];
export function androidHooks(opts: { prefix: string; spGroups: string[]; basePx: number }): Hooks;
```

- `ANDROID_TRANSFORMS` is `['izzy-ds/android/name', 'izzy-ds/android/dp', 'izzy-ds/android/sp', 'izzy-ds/android/ms', 'izzy-ds/android/easing', 'izzy-ds/android/font-weight', 'izzy-ds/android/float', 'color/composeColor']`.
- `color/composeColor` is Style Dictionary's built-in transform. Verified in the 5.7.1 source: it emits `Color(0xAARRGGBB)` and reads DTCG colour objects.

- [ ] **Step 1: Write the failing tests**

```ts
it('dp honours units', () => {
  expect(dimensionPx('space.inline.md', { value: 16, unit: 'px' }, 16)).toBe(16);
  expect(dimensionPx('space.x', { value: 1.5, unit: 'rem' }, 16)).toBe(24);
  expect(dimensionPx('space.x', '16px', 16)).toBe(16);
  expect(() => dimensionPx('space.x', { value: 1, unit: 'em' }, 16)).toThrow(/space\.x.*em/);
});
it('formats Kotlin numbers', () => {
  expect(formatKotlinNumber(16)).toBe('16'); expect(formatKotlinNumber(0.5)).toBe('0.5');
  expect(formatKotlinNumber(1e-7)).toBe('0.0000001'); expect(() => formatKotlinNumber(NaN)).toThrow();
});
it('durations are integral milliseconds', () => {
  expect(durationMs('motion.fast', { value: 0.2, unit: 's' })).toBe(200);
  expect(() => durationMs('motion.x', { value: 0.15, unit: 'ms' })).toThrow(/motion\.x/);
});
```

Through `runStyleDictionary` with `androidHooks`:
- `space.inline.md` `{16,'px'}` → `'16.dp'`
- `font.size.body` `{1,'rem'}` → `'16.sp'`
- `[0.2,0,0,1]` → `'CubicBezierEasing(0.2f, 0f, 0f, 1f)'`
- `'bold'` → `'FontWeight(700)'`, and `'semi-bold'` → `'FontWeight(600)'`, both through Plan 1's `FONT_WEIGHT_ALIASES`
- number `0.6` → `'0.6f'`
- the name transform gives `textDefault` for `color.text.default`

Pin why this task exists: the built-in `size/compose/remToDp` on `{16,'px'}` yields `'256.00.dp'`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/transforms.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- The name transform uses the part of `platformNames(...).android` after the first `.`.
- sp applies when the first segment is in `spGroups` (from `outputOptions.android`).
- Every thrown error is a `TokenValueError` naming the token.

- [ ] **Step 4: Run them to verify they pass**

Run: the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/android/tokens/transforms.ts test/adapters/android/transforms.test.ts
git commit -m "feat(android): add unit-correct dp/sp/ms Compose transforms"
```

### Task 3: Theme model, `DsTheme.kt`, the theme bridge and constant objects

**Files:**
- Create: `src/adapters/android/tokens/model.ts`, `src/adapters/android/tokens/sd.ts`, `src/adapters/android/tokens/render-theme.ts`
- Test: `test/adapters/android/theme.test.ts`, helper `test/adapters/android/fixtures.ts`

**Interfaces:**
- Consumes: Tasks 1–2 (`AndroidOutputOptions`, `ANDROID_DIST`); Plan 0 `ResolvedSet`, `GeneratedFile`, `kotlinIdentifier`, `kotlinString`; Plan 1 `runStyleDictionary`, `isUiToken`.
- Produces:

```ts
// model.ts
export type KotlinType = 'Color' | 'Dp' | 'TextUnit' | 'Float' | 'Int' | 'Easing' | 'FontWeight' | 'FontFamily' | 'TextStyle';
export interface ModelToken { name: string; object: string; property: string; type: KotlinType }   // property escaped
export interface AndroidModel {
  packageName: string; defaultBrand: string;
  brands: string[];                    // the generated theme's brands (outputOptions.android.brands), in resolver order
  appearances: string[];               // every resolver appearance
  constants: { object: string; tokens: ModelToken[] }[];   // no colour/typography/fontFamily token and no per-permutation difference
  themed: { object: string; tokens: ModelToken[] }[];      // every other group
  values: { brand: string; appearance: string; literals: ReadonlyMap<string, string> }[];  // theme brands × appearances
  fontFamilies: { family: string; property: string; weights: number[] }[];   // distinct custom families across theme brands, sorted by family;
                                                                              // one DsFonts property each; weights = the union its typography tokens use
}
export function permKey(p: Permutation): string;   // `${brand}|${appearance}`
export function buildAndroidModel(set: ResolvedSet, literals: ReadonlyMap<string, ReadonlyMap<string, string>>, options: AndroidOutputOptions, prefix: string): AndroidModel;
// sd.ts
export function permutationLiterals(set: ResolvedSet, options: AndroidOutputOptions, prefix: string): Promise<Map<string, Map<string, string>>>;
export function constantObjectFiles(set: ResolvedSet, model: AndroidModel, options: AndroidOutputOptions, prefix: string): Promise<GeneratedFile[]>;
// render-theme.ts
export function renderThemeKt(model: AndroidModel): string;
export function renderThemeBridgeKt(model: AndroidModel): string;   // package agency.izzy.ds.generated
```

**`permutationLiterals` and `constantObjectFiles`:**
- `permutationLiterals` runs `runStyleDictionary` once for each theme brand × appearance. It uses `ANDROID_TRANSFORMS` and one custom format, `izzy-ds/android/literals`, whose JSON output `{ [tokenName]: literal }` is read in memory and never returned as a file.
- `constantObjectFiles` runs the built-in `compose/object` format once per constant group, on the default permutation:
  - `className` `Ds<Group>`, `packageName` from the output options;
  - `import` `['androidx.compose.ui.unit.*', 'androidx.compose.ui.text.font.FontWeight', 'androidx.compose.animation.core.CubicBezierEasing']`;
  - a group file `filter`, and `buildPath` `dist/android/kotlin/<package path>/` (`ANDROID_DIST`; `generate` runs only in a home).

**`renderThemeKt` emits, in this order:**
1. `@Immutable` value classes per themed group, and a root `DsValues`.
2. `internal val LocalDsValues = staticCompositionLocalOf<DsValues> { error(...) }`.
3. One `internal val DsValues<Brand><Appearance>` per theme brand × appearance.
4. Accessor objects with `@Composable @ReadOnlyComposable get()`.

The typography group is the one exception to items 1–4. Its `TextStyle`s need the app's `DsFonts`, so Task 4's `DsMaterialTheme.kt` emits its values class, accessors and per-permutation builders, and `DsValues` has no typography field.
5. `enum class DsBrand(val id: String)` and `enum class DsAppearance(val id: String)`, each with `companion object { fun fromId(id: String): <Enum> }`, which throws `IllegalArgumentException` naming the id.
6. `class DsRenderOverride(val brand: DsBrand?, val appearance: DsAppearance?)` and `val LocalDsRenderOverride = staticCompositionLocalOf<DsRenderOverride?> { null }`.
7. `fun dsSystemAppearance(): DsAppearance`, which returns:
   - the `dark`-mode appearance named `dark` when the system is dark, and the one named `light` otherwise, when both exist;
   - the default permutation's appearance otherwise.

   High-contrast appearances are never chosen automatically. They are selected through `DsTheme(appearance = …)` or the bridge.

**`renderThemeBridgeKt`** emits `object IzzyDsThemeBridge { @Composable fun Provide(brand: String, appearance: String, content: @Composable () -> Unit) }`. It provides `LocalDsRenderOverride` from `fromId` lookups. It is the only generated symbol the kit references, which is why it lives in the fixed package `agency.izzy.ds.generated`.

- [ ] **Step 1: Write the failing tests**

The fixture uses IZZY's real dark values from izzy.agency `tokens.css` (`#dddacf`, `#0a0b10`, `#101219`, `#f5c542`). Values for brand `beta`, and for the `light` and `high-contrast` appearances, are labelled `// test input`.
- Tokens: `color.text.default`, `color.surface.default`, `color.is`, `space.inline.md` `{16,'px'}`, `radius.control` `{4,'px'}`, a primitive `color.amber.400`.
- Brands `izzy` and `beta`; appearances `dark`, `light`, `high-contrast`.

Tests:
- `themes colour groups, keeps invariant groups constant`:
  - `themed` objects are `['DsColor']`;
  - `constants` are `['DsRadius', 'DsSpace']`.
- `a dimension that differs between permutations makes its group themed`.
- `primitives never appear`.
- `renderThemeKt` contains:
  - `object DsColor {`
  - `    val textDefault: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.textDefault`
  - `internal val DsValuesIzzyDark = DsValues(`
  - `textDefault = Color(0xFFDDDACF)`
  - `internal val DsValuesBetaHighContrast = DsValues(`
  - ``    val `is`: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.`is` ``
  - `enum class DsBrand(val id: String) { Izzy("izzy"), Beta("beta") }`
  - `HighContrast("high-contrast")`
  - `val LocalDsRenderOverride = staticCompositionLocalOf<DsRenderOverride?> { null }`
- `output options brands ['izzy'] generate only izzy`: no `DsValuesBeta…`, and the enum has only `Izzy`.
- `output options brands ['gamma'] throws`, naming `gamma` and `outputOptions.android.brands`.
- `an appearance with no appearanceMode throws`, naming it.
- `dark-only set`:
  - contains `enum class DsAppearance(val id: String) { Dark("dark") }`
  - contains `fun dsSystemAppearance(): DsAppearance = DsAppearance.Dark`
  - does not contain `isSystemInDarkTheme`
- `renderThemeBridgeKt`:
  - contains `package agency.izzy.ds.generated`
  - contains `LocalDsRenderOverride provides DsRenderOverride(DsBrand.fromId(brand), DsAppearance.fromId(appearance))`
- `unsupported type`: a UI `shadow` token throws `TokenValueError` matching `/shadow\.card.*shadow/`.
- `constantObjectFiles` returns `dist/android/kotlin/agency/izzy/ds/tokens/DsSpace.kt`, which:
  - contains `object DsSpace {`, `val inlineMd = 16.dp` and `// Do not edit directly, this file was auto-generated.`
  - does not contain `Generated on`

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/theme.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- Group objects and property names come only from `platformNames(...).android`, split on the first `.`.
- Enum entries and instance names go through `kotlinIdentifier` on the UpperCamel form.
- Enum ids go through `kotlinString`.
- The default brand is the default permutation's brand if the theme contains it, otherwise `brands[0]`.

- [ ] **Step 4: Run them to verify they pass**

Run: the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/android/tokens test/adapters/android/theme.test.ts test/adapters/android/fixtures.ts
git commit -m "feat(android): generate per-brand theme values, render override and theme bridge"
```

### Task 4: Typography, fonts, Material theme, render matrix and `generate`

**Files:**
- Create: `src/adapters/android/tokens/typography.ts`, `src/adapters/android/tokens/render-material.ts`, `src/adapters/android/tokens/matrix.ts`, `src/adapters/android/tokens/output.ts`
- Modify: `src/adapters/android/tokens/transforms.ts` (add `izzy-ds/android/typography`)
- Test: `test/adapters/android/material.test.ts`, `test/adapters/android/matrix.test.ts`, `test/adapters/android/output.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3 (`resolveM3Mapping`, `M3Mapping`, `androidOutputOptionsFrom`, `androidDistDir`); Plan 0 `RenderConfig`, `Tier`, `PlatformTokenOutput`, `readTextSafe`.
- Produces:

```ts
// typography.ts
export const GENERIC_FAMILIES: Readonly<Record<string, string>>;   // 'sans-serif'/'serif'/'monospace'/'system-ui' → 'FontFamily.SansSerif'/'Serif'/'Monospace'/'Default'
export function fontFamilyProperty(family: string): string;        // 'Space Grotesk' → 'spaceGrotesk' (lowerCamel, through kotlinIdentifier)
export function fontFamiliesFor(set: ResolvedSet, brands: string[]): AndroidModel['fontFamilies'];   // two families with one property → TokenValueError naming both
export function textStyleLiteral(token: string, value: unknown, familyVal: (family: string) => string, basePx: number): string;
                                   // familyVal: generic → GENERIC_FAMILIES entry, custom → 'fonts.<property>'
// render-material.ts
export function renderMaterialKt(model: AndroidModel, options: AndroidOutputOptions, roles: M3Mapping): string;
  // DsFonts, LocalDsFonts, DsFontWeights, the font helpers, typography values and builders, ColorSchemes, Typography, Shapes, @Composable DsTheme.
  // It imports no R class and names no font resource.
// matrix.ts
export interface MatrixConfig {
  key: string;            // `${brand}.${appearance}.${direction}.${textSize}.${locale}`; preview name and file stem
  config: RenderConfig; qualifier: string; fontScale: 1 | 2; night: boolean;
  tiers: Tier[]; screenshotEngine: 'jvm' | 'emulator';
}
export interface RenderMatrix { version: 1; defaultBrand: string; brands: string[]; appearances: string[]; configs: MatrixConfig[] }
export const PSEUDO_LOCALE_ENGINE: 'jvm' | 'emulator';       // 'jvm' unless Task 19 decides otherwise
export const RTL_LANGUAGES: readonly string[];               // ['ar','dv','fa','he','iw','ku','ps','sd','ug','ur','yi']
export function androidQualifier(bcp47: string): string;     // 'fr' → 'fr', 'fr-CA' → 'fr-rCA', 'ar-XB' → 'ar-rXB', 'zh-Hant-TW' → 'b+zh+Hant+TW'
export function buildRenderMatrix(set: ResolvedSet, config: Config, options: AndroidOutputOptions): RenderMatrix;
export function renderMatrixKt(matrix: RenderMatrix, packageName: string): string;   // annotation class DsMatrix: one @Preview per jvm config
// output.ts
export const RENDER_MATRIX_FILE = 'izzy-ds-render-matrix.json';
export const MATERIAL_ROLES_FILE = 'izzy-ds-material-roles.json';
export const androidTokenOutput: PlatformTokenOutput;
export function loadRenderMatrix(root: string, config: Config): Promise<RenderMatrix | null>;   // <androidDistDir(config)>/RENDER_MATRIX_FILE via readTextSafe; null when absent
export function loadMaterialRoles(root: string, config: Config): Promise<M3Mapping | null>;     // <androidDistDir(config)>/MATERIAL_ROLES_FILE; null when absent
```

The matrix is generated in the home over the theme's brands. Each app narrows it to the brands it ships when it renders (Task 9). The matrix carries no per-app setting.

**Matrix rules:**
- Base combinations `C(B, A)` for a brand B and appearance A:
  - `(ltr, default, src)` and `(ltr, largest, src)`
  - `(rtl, default, ar-XB)` and `(rtl, largest, ar-XB)`
  - `(ltr, default, en-XA)`
- The nightly set has, for every theme brand B and every resolver appearance A, all 5 configs of `C(B, A)`. For every real locale L ≠ source, it also has `(dir(L), default, L)` and `(dir(L), largest, L)`.
  - That gives `brands × appearances × (5 + 2 × (locales − 1))` configs.
- PR is a subset of the nightly set: the four non-pseudo-long configs of `C(defaultBrand, A)` for `A ∈ prAppearances ∩ set.appearances` (the default appearance if that is empty), plus `en-XA` for the default appearance only.
- PR configs get `tiers ['pr','nightly']`, and every other config gets `['nightly']`.
- `night` comes from `appearanceMode[A]`.
- Pseudo-locale configs use `screenshotEngine = PSEUDO_LOCALE_ENGINE`; all others use `'jvm'`.
- Each `@Preview` sets:
  - `name = key`, `group = "<brand>/<appearance>"`;
  - `locale = qualifier`, `fontScale`, and `uiMode = UI_MODE_NIGHT_YES|NO or UI_MODE_TYPE_NORMAL`.

  Android Studio applies no brand or high-contrast override, so it shows those previews in the default theme. The kit tester applies the bridge.

- [ ] **Step 1: Write the failing tests**

`material.test.ts`. Typography tokens:
- `typography.body.md` `{ fontFamily: 'Space Grotesk', fontSize: {16,'px'}, fontWeight: 400, lineHeight: 1.5, letterSpacing: {0,'px'} }`
- `typography.code.sm` `{ fontFamily: ['JetBrains Mono','monospace'], fontSize: {0.875,'rem'}, fontWeight: 'medium', lineHeight: 1.4, letterSpacing: {0,'px'} }`

Output options are the defaults. `renderMaterialKt` gets an explicit `M3Mapping` from the helper `fixtureRoles()` (added to `test/adapters/android/fixtures.ts`): every colour role → `color.text.default`, every type role → `typography.body.md`, every shape → `radius.control`.

Tests:
- `textStyleLiteral` → `TextStyle(fontFamily = fonts.spaceGrotesk, fontSize = 16.sp, fontWeight = FontWeight(400), lineHeight = 1.5.em, letterSpacing = 0.sp)`.
- `renderMaterialKt` contains:
  - `data class DsFonts(val jetBrainsMono: FontFamily, val spaceGrotesk: FontFamily)`
  - `val LocalDsFonts = staticCompositionLocalOf<DsFonts> { error(`, with a message that names `DsFonts` and `DsTheme(fonts = …)`
  - `object DsFontWeights {`, with `val spaceGrotesk: List<FontWeight> = listOf(FontWeight(400))` and `val jetBrainsMono: List<FontWeight> = listOf(FontWeight(500))`
  - `fun dsVariableFontFamily(@FontRes resId: Int, weights: List<FontWeight>): FontFamily` and `fun dsStaticFontFamily(weights: List<FontWeight>, resIds: List<Int>): FontFamily`
  - `internal fun dsTypographyIzzyDark(fonts: DsFonts): DsTypographyValues`
  - `internal val DsColorSchemeIzzyDark = darkColorScheme(` with exactly 48 `= DsValuesIzzyDark.color.` role arguments
  - `internal val DsColorSchemeIzzyLight = lightColorScheme(`
  - `brand: DsBrand = LocalDsRenderOverride.current?.brand ?: DsBrand.Izzy`
  - `appearance: DsAppearance = LocalDsRenderOverride.current?.appearance ?: dsSystemAppearance()`
  - `fonts: DsFonts = LocalDsFonts.current`
  - `MaterialTheme(colorScheme = `
- `renderMaterialKt` doesn't match `/import [\w.]+\.R\b|R\.font\./`. The home's output never names an app resource.
- Generic families: `['monospace']` → `FontFamily.Monospace`, and `'system-ui'` → `FontFamily.Default`.
- A set whose typography uses only generic families emits `class DsFonts` with no properties, and `fonts: DsFonts = DsFonts()`.
- `fontFamiliesFor` throws `TokenValueError` naming both families when `Space Grotesk` and `space-grotesk` (test inputs) map to one property.

`matrix.test.ts`:
- `androidQualifier` vectors.
- Brand `izzy`, appearances `['dark','light']`, `sourceLocale 'en'`, `locales ['en','fr']`:
  - PR keys (sorted) are `['izzy.dark.ltr.default.en','izzy.dark.ltr.default.en-XA','izzy.dark.ltr.largest.en','izzy.dark.rtl.default.ar-XB','izzy.dark.rtl.largest.ar-XB','izzy.light.ltr.default.en','izzy.light.ltr.largest.en','izzy.light.rtl.default.ar-XB','izzy.light.rtl.largest.ar-XB']`.
  - Nightly-only keys are the 4 `fr` keys plus `izzy.light.ltr.default.en-XA`, for 14 configs in total (1 × 2 × 7).
- Brands `izzy` and `beta`, appearances `dark`, `light`, `high-contrast`, same locales:
  - PR keys are the same 9 (default brand only);
  - there are 42 configs in total (2 × 3 × 7);
  - every (brand, appearance) pair is present;
  - `beta.high-contrast.ltr.largest.fr` is present with `night: false`.
- Dark-only gives 5 PR keys.
- Output options `brands ['izzy']` with the two-brand set → no `beta` keys.
- `renderMatrixKt` contains `@Preview(name = "izzy.dark.rtl.largest.ar-XB", group = "izzy/dark", locale = "ar-rXB", fontScale = 2f, uiMode = Configuration.UI_MODE_NIGHT_YES or Configuration.UI_MODE_TYPE_NORMAL)` and `annotation class DsMatrix`.

`output.test.ts`. The set is Task 3's fixture plus the two typography tokens above. The config has `outputOptions.android` = `fixtureRoles()` as explicit maps, and no `platforms.android` block, as in a tokens-only home.
- `generate(set, config)` returns exactly:
  - `dist/android/kotlin/agency/izzy/ds/tokens/{DsRadius,DsSpace,DsTheme,DsMaterialTheme,DsMatrix}.kt`
  - `dist/android/kotlin/agency/izzy/ds/generated/IzzyDsThemeBridge.kt`
  - `dist/android/izzy-ds-render-matrix.json`
  - `dist/android/izzy-ds-material-roles.json`, which parses to the resolved `M3Mapping`
- Running `generate` twice is byte-identical.
- No path is `dist/registry.json`, and no returned file contains `R.font.` or an `import` of an `R` class.
- With `outputOptions.android` = `{}` (all `'auto'`), `generate` on the same set rejects with one `M3MappingError` that lists `colorScheme.primary` among its roles. No file is returned, so nothing falls back to Material's baseline colours.
- `loadMaterialRoles` and `loadRenderMatrix` read from `dist/android/` for role `both`, and from `.izzy-ds/home/dist/android/` for a consumer. Both return `null` when the file is absent.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/material.test.ts test/adapters/android/matrix.test.ts test/adapters/android/output.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- **Font families:** one `DsFonts` property per distinct custom family (the first entry of a typography token's `fontFamily`, when that isn't generic). `DsFontWeights.<property>` lists the union of that family's `fontWeight` values, sorted.
  - `dsVariableFontFamily` emits one `Font(resId, weight = w, variationSettings = FontVariation.Settings(FontVariation.weight(w)))` per weight, under `@OptIn(ExperimentalTextApi::class)`, as the Compose fonts docs show.
  - `dsStaticFontFamily` pairs `weights[i]` with `resIds[i]`. Lists of different lengths throw `IllegalArgumentException`.
  - Generic first entries map through `GENERIC_FAMILIES` and need no `DsFonts` property.
- **Typography values:** `@Immutable class DsTypographyValues`, `internal val LocalDsTypography`, `object DsTypography` accessors that read it, and one `internal fun dsTypography<Brand><Appearance>(fonts: DsFonts): DsTypographyValues` per theme brand × appearance, built from the permutation's literals.
- **Theme function:** `DsTheme(brand, appearance, fonts: DsFonts = LocalDsFonts.current, content)` provides `LocalDsValues` and `LocalDsFonts`, plus `LocalDsTypography` = `remember(brand, appearance, fonts) { dsTypography…(fonts) }`. It wraps `MaterialTheme(colorScheme, typography, shapes, content)`.
  - Use `darkColorScheme` when `appearanceMode` is `dark`, otherwise `lightColorScheme`.
  - Shapes are `RoundedCornerShape(<radius accessor>)`.
- **Role arguments** come only from the `M3Mapping`. Every one of the 48 colour, 15 type and 5 shape roles gets a token accessor, and no Material default is left in place.
- **`generate`:**
  1. Read `androidOutputOptionsFrom(config)`. It never reads `platforms.android`.
  2. `resolveM3Mapping` over the default permutation's UI tokens and their types. An `M3MappingError` propagates, so `izzy-ds build` fails with every unmapped role and writes nothing.
  3. `permutationLiterals` → `buildAndroidModel` → `fontFamiliesFor(set, model.brands)`.
  4. Return the constant objects, `DsTheme.kt`, `DsMaterialTheme.kt`, `DsMatrix.kt`, the bridge, `JSON.stringify(matrix, null, 2) + '\n'` and `JSON.stringify(mapping, null, 2) + '\n'`, all under `ANDROID_DIST`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/adapters/android`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/android/tokens test/adapters/android
git commit -m "feat(android): generate Material 3 theme, fonts and the full brand × appearance matrix"
```

### Task 5: Tool report parsers and path mapping

**Files:**
- Create: `src/adapters/android/paths.ts`, `src/adapters/android/reports.ts`
- Modify: `package.json` (dependency `fast-xml-parser` `5.11.2`, exact)
- Test: `test/adapters/android/reports.test.ts`, fixtures `test/fixtures/android/reports/*`

**Interfaces:**
- Produces:

```ts
export function toolPathToRepo(root: string, realRoot: string, reported: string): string | null;  // file:// URIs, absolute, relative, realpath, '\'; null = outside root
export interface ToolFinding { tool: 'detekt' | 'lint'; ruleId: string; file: string; line?: number; column?: number; message: string; symbol?: string; snippet?: string }
export interface Parsed { findings: ToolFinding[]; outsideRoot: string[] }
export function decodeIzzySuffix(message: string): { message: string; symbol?: string; snippet?: string };
export function parseDetektSarif(sarif: string, root: string, realRoot: string): Parsed;   // SARIF ruleId 'detekt.IzzyDs.DsTokenUse' → 'IzzyDs.DsTokenUse' (same in v1 and v2)
export function parseLintXml(xml: string, root: string, realRoot: string): Parsed & { baselineApplied: boolean };
export function findingRuleId(f: ToolFinding): string;
```

- `findingRuleId` maps:
  - `IzzyDs.DsTokenUse` → `android/ds-token-use`
  - `IzzyDs.DsRawValue` → `android/ds-raw-value`
  - `IzzyDs.DsHardcodedText` → `android/ds-hardcoded-text`
  - `Compose.<Id>` → `android/compose-rules.<Id>`
  - a lint id → `android/lint.<Id>`
- Message suffix written by the Kotlin rules: ` [izzy-ds:symbol=<pct>;snippet=<pct>]`. Values are UTF-8, with every byte outside `[A-Za-z0-9._~-]` percent-encoded.

- [ ] **Step 1: Write the failing tests**

- `toolPathToRepo('/var/folders/x/repo', '/private/var/folders/x/repo', 'file:///private/var/folders/x/repo/app/src/A.kt')` → `'app/src/A.kt'`.
- A relative `'app/src/A.kt'` → the same.
- `('C:\\repo', 'C:\\repo', 'C:\\repo\\app\\A.kt')` → `'app/A.kt'`.
- `'/etc/x.kt'` → `null`.
- `decodeIzzySuffix('Use a registry token [izzy-ds:symbol=ServicesScreen;snippet=Modifier.padding%2813.dp%29]')` deep-equals `{ message: 'Use a registry token', symbol: 'ServicesScreen', snippet: 'Modifier.padding(13.dp)' }`.
- `parseDetektSarif` on `detekt-v1.sarif` and `detekt-v2.sarif`. Each has one IzzyDs result, one `Compose.ModifierMissing`, and one outside-root URI.
  - `findings.map(findingRuleId)` is `['android/ds-token-use','android/compose-rules.ModifierMissing']`;
  - `outsideRoot` has length 1.
- `parseLintXml` on a report with `HardcodedText` at `app/src/main/res/layout/a.xml:12:9` and a `LintBaseline` issue:
  - one `android/lint.HardcodedText` finding;
  - `baselineApplied === true`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/reports.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** with `fast-xml-parser` (`ignoreAttributes: false`), and `JSON.parse` for SARIF 2.1.0 (`runs[].results[].locations[0].physicalLocation`).

- [ ] **Step 4: Run them to verify they pass**

Run: the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json src/adapters/android/paths.ts src/adapters/android/reports.ts test/adapters/android/reports.test.ts test/fixtures/android/reports
git commit -m "feat(android): parse detekt SARIF and Lint XML into repo-relative findings"
```

### Task 6: Suppression markers and token usage

**Files:**
- Create: `src/adapters/android/kotlin-text.ts`, `src/adapters/android/suppressions.ts`, `src/adapters/android/usage.ts`
- Test: `test/adapters/android/suppressions.test.ts`, `test/adapters/android/usage.test.ts`

**Interfaces:**
- Consumes: Plan 0 `Finding`, `RegistryToken`, `indexRegistry`; Task 1 (`AndroidOptions`, `M3Mapping`).
- Produces:

```ts
export function splitKotlin(src: string): { code: string; comments: { text: string; line: number }[] };  // comment and string-literal text blanked (newlines kept); ${…} code kept
export interface SuppressionIds { kotlin: string[]; lint: string[] }
export function suppressionIds(options: AndroidOptions): SuppressionIds;
export function findKotlinSuppressions(file: string, src: string, ids: SuppressionIds): Finding[];
export function findXmlSuppressions(file: string, src: string, ids: SuppressionIds): Finding[];
export function androidAliases(roles: M3Mapping): Record<string, string>;   // 'MaterialTheme.colorScheme.primary' → roles.colorScheme.primary; likewise typography/shapes
                                                                            // roles come from the generated izzy-ds-material-roles.json (Task 4 loadMaterialRoles)
export function tokenUsageInSource(src: string, index: Map<string, RegistryToken>, aliases: Record<string, string>): string[];   // sorted, unique token names
```

**What counts as a suppression:**
- Kotlin markers: `@Suppress`, `@file:Suppress`, `@SuppressWarnings`, `@SuppressLint`, `//noinspection`.
- XML markers: `tools:ignore`, `<!--suppress … -->`.
- The marker must name an id in `ids`, after normalising `RuleSet:Rule`, `detekt:` and `detekt.`:
  - `ids.kotlin` = `['IzzyDs','DsTokenUse','DsRawValue','DsHardcodedText','DsUnparsableSource','all']`, plus `Compose` and its rule ids when `composeRules` is on;
  - `ids.lint` = `['HardcodedText','AndroidLintHardcodedText','all']`, plus the compose-lints ids when `composeLints` is on.
- The reason (Global Constraints) is `// izzy-ds: <reason>` in Kotlin, or `<!-- izzy-ds: <reason> -->` in XML, on the same line or the line directly above.
- Each marker becomes `{ rule: 'android/inline-suppression', scope: 'android', stage: 'source', file, line, message: '<marker> suppresses <ids>', snippet: <marker>, suppression: { marker, reason } }`.

- [ ] **Step 1: Write the failing tests**

- Each of these yields one finding with its `marker` and line:
  - `@Suppress("DsTokenUse")`
  - `@Suppress("IzzyDs:DsTokenUse")`
  - `@Suppress("detekt:IzzyDs:DsTokenUse")`
  - `@Suppress("IzzyDs")`
  - `@SuppressWarnings("DsRawValue")`
  - `@file:Suppress("all")`
  - `@SuppressLint("HardcodedText")`
  - `//noinspection HardcodedText`
- `@Suppress("MagicNumber")` yields none.
- A marker inside a string literal yields none.
- `// izzy-ds: approved by S. Bozhko: legacy export` above a marker → `reason === 'approved by S. Bozhko: legacy export'`. Without it → `undefined`.
- XML:
  - `tools:ignore="HardcodedText"` with `<!-- izzy-ds: decorative label -->` on the line above → reason `'decorative label'`;
  - `<!--suppress HardcodedText -->` → one finding;
  - `tools:ignore="MissingTranslation"` → none.
- Usage: `Modifier.padding(DsSpace.inlineMd).background(DsColor.\`is\`)` plus `MaterialTheme.colorScheme.primary` (→ `color.action.primary`), with `DsColor.textMuted` only in a comment and in a string → `['color.action.primary','color.is','space.inline.md']`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/suppressions.test.ts test/adapters/android/usage.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** `splitKotlin` as a single-pass lexer for `//`, nested `/* */`, `"…"`, `"""…"""`, char literals and `${…}` (with brace depth).

- [ ] **Step 4: Run them to verify they pass**

Run: the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/android/kotlin-text.ts src/adapters/android/suppressions.ts src/adapters/android/usage.ts test/adapters/android
git commit -m "feat(android): report inline suppressions and token usage from Kotlin and XML"
```

### Task 7: Pinned tool list, `izzy-ds tools fetch android`, Java and tool versions

**Files:**
- Create: `native/android/external-tools.json` (the six entries in Global Constraints)
- Create: `src/adapters/android/exec.ts`, `src/adapters/android/tools.ts`, `src/adapters/android/java.ts`, `src/adapters/android/versions.ts`, `src/cli/commands/tools.ts`
- Modify: `src/cli/program.ts` (one `register` line), `compat.json` (add `java: "21"`, `detekt-2: "2.0.0-alpha.6"`, `compose-rules-2: "0.6.8"`)
- Test: `test/adapters/android/tools.test.ts`, `test/adapters/android/java.test.ts`, `test/adapters/android/versions.test.ts`, `test/cli/tools.test.ts`

**Interfaces:**
- Consumes: Plan 0 `writeFileSafe`, `sha256`, `loadConfig`, `loadCompat`, `verifiedNativePath`, `NativeIntegrityError`.
- Produces:

```ts
// exec.ts
export interface ProcessResult { code: number | null; stdout: string; stderr: string; timedOut: boolean }
export type Runner = (cmd: string, args: string[], opts: { cwd: string; timeoutMs: number; env?: NodeJS.ProcessEnv }) => Promise<ProcessResult>;
export const runProcess: Runner;                 // spawn, shell:false; kills the process group on timeout
// tools.ts
export type Engine = 'v1' | 'v2';
export interface ExternalTool { id: 'detekt-cli' | 'compose-rules-detekt' | 'compose-rules-common-detekt'; engine: Engine; version: string; url: string; sha256: string; size: number; file: string; optional: boolean }
export const ANDROID_EXTERNAL_TOOLS: readonly ExternalTool[];  // import of native/android/external-tools.json (bundled by tsdown)
export function toolCacheDir(env: NodeJS.ProcessEnv): string;  // $IZZY_DS_CACHE_DIR/tools, else $XDG_CACHE_HOME/izzy-ds/tools, else ~/.cache/izzy-ds/tools
export function toolsFor(options: AndroidOptions | null, all: boolean): ExternalTool[];  // required tools + optional packs enabled in options (all → every tool)
export type ToolState = { path: string } | { problem: 'missing' | 'size-mismatch' | 'digest-mismatch'; path: string; expected: string; actual?: string };
export function verifiedToolPath(tool: ExternalTool, env: NodeJS.ProcessEnv): Promise<ToolState>;
export class ToolDigestError extends Error { readonly tool: ExternalTool; readonly actual: string }
export function fetchAndroidTools(opts: { env: NodeJS.ProcessEnv; tools: ExternalTool[]; fetchImpl?: typeof fetch }): Promise<{ tool: ExternalTool; path: string; status: 'cached' | 'downloaded' }[]>;
export function rulesJarPath(engine: Engine, pkgRoot?: string): Promise<string>;   // Plan 0 verifiedNativePath('native-dist/android/izzy-ds-detekt-rules-<engine>.jar', pkgRoot);
                                                                                // throws NativeIntegrityError when the manifest digest doesn't match
// java.ts
export interface JavaInfo { bin: string; major: number }   // bin: absolute real path (a PATH hit is resolved), so the trust store can digest it
export function resolveJava(options: AndroidOptions, env: NodeJS.ProcessEnv, run: Runner): Promise<JavaInfo | { problem: string }>;
// versions.ts
export const KIT_DIR = '.izzy-ds/android';
export function parseVersionCatalog(toml: string): Record<string, string>;   // the [versions] table only
export function androidToolVersions(root: string): Promise<Record<string, string | null>>;
```

**`izzy-ds tools fetch <platform> [--root <dir>] [--all]`** (Plan 6 owns `src/cli/commands/tools.ts`; `<platform>` accepts only `android` for now):
1. Load the config at `--root` (default: the current directory) if one exists, and pick the tools with `toolsFor(options, all)`.
2. For each tool:
   - If the cached file verifies (size, then SHA-256), report `cached`.
   - Otherwise download the pinned `https://` URL only.
     - Refuse a final URL that is not `https`.
     - Hold the bytes in memory and check size and SHA-256.
     - On a match, write atomically with `writeFileSafe(cacheDir, file, bytes)`.
     - On a mismatch, throw `ToolDigestError`: write nothing and leave any existing file untouched.
3. Print one line per tool: `<id> <engine> <version> <status> <path> <sha256>`.
4. Exit codes:
   - `0` when every tool verifies;
   - `2` on any `ToolDigestError` or network error, with the message naming the URL and both digests.

`check` and the edit-tier hook never call this command. A missing or mismatched tool during `check` is an `error` unit telling the user to run `izzy-ds tools fetch android`.

**`resolveJava`** looks in this order: `options.javaHome`, `IZZY_DS_JAVA_HOME`, `JAVA_HOME`, then `PATH`. It parses the major version from the `-version` stderr (`1.8.0_392` → 8). If the major differs from `compat.tools.java`, it returns a `problem` naming the pinned major and detekt#9772.

**`androidToolVersions`** returns:
- `java` (major, as a string) or `null`;
- `detekt` (`'1.23.8'` when the v1 JAR verifies) and `detekt-2` (`'2.0.0-alpha.6'`), each or `null`;
- `roborazzi`, `robolectric`, `accessibility-test-framework` and `composable-preview-scanner`, from `.izzy-ds/android/gradle/libs.versions.toml`;
- `compose-rules`, `compose-rules-2` and `compose-lint-checks`, only when enabled.

- [ ] **Step 1: Write the failing tests**

- `ANDROID_EXTERNAL_TOOLS` has 6 entries, and the v2 `detekt-cli` entry has `sha256 === 'sha256:d46ca62ea4d62769b5d5c3ba94d49fa9b80ba11c7dba74ddb6df7fcc2c19c5fd'`.
- `fetchAndroidTools`, with a fake `fetchImpl` and a test copy of a pin patched to the fake bytes' digest:
  - writes `<cache>/detekt-cli-1.23.8-all.jar` and returns `downloaded`;
  - a second call returns `cached` without fetching;
  - wrong bytes → `ToolDigestError`, no new file, and a pre-existing file is byte-identical afterwards;
  - an `http://` redirect target → rejects.
- `verifiedToolPath` returns `missing`, then `size-mismatch`, then `digest-mismatch` as the file changes.
- `rulesJarPath('v1', <temp package dir>)` returns the absolute JAR path when `native-dist/manifest.json` matches. After one flipped byte it rejects with `NativeIntegrityError` naming the JAR.
- `resolveJava`:
  - stderr `openjdk version "21.0.5" 2024-10-15` → `{ major: 21 }`, with `bin` an absolute path;
  - `"25.0.1"` → a problem matching `/21.*9772/`.
- `androidToolVersions` on a fixture with a kit catalog and no cache deep-equals `{ java: null, detekt: null, 'detekt-2': null, roborazzi: '1.77.0', robolectric: '4.17', 'accessibility-test-framework': '4.1.1', 'composable-preview-scanner': '0.9.3' }`, using a stub runner where `java` is missing.
- `test/cli/tools.test.ts`: `izzy-ds tools fetch ios` exits 2 naming the supported platforms; `tools fetch android` with an injected fake fetch prints 2 lines (no optional packs).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/tools.test.ts test/adapters/android/java.test.ts test/adapters/android/versions.test.ts test/cli/tools.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement as specified**

- [ ] **Step 4: Run them to verify they pass**

Run: the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add native/android/external-tools.json src/adapters/android/exec.ts src/adapters/android/tools.ts src/adapters/android/java.ts src/adapters/android/versions.ts src/cli/commands/tools.ts src/cli/program.ts compat.json test/adapters/android test/cli/tools.test.ts
git commit -m "feat(android): pin detekt engines and add 'izzy-ds tools fetch android'"
```

### Task 8: Source stage with engine routing

**Files:**
- Create: `src/adapters/android/detekt-config.ts`, `src/adapters/android/source.ts`
- Test: `test/adapters/android/source.test.ts`, fixtures `test/fixtures/android/source-repo/`

**Interfaces:**
- Consumes: Tasks 1, 4 (`loadMaterialRoles`), 5, 6 and 7; Plan 0 `AdapterContext`, `CheckUnitResult`, `Registry`, `yamlScalar`, `NativeIntegrityError`.
- Produces:

```ts
export function renderDetektYaml(registry: Registry, roles: M3Mapping, options: AndroidOptions, engine: Engine): string;
export interface SourceDeps { run: Runner; env: NodeJS.ProcessEnv; rulesJar: (engine: Engine) => Promise<string> }   // the adapter passes Task 7 rulesJarPath
export function detektArgs(engine: Engine, p: { cli: string; files: string[]; yml: string; plugins: string[]; realRoot: string; sarif: string }): string[];
export function runAndroidSource(ctx: AdapterContext<AndroidOptions>, deps: SourceDeps): Promise<CheckUnitResult[]>;
```

**`detektArgs`:**
- Both engines: `['-jar', cli, '--input', <files>, '--config', yml, '--build-upon-default-config', '--disable-default-rulesets', '--plugins', <plugins>, '--base-path', realRoot, '--report', 'sarif:' + sarif]`.
- v1 joins files and plugins with `,`.
- v2 joins them with `path.delimiter`, and adds `'--fail-on-severity', 'never'`.

**Behaviour:**
1. Files in scope: the scope's files (or everything matching `platforms.android.source`), minus `platforms.android.generated`, `registry.generated.android` and `.izzy-ds/**`.
2. Suppression findings (Task 6) are collected for every file.
3. Preconditions:
   - The Material role mapping, from `loadMaterialRoles(root, config)`. If it is absent, return one `error` unit `android:source:roles`, naming `<androidDistDir>/izzy-ds-material-roles.json` and `izzy-ds build` (`izzy-ds sync` in a consumer).
   - Java (Task 7), plus the verified tools and `deps.rulesJar(engine)` for v1, and for v2 when needed.
   - A problem, including a `NativeIntegrityError` naming the rules JAR, gives one `error` unit, `android:source:detekt`, whose `detail` names the fix.
4. v1:
   - Write `.izzy-ds/cache/android/detekt-v1.yml`.
   - Run in chunks of 400 files (timeout `detektSeconds`).
   - Exit 0 or 2 → parse the SARIF.
   - Anything else → an `error` unit with the last 40 stderr lines.
5. Files v1 reports as `DsUnparsableSource` are re-run through v2 the same way, with `detekt-v2.yml` and the v2 JARs.
   - v2 findings replace v1's for those files.
   - A file v2 also reports as `DsUnparsableSource` → `not-run`, detail `neither detekt 1.23.8 (Kotlin 2.0.21) nor 2.0.0-alpha.6 (Kotlin 2.4.10) could parse this file`.
6. Units are `android:source:detekt:<file>`, with `detail` `engine: detekt 1.23.8` or `engine: detekt 2.0.0-alpha.6`:
   - findings, including suppressions → `fail`;
   - otherwise `pass`.
7. Lint runs only when `tier !== 'edit'`, and only if XML files are in scope or `composeLints` is on.
   - Command: `<gradleRoot>/gradlew <module>:lint<Variant> -Pizzyds.lint=true -Pandroid.experimental.lint.defaultBaselineConvention=false --console=plain`.
   - Parse `<module dir>/build/reports/lint-results-<variant>.xml` into units `android:source:lint:<file>`.
   - `baselineApplied`, a non-zero exit or a missing report → `error` unit `android:source:lint`.
8. Any `outsideRoot` path → `error` unit `android:source:paths`.

**`renderDetektYaml(engine)`:**
- `IzzyDs.DsTokenUse.registrySymbols`: every `names.android` in the registry.
- `IzzyDs.DsTokenUse.aliasSymbols`: the keys of `androidAliases(roles)`.
- `Compose.Material2.active: true` when `composeRules` is on.
- Nothing engine-specific beyond that.

- [ ] **Step 1: Write the failing tests** (a fake runner writes canned SARIF/XML to the requested paths)

- `edit tier runs detekt v1 only and never gradlew`:
  - one call, with `args.slice(0,2)` equal to `['-jar', v1CliPath]`;
  - the args include `--disable-default-rulesets` and `--build-upon-default-config`, and not `--baseline`.
- `v2 arguments use the path delimiter and --fail-on-severity never`.
- `routes an unparsable file to v2`:
  - v1 reports `DsUnparsableSource` for `Modern.kt` → a second call uses the v2 CLI with only `Modern.kt`;
  - the unit has detail `engine: detekt 2.0.0-alpha.6`;
  - v2's findings appear.
- `a file neither engine parses is not-run, never error`.
- `pr tier also runs lint` with both `-P` flags.
- `maps SARIF to a fail unit` and deep-equals its `Finding`.
- `exit 1 → error; timeout → error`.
- `a missing v2 CLI only matters when routing is needed`: it gives an `error` unit naming `izzy-ds tools fetch android`.
- `a rules JAR that fails native verification → error unit naming it`, and no detekt call.
- `no izzy-ds-material-roles.json → one error unit android:source:roles`. In a consumer config its detail names `.izzy-ds/home/dist/android/izzy-ds-material-roles.json`.
- `Java 25 → error unit`.
- `LintBaseline → error`.
- `generated and .izzy-ds files never reach --input`.
- `a reason-less suppression appears as a finding with suppression.reason undefined`.
- `renderDetektYaml` parses with `yaml`, and `registrySymbols` contains `'DsColor.textDefault'`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/source.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement as specified in Behaviour**

- [ ] **Step 4: Run them to verify they pass**

Run: the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/android/detekt-config.ts src/adapters/android/source.ts test/adapters/android/source.test.ts test/fixtures/android/source-repo
git commit -m "feat(android): run detekt v1 with v2 fallback and Lint, unsuppressed"
```

### Task 9: Rendered stage

**Files:**
- Create: `src/adapters/android/render-results.ts`, `src/adapters/android/emulator.ts`, `src/adapters/android/rendered.ts`
- Test: `test/adapters/android/rendered.test.ts`, fixtures `test/fixtures/android/rendered/`

**Interfaces:**
- Consumes: Task 4 `RenderMatrix`, `loadRenderMatrix`; Task 7 `Runner`, `KIT_DIR`; Plan 0 `isCI`; Plan 2 `renderedUnitId`.
- Produces:

```ts
// render-results.ts — written by the kit (Tasks 22, 24)
export interface AtfResult { check: string; type: 'ERROR' | 'WARNING' | 'INFO' | 'NOT_RUN' | 'RESOLVED' | 'SUPPRESSED'; element: string; message: string }
export interface RenderUnitResult { version: 1; run: string; engine: 'jvm' | 'emulator'; component: string; state: string; configKey: string;
  screenshot: { path: string } | null; a11y: AtfResult[] | null; pseudoApplied: boolean | null; error: string | null }
export interface PlannedRun { version: 1; run: string; engine: 'jvm' | 'emulator'; planned: { component: string; state: string; configKey: string }[] }
export interface GalleryList { version: 1; run: string; entries: { component: string; state: string }[] }
export const renderUnitResultSchema: ZodType<RenderUnitResult>;
export const plannedRunSchema: ZodType<PlannedRun>;
export const galleryListSchema: ZodType<GalleryList>;
export const roborazziSummarySchema: ZodType<{ results: { type: 'added' | 'changed' | 'unchanged' | 'recorded'; golden_file_path: string; diff_percentage?: number }[] }>;
// emulator.ts
export function hasOnlineDevice(run: Runner, env: NodeJS.ProcessEnv): Promise<boolean>;   // `adb devices`: a line ending in '\tdevice'
export function collectEmulatorResults(moduleDir: string, root: string, runId: string): Promise<{ results: RenderUnitResult[]; planned: PlannedRun[] }>;
// rendered.ts
export interface RenderedDeps { run: Runner; env: NodeJS.ProcessEnv; runId?: string }
export function runAndroidRendered(ctx: AdapterContext<AndroidOptions>, deps: RenderedDeps): Promise<CheckUnitResult[]>;
```

**Behaviour:**
1. `tier === 'edit'` → `[]`, with no process calls.
2. Read the matrix with `loadRenderMatrix(root, config)`, from `<androidDistDir>/izzy-ds-render-matrix.json`. If it is missing, return an `error` unit, `android:rendered:matrix`.
3. App brands are `options.brands`, defaulting to every `matrix.brands` entry. A brand missing from the matrix → one `error` unit, `android:rendered:matrix`, naming the brand and `platforms.android.options.brands`.
4. Expected units: android specs whose `name ∈ scope.components` × `states` × the selected configs × checks `screenshot` and `a11y`.
   - Selected configs are those whose tiers include `ctx.tier` and that are either PR configs (`tiers` includes `pr`, the theme's default brand) or have a brand among the app brands.
   - Spec-less gallery entries (screens, such as Task 25's `ServicesList`) have no spec. When `scope.all`, each `(component, state)` the JVM run planned or listed in its gallery gets the same units over the selected configs. Without a spec there is no "missing preview" gap for them.
5. If there is no gallery (`.izzy-ds/android/settings.gradle.kts` is absent, or the module build file lacks `agency.izzy.ds.android`), every unit is `not-run` without `requires`, detail `no Android gallery: apply the agency.izzy.ds.android plugin (izzy-ds adopt proposes it)`.
6. `inCi = isCI()`. In CI with `!hasOnlineDevice` → an `error` unit, `android:rendered:emulator`.
7. The JVM run always happens:
   `gradlew <module>:compareRoborazzi<Variant> -Pizzyds.tier=<t> -Pizzyds.components=<csv> -Pizzyds.brands=<csv of app brands> -Pizzyds.a11y=<inCi ? 'off' : 'jvm'> -Pizzyds.run=<runId> -Pizzyds.out=<abs .izzy-ds/cache/android/rendered>`
   - Inputs: the per-unit JSON, the planned files, the gallery list, and `<moduleDir>/build/test-results/roborazzi/<variant>/results-summary.json`.
8. The emulator run happens in CI only:
   `gradlew <module>:connected<Variant>AndroidTest -Pandroid.testInstrumentationRunnerArguments.class=agency.izzy.ds.kit.IzzyDsGalleryA11yTest -Pandroid.testInstrumentationRunnerArguments.izzyds.tier=<t> -Pandroid.testInstrumentationRunnerArguments.izzyds.components=<csv> -Pandroid.testInstrumentationRunnerArguments.izzyds.brands=<csv> -Pandroid.testInstrumentationRunnerArguments.izzyds.run=<runId>`
   - Results come from `collectEmulatorResults` (`<moduleDir>/build/outputs/connected_android_test_additional_output/**/izzy-ds/*.json`). Task 20 may switch this one function to `adb pull`.
9. Integrity:
   - A non-zero Gradle exit → one `error` unit per engine (`android:rendered:jvm`/`:emulator`), with the last 40 log lines, and no `pass` units from that engine.
   - JSON from another `run` is ignored.
   - A planned entry with no result → `error`.
10. The `screenshot` unit for `(C, s, config)`, checked in this order:
   1. No preview, meaning the JVM ran and `(C, s, key)` is not planned → `not-run`, no `requires`, detail `no @Preview with @DsState("<C>","<s>") and @DsMatrix`.
   2. The result has an `error`, or `pseudoApplied === false` → `error`.
   3. Outside CI → `not-run`, `requires: 'ci-environment'`, detail `local preview: unchanged`, `… changed <d>%` or `… no golden`.
   4. In CI, with `requires: 'ci-environment'`:
      - `changed` → `fail` `android/screenshot-changed` (message with `diff_percentage`);
      - `added` → `fail` `android/screenshot-missing-golden`;
      - otherwise `pass`.
      - For `screenshotEngine 'emulator'` configs, the emulator's captured PNG must exist, and the unit is then `pass`.
11. The `a11y` unit, checked in this order:
    1. `(C, s)` missing from the gallery list → `not-run`, no `requires`, detail `no gallery entry for <C>/<s>`.
    2. Outside CI → `not-run`, `requires: 'ci-environment'`, detail summarising the local JVM ATF: `local JVM ATF: 1 ERROR TouchTargetSizeCheck at ds.topbar.lang`, `… no issues`, or `… unavailable`.
    3. In CI, from the emulator result, with `requires: 'ci-environment'`:
       - `error` → `error`;
       - `ERROR` results (plus `WARNING` when `a11yFailOn === 'warning'`) → `fail` `android/a11y.<check>`, `render: { component, state, config, element, check: 'a11y' }`;
       - otherwise `pass`.
12. Ids are always `renderedUnitId('android', C, s, config, check)`.

- [ ] **Step 1: Write the failing tests** (the fake runner writes fixture JSON for the run id; `isCI` is mocked with `vi.mock('../../../src/core/env.js')`)

- `edit tier returns [] and runs nothing`.
- `in CI, a screenshot and an a11y unit exist per config`:
  - the ids equal `renderedUnitId('android','Button','disabled',{ brand:'izzy', appearance:'dark', direction:'rtl', textSize:'largest', locale:'ar-XB' },'screenshot')` and the `'a11y'` variant;
  - both have `requires === 'ci-environment'`.
- `outside CI both units are not-run with requires`:
  - their details contain `local preview:` and `local JVM ATF:`;
  - `-Pizzyds.a11y=jvm` was passed;
  - there was no `connected…AndroidTest` call.
- `a missing preview → not-run without requires`, both in and outside CI.
- `a state missing from the gallery → a11y not-run without requires`.
- `a WARNING fails at a11yFailOn 'warning' and passes at 'error'` (CI).
- `changed → android/screenshot-changed with render.check 'screenshot' and the full RenderConfig` (CI).
- `Gradle exit 1 → one error unit, no pass units`.
- `another run's JSON is ignored; a planned unit with no result → error`.
- `CI with no device → error`.
- `pseudoApplied false → error`.
- `nightly with two brands and high-contrast yields units for beta and high-contrast`. This uses the 42-config fixture matrix from Task 4.
- `app brands ['izzy'] on that matrix at nightly`: there are no `beta` units, the PR configs' units are unchanged, and `-Pizzyds.brands=izzy` was passed. App brands `['gamma']` → one `error` unit `android:rendered:matrix` naming `gamma`.
- `a consumer config reads the matrix from .izzy-ds/home/dist/android/`.
- `a spec-less planned entry ServicesList/default gets a screenshot and an a11y unit per selected config` at `scope.all`, and none when the scope lists only `Button`.
- `scope.components is honoured and passed as -Pizzyds.components=Button`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/rendered.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement as specified in Behaviour**

`runId` defaults to `<Date.now()>-<4 random hex>`.

- [ ] **Step 4: Run them to verify they pass**

Run: the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/android/render-results.ts src/adapters/android/emulator.ts src/adapters/android/rendered.ts test/adapters/android/rendered.test.ts test/fixtures/android/rendered
git commit -m "feat(android): turn Roborazzi and ATF results into per-check rendered units"
```

### Task 10: Adoption scan

**Files:**
- Create: `src/adapters/android/scan.ts`
- Test: `test/adapters/android/scan.test.ts`, fixture `test/fixtures/android/adopt-app/`

**Interfaces:**
- Consumes: Tasks 1, 5 and 6; Plan 0 `ScanSection`, `ImportedValue`.
- Produces: `scanAndroid(root: string): Promise<ScanSection>`. It is read-only.

**Scan contents:**
- `colors.xml` → `color` values, converting ARGB to CSS hex (`#FF0A0B10` → `#0a0b10`, `#800A0B10` → `#0a0b1080`).
- `dimens.xml` `dp`/`sp` → `dimension` `'<n>px'`.
- Kotlin `val X = Color(0x…)`, `val x = <n>.dp|.sp`, and role arguments of `lightColorScheme(`/`darkColorScheme(` → named values.
- Anonymous literals → unnamed values.
- `markdown` lists:
  - whether Compose is detected;
  - raw-literal counts per file;
  - `detekt-baseline*.xml` (`<ID>` count) and `lint-baseline.xml` (count per issue id), each followed by: `Superseded: izzy-ds runs these tools without baselines, so adopt records the same findings in .izzy-ds/baseline.json`;
  - existing `detekt.yml`/`lint.xml`;
  - the JDK 21 requirement.
- `unsupported` gets `Android Views (XML layouts): only Lint HardcodedText applies; izzy-ds token rules cover Compose` when there are layouts and no Compose.

- [ ] **Step 1: Write the failing tests**

The fixture uses IZZY's real colours: `izzy_bg` `#FF0A0B10`, and `Amber = Color(0xFFF5C542)`.
- `values` contains `{ type: 'color', value: '#0a0b10', name: 'izzy_bg', file: 'android/app/src/main/res/values/colors.xml', line: 3 }`.
- `values` contains `{ type: 'color', value: '#f5c542', name: 'Amber', file: 'android/app/src/main/kotlin/Theme.kt', line: 5 }`.
- `values` contains a value named `primary`, and an unnamed `{ type: 'dimension', value: '13px' }`.
- `markdown` contains `detekt-baseline.xml (2 entries)` and `lint-baseline.xml (HardcodedText: 1)`.
- File list and mtimes are unchanged afterwards.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/scan.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/android/scan.ts test/adapters/android/scan.test.ts test/fixtures/android/adopt-app
git commit -m "feat(android): scan colours, dimensions, literals and tool baselines for adopt"
```

### Task 11: Install steps, kit catalog, compat entries and adapter registration

**Files:**
- Create: `src/adapters/android/kit-catalog.ts`, `src/adapters/android/install.ts`, `src/adapters/android/workflow.ts`, `src/adapters/android/trust.ts`, `src/adapters/android/index.ts`
- Modify: `src/adapters/index.ts`, `src/core/trust-executables.ts` (one entry), `compat.json`
- Test: `test/adapters/android/install.test.ts`, `test/adapters/android/workflow.test.ts`, `test/adapters/android/trust.test.ts`, `test/adapters/android/adapter.test.ts`, fixtures `test/fixtures/android/install-app/` and `test/fixtures/android/kit-stub/`

**Order:** this task lands after Plan 3 Task 6 is on main. The workflow is built from its `ciInstallSteps(pm, packageDir?)` (`src/lifecycle/ci/workflow.ts`) and `ACTION_PINS`, and gated by its `workflowHygieneProblems`.

**Interfaces:**
- Consumes: Tasks 1–10; Plan 0 `defineAdapter`, `PlanStep`, `InstallContext` (incl. `packageManager`), `PackageManager`, `Compat`, `loadCompat`, `packageRoot`, `loadNativeManifest`, `verifiedNativePath`, `trustExecutables`, `TrustedExecutable`, `TrustExecutableResolver`; Plan 3 Task 6 `ciInstallSteps`, `ACTION_PINS`, `workflowHygieneProblems`.
- Produces:

```ts
export function kitFiles(kitDir: string): Promise<string[]>;   // expands the globs in <kitDir>/kit-files.json (created in Task 17)
export function renderKitCatalog(compat: Compat): string;
export function androidInstallSteps(ctx: InstallContext, kitDir?: string): Promise<PlanStep[]>;   // default kitDir: path.join(packageRoot(), 'native-dist/android/kit')
// workflow.ts — built as an object and serialised with yaml, like Plan 3's core workflow
export function renderAndroidWorkflow(pm: PackageManager, packageDir: string): string;
// trust.ts
export function androidTrustResolver(deps: { env: NodeJS.ProcessEnv; run: Runner; pkgRoot?: string }): TrustExecutableResolver;
export const androidTrustExecutables: TrustExecutableResolver;   // androidTrustResolver({ env: process.env, run: runProcess })
export const androidAdapter: Adapter<AndroidOptions>;
```

**`androidTrustExecutables`** is appended to Plan 0's `trustExecutables`, so Plan 3's trust store digests everything the edit-tier hook can run. With no `platforms.android` it returns `[]`. Otherwise it returns:
- each tool of `toolsFor(androidOptionsFrom(config), false)` at `<toolCacheDir(env)>/<file>`: both `detekt-cli` JARs, plus the compose-rules JARs when `composeRules` is on. Each has `expected` = its `sha256` from `native-dist/android/external-tools.json`, read through `verifiedNativePath`;
- both rules JARs at `<packageRoot()>/native-dist/android/izzy-ds-detekt-rules-<engine>.jar`, each with `expected` = its `loadNativeManifest()` digest;
- the JDK 21 `java` that `resolveJava` picks (`bin`, no `expected`). It is left out when no matching JDK resolves, and the snapshot then changes once one does.

**`compat.json` keys this plan owns:**
- `robolectric` `4.17`
- `accessibility-test-framework` `4.1.1`
- `composable-preview-scanner` `0.9.3`
- `compose-rules` `0.4.28`
- `compose-lint-checks` `1.6.1`
- `android-gradle-plugin-api` `9.4.1`
- `kotlin` `2.4.21`
- plus Task 7's `java`, `detekt-2` and `compose-rules-2`.

**Install steps, in order:**
1. `create` each kit file at `.izzy-ds/android/<path>` (owner `kit`, `source: 'native-dist/android/kit/<path>'`, the package-relative path Plan 3's integrity check compares against the native manifest). Also `create` `.izzy-ds/android/gradle/libs.versions.toml` = `renderKitCatalog(compat)`. It is rendered rather than copied, so it has no `source`.
2. `integrate` `<gradleRoot>/settings.gradle.kts`, or Groovy `settings.gradle`: add `includeBuild("<rel>/.izzy-ds/android")` as the first line of `pluginManagement { }`, creating the block if it is absent. Skip the step if the line is present.
3. `integrate` the module build file, where `<rel>` is the module dir's path back to the repo root and `<dist>` is `androidDistDir(ctx.config)` (`dist/android` in a home, `.izzy-ds/home/dist/android` in a consumer):
   - add `id("agency.izzy.ds.android")` to `plugins { }`;
   - append `izzyDs { tokensDir.set(layout.projectDirectory.dir("<rel>/<dist>/kotlin")); renderMatrix.set(layout.projectDirectory.file("<rel>/<dist>/izzy-ds-render-matrix.json")); previewPackages.set(listOf("<namespace>")); packageDir.set(layout.projectDirectory.dir("<rel>/<config.packageDir>")) }`. The kit resolves its default detekt rules JARs under `packageDir` (Task 17).
4. `create`, or `integrate` if it exists, `<module>/src/debug/AndroidManifest.xml`: `<activity android:name="agency.izzy.ds.kit.IzzyDsGalleryActivity" android:exported="false"><meta-data android:name="izzyds.gallery" android:value="<namespace>.izzyds.AppGallery"/></activity>`.
5. `create` `<module>/src/debug/kotlin/<namespace path>/izzyds/AppGallery.kt` (owner `project`): `object AppGallery : DsGallery { override val entries: List<DsGalleryEntry> = emptyList() }`.
6. `create` `.github/workflows/izzy-ds-android.yml` (owner `kit`) = `renderAndroidWorkflow(ctx.packageManager, ctx.config.packageDir)`. This is the Task 27 example job adapted to a user repo, with the same pins and `timeout-minutes`, on `pull_request` and `push` to `main`, with `permissions: contents: read`. Its steps:
   - checkout (`persist-credentials: false`), setup-java (`temurin`, `21`) and `gradle/actions/setup-gradle`;
   - then exactly `ciInstallSteps(ctx.packageManager, ctx.config.packageDir)`;
   - then `<bin> tools fetch android`, the KVM step, and the emulator runner (`api-level: 35`, `target: google_apis`, `arch: x86_64`) with `script: <bin> check --platform android --tier ${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }}`. Here `<bin>` is `./<packageDir>/node_modules/.bin/izzy-ds`, which is `./node_modules/.bin/izzy-ds` when `packageDir` is `.` (Plan 3's core-workflow form).

   No step hard-codes `npm` or installs `izzy-ds` itself; the package manager's frozen install provides it.
7. `set-platform-config`, `platform: 'android'`, with `patch`:
   - `source`: `<gradleRoot>/<module dir>/src/{main,debug}/**/*.kt` and `…/src/main/res/layout*/**/*.xml`;
   - `generated`: `<dist>/**`;
   - `components`: `…/src/main/**/ui/components/*.kt`;
   - `galleries`: `…/src/debug/kotlin/**/<component>Previews.kt`;
   - `translations`: `…/src/main/res/values*/strings*.xml`;
   - `options`: `gradleRoot`, `module` and `variant` only. Every other per-app option has a default, so Plan 3 validates the patch with `optionsSchema` at plan time.

   Token generation needs nothing from install: `outputOptions.android` defaults to `'auto'` role maps (Task 1). If a role can't be mapped, `izzy-ds build` fails, listing every unmapped role. The `izzy-ds` skill then proposes explicit maps or `brands` in `outputOptions.android` for approval. Custom fonts are never config: the app builds the generated `DsFonts` from its own `R.font` resources. No step edits `.izzy-ds/config.json` with `integrate`.
8. `run` `['izzy-ds', 'tools', 'fetch', 'android']`, Plan 3's allowlist form.
9. **`.gitignore`:** `managed-block` with marker `izzy-ds-android` (Plan 3 requires `^[a-z][a-z0-9-]*$`), holding `.izzy-ds/android/build/` and `.izzy-ds/android/.gradle/`: the output Gradle writes into the included kit build, like Plan 5's `izzy-ds-ios` block.

**`androidAdapter`** wires:
- `optionsSchema: androidOptionsSchema` and `outputOptionsSchema: androidOutputOptionsSchema`;
- `detectAndroid`, `androidToolVersions`, `androidTokenOutput`, `scanAndroid`, `androidInstallSteps`;
- `run`: `source` → `runAndroidSource(ctx, { run: runProcess, env: process.env, rulesJar: (e) => rulesJarPath(e) })`, and `rendered` → `runAndroidRendered`;
- `tokenUsage` through `tokenUsageInSource`, with `androidAliases(await loadMaterialRoles(root, config))` (no aliases when the file is absent);
- `dependencies` → `null`.

- [ ] **Step 1: Write the failing tests**

- `androidInstallSteps` on `install-app` (with `kitDir` = `test/fixtures/android/kit-stub`, swapped for `native/android/kit` once Task 17 lands):
  - the step kinds equal the 9-step list;
  - there is exactly one `set-platform-config`, and its `patch.options` deep-equals `{ gradleRoot, module, variant }` for the fixture;
  - no `integrate` step targets `.izzy-ds/config.json`;
  - every kit file `create` has `source === 'native-dist/android/kit/<path>'` and contents byte-equal to that file under the kit dir, and the catalog `create` has no `source`;
  - the catalog contains `roborazzi = "1.77.0"`;
  - the `run` step's `command` deep-equals `['izzy-ds','tools','fetch','android']`;
  - the last step is a `managed-block` on `.gitignore` whose marker is `izzy-ds-android` (it matches `^[a-z][a-z0-9-]*$`) and whose block is exactly `.izzy-ds/android/build/\n.izzy-ds/android/.gradle/`.
- `a consumer config points tokensDir at <rel>/.izzy-ds/home/dist/android/kotlin and renderMatrix at <rel>/.izzy-ds/home/dist/android/izzy-ds-render-matrix.json`.
- `config.packageDir 'web' sets izzyDs.packageDir to <rel>/web`, and `'.'` sets it to `<rel>`.
- `settings integration is idempotent`.
- `Groovy settings get includeBuild '…'`.
- `workflow.test.ts`, for each of `npm`, `pnpm`, `yarn-classic` and `yarn-berry` (with `packageDir` `.`, and once `web`):
  - the steps after checkout, setup-java and setup-gradle start with exactly `ciInstallSteps(pm, packageDir)`;
  - only the `npm` workflow contains `npm ci`, and none runs `npx` or installs `izzy-ds`;
  - `workflowHygieneProblems` returns `[]` (pins, `permissions: contents: read`, `persist-credentials: false`, `timeout-minutes` on every job).
- `trust.test.ts`, on a temp repo with `IZZY_DS_CACHE_DIR` set, a stub runner whose `java -version` prints `openjdk version "21.0.5"`, and a temp package dir with a matching native manifest (test inputs):
  - the resolver returns both `detekt-cli` cache paths, with `expected` equal to their `external-tools.json` `sha256`;
  - it returns both rules JARs, with their manifest digests;
  - it returns the resolved `java` path, with no `expected`;
  - with `composeRules: true` it also lists the compose-rules JARs, and with no `platforms.android` it returns `[]`.
  - `trustExecutables` contains `androidTrustExecutables`.
- `adapters contains android`:
  - `dependencies(...)` resolves `null`;
  - `optionsSchema.parse({})` succeeds with every default;
  - `outputOptionsSchema.parse({})` gives `'auto'` for `colorScheme`, `typography` and `shapes`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/install.test.ts test/adapters/android/workflow.test.ts test/adapters/android/trust.test.ts test/adapters/android/adapter.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run the whole suite, the type check and the build**

Run: `npx vitest run && npx tsc --noEmit && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/android src/adapters/index.ts src/core/trust-executables.ts compat.json test/adapters/android test/fixtures/android/install-app test/fixtures/android/kit-stub
git commit -m "feat(android): add install steps, the trusted-executables resolver and register the android adapter"
```

### Task 12: Native build, `rules-core` with PSI typealiases, `DsRawValue` and `DsUnparsableSource`

**Files:**
- Create: `native/android/{settings.gradle.kts,build.gradle.kts,gradle.properties,gradle/libs.versions.toml}`, plus the wrapper (`gradlew`, `gradlew.bat`, `gradle/wrapper/*`)
- Create: `native/android/rules-core/src/main/kotlin/agency/izzy/ds/rules/{Violation.kt,Vocabulary.kt,Messages.kt,RawValueAnalyzer.kt,ParseHealthAnalyzer.kt}`
- Create: `native/android/rules-core/psi-embeddable/agency/izzy/ds/rules/psi/Psi.kt`
- Create: `native/android/detekt-v1/build.gradle.kts`, `native/android/detekt-v1/src/test/kotlin/agency/izzy/ds/rules/TestPsi.kt`
- Test: `native/android/rules-core/src/test/kotlin/agency/izzy/ds/rules/{RawValueAnalyzerTest.kt,ParseHealthAnalyzerTest.kt,MessagesTest.kt}`, `test/native/rules-core-boundary.test.ts`

**Interfaces:**
- Produces (Kotlin, package `agency.izzy.ds.rules`):

```kotlin
// psi/Psi.kt — one per engine; rules-core imports PSI only from here
typealias PsiElement = org.jetbrains.kotlin.com.intellij.psi.PsiElement          // v1 (psi-embeddable)
typealias PsiErrorElement = org.jetbrains.kotlin.com.intellij.psi.PsiErrorElement
fun firstErrorElement(file: KtFile): PsiErrorElement?

object RuleIds { const val TOKEN_USE = "DsTokenUse"; const val RAW_VALUE = "DsRawValue"; const val HARDCODED_TEXT = "DsHardcodedText"; const val UNPARSABLE = "DsUnparsableSource" }
data class Violation(val ruleId: String, val element: PsiElement, val message: String, val symbol: String?, val snippet: String)
fun enclosingSymbol(element: PsiElement): String?                        // 'Outer.inner' from named declarations; null at file level
fun izzyMessage(text: String, symbol: String?, snippet: String): String  // "<text> [izzy-ds:symbol=<pct>;snippet=<pct>]"
object RawValueAnalyzer { fun analyze(file: KtFile): List<Violation> }
object ParseHealthAnalyzer { fun analyze(file: KtFile): List<Violation> }  // one violation at firstErrorElement
```

**Build:**
- `rules-core` is a plain source directory, not a Gradle project.
- `:detekt-v1` compiles:
  - main: `../rules-core/src/main/kotlin` plus `../rules-core/psi-embeddable`;
  - tests: `../rules-core/src/test/kotlin` plus its own `src/test/kotlin/…/TestPsi.kt`, where `fun parse(code: String): KtFile = io.github.detekt.test.utils.compileContentForTest(code)`.
- Kotlin JVM 2.4.21, `jvmToolchain(21)`, `compilerOptions { jvmTarget = JVM_17; apiVersion = KOTLIN_2_0; languageVersion = KOTLIN_2_0 }`, `kotlin.stdlib.default.dependency=false`.
- `compileOnly`: `io.gitlab.arturbosch.detekt:detekt-api:1.23.8`, which brings `kotlin-compiler-embeddable` 2.0.21.
- Tests:
  - `detekt-test` and `detekt-test-utils` `1.23.8`;
  - `kotlin-stdlib` and `kotlin-test-junit5` `2.0.21`;
  - JUnit Jupiter `5.10.2` and `junit-platform-launcher` `1.10.2`.
- Wrapper: `gradle wrapper --gradle-version 9.7.1 --distribution-type bin --gradle-distribution-sha256-sum acd53f1edaf02f1a8ff99879f8a34b302661a057d9b063ae9e35b552f804d20a`.

**`DsRawValue` flags**, outside generated files (the adapter excludes those from `--input`):
- `.dp`, `.sp` and `.em` on anything except a `0`, `0f` or `0.0` receiver;
- the `Dp(…)`, `TextUnit(…)`, `Color(…)`, `FontWeight(…)`, `FontFamily(…)`, `TextStyle(…)`, `SpanStyle(…)` and `CubicBezierEasing(…)` constructors;
- `Color.<Named>` except `Transparent`/`Unspecified`, `FontWeight.<Named>` and `FontFamily.<Named>`;
- numeric-literal arguments of `RoundedCornerShape`, `CutCornerShape`, `tween`, `spring`, `snap` and `keyframes`;
- `.copy(alpha|red|green|blue = <numeric literal>)`.

- [ ] **Step 1: Write the failing tests** (snippets are `// test input`; `analyze` returns each violation's `element.text`)

- `RawValueAnalyzerTest`, `flags raw literals`, gives exactly `["13.dp","g.dp","14.sp","1.5.em","Dp(4f)","Color(0xFF0A0B10)","Color(red = 1f, green = 0f, blue = 0f)","Color.Red","FontWeight.Bold","FontWeight(600)","FontFamily.Monospace","TextStyle(fontSize = DsFont.sizeBody)","50","300","CubicBezierEasing(0.2f, 0f, 0f, 1f)","alpha = 0.5f"]`.
- `allows neutral and token values` → `[]` for:
  - `0.dp`, `Dp.Unspecified`, `Dp.Hairline`, `Color.Transparent`, `TextUnit.Unspecified`, `CircleShape`
  - `RoundedCornerShape(DsRadius.control)`, `tween(DsMotion.durationShort)`
  - `DsTypography.bodyMd.copy(color = DsColor.textMuted)`, `Modifier.weight(1f)`
- `ParseHealthAnalyzerTest`:
  - `fun a( {` → one `DsUnparsableSource` violation;
  - valid code → `[]`.
- `MessagesTest`:
  - `izzyMessage("Use a token","ServicesScreen","Modifier.padding(13.dp)")` == `"Use a token [izzy-ds:symbol=ServicesScreen;snippet=Modifier.padding%2813.dp%29]"`;
  - `"é ü"` → `%C3%A9%20%C3%BC`.
- `rules-core-boundary.test.ts`: no file under `native/android/rules-core/src/` contains `io.gitlab.arturbosch.detekt`, `dev.detekt`, `import com.intellij` or `import org.jetbrains.kotlin.com.intellij`.

- [ ] **Step 2: Run them to verify they fail**

Run: `native/android/gradlew -p native/android :detekt-v1:test && npx vitest run test/native/rules-core-boundary.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** the analyzers as PSI visitors. `Vocabulary.kt` holds the name lists above.

- [ ] **Step 4: Run them to verify they pass**

Run: the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add native/android test/native/rules-core-boundary.test.ts
git commit -m "feat(native-android): add engine-agnostic rules-core with raw-value and parse-health analyzers"
```

### Task 13: `DsTokenUse` (use rule)

**Files:**
- Create: `native/android/rules-core/src/main/kotlin/agency/izzy/ds/rules/TokenUseAnalyzer.kt`
- Modify: `Vocabulary.kt`
- Test: `native/android/rules-core/src/test/kotlin/agency/izzy/ds/rules/TokenUseAnalyzerTest.kt`

**Interfaces:**
- Produces: `data class TokenSettings(val registrySymbols: Set<String>, val aliasSymbols: Set<String>)` and `object TokenUseAnalyzer { fun analyze(file: KtFile, settings: TokenSettings): List<Violation> }`.

**Rule:**
- Constrained arguments:
  - every argument of a `MODIFIER_CALLS` member whose receiver chain starts at `Modifier` or at an identifier named `modifier`. `MODIFIER_CALLS` is `padding`, `absolutePadding`, `paddingFromBaseline`, `size`, `requiredSize`, `sizeIn`, `requiredSizeIn`, `width`, `requiredWidth`, `widthIn`, `requiredWidthIn`, `height`, `requiredHeight`, `heightIn`, `requiredHeightIn`, `defaultMinSize`, `offset`, `absoluteOffset`, `background`, `border`, `clip`, `shadow`;
  - every argument of `VALUE_CALLS`: `PaddingValues`, `RoundedCornerShape`, `CutCornerShape`, `BorderStroke`, `Arrangement.spacedBy`, `Arrangement.Absolute.spacedBy`;
  - named arguments in `CONSTRAINED_PARAMETERS` on any call: `color`, `contentColor`, `containerColor`, `backgroundColor`, the `*Color` parameters of `*Defaults.*Colors(…)`, `fontSize`, `fontFamily`, `fontWeight`, `letterSpacing`, `lineHeight`, `style`, `textStyle`, `shape`, `elevation`, `tonalElevation`, `shadowElevation`, `contentPadding`, `thickness`.
- An argument is allowed when it is:
  - a registry or alias symbol (backticks stripped);
  - a raw literal (left to `DsRawValue`);
  - a neutral value (`Dp.Unspecified`, `Dp.Hairline`, `Color.Transparent`, `Color.Unspecified`, `TextUnit.Unspecified`, `CircleShape`, `RectangleShape`, `null`);
  - a function parameter;
  - a `val`, or a `val … by animate*AsState(<allowed>)`, whose initializer is allowed (cycle-safe);
  - `<allowed>.copy(<allowed named args>)`;
  - an `if`/`when`/`?:` whose branches are all allowed;
  - `+`/`-` of allowed operands.
- Anything else is a violation: `Use a registry token for '<param>' (found '<text>')`.

- [ ] **Step 1: Write the failing tests**

Settings: registry `{DsColor.textDefault, DsSpace.inlineMd, DsRadius.control, DsTypography.bodyMd, DsColor.is}`, alias `{MaterialTheme.colorScheme.primary}`.
- `allows` → `[]` for:
  - `Modifier.padding(DsSpace.inlineMd)` and `Modifier.padding(horizontal = DsSpace.inlineMd)`
  - `val gap = DsSpace.inlineMd; Modifier.padding(gap)`
  - `fun X(gap: Dp) { Modifier.padding(gap) }`
  - `Text(t, color = MaterialTheme.colorScheme.primary)`
  - ``Modifier.background(DsColor.`is`)``
  - `Modifier.padding(if (c) DsSpace.inlineMd else 0.dp)`
  - `val c by animateColorAsState(DsColor.textDefault); Text(t, color = c)`
  - `Button(onClick = {}, shape = RoundedCornerShape(DsRadius.control))`
- `flags` gives exactly `["DsSpace.unknownGap","MaterialTheme.colorScheme.tertiary","brandColor()","g"]` for:
  - `Modifier.padding(DsSpace.unknownGap)`
  - `Text(t, color = MaterialTheme.colorScheme.tertiary)`
  - `Modifier.background(brandColor())`
  - `val g = other.gap; Modifier.padding(g)`
- `does not double-report raw literals`: `Modifier.padding(13.dp)` → `[]`.

- [ ] **Step 2: Run them to verify they fail**

Run: `native/android/gradlew -p native/android :detekt-v1:test --tests '*TokenUse*'`
Expected: FAIL.

- [ ] **Step 3: Implement the rule as specified**

- [ ] **Step 4: Run them to verify they pass**

Run: `native/android/gradlew -p native/android :detekt-v1:test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add native/android/rules-core
git commit -m "feat(native-android): add the registry-only use rule"
```

### Task 14: `DsHardcodedText`

**Files:**
- Create: `native/android/rules-core/src/main/kotlin/agency/izzy/ds/rules/HardcodedTextAnalyzer.kt`
- Modify: `Vocabulary.kt`
- Test: `native/android/rules-core/src/test/kotlin/agency/izzy/ds/rules/HardcodedTextAnalyzerTest.kt`

**Interfaces:**
- Produces: `object HardcodedTextAnalyzer { fun analyze(file: KtFile): List<Violation> }`.

**Rule:**
- Sinks:
  - the first positional argument or `text =` of `TEXT_CALLS`: `Text`, `BasicText`, `AnnotatedString`, `append` inside `buildAnnotatedString`, `showSnackbar`, `makeText`;
  - named `contentDescription`, `onClickLabel` and `stateDescription`, plus String-valued `label`, `placeholder` and `title`;
  - assignments to `contentDescription`, `stateDescription` and `paneTitle` inside `semantics { }`.
- A string template at a sink is a violation when its literal entries, concatenated, contain a Unicode letter (`\p{L}`).
- Calls to `stringResource` or `pluralStringResource`, non-literal expressions, and `testTag` are never flagged.

- [ ] **Step 1: Write the failing tests**

- `flags` gives exactly these 9 (`// test input`):
  - `Text("Hello")`
  - `Text(text = "Hello $name")`
  - `Icon(i, contentDescription = "Close")`
  - `Modifier.semantics { contentDescription = "Card" }`
  - `Modifier.clickable(onClickLabel = "Open") {}`
  - `BasicText("Hi")`
  - `AnnotatedString("Hi")`
  - `host.showSnackbar("Saved")`
  - `Text("""raw""")`
- `allows` → `[]` for:
  - `Text(stringResource(R.string.x))`, `Text(pluralStringResource(R.plurals.x, n, n))`
  - `Text(name)`, `Text("$count")`, `Text("${a} / ${b}")`
  - `Text("—")`, `Text("42")`, `Text("")`
  - `Modifier.testTag("ds.button")`, `Log.d("Tag", "msg")`

- [ ] **Step 2: Run them to verify they fail**

Run: `native/android/gradlew -p native/android :detekt-v1:test --tests '*HardcodedText*'`
Expected: FAIL.

- [ ] **Step 3: Implement the rule as specified**

- [ ] **Step 4: Run them to verify they pass**

Run: `native/android/gradlew -p native/android :detekt-v1:test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add native/android/rules-core
git commit -m "feat(native-android): add the hard-coded UI string rule"
```

### Task 15: detekt 1.23.8 wrappers, the v1 JAR, native-dist scripts and detekt-cli integration

**Files:**
- Create: `native/android/detekt-v1/src/main/kotlin/agency/izzy/ds/detekt/{IzzyDsRuleSetProvider.kt,IzzyDsRules.kt}`
- Create: `native/android/detekt-v1/src/main/resources/META-INF/services/io.gitlab.arturbosch.detekt.api.RuleSetProvider`, `native/android/detekt-v1/src/main/resources/config/config.yml`
- Test: `native/android/detekt-v1/src/test/kotlin/agency/izzy/ds/detekt/IzzyDsRulesTest.kt`
- Create: `scripts/native-android.mjs`; modify `package.json` (script `native:android`)
- Test: `test/integration/android/detekt-cli.int.test.ts`, fixtures `test/fixtures/android/source-repo/{Bad.kt,Broken.kt,Suppressed.kt,NoModifier.kt,dist/android/kotlin/…/DsSpace.kt}`

**Interfaces:**
- Consumes: Tasks 12–14; Task 8 `runAndroidSource`; Task 7 tools; Plan 0 `NativeManifest`; Plan 3's `scripts/write-native-manifest.mjs`.
- Produces:
  - **v1 wrappers:**
    - `IzzyDsRuleSetProvider` with `ruleSetId = "IzzyDs"`.
    - Rules `DsTokenUse`, `DsRawValue`, `DsHardcodedText` and `DsUnparsableSource`. Each is a `Rule(config)` with `Issue(id, Severity.Style, …, Debt.FIVE_MINS)`, and `visitKtFile` reports `CodeSmell(issue, Entity.from(v.element), izzyMessage(...))`.
    - `DsTokenUse` reads `registrySymbols: List<String> by config(emptyList())` and `aliasSymbols` the same way.
    - `config/config.yml` sets all four `active: true`.
  - **The v1 JAR:** `detekt-v1/build/libs/izzy-ds-detekt-rules-v1.jar`, built with `isPreserveFileTimestamps = false` and `isReproducibleFileOrder = true`.
  - **`npm run native:android`:**
    1. `native/android/gradlew -p native/android :detekt-v1:jar` (Task 16 adds `:detekt-v2:jar`);
    2. copy the JARs to `native-dist/android/`;
    3. copy `native/android/external-tools.json` to `native-dist/android/external-tools.json`;
    4. copy the files matched by `native/android/kit/kit-files.json` to `native-dist/android/kit/`. The manifest then covers them, which is what Task 11's `create.source` points at;
    5. run `node scripts/write-native-manifest.mjs` (Plan 3), unless `--no-manifest` is passed. The release job (Task 27) passes it, so it writes only under `native-dist/android/`.

- [ ] **Step 1: Write the failing tests**

- `IzzyDsRulesTest` (detekt-test 1.23.8 `lint`, `TestConfig`):
  - the provider's rule ids are `["DsTokenUse","DsRawValue","DsHardcodedText","DsUnparsableSource"]`;
  - `DsRawValue(Config.empty).lint("val g = 13.dp // test input")` → 1 finding whose message contains `[izzy-ds:symbol=`;
  - `DsTokenUse(TestConfig("registrySymbols" to listOf("DsSpace.inlineMd"))).lint("fun A() { Modifier.padding(DsSpace.inlineMd) }")` is empty;
  - the JAR has no `kotlin/`, `io/gitlab/` or `org/jetbrains/kotlin/com/intellij/` entries.
- `detekt-cli.int.test.ts` (`describe.runIf(process.env.IZZY_DS_ANDROID_INTEGRATION === '1')`, real runner, built JAR, fetched tools, JDK 21):
  - `Bad.kt` → `fail` with `android/ds-raw-value`, `android/ds-token-use` and `android/ds-hardcoded-text`, and detail `engine: detekt 1.23.8`;
  - `Suppressed.kt` → an `android/inline-suppression` finding;
  - the generated `DsSpace.kt` → no unit;
  - with `composeRules: true`, `NoModifier.kt` → `android/compose-rules.ModifierMissing`;
  - the SARIF is written when detekt exits 2.

- [ ] **Step 2: Run them to verify they fail**

Run: `native/android/gradlew -p native/android :detekt-v1:test`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Verify, including a reproducible JAR and the manifest**

Run: `native/android/gradlew -p native/android check && npm run native:android && shasum -a 256 native-dist/android/izzy-ds-detekt-rules-v1.jar && npm run native:android && shasum -a 256 native-dist/android/izzy-ds-detekt-rules-v1.jar && node scripts/write-native-manifest.mjs --check && npm run build && node dist/cli/index.js tools fetch android --all && IZZY_DS_ANDROID_INTEGRATION=1 npx vitest run test/integration/android/detekt-cli.int.test.ts && rm native-dist/manifest.json && node scripts/native-android.mjs --no-manifest && test ! -e native-dist/manifest.json && node scripts/write-native-manifest.mjs`
Expected:
- PASS, and the two digests are identical;
- `--check` exits 0;
- `native-dist/manifest.json` has the keys `native-dist/android/izzy-ds-detekt-rules-v1.jar` and `native-dist/android/external-tools.json`;
- the `test ! -e` passes: `--no-manifest` writes nothing outside `native-dist/android/`.

If compose-rules 0.4.28 fails to load (it ships stdlib 2.2.0 against detekt's 2.0.21):
- drop the v1 compose-rules entries and the `compose-rules` compat key;
- keep the pack on v2 only;
- record the error in the commit message.

- [ ] **Step 5: Commit**

```bash
git add native/android/detekt-v1 scripts/native-android.mjs package.json test/integration/android test/fixtures/android/source-repo
git commit -m "feat(native-android): build the detekt 1.23.8 rules JAR and verify it with detekt-cli"
```

### Task 16: detekt 2.0.0-alpha.6 wrappers, the v2 JAR and engine-routing integration

**Files:**
- Create: `native/android/rules-core/psi-intellij/agency/izzy/ds/rules/psi/Psi.kt`
- Create: `native/android/detekt-v2/build.gradle.kts`, `native/android/detekt-v2/src/main/kotlin/agency/izzy/ds/detekt2/{IzzyDsRuleSetProvider.kt,IzzyDsRules.kt}`
- Create: `native/android/detekt-v2/src/main/resources/META-INF/services/dev.detekt.api.RuleSetProvider`, `native/android/detekt-v2/src/main/resources/config/config.yml`, `native/android/detekt-v2/src/test/kotlin/agency/izzy/ds/rules/TestPsi.kt`
- Modify: `native/android/settings.gradle.kts` (include `:detekt-v2`), `scripts/native-android.mjs` (also `:detekt-v2:jar`)
- Test: `native/android/detekt-v2/src/test/kotlin/agency/izzy/ds/detekt2/IzzyDsRulesV2Test.kt`, `test/integration/android/routing.int.test.ts`, fixture `test/fixtures/android/source-repo/Modern.kt`

**Interfaces:**
- Consumes: `rules-core` (Tasks 12–14); detekt 2.0.0-alpha.6 API, verified from its sources jars:
  - `open class Rule(val config: Config, val description: String, val url: URI? = null)` with `report(Finding)`;
  - `class Finding(entity: Entity, message: String, references: List<Entity> = emptyList(), suppressReasons: List<String> = emptyList())`;
  - `Entity.from(element: com.intellij.psi.PsiElement)`;
  - `interface RuleSetProvider { val ruleSetId: RuleSetId; fun instance(): RuleSet }`;
  - `RuleSet(id: RuleSetId, rules: List<(Config) -> Rule>)`;
  - `fun <T : Any> config(defaultValue: T): ReadOnlyProperty<Rule, T>`;
  - `dev.detekt.test.utils.compileContentForTest(content)`.
- Produces:
  - **The v2 rule set:** `IzzyDsRuleSetProvider` (package `agency.izzy.ds.detekt2`) with `RuleSetId("IzzyDs")` and the same four rules. Each overrides `visit(root: KtFile)` and reports `Finding(Entity.from(v.element), izzyMessage(...))`.
  - **`psi-intellij/Psi.kt`:** the same typealiases as v1's, bound to `com.intellij.psi.*`.
  - **The `:detekt-v2` module:**
    - main sources: `../rules-core/src/main/kotlin` plus `../rules-core/psi-intellij`;
    - test sources: `../rules-core/src/test/kotlin` plus its own `TestPsi.kt`, calling `dev.detekt.test.utils.compileContentForTest`;
    - Kotlin `apiVersion`/`languageVersion` `2.4`, `jvmTarget` 17;
    - `compileOnly("dev.detekt:detekt-api:2.0.0-alpha.6")`, which brings `kotlin-compiler` 2.4.10;
    - tests on `dev.detekt:detekt-test` and `detekt-test-utils` `2.0.0-alpha.6`, with the JUnit Jupiter version their POMs declare.
  - **The v2 JAR:** `detekt-v2/build/libs/izzy-ds-detekt-rules-v2.jar`, reproducible.

- [ ] **Step 1: Write the failing tests**

- `IzzyDsRulesV2Test`:
  - `IzzyDsRuleSetProvider().instance().rules.keys.map { it.value }` == `["DsTokenUse","DsRawValue","DsHardcodedText","DsUnparsableSource"]`;
  - `DsRawValue(Config.empty).lint("val g = 13.dp // test input")` has 1 finding;
  - the JAR has no `kotlin/`, `com/intellij/` or `dev/detekt/` entries.
- The shared `rules-core` tests from Tasks 12–14 also run in `:detekt-v2`, which proves the same rules behave the same on Kotlin 2.4.10 PSI.
- `routing.int.test.ts` (gated as in Task 15):
  - `Modern.kt` → a unit with detail `engine: detekt 2.0.0-alpha.6`, and its `DsRawValue` finding reported;
  - `Broken.kt` (`fun a( {`) → `not-run`, never `error`;
  - with `composeRules: true`, v2 runs compose-rules 0.6.8 on `Modern.kt`.

  `Modern.kt` uses Kotlin 2.2 guard conditions (`when (x) { is String if x.isNotEmpty() -> … }`) plus one raw `13.dp` (`// test input`).

- [ ] **Step 2: Run them to verify they fail**

Run: `native/android/gradlew -p native/android :detekt-v2:test`
Expected: FAIL.

- [ ] **Step 3: Implement, and confirm the fixture really needs v2**

Run `java -jar <cache>/detekt-cli-1.23.8-all.jar` with the v1 JAR on `Modern.kt` and confirm it reports `DsUnparsableSource`. If 1.23.8 parses guard conditions, replace the construct with the first that v1 cannot parse, from:
- multi-dollar interpolation `$$"…"`;
- context parameters `context(a: A) fun f()`.

Record which one in the commit message.

- [ ] **Step 4: Verify**

Run: `native/android/gradlew -p native/android check && npm run native:android && npm run build && node dist/cli/index.js tools fetch android --all && IZZY_DS_ANDROID_INTEGRATION=1 npx vitest run test/integration/android`
Expected: PASS. `native-dist/manifest.json` lists both JARs and `native-dist/android/external-tools.json`.

- [ ] **Step 5: Commit**

```bash
git add native/android scripts/native-android.mjs test/integration/android test/fixtures/android/source-repo
git commit -m "feat(native-android): add the detekt 2.0 engine for files 1.23.8 cannot parse"
```

### Task 17: Kit Gradle plugin and gallery sources

**Files:**
- Create: `native/android/kit/{settings.gradle.kts,build.gradle.kts,gradle/libs.versions.toml,kit-files.json}`
  - `kit-files.json` is `["settings.gradle.kts","build.gradle.kts","kit-files.json","src/main/**","sources/**"]`.
  - The catalog is rendered separately by `renderKitCatalog`.
- Create: `native/android/kit/src/main/kotlin/agency/izzy/ds/gradle/{IzzyDsAndroidPlugin.kt,IzzyDsExtension.kt,IzzyDsDiagnosticsTask.kt}`
- Create: `native/android/kit/sources/debug/kotlin/agency/izzy/ds/kit/{DsState.kt,DsGallery.kt,IzzyDsGalleryActivity.kt,DsInteraction.kt}`, `native/android/kit/sources/debug/res/values/izzy_ds_canary.xml`
- Test: `native/android/kit/src/test/kotlin/agency/izzy/ds/gradle/IzzyDsAndroidPluginTest.kt`, `native/android/kit/src/test/fixtures/{minimal-app,detekt-app,detekt2-app}/**`, `test/native/kit-catalog.test.ts`

**Interfaces:**
- Consumes: Task 11 `renderKitCatalog`.
- Produces:

```kotlin
// plugin id "agency.izzy.ds.android" (com.android.application and com.android.library)
abstract class IzzyDsExtension {
  abstract val tokensDir: DirectoryProperty; abstract val renderMatrix: RegularFileProperty
  abstract val previewPackages: ListProperty<String>
  abstract val screenshotsDir: DirectoryProperty     // default <module>/src/test/screenshots
  abstract val robolectricSdk: Property<Int>         // default 35
  abstract val packageDir: DirectoryProperty         // the repo's config.packageDir (holds node_modules/izzy-ds); set by install step 3
}
// task izzyDsDiagnostics prints one JSON line:
// {"pseudoLocales":{"debug":true},"includeAndroidResources":true,"lintBaseline":null,"tokensDir":"…","roborazziPreviewTests":true,"robolectricSdk":35,"tester":"agency.izzy.ds.kit.IzzyDsPreviewTester"}

// injected debug sources (package agency.izzy.ds.kit)
@Retention(AnnotationRetention.RUNTIME) @Target(AnnotationTarget.FUNCTION) annotation class DsState(val component: String, val state: String)
class DsGalleryEntry(val component: String, val state: String, val content: @Composable () -> Unit)   // content calls DsTheme with the app's DsFonts and no brand/appearance arguments
interface DsGallery { val entries: List<DsGalleryEntry> }
class IzzyDsGalleryActivity : ComponentActivity()   // extras "izzyds.component", "izzyds.state", "izzyds.brand", "izzyds.appearance"; meta-data "izzyds.gallery"
enum class DsInteractionState { Pressed, Focused, Hovered }
@Composable fun rememberDsInteraction(state: DsInteractionState): MutableInteractionSource
// res: <string name="izzy_ds_pseudo_canary">izzy-ds canary</string>
```

**Plugin behaviour:**
- **Sources** (`androidComponents.onVariants`):
  - add `tokensDir` to the `kotlin` sources;
  - add kit `sources/debug` (Kotlin and res) to debug;
  - add `sources/shared` and `sources/test` to unit tests;
  - add `sources/shared` and `sources/androidTest` to androidTest;
  - add the render matrix's directory to androidTest assets.
- **`finalizeDsl`:**
  - debug `isPseudoLocalesEnabled = true`;
  - `testOptions.unitTests.isIncludeAndroidResources = true`;
  - `defaultConfig.testInstrumentationRunnerArguments["useTestStorageService"] = "true"`;
  - when the Gradle property `izzyds.lint` is `true`: `lint.baseline = null`, `lint.checkOnly` = `HardcodedText` plus the compose-lints ids when that pack is on, and `lint.abortOnError = false`.
- **Dependencies** (versions from the kit catalog):
  - `testImplementation`: roborazzi, roborazzi-compose, roborazzi-compose-preview-scanner-support, ComposablePreviewScanner `android`, robolectric, junit, ATF, plus Compose `ui-test-junit4` with no version (it comes from the app's Compose BOM);
  - `androidTestImplementation`: `ui-test-junit4`, `ui-test-junit4-accessibility`, androidx.test `runner` and `ext:junit`;
  - `androidTestUtil("androidx.test.services:test-services:1.6.0")`;
  - `debugImplementation`: `ui-test-manifest`.
- **Roborazzi:** applies `io.github.takahirom.roborazzi`, with `generateComposePreviewRobolectricTests { enable = true; packages = previewPackages; includePrivatePreviews = true; testerQualifiedClassName = "agency.izzy.ds.kit.IzzyDsPreviewTester"; robolectricConfig = sdk [robolectricSdk] }`.
- **Test properties:** `tasks.withType<Test>` passes every `izzyds.*` Gradle property, plus `izzyds.matrix` and `izzyds.screenshots`, as system properties.
- **detekt Gradle plugins:**
  - `withPlugin("io.gitlab.arturbosch.detekt")` adds `detektPlugins(files(<izzyds.detektRulesJarV1, default <izzyDs.packageDir>/node_modules/izzy-ds/native-dist/android/izzy-ds-detekt-rules-v1.jar>))`;
  - `withPlugin("dev.detekt")` adds the v2 JAR the same way;
  - if a detekt plugin is applied and neither the Gradle property nor `izzyDs.packageDir` is set, the build fails with a message naming `izzyDs.packageDir`. It never guesses a `node_modules` location.
- **Kit build:** `kotlin-dsl`, `compileOnly("com.android.tools.build:gradle-api:9.4.1")`, `implementation("io.github.takahirom.roborazzi:roborazzi-gradle-plugin:1.77.0")`, and TestKit for the tests.

- [ ] **Step 1: Write the failing tests**

`IzzyDsAndroidPluginTest`, using `GradleRunner` with `withPluginClasspath()`:
- `minimal-app` (AGP 9.4.1, compileSdk 37):
  - `izzyDsDiagnostics` prints the JSON above;
  - with the fixture's `lint { baseline = file("lint-baseline.xml") }`, `-Pizzyds.lint=true` gives `"lintBaseline":null`, and without the property the path is kept;
  - `tasks --all` lists `compareRoborazziDebug`.
- `detekt-app` (`android.builtInKotlin=false`, `android.newDsl=false`, detekt plugin 1.23.8, `izzyDs { packageDir.set(layout.projectDirectory.dir("../web")) }`): `dependencies --configuration detektPlugins` contains `web/node_modules/izzy-ds/native-dist/android/izzy-ds-detekt-rules-v1.jar`. Without `packageDir`, the build fails naming `izzyDs.packageDir`.
- `detekt2-app` (`dev.detekt` 2.0.0-alpha.6, `packageDir` set to the project dir): `dependencies --configuration detektPlugins` contains `node_modules/izzy-ds/native-dist/android/izzy-ds-detekt-rules-v2.jar`.

`kit-catalog.test.ts`: `native/android/kit/gradle/libs.versions.toml` equals `renderKitCatalog(await loadCompat())`.

- [ ] **Step 2: Run them to verify they fail**

Run: `native/android/gradlew -p native/android/kit test && npx vitest run test/native/kit-catalog.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement as specified**

Then switch Task 11's install test from `kit-stub` to `native/android/kit`.

- [ ] **Step 4: Run them to verify they pass**

Run: `native/android/gradlew -p native/android/kit test && npx vitest run test/native/kit-catalog.test.ts test/adapters/android/install.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add native/android/kit test/native/kit-catalog.test.ts test/adapters/android/install.test.ts
git commit -m "feat(native-android): add the izzy-ds Gradle plugin and gallery kit sources"
```

### Task 18: Example scaffold: Gradle, real strings, fonts, tokens and config

**Files:**
- Create: `examples/izzy/android/{settings.gradle.kts,build.gradle.kts,gradle.properties,gradle/libs.versions.toml}`, the wrapper, `app/build.gradle.kts`
- Create: `app/src/main/AndroidManifest.xml`, `app/src/main/kotlin/agency/izzy/ds/example/MainActivity.kt`, `app/src/main/kotlin/agency/izzy/ds/example/ui/theme/ExampleFonts.kt`, `app/src/main/res/xml/locales_config.xml`
- Create: `examples/izzy/android/tools/{extract-strings.mjs,copy-fonts.mjs}`, `examples/izzy/android/content-source.json`
- Generated by the tools and committed: `app/src/main/res/values{,-fr}/{strings.xml,strings_services.xml}`, `app/src/main/res/font/{space_grotesk.ttf,jetbrains_mono.ttf}`, `app/src/main/kotlin/agency/izzy/ds/example/ui/services/ServiceCatalog.kt`
- Create: the installed kit copy `examples/izzy/.izzy-ds/android/**`
- Modify: `examples/izzy/.izzy-ds/config.json` (add `"android"` to `outputs` and a `platforms.android` block)
- Test: `test/examples/izzy-android-strings.test.ts`, `test/examples/izzy-android-output.test.ts`, `test/examples/izzy-android-kit-sync.test.ts`

**Interfaces:**
- Consumes: Tasks 11 and 17. The `build` in Step 3 needs Task 11 merged, because it reaches the Android output only through the registered adapter. Also Plan 1 `izzy-ds build`, Plan 4 tokens, and Plan 4's `examples/izzy/fonts/` with `fonts.lock.json`.
- Produces:
  - **`extract-strings.mjs --source <izzy.agency checkout>`:**
    - refuses unless `git -C <source> rev-parse HEAD` equals `content-source.json.commit`;
    - writes the resources below;
    - joins FR services to EN by `num`;
    - exports `androidStringXml(s)`, which escapes `\` `'` `"`, a leading `@`/`?`, newlines as `\n`, and `& < >`.
  - **`ServiceCatalog.kt`:** `data class ServiceEntry(@StringRes val title: Int, @StringRes val subtitle: Int)` and `val serviceCatalog: List<ServiceEntry>`, in site order.
  - **`copy-fonts.mjs`:** for the Space Grotesk and JetBrains Mono variable TTFs in `examples/izzy/fonts/`, it checks each file's SHA-256 against `fonts.lock.json`, then copies it to `app/src/main/res/font/space_grotesk.ttf` / `jetbrains_mono.ttf`. A mismatch or a missing entry exits 1 and writes nothing. It never downloads.
  - **`ExampleFonts.kt`:** `val ExampleFonts = DsFonts(jetBrainsMono = dsVariableFontFamily(R.font.jetbrains_mono, DsFontWeights.jetBrainsMono), spaceGrotesk = dsVariableFontFamily(R.font.space_grotesk, DsFontWeights.spaceGrotesk))`. The app owns its `R`, and the generated theme only receives `FontFamily` values.
  - **`izzy-android-kit-sync.test.ts`:**
    - by default it asserts that `examples/izzy/.izzy-ds/android/` equals the kit `create` steps of `androidInstallSteps(ctx, 'native/android/kit')`;
    - with `UPDATE_EXAMPLE_KIT=1` it writes them via `writeFileSafe`. A plain Node script can't import the TypeScript.

    Later tasks call this **sync the kit copy**: `UPDATE_EXAMPLE_KIT=1 npx vitest run test/examples/izzy-android-kit-sync.test.ts`.
- **String resources** (name ← source key):

| Name | Source |
|---|---|
| `capabilities_section_label` | `capabilities.sectionLabel` |
| `services_heading` | `services.heading1` |
| `services_intro` | `services.heroDesc` |
| `nav_switch_to_english` / `nav_switch_to_french` | `nav.switchToEnglish` / `nav.switchToFrench` |
| `lang_option_en` / `lang_option_fr` | `EN` / `FR` from `LangSwitcher.astro`, `translatable="false"` |
| `newsletter_email_label` | `footer.newsletter.emailLabel` |
| `newsletter_email_placeholder` | `footer.newsletter.placeholder` |
| `newsletter_note` | `footer.newsletter.note` |
| `newsletter_error` | `footer.newsletter.error` |
| `newsletter_subscribe` | `footer.newsletter.button` |
| `not_found_title` / `not_found_message` / `not_found_action` | `error.404.label` / `error.404.desc` / `error.404.goHome` |
| `cta_book_scoping_call` | `hero.ctaPrimary` ("Book a Scoping Call" / "Réserver un appel de cadrage") |
| `service_<en slug, '-'→'_'>_title` / `_subtitle` | `title` / `subtitle` |

- **Services:** all 16, in site order, from `ai-training` (001) to `long-term-support` (016). This is Claude's call, pending IZZY's confirmation.
- `content-source.json` records the commit, the source files and the exact list of i18n keys used. That list contains no `caseStudies.*`, `testimonials.*` or `ticker.*` key.
- **Config `platforms.android`:**
  - `level` `strict`, `gaps` `[]`.
  - `source` `["android/app/src/main/**/*.kt","android/app/src/debug/**/*.kt","android/app/src/main/res/layout*/**/*.xml"]`.
  - `generated` `["dist/android/**"]`.
  - `components` `["android/app/src/main/kotlin/agency/izzy/ds/example/ui/components/*.kt"]`.
  - `galleries` `["android/app/src/debug/kotlin/agency/izzy/ds/example/gallery/<component>Previews.kt"]`.
  - `translations` `["android/app/src/main/res/values*/strings*.xml"]`.
  - `options`: `gradleRoot` `android`. `brands` stays at its default, because IZZY ships its one brand.
- **Config `outputOptions.android`** is omitted, so every default applies:
  - `packageName` is `agency.izzy.ds.tokens`, and `brands` is every resolver brand;
  - `colorScheme`, `typography` and `shapes` stay `'auto'`. IZZY's tokens use the standard names, so Task 1's table maps every role to an IZZY token with that meaning. No role is hand-mapped and none is invented;
  - fonts aren't config: the generated `DsFonts` has `jetBrainsMono` and `spaceGrotesk`, which `ExampleFonts` supplies.
- **Gradle:**
  - root: `buildscript { dependencies { classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.4.21") } }`, plus `com.android.application` 9.4.1 and `org.jetbrains.kotlin.plugin.compose` 2.4.21;
  - settings: `pluginManagement { includeBuild("../.izzy-ds/android") }`;
  - app: namespace and applicationId `agency.izzy.ds.example`, SDK 37/37/26, `id("agency.izzy.ds.android")`, and `izzyDs { … }` pointing at `../../dist/android/…` (`androidDistDir` is `dist/android` for role `both`), with `packageDir` = `../../<config.packageDir>`.
- **`MainActivity`:**
  - extends `AppCompatActivity` and calls `enableEdgeToEdge()` and `setContent { DsTheme(fonts = ExampleFonts) { } }`;
  - manifest theme `Theme.AppCompat.NoActionBar`;
  - declares `AppLocalesMetadataHolderService` with `autoStoreLocales`, and `android:localeConfig="@xml/locales_config"` (en, fr).

- [ ] **Step 1: Write the failing tests**

`izzy-android-strings.test.ts`:
- `androidStringXml` vectors (`// test input`):
  - `Tout ce qu'il vous faut` → `Tout ce qu\'il vous faut`
  - `"q"` → `\"q\"`
  - `@home` → `\@home`
  - `?x` → `\?x`
  - `a & b <c>` → `a &amp; b &lt;c&gt;`
  - `l1\nl2` → `l1\\nl2`
- EN and FR `strings_services.xml` declare the same 32 names (16 services × 2).
- `content-source.json.keys` contains no key starting with `caseStudies.`, `testimonials.` or `ticker.`.
- `content-source.json.commit` is `b078e5c0d93ff3f1ab3dd4ccf4278a8d1e6ed1c7`.
- Each `res/font` file's SHA-256 equals the `examples/izzy/fonts/fonts.lock.json` entry of the file it was copied from.

`izzy-android-output.test.ts`, over the built `examples/izzy/dist/android/`:
- `izzy-ds-material-roles.json` maps `colorScheme.outline` → `color.border.control`, `colorScheme.surfaceContainerHigh` → `color.surface.raised`, `typography.displayLarge` → `typography.title`, and `shapes.medium` → `radius.surface`. This is the `'auto'` mapping of IZZY's names.
- Every value in it is a token in `examples/izzy/dist/registry.json`.
- `dist/android/kotlin/agency/izzy/ds/tokens/DsMaterialTheme.kt` declares `data class DsFonts(val jetBrainsMono: FontFamily, val spaceGrotesk: FontFamily)`. No file under `examples/izzy/dist/android/` contains `R.font.` or `agency.izzy.ds.example.R`.

`izzy-android-kit-sync.test.ts`: the assert mode, as above.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/examples/izzy-android-strings.test.ts test/examples/izzy-android-output.test.ts test/examples/izzy-android-kit-sync.test.ts`
Expected: FAIL.

- [ ] **Step 3: Generate and build**

1. `node examples/izzy/android/tools/copy-fonts.mjs`
2. `node examples/izzy/android/tools/extract-strings.mjs --source <izzy.agency checkout at b078e5c>`
3. Sync the kit copy.
4. `(cd examples/izzy && node ../../dist/cli/index.js build)`. This needs Task 11's adapter registration on the branch.
5. Generate the wrapper as in Task 12.

- [ ] **Step 4: Verify**

Run: `npx vitest run test/examples && examples/izzy/android/gradlew -p examples/izzy/android :app:assembleDebug buildEnvironment | grep 'kotlin-gradle-plugin:.*2.4.21' && examples/izzy/android/gradlew -p examples/izzy/android :app:izzyDsDiagnostics`
Expected:
- the tests PASS;
- the build succeeds;
- the `grep` prints a line;
- the diagnostics show `"pseudoLocales":{"debug":true}`.

- [ ] **Step 5: Commit**

```bash
git add examples/izzy/android examples/izzy/.izzy-ds examples/izzy/dist test/examples
git commit -m "feat(example-android): scaffold the Compose example with real IZZY strings and fonts"
```

### Task 19: Spike — JVM rendering (pseudo-locales, RTL, theme bridge, ATF under Robolectric)

**Files:**
- Create: `native/android/kit/sources/test/kotlin/agency/izzy/ds/kit/{JvmAtf.kt,IzzyDsJvmCapabilityTest.kt}`, `native/android/kit/sources/shared/kotlin/agency/izzy/ds/kit/AtfResults.kt`
- Modify: `src/adapters/android/tokens/matrix.ts` (`PSEUDO_LOCALE_ENGINE`), only if the spike requires it

**Interfaces:**
- Produces:
  - `fun runJvmAtf(rootView: View): List<AtfResult>`. It sets `Build.FINGERPRINT` as `roborazzi-accessibility-check` 1.77.0 does (cite its source file in a KDoc), runs `AccessibilityValidator().setRunChecksFromRootView(true).setThrowExceptionFor(null).addCheckListener(collector).check(rootView)`, and restores the fingerprint.
  - `data class AtfResult(val check: String, val type: String, val element: String, val message: String)` with `fun elementId(e: ViewHierarchyElement, index: Int): String`, which returns the resource name, or `class:<className>#<index>`.

**The questions**, with AGP 9.4.1, Robolectric 4.17 at SDK 35 and NATIVE graphics:
- Do `en-XA`/`ar-XB` strings resolve?
- Does `+ar-rXB` give RTL layout?
- Does `IzzyDsThemeBridge.Provide("izzy","light")` change the colours that `DsTheme` resolves?
- Does JVM ATF see Compose nodes?

**Fallbacks:**
- Pseudo strings missing → set `PSEUDO_LOCALE_ENGINE = 'emulator'`. Task 24 then captures those configs.
- RTL missing → the Task 22 tester wraps RTL configs in `DeviceConfigurationOverride.LayoutDirection(Rtl)`.
- Bridge ineffective → that is a generator bug: fix Task 3, never work around it.
- JVM ATF blind → `-Pizzyds.a11y=jvm` writes `a11y: null`, and the local `detail` says `unavailable`. CI's emulator stays the authority; record this as a deviation from §7.4.

- [ ] **Step 1: Write the capability tests** (they stay in the kit as regression tests; `@Config(sdk = [35])`, `@GraphicsMode(NATIVE)`)

- `enXa`: under `+en-rXA`, the canary (`getIdentifier("izzy_ds_pseudo_canary","string",packageName)`) differs from `"izzy-ds canary"` and is longer.
- `arXb`:
  - under `+ar-rXB`, the canary contains a char in U+200E–U+200F or U+202A–U+202E;
  - a composable sees `LocalLayoutDirection.current == Rtl`.
- `bridge`: the first entry of the gallery named in the `izzyds.gallery` meta-data is the app's content, so it supplies the app's own `DsFonts`. Captured with `captureToImage()` inside `IzzyDsThemeBridge.Provide(<default brand>, "light") { entry.content() }`, its pixels differ from the capture under `"dark"`. The kit never calls the generated `DsTheme` itself.
- `jvmAtf`: `Box(Modifier.size(30.dp).clickable {})` (`// test input`) → a `TouchTargetSizeCheck` `ERROR`.

- [ ] **Step 2: Run them in the example**

Run: sync the kit copy, then `examples/izzy/android/gradlew -p examples/izzy/android :app:testDebugUnitTest --tests 'agency.izzy.ds.kit.IzzyDsJvmCapabilityTest'`
Expected: each test PASSES, or FAILS in a way that selects its fallback.

- [ ] **Step 3: Apply the outcome**

- Keep the passing tests.
- Apply each failing test's fallback, and change that test to assert the fallback.
- Put the observed strings and the decision in the commit message.

- [ ] **Step 4: Re-run until every test passes**

Run: the Step 2 command, plus `npx vitest run test/adapters/android/matrix.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add native/android/kit/sources examples/izzy/.izzy-ds/android src/adapters/android/tokens/matrix.ts
git commit -m "spike(android): pin JVM pseudo-locale, RTL, theme bridge and ATF behaviour"
```

### Task 20: Spike — capturing ATF results on the emulator

**Files:**
- Create: `native/android/kit/sources/androidTest/kotlin/agency/izzy/ds/kit/{EmulatorAtf.kt,IzzyDsEmulatorCapabilityTest.kt}`
- Modify: `src/adapters/android/emulator.ts` (`collectEmulatorResults`), only if the transport changes

**Interfaces:**
- Produces:
  - `fun izzyValidator(collector: MutableList<AtfResult>): AccessibilityValidator`, built as `AccessibilityValidator().setRunChecksFromRootView(true).setThrowExceptionFor(null).addCheckListener(...)`.
  - `fun writeTestOutput(relativePath: String, bytes: ByteArray)`, using `TestStorage().openOutputFile`.

**The questions:**
- Does the listener receive every result without the test failing early?
- Does a `TestStorage` file reach `app/build/outputs/connected_android_test_additional_output/`?

**Fallbacks:**
- Listener → `validator.checkAndReturnResults(view)` on each Compose root after `tryPerformAccessibilityChecks()`, still with `setThrowExceptionFor(null)`. Never catch the exception: that loses `WARNING`/`INFO`.
- Transport → `collectEmulatorResults` runs `adb pull /sdcard/googletest/test_outputfiles/izzy-ds <cache dir>`.

- [ ] **Step 1: Write the capability test**

Use `createAndroidComposeRule<ComponentActivity>()` and `rule.enableAccessibilityChecks(izzyValidator(collected))`. The content is the 30 dp clickable box (`// test input`). Call `onRoot().tryPerformAccessibilityChecks()`. Then:
- assert no exception;
- assert `collected` has `TouchTargetSizeCheck` `ERROR`;
- write `izzy-ds/capability.json`.

- [ ] **Step 2: Run on an API 35 emulator**

Run: sync the kit copy, then `examples/izzy/android/gradlew -p examples/izzy/android :app:connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=agency.izzy.ds.kit.IzzyDsEmulatorCapabilityTest && find examples/izzy/android/app/build/outputs/connected_android_test_additional_output -name capability.json`
Expected: PASS, with one path printed. Otherwise apply the fallbacks.

- [ ] **Step 3: Apply the outcome**

Keep the test. If the transport changed, update `collectEmulatorResults` and its Task 9 test, and note the decision in the commit message.

- [ ] **Step 4: Re-run until green**

Run: the Step 2 command, plus `npx vitest run test/adapters/android/rendered.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add native/android/kit/sources examples/izzy/.izzy-ds/android src/adapters/android/emulator.ts test/adapters/android
git commit -m "spike(android): capture every ATF result on the emulator without failing early"
```

### Task 21: Example components, previews and gallery

**Files:**
- Create: `examples/izzy/android/app/src/main/kotlin/agency/izzy/ds/example/ui/components/{DsButton.kt,DsTextField.kt,DsCard.kt,DsTopBar.kt,DsEmptyState.kt}`
- Create: `examples/izzy/android/app/src/debug/kotlin/agency/izzy/ds/example/gallery/{ButtonPreviews.kt,TextFieldPreviews.kt,CardPreviews.kt,NavigationPreviews.kt,EmptyStatePreviews.kt,ExampleGallery.kt}`, `app/src/debug/AndroidManifest.xml`
- Modify: `examples/izzy/specs/components/{button,text-field,card,navigation}.md` and `examples/izzy/specs/patterns/empty-state.md` (Plan 4's files: add `android` to `platforms`, plus `tokens.android` and `implementations.android`). Empty state's spec is the pattern spec, so `DsEmptyState.kt` passes Plan 2's component coverage.
- Test: `examples/izzy/android/app/src/test/kotlin/agency/izzy/ds/example/ComponentContractTest.kt`

**Interfaces:**
- Consumes: the generated `DsTheme`, `Ds*` and `DsMatrix` (Task 4); the kit's `DsState`, `DsGallery` and `rememberDsInteraction` (Task 17); Plan 4's `size.target.android`.
- Produces:

| Spec | Composable | Material control | Copy |
|---|---|---|---|
| Button | `DsButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, loading: Boolean = false, interactionSource: MutableInteractionSource? = null)` | `Button` | `newsletter_subscribe` |
| Text field | `DsTextField(value: String, onValueChange: (String) -> Unit, label: String, modifier: Modifier = Modifier, placeholder: String? = null, supportingText: String? = null, error: String? = null, enabled: Boolean = true)` | `OutlinedTextField` | `newsletter_email_label`, `newsletter_email_placeholder`, `newsletter_note`, `newsletter_error` |
| Card | `DsCard(title: String, subtitle: String, modifier: Modifier = Modifier)` | `Card` (not clickable) | first `serviceCatalog` entry |
| Navigation | `DsTopBar(title: String, language: String, onLanguageChange: (String) -> Unit, modifier: Modifier = Modifier)` | `TopAppBar` + `SingleChoiceSegmentedButtonRow` (EN/FR; labels `nav_switch_to_*`) | `capabilities_section_label`, `lang_option_*` |
| Empty state | `DsEmptyState(title: String, message: String, action: String?, onAction: () -> Unit, modifier: Modifier = Modifier)` | `Text` + `DsButton` | `not_found_*` |

- Each component's `tokens.android` is derived from its Android implementation's actual token usage, never copied from `tokens.web` (which holds the web-only `size.target.web`). Step 3 prints `androidAdapter.tokenUsage` (Task 11: `tokenUsageInSource` with the `izzy-ds-material-roles.json` aliases) for each `implementations.android` file, from a scratch vitest file deleted afterwards, and sets `tokens.android` to exactly that list, as Plan 5 Task 12 (Step 3, item 4) does for `tokens.ios`. Where the implementation sets a minimum target, the list contains `size.target.android`; no list contains `size.target.web`.
- Colours go through `ButtonDefaults.buttonColors(...)`, `OutlinedTextFieldDefaults.colors(...)`, `CardDefaults.cardColors(...)` and `TopAppBarDefaults.topAppBarColors(...)`, all with `Ds*` arguments.
- Segmented buttons get `Modifier.minimumInteractiveComponentSize()` if ATF reports them under 48 dp. Any explicit minimum size (`defaultMinSize`/`sizeIn`) uses `DsSize.targetAndroid`, never a raw `48.dp`.
- Previews and gallery entries:
  - Every preview is `@DsMatrix @DsState("<spec name>", "<state>") @Composable private fun <Component><State>()`.
  - It calls `DsTheme(fonts = ExampleFonts) { … }` with **no** brand/appearance arguments, so the bridge can override them.
  - It has a matching `DsGalleryEntry` in `ExampleGallery`.
  - There is one preview per spec `states:` entry; interaction states use `rememberDsInteraction`.
  - The debug manifest sets `izzyds.gallery = agency.izzy.ds.example.gallery.ExampleGallery`.

- [ ] **Step 1: Write the failing test**

`ComponentContractTest` (Robolectric, SDK 35):
- The `(component, state)` set of `ExampleGallery.entries` equals the set read from the spec front matter. A small single-line `states:` parser, written for this test, reads it.
- `DsButton` exposes `Role.Button`.
- `DsTopBar`'s segments expose `contentDescription` from `nav_switch_to_english`/`_french`.
- `DsTheme { Text("x") }` (`// test input`) with no `fonts` argument and no `LocalDsFonts` provider throws `IllegalStateException` whose message names `DsFonts`. It never renders in a system font.

- [ ] **Step 2: Run it to verify it fails**

Run: `examples/izzy/android/gradlew -p examples/izzy/android :app:testDebugUnitTest --tests '*ComponentContractTest*'`
Expected: FAIL.

- [ ] **Step 3: Implement the components, previews, gallery and spec keys**

Write the components, then set `platforms`, `implementations.android` and `tokens.android` (the printed usage, above) in each spec. These edits stale the five specs' attestations; Task 26 re-attests them.

- [ ] **Step 4: Run it, then the PR tier outside CI**

The attestations are stale until Task 26, so the exit-0 run is limited to the source and rendered stages, and the spec stage is checked by its findings.

Run: the Step 2 command, then `(cd examples/izzy && node ../../dist/cli/index.js check --platform android --tier pr --stage source rendered); echo $?`, then `(cd examples/izzy && node ../../dist/cli/index.js check --platform android --tier pr --stage spec --json)`
Expected:
- PASS, and the source-and-rendered check exits 0;
- the source and Lint units `pass`;
- the rendered units are `not-run` with `requires: 'ci-environment'`;
- the spec run has no `android/*` or `core/spec-*` finding (so every `tokens.android` matches its implementation's usage), and every other finding is a `core/attestation-stale` that Task 26's re-attestation clears.

- [ ] **Step 5: Commit**

```bash
git add examples/izzy/android/app/src examples/izzy/specs/components examples/izzy/specs/patterns/empty-state.md
git commit -m "feat(example-android): add the five components, their previews and gallery"
```

### Task 22: Kit JVM preview tester

**Files:**
- Create: `native/android/kit/sources/test/kotlin/agency/izzy/ds/kit/{IzzyDsPreviewTester.kt,ResultWriter.kt,RenderMatrixReader.kt}`
- Test: `native/android/kit/sources/test/kotlin/agency/izzy/ds/kit/IzzyDsKitSelfTest.kt` (runs inside the example)

**Interfaces:**
- Consumes: Task 19 `runJvmAtf`; the generated `agency.izzy.ds.generated.IzzyDsThemeBridge`; Task 9's JSON schemas, field for field.
- Produces:
  - **`class IzzyDsPreviewTester : ComposePreviewTester<…>`**, with a no-arg constructor that delegates capture to Roborazzi's `AndroidComposePreviewTester`.
    - `testParameters()` keeps the previews that:
      - have `@DsState` (via `includeAnnotationInfoForAllOf(DsState::class.java)`/`getAnnotation<DsState>()`);
      - have a component in `izzyds.components` (empty means all);
      - have a `name` that is a matrix key whose tiers contain `izzyds.tier` and whose `screenshotEngine` is `jvm`;
      - are a PR config, or have a brand in `izzyds.brands` (empty means all). This is Task 9's selection, so the nightly tier renders only the brands the app ships.
    - Once per run, it writes `<out>/<run>/planned-<uuid>.json`, and `gallery-<uuid>.json` with the entries of the gallery object named in the `izzyds.gallery` meta-data.
    - `test()`:
      1. Wraps the preview in `IzzyDsThemeBridge.Provide(config.brand, config.appearance) { preview() }`.
      2. Captures to `<screenshots>/<Component>/<state>/<key>.png`.
      3. In a `RoborazziComposeCaptureOption.afterCapture()`, checks the canary for pseudo-locale keys and, when `izzyds.a11y == "jvm"`, runs `runJvmAtf`.
      4. Writes `<out>/<run>/<Component>/<state>/<key>.json` atomically.
      5. On any throwable, writes the JSON with `error` set and does not rethrow.
  - `fun writeResult(dir: File, result: RenderUnitResult)` and `fun readMatrix(path: String): RenderMatrix` (`org.json`).

- [ ] **Step 1: Write the failing self-test**

`IzzyDsKitSelfTest`:
- a write/read round trip keeps every field;
- `readMatrix` on the example's matrix returns 9 PR configs and 14 configs in total.

- [ ] **Step 2: Run it to verify it fails**

Run: `examples/izzy/android/gradlew -p examples/izzy/android :app:testDebugUnitTest --tests '*IzzyDsKitSelfTest*'`
Expected: FAIL.

- [ ] **Step 3: Implement**, then sync the kit copy.

- [ ] **Step 4: Verify on the example**

Run: `examples/izzy/android/gradlew -p examples/izzy/android :app:testDebugUnitTest --tests '*IzzyDsKitSelfTest*' && examples/izzy/android/gradlew -p examples/izzy/android :app:recordRoborazziDebug -Pizzyds.tier=nightly -Pizzyds.run=t1 -Pizzyds.a11y=jvm -Pizzyds.out=$PWD/examples/izzy/.izzy-ds/cache/android/rendered && ls examples/izzy/.izzy-ds/cache/android/rendered/t1/Button/*`
Expected:
- PASS;
- one JSON per (Button state × 14 nightly keys), each with `"error":null`;
- a `gallery-*.json` listing every entry.

- [ ] **Step 5: Commit**

```bash
git add native/android/kit/sources examples/izzy/.izzy-ds/android
git commit -m "feat(native-android): add the Roborazzi preview tester with the theme bridge and JVM ATF"
```

### Task 23: Two brands and high contrast render (fixture)

**Files:**
- Create: `test/fixtures/android/multi-brand/` (`// test input` throughout):
  - `.izzy-ds/config.json`: brands `alpha` and `beta`, appearances `light`, `dark` and `high-contrast`, `outputs ["android"]`, a `platforms.android` block like the example's (app `brands` at its default, both), and `outputOptions.android` with explicit `colorScheme`/`typography`/`shapes` maps over the fixture's own tokens (it doesn't carry every standard name);
  - `tokens/*.tokens.json` and `tokens/izzy-ds.resolver.json`: two palettes, a `high-contrast` appearance, `typography.body` (generic `system-ui`, so `DsFonts` has no properties and `DsTheme { … }` needs no fonts) and `radius.control`;
  - `android/`: a Gradle app with one component, `Swatch`, that draws `DsColor.surfaceDefault` behind `DsColor.textDefault`, with one `@DsMatrix @DsState("Swatch","default")` preview and a gallery entry.
- Test: `test/integration/android/multi-brand.int.test.ts`

**Interfaces:**
- Consumes: Plan 1 `izzy-ds build`; Tasks 4, 9, 11, 17 and 22.

- [ ] **Step 1: Write the failing test** (`describe.runIf(process.env.IZZY_DS_ANDROID_INTEGRATION === '1')`)

1. Copy the fixture to a temp dir.
2. Write the kit `create` steps of `androidInstallSteps` into it.
3. Run `node <repo>/dist/cli/index.js build` there.
4. Run `<repo>/examples/izzy/android/gradlew -p <tmp>/android :app:recordRoborazziDebug -Pizzyds.tier=nightly -Pizzyds.run=mb -Pizzyds.a11y=off -Pizzyds.out=<tmp>/.izzy-ds/cache/android/rendered`.

Assert:
- result JSON exists for `alpha.light…`, `beta.light…`, `alpha.high-contrast…` and `beta.dark…`, all with `error: null`;
- the PNGs for `alpha.light.ltr.default.en` and `beta.light.ltr.default.en` differ in bytes, and so do the ones for `alpha.light…` and `alpha.high-contrast…`;
- `node <repo>/dist/cli/index.js check --platform android --tier nightly --json > <tmp>/r.json`, run outside CI, lists rendered unit ids that `parseRenderedUnitId` parses. Their `configKey`s (`<brand>,<appearance>,<direction>,<textSize>,<locale>`) cover brands `alpha` and `beta` in the first field, and appearance `high-contrast` in the second.

- [ ] **Step 2: Run it to verify it fails**

Run: `IZZY_DS_ANDROID_INTEGRATION=1 npx vitest run test/integration/android/multi-brand.int.test.ts`
Expected: FAIL until the fixture exists.

- [ ] **Step 3: Create the fixture**

- [ ] **Step 4: Run it to verify it passes**

Run: the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add test/fixtures/android/multi-brand test/integration/android/multi-brand.int.test.ts
git commit -m "test(android): prove two brands and high contrast render through the theme bridge"
```

### Task 24: Kit emulator gallery accessibility test

**Files:**
- Create: `native/android/kit/sources/androidTest/kotlin/agency/izzy/ds/kit/IzzyDsGalleryA11yTest.kt`

**Interfaces:**
- Consumes: Task 20 `izzyValidator` and `writeTestOutput`; Task 22 `writeResult`/`readMatrix`; the gallery meta-data; `IzzyDsThemeBridge`.
- Produces: `IzzyDsGalleryA11yTest`, a JUnit4 `Parameterized` test over gallery entries (filtered by `izzyds.components`) × matrix configs for `izzyds.tier`, narrowed by `izzyds.brands` as in Task 22, with the matrix read from androidTest assets. For each:
  1. `setContent { DeviceConfigurationOverride(Locales(LocaleList(locale)) then FontScale(scale) then DarkMode(night) then LayoutDirection(dir)) { IzzyDsThemeBridge.Provide(brand, appearance) { Box(Modifier.semantics { testTagsAsResourceId = true }) { entry.content() } } } }`.
  2. `onRoot().tryPerformAccessibilityChecks()`, then the canary check.
  3. For `screenshotEngine == 'emulator'` configs: `onRoot().captureToImage()`, written as a PNG via `writeTestOutput`.
  4. Write the JSON (`engine: "emulator"`, `run` = `izzyds.run`).

  A planned file is written at class start.

- [ ] **Step 1: Write the test as specified**

- [ ] **Step 2: Run it on an API 35 emulator**

Run: sync the kit copy, then `examples/izzy/android/gradlew -p examples/izzy/android :app:connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=agency.izzy.ds.kit.IzzyDsGalleryA11yTest -Pandroid.testInstrumentationRunnerArguments.izzyds.tier=pr -Pandroid.testInstrumentationRunnerArguments.izzyds.run=e1`
Expected: the task succeeds, with one JSON per (entry × PR config) for run `e1` and one planned file.

- [ ] **Step 3: Check the failure path**

Temporarily add a gallery entry with the 30 dp clickable box (`// test input`).
Expected: the task still succeeds, and that entry's JSON has `TouchTargetSizeCheck` `ERROR`. Remove the entry.

- [ ] **Step 4: Run the adapter end to end on the emulator**

Run: `(cd examples/izzy && CI=true node ../../dist/cli/index.js check --platform android --tier pr --json > /tmp/izzy-android.json); echo $?`
Expected:
- exit 0 or 1;
- every rendered unit is `pass` or `fail` with `requires: 'ci-environment'`;
- no `error` and no `not-run`.

Then run the same command without `CI=true`.
Expected: rendered units are `not-run` with `requires` and `local preview:`/`local JVM ATF:` details.

- [ ] **Step 5: Commit**

```bash
git add native/android/kit/sources examples/izzy/.izzy-ds/android
git commit -m "feat(native-android): run the gallery accessibility pass on the emulator"
```

### Task 25: Services list screen

**Files:**
- Create: `examples/izzy/android/app/src/main/kotlin/agency/izzy/ds/example/ui/services/{ServicesScreen.kt,ContactLinks.kt}`, `examples/izzy/android/app/src/debug/kotlin/agency/izzy/ds/example/gallery/ServicesListPreviews.kt`
- Modify: `MainActivity.kt` (`setContent { DsTheme(fonts = ExampleFonts) { ServicesScreen() } }`), `ExampleGallery.kt`, `ComponentContractTest.kt` (Task 21). No spec file is created or edited: no plan owns a services-list spec.
- Test: `examples/izzy/android/app/src/test/kotlin/agency/izzy/ds/example/ServicesScreenTest.kt`

**Interfaces:**
- Produces: `@Composable fun ServicesScreen(modifier: Modifier = Modifier)`:
  - a `Scaffold` with `DsTopBar(title = capabilities_section_label, language = current app locale, onLanguageChange = { AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(it)) })`;
  - a `LazyColumn` with `services_heading`, `services_intro`, one `DsCard` per `serviceCatalog` entry (testTag `services.card`), then `DsButton(text = cta_book_scoping_call, onClick = { LocalUriHandler.current.openUri(contactUrl(language)) })`;
  - insets from the `Scaffold` padding;
  - one spec-less gallery entry, `DsGalleryEntry("ServicesList", "default")`, with its `@DsMatrix @DsState("ServicesList", "default")` preview in `ServicesListPreviews.kt`. This matches Plan 5's `ServicesListGallery`. The screen lives in `ui/services/`, outside the `components` glob, so coverage needs no spec, and Task 9 still renders and audits it.
- `ContactLinks.kt` defines `fun contactUrl(language: String): String`:
  - `"fr"` → `"https://izzy.agency/fr/contactez-nous/"`;
  - anything else → `"https://izzy.agency/en/contact/"`.

  These are URLs, not UI text, so no text rule applies. Claude's call, pending IZZY's confirmation: the CTA opens the contact page, not the booking calendar.

- [ ] **Step 1: Write the failing test**

`ServicesScreenTest` (Robolectric):
- under `+fr`, a node with text `Expertises` exists;
- `onAllNodes(hasText("Formation IA en entreprise")).assertCountEquals(1)`;
- there are 16 `services.card` nodes, including `Automatisation IA n8n`;
- clicking `Réserver un appel de cadrage`, with a fake `LocalUriHandler`, records `https://izzy.agency/fr/contactez-nous/`;
- under `+en`, the URL is `https://izzy.agency/en/contact/`.

`ComponentContractTest` changes: the `(component, state)` set of `ExampleGallery.entries` now equals the spec set plus `("ServicesList", "default")`.

- [ ] **Step 2: Run it to verify it fails**

Run: `examples/izzy/android/gradlew -p examples/izzy/android :app:testDebugUnitTest --tests '*ServicesScreenTest*' --tests '*ComponentContractTest*'`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run it to verify it passes**

Run: the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add examples/izzy/android/app/src
git commit -m "feat(example-android): add the real services list screen with EN/FR switch and contact CTA"
```

### Task 26: Example passes `izzy-ds check` at `strict`

**Files:**
- Create: `examples/izzy/android/app/src/test/screenshots/**` (goldens recorded on Linux)
- Modify: `examples/izzy/.izzy-ds/reviews/{button,text-field,card,navigation,empty-state}.json` (re-attested through Plan 2's `izzy-ds attest`), and whatever the check or the reviews require, inside `examples/izzy/android/**` only

This task runs last. Plan 5's example is already merged (merge order Plan 4 → Plan 5 → Plan 6), so these attestations cover web, iOS and Android, and they are the final ones.

- [ ] **Step 1: Record goldens on Linux**

Push the branch. When goldens are missing, the `android-example` job (Task 27) uploads `examples/izzy/android/app/build/outputs/roborazzi`. Copy those images into `app/src/test/screenshots/`. Never record on macOS: Robolectric font rendering differs between hosts.

- [ ] **Step 2: Run both tiers with the emulator and fix every finding**

The attestations are still stale here (Task 21's spec edits and this step's fixes), so these pre-attestation runs use `--stage source rendered`; Step 3's final run covers the spec stage.

Run: `(cd examples/izzy && CI=true node ../../dist/cli/index.js check --platform android --tier pr --stage source rendered); echo $?`, then the same with `--tier nightly`.
Expected: exit `0` for both, with an empty Android baseline. Fix findings in code, never with `--accept`.

- [ ] **Step 3: Run the reviews and record the attestations**

For each spec this plan edits (Button, Text field, Card, Navigation, Empty state), run impeccable `harden`, `audit`, `audit.native`, `polish`, `audit`, `audit.native`, and fix every P0 and P1. If a fix changed a component's token usage, re-derive its `tokens.android` as in Task 21 first. Then run `(cd examples/izzy && node ../../dist/cli/index.js attest <Name> --impeccable 4.7.0 --commands harden audit audit.native polish audit audit.native --p0 0 --p1 0)`. This is Plan 2's `validateCommands` sequence for specs covering web, iOS and Android.
Expected: each `attest` exits 0.

If impeccable's `overused-font` fires for Space Grotesk, record exactly one acceptance:
`izzy-ds check --accept <finding> --reason "Claude (pending IZZY confirmation): Space Grotesk is IZZY's brand typeface"`.
Never change the brand fonts.

Run: `(cd examples/izzy && node ../../dist/cli/index.js check --platform android --tier pr); echo $?`
Expected: `0`.

- [ ] **Step 4: Commit**

```bash
git add examples/izzy
git commit -m "feat(example-android): pass izzy-ds check at strict on PR and nightly tiers"
```

### Task 27: CI jobs and the release-side JARs

**Files:**
- Modify: `.github/workflows/ci.yml` (add jobs `android-native` and `android-example`; Plan 0 Task 2's hygiene test must still pass)
- Modify: `.github/workflows/release.yml` (Plan 3's file: add job `native-android`, and add `native-android` to `publish.needs`. Nothing else in `publish` changes.)
- Test: `test/repo/android-ci.test.ts`

**Jobs:**
- **`android-native`** (`ubuntu-latest`, `timeout-minutes: 30`):
  1. checkout (`persist-credentials: false`), setup-java (`temurin`, `21`), `gradle/actions/wrapper-validation`, `gradle/actions/setup-gradle`, setup-node (`.nvmrc`);
  2. `npm ci`, `npm run build`, `npm run native:android`;
  3. `native/android/gradlew -p native/android check` and `native/android/gradlew -p native/android/kit test`;
  4. `node dist/cli/index.js tools fetch android --all`;
  5. `IZZY_DS_ANDROID_INTEGRATION=1 npx vitest run test/integration/android`.
- **`android-example`** (`ubuntu-latest`, `timeout-minutes: 60`):
  1. the same setup, plus `npm run native:android` and `tools fetch android`;
  2. the README's KVM step;
  3. `ReactiveCircus/android-emulator-runner` with `api-level: 35`, `target: google_apis`, `arch: x86_64`, `disable-animations: true`, `working-directory: examples/izzy`, and
     `script: node ../../dist/cli/index.js check --platform android --tier ${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }} --json > ../../android-report.json`. Pull requests run the PR tier; the nightly `schedule` trigger (Plan 4 adds it to `ci.yml`) and pushes to `main` run the full nightly matrix. `--json` is Plan 2's boolean, so the report reaches the file by redirection;
  4. `actions/upload-artifact` (`if: always()`) with `android-report.json` and `examples/izzy/android/app/build/outputs/roborazzi`.
- **`release.yml` `native-android`.** Plan 3 owns the file, and Plan 6 adds this job and one `publish.needs` entry, following Plan 3 Task 20's native-job contract:
  - `needs: verify`, `permissions: { contents: read }`, `runs-on: ubuntu-24.04`, `timeout-minutes: 30`. No `id-token`, no `environment`, no `npm publish`;
  - checkout (`persist-credentials: false`), setup-java (`temurin`, `21`), `gradle/actions/wrapper-validation`, `gradle/actions/setup-gradle` with `cache-disabled: true` (a release build reads no cache), and setup-node (`node-version-file: .nvmrc`, `package-manager-cache: false`);
  - `node scripts/native-android.mjs --no-manifest`, which builds both rules JARs and fills only `native-dist/android/`;
  - `tar -cf native-android.tar native-dist/android`, from the repo root;
  - `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2` with `name: native-android`, `path: native-android.tar`, `archive: false` and `if-no-files-found: error`;
  - `native-android` is added to `publish.needs`. Plan 3's publish job downloads `native-*.tar`, unpacks it, writes `native-dist/manifest.json` and checks it. Plan 6 adds no step to `publish`.

- [ ] **Step 1: Write the failing test**

`android-ci.test.ts`:
- both Android jobs exist in `ci.yml`, with numeric `timeout-minutes`;
- the emulator step has `api-level: 35`, and its `script` contains `--json >` and `--tier ${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }}`;
- every `uses:` in both files ends with `@<40 hex>`;
- setup-java uses `java-version: '21'`;
- `release.yml` job `native-android`:
  - has `needs: verify`, `permissions` deep-equal to `{ contents: 'read' }`, a numeric `timeout-minutes`, and checkout with `persist-credentials: false`;
  - has no `environment`, and its text contains no `id-token` or `npm publish`;
  - runs `node scripts/native-android.mjs --no-manifest`, then `tar -cf native-android.tar native-dist/android`;
  - uploads with `path: native-android.tar`, `archive: false` and `if-no-files-found: error`;
- `publish.needs` includes `native-android`, and no `publish` step mentions `android`.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run test/repo/android-ci.test.ts test/repo/hygiene.test.ts`
Expected: the new test FAILS, and the hygiene test PASSES.

- [ ] **Step 3: Add the jobs as specified**

- [ ] **Step 4: Run the tests, push, and set the timeouts from measurements**

Run: `npx vitest run test/repo`
Expected: PASS.

Then:
1. After three green runs of each job, set `timeout-minutes` to ceil(1.5 × the slowest run).
2. Set the example's `timeouts.gradleMinutes` from the slowest Gradle step.
3. Put the measurements in the commit message.

- [ ] **Step 5: Commit**

```bash
git add .github/workflows/ci.yml .github/workflows/release.yml test/repo/android-ci.test.ts examples/izzy/.izzy-ds/config.json
git commit -m "ci(android): add rules, kit and emulator jobs and the release JAR build"
```
