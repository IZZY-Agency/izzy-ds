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
//
// A third rule (judgedAtEdge and notRunAtScrollableEdge, below) holds only on an element a scrollable edge cuts: there ATF
// cannot know the target's size, or finds no text on the strip to judge. The unit's detail names each such element.

import { escapeControls } from '../../core/escape.js';
import { printedElement } from './element-names.js';
import type { AtfResult, RunAtf } from './render-results.js';

/**
 * The ATF version the table was read from. The kit's catalog pins the ATF a run uses; a test fails when the two differ, so
 * the ids of a new version are read from its source before this number changes.
 */
export const ATF_NOT_RUN_TABLE_VERSION = '4.1.1';

const ATF_MODULE = 'com.google.android.apps.common.testing.accessibility.framework:accessibility-test-framework';
const ISSUES = 'https://github.com/IZZY-Agency/izzy-ds/issues';
const NAMED = 3; // how many of those that asked for a version are named

/**
 * Why the results of a run with this ATF are not judged, or null when the table was read from its version. A check and id the
 * table knows may mean something else in any other, older or newer, and nothing in a result would show it (issue #178).
 */
export function atfRefusal(engine: 'JVM' | 'emulator', atf: RunAtf, ran: { module: string; variant: string }): string | null {
  if (atf.version === ATF_NOT_RUN_TABLE_VERSION) return null;
  const framework = "Google's Accessibility Test Framework (ATF)";
  const judged = `izzy-ds reads ATF's results by a table made from version ${ATF_NOT_RUN_TABLE_VERSION}, so it judges nothing of this run.`;
  if (atf.version === null) {
    return `the ${engine} run does not say which version of ${framework} it used: Gradle found no ${ATF_MODULE} on its classpath. ${judged} ` +
      `If this project's build excludes or replaces that library, take that out`;
  }
  const version = escapeControls(atf.version);
  const more = atf.requestedBy.length - NAMED;
  // The kit adds its ATF to the tests' classpath in a run only (IzzyDsAndroidPlugin), so the command names a run
  // and passes what the adapter's own invocation of that engine passes of it: a build's rule may hang on either property
  const [component, run] = engine === 'JVM'
    ? ['UnitTest', '-Pizzyds.run=why']
    : ['AndroidTest', '-Pandroid.testInstrumentationRunnerArguments.izzyds.run=why -Pizzyds.run=why'];
  const insight = `./gradlew ${ran.module}:dependencyInsight --configuration ${ran.variant}${component}RuntimeClasspath --dependency accessibility-test-framework ${run}`;
  const asked = atf.requestedBy.length === 0
    ? `which no dependency asks for by that number, so a version range or a rule of the build sets it: \`${insight}\`, run in the Gradle project's folder, shows which`
    : `asked for by ${atf.requestedBy.slice(0, NAMED).map(escapeControls).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  return `the ${engine} run used version ${version} of ${framework}, ${asked}. ${judged} ` +
    `Where this project's own build asks for ${version}, let it ask for ${ATF_NOT_RUN_TABLE_VERSION}. ` +
    `Where a library does, izzy-ds does not judge that version yet: say so at ${ISSUES}`;
}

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
    // could-not-be-done ids, 9 (no capture), 10 (not within the capture), 14 (data hidden) and 16 (uniform colour), are not
    // in this group, so they fail the unit (16 except on a text a scrollable edge cuts, below).
    check: 'TextContrastCheck',
    id: 4,
    note: "ATF only estimates the contrast of Compose text from the screen capture's pixels; the contrast unit measures it",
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
  isEstimate(a) && a.elementOrAncestorNotEnabled;

const isEstimate = (a: AtfResult): boolean => a.type === 'WARNING' && a.check === 'TextContrastCheck' && CONTRAST_ESTIMATE_IDS.has(a.id);

/**
 * What a unit says of [estimates], ATF's estimates of too low a contrast for a text the kit measured (issue #167;
 * `measuredEstimates`), or null without one. The measurement reads the drawing and the estimate guesses from its pixels, so
 * there the estimate decides nothing; anywhere else it is the only judge, and `a11yFailOn` decides on it.
 */
export function estimateAdvice(estimates: ReadonlySet<AtfResult>): string | null {
  const at = [...new Set([...estimates].map(printedElement))];
  if (at.length === 0) return null;
  const more = at.length > MAX_NAMED ? ` and ${at.length - MAX_NAMED} more` : '';
  return `ATF's estimate finds too low a contrast at ${at.slice(0, MAX_NAMED).join(', ')}${more}, which decides nothing: the contrast unit measured ${at.length === 1 ? 'that text' : 'those texts'}`;
}

/** What a unit says of [estimates] of a text the contrast unit read in no element (`otherTextEstimates`), or null without one. */
export function otherTextAdvice(estimates: ReadonlySet<AtfResult>): string | null {
  const at = [...new Set([...estimates].map(printedElement))];
  if (at.length === 0) return null;
  const more = at.length > MAX_NAMED ? ` and ${at.length - MAX_NAMED} more` : '';
  return `ATF's estimate at ${at.slice(0, MAX_NAMED).join(', ')}${more} is about ${at.length === 1 ? 'a text' : 'texts'} the contrast unit found in no element, so what that unit says is not about ${at.length === 1 ? 'it' : 'them'}`;
}
const MAX_NAMED = 5;

