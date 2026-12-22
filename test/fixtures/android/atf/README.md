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

`src/adapters/android/atf-not-run.ts` is the table these test.
