// The Android theme model (Plan 6 Task 3): which token groups are themed per brand × appearance and which are
// constant, the Kotlin name and type of every UI token, and each theme permutation's literals.
//
// A group (one `Ds<Group>` object) is themed when it holds a colour or typography token, or when any of its literals
// differs between the theme's permutations; every other group is constant and becomes a plain `compose/object`.
// fontFamily tokens have no Kotlin value: they appear in neither list (Task 4 makes them DsFonts properties).
import { ConfigError } from '../../../core/config.js';
import { EscapeError } from '../../../core/escape.js';
import { assertNoCollisions, platformNames, type DtcgType } from '../../../core/names.js';
import { byCodePoint } from '../../../core/order.js';
import type { Permutation, ResolvedSet, ResolvedToken } from '../../../core/seams.js';
import { kotlinName } from '../kotlin-names.js';
import type { AndroidOutputOptions } from '../options.js';
import { assertDeclaredNamesUnique, assertPairSuffixes, declaredNames, enumEntries, FIXED_NAMES } from './names.js';
import { TokenValueError } from './transforms.js';

export type KotlinType = 'Color' | 'Dp' | 'TextUnit' | 'Float' | 'Int' | 'Easing' | 'FontWeight' | 'TextStyle';
export interface ModelToken {
  name: string;
  object: string;
  property: string; // kotlinName(...): a keyword is backticked
  type: KotlinType;
}
export interface AndroidModel {
  packageName: string;
  defaultBrand: string;
  brands: string[];
  appearances: string[];
  defaultAppearance: string; // the resolver's default appearance: DsTheme's fallback when the system can't choose
  system: { light: string | null; dark: string | null }; // systemAppearances(...): what dsSystemAppearance() picks
  constants: { object: string; tokens: ModelToken[] }[];
  themed: { object: string; tokens: ModelToken[] }[];
  values: { brand: string; appearance: string; literals: ReadonlyMap<string, string> }[];
  fontFamilies: { family: string; property: string; weights: number[] }[];
}

/** One rem in px. Android has no root font size; the kit's rem is the web default. */
export const REM_PX = 16;

const SUPPORTED: ReadonlySet<DtcgType> = new Set<DtcgType>(['color', 'dimension', 'number', 'duration', 'cubicBezier', 'fontFamily', 'fontWeight', 'typography']);

// Names the generated theme declares in the token package whatever the tokens; a token group must not become one of them.
const RESERVED_OBJECTS: ReadonlySet<string> = new Set(FIXED_NAMES);

export function permKey(p: Permutation): string {
  return `${p.brand}|${p.appearance}`;
}

const isUi = (t: ResolvedToken) => t.tier !== 'primitive';

/**
 * Every UI token of the set (the union over permutations, first definition wins), sorted by name. Throws
 * TokenValueError on a type Android does not support and NameCollisionError when two tokens share a platform name.
 */
export function uiTokensOf(set: ResolvedSet, prefix: string): ResolvedToken[] {
  assertSameShape(set);
  const byName = new Map<string, ResolvedToken>();
  for (const p of set.permutations) for (const t of p.tokens.values()) if (isUi(t) && !byName.has(t.name)) byName.set(t.name, t);
  const tokens = [...byName.values()].sort((a, b) => byCodePoint(a.name, b.name));
  for (const t of tokens) {
    if (!SUPPORTED.has(t.type)) {
      throw new TokenValueError(t.name, `type ${t.type} has no Android output; supported types are ${[...SUPPORTED].join(', ')}`);
    }
    kotlinPlaceOf(t, prefix);
  }
  assertNoCollisions(
    tokens.map((t) => ({ name: t.name, type: t.type, tier: t.tier as 'semantic' | 'component' })),
    prefix,
  );
  return tokens;
}

