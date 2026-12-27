// The text spacing check (WCAG 1.4.12, issue #126) without a browser: what it decides from the two measurements, and the
// unit and findings it gives. Test inputs: the measurements and the names are made up.
import { describe, expect, it } from 'vitest';
import { renderedUnitId } from '../../../src/check/units.js';
import { readPageContent, type ContentItem, type CutItem, type PageContent } from '../../../src/adapters/web/rendered/cut-content.js';
import type { RenderUnit, UnitOutcome } from '../../../src/adapters/web/rendered/plan-file.js';
import { impeccableUnits, unitResults } from '../../../src/adapters/web/rendered/run-rendered.js';
import { textSpacingFaults, textSpacingNote } from '../../../src/adapters/web/rendered/text-spacing.js';

const content = (c: Partial<PageContent>): PageContent => ({ scrolls: [], cut: [], whole: [], unjudged: { shadow: 0, shape: 0, frame: 0 }, incomplete: null, ...c });
const item = (name: string, more: Partial<ContentItem> = {}): ContentItem => ({ id: '', kind: 'p', name, place: `${name}#0`, ...more });
const cut = (name: string, element: string, by: number, more: Partial<CutItem> = {}): CutItem => ({ ...item(name), element, by, gone: false, ...more });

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

  it('tells an item by its place, whatever it says by then', () => {
    const at = { place: 'p#0' };
    expect(textSpacingFaults(content({ whole: [item('12:00', at), item('b')] }), content({ cut: [cut('12:01', 'x', 5, at)] }))).toEqual([{ element: 'x', by: 5, text: '12:01' }]);
    expect(textSpacingFaults(content({ whole: [item('same')] }), content({ cut: [cut('same', 'x', 5, { place: 'elsewhere#0' })] }))).toEqual([]);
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
      unjudged: { shadow: 1, shape: 0, frame: 2 },
      cut: [cut('a', 'x', 5, { place: 'p#0' }), cut('b', 'x', 5, { place: 'p#2' }), cut('c', 'x', 5, { place: 'q#0' }), cut('was', 'x', 5)],
    });
    expect(textSpacingNote(content({ whole: [item('was')] }), after)).toBe(
      'not judged for being cut off by text spacing: content in a shadow root (1 on this page), content in a frame (2 on this page), 2 elements that are there only with the spacing, and cut off');
    expect(textSpacingNote(content({ cut: [cut('was', 'x', 5)] }), content({ cut: [cut('was', 'x', 5), cut('c', 'x', 5)] }))).toBe('not judged for being cut off by text spacing: 1 element that is there only with the spacing, and cut off');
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
