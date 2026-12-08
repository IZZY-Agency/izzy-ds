// Compose value transforms (Plan 6 Task 2). Each turns a resolved DTCG value into the Kotlin literal Compose holds:
// dimensions in dp or sp (px 1:1, rem × basePx), durations in integral milliseconds, cubic béziers as
// CubicBezierEasing, font weights as FontWeight, numbers as Float, typography as TextStyle. Colours use Style Dictionary's built-in
// `color/composeColor` (Color(0xAARRGGBB)). A value Compose cannot hold is a TokenValueError naming the token; nothing
// is rounded to fit.
//
// Why the custom transforms: Style Dictionary 5.7.1's built-in `size/compose/remToDp` turns {16, 'px'} into '256.00.dp'.
import type { Hooks, TransformedToken } from 'style-dictionary/types';
import { platformNames, type DtcgType } from '../../../core/names.js';
import type { ResolvedToken } from '../../../core/seams.js';
import { isUiToken } from '../../../tokens/style-dictionary.js';
import { kotlinName } from '../kotlin-names.js';
import {
  TokenValueError,
  dimensionPx,
  durationMs,
  easingLiteral,
  finite,
  floatLiteral,
  fontWeightValue,
  formatKotlinNumber,
  unitLiteral,
} from './kotlin-values.js';
import { textStyleLiteral, typographyFamilyLiteral } from './typography.js';

export { TokenValueError, dimensionPx, durationMs, formatKotlinNumber };

export const ANDROID_TRANSFORMS: readonly string[] = Object.freeze([
  'izzy-ds/android/name',
  'izzy-ds/android/dp',
  'izzy-ds/android/sp',
  'izzy-ds/android/ms',
  'izzy-ds/android/easing',
  'izzy-ds/android/font-weight',
  'izzy-ds/android/float',
  'izzy-ds/android/typography',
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
        transform: (t) => easingLiteral(nameOf(t), t.$value),
      },
      'izzy-ds/android/font-weight': {
        type: 'value',
        filter: ofType('fontWeight'),
        transform: (t) => `FontWeight(${fontWeightValue(nameOf(t), t.$value)})`,
      },
      'izzy-ds/android/float': {
        type: 'value',
        filter: ofType('number'),
        transform: (t) => floatLiteral(nameOf(t), finite(nameOf(t), t.$value, 'the number'), 'the number'),
      },
      'izzy-ds/android/typography': {
        type: 'value',
        filter: ofType('typography'),
        transform: (t) => textStyleLiteral(nameOf(t), t.$value, typographyFamilyLiteral, opts.basePx),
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
