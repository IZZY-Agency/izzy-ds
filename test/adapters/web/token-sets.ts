// Test inputs, not a real brand: the brands (`a`, `b`), token names and values below exist only to exercise the web
// token output. Each permutation gives `color.text.default` its own colour, so a test can tell which block won.
import type { Permutation, ResolvedSet, ResolvedToken } from '../../../src/core/seams.js';

type Srgb = [number, number, number];
const srgb = (components: Srgb, alpha?: number) => ({ colorSpace: 'srgb', components, ...(alpha === undefined ? {} : { alpha }) });
const px = (value: number) => ({ value, unit: 'px' });

const t = (name: string, type: ResolvedToken['type'], tier: ResolvedToken['tier'], value: unknown, aliasOf?: string): ResolvedToken => ({
  name,
  type,
  tier,
  value,
  ...(aliasOf === undefined ? {} : { aliasOf }),
});

/** The text colour of each permutation, as components and as the CSS `cssValue` gives for them. */
export const INK: Record<string, { components: Srgb; css: string }> = {
  'a/light': { components: [0.2, 0.2, 0.2], css: '#333333' },
  'a/dark': { components: [0.8, 0.8, 0.8], css: '#cccccc' },
  'a/high-contrast': { components: [0, 0, 0], css: '#000000' },
  'a/dark-high-contrast': { components: [1, 1, 1], css: '#ffffff' },
  'b/light': { components: [0.2, 0.4, 0.6], css: '#336699' },
  'b/dark': { components: [0.6, 0.8, 1], css: '#99ccff' },
  'b/high-contrast': { components: [0, 0, 0.2], css: '#000033' },
  'b/dark-high-contrast': { components: [0.8, 1, 1], css: '#ccffff' },
};

const MONO = ['JetBrains Mono', 'monospace'];

/** One permutation's tokens: primitives, semantic tokens (aliases among them) and a component token. */
export function tokensFor(p: Permutation): Map<string, ResolvedToken> {
  const ink = srgb(INK[`${p.brand}/${p.appearance}`]!.components);
  const accent = srgb([0.9608, 0.7725, 0.2588]);
  const list = [
    t('palette.ink', 'color', 'primitive', ink),
    t('palette.accent', 'color', 'primitive', accent),
    t('palette.space-3', 'dimension', 'primitive', px(12)),
    t('color.text.default', 'color', 'semantic', ink, 'palette.ink'),
    t('color.action.primary', 'color', 'semantic', accent, 'palette.accent'),
    t('color.overlay.scrim', 'color', 'semantic', srgb([0, 0, 0], 0.4)),
    t('button.primary.background', 'color', 'component', accent, 'color.action.primary'),
    t('space.inline.md', 'dimension', 'semantic', px(12), 'palette.space-3'),
    t('radius.control', 'dimension', 'semantic', px(4)),
    t('size.target.web', 'dimension', 'semantic', px(24)),
    t('font.family.mono', 'fontFamily', 'semantic', MONO),
    t('font-weight.bold', 'fontWeight', 'semantic', 700),
    t('font-size.sm', 'dimension', 'semantic', px(13)),
    t('letter-spacing.label', 'dimension', 'semantic', px(0.78)),
    t('line-height.base', 'number', 'semantic', 1.5),
    t('typography.label', 'typography', 'semantic', { fontFamily: MONO, fontSize: px(13), fontWeight: 700, letterSpacing: px(0.78), lineHeight: 1.5 }),
    t('shadow.raised', 'shadow', 'semantic', { color: srgb([0, 0, 0], 0.2), offsetX: px(0), offsetY: px(2), blur: px(4), spread: px(0) }),
    t('motion.easing.standard', 'cubicBezier', 'semantic', [0.16, 1, 0.3, 1]),
    t('motion.duration.base', 'duration', 'semantic', { value: 200, unit: 'ms' }),
  ];
  return new Map(list.map((token) => [token.name, token]));
}

/** brands × appearances, permutations in resolver order (brands by code point, appearances in APPEARANCES order). */
export function makeSet(
  brands: string[],
  appearances: string[],
  def: Permutation,
  tokens: (p: Permutation) => Map<string, ResolvedToken> = tokensFor,
): ResolvedSet {
  return {
    brands,
    appearances,
    defaultPermutation: def,
    permutations: brands.flatMap((brand) => appearances.map((appearance) => ({ input: { brand, appearance }, tokens: tokens({ brand, appearance }) }))),
  };
}

/** Two brands × light/dark, default `{ a, light }`. */
export const twoBrandSet = (): ResolvedSet => makeSet(['a', 'b'], ['light', 'dark'], { brand: 'a', appearance: 'light' });

/** One brand × all four appearances, default `{ a, light }`. */
export const fourAppearanceSet = (): ResolvedSet =>
  makeSet(['a'], ['light', 'dark', 'high-contrast', 'dark-high-contrast'], { brand: 'a', appearance: 'light' });

/** Test inputs for the config: prefix `fx`, a home that outputs web. */
export function configJson(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    role: 'home',
    prefix: 'fx',
    sourceLocale: 'en',
    locales: ['en'],
    a11yLevel: 'AA',
    core: { level: 'observe' },
    outputs: ['web'],
    ...over,
  });
}
