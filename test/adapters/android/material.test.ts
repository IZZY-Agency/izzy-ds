// Plan 6 Task 4: typography, fonts and the Material 3 theme (DsMaterialTheme.kt).
import { describe, expect, it } from 'vitest';
import { androidOutputOptionsSchema, type AndroidOutputOptions } from '../../../src/adapters/android/options.js';
import { buildAndroidModel } from '../../../src/adapters/android/tokens/model.js';
import { renderMaterialKt } from '../../../src/adapters/android/tokens/render-material.js';
import { permutationLiterals } from '../../../src/adapters/android/tokens/sd.js';
import { TokenValueError } from '../../../src/adapters/android/tokens/transforms.js';
import { GENERIC_FAMILIES, fontFamiliesFor, fontFamilyProperty, textStyleLiteral } from '../../../src/adapters/android/tokens/typography.js';
import type { ResolvedToken } from '../../../src/core/seams.js';
import { M3_COLOR_ROLES } from '../../../src/adapters/android/m3-roles.js';
import { fixtureRoles, fixtureSet, px, srgbHex, tok, typographyTokens, type FixtureOptions } from './fixtures.js';

const PREFIX = 'ds';
const options = (over: Record<string, unknown> = {}): AndroidOutputOptions => androidOutputOptionsSchema.parse(over);

async function materialOf(fixture: FixtureOptions = { extra: typographyTokens }, opts = options()) {
  const set = fixtureSet(fixture);
  const base = buildAndroidModel(set, await permutationLiterals(set, opts, PREFIX), opts, PREFIX);
  const model = { ...base, fontFamilies: fontFamiliesFor(set, base.brands) };
  return { set, model, kt: renderMaterialKt(model, opts, fixtureRoles()) };
}
const family = (f: string) => (GENERIC_FAMILIES[f] ?? `fonts.${fontFamilyProperty(f)}`);

describe('typography values', () => {
  it('textStyleLiteral writes every property in its Compose unit', () => {
    expect(textStyleLiteral('typography.body.md', typographyTokens()[0]!.value, family, 16)).toBe(
      'TextStyle(fontFamily = fonts.spaceGrotesk, fontSize = 16.sp, fontWeight = FontWeight(400), lineHeight = 1.5.em, letterSpacing = 0.sp)',
    );
    expect(textStyleLiteral('typography.code.sm', typographyTokens()[1]!.value, family, 16)).toBe(
      'TextStyle(fontFamily = fonts.jetBrainsMono, fontSize = 14.sp, fontWeight = FontWeight(500), lineHeight = 1.4.em, letterSpacing = 0.sp)',
    );
  });

  it('textStyleLiteral rejects what Compose cannot hold, naming the token', () => {
    const v = { fontFamily: 'Space Grotesk', fontSize: { value: 1, unit: 'em' }, fontWeight: 400, lineHeight: 1.5 }; // test input
    expect(() => textStyleLiteral('typography.bad', v, family, 16)).toThrow(/typography\.bad/);
    expect(() => textStyleLiteral('typography.bad', { fontSize: px(16), fontWeight: 400, lineHeight: 1.5 }, family, 16)).toThrow(TokenValueError);
    expect(() => textStyleLiteral('typography.bad', { fontFamily: 'X', fontSize: px(16), fontWeight: 400, lineHeight: '150%' }, family, 16)).toThrow(/typography\.bad.*lineHeight/);
  });

  it('a letterSpacing-free token leaves it out', () => {
    expect(textStyleLiteral('typography.x', { fontFamily: 'serif', fontSize: px(12), fontWeight: 700, lineHeight: 1 }, family, 16)).toBe(
      'TextStyle(fontFamily = FontFamily.Serif, fontSize = 12.sp, fontWeight = FontWeight(700), lineHeight = 1.em)',
    );
  });

  it('generic families need nothing from the app', () => {
    expect(GENERIC_FAMILIES).toEqual({ 'sans-serif': 'FontFamily.SansSerif', serif: 'FontFamily.Serif', monospace: 'FontFamily.Monospace', 'system-ui': 'FontFamily.Default' });
    const lit = (fontFamily: unknown) => textStyleLiteral('typography.x', { fontFamily, fontSize: px(12), fontWeight: 400, lineHeight: 1 }, family, 16);
    expect(lit(['monospace'])).toContain('fontFamily = FontFamily.Monospace');
    expect(lit('system-ui')).toContain('fontFamily = FontFamily.Default');
  });

  it('fontFamilyProperty is lowerCamel through kotlinName', () => {
    expect(fontFamilyProperty('Space Grotesk')).toBe('spaceGrotesk');
    expect(fontFamilyProperty('JetBrains Mono')).toBe('jetBrainsMono');
    expect(fontFamilyProperty('Is')).toBe('`is`'); // test input: a family whose property is a keyword
  });
});

