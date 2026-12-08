// Typography and font families on Android (Plan 6 Task 4). A typography token becomes a Compose TextStyle whose
// family is either a generic Compose family or a property of the app-supplied DsFonts (`fonts.<property>`): the home's
// output never names an app font resource. Each distinct custom first family, from typography tokens and from
// standalone fontFamily UI tokens, is one DsFonts property; a standalone fontFamily token produces nothing else.
import { byCodePoint } from '../../../core/order.js';
import type { ResolvedSet } from '../../../core/seams.js';
import { kotlinName } from '../kotlin-names.js';
import { TokenValueError, dimensionPx, finite, fontWeightValue, formatKotlinNumber, isRecord, unitLiteral } from './kotlin-values.js';
import type { AndroidModel } from './model.js';

/** CSS generic first families that map to a Compose family and need nothing from the app. */
export const GENERIC_FAMILIES: Readonly<Record<string, string>> = Object.freeze({
  'sans-serif': 'FontFamily.SansSerif',
  serif: 'FontFamily.Serif',
  monospace: 'FontFamily.Monospace',
  'system-ui': 'FontFamily.Default',
});

const isGeneric = (family: string) => Object.hasOwn(GENERIC_FAMILIES, family);

/** 'Space Grotesk' → 'spaceGrotesk', 'JetBrains Mono' → 'jetBrainsMono'; through kotlinName (a keyword is backticked). */
export function fontFamilyProperty(family: string): string {
  const words = family.split(/[^A-Za-z0-9]+/).filter((w) => w !== '');
  if (words.length === 0) throw new Error(`the font family ${JSON.stringify(family)} has no letters or digits for a Kotlin name`);
  const camel = words.map((w, i) => (i === 0 ? w[0]!.toLowerCase() : w[0]!.toUpperCase()) + w.slice(1)).join('');
  return kotlinName(camel);
}

/** How a TextStyle refers to a first family: a generic Compose family, or the DsFonts property in scope as `fonts`. */
export function typographyFamilyLiteral(family: string): string {
  return isGeneric(family) ? GENERIC_FAMILIES[family]! : `fonts.${fontFamilyProperty(family)}`;
}

/** The first family of a DTCG fontFamily value: a name, or a non-empty list of names. */
function firstFamily(token: string, value: unknown): string {
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first !== 'string' || first === '') throw new TokenValueError(token, 'fontFamily needs a family name or a non-empty list of them');
  return first;
}

function property(token: string, family: string): string {
  try {
    return fontFamilyProperty(family);
  } catch (err) {
    throw new TokenValueError(token, `the font family ${JSON.stringify(family)} gives no Kotlin property: ${(err as Error).message}`);
  }
}

function field(token: string, value: Record<string, unknown>, key: string): unknown {
  if (!Object.hasOwn(value, key)) throw new TokenValueError(token, `a typography value needs ${key}`);
  return value[key];
}

/**
 * A typography value as a Compose TextStyle: fontSize and letterSpacing in sp, lineHeight in em, the weight as
 * FontWeight. letterSpacing is left out when the token has none.
 */
// Android draws text only at a size greater than 0 (Paint.setTextSize); Compose's ParagraphStyle throws on a negative
// line height. A negative letter spacing is legal in both, and in type design: it passes.
function positiveSize(token: string, px: number): number {
  if (px <= 0) throw new TokenValueError(token, `fontSize ${formatKotlinNumber(px)} px must be greater than 0: Android draws text only at a positive size`);
  return px;
}
function lineHeightRatio(token: string, ratio: number): number {
  if (ratio < 0) throw new TokenValueError(token, `lineHeight ${formatKotlinNumber(ratio)} is negative; Compose needs a ratio of 0 or more (e.g. 1.5)`);
  return ratio;
}

export function textStyleLiteral(token: string, value: unknown, familyVal: (family: string) => string, basePx: number): string {
  if (!isRecord(value)) throw new TokenValueError(token, 'a typography value needs an object');
  const family = firstFamily(token, field(token, value, 'fontFamily'));
  let familyText: string;
  try {
    familyText = familyVal(family);
  } catch (err) {
    throw new TokenValueError(token, `the font family ${JSON.stringify(family)} gives no Kotlin property: ${(err as Error).message}`);
  }
  const parts = [
    `fontFamily = ${familyText}`,
    `fontSize = ${unitLiteral(token, positiveSize(token, dimensionPx(token, field(token, value, 'fontSize'), basePx)), 'sp')}`,
    `fontWeight = FontWeight(${fontWeightValue(token, field(token, value, 'fontWeight'))})`,
    `lineHeight = ${unitLiteral(token, lineHeightRatio(token, finite(token, field(token, value, 'lineHeight'), 'lineHeight')), 'em')}`,
  ];
  if (Object.hasOwn(value, 'letterSpacing')) parts.push(`letterSpacing = ${unitLiteral(token, dimensionPx(token, value.letterSpacing, basePx), 'sp')}`);
  return `TextStyle(${parts.join(', ')})`;
}

/**
 * The DsFonts properties: each distinct custom first family of the theme brands' typography tokens and standalone
 * fontFamily UI tokens, sorted by family, with the union of the weights its typography tokens use ([] for a family
 * only a standalone token names). Two families with one property are a TokenValueError naming both.
 */
export function fontFamiliesFor(set: ResolvedSet, brands: string[]): AndroidModel['fontFamilies'] {
  const families = new Map<string, { token: string; weights: Set<number> }>();
  for (const p of set.permutations) {
    if (!brands.includes(p.input.brand)) continue;
    for (const t of p.tokens.values()) {
      if (t.tier === 'primitive') continue;
      let family: string;
      let weight: number | undefined;
      if (t.type === 'typography') {
        if (!isRecord(t.value)) throw new TokenValueError(t.name, 'a typography value needs an object');
        family = firstFamily(t.name, field(t.name, t.value, 'fontFamily'));
        weight = fontWeightValue(t.name, field(t.name, t.value, 'fontWeight'));
      } else if (t.type === 'fontFamily') {
        family = firstFamily(t.name, t.value);
      } else continue;
      if (isGeneric(family)) continue;
      const entry = families.get(family) ?? { token: t.name, weights: new Set<number>() };
      if (weight !== undefined) entry.weights.add(weight);
      families.set(family, entry);
    }
  }
  const byProperty = new Map<string, string>();
  const out: AndroidModel['fontFamilies'] = [];
  for (const family of [...families.keys()].sort(byCodePoint)) {
    const { token, weights } = families.get(family)!;
    const prop = property(token, family);
    const other = byProperty.get(prop);
    if (other !== undefined) {
      throw new TokenValueError(token, `the font families ${JSON.stringify(other)} and ${JSON.stringify(family)} both become the DsFonts property ${prop}`);
    }
    byProperty.set(prop, family);
    out.push({ family, property: prop, weights: [...weights].sort((a, b) => a - b) });
  }
  return out;
}
