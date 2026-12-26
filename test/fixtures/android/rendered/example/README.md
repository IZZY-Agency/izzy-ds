# Rendered run files, version 1 (Plan 6 Task 9)

These are example files of one JVM run, `1765200000000-a1b2`, laid out as the kit writes them. They are test inputs,
and `src/adapters/android/render-results.ts` is the schema they follow. Tasks 22 and 24 test their Kotlin against
them: the shared `resultJson` must produce a file that parses the way the example result does, field for field.

## Where a run's files go

- **JVM run** (Task 22's preview tester). The stage makes `<izzyds.out>/<izzyds.run>/` fresh before Gradle starts,
  and the kit writes only there.
  - `planned-<uuid>.json` and `gallery-<uuid>.json` go at the top of that folder.
  - Each result goes at `results/<h>.json` (the file name rule below). Only top-level `planned-*`, `gallery-*` and
    `module.json` names are special; every other `.json` is read as a result, and one not at its own name is an error
    for the unit it names.
  - The PNG of this run's capture goes inside the folder too, for example `screenshots/<h>.png`.
  - Roborazzi's pictures of a changed or added capture go at `compare/<component>/<state>/<matrixKey>_actual.png` and
    `_compare.png`. The stage copies a changed one's to `.izzy-ds/cache/android/run/failed-snapshots/` before the run's
    folder is removed. A comparing run reads the goldens and writes none.
- **Emulator run** (Task 24). `TestStorage` paths are `izzy-ds/<izzyds.run>/planned-<uuid>.json`, results and PNGs
  below `izzy-ds/<izzyds.run>/`. The stage reads only
  `<buildDir>/outputs/connected_android_test_additional_output/<variant>AndroidTest/connected/<device>/izzy-ds/<run>/`,
  for the selected variant, with `<buildDir>` from the run record. Exactly one `<device>` folder may hold the run (AGP
  names it after the device, and `ANDROID_SERIAL` limits the run to the device the stage chose); more is an error.
  A result counts only with a plan in its own folder.
  - Results follow the same file name rule, `izzy-ds/<izzyds.run>/results/<h>.json`.
  - The device is the one online `emulator-<port>` at API 35; a physical device leaves the emulator units `not-run`.
    CI starts the adb server in its set-up (`adb start-server`), before the emulator boots. When `adb devices` has to
    start it, one unit's detail says so, once; izzy-ds never stops a server, since another tool may share it.
  - When the gallery lists nothing the check asks for, adb is not asked and the connected test is not started.
  - The run's lists (`izzyds.components`, `izzyds.brands`) reach the device joined with `:`, not with the JVM run's `,`:
    AGP 9.4.1 hands a runner argument over only up to its first comma. The kit's test stops on a list it can't read. An
    empty list is left out, never passed: `am instrument` misreads an empty value and starts no test. The
    device writes its plan from what reached it, so the stage holds the answers against what it asked for: a unit neither
    planned nor answered is an error.
  - A gallery entry that throws while it composes kills the app's process on the emulator, and the connected run ends
    there: Gradle fails and every emulator unit is an error, not that entry's alone. The JVM run, which comes first, gives
    that entry's units the exception as their `error`.
  - Two failures that are one unit's alone, on both engines. A unit that could not be rendered (settings that differ from
    the configuration's, an exception outside the composition) has the reason in its `error`. A window ATF threw on is a
    `WindowNotRead` entry (`NOT_RUN`, id 0) naming the window and the exception, with `a11yCompleted: false`: the other
    windows' results stay, and `error` stays `null`. Neither unit can pass.
  - The evidence is the plan and one file per unit, each written when its own unit was done, of a run whose Gradle task
    succeeded; the connected task's own result file is not read, since it looks clean, and Gradle succeeds, when the test
    process dies after the last unit (nothing is lost then). A test class that fails after the last unit fails the task, and
    with it every emulator unit.
  - One emulator check per checkout at a time: two Gradle builds of one checkout share the module's whole build folder
    (classes, APKs, AGP's own test output), which the kit cannot isolate; the outcome of an overlap is an error, never a
    wrong pass.
- **Provenance.** The JVM run folder is made by this run alone (making it fails if it exists) under a fresh random id,
  and every file must name that id; so no file older than the run can be in it, and no modification time is read. The
  folder's device and inode are taken when it is made and checked before it is read, again after the emulator run
  returns, and before it is removed; a folder replaced or made a link is not read, and one that can't be removed is an
  `android:rendered:run-folder` error.

## Read budget

One budget covers a run: both engines' folders and every screenshot checked. Past 100,000 files and folders walked,
4 GiB read or 1,000 problem texts kept, nothing more is read, the units left unread are errors, and one
`android:rendered:budget` error names the cap (`RUN_LIMITS` in `render-results.ts` says how the numbers were chosen).
When the cap stops the scan of an engine's result files, no unit of that engine passes: a second result may be unseen.
The kit writes one result and one PNG per unit, and two more PNGs for a changed or added capture; besides these the
run's folder holds its plan, its gallery list and the run record.

## File name rule (both engines)

A result's file is `results/<h>.json`, where `<h>` is the first 16 lowercase hex digits of the SHA-256 of the UTF-8
bytes of `component`, a NUL (U+0000), `state`, a NUL, `matrixKey`. So the name is short, portable and the same on a
case-insensitive file system (`Button` and `BUTTON` get different names), whatever the length of the identity. The
identity is read from the JSON only. An identity (`component`, `state`, `matrixKey`, in a result, a plan or the gallery)
must be well-formed Unicode without NUL; a file holding another is refused. The example result is
`results/2dd75bcc82680353.json`: `Button`, `disabled`, `izzy.dark.rtl.largest.ar-XB`.

Goldens keep readable names, `<component>/<state>/<matrixKey>.png`, since people look at them. So the kit refuses a
component or state name that cannot be a folder's (other characters than letters, digits, `.`, `_` and `-`, or more than
255 bytes) with an `error` in its result, and a JVM run of an app with two
names that differ only in case, rendered by this run or not, stops with a message naming them.

## Run record (`module.json`)

Written by the kit's plugin, from a task that runs before the tests in both run modes, at
`<izzyds.out>/<izzyds.run>/module.json` (the stage passes `-Pizzyds.out` and `-Pizzyds.run` to the emulator run as
well). Every variant and engine writes that one file, so the stage names the one record task of each invocation with
`-Pizzyds.record=<module>:izzyDsRunRecord<Variant>UnitTest` (or `…AndroidTest`) and no other writes one, whatever else the
invocation runs; a name of no task of the module leaves no record:

    { "version": 1, "run": "<izzyds.run>", "module": ":feature:app", "projectDir": "/abs/mobile/app", "buildDir": "/abs/mobile/app/out", "atf": { "version": "4.1.1", "requestedBy": ["project :feature:app"] } }

`module` must be the Gradle path asked for; `projectDir` (`Project.projectDir`) and `buildDir`
(`Project.layout.buildDirectory`) are absolute and must resolve, as written, to existing folders inside the repository. The stage never
derives a module's folder from its path: a project may remap `:feature:app` to `mobile/app` and move its build
folder. Roborazzi's relative paths resolve against `projectDir`; the emulator output is under `buildDir`. The stage
removes the JVM run's record before the emulator run and requires a new one after it. A run without the record (failed
or completed) is an error saying the module may not apply `agency.izzy.ds.android`, or the installed kit is older than
the CLI. Unknown keys are refused.

