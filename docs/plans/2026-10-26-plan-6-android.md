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
  - Android registry names are `Ds<Group>.<camel>`, taken from `platformNames(...).android`, always without backticks. A camel part that would start with a digit is prefixed with the lowerCamel group name (`space.2xl` → `DsSpace.space2xl`, `radius.2xl` → `DsRadius.radius2xl`), a keyword stays bare (`color.is` → `DsColor.is`), and a collision throws Plan 0's `NameCollisionError`. This plan never re-derives a name.
  - Plan 0's `platformNames` returns bare names (`DsColor.is`). Plan 0's `kotlinIdentifier` validates and backticks Kotlin hard keywords (`kotlinIdentifier('is') === '`is`'`). This plan backticks wherever generated Kotlin declares or references a keyword (`` val `is` ``, `` DsColor.`is` ``) by passing each part through `kotlinIdentifier`, via Task 2's `kotlinName`/`kotlinRef`. It never adds backticks of its own.
  - Every comparison of a Kotlin symbol from user code against the registry (the detekt allowlist, the usage index, `DsTokenUse`) first removes every backtick (`kotlinSymbolKey`, Task 6), so `` DsColor.`is` `` in user code matches the registry name `DsColor.is`.
  - Plan 0 error constructors: `new ConfigError(field, message)`, `new NameCollisionError(names, platform, message?)`, `new UnsafePathError(path, message?)`, `new NativeIntegrityError(path, message?)`.
  - Registries: this plan registers by editing the array literals in `src/adapters/index.ts` (`adapters`) and `src/core/trust-executables.ts` (`trustExecutables`), each importing the exported item. Importing an `src/adapters/android/*` module never registers anything.
  - Per-user writes outside the repo (the tools cache of `izzy-ds tools fetch android`) are listed in Plan 0 Task 2's `WRITE_ALLOWLIST` with their reason (Task 7).
  - Paths are repo-relative POSIX.
  - Writes go through `safe-fs`.
  - Generated code goes through `escape.ts` (`kotlinIdentifier`, `kotlinString`, `xmlText`, `xmlAttr`, `yamlScalar`), and Kotlin names through Task 2's `kotlinName`.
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
- Generated Android files go under `tokens-dist/android/` in the home, and never to `tokens-dist/registry.json`.
  - Token Kotlin goes to `tokens-dist/android/kotlin/<package path>/`.
  - The theme bridge goes to `tokens-dist/android/kotlin/agency/izzy/ds/generated/`.
  - The render matrix goes to `tokens-dist/android/izzy-ds-render-matrix.json`.
  - The resolved Material role mapping goes to `tokens-dist/android/izzy-ds-material-roles.json`, so an app reads it without the home's config.
