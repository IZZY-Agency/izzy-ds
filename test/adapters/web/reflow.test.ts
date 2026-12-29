// The reflow check (WCAG 1.4.10, issue #125) without a browser: which renderings it takes, what it decides from the two
// measurements, and the unit and findings it gives. Test inputs: the measurements and the brand names are made up.
import { describe, expect, it } from 'vitest';
import type { Config } from '../../../src/core/config.js';
import { renderedUnitId } from '../../../src/check/units.js';
import { BUDGETS, readPageContent, type ContentItem, type PageContent, type UnsureItem } from '../../../src/adapters/web/rendered/cut-content.js';
import { defaultLooks } from '../../../src/adapters/web/rendered/matrix.js';
import type { RenderUnit } from '../../../src/adapters/web/rendered/plan-file.js';
import { doubtfulCount, firstMove, parkedCount, reflowFaults, reflowUnjudged, unjudgedNote } from '../../../src/adapters/web/rendered/reflow.js';
import { impeccableUnits, unitResults } from '../../../src/adapters/web/rendered/run-rendered.js';
import type { ThemesManifest } from '../../../src/adapters/web/tokens/output.js';

const themes: ThemesManifest = {
  v: 1, prefix: 'fx', brands: ['a', 'b'], appearances: ['light', 'dark', 'high-contrast'], default: { brand: 'b', appearance: 'dark' },
  projection: { brand: 'b', appearance: 'dark' }, tailwind: {},
};
const cfg = { sourceLocale: 'en', locales: ['en', 'fr'] } as Config;
const look = { brand: 'b', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' } as const;

describe('defaultLooks', () => {
  it("is the default brand's default look at pr, one per brand at nightly, none at edit", () => {
    expect(defaultLooks(themes, cfg, 'edit')).toEqual([]);
    expect(defaultLooks(themes, cfg, 'pr')).toEqual([look]);
    expect(defaultLooks(themes, cfg, 'nightly')).toEqual([{ ...look, brand: 'a' }, look]);
  });
});

const NONE = { shadow: 0, shape: 0, frame: 0, blank: 0, bound: 0, margin: 0, spacing: 0, end: 0, edge: 0 };
const content = (c: Partial<PageContent>): PageContent => ({ scrolls: [], cut: [], whole: [], unsure: [], missing: [], unjudged: NONE, rtl: false, incomplete: null, ...c });
const item = (name: string, more: Partial<ContentItem> = {}): ContentItem => ({ id: '', kind: 'a', name, place: name, key: '0', ...more });
const cut = (name: string, element: string, by: number, more: Partial<ContentItem> = {}) => ({ ...item(name, more), element, by, gone: false });

describe('readPageContent', () => {
  it('takes a measurement as it is', () => {
    const c = content({
      scrolls: [{ element: 'x', by: 1 }], cut: [cut('k', 'x', 9)], whole: [item('k', { place: 'b#0', key: '1#0' }), item('k', { place: 'b#1', key: '1#1' })],
      unsure: [{ ...item('k', { place: 'c', key: '2' }), why: 'shape' }], missing: [{ key: '3', element: '', how: 'removed' }], unjudged: { ...NONE, shape: 1, frame: 2 },
    });
    expect(readPageContent(c, 'reflow')).toEqual(c);
  });

  it.each([
    ['no object', 'x'], ['a missing list', { ...content({}), cut: undefined }], ['a list that is none', { ...content({}), whole: {} }],
    ['a number that is none', { ...content({}), cut: [cut('k', 'x', NaN)] }], ['an endless one', { ...content({}), scrolls: [{ element: 'x', by: Infinity }] }],
    ['a name that is no text', { ...content({}), whole: [{ ...item('k'), name: 5 }] }], ['a name too long', { ...content({}), whole: [item('k'.repeat(201))] }],
    ['a path too long', { ...content({}), cut: [cut('k', 'x'.repeat(10_001), 9)] }],
  ])('refuses %s', (_, answer) => {
    expect(() => readPageContent(answer, 'reflow')).toThrow(/^the page's answer to the reflow measurement can't be read, so nothing was checked: /);
  });

  const nth = (n: number) => item('k', { place: `p${n}`, key: `${n}` });
  const unsure = (n: number, why: UnsureItem['why']): UnsureItem => ({ ...nth(n), why });
  const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => nth(from + i));
  it.each<[string, Partial<PageContent>, string]>([
    ['less than nothing cut off', { cut: [cut('k', 'x', -4)] }, 'cut.0.by'], ['nothing cut off', { cut: [cut('k', 'x', 0)] }, 'cut.0.by'],
    ['a part of a px', { cut: [cut('k', 'x', 1.5)] }, 'cut.0.by'], ['nothing past the edge', { scrolls: [{ element: 'x', by: 0 }] }, 'scrolls.0.by'],
    ['less than no frame', { unjudged: { ...NONE, frame: -1 } }, 'unjudged.frame'], ['half a frame', { unjudged: { ...NONE, frame: 0.5 } }, 'unjudged.frame'],
    ['more frames than elements', { unjudged: { ...NONE, frame: 20_001 } }, 'unjudged.frame'],
    ['a bound of nothing', { incomplete: { what: 'elements', most: 0 } }, 'incomplete.most'],
    ['a key that is none', { whole: [item('k', { key: 'k' })] }, 'whole.0.key'],
    ['one item cut and whole', { cut: [cut('k', 'x', 9, { place: 'p', key: '1' })], whole: [nth(0), item('k', { place: 'p', key: '2' })] }, 'whole.1.place'],
    ['one key for two items', { cut: [cut('k', 'x', 9, { place: 'p', key: '1' })], whole: [item('k', { place: 'q', key: '1' })] }, 'whole.0.key'],
    ['one item judged and not', { whole: [nth(1)], unsure: [{ ...nth(1), why: 'shape' }] }, 'unsure.0.place'],
    ['one item there and missing', { whole: [nth(1)], missing: [{ key: '1', element: 'x', how: 'lost' }] }, 'missing.0.key'],
    ['one element past the edge twice', { scrolls: [{ element: 'x', by: 1 }, { element: 'x', by: 2 }] }, 'scrolls.1.element'],
    ['a text not judged that no count tells', { unsure: [unsure(1, 'margin')] }, 'unjudged.margin'], ['a count that no text has', { unjudged: { ...NONE, blank: 1 } }, 'unjudged.blank'],
    ['a text past an end that is not known, that no count tells', { unsure: [unsure(1, 'end')] }, 'unjudged.end'], ['a count of such ends that no text has', { unjudged: { ...NONE, end: 1 } }, 'unjudged.end'],
    ['a text cut by an edge that is not known, that no count tells', { unsure: [unsure(1, 'edge')] }, 'unjudged.edge'], ['a count of such edges that no text has', { unjudged: { ...NONE, edge: 1 } }, 'unjudged.edge'],
    ['a count of another reason', { unsure: [unsure(1, 'spacing')], unjudged: { ...NONE, bound: 1 } }, 'unjudged.bound'],
    ['a text under a shape that no count tells', { unsure: [unsure(1, 'shape')] }, 'unjudged.shape'], ['more shapes than texts under them', { unsure: [unsure(1, 'shape')], unjudged: { ...NONE, shape: 2 } }, 'unjudged.shape'],
    ['a text not judged for a frame', { unsure: [{ ...nth(1), why: 'frame' as 'shape' }], unjudged: { ...NONE, frame: 1 } }, 'unsure.0.why'],
    ['more items than are measured, with those not judged', { whole: many(10_000), unsure: Array.from({ length: 10_001 }, (_, i) => unsure(10_000 + i, 'margin')), unjudged: { ...NONE, margin: 10_001 } }, 'whole'],
    ['more items than are measured', { cut: many(10_001).map((i) => ({ ...cut('k', 'x', 9), ...i })), whole: many(10_000, 10_001) }, 'whole'],
  ])('refuses %s, and says where', (_, answer, where) => {
    expect(() => readPageContent(content(answer), 'reflow')).toThrow(`the page's answer to the reflow measurement can't be read, so nothing was checked: ${where}: `);
  });

  it('takes as many items as are measured', () => {
    expect(readPageContent(content({ whole: many(20_000) }), 'reflow').whole).toHaveLength(20_000);
    // the walk counts the elements in <body>: it, and <html> for what no element accounts for, come on top
    const wide = (n: number) => content({ scrolls: Array.from({ length: n }, (_, i) => ({ element: `x${i}`, by: 1 })) });
    expect(readPageContent(wide(20_002), 'reflow').scrolls).toHaveLength(20_002);
    expect(() => readPageContent(wide(20_003), 'reflow')).toThrow(/so nothing was checked: scrolls: /);
    // <body> may have a shadow root, and it and <html> a shape; a frame is an element in <body>
    for (const [kind, most] of [['shadow', 20_001], ['frame', 20_000]] as const) {
      expect(readPageContent(content({ unjudged: { ...NONE, [kind]: most } }), 'reflow').unjudged[kind]).toBe(most);
      expect(() => readPageContent(content({ unjudged: { ...NONE, [kind]: most + 1 } }), 'reflow')).toThrow(`so nothing was checked: unjudged.${kind}: `);
    }
    // under a shape: each text node, and each element in <body> and <body> itself as a control
    const held = (n: number) => content({ unsure: Array.from({ length: n }, (_, i) => unsure(i, 'shape')), unjudged: { ...NONE, shape: 20_002 } });
    expect(readPageContent(held(40_001), 'reflow').unsure).toHaveLength(40_001);
    expect(() => readPageContent(held(40_002), 'reflow')).toThrow(/so nothing was checked: unsure: /);
    const lost = (n: number) => content({ missing: Array.from({ length: n }, (_, i) => ({ key: `${i}`, element: '', how: 'removed' as const })) });
    expect(readPageContent(lost(40_001), 'text spacing').missing).toHaveLength(40_001);
    expect(() => readPageContent(lost(40_002), 'text spacing')).toThrow(/so nothing was checked: missing: /);
    // what a shape holds is counted by the shape alone, whatever it holds
    const shaped = content({ whole: many(20_000), unsure: Array.from({ length: 9 }, (_, i) => unsure(20_000 + i, 'shape')), unjudged: { ...NONE, shape: 2 } });
    expect(readPageContent(shaped, 'reflow')).toEqual(shaped);
  });

  it('refuses a measurement that stopped before the end of the page', () => {
    for (const what of BUDGETS) {
      expect(() => readPageContent(content({ incomplete: { what, most: 5 } }), 'reflow')).toThrow(`the page has more than 5 ${what}, more than the reflow check measures, so nothing was checked`);
    }
  });
});

