# Real ATF results of one box (Plan 6 Task 19)

Both files are real output, not test inputs: every result ATF 4.1.1 gave for `Box(Modifier.size(30.dp).clickable {})`
under Robolectric 4.17, SDK 35, `GraphicsMode.NATIVE`, with `AccessibilityValidator()` (the LATEST preset),
`setRunChecksFromRootView(true)` and no screen capture. One line per result: check, type, result id, the id's constant
in that check, element, message.

- `box-jvm.tsv`: with the kit's fingerprint swap (`runJvmAtf`), so ATF reads Compose's semantics nodes. 55 results:
  2 `ERROR` (`TouchTargetSizeCheck` 3, `SpeakableTextPresentCheck` 4) and 53 `NOT_RUN`, every one of them "does not apply
  to this element". The emulator gave the same 55 lines (Task 20).
- `box-jvm-blind.tsv`: the same box without the swap: ATF cannot read the Compose node. 55 `NOT_RUN` and no `ERROR`; the
  ids on the node (`NOT_VISIBLE`, `NOT_CLICKABLE`) are untrue, and `SpeakableTextPresentCheck` 6
  (`RESULT_ID_UNSUPPORTED_COMPOSE_CONTENT`) on `AndroidComposeView` is the one sign of the blindness.

# Real results of the example's components (Plan 6 Task 22)

Every result ATF 4.1.1 gave for one unit of the Compose example (`examples/izzy`) in the kit's preview tester's nightly
JVM run (Roborazzi 1.77.0, Robolectric, SDK 35, `GraphicsMode.NATIVE`, density 2.75, `runJvmAtf` with the validator's
default screen capture), copied from the run's result file into the same columns plus one more,
`elementOrAncestorNotEnabled` (the kit records it beside each result). Nothing is edited.

- `card-default-fr-jvm.tsv`: Card, `default`, `izzy.light.ltr.default.fr`. 98 results, all `NOT_RUN`: the "does not
  apply" ids, among them one `LinkPurposeUnclearCheck` 1 for the whole screen (the check knows English only), plus
  `TextContrastCheck` 4 and `TextSizeCheck` 6 on its three text nodes. From a run after the kit began to set the default
  locale to the preview's while ATF runs; before that the JVM never gave id 1, even in French.
- `button-disabled-en-jvm.tsv` and `button-loading-en-jvm.tsv`: Button, `disabled` and `loading`,
  `izzy.light.ltr.default.en`. 78 results each, among them the label's `TextContrastCheck` 4 and then its estimate,
  `WARNING` 11 (2.87 from estimated colours), on an element whose `elementOrAncestorNotEnabled` is `true`: the label is
  an enabled `TextView` inside the not-enabled button node.

The two box files above predate the column, and `atfTsv` reads it as `false` for them: the box,
`Box(Modifier.size(30.dp).clickable {})`, has no node that is not enabled (`clickable` is enabled by default).

`src/adapters/android/atf-not-run.ts` is the table these test.
