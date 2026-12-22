// Which ATF `NOT_RUN` results mean "this check does not apply here" (Plan 6 Task 22, the coordinator's ruling on NOT_RUN).
//
// ATF reports one `NOT_RUN` result for every pair of a check and an element the check does not apply to: a small Compose
// box gives 53 of them, all harmless. A `NOT_RUN` can also mean "the check could not be done" (no screen capture, Compose
// content not evaluated), and that must never pass silently. The two are told apart only by the result id ATF gives the
// result, per check. This table lists the pairs (check, result id) that mean "does not apply", read from ATF's own source;
// the rendered stage's judge drops them, and fails a unit on any other `NOT_RUN`, including an id this table does not know
// (a newer ATF): unknown fails closed.
//
// Blindness stays caught: when ATF cannot read Compose's semantics nodes (Robolectric without the fingerprint swap), it
// gives ids from this table that are not true of the node (NOT_VISIBLE, NOT_CLICKABLE), and beside them
// SpeakableTextPresentCheck 6 (RESULT_ID_UNSUPPORTED_COMPOSE_CONTENT), which is not here and so fails the unit.

import type { AtfResult } from './render-results.js';

/**
 * The ATF version the table was read from. The kit's catalog pins the ATF a run uses; a test fails when the two differ, so
 * the ids of a new version are read from its source before this number changes.
 */
export const ATF_NOT_RUN_TABLE_VERSION = '4.1.1';
/**
 * google/Accessibility-Test-Framework-for-Android at this commit ("Updated Maven version to 4.1.1", 2024-03-29; the
 * repository has no tags). Paths are under
 * `src/main/java/com/google/android/apps/common/testing/accessibility/framework/checks/`.
 */
export const ATF_NOT_RUN_TABLE_SOURCE = 'c65cab02b2a845c29c3da100d6adefd345a144e3';

/** check class's simple name → the result ids of its `NOT_RUN` results that mean "does not apply to this element". */
const PER_ELEMENT: Readonly<Record<string, readonly number[]>> = {
  SpeakableTextPresentCheck: [
    1, // RESULT_ID_NOT_VISIBLE
    2, // RESULT_ID_NOT_IMPORTANT_FOR_ACCESSIBILITY
    3, // RESULT_ID_SHOULD_NOT_FOCUS
  ],
  EditableContentDescCheck: [
    1, // RESULT_ID_NOT_IMPORTANT_FOR_ACCESSIBILITY
    3, // RESULT_ID_NOT_EDITABLE_TEXTVIEW
  ],
  TouchTargetSizeCheck: [
    1, // RESULT_ID_NOT_CLICKABLE
    2, // RESULT_ID_NOT_VISIBLE
  ],
  TextContrastCheck: [
    1, // RESULT_ID_NOT_VISIBLE
    2, // RESULT_ID_NOT_TEXT_VIEW
    3, // RESULT_ID_TEXTVIEW_EMPTY
    13, // RESULT_ID_NOT_ENABLED
  ],
  ClickableSpanCheck: [
    2, // RESULT_ID_NOT_TEXT_VIEW
    6, // RESULT_ID_VERSION_NOT_APPLICABLE: the whole check, on SDK 26 and later (element `none`)
  ],
  RedundantDescriptionCheck: [
    2, // RESULT_ID_NOT_IMPORTANT_FOR_ACCESSIBILITY
    3, // RESULT_ID_NO_CONTENT_DESC
    6, // RESULT_ID_NOT_VISIBLE
  ],
  ImageContrastCheck: [
    1, // RESULT_ID_NOT_VISIBLE
    2, // RESULT_ID_NOT_IMAGEVIEW
    6, // RESULT_ID_NOT_ENABLED
  ],
  ClassNameCheck: [
    1, // RESULT_ID_NOT_VISIBLE
    2, // RESULT_ID_NOT_IMPORTANT_FOR_ACCESSIBILITY
  ],
  TraversalOrderCheck: [
    1, // RESULT_ID_NOT_VISIBLE
    2, // RESULT_ID_NOT_IMPORTANT_FOR_ACCESSIBILITY
  ],
  LinkPurposeUnclearCheck: [
    2, // RESULT_ID_NOT_TEXT_VIEW
  ],
  TextSizeCheck: [
    1, // RESULT_ID_NOT_VISIBLE
    2, // RESULT_ID_NOT_TEXT_VIEW
    3, // RESULT_ID_TEXTVIEW_EMPTY
  ],
};

/**
 * Per screen, not per element: LinkPurposeUnclearCheck 1 (RESULT_ID_ENGLISH_LOCALE_ONLY). The check knows English phrases
 * only, and ATF gives this result (element `none`) whenever the hierarchy's locale is not English. So link purpose is
 * judged only in the configurations whose locale is English (the example's `en` keys); in the others it is not judged.
 */
const PER_SCREEN: Readonly<Record<string, readonly number[]>> = {
  LinkPurposeUnclearCheck: [1],
};

const TABLE: ReadonlyMap<string, ReadonlySet<number>> = new Map(
  [...new Set([...Object.keys(PER_ELEMENT), ...Object.keys(PER_SCREEN)])].map((check) => [
    check,
    new Set([...(PER_ELEMENT[check] ?? []), ...(PER_SCREEN[check] ?? [])]),
  ]),
);

/** Whether [a] is a `NOT_RUN` that only says its check does not apply here: one the judge neither fails on nor shows. */
export const notRunDoesNotApply = (a: AtfResult): boolean => a.type === 'NOT_RUN' && (TABLE.get(a.check)?.has(a.id) ?? false);

/** Every (check, id) pair of the table, for tests and docs. */
export const atfNotRunTable = (): ReadonlyMap<string, ReadonlySet<number>> => TABLE;
