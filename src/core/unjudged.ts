// What a check that ran left unjudged, as data (issue #324): a unit's `detail` says it to a person, and an accepted
// exception for such an item has not been shown to match nothing, nor a baseline entry to be fixed (check/left-unjudged.ts). Only a doubt is listed. What a
// rule exempts for good (an inactive control, a system bar) is judged: no run will find anything there.

/** What one rule left unjudged in a unit for one reason (`CheckUnitResult.unjudged`). */
export interface UnjudgedItems {
  rule: string;
  why: string;
  elements: string[]; // as an exception names them, each once for its rule
  // a finding on one of `elements` may name an element around it: they are paths, and an ancestor's is the start of its own
  inside?: true;
  unnamed?: true; // some have no name an exception can use, so only `elements: all` covers them
  more?: true; // there are others whose names are not here: past UNJUDGED_MOST, or not known. It speaks of the rule, not of `why`
}

/** The `rule` of an entry that speaks for every rule of its unit: there were more of them than the field has room to name. */
export const ANY_RULE = '*';
/** The `why` of an entry that only says `more`: not even its rule's first reason had room. */
const NO_ROOM = 'more than this list has room for';

/**
 * What a unit keeps of it at most (review 1 of #345): the names are a page's own, so nothing else bounds them, and a run's units
 * all go into one report, one string of Node's, at most some 500 million characters. What is left out is told by `more`.
 */
export const UNJUDGED_MOST = {
  items: 200, // elements and reasons together, for one rule: more than a component's state has
  name: 2_000, // characters of an element's name: a DOM path of some 80 levels. A name isn't cut, as that would be another's
  why: 2_000, // characters of a reason, as many as the Android kit may give; a longer one is cut
  size: 50_000, // characters of the whole field, by `unjudgedSize`: thousands of units stay far below the limit of a string
} as const;

/** How many characters the names and reasons of a unit's field have. */
export const unjudgedSize = (field: readonly Pick<UnjudgedItems, 'rule' | 'why' | 'elements'>[]): number =>
  field.reduce((n, g) => n + g.rule.length + g.why.length + g.elements.reduce((m, el) => m + el.length, 0), 0);

/** One item left unjudged; without `element` no exception can name it, or with `unknown` nobody knows what it is called. */
export interface UnjudgedItem {
  why: string;
  element?: string;
  inside?: true;
  unknown?: true;
}

/** `items` of one rule: `unjudgedField` of it alone. */
export const unjudgedItems = (rule: string, items: readonly UnjudgedItem[]): UnjudgedItems[] => unjudgedField([{ rule, items }]);

/**
 * A unit's whole field, by rule and reason, within UNJUDGED_MOST: each element once for its rule, and a group that says `more`
 * for each rule something is left out of. Every rule given with an item has a group, or ANY_RULE has one for those whose names
 * alone have no room, so none goes unsaid. `rule` is the name the unit stores, since its length counts. It never throws: this
 * is data beside a verdict, and must not turn one into an error.
 */
export function unjudgedField(lists: readonly { rule: string; items: readonly UnjudgedItem[] }[]): UnjudgedItems[] {
  const out: UnjudgedItems[] = [];
  // `inside` first: it is the wider of the two for an element that is given both ways
  const given = lists.filter((l) => l.items.length > 0).map(({ rule, items }) => ({
    rule, items: [...items.filter((i) => i.inside), ...items.filter((i) => !i.inside)].map((i) => ({ ...i, why: i.why.slice(0, UNJUDGED_MOST.why) })),
  }));
  // an entry that only says `more` is paid for, for each rule, before anything is listed
  const least = (rule: string) => rule.length + NO_ROOM.length;
  let size = given.reduce((n, { rule }) => n + least(rule), 0);
  let rules = given;
  if (size > UNJUDGED_MOST.size) {
    size = least(ANY_RULE);
    rules = given.filter(({ rule }) => {
      const fits = size + least(rule) <= UNJUDGED_MOST.size;
      if (fits) size += least(rule);
      return fits;
    });
  }
  for (const { rule, items } of rules) {
    const groups = new Map<string, UnjudgedItems>();
    const seen = new Set<string>();
    let listed = 0;
    for (const { why, element, inside, unknown } of items) {
      if (element !== undefined && seen.has(element)) continue;
      const key = JSON.stringify([why, inside === true]);
      let group = groups.get(key);
      if (group === undefined) {
        const cost = groups.size === 0 ? why.length - NO_ROOM.length : rule.length + why.length; // the first takes that entry's place
        if (listed + 1 > UNJUDGED_MOST.items || size + cost > UNJUDGED_MOST.size) {
          if (groups.size === 0) {
            groups.set('', { rule, why: NO_ROOM, elements: [] });
            listed += 1;
          }
          [...groups.values()].at(-1)!.more = true;
          continue;
        }
        groups.set(key, (group = { rule, why, elements: [], ...(inside ? { inside: true } : {}) }));
        listed += 1;
        size += cost;
      }
      if (element === undefined) {
        if (unknown) group.more = true;
        else group.unnamed = true;
      } else if (element.length > UNJUDGED_MOST.name || listed + 1 > UNJUDGED_MOST.items || size + element.length > UNJUDGED_MOST.size) group.more = true;
      else {
        seen.add(element);
        group.elements.push(element);
        listed += 1;
        size += element.length;
      }
    }
    out.push(...groups.values());
  }
  if (rules.length < given.length) out.push({ rule: ANY_RULE, why: NO_ROOM, elements: [], more: true });
  return out;
}