describe('reflowFaults', () => {
  it('takes every element that makes the page scroll', () => {
    expect(reflowFaults(content({ scrolls: [{ element: 'x', by: 9 }, { element: 'html', by: 30 }] }), null)).toEqual([
      { element: 'x', by: 9, why: 'scrolls' }, { element: 'html', by: 30, why: 'scrolls' },
    ]);
  });

  it('takes what is cut at the narrow width only where the wide one shows it whole, once per element with the largest loss', () => {
    const narrow = content({ cut: [cut('k1', 'nav', 5), cut('k2', 'nav', 20), cut('k3', 'nav', 90), cut('k4', 'aside', 40)] });
    const wide = content({ whole: [item('k1'), item('k2'), item('k4')], cut: [cut('k3', 'nav', 90)] });
    expect(reflowFaults(narrow, wide)).toEqual([{ element: 'nav', by: 20, why: 'cut', text: 'k2' }, { element: 'aside', by: 40, why: 'cut', text: 'k4' }]);
  });

  it('names an element once when it both makes the page scroll and is cut', () => {
    const narrow = content({ scrolls: [{ element: 'x', by: 9 }], cut: [cut('k', 'x', 20)] });
    expect(reflowFaults(narrow, content({ whole: [item('k')] }))).toEqual([{ element: 'x', by: 9, why: 'scrolls' }]);
  });

  describe('the same item at both widths', () => {
    const why = (c: Partial<ContentItem>, wide: Partial<PageContent>) => reflowFaults(content({ cut: [cut('More', 'x', 9, { place: 'li 2', ...c })] }), content(wide)).map((f) => f.why);
    it('is the one with its text and element, wherever it is', () => {
      expect(why({}, { whole: [item('More', { place: 'li 1' })] })).toEqual(['cut']);
      expect(why({}, { cut: [cut('More', 'x', 9, { place: 'li 1' })] })).toEqual([]);
    });
    it('is the one with its id, first and alone, whatever another one says', () => {
      const [a, b] = [item('More', { id: 'a', place: 'li 1' }), cut('More', 'x', 9, { id: 'b', place: 'li 2' })];
      expect(why({ id: 'a' }, { whole: [a], cut: [b] })).toEqual(['cut']);
      expect(why({ id: 'b', place: 'li 1' }, { whole: [a], cut: [b] })).toEqual([]);
      // "Menu" at 320 px is "All products" at 1280 px, where another link says "Menu"
      const [products, menu] = [{ id: 'products', name: 'All products' }, { id: '', name: 'Menu', place: 'li 2' }];
      expect(why({ ...products, name: 'Menu' }, { whole: [item('', products)], cut: [cut('', 'x', 9, menu)] })).toEqual(['cut']);
      expect(why({ ...products, name: 'Menu' }, { whole: [item('', menu)], cut: [cut('', 'x', 9, products)] })).toEqual([]);
      // the element with the id may be another one there
      expect(why({ id: 'a', kind: 'h4' }, { whole: [a] })).toEqual(['cut']);
    });
    it('is never one without its id; an id that several elements have, at either width, leaves it to the text', () => {
      expect(why({ id: 'a' }, { whole: [item('More', { id: 'b' })] })).toEqual(['unmatched']);
      expect(why({}, { whole: [item('More', { id: 'b' })] })).toEqual(['cut']);
      expect(why({ id: 'a' }, { whole: [item('More')] })).toEqual(['unmatched']);
      const row = [item('More', { id: 'row', place: 'li 1' }), item('Less', { id: 'row', place: 'li 3' })];
      expect(why({ id: 'row' }, { whole: row.slice(0, 1), cut: [cut('Less', 'x', 9, { id: 'row', place: 'li 2' })] })).toEqual(['cut']);
      expect(why({ id: 'row', name: 'New' }, { whole: [...row, item('Next', { id: 'row', place: 'li 4' })] })).toEqual(['unmatched']);
      const rows = content({ cut: [cut('More', 'x', 9, { id: 'row', place: 'li 1' }), cut('Less', 'y', 9, { id: 'row', place: 'li 2' })] });
      expect(reflowFaults(rows, content({ whole: [item('Less', { id: 'row' })], cut: [cut('More', 'x', 9)] })).map((f) => [f.element, f.why])).toEqual([['y', 'cut']]);
    });
    it('is, among those with its text, rather one that has the same shared id, or none as it has', () => {
      const wide = { whole: [item('More', { id: 'row', place: 'li 5' }), item('Less', { id: 'row', place: 'li 6' })], cut: [cut('More', 'x', 9, { place: 'li 1' })] };
      expect(why({ id: 'row' }, wide)).toEqual(['cut']);
      expect(why({}, wide)).toEqual([]);
    });
    it('is, in an element with an id that holds several texts, the one with its text, or else in its place', () => {
      const of = (name: string, place: string) => item(name, { id: 'a', place });
      expect(why({ id: 'a', place: 'p#0' }, { whole: [of('More', 'p#2')], cut: [cut('Less', 'x', 9, { id: 'a', place: 'p#0' })] })).toEqual(['cut']);
      expect(why({ id: 'a', place: 'p#2' }, { whole: [of('Even more', 'p#2')], cut: [cut('Less', 'x', 9, { id: 'a', place: 'p#0' })] })).toEqual(['cut']);
    });
    it('is, among equals that differ, the one in its place; without one the item has nothing to compare it with', () => {
      const wide = { whole: [item('More', { place: 'li 1' })], cut: [cut('More', 'x', 9, { place: 'li 2' })] };
      expect(why({}, wide)).toEqual([]); // a closed menu that holds a link the page also shows
      expect(why({ place: 'li 1' }, wide)).toEqual(['cut']);
      expect(why({ place: 'li 3' }, wide)).toEqual(['unmatched']);
    });
    it('is never another element or an item of the same place with another text', () => {
      expect(why({}, { whole: [item('More', { kind: 'button' }), item('Less', { place: 'li 2' })] })).toEqual(['unmatched']);
      expect(why({}, {})).toEqual(['unmatched']);
    });
  });

  it('takes an item that only the narrow page has when part of it is in view, and counts it as parked when none is', () => {
    const [part, none] = [cut('part', 'x', 9), { ...cut('none', 'y', 99, { place: 'li 1#0' }), gone: true }];
    const narrow = content({ cut: [part, none, { ...none, name: 'more of it', place: 'li 1#2' }, { ...none, name: 'next', place: 'li 2#0' }] });
    expect(reflowFaults(narrow, content({}))).toEqual([{ element: 'x', by: 9, why: 'unmatched', text: 'part' }]);
    expect(parkedCount(narrow, content({}))).toBe(2);
    // the wide page has it: whole there it is cut, cut there too it is hidden on purpose, and neither is parked
    const both = content({ whole: [item('none'), item('more of it')], cut: [cut('next', 'y', 9)] });
    expect(reflowFaults(content({ cut: narrow.cut.slice(1) }), both)).toEqual([{ element: 'y', by: 99, why: 'cut', text: 'none' }]);
    expect(parkedCount(narrow, both)).toBe(0);
    expect(parkedCount(content({}), null)).toBe(0);
  });

  it('fails nothing by a wide page that has the item and cannot judge it, whatever the reason, and counts it', () => {
    const narrow = content({ cut: [cut('k', 'x', 9), cut('l', 'x', 9, { place: 'l#0' }), cut('m', 'x', 9, { place: 'l#2' })] });
    const wide = (why: UnsureItem['why']) => content({ unsure: ['k', 'l', 'm'].map((name) => ({ ...item(name), why })) });
    for (const why of ['shape', 'blank', 'margin', 'spacing', 'end', 'edge'] as const) expect([why, reflowFaults(narrow, wide(why)), doubtfulCount(narrow, wide(why)), parkedCount(narrow, wide(why))]).toEqual([why, [], 2, 0]);
    // cut there too, or not judged there, alike in all but their place: neither makes it fail, and which it is can't be told
    const neither = content({ cut: [cut('k', 'x', 9, { place: 'p' })], unsure: [{ ...item('k', { place: 'q' }), why: 'shape' }] });
    expect([reflowFaults(content({ cut: [cut('k', 'x', 9)] }), neither), doubtfulCount(content({ cut: [cut('k', 'x', 9)] }), neither)]).toEqual([[], 1]);
    // one that is judged whole and one that isn't, alike in all but their place: which it is can't be told, so it has no match
    const both = content({ whole: [item('k', { place: 'p' })], unsure: [{ ...item('k', { place: 'q' }), why: 'shape' }] });
    expect([reflowFaults(content({ cut: [cut('k', 'x', 9)] }), both), doubtfulCount(content({ cut: [cut('k', 'x', 9)] }), both)]).toEqual([[{ element: 'x', by: 9, why: 'unmatched', text: 'k' }], 0]);
    expect([doubtfulCount(narrow, content({})), doubtfulCount(content({}), null)]).toEqual([0, 0]);
  });

  it('counts what the narrow page cannot judge when it asks whether an id is of one element', () => {
    // two elements share the id there, one of them not judged: the id alone decides nothing, the text does
    const narrow = content({ cut: [cut('k', 'x', 9, { id: 'i' })], unsure: [{ ...item('l', { id: 'i' }), why: 'blank' }] });
    expect(reflowFaults(narrow, content({ whole: [item('k', { place: 'elsewhere' })], cut: [cut('other', 'x', 9, { id: 'i' })] }))).toEqual([{ element: 'x', by: 9, why: 'cut', text: 'k' }]);
  });

  it('refuses to judge a cut without the wide measurement', () => {
    expect(() => reflowFaults(content({ cut: [cut('k', 'x', 9)] }), null)).toThrow(/wide/);
  });
});

