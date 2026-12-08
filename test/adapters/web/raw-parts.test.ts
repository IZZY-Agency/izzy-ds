// rawParts (PR #44 review 1, S12, S13, S15): the raw parts of a declaration, exactly as the closed-token-set rules flag
// them, with each part's group and offsets. The declarations are test inputs.
import { describe, expect, it } from 'vitest';
import { checkUse, rawParts, type ValueScope } from '../../../src/adapters/web/source/value-check.js';

const EMPTY: ValueScope = { index: new Map(), prefix: 'ds', locals: new Map(), feeds: new Map() };

const SAMPLE: [string, string][] = [
  ['border', '1px solid red'],
  ['outline', '2px dashed #00f'],
  ['margin', '10px 20px 10px 20px'],
  ['padding', 'calc(1rem + 4px) 0'],
  ['color', 'r\\65 d'],
  ['color', 'var(--brand, #369)'],
  ['background', 'url(a.png) no-repeat #fff'],
  ['font', 'italic 700 15px/1.5 "Inter 18", Arial, sans-serif'],
  ['font-family', '"Inter 18", Arial, sans-serif'],
  ['font-size', 'clamp(1rem, 2vw, 24px)'],
  ['box-shadow', '0 0 #0008'],
  ['box-shadow', '0 2px 8px rgba(0, 0, 0, 0.3), inset 0 1px 0 #fff'],
  ['transition', 'opacity 200ms ease-in, transform 0s'],
  ['animation-name', 'red'],
  ['animation', 'spin 1s steps(4) infinite'],
  ['border-radius', '6px 50%'],
  ['width', 'max(1px, 2px, 3px)'],
  ['gap', '0'],
  ['line-height', '1.5'],
];

describe('rawParts', () => {
  it.each(SAMPLE)('%s: %s — the same raw texts the rule flags', (property, value) => {
    const rule = checkUse(property, value, EMPTY)
      .filter((v) => v.kind === 'raw-value' || v.kind === 'raw-fallback')
      .map((v) => v.text)
      .sort();
    expect(rawParts(property, value).map((p) => p.text).sort()).toEqual(rule);
  });

  it('routes each part to its group and gives its offsets in the value', () => {
    expect(rawParts('border', '1px solid red')).toEqual([
      { group: 'border-width', text: '1px', start: 0, end: 3 },
      { group: 'color', text: 'red', start: 10, end: 13 },
    ]);
    const multiline = '\n    10px\n    20px';
    expect(rawParts('margin', multiline).map((p) => multiline.slice(p.start, p.end))).toEqual(['10px', '20px']);
    expect(rawParts('margin', multiline).map((p) => p.start)).toEqual([5, 14]);
    expect(rawParts('color', ' r\\65 d')).toEqual([{ group: 'color', text: 'r\\65 d', start: 1, end: 7 }]);
    expect(rawParts('animation-name', 'red')).toEqual([]);
    expect(rawParts('box-shadow', ' 0 0 #0008 ')).toEqual([{ group: 'shadow', text: '0 0 #0008', start: 1, end: 10 }]);
    expect(rawParts('--x', '1px')).toEqual([]);
  });
});
