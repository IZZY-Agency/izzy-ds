import { describe, expect, it } from 'vitest';
import { composite, contrastRatio, cssColor, toHex, toSrgb } from '../../src/tokens/color.js';

// Expected numbers measured with colorjs.io 0.7.1; colours here are test inputs.
const hex = (h: string) =>
  toSrgb({ colorSpace: 'srgb', components: [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) });

describe('contrastRatio', () => {
  it('matches WCAG 2.x reference ratios, unrounded', () => {
    expect(contrastRatio(hex('#767676'), hex('#ffffff'))).toBeCloseTo(4.542224959605253, 10);
    expect(contrastRatio(hex('#777777'), hex('#ffffff'))).toBeCloseTo(4.478089453577214, 10);
  });
  it('composites a translucent fg over the bg', () => {
    expect(contrastRatio({ r: 0, g: 0, b: 0, alpha: 0.5 }, hex('#ffffff'))).toBeCloseTo(3.976653024912438, 10);
  });
  it('never rounds up: 4.478 stays below 4.5', () => {
    expect(contrastRatio(hex('#777777'), hex('#ffffff'))).toBeLessThan(4.5);
  });
  it('black on white is exactly 21', () => {
    expect(contrastRatio(hex('#000000'), hex('#ffffff'))).toBeCloseTo(21, 10);
  });
  it('mid grey #808080 on white is about 3.95 (hand-checkable: (1.05)/(0.2159+0.05))', () => {
    expect(contrastRatio(hex('#808080'), hex('#ffffff'))).toBeCloseTo(3.949, 2);
  });
  it('is decided unrounded: #575757 on #cccccc at 4.4996 fails AA body 4.5', () => {
    // Test input: grey 87 on grey 204, ratio 4.49961 (displays as 4.50 when rounded).
    const r = contrastRatio(hex('#575757'), hex('#cccccc'));
    expect(r).toBeGreaterThan(4.4995);
    expect(r).toBeLessThan(4.5);
    expect(r >= 4.5).toBe(false);
  });
});

describe('composite', () => {
  it('is source-over', () => {
    const out = composite({ r: 1, g: 0, b: 0, alpha: 0.5 }, { r: 0, g: 0, b: 1, alpha: 1 });
    expect(out.r).toBeCloseTo(0.5, 10);
    expect(out.b).toBeCloseTo(0.5, 10);
    expect(out.alpha).toBe(1);
  });
});

describe('toHex', () => {
  it('converts hsl', () => expect(toHex({ colorSpace: 'hsl', components: [0, 100, 50] })).toBe('#ff0000'));
  it('gamut-maps display-p3', () =>
    expect(toHex({ colorSpace: 'display-p3', components: [0, 1, 0] })).toBe('#00fb29'));
  it('appends alpha', () =>
    expect(toHex({ colorSpace: 'srgb', components: [0.2, 0.333, 0.667], alpha: 0.5 })).toBe('#3355aa80'));
  it('plain srgb', () => expect(toHex({ colorSpace: 'srgb', components: [0, 0.4, 0.8] })).toBe('#0066cc'));
  it('treats none as 0', () => expect(toHex({ colorSpace: 'srgb', components: [1, 'none', 0] })).toBe('#ff0000'));
  it('accepts an Srgb', () => expect(toHex({ r: 1, g: 1, b: 1, alpha: 1 })).toBe('#ffffff'));
});

describe('cssColor', () => {
  it('serialises in the original space', () =>
    expect(cssColor({ colorSpace: 'oklch', components: [0.7, 0.1, 50] })).toBe('oklch(70% 0.1 50)'));
});

describe('colour validation', () => {
  it('rejects an unknown colorSpace', () => {
    expect(() => toSrgb({ colorSpace: 'nope', components: [0, 0, 0] })).toThrow(
      /Unsupported colorSpace "nope"; supported: .*srgb.*display-p3/,
    );
  });
  it.each(['p3', 'jzazbz', 'a98rgb'])('rejects the colorjs-only id %s', (space) => {
    expect(() => toHex({ colorSpace: space, components: [0, 0, 0] })).toThrow(/Unsupported colorSpace/);
    expect(() => cssColor({ colorSpace: space, components: [0, 0, 0] })).toThrow(/Unsupported colorSpace/);
  });
  it('rejects 2 components', () => {
    expect(() => toSrgb({ colorSpace: 'srgb', components: [0, 0] })).toThrow(/exactly 3 components/);
  });
  it('rejects 4 components', () => {
    expect(() => toSrgb({ colorSpace: 'srgb', components: [0, 0, 0, 0] })).toThrow(/exactly 3 components/);
  });
  it('rejects a non-numeric component', () => {
    expect(() => toSrgb({ colorSpace: 'srgb', components: [0, 'red' as never, 0] })).toThrow(/component 1/);
    expect(() => toSrgb({ colorSpace: 'srgb', components: [0, Number.NaN, 0] })).toThrow(/component 1/);
  });
  it('accepts every DTCG 2025.10 space', () => {
    for (const s of ['srgb','srgb-linear','hsl','hwb','lab','lch','oklab','oklch','display-p3','a98-rgb','prophoto-rgb','rec2020','xyz-d65','xyz-d50'])
      expect(() => toSrgb({ colorSpace: s, components: [0.5, 0.1, 0.1] })).not.toThrow();
  });
});