describe('firstMove', () => {
  const at = (c: Partial<PageContent>, d: Partial<PageContent>, wide = false) => firstMove(content(c), content(d), wide);
  const k = (by: number, more: object = {}) => ({ ...cut('k', 'x', by, { place: 'p#0' }), ...more });

  it('is null for what changes no verdict: a text in its place, a loss within a pixel, what is whole at the narrow width', () => {
    expect(at({ cut: [k(9)], whole: [item('10:01', { place: 'b#0' })] }, { cut: [k(10, { name: 'l' })], whole: [item('10:02', { place: 'b#0' }), item('new')] })).toBeNull();
    expect(at({ whole: [item('10:01', { place: 'b#0' })] }, { whole: [item('10:02', { place: 'b#0' })] }, true)).toBeNull();
    expect(at({ scrolls: [{ element: 'x', by: 9 }] }, { scrolls: [{ element: 'x', by: 8 }] })).toBeNull();
    expect(at({ unjudged: { ...NONE, frame: 1 } }, {})).toBeNull();
  });

  it.each([
    [{ scrolls: [{ element: 'x', by: 9 }] }, { scrolls: [{ element: 'x', by: 11 }] }, 'x: 9 px past the edge of the page, then 11 px past the edge of the page'],
    [{}, { scrolls: [{ element: 'html', by: 9 }] }, 'html: not past the edge of the page, then 9 px past the edge of the page'],
    [{ cut: [k(9)] }, { cut: [k(11)] }, '"k" (p#0): cut off by 9 px, then cut off by 11 px'],
    [{ cut: [k(9)] }, { cut: [k(9, { gone: true })] }, '"k" (p#0): cut off by 9 px, then wholly out of view by 9 px'],
    [{ cut: [k(9, { name: '' })] }, {}, 'a control (p#0): cut off by 9 px, then not cut off'],
  ])('names the first that moved at the narrow width', (a, b, says) => {
    expect(at(a, b)).toBe(says);
  });

  it('names at the wide width what is no longer whole too', () => {
    const whole = [item('k', { place: 'p#0' })];
    expect(at({ whole }, { cut: [k(9)] }, true)).toBe('"k" (p#0): entirely in view, then cut off by 9 px');
    expect(at({ whole }, {}, true)).toBe('"k" (p#0): entirely in view, then not there');
  });
});