/** A token keeps its type and tier in every permutation: the generator's own check, whatever built the set. */
function assertSameShape(set: ResolvedSet): void {
  const first = new Map<string, { token: ResolvedToken; at: string }>();
  for (const p of set.permutations) {
    const at = permKey(p.input);
    for (const t of p.tokens.values()) {
      const seen = first.get(t.name);
      if (seen === undefined) {
        first.set(t.name, { token: t, at });
        continue;
      }
      for (const field of ['type', 'tier'] as const) {
        if (seen.token[field] !== t[field]) {
          throw new TokenValueError(
            t.name,
            `its ${field} is ${seen.token[field]} in the permutation ${seen.at} but ${t[field]} in ${at}; a token has one ${field} in every permutation`,
          );
        }
      }
    }
  }
}

/** The name after the group, as platformNames builds it ('space.inline-md' → 'inlineMd'). */
function propertyPart(name: string): string {
  const [group, ...rest] = name.split('.');
  let camel = rest
    .flatMap((s) => s.split('-'))
    .filter(Boolean)
    .map((p, i) => (i === 0 ? p : p.charAt(0).toUpperCase() + p.slice(1)))
    .join('');
  if (/^[0-9]/.test(camel)) camel = group!.split('-').filter(Boolean).map((p, i) => (i === 0 ? p : p.charAt(0).toUpperCase() + p.slice(1))).join('') + camel;
  return camel;
}

/** The token's Kotlin place; a name that gives none is a TokenValueError with the token's path and how to rename it. */
function kotlinPlaceOf(t: ResolvedToken, prefix: string): void {
  try {
    platformNames(t.name, t.type, prefix);
  } catch (err) {
    if (!(err instanceof EscapeError)) throw err;
    if (propertyPart(t.name) === '') {
      throw new TokenValueError(t.name, 'gives no Kotlin property name: the segments after the group hold no letter or digit; rename it so that one of them does (e.g. space.inline-md)');
    }
    throw new TokenValueError(t.name, `gives no name every platform accepts (${err.message}); rename it`);
  }
}

/** The token's `Ds<Group>` object and its property there, from platformNames(...).android. */
export function androidPlace(name: string, type: DtcgType, prefix: string): { object: string; property: string } {
  const android = platformNames(name, type, prefix).android;
  const dot = android.indexOf('.');
  return { object: android.slice(0, dot), property: kotlinName(android.slice(dot + 1)) };
}

export function kotlinTypeOf(t: ResolvedToken, spGroups: readonly string[]): KotlinType | null {
  switch (t.type) {
    case 'color':
      return 'Color';
    case 'dimension':
      return spGroups.includes(t.name.split('.')[0]!) ? 'TextUnit' : 'Dp';
    case 'number':
      return 'Float';
    case 'duration':
      return 'Int';
    case 'cubicBezier':
      return 'Easing';
    case 'fontWeight':
      return 'FontWeight';
    case 'typography':
      return 'TextStyle';
    default:
      return null; // fontFamily: no Kotlin value
  }
}

/** The theme's brands (outputOptions.android.brands, in resolver order), every appearance, and the default brand. */
export function themeAxes(set: ResolvedSet, options: AndroidOutputOptions): { brands: string[]; appearances: string[]; defaultBrand: string } {
  if (options.brands !== undefined) {
    const unknown = options.brands.filter((b) => !set.brands.includes(b));
    if (unknown.length > 0) {
      throw new ConfigError(
        'outputOptions.android.brands',
        `${unknown.map((b) => JSON.stringify(b)).join(', ')} ${unknown.length === 1 ? 'is not a brand' : 'are not brands'} of the token resolver (brands: ${set.brands.join(', ')})`,
      );
    }
  }
  const brands = options.brands === undefined ? [...set.brands] : set.brands.filter((b) => options.brands!.includes(b));
  const unmapped = set.appearances.filter((a) => !Object.hasOwn(options.appearanceMode, a));
  if (unmapped.length > 0) {
    throw new ConfigError(
      'outputOptions.android.appearanceMode',
      `no light/dark mode for appearance ${unmapped.map((a) => JSON.stringify(a)).join(', ')}; add it, e.g. { ${JSON.stringify(unmapped[0])}: "light" }`,
    );
  }
  const def = set.defaultPermutation.brand;
  return { brands, appearances: [...set.appearances], defaultBrand: brands.includes(def) ? def : brands[0]! };
}

