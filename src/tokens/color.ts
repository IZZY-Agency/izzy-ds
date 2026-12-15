import Color from 'colorjs.io';

export interface DtcgColor {
  colorSpace: string;
  components: (number | 'none')[];
  alpha?: number;
  hex?: string;
}
/** 0-1 channels, gamut-mapped to sRGB. From toSrgb, every channel and alpha is on the 8-bit grid (k / 255). */
export interface Srgb {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

// The DTCG 2025.10 colour spaces, mapped to colorjs.io ids (same renames as Style Dictionary 5.7).
// The keys are the single source of the supported list.
const SPACE_IDS: Record<string, string> = {
  srgb: 'srgb',
  'srgb-linear': 'srgb-linear',
  hsl: 'hsl',
  hwb: 'hwb',
  lab: 'lab',
  lch: 'lch',
  oklab: 'oklab',
  oklch: 'oklch',
  'display-p3': 'p3',
  'a98-rgb': 'a98rgb',
  'prophoto-rgb': 'prophoto',
  rec2020: 'rec2020',
  'xyz-d65': 'xyz-d65',
  'xyz-d50': 'xyz-d50',
};

function toColor(c: DtcgColor): Color {
  if (!Object.hasOwn(SPACE_IDS, c.colorSpace)) {
    throw new Error(
      `Unsupported colorSpace ${JSON.stringify(c.colorSpace)}; supported: ${Object.keys(SPACE_IDS).join(', ')}`,
    );
  }
  if (!Array.isArray(c.components) || c.components.length !== 3) {
    throw new Error(
      `Colour in ${c.colorSpace} needs exactly 3 components, got ${Array.isArray(c.components) ? c.components.length : typeof c.components}`,
    );
  }
  const coords = c.components.map((v, i) => {
    if (v === 'none') return 0;
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`Colour in ${c.colorSpace}: component ${i} must be a finite number or "none", got ${String(v)}`);
    }
    return v;
  }) as [number, number, number];
  return new Color(SPACE_IDS[c.colorSpace]!, coords, c.alpha ?? 1);
}

const num = (v: number | null | undefined): number => (typeof v === 'number' && !Number.isNaN(v) ? v : 0);
// The nearest of the 256 values an 8-bit channel can hold.
const onGrid = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 255) / 255;

/**
 * The colour as it ships: gamut-mapped to sRGB, then every channel and alpha rounded to the 8-bit grid, the way hex,
 * Android ARGB ints and the browser's rasteriser store it. Contrast is measured on this value, so the colour that is
 * checked is the colour that ships, and toHex of it is exact.
 */
export function toSrgb(c: DtcgColor): Srgb {
  const mapped = toColor(c).to('srgb').toGamut({ space: 'srgb' });
  const [r, g, b] = mapped.coords;
  return { r: onGrid(num(r)), g: onGrid(num(g)), b: onGrid(num(b)), alpha: onGrid(num(mapped.alpha ?? 1)) };
}

/**
 * True when the colour lies inside the sRGB gamut, so toSrgb's gamut mapping leaves it as it is. No tolerance beyond the
 * conversion's floating-point noise (review codex-1, N07): Color.js's default epsilon (7.5e-5) would let a Display P3
 * colour whose sRGB red is -3.7e-5 through. `epsilon: 0` is too strict: Display P3 white converts to sRGB
 * [0.9999999999999999, 0.9999999999999999, 1.0000000000000002] (measured, colorjs.io 0.7.1). 1e-12 is the value
 * Color.js's v0.7.0 release notes give for 64-bit values ("`1e-12` gives better resolution for 64 bit values").
 */
export function inSrgbGamut(c: DtcgColor): boolean {
  return toColor(c).inGamut('srgb', { epsilon: 1e-12 });
}

const isDtcg = (c: DtcgColor | Srgb): c is DtcgColor => 'colorSpace' in c;
const byte = (v: number): string =>
  Math.min(255, Math.max(0, Math.round(num(v) * 255)))
    .toString(16)
    .padStart(2, '0');

export function toHex(c: DtcgColor | Srgb): string {
  const s = isDtcg(c) ? toSrgb(c) : c;
  const base = `#${byte(s.r)}${byte(s.g)}${byte(s.b)}`;
  return s.alpha < 1 ? base + byte(s.alpha) : base;
}

export function cssColor(c: DtcgColor): string {
  return toColor(c).toString();
}

export function composite(fg: Srgb, bg: Srgb): Srgb {
  const a = fg.alpha;
  const mix = (f: number, b: number): number => f * a + b * (1 - a);
  return {
    r: mix(fg.r, bg.r),
    g: mix(fg.g, bg.g),
    b: mix(fg.b, bg.b),
    alpha: a + bg.alpha * (1 - a),
  };
}

const toLib = (s: Srgb): Color => new Color('srgb', [s.r, s.g, s.b], 1);

/**
 * WCAG 2.x ratio of fg composited over an opaque bg, unrounded. A bg with alpha below 1 is the caller's to refuse (Task 12).
 * A translucent fg's blend lands between 8-bit levels, and a renderer stores one level per channel; the ratio is
 * measured at the worst 8-bit rounding of its blend. Contrast isn't monotonic in a channel (it falls and then rises as
 * the blend crosses the bg's luminance), so every per-channel floor/ceil combination is measured: at most 8.
 */
export function contrastRatio(fg: Srgb, bg: Srgb): number {
  const opaqueBg: Srgb = { ...bg, alpha: 1 };
  const ratio = (s: Srgb): number => toLib(s).contrast(toLib(opaqueBg), 'WCAG21');
  const blend = composite(fg, opaqueBg);
  if (fg.alpha >= 1) return ratio(blend);
  // The levels a channel can be stored as: one when its blend is already on a level (within float noise, so it isn't
  // pushed a level the worse way), else the level below and the level above.
  const levels = (v: number): number[] => {
    const x = v * 255;
    if (Math.abs(x - Math.round(x)) < 1e-9) return [Math.round(x) / 255];
    return [Math.floor(x) / 255, Math.ceil(x) / 255];
  };
  let worst = Infinity;
  for (const r of levels(blend.r))
    for (const g of levels(blend.g)) for (const b of levels(blend.b)) worst = Math.min(worst, ratio({ r, g, b, alpha: 1 }));
  return worst;
}
