// Token sets for the Android token output tests (Plan 6 Tasks 3 and 4).
//
// Real values: IZZY's dark theme from izzy.agency `tokens.css` (text #dddacf, page surface #0a0b10, raised surface
// #101219, amber #f5c542), as the IZZY example tokens hold them. Everything else is a test input, marked where it is
// defined: the brand `beta`, the `light` and `high-contrast` values, the keyword token `color.is`, the digit-leading
// `space.2xl` / `radius.2xl`, and the primitive `color.amber.400`'s use as a primitive here.
import type { Permutation, ResolvedSet, ResolvedToken } from '../../../src/core/seams.js';

export const srgbHex = (hex: string, alpha?: number) => ({
  colorSpace: 'srgb',
  components: [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255),
  ...(alpha === undefined ? {} : { alpha }),
});
export const px = (value: number) => ({ value, unit: 'px' });
export const rem = (value: number) => ({ value, unit: 'rem' });

export const tok = (name: string, type: ResolvedToken['type'], value: unknown, tier: ResolvedToken['tier'] = 'semantic', aliasOf?: string): ResolvedToken => ({
  name,
  type,
  tier,
  value,
  ...(aliasOf === undefined ? {} : { aliasOf }),
});

// Text and surface colour per permutation. izzy/dark is real; every other entry is a test input.
const INK: Record<string, { text: string; surface: string }> = {
  'izzy|dark': { text: '#dddacf', surface: '#0a0b10' },
  'izzy|light': { text: '#1a1b22', surface: '#f7f6f2' }, // test input
  'izzy|high-contrast': { text: '#000000', surface: '#ffffff' }, // test input
  'beta|dark': { text: '#e0e6ff', surface: '#05060a' }, // test input
  'beta|light': { text: '#202840', surface: '#fafbff' }, // test input
  'beta|high-contrast': { text: '#000010', surface: '#fffff0' }, // test input
};

export interface FixtureOptions {
  brands?: string[];
  appearances?: string[];
  def?: Permutation;
  /** Extra tokens for every permutation (test inputs). */
  extra?: (p: Permutation) => ResolvedToken[];
  /** radius.control per permutation; the default is 4px everywhere. */
  radius?: (p: Permutation) => number;
}

export function fixtureTokens(p: Permutation, opts: FixtureOptions = {}): Map<string, ResolvedToken> {
  const ink = INK[`${p.brand}|${p.appearance}`] ?? { text: '#123456', surface: '#654321' }; // test input
  const list = [
    tok('color.text.default', 'color', srgbHex(ink.text)),
    tok('color.surface.default', 'color', srgbHex(ink.surface)),
    tok('color.is', 'color', srgbHex('#101219')), // test input: a keyword name (the value is IZZY's raised surface)
    tok('color.amber.400', 'color', srgbHex('#f5c542'), 'primitive'), // test input: a primitive
    tok('space.inline.md', 'dimension', px(16)),
    tok('space.2xl', 'dimension', px(24)), // test input: digit-leading part
    tok('radius.2xl', 'dimension', px(16)), // test input: digit-leading part
    tok('radius.control', 'dimension', px(opts.radius?.(p) ?? 4)),
    ...(opts.extra?.(p) ?? []),
  ];
  return new Map(list.map((t) => [t.name, t]));
}

export function fixtureSet(opts: FixtureOptions = {}): ResolvedSet {
  const brands = opts.brands ?? ['izzy', 'beta'];
  const appearances = opts.appearances ?? ['dark', 'light', 'high-contrast'];
  const def = opts.def ?? { brand: brands[0]!, appearance: appearances[0]! };
  return {
    brands,
    appearances,
    defaultPermutation: def,
    permutations: brands.flatMap((brand) => appearances.map((appearance) => ({ input: { brand, appearance }, tokens: fixtureTokens({ brand, appearance }, opts) }))),
  };
}