- Every reader resolves them through Plan 0's `homeLayout(config).registryRoot` (Task 1 `androidDistDir`): `tokens-dist/android/…` in a home, `.izzy-ds/home/tokens-dist/android/…` in a consumer. There is no `outputDir` option.
- Output is deterministic:
  - no timestamps (Style Dictionary's `fileHeaderTimestamp` stays off);
  - tokens are sorted by name;
  - token `$description`/`comment` text never reaches Kotlin, because `compose/object` pastes `token.comment` raw into `/** */`.
- Only UI tokens are emitted (Plan 1 `isUiToken`).
- Supported DTCG types are `color`, `dimension`, `number`, `duration`, `cubicBezier`, `fontFamily`, `fontWeight` and `typography`. Any other type on a UI token is a build error that names the token.
- Units:
  - `dimension` `px` → `dp` 1:1, and `rem` → `dp` × 16.
  - Dimensions in `outputOptions.android.spGroups` (default `["font", "letter-spacing"]`), and the `fontSize`/`letterSpacing` of `typography` tokens, become `sp` by the same rule.
    > **2026-12-08:** the default gained `letter-spacing`. Compose takes letter spacing only as a `TextUnit`, so a `Dp` constant in a group of that name has no use, and the IZZY example set must come out usable with no configuration. An explicit `spGroups` is kept as written.
  - `lineHeight` → `.em`.
  - `duration` → integer milliseconds; a non-integral value is an error.
- **Fonts come from the app.** The home's output never imports an app's `R` class or names a font resource.
  - Each distinct custom (non-generic) family that the theme's typography tokens use becomes one property of a generated `data class DsFonts`, e.g. `Space Grotesk` → `spaceGrotesk: FontFamily`.
  - The app builds `DsFonts` from its own `R.font` resources, using the generated helpers `dsVariableFontFamily`/`dsStaticFontFamily` with `DsFontWeights`. It passes the result as `DsTheme(fonts = …)` or provides it through `LocalDsFonts`.
  - `LocalDsFonts` has no default fonts. With no provider and no argument, `DsTheme` throws an `IllegalStateException` whose message names `DsFonts`, `LocalDsFonts` and `DsTheme(fonts = …)`, and it never falls back to a system font.
  - Generic first families (`sans-serif`, `serif`, `monospace`, `system-ui`) map to `FontFamily.SansSerif`/`Serif`/`Monospace`/`Default` and need nothing from the app. A theme with no custom family gets a property-less `class DsFonts`, and `DsTheme` then defaults to `DsFonts()`.
  - **A standalone `fontFamily` token produces no Kotlin value**: no constant, no themed accessor, and no symbol in the detekt allowlist. Its only Android output is the `DsFonts` property named after its first family when that family is custom (`fontFamilyProperty`, Task 4); a generic first family produces nothing. Font families reach Compose only through the `DsFonts` the app supplies and the typography tokens built with it. Test: Task 4.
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
  | `compose-rules-detekt` (optional) | v1 | 0.4.24 (2026-12-08: was 0.4.28; see Corrections) | `io/nlopez/compose/rules/detekt/0.4.24/detekt-0.4.24.jar` | 66381 | `366ef67f862d411437ddfa624e0e9b86e58357bc6c0185eca786e38023aeb313` |
  | `compose-rules-common-detekt` (optional) | v1 | 0.4.24 (2026-12-08: was 0.4.28; see Corrections) | `io/nlopez/compose/rules/common-detekt/0.4.24/common-detekt-0.4.24.jar` | 341184 | `1212834e9ae6b530a5f4e960b24f27a52f42fcde1d86fe670d8e8b302025c73e` |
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
- Suppression reasons: none of detekt, Lint, Kotlin or Android XML has a native reason syntax, so a reason is `// izzy-ds: <reason>` in Kotlin, or `<!-- izzy-ds: <reason> -->` in XML. It goes on a line of its own directly above the marker (2026-12-21: not on the marker's line; see Task 6).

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
- `android/copy-emoji`, `android/copy-exclamation` (Task 8, added by the unslop plan)

### Example content and assets
- Copy comes only from izzy.agency commit `b078e5c0d93ff3f1ab3dd4ccf4278a8d1e6ed1c7`:
  - `src/i18n/{en,fr}.json` and `src/content/services/{en,fr}.json`;
  - the `EN`/`FR` labels in `src/components/LangSwitcher.astro`.
- **Confirmed by IZZY on 2026-10-28:**
  - The services list shows a curated **12** services, not all 16, in site order and with the site's own numbers (001 `ai-training`, 002 `agent-readiness-audit`, 003 `ai-security`, 004 `automatisation-ia-n8n`, 005 `ai-visibility-audit`, 006 `ai-integration`, 007 `product-engineering`, 008 `rescue-scale`, 009 `product-design`, 012 `fractional-cto`, 014 `branding`, 016 `long-term-support`). Left out: 010 `platform-infra`, 011 `web3`, 013 `due-diligence`, 015 `content-strategy`. It includes 004 "n8n AI Automation" and 005 "AI Visibility Audit". The no-third-parties rule is about client names, and naming tools IZZY works with is factual.
  - Case studies, testimonials and the client ticker (`caseStudies.*`, `testimonials.*`, `ticker.*`) are never used, because they name clients.
  - The CTA "Book a Scoping Call" (`hero.ctaPrimary`) opens the contact page, not the booking calendar (confirmed): EN `https://izzy.agency/en/contact/`, FR `https://izzy.agency/fr/contactez-nous/` (both verified 200 by the coordinator).
  - The empty state uses the site's real 404 copy.
  - If impeccable's `overused-font` fires on Android, record exactly one baseline acceptance, with reason `IZZY (2026-10-28): Space Grotesk is IZZY's brand typeface`. Android keeps the brand fonts through the Material 3 type scale.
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
3. **Token names that are Kotlin keywords, or that collide or start with a digit after camel-casing.** People expect compilable names (`` DsColor.`is` ``, `DsSpace.space2xl`), a `NameCollisionError` naming both tokens on a collision, and the detekt allowlist and the usage index matching backticked uses in their code. Tests: Tasks 3, 6, 8 and 13.
4. **Token sets other than one brand × light/dark**: two brands, a brand the app doesn't ship, `high-contrast`, a dark-only set, a group that varies by permutation, a custom font family the app hasn't supplied. People expect a matrix of exactly what exists and ships, loud generation errors, and a clear error, never a silent system font, when `DsFonts` is missing. Tests: Tasks 3, 4, 9 and 23.
5. **Crashed or partial rendered runs**, a CI run with no booted emulator, or a pseudo-locale that silently isn't applied. People expect `error`, never `pass`. A local run must never claim CI-only coverage. Tests: Tasks 9, 22 and 24.

## Corrections to spec §7.4 / §12 found while planning (verified 2026-10-26)

- **compose-rules:** 0.6.8 targets detekt 2.0.0-alpha.6. The last release for detekt 1.23.8 is **0.4.28**. This plan uses 0.4.28 on v1 and 0.6.8 on v2.
  > **2026-12-08 (Task 8): the v1 pin is 0.4.24, not 0.4.28.** 0.4.25 and later are compiled with Kotlin 2.2, which needs `kotlin.coroutines.jvm.internal.SpillingKt`, absent from the Kotlin 2.0.21 stdlib bundled in detekt-cli 1.23.8, so they abort it (proven on the real engine); 0.4.24 is the newest that runs. The External tools table's v1 rows, Task 11's compat list and the Task 15 fallback below read 0.4.24.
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
  - Flags checked against `CliArgs.kt` and `FailureSeverity.kt` in `detekt-cli-2.0.0-alpha.6-sources.jar` (2026-10-27): `--input`, `--plugins` and `--config` are split by the platform path separator; `--disable-default-rulesets`, `--build-upon-default-config`, `--base-path` and `--report sarif:<path>` exist; `--fail-on-severity` takes `error|warning|info|never`, case-insensitive.
  - The rule-set API, from `detekt-api-2.0.0-alpha.6-sources.jar`: `class RuleSet(val id: RuleSetId, val rules: Map<RuleName, (Config) -> Rule>)`, with a companion `invoke(id, rules: List<(Config) -> Rule>)` that keys each factory by `Rule.ruleName` (default: the class's simple name).
- **Registry aliases on Android:** §7.4 says arguments must be `Ds*` registry properties. This plan also accepts `MaterialTheme.colorScheme|typography|shapes.<role>`: under §5.2/§5.4 these are generated project aliases, because the generated Material theme sets each role from exactly one registry token (`izzy-ds-material-roles.json`, Task 4). An alias resolves to that token in the usage index (Task 6) and in `DsTokenUse` (Task 13).
- **Roborazzi custom tester:** the 1.77.0 Gradle plugin rejects `includePrivatePreviews = true` with a custom `testerQualifiedClassName` unless `useScanOptionParametersInTester = true`, and then the tester must apply `options().scanOptions` itself (`AndroidGeneratePreviewTestsConfigurator.kt`). Its generated tests load the tester by class name (`getComposePreviewTester("<name>")`), so they compile before the tester exists.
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

**Task order.** Every task needs only tasks numbered before it; no task was renumbered.
- **Task 18's `build` needs Task 11** (adapter registration) merged. `build` reaches the Android output only through the adapter registered in Plan 0's `adapters` array.
- **Task 8** needs the unslop plan's Task 2 (`src/check/copy-tells.ts`, `docs/plans/2026-11-01-unslop.md`) on main, for its copy units.
- **Task 11** needs Plan 3 Task 6 (`ciInstallSteps(pm, packageDir?)`, `ACTION_PINS`, `workflowHygieneProblems`) on main, because the generated workflow is built from them.
- **Task 15** (Stream B) needs **Task 17** (Stream C) merged, because `npm run build:native:android` step 4 reads `native/android/kit/kit-files.json`, and **Plan 3 Task 20** on main, because step 5 and the verification run `scripts/write-native-manifest.mjs`.
- **Tasks 19–22:** Task 19 answers the JVM questions that need no gallery. Task 21 creates the components, previews and gallery, and adds the `bridge` capability test that needs them. Task 22 adds the preview tester and is the first task that runs the rendered stage.
- **Task 26** adds the `android-example` CI job it needs to record Linux goldens. **Task 27** (the `android-native` job, the release job and the measured timeouts) comes last.
- **Example merge order: Plan 4 → Plan 5 → Plan 6.** Tasks 18–26 rebase on Plan 5's merged example. Task 26 is the last task that edits specs, and it re-attests every spec this plan edits, so Plan 6's attestations are the final ones.

**Shared files** (trivial conflicts expected):
- `src/adapters/index.ts`, `src/core/trust-executables.ts` (one entry), `src/cli/program.ts`, `compat.json`, `package.json` scripts.
- `examples/izzy/.izzy-ds/config.json` and `examples/izzy/specs/**` (Plan 4's files; this plan adds `android` keys only).
- `.github/workflows/ci.yml` (Plan 0) and `.github/workflows/release.yml` (Plan 3; this plan adds one job and one `publish.needs` entry).

> **2026-12-05, review 1 of PR #80:** Plan 3's release workflow now consumes the native jobs in `pack`, not `publish`: read every `publish.needs` and "publish job" in this task as `pack.needs` and the `pack` job, and pack with `tar --format=ustar -cf native-android.tar native-dist/android`, `COPYFILE_DISABLE=1` before it on macOS (Plan 3 Task 20's note).

**Consumed from other plans:**
- **Plan 0:**
  - `isCI()` (`src/core/env.ts`).
  - `PlanStep` `{ kind: 'set-platform-config'; platform; patch }`, and `create.source` on kit files copied from the package.
  - `InstallContext.packageManager`.
  - `CheckUnitResult.requires?: 'ci-environment'`.
  - `PlatformConfig.components`, `galleries` and `translations`.
  - `config.outputs`, `config.outputOptions`, `config.packageDir` and `Adapter.outputOptionsSchema`.
  - `STANDARD_TOKENS` (`src/core/standard-tokens.ts`, Task 7), the only names `'auto'` role mapping may use.
  - `platformNames` (bare names, digit-leading parts prefixed with the group), `assertNoCollisions` and `NameCollisionError` (Task 7); `kotlinIdentifier`, which validates and backticks hard keywords (Task 6).
  - `WRITE_ALLOWLIST` in `test/repo/hygiene.test.ts` (Task 2), which Task 7 extends by one line.
  - This plan never calls `loadRegistry`: the source stage gets the `Registry` from `AdapterContext`, so Plan 0's `RegistryError` and the raw `ENOENT` of a missing registry surface from Plan 2's check, not from here.
  - `toolVersions` → `Record<string, string | null>`.
  - `packageRoot()` (Task 8); `homeLayout` (`registryRoot`), `verifiedNativePath()`, `loadNativeManifest()`, and the `trustExecutables` registry with `TrustedExecutable` and `TrustExecutableResolver` (Task 9).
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
  - `izzy-ds attest`. For specs covering web, iOS and Android, `--commands` must be `harden audit audit.native unslop polish audit audit.native`.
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
- **The unslop plan** (`docs/plans/2026-11-01-unslop.md`): Task 2's `copyTells`, `COPY_RULE` and `copyTellMessage` (`src/check/copy-tells.ts`), for Task 8's copy units.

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
  spGroups: string[];                 // default ['font', 'letter-spacing'] (2026-12-08: Compose letter spacing is a TextUnit)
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
export function androidOptionsFrom(config: Config): AndroidOptions;              // throws new ConfigError('platforms.android.options.<zod path>', message)
export function androidOutputOptionsFrom(config: Config): AndroidOutputOptions;  // parses outputOptions.android ?? {}; throws new ConfigError('outputOptions.android.<zod path>', message)
export const ANDROID_DIST = 'tokens-dist/android';
export function androidDistDir(config: Pick<Config, 'role'>): string;   // posix.join(homeLayout(config).registryRoot, ANDROID_DIST)

// detect.ts
export function findGradleRoot(root: string): Promise<string | null>;  // dir with settings.gradle(.kts), depth ≤ 2, skipping node_modules, .git, .izzy-ds, build
export function detectAndroid(root: string): Promise<boolean>;         // read-only
```

**`'auto'` sources (`M3_AUTO_SOURCES`).** Every candidate is a name from Plan 0's standard vocabulary, `STANDARD_TOKENS` (`src/core/standard-tokens.ts`, Plan 0 Task 7), or a `-lg`/`-md`/`-sm` sibling of a standard `typography.*` name (`typography.body-lg`), which that table allows. Plan 3's foundations templates scaffold these names, and Plan 4's IZZY tokens follow them. For each role, the first candidate that is a UI token of the right type wins. That type is `color` for colour roles, `typography` for type roles and `dimension` for shapes. Every chain ends with a **required** `STANDARD_TOKENS` name: colour roles with one of `color.text.default`, `color.text.on-action`, `color.surface.page`, `color.action.primary`, `color.border.control` or `color.status.error`, type roles with `typography.body`, and shape roles with `radius.control`. So `'auto'` maps every role from the required names alone, and the optional names only refine it.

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
| type role `<group><Size>` (`Large`/`Medium`/`Small` → `lg`/`md`/`sm`) | for each name `n` in the group's chain, `typography.<n>-<size>` then `typography.<n>`. Chains: display → `display`, `headline`, `title`, `body`; headline → `headline`, `title`, `body`; title → `title`, `body`; body → `body`; label → `label`, `body`. Every chain's last candidate is `typography.body` |
| `extraSmall`, `small` | `radius.xs` / `radius.sm`, then `radius.control` |
| `medium`, `large`, `extraLarge` | `radius.md` / `radius.lg` / `radius.xl`, then `radius.surface`, then `radius.control` |

An explicit map is checked the same way: an entry naming a missing token, or a token of the wrong type, is listed in the same `M3MappingError`.

- [ ] **Step 1: Write the failing tests**

`m3-roles.test.ts`. Token maps are test inputs, except the IZZY names, which are Plan 4's real names.
- `has the 48 material3 1.4.0 colour roles`: `toHaveLength(48)`, and the last role is `'onTertiaryFixedVariant'`. `M3_AUTO_SOURCES` has an entry for every colour, type and shape role.
- `every 'auto' candidate is standard`: each candidate is a `STANDARD_TOKENS` name of the role's type, or a `-lg`/`-md`/`-sm` sibling of a standard `typography.*` name. Every chain's last candidate is a `STANDARD_TOKENS` entry with `required: true`.
- `the required names alone map every role`: a token set built from `STANDARD_TOKENS.filter(t => t.required)` (name → type; the 12 required names and nothing else) resolves without an `M3MappingError`, and every colour, type and shape role maps to one of those names. Among them: `colorScheme.surfaceContainerHigh === 'color.surface.page'`, `colorScheme.outlineVariant === 'color.border.control'`, `colorScheme.onSurfaceVariant === 'color.text.default'`, `typography.displayLarge === 'typography.body'`, `typography.labelSmall === 'typography.body'` and `shapes.extraLarge === 'radius.control'`.
- `'auto' maps IZZY's names`: the 13 semantic colours of Plan 4 Task 18, `typography.{title,body,label,eyebrow}` and `radius.{control,surface}` give:
  - `colorScheme.surfaceContainerHigh === 'color.surface.raised'`, `colorScheme.background === 'color.surface.page'`, `colorScheme.outline === 'color.border.control'`, `colorScheme.onSurfaceVariant === 'color.text.muted'`;
  - `typography.displayLarge === 'typography.title'`, `typography.bodyMedium === 'typography.body'`;
  - `shapes.extraSmall === 'radius.control'`, `shapes.extraLarge === 'radius.surface'`.
- `prefers the more specific name`: with `typography.body-lg` also present, `bodyLarge === 'typography.body-lg'` and `bodyMedium === 'typography.body'`.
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
- `androidDistDir` is `'tokens-dist/android'` for roles `home` and `both`, and `'.izzy-ds/home/tokens-dist/android'` for `consumer`.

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
- Create: `src/adapters/android/tokens/transforms.ts`, `src/adapters/android/kotlin-names.ts`
- Test: `test/adapters/android/transforms.test.ts`

**Interfaces:**
- Consumes: Plan 0 `platformNames`, `kotlinIdentifier`; Plan 1 `runStyleDictionary`, `Hooks` (`style-dictionary/types`, as Plan 1's harness types it), and Plan 1's `FONT_WEIGHT_ALIASES` (`src/tokens/dtcg.ts`, the DTCG 2025.10 fontWeight table), which `izzy-ds/android/font-weight` imports. This plan doesn't define its own copy.
- Produces:

```ts
// kotlin-names.ts
export const KOTLIN_HARD_KEYWORDS: readonly string[];   // test-side reference list only; the production code relies on Plan 0's kotlinIdentifier   // the 28 identifier-shaped hard keywords of kotlinlang.org's keyword reference:
  // as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while
export function kotlinName(part: string): string;       // = kotlinIdentifier(part): throws EscapeError on a non-identifier, backticks a hard keyword; adds nothing itself
export function kotlinRef(androidName: string): string; // 'DsColor.is' → 'DsColor.`is`': kotlinName on each '.'-separated part
// transforms.ts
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
- the name transform gives `textDefault` for `color.text.default`, `` `is` `` for `color.is` and `space2xl` for `space.2xl` (`// test input`; Plan 0's `platformNames` gives `DsColor.is` and `DsSpace.space2xl`)

Also:
- `expect(ANDROID_TRANSFORMS).toEqual([...])`, the 8 names listed above (Task 4 extends the list and this assertion to 9).
- ``kotlinName('is') === '`is`'``, `kotlinName('textDefault') === 'textDefault'`, `kotlinName('2xl')` throws `EscapeError`; ``kotlinRef('DsColor.is') === 'DsColor.`is`'``; `KOTLIN_HARD_KEYWORDS` (test-side only) has 28 entries, and `kotlinName(k) === '`' + k + '`'` for each.

Why the custom transforms exist (a fact about Style Dictionary 5.7.1, not a test of this code): the built-in `size/compose/remToDp` turns `{16,'px'}` into `'256.00.dp'`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/transforms.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- The name transform is `kotlinName` of the part of `platformNames(...).android` after the first `.`.
- sp applies when the first segment is in `spGroups` (from `outputOptions.android`; default `['font', 'letter-spacing']` since 2026-12-08, because Compose takes letter spacing only as a `TextUnit`).
- Every thrown error is a `TokenValueError` naming the token.
- **2026-12-08 (review K02):** a number Compose holds as a Float is refused only when `Math.fround` gives 0 (a non-zero input) or infinity: `1e-45` is emitted (it is `Float.MIN_VALUE`), `1e-46` is refused, and so is `3.4028235677973366e38`, the first value that rounds to infinity.

- [ ] **Step 4: Run them to verify they pass**

Run: the Step 2 command.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/android/tokens/transforms.ts src/adapters/android/kotlin-names.ts test/adapters/android/transforms.test.ts
git commit -m "feat(android): add unit-correct dp/sp/ms Compose transforms"
```

### Task 3: Theme model, `DsTheme.kt`, the theme bridge and constant objects

**Files:**
- Create: `src/adapters/android/tokens/model.ts`, `src/adapters/android/tokens/sd.ts`, `src/adapters/android/tokens/render-theme.ts`
- Test: `test/adapters/android/theme.test.ts`, helper `test/adapters/android/fixtures.ts`

**Interfaces:**
- Consumes: Tasks 1–2 (`AndroidOutputOptions`, `ANDROID_DIST`, `kotlinName`, `TokenValueError`); Plan 0 `ResolvedSet`, `GeneratedFile`, `platformNames`, `assertNoCollisions`, `NameCollisionError`, `kotlinIdentifier`, `kotlinString`; Plan 1 `runStyleDictionary`, `isUiToken`.
- Produces:

```ts
// model.ts
export type KotlinType = 'Color' | 'Dp' | 'TextUnit' | 'Float' | 'Int' | 'Easing' | 'FontWeight' | 'TextStyle';   // no FontFamily: a fontFamily token has no Kotlin value
export interface ModelToken { name: string; object: string; property: string; type: KotlinType }   // property = kotlinName(...), so a keyword is backticked
export interface AndroidModel {
  packageName: string; defaultBrand: string;
  brands: string[];                    // the generated theme's brands (outputOptions.android.brands), in resolver order
  appearances: string[];               // every resolver appearance
  constants: { object: string; tokens: ModelToken[] }[];   // no colour/typography/fontFamily token and no per-permutation difference
  themed: { object: string; tokens: ModelToken[] }[];      // every other group, including typography; fontFamily tokens are in neither list
  values: { brand: string; appearance: string; literals: ReadonlyMap<string, string> }[];  // theme brands × appearances
  fontFamilies: { family: string; property: string; weights: number[] }[];   // buildAndroidModel returns []; Task 4's generate fills it
                                                                              // with { ...model, fontFamilies: fontFamiliesFor(set, model.brands) }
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
  - a group file `filter`, and `buildPath` `tokens-dist/android/kotlin/<package path>/` (`ANDROID_DIST`; `generate` runs only in a home).

**`renderThemeKt` emits, in this order:**
1. `@Immutable` value classes per themed group, and a root `DsValues`.
2. `internal val LocalDsValues = staticCompositionLocalOf<DsValues> { error(...) }`.
3. One `internal val DsValues<Brand><Appearance>` per theme brand × appearance.
4. Accessor objects with `@Composable @ReadOnlyComposable get()`.

The typography group is the one exception to items 1–4: `renderThemeKt` skips the `themed` group whose object is `DsTypography`. Its `TextStyle`s need the app's `DsFonts`, so Task 4's `DsMaterialTheme.kt` emits its values class, accessors and per-permutation builders, and `DsValues` has no typography field.
5. `enum class DsBrand(val id: String)` and `enum class DsAppearance(val id: String)`, each with `companion object { fun fromId(id: String): <Enum> }`, which throws `IllegalArgumentException` naming the id.
   > **2026-12-08 (review K05):** `fromId` throws through `requireNotNull(…) { … }`, so it names no class an entry could shadow. An id whose entry would be `Companion` (the enum's own companion object) is refused, asking for a rename; the other enum members (`entries`, `values`, `valueOf`, `name`, `ordinal`) start lowercase, which an UpperCamel entry never does.
6. `class DsRenderOverride(val brand: DsBrand?, val appearance: DsAppearance?)` and `val LocalDsRenderOverride = staticCompositionLocalOf<DsRenderOverride?> { null }`.
7. `fun dsSystemAppearance(): DsAppearance`, which returns:
   - the `dark`-mode appearance named `dark` when the system is dark, and the one named `light` otherwise, when both exist;
   - the default permutation's appearance otherwise.

   High-contrast appearances are never chosen automatically. They are selected through `DsTheme(appearance = …)` or the bridge.

   > **2026-12-08 (review K07): system appearance selection follows `appearanceMode`.** `systemAppearances(appearances, defaultAppearance, appearanceMode)` (model.ts) picks, for each system mode, the default appearance when its mode is that mode, else the canonical id (`light` or `dark`) whose configured mode is that mode, else none. `dsSystemAppearance()` follows the system only when both modes have a pick; otherwise it returns the default appearance. No other appearance (high contrast, a second dark one) is picked automatically. The render matrix's `night` flag uses the same modes, so in system dark the theme picks an appearance the matrix renders at night (tested on a set whose ids and modes are swapped).

> **2026-12-08 (review K03-K06, K08, K13): names the generator declares.** `src/adapters/android/tokens/names.ts` holds every generated name: the pair suffix `pairSuffix(brand, appearance)` = UpperCamel(brand) + UpperCamel(appearance), used by every per-permutation declaration and reference (`DsValues<S>`, `DsColorScheme<S>`, `<group><S>` builders). Two pairs with one suffix (`acme` + `dark-high-contrast`, `acme-dark` + `high-contrast`) are refused before any Kotlin, naming both pairs; refusing keeps every ordinary set's names unchanged. `declaredNames(model)` lists every top-level name of the token package (the fixed names, the per-pair names, each group's object, values class, local, dispatch and builders); `buildAndroidModel` checks it once and a clash names the token and asks to rename its group. `DsTheme`'s locals end in `_` (`values_`, `typography_`), which no token group (`^[a-z][a-z0-9-]*$`) can produce, and `content` is passed on unchanged. `buildAndroidModel` also refuses a token whose type or tier differs between permutations (naming both), and a name that gives no Kotlin property (e.g. `space.-`) with the token's path and how to rename it.

**`renderThemeBridgeKt`** emits `object IzzyDsThemeBridge { @Composable fun Provide(brand: String, appearance: String, content: @Composable () -> Unit) }`. It provides `LocalDsRenderOverride` from `fromId` lookups. It is the only generated symbol the kit references, which is why it lives in the fixed package `agency.izzy.ds.generated`.

- [ ] **Step 1: Write the failing tests**

The fixture uses IZZY's real dark values from izzy.agency `tokens.css` (`#dddacf`, `#0a0b10`, `#101219`, `#f5c542`). Values for brand `beta`, and for the `light` and `high-contrast` appearances, are labelled `// test input`.
- Tokens: `color.text.default`, `color.surface.default`, `color.is` (`// test input`: a keyword name), `space.inline.md` `{16,'px'}`, `space.2xl` `{24,'px'}` and `radius.2xl` `{16,'px'}` (`// test input`: digit-leading parts), `radius.control` `{4,'px'}`, a primitive `color.amber.400` (`// test input`).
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
- `an appearance with no appearanceMode throws`: a resolver appearance `sepia` (`// test input`) with the default `appearanceMode` throws, naming `sepia` and `outputOptions.android.appearanceMode`.
- `digit-leading names take the group prefix`: the model has `DsSpace` property `space2xl` and `DsRadius` property `radius2xl`, and `constantObjectFiles` gives `DsSpace.kt` with `val space2xl = 24.dp` and `DsRadius.kt` with `val radius2xl = 16.dp`. These are Plan 0's `platformNames` results `DsSpace.space2xl` and `DsRadius.radius2xl`.
- `colliding names are a NameCollisionError`: adding `color.text-default` (`// test input`) next to `color.text.default` makes `permutationLiterals` reject, before any Style Dictionary run, and `buildAndroidModel` throw, each with `NameCollisionError` whose `names`, sorted, deep-equal `['color.text-default', 'color.text.default']`. Task 4's `generate` propagates it and returns no file.
- `dark-only set`:
  - contains `enum class DsAppearance(val id: String) { Dark("dark") }`
  - contains `fun dsSystemAppearance(): DsAppearance = DsAppearance.Dark`
  - does not contain `isSystemInDarkTheme`
- `renderThemeBridgeKt`:
  - contains `package agency.izzy.ds.generated`
  - contains `LocalDsRenderOverride provides DsRenderOverride(DsBrand.fromId(brand), DsAppearance.fromId(appearance))`
- `unsupported type`: a UI `shadow` token throws `TokenValueError` matching `/shadow\.card.*shadow/`.
- `constantObjectFiles` returns `tokens-dist/android/kotlin/agency/izzy/ds/tokens/DsSpace.kt`, which:
  - contains `object DsSpace {`, `val inlineMd = 16.dp` and `// Do not edit directly, this file was auto-generated.`
  - does not contain `Generated on`

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/theme.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- `permutationLiterals` and `buildAndroidModel` each first call Plan 0's `assertNoCollisions` over the UI tokens, so a collision is Plan 0's `NameCollisionError` (`new NameCollisionError(names, platform, message?)`) before Style Dictionary runs, never a silently overwritten property.
- Group objects and property names come only from `platformNames(...).android`, split on the first `.`. Each part goes through `kotlinName` where it is declared or referenced, so `color.is` is declared as `` val `is` `` and read as `` color.`is` ``.
- Enum entries and instance names go through `kotlinName` on the UpperCamel form.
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
- Modify: `src/adapters/android/tokens/transforms.ts` (add `izzy-ds/android/typography`, making `ANDROID_TRANSFORMS` 9 entries), `test/adapters/android/transforms.test.ts` (the `ANDROID_TRANSFORMS` assertion), `test/adapters/android/fixtures.ts` (add `fixtureRoles()`)
- Test: `test/adapters/android/material.test.ts`, `test/adapters/android/matrix.test.ts`, `test/adapters/android/output.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3 (`resolveM3Mapping`, `M3Mapping`, `androidOutputOptionsFrom`, `androidDistDir`); Plan 0 `RenderConfig`, `Tier`, `PlatformTokenOutput`, `readTextSafe`.
- Produces:

```ts
// typography.ts
export const GENERIC_FAMILIES: Readonly<Record<string, string>>;   // 'sans-serif'/'serif'/'monospace'/'system-ui' → 'FontFamily.SansSerif'/'Serif'/'Monospace'/'Default'
export function fontFamilyProperty(family: string): string;        // 'Space Grotesk' → 'spaceGrotesk' (lowerCamel, through kotlinName)
export function fontFamiliesFor(set: ResolvedSet, brands: string[]): AndroidModel['fontFamilies'];
  // distinct custom first families of the theme brands' typography tokens AND standalone fontFamily UI tokens, sorted by family;
  // weights = the union of the fontWeights its typography tokens use ([] for a family only a standalone token names);
  // two families with one property → TokenValueError naming both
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
  note?: string;                                              // 2026-12-08: what the rendering leaves out of the locale
  tiers: Tier[]; screenshotEngine: 'jvm' | 'emulator';
}
export interface RenderMatrix { version: 1; defaultBrand: string; brands: string[]; appearances: string[]; configs: MatrixConfig[] }
export const PSEUDO_LOCALE_ENGINE: 'jvm' | 'emulator';       // 'jvm' unless Task 19 decides otherwise
export const RTL_LANGUAGES: readonly string[];               // 2026-12-08: the 285 codes whose ICU likely script is in RTL_SCRIPTS ('ar', 'ckb', 'dv', 'fa', 'he', 'iw', 'ji', 'ks', 'ps', 'sd', 'syr', 'ug', 'ur', 'yi', …; not 'ku', which is Latin)
export const RTL_LANGUAGES_ICU: string;                      // 2026-12-08 (M06): process.versions.icu of the generator; the sweep against ICU runs on that version only
export const RTL_SCRIPTS: readonly string[];                 // 2026-12-08: ICU's right-to-left scripts ('Arab', 'Hebr', 'Thaa', …)
export function canonicalLocale(bcp47: string): string;      // 2026-12-08: 'EN-xa' → 'en-XA'
export function directionOf(locale: string): 'ltr' | 'rtl';  // 2026-12-08: the script subtag when present, else RTL_LANGUAGES
export function androidQualifier(bcp47: string): string;     // 'fr' → 'fr', 'fr-CA' → 'fr-rCA', 'ar-XB' → 'ar-rXB', 'zh-Hant-TW' → 'b+zh+Hant+TW', 'es-419' → 'b+es+419'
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

  > **2026-12-15 (issue #105, M03):** when the brand or appearance Studio shows (the default brand; DsTheme's `dsSystemAppearance()` for the preview's `uiMode`) is not the group's, the group says what Studio shows: `group = "izzy/high-contrast (Studio: izzy/light)"`, `group = "beta/dark (Studio: izzy/dark)"`. A one-brand set without high contrast keeps its file byte for byte. `name` is unchanged; nothing reads the group.

- [ ] **Step 1: Write the failing tests**

`material.test.ts`. Typography tokens:
- `typography.body.md` `{ fontFamily: 'Space Grotesk', fontSize: {16,'px'}, fontWeight: 400, lineHeight: 1.5, letterSpacing: {0,'px'} }`
- `typography.code.sm` `{ fontFamily: ['JetBrains Mono','monospace'], fontSize: {0.875,'rem'}, fontWeight: 'medium', lineHeight: 1.4, letterSpacing: {0,'px'} }`

Output options are the defaults. `renderMaterialKt` gets an explicit `M3Mapping` from the helper `fixtureRoles()` (added to `test/adapters/android/fixtures.ts`): every colour role → `color.text.default`, every type role → `typography.body.md`, every shape → `radius.control`.

Tests:
- `textStyleLiteral` → `TextStyle(fontFamily = fonts.spaceGrotesk, fontSize = 16.sp, fontWeight = FontWeight(400), lineHeight = 1.5.em, letterSpacing = 0.sp)`.
- `renderMaterialKt` contains:
  - `data class DsFonts(val jetBrainsMono: FontFamily, val spaceGrotesk: FontFamily)`
  - `val LocalDsFonts = staticCompositionLocalOf<DsFonts> { error(`, with a message that names `DsFonts`, `LocalDsFonts` and `DsTheme(fonts = …)`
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
  > **2026-12-08 (review K10-K12): qualifier, direction and locale rules.** The legacy form (`fr`, `fr-rCA`) only for a two-letter language with an optional two-letter region (developer.android.com, "Providing resources"); everything else is `b+`: `es-419` → `b+es+419`, `fil-PH` → `b+fil+PH`, `az-Arab` → `b+az+Arab`. Direction comes from the script subtag when the locale names one (`az-Arab` rtl, `uz-Latn` ltr; `RTL_SCRIPTS`, checked against ICU), else from `RTL_LANGUAGES`. That list is generated from ICU (the source of Android's layout direction): every two- and three-letter code whose `Intl.Locale(code).maximize().script` is in `RTL_SCRIPTS`, kept static in the source with the Node/ICU/CLDR versions it came from, and a test sweeps the same codes against the running ICU; so `ku` (Latin) is ltr and `ckb`, `syr`, `ks` are rtl. Locale ids are canonicalised (`canonicalLocale`) and compared without regard to case; a pseudo-locale named among `locales` is not rendered as a real locale (the base rows hold it). Negative line height and a font size of 0 or less are `TokenValueError`s (Compose's `ParagraphStyle` and Android's `Paint.setTextSize`); a negative letter spacing passes. A Material shape role on a negative radius is refused, naming the role, token and permutation (K01, K09).

  > **2026-12-08 (second review, M04): subtag positions.** A script or a region is one only right after the language; the subtags of an extension or private use stay lower case (`ar-EG-u-nu-latn` is rtl). `Intl.Locale` is not used to read them: it replaces subtags from CLDR's alias data (`sh` → `sr-Latn`).
  >
  > **The qualifier takes no extension.** aapt2 reads a language, script, region and one variant, at most four `b+` subtags (AOSP `libs/androidfw/Locale.cpp`, `LocaleValue::InitFromBcp47TagImpl`). So `ar-EG-u-nu-latn` gives `b+ar+EG`: the key and direction come from the whole tag, and the row's `note` (also a comment in `DsMatrix.kt`) says that the extension is not rendered.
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
- Every `ar-XB` and `en-XA` config has `screenshotEngine === PSEUDO_LOCALE_ENGINE`, and every other config `'jvm'`.
- `renderMatrixKt` contains `annotation class DsMatrix` and `@Preview(name = "izzy.dark.ltr.largest.en", group = "izzy/dark", locale = "en", fontScale = 2f, uiMode = Configuration.UI_MODE_NIGHT_YES or Configuration.UI_MODE_TYPE_NORMAL)`. The pseudo-locale assertion follows `PSEUDO_LOCALE_ENGINE`, so Task 19's decision needs no test edit:
  - `'jvm'`: it also contains `@Preview(name = "izzy.dark.rtl.largest.ar-XB", group = "izzy/dark", locale = "ar-rXB", fontScale = 2f, uiMode = Configuration.UI_MODE_NIGHT_YES or Configuration.UI_MODE_TYPE_NORMAL)`;
  - `'emulator'`: it contains no `locale = "ar-rXB"` and no `locale = "en-rXA"`.

`output.test.ts`. The set is Task 3's fixture plus the two typography tokens above. The config has `outputOptions.android` = `fixtureRoles()` as explicit maps, and no `platforms.android` block, as in a tokens-only home.
- `generate(set, config)` returns exactly:
  - `tokens-dist/android/kotlin/agency/izzy/ds/tokens/{DsRadius,DsSpace,DsTheme,DsMaterialTheme,DsMatrix}.kt`
  - `tokens-dist/android/kotlin/agency/izzy/ds/generated/IzzyDsThemeBridge.kt`
  - `tokens-dist/android/izzy-ds-render-matrix.json`
  - `tokens-dist/android/izzy-ds-material-roles.json`, which parses to the resolved `M3Mapping`
- Running `generate` twice is byte-identical.
- No path is `tokens-dist/registry.json`, and no returned file contains `R.font.` or an `import` of an `R` class.
- With `outputOptions.android` = `{}` (all `'auto'`), `generate` on the same set rejects with one `M3MappingError` that lists `colorScheme.primary` among its roles. No file is returned, so nothing falls back to Material's baseline colours.
- `loadMaterialRoles` and `loadRenderMatrix` read from `tokens-dist/android/` for role `both`, and from `.izzy-ds/home/tokens-dist/android/` for a consumer. Both return `null` when the file is absent.
- `a standalone fontFamily token has no Kotlin value` (Global Constraints): add UI tokens `font.family.display` `'Space Grotesk'`, `font.family.accent` `['Inter', 'sans-serif']` and `font.family.mono` `['monospace']` (`// test input`), none used by a typography token. Then:
  - `DsMaterialTheme.kt` declares `data class DsFonts(val inter: FontFamily, val jetBrainsMono: FontFamily, val spaceGrotesk: FontFamily)`, and `DsFontWeights` has no `inter` entry;
  - no returned file contains `familyDisplay`, `familyAccent` or `familyMono`, and none declares `object DsFont`.
- `a name collision fails generate`: Task 3's colliding pair rejects with `NameCollisionError` and no file is returned.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/material.test.ts test/adapters/android/matrix.test.ts test/adapters/android/output.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- **Font families:** one `DsFonts` property per distinct custom family (the first entry of a typography token's `fontFamily`, or of a standalone `fontFamily` UI token's value, when that isn't generic). `DsFontWeights.<property>` lists the union of that family's `fontWeight` values across typography tokens, sorted; a family no typography token uses has no `DsFontWeights` entry, and the app builds it however it likes. A standalone `fontFamily` token emits nothing else.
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
  3. `permutationLiterals` → `buildAndroidModel` → `{ ...model, fontFamilies: fontFamiliesFor(set, model.brands) }`.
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
- Consumes: nothing from earlier tasks. `toolPathToRepo` is not built on Plan 0's `toRepoPath(root, abs)`, which takes neither `file://` URIs, Windows backslashes nor a realpath prefix that differs from `root`; it returns the same repo-relative POSIX form.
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
  - `IzzyDs.DsUnparsableSource` has no finding rule: `parseDetektSarif` returns those results in `findings` like any other, `findingRuleId` throws for them, and Task 8 partitions them out (they route a file to v2) before mapping the rest.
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
- `detekt-v1-unparsable.sarif` (one `detekt.IzzyDs.DsUnparsableSource` result for `app/src/Modern.kt`): `findings[0].ruleId === 'IzzyDs.DsUnparsableSource'`, and `findingRuleId(findings[0])` throws.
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
// kotlin-text.ts
export function splitKotlin(src: string): { code: string; comments: { text: string; line: number }[] };  // comment and string-literal text blanked (newlines kept); ${…} code kept
export function kotlinSymbolKey(symbol: string): string;   // removes every backtick: 'DsColor.`is`' → 'DsColor.is'; the one normalisation for every
                                                            // comparison of user-code symbols with registry names (Tasks 6, 8; Task 13 does the same in Kotlin)
// suppressions.ts
export const COMPOSE_RULES_IDS: readonly string[];   // the 43 RuleName values of compose-rules 0.6.8's ComposeRuleSetProvider, which include all 32
                                                      // issue ids of 0.4.28 (both read from the detekt-<v>-sources.jar, 2026-10-27)
export const COMPOSE_LINTS_IDS: readonly string[];   // the 24 issue ids of compose-lint-checks 1.6.1's ComposeLintsIssueRegistry
export interface SuppressionIds { kotlin: string[]; lint: string[] }
export function suppressionIds(options: AndroidOptions): SuppressionIds;
export function findKotlinSuppressions(file: string, src: string, ids: SuppressionIds): Finding[];
export function findXmlSuppressions(file: string, src: string, ids: SuppressionIds): Finding[];
export function androidAliases(roles: M3Mapping): Record<string, string>;   // 'MaterialTheme.colorScheme.primary' → roles.colorScheme.primary; likewise typography/shapes
                                                                            // roles come from the generated izzy-ds-material-roles.json (Task 4 loadMaterialRoles)
export function tokenUsageInSource(src: string, index: Map<string, RegistryToken>, aliases: Record<string, string>): string[];   // sorted, unique token names;
  // looks up kotlinSymbolKey(<symbol in src>) in the index's android names (Plan 0 registry names carry no backticks)
```

**Pack ids, verbatim:**
- `COMPOSE_RULES_IDS`: `ComposableAnnotationNaming`, `ComposableNaming`, `ComposableNestingDepth`, `ComposableParamOrder`, `CompositionLocalAllowlist`, `CompositionLocalNaming`, `ConditionHoist`, `ContentEmitterReturningValues`, `ContentSlotReused`, `ContentTrailingLambda`, `DefaultsVisibility`, `InvalidReadOnlyComposable`, `LambdaParameterEventTrailing`, `LambdaParameterInRestartableEffect`, `Material2`, `MissingNonRestartableComposable`, `MissingReadOnlyComposable`, `ModifierClickableOrder`, `ModifierComposed`, `ModifierMissing`, `ModifierNaming`, `ModifierNotUsedAtRoot`, `ModifierReused`, `ModifierShouldBeForwardedToEveryBranch`, `ModifierWithoutDefault`, `MultipleEmitters`, `MutableParams`, `MutableStateAutoboxing`, `MutableStateParam`, `ParameterNaming`, `PreviewAnnotationNaming`, `PreviewNaming`, `PreviewPublic`, `RememberContentMissing`, `RememberMissing`, `StaleRememberUpdatedStateInRemember`, `StateParam`, `UnnecessaryComposable`, `UnnecessaryLaunchedEffect`, `UnstableCollections`, `VarsWithoutStateBacking`, `ViewModelForwarding`, `ViewModelInjection`.
- `COMPOSE_LINTS_IDS`: `ComposeCompositionLocalGetter`, `ComposeCompositionLocalUsage`, `ComposeContentEmitterReturningValues`, `ComposeItemKeyHashCode`, `ComposeM2Api`, `ComposeModifierComposed`, `ComposeModifierMissing`, `ComposeModifierReused`, `ComposeModifierWithoutDefault`, `ComposeMultipleContentEmitters`, `ComposeMutableParameters`, `ComposeNamingLowercase`, `ComposeNamingUppercase`, `ComposeNonRestartableComposable`, `ComposeParameterOrder`, `ComposePreviewNaming`, `ComposePreviewPublic`, `ComposeReadOnlyComposable`, `ComposeRedundantComposable`, `ComposeUnstableCollections`, `ComposeUnstableReceiver`, `ComposeViewModelForwarding`, `ComposeViewModelInjection`, `SlotReused`.

**What counts as a suppression:**
- Kotlin markers: `@Suppress`, `@file:Suppress`, `@SuppressWarnings`, `@SuppressLint`, `//noinspection`.
- XML markers: `tools:ignore`, `<!--suppress … -->`.
- The marker must name an id in `ids`, after normalising `RuleSet:Rule`, `detekt:` and `detekt.`:
  - `ids.kotlin` = `['IzzyDs','DsTokenUse','DsRawValue','DsHardcodedText','DsUnparsableSource','all']`, plus, when `composeRules` is on, `Compose` and every `COMPOSE_RULES_IDS` entry. `Compose:<Id>` and `compose-rules:<Id>` normalise to `<Id>`, and `Compose` alone names the whole pack;
  - `ids.lint` = `['HardcodedText','AndroidLintHardcodedText','all']`, plus every `COMPOSE_LINTS_IDS` entry when `composeLints` is on.
  > **2026-12-15 (review codex-1 of PR #123): the spellings the engines accept.** Both detekt engines (1.23.8 `internal/Suppressions.kt`, 2.0.0-alpha.6 `suppressors/Suppressions.kt`) accept, for a kit rule `R`: `R`, `ALL`, `all`, `All` (exactly those three cases), `IzzyDs`, `IzzyDs.R`, `IzzyDs:R`, each after removing every `detekt.`/`detekt:` in any case anywhere in the argument, and after removing quotes (so `"""R"""` counts). `ids.kotlin` therefore also holds `ALL` and `All`, and the scanner strips `detekt[.:]` case-insensitively anywhere before matching. They differ at element level: 1.23.8 stops before the file's own annotations and reads only the first `@Suppress` entry of an element, while 2.0.0-alpha.6 reads every entry and the file too. `kitFileSuppressions(src)` returns the kit ids that `@file:` markers name, which the stage uses for a file missing from the engine's list. Each spelling is proven at file and element level on both real engines in `detekt.real.test.ts`.
- The reason (Global Constraints) is `// izzy-ds: <reason>` in Kotlin, or `<!-- izzy-ds: <reason> -->` in XML, on a line of its own directly above the marker.
  > **2026-12-21 (registration; review of PR #92, A16):** the same line no longer gives a reason. A trailing `// izzy-ds:` on the marker's line would give it to every marker on that line, so the code accepts only a comment line alone directly above: in Kotlin a line that starts with `// izzy-ds:`, in XML a single-line comment node above the element's start tag. A closing-line comment of a multiline annotation gives none.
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
- With `composeRules: true`, `@Suppress("ModifierMissing")`, `@Suppress("Compose:ModifierMissing")` and `@Suppress("Compose")` each yield one finding; with it off, none. With `composeLints: true`, `@SuppressLint("ComposeM2Api")` yields one.
- `COMPOSE_RULES_IDS` has 43 entries and `COMPOSE_LINTS_IDS` 24, both equal to the lists above.
- A marker inside a string literal yields none.
- `// izzy-ds: approved by S. Bozhko: legacy export` above a marker → `reason === 'approved by S. Bozhko: legacy export'`. Without it → `undefined`.
- XML:
  - `tools:ignore="HardcodedText"` with `<!-- izzy-ds: decorative label -->` on the line above → reason `'decorative label'`;
  - `<!--suppress HardcodedText -->` → one finding;
  - `tools:ignore="MissingTranslation"` → none.
- Usage, with the index built by Plan 0's `indexRegistry` from a registry whose `color.is` token has `names.android === 'DsColor.is'` (Plan 0's `platformNames` output, no backticks): ``Modifier.padding(DsSpace.inlineMd).background(DsColor.`is`)`` plus `MaterialTheme.colorScheme.primary` (→ `color.action.primary`), with `DsColor.textMuted` only in a comment and in a string → `['color.action.primary','color.is','space.inline.md']`.
- ``kotlinSymbolKey('DsColor.`is`') === 'DsColor.is'`` and `kotlinSymbolKey('DsSpace.inlineMd') === 'DsSpace.inlineMd'`.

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
- Modify: `src/cli/program.ts` (one `register` line), `compat.json` (add `java: "21"`, `detekt-2: "2.0.0-alpha.6"`, `compose-rules-2: "0.6.8"`, `gradle: "9.7.1"`)
- Modify: `test/repo/hygiene.test.ts` (Plan 0 Task 2): one `WRITE_ALLOWLIST` line, `'src/adapters/android/tools.ts', // creates the per-user tools cache dir of izzy-ds tools fetch android (outside the repo); the JARs are written with writeFileSafe(cacheDir, …)`
- Test: `test/adapters/android/tools.test.ts`, `test/adapters/android/java.test.ts`, `test/adapters/android/versions.test.ts`, `test/cli/tools.test.ts`

**Interfaces:**
- Consumes: Task 1 `AndroidOptions`, `androidOptionsFrom`; Plan 0 `writeFileSafe`, `sha256`, `loadConfig`, `loadCompat`, `verifiedNativePath`, `NativeIntegrityError`; Plan 0 Task 2's `WRITE_ALLOWLIST`.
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
export function androidToolVersions(root: string, deps?: { env?: NodeJS.ProcessEnv; run?: Runner }): Promise<Record<string, string | null>>;
  // defaults: process.env, runProcess; the adapter's toolVersions(root) calls it with the defaults
```

**`izzy-ds tools fetch <platform> [--root <dir>] [--all]`** (Plan 6 owns `src/cli/commands/tools.ts`; `<platform>` accepts only `android` for now):
1. Load the config at `--root` (default: the current directory) if one exists, and pick the tools with `toolsFor(options, all)`.
2. For each tool:
   - If the cached file verifies (size, then SHA-256), report `cached`.
   - Otherwise download the pinned `https://` URL only.
     - Refuse a final URL that is not `https`.
     - Hold the bytes in memory and check size and SHA-256.
     - On a match, create `cacheDir` (`mkdir` with `recursive: true`, mode `0o700`; this is the `WRITE_ALLOWLIST` entry) and write atomically with `writeFileSafe(cacheDir, file, bytes)`.
     - On a mismatch, throw `ToolDigestError`: write nothing and leave any existing file untouched.
3. Print one line per tool: `<id> <engine> <version> <status> <path> <sha256>`.
4. Exit codes:
   - `0` when every tool verifies;
   - `2` on any `ToolDigestError` or network error, with the message naming the URL and both digests.

`check` and the edit-tier hook never call this command. A missing or mismatched tool during `check` is an `error` unit telling the user to run `izzy-ds tools fetch android`.

**`resolveJava`** looks in this order: `options.javaHome`, `IZZY_DS_JAVA_HOME`, `JAVA_HOME`, then `PATH`. It parses the major version from the `-version` stderr (`1.8.0_392` → 8). If the major differs from `compat.tools.java`, it returns a `problem` naming the pinned major and detekt#9772.

**`androidToolVersions`** returns a key for every pinned tool the adapter drives, each also a `compat.json` key (Plan 2 makes an unpinned key an `error`):
- `java` (major, as a string, from `resolveJava` with `deps.run`) or `null`;
- `detekt` (`'1.23.8'` when the v1 JAR verifies) and `detekt-2` (`'2.0.0-alpha.6'`), each or `null`;
- `gradle`, from `distributionUrl` (`…/gradle-<v>-bin.zip` or `-all.zip`) in `<gradleRoot>/gradle/wrapper/gradle-wrapper.properties` (`gradleRoot` from `androidOptionsFrom(await loadConfig(root))`), or `null` when the file is absent;
- `roborazzi`, `robolectric`, `accessibility-test-framework`, `composable-preview-scanner`, `kotlin` and `android-gradle-plugin-api`, from `.izzy-ds/android/gradle/libs.versions.toml`, each or `null`;
- `compose-rules`, `compose-rules-2` and `compose-lint-checks`, only when enabled.

> **2026-12-15 (Task 11, real run; ruling):** `gradle` is gone from `androidToolVersions` and from `compat.json`. It was the project's own wrapper version, compared exactly, so right after `init` every check of an app not on exactly 9.7.1 (or without a wrapper) stopped at `android:compat:gradle`, the edit tier too, which starts no Gradle. The install accepts every Android Gradle plugin from 9.2.0 and never touches the wrapper; a Gradle that can't build the kit fails the Lint and rendered units through Gradle itself. Every key left describes the kit's own tools or copied files (the fetched JARs, `.izzy-ds/android/gradle/libs.versions.toml`) or the JDK the detekt launch runs on, never a version the project chose. Nothing else read `compat.json`'s `gradle`. The rendered result cache digests the tool versions, but Android's closures are unresolved (`dependencies` is `null`), so its rendered units are never cached: when Android gains closures, its digest must take the wrapper's `gradle-wrapper.properties` as an input, so that a Gradle change still invalidates cached results.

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
- `androidToolVersions(root, { env: { IZZY_DS_CACHE_DIR: <empty temp dir> }, run: <stub runner where java is missing> })`, on a fixture with a kit catalog and a Gradle 9.7.1 wrapper properties file under `gradleRoot`, deep-equals `{ java: null, detekt: null, 'detekt-2': null, gradle: '9.7.1', roborazzi: '1.77.0', robolectric: '4.17', 'accessibility-test-framework': '4.1.1', 'composable-preview-scanner': '0.9.3', kotlin: '2.4.21', 'android-gradle-plugin-api': '9.4.1' }`. Without the wrapper file, `gradle` is `null`.
  > **2026-12-15 (Task 11):** no `gradle` key any more (see the note above): the test deep-equals the object without it, and a 9.5.0 wrapper, a 9.7.1 one or none give no `gradle` key.
- `test/cli/tools.test.ts`: `izzy-ds tools fetch ios` exits 2 naming the supported platforms; `tools fetch android` with an injected fake fetch prints 2 lines (no optional packs).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/adapters/android/tools.test.ts test/adapters/android/java.test.ts test/adapters/android/versions.test.ts test/cli/tools.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement as specified**

- [ ] **Step 4: Run them to verify they pass**

Run: the Step 2 command, plus `npx vitest run test/repo/hygiene.test.ts`
Expected: PASS. Without the `WRITE_ALLOWLIST` line the hygiene test fails on `src/adapters/android/tools.ts`.

- [ ] **Step 5: Commit**

```bash
git add native/android/external-tools.json src/adapters/android/exec.ts src/adapters/android/tools.ts src/adapters/android/java.ts src/adapters/android/versions.ts src/cli/commands/tools.ts src/cli/program.ts compat.json test/adapters/android test/cli/tools.test.ts test/repo/hygiene.test.ts
git commit -m "feat(android): pin detekt engines and add 'izzy-ds tools fetch android'"
```

### Task 8: Source stage with engine routing

**Files:**
- Create: `src/adapters/android/detekt-config.ts`, `src/adapters/android/source.ts`
- Test: `test/adapters/android/source.test.ts`, fixtures `test/fixtures/android/source-repo/`

**Interfaces:**
- Consumes: Tasks 1, 4 (`loadMaterialRoles`, `androidQualifier`), 5, 6 and 7; Plan 0 `AdapterContext`, `CheckUnitResult`, `Registry`, `yamlScalar`, `NativeIntegrityError`. The unslop plan's Task 2 (`docs/plans/2026-11-01-unslop.md`): `copyTells`, `COPY_RULE` and `copyTellMessage` from `src/check/copy-tells.ts`.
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
- v2 joins them with `path.delimiter`, and adds `'--fail-on-severity', 'never'`. Every v2 flag was checked against the alpha.6 CLI sources (Corrections).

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
5. `DsUnparsableSource` findings are partitioned out of the parsed SARIF before `findingRuleId` maps the rest (Task 5). Files v1 reports as `DsUnparsableSource` are re-run through v2 the same way, with `detekt-v2.yml` and the v2 JARs.
   - v2 findings replace v1's for those files.
   - A file v2 also reports as `DsUnparsableSource` → `not-run`, detail `neither detekt 1.23.8 (Kotlin 2.0.21) nor 2.0.0-alpha.6 (Kotlin 2.4.10) could parse this file`.
6. Units are `android:source:detekt:<file>`, with `detail` `engine: detekt 1.23.8` or `engine: detekt 2.0.0-alpha.6`:
   - findings, including suppressions → `fail`;
   - otherwise `pass`.
7. Lint runs only when `tier !== 'edit'`, and only if XML files are in scope or `composeLints` is on.
   - Command: `<gradleRoot>/gradlew <module>:lint<Variant> -Pizzyds.lint=true -Pizzyds.lintChecks=<csv> -Pandroid.experimental.lint.defaultBaselineConvention=false --console=plain`, where `<csv>` is `HardcodedText`, plus every `COMPOSE_LINTS_IDS` entry when `composeLints` is on. The kit's `lint.checkOnly` reads it (Task 17), so the id list lives only in Task 6.
     > **2026-12-08 (Task 8, as built):** the stage passes four Lint properties: `izzyds.lint=true`, `izzyds.lintChecks=<csv>`, `izzyds.lintOut=<absolute path of this run's lint-results.xml>` (the only report the stage reads) and, only with `composeLints` on, `izzyds.composeLints=true`. The launch is `gradleLaunch` (`src/adapters/android/gradle.ts`): `--no-daemon --console=plain` come first, and Windows is refused before anything is spawned.
     > **2026-12-08 (second review of PR #108, T03-T06):** the stage makes the run folder before Gradle starts. After a successful run it reads the plugin's record `<lintOut>.run.json` (`lint-results.xml.run.json`), then the report, each only as a regular file inside that folder. The record is `{"version":1,"module":"<Gradle path>","variant":"<variant>","checks":["<id>",…],"composeLints":true|false}`, with no other field. The invocation can pass only when module, variant, the set of checks and `composeLints` equal what was asked. No record, or one that differs, is the invocation's `error` and nothing is taken from the report (no record: the kit in `.izzy-ds/android` is older than the CLI; run `update`). A report that is not `<issues format="6" by="lint …">` holding only `<issue>` elements is refused. A `LintError` or a baseline makes the invocation `error` and keeps the report's findings and unplaced paths.
   - Parse `<module dir>/build/reports/lint-results-<variant>.xml` into units `android:source:lint:<file>`.
   - `baselineApplied`, a non-zero exit or a missing report → `error` unit `android:source:lint`.
8. Any `outsideRoot` path → `error` unit `android:source:paths`.
9. Copy tells. `android/copy-emoji` and `android/copy-exclamation` run at every tier, because they read files and run no tool. One unit per file, `android:source:copy:<file>`: `fail` with its findings, otherwise `pass`.
   - **Which files.** A full run reads every committed file that matches `platforms.android.translations` (`…/src/main/res/values*/strings*.xml`), whatever the `source` globs are. A scoped run reads the files in `scope.files` that match `translations`.
   - **Locale.** The folder's language and region qualifiers decide it (`values-fr`, `values-fr-rCA`, `values-b+zh+Hant+TW`). Other qualifiers, such as `night` or `sw600dp`, are ignored.
     - The locale is the configured one (`sourceLocale` or one of `locales`) whose `androidQualifier` matches.
     - With no language qualifier (`values`, `values-night`), it is `sourceLocale`.
     - A language qualifier that no configured locale matches is used as written, for example `(de)`, and the file is still checked.
   - **Skipped.** Strings with `translatable="false"`, and any folder whose language and region qualifiers are `en-rXA` or `ar-rXB`. Those pseudo-locales come from the build (debug `isPseudoLocalesEnabled`), never from the team's copy.
   - **Read.** `<string>`, and the `<item>`s of `<plurals>` and `<string-array>`.
     - A string's text is its whole text content, including the text inside nested elements such as `<xliff:g>` or `<b>`.
     - Android's escapes (`\'`, `\"`, `\n`, `\t`, `\uXXXX`, `\@`, `\?`) are decoded before `copyTells`.
     - `line` is the element's start line.
   - **Malformed XML** gives one `error` unit for the file.
   - **Findings.** Each string goes through `copyTells`. The findings use the unslop plan's Task 2 finding shape: `symbol` is the resource `name`, `snippet` is the decoded string, and the message is ``copyTellMessage(tells, `"<name>" (<locale>)`)``, one finding per string and kind.
   - **The checklist** (unslop PR #16 row 11). Update `skills/izzy-ds/unslop.md` so its copy lines cite `android/copy-emoji` and `android/copy-exclamation` beside the web ids, and its "These checks read web code only" sentence says that on Android the copy rules read the string resources, while the other signs are still reviewed by hand. Extend `test/repo/unslop-checklist.test.ts` so its kit citations match `android/` ids too, each one existing in `src/`.

**`renderDetektYaml(engine)`:**
- `IzzyDs.DsTokenUse.registrySymbols`: `kotlinSymbolKey(names.android)` of every registry token whose type isn't `fontFamily` (a `fontFamily` token has no Kotlin symbol, Global Constraints). Plan 0's names carry no backticks, and `DsTokenUse` strips them from user code, so `` DsColor.`is` `` in code matches `DsColor.is` here.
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
- `pr tier also runs lint` with both `-P` flags, and `-Pizzyds.lintChecks=HardcodedText`; with `composeLints: true` the csv also holds all 24 `COMPOSE_LINTS_IDS`.
- `a DsUnparsableSource result never becomes a finding`: v1 SARIF with `DsUnparsableSource` for `Modern.kt` and v2 SARIF with no result → `Modern.kt`'s unit is `pass` with detail `engine: detekt 2.0.0-alpha.6`, and no unit has rule `android/ds-unparsable-source` or an error from `findingRuleId`.
- `maps SARIF to a fail unit` and deep-equals its `Finding`.
- `exit 1 → error; timeout → error`.
- `a missing v2 CLI only matters when routing is needed`: it gives an `error` unit naming `izzy-ds tools fetch android`.
- `a rules JAR that fails native verification → error unit naming it`, and no detekt call.
- `no izzy-ds-material-roles.json → one error unit android:source:roles`. In a consumer config its detail names `.izzy-ds/home/tokens-dist/android/izzy-ds-material-roles.json`.
- `Java 25 → error unit`.
- `LintBaseline → error`.
- `generated and .izzy-ds files never reach --input`.
- `a reason-less suppression appears as a finding with suppression.reason undefined`.
- `copy tells in string resources` (test inputs, `sourceLocale` `en`, `locales` `['fr']`):
  - a `<string>` in `values/strings.xml` ending in `!` gives `android/copy-exclamation` with `(en)`, on the element's start line;
  - an emoji in a `<plurals>` item of `values-fr/strings.xml`, and one in a `<string-array>` item, each give `android/copy-emoji` with `(fr)`;
  - a string in `values/strings_services.xml` is read;
  - `Hi <b>there</b>!` gives one finding with snippet `Hi there!`, and `It\'s done!` one with snippet `It's done!`;
  - `values-fr-night/strings.xml` reports `(fr)`, and `values-de/strings.xml`, where `de` isn't configured, reports `(de)`;
  - a `translatable="false"` string, `values-en-rXA/strings.xml` and `values-ar-rXB/strings.xml` give nothing;
  - a malformed `values/strings.xml` gives one `error` unit for that file;
  - a full run reads a `translations` file that no `source` glob matches, and with `scope.files` naming one of two files, only that file's unit runs;
  - the units are `android:source:copy:<file>`, and they run at `edit` too.
- `renderDetektYaml` parses with `yaml`, and `registrySymbols` contains `'DsColor.textDefault'`.
- `the allowlist holds registry names without backticks`: with registry tokens `color.is` (`names.android` `DsColor.is`, `// test input`) and `font.family.display` (type `fontFamily`, `names.android` `DsFont.familyDisplay`, `// test input`), `registrySymbols` contains `'DsColor.is'`, contains no string with a backtick, and doesn't contain `'DsFont.familyDisplay'`.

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

> **2026-12-08 (review 2 of PR #113).** This replaces the notes below where they differ:
> - **Pass.** A PNG is walked chunk by chunk (`IHDR` first, an `IDAT` with data, the empty `IEND` at the end of the file). An `unchanged` golden that resolves inside the run folder is an error. When the read budget stops the scan of an engine's files, no unit of that engine passes.
> - **Paths.** A missing Roborazzi path is judged by its deepest existing ancestor against the real repository root, so a root reached through a link gives the missing-golden finding. The run record's folders are resolved as written and must exist. An unreadable capture or golden is that unit's error.
> - **Identities.** `component`, `state`, brands and matrix keys must be well-formed Unicode without NUL; anything else is an error of that file (or of the matrix), never a throw.
> - **Emulator.** With nothing in the gallery that the check asks for, there is no adb call, no connected run and no emulator error. The JVM run folder is checked again after the connected run returns. A started adb server is said once, in one unit's detail.
> - **Filed, not fixed (issue #117).** `a11yChecksRun` below the number of distinct checks listed; an emulator screenshot for a JVM-screenshot configuration; a run folder the build made read-only; device discovery and the record's read outside the read budget.

> **2026-12-08 (review 1 of PR #113; the format is `test/fixtures/android/rendered/example/README.md`).** This replaces the earlier note where they differ:
> - **Expected units.** They come from the specs in scope and the validated gallery, never from a plan or a result. A result or problem an engine gives for a unit it was not asked for is an error for that unit. `loadRenderMatrix` validates the whole file; a bad one is an `android:rendered:matrix` error.
> - **What a pass needs.** a11y: `a11yCompleted: true`, `a11yChecksRun > 0`, no `NOT_RUN`; only `SUPPRESSED` is `not-run`. Screenshot: a whole PNG (signature, `IHDR`, `IEND`; at most 16 MiB). `unchanged` passes only with its golden present in the repository, and every Roborazzi path must lie in the repository. A completed JVM run must write its gallery manifest.
> - **Whose files.** Provenance is the run folder, never a clock. The folder is made exclusively under a fresh id, its device and inode are checked before reading and before removal, and a clean-up that fails is an `android:rendered:run-folder` error. The module and build folders come from the kit's run record `module.json` (Task 17); the module build-file check (`maskComments`) is gone, and only the installed kit gives `not-run`. The emulator collector reads only the selected variant and exactly one device folder.
> - **File names and budget.** A result is `results/<h>.json`, `<h>` = 16 hex of SHA-256 over `component NUL state NUL matrixKey`, on both engines. One read budget covers a run: 100,000 entries, 4 GiB, 1,000 problem texts. Past it, an `android:rendered:budget` error names the cap.
> - **Devices.** Only an `emulator-<port>` serial counts as the emulator; a physical device makes the emulator units `not-run`. When `adb devices` starts the adb server, the units say it is left running. izzy-ds never stops a server.
> - **Gradle.** `gradleLaunch(gradleDir, platform?, root?)` is now async. It proves `gradlew` (a regular file, not a link, executable, the Gradle root inside the repository) before the run folder or adb, with the Windows refusal first. Its fixed arguments are unchanged (`--no-daemon --console=plain`). The Kotlin compiler keeps its default `daemon` strategy: measured gone within 10 s after a build ends, completed or at its deadline. The real builds are in `test/adapters/android/gradle.slow.test.ts` (`IZZY_DS_SLOW_TESTS=1`).

> **2026-12-08 (Task 9 as built, coordinator rulings):**
> - **Freshness.** The JVM run reads only `.izzy-ds/cache/android/rendered/<run>/`. The stage makes that folder fresh before Gradle starts (an existing one is an error) and removes it once read. Any file in it that names another run, another engine, or is older than the run, fails the schema or is a link is an `error` for the unit it names. If it names no unit, it is an error for `android:rendered:jvm`.
> - **Screenshot verdict.** It comes from the result file, not from `results-summary.json`. In Roborazzi 1.77.0 that summary and its results folder are fixed under the module's build dir, and the plugin overwrites `roborazzi.result.dir`. The summary is also a cacheable test output, so an UP-TO-DATE or FROM-CACHE task returns an earlier run's file. `screenshot` is therefore `{ path, roborazzi: { type, diffPercentage, golden, actual, compare } | null }`, and `roborazziSummarySchema` is not built.
> - **Emulator layout.** Emulator files go under `izzy-ds/<run>/`, not flat `izzy-ds/`, so an earlier run's files are never read.
> - **Errors.** A Gradle failure or timeout gives an `error` for every unit the engine was to produce, with the last 40 lines of output and what to do, instead of one unit. If Gradle succeeds but writes no `planned-*.json`, every unit is an error saying "the test task did not run for this run id". In CI, the device is chosen with `adb devices` (exactly one online, after ANDROID_SERIAL narrows the list) and `getprop ro.build.version.sdk` = 35, and it is passed to the connected run as `ANDROID_SERIAL`. izzy-ds never starts a device.
> - **Format.** The result format and an example run are in `test/fixtures/android/rendered/example/` (README).
> - **Starting Gradle.** `gradleLaunch(gradleDir, platform?)` in `src/adapters/android/gradle.ts` gives the command and its leading `--no-daemon --console=plain`; every stage that runs Gradle uses it, Task 8's Lint run included. With `--no-daemon` Gradle still forks a single-use build process, which the tree kill does not reach and which stops by itself: for up to about 2 s after a deadline or Ctrl-C it is still alive, and it holds no izzy-ds result that is read.
> - **Windows.** Node starts `gradlew.bat` only through a shell, so on `win32` nothing is spawned and the units are errors saying the Android checks that run Gradle do not run on Windows in this version. Whether and how to support Windows is the owner's decision.
> - **Run folders.** A run id is host hash, process id and random part. Each run first removes the folders of this host whose process is gone (plain folders only, never through a link).
> - **Gallery check.** The module build file names the plugin when a string that is exactly `agency.izzy.ds.android` stands outside comments (`maskComments`).

**Files:**
- Create: `src/adapters/android/render-results.ts`, `src/adapters/android/emulator.ts`, `src/adapters/android/rendered.ts`
- Test: `test/adapters/android/rendered.test.ts`, fixtures `test/fixtures/android/rendered/`

**Interfaces:**
- Consumes: Task 4 `RenderMatrix`, `loadRenderMatrix`; Task 7 `Runner`, `KIT_DIR`; Plan 0 `isCI`; Plan 2 `renderedUnitId`.
- Produces:

```ts
// render-results.ts — written by the kit (Tasks 22, 24)
export interface AtfResult { check: string; type: 'ERROR' | 'WARNING' | 'INFO' | 'NOT_RUN' | 'RESOLVED' | 'SUPPRESSED'; element: string; message: string }
// matrixKey is always MatrixConfig.key (`<brand>.<appearance>.<direction>.<textSize>.<locale>`), never Plan 2's comma-separated configKey
export interface RenderUnitResult { version: 1; run: string; engine: 'jvm' | 'emulator'; component: string; state: string; matrixKey: string;
  screenshot: { path: string } | null; a11y: AtfResult[] | null; pseudoApplied: boolean | null; error: string | null }
export interface PlannedRun { version: 1; run: string; engine: 'jvm' | 'emulator'; planned: { component: string; state: string; matrixKey: string }[] }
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
4. Expected units: the android specs in scope (every android spec when `scope.all`, otherwise those whose `name ∈ scope.components`) × `states` × the selected configs × checks `screenshot` and `a11y`.
   - Selected configs are those whose tiers include `ctx.tier` and that are either PR configs (`tiers` includes `pr`, the theme's default brand) or have a brand among the app brands.
   - Spec-less gallery entries (screens, such as Task 25's `ServicesList`) have no spec. When `scope.all`, each `(component, state)` the JVM run planned or listed in its gallery gets the same units over the selected configs. Without a spec there is no "missing preview" gap for them.
5. If there is no gallery (`.izzy-ds/android/settings.gradle.kts` is absent, or the module build file lacks `agency.izzy.ds.android`), every unit is `not-run` without `requires`, detail `no Android gallery: apply the agency.izzy.ds.android plugin (izzy-ds adopt proposes it)`.
6. `inCi = isCI()`. In CI with `!hasOnlineDevice` → an `error` unit, `android:rendered:emulator`.
7. The JVM run always happens:
   `gradlew <module>:compareRoborazzi<Variant> -Pizzyds.tier=<t> -Pizzyds.components=<csv> -Pizzyds.brands=<csv of app brands> -Pizzyds.a11y=<inCi ? 'off' : 'jvm'> -Pizzyds.run=<runId> -Pizzyds.out=<abs .izzy-ds/cache/android/rendered> -Pizzyds.record=<module>:izzyDsRunRecord<Variant>UnitTest`
   - Inputs: the per-unit JSON, the planned files, the gallery list, and `<moduleDir>/build/test-results/roborazzi/<variant>/results-summary.json`.
8. The emulator run happens in CI only:
   `gradlew <module>:connected<Variant>AndroidTest -Pandroid.testInstrumentationRunnerArguments.class=agency.izzy.ds.kit.IzzyDsGalleryA11yTest -Pandroid.testInstrumentationRunnerArguments.izzyds.tier=<t> -Pandroid.testInstrumentationRunnerArguments.izzyds.components=<csv> -Pandroid.testInstrumentationRunnerArguments.izzyds.brands=<csv> -Pandroid.testInstrumentationRunnerArguments.izzyds.run=<runId> -Pizzyds.run=<runId> -Pizzyds.out=<abs .izzy-ds/cache/android/rendered> -Pizzyds.record=<module>:izzyDsRunRecord<Variant>AndroidTest`
   - Results come from `collectEmulatorResults` (`<moduleDir>/build/outputs/connected_android_test_additional_output/**/izzy-ds/*.json`). Task 20 may switch this one function to `adb pull`.
9. Integrity:
   - A non-zero Gradle exit → one `error` unit per engine (`android:rendered:jvm`/`:emulator`), with the last 40 log lines, and no `pass` units from that engine.
   - JSON from another `run` is ignored.
   - A planned entry with no result → `error`.
10. The `screenshot` unit for `(C, s, config)` of a `screenshotEngine 'jvm'` config, checked in this order:
   1. No preview, meaning the JVM ran and `(C, s, key)` is not planned → `not-run`, no `requires`, detail `no @Preview with @DsState("<C>","<s>") and @DsMatrix`.
   2. The result has an `error`, or `pseudoApplied === false` → `error`.
   3. Outside CI → `not-run`, `requires: 'ci-environment'`, detail `local preview: unchanged`, `… changed <d>%` or `… no golden`.
   4. In CI, with `requires: 'ci-environment'`:
      - `changed` → `fail` `android/screenshot-changed` (message with `diff_percentage`);
      - `added` → `fail` `android/screenshot-missing-golden`;
      - otherwise `pass`.

   For a `screenshotEngine 'emulator'` config (Task 19's pseudo-locale fallback), 10.1 and 10.3 never apply, because no `@Preview` exists for it:
   - `(C, s)` missing from the gallery list → `not-run`, no `requires`, detail `no gallery entry for <C>/<s>`;
   - outside CI → `not-run`, `requires: 'ci-environment'`, detail `emulator-only configuration`;
   - in CI, from the emulator run's planned list and results, with `requires: 'ci-environment'`: a planned entry with no result, a result with `error`, or `pseudoApplied === false` → `error`; otherwise the captured PNG must exist, and the unit is `pass`.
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
- `a consumer config reads the matrix from .izzy-ds/home/tokens-dist/android/`.
- `a spec-less planned entry ServicesList/default gets a screenshot and an a11y unit per selected config` at `scope.all`, and none when the scope lists only `Button`.
- `scope.components is honoured and passed as -Pizzyds.components=Button`.
- `emulator-engine configs` (a fixture matrix whose `ar-XB` and `en-XA` configs have `screenshotEngine: 'emulator'`): outside CI their screenshot units are `not-run` with `requires: 'ci-environment'` and detail `emulator-only configuration`, never the no-preview gap. In CI, one is `pass` when the emulator result has a PNG, and `error` when the emulator planned it but wrote no result.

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

> **2026-12-08 (from Task 9, review 1 of PR #113):** the rendered stage no longer reads the module's build file. With the kit installed (`.izzy-ds/android/settings.gradle.kts`) it runs Gradle, and a run that writes no run record (`module.json`) is an `error` at every tier the stage runs, `pr` included. Its hint: "may not apply agency.izzy.ds.android, or the installed kit is older than the CLI". So registration and install must never leave a project with the kit installed and the plugin not applied to `platforms.android.options.module` without telling the developer: either apply the plugin in the same step, or say that the `pr` check will error until it is applied. `gradleLaunch` is async and takes the repository root (`await gradleLaunch(gradleDir, platform, root)`).

> **2026-12-15 (registration, real run):** `toolVersions` returns only keys `compat.json` pins (a test holds every returned key to the shipped file), and no longer the project's Gradle wrapper version (ruling; see the dated note under Task 7). Detection claims only a Compose app: a module that applies `com.android.application` and the Compose compiler plugin (or `buildFeatures.compose`), read by tokens; React Native, Flutter and Capacitor apps are not claimed. Lint issues in the generated tokens and under `.izzy-ds/` are left out, as the source stage leaves those folders out.

**Files:**
- Create: `src/adapters/android/kit-catalog.ts`, `src/adapters/android/install.ts`, `src/adapters/android/workflow.ts`, `src/adapters/android/trust.ts`, `src/adapters/android/index.ts`
- Modify: `src/adapters/index.ts` (add `androidAdapter` to the `adapters` array literal, importing it from `./android/index.js`), `src/core/trust-executables.ts` (add `androidTrustExecutables` to the `trustExecutables` array literal, importing it from `../adapters/android/trust.js`; this core-to-adapter import is the registry pattern every platform plan uses), `compat.json`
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
export const ANDROID_ACTION_PINS: {   // the actions Plan 3's ACTION_PINS doesn't hold, from Global Constraints' pin table
  setupJava: { uses: 'actions/setup-java@de7274f081f381c8f8158605e0321c36c376e2e6'; tag: 'v6.0.1' };
  setupGradle: { uses: 'gradle/actions/setup-gradle@3f5f9adaf7d9fecd50b5935e54106014257a94e6'; tag: 'v6.4.0' };
  emulatorRunner: { uses: 'ReactiveCircus/android-emulator-runner@a421e43855164a8197daf9d8d40fe71c6996bb0d'; tag: 'v2.38.0' };
};
export const KVM_STEP: { name: 'Enable KVM group perms'; run: string };   // the emulator runner README's step, verbatim (pinned commit):
  // echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules
  // sudo udevadm control --reload-rules
  // sudo udevadm trigger --name-match=kvm
export function renderAndroidWorkflow(pm: PackageManager, packageDir: string): string;
// trust.ts
export function androidTrustResolver(deps: { env: NodeJS.ProcessEnv; run: Runner; pkgRoot?: string }): TrustExecutableResolver;
export const androidTrustExecutables: TrustExecutableResolver;   // androidTrustResolver({ env: process.env, run: runProcess })
export const androidAdapter: Adapter<AndroidOptions>;
```

**`androidTrustExecutables`** is added to the `trustExecutables` array literal in `src/core/trust-executables.ts` (`trust.ts` itself registers nothing), so Plan 3's trust store digests everything the edit-tier hook can run. With no `platforms.android` it returns `[]`. Otherwise it returns:
- each tool of `toolsFor(androidOptionsFrom(config), false)` at `<toolCacheDir(env)>/<file>`: both `detekt-cli` JARs, plus the compose-rules JARs when `composeRules` is on. Each has `expected` = its `sha256` from `native-dist/android/external-tools.json`, read through `verifiedNativePath`;
- both rules JARs at `<packageRoot()>/native-dist/android/izzy-ds-detekt-rules-<engine>.jar`, each with `expected` = its `loadNativeManifest()` digest;
- the JDK 21 `java` that `resolveJava` picks (`bin`, no `expected`). It is left out when no matching JDK resolves, and the snapshot then changes once one does.

**`compat.json` keys this plan owns:**
- `robolectric` `4.17`
- `accessibility-test-framework` `4.1.1`
- `composable-preview-scanner` `0.9.3`
- `compose-rules` `0.4.24` (2026-12-08: 0.4.28 can't run on detekt 1.23.8; see Corrections)
- `compose-lint-checks` `1.6.1`
- `android-gradle-plugin-api` `9.4.1`
- `kotlin` `2.4.21`
- plus Task 7's `java`, `detekt-2`, `compose-rules-2` and `gradle`.

`renderKitCatalog(compat)` writes a `[versions]` entry for each compat key the kit uses (`roborazzi`, `robolectric`, `accessibility-test-framework`, `composable-preview-scanner`, `compose-lint-checks`, `kotlin`, `android-gradle-plugin-api`), plus fixed constants in `kit-catalog.ts` taken from Global Constraints for the libraries `compat.json` doesn't pin: `junit` `4.13.2`, `androidx-test-ext-junit` `1.3.0`, `androidx-test-runner` `1.7.0`, `androidx-test-services` `1.6.0`. Task 7's `androidToolVersions` reads `kotlin` and `android-gradle-plugin-api` back from the installed copy, so a stale kit is a compat `error`.

> **2026-12-08 (android-kit): the kit catalog, built ahead of the rest of this task.** `kit-catalog.ts` exports `KIT_COMPAT_KEYS` and `KIT_CATALOG_CONSTANTS` beside `kitFiles` and `renderKitCatalog`. The catalog also has a `[libraries]` table (one `version.ref` entry per library the kit builds against or adds to an app), which the kit build reads; `parseVersionCatalog` reads only `[versions]`. A compat value that is not a plain version, a missing key, a malformed `kit-files.json` or a glob that matches no file is an error naming it. `compose-rules` stays with Task 8's worker.

> **2026-12-08 (review of PR #112): what the rest of Task 11 needs from the kit.**
> - The install adds `androidTestImplementation(platform(<the app's Compose BOM>))` to the module, with the BOM its `implementation` dependencies use: the kit never picks the app's Compose version, and without the line an emulator run fails with the kit's message naming it.
> - For the guide: a library module that publishes its debug variant ships the gallery classes; publish release.
> - The kit needs the Android Gradle plugin 9.2.0 or a later 9.x; detection and the guide say so before the build does.
> - A project that already uses Roborazzi must be on at least the kit's version for rendered runs; detection and the guide say so.
> - Step 9's `.gitignore` block also needs `.izzy-ds/android/.kotlin/`: building the included kit writes that folder beside `build/` and `.gradle/`.

**Install steps, in order:**
1. `create` each kit file at `.izzy-ds/android/<path>` (owner `kit`, `source: 'native-dist/android/kit/<path>'`, the package-relative path Plan 3's integrity check compares against the native manifest). Also `create` `.izzy-ds/android/gradle/libs.versions.toml` = `renderKitCatalog(compat)`. It is rendered rather than copied, so it has no `source`.
2. `integrate` `<gradleRoot>/settings.gradle.kts`, or Groovy `settings.gradle`: add `includeBuild("<rel>/.izzy-ds/android")` as the first line of `pluginManagement { }`, creating the block if it is absent. Skip the step if the line is present.
3. `integrate` the module build file, where `<rel>` is the module dir's path back to the repo root and `<tokens-dist>` is `androidDistDir(ctx.config)` (`tokens-dist/android` in a home, `.izzy-ds/home/tokens-dist/android` in a consumer):
   - add `id("agency.izzy.ds.android")` to `plugins { }`;
   - append `izzyDs { tokensDir.set(layout.projectDirectory.dir("<rel>/<tokens-dist>/kotlin")); renderMatrix.set(layout.projectDirectory.file("<rel>/<tokens-dist>/izzy-ds-render-matrix.json")); previewPackages.set(listOf("<namespace>")); packageDir.set(layout.projectDirectory.dir("<rel>/<config.packageDir>")) }`. The kit resolves its default detekt rules JARs under `packageDir` (Task 17).
4. `create`, or `integrate` if it exists, `<module>/src/debug/AndroidManifest.xml`: `<activity android:name="agency.izzy.ds.kit.IzzyDsGalleryActivity" android:exported="false"><meta-data android:name="izzyds.gallery" android:value="<namespace>.izzyds.AppGallery"/></activity>`.
5. `create` `<module>/src/debug/kotlin/<namespace path>/izzyds/AppGallery.kt` (owner `project`): `object AppGallery : DsGallery { override val entries: List<DsGalleryEntry> = emptyList() }`.
6. `create` `.github/workflows/izzy-ds-android.yml` (owner `kit`) = `renderAndroidWorkflow(ctx.packageManager, ctx.config.packageDir)`. This is Task 26's `android-example` job adapted to a user repo, with the same pins and `timeout-minutes`, on `pull_request` and `push` to `main`, with `permissions: contents: read`. Its steps:
   - checkout (`ACTION_PINS.checkout`, `persist-credentials: false`), setup-java (`ANDROID_ACTION_PINS.setupJava`, `temurin`, `21`) and `ANDROID_ACTION_PINS.setupGradle`;
   - then exactly `ciInstallSteps(ctx.packageManager, ctx.config.packageDir)`;
   - then `<bin> tools fetch android`, `KVM_STEP`, and the emulator runner (`ANDROID_ACTION_PINS.emulatorRunner`) (`api-level: 35`, `target: google_apis`, `arch: x86_64`) with `script: <bin> check --platform android --tier ${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }}`. Here `<bin>` is `./<packageDir>/node_modules/.bin/izzy-ds`, which is `./node_modules/.bin/izzy-ds` when `packageDir` is `.` (Plan 3's core-workflow form).

   No step hard-codes `npm` or installs `izzy-ds` itself; the package manager's frozen install provides it.
7. `set-platform-config`, `platform: 'android'`, with `patch`:
   - `source`: `<gradleRoot>/<module dir>/src/{main,debug}/**/*.kt` and `…/src/main/res/layout*/**/*.xml`;
   - `generated`: `<tokens-dist>/**`;
   - `components`: `…/src/main/**/ui/components/*.kt`;
   - `galleries`: `…/src/debug/kotlin/**/<component>Previews.kt` and `…/src/test/screenshots/**`. The second covers the goldens (Task 17's default `screenshotsDir`, `<module>/src/test/screenshots`, captured as `<screenshots>/<Component>/<state>/<key>.png`). It's a shared gallery glob: a re-recorded golden re-renders every Android component in the dependency graph (Plan 2 Task 5), and no result is reused against the old image;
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
- `dependencies` → `null` (Kotlin import closures aren't resolved in v1).
  - When it gains closures, it returns a key for every requested file. Plan 2's graph also passes gallery files and shared gallery files, such as the goldens under `…/src/test/screenshots/`.
  - A file that isn't Kotlin or XML source (an image, a font) maps to `[]`, never `null` or a throw.
  - The same change adds `'android'` to Plan 2's `CLOSURE_PLATFORMS` (`src/check/graph.ts`), so an unresolved Android run stops `--update-baseline` from pruning `android:spec`.

- [ ] **Step 1: Write the failing tests**

- `androidInstallSteps` on `install-app` (with `kitDir` = `test/fixtures/android/kit-stub`, swapped for `native/android/kit` once Task 17 lands). The fixture has `android/settings.gradle.kts` without the `includeBuild` line and no `src/debug/AndroidManifest.xml`:
  - the step kinds, with consecutive duplicates collapsed, equal `['create', 'integrate', 'create', 'set-platform-config', 'run', 'managed-block']` (steps 1, 2–3, 4–6, 7, 8, 9);
  - there is exactly one `set-platform-config`, and its `patch.options` deep-equals `{ gradleRoot, module, variant }` for the fixture, and its `patch.galleries` ends with `<gradleRoot>/<module dir>/src/test/screenshots/**`;
  - no `integrate` step targets `.izzy-ds/config.json`;
  - every kit file `create` has `source === 'native-dist/android/kit/<path>'` and contents byte-equal to that file under the kit dir, and the catalog `create` has no `source`;
  - the catalog contains `roborazzi = "1.77.0"`;
  - the `run` step's `command` deep-equals `['izzy-ds','tools','fetch','android']`;
  - the last step is a `managed-block` on `.gitignore` whose marker is `izzy-ds-android` (it matches `^[a-z][a-z0-9-]*$`) and whose block is exactly `.izzy-ds/android/build/\n.izzy-ds/android/.gradle/`.
- `a consumer config points tokensDir at <rel>/.izzy-ds/home/tokens-dist/android/kotlin and renderMatrix at <rel>/.izzy-ds/home/tokens-dist/android/izzy-ds-render-matrix.json`.
- `config.packageDir 'web' sets izzyDs.packageDir to <rel>/web`, and `'.'` sets it to `<rel>`.
- `settings integration is idempotent`.
- `Groovy settings get includeBuild '…'`.
- `workflow.test.ts`, for each of `npm`, `pnpm`, `yarn-classic` and `yarn-berry` (with `packageDir` `.`, and once `web`):
  - the steps after checkout, setup-java and setup-gradle start with exactly `ciInstallSteps(pm, packageDir)`;
  - only the `npm` workflow contains `npm ci`, and none runs `npx` or installs `izzy-ds`;
  - `workflowHygieneProblems` returns `[]` (pins, `permissions: contents: read`, `persist-credentials: false`, `timeout-minutes` on every job);
  - the step before the emulator runner deep-equals `KVM_STEP`, whose `run` is the three README lines joined with `\n`.
- `ANDROID_ACTION_PINS` matches Global Constraints' pin table: for each entry, `uses` is `<action>@<commit>` and `tag` is the tag of that row (`gradle/actions` for `setupGradle`).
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
- Create: `native/android/rules-core/src/main/kotlin/agency/izzy/ds/rules/{Violation.kt,Symbols.kt,Vocabulary.kt,Messages.kt,RawValueAnalyzer.kt,ColorSources.kt,ParseHealthAnalyzer.kt}`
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
fun enclosingSymbol(element: PsiElement, objects: ObjectLabels = ObjectLabels()): String?  // 'Outer.inner()' from the enclosing declarations (lambdas and the primary constructor add nothing: `class A(val d: Dp = 1.dp)` → 'A.d'); null at file level
fun izzyMessage(text: String, symbol: String?, snippet: String): String  // "<text> [izzy-ds:symbol=<pct>;snippet=<pct>]"; a null symbol leaves its field out: "<text> [izzy-ds:snippet=<pct>]"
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
- Dependency verification: `native/android/gradle/verification-metadata.xml` pins the sha256 of every dependency and plugin (`mavenCentral()` is the only repository), and Gradle fails on any unlisted or changed artifact. Any task that adds or bumps a dependency (Tasks 13–16) regenerates it with `native/android/gradlew -p native/android --write-verification-metadata sha256 help build` and commits it.

**Symbol, the "where" of a finding's baseline identity** (ruling of 2026-12-08: declarations that can coexist in a file never share it). The enclosing declarations, outermost first, joined with `.`:
- a class, object or local variable: its name, unquoted;
- a function: `(Receiver).name<TypeParameters>(Types)where(Constraints)`, with only the parts it has (`pad(Int,String?)`, `(Int).pad()`); a `vararg` parameter is `vararg:Type`; an extension property is `(Receiver).name`; a `context(…)` list comes first;
- a property accessor adds `<get>` or `<set>`;
- a secondary constructor adds `<init>(Types)`, for the same reason (two overloads must not share an occurrence group); the primary constructor adds nothing;
- an anonymous object adds `<object:Supertypes>` (or `<object>`), and a later one with the same label in the same declaration gets `#1`, `#2`, …;
- lambdas, anonymous functions and scripts add nothing.

Types are as written, without whitespace or comments. The suffix and its decoder carry the symbol as an opaque percent-encoded string.

**`DsRawValue` flags**, outside generated files (the adapter excludes those from `--input`) and never in the package directive or imports (rulings from Task 12's review are folded in):
- **Nothing in a file with a syntax error** (2026-12-08): `DsUnparsableSource` reports it and Task 8 runs it again on the other engine, whose findings replace this one's. The other source analyzers do the same.
- **Constructors are Compose's** (2026-12-08): a qualified one must be in its Compose package (`java.awt.Color(…)` isn't), and a bare `Color(…)` in a file that imports another `Color` is that one.
- **Parentheses change no amount** (2026-12-08): `(-0f).dp` is zero and `copy(alpha = (0.5f))` is flagged.
- **Fully qualified factory** (2026-12-08): `androidx.compose.animation.animateColorAsState(…)` is a colour source like the imported form.
- **`keyframes` timings** (2026-12-08) also count on the builder's `this` and in a parenthesised lambda.
- **The syntax pre-check does not recurse** (2026-12-08, fourth entry; second review of PR #98): `firstErrorElement` walks child, sibling and parent links in a loop and stops at the first error, because IntelliJ's `PsiTreeUtil.findChildOfType` recurses on a non-physical file (`KtPsiFactory.createFile`), where a 20,000-term sum overflowed the stack.
- **Zero is neutral** in every numeric form, `0`, `0f`, `0F`, `0.0`, `0.00`, `0.0f`, `0x0`, `0e5` and `-0f` alike. This holds wherever a literal is judged: unit receivers, constructors, the literal arguments below, `keyframes` timings and `copy` channels (as iOS R3).
- `.dp`, `.sp` and `.em` on any receiver except a zero literal.
- The `Dp(…)`, `TextUnit(…)`, `Color(…)`, `FontWeight(…)`, `FontFamily(…)`, `TextStyle(…)`, `SpanStyle(…)` and `CubicBezierEasing(…)` constructors, bare or qualified (`androidx.compose.ui.graphics.Color(…)`), unless they build a zero value.
  - A construction is zero when it has at least one argument and every amount argument is a zero literal. `TextUnit`'s `type` and `Color`'s `colorSpace` carry no amount and may be anything.
  - A `Color` with several arguments must also set `alpha`, because the channel forms default it to opaque.
  - So `Dp(0f)`, `Dp(0)`, `TextUnit(0f, TextUnitType.Sp)`, `Color(0)`, `Color(0x00000000)` and `Color(0f, 0f, 0f, 0f)` pass.
  - `Dp(13f)`, `Dp(gap)`, `Color(0f, 0f, 0f)` (opaque black), `Color(0f, 0f, 0f, level)` and `TextStyle()` stay flagged.
- `Color.hsv(…)` and `Color.hsl(…)`, which are raw colours.
- `Color.<Named>` except `Transparent`/`Unspecified`, plus `FontWeight.<Named>` and `FontFamily.<Named>`.
  - The owner may be written bare or fully qualified in its own package: `androidx.compose.ui.graphics.Color`, `androidx.compose.ui.text.font.FontWeight`/`FontFamily`. An owner under any other qualifier (`other.Color.Red`) isn't one.
  - `<Owner>.Companion` reads as `<Owner>`, so `Color.Companion.Red` is flagged as `Color.Red`. `Companion` alone is never flagged.
  - `android.graphics.Color` (ARGB ints) is a `Color` owner too. This applies when it's fully qualified, and to a bare `Color` in a file that imports `android.graphics.Color` without an alias.
    - Its only neutral member is `TRANSPARENT` (ARGB 0, the zero ruling), so the standard `enableEdgeToEdge(SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT))` passes.
    - Its other constants (`BLACK`, `WHITE`, `RED`, …) are raw colours and are flagged, `android.graphics.Color.BLACK` included.
    - Without that import, a bare `Color` is Compose's, so `Color.TRANSPARENT` is flagged.
- Non-zero numeric-literal arguments of `RoundedCornerShape`, `CutCornerShape`, `tween`, `spring` and `snap`. Inside a `keyframes { }` lambda (the nearest enclosing lambda), a non-zero numeric literal assigned to `durationMillis` or `delayMillis`.
- `.copy(…)` colour channels set to a non-zero numeric literal:
  - **Named** `alpha =`, `red =`, `green =` or `blue =`: flagged on any receiver, because these names are colour-specific.
  - **Positional:** mapped by index to `alpha`, `red`, `green`, `blue` (`Color.copy`'s order). Flagged only when the receiver is syntactically a colour source. The colour sources are:
    - a `Color(…)` constructor or `Color.*` member, bare, through `Companion` or fully qualified;
    - a `Ds…Color.*` token (`DsColor.textDefault`, `DsBrandColor.accent`);
    - `MaterialTheme.colorScheme.*`;
    - `LocalContentColor.current`;
    - `<state>.value` of a `State<Color>`: `animateColorAsState(…).value`, or a name declared `: State<Color>`/`MutableState<Color>` or initialised with `animateColorAsState(…)`;
    - a name whose every same-file declaration (cycle-safe) is one of:
      - a parameter or property declared `: Color`, including `Color?` and `androidx.compose.ui.graphics.Color`;
      - a property delegated `by animateColorAsState(…)`;
      - a property initialised with one of these sources.
    - An unlabelled `this.<name>` reads as `<name>`, so `this.accent.copy(0.5f)` on an `accent: Color` property is flagged. `this@Label.<name>` is not resolved.

    So `fun A(tint: Color) { tint.copy(0.5f) }` is flagged. Anything else isn't, for example `Offset.copy(4f)`, an `offset: Offset` parameter's `offset.copy(4f)`, or a name that also has a non-colour declaration in the file.
  - A token or runtime value passes: `copy(DsAlpha.disabled)`, `copy(alpha = DsAlpha.disabled)`.

- [ ] **Step 1: Write the failing tests** (snippets are `// test input`; `analyze` returns each violation's `element.text`)

- `RawValueAnalyzerTest`, `flags raw literals`, gives exactly `["13.dp","g.dp","14.sp","1.5.em","Dp(4f)","Color(0xFF0A0B10)","Color(red = 1f, green = 0f, blue = 0f)","Color.Red","FontWeight.Bold","FontWeight(600)","FontFamily.Monospace","TextStyle(fontSize = DsFont.sizeBody)","50","300","CubicBezierEasing(0.2f, 0f, 0f, 1f)","alpha = 0.5f"]`.
- `flags the remaining constructs` gives exactly `["TextUnit(14f, TextUnitType.Sp)","SpanStyle(color = DsColor.textDefault)","FontFamily(Font(R.font.brand))","6","200f","120","450","red = 0.5f","green = 0.5f","blue = 0.5f"]` for `TextUnit(14f, TextUnitType.Sp)`, `SpanStyle(color = DsColor.textDefault)`, `FontFamily(Font(R.font.brand))`, `CutCornerShape(6)`, `spring(stiffness = 200f)`, `snap(120)`, `keyframes { durationMillis = 450 }` and `c.copy(red = 0.5f, green = 0.5f, blue = 0.5f)`.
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
- Create (2026-12-08, review of PR #98): `native/android/rules-core/src/main/kotlin/agency/izzy/ds/rules/Names.kt`, the name resolution shared with Task 14, tested by `NamesTest.kt`; `RawValueAnalyzer.kt` gains the shared unit predicate and the numeric-alias step
- Test: `native/android/rules-core/src/test/kotlin/agency/izzy/ds/rules/TokenUseAnalyzerTest.kt`

**Interfaces:**
- Produces: `data class TokenSettings(val registrySymbols: Set<String>, val aliasSymbols: Set<String>)` and `object TokenUseAnalyzer { fun analyze(file: KtFile, settings: TokenSettings): List<Violation> }`.

**Rule:**
- Constrained arguments:
  - every argument of a `MODIFIER_CALLS` member whose receiver chain starts at `Modifier` or at an identifier named `modifier`. `MODIFIER_CALLS` is `padding`, `absolutePadding`, `paddingFromBaseline`, `size`, `requiredSize`, `sizeIn`, `requiredSizeIn`, `width`, `requiredWidth`, `widthIn`, `requiredWidthIn`, `height`, `requiredHeight`, `heightIn`, `requiredHeightIn`, `defaultMinSize`, `offset`, `absoluteOffset`, `background`, `border`, `clip`, `shadow`;
  - every argument of `VALUE_CALLS`: `PaddingValues`, `RoundedCornerShape`, `CutCornerShape`, `BorderStroke`, `Arrangement.spacedBy`, `Arrangement.Absolute.spacedBy`;
  - named arguments in `CONSTRAINED_PARAMETERS` on any call: `color`, `contentColor`, `containerColor`, `backgroundColor`, the `*Color` parameters of `*Defaults.*Colors(…)`, `fontSize`, `fontFamily`, `fontWeight`, `letterSpacing`, `lineHeight`, `style`, `textStyle`, `shape`, `elevation`, `tonalElevation`, `shadowElevation`, `contentPadding`, `thickness`.
    A `style` whose value is a `DrawScope` draw style (`Stroke(…)` or `Fill` of `androidx.compose.ui.graphics.drawscope`, or a same-file `val` initialised with one) is no text style and is not constrained (issue #163).
- An argument is allowed when it is:
  - a registry or alias symbol, compared after removing every backtick from the argument's text (the same normalisation as Task 6's `kotlinSymbolKey`; the settings already hold bare names);
  - a `VALUE_CALLS` call whose own arguments are all allowed (so `shape = RoundedCornerShape(DsRadius.control)` and `contentPadding = PaddingValues(DsSpace.inlineMd)` pass, and a bad inner argument is reported as itself);
  - a raw literal (left to `DsRawValue`);
  - a neutral value (`Dp.Unspecified`, `Dp.Hairline`, `Color.Transparent`, `Color.Unspecified`, `TextUnit.Unspecified`, `CircleShape`, `RectangleShape`, `null`);
  - a function parameter;
  - a `val`, or a `val … by animate*AsState(<allowed>)`, whose initializer is allowed (cycle-safe);
  - `<allowed>.copy(<allowed named args>)`;
  - an `if`/`when`/`?:` whose branches are all allowed;
  - `+`/`-` of allowed operands.
- Anything else is a violation. A name of the token owners that the registry does not have is wrong: `Use a registry token for '<param>' (found '<text>')`. Any other value is one the rule could not follow, and may be right (2026-12-25, issue #102): `Cannot tell that '<text>' is a registry token for '<param>': the rule reads this file alone and does not see what it is. Write the token here; if the value is right, say why: // izzy-ds: <reason> on the line above @Suppress("DsTokenUse")`. A stroke's width and a side of a `WindowInsets(…)` say what a token looks like there.

**Rulings (2026-12-08)**, from the closest Task 12 rulings and the review of Task 12:
- **Nothing in a file with a syntax error**, as `DsRawValue`.
- **A value is reported once, as written.** Parentheses, signs and `!!` are unwrapped before judging, and the finding keeps them (`(other.gap)`, `-(other.x)`). A unary `+`/`-` of an allowed value is allowed. A positional argument's message names the call (`'padding'`); a value reached from two sites (a value call that is also a `shape =` argument) is reported once, at the first site.
- **Raw values stay `DsRawValue`'s.** Everything that rule judges by itself, flagged or neutral (`13.dp`, `g.dp`, `Color(0)`, `Color.Red`, `TextStyle(…)`, `Color.hsv(…)`), is allowed here, and so are constants of every kind (`true`, `null`, strings), lambdas (`Modifier.offset { … }`), and `throw`/`return` branches.
- **Tokens are matched by name, not by text**: read from the PSI, unquoted, so comments and line breaks inside `DsSpace . /* c */ inlineMd` change nothing. A token or alias reached through an explicit member import (`import …DsSpace.inlineMd`), an import alias (`import …DsColor as C`, `import …MaterialTheme as M3`) or a package prefix (`agency.x.DsSpace.inlineMd`) counts; so does a property read on one (`DsTypography.bodyMd.fontSize`).
- **Runtime values pass like parameters**: a parameter of a function, constructor or lambda (`Scaffold { innerPadding -> … }`), the implicit `it`, a property read on an allowed name (`state.title`, `colors.container`, `it.gap`), an unlabelled `this.<name>`, a CompositionLocal's `current` (`LocalContentColor.current`) and `WindowInsets.*`. A name is resolved by every same-file declaration of that name (as Task 12's colour sources): one non-token declaration anywhere in the file, or a `var`, makes it a violation; a cycle of names is never allowed. Names are resolved together by a worklist, once each, without recursion.
  > **2026-12-25 (issue #102): by the declaration that is visible, not by every one.** The first form reported a parameter `gap` because another function of the file had `val gap = brandGap()`. Task 12's colour sources changed with it.
- **Scope** (2026-12-25, issue #102). `Scopes.kt` knows where each declaration of the file can be named, by the linked scopes of the Kotlin specification, for functions, classes and values alike, and all three rules ask it. A bare name is, in this order: the innermost local or member that is visible and, for a call, takes the call as far as the file writes both (named and positional arguments, defaults, a string literal for an `Int`); what an explicit import names; the file's own top-level declaration; what a star import gives. A plain constructor parameter ends where a member's body begins (not in a class with a supertype, which may have been handed it), a nested class does not see the members of the class around it, and a loop's variable is visible in its body alone. A name that comes from a supertype, a lambda's receiver or another file is not resolved: every property of that name in the file must then be allowed, and with none it is an unknown value.
- **`<allowed>.copy(…)` is allowed whatever its arguments**: its constrained named arguments (`color =`) are sites of their own, and the others (`textAlign`, `alpha`, positional) carry no token kind.
- **Material component defaults pass** (`ButtonDefaults.ContentPadding`, `ButtonDefaults.shape`, `DividerDefaults.Thickness`, `ButtonDefaults.buttonElevation()`): passing one is the same as leaving the argument out, which is never flagged. Matched on a `[A-Z]\w*Defaults` name segment.
- **Neutral values** add `TextStyle.Default`, `IntrinsicSize.Min` and `IntrinsicSize.Max`, and are read through imports and full names.
- **Gradients are judged like value calls**: `Brush.linearGradient`/`verticalGradient`/`horizontalGradient`/`radialGradient`/`sweepGradient` judge their colours (the `colors`/`colorStops` argument, `listOf`/`arrayOf` elements, the colour of each `stop to colour` pair) and leave offsets and tile modes alone; `SolidColor(…)` judges its argument.
- **`Modifier` and the value calls are Compose's**: a qualified one must be in its Compose package (`androidx.compose.ui.Modifier.padding(…)` is judged, `com.example.shapes.RoundedCornerShape(…)` is not), a bare one in a file that imports another of that name is that one, and an aliased import of Compose's counts.
- **Names are read as resolved** (2026-12-08, second entry; review of PR #98). One shared step (`Names.kt`) reads every name: a qualified callee or owner by its qualifier and selector (`androidx.compose.foundation.shape.RoundedCornerShape(…)` is Compose's whatever the file imports as `RoundedCornerShape`); a bare name through the imports, aliases included (`Modifier.pad(…)` for an aliased `padding`, `spacing(…)` for an imported `Arrangement.spacedBy` or `Arrangement.Absolute.spacedBy`, `BD.ContentPadding`, `Insets.systemBars`, an aliased `animateDpAsState`), and an import of a foreign declaration rules the Compose meaning out (`import com.example.layout.padding`); a visible same-file binding (a parameter, an earlier local, a property) wins over both, so `fun f(Modifier: Layout) = Modifier.padding(…)` is not a site; a receiver path rooted in a binding, `it` or `this` is a value.
- **Property reads through `?.` count as through `.`** (2026-12-08, second entry): `state?.gap ?: DsSpace.inlineMd` passes; a read chain is walked at any length, its root resolved on its own, so a parameter's 20-link read passes and an unknown root stays flagged.
- **Runtime values add** (2026-12-08, second entry): `.current` of a same-file `val` initialised by `compositionLocalOf`/`staticCompositionLocalOf` (resolved names); an unlabelled `this.<x>` inside an extension function or property reads its receiver and passes wherever `x` is declared; `Owner.x` with `Owner` a same-file class is resolved by the declaration of `x` in that class or its companion (a getter's expression body counts), so it passes or is flagged as that declaration is. `remember { … }` is not read through: a remembered token is flagged like another call's result.
- **Gradients and `SolidColor` are sites wherever they are built** (2026-12-08, second entry): `val brush = Brush.linearGradient(listOf(brandColor(), …))` reports `brandColor()`; a brush built inside a constrained argument is reported once.
- **Hand-over with `DsRawValue`** (2026-12-08, second entry): both rules share one unit predicate, so `n?.dp` is `DsRawValue`'s alone, as `n.dp` is. At a numeric site (the literal arguments of `RoundedCornerShape`, `CutCornerShape`, `tween`, `spring`, `snap`, a `keyframes` timing, a `copy` channel) `DsRawValue` follows immutable same-file aliases (a visible `val` without delegate or getter) to a numeric literal and reports that literal once, however many sites name it: `val percent = 50; RoundedCornerShape(percent)` gives one finding, at `50`. Zero stays neutral; a `var` is not followed and stays `DsTokenUse`'s. Task 12's rulings do not accept named numbers, so no exemption was kept beyond zero.
- **Names are proven with dependency counts** (2026-12-08, second entry): each declaration is judged once with the names it reads assumed allowed, which gives its dependencies; a name is proven when its last dependency is, so each edge is followed once (a 4,000-alias sum takes milliseconds) and a cycle is never proven.
- **`remember` is read through** (2026-12-08, third entry): Compose's `remember { … }` and `remember(keys…) { … }`, and `derivedStateOf { … }` (bare, under an import alias or fully qualified, never on a receiver) are judged by their lambda's last expression, as an initializer would be, also as a `by` delegate and through `.value`; locals declared in the lambda are ordinary bindings. So `remember { RoundedCornerShape(DsRadius.md) }` passes, `remember { RoundedCornerShape(12.dp) }` leaves `12.dp` to `DsRawValue` alone, and `remember { brandGap() }` or a foreign `remember` is flagged. `mutableStateOf(x)` is not read through, with or without `remember` (its value can be set to anything), so `val g by remember { mutableStateOf(DsSpace.a) }` stays flagged, as it was.
- **Second review of PR #98** (2026-12-08, fourth entry):
  - Destructured parameters are runtime values: `rows.forEach { (gap, title) -> … }`, `items(list) { (a, b) -> … }` and `for ((a, b) in rows)` pass; a destructured local `val (a, b) = x` is judged by `x`, as `val a = x` would be (a parameter passes, `loadPair()` is flagged).
  - `Owner.x` is judged by `Owner`'s own `x`, not by every `x` in the file: each class member is proven on its own, so `Card.gap` passes beside a `Debug.gap` that is flagged, and `Outer.Inner.gap` walks nested objects (a companion's members are its class's). This replaces the second entry's resolution of `Owner.x`; an unqualified name keeps the file-wide rule.
  - Receivers follow Task 14's "lower-case receiver is a package only on evidence" ruling, which `Names.kt` applies to both rules.
  - Hand-over: at a numeric site `DsTokenUse` asks `DsRawValue`'s alias tracing first and says nothing when it owns the argument, whatever other declarations of that name the file holds (one finding, at the literal). The tracing reads through `remember`/`derivedStateOf` with the same extraction, so `val percent = remember { 50 }; RoundedCornerShape(percent)` and `RoundedCornerShape(remember { 50 })` report `50` once.
  - The calculation of `remember` and `derivedStateOf` is the argument named `calculation`, else the trailing lambda, else the last positional lambda; when none can be read (`remember(key, calc)` with a function value) the call is opaque and flagged as an unknown value, never accepted.
  - `androidx.compose.ui.graphics.SolidColor(…)` written with its package is Compose's, as the bare and imported forms are.
  - Cost: the syntax pre-check walks the tree in a loop (Task 12); an alias chain's cycle check uses a set (20,000 aliases: about 0.4-0.8 s for parse and both rules); bindings stay indexed by name, since files of 2,000 composables that repeat `modifier` or a parameter named `Modifier` take about 0.1 s per analyzer.
- **Bare pixel amounts** (2026-12-25, issue #165). Two positions take a number of pixels, which is no design unit, so no rule judged them. Both rules now read them through one shared list of sites and one shared reading (`PixelAmounts.kt`, the first part of the shared classification #102 asks for): `DsRawValue` reports a number at its literal, `DsTokenUse` any other value that is no token, so each is reported once.
  - **A stroke's width**: `Stroke(width = …)` wherever it is built, and the `strokeWidth` of `drawLine` and `drawPoints`, the only calls of `DrawScope` that take one. A token passes through `toPx()`, also inside `with(density) { … }` and through `toInt()`, `roundToInt()`, `maxOf`, `coerceAtLeast` and the like, whose operands are judged one by one; `Stroke.HairlineWidth`, zero and a plain runtime value (a parameter) pass, the last with a factor or divisor too (`line * 2`). `let` and `run` are followed on the drawing's size (`size.let { it.minDimension / 12f }`), `let` on a plain runtime value too (`line?.let { it.toPx() }`), and `run` on a density; on anything else they are an unknown value. A density only converts units, so every bare number in a product with one is an amount (`2f * density.density`). A lower bound of one pixel, written in its place, passes: `coerceAtLeast(1f)`, `maxOf(1f, …)`, `coerceIn(1f, …)`.
  - **A draw style** (`style = outline`) is judged where its `Stroke(…)` is built, through `val`s, branches, `remember { … }` and `with(density) { … }`.
  - **A share of the drawing's own size passes there, and only there**: `size.…`, `center`, `drawContext.size` and what the file derives from them, or a token, with other values only as factors (`size.minDimension / 12`), because no token can replace it. A number that is added is reported (`size.minDimension / 12 + 2f`), also one added to a token's number (`(DsBorder.width.value + 2f) * density`), and so is a calculation that starts from neither (`2f * density`). The nearest receiver the file shows decides whose `size` it is: a lambda that draws or an extension on `DrawScope` gives the drawing's; a local, a class's own member, or an extension on another type gives another. The `size` of such an extension's receiver (`fun LayoutCoordinates.ring()`) is a runtime value, as `this.size` is. The lambda of a function the file does not explain may draw, so a `size` there passes. Of a `Size(…)` or `Offset(…)` the file builds, the component that is read is judged; where a member is no component (`box.minDimension`), nothing is, and one under an operation (`box * 2f`) is an unknown value. A value made of more than 50,000 expressions is one too, so no input makes the rules run on. Elsewhere a calculation stays an unknown value (`RoundedCornerShape(size.height / 2)`).
  - **A `WindowInsets(…)` the app builds**: every argument, at the construction, wherever the object goes. Tokens, system insets (AndroidX's `insets.getInsets(…).top` too, when the type of `insets` is written as `WindowInsetsCompat`), zero and a plain runtime value (`fun topOnly(top: Int) = WindowInsets(top = top)`) pass. `WindowInsets(top = 24).asPaddingValues()` in a padding was `DsTokenUse`'s finding on the whole read; it is now `DsRawValue`'s, at the `24`, and one built from tokens passes there too.
  - **Only Compose's own names**: `Stroke` and `WindowInsets` must be imported (an alias or a star import counts) or written with their package, and not declared in the file; a bare one without an import is the project's. Unnamed arguments of `drawLine` and `drawPoints` are read when an `Offset` or a `PointMode` shows that the call is `DrawScope`'s, since `nativeCanvas.drawLine(x0, y0, x1, y1, paint)` has a coordinate in that place.
  - **The file's own shapes**: a call to a same-file function with an expression body that gives a shape is judged by that body and its arguments, and a same-file class or object that implements `Shape` draws by code, as `GenericShape { … }` does; one that delegates (`Shape by …`) is judged by its delegate. Of the defaults, only those of the parameters the call leaves out count; where the file overloads the name, all of them do. A number handed to either keeps the call an unknown value. A shape function of another file cannot be read and stays one.

- [ ] **Step 1: Write the failing tests**

Settings: registry `{DsColor.textDefault, DsSpace.inlineMd, DsRadius.control, DsTypography.bodyMd, DsColor.is}` (bare names, as Task 8 writes them), alias `{MaterialTheme.colorScheme.primary}`.
- `allows` → `[]` for:
  - `Modifier.padding(DsSpace.inlineMd)` and `Modifier.padding(horizontal = DsSpace.inlineMd)`
  - `val gap = DsSpace.inlineMd; Modifier.padding(gap)`
  - `fun X(gap: Dp) { Modifier.padding(gap) }`
  - `Text(t, color = MaterialTheme.colorScheme.primary)`
  - ``Modifier.background(DsColor.`is`)``
  - `Modifier.padding(if (c) DsSpace.inlineMd else 0.dp)`
  - `val c by animateColorAsState(DsColor.textDefault); Text(t, color = c)`
  - `Button(onClick = {}, shape = RoundedCornerShape(DsRadius.control))`
  - `Modifier.clip(RoundedCornerShape(DsRadius.control))` and `LazyColumn(contentPadding = PaddingValues(DsSpace.inlineMd)) {}`
- `flags` gives exactly `["DsSpace.unknownGap","MaterialTheme.colorScheme.tertiary","brandColor()","g","DsRadius.unknown"]` for:
  - `Modifier.padding(DsSpace.unknownGap)`
  - `Text(t, color = MaterialTheme.colorScheme.tertiary)`
  - `Modifier.background(brandColor())`
  - `val g = other.gap; Modifier.padding(g)`
  - `Modifier.clip(RoundedCornerShape(DsRadius.unknown))` (the violation is the inner argument, not the call)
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
  - the first positional argument or `text =` of `TEXT_CALLS`: `Text`, `BasicText`, `AnnotatedString`, `append` inside `buildAnnotatedString`, `showSnackbar`; for `makeText`, whose first argument is the `Context`, the second positional argument or `text =`;
  - named `contentDescription`, `onClickLabel` and `stateDescription`, plus String-valued `label`, `placeholder` and `title`;
  - assignments to `contentDescription`, `stateDescription` and `paneTitle` inside `semantics { }`.
- A string template at a sink is a violation when its literal entries, concatenated, contain a Unicode letter (`\p{L}`).
- Calls to `stringResource` or `pluralStringResource`, non-literal expressions, and `testTag` are never flagged.

**Rulings (2026-12-08)**, from the closest Task 12 rulings and the review of Task 12:
- **Nothing in a file with a syntax error**, as `DsRawValue`.
- **A literal is judged where it reaches the sink unchanged**: through parentheses (reported as written, `("Hello")`), and in each branch of an `if`, `when` or `?:` and each operand of a `+` (`Text(name ?: "Unknown")` flags `"Unknown"`, `Text("Total: " + n)` flags `"Total: "`). Every other non-literal (names, calls such as `"%.1f".format(x)`) is never judged. Escapes are decoded before the letter test (`"\u00e9"` has one).
- **Preview functions are left alone**: a function annotated with an annotation whose name contains `Preview` (`@Preview`, `@PreviewLightDark`, a multipreview `@ThemePreviews`) shows sample input.
- **The text calls are Compose's**: a qualified `Text`/`BasicText`/`AnnotatedString`/`CustomAccessibilityAction` counts only under an `androidx.` package (Compose or Glance), and a bare one only when the file does not import that name from another package. `makeText` counts only on `Toast` (bare, imported or `android.widget.Toast`), `append` only bare or on `this` inside a `buildAnnotatedString { }` lambda (nested `withStyle { }` lambdas included; `StringBuilder().append` and `buildString { append(…) }` are not text), and `showSnackbar` on any receiver.
- **More sinks of the same kind**: `showSnackbar`'s `message` and `actionLabel` (first and second positional, or named; it has no `text` parameter), `CustomAccessibilityAction`'s label (first positional or `label =`), and `clearAndSetSemantics { }` like `semantics { }`; an unlabelled `this.contentDescription =` counts as `contentDescription =`.
- **Text parameters on any call** (`label`, `placeholder`, `title`, …) are judged by their value: a string literal is flagged, a slot lambda (`label = { Text(…) }`) is judged inside.
- **Animation labels are not text** (2026-12-08): the `label` of Compose's animation and transition functions (`animate*AsState`, `updateTransition`, `rememberTransition`, `createChildTransition`, `rememberInfiniteTransition`, `Transition`/`InfiniteTransition.animate*`, `AnimatedContent`, `AnimatedVisibility`, `Crossfade`, `Animatable`) names the animation in the inspector and is never judged. They are recognised by name as the file's imports resolve it (an alias included), by an `androidx.compose.animation…` qualifier, or as a call on a value (`transition.animateFloat`); an import or package qualifier from elsewhere makes it another function, whose `label` stays judged.
- **`title`/`label` on calls that are not UI stay judged** (2026-12-08): without types, a data class or analytics event built with `title = "…"` cannot be told apart from a composable such as `SettingsRow(title = "…")`, and a literal there is far more often copy the user reads. Such a call is flagged; the user suppresses it with a reason (`// izzy-ds: analytics event name`) or moves the value to a constant passed by name.
- **Callees are read as resolved** (2026-12-08, second entry; review of PR #98), through the shared `Names.kt` (see Task 13): `androidx.compose.material3.Text("…")` is judged even when the file imports something else as `Text`; a parameter or local named `Text` is that binding, not a sink; an aliased `@Preview` (`import …Preview as P`) still marks a preview; `makeText` imported directly (`import android.widget.Toast.makeText as toast`) is the Toast sink; `showSnackbar` counts on an implicit receiver too (`fun SnackbarHostState.f() = showSnackbar("…")`).
- **Animation labels by resolved name** (2026-12-08, second entry): `state.transition.animateFloat(label = …)` is a call on a value (its root is a parameter) and is not judged; an aliased Compose import is not judged; an explicit import of another `animateFloat` makes `chart.animateFloat(label = "…")` judged.
- **The implicit receiver follows Kotlin's scopes** (2026-12-08, second entry). A lambda without a receiver of its own keeps the outer one: the stdlib's `let`, `also`, `takeIf`, `takeUnless`, `repeat`, `forEach`, `forEachIndexed`, `onEach`, `map`, `mapIndexed`. Any other lambda may bring its own (`apply`, `with`, `run`, `buildString`), so the outer receiver is not assumed past it. So `semantics { x?.let { paneTitle = "…" } }` is judged; `semantics { var paneTitle = ""; paneTitle = "…" }` is a local, not judged; `semantics` under an import alias is the builder. `append` is a sink when the nearest receiver-bringing lambda is `buildAnnotatedString` (resolved, an alias too), passing through `withStyle`/`withLink`/`withAnnotation`: `append` inside a nested `buildString { }` is not text.
- **A lower-case receiver is a package only on evidence** (2026-12-08, fourth entry; second review of PR #98). Capitalisation alone proves nothing: a lower-case multi-segment receiver is a package when it starts with the file's own package or the package of one of its imports (star imports included), or when an upper-case name follows it, as in a qualified name (`androidx.compose.material3.Text(…)`); otherwise it is a value, and a `?.` chain is always a value. So `inheritedState.snackbarHostState.showSnackbar("Saved")` and `ui?.host?.showSnackbar("Saved")` are judged, `inheritedTransition.animateFloat(label = …)` is not, and `com.example.anim.animateFloatAsState(1f, label = "Speed")` with no import from that package stays judged: `animate*AsState`, `updateTransition`, `rememberTransition` and `rememberInfiniteTransition` are top-level functions, never called on a value.

- [ ] **Step 1: Write the failing tests**

- `flags` gives exactly these 10 (`// test input`):
  - `Toast.makeText(ctx, "Saved", Toast.LENGTH_SHORT)`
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
- Test: `test/integration/android/detekt-cli.int.test.ts`, fixtures `test/fixtures/android/source-repo/{Bad.kt,Suppressed.kt,NoModifier.kt,tokens-dist/android/kotlin/…/DsSpace.kt}` (`Broken.kt` comes with Task 16, whose v2 engine it needs)

**Order:** needs Task 17 merged (Stream C: `native/android/kit/kit-files.json`) and Plan 3 Task 20 on main (`scripts/write-native-manifest.mjs`).

**Interfaces:**
- Consumes: Tasks 12–14; Task 8 `runAndroidSource`; Task 7 tools; Task 17 `native/android/kit/kit-files.json`; Plan 0 `NativeManifest`; Plan 3 Task 20's `scripts/write-native-manifest.mjs`.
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
    4. copy the files matched by `native/android/kit/kit-files.json` to `native-dist/android/kit/`. The manifest then covers them, which is what Task 11's `create.source` points at. A missing `kit-files.json` is an error naming the file, never a skipped step, so a release can't ship without the kit;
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

> **2026-12-08 (review S01 of PR #108): each engine reports every file it analysed.** detekt's SARIF lists no analysed files, and 1.23.8's driver rule list is fixed whatever plugins ran (2.0.0-alpha.6 lists the rules it loaded). So the wrapper must make the engine report every file it analysed: prove on the real engine one of (a) a `FileProcessListener` in the rules JAR that writes the list of files to a path the stage passes in its yml, or (b) one notification per file inside the SARIF report. `source.ts` then turns a requested file the list lacks into an `error`. Until then a file is `pass` when its chunk's report has the engine's shape and holds no finding for it.

> **2026-12-08 (Tasks 15 and 16 as built, android-detekt):**
> - **The script** is `scripts/build-native-android.mjs`, run as `npm run build:native:android` (main names the iOS one `build:native:ios`), not `scripts/native-android.mjs` / `npm run native:android`; line 227 and Tasks 26 and 27 now say so. It follows the iOS script's two reviews (PR #111): it proves the repository root (the folder above it, the top of a git work tree that tracks it, no link at `native-dist`, `native-dist/android` or any folder it builds in), removes `native-dist/android` before it builds and again when any later step fails (exiting with that step's status), deletes the old JARs before Gradle runs, copies only git-tracked regular files matched by `kit-files.json` (a tracked link is refused), runs Gradle with `--no-daemon` and `JAVA_HOME` (required), and with `--no-manifest` writes nothing outside `native-dist/android/` but Gradle's build state. Its guards run in temp checkouts with stand-in tools (`test/scripts/build-native-android.test.ts`); the real build is opt-in (`IZZY_DS_ANDROID_E2E=1`, `test/scripts/build-native-android.e2e.test.ts`) and proves the same digests from two builds and from a second checkout at another path.
> - **The analysed-files list (review S01 of PR #108), contract (a):** each rules JAR ships a `FileProcessListener` service (`AnalysedFilesListener`, id `IzzyDsAnalysedFiles`) beside the rule set. Each kit rule marks the file it is given (1.23.8: in `visitCondition`, when active and not path-filtered; 2.0.0-alpha.6: when the engine builds the rule for that file, between the listener's `onProcess` and `onProcessComplete` on one thread), the listener marks the file finished in `onProcessComplete` (both engines end the run before it when a rule throws), and `onFinish` writes `{"version":1,"engine":"detekt-v1"|"detekt-v2","rules":["DsTokenUse","DsRawValue","DsHardcodedText","DsUnparsableSource"],"files":[<absolute paths>]}` atomically to `IzzyDs.analysedFilesReport`. A file-level `@Suppress` still lists the file (the stage reports the marker). The listener throws from its init when the path is not set, so detekt exits 1. Option (b) is impossible: neither engine's SARIF writer emits notifications. `renderDetektYaml` takes the list path as a fifth argument and sets `processors.active: true`; the stage writes one yml per chunk (`detekt-<engine>-<nnnn>.yml`) naming `<engine>-<nnnn>.files.json` in the run's own folder, reads the list as tool output (at most 16 MiB, a strict schema, each path resolved by real path through `src/check/tool-paths.ts`), and makes a requested file the list lacks an `error`, a listed file that was not requested an error for the chunk, and a missing or malformed list an error for every file of the chunk.
> - **Real-tool tests** follow main, not `test/integration/android/` behind `IZZY_DS_ANDROID_INTEGRATION=1`: `test/adapters/android/detekt.real.test.ts` (this task's `detekt-cli.int.test.ts` and Task 16's `routing.int.test.ts` in one file) runs when a JDK 21, the fetched tools and the built, manifest-verified JARs are there, and is skipped with the reason in its title otherwise. Fixtures: `test/fixtures/android/source-repo/` (also `Clean.kt`, and a project `detekt.yml` and `config/detekt/detekt.yml` that would switch the kit off if detekt read them).
> - **compose-rules 0.4.24 on 1.23.8 stays** (state of main); the 0.4.28 fallback paragraph above is out of date.
> - The rules JAR's default `config/config.yml` declares `analysedFilesReport`; a JAR whose config lacks it makes both engines refuse the stage's yml (exit 3, "Property 'IzzyDs>analysedFilesReport' is misspelled or does not exist").
>
> **2026-12-15 (review codex-1 of PR #123): the list contract as it is now.** This replaces the note above where they differ.
> - A kit rule marks a file at the end of its own visit of it, once its analyzer ran and its findings were converted. A rule detekt does not run on a file (inactive, path-filtered, kept off by a file-level suppression) never marks it, and neither does a rule that throws. The 2.0.0-alpha.6 ThreadLocal is gone.
> - A file is listed when all four kit rules finished it and `onProcessComplete` ran for it.
> - `rules` lists the kit rules detekt built in this run (each registers when built; the listener's `onStart` clears what came before), in the rule set's order. A JAR whose rule set does not load writes `"rules":[]`, which the stage's schema refuses.
> - The stage's answer for a requested file the list lacks: `fail` when the file's own `@file:` suppression names a kit id (`kitFileSuppressions`), with its markers and findings; otherwise `error`, with its validated findings. It is never `pass`.
> - A missing or malformed list is an `error` for every file of the chunk, and each keeps its validated findings.
> - A chunk whose yml cannot be written is that chunk's error.
> - The list is read through the capped reader (`readBytesCapped`).
> - `DsTokenUse`'s `registrySymbols` and `aliasSymbols` must be lists of strings (absent: empty). Anything else fails the run on both engines with a message naming the key.
> - The build script also refuses a linked invocation `scripts` folder, links at Gradle's state paths (`.gradle`, `.kotlin`, `build`, each module's `build`), a `kit-files.json` that is untracked, a link, or does not ship itself, and a `JAVA_HOME` whose `bin/java` is not executable or does not report compat.json's `tools.java`. It selects kit files with the kit reader's rule (`path.posix.matchesGlob`, so `**` takes no dot entry).
> - The real suites skip only when nothing is provisioned. Present artifacts that fail their check fail the suite.

### Task 16: detekt 2.0.0-alpha.6 wrappers, the v2 JAR and engine-routing integration

**Files:**
- Create: `native/android/rules-core/psi-intellij/agency/izzy/ds/rules/psi/Psi.kt`
- Create: `native/android/detekt-v2/build.gradle.kts`, `native/android/detekt-v2/src/main/kotlin/agency/izzy/ds/detekt2/{IzzyDsRuleSetProvider.kt,IzzyDsRules.kt}`
- Create: `native/android/detekt-v2/src/main/resources/META-INF/services/dev.detekt.api.RuleSetProvider`, `native/android/detekt-v2/src/main/resources/config/config.yml`, `native/android/detekt-v2/src/test/kotlin/agency/izzy/ds/rules/TestPsi.kt`
- Modify: `native/android/settings.gradle.kts` (include `:detekt-v2`), `scripts/native-android.mjs` (also `:detekt-v2:jar`)
- Test: `native/android/detekt-v2/src/test/kotlin/agency/izzy/ds/detekt2/IzzyDsRulesV2Test.kt`, `test/integration/android/routing.int.test.ts`, fixtures `test/fixtures/android/source-repo/{Modern.kt,Broken.kt}`

**Interfaces:**
- Consumes: `rules-core` (Tasks 12–14); detekt 2.0.0-alpha.6 API, verified from its sources jars:
  - `open class Rule(val config: Config, val description: String, val url: URI? = null)` with `report(Finding)`;
  - `class Finding(entity: Entity, message: String, references: List<Entity> = emptyList(), suppressReasons: List<String> = emptyList())`;
  - `Entity.from(element: com.intellij.psi.PsiElement)`;
  - `interface RuleSetProvider { val ruleSetId: RuleSetId; fun instance(): RuleSet }`;
  - `class RuleSet(val id: RuleSetId, val rules: Map<RuleName, (Config) -> Rule>)`, built here through its companion `RuleSet(id, listOf(::DsTokenUse, ::DsRawValue, ::DsHardcodedText, ::DsUnparsableSource))`, which keys each factory by `Rule.ruleName` (the class's simple name, so the class names are the rule ids); re-read from `detekt-api-2.0.0-alpha.6-sources.jar` `RuleSet.kt` on 2026-10-27;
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
  - with `composeRules: true`, `Modern.kt`'s unit (detail `engine: detekt 2.0.0-alpha.6`) has an `android/compose-rules.ModifierMissing` finding, which only compose-rules 0.6.8 loaded into v2 can produce.

  `Modern.kt` uses Kotlin 2.2 guard conditions (`when (x) { is String if x.isNotEmpty() -> … }`), one raw `13.dp`, and `@Composable fun ModernNoModifier() { Text(text = stringResource(R.string.x)) }` (all `// test input`).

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

> **2026-12-08 (review S01 of PR #108):** the same as the Task 15 note, for the 2.0.0-alpha.6 wrapper: the engine must report every file it analysed, through the same contract, and the stage treats a requested file the list lacks as an `error`.

> **2026-12-08 (Task 16 as built, android-detekt):** `Modern.kt` uses Kotlin 2.2 **context parameters** (`context(logger: Logger) fun log()`): detekt 1.23.8 parses guard conditions and multi-dollar interpolation (real run, ledger `evidence/probe-v2-syntax`), and reports only context parameters as `DsUnparsableSource`. detekt-test and detekt-test-utils 2.0.0-alpha.6 declare no JUnit in their POMs, so `:detekt-v2` uses the catalog's JUnit Jupiter 5.10.2, as `:detekt-v1` does. 2.0.0-alpha.6's `RuleSet(id, list)` builds each rule once with `Config.empty` to read its name; the rules mark a file only while the listener holds one on that thread, so that build marks nothing.

> **2026-12-15 (review codex-1 of PR #123):** the Task 15 note of this date applies to the 2.0.0-alpha.6 wrapper too. Its rules mark a file at the end of `visit` and register when built, and the build before `onStart` (for the rule's metadata) does not count. Position parity is now proven on one source: the raw SARIF rule, marker, line and column of `Bad.kt`, `Broken.kt`, `NoModifier.kt` and `Clean.kt` are equal on both engines.

### Task 17: Kit Gradle plugin and gallery sources

> **2026-12-08 (review of PR #112): the plugin's modes as built.** They replace the always-on wiring this task describes.
> - **Ordinary build** (no izzy-ds property): the generated tokens on every variant; the gallery's API, activity, resources and `activity-compose` on debug; the `izzyDs` extension, `izzyDsDiagnostics` and the detekt wiring. No Roborazzi, preview tests, test dependencies, test source sets, runner argument, `Test` task change or Lint change.
> - **JVM run** (`-Pizzyds.run=<id>`): Roborazzi, preview tests, Robolectric with resources, the test libraries and sources and the run properties, for the debug unit test only, which is never up to date or cached. `pseudoLocales` is set on debug only in a run.
> - **Emulator run** (`-Pandroid.testInstrumentationRunnerArguments.izzyds.run=<id>`): the androidTest libraries, sources, assets and test-storage argument, for debug only.
> - **Lint audit** (`-Pizzyds.lint=true`, with `izzyds.lintChecks`, `izzyds.lintOut`, `izzyds.composeLints`): the requested ids are checked whatever the module set, and only a report of this invocation is exported.
> - **Records:** a run with `-Pizzyds.out` writes `<izzyds.out>/<izzyds.run>/module.json` (`version`, `run`, `module`, `projectDir`, `buildDir`); an export writes `<izzyds.lintOut>.run.json` (`version`, `module`, `variant`, `checks`, `composeLints`). The exported report holds absolute paths.
> - **Android Gradle plugin:** 9.2.0 or a later 9.x, checked when the plugin is applied.
> - **Roborazzi:** the kit only prefers its version, so a project that declares Roborazzi keeps its own. A project that already uses Roborazzi must be on at least the kit's version for rendered runs; a run on an older one fails before any task, naming both versions and the line to change.
> - **Task 22 ships the tester** (`IzzyDsPreviewTester`) a run's generated preview tests name; from then an unfiltered `testDebugUnitTest -Pizzyds.run=<id>` on the fixture must pass.

> **2026-12-08 (second review of PR #112, K01): where Task 11 may request the kit.**
> - The install requests `agency.izzy.ds.android` only in the `plugins {}` of each module that uses it, never in a parent project, not even with `apply false`. The kit's Roborazzi is on the classpath of whatever project requests it, and Gradle then refuses a child's versioned Roborazzi request in an ordinary build.
> - Gradle's error names Roborazzi and never izzy-ds, so Task 11's install check must find the kit's id requested in a build file of a project that has child projects and say so with the fix, before a developer meets Gradle's message.
> - Where the application is the root project and has child modules, the fix is to declare Roborazzi at that root (`id("io.github.takahirom.roborazzi") version "<theirs>" apply false`) and drop the version from the children's requests.
>
> **2026-12-08 (second review of PR #112, K03 and K08): the Lint audit.** In an audit the variant's Lint report task always runs, and `izzyDsLintClean<Variant>` removes an earlier export and its record before the variant's build and Lint analysis.

> **2026-12-08 (from Task 9, review 1 of PR #113): the run record.** The plugin writes `<izzyds.out>/<izzyds.run>/module.json`, `{ "version": 1, "run", "module", "projectDir", "buildDir" }`. `module` is the Gradle path; `projectDir` is `Project.projectDir` and `buildDir` is `Project.layout.buildDirectory`, both absolute. It writes the record from a task that runs before the tests, in both run modes: before the unit-test task of `compareRoborazzi<Variant>`, and before `connected<Variant>AndroidTest`. The stage now passes `-Pizzyds.out` and `-Pizzyds.run` to the emulator run too. It removes the JVM run's record before that run and requires a fresh one after it. Unknown keys are refused, and both folders must resolve inside the repository. A run without the record is an error.

> **2026-12-26 (from #178, PR #236): which task writes the run record.** Every variant and engine writes the one `module.json`, so only the task named by `-Pizzyds.record=<task path>` writes it (`<module>:izzyDsRunRecord<Variant>UnitTest` or `…AndroidTest`, as the stage passes it). A run without the property writes no record.

> **2026-12-08 (from Task 9):** On the variant's unit-test task, the plugin must declare `inputs.property(...)` for `izzyds.run`, `izzyds.out`, `izzyds.tier`, `izzyds.components`, `izzyds.brands` and `izzyds.a11y`, each read from the Gradle property of the same name (`-Pizzyds.run=…`). It must pass each to the test JVM as a system property of the same name. With `izzyds.run` as an input, a new run id always runs the tests, and the build cache never answers for it.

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
// {"pseudoLocales":{"debug":true},"includeAndroidResources":true,"lintBaseline":null,"lintCheckOnly":["HardcodedText"],"tokensDir":"…","roborazziPreviewTests":true,"robolectricSdk":35,"tester":"agency.izzy.ds.kit.IzzyDsPreviewTester"}

// injected debug sources (package agency.izzy.ds.kit)
@Retention(AnnotationRetention.RUNTIME) @Target(AnnotationTarget.FUNCTION) annotation class DsState(val component: String, val state: String)
class DsGalleryEntry(val component: String, val state: String, val content: @Composable () -> Unit)   // content calls DsTheme with the app's DsFonts and no brand/appearance arguments
interface DsGallery { val entries: List<DsGalleryEntry> }
typealias DsContentWrapper = @Composable (content: @Composable () -> Unit) -> Unit
class IzzyDsGalleryActivity : ComponentActivity() {   // extras "izzyds.component", "izzyds.state", "izzyds.brand", "izzyds.appearance"; meta-data "izzyds.gallery"
  companion object { @VisibleForTesting var contentWrapper: DsContentWrapper = { it() } }   // Task 24 sets the device configuration through it
}
// onCreate: finds the entry in the gallery object named by "izzyds.gallery", then
// setContent { contentWrapper { IzzyDsThemeBridge.Provide(brand, appearance) { Box(Modifier.semantics { testTagsAsResourceId = true }) { entry.content() } } } };
// an unknown component/state finishes the activity with a log line naming both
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
  - when the Gradle property `izzyds.lint` is `true`: `lint.baseline = null`, `lint.checkOnly` = the comma-separated ids in the Gradle property `izzyds.lintChecks` (default `HardcodedText`; Task 8 passes the compose-lints ids when that pack is on), and `lint.abortOnError = false`.
    > **2026-12-08 (Task 8):** the stage passes four Lint properties. Besides `izzyds.lint` and `izzyds.lintChecks`, the plugin must (a) make the selected variant's Lint task write its XML report to `izzyds.lintOut`, creating the parent folder, keeping Lint's absolute paths and not failing on findings; (b) when `izzyds.composeLints` is `true`, put the compose-lint-checks artifact on Lint's classpath. Without (b) Lint ignores the requested ids and every file looks clean.
    > **2026-12-08 (second review of PR #108, T03):** after the report, the plugin also writes `<izzyds.lintOut>.run.json`: `{"version":1,"module":"<Gradle path, e.g. :app>","variant":"<variant, e.g. debug>","checks":["<id>",…],"composeLints":true|false}`, with no other field, saying what it applied in that invocation (not what it was asked). The stage has already made the parent folder. Without the record, or when it differs from what was asked, the Lint invocation is an `error`.
- **Dependencies** (versions from the kit catalog):
  - `testImplementation`: roborazzi, roborazzi-compose, roborazzi-compose-preview-scanner-support, ComposablePreviewScanner `android`, robolectric, junit, ATF, plus Compose `ui-test-junit4` with no version (it comes from the app's Compose BOM);
  - `androidTestImplementation`: `ui-test-junit4`, `ui-test-junit4-accessibility`, androidx.test `runner` and `ext:junit`;
  - `androidTestUtil`: androidx.test `services:test-services` at the catalog's `androidx-test-services` version;
  - `debugImplementation`: `ui-test-manifest`.
- **Roborazzi:** applies `io.github.takahirom.roborazzi`, with `generateComposePreviewRobolectricTests { enable = true; packages = previewPackages; includePrivatePreviews = true; useScanOptionParametersInTester = true; testerQualifiedClassName = "agency.izzy.ds.kit.IzzyDsPreviewTester"; robolectricConfig.put("sdk", "[<robolectricSdk>]") }`. Without `useScanOptionParametersInTester` the 1.77.0 plugin rejects a custom tester with `includePrivatePreviews` (Corrections); Task 22's tester applies `options().scanOptions` itself.
- **Test properties:** `tasks.withType<Test>` passes every `izzyds.*` Gradle property, plus `izzyds.matrix` and `izzyds.screenshots`, as system properties.
- **detekt Gradle plugins:**
  - `withPlugin("io.gitlab.arturbosch.detekt")` adds `detektPlugins(files(<izzyds.detektRulesJarV1, default <izzyDs.packageDir>/node_modules/izzy-ds/native-dist/android/izzy-ds-detekt-rules-v1.jar>))`;
  - `withPlugin("dev.detekt")` adds the v2 JAR the same way;
  - if a detekt plugin is applied and neither the Gradle property nor `izzyDs.packageDir` is set, the build fails with a message naming `izzyDs.packageDir`. It never guesses a `node_modules` location.
- **Kit build:** `kotlin-dsl`, `compileOnly("com.android.tools.build:gradle-api:9.4.1")`, `implementation("io.github.takahirom.roborazzi:roborazzi-gradle-plugin:1.77.0")`, and TestKit for the tests.

> **2026-12-08 (android-kit): Task 17 as built.** (1) The plugin finds its injected `sources/` and the library coordinates through a resource the kit build generates from the catalog (`izzy-ds-kit.properties`: `kitDir` and `lib.<alias>`), so no version is written twice. (2) A missing or unset `tokensDir`, `renderMatrix` or `previewPackages`, or a `packageDir` that is not a folder, fails in `finalizeDsl` with a message naming the `izzyDs.` property and the izzy-ds command (`izzy-ds build` for the generated files). The plugin on a module with neither Android plugin fails naming both. (3) `robolectricConfig` keeps Roborazzi's default `qualifiers` (Pixel4a) and sets only `sdk`: `MapProperty.put` drops the convention's other entries and Gradle 9.7.1 has no `insert`. (4) The tester, `sources/shared` and `sources/androidTest` go to the debug variant's unit-test and androidTest sets only; the Roborazzi plugin still generates preview tests for every variant's unit tests, which find no tester outside debug (Task 22 decides). (5) Unversioned `ui-test-junit4` and `ui-test-junit4-accessibility` on `androidTestImplementation` resolve only when the app also has `androidTestImplementation(platform(<Compose BOM>))`, as Android Studio's Compose template does; the fixture has it, and Task 18's example needs it. (6) The fixtures apply AGP, KGP, the Compose compiler plugin and both detekt Gradle plugins without a version, from the kit build's `fixturePlugins` on TestKit's plugin classpath: a versioned `plugins { }` entry loads a second class loader that can't see AGP's classes. (7) `izzyDsDiagnostics` prints `pseudoLocales` for `debug` only, and `lintBaseline` and `tokensDir` relative to the module. (8) Nothing adds `compose-lint-checks` to `lintChecks`: with `composeLints` on, `-Pizzyds.lintChecks` names ids whose checks the app must bring itself.

> **2026-12-08 (android-kit): the Lint report path for the source stage.** With `-Pizzyds.lint=true`, `-Pizzyds.lintOut=<absolute file>` makes `lint<Variant>` finalized by `izzyDsLintReport<Variant>`, which copies the variant's `SingleArtifact.LINT_XML_REPORT` to that file (its declared output, so a new path runs it again); AGP 9.4.1 deprecates `lint.xmlOutput`, so the kit doesn't set it. The same run sets `absolutePaths = true` beside `checkOnly`, `baseline = null` and `abortOnError = false`. A relative `lintOut`, or one without `izzyds.lint=true`, fails the build naming the property; without `izzyds.lint=true` the kit changes nothing of Lint.

- [ ] **Step 1: Write the failing tests**

`IzzyDsAndroidPluginTest`, using `GradleRunner` with `withPluginClasspath()`:
- `minimal-app` (AGP 9.4.1, compileSdk 37):
  - `izzyDsDiagnostics -Pizzyds.lint=true` prints the JSON above;
  - with the fixture's `lint { baseline = file("lint-baseline.xml") }`, `-Pizzyds.lint=true` gives `"lintBaseline":null`, and without the property the path is kept;
  - `tasks --all` lists `compareRoborazziDebug`.
- `detekt-app` (`android.builtInKotlin=false`, `android.newDsl=false`, detekt plugin 1.23.8, `izzyDs { packageDir.set(layout.projectDirectory.dir("../web")) }`; turning built-in Kotlin off for the old detekt plugin is a fixture-only exception to "never apply `org.jetbrains.kotlin.android`"): `dependencies --configuration detektPlugins` contains `web/node_modules/izzy-ds/native-dist/android/izzy-ds-detekt-rules-v1.jar`. Without `packageDir`, the build fails naming `izzyDs.packageDir`.
- `detekt2-app` (`dev.detekt` 2.0.0-alpha.6, `packageDir` set to the project dir): `dependencies --configuration detektPlugins` contains `node_modules/izzy-ds/native-dist/android/izzy-ds-detekt-rules-v2.jar`.

`kit-catalog.test.ts`: `native/android/kit/gradle/libs.versions.toml` equals `renderKitCatalog(await loadCompat())`. With `UPDATE_KIT_CATALOG=1` it writes that file through `writeFileSafe` instead of asserting.

`IzzyDsAndroidPluginTest` also checks, on `minimal-app`, that `-Pizzyds.lint=true -Pizzyds.lintChecks=HardcodedText,ComposeM2Api` gives `lint.checkOnly` `[HardcodedText, ComposeM2Api]` (printed by `izzyDsDiagnostics` as `"lintCheckOnly"`), and that configuration succeeds with the Roborazzi settings above.

- [ ] **Step 2: Run them to verify they fail**

Run: `native/android/gradlew -p native/android/kit test && npx vitest run test/native/kit-catalog.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement as specified**

Generate the committed catalog with `UPDATE_KIT_CATALOG=1 npx vitest run test/native/kit-catalog.test.ts`; never edit it by hand. Then switch Task 11's install test from `kit-stub` to `native/android/kit`.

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

- **Services:** the curated 12 (IZZY, 2026-10-28), in site order, from `ai-training` (001) to `long-term-support` (016): 001 `ai-training`, 002 `agent-readiness-audit`, 003 `ai-security`, 004 `automatisation-ia-n8n`, 005 `ai-visibility-audit`, 006 `ai-integration`, 007 `product-engineering`, 008 `rescue-scale`, 009 `product-design`, 012 `fractional-cto`, 014 `branding`, 016 `long-term-support`. Left out: 010 `platform-infra`, 011 `web3`, 013 `due-diligence`, 015 `content-strategy`.
- `content-source.json` records the commit, the source files and the exact list of i18n keys used. That list contains no `caseStudies.*`, `testimonials.*` or `ticker.*` key.
- **Config `platforms.android`:**
  - `level` `strict`, `gaps` `[]`.
  - `source` `["android/app/src/main/**/*.kt","android/app/src/debug/**/*.kt","android/app/src/main/res/layout*/**/*.xml"]`.
  - `generated` `["tokens-dist/android/**"]`.
  - `components` `["android/app/src/main/kotlin/agency/izzy/ds/example/ui/components/*.kt"]`.
  - `galleries` `["android/app/src/debug/kotlin/agency/izzy/ds/example/gallery/<component>Previews.kt", "android/app/src/test/screenshots/**"]` (the second holds the goldens).
  - `translations` `["android/app/src/main/res/values*/strings*.xml"]`.
  - `options`: `gradleRoot` `android`. `brands` stays at its default, because IZZY ships its one brand.
- **Config `outputOptions.android`** is omitted, so every default applies:
  - `packageName` is `agency.izzy.ds.tokens`, and `brands` is every resolver brand;
  - `colorScheme`, `typography` and `shapes` stay `'auto'`. IZZY's tokens use the standard names, so Task 1's table maps every role to an IZZY token with that meaning. No role is hand-mapped and none is invented;
  - fonts aren't config: the generated `DsFonts` has `jetBrainsMono` and `spaceGrotesk`, which `ExampleFonts` supplies.
- **Gradle:**
  - root: `buildscript { dependencies { classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.4.21") } }`, plus `com.android.application` 9.4.1 and `org.jetbrains.kotlin.plugin.compose` 2.4.21;
  - settings: `pluginManagement { includeBuild("../.izzy-ds/android") }`;
  - app: namespace and applicationId `agency.izzy.ds.example`, SDK 37/37/26, `id("agency.izzy.ds.android")`, and `izzyDs { … }` pointing at `../../tokens-dist/android/…` (`androidDistDir` is `tokens-dist/android` for role `both`), with `packageDir` = `../../<config.packageDir>`.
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
- EN and FR `strings_services.xml` declare the same 24 names (12 services × 2).
- `content-source.json.keys` contains no key starting with `caseStudies.`, `testimonials.` or `ticker.`.
- `content-source.json.commit` is `b078e5c0d93ff3f1ab3dd4ccf4278a8d1e6ed1c7`.
- Each `res/font` file's SHA-256 equals the `examples/izzy/fonts/fonts.lock.json` entry of the file it was copied from.

`izzy-android-output.test.ts`, over the built `examples/izzy/tokens-dist/android/`:
- `izzy-ds-material-roles.json` maps `colorScheme.outline` → `color.border.control`, `colorScheme.surfaceContainerHigh` → `color.surface.raised`, `typography.displayLarge` → `typography.title`, and `shapes.medium` → `radius.surface`. This is the `'auto'` mapping of IZZY's names.
- Every value in it is a token in `examples/izzy/tokens-dist/registry.json`.
- `tokens-dist/android/kotlin/agency/izzy/ds/tokens/DsMaterialTheme.kt` declares `data class DsFonts(val jetBrainsMono: FontFamily, val spaceGrotesk: FontFamily)`. No file under `examples/izzy/tokens-dist/android/` contains `R.font.` or `agency.izzy.ds.example.R`.

`izzy-android-kit-sync.test.ts`: the assert mode, as above.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/examples/izzy-android-strings.test.ts test/examples/izzy-android-output.test.ts test/examples/izzy-android-kit-sync.test.ts`
Expected: FAIL.

- [ ] **Step 3: Generate and build**

1. `node examples/izzy/android/tools/copy-fonts.mjs`
2. `node examples/izzy/android/tools/extract-strings.mjs --source <izzy.agency checkout at b078e5c>`
3. Sync the kit copy.
4. `npm run build`, then `(cd examples/izzy && node ../../dist/cli/index.js build)`. This needs Task 11's adapter registration on the branch.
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
git add examples/izzy/android examples/izzy/.izzy-ds examples/izzy/tokens-dist test/examples
git commit -m "feat(example-android): scaffold the Compose example with real IZZY strings and fonts"
```

### Task 19: Spike — JVM rendering (pseudo-locales, RTL, ATF under Robolectric)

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
- Does JVM ATF see Compose nodes?

Whether `IzzyDsThemeBridge.Provide` changes the colours `DsTheme` resolves needs the app's gallery, so Task 21 answers it with the `bridge` capability test.

**Fallbacks:**
- Pseudo strings missing → set `PSEUDO_LOCALE_ENGINE = 'emulator'`. Task 24 then captures those configs, Task 9's emulator-engine branch reports them, and Task 4's matrix tests follow the constant with no edit.
- RTL missing → the Task 22 tester wraps RTL configs in `DeviceConfigurationOverride.LayoutDirection(Rtl)`.
- JVM ATF blind → `-Pizzyds.a11y=jvm` writes `a11y: null`, and the local `detail` says `unavailable`. CI's emulator stays the authority; record this as a deviation from §7.4.

- [ ] **Step 1: Write the capability tests** (they stay in the kit as regression tests; `@Config(sdk = [35])`, `@GraphicsMode(NATIVE)`)

- `enXa`: under `+en-rXA`, the canary (`getIdentifier("izzy_ds_pseudo_canary","string",packageName)`) differs from `"izzy-ds canary"` and is longer.
- `arXb`:
  - under `+ar-rXB`, the canary contains a char in U+200E–U+200F or U+202A–U+202E;
  - a composable sees `LocalLayoutDirection.current == Rtl`.
- `jvmAtf`: `Box(Modifier.size(30.dp).clickable {})` (`// test input`) → a `TouchTargetSizeCheck` `ERROR`.

- [ ] **Step 2: Run them in the example**

Run: sync the kit copy, then `examples/izzy/android/gradlew -p examples/izzy/android :app:testDebugUnitTest --tests 'agency.izzy.ds.kit.IzzyDsJvmCapabilityTest'`
Expected: each test PASSES, or FAILS in a way that selects its fallback.

- [ ] **Step 3: Apply the outcome**

- Keep the passing tests.
- Apply each failing test's fallback, and change that test to assert the fallback.
- If `PSEUDO_LOCALE_ENGINE` becomes `'emulator'`: Task 4's matrix tests already branch on it, Task 9's emulator-engine branch already covers it, and Task 22 Step 4's expected count is its `'emulator'` figure. No other task changes.
- Put the observed strings and the decision in the commit message.

- [ ] **Step 4: Re-run until every test passes**

Run: the Step 2 command, plus `npx vitest run test/adapters/android/matrix.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add native/android/kit/sources examples/izzy/.izzy-ds/android src/adapters/android/tokens/matrix.ts
git commit -m "spike(android): pin JVM pseudo-locale, RTL and ATF behaviour"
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
- Modify: `native/android/kit/sources/test/kotlin/agency/izzy/ds/kit/IzzyDsJvmCapabilityTest.kt` (Task 19's file: add the `bridge` test), then sync the kit copy
- Test: `examples/izzy/android/app/src/test/kotlin/agency/izzy/ds/example/ComponentContractTest.kt`

**Interfaces:**
- Consumes: the generated `DsTheme`, `Ds*`, `DsMatrix` and `IzzyDsThemeBridge` (Tasks 3–4); the kit's `DsState`, `DsGallery` and `rememberDsInteraction` (Task 17); Task 19's capability test class; Plan 4's `size.target.android`.
- Produces (the Spec column is the exact spec `name`, as `@DsState` and `izzy-ds attest` need it):

| Spec | Composable | Material control | Copy |
|---|---|---|---|
| Button | `DsButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, loading: Boolean = false, interactionSource: MutableInteractionSource? = null)` | `Button` | `newsletter_subscribe` |
| TextField | `DsTextField(value: String, onValueChange: (String) -> Unit, label: String, modifier: Modifier = Modifier, placeholder: String? = null, supportingText: String? = null, error: String? = null, enabled: Boolean = true)` | `OutlinedTextField` | `newsletter_email_label`, `newsletter_email_placeholder`, `newsletter_note`, `newsletter_error` |
| Card | `DsCard(title: String, subtitle: String, modifier: Modifier = Modifier)` | `Card` (not clickable) | first `serviceCatalog` entry |
| Navigation | `DsTopBar(title: String, language: String, onLanguageChange: (String) -> Unit, modifier: Modifier = Modifier)` | `TopAppBar` + `SingleChoiceSegmentedButtonRow` (EN/FR; labels `nav_switch_to_*`) | `capabilities_section_label`, `lang_option_*` |
| EmptyState | `DsEmptyState(title: String, message: String, action: String?, onAction: () -> Unit, modifier: Modifier = Modifier)` | `Text` + `DsButton` | `not_found_*` |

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

`IzzyDsJvmCapabilityTest.bridge` (kit, moved here from Task 19 because it needs a gallery; `@Config(sdk = [35])`, `@GraphicsMode(NATIVE)`):
- The first entry of the gallery named in the `izzyds.gallery` meta-data is the app's content, so it supplies the app's own `DsFonts`. Captured with `captureToImage()` inside `IzzyDsThemeBridge.Provide(<matrix default brand>, "light") { entry.content() }`, its pixels differ from the capture under `"dark"`. The kit never calls the generated `DsTheme` itself.
- With an empty gallery (a freshly installed `AppGallery`), the test is skipped through `Assume`, so the kit's regression tests never fail a user's build for lack of entries.
- If the pixels don't differ, that is a generator bug: fix Task 3, never work around it.

- [ ] **Step 2: Run them to verify they fail**

Run: sync the kit copy, then `examples/izzy/android/gradlew -p examples/izzy/android :app:testDebugUnitTest --tests '*ComponentContractTest*' --tests 'agency.izzy.ds.kit.IzzyDsJvmCapabilityTest'`
Expected: FAIL (`ComponentContractTest`, and `bridge` until the gallery has entries).

- [ ] **Step 3: Implement the components, previews, gallery and spec keys**

Write the components, then set `platforms`, `implementations.android` and `tokens.android` (the printed usage, above) in each spec. These edits stale the five specs' attestations; Task 26 re-attests them.

- [ ] **Step 4: Run them, then the source and spec stages outside CI**

The attestations are stale until Task 26, so the exit-0 run is limited to the source stage, and the spec stage is checked by its findings. The rendered stage needs Task 22's preview tester, so Task 22 Step 4 runs it.

Run: the Step 2 command, then `(cd examples/izzy && node ../../dist/cli/index.js check --platform android --tier pr --stage source); echo $?`, then `(cd examples/izzy && node ../../dist/cli/index.js check --platform android --tier pr --stage spec --json)`
Expected:
- PASS, including `bridge`, and the source check exits 0;
- the source and Lint units `pass`;
- the spec run has no `android/*` or `core/spec-*` finding (so every `tokens.android` matches its implementation's usage), and every other finding is a `core/attestation-stale` that Task 26's re-attestation clears.

- [ ] **Step 5: Commit**

```bash
git add examples/izzy/android/app/src examples/izzy/specs/components examples/izzy/specs/patterns/empty-state.md native/android/kit/sources examples/izzy/.izzy-ds/android
git commit -m "feat(example-android): add the five components, their previews and gallery"
```

### Task 22: Kit JVM preview tester

> **2026-12-22 (Task 11's shared step, the owner's ruling):** until the tester ships, the rendered stage of a Compose app is one blocking not-run (`android:rendered:jvm`), so a plain `check` exits 1 and the readers' texts say that done means `npx izzy-ds check --stage freshness spec source`. This task removes that Compose exception in the same commit as the texts: `skills/izzy-ds/SKILL.md` (the opening paragraph), `skills/izzy-ds/playbooks/init.md`, `adopt.md` and `new-component.md` (its **In a Jetpack Compose app** and the Compose sentence under the definition of done), `templates/agents/agents-block.md` (the same sentence under its done list), the plugin's copy (`npm run sync:plugin-skill`), and the Compose rule and `COMPOSE_DONE` test in `test/repo/skill.test.ts`.

> **2026-12-08 (review of PR #112):** the tester ships with this task, and from then an unfiltered `testDebugUnitTest -Pizzyds.run=<id>` on the kit's fixture must pass (its tests filter to their own class today, because the tester does not exist yet). Preview tests and the tester exist only in a JVM run (Task 17's note). Robolectric 4.17 has no `getActivityInfo(ComponentName, ComponentInfoFlags)`, so the gallery activity calls the `Int` overload; keep it, the tester runs that activity.

> **2026-12-08 (review 2 of PR #113):** the stage now walks every PNG chunk (an `IDAT` with data is required, nothing after `IEND`); `component`, `state` and `matrixKey` in results, plans and the gallery must be well-formed Unicode without NUL; an `unchanged` golden must be outside the run folder (the capture or a link to it is an error); the run record's `projectDir` and `buildDir` must exist as folders when the run ends.

> **2026-12-08 (review 1 of PR #113; the format is `test/fixtures/android/rendered/example/README.md`): format changes, still `version: 1`.**
> - **Result fields.** Each result has `a11yCompleted` (boolean) and `a11yChecksRun` (integer ≥ 0), both `null` exactly when `a11y` is. `component`, `state` and `matrixKey` hold no NUL.
> - **File names.** A result goes at `results/<h>.json`: `<h>` is the first 16 lowercase hex digits of SHA-256 over the UTF-8 of `component` NUL `state` NUL `matrixKey`. Example: `results/2dd75bcc82680353.json`. Any other place is an error for the unit. The PNG goes anywhere in the run folder (suggested: `screenshots/<h>.png`).
> - **Screenshots.** The PNG must be whole: signature, `IHDR` first with non-zero size, `IEND` last, at most 16 MiB.
> - **Roborazzi paths.** Every Roborazzi path given must lie in the repository. `unchanged` needs its `golden`.
> - **Gallery.** `gallery-<uuid>.json` is required after a completed run; an empty `entries` is valid.
> - **Provenance.** Only files naming this run are read, from the folder the stage made; modification times are not read.
> - **Run record and budget.** The run record comes from Task 17. A run's files fall under a read budget, so write nothing but the plan, the gallery, one result and one PNG per unit.

> **2026-12-08 (from Task 9; the format is `test/fixtures/android/rendered/example/README.md`):**
> - **Where the files go.** The tester writes everything under `<izzyds.out>/<izzyds.run>/`: `planned-<uuid>.json` when the test task starts, `gallery-<uuid>.json`, one result per unit, and a PNG copy of this run's capture, referenced by `screenshot.path` relative to that folder. The golden stays wherever the kit keeps goldens, never in the run folder.
> - **The verdict.** It comes from Roborazzi through `RoborazziOptions(reportOptions = RoborazziOptions.ReportOptions(captureResultReporter = …))`. The reporter is `@ExperimentalRoborazziApi`. It delegates to `RoborazziOptions.CaptureResultReporter.DefaultCaptureResultReporter()`, so Roborazzi's own files stay, and it copies from the `CaptureResult` (`Added`, `Changed`, `Unchanged`, `Recorded`): `type`, `Changed.diffPercentage`, `goldenFile`, `actualFile` and `compareFile` into `screenshot.roborazzi`.
> - **Guard test.** Add a self-test that names each of these Roborazzi symbols. It must fail to compile, or fail with a message naming Roborazzi, when an upgrade renames or removes one.

**Files:**
- Create: `native/android/kit/sources/test/kotlin/agency/izzy/ds/kit/IzzyDsPreviewTester.kt`
- Create: `native/android/kit/sources/shared/kotlin/agency/izzy/ds/kit/{RenderModel.kt,ResultWriter.kt,RenderMatrixReader.kt}`. They are in `sources/shared` because Task 17 adds that set to both unit tests and androidTest, so Task 24 can use them.
- Test: `native/android/kit/sources/test/kotlin/agency/izzy/ds/kit/IzzyDsKitSelfTest.kt` (runs inside the example), `test/integration/android/kit-results-contract.int.test.ts`

**Interfaces:**
- Consumes: Task 19 `runJvmAtf` and `AtfResult`; Task 21's previews and `ExampleGallery`; the generated `agency.izzy.ds.generated.IzzyDsThemeBridge`; Task 4's matrix JSON and Task 9's schemas (`renderUnitResultSchema`, `plannedRunSchema`, `galleryListSchema`), field for field.
- Produces:

```kotlin
// sources/shared, package agency.izzy.ds.kit: the Kotlin side of Task 4's RenderMatrix JSON and Task 9's result JSON, with the same field names
data class RenderConfig(val brand: String, val appearance: String, val direction: String, val textSize: String, val locale: String)
data class MatrixConfig(val key: String, val config: RenderConfig, val qualifier: String, val fontScale: Int, val night: Boolean,
  val tiers: List<String>, val screenshotEngine: String)
data class RenderMatrix(val version: Int, val defaultBrand: String, val brands: List<String>, val appearances: List<String>, val configs: List<MatrixConfig>)
data class RenderUnitResult(val run: String, val engine: String, val component: String, val state: String, val matrixKey: String,
  val screenshotPath: String?, val a11y: List<AtfResult>?, val pseudoApplied: Boolean?, val error: String?)
  // serialised as Task 9's JSON: "version": 1, and "screenshot": {"path": …} or null
fun readMatrix(path: String): RenderMatrix                       // org.json
fun resultJson(result: RenderUnitResult): String                 // the one serialiser, used by writeResult here and by Task 24 through writeTestOutput
fun writeResult(dir: File, result: RenderUnitResult)             // <dir>/<component>/<state>/<matrixKey>.json, atomically (temp file, then rename)
fun selectConfigs(matrix: RenderMatrix, tier: String, appBrands: List<String>): List<MatrixConfig>
  // Task 9's selection, written once for Tasks 22 and 24: tiers contain `tier`, and either tiers contain "pr"
  // or config.brand ∈ appBrands (an empty list means every matrix brand)
```

- **`class IzzyDsPreviewTester : ComposePreviewTester<…>`** (`sources/test`), with a no-arg constructor that delegates capture to Roborazzi's `AndroidComposePreviewTester`.
  - `testParameters()` scans `options().scanOptions.packages` with `AndroidComposablePreviewScanner`, calls `.includePrivatePreviews()` when `options().scanOptions.includePrivatePreviews` is true (Task 17 sets `useScanOptionParametersInTester`), and keeps the previews that:
    - have `@DsState` (via `includeAnnotationInfoForAllOf(DsState::class.java)`/`getAnnotation<DsState>()`);
    - have a component in `izzyds.components` (empty means all);
    - have a `name` that is the `key` of a config in `selectConfigs(matrix, izzyds.tier, izzyds.brands)` whose `screenshotEngine` is `jvm`.
  - Once per run, it writes `<out>/<run>/planned-<uuid>.json`, and `gallery-<uuid>.json` with the entries of the gallery object named in the `izzyds.gallery` meta-data.
  - `test()`:
    1. Wraps the preview in `IzzyDsThemeBridge.Provide(config.brand, config.appearance) { preview() }`.
    2. Captures to `<screenshots>/<Component>/<state>/<key>.png`.
    3. In a `RoborazziComposeCaptureOption.afterCapture()`, checks the canary for pseudo-locale keys and, when `izzyds.a11y == "jvm"`, runs `runJvmAtf`.
    4. Writes the result with `writeResult(<out>/<run>, …)`.
    5. On any throwable, writes the result with `error` set and does not rethrow.

- [ ] **Step 1: Write the failing tests**

`IzzyDsKitSelfTest`:
- a `writeResult`/read round trip keeps every field, and the file has `"version":1` and a `"screenshot"` object or `null`;
- `readMatrix` on the example's matrix returns 9 PR configs and 14 configs in total;
- `selectConfigs(matrix, "nightly", emptyList())` has 14 configs and `selectConfigs(matrix, "pr", emptyList())` 9;
- on a two-brand matrix (`// test input`, brands `izzy` and `beta`), `selectConfigs(m, "nightly", listOf("izzy"))` has no `beta` config and still every PR config.

`kit-results-contract.int.test.ts` (`describe.runIf(process.env.IZZY_DS_ANDROID_INTEGRATION === '1')`) runs `examples/izzy/android/gradlew -p examples/izzy/android :app:compareRoborazziDebug -Pizzyds.tier=pr -Pizzyds.components=Button -Pizzyds.run=contract -Pizzyds.a11y=jvm -Pizzyds.out=<temp dir>`, then asserts:
- every result JSON parses with Task 9's `renderUnitResultSchema`, every `planned-*.json` with `plannedRunSchema`, and every `gallery-*.json` with `galleryListSchema`;
- every `matrixKey` is a `key` in `examples/izzy/tokens-dist/android/izzy-ds-render-matrix.json`;
- the planned `(state, matrixKey)` pairs for Button are Button's spec states × the PR configs whose `screenshotEngine` is `jvm`.

- [ ] **Step 2: Run them to verify they fail**

Run: `examples/izzy/android/gradlew -p examples/izzy/android :app:testDebugUnitTest --tests '*IzzyDsKitSelfTest*' && IZZY_DS_ANDROID_INTEGRATION=1 npx vitest run test/integration/android/kit-results-contract.int.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**, then sync the kit copy.

- [ ] **Step 4: Verify on the example, including the rendered stage**

Run: `examples/izzy/android/gradlew -p examples/izzy/android :app:testDebugUnitTest --tests '*IzzyDsKitSelfTest*' && IZZY_DS_ANDROID_INTEGRATION=1 npx vitest run test/integration/android/kit-results-contract.int.test.ts && examples/izzy/android/gradlew -p examples/izzy/android :app:compareRoborazziDebug -Pizzyds.tier=nightly -Pizzyds.run=t1 -Pizzyds.a11y=jvm -Pizzyds.out=$PWD/examples/izzy/.izzy-ds/cache/android/rendered && ls examples/izzy/.izzy-ds/cache/android/rendered/t1/Button/*`, then `(cd examples/izzy && node ../../dist/cli/index.js check --platform android --tier pr --stage source rendered); echo $?`
Expected:
- PASS;
- one JSON per (Button state × nightly key whose `screenshotEngine` is `jvm`): 14 keys with `PSEUDO_LOCALE_ENGINE = 'jvm'`, 8 with `'emulator'`, each with `"error":null`;
- a `gallery-*.json` listing every entry;
- the source-and-rendered check exits 0, its source and Lint units `pass`, and its rendered units are `not-run` with `requires: 'ci-environment'` and `local preview:`/`local JVM ATF:` details.

`compareRoborazziDebug` never writes goldens; only Task 26 records them, on Linux.

- [ ] **Step 5: Commit**

```bash
git add native/android/kit/sources examples/izzy/.izzy-ds/android test/integration/android/kit-results-contract.int.test.ts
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
- `node <repo>/dist/cli/index.js check --platform android --tier nightly --json > <tmp>/r.json`, spawned with `env: { ...process.env, CI: '' }` so Plan 0's `isCI()` is false even inside the `android-native` CI job, lists rendered unit ids that `parseRenderedUnitId` parses. Their `configKey`s (`<brand>,<appearance>,<direction>,<textSize>,<locale>`) cover brands `alpha` and `beta` in the first field, and appearance `high-contrast` in the second.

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

> **2026-12-08 (review 2 of PR #113):** the same PNG and identity rules as Task 22. With an empty gallery the stage starts no connected test, so the writer is not run. A started adb server is said once, in one unit's detail.

> **2026-12-08 (review 1 of PR #113; the format is `test/fixtures/android/rendered/example/README.md`): format changes, still `version: 1`.**
> - **Fields and file names.** The same result fields and file name rule as Task 22: `izzy-ds/<izzyds.run>/results/<h>.json`, with the plan in the same folder. An answer counts only with a plan in its own folder.
> - **a11y pass.** It needs `a11yCompleted: true` and `a11yChecksRun > 0`, set from ATF's own run on the screen (the number of applicable checks evaluated, suppressed ones included). The list holds no `NOT_RUN` entry.
> - **Screenshots.** Emulator-engine screenshots are whole PNGs.
> - **Device.** The stage reads only the selected variant's `connected/<device>/` folder holding this run, and exactly one may. AGP 9.4.1 names it `sanitizeFileName(<avd>(AVD) - <release>)`. Only an `emulator-<port>` device is used.
> - **Run record.** The emulator run gets `-Pizzyds.out` and `-Pizzyds.run` and writes the run record again (Task 17).
> - **One check at a time.** Run one emulator check per checkout at a time: two Gradle builds of one checkout share the module's build folder, and the kit cannot isolate it. An overlap gives an error, never a wrong pass.
> - **CI set-up.** CI starts the adb server in its set-up (`adb start-server`, before the emulator runner). When `adb devices` has to start it, the units say so. izzy-ds never stops it.

> **2026-12-08 (from Task 9):** Files go under `izzy-ds/<izzyds.run>/` (results, `planned-<uuid>.json`, and PNGs for emulator-engine configs), not flat under `izzy-ds/`. `screenshot.roborazzi` is `null` on the emulator.

**Files:**
- Create: `native/android/kit/sources/androidTest/kotlin/agency/izzy/ds/kit/IzzyDsGalleryA11yTest.kt`

**Interfaces:**
- Consumes: Task 17 `IzzyDsGalleryActivity` (its extras and `contentWrapper`); Task 20 `izzyValidator` and `writeTestOutput`; Task 22's shared `readMatrix`, `selectConfigs`, `RenderUnitResult` and `resultJson`; the gallery meta-data.
- Produces: `IzzyDsGalleryA11yTest`, a JUnit4 `Parameterized` test over gallery entries (filtered by `izzyds.components`) × `selectConfigs(matrix, izzyds.tier, izzyds.brands)`, with the matrix read from androidTest assets. It runs the pass through the debug gallery activity, as spec §6.3 asks.
  - Rule: `createEmptyComposeRule()` from `androidx.compose.ui.test.junit4.v2` (an `AndroidComposeTestRule`, so `enableAccessibilityChecks` applies; checked in the ui-test-junit4 1.12.1 sources), with `rule.enableAccessibilityChecks(izzyValidator(collected))`.
  - For each parameter:
    1. Set `IzzyDsGalleryActivity.contentWrapper = { content -> DeviceConfigurationOverride(Locales(LocaleList(locale)) then FontScale(scale) then DarkMode(night) then LayoutDirection(dir)) { content() } }`.
    2. `ActivityScenario.launch<IzzyDsGalleryActivity>(intent)` with extras `izzyds.component`, `izzyds.state`, `izzyds.brand` and `izzyds.appearance`. The activity applies the bridge and `testTagsAsResourceId`.
    3. `rule.onRoot().tryPerformAccessibilityChecks()`, then the canary check.
    4. For `screenshotEngine == 'emulator'` configs: `rule.onRoot().captureToImage()`, written as a PNG via `writeTestOutput("izzy-ds/<component>.<state>.<matrixKey>.png", …)`.
    5. Write `writeTestOutput("izzy-ds/<component>.<state>.<matrixKey>.json", resultJson(…).toByteArray())` (`engine: "emulator"`, `run` = `izzyds.run`), flat under `izzy-ds/` as Task 9's `collectEmulatorResults` glob expects. Close the scenario and reset `contentWrapper` to `{ it() }`.

  A planned file, `izzy-ds/planned-<uuid>.json`, is written at class start.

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
  - a `LazyColumn` (testTag `services.list`) with `services_heading`, `services_intro`, one `DsCard` per `serviceCatalog` entry (testTag `services.card`), then `DsButton(text = cta_book_scoping_call, onClick = { uriHandler.openUri(contactUrl(language)) })`, where `val uriHandler = LocalUriHandler.current` is read in the composable body (a composable read inside `onClick` doesn't compile);
  - insets from the `Scaffold` padding;
  - one spec-less gallery entry, `DsGalleryEntry("ServicesList", "default")`, with its `@DsMatrix @DsState("ServicesList", "default")` preview in `ServicesListPreviews.kt`. This matches Plan 5's `ServicesListGallery`. The screen lives in `ui/services/`, outside the `components` glob, so coverage needs no spec, and Task 9 still renders and audits it.
- `ContactLinks.kt` defines `fun contactUrl(language: String): String`:
  - `"fr"` → `"https://izzy.agency/fr/contactez-nous/"`;
  - anything else → `"https://izzy.agency/en/contact/"`.

  These are URLs, not UI text, so no text rule applies. Confirmed by IZZY on 2026-10-28: the CTA opens the contact page, not the booking calendar.

- [ ] **Step 1: Write the failing test**

`ServicesScreenTest` (Robolectric):
A `LazyColumn` composes only the items near the viewport, so the test scrolls to each item instead of counting all of them at once:
- under `+fr`, a node with text `Expertises` exists;
- `serviceCatalog.size == 12`, and for each entry, `onNodeWithTag("services.list").performScrollToNode(hasText(<its French title>))` makes a `services.card` node with that title exist; the titles include `Formation IA en entreprise` and `Automatisation IA n8n`;
- after scrolling to it, `onAllNodes(hasText("Formation IA en entreprise")).assertCountEquals(1)`;
- `performScrollToNode(hasText("Réserver un appel de cadrage"))`, then clicking it with a fake `LocalUriHandler` provided around `ServicesScreen`, records `https://izzy.agency/fr/contactez-nous/`;
- under `+en`, the same click records `https://izzy.agency/en/contact/`.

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

### Task 26: The `android-example` CI job, Linux goldens, and `izzy-ds check` at `strict`

**Files:**
- Modify: `.github/workflows/ci.yml` (add job `android-example`; Plan 0 Task 2's hygiene test must still pass)
- Create: `test/repo/android-ci.test.ts`, `examples/izzy/android/app/src/test/screenshots/**` (goldens recorded on Linux)
- Modify: `examples/izzy/.izzy-ds/reviews/{button,text-field,card,navigation,empty-state}.json` (re-attested through Plan 2's `izzy-ds attest`), and whatever the check or the reviews require, inside `examples/izzy/android/**` only

The job is created here, not in Task 27, because this task records its goldens from the job's artifact. This is the last task that edits specs or attestations. Plan 5's example is already merged (merge order Plan 4 → Plan 5 → Plan 6), so these attestations cover web, iOS and Android, and they are the final ones. Task 27 changes only CI files and `timeouts`.

**Job `android-example`** (`ubuntu-latest`, `timeout-minutes: 60` until Task 27 measures it):
1. checkout (`persist-credentials: false`), setup-java (`temurin`, `21`), `gradle/actions/wrapper-validation`, `gradle/actions/setup-gradle`, setup-node (`node-version-file: .nvmrc`), each pinned as in Global Constraints;
2. `npm ci`, `npm run build`, `npm run build:native:android`, `node dist/cli/index.js tools fetch android`;
3. the KVM step, verbatim from the emulator runner README at the pinned commit (Task 11's `KVM_STEP`):
   ```yaml
   - name: Enable KVM group perms
     run: |
       echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules
       sudo udevadm control --reload-rules
       sudo udevadm trigger --name-match=kvm
   ```
4. `ReactiveCircus/android-emulator-runner` with `api-level: 35`, `target: google_apis`, `arch: x86_64`, `disable-animations: true`, `working-directory: examples/izzy`, and
   `script: node ../../dist/cli/index.js check --platform android --tier ${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }} --json > ../../android-report.json`. Pull requests run the PR tier; the nightly `schedule` trigger (Plan 4 adds it to `ci.yml`) and pushes to `main` run the full nightly matrix. `--json` is Plan 2's boolean, so the report reaches the file by redirection;
5. `actions/upload-artifact` (`if: always()`) with `android-report.json` and `examples/izzy/android/app/build/outputs/roborazzi`.

- [ ] **Step 1: Write the failing test**

`android-ci.test.ts`:
- `ci.yml` has job `android-example` with a numeric `timeout-minutes`;
- its emulator step has `api-level: 35`, and its `script` contains `--json >` and `--tier ${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }}`;
- the step before it is named `Enable KVM group perms` and its `run` holds the three README lines;
- setup-java uses `java-version: '21'`, and the upload step has `if: always()`;
- every `uses:` in `ci.yml` ends with `@<40 hex>`.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run test/repo/android-ci.test.ts test/repo/hygiene.test.ts`
Expected: the new test FAILS, and the hygiene test PASSES.

- [ ] **Step 3: Add the job, then record goldens on Linux**

Add the job as specified and run Step 2's command (both PASS). Push the branch. With no goldens yet, the job's check fails on `android/screenshot-missing-golden` and uploads `examples/izzy/android/app/build/outputs/roborazzi`. Copy those images into `app/src/test/screenshots/`. Never record on macOS: Robolectric font rendering differs between hosts.

- [ ] **Step 4: Run both tiers with the emulator and fix every finding**

The attestations are still stale here (Task 21's spec edits and this step's fixes), so these pre-attestation runs use `--stage source rendered`; Step 5's final run covers the spec stage.

Run: `(cd examples/izzy && CI=true node ../../dist/cli/index.js check --platform android --tier pr --stage source rendered); echo $?`, then the same with `--tier nightly`.
Expected: exit `0` for both, with no Android baseline entries except Step 5's one permitted acceptance. Fix findings in code, never with `--accept`.

- [ ] **Step 5: Run the reviews and record the attestations**

For each spec this plan edits (`Button`, `TextField`, `Card`, `Navigation`, `EmptyState`), run impeccable `harden`, `audit`, `audit.native`, the unslop review (`skills/izzy-ds/unslop.md`), `polish`, `audit`, `audit.native`, and fix every P0 and P1. If a fix changed a component's token usage, re-derive its `tokens.android` as in Task 21 first. Then run `(cd examples/izzy && node ../../dist/cli/index.js attest <Name> --impeccable 4.7.0 --commands harden audit audit.native unslop polish audit audit.native --p0 0 --p1 0)`. This is Plan 2's `validateCommands` sequence for specs covering web, iOS and Android.
Expected: each `attest` exits 0.

If impeccable's `overused-font` fires for Space Grotesk, record exactly one acceptance:
`izzy-ds check --accept <finding> --reason "IZZY (2026-10-28): Space Grotesk is IZZY's brand typeface"`.
Never change the brand fonts.

Run: `(cd examples/izzy && node ../../dist/cli/index.js check --platform android --tier pr); echo $?`, then push and let the `android-example` job run.
Expected: `0` locally, and a green `android-example` job.

- [ ] **Step 6: Commit**

```bash
git add .github/workflows/ci.yml test/repo/android-ci.test.ts examples/izzy
git commit -m "feat(example-android): add the emulator CI job and pass izzy-ds check at strict on PR and nightly tiers"
```

### Task 27: The `android-native` CI job, the release-side JARs and measured timeouts

**Files:**
- Modify: `.github/workflows/ci.yml` (add job `android-native`; Plan 0 Task 2's hygiene test must still pass)
- Modify: `.github/workflows/release.yml` (Plan 3's file: add job `native-android`, and add `native-android` to `publish.needs`. Nothing else in `publish` changes.)
- Modify: `test/repo/android-ci.test.ts` (Task 26's file), `examples/izzy/.izzy-ds/config.json` (`timeouts.gradleMinutes`)

**Jobs:**
- **`android-native`** (`ubuntu-latest`, `timeout-minutes: 30` until measured):
  1. the same setup as Task 26's `android-example` through `npm run build:native:android`;
  2. `native/android/gradlew -p native/android check` and `native/android/gradlew -p native/android/kit test`;
  3. `node dist/cli/index.js tools fetch android --all`;
  4. `IZZY_DS_ANDROID_INTEGRATION=1 npx vitest run test/integration/android`.
- **`release.yml` `native-android`.** Plan 3 owns the file, and Plan 6 adds this job and one `publish.needs` entry, following Plan 3 Task 20's native-job contract:
  - `needs: verify`, `permissions: { contents: read }`, `runs-on: ubuntu-24.04`, `timeout-minutes: 30`. No `id-token`, no `environment`, no `npm publish`;
  - checkout (`persist-credentials: false`), setup-java (`temurin`, `21`), `gradle/actions/wrapper-validation`, `gradle/actions/setup-gradle` with `cache-disabled: true` (a release build reads no cache), and setup-node (`node-version-file: .nvmrc`, `package-manager-cache: false`);
  - `node scripts/build-native-android.mjs --no-manifest`, which builds both rules JARs and fills only `native-dist/android/`;
  - `tar -cf native-android.tar native-dist/android`, from the repo root;
  - `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2` with `path: native-android.tar`, `archive: false` and `if-no-files-found: error`, and **no `name`** (with `archive: false` the file name is the artifact name, which Plan 3's `native-*.tar` pattern matches; a test asserts there is no `name`);
  - `native-android` is added to `publish.needs`. Plan 3's publish job downloads `native-*.tar`, unpacks it, writes `native-dist/manifest.json` and checks it. Plan 6 adds no step to `publish`.

- [ ] **Step 1: Extend the failing test**

Add to `android-ci.test.ts`:
- `ci.yml` has job `android-native` with a numeric `timeout-minutes`, and both Android jobs set up Java with `java-version: '21'`;
- every `uses:` in `release.yml` ends with `@<40 hex>`;
- `release.yml` job `native-android`:
  - has `needs: verify`, `permissions` deep-equal to `{ contents: 'read' }`, a numeric `timeout-minutes`, and checkout with `persist-credentials: false`;
  - has no `environment`, and its text contains no `id-token` or `npm publish`;
  - runs `node scripts/build-native-android.mjs --no-manifest`, then `tar -cf native-android.tar native-dist/android`;
  - uploads with `path: native-android.tar`, `archive: false` and `if-no-files-found: error`;
- `publish.needs` includes `native-android`, and no `publish` step mentions `android`.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run test/repo/android-ci.test.ts test/repo/hygiene.test.ts`
Expected: the new assertions FAIL, Task 26's still PASS, and the hygiene test PASSES.

- [ ] **Step 3: Add the jobs as specified**

- [ ] **Step 4: Run the tests, push, and set the timeouts from measurements**

Run: `npx vitest run test/repo`
Expected: PASS.

Then:
1. After three green runs of `android-native` and `android-example`, set each job's `timeout-minutes` to ceil(1.5 × its slowest run).
2. Set the example's `timeouts.gradleMinutes` from the slowest Gradle step.
3. Put the measurements in the commit message.

- [ ] **Step 5: Commit**

```bash
git add .github/workflows/ci.yml .github/workflows/release.yml test/repo/android-ci.test.ts examples/izzy/.izzy-ds/config.json
git commit -m "ci(android): add the rules and kit job, the release JAR build and measured timeouts"
```