describe('fontFamiliesFor', () => {
  it('lists custom first families with the weights their typography tokens use', async () => {
    const set = fixtureSet({ extra: typographyTokens });
    expect(fontFamiliesFor(set, ['izzy', 'beta'])).toEqual([
      { family: 'JetBrains Mono', property: 'jetBrainsMono', weights: [500] },
      { family: 'Space Grotesk', property: 'spaceGrotesk', weights: [400] },
    ]);
  });

  it('two families with one property are a TokenValueError naming both', () => {
    const set = fixtureSet({
      extra: () => [...typographyTokens(), tok('typography.alt', 'typography', { fontFamily: 'space-grotesk', fontSize: px(12), fontWeight: 700, lineHeight: 1 })], // test input
    });
    expect(() => fontFamiliesFor(set, ['izzy'])).toThrow(TokenValueError);
    expect(() => fontFamiliesFor(set, ['izzy'])).toThrow(/Space Grotesk.*space-grotesk|space-grotesk.*Space Grotesk/);
  });

  it('only the theme brands count', () => {
    const extra = (p: { brand: string }): ResolvedToken[] =>
      p.brand === 'beta' ? [tok('typography.body.md', 'typography', { fontFamily: 'Inter', fontSize: px(16), fontWeight: 400, lineHeight: 1.5 })] : [typographyTokens()[0]!]; // test input
    const set = fixtureSet({ extra });
    expect(fontFamiliesFor(set, ['izzy']).map((f) => f.family)).toEqual(['Space Grotesk']);
    expect(fontFamiliesFor(set, ['izzy', 'beta']).map((f) => f.family)).toEqual(['Inter', 'Space Grotesk']);
  });
});

