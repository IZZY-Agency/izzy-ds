// What a check that ran left unjudged, as data (issue #324): a unit's `detail` says it to a person, and an accepted
// exception for such an item has not been shown to match nothing (check/rendered-exceptions.ts). Only a doubt is listed. What a
// rule exempts for good (an inactive control, a system bar) is judged: no run will find anything there.

/** What one rule left unjudged in a unit for one reason (`CheckUnitResult.unjudged`). */
export interface UnjudgedItems {
  rule: string;
  why: string;
  elements: string[]; // as an exception names them, each once for its rule
  // a finding on one of `elements` may name an element around it: they are paths, and an ancestor's is the start of its own
  inside?: true;
  unnamed?: true; // some have no name an exception can use, so only `elements: all` covers them
  more?: true; // there are others whose names are not here: past UNJUDGED_MOST, or not known
}

/** The most a unit lists for one rule, elements and reasons together: a unit's result goes into the report and the cache. */
export const UNJUDGED_MOST = 200;

/** One item left unjudged; without `element` no exception can name it, or with `unknown` nobody knows what it is called. */
export interface UnjudgedItem {
  why: string;
  element?: string;
  inside?: true;
  unknown?: true;
}

/** `items` of `rule` by reason, each element once and at most `most` in all; past it, a group says there are more. */
export function unjudgedItems(rule: string, items: readonly UnjudgedItem[], most = UNJUDGED_MOST): UnjudgedItems[] {
  const groups = new Map<string, UnjudgedItems>();
  const seen = new Set<string>();
  let listed = 0;
  // `inside` first: it is the wider of the two for an element that is given both ways
  for (const item of [...items.filter((i) => i.inside), ...items.filter((i) => !i.inside)]) {
    if (item.element !== undefined && seen.has(item.element)) continue;
    const key = JSON.stringify([item.why, item.inside === true]);
    let group = groups.get(key);
    if (listed + (group === undefined ? 1 : 0) + (item.element === undefined ? 0 : 1) > most) {
      const said = group ?? [...groups.values()].at(-1);
      if (said !== undefined) said.more = true;
      continue;
    }
    if (group === undefined) {
      groups.set(key, (group = { rule, why: item.why, elements: [], ...(item.inside ? { inside: true } : {}) }));
      listed += 1;
    }
    if (item.element !== undefined) {
      seen.add(item.element);
      group.elements.push(item.element);
      listed += 1;
    } else if (item.unknown) group.more = true;
    else group.unnamed = true;
  }
  return [...groups.values()];
}
