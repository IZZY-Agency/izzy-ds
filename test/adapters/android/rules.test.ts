// The review of PR #101 (K01, K02, K07, K09): values that compile but fail or mislead at run time.
import { describe, expect, it } from 'vitest';
import { androidOutputOptionsSchema, type AndroidOutputOptions } from '../../../src/adapters/android/options.js';
import { buildRenderMatrix } from '../../../src/adapters/android/tokens/matrix.js';
import { buildAndroidModel, systemAppearances } from '../../../src/adapters/android/tokens/model.js';
import { renderMaterialKt } from '../../../src/adapters/android/tokens/render-material.js';
import { renderThemeKt } from '../../../src/adapters/android/tokens/render-theme.js';
import { permutationLiterals } from '../../../src/adapters/android/tokens/sd.js';
import { TokenValueError, floatLiteral, unitLiteral } from '../../../src/adapters/android/tokens/kotlin-values.js';
import { fontFamiliesFor, textStyleLiteral } from '../../../src/adapters/android/tokens/typography.js';
import type { ResolvedSet } from '../../../src/core/seams.js';
import { androidConfig, fixtureRoles, fixtureSet, px, rem, tok, typographyTokens, type FixtureOptions } from './fixtures.js';

const PREFIX = 'ds';
const options = (over: Record<string, unknown> = {}): AndroidOutputOptions => androidOutputOptionsSchema.parse(over);
async function modelOf(set: ResolvedSet, opts = options()) {
  const base = buildAndroidModel(set, await permutationLiterals(set, opts, PREFIX), opts, PREFIX);
  return { ...base, fontFamilies: fontFamiliesFor(set, base.brands) };
}
const family = () => 'FontFamily.Default';
// test input: a typography value with one field replaced
const style = (over: Record<string, unknown>) => ({ fontFamily: 'sans-serif', fontSize: px(16), fontWeight: 400, lineHeight: 1.5, ...over });

describe('K01: typography values Compose or Android reject at run time', () => {
  it('a negative line height is a TokenValueError naming the token; zero is allowed', () => {
    expect(() => textStyleLiteral('typography.body', style({ lineHeight: -1 }), family, 16)).toThrow(TokenValueError);
    expect(() => textStyleLiteral('typography.body', style({ lineHeight: -1 }), family, 16)).toThrow(/^typography\.body: .*lineHeight -1 .*0 or more/);
    expect(textStyleLiteral('typography.body', style({ lineHeight: 0 }), family, 16)).toContain('lineHeight = 0.em');
    expect(textStyleLiteral('typography.body', style({ lineHeight: 1.5 }), family, 16)).toContain('lineHeight = 1.5.em');
  });

  it('a font size of zero or less is a TokenValueError naming the token', () => {
    for (const size of [0, -2]) {
      expect(() => textStyleLiteral('typography.body', style({ fontSize: px(size) }), family, 16)).toThrow(/^typography\.body: .*fontSize .*greater than 0/);
    }
  });

  it('a negative letter spacing passes: Compose and type design both use it', () => {
    expect(textStyleLiteral('typography.body', style({ letterSpacing: px(-0.5) }), family, 16)).toContain('letterSpacing = -0.5.sp');
  });
});

describe('K02: a Float is refused only when it really rounds to zero or to infinity', () => {
  it('1e-45 rounds to Float.MIN_VALUE and is emitted; 1e-46 rounds to zero and is refused', () => {
    expect(floatLiteral('opacity.tiny', 1e-45, 'the value')).toBe(`0.${'0'.repeat(44)}1f`);
    expect(unitLiteral('space.tiny', 1e-45, 'dp')).toBe(`0.${'0'.repeat(44)}1.dp`);
    expect(() => floatLiteral('opacity.tiny', 1e-46, 'the value')).toThrow(/^opacity\.tiny: .*0/);
    expect(() => floatLiteral('opacity.tiny', -1e-46, 'the value')).toThrow(TokenValueError);
  });

  it('the largest finite Float is emitted; the first value that rounds to infinity is refused', () => {
    expect(floatLiteral('x.max', 3.4028234663852886e38, 'the value')).toBe('340282346638528860000000000000000000000f');
    expect(floatLiteral('x.near', 3.4028235677973362e38, 'the value')).toBe('340282356779733620000000000000000000000f'); // rounds to the largest Float
    expect(() => floatLiteral('x.past', 3.4028235677973366e38, 'the value')).toThrow(/^x\.past: .*Float range/);
    expect(() => unitLiteral('x.past', -3.4028235677973366e38, 'dp')).toThrow(/Float range/);
  });
});

describe('K09: a Material shape role needs a radius of 0 or more', () => {
  it('a negative radius on a shape role is refused, naming the role, the token and the permutation', async () => {
    const model = await modelOf(fixtureSet({ extra: typographyTokens, radius: (p) => (p.brand === 'beta' && p.appearance === 'light' ? -1 : 4) })); // test input
    const err = (() => {
      try {
        renderMaterialKt(model, options(), fixtureRoles());
      } catch (e) {
        return e as Error;
      }
      throw new Error('expected a throw');
    })();
    expect(err).toBeInstanceOf(TokenValueError);
    expect(err.message).toMatch(/^radius\.control: /);
    expect(err.message).toContain('shapes.extraSmall');
    expect(err.message).toContain('beta / light');
    expect(err.message).toContain('-1.dp');
  });

  it('a negative constant radius on a shape role is refused; a negative dimension elsewhere stays legal', async () => {
    const model = await modelOf(fixtureSet({ extra: typographyTokens, radius: () => -2 })); // test input
    expect(() => renderMaterialKt(model, options(), fixtureRoles())).toThrow(/radius\.control.*shapes\.extraSmall/);
    const roles = { ...fixtureRoles(), shapes: Object.fromEntries(Object.keys(fixtureRoles().shapes).map((r) => [r, 'radius.2xl'])) as ReturnType<typeof fixtureRoles>['shapes'] };
    expect(renderMaterialKt(model, options(), roles)).toContain('extraSmall = RoundedCornerShape(DsRadius.radius2xl)');
    expect(model.values[0]!.literals.get('radius.control')).toBe('-2.dp');
  });
});

