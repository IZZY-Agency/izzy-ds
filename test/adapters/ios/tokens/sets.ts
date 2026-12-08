// Test inputs, not a real brand: brands `fixture-a` and `fixture-b`, the token names and every value below exist only to
// exercise the iOS token output (Plan 5 Task 2). The real example's tokens are read from examples/izzy/ in output.test.ts.
import type { Config } from '../../../../src/core/config.js';
import type { Permutation, ResolvedSet, ResolvedToken } from '../../../../src/core/seams.js';

type Srgb = [number, number, number];
export const srgb = (components: Srgb, alpha?: number) => ({ colorSpace: 'srgb', components, ...(alpha === undefined ? {} : { alpha }) });
export const px = (value: number) => ({ value, unit: 'px' });
export const rem = (value: number) => ({ value, unit: 'rem' });

export const t = (name: string, type: ResolvedToken['type'], tier: ResolvedToken['tier'], value: unknown): ResolvedToken => ({ name, type, tier, value });

/** color.text.default per appearance: #333333 / #f0f0f0 / #000000. */
export const INK: Record<string, Srgb> = {
  light: [0x33 / 255, 0x33 / 255, 0x33 / 255],
  dark: [0xf0 / 255, 0xf0 / 255, 0xf0 / 255],
  'high-contrast': [0, 0, 0],
};

export const BODY = { fontFamily: ['Test Sans', 'sans-serif'], fontSize: px(15), fontWeight: 600, lineHeight: 1.4, letterSpacing: px(0) };

export function foldTokens(p: Permutation, extra: ResolvedToken[] = []): Map<string, ResolvedToken> {
  const list = [
    t('palette.neutral.950', 'color', 'primitive', srgb([0.05, 0.05, 0.05])),
    t('color.text.default', 'color', 'semantic', srgb(INK[p.appearance] ?? INK.light!)),
    t('space.default', 'dimension', 'semantic', px(12)),
    t('space.inline.md', 'dimension', 'semantic', rem(0.75)),
    t('typography.body.md', 'typography', 'semantic', BODY),
    ...extra,
  ];
  return new Map(list.map((token) => [token.name, token]));
}

export function makeSet(
  brands: string[],
  appearances: string[],
  tokens: (p: Permutation) => Map<string, ResolvedToken> = (p) => foldTokens(p),
  def: Permutation = { brand: brands[0]!, appearance: appearances[0]! },
): ResolvedSet {
  return {
    brands,
    appearances,
    defaultPermutation: def,
    permutations: brands.flatMap((brand) => appearances.map((appearance) => ({ input: { brand, appearance }, tokens: tokens({ brand, appearance }) }))),
  };
}

/** brand fixture-a × light, dark, high-contrast. */
export const foldSet = (extra: ResolvedToken[] = []): ResolvedSet => makeSet(['fixture-a'], ['light', 'dark', 'high-contrast'], (p) => foldTokens(p, extra));

/** A test-input config: prefix `fx`, a home that outputs ios. */
export function config(over: Partial<Config> = {}): Config {
  return {
    version: 1,
    role: 'home',
    prefix: 'fx',
    sourceLocale: 'en',
    locales: ['en'],
    a11yLevel: 'AA',
    core: { level: 'strict', gaps: [] },
    platforms: {},
    outputs: ['ios'],
    outputOptions: {},
    globalStyles: [],
    levelChanges: [],
    packageDir: '.',
    ...over,
  } as unknown as Config;
}
