# Rendered run files, version 1 (Plan 6 Task 9)

These are example files of one JVM run, `1765200000000-a1b2`, laid out as the kit writes them. They are test inputs,
and `src/adapters/android/render-results.ts` is the schema they follow. Tasks 22 and 24 test their Kotlin against
them: the shared `resultJson` must produce a file that parses the way the example result does, field for field.

## Where a run's files go

- **JVM run** (Task 22's preview tester). The stage makes `<izzyds.out>/<izzyds.run>/` fresh before Gradle starts,
  and the kit writes only there.
  - `planned-<uuid>.json` and `gallery-<uuid>.json` go at the top of that folder.
  - Results go at `<Component>/<state>/<matrixKey>.json`, or anywhere else below the folder. Only top-level
    `planned-*` and `gallery-*` names are special; every other `.json` is read as a result.
  - The PNG of this run's capture goes inside the folder too, for example
    `screenshots/<Component>/<state>/<matrixKey>.png`.
- **Emulator run** (Task 24). `TestStorage` paths are `izzy-ds/<izzyds.run>/planned-<uuid>.json`,
  `izzy-ds/<izzyds.run>/<Component>.<state>.<matrixKey>.json` and
  `izzy-ds/<izzyds.run>/<Component>.<state>.<matrixKey>.png`. The stage reads every
  `<module>/build/outputs/connected_android_test_additional_output/**/izzy-ds/<run>/` folder, one per device.
  - A folder of another run beside it is never read.
  - The run-id subfolder is a change from the plan's flat `izzy-ds/*.json`. AGP leaves earlier runs' files in that
    output folder.

## Result file (`RenderUnitResult`)

| Field | Type | Meaning |
|---|---|---|
| `version` | `1` | Any other version is refused. |
| `run` | `izzyds.run` | Must equal this run's id. It matches `^[A-Za-z0-9][A-Za-z0-9-]{0,63}$`. |
| `engine` | `"jvm"` or `"emulator"` | Must be the engine that wrote it. |
| `component`, `state` | string | The `@DsState` / gallery entry. |
| `matrixKey` | string | Always `MatrixConfig.key`. |
| `screenshot` | object or `null` | `path` is this run's capture, relative to the run folder. It must resolve to a `.png` inside the folder. A link or a path outside is an error. |
| `screenshot.roborazzi` | object or `null` | The JVM run's verdict, copied from Roborazzi's `CaptureResult`. It is `null` on the emulator. |
| `roborazzi.type` | `"added"`, `"changed"`, `"unchanged"` or `"recorded"` | `CaptureResult.type`. |
| `roborazzi.diffPercentage` | number or `null` | `CaptureResult.Changed.diffPercentage`. |
| `roborazzi.golden`, `actual`, `compare` | string or `null` | `goldenFile`, `actualFile` and `compareFile`, absolute or relative to the module folder. They are shown in findings only once they resolve inside the repository. |
| `a11y` | list or `null` | ATF results. `null` means ATF did not run. |
| `a11y[].check` | string | The ATF check class's simple name, `^[A-Za-z][A-Za-z0-9_]*$`. The rule id becomes `android/a11y.<check>`. |
| `a11y[].type` | `ERROR`, `WARNING`, `INFO`, `NOT_RUN`, `RESOLVED` or `SUPPRESSED` | |
| `a11y[].element`, `message` | string | |
| `pseudoApplied` | boolean or `null` | Required to be `true` for `en-XA` and `ar-XB` keys. |
| `error` | string or `null` | The throwable's text when rendering failed. |

Unknown keys are refused.

`planned-*.json` is `{ version: 1, run, engine, planned: [{ component, state, matrixKey }] }`. The tester writes it
when the test task starts. If none is present, the stage reports that the test task did not run for this run id.

`gallery-*.json` is `{ version: 1, run, entries: [{ component, state }] }`.
