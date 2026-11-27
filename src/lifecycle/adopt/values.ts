// Raw scanned values (strings exactly as a project wrote them) read as DTCG values (Task 11). Shared by the clustering,
// which sends a value it can't read to `unparsed`, and the DTCG writer, which writes only values read here.
// Colours are read with culori (4.0.2): `parse` gives a colour object in its own mode, or undefined.
import { converter, formatHex, formatHex8, inGamut, parse, toGamut, type Color } from 'culori';
import type { DtcgType } from '../../core/names.js';
import { validateValue } from '../../tokens/dtcg.js';
import { jsonValueProblem } from '../json.js';

export type ColorValue = { colorSpace: string; components: (number | 'none')[]; alpha?: number; hex: string };
export type DimensionValue = { value: number; unit: 'px' };

const inSrgb = inGamut('rgb');
const toSrgbGamut = toGamut('rgb', 'oklch');
const toOklab = converter('oklab');

/** The colour culori reads from a raw value, or null. */
export function parseColor(raw: string): Color | null {
  return parse(raw.trim()) ?? null;
}

/** The colour as `#rrggbb` (`#rrggbbaa` below full alpha) when it fits sRGB, else null. */
export function srgbHex(c: Color): string | null {
  if (!inSrgb(c)) return null;
  return c.alpha !== undefined && c.alpha < 1 ? formatHex8(c) : formatHex(c);
}

/** `#rrggbb` of the colour mapped into sRGB (CSS Color 4 gamut mapping in OKLCh). Alpha is left out. */
export function displayHex(c: Color): string {
  return formatHex(toSrgbGamut(c));
}

/** OKLab coordinates with alpha set, for the distance. */
export function oklabOf(c: Color): { mode: 'oklab'; l: number; a: number; b: number; alpha: number } {
  const o = toOklab(c);
  return { mode: 'oklab', l: o.l, a: o.a, b: o.b, alpha: c.alpha ?? 1 };
}

// culori modes whose channels match a DTCG colour space's components and ranges (Color Module 2025.10 §4.2).
// Every other mode (hsl and hwb use 0-1 where DTCG uses 0-100, named colours and hex are rgb) is written as srgb.
const SPACES: Readonly<Record<string, readonly [string, readonly string[]]>> = {
  rgb: ['srgb', ['r', 'g', 'b']],
  lrgb: ['srgb-linear', ['r', 'g', 'b']],
  p3: ['display-p3', ['r', 'g', 'b']],
  a98: ['a98-rgb', ['r', 'g', 'b']],
  prophoto: ['prophoto-rgb', ['r', 'g', 'b']],
  rec2020: ['rec2020', ['r', 'g', 'b']],
  oklch: ['oklch', ['l', 'c', 'h']],
  oklab: ['oklab', ['l', 'a', 'b']],
  lab: ['lab', ['l', 'a', 'b']],
  lch: ['lch', ['l', 'c', 'h']],
  xyz65: ['xyz-d65', ['x', 'y', 'z']],
  xyz50: ['xyz-d50', ['x', 'y', 'z']],
};
const toRgb = converter('rgb');

/** The DTCG colour value: its own space when DTCG has it, else srgb; `hex` always 6 digits. Null when DTCG refuses it. */
export function dtcgColor(c: Color): ColorValue | null {
  const own = Object.hasOwn(SPACES, c.mode) ? SPACES[c.mode]! : null;
  const color = (own ? c : toRgb(c)) as unknown as Record<string, number | undefined>;
  const [colorSpace, channels] = own ?? SPACES.rgb!;
  const components = channels.map((k) => {
    const v = color[k];
    return v === undefined || Number.isNaN(v) ? 'none' : v;
  });
  const value: ColorValue = { colorSpace, components, hex: displayHex(c) };
  if (c.alpha !== undefined && c.alpha < 1) value.alpha = c.alpha;
  return validateValue('color', value) === null ? value : null;
}

