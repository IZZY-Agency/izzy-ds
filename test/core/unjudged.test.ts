// What a unit lists of what its checks left unjudged (issue #324). Test inputs: the rule, the reasons and the names are made up.
import { describe, expect, it } from 'vitest';
import { UNJUDGED_MOST, unjudgedField, unjudgedItems, unjudgedSize } from '../../src/core/unjudged.js';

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

  it('lists at most so many elements and reasons together, and says there are more', () => {
    const { items } = UNJUDGED_MOST;
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ why: 'w', element: `e${i}` }));
    const [full] = unjudgedItems(RULE, many(items - 1));
    expect([full!.elements.length, full!.more]).toEqual([items - 1, undefined]);
    const [over] = unjudgedItems(RULE, many(items));
    expect([over!.elements.length, over!.more]).toEqual([items - 1, true]);
    // reasons count too, also those that name nothing
    const reasons = unjudgedItems(RULE, Array.from({ length: items + 1 }, (_, i) => ({ why: `w${i}` })));
    expect([reasons.length, reasons.at(-1)!.more]).toEqual([items, true]);
    // one that was named before the bound is not "more"
    expect(unjudgedItems(RULE, [...many(items - 1), { why: 'w', element: 'e0' }])[0]!.more).toBeUndefined();
    // the bound is each rule's own
    const two = unjudgedField([{ rule: 'a', items: many(items - 1) }, { rule: 'b', items: many(items - 1) }]);
    expect(two.map((g) => [g.rule, g.elements.length, g.more])).toEqual([['a', items - 1, undefined], ['b', items - 1, undefined]]);
  });

  // review 1 of #345, finding 4: 200 names are no bound when one can have 100,000 characters
  it('leaves out a name that is too long, never a part of it, and cuts a reason', () => {
    const { name, why } = UNJUDGED_MOST;
    expect(unjudgedItems(RULE, [{ why: 'w', element: 'x'.repeat(name) }, { why: 'w', element: 'y'.repeat(name + 1) }])).toEqual([{ rule: RULE, why: 'w', elements: ['x'.repeat(name)], more: true }]);
    expect(unjudgedItems(RULE, [{ why: 'v'.repeat(why + 1), element: 'a' }])).toEqual([{ rule: RULE, why: 'v'.repeat(why), elements: ['a'] }]);
  });

  it('keeps the whole field below its size over all rules, and leaves no rule unsaid', () => {
    const long = (r: number) => Array.from({ length: 150 }, (_, i) => ({ why: `reason ${i % 3}`, element: `${r}-${i}-`.padEnd(1_900, 'x') }));
    const rules = Array.from({ length: 40 }, (_, r) => ({ rule: `rule-${r}`, items: long(r) }));
    const field = unjudgedField(rules);
    expect(unjudgedSize(field)).toBeLessThanOrEqual(UNJUDGED_MOST.size);
    expect(unjudgedSize(field)).toBeGreaterThan(UNJUDGED_MOST.size - 2_000);
    for (const { rule } of rules) expect(field.some((g) => g.rule === rule && g.more === true), rule).toBe(true);
    // reasons alone reach it too
    const reasons = unjudgedItems(RULE, Array.from({ length: 150 }, (_, i) => ({ why: `${i}`.padEnd(1_900, 'x'), unknown: true as const })));
    expect(unjudgedSize(reasons)).toBeLessThanOrEqual(UNJUDGED_MOST.size);
    expect(reasons.length).toBeLessThan(30);
  });

  it('gives nothing for a rule that left nothing', () => {
    expect(unjudgedField([{ rule: 'a', items: [] }, { rule: 'b', items: [{ why: 'w', element: 'x' }] }])).toEqual([{ rule: 'b', why: 'w', elements: ['x'] }]);
    expect(unjudgedSize([{ rule: 'ab', why: 'cde', elements: ['f', 'gh'] }])).toBe(8);
  });
});
