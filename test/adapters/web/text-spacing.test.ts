// The text spacing check (WCAG 1.4.12, issue #126) without a browser: what it decides from the two measurements, and the
// unit and findings it gives. Test inputs: the measurements and the names are made up.
import { describe, expect, it } from 'vitest';
import { renderedUnitId } from '../../../src/check/units.js';
import { readPageContent, type ContentItem, type CutItem, type MissingItem, type PageContent } from '../../../src/adapters/web/rendered/cut-content.js';
import type { RenderUnit, UnitOutcome } from '../../../src/adapters/web/rendered/plan-file.js';
import { impeccableUnits, unitResults } from '../../../src/adapters/web/rendered/run-rendered.js';
import { unjudgedItems } from '../../../src/core/unjudged.js';
import { readHeld, textSpacingFaults, textSpacingNote, textSpacingUnjudged, type HeldSpacing } from '../../../src/adapters/web/rendered/text-spacing.js';

const NO_PARAGRAPH = { kept: 0, unread: 0 };
const NONE = { shadow: 0, shape: 0, frame: 0, blank: 0, bound: 0, margin: 0, spacing: 0, end: 0, edge: 0 };
const content = (c: Partial<PageContent>): PageContent => ({ scrolls: [], cut: [], whole: [], unsure: [], missing: [], unjudged: NONE, rtl: false, incomplete: null, ...c });
const item = (name: string, more: Partial<ContentItem> = {}): ContentItem => ({ id: '', kind: 'p', name, place: `${name}#0`, key: more.place ?? `${name}#0`, ...more });
const cut = (name: string, element: string, by: number, more: Partial<CutItem> = {}): CutItem => ({ ...item(name, more), element, by, gone: false, ...more });
const missing = (key: string, how: MissingItem['how'], element = '') => ({ key, how, element });