describe('K07: system appearance follows appearanceMode', () => {
  const swapped = { appearanceMode: { light: 'dark', dark: 'light', 'high-contrast': 'light' } }; // test input: ids and modes swapped

  it('the rule: the default appearance for its own mode, else the canonical id (light / dark) whose mode matches, else none', () => {
    const plain = { light: 'light', dark: 'dark', 'high-contrast': 'light' } as const;
    expect(systemAppearances(['dark', 'light', 'high-contrast'], 'dark', plain)).toEqual({ light: 'light', dark: 'dark' });
    expect(systemAppearances(['dark', 'light', 'high-contrast'], 'high-contrast', plain)).toEqual({ light: 'high-contrast', dark: 'dark' });
    expect(systemAppearances(['light', 'dark'], 'dark', { light: 'dark', dark: 'light' })).toEqual({ light: 'dark', dark: 'light' });
    // several dark appearances: the canonical one, never high contrast by itself
    expect(systemAppearances(['light', 'dark-high-contrast', 'dark'], 'light', { light: 'light', dark: 'dark', 'dark-high-contrast': 'dark' })).toEqual({ light: 'light', dark: 'dark' });
    // none of a mode: that side has no choice and DsTheme keeps the default appearance
    expect(systemAppearances(['dark', 'high-contrast'], 'dark', { dark: 'dark', 'high-contrast': 'light' })).toEqual({ light: null, dark: 'dark' });
  });

  it('dsSystemAppearance picks, in system dark, an appearance the render matrix renders at night', async () => {
    const fixture: FixtureOptions = { brands: ['izzy'], appearances: ['light', 'dark'], def: { brand: 'izzy', appearance: 'dark' } };
    const set = fixtureSet(fixture);
    const opts = options(swapped);
    const kt = renderThemeKt(await modelOf(set, opts));
    const line = kt.split('\n').find((l) => l.startsWith('fun dsSystemAppearance'))!;
    expect(line).toBe('fun dsSystemAppearance(): DsAppearance = if (isSystemInDarkTheme()) DsAppearance.Light else DsAppearance.Dark');
    const [, darkEntry, lightEntry] = /isSystemInDarkTheme\(\)\) DsAppearance\.(\w+) else DsAppearance\.(\w+)/.exec(line)!;
    const idOf = (entry: string) => set.appearances.find((a) => a[0]!.toUpperCase() + a.slice(1) === entry)!;
    const matrix = buildRenderMatrix(set, androidConfig({ outputOptions: { android: { ...fixtureRoles(), ...swapped } } }), opts);
    const night = (appearance: string) => matrix.configs.find((c) => c.config.appearance === appearance)!.night;
    expect(night(idOf(darkEntry!))).toBe(true);
    expect(night(idOf(lightEntry!))).toBe(false);
  });

  it('a set without a light appearance keeps the default appearance', async () => {
    const kt = renderThemeKt(await modelOf(fixtureSet({ brands: ['izzy'], appearances: ['dark', 'high-contrast'] })));
    expect(kt).toContain('fun dsSystemAppearance(): DsAppearance = DsAppearance.Dark');
    expect(kt).not.toContain('isSystemInDarkTheme');
  });
});

// The second review of PR #101 (M07, M09).
describe('M07: a refusal inside one permutation names it', () => {
  // test input: one value that only beta / dark gets wrong
  const inBetaDark = (name: string, type: 'typography' | 'number', good: unknown, bad: unknown) =>
    fixtureSet({ extra: (p) => [tok(name, type, p.brand === 'beta' && p.appearance === 'dark' ? bad : good)] });

  it.each([
    ['a negative line height', inBetaDark('typography.body', 'typography', style({}), style({ lineHeight: -1 })), /^typography\.body: .*lineHeight -1 .*0 or more.*beta \/ dark/],
    ['a font size of zero', inBetaDark('typography.body', 'typography', style({}), style({ fontSize: rem(0) })), /^typography\.body: .*fontSize .*greater than 0.*beta \/ dark/],
    ['a Float out of range', inBetaDark('opacity.huge', 'number', 1, 1e39), /^opacity\.huge: .*Float range.*beta \/ dark/],
  ])('%s', async (_name, set, message) => {
    const err = await permutationLiterals(set, options(), PREFIX).then(
      () => undefined,
      (e: unknown) => e as TokenValueError,
    );
    expect(err).toBeInstanceOf(TokenValueError);
    expect(err!.message).toMatch(message);
    expect(err!.token).toBe(err!.message.slice(0, err!.message.indexOf(':')));
  });
});

describe('M09: a square corner is valid', () => {
  it('a zero radius on a Material shape role generates', async () => {
    const model = await modelOf(fixtureSet({ extra: typographyTokens, radius: () => 0 })); // test input
    expect(model.values[0]!.literals.get('radius.control')).toBe('0.dp');
    expect(renderMaterialKt(model, options(), fixtureRoles())).toContain('extraSmall = RoundedCornerShape(DsRadius.control)');
  });
});