const DIMENSION = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem|pt|dp|sp)$/;
const ROOT_PX = 16; // the browser's initial root font size

/**
 * A dimension in px, or null. `rem` is 16 px; `pt`, `dp` and `sp` are 1:1, because DTCG `dimension` has only px and rem
 * (Format 2025.10 §8.2) and Plan 1's transforms map px to pt, dp and sp. Any other unit is null.
 */
export function dimensionPx(raw: string): number | null {
  const m = DIMENSION.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === 'rem' ? ROOT_PX : 1);
  const px = Math.round(n * 1e6) / 1e6;
  if (!Number.isFinite(px)) return null; // a number too large for a double, or too large after the 1e6 rounding
  return Object.is(px, -0) ? 0 : px;
}

/**
 * A font family list, unquoted and trimmed, or null. A family in quotes is read whole, commas included, and a backslash
 * in it escapes the next character; an unbalanced quote, or text next to a closing quote, makes the list unreadable.
 */
export function fontFamilies(raw: string): string[] | null {
  const list: string[] = [];
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i]!)) i++;
    if (i >= raw.length) break;
    const quote = raw[i]!;
    let family = '';
    if (quote === '"' || quote === "'") {
      i++;
      for (;;) {
        if (i >= raw.length) return null; // unbalanced
        const ch = raw[i++]!;
        if (ch === '\\') {
          if (i >= raw.length) return null;
          family += raw[i++]!;
        } else if (ch === quote) break;
        else family += ch;
      }
      while (i < raw.length && /\s/.test(raw[i]!)) i++;
      if (i < raw.length && raw[i] !== ',') return null; // text after the closing quote
    } else {
      const start = i;
      while (i < raw.length && raw[i] !== ',') i++;
      family = raw.slice(start, i).trim();
      if (/["']/.test(family)) return null; // a quote inside a bare family
    }
    if (raw[i] === ',') i++;
    family = family.trim();
    if (family !== '') list.push(family);
  }
  return list.length > 0 ? list : null;
}

const NUMBER = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;
const DURATION = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(ms|s)$/;
const CUBIC_BEZIER = /^cubic-bezier\(([^()]*)\)$/;

function jsonValue(raw: string): unknown {
  try {
    const v: unknown = JSON.parse(raw);
    return jsonValueProblem(v) === null ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The fully resolved DTCG `$value` of a raw value of `type`, or null when it isn't one izzy-ds can write. Colours
 * and dimensions as above; font families as a string or a list; other types from their CSS form where they have one,
 * else from JSON. Every result passes Plan 1's `validateValue`.
 */
export function dtcgValue(type: DtcgType, raw: string): unknown {
  const s = raw.trim();
  let value: unknown;
  switch (type) {
    case 'color': {
      const c = parseColor(s);
      return c ? dtcgColor(c) : null;
    }
    case 'dimension': {
      const px = dimensionPx(s);
      value = px === null ? undefined : ({ value: px, unit: 'px' } satisfies DimensionValue);
      break;
    }
    case 'fontFamily': {
      const list = fontFamilies(s);
      value = list === null ? undefined : list.length === 1 ? list[0] : list;
      break;
    }
    case 'fontWeight':
    case 'number':
      value = NUMBER.test(s) ? Number(s) : type === 'fontWeight' ? s : undefined;
      break;
    case 'duration': {
      const m = DURATION.exec(s);
      value = m ? { value: Number(m[1]), unit: m[2] } : undefined;
      break;
    }
    case 'cubicBezier': {
      const m = CUBIC_BEZIER.exec(s);
      const parts = m?.[1]!.split(',').map((p) => p.trim());
      value = parts && parts.every((p) => NUMBER.test(p)) ? parts.map(Number) : jsonValue(s);
      break;
    }
    case 'strokeStyle':
      value = /^[a-z-]+$/.test(s) ? s : jsonValue(s);
      break;
    default:
      value = jsonValue(s);
  }
  return value !== undefined && validateValue(type, value) === null ? value : null;
}