describe('textSpacingFaults', () => {
  it('takes what is whole before and cut off after, once for each element, by what loses the most', () => {
    const before = content({ whole: [item('a'), item('b'), item('c'), item('d')] });
    const after = content({ cut: [cut('a', 'x', 5), cut('b', 'x', 9), cut('c', 'x', 7), cut('d', 'y', 3, { gone: true })] });
    expect(textSpacingFaults(before, after)).toEqual([{ element: 'x', by: 9, text: 'b' }, { element: 'y', by: 3, text: 'd' }]);
  });

  it('leaves out what is cut off without the spacing too, what is there only with it, and what makes the page scroll', () => {
    const before = content({ cut: [cut('a', 'x', 5)] });
    const after = content({ scrolls: [{ element: 'x', by: 50 }], cut: [cut('a', 'x', 50), cut('new', 'y', 9)] });
    expect(textSpacingFaults(before, after)).toEqual([]);
  });

  it('tells an item by itself, wherever it is and whatever it says by then', () => {
    const [was, now] = [{ key: '7#0', place: 'p#0' }, { key: '7#0', place: 'elsewhere#0' }];
    expect(textSpacingFaults(content({ whole: [item('12:00', was), item('b')] }), content({ cut: [cut('12:01', 'x', 5, now)] }))).toEqual([{ element: 'x', by: 5, text: '12:01' }]);
    for (const other of ['8#0', '7#1', '7']) expect(textSpacingFaults(content({ whole: [item('same', was)] }), content({ cut: [cut('same', 'x', 5, { ...was, key: other })] }))).toEqual([]);
  });

  it('takes what was whole and is lost, once for each element and before what is only cut there; never what was cut already', () => {
    const before = content({ whole: [item('a'), item('b'), item('c'), item('', { place: 'icon' })], cut: [cut('d', 'x', 5)] });
    const after = content({ cut: [cut('c', 'x', 50)], missing: [missing('a#0', 'lost', 'x'), missing('b#0', 'lost', 'x'), missing('icon', 'lost', 'y'), missing('d#0', 'lost', 'z')] });
    expect(textSpacingFaults(before, after)).toEqual([{ element: 'x', by: null, text: 'a' }, { element: 'y', by: null }]);
  });

  it('fails nothing of a text whose spacing is not the one asked for, and says which property that is, once for each', () => {
    const before = content({ whole: ['1#0', '1#1', '2#0', '3#0'].map((key) => item(key, { key })), unsure: [{ ...item('u', { key: '4#0' }), why: 'spacing' }], cut: [cut('c', 'x', 5, { key: '5#0' })], unjudged: { ...NONE, spacing: 1 } });
    const after = content({ cut: [cut('1', 'x', 5, { key: '1#1' }), cut('3', 'y', 5, { key: '3#0' })], missing: [missing('2#0', 'lost', 'z')], unjudged: { ...NONE, spacing: 3 } });
    const texts: HeldSpacing['texts'] = ['1#0', '1#1', '2#0', '4#0', '5#0', '9#0'].map((key) => ({ key, property: 'letter-spacing', how: 'unread' }));
    texts.push({ key: '1#0', property: 'word-spacing', how: 'unread' }, { key: '1#0', property: 'margin-block-end', how: 'kept' }, { key: '2#0', property: 'letter-spacing', how: 'kept' });
    const held = { texts, paragraphs: { kept: 2, unread: 1 } };
    expect(textSpacingFaults(before, after, held)).toEqual([{ element: 'y', by: 5, text: '3' }]);
    expect(textSpacingNote(before, after, held)).toBe("not judged for being cut off by text spacing: 1 element whose own letter-spacing kept the spacing out, 3 elements whose letter-spacing can't be told, 1 element whose word-spacing can't be told, 2 elements whose own margin-block-end kept the spacing out, 1 element whose margin-block-end can't be told");
  });

  it('judges the other texts of an element one of whose texts was put where the page keeps the spacing out', () => {
    const before = content({ whole: ['1#2', '1#3'].map((key) => item(key, { key })) });
    const after = content({ cut: [cut('1#2', 'x', 9, { key: '1#2' }), cut('1#3', 'y', 5, { key: '1#3' })] });
    expect(textSpacingFaults(before, after, { texts: [{ key: '1#2', property: 'line-height', how: 'kept' }], paragraphs: NO_PARAGRAPH })).toEqual([{ element: 'y', by: 5, text: '1#3' }]);
  });

  const met = content({ whole: [item('a', { key: '1#0' })], cut: [cut('b', 'x', 5, { key: '1#1' })], unsure: [{ ...item('c', { key: '2#0' }), why: 'shape' }] });
  it('takes an answer on the texts that were met alone, each property of one once', () => {
    const answer = (...texts: HeldSpacing['texts']) => ({ texts, paragraphs: NO_PARAGRAPH });
    const [one, more] = [{ key: '1#0', property: 'line-height', how: 'kept' }, { key: '1#0', property: 'word-spacing', how: 'kept' }] as const;
    const whole = answer(one, more, { ...one, key: '1#1' }, { ...one, key: '2#0' });
    expect(readHeld(whole, met)).toEqual(whole);
    const refused = "the page's answer to the text spacing measurement can't be read, so nothing was checked: ";
    expect(() => readHeld(answer(one, more, { ...one, how: 'unread' }), met)).toThrow(`${refused}texts.2: it was given before`);
    expect(() => readHeld(answer(one, { ...one, key: '3#0' }), met)).toThrow(`${refused}texts.1.key: no text that was met`);
  });

  it.each([['x'], [[{ key: '1#0', property: 'color', how: 'unread' }]], [[{ key: '1', property: 'letter-spacing', how: 'unread' }]], [[{ key: '1#0', property: 'letter-spacing', how: 'fine' }]]])('refuses an answer on the spacing of texts that is none: %j', (answer) => {
    expect(() => readHeld({ texts: answer, paragraphs: NO_PARAGRAPH }, met)).toThrow(/^the page's answer to the text spacing measurement can't be read, so nothing was checked: /);
  });

  it.each([[{ kept: -1, unread: 0 }], [{ kept: 0, unread: 0.5 }], [{ kept: 1 }], [undefined]])('refuses an answer on the spacing of paragraphs that is none: %j', (paragraphs) => {
    expect(readHeld({ texts: [], paragraphs: { kept: 1, unread: 2 } }, met)).toEqual({ texts: [], paragraphs: { kept: 1, unread: 2 } });
    expect(() => readHeld({ texts: [], paragraphs }, met)).toThrow(/^the page's answer to the text spacing measurement can't be read, so nothing was checked: paragraphs/);
  });

  it('fails nothing that the page removed or hid', () => {
    const before = content({ whole: [item('a'), item('b')] });
    expect(textSpacingFaults(before, content({ missing: [missing('a#0', 'removed'), missing('b#0', 'hidden', 'x')] }))).toEqual([]);
  });

  it('gives a control without a name no text, and at most 80 characters of a long one', () => {
    const before = content({ whole: [item('', { place: 'a' }), item('k'.repeat(99), { place: 'b' })] });
    expect(textSpacingFaults(before, content({ cut: [cut('', 'x', 5, { place: 'a' }), cut('k'.repeat(99), 'y', 5, { place: 'b' })] }))).toEqual([{ element: 'x', by: 5 }, { element: 'y', by: 5, text: 'k'.repeat(80) }]);
  });
});