/** Whether [a] is ATF's estimate that an active text has too low a contrast. */
export const estimatedLow = (a: AtfResult): boolean => isEstimate(a) && !contrastOnInactive(a);

/**
 * What the judge does with ATF's `NOT_RUN`s of an element at a scrollable edge, such as a list's last row cut by the edge
 * of the screen. The coordinator's ruling of 2026-12-22 (Plan 6 Task 24). ATF's own fact for such an element,
 * `isAgainstScrollableEdge` (the kit records it, `elementAgainstScrollableEdge`), is needed and not enough: it is true of
 * every element that reaches an edge of a container on a side that can still scroll, so of each full-width row of a list
 * that can scroll on, cut or not. The kit therefore records the element's full size too (`elementFullSize`: as Compose lays
 * it out, a clickable's touch area, and whether the edge cuts it), only when one Compose node alone matches ATF's element.
 * - TouchTargetSizeCheck 3, 4 and 5: ATF gives the ids of a too small target the type `NOT_RUN` only for an element at a
 *   scrollable edge, whose full size it cannot know. The judge knows it: below [MIN_TARGET_DP] it is a finding
 *   ([judgedAtEdge]), and a cut target that is large enough is set aside. 48 dp is ATF's minimum away from the screen's edge
 *   (TOUCH_TARGET_MIN_HEIGHT and _WIDTH); the 32 dp it allows at that edge is not for an element that only passes it.
 * - TextContrastCheck 16 (RESULT_ID_SCREENCAPTURE_UNIFORM_COLOR) is izzy-ds's rule, not ATF's: of a cut text only a strip is
 *   on the screen, with nothing on it to judge. The gap it leaves: a cut text of its background's own colour is not judged
 *   in that configuration.
 * Without the flag, a full size or the cut, each of the four fails the unit like any other check that could not be done.
 */
const EDGE_TARGET_IDS: ReadonlySet<number> = new Set([3, 4, 5]);
const EDGE_CONTRAST_ID = 16;
const MIN_TARGET_DP = 48;

const atEdge = (a: AtfResult): boolean => a.type === 'NOT_RUN' && a.elementAgainstScrollableEdge === true;
const targetAtEdge = (a: AtfResult): boolean => atEdge(a) && a.check === 'TouchTargetSizeCheck' && EDGE_TARGET_IDS.has(a.id);
/** Whether [a] says nothing of a text's contrast because only a strip of it is on the screen, at a scrollable edge. */
export const contrastAtEdge = (a: AtfResult): boolean => atEdge(a) && a.check === 'TextContrastCheck' && a.id === EDGE_CONTRAST_ID;
const tooSmall = (s: AtfResult['elementFullSize']): boolean => s != null && (s.width < MIN_TARGET_DP || s.height < MIN_TARGET_DP);

/** [a], or the `ERROR` it is when it is a `NOT_RUN` of a target at a scrollable edge whose full size is too small. */
export const judgedAtEdge = (a: AtfResult): AtfResult =>
  targetAtEdge(a) && tooSmall(a.elementFullSize)
    ? {
        ...a, type: 'ERROR',
        message: `this item's full size is ${a.elementFullSize!.width}×${a.elementFullSize!.height} dp, below ${MIN_TARGET_DP}×${MIN_TARGET_DP} dp (at a scrollable edge ATF itself does not judge it: ${a.message})`,
      }
    : a;

/** Whether [a] is a `NOT_RUN` set aside because a scrollable edge cuts its element: the judge does not fail on it. */
export const notRunAtScrollableEdge = (a: AtfResult): boolean =>
  a.elementFullSize?.cut === true && ((targetAtEdge(a) && !tooSmall(a.elementFullSize)) || contrastAtEdge(a));

/** What was not judged at a scrollable edge: one note for each thing, naming each element once, with its full size. */
const edgeNotes = (results: readonly AtfResult[]): string[] => {
  const setAside = results.filter(notRunAtScrollableEdge);
  return ([['target size', targetAtEdge], ['text contrast', contrastAtEdge]] as const).flatMap(([what, is]) => {
    const elements = new Set(setAside.filter(is).map((a) => `${printedElement(a)} (its full size is ${a.elementFullSize!.width}×${a.elementFullSize!.height} dp)`));
    return elements.size === 0 ? [] : [`${what} not judged in this configuration: cut by a scrollable edge at ${[...elements].join(', ')}`];
  });
};

/**
 * What a unit's detail says once about [results]: that contrast on an inactive control was set aside, what was not judged
 * at a scrollable edge, then the notes of what Compose text never gives ATF ([notAvailableNotes]).
 */
export const judgeNotes = (results: readonly AtfResult[]): string[] =>
  [...(results.some(contrastOnInactive) ? [INACTIVE_NOTE] : []), ...edgeNotes(results), ...notAvailableNotes(results)];

/** Whether [a] is a `NOT_RUN` that only says its check does not apply here: one the judge neither fails on nor shows. */
export const notRunDoesNotApply = (a: AtfResult): boolean => a.type === 'NOT_RUN' && (TABLE.get(a.check)?.has(a.id) ?? false);

/** Every (check, id) pair of the table, for tests and docs. */
export const atfNotRunTable = (): ReadonlyMap<string, ReadonlySet<number>> => TABLE;
