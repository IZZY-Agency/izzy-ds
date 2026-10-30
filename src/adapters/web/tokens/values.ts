// CSS text for a resolved DTCG value (spec §7.2). Pure: the value must already be resolved (no `{alias}` left). Any
// value CSS can't hold as written throws EscapeError; messages name the type and the problem, never the raw value.
import { cssString, EscapeError } from '../../../core/escape.js';
import type { DtcgType } from '../../../core/names.js';
import { FONT_WEIGHT_ALIASES } from '../../../tokens/dtcg.js';

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

const unsupported = (type: string, problem: string) => new EscapeError(`cssValue(${type}): ${problem}`);

/** A finite number as CSS writes it; -0 is 0. */
function num(v: unknown, type: string, what: string): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw unsupported(type, `${what} must be a finite number`);
  return Object.is(v, -0) ? '0' : String(v);
}

// Colour --------------------------------------------------------------------------------------------------------

// DTCG colour spaces (Color Module 2025.10) → their CSS Color 4 form. hsl/hwb take their 2nd and 3rd components as
// percentages; `color()` takes the predefined space name first.
const FUNCTION_SPACES: Readonly<Record<string, { fn: string; percent?: true }>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, { fn: string; percent?: true }>, {
    hsl: { fn: 'hsl', percent: true },
    hwb: { fn: 'hwb', percent: true },
    lab: { fn: 'lab' },
    lch: { fn: 'lch' },
    oklab: { fn: 'oklab' },
    oklch: { fn: 'oklch' },
  }),
);
const PREDEFINED_SPACES = new Set(['srgb-linear', 'display-p3', 'a98-rgb', 'prophoto-rgb', 'rec2020', 'xyz-d65', 'xyz-d50']);

// Plan 1 hands over sRGB channels and alpha on the 8-bit grid (k/255): channels print as integers 0–255, and alpha
// as 4 decimals with trailing zeros trimmed (51/255 → 0.2, 128/255 → 0.502).
const channel = (v: number) => Math.min(255, Math.max(0, Math.round(v * 255)));
const alphaText = (a: number) => (Math.round(a * 10000) / 10000).toString();
const hex2 = (n: number) => n.toString(16).padStart(2, '0');

function color(v: unknown): string {
  if (!isRecord(v) || typeof v.colorSpace !== 'string') throw unsupported('color', 'needs an object with a colorSpace');
  const components = v.components;
  if (!Array.isArray(components) || components.length !== 3) throw unsupported('color', 'needs exactly 3 components');
  const parts = components.map((c, i) => (c === 'none' ? 'none' : num(c, 'color', `component ${i}`)));
  let alpha = 1;
  if (v.alpha !== undefined) {
    num(v.alpha, 'color', 'alpha');
    alpha = v.alpha as number;
    if (alpha < 0 || alpha > 1) throw unsupported('color', 'alpha must be in [0, 1]');
  }
  const slash = alpha === 1 ? '' : ` / ${alphaText(alpha)}`;
  const space = v.colorSpace;

  if (space === 'srgb') {
    if (components.every((c) => typeof c === 'number')) {
      const bytes = (components as number[]).map(channel);
      return alpha === 1 ? `#${bytes.map(hex2).join('')}` : `rgb(${bytes.join(' ')}${slash})`;
    }
    return `rgb(${components.map((c) => (c === 'none' ? 'none' : String(channel(c as number)))).join(' ')}${slash})`;
  }
  if (Object.hasOwn(FUNCTION_SPACES, space)) {
    const { fn, percent } = FUNCTION_SPACES[space]!;
    const shown = percent ? parts.map((p, i) => (i > 0 && p !== 'none' ? `${p}%` : p)) : parts;
    return `${fn}(${shown.join(' ')}${slash})`;
  }
  if (PREDEFINED_SPACES.has(space)) return `color(${space} ${parts.join(' ')}${slash})`;
  throw unsupported('color', 'colorSpace is not a DTCG colour space');
}

// Scalars -------------------------------------------------------------------------------------------------------

function dimension(v: unknown): string {
  if (!isRecord(v) || (v.unit !== 'px' && v.unit !== 'rem')) throw unsupported('dimension', 'needs { value, unit: "px" | "rem" }');
  const n = num(v.value, 'dimension', 'value');
  return n === '0' ? '0' : `${n}${v.unit}`;
}

// CSS time needs its unit, 0 included (`transition-duration: 0` is invalid).
function duration(v: unknown): string {
  if (!isRecord(v) || (v.unit !== 'ms' && v.unit !== 's')) throw unsupported('duration', 'needs { value, unit: "ms" | "s" }');
  return `${num(v.value, 'duration', 'value')}${v.unit}`;
}

// CSS Fonts 4 generic families, written bare; every other name is a CSS string.
const GENERIC_FAMILIES = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace',
  'ui-rounded', 'math', 'emoji', 'fangsong',
]);

function family(name: unknown): string {
  if (typeof name !== 'string' || name === '') throw unsupported('fontFamily', 'each family must be a non-empty string');
  return GENERIC_FAMILIES.has(name) ? name : cssString(name);
}

function fontFamily(v: unknown): string {
  if (typeof v === 'string') return family(v);
  if (!Array.isArray(v) || v.length === 0) throw unsupported('fontFamily', 'needs a family name or a non-empty list of them');
  return v.map(family).join(', ');
}