describe('renderMaterialKt', () => {
  it('emits fonts, typography, colour schemes and DsTheme', async () => {
    const { kt } = await materialOf();
    expect(kt).toContain('data class DsFonts(val jetBrainsMono: FontFamily, val spaceGrotesk: FontFamily)');
    const local = kt.split('\n').find((l) => l.startsWith('val LocalDsFonts = staticCompositionLocalOf<DsFonts> { error('))!;
    expect(local).toBeDefined();
    for (const s of ['DsFonts', 'LocalDsFonts', 'DsTheme(fonts = …)']) expect(local).toContain(s);
    expect(kt).toContain('object DsFontWeights {');
    expect(kt).toContain('    val spaceGrotesk: List<FontWeight> = listOf(FontWeight(400))');
    expect(kt).toContain('    val jetBrainsMono: List<FontWeight> = listOf(FontWeight(500))');
    expect(kt).toContain('fun dsVariableFontFamily(@FontRes resId: Int, weights: List<FontWeight>): FontFamily');
    expect(kt).toContain('fun dsStaticFontFamily(weights: List<FontWeight>, resIds: List<Int>): FontFamily');
    expect(kt).toContain('internal fun dsTypographyIzzyDark(fonts: DsFonts): DsTypographyValues');
    expect(kt).toContain('object DsTypography {');
    expect(kt).toContain('    val bodyMd: TextStyle @Composable @ReadOnlyComposable get() = LocalDsTypography.current.bodyMd');
    expect(kt).toContain('internal val DsColorSchemeIzzyDark = darkColorScheme(');
    expect(kt).toContain('internal val DsColorSchemeIzzyLight = lightColorScheme(');
    expect(kt).toContain('internal val DsColorSchemeIzzyHighContrast = lightColorScheme(');
    const block = kt.slice(kt.indexOf('internal val DsColorSchemeIzzyDark'), kt.indexOf('\n)\n', kt.indexOf('internal val DsColorSchemeIzzyDark')));
    expect(block.match(/= DsValuesIzzyDark\.color\./g)).toHaveLength(48);
    expect(kt.match(/= DsValuesIzzyDark\.color\./g)).toHaveLength(48);
    expect(kt).toContain('    brand: DsBrand = LocalDsRenderOverride.current?.brand ?: DsBrand.Izzy,');
    expect(kt).toContain('    appearance: DsAppearance = LocalDsRenderOverride.current?.appearance ?: dsSystemAppearance(),');
    expect(kt).toContain('    fonts: DsFonts = LocalDsFonts.current,');
    expect(kt).toContain('MaterialTheme(colorScheme = ');
    expect(kt).toContain('extraSmall = RoundedCornerShape(DsRadius.control)');
    expect(kt).toContain('displayLarge = typography.bodyMd');
  });

  it('each Material colour role lands in its own parameter, read from its own token, in a light and a dark scheme (K14)', async () => {
    // test input: one colour token per role (IZZY's text colour as the value), so a swapped or merged role fails
    const kebab = (role: string) => role.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
    const roleTokens = () => M3_COLOR_ROLES.map((r) => tok(`color.role.${kebab(r)}`, 'color', srgbHex('#dddacf')));
    const set = fixtureSet({ extra: () => [...typographyTokens(), ...roleTokens()] });
    const opts = options();
    const base = buildAndroidModel(set, await permutationLiterals(set, opts, PREFIX), opts, PREFIX);
    const roles = { ...fixtureRoles(), colorScheme: Object.fromEntries(M3_COLOR_ROLES.map((r) => [r, `color.role.${kebab(r)}`])) as ReturnType<typeof fixtureRoles>['colorScheme'] };
    const kt = renderMaterialKt({ ...base, fontFamilies: fontFamiliesFor(set, base.brands) }, opts, roles);
    const scheme = (name: string) => {
      const start = kt.indexOf(`internal val ${name} = `);
      return kt.slice(start, kt.indexOf('\n)\n', start)).split('\n').slice(1);
    };
    const cap = (r: string) => r[0]!.toUpperCase() + r.slice(1);
    for (const [name, fn, values] of [['DsColorSchemeIzzyDark', 'darkColorScheme', 'DsValuesIzzyDark'], ['DsColorSchemeIzzyLight', 'lightColorScheme', 'DsValuesIzzyLight']] as const) {
      expect(kt).toContain(`internal val ${name} = ${fn}(`);
      expect(scheme(name)).toEqual(M3_COLOR_ROLES.map((r) => `    ${r} = ${values}.color.role${cap(r)},`));
    }
    expect(M3_COLOR_ROLES).toHaveLength(48);
    expect(new Set(M3_COLOR_ROLES).size).toBe(48);
  });

  it('never names an app resource', async () => {
    const { kt } = await materialOf();
    expect(kt).not.toMatch(/import [\w.]+\.R\b|R\.font\./);
  });

  it('a set whose typography uses only generic families gets a property-less DsFonts', async () => {
    const generic = (): ResolvedToken[] => [tok('typography.body.md', 'typography', { fontFamily: ['sans-serif'], fontSize: px(16), fontWeight: 400, lineHeight: 1.5 })]; // test input
    const { kt } = await materialOf({ extra: generic });
    expect(kt).toContain('class DsFonts\n');
    expect(kt).not.toContain('data class DsFonts');
    expect(kt).toContain('    fonts: DsFonts = DsFonts(),');
  });

  it('a themed radius is read from the permutation values', async () => {
    const { kt } = await materialOf({ extra: typographyTokens, radius: (p) => (p.brand === 'beta' ? 8 : 4) }); // test input
    expect(kt).toContain('extraSmall = RoundedCornerShape(values.radius.control)');
  });

  it('a shape role on a TextUnit token is an error', async () => {
    const set = fixtureSet({ extra: typographyTokens });
    const opts = options({ spGroups: ['radius'] }); // test input: radius tokens become sp
    const base = buildAndroidModel(set, await permutationLiterals(set, opts, PREFIX), opts, PREFIX);
    expect(() => renderMaterialKt({ ...base, fontFamilies: fontFamiliesFor(set, base.brands) }, opts, fixtureRoles())).toThrow(/radius\.control/);
  });

  it('is deterministic', async () => {
    expect((await materialOf()).kt).toBe((await materialOf()).kt);
  });
});
