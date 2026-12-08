// Compose value transforms (Plan 6 Task 2). Each turns a resolved DTCG value into the Kotlin literal Compose holds:
// dimensions in dp or sp (px 1:1, rem × basePx), durations in integral milliseconds, cubic béziers as
// CubicBezierEasing, font weights as FontWeight, numbers as Float. Colours use Style Dictionary's built-in
// `color/composeColor` (Color(0xAARRGGBB)). A value Compose cannot hold is a TokenValueError naming the token; nothing
// is rounded to fit.
//
// Why the custom transforms: Style Dictionary 5.7.1's built-in `size/compose/remToDp` turns {16, 'px'} into '256.00.dp'.
import type { Hooks, TransformedToken } from 'style-dictionary/types';
import { platformNames, type DtcgType } from '../../../core/names.js';
import type { ResolvedToken } from '../../../core/seams.js';
import { FONT_WEIGHT_ALIASES } from '../../../tokens/dtcg.js';
import { isUiToken } from '../../../tokens/style-dictionary.js';
import { kotlinName } from '../kotlin-names.js';

export class TokenValueError extends Error {
  readonly token: string;
  constructor(token: string, message: string) {
    super(`${token}: ${message}`);
    this.name = 'TokenValueError';
    this.token = token;
  }
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

// Kotlin's Float bounds: Compose holds Dp, TextUnit, easing control points and alpha as Float.
const FLOAT_MAX = 3.4028234663852886e38;
const FLOAT_MIN_POSITIVE = 1.401298464324817e-45;
const INT_MAX = 2147483647;

/** Places the decimal point of a toExponential() mantissa `m` (e.g. '1.25') `exp` places to the right. */
function expand(m: string, exp: number): string {
  const negative = m.startsWith('-');
  const [whole, frac = ''] = (negative ? m.slice(1) : m).split('.');
  const digits = whole! + frac;
  const point = whole!.length + exp;
  let out: string;
  if (point <= 0) out = `0.${'0'.repeat(-point)}${digits}`;
  else if (point >= digits.length) out = digits + '0'.repeat(point - digits.length);
  else out = `${digits.slice(0, point)}.${digits.slice(point)}`;
  if (out.includes('.')) out = out.replace(/0+$/, '').replace(/\.$/, '');
  out = out.replace(/^0+(?=\d)/, '');
  return negative && out !== '0' ? `-${out}` : out;
}

/** `n` × 10^`shift` as an exact decimal string, from the shortest decimal that round-trips `n`. */
function decimal(n: number, shift = 0): string {
  const [m, e] = n.toExponential().split('e');
  return expand(m!, Number(e) + shift);
}

/** A finite number as Kotlin source writes it: 16 → '16', 0.5 → '0.5', 1e-7 → '0.0000001'; never exponent form. */
export function formatKotlinNumber(n: number): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`formatKotlinNumber: ${String(n)} is not a finite number`);
  if (n === 0) return '0';
  return decimal(n);
}

function finite(token: string, v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new TokenValueError(token, `${what} must be a finite number`);
  return v;
}

/** A value Compose holds as a Float: in Float range, and not so small that it would become 0. */
function asFloat(token: string, n: number, what: string): number {
  const a = Math.abs(n);
  if (a > FLOAT_MAX) throw new TokenValueError(token, `${what} ${formatKotlinNumber(n)} is outside Kotlin's Float range`);
  if (a !== 0 && a < FLOAT_MIN_POSITIVE) throw new TokenValueError(token, `${what} ${formatKotlinNumber(n)} is too small for a Kotlin Float (it would be 0)`);
  return n;
}

const floatLiteral = (token: string, n: number, what: string) => `${formatKotlinNumber(asFloat(token, n, what))}f`;

/** `16.dp`, `0.5.sp`: an Int receiver while it fits in Int, a Double receiver beyond. */
function unitLiteral(token: string, n: number, unit: 'dp' | 'sp' | 'em'): string {
  asFloat(token, n, 'the value');
  const text = formatKotlinNumber(n);
  return `${Number.isInteger(n) && Math.abs(n) > INT_MAX ? `${text}.0` : text}.${unit}`;
}

const LEGACY_DIMENSION = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem)$/;

/** A DTCG dimension in px: { value, unit: 'px' | 'rem' }, or a legacy 'Npx' / 'Nrem' string; rem is × basePx. */
export function dimensionPx(token: string, value: unknown, basePx: number): number {
  let n: number;
  let unit: unknown;
  if (typeof value === 'string') {
    const m = LEGACY_DIMENSION.exec(value);
    if (m === null) throw new TokenValueError(token, 'a dimension string must be a number followed by px or rem');
    n = Number(m[1]);
    unit = m[2];
  } else if (isRecord(value)) {
    n = finite(token, value.value, 'the dimension value');
    unit = value.unit;
  } else throw new TokenValueError(token, 'a dimension needs { value, unit }');
  if (unit === 'px') return n;
  if (unit === 'rem') return n * basePx;
  throw new TokenValueError(token, `unit ${JSON.stringify(unit)} is not px or rem; Compose dimensions take only those`);
}