function fontWeight(v: unknown): string {
  if (typeof v === 'string') {
    if (!Object.hasOwn(FONT_WEIGHT_ALIASES, v)) throw unsupported('fontWeight', 'is not a DTCG font-weight name');
    return String(FONT_WEIGHT_ALIASES[v]);
  }
  const n = num(v, 'fontWeight', 'the weight');
  if ((v as number) < 1 || (v as number) > 1000) throw unsupported('fontWeight', 'must be in [1, 1000]');
  return n;
}

function cubicBezier(v: unknown): string {
  if (!Array.isArray(v) || v.length !== 4) throw unsupported('cubicBezier', 'needs 4 numbers');
  return `cubic-bezier(${v.map((n, i) => num(n, 'cubicBezier', `item ${i}`)).join(', ')})`;
}

// The DTCG stroke-style names are all CSS border-style keywords.
const STROKE_STYLES = new Set(['solid', 'dashed', 'dotted', 'double', 'groove', 'ridge', 'outset', 'inset']);

// A name is its border-style keyword. A `{ dashArray, lineCap }` object is its dash lengths, space-joined, which is
// what SVG `stroke-dasharray` takes; `lineCap` has no place in that value and is dropped.
function strokeStyle(v: unknown): string {
  if (typeof v === 'string' && STROKE_STYLES.has(v)) return v;
  if (isRecord(v)) {
    const dashes = v.dashArray;
    if (!Array.isArray(dashes) || dashes.length === 0) throw unsupported('strokeStyle', 'needs a non-empty dashArray');
    return dashes.map(dimension).join(' ');
  }
  throw unsupported('strokeStyle', 'is not a DTCG stroke style name');
}

// Composites ----------------------------------------------------------------------------------------------------

function field(v: unknown, type: string, key: string): unknown {
  if (!isRecord(v)) throw unsupported(type, 'needs an object');
  if (!Object.hasOwn(v, key)) throw unsupported(type, `needs ${key}`);
  return v[key];
}

function shadowLayer(v: unknown): string {
  const parts = [
    dimension(field(v, 'shadow', 'offsetX')),
    dimension(field(v, 'shadow', 'offsetY')),
    dimension(field(v, 'shadow', 'blur')),
    dimension(field(v, 'shadow', 'spread')),
    color(field(v, 'shadow', 'color')),
  ].join(' ');
  return (v as Json).inset === true ? `inset ${parts}` : parts;
}

function shadow(v: unknown): string {
  if (!Array.isArray(v)) return shadowLayer(v);
  if (v.length === 0) throw unsupported('shadow', 'needs at least 1 layer');
  return v.map(shadowLayer).join(', ');
}

// The CSS font shorthand: weight, size/line-height, family. It has no place for letterSpacing, so this value never
// carries it; a project that needs it aliases a `letter-spacing.*` token and applies that with `letter-spacing`.
function typography(v: unknown): string {
  const weight = fontWeight(field(v, 'typography', 'fontWeight'));
  const size = dimension(field(v, 'typography', 'fontSize'));
  const lineHeight = num(field(v, 'typography', 'lineHeight'), 'typography', 'lineHeight');
  return `${weight} ${size}/${lineHeight} ${fontFamily(field(v, 'typography', 'fontFamily'))}`;
}

// Lossy: CSS border-style has no dash lengths, so a dashArray style becomes `dashed`, the nearest keyword; the
// lengths and lineCap are dropped.
function border(v: unknown): string {
  const style = field(v, 'border', 'style');
  const written = strokeStyle(style); // validates either form
  return `${dimension(field(v, 'border', 'width'))} ${isRecord(style) ? 'dashed' : written} ${color(field(v, 'border', 'color'))}`;
}

// A gradient is its stop list, `<color> <position×100>%`, comma-joined. DTCG gives a gradient no type or angle, so the
// project supplies the function and direction: `linear-gradient(90deg, var(--fx-gradient-brand))`. A position outside
// [0, 1] is clamped (DTCG Format §9.7); percentages are rounded to 4 decimals, so 0.07 is 7%, not 7.000000000000001%.
function gradient(v: unknown): string {
  if (!Array.isArray(v) || v.length === 0) throw unsupported('gradient', 'needs a non-empty list of stops');
  return v
    .map((stop) => {
      num(field(stop, 'gradient', 'position'), 'gradient', 'position');
      const position = Math.min(1, Math.max(0, (stop as Json).position as number));
      return `${color(field(stop, 'gradient', 'color'))} ${Math.round(position * 1000000) / 10000}%`;
    })
    .join(', ');
}

const transition = (v: unknown) =>
  `${duration(field(v, 'transition', 'duration'))} ${cubicBezier(field(v, 'transition', 'timingFunction'))} ${duration(field(v, 'transition', 'delay'))}`;

const WRITERS: Readonly<Record<DtcgType, (v: unknown) => string>> = Object.freeze(
  Object.assign(Object.create(null) as Record<DtcgType, (v: unknown) => string>, {
    color,
    dimension,
    fontFamily,
    fontWeight,
    duration,
    cubicBezier,
    number: (v: unknown) => num(v, 'number', 'the value'),
    strokeStyle,
    border,
    transition,
    shadow,
    gradient,
    typography,
  } satisfies Record<DtcgType, (v: unknown) => string>),
);

/** The CSS value of a resolved DTCG value. Throws EscapeError on a shape CSS can't hold as written. */
export function cssValue(type: DtcgType, value: unknown): string {
  if (typeof type !== 'string' || !Object.hasOwn(WRITERS, type)) throw new EscapeError('cssValue: not a DTCG type');
  return WRITERS[type](value);
}