`atf` is the version of Google's Accessibility Test Framework on the classpath of the run's own tests, as Gradle resolved
it (the highest version anything asks for), and who asked for that very version: a library's `group:name:version` or
`project <path>`, sorted, never a file. `requestedBy` is empty where a version range or a rule of the
build set the version; `version` is
null, with an empty `requestedBy`, where there is no ATF. In CI the emulator run's version is judged, elsewhere the JVM
run's: any other than the one the judge's table is read from is an error of the run, and nothing of it is judged. A record
without `atf` is one of an older kit, the error a result without the element's keys is. A record with any other shape of
`version` or `requestedBy` is refused, so that the message can print no file's path.

## Result file (`RenderUnitResult`)

| Field | Type | Meaning |
|---|---|---|
| `version` | `1` | Any other version is refused. |
| `run` | `izzyds.run` | Must equal this run's id. It matches `^[A-Za-z0-9][A-Za-z0-9-]{0,63}$`. |
| `engine` | `"jvm"` or `"emulator"` | Must be the engine that wrote it. |
| `component`, `state` | string | The `@DsState` / gallery entry. Well-formed Unicode, no NUL. |
| `matrixKey` | string | Always `MatrixConfig.key`. Well-formed Unicode, no NUL. |
| `screenshot` | object or `null` | `path` is this run's capture, relative to the run folder. It must resolve to a `.png` inside the folder. A link or a path outside is an error. The file must be a whole PNG: the signature, then whole chunks to the end of the file, `IHDR` first with a non-zero width and height, at least one `IDAT` with data, and the empty `IEND` last with nothing after it; at most 16 MiB. `capture.png` beside this README is a real one. |
| `screenshot.roborazzi` | object or `null` | The JVM run's verdict, copied from Roborazzi's `CaptureResult`. It is `null` on the emulator. |
| `roborazzi.type` | `"added"`, `"changed"`, `"unchanged"` or `"recorded"` | `CaptureResult.type`. |
| `roborazzi.diffPercentage` | number from 0 to 100, or `null` | The pixels of a `changed` capture that differ, in percent. Roborazzi 1.77.0's `CaptureResult.Changed.diffPercentage` is a fraction (0 to 1), so the kit multiplies it by 100. |
| `roborazzi.golden`, `actual`, `compare` | string or `null` | `goldenFile`, `actualFile` and `compareFile`, absolute or relative to the module folder. Each one given must lie inside the repository, or the unit is an error. `unchanged` passes only when `golden` is given and the file exists (Roborazzi 1.77.0's `CaptureResult.Unchanged` always carries `goldenFile`); `added` expects its golden to be missing. An `unchanged` golden that resolves inside the run folder (the capture, or a link to it) is an error: goldens are kept outside it. |
| `a11y` | list or `null` | ATF results. `null` means ATF did not run. |
| `a11yCompleted` | boolean or `null` | Whether ATF's run over the screen's view hierarchy completed, in every window; `false` in a JVM run that could not list the windows, or that could not read one: that window is then a `NOT_RUN` of the check `WindowNotRead` (the kit's own, id 0) with the reason as its message, and the other windows' results stay. `null` exactly when `a11y` is `null`. An a11y unit passes only when it is `true`. |
| `a11yChecksRun` | integer ≥ 0 or `null` | How many ATF checks ran on the screen (every applicable check evaluated, suppressed ones included). `null` exactly when `a11y` is `null`. `0` is an error (nothing was checked). |
| `a11y[].check` | string | The ATF check class's simple name, `^[A-Za-z][A-Za-z0-9_]*$`. The rule id becomes `android/a11y.<check>`. |
| `a11y[].type` | `ERROR`, `WARNING`, `INFO`, `NOT_RUN`, `RESOLVED` or `SUPPRESSED` | |
| `a11y[].id` | integer ≥ 0 | The result id ATF gives the result within its check (`getResultId()`, one of the check's `RESULT_ID_…` constants). Required. It is what tells a `NOT_RUN` that does not apply from one that could not be done (below). |
| `a11y[].element`, `message` | string | The element's name (its test tag, or the resource name of a View's id; `elementName` has the same, cut), or `class:<class>#<n>` for one without, with `n` its number in its window; `none` for a result with no element. A name is what an app wrote and can look like anything, so izzy-ds tells elements apart by `elementWindow`, `element` and `elementPlace` together, never by this text alone; it prints a name in quotes that looks like one of its own making (`"row (2)"`), and writes a backslash as two and a character that does not print as `\u{000A}`, so no two tags are printed alike. An empty test tag is no name. |
| `a11y[].elementOrAncestorNotEnabled` | boolean | Required. Whether the element, or an ancestor of it in ATF's hierarchy, is not enabled; `false` for a result with no element (`none`). The kit records it beside the result as ATF gave it. |
| `a11y[].elementAgainstScrollableEdge` | boolean | Required. ATF's own `isAgainstScrollableEdge` of the element: whether it reaches an edge of a scrollable container it sits in, on a side that can still scroll, so the edge may cut it; `false` for a result with no element (`none`). |
| `a11y[].elementFullSize` | object or `null` | Required. `{ width, height, cut }`: the element's uncut size in whole dp, as Compose lays it out (a clickable's touch area: its size, or its minimum touch target where that is larger), and whether less of its layout than that is on the screen. The kit takes it from the Compose node with the bounds, the text and the click action of ATF's element, and only when exactly one matches: `null` when none or several do, and for a result with no element. |
| `a11y[].elementName` | object or `null` | `{ name, count }`: the element's own name (its test tag, or the resource name of a View's id) and how many elements of the unit's windows have it, itself included, so at least 1: those of the live trees, on the screen or off it, and the audited elements that are none of those (a part a view draws itself); a name over 200 characters is written cut to 201, and no exception can use it; `null` when it has none, and for a result with no element. The kit always writes it. |
| `a11y[].elementPlace` | whole number or `null` | For an element printed by its name, which of the elements of its window with that name it is, from 1, in the order of the live tree, failing or not, on the screen or off it; `null` for one printed by its class and place, for a result with no element, and where the kit could not tell (`elementUnplaced`). The kit always writes it. izzy-ds numbers a shared name by it (`row (2)`). |
| `a11y[].elementWindow` | whole number | The window the element is in, from 1, the preview's own. In the JVM run every window the preview opens is checked (a dialog, a popup), as in the emulator's; izzy-ds prints an element of another window as `window 2: …`. The kit always writes it, with `elementUnplaced` and `elementId`. A result without the three comes from an older kit, and so does a whole one printed by its class beside a name of its own, as the kit before issue #235 wrote a tagged element. The run is then one error that says to run `update`: none of its results is judged, and no baseline entry is removed. A file with anything else wrong in it is malformed, whatever older rows it has. One with only some of them is malformed. |
| `a11y[].elementUnplaced` | text or `null` | Why the kit could not tell which element this is, so that no baseline entry holds a finding of it. `virtual`: a part a view draws and describes to accessibility itself, and another element of the window has the name too. The other three are so for every element of the window, or of the unit, and then no exception can name one either: `tree-changed`, the window's accessibility tree, read again in the same call, was another one; `tree-unread`, it could not be read again; `windows-changed`, a window opened or closed while the unit was judged. `elementPlace` is `null` then. |
| `a11y[].elementId` | whole number or `null` | The framework's number of the element in its window, `null` for a result with no element, which has no name, no place and no `elementUnplaced` either. Another element has the number once the screen changes, so izzy-ds only prints it, for an element without a place: `row (place not known, element 7)`. |
| `a11y[].elementText` | string or `null` | On a `TextContrastCheck` result, the text of its element; one over 200 characters is written cut to 201, or to 202 where that would leave half a character, and is then matched by its digest. `null` on any other result and for an element without text. The kit always writes it. izzy-ds looks for it among `textContrast.elements`. |
| `a11y[].elementTextCount` | whole number or `null` | How many elements of all the windows ATF read say `elementText`, white space aside, whatever ATF found on them. `null` without a text, and when a window could not be read. The kit always writes it. An estimate gives way to the measurement only when this is known and not above the `count` in `textContrast.elements`. |
| `a11y[].elementTextDigest` | string or `null` | Where `elementText` is written cut, `sha256:` and the hex digest of the whole text in UTF-8, with each run of white space (`WHITE_SPACE` in the kit's `RenderModel.kt`) as one space and none around it. `null` where it is not cut. The kit always writes it. |
| `textContrast` | object, `null` or absent | The contrast of the unit's text, which the kit measures in its JVM run as the text is drawn. `null`: not measured, as in every emulator result. Absent: a kit older than the measurement wrote the file. |
| `textContrast.texts[]` | list | One entry per piece of text painted, at most 2,000: `text` (one over 200 characters is written cut to 201), `element`, `window` (1 is the preview's own), `inactive` (in a disabled element), `sizeSp` (the declared size, not rounded, without the user's font scale; never larger than the truth), `bold` (weight 700 or more; `false` when unknown), `weightKnown`, `foreground` and `background` (`#rrggbb`, a pair of the weakest patch), `ratio` (1 to 21, not rounded: the contrast that holds over the weakest patch of the text's ink, a quarter of an em wide and a quarter of the height of an x high, or over all the ink of its weakest letter where that is lower) and `elementName`. |
| `textContrast.texts[].elementName` | object or `null` | `{ name, count, texts }`: the name the text goes by (its own test tag, else that of the nearest element that merges its descendants, as a Button does its label; a View's text by the resource name of its id), how many elements of the unit's windows have it, and how many texts go by it. `null` when nothing names it. The kit always writes it. An exception can use a name with one element and one text; a result without the key comes from an older kit. |
| `textContrast.texts[].outlinedRatio` | number or `null` | Where the same words are drawn a second time around these letters, as an outline is (copies of the whole text that border at least three quarters of the letters' edge), the ratio they have when that copy counts as what lies beside them. `null` without one, or where it adds nothing. A text that is weak by `ratio` and not by this is not verified, and no finding; the finding of one that is weak by both gives both. The kit always writes it. |
| `textContrast.notVerified[]` | list | One entry per text the kit could not measure, at most 2,000: `text` (empty where its words are not known, as in a recorded picture), `element`, `window`, `reason` (an id of the kit's `NotMeasured`) and `detail`. |
| `textContrast.strayPixels` | integer ≥ 0 | Above 0 a text was measured at a wrong place, so no entry of `texts` can be relied on. |
| `textContrast.elements[]` | list | The texts the unit's elements say, at most 2,000, which is what ATF knows a text by: `text` (cut as above), `digest` (of the whole text, as `a11y[].elementTextDigest`), `count` (how many elements say it), `measured` (of how many of them all the letters were measured, none cut off by a clip, an ellipsis or the edge of the screen, or hidden, and none of an inactive control) and `outlined` (the lowest `ratio` of their pieces that have an `outlinedRatio`, `null` without one: under 7 ATF's estimate of that text keeps its force). The kit always writes `outlined`; without it (an older kit) every estimate keeps its force where any text has an outline. |
| `textContrast.behindDim` | integer ≥ 0 | How many pieces of text were left out because a window above both takes the input at their place, the touches and the keys, and dims or paints over them: under a dialog's dim, or the scrim a sheet draws itself. |
| `textContrast.problem` | string or `null` | Why the measurement was not completed: the drawing threw, or the capture it is compared with is missing or of another size. Then nothing else is there. `null`: it was completed. |
| `pseudoApplied` | boolean or `null` | Required to be `true` for `en-XA` and `ar-XB` keys. |
| `error` | string or `null` | The throwable's text when rendering failed, or why the kit refused the preview: a name that can't be a folder's, or a `@Preview` that takes a configuration's name and renders with another locale, direction, font scale or night mode. |

Unknown keys are refused.

`planned-*.json` is `{ version: 1, run, engine, planned: [{ component, state, matrixKey }] }`. A run that started
writes it whatever the number of previews it selects, with `planned: []` when it selects none: in a JVM run the kit's
`IzzyDsRunStartTest`, which is in every run's unit test task, writes it and the gallery file. If none is present, the
stage reports that the test task did not run for this run id.

`gallery-*.json` is `{ version: 1, run, entries: [{ component, state }] }`. The JVM run must write it, an empty
`entries` when the gallery is empty; a completed JVM run without it is an error for the whole run. The gallery decides
which screens the emulator is asked to render, and at full scope which spec-less screens are expected; a plan or a
result never adds a unit.

## What a pass needs

- **screenshot, jvm engine** (CI): a result planned by this run, no `error`, the pseudo-locale applied where the key
  asks for one, a whole PNG inside the run folder, a Roborazzi verdict whose every path lies in the repository, and
  `unchanged` with its golden present. `changed` and `added` fail with a finding; `recorded` is an error.
- **screenshot, emulator engine** (CI): the same result checks and a whole PNG.
- **contrast** (the JVM run, in CI and on a developer's machine alike): a result planned by this run, no `error`,
  `textContrast` an object, `problem` `null`, `strayPixels` 0, and every entry of `texts` that is not `inactive` at the ratio it needs at
  `a11yLevel` (the spec stage's own numbers; large text from 24 sp, or 18.5 sp bold). A text under it is a finding of
  `android/text-contrast`, unless its `outlinedRatio` is enough: then it is not verified. A `notVerified` text fails nothing and is named in the unit's advice, and so is
  the number `behindDim`. `null`, a `problem` and stray pixels are errors. An absent key is `not-run` and asks for
  `update`; so is a unit too large to measure (`too-large`) and a configuration drawn only on the emulator, each with
  its reason. None is a pass.
- **a11y** (CI, emulator): `a11y` not `null`, `a11yCompleted: true`, `a11yChecksRun > 0`, no `NOT_RUN` entry outside
  the table below (either group, or set aside on an element a scrollable edge cuts), and no failing entry (`ERROR`, or
  `WARNING` at `a11yFailOn: warning`; text contrast on an inactive control is set aside, below). A list holding only `SUPPRESSED` entries is `not-run` (nothing left
  verified). Outside CI the unit is `not-run`, and its detail lists the JVM run's `ERROR`, `WARNING` and out-of-table
  `NOT_RUN` entries, then the notes below, each once. In CI the notes are the detail of a passing or failing unit, and
  follow the reason in that of a unit that is an error or `not-run`.

### `NOT_RUN` entries

The kit writes every result ATF gives, `NOT_RUN` included: the file is the record, and the stage judges it. ATF reports
one `NOT_RUN` for every pair of a check and an element the check does not apply to (a small box gives 53), and a few
`NOT_RUN` results that mean the check could not be done (no screen capture, Compose content not evaluated). Only the
result id tells them apart, so:

- A `NOT_RUN` whose (`check`, `id`) pair is in `src/adapters/android/atf-not-run.ts` means "does not apply here". It
  neither fails the unit nor appears in its detail. The table was read from the source of the ATF version it names, and
  a test fails when the kit's catalog gives a run another ATF version.
- Any other `NOT_RUN` fails the unit ("a check that should have run did not"), naming the check and the id. That covers
  a check that could not be done and an id the table does not know, as from a newer ATF: unknown fails closed.
- So a blind ATF stays caught. When ATF cannot read Compose's nodes, the ids it gives them look harmless and are untrue,
  but `SpeakableTextPresentCheck` 6 (`RESULT_ID_UNSUPPORTED_COMPOSE_CONTENT`) comes with them, and it is not in the table.
- A second group of the table holds what Compose text never gives ATF: a Compose node reaches ATF without an
  `android.widget.TextView` behind it, so ATF has no text colour and no text size for it. `TextSizeCheck` 6
  (`RESULT_ID_TEXT_SIZE_NOT_AVAILABLE`) and `TextContrastCheck` 4 (`RESULT_ID_COULD_NOT_GET_TEXT_COLOR`) neither fail
  the unit nor are listed in its detail, but the detail names each once: "text size not judged by ATF on Compose text",
  and "ATF only estimates the contrast of Compose text from the screen capture's pixels; the contrast unit measures it".
- What ATF says of the contrast of Compose text is an estimate. After a 4, ATF crops the text's bounds
  from the screen capture and estimates both colours from the pixels. The estimate depends on the configuration's
  density (at density 1.0 a probe read a 10.98:1 body text as 3.57:1; at the example's 2.75 it passed), and it can only
  warn (`WARNING` 11, 12 or 15, never an `ERROR`), so at `a11yFailOn: error` it fails nothing. Its own "could not be
  done" ids, 9, 10, 14 and 16, fail the unit (16 not on a text a scrollable edge cuts, below). Where the kit measured
  the text of its element, the estimate decides nothing and is the unit's advice: `elementText` is one of
  `textContrast.elements`, with white space as one space, all the elements that say it were `measured`, and the screen
  ATF read holds no more of them (`elementTextCount`). The exact checks are the
  `contrast` unit, which judges the colours each text is drawn with, and the spec stage's token contrast check over the
  pairs declared in `tokens/contrast.json`.
- Text contrast is not judged on an inactive control: ATF's own rule for a view that is not enabled
  (`TextContrastCheck` 13; WCAG 1.4.3 exempts an inactive control). Compose marks a disabled or loading control's node not
  enabled and leaves the text inside it enabled (the label's parent, in the example's Button), so ATF never applies the
  rule and warns on the label's estimated contrast. The judge sets aside `TextContrastCheck` 11, 12 and 15, and only those,
  on an element whose `elementOrAncestorNotEnabled` is `true`; the unit's detail says once "text contrast not judged on
  an inactive control (WCAG 1.4.3)". Every other result on such an element counts as usual (a target size `ERROR` still
  fails). The result file keeps the `WARNING` as ATF gave it.
- Where a scrollable edge cuts an element, such as the last row of a list, four `NOT_RUN` results are judged by the element's
  own facts, and no other id. They need `elementAgainstScrollableEdge` `true` and an `elementFullSize`. ATF's flag alone is
  not enough: it is also true of every full-width element of a vertical list that can still scroll, cut or not.
  - `TouchTargetSizeCheck` 3, 4 and 5: ATF cannot know the target's full size there, so it gives a too small one as `NOT_RUN`
    instead of `ERROR` or `WARNING`. The judge has the full size: below 48×48 dp it is a finding, as an `ERROR` of that id
    is; a cut target of 48×48 dp or more is set aside. As an `ERROR` or a `WARNING` these ids are findings, as usual.
  - `TextContrastCheck` 16 (`RESULT_ID_SCREENCAPTURE_UNIFORM_COLOR`) is izzy-ds's own rule: of a cut text only a strip is on
    the screen, with nothing on it to judge, so it is set aside when `cut` is `true`.
  - The detail names each element: "target size not judged in this configuration: cut by a scrollable edge at `<element>`
    (its full size is 101×48 dp)", or "text contrast not judged …".
  - The size is that of the one Compose node with the bounds, the text and the clickability ATF gives; that it is the very
    node ATF read is not proven, as neither gives an identifier that links the two on both engines. It is the size on the
    screen: a scale the element is drawn at is in it. An element that is mirrored or turned, in the screen's plane or out of
    it, itself or by anything it lies in, has none.
  - Without the flag, the size or the cut the unit fails, as for any other check that could not be done.
  - What this leaves unjudged: text of its background's own colour on an element that is partly off the screen, in that
    configuration; and a cut target whose neighbour, still hidden below the edge, overlaps its touch area.
  - A target whose neighbours overlap its touch area has no `elementFullSize`, as Compose gives accessibility only the part
    that is left. So a dense list at a scrollable edge can fail the unit. The remedy is the target's: 48 dp of its own.
  - A selected tab or radio button that is its own label (text and `selectable` on one composable) has none either. Compose
    1.12.1 keeps the click action of a node with `Role.Tab` or `Role.RadioButton` whose `Selected` is `true` and gives
    accessibility `isClickable = false`, for these two roles and that state only, so its node does not match. Cut by the edge,
    such a label fails the unit on `TextContrastCheck` 16. The kit does not copy that rule: the app chooses its Compose
    version, and on another one the copy could be wrong unseen. A label in a text of its own, inside the tab, has its size.
  - An element that a layer (a scale or a move) puts between two pixels can have none: the kit rounds its bounds outwards and
    Compose rounds those it gives accessibility to the nearest pixel, so the two can differ by one and match no node. Its
    unit then fails closed. Without a layer every edge is on a whole pixel.
- At `a11yFailOn: error` a `WARNING` fails nothing, and in CI a passing unit's line is not printed, so a warning there is
  not shown at all (the default is `warning`).
- `LinkPurposeUnclearCheck` 1 (`RESULT_ID_ENGLISH_LOCALE_ONLY`) is in the table: that check knows English phrases only,
  so in a configuration whose locale is not English (`fr`, `ar-XB`) link purpose is not judged.
- A result for a unit the engine was not asked for is an error for that unit, whatever the other engine says.
