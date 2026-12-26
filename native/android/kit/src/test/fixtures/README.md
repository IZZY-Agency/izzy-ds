# Test inputs for IzzyDsAndroidPluginTest

These folders are test inputs, not real projects. Each test copies the fixture it builds, plus `tokens/`, into
`build/fixture-runs/` and runs Gradle there through TestKit, so no build output lands here.

- `tokens/` stands in for an app's `tokens-dist/android`: `IzzyDsThemeBridge.kt` has the signature `izzy-ds build`
  generates (Plan 6 Task 3) and an empty body; `izzy-ds-render-matrix.json` only has to exist for the kit. `DsMatrix.kt`
  has the shape `izzy-ds build` generates and imports ui-tooling-preview's `@Preview`, so every fixture build compiles
  against the library the kit adds (issue #159). Both files are kept by hand; nothing checks them against the
  generator. `DsMatrix.kt` carries the generator's `@Suppress("ComposePreviewNaming")` and its reason (issue #164).
- `generated-tokens/` is not kept by hand: it is the Android token output's real Kotlin for two shapes (two brands
  with high contrast and custom fonts; one brand and appearance with a generic family, in its own package), with one
  theme bridge. `test/adapters/android/kit-fixture-tokens.test.ts` fails when a file differs, is missing or is extra;
  `IZZY_DS_UPDATE_KIT_FIXTURE=1 npx vitest run test/adapters/android/kit-fixture-tokens.test.ts` writes it again.
  IzzyDsGeneratedLintTest runs a team's own Lint with compose-lint-checks over it (issue #164).
- `minimal-app` is an app as izzy-ds's install leaves it: the plugin applied, `izzyDs { }` set, the debug manifest's
  gallery activity and an empty `AppGallery`.
- `atf-repository/` is no folder here: IzzyDsModesTest makes it at run time, beside its copy of `minimal-app`, for the tests of
  the ATF version a run record names (issue #178). It holds the real ATF 4.1.1 (the AAR the kit's catalog names, from
  Gradle's cache) under the version `4.1.2-test-input`, and a library `test.input:atf-user` that asks for it. Only the
  label is not real: no ATF newer than 4.1.1 exists (Google Maven's list ends there, 2026-12-26). When one does, these
  tests should use it.
- The fixtures apply AGP, Kotlin and the detekt Gradle plugins without a version: the kit's build puts them on
  TestKit's plugin classpath, so they share one class loader with the kit (a versioned `plugins { }` entry would load
  a second copy that can't see AGP's classes).
- `detekt-app` applies the detekt 1.23.8 Gradle plugin, which needs AGP's built-in Kotlin off and the Kotlin Android
  plugin on: a fixture-only exception. `detekt2-app` applies detekt 2.0.0-alpha.6.

`gallery/` (test inputs): laid over a copy of `minimal-app` and `tokens` by IzzyDsGalleryTest: the generated theme
bridge's shape with ids that throw for an unknown value, a gallery with one entry, and a Robolectric test of the kit's
gallery activity. For an unfiltered unit test run, which runs the kit's own tests too: its own
`tokens/izzy-ds-render-matrix.json` (the example's generated matrix), a `Dark` appearance (the theme bridge test switches
to it, and the entry paints by `LocalDsRenderOverride`), `android:supportsRtl="true"` in `app/src/main` (the capability
test's ar-XB case requires it, as Android Studio's template sets it) and one `@DsMatrix @DsState` preview of the entry.
The app has ui-tooling-preview only as the kit wires it (compile-only): a JVM run puts it on the unit test's runtime
classpath itself.

`gallery-units/` (test inputs): more previews, laid over the gallery fixture by the tests of the kit's preview tester
(IzzyDsGalleryTest), each file for one behaviour. They are apart from `gallery/` because its own tests count its previews.
`element-order/` (test input): one screen and the order and places of its elements, which the kit's JVM test (`gallery-units/`,
ElementOrderTest) and the repository's device test (`test/integration/android/device-tests`) hold both engines to.
`gallery-name-case/` (test inputs): previews whose names differ only in case, which stop every run of an app that has them.
`gallery-locales/` (test inputs): the generator's own render matrix and `DsMatrix.kt` for a locale in every form an Android
qualifier has, laid over the gallery fixture's `tokens/` (IzzyDsGalleryTest). Not kept by hand: the test and the command that
keep `generated-tokens/` keep it too.
