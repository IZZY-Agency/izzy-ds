// Which Android rendered rules a spec's `rendered-exceptions` may cover, and what an exception calls an element (issue
// #173, design §7.5): the checks of Google's Accessibility Test Framework (ATF), a judge outside the kit that can be wrong
// on an element. Never a screenshot verdict (record the golden again). A crash, a missing render, a run that failed and a
// check that could not be done are `error` units without a rule, so no exception can name them.
import type { RuleVerdict } from '../../core/adapter.js';
import type { Finding } from '../../core/types.js';
import { ATF_NOT_RUN_TABLE_VERSION } from './atf-not-run.js';
import type { AtfResult } from './render-results.js';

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

export function androidExceptionRules(rule: string): RuleVerdict {
  // another rule than the framework's joins here, beside this pattern, with its reason (android/text-contrast, #167)
  const check = /^android\/a11y\.([^/]+)$/.exec(rule)?.[1];
  if (check === undefined) return { allowed: false, why: "only the accessibility framework's checks, android/a11y.<Check>, can be excepted on android" };
  const known = ANDROID_CHECKS.get(check);
  if (known === undefined) return { allowed: false, why: `${check} is not one of the checks izzy-ds knows of the accessibility framework ${ATF_NOT_RUN_TABLE_VERSION}` };
  return 'refused' in known ? { allowed: false, why: `${check} ${known.refused}` } : { allowed: true };
}

const NO_ELEMENT = /^(?:window \d+: )?none$/;

/** The longest name an exception can use. The kit cuts a longer one to one character more (ElementNames.kt). */
export const MAX_ELEMENT_NAME = 200;

/**
 * What a spec's exception may call the element of ATF's result [a]. The printed element is often its class and place, which
 * is another element's once the layout changes, and the exception would then cover what nobody looked at. So only a name of
 * its own will do (a test tag, or the resource name of a View's id), when it was the only one with it in all the windows of
 * the unit; the kit counted them in the call that judged the screen (ElementNames.kt). [cli] is how this project runs izzy-ds.
 */
export function exceptable(a: AtfResult, cli: string): NonNullable<NonNullable<Finding['render']>['exceptable']> {
  if (a.elementName === undefined) return { refused: `this project's copy of the kit is older than this izzy-ds and reports no test tag; run ${cli} update` };
  if (a.elementName === null) {
    return { refused: NO_ELEMENT.test(a.element) ? 'the check speaks of no one element' : 'it has no test tag; give it a Modifier.testTag that no other element of the screen has' };
  }
  const { name, count } = a.elementName;
  if (name.length > MAX_ELEMENT_NAME) return { refused: `its test tag is longer than ${MAX_ELEMENT_NAME} characters; give it a shorter one` };
  if (name.trim() === '') return { refused: 'its test tag is only white space; give it one that no other element of the screen has' };
  if (count === 0) return { refused: "its name was not in the screen's own tree when it was judged" };
  if (count > 1) return { refused: `${count} elements of the screen have the name ${name}; give each one a Modifier.testTag of its own` };
  return { name };
}