describe('textSpacingNote', () => {
  it('says what was not looked at with the spacing, and counts the elements that are there only with it', () => {
    expect(textSpacingNote(content({}), content({}))).toBeNull();
    const after = content({
      unjudged: { ...NONE, shadow: 1, frame: 2 },
      cut: [cut('a', 'x', 5, { place: 'p#0' }), cut('b', 'x', 5, { place: 'p#2' }), cut('c', 'x', 5, { place: 'q#0' }), cut('was', 'x', 5)],
    });
    expect(textSpacingNote(content({ whole: [item('was')] }), after)).toBe(
      'not judged for being cut off by text spacing: content in a shadow root (1 on this page), content in a frame (2 on this page), 2 elements with content that is there only with the spacing, and cut off');
    expect(textSpacingNote(content({ cut: [cut('was', 'x', 5)] }), content({ cut: [cut('was', 'x', 5), cut('c', 'x', 5)] }))).toBe('not judged for being cut off by text spacing: 1 element with content that is there only with the spacing, and cut off');
  });

  it('says what was not looked at in one of the two measurements only', () => {
    expect(textSpacingNote(content({ unjudged: { ...NONE, end: 1 } }), content({}))).toBe("not judged for being cut off by text spacing: content that runs out of a box with layout containment, where how far a region or the page scrolls to it can't be told (1 on this page)");
    const [with1, with3] = [1, 3].map((shape) => content({ unjudged: { ...NONE, shape } }));
    for (const [a, b] of [[with1, with3], [with3, with1]] as const) expect(textSpacingNote(a!, b!)).toBe('not judged for being cut off by text spacing: content under a clip-path or a mask (3 on this page)');
  });

  it('counts the elements that were whole and are removed or hidden with the spacing, and no others', () => {
    const before = content({ whole: ['1#0', '1#1', '2#0', '3#0', '5#0'].map((key) => item(key, { key })), cut: [cut('x', 'x', 5, { key: '6#0' })], unsure: [{ ...item('y', { key: '7#0' }), why: 'shape' }] });
    const after = content({
      cut: [cut('y', 'y', 5, { key: '7#0' })],
      missing: [missing('1#0', 'removed'), missing('1#1', 'removed'), missing('2#0', 'removed'), missing('3#0', 'hidden', 'x'), missing('5#0', 'lost', 'x'), missing('6#0', 'removed'), missing('9#0', 'hidden')],
    });
    expect(textSpacingNote(before, after)).toBe(
      'not judged for being cut off by text spacing: 2 elements whose content is not in the page any more with the spacing, 1 element that the page hides with the spacing');
  });
});

