// What a unit lists of what its checks left unjudged (issue #324). Test inputs: the rule, the reasons and the names are made up.
import { describe, expect, it } from 'vitest';
import { UNJUDGED_MOST, unjudgedItems } from '../../src/core/unjudged.js';

const RULE = 'web/made-up';

describe('unjudgedItems', () => {
  it('groups by reason, and names an element once for the rule', () => {
    expect(unjudgedItems(RULE, [{ why: 'w1', element: 'a' }, { why: 'w2', element: 'b' }, { why: 'w1', element: 'c' }, { why: 'w1', element: 'a' }, { why: 'w2', element: 'a' }])).toEqual([
      { rule: RULE, why: 'w1', elements: ['a', 'c'] }, { rule: RULE, why: 'w2', elements: ['b'] },
    ]);
    expect(unjudgedItems(RULE, [])).toEqual([]);
  });

  it('keeps the wider of the two for an element that is given both ways', () => {
    expect(unjudgedItems(RULE, [{ why: 'w', element: 'a' }, { why: 'w', element: 'a', inside: true }, { why: 'w', element: 'b' }])).toEqual([
      { rule: RULE, why: 'w', elements: ['a'], inside: true }, { rule: RULE, why: 'w', elements: ['b'] },
    ]);
  });

  it('says which has no name an exception can use, and which nobody can name', () => {
    expect(unjudgedItems(RULE, [{ why: 'w1' }, { why: 'w2', unknown: true }, { why: 'w1', element: 'a' }])).toEqual([
      { rule: RULE, why: 'w1', elements: ['a'], unnamed: true }, { rule: RULE, why: 'w2', elements: [], more: true },
    ]);
  });

  it('lists at most UNJUDGED_MOST elements and reasons together, and says there are more', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ why: 'w', element: `e${i}` }));
    const [full] = unjudgedItems(RULE, many(UNJUDGED_MOST - 1));
    expect([full!.elements.length, full!.more]).toEqual([UNJUDGED_MOST - 1, undefined]);
    const [over] = unjudgedItems(RULE, many(UNJUDGED_MOST));
    expect([over!.elements.length, over!.more]).toEqual([UNJUDGED_MOST - 1, true]);
    // reasons count too, also those that name nothing: a page of thousands of reasons lists no more than one of thousands of elements
    const reasons = unjudgedItems(RULE, Array.from({ length: 500 }, (_, i) => ({ why: `w${i}`, unknown: true as const })));
    expect(reasons).toHaveLength(UNJUDGED_MOST);
    const dropped = unjudgedItems(RULE, [{ why: 'w', element: 'a' }, { why: 'v', element: 'b' }], 3);
    expect(dropped).toEqual([{ rule: RULE, why: 'w', elements: ['a'], more: true }]);
    // one that was named before the bound is not "more"
    expect(unjudgedItems(RULE, [{ why: 'w', element: 'a' }, { why: 'w', element: 'a' }], 2)).toEqual([{ rule: RULE, why: 'w', elements: ['a'] }]);
  });
});
