// Token values as Swift and Asset Catalog JSON (Plan 5 Task 2).
import { swiftString } from '../../../core/escape.js';
import { toSrgb, type DtcgColor } from '../../../tokens/color.js';
import { FONT_WEIGHT_ALIASES } from '../../../tokens/dtcg.js';
import { IosTokenError, type IosAppearance } from './fold.js';

const REM_PX = 16;

/**
 * A number as a Swift literal: fixed-point digits of the shortest decimal that reads back as the same value (JavaScript's
 * own shortest form, with its exponent moved into the digits), never an exponent and never `-0`.
 */
export function swiftNumber(n: number, token: string): string {
  if (!Number.isFinite(n)) throw new IosTokenError(token, `${n} is not a finite number`);
  if (n === 0) return '0';
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(String(n));
  if (m === null) return String(n);
  const [, sign, int, frac = '', exp] = m;
  const digits = int! + frac;
  const point = int!.length + Number(exp);
  const fixed = point <= 0 ? `0.${'0'.repeat(-point)}${digits}` : point >= digits.length ? digits + '0'.repeat(point - digits.length) : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return sign + fixed;
}

/** A dimension in points: px as is, rem × 16. */
export function points(v: unknown, token: string): number {
  const d = v as { value?: unknown; unit?: unknown } | null;
  if (d === null || typeof d !== 'object' || typeof d.value !== 'number') throw new IosTokenError(token, 'is not a dimension');
  if (d.unit === 'px') return d.value;
  if (d.unit === 'rem') return d.value * REM_PX;
  throw new IosTokenError(token, `has unit ${JSON.stringify(d.unit)}; iOS takes px or rem`);
}

/** A duration in seconds. */
export function seconds(v: unknown, token: string): number {
  const d = v as { value?: unknown; unit?: unknown } | null;
  if (d === null || typeof d !== 'object' || typeof d.value !== 'number') throw new IosTokenError(token, 'is not a duration');
  if (d.unit === 'ms') return d.value / 1000;
  if (d.unit === 's') return d.value;
  throw new IosTokenError(token, `has unit ${JSON.stringify(d.unit)}; a duration takes ms or s`);
}

// Dynamic Type text styles and their default sizes at .large (points).
export const TEXT_STYLES: readonly [string, number][] = [
  ['largeTitle', 34], ['title', 28], ['title2', 22], ['title3', 20], ['body', 17],
  ['callout', 16], ['subheadline', 15], ['footnote', 13], ['caption', 12], ['caption2', 11],
];

/** The text style whose default size is nearest; a tie goes to the larger. */
export function textStyle(size: number): [string, number] {
  let best = TEXT_STYLES[0]!;
  for (const s of TEXT_STYLES) if (Math.abs(s[1] - size) < Math.abs(best[1] - size)) best = s;
  return best;
}

const WEIGHTS: readonly string[] = ['ultraLight', 'thin', 'light', 'regular', 'medium', 'semibold', 'bold', 'heavy', 'black'];

/** The SwiftUI weight nearest a DTCG fontWeight (a number, or a Format §8.4 name). */
export function weight(w: unknown, token: string): string {
  const n = typeof w === 'number' ? w : typeof w === 'string' && Object.hasOwn(FONT_WEIGHT_ALIASES, w) ? FONT_WEIGHT_ALIASES[w]! : undefined;
  if (n === undefined) throw new IosTokenError(token, `fontWeight ${JSON.stringify(w)} is not a number or a DTCG weight name`);
  const i = Math.min(9, Math.max(1, Math.round(n / 100)));
  return WEIGHTS[i - 1]!;
}

const GENERIC: Readonly<Record<string, string>> = {
  'system-ui': 'default', '-apple-system': 'default', 'ui-sans-serif': 'default', 'sans-serif': 'default',
  'ui-monospace': 'monospaced', monospace: 'monospaced',
  'ui-serif': 'serif', serif: 'serif',
  'ui-rounded': 'rounded',
};

export interface IosFont {
  swift: string; // the Font expression
  customFamily?: string;
  notProjected: string[]; // reasons
}