describe('unjudgedNote', () => {
  it('names in one sentence each kind the page has, or is null', () => {
    expect(unjudgedNote(NONE, 0)).toBeNull();
    expect(unjudgedNote({ ...NONE, shadow: 2, shape: 1, frame: 3 }, 0)).toBe('not judged for being cut off at 320 px: content in a shadow root (2 on this page), content under a clip-path or a mask (1 on this page), content in a frame (3 on this page)');
    expect(unjudgedNote({ ...NONE, frame: 1 }, 2)).toBe('not judged for being cut off at 320 px: content in a frame (1 on this page), 2 elements exist only at 320 px and lie wholly out of view');
    expect(unjudgedNote({ ...NONE, blank: 2 }, 0, 1)).toBe('not judged for being cut off at 320 px: text in a mirrored, turned or vertical box, cut off by no more than its letter spacing (2 on this page), 1 element is cut off there and can\'t be judged at 1280 px');
    expect(unjudgedNote({ ...NONE, end: 2 }, 0)).toBe("not judged for being cut off at 320 px: content that runs out of a box with layout containment, where how far a region or the page scrolls to it can't be told (2 on this page)");
    expect(unjudgedNote({ ...NONE, edge: 2 }, 0)).toBe("not judged for being cut off at 320 px: content that a script scrolled out of view, in an absolute box that a box around it may or may not hold, or at the edge of a box that is scaled, mirrored or turned, of a cell with collapsed borders or in no table, or of an <html> that cuts into a scrolling region, where what cuts it off can't be told, or text of a font under 2 px that loses half a px or less (2 on this page)");
    expect(unjudgedNote(NONE, 0, 2)).toBe("not judged for being cut off at 320 px: 2 elements are cut off there and can't be judged at 1280 px");
  });
});

