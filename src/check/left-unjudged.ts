// What a unit that ran left unjudged (`CheckUnitResult.unjudged`, core/unjudged.ts) against what a team accepted: an
// exception of a spec (rendered-exceptions.ts, issue #324) or an entry of the baseline (baseline-ops.ts, issue #358). This is
// the one place that matches the two, so that neither is called stale or fixed for a doubt of the measurement.
import type { RenderedException } from '../core/seams.js';
import type { CheckUnitResult, Platform } from '../core/types.js';
import { ANY_RULE, type UnjudgedItems } from '../core/unjudged.js';

/** The rule and the elements something accepted speaks of, by the names an exception uses. */
export type Accepted = Pick<RenderedException, 'rule' | 'elements'>;

/** What a unit left unjudged of it, in words, and what tells it: an item the unit names, or its list, which isn't complete. */
export interface Left {
  what: string;
  by: 'name' | 'unlisted';
}

const ofRule = (rule: string, r: CheckUnitResult): UnjudgedItems[] => (r.unjudged ?? []).filter((left) => left.rule === rule || left.rule === ANY_RULE);

/** Which of those that `left` names `e` selects, in words; undefined when it selects none. */
function selects(e: Accepted, left: UnjudgedItems): string | undefined {
  if (e.elements === 'all') {
    const [first, ...rest] = left.elements;
    if (first !== undefined) return rest.length === 0 && left.more === undefined && left.unnamed === undefined ? first : `${first} and others`;
    return left.unnamed ? 'elements no exception can name' : undefined;
  }
  const named = e.elements;
  return left.elements.find((el) => named.some((n) => n === el || (left.inside === true && el.startsWith(`${n} > `))));
}

/**
 * What of `e` the unit `r` left unjudged, so that it doesn't show that nothing is there; undefined when it judged all of it.
 * An element is told by the name a finding would give it, and with `inside` by that of any element around it too, as a
 * finding names the outermost one that is cut: what is accepted for a container so stays while anything inside it is unjudged.
 * `unlisted`: no name matched, and it stays only because the unit's list is not complete.
 */
export function leftUnjudged(e: Accepted, r: CheckUnitResult): Left | undefined {
  const own = ofRule(e.rule, r);
  for (const left of own) {
    const what = selects(e, left);
    if (what !== undefined) return { what: `${what} for ${e.rule}: ${left.why}`, by: 'name' };
  }
  // others are there that aren't listed, so one of them may be the accepted one; the reason beside `more` is not theirs
  return own.some((left) => left.more)
    ? { what: `everything for ${e.rule}, and its list of that is not complete: there was more than it holds, or something it has no name for`, by: 'unlisted' }
    : undefined;
}

/**
 * Whether a platform's findings print an element by the name an exception uses, which is the one `unjudged` lists. A baseline
 * entry keeps the printed one alone, so only then can it be told from the items listed. Android's are two kinds of string: a
 * text contrast finding prints `Button at 10,20 (80x40 px)` where the unit lists the test tag `save`, and the accessibility
 * framework's prints the second element with the tag `row` as `row (2)`. iOS numbers its elements in the same way.
 */
const PRINTS_THE_NAME: Readonly<Record<Platform, boolean>> = { web: true, android: false, ios: false };

/**
 * Whether the unit `r` left unjudged what a baseline entry speaks of, by the `element` it prints on its `platform`: the
 * `element`, by the match of an exception that names it (leftUnjudged); or its `rule`, when what the unit left can't be told
 * from the element. That is so when the unit's list is not complete, and, where a platform doesn't print the exception's name,
 * whenever it lists anything of the rule: an entry that stays too long costs a line, one removed too soon a failure for
 * nothing new.
 */
export function entryLeftUnjudged({ platform, rule, element }: { platform: Platform; rule: string; element: string }, r: CheckUnitResult): 'element' | 'rule' | undefined {
  const left = leftUnjudged({ rule, elements: [element] }, r);
  if (left !== undefined) return left.by === 'name' ? 'element' : 'rule';
  return !PRINTS_THE_NAME[platform] && ofRule(rule, r).length > 0 ? 'rule' : undefined;
}
