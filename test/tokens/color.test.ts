import Color from 'colorjs.io';
import { describe, expect, it } from 'vitest';
import { composite, contrastRatio, cssColor, inSrgbGamut, toHex, toSrgb, type DtcgColor } from '../../src/tokens/color.js';

// Expected numbers measured with colorjs.io 0.7.1; colours here are test inputs.
const hex = (h: string) =>
  toSrgb({ colorSpace: 'srgb', components: [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) });

describe('contrastRatio', () => {
  it('matches WCAG 2.x reference ratios, unrounded', () => {
    expect(contrastRatio(hex('#767676'), hex('#ffffff'))).toBeCloseTo(4.542224959605253, 10);
    expect(contrastRatio(hex('#777777'), hex('#ffffff'))).toBeCloseTo(4.478089453577214, 10);
  });
  it('composites a translucent fg over the bg, taking the worse 8-bit rounding of the blend', () => {
    // Black at 0.5 on white blends to 127.5/255; a renderer stores 127 or 128, and 128 (#808080) is the worse.
    expect(contrastRatio({ r: 0, g: 0, b: 0, alpha: 0.5 }, hex('#ffffff'))).toBeCloseTo(
      contrastRatio(hex('#808080'), hex('#ffffff')),
      10,
    );
  });
  it('fails a translucent pair whose exact blend passes but a shipped 8-bit blend does not', () => {
    // Test input: rgb(1 1 1 / 137/255) on white blends to 119.53/255. Unrounded it is 4.5076:1; stored as 120 (#787878)
    // it is 4.4781:1, so a browser may show a pair below AA. The worse rounding decides.
    const fg = { r: 1 / 255, g: 1 / 255, b: 1 / 255, alpha: 137 / 255 };
    expect(contrastRatio(fg, hex('#ffffff'))).toBeLessThan(4.5);
  });
  it('a translucent blend that lands on an 8-bit level is measured at that level', () => {
    // Test input: white at 51/255 over #000000 blends to exactly 51/255 (#333333), up to float noise.
    const fg = { r: 1, g: 1, b: 1, alpha: 51 / 255 };
    expect(contrastRatio(fg, hex('#000000'))).toBeCloseTo(contrastRatio(hex('#333333'), hex('#000000')), 10);
  });
  it('takes the worst of every per-channel rounding, not only all-floor or all-ceil', () => {
    // Test input: fg (167,212,49) at alpha 5/255 over bg (6,167,147) blends to (9.16, 167.88, 145.08). Contrast falls
    // and then rises as the blend crosses the bg's luminance, so a mixed rounding, (10,167,146), is the worst: 1.00016,
    // where all-floor and all-ceil give at best 1.00123.
    const c = (r: number, g: number, b: number, alpha = 1) => ({ r: r / 255, g: g / 255, b: b / 255, alpha });
    const bg = c(6, 167, 147);
    const worst = contrastRatio(c(10, 167, 146), bg);
    expect(worst).toBeCloseTo(1.00016, 5);
    expect(contrastRatio(c(167, 212, 49, 5 / 255), bg)).toBe(worst);
  });
  it('an opaque fg is measured as it is (no rounding to widen)', () => {
    expect(contrastRatio(hex('#767676'), hex('#ffffff'))).toBeCloseTo(4.542224959605253, 10);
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

describe('the 8-bit grid', () => {
  // Every platform ships a colour as 8 bits per channel (hex, Android ARGB ints, the browser's rasteriser), so the
  // colour that is checked must be that colour. Colours here are test inputs.
  const white = hex('#ffffff');
  const SPACES = ['srgb', 'srgb-linear', 'hsl', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'display-p3', 'a98-rgb', 'prophoto-rgb', 'rec2020', 'xyz-d65', 'xyz-d50'];
  const onGrid = (x: number) => Math.abs(x * 255 - Math.round(x * 255)) < 1e-9;
  const expectOnGrid = (c: DtcgColor) => {
    const s = toSrgb(c);
    for (const [k, v] of Object.entries(s)) expect(onGrid(v), `${JSON.stringify(c)} ${k} = ${v}`).toBe(true);
  };
  // The unquantised WCAG ratio against white, straight from colorjs, as toSrgb computed it before the grid.
  const rawRatio = (space: string, coords: [number, number, number]) =>
    new Color(space, coords).to('srgb').toGamut({ space: 'srgb' }).contrast(new Color('srgb', [1, 1, 1]), 'WCAG21');

  it('measures the grey that ships: srgb 0.465 is #777777 and has its ratio', () => {
    const grey: DtcgColor = { colorSpace: 'srgb', components: [0.465, 0.465, 0.465] };
    expect(rawRatio('srgb', [0.465, 0.465, 0.465])).toBeGreaterThan(4.5); // 4.505 before quantising
    expect(toHex(grey)).toBe('#777777');
    expect(contrastRatio(toSrgb(grey), white)).toBe(contrastRatio(hex('#777777'), white));
    expect(contrastRatio(toSrgb(grey), white)).toBeCloseTo(4.478089453577214, 10);
    expect(contrastRatio(toSrgb(grey), white)).toBeLessThan(4.5);
  });

  it('a colour just above 4.5:1 before quantising is below it after', () => {
    const c: DtcgColor = { colorSpace: 'oklch', components: [0.5742, 0.05, 0] };
    expect(rawRatio('oklch', [0.5742, 0.05, 0])).toBeGreaterThan(4.5); // 4.5054
    const ratio = contrastRatio(toSrgb(c), white);
    expect(ratio).toBeLessThan(4.5); // 4.4909
    expect(ratio).toBe(contrastRatio(hex(toHex(c)), white));
  });

  it('puts alpha on the grid: 0.5 becomes 128/255', () => {
    expect(toSrgb({ colorSpace: 'srgb', components: [0, 0, 0], alpha: 0.5 }).alpha).toBe(128 / 255);
  });

  it('returns every channel and alpha on the grid, for each space', () => {
    for (const s of SPACES) expectOnGrid({ colorSpace: s, components: [0.5, 0.1, 0.1] });
    expectOnGrid({ colorSpace: 'display-p3', components: [0, 1, 0] }); // out of gamut
    expectOnGrid({ colorSpace: 'oklch', components: [0.8, 0.4, 150] }); // out of gamut
    expectOnGrid({ colorSpace: 'srgb', components: [0.5, 'none', 0.25], alpha: 0.3 });
  });

  it('returns every channel and alpha on the grid, fuzzed', () => {
    // A fixed-seed generator, so the fuzz is the same on every run. Ranges per space cover and exceed the sRGB gamut.
    let seed = 0x12345678;
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    const between = (lo: number, hi: number) => lo + rand() * (hi - lo);
    const RANGES: Record<string, [number, number][]> = {
      hsl: [[0, 360], [0, 100], [0, 100]],
      hwb: [[0, 360], [0, 100], [0, 100]],
      lab: [[0, 100], [-125, 125], [-125, 125]],
      lch: [[0, 100], [0, 150], [0, 360]],
      oklab: [[0, 1], [-0.4, 0.4], [-0.4, 0.4]],
      oklch: [[0, 1], [0, 0.4], [0, 360]],
    };
    for (const s of SPACES)
      for (let i = 0; i < 60; i++) {
        const ranges = RANGES[s] ?? [[0, 1], [0, 1], [0, 1]];
        const components = ranges.map(([lo, hi]) => between(lo, hi));
        expectOnGrid({ colorSpace: s, components, ...(i % 3 === 0 ? { alpha: rand() } : {}) });
      }
  });
});

// review codex-1 N07: the gamut test has no tolerance beyond the conversion's floating-point noise. Test inputs; the
// sRGB red each converts to was measured with colorjs.io 0.7.1.
describe('inSrgbGamut', () => {
  const p3 = (components: [number, number, number]): DtcgColor => ({ colorSpace: 'display-p3', components });
  it('Display P3 white, black and a mid grey are inside sRGB (white converts to 1.0000000000000002 in blue)', () => {
    expect(inSrgbGamut(p3([1, 1, 1]))).toBe(true);
    expect(inSrgbGamut(p3([0, 0, 0]))).toBe(true);
    expect(inSrgbGamut(p3([0.5, 0.5, 0.5]))).toBe(true);
  });
  it('a colour outside by any measurable amount is outside: red -3.7e-5 and red -9.9e-10', () => {
    expect(inSrgbGamut(p3([0.07083, 0.2, 0.4]))).toBe(false);
    expect(new Color('p3', [0.07085010298, 0.2, 0.4]).to('srgb').coords[0]).toBeCloseTo(-9.891e-10, 12);
    expect(inSrgbGamut(p3([0.07085010298, 0.2, 0.4]))).toBe(false);
  });
  it('a colour just inside is inside (red +1.2e-8)', () => {
    expect(inSrgbGamut(p3([0.07085011, 0.2, 0.4]))).toBe(true);
  });
});