const unit: RenderUnit = {
  id: renderedUnitId('web', 'Button', 'default', look, 'reflow'), component: 'Button', state: 'default', config: { ...look }, url: 'http://127.0.0.1:1/x', checks: ['reflow'], screenshot: '',
};

describe('the reflow unit', () => {
  const results = (o: object) => unitResults(unit, { id: unit.id, ...o }, undefined, true, 'unused');

  it('passes, fails with web/reflow findings, or is an error; it has no screenshot unit', () => {
    expect(results({ reflow: [] })).toEqual([{ unit: unit.id, scope: 'web', stage: 'rendered', outcome: 'pass', findings: [] }]);
    const failed = results({ reflow: [{ element: 'nav', by: 203, why: 'scrolls' }, { element: 'p', by: 24, why: 'cut', text: 'Real text' }, { element: 'a', by: 5, why: 'unmatched' }] });
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ unit: unit.id, outcome: 'fail' });
    expect(failed[0]!.findings.map((f) => [f.rule, f.render?.element, f.render?.check])).toEqual([['web/reflow', 'nav', 'reflow'], ['web/reflow', 'p', 'reflow'], ['web/reflow', 'a', 'reflow']]);
    expect(failed[0]!.findings[0]!.message).toBe(
      'at 320 CSS px wide the page scrolls sideways: this element ends 203 px past its edge (WCAG 1.4.10); let it wrap or shrink, or put content that needs two dimensions (a table, a map, code) in a region that scrolls by itself');
    expect(failed[0]!.findings[1]!.message).toBe(
      '"Real text" is whole at 1280 CSS px wide and cut off by 24 px at 320 (WCAG 1.4.10); let it wrap or shrink, or, where the page shows it another way, add a rendered exception with that reason to the spec');
    expect(failed[0]!.findings[2]!.message).toBe(
      'a control is cut off by 5 px at 320 CSS px wide, and nothing at 1280 px is clearly the same to compare it with (WCAG 1.4.10); let it wrap or shrink, or, where the page shows it another way or hides it on purpose, add a rendered exception with that reason to the spec');
    expect(results({ error: 'HTTP 500' })).toMatchObject([{ unit: unit.id, outcome: 'error', detail: 'HTTP 500' }]);
    expect(results({})).toMatchObject([{ unit: unit.id, outcome: 'error', detail: 'the reflow check recorded no result' }]);
  });

  it('says of what no element accounts for that the check could not name it, not that the page itself is too wide', () => {
    expect(results({ reflow: [{ element: 'html', by: 280, why: 'scrolls' }] })[0]!.findings.map((f) => [f.render?.element, f.message])).toEqual([['html',
      'at 320 CSS px wide the page scrolls sideways by 280 px, from something the check could not name (WCAG 1.4.10); look for what is no element of its own, such as a ::before or ::after that reaches past the edge, and let it wrap or shrink']]);
  });

  it('says of an <html> that cuts what runs out of it that it is what makes the page scroll', () => {
    expect(results({ reflow: [{ element: 'html', by: 280, root: true, why: 'scrolls' }] })[0]!.findings.map((f) => [f.render?.element, f.message])).toEqual([['html',
      'at 320 CSS px wide the page scrolls sideways: <html> itself ends 280 px past its edge, and with its paint containment nothing in it reaches farther (WCAG 1.4.10); let the width of <html> shrink with the window']]);
  });

  it('sends a finding of a route, which has no spec, to the baseline', () => {
    const route: RenderUnit = { ...unit, id: 'web:rendered:route:/services@x#reflow', component: '', state: '', route: '/services' };
    const reflow = [{ element: 'p', by: 24, why: 'cut', text: 'Real text' }, { element: 'a', by: 5, why: 'unmatched' }];
    const messages = unitResults(route, { id: route.id, reflow } as Parameters<typeof unitResults>[1], undefined, true, 'unused')[0]!.findings.map((f) => f.message);
    expect(messages).toEqual([
      '"Real text" is whole at 1280 CSS px wide and cut off by 24 px at 320 (WCAG 1.4.10); let it wrap or shrink, or, where the page shows it another way, accept this finding into the baseline with that reason (check --accept): a route has no spec to hold an exception',
      'a control is cut off by 5 px at 320 CSS px wide, and nothing at 1280 px is clearly the same to compare it with (WCAG 1.4.10); let it wrap or shrink, or, where the page shows it another way or hides it on purpose, accept this finding into the baseline with that reason (check --accept): a route has no spec to hold an exception',
    ]);
  });

  it('says in the detail what it could not look at', () => {
    expect(results({ reflow: [], reflowNotes: ['test note'] })).toMatchObject([{ outcome: 'pass', detail: 'test note' }]);
  });

  it("never carries impeccable's findings, which belong to the unit at 1280 px", () => {
    const main: RenderUnit = { ...unit, id: renderedUnitId('web', 'Button', 'default', look), checks: ['visual', 'axe'] };
    expect(impeccableUnits([main, unit], { ...look })).toEqual([main]);
  });
});