describe('a text spacing unit', () => {
  const look = { brand: 'b', appearance: 'dark', direction: 'ltr', textSize: 'default', locale: 'en' } as const;
  const unit: RenderUnit = { id: renderedUnitId('web', 'Button', 'default', look, 'text-spacing'), component: 'Button', state: 'default', config: look, url: 'http://x/', checks: ['text-spacing'], screenshot: '' };
  const results = (o: Partial<UnitOutcome>, u = unit) => unitResults(u, { id: u.id, ...o }, undefined, true, 'unused');

  it('passes, fails with web/text-spacing findings, or is an error; it has no screenshot unit', () => {
    expect(results({ textSpacing: [] })).toEqual([{ unit: unit.id, scope: 'web', stage: 'rendered', outcome: 'pass', findings: [] }]);
    const failed = results({ textSpacing: [{ element: 'p', by: 24, text: 'Real text' }, { element: 'a', by: 5 }] });
    expect(failed).toMatchObject([{ unit: unit.id, outcome: 'fail' }]);
    expect(failed[0]!.findings.map((f) => [f.rule, f.snippet, f.render?.element, f.render?.check, f.message])).toEqual([
      ['web/text-spacing', 'Real text', 'p', 'text-spacing', '"Real text" is whole, and cut off by 24 px when a reader spaces the text out (WCAG 1.4.12: line height 1.5, letters 0.12em, words 0.16em, paragraphs 2em); let the box grow with its text (min-height for a set height, no set width), or, where the page shows it another way, add a rendered exception with that reason to the spec'],
      ['web/text-spacing', undefined, 'a', 'text-spacing', 'a control is whole, and cut off by 5 px when a reader spaces the text out (WCAG 1.4.12: line height 1.5, letters 0.12em, words 0.16em, paragraphs 2em); let the box grow with its text (min-height for a set height, no set width), or, where the page shows it another way, add a rendered exception with that reason to the spec'],
    ]);
    expect(results({ textSpacing: [{ element: 'p', by: null, text: 'Real text' }] })[0]!.findings[0]!.message).toMatch(/^"Real text" is whole, and nowhere in view when a reader spaces the text out \(/);
    expect(results({ error: 'HTTP 500' })).toMatchObject([{ unit: unit.id, outcome: 'error', detail: 'HTTP 500' }]);
    expect(results({})).toMatchObject([{ unit: unit.id, outcome: 'error', detail: 'the text spacing check recorded no result' }]);
    expect(results({ textSpacing: [], textSpacingNotes: ['test note'] })).toMatchObject([{ outcome: 'pass', detail: 'test note' }]);
  });

  it('sends a finding of a route, which has no spec, to the baseline', () => {
    const route: RenderUnit = { ...unit, id: 'web:rendered:route:/services@x#text-spacing', component: '', state: '', route: '/services' };
    expect(results({ textSpacing: [{ element: 'p', by: 24, text: 'Real text' }] }, route)[0]!.findings[0]!.message).toMatch(
      /where the page shows it another way, accept this finding into the baseline with that reason \(check --accept\): a route has no spec to hold an exception$/);
  });

  it("never carries impeccable's findings, which belong to the unit without the spacing", () => {
    const main: RenderUnit = { ...unit, id: renderedUnitId('web', 'Button', 'default', look), checks: ['visual', 'axe'] };
    expect(impeccableUnits([main, unit], { ...look })).toEqual([main]);
  });
});

it('an answer that is no measurement is refused in the words of the check that asked', () => {
  expect(() => readPageContent('x', 'text spacing')).toThrow(/^the page's answer to the text spacing measurement can't be read, so nothing was checked: /);
});

// issue #324: what the note counts, as data, by the path an exception would use
describe('textSpacingUnjudged', () => {
  const unsure = (name: string) => ({ ...item(name), why: 'edge' as const });
  const EDGE = expect.stringContaining('content that a script scrolled out of view');

  it('names what could not be judged before or with the spacing, but not what is cut off without it too', () => {
    const before = content({ unsure: [unsure('a')], whole: [item('b')], cut: [cut('c', 'x', 5)], unjudged: { ...NONE, edge: 1 } });
    const after = content({ unsure: [unsure('b'), unsure('c'), unsure('new')], unjudged: { ...NONE, edge: 3 } });
    expect(textSpacingUnjudged(before, after)).toEqual(['a', 'b', 'new'].map((element) => ({ why: EDGE, element, inside: true })));
  });

  it('names what is there only with the spacing by the element a finding would name', () => {
    expect(textSpacingUnjudged(content({ whole: [item('a')] }), content({ cut: [cut('a', 'x', 5), cut('new', 'y', 9)] }))).toEqual([
      { why: 'content that is there only with the spacing, and cut off', element: 'y' },
    ]);
  });

  it('names a text that did not take the spacing, unless it is cut off without it too', () => {
    const held: HeldSpacing = { texts: [
      { key: 'a#0', property: 'line-height', how: 'kept' }, { key: 'b#0', property: 'word-spacing', how: 'unread' }, { key: 'c#0', property: 'line-height', how: 'kept' },
    ], paragraphs: NO_PARAGRAPH };
    const before = content({ whole: [item('a')], unsure: [], cut: [cut('c', 'x', 5)] });
    before.whole.push(item('b'));
    expect(textSpacingUnjudged(before, content({ whole: [item('c')] }), held)).toEqual([
      { why: 'text whose own line-height kept the spacing out', element: 'a', inside: true }, { why: "text whose word-spacing can't be told", element: 'b', inside: true },
    ]);
  });

  // reviews 1 and 2 of #345: the page may put a text elsewhere with the spacing. A finding names where it is then, and an
  // exception accepted where it was isn't stale for that
  it('names an item by where it is with the spacing and by where it was, each once', () => {
    const texts = ['cut', 'whole', 'unsure', 'hidden', 'lost', 'gone', 'never'];
    const held: HeldSpacing = { texts: texts.map((n) => ({ key: `${n}#0`, property: 'line-height', how: 'kept' })), paragraphs: NO_PARAGRAPH };
    const moved = (n: string) => ({ place: `after-${n}#0`, key: `${n}#0` });
    const before = content({ whole: texts.map((n) => item(n)), unsure: [unsure('doubt')], unjudged: { ...NONE, edge: 1 } });
    const after = content({
      cut: [cut('cut', 'section', 5, moved('cut')), cut('doubt', 'nav', 5, moved('doubt'))], whole: [item('whole', moved('whole'))], unsure: [{ ...item('unsure', moved('unsure')), why: 'edge' }],
      missing: [missing('hidden#0', 'hidden', 'after-hidden'), missing('lost#0', 'lost', 'box'), missing('gone#0', 'removed')], unjudged: { ...NONE, edge: 1 },
    });
    const names = textSpacingUnjudged(before, after, held).map((i) => `${i.element}${i.inside ? ' or around it' : ''}`);
    expect([...new Set(names)].sort()).toEqual(['nav', 'section', ...['after-hidden', 'after-unsure', 'after-whole', 'doubt', ...texts].map((n) => `${n} or around it`), 'box'].sort());
    const listed = unjudgedItems('web/text-spacing', textSpacingUnjudged(before, after, held)).flatMap((g) => g.elements);
    expect(listed.length).toBe(new Set(listed).size);
  });

  it('names what was whole and is removed or hidden with the spacing by where it was; what is lost is a finding', () => {
    const before = content({ whole: ['a', 'b', 'c'].map((n) => item(n)), cut: [cut('d', 'x', 5), cut('e', 'x', 5)] });
    const after = content({ missing: [missing('e#0', 'hidden', 'e'), missing('a#0', 'removed'), missing('b#0', 'hidden', 'b'), missing('c#0', 'lost', 'z'), missing('d#0', 'removed')] });
    expect(textSpacingUnjudged(before, after)).toEqual([
      { why: 'content that is not in the page any more with the spacing', element: 'a', inside: true }, { why: 'content that the page hides with the spacing', element: 'b', inside: true },
    ]);
  });
});