/** A typography value as a SwiftUI Font. `system`: the token is one of outputOptions.ios.systemFontRoles. */
export function font(v: unknown, token: string, system: boolean): IosFont {
  const t = v as { fontFamily?: unknown; fontSize?: unknown; fontWeight?: unknown } | null;
  if (t === null || typeof t !== 'object') throw new IosTokenError(token, 'is not a typography value');
  const families = Array.isArray(t.fontFamily) ? t.fontFamily : [t.fontFamily];
  const family = families[0];
  if (typeof family !== 'string' || family === '') throw new IosTokenError(token, 'has no font family');
  const size = points(t.fontSize, token);
  const [style, styleSize] = textStyle(size);
  const w = weight(t.fontWeight ?? 400, token);
  const design = Object.hasOwn(GENERIC, family) ? GENERIC[family] : undefined; // never an inherited property
  if (system || design !== undefined) {
    const notProjected = size === styleSize ? [] : [`fontSize ${swiftNumber(size, token)}pt: .system takes .${style}'s ${styleSize}pt`];
    const swift = system ? `.system(.${style}, weight: .${w})` : `.system(.${style}, design: .${design}, weight: .${w})`;
    return { swift, notProjected };
  }
  return { swift: `.custom(${swiftString(family)}, size: ${swiftNumber(size, token)}, relativeTo: .${style}).weight(.${w})`, customFamily: family, notProjected: [] };
}

export interface Rgba8 { r: number; g: number; b: number; a: number } // 0-255
export function rgba8(v: unknown): Rgba8 {
  const s = toSrgb(v as DtcgColor);
  const b = (x: number) => Math.min(255, Math.max(0, Math.round(x * 255)));
  return { r: b(s.r), g: b(s.g), b: b(s.b), a: b(Number(s.alpha.toFixed(3))) };
}

const hex = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;
const LUMINOSITY_DARK = { appearance: 'luminosity', value: 'dark' };
const CONTRAST_HIGH = { appearance: 'contrast', value: 'high' };

function colorEntry(v: unknown, appearances?: { appearance: string; value: string }[]): Record<string, unknown> {
  const s = toSrgb(v as DtcgColor);
  const c = rgba8(v);
  return {
    ...(appearances === undefined ? {} : { appearances }),
    color: { 'color-space': 'srgb', components: { alpha: s.alpha.toFixed(3), blue: hex(c.b), green: hex(c.g), red: hex(c.r) } },
    idiom: 'universal',
  };
}

/**
 * Which appearance's value each colorset entry carries, in Xcode's order: universal (light, else dark, else the first),
 * dark when light exists too, high contrast, and dark + high contrast (that appearance, else dark when both dark and
 * high contrast exist, so dark users with Increase Contrast never get the light palette).
 */
export function colorsetPlan(present: readonly IosAppearance[]): { entry: 'universal' | 'dark' | 'high' | 'dark-high'; from: IosAppearance }[] {
  const has = (a: IosAppearance) => present.includes(a);
  const universal: IosAppearance = has('light') ? 'light' : has('dark') ? 'dark' : present[0]!;
  const plan: { entry: 'universal' | 'dark' | 'high' | 'dark-high'; from: IosAppearance }[] = [{ entry: 'universal', from: universal }];
  if (has('light') && has('dark')) plan.push({ entry: 'dark', from: 'dark' });
  if (has('high-contrast') && universal !== 'high-contrast') plan.push({ entry: 'high', from: 'high-contrast' });
  if (has('dark-high-contrast') && universal !== 'dark-high-contrast') plan.push({ entry: 'dark-high', from: 'dark-high-contrast' });
  else if (has('dark') && has('high-contrast')) plan.push({ entry: 'dark-high', from: 'dark' });
  return plan;
}

export function colorsetJson(values: Partial<Record<IosAppearance, unknown>>, present: readonly IosAppearance[]): Record<string, unknown> {
  const appearancesOf = { universal: undefined, dark: [LUMINOSITY_DARK], high: [CONTRAST_HIGH], 'dark-high': [LUMINOSITY_DARK, CONTRAST_HIGH] };
  return {
    colors: colorsetPlan(present).map((p) => colorEntry(values[p.from], appearancesOf[p.entry])),
    info: { author: 'xcode', version: 1 },
  };
}