/**
 * What dsSystemAppearance() picks for the system's light and dark mode, by appearanceMode: the default appearance
 * for its own mode; for the other mode, the canonical id ('light' or 'dark', whichever has that mode). No other
 * appearance (high contrast) is chosen automatically. null: no appearance for that mode, DsTheme keeps the default.
 */
export function systemAppearances(
  appearances: readonly string[],
  defaultAppearance: string,
  mode: Readonly<Record<string, 'light' | 'dark'>>,
): { light: string | null; dark: string | null } {
  const pick = (m: 'light' | 'dark') =>
    mode[defaultAppearance] === m ? defaultAppearance : (['light', 'dark'].find((id) => appearances.includes(id) && mode[id] === m) ?? null);
  return { light: pick('light'), dark: pick('dark') };
}

/** The theme's permutations: brands × appearances, brand-major, in resolver order. */
export function themePermutations(axes: { brands: string[]; appearances: string[] }): Permutation[] {
  return axes.brands.flatMap((brand) => axes.appearances.map((appearance) => ({ brand, appearance })));
}

export function buildAndroidModel(
  set: ResolvedSet,
  literals: ReadonlyMap<string, ReadonlyMap<string, string>>,
  options: AndroidOutputOptions,
  prefix: string,
): AndroidModel {
  const ui = uiTokensOf(set, prefix);
  const axes = themeAxes(set, options);
  enumEntries('brand', axes.brands);
  enumEntries('appearance', axes.appearances);
  assertPairSuffixes(axes.brands, axes.appearances);
  const tokens: ModelToken[] = [];
  for (const t of ui) {
    const type = kotlinTypeOf(t, options.spGroups);
    if (type === null) continue;
    tokens.push({ name: t.name, ...androidPlace(t.name, t.type, prefix), type });
  }
  const values = themePermutations(axes).map((p) => {
    const lit = literals.get(permKey(p));
    if (lit === undefined) throw new Error(`no Android literals for the permutation ${permKey(p)}`);
    const own = new Map<string, string>();
    for (const t of tokens) {
      const v = lit.get(t.name);
      if (v === undefined) throw new TokenValueError(t.name, `has no value in the permutation ${permKey(p)}; every theme permutation must define every UI token`);
      own.set(t.name, v);
    }
    return { brand: p.brand, appearance: p.appearance, literals: own as ReadonlyMap<string, string> };
  });

  const groups = new Map<string, ModelToken[]>();
  for (const t of tokens) groups.set(t.object, [...(groups.get(t.object) ?? []), t]);
  const constants: AndroidModel['constants'] = [];
  const themed: AndroidModel['themed'] = [];
  for (const object of [...groups.keys()].sort(byCodePoint)) {
    const list = groups.get(object)!;
    if (RESERVED_OBJECTS.has(object) || object.endsWith('Values')) {
      throw new TokenValueError(list[0]!.name, `its group becomes ${object}, a name the generated Android theme uses itself; rename the group`);
    }
    const varies = list.some((t) => t.type === 'Color' || t.type === 'TextStyle' || values.some((v) => v.literals.get(t.name) !== values[0]!.literals.get(t.name)));
    const typography = list.filter((t) => t.type === 'TextStyle');
    if (typography.length > 0 && typography.length !== list.length) {
      const other = list.find((t) => t.type !== 'TextStyle')!;
      throw new TokenValueError(
        typography[0]!.name,
        `is a typography token in ${object}, which also holds ${other.name}; on Android a group holds typography tokens only`,
      );
    }
    (varies ? themed : constants).push({ object, tokens: list });
  }
  assertDeclaredNamesUnique(declaredNames({ brands: axes.brands, appearances: axes.appearances, themed, constants }));
  return {
    packageName: options.packageName,
    defaultBrand: axes.defaultBrand,
    brands: axes.brands,
    appearances: axes.appearances,
    defaultAppearance: set.defaultPermutation.appearance,
    system: systemAppearances(axes.appearances, set.defaultPermutation.appearance, options.appearanceMode),
    constants,
    themed,
    values,
    fontFamilies: [],
  };
}