// issue #324: what the note counts, as data, by the path an exception would use
describe('reflowUnjudged', () => {
  const unsure = (place: string, key: string, why: UnsureItem['why']): UnsureItem => ({ ...item('x', { place, key }), why });

  it('names the element of each item that was not judged, a text by its element, and says that a finding may name one around it', () => {
    const narrow = content({ unsure: [unsure('body > p:nth-of-type(1)#0', '1#0', 'edge'), unsure('body > button:nth-of-type(1)', '2', 'shape')], unjudged: { ...NONE, edge: 1, shape: 1 } });
    expect(reflowUnjudged(narrow, null)).toEqual([
      { why: expect.stringContaining('content that a script scrolled out of view'), element: 'body > p:nth-of-type(1)', inside: true },
      { why: 'content under a clip-path or a mask', element: 'body > button:nth-of-type(1)', inside: true },
    ]);
  });

  it('names a shadow root and a frame by its host, and says so where a host is counted and not named', () => {
    const hosts = [{ place: 'body > x-a:nth-of-type(1)', why: 'shadow' as const }, { place: 'body > iframe:nth-of-type(1)', why: 'frame' as const }];
    const both = [{ why: 'content in a shadow root', element: hosts[0]!.place, inside: true }, { why: 'content in a frame', element: hosts[1]!.place, inside: true }];
    expect(reflowUnjudged(content({ hosts, unjudged: { ...NONE, shadow: 1, frame: 1 } }), null)).toEqual(both);
    expect(reflowUnjudged(content({ hosts, unjudged: { ...NONE, shadow: 1, frame: 2 } }), null)).toEqual([...both, { why: 'content in a frame', unknown: true }]);
    expect(reflowUnjudged(content({ unjudged: { ...NONE, shadow: 1 } }), null)).toEqual([{ why: 'content in a shadow root', unknown: true }]);
  });

  it('names what is parked and what is doubtful at 1280 px by the element a finding would name, and nothing that was judged', () => {
    const [parked, doubtful, both, lost, only] = ['p', 'd', 'b', 'l', 'o'].map((n, i) => cut(n, `el-${n}`, 5, { place: n, key: String(i) }));
    const narrow = content({ cut: [{ ...parked!, gone: true }, doubtful!, { ...both!, gone: true }, lost!, only!], whole: [item('w', { place: 'w', key: '9' })] });
    const wide = content({ cut: [both!], whole: [item('l', { place: 'l', key: '3' })], unsure: [unsure('d', '1', 'edge')].map((u) => ({ ...u, name: 'd' })), unjudged: { ...NONE, edge: 1 } });
    expect([parkedCount(narrow, wide), doubtfulCount(narrow, wide)]).toEqual([1, 1]);
    expect(reflowFaults(narrow, wide).map((f) => f.element)).toEqual(['el-l', 'el-o']);
    expect(reflowUnjudged(narrow, wide)).toEqual([
      { why: 'content that exists only at 320 px and lies wholly out of view', element: 'el-p' },
      { why: "content cut off at 320 px that can't be judged at 1280 px", element: 'el-d' },
    ]);
  });

  it('is empty for a page that was judged whole', () => {
    expect(reflowUnjudged(content({ whole: [item('w')] }), null)).toEqual([]);
  });
});

it('a page that names more hosts than it counts is refused', () => {
  const hosts = [{ place: 'a', why: 'shadow' as const }, { place: 'b', why: 'shadow' as const }];
  expect(readPageContent(content({ hosts, unjudged: { ...NONE, shadow: 2 } }), 'reflow').hosts).toEqual(hosts);
  expect(() => readPageContent(content({ hosts, unjudged: { ...NONE, shadow: 1, frame: 1 } }), 'reflow')).toThrow('unjudged.shadow: 1, with 2 in hosts');
  expect(() => readPageContent({ ...content({ unjudged: { ...NONE, shadow: 1 } }), hosts: [{ place: 'a', why: 'shape' }] }, 'reflow')).toThrow('hosts.0.why');
});