/** A DTCG duration as integral milliseconds: { value, unit: 'ms' | 's' }. Exact: 0.035 s is 35 ms. */
export function durationMs(token: string, value: unknown): number {
  if (!isRecord(value)) throw new TokenValueError(token, 'a duration needs { value, unit }');
  const n = finite(token, value.value, 'the duration value');
  if (value.unit !== 'ms' && value.unit !== 's') throw new TokenValueError(token, `unit ${JSON.stringify(value.unit)} is not ms or s`);
  if (n < 0) throw new TokenValueError(token, 'a duration cannot be negative');
  const ms = n === 0 ? '0' : decimal(n, value.unit === 's' ? 3 : 0);
  if (ms.includes('.')) throw new TokenValueError(token, `${ms} ms is not a whole number of milliseconds, which Compose needs`);
  const out = Number(ms);
  if (out > INT_MAX) throw new TokenValueError(token, `${ms} ms is outside Kotlin's Int range`);
  return out;
}

function fontWeight(token: string, value: unknown): number {
  if (typeof value === 'string') {
    if (!Object.hasOwn(FONT_WEIGHT_ALIASES, value)) throw new TokenValueError(token, `${JSON.stringify(value)} is not a DTCG font-weight name`);
    return FONT_WEIGHT_ALIASES[value]!;
  }
  const n = finite(token, value, 'the font weight');
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new TokenValueError(token, 'a Compose FontWeight is a whole number in [1, 1000]');
  return n;
}

function easing(token: string, value: unknown): string {
  if (!Array.isArray(value) || value.length !== 4) throw new TokenValueError(token, 'a cubicBezier needs 4 numbers');
  const [x1, y1, x2, y2] = value.map((v, i) => finite(token, v, `cubicBezier item ${i}`)) as [number, number, number, number];
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) throw new TokenValueError(token, 'cubicBezier x values must be in [0, 1]');
  return `CubicBezierEasing(${[x1, y1, x2, y2].map((n) => floatLiteral(token, n, 'a control point')).join(', ')})`;
}

export const ANDROID_TRANSFORMS: readonly string[] = Object.freeze([
  'izzy-ds/android/name',
  'izzy-ds/android/dp',
  'izzy-ds/android/sp',
  'izzy-ds/android/ms',
  'izzy-ds/android/easing',
  'izzy-ds/android/font-weight',
  'izzy-ds/android/float',
  'color/composeColor',
]);

const nameOf = (t: TransformedToken) => t.path.join('.');
const typeOf = (t: TransformedToken) => t.$type as DtcgType;
const ofType = (type: DtcgType) => (t: TransformedToken) => isUiToken(t) && t.$type === type;

/** The Kotlin property of a token inside its `Ds<Group>` object: platformNames' part after the first '.', through kotlinName. */
export function kotlinPropertyOf(name: string, type: DtcgType, prefix: string): string {
  const android = platformNames(name, type, prefix).android;
  return kotlinName(android.slice(android.indexOf('.') + 1));
}

export function androidHooks(opts: { prefix: string; spGroups: string[]; basePx: number }): Hooks {
  const sp = (t: TransformedToken) => opts.spGroups.includes(t.path[0]!);
  const dimension = ofType('dimension');
  return {
    transforms: {
      'izzy-ds/android/name': {
        type: 'name',
        filter: isUiToken,
        transform: (t) => kotlinPropertyOf(nameOf(t), typeOf(t), opts.prefix),
      },
      'izzy-ds/android/dp': {
        type: 'value',
        filter: (t) => dimension(t) && !sp(t),
        transform: (t) => unitLiteral(nameOf(t), dimensionPx(nameOf(t), t.$value, opts.basePx), 'dp'),
      },
      'izzy-ds/android/sp': {
        type: 'value',
        filter: (t) => dimension(t) && sp(t),
        transform: (t) => unitLiteral(nameOf(t), dimensionPx(nameOf(t), t.$value, opts.basePx), 'sp'),
      },
      'izzy-ds/android/ms': {
        type: 'value',
        filter: ofType('duration'),
        transform: (t) => String(durationMs(nameOf(t), t.$value)),
      },
      'izzy-ds/android/easing': {
        type: 'value',
        filter: ofType('cubicBezier'),
        transform: (t) => easing(nameOf(t), t.$value),
      },
      'izzy-ds/android/font-weight': {
        type: 'value',
        filter: ofType('fontWeight'),
        transform: (t) => `FontWeight(${fontWeight(nameOf(t), t.$value)})`,
      },
      'izzy-ds/android/float': {
        type: 'value',
        filter: ofType('number'),
        transform: (t) => floatLiteral(nameOf(t), finite(nameOf(t), t.$value, 'the number'), 'the number'),
      },
    },
  };
}


/**
 * The tokens with every alias replaced by its resolved value. Android output never keeps references, and Style
 * Dictionary would hand an alias its target's value after the target's own transform (dp where the alias needs sp)
 * or untransformed (a primitive target), so each token is transformed from its own resolved DTCG value.
 */
export function withResolvedValues(tokens: ReadonlyMap<string, ResolvedToken>): Map<string, ResolvedToken> {
  const out = new Map<string, ResolvedToken>();
  for (const [name, token] of tokens) {
    const { aliasOf: _alias, ...rest } = token;
    out.set(name, rest);
  }
  return out;
}
