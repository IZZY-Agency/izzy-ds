// Which Android rendered rules a spec's `rendered-exceptions` may cover, and what an exception calls an element (issue
// #173, design §7.5): the checks of Google's Accessibility Test Framework (ATF), a judge outside the kit that can be wrong
// on an element, and the kit's own measurement of text contrast (#167), which can be right and still not decide. Never a screenshot verdict (record the golden again). A crash, a missing render, a run that failed and a
// check that could not be done are `error` units without a rule, so no exception can name them.
import type { RuleVerdict } from '../../core/adapter.js';
import type { Finding } from '../../core/types.js';
import { unjudgedItems, type UnjudgedItems } from '../../core/unjudged.js';
import { ATF_NOT_RUN_TABLE_VERSION, contrastAtEdge, notRunAtScrollableEdge } from './atf-not-run.js';
import { MAX_ELEMENT_NAME } from './element-names.js';
import type { AtfResult, MeasuredText } from './render-results.js';

// Every check of the pinned ATF (AccessibilityCheckPreset.LATEST), by the name its rule has after `android/a11y.`. Where an
// exception may cover it: what the check judges that evidence of one's own can refute. A check of a newer ATF is refused
// until it is named here. A target at a scrollable edge that izzy-ds judges by its full size (judgedAtEdge) is
// TouchTargetSizeCheck too: ATF's rule and minimum, with the size ATF can't see, so one exception covers a target wherever
// the list is scrolled to.
export const ANDROID_CHECKS: ReadonlyMap<string, { mayBeWrong: string } | { refused: string }> = new Map([
  ['SpeakableTextPresentCheck', { mayBeWrong: 'whether an item needs a label of its own; the one beside it can say it' }],
  ['EditableContentDescCheck', { mayBeWrong: "whether a field's description hides what is typed" }],
  ['TouchTargetSizeCheck', { mayBeWrong: 'the size of an area to touch, which something around the element can extend' }],
  ['DuplicateSpeakableTextCheck', { mayBeWrong: 'whether two equal texts confuse; their places can tell them apart' }],
  ['TextContrastCheck', { mayBeWrong: "on Compose text an estimate from the picture's pixels (#167)" }],
  ['ClickableSpanCheck', { refused: "does not run on the emulator's Android version, so it has nothing to except" }],
  ['DuplicateClickableBoundsCheck', { mayBeWrong: 'whether a container that takes clicks has a use for them' }],
  ['RedundantDescriptionCheck', { mayBeWrong: 'whether a word such as "button" in a description is about the control or is content' }],
  ['ImageContrastCheck', { mayBeWrong: "an estimate from the picture's pixels; decoration needs no contrast" }],
  ['ClassNameCheck', { mayBeWrong: 'whether a type outside the standard packages is unknown to assistive technology' }],
  ['TraversalOrderCheck', { mayBeWrong: 'whether an order the developer gave is a mistake' }],
  ['LinkPurposeUnclearCheck', { mayBeWrong: 'whether a phrase says where a link leads; the sentence around it can' }],
  ['TextSizeCheck', { mayBeWrong: 'whether text can grow; ATF itself documents false positives' }],
  // the kit's own record, not a check of ATF (AtfRun.kt, WINDOW_NOT_READ)
  ['WindowNotRead', { refused: 'is a window the framework could not read: a check that was not done, not a finding' }],
]);

export const TEXT_CONTRAST_RULE = 'android/text-contrast';

// The rules besides the framework's an exception may cover, and why: what the rule judges that evidence can refute.
const OTHER_RULES: ReadonlyMap<string, { mayBeWrong: string }> = new Map([
  [TEXT_CONTRAST_RULE, { mayBeWrong: 'whether the text must be read (WCAG 1.4.3 exempts a logo and decoration), and whether one weak patch of it, a quarter of an em wide, makes it unreadable' }],
]);

