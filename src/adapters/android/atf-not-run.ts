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
//
// A second group, "not available on Compose text" (below), holds the NOT_RUNs that say ATF cannot get from a Compose text
// node what its exact check needs. They fail nothing either, but a unit's detail names each once.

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
 * only, and ATF gives this result (element `none`) whenever the default locale is not English; the kit's JVM run sets
 * that to the preview's locale (JvmAtf.kt). So link purpose is judged only in the configurations whose language is
 * English (the example's `en` and `en-XA` keys); in the others it is not judged.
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

/**
 * What Compose text never gives ATF: a `NOT_RUN` that neither fails a unit nor is listed in its detail, but whose note the
 * detail names once, so a reader knows what ATF did not judge. A Compose node reaches ATF as its `AccessibilityNodeInfo`
 * (`ViewHierarchyElementAndroid`, L500-508): it has no `android.widget.TextView` behind it, so ATF has no text colour, no
 * background colour and no text size for it. Read from ATF at [ATF_NOT_RUN_TABLE_SOURCE]; the coordinator's ruling of
 * 2026-12-22 (Plan 6 Task 22).
 */
const NOT_AVAILABLE_ON_COMPOSE_TEXT: readonly { check: string; id: number; note: string }[] = [
  {
    // RESULT_ID_COULD_NOT_GET_TEXT_COLOR. TextContrastCheck.runCheckOnHierarchy (L258-260) adds this lightweight NOT_RUN
    // and then runs attemptHeavyweightEval (L845-997) on the same element: an estimate from the screen capture's pixels,
    // silent when the contrast is enough, WARNING 11, 12 or 15 when it is not (never an ERROR). The estimate's own
    // could-not-be-done ids, 9 (no capture), 10 (not within the capture), 14 (data hidden) and 16 (uniform colour), are in
    // no group, so they fail the unit.
    check: 'TextContrastCheck',
    id: 4,
    note: "text contrast on Compose text is ATF's estimate from the screen capture's pixels, which can only warn",
  },
  {
    // RESULT_ID_TEXT_SIZE_NOT_AVAILABLE, element `none` (TextSizeCheck L278-286)
    check: 'TextSizeCheck',
    id: 6,
    note: 'text size not judged by ATF on Compose text',
  },
];

/** The note of [a] when it is a `NOT_RUN` of what Compose text never gives ATF, else `null`. */
export const notRunNotAvailable = (a: AtfResult): string | null =>
  a.type === 'NOT_RUN' ? (NOT_AVAILABLE_ON_COMPOSE_TEXT.find((g) => g.check === a.check && g.id === a.id)?.note ?? null) : null;

/**
 * The notes of [results]' `NOT_RUN`s of what Compose text never gives ATF, each once, in the table's order: a unit's
 * detail shows them.
 */
export const notAvailableNotes = (results: readonly AtfResult[]): string[] => {
  const seen = new Set(results.map(notRunNotAvailable).filter((n) => n !== null));
  return NOT_AVAILABLE_ON_COMPOSE_TEXT.map((g) => g.note).filter((n) => seen.has(n));
};

/** Every (check, id) pair of the "not available on Compose text" group, for tests and docs. */
export const atfNotAvailableTable = (): ReadonlyMap<string, ReadonlySet<number>> =>
  new Map(NOT_AVAILABLE_ON_COMPOSE_TEXT.map((g) => [g.check, new Set([g.id])]));

/**
 * ATF's own rule for a view that is not enabled, applied to Compose: its text contrast is not judged (TextContrastCheck 13,
 * RESULT_ID_NOT_ENABLED; WCAG 1.4.3 exempts an inactive control). Compose marks the control's node not enabled and leaves
 * the text inside it enabled, so ATF never applies the rule and estimates the contrast of a disabled or loading label. The
 * judge sets aside only the estimate's findings, TextContrastCheck 11 (RESULT_ID_TEXTVIEW_HEURISTIC_CONTRAST_NOT_SUFFICIENT),
 * 12 (…_BORDERLINE) and 15 (RESULT_ID_CUSTOMIZED_TEXTVIEW_HEURISTIC_CONTRAST_NOT_SUFFICIENT), and only on an element that
 * is, or sits inside, a not-enabled one (the kit records it, `elementOrAncestorNotEnabled`). Every other finding on such an
 * element still counts, and so does an ERROR with one of these ids: ATF 4.1.1 gives them as warnings only, so an ERROR is
 * not the estimate this rule knows. The coordinator's ruling of 2026-12-22 (Plan 6 Task 22).
 */
const CONTRAST_ESTIMATE_IDS: ReadonlySet<number> = new Set([11, 12, 15]);
const INACTIVE_NOTE = 'text contrast not judged on an inactive control (WCAG 1.4.3)';

/** Whether [a] is a text contrast finding on an inactive control: one the judge neither fails on nor lists. */
export const contrastOnInactive = (a: AtfResult): boolean =>
  a.type === 'WARNING' && a.check === 'TextContrastCheck' && CONTRAST_ESTIMATE_IDS.has(a.id) && a.elementOrAncestorNotEnabled;

/**
 * What a unit's detail says once about [results]: that contrast on an inactive control was set aside, then the notes of
 * what Compose text never gives ATF ([notAvailableNotes]).
 */
export const judgeNotes = (results: readonly AtfResult[]): string[] =>
  [...(results.some(contrastOnInactive) ? [INACTIVE_NOTE] : []), ...notAvailableNotes(results)];

/** Whether [a] is a `NOT_RUN` that only says its check does not apply here: one the judge neither fails on nor shows. */
export const notRunDoesNotApply = (a: AtfResult): boolean => a.type === 'NOT_RUN' && (TABLE.get(a.check)?.has(a.id) ?? false);

/** Every (check, id) pair of the table, for tests and docs. */
export const atfNotRunTable = (): ReadonlyMap<string, ReadonlySet<number>> => TABLE;