export function androidExceptionRules(rule: string): RuleVerdict {
  if (OTHER_RULES.has(rule)) return { allowed: true };
  const check = /^android\/a11y\.([^/]+)$/.exec(rule)?.[1];
  if (check === undefined) return { allowed: false, why: "only android/text-contrast and the accessibility framework's checks, android/a11y.<Check>, can be excepted on android" };
  const known = ANDROID_CHECKS.get(check);
  if (known === undefined) return { allowed: false, why: `${check} is not one of the checks izzy-ds knows of the accessibility framework ${ATF_NOT_RUN_TABLE_VERSION}` };
  return 'refused' in known ? { allowed: false, why: `${check} ${known.refused}` } : { allowed: true };
}

export type Exceptable = NonNullable<NonNullable<Finding['render']>['exceptable']>;

export { MAX_ELEMENT_NAME };

/**
 * What a spec's exception may call the element of ATF's result [a]. The printed element is often its class and place, which
 * is another element's once the layout changes, and the exception would then cover what nobody looked at. So only a name of
 * its own will do (a test tag, or the resource name of a View's id), when it was the only one with it in all the windows of
 * the unit; the kit counted them in the call that judged the screen (ElementNames.kt). An element whose place is not known has none, for any
 * reason: which one the name is on is what nobody knows. The finding says that reason beside this (unplacedWhy).
 */
export function exceptable(a: AtfResult): Exceptable {
  if (a.elementUnplaced !== null) return { refused: 'its place is not known' };
  if (a.elementKind === 'none') return { refused: 'the check speaks of no one element' };
  if (a.elementName === null) return { refused: 'it has no test tag; give it a Modifier.testTag that no other element of the screen has' };
  return usable(a.elementName);
}

/**
 * What of [results] was left unjudged for a doubt, as data (issue #324): a text cut at a scrollable edge. Not what the judge
 * decides another way or a rule exempts: a cut target whose full size is large enough, contrast on an inactive control, an
 * estimate for a text the contrast unit measured. No later run finds anything there.
 */
export const atfUnjudged = (results: readonly AtfResult[]): UnjudgedItems[] =>
  unjudgedItems('android/a11y.TextContrastCheck', results.filter((a) => notRunAtScrollableEdge(a) && contrastAtEdge(a)).map((a) => {
    const name = exceptable(a);
    return { why: 'its text is cut by a scrollable edge in this configuration', ...('name' in name ? { element: name.name } : {}) };
  }));

/**
 * What a spec's exception may call the measured text [t] (#167): the name must lead to this text alone. A name of an element
 * that holds two texts (a row's title and subtitle) would cover the one nobody looked at.
 */
export function exceptableText(t: MeasuredText, cli: string): Exceptable {
  if (t.elementName === undefined) return { refused: olderKit(cli) };
  if (t.elementName === null) return { refused: 'no test tag leads to this text; give the text a Modifier.testTag that no other element of the screen has (the tag of an element around it counts only where that element merges its descendants)' };
  const { name, texts } = t.elementName;
  const verdict = usable(t.elementName);
  if ('refused' in verdict || texts === 1) return verdict;
  return { refused: texts === 0 ? NOT_IN_TREE : `${texts} texts of the screen go by the name ${name}; give this text a Modifier.testTag of its own` };
}

const olderKit = (cli: string): string => `this project's copy of the kit is older than this izzy-ds and reports no test tag; run ${cli} update`;
const NOT_IN_TREE = "its name was not in the screen's own tree when it was judged";

/** The name when it is one an exception can use: of one element only, and neither blank nor too long. */
function usable({ name, count }: { name: string; count: number }): Exceptable {
  if (name.length > MAX_ELEMENT_NAME) return { refused: `its test tag is longer than ${MAX_ELEMENT_NAME} characters; give it a shorter one` };
  if (name.trim() === '') return { refused: 'its test tag is only white space; give it one that no other element of the screen has' };
  if (count === 0) return { refused: NOT_IN_TREE };
  if (count > 1) return { refused: `${count} elements of the screen have the name ${name}; give each one a Modifier.testTag of its own` };
  return { name };
}
